use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::app_nap_guard::AppNapGuard;
use crate::features::agent_session::{
    attention_hub::AttentionHub, SessionHibernationWorkerHandle, TuiHookSocketIdentity,
};
use crate::features::code_language::CodeLanguageHostRegistry;
use crate::features::issue::OutboxWorkerHandle;
use crate::features::project::repo_icon::ProjectIconCache;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::features::workflow::engine::runtime_manager::WorkflowRuntimeManager;
use crate::local_data_service::LocalDataService;
#[cfg(test)]
use crate::secret_store::InMemorySecretStore;
#[cfg(not(test))]
use crate::secret_store::KeyringSecretStore;
use crate::secret_store::SecretStore;
use crate::webview_recovery::MainWindowRecoveryState;

pub struct AppState {
    pub agent_skills: AgentSkillIndex,
    pub agent_slash_commands: AgentSlashCommandCache,
    pub local_data: Arc<RwLock<LocalDataService>>,
    pub pty_sessions: PtySessionManager,
    pub project_terminals: ProjectTerminalRegistry,
    pub code_language_hosts: CodeLanguageHostRegistry,
    /// 结构化 agent session 事件广播器，AppHandle 在 setup 阶段注入。
    pub agent_event_broadcaster: AgentEventBroadcaster,
    /// 运中的结构化 agent 会话句柄注册表（Codex / 未来 Claude 等共用）。
    pub agent_sessions: AgentSessionRegistry,
    pub workflow_runtime: WorkflowRuntimeManager,
    pub outbox_worker: OutboxWorkerHandle,
    pub hibernation_worker: SessionHibernationWorkerHandle,
    pub project_icons: Arc<ProjectIconCache>,
    pub secret_store: Arc<dyn SecretStore>,
    /// listener 绑定失败时为 false：本机状态通道不可用。
    tui_hook_channel_available: AtomicBool,
    /// 本进程实际绑定的 `tui-hook.sock` 身份；仅 owner 在退出时允许删除磁盘路径。
    tui_hook_socket_identity: Mutex<Option<TuiHookSocketIdentity>>,
    /// 主窗口重建与 WebView 崩溃熔断状态。
    pub webview_recovery: MainWindowRecoveryState,
    /// 按需持有系统级防 App Nap 活动句柄。
    pub app_nap_guard: AppNapGuard,
    /// Single source of truth for attention snapshot synced across windows.
    pub attention_hub: AttentionHub,
}

impl AppState {
    pub fn new(local_data: LocalDataService) -> Self {
        #[cfg(test)]
        let secret_store: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::new());
        #[cfg(not(test))]
        let secret_store: Arc<dyn SecretStore> = Arc::new(KeyringSecretStore::default());
        Self::with_secret_store(local_data, secret_store)
    }

    pub fn with_secret_store(
        local_data: LocalDataService,
        secret_store: Arc<dyn SecretStore>,
    ) -> Self {
        Self {
            agent_skills: AgentSkillIndex::default(),
            agent_slash_commands: AgentSlashCommandCache::new(),
            local_data: Arc::new(RwLock::new(local_data)),
            pty_sessions: PtySessionManager::new(),
            project_terminals: ProjectTerminalRegistry::new(),
            code_language_hosts: CodeLanguageHostRegistry::new(),
            agent_event_broadcaster: AgentEventBroadcaster::new(),
            agent_sessions: AgentSessionRegistry::new(),
            workflow_runtime: WorkflowRuntimeManager::new(),
            outbox_worker: OutboxWorkerHandle::new(),
            hibernation_worker: SessionHibernationWorkerHandle::new(),
            project_icons: Arc::new(ProjectIconCache::new()),
            secret_store,
            tui_hook_channel_available: AtomicBool::new(false),
            tui_hook_socket_identity: Mutex::new(None),
            webview_recovery: MainWindowRecoveryState::new(),
            app_nap_guard: AppNapGuard::new(),
            attention_hub: AttentionHub::new(),
        }
    }

    pub fn set_tui_hook_channel_available(&self, available: bool) {
        self.tui_hook_channel_available
            .store(available, Ordering::Relaxed);
    }

    /// listener 绑定失败时为 false：本机状态通道不可用。
    pub fn tui_hook_channel_available(&self) -> bool {
        self.tui_hook_channel_available.load(Ordering::Relaxed)
    }

    pub fn set_tui_hook_socket_identity(&self, identity: Option<TuiHookSocketIdentity>) {
        if let Ok(mut guard) = self.tui_hook_socket_identity.lock() {
            *guard = identity;
        }
    }

    pub fn tui_hook_socket_identity(&self) -> Option<TuiHookSocketIdentity> {
        self.tui_hook_socket_identity
            .lock()
            .ok()
            .and_then(|guard| *guard)
    }

    /// 仅在主窗口真正关闭（非重建恢复保护期内）时才清理运行态。
    pub fn should_cleanup_runtimes_on_window_destroyed(&self, window_label: &str) -> bool {
        window_label == "main" && !self.webview_recovery.is_recreating_main_window()
    }

    /// 主窗口重建销毁瞬间拦截 Tauri 的隐式无退出码 ExitRequested，避免进程提前退出。
    pub fn should_prevent_exit_on_exit_requested(&self, code: Option<i32>) -> bool {
        code.is_none() && self.webview_recovery.is_recreating_main_window()
    }

    /// 主窗口（`"main"`）销毁时清理全部项目的运行态，非主窗口（如 `"session-monitor"`）
    /// 或处于重建保护期内的主窗口返回空集合。
    pub fn cleanup_runtimes_on_window_destroyed(&self, window_label: &str) -> Vec<(i64, usize)> {
        if !self.should_cleanup_runtimes_on_window_destroyed(window_label) {
            return Vec::new();
        }
        self.workflow_runtime.cancel_all_scripts();
        let terminated = self.terminate_all_project_runtimes_with_counts();
        self.project_terminals.clear_all();
        self.app_nap_guard.release();
        self.attention_hub.reset();
        terminated
    }

    /// 终止某项目的全部运行态，返回本次终止的 session id（升序）。
    ///
    /// 这是「终止项目运行态」的唯一入口：窗口销毁、主窗口切走项目、应用退出三种触发点共用，
    /// 保证行为一致。终止对象并列为：该项目全部 PTY 会话（项目终端与 TUI 模式 Agent 会话共用
    /// 同一注册路径）+ 该项目全部结构化 Agent 会话 + 该项目全部代码语言宿主。已无运行态时返回空、不报错。
    pub fn terminate_project_runtime(&self, project_id: i64) -> Vec<i64> {
        let mut terminated = self.pty_sessions.kill_project(project_id);
        terminated.extend(self.agent_sessions.shutdown_project(project_id));
        self.code_language_hosts.stop_project(project_id);
        terminated.sort_unstable();
        terminated
    }

    /// 终止当前所有仍持有运行态的项目（应用退出路径），返回被终止的项目 id（升序）。
    ///
    /// 以运行态注册表为准枚举项目（PTY 与结构化会话两个注册表取并集），不依赖窗口归属映射
    /// （退出时窗口可能已被销毁）；覆盖「只有结构化会话、没有 PTY」的项目。无运行态的项目
    /// 不会被枚举，因此不存在「已无运行态」导致的错误。
    pub fn terminate_all_project_runtimes(&self) -> Vec<i64> {
        self.terminate_all_project_runtimes_with_counts()
            .into_iter()
            .map(|(project_id, _)| project_id)
            .collect()
    }

    fn terminate_all_project_runtimes_with_counts(&self) -> Vec<(i64, usize)> {
        let mut project_ids = self.pty_sessions.registered_project_ids();
        project_ids.extend(self.agent_sessions.registered_project_ids());
        project_ids.sort_unstable();
        project_ids.dedup();
        let mut terminated = Vec::new();
        for project_id in project_ids {
            let sessions = self.terminate_project_runtime(project_id);
            if !sessions.is_empty() {
                terminated.push((project_id, sessions.len()));
            }
        }
        self.code_language_hosts.stop_all();
        terminated
    }
}

#[cfg(test)]
#[path = "app_state_tests.rs"]
mod tests;
