use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use regex::Regex;

const MAX_REGULAR_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_ICNS_BYTES: usize = 8 * 1024 * 1024;
const ICON_SOURCE_SCAN_BYTES: u64 = 128 * 1024;
const ICNS_HEADER_BYTES: usize = 8;
const ICNS_MIN_SIZE: u32 = 64;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const DEFAULT_CACHE_CAPACITY: usize = 256;
const POSITIVE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);

const STATIC_CANDIDATES: &[&str] = &[
    "favicon.svg",
    "favicon.ico",
    "favicon.png",
    "public/favicon.svg",
    "public/favicon.ico",
    "public/favicon.png",
    "app/favicon.ico",
    "app/favicon.png",
    "app/icon.svg",
    "app/icon.png",
    "app/icon.ico",
    "src/favicon.ico",
    "src/favicon.svg",
    "src/app/favicon.ico",
    "src/app/icon.svg",
    "src/app/icon.png",
    "assets/icon.svg",
    "assets/icon.png",
    "assets/logo.svg",
    "assets/logo.png",
    ".idea/icon.svg",
    "Resources/AppIcon.icns",
    "AppIcon.icns",
];

const ICON_SOURCE_FILES: &[&str] = &[
    "index.html",
    "public/index.html",
    "app/routes/__root.tsx",
    "src/routes/__root.tsx",
    "app/root.tsx",
    "src/root.tsx",
    "src/index.html",
];

const FALLBACK_CANDIDATES: &[&str] = &[
    "src-tauri/icons/32x32.png",
    "src-tauri/icons/128x128.png",
    "src-tauri/icons/icon.png",
    "src-tauri/icons/icon.ico",
    "src-tauri/icons/icon.icns",
    "web/favicon.png",
];

#[derive(Debug, Clone)]
struct CachedIcon {
    resolved_path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
    data_uri: String,
}

#[derive(Debug, Default)]
struct CacheInner {
    entries: HashMap<PathBuf, (Option<CachedIcon>, Instant)>,
    order: VecDeque<PathBuf>,
}

#[derive(Debug, Default)]
pub struct ProjectIconCache {
    inner: Mutex<CacheInner>,
    #[cfg(test)]
    hits: AtomicUsize,
    #[cfg(test)]
    misses: AtomicUsize,
}

impl ProjectIconCache {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.inner.lock().map(|g| g.entries.len()).unwrap_or(0)
    }

    #[cfg(test)]
    pub(super) fn stats(&self) -> (usize, usize) {
        (
            self.hits.load(Ordering::Relaxed),
            self.misses.load(Ordering::Relaxed),
        )
    }

    fn take_fresh(&self, key: &Path, now: Instant) -> Option<Option<CachedIcon>> {
        let mut guard = self.inner.lock().ok()?;
        let (value, cached_at) = guard.entries.get(key)?.clone();
        let ttl = if value.is_some() {
            POSITIVE_CACHE_TTL
        } else {
            NEGATIVE_CACHE_TTL
        };
        if now.saturating_duration_since(cached_at) >= ttl {
            guard.entries.remove(key);
            guard.order.retain(|item| item != key);
            return None;
        }
        Some(value)
    }

    fn store(&self, key: PathBuf, value: Option<CachedIcon>, now: Instant) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if guard.entries.contains_key(&key) {
            guard.order.retain(|item| item != &key);
        } else {
            while guard.entries.len() >= DEFAULT_CACHE_CAPACITY {
                let Some(oldest) = guard.order.pop_front() else {
                    break;
                };
                guard.entries.remove(&oldest);
            }
        }
        guard.order.push_back(key.clone());
        guard.entries.insert(key, (value, now));
    }
}

#[cfg(test)]
pub(crate) fn resolve_project_icon_data_uri_uncached(repo_root: &Path) -> Option<String> {
    resolve_uncached_entry(repo_root).map(|item| item.data_uri)
}

pub(crate) fn resolve_project_icon_data_uri(
    repo_root: &Path,
    cache: &ProjectIconCache,
) -> Option<String> {
    resolve_project_icon_data_uri_at(repo_root, cache, Instant::now())
}

pub(crate) fn resolve_project_icon_data_uri_at(
    repo_root: &Path,
    cache: &ProjectIconCache,
    now: Instant,
) -> Option<String> {
    let key = repo_root.to_path_buf();
    if let Some(cached) = cache.take_fresh(&key, now) {
        match cached {
            Some(icon) if is_cached_icon_unchanged(&icon) => {
                #[cfg(test)]
                cache.hits.fetch_add(1, Ordering::Relaxed);
                return Some(icon.data_uri);
            }
            Some(_) => {
                if let Ok(mut guard) = cache.inner.lock() {
                    guard.entries.remove(&key);
                    guard.order.retain(|item| item != &key);
                }
            }
            None => {
                #[cfg(test)]
                cache.hits.fetch_add(1, Ordering::Relaxed);
                return None;
            }
        }
    }

    #[cfg(test)]
    cache.misses.fetch_add(1, Ordering::Relaxed);
    let resolved = resolve_uncached_entry(repo_root);
    let data_uri = resolved.as_ref().map(|item| item.data_uri.clone());
    cache.store(key, resolved, now);
    data_uri
}

fn is_cached_icon_unchanged(icon: &CachedIcon) -> bool {
    fs::metadata(&icon.resolved_path).is_ok_and(|meta| {
        meta.is_file() && meta.len() == icon.len && meta.modified().ok() == icon.modified
    })
}

fn resolve_uncached_entry(repo_root: &Path) -> Option<CachedIcon> {
    let canonical_root = fs::canonicalize(repo_root).ok()?;
    if !fs::metadata(&canonical_root).ok()?.is_dir() {
        return None;
    }
    find_existing_icon(&canonical_root, STATIC_CANDIDATES)
        .or_else(|| {
            ICON_SOURCE_FILES
                .iter()
                .find_map(|source| find_icon_from_source(&canonical_root, source))
        })
        .or_else(|| find_existing_icon(&canonical_root, FALLBACK_CANDIDATES))
}

fn find_existing_icon<S: AsRef<str>>(
    canonical_root: &Path,
    candidates: &[S],
) -> Option<CachedIcon> {
    candidates
        .iter()
        .find_map(|c| try_load_candidate(canonical_root, c.as_ref()))
}

fn resolve_safe_file(canonical_root: &Path, relative_path: &str) -> Option<PathBuf> {
    if relative_path.is_empty() || relative_path.contains('\0') {
        return None;
    }
    let rel = Path::new(relative_path);
    if rel
        .components()
        .any(|c| matches!(c, Component::RootDir | Component::Prefix(_)))
    {
        return None;
    }
    let canonical_file = fs::canonicalize(canonical_root.join(rel)).ok()?;
    if !canonical_file.starts_with(canonical_root) || !fs::metadata(&canonical_file).ok()?.is_file()
    {
        return None;
    }
    Some(canonical_file)
}

fn try_load_candidate(canonical_root: &Path, relative_path: &str) -> Option<CachedIcon> {
    let path = resolve_safe_file(canonical_root, relative_path)?;
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    let max_read = if ext == "icns" {
        MAX_ICNS_BYTES
    } else {
        MAX_REGULAR_IMAGE_BYTES
    };
    if meta.len() > max_read as u64 {
        return None;
    }
    let raw = fs::read(&path).ok()?;
    if raw.is_empty() || raw.len() > max_read {
        return None;
    }
    let (mime, payload) = if ext == "icns" {
        let png = extract_icns_png(&raw, ICNS_MIN_SIZE)?;
        if png.is_empty() || png.len() > MAX_REGULAR_IMAGE_BYTES {
            return None;
        }
        ("image/png", png)
    } else {
        (mime_for_extension(&ext)?, raw)
    };
    Some(CachedIcon {
        resolved_path: path,
        len: meta.len(),
        modified: meta.modified().ok(),
        data_uri: format!("data:{mime};base64,{}", STANDARD.encode(payload)),
    })
}

fn mime_for_extension(ext: &str) -> Option<&'static str> {
    match ext {
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "ico" => Some("image/x-icon"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn extract_icns_png(bytes: &[u8], min_size: u32) -> Option<Vec<u8>> {
    if bytes.len() < ICNS_HEADER_BYTES || &bytes[0..4] != b"icns" {
        return None;
    }
    let declared_len = u32::from_be_bytes(bytes[4..8].try_into().ok()?) as usize;
    if declared_len < ICNS_HEADER_BYTES {
        return None;
    }
    let end = declared_len.min(bytes.len());
    let (mut offset, mut best) = (ICNS_HEADER_BYTES, None::<(&[u8], u32)>);
    while offset + ICNS_HEADER_BYTES <= end {
        let chunk_len = u32::from_be_bytes(bytes[offset + 4..offset + 8].try_into().ok()?) as usize;
        if chunk_len < ICNS_HEADER_BYTES || offset + chunk_len > end {
            break;
        }
        let entry = &bytes[offset + ICNS_HEADER_BYTES..offset + chunk_len];
        offset += chunk_len;
        if entry.len() < 24
            || entry.len() > MAX_REGULAR_IMAGE_BYTES
            || &entry[0..8] != PNG_MAGIC
            || &entry[12..16] != b"IHDR"
        {
            continue;
        }
        let width = u32::from_be_bytes(entry[16..20].try_into().ok()?);
        if width == 0 {
            continue;
        }
        let is_better = match best {
            None => true,
            Some((_, bw)) if bw < min_size => width > bw,
            Some((_, bw)) => width >= min_size && width < bw,
        };
        if is_better {
            best = Some((entry, width));
        }
    }
    best.map(|(png, _)| png.to_vec())
}

fn find_icon_from_source(canonical_root: &Path, source_file: &str) -> Option<CachedIcon> {
    let source_path = resolve_safe_file(canonical_root, source_file)?;
    let mut buf = Vec::new();
    File::open(source_path)
        .ok()?
        .take(ICON_SOURCE_SCAN_BYTES)
        .read_to_end(&mut buf)
        .ok()?;
    let text = String::from_utf8_lossy(&buf);
    extract_icon_hrefs(&text)
        .into_iter()
        .find_map(|href| find_existing_icon(canonical_root, &resolve_icon_href(&href, source_file)))
}

fn extract_icon_hrefs(source: &str) -> Vec<String> {
    let comment_re = Regex::new(r"(?s)<!--(?:.*?-->|.*)").expect("valid comment regex");
    let cleaned = comment_re.replace_all(source, "");
    let link_re = Regex::new(r"(?i)<link\s").expect("valid link regex");
    let attr_re = Regex::new(
        r#"(?i)([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[^}]*\})|([^\s>/]+)))?"#,
    )
    .expect("valid attr regex");
    let mut hrefs = Vec::new();
    let mut cursor = 0usize;
    while let Some(found) = link_re.find_at(&cleaned, cursor) {
        let (tag_body, next_idx) = scan_link_tag(&cleaned, found.end());
        if let Some(href) = parse_link_attributes(tag_body, &attr_re) {
            hrefs.push(href);
        }
        cursor = next_idx;
    }
    hrefs.extend(extract_object_literal_hrefs(&cleaned));
    hrefs
}

fn scan_link_tag(source: &str, start: usize) -> (&str, usize) {
    let bytes = source.as_bytes();
    let (mut i, mut quote, mut depth) = (start, None, 0usize);
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else {
            match b {
                b'"' | b'\'' => quote = Some(b),
                b'{' => depth += 1,
                b'}' => depth = depth.saturating_sub(1),
                b'>' if depth == 0 => return (&source[start..i], i + 1),
                _ => {}
            }
        }
        i += 1;
    }
    (&source[start..], bytes.len())
}

fn is_icon_rel(rel: &str) -> bool {
    rel.split_whitespace()
        .any(|t| t.eq_ignore_ascii_case("icon"))
}

fn strip_query_hash(href: &str) -> Option<String> {
    let stripped = href.split(['?', '#']).next()?.trim();
    (!stripped.is_empty()).then(|| stripped.to_string())
}

fn parse_link_attributes(tag_body: &str, attr_re: &Regex) -> Option<String> {
    let (mut rel_value, mut href_value) = (None, None);
    for cap in attr_re.captures_iter(tag_body) {
        let name = cap.get(1)?.as_str().to_ascii_lowercase();
        let quoted = cap.get(2).or_else(|| cap.get(3));
        let value = quoted
            .or_else(|| cap.get(4))
            .or_else(|| cap.get(5))
            .map(|m| m.as_str().to_string())
            .unwrap_or_default();
        if name == "rel" && rel_value.is_none() {
            rel_value = Some(value);
        } else if name == "href" && href_value.is_none() {
            href_value = Some((value, quoted.is_some()));
        }
    }
    if !is_icon_rel(&rel_value?) {
        return None;
    }
    let (href, is_quoted) = href_value?;
    if !is_quoted && href.starts_with('{') {
        return None;
    }
    strip_query_hash(&href)
}

fn extract_object_literal_hrefs(source: &str) -> Vec<String> {
    let rel_re = Regex::new(r#"(?i)(?:^|[\s,{])(?:"rel"|'rel'|rel)\s*:\s*(?:"([^"]*)"|'([^']*)')"#)
        .expect("valid rel regex");
    let href_re =
        Regex::new(r#"(?i)(?:^|[\s,{])(?:"href"|'href'|href)\s*:\s*(?:"([^"]*)"|'([^']*)')"#)
            .expect("valid href regex");
    source
        .split('}')
        .filter_map(|chunk| {
            let block = chunk
                .rsplit_once('{')
                .map(|(_, tail)| tail)
                .unwrap_or(chunk);
            let rel_cap = rel_re.captures(block)?;
            let rel_val = rel_cap.get(1).or_else(|| rel_cap.get(2))?.as_str();
            if !is_icon_rel(rel_val) {
                return None;
            }
            let href_cap = href_re.captures(block)?;
            let href_val = href_cap.get(1).or_else(|| href_cap.get(2))?.as_str();
            strip_query_hash(href_val)
        })
        .collect()
}

fn resolve_icon_href(href: &str, source_file: &str) -> Vec<String> {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.starts_with("//") {
        return Vec::new();
    }
    if let Some((scheme, _)) = trimmed.split_once(':') {
        let mut chars = scheme.chars();
        if chars.next().is_some_and(|c| c.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
        {
            return Vec::new();
        }
    }
    let clean = percent_decode(trimmed.strip_prefix('/').unwrap_or(trimmed));
    if clean.is_empty() || clean.contains('\0') {
        return Vec::new();
    }
    let mut candidates = vec![format!("public/{clean}"), clean.clone()];
    if source_file.ends_with(".html") && !trimmed.starts_with('/') {
        if let Some((html_dir, _)) = source_file.rsplit_once('/') {
            if !html_dir.is_empty() {
                candidates.push(format!("{html_dir}/{clean}"));
            }
        }
    }
    candidates
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(bytes.len()), 0);
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
#[path = "repo_icon_tests.rs"]
mod tests;
