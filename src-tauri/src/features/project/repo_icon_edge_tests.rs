use std::fs::{self, OpenOptions};
use std::time::{Duration, Instant};

use tempfile::TempDir;

use super::super::{
    resolve_project_icon_data_uri_at, resolve_project_icon_data_uri_uncached, ProjectIconCache,
};
use super::{decode_data_uri, make_icns, make_png, write_bytes, write_text};

#[test]
fn cache_invalidates_independently_on_mtime_only_and_len_only_changes() {
    let t0 = Instant::now();

    let dir_same_len = TempDir::new().expect("same-len cache dir");
    let cache_same_len = ProjectIconCache::new();
    let svg_a1 = b"<svg>v1</svg>";
    let svg_a2 = b"<svg>v2</svg>";
    assert_eq!(svg_a1.len(), svg_a2.len());
    write_bytes(dir_same_len.path(), "favicon.svg", svg_a1);
    let icon_path_a = dir_same_len.path().join("favicon.svg");
    let orig_modified_a = fs::metadata(&icon_path_a)
        .expect("meta a1")
        .modified()
        .expect("mtime a1");

    let uri_a1 = resolve_project_icon_data_uri_at(dir_same_len.path(), &cache_same_len, t0)
        .expect("cache a1");
    assert_eq!(decode_data_uri(&uri_a1).1, svg_a1);

    fs::write(&icon_path_a, svg_a2).expect("overwrite a2");
    OpenOptions::new()
        .write(true)
        .open(&icon_path_a)
        .expect("open a2")
        .set_modified(orig_modified_a + Duration::from_secs(5))
        .expect("set mtime a2");
    let meta_a2 = fs::metadata(&icon_path_a).expect("meta a2");
    assert_eq!(meta_a2.len(), svg_a1.len() as u64);
    assert_ne!(meta_a2.modified().expect("mtime a2"), orig_modified_a);

    let misses_a_before = cache_same_len.stats().1;
    let uri_a2 = resolve_project_icon_data_uri_at(
        dir_same_len.path(),
        &cache_same_len,
        t0 + Duration::from_secs(1),
    )
    .expect("same-len mtime change must invalidate cache");
    assert_eq!(decode_data_uri(&uri_a2).1, svg_a2);
    assert_eq!(cache_same_len.stats().1, misses_a_before + 1);

    let dir_same_mtime = TempDir::new().expect("same-mtime cache dir");
    let cache_same_mtime = ProjectIconCache::new();
    let svg_b1 = b"<svg>b1</svg>";
    let svg_b2 = b"<svg>b2-different-len</svg>";
    assert_ne!(svg_b1.len(), svg_b2.len());
    write_bytes(dir_same_mtime.path(), "favicon.svg", svg_b1);
    let icon_path_b = dir_same_mtime.path().join("favicon.svg");
    let orig_modified_b = fs::metadata(&icon_path_b)
        .expect("meta b1")
        .modified()
        .expect("mtime b1");

    let uri_b1 = resolve_project_icon_data_uri_at(dir_same_mtime.path(), &cache_same_mtime, t0)
        .expect("cache b1");
    assert_eq!(decode_data_uri(&uri_b1).1, svg_b1);

    fs::write(&icon_path_b, svg_b2).expect("overwrite b2");
    OpenOptions::new()
        .write(true)
        .open(&icon_path_b)
        .expect("open b2")
        .set_modified(orig_modified_b)
        .expect("restore mtime b2");
    let meta_b2 = fs::metadata(&icon_path_b).expect("meta b2");
    assert_ne!(meta_b2.len(), svg_b1.len() as u64);
    assert_eq!(meta_b2.modified().expect("mtime b2"), orig_modified_b);

    let misses_b_before = cache_same_mtime.stats().1;
    let uri_b2 = resolve_project_icon_data_uri_at(
        dir_same_mtime.path(),
        &cache_same_mtime,
        t0 + Duration::from_secs(1),
    )
    .expect("len change with same mtime must invalidate cache");
    assert_eq!(decode_data_uri(&uri_b2).1, svg_b2);
    assert_eq!(cache_same_mtime.stats().1, misses_b_before + 1);
}

#[test]
fn is_icon_rel_rejects_non_icon_and_substring_rels_in_html_and_tsx() {
    let dir_html = TempDir::new().expect("html rel filter");
    let style_png = make_png(16, 16, 0);
    let apple_png = make_png(18, 18, 0);
    let real_html_svg = b"<svg id='html-real'/>";
    write_bytes(dir_html.path(), "style.png", &style_png);
    write_bytes(dir_html.path(), "apple.png", &apple_png);
    write_bytes(dir_html.path(), "real.svg", real_html_svg);
    write_text(
        dir_html.path(),
        "index.html",
        r#"
        <head>
          <link rel="stylesheet" href="style.png">
          <link rel="apple-touch-icon" href="apple.png">
          <link rel="icon" href="real.svg">
        </head>
        "#,
    );

    let html_uri = resolve_project_icon_data_uri_uncached(dir_html.path())
        .expect("html should skip stylesheet and apple-touch-icon");
    let (html_mime, html_bytes) = decode_data_uri(&html_uri);
    assert_eq!(html_mime, "image/svg+xml");
    assert_eq!(html_bytes, real_html_svg);

    let dir_tsx = TempDir::new().expect("tsx rel filter");
    let real_tsx_svg = b"<svg id='tsx-real'/>";
    write_bytes(dir_tsx.path(), "style.png", &style_png);
    write_bytes(dir_tsx.path(), "apple.png", &apple_png);
    write_bytes(dir_tsx.path(), "public/brand.svg", real_tsx_svg);
    write_text(
        dir_tsx.path(),
        "src/root.tsx",
        r#"
        export const links = () => [
          { rel: "stylesheet", href: "style.png" },
          { rel: "apple-touch-icon", href: "apple.png" },
          { rel: "icon", href: "/brand.svg" },
        ];
        "#,
    );

    let tsx_uri = resolve_project_icon_data_uri_uncached(dir_tsx.path())
        .expect("tsx should skip stylesheet and apple-touch-icon");
    let (tsx_mime, tsx_bytes) = decode_data_uri(&tsx_uri);
    assert_eq!(tsx_mime, "image/svg+xml");
    assert_eq!(tsx_bytes, real_tsx_svg);
}

#[test]
fn icns_resolution_selection_isolates_min_size_and_upper_bound_gates() {
    let png32 = make_png(32, 32, 0);
    let png64 = make_png(64, 64, 0);
    let png128 = make_png(128, 128, 0);

    let dir_desc = TempDir::new().expect("icns 128-64-32");
    write_bytes(
        dir_desc.path(),
        "AppIcon.icns",
        &make_icns(&[(b"ic07", &png128), (b"ic12", &png64), (b"ic05", &png32)]),
    );
    let uri_desc = resolve_project_icon_data_uri_uncached(dir_desc.path())
        .expect("should shrink from 128 to 64 and not drop to 32");
    assert_eq!(decode_data_uri(&uri_desc).1, png64);

    let dir_64_32 = TempDir::new().expect("icns 64-32");
    write_bytes(
        dir_64_32.path(),
        "AppIcon.icns",
        &make_icns(&[(b"ic12", &png64), (b"ic05", &png32)]),
    );
    let uri_64_32 =
        resolve_project_icon_data_uri_uncached(dir_64_32.path()).expect("should keep 64 over 32");
    assert_eq!(decode_data_uri(&uri_64_32).1, png64);

    let dir_64_128_32 = TempDir::new().expect("icns 64-128-32");
    write_bytes(
        dir_64_128_32.path(),
        "AppIcon.icns",
        &make_icns(&[(b"ic12", &png64), (b"ic07", &png128), (b"ic05", &png32)]),
    );
    let uri_64_128_32 = resolve_project_icon_data_uri_uncached(dir_64_128_32.path())
        .expect("should keep 64 against both 128 and 32");
    assert_eq!(decode_data_uri(&uri_64_128_32).1, png64);
}

#[test]
fn html_dir_fallback_isolates_html_extension_and_non_root_href() {
    let local_png = make_png(24, 24, 0);

    let dir_leading_slash = TempDir::new().expect("html leading slash");
    write_bytes(dir_leading_slash.path(), "src/local.png", &local_png);
    write_text(
        dir_leading_slash.path(),
        "src/index.html",
        r#"<link rel="icon" href="/local.png">"#,
    );
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_leading_slash.path()),
        None
    );

    let dir_tsx_link = TempDir::new().expect("tsx link relative href");
    write_bytes(dir_tsx_link.path(), "src/local.png", &local_png);
    write_text(
        dir_tsx_link.path(),
        "src/root.tsx",
        r#"export default function Root() { return <link rel="icon" href="local.png" />; }"#,
    );
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_tsx_link.path()),
        None
    );

    let dir_tsx_obj = TempDir::new().expect("tsx object literal relative href");
    write_bytes(dir_tsx_obj.path(), "src/local.png", &local_png);
    write_text(
        dir_tsx_obj.path(),
        "src/root.tsx",
        r#"export const links = () => [{ rel: "icon", href: "local.png" }];"#,
    );
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_tsx_obj.path()),
        None
    );
}

#[test]
fn protocol_relative_and_jsx_expression_hrefs_do_not_hit_matching_disk_files() {
    let dir_combined = TempDir::new().expect("protocol relative and jsx combined");
    let cdn_png = make_png(16, 16, 0);
    let dynamic_png = make_png(20, 20, 0);
    let real_svg = b"<svg id='after-ignored'/>";
    write_bytes(
        dir_combined.path(),
        "public/cdn.example.com/c.png",
        &cdn_png,
    );
    write_bytes(dir_combined.path(), "{dynamic.png}", &dynamic_png);
    write_bytes(dir_combined.path(), "public/{dynamic.png}", &dynamic_png);
    write_bytes(dir_combined.path(), "{dynamic.png", &dynamic_png);
    write_bytes(dir_combined.path(), "public/{dynamic.png", &dynamic_png);
    write_bytes(dir_combined.path(), "real.svg", real_svg);
    write_text(
        dir_combined.path(),
        "index.html",
        r#"
        <head>
          <link rel="icon" href="//cdn.example.com/c.png">
          <link rel="icon" href={dynamic.png}>
          <link rel="icon" href={dynamic.png?1}>
          <link rel="icon" href="real.svg">
        </head>
        "#,
    );

    let combined_uri = resolve_project_icon_data_uri_uncached(dir_combined.path())
        .expect("should skip // and jsx expression even when matching files exist");
    let (combined_mime, combined_bytes) = decode_data_uri(&combined_uri);
    assert_eq!(combined_mime, "image/svg+xml");
    assert_eq!(combined_bytes, real_svg);

    let dir_proto_only = TempDir::new().expect("protocol relative only");
    write_bytes(
        dir_proto_only.path(),
        "public/cdn.example.com/c.png",
        &cdn_png,
    );
    write_text(
        dir_proto_only.path(),
        "index.html",
        r#"<link rel="icon" href="//cdn.example.com/c.png">"#,
    );
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_proto_only.path()),
        None
    );

    let dir_jsx_only = TempDir::new().expect("jsx only");
    write_bytes(dir_jsx_only.path(), "{dynamic.png}", &dynamic_png);
    write_bytes(dir_jsx_only.path(), "public/{dynamic.png}", &dynamic_png);
    write_bytes(dir_jsx_only.path(), "{dynamic.png", &dynamic_png);
    write_bytes(dir_jsx_only.path(), "public/{dynamic.png", &dynamic_png);
    write_text(
        dir_jsx_only.path(),
        "index.html",
        r#"<link rel="icon" href={dynamic.png}><link rel="icon" href={dynamic.png?1}>"#,
    );
    assert_eq!(
        resolve_project_icon_data_uri_uncached(dir_jsx_only.path()),
        None
    );

    let dir_quoted_brace = TempDir::new().expect("quoted brace literal");
    let quoted_png = make_png(22, 22, 0);
    write_bytes(dir_quoted_brace.path(), "{quoted}.png", &quoted_png);
    write_text(
        dir_quoted_brace.path(),
        "index.html",
        r#"<link rel="icon" href="{quoted}.png">"#,
    );
    let quoted_uri = resolve_project_icon_data_uri_uncached(dir_quoted_brace.path())
        .expect("quoted href starting with brace must still resolve");
    assert_eq!(decode_data_uri(&quoted_uri).1, quoted_png);

    let dir_unquoted_plain = TempDir::new().expect("unquoted plain literal");
    let plain_png = make_png(26, 26, 0);
    write_bytes(dir_unquoted_plain.path(), "plain.png", &plain_png);
    write_text(
        dir_unquoted_plain.path(),
        "index.html",
        "<link rel=icon href=plain.png>",
    );
    let plain_uri = resolve_project_icon_data_uri_uncached(dir_unquoted_plain.path())
        .expect("unquoted href not starting with brace must still resolve");
    assert_eq!(decode_data_uri(&plain_uri).1, plain_png);
}
