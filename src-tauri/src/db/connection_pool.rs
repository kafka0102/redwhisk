use std::collections::HashMap;
use std::fs;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
#[cfg(not(unix))]
use std::time::SystemTime;

use rusqlite::Connection;

use super::{Database, DatabaseConfig, DatabaseError, DEFAULT_JOURNAL_SIZE_LIMIT_BYTES};

pub const MAX_IDLE_PER_BUCKET: usize = 6;
pub const MAX_POOL_BUCKETS: usize = 32;

#[cfg(unix)]
type DbFileIdentity = (u64, u64);
#[cfg(not(unix))]
type DbFileIdentity = (u64, Option<SystemTime>);

macro_rules! bump_stat {
    ($state:expr, $key:expr, $field:ident, $val:expr) => {{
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
        let key = normalize_data_dir(data_dir);
        let return_id = read_db_file_identity(&db.path);
        bump_stat!(lock_pool(), &key, cold_opens, 1);
        Self::wrap(db, key, return_id)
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
        let eligible_id = self.return_id.filter(|id| {
            db.connection.is_autocommit() && read_db_file_identity(&db.path) == Some(*id)
        });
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
    access_seq: u64,
    #[cfg(test)]
    stats: HashMap<PathBuf, PoolDirStats>,
}

impl PoolState {
    fn next_seq(&mut self) -> u64 {
        self.access_seq = self.access_seq.saturating_add(1);
        self.access_seq
    }

    fn remove_bucket_idle(&mut self, key: &Path) -> Vec<Database> {
        let Some(evicted) = self.buckets.remove(key) else {
            return Vec::new();
        };
        bump_stat!(self, key, discarded, evicted.idle.len());
        evicted.idle
    }
}

static POOL: LazyLock<Mutex<PoolState>> = LazyLock::new(|| Mutex::new(PoolState::default()));

fn lock_pool() -> MutexGuard<'static, PoolState> {
    POOL.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn normalize_data_dir(dir: &Path) -> PathBuf {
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
    let key = normalize_data_dir(data_dir);
    let id = read_db_file_identity(&DatabaseConfig::new(data_dir).path());
    drop({
        let mut state = lock_pool();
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
    drop(lock_pool().remove_bucket_idle(&normalize_data_dir(data_dir)));
}

/// 当且仅当目录已登记初始化且磁盘文件身份与登记一致时返回 `true`。
pub fn is_data_dir_initialized(data_dir: &Path) -> bool {
    read_db_file_identity(&DatabaseConfig::new(data_dir).path()).is_some_and(|disk_id| {
        lock_pool()
            .buckets
            .get(&normalize_data_dir(data_dir))
            .is_some_and(|b| b.init_id == Some(disk_id))
    })
}

/// 打开已初始化数据库的连接：优先复用同目录且同文件身份的空闲连接，
/// 池空时仅以 4 条会话级 PRAGMA 新建连接，绝不执行持久化 PRAGMA 或迁移。
pub fn open_initialized(config: &DatabaseConfig) -> Result<PooledDatabase, DatabaseError> {
    let key = normalize_data_dir(config.data_dir());
    let disk_id = read_db_file_identity(&config.path());
    drop({
        let mut state = lock_pool();
        let seq = state.next_seq();
        match (disk_id, state.buckets.get_mut(&key)) {
            (Some(id), Some(b)) if b.init_id == Some(id) => {
                b.seq = seq;
                if let Some(db) = b.idle.pop() {
                    bump_stat!(state, &key, pool_hits, 1);
                    return Ok(PooledDatabase::wrap(db, key, disk_id));
                }
                Vec::new()
            }
            (_, Some(_)) => state.remove_bucket_idle(&key),
            (_, None) => Vec::new(),
        }
    });

    let db = open_lightweight_connection(config)?;
    let key = normalize_data_dir(config.data_dir());
    let open_id = read_db_file_identity(&db.path);
    let return_id = {
        let mut state = lock_pool();
        bump_stat!(state, &key, cold_opens, 1);
        let seq = state.next_seq();
        match (open_id, state.buckets.get_mut(&key)) {
            (Some(id), Some(b)) if b.init_id == Some(id) => {
                b.seq = seq;
                Some(id)
            }
            _ => None,
        }
    };
    Ok(PooledDatabase::wrap(db, key, return_id))
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct PoolDirStats {
    pub cold_opens: usize,
    pub pool_hits: usize,
    pub returns: usize,
    pub discarded: usize,
}

#[cfg(test)]
pub(crate) fn pool_stats_for_dir(data_dir: &Path) -> PoolDirStats {
    let key = normalize_data_dir(data_dir);
    lock_pool().stats.get(&key).copied().unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn reset_pool_stats_for_dir(data_dir: &Path) {
    lock_pool().stats.remove(&normalize_data_dir(data_dir));
}
