//! Read-only detection of a legacy QuotaQuack install on Windows.
//!
//! QuackQuota replaced the QuotaQuack app (Tauri identifier
//! `com.quack79.quotaquack`). This module reports whether the old per-machine
//! or per-user install is still registered and its executable still present,
//! so the UI can offer to remove it. It never writes to the registry or disk.

use serde::Serialize;

/// Result of looking for a legacy QuotaQuack installation.
///
/// Serializes as `{"installed":false}`, `{"installed":true}` or
/// `{"installed":true,"displayVersion":"0.6.38"}`. An absent or blank
/// `DisplayVersion` is omitted rather than serialized as `null` or `""`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LegacyQuotaQuackInstall {
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_version: Option<String>,
}

fn not_installed() -> LegacyQuotaQuackInstall {
    LegacyQuotaQuackInstall {
        installed: false,
        display_version: None,
    }
}

/// Reports whether a legacy QuotaQuack install is still present.
#[tauri::command]
pub async fn get_legacy_quotaquack_install() -> LegacyQuotaQuackInstall {
    match tauri::async_runtime::spawn_blocking(detect_legacy_quotaquack_install).await {
        Ok(result) => result,
        Err(error) => {
            log::warn!("legacy install: detection task failed: {}", error);
            not_installed()
        }
    }
}

#[cfg(target_os = "windows")]
fn detect_legacy_quotaquack_install() -> LegacyQuotaQuackInstall {
    for root_label in REGISTRY_ROOTS {
        let Some(entry) = read_legacy_uninstall_entry(root_label) else {
            continue;
        };
        let result = evaluate_legacy_install(&entry, |path| std::path::Path::new(path).is_file());
        if result.installed {
            return result;
        }
    }
    not_installed()
}

#[cfg(not(target_os = "windows"))]
fn detect_legacy_quotaquack_install() -> LegacyQuotaQuackInstall {
    not_installed()
}

#[cfg(any(target_os = "windows", test))]
const LEGACY_DISPLAY_NAME: &str = "QuotaQuack";

#[cfg(any(target_os = "windows", test))]
const LEGACY_UNINSTALL_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Uninstall\QuotaQuack";

#[cfg(any(target_os = "windows", test))]
const LEGACY_EXECUTABLE_NAME: &str = "quotaquack.exe";

/// User installs take precedence over machine-wide installs.
#[cfg(any(target_os = "windows", test))]
const REGISTRY_ROOTS: [&str; 2] = ["HKCU", "HKLM"];

#[cfg(any(target_os = "windows", test))]
fn registry_key_for(root: &str) -> String {
    format!(r"{root}\{LEGACY_UNINSTALL_KEY}")
}

#[cfg(target_os = "windows")]
fn registry_root(label: &str) -> Option<&'static windows_registry::Key> {
    match label {
        "HKCU" => Some(windows_registry::CURRENT_USER),
        "HKLM" => Some(windows_registry::LOCAL_MACHINE),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn read_registry_string(key: &windows_registry::Key, name: &str) -> Option<String> {
    key.get_string(name).ok()
}

/// Reads the legacy uninstall entry from one registry root, returning `None`
/// when the key is absent. Missing individual values map to `None`.
#[cfg(target_os = "windows")]
fn read_legacy_uninstall_entry(root_label: &str) -> Option<LegacyUninstallEntry> {
    let root = registry_root(root_label)?;
    let key = match root.open(LEGACY_UNINSTALL_KEY) {
        Ok(key) => key,
        Err(error) => {
            log::debug!(
                "legacy install: {} key {} unavailable: {}",
                root_label,
                registry_key_for(root_label),
                error
            );
            return None;
        }
    };
    Some(LegacyUninstallEntry {
        display_name: read_registry_string(&key, "DisplayName"),
        display_version: read_registry_string(&key, "DisplayVersion"),
        install_location: read_registry_string(&key, "InstallLocation"),
        uninstall_string: read_registry_string(&key, "UninstallString"),
    })
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Default, PartialEq, Eq)]
struct LegacyUninstallEntry {
    display_name: Option<String>,
    display_version: Option<String>,
    install_location: Option<String>,
    uninstall_string: Option<String>,
}

#[cfg(any(target_os = "windows", test))]
fn is_absolute_windows_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    let drive_absolute = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let unc = (path.starts_with(r"\\") || path.starts_with("//"))
        && path.trim_start_matches(['\\', '/']).contains(['\\', '/']);
    drive_absolute || unc
}

/// Accepts a registry folder path after trimming, unquoting and dropping a
/// trailing separator. Rejects empty, relative or malformed values.
#[cfg(any(target_os = "windows", test))]
fn normalize_install_folder(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let unquoted = if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };
    if unquoted.is_empty()
        || unquoted.contains('"')
        || unquoted.contains('\0')
        || !is_absolute_windows_path(unquoted)
    {
        return None;
    }

    let without_trailing = unquoted.trim_end_matches(['\\', '/']);
    if without_trailing.len() == 2
        && without_trailing.as_bytes()[0].is_ascii_alphabetic()
        && without_trailing.as_bytes()[1] == b':'
    {
        // Preserve a drive root as `C:\` so joining works without a separator.
        return Some(format!("{without_trailing}\\"));
    }
    if without_trailing.is_empty() {
        return None;
    }
    Some(without_trailing.to_string())
}

/// Extracts the executable path from an `UninstallString` value. Handles a
/// quoted executable followed by arguments and an unquoted executable path
/// ending in `.exe`, also followed by optional arguments.
#[cfg(any(target_os = "windows", test))]
fn executable_from_uninstall_string(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let executable = rest[..end].trim();
        if executable.is_empty() {
            None
        } else {
            Some(executable.to_string())
        }
    } else {
        let bytes = trimmed.as_bytes();
        if bytes.len() < 4 {
            return None;
        }
        for index in 0..=bytes.len() - 4 {
            if !bytes[index..index + 4].eq_ignore_ascii_case(b".exe") {
                continue;
            }
            let end = index + 4;
            let followed_by_separator = end == bytes.len()
                || trimmed[end..]
                    .chars()
                    .next()
                    .is_some_and(char::is_whitespace);
            if !followed_by_separator {
                continue;
            }
            let candidate = trimmed[..end].trim();
            if !candidate.is_empty() {
                return Some(candidate.to_string());
            }
        }
        None
    }
}

#[cfg(any(target_os = "windows", test))]
fn parent_windows_directory(executable: &str) -> Option<String> {
    let trimmed = executable.trim();
    let separator = trimmed.rfind(['\\', '/'])?;
    let parent = &trimmed[..separator];
    if parent.is_empty() {
        return None;
    }
    Some(parent.to_string())
}

/// Finds the installation folder: `InstallLocation` first, otherwise the
/// directory containing the `UninstallString` executable.
#[cfg(any(target_os = "windows", test))]
fn resolve_install_folder(entry: &LegacyUninstallEntry) -> Option<String> {
    if let Some(folder) = entry
        .install_location
        .as_deref()
        .and_then(normalize_install_folder)
    {
        return Some(folder);
    }
    let executable = executable_from_uninstall_string(entry.uninstall_string.as_deref()?)?;
    let parent = parent_windows_directory(&executable)?;
    normalize_install_folder(&parent)
}

#[cfg(any(target_os = "windows", test))]
fn join_windows_path(folder: &str, name: &str) -> String {
    if folder.ends_with(['\\', '/']) {
        format!("{folder}{name}")
    } else {
        format!("{folder}\\{name}")
    }
}

/// Decides whether a parsed uninstall entry represents a verified legacy
/// QuotaQuack install. `exe_exists` receives the candidate
/// `<install folder>\quotaquack.exe` path.
#[cfg(any(target_os = "windows", test))]
fn evaluate_legacy_install<F>(
    entry: &LegacyUninstallEntry,
    exe_exists: F,
) -> LegacyQuotaQuackInstall
where
    F: FnOnce(&str) -> bool,
{
    if entry.display_name.as_deref().map(str::trim) != Some(LEGACY_DISPLAY_NAME) {
        return not_installed();
    }
    let Some(folder) = resolve_install_folder(entry) else {
        return not_installed();
    };
    let executable_path = join_windows_path(&folder, LEGACY_EXECUTABLE_NAME);
    if !exe_exists(&executable_path) {
        return not_installed();
    }
    let display_version = entry
        .display_version
        .as_deref()
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .map(str::to_owned);
    LegacyQuotaQuackInstall {
        installed: true,
        display_version,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(display_name: Option<&str>) -> LegacyUninstallEntry {
        LegacyUninstallEntry {
            display_name: display_name.map(str::to_string),
            display_version: Some("0.6.38".to_string()),
            install_location: Some(r"C:\Legacy\QuotaQuack".to_string()),
            uninstall_string: None,
        }
    }

    #[test]
    fn valid_entry_with_existing_exe_reports_installed_and_version() {
        let parsed = LegacyUninstallEntry {
            display_name: Some("QuotaQuack".to_string()),
            display_version: Some("0.6.38".to_string()),
            install_location: Some(r"C:\Users\Me\AppData\Local\QuotaQuack".to_string()),
            uninstall_string: Some(
                r#""C:\Users\Me\AppData\Local\QuotaQuack\uninstall.exe" /S"#.to_string(),
            ),
        };
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Users\Me\AppData\Local\QuotaQuack\quotaquack.exe")
        );
        assert!(result.installed);
        assert_eq!(result.display_version.as_deref(), Some("0.6.38"));
    }

    #[test]
    fn wrong_or_missing_display_name_is_not_installed() {
        for display_name in [Some("QuotaQuack Beta"), Some("OpenUsage"), None] {
            let result = evaluate_legacy_install(&entry(display_name), |_| {
                panic!("exe existence must not be checked for a non-legacy entry")
            });
            assert!(!result.installed);
            assert_eq!(result.display_version, None);
        }
    }

    #[test]
    fn trimmed_display_name_matches_exactly() {
        let result = evaluate_legacy_install(&entry(Some("  QuotaQuack  ")), |_| true);
        assert!(result.installed);
    }

    #[test]
    fn missing_executable_is_not_installed() {
        let result = evaluate_legacy_install(&entry(Some("QuotaQuack")), |path| {
            assert_eq!(path, r"C:\Legacy\QuotaQuack\quotaquack.exe");
            false
        });
        assert_eq!(result, not_installed());
    }

    #[test]
    fn non_ascii_install_folder_checks_exact_unicode_executable_path() {
        let parsed = LegacyUninstallEntry {
            display_name: Some("QuotaQuack".to_string()),
            display_version: Some("0.6.38".to_string()),
            install_location: Some(r"C:\Users\José\AppData\Local\QuotaQuack".to_string()),
            uninstall_string: None,
        };
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Users\José\AppData\Local\QuotaQuack\quotaquack.exe")
        );
        assert!(result.installed);
        assert_eq!(result.display_version.as_deref(), Some("0.6.38"));
    }

    #[test]
    fn install_location_trailing_slash_and_quotes_are_normalized() {
        let mut parsed = entry(Some("QuotaQuack"));
        parsed.install_location = Some(r#"  "C:\Legacy\QuotaQuack\"  "#.to_string());
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert!(result.installed);
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Legacy\QuotaQuack\quotaquack.exe")
        );
    }

    #[test]
    fn missing_install_location_falls_back_to_quoted_uninstall_string() {
        let mut parsed = entry(Some("QuotaQuack"));
        parsed.install_location = None;
        parsed.uninstall_string =
            Some(r#""C:\Program Files\QuotaQuack\uninstall.exe" /S"#.to_string());
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert!(result.installed);
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Program Files\QuotaQuack\quotaquack.exe")
        );
    }

    #[test]
    fn blank_install_location_falls_back_to_unquoted_uninstall_string() {
        let mut parsed = entry(Some("QuotaQuack"));
        parsed.install_location = Some("   ".to_string());
        parsed.uninstall_string = Some(r"C:\Program Files\QuotaQuack\uninstall.exe /S".to_string());
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert!(result.installed);
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Program Files\QuotaQuack\quotaquack.exe")
        );
    }

    #[test]
    fn empty_or_unusable_install_folders_are_not_installed() {
        let cases = [
            (Some(""), None),
            (Some("   "), None),
            (Some("\"\""), Some("")),
            (Some("QuotaQuack"), None),
            (Some("\"C:\\Legacy\\QuotaQuack"), None),
            (None, Some("")),
            (None, Some("uninstall.exe")),
            (None, Some("uninstall.exe /S")),
            (None, Some(r#""C:\Legacy\QuotaQuack\uninstall.exe"#)),
            (None, Some(r"relative\uninstall.exe /S")),
        ];
        for (index, (location, uninstall)) in cases.into_iter().enumerate() {
            let parsed = LegacyUninstallEntry {
                display_name: Some("QuotaQuack".to_string()),
                display_version: Some("0.6.38".to_string()),
                install_location: location.map(str::to_string),
                uninstall_string: uninstall.map(str::to_string),
            };
            let result = evaluate_legacy_install(&parsed, |_| true);
            assert!(
                !result.installed,
                "case {index} should be rejected: {parsed:?}"
            );
        }
    }

    #[test]
    fn empty_or_missing_display_version_is_omitted() {
        for version in [None, Some(""), Some("   ")] {
            let mut parsed = entry(Some("QuotaQuack"));
            parsed.display_version = version.map(str::to_string);
            let result = evaluate_legacy_install(&parsed, |_| true);
            assert!(result.installed);
            assert_eq!(result.display_version, None);
            assert_eq!(
                serde_json::to_string(&result).unwrap(),
                r#"{"installed":true}"#
            );
        }
    }

    #[test]
    fn display_version_is_trimmed() {
        let mut parsed = entry(Some("QuotaQuack"));
        parsed.display_version = Some("  0.6.38  ".to_string());
        let result = evaluate_legacy_install(&parsed, |_| true);
        assert_eq!(result.display_version.as_deref(), Some("0.6.38"));
    }

    #[test]
    fn serialized_json_shapes_match_contract() {
        let not_installed = LegacyQuotaQuackInstall {
            installed: false,
            display_version: None,
        };
        assert_eq!(
            serde_json::to_string(&not_installed).unwrap(),
            r#"{"installed":false}"#
        );

        let without_version = LegacyQuotaQuackInstall {
            installed: true,
            display_version: None,
        };
        assert_eq!(
            serde_json::to_string(&without_version).unwrap(),
            r#"{"installed":true}"#
        );

        let with_version = LegacyQuotaQuackInstall {
            installed: true,
            display_version: Some("0.6.38".to_string()),
        };
        assert_eq!(
            serde_json::to_string(&with_version).unwrap(),
            r#"{"installed":true,"displayVersion":"0.6.38"}"#
        );
    }

    #[test]
    fn registry_roots_are_queried_hkcu_then_hklm() {
        assert_eq!(REGISTRY_ROOTS, ["HKCU", "HKLM"]);
        assert_eq!(
            registry_key_for("HKCU"),
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\QuotaQuack"
        );
        assert_eq!(
            registry_key_for("HKLM"),
            r"HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QuotaQuack"
        );
    }

    #[test]
    fn non_windows_command_reports_not_installed() {
        #[cfg(not(target_os = "windows"))]
        assert_eq!(
            tauri::async_runtime::block_on(get_legacy_quotaquack_install()),
            LegacyQuotaQuackInstall {
                installed: false,
                display_version: None,
            }
        );
    }
}
