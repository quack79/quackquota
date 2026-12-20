pub(crate) mod cache;
mod server;

#[cfg(target_os = "windows")]
pub use cache::enabled_plugin_ids;
pub use cache::{
    cache_successful_output, cached_snapshots, flush_cache, init, remove_account,
    CachedPluginSnapshot,
};
pub use server::start_server;
