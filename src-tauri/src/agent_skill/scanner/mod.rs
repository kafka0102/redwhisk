use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::types::agent_profile::AgentType;
use crate::types::agent_skill::{AgentSkillRecord, AgentSkillScope};

pub mod frontmatter;
mod ignore;

use frontmatter::{parse_skill_frontmatter, ParsedSkillFrontmatter};
use ignore::{DirDecision, GitignoreStack, MAX_PROJECT_SCAN_DEPTH};

#[derive(Debug, Default)]
pub struct SkillScanResult {
    pub skills: Vec<AgentSkillRecord>,
    pub errors: Vec<String>,
}

pub fn scan_global_skills(home_dir: Option<&Path>) -> Vec<AgentSkillRecord> {
    scan_global_skill_result(home_dir).skills
}

pub fn scan_global_skill_result(home_dir: Option<&Path>) -> SkillScanResult {
    let home_dir = home_dir
        .map(Path::to_path_buf)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from));

    let mut result = SkillScanResult::default();
    if let Some(home_dir) = home_dir {
        for (root, agent_types) in global_skill_roots(&home_dir) {
            result.append(scan_skill_root_result(
                &root,
                agent_types,
                AgentSkillScope::Global,
                None,
            ));
        }
    }

    result.append(scan_skill_root_result(
        Path::new("/etc/codex/skills"),
        CODEX_ONLY_OWNERS,
        AgentSkillScope::Global,
        None,
    ));
    sort_skills(&mut result.skills);
    result
}

pub fn scan_project_skills(project_id: i64, project_path: &Path) -> Vec<AgentSkillRecord> {
    let mut skills = Vec::new();

    for (root, agent_types) in find_project_skill_roots_with_types(project_path) {
        skills.extend(scan_skill_root(
            &root,
            agent_types,
            AgentSkillScope::Project,
            Some(project_id),
        ));
    }

    sort_skills(&mut skills);
    skills
}

pub fn scan_workspace_skills(project_id: i64, workspace_path: &Path) -> Vec<AgentSkillRecord> {
    scan_project_skills(project_id, workspace_path)
}

pub fn scan_skill_root(
    root: &Path,
    agent_types: &[AgentType],
    scope: AgentSkillScope,
    project_id: Option<i64>,
) -> Vec<AgentSkillRecord> {
    scan_skill_root_result(root, agent_types, scope, project_id).skills
}

fn scan_skill_root_result(
    root: &Path,
    agent_types: &[AgentType],
    scope: AgentSkillScope,
    project_id: Option<i64>,
) -> SkillScanResult {
    if !root.is_dir() {
        return SkillScanResult::default();
    }

    let source_root = match root.canonicalize() {
        Ok(path) => path.to_string_lossy().to_string(),
        Err(error) => {
            return SkillScanResult {
                skills: Vec::new(),
                errors: vec![format!(
                    "无法解析 skill root {}: {}",
                    root.to_string_lossy(),
                    error
                )],
            };
        }
    };

    let mut skills = Vec::new();
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) => {
            return SkillScanResult {
                skills,
                errors: vec![format!("无法读取 skill root {}: {}", source_root, error)],
            };
        }
    };

    for entry in entries.flatten() {
        // 跟随符号链接：用户常把 .agents/skills 下的 skill 以软链放进 .claude/skills 等
        // root，应按所在 root 的 agent_type 识别，而不是跳过。broken symlink 等无法解析
        // 的条目由 metadata 返回 Err 直接跳过。
        let metadata = match fs::metadata(entry.path()) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if !metadata.is_dir() {
            continue;
        }

        let skill_dir = entry.path();
        let skill_file = skill_dir.join("SKILL.md");
        if !skill_file.is_file() {
            continue;
        }

        let path = match skill_file.canonicalize() {
            Ok(path) => path.to_string_lossy().to_string(),
            Err(_) => continue,
        };
        let fallback_name = skill_dir
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_string();
        if fallback_name.is_empty() {
            continue;
        }

        let parsed = match fs::read_to_string(&skill_file) {
            Ok(contents) => parse_skill_frontmatter(&contents, &fallback_name),
            Err(_) => ParsedSkillFrontmatter {
                name: fallback_name,
                description: None,
                user_invocable: true,
                disable_model_invocation: false,
            },
        };

        for agent_type in agent_types {
            skills.push(AgentSkillRecord {
                name: parsed.name.clone(),
                path: path.clone(),
                agent_type: agent_type.clone(),
                scope: scope.clone(),
                project_id,
                source_root: source_root.clone(),
                description: parsed.description.clone(),
                user_invocable: parsed.user_invocable,
                disable_model_invocation: parsed.disable_model_invocation,
                overrides_global: false,
            });
        }
    }

    sort_skills(&mut skills);
    SkillScanResult {
        skills,
        errors: Vec::new(),
    }
}

impl SkillScanResult {
    fn append(&mut self, mut result: SkillScanResult) {
        self.skills.append(&mut result.skills);
        self.errors.append(&mut result.errors);
    }
}

pub fn find_project_skill_roots(project_path: &Path, suffix: &str) -> Vec<PathBuf> {
    let suffix = Path::new(suffix);
    let mut roots: Vec<PathBuf> = find_project_skill_roots_with_types(project_path)
        .into_iter()
        .map(|(root, _)| root)
        .filter(|root| root.ends_with(suffix))
        .collect();
    roots.sort();
    roots
}

fn find_project_skill_roots_with_types(
    project_path: &Path,
) -> Vec<(PathBuf, &'static [AgentType])> {
    let Ok(project_root) = project_path.canonicalize() else {
        return Vec::new();
    };
    if !project_root.is_dir() {
        return Vec::new();
    }

    if let Some(agent_types) = project_skill_root_agent_types(&project_root) {
        return vec![(project_root, agent_types)];
    }

    let mut walk = ProjectRootWalk {
        project_root: &project_root,
        gitignore: GitignoreStack::default(),
        seen_roots: HashSet::new(),
        roots: Vec::new(),
    };
    walk.collect(&project_root, "", 0, false);
    walk.roots.sort_by(|(left, _), (right, _)| left.cmp(right));
    walk.roots
}

struct ProjectRootWalk<'a> {
    project_root: &'a Path,
    gitignore: GitignoreStack,
    seen_roots: HashSet<PathBuf>,
    roots: Vec<(PathBuf, &'static [AgentType])>,
}

impl ProjectRootWalk<'_> {
    fn collect(&mut self, current: &Path, current_rel: &str, depth: usize, parent_ignored: bool) {
        let pushed_gitignore = self.gitignore.push_if_present(current, current_rel);
        if let Ok(entries) = fs::read_dir(current) {
            let next_depth = depth + 1;
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                let is_symlink = file_type.is_symlink();
                if !file_type.is_dir() && !is_symlink {
                    continue;
                }

                let path = entry.path();
                if let Some(agent_types) = project_skill_root_agent_types(&path) {
                    if !parent_ignored {
                        self.record_skill_root(&path, is_symlink, agent_types);
                    } else {
                        let file_name = entry.file_name();
                        let name = file_name.to_string_lossy();
                        let child_rel = join_rel(current_rel, &name);
                        if !self.gitignore.is_skill_root_ignored(&child_rel) {
                            self.record_skill_root(&path, is_symlink, agent_types);
                        }
                    }
                    continue;
                }

                // 非 skill root 软链目录不跟随、不递归；真实目录达最大深度也不再下钻。
                if is_symlink || next_depth >= MAX_PROJECT_SCAN_DEPTH {
                    continue;
                }

                let file_name = entry.file_name();
                let name = file_name.to_string_lossy();
                let child_rel = join_rel(current_rel, &name);
                if let DirDecision::Enter(ignored_ancestor) =
                    self.gitignore.decide_dir(&name, &child_rel, parent_ignored)
                {
                    self.collect(&path, &child_rel, next_depth, ignored_ancestor);
                }
            }
        }

        if pushed_gitignore {
            self.gitignore.pop();
        }
    }

    fn record_skill_root(
        &mut self,
        path: &Path,
        is_symlink: bool,
        agent_types: &'static [AgentType],
    ) {
        let resolved = if is_symlink {
            // 软链 skill root 需核验目标目录可读与项目边界（落入项目内时保留当前 Agent 归属）。
            if !path.is_dir() {
                return;
            }
            let Ok(canonical) = path.canonicalize() else {
                return;
            };
            if !canonical.starts_with(self.project_root) {
                return;
            }
            canonical
        } else {
            // 非软链真实目录沿已 canonicalize 的 project_root 拼出，直接复用路径避免冗余 stat/canonicalize。
            path.to_path_buf()
        };
        if self.seen_roots.insert(path.to_path_buf()) {
            self.roots.push((resolved, agent_types));
        }
    }
}

fn join_rel(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

const AGENTS_SHARED_OWNERS: &[AgentType] = &[
    AgentType::Codex,
    AgentType::OpenCode,
    AgentType::Grok,
    AgentType::Antigravity,
];
const CLAUDE_SHARED_OWNERS: &[AgentType] =
    &[AgentType::Claude, AgentType::OpenCode, AgentType::Grok];
const CODEX_ONLY_OWNERS: &[AgentType] = &[AgentType::Codex];
const OPENCODE_ONLY_OWNERS: &[AgentType] = &[AgentType::OpenCode];
const GROK_ONLY_OWNERS: &[AgentType] = &[AgentType::Grok];
const ANTIGRAVITY_ONLY_OWNERS: &[AgentType] = &[AgentType::Antigravity];

fn global_skill_roots(home_dir: &Path) -> Vec<(PathBuf, &'static [AgentType])> {
    vec![
        (home_dir.join(".agents/skills"), AGENTS_SHARED_OWNERS),
        (home_dir.join(".codex/skills"), CODEX_ONLY_OWNERS),
        (
            home_dir.join(".codex/superpowers/skills"),
            CODEX_ONLY_OWNERS,
        ),
        (home_dir.join(".claude/skills"), CLAUDE_SHARED_OWNERS),
        (
            home_dir.join(".config/opencode/skills"),
            OPENCODE_ONLY_OWNERS,
        ),
        (home_dir.join(".grok/skills"), GROK_ONLY_OWNERS),
        (
            home_dir.join(".gemini/antigravity/skills"),
            ANTIGRAVITY_ONLY_OWNERS,
        ),
        (
            home_dir.join(".gemini/antigravity-cli/skills"),
            ANTIGRAVITY_ONLY_OWNERS,
        ),
        (
            home_dir.join(".gemini/config/skills"),
            ANTIGRAVITY_ONLY_OWNERS,
        ),
    ]
}

fn project_skill_root_agent_types(path: &Path) -> Option<&'static [AgentType]> {
    if path.ends_with(".agents/skills") {
        Some(AGENTS_SHARED_OWNERS)
    } else if path.ends_with(".claude/skills") {
        Some(CLAUDE_SHARED_OWNERS)
    } else if path.ends_with(".codex/skills") {
        Some(CODEX_ONLY_OWNERS)
    } else if path.ends_with(".opencode/skills") {
        Some(OPENCODE_ONLY_OWNERS)
    } else if path.ends_with(".grok/skills") {
        Some(GROK_ONLY_OWNERS)
    } else if path.ends_with(".gemini/skills") || path.ends_with(".agent/skills") {
        Some(ANTIGRAVITY_ONLY_OWNERS)
    } else {
        None
    }
}

/// Returns the user-global skill root directories natively scanned for `agent_type`.
pub(crate) fn native_global_skill_roots_for_agent(
    home_dir: &Path,
    agent_type: &AgentType,
) -> Vec<PathBuf> {
    global_skill_roots(home_dir)
        .into_iter()
        .filter_map(|(root, owners)| owners.contains(agent_type).then_some(root))
        .collect()
}

/// Returns whether `dir` matches a project-local skill root directory scanned for `agent_type`.
pub(crate) fn is_project_skill_root_for_agent(dir: &Path, agent_type: &AgentType) -> bool {
    project_skill_root_agent_types(dir).is_some_and(|owners| owners.contains(agent_type))
}

fn sort_skills(skills: &mut [AgentSkillRecord]) {
    skills.sort_by(|left, right| {
        left.source_root
            .cmp(&right.source_root)
            .then(left.path.cmp(&right.path))
    });
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_metadata;
#[cfg(test)]
mod tests_pruning;
