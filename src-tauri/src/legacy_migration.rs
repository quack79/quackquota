//! One-time migration from the QuotaQuack and OpenUsage app identifiers to QuackQuota.
//!
//! The rebrands changed the Tauri `identifier` from `com.mesomya.openusage` to
//! `com.quack79.quotaquack` and then to `com.quack79.quackquota`. Tauri derives
//! the app data directory from the identifier (`%APPDATA%\<identifier>` on
//! Windows), so without this step an existing user would start with default
//! settings, an empty usage cache and no plugin data.
//!
//! On first launch the newest legacy directory that exists is copied (never
//! moved or deleted) into the new one, then a marker file is written so the
//! copy never runs again. Files that already exist in the new directory are
//! left untouched.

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

/// The newest legacy data directory that exists next to `new_dir`
/// (all live under the same roaming AppData folder).
pub fn legacy_dir_for(new_dir: &Path) -> Option<PathBuf> {
    let parent = new_dir.parent()?;
    LEGACY_IDENTIFIERS
        .iter()
        .map(|identifier| parent.join(identifier))
        .find(|dir| dir.is_dir())
}

/// Copies legacy app data into `new_dir` once. Safe to call on every launch.
pub fn migrate_app_data(new_dir: &Path) -> io::Result<MigrationOutcome> {
    let marker = new_dir.join(MARKER_FILE_NAME);
    if marker.exists() {
        return Ok(MigrationOutcome::AlreadyDone);
    }

    let Some(legacy_dir) = legacy_dir_for(new_dir) else {
        return Ok(MigrationOutcome::NothingToMigrate);
    };

    fs::create_dir_all(new_dir)?;

    let outcome = if new_dir.join(SETTINGS_FILE_NAME).exists() {
        MigrationOutcome::SkippedExistingSettings
    } else {
        let files = copy_dir_missing_only(&legacy_dir, new_dir)?;
        MigrationOutcome::Migrated {
            from: legacy_dir.clone(),
            files,
        }
    };

    fs::write(
        &marker,
        format!(
            "Settings and data were checked for migration from {}.\n\
             The legacy folder was left in place; it is safe to delete once QuackQuota works.\n",
            legacy_dir.display()
        ),
    )?;
    Ok(outcome)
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
        } else if file_type.is_file() && !target.exists() {
            fs::copy(entry.path(), &target)?;
            copied += 1;
        }
    }
    Ok(copied)
}

/// Windows: after migrating, hand "start on login" over to QuackQuota by
/// removing QuotaQuack's and OpenUsage's own `HKCU\...\Run` values, so an old
/// app does not also start at sign-in. Only values named `QuotaQuack` or
/// `OpenUsage` whose command points at that app's executable are removed.
/// QuackQuota's own value is created by the autostart reconcile step in
/// `lib.rs`.
#[cfg(target_os = "windows")]
pub fn remove_legacy_autostart_entries() {
    remove_legacy_autostart_entry("QuotaQuack", "quotaquack");
    remove_legacy_autostart_entry("OpenUsage", "openusage");
}

#[cfg(target_os = "windows")]
fn remove_legacy_autostart_entry(value_name: &str, exe_hint: &str) {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

    let query = Command::new("reg")
        .args(["query", RUN_KEY, "/v", value_name])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(query) = query else {
        return;
    };
    let stdout = String::from_utf8_lossy(&query.stdout).to_lowercase();
    if !query.status.success() || !stdout.contains(exe_hint) || !stdout.contains(".exe") {
        return;
    }

    match Command::new("reg")
        .args(["delete", RUN_KEY, "/v", value_name, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
    {
        Ok(status) if status.success() => {
            log::info!("migration: removed legacy {} start-on-login entry", value_name)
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
        write(&legacy.join("plugins_data").join("codex").join("state.json"), "{}");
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
        // The legacy folder is never removed.
        assert!(legacy.join("settings.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn prefers_quotaquack_data_over_openusage() {
        let root = temp_root("prefer");
        write(
            &root.join(LEGACY_QUOTAQUACK_IDENTIFIER).join("settings.json"),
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
    fn runs_only_once() {
        let root = temp_root("once");
        write(&root.join(LEGACY_QUOTAQUACK_IDENTIFIER).join("settings.json"), "{}");
        let new_dir = root.join(CURRENT_IDENTIFIER);

        assert!(matches!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::Migrated { .. }
        ));
        // A later change in the new settings must not be overwritten.
        fs::write(new_dir.join("settings.json"), r#"{"changed":true}"#).unwrap();
        assert_eq!(migrate_app_data(&new_dir).unwrap(), MigrationOutcome::AlreadyDone);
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
            &root.join(LEGACY_QUOTAQUACK_IDENTIFIER).join("settings.json"),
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

    #[test]
    fn copy_skips_files_already_present() {
        let root = temp_root("partial");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("usage-api-cache.json"), "old-cache");
        write(&legacy.join("settings.json"), "{}");
        let new_dir = root.join(CURRENT_IDENTIFIER);
        write(&new_dir.join("usage-api-cache.json"), "new-cache");

        let outcome = migrate_app_data(&new_dir).unwrap();

        assert!(matches!(outcome, MigrationOutcome::Migrated { files: 1, .. }));
        assert_eq!(
            fs::read_to_string(new_dir.join("usage-api-cache.json")).unwrap(),
            "new-cache"
        );
        let _ = fs::remove_dir_all(root);
    }
}
