CREATE TABLE workflow_run_node_telemetry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    session_id INTEGER,
    team_member_id INTEGER,
    agent_type TEXT,
    processing_ms INTEGER NOT NULL DEFAULT 0,
    token_input INTEGER NOT NULL DEFAULT 0,
    token_output INTEGER NOT NULL DEFAULT 0,
    token_cache INTEGER NOT NULL DEFAULT 0,
    tool_calls_total INTEGER NOT NULL DEFAULT 0,
    tool_calls_failed INTEGER NOT NULL DEFAULT 0,
    rework_triggered INTEGER NOT NULL DEFAULT 0,
    rework_reason TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed', 'waiting_approval', 'rework', 'skipped')),
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    UNIQUE(run_id, node_id, attempt)
);

CREATE INDEX idx_workflow_run_node_telemetry_run
    ON workflow_run_node_telemetry(run_id, node_id, attempt);
CREATE INDEX idx_workflow_run_node_telemetry_session
    ON workflow_run_node_telemetry(session_id)
    WHERE session_id IS NOT NULL;

CREATE TABLE workflow_run_evals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL UNIQUE REFERENCES workflow_runs(id) ON DELETE CASCADE,
    workflow_definition_id INTEGER NOT NULL,
    project_id INTEGER NOT NULL,
    total_score INTEGER NOT NULL CHECK (total_score >= 0 AND total_score <= 100),
    passed_threshold INTEGER NOT NULL CHECK (passed_threshold IN (0, 1)),
    dimensions_json TEXT NOT NULL,
    recommendations_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_workflow_run_evals_project
    ON workflow_run_evals(project_id, workflow_definition_id, created_at DESC);

CREATE TABLE retro_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    workflow_definition_id INTEGER,
    run_id INTEGER,
    scope TEXT NOT NULL CHECK (scope IN ('single_run', 'workflow_aggregate')),
    analyzed_session_count INTEGER NOT NULL DEFAULT 0,
    skipped_clean_session_count INTEGER NOT NULL DEFAULT 0,
    dimensions_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    deep_dive_session_id INTEGER,
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_retro_reports_project
    ON retro_reports(project_id, created_at DESC);
