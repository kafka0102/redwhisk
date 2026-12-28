CREATE TABLE IF NOT EXISTS skill_usage_stats (
    scene TEXT NOT NULL CHECK (scene IN ('issue_launch', 'session_composer')),
    skill_key TEXT NOT NULL,
    skill_name TEXT NOT NULL,
    usage_count INTEGER NOT NULL CHECK (usage_count >= 1),
    last_used_at INTEGER NOT NULL,
    PRIMARY KEY (scene, skill_key)
);

CREATE INDEX IF NOT EXISTS idx_skill_usage_stats_scene_recent
    ON skill_usage_stats (scene, last_used_at DESC, skill_key ASC);

CREATE INDEX IF NOT EXISTS idx_skill_usage_stats_scene_rank
    ON skill_usage_stats (scene, usage_count DESC, last_used_at DESC, skill_key ASC);
