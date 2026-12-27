use std::collections::HashMap;
use std::fs;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};
#[cfg(not(unix))]
use std::time::SystemTime;

use rusqlite::Connection;

use super::{Database, DatabaseConfig, DatabaseError, DEFAULT_JOURNAL_SIZE_LIMIT_BYTES};

pub const MAX_IDLE_PER_BUCKET: usize = 16;
pub const MAX_POOL_BUCKETS: usize = 32;
const MAX_CANONICAL_CACHE: usize = 128;

#[cfg(unix)]
type DbFileIdentity = (u64, u64);
#[cfg(not(unix))]
type DbFileIdentity = (u64, Option<SystemTime>);

macro_rules! bump_stat {
    ($state:ident, $key:expr, $field:ident, $val:expr) => {{
        #[cfg(test)]
        if $val > 0 {
            $state.stats.entry($key.to_path_buf()).or_default().$field += $val;
        }
        #[cfg(not(test))]
        let _ = (&$state, &$key, $val);
    }};
}

/// 受进程内轻量连接池管理的数据库句柄，析构时按初始化与文件身份条件自动归还或丢弃。
pub struct PooledDatabase {
    db: Option<Database>,
    key: PathBuf,
    // Some(id) 表示允许归还并须匹配该文件身份；None 表示未初始化/不可入池，析构直接丢弃。
    return_id: Option<DbFileIdentity>,
}

impl PooledDatabase {
    pub(super) fn managed_cold(db: Database, data_dir: &Path) -> Self {
        let (key, canon_calls) = resolve_canonical_dir(data_dir);
        let return_id = read_db_file_identity(&db.path);
        #[cfg(test)]
        {
            let mut state = lock_pool();
            bump_stat!(state, &key, canonicalize_calls, canon_calls);
            bump_stat!(state, &key, metadata_calls, 1);
            bump_stat!(state, &key, cold_opens, 1);
        }
        #[cfg(not(test))]
        let _ = canon_calls;
        Self::wrap(db, key, return_id)
    }

    /// 主动丢弃当前连接，跳过归还并计入 `discarded`（用于执行失败可能已污染的连接）。
    pub fn discard(mut self) {
        self.return_id = None;
        let db = self.db.take();
        #[cfg(test)]
        {
            let mut state = lock_pool();
            bump_stat!(state, &self.key, discarded, 1);
        }
        drop(db);
    }

    fn wrap(db: Database, key: PathBuf, return_id: Option<DbFileIdentity>) -> Self {
        Self {
            db: Some(db),
            key,
            return_id,
        }
    }
}

impl Deref for PooledDatabase {
    type Target = Database;
    fn deref(&self) -> &Self::Target {
        match self.db.as_ref() {
            Some(db) => db,
            None => unreachable!("PooledDatabase missing inner Database before Drop"),
        }
    }
}

impl DerefMut for PooledDatabase {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match self.db.as_mut() {
            Some(db) => db,
            None => unreachable!("PooledDatabase missing inner Database before Drop"),
        }
    }
}

impl Drop for PooledDatabase {
    fn drop(&mut self) {
        let Some(db) = self.db.take() else { return };
        let eligible_id = self.return_id.filter(|_| db.connection.is_autocommit());
        drop({
            let mut state = lock_pool();
            let seq = state.next_seq();
            match (eligible_id, state.buckets.get_mut(&self.key)) {
                (Some(id), Some(b))
                    if b.init_id == Some(id) && b.idle.len() < MAX_IDLE_PER_BUCKET =>
                {
                    b.seq = seq;
                    b.idle.push(db);
                    bump_stat!(state, &self.key, returns, 1);
                    None
                }
                _ => {
                    bump_stat!(state, &self.key, discarded, 1);
                    Some(db)
                }
            }
        });
    }
}

#[derive(Default)]
struct PoolBucket {
    init_id: Option<DbFileIdentity>,
    idle: Vec<Database>,
    seq: u64,
}

#[derive(Default)]
struct PoolState {
    buckets: HashMap<PathBuf, PoolBucket>,
    canonical_paths: HashMap<PathBuf, PathBuf>,
    access_seq: u64,
    #[cfg(test)]
    stats: HashMap<PathBuf, PoolDirStats>,
}

impl PoolState {
    fn next_seq(&mut self) -> u64 {
        self.access_seq = self.access_seq.saturating_add(1);
        self.access_seq
    }

    fn remove_canonical_entries(&mut self, data_dir: &Path, key: &Path) {
        self.canonical_paths
            .retain(|raw, canonical| raw != data_dir && raw != key && canonical != key);
    }

    fn remove_bucket_idle(&mut self, key: &Path) -> Vec<Database> {
        let Some(evicted) = self.buckets.remove(key) else {
            return Vec::new();
        };
        self.remove_canonical_entries(key, key);
        bump_invalidation_epoch();
        bump_stat!(self, key, discarded, evicted.idle.len());
        evicted.idle
    }
}

static POOL: LazyLock<Mutex<PoolState>> = LazyLock::new(|| Mutex::new(PoolState::default()));
static POOL_INVALIDATION_EPOCH: AtomicU64 = AtomicU64::new(1);
#[cfg(test)]
static POOL_EPOCH_TEST_LOCK: Mutex<()> = Mutex::new(());

/// 返回连接池失效代际，每次目录失效、身份不匹配清桶或桶被淘汰时递增。
pub(crate) fn pool_invalidation_epoch() -> u64 {
    POOL_INVALIDATION_EPOCH.load(Ordering::Acquire)
}

#[cfg(test)]
pub(crate) fn pool_epoch_test_lock() -> &'static Mutex<()> {
    &POOL_EPOCH_TEST_LOCK
}

fn bump_invalidation_epoch() {
    POOL_INVALIDATION_EPOCH.fetch_add(1, Ordering::AcqRel);
}

fn lock_pool() -> MutexGuard<'static, PoolState> {
    POOL.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn resolve_canonical_dir(dir: &Path) -> (PathBuf, usize) {
    if let Some(cached) = lock_pool().canonical_paths.get(dir).cloned() {
        return (cached, 0);
    }
    match fs::canonicalize(dir) {
        Ok(canonical) => {
            let mut state = lock_pool();
            if state.canonical_paths.len() >= MAX_CANONICAL_CACHE {
                state.canonical_paths.clear();
            }
            state
                .canonical_paths
                .insert(dir.to_path_buf(), canonical.clone());
            (canonical, 1)
        }
        // 缺失目录等规范化失败绝不入缓存，避免掩盖后续创建后的真实路径。
        Err(_) => (dir.to_path_buf(), 1),
    }
}

#[cfg(test)]
fn lookup_dir_key_readonly(dir: &Path) -> PathBuf {
    if let Some(cached) = lock_pool().canonical_paths.get(dir).cloned() {
        return cached;
    }
    fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
}

fn read_db_file_identity(path: &Path) -> Option<DbFileIdentity> {
    let metadata = fs::metadata(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((metadata.dev(), metadata.ino()))
    }
    #[cfg(not(unix))]
    Some((metadata.len(), metadata.modified().ok()))
}

fn open_lightweight_connection(config: &DatabaseConfig) -> Result<Database, DatabaseError> {
    fs::create_dir_all(config.data_dir()).map_err(|source| DatabaseError::CreateDataDir {
        path: config.data_dir().to_path_buf(),
        source,
    })?;
    let path = config.path();
    let connection = Connection::open(&path)
        .and_then(|conn| {
            conn.execute_batch(&format!(
                "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
                 PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = {DEFAULT_JOURNAL_SIZE_LIMIT_BYTES};"
            ))?;
            Ok(conn)
        })
        .map_err(|source| DatabaseError::OpenDatabase { path: path.clone(), source })?;
    Ok(Database { path, connection })
}

/// 标记指定目录已完成初始化并登记当前数据库文件身份，使后续连接进入复用池。
pub fn mark_data_dir_initialized(data_dir: &Path) {
    let (key, canon_calls) = resolve_canonical_dir(data_dir);
    let id = read_db_file_identity(&DatabaseConfig::new(data_dir).path());
    drop({
        let mut state = lock_pool();
        bump_stat!(state, &key, canonicalize_calls, canon_calls);
        bump_stat!(state, &key, metadata_calls, 1);
        let seq = state.next_seq();
        let mut evicted = Vec::new();
        if !state.buckets.contains_key(&key) && state.buckets.len() >= MAX_POOL_BUCKETS {
            if let Some(k) = state
                .buckets
                .iter()
                .min_by_key(|(_, b)| b.seq)
                .map(|(k, _)| k.clone())
            {
                evicted = state.remove_bucket_idle(&k);
            }
        }
        let bucket = state.buckets.entry(key.clone()).or_default();
        bucket.seq = seq;
        let mut stale = Vec::new();
        if bucket.init_id != id {
            stale = std::mem::take(&mut bucket.idle);
        }
        bucket.init_id = id;
        bump_stat!(state, &key, discarded, stale.len());
        (stale, evicted)
    });
}

/// 失效指定目录的空闲连接池与初始化登记（删库/重建时调用）。
pub fn invalidate_data_dir_pool(data_dir: &Path) {
    let (key, canon_calls) = resolve_canonical_dir(data_dir);
    drop({
        let mut state = lock_pool();
        bump_stat!(state, &key, canonicalize_calls, canon_calls);
        let had_bucket = state.buckets.contains_key(&key);
        state.remove_canonical_entries(data_dir, &key);
        let evicted = state.remove_bucket_idle(&key);
        if !had_bucket {
            bump_invalidation_epoch();
        }
        evicted
    });
}

/// 当且仅当目录已登记初始化且磁盘文件身份与登记一致时返回 `true`。
pub fn is_data_dir_initialized(data_dir: &Path) -> bool {
    let (key, canon_calls) = resolve_canonical_dir(data_dir);
    let disk_id = read_db_file_identity(&DatabaseConfig::new(data_dir).path());
    #[cfg(test)]
    let mut state = lock_pool();
    #[cfg(not(test))]
    let state = lock_pool();
    bump_stat!(state, &key, canonicalize_calls, canon_calls);
    bump_stat!(state, &key, metadata_calls, 1);
    disk_id.is_some_and(|id| {
        state
            .buckets
            .get(&key)
            .is_some_and(|b| b.init_id == Some(id))
    })
}

/// 打开已初始化数据库的连接：优先复用同目录且同文件身份的空闲连接，
/// 池空时仅以 4 条会话级 PRAGMA 新建连接，绝不执行持久化 PRAGMA 或迁移。
pub fn open_initialized(config: &DatabaseConfig) -> Result<PooledDatabase, DatabaseError> {
    open_initialized_inner(config, true)
}

/// 绕过空闲连接队列直接新建轻量连接；若目录已初始化且文件身份匹配则允许析构归还。
pub fn open_initialized_fresh(config: &DatabaseConfig) -> Result<PooledDatabase, DatabaseError> {
    open_initialized_inner(config, false)
}

fn open_initialized_inner(
    config: &DatabaseConfig,
    reuse_idle: bool,
) -> Result<PooledDatabase, DatabaseError> {
    let (key, canon_calls) = resolve_canonical_dir(config.data_dir());
    let disk_id = read_db_file_identity(&config.path());
    drop({
        let mut state = lock_pool();
        let seq = state.next_seq();
        match (disk_id, state.buckets.get_mut(&key)) {
            (Some(id), Some(b)) if b.init_id == Some(id) => {
                b.seq = seq;
                if reuse_idle {
                    if let Some(db) = b.idle.pop() {
                        bump_stat!(state, &key, canonicalize_calls, canon_calls);
                        bump_stat!(state, &key, metadata_calls, 1);
                        bump_stat!(state, &key, pool_hits, 1);
                        return Ok(PooledDatabase::wrap(db, key, Some(id)));
                    }
                }
                Vec::new()
            }
            (_, Some(_)) => state.remove_bucket_idle(&key),
            (_, None) => Vec::new(),
        }
    });

    let db = match open_lightweight_connection(config) {
        Ok(db) => db,
        Err(err) => {
            #[cfg(test)]
            {
                let mut state = lock_pool();
                bump_stat!(state, &key, canonicalize_calls, canon_calls);
                bump_stat!(state, &key, metadata_calls, 1);
            }
            return Err(err);
        }
    };
    // 仅当首次检查时文件不存在（disk_id 为 None）才重新读取规范路径与文件身份。
    let (final_key, open_id, total_canon, total_meta) = if disk_id.is_some() {
        (key, disk_id, canon_calls, 1)
    } else {
        let (resolved, extra_canon) = resolve_canonical_dir(config.data_dir());
        let id = read_db_file_identity(&db.path);
        (resolved, id, canon_calls + extra_canon, 2)
    };
    let return_id = {
        let mut state = lock_pool();
        bump_stat!(state, &final_key, canonicalize_calls, total_canon);
        bump_stat!(state, &final_key, metadata_calls, total_meta);
        bump_stat!(state, &final_key, cold_opens, 1);
        let seq = state.next_seq();
        match (open_id, state.buckets.get_mut(&final_key)) {
            (Some(id), Some(b)) if b.init_id == Some(id) => {
                b.seq = seq;
                Some(id)
            }
            _ => None,
        }
    };
    Ok(PooledDatabase::wrap(db, final_key, return_id))
}

/// 单次查池尝试借用已初始化连接；未初始化或文件身份不匹配时清理过期桶并返回 `Ok(None)`。
pub(super) fn try_open_initialized(
    config: &DatabaseConfig,
) -> Result<Option<PooledDatabase>, DatabaseError> {
    let (key, canon_calls) = resolve_canonical_dir(config.data_dir());
    let disk_id = read_db_file_identity(&config.path());
    let matched_id = {
        let mut state = lock_pool();
        bump_stat!(state, &key, canonicalize_calls, canon_calls);
        bump_stat!(state, &key, metadata_calls, 1);
        let seq = state.next_seq();
        match (disk_id, state.buckets.get_mut(&key)) {
            (Some(id), Some(b)) if b.init_id == Some(id) => {
                b.seq = seq;
                if let Some(db) = b.idle.pop() {
                    bump_stat!(state, &key, pool_hits, 1);
                    return Ok(Some(PooledDatabase::wrap(db, key, Some(id))));
                }
                id
            }
            (_, Some(_)) => {
                let evicted = state.remove_bucket_idle(&key);
                drop(state);
                drop(evicted);
                return Ok(None);
            }
            (_, None) => return Ok(None),
        }
    };

    let db = open_lightweight_connection(config)?;
    let return_id = {
        let mut state = lock_pool();
        bump_stat!(state, &key, cold_opens, 1);
        let seq = state.next_seq();
        match state.buckets.get_mut(&key) {
            Some(b) if b.init_id == Some(matched_id) => {
                b.seq = seq;
                Some(matched_id)
            }
            _ => None,
        }
    };
    Ok(Some(PooledDatabase::wrap(db, key, return_id)))
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct PoolDirStats {
    pub cold_opens: usize,
    pub pool_hits: usize,
    pub returns: usize,
    pub discarded: usize,
    pub canonicalize_calls: usize,
    pub metadata_calls: usize,
}

#[cfg(test)]
pub(crate) fn pool_stats_for_dir(data_dir: &Path) -> PoolDirStats {
    let key = lookup_dir_key_readonly(data_dir);
    lock_pool().stats.get(&key).copied().unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn reset_pool_stats_for_dir(data_dir: &Path) {
    let key = lookup_dir_key_readonly(data_dir);
    lock_pool().stats.remove(&key);
}
