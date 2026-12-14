-- 0077: workflow_runs, workflow_run_nodes, workflow_run_events

CREATE TABLE IF NOT EXISTS workflow_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  workflow_definition_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL,
  team_id INTEGER REFERENCES agent_teams(id) ON DELETE SET NULL,
  workflow_name_snapshot TEXT NOT NULL,
  team_name_snapshot TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','waiting_approval','failed','completed','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  active_node_id TEXT,
  anchor_session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
  source_session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
  workspace_mode TEXT NOT NULL CHECK (workspace_mode IN ('current_branch','worktree')),
  workspace_path TEXT,
  target_branch TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_issue_status
ON workflow_runs (issue_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_project_status
ON workflow_runs (project_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS workflow_run_nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  node_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  node_type TEXT NOT NULL CHECK (node_type IN ('interactive','agent','script','approval')),
  status TEXT NOT NULL CHECK (status IN ('pending','running','waiting_approval','succeeded','skipped','stale','failed')),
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

CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_run_order
ON workflow_run_nodes (run_id, node_order ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_session
ON workflow_run_nodes (session_id);

CREATE TABLE IF NOT EXISTS workflow_run_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  issue_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  node_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('run_started','run_finished','node_started','node_succeeded','node_failed','node_skipped','gate_waiting','gate_decided','rework')),
  attempt INTEGER NOT NULL DEFAULT 0,
  rework_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_run_seq
ON workflow_run_events (run_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_issue_seq
ON workflow_run_events (issue_id, seq ASC);
