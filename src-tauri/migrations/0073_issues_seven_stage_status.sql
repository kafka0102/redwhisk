-- 扩 issues.status CHECK，允许 planning / blocked / cancelled 共 7 个阶段。
-- CHECK 不能 ALTER，沿用 sqlite_schema 改写。

UPDATE sqlite_schema
SET sql = replace(
  sql,
  'status TEXT NOT NULL CHECK (status IN (''backlog'', ''running'', ''review'', ''completed''))',
  'status TEXT NOT NULL CHECK (status IN (''planning'', ''backlog'', ''running'', ''review'', ''blocked'', ''completed'', ''cancelled''))'
)
WHERE type = 'table'
  AND name = 'issues'
  AND sql LIKE '%status TEXT NOT NULL CHECK (status IN (''backlog'', ''running'', ''review'', ''completed''))%';

PRAGMA schema_version = 730000;
