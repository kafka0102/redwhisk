//! 会话 JSONL 持久化日志句柄与外部轮转/偏移同步。

use std::fs::{self, File};
use std::io::{self, Seek, SeekFrom, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

use crate::types::agent_session_stream::AgentStreamEventEnvelope;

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
}

impl PersistentLogFile {
    /// 丢弃已缓存文件句柄与偏移，下次写入时按需重开。
    pub(crate) fn reset(&mut self) {
        self.file = None;
        self.current_offset = 0;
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
    pub(crate) fn append_envelope(
        &mut self,
        log_path: Option<&str>,
        mut open_file: impl FnMut() -> io::Result<File>,
        envelope: &AgentStreamEventEnvelope,
    ) -> io::Result<u64> {
        let mut payload = serde_json::to_vec(envelope)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
        payload.push(b'\n');

        self.ensure_open_and_sync(log_path, &mut open_file)?;

        match self.write_payload(&payload) {
            Ok(offset) => Ok(offset),
            Err(_) => {
                self.reset();
                self.ensure_open_and_sync(log_path, &mut open_file)?;
                self.write_payload(&payload)
            }
        }
    }

    fn ensure_open_and_sync(
        &mut self,
        log_path: Option<&str>,
        open_file: &mut dyn FnMut() -> io::Result<File>,
    ) -> io::Result<()> {
        if let (Some(_), Some(path)) = (self.file.as_ref(), log_path) {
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

        if self.file.is_none() {
            let mut file = open_file()?;
            let offset = file.seek(SeekFrom::End(0))?;
            #[cfg(unix)]
            let identity = Some(file_identity(&file.metadata()?));
            self.file = Some(file);
            self.current_offset = offset;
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
                Ok(offset)
            }
            Err(err) => {
                self.reset();
                Err(err)
            }
        }
    }
}
