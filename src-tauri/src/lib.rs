mod accounts;
#[cfg(target_os = "macos")]
mod app_nap;
mod autostart_handoff;
mod config;
mod legacy_install;
mod legacy_migration;
mod local_http_api;
mod log_path;
mod panel;
mod plugin_engine;
mod provider_credentials;
mod tray;
#[cfg(target_os = "macos")]
mod webkit_config;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;
use tauri::Emitter;
use tauri_plugin_log::{Target, TargetKind};
use uuid::Uuid;

#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const GLOBAL_SHORTCUT_STORE_KEY: &str = "globalShortcut";
// Default panel hotkey when none is stored. Registered on startup so the panel
// always has a working shortcut even if the settings file doesn't carry one
// (Ctrl+Shift+U on Windows / Cmd+Shift+U on macOS).
const DEFAULT_GLOBAL_SHORTCUT: &str = "CommandOrControl+Shift+U";
// Records the last day the app ran. Upstream also sent an anonymous "app_started"
// analytics event here; this Windows fork removes that third-party telemetry, so
// the marker is now only a local, no-network once-per-day bookkeeping value.
const DAILY_ACTIVE_TRACKED_DAY_KEY: &str = "analytics.daily_active_day";
const MAX_CONCURRENT_PROBES: usize = 4;

fn probe_worker_count(plugin_count: usize) -> usize {
    plugin_count.min(MAX_CONCURRENT_PROBES)
}

fn today_utc_ymd() -> String {
    let date = time::OffsetDateTime::now_utc().date();
    format!(
        "{:04}-{:02}-{:02}",
        date.year(),
        date.month() as u8,
        date.day()
    )
}

fn should_track_daily_active(last_tracked_day: Option<&str>, today: &str) -> bool {
    match last_tracked_day {
        Some(day) => day != today,
        None => true,
    }
}

#[cfg(desktop)]
fn track_daily_active_if_needed(app_handle: &tauri::AppHandle) {
    use tauri_plugin_store::StoreExt;

    let today = today_utc_ymd();

    let store = match app_handle.store("settings.json") {
        Ok(store) => store,
        Err(error) => {
            log::warn!(
                "Failed to access settings store for daily active marker: {}",
                error
            );
            return;
        }
    };

    let last_tracked_day = store
        .get(DAILY_ACTIVE_TRACKED_DAY_KEY)
        .and_then(|value| value.as_str().map(|value| value.to_string()));

    if !should_track_daily_active(last_tracked_day.as_deref(), &today) {
        return;
    }

    // Upstream emitted an anonymous analytics event here; the Windows fork has no
    // telemetry, so we just record the day locally for the once-per-day gate.
    store.set(
        DAILY_ACTIVE_TRACKED_DAY_KEY,
        serde_json::Value::String(today),
    );
    if let Err(error) = store.save() {
        log::warn!("Failed to save daily active marker: {}", error);
    }
}

#[cfg(not(desktop))]
fn track_daily_active_if_needed(app_handle: &tauri::AppHandle) {
    // Telemetry removed in the Windows fork.
    let _ = app_handle;
}

#[cfg(desktop)]
fn seconds_until_next_utc_day(now: time::OffsetDateTime) -> u64 {
    let now_time = now.time();
    let seconds_since_midnight = u64::from(now_time.hour()) * 60 * 60
        + u64::from(now_time.minute()) * 60
        + u64::from(now_time.second());
    let seconds_until_next_day = 86_400_u64.saturating_sub(seconds_since_midnight);
    if seconds_until_next_day == 0 {
        86_400
    } else {
        seconds_until_next_day
    }
}

#[cfg(desktop)]
fn spawn_daily_active_rollover_tracker(app_handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        loop {
            let sleep_for = std::time::Duration::from_secs(seconds_until_next_utc_day(
                time::OffsetDateTime::now_utc(),
            ));
            std::thread::sleep(sleep_for);
            track_daily_active_if_needed(&app_handle);
        }
    });
}

// --- Windows background refresh -------------------------------------------------
// On Windows a hidden WebView2 window suspends its page scripts, so the
// frontend's JS auto-refresh only runs while the panel is open. This Rust loop
// re-probes the enabled providers on the configured interval regardless of the
// panel, keeping the cached usage and the local HTTP API fresh and updating the
// tray tooltip so usage is glanceable on hover. macOS/Linux keep the hidden
// webview alive, so they don't need this.

#[cfg(target_os = "windows")]
fn read_auto_update_interval_minutes(app_handle: &tauri::AppHandle) -> u64 {
    use tauri_plugin_store::StoreExt;
    if let Ok(store) = app_handle.store("settings.json") {
        if let Some(minutes) = store.get("autoUpdateInterval").and_then(|v| v.as_u64()) {
            if minutes > 0 {
                return minutes;
            }
        }
    }
    15
}

/// Read `startOnLogin` from the settings store file directly so startup
/// reconciliation can tell "no preference saved yet" (default false) apart from
/// an unreadable or malformed file. The plugin store swallows load errors and
/// would look identical to an explicit false, letting startup remove a valid
/// login item on a transient read failure.
#[cfg(all(desktop, not(target_os = "windows")))]
fn read_start_on_login_from_path(path: &std::path::Path) -> Result<bool, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(format!("failed to read {}: {error}", path.display())),
    };
    let value: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("failed to parse {}: {error}", path.display()))?;
    let object = value
        .as_object()
        .ok_or_else(|| format!("{} does not contain a JSON object", path.display()))?;
    match object.get("startOnLogin") {
        None => Ok(false),
        Some(serde_json::Value::Bool(enabled)) => Ok(*enabled),
        Some(_) => Err(format!(
            "{} has a non-boolean startOnLogin value",
            path.display()
        )),
    }
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn read_start_on_login_setting(app_handle: &tauri::AppHandle) -> Result<bool, String> {
    let path = tauri_plugin_store::resolve_store_path(app_handle, "settings.json")
        .map_err(|error| format!("failed to resolve settings path: {error}"))?;
    read_start_on_login_from_path(&path)
}

/// Build a one-line "Provider: Metric NN%" summary for the tray tooltip, using
/// the provider's first progress metric (falling back to its first badge).
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn summarize_output(output: &plugin_engine::runtime::PluginOutput) -> Option<String> {
    use plugin_engine::runtime::MetricLine;
    let account_label = output
        .account_id
        .as_deref()
        .and(output.account_label.as_deref())
        .map(str::trim)
        .filter(|label| !label.is_empty());
    let name = match account_label {
        Some(label) => format!("{} ({})", output.display_name, label),
        None => output.display_name.clone(),
    };
    for line in &output.lines {
        if let MetricLine::Progress {
            label, used, limit, ..
        } = line
        {
            let pct = if *limit > 0.0 {
                (used / limit * 100.0).round() as i64
            } else {
                0
            };
            return Some(format!("{}: {} {}%", name, label, pct));
        }
    }
    for line in &output.lines {
        if let MetricLine::Badge { label, text, .. } = line {
            return Some(format!("{}: {} {}", name, label, text));
        }
    }
    None
}

#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn background_refresh_targets(
    provider_accounts: &[accounts::ProviderAccount],
    provider_id: &str,
) -> Vec<accounts::ProviderAccount> {
    provider_accounts
        .iter()
        .filter(|account| {
            account.provider_id == provider_id
                && account.enabled
                && account.kind != accounts::AccountKind::Fixture
                && !account.matches_default
        })
        .cloned()
        .collect()
}

#[cfg(target_os = "windows")]
fn refresh_enabled_providers(app_handle: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};

    let state = app_handle.state::<Mutex<AppState>>();
    let (plugins, app_data_dir, app_version) = {
        let Ok(locked) = state.lock() else {
            return;
        };
        (
            locked.plugins.clone(),
            locked.app_data_dir.clone(),
            locked.app_version.clone(),
        )
    };

    let known_ids: Vec<String> = plugins.iter().map(|p| p.manifest.id.clone()).collect();
    let enabled = local_http_api::enabled_plugin_ids(&app_data_dir, &known_ids);
    if enabled.is_empty() {
        // Reset the tooltip so it doesn't keep showing a stale provider summary
        // after the user disables every provider.
        if let Some(tray) = app_handle.tray_by_id("tray") {
            let _ = tray.set_tooltip(Some("QuackQuota"));
        }
        return;
    }

    log::info!("background refresh: probing {:?}", enabled);
    let mut summary: Vec<String> = Vec::new();
    let provider_accounts = accounts::list_accounts(&plugins, &app_data_dir);
    for plugin in plugins.iter().filter(|p| enabled.contains(&p.manifest.id)) {
        let targets = background_refresh_targets(&provider_accounts, &plugin.manifest.id);
        for account in targets {
            let probe_account = accounts::ProbeAccount::from_provider_account(&account);
            let output =
                accounts::probe_account(plugin, &app_data_dir, &app_version, &probe_account);
            let has_error = output.lines.iter().any(|line| {
                matches!(line, plugin_engine::runtime::MetricLine::Badge { label, .. } if label == "Error")
            });
            if !has_error {
                local_http_api::cache_successful_output(&output);
                if let Some(line) = summarize_output(&output) {
                    summary.push(line);
                }
            }
            let _ = app_handle.emit(
                "probe:result",
                ProbeResult {
                    batch_id: "background".to_string(),
                    output,
                },
            );
        }
    }

    if let Some(tray) = app_handle.tray_by_id("tray") {
        let tooltip = if summary.is_empty() {
            "QuackQuota".to_string()
        } else {
            summary.join("\n")
        };
        let _ = tray.set_tooltip(Some(&tooltip));
    }
}

#[cfg(target_os = "windows")]
fn spawn_background_refresh(app_handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        // Let startup settle (webview + first JS probe) before the first pass.
        std::thread::sleep(std::time::Duration::from_secs(5));
        loop {
            refresh_enabled_providers(&app_handle);
            let minutes = read_auto_update_interval_minutes(&app_handle);
            std::thread::sleep(std::time::Duration::from_secs(minutes.saturating_mul(60)));
        }
    });
}

#[cfg(desktop)]
fn managed_shortcut_slot() -> &'static Mutex<Option<String>> {
    static SLOT: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// Shared shortcut handler that toggles the panel when the shortcut is pressed.
#[cfg(desktop)]
fn handle_global_shortcut(
    app: &tauri::AppHandle,
    event: tauri_plugin_global_shortcut::ShortcutEvent,
) {
    if event.state == ShortcutState::Pressed {
        log::debug!("Global shortcut triggered");
        panel::toggle_panel(app);
    }
}

pub struct AppState {
    pub plugins: Vec<plugin_engine::manifest::LoadedPlugin>,
    pub app_data_dir: PathBuf,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMeta {
    pub id: String,
    pub name: String,
    pub icon_url: String,
    pub brand_color: Option<String>,
    pub lines: Vec<ManifestLineDto>,
    pub links: Vec<PluginLinkDto>,
    /// Ordered list of primary metric candidates (sorted by primaryOrder).
    /// Frontend picks the first one that exists in runtime data.
    pub primary_candidates: Vec<String>,
    /// Label of the progress line marked `"period": "weekly"`, if any.
    /// Drives the menubar weekly-metric preference.
    pub weekly_candidate: Option<String>,
    /// Whether the plugin opted into host-managed multi-account support.
    pub accounts_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestLineDto {
    #[serde(rename = "type")]
    pub line_type: String,
    pub label: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginLinkDto {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeBatchStarted {
    pub batch_id: String,
    pub plugin_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub batch_id: String,
    pub output: plugin_engine::runtime::PluginOutput,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeBatchComplete {
    pub batch_id: String,
}

#[tauri::command]
fn init_panel(app_handle: tauri::AppHandle) {
    panel::init(&app_handle).expect("Failed to initialize panel");
}

#[tauri::command]
fn hide_panel(app_handle: tauri::AppHandle) {
    panel::hide_panel(&app_handle);
}

#[tauri::command]
fn set_panel_dragging(app_handle: tauri::AppHandle, dragging: bool, save: Option<bool>) {
    panel::set_dragging(&app_handle, dragging, save.unwrap_or(false));
}

#[tauri::command]
fn reset_panel_position(app_handle: tauri::AppHandle) {
    panel::reset_position(&app_handle);
}

#[tauri::command]
fn open_devtools(#[allow(unused)] app_handle: tauri::AppHandle) {
    #[cfg(debug_assertions)]
    {
        use tauri::Manager;
        if let Some(window) = app_handle.get_webview_window("main") {
            window.open_devtools();
        }
    }
}

type ProbeJob = (
    plugin_engine::manifest::LoadedPlugin,
    accounts::ProbeAccount,
);

fn select_probe_jobs(
    plugins: &[plugin_engine::manifest::LoadedPlugin],
    provider_accounts: &[accounts::ProviderAccount],
    plugin_ids: Option<&[String]>,
    account_ids: Option<&[String]>,
) -> Vec<ProbeJob> {
    let plugin_by_id: HashMap<&str, &plugin_engine::manifest::LoadedPlugin> = plugins
        .iter()
        .map(|plugin| (plugin.manifest.id.as_str(), plugin))
        .collect();
    let requested_account_ids: Option<Vec<&str>> = account_ids
        .map(|ids| {
            ids.iter()
                .map(|id| id.trim())
                .filter(|id| !id.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|ids| !ids.is_empty());

    let mut selected: Vec<&accounts::ProviderAccount> = Vec::new();
    if let Some(ids) = requested_account_ids {
        let mut seen = HashSet::new();
        for key in ids {
            if !seen.insert(key.to_string()) {
                continue;
            }
            if let Some(account) = provider_accounts.iter().find(|account| {
                account.id == key
                    && account.enabled
                    && !account.matches_default
                    && plugin_by_id.contains_key(account.provider_id.as_str())
            }) {
                selected.push(account);
            }
        }
    } else if let Some(ids) = plugin_ids {
        let mut seen = HashSet::new();
        for provider_id in ids {
            if !seen.insert(provider_id.as_str()) {
                continue;
            }
            if !plugin_by_id.contains_key(provider_id.as_str()) {
                continue;
            }
            for account in provider_accounts.iter().filter(|account| {
                account.provider_id == *provider_id && account.enabled && !account.matches_default
            }) {
                selected.push(account);
            }
        }
    } else {
        for account in provider_accounts
            .iter()
            .filter(|account| account.enabled && !account.matches_default)
        {
            if plugin_by_id.contains_key(account.provider_id.as_str()) {
                selected.push(account);
            }
        }
    }

    selected
        .into_iter()
        .filter_map(|account| {
            let plugin = *plugin_by_id.get(account.provider_id.as_str())?;
            Some((
                plugin.clone(),
                accounts::ProbeAccount::from_provider_account(account),
            ))
        })
        .collect()
}

#[tauri::command]
async fn start_probe_batch(
    app_handle: tauri::AppHandle,
    state: tauri::State<'_, Mutex<AppState>>,
    batch_id: Option<String>,
    plugin_ids: Option<Vec<String>>,
    account_ids: Option<Vec<String>>,
) -> Result<ProbeBatchStarted, String> {
    let batch_id = batch_id
        .and_then(|id| {
            let trimmed = id.trim().to_string();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        })
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let (plugins, app_data_dir, app_version) = {
        let locked = state.lock().map_err(|e| e.to_string())?;
        (
            locked.plugins.clone(),
            locked.app_data_dir.clone(),
            locked.app_version.clone(),
        )
    };

    let provider_accounts = accounts::list_accounts(&plugins, &app_data_dir);
    let selected_jobs = select_probe_jobs(
        &plugins,
        &provider_accounts,
        plugin_ids.as_deref(),
        account_ids.as_deref(),
    );

    let mut response_plugin_ids: Vec<String> = Vec::new();
    let mut seen_providers: HashSet<String> = HashSet::new();
    for (_, account) in &selected_jobs {
        if seen_providers.insert(account.provider_id.clone()) {
            response_plugin_ids.push(account.provider_id.clone());
        }
    }

    log::info!(
        "probe batch {} starting: {:?}",
        batch_id,
        response_plugin_ids
    );

    if selected_jobs.is_empty() {
        let _ = app_handle.emit(
            "probe:batch-complete",
            ProbeBatchComplete {
                batch_id: batch_id.clone(),
            },
        );
        return Ok(ProbeBatchStarted {
            batch_id,
            plugin_ids: response_plugin_ids,
        });
    }

    let selected_count = selected_jobs.len();
    let worker_count = probe_worker_count(selected_count);
    if worker_count < selected_count {
        log::info!(
            "probe batch {} using {} workers for {} accounts",
            batch_id,
            worker_count,
            selected_count
        );
    }

    let remaining = Arc::new(AtomicUsize::new(selected_count));
    let probe_queue = Arc::new(Mutex::new(
        selected_jobs.into_iter().collect::<VecDeque<_>>(),
    ));

    for _ in 0..worker_count {
        let handle = app_handle.clone();
        let completion_handle = app_handle.clone();
        let bid = batch_id.clone();
        let completion_bid = batch_id.clone();
        let data_dir = app_data_dir.clone();
        let version = app_version.clone();
        let counter = Arc::clone(&remaining);
        let queue = Arc::clone(&probe_queue);

        tauri::async_runtime::spawn_blocking(move || {
            loop {
                let job = {
                    let mut queue = queue
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    queue.pop_front()
                };

                let Some((plugin, account)) = job else {
                    break;
                };

                let provider_id = account.provider_id.clone();
                let account_id = account.id.clone();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    accounts::probe_account(&plugin, &data_dir, &version, &account)
                }));

                match result {
                    Ok(output) => {
                        let has_error = output.lines.iter().any(|line| {
                            matches!(line, plugin_engine::runtime::MetricLine::Badge { label, .. } if label == "Error")
                        });
                        if has_error {
                            log::warn!(
                                "probe {} account {} completed with error",
                                provider_id,
                                account_id
                            );
                        } else {
                            log::info!(
                                "probe {} account {} completed ok ({} lines)",
                                provider_id,
                                account_id,
                                output.lines.len()
                            );
                            local_http_api::cache_successful_output(&output);
                        }
                        let _ = handle.emit(
                            "probe:result",
                            ProbeResult {
                                batch_id: bid.clone(),
                                output,
                            },
                        );
                    }
                    Err(_) => {
                        log::error!("probe {} account {} panicked", provider_id, account_id);
                    }
                }

                if counter.fetch_sub(1, Ordering::SeqCst) == 1 {
                    log::info!("probe batch {} complete", completion_bid);
                    let _ = completion_handle.emit(
                        "probe:batch-complete",
                        ProbeBatchComplete {
                            batch_id: completion_bid.clone(),
                        },
                    );
                }
            }
        });
    }

    Ok(ProbeBatchStarted {
        batch_id,
        plugin_ids: response_plugin_ids,
    })
}

#[tauri::command]
fn get_log_path(app_handle: tauri::AppHandle) -> Result<String, String> {
    log_path::for_app(&app_handle).map(|path| path.to_string_lossy().to_string())
}

/// Update the global shortcut registration.
/// Pass `null` to disable the shortcut, or a shortcut string like "CommandOrControl+Shift+U".
#[cfg(desktop)]
#[tauri::command]
fn update_global_shortcut(
    app_handle: tauri::AppHandle,
    shortcut: Option<String>,
) -> Result<(), String> {
    let global_shortcut = app_handle.global_shortcut();
    let normalized_shortcut = shortcut.and_then(|value| {
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    let mut managed_shortcut = managed_shortcut_slot()
        .lock()
        .map_err(|e| format!("failed to lock managed shortcut state: {}", e))?;

    if *managed_shortcut == normalized_shortcut {
        log::debug!("Global shortcut unchanged");
        return Ok(());
    }

    let previous_shortcut = managed_shortcut.clone();
    if let Some(existing) = previous_shortcut.as_deref() {
        match global_shortcut.unregister(existing) {
            Ok(()) => {
                // Keep in-memory state aligned with actual registration state.
                *managed_shortcut = None;
            }
            Err(e) => {
                log::warn!(
                    "Failed to unregister existing shortcut '{}': {}",
                    existing,
                    e
                );
            }
        }
    }

    if let Some(shortcut) = normalized_shortcut {
        log::info!("Registering global shortcut: {}", shortcut);
        global_shortcut
            .on_shortcut(shortcut.as_str(), |app, _shortcut, event| {
                handle_global_shortcut(app, event);
            })
            .map_err(|e| format!("Failed to register shortcut '{}': {}", shortcut, e))?;
        *managed_shortcut = Some(shortcut);
    } else {
        log::info!("Global shortcut disabled");
        *managed_shortcut = None;
    }

    Ok(())
}

/// Cached provider snapshots from the last successful probes (persisted to disk
/// and kept fresh by the background refresh). The frontend hydrates its cards
/// from this on open so a transient live-probe failure never blanks a card that
/// already has known-good data.
#[tauri::command]
fn get_cached_usage() -> Vec<local_http_api::CachedPluginSnapshot> {
    local_http_api::cached_snapshots()
}

#[tauri::command]
fn list_plugins(state: tauri::State<'_, Mutex<AppState>>) -> Vec<PluginMeta> {
    let plugins = {
        let locked = state.lock().expect("plugin state poisoned");
        locked.plugins.clone()
    };
    log::debug!("list_plugins: {} plugins", plugins.len());

    plugins
        .into_iter()
        .map(|plugin| {
            // Extract primary candidates: progress lines with primary_order, sorted by order
            let mut candidates: Vec<_> = plugin
                .manifest
                .lines
                .iter()
                .filter(|line| line.line_type == "progress" && line.primary_order.is_some())
                .collect();
            candidates.sort_by_key(|line| line.primary_order.unwrap());
            let primary_candidates: Vec<String> =
                candidates.iter().map(|line| line.label.clone()).collect();

            // The weekly metric is the progress line declared `"period": "weekly"`.
            let weekly_candidate: Option<String> =
                plugin_engine::manifest::weekly_candidate(&plugin.manifest.lines)
                    .map(str::to_string);

            PluginMeta {
                id: plugin.manifest.id,
                name: plugin.manifest.name,
                icon_url: plugin.icon_data_url,
                brand_color: plugin.manifest.brand_color,
                lines: plugin
                    .manifest
                    .lines
                    .iter()
                    .map(|line| ManifestLineDto {
                        line_type: line.line_type.clone(),
                        label: line.label.clone(),
                        scope: line.scope.clone(),
                    })
                    .collect(),
                links: plugin
                    .manifest
                    .links
                    .iter()
                    .map(|link| PluginLinkDto {
                        label: link.label.clone(),
                        url: link.url.clone(),
                    })
                    .collect(),
                primary_candidates,
                weekly_candidate,
                accounts_supported: plugin.manifest.accounts,
            }
        })
        .collect()
}

#[tauri::command]
fn list_accounts(state: tauri::State<'_, Mutex<AppState>>) -> Vec<accounts::ProviderAccount> {
    let (plugins, app_data_dir) = {
        let locked = state.lock().expect("plugin state poisoned");
        (locked.plugins.clone(), locked.app_data_dir.clone())
    };
    accounts::list_accounts(&plugins, &app_data_dir)
}

#[tauri::command]
fn discover_accounts(
    state: tauri::State<'_, Mutex<AppState>>,
    provider_id: String,
) -> Vec<accounts::DiscoveredAccount> {
    let (plugins, app_data_dir, app_version) = {
        let locked = state.lock().expect("plugin state poisoned");
        (
            locked.plugins.clone(),
            locked.app_data_dir.clone(),
            locked.app_version.clone(),
        )
    };
    let Some(plugin) = plugins
        .iter()
        .find(|plugin| plugin.manifest.id == provider_id)
    else {
        log::warn!("discover_accounts: unknown provider '{}'", provider_id);
        return Vec::new();
    };
    accounts::discover_accounts(plugin, &app_data_dir, &app_version)
}

#[tauri::command]
fn add_account(
    state: tauri::State<'_, Mutex<AppState>>,
    input: accounts::AddAccountInput,
) -> Result<accounts::ProviderAccount, String> {
    let (plugins, app_data_dir, app_version) = {
        let locked = state.lock().map_err(|e| e.to_string())?;
        (
            locked.plugins.clone(),
            locked.app_data_dir.clone(),
            locked.app_version.clone(),
        )
    };
    let plugin = plugins
        .iter()
        .find(|plugin| plugin.manifest.id == input.provider_id)
        .ok_or_else(|| "Provider not found.".to_string())?;
    let store = accounts::KeyringSecretStore;
    accounts::add_account(plugin, &app_data_dir, &app_version, &store, input)
}

#[tauri::command]
fn update_account(
    state: tauri::State<'_, Mutex<AppState>>,
    id: String,
    label: Option<String>,
    enabled: Option<bool>,
) -> Result<accounts::ProviderAccount, String> {
    let app_data_dir = {
        let locked = state.lock().map_err(|e| e.to_string())?;
        locked.app_data_dir.clone()
    };
    accounts::update_account(&app_data_dir, &id, label, enabled)
}

#[tauri::command]
fn remove_account(state: tauri::State<'_, Mutex<AppState>>, id: String) -> Result<(), String> {
    let app_data_dir = {
        let locked = state.lock().map_err(|e| e.to_string())?;
        locked.app_data_dir.clone()
    };
    let store = accounts::KeyringSecretStore;
    accounts::remove_account(&app_data_dir, &id, &store)?;
    local_http_api::remove_account(&id);
    Ok(())
}

#[tauri::command]
fn capture_account(
    state: tauri::State<'_, Mutex<AppState>>,
    provider_id: String,
    label: Option<String>,
) -> Result<accounts::ProviderAccount, String> {
    let (plugins, app_data_dir, app_version) = {
        let locked = state.lock().map_err(|e| e.to_string())?;
        (
            locked.plugins.clone(),
            locked.app_data_dir.clone(),
            locked.app_version.clone(),
        )
    };
    let plugin = plugins
        .iter()
        .find(|plugin| plugin.manifest.id == provider_id)
        .ok_or_else(|| "Provider not found.".to_string())?;
    let store = accounts::KeyringSecretStore;
    accounts::capture_account(plugin, &app_data_dir, &app_version, label, &store)
}

/// Runs the one-time QuotaQuack/OpenUsage → QuackQuota data migration (see
/// `legacy_migration`). Failures are logged and stop setup before any settings
/// writer can create a default `settings.json` over the legacy settings.
fn migrate_from_legacy(app_handle: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;

    let app_data_dir = app_handle.path().app_data_dir()?;
    match legacy_migration::migrate_app_data(&app_data_dir) {
        Ok(legacy_migration::MigrationOutcome::Migrated { from, files }) => {
            log::info!(
                "migration: copied {} file(s) from {}",
                files,
                plugin_engine::host_api::redact_log_message(&from.display().to_string())
            );
        }
        Ok(outcome) => log::debug!("migration: {:?}", outcome),
        Err(error) => {
            log::error!(
                "migration from QuotaQuack/OpenUsage failed; aborting startup before settings are written: {}",
                error
            );
            return Err(error.into());
        }
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let runtime = tokio::runtime::Runtime::new().expect("Failed to create Tokio runtime");
    let _guard = runtime.enter();

    // Windows: reduce WebView2 (Chromium) throttling of timers when the panel
    // window is occluded or in the background, so the JS auto-refresh interval
    // stays responsive while the panel is open but not focused. (A fully hidden
    // window's webview is still suspended by Windows — that is why the panel
    // refreshes on open rather than continuously in the tray.) Loosely the
    // analog of the macOS WebKit `inactiveSchedulingPolicy` tweak; must be set
    // before any webview is created.
    #[cfg(target_os = "windows")]
    {
        // SAFETY: set at startup before any webview or extra thread is created.
        unsafe {
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                "--disable-background-timer-throttling \
                 --disable-renderer-backgrounding \
                 --disable-backgrounding-occluded-windows",
            );
        }
    }

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        // Registered FIRST: a second launch (autostart + manual, updater
        // relaunch, double-click) hands off to the running instance — surfacing
        // its panel and exiting — instead of spawning a duplicate tray icon,
        // background-refresh loop, probe set, and shortcut registration.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            panel::show_panel(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                .max_file_size(10_000_000) // 10 MB
                .level(log::LevelFilter::Trace) // Allow all levels; runtime filter via tray menu
                .level_for("hyper", log::LevelFilter::Warn)
                .level_for("reqwest", log::LevelFilter::Warn)
                .level_for("tao", log::LevelFilter::Info)
                .level_for("tauri_plugin_updater", log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().build());

    // macOS-only: the NSPanel plugin backs the menu-bar popover. On Windows/Linux
    // the panel is a regular WebviewWindow (see panel.rs), so it is not needed.
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }

    builder
        .invoke_handler(tauri::generate_handler![
            init_panel,
            hide_panel,
            set_panel_dragging,
            reset_panel_position,
            open_devtools,
            start_probe_batch,
            list_plugins,
            list_accounts,
            discover_accounts,
            add_account,
            update_account,
            remove_account,
            capture_account,
            get_cached_usage,
            get_log_path,
            legacy_install::get_legacy_quotaquack_install,
            provider_credentials::has_provider_api_key,
            provider_credentials::set_provider_api_key,
            provider_credentials::delete_provider_api_key,
            update_global_shortcut
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            #[cfg(target_os = "macos")]
            {
                app_nap::disable_app_nap();
                webkit_config::disable_webview_suspension(app.handle());
            }

            use tauri::Manager;

            let version = app.package_info().version.to_string();
            log::info!("QuackQuota v{} starting", version);

            // One-time copy of QuotaQuack's (or OpenUsage's) settings and data
            // into the new app data directory (the identifier changed in the
            // rebrand). Must complete before anything opens or writes the
            // settings store: an error stops setup instead of letting a
            // default settings.json hide the legacy settings on the next launch.
            migrate_from_legacy(app.handle())?;

            // Load config early (lazy init via OnceLock, zero-cost after)
            let _proxy = config::get_resolved_proxy();

            track_daily_active_if_needed(app.handle());
            #[cfg(desktop)]
            spawn_daily_active_rollover_tracker(app.handle().clone());

            let app_data_dir = app.path().app_data_dir().expect("no app data dir");
            let resource_dir = app.path().resource_dir().expect("no resource dir");
            let app_data_dir_tail = app_data_dir
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("unknown");
            let redacted_app_data_dir =
                plugin_engine::host_api::redact_log_message(&app_data_dir.display().to_string());
            log::debug!(
                "app_data_dir: tail={}, path={}",
                app_data_dir_tail,
                redacted_app_data_dir
            );

            let (_, plugins) = plugin_engine::initialize_plugins(&app_data_dir, &resource_dir);
            let known_plugin_ids: Vec<String> =
                plugins.iter().map(|p| p.manifest.id.clone()).collect();
            app.manage(Mutex::new(AppState {
                plugins,
                app_data_dir: app_data_dir.clone(),
                app_version: app.package_info().version.to_string(),
            }));

            local_http_api::init(&app_data_dir, known_plugin_ids);
            local_http_api::start_server();

            tray::create(app.handle())?;

            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;

            // Register the global shortcut: the user's stored choice if present,
            // otherwise a built-in default, so the panel always has a working
            // hotkey. (The stored setting can be dropped by the settings store on
            // some Windows startups, which previously left the panel with no
            // shortcut at all.)
            #[cfg(desktop)]
            {
                use tauri_plugin_store::StoreExt;

                let stored = app
                    .handle()
                    .store("settings.json")
                    .ok()
                    .and_then(|store| store.get(GLOBAL_SHORTCUT_STORE_KEY))
                    .and_then(|value| value.as_str().map(|s| s.trim().to_string()))
                    .filter(|s| !s.is_empty());
                let shortcut = stored.unwrap_or_else(|| DEFAULT_GLOBAL_SHORTCUT.to_string());

                let handle = app.handle().clone();
                log::info!("Registering global shortcut: {}", shortcut);
                if let Err(e) =
                    handle
                        .global_shortcut()
                        .on_shortcut(shortcut.as_str(), |app, _shortcut, event| {
                            handle_global_shortcut(app, event);
                        })
                {
                    log::warn!("Failed to register global shortcut '{}': {}", shortcut, e);
                } else if let Ok(mut managed_shortcut) = managed_shortcut_slot().lock() {
                    *managed_shortcut = Some(shortcut);
                } else {
                    log::warn!("Failed to store managed shortcut in memory");
                }
            }

            // Windows: reconcile the autostart registry entry with the stored
            // "start on login" preference at startup. The JS path only runs when
            // the panel (webview) is first opened — a hidden WebView2 window's
            // scripts are suspended — so without this a user who enables it and
            // never opens the panel, or who changes it out-of-band via Windows
            // Settings, would have a registry state that doesn't match the setting.
            // The new Run value must point at this executable (stale or missing
            // values are repaired by enabling it again) and be confirmed before
            // the one-time pending QuotaQuack Run-entry cleanup runs. OpenUsage
            // Run entries are never touched.
            #[cfg(target_os = "windows")]
            {
                use tauri_plugin_autostart::ManagerExt;
                use tauri_plugin_store::StoreExt;
                let want_autostart = app
                    .handle()
                    .store("settings.json")
                    .ok()
                    .and_then(|store| store.get("startOnLogin"))
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false);
                let manager = app.autolaunch();
                match manager.is_enabled() {
                    Ok(is_enabled) => {
                        if want_autostart {
                            let current_exe = std::env::current_exe().ok();
                            let expected_exe = current_exe.as_deref();
                            let new_value_confirmed = || {
                                expected_exe.is_some_and(autostart_handoff::new_run_value_confirmed)
                            };
                            let outcome = autostart_handoff::handoff_start_on_login(
                                true,
                                is_enabled && new_value_confirmed(),
                                || match manager.enable() {
                                    Ok(()) => {
                                        log::info!("autostart registered");
                                        true
                                    }
                                    Err(e) => {
                                        log::warn!("autostart registration failed: {}", e);
                                        false
                                    }
                                },
                                new_value_confirmed,
                                || {
                                    autostart_handoff::cleanup_pending_legacy_autostart(
                                        &app_data_dir,
                                    )
                                },
                            );
                            match outcome {
                                autostart_handoff::StartOnLoginHandoff::LegacyCleaned => {
                                    log::info!(
                                        "autostart confirmed; pending legacy start-on-login cleanup complete"
                                    )
                                }
                                autostart_handoff::StartOnLoginHandoff::LegacyCleanupPending => {
                                    log::warn!(
                                        "autostart confirmed; legacy start-on-login cleanup pending retry"
                                    )
                                }
                                autostart_handoff::StartOnLoginHandoff::RegistrationFailed => {
                                    log::warn!(
                                        "autostart not registered; keeping pending legacy start-on-login cleanup for retry"
                                    )
                                }
                                autostart_handoff::StartOnLoginHandoff::ConfirmationFailed => {
                                    log::warn!(
                                        "autostart Run value not confirmed for this executable; keeping pending legacy cleanup for retry"
                                    )
                                }
                                autostart_handoff::StartOnLoginHandoff::Disabled => {}
                            }
                        } else if is_enabled {
                            match manager.disable() {
                                Ok(()) => log::info!("autostart reconciled to false"),
                                Err(e) => log::warn!("autostart reconcile failed: {}", e),
                            }
                        }
                    }
                    Err(e) => log::warn!("autostart is_enabled check failed: {}", e),
                }
            }

            // macOS/other desktops: reconcile the login item/LaunchAgent with
            // the stored "start on login" preference at startup as well, so it
            // matches the setting even when the panel is never opened. Unlike
            // Windows there is no legacy Run-key handoff or cleanup here.
            // Skip entirely when settings cannot be read: defaulting to false on
            // a transient read/parse failure would remove a valid login item.
            #[cfg(all(desktop, not(target_os = "windows")))]
            {
                use tauri_plugin_autostart::ManagerExt;
                match read_start_on_login_setting(app.handle()) {
                    Ok(want_autostart) => {
                        let manager = app.autolaunch();
                        match manager.is_enabled() {
                            Ok(is_enabled) => {
                                if want_autostart && !is_enabled {
                                    match manager.enable() {
                                        Ok(()) => log::info!("autostart registered"),
                                        Err(e) => {
                                            log::warn!("autostart registration failed: {}", e)
                                        }
                                    }
                                } else if !want_autostart && is_enabled {
                                    match manager.disable() {
                                        Ok(()) => log::info!("autostart reconciled to false"),
                                        Err(e) => {
                                            log::warn!("autostart reconcile failed: {}", e)
                                        }
                                    }
                                }
                            }
                            Err(e) => log::warn!("autostart is_enabled check failed: {}", e),
                        }
                    }
                    Err(error) => {
                        log::warn!("autostart reconcile skipped: {}", error);
                    }
                }
            }

            // Windows: keep usage fresh in the background and the tray tooltip
            // live even while the panel is hidden (a hidden WebView2 window can't
            // run the JS refresh — see refresh_enabled_providers).
            #[cfg(target_os = "windows")]
            spawn_background_refresh(app.handle().clone());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_, event| match event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                local_http_api::flush_cache();
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::{
        DAILY_ACTIVE_TRACKED_DAY_KEY, MAX_CONCURRENT_PROBES, background_refresh_targets,
        probe_worker_count, seconds_until_next_utc_day, select_probe_jobs,
        should_track_daily_active, summarize_output,
    };
    use crate::accounts::{AccountIdentity, AccountKind, ProviderAccount};
    use crate::plugin_engine::runtime::{MetricLine, PluginOutput, ProgressFormat};
    use time::{Date, Month, PrimitiveDateTime, Time};

    #[cfg(all(desktop, not(target_os = "windows")))]
    #[test]
    fn start_on_login_setting_distinguishes_missing_and_unreadable() {
        use super::read_start_on_login_from_path;

        let dir = std::env::temp_dir().join(format!(
            "quackquota-start-on-login-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let missing = dir.join("missing.json");

        assert!(!read_start_on_login_from_path(&missing).unwrap());

        let write = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, body).unwrap();
            path
        };

        let enabled = write("enabled.json", r#"{"startOnLogin":true}"#);
        assert!(read_start_on_login_from_path(&enabled).unwrap());
        let disabled = write("disabled.json", r#"{"startOnLogin":false}"#);
        assert!(!read_start_on_login_from_path(&disabled).unwrap());
        let no_key = write("no-key.json", r#"{"themeMode":"dark"}"#);
        assert!(!read_start_on_login_from_path(&no_key).unwrap());

        let truncated = write("truncated.json", r#"{"startOnLogin":tr"#);
        assert!(read_start_on_login_from_path(&truncated).is_err());
        let wrong_type = write("wrong-type.json", r#"{"startOnLogin":"yes"}"#);
        assert!(read_start_on_login_from_path(&wrong_type).is_err());
        let not_object = write("array.json", r#"[]"#);
        assert!(read_start_on_login_from_path(&not_object).is_err());
        let empty = write("empty.json", "");
        assert!(read_start_on_login_from_path(&empty).is_err());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn test_loaded_plugin(id: &str) -> crate::plugin_engine::manifest::LoadedPlugin {
        crate::plugin_engine::manifest::LoadedPlugin {
            manifest: crate::plugin_engine::manifest::PluginManifest {
                schema_version: 1,
                id: id.to_string(),
                name: id.to_string(),
                version: "0.0.0".to_string(),
                entry: "plugin.js".to_string(),
                icon: "icon.svg".to_string(),
                brand_color: None,
                lines: vec![],
                links: vec![],
                accounts: true,
            },
            plugin_dir: std::path::PathBuf::from("."),
            entry_script: String::new(),
            icon_data_url: String::new(),
        }
    }

    fn test_provider_account(
        id: &str,
        provider_id: &str,
        kind: AccountKind,
        enabled: bool,
    ) -> ProviderAccount {
        ProviderAccount {
            id: id.to_string(),
            provider_id: provider_id.to_string(),
            kind,
            display_label: id.to_string(),
            config_dir: None,
            label: None,
            enabled,
            identity: None,
            fixture: None,
            matches_default: false,
        }
    }

    #[test]
    fn probe_job_selection_covers_plugin_and_account_ids() {
        let plugins = vec![test_loaded_plugin("claude"), test_loaded_plugin("codex")];
        let provider_accounts = vec![
            test_provider_account("claude", "claude", AccountKind::Default, true),
            test_provider_account("codex", "codex", AccountKind::Default, true),
            test_provider_account("claude:extra001", "claude", AccountKind::Folder, true),
            test_provider_account("claude:disabled", "claude", AccountKind::Folder, false),
            test_provider_account("codex:extra001", "codex", AccountKind::Vault, true),
        ];

        let all = select_probe_jobs(&plugins, &provider_accounts, None, None);
        let all_ids: Vec<_> = all.iter().map(|(_, account)| account.id.as_str()).collect();
        assert_eq!(
            all_ids,
            vec!["claude", "codex", "claude:extra001", "codex:extra001"]
        );

        let plugin_ids = vec![
            "codex".to_string(),
            "claude".to_string(),
            "codex".to_string(),
        ];
        let by_plugin = select_probe_jobs(&plugins, &provider_accounts, Some(&plugin_ids), None);
        let plugin_job_ids: Vec<_> = by_plugin
            .iter()
            .map(|(_, account)| account.id.as_str())
            .collect();
        assert_eq!(
            plugin_job_ids,
            vec!["codex", "codex:extra001", "claude", "claude:extra001"]
        );

        let account_ids = vec![
            "claude:extra001".to_string(),
            "claude:disabled".to_string(),
            "codex".to_string(),
            "unknown:account".to_string(),
            "claude:extra001".to_string(),
        ];
        let by_account = select_probe_jobs(
            &plugins,
            &provider_accounts,
            Some(&plugin_ids),
            Some(&account_ids),
        );
        let account_job_ids: Vec<_> = by_account
            .iter()
            .map(|(_, account)| account.id.as_str())
            .collect();
        assert_eq!(account_job_ids, vec!["claude:extra001", "codex"]);

        // Empty account_ids falls back to the plugin_ids behavior.
        let empty_accounts: Vec<String> = vec![];
        let fallback = select_probe_jobs(
            &plugins,
            &provider_accounts,
            Some(&plugin_ids),
            Some(&empty_accounts),
        );
        assert_eq!(fallback.len(), 4);
    }

    #[test]
    fn should_track_when_no_previous_day() {
        assert!(should_track_daily_active(None, "2026-02-12"));
    }

    #[test]
    fn should_not_track_when_same_day() {
        assert!(!should_track_daily_active(Some("2026-02-12"), "2026-02-12"));
    }

    #[test]
    fn should_track_when_day_changes() {
        assert!(should_track_daily_active(Some("2026-02-11"), "2026-02-12"));
    }

    #[test]
    fn daily_active_key_is_not_version_scoped() {
        assert_eq!(DAILY_ACTIVE_TRACKED_DAY_KEY, "analytics.daily_active_day");
        assert!(!DAILY_ACTIVE_TRACKED_DAY_KEY.contains("0.6.2"));
        assert!(!DAILY_ACTIVE_TRACKED_DAY_KEY.contains("0.6.3"));
    }

    #[test]
    fn rollover_sleep_waits_for_next_utc_day_boundary() {
        let now = PrimitiveDateTime::new(
            Date::from_calendar_date(2026, Month::February, 12).unwrap(),
            Time::from_hms(23, 59, 50).unwrap(),
        )
        .assume_utc();

        assert_eq!(seconds_until_next_utc_day(now), 10);
    }

    #[test]
    fn probe_worker_count_is_bounded() {
        assert_eq!(probe_worker_count(0), 0);
        assert_eq!(probe_worker_count(1), 1);
        assert_eq!(
            probe_worker_count(MAX_CONCURRENT_PROBES),
            MAX_CONCURRENT_PROBES
        );
        assert_eq!(
            probe_worker_count(MAX_CONCURRENT_PROBES + 1),
            MAX_CONCURRENT_PROBES
        );
    }

    #[test]
    fn probe_job_selection_skips_accounts_matching_default() {
        let plugins = vec![test_loaded_plugin("claude")];
        let mut matching_vault =
            test_provider_account("claude:match001", "claude", AccountKind::Vault, true);
        matching_vault.matches_default = true;
        matching_vault.identity = Some(AccountIdentity {
            key: "shared-key".to_string(),
            email: None,
            organization: None,
        });
        let provider_accounts = vec![
            test_provider_account("claude", "claude", AccountKind::Default, true),
            matching_vault,
            test_provider_account("claude:other001", "claude", AccountKind::Vault, true),
        ];

        let all = select_probe_jobs(&plugins, &provider_accounts, None, None);
        let ids: Vec<_> = all.iter().map(|(_, account)| account.id.as_str()).collect();
        assert_eq!(ids, vec!["claude", "claude:other001"]);

        let plugin_ids = vec!["claude".to_string()];
        let by_plugin = select_probe_jobs(&plugins, &provider_accounts, Some(&plugin_ids), None);
        let ids: Vec<_> = by_plugin
            .iter()
            .map(|(_, account)| account.id.as_str())
            .collect();
        assert_eq!(ids, vec!["claude", "claude:other001"]);

        let account_ids = vec!["claude:match001".to_string(), "claude:other001".to_string()];
        let by_account = select_probe_jobs(
            &plugins,
            &provider_accounts,
            Some(&plugin_ids),
            Some(&account_ids),
        );
        let ids: Vec<_> = by_account
            .iter()
            .map(|(_, account)| account.id.as_str())
            .collect();
        assert_eq!(ids, vec!["claude:other001"]);
    }

    fn test_output_with_label(account_id: Option<&str>, label: Option<&str>) -> PluginOutput {
        PluginOutput {
            provider_id: "claude".to_string(),
            display_name: "Claude".to_string(),
            plan: None,
            lines: vec![MetricLine::Progress {
                label: "Session".to_string(),
                used: 22.0,
                limit: 100.0,
                format: ProgressFormat::Percent,
                resets_at: None,
                period_duration_ms: None,
                color: None,
            }],
            icon_url: String::new(),
            account_id: account_id.map(str::to_string),
            account_label: label.map(str::to_string),
            account_identity: None,
        }
    }

    #[test]
    fn tray_summary_includes_account_label_for_extra_accounts() {
        assert_eq!(
            summarize_output(&test_output_with_label(None, None)).as_deref(),
            Some("Claude: Session 22%")
        );
        assert_eq!(
            summarize_output(&test_output_with_label(
                Some("claude:extra001"),
                Some("Work")
            ))
            .as_deref(),
            Some("Claude (Work): Session 22%")
        );
        // A label without an account id is not an extra account.
        assert_eq!(
            summarize_output(&test_output_with_label(None, Some("Work"))).as_deref(),
            Some("Claude: Session 22%")
        );
    }

    #[test]
    fn background_refresh_skips_fixture_and_matching_accounts() {
        let mut matching =
            test_provider_account("claude:match001", "claude", AccountKind::Vault, true);
        matching.matches_default = true;
        let mut disabled =
            test_provider_account("claude:disabled", "claude", AccountKind::Folder, false);
        disabled.enabled = false;
        let provider_accounts = vec![
            test_provider_account("claude", "claude", AccountKind::Default, true),
            test_provider_account("claude:fixture01", "claude", AccountKind::Fixture, true),
            matching,
            disabled,
            test_provider_account("claude:folder01", "claude", AccountKind::Folder, true),
            test_provider_account("codex", "codex", AccountKind::Default, true),
        ];
        let targets = background_refresh_targets(&provider_accounts, "claude");
        let ids: Vec<_> = targets.iter().map(|account| account.id.as_str()).collect();
        assert_eq!(ids, vec!["claude", "claude:folder01"]);
    }
}
