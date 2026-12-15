-- 0082: directive rounds tracking and versioned plan revisions

ALTER TABLE workflow_runs
  ADD COLUMN directive_rounds_used INTEGER NOT NULL DEFAULT 0;

ALTER TABLE workflow_runs
  ADD COLUMN last_directive_pair TEXT;

ALTER TABLE workflow_runs
  ADD COLUMN consecutive_pair_rounds INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS workflow_plan_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
  base_revision INTEGER NOT NULL,
  applied_revision INTEGER,
  proposed_by_member_id INTEGER,
  proposed_by_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  operations_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','applied','rejected')),
  decision_reason TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_workflow_plan_revisions_run_status
ON workflow_plan_revisions (run_id, status, id DESC);
