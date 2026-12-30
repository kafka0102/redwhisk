-- Change default issue sync scope from assigned_to_me to all_open.
-- Backfill only local projects that have never synced remotely, then rewrite sqlite_schema defaults.

UPDATE projects
SET issue_sync_scope = 'all_open'
WHERE issue_source_mode = 'local'
  AND issue_sync_scope = 'assigned_to_me'
  AND last_issue_synced_at IS NULL;

UPDATE project_issue_sources
SET sync_scope = 'all_open'
WHERE tracker_kind IN ('github', 'gitlab')
  AND sync_scope = 'assigned_to_me'
  AND project_id IN (
    SELECT id
    FROM projects
    WHERE issue_source_mode = 'local'
      AND issue_sync_scope = 'all_open'
      AND last_issue_synced_at IS NULL
  );

UPDATE sqlite_schema
SET sql = replace(
  sql,
  'issue_sync_scope TEXT NOT NULL DEFAULT ''assigned_to_me''',
  'issue_sync_scope TEXT NOT NULL DEFAULT ''all_open'''
)
WHERE type = 'table'
  AND name = 'projects'
  AND sql LIKE '%issue_sync_scope TEXT NOT NULL DEFAULT ''assigned_to_me''%';

UPDATE sqlite_schema
SET sql = replace(
  sql,
  'sync_scope TEXT NOT NULL DEFAULT ''assigned_to_me''',
  'sync_scope TEXT NOT NULL DEFAULT ''all_open'''
)
WHERE type = 'table'
  AND name = 'project_issue_sources'
  AND sql LIKE '%sync_scope TEXT NOT NULL DEFAULT ''assigned_to_me''%';

PRAGMA schema_version = 900000;
