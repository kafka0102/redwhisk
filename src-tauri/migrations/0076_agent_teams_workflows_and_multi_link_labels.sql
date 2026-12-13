-- 0076: 小队、工作流（仅编排进行中）与纯全局多关联标签

CREATE TABLE IF NOT EXISTS agent_teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  enable_leader INTEGER NOT NULL DEFAULT 0 CHECK (enable_leader IN (0, 1)),
  leader_member_id INTEGER,
  max_dispatch_rounds INTEGER NOT NULL DEFAULT 6 CHECK (max_dispatch_rounds >= 1),
  del INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_teams_single_default
ON agent_teams (is_default)
WHERE is_default = 1 AND del = 0;

CREATE TABLE IF NOT EXISTS team_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES agent_teams(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  abbr TEXT NOT NULL,
  avatar_color TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  agent_profile_id INTEGER REFERENCES agent_profiles(id) ON DELETE SET NULL,
  default_model TEXT,
  tool_permission TEXT NOT NULL DEFAULT 'read_write' CHECK (tool_permission IN ('read_only', 'read_write')),
  instructions TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  del INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_team_members_team_id
ON team_members (team_id, sort_order, id)
WHERE del = 0;

CREATE TABLE IF NOT EXISTS team_member_skills (
  member_id INTEGER NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
  skill_id INTEGER NOT NULL REFERENCES saved_agent_skills(id) ON DELETE CASCADE,
  requirement_kind TEXT NOT NULL CHECK (requirement_kind IN ('required', 'available')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (member_id, skill_id)
);

CREATE TABLE IF NOT EXISTS workflow_definitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  default_team_id INTEGER NOT NULL REFERENCES agent_teams(id),
  template_key TEXT,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  nodes_json TEXT NOT NULL DEFAULT '[]',
  del INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_definitions_single_default
ON workflow_definitions (is_default)
WHERE is_default = 1 AND del = 0;

CREATE TABLE IF NOT EXISTS label_workflows (
  label_id INTEGER NOT NULL REFERENCES project_labels(id) ON DELETE CASCADE,
  workflow_id INTEGER NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (label_id, workflow_id)
);

CREATE TABLE IF NOT EXISTS label_skills (
  label_id INTEGER NOT NULL REFERENCES project_labels(id) ON DELETE CASCADE,
  skill_id INTEGER NOT NULL REFERENCES saved_agent_skills(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (label_id, skill_id)
);

ALTER TABLE projects
  ADD COLUMN default_workflow_id INTEGER REFERENCES workflow_definitions(id) ON DELETE SET NULL;

-- 1) 按 lower(name) 将 issues.label_ids 中的旧标签 ID 映射到胜出 ID 并保序去重
UPDATE issues
SET label_ids = (
  SELECT json_group_array(mapped_id ORDER BY first_pos ASC)
  FROM (
    SELECT
      COALESCE(
        (
          SELECT winner.id
          FROM project_labels AS src
          INNER JOIN project_labels AS winner
            ON winner.del = 0
           AND lower(winner.name) = lower(src.name)
          WHERE src.del = 0
            AND src.id = CAST(je.value AS INTEGER)
          ORDER BY CASE winner.scope WHEN 'global' THEN 0 ELSE 1 END ASC, winner.id ASC
          LIMIT 1
        ),
        CAST(je.value AS INTEGER)
      ) AS mapped_id,
      MIN(je.key) AS first_pos
    FROM json_each(issues.label_ids) AS je
    WHERE je.type = 'integer'
    GROUP BY mapped_id
  )
)
WHERE json_valid(label_ids) = 1
  AND json_type(label_ids) = 'array'
  AND json_array_length(label_ids) > 0
  AND EXISTS (
    SELECT 1
    FROM json_each(issues.label_ids) AS je
    WHERE je.type = 'integer'
  );

-- 2) 软删非胜出的重名活跃标签行（global 优先，次小 id 胜出）
UPDATE project_labels
SET del = 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE del = 0
  AND id != (
    SELECT winner.id
    FROM project_labels AS winner
    WHERE winner.del = 0
      AND lower(winner.name) = lower(project_labels.name)
    ORDER BY CASE winner.scope WHEN 'global' THEN 0 ELSE 1 END ASC, winner.id ASC
    LIMIT 1
  );

-- 3) 统一保留活跃标签为纯全局
UPDATE project_labels
SET scope = 'global',
    project_id = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE del = 0
  AND (scope != 'global' OR project_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS idx_project_labels_global_unique_name
ON project_labels (lower(name))
WHERE del = 0;

-- 4) 将保留行的 workflow_skill 回填至 label_skills（大小写不敏感匹配活跃技能）
INSERT OR IGNORE INTO label_skills (label_id, skill_id, sort_order)
SELECT
  l.id,
  (
    SELECT s.id
    FROM saved_agent_skills AS s
    WHERE s.del = 0
      AND lower(s.name) = lower(trim(l.workflow_skill))
    ORDER BY CASE s.scope WHEN 'global' THEN 0 ELSE 1 END ASC, s.id ASC
    LIMIT 1
  ),
  0
FROM project_labels AS l
WHERE l.del = 0
  AND l.workflow_skill IS NOT NULL
  AND trim(l.workflow_skill) != ''
  AND EXISTS (
    SELECT 1
    FROM saved_agent_skills AS s
    WHERE s.del = 0
      AND lower(s.name) = lower(trim(l.workflow_skill))
  );

-- 5) 幂等默认 Seed：仅当无活跃小队时插入默认研发小队与 4 名典型成员
INSERT INTO agent_teams (
  name,
  description,
  is_default,
  enable_leader,
  leader_member_id,
  max_dispatch_rounds,
  del,
  created_at,
  updated_at
)
SELECT
  '默认研发小队',
  '面向个人本地功能与缺陷交付，覆盖需求澄清、开发实现、Code Review 与集成测试。',
  1,
  1,
  NULL,
  6,
  0,
  CAST(strftime('%s', 'now') AS INTEGER),
  CAST(strftime('%s', 'now') AS INTEGER)
WHERE NOT EXISTS (SELECT 1 FROM agent_teams WHERE del = 0);

INSERT INTO team_members (
  team_id,
  name,
  abbr,
  avatar_color,
  summary,
  agent_profile_id,
  default_model,
  tool_permission,
  instructions,
  sort_order,
  del,
  created_at,
  updated_at
)
SELECT
  t.id,
  seed.name,
  seed.abbr,
  seed.avatar_color,
  seed.summary,
  CASE seed.preferred_type
    WHEN 'claude' THEN COALESCE(
      (
        SELECT id
        FROM agent_profiles
        WHERE del = 0 AND enabled = 1 AND agent_type = 'claude'
        ORDER BY CASE scope WHEN 'global' THEN 0 ELSE 1 END ASC, id ASC
        LIMIT 1
      ),
      (
        SELECT id
        FROM agent_profiles
        WHERE del = 0 AND enabled = 1 AND agent_type != 'deepseek'
        ORDER BY CASE scope WHEN 'global' THEN 0 ELSE 1 END ASC, id ASC
        LIMIT 1
      )
    )
    ELSE COALESCE(
      (
        SELECT id
        FROM agent_profiles
        WHERE del = 0 AND enabled = 1 AND agent_type = 'codex'
        ORDER BY CASE scope WHEN 'global' THEN 0 ELSE 1 END ASC, id ASC
        LIMIT 1
      ),
      (
        SELECT id
        FROM agent_profiles
        WHERE del = 0 AND enabled = 1 AND agent_type != 'deepseek'
        ORDER BY CASE scope WHEN 'global' THEN 0 ELSE 1 END ASC, id ASC
        LIMIT 1
      )
    )
  END,
  NULL,
  seed.tool_permission,
  seed.instructions,
  seed.sort_order,
  0,
  CAST(strftime('%s', 'now') AS INTEGER),
  CAST(strftime('%s', 'now') AS INTEGER)
FROM agent_teams AS t
INNER JOIN (
  SELECT '需求澄清' AS name, '澄' AS abbr, '#2563eb' AS avatar_color, '多轮交互对齐需求边界与待决项' AS summary, 'claude' AS preferred_type, 'read_only' AS tool_permission, '逐条收敛模糊假设，明确成功标准与非目标。' AS instructions, 0 AS sort_order
  UNION ALL
  SELECT '开发实现', '开', '#0f766e', '在独立工作区中按测试驱动方式完成编码', 'codex', 'read_write', '先写失败红测，再完成最小实现并自跑验证。', 1
  UNION ALL
  SELECT 'Code Review', '审', '#b45309', '对照编码规范与规格双轴只读审计', 'claude', 'read_only', '核查变更 diff 与规格一致性，发现阻塞问题提交打回意见。', 2
  UNION ALL
  SELECT '集成测试', '测', '#4b5563', '执行门禁脚本与集成验证', 'codex', 'read_write', '运行门禁测试与构建验证，记录实测输出。', 3
) AS seed
WHERE t.del = 0
  AND t.is_default = 1
  AND t.name = '默认研发小队'
  AND NOT EXISTS (
    SELECT 1 FROM team_members AS m WHERE m.team_id = t.id AND m.del = 0
  );

UPDATE agent_teams
SET leader_member_id = (
  SELECT m.id
  FROM team_members AS m
  WHERE m.team_id = agent_teams.id
    AND m.del = 0
    AND m.name = '需求澄清'
  ORDER BY m.sort_order ASC, m.id ASC
  LIMIT 1
)
WHERE del = 0
  AND is_default = 1
  AND name = '默认研发小队'
  AND leader_member_id IS NULL;

-- 6) 幂等默认 Seed：仅当无活跃工作流时插入 3 套内置工作流（nodes 仅使用 4 类原语，maxReworks = 1）
INSERT INTO workflow_definitions (
  name,
  default_team_id,
  template_key,
  is_default,
  nodes_json,
  del,
  created_at,
  updated_at
)
SELECT
  '标准研发交付',
  t.id,
  'fullstack',
  1,
  json_array(
    json_object(
      'id', 'nd-clarify',
      'name', '需求澄清',
      'nodeType', 'interactive',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', NULL,
      'maxReworks', 1,
      'reportMode', 'comment',
      'instruction', '多轮对话对齐范围与边界，确认后自动推进下游开发。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = '需求澄清' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 300,
      'approvalChecklist', ''
    ),
    json_object(
      'id', 'nd-dev',
      'name', '开发实现',
      'nodeType', 'agent',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', 'nd-clarify',
      'maxReworks', 1,
      'reportMode', 'card',
      'instruction', '按测试驱动方式完成实现并自跑单测后交付评审。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = '开发实现' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 600,
      'approvalChecklist', ''
    ),
    json_object(
      'id', 'nd-cr',
      'name', 'Code Review',
      'nodeType', 'agent',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', 'nd-dev',
      'maxReworks', 1,
      'reportMode', 'comment',
      'instruction', '对照规范与需求双轴审计；未通过则打回开发实现。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = 'Code Review' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 300,
      'approvalChecklist', ''
    ),
    json_object(
      'id', 'nd-test',
      'name', '集成测试',
      'nodeType', 'script',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', 'nd-dev',
      'maxReworks', 1,
      'reportMode', 'card',
      'instruction', '执行验证脚本，非零退出码回传开发实现修复。',
      'teamMemberId', NULL,
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', 'pnpm test',
      'timeoutSec', 600,
      'approvalChecklist', ''
    )
  ),
  0,
  CAST(strftime('%s', 'now') AS INTEGER),
  CAST(strftime('%s', 'now') AS INTEGER)
FROM (
  SELECT id FROM agent_teams WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1
) AS t
WHERE NOT EXISTS (SELECT 1 FROM workflow_definitions WHERE del = 0);

INSERT INTO workflow_definitions (
  name,
  default_team_id,
  template_key,
  is_default,
  nodes_json,
  del,
  created_at,
  updated_at
)
SELECT
  'Bug 快速修复',
  t.id,
  'bugfix',
  0,
  json_array(
    json_object(
      'id', 'bf-fix',
      'name', '定位修复',
      'nodeType', 'agent',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', NULL,
      'maxReworks', 1,
      'reportMode', 'card',
      'instruction', '先落复现红测，再做最小化修复。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = '开发实现' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 450,
      'approvalChecklist', ''
    ),
    json_object(
      'id', 'bf-cr',
      'name', '回归评审',
      'nodeType', 'agent',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', 'bf-fix',
      'maxReworks', 1,
      'reportMode', 'comment',
      'instruction', '核查修复边界与潜在回归，不通过打回定位修复。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = 'Code Review' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 300,
      'approvalChecklist', ''
    ),
    json_object(
      'id', 'bf-test',
      'name', '门禁验证',
      'nodeType', 'script',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', 'bf-fix',
      'maxReworks', 1,
      'reportMode', 'card',
      'instruction', '运行回归测试门禁。',
      'teamMemberId', NULL,
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', 'pnpm test',
      'timeoutSec', 300,
      'approvalChecklist', ''
    )
  ),
  0,
  CAST(strftime('%s', 'now') AS INTEGER),
  CAST(strftime('%s', 'now') AS INTEGER)
FROM (
  SELECT id FROM agent_teams WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1
) AS t
WHERE (SELECT COUNT(*) FROM workflow_definitions WHERE del = 0) = 1
  AND EXISTS (SELECT 1 FROM workflow_definitions WHERE del = 0 AND template_key = 'fullstack');

INSERT INTO workflow_definitions (
  name,
  default_team_id,
  template_key,
  is_default,
  nodes_json,
  del,
  created_at,
  updated_at
)
SELECT
  '单步直出',
  t.id,
  'single',
  0,
  json_array(
    json_object(
      'id', 'sg-dev',
      'name', '实现与自测',
      'nodeType', 'agent',
      'enabled', json('true'),
      'optional', json('false'),
      'rejectToNodeId', NULL,
      'maxReworks', 1,
      'reportMode', 'card',
      'instruction', '直接完成改动并验证。',
      'teamMemberId', (SELECT id FROM team_members WHERE team_id = t.id AND del = 0 AND name = '开发实现' LIMIT 1),
      'modelOverride', NULL,
      'requireConfirmAfter', json('false'),
      'command', '',
      'timeoutSec', 600,
      'approvalChecklist', ''
    )
  ),
  0,
  CAST(strftime('%s', 'now') AS INTEGER),
  CAST(strftime('%s', 'now') AS INTEGER)
FROM (
  SELECT id FROM agent_teams WHERE del = 0 ORDER BY is_default DESC, id ASC LIMIT 1
) AS t
WHERE (SELECT COUNT(*) FROM workflow_definitions WHERE del = 0) = 2
  AND EXISTS (SELECT 1 FROM workflow_definitions WHERE del = 0 AND template_key = 'bugfix');
