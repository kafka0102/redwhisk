//! Antigravity `conversation_summaries.db` 只读连接复用与文件签名缓存。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};

#[path = "summaries_db_running_query.rs"]
pub(crate) mod running_query;

pub(crate) const CONVERSATION_SUMMARIES_DB: &str = "conversation_summaries.db";
const SQLITE_BUSY_TIMEOUT_MS: u64 = 200;

/// 单个文件的签名快照，用于判定是否缺失、变更或被替换。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileSignature {
    pub(crate) exists: bool,
    pub(crate) len: u64,
    pub(crate) modified_ns: Option<u128>,
    pub(crate) dev: u64,
    pub(crate) ino: u64,
}

impl FileSignature {
    pub(crate) const MISSING: Self = Self {
        exists: false,
        len: 0,
        modified_ns: None,
        dev: 0,
        ino: 0,
    };

    pub(crate) fn from_path(path: &Path) -> Self {
        let Ok(meta) = fs::metadata(path) else {
            return Self::MISSING;
        };
        if !meta.is_file() {
            return Self::MISSING;
        }
        let len = meta.len();
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos());
        let (dev, ino) = file_dev_ino(&meta);
        Self {
            exists: true,
            len,
            modified_ns,
            dev,
            ino,
        }
    }
}

#[cfg(unix)]
fn file_dev_ino(meta: &fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

#[cfg(not(unix))]
fn file_dev_ino(_meta: &fs::Metadata) -> (u64, u64) {
    (0, 0)
}

/// 主库文件与 `-wal` 文件的联合签名。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SummariesDbSignature {
    pub(crate) main_db: FileSignature,
    pub(crate) wal_file: FileSignature,
}

impl SummariesDbSignature {
    pub(crate) fn from_db_path(db_path: &Path) -> Self {
        Self {
            main_db: FileSignature::from_path(db_path),
            wal_file: FileSignature::from_path(&wal_path_for(db_path)),
        }
    }

    pub(crate) fn same_main_identity(&self, other: &Self) -> bool {
        self.main_db.exists
            && other.main_db.exists
            && self.main_db.dev == other.main_db.dev
            && self.main_db.ino == other.main_db.ino
    }
}

pub(crate) fn wal_path_for(db_path: &Path) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push("-wal");
    PathBuf::from(os)
}

fn open_summaries_db_connection(db_path: &Path) -> Option<Connection> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS));
    Some(conn)
}

/// 无缓存场景的一次性只读打开入口（先校验普通文件）。
pub(crate) fn open_summaries_db_readonly_path(db_path: &Path) -> Option<Connection> {
    if !db_path.is_file() {
        return None;
    }
    open_summaries_db_connection(db_path)
}

/// 评估 `conversation_summaries` 单节点是否处于运行态（`killed` 优先判定为停机）。
pub(crate) fn evaluate_summary_is_running(
    status: Option<&str>,
    not_fully_idle: bool,
    killed: bool,
) -> bool {
    if killed {
        return false;
    }
    let status_running = status
        .map(str::trim)
        .is_some_and(|value| value.eq_ignore_ascii_case("CASCADE_RUN_STATUS_RUNNING"));
    status_running || not_fully_idle
}

pub(crate) fn value_ref_to_bool(value: ValueRef<'_>) -> bool {
    match value {
        ValueRef::Null | ValueRef::Blob(_) => false,
        ValueRef::Integer(num) => num != 0,
        ValueRef::Real(num) => num != 0.0 && !num.is_nan(),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .map(str::trim)
            .is_some_and(|text| text.eq_ignore_ascii_case("true") || text == "1"),
    }
}

pub(crate) fn value_ref_to_string(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).trim().to_string(),
        ValueRef::Integer(num) => num.to_string(),
        ValueRef::Real(num) => num.to_string(),
        ValueRef::Null | ValueRef::Blob(_) => String::new(),
    }
}

pub(crate) fn value_ref_to_trimmed_string(value: ValueRef<'_>) -> Option<String> {
    let text = value_ref_to_string(value);
    (!text.is_empty()).then_some(text)
}

/// 缓存命中与连接复用统计（供测试断言）。
#[cfg(test)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SummariesDbCacheStats {
    pub(crate) open_count: u64,
    pub(crate) query_count: u64,
    pub(crate) cache_hit_count: u64,
}

/// 按主库与 `-wal` 文件签名缓存只读 SQLite 连接与查询快照。
pub(crate) struct SummariesDbCache<T> {
    db_path: Option<PathBuf>,
    signature: Option<SummariesDbSignature>,
    conn: Option<Connection>,
    snapshots: HashMap<String, Option<T>>,
    #[cfg(test)]
    stats: SummariesDbCacheStats,
}

impl<T> Default for SummariesDbCache<T> {
    fn default() -> Self {
        Self {
            db_path: None,
            signature: None,
            conn: None,
            snapshots: HashMap::new(),
            #[cfg(test)]
            stats: SummariesDbCacheStats::default(),
        }
    }
}

/// 单次缓存查询结果，区分是否重查数据库与目标值是否发生逻辑变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CachedQueryResult<T> {
    pub(crate) value: Option<T>,
    pub(crate) queried: bool,
    pub(crate) value_changed: bool,
}

impl<T: Clone> SummariesDbCache<T> {
    /// 按主库与 `-wal` 文件签名查询缓存快照；返回 `(value, refreshed)`。
    pub(crate) fn query_by_db_path<F>(
        &mut self,
        db_path: &Path,
        key: &str,
        query_fn: F,
    ) -> (Option<T>, bool)
    where
        F: FnOnce(&Connection) -> Option<T>,
    {
        let result = self.query_by_db_path_inner(db_path, key, query_fn, |_, _| false);
        (result.value, result.queried)
    }

    fn query_by_db_path_inner<F>(
        &mut self,
        db_path: &Path,
        key: &str,
        query_fn: F,
        changed_fn: impl FnOnce(Option<&Option<T>>, &Option<T>) -> bool,
    ) -> CachedQueryResult<T>
    where
        F: FnOnce(&Connection) -> Option<T>,
    {
        let next_sig = SummariesDbSignature::from_db_path(db_path);
        let same_path = self.db_path.as_deref() == Some(db_path);
        if !next_sig.main_db.exists {
            let had_value = same_path && self.snapshots.get(key).is_some_and(Option::is_some);
            self.clear();
            return CachedQueryResult {
                value: None,
                queried: false,
                value_changed: had_value,
            };
        }

        if same_path && self.signature == Some(next_sig) {
            if let Some(cached) = self.snapshots.get(key) {
                #[cfg(test)]
                {
                    self.stats.cache_hit_count = self.stats.cache_hit_count.saturating_add(1);
                }
                return CachedQueryResult {
                    value: cached.clone(),
                    queried: false,
                    value_changed: false,
                };
            }
            let Some(conn) = self.conn.as_ref() else {
                #[cfg(test)]
                {
                    self.stats.cache_hit_count = self.stats.cache_hit_count.saturating_add(1);
                }
                return CachedQueryResult {
                    value: None,
                    queried: false,
                    value_changed: false,
                };
            };
            #[cfg(test)]
            {
                self.stats.query_count = self.stats.query_count.saturating_add(1);
            }
            let value = query_fn(conn);
            let value_changed = changed_fn(None, &value);
            self.snapshots.insert(key.to_string(), value.clone());
            return CachedQueryResult {
                value,
                queried: true,
                value_changed,
            };
        }

        let can_reuse_conn = same_path
            && self.conn.is_some()
            && self
                .signature
                .is_some_and(|prev| prev.same_main_identity(&next_sig));
        let prev = if same_path {
            self.snapshots.remove(key)
        } else {
            None
        };
        self.snapshots.clear();
        self.db_path = Some(db_path.to_path_buf());
        self.signature = Some(next_sig);
        if !can_reuse_conn {
            self.conn = None;
            #[cfg(test)]
            {
                self.stats.open_count = self.stats.open_count.saturating_add(1);
            }
            self.conn = open_summaries_db_connection(db_path);
        }
        let Some(conn) = self.conn.as_ref() else {
            return CachedQueryResult {
                value: None,
                queried: false,
                value_changed: false,
            };
        };
        #[cfg(test)]
        {
            self.stats.query_count = self.stats.query_count.saturating_add(1);
        }
        let value = query_fn(conn);
        let value_changed = changed_fn(prev.as_ref(), &value);
        self.snapshots.insert(key.to_string(), value.clone());
        CachedQueryResult {
            value,
            queried: true,
            value_changed,
        }
    }

    pub(crate) fn retain_keys(&mut self, mut keep: impl FnMut(&str) -> bool) {
        self.snapshots.retain(|key, _| keep(key));
    }

    fn clear(&mut self) {
        self.db_path = None;
        self.signature = None;
        self.conn = None;
        self.snapshots.clear();
    }

    #[cfg(test)]
    pub(crate) fn stats(&self) -> SummariesDbCacheStats {
        self.stats
    }

    #[cfg(test)]
    pub(crate) fn snapshot_count(&self) -> usize {
        self.snapshots.len()
    }
}

impl<T: Clone + PartialEq> SummariesDbCache<T> {
    /// 按主库与 `-wal` 签名查询，同时返回目标键的值是否真实变化。
    pub(crate) fn query_by_db_path_with_change<F>(
        &mut self,
        db_path: &Path,
        key: &str,
        query_fn: F,
    ) -> CachedQueryResult<T>
    where
        F: FnOnce(&Connection) -> Option<T>,
    {
        self.query_by_db_path_inner(db_path, key, query_fn, |prev, value| match prev {
            Some(old) => old != value,
            None => value.is_some(),
        })
    }
}

#[cfg(test)]
#[path = "summaries_db_cache_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "summaries_db_running_query_tests.rs"]
mod running_query_tests;
