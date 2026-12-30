pub mod agent;
pub mod agent_skill;
pub mod app_menu;
pub mod app_nap_guard;
pub mod app_state;
pub mod commands;
pub mod db;
pub mod features;
pub mod git;
pub mod local_data_path;
pub mod local_data_service;
pub mod logging;
pub mod notification_sound;
pub mod secret_store;
pub mod types;
pub mod webview_recovery;

use app_state::AppState;
use features::settings::agent_skill_commands::trigger_global_skill_refresh;
use local_data_path::redwhisk_data_dir;

pub use features::agent_session::run_tui_hook_command_from_process;
pub use features::workflow::gate_mcp::run_gate_mcp_command_from_process;
use local_data_service::LocalDataService;
use logging::Logger;
use tauri::Manager;

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .menu(app_menu::build_app_menu)
        .on_menu_event(|app, event| {
            webview_recovery::handle_menu_event(app, event.id().as_ref());
        });
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(|webview| {
        webview_recovery::handle_web_content_process_terminate(webview);
    });
    let app = builder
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
            // 主线程仅拍下启动前终端日志轻量快照（不触发 lsof），实际清理交由后台线程执行。
            let terminal_log_snapshot =
                features::project_terminal::snapshot_terminal_log_dir(&data_dir);
            let log_purge_data_dir = data_dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                features::project_terminal::purge_terminal_log_snapshot(
                    &log_purge_data_dir,
                    terminal_log_snapshot,
                );
                features::agent_session::purge_legacy_replay_log_dir(&log_purge_data_dir);
                db::backup_cleanup::cleanup_stale_sqlite_backups(&log_purge_data_dir, db::backup_cleanup::DEFAULT_MAX_SQLITE_BACKUPS);
                features::issue::purge_expired_attachment_drafts(
                    &log_purge_data_dir,
                    std::time::SystemTime::now(),
                    std::time::Duration::from_secs(features::issue::ATTACHMENT_DRAFT_TTL_SECS),
                );
            });
            let state = app.state::<AppState>();
            agent_skill::materialization::hydrate_active_worktree_materializations(&data_dir);
            commands::app_setup::configure_runtime_sinks(app.handle(), &data_dir);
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
            features::workflow::run_commands::bootstrap_workflow_runtime(
                app.handle().clone(),
                &state,
                data_dir.clone(),
            );
            // 后台串行初始化 SQLite 链路：initialize -> 释放锁 -> outbox -> recover -> seed -> vacuum。
            let pipeline_app_handle = app.handle().clone();
            let pipeline_data_dir = data_dir;
            tauri::async_runtime::spawn_blocking(move || {
                commands::app_setup::run_startup_database_pipeline(
                    &pipeline_app_handle,
                    &pipeline_data_dir,
                );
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
            features::settings::skill_usage_commands::get_skill_usage_ranking,
            commands::core_commands::initialize_local_data,
            commands::core_commands::write_clipboard_text,
            commands::core_commands::reload_main_window,
            commands::core_commands::report_frontend_error,
            notification_sound::play_notification_sound,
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
            features::project_terminal::commands::reset_project_terminals,
            features::project_terminal::commands::clear_project_terminals,
            features::project_terminal::commands::close_project_terminals,
            features::project_terminal::commands::start_project_terminal,
            features::project_terminal::commands::list_project_terminal_shortcut_commands,
            features::project_terminal::commands::save_project_terminal_shortcut_command,
            features::project_terminal::commands::delete_project_terminal_shortcut_command,
            features::project_terminal::commands::read_project_terminal_cwd,
            features::project_terminal::commands::set_app_theme,
            features::issue::commands::list_issues,
            features::issue::query_commands::get_issue,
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
            features::agent_session::attention_commands::sync_attention_snapshot,
            features::agent_session::attention_commands::get_attention_snapshot,
            features::agent_session::commands::inject_agent_session_prompt,
            features::agent_session::commands::resume_agent_session,
            features::agent_session::original_session_commands::get_original_session_availability,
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
            features::agent_session::workspace_file_stat_commands::stat_project_worktree_files,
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
            features::workflow::commands::list_workflow_template_suites,
            features::workflow::commands::list_workflow_definitions,
            features::workflow::commands::get_workflow_definition,
            features::workflow::commands::create_workflow_from_template,
            features::workflow::commands::create_workflow_from_wizard,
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
            features::workflow::directive_commands::dispatch_workflow_directive,
            features::workflow::directive_commands::decide_workflow_plan_revision,
            features::workflow::directive_commands::list_workflow_plan_revisions,
            features::workflow::eval_commands::get_workflow_run_telemetry_and_eval,
            features::workflow::eval_commands::preview_run_eval_recommendation,
            features::workflow::eval_commands::apply_run_eval_recommendation,
            features::workflow::eval_commands::recalculate_workflow_run_eval,
            features::workflow::eval_commands::generate_retro_report,
            features::workflow::eval_commands::list_retro_reports,
            features::workflow::eval_commands::launch_retro_deep_dive_session,
            features::workflow::eval_commands::launch_run_manual_retro,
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
    app.run(|app_handle, event| match event {
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            if app_handle
                .try_state::<AppState>()
                .is_some_and(|state| state.should_prevent_exit_on_exit_requested(code))
            {
                api.prevent_exit();
            }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == MAIN_WINDOW_LABEL => {
            webview_recovery::handle_main_window_destroyed_for_recreate(app_handle);
        }
        tauri::RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                for project_id in cleanup_runtimes_on_app_exit(&state) {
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
        _ => {}
    });
}

fn cleanup_runtimes_on_app_exit(state: &AppState) -> Vec<i64> {
    state.outbox_worker.shutdown();
    state.hibernation_worker.shutdown();
    state.workflow_runtime.shutdown_all();
    let terminated_projects = state.terminate_all_project_runtimes();
    state.code_language_hosts.stop_all();
    terminated_projects
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
