ALTER TABLE saved_agent_skills
  ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'local' CHECK (source_kind IN ('managed', 'local'));

ALTER TABLE saved_agent_skills
  ADD COLUMN source_origin TEXT NOT NULL DEFAULT 'local_scan';

ALTER TABLE saved_agent_skills
  ADD COLUMN source_url TEXT;

ALTER TABLE saved_agent_skills
  ADD COLUMN managed_path TEXT;

ALTER TABLE saved_agent_skills
  ADD COLUMN content_sha256 TEXT;

ALTER TABLE saved_agent_skills
  ADD COLUMN summary TEXT NOT NULL DEFAULT '';

-- 存量活跃 project 技能与现存活跃 global 或更小 id 的活跃 project 按 lower(name) 重名时软删重复项目行
UPDATE saved_agent_skills
SET del = 1
WHERE scope = 'project'
  AND del = 0
  AND (
    EXISTS (
      SELECT 1
      FROM saved_agent_skills AS existing_global
      WHERE existing_global.del = 0
        AND existing_global.scope = 'global'
        AND lower(existing_global.name) = lower(saved_agent_skills.name)
    )
    OR EXISTS (
      SELECT 1
      FROM saved_agent_skills AS older_project
      WHERE older_project.del = 0
        AND older_project.scope = 'project'
        AND lower(older_project.name) = lower(saved_agent_skills.name)
        AND older_project.id < saved_agent_skills.id
    )
  );

UPDATE saved_agent_skills
SET scope = 'global',
    project_id = NULL
WHERE scope = 'project'
  AND del = 0;

UPDATE agent_profiles
SET scope = 'global',
    project_id = NULL
WHERE scope = 'project'
  AND del = 0;

CREATE TABLE IF NOT EXISTS skill_delivery_receipts (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  skill_id INTEGER,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('managed', 'local')),
  skill_name TEXT NOT NULL,
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('pointer_cli', 'codex_home', 'worktree_native_fallback')),
  materialized_path TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_delivery_receipts_session_id
ON skill_delivery_receipts (session_id, id);
