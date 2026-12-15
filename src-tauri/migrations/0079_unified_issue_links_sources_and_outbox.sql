-- Unified issue links, project issue sources, outbox, and comment extensions.

CREATE TABLE issue_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tracker_kind TEXT NOT NULL CHECK (tracker_kind IN ('github', 'gitlab', 'multica')),
  tracker_instance TEXT NOT NULL,
  scope TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_number INTEGER,
  external_key TEXT NOT NULL,
  external_url TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('origin', 'published', 'mirror')),
  remote_lifecycle TEXT NOT NULL DEFAULT 'unstarted'
    CHECK (remote_lifecycle IN ('unstarted', 'started', 'done', 'closed')),
  remote_status_raw TEXT NOT NULL DEFAULT 'open',
  remote_revision TEXT,
  remote_author_login TEXT,
  remote_assignees_json TEXT NOT NULL DEFAULT '[]',
  remote_labels_json TEXT NOT NULL DEFAULT '[]',
  text_sync TEXT NOT NULL DEFAULT 'pull'
    CHECK (text_sync IN ('pull', 'manual_push', 'none')),
  progress_mode TEXT NOT NULL DEFAULT 'card_plus_milestones'
    CHECK (progress_mode IN ('card', 'card_plus_milestones', 'append', 'off')),
  capabilities_snapshot TEXT NOT NULL DEFAULT '{}',
  sync_status TEXT NOT NULL DEFAULT 'synced'
    CHECK (sync_status IN (
      'synced',
      'creating',
      'stale',
      'error',
      'unavailable',
      'read_only',
      'kept_local',
      'unlinked'
    )),
  client_token TEXT,
  remote_closed_while_running INTEGER NOT NULL DEFAULT 0
    CHECK (remote_closed_while_running IN (0, 1)),
  remote_reopened INTEGER NOT NULL DEFAULT 0
    CHECK (remote_reopened IN (0, 1)),
  last_error TEXT,
  remote_updated_at INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (issue_id, tracker_kind, tracker_instance, scope)
);

CREATE UNIQUE INDEX idx_issue_links_unique_external_id
  ON issue_links(project_id, tracker_kind, tracker_instance, external_id)
  WHERE external_id != '';

CREATE UNIQUE INDEX idx_issue_links_unique_client_token
  ON issue_links(project_id, client_token)
  WHERE client_token IS NOT NULL;

CREATE INDEX idx_issue_links_issue_id
  ON issue_links(issue_id, role, id);

CREATE INDEX idx_issue_links_project_id
  ON issue_links(project_id, tracker_kind, remote_updated_at DESC);

INSERT INTO issue_links (
  issue_id,
  project_id,
  tracker_kind,
  tracker_instance,
  scope,
  external_id,
  external_number,
  external_key,
  external_url,
  role,
  remote_lifecycle,
  remote_status_raw,
  remote_revision,
  remote_author_login,
  remote_assignees_json,
  remote_labels_json,
  text_sync,
  progress_mode,
  capabilities_snapshot,
  sync_status,
  client_token,
  remote_closed_while_running,
  remote_reopened,
  last_error,
  remote_updated_at,
  synced_at,
  created_at,
  updated_at
)
SELECT
  issue_id,
  project_id,
  provider,
  LOWER(host),
  repo,
  external_id,
  external_number,
  CASE
    WHEN provider = 'github' THEN 'GH #' || external_number
    ELSE 'GL #' || external_number
  END,
  external_url,
  'origin',
  CASE
    WHEN remote_state = 'closed' THEN 'closed'
    ELSE 'unstarted'
  END,
  remote_state,
  CAST(remote_updated_at AS TEXT),
  remote_author_login,
  remote_assignees_json,
  remote_labels_json,
  'pull',
  'card_plus_milestones',
  '{}',
  sync_status,
  NULL,
  remote_closed_while_running,
  remote_reopened,
  NULL,
  remote_updated_at,
  synced_at,
  synced_at,
  synced_at
FROM issue_external_refs;

ALTER TABLE projects
  ADD COLUMN issue_progress_mode TEXT NOT NULL DEFAULT 'card_plus_milestones'
  CHECK (issue_progress_mode IN ('card', 'card_plus_milestones', 'append', 'off'));

CREATE TABLE project_issue_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tracker_kind TEXT NOT NULL CHECK (tracker_kind IN ('github', 'gitlab', 'multica')),
  tracker_instance TEXT NOT NULL,
  scope TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sync_scope TEXT NOT NULL DEFAULT 'assigned_to_me'
    CHECK (sync_scope IN ('assigned_to_me', 'all_open', 'label', 'all', 'project', 'status')),
  sync_filter_json TEXT NOT NULL DEFAULT '{}',
  sync_interval_seconds INTEGER NOT NULL DEFAULT 90 CHECK (sync_interval_seconds >= 60),
  create_default INTEGER NOT NULL DEFAULT 0 CHECK (create_default IN (0, 1)),
  writeback_close_on_complete INTEGER NOT NULL DEFAULT 1
    CHECK (writeback_close_on_complete IN (0, 1)),
  writeback_close_on_pr_merge INTEGER NOT NULL DEFAULT 1
    CHECK (writeback_close_on_pr_merge IN (0, 1)),
  writeback_comment INTEGER NOT NULL DEFAULT 1 CHECK (writeback_comment IN (0, 1)),
  default_progress_mode TEXT NOT NULL DEFAULT 'card_plus_milestones'
    CHECK (default_progress_mode IN ('card', 'card_plus_milestones', 'append', 'off')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, tracker_kind, tracker_instance, scope)
);

INSERT INTO project_issue_sources (
  project_id,
  tracker_kind,
  tracker_instance,
  scope,
  enabled,
  sync_scope,
  sync_filter_json,
  sync_interval_seconds,
  create_default,
  writeback_close_on_complete,
  writeback_close_on_pr_merge,
  writeback_comment,
  default_progress_mode,
  created_at,
  updated_at
)
SELECT
  p.id,
  pfc.provider,
  LOWER(
    CASE
      WHEN pfc.host_url IS NULL OR TRIM(pfc.host_url) = '' THEN
        CASE WHEN pfc.provider = 'github' THEN 'github.com' ELSE 'gitlab.com' END
      WHEN INSTR(
        CASE
          WHEN INSTR(TRIM(pfc.host_url), '://') > 0 THEN
            SUBSTR(TRIM(pfc.host_url), INSTR(TRIM(pfc.host_url), '://') + 3)
          ELSE TRIM(pfc.host_url)
        END,
        '/'
      ) > 0 THEN
        SUBSTR(
          CASE
            WHEN INSTR(TRIM(pfc.host_url), '://') > 0 THEN
              SUBSTR(TRIM(pfc.host_url), INSTR(TRIM(pfc.host_url), '://') + 3)
            ELSE TRIM(pfc.host_url)
          END,
          1,
          INSTR(
            CASE
              WHEN INSTR(TRIM(pfc.host_url), '://') > 0 THEN
                SUBSTR(TRIM(pfc.host_url), INSTR(TRIM(pfc.host_url), '://') + 3)
              ELSE TRIM(pfc.host_url)
            END,
            '/'
          ) - 1
        )
      WHEN INSTR(TRIM(pfc.host_url), '://') > 0 THEN
        SUBSTR(TRIM(pfc.host_url), INSTR(TRIM(pfc.host_url), '://') + 3)
      ELSE TRIM(pfc.host_url)
    END
  ),
  pfc.repo_path,
  CASE
    WHEN p.issue_source_mode = 'local' THEN 0
    ELSE p.issue_sync_enabled
  END,
  p.issue_sync_scope,
  CASE
    WHEN p.issue_sync_label IS NOT NULL THEN json_object('label', p.issue_sync_label)
    ELSE '{}'
  END,
  p.issue_sync_interval_seconds,
  CASE
    WHEN p.issue_create_source = 'remote' THEN 1
    ELSE 0
  END,
  p.issue_writeback_close_on_complete,
  p.issue_writeback_close_on_pr_merge,
  p.issue_writeback_comment,
  p.issue_progress_mode,
  p.created_at,
  MAX(p.created_at, pfc.checked_at)
FROM projects AS p
INNER JOIN project_forge_connections AS pfc ON pfc.project_id = p.id
WHERE pfc.provider IS NOT NULL AND pfc.repo_path IS NOT NULL AND TRIM(pfc.repo_path) != '';

ALTER TABLE issue_comments
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'user'
  CHECK (kind IN ('user', 'agent', 'progress', 'delivery'));

ALTER TABLE issue_comments
  ADD COLUMN run_id INTEGER REFERENCES workflow_runs(id) ON DELETE SET NULL;

ALTER TABLE issue_comments
  ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

UPDATE issue_comments
  SET kind = 'delivery', updated_at = created_at
  WHERE linked_session_id IS NOT NULL;

UPDATE issue_comments
  SET updated_at = created_at
  WHERE updated_at = 0;

CREATE INDEX idx_issue_comments_issue_run
  ON issue_comments(issue_id, run_id, kind);

CREATE TABLE issue_comment_remote_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id INTEGER NOT NULL REFERENCES issue_comments(id) ON DELETE CASCADE,
  link_id INTEGER NOT NULL REFERENCES issue_links(id) ON DELETE CASCADE,
  remote_comment_id TEXT NOT NULL,
  last_synced_hash TEXT NOT NULL,
  remote_rev TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (comment_id, link_id)
);

CREATE TABLE issue_sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  link_id INTEGER NOT NULL REFERENCES issue_links(id) ON DELETE CASCADE,
  op TEXT NOT NULL CHECK (
    op IN (
      'post_comment',
      'edit_comment',
      'set_state',
      'create_issue',
      'update_fields',
      'set_parent'
    )
  ),
  payload_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  coalesce_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'dead', 'paused_read_only')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (link_id, idempotency_key)
);

CREATE INDEX idx_outbox_link_status_next
  ON issue_sync_outbox(link_id, status, next_attempt_at ASC, id ASC);

CREATE INDEX idx_outbox_issue_status
  ON issue_sync_outbox(issue_id, status);

CREATE INDEX idx_outbox_coalesce
  ON issue_sync_outbox(link_id, coalesce_key, status);
