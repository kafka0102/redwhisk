use serde::{Deserialize, Serialize};

use crate::types::agent_session_stream::{
    AgentPermissionRequest, AgentTimelineItem, SubagentRosterStatus,
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineViewScope {
    #[default]
    All,
    Main,
    Subagent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineSubagentSummary {
    pub subagent_id: String,
    pub status: SubagentRosterStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_activity_order: Option<u64>,
}

/// 打开回放里的一条时间轴项，带上所属 Turn 和最新一次快照的回读位置。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineHistoryItem {
    pub item: AgentTimelineItem,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_offset: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAgentTimelineInput {
    pub project_id: i64,
    pub session_id: i64,
    /// 已覆盖到的会话日志字节。不传则回放整个打开窗口。
    #[serde(default)]
    pub since_log_offset: Option<u64>,
    /// 向上分页的独占字节上界。传入时读取该偏移之前的窗口。
    #[serde(default)]
    pub before_log_offset: Option<u64>,
    /// 向下分页的独占字节下界。传入时读取起始偏移严格大于该值的后续窗口。
    #[serde(default)]
    pub after_log_offset: Option<u64>,
    /// 视图过滤范围：all（默认）、main 或 subagent。
    #[serde(default)]
    pub view_scope: Option<TimelineViewScope>,
    /// 当 view_scope 为 subagent 时必填的子智能体标识。
    #[serde(default)]
    pub subagent_id: Option<String>,
    /// 可选单页最大估算字节覆盖（仅用于收紧默认 2 MiB 预算）。
    #[serde(default)]
    pub max_bytes: Option<u64>,
    /// 可选单页最大条目数覆盖（仅用于收紧默认 80 条预算）。
    #[serde(default)]
    pub max_items: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadAgentTimelineResult {
    pub items: Vec<TimelineHistoryItem>,
    pub effort: Option<String>,
    pub model: Option<String>,
    /// 打开窗口内最后一条快照的起始字节。没有条目时缺省。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_end_offset: Option<u64>,
    /// 本次返回窗口的起始字节。仅当该偏移之前仍有可渲染时间轴条目时返回。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_start_offset: Option<u64>,
    /// 本次窗口之前是否仍有可渲染的历史时间轴条目。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_earlier: bool,
    /// 本次窗口之后是否仍有可渲染的较新时间轴条目。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub has_later: bool,
    /// 游标落在行中间或超出文件，调用方应整份替换而不是按游标拼接。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reset_required: bool,
    /// 会话日志逻辑字节大小（明文文件大小、分块 gzip 解压大小或旧单流 gzip 估计大小）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_size_bytes: Option<u64>,
    /// 本次读取是否因归档或运行态超阈值策略省略了部分 reasoning 条目。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reasoning_omitted: bool,
    /// 打开窗口内仍待用户审批的请求（已被解决的不会出现）。没有时缺省。
    ///
    /// 会话重建、切回已缓存会话时用它恢复审批卡片：这类事件只走实时流，重放
    /// 时间轴不会带回，离开期间挂起的审批会因此从界面上消失。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_permissions: Vec<AgentPermissionRequest>,
    /// Main 视图沿途汇聚的子智能体轻量摘要。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subagent_summaries: Vec<TimelineSubagentSummary>,
}

/// 按会话日志行的起始字节回读这一行。
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadTimelineItemAtOffsetInput {
    pub project_id: i64,
    pub session_id: i64,
    pub log_offset: u64,
}
