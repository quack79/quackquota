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

use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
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
/// Present until the one-time QuotaQuack start-on-login handoff is finished.
pub const AUTOSTART_HANDOFF_FILE_NAME: &str = ".autostart-handoff-pending";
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

/// Whether `name` is one of the migration bookkeeping files (or a staging
/// temp file). Such files are not user data and must not make a legacy folder
/// look populated or be copied into the new folder.
fn is_migration_metadata_file(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    matches!(
        name,
        ".migrated-from-openusage"
            | MARKER_FILE_NAME
            | IN_PROGRESS_FILE_NAME
            | AUTOSTART_HANDOFF_FILE_NAME
    ) || name.ends_with(".quackquota-migrating")
}

/// Whether `dir` contains at least one non-empty regular file (recursively),
/// ignoring migration bookkeeping files.
/// An empty legacy folder must not mask a populated older fallback folder.
fn dir_has_usable_data(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        if is_migration_metadata_file(&entry.file_name()) {
            continue;
        }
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
    prepare_autostart_handoff(new_dir, &legacy_dir)?;
    write_completion_marker(&marker, &legacy_dir)?;
    let _ = fs::remove_file(&progress);
    Ok(MigrationOutcome::Migrated {
        from: legacy_dir,
        files,
    })
}

/// QuotaQuack's start-on-login setting needs a one-time Windows handoff to
/// QuackQuota's own Run entry. Record that handoff only when the migrated
/// source was QuotaQuack and its settings enabled start on login.
fn prepare_autostart_handoff(new_dir: &Path, legacy_dir: &Path) -> io::Result<()> {
    let handoff = new_dir.join(AUTOSTART_HANDOFF_FILE_NAME);
    let from_quotaquack = legacy_dir.file_name() == Some(OsStr::new(LEGACY_QUOTAQUACK_IDENTIFIER));
    if from_quotaquack && settings_start_on_login(new_dir) {
        fs::write(&handoff, LEGACY_QUOTAQUACK_IDENTIFIER.as_bytes())
    } else if handoff.exists() {
        fs::remove_file(&handoff)
    } else {
        Ok(())
    }
}

fn settings_start_on_login(new_dir: &Path) -> bool {
    fs::read_to_string(new_dir.join(SETTINGS_FILE_NAME))
        .ok()
        .and_then(|contents| serde_json::from_str::<serde_json::Value>(&contents).ok())
        .and_then(|settings| {
            settings
                .get("startOnLogin")
                .and_then(|value| value.as_bool())
        })
        == Some(true)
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
        if is_migration_metadata_file(&entry.file_name()) {
            continue;
        }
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
            // Hard links can be unavailable on some filesystems. Create the
            // destination exclusively so an existing file is never replaced.
            publish_without_replacing(&temp, dst)
        }
    }
}

/// Publishes `temp` as `dst` without replacing an existing destination.
/// Returns `Ok(false)` when `dst` already exists; on any error removes the
/// temporary file and any partially published destination.
fn publish_without_replacing(temp: &Path, dst: &Path) -> io::Result<bool> {
    let mut destination = match OpenOptions::new().write(true).create_new(true).open(dst) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(temp);
            return Ok(false);
        }
        Err(error) => {
            let _ = fs::remove_file(temp);
            return Err(error);
        }
    };
    let copy_result = (|| -> io::Result<()> {
        let mut source = File::open(temp)?;
        io::copy(&mut source, &mut destination)?;
        destination.sync_all()
    })();
    drop(destination);
    match copy_result {
        Ok(()) => {
            let _ = fs::remove_file(temp);
            Ok(true)
        }
        Err(error) => {
            let _ = fs::remove_file(dst);
            let _ = fs::remove_file(temp);
            Err(error)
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

    fn launch_with_earliest_settings_writer(
        new_dir: &Path,
        write_default_settings: impl FnOnce(&Path) -> io::Result<()>,
    ) -> io::Result<MigrationOutcome> {
        let outcome = migrate_app_data(new_dir)?;
        write_default_settings(new_dir)?;
        Ok(outcome)
    }

    /// Simulates the settings store loading existing settings and saving the
    /// default analytics daily marker alongside them.
    fn save_daily_active_marker(new_dir: &Path) -> io::Result<()> {
        let path = new_dir.join(SETTINGS_FILE_NAME);
        let mut settings: serde_json::Value = match fs::read_to_string(&path) {
            Ok(contents) => serde_json::from_str(&contents).map_err(io::Error::other)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => serde_json::json!({}),
            Err(error) => return Err(error),
        };
        let object = settings
            .as_object_mut()
            .ok_or_else(|| io::Error::other("settings must be an object"))?;
        if !object.contains_key("analytics") {
            object.insert("analytics".to_string(), serde_json::json!({}));
        }
        let analytics = object
            .get_mut("analytics")
            .and_then(|value| value.as_object_mut())
            .ok_or_else(|| io::Error::other("analytics must be an object"))?;
        analytics.insert(
            "daily_active_day".to_string(),
            serde_json::json!("2026-12-19"),
        );
        fs::write(
            &path,
            serde_json::to_vec(&settings).map_err(io::Error::other)?,
        )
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
    fn migration_ignores_metadata_markers_in_quotaquack_folder() {
        let root = temp_root("metadata-markers");
        let quotaquack = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&quotaquack.join(".migrated-from-openusage"), "done");
        write(&quotaquack.join(MARKER_FILE_NAME), "done");
        write(&quotaquack.join(IN_PROGRESS_FILE_NAME), "done");
        write(
            &quotaquack.join(".settings.json.quackquota-migrating"),
            "partial",
        );
        let openusage = root.join(LEGACY_OPENUSAGE_IDENTIFIER);
        write(&openusage.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &openusage
                .join("plugins_data")
                .join("codex")
                .join("state.json"),
            "state",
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
            r#"{"startOnLogin":true}"#
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        assert!(!new_dir.join(".migrated-from-openusage").exists());
        assert!(!new_dir.join(".settings.json.quackquota-migrating").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn copy_dir_skips_migration_metadata_files_and_directories() {
        let root = temp_root("copy-skip-metadata");
        let src = root.join("src");
        let dst = root.join("dst");
        write(
            &src.join(IN_PROGRESS_FILE_NAME).join("nested.json"),
            "nested",
        );
        write(&src.join(".migrated-from-openusage"), "done");
        write(&src.join(MARKER_FILE_NAME), "done");
        write(&src.join(AUTOSTART_HANDOFF_FILE_NAME), "pending");
        write(&src.join("settings.json.quackquota-migrating"), "partial");
        write(&src.join(".settings.json.quackquota-migrating"), "partial");
        write(&src.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(&src.join("plugins_data/codex/state.json"), "state");

        let copied = copy_dir_missing_only(&src, &dst).unwrap();

        assert_eq!(copied, 2);
        assert_eq!(
            fs::read_to_string(dst.join("settings.json")).unwrap(),
            r#"{"startOnLogin":true}"#
        );
        assert_eq!(
            fs::read_to_string(dst.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        for name in [
            IN_PROGRESS_FILE_NAME,
            ".migrated-from-openusage",
            MARKER_FILE_NAME,
            AUTOSTART_HANDOFF_FILE_NAME,
            "settings.json.quackquota-migrating",
            ".settings.json.quackquota-migrating",
        ] {
            assert!(!dst.join(name).exists(), "{name} should not be copied");
        }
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
    fn skipped_existing_settings_does_not_create_pending_autostart_handoff() {
        let root = temp_root("existing-handoff");
        write(
            &root
                .join(LEGACY_QUOTAQUACK_IDENTIFIER)
                .join("settings.json"),
            r#"{"startOnLogin":true}"#,
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        write(&new_dir.join("settings.json"), r#"{"startOnLogin":true}"#);

        assert_eq!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::SkippedExistingSettings
        );
        assert!(!new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn quotaquack_start_on_login_creates_pending_autostart_handoff() {
        let root = temp_root("handoff-true");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        let new_dir = root.join(CURRENT_IDENTIFIER);

        assert!(matches!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::Migrated { .. }
        ));
        assert_eq!(
            fs::read_to_string(new_dir.join(AUTOSTART_HANDOFF_FILE_NAME)).unwrap(),
            LEGACY_QUOTAQUACK_IDENTIFIER
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn quotaquack_without_start_on_login_does_not_create_pending_autostart_handoff() {
        for (label, settings_contents) in [
            ("false", r#"{"startOnLogin":false}"#),
            ("absent", r#"{"theme":"dark"}"#),
        ] {
            let root = temp_root(&format!("handoff-{label}"));
            let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
            write(&legacy.join("settings.json"), settings_contents);
            let new_dir = root.join(CURRENT_IDENTIFIER);

            assert!(matches!(
                migrate_app_data(&new_dir).unwrap(),
                MigrationOutcome::Migrated { .. }
            ));
            assert!(!new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
            let _ = fs::remove_dir_all(root);
        }
    }

    #[test]
    fn openusage_start_on_login_does_not_create_pending_autostart_handoff() {
        let root = temp_root("handoff-openusage");
        let legacy = root.join(LEGACY_OPENUSAGE_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        let new_dir = root.join(CURRENT_IDENTIFIER);

        assert!(matches!(
            migrate_app_data(&new_dir).unwrap(),
            MigrationOutcome::Migrated { .. }
        ));
        assert!(!new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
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
    fn publish_without_replacing_creates_destination_and_removes_temp() {
        let root = temp_root("publish-create");
        let temp = root.join(".settings.json.quackquota-migrating");
        let dst = root.join("settings.json");
        fs::write(&temp, "fresh").unwrap();

        assert!(publish_without_replacing(&temp, &dst).unwrap());
        assert_eq!(fs::read_to_string(&dst).unwrap(), "fresh");
        assert!(!temp.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn publish_without_replacing_does_not_overwrite_existing_destination() {
        let root = temp_root("publish-existing");
        let temp = root.join(".settings.json.quackquota-migrating");
        let dst = root.join("settings.json");
        fs::write(&temp, "fresh").unwrap();
        fs::write(&dst, "existing").unwrap();

        assert!(!publish_without_replacing(&temp, &dst).unwrap());
        assert_eq!(fs::read_to_string(&dst).unwrap(), "existing");
        assert!(!temp.exists());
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
        assert!(new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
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
        assert!(new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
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
    fn failed_migration_then_full_restart_preserves_legacy_settings() {
        let root = temp_root("failed-restart");
        let legacy = root.join(LEGACY_QUOTAQUACK_IDENTIFIER);
        write(&legacy.join("settings.json"), r#"{"startOnLogin":true}"#);
        write(
            &legacy.join("plugins_data").join("codex").join("state.json"),
            "state",
        );
        let new_dir = root.join(CURRENT_IDENTIFIER);
        // A file where the legacy folder has a directory makes the first
        // launch's copy fail.
        write(&new_dir.join("plugins_data"), "blocker");

        let first_launch = launch_with_earliest_settings_writer(&new_dir, |dir| {
            save_daily_active_marker(dir).map_err(|error| {
                panic!("first launch settings writer must not run: {error}");
            })
        });

        assert!(first_launch.is_err());
        match fs::read_to_string(new_dir.join(SETTINGS_FILE_NAME)) {
            Ok(contents) => {
                let settings: serde_json::Value = serde_json::from_str(&contents).unwrap();
                assert!(settings.get("analytics").is_none());
            }
            Err(error) => assert_eq!(error.kind(), io::ErrorKind::NotFound),
        }
        assert!(!new_dir.join(MARKER_FILE_NAME).exists());
        assert!(!new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
        assert!(new_dir.join(IN_PROGRESS_FILE_NAME).exists());

        fs::remove_file(new_dir.join("plugins_data")).unwrap();
        let second_launch =
            launch_with_earliest_settings_writer(&new_dir, save_daily_active_marker);

        assert!(matches!(
            second_launch.unwrap(),
            MigrationOutcome::Migrated { .. }
        ));
        let settings: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(new_dir.join(SETTINGS_FILE_NAME)).unwrap())
                .unwrap();
        assert_eq!(
            settings
                .get("startOnLogin")
                .and_then(|value| value.as_bool()),
            Some(true)
        );
        assert_eq!(
            settings
                .get("analytics")
                .and_then(|analytics| analytics.get("daily_active_day"))
                .and_then(|value| value.as_str()),
            Some("2026-12-19")
        );
        assert_eq!(
            fs::read_to_string(new_dir.join("plugins_data/codex/state.json")).unwrap(),
            "state"
        );
        assert!(new_dir.join(MARKER_FILE_NAME).exists());
        assert!(new_dir.join(AUTOSTART_HANDOFF_FILE_NAME).exists());
        assert!(!new_dir.join(IN_PROGRESS_FILE_NAME).exists());
        let _ = fs::remove_dir_all(root);
    }
}
