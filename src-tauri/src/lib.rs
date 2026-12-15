pub mod agent;
pub mod agent_skill;
pub mod app_state;
pub mod commands;
pub mod db;
pub mod features;
pub mod git;
pub mod local_data_path;
pub mod local_data_service;
pub mod logging;
pub mod secret_store;
pub mod types;

use agent::latest_output_writer::LatestOutputWriter;
use agent::pty_title_writer::PtyTitleWriter;
use app_state::AppState;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use features::settings::agent_skill_commands::trigger_global_skill_refresh;
use local_data_path::redwhisk_data_dir;

pub use features::agent_session::run_tui_hook_command_from_process;
pub use features::workflow::gate_mcp::run_gate_mcp_command_from_process;
use local_data_service::LocalDataService;
use logging::Logger;
use serde::Serialize;
use tauri::{Emitter, Manager};

const AGENT_SESSION_TERMINAL_OUTPUT_EVENT: &str = "agent-session-terminal-output";
const AGENT_SESSION_LIST_CHANGED_EVENT: &str = "agent-session-list-changed";
const MAIN_WINDOW_LABEL: &str = "main";

fn ensure_resizable_window_with<F>(window_label: &str, apply_resizable: F) -> bool
where
    F: FnOnce(&str) -> bool,
{
    apply_resizable(window_label)
}

fn ensure_main_window_resizable(app_handle: &tauri::AppHandle) {
    ensure_resizable_window_with(MAIN_WINDOW_LABEL, |label| {
        if let Some(window) = app_handle.get_webview_window(label) {
            if let Err(error) = window.set_resizable(true) {
                eprintln!("[window] failed to set main window resizable: {error}");
                return false;
            }
            return true;
        }
        false
    });
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListChangedFromTitlePayload {
    project_id: i64,
    session_id: Option<i64>,
    reason: &'static str,
}

fn emit_agent_session_list_changed_from_title(
    app_handle: &tauri::AppHandle,
    project_id: i64,
    session_id: i64,
) {
    let _ = app_handle.emit(
        AGENT_SESSION_LIST_CHANGED_EVENT,
        AgentSessionListChangedFromTitlePayload {
            project_id,
            session_id: Some(session_id),
            reason: "session_title_updated",
        },
    );
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutputEventPayload {
    project_id: i64,
    session_id: i64,
    sequence: u64,
    data: String,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::new(LocalDataService::new()))
        .setup(|app| {
            ensure_main_window_resizable(app.handle());
            let data_dir = redwhisk_data_dir(app.handle())?;
            // 先初始化全局 Logger，后续启动流程即可记录关键操作与错误日志。
            Logger::init(data_dir.clone());
            // 启动即清空所有终端历史日志，软件再次打开不保留上次会话输出。
            features::project_terminal::purge_terminal_log_dir(&data_dir);
            // 后台异步清理历史残留的 session-logs/replay/ 副本，不阻塞应用启动。
            let replay_data_dir = data_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                features::agent_session::purge_legacy_replay_log_dir(&replay_data_dir);
            });
            let app_handle = app.handle().clone();
            let latest_output_writer = LatestOutputWriter::new(data_dir.clone());
            let state = app.state::<AppState>();
            if let Ok(mut local_data) = state.local_data.lock() {
                let _ = local_data.initialize(&data_dir);
            }
            state.pty_sessions.set_output_sink(move |event| {
                latest_output_writer.record_terminal_output(&event);
                let payload = TerminalOutputEventPayload {
                    project_id: event.project_id,
                    session_id: event.session_id,
                    sequence: event.sequence,
                    data: STANDARD.encode(&event.data),
                };
                let _ = app_handle.emit(AGENT_SESSION_TERMINAL_OUTPUT_EVENT, payload);
            });
            let title_app_handle = app.handle().clone();
            let pty_title_writer =
                PtyTitleWriter::new(data_dir.clone(), move |project_id, session_id| {
                    emit_agent_session_list_changed_from_title(
                        &title_app_handle,
                        project_id,
                        session_id,
                    );
                });
            state
                .pty_sessions
                .set_title_sink(move |project_id, session_id, title| {
                    pty_title_writer.record_title(project_id, session_id, title);
                });
            state
                .agent_event_broadcaster
                .set_app_handle(app.handle().clone());
            let slash_commands = state.agent_slash_commands.clone();
            state
                .agent_event_broadcaster
                .set_available_commands_handler(move |agent_type, project_id, commands| {
                    slash_commands.update(agent_type, project_id, commands.to_vec());
                });
            // 暂时不启用 Issue 交付摘要自动评论：保留 handle_turn_completed 逻辑，恢复时在此重新接线。
            state.outbox_worker.start(
                app.handle().clone(),
                data_dir.clone(),
                state.secret_store.clone(),
            );
            let outbox_app_handle = app.handle().clone();
            let outbox_handle = state.outbox_worker.clone();
            state
                .agent_event_broadcaster
                .register_turn_lifecycle_hook(move |evt| {
                    if let agent::broadcaster_lifecycle::AgentTurnLifecycleEvent::TurnCompleted {
                        session_id,
                        turn_id,
                        ..
                    } = evt
                    {
                        let app_handle = outbox_app_handle.clone();
                        let worker = outbox_handle.clone();
                        let sid = *session_id;
                        let tid = turn_id.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            features::issue::handle_turn_completed_for_outbox(
                                &app_handle,
                                &worker,
                                sid,
                                tid,
                            );
                        });
                    }
                });
            trigger_global_skill_refresh(app.handle().clone(), state.agent_skills.clone());
            // 交互式 PATH 解析（login+interactive shell）在 .zshrc 带 nvm 等配置时要数秒，
            // 启动即在后台预热，避免用户首次打开项目时在 git / 终端子进程上同步等待。
            crate::agent::command_detector::warm_interactive_shell_path();
            // 活跃时长心跳（ADR-0043）：只把「App 醒着且当前 Turn 在跑」的时间累加进会话
            // 累计处理时长，睡眠 / 关机与 Turn 之间的用户等待不计入。
            features::agent_session::active_time_heartbeat::spawn_active_time_heartbeat(
                app.handle().clone(),
            );
            let tui_hook_socket_identity =
                features::agent_session::spawn_tui_hook_listener(app.handle().clone());
            let tui_hook_channel_available = tui_hook_socket_identity.is_some();
            state.set_tui_hook_channel_available(tui_hook_channel_available);
            state.set_tui_hook_socket_identity(tui_hook_socket_identity);
            if tui_hook_channel_available {
                if let (Ok(exe), Some(home)) = (
                    std::env::current_exe(),
                    std::env::var_os("HOME").filter(|value| !value.is_empty()),
                ) {
                    let command_path = exe.to_string_lossy().to_string();
                    tauri::async_runtime::spawn_blocking(move || {
                        if let Err(error) = features::agent_session::upgrade_stale_tui_hook_files(
                            std::path::Path::new(&home),
                            &command_path,
                        ) {
                            eprintln!("[tui_hook] failed to upgrade stale hook files: {error}");
                        }
                    });
                }
            }
            // 异步播种内置 agent（ADR-0020）：开库 + 跑迁移 + 检测 codex/claude/opencode/grok
            // 命令是否安装，对已装且库中无任何记录者插入默认 global profile。不阻塞启动；
            // 失败仅记日志，不影响应用可用性。
            let seed_data_dir = data_dir.clone();
            features::workflow::run_commands::bootstrap_workflow_runtime(
                app.handle().clone(),
                &state,
                data_dir,
            );
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) =
                    features::settings::SettingsService::seed_builtin_agents_in_data_dir(seed_data_dir)
                {
                    eprintln!("[settings] 内置 agent 自动播种失败：{error:?}");
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // 主窗口关闭后终止全部项目运行态（PTY 装配的项目终端与 TUI Agent 会话 + 结构化 Agent 会话）；
            // 非主窗口（如 session-monitor）销毁不触发运行态清理。
            if let tauri::WindowEvent::Destroyed = event {
                if let Some(state) = window.try_state::<AppState>() {
                    for (project_id, terminated_sessions) in
                        state.cleanup_runtimes_on_window_destroyed(window.label())
                    {
                        logging::info_kv(
                            "close_main_window",
                            "project runtime terminated on main window close",
                            &[
                                ("projectId", &project_id.to_string()),
                                ("terminatedSessions", &terminated_sessions.to_string()),
                            ],
                        );
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            features::settings::agent_skill_commands::list_agent_skills,
            features::settings::agent_skill_commands::refresh_agent_skills,
            features::settings::agent_skill_commands::reconcile_saved_agent_skills,
            commands::core_commands::initialize_local_data,
            commands::core_commands::write_clipboard_text,
            features::project::commands::create_project,
            features::project::commands::list_projects,
            features::project::commands::remove_project_from_list,
            features::project::commands::delete_project,
            features::project::commands::open_project,
            features::project::commands::update_project_settings,
            features::project::commands::set_project_global_visibility,
            features::project::commands::set_project_pinned,
            features::project::issue_source_commands::get_project_issue_source_settings,
            features::project::issue_source_commands::update_project_issue_source_settings,
            features::project::issue_source_commands::inspect_project_issue_connection,
            features::project::issue_source_multi_commands::list_project_issue_sources,
            features::project::issue_source_multi_commands::create_multica_issue_source,
            features::project::issue_source_multi_commands::update_multica_issue_source,
            features::project::issue_source_multi_commands::delete_project_issue_source,
            features::project::issue_source_multi_commands::test_multica_connection,
            features::project::issue_source_multi_commands::clear_multica_pat,
            features::project::issue_source_multi_commands::sync_project_issue_source,
            features::project::commands::inspect_project_forge,
            features::project::commands::get_project_completion_card,
            features::project::commands::get_project_icon,
            features::project::change_request_commands::preview_change_request,
            features::project::change_request_commands::create_change_request,
            features::project::change_request_commands::view_project_change_request,
            features::project::commands::validate_project_repo_path,
            features::project_terminal::commands::create_project_terminal,
            features::project_terminal::commands::create_temporary_project_terminal,
            features::project_terminal::commands::list_project_terminals,
            features::project_terminal::commands::ensure_project_terminals,
            features::project_terminal::commands::read_project_terminal,
            features::project_terminal::commands::write_project_terminal,
            features::project_terminal::commands::restore_project_terminal,
            features::project_terminal::commands::subscribe_project_terminal_output,
            features::project_terminal::commands::unsubscribe_project_terminal_output,
            features::project_terminal::commands::resize_project_terminal,
            features::project_terminal::commands::close_project_terminal,
            features::project_terminal::commands::update_project_terminal_config,
            features::project_terminal::commands::delete_project_terminal_config,
            features::project_terminal::commands::list_project_terminal_shortcut_commands,
            features::project_terminal::commands::save_project_terminal_shortcut_command,
            features::project_terminal::commands::delete_project_terminal_shortcut_command,
            features::project_terminal::commands::read_project_terminal_cwd,
            features::project_terminal::commands::set_app_theme,
            features::issue::commands::list_issues,
            features::change_request::commands::list_project_change_requests,
            features::change_request::commands::sync_project_change_requests,
            features::change_request::commands::get_project_change_request,
            features::change_request::commands::mark_change_request_ready,
            features::change_request::commands::request_change_request_review,
            features::change_request::commands::close_change_request,
            features::change_request::commands::merge_change_request,
            features::change_request::commands::link_change_request_issue,
            features::issue::commands::sync_project_issues,
            features::issue::commands::get_issue_sync_status,
            features::issue::commands::create_issue,
            features::issue::child_issue_commands::create_child_issue,
            features::issue::child_issue_commands::list_child_issues,
            features::issue::host_attachment::upload_issue_host_attachment,
            features::issue::commands::update_issue,
            features::issue::commands::preview_issue_attachment,
            features::issue::commands::export_issue_attachment,
            features::issue::commands::save_issue_attachment_draft,
            features::issue::commands::mark_issue_review,
            features::issue::commands::advance_issue_status,
            features::issue::commands::complete_issue_manual,
            features::issue::commands::complete_issue_clean,
            features::issue::commands::complete_issue_flow,
            features::issue::commands::prepare_agent_commit_completion,
            features::issue::commands::send_agent_commit_prompt,
            features::issue::commands::detect_agent_commit_completion,
            features::issue::commands::get_issue_summary,
            features::issue::commands::get_issue_detail,
            features::issue::link_commands::preview_publish_issue_to_remote,
            features::issue::link_commands::publish_issue_to_remote,
            features::issue::link_commands::link_existing_remote_issue,
            features::issue::link_commands::refresh_issue_link_capabilities,
            features::issue::link_commands::unlink_issue_link,
            features::issue::link_commands::push_issue_text_to_remote,
            features::issue::link_commands::retry_issue_link_outbox,
            features::issue::unavailable_recovery::refresh_issue_remote_availability,
            features::issue::unavailable_recovery::apply_issue_recovery,
            features::issue::commands::retry_issue_completion_writeback,
            features::issue::commands::get_issue_timeline,
            features::issue::comment_commands::add_issue_comment,
            features::issue::commands::delete_issue,
            features::issue::commands::get_issue_worktree_status,
            features::issue::commands::delete_issue_worktree,
            features::agent_session::commands::list_agent_sessions,
            features::agent_session::issue_sessions_commands::list_issue_agent_sessions,
            features::agent_session::skill_materialization_commands::list_session_skill_receipts,
            features::agent_session::commands::start_agent_session,
            features::agent_session::standalone_commands::start_standalone_agent_session,
            features::agent_session::launch_preference_commands::get_last_used_agent_launch,
            features::agent_session::standalone_complete_commands::complete_standalone_agent_session,
            features::agent_session::standalone_complete_commands::detect_standalone_agent_commit_completion,
            features::agent_session::commands::get_project_git_branches,
            features::agent_session::commands::set_agent_session_attention,
            features::agent_session::commands::inject_agent_session_prompt,
            features::agent_session::commands::resume_agent_session,
            features::agent_session::original_session_commands::open_original_agent_session,
            features::agent_session::commands::switch_agent_session_display_mode,
            features::agent_session::commands::delete_agent_session,
            features::agent_session::commands::update_agent_session_title,
            features::agent_session::commands::send_agent_message,
            features::agent_session::steer_command::steer_agent_turn,
            features::agent_session::commands::cancel_agent_turn,
            features::agent_session::commands::respond_agent_permission,
            features::agent_session::commands::set_agent_model,
            features::agent_session::commands::set_agent_thinking,
            features::agent_session::commands::set_agent_mode,
            features::agent_session::commands::list_agent_models,
            features::agent_session::commands::list_agent_profile_models,
            features::agent_session::commands::list_agent_modes,
            features::agent_session::slash_command_commands::list_agent_slash_commands,
            features::agent_session::commands::save_agent_attachment,
            features::agent_session::commands::read_agent_timeline,
            features::agent_session::commands::read_timeline_item_at_offset,
            features::agent_session::tui_terminal_commands::write_agent_session_terminal,
            features::agent_session::tui_terminal_commands::resize_agent_session_terminal,
            features::agent_session::tui_terminal_commands::restore_agent_session_terminal,
            features::agent_session::tui_terminal_commands::subscribe_agent_session_terminal_output,
            features::agent_session::tui_terminal_commands::unsubscribe_agent_session_terminal_output,
            features::agent_session::tui_terminal_commands::read_agent_session_terminal,
            features::agent_session::workspace_commands::get_project_worktree_changes,
            features::agent_session::workspace_commands::list_code_workspace_roots,
            features::agent_session::workspace_commands::get_project_worktree_commit_history,
            features::agent_session::workspace_commands::resolve_workspace_commit_author_avatars,
            features::agent_session::workspace_commands::get_project_worktree_file_tree,
            features::agent_session::workspace_commands::search_project_worktree_content,
            features::agent_session::workspace_commands::list_project_checkout_branches,
            features::agent_session::workspace_commands::fetch_project_remotes,
            features::agent_session::workspace_commands::checkout_project_branch,
            features::agent_session::workspace_commands::create_project_branch,
            features::agent_session::workspace_commands::list_project_merge_branches,
            features::agent_session::workspace_commands::merge_project_branch,
            features::agent_session::workspace_commands::pull_project_worktree,
            features::agent_session::workspace_commands::push_project_worktree,
            features::agent_session::workspace_commands::delete_code_workspace_worktree,
            features::agent_session::workspace_commands::read_project_worktree_file,
            features::agent_session::workspace_commands::read_session_image_preview,
            features::agent_session::workspace_commands::write_project_worktree_file,
            features::agent_session::workspace_commands::stat_project_worktree_file,
            features::agent_session::workspace_commands::create_project_worktree_file,
            features::agent_session::workspace_commands::create_project_worktree_directory,
            features::agent_session::workspace_commands::delete_project_worktree_path,
            features::agent_session::workspace_commands::copy_project_worktree_path,
            features::agent_session::workspace_commands::move_project_worktree_path,
            features::agent_session::workspace_commands::read_project_worktree_diff,
            features::agent_session::workspace_commands::resolve_workspace_github_remote,
            features::agent_session::workspace_commands::probe_github_commit,
            features::agent_session::session_monitor_commands::open_session_monitor_window,
            features::agent_session::session_monitor_commands::close_session_monitor_window,
            features::agent_session::session_monitor_commands::open_monitored_agent_session,
            features::agent_session::session_monitor_commands::list_monitored_agent_sessions,
            features::settings::commands::detect_codex_command,
            features::settings::commands::test_agent_command,
            features::settings::commands::list_agent_profiles,
            features::settings::commands::save_agent_profile,
            features::settings::commands::save_agent_display_order,
            features::settings::commands::delete_agent_profile,
            features::settings::commands::preview_agent_command_args,
            features::settings::studio_agent_commands::discover_local_agent_clis,
            features::settings::studio_agent_commands::get_agent_profile_delete_impact,
            features::agent_team::commands::list_agent_teams,
            features::agent_team::commands::get_agent_team,
            features::agent_team::commands::save_agent_team,
            features::agent_team::commands::duplicate_agent_team,
            features::agent_team::commands::set_default_agent_team,
            features::agent_team::commands::get_agent_team_delete_impact,
            features::agent_team::commands::delete_agent_team,
            features::agent_team::commands::get_team_member_delete_impact,
            features::workflow::commands::list_workflow_templates,
            features::workflow::commands::list_workflow_definitions,
            features::workflow::commands::get_workflow_definition,
            features::workflow::commands::create_workflow_from_template,
            features::workflow::commands::save_workflow_definition,
            features::workflow::commands::duplicate_workflow_definition,
            features::workflow::commands::set_default_workflow_definition,
            features::workflow::commands::get_workflow_delete_impact,
            features::workflow::commands::delete_workflow_definition,
            features::workflow::commands::get_workflow_execution_snapshot,
            features::workflow::run_commands::start_workflow_run,
            features::workflow::run_commands::list_workflow_runs,
            features::workflow::run_commands::get_workflow_run,
            features::workflow::run_commands::list_workflow_run_events,
            features::workflow::run_commands::complete_workflow_interactive_node,
            features::workflow::run_commands::decide_workflow_gate,
            features::workflow::run_commands::cancel_workflow_run,
            features::workflow::run_commands::promote_session_to_workflow,
            features::workflow::run_commands::steer_workflow_run_node,
            features::settings::commands::list_project_labels,
            features::settings::commands::save_project_label,
            features::settings::commands::get_project_label_delete_impact,
            features::settings::commands::delete_project_label,
            features::settings::commands::list_saved_agent_skills,
            features::settings::commands::save_saved_agent_skill,
            features::settings::commands::delete_saved_agent_skill,
            features::settings::managed_skill_commands::install_skill_from_git,
            features::settings::managed_skill_commands::install_skill_from_zip,
            features::settings::managed_skill_commands::update_managed_skill,
            features::settings::managed_skill_commands::read_saved_agent_skill_content,
            features::settings::managed_skill_commands::update_managed_skill_content,
            features::settings::managed_skill_commands::get_saved_agent_skill_delete_impact,
            features::settings::commands::get_user_profile,
            features::settings::commands::update_user_profile,
            features::settings::commands::get_issue_board_stage_settings,
            features::settings::commands::update_issue_board_stage_settings,
            features::settings::tui_hook_commands::detect_tui_hook_registration,
            features::settings::tui_hook_commands::install_tui_hook,
            features::settings::tui_hook_commands::uninstall_tui_hook,
            features::settings::tui_hook_commands::enable_codex_hooks_feature,
            features::app_update::commands::get_update_status,
            features::app_update::commands::dismiss_update_prompt,
            features::code_language::commands::ensure_code_language_host,
            features::code_language::commands::stop_code_language_host,
            features::code_language::commands::notify_code_language_document,
            features::code_language::commands::code_language_definition,
            features::code_language::commands::code_language_references
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // 应用退出：对所有仍持有运行态的项目执行同一终止路径，避免 Agent 变成孤儿进程。
    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.outbox_worker.shutdown();
                state.workflow_runtime.shutdown_all();
                for project_id in state.terminate_all_project_runtimes() {
                    logging::info_kv(
                        "terminate_project_runtime_on_exit",
                        "project runtime terminated on app exit",
                        &[("projectId", &project_id.to_string())],
                    );
                }
            }
            if let (Some(state), Ok(data_dir)) = (
                app_handle.try_state::<AppState>(),
                redwhisk_data_dir(app_handle),
            ) {
                let _ = features::agent_session::remove_owned_tui_hook_socket_file(
                    &features::agent_session::tui_hook_socket_path(&data_dir),
                    state.tui_hook_socket_identity(),
                );
            }
        }
    });
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
