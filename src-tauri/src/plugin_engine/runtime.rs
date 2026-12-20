use crate::accounts::{
    AccountIdentity, AccountKind, CapturedAccount, DiscoveredAccount, ProbeAccount,
};
use crate::plugin_engine::host_api;
use crate::plugin_engine::manifest::LoadedPlugin;
use rquickjs::{Array, Context, Ctx, Error, Object, Promise, Runtime, Value};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const PROBE_TIMEOUT_SECS: u64 = 30;

/// Per-provider probe lock. Both probe drivers — the Rust background-refresh loop
/// and the frontend's `start_probe_batch` workers — funnel through `run_probe`,
/// so serializing per provider here prevents two concurrent probes of the SAME
/// provider from each POSTing the same single-use OAuth refresh token (rotating
/// providers like Codex reject the second as reused) or racing the auth-file
/// write-back. Keys are scoped so different providers still probe in parallel,
/// while default and vault probes for a provider share one lock.
fn probe_lock_for(id: &str) -> Arc<Mutex<()>> {
    static PROBE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let map = PROBE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|p| p.into_inner());
    guard
        .entry(id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProgressFormat {
    Percent,
    Dollars,
    Count { suffix: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarChartPoint {
    label: String,
    value: f64,
    #[serde(rename = "valueLabel")]
    value_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MetricLine {
    Text {
        label: String,
        value: String,
        color: Option<String>,
        subtitle: Option<String>,
        #[serde(default, rename = "amountUsd", skip_serializing_if = "Option::is_none")]
        amount_usd: Option<f64>,
    },
    Progress {
        label: String,
        used: f64,
        limit: f64,
        format: ProgressFormat,
        #[serde(rename = "resetsAt")]
        resets_at: Option<String>,
        #[serde(rename = "periodDurationMs")]
        period_duration_ms: Option<u64>,
        color: Option<String>,
    },
    Badge {
        label: String,
        text: String,
        color: Option<String>,
        subtitle: Option<String>,
    },
    #[serde(rename = "barChart")]
    BarChart {
        label: String,
        points: Vec<BarChartPoint>,
        note: Option<String>,
        color: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginOutput {
    pub provider_id: String,
    pub display_name: String,
    pub plan: Option<String>,
    pub lines: Vec<MetricLine>,
    pub icon_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_identity: Option<AccountIdentity>,
}

fn probe_lock_key(plugin_id: &str, account: Option<&ProbeAccount>) -> String {
    let Some(account) = account else {
        return format!("default:{}", plugin_id);
    };
    match account.kind {
        // Vault probes can sync matching vault accounts from the live default
        // credentials, so they must not race a default probe for the provider.
        AccountKind::Default | AccountKind::Vault => format!("default:{}", account.provider_id),
        AccountKind::Folder => account
            .config_dir
            .as_deref()
            .and_then(crate::accounts::normalize_config_dir)
            .unwrap_or_else(|| account.id.clone()),
        AccountKind::Fixture => account.id.clone(),
    }
}

pub fn run_probe(plugin: &LoadedPlugin, app_data_dir: &Path, app_version: &str) -> PluginOutput {
    // Serialize concurrent probes of the same provider (background loop vs panel
    // batch) so token-rotating providers can't double-refresh / race the write.
    let lock = probe_lock_for(&probe_lock_key(&plugin.manifest.id, None));
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    run_probe_with_account_timeout(
        plugin,
        app_data_dir,
        app_version,
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        None,
    )
}

/// Extra-account probe entry point. Serialized by account scope so two workers
/// can't race the same account's auth files: folder probes by normalized config
/// dir, fixture probes by account id, and vault probes on the provider default
/// lock because they may also refresh live default credentials.
pub fn run_probe_for_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    account: &ProbeAccount,
) -> PluginOutput {
    let lock = probe_lock_for(&probe_lock_key(&plugin.manifest.id, Some(account)));
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    run_probe_with_account_timeout(
        plugin,
        app_data_dir,
        app_version,
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        Some(account),
    )
}

#[cfg(test)]
fn run_probe_with_timeout(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    timeout: Duration,
) -> PluginOutput {
    run_probe_with_account_timeout(plugin, app_data_dir, app_version, timeout, None)
}

fn run_probe_with_account_timeout(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    timeout: Duration,
    injected_account: Option<&ProbeAccount>,
) -> PluginOutput {
    let timeout_message = probe_timeout_message(timeout);
    let deadline_at = Instant::now()
        .checked_add(timeout)
        .unwrap_or_else(Instant::now);
    let deadline = host_api::ProbeDeadline::at(deadline_at);
    let fail = |message: String| error_output_for(plugin, message, injected_account);

    let rt = match Runtime::new() {
        Ok(rt) => rt,
        Err(_) => return fail("runtime error".to_string()),
    };
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline_at)));

    let ctx = match Context::full(&rt) {
        Ok(ctx) => ctx,
        Err(_) => return fail("runtime error".to_string()),
    };

    let plugin_id = plugin.manifest.id.clone();
    let display_name = plugin.manifest.name.clone();
    let entry_script = plugin.entry_script.clone();
    let icon_url = plugin.icon_data_url.clone();
    let accounts_supported = plugin.manifest.accounts;
    let app_data = app_data_dir.to_path_buf();

    ctx.with(|ctx| {
        if host_api::inject_host_api_with_deadline(
            &ctx,
            &plugin_id,
            &app_data,
            app_version,
            accounts_supported,
            deadline,
        )
        .is_err()
        {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("host api injection failed".to_string());
        }
        if let Some(account) = injected_account
            && inject_probe_account(&ctx, account).is_err()
        {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("account context injection failed".to_string());
        }
        if host_api::patch_http_wrapper(&ctx).is_err() {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("http wrapper patch failed".to_string());
        }
        if host_api::patch_ls_wrapper(&ctx).is_err() {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("ls wrapper patch failed".to_string());
        }
        if host_api::patch_ccusage_wrapper(&ctx).is_err() {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("ccusage wrapper patch failed".to_string());
        }
        if host_api::inject_utils(&ctx).is_err() {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("utils injection failed".to_string());
        }

        if ctx.eval::<(), _>(entry_script.as_bytes()).is_err() {
            if deadline.has_elapsed() {
                return fail(timeout_message.clone());
            }
            return fail("script eval failed".to_string());
        }

        let globals = ctx.globals();
        let plugin_obj: Object = match globals.get("__openusage_plugin") {
            Ok(obj) => obj,
            Err(_) => return fail("missing __openusage_plugin".to_string()),
        };

        let probe_fn: rquickjs::Function = match plugin_obj.get("probe") {
            Ok(f) => f,
            Err(_) => return fail("missing probe()".to_string()),
        };

        let probe_ctx: Value = globals
            .get("__openusage_ctx")
            .unwrap_or_else(|_| Value::new_undefined(ctx.clone()));

        let result_value: Value = match probe_fn.call((probe_ctx,)) {
            Ok(r) => r,
            Err(_) => {
                if deadline.has_elapsed() {
                    return fail(timeout_message.clone());
                }
                return fail(extract_error_string(&ctx));
            }
        };
        if deadline.has_elapsed() {
            return fail(timeout_message.clone());
        }
        let result: Object = if result_value.is_promise() {
            let promise: Promise = match result_value.into_promise() {
                Some(promise) => promise,
                None => {
                    return fail("probe() returned invalid promise".to_string());
                }
            };
            match promise.finish::<Object>() {
                Ok(obj) => obj,
                Err(Error::WouldBlock) => {
                    return fail("probe() returned unresolved promise".to_string());
                }
                Err(_) => {
                    if deadline.has_elapsed() {
                        return fail(timeout_message.clone());
                    }
                    return fail(extract_error_string(&ctx));
                }
            }
        } else {
            match result_value.into_object() {
                Some(obj) => obj,
                None => return fail("probe() returned non-object".to_string()),
            }
        };
        if deadline.has_elapsed() {
            return fail(timeout_message.clone());
        }

        let plan: Option<String> = result
            .get::<_, String>("plan")
            .ok()
            .filter(|s| !s.is_empty());
        let account_identity = parse_account_identity(&result);

        let lines = match parse_lines(&result) {
            Ok(lines) if !lines.is_empty() => lines,
            Ok(_) => vec![error_line("no lines returned".to_string())],
            Err(msg) => vec![error_line(msg)],
        };

        PluginOutput {
            provider_id: plugin_id,
            display_name,
            plan,
            lines,
            icon_url,
            account_id: injected_account.map(|account| account.id.clone()),
            account_label: injected_account.map(|account| account.display_label.clone()),
            account_identity,
        }
    })
}

fn parse_account_identity(result: &Object) -> Option<AccountIdentity> {
    let account: Object = result.get("account").ok()?;
    let key: String = account.get("key").ok()?;
    let key = key.trim().to_string();
    if key.is_empty() {
        return None;
    }
    let email = account
        .get::<_, String>("email")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let organization = account
        .get::<_, String>("organization")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    Some(AccountIdentity {
        key,
        email,
        organization,
    })
}

fn inject_probe_account<'js>(ctx: &Ctx<'js>, account: &ProbeAccount) -> rquickjs::Result<()> {
    let kind = match account.kind {
        AccountKind::Folder => "folder",
        AccountKind::Vault => "vault",
        AccountKind::Default | AccountKind::Fixture => return Ok(()),
    };
    let globals = ctx.globals();
    let probe_ctx: Object = globals.get("__openusage_ctx")?;
    let obj = Object::new(ctx.clone())?;
    obj.set("id", account.id.clone())?;
    obj.set("providerId", account.provider_id.clone())?;
    obj.set("kind", kind)?;
    if let Some(config_dir) = account
        .config_dir
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        obj.set("configDir", config_dir.to_string())?;
    }
    if let Some(credentials_text) = account.credentials_text.as_deref() {
        obj.set("credentialsText", credentials_text.to_string())?;
    }
    if !account.display_label.trim().is_empty() {
        obj.set("label", account.display_label.clone())?;
    }
    obj.set("matchesDefault", account.matches_default)?;
    if let Some(identity) = account.identity.as_ref() {
        let identity_obj = Object::new(ctx.clone())?;
        identity_obj.set("key", identity.key.clone())?;
        if let Some(email) = identity.email.as_deref() {
            identity_obj.set("email", email.to_string())?;
        }
        if let Some(organization) = identity.organization.as_deref() {
            identity_obj.set("organization", organization.to_string())?;
        }
        obj.set("identity", identity_obj)?;
    }
    probe_ctx.set("account", obj)?;
    Ok(())
}

fn run_optional_sync_hook<T>(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    hook_name: &str,
    timeout: Duration,
    arg: Option<&str>,
    parse: impl for<'js> FnOnce(&Ctx<'js>, Value<'js>) -> Result<T, String>,
) -> Result<Option<T>, String> {
    let timeout_message = probe_timeout_message(timeout);
    let deadline_at = Instant::now()
        .checked_add(timeout)
        .unwrap_or_else(Instant::now);
    let deadline = host_api::ProbeDeadline::at(deadline_at);

    let rt = Runtime::new().map_err(|_| "runtime error".to_string())?;
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline_at)));

    let ctx = Context::full(&rt).map_err(|_| "runtime error".to_string())?;
    let plugin_id = plugin.manifest.id.clone();
    let entry_script = plugin.entry_script.clone();
    let accounts_supported = plugin.manifest.accounts;
    let app_data = app_data_dir.to_path_buf();
    let hook_name = hook_name.to_string();

    ctx.with(|ctx| {
        if host_api::inject_host_api_with_deadline(
            &ctx,
            &plugin_id,
            &app_data,
            app_version,
            accounts_supported,
            deadline,
        )
        .is_err()
        {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "host api injection failed".to_string()
            });
        }
        if host_api::patch_http_wrapper(&ctx).is_err() {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "http wrapper patch failed".to_string()
            });
        }
        if host_api::patch_ls_wrapper(&ctx).is_err() {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "ls wrapper patch failed".to_string()
            });
        }
        if host_api::patch_ccusage_wrapper(&ctx).is_err() {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "ccusage wrapper patch failed".to_string()
            });
        }
        if host_api::inject_utils(&ctx).is_err() {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "utils injection failed".to_string()
            });
        }
        if ctx.eval::<(), _>(entry_script.as_bytes()).is_err() {
            return Err(if deadline.has_elapsed() {
                timeout_message
            } else {
                "script eval failed".to_string()
            });
        }
        if deadline.has_elapsed() {
            return Err(timeout_message);
        }

        let globals = ctx.globals();
        let plugin_obj: Object = match globals.get("__openusage_plugin") {
            Ok(obj) => obj,
            Err(_) => return Err("missing __openusage_plugin".to_string()),
        };
        let hook_value: Value = match plugin_obj.get(hook_name.as_str()) {
            Ok(value) => value,
            Err(_) => return Ok(None),
        };
        if hook_value.is_undefined() || hook_value.is_null() {
            return Ok(None);
        }
        let hook_fn: rquickjs::Function = match hook_value.into_function() {
            Some(func) => func,
            None => return Err(format!("{}() is not a function", hook_name)),
        };
        let probe_ctx: Value = globals
            .get("__openusage_ctx")
            .unwrap_or_else(|_| Value::new_undefined(ctx.clone()));

        let call_result = match arg {
            Some(arg) => hook_fn.call((probe_ctx, arg.to_string())),
            None => hook_fn.call((probe_ctx,)),
        };
        let result_value: Value = match call_result {
            Ok(value) => value,
            Err(_) => {
                return Err(if deadline.has_elapsed() {
                    timeout_message
                } else {
                    extract_error_string(&ctx)
                });
            }
        };
        if deadline.has_elapsed() {
            return Err(timeout_message);
        }
        if result_value.is_promise() {
            return Err(format!("{}() must be synchronous", hook_name));
        }
        parse(&ctx, result_value).map(Some)
    })
}

fn run_sync_hook<T>(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    hook_name: &str,
    timeout: Duration,
    parse: impl for<'js> FnOnce(&Ctx<'js>, Value<'js>) -> Result<T, String>,
) -> Result<T, String> {
    match run_optional_sync_hook(
        plugin,
        app_data_dir,
        app_version,
        hook_name,
        timeout,
        None,
        parse,
    )? {
        Some(value) => Ok(value),
        None => Err(format!("missing {}()", hook_name)),
    }
}

pub fn run_discover_accounts(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
) -> Result<Vec<DiscoveredAccount>, String> {
    run_sync_hook(
        plugin,
        app_data_dir,
        app_version,
        "discoverAccounts",
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        |_ctx, value| {
            let Some(array) = value.into_array() else {
                return Err("discoverAccounts() returned non-array".to_string());
            };
            let len = array.len();
            let mut accounts = Vec::new();
            for idx in 0..len {
                let item: Object = match array.get(idx) {
                    Ok(item) => item,
                    Err(_) => continue,
                };
                let config_dir: String = match item.get("configDir") {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                let config_dir = config_dir.trim().to_string();
                if config_dir.is_empty() {
                    continue;
                }
                let label = item
                    .get::<_, String>("label")
                    .ok()
                    .map(|label| label.trim().to_string())
                    .filter(|label| !label.is_empty());
                accounts.push(DiscoveredAccount {
                    config_dir,
                    label,
                    identity: None,
                });
            }
            Ok(accounts)
        },
    )
}

pub fn run_capture_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
) -> Result<CapturedAccount, String> {
    run_sync_hook(
        plugin,
        app_data_dir,
        app_version,
        "captureAccount",
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        |_ctx, value| {
            let Some(obj) = value.into_object() else {
                return Err("captureAccount() returned non-object".to_string());
            };
            let credentials: String = obj
                .get("credentials")
                .map_err(|_| "captureAccount() returned invalid credentials".to_string())?;
            let account = parse_account_identity(&obj);
            let label = obj
                .get::<_, String>("label")
                .ok()
                .map(|label| label.trim().to_string())
                .filter(|label| !label.is_empty());
            Ok(CapturedAccount {
                credentials,
                account,
                label,
            })
        },
    )
}

pub fn run_validate_credentials(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    text: &str,
) -> Result<(), String> {
    let hook_name = "validateCredentials";
    let _ = run_optional_sync_hook(
        plugin,
        app_data_dir,
        app_version,
        hook_name,
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        Some(text),
        |_ctx, value| {
            if let Some(valid) = value.as_bool()
                && !valid
            {
                return Err("Invalid credentials.".to_string());
            }
            Ok(())
        },
    )?;
    Ok(())
}

pub fn run_export_default_credentials(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
) -> Result<Option<String>, String> {
    run_optional_sync_hook(
        plugin,
        app_data_dir,
        app_version,
        "exportDefaultCredentials",
        Duration::from_secs(PROBE_TIMEOUT_SECS),
        None,
        |_ctx, value| {
            let Some(obj) = value.into_object() else {
                return Err("exportDefaultCredentials() returned non-object".to_string());
            };
            let credentials: String = obj.get("credentials").map_err(|_| {
                "exportDefaultCredentials() returned invalid credentials".to_string()
            })?;
            if credentials.trim().is_empty() {
                return Err("exportDefaultCredentials() returned empty credentials".to_string());
            }
            Ok(credentials)
        },
    )
}

fn parse_lines(result: &Object) -> Result<Vec<MetricLine>, String> {
    let lines: Array = result
        .get("lines")
        .map_err(|_| "missing lines".to_string())?;

    let mut out = Vec::new();
    let len = lines.len();
    for idx in 0..len {
        let line: Object = lines
            .get(idx)
            .map_err(|_| format!("invalid line at index {}", idx))?;

        let line_type: String = line.get("type").unwrap_or_default();
        let label = line.get::<_, String>("label").unwrap_or_default();
        let color = line.get::<_, String>("color").ok();
        let subtitle = line.get::<_, String>("subtitle").ok();

        match line_type.as_str() {
            "text" => {
                let value = line.get::<_, String>("value").unwrap_or_default();
                out.push(MetricLine::Text {
                    label,
                    value,
                    color,
                    subtitle,
                    amount_usd: line
                        .get::<_, f64>("amountUsd")
                        .ok()
                        .filter(|n| n.is_finite()),
                });
            }
            "progress" => {
                let used_value: Value = match line.get("used") {
                    Ok(v) => v,
                    Err(_) => {
                        out.push(error_line(format!(
                            "progress line at index {} missing used",
                            idx
                        )));
                        continue;
                    }
                };
                let used = match used_value.as_number() {
                    Some(n) => n,
                    None => {
                        out.push(error_line(format!(
                            "progress line at index {} invalid used (expected number)",
                            idx
                        )));
                        continue;
                    }
                };

                let limit_value: Value = match line.get("limit") {
                    Ok(v) => v,
                    Err(_) => {
                        out.push(error_line(format!(
                            "progress line at index {} missing limit",
                            idx
                        )));
                        continue;
                    }
                };
                let limit = match limit_value.as_number() {
                    Some(n) => n,
                    None => {
                        out.push(error_line(format!(
                            "progress line at index {} invalid limit (expected number)",
                            idx
                        )));
                        continue;
                    }
                };

                if !used.is_finite() || used < 0.0 {
                    out.push(error_line(format!(
                        "progress line at index {} invalid used: {}",
                        idx, used
                    )));
                    continue;
                }
                if !limit.is_finite() || limit <= 0.0 {
                    out.push(error_line(format!(
                        "progress line at index {} invalid limit: {}",
                        idx, limit
                    )));
                    continue;
                }

                let format_obj: Object = match line.get("format") {
                    Ok(obj) => obj,
                    Err(_) => {
                        out.push(error_line(format!(
                            "progress line at index {} missing format",
                            idx
                        )));
                        continue;
                    }
                };
                let kind_value: Value = match format_obj.get("kind") {
                    Ok(v) => v,
                    Err(_) => {
                        out.push(error_line(format!(
                            "progress line at index {} missing format.kind",
                            idx
                        )));
                        continue;
                    }
                };
                let kind = match kind_value.as_string() {
                    Some(s) => s.to_string().unwrap_or_default(),
                    None => {
                        out.push(error_line(format!(
                            "progress line at index {} invalid format.kind (expected string)",
                            idx
                        )));
                        continue;
                    }
                };
                let format = match kind.as_str() {
                    "percent" => {
                        if limit != 100.0 {
                            out.push(error_line(format!(
                                "progress line at index {}: percent format requires limit=100 (got {})",
                                idx, limit
                            )));
                            continue;
                        }
                        ProgressFormat::Percent
                    }
                    "dollars" => ProgressFormat::Dollars,
                    "count" => {
                        let suffix_value: Value = match format_obj.get("suffix") {
                            Ok(v) => v,
                            Err(_) => {
                                out.push(error_line(format!(
                                    "progress line at index {}: count format missing suffix",
                                    idx
                                )));
                                continue;
                            }
                        };
                        let suffix = match suffix_value.as_string() {
                            Some(s) => s.to_string().unwrap_or_default(),
                            None => {
                                out.push(error_line(format!(
                                    "progress line at index {}: count format suffix must be a string",
                                    idx
                                )));
                                continue;
                            }
                        };
                        let suffix = suffix.trim().to_string();
                        if suffix.is_empty() {
                            out.push(error_line(format!(
                                "progress line at index {}: count format suffix must be non-empty",
                                idx
                            )));
                            continue;
                        }
                        ProgressFormat::Count { suffix }
                    }
                    _ => {
                        out.push(error_line(format!(
                            "progress line at index {} invalid format.kind: {}",
                            idx, kind
                        )));
                        continue;
                    }
                };

                let resets_at = match line.get::<_, Value>("resetsAt") {
                    Ok(v) => {
                        if v.is_null() || v.is_undefined() {
                            None
                        } else if let Some(s) = v.as_string() {
                            let raw = s.to_string().unwrap_or_default();
                            let value = raw.trim().to_string();
                            if value.is_empty() {
                                None
                            } else {
                                let parsed = time::OffsetDateTime::parse(
                                    &value,
                                    &time::format_description::well_known::Rfc3339,
                                );
                                if parsed.is_ok() {
                                    Some(value)
                                } else {
                                    // ISO-like but missing timezone: assume UTC.
                                    let is_missing_tz =
                                        value.contains('T') && !value.ends_with('Z') && {
                                            let tail = value.splitn(2, 'T').nth(1).unwrap_or("");
                                            !tail.contains('+') && !tail.contains('-')
                                        };
                                    if is_missing_tz {
                                        let with_z = format!("{}Z", value);
                                        let parsed_with_z = time::OffsetDateTime::parse(
                                            &with_z,
                                            &time::format_description::well_known::Rfc3339,
                                        );
                                        if parsed_with_z.is_ok() {
                                            Some(with_z)
                                        } else {
                                            log::warn!(
                                                "invalid resetsAt at index {} (value='{}'), omitting",
                                                idx,
                                                raw
                                            );
                                            None
                                        }
                                    } else {
                                        log::warn!(
                                            "invalid resetsAt at index {} (value='{}'), omitting",
                                            idx,
                                            raw
                                        );
                                        None
                                    }
                                }
                            }
                        } else {
                            log::warn!("invalid resetsAt at index {} (non-string), omitting", idx);
                            None
                        }
                    }
                    Err(_) => None,
                };

                // Parse optional periodDurationMs
                let period_duration_ms: Option<u64> = match line.get::<_, Value>("periodDurationMs")
                {
                    Ok(val) => {
                        if val.is_null() || val.is_undefined() {
                            None
                        } else if let Some(n) = val.as_number() {
                            let ms = n as u64;
                            if ms > 0 {
                                Some(ms)
                            } else {
                                log::warn!(
                                    "periodDurationMs at index {} must be positive, omitting",
                                    idx
                                );
                                None
                            }
                        } else {
                            log::warn!(
                                "invalid periodDurationMs at index {} (non-number), omitting",
                                idx
                            );
                            None
                        }
                    }
                    Err(_) => None,
                };

                out.push(MetricLine::Progress {
                    label,
                    used,
                    limit,
                    format,
                    resets_at,
                    period_duration_ms,
                    color,
                });
            }
            "badge" => {
                let text = line.get::<_, String>("text").unwrap_or_default();
                out.push(MetricLine::Badge {
                    label,
                    text,
                    color,
                    subtitle,
                });
            }
            "barChart" => {
                let (chart, errors) = parse_bar_chart_line(&line, idx, label, color);
                for message in errors {
                    out.push(error_line(message));
                }
                if let Some(chart) = chart {
                    out.push(chart);
                }
            }
            _ => {
                out.push(error_line(format!(
                    "unknown line type at index {}: {}",
                    idx, line_type
                )));
            }
        }
    }

    Ok(out)
}

// Upper bound on barChart points parsed from a plugin. The chart is daily
// history (plugins emit ~31), so a year of points is generous headroom while
// keeping the loop and allocations bounded — parse_lines runs natively after
// the JS returns, so the probe's interrupt-based timeout can't cap it here.
const MAX_BAR_CHART_POINTS: usize = 366;

// Parses a barChart line, keeping its point/value/note validation out of
// parse_lines. Returns the built line (when at least one point is valid) plus
// any per-point error messages the caller should surface as error lines.
fn parse_bar_chart_line<'js>(
    line: &Object<'js>,
    idx: usize,
    label: String,
    color: Option<String>,
) -> (Option<MetricLine>, Vec<String>) {
    let mut errors: Vec<String> = Vec::new();

    let points_array: Array = match line.get("points") {
        Ok(points) => points,
        Err(_) => {
            errors.push(format!("barChart line at index {} missing points", idx));
            return (None, errors);
        }
    };

    // Bound the loop to a plugin-independent maximum so a huge points array
    // can't exhaust CPU/memory in this native (non-interruptible) path.
    let total_points = points_array.len();
    let scan_count = total_points.min(MAX_BAR_CHART_POINTS);
    if total_points > MAX_BAR_CHART_POINTS {
        log::warn!(
            "barChart line at index {} has {} points; capping at {}",
            idx,
            total_points,
            MAX_BAR_CHART_POINTS
        );
    }

    let mut points = Vec::new();
    for point_idx in 0..scan_count {
        let point: Object = match points_array.get(point_idx) {
            Ok(point) => point,
            Err(_) => {
                errors.push(format!(
                    "barChart line at index {} has invalid point at index {}",
                    idx, point_idx
                ));
                continue;
            }
        };
        let point_label = point.get::<_, String>("label").unwrap_or_default();
        let point_label = point_label.trim().to_string();
        if point_label.is_empty() {
            errors.push(format!(
                "barChart line at index {} has empty point label at index {}",
                idx, point_idx
            ));
            continue;
        }

        let value: Value = match point.get("value") {
            Ok(v) => v,
            Err(_) => {
                errors.push(format!(
                    "barChart line at index {} point {} missing value",
                    idx, point_idx
                ));
                continue;
            }
        };
        let value = match value.as_number() {
            Some(n) if n.is_finite() && n >= 0.0 => n,
            _ => {
                errors.push(format!(
                    "barChart line at index {} point {} invalid value",
                    idx, point_idx
                ));
                continue;
            }
        };

        let value_label = match point.get::<_, Value>("valueLabel") {
            Ok(v) => {
                if v.is_null() || v.is_undefined() {
                    None
                } else if let Some(s) = v.as_string() {
                    let value = s.to_string().unwrap_or_default();
                    let trimmed = value.trim().to_string();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed)
                    }
                } else {
                    log::warn!(
                        "invalid barChart valueLabel at line {} point {}, omitting",
                        idx,
                        point_idx
                    );
                    None
                }
            }
            Err(_) => None,
        };

        points.push(BarChartPoint {
            label: point_label,
            value,
            value_label,
        });
    }

    if points.is_empty() {
        errors.push(format!(
            "barChart line at index {} has no valid points",
            idx
        ));
        return (None, errors);
    }

    let note = match line.get::<_, Value>("note") {
        Ok(v) => {
            if v.is_null() || v.is_undefined() {
                None
            } else if let Some(s) = v.as_string() {
                let value = s.to_string().unwrap_or_default();
                let trimmed = value.trim().to_string();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                }
            } else {
                log::warn!("invalid note at index {} (non-string), omitting", idx);
                None
            }
        }
        Err(_) => None,
    };

    (
        Some(MetricLine::BarChart {
            label,
            points,
            note,
            color,
        }),
        errors,
    )
}

fn error_output_for(
    plugin: &LoadedPlugin,
    message: String,
    account: Option<&ProbeAccount>,
) -> PluginOutput {
    PluginOutput {
        provider_id: plugin.manifest.id.clone(),
        display_name: plugin.manifest.name.clone(),
        plan: None,
        lines: vec![error_line(message)],
        icon_url: plugin.icon_data_url.clone(),
        account_id: account.map(|account| account.id.clone()),
        account_label: account.map(|account| account.display_label.clone()),
        account_identity: None,
    }
}

fn extract_error_string(ctx: &Ctx<'_>) -> String {
    let exc = ctx.catch();
    if exc.is_null() || exc.is_undefined() {
        return "The plugin failed, try again or contact plugin author.".to_string();
    }
    if let Some(str_val) = exc.as_string() {
        let message: String = str_val.to_string().unwrap_or_default();
        let trimmed = message.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "The plugin failed, try again or contact plugin author.".to_string()
}

fn probe_timeout_message(timeout: Duration) -> String {
    if timeout.subsec_millis() == 0 {
        return format!("probe timed out after {}s", timeout.as_secs());
    }
    if timeout.as_secs() == 0 {
        return format!("probe timed out after {}ms", timeout.as_millis());
    }
    format!("probe timed out after {:.3}s", timeout.as_secs_f64())
}

fn error_line(message: String) -> MetricLine {
    MetricLine::Badge {
        label: "Error".to_string(),
        text: message,
        color: Some("#ef4444".to_string()),
        subtitle: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn monetary_text_survives_the_plugin_boundary_and_json_cache() {
        let rt = Runtime::new().unwrap();
        let context = Context::full(&rt).unwrap();
        context.with(|ctx| {
            let result: Object = ctx.eval(
                r#"({ lines: [{ type: 'text', label: 'Available balance', value: '$20.77', amountUsd: 20.77 }] })"#,
            ).unwrap();
            let lines = parse_lines(&result).unwrap();
            let json = serde_json::to_value(&lines).unwrap();
            assert_eq!(json[0]["amountUsd"], 20.77);
            let cached: Vec<MetricLine> = serde_json::from_value(json).unwrap();
            assert!(matches!(cached[0], MetricLine::Text { amount_usd: Some(n), .. } if n == 20.77));
        });
    }

    #[test]
    fn old_text_and_invalid_amounts_do_not_become_zero_balances() {
        let rt = Runtime::new().unwrap();
        let context = Context::full(&rt).unwrap();
        context.with(|ctx| {
            for amount in ["undefined", "null", "'20'", "NaN", "Infinity"] {
                let result: Object = ctx.eval(format!(
                    "({{ lines: [{{ type: 'text', label: 'Plan', value: 'Pro', amountUsd: {} }}] }})", amount,
                )).unwrap();
                let json = serde_json::to_value(parse_lines(&result).unwrap()).unwrap();
                assert!(json[0].get("amountUsd").is_none(), "{}", amount);
            }
            let cached: MetricLine = serde_json::from_str(
                r#"{"type":"text","label":"Account balance","value":"$20.00"}"#,
            ).unwrap();
            assert!(matches!(cached, MetricLine::Text { amount_usd: None, .. }));
        });
    }

    use crate::plugin_engine::manifest::{LoadedPlugin, PluginManifest};
    use serde_json::Value as JsonValue;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_plugin(entry_script: &str) -> LoadedPlugin {
        LoadedPlugin {
            manifest: PluginManifest {
                schema_version: 1,
                id: "test".to_string(),
                name: "Test".to_string(),
                version: "0.0.0".to_string(),
                entry: "plugin.js".to_string(),
                icon: "icon.svg".to_string(),
                brand_color: None,
                lines: vec![],
                links: vec![],
                accounts: false,
            },
            plugin_dir: PathBuf::from("."),
            entry_script: entry_script.to_string(),
            icon_data_url: "data:image/svg+xml;base64,".to_string(),
        }
    }

    fn temp_app_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("quackquota-test-{}-{}", label, nanos))
    }

    fn error_text(output: PluginOutput) -> String {
        match output.lines.first() {
            Some(MetricLine::Badge { text, .. }) => text.clone(),
            other => panic!("expected error badge, got {:?}", other),
        }
    }

    #[test]
    fn run_probe_returns_thrown_string_from_sync_error() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() {
                    throw "boom";
                }
            };
            "#,
        );
        let output = run_probe(&plugin, &temp_app_dir("sync"), "0.0.0");
        assert_eq!(error_text(output), "boom");
    }

    #[test]
    fn run_probe_returns_thrown_string_from_async_error() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe: async function () {
                    throw "boom";
                }
            };
            "#,
        );
        let output = run_probe(&plugin, &temp_app_dir("async"), "0.0.0");
        assert_eq!(error_text(output), "boom");
    }

    #[test]
    fn run_probe_times_out_cpu_bound_script() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() {
                    while (true) {}
                }
            };
            "#,
        );

        let output = run_probe_with_timeout(
            &plugin,
            &temp_app_dir("timeout"),
            "0.0.0",
            Duration::from_millis(5),
        );

        assert_eq!(error_text(output), "probe timed out after 5ms");
    }

    #[test]
    fn progress_resets_at_serializes_as_resets_at_camelcase() {
        let line = MetricLine::Progress {
            label: "Session".to_string(),
            used: 1.0,
            limit: 100.0,
            format: ProgressFormat::Percent,
            resets_at: Some("2099-01-01T00:00:00.000Z".to_string()),
            period_duration_ms: None,
            color: None,
        };

        let json: JsonValue = serde_json::to_value(&line).expect("serialize");
        let obj = json.as_object().expect("object");
        assert!(obj.get("resetsAt").is_some(), "expected resetsAt key");
        assert!(
            obj.get("resets_at").is_none(),
            "did not expect resets_at key"
        );
    }

    #[test]
    fn bar_chart_line_round_trips_from_builder() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    return {
                        lines: [
                            ctx.line.barChart({
                                label: "Usage Trend",
                                points: [{ label: "Today", value: 42, valueLabel: "42 tokens" }],
                                note: "Estimated from local logs"
                            })
                        ]
                    };
                }
            };
            "#,
        );

        let output = run_probe(&plugin, &temp_app_dir("bar-chart"), "0.0.0");
        let json: JsonValue = serde_json::to_value(&output.lines[0]).expect("serialize");
        assert_eq!(json["type"], "barChart");
        assert_eq!(json["label"], "Usage Trend");
        assert_eq!(json["points"][0]["valueLabel"], "42 tokens");
        assert_eq!(json["note"], "Estimated from local logs");
    }

    #[test]
    fn bar_chart_caps_excessive_points() {
        // A plugin-controlled points array must not parse unbounded: this path
        // is native and runs after the JS deadline interrupt can fire.
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    var points = [];
                    for (var i = 0; i < 5000; i++) {
                        points.push({ label: "d" + i, value: i });
                    }
                    return { lines: [ctx.line.barChart({ label: "Big", points: points })] };
                }
            };
            "#,
        );

        let output = run_probe(&plugin, &temp_app_dir("bar-chart-cap"), "0.0.0");
        let json: JsonValue = serde_json::to_value(&output.lines[0]).expect("serialize");
        assert_eq!(json["type"], "barChart");
        assert_eq!(
            json["points"].as_array().expect("points array").len(),
            MAX_BAR_CHART_POINTS
        );
    }

    fn test_probe_account(
        id: &str,
        kind: crate::accounts::AccountKind,
        label: &str,
    ) -> crate::accounts::ProbeAccount {
        crate::accounts::ProbeAccount {
            id: id.to_string(),
            provider_id: "test".to_string(),
            kind,
            display_label: label.to_string(),
            config_dir: Some("~/.test-work".to_string()),
            credentials_text: Some("vault-secret".to_string()),
            fixture: None,
            identity: None,
            matches_default: false,
        }
    }

    #[test]
    fn probe_lock_key_shares_default_lock_with_vault_and_separates_folder() {
        let default_account = test_probe_account(
            "test",
            crate::accounts::AccountKind::Default,
            "Current login",
        );
        let vault = test_probe_account(
            "test:abcd1234",
            crate::accounts::AccountKind::Vault,
            "Vault",
        );
        let folder = test_probe_account(
            "test:folder1234",
            crate::accounts::AccountKind::Folder,
            "Folder",
        );
        let fixture = test_probe_account(
            "test:fixture1234",
            crate::accounts::AccountKind::Fixture,
            "Fixture",
        );

        let default_key = probe_lock_key("test", None);
        assert_eq!(default_key, "default:test");
        assert_eq!(probe_lock_key("test", Some(&default_account)), default_key);
        assert_eq!(probe_lock_key("test", Some(&vault)), default_key);
        let folder_key = probe_lock_key("test", Some(&folder));
        assert_ne!(folder_key, default_key);
        assert_eq!(
            folder_key,
            crate::accounts::normalize_config_dir("~/.test-work").expect("normalized folder")
        );
        assert_eq!(probe_lock_key("test", Some(&fixture)), "test:fixture1234");
    }

    #[test]
    fn default_probe_leaves_ctx_account_undefined() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    return {
                        lines: [
                            { type: "text", label: "Account", value: typeof ctx.account }
                        ]
                    };
                }
            };
            "#,
        );
        let output = run_probe(&plugin, &temp_app_dir("no-account"), "0.0.0");
        let json: JsonValue = serde_json::to_value(&output).expect("serialize");
        assert_eq!(json["lines"][0]["value"], "undefined");
        assert!(json.get("accountId").is_none());
        assert!(json.get("accountLabel").is_none());
        assert!(json.get("accountIdentity").is_none());
    }

    #[test]
    fn extra_account_probe_injects_ctx_account_and_sets_output_fields() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    var a = ctx.account || {};
                    return {
                        lines: [
                            {
                                type: "text",
                                label: "Account",
                                value: JSON.stringify({
                                    id: a.id,
                                    providerId: a.providerId,
                                    kind: a.kind,
                                    configDir: a.configDir,
                                    credentialsText: a.credentialsText,
                                    label: a.label
                                })
                            }
                        ]
                    };
                }
            };
            "#,
        );
        let account =
            test_probe_account("test:abcd1234", crate::accounts::AccountKind::Vault, "Work");
        let output = run_probe_for_account(&plugin, &temp_app_dir("account"), "0.0.0", &account);
        assert_eq!(output.account_id.as_deref(), Some("test:abcd1234"));
        assert_eq!(output.account_label.as_deref(), Some("Work"));
        let json: JsonValue = serde_json::to_value(&output).expect("serialize");
        let injected: JsonValue =
            serde_json::from_str(json["lines"][0]["value"].as_str().expect("value string"))
                .expect("account json");
        assert_eq!(injected["id"], "test:abcd1234");
        assert_eq!(injected["providerId"], "test");
        assert_eq!(injected["kind"], "vault");
        assert_eq!(injected["configDir"], "~/.test-work");
        assert_eq!(injected["credentialsText"], "vault-secret");
        assert_eq!(injected["label"], "Work");
    }

    #[test]
    fn folder_account_probe_omits_credentials_text() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    var a = ctx.account || {};
                    return {
                        lines: [
                            {
                                type: "text",
                                label: "Account",
                                value: JSON.stringify({
                                    kind: a.kind,
                                    hasCredentials: Object.prototype.hasOwnProperty.call(a, "credentialsText")
                                })
                            }
                        ]
                    };
                }
            };
            "#,
        );
        let mut account = test_probe_account(
            "test:abcd1234",
            crate::accounts::AccountKind::Folder,
            "Folder",
        );
        account.credentials_text = None;
        let output = run_probe_for_account(&plugin, &temp_app_dir("folder"), "0.0.0", &account);
        let json: JsonValue = serde_json::to_value(&output).expect("serialize");
        let injected: JsonValue =
            serde_json::from_str(json["lines"][0]["value"].as_str().expect("value string"))
                .expect("account json");
        assert_eq!(injected["kind"], "folder");
        assert_eq!(injected["hasCredentials"], false);
    }

    #[test]
    fn probe_account_identity_is_parsed_and_invalid_values_are_ignored() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    var mode = ctx.host && ctx.host.fs;
                    return {
                        account: {
                            key: "  personal:1  ",
                            email: " me@example.com ",
                            organization: ""
                        },
                        lines: [{ type: "text", label: "Plan", value: "Max" }]
                    };
                }
            };
            "#,
        );
        let output = run_probe(&plugin, &temp_app_dir("identity"), "0.0.0");
        assert_eq!(
            output.account_identity,
            Some(crate::accounts::AccountIdentity {
                key: "personal:1".to_string(),
                email: Some("me@example.com".to_string()),
                organization: None,
            })
        );

        for account_expr in [
            "({ key: '' })",
            "({ key: '   ' })",
            "({ key: 42 })",
            "'not-an-object'",
            "null",
            "undefined",
        ] {
            let plugin = test_plugin(&format!(
                r#"
                globalThis.__openusage_plugin = {{
                    probe() {{
                        return {{
                            account: {},
                            lines: [{{ type: "text", label: "Plan", value: "Max" }}]
                        }};
                    }}
                }};
                "#,
                account_expr
            ));
            let output = run_probe(&plugin, &temp_app_dir("bad-identity"), "0.0.0");
            assert_eq!(output.account_identity, None, "expr: {}", account_expr);
        }
    }

    #[test]
    fn account_context_error_output_keeps_account_fields() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() { throw "kaboom"; }
            };
            "#,
        );
        let account = test_probe_account(
            "test:abcd1234",
            crate::accounts::AccountKind::Folder,
            "Folder",
        );
        let output =
            run_probe_for_account(&plugin, &temp_app_dir("account-error"), "0.0.0", &account);
        assert_eq!(output.account_id.as_deref(), Some("test:abcd1234"));
        assert_eq!(output.account_label.as_deref(), Some("Folder"));
        assert_eq!(error_text(output), "kaboom");
    }

    #[test]
    fn discover_accounts_hook_parses_and_trims_entries() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                discoverAccounts(ctx) {
                    return [
                        { configDir: "  /home/me/.claude  ", label: " Personal " },
                        { configDir: "/work/.claude" },
                        { configDir: "   " },
                        { label: "missing dir" },
                        "not an object",
                        { configDir: "/work/.claude", label: "dup" }
                    ];
                }
            };
            "#,
        );
        let dir = temp_app_dir("discover-hook");
        let discovered = run_discover_accounts(&plugin, &dir, "0.0.0").expect("discover");
        assert_eq!(discovered.len(), 3);
        assert_eq!(discovered[0].config_dir, "/home/me/.claude");
        assert_eq!(discovered[0].label.as_deref(), Some("Personal"));
        assert_eq!(discovered[1].config_dir, "/work/.claude");
        assert_eq!(discovered[1].label, None);
        assert_eq!(discovered[2].config_dir, "/work/.claude");
        assert_eq!(discovered[2].label.as_deref(), Some("dup"));
    }

    #[test]
    fn discover_and_capture_hooks_report_missing_hook_and_thrown_strings() {
        let missing = test_plugin(
            r#"globalThis.__openusage_plugin = { probe() { return { lines: [] }; } };"#,
        );
        let dir = temp_app_dir("hook-missing");
        let err = run_discover_accounts(&missing, &dir, "0.0.0").unwrap_err();
        assert_eq!(err, "missing discoverAccounts()");
        let err = run_capture_account(&missing, &dir, "0.0.0").unwrap_err();
        assert_eq!(err, "missing captureAccount()");

        let throwing = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                captureAccount() { throw "Not logged in. Run `claude` to authenticate."; },
                discoverAccounts() { throw "scan failed"; }
            };
            "#,
        );
        assert_eq!(
            run_capture_account(&throwing, &dir, "0.0.0").unwrap_err(),
            "Not logged in. Run `claude` to authenticate."
        );
        assert_eq!(
            run_discover_accounts(&throwing, &dir, "0.0.0").unwrap_err(),
            "scan failed"
        );
    }

    #[test]
    fn capture_account_hook_returns_credentials_identity_and_label() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                captureAccount(ctx) {
                    return {
                        credentials: "{ \"token\": \"abc\" }",
                        account: { key: "k1", email: "user@example.com", organization: "Org" },
                        label: "  Work login  "
                    };
                }
            };
            "#,
        );
        let captured =
            run_capture_account(&plugin, &temp_app_dir("capture-hook"), "0.0.0").expect("capture");
        assert_eq!(captured.credentials, "{ \"token\": \"abc\" }");
        assert_eq!(
            captured.account,
            Some(crate::accounts::AccountIdentity {
                key: "k1".to_string(),
                email: Some("user@example.com".to_string()),
                organization: Some("Org".to_string()),
            })
        );
        assert_eq!(captured.label.as_deref(), Some("Work login"));
    }

    #[test]
    fn async_hooks_are_rejected_as_non_synchronous() {
        let plugin = test_plugin(
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                discoverAccounts: async function () { return []; }
            };
            "#,
        );
        let dir = temp_app_dir("hook-async");
        let err = run_discover_accounts(&plugin, &dir, "0.0.0").unwrap_err();
        assert!(err.contains("synchronous"), "unexpected error: {err}");
    }
}
