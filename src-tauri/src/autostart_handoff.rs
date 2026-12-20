// Windows start-on-login (Run key) handoff from legacy QuotaQuack to QuackQuota.
// Pure parsing/decision helpers are compiled in test builds so the contract can
// be exercised on macOS; only the registry commands are Windows-only.

#[cfg(any(target_os = "windows", test))]
pub(crate) const NEW_RUN_VALUE_NAME: &str = "QuackQuota";
#[cfg(any(target_os = "windows", test))]
pub(crate) const LEGACY_RUN_VALUE_NAME: &str = "QuotaQuack";

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StartOnLoginHandoff {
    Disabled,
    RegistrationFailed,
    ConfirmationFailed,
    LegacyCleaned,
    LegacyCleanupPending,
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn handoff_start_on_login<Register, Confirm, Cleanup>(
    want_autostart: bool,
    is_new_registered_correctly: bool,
    register_new: Register,
    confirm_new: Confirm,
    cleanup_legacy: Cleanup,
) -> StartOnLoginHandoff
where
    Register: FnOnce() -> bool,
    Confirm: FnOnce() -> bool,
    Cleanup: FnOnce() -> bool,
{
    if !want_autostart {
        return StartOnLoginHandoff::Disabled;
    }
    if !is_new_registered_correctly && !register_new() {
        return StartOnLoginHandoff::RegistrationFailed;
    }
    if !confirm_new() {
        return StartOnLoginHandoff::ConfirmationFailed;
    }
    if cleanup_legacy() {
        StartOnLoginHandoff::LegacyCleaned
    } else {
        StartOnLoginHandoff::LegacyCleanupPending
    }
}

/// Parses the data column for `value_name` from `reg query <Run key>` output.
/// Only lines whose first whitespace token is the value name and whose type is
/// REG_SZ/REG_EXPAND_SZ count, so header/path/error text cannot match.
#[cfg(any(target_os = "windows", test))]
fn parse_reg_run_value(stdout: &str, value_name: &str) -> Option<String> {
    for line in stdout.lines() {
        let trimmed = line.trim();
        let mut tokens = trimmed.split_whitespace();
        let Some(name) = tokens.next() else {
            continue;
        };
        if !name.eq_ignore_ascii_case(value_name) {
            continue;
        }
        let Some(kind) = tokens.next() else {
            continue;
        };
        if !kind.eq_ignore_ascii_case("REG_SZ") && !kind.eq_ignore_ascii_case("REG_EXPAND_SZ") {
            continue;
        }
        let after_name = &trimmed[name.len()..];
        let after_name = after_name.trim_start();
        let data = &after_name[kind.len()..];
        return Some(data.trim().to_string());
    }
    None
}

/// Extracts the executable from a Run command line.
///
/// Quoted commands yield the contents of the quotes. Unquoted commands scan
/// left-to-right for a case-insensitive `.exe` token followed by whitespace or
/// end of string; the candidate is the prefix through `.exe`. A candidate that
/// contains whitespace is only accepted when `candidate_allowed` accepts it,
/// preventing a trailing argument from being mistaken for the executable.
#[cfg(any(target_os = "windows", test))]
fn parse_command_executable<F>(command: &str, candidate_allowed: F) -> Option<String>
where
    F: Fn(&str) -> bool,
{
    let trimmed = command.trim_start();
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let quoted = rest[..end].trim();
        if quoted.is_empty() {
            return None;
        }
        return Some(quoted.to_string());
    }

    let bytes = command.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    for index in 0..=bytes.len() - 4 {
        if !bytes[index..index + 4].eq_ignore_ascii_case(b".exe") {
            continue;
        }
        let end = index + 4;
        let followed_by_separator = end == bytes.len()
            || command[end..]
                .chars()
                .next()
                .is_some_and(char::is_whitespace);
        if !followed_by_separator {
            continue;
        }
        let candidate = command[..end].trim();
        if !candidate.chars().any(char::is_whitespace) || candidate_allowed(candidate) {
            return Some(candidate.to_string());
        }
    }
    None
}

/// Normalizes a Windows path for case-insensitive comparison: trims wrapping
/// whitespace/quotes, unifies separators to `\`, strips `\\?\`, lowercases,
/// and drops trailing separators except on a root path.
#[cfg(any(target_os = "windows", test))]
fn normalize_windows_path(path: &str) -> String {
    let trimmed = path
        .trim()
        .trim_matches(|c: char| c == '"' || c.is_whitespace());
    let replaced = trimmed.replace('/', "\\");
    let stripped = if let Some(unc) = replaced.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        replaced
            .strip_prefix(r"\\?\")
            .unwrap_or(&replaced)
            .to_string()
    };
    let mut normalized = stripped.to_lowercase();
    while normalized.ends_with('\\') && !is_windows_root(&normalized) {
        normalized.pop();
    }
    normalized
}

#[cfg(any(target_os = "windows", test))]
fn is_windows_root(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() == 1 && bytes[0] == b'\\'
        || bytes.len() == 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'\\'
}

#[cfg(any(target_os = "windows", test))]
fn command_matches_expected_exe(command: &str, expected_exe: &str) -> bool {
    let expected = normalize_windows_path(expected_exe);
    parse_command_executable(command, |candidate| {
        normalize_windows_path(candidate) == expected
    })
    .is_some_and(|executable| normalize_windows_path(&executable) == expected)
}

#[cfg(any(target_os = "windows", test))]
fn is_verified_legacy_quota_quack_exe(executable: &str, current_exe: Option<&str>) -> bool {
    let trimmed = executable.trim_matches(|c: char| c == '"' || c.is_whitespace());
    if trimmed.is_empty() {
        return false;
    }

    let bytes = trimmed.as_bytes();
    let drive_absolute = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let unc_absolute = trimmed.starts_with(r"\\");
    if !drive_absolute && !unc_absolute {
        return false;
    }

    let Some(basename) = trimmed.rsplit(['\\', '/']).next() else {
        return false;
    };
    if !basename.eq_ignore_ascii_case("QuotaQuack.exe") {
        return false;
    }

    if let Some(current) = current_exe
        && normalize_windows_path(trimmed) == normalize_windows_path(current)
    {
        return false;
    }
    true
}

/// Decides whether a QuotaQuack Run value in one root's query output should be
/// removed during the pending legacy cleanup handoff.
#[cfg(any(target_os = "windows", test))]
fn should_remove_legacy_run_value(
    pending_handoff: bool,
    value_name: &str,
    query_output: &str,
    current_exe: Option<&str>,
) -> bool {
    if !pending_handoff || value_name != LEGACY_RUN_VALUE_NAME {
        return false;
    }
    let Some(command) = parse_reg_run_value(query_output, value_name) else {
        return false;
    };
    let Some(executable) = parse_command_executable(&command, |candidate| {
        std::path::Path::new(candidate).is_file()
    }) else {
        return false;
    };
    is_verified_legacy_quota_quack_exe(&executable, current_exe)
}

#[cfg(target_os = "windows")]
fn run_key(root: &str) -> String {
    format!(r"{}\Software\Microsoft\Windows\CurrentVersion\Run", root)
}

#[cfg(target_os = "windows")]
fn query_run_key(root: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let key = run_key(root);
    let output = Command::new("reg")
        .args(["query", &key])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Windows: confirms QuackQuota's Run value exists in HKCU or HKLM and points
/// at `expected_exe`.
#[cfg(target_os = "windows")]
pub(crate) fn new_run_value_confirmed(expected_exe: &std::path::Path) -> bool {
    let expected = expected_exe.to_string_lossy();
    for root in ["HKCU", "HKLM"] {
        if query_run_key(root).is_some_and(|stdout| {
            parse_reg_run_value(&stdout, NEW_RUN_VALUE_NAME)
                .is_some_and(|command| command_matches_expected_exe(&command, &expected))
        }) {
            return true;
        }
    }
    false
}

/// Windows: retries removing the verified legacy `QuotaQuack` Run value when
/// the pending handoff marker exists. The marker is removed only after both
/// roots are queried and any matching legacy entries are deleted successfully.
#[cfg(target_os = "windows")]
pub(crate) fn cleanup_pending_legacy_autostart(app_data_dir: &std::path::Path) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let marker = app_data_dir.join(crate::legacy_migration::AUTOSTART_HANDOFF_FILE_NAME);
    if !marker.exists() {
        return true;
    }

    let current_exe = std::env::current_exe()
        .ok()
        .map(|path| path.to_string_lossy().into_owned());
    let mut all_ok = true;
    for root in ["HKCU", "HKLM"] {
        let Some(stdout) = query_run_key(root) else {
            log::warn!("autostart handoff: failed to query {} Run key", root);
            all_ok = false;
            continue;
        };
        if !should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            &stdout,
            current_exe.as_deref(),
        ) {
            continue;
        }
        let key = run_key(root);
        match Command::new("reg")
            .args(["delete", &key, "/v", LEGACY_RUN_VALUE_NAME, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
        {
            Ok(status) if status.success() => {
                log::info!(
                    "autostart handoff: removed legacy {} from {}",
                    LEGACY_RUN_VALUE_NAME,
                    root
                );
            }
            Ok(status) => {
                log::warn!(
                    "autostart handoff: removing legacy {} from {} exited with {}",
                    LEGACY_RUN_VALUE_NAME,
                    root,
                    status
                );
                all_ok = false;
            }
            Err(error) => {
                log::warn!(
                    "autostart handoff: removing legacy {} from {} failed: {}",
                    LEGACY_RUN_VALUE_NAME,
                    root,
                    error
                );
                all_ok = false;
            }
        }
    }

    if !all_ok {
        return false;
    }
    match std::fs::remove_file(&marker) {
        Ok(()) => true,
        Err(error) => {
            log::warn!(
                "autostart handoff: failed to remove pending marker: {}",
                error
            );
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn handoff_skips_when_disabled() {
        let called = RefCell::new(Vec::new());
        let outcome = handoff_start_on_login(
            false,
            false,
            || {
                called.borrow_mut().push("register");
                true
            },
            || {
                called.borrow_mut().push("confirm");
                true
            },
            || {
                called.borrow_mut().push("cleanup");
                true
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::Disabled);
        assert!(called.borrow().is_empty());
    }

    #[test]
    fn handoff_stops_when_registration_fails() {
        let called = RefCell::new(Vec::new());
        let outcome = handoff_start_on_login(
            true,
            false,
            || {
                called.borrow_mut().push("register");
                false
            },
            || {
                called.borrow_mut().push("confirm");
                true
            },
            || {
                called.borrow_mut().push("cleanup");
                true
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::RegistrationFailed);
        assert_eq!(*called.borrow(), vec!["register"]);
    }

    #[test]
    fn handoff_stops_when_confirmation_fails() {
        let called = RefCell::new(Vec::new());
        let outcome = handoff_start_on_login(
            true,
            false,
            || {
                called.borrow_mut().push("register");
                true
            },
            || {
                called.borrow_mut().push("confirm");
                false
            },
            || {
                called.borrow_mut().push("cleanup");
                true
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::ConfirmationFailed);
        assert_eq!(*called.borrow(), vec!["register", "confirm"]);
    }

    #[test]
    fn handoff_repairs_stale_value_in_order() {
        let called = RefCell::new(Vec::new());
        let outcome = handoff_start_on_login(
            true,
            false,
            || {
                called.borrow_mut().push("register");
                true
            },
            || {
                called.borrow_mut().push("confirm");
                true
            },
            || {
                called.borrow_mut().push("cleanup");
                true
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::LegacyCleaned);
        assert_eq!(*called.borrow(), vec!["register", "confirm", "cleanup"]);
    }

    #[test]
    fn handoff_skips_register_when_already_correct() {
        let called = RefCell::new(Vec::new());
        let outcome = handoff_start_on_login(
            true,
            true,
            || {
                called.borrow_mut().push("register");
                true
            },
            || {
                called.borrow_mut().push("confirm");
                true
            },
            || {
                called.borrow_mut().push("cleanup");
                true
            },
        );
        assert_eq!(outcome, StartOnLoginHandoff::LegacyCleaned);
        assert_eq!(*called.borrow(), vec!["confirm", "cleanup"]);
    }

    #[test]
    fn handoff_retries_pending_cleanup_on_next_launch() {
        let first = handoff_start_on_login(true, true, || true, || true, || false);
        assert_eq!(first, StartOnLoginHandoff::LegacyCleanupPending);
        let second = handoff_start_on_login(true, true, || true, || true, || true);
        assert_eq!(second, StartOnLoginHandoff::LegacyCleaned);
    }

    #[test]
    fn quoted_unquoted_and_normalized_commands_match_current_exe() {
        let expected = r"C:\Program Files\QuackQuota\QuackQuota.exe";
        assert!(command_matches_expected_exe(
            r#""C:\Program Files\QuackQuota\QuackQuota.exe" --minimized"#,
            expected
        ));
        assert!(command_matches_expected_exe(
            r"C:\Program Files\QuackQuota\QuackQuota.exe --minimized",
            expected
        ));
        assert!(command_matches_expected_exe(
            r#""c:/program files/quackquota/QuackQuota.EXE""#,
            expected
        ));
        assert!(command_matches_expected_exe(
            r"\\?\C:\Program Files\QuackQuota\QuackQuota.exe",
            expected
        ));
        assert!(command_matches_expected_exe(
            r"C:\Tools\QuackQuota.exe",
            r"\\?\c:\tools\quackquota.exe"
        ));
    }

    #[test]
    fn stale_same_basename_in_other_directory_does_not_match() {
        assert!(!command_matches_expected_exe(
            r"C:\Other\QuackQuota.exe",
            r"C:\Program Files\QuackQuota\QuackQuota.exe"
        ));
        assert!(!command_matches_expected_exe(
            r#""C:\Other\QuackQuota.exe""#,
            r"C:\Program Files\QuackQuota\QuackQuota.exe"
        ));
    }

    #[test]
    fn normalize_windows_path_handles_case_slashes_prefix_and_trailing_separators() {
        assert_eq!(
            normalize_windows_path(r#" "C:/Program Files/QuackQuota/" "#),
            normalize_windows_path(r"C:\Program Files\QuackQuota")
        );
        assert_eq!(
            normalize_windows_path(r"\\?\C:\Tools\App.exe"),
            normalize_windows_path(r"c:\tools\app.exe")
        );
        assert_eq!(normalize_windows_path(r"C:\"), r"c:\");
        assert_eq!(
            normalize_windows_path(r"\\?\UNC\Server\Share\App.exe"),
            normalize_windows_path(r"\\server\share\app.exe")
        );
    }

    #[test]
    fn parser_does_not_treat_argument_as_executable() {
        let command = r"C:\Tools\launcher --target C:\Legacy\QuotaQuack.exe";
        assert_eq!(parse_command_executable(command, |_| false), None);
        assert_eq!(
            parse_command_executable(r"C:\Tools\wrapper.exe C:\Legacy\QuotaQuack.exe", |_| {
                false
            }),
            Some(r"C:\Tools\wrapper.exe".to_string())
        );
    }

    #[test]
    fn parser_requires_predicate_for_unquoted_path_with_spaces() {
        let command = r"C:\Program Files\QuackQuota\QuackQuota.exe --minimized";
        assert_eq!(parse_command_executable(command, |_| false), None);
        assert_eq!(
            parse_command_executable(command, |candidate| {
                candidate == r"C:\Program Files\QuackQuota\QuackQuota.exe"
            }),
            Some(r"C:\Program Files\QuackQuota\QuackQuota.exe".to_string())
        );
    }

    #[test]
    fn parser_rejects_empty_or_unclosed_quotes() {
        assert_eq!(parse_command_executable(r#""""#, |_| true), None);
        assert_eq!(
            parse_command_executable(r#""C:\Tools\App.exe"#, |_| true),
            None
        );
        assert_eq!(
            parse_command_executable(r#"  "C:\Tools\App.exe" --hidden"#, |_| false),
            Some(r"C:\Tools\App.exe".to_string())
        );
    }

    #[test]
    fn should_remove_requires_pending_handoff_and_legacy_value_name() {
        let query = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    C:\\Legacy\\QuotaQuack.exe\n";
        assert!(!should_remove_legacy_run_value(
            false,
            LEGACY_RUN_VALUE_NAME,
            query,
            None
        ));
        assert!(!should_remove_legacy_run_value(
            true,
            "OpenUsage",
            query,
            None
        ));
    }

    #[test]
    fn should_remove_never_removes_openusage_or_unrelated_entries() {
        let openusage = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    OpenUsage    REG_SZ    C:\\Legacy\\OpenUsage.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            openusage,
            None
        ));

        let unrelated = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    C:\\Legacy\\Other.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            unrelated,
            None
        ));
    }

    #[test]
    fn should_remove_verified_quotaquack_with_header_noise() {
        let quoted = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    QUOTAQUACK    REG_SZ    \"C:\\Legacy\\QuotaQuack.exe\" --minimized\r\n";
        assert!(should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            quoted,
            Some(r"C:\Program Files\QuackQuota\QuackQuota.exe")
        ));

        let unquoted = "HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_EXPAND_SZ    C:\\Legacy\\QuotaQuack.exe\n";
        assert!(should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            unquoted,
            Some(r"C:\Program Files\QuackQuota\QuackQuota.exe")
        ));
    }

    #[test]
    fn should_remove_rejects_argument_helper_non_absolute_and_current_exe() {
        let argument = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    C:\\Tools\\launcher --target C:\\Legacy\\QuotaQuack.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            argument,
            None
        ));

        let helper = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    C:\\Tools\\wrapper.exe C:\\Legacy\\QuotaQuack.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            helper,
            None
        ));

        let relative = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    QuotaQuack.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            relative,
            None
        ));

        let current = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuotaQuack    REG_SZ    C:\\Program Files\\QuackQuota\\QuotaQuack.exe\n";
        assert!(!should_remove_legacy_run_value(
            true,
            LEGACY_RUN_VALUE_NAME,
            current,
            Some(r"\\?\c:/program files/quackquota/QuotaQuack.exe")
        ));
    }

    #[test]
    fn parse_reg_run_value_ignores_header_path_matches_and_errors() {
        let header_only =
            "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\QuotaQuack\n";
        assert_eq!(
            parse_reg_run_value(header_only, LEGACY_RUN_VALUE_NAME),
            None
        );
        let error = "ERROR: The system was unable to find the specified registry key or value.\nQuotaQuack.exe not found\n";
        assert_eq!(parse_reg_run_value(error, LEGACY_RUN_VALUE_NAME), None);
        let line = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\n    QuackQuota    REG_SZ    \"C:\\Program Files\\QuackQuota\\QuackQuota.exe\" --flag\n";
        assert_eq!(
            parse_reg_run_value(line, NEW_RUN_VALUE_NAME),
            Some(r#""C:\Program Files\QuackQuota\QuackQuota.exe" --flag"#.to_string())
        );
    }
}
