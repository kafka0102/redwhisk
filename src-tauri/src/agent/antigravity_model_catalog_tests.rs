use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use tempfile::tempdir;

use super::*;

const REAL_AGY_MODELS_STDOUT: &str = "\
gemini-4-neon-high\tGemini Neon (High)
gemini-4-neon-xhigh\tGemini Neon (XHigh)
gemini-4-neon-medium\tGemini Neon (Medium)
gemini-4-neon-low\tGemini Neon (Low)
gemini-4-carbon-medium\tGemini Carbon (Medium)
gemini-4-carbon-high\tGemini Carbon (High)
gemini-4-carbon-low\tGemini Carbon (Low)
gemini-helium-high\tGemini Helium (High)
gemini-helium-xhigh\tGemini Helium (XHigh)
gemini-helium-medium\tGemini Helium (Medium)
gemini-helium-low\tGemini Helium (Low)
gemini-4-hydrogen-high\tGemini Hydrogen (High)
gemini-4-hydrogen-xhigh\tGemini Hydrogen (XHigh)
gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)
gemini-4-hydrogen-low\tGemini Hydrogen (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)
claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)
";

fn write_settings(home: &Path, json: &str) {
    let dir = home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("create settings dir");
    fs::write(dir.join("settings.json"), json).expect("write settings");
}

#[test]
fn parses_real_agy_models_output_into_grouped_base_models() {
    let parsed = parse_antigravity_models_output(REAL_AGY_MODELS_STDOUT);
    let ids: Vec<&str> = parsed.iter().map(|m| m.model_id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-helium",
            "gemini-4-hydrogen",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
            "claude-opus-5-5",
            "claude-sonnet-5-5",
        ]
    );

    let helium = &parsed[2];
    assert_eq!(helium.display_name.as_deref(), Some("Gemini Helium"));
    assert_eq!(
        helium.supported_reasoning_efforts,
        vec!["low", "medium", "high", "xhigh"]
    );
    assert_eq!(helium.default_reasoning_effort.as_deref(), Some("high"));
    assert!(helium
        .variant_ids
        .contains(&"gemini-helium-xhigh".to_string()));
    assert!(helium
        .variant_labels
        .contains(&"Gemini Helium (High)".to_string()));

    let carbon = &parsed[1];
    assert_eq!(
        carbon.supported_reasoning_efforts,
        vec!["low", "medium", "high"]
    );
    assert_eq!(carbon.default_reasoning_effort.as_deref(), Some("medium"));

    let opus = &parsed[6];
    assert_eq!(opus.default_reasoning_effort.as_deref(), Some("medium"));
    let sonnet = &parsed[7];
    assert_eq!(sonnet.default_reasoning_effort.as_deref(), Some("medium"));

    let orch_neon = &parsed[4];
    assert_eq!(
        orch_neon.display_name.as_deref(),
        Some("Orchestrator (Neon)")
    );
    assert!(orch_neon.supported_reasoning_efforts.is_empty());
    assert_eq!(orch_neon.default_reasoning_effort, None);

    let orch_carbon = &parsed[5];
    assert_eq!(
        orch_carbon.display_name.as_deref(),
        Some("Orchestrator (Carbon)")
    );
    assert!(orch_carbon.supported_reasoning_efforts.is_empty());
    assert_eq!(orch_carbon.default_reasoning_effort, None);
}

#[test]
fn parser_handles_edge_formats_comments_duplicates_and_extra_effort() {
    let stdout = "\
# comment line

Available models:
bad id with space\tBad Label
gemini-alpha-high   Gemini Alpha (High)
gemini-alpha-high   Gemini Alpha (High)
gemini-alpha-extra  Gemini Alpha (Extra)
gemini-beta-low
gemini-beta-high
gemini-gamma-max
foo-max\tFoo Max
model-beta\tModel (Beta)
extra-model-xhigh\tExtra Model (Extra)
bare-none-only-none\tBare None (None)
bare-none-low-none\tBare None Low (None)
bare-none-low-low\tBare None Low (Low)
only-low-high-low\tOnly Low High (Low)
only-low-high-high\tOnly Low High (High)
";
    let parsed = parse_antigravity_models_output(stdout);

    let alpha = parsed
        .iter()
        .find(|m| m.model_id == "gemini-alpha")
        .unwrap();
    assert_eq!(alpha.display_name.as_deref(), Some("Gemini Alpha"));
    assert_eq!(alpha.supported_reasoning_efforts, vec!["high"]);
    assert_eq!(alpha.variant_ids, vec!["gemini-alpha-high"]);

    let alpha_extra = parsed
        .iter()
        .find(|m| m.model_id == "gemini-alpha-extra")
        .unwrap();
    assert_eq!(alpha_extra.supported_reasoning_efforts.len(), 0);

    let beta = parsed.iter().find(|m| m.model_id == "gemini-beta").unwrap();
    assert_eq!(beta.display_name, None);
    assert_eq!(beta.supported_reasoning_efforts, vec!["low", "high"]);
    assert_eq!(beta.default_reasoning_effort.as_deref(), Some("high"));

    let gamma_max = parsed
        .iter()
        .find(|m| m.model_id == "gemini-gamma-max")
        .unwrap();
    assert_eq!(gamma_max.display_name, None);
    assert!(gamma_max.supported_reasoning_efforts.is_empty());

    let foo_max = parsed.iter().find(|m| m.model_id == "foo-max").unwrap();
    assert_eq!(foo_max.display_name.as_deref(), Some("Foo Max"));
    assert!(foo_max.supported_reasoning_efforts.is_empty());

    let model_beta = parsed.iter().find(|m| m.model_id == "model-beta").unwrap();
    assert_eq!(model_beta.display_name.as_deref(), Some("Model (Beta)"));
    assert!(model_beta.supported_reasoning_efforts.is_empty());
    assert!(parsed.iter().all(|m| m.model_id != "bad id with space"));

    let extra = parsed.iter().find(|m| m.model_id == "extra-model").unwrap();
    assert_eq!(extra.supported_reasoning_efforts, vec!["xhigh"]);
    assert_eq!(extra.default_reasoning_effort.as_deref(), Some("xhigh"));

    let none_only = parsed
        .iter()
        .find(|m| m.model_id == "bare-none-only")
        .unwrap();
    assert_eq!(none_only.default_reasoning_effort.as_deref(), Some("none"));

    let none_low = parsed
        .iter()
        .find(|m| m.model_id == "bare-none-low")
        .unwrap();
    assert_eq!(none_low.default_reasoning_effort.as_deref(), Some("none"));

    let low_high = parsed
        .iter()
        .find(|m| m.model_id == "only-low-high")
        .unwrap();
    assert_eq!(low_high.default_reasoning_effort.as_deref(), Some("high"));
}

#[test]
fn settings_matching_keeps_helium_visible_deduplicates_variants_and_tracks_updates() {
    let dir = tempdir().unwrap();
    write_settings(
        dir.path(),
        r#"{"model": "Orchestrator (Neon)", "effort": "high"}"#,
    );
    let cache = AntigravityModelCache::default();
    let calls = AtomicUsize::new(0);

    let models =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(REAL_AGY_MODELS_STDOUT.to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let helium = models
        .iter()
        .find(|m| m.model_id == "gemini-helium")
        .expect("helium must be listed even when not default");
    assert_eq!(helium.is_default, Some(false));
    assert_eq!(helium.supports_reasoning_effort, Some(true));
    let default = models
        .iter()
        .find(|m| m.is_default == Some(true))
        .expect("default model");
    assert_eq!(default.model_id, "gemini-pro-orchestrator-neon");
    assert_eq!(default.supports_reasoning_effort, Some(false));
    assert!(default.supported_reasoning_efforts.is_empty());
    assert_eq!(default.default_reasoning_effort, None);
    let orch_carbon = models
        .iter()
        .find(|m| m.model_id == "gemini-pro-orchestrator")
        .expect("orchestrator carbon");
    assert_eq!(orch_carbon.supports_reasoning_effort, Some(false));
    assert!(orch_carbon.supported_reasoning_efforts.is_empty());
    assert_eq!(orch_carbon.default_reasoning_effort, None);

    // 切换 settings.json 到显示名 / variant id /effort 时，复用缓存即时生效且无重复条目。
    write_settings(
        dir.path(),
        r#"{"model": "Gemini Helium (High)", "effort": "xhigh"}"#,
    );
    let updated =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(String::new())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        updated
            .iter()
            .filter(|m| m.model_id == "gemini-helium")
            .count(),
        1
    );
    let helium_default = updated
        .iter()
        .find(|m| m.model_id == "gemini-helium")
        .unwrap();
    assert_eq!(helium_default.is_default, Some(true));
    assert_eq!(
        helium_default.default_reasoning_effort.as_deref(),
        Some("xhigh")
    );

    write_settings(dir.path(), r#"{"model": "gemini-helium-xhigh"}"#);
    let by_variant =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(String::new())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        by_variant
            .iter()
            .filter(|m| m.model_id == "gemini-helium")
            .count(),
        1
    );
    assert_eq!(
        by_variant
            .iter()
            .find(|m| m.is_default == Some(true))
            .unwrap()
            .model_id,
        "gemini-helium"
    );

    // 实时新增模型：按 variant_label 与剥离后缀的 display_name 均能命中不重复。
    let live_with_krypton =
        "gemini-krypton-high\tGemini Krypton (High)\ngemini-krypton-low\tGemini Krypton (Low)\n";
    write_settings(dir.path(), r#"{"model": "Gemini Krypton (High)"}"#);
    let krypton_exact =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", true, &cache, |_| {
            Ok(live_with_krypton.to_string())
        });
    assert_eq!(krypton_exact.len(), 1);
    assert_eq!(krypton_exact[0].model_id, "gemini-krypton");
    assert_eq!(krypton_exact[0].is_default, Some(true));

    write_settings(dir.path(), r#"{"model": "Gemini Krypton (Medium)"}"#);
    let krypton_stripped =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            panic!("should hit cache");
        });
    assert_eq!(krypton_stripped.len(), 1);
    assert_eq!(krypton_stripped[0].model_id, "gemini-krypton");
    assert_eq!(krypton_stripped[0].is_default, Some(true));

    // 不在实时目录中的自定义模型仍插入首位。
    write_settings(dir.path(), r#"{"model": "custom-unlisted-model"}"#);
    let with_custom =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            panic!("should hit cache");
        });
    assert_eq!(with_custom[0].model_id, "custom-unlisted-model");
    assert_eq!(with_custom[0].is_default, Some(true));
}

#[test]
fn cache_handles_ttl_negative_cache_empty_output_and_force_refresh() {
    let dir = tempdir().unwrap();
    let cache = AntigravityModelCache::default();
    let calls = AtomicUsize::new(0);

    // 失败写入负缓存，30s 内非强制刷新不再重复调用 runner 并回退含 helium 的内置目录。
    let failed =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err("network timeout".to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(failed.iter().any(|m| m.model_id == "gemini-helium"));

    let neg_cached =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(REAL_AGY_MODELS_STDOUT.to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(neg_cached.iter().any(|m| m.model_id == "gemini-helium"));

    // force_refresh 穿透负缓存。
    let recovered =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", true, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("gemini-new-high\tGemini New (High)\n".to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(recovered[0].model_id, "gemini-new");

    // 让正缓存过期后，重新触发探测；若输出为空或仅注释，则保留历史探测模型并写负缓存。
    let key = cache_key(dir.path(), "agy");
    {
        let mut guard = cache.entries.lock().unwrap();
        let entry = guard.get_mut(&key).unwrap();
        entry.fetched_at = Some(Instant::now() - ANTIGRAVITY_CACHE_TTL - Duration::from_secs(1));
    }
    let empty_retained =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("# only comment\n\n".to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(empty_retained.len(), 1);
    assert_eq!(empty_retained[0].model_id, "gemini-new");

    // 负缓存过期后再次允许非强制探测。
    {
        let mut guard = cache.entries.lock().unwrap();
        let entry = guard.get_mut(&key).unwrap();
        entry.last_failed_at =
            Some(Instant::now() - ANTIGRAVITY_FAILURE_CACHE_TTL - Duration::from_secs(1));
    }
    let retried =
        list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("gemini-after-expiry-high\tGemini After Expiry (High)\n".to_string())
        });
    assert_eq!(calls.load(Ordering::SeqCst), 4);
    assert_eq!(retried[0].model_id, "gemini-after-expiry");
}

#[test]
fn cached_or_fallback_reuses_stale_cache_without_spawning_cli() {
    let dir = tempdir().unwrap();
    let cache = AntigravityModelCache::default();

    let cold = list_antigravity_models_cached_or_fallback_with_cache(dir.path(), "agy", &cache);
    assert!(cold.iter().any(|m| m.model_id == "gemini-helium"));
    assert_eq!(cold[0].model_id, "gemini-4-neon");

    let _ = list_antigravity_models_with_cache_and_runner(dir.path(), "agy", false, &cache, |_| {
        Ok(
            "gemini-live-high\tGemini Live (High)\ngemini-second-high\tGemini Second (High)\n"
                .to_string(),
        )
    });

    // 即使缓存已超 TTL，热路径仍复用最近一次成功探测结果并套用最新 settings.json。
    let key = cache_key(dir.path(), "agy");
    {
        let mut guard = cache.entries.lock().unwrap();
        let entry = guard.get_mut(&key).unwrap();
        entry.fetched_at = Some(Instant::now() - ANTIGRAVITY_CACHE_TTL - Duration::from_secs(60));
    }
    write_settings(dir.path(), r#"{"model": "Gemini Second (High)"}"#);
    let warm = list_antigravity_models_cached_or_fallback_with_cache(dir.path(), "agy", &cache);
    assert_eq!(warm.len(), 2);
    assert_eq!(warm[1].model_id, "gemini-second");
    assert_eq!(warm[1].is_default, Some(true));
}

#[test]
fn resolve_antigravity_program_and_singleflight_probe() {
    assert_eq!(resolve_antigravity_program(""), "agy");
    assert_eq!(resolve_antigravity_program("   "), "agy");
    assert_eq!(
        resolve_antigravity_program("/Users/demo/.local/bin/agy acp"),
        "/Users/demo/.local/bin/agy"
    );

    let dir = tempdir().unwrap();
    let cache = Arc::new(AntigravityModelCache::default());
    let calls = Arc::new(AtomicUsize::new(0));
    let home = dir.path().to_path_buf();
    let key = cache_key(&home, "agy");
    let key_lock = cache.probe_lock_for(&key);
    let (entered_tx, entered_rx) = mpsc::sync_channel::<()>(1);
    let (release_tx, release_rx) = mpsc::sync_channel::<()>(1);

    let first_cache = Arc::clone(&cache);
    let first_calls = Arc::clone(&calls);
    let first_home = home.clone();
    let first = thread::spawn(move || {
        list_antigravity_models_with_cache_and_runner(
            &first_home,
            "agy",
            false,
            &first_cache,
            |_| {
                first_calls.fetch_add(1, Ordering::SeqCst);
                entered_tx.send(()).expect("signal probe entered");
                release_rx.recv().expect("wait release");
                Ok("gemini-helium-high\tGemini Helium (High)\n".to_string())
            },
        )
    });

    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("first thread entered runner");

    let second_cache = Arc::clone(&cache);
    let second_calls = Arc::clone(&calls);
    let second_home = home.clone();
    let second = thread::spawn(move || {
        list_antigravity_models_with_cache_and_runner(
            &second_home,
            "agy",
            false,
            &second_cache,
            |_| {
                second_calls.fetch_add(1, Ordering::SeqCst);
                Ok("gemini-helium-high\tGemini Helium (High)\n".to_string())
            },
        )
    });

    // cache.probe_locks + key_lock + first + second = 4 个 Arc 强引用。
    let wait_start = Instant::now();
    while Arc::strong_count(&key_lock) < 4 {
        assert!(
            wait_start.elapsed() < Duration::from_secs(5),
            "second thread did not acquire probe lock handle"
        );
        thread::yield_now();
    }
    release_tx.send(()).expect("release first probe");

    let first_result = first.join().unwrap();
    let second_result = second.join().unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(first_result, second_result);
    assert_eq!(first_result[0].model_id, "gemini-helium");
}
