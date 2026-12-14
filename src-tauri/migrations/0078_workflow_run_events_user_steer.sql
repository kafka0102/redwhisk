PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS workflow_run_events_new (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  issue_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  node_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('run_started','run_finished','node_started','node_succeeded','node_failed','node_skipped','gate_waiting','gate_decided','rework','user_steer')),
  attempt INTEGER NOT NULL DEFAULT 0,
  rework_count INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

INSERT INTO workflow_run_events_new (
  seq,
  run_id,
  issue_id,
  project_id,
  node_id,
  event_type,
  attempt,
  rework_count,
  payload_json,
  created_at
)
SELECT
  seq,
  run_id,
  issue_id,
  project_id,
  node_id,
  event_type,
  attempt,
  rework_count,
  payload_json,
  created_at
FROM workflow_run_events;

DROP TABLE workflow_run_events;
ALTER TABLE workflow_run_events_new RENAME TO workflow_run_events;

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_run_seq
ON workflow_run_events (run_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_workflow_run_events_issue_seq
ON workflow_run_events (issue_id, seq ASC);

PRAGMA foreign_keys = ON;
