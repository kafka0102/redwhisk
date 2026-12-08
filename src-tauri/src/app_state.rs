use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use crate::agent::acp_commands::AgentSlashCommandCache;
use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
use crate::agent::pty_session_manager::PtySessionManager;
use crate::agent::session_registry::AgentSessionRegistry;
use crate::agent_skill::index::AgentSkillIndex;
use crate::features::agent_session::TuiHookSocketIdentity;
use crate::features::code_language::CodeLanguageHostRegistry;
use crate::features::project::repo_icon::ProjectIconCache;
use crate::features::project_terminal::ProjectTerminalRegistry;
use crate::local_data_service::LocalDataService;
use crate::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use crate::types::window_mode::WindowMode;

const WINDOW_MODE_MULTI: u8 = 0;
const WINDOW_MODE_SINGLE: u8 = 1;

pub struct AppState {
    pub agent_skills: AgentSkillIndex,
    pub agent_slash_commands: AgentSlashCommandCache,
    pub local_data: Mutex<LocalDataService>,
    pub pty_sessions: PtySessionManager,
    pub project_terminals: ProjectTerminalRegistry,
    pub code_language_hosts: CodeLanguageHostRegistry,
    /// 结构化 agent session 事件广播器，AppHandle 在 setup 阶段注入。
    pub agent_event_broadcaster: AgentEventBroadcaster,
    /// 运中的结构化 agent 会话句柄注册表（Codex / 未来 Claude 等共用）。
    pub agent_sessions: AgentSessionRegistry,
    pub project_icons: Arc<ProjectIconCache>,
    /// 项目当前所在窗口的映射（projectId → windowLabel）。切换项目时据此去重：
    /// 若目标项目已显示在某窗口（含被 main 占用的），聚焦该窗口而非新开。
    /// 在 `open_project` 成功后按调用方窗口登记；窗口销毁时清除指向它的条目。
    project_windows: Mutex<HashMap<i64, String>>,
    /// listener 绑定失败时为 false：本机状态通道不可用。
    tui_hook_channel_available: AtomicBool,
    /// 本进程实际绑定的 `tui-hook.sock` 身份；仅 owner 在退出时允许删除磁盘路径。
    tui_hook_socket_identity: Mutex<Option<TuiHookSocketIdentity>>,
    /// 本次进程启动时锁定的窗口运行模式（运行期不随 set_window_mode 变更）。
    running_window_mode: AtomicU8,
}

impl AppState {
    pub fn new(local_data: LocalDataService) -> Self {
        Self {
            agent_skills: AgentSkillIndex::default(),
            agent_slash_commands: AgentSlashCommandCache::new(),
            local_data: Mutex::new(local_data),
            pty_sessions: PtySessionManager::new(),
            project_terminals: ProjectTerminalRegistry::new(),
            code_language_hosts: CodeLanguageHostRegistry::new(),
            agent_event_broadcaster: AgentEventBroadcaster::new(),
            agent_sessions: AgentSessionRegistry::new(),
            project_icons: Arc::new(ProjectIconCache::new()),
            project_windows: Mutex::new(HashMap::new()),
            tui_hook_channel_available: AtomicBool::new(false),
            tui_hook_socket_identity: Mutex::new(None),
            running_window_mode: AtomicU8::new(WINDOW_MODE_SINGLE),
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

    pub fn set_running_window_mode_on_startup(&self, mode: WindowMode) {
        let encoded = match mode {
            WindowMode::Multi => WINDOW_MODE_MULTI,
            WindowMode::Single => WINDOW_MODE_SINGLE,
        };
        self.running_window_mode.store(encoded, Ordering::Relaxed);
    }

    pub fn running_window_mode(&self) -> WindowMode {
        match self.running_window_mode.load(Ordering::Relaxed) {
            WINDOW_MODE_SINGLE => WindowMode::Single,
            _ => WindowMode::Multi,
        }
    }

    /// 登记「项目当前显示在哪个窗口」，并返回被本次登记顶掉（displaced）的项目 id（升序）。
    /// - 同一项目重复登记会覆盖旧值；
    /// - 同一窗口先清除其它项目的归属（一窗一项目），避免本窗切换后旧项目仍被标为已开窗。
    ///
    /// 被顶掉的项目按「项目 → 窗口一对一」移除，随即不再显示在任何存活窗口。调用方需再用
    /// `AppHandle::get_webview_window` 核验其是否仍显示在别处后，才终止其运行态（避免误杀）。
    pub fn record_project_window(&self, project_id: i64, window_label: String) -> Vec<i64> {
        let Ok(mut windows) = self.project_windows.lock() else {
            return Vec::new();
        };
        let mut displaced = Vec::new();
        windows.retain(|id, label| {
            if *id == project_id {
                true
            } else if label.as_str() == window_label {
                displaced.push(*id);
                false
            } else {
                true
            }
        });
        windows.insert(project_id, window_label);
        displaced.sort_unstable();
        displaced
    }

    /// 查询项目当前所在窗口 label；调用方需再用 `AppHandle::get_webview_window` 核验窗口仍在。
    pub fn find_project_window(&self, project_id: i64) -> Option<String> {
        self.project_windows.lock().ok()?.get(&project_id).cloned()
    }

    /// 反向查询指定窗口当前绑定的项目 id。
    pub fn find_window_project(&self, window_label: &str) -> Option<i64> {
        let windows = self.project_windows.lock().ok()?;
        windows
            .iter()
            .find_map(|(project_id, label)| (label.as_str() == window_label).then_some(*project_id))
    }

    /// 校验调用方窗口是否有权保存目标项目配置。
    /// - 单窗口模式跳过窗口项目绑定拦截，允许跨项目配置；
    /// - 多窗口模式要求调用方窗口当前绑定的项目与 `target_project_id` 一致。
    pub fn verify_window_project_scope(
        &self,
        window_label: &str,
        target_project_id: i64,
    ) -> Result<(), CommandError> {
        if self.running_window_mode() == WindowMode::Single {
            return Ok(());
        }
        if self.find_window_project(window_label) == Some(target_project_id) {
            return Ok(());
        }
        Err(CommandError::new(
            CommandErrorCode::ProjectValidationFailed,
            "Caller window is not scoped to the target project.",
        )
        .with_reason("projectWindowScopeMismatch")
        .with_detail(
            ErrorDetail::new("ProjectWindow")
                .with_value("windowLabel", window_label.to_string())
                .with_value("targetProjectId", target_project_id),
        ))
    }

    /// 窗口销毁时按运行模式决定运行态清理范围，返回 `(project_id, terminated_sessions)`。
    pub fn cleanup_runtimes_on_window_destroyed(&self, window_label: &str) -> Vec<(i64, usize)> {
        if self.running_window_mode() == WindowMode::Single {
            if window_label != "main" {
                return Vec::new();
            }
            if let Ok(mut windows) = self.project_windows.lock() {
                windows.clear();
            }
            return self.terminate_all_project_runtimes_with_counts();
        }

        let mut results = Vec::new();
        for project_id in self.take_projects_for_window(window_label) {
            let terminated = self.terminate_project_runtime(project_id);
            if !terminated.is_empty() {
                results.push((project_id, terminated.len()));
            }
        }
        results
    }

    /// 移除某项目已登记的窗口条目（窗口被销毁或项目重开时清理过期归属）。
    pub fn forget_project_window(&self, project_id: i64) {
        if let Ok(mut windows) = self.project_windows.lock() {
            windows.remove(&project_id);
        }
    }

    /// 窗口销毁时清除该窗口的全部归属，并返回其曾归属的项目 id 集合（升序）。
    ///
    /// 项目 → 窗口是一对一映射（`record_project_window` 保证同一项目只登记一个窗口），
    /// 因此被移除的项目随之不再显示在任何存活窗口 —— 调用方据此终止其运行态。
    pub fn take_projects_for_window(&self, window_label: &str) -> Vec<i64> {
        let Ok(mut windows) = self.project_windows.lock() else {
            return Vec::new();
        };
        let mut owned = Vec::new();
        windows.retain(|project_id, label| {
            let belongs_to_window = label.as_str() == window_label;
            if belongs_to_window {
                owned.push(*project_id);
            }
            !belongs_to_window
        });
        owned.sort_unstable();
        owned
    }

    /// 终止某项目的全部运行态，返回本次终止的 session id（升序）。
    ///
    /// 这是「终止项目运行态」的唯一入口：窗口销毁、主窗口切走项目、应用退出三种触发点共用，
    /// 保证行为一致。终止对象并列为：该项目全部 PTY 会话（项目终端与 TUI 模式 Agent 会话共用
    /// 同一注册路径）+ 该项目全部结构化 Agent 会话。已无运行态时返回空、不报错。
    pub fn terminate_project_runtime(&self, project_id: i64) -> Vec<i64> {
        let mut terminated = self.pty_sessions.kill_project(project_id);
        terminated.extend(self.agent_sessions.shutdown_project(project_id));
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
        terminated
    }
}

#[cfg(test)]
#[path = "app_state_tests.rs"]
mod tests;
