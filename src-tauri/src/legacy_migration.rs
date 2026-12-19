//! One-time migration from the QuotaQuack and OpenUsage app identifiers to QuackQuota.
//!
//! The rebrands changed the Tauri `identifier` from `com.mesomya.openusage` to
//! `com.quack79.quotaquack` and then to `com.quack79.quackquota`. Tauri derives
//! the app data directory from the identifier (`%APPDATA%\<identifier>` on
//! Windows), so without this step an existing user would start with default
//! settings, an empty usage cache and no plugin data.
//!
//! On first launch the newest legacy directory with usable data is copied
//! (never moved or deleted) into the new one. An in-progress marker records the
//! source before copying starts; each file is copied to a temp name and
//! published atomically without replacing an existing destination file. If a
//! launch is interrupted, the next launch resumes before the settings store is
//! opened. Only after the copy finishes is the completion marker written so the
//! copy never runs again.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The identifier QuotaQuack for Windows shipped with.
pub const LEGACY_QUOTAQUACK_IDENTIFIER: &str = "com.quack79.quotaquack";
/// The identifier OpenUsage for Windows shipped with.
pub const LEGACY_OPENUSAGE_IDENTIFIER: &str = "com.mesomya.openusage";
/// Legacy directories in preference order: newest rename first.
const LEGACY_IDENTIFIERS: [&str; 2] = [LEGACY_QUOTAQUACK_IDENTIFIER, LEGACY_OPENUSAGE_IDENTIFIER];
/// Written into the new app data directory once migration has been decided.
pub const MARKER_FILE_NAME: &str = ".migrated-from-legacy";
/// Present while a migration is copying files; holds the source directory.
pub const IN_PROGRESS_FILE_NAME: &str = ".migrating-from-legacy";
/// The settings store file (tauri-plugin-store, relative to app data).
const SETTINGS_FILE_NAME: &str = "settings.json";

#[derive(Debug, PartialEq, Eq)]
pub enum MigrationOutcome {
    /// The marker exists: a previous launch already handled migration.
    AlreadyDone,
    /// No legacy data directory exists next to the new one.
    NothingToMigrate,
    /// The new directory already had its own settings, so nothing was copied.
    SkippedExistingSettings,
    /// The legacy data was copied; `files` is the number of files copied.
    Migrated { from: PathBuf, files: usize },
}

/// The newest legacy data directory with usable data that sits next to
/// `new_dir` (all live under the same roaming AppData folder).
pub fn legacy_dir_for(new_dir: &Path) -> Option<PathBuf> {
    let parent = new_dir.parent()?;
    LEGACY_IDENTIFIERS
        .iter()
        .map(|identifier| parent.join(identifier))
        .find(|dir| dir.is_dir() && dir_has_usable_data(dir))
}

/// Whether `dir` contains at least one non-empty regular file (recursively).
/// An empty legacy folder must not mask a populated older fallback folder.
fn dir_has_usable_data(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if dir_has_usable_data(&entry.path()) {
                return true;
            }
        } else if file_type.is_file() && entry.metadata().map(|m| m.len() > 0).unwrap_or(false) {
            return true;
        }
    }
    false
}

/// Copies legacy app data into `new_dir` once. Safe to call on every launch;
/// an interrupted copy resumes on the next call.
pub fn migrate_app_data(new_dir: &Path) -> io::Result<MigrationOutcome> {
    let marker = new_dir.join(MARKER_FILE_NAME);
    if marker.exists() {
        let _ = fs::remove_file(new_dir.join(IN_PROGRESS_FILE_NAME));
        return Ok(MigrationOutcome::AlreadyDone);
    }

    let progress = new_dir.join(IN_PROGRESS_FILE_NAME);
    let legacy_dir = if progress.exists() {
        let recorded = fs::read_to_string(&progress).unwrap_or_default();
        let recorded_path = PathBuf::from(recorded.trim());
        if recorded_path.is_dir() && dir_has_usable_data(&recorded_path) {
            recorded_path
        } else if let Some(fallback) = legacy_dir_for(new_dir) {
            fallback
        } else {
            // The source vanished; drop the stale marker so a future legacy
            // folder is not permanently ignored.
            let _ = fs::remove_file(&progress);
            return Ok(MigrationOutcome::NothingToMigrate);
        }
    } else {
        let Some(legacy_dir) = legacy_dir_for(new_dir) else {
            return Ok(MigrationOutcome::NothingToMigrate);
        };
        fs::create_dir_all(new_dir)?;
        if new_dir.join(SETTINGS_FILE_NAME).exists() {
            write_completion_marker(&marker, &legacy_dir)?;
            return Ok(MigrationOutcome::SkippedExistingSettings);
        }
        // Record the source before copying anything so an interrupted launch
        // resumes the same migration instead of treating new settings as final.
        fs::write(&progress, legacy_dir.to_string_lossy().as_bytes())?;
        legacy_dir
    };

    fs::create_dir_all(new_dir)?;
    let files = copy_dir_missing_only(&legacy_dir, new_dir)?;
    write_completion_marker(&marker, &legacy_dir)?;
    let _ = fs::remove_file(&progress);
    Ok(MigrationOutcome::Migrated {
        from: legacy_dir,
        files,
    })
}

fn write_completion_marker(marker: &Path, legacy_dir: &Path) -> io::Result<()> {
    fs::write(
        marker,
        format!(
            "Settings and data were checked for migration from {}.\n\
             The legacy folder was left in place; it is safe to delete once QuackQuota works.\n",
            legacy_dir.display()
        ),
    )
}

/// Recursively copies `src` into `dst`, skipping any file that already exists
/// in `dst`. Returns the number of files copied.
fn copy_dir_missing_only(src: &Path, dst: &Path) -> io::Result<usize> {
    fs::create_dir_all(dst)?;
    let mut copied = 0;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if file_type.is_dir() {
            copied += copy_dir_missing_only(&entry.path(), &target)?;
        } else if file_type.is_file() && copy_file_missing_only(&entry.path(), &target)? {
            copied += 1;
        }
    }
    Ok(copied)
}

fn copy_temp_path(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    target.with_file_name(format!(".{}.quackquota-migrating", name))
}

/// Copies `src` to a temp file beside `dst`, then publishes it atomically
/// (hard link + unlink) without replacing an existing destination file.
/// Returns `Ok(false)` when `dst` already exists.
fn copy_file_missing_only(src: &Path, dst: &Path) -> io::Result<bool> {
    let temp = copy_temp_path(dst);
    if dst.exists() {
        let _ = fs::remove_file(&temp);
        return Ok(false);
    }

    if let Err(error) = fs::copy(src, &temp) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }

    match fs::hard_link(&temp, dst) {
        Ok(()) => {
            let _ = fs::remove_file(&temp);
            Ok(true)
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&temp);
            Ok(false)
        }
        Err(_) => {
            // Hard links can be unavailable on some filesystems. Windows
            // rename also refuses to replace; elsewhere the existence check
            // above keeps an existing destination intact.
            if dst.exists() {
                let _ = fs::remove_file(&temp);
                return Ok(false);
            }
            let result = fs::rename(&temp, dst);
            if result.is_err() {
                let _ = fs::remove_file(&temp);
            }
            result.map(|()| true)
        }
    }
}

/// Parses the data column for `value_name` from `reg query` stdout. Matches
/// only lines whose first token is the value name, so text elsewhere in the
/// output (such as the value name itself) cannot satisfy executable checks.
#[cfg(any(target_os = "windows", test))]
fn parse_run_value_data(query_output: &str, value_name: &str) -> Option<String> {
    for line in query_output.lines() {
        let trimmed = line.trim();
        let mut fields = trimmed.splitn(2, char::is_whitespace);
        let name = fields.next()?;
        if !name.eq_ignore_ascii_case(value_name) {
            continue;
        }
        let rest = fields.next()?.trim_start();
        let mut parts = rest.splitn(2, char::is_whitespace);
        let kind = parts.next()?;
        if !kind.eq_ignore_ascii_case("REG_SZ") && !kind.eq_ignore_ascii_case("REG_EXPAND_SZ") {
            continue;
        }
        let data = parts.next()?.trim();
        if !data.is_empty() {
            return Some(data.to_string());
        }
    }
    None
}

/// Extracts the executable basename from a Windows `Run` command line.
#[cfg(any(target_os = "windows", test))]
fn command_executable_basename(command: &str) -> Option<String> {
    let command = command.trim();
    if command.is_empty() {
        return None;
    }
    let executable = if let Some(rest) = command.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        let lower = command.to_ascii_lowercase();
        let mut search_from = 0;
        let mut end = None;
        while let Some(relative) = lower[search_from..].find(".exe") {
            let candidate_end = search_from + relative + 4;
            let next = lower[candidate_end..].chars().next();
            if next.is_none_or(char::is_whitespace) {
                end = Some(candidate_end);
                break;
            }
            search_from = candidate_end;
        }
        match end {
            Some(end) => command[..end].trim(),
            None => command.split_whitespace().next()?,
        }
    };
    let basename = executable
        .trim_matches('"')
        .rsplit(['\\', '/'])
        .next()?
        .trim();
    if basename.is_empty() {
        None
    } else {
        Some(basename.to_string())
    }
}

/// True only when the `reg query` output contains `value_name` with data whose
/// executable basename is exactly `executable_name` (case-insensitive).
#[cfg(any(target_os = "windows", test))]
fn run_query_matches_executable(
    query_output: &str,
    value_name: &str,
    executable_name: &str,
) -> bool {
    parse_run_value_data(query_output, value_name)
        .and_then(|command| command_executable_basename(&command))
        .is_some_and(|basename| basename.eq_ignore_ascii_case(executable_name))
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StartOnLoginHandoff {
    Disabled,
    RegistrationFailed,
    ConfirmationFailed,
    LegacyCleaned,
}

/// Reconciles the start-on-login handoff for one launch: register and confirm
/// QuackQuota's own Run value before removing legacy QuotaQuack/OpenUsage
/// entries. Called on every launch (not gated by the data migration marker) so
/// a failed cleanup is retried later.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn handoff_start_on_login<Register, Confirm, Cleanup>(
    want_autostart: bool,
    register_new: Register,
    confirm_new: Confirm,
    remove_legacy: Cleanup,
) -> StartOnLoginHandoff
where
    Register: FnOnce() -> bool,
    Confirm: FnOnce() -> bool,
    Cleanup: FnOnce(),
{
    if !want_autostart {
        return StartOnLoginHandoff::Disabled;
    }
    if !register_new() {
        return StartOnLoginHandoff::RegistrationFailed;
    }
    if !confirm_new() {
        return StartOnLoginHandoff::ConfirmationFailed;
    }
    remove_legacy();
    StartOnLoginHandoff::LegacyCleaned
}

/// Windows: after QuackQuota's own Run value is confirmed, hand "start on
/// login" over by removing QuotaQuack's and OpenUsage's Run values. Only
/// values whose command points at that app's executable basename are removed.
#[cfg(target_os = "windows")]
pub fn remove_legacy_autostart_entries() {
    remove_legacy_autostart_entry("QuotaQuack", "QuotaQuack.exe");
    remove_legacy_autostart_entry("OpenUsage", "OpenUsage.exe");
}

#[cfg(target_os = "windows")]
fn query_run_value(root: &str, value_name: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let key = format!(r"{}\Software\Microsoft\Windows\CurrentVersion\Run", root);
    let output = Command::new("reg")
        .args(["query", &key, "/v", value_name])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Windows: confirms one of the new app's Run values (HKLM or HKCU) exists and
/// points at QuackQuota's executable before legacy entries are removed.
#[cfg(target_os = "windows")]
pub(crate) fn new_autostart_value_confirmed(value_name: &str, executable_name: &str) -> bool {
    for root in ["HKLM", "HKCU"] {
        if query_run_value(root, value_name).is_some_and(|stdout| {
            run_query_matches_executable(&stdout, value_name, executable_name)
        }) {
            return true;
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn remove_legacy_autostart_entry(value_name: &str, executable_name: &str) {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    for root in ["HKCU", "HKLM"] {
        let key = format!(r"{}\Software\Microsoft\Windows\CurrentVersion\Run", root);
        let query = Command::new("reg")
            .args(["query", &key, "/v", value_name])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let Ok(query) = query else {
            continue;
        };
        if !query.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&query.stdout);
        if !run_query_matches_executable(&stdout, value_name, executable_name) {
            continue;
        }

        match Command::new("reg")
            .args(["delete", &key, "/v", value_name, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
        {
            Ok(status) if status.success() => {
                log::info!(
                    "migration: removed legacy {} start-on-login entry from {}",
                    value_name,
                    root
                )
            }
            Ok(status) => log::warn!(
                "migration: removing legacy {} autostart entry exited with {}",
                value_name,
                status
            ),
            Err(e) => log::warn!(
                "migration: removing legacy {} autostart entry failed: {}",
                value_name,
                e
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    const CURRENT_IDENTIFIER: &str = "com.quack79.quackquota";

    fn temp_root(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        let root = std::env::temp_dir().join(format!("quackquota-migration-{}-{}", label, nanos));
        fs::create_dir_all(&root).expect("create temp root");
        root
    }

    fn write(path: &Path, contents: &str) {
        fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
        fs::write(path, contents).expect("write");
    }

    #[test]
    fn copies_quotaquack_data_and_writes_marker() {
        let root = temp_root("copy");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "{}",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);

        let outcome = migrate_app_data(&new_dir).expect("migrate");

        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: legacy.clone(),
                files: 2
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        assert!(new_dir.join("plugins_data/codex/state.json").exists());
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        assert!(!new_dir.join(IN_PROGRESS_FILE_NAME).exists());
        // The legacy folder is never removed.
        assert!(legacy.join("settings.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prefers_quotaquack_data_over_openusage() {
        let root = temp_root("prefer");
        write(
            &root
                .join(LEGACY_QUOTAQUACK_IDENTIFIER)
                .join("settings.json"),
            r#"{"source":"quotaquack"}"#,
        );
        write(
            &root.join(LEGACY_OPENUSAGE_IDENTIFIER).join("settings.json"),
            r#"{"source":"openusage"}"#,
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert!(matches!(
            outcome,
            MigrationOutcome::Migrated { from, .. } if from.ends_with(LEGACY_QUOTAQUACK_IDENTIFIER)
        ));
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"source":"quotaquack"}"#
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn falls_back_to_openusage_data() {
        let root = temp_root("openusage");
        let legacy = root.join(LEGACY_OPENUSAGE_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        let new_dir = root.join(CURRENT_IDENTIFIER);

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: legacy,
                files: 1
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn empty_quotaquack_folder_falls_back_to_populated_openusage() {
        let root = temp_root("empty-quotaquack");
        let empty = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        fs::create_dir_all(empty.join("plugins_data").join("codex")).unwrap();
        let openusage = root.join(LEGACY_OPENUSAGE_IDENTIFIER);
        write(
            &openusage.join("settings.json"),
            r#"{"source":"openusage"}"#,
        );
        write(
            &openusage
                .join("plugins_data")
                .join("codex")
                .join("state.json"),
            "{}",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: openusage,
                files: 2
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"source":"openusage"}"#
        );
        assert!(new_dir.join("plugins_data/codex/state.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn runs_only_once() {
        let root = temp_root("once");
        write(
            &root
                .join(LEGACY_QUOTAQUACK_IDENTIFIER)
                .join("settings.json"),
            "{}",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);

        assert!(matches!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::Migrated { .. }
        ));
        // A later change in the new settings must not be overwritten.
        fs::write(new_dir.join("settings.json"), r#"{"changed":true}"#).unwrap();
        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::AlreadyDone
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"changed":true}"#
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn keeps_existing_new_settings() {
        let root = temp_root("existing");
        write(
            &root
                .join(LEGACY_QUOTAQUACK_IDENTIFIER)
                .join("settings.json"),
            r#"{"old":true}"#,
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        write(&new_dir.join("settings.json"), r#"{"new":true}"#);

        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::SkippedExistingSettings
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"new":true}"#
        );
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn nothing_to_migrate_without_legacy_dir() {
        let root = temp_root("none");
        let new_dir = root.join(CURRENT_IDENTIFIER);

        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::NothingToMigrate
        );
        assert!(!new_dir.join(MARKER_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_application_support_migrates_sibling_legacy_dirs_once() {
        // On macOS all identifiers live under ~/Library/Application Support.
        let root = temp_root("macos-app-support");
        let support = root.join("Library").join("Application Support");
        let legacy = support.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "{}",
        );
        let new_dir = support.join(CURRENT_IDENTIFIER);

        let outcome = migrate_app_data(&new_dir).unwrap();
        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: legacy.clone(),
                files: 2
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        assert!(new_dir.join("plugins_data/codex/state.json").exists());
        assert!(new_dir.join(MARKER_FILE_NAME).exists());

        // A later launch is a no-op and never overwrites the new settings.
        fs::write(new_dir.join("settings.json"), r#"{"changed":true}"#).unwrap();
        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::AlreadyDone
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"changed":true}"#
        );

        // With no legacy sibling carrying data, migration is a clean no-op.
        let no_legacy_new = support.join("NoLegacy").join(CURRENT_IDENTIFIER);
        assert_eq!(
            migrate_app_data(&no_legacy_new).unwrap(),
            MigrationOutcome::NothingToMigrate
        );
        assert!(!no_legacy_new.join(MARKER_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_application_support_falls_back_to_openusage_sibling() {
        let root = temp_root("macos-app-support-openusage");
        let support = root.join("Library").join("Application Support");
        let legacy = support.join(LEGACY_OPENUSAGE_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"source":"openusage"}"#);
        let new_dir = support.join(CURRENT_IDENTIFIER);

        assert_eq!(legacy_dir_for(&new_dir), Some(legacy.clone()));
        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::Migrated {
                from: legacy,
                files: 1
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"source":"openusage"}"#
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn copy_skips_files_already_present() {
        let root = temp_root("partial");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("usage-api-cache.json"), "old-cache");
        write(&legacy.join("settings.json"), "{}");
        let new_dir = root.join(CURRENT_IDENTIFIER);
        write(&new_dir.join("usage-api-cache.json"), "new-cache");

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert!(matches!(
            outcome,
            MigrationOutcome::Migrated { files: 1, .. }
        ));
        assert_eq!(
            fs::read_to_string(new_dir.join("usage-api-cache.json")).unwrap(),
            "new-cache"
        );
        assert!(!copy_temp_path(&new_dir.join("usage-api-cache.json")).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resumes_after_interruption_during_file_copy() {
        let root = temp_root("interrupted-copy");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "state",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        fs::create_dir_all(&new_dir).unwrap();
        fs::write(
            new_dir.join(IN_PROGRESS_FILE_NAME),
            legacy.to_string_lossy().as_bytes(),
        )
        .unwrap();
        // Simulate a crash mid-copy: a partial temp file remains, no target.
        let temp = copy_temp_path(&new_dir.join("settings.json"));
        fs::write(&temp, r#"{"partial"#).unwrap();

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: legacy.clone(),
                files: 2
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        assert!(!new_dir.join(IN_PROGRESS_FILE_NAME).exists());
        assert!(!temp.exists());
        assert!(legacy.join("settings.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn resumes_after_interruption_once_settings_landed() {
        let root = temp_root("interrupted-after-settings");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "state",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        write(&new_dir.join("settings.json"), r#"{"startOnLogin":true}"#);
        fs::write(
            new_dir.join(IN_PROGRESS_FILE_NAME),
            legacy.to_string_lossy().as_bytes(),
        )
        .unwrap();

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert_eq!(
            outcome,
            MigrationOutcome::Migrated {
                from: legacy.clone(),
                files: 1
            }
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        assert!(!new_dir.join(IN_PROGRESS_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn failed_copy_leaves_progress_marker_and_resumes() {
        let root = temp_root("failed-then-resume");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), "{}");
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "state",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        // A file where the legacy folder has a directory makes the copy fail.
        write(&new_dir.join("plugins_data"), "blocker");

        assert!(migrate_app_data(&new_dir).is_err());
        assert!(!new_dir.join(MARKER_FILE_NAME).exists());
        assert!(new_dir.join(IN_PROGRESS_FILE_NAME).exists());

        fs::remove_file(new_dir.join("plugins_data")).unwrap();
        let outcome = migrate_app_data(&new_dir).unwrap();
        assert!(matches!(outcome, MigrationOutcome::Migrated { .. }));
        assert_eq!(
            fs::read_to_string(new_dir.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        assert!(!new_dir.join(IN_PROGRESS_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn run_query_matches_only_the_executable_basename() {
        let output = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    QuotaQuack    REG_SZ    \"C:\\Users\\me\\AppData\\Local\\QuotaQuack\\QuotaQuack.exe\" --hidden\r\n";
        assert!(run_query_matches_executable(
            output,
            "QuotaQuack",
            "QuotaQuack.exe"
        ));
        assert!(!run_query_matches_executable(
            output,
            "QuotaQuack",
            "OpenUsage.exe"
        ));
        let unquoted =
            "...\r\n    OpenUsage    REG_EXPAND_SZ    %LOCALAPPDATA%\\OpenUsage\\OpenUsage.exe\r\n";
        assert!(run_query_matches_executable(
            unquoted,
            "OpenUsage",
            "OpenUsage.exe"
        ));
    }

    #[test]
    fn run_query_ignores_unrelated_command_under_legacy_value_name() {
        // The value name contains "QuotaQuack" and the command ends in .exe,
        // but the executable is not QuotaQuack.exe.
        let output = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    QuotaQuack    REG_SZ    \"C:\\Tools\\not-quotaquack.exe\"\r\n";
        assert!(!run_query_matches_executable(
            output,
            "QuotaQuack",
            "QuotaQuack.exe"
        ));
        let helper = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    QuotaQuack    REG_SZ    C:\\Tools\\QuotaQuackHelper.exe\r\n";
        assert!(!run_query_matches_executable(
            helper,
            "QuotaQuack",
            "QuotaQuack.exe"
        ));
    }

    #[test]
    fn start_on_login_handoff_does_not_remove_legacy_when_registration_fails() {
        let mut confirm_called = false;
        let mut cleanup_called = false;
        let outcome = handoff_start_on_login(
            true,
            || false,
            || {
                confirm_called = true;
                true
            },
            || {
                cleanup_called = true;
            },
        );

        assert_eq!(outcome, StartOnLoginHandoff::RegistrationFailed);
        assert!(!confirm_called);
        assert!(!cleanup_called);
    }

    #[test]
    fn start_on_login_handoff_waits_for_confirmation_before_cleanup() {
        let mut cleanup_called = false;
        let outcome = handoff_start_on_login(
            true,
            || true,
            || false,
            || {
                cleanup_called = true;
            },
        );

        assert_eq!(outcome, StartOnLoginHandoff::ConfirmationFailed);
        assert!(!cleanup_called);
    }

    #[test]
    fn start_on_login_handoff_retries_legacy_cleanup_on_later_launches() {
        let mut attempts = 0;
        let mut legacy_removed = false;

        // Launch 1: registration succeeds, cleanup runs but fails to remove.
        let outcome = handoff_start_on_login(
            true,
            || true,
            || true,
            || {
                attempts += 1;
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::LegacyCleaned);
        assert_eq!(attempts, 1);
        assert!(!legacy_removed);

        // Launch 2: cleanup is retried even though migration is already done.
        let outcome = handoff_start_on_login(
            true,
            || true,
            || true,
            || {
                attempts += 1;
                if attempts == 2 {
                    legacy_removed = true;
                }
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::LegacyCleaned);
        assert_eq!(attempts, 2);
        assert!(legacy_removed);
    }
}
