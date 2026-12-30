use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use tauri::AppHandle;

#[cfg(test)]
use crate::agent::provider_factory::{
    AgentSessionProviderFactory, DefaultAgentSessionProviderFactory,
};
use crate::features::issue::OutboxWorkerHandle;
use crate::features::workflow::gate_mcp::socket::{
    remove_owned_socket_file, GateSocketIdentity, WorkflowGateSocketServer,
};
use crate::features::workflow::telemetry::tool_counter::ToolCallCounter;

#[cfg(test)]
use super::runtime_events::RecordedWorkflowEvent;

#[derive(Clone, Default)]
pub struct WorkflowRuntimeManager {
    app_handle: Arc<OnceLock<AppHandle>>,
    active_scripts: Arc<Mutex<HashMap<(i64, String), Arc<AtomicBool>>>>,
    socket_server: Arc<Mutex<Option<WorkflowGateSocketServer>>>,
    socket_identity: Arc<Mutex<Option<(PathBuf, GateSocketIdentity)>>>,
    gate_token: Arc<OnceLock<String>>,
    outbox_worker: Arc<OnceLock<OutboxWorkerHandle>>,
    run_locks: Arc<Mutex<HashMap<i64, Weak<Mutex<()>>>>>,
    issue_locks: Arc<Mutex<HashMap<i64, Weak<Mutex<()>>>>>,
    tool_counter: ToolCallCounter,
    #[cfg(test)]
    provider_factory: Arc<OnceLock<Arc<dyn AgentSessionProviderFactory>>>,
    #[cfg(test)]
    recorded_events: Arc<Mutex<Vec<RecordedWorkflowEvent>>>,
}

impl WorkflowRuntimeManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_app_handle(&self, app_handle: AppHandle) {
        let _ = self.app_handle.set(app_handle);
    }

    pub fn app_handle(&self) -> Option<&AppHandle> {
        self.app_handle.get()
    }

    pub fn set_gate_token(&self, token: String) {
        let _ = self.gate_token.set(token);
    }

    pub fn set_outbox_worker(&self, handle: OutboxWorkerHandle) {
        let _ = self.outbox_worker.set(handle);
    }

    pub fn notify_outbox_worker(&self) {
        if let Some(worker) = self.outbox_worker.get() {
            worker.notify();
        }
    }

    pub fn get_or_init_gate_token(&self) -> &str {
        self.gate_token.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            format!("rw-gate-{pid}-{nanos}")
        })
    }

    pub fn set_socket_server(
        &self,
        server: Option<WorkflowGateSocketServer>,
        identity: Option<(PathBuf, GateSocketIdentity)>,
    ) {
        if let Ok(mut guard) = self.socket_server.lock() {
            *guard = server;
        }
        if let Ok(mut guard) = self.socket_identity.lock() {
            *guard = identity;
        }
    }

    #[cfg(test)]
    pub fn set_provider_factory(&self, factory: Arc<dyn AgentSessionProviderFactory>) {
        let _ = self.provider_factory.set(factory);
    }

    #[cfg(test)]
    pub fn provider_factory(&self) -> Arc<dyn AgentSessionProviderFactory> {
        self.provider_factory
            .get()
            .cloned()
            .unwrap_or_else(|| Arc::new(DefaultAgentSessionProviderFactory))
    }

    pub fn run_lock(&self, run_id: i64) -> Arc<Mutex<()>> {
        acquire_weak_lock(&self.run_locks, run_id)
    }

    pub fn issue_lock(&self, issue_id: i64) -> Arc<Mutex<()>> {
        acquire_weak_lock(&self.issue_locks, issue_id)
    }

    pub fn tool_counter(&self) -> &ToolCallCounter {
        &self.tool_counter
    }

    pub fn register_script_cancel(&self, run_id: i64, node_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .active_scripts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(prev) = guard.insert((run_id, node_id.to_string()), Arc::clone(&flag)) {
            prev.store(true, Ordering::Release);
        }
        flag
    }

    pub fn unregister_script_cancel(&self, run_id: i64, node_id: &str, token: &Arc<AtomicBool>) {
        let mut guard = self
            .active_scripts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let key = (run_id, node_id.to_string());
        if guard.get(&key).is_some_and(|cur| Arc::ptr_eq(cur, token)) {
            guard.remove(&key);
        }
    }

    pub fn cancel_run_scripts(&self, run_id: i64) -> usize {
        let mut guard = self
            .active_scripts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let keys: Vec<(i64, String)> = guard
            .keys()
            .filter(|(rid, _)| *rid == run_id)
            .cloned()
            .collect();
        let count = keys.len();
        for key in keys {
            if let Some(flag) = guard.remove(&key) {
                flag.store(true, Ordering::Release);
            }
        }
        count
    }

    pub fn cancel_all_scripts(&self) {
        if let Ok(mut guard) = self.active_scripts.lock() {
            for (_, flag) in guard.drain() {
                flag.store(true, Ordering::Release);
            }
        }
    }

    pub fn has_active_scripts(&self) -> bool {
        self.active_scripts
            .lock()
            .map(|guard| !guard.is_empty())
            .unwrap_or(false)
    }

    pub fn shutdown_all(&self) {
        self.cancel_all_scripts();
        if let Ok(mut server) = self.socket_server.lock() {
            *server = None;
        }
        if let Ok(mut identity) = self.socket_identity.lock() {
            if let Some((path, id)) = identity.take() {
                let _ = remove_owned_socket_file(&path, Some(id));
            }
        }
        prune_dead_weak_locks(&self.run_locks);
        prune_dead_weak_locks(&self.issue_locks);
    }

    #[cfg(test)]
    pub fn run_lock_table_len(&self) -> usize {
        self.run_locks.lock().map(|guard| guard.len()).unwrap_or(0)
    }

    #[cfg(test)]
    pub fn issue_lock_table_len(&self) -> usize {
        self.issue_locks
            .lock()
            .map(|guard| guard.len())
            .unwrap_or(0)
    }

    #[cfg(test)]
    pub fn contains_run_lock(&self, run_id: i64) -> bool {
        self.run_locks
            .lock()
            .map(|guard| guard.contains_key(&run_id))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub fn contains_issue_lock(&self, issue_id: i64) -> bool {
        self.issue_locks
            .lock()
            .map(|guard| guard.contains_key(&issue_id))
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub fn record_event(&self, event: RecordedWorkflowEvent) {
        if let Ok(mut guard) = self.recorded_events.lock() {
            guard.push(event);
        }
    }

    #[cfg(test)]
    pub fn take_recorded_events(&self) -> Vec<RecordedWorkflowEvent> {
        self.recorded_events
            .lock()
            .map(|mut guard| std::mem::take(&mut *guard))
            .unwrap_or_default()
    }
}

fn acquire_weak_lock(table: &Mutex<HashMap<i64, Weak<Mutex<()>>>>, key: i64) -> Arc<Mutex<()>> {
    let mut guard = table
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.retain(|_, weak| weak.strong_count() > 0);
    if let Some(existing) = guard.get(&key).and_then(Weak::upgrade) {
        return existing;
    }
    let lock = Arc::new(Mutex::new(()));
    guard.insert(key, Arc::downgrade(&lock));
    lock
}

fn prune_dead_weak_locks(table: &Mutex<HashMap<i64, Weak<Mutex<()>>>>) {
    if let Ok(mut guard) = table.lock() {
        guard.retain(|_, weak| weak.strong_count() > 0);
    }
}
