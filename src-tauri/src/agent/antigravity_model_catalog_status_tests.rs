use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use tempfile::tempdir;

use super::*;

fn write_settings(home: &Path, json: &str) {
    let dir = home.join(".gemini/antigravity-cli");
    fs::create_dir_all(&dir).expect("create settings dir");
    fs::write(dir.join("settings.json"), json).expect("write settings");
}

#[test]
fn status_reports_fallback_on_cold_start_and_non_fallback_on_success() {
    let dir = tempdir().unwrap();
    let cache = AntigravityModelCache::default();
    let calls = AtomicUsize::new(0);

    let failed = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err("offline".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(failed.is_fallback);
    assert!(failed.models.iter().any(|m| m.model_id == "gemini-helium"));

    let neg = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("gemini-live-high\tGemini Live (High)\n".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(neg.is_fallback);

    let empty = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        true,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("# comment only\n".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert!(empty.is_fallback);
    assert!(empty.models.iter().any(|m| m.model_id == "gemini-helium"));

    let live = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        true,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("gemini-live-high\tGemini Live (High)\n".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert!(!live.is_fallback);
    assert_eq!(live.models[0].model_id, "gemini-live");

    let hit = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err("should not run".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert!(!hit.is_fallback);
    assert_eq!(hit.models[0].model_id, "gemini-live");
}

#[test]
fn status_retains_stale_models_with_latest_settings_across_error_empty_and_neg_cache() {
    let dir = tempdir().unwrap();
    let cache = AntigravityModelCache::default();
    let calls = AtomicUsize::new(0);
    let seed = "gemini-new-high\tGemini New (High)\ngemini-other-high\tGemini Other (High)\n";

    let seeded = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(seed.to_string())
        },
    );
    assert!(!seeded.is_fallback);
    assert_eq!(seeded.models.len(), 2);

    let key = cache_key(dir.path(), "agy");
    cache
        .entries
        .lock()
        .unwrap()
        .get_mut(&key)
        .unwrap()
        .fetched_at = Some(Instant::now() - ANTIGRAVITY_CACHE_TTL - Duration::from_secs(1));
    write_settings(dir.path(), r#"{"model": "Gemini Other (High)"}"#);

    let after_err = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err("timeout".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert!(!after_err.is_fallback);
    assert_eq!(after_err.models.len(), 2);
    assert_eq!(after_err.models[0].model_id, "gemini-new");
    assert_eq!(after_err.models[1].is_default, Some(true));

    write_settings(dir.path(), r#"{"model": "Gemini New (High)"}"#);
    let neg_hit = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        false,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("gemini-unused-high\tGemini Unused (High)\n".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert!(!neg_hit.is_fallback);
    assert_eq!(neg_hit.models[0].model_id, "gemini-new");
    assert_eq!(neg_hit.models[0].is_default, Some(true));

    let empty_after_force = list_antigravity_models_status_with_cache_and_runner(
        dir.path(),
        "agy",
        true,
        &cache,
        |_| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok("# only comment\n\n".to_string())
        },
    );
    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert!(!empty_after_force.is_fallback);
    assert_eq!(empty_after_force.models[0].model_id, "gemini-new");
    assert_eq!(empty_after_force.models[0].is_default, Some(true));
}
