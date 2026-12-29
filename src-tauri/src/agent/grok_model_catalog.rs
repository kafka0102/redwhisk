//! Grok 模型目录探测（`~/.grok/config.toml` 别名表 + `grok models` CLI 输出解析与缓存）。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::agent::command_lookup_process::output_with_timeout;
use crate::agent::grok_config;
use crate::agent::provider_spawn::{build_provider_command, program_from_command_snapshot};
use crate::types::agent_session_stream::AgentModel;

const GROK_CLI_TIMEOUT: Duration = Duration::from_secs(4);
const GROK_CACHE_TTL: Duration = Duration::from_secs(120);

#[derive(Clone)]
struct ParsedCliModel {
    id: String,
    is_cli_default: bool,
}

#[derive(Clone)]
struct CachedGrokModels {
    fetched_at: Instant,
    models: Vec<ParsedCliModel>,
}

type GrokModelCache = Mutex<HashMap<String, CachedGrokModels>>;

fn global_cache() -> &'static GrokModelCache {
    static CACHE: OnceLock<GrokModelCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 列出 Grok 可用模型：优先读取 `[model.<alias>]` + `[models].default`，无别名表时查询 `grok models`。
pub fn list_grok_models(home_dir: &Path, command: &str, force_refresh: bool) -> Vec<AgentModel> {
    list_grok_models_with_cache_and_runner(
        home_dir,
        command,
        force_refresh,
        global_cache(),
        run_grok_models_cli,
    )
}

fn list_grok_models_with_cache_and_runner<F>(
    home_dir: &Path,
    command: &str,
    force_refresh: bool,
    cache: &GrokModelCache,
    runner: F,
) -> Vec<AgentModel>
where
    F: FnOnce(&str) -> Result<String, String>,
{
    let aliases = grok_config::read_model_aliases_from_home(home_dir);
    let configured_default = grok_config::read_default_model_from_home(home_dir);
    if !aliases.is_empty() {
        return aliases
            .into_iter()
            .map(|alias| {
                let is_default = configured_default.as_deref() == Some(alias.alias.as_str());
                let wire_model = alias.wire_model.filter(|wire| wire != &alias.alias);
                AgentModel {
                    model_id: alias.alias,
                    wire_model,
                    display_name: None,
                    is_default: Some(is_default),
                    default_reasoning_effort: None,
                    supported_reasoning_efforts: Vec::new(),
                    supports_reasoning_effort: None,
                    cost_tier: None,
                }
            })
            .collect();
    }

    let program = resolve_grok_program(command);
    let cache_key = format!("{}::{program}", home_dir.display());
    let cached = if !force_refresh {
        read_fresh_cache(cache, &cache_key)
    } else {
        None
    };

    let cli_models = match cached {
        Some(models) => models,
        None => match runner(&program) {
            Ok(stdout) => {
                let parsed = parse_grok_models_output(&stdout);
                if !parsed.is_empty() {
                    write_cache(cache, &cache_key, &parsed);
                }
                parsed
            }
            Err(_) => Vec::new(),
        },
    };

    if cli_models.is_empty() {
        return configured_default
            .map(|model| {
                vec![AgentModel {
                    model_id: model.clone(),
                    wire_model: None,
                    display_name: Some(model),
                    is_default: Some(true),
                    default_reasoning_effort: None,
                    supported_reasoning_efforts: Vec::new(),
                    supports_reasoning_effort: None,
                    cost_tier: None,
                }]
            })
            .unwrap_or_default();
    }

    let configured_match = configured_default
        .as_deref()
        .is_some_and(|def| cli_models.iter().any(|entry| entry.id == def));
    let has_cli_default = cli_models.iter().any(|entry| entry.is_cli_default);

    cli_models
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let is_default = if configured_match {
                configured_default.as_deref() == Some(entry.id.as_str())
            } else if has_cli_default {
                entry.is_cli_default
            } else {
                index == 0
            };
            AgentModel {
                model_id: entry.id,
                wire_model: None,
                display_name: None,
                is_default: Some(is_default),
                default_reasoning_effort: None,
                supported_reasoning_efforts: Vec::new(),
                supports_reasoning_effort: None,
                cost_tier: None,
            }
        })
        .collect()
}

fn resolve_grok_program(command: &str) -> String {
    let program = program_from_command_snapshot(command);
    if program.is_empty() {
        "grok".to_string()
    } else {
        program.to_string()
    }
}

fn run_grok_models_cli(program: &str) -> Result<String, String> {
    #[cfg(test)]
    if Path::new(program).components().count() <= 1 {
        return Err("bare grok binary probe disabled in unit tests".to_string());
    }
    let args = vec!["models".to_string()];
    let cmd = build_provider_command(program, &args);
    let output = output_with_timeout(cmd, GROK_CLI_TIMEOUT).map_err(|err| format!("{err:?}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn read_fresh_cache(cache: &GrokModelCache, key: &str) -> Option<Vec<ParsedCliModel>> {
    let guard = cache.lock().ok()?;
    let entry = guard.get(key)?;
    if entry.fetched_at.elapsed() < GROK_CACHE_TTL {
        Some(entry.models.clone())
    } else {
        None
    }
}

fn write_cache(cache: &GrokModelCache, key: &str, models: &[ParsedCliModel]) {
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            key.to_string(),
            CachedGrokModels {
                fetched_at: Instant::now(),
                models: models.to_vec(),
            },
        );
    }
}

fn parse_grok_models_output(stdout: &str) -> Vec<ParsedCliModel> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        let parsed = if let Some(rest) = trimmed.strip_prefix("* ") {
            let rest = rest.trim();
            if let Some(id) = rest.strip_suffix("(default)") {
                Some((id.trim(), true))
            } else {
                Some((rest, false))
            }
        } else {
            trimmed.strip_prefix("- ").map(|rest| (rest.trim(), false))
        };

        let Some((id, is_cli_default)) = parsed else {
            continue;
        };
        if id.is_empty() || id.contains(char::is_whitespace) {
            continue;
        }
        if seen.insert(id.to_string()) {
            out.push(ParsedCliModel {
                id: id.to_string(),
                is_cli_default,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tempfile::tempdir;

    fn write_grok_config(home: &Path, toml: &str) {
        let dir = home.join(".grok");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.toml"), toml).unwrap();
    }

    #[test]
    fn grok_catalog_parses_cli_models_and_default_marker() {
        let dir = tempdir().unwrap();
        let cache = GrokModelCache::default();
        let models =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                Ok("Available models:\n  * grok-4.7 (default)\n  - grok-4-fast\n".to_string())
            });

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].model_id, "grok-4.7");
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(models[1].model_id, "grok-4-fast");
        assert_eq!(models[1].is_default, Some(false));
    }

    #[test]
    fn grok_catalog_prefers_aliases_over_cli_runner() {
        let dir = tempdir().unwrap();
        write_grok_config(
            dir.path(),
            "[model.my-grok]\nmodel = \"grok-4.7\"\n\n[models]\ndefault = \"my-grok\"\n",
        );
        let cache = GrokModelCache::default();
        let calls = AtomicUsize::new(0);

        let models =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("- grok-other\n".to_string())
            });

        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_id, "my-grok");
        assert_eq!(models[0].wire_model.as_deref(), Some("grok-4.7"));
        assert_eq!(models[0].is_default, Some(true));
    }

    #[test]
    fn grok_catalog_prefers_config_default_over_cli_default_marker() {
        let dir = tempdir().unwrap();
        write_grok_config(dir.path(), "[models]\ndefault = \"grok-4-fast\"\n");
        let cache = GrokModelCache::default();

        let models =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                Ok("* grok-4.7 (default)\n- grok-4-fast\n".to_string())
            });

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].model_id, "grok-4.7");
        assert_eq!(models[0].is_default, Some(false));
        assert_eq!(models[1].model_id, "grok-4-fast");
        assert_eq!(models[1].is_default, Some(true));
    }

    #[test]
    fn grok_catalog_marks_first_item_when_neither_config_nor_cli_default_present() {
        let dir = tempdir().unwrap();
        let cache = GrokModelCache::default();

        let models =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                Ok("- grok-alpha\n- grok-beta\n".to_string())
            });

        assert_eq!(models.len(), 2);
        assert_eq!(models[0].is_default, Some(true));
        assert_eq!(models[1].is_default, Some(false));
    }

    #[test]
    fn grok_catalog_cache_hits_unless_force_refresh() {
        let dir = tempdir().unwrap();
        let cache = GrokModelCache::default();
        let calls = AtomicUsize::new(0);

        let first =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", false, &cache, |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("- grok-1\n".to_string())
            });
        let second =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", false, &cache, |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("- grok-2\n".to_string())
            });
        let refreshed =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok("- grok-2\n".to_string())
            });

        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(first[0].model_id, "grok-1");
        assert_eq!(second[0].model_id, "grok-1");
        assert_eq!(refreshed[0].model_id, "grok-2");
    }

    #[test]
    fn grok_catalog_falls_back_to_config_default_or_empty_on_cli_failure() {
        let dir = tempdir().unwrap();
        let cache = GrokModelCache::default();
        let empty =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                Err("cli missing".to_string())
            });
        assert!(empty.is_empty());

        write_grok_config(dir.path(), "[models]\ndefault = \"grok-build\"\n");
        let fallback =
            list_grok_models_with_cache_and_runner(dir.path(), "grok", true, &cache, |_| {
                Err("timeout".to_string())
            });
        assert_eq!(fallback.len(), 1);
        assert_eq!(fallback[0].model_id, "grok-build");
        assert_eq!(fallback[0].is_default, Some(true));
    }
}
