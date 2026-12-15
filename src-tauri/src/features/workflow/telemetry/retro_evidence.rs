use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use crate::features::workflow::engine::sanitize::redact_secret_text;
use crate::types::workflow_eval::{
    RetroDimensionBucket, RetroDimensionKey, RetroEvidenceItem, TelemetryOutcome,
    WorkflowRunNodeTelemetryRecord,
};

const MAX_LOG_LINES_PER_FILE: usize = 80;
const MAX_EXCERPT_CHARS: usize = 500;
const MAX_EXCERPTS_PER_ITEM: usize = 5;

pub(crate) fn read_bounded_sanitized_log_lines(path: &Path) -> Vec<String> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    let mut anomaly_lines: Vec<(usize, String)> = Vec::new();
    let mut tail_lines: VecDeque<(usize, String)> = VecDeque::with_capacity(MAX_LOG_LINES_PER_FILE);

    for (idx, line_res) in reader.lines().enumerate() {
        let Ok(raw) = line_res else {
            continue;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let clipped: String = trimmed.chars().take(MAX_EXCERPT_CHARS).collect();
        if is_anomaly_line(&clipped) {
            if anomaly_lines.len() >= MAX_LOG_LINES_PER_FILE / 2 {
                anomaly_lines.remove(0);
            }
            anomaly_lines.push((idx, clipped.clone()));
        }
        if tail_lines.len() == MAX_LOG_LINES_PER_FILE {
            tail_lines.pop_front();
        }
        tail_lines.push_back((idx, clipped));
    }

    let mut combined: BTreeMap<usize, String> = BTreeMap::new();
    for (idx, line) in anomaly_lines {
        combined.insert(idx, line);
    }
    for (idx, line) in tail_lines.into_iter().rev() {
        if combined.len() >= MAX_LOG_LINES_PER_FILE {
            break;
        }
        combined.entry(idx).or_insert(line);
    }
    combined
        .into_values()
        .map(|line| redact_secret_text(&line))
        .collect()
}

fn is_anomaly_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    [
        "error",
        "failed",
        "fatal",
        "panic",
        "timeout",
        "timed out",
        "denied",
        "rework",
        "reject",
        "circuit",
        "agents.md",
        "claude.md",
        "convention",
        "exit code",
        "no such file",
        "cannot find",
        "not found",
        "exception",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

#[derive(Default)]
struct EvidenceEntry {
    title: String,
    summary: String,
    session_ids: BTreeSet<i64>,
    run_ids: BTreeSet<i64>,
    excerpts: Vec<String>,
}

#[derive(Default)]
pub(crate) struct EvidenceAggregator {
    buckets: HashMap<(RetroDimensionKey, String, String), EvidenceEntry>,
}

impl EvidenceAggregator {
    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        dim: RetroDimensionKey,
        pattern_key: String,
        target_hint: String,
        title: String,
        summary: String,
        session_id: Option<i64>,
        run_id: i64,
        excerpt: Option<String>,
    ) {
        let entry = self
            .buckets
            .entry((dim, pattern_key, target_hint))
            .or_insert_with(|| EvidenceEntry {
                title,
                summary,
                ..Default::default()
            });
        if let Some(sid) = session_id {
            entry.session_ids.insert(sid);
        }
        entry.run_ids.insert(run_id);
        if let Some(ex) = excerpt {
            let clean = redact_secret_text(&ex);
            if !clean.is_empty()
                && !entry.excerpts.contains(&clean)
                && entry.excerpts.len() < MAX_EXCERPTS_PER_ITEM
            {
                entry.excerpts.push(clean);
            }
        }
    }

    pub(crate) fn ingest_telemetry_row(&mut self, row: &WorkflowRunNodeTelemetryRecord) {
        let target = format!("node:{}", row.node_id);
        if row.tool_calls_failed >= 3 {
            self.push(
                RetroDimensionKey::ToolEconomy,
                "telemetry:high_tool_failure_count".to_string(),
                target.clone(),
                "Repeated tool call failures".to_string(),
                format!(
                    "Node '{}' recorded {} failed tool calls out of {}.",
                    row.node_id, row.tool_calls_failed, row.tool_calls_total
                ),
                row.session_id,
                row.run_id,
                None,
            );
        }
        if row.processing_ms >= 300_000 {
            self.push(
                RetroDimensionKey::Navigation,
                "telemetry:high_processing_duration".to_string(),
                target.clone(),
                "High session duration / navigation overhead".to_string(),
                format!(
                    "Node '{}' took {} ms in attempt {}.",
                    row.node_id, row.processing_ms, row.attempt
                ),
                row.session_id,
                row.run_id,
                None,
            );
        }
        if row.rework_triggered > 0 || row.outcome == TelemetryOutcome::WaitingApproval {
            let reason = row.rework_reason.as_deref().map(redact_secret_text);
            self.push(
                RetroDimensionKey::GateConfig,
                "telemetry:gate_rework_or_wait".to_string(),
                target.clone(),
                "Gate rework or approval stall".to_string(),
                format!(
                    "Node '{}' triggered rework or stalled at gate.",
                    row.node_id
                ),
                row.session_id,
                row.run_id,
                reason,
            );
        }
        if row.outcome == TelemetryOutcome::Failed {
            self.push(
                RetroDimensionKey::ErrorRecovery,
                "telemetry:attempt_failed".to_string(),
                target,
                "Node attempt failed".to_string(),
                format!(
                    "Node '{}' attempt {} ended with outcome failed.",
                    row.node_id, row.attempt
                ),
                row.session_id,
                row.run_id,
                row.rework_reason.clone(),
            );
        }
    }

    pub(crate) fn ingest_log_line(&mut self, session_id: i64, run_ids: &[i64], line: &str) {
        let Some((dim, pattern_key, target_hint, title)) = classify_log_line(line) else {
            return;
        };
        let run_id = run_ids.first().copied().unwrap_or(0);
        self.push(
            dim,
            pattern_key,
            target_hint,
            title.clone(),
            title,
            Some(session_id),
            run_id,
            Some(line.to_string()),
        );
    }

    pub(crate) fn into_buckets(self) -> Vec<RetroDimensionBucket> {
        let mut grouped: HashMap<RetroDimensionKey, Vec<RetroEvidenceItem>> = HashMap::new();
        for ((dim, pattern_key, target_hint), entry) in self.buckets {
            let hit_session_count = entry.session_ids.len() as i64;
            grouped.entry(dim).or_default().push(RetroEvidenceItem {
                pattern_key,
                target_hint,
                title: entry.title,
                summary: entry.summary,
                hit_session_count,
                sample_excerpts: entry.excerpts,
                session_ids: entry.session_ids.into_iter().collect(),
                run_ids: entry.run_ids.into_iter().collect(),
            });
        }
        RetroDimensionKey::ALL
            .into_iter()
            .map(|dim| {
                let mut items = grouped.remove(&dim).unwrap_or_default();
                items.sort_by(|a, b| {
                    b.hit_session_count
                        .cmp(&a.hit_session_count)
                        .then_with(|| b.sample_excerpts.len().cmp(&a.sample_excerpts.len()))
                        .then_with(|| a.pattern_key.cmp(&b.pattern_key))
                });
                let evidence_count = items.len() as i64;
                RetroDimensionBucket {
                    dimension: dim,
                    evidence_count,
                    items,
                }
            })
            .collect()
    }
}

fn classify_log_line(line: &str) -> Option<(RetroDimensionKey, String, String, String)> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("agents.md") || lower.contains("claude.md") || lower.contains("agents_md") {
        return Some((
            RetroDimensionKey::AgentsMd,
            "log:agents_md_gap".to_string(),
            "AGENTS.md".to_string(),
            "Project AGENTS.md guidance gap".to_string(),
        ));
    }
    if lower.contains("vitest")
        || lower.contains("cargo test")
        || lower.contains("clippy")
        || lower.contains("typecheck")
        || lower.contains("lint")
        || lower.contains("test failed")
        || lower.contains("build failed")
    {
        let runner = if lower.contains("vitest") {
            "vitest"
        } else if lower.contains("cargo") {
            "cargo"
        } else {
            "checks"
        };
        return Some((
            RetroDimensionKey::AutomationChecks,
            format!("log:automation_checks:{runner}_failure"),
            runner.to_string(),
            format!("Automation check failure ({runner})"),
        ));
    }
    if lower.contains("convention")
        || lower.contains("naming")
        || lower.contains("camelcase")
        || lower.contains("snake_case")
        || lower.contains("i18n")
        || lower.contains("locale")
    {
        return Some((
            RetroDimensionKey::Conventions,
            "log:conventions:rule_conflict".to_string(),
            "conventions".to_string(),
            "Project convention or naming conflict".to_string(),
        ));
    }
    if lower.contains("no such file")
        || lower.contains("cannot find")
        || lower.contains("not found")
        || lower.contains("unknown path")
    {
        return Some((
            RetroDimensionKey::Navigation,
            "log:navigation:missing_path".to_string(),
            "workspace_paths".to_string(),
            "File or symbol lookup failure".to_string(),
        ));
    }
    if lower.contains("gate") || lower.contains("reject") || lower.contains("rework") {
        return Some((
            RetroDimensionKey::GateConfig,
            "log:gate_config:rework_or_reject".to_string(),
            "workflow_gate".to_string(),
            "Workflow gate rejection or rework".to_string(),
        ));
    }
    if lower.contains("permission denied")
        || lower.contains("exit code")
        || lower.contains("command failed")
        || lower.contains("tool")
    {
        return Some((
            RetroDimensionKey::ToolEconomy,
            "log:tool_economy:command_failure".to_string(),
            "tool_calls".to_string(),
            "Tool or shell command execution failure".to_string(),
        ));
    }
    if lower.contains("circuit")
        || lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("panic")
        || lower.contains("crashed")
        || lower.contains("exited")
    {
        return Some((
            RetroDimensionKey::ErrorRecovery,
            "log:error_recovery:crash_or_breaker".to_string(),
            "runtime_recovery".to_string(),
            "Timeout, crash, or circuit breaker interruption".to_string(),
        ));
    }
    None
}
