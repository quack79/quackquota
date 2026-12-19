//! Tray / menu-bar panel — the popover shown when the user clicks the tray icon
//! or presses the global shortcut.
//!
//! - **macOS** uses a native `NSPanel` (via `tauri-nspanel`) so the popover can
//!   float above the menu bar without activating the app or stealing focus.
//! - **Windows & Linux** have no `NSPanel` equivalent, so the panel is a regular
//!   borderless, transparent, always-on-top `WebviewWindow` that we position
//!   next to the tray icon (inside the monitor's work area, so never under the
//!   taskbar) and hide when it loses focus. The user can drag it elsewhere; that
//!   spot is saved in `settings.json` and restored on the next open.
//!
//! Both implementations expose the same API, so `tray.rs` and `lib.rs` never
//! need platform `cfg`s:
//!   `init`, `show_panel`, `hide_panel`, `toggle_panel`, `handle_tray_click`,
//!   `set_dragging`, `reset_position`.

#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(not(target_os = "macos"))]
pub use other::*;

fn keep_window_open(app: &tauri::AppHandle) -> bool {
    use tauri_plugin_store::StoreExt;
    app.store("settings.json")
        .ok()
        .and_then(|store| store.get("keepWindowOpen"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// macOS — NSPanel implementation (unchanged behavior from upstream).
// ---------------------------------------------------------------------------
#[cfg(target_os = "macos")]
mod mac {
    use tauri::{AppHandle, Manager, Position, Size};
    use tauri_nspanel::{
        CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt, tauri_panel,
    };

    /// Gap in logical points between the bottom of the menu-bar icon (and menu
    /// bar) and the panel's top edge.
    const PANEL_TOP_GAP: f64 = 4.0;
    /// Keep a horizontally clamped panel clear of the screen edges.
    const PANEL_SIDE_MARGIN: f64 = 8.0;

    /// A rectangle in logical desktop points, top-left origin with y increasing
    /// downward (the same space Tauri's monitor geometry maps to after scaling,
    /// matching Cocoa's screen coordinates after flipping y).
    #[derive(Clone, Copy, Debug, PartialEq)]
    struct LogicalRect {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    }

    impl LogicalRect {
        fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
            Self { x, y, w, h }
        }

        fn right(&self) -> f64 {
            self.x + self.w
        }
    }

    /// Convert a physical-pixel rectangle from the containing monitor's
    /// coordinate space into global logical points. Tauri reports monitor
    /// geometry and the tray-icon rect scaled by the monitor's backing scale
    /// factor, so dividing by the scale recovers the Cocoa point space.
    fn logical_rect_from_physical(x: f64, y: f64, w: f64, h: f64, scale: f64) -> LogicalRect {
        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        LogicalRect::new(x / scale, y / scale, w / scale, h / scale)
    }

    /// Top-left of the panel in global logical points: centered under the
    /// clicked menu-bar icon, clamped horizontally inside the monitor's work
    /// area, with its top edge just below the menu bar.
    fn panel_top_left(icon: LogicalRect, work_area: LogicalRect, panel_width: f64) -> (f64, f64) {
        let icon_center_x = icon.x + icon.w / 2.0;
        let centered_x = icon_center_x - panel_width / 2.0;
        let min_x = work_area.x + PANEL_SIDE_MARGIN;
        let max_x = work_area.right() - panel_width - PANEL_SIDE_MARGIN;
        // If the panel is wider than the usable screen width, pin its left
        // edge to the screen instead of letting the margins invert.
        let panel_x = if max_x < min_x {
            work_area.x
        } else {
            centered_x.clamp(min_x, max_x)
        };

        // Drop the panel just below the icon/menu bar. With an auto-hidden menu
        // bar the tray rect can sit above the visible screen, so never let the
        // top edge rise above the work area.
        let panel_y = (icon.y + icon.h + PANEL_TOP_GAP).max(work_area.y);
        (panel_x, panel_y)
    }

    /// Convert a top-left point in logical desktop coordinates (origin at the
    /// primary display's top-left, y increasing downward) into Cocoa's
    /// bottom-left-origin screen coordinates used by `setFrameTopLeftPoint:`.
    fn cocoa_top_left(panel_x: f64, panel_y: f64, primary_logical_h: f64) -> (f64, f64) {
        (panel_x, primary_logical_h - panel_y)
    }

    fn monitor_contains_physical_point(
        origin_x: f64,
        origin_y: f64,
        width: f64,
        height: f64,
        point_x: f64,
        point_y: f64,
    ) -> bool {
        point_x >= origin_x
            && point_x < origin_x + width
            && point_y >= origin_y
            && point_y < origin_y + height
    }

    unsafe fn set_panel_frame_top_left(panel: &tauri_nspanel::NSPanel, x: f64, y: f64) {
        let point = tauri_nspanel::NSPoint::new(x, y);
        let _: () = objc2::msg_send![panel, setFrameTopLeftPoint: point];
    }

    fn set_panel_top_left_immediately(
        window: &tauri::WebviewWindow,
        app_handle: &AppHandle,
        panel_x: f64,
        panel_y: f64,
        primary_logical_h: f64,
    ) {
        let Ok(panel_handle) = app_handle.get_webview_panel("main") else {
            return;
        };

        let (target_x, target_y) = cocoa_top_left(panel_x, panel_y, primary_logical_h);

        if objc2_foundation::MainThreadMarker::new().is_some() {
            unsafe {
                set_panel_frame_top_left(panel_handle.as_panel(), target_x, target_y);
            }
            return;
        }

        let (tx, rx) = std::sync::mpsc::channel();
        let panel_handle = panel_handle.clone();

        if let Err(error) = window.run_on_main_thread(move || {
            unsafe {
                set_panel_frame_top_left(panel_handle.as_panel(), target_x, target_y);
            }
            let _ = tx.send(());
        }) {
            log::warn!("Failed to position panel on main thread: {}", error);
            return;
        }

        if rx.recv().is_err() {
            log::warn!("Failed waiting for panel position on main thread");
        }
    }

    /// Get the existing panel or initialize it. `Some` if available, `None` on error.
    macro_rules! get_or_init_panel {
        ($app_handle:expr) => {
            match $app_handle.get_webview_panel("main") {
                Ok(panel) => Some(panel),
                Err(_) => {
                    if let Err(err) = init($app_handle) {
                        log::error!("Failed to init panel: {}", err);
                        None
                    } else {
                        match $app_handle.get_webview_panel("main") {
                            Ok(panel) => Some(panel),
                            Err(err) => {
                                log::error!("Panel missing after init: {:?}", err);
                                None
                            }
                        }
                    }
                }
            }
        };
    }

    /// Retrieve the tray icon rect and position the panel beneath it.
    fn position_panel_from_tray(app_handle: &AppHandle) {
        let Some(tray) = app_handle.tray_by_id("tray") else {
            log::debug!("position_panel_from_tray: tray icon not found");
            return;
        };
        match tray.rect() {
            Ok(Some(rect)) => {
                position_panel_at_tray_icon(app_handle, rect.position, rect.size);
            }
            Ok(None) => {
                log::debug!("position_panel_from_tray: tray rect not available yet");
            }
            Err(e) => {
                log::warn!("position_panel_from_tray: failed to get tray rect: {}", e);
            }
        }
    }

    /// Run an AppKit/NSPanel action on the main thread. Tray clicks and menu
    /// events arrive on the main thread already; the single-instance callback
    /// and some Tauri commands run on a worker thread, and AppKit traps when
    /// touched off the main thread.
    fn run_on_main_thread<F>(app_handle: &AppHandle, action: F)
    where
        F: FnOnce(&AppHandle) + Send + 'static,
    {
        if objc2_foundation::MainThreadMarker::new().is_some() {
            action(app_handle);
            return;
        }
        let handle = app_handle.clone();
        if let Err(error) = app_handle.run_on_main_thread(move || action(&handle)) {
            log::warn!("Failed to dispatch panel action to the main thread: {}", error);
        }
    }

    /// Show the panel (initializing if needed), positioned under the tray icon.
    pub fn show_panel(app_handle: &AppHandle) {
        run_on_main_thread(app_handle, |app_handle| {
            if let Some(panel) = get_or_init_panel!(app_handle) {
                panel.show_and_make_key();
                position_panel_from_tray(app_handle);
            }
        });
    }

    /// Hide the panel if it exists.
    pub fn hide_panel(app_handle: &AppHandle) {
        run_on_main_thread(app_handle, |app_handle| {
            if let Ok(panel) = app_handle.get_webview_panel("main") {
                panel.hide();
            }
        });
    }

    /// Toggle panel visibility. Used by the global shortcut handler.
    pub fn toggle_panel(app_handle: &AppHandle) {
        run_on_main_thread(app_handle, |app_handle| {
            let Some(panel) = get_or_init_panel!(app_handle) else {
                return;
            };

            if panel.is_visible() {
                log::debug!("toggle_panel: hiding panel");
                panel.hide();
            } else {
                log::debug!("toggle_panel: showing panel");
                panel.show_and_make_key();
                position_panel_from_tray(app_handle);
            }
        });
    }

    /// Handle a left-click on the tray icon: toggle the panel, positioning it at
    /// the clicked icon rect when showing.
    pub fn handle_tray_click(app_handle: &AppHandle, position: Position, size: Size) {
        run_on_main_thread(app_handle, move |app_handle| {
            let Some(panel) = get_or_init_panel!(app_handle) else {
                return;
            };

            if panel.is_visible() {
                log::debug!("tray click: hiding panel");
                panel.hide();
                return;
            }
            log::debug!("tray click: showing panel");

            // macOS quirk: must show window before positioning to another monitor
            panel.show_and_make_key();
            position_panel_at_tray_icon(app_handle, position, size);
        });
    }

    // Define our panel class and event handler together
    tauri_panel! {
        panel!(QuackQuotaPanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })

        panel_event!(QuackQuotaPanelEventHandler {
            window_did_resign_key(notification: &NSNotification) -> ()
        })
    }

    pub fn init(app_handle: &tauri::AppHandle) -> tauri::Result<()> {
        if objc2_foundation::MainThreadMarker::new().is_none() {
            let handle = app_handle.clone();
            app_handle.run_on_main_thread(move || {
                if let Err(error) = init_on_main_thread(&handle) {
                    log::error!("Failed to init panel on main thread: {}", error);
                }
            })?;
            return Ok(());
        }
        init_on_main_thread(app_handle)
    }

    fn init_on_main_thread(app_handle: &tauri::AppHandle) -> tauri::Result<()> {
        if app_handle.get_webview_panel("main").is_ok() {
            return Ok(());
        }

        let window = app_handle.get_webview_window("main").unwrap();

        let panel = window.to_panel::<QuackQuotaPanel>()?;

        // Disable native shadow - it causes gray border on transparent windows
        // Let CSS handle shadow via shadow-xl class
        panel.set_has_shadow(false);
        panel.set_opaque(false);

        // Configure panel behavior
        panel.set_level(PanelLevel::MainMenu.value() + 1);

        panel.set_collection_behavior(
            CollectionBehavior::new()
                .move_to_active_space()
                .full_screen_auxiliary()
                .value(),
        );

        panel.set_style_mask(StyleMask::empty().nonactivating_panel().value());

        // Set up event handler to hide panel when it loses focus
        let event_handler = QuackQuotaPanelEventHandler::new();

        let handle = app_handle.clone();
        event_handler.window_did_resign_key(move |_notification| {
            if super::keep_window_open(&handle) {
                return;
            }
            if let Ok(panel) = handle.get_webview_panel("main") {
                panel.hide();
            }
        });

        panel.set_event_handler(Some(event_handler.as_ref()));

        Ok(())
    }

    pub fn position_panel_at_tray_icon(
        app_handle: &tauri::AppHandle,
        icon_position: Position,
        icon_size: Size,
    ) {
        let window = app_handle.get_webview_window("main").unwrap();

        // macOS reports the tray rect as physical pixels scaled by the
        // containing monitor's backing scale factor. A `Logical` variant is not
        // produced by tray-icon on macOS; treat its numbers as physical pixels
        // like the Windows/Linux `icon_rect` helper does.
        let (icon_phys_x, icon_phys_y) = match &icon_position {
            Position::Physical(pos) => (pos.x as f64, pos.y as f64),
            Position::Logical(pos) => (pos.x, pos.y),
        };
        let (icon_phys_w, icon_phys_h) = match &icon_size {
            Size::Physical(s) => (s.width as f64, s.height as f64),
            Size::Logical(s) => (s.width, s.height),
        };

        let monitors = match window.available_monitors() {
            Ok(monitors) => monitors,
            Err(error) => {
                log::warn!(
                    "position_panel_at_tray_icon: failed to get monitors: {}",
                    error
                );
                return;
            }
        };

        let icon_center_x = icon_phys_x + (icon_phys_w / 2.0);
        let icon_center_y = icon_phys_y + (icon_phys_h / 2.0);

        let found_monitor = monitors.iter().find(|monitor| {
            let origin = monitor.position();
            let size = monitor.size();
            monitor_contains_physical_point(
                origin.x as f64,
                origin.y as f64,
                size.width as f64,
                size.height as f64,
                icon_center_x,
                icon_center_y,
            )
        });

        let monitor = match found_monitor {
            Some(m) => m.clone(),
            None => {
                log::warn!(
                    "No monitor found for tray rect center at ({:.0}, {:.0}), using primary",
                    icon_center_x,
                    icon_center_y
                );
                match window.primary_monitor() {
                    Ok(Some(m)) => m,
                    _ => return,
                }
            }
        };

        let target_scale = monitor.scale_factor();
        let primary_logical_h = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.size().height as f64 / m.scale_factor())
            .unwrap_or_else(|| monitor.size().height as f64 / target_scale);

        // Read panel width from the window, converted to logical points.
        let panel_width = match (window.outer_size(), window.scale_factor()) {
            (Ok(s), Ok(win_scale)) => s.width as f64 / win_scale,
            _ => {
                let conf: serde_json::Value =
                    serde_json::from_str(include_str!("../tauri.conf.json"))
                        .expect("tauri.conf.json must be valid JSON");
                conf["app"]["windows"][0]["width"]
                    .as_f64()
                    .expect("width must be set in tauri.conf.json")
            }
        };

        let icon_logical = logical_rect_from_physical(
            icon_phys_x,
            icon_phys_y,
            icon_phys_w,
            icon_phys_h,
            target_scale,
        );
        let work_area = monitor.work_area();
        let work_logical = logical_rect_from_physical(
            work_area.position.x as f64,
            work_area.position.y as f64,
            work_area.size.width as f64,
            work_area.size.height as f64,
            target_scale,
        );
        let (panel_x, panel_y) = panel_top_left(icon_logical, work_logical, panel_width);

        set_panel_top_left_immediately(&window, app_handle, panel_x, panel_y, primary_logical_h);
    }

    /// The NSPanel is anchored under the menu bar and can't be dragged.
    pub fn set_dragging(_app_handle: &AppHandle, _dragging: bool, _save: bool) {}

    /// No saved position on macOS; nothing to reset.
    pub fn reset_position(_app_handle: &AppHandle) {}

    #[cfg(test)]
    mod tests {
        use super::*;

        fn assert_close(actual: f64, expected: f64) {
            assert!(
                (actual - expected).abs() < 1e-9,
                "expected {expected}, got {actual}"
            );
        }

        const WORK: LogicalRect =
            LogicalRect { x: 0.0, y: 24.0, w: 1920.0, h: 1056.0 };

        #[test]
        fn centers_panel_under_menu_bar_icon() {
            let icon = LogicalRect::new(1700.0, 0.0, 22.0, 24.0);
            let (x, y) = panel_top_left(icon, WORK, 400.0);
            assert_close(x, 1700.0 + 11.0 - 200.0);
            assert_close(y, 24.0 + PANEL_TOP_GAP);
        }

        #[test]
        fn clamps_panel_horizontally_inside_screen() {
            let right_icon = LogicalRect::new(1890.0, 0.0, 22.0, 24.0);
            let (right_x, _) = panel_top_left(right_icon, WORK, 400.0);
            assert_close(right_x, 1920.0 - 400.0 - PANEL_SIDE_MARGIN);

            let left_icon = LogicalRect::new(0.0, 0.0, 22.0, 24.0);
            let (left_x, _) = panel_top_left(left_icon, WORK, 400.0);
            assert_close(left_x, PANEL_SIDE_MARGIN);
        }

        #[test]
        fn high_dpi_physical_rects_convert_to_points() {
            // 4K monitor at 200%: 3840x2160 physical, 24pt menu bar.
            let work = logical_rect_from_physical(0.0, 48.0, 3840.0, 2112.0, 2.0);
            assert_eq!(work, LogicalRect::new(0.0, 24.0, 1920.0, 1056.0));
            let icon = logical_rect_from_physical(3400.0, 0.0, 44.0, 48.0, 2.0);
            assert_eq!(icon, LogicalRect::new(1700.0, 0.0, 22.0, 24.0));

            let (x, y) = panel_top_left(icon, work, 400.0);
            assert_close(x, 1700.0 + 11.0 - 200.0);
            assert_close(y, 24.0 + PANEL_TOP_GAP);
        }

        #[test]
        fn secondary_monitor_left_of_primary_uses_negative_origin() {
            let work = LogicalRect::new(-1920.0, 24.0, 1920.0, 1056.0);
            let mid_icon = LogicalRect::new(-1200.0, 0.0, 22.0, 24.0);
            let (mid_x, _) = panel_top_left(mid_icon, work, 400.0);
            assert_close(mid_x, -1200.0 + 11.0 - 200.0);

            // Icon at the secondary's right edge clamps to that monitor's edge.
            let edge_icon = LogicalRect::new(-22.0, 0.0, 22.0, 24.0);
            let (edge_x, _) = panel_top_left(edge_icon, work, 400.0);
            assert_close(edge_x, 0.0 - 400.0 - PANEL_SIDE_MARGIN);
        }

        #[test]
        fn auto_hidden_menu_bar_icon_above_screen_stays_on_screen() {
            let work = LogicalRect::new(0.0, 0.0, 1920.0, 1080.0);
            let icon = LogicalRect::new(1700.0, -24.0, 22.0, 24.0);
            let (_, y) = panel_top_left(icon, work, 400.0);
            assert_close(y, PANEL_TOP_GAP);

            let above = LogicalRect::new(1700.0, -48.0, 22.0, 24.0);
            let (_, y) = panel_top_left(above, work, 400.0);
            assert_close(y, 0.0);
        }

        #[test]
        fn oversized_panel_pins_left_edge_to_screen() {
            let work = LogicalRect::new(0.0, 0.0, 320.0, 600.0);
            let icon = LogicalRect::new(140.0, 0.0, 22.0, 24.0);
            let (x, _) = panel_top_left(icon, work, 400.0);
            assert_close(x, 0.0);
        }

        #[test]
        fn converts_top_left_to_cocoa_coordinates() {
            let (x, y) = cocoa_top_left(1511.0, 28.0, 1080.0);
            assert_close(x, 1511.0);
            assert_close(y, 1052.0);
        }
    }
}

// ---------------------------------------------------------------------------
// Pure placement geometry (physical pixels), shared by the Windows/Linux panel
// and covered by unit tests on every platform.
// ---------------------------------------------------------------------------
#[cfg_attr(target_os = "macos", allow(dead_code))]
mod geom {
    /// Axis-aligned rectangle in physical (desktop) pixels.
    #[derive(Clone, Copy, Debug, PartialEq)]
    pub struct Rect {
        pub x: f64,
        pub y: f64,
        pub w: f64,
        pub h: f64,
    }

    impl Rect {
        pub fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
            Self { x, y, w, h }
        }
        pub fn right(&self) -> f64 {
            self.x + self.w
        }
        pub fn bottom(&self) -> f64 {
            self.y + self.h
        }
        pub fn center(&self) -> (f64, f64) {
            (self.x + self.w / 2.0, self.y + self.h / 2.0)
        }
        pub fn contains(&self, px: f64, py: f64) -> bool {
            px >= self.x && px < self.right() && py >= self.y && py < self.bottom()
        }
        pub fn intersection_area(&self, other: &Rect) -> f64 {
            let w = self.right().min(other.right()) - self.x.max(other.x);
            let h = self.bottom().min(other.bottom()) - self.y.max(other.y);
            if w > 0.0 && h > 0.0 { w * h } else { 0.0 }
        }
    }

    /// Clamp a `w`×`h` window whose top-left is (`x`, `y`) so it lies fully
    /// inside `area`. If the window is larger than the area, its top-left edge
    /// wins so the drag handle at the top stays reachable.
    pub fn clamp_into(x: f64, y: f64, w: f64, h: f64, area: Rect) -> (f64, f64) {
        (
            x.min(area.right() - w).max(area.x),
            y.min(area.bottom() - h).max(area.y),
        )
    }

    /// Default placement next to the tray icon, opening away from whichever
    /// screen edge the taskbar sits on, then clamped into the work area.
    ///
    /// The taskbar edge is inferred from where the icon lies relative to the
    /// monitor's work area (the area *excluding* the taskbar). An icon inside
    /// the work area (auto-hide taskbar, overflow flyout) opens above the icon,
    /// or below it when there is no room above.
    pub fn place_near_tray(icon: Rect, w: f64, h: f64, work: Rect, gap: f64) -> (f64, f64) {
        let (cx, cy) = icon.center();
        let (x, y) = if cy >= work.bottom() {
            // Taskbar at the bottom (the Windows default).
            (cx - w / 2.0, icon.y.min(work.bottom()) - gap - h)
        } else if cy < work.y {
            // Taskbar at the top.
            (cx - w / 2.0, icon.bottom().max(work.y) + gap)
        } else if cx < work.x {
            // Taskbar on the left.
            (icon.right().max(work.x) + gap, cy - h / 2.0)
        } else if cx >= work.right() {
            // Taskbar on the right.
            (icon.x.min(work.right()) - gap - w, cy - h / 2.0)
        } else {
            let above = icon.y - gap - h;
            if above >= work.y {
                (cx - w / 2.0, above)
            } else {
                (cx - w / 2.0, icon.bottom() + gap)
            }
        };
        clamp_into(x, y, w, h, work)
    }

    /// The area the window overlaps most, or `None` when it overlaps none of
    /// them (e.g. a saved position on a monitor that has since been unplugged).
    pub fn best_area(window: Rect, areas: &[Rect]) -> Option<Rect> {
        areas
            .iter()
            .map(|a| (a, window.intersection_area(a)))
            .filter(|(_, overlap)| *overlap > 0.0)
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(a, _)| *a)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        // 1920x1080 monitor with a 48px bottom taskbar.
        const MON: Rect = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1080.0 };
        const WORK_BOTTOM: Rect = Rect { x: 0.0, y: 0.0, w: 1920.0, h: 1032.0 };

        fn inside(x: f64, y: f64, w: f64, h: f64, area: Rect) -> bool {
            x >= area.x && y >= area.y && x + w <= area.right() && y + h <= area.bottom()
        }

        #[test]
        fn bottom_taskbar_opens_above_with_gap() {
            let icon = Rect::new(1700.0, 1040.0, 32.0, 32.0);
            let (x, y) = place_near_tray(icon, 400.0, 600.0, WORK_BOTTOM, 8.0);
            assert_eq!(y, 1032.0 - 8.0 - 600.0);
            assert_eq!(x, 1716.0 - 200.0);
            assert!(inside(x, y, 400.0, 600.0, WORK_BOTTOM));
        }

        #[test]
        fn tall_window_never_covers_taskbar() {
            // The panel grows to 80% of the monitor after it is first shown.
            let icon = Rect::new(1880.0, 1040.0, 32.0, 32.0);
            let (x, y) = place_near_tray(icon, 400.0, 1000.0, WORK_BOTTOM, 8.0);
            assert!(inside(x, y, 400.0, 1000.0, WORK_BOTTOM), "({x},{y})");
            assert_eq!(x, 1920.0 - 400.0); // clamped against the right edge
        }

        #[test]
        fn top_taskbar_opens_below() {
            let work = Rect::new(0.0, 48.0, 1920.0, 1032.0);
            let icon = Rect::new(1700.0, 8.0, 32.0, 32.0);
            let (_, y) = place_near_tray(icon, 400.0, 600.0, work, 8.0);
            assert_eq!(y, 48.0 + 8.0);
        }

        #[test]
        fn left_taskbar_opens_to_the_right() {
            let work = Rect::new(64.0, 0.0, 1856.0, 1080.0);
            let icon = Rect::new(16.0, 1000.0, 32.0, 32.0);
            let (x, y) = place_near_tray(icon, 400.0, 600.0, work, 8.0);
            assert_eq!(x, 64.0 + 8.0);
            assert!(inside(x, y, 400.0, 600.0, work));
        }

        #[test]
        fn right_taskbar_opens_to_the_left() {
            let work = Rect::new(0.0, 0.0, 1856.0, 1080.0);
            let icon = Rect::new(1872.0, 1000.0, 32.0, 32.0);
            let (x, y) = place_near_tray(icon, 400.0, 600.0, work, 8.0);
            assert_eq!(x, 1856.0 - 8.0 - 400.0);
            assert!(inside(x, y, 400.0, 600.0, work));
        }

        #[test]
        fn auto_hide_taskbar_opens_above_icon() {
            let icon = Rect::new(1700.0, 1040.0, 32.0, 32.0);
            let (_, y) = place_near_tray(icon, 400.0, 600.0, MON, 8.0);
            assert_eq!(y, 1040.0 - 8.0 - 600.0);
        }

        #[test]
        fn secondary_monitor_with_negative_origin_and_high_dpi() {
            // 4K monitor at 200% to the left of the primary.
            let work = Rect::new(-3840.0, 0.0, 3840.0, 2064.0);
            let icon = Rect::new(-200.0, 2080.0, 48.0, 48.0);
            let (w, h) = (800.0, 1600.0);
            let (x, y) = place_near_tray(icon, w, h, work, 16.0);
            assert!(inside(x, y, w, h, work), "({x},{y})");
            assert_eq!(y, 2064.0 - 16.0 - h);
        }

        #[test]
        fn clamp_pins_top_left_when_larger_than_area() {
            let (x, y) = clamp_into(500.0, 500.0, 2000.0, 1200.0, WORK_BOTTOM);
            assert_eq!((x, y), (0.0, 0.0));
        }

        #[test]
        fn clamp_pulls_partly_offscreen_window_back() {
            let (x, y) = clamp_into(1700.0, 900.0, 400.0, 600.0, WORK_BOTTOM);
            assert_eq!((x, y), (1520.0, 432.0));
        }

        #[test]
        fn free_anchor_returns_to_base_after_shrink() {
            // A taller panel is pushed up to fit the work area; when it shrinks
            // again the base (chosen) y is restored instead of drifting upward.
            let base = (100.0, 100.0);
            let grown = clamp_into(base.0, base.1, 400.0, 1000.0, WORK_BOTTOM);
            assert_eq!(grown.1, 32.0);
            let shrunk = clamp_into(base.0, base.1, 400.0, 600.0, WORK_BOTTOM);
            assert_eq!(shrunk, (100.0, 100.0));
        }

        #[test]
        fn best_area_picks_largest_overlap() {
            let left = Rect::new(-1920.0, 0.0, 1920.0, 1040.0);
            let window = Rect::new(-100.0, 100.0, 400.0, 600.0);
            assert_eq!(best_area(window, &[left, WORK_BOTTOM]), Some(WORK_BOTTOM));
        }

        #[test]
        fn best_area_none_when_monitor_is_gone() {
            let window = Rect::new(-1500.0, 100.0, 400.0, 600.0);
            assert_eq!(best_area(window, &[WORK_BOTTOM]), None);
        }
    }
}

// ---------------------------------------------------------------------------
// Windows & Linux — borderless always-on-top WebviewWindow popover.
// ---------------------------------------------------------------------------
#[cfg(not(target_os = "macos"))]
mod other {
    use super::geom::{self, Rect};
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
    use std::sync::Mutex;
    use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, Position, Size, WebviewWindow};
    use tauri_plugin_store::StoreExt;

    static INITIALIZED: AtomicBool = AtomicBool::new(false);
    static VISIBLE: AtomicBool = AtomicBool::new(false);
    static LAST_AUTO_HIDE_MS: AtomicI64 = AtomicI64::new(0);
    /// True while the user drags the panel by its handle. Placement is left
    /// alone during a drag so it doesn't fight the pointer.
    static DRAGGING: AtomicBool = AtomicBool::new(false);

    /// How the panel is currently placed. Re-applied whenever the window
    /// resizes: the frontend grows the window to fit its content *after* it is
    /// shown, so a placement computed for the old height would push the bottom
    /// under the taskbar.
    #[derive(Clone, Copy, Debug)]
    enum Anchor {
        /// Default: next to the tray icon (physical rect).
        Tray(Rect),
        /// User-chosen (or saved) top-left: clamp that spot for the window's
        /// current size. Keeping the base means a panel that was pushed up to
        /// fit taller content returns to the chosen spot when it shrinks again.
        Free { x: f64, y: f64 },
    }
    static ANCHOR: Mutex<Option<Anchor>> = Mutex::new(None);

    /// When the panel is open and the user clicks the tray icon, the click first
    /// moves focus away from the panel — firing a blur that hides it — and only
    /// then delivers the tray click. Without a guard the tray handler would see a
    /// now-hidden panel and immediately reopen it. Swallow tray clicks that land
    /// within this window after a focus-loss hide.
    const REOPEN_GUARD_MS: i64 = 350;
    /// Gap in logical pixels between the tray icon / taskbar and the panel.
    const PANEL_GAP: f64 = 8.0;
    /// `settings.json` key holding the user's last dragged-to position, as
    /// physical desktop pixels `{ "x": i32, "y": i32 }` (window top-left).
    const POSITION_STORE_KEY: &str = "panelPosition";

    fn now_ms() -> i64 {
        // Monotonic clock for the reopen/drag guards: a backward wall-clock jump
        // (NTP step, manual change, VM/sleep resume) must not wedge the tray
        // toggle by making the guard window appear arbitrarily long.
        use std::sync::OnceLock;
        use std::time::Instant;
        static EPOCH: OnceLock<Instant> = OnceLock::new();
        EPOCH.get_or_init(Instant::now).elapsed().as_millis() as i64
    }

    fn set_anchor(anchor: Option<Anchor>) {
        if let Ok(mut guard) = ANCHOR.lock() {
            *guard = anchor;
        }
    }

    fn anchor() -> Option<Anchor> {
        ANCHOR.lock().ok().and_then(|g| *g)
    }

    /// Tray rects are physical pixels on Windows; treat both variants as such
    /// (matches the previous behavior).
    fn icon_rect(position: &Position, size: &Size) -> Rect {
        let (x, y) = match position {
            Position::Physical(p) => (p.x as f64, p.y as f64),
            Position::Logical(p) => (p.x, p.y),
        };
        let (w, h) = match size {
            Size::Physical(s) => (s.width as f64, s.height as f64),
            Size::Logical(s) => (s.width, s.height),
        };
        Rect::new(x, y, w, h)
    }

    fn monitor_bounds(m: &Monitor) -> Rect {
        Rect::new(
            m.position().x as f64,
            m.position().y as f64,
            m.size().width as f64,
            m.size().height as f64,
        )
    }

    fn monitor_work_area(m: &Monitor) -> Rect {
        let wa = m.work_area();
        let r = Rect::new(
            wa.position.x as f64,
            wa.position.y as f64,
            wa.size.width as f64,
            wa.size.height as f64,
        );
        // Guard against a platform reporting an empty work area.
        if r.w > 0.0 && r.h > 0.0 { r } else { monitor_bounds(m) }
    }

    fn window_rect(window: &WebviewWindow) -> Option<Rect> {
        let pos = window.outer_position().ok()?;
        let size = window.outer_size().ok()?;
        Some(Rect::new(
            pos.x as f64,
            pos.y as f64,
            size.width as f64,
            size.height as f64,
        ))
    }

    fn load_saved_position(app_handle: &AppHandle) -> Option<(f64, f64)> {
        let store = app_handle.store("settings.json").ok()?;
        let value = store.get(POSITION_STORE_KEY)?;
        let x = value.get("x")?.as_i64()?;
        let y = value.get("y")?.as_i64()?;
        Some((x as f64, y as f64))
    }

    fn write_saved_position(app_handle: &AppHandle, position: Option<(i32, i32)>) {
        let Ok(store) = app_handle.store("settings.json") else {
            return;
        };
        match position {
            Some((x, y)) => store.set(POSITION_STORE_KEY, serde_json::json!({ "x": x, "y": y })),
            None => {
                store.delete(POSITION_STORE_KEY);
            }
        }
        if let Err(e) = store.save() {
            log::warn!("panel: failed to save position: {}", e);
        }
    }

    /// Move the window to satisfy the current anchor, using its current size.
    fn apply_anchor(window: &WebviewWindow) {
        let Some(anchor) = anchor() else {
            return;
        };
        let Some(current) = window_rect(window) else {
            return;
        };
        let monitors = match window.available_monitors() {
            Ok(m) => m,
            Err(e) => {
                log::warn!("panel: failed to get monitors: {}", e);
                return;
            }
        };

        let target = match anchor {
            Anchor::Tray(icon) => {
                let (cx, cy) = icon.center();
                let monitor = monitors
                    .iter()
                    .find(|m| monitor_bounds(m).contains(cx, cy))
                    .cloned()
                    .or_else(|| window.primary_monitor().ok().flatten());
                let Some(monitor) = monitor else {
                    log::warn!("panel: no monitor available");
                    return;
                };
                geom::place_near_tray(
                    icon,
                    current.w,
                    current.h,
                    monitor_work_area(&monitor),
                    PANEL_GAP * monitor.scale_factor(),
                )
            }
            Anchor::Free { x, y } => {
                let areas: Vec<Rect> = monitors.iter().map(monitor_work_area).collect();
                let area = geom::best_area(current, &areas)
                    .or_else(|| window.primary_monitor().ok().flatten().map(|m| monitor_work_area(&m)));
                let Some(area) = area else {
                    return;
                };
                geom::clamp_into(x, y, current.w, current.h, area)
            }
        };

        let (x, y) = (target.0.round() as i32, target.1.round() as i32);
        if x != current.x as i32 || y != current.y as i32 {
            if let Err(e) = window.set_position(PhysicalPosition::new(x, y)) {
                log::warn!("panel: set_position failed: {}", e);
            }
        }
    }

    /// Choose where to open the panel: the user's saved spot if it is still on
    /// a connected monitor, otherwise next to the tray icon.
    fn place_for_show(app_handle: &AppHandle, tray_icon: Option<Rect>) {
        let Some(window) = app_handle.get_webview_window("main") else {
            return;
        };

        if let Some((x, y)) = load_saved_position(app_handle) {
            let on_screen = match (window.outer_size(), window.available_monitors()) {
                (Ok(size), Ok(monitors)) => {
                    let rect = Rect::new(x, y, size.width as f64, size.height as f64);
                    let areas: Vec<Rect> = monitors.iter().map(monitor_work_area).collect();
                    geom::best_area(rect, &areas).is_some()
                }
                _ => false,
            };
            if on_screen {
                let _ = window.set_position(PhysicalPosition::new(x as i32, y as i32));
                set_anchor(Some(Anchor::Free { x: x as f64, y: y as f64 }));
                apply_anchor(&window);
                return;
            }
            log::info!("panel: saved position is off-screen, using tray placement");
        }

        let anchor = match tray_icon {
            Some(icon) => Anchor::Tray(icon),
            None => {
                // No tray rect to anchor against: keep the current spot as the base.
                let (x, y) = window
                    .outer_position()
                    .map(|p| (p.x as f64, p.y as f64))
                    .unwrap_or((0.0, 0.0));
                Anchor::Free { x, y }
            }
        };
        set_anchor(Some(anchor));
        apply_anchor(&window);
    }

    fn is_visible(app_handle: &AppHandle) -> bool {
        let _ = app_handle;
        VISIBLE.load(Ordering::SeqCst)
    }

    fn show(app_handle: &AppHandle) {
        if let Some(window) = app_handle.get_webview_window("main") {
            // The caller positioned the window first; reveal and focus it. The
            // first show is also what boots the WebView2 page (a window that has
            // never been on-screen doesn't run its scripts on Windows), so the
            // frontend bootstraps + probes here.
            let _ = window.show();
            let _ = window.set_focus();
            VISIBLE.store(true, Ordering::SeqCst);
        }
    }

    fn tray_icon_rect(app_handle: &AppHandle) -> Option<Rect> {
        let Some(tray) = app_handle.tray_by_id("tray") else {
            log::debug!("panel: tray icon not found");
            return None;
        };
        match tray.rect() {
            Ok(Some(rect)) => Some(icon_rect(&rect.position, &rect.size)),
            Ok(None) => {
                log::debug!("panel: tray rect not available yet");
                None
            }
            Err(e) => {
                log::warn!("panel: failed to get tray rect: {}", e);
                None
            }
        }
    }

    pub fn init(app_handle: &AppHandle) -> tauri::Result<()> {
        if INITIALIZED.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        let Some(window) = app_handle.get_webview_window("main") else {
            log::warn!("panel init: main window not found");
            return Ok(());
        };

        // Popover behavior: floats above other windows, stays out of the taskbar
        // and Alt+Tab (skip_taskbar sets WS_EX_TOOLWINDOW on Windows).
        let _ = window.set_always_on_top(true);
        let _ = window.set_skip_taskbar(true);

        let handle = app_handle.clone();
        let win = window.clone();
        window.on_window_event(move |event| match event {
            // Dismiss when the user clicks away — the analog of NSPanel resign-key.
            tauri::WindowEvent::Focused(false) => {
                if super::keep_window_open(&handle) {
                    return;
                }
                LAST_AUTO_HIDE_MS.store(now_ms(), Ordering::SeqCst);
                hide_panel(&handle);
            }
            // Content-driven resizes (and DPI changes) re-apply the placement so
            // the panel always stays fully inside the work area.
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                if !DRAGGING.load(Ordering::SeqCst) {
                    apply_anchor(&win);
                }
            }
            _ => {}
        });

        Ok(())
    }

    /// Show the panel (initializing if needed) at its saved spot or the tray.
    pub fn show_panel(app_handle: &AppHandle) {
        let _ = init(app_handle);
        place_for_show(app_handle, tray_icon_rect(app_handle));
        show(app_handle);
    }

    /// Hide the panel.
    pub fn hide_panel(app_handle: &AppHandle) {
        if let Some(window) = app_handle.get_webview_window("main") {
            let _ = window.hide();
        }
        VISIBLE.store(false, Ordering::SeqCst);
        // A drag can't outlive the panel (and a lost mouseup must not leave
        // placement disabled).
        DRAGGING.store(false, Ordering::SeqCst);
    }

    /// Toggle panel visibility. Used by the global shortcut handler.
    pub fn toggle_panel(app_handle: &AppHandle) {
        if is_visible(app_handle) {
            log::debug!("toggle_panel: hiding panel");
            hide_panel(app_handle);
        } else {
            log::debug!("toggle_panel: showing panel");
            show_panel(app_handle);
        }
    }

    /// Handle a left-click on the tray icon: toggle the panel, positioning it at
    /// the clicked icon rect when showing.
    pub fn handle_tray_click(app_handle: &AppHandle, position: Position, size: Size) {
        if now_ms() - LAST_AUTO_HIDE_MS.load(Ordering::SeqCst) < REOPEN_GUARD_MS {
            // The same click just closed the panel via focus-loss; leave it closed.
            log::debug!("tray click: ignored (just auto-hid on blur)");
            return;
        }
        if is_visible(app_handle) {
            log::debug!("tray click: hiding panel");
            hide_panel(app_handle);
        } else {
            log::debug!("tray click: showing panel");
            let _ = init(app_handle);
            // Position before showing so the panel never flashes at its old location.
            place_for_show(app_handle, Some(icon_rect(&position, &size)));
            show(app_handle);
        }
    }

    /// Called by the frontend drag handle. While dragging, resize-driven
    /// placement is paused. On drag end (`save` = the pointer actually moved)
    /// the panel becomes free-floating, is clamped into the work area, and the
    /// spot is remembered for the next time the panel opens.
    pub fn set_dragging(app_handle: &AppHandle, dragging: bool, save: bool) {
        DRAGGING.store(dragging, Ordering::SeqCst);
        if dragging || !save {
            return;
        }
        let Some(window) = app_handle.get_webview_window("main") else {
            return;
        };
        // Remember the spot the pointer chose, then clamp for the current size.
        let Ok(base) = window.outer_position() else {
            log::warn!("panel: failed to read position after drag");
            return;
        };
        set_anchor(Some(Anchor::Free {
            x: base.x as f64,
            y: base.y as f64,
        }));
        apply_anchor(&window);
        match window.outer_position() {
            Ok(pos) => write_saved_position(app_handle, Some((pos.x, pos.y))),
            Err(e) => log::warn!("panel: failed to read position after drag: {}", e),
        }
    }

    /// Forget the saved position and snap back next to the tray icon.
    pub fn reset_position(app_handle: &AppHandle) {
        write_saved_position(app_handle, None);
        let Some(window) = app_handle.get_webview_window("main") else {
            return;
        };
        if let Some(icon) = tray_icon_rect(app_handle) {
            set_anchor(Some(Anchor::Tray(icon)));
            apply_anchor(&window);
        }
    }
}
