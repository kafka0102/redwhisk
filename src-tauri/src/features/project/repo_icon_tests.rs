use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use rusqlite::params;
use tempfile::TempDir;

use super::{
    resolve_project_icon_data_uri, resolve_project_icon_data_uri_at,
    resolve_project_icon_data_uri_uncached, ProjectIconCache,
};
use crate::app_state::AppState;
use crate::db::connection::DatabaseConfig;
use crate::db::migrations::MigrationRunner;
use crate::features::project::ProjectService;
use crate::local_data_service::LocalDataService;
use crate::types::errors::CommandErrorCode;

const MAX_REGULAR_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_ICNS_BYTES: usize = 8 * 1024 * 1024;

fn write_bytes(root: &Path, relative: &str, bytes: &[u8]) {
    let target = root.join(relative);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    fs::write(target, bytes).expect("write test file");
}

fn write_text(root: &Path, relative: &str, content: &str) {
    write_bytes(root, relative, content.as_bytes());
}

fn make_png(width: u32, height: u32, extra_payload_len: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(24 + extra_payload_len);
    bytes.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
    bytes.resize(bytes.len() + extra_payload_len, b'P');
    bytes
}

fn make_icns(entries: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
    let total_len: usize = 8 + entries
        .iter()
        .map(|(_, data)| 8 + data.len())
        .sum::<usize>();
    let mut bytes = Vec::with_capacity(total_len);
    bytes.extend_from_slice(b"icns");
    bytes.extend_from_slice(&(total_len as u32).to_be_bytes());
    for (kind, data) in entries {
        bytes.extend_from_slice(*kind);
        bytes.extend_from_slice(&((8 + data.len()) as u32).to_be_bytes());
        bytes.extend_from_slice(data);
    }
    bytes
}

fn decode_data_uri(uri: &str) -> (&str, Vec<u8>) {
    let rest = uri.strip_prefix("data:").expect("data uri prefix");
    let (mime, encoded) = rest.split_once(";base64,").expect("base64 separator");
    let decoded = STANDARD.decode(encoded).expect("valid base64");
    (mime, decoded)
}

fn insert_project_record(data_dir: &Path, project_id: i64, repo_path: &Path) {
    let database = DatabaseConfig::new(data_dir).open().expect("open db");
    MigrationRunner::default()
        .run(&database.connection)
        .expect("migrate");
    database
        .connection
        .execute(
            "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
             VALUES (?1, 'TestRepo', ?2, 1, 1)",
            params![project_id, repo_path.to_string_lossy().to_string()],
        )
        .expect("insert project");
}

#[test]
fn static_candidates_follow_priority_order() {
    let dir = TempDir::new().expect("temp dir");
    let png = make_png(32, 32, 0);
    let svg = b"<svg xmlns='http://www.w3.org/2000/svg'/>";
    write_bytes(dir.path(), "public/favicon.png", &png);
    write_bytes(dir.path(), "favicon.svg", svg);

    let uri = resolve_project_icon_data_uri_uncached(dir.path()).expect("should resolve svg");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/svg+xml");
    assert_eq!(bytes, svg);
}

#[test]
fn html_link_parses_icon_and_shortcut_icon_case_insensitively() {
    let dir = TempDir::new().expect("temp dir");
    let png = make_png(32, 32, 0);
    write_bytes(dir.path(), "public/assets/brand.png", &png);
    write_text(
        dir.path(),
        "index.html",
        "<head><link REL=\"SHORTCUT ICON\" HREF=\"/assets/brand.png\"></head>",
    );

    let uri = resolve_project_icon_data_uri_uncached(dir.path()).expect("should resolve html icon");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/png");
    assert_eq!(bytes, png);

    let dir_root = TempDir::new().expect("temp dir root");
    let ico = b"\x00\x00\x01\x00icon";
    write_bytes(dir_root.path(), "assets/site.ico", ico);
    write_text(
        dir_root.path(),
        "index.html",
        "<link rel='icon' href='assets/site.ico'>",
    );

    let uri_root =
        resolve_project_icon_data_uri_uncached(dir_root.path()).expect("should resolve root icon");
    let (mime_root, bytes_root) = decode_data_uri(&uri_root);
    assert_eq!(mime_root, "image/x-icon");
    assert_eq!(bytes_root, ico);
}

#[test]
fn html_link_ignores_comments_external_urls_and_jsx_expressions() {
    let dir = TempDir::new().expect("temp dir");
    let ignored_png = make_png(16, 16, 0);
    let real_svg = b"<svg id='real'/>";
    write_bytes(dir.path(), "ignored.png", &ignored_png);
    write_bytes(dir.path(), "real.svg", real_svg);
    write_text(
        dir.path(),
        "index.html",
        r#"
        <!-- <link rel="icon" href="ignored.png"> -->
        <link rel="icon" href="https://example.com/a.png">
        <link rel="icon" href="http://example.com/b.png">
        <link rel="icon" href="data:image/png;base64,AAAA">
        <link rel="icon" href="//cdn.example.com/c.png">
        <link rel="icon" href={dynamicIcon}>
        <link rel="icon" href="real.svg">
        "#,
    );

    let uri =
        resolve_project_icon_data_uri_uncached(dir.path()).expect("should skip ignored links");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/svg+xml");
    assert_eq!(bytes, real_svg);
}

#[test]
fn html_link_strips_query_hash_decodes_percent_and_rejects_nul() {
    let dir = TempDir::new().expect("temp dir");
    let png = make_png(48, 48, 0);
    write_bytes(dir.path(), "my icon.png", &png);
    write_text(
        dir.path(),
        "index.html",
        r#"
        <link rel="icon" href="/bad%00.png">
        <link rel="icon" href="/my%20icon.png?v=42#top">
        "#,
    );

    let uri = resolve_project_icon_data_uri_uncached(dir.path())
        .expect("should decode percent and strip query/hash");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/png");
    assert_eq!(bytes, png);
}

#[test]
fn html_link_resolves_public_root_and_html_dir_in_order() {
    let dir = TempDir::new().expect("temp dir");
    let html_dir_png = make_png(24, 24, 0);
    write_bytes(dir.path(), "src/local.png", &html_dir_png);
    write_text(
        dir.path(),
        "src/index.html",
        "<link rel=\"icon\" href=\"local.png\">",
    );

    let uri = resolve_project_icon_data_uri_uncached(dir.path())
        .expect("should resolve relative to html dir");
    let (_, bytes) = decode_data_uri(&uri);
    assert_eq!(bytes, html_dir_png);

    let public_png = make_png(64, 64, 0);
    write_bytes(dir.path(), "public/local.png", &public_png);
    let uri_public = resolve_project_icon_data_uri_uncached(dir.path())
        .expect("public dir should outrank html dir");
    let (_, bytes_public) = decode_data_uri(&uri_public);
    assert_eq!(bytes_public, public_png);
}

#[test]
fn tsx_object_literal_resolves_rel_icon_href() {
    let dir = TempDir::new().expect("temp dir");
    let svg = b"<svg id='tsx'/>";
    write_bytes(dir.path(), "public/brand.svg", svg);
    write_text(
        dir.path(),
        "src/root.tsx",
        r#"
        export const links = () => [
          { rel: "icon", href: "/brand.svg" },
        ];
        "#,
    );

    let uri = resolve_project_icon_data_uri_uncached(dir.path())
        .expect("should parse js/ts object literal");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/svg+xml");
    assert_eq!(bytes, svg);

    let dir_single = TempDir::new().expect("temp dir single");
    let png = make_png(32, 32, 0);
    write_bytes(dir_single.path(), "single.png", &png);
    write_text(
        dir_single.path(),
        "app/root.tsx",
        "export const links = [{ 'rel': 'icon', 'href': '/single.png?v=1' }];",
    );

    let uri_single = resolve_project_icon_data_uri_uncached(dir_single.path())
        .expect("should parse single-quoted object literal");
    let (mime_single, bytes_single) = decode_data_uri(&uri_single);
    assert_eq!(mime_single, "image/png");
    assert_eq!(bytes_single, png);
}

#[test]
fn fallback_candidates_hit_tauri_and_flutter_icons() {
    let tauri_dir = TempDir::new().expect("tauri dir");
    let tauri_png = make_png(32, 32, 0);
    let web_png = make_png(16, 16, 0);
    write_bytes(tauri_dir.path(), "src-tauri/icons/32x32.png", &tauri_png);
    write_bytes(tauri_dir.path(), "web/favicon.png", &web_png);

    let uri_tauri =
        resolve_project_icon_data_uri_uncached(tauri_dir.path()).expect("should hit tauri icon");
    assert_eq!(decode_data_uri(&uri_tauri).1, tauri_png);

    let web_dir = TempDir::new().expect("web dir");
    write_bytes(web_dir.path(), "web/favicon.png", &web_png);
    let uri_web =
        resolve_project_icon_data_uri_uncached(web_dir.path()).expect("should hit web/favicon.png");
    assert_eq!(decode_data_uri(&uri_web).1, web_png);
}

#[test]
fn icns_selects_smallest_at_least_64_or_largest_below_64_and_skips_corrupt() {
    let dir_ge_64 = TempDir::new().expect("icns >= 64");
    let png32 = make_png(32, 32, 0);
    let png64 = make_png(64, 64, 0);
    let png128 = make_png(128, 128, 0);
    let icns_ge_64 = make_icns(&[(b"ic05", &png32), (b"ic12", &png64), (b"ic07", &png128)]);
    write_bytes(dir_ge_64.path(), "AppIcon.icns", &icns_ge_64);

    let uri_ge_64 =
        resolve_project_icon_data_uri_uncached(dir_ge_64.path()).expect("should extract 64px png");
    let (mime_ge_64, bytes_ge_64) = decode_data_uri(&uri_ge_64);
    assert_eq!(mime_ge_64, "image/png");
    assert_eq!(bytes_ge_64, png64);

    let dir_lt_64 = TempDir::new().expect("icns < 64");
    let png16 = make_png(16, 16, 0);
    let icns_lt_64 = make_icns(&[(b"icp4", &png16), (b"icp5", &png32)]);
    write_bytes(dir_lt_64.path(), "AppIcon.icns", &icns_lt_64);

    let uri_lt_64 =
        resolve_project_icon_data_uri_uncached(dir_lt_64.path()).expect("should extract 32px png");
    assert_eq!(decode_data_uri(&uri_lt_64).1, png32);

    let dir_corrupt = TempDir::new().expect("icns corrupt");
    let fallback_png = make_png(32, 32, 0);
    write_bytes(dir_corrupt.path(), "AppIcon.icns", b"not-an-icns-file");
    write_bytes(dir_corrupt.path(), "web/favicon.png", &fallback_png);

    let uri_corrupt = resolve_project_icon_data_uri_uncached(dir_corrupt.path())
        .expect("should skip corrupt icns and hit fallback");
    assert_eq!(decode_data_uri(&uri_corrupt).1, fallback_png);

    let dir_oversized = TempDir::new().expect("icns oversized");
    let oversized_icns = vec![b'x'; MAX_ICNS_BYTES + 1];
    write_bytes(dir_oversized.path(), "AppIcon.icns", &oversized_icns);
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_oversized.path()),
        None
    );

    let dir_big = TempDir::new().expect("icns oversized inner png");
    let big_png = make_png(128, 128, MAX_REGULAR_IMAGE_BYTES + 1);
    write_bytes(
        dir_big.path(),
        "AppIcon.icns",
        &make_icns(&[(b"ic07", &big_png)]),
    );
    assert_eq!(resolve_project_icon_data_uri_uncached(dir_big.path()), None);
}

#[test]
fn security_blocks_path_traversal_and_external_symlinks() {
    let parent = TempDir::new().expect("parent dir");
    let repo_root = parent.path().join("repo");
    fs::create_dir_all(&repo_root).expect("create repo dir");
    let secret = make_png(32, 32, 0);
    write_bytes(parent.path(), "secret.png", &secret);
    write_text(
        &repo_root,
        "index.html",
        "<link rel=\"icon\" href=\"../secret.png\">",
    );
    assert_eq!(resolve_project_icon_data_uri_uncached(&repo_root), None);

    let safe_png = make_png(16, 16, 0);
    write_bytes(&repo_root, "web/favicon.png", &safe_png);
    let fallback_uri = resolve_project_icon_data_uri_uncached(&repo_root)
        .expect("blocked traversal must skip to safe fallback");
    assert_eq!(decode_data_uri(&fallback_uri).1, safe_png);

    #[cfg(unix)]
    {
        let symlink_repo = parent.path().join("symlink-repo");
        fs::create_dir_all(&symlink_repo).expect("create symlink repo");
        std::os::unix::fs::symlink(
            parent.path().join("secret.png"),
            symlink_repo.join("favicon.png"),
        )
        .expect("create external symlink");
        assert_eq!(resolve_project_icon_data_uri_uncached(&symlink_repo), None);
    }
}

#[test]
fn abnormal_files_and_missing_dirs_fallback_cleanly() {
    let missing = TempDir::new()
        .expect("missing parent")
        .path()
        .join("missing");
    assert_eq!(resolve_project_icon_data_uri_uncached(&missing), None);

    let empty = TempDir::new().expect("empty dir");
    assert_eq!(resolve_project_icon_data_uri_uncached(empty.path()), None);

    let dir = TempDir::new().expect("abnormal dir");
    let valid_ico = b"\x00\x00\x01\x00valid";
    write_bytes(dir.path(), "favicon.svg", &[]);
    write_bytes(
        dir.path(),
        "favicon.png",
        &vec![0u8; MAX_REGULAR_IMAGE_BYTES + 1],
    );
    write_bytes(dir.path(), "icon.bmp", b"BM123");
    write_text(
        dir.path(),
        "index.html",
        "<link rel=\"icon\" href=\"icon.bmp\">",
    );
    write_bytes(dir.path(), "public/favicon.ico", valid_ico);

    let uri = resolve_project_icon_data_uri_uncached(dir.path())
        .expect("should skip empty, oversized, and unsupported files");
    let (mime, bytes) = decode_data_uri(&uri);
    assert_eq!(mime, "image/x-icon");
    assert_eq!(bytes, valid_ico);
}

#[test]
fn cache_respects_positive_ttl_metadata_invalidation_negative_ttl_and_capacity() {
    let state = AppState::new(LocalDataService::new());
    let cache: Arc<ProjectIconCache> = Arc::clone(&state.project_icons);
    let wrapper_dir = TempDir::new().expect("wrapper dir");
    write_bytes(wrapper_dir.path(), "favicon.svg", b"<svg/>");
    assert!(resolve_project_icon_data_uri(wrapper_dir.path(), &cache).is_some());

    let dir = TempDir::new().expect("cache repo");
    let t0 = Instant::now();
    assert_eq!(
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0),
        None
    );

    let svg_v1 = b"<svg>v1</svg>";
    write_bytes(dir.path(), "favicon.svg", svg_v1);
    assert_eq!(
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(59)),
        None
    );

    let uri_v1 = resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(61))
        .expect("negative ttl should expire after 60s");
    assert_eq!(decode_data_uri(&uri_v1).1, svg_v1);

    let hits_before = cache.stats().0;
    let uri_cached =
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(600))
            .expect("positive cache should still hit before 10 min");
    assert_eq!(uri_cached, uri_v1);
    assert_eq!(cache.stats().0, hits_before + 1);

    let svg_v2 = b"<svg>v2-modified</svg>";
    write_bytes(dir.path(), "favicon.svg", svg_v2);
    let uri_v2 =
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(601))
            .expect("metadata len change should invalidate cache");
    assert_eq!(decode_data_uri(&uri_v2).1, svg_v2);

    let misses_before = cache.stats().1;
    let uri_expired =
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(1202))
            .expect("positive ttl should expire after 10 min");
    assert_eq!(uri_expired, uri_v2);
    assert_eq!(cache.stats().1, misses_before + 1);

    fs::remove_file(dir.path().join("favicon.svg")).expect("remove icon");
    assert_eq!(
        resolve_project_icon_data_uri_at(dir.path(), &cache, t0 + Duration::from_secs(1203)),
        None
    );

    let cap_root = TempDir::new().expect("capacity root");
    let fresh_cache = ProjectIconCache::new();
    let oldest_repo = cap_root.path().join("repo-0");
    fs::create_dir_all(&oldest_repo).expect("create repo-0");
    assert_eq!(
        resolve_project_icon_data_uri_at(&oldest_repo, &fresh_cache, t0),
        None
    );
    for idx in 1..=256 {
        let other = cap_root.path().join(format!("repo-{idx}"));
        assert_eq!(
            resolve_project_icon_data_uri_at(&other, &fresh_cache, t0 + Duration::from_secs(1)),
            None
        );
    }
    assert_eq!(fresh_cache.len(), 256);

    write_bytes(&oldest_repo, "favicon.svg", svg_v1);
    let evicted_uri =
        resolve_project_icon_data_uri_at(&oldest_repo, &fresh_cache, t0 + Duration::from_secs(2))
            .expect("evicted oldest negative entry should recompute immediately");
    assert_eq!(decode_data_uri(&evicted_uri).1, svg_v1);
}

#[test]
fn get_project_icon_in_data_dir_succeeds_and_serializes_data_uri() {
    let data_dir = TempDir::new().expect("data dir");
    let repo_with_icon = TempDir::new().expect("repo with icon");
    let repo_without_icon = TempDir::new().expect("repo without icon");
    let svg = b"<svg id='svc'/>";
    write_bytes(repo_with_icon.path(), "favicon.svg", svg);
    insert_project_record(data_dir.path(), 1, repo_with_icon.path());
    insert_project_record(data_dir.path(), 2, repo_without_icon.path());
    let cache = ProjectIconCache::new();

    let hit = ProjectService::get_project_icon_in_data_dir(data_dir.path(), 1, &cache)
        .expect("project 1 should succeed");
    assert_eq!(hit.project_id, 1);
    let hit_json = serde_json::to_value(&hit).expect("serialize hit");
    assert_eq!(hit_json["projectId"], 1);
    assert!(hit_json["dataUri"].as_str().is_some());

    let miss = ProjectService::get_project_icon_in_data_dir(data_dir.path(), 2, &cache)
        .expect("project 2 without icon should succeed");
    assert_eq!(miss.project_id, 2);
    assert_eq!(miss.data_uri, None);
    let miss_json = serde_json::to_value(&miss).expect("serialize miss");
    assert!(miss_json
        .get("dataUri")
        .is_some_and(serde_json::Value::is_null));
}

#[test]
fn get_project_icon_in_data_dir_returns_project_not_found_for_unknown_id() {
    let data_dir = TempDir::new().expect("data dir");
    insert_project_record(data_dir.path(), 1, data_dir.path());
    let cache = ProjectIconCache::new();

    let error = ProjectService::get_project_icon_in_data_dir(data_dir.path(), 9999, &cache)
        .expect_err("missing project must fail with ProjectNotFound");

    assert_eq!(error.code, CommandErrorCode::ProjectNotFound);
}

#[path = "repo_icon_edge_tests.rs"]
mod edge_tests;
