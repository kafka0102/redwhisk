//! OpenCode 本机配置与模型探测（`~/.config/opencode/opencode.json`、`~/.cache/opencode/models.json`、`opencode models`）。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::agent::command_lookup_process::output_with_timeout;
use crate::agent::provider_spawn::{build_provider_command, program_from_command_snapshot};
use crate::types::agent_session_stream::{AgentModel, ModelCostTier};

const OPENCODE_CLI_TIMEOUT: Duration = Duration::from_secs(4);
const OPENCODE_CACHE_TTL: Duration = Duration::from_secs(120);

#[derive(Clone)]
struct CachedModels {
    fetched_at: Instant,
    models: Vec<String>,
}

type ModelCache = Mutex<HashMap<String, CachedModels>>;

fn global_cache() -> &'static ModelCache {
    static CACHE: OnceLock<ModelCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 解析 `~/.config/opencode/opencode.json` 的当前默认模型。
///
/// 兼容 `"model": "provider/id"` 与 `"model": { "providerID": "...", "model": "..." }`。
pub fn read_configured_model_from_home(home_dir: &Path) -> Option<String> {
    let content = fs::read_to_string(opencode_config_path(home_dir)).ok()?;
    parse_configured_model(&content)
}

pub(crate) fn parse_configured_model(content: &str) -> Option<String> {
    let root: Value = serde_json::from_str(content).ok()?;
    let model = root.get("model")?;
    if let Some(raw) = model.as_str() {
        let trimmed = raw.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    let obj = model.as_object()?;
    let model_id = obj
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let provider_id = obj
        .get("providerID")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match provider_id {
        Some(provider) => Some(format!("{provider}/{model_id}")),
        None => Some(model_id.to_string()),
    }
}

/// 列出 OpenCode 可用模型（带进程内 TTL 缓存，`force_refresh` 穿透）。
pub fn list_opencode_models(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
) -> Vec<AgentModel> {
    list_opencode_models_with_cache_and_runner(
        home_dir,
        command,
        force_refresh,
        global_cache(),
        run_opencode_models_cli,
    )
}

fn list_opencode_models_with_cache_and_runner<F>(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
    cache: &ModelCache,
    runner: F,
) -> Vec<AgentModel>
where
    F: FnOnce(&str) -> Result<String, String>,
{
    let program = resolve_opencode_program(command);
    let cache_key = format!("{}::{program}", home_dir.display());
    let configured_model = read_configured_model_from_home(home_dir);
    let cost_map = read_models_cost_map_from_home(home_dir);

    let cached_ids = if !force_refresh {
        read_fresh_cache(cache, &cache_key)
    } else {
        None
    };

    let model_ids = match cached_ids {
        Some(ids) => ids,
        None => match runner(&program) {
            Ok(stdout) => {
                let parsed = parse_opencode_models_output(&stdout);
                if !parsed.is_empty() {
                    write_cache(cache, &cache_key, &parsed);
                }
                parsed
            }
            Err(_) => Vec::new(),
        },
    };

    if model_ids.is_empty() {
        return configured_model
            .map(|id| {
                let cost_tier = resolve_cost_tier(&id, &cost_map);
                vec![AgentModel {
                    model_id: id,
                    wire_model: None,
                    display_name: None,
                    is_default: Some(true),
                    default_reasoning_effort: None,
                    supported_reasoning_efforts: Vec::new(),
                    supports_reasoning_effort: None,
                    cost_tier,
                }]
            })
            .unwrap_or_default();
    }

    let has_configured_match = configured_model
        .as_deref()
        .is_some_and(|configured| model_ids.iter().any(|id| id == configured));

    model_ids
        .into_iter()
        .enumerate()
        .map(|(index, id)| {
            let is_default = if has_configured_match {
                configured_model.as_deref() == Some(id.as_str())
            } else {
                index == 0
            };
            let cost_tier = resolve_cost_tier(&id, &cost_map);
            AgentModel {
                model_id: id,
                wire_model: None,
                display_name: None,
                is_default: Some(is_default),
                default_reasoning_effort: None,
                supported_reasoning_efforts: Vec::new(),
                supports_reasoning_effort: None,
                cost_tier,
            }
        })
        .collect()
}

fn resolve_opencode_program(command: &str) -> String {
    let program = program_from_command_snapshot(command);
    if program.is_empty() {
        "opencode".to_string()
    } else {
        program.to_string()
    }
}

fn run_opencode_models_cli(program: &str) -> Result<String, String> {
    #[cfg(test)]
    if Path::new(program).components().count() <= 1 {
        return Err("bare opencode binary probe disabled in unit tests".to_string());
    }
    let args = vec!["models".to_string()];
    let cmd = build_provider_command(program, &args);
    let output =
        output_with_timeout(cmd, OPENCODE_CLI_TIMEOUT).map_err(|err| format!("{err:?}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn read_fresh_cache(cache: &ModelCache, key: &str) -> Option<Vec<String>> {
    let guard = cache.lock().ok()?;
    let entry = guard.get(key)?;
    if entry.fetched_at.elapsed() < OPENCODE_CACHE_TTL {
        Some(entry.models.clone())
    } else {
        None
    }
}

fn write_cache(cache: &ModelCache, key: &str, models: &[String]) {
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            key.to_string(),
            CachedModels {
                fetched_at: Instant::now(),
                models: models.to_vec(),
            },
        );
    }
}

pub(crate) fn parse_opencode_models_output(stdout: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.contains(char::is_whitespace) {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn opencode_config_path(home_dir: &Path) -> PathBuf {
    home_dir
        .join(".config")
        .join("opencode")
        .join("opencode.json")
}

fn opencode_models_cache_path(home_dir: &Path) -> PathBuf {
    home_dir.join(".cache").join("opencode").join("models.json")
}

fn read_models_cost_map_from_home(home_dir: &Path) -> HashMap<String, ModelCostTier> {
    let Ok(content) = fs::read_to_string(opencode_models_cache_path(home_dir)) else {
        return HashMap::new();
    };
    parse_models_cost_map(&content)
}

fn parse_models_cost_map(content: &str) -> HashMap<String, ModelCostTier> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(content) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    for (provider_id, provider_val) in root {
        let Some(models_obj) = provider_val.get("models").and_then(Value::as_object) else {
            continue;
        };
        for (model_id, model_val) in models_obj {
            if let Some(tier) = cost_tier_from_value(model_val.get("cost")) {
                map.insert(format!("{provider_id}/{model_id}"), tier);
            }
        }
    }
    map
}

fn cost_tier_from_value(cost: Option<&Value>) -> Option<ModelCostTier> {
    let obj = cost?.as_object()?;
    let input = obj.get("input").and_then(Value::as_f64);
    let output = obj.get("output").and_then(Value::as_f64);
    match (input, output) {
        (Some(i), Some(o)) if i == 0.0 && o == 0.0 => Some(ModelCostTier::Free),
        (Some(i), _) if i > 0.0 => Some(ModelCostTier::Paid),
        (_, Some(o)) if o > 0.0 => Some(ModelCostTier::Paid),
        _ => None,
    }
}

fn resolve_cost_tier(
    model_id: &str,
    cost_map: &HashMap<String, ModelCostTier>,
) -> Option<ModelCostTier> {
    if let Some(tier) = cost_map.get(model_id).copied() {
        return Some(tier);
    }
    if model_id.ends_with("-free") {
        Some(ModelCostTier::Free)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tempfile::tempdir;

    fn write_opencode_config(home: &Path, json: &str) {
        let dir = home.join(".config").join("opencode");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("opencode.json"), json).unwrap();
    }

    fn write_opencode_models_cache(home: &Path, json: &str) {
        let dir = home.join(".cache").join("opencode");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("models.json"), json).unwrap();
    }

    #[test]
    fn opencode_models_parser_marks_free_paid_and_configured_default() {
        let dir = tempdir().unwrap();
        write_opencode_config(dir.path(), r#"{"model":"anthropic/claude-sonnet-4"}"#);
        write_opencode_models_cache(
            dir.path(),
            r#"{
                "opencode": {
                    "models": {
                        "glm-5-free": { "cost": { "input": 0, "output": 0 } }
                    }
                },
                "anthropic": {
                    "models": {
                        "claude-sonnet-4": { "cost": { "input": 3, "output": 15 } }
                    }
                }
            }"#,
        );

        let cache = ModelCache::default();
        let models = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            true,
            &cache,
            |_| Ok("opencode/glm-5-free\nanthropic/claude-sonnet-4\n".to_string()),
        );

        assert_eq!(models.len(), 2);
        // 不置顶：保留原顺序
        assert_eq!(models[0].model_id, "opencode/glm-5-free");
        assert_eq!(models[0].is_default, Some(false));
        assert_eq!(models[0].cost_tier, Some(ModelCostTier::Free));
        assert_eq!(models[1].model_id, "anthropic/claude-sonnet-4");
        assert_eq!(models[1].is_default, Some(true));
        assert_eq!(models[1].cost_tier, Some(ModelCostTier::Paid));
    }

    #[test]
    fn opencode_json_parses_object_provider_and_model() {
        let dir = tempdir().unwrap();
        write_opencode_config(
            dir.path(),
            r#"{"model":{"providerID":"anthropic","model":"claude-opus-4"}}"#,
        );
        assert_eq!(
            read_configured_model_from_home(dir.path()).as_deref(),
            Some("anthropic/claude-opus-4")
        );
    }

    #[test]
    fn opencode_models_cache_hits_unless_force_refresh() {
        let dir = tempdir().unwrap();
        let cache = ModelCache::default();
        let calls = AtomicUsize::new(0);

        let first = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            false,
            &cache,
            |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("openai/gpt-5\n".to_string())
            },
        );
        let second = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            false,
            &cache,
            |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("openai/gpt-5-mini\n".to_string())
            },
        );
        let refreshed = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            true,
            &cache,
            |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("openai/gpt-5-mini\n".to_string())
            },
        );

        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(first[0].model_id, "openai/gpt-5");
        assert_eq!(second[0].model_id, "openai/gpt-5");
        assert_eq!(refreshed[0].model_id, "openai/gpt-5-mini");
    }

    #[test]
    fn opencode_models_falls_back_to_configured_model_when_cli_fails() {
        let dir = tempdir().unwrap();
        write_opencode_config(dir.path(), r#"{"model":"opencode/big-pickle-free"}"#);
        let cache = ModelCache::default();

        let models = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            false,
            &cache,
            |_| Err("opencode cli missing".to_string()),
        );

        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_id, "opencode/big-pickle-free");
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(models[0].cost_tier, Some(ModelCostTier::Free));
    }

    #[test]
    fn opencode_models_returns_empty_when_cli_fails_and_no_config() {
        let dir = tempdir().unwrap();
        let cache = ModelCache::default();

        let models = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            false,
            &cache,
            |_| Err("timeout".to_string()),
        );

        assert!(models.is_empty());
    }

    #[test]
    fn opencode_models_marks_first_item_default_when_no_configured_model() {
        let dir = tempdir().unwrap();
        let cache = ModelCache::default();

        let models = list_opencode_models_with_cache_and_runner(
            dir.path(),
            "opencode",
            false,
            &cache,
            |_| Ok("provider/first-free\nprovider/second\n".to_string()),
        );

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(models[0].cost_tier, Some(ModelCostTier::Free));
        assert_eq!(models[1].is_default, Some(false));
        assert_eq!(models[1].cost_tier, None);
    }
}
