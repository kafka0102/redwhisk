#[cfg(test)]
use std::cell::Cell;
use std::collections::HashMap;
#[cfg(test)]
use std::collections::HashSet;
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs::{File, OpenOptions};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::agent::provider_spawn::{collect_leaked_multica_env_keys, is_multica_env_key};
use crate::agent::pty_restore_buffer::PtyRestoreBuffer;
pub use crate::agent::pty_restore_buffer::{PtyRestoreDelta, PtyRestoreSnapshot};
use crate::agent::terminal_log_tail::{read_log_suffix, read_log_tail_with_truncation};
use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;

const LOG_MAX_BYTES: usize = 32 * 1024 * 1024;

#[cfg(test)]
thread_local! {
    static TERMINAL_SNAPSHOT_BYTES: Cell<usize> = const { Cell::new(0) };
}

#[cfg(test)]
fn note_terminal_snapshot_bytes(len: usize) {
    TERMINAL_SNAPSHOT_BYTES.with(|bytes| bytes.set(len));
}

#[cfg(test)]
fn reset_terminal_snapshot_bytes() {
    TERMINAL_SNAPSHOT_BYTES.with(|bytes| bytes.set(0));
}

#[cfg(test)]
fn terminal_snapshot_bytes() -> usize {
    TERMINAL_SNAPSHOT_BYTES.with(|bytes| bytes.get())
}
const LOG_FLUSH_EVERY_BYTES: usize = 4 * 1024;
const LOG_TRIM_CHECK_EVERY_BYTES: usize = 8 * 1024 * 1024;
const EMIT_COALESCE_MAX_BYTES: usize = 64 * 1024;
// 交互回显优先：合并窗口过大会让 TUI 输入（如 grok）感觉“粘滞”。
const EMIT_COALESCE_MAX_MS: u64 = 4;
/// spawn→register 窗口内挂载 reader 用的临时 id 起点。
///
/// 必须与项目终端 registry 分配的 session id（同为负值、从 -1 递减）完全不相交：
/// `open_project` 的后台 restore 与前端终端 Activity 的 `ensure` 会对同一项目不同
/// config 并发 spawn，「分配 session id 的先后」与「spawn 内部取 pending id 的先后」
/// 可能相反；两套 id 若共用一个递减空间，交错注册时 `remove(pending_id)` 会顶掉
/// 另一个会话的句柄 —— 表现为该终端静默启动失败（命令型不报错），或 registry 指向的
/// log 根本不是该会话 writer 写的那份，前端 catch-up 永远读到空首屏。
const PTY_PENDING_ID_BASE: i64 = -1_000_000_000;

#[derive(Clone)]
pub struct PtySessionManager {
    store: Arc<PtySessionStore>,
    _coalesce_guard: Arc<CoalesceShutdownGuard>,
}

struct CoalesceShutdownGuard(Arc<PtySessionStore>);

impl Drop for CoalesceShutdownGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.pending_emits.lock() {
            state.shutdown = true;
        }
        self.0.coalesce_cvar.notify_one();
    }
}

struct PendingEmitState {
    entries: HashMap<i64, PendingEmit>,
    shutdown: bool,
}

struct PtySessionStore {
    sessions: Mutex<HashMap<i64, Arc<PtySessionHandle>>>,
    output_sink: Mutex<Option<Arc<dyn Fn(PtyOutputEvent) + Send + Sync>>>,
    title_sink: Mutex<Option<crate::agent::pty_title_writer::PtyTitleSink>>,
    exit_sinks: Mutex<Vec<Arc<dyn Fn(i64) + Send + Sync>>>,
    subscribers: Mutex<HashMap<i64, usize>>,
    pending_emits: Mutex<PendingEmitState>,
    coalesce_cvar: Condvar,
    app_theme: Mutex<TerminalBackgroundTheme>,
    /// 递减的负 id，专供 spawn→register 窗口内挂载 reader。
    next_pending_id: AtomicI64,
    #[cfg(test)]
    kill_failures: Mutex<HashSet<i64>>,
}

/// reader 线程的路由：spawn 即启动，register 时改写为真实 session/project id。
struct PtySessionRouting {
    project_id: AtomicI64,
    session_id: AtomicI64,
    registered: AtomicBool,
}

impl PtySessionRouting {
    fn snapshot(&self) -> (i64, i64, bool) {
        (
            self.project_id.load(Ordering::Acquire),
            self.session_id.load(Ordering::Acquire),
            self.registered.load(Ordering::Acquire),
        )
    }
}

struct PtySessionHandle {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    restore_buffer: Mutex<PtyRestoreBuffer>,
    /// 最近一次 restore 对齐到的最大 sequence；live 合并窗口不得跨越此边界把旧包粘到新包上。
    restore_boundary_sequence: AtomicU64,
    log: Mutex<PtyLogWriter>,
    routing: Arc<PtySessionRouting>,
    /// 主题切换时是否主动向 stdin 推 OSC 10/11/12。
    /// Agent TUI（ExecReplace）需要；项目终端交互 shell（InteractiveRun）
    /// 会把报告当输入回显成 `10;rgb:...` 乱码，必须关闭。
    accepts_proactive_theme_osc: bool,
    scan_osc_title: bool,
}

struct PtyLogWriter {
    path: std::path::PathBuf,
    file: Option<BufWriter<File>>,
    unflushed_bytes: usize,
    bytes_since_trim_check: usize,
}

struct PendingEmit {
    project_id: i64,
    session_id: i64,
    sequence: u64,
    data: Vec<u8>,
    first_at: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PtyCommandMode {
    /// 以 `exec <command> [prompt] || exit $?` 启动：命令替换 shell，退出即结束 session。
    ExecReplace,
    /// 命令在非交互 login shell 中执行，结束后 `exec $SHELL -li` 落到交互式 login shell。
    InteractiveRun,
}

/// 跨边界 DTO 见 `types::app_theme::TerminalBackgroundTheme`。
pub use crate::types::app_theme::TerminalBackgroundTheme;

impl TerminalBackgroundTheme {
    /// 返回 `COLORFGBG` 取值（`"fg;bg"`）。CLI 按 bg 索引判定深浅：
    /// bg 0–6/8 判为 dark，7/9–15 判为 light。dark 取近黑背景(0)，light 取近白背景(15)，
    /// fg 取与该主题默认前景对应的反色索引。
    fn color_fgbg(self) -> &'static str {
        match self {
            TerminalBackgroundTheme::Dark => "15;0",
            TerminalBackgroundTheme::Light => "0;15",
        }
    }
}

pub struct PtySpawnRequest {
    pub mode: PtyCommandMode,
    pub command: String,
    pub working_dir: String,
    pub log_path: String,
    /// 为 true 时不创建、不追加 `log_path`。输出只留在内存恢复缓冲。
    pub discard_log: bool,
    pub initial_prompt: Option<String>,
    pub rows: u16,
    pub cols: u16,
    pub startup_check_total_ms: u64,
    pub startup_check_interval_ms: u64,
    /// 仅 Codex / Grok TUI 传入 session 身份。项目终端保持空。
    pub extra_env: Vec<(String, String)>,
}

pub struct PendingPtySession {
    /// spawn 时分配的临时负 id；register 会 rekey 到真实 session_id。
    pending_id: i64,
    child: Option<Box<dyn Child + Send + Sync>>,
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
    store: Arc<PtySessionStore>,
    /// register 成功后 disarm，Drop 不再 kill 已 rekey 的 live session。
    disarmed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyOutputEvent {
    pub project_id: i64,
    pub session_id: i64,
    pub sequence: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PtyExitStatus {
    pub exit_code: Option<i32>,
}

pub struct PtyRegisterError {
    pub message: String,
    pub pending: PendingPtySession,
}

impl std::fmt::Debug for PtyRegisterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PtyRegisterError")
            .field("message", &self.message)
            .finish()
    }
}

/// 是否在主题变化时主动写 OSC 10/11/12。
///
/// 项目终端 shell 与 Grok 都不推：二者都会把未请求的颜色报告当输入回显。
/// 其它 Agent TUI 仍推，供 Codex / Claude 在主题切换后更新 composer。
fn accepts_proactive_theme_osc(mode: PtyCommandMode, command: &str) -> bool {
    matches!(mode, PtyCommandMode::ExecReplace) && !command_basename_is(command, "grok")
}

fn command_basename_is(command: &str, expected: &str) -> bool {
    let Some(program) = command.split_whitespace().next() else {
        return false;
    };
    let trimmed = program.trim_matches(['"', '\'']);
    let name = Path::new(trimmed)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(trimmed);
    name.eq_ignore_ascii_case(expected)
}

impl PtySessionManager {
    pub fn new() -> Self {
        let store = Arc::new(PtySessionStore {
            sessions: Mutex::new(HashMap::new()),
            output_sink: Mutex::new(None),
            title_sink: Mutex::new(None),
            exit_sinks: Mutex::new(Vec::new()),
            subscribers: Mutex::new(HashMap::new()),
            pending_emits: Mutex::new(PendingEmitState {
                entries: HashMap::new(),
                shutdown: false,
            }),
            coalesce_cvar: Condvar::new(),
            // 前端未同步前的保守默认：与无 COLORFGBG 时多数 CLI 的 dark fallback 等价，
            // 避免极端时序下误判为 light 导致深色背景上输出不可见。
            app_theme: Mutex::new(TerminalBackgroundTheme::Dark),
            // 负 id 从远离 0 的起点递减：既避开真实 DB session id（正整数），
            // 也避开项目终端 registry 的 session id（负值、从 -1 递减），见
            // PTY_PENDING_ID_BASE 注释。
            next_pending_id: AtomicI64::new(PTY_PENDING_ID_BASE),
            #[cfg(test)]
            kill_failures: Mutex::new(HashSet::new()),
        });
        spawn_coalesce_thread(Arc::clone(&store));
        Self {
            _coalesce_guard: Arc::new(CoalesceShutdownGuard(Arc::clone(&store))),
            store,
        }
    }

    /// 更新终端背景主题：
    /// - 后续 spawn 的 PTY 注入新的 `COLORFGBG`，OSC 查询应答也读此状态；
    /// - 仅当主题值真正变化时，才向接受主动推送的 session 写 OSC 10/11/12。
    ///   窗口重挂载会反复 `set_app_theme` 同一主题；Grok 会把未请求的报告剥掉
    ///   `ESC` 后塞进 composer（`10;rgb:...`）。主题未变时不得再写 stdin。
    ///   写失败吞掉，不阻断调用方。项目终端 shell 与 Grok 不接受主动推送。
    pub fn set_theme(&self, theme: TerminalBackgroundTheme) {
        let changed = match self.store.app_theme.lock() {
            Ok(mut app_theme) => {
                let changed = *app_theme != theme;
                *app_theme = theme;
                changed
            }
            Err(_) => false,
        };
        if changed {
            self.push_theme_osc_to_live_sessions(theme);
        }
    }

    /// 尽力向接受主动推送的存活 PTY 推送与查询应答一致的 OSC 10/11/12 报告。
    fn push_theme_osc_to_live_sessions(&self, theme: TerminalBackgroundTheme) {
        let payload = crate::agent::pty_osc_color_reply::format_theme_osc_color_reports(theme);
        let handles: Vec<Arc<PtySessionHandle>> = match self.store.sessions.lock() {
            Ok(sessions) => sessions
                .values()
                .filter(|handle| handle.accepts_proactive_theme_osc)
                .cloned()
                .collect(),
            Err(_) => return,
        };
        for handle in handles {
            let Ok(mut writer) = handle.writer.lock() else {
                continue;
            };
            crate::agent::pty_osc_color_reply::best_effort_write_all(&mut *writer, &payload);
        }
    }

    #[cfg(test)]
    pub fn theme_for_test(&self) -> TerminalBackgroundTheme {
        self.store
            .app_theme
            .lock()
            .map(|theme| *theme)
            .unwrap_or(TerminalBackgroundTheme::Dark)
    }

    /// 注入带捕获 writer 的伪存活 session（真实 master/killer，写路径可观测）。
    /// 默认接受主题 OSC 主动推送（对齐 Agent TUI）。
    #[cfg(test)]
    pub(crate) fn insert_capturing_session_for_test(&self, session_id: i64) -> Arc<Mutex<Vec<u8>>> {
        self.insert_capturing_session_with_theme_push_for_test(session_id, true)
    }

    /// 同 `insert_capturing_session_for_test`，可指定是否接受主题 OSC 推送。
    #[cfg(test)]
    pub(crate) fn insert_capturing_session_with_theme_push_for_test(
        &self,
        session_id: i64,
        accepts_proactive_theme_osc: bool,
    ) -> Arc<Mutex<Vec<u8>>> {
        self.insert_capturing_session_for_project_for_test(
            session_id,
            0,
            accepts_proactive_theme_osc,
        )
    }

    /// 注入归属指定项目的捕获 session（真实 master/killer，写路径可观测）。
    /// 供「按 projectId 终止」测试构造多项目注册表。
    #[cfg(test)]
    pub(crate) fn insert_capturing_session_for_project_for_test(
        &self,
        session_id: i64,
        project_id: i64,
        accepts_proactive_theme_osc: bool,
    ) -> Arc<Mutex<Vec<u8>>> {
        let buffer = Arc::new(Mutex::new(Vec::new()));
        let writer: Box<dyn Write + Send> = Box::new(CapturingWriter {
            buffer: Arc::clone(&buffer),
            fail: false,
        });
        self.insert_session_with_writer_for_test(
            session_id,
            project_id,
            writer,
            accepts_proactive_theme_osc,
        );
        buffer
    }

    /// 注入写失败的伪 session。
    #[cfg(test)]
    pub(crate) fn insert_failing_session_for_test(&self, session_id: i64) {
        let writer: Box<dyn Write + Send> = Box::new(CapturingWriter {
            buffer: Arc::new(Mutex::new(Vec::new())),
            fail: true,
        });
        self.insert_session_with_writer_for_test(session_id, 0, writer, true);
    }

    #[cfg(test)]
    fn insert_session_with_writer_for_test(
        &self,
        session_id: i64,
        project_id: i64,
        writer: Box<dyn Write + Send>,
        accepts_proactive_theme_osc: bool,
    ) {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty for theme test");
        // 真实 writer 丢弃，改用可观测/可失败 writer，仅验证推送路径。
        drop(pair.master.take_writer().expect("take writer"));

        let mut command = CommandBuilder::new("sleep");
        command.arg("30");
        let child = pair
            .slave
            .spawn_command(command)
            .expect("spawn sleep for theme test");
        let killer = child.clone_killer();
        // 保持 child 存活至 killer drop；detach 到后台 wait 避免僵尸。
        thread::spawn(move || {
            let mut child = child;
            let _ = child.wait();
        });

        let handle = Arc::new(PtySessionHandle {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
            restore_buffer: Mutex::new(PtyRestoreBuffer::new()),
            restore_boundary_sequence: AtomicU64::new(0),
            log: Mutex::new(PtyLogWriter {
                path: std::path::PathBuf::from(format!(
                    "/tmp/redwhisk-theme-test-{session_id}.log"
                )),
                file: None,
                unflushed_bytes: 0,
                bytes_since_trim_check: 0,
            }),
            routing: Arc::new(PtySessionRouting {
                project_id: AtomicI64::new(project_id),
                session_id: AtomicI64::new(session_id),
                registered: AtomicBool::new(true),
            }),
            accepts_proactive_theme_osc,
            scan_osc_title: false,
        });
        self.store
            .sessions
            .lock()
            .expect("lock sessions")
            .insert(session_id, handle);
    }

    /// 取「login+interactive shell」的完整 `$PATH`，供 PTY 子进程注入。
    ///
    /// 解析由 `command_detector` 统一负责：PTY `-lic` 探测（含重试与单飞）成功后
    /// 才写入进程级缓存，login `-lc` 回退的降级 PATH 不缓存。本层不再二次缓存，
    /// 否则一次负载抖动就会把缺 nvm/node/pnpm 的 PATH 固定给后续所有终端。
    fn resolved_interactive_path(&self) -> Option<OsString> {
        crate::agent::command_detector::resolve_interactive_shell_path()
    }

    pub fn set_output_sink<F>(&self, sink: F)
    where
        F: Fn(PtyOutputEvent) + Send + Sync + 'static,
    {
        if let Ok(mut output_sink) = self.store.output_sink.lock() {
            *output_sink = Some(Arc::new(sink));
        }
    }

    pub fn set_title_sink<F>(&self, sink: F)
    where
        F: Fn(i64, i64, String) + Send + Sync + 'static,
    {
        if let Ok(mut title_sink) = self.store.title_sink.lock() {
            *title_sink = Some(Arc::new(sink));
        }
    }

    pub fn add_exit_sink(&self, sink: Arc<dyn Fn(i64) + Send + Sync>) {
        if let Ok(mut exit_sinks) = self.store.exit_sinks.lock() {
            exit_sinks.push(sink);
        }
    }

    /// 增加可见订阅计数；`count > 0` 时才会向 output_sink 推送 live 输出。
    /// 订阅前先 flush log，保证随后的 catch-up 能读到最新尾部。
    pub fn add_output_subscriber(&self, session_id: i64) {
        let _ = self.flush_log(session_id);
        if let Ok(mut subscribers) = self.store.subscribers.lock() {
            let count = subscribers.entry(session_id).or_insert(0);
            *count = count.saturating_add(1);
        }
    }

    /// 减少可见订阅计数；归零时丢弃 pending emit（不向 sink 推送）。
    pub fn remove_output_subscriber(&self, session_id: i64) {
        let should_discard_pending = {
            let Ok(mut subscribers) = self.store.subscribers.lock() else {
                return;
            };
            let Some(count) = subscribers.get_mut(&session_id) else {
                return;
            };
            *count = count.saturating_sub(1);
            if *count == 0 {
                subscribers.remove(&session_id);
                true
            } else {
                false
            }
        };
        if should_discard_pending {
            discard_pending_session(&self.store, session_id);
        }
    }

    /// 将 session 终端 log 刷到 OS（catch-up / 外部读之前调用）。
    pub fn flush_log(&self, session_id: i64) -> Result<(), String> {
        let session = self.lookup(session_id)?;
        let mut log = session
            .log
            .lock()
            .map_err(|_| "failed to lock PTY log writer".to_string())?;
        log.flush().map_err(|error| error.to_string())
    }

    /// TUI 完成归档前：flush 磁盘 log；若文件仍为空则把 restore buffer 回填进 log，
    /// 尽量避免「live 可见但归档读到空文件」。
    pub fn prepare_tui_log_for_archive(&self, session_id: i64) -> Result<(), String> {
        let session = self.lookup(session_id)?;
        let log_path = {
            let mut log = session
                .log
                .lock()
                .map_err(|_| "failed to lock PTY log writer".to_string())?;
            log.flush().map_err(|error| error.to_string())?;
            log.path.clone()
        };

        let on_disk_len = std::fs::metadata(&log_path)
            .map(|meta| meta.len())
            .unwrap_or(0);
        if on_disk_len > 0 {
            return Ok(());
        }

        let restore_bytes = {
            let restore_buffer = session
                .restore_buffer
                .lock()
                .map_err(|_| "failed to lock PTY restore buffer".to_string())?;
            restore_buffer.all_bytes()
        };
        if restore_bytes.is_empty() {
            return Ok(());
        }

        let mut log = session
            .log
            .lock()
            .map_err(|_| "failed to lock PTY log writer".to_string())?;
        log.write_all(&restore_bytes)?;
        log.flush().map_err(|error| error.to_string())
    }

    pub fn spawn_pending(&self, request: &PtySpawnRequest) -> Result<PendingPtySession, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: request.rows,
                cols: request.cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string())?;

        let mut command = build_command_builder(
            &request.command,
            request.initial_prompt.as_deref(),
            request.mode,
        );
        command.cwd(&request.working_dir);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        // 声明终端背景深浅，供 Claude Code / Codex 等 CLI 选择匹配的配色方案。
        if let Ok(theme) = self.store.app_theme.lock() {
            command.env("COLORFGBG", theme.color_fgbg());
        }
        // 注入 login+interactive 解析出的完整 PATH：GUI 启动的进程继承 launchd 极简
        // PATH，缺少 nvm/fnm 等交互式配置（.zshrc）写入的目录，PTY 子进程用非交互
        // `-lc` 执行用户命令（如 pnpm）会 command not found。探测必须走伪终端，
        // 否则 nvm 在无 TTY 管道里 timeout，2s 截断后注入失败。解析失败回退继承 PATH。
        if let Some(resolved_path) = self.resolved_interactive_path() {
            command.env("PATH", resolved_path);
        }
        for key in collect_leaked_multica_env_keys() {
            command.env_remove(key);
        }
        for (key, value) in &request.extra_env {
            if is_multica_env_key(OsStr::new(key)) {
                continue;
            }
            command.env(key, value);
        }

        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| error.to_string())?;
        // 释放父进程侧 slave 句柄，使子进程早退时 master reader 能立刻收到 EOF。
        drop(pair.slave);

        // 存在则保留历史（TUI resume 追加同一 log_path）；不存在则创建。
        // 勿用 File::create：会 truncate，破坏 resume 与 saved log 连贯展示。
        // 完成回看 discard_log：不打开、不创建任何日志文件。
        let log_writer = if request.discard_log {
            PtyLogWriter::discard()
        } else {
            OpenOptions::new()
                .create(true)
                .write(true)
                .open(&request.log_path)
                .map_err(|error| error.to_string())?;
            PtyLogWriter::open(Path::new(&request.log_path))?
        };

        let master = pair.master;
        let mut reader = master
            .try_clone_reader()
            .map_err(|error| error.to_string())?;
        let writer = master.take_writer().map_err(|error| error.to_string())?;
        let mut killer = child.clone_killer();

        // Codex TUI 启动后约 100ms 内会发 OSC 10/11 探测默认色；若等到 DB register
        // 再开 reader，探测必超时，底部 composer 退回默认背景与输出区同色。
        // 因此 spawn 后立刻挂载 reader（临时负 id），register 时 rekey。
        let pending_id = self.store.next_pending_id.fetch_sub(1, Ordering::AcqRel);
        let routing = Arc::new(PtySessionRouting {
            project_id: AtomicI64::new(0),
            session_id: AtomicI64::new(pending_id),
            registered: AtomicBool::new(false),
        });
        let handle = Arc::new(PtySessionHandle {
            master: Mutex::new(master),
            writer: Mutex::new(writer),
            killer: Mutex::new(child.clone_killer()),
            restore_buffer: Mutex::new(PtyRestoreBuffer::new()),
            restore_boundary_sequence: AtomicU64::new(0),
            log: Mutex::new(log_writer),
            routing: Arc::clone(&routing),
            // 见 `accepts_proactive_theme_osc`：shell 与 Grok 不推，避免 stdin 乱码。
            accepts_proactive_theme_osc: accepts_proactive_theme_osc(
                request.mode,
                &request.command,
            ),
            scan_osc_title: matches!(request.mode, PtyCommandMode::ExecReplace),
        });

        {
            let mut sessions = self
                .store
                .sessions
                .lock()
                .map_err(|_| "failed to lock PTY sessions".to_string())?;
            sessions.insert(pending_id, Arc::clone(&handle));
        }

        let reader_store = Arc::clone(&self.store);
        let reader_handle = Arc::clone(&handle);
        let reader_done = Arc::new(AtomicBool::new(false));
        let reader_done_signal = Arc::clone(&reader_done);
        thread::spawn(move || {
            run_reader_loop(reader_store, reader_handle, &mut reader, reader_done_signal);
        });

        // 启动探测窗口内 reader 已在应答 OSC；此处稳定性等待不再饿死颜色探测。
        let early_exit_result = ensure_child_started(
            child.as_mut(),
            request.startup_check_total_ms,
            request.startup_check_interval_ms,
        );
        let early_exit_error = match early_exit_result {
            Ok(None) => None,
            Ok(Some(exit_code)) => {
                let _ = killer.kill();
                let _ = child.wait();
                let wait_deadline = Instant::now() + Duration::from_millis(150);
                while !reader_done.load(Ordering::Acquire) && Instant::now() < wait_deadline {
                    thread::sleep(Duration::from_millis(10));
                }
                let mut raw_output = handle
                    .restore_buffer
                    .lock()
                    .map(|buf| buf.all_bytes())
                    .unwrap_or_default();
                if raw_output.is_empty() && !request.discard_log {
                    if let Ok(mut log) = handle.log.lock() {
                        let _ = log.flush();
                    }
                    raw_output = std::fs::read(&request.log_path).unwrap_or_default();
                }
                Some(
                    crate::agent::pty_exit_diagnostic::format_pty_early_exit_error(
                        &request.command,
                        exit_code,
                        &raw_output,
                    ),
                )
            }
            Err(error) => {
                let _ = killer.kill();
                let _ = child.wait();
                Some(error)
            }
        };
        if let Some(error) = early_exit_error {
            if let Ok(mut sessions) = self.store.sessions.lock() {
                sessions.remove(&pending_id);
            }
            discard_pending_session(&self.store, pending_id);
            return Err(error);
        }

        Ok(PendingPtySession {
            pending_id,
            child: Some(child),
            killer: Some(killer),
            store: Arc::clone(&self.store),
            disarmed: false,
        })
    }

    pub fn register<F>(
        &self,
        session_id: i64,
        pending: PendingPtySession,
        on_exit: F,
    ) -> Result<(), PtyRegisterError>
    where
        F: FnOnce(PtyExitStatus) + Send + 'static,
    {
        self.register_for_project(0, session_id, pending, on_exit)
    }

    pub fn register_for_project<F>(
        &self,
        project_id: i64,
        session_id: i64,
        mut pending: PendingPtySession,
        on_exit: F,
    ) -> Result<(), PtyRegisterError>
    where
        F: FnOnce(PtyExitStatus) + Send + 'static,
    {
        let pending_id = pending.pending_id;
        let handle = {
            let mut sessions = match self.store.sessions.lock() {
                Ok(sessions) => sessions,
                Err(_) => {
                    return Err(PtyRegisterError {
                        message: "failed to lock PTY sessions".to_string(),
                        pending,
                    });
                }
            };

            let Some(handle) = sessions.remove(&pending_id) else {
                return Err(PtyRegisterError {
                    message: format!("pending PTY session {pending_id} not found"),
                    pending,
                });
            };

            if sessions.contains_key(&session_id) {
                // 回滚：把 pending handle 放回原 key，避免泄漏 reader。
                sessions.insert(pending_id, Arc::clone(&handle));
                return Err(PtyRegisterError {
                    message: format!("PTY session {session_id} already registered"),
                    pending,
                });
            }

            sessions.insert(session_id, Arc::clone(&handle));
            handle
        };

        handle
            .routing
            .project_id
            .store(project_id, Ordering::Release);
        handle
            .routing
            .session_id
            .store(session_id, Ordering::Release);
        handle.routing.registered.store(true, Ordering::Release);

        let store = Arc::clone(&self.store);
        // 取出 child 用于 wait；disarm 防止 Drop 误杀已 rekey 的 live session。
        let mut child = match pending.child.take() {
            Some(child) => child,
            None => {
                return Err(PtyRegisterError {
                    message: "pending PTY child missing".to_string(),
                    pending,
                });
            }
        };
        let _ = pending.killer.take();
        pending.disarmed = true;
        // disarmed pending 仅在函数结束时 drop；避免 live session 被二次清理。
        drop(pending);

        thread::spawn(move || {
            let exit_code = child
                .wait()
                .ok()
                .and_then(|status| i32::try_from(status.exit_code()).ok());
            let had_subscribers = has_output_subscribers(&store, session_id);
            if let Ok(mut sessions) = store.sessions.lock() {
                sessions.remove(&session_id);
            }
            if let Ok(mut subscribers) = store.subscribers.lock() {
                subscribers.remove(&session_id);
            }
            // 退出前若仍有可见订阅，冲刷最后一包；否则丢弃 pending。
            if had_subscribers {
                flush_pending_session(&store, session_id);
            } else {
                discard_pending_session(&store, session_id);
            }
            if let Some(exit_sinks) = store.exit_sinks.lock().ok().map(|sinks| sinks.clone()) {
                for sink in exit_sinks {
                    sink(session_id);
                }
            }
            on_exit(PtyExitStatus { exit_code });
        });

        Ok(())
    }

    pub fn write_input(&self, session_id: i64, data: &str) -> Result<(), String> {
        let session = self.lookup(session_id)?;
        let mut writer = session
            .writer
            .lock()
            .map_err(|_| "failed to lock PTY writer".to_string())?;
        writer
            .write_all(data.as_bytes())
            .map_err(|error| error.to_string())?;
        writer.flush().map_err(|error| error.to_string())
    }

    pub fn resize(&self, session_id: i64, rows: u16, cols: u16) -> Result<(), String> {
        let session = self.lookup(session_id)?;
        let result = session
            .master
            .lock()
            .map_err(|_| "failed to lock PTY master".to_string())?
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| error.to_string());
        result
    }

    /// 强杀并等到子进程退出。展示形式切换后立刻 `thread/resume` 时，
    /// Codex 仍把刚被杀掉的 TUI 当作这个 thread 的 active writer。
    pub fn kill_and_wait(&self, session_id: i64) -> Result<(), String> {
        let session = self.lookup(session_id)?;
        let mut killer = session
            .killer
            .lock()
            .map_err(|_| "failed to lock PTY killer".to_string())?;
        killer.kill().map_err(|error| error.to_string())?;
        drop(killer);
        drop(session);
        let deadline = Instant::now() + Duration::from_secs(2);
        while self.contains(session_id) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        Ok(())
    }

    pub fn kill(&self, session_id: i64) -> Result<(), String> {
        #[cfg(test)]
        {
            let should_fail = self
                .store
                .kill_failures
                .lock()
                .map_err(|_| "failed to lock PTY kill failures".to_string())?
                .remove(&session_id);
            if should_fail {
                return Err("failed to kill PTY session".to_string());
            }
        }

        let session = self.lookup(session_id)?;
        let result = session
            .killer
            .lock()
            .map_err(|_| "failed to lock PTY killer".to_string())?
            .kill()
            .map_err(|error| error.to_string());
        result
    }

    /// 终止某项目当前注册的全部 PTY 会话（项目终端与 TUI Agent 会话共用同一注册路径）。
    ///
    /// 复用 [`PtySessionManager::kill`] 的强杀语义，逐个终止该项目归属的会话；项目归属取自
    /// 注册时写入的 `projectId`。已退出 / 从未注册的会话不在注册表中，因此重复调用天然安全，
    /// 不会报错或 panic。单个会话 kill 失败不阻断其余会话（窗口关闭 / 应用退出的终止路径是
    /// 尽力而为），返回本次成功终止的 session id（升序）。
    pub fn kill_project(&self, project_id: i64) -> Vec<i64> {
        let mut killed = Vec::new();
        for session_id in self.session_ids_for_project(project_id) {
            if self.kill(session_id).is_ok() {
                killed.push(session_id);
            }
        }
        killed
    }

    /// 枚举当前注册表中归属指定项目的会话 id（升序）。
    fn session_ids_for_project(&self, project_id: i64) -> Vec<i64> {
        let Ok(sessions) = self.store.sessions.lock() else {
            return Vec::new();
        };
        let mut session_ids: Vec<i64> = sessions
            .values()
            .filter(|handle| handle.routing.project_id.load(Ordering::Acquire) == project_id)
            .map(|handle| handle.routing.session_id.load(Ordering::Acquire))
            .collect();
        session_ids.sort_unstable();
        session_ids
    }

    /// 当前仍持有运行态的 PTY 会话所属项目 id（去重、升序）。
    ///
    /// 应用退出时据此枚举需要终止的项目，与 [`PtySessionManager::kill_project`] 配对使用。
    pub fn registered_project_ids(&self) -> Vec<i64> {
        let Ok(sessions) = self.store.sessions.lock() else {
            return Vec::new();
        };
        let mut project_ids: Vec<i64> = sessions
            .values()
            .map(|handle| handle.routing.project_id.load(Ordering::Acquire))
            .collect();
        project_ids.sort_unstable();
        project_ids.dedup();
        project_ids
    }

    pub fn contains(&self, session_id: i64) -> bool {
        self.store
            .sessions
            .lock()
            .map(|sessions| sessions.contains_key(&session_id))
            .unwrap_or(false)
    }

    pub fn restore_snapshot(&self, session_id: i64) -> Result<PtyRestoreSnapshot, String> {
        let session = self.lookup(session_id)?;
        let restore_buffer = session
            .restore_buffer
            .lock()
            .map_err(|_| "failed to lock PTY restore buffer".to_string())?;
        Ok(restore_buffer.snapshot(session_id))
    }

    pub fn restore_delta(
        &self,
        session_id: i64,
        since_sequence: Option<u64>,
    ) -> Result<PtyRestoreDelta, String> {
        let session = self.lookup(session_id)?;
        let delta = {
            let restore_buffer = session
                .restore_buffer
                .lock()
                .map_err(|_| "failed to lock PTY restore buffer".to_string())?;
            restore_buffer.delta_since(session_id, since_sequence)
        };
        session
            .restore_boundary_sequence
            .fetch_max(delta.sequence, Ordering::Release);
        let should_flush = self
            .store
            .pending_emits
            .lock()
            .ok()
            .and_then(|pending_emits| {
                pending_emits
                    .entries
                    .get(&session_id)
                    .map(|pending| pending.sequence <= delta.sequence)
            })
            .unwrap_or(false);
        if should_flush {
            flush_pending_session(&self.store, session_id);
        }
        Ok(delta)
    }

    /// 查询 PTY 前台进程组 leader 的当前工作目录。
    ///
    /// 通过 `MasterPty::process_group_leader()` 获取前台进程 PID，再读取其 cwd。
    /// macOS 用 `lsof -a -d cwd -p {pid} -Fn`，Linux 读 `/proc/{pid}/cwd` 符号链接。
    /// 这是 best-effort：拿不到 PID 或读取失败时返回 `Ok(None)`，不阻断渲染。
    pub fn current_cwd(&self, session_id: i64) -> Result<Option<String>, String> {
        let session = self.lookup(session_id)?;
        let master = session
            .master
            .lock()
            .map_err(|_| "failed to lock PTY master".to_string())?;
        let pid = master.process_group_leader();
        drop(master);

        let pid = match pid {
            Some(pid) if pid > 0 => pid,
            _ => return Ok(None),
        };

        Ok(read_cwd_for_pid(pid))
    }

    fn lookup(&self, session_id: i64) -> Result<Arc<PtySessionHandle>, String> {
        self.store
            .sessions
            .lock()
            .map_err(|_| "failed to lock PTY sessions".to_string())?
            .get(&session_id)
            .cloned()
            .ok_or_else(|| "session not found".to_string())
    }

    #[cfg(test)]
    pub(crate) fn poison_sessions_for_test(&self) {
        let store = Arc::clone(&self.store);
        let _ = thread::spawn(move || {
            let _guard = store.sessions.lock().expect("poison PTY session store");
            panic!("poison PTY session store");
        })
        .join();
    }

    #[cfg(test)]
    pub(crate) fn fail_kill_for_session_for_test(&self, session_id: i64) {
        self.store
            .kill_failures
            .lock()
            .expect("lock kill failures")
            .insert(session_id);
    }
}

fn run_reader_loop(
    store: Arc<PtySessionStore>,
    handle: Arc<PtySessionHandle>,
    reader: &mut Box<dyn Read + Send>,
    reader_done: Arc<AtomicBool>,
) {
    let mut buffer = [0_u8; 4096];
    let mut sequence = 0_u64;
    // Codex / Claude TUI 启动时的 OSC 10/11/12 颜色查询：在前端挂载前即时应答，
    // 避免 restore 抑制 onData 导致 composer 背景与输出区无法区分。
    // spawn 即启动本循环，覆盖 Agent Session 在 DB register 前的探测窗口。
    let mut osc_color_scanner = crate::agent::pty_osc_color_reply::OscColorQueryScanner::new();
    let mut osc_title_scanner = handle
        .scan_osc_title
        .then(crate::agent::session_title::OscTitleScanner::new);

    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                let data = &buffer[..count];
                if let Ok(mut log) = handle.log.lock() {
                    if log.write_all(data).is_err() {
                        break;
                    }
                } else {
                    break;
                }

                let theme = store
                    .app_theme
                    .lock()
                    .map(|theme| *theme)
                    .unwrap_or(TerminalBackgroundTheme::Dark);
                let osc_replies = osc_color_scanner.push(data, theme);
                if !osc_replies.is_empty() {
                    if let Ok(mut writer) = handle.writer.lock() {
                        let _ = writer.write_all(&osc_replies);
                        let _ = writer.flush();
                    }
                }

                sequence = sequence.saturating_add(1);
                if let Ok(mut restore_buffer) = handle.restore_buffer.lock() {
                    restore_buffer.push(sequence, data);
                }

                let (project_id, session_id, registered) = handle.routing.snapshot();
                crate::agent::pty_title_writer::dispatch_osc_titles(
                    &store.title_sink,
                    osc_title_scanner.as_mut(),
                    data,
                    project_id,
                    session_id,
                    registered,
                );
                // register 前不向外 emit（尚无真实 session 订阅）；restore_buffer 已保留。
                if registered && has_output_subscribers(&store, session_id) {
                    queue_output_chunk(
                        &store,
                        project_id,
                        session_id,
                        sequence,
                        data,
                        &handle.restore_boundary_sequence,
                    );
                }
            }
            Err(_) => break,
        }
    }

    let (_project_id, session_id, registered) = handle.routing.snapshot();
    // 仅 flush：退出路径不要 force trim（trim 会关句柄再 reopen，
    // 若归档已删除 runtime 文件会重新创建空文件）。
    if let Ok(mut log) = handle.log.lock() {
        let _ = log.flush();
    }
    if registered && has_output_subscribers(&store, session_id) {
        flush_pending_session(&store, session_id);
    } else {
        discard_pending_session(&store, session_id);
    }
    reader_done.store(true, Ordering::Release);
}

fn spawn_coalesce_thread(store: Arc<PtySessionStore>) {
    thread::spawn(move || {
        let max_window = Duration::from_millis(EMIT_COALESCE_MAX_MS);
        let Ok(mut state) = store.pending_emits.lock() else {
            return;
        };
        while !state.shutdown {
            if state.entries.is_empty() {
                let Ok(guard) = store.coalesce_cvar.wait(state) else {
                    return;
                };
                state = guard;
                continue;
            }
            let mut due_ids = Vec::new();
            let mut min_rem: Option<Duration> = None;
            for (&session_id, pending) in &state.entries {
                let elapsed = pending.first_at.elapsed();
                if pending.data.len() >= EMIT_COALESCE_MAX_BYTES || elapsed >= max_window {
                    due_ids.push(session_id);
                } else {
                    let rem = max_window - elapsed;
                    min_rem = Some(min_rem.map_or(rem, |m| m.min(rem)));
                }
            }
            if !due_ids.is_empty() {
                let drained: Vec<_> = due_ids
                    .into_iter()
                    .filter_map(|id| state.entries.remove(&id))
                    .collect();
                drop(state);
                for pending in drained {
                    emit_pending_event(&store, pending);
                }
                let Ok(guard) = store.pending_emits.lock() else {
                    return;
                };
                state = guard;
            } else if let Some(wait_for) = min_rem {
                let Ok((guard, _)) = store.coalesce_cvar.wait_timeout(state, wait_for) else {
                    return;
                };
                state = guard;
            }
        }
    });
}

fn has_output_subscribers(store: &PtySessionStore, session_id: i64) -> bool {
    store
        .subscribers
        .lock()
        .ok()
        .map(|subscribers| subscribers.get(&session_id).copied().unwrap_or(0) > 0)
        .unwrap_or(false)
}

fn queue_output_chunk(
    store: &PtySessionStore,
    project_id: i64,
    session_id: i64,
    sequence: u64,
    data: &[u8],
    restore_boundary_sequence: &AtomicU64,
) {
    let mut split_evicted: Option<PendingEmit> = None;
    let (should_flush, inserted_new) = {
        let Ok(mut pending_emits) = store.pending_emits.lock() else {
            return;
        };
        let restore_boundary = restore_boundary_sequence.load(Ordering::Acquire);
        if let Some(existing) = pending_emits.entries.get(&session_id) {
            if existing.sequence <= restore_boundary && sequence > restore_boundary {
                split_evicted = pending_emits.entries.remove(&session_id);
            }
        }
        let inserted_new = !pending_emits.entries.contains_key(&session_id);
        let entry = pending_emits
            .entries
            .entry(session_id)
            .or_insert_with(|| PendingEmit {
                project_id,
                session_id,
                sequence,
                data: Vec::new(),
                first_at: Instant::now(),
            });
        entry.project_id = project_id;
        entry.session_id = session_id;
        entry.sequence = sequence;
        entry.data.extend_from_slice(data);
        let should_flush = entry.data.len() >= EMIT_COALESCE_MAX_BYTES
            || entry.first_at.elapsed() >= Duration::from_millis(EMIT_COALESCE_MAX_MS);
        (should_flush, inserted_new)
    };

    if let Some(evicted) = split_evicted {
        emit_pending_event(store, evicted);
    }
    if should_flush {
        flush_pending_session(store, session_id);
    } else if inserted_new {
        store.coalesce_cvar.notify_one();
    }
}

fn emit_pending_event(store: &PtySessionStore, pending: PendingEmit) {
    if pending.data.is_empty() {
        return;
    }
    if let Some(output_sink) = store.output_sink.lock().ok().and_then(|sink| sink.clone()) {
        output_sink(PtyOutputEvent {
            project_id: pending.project_id,
            session_id: pending.session_id,
            sequence: pending.sequence,
            data: pending.data,
        });
    }
}

fn flush_pending_session(store: &PtySessionStore, session_id: i64) {
    let pending = {
        let Ok(mut pending_emits) = store.pending_emits.lock() else {
            return;
        };
        pending_emits.entries.remove(&session_id)
    };
    let Some(pending) = pending else {
        return;
    };
    emit_pending_event(store, pending);
}

fn discard_pending_session(store: &PtySessionStore, session_id: i64) {
    if let Ok(mut pending_emits) = store.pending_emits.lock() {
        pending_emits.entries.remove(&session_id);
    }
}

impl PtyLogWriter {
    fn discard() -> Self {
        Self {
            path: Path::new("").to_path_buf(),
            file: None,
            unflushed_bytes: 0,
            bytes_since_trim_check: 0,
        }
    }

    fn open(path: &Path) -> Result<Self, String> {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|error| error.to_string())?;
        Ok(Self {
            path: path.to_path_buf(),
            file: Some(BufWriter::with_capacity(LOG_FLUSH_EVERY_BYTES, file)),
            unflushed_bytes: 0,
            bytes_since_trim_check: 0,
        })
    }

    fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        let Some(file) = self.file.as_mut() else {
            if self.path.as_os_str().is_empty() {
                return Ok(());
            }
            return Err("log writer closed".to_string());
        };
        file.write_all(data).map_err(|error| error.to_string())?;
        self.unflushed_bytes = self.unflushed_bytes.saturating_add(data.len());
        self.bytes_since_trim_check = self.bytes_since_trim_check.saturating_add(data.len());

        if self.unflushed_bytes >= LOG_FLUSH_EVERY_BYTES {
            self.flush()?;
        }
        self.trim_if_needed(false)?;
        Ok(())
    }

    fn flush(&mut self) -> Result<(), String> {
        if let Some(file) = self.file.as_mut() {
            file.flush().map_err(|error| error.to_string())?;
        }
        self.unflushed_bytes = 0;
        Ok(())
    }

    fn trim_if_needed(&mut self, force: bool) -> Result<(), String> {
        if !force && self.bytes_since_trim_check < LOG_TRIM_CHECK_EVERY_BYTES {
            return Ok(());
        }
        self.flush()?;
        // 关闭句柄后再裁剪，避免与追加写竞争。
        self.file = None;
        trim_log_file(&self.path, LOG_MAX_BYTES)?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .map_err(|error| error.to_string())?;
        self.file = Some(BufWriter::with_capacity(LOG_FLUSH_EVERY_BYTES, file));
        self.bytes_since_trim_check = 0;
        Ok(())
    }
}

pub(crate) fn trim_log_file(path: &Path, max_bytes: usize) -> Result<(), String> {
    if max_bytes == 0 || !path.exists() {
        return Ok(());
    }

    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|error| error.to_string())?;
    let len = file.metadata().map_err(|error| error.to_string())?.len();
    if len <= max_bytes as u64 {
        return Ok(());
    }

    let suffix = read_log_suffix(path, max_bytes).map_err(|error| error.to_string())?;
    let kept = trim_suffix(&suffix, max_bytes);
    file.seek(SeekFrom::Start(0))
        .map_err(|error| error.to_string())?;
    file.write_all(kept).map_err(|error| error.to_string())?;
    file.set_len(kept.len() as u64)
        .map_err(|error| error.to_string())?;
    file.flush().map_err(|error| error.to_string())
}

/// 在已经读入的后缀上决定保留哪一段。语义与整文件裁剪一致。
fn trim_suffix(content: &[u8], max_bytes: usize) -> &[u8] {
    use crate::agent::terminal_log_tail::safe_terminal_log_tail_start;

    if content.len() <= max_bytes {
        return content;
    }
    // TUI 日志几乎全是 CSI/OSC：优先按转义/UTF-8 边界裁，再尽量贴到最近换行，
    // 避免半截 ESC 序列残留在文件头。
    let mut cut = safe_terminal_log_tail_start(content, max_bytes);
    if let Some(relative) = content[cut..].iter().position(|byte| *byte == b'\n') {
        let newline_cut = cut.saturating_add(relative).saturating_add(1);
        if newline_cut < content.len() && content.len() - newline_cut >= max_bytes.saturating_div(2)
        {
            cut = newline_cut;
        }
    }
    &content[cut..]
}

impl PendingPtySession {
    pub fn write_input(&mut self, data: &str) -> Result<(), String> {
        let handle = {
            let sessions = self
                .store
                .sessions
                .lock()
                .map_err(|_| "failed to lock PTY sessions".to_string())?;
            sessions
                .get(&self.pending_id)
                .cloned()
                .ok_or_else(|| format!("pending PTY session {} not found", self.pending_id))?
        };
        let mut writer = handle
            .writer
            .lock()
            .map_err(|_| "failed to lock PTY writer".to_string())?;
        writer
            .write_all(data.as_bytes())
            .map_err(|error| error.to_string())?;
        writer.flush().map_err(|error| error.to_string())
    }

    pub fn terminate(self) {
        // 清理由 Drop 统一完成。
        drop(self);
    }
}

impl Drop for PendingPtySession {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        if let Some(mut killer) = self.killer.take() {
            let _ = killer.kill();
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        if let Ok(mut sessions) = self.store.sessions.lock() {
            sessions.remove(&self.pending_id);
        }
        discard_pending_session(&self.store, self.pending_id);
    }
}

pub fn read_terminal_snapshot(path: &Path, max_bytes: usize) -> Result<String, String> {
    read_terminal_snapshot_with_meta(path, max_bytes).map(|(text, _)| text)
}

pub fn read_terminal_snapshot_with_meta(
    path: &Path,
    max_bytes: usize,
) -> Result<(String, bool), String> {
    if !path.exists() {
        return Ok((String::new(), false));
    }

    let (tail, is_truncated, loaded_bytes) =
        read_log_tail_with_truncation(path, max_bytes).map_err(|error| error.to_string())?;
    #[cfg(test)]
    note_terminal_snapshot_bytes(loaded_bytes);
    #[cfg(not(test))]
    let _ = loaded_bytes;
    Ok((String::from_utf8_lossy(&tail).to_string(), is_truncated))
}

/// 读取指定 PID 的当前工作目录。best-effort：失败返回 `None`。
fn read_cwd_for_pid(pid: i32) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        return std::fs::read_link(format!("/proc/{pid}/cwd"))
            .ok()
            .and_then(|path| path.to_str().map(|s| s.to_string()));
    }

    #[cfg(target_os = "macos")]
    {
        let output = Command::new("lsof")
            .args(["-a", "-d", "cwd", "-p", &pid.to_string(), "-Fn"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        // lsof -Fn 输出每行以单个字符前缀开头，cwd 路径行前缀为 'n'。
        for line in stdout.lines() {
            if let Some(path) = line.strip_prefix('n') {
                if !path.is_empty() {
                    return Some(path.to_string());
                }
            }
        }
        None
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = pid;
        None
    }
}

fn ensure_child_started(
    child: &mut dyn Child,
    total_ms: u64,
    interval_ms: u64,
) -> Result<Option<u32>, String> {
    let iterations = total_ms / interval_ms;
    let deadline = Instant::now() + Duration::from_millis(total_ms);

    for _ in 0..iterations {
        if let Some(status) = child.try_wait().map_err(|error| error.to_string())? {
            return Ok(Some(status.exit_code()));
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        thread::sleep(remaining.min(Duration::from_millis(interval_ms)));
    }

    Ok(None)
}

pub(crate) fn build_shell_command_line(command: &str, prompt: Option<&str>) -> String {
    let mut command_line = format!("exec {command}");
    if let Some(prompt) = prompt {
        command_line.push(' ');
        command_line.push_str(&shell_quote(prompt));
    }
    format!("{command_line} || exit $?")
}

/// 构造「执行 command 后落到交互式 login shell」的 `-lc` 命令串。
/// command 为空或就是 shell 本身时，直接进入纯交互式 login shell。
/// 用 `-lc`（而非 `-lic`）执行 command：zsh 的 `-i -c` 组合在有 `.zshrc`（如
/// powerlevel10k）时不会可靠执行 `-c` 命令，因此先以非交互 login shell 跑完 command，
/// 再 `exec $SHELL -li` 进入交互式 login shell，命令退出后保留 shell。
///
/// 非交互 `-lc` 包装 shell 不开启作业控制，与前台 command 共处同一前台进程组；
/// 用户 Ctrl+C 中断 command 时，SIGINT 会同时发给包装 shell 把它一起杀死，导致永远
/// 到不了 `exec $SHELL -li`，PTY 退出、session 失活。因此运行 command 前给包装 shell
/// 装一个 no-op INT trap 让它存活（被捕获的信号在派生外部命令子进程时会被复位为默认
/// 动作，故 command 仍会正常收到 SIGINT 被中断），exec 前再复位。
///
/// 启动命令在非交互包装 shell 中执行，不会进入交互 shell 的 history。exec 交互
/// shell 前按 shell 类型注入 history 种子（zsh: ZDOTDIR + `print -s`；bash:
/// `--rcfile` + `history -s`），使用户按上箭头时能召回窗口刚运行的启动命令。
fn build_shell_keepalive_command_line(command: &str, shell: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() || trimmed == shell {
        format!("exec {shell} -li")
    } else {
        let seed_exec = build_interactive_history_seed_exec(shell, trimmed);
        format!("trap ':' INT; {trimmed}; trap - INT; {seed_exec}")
    }
}

/// 构造「将 launch command 写入交互 shell 内存 history 后 exec」的片段。
///
/// 通过环境变量 `REDWHISK_LAUNCH_HISTORY_SEED` 传递命令原文，避免把任意用户输入
/// 再次拼进生成的 rc 文件时出现嵌套引号问题。
fn build_interactive_history_seed_exec(shell: &str, command: &str) -> String {
    let quoted = shell_quote(command);
    let basename = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(shell);

    if basename == "zsh" || basename.starts_with("zsh-") {
        // ZDOTDIR 代理：在临时 .zshrc 里 `print -s` 写入内存 history，再 source 用户配置。
        // 不直接改写用户 HISTFILE，避免污染其它终端会话。
        //
        // 写入 .zshrc 的 `print -s` / `unset` 行必须用单引号传给 printf，避免外层
        // `-lc` shell 过早展开 `$REDWHISK_LAUNCH_HISTORY_SEED`。
        let mut script = String::new();
        script.push_str("export REDWHISK_LAUNCH_HISTORY_SEED=");
        script.push_str(&quoted);
        script.push_str("; _rw_dir=$(mktemp -d \"${TMPDIR:-/tmp}/rw-term-hist.XXXXXX\") || exec ");
        script.push_str(shell);
        script.push_str(" -li; _rw_real=\"${ZDOTDIR:-$HOME}\"; ");
        script.push_str(
            "printf '%s\\n' \"[[ -r \\\"$_rw_real/.zshenv\\\" ]] && source \\\"$_rw_real/.zshenv\\\"\" \"export ZDOTDIR=\\\"$_rw_dir\\\"\" > \"$_rw_dir/.zshenv\"; ",
        );
        script.push_str(
            "printf '%s\\n' \"[[ -r \\\"$_rw_real/.zprofile\\\" ]] && source \\\"$_rw_real/.zprofile\\\"\" > \"$_rw_dir/.zprofile\"; ",
        );
        script.push_str(
            "printf '%s\\n' 'print -s -- \"$REDWHISK_LAUNCH_HISTORY_SEED\"' 'unset REDWHISK_LAUNCH_HISTORY_SEED' \"[[ -r \\\"$_rw_real/.zshrc\\\" ]] && source \\\"$_rw_real/.zshrc\\\"\" > \"$_rw_dir/.zshrc\"; ",
        );
        script.push_str(
            "printf '%s\\n' \"[[ -r \\\"$_rw_real/.zlogin\\\" ]] && source \\\"$_rw_real/.zlogin\\\"\" \"export ZDOTDIR=\\\"$_rw_real\\\"\" \"command rm -rf \\\"$_rw_dir\\\"\" > \"$_rw_dir/.zlogin\"; ",
        );
        script.push_str("ZDOTDIR=\"$_rw_dir\" exec ");
        script.push_str(shell);
        script.push_str(" -li");
        script
    } else if basename == "bash" || basename.starts_with("bash-") {
        // bash login 交互不会读 --rcfile；用非 login `-i` + --rcfile，先 history -s 再 source bashrc。
        // PATH 已由 PTY 层注入完整交互 PATH，通常不依赖 login profile。
        let mut script = String::new();
        script.push_str("export REDWHISK_LAUNCH_HISTORY_SEED=");
        script.push_str(&quoted);
        script.push_str("; _rw_rc=$(mktemp \"${TMPDIR:-/tmp}/rw-term-hist.XXXXXX\") || exec ");
        script.push_str(shell);
        script.push_str(" -li; ");
        script.push_str(
            "printf '%s\\n' 'history -s -- \"$REDWHISK_LAUNCH_HISTORY_SEED\"' 'unset REDWHISK_LAUNCH_HISTORY_SEED' '[[ -f \"$HOME/.bashrc\" ]] && . \"$HOME/.bashrc\"' \"command rm -f \\\"$_rw_rc\\\"\" > \"$_rw_rc\"; ",
        );
        script.push_str("exec ");
        script.push_str(shell);
        script.push_str(" --rcfile \"$_rw_rc\" -i");
        script
    } else {
        let mut script = String::from("exec ");
        script.push_str(shell);
        script.push_str(" -li");
        script
    }
}

fn build_command_builder(
    command: &str,
    prompt: Option<&str>,
    mode: PtyCommandMode,
) -> CommandBuilder {
    #[cfg(unix)]
    {
        let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        match mode {
            PtyCommandMode::ExecReplace => {
                let mut builder = CommandBuilder::new(shell);
                builder.arg("-lc");
                builder.arg(build_shell_command_line(command, prompt));
                builder
            }
            PtyCommandMode::InteractiveRun => {
                let keepalive = build_shell_keepalive_command_line(command, &shell);
                let mut builder = CommandBuilder::new(shell);
                builder.arg("-lc");
                builder.arg(keepalive);
                builder
            }
        }
    }

    #[cfg(not(unix))]
    {
        let _ = mode;
        let mut builder = CommandBuilder::new(command);
        if let Some(prompt) = prompt {
            builder.arg(prompt);
        }
        builder
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}

#[cfg(test)]
struct CapturingWriter {
    buffer: Arc<Mutex<Vec<u8>>>,
    fail: bool,
}

#[cfg(test)]
impl Write for CapturingWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.fail {
            return Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "capturing writer forced failure",
            ));
        }
        self.buffer
            .lock()
            .expect("capturing writer buffer")
            .extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        if self.fail {
            return Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "capturing writer forced flush failure",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_shell_command_line, build_shell_keepalive_command_line, read_terminal_snapshot,
        reset_terminal_snapshot_bytes, terminal_snapshot_bytes, trim_log_file, PtySessionManager,
        TerminalBackgroundTheme,
    };
    use crate::agent::pty_osc_color_reply::format_theme_osc_color_reports;
    use crate::agent::test_support::{pty_test_lock, wait_for_pty_marker};
    use std::io::Write;

    #[test]
    fn terminal_background_theme_color_fgbg_matches_palette() {
        assert_eq!(TerminalBackgroundTheme::Dark.color_fgbg(), "15;0");
        assert_eq!(TerminalBackgroundTheme::Light.color_fgbg(), "0;15");
    }

    /// 项目终端的 registry session id 与 PTY pending id 必须是两套不相交的命名空间。
    ///
    /// `open_project` 会把终端 restore 丢到后台任务，前端终端 Activity 的 hydrate 又
    /// 会自己跑一次 `ensure`；两条循环对同一项目不同 config 并发 spawn 时，「分配
    /// session id 的先后」与「spawn 内部取 pending id 的先后」可能相反（交互式 PATH
    /// 探测耗时可到数十秒）。若两套 id 都从 -1 递减，交错注册就会互相顶掉句柄：
    /// 该 session 注册失败（命令型终端静默不报错），或 registry 指向的 log 文件
    /// 根本不是该会话 writer 写的那份（前端 catch-up 永远读到空首屏，只有新输出
    /// 才走 live 显示）。
    #[cfg(unix)]
    #[test]
    fn register_keeps_pending_ids_disjoint_from_registry_session_ids() {
        use super::{PtyCommandMode, PtySpawnRequest};
        use crate::agent::command_detector::pin_test_interactive_shell_path;

        let _env_guard = pty_test_lock();
        // 固定交互式 PATH 解析，避免测试真的去拉起 .zshrc 探测。
        let _pin = pin_test_interactive_shell_path(Some(std::ffi::OsString::from(
            "/usr/bin:/bin:/usr/sbin:/sbin",
        )));

        let temp = tempfile::tempdir().expect("temp dir");
        let manager = PtySessionManager::new();
        let log_a = temp.path().join("session-1.log");
        let log_b = temp.path().join("session-2.log");

        let spawn = |command: &str, log_path: &std::path::Path| {
            manager
                .spawn_pending(&PtySpawnRequest {
                    mode: PtyCommandMode::InteractiveRun,
                    command: command.to_string(),
                    working_dir: temp.path().to_string_lossy().to_string(),
                    log_path: log_path.to_string_lossy().to_string(),
                    discard_log: false,
                    initial_prompt: None,
                    rows: 24,
                    cols: 80,
                    startup_check_total_ms: 200,
                    startup_check_interval_ms: 20,
                    extra_env: Vec::new(),
                })
                .expect("spawn pending")
        };

        // registry 先给会话 1/2 分配 -1/-2；两个 spawn 的完成先后与之相反。
        let pending_b = spawn("printf 'MARK-B\\n'; sleep 30", &log_b);
        let pending_a = spawn("printf 'MARK-A\\n'; sleep 30", &log_a);
        std::thread::sleep(std::time::Duration::from_millis(400));

        manager
            .register(-2, pending_b, |_| {})
            .expect("会话 2 必须在并发交错下注册成功");
        manager
            .register(-1, pending_a, |_| {})
            .expect("会话 1 必须在并发交错下注册成功");

        wait_for_pty_marker(&manager, -2, b"MARK-B");
        wait_for_pty_marker(&manager, -1, b"MARK-A");

        // 每个 session 的 flush 必须刷到自己那份 log（前端 catch-up 读的就是它）。
        manager.flush_log(-2).expect("flush 会话 2");
        manager.flush_log(-1).expect("flush 会话 1");
        let bytes_b = std::fs::read(&log_b).expect("read session 2 log");
        let bytes_a = std::fs::read(&log_a).expect("read session 1 log");
        assert_eq!(
            String::from_utf8_lossy(&bytes_b).trim(),
            "MARK-B",
            "会话 2 的 log 必须由会话 2 的 writer 写入"
        );
        assert_eq!(
            String::from_utf8_lossy(&bytes_a).trim(),
            "MARK-A",
            "会话 1 的 log 必须由会话 1 的 writer 写入"
        );

        let _ = manager.kill(-1);
        let _ = manager.kill(-2);
    }

    #[test]
    fn build_shell_command_line_preserves_command_arguments() {
        assert_eq!(
            build_shell_command_line("claude --permission-mode bypassPermissions", None),
            "exec claude --permission-mode bypassPermissions || exit $?"
        );
    }

    #[test]
    fn build_shell_command_line_quotes_prompt_argument() {
        assert_eq!(
            build_shell_command_line(
                "codex --dangerously-bypass-approvals-and-sandbox",
                Some("fix 'bug'")
            ),
            "exec codex --dangerously-bypass-approvals-and-sandbox 'fix '\"'\"'bug'\"'\"'' || exit $?"
        );
    }

    #[test]
    fn build_shell_keepalive_command_line_runs_command_then_interactive_shell() {
        let zsh_line = build_shell_keepalive_command_line("grok", "/bin/zsh");
        assert!(
            zsh_line.starts_with("trap ':' INT; grok; trap - INT; "),
            "should run command under INT trap first: {zsh_line}"
        );
        assert!(
            zsh_line.contains("export REDWHISK_LAUNCH_HISTORY_SEED='grok'"),
            "should export launch command for history seed: {zsh_line}"
        );
        assert!(
            zsh_line.contains(r#"print -s -- "$REDWHISK_LAUNCH_HISTORY_SEED""#),
            "zsh should seed history via print -s: {zsh_line}"
        );
        assert!(
            zsh_line.contains(r#"ZDOTDIR="$_rw_dir" exec /bin/zsh -li"#),
            "zsh should exec interactive login shell via seeded ZDOTDIR: {zsh_line}"
        );

        let zsh_args = build_shell_keepalive_command_line("grok --model x", "/bin/zsh");
        assert!(zsh_args.starts_with("trap ':' INT; grok --model x; trap - INT; "));
        assert!(zsh_args.contains("export REDWHISK_LAUNCH_HISTORY_SEED='grok --model x'"));

        let bash_line = build_shell_keepalive_command_line("pnpm dev:admin-api", "/bin/bash");
        assert!(bash_line.starts_with("trap ':' INT; pnpm dev:admin-api; trap - INT; "));
        assert!(bash_line.contains("export REDWHISK_LAUNCH_HISTORY_SEED='pnpm dev:admin-api'"));
        assert!(
            bash_line.contains(r#"history -s -- "$REDWHISK_LAUNCH_HISTORY_SEED""#),
            "bash should seed history via history -s: {bash_line}"
        );
        assert!(
            bash_line.contains(r#"exec /bin/bash --rcfile "$_rw_rc" -i"#),
            "bash should exec interactive shell with seed rcfile: {bash_line}"
        );
    }

    #[test]
    fn build_shell_keepalive_command_line_plain_shell_for_empty_or_shell() {
        assert_eq!(
            build_shell_keepalive_command_line("", "/bin/zsh"),
            "exec /bin/zsh -li"
        );
        assert_eq!(
            build_shell_keepalive_command_line("   ", "/bin/zsh"),
            "exec /bin/zsh -li"
        );
        assert_eq!(
            build_shell_keepalive_command_line("/bin/zsh", "/bin/zsh"),
            "exec /bin/zsh -li"
        );
    }

    #[test]
    fn build_shell_keepalive_command_line_quotes_history_seed_with_special_chars() {
        let line = build_shell_keepalive_command_line("echo 'x'", "/bin/zsh");
        let expected_seed = format!(
            "export REDWHISK_LAUNCH_HISTORY_SEED={}",
            super::shell_quote("echo 'x'")
        );
        assert!(
            line.contains(&expected_seed),
            "history seed must shell-quote single quotes: {line}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn interactive_run_keepalive_seeds_launch_command_into_zsh_history() {
        use super::{PtyCommandMode, PtySpawnRequest};

        let _env_guard = pty_test_lock();
        let temp = tempfile::tempdir().expect("temp dir");
        let user_zdot = temp.path().join("user-zdot");
        std::fs::create_dir_all(&user_zdot).expect("user zdot");
        // 隔离用户配置，避免 powerlevel10k 等拖慢/干扰 history 探测。
        std::fs::write(user_zdot.join(".zshrc"), "PS1='%# '\n").expect("write zshrc");
        let log_path = temp.path().join("term.log");
        let launch = "printf '%s' 'LAUNCHED'";

        let original_shell = std::env::var_os("SHELL");
        let original_zdot = std::env::var_os("ZDOTDIR");
        let original_home = std::env::var_os("HOME");
        std::env::set_var("SHELL", "/bin/zsh");
        std::env::set_var("ZDOTDIR", &user_zdot);
        std::env::set_var("HOME", temp.path());

        // 交互式 PATH 缓存是全进程共享的，而本测试改了 HOME / ZDOTDIR：按线程固定
        // 解析结果，避免与并发的 spawn 测试互相覆盖（见 command_detector 测试覆盖）。
        let _interactive_path_guard =
            crate::agent::command_detector::pin_test_interactive_shell_path(
                crate::agent::command_detector::resolve_interactive_shell_path_without_cache(),
            );

        let manager = PtySessionManager::new();
        let pending = match manager.spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::InteractiveRun,
            command: launch.to_string(),
            working_dir: temp.path().to_string_lossy().to_string(),
            log_path: log_path.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 200,
            startup_check_interval_ms: 20,
            extra_env: Vec::new(),
        }) {
            Ok(pending) => pending,
            Err(error) => {
                restore_env(original_shell, original_zdot, original_home);
                panic!("spawn pending failed: {error}");
            }
        };
        if let Err(error) = manager.register(9_001, pending, |_| {}) {
            restore_env(original_shell, original_zdot, original_home);
            panic!("register failed: {error:?}");
        }

        // 等待启动命令执行并落入交互 shell。
        let mut launched = false;
        for _ in 0..80 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let snapshot = match manager.restore_snapshot(9_001) {
                Ok(snapshot) => snapshot,
                Err(_) => continue,
            };
            let text = snapshot
                .chunks
                .iter()
                .flat_map(|chunk| chunk.iter().copied())
                .collect::<Vec<u8>>();
            if String::from_utf8_lossy(&text).contains("LAUNCHED") {
                launched = true;
                break;
            }
        }
        if !launched {
            let _ = manager.kill(9_001);
            restore_env(original_shell, original_zdot, original_home);
            panic!("launch command should run");
        }

        // 再等一小段时间确保交互 shell 完成 history 初始化。
        std::thread::sleep(std::time::Duration::from_millis(300));
        manager
            .write_input(9_001, "print -r -- LAST=${history[$#history]}\r")
            .expect("write history probe");

        let mut saw_history = false;
        let mut last_snapshot = String::new();
        for _ in 0..80 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let snapshot = match manager.restore_snapshot(9_001) {
                Ok(snapshot) => snapshot,
                Err(_) => continue,
            };
            let text = snapshot
                .chunks
                .iter()
                .flat_map(|chunk| chunk.iter().copied())
                .collect::<Vec<u8>>();
            last_snapshot = String::from_utf8_lossy(&text).into_owned();
            if last_snapshot.contains(&format!("LAST={launch}")) {
                saw_history = true;
                break;
            }
        }

        let _ = manager.kill(9_001);
        restore_env(original_shell, original_zdot, original_home);

        assert!(
            saw_history,
            "interactive shell history should recall launch command `{launch}`; snapshot tail:\n{}",
            tail_chars(&last_snapshot, 1200)
        );
    }

    #[cfg(unix)]
    #[test]
    fn interactive_run_finds_zshrc_command_when_non_tty_rc_would_block() {
        use super::{PtyCommandMode, PtySpawnRequest};
        use std::os::unix::fs::PermissionsExt;

        let _env_guard = pty_test_lock();
        let temp = tempfile::tempdir().expect("temp dir");
        let user_zdot = temp.path().join("user-zdot");
        let bin_dir = temp.path().join("bin");
        std::fs::create_dir_all(&user_zdot).expect("user zdot");
        std::fs::create_dir_all(&bin_dir).expect("bin dir");
        let pnpm = bin_dir.join("pnpm");
        std::fs::write(&pnpm, "#!/bin/sh\nprintf '%s\\n' 'PNPMOK'\n").expect("fake pnpm");
        std::fs::set_permissions(&pnpm, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        std::fs::write(
            user_zdot.join(".zshrc"),
            format!(
                "PS1='%# '\nif [[ -t 0 ]]; then export PATH=\"{}:$PATH\"; else sleep 20; fi\n",
                bin_dir.display()
            ),
        )
        .expect("write zshrc");
        let log_path = temp.path().join("term.log");

        let original_shell = std::env::var_os("SHELL");
        let original_zdot = std::env::var_os("ZDOTDIR");
        let original_home = std::env::var_os("HOME");
        let original_path = std::env::var_os("PATH");
        std::env::set_var("SHELL", "/bin/zsh");
        std::env::set_var("ZDOTDIR", &user_zdot);
        std::env::set_var("HOME", temp.path());
        std::env::set_var("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");

        // 同 `interactive_run_keepalive_seeds_launch_command_into_zsh_history`：本测试
        // 改了 HOME / ZDOTDIR / PATH，必须按线程固定交互式 PATH 解析结果。
        let _interactive_path_guard =
            crate::agent::command_detector::pin_test_interactive_shell_path(
                crate::agent::command_detector::resolve_interactive_shell_path_without_cache(),
            );

        let manager = PtySessionManager::new();
        let pending = match manager.spawn_pending(&PtySpawnRequest {
            mode: PtyCommandMode::InteractiveRun,
            command: "pnpm".to_string(),
            working_dir: temp.path().to_string_lossy().to_string(),
            log_path: log_path.to_string_lossy().to_string(),
            discard_log: false,
            initial_prompt: None,
            rows: 24,
            cols: 80,
            startup_check_total_ms: 200,
            startup_check_interval_ms: 20,
            extra_env: Vec::new(),
        }) {
            Ok(pending) => pending,
            Err(error) => {
                restore_env(original_shell, original_zdot, original_home);
                restore_path(original_path);
                panic!("spawn pending failed: {error}");
            }
        };
        if let Err(error) = manager.register(9_002, pending, |_| {}) {
            restore_env(original_shell, original_zdot, original_home);
            restore_path(original_path);
            panic!("register failed: {error:?}");
        }

        let mut last_snapshot = String::new();
        let mut found = false;
        for _ in 0..80 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let snapshot = match manager.restore_snapshot(9_002) {
                Ok(snapshot) => snapshot,
                Err(_) => continue,
            };
            let text = snapshot
                .chunks
                .iter()
                .flat_map(|chunk| chunk.iter().copied())
                .collect::<Vec<u8>>();
            last_snapshot = String::from_utf8_lossy(&text).into_owned();
            if last_snapshot.contains("PNPMOK") {
                found = true;
                break;
            }
            if last_snapshot.contains("command not found") {
                break;
            }
        }

        let _ = manager.kill(9_002);
        restore_env(original_shell, original_zdot, original_home);
        restore_path(original_path);

        assert!(
            found,
            "launch command pnpm should run via injected interactive PATH; snapshot:\n{}",
            tail_chars(&last_snapshot, 1200)
        );
    }

    fn restore_path(original_path: Option<std::ffi::OsString>) {
        match original_path {
            Some(value) => std::env::set_var("PATH", value),
            None => std::env::remove_var("PATH"),
        }
    }

    fn restore_env(
        original_shell: Option<std::ffi::OsString>,
        original_zdot: Option<std::ffi::OsString>,
        original_home: Option<std::ffi::OsString>,
    ) {
        match original_shell {
            Some(value) => std::env::set_var("SHELL", value),
            None => std::env::remove_var("SHELL"),
        }
        match original_zdot {
            Some(value) => std::env::set_var("ZDOTDIR", value),
            None => std::env::remove_var("ZDOTDIR"),
        }
        match original_home {
            Some(value) => std::env::set_var("HOME", value),
            None => std::env::remove_var("HOME"),
        }
    }

    fn tail_chars(value: &str, max_chars: usize) -> String {
        let count = value.chars().count();
        if count <= max_chars {
            return value.to_string();
        }
        value.chars().skip(count - max_chars).collect()
    }

    #[test]
    fn trim_log_file_keeps_tail_within_max_bytes() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let path = temp_dir.path().join("terminal.log");
        let mut file = std::fs::File::create(&path).expect("create log");
        write!(file, "aaaa\nbbbb\ncccc\ndddd\n").expect("write log");
        drop(file);

        trim_log_file(&path, 10).expect("trim log");
        let content = std::fs::read_to_string(&path).expect("read trimmed");
        assert!(content.len() <= 10);
        assert!(content.contains("dddd") || content.ends_with("dddd\n") || content.contains("ccc"));
    }

    #[test]
    fn read_terminal_snapshot_of_a_large_log_does_not_load_the_prefix() {
        let temp_dir = tempfile::tempdir().expect("temp dir");
        let path = temp_dir.path().join("huge.log");
        let mut file = std::fs::File::create(&path).expect("create log");
        let prefix = vec![b'x'; 2 * 1024 * 1024];
        file.write_all(&prefix).expect("write prefix");
        let tail = vec![b'Z'; 128];
        file.write_all(&tail).expect("write tail");
        drop(file);

        reset_terminal_snapshot_bytes();
        let snapshot = read_terminal_snapshot(&path, 64).expect("snapshot");
        assert!(
            snapshot.chars().all(|ch| ch == 'Z'),
            "expected only the log tail, got {snapshot:?}"
        );
        assert!(
            snapshot.len() <= 64,
            "snapshot longer than requested: {snapshot:?}"
        );
        let loaded = terminal_snapshot_bytes();
        assert!(
            loaded <= 64 + 8_192 + 4_096,
            "opening the snapshot loaded {loaded} bytes of a multi-megabyte log"
        );
    }

    #[test]
    fn set_theme_with_no_sessions_only_updates_stored_theme() {
        let manager = PtySessionManager::new();
        manager.set_theme(TerminalBackgroundTheme::Light);
        assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);
        manager.set_theme(TerminalBackgroundTheme::Dark);
        assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Dark);
    }

    #[test]
    fn set_theme_pushes_osc_reports_only_to_accepting_live_sessions() {
        let manager = PtySessionManager::new();
        let agent_a = manager.insert_capturing_session_with_theme_push_for_test(11, true);
        let agent_b = manager.insert_capturing_session_with_theme_push_for_test(22, true);
        let project_shell = manager.insert_capturing_session_with_theme_push_for_test(33, false);

        manager.set_theme(TerminalBackgroundTheme::Light);

        let expected = format_theme_osc_color_reports(TerminalBackgroundTheme::Light);
        assert_eq!(
            agent_a.lock().expect("agent a").as_slice(),
            expected.as_slice()
        );
        assert_eq!(
            agent_b.lock().expect("agent b").as_slice(),
            expected.as_slice()
        );
        assert!(
            project_shell.lock().expect("project shell").is_empty(),
            "interactive project terminals must not receive proactive OSC theme reports"
        );
        assert_eq!(manager.theme_for_test(), TerminalBackgroundTheme::Light);

        // 清理：杀掉伪 session 的 sleep 子进程
        let _ = manager.kill(11);
        let _ = manager.kill(22);
        let _ = manager.kill(33);
    }

    /// Grok 输入解析会丢掉 `ESC` 及紧随的 1 字节，把 OSC 报告剩进 composer。
    fn grok_composer_echo(bytes: &[u8]) -> String {
        let mut out = Vec::new();
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == 0x1b {
                index = index.saturating_add(2);
                continue;
            }
            out.push(bytes[index]);
            index += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    #[test]
    fn same_theme_resync_does_not_echo_rgb_reports_into_agent_stdin() {
        let manager = PtySessionManager::new();
        let buf = manager.insert_capturing_session_for_test(7);
        // 窗口重挂载 / 再次 set_app_theme 时主题往往没变（默认已是 dark）。
        manager.set_theme(TerminalBackgroundTheme::Dark);
        manager.set_theme(TerminalBackgroundTheme::Dark);
        let echoed = grok_composer_echo(&buf.lock().expect("buf"));
        assert!(
            !echoed.contains("rgb:"),
            "same-theme resync leaked into composer: {echoed}"
        );

        manager.set_theme(TerminalBackgroundTheme::Light);
        let once = buf.lock().expect("buf").clone();
        let changed = grok_composer_echo(&once);
        assert!(
            changed.contains("rgb:ffff/ffff/ffff"),
            "real theme change should still notify accepting TUIs, got {changed}"
        );
        manager.set_theme(TerminalBackgroundTheme::Light);
        assert_eq!(buf.lock().expect("buf").as_slice(), once.as_slice());
        let _ = manager.kill(7);
    }
}

#[cfg(test)]
#[path = "pty_session_manager_tests.rs"]
mod extra_tests;
