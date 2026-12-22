-- 新增 prompting_remote_close_retry 完成流程阶段，并纠偏存量远端已关闭 Issue。
-- SQLite 不能原地修改 CHECK 约束，重建 issue_completion_flows 并保留全部 14 列与已有行。
PRAGMA foreign_keys = OFF;

CREATE TABLE issue_completion_flows_v3 (
  id INTEGER PRIMARY KEY,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES agent_sessions(id) ON DELETE SET NULL,
  phase TEXT NOT NULL CHECK (phase IN (
    'detecting_workspace',
    'prompting_dirty_decision',
    'auto_committing',
    'confirming_continue_after_commit',
    'prompting_closeout_action',
    'reconciling_worktree',
    'confirming_worktree_cleanup',
    'prompting_remote_close_retry',
    'completed',
    'cancelled',
    'blocked'
  )),
  ignore_dirty INTEGER NOT NULL DEFAULT 0 CHECK (ignore_dirty IN (0, 1)),
  dirty_decision TEXT CHECK (
    dirty_decision IS NULL
    OR dirty_decision IN ('auto_commit', 'skip', 'cancel')
  ),
  continue_after_commit INTEGER CHECK (
    continue_after_commit IS NULL OR continue_after_commit IN (0, 1)
  ),
  worktree_cleanup_decision INTEGER CHECK (
    worktree_cleanup_decision IS NULL OR worktree_cleanup_decision IN (0, 1)
  ),
  base_branch TEXT,
  workspace_branch TEXT,
  workspace_path TEXT,
  actual_path TEXT,
  failure_reason TEXT,
  updated_at INTEGER NOT NULL
);

INSERT INTO issue_completion_flows_v3 (
  id, issue_id, session_id, phase, ignore_dirty, dirty_decision,
  continue_after_commit, worktree_cleanup_decision, base_branch,
  workspace_branch, workspace_path, actual_path, failure_reason, updated_at
)
SELECT
  id, issue_id, session_id, phase, ignore_dirty, dirty_decision,
  continue_after_commit, worktree_cleanup_decision, base_branch,
  workspace_branch, workspace_path, actual_path, failure_reason, updated_at
FROM issue_completion_flows;

DROP TABLE issue_completion_flows;
ALTER TABLE issue_completion_flows_v3 RENAME TO issue_completion_flows;

CREATE UNIQUE INDEX IF NOT EXISTS idx_issue_completion_flows_issue_id
ON issue_completion_flows(issue_id);

PRAGMA foreign_keys = ON;

-- 存量纠偏 1：先写入 remote actor 的状态变更审计（保留旧 status 到 payload.from）。
INSERT INTO issue_actions (issue_id, action_type, actor_kind, payload_json, created_at)
SELECT
  i.id,
  'issue_status_changed',
  'remote',
  json_object('from', i.status, 'to', 'completed'),
  MAX(i.status_changed_at + 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000)
FROM issues AS i
WHERE i.del = 0
  AND i.status IN ('planning', 'backlog', 'review', 'blocked')
  AND (
    EXISTS (
      SELECT 1 FROM issue_external_refs AS r
      WHERE r.issue_id = i.id
        AND r.remote_state = 'closed'
        AND r.sync_status NOT IN ('kept_local', 'unlinked')
    )
    OR EXISTS (
      SELECT 1 FROM issue_links AS l
      WHERE l.issue_id = i.id
        AND l.remote_lifecycle IN ('closed', 'done')
        AND l.sync_status NOT IN ('kept_local', 'unlinked')
    )
  );

-- 存量纠偏 2：将上述非运行态、非终态 Issue 推进为 completed，并保持时间戳单调递增。
UPDATE issues
SET
  status = 'completed',
  status_changed_at = MAX(
    status_changed_at + 1,
    COALESCE(
      (
        SELECT a.created_at
        FROM issue_actions AS a
        WHERE a.issue_id = issues.id
          AND a.action_type = 'issue_status_changed'
          AND a.actor_kind = 'remote'
        ORDER BY a.id DESC
        LIMIT 1
      ),
      0
    )
  ),
  updated_at = MAX(
    updated_at,
    status_changed_at + 1,
    COALESCE(
      (
        SELECT a.created_at
        FROM issue_actions AS a
        WHERE a.issue_id = issues.id
          AND a.action_type = 'issue_status_changed'
          AND a.actor_kind = 'remote'
        ORDER BY a.id DESC
        LIMIT 1
      ),
      0
    )
  )
WHERE del = 0
  AND status IN ('planning', 'backlog', 'review', 'blocked')
  AND (
    EXISTS (
      SELECT 1 FROM issue_external_refs AS r
      WHERE r.issue_id = issues.id
        AND r.remote_state = 'closed'
        AND r.sync_status NOT IN ('kept_local', 'unlinked')
    )
    OR EXISTS (
      SELECT 1 FROM issue_links AS l
      WHERE l.issue_id = issues.id
        AND l.remote_lifecycle IN ('closed', 'done')
        AND l.sync_status NOT IN ('kept_local', 'unlinked')
    )
  );

-- 存量纠偏 3：running 状态仅标记对应活跃远端关联的 remote_closed_while_running = 1。
UPDATE issue_external_refs
SET remote_closed_while_running = 1
WHERE remote_state = 'closed'
  AND sync_status NOT IN ('kept_local', 'unlinked')
  AND EXISTS (
    SELECT 1 FROM issues AS i
    WHERE i.id = issue_external_refs.issue_id
      AND i.del = 0
      AND i.status = 'running'
  );

UPDATE issue_links
SET remote_closed_while_running = 1
WHERE remote_lifecycle IN ('closed', 'done')
  AND sync_status NOT IN ('kept_local', 'unlinked')
  AND EXISTS (
    SELECT 1 FROM issues AS i
    WHERE i.id = issue_links.issue_id
      AND i.del = 0
      AND i.status = 'running'
  );
