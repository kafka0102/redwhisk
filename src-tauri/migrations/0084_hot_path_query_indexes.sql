CREATE INDEX IF NOT EXISTS idx_issues_board_status_order
ON issues(project_id, status, status_changed_at DESC, created_at DESC, id DESC)
WHERE del = 0;

CREATE INDEX IF NOT EXISTS idx_issues_board_project_order
ON issues(project_id, status_changed_at DESC, created_at DESC, id DESC)
WHERE del = 0;

CREATE INDEX IF NOT EXISTS idx_change_request_issue_links_issue_id
ON change_request_issue_links(issue_id, created_at ASC, change_request_id ASC);

CREATE INDEX IF NOT EXISTS idx_change_requests_project_updated
ON change_requests(project_id, remote_updated_at DESC, number DESC);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_workspace_active
ON agent_sessions(project_id, workspace_path, started_at DESC, id DESC)
WHERE del = 0 AND workspace_path IS NOT NULL;
