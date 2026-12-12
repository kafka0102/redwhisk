DROP INDEX IF EXISTS uidx_agent_sessions_issue_id;

ALTER TABLE agent_sessions
  ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'single_execution'
  CHECK (session_kind IN ('single_execution', 'standalone', 'workflow_node', 'subagent'));

ALTER TABLE agent_sessions
  ADD COLUMN parent_session_id INTEGER NULL REFERENCES agent_sessions(id) ON DELETE SET NULL;

ALTER TABLE agent_sessions
  ADD COLUMN workflow_run_node_id TEXT NULL;

UPDATE agent_sessions
SET session_kind = 'standalone'
WHERE issue_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_issue_active
ON agent_sessions (issue_id, started_at DESC, id DESC)
WHERE issue_id IS NOT NULL AND del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_parent_session_id
ON agent_sessions (parent_session_id)
WHERE parent_session_id IS NOT NULL AND del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_workflow_run_node
ON agent_sessions (issue_id, workflow_run_node_id)
WHERE workflow_run_node_id IS NOT NULL AND del = 0;

CREATE TABLE IF NOT EXISTS managed_worktrees (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  issue_id INTEGER REFERENCES issues(id) ON DELETE SET NULL,
  workspace_path TEXT NOT NULL UNIQUE,
  workspace_branch TEXT,
  target_branch TEXT,
  worktree_owner TEXT NOT NULL DEFAULT 'redwhisk' CHECK (worktree_owner IN ('redwhisk', 'external')),
  ref_count INTEGER NOT NULL DEFAULT 0 CHECK (ref_count >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'cleaned')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  cleaned_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_managed_worktrees_project_issue
ON managed_worktrees (project_id, issue_id, status);

CREATE TABLE IF NOT EXISTS worktree_session_refs (
  worktree_id INTEGER NOT NULL REFERENCES managed_worktrees(id) ON DELETE CASCADE,
  session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (worktree_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_worktree_session_refs_session_id
ON worktree_session_refs (session_id);

INSERT INTO managed_worktrees (
  project_id,
  issue_id,
  workspace_path,
  workspace_branch,
  target_branch,
  worktree_owner,
  ref_count,
  status,
  created_at,
  updated_at
)
SELECT
  s.project_id,
  s.issue_id,
  s.workspace_path,
  s.workspace_branch,
  s.target_branch,
  s.worktree_owner,
  0,
  'released',
  s.started_at,
  s.last_active_at
FROM agent_sessions AS s
WHERE s.id = (
  SELECT latest.id
  FROM agent_sessions AS latest
  WHERE latest.del = 0
    AND latest.workspace_mode = 'worktree'
    AND latest.workspace_path IS NOT NULL
    AND TRIM(latest.workspace_path) != ''
    AND latest.workspace_path = s.workspace_path
  ORDER BY latest.id DESC
  LIMIT 1
);

INSERT OR IGNORE INTO worktree_session_refs (worktree_id, session_id, created_at)
SELECT
  mw.id,
  s.id,
  s.started_at
FROM agent_sessions AS s
INNER JOIN managed_worktrees AS mw
  ON mw.workspace_path = s.workspace_path
WHERE s.del = 0
  AND s.workspace_mode = 'worktree'
  AND s.status IN ('running', 'stopped', 'crashed')
  AND s.workspace_path IS NOT NULL
  AND TRIM(s.workspace_path) != '';

UPDATE managed_worktrees
SET ref_count = (
      SELECT COUNT(*)
      FROM worktree_session_refs
      WHERE worktree_session_refs.worktree_id = managed_worktrees.id
    ),
    status = CASE
      WHEN (
        SELECT COUNT(*)
        FROM worktree_session_refs
        WHERE worktree_session_refs.worktree_id = managed_worktrees.id
      ) > 0 THEN 'active'
      ELSE 'released'
    END;
