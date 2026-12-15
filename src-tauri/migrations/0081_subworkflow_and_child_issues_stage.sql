-- 0081: sub_workflow & child_issues node primitives, parent_issue_id/stage, parent_run_id/nesting_depth

ALTER TABLE issues
  ADD COLUMN parent_issue_id INTEGER REFERENCES issues(id) ON DELETE SET NULL;

ALTER TABLE issues
  ADD COLUMN stage INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_issues_parent_stage
ON issues (parent_issue_id, stage)
WHERE del = 0;

ALTER TABLE workflow_runs
  ADD COLUMN parent_run_id INTEGER REFERENCES workflow_runs(id) ON DELETE CASCADE;

ALTER TABLE workflow_runs
  ADD COLUMN parent_node_id TEXT;

ALTER TABLE workflow_runs
  ADD COLUMN nesting_depth INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_parent
ON workflow_runs (parent_run_id, parent_node_id);

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS workflow_run_nodes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  node_type TEXT NOT NULL CHECK (node_type IN ('interactive','agent','script','approval','sub_workflow','child_issues')),
  status TEXT NOT NULL CHECK (status IN ('pending','running','waiting_approval','waiting_children','succeeded','skipped','stale','failed')),
  attempt INTEGER NOT NULL DEFAULT 0,
  rework_count INTEGER NOT NULL DEFAULT 0,
  max_reworks INTEGER NOT NULL DEFAULT 1 CHECK (max_reworks >= 0),
  reject_to_node_id TEXT,
  require_confirm_after INTEGER NOT NULL DEFAULT 0 CHECK (require_confirm_after IN (0,1)),
  report_mode TEXT NOT NULL DEFAULT 'card' CHECK (report_mode IN ('card','comment','none')),
  team_member_id INTEGER,
  member_name_snapshot TEXT,
  agent_type_snapshot TEXT,
  session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
  gate_decision TEXT CHECK (gate_decision IS NULL OR gate_decision IN ('pass','rework','fail','human','approve','rerun','reject','complete')),
  gate_reason TEXT,
  summary TEXT,
  gate_result_json TEXT,
  skip_reason TEXT,
  waiting_reason TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(run_id, node_id)
);

INSERT INTO workflow_run_nodes_new (
  id, run_id, node_id, node_order, name, node_type, status, attempt, rework_count, max_reworks,
  reject_to_node_id, require_confirm_after, report_mode, team_member_id, member_name_snapshot,
  agent_type_snapshot, session_id, gate_decision, gate_reason, summary, gate_result_json,
  skip_reason, waiting_reason, started_at, finished_at, updated_at
)
SELECT
  id, run_id, node_id, node_order, name, node_type, status, attempt, rework_count, max_reworks,
  reject_to_node_id, require_confirm_after, report_mode, team_member_id, member_name_snapshot,
  agent_type_snapshot, session_id, gate_decision, gate_reason, summary, gate_result_json,
  skip_reason, waiting_reason, started_at, finished_at, updated_at
FROM workflow_run_nodes;

DROP TABLE workflow_run_nodes;
ALTER TABLE workflow_run_nodes_new RENAME TO workflow_run_nodes;

CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_run_order
ON workflow_run_nodes (run_id, node_order ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_session
ON workflow_run_nodes (session_id);

CREATE TABLE IF NOT EXISTS workflow_run_events_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  issue_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  node_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'run_started','run_finished','node_started','node_succeeded','node_failed','node_skipped',
    'gate_waiting','gate_decided','rework','user_steer',
    'subworkflow_started','subworkflow_finished',
    'child_issue_created','child_stage_advanced','child_barrier_released',
    'directive_dispatched','directive_completed',
    'plan_revision_proposed','plan_revision_applied','plan_revision_rejected',
    'circuit_breaker_tripped'
  )),
  attempt INTEGER NOT NULL DEFAULT 0,
  rework_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

INSERT INTO workflow_run_events_new (
  seq, run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at
)
SELECT
  seq, run_id, issue_id, project_id, node_id, event_type, attempt, rework_count, payload_json, created_at
FROM workflow_run_events;

DROP TABLE workflow_run_events;
ALTER TABLE workflow_run_events_new RENAME TO workflow_run_events;

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_run_seq
ON workflow_run_events (run_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_issue_seq
ON workflow_run_events (issue_id, seq ASC);

PRAGMA foreign_keys = ON;
