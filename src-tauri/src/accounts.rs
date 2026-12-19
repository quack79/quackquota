use crate::plugin_engine::manifest::LoadedPlugin;
use crate::plugin_engine::runtime::{self, MetricLine, PluginOutput, ProgressFormat};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use uuid::Uuid;

const ACCOUNTS_FILE_NAME: &str = "accounts.json";
const ACCOUNTS_KEYRING_SERVICE: &str = "com.quack79.quackquota.accounts";
const MAX_CREDENTIALS_BYTES: usize = 64 * 1024;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountIdentity {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccountKind {
    Default,
    Folder,
    Vault,
    Fixture,
}


#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAccount {
    pub id: String,
    pub provider_id: String,
    pub kind: AccountKind,
    pub display_label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<AccountIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixture: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    pub id: String,
    pub provider_id: String,
    pub kind: AccountKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<AccountIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixture: Option<String>,
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountsFile {
    pub version: u32,
    #[serde(default)]
    pub accounts: Vec<StoredAccount>,
    #[serde(default)]
    pub default_identities: HashMap<String, AccountIdentity>,
}

impl Default for AccountsFile {
    fn default() -> Self {
        Self {
            version: 1,
            accounts: Vec::new(),
            default_identities: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredAccount {
    pub config_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<AccountIdentity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddAccountInput {
    pub provider_id: String,
    pub kind: String,
    #[serde(default)]
    pub config_dir: Option<String>,
    #[serde(default)]
    pub credentials: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub fixture: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CapturedAccount {
    pub credentials: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Host-side probe job description for a single account. `id` is the cache /
/// probe key (the provider id for default accounts, the account id otherwise).
#[derive(Debug, Clone)]
pub struct ProbeAccount {
    pub id: String,
    pub provider_id: String,
    pub kind: AccountKind,
    pub display_label: String,
    pub config_dir: Option<String>,
    pub credentials_text: Option<String>,
    pub fixture: Option<String>,
}

impl ProbeAccount {
    pub fn from_provider_account(account: &ProviderAccount) -> Self {
        Self {
            id: account.id.clone(),
            provider_id: account.provider_id.clone(),
            kind: account.kind,
            display_label: account.display_label.clone(),
            config_dir: account.config_dir.clone(),
            credentials_text: None,
            fixture: account.fixture.clone(),
        }
    }
}

// ---------------------------------------------------------------------------
// Secret store
// ---------------------------------------------------------------------------

pub trait SecretStore: Send + Sync {
    fn set(&self, account_id: &str, secret: &str) -> Result<(), String>;
    fn get(&self, account_id: &str) -> Result<Option<String>, String>;
    fn delete(&self, account_id: &str) -> Result<(), String>;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct KeyringSecretStore;

impl KeyringSecretStore {
    fn entry(&self, account_id: &str) -> Result<keyring::Entry, String> {
        // Never silently fall back to keyring's in-memory mock on unsupported OSes.
        if !cfg!(any(target_os = "windows", target_os = "macos")) && !cfg!(test) {
            return Err("Account credentials are supported on Windows and macOS.".into());
        }
        keyring::Entry::new(ACCOUNTS_KEYRING_SERVICE, account_id)
            .map_err(|_| "Could not access the system credential store.".into())
    }
}

impl SecretStore for KeyringSecretStore {
    fn set(&self, account_id: &str, secret: &str) -> Result<(), String> {
        self.entry(account_id)?
            .set_password(secret)
            .map_err(|_| "Could not save account credentials in the system credential store.".into())
    }

    fn get(&self, account_id: &str) -> Result<Option<String>, String> {
        match self.entry(account_id)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("Could not read account credentials from the system credential store.".into()),
        }
    }

    fn delete(&self, account_id: &str) -> Result<(), String> {
        match self.entry(account_id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove account credentials from the system credential store.".into()),
        }
    }
}

#[cfg(test)]
pub struct MemorySecretStore {
    values: Mutex<HashMap<String, String>>,
}

#[cfg(test)]
impl MemorySecretStore {
    pub fn new() -> Self {
        Self {
            values: Mutex::new(HashMap::new()),
        }
    }

    pub fn contains(&self, account_id: &str) -> bool {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .contains_key(account_id)
    }
}

#[cfg(test)]
impl Default for MemorySecretStore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
impl SecretStore for MemorySecretStore {
    fn set(&self, account_id: &str, secret: &str) -> Result<(), String> {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(account_id.to_string(), secret.to_string());
        Ok(())
    }

    fn get(&self, account_id: &str) -> Result<Option<String>, String> {
        Ok(self
            .values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(account_id)
            .cloned())
    }

    fn delete(&self, account_id: &str) -> Result<(), String> {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(account_id);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// File IO
// ---------------------------------------------------------------------------

static ACCOUNTS_IO_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn io_lock() -> &'static Mutex<()> {
    &ACCOUNTS_IO_LOCK
}

pub fn accounts_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(ACCOUNTS_FILE_NAME)
}

pub fn load_accounts_file(app_data_dir: &Path) -> AccountsFile {
    let path = accounts_file_path(app_data_dir);
    let data = match std::fs::read_to_string(&path) {
        Ok(data) => data,
        Err(_) => return AccountsFile::default(),
    };
    match serde_json::from_str::<AccountsFile>(&data) {
        Ok(file) if file.version == 1 => file,
        Ok(file) => {
            log::warn!(
                "accounts.json has unsupported version {}, starting with defaults",
                file.version
            );
            AccountsFile::default()
        }
        Err(error) => {
            log::warn!("failed to parse accounts.json: {}, starting with defaults", error);
            AccountsFile::default()
        }
    }
}

fn save_accounts_file(app_data_dir: &Path, file: &AccountsFile) -> Result<(), String> {
    std::fs::create_dir_all(app_data_dir)
        .map_err(|e| format!("failed to create app data dir: {}", e))?;
    let path = accounts_file_path(app_data_dir);
    let tmp_path = app_data_dir.join(".accounts.json.tmp");
    let json = serde_json::to_string_pretty(file)
        .map_err(|e| format!("failed to serialize accounts: {}", e))?;
    std::fs::write(&tmp_path, &json)
        .map_err(|e| format!("failed to write temp accounts file: {}", e))?;
    std::fs::rename(&tmp_path, &path)
        .map_err(|e| format!("failed to rename accounts file: {}", e))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Label + identity helpers
// ---------------------------------------------------------------------------

fn non_empty_trimmed(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn identity_display(identity: Option<&AccountIdentity>) -> Option<&str> {
    let identity = identity?;
    non_empty_trimmed(identity.email.as_deref())
        .or_else(|| non_empty_trimmed(identity.organization.as_deref()))
}

fn default_display_label(identity: Option<&AccountIdentity>) -> String {
    identity_display(identity)
        .unwrap_or("Current login")
        .to_string()
}

fn folder_display_basename(config_dir: &str) -> Option<&str> {
    let trimmed = config_dir
        .trim()
        .trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    let last = trimmed.rsplit(['/', '\\']).next()?.trim();
    let stripped = last.trim_start_matches('.');
    if stripped.is_empty() {
        None
    } else {
        Some(stripped)
    }
}

fn resolve_stored_display_label(record: &StoredAccount, index: usize) -> String {
    if let Some(label) = non_empty_trimmed(record.label.as_deref()) {
        return label.to_string();
    }
    if let Some(identity_label) = identity_display(record.identity.as_ref()) {
        return identity_label.to_string();
    }
    match record.kind {
        AccountKind::Folder => {
            if let Some(config_dir) = record.config_dir.as_deref()
                && let Some(basename) = folder_display_basename(config_dir)
            {
                return basename.to_string();
            }
        }
        AccountKind::Fixture => {
            let fixture = record.fixture.as_deref().unwrap_or("");
            return if fixture.ends_with("-2") {
                "Test account 2".to_string()
            } else {
                "Test account".to_string()
            };
        }
        _ => {}
    }
    format!("Account {}", index)
}

fn stored_to_provider_account(record: &StoredAccount, index: usize) -> ProviderAccount {
    ProviderAccount {
        id: record.id.clone(),
        provider_id: record.provider_id.clone(),
        kind: record.kind,
        display_label: resolve_stored_display_label(record, index),
        config_dir: record.config_dir.clone(),
        label: non_empty_trimmed(record.label.as_deref()).map(str::to_string),
        enabled: record.enabled,
        identity: record.identity.clone(),
        fixture: record.fixture.clone(),
    }
}

fn default_provider_account(
    plugin: &LoadedPlugin,
    default_identity: Option<AccountIdentity>,
) -> ProviderAccount {
    let display_label = default_display_label(default_identity.as_ref());
    ProviderAccount {
        id: plugin.manifest.id.clone(),
        provider_id: plugin.manifest.id.clone(),
        kind: AccountKind::Default,
        display_label,
        config_dir: None,
        label: None,
        enabled: true,
        identity: default_identity,
        fixture: None,
    }
}

fn provider_extra_index(accounts: &[StoredAccount], target_index: usize) -> usize {
    let provider_id = &accounts[target_index].provider_id;
    accounts[..=target_index]
        .iter()
        .filter(|record| &record.provider_id == provider_id)
        .count()
}

fn normalize_identity(identity: Option<AccountIdentity>) -> Option<AccountIdentity> {
    identity.and_then(|identity| {
        let key = identity.key.trim().to_string();
        if key.is_empty() {
            return None;
        }
        Some(AccountIdentity {
            key,
            email: non_empty_trimmed(identity.email.as_deref()).map(str::to_string),
            organization: non_empty_trimmed(identity.organization.as_deref()).map(str::to_string),
        })
    })
}

fn parse_extra_kind(kind: &str) -> Result<AccountKind, String> {
    match kind.trim() {
        "folder" => Ok(AccountKind::Folder),
        "vault" => Ok(AccountKind::Vault),
        "fixture" => Ok(AccountKind::Fixture),
        _ => Err("Invalid account kind.".to_string()),
    }
}

fn validate_credentials(credentials: &str) -> Result<(), String> {
    if credentials.trim().is_empty() {
        return Err("Credentials are required.".to_string());
    }
    if credentials.len() > MAX_CREDENTIALS_BYTES {
        return Err("Credentials are too large (maximum 64 KB).".to_string());
    }
    Ok(())
}

fn new_account_id(provider_id: &str) -> String {
    let uuid = Uuid::new_v4().simple().to_string();
    format!("{}:{}", provider_id, &uuid[..8])
}

fn require_accounts_support(plugin: &LoadedPlugin) -> Result<(), String> {
    if plugin.manifest.accounts {
        Ok(())
    } else {
        Err("This provider does not support multiple accounts.".to_string())
    }
}

// ---------------------------------------------------------------------------
// Public account operations
// ---------------------------------------------------------------------------

pub fn list_accounts(plugins: &[LoadedPlugin], app_data_dir: &Path) -> Vec<ProviderAccount> {
    let file = load_accounts_file(app_data_dir);
    let mut accounts: Vec<ProviderAccount> = plugins
        .iter()
        .map(|plugin| {
            default_provider_account(
                plugin,
                file.default_identities
                    .get(&plugin.manifest.id)
                    .cloned(),
            )
        })
        .collect();

    let mut provider_counts: HashMap<String, usize> = HashMap::new();
    for record in &file.accounts {
        let count = provider_counts
            .entry(record.provider_id.clone())
            .or_insert(0);
        *count += 1;
        accounts.push(stored_to_provider_account(record, *count));
    }
    accounts
}

pub fn add_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    store: &dyn SecretStore,
    input: AddAccountInput,
) -> Result<ProviderAccount, String> {
    require_accounts_support(plugin)?;
    if input.provider_id != plugin.manifest.id {
        return Err("Account provider does not match the plugin.".to_string());
    }
    let kind = parse_extra_kind(&input.kind)?;
    let label = non_empty_trimmed(input.label.as_deref()).map(str::to_string);

    if kind == AccountKind::Vault {
        let credentials = input
            .credentials
            .ok_or_else(|| "Credentials are required.".to_string())?;
        return add_vault_record(plugin, app_data_dir, store, credentials, None, label);
    }

    let config_dir = if kind == AccountKind::Folder {
        Some(
            non_empty_trimmed(input.config_dir.as_deref())
                .ok_or_else(|| "A folder path is required.".to_string())?
                .to_string(),
        )
    } else {
        None
    };

    let fixture = if kind == AccountKind::Fixture {
        Some(
            non_empty_trimmed(input.fixture.as_deref())
                .unwrap_or(plugin.manifest.id.as_str())
                .to_string(),
        )
    } else {
        None
    };

    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    if kind == AccountKind::Folder {
        let duplicate = file.accounts.iter().any(|record| {
            record.provider_id == plugin.manifest.id
                && record.kind == AccountKind::Folder
                && record
                    .config_dir
                    .as_deref()
                    .map(str::trim)
                    == config_dir.as_deref()
        });
        if duplicate {
            return Err("That folder is already added.".to_string());
        }
    }

    let id = new_account_id(&plugin.manifest.id);
    file.accounts.push(StoredAccount {
        id,
        provider_id: plugin.manifest.id.clone(),
        kind,
        config_dir,
        label,
        enabled: true,
        identity: None,
        fixture,
    });
    let last = file.accounts.len() - 1;
    save_accounts_file(app_data_dir, &file)?;
    let index = provider_extra_index(&file.accounts, last);
    Ok(stored_to_provider_account(&file.accounts[last], index))
}

fn add_vault_record(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    store: &dyn SecretStore,
    credentials: String,
    identity: Option<AccountIdentity>,
    label: Option<String>,
) -> Result<ProviderAccount, String> {
    validate_credentials(&credentials)?;
    let label = non_empty_trimmed(label.as_deref()).map(str::to_string);
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    let id = new_account_id(&plugin.manifest.id);
    store.set(&id, &credentials)?;
    file.accounts.push(StoredAccount {
        id: id.clone(),
        provider_id: plugin.manifest.id.clone(),
        kind: AccountKind::Vault,
        config_dir: None,
        label,
        enabled: true,
        identity: normalize_identity(identity),
        fixture: None,
    });
    let last = file.accounts.len() - 1;
    if let Err(error) = save_accounts_file(app_data_dir, &file) {
        let _ = store.delete(&id);
        return Err(error);
    }
    let index = provider_extra_index(&file.accounts, last);
    Ok(stored_to_provider_account(&file.accounts[last], index))
}

pub fn update_account(
    app_data_dir: &Path,
    id: &str,
    label: Option<String>,
    enabled: Option<bool>,
) -> Result<ProviderAccount, String> {
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    let Some(position) = file.accounts.iter().position(|record| record.id == id) else {
        return Err(if id.contains(':') {
            "Account not found.".to_string()
        } else {
            "The default account cannot be updated.".to_string()
        });
    };

    if let Some(label) = label {
        file.accounts[position].label = non_empty_trimmed(Some(&label)).map(str::to_string);
    }
    if let Some(enabled) = enabled {
        file.accounts[position].enabled = enabled;
    }
    save_accounts_file(app_data_dir, &file)?;
    let index = provider_extra_index(&file.accounts, position);
    Ok(stored_to_provider_account(&file.accounts[position], index))
}

pub fn remove_account(
    app_data_dir: &Path,
    id: &str,
    store: &dyn SecretStore,
) -> Result<(), String> {
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    let Some(position) = file.accounts.iter().position(|record| record.id == id) else {
        return Err(if id.contains(':') {
            "Account not found.".to_string()
        } else {
            "The default account cannot be removed.".to_string()
        });
    };
    let removed = file.accounts.remove(position);
    save_accounts_file(app_data_dir, &file)?;
    if removed.kind == AccountKind::Vault
        && let Err(error) = store.delete(&removed.id)
    {
        log::warn!(
            "failed to delete vault secret for account {}: {}",
            removed.id,
            error
        );
    }
    Ok(())
}

pub fn discover_accounts(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
) -> Vec<DiscoveredAccount> {
    if !plugin.manifest.accounts {
        log::debug!(
            "[plugin:{}] discover_accounts skipped: manifest does not enable accounts",
            plugin.manifest.id
        );
        return Vec::new();
    }
    let candidates =
        match runtime::run_discover_accounts(plugin, app_data_dir, app_version) {
            Ok(candidates) => candidates,
            Err(error) => {
                log::warn!(
                    "[plugin:{}] discover_accounts failed: {}",
                    plugin.manifest.id,
                    error
                );
                return Vec::new();
            }
        };

    let file = load_accounts_file(app_data_dir);
    let stored_dirs: HashSet<String> = file
        .accounts
        .iter()
        .filter(|record| {
            record.provider_id == plugin.manifest.id && record.kind == AccountKind::Folder
        })
        .filter_map(|record| record.config_dir.as_deref().map(|dir| dir.trim().to_string()))
        .filter(|dir| !dir.is_empty())
        .collect();

    let mut seen: HashSet<String> = HashSet::new();
    let mut discovered = Vec::new();
    for candidate in candidates {
        let config_dir = candidate.config_dir.trim().to_string();
        if config_dir.is_empty() {
            continue;
        }
        if stored_dirs.contains(&config_dir) || !seen.insert(config_dir.clone()) {
            continue;
        }
        discovered.push(DiscoveredAccount {
            config_dir,
            label: non_empty_trimmed(candidate.label.as_deref()).map(str::to_string),
            identity: candidate.identity,
        });
    }
    discovered
}

pub fn capture_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    label: Option<String>,
    store: &dyn SecretStore,
) -> Result<ProviderAccount, String> {
    require_accounts_support(plugin)?;
    let captured =
        runtime::run_capture_account(plugin, app_data_dir, app_version)?;
    let label = non_empty_trimmed(label.as_deref())
        .map(str::to_string)
        .or_else(|| non_empty_trimmed(captured.label.as_deref()).map(str::to_string));
    add_vault_record(
        plugin,
        app_data_dir,
        store,
        captured.credentials,
        captured.account,
        label,
    )
}

// ---------------------------------------------------------------------------
// Host API helpers for ctx.host.accounts
// ---------------------------------------------------------------------------

fn validate_vault_account_for_provider(
    file: &AccountsFile,
    provider_id: &str,
    account_id: &str,
) -> Result<(), String> {
    let Some(record) = file.accounts.iter().find(|record| record.id == account_id) else {
        return Err("Unknown account.".to_string());
    };
    if record.provider_id != provider_id {
        return Err("Account does not belong to this provider.".to_string());
    }
    if record.kind != AccountKind::Vault {
        return Err("Account is not a vault account.".to_string());
    }
    Ok(())
}

pub fn read_vault_secret(
    provider_id: &str,
    account_id: &str,
    app_data_dir: &Path,
    store: &dyn SecretStore,
) -> Result<Option<String>, String> {
    let file = load_accounts_file(app_data_dir);
    validate_vault_account_for_provider(&file, provider_id, account_id)?;
    store.get(account_id)
}

pub fn write_vault_secret(
    provider_id: &str,
    account_id: &str,
    text: &str,
    app_data_dir: &Path,
    store: &dyn SecretStore,
) -> Result<(), String> {
    if text.len() > MAX_CREDENTIALS_BYTES {
        return Err("Credentials are too large (maximum 64 KB).".to_string());
    }
    let file = load_accounts_file(app_data_dir);
    validate_vault_account_for_provider(&file, provider_id, account_id)?;
    store.set(account_id, text)
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

pub fn probe_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    account: &ProbeAccount,
) -> PluginOutput {
    probe_account_with_store(
        plugin,
        app_data_dir,
        app_version,
        account,
        &KeyringSecretStore,
    )
}

pub fn probe_account_with_store(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    account: &ProbeAccount,
    store: &dyn SecretStore,
) -> PluginOutput {
    let dir_buf = app_data_dir.to_path_buf();
    match account.kind {
        AccountKind::Default => {
            let output = runtime::run_probe(plugin, &dir_buf, app_version);
            record_default_probe_identity(
                app_data_dir,
                &account.provider_id,
                output.account_identity.as_ref(),
            );
            output
        }
        AccountKind::Fixture => {
            let fixture_id = non_empty_trimmed(account.fixture.as_deref())
                .unwrap_or(account.provider_id.as_str())
                .to_string();
            let output = fixture_output(plugin, account, &fixture_id);
            let label = record_extra_probe_identity(
                app_data_dir,
                account,
                output.account_identity.as_ref(),
            );
            finish_extra_output(output, account, label)
        }
        AccountKind::Folder => {
            let probe = account.clone();
            let output = runtime::run_probe_for_account(plugin, &dir_buf, app_version, &probe);
            let label = record_extra_probe_identity(
                app_data_dir,
                account,
                output.account_identity.as_ref(),
            );
            finish_extra_output(output, account, label)
        }
        AccountKind::Vault => {
            let mut probe = account.clone();
            match store.get(&account.id) {
                Ok(Some(secret)) => probe.credentials_text = Some(secret),
                Ok(None) => {
                    return extra_error_output(
                        plugin,
                        account,
                        "Account credentials not found.".to_string(),
                    );
                }
                Err(error) => {
                    return extra_error_output(plugin, account, error);
                }
            }
            let output = runtime::run_probe_for_account(plugin, &dir_buf, app_version, &probe);
            let label = record_extra_probe_identity(
                app_data_dir,
                account,
                output.account_identity.as_ref(),
            );
            finish_extra_output(output, account, label)
        }
    }
}

fn record_default_probe_identity(
    app_data_dir: &Path,
    provider_id: &str,
    identity: Option<&AccountIdentity>,
) {
    let Some(identity) = normalize_identity(identity.cloned()) else {
        return;
    };
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    if file.default_identities.get(provider_id) == Some(&identity) {
        return;
    }
    file.default_identities
        .insert(provider_id.to_string(), identity);
    if let Err(error) = save_accounts_file(app_data_dir, &file) {
        log::warn!(
            "failed to persist default account identity for {}: {}",
            provider_id,
            error
        );
    }
}

fn record_extra_probe_identity(
    app_data_dir: &Path,
    account: &ProbeAccount,
    identity: Option<&AccountIdentity>,
) -> String {
    let identity = normalize_identity(identity.cloned());
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    if let Some(position) = file
        .accounts
        .iter()
        .position(|record| record.id == account.id)
    {
        if let Some(identity) = identity
            && file.accounts[position].identity.as_ref() != Some(&identity)
        {
            file.accounts[position].identity = Some(identity);
            if let Err(error) = save_accounts_file(app_data_dir, &file) {
                log::warn!(
                    "failed to persist account identity for {}: {}",
                    account.id,
                    error
                );
            }
        }
        let index = provider_extra_index(&file.accounts, position);
        return stored_to_provider_account(&file.accounts[position], index).display_label;
    }
    account.display_label.clone()
}

fn finish_extra_output(
    mut output: PluginOutput,
    account: &ProbeAccount,
    label: String,
) -> PluginOutput {
    output.account_id = Some(account.id.clone());
    output.account_label = Some(label);
    output
}

fn progress_line(label: &str, used: f64, period_duration_ms: u64) -> MetricLine {
    MetricLine::Progress {
        label: label.to_string(),
        used,
        limit: 100.0,
        format: ProgressFormat::Percent,
        resets_at: None,
        period_duration_ms: Some(period_duration_ms),
        color: None,
    }
}

fn text_line(label: &str, value: &str) -> MetricLine {
    MetricLine::Text {
        label: label.to_string(),
        value: value.to_string(),
        color: None,
        subtitle: None,
        amount_usd: None,
    }
}

fn fixture_output(plugin: &LoadedPlugin, account: &ProbeAccount, fixture_id: &str) -> PluginOutput {
    let second = fixture_id.ends_with("-2");
    let (plan, lines) = match plugin.manifest.id.as_str() {
        "claude" => (
            Some("Pro".to_string()),
            vec![
                progress_line("Session", if second { 66.0 } else { 22.0 }, 18_000_000),
                progress_line("Weekly", if second { 48.0 } else { 41.0 }, 604_800_000),
                text_line(
                    "Today",
                    if second { "820k tokens" } else { "1.2M tokens" },
                ),
                text_line(
                    "Last 30 Days",
                    if second { "18.2M tokens" } else { "24.5M tokens" },
                ),
            ],
        ),
        "codex" => (
            Some("Plus".to_string()),
            vec![
                progress_line("Session", if second { 31.0 } else { 59.0 }, 18_000_000),
                progress_line("Weekly", if second { 52.0 } else { 37.0 }, 604_800_000),
                text_line(
                    "Credits",
                    if second {
                        "$2.40 · 60 credits"
                    } else {
                        "$4.80 · 120 credits"
                    },
                ),
                text_line(
                    "Today",
                    if second { "640k tokens" } else { "1.1M tokens" },
                ),
            ],
        ),
        _ => (
            None,
            vec![
                progress_line("Session", 40.0, 18_000_000),
                progress_line("Weekly", 20.0, 604_800_000),
                text_line("Today", "Fixture"),
            ],
        ),
    };

    PluginOutput {
        provider_id: plugin.manifest.id.clone(),
        display_name: plugin.manifest.name.clone(),
        plan,
        lines,
        icon_url: plugin.icon_data_url.clone(),
        account_id: Some(account.id.clone()),
        account_label: Some(account.display_label.clone()),
        account_identity: Some(AccountIdentity {
            key: format!("fixture:{}", fixture_id),
            email: None,
            organization: None,
        }),
    }
}

fn extra_error_output(
    plugin: &LoadedPlugin,
    account: &ProbeAccount,
    message: String,
) -> PluginOutput {
    PluginOutput {
        provider_id: plugin.manifest.id.clone(),
        display_name: plugin.manifest.name.clone(),
        plan: None,
        lines: vec![MetricLine::Badge {
            label: "Error".to_string(),
            text: message,
            color: Some("#ef4444".to_string()),
            subtitle: None,
        }],
        icon_url: plugin.icon_data_url.clone(),
        account_id: Some(account.id.clone()),
        account_label: Some(account.display_label.clone()),
        account_identity: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_engine::manifest::PluginManifest;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "quackquota-accounts-{}-{}-{}",
            label,
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn test_plugin(id: &str, name: &str, accounts: bool, entry_script: &str) -> LoadedPlugin {
        LoadedPlugin {
            manifest: PluginManifest {
                schema_version: 1,
                id: id.to_string(),
                name: name.to_string(),
                version: "0.0.0".to_string(),
                entry: "plugin.js".to_string(),
                icon: "icon.svg".to_string(),
                brand_color: None,
                lines: vec![],
                links: vec![],
                accounts,
            },
            plugin_dir: PathBuf::from("."),
            entry_script: entry_script.to_string(),
            icon_data_url: "data:image/svg+xml;base64,ICON".to_string(),
        }
    }

    fn add_input(provider_id: &str, kind: &str) -> AddAccountInput {
        AddAccountInput {
            provider_id: provider_id.to_string(),
            kind: kind.to_string(),
            config_dir: None,
            credentials: None,
            label: None,
            fixture: None,
        }
    }

    fn essential_plugin_js() -> &'static str {
        r#"
        globalThis.__openusage_plugin = {
            probe() {
                return { plan: "Pro", lines: [{ type: "text", label: "Usage", value: "42%" }] };
            }
        };
        "#
    }

    #[test]
    fn missing_accounts_file_lists_default_accounts_only() {
        let dir = temp_dir("missing");
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let accounts = list_accounts(&[plugin], &dir);
        assert_eq!(accounts.len(), 1);
        let default = &accounts[0];
        assert_eq!(default.id, "claude");
        assert_eq!(default.provider_id, "claude");
        assert_eq!(default.kind, AccountKind::Default);
        assert_eq!(default.display_label, "Current login");
        assert_eq!(default.label, None);
        assert_eq!(default.config_dir, None);
        assert!(default.enabled);
        assert_eq!(default.identity, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_accounts_file_falls_back_to_defaults() {
        let dir = temp_dir("invalid");
        std::fs::write(dir.join("accounts.json"), "{ not json").unwrap();
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        assert_eq!(list_accounts(std::slice::from_ref(&plugin), &dir).len(), 1);

        std::fs::write(dir.join("accounts.json"), r#"{"version":99,"accounts":[]}"#).unwrap();
        assert_eq!(list_accounts(&[plugin], &dir).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn provider_without_accounts_support_rejects_add() {
        let dir = temp_dir("unsupported");
        let plugin = test_plugin("claude", "Claude", false, essential_plugin_js());
        let store = MemorySecretStore::new();
        let err = add_account(&plugin, &dir, &store, add_input("claude", "fixture")).unwrap_err();
        assert!(err.contains("does not support"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_add_keeps_secrets_out_of_accounts_json_and_reads_and_removes() {
        let dir = temp_dir("vault");
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let store = MemorySecretStore::new();

        let mut input = add_input("claude", "vault");
        input.credentials = Some("{\"token\":\"super-secret-token\"}".to_string());
        input.label = Some("  Work  ".to_string());
        let account = add_account(&plugin, &dir, &store, input).unwrap();

        assert!(account.id.starts_with("claude:"));
        assert_eq!(account.id.len(), "claude:".len() + 8);
        assert!(account
            .id
            .split_once(':')
            .unwrap()
            .1
            .chars()
            .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase()));
        assert_eq!(account.kind, AccountKind::Vault);
        assert_eq!(account.display_label, "Work");
        assert_eq!(account.label.as_deref(), Some("Work"));
        assert!(account.enabled);
        assert!(store.contains(&account.id));
        assert_eq!(
            store.get(&account.id).unwrap().as_deref(),
            Some("{\"token\":\"super-secret-token\"}")
        );

        let raw = std::fs::read_to_string(dir.join("accounts.json")).unwrap();
        assert!(raw.contains("\"kind\": \"vault\""));
        assert!(!raw.contains("super-secret-token"));

        let updated = update_account(&dir, &account.id, Some("  ".to_string()), Some(false)).unwrap();
        assert_eq!(updated.label, None);
        assert!(!updated.enabled);
        assert_eq!(updated.display_label, "Account 1");

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert_eq!(listed.len(), 2);
        assert!(!listed[1].enabled);

        remove_account(&dir, &account.id, &store).unwrap();
        assert!(!store.contains(&account.id));
        assert_eq!(list_accounts(&[plugin], &dir).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_add_rolls_back_secret_when_metadata_save_fails() {
        let dir = temp_dir("vault-rollback");
        // Make accounts.json a directory so the atomic rename over it fails.
        std::fs::create_dir_all(dir.join("accounts.json")).unwrap();
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let store = MemorySecretStore::new();
        let mut input = add_input("claude", "vault");
        input.credentials = Some("secret".to_string());
        let err = add_account(&plugin, &dir, &store, input).unwrap_err();
        assert!(!err.is_empty());
        let remaining: Vec<_> = store
            .values
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        assert!(remaining.is_empty(), "secret should have been rolled back");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_add_rejects_empty_and_oversized_credentials() {
        let dir = temp_dir("vault-validation");
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let store = MemorySecretStore::new();
        let mut empty = add_input("claude", "vault");
        empty.credentials = Some("   ".to_string());
        assert!(add_account(&plugin, &dir, &store, empty).is_err());

        let mut missing = add_input("claude", "vault");
        missing.credentials = None;
        assert!(add_account(&plugin, &dir, &store, missing).is_err());

        let mut huge = add_input("claude", "vault");
        huge.credentials = Some("a".repeat(64 * 1024 + 1));
        assert!(add_account(&plugin, &dir, &store, huge).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_add_rejects_duplicates_and_rejects_missing_path() {
        let dir = temp_dir("folder");
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let store = MemorySecretStore::new();

        let mut missing = add_input("claude", "folder");
        assert!(add_account(&plugin, &dir, &store, missing.clone()).is_err());

        missing.config_dir = Some("  ~/.claude-work  ".to_string());
        let first = add_account(&plugin, &dir, &store, missing.clone()).unwrap();
        assert_eq!(first.kind, AccountKind::Folder);
        assert_eq!(first.config_dir.as_deref(), Some("~/.claude-work"));
        assert_eq!(first.display_label, "claude-work");

        let duplicate = add_account(&plugin, &dir, &store, missing.clone()).unwrap_err();
        assert_eq!(duplicate, "That folder is already added.");

        missing.config_dir = Some("C:\\Users\\me\\.codex-work\\".to_string());
        let second = add_account(&plugin, &dir, &store, missing).unwrap();
        assert_eq!(second.display_label, "codex-work");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn display_label_priority_follows_contract() {
        let dir = temp_dir("labels");
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());
        let store = MemorySecretStore::new();

        // 1: folder basename (leading dot trimmed)
        let mut folder = add_input("claude", "folder");
        folder.config_dir = Some("~/.claude-a".to_string());
        let first = add_account(&plugin, &dir, &store, folder).unwrap();
        assert_eq!(first.display_label, "claude-a");
        assert_eq!(first.id, format!("claude:{}", &first.id["claude:".len()..]));

        // 2: user label beats everything
        let mut labelled = add_input("claude", "folder");
        labelled.config_dir = Some("~/.claude-b".to_string());
        labelled.label = Some("  My Work  ".to_string());
        let second = add_account(&plugin, &dir, &store, labelled).unwrap();
        assert_eq!(second.label.as_deref(), Some("My Work"));
        assert_eq!(second.display_label, "My Work");

        // 3: identity email beats organization and folder basename
        let mut email_input = add_input("claude", "folder");
        email_input.config_dir = Some("~/.claude-c".to_string());
        let third = add_account(&plugin, &dir, &store, email_input).unwrap();
        let third = set_identity_for_test(
            &dir,
            &third.id,
            AccountIdentity {
                key: "k3".to_string(),
                email: Some("me@example.com".to_string()),
                organization: Some("Acme".to_string()),
            },
        );
        assert_eq!(third.display_label, "me@example.com");
        let relabelled = update_account(&dir, &third.id, Some("Override".to_string()), None).unwrap();
        assert_eq!(relabelled.display_label, "Override");

        // 4: organization when no email/label
        let mut org_input = add_input("claude", "folder");
        org_input.config_dir = Some("~/.claude-d".to_string());
        let fourth = add_account(&plugin, &dir, &store, org_input).unwrap();
        let fourth = set_identity_for_test(
            &dir,
            &fourth.id,
            AccountIdentity {
                key: "k4".to_string(),
                email: None,
                organization: Some("Org Only".to_string()),
            },
        );
        assert_eq!(fourth.display_label, "Org Only");

        // 5: fixture labels
        let mut fixture = add_input("claude", "fixture");
        fixture.fixture = Some("claude".to_string());
        let fifth = add_account(&plugin, &dir, &store, fixture).unwrap();
        assert_eq!(fifth.display_label, "Test account");
        assert_eq!(fifth.fixture.as_deref(), Some("claude"));

        let mut fixture_two = add_input("claude", "fixture");
        fixture_two.fixture = Some("claude-2".to_string());
        let sixth = add_account(&plugin, &dir, &store, fixture_two).unwrap();
        assert_eq!(sixth.display_label, "Test account 2");

        // 6: folder path with no usable basename falls back to Account N
        let mut root_folder = add_input("claude", "folder");
        root_folder.config_dir = Some("/".to_string());
        let seventh = add_account(&plugin, &dir, &store, root_folder).unwrap();
        assert_eq!(seventh.display_label, "Account 7");

        // fixture identity email outranks "Test account"
        let mut fixture_identity = add_input("claude", "fixture");
        fixture_identity.fixture = Some("claude".to_string());
        let eighth = add_account(&plugin, &dir, &store, fixture_identity).unwrap();
        let eighth = set_identity_for_test(
            &dir,
            &eighth.id,
            AccountIdentity {
                key: "fixture-key".to_string(),
                email: Some("fixture@example.com".to_string()),
                organization: None,
            },
        );
        assert_eq!(eighth.display_label, "fixture@example.com");

        let listed = list_accounts(&[plugin], &dir);
        assert_eq!(listed.len(), 9);
        assert_eq!(listed[0].kind, AccountKind::Default);
        assert_eq!(listed[7].display_label, "Account 7");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn set_identity_for_test(
        dir: &Path,
        account_id: &str,
        identity: AccountIdentity,
    ) -> ProviderAccount {
        let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
        let mut file = load_accounts_file(dir);
        let pos = file
            .accounts
            .iter()
            .position(|record| record.id == account_id)
            .expect("account exists");
        file.accounts[pos].identity = Some(identity);
        save_accounts_file(dir, &file).expect("save accounts");
        let index = provider_extra_index(&file.accounts, pos);
        stored_to_provider_account(&file.accounts[pos], index)
    }

    #[test]
    fn update_and_remove_reject_default_and_unknown_ids() {
        let dir = temp_dir("update-reject");
        let store = MemorySecretStore::new();
        assert!(update_account(&dir, "claude", Some("x".to_string()), None).is_err());
        assert!(update_account(&dir, "claude:deadbeef", None, Some(false)).is_err());
        assert!(remove_account(&dir, "claude", &store).is_err());
        assert!(remove_account(&dir, "claude:deadbeef", &store).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fixture_outputs_are_deterministic_and_variant_two_differs() {
        let dir = temp_dir("fixtures");
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"globalThis.__openusage_plugin = { probe() { throw "plugin must not run for fixtures"; } };"#,
        );
        let store = MemorySecretStore::new();

        let mut first_input = add_input("claude", "fixture");
        first_input.fixture = None;
        let first = add_account(&plugin, &dir, &store, first_input).unwrap();
        assert_eq!(first.fixture.as_deref(), Some("claude"));
        assert_eq!(first.display_label, "Test account");

        let mut second_input = add_input("claude", "fixture");
        second_input.fixture = Some("claude-2".to_string());
        let second = add_account(&plugin, &dir, &store, second_input).unwrap();
        assert_eq!(second.display_label, "Test account 2");

        let first_probe = ProbeAccount::from_provider_account(&first);
        let out = probe_account_with_store(&plugin, &dir, "0.0.0", &first_probe, &store);
        assert_eq!(out.provider_id, "claude");
        assert_eq!(out.display_name, "Claude");
        assert_eq!(out.plan.as_deref(), Some("Pro"));
        assert_eq!(out.icon_url, plugin.icon_data_url);
        assert_eq!(out.account_id.as_deref(), Some(first.id.as_str()));
        assert_eq!(out.account_label.as_deref(), Some("Test account"));
        assert_eq!(
            out.account_identity,
            Some(AccountIdentity {
                key: "fixture:claude".to_string(),
                email: None,
                organization: None
            })
        );
        assert_eq!(out.lines.len(), 4);
        match &out.lines[0] {
            MetricLine::Progress {
                label,
                used,
                limit,
                format: ProgressFormat::Percent,
                resets_at,
                period_duration_ms,
                ..
            } => {
                assert_eq!(label, "Session");
                assert_eq!(*used, 22.0);
                assert_eq!(*limit, 100.0);
                assert_eq!(resets_at, &None);
                assert_eq!(period_duration_ms, &Some(18_000_000));
            }
            other => panic!("unexpected line: {:?}", other),
        }
        match &out.lines[1] {
            MetricLine::Progress {
                label,
                used,
                period_duration_ms,
                ..
            } => {
                assert_eq!(label, "Weekly");
                assert_eq!(*used, 41.0);
                assert_eq!(period_duration_ms, &Some(604_800_000));
            }
            other => panic!("unexpected line: {:?}", other),
        }
        assert!(matches!(
            &out.lines[2],
            MetricLine::Text { label, value, .. } if label == "Today" && value == "1.2M tokens"
        ));
        assert!(matches!(
            &out.lines[3],
            MetricLine::Text { label, value, .. } if label == "Last 30 Days" && value == "24.5M tokens"
        ));

        let second_probe = ProbeAccount::from_provider_account(&second);
        let out2 = probe_account_with_store(&plugin, &dir, "0.0.0", &second_probe, &store);
        assert_eq!(out2.account_label.as_deref(), Some("Test account 2"));
        assert_eq!(
            out2.account_identity.as_ref().map(|id| id.key.as_str()),
            Some("fixture:claude-2")
        );
        match &out2.lines[0] {
            MetricLine::Progress { used, .. } => assert_eq!(*used, 66.0),
            other => panic!("unexpected line: {:?}", other),
        }
        match &out2.lines[1] {
            MetricLine::Progress { used, .. } => assert_eq!(*used, 48.0),
            other => panic!("unexpected line: {:?}", other),
        }
        assert!(matches!(
            &out2.lines[2],
            MetricLine::Text { value, .. } if value == "820k tokens"
        ));
        assert!(matches!(
            &out2.lines[3],
            MetricLine::Text { value, .. } if value == "18.2M tokens"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_and_generic_fixture_outputs() {
        let dir = temp_dir("fixtures-codex");
        let store = MemorySecretStore::new();
        let codex_plugin = test_plugin("codex", "Codex", true, essential_plugin_js());
        let mut first = add_input("codex", "fixture");
        first.fixture = None;
        let first = add_account(&codex_plugin, &dir, &store, first).unwrap();
        let mut second = add_input("codex", "fixture");
        second.fixture = Some("codex-2".to_string());
        let second = add_account(&codex_plugin, &dir, &store, second).unwrap();

        let out = probe_account_with_store(
            &codex_plugin,
            &dir,
            "0.0.0",
            &ProbeAccount::from_provider_account(&first),
            &store,
        );
        assert_eq!(out.plan.as_deref(), Some("Plus"));
        match &out.lines[0] {
            MetricLine::Progress { label, used, .. } => {
                assert_eq!(label, "Session");
                assert_eq!(*used, 59.0);
            }
            other => panic!("unexpected line: {:?}", other),
        }
        match &out.lines[1] {
            MetricLine::Progress { used, .. } => assert_eq!(*used, 37.0),
            other => panic!("unexpected line: {:?}", other),
        }
        assert!(matches!(
            &out.lines[2],
            MetricLine::Text { label, value, .. } if label == "Credits" && value == "$4.80 · 120 credits"
        ));
        assert!(matches!(
            &out.lines[3],
            MetricLine::Text { label, value, .. } if label == "Today" && value == "1.1M tokens"
        ));

        let out2 = probe_account_with_store(
            &codex_plugin,
            &dir,
            "0.0.0",
            &ProbeAccount::from_provider_account(&second),
            &store,
        );
        match &out2.lines[0] {
            MetricLine::Progress { used, .. } => assert_eq!(*used, 31.0),
            other => panic!("unexpected line: {:?}", other),
        }
        match &out2.lines[1] {
            MetricLine::Progress { used, .. } => assert_eq!(*used, 52.0),
            other => panic!("unexpected line: {:?}", other),
        }
        assert!(matches!(
            &out2.lines[2],
            MetricLine::Text { value, .. } if value == "$2.40 · 60 credits"
        ));
        assert!(matches!(
            &out2.lines[3],
            MetricLine::Text { value, .. } if value == "640k tokens"
        ));

        let generic_plugin = test_plugin("cursor", "Cursor", true, essential_plugin_js());
        let mut generic_input = add_input("cursor", "fixture");
        generic_input.fixture = None;
        let generic = add_account(&generic_plugin, &dir, &store, generic_input).unwrap();
        assert_eq!(generic.display_label, "Test account");
        let generic_out = probe_account_with_store(
            &generic_plugin,
            &dir,
            "0.0.0",
            &ProbeAccount::from_provider_account(&generic),
            &store,
        );
        assert_eq!(generic_out.provider_id, "cursor");
        assert_eq!(generic_out.plan, None);
        assert_eq!(generic_out.lines.len(), 3);
        match &generic_out.lines[0] {
            MetricLine::Progress { label, used, .. } => {
                assert_eq!(label, "Session");
                assert_eq!(*used, 40.0);
            }
            other => panic!("unexpected line: {:?}", other),
        }
        match &generic_out.lines[1] {
            MetricLine::Progress { label, used, .. } => {
                assert_eq!(label, "Weekly");
                assert_eq!(*used, 20.0);
            }
            other => panic!("unexpected line: {:?}", other),
        }
        assert!(matches!(
            &generic_out.lines[2],
            MetricLine::Text { label, value, .. } if label == "Today" && value == "Fixture"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn probe_records_default_and_extra_identities() {
        let dir = temp_dir("identities");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    if (ctx.account) {
                        return {
                            account: { key: "work:" + ctx.account.configDir, email: "work@example.com" },
                            lines: [{ type: "text", label: "Dir", value: String(ctx.account.configDir) }]
                        };
                    }
                    return {
                        account: { key: "personal:1", email: "personal@example.com", organization: "Personal Org" },
                        lines: [{ type: "text", label: "Plan", value: "Max" }]
                    };
                }
            };
            "#,
        );

        let mut folder = add_input("claude", "folder");
        folder.config_dir = Some("~/.claude-work".to_string());
        let folder_account = add_account(&plugin, &dir, &store, folder).unwrap();
        assert_eq!(folder_account.display_label, "claude-work");

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        let default_probe = ProbeAccount::from_provider_account(&listed[0]);
        let default_out = probe_account_with_store(&plugin, &dir, "0.0.0", &default_probe, &store);
        assert_eq!(default_out.account_id, None);
        assert_eq!(default_out.account_label, None);
        assert_eq!(
            default_out.account_identity,
            Some(AccountIdentity {
                key: "personal:1".to_string(),
                email: Some("personal@example.com".to_string()),
                organization: Some("Personal Org".to_string())
            })
        );

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert_eq!(listed[0].display_label, "personal@example.com");
        assert_eq!(
            listed[0].identity,
            Some(AccountIdentity {
                key: "personal:1".to_string(),
                email: Some("personal@example.com".to_string()),
                organization: Some("Personal Org".to_string())
            })
        );

        let folder_probe = ProbeAccount::from_provider_account(&listed[1]);
        let folder_out =
            probe_account_with_store(&plugin, &dir, "0.0.0", &folder_probe, &store);
        assert_eq!(folder_out.account_id.as_deref(), Some(folder_account.id.as_str()));
        assert_eq!(folder_out.account_label.as_deref(), Some("work@example.com"));
        match &folder_out.lines[0] {
            MetricLine::Text { value, .. } => assert_eq!(value, "~/.claude-work"),
            other => panic!("unexpected line: {:?}", other),
        }

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert_eq!(listed[1].display_label, "work@example.com");
        assert_eq!(
            listed[1].identity.as_ref().map(|id| id.key.as_str()),
            Some("work:~/.claude-work")
        );
        // Metadata-only storage: identity is persisted but no secrets are involved.
        let raw = std::fs::read_to_string(dir.join("accounts.json")).unwrap();
        assert!(raw.contains("defaultIdentities"));
        assert!(raw.contains("work@example.com"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_probe_receives_credentials_text_and_reports_missing_secret() {
        let dir = temp_dir("vault-probe");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    var a = ctx.account;
                    return {
                        account: { key: "vault-account" },
                        lines: [{ type: "text", label: "Secret", value: String(a.credentialsText) + "|" + a.kind }]
                    };
                }
            };
            "#,
        );
        let mut input = add_input("claude", "vault");
        input.credentials = Some("vault-secret-json".to_string());
        input.label = Some("Vault Account".to_string());
        let account = add_account(&plugin, &dir, &store, input).unwrap();

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        let probe = ProbeAccount::from_provider_account(&listed[1]);
        let out = probe_account_with_store(&plugin, &dir, "0.0.0", &probe, &store);
        assert_eq!(out.account_id.as_deref(), Some(account.id.as_str()));
        assert_eq!(out.account_label.as_deref(), Some("Vault Account"));
        match &out.lines[0] {
            MetricLine::Text { value, .. } => assert_eq!(value, "vault-secret-json|vault"),
            other => panic!("unexpected line: {:?}", other),
        }

        // A missing secret surfaces as an error output attached to the account.
        let empty_store = MemorySecretStore::new();
        let missing = probe_account_with_store(&plugin, &dir, "0.0.0", &probe, &empty_store);
        assert_eq!(missing.account_id.as_deref(), Some(account.id.as_str()));
        assert!(matches!(
            &missing.lines[0],
            MetricLine::Badge { label, .. } if label == "Error"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovery_filters_stored_folders_and_dedupes() {
        let dir = temp_dir("discover");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                discoverAccounts(ctx) {
                    return [
                        { configDir: " ~/.claude ", label: " Current " },
                        { configDir: "/work/.claude", label: "Work" },
                        { configDir: "/work/.claude", label: "Duplicate" },
                        { configDir: "   " },
                        { configDir: "/extra" }
                    ];
                }
            };
            "#,
        );
        let mut stored_input = add_input("claude", "folder");
        stored_input.config_dir = Some("/work/.claude".to_string());
        add_account(&plugin, &dir, &store, stored_input).unwrap();

        let discovered = discover_accounts(&plugin, &dir, "0.0.0");
        assert_eq!(discovered.len(), 2);
        assert_eq!(discovered[0].config_dir, "~/.claude");
        assert_eq!(discovered[0].label.as_deref(), Some("Current"));
        assert_eq!(discovered[1].config_dir, "/extra");
        assert_eq!(discovered[1].label, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovery_returns_empty_for_missing_hook_failure_or_unsupported_plugin() {
        let dir = temp_dir("discover-empty");
        let no_hook = test_plugin("claude", "Claude", true, essential_plugin_js());
        assert!(discover_accounts(&no_hook, &dir, "0.0.0").is_empty());

        let throwing = test_plugin(
            "claude",
            "Claude",
            true,
            r#"globalThis.__openusage_plugin = { probe() { return { lines: [] }; }, discoverAccounts() { throw "boom"; } };"#,
        );
        assert!(discover_accounts(&throwing, &dir, "0.0.0").is_empty());

        let unsupported = test_plugin(
            "claude",
            "Claude",
            false,
            r#"globalThis.__openusage_plugin = { probe() { return { lines: [] }; }, discoverAccounts() { return [{ configDir: "/x" }]; } };"#,
        );
        assert!(discover_accounts(&unsupported, &dir, "0.0.0").is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capture_account_creates_vault_account_with_identity_and_label() {
        let dir = temp_dir("capture");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                captureAccount() {
                    return {
                        credentials: "captured-credentials-blob",
                        account: { key: "captured-key", email: "captured@example.com" },
                        label: "Captured Label"
                    };
                }
            };
            "#,
        );

        let captured = capture_account(&plugin, &dir, "0.0.0", None, &store).unwrap();
        assert_eq!(captured.kind, AccountKind::Vault);
        assert_eq!(captured.label.as_deref(), Some("Captured Label"));
        assert_eq!(captured.display_label, "Captured Label");
        assert_eq!(
            captured.identity,
            Some(AccountIdentity {
                key: "captured-key".to_string(),
                email: Some("captured@example.com".to_string()),
                organization: None
            })
        );
        assert!(store.contains(&captured.id));
        assert_eq!(
            store.get(&captured.id).unwrap().as_deref(),
            Some("captured-credentials-blob")
        );
        let raw = std::fs::read_to_string(dir.join("accounts.json")).unwrap();
        assert!(!raw.contains("captured-credentials-blob"));

        let overridden =
            capture_account(&plugin, &dir, "0.0.0", Some(" Explicit ".to_string()), &store)
                .unwrap();
        assert_eq!(overridden.label.as_deref(), Some("Explicit"));
        assert_eq!(overridden.display_label, "Explicit");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capture_account_propagates_hook_errors() {
        let dir = temp_dir("capture-error");
        let store = MemorySecretStore::new();
        let throwing = test_plugin(
            "claude",
            "Claude",
            true,
            r#"globalThis.__openusage_plugin = { probe() { return { lines: [] }; }, captureAccount() { throw "Not logged in"; } };"#,
        );
        let err = capture_account(&throwing, &dir, "0.0.0", None, &store).unwrap_err();
        assert_eq!(err, "Not logged in");

        let no_hook = test_plugin("claude", "Claude", true, essential_plugin_js());
        assert!(capture_account(&no_hook, &dir, "0.0.0", None, &store).is_err());

        let unsupported = test_plugin(
            "claude",
            "Claude",
            false,
            r#"globalThis.__openusage_plugin = { probe() { return { lines: [] }; }, captureAccount() { return { credentials: "x" }; } };"#,
        );
        assert!(capture_account(&unsupported, &dir, "0.0.0", None, &store).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_secret_helpers_validate_account_kind_and_provider() {
        let dir = temp_dir("vault-helpers");
        let store = MemorySecretStore::new();
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());

        let mut folder_input = add_input("claude", "folder");
        folder_input.config_dir = Some("~/.claude".to_string());
        let folder = add_account(&plugin, &dir, &store, folder_input).unwrap();
        let mut vault_input = add_input("claude", "vault");
        vault_input.credentials = Some("vault-secret".to_string());
        let vault = add_account(&plugin, &dir, &store, vault_input).unwrap();

        assert_eq!(
            read_vault_secret("claude", &vault.id, &dir, &store).unwrap().as_deref(),
            Some("vault-secret")
        );
        assert!(read_vault_secret("codex", &vault.id, &dir, &store).is_err());
        assert!(read_vault_secret("claude", &folder.id, &dir, &store).is_err());
        assert!(read_vault_secret("claude", "claude:missing", &dir, &store).is_err());
        assert!(write_vault_secret("codex", &vault.id, "x", &dir, &store).is_err());
        assert!(write_vault_secret("claude", &folder.id, "x", &dir, &store).is_err());
        assert!(write_vault_secret(
            "claude",
            &vault.id,
            &"a".repeat(64 * 1024 + 1),
            &dir,
            &store
        )
        .is_err());

        write_vault_secret("claude", &vault.id, "updated-secret", &dir, &store).unwrap();
        assert_eq!(
            store.get(&vault.id).unwrap().as_deref(),
            Some("updated-secret")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_keyring_entry_validation_is_lazy_and_rejects_empty_account() {
        // keyring validates the service/account strings when constructing an
        // entry without touching the user's login keychain.
        assert!(KeyringSecretStore.entry("macos-account-test").is_ok());
        assert!(KeyringSecretStore.entry("").is_err());
    }
}
