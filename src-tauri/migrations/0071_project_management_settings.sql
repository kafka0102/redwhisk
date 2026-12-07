ALTER TABLE projects
  ADD COLUMN hidden_in_all INTEGER NOT NULL DEFAULT 0 CHECK (hidden_in_all IN (0, 1));

ALTER TABLE projects
  ADD COLUMN pinned_at INTEGER;

ALTER TABLE projects
  ADD COLUMN last_issue_activity_at INTEGER;

UPDATE projects
SET last_issue_activity_at = COALESCE(
  (
    SELECT MAX(activity_at)
    FROM (
      SELECT issues.updated_at AS activity_at
      FROM issues
      WHERE issues.project_id = projects.id
      UNION ALL
      SELECT issue_actions.created_at AS activity_at
      FROM issue_actions
      INNER JOIN issues ON issues.id = issue_actions.issue_id
      WHERE issues.project_id = projects.id
    )
  ),
  last_opened_at,
  created_at
);
