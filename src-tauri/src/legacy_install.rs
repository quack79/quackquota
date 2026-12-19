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
pub fn get_legacy_quotaquack_install() -> LegacyQuotaQuackInstall {
    detect_legacy_quotaquack_install()
}

#[cfg(target_os = "windows")]
fn detect_legacy_quotaquack_install() -> LegacyQuotaQuackInstall {
    for root in REGISTRY_ROOTS {
        let Some(stdout) = query_legacy_uninstall(root) else {
            continue;
        };
        let entry = parse_legacy_uninstall_entry(&stdout);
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

/// User installs take precedence over machine-wide installs.
#[cfg(any(target_os = "windows", test))]
const REGISTRY_ROOTS: [&str; 2] = ["HKCU", "HKLM"];

#[cfg(any(target_os = "windows", test))]
fn registry_key_for(root: &str) -> String {
    format!(r"{root}\{LEGACY_UNINSTALL_KEY}")
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Default, PartialEq, Eq)]
struct LegacyUninstallEntry {
    display_name: Option<String>,
    display_version: Option<String>,
    install_location: Option<String>,
    uninstall_string: Option<String>,
}

/// Splits the first whitespace-delimited token from `input`, trimming leading
/// whitespace. Returns the token and the remaining text (which may be empty).
#[cfg(any(target_os = "windows", test))]
fn take_token(input: &str) -> Option<(&str, &str)> {
    let input = input.trim_start();
    if input.is_empty() {
        return None;
    }
    match input.find(|c: char| c.is_whitespace()) {
        Some(index) => Some((&input[..index], &input[index..])),
        None => Some((input, "")),
    }
}

/// Parses one value row from `reg query` output:
/// `<name> <REG_SZ|REG_EXPAND_SZ> <data>`. Header, blank and error rows yield
/// `None`.
#[cfg(any(target_os = "windows", test))]
fn parse_reg_value_line(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with("HKEY_") {
        return None;
    }
    let (name, rest) = take_token(trimmed)?;
    let (kind, data) = take_token(rest)?;
    if !kind.eq_ignore_ascii_case("REG_SZ") && !kind.eq_ignore_ascii_case("REG_EXPAND_SZ") {
        return None;
    }
    Some((name, data.trim()))
}

/// Extracts the legacy uninstall entry fields from `reg query` stdout.
/// Unknown values, headers, blank lines and error text are ignored.
#[cfg(any(target_os = "windows", test))]
fn parse_legacy_uninstall_entry(stdout: &str) -> LegacyUninstallEntry {
    let mut entry = LegacyUninstallEntry::default();
    for line in stdout.lines() {
        let Some((name, data)) = parse_reg_value_line(line) else {
            continue;
        };
        if name.eq_ignore_ascii_case("DisplayName") {
            entry.display_name = Some(data.to_string());
        } else if name.eq_ignore_ascii_case("DisplayVersion") {
            entry.display_version = Some(data.to_string());
        } else if name.eq_ignore_ascii_case("InstallLocation") {
            entry.install_location = Some(data.to_string());
        } else if name.eq_ignore_ascii_case("UninstallString") {
            entry.uninstall_string = Some(data.to_string());
        }
    }
    entry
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
/// `<install folder>\QuotaQuack.exe` path.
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
    let executable_path = join_windows_path(&folder, "QuotaQuack.exe");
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

#[cfg(target_os = "windows")]
fn query_legacy_uninstall(root: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let key = registry_key_for(root);
    match Command::new("reg")
        .args(["query", &key])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(output) if output.status.success() => {
            Some(String::from_utf8_lossy(&output.stdout).into_owned())
        }
        Ok(output) => {
            log::debug!(
                "legacy install: reg query {} exited with {}",
                key,
                output.status
            );
            None
        }
        Err(error) => {
            log::warn!("legacy install: reg query {} failed: {}", key, error);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID_STDOUT: &str = concat!(
        "\r\n",
        "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QuotaQuack\r\n",
        "    DisplayName    REG_SZ    QuotaQuack\r\n",
        "    Publisher    REG_SZ    Quack\r\n",
        "    DisplayVersion    REG_SZ    0.6.38\r\n",
        "    InstallLocation    REG_SZ    C:\\Users\\Me\\AppData\\Local\\QuotaQuack\r\n",
        "    UninstallString    REG_SZ    \"C:\\Users\\Me\\AppData\\Local\\QuotaQuack\\uninstall.exe\" /S\r\n",
    );

    fn entry(display_name: Option<&str>) -> LegacyUninstallEntry {
        LegacyUninstallEntry {
            display_name: display_name.map(str::to_string),
            display_version: Some("0.6.38".to_string()),
            install_location: Some(r"C:\Legacy\QuotaQuack".to_string()),
            uninstall_string: None,
        }
    }

    #[test]
    fn parser_extracts_values_and_ignores_noise() {
        let stdout = concat!(
            "\r\n",
            "HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\QuotaQuack\r\n",
            "    DisplayName    REG_SZ    QuotaQuack\r\n",
            "    DisplayVersion    REG_SZ    0.6.38\r\n",
            "    InstallLocation    REG_SZ    C:\\Legacy\\QuotaQuack\r\n",
            "    UninstallString    REG_EXPAND_SZ    C:\\Legacy\\QuotaQuack\\uninstall.exe\r\n",
            "    Unrelated    REG_DWORD    1\r\n",
            "ERROR: The system was unable to find the specified registry key or value.\r\n",
            "    DisplayName    REG_DWORD    Wrong\r\n",
            "garbage line without a type\r\n",
        );
        let parsed = parse_legacy_uninstall_entry(stdout);
        assert_eq!(parsed.display_name.as_deref(), Some("QuotaQuack"));
        assert_eq!(parsed.display_version.as_deref(), Some("0.6.38"));
        assert_eq!(
            parsed.install_location.as_deref(),
            Some(r"C:\Legacy\QuotaQuack")
        );
        assert_eq!(
            parsed.uninstall_string.as_deref(),
            Some(r"C:\Legacy\QuotaQuack\uninstall.exe")
        );
    }

    #[test]
    fn valid_entry_with_existing_exe_reports_installed_and_version() {
        let parsed = parse_legacy_uninstall_entry(VALID_STDOUT);
        let mut checked = None;
        let result = evaluate_legacy_install(&parsed, |path| {
            checked = Some(path.to_string());
            true
        });
        assert_eq!(
            checked.as_deref(),
            Some(r"C:\Users\Me\AppData\Local\QuotaQuack\QuotaQuack.exe")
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
            assert_eq!(path, r"C:\Legacy\QuotaQuack\QuotaQuack.exe");
            false
        });
        assert_eq!(result, not_installed());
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
            Some(r"C:\Legacy\QuotaQuack\QuotaQuack.exe")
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
            Some(r"C:\Program Files\QuotaQuack\QuotaQuack.exe")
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
            Some(r"C:\Program Files\QuotaQuack\QuotaQuack.exe")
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
            get_legacy_quotaquack_install(),
            LegacyQuotaQuackInstall {
                installed: false,
                display_version: None,
            }
        );
    }
}
