//! 会话 JSONL 持久化日志句柄与外部轮转/偏移同步。

use std::fs::{self, File};
use std::io::{self, Seek, SeekFrom, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::time::{Duration, Instant};

use crate::types::agent_session_stream::AgentStreamEventEnvelope;

/// 默认允许不执行路径 `fs::metadata` 的最长间隔（1 秒）。
pub(crate) const DEFAULT_METADATA_SYNC_INTERVAL: Duration = Duration::from_secs(1);
/// 默认允许不执行路径 `fs::metadata` 的最大连续写盘次数。
pub(crate) const DEFAULT_METADATA_SYNC_MAX_WRITES: u64 = 64;

/// `PersistentLogFile` 同步路径元数据的降频策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MetadataSyncPolicy {
    pub(crate) interval: Duration,
    pub(crate) max_writes_between_syncs: u64,
}

impl Default for MetadataSyncPolicy {
    fn default() -> Self {
        Self {
            interval: DEFAULT_METADATA_SYNC_INTERVAL,
            max_writes_between_syncs: DEFAULT_METADATA_SYNC_MAX_WRITES,
        }
    }
}

#[cfg(test)]
impl MetadataSyncPolicy {
    pub(crate) fn always() -> Self {
        Self {
            interval: Duration::ZERO,
            max_writes_between_syncs: 1,
        }
    }
}

#[cfg(unix)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileIdentity {
    dev: u64,
    ino: u64,
}

#[cfg(unix)]
fn file_identity(meta: &fs::Metadata) -> FileIdentity {
    FileIdentity {
        dev: meta.dev(),
        ino: meta.ino(),
    }
}

/// 跨事件复用的持久化会话日志文件句柄。
#[derive(Debug, Default)]
pub(crate) struct PersistentLogFile {
    file: Option<File>,
    current_offset: u64,
    #[cfg(unix)]
    identity: Option<FileIdentity>,
    last_metadata_sync_at: Option<Instant>,
    writes_since_sync: u64,
    #[cfg(test)]
    policy: MetadataSyncPolicy,
    #[cfg(test)]
    metadata_sync_count: usize,
}

impl PersistentLogFile {
    pub(crate) fn current_offset(&self) -> u64 {
        self.current_offset
    }

    #[cfg(test)]
    pub(crate) fn set_metadata_sync_policy(&mut self, policy: MetadataSyncPolicy) {
        self.policy = policy;
    }

    #[cfg(test)]
    pub(crate) fn metadata_sync_count(&self) -> usize {
        self.metadata_sync_count
    }

    /// 丢弃已缓存文件句柄与偏移，下次写入时按需重开。
    pub(crate) fn reset(&mut self) {
        self.file = None;
        self.current_offset = 0;
        self.last_metadata_sync_at = None;
        self.writes_since_sync = 0;
        #[cfg(unix)]
        {
            self.identity = None;
        }
    }

    /// 刷出底层缓冲并释放文件句柄。
    pub(crate) fn flush_and_close(&mut self) -> io::Result<()> {
        let result = if let Some(file) = self.file.as_mut() {
            file.flush()
        } else {
            Ok(())
        };
        self.reset();
        result
    }

    /// 将 `envelope` 序列化为单缓冲区写入日志，返回该行起始字节偏移。
    ///
    /// 若写入或刷新报 `io::Error`，自动丢弃旧句柄重开并重试一次。
    pub(crate) fn append_envelope_at(
        &mut self,
        log_path: Option<&str>,
        mut open_file: impl FnMut() -> io::Result<File>,
        envelope: &AgentStreamEventEnvelope,
        now: Instant,
    ) -> io::Result<u64> {
        let mut payload = serde_json::to_vec(envelope)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        payload.push(b'\n');

        self.ensure_open_and_sync(log_path, &mut open_file, now)?;

        match self.write_payload(&payload) {
            Ok(offset) => Ok(offset),
            Err(_) => {
                self.reset();
                self.ensure_open_and_sync(log_path, &mut open_file, now)?;
                self.write_payload(&payload)
            }
        }
    }

    fn sync_policy(&self) -> MetadataSyncPolicy {
        #[cfg(test)]
        {
            self.policy
        }
        #[cfg(not(test))]
        {
            MetadataSyncPolicy::default()
        }
    }

    fn should_sync_metadata(&self, policy: MetadataSyncPolicy, now: Instant) -> bool {
        self.writes_since_sync >= policy.max_writes_between_syncs
            || self
                .last_metadata_sync_at
                .is_none_or(|last| now.saturating_duration_since(last) >= policy.interval)
    }

    fn ensure_open_and_sync(
        &mut self,
        log_path: Option<&str>,
        open_file: &mut dyn FnMut() -> io::Result<File>,
        now: Instant,
    ) -> io::Result<()> {
        let policy = self.sync_policy();
        if let (Some(_), Some(path)) = (self.file.as_ref(), log_path) {
            if self.should_sync_metadata(policy, now) {
                #[cfg(test)]
                {
                    self.metadata_sync_count += 1;
                }
                self.last_metadata_sync_at = Some(now);
                self.writes_since_sync = 0;
                match fs::metadata(path) {
                    Err(_) => self.reset(),
                    Ok(meta) => {
                        #[cfg(unix)]
                        let identity_changed = self.identity != Some(file_identity(&meta));
                        #[cfg(not(unix))]
                        let identity_changed = false;

                        if identity_changed {
                            self.reset();
                        } else if meta.len() != self.current_offset {
                            let seek_result = self
                                .file
                                .as_mut()
                                .expect("opened log file")
                                .seek(SeekFrom::End(0));
                            match seek_result {
                                Ok(offset) => self.current_offset = offset,
                                Err(_) => self.reset(),
                            }
                        }
                    }
                }
            }
        }

        if self.file.is_none() {
            let mut file = open_file()?;
            let offset = file.seek(SeekFrom::End(0))?;
            #[cfg(unix)]
            let identity = Some(file_identity(&file.metadata()?));
            self.file = Some(file);
            self.current_offset = offset;
            self.last_metadata_sync_at = Some(now);
            self.writes_since_sync = 0;
            #[cfg(unix)]
            {
                self.identity = identity;
            }
        }

        Ok(())
    }

    fn write_payload(&mut self, payload: &[u8]) -> io::Result<u64> {
        let offset = self.current_offset;
        let file = self.file.as_mut().expect("opened log file");
        match file.write_all(payload).and_then(|()| file.flush()) {
            Ok(()) => {
                self.current_offset = offset + payload.len() as u64;
                self.writes_since_sync = self.writes_since_sync.saturating_add(1);
                Ok(offset)
            }
            Err(err) => {
                self.reset();
                Err(err)
            }
        }
    }
}
