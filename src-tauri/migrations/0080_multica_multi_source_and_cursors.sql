-- Multica multi-source fields, credentials reference, auth status, and incremental sync cursors.

ALTER TABLE project_issue_sources
  ADD COLUMN base_url TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN workspace_id TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN workspace_name TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN remote_project_id TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN remote_project_name TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN credential_ref TEXT NOT NULL DEFAULT '';

ALTER TABLE project_issue_sources
  ADD COLUMN auth_status TEXT NOT NULL DEFAULT 'unconfigured'
  CHECK (auth_status IN ('unconfigured', 'ready', 'invalid', 'expired', 'unreachable'));

ALTER TABLE project_issue_sources
  ADD COLUMN account_login TEXT;

ALTER TABLE project_issue_sources
  ADD COLUMN sync_cursor TEXT;

ALTER TABLE project_issue_sources
  ADD COLUMN last_synced_at INTEGER;

ALTER TABLE project_issue_sources
  ADD COLUMN last_sync_error TEXT;
