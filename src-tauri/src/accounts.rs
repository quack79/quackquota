use crate::plugin_engine::manifest::LoadedPlugin;
use crate::plugin_engine::runtime::{self, MetricLine, PluginOutput, ProgressFormat};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use uuid::Uuid;

const ACCOUNTS_FILE_NAME: &str = "accounts.json";
const ACCOUNTS_KEYRING_SERVICE: &str = "com.quack79.quackquota.accounts";
const MAX_CREDENTIALS_BYTES: usize = 64 * 1024;
const SPLIT_SECRET_PREFIX_V1: &str = "quackquota-split-v1:";
const SPLIT_SECRET_PREFIX_V2: &str = "quackquota-split-v2:";
const MAX_CHUNK_UTF16_UNITS: usize = 1280;
const MAX_SPLIT_CHUNKS: usize = 1024;
const MAX_IDENTITY_CACHE_ENTRIES: usize = 256;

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
    #[serde(default, skip_serializing_if = "is_false")]
    pub matches_default: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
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
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub identity_cache: HashMap<String, AccountIdentity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub identity_cache_order: Vec<String>,
}

impl Default for AccountsFile {
    fn default() -> Self {
        Self {
            version: 1,
            accounts: Vec::new(),
            default_identities: HashMap::new(),
            identity_cache: HashMap::new(),
            identity_cache_order: Vec::new(),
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
    pub identity: Option<AccountIdentity>,
    pub matches_default: bool,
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
            identity: account.identity.clone(),
            matches_default: account.matches_default,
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

static SECRET_LOCKS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn secret_lock_for(account_id: &str) -> Arc<Mutex<()>> {
    let mut locks = SECRET_LOCKS.lock().unwrap_or_else(|p| p.into_inner());
    locks
        .entry(account_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SplitManifest {
    Legacy { count: usize },
    Generated { generation: String, count: usize },
}

impl SplitManifest {
    fn generation(&self) -> Option<&str> {
        match self {
            Self::Legacy { .. } => None,
            Self::Generated { generation, .. } => Some(generation),
        }
    }

    fn count(&self) -> usize {
        match self {
            Self::Legacy { count } | Self::Generated { count, .. } => *count,
        }
    }
}

fn validate_split_chunk_count(count: usize) -> Result<(), String> {
    if count == 0 || count > MAX_SPLIT_CHUNKS {
        return Err("Stored account credentials are invalid.".to_string());
    }
    Ok(())
}

fn valid_split_generation(generation: &str) -> bool {
    !generation.is_empty()
        && generation.len() <= 64
        && generation
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn parse_split_manifest(raw: &str) -> Result<Option<SplitManifest>, String> {
    if let Some(rest) = raw.strip_prefix(SPLIT_SECRET_PREFIX_V1) {
        let count = rest
            .trim()
            .parse::<usize>()
            .map_err(|_| "Stored account credentials are invalid.".to_string())?;
        validate_split_chunk_count(count)?;
        return Ok(Some(SplitManifest::Legacy { count }));
    }
    if let Some(rest) = raw.strip_prefix(SPLIT_SECRET_PREFIX_V2) {
        let Some((generation, count)) = rest.split_once(':') else {
            return Err("Stored account credentials are invalid.".to_string());
        };
        if !valid_split_generation(generation) || count.contains(':') {
            return Err("Stored account credentials are invalid.".to_string());
        }
        let count = count
            .trim()
            .parse::<usize>()
            .map_err(|_| "Stored account credentials are invalid.".to_string())?;
        validate_split_chunk_count(count)?;
        return Ok(Some(SplitManifest::Generated {
            generation: generation.to_string(),
            count,
        }));
    }
    Ok(None)
}

fn chunk_entry_id(account_id: &str, generation: Option<&str>, index: usize) -> String {
    match generation {
        Some(generation) => format!("{}#g{}#{}", account_id, generation, index),
        None => format!("{}#{}", account_id, index),
    }
}

fn delete_secret_chunks_best_effort(
    store: &dyn SecretStore,
    account_id: &str,
    generation: Option<&str>,
    count: usize,
) {
    for index in 0..count {
        let entry_id = chunk_entry_id(account_id, generation, index);
        if let Err(error) = store.delete(&entry_id) {
            log::warn!("failed to delete secret chunk {entry_id}: {error}");
        }
    }
}

fn secret_utf16_units(secret: &str) -> usize {
    secret.encode_utf16().count()
}

/// Split a secret into chunks of at most 1280 UTF-16 code units (Windows
/// Credential Manager's 2560-byte password limit), never splitting a char.
fn split_secret_chunks(secret: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut units = 0_usize;
    for ch in secret.chars() {
        let ch_units = ch.len_utf16();
        if units + ch_units > MAX_CHUNK_UTF16_UNITS && !current.is_empty() {
            chunks.push(std::mem::take(&mut current));
            units = 0;
        }
        current.push(ch);
        units += ch_units;
    }
    if !current.is_empty() || chunks.is_empty() {
        chunks.push(current);
    }
    chunks
}

pub(crate) fn store_secret(
    store: &dyn SecretStore,
    account_id: &str,
    secret: &str,
) -> Result<(), String> {
    if secret.len() > MAX_CREDENTIALS_BYTES {
        return Err("Credentials are too large (maximum 64 KB).".to_string());
    }
    let lock = secret_lock_for(account_id);
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    let old_manifest = match store.get(account_id)? {
        Some(raw) => parse_split_manifest(&raw).ok().flatten(),
        None => None,
    };
    if secret_utf16_units(secret) <= MAX_CHUNK_UTF16_UNITS {
        store.set(account_id, secret)?;
        if let Some(old_manifest) = old_manifest {
            delete_secret_chunks_best_effort(
                store,
                account_id,
                old_manifest.generation(),
                old_manifest.count(),
            );
        }
        return Ok(());
    }

    let chunks = split_secret_chunks(secret);
    for chunk in &chunks {
        if secret_utf16_units(chunk) > MAX_CHUNK_UTF16_UNITS {
            return Err("Account credentials chunk is too large.".to_string());
        }
    }
    let generation = Uuid::new_v4().simple().to_string();
    for (index, chunk) in chunks.iter().enumerate() {
        if let Err(error) = store.set(&chunk_entry_id(account_id, Some(&generation), index), chunk)
        {
            delete_secret_chunks_best_effort(store, account_id, Some(&generation), chunks.len());
            return Err(error);
        }
    }
    let manifest = format!("{}{}:{}", SPLIT_SECRET_PREFIX_V2, generation, chunks.len());
    if let Err(error) = store.set(account_id, &manifest) {
        delete_secret_chunks_best_effort(store, account_id, Some(&generation), chunks.len());
        return Err(error);
    }
    if let Some(old_manifest) = old_manifest {
        delete_secret_chunks_best_effort(
            store,
            account_id,
            old_manifest.generation(),
            old_manifest.count(),
        );
    }
    Ok(())
}

pub(crate) fn load_secret(
    store: &dyn SecretStore,
    account_id: &str,
) -> Result<Option<String>, String> {
    let lock = secret_lock_for(account_id);
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    let Some(raw) = store.get(account_id)? else {
        return Ok(None);
    };
    let Some(manifest) = parse_split_manifest(&raw)? else {
        return Ok(Some(raw));
    };
    let mut joined = String::new();
    for index in 0..manifest.count() {
        let chunk = store
            .get(&chunk_entry_id(account_id, manifest.generation(), index))?
            .ok_or_else(|| "Stored account credentials are incomplete.".to_string())?;
        if secret_utf16_units(&chunk) > MAX_CHUNK_UTF16_UNITS {
            return Err("Stored account credentials are invalid.".to_string());
        }
        joined.push_str(&chunk);
        if joined.len() > MAX_CREDENTIALS_BYTES {
            return Err("Credentials are too large (maximum 64 KB).".to_string());
        }
    }
    Ok(Some(joined))
}

pub(crate) fn delete_secret(store: &dyn SecretStore, account_id: &str) -> Result<(), String> {
    let lock = secret_lock_for(account_id);
    let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    let manifest = match store.get(account_id) {
        Ok(value) => value,
        Err(error) => {
            let _ = store.delete(account_id);
            return Err(error);
        }
    };
    let mut first_error = None;
    if let Some(raw) = manifest.as_deref()
        && let Ok(Some(manifest)) = parse_split_manifest(raw)
    {
        for index in 0..manifest.count() {
            let entry_id = chunk_entry_id(account_id, manifest.generation(), index);
            if let Err(error) = store.delete(&entry_id)
                && first_error.is_none()
            {
                first_error = Some(error);
            }
        }
    }
    if let Err(error) = store.delete(account_id) {
        log::warn!("failed to delete secret {account_id}: {error}");
    }
    match first_error {
        Some(error) => Err(error),
        None => Ok(()),
    }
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
        self.entry(account_id)?.set_password(secret).map_err(|_| {
            "Could not save account credentials in the system credential store.".into()
        })
    }

    fn get(&self, account_id: &str) -> Result<Option<String>, String> {
        match self.entry(account_id)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => {
                Err("Could not read account credentials from the system credential store.".into())
            }
        }
    }

    fn delete(&self, account_id: &str) -> Result<(), String> {
        match self.entry(account_id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => {
                Err("Could not remove account credentials from the system credential store.".into())
            }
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
            log::warn!(
                "failed to parse accounts.json: {}, starting with defaults",
                error
            );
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

fn identity_keys_match(a: Option<&AccountIdentity>, b: Option<&AccountIdentity>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => {
            let a = a.key.trim();
            let b = b.key.trim();
            !a.is_empty() && a == b
        }
        _ => false,
    }
}

fn merge_identity(
    existing: Option<AccountIdentity>,
    incoming: AccountIdentity,
) -> Option<AccountIdentity> {
    let incoming = normalize_identity(Some(incoming))?;
    let Some(existing) = normalize_identity(existing) else {
        return Some(incoming);
    };
    if existing.key != incoming.key {
        return Some(incoming);
    }
    Some(AccountIdentity {
        key: incoming.key,
        email: incoming.email.or(existing.email),
        organization: incoming.organization.or(existing.organization),
    })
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
    let trimmed = config_dir.trim().trim_end_matches(['/', '\\']);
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

fn fixture_variant(fixture_id: &str) -> u32 {
    let suffix = fixture_id
        .rsplit_once('-')
        .map(|(_, suffix)| suffix)
        .filter(|suffix| !suffix.is_empty() && suffix.chars().all(|ch| ch.is_ascii_digit()))
        .and_then(|suffix| suffix.parse::<u32>().ok());
    match suffix {
        Some(value) if value >= 2 => value,
        _ => 1,
    }
}

fn fixture_display_label(fixture: &str) -> String {
    let variant = fixture_variant(fixture);
    if variant >= 2 {
        format!("Test account {}", variant)
    } else {
        "Test account".to_string()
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
            return fixture_display_label(fixture);
        }
        _ => {}
    }
    format!("Account {}", index)
}

fn record_matches_default(
    record: &StoredAccount,
    default_identity: Option<&AccountIdentity>,
) -> bool {
    record.kind != AccountKind::Fixture
        && record.kind != AccountKind::Default
        && identity_keys_match(record.identity.as_ref(), default_identity)
}

fn stored_to_provider_account(
    record: &StoredAccount,
    index: usize,
    default_identity: Option<&AccountIdentity>,
) -> ProviderAccount {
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
        matches_default: record_matches_default(record, default_identity),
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
        matches_default: false,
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

fn normalize_config_dir_with(raw: &str, home: Option<&Path>, ignore_case: bool) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let unified = trimmed.replace('\\', "/");
    let expanded = if unified == "~" {
        match home {
            Some(home) => home.to_string_lossy().replace('\\', "/"),
            None => unified,
        }
    } else if let Some(rest) = unified.strip_prefix("~/") {
        match home {
            Some(home) => {
                let base = home.to_string_lossy().replace('\\', "/");
                format!("{}/{}", base.trim_end_matches('/'), rest)
            }
            None => unified,
        }
    } else {
        unified
    };

    let mut collapsed = String::with_capacity(expanded.len());
    let mut prev_slash = false;
    for ch in expanded.chars() {
        if ch == '/' {
            if !prev_slash {
                collapsed.push('/');
            }
            prev_slash = true;
        } else {
            collapsed.push(ch);
            prev_slash = false;
        }
    }

    let mut normalized = collapsed.trim_end_matches('/').to_string();
    if normalized.is_empty() {
        return if collapsed.starts_with('/') {
            Some("/".to_string())
        } else {
            None
        };
    }
    if normalized.len() == 2 && normalized.ends_with(':') && collapsed.ends_with('/') {
        normalized.push('/');
    }
    if ignore_case {
        normalized = normalized.to_lowercase();
    }
    Some(normalized)
}

pub(crate) fn normalize_config_dir(raw: &str) -> Option<String> {
    let home = dirs::home_dir();
    normalize_config_dir_with(raw, home.as_deref(), cfg!(windows))
}

fn default_config_dirs_with(
    provider_id: &str,
    home: Option<&Path>,
    env_lookup: impl Fn(&str) -> Option<String>,
    ignore_case: bool,
) -> Vec<String> {
    let mut raw_dirs: Vec<String> = Vec::new();
    match provider_id {
        "claude" => {
            if let Some(dir) = env_lookup("CLAUDE_CONFIG_DIR")
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
            {
                raw_dirs.push(dir);
            } else if let Some(home) = home {
                raw_dirs.push(home.join(".claude").to_string_lossy().to_string());
            }
        }
        "codex" => {
            if let Some(dir) = env_lookup("CODEX_HOME")
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
            {
                raw_dirs.push(dir);
            } else if let Some(home) = home {
                raw_dirs.push(home.join(".codex").to_string_lossy().to_string());
                raw_dirs.push(
                    home.join(".config")
                        .join("codex")
                        .to_string_lossy()
                        .to_string(),
                );
            }
        }
        _ => {}
    }
    raw_dirs
        .into_iter()
        .filter_map(|dir| normalize_config_dir_with(&dir, home, ignore_case))
        .collect()
}

fn provider_default_config_dirs_with(
    provider_id: &str,
    env_lookup: impl Fn(&str) -> Option<String>,
) -> Vec<String> {
    let home = dirs::home_dir();
    default_config_dirs_with(provider_id, home.as_deref(), env_lookup, cfg!(windows))
}

fn provider_default_config_dirs(provider_id: &str) -> Vec<String> {
    provider_default_config_dirs_with(provider_id, |name| std::env::var(name).ok())
}

fn is_default_config_dir(provider_id: &str, normalized: &str) -> bool {
    provider_default_config_dirs(provider_id)
        .iter()
        .any(|dir| dir == normalized)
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

fn validate_identity_cache_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("Identity cache key is required.".to_string());
    }
    if trimmed.chars().count() > 128 {
        return Err("Identity cache key is too long (maximum 128 characters).".to_string());
    }
    Ok(trimmed)
}

fn identity_cache_map_key(provider_id: &str, key: &str) -> String {
    format!("{}:{}", provider_id, key)
}

fn reconcile_identity_cache_order(file: &mut AccountsFile) -> bool {
    let original = std::mem::take(&mut file.identity_cache_order);
    let mut seen = HashSet::new();
    let mut order = Vec::with_capacity(file.identity_cache.len());
    for key in &original {
        if file.identity_cache.contains_key(key) && seen.insert(key.as_str()) {
            order.push(key.clone());
        }
    }
    if order.len() < file.identity_cache.len() {
        let mut missing: Vec<String> = file
            .identity_cache
            .keys()
            .filter(|key| !seen.contains(key.as_str()))
            .cloned()
            .collect();
        missing.sort();
        order.extend(missing);
    }
    let changed = order != original;
    file.identity_cache_order = order;
    changed
}

fn touch_identity_cache_order(order: &mut Vec<String>, map_key: &str) -> bool {
    if let Some(position) = order.iter().position(|key| key == map_key) {
        if position + 1 == order.len() {
            return false;
        }
        let key = order.remove(position);
        order.push(key);
        return true;
    }
    order.push(map_key.to_string());
    true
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
                file.default_identities.get(&plugin.manifest.id).cloned(),
            )
        })
        .collect();

    let mut provider_counts: HashMap<String, usize> = HashMap::new();
    for record in &file.accounts {
        let count = provider_counts
            .entry(record.provider_id.clone())
            .or_insert(0);
        *count += 1;
        let default_identity = file.default_identities.get(&record.provider_id);
        accounts.push(stored_to_provider_account(record, *count, default_identity));
    }
    accounts
}

pub fn add_account(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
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
        validate_credentials(&credentials)?;
        runtime::run_validate_credentials(plugin, app_data_dir, app_version, &credentials)?;
        return add_vault_record(plugin, app_data_dir, store, credentials, None, label);
    }

    let config_dir = if kind == AccountKind::Folder {
        let raw = non_empty_trimmed(input.config_dir.as_deref())
            .ok_or_else(|| "A folder path is required.".to_string())?;
        let normalized =
            normalize_config_dir(raw).ok_or_else(|| "A folder path is required.".to_string())?;
        if is_default_config_dir(&plugin.manifest.id, &normalized) {
            return Err(
                "The default config folder is already used by the current login.".to_string(),
            );
        }
        Some(raw.to_string())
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
        let normalized = config_dir.as_deref().and_then(normalize_config_dir);
        let duplicate = file.accounts.iter().any(|record| {
            record.provider_id == plugin.manifest.id
                && record.kind == AccountKind::Folder
                && record.config_dir.as_deref().and_then(normalize_config_dir) == normalized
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
    let default_identity = file
        .default_identities
        .get(&file.accounts[last].provider_id);
    Ok(stored_to_provider_account(
        &file.accounts[last],
        index,
        default_identity,
    ))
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
    store_secret(store, &id, &credentials)?;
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
        let _ = delete_secret(store, &id);
        return Err(error);
    }
    let index = provider_extra_index(&file.accounts, last);
    let default_identity = file
        .default_identities
        .get(&file.accounts[last].provider_id);
    Ok(stored_to_provider_account(
        &file.accounts[last],
        index,
        default_identity,
    ))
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
    let default_identity = file
        .default_identities
        .get(&file.accounts[position].provider_id);
    Ok(stored_to_provider_account(
        &file.accounts[position],
        index,
        default_identity,
    ))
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
        && let Err(error) = delete_secret(store, &removed.id)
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
    discover_accounts_with_env(plugin, app_data_dir, app_version, |name| {
        std::env::var(name).ok()
    })
}

fn discover_accounts_with_env(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    env_lookup: impl Fn(&str) -> Option<String>,
) -> Vec<DiscoveredAccount> {
    if !plugin.manifest.accounts {
        log::debug!(
            "[plugin:{}] discover_accounts skipped: manifest does not enable accounts",
            plugin.manifest.id
        );
        return Vec::new();
    }
    let candidates = match runtime::run_discover_accounts(plugin, app_data_dir, app_version) {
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
        .filter_map(|record| record.config_dir.as_deref().and_then(normalize_config_dir))
        .collect();
    let default_dirs: HashSet<String> =
        provider_default_config_dirs_with(&plugin.manifest.id, env_lookup)
            .into_iter()
            .collect();

    let mut seen: HashSet<String> = HashSet::new();
    let mut discovered = Vec::new();
    for candidate in candidates {
        let config_dir = candidate.config_dir.trim().to_string();
        if config_dir.is_empty() {
            continue;
        }
        let Some(normalized) = normalize_config_dir(&config_dir) else {
            continue;
        };
        if default_dirs.contains(&normalized)
            || stored_dirs.contains(&normalized)
            || !seen.insert(normalized)
        {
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
    let captured = runtime::run_capture_account(plugin, app_data_dir, app_version)?;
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
    load_secret(store, account_id)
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
    store_secret(store, account_id, text)
}

pub fn get_cached_identity(
    provider_id: &str,
    key: &str,
    app_data_dir: &Path,
) -> Result<Option<AccountIdentity>, String> {
    let key = validate_identity_cache_key(key)?;
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    let map_key = identity_cache_map_key(provider_id, key);
    let Some(identity) = file.identity_cache.get(&map_key).cloned() else {
        return Ok(None);
    };
    let mut order_changed = reconcile_identity_cache_order(&mut file);
    order_changed |= touch_identity_cache_order(&mut file.identity_cache_order, &map_key);
    if order_changed {
        save_accounts_file(app_data_dir, &file)?;
    }
    Ok(Some(identity))
}

pub fn cache_identity(
    provider_id: &str,
    key: &str,
    identity: AccountIdentity,
    app_data_dir: &Path,
) -> Result<(), String> {
    let key = validate_identity_cache_key(key)?.to_string();
    let identity = normalize_identity(Some(identity))
        .ok_or_else(|| "Identity key is required.".to_string())?;
    let _guard = io_lock().lock().unwrap_or_else(|p| p.into_inner());
    let mut file = load_accounts_file(app_data_dir);
    reconcile_identity_cache_order(&mut file);
    let map_key = identity_cache_map_key(provider_id, &key);
    file.identity_cache.insert(map_key.clone(), identity);
    touch_identity_cache_order(&mut file.identity_cache_order, &map_key);
    while file.identity_cache.len() > MAX_IDENTITY_CACHE_ENTRIES {
        let Some(oldest) = file.identity_cache_order.first().cloned() else {
            break;
        };
        file.identity_cache_order.remove(0);
        file.identity_cache.remove(&oldest);
    }
    save_accounts_file(app_data_dir, &file)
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
            let sync_identity = normalize_identity(output.account_identity.clone()).or_else(|| {
                let file = load_accounts_file(app_data_dir);
                normalize_identity(file.default_identities.get(&account.provider_id).cloned())
            });
            if let Some(identity) = sync_identity {
                sync_matching_vaults(plugin, app_data_dir, app_version, store, &identity);
            }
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
            let mut probe = account.clone();
            refresh_probe_metadata(app_data_dir, &mut probe);
            let output = runtime::run_probe_for_account(plugin, &dir_buf, app_version, &probe);
            let label =
                record_extra_probe_identity(app_data_dir, &probe, output.account_identity.as_ref());
            finish_extra_output(output, &probe, label)
        }
        AccountKind::Vault => {
            let mut probe = account.clone();
            refresh_probe_metadata(app_data_dir, &mut probe);
            match load_secret(store, &probe.id) {
                Ok(Some(secret)) => probe.credentials_text = Some(secret),
                Ok(None) => {
                    return extra_error_output(
                        plugin,
                        &probe,
                        "Account credentials not found.".to_string(),
                    );
                }
                Err(error) => {
                    return extra_error_output(plugin, &probe, error);
                }
            }
            let output = runtime::run_probe_for_account(plugin, &dir_buf, app_version, &probe);
            let label =
                record_extra_probe_identity(app_data_dir, &probe, output.account_identity.as_ref());
            let finished = finish_extra_output(output, &probe, label);
            let (matches_default, default_identity) =
                probe_record_matching_state(app_data_dir, &probe);
            if (matches_default || probe.matches_default)
                && let Some(default_identity) = default_identity
            {
                sync_matching_vaults(plugin, app_data_dir, app_version, store, &default_identity);
            }
            finished
        }
    }
}

fn refresh_probe_metadata(app_data_dir: &Path, probe: &mut ProbeAccount) {
    let file = load_accounts_file(app_data_dir);
    let Some(record) = file.accounts.iter().find(|record| record.id == probe.id) else {
        return;
    };
    probe.identity = record.identity.clone();
    probe.matches_default =
        record_matches_default(record, file.default_identities.get(&record.provider_id));
}

fn probe_record_matching_state(
    app_data_dir: &Path,
    probe: &ProbeAccount,
) -> (bool, Option<AccountIdentity>) {
    let file = load_accounts_file(app_data_dir);
    let default_identity =
        normalize_identity(file.default_identities.get(&probe.provider_id).cloned());
    let matches_default = file
        .accounts
        .iter()
        .find(|record| record.id == probe.id)
        .is_some_and(|record| record_matches_default(record, default_identity.as_ref()));
    (matches_default, default_identity)
}

fn sync_matching_vaults(
    plugin: &LoadedPlugin,
    app_data_dir: &Path,
    app_version: &str,
    store: &dyn SecretStore,
    default_identity: &AccountIdentity,
) {
    let matching_ids: Vec<String> = {
        let file = load_accounts_file(app_data_dir);
        file.accounts
            .iter()
            .filter(|record| {
                record.provider_id == plugin.manifest.id
                    && record.kind == AccountKind::Vault
                    && identity_keys_match(record.identity.as_ref(), Some(default_identity))
            })
            .map(|record| record.id.clone())
            .collect()
    };
    if matching_ids.is_empty() {
        return;
    }
    match runtime::run_export_default_credentials(plugin, app_data_dir, app_version) {
        Ok(Some(credentials)) => {
            if let Err(error) = validate_credentials(&credentials) {
                log::warn!(
                    "[plugin:{}] exportDefaultCredentials returned invalid credentials: {}",
                    plugin.manifest.id,
                    error
                );
                return;
            }
            for account_id in matching_ids {
                if let Err(error) = store_secret(store, &account_id, &credentials) {
                    log::warn!(
                        "[plugin:{}] failed to sync live default credentials to vault account {}: {}",
                        plugin.manifest.id,
                        account_id,
                        error
                    );
                }
            }
        }
        Ok(None) => {}
        Err(error) => {
            log::warn!(
                "[plugin:{}] exportDefaultCredentials failed: {}",
                plugin.manifest.id,
                error
            );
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
    let Some(merged) = merge_identity(file.default_identities.get(provider_id).cloned(), identity)
    else {
        return;
    };
    if file.default_identities.get(provider_id) == Some(&merged) {
        return;
    }
    file.default_identities
        .insert(provider_id.to_string(), merged);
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
        if let Some(identity) = identity {
            let merged = merge_identity(file.accounts[position].identity.clone(), identity);
            if let Some(merged) = merged
                && file.accounts[position].identity.as_ref() != Some(&merged)
            {
                file.accounts[position].identity = Some(merged);
                if let Err(error) = save_accounts_file(app_data_dir, &file) {
                    log::warn!(
                        "failed to persist account identity for {}: {}",
                        account.id,
                        error
                    );
                }
            }
        }
        let index = provider_extra_index(&file.accounts, position);
        let default_identity = file.default_identities.get(&account.provider_id);
        return stored_to_provider_account(&file.accounts[position], index, default_identity)
            .display_label;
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
    let variant = fixture_variant(fixture_id);
    let second = variant == 2;
    let extra = variant > 2;
    let extra_variant = variant as f64;
    let (plan, lines) = match plugin.manifest.id.as_str() {
        "claude" => {
            let today = if extra {
                format!("{:.1}k tokens", 1.2 + 0.3 * (extra_variant - 1.0))
            } else if second {
                "820k tokens".to_string()
            } else {
                "1.2M tokens".to_string()
            };
            let last_30 = if extra {
                format!("{:.1}M tokens", 24.5 - 1.3 * (extra_variant - 1.0))
            } else if second {
                "18.2M tokens".to_string()
            } else {
                "24.5M tokens".to_string()
            };
            (
                Some("Pro".to_string()),
                vec![
                    progress_line(
                        "Session",
                        if extra {
                            (22.0 + 13.0 * (extra_variant - 1.0)) % 100.0
                        } else if second {
                            66.0
                        } else {
                            22.0
                        },
                        18_000_000,
                    ),
                    progress_line(
                        "Weekly",
                        if extra {
                            (41.0 + 9.0 * (extra_variant - 1.0)) % 100.0
                        } else if second {
                            48.0
                        } else {
                            41.0
                        },
                        604_800_000,
                    ),
                    text_line("Today", &today),
                    text_line("Last 30 Days", &last_30),
                ],
            )
        }
        "codex" => {
            let credits = if extra {
                format!(
                    "${:.2} · {} credits",
                    4.8 + 0.4 * (extra_variant - 1.0),
                    120 + 20 * (variant - 1)
                )
            } else if second {
                "$2.40 · 60 credits".to_string()
            } else {
                "$4.80 · 120 credits".to_string()
            };
            let today = if extra {
                format!("{:.0}k tokens", 1.1 + 0.2 * (extra_variant - 1.0))
            } else if second {
                "640k tokens".to_string()
            } else {
                "1.1M tokens".to_string()
            };
            (
                Some("Plus".to_string()),
                vec![
                    progress_line(
                        "Session",
                        if extra {
                            (59.0 + 11.0 * (extra_variant - 1.0)) % 100.0
                        } else if second {
                            31.0
                        } else {
                            59.0
                        },
                        18_000_000,
                    ),
                    progress_line(
                        "Weekly",
                        if extra {
                            (37.0 + 7.0 * (extra_variant - 1.0)) % 100.0
                        } else if second {
                            52.0
                        } else {
                            37.0
                        },
                        604_800_000,
                    ),
                    text_line("Credits", &credits),
                    text_line("Today", &today),
                ],
            )
        }
        _ => {
            let session = if extra {
                (40.0 + 8.0 * (extra_variant - 1.0)) % 100.0
            } else {
                40.0
            };
            let weekly = if extra {
                (20.0 + 5.0 * (extra_variant - 1.0)) % 100.0
            } else {
                20.0
            };
            (
                None,
                vec![
                    progress_line("Session", session, 18_000_000),
                    progress_line("Weekly", weekly, 604_800_000),
                    text_line("Today", "Fixture"),
                ],
            )
        }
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

    fn add_account(
        plugin: &LoadedPlugin,
        app_data_dir: &Path,
        store: &dyn SecretStore,
        input: AddAccountInput,
    ) -> Result<ProviderAccount, String> {
        super::add_account(plugin, app_data_dir, "0.0.0", store, input)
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
        assert!(
            account
                .id
                .split_once(':')
                .unwrap()
                .1
                .chars()
                .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase())
        );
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

        let updated =
            update_account(&dir, &account.id, Some("  ".to_string()), Some(false)).unwrap();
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
        let remaining: Vec<_> = store.values.lock().unwrap().keys().cloned().collect();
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
        let relabelled =
            update_account(&dir, &third.id, Some("Override".to_string()), None).unwrap();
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
        let default_identity = file.default_identities.get(&file.accounts[pos].provider_id);
        stored_to_provider_account(&file.accounts[pos], index, default_identity)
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
        let folder_out = probe_account_with_store(&plugin, &dir, "0.0.0", &folder_probe, &store);
        assert_eq!(
            folder_out.account_id.as_deref(),
            Some(folder_account.id.as_str())
        );
        assert_eq!(
            folder_out.account_label.as_deref(),
            Some("work@example.com")
        );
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
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                discoverAccounts(ctx) {
                    return [
                        { configDir: " ~/.claude ", label: " Default " },
                        { configDir: " ~/.claude-other ", label: " Current " },
                        { configDir: "/work/.claude", label: "Work" },
                        { configDir: "/work/.claude/", label: "Duplicate" },
                        { configDir: "   " },
                        { configDir: "/extra" }
                    ];
                }
            };
            "#,
        );
        let mut stored = AccountsFile::default();
        stored.accounts.push(StoredAccount {
            id: "claude:stored".to_string(),
            provider_id: "claude".to_string(),
            kind: AccountKind::Folder,
            config_dir: Some("/work/.claude".to_string()),
            label: None,
            enabled: true,
            identity: None,
            fixture: None,
        });
        save_accounts_file(&dir, &stored).unwrap();

        let discovered = discover_accounts_with_env(&plugin, &dir, "0.0.0", |_| None);
        assert_eq!(discovered.len(), 2);
        assert_eq!(discovered[0].config_dir, "~/.claude-other");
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

        let overridden = capture_account(
            &plugin,
            &dir,
            "0.0.0",
            Some(" Explicit ".to_string()),
            &store,
        )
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
        folder_input.config_dir = Some("~/.claude-work".to_string());
        let folder = add_account(&plugin, &dir, &store, folder_input).unwrap();
        let mut vault_input = add_input("claude", "vault");
        vault_input.credentials = Some("vault-secret".to_string());
        let vault = add_account(&plugin, &dir, &store, vault_input).unwrap();

        assert_eq!(
            read_vault_secret("claude", &vault.id, &dir, &store)
                .unwrap()
                .as_deref(),
            Some("vault-secret")
        );
        assert!(read_vault_secret("codex", &vault.id, &dir, &store).is_err());
        assert!(read_vault_secret("claude", &folder.id, &dir, &store).is_err());
        assert!(read_vault_secret("claude", "claude:missing", &dir, &store).is_err());
        assert!(write_vault_secret("codex", &vault.id, "x", &dir, &store).is_err());
        assert!(write_vault_secret("claude", &folder.id, "x", &dir, &store).is_err());
        assert!(
            write_vault_secret(
                "claude",
                &vault.id,
                &"a".repeat(64 * 1024 + 1),
                &dir,
                &store
            )
            .is_err()
        );

        write_vault_secret("claude", &vault.id, "updated-secret", &dir, &store).unwrap();
        assert_eq!(
            store.get(&vault.id).unwrap().as_deref(),
            Some("updated-secret")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_config_dir_expands_home_unifies_separators_and_folds_case() {
        let home = Path::new("/home/me");
        assert_eq!(
            normalize_config_dir_with(" ~\\.claude-work\\ ", Some(home), false).as_deref(),
            Some("/home/me/.claude-work")
        );
        assert_eq!(
            normalize_config_dir_with("~/claude//a///b///", Some(home), false).as_deref(),
            Some("/home/me/claude/a/b")
        );
        assert_eq!(
            normalize_config_dir_with(
                " C:\\Users\\Me\\AppData\\Claude\\ ",
                Some(Path::new("C:\\Users\\Me")),
                true
            )
            .as_deref(),
            Some("c:/users/me/appdata/claude")
        );
        assert_eq!(normalize_config_dir_with("   ", Some(home), false), None);
        assert_eq!(
            normalize_config_dir_with("/", Some(home), false).as_deref(),
            Some("/")
        );
    }

    #[test]
    fn default_config_dirs_respect_provider_and_environment_overrides() {
        let home = Path::new("/home/me");
        let no_env = |_name: &str| None::<String>;
        assert_eq!(
            default_config_dirs_with("claude", Some(home), no_env, false),
            vec!["/home/me/.claude"]
        );
        assert_eq!(
            default_config_dirs_with(
                "claude",
                Some(home),
                |name| { (name == "CLAUDE_CONFIG_DIR").then(|| " /opt/Claude/ ".to_string()) },
                false
            ),
            vec!["/opt/Claude"]
        );
        let empty_env = |name: &str| (name == "CLAUDE_CONFIG_DIR").then(|| "   ".to_string());
        assert_eq!(
            default_config_dirs_with("claude", Some(home), empty_env, false),
            vec!["/home/me/.claude"]
        );
        assert_eq!(
            default_config_dirs_with("codex", Some(home), no_env, false),
            vec!["/home/me/.codex", "/home/me/.config/codex"]
        );
        assert_eq!(
            default_config_dirs_with(
                "codex",
                Some(home),
                |name| { (name == "CODEX_HOME").then(|| "/opt/codex".to_string()) },
                false
            ),
            vec!["/opt/codex"]
        );
        assert!(default_config_dirs_with("other", Some(home), no_env, false).is_empty());
    }

    #[test]
    fn folder_add_rejects_default_config_folder_and_normalized_duplicates() {
        let dir = temp_dir("folder-normalize");
        let store = MemorySecretStore::new();
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());

        let default_dir = provider_default_config_dirs("claude")
            .into_iter()
            .next()
            .expect("claude default dir");
        let mut default_input = add_input("claude", "folder");
        default_input.config_dir = Some(default_dir);
        let err = add_account(&plugin, &dir, &store, default_input).unwrap_err();
        assert_eq!(
            err,
            "The default config folder is already used by the current login."
        );

        let mut first_input = add_input("claude", "folder");
        first_input.config_dir = Some("~/.claude-work/".to_string());
        let first = add_account(&plugin, &dir, &store, first_input).unwrap();
        assert_eq!(first.display_label, "claude-work");

        let home = dirs::home_dir().expect("home dir");
        let mut slash_dup = add_input("claude", "folder");
        slash_dup.config_dir = Some(format!(
            "{}/.claude-work/",
            home.to_string_lossy().trim_end_matches('/')
        ));
        assert_eq!(
            add_account(&plugin, &dir, &store, slash_dup).unwrap_err(),
            "That folder is already added."
        );

        let mut backslash_dup = add_input("claude", "folder");
        backslash_dup.config_dir = Some("~\\.claude-work".to_string());
        assert_eq!(
            add_account(&plugin, &dir, &store, backslash_dup).unwrap_err(),
            "That folder is already added."
        );

        let codex_plugin = test_plugin("codex", "Codex", true, essential_plugin_js());
        let mut codex_default = add_input("codex", "folder");
        codex_default.config_dir = Some("~/.config/codex/".to_string());
        assert_eq!(
            add_account(&codex_plugin, &dir, &store, codex_default).unwrap_err(),
            "The default config folder is already used by the current login."
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pre_vault_validation_hook_can_reject_credentials() {
        let dir = temp_dir("validate-hook");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            globalThis.__openusage_plugin = {
                probe() { return { lines: [] }; },
                validateCredentials(ctx, text) {
                    if (text.indexOf("bad") >= 0) throw "Invalid credentials: bad token";
                    if (text.indexOf("false") >= 0) return false;
                    return true;
                }
            };
            "#,
        );

        let mut rejected = add_input("claude", "vault");
        rejected.credentials = Some("bad-secret".to_string());
        assert_eq!(
            add_account(&plugin, &dir, &store, rejected).unwrap_err(),
            "Invalid credentials: bad token"
        );

        let mut false_result = add_input("claude", "vault");
        false_result.credentials = Some("false-secret".to_string());
        assert_eq!(
            add_account(&plugin, &dir, &store, false_result).unwrap_err(),
            "Invalid credentials."
        );
        assert!(
            list_accounts(std::slice::from_ref(&plugin), &dir)
                .iter()
                .all(|account| account.kind == AccountKind::Default)
        );

        let mut accepted = add_input("claude", "vault");
        accepted.credentials = Some("good-secret".to_string());
        let account = add_account(&plugin, &dir, &store, accepted).unwrap();
        assert_eq!(account.kind, AccountKind::Vault);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn default_probe_syncs_only_matching_vaults_and_injects_ctx_metadata() {
        let dir = temp_dir("b1-sync");
        let store = MemorySecretStore::new();
        let plugin = test_plugin(
            "claude",
            "Claude",
            true,
            r#"
            var exportCalls = 0;
            globalThis.__openusage_plugin = {
                probe(ctx) {
                    if (ctx.account) {
                        return {
                            account: { key: ctx.account.identity && ctx.account.identity.key },
                            lines: [
                                {
                                    type: "text",
                                    label: "AccountContext",
                                    value: JSON.stringify({
                                        matchesDefault: ctx.account.matchesDefault,
                                        identity: ctx.account.identity,
                                        credentialsText: ctx.account.credentialsText
                                    })
                                }
                            ]
                        };
                    }
                    return {
                        account: { key: "shared-key", email: "shared@example.com" },
                        lines: [{ type: "text", label: "Plan", value: "Max" }]
                    };
                },
                exportDefaultCredentials(ctx) {
                    exportCalls += 1;
                    return { credentials: "fresh-live-compact" };
                }
            };
            "#,
        );

        let shared = add_vault_record(
            &plugin,
            &dir,
            &store,
            "stored-shared-secret".to_string(),
            Some(AccountIdentity {
                key: "shared-key".to_string(),
                email: Some("saved@example.com".to_string()),
                organization: Some("SavedOrg".to_string()),
            }),
            Some("Shared".to_string()),
        )
        .unwrap();
        let other = add_vault_record(
            &plugin,
            &dir,
            &store,
            "stored-other-secret".to_string(),
            Some(AccountIdentity {
                key: "other-key".to_string(),
                email: Some("other@example.com".to_string()),
                organization: None,
            }),
            Some("Other".to_string()),
        )
        .unwrap();

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert!(!listed[0].matches_default);
        assert!(!listed[1].matches_default);
        let default_out = probe_account_with_store(
            &plugin,
            &dir,
            "0.0.0",
            &ProbeAccount::from_provider_account(&listed[0]),
            &store,
        );
        assert_eq!(
            default_out
                .account_identity
                .as_ref()
                .map(|id| id.key.as_str()),
            Some("shared-key")
        );

        assert_eq!(
            load_secret(&store, &shared.id).unwrap().as_deref(),
            Some("fresh-live-compact")
        );
        assert_eq!(
            load_secret(&store, &other.id).unwrap().as_deref(),
            Some("stored-other-secret")
        );

        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert!(listed[1].matches_default);
        assert!(!listed[2].matches_default);

        // A matching vault probe receives identity + matchesDefault, keeps the
        // merged email/organization when the probe returns the same key only,
        // and refreshes matching vaults from live default credentials again.
        let shared_probe = ProbeAccount::from_provider_account(&listed[1]);
        assert!(shared_probe.matches_default);
        let shared_out = probe_account_with_store(&plugin, &dir, "0.0.0", &shared_probe, &store);
        let json: serde_json::Value = serde_json::to_value(&shared_out).expect("serialize output");
        let ctx_json: serde_json::Value =
            serde_json::from_str(json["lines"][0]["value"].as_str().expect("ctx line value"))
                .expect("ctx json");
        assert_eq!(ctx_json["matchesDefault"], true);
        assert_eq!(ctx_json["identity"]["key"], "shared-key");
        assert_eq!(ctx_json["identity"]["email"], "saved@example.com");
        assert_eq!(ctx_json["identity"]["organization"], "SavedOrg");
        assert_eq!(ctx_json["credentialsText"], "fresh-live-compact");
        assert_eq!(
            load_secret(&store, &other.id).unwrap().as_deref(),
            Some("stored-other-secret")
        );
        let listed = list_accounts(std::slice::from_ref(&plugin), &dir);
        assert_eq!(
            listed[1]
                .identity
                .as_ref()
                .and_then(|id| id.email.as_deref()),
            Some("saved@example.com")
        );

        // A matching vault probe also refreshes matching vaults from live creds.
        write_vault_secret("claude", &shared.id, "stale-after-default", &dir, &store).unwrap();
        let _ = probe_account_with_store(&plugin, &dir, "0.0.0", &shared_probe, &store);
        assert_eq!(
            load_secret(&store, &shared.id).unwrap().as_deref(),
            Some("fresh-live-compact")
        );
        let other_probe = ProbeAccount::from_provider_account(&listed[2]);
        let other_out = probe_account_with_store(&plugin, &dir, "0.0.0", &other_probe, &store);
        let json: serde_json::Value = serde_json::to_value(&other_out).expect("serialize output");
        let ctx_json: serde_json::Value =
            serde_json::from_str(json["lines"][0]["value"].as_str().expect("ctx line value"))
                .expect("ctx json");
        assert_eq!(ctx_json["matchesDefault"], false);
        assert_eq!(ctx_json["identity"]["key"], "other-key");
        assert_eq!(
            load_secret(&store, &other.id).unwrap().as_deref(),
            Some("stored-other-secret")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    struct LimitedSecretStore {
        values: Mutex<HashMap<String, String>>,
        max_utf16_units: usize,
    }

    impl LimitedSecretStore {
        fn new(max_utf16_units: usize) -> Self {
            Self {
                values: Mutex::new(HashMap::new()),
                max_utf16_units,
            }
        }

        fn keys(&self) -> Vec<String> {
            let mut keys: Vec<String> = self
                .values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .keys()
                .cloned()
                .collect();
            keys.sort();
            keys
        }
    }

    impl SecretStore for LimitedSecretStore {
        fn set(&self, account_id: &str, secret: &str) -> Result<(), String> {
            if secret.encode_utf16().count() > self.max_utf16_units {
                return Err("password exceeds store limit".to_string());
            }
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

    #[test]
    fn chunked_secret_storage_respects_windows_limit_and_cleans_up_chunks() {
        let dir = temp_dir("chunked");
        let store = LimitedSecretStore::new(1280);
        let plugin = test_plugin("codex", "Codex", true, essential_plugin_js());

        let large_payload = format!(
            "{{\"tokens\":{{\"access_token\":\"{}\",\"refresh_token\":\"{}\",\"account_id\":\"acct\"}}}}",
            "a".repeat(2300),
            "b".repeat(2100)
        );
        assert!(large_payload.len() > 4300);

        let mut input = add_input("codex", "vault");
        input.credentials = Some(large_payload.clone());
        let account = add_account(&plugin, &dir, &store, input).unwrap();

        assert_eq!(
            read_vault_secret("codex", &account.id, &dir, &store)
                .unwrap()
                .as_deref(),
            Some(large_payload.as_str())
        );
        let chunk_count: usize = large_payload.chars().collect::<Vec<_>>().chunks(1280).len();
        assert!(chunk_count > 1);
        let manifest = store.get(&account.id).unwrap().expect("manifest");
        assert!(manifest.starts_with("quackquota-split-v2:"));
        let parsed = parse_split_manifest(&manifest)
            .unwrap()
            .expect("split manifest");
        assert_eq!(parsed.count(), chunk_count);
        let generation = parsed.generation().expect("v2 generation");
        for index in 0..chunk_count {
            let chunk = store
                .get(&chunk_entry_id(&account.id, Some(generation), index))
                .unwrap()
                .expect("chunk exists");
            assert!(chunk.encode_utf16().count() <= 1280);
        }

        // Overwriting with a small secret removes all old chunks and stores direct.
        write_vault_secret("codex", &account.id, "small-secret", &dir, &store).unwrap();
        assert_eq!(
            read_vault_secret("codex", &account.id, &dir, &store)
                .unwrap()
                .as_deref(),
            Some("small-secret")
        );
        assert_eq!(
            store.get(&account.id).unwrap().as_deref(),
            Some("small-secret")
        );
        assert_eq!(store.keys(), vec![account.id.clone()]);

        // Overwrite back to a large secret, then delete removes manifest + chunks.
        write_vault_secret("codex", &account.id, &large_payload, &dir, &store).unwrap();
        assert!(store.keys().len() > 1);
        remove_account(&dir, &account.id, &store).unwrap();
        assert!(store.keys().is_empty());

        // Legacy unsplit entries remain readable.
        let mut legacy_input = add_input("codex", "vault");
        legacy_input.credentials = Some("legacy-small".to_string());
        let legacy = add_account(&plugin, &dir, &store, legacy_input).unwrap();
        store.set(&legacy.id, "legacy-direct-value").unwrap();
        assert_eq!(
            read_vault_secret("codex", &legacy.id, &dir, &store)
                .unwrap()
                .as_deref(),
            Some("legacy-direct-value")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_v1_split_secrets_remain_readable_and_are_cleaned_up() {
        let store = MemorySecretStore::new();
        let account_id = "codex:legacy-split";
        let chunks = ["a".repeat(1280), "b".repeat(700)];
        store
            .set(account_id, &format!("quackquota-split-v1:{}", chunks.len()))
            .unwrap();
        for (index, chunk) in chunks.iter().enumerate() {
            store
                .set(&format!("{}#{}", account_id, index), chunk)
                .unwrap();
        }
        let expected = chunks.concat();
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some(expected.as_str())
        );

        store_secret(&store, account_id, "small").unwrap();
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some("small")
        );
        assert_eq!(store.get(account_id).unwrap().as_deref(), Some("small"));
        assert!(!store.contains(&format!("{}#0", account_id)));
        assert!(!store.contains(&format!("{}#1", account_id)));
    }

    #[test]
    fn malformed_split_manifests_and_oversized_chunks_are_rejected() {
        let store = MemorySecretStore::new();
        let account_id = "codex:invalid-manifest";
        for manifest in [
            "quackquota-split-v2::1",
            "quackquota-split-v2:bad gen:1",
            "quackquota-split-v2:gen:0",
            "quackquota-split-v2:gen:1025",
            "quackquota-split-v2:gen:1:extra",
        ] {
            store.set(account_id, manifest).unwrap();
            assert!(load_secret(&store, account_id).is_err(), "{manifest}");
        }
        store.set(account_id, "quackquota-split-v2:gen:1").unwrap();
        store
            .set(&format!("{}#ggen#0", account_id), &"a".repeat(1281))
            .unwrap();
        assert!(load_secret(&store, account_id).is_err());
    }

    type SetFailurePredicate = Box<dyn Fn(&str) -> bool + Send>;

    struct FailingSecretStore {
        values: Mutex<HashMap<String, String>>,
        fail_set: Mutex<Option<SetFailurePredicate>>,
    }

    impl FailingSecretStore {
        fn new() -> Self {
            Self {
                values: Mutex::new(HashMap::new()),
                fail_set: Mutex::new(None),
            }
        }

        fn fail_set_when(&self, predicate: impl Fn(&str) -> bool + Send + 'static) {
            *self.fail_set.lock().unwrap_or_else(|p| p.into_inner()) = Some(Box::new(predicate));
        }

        fn clear_failure(&self) {
            *self.fail_set.lock().unwrap_or_else(|p| p.into_inner()) = None;
        }

        fn keys(&self) -> Vec<String> {
            let mut keys: Vec<String> = self
                .values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .keys()
                .cloned()
                .collect();
            keys.sort();
            keys
        }
    }

    impl SecretStore for FailingSecretStore {
        fn set(&self, account_id: &str, secret: &str) -> Result<(), String> {
            let should_fail = self
                .fail_set
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .as_ref()
                .is_some_and(|predicate| predicate(account_id));
            if should_fail {
                return Err("injected set failure".to_string());
            }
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

    #[test]
    fn split_secret_replacement_is_atomic_on_chunk_and_manifest_failure() {
        let store = FailingSecretStore::new();
        let account_id = "codex:atomic-split";
        let old_secret = format!("old-{}", "a".repeat(3000));
        let new_secret = format!("new-{}", "b".repeat(3500));
        store_secret(&store, account_id, &old_secret).unwrap();
        let old_manifest = store.get(account_id).unwrap().unwrap();
        assert!(old_manifest.starts_with("quackquota-split-v2:"));
        let old_keys = store.keys();
        assert!(old_keys.len() > 2);

        store.fail_set_when(|key| key.ends_with("#1"));
        let error = store_secret(&store, account_id, &new_secret).unwrap_err();
        assert!(error.contains("injected set failure"));
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some(old_secret.as_str())
        );
        assert_eq!(
            store.get(account_id).unwrap().as_deref(),
            Some(old_manifest.as_str())
        );
        assert_eq!(store.keys(), old_keys);

        store.fail_set_when(move |key| key == account_id);
        let error = store_secret(&store, account_id, &new_secret).unwrap_err();
        assert!(error.contains("injected set failure"));
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some(old_secret.as_str())
        );
        assert_eq!(store.keys(), old_keys);

        store.clear_failure();
        store_secret(&store, account_id, &new_secret).unwrap();
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some(new_secret.as_str())
        );
        let new_manifest = store.get(account_id).unwrap().unwrap();
        let parsed = parse_split_manifest(&new_manifest)
            .unwrap()
            .expect("new split manifest");
        let mut expected_keys = vec![account_id.to_string()];
        for index in 0..parsed.count() {
            expected_keys.push(chunk_entry_id(account_id, parsed.generation(), index));
        }
        expected_keys.sort();
        assert_eq!(store.keys(), expected_keys);
        for old_key in &old_keys {
            if old_key != account_id {
                assert!(
                    !expected_keys.contains(old_key),
                    "stale old chunk {old_key}"
                );
            }
        }
    }

    #[test]
    fn small_secret_replacement_failure_preserves_split_secret() {
        let store = FailingSecretStore::new();
        let account_id = "codex:atomic-small";
        let old_secret = format!("old-{}", "a".repeat(3000));
        store_secret(&store, account_id, &old_secret).unwrap();
        let old_keys = store.keys();

        store.fail_set_when(move |key| key == account_id);
        let error = store_secret(&store, account_id, "small-secret").unwrap_err();
        assert!(error.contains("injected set failure"));
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some(old_secret.as_str())
        );
        assert_eq!(store.keys(), old_keys);

        store.clear_failure();
        store_secret(&store, account_id, "small-secret").unwrap();
        assert_eq!(
            load_secret(&store, account_id).unwrap().as_deref(),
            Some("small-secret")
        );
        assert_eq!(store.keys(), vec![account_id.to_string()]);
    }

    struct BlockingSecretStore {
        values: Mutex<HashMap<String, String>>,
        active: std::sync::atomic::AtomicUsize,
        max_active: std::sync::atomic::AtomicUsize,
        first_set_started: Mutex<Option<std::sync::mpsc::Sender<()>>>,
        release: Mutex<bool>,
        release_cv: std::sync::Condvar,
    }

    impl BlockingSecretStore {
        fn new() -> (Self, std::sync::mpsc::Receiver<()>) {
            let (started_tx, started_rx) = std::sync::mpsc::channel();
            (
                Self {
                    values: Mutex::new(HashMap::new()),
                    active: std::sync::atomic::AtomicUsize::new(0),
                    max_active: std::sync::atomic::AtomicUsize::new(0),
                    first_set_started: Mutex::new(Some(started_tx)),
                    release: Mutex::new(false),
                    release_cv: std::sync::Condvar::new(),
                },
                started_rx,
            )
        }

        fn enter(&self) {
            let active = self
                .active
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            self.max_active
                .fetch_max(active, std::sync::atomic::Ordering::SeqCst);
        }

        fn leave(&self) {
            self.active
                .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        }

        fn release(&self) {
            *self.release.lock().unwrap_or_else(|p| p.into_inner()) = true;
            self.release_cv.notify_all();
        }

        fn keys(&self) -> Vec<String> {
            let mut keys: Vec<String> = self
                .values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .keys()
                .cloned()
                .collect();
            keys.sort();
            keys
        }
    }

    impl SecretStore for BlockingSecretStore {
        fn set(&self, account_id: &str, secret: &str) -> Result<(), String> {
            self.enter();
            let started = self
                .first_set_started
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take();
            if let Some(started) = started {
                let _ = started.send(());
                let mut release = self.release.lock().unwrap_or_else(|p| p.into_inner());
                while !*release {
                    release = self
                        .release_cv
                        .wait(release)
                        .unwrap_or_else(|p| p.into_inner());
                }
            }
            self.values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .insert(account_id.to_string(), secret.to_string());
            self.leave();
            Ok(())
        }

        fn get(&self, account_id: &str) -> Result<Option<String>, String> {
            self.enter();
            let value = self
                .values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .get(account_id)
                .cloned();
            self.leave();
            Ok(value)
        }

        fn delete(&self, account_id: &str) -> Result<(), String> {
            self.enter();
            self.values
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .remove(account_id);
            self.leave();
            Ok(())
        }
    }

    #[test]
    fn concurrent_secret_writes_serialize_per_account() {
        let account_id = format!("codex:concurrent-{}", Uuid::new_v4().simple());
        let secret_a = format!("alpha-{}", "a".repeat(3000));
        let secret_b = format!("beta-{}", "b".repeat(3200));
        let (store, started_rx) = BlockingSecretStore::new();
        let store = std::sync::Arc::new(store);

        let store_a = std::sync::Arc::clone(&store);
        let account_a = account_id.clone();
        let secret_a_thread = secret_a.clone();
        let writer_a =
            std::thread::spawn(move || store_secret(&*store_a, &account_a, &secret_a_thread));
        started_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("first write reached store while holding account lock");
        assert!(
            secret_lock_for(&account_id).try_lock().is_err(),
            "secret write must hold the per-account lock across store operations"
        );

        let store_b = std::sync::Arc::clone(&store);
        let account_b = account_id.clone();
        let secret_b_thread = secret_b.clone();
        let writer_b =
            std::thread::spawn(move || store_secret(&*store_b, &account_b, &secret_b_thread));

        store.release();
        writer_a.join().expect("writer a").unwrap();
        writer_b.join().expect("writer b").unwrap();
        assert_eq!(
            store.max_active.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "concurrent store calls overlapped"
        );
        assert_eq!(
            load_secret(&*store, &account_id).unwrap().as_deref(),
            Some(secret_b.as_str())
        );
        let manifest = store.get(&account_id).unwrap().unwrap();
        let parsed = parse_split_manifest(&manifest)
            .unwrap()
            .expect("split manifest");
        let mut expected_keys = vec![account_id.clone()];
        for index in 0..parsed.count() {
            expected_keys.push(chunk_entry_id(&account_id, parsed.generation(), index));
        }
        expected_keys.sort();
        assert_eq!(store.keys(), expected_keys);
    }

    #[test]
    fn identity_cache_evicts_least_recently_used_and_respects_cap() {
        let dir = temp_dir("identity-lru");
        let mut file = AccountsFile::default();
        for index in 0..MAX_IDENTITY_CACHE_ENTRIES {
            let map_key = format!("claude:key-{}", index);
            file.identity_cache.insert(
                map_key.clone(),
                AccountIdentity {
                    key: format!("identity-{}", index),
                    email: None,
                    organization: None,
                },
            );
            file.identity_cache_order.push(map_key);
        }
        save_accounts_file(&dir, &file).unwrap();

        let touched = get_cached_identity("claude", "key-0", &dir)
            .unwrap()
            .expect("cached identity");
        assert_eq!(touched.key, "identity-0");
        let after_touch = load_accounts_file(&dir);
        assert_eq!(
            after_touch.identity_cache_order.first().map(String::as_str),
            Some("claude:key-1")
        );
        assert_eq!(
            after_touch.identity_cache_order.last().map(String::as_str),
            Some("claude:key-0")
        );

        cache_identity(
            "claude",
            "key-new",
            AccountIdentity {
                key: "identity-new".to_string(),
                email: None,
                organization: None,
            },
            &dir,
        )
        .unwrap();
        let after_insert = load_accounts_file(&dir);
        assert_eq!(
            after_insert.identity_cache.len(),
            MAX_IDENTITY_CACHE_ENTRIES
        );
        assert_eq!(
            after_insert.identity_cache_order.len(),
            MAX_IDENTITY_CACHE_ENTRIES
        );
        assert!(!after_insert.identity_cache.contains_key("claude:key-1"));
        assert!(after_insert.identity_cache.contains_key("claude:key-0"));
        assert_eq!(
            after_insert
                .identity_cache
                .get("claude:key-new")
                .map(|identity| identity.key.as_str()),
            Some("identity-new")
        );
        assert_eq!(
            after_insert.identity_cache_order.last().map(String::as_str),
            Some("claude:key-new")
        );
        assert!(
            after_insert
                .identity_cache_order
                .iter()
                .all(|key| after_insert.identity_cache.contains_key(key))
        );

        cache_identity(
            "claude",
            "key-2",
            AccountIdentity {
                key: "identity-2-updated".to_string(),
                email: Some("updated@example.com".to_string()),
                organization: None,
            },
            &dir,
        )
        .unwrap();
        let after_update = load_accounts_file(&dir);
        assert_eq!(
            after_update.identity_cache.len(),
            MAX_IDENTITY_CACHE_ENTRIES
        );
        assert!(after_update.identity_cache.contains_key("claude:key-0"));
        assert_eq!(
            after_update
                .identity_cache
                .get("claude:key-2")
                .map(|identity| identity.key.as_str()),
            Some("identity-2-updated")
        );
        assert_eq!(
            after_update.identity_cache_order.last().map(String::as_str),
            Some("claude:key-2")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_identity_cache_without_order_rebuilds_and_persists() {
        let dir = temp_dir("identity-legacy");
        let legacy = r#"{
            "version": 1,
            "accounts": [],
            "defaultIdentities": {},
            "identityCache": {
                "claude:legacy-b": { "key": "identity-b", "email": "b@example.com" },
                "claude:legacy-a": { "key": "identity-a", "email": "a@example.com" }
            }
        }"#;
        std::fs::write(dir.join("accounts.json"), legacy).unwrap();

        let hit = get_cached_identity("claude", "legacy-a", &dir)
            .unwrap()
            .expect("legacy identity hit");
        assert_eq!(hit.key, "identity-a");
        let saved = load_accounts_file(&dir);
        assert_eq!(
            saved.identity_cache_order,
            vec!["claude:legacy-b".to_string(), "claude:legacy-a".to_string()]
        );
        assert_eq!(saved.identity_cache.len(), 2);

        assert!(
            get_cached_identity("claude", "legacy-missing", &dir)
                .unwrap()
                .is_none()
        );
        cache_identity(
            "claude",
            "legacy-c",
            AccountIdentity {
                key: "identity-c".to_string(),
                email: None,
                organization: None,
            },
            &dir,
        )
        .unwrap();
        let after = load_accounts_file(&dir);
        assert_eq!(after.identity_cache.len(), 3);
        assert_eq!(
            after.identity_cache_order.last().map(String::as_str),
            Some("claude:legacy-c")
        );
        assert_eq!(
            after
                .identity_cache
                .get("claude:legacy-a")
                .map(|identity| identity.key.as_str()),
            Some("identity-a")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chunk_split_is_lossless_for_multibyte_characters() {
        let payload = "é".repeat(2000);
        let chunks = split_secret_chunks(&payload);
        assert!(chunks.len() > 1);
        for chunk in &chunks {
            assert!(chunk.encode_utf16().count() <= 1280);
        }
        assert_eq!(chunks.concat(), payload);
        let emoji = "😀".repeat(1000);
        let chunks = split_secret_chunks(&emoji);
        for chunk in &chunks {
            assert!(chunk.encode_utf16().count() <= 1280);
        }
        assert_eq!(chunks.concat(), emoji);
    }

    #[test]
    fn third_fixture_account_has_distinct_label_and_output() {
        let dir = temp_dir("fixture-3");
        let store = MemorySecretStore::new();
        let plugin = test_plugin("claude", "Claude", true, essential_plugin_js());

        let mut third_input = add_input("claude", "fixture");
        third_input.fixture = Some("claude-test-3".to_string());
        let third = add_account(&plugin, &dir, &store, third_input).unwrap();
        assert_eq!(third.display_label, "Test account 3");
        assert_eq!(third.fixture.as_deref(), Some("claude-test-3"));

        let first_out = probe_account_with_store(
            &plugin,
            &dir,
            "0.0.0",
            &ProbeAccount {
                id: "claude:first".to_string(),
                provider_id: "claude".to_string(),
                kind: AccountKind::Fixture,
                display_label: "Test account".to_string(),
                config_dir: None,
                credentials_text: None,
                fixture: Some("claude".to_string()),
                identity: None,
                matches_default: false,
            },
            &store,
        );
        let third_probe = ProbeAccount {
            id: third.id.clone(),
            provider_id: "claude".to_string(),
            kind: AccountKind::Fixture,
            display_label: third.display_label.clone(),
            config_dir: None,
            credentials_text: None,
            fixture: third.fixture.clone(),
            identity: None,
            matches_default: false,
        };
        let third_out = probe_account_with_store(&plugin, &dir, "0.0.0", &third_probe, &store);
        assert_eq!(
            third_out
                .account_identity
                .as_ref()
                .map(|id| id.key.as_str()),
            Some("fixture:claude-test-3")
        );
        let first_session = match &first_out.lines[0] {
            MetricLine::Progress { used, .. } => *used,
            other => panic!("unexpected line: {:?}", other),
        };
        let third_session = match &third_out.lines[0] {
            MetricLine::Progress { used, .. } => *used,
            other => panic!("unexpected line: {:?}", other),
        };
        assert_ne!(first_session, third_session);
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
