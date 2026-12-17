use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::host::{LanguageHost, SpawnLanguageHostError};
use super::resolver::{
    resolve_language_runtime, BundledLanguageRuntime, LanguageRuntime, ResolveLanguageRuntimeError,
};
use crate::types::code_language::CodeLanguageHostStatus;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct HostKey {
    project_id: i64,
    workspace_path: String,
}

struct HostSlot {
    status: CodeLanguageHostStatus,
    host: Option<Arc<LanguageHost>>,
}

#[derive(Clone)]
pub struct CodeLanguageHostRegistry {
    inner: Arc<Mutex<HashMap<HostKey, HostSlot>>>,
}

impl Default for CodeLanguageHostRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl CodeLanguageHostRegistry {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn ensure(
        &self,
        project_id: i64,
        workspace_path: &str,
        bundled: Option<&BundledLanguageRuntime>,
        lookup_node: impl FnOnce() -> Result<String, String>,
        spawn_host: impl FnOnce(&LanguageRuntime) -> Result<LanguageHost, SpawnLanguageHostError>,
    ) -> CodeLanguageHostStatus {
        let key = HostKey {
            project_id,
            workspace_path: workspace_path.to_string(),
        };

        if let Some(status) = self.ready_status(&key) {
            return status;
        }

        self.stop_other_workspaces(project_id, workspace_path);

        let runtime = match resolve_language_runtime(
            std::path::Path::new(workspace_path),
            bundled,
            lookup_node,
        ) {
            Ok(runtime) => runtime,
            Err(ResolveLanguageRuntimeError::Unavailable(reason)) => {
                let status = CodeLanguageHostStatus::unavailable(reason);
                self.insert_status(key, status.clone(), None);
                return status;
            }
        };

        match spawn_host(&runtime) {
            Ok(host) => {
                let status = CodeLanguageHostStatus::ready();
                self.insert_status(key, status.clone(), Some(host));
                status
            }
            Err(SpawnLanguageHostError::Unavailable(reason)) => {
                let status = CodeLanguageHostStatus::unavailable(reason);
                self.insert_status(key, status.clone(), None);
                status
            }
        }
    }

    pub fn stop(&self, project_id: i64, workspace_path: &str) {
        let key = HostKey {
            project_id,
            workspace_path: workspace_path.to_string(),
        };
        let host = self
            .inner
            .lock()
            .ok()
            .and_then(|mut hosts| hosts.remove(&key).and_then(|mut slot| slot.host.take()));
        stop_hosts(host);
    }

    pub fn stop_project(&self, project_id: i64) {
        let hosts = self.take_hosts_matching(|key| key.project_id == project_id);
        stop_hosts(hosts);
    }

    pub fn stop_all(&self) {
        let hosts: Vec<Arc<LanguageHost>> = {
            let Ok(mut hosts) = self.inner.lock() else {
                return;
            };
            hosts
                .drain()
                .filter_map(|(_, mut slot)| slot.host.take())
                .collect()
        };
        stop_hosts(hosts);
    }

    pub fn request_definition(
        &self,
        project_id: i64,
        workspace_path: &str,
        uri: &str,
        position: &crate::types::code_language::CodeLanguagePosition,
    ) -> Vec<crate::types::code_language::CodeLanguageLocation> {
        let Some(host) = self.host_for(project_id, workspace_path) else {
            return Vec::new();
        };
        super::definition::request_definition(
            &host,
            std::path::Path::new(workspace_path),
            uri,
            position,
        )
    }

    pub fn request_references(
        &self,
        project_id: i64,
        workspace_path: &str,
        uri: &str,
        position: &crate::types::code_language::CodeLanguagePosition,
    ) -> Vec<crate::types::code_language::CodeLanguageLocation> {
        let Some(host) = self.host_for(project_id, workspace_path) else {
            return Vec::new();
        };
        super::references::request_references(
            &host,
            std::path::Path::new(workspace_path),
            uri,
            position,
        )
    }

    fn host_for(&self, project_id: i64, workspace_path: &str) -> Option<Arc<LanguageHost>> {
        let key = HostKey {
            project_id,
            workspace_path: workspace_path.to_string(),
        };
        let hosts = self.inner.lock().ok()?;
        hosts.get(&key).and_then(|slot| slot.host.clone())
    }

    pub fn notify_document(
        &self,
        project_id: i64,
        workspace_path: &str,
        payload: &serde_json::Value,
    ) -> bool {
        let Some(host) = self.host_for(project_id, workspace_path) else {
            return false;
        };
        host.write_message(payload).is_ok()
    }

    fn ready_status(&self, key: &HostKey) -> Option<CodeLanguageHostStatus> {
        let mut hosts = self.inner.lock().ok()?;
        let slot = hosts.get_mut(key)?;
        if slot.status.status == crate::types::code_language::CodeLanguageHostStatusKind::Ready {
            if let Some(host) = slot.host.as_ref() {
                if host.is_alive() {
                    return Some(slot.status.clone());
                }
            }
        }
        None
    }

    fn stop_other_workspaces(&self, project_id: i64, workspace_path: &str) {
        let hosts = self.take_hosts_matching(|key| {
            key.project_id == project_id && key.workspace_path != workspace_path
        });
        stop_hosts(hosts);
    }

    fn insert_status(
        &self,
        key: HostKey,
        status: CodeLanguageHostStatus,
        host: Option<LanguageHost>,
    ) {
        let replaced = self.inner.lock().ok().and_then(|mut hosts| {
            hosts
                .insert(
                    key,
                    HostSlot {
                        status,
                        host: host.map(Arc::new),
                    },
                )
                .and_then(|mut previous| previous.host.take())
        });
        stop_hosts(replaced);
    }

    fn take_hosts_matching(
        &self,
        mut predicate: impl FnMut(&HostKey) -> bool,
    ) -> Vec<Arc<LanguageHost>> {
        let Ok(mut hosts) = self.inner.lock() else {
            return Vec::new();
        };
        let keys: Vec<HostKey> = hosts.keys().filter(|key| predicate(key)).cloned().collect();
        keys.into_iter()
            .filter_map(|key| hosts.remove(&key).and_then(|mut slot| slot.host.take()))
            .collect()
    }
}

fn stop_hosts(hosts: impl IntoIterator<Item = Arc<LanguageHost>>) {
    for host in hosts {
        host.stop();
    }
}

#[cfg(test)]
pub(crate) struct TestHostHandle {
    host: Arc<LanguageHost>,
}

#[cfg(test)]
impl TestHostHandle {
    pub(crate) fn is_alive(&self) -> bool {
        self.host.is_alive()
    }
}

impl CodeLanguageHostRegistry {
    #[cfg(test)]
    fn stored_reason(
        &self,
        project_id: i64,
        workspace_path: &str,
    ) -> Option<crate::types::code_language::CodeLanguageUnavailableReason> {
        let hosts = self.inner.lock().ok()?;
        hosts
            .get(&HostKey {
                project_id,
                workspace_path: workspace_path.to_string(),
            })?
            .status
            .reason
    }

    #[cfg(test)]
    pub(crate) fn register_fake_host_for_test(
        &self,
        project_id: i64,
        workspace_path: &str,
        script_dir: &std::path::Path,
    ) -> TestHostHandle {
        let script_path = script_dir.join("fake_lsp.py");
        if let Some(parent) = script_path.parent() {
            std::fs::create_dir_all(parent).expect("create fake lsp dir");
        }
        std::fs::write(
            &script_path,
            r#"
import json, sys
def read_msg():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line: return None
        if line in (b"\r\n", b"\n"): break
        k, v = line.decode("utf-8").split(":", 1)
        headers[k.strip().lower()] = v.strip()
    n = int(headers.get("content-length", "0"))
    return json.loads(sys.stdin.buffer.read(n))
def write_msg(p):
    raw = json.dumps(p).encode("utf-8")
    sys.stdout.buffer.write(f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw)
    sys.stdout.buffer.flush()
while True:
    m = read_msg()
    if m is None: break
    if m.get("method") == "initialize":
        write_msg({"jsonrpc": "2.0", "id": m["id"], "result": {"capabilities": {}}})
    elif m.get("method") == "shutdown":
        write_msg({"jsonrpc": "2.0", "id": m["id"], "result": None})
    elif m.get("method") == "exit":
        break
"#,
        )
        .expect("write fake lsp");
        let tsserver_path = script_dir.join("tsserver.js");
        std::fs::write(&tsserver_path, "fake").expect("write fake tsserver");
        let runtime = LanguageRuntime {
            program: "python3".to_string(),
            args: vec![script_path.to_string_lossy().into_owned()],
            cwd: script_dir.to_path_buf(),
            tsserver_path,
        };
        let host = LanguageHost::spawn(&runtime).expect("spawn fake host");
        assert!(
            host.wait_until_handshake(std::time::Duration::from_secs(5)),
            "fake host handshake timeout"
        );
        let host = Arc::new(host);
        let mut hosts = self.inner.lock().expect("lock registry");
        hosts.insert(
            HostKey {
                project_id,
                workspace_path: workspace_path.to_string(),
            },
            HostSlot {
                status: CodeLanguageHostStatus::ready(),
                host: Some(Arc::clone(&host)),
            },
        );
        TestHostHandle { host }
    }

    #[cfg(test)]
    pub(crate) fn slot_count_for_test(&self) -> usize {
        self.inner.lock().expect("lock registry").len()
    }

    #[cfg(test)]
    pub(crate) fn project_slot_count_for_test(&self, project_id: i64) -> usize {
        self.inner
            .lock()
            .expect("lock registry")
            .keys()
            .filter(|key| key.project_id == project_id)
            .count()
    }
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "registry_lifecycle_tests.rs"]
mod lifecycle_tests;
