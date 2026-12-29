//! Antigravity 模型目录探测（`agy models` CLI 输出解析、归组、单飞缓存与回退）。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::agent::antigravity_config;
use crate::agent::command_lookup_process::output_with_timeout;
use crate::agent::provider_descriptor::ModelCatalogFetch;
use crate::agent::provider_spawn::{build_provider_command, program_from_command_snapshot};
use crate::types::agent_session_stream::AgentModel;

#[path = "antigravity_model_catalog_parser.rs"]
mod parser;
use parser::parse_antigravity_models_output;

const ANTIGRAVITY_CLI_TIMEOUT: Duration = Duration::from_secs(15);
const ANTIGRAVITY_CACHE_TTL: Duration = Duration::from_secs(300);
const ANTIGRAVITY_FAILURE_CACHE_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ParsedAntigravityModel {
    pub(super) model_id: String,
    pub(super) display_name: Option<String>,
    pub(super) default_reasoning_effort: Option<String>,
    pub(super) supported_reasoning_efforts: Vec<String>,
    pub(super) variant_ids: Vec<String>,
    pub(super) variant_labels: Vec<String>,
}

#[derive(Default)]
struct CacheEntry {
    models: Option<Vec<ParsedAntigravityModel>>,
    fetched_at: Option<Instant>,
    last_failed_at: Option<Instant>,
}

#[derive(Default)]
struct AntigravityModelCache {
    entries: Mutex<HashMap<String, CacheEntry>>,
    probe_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl AntigravityModelCache {
    fn probe_lock_for(&self, key: &str) -> Arc<Mutex<()>> {
        let mut locks = self
            .probe_locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Arc::clone(
            locks
                .entry(key.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn read_fresh_success(&self, key: &str) -> Option<Vec<ParsedAntigravityModel>> {
        let guard = self.entries.lock().ok()?;
        let entry = guard.get(key)?;
        let fetched_at = entry.fetched_at?;
        if fetched_at.elapsed() < ANTIGRAVITY_CACHE_TTL {
            entry.models.clone().filter(|models| !models.is_empty())
        } else {
            None
        }
    }

    fn read_fresh_failure(&self, key: &str) -> bool {
        let Ok(guard) = self.entries.lock() else {
            return false;
        };
        let Some(entry) = guard.get(key) else {
            return false;
        };
        entry
            .last_failed_at
            .is_some_and(|failed_at| failed_at.elapsed() < ANTIGRAVITY_FAILURE_CACHE_TTL)
    }

    fn read_any_models(&self, key: &str) -> Option<Vec<ParsedAntigravityModel>> {
        let guard = self.entries.lock().ok()?;
        guard
            .get(key)?
            .models
            .clone()
            .filter(|models| !models.is_empty())
    }

    fn write_success(&self, key: &str, models: Vec<ParsedAntigravityModel>) {
        if let Ok(mut guard) = self.entries.lock() {
            let entry = guard.entry(key.to_string()).or_default();
            entry.models = Some(models);
            entry.fetched_at = Some(Instant::now());
            entry.last_failed_at = None;
        }
    }

    fn write_failure(&self, key: &str) {
        if let Ok(mut guard) = self.entries.lock() {
            let entry = guard.entry(key.to_string()).or_default();
            entry.last_failed_at = Some(Instant::now());
        }
    }
}

fn global_cache() -> &'static AntigravityModelCache {
    static CACHE: OnceLock<AntigravityModelCache> = OnceLock::new();
    CACHE.get_or_init(AntigravityModelCache::default)
}

/// 列出 Antigravity 可用模型及回退标记（带进程内 TTL 缓存与 per-key 单飞锁，`force_refresh` 穿透）。
pub fn list_antigravity_models_with_status(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
) -> ModelCatalogFetch {
    list_antigravity_models_status_with_cache_and_runner(
        home_dir,
        command,
        force_refresh,
        global_cache(),
        run_antigravity_models_cli,
    )
}

/// 列出 Antigravity 可用模型（带进程内 TTL 缓存与 per-key 单飞锁，`force_refresh` 穿透）。
pub fn list_antigravity_models(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
) -> Vec<AgentModel> {
    list_antigravity_models_with_status(home_dir, command, force_refresh).models
}

/// 无子进程热路径版本：复用最近一次成功探测结果（不判 TTL），冷缓存直接回退内置目录。
pub fn list_antigravity_models_cached_or_fallback(
    home_dir: &Path,
    command: &str,
) -> Vec<AgentModel> {
    list_antigravity_models_cached_or_fallback_with_cache(home_dir, command, global_cache())
}

fn list_antigravity_models_cached_or_fallback_with_cache(
    home_dir: &Path,
    command: &str,
    cache: &AntigravityModelCache,
) -> Vec<AgentModel> {
    let program = resolve_antigravity_program(command);
    let key = cache_key(home_dir, &program);
    if let Some(cached) = cache.read_any_models(&key) {
        return materialize_models_with_settings(home_dir, &cached);
    }
    antigravity_config::resolve_models(Some(home_dir), None)
}

fn stale_or_fallback_models(
    home_dir: &Path,
    key: &str,
    cache: &AntigravityModelCache,
) -> ModelCatalogFetch {
    if let Some(stale) = cache.read_any_models(key) {
        return ModelCatalogFetch {
            models: materialize_models_with_settings(home_dir, &stale),
            is_fallback: false,
        };
    }
    ModelCatalogFetch {
        models: antigravity_config::resolve_models(Some(home_dir), None),
        is_fallback: true,
    }
}

fn list_antigravity_models_status_with_cache_and_runner<F>(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
    cache: &AntigravityModelCache,
    runner: F,
) -> ModelCatalogFetch
where
    F: FnOnce(&str) -> Result<String, String>,
{
    let program = resolve_antigravity_program(command);
    let key = cache_key(home_dir, &program);

    if !force_refresh {
        if let Some(models) = cache.read_fresh_success(&key) {
            return ModelCatalogFetch {
                models: materialize_models_with_settings(home_dir, &models),
                is_fallback: false,
            };
        }
        if cache.read_fresh_failure(&key) {
            return stale_or_fallback_models(home_dir, &key, cache);
        }
    }

    // 锁顺序严格为 probe_lock -> entries，且释放 probe_locks map 锁后再等待单飞锁。
    let probe_lock = cache.probe_lock_for(&key);
    let _probe_guard = probe_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if !force_refresh {
        if let Some(models) = cache.read_fresh_success(&key) {
            return ModelCatalogFetch {
                models: materialize_models_with_settings(home_dir, &models),
                is_fallback: false,
            };
        }
        if cache.read_fresh_failure(&key) {
            return stale_or_fallback_models(home_dir, &key, cache);
        }
    }

    match runner(&program) {
        Ok(stdout) => {
            let parsed = parse_antigravity_models_output(&stdout);
            if !parsed.is_empty() {
                cache.write_success(&key, parsed.clone());
                return ModelCatalogFetch {
                    models: materialize_models_with_settings(home_dir, &parsed),
                    is_fallback: false,
                };
            }
            cache.write_failure(&key);
        }
        Err(_) => {
            cache.write_failure(&key);
        }
    }

    stale_or_fallback_models(home_dir, &key, cache)
}

#[cfg(test)]
fn list_antigravity_models_with_cache_and_runner<F>(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
    cache: &AntigravityModelCache,
    runner: F,
) -> Vec<AgentModel>
where
    F: FnOnce(&str) -> Result<String, String>,
{
    list_antigravity_models_status_with_cache_and_runner(
        home_dir,
        command,
        force_refresh,
        cache,
        runner,
    )
    .models
}

fn cache_key(home_dir: &Path, program: &str) -> String {
    format!("{}::{program}", home_dir.display())
}

fn resolve_antigravity_program(command: &str) -> String {
    let program = program_from_command_snapshot(command);
    if program.is_empty() {
        "agy".to_string()
    } else {
        program.to_string()
    }
}

fn run_antigravity_models_cli(program: &str) -> Result<String, String> {
    #[cfg(test)]
    if Path::new(program).components().count() <= 1 {
        return Err("bare agy binary probe disabled in unit tests".to_string());
    }
    let args = vec!["models".to_string()];
    let cmd = build_provider_command(program, &args);
    let output =
        output_with_timeout(cmd, ANTIGRAVITY_CLI_TIMEOUT).map_err(|err| format!("{err:?}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn materialize_models_with_settings(
    home_dir: &Path,
    parsed: &[ParsedAntigravityModel],
) -> Vec<AgentModel> {
    let settings = antigravity_config::read_settings_from_home(home_dir);
    let selected = settings
        .as_ref()
        .and_then(|snapshot| snapshot.model.as_deref())
        .map(|raw| resolve_selected_id_against_parsed(raw, parsed));
    let mut models: Vec<AgentModel> = parsed
        .iter()
        .map(|entry| {
            let has_efforts = !entry.supported_reasoning_efforts.is_empty();
            AgentModel {
                model_id: entry.model_id.clone(),
                wire_model: None,
                display_name: entry.display_name.clone(),
                is_default: None,
                default_reasoning_effort: if has_efforts {
                    entry.default_reasoning_effort.clone()
                } else {
                    None
                },
                supported_reasoning_efforts: entry.supported_reasoning_efforts.clone(),
                supports_reasoning_effort: Some(has_efforts),
                cost_tier: None,
            }
        })
        .collect();
    antigravity_config::mark_selected(&mut models, selected.as_deref());
    antigravity_config::apply_configured_default_effort(
        &mut models,
        settings
            .as_ref()
            .and_then(|snapshot| snapshot.effort.as_deref()),
    );
    models
}

fn resolve_selected_id_against_parsed(raw: &str, parsed: &[ParsedAntigravityModel]) -> String {
    let trimmed = raw.trim();
    if let Some(entry) = parsed.iter().find(|entry| entry.model_id == trimmed) {
        return entry.model_id.clone();
    }
    if let Some(entry) = parsed.iter().find(|entry| {
        entry
            .variant_ids
            .iter()
            .any(|variant| variant.eq_ignore_ascii_case(trimmed))
    }) {
        return entry.model_id.clone();
    }
    if let Some(entry) = parsed.iter().find(|entry| {
        entry
            .variant_labels
            .iter()
            .any(|label| label.eq_ignore_ascii_case(trimmed))
    }) {
        return entry.model_id.clone();
    }
    let stripped = antigravity_config::strip_trailing_effort_suffix(trimmed);
    if let Some(entry) = parsed.iter().find(|entry| {
        entry
            .display_name
            .as_deref()
            .is_some_and(|display| display.eq_ignore_ascii_case(stripped))
    }) {
        return entry.model_id.clone();
    }
    trimmed.to_string()
}

#[cfg(test)]
#[path = "antigravity_model_catalog_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "antigravity_model_catalog_status_tests.rs"]
mod status_tests;
