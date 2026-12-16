use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use super::materialization_tests::{
    run_git, seed_skill_dir, setup_git_worktree, GitWorktreeFixture,
};
use super::native_discovery::is_natively_discoverable_in_worktree;
use super::{
    materialize_session_skills, session_control_dir, MaterializeSessionSkillsRequest,
    MaterializedSessionSkills, SkillMaterializationSource,
};
use crate::local_data_path::user_home_from_data_dir;
use crate::types::agent_profile::AgentType::{
    self, Antigravity, Claude, Codex, DeepSeek, Grok, OpenCode,
};
use crate::types::agent_session::WorkspaceMode;
use crate::types::errors::CommandError;
use crate::types::managed_skill::SkillDeliveryMode::{
    CodexHome, PointerCli, WorktreeNativeFallback,
};
use crate::types::saved_agent_skill::SkillSourceKind::{Local, Managed};

static HOME_ENV_LOCK: Mutex<()> = Mutex::new(());
struct HomeEnvGuard {
    _lock: MutexGuard<'static, ()>,
    prev: Option<OsString>,
}

impl HomeEnvGuard {
    fn set(value: Option<&Path>) -> Self {
        let _lock = HOME_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var_os("HOME");
        match value {
            Some(path) => std::env::set_var("HOME", path),
            None => std::env::remove_var("HOME"),
        }
        Self { _lock, prev }
    }
}

impl Drop for HomeEnvGuard {
    fn drop(&mut self) {
        match &self.prev {
            Some(p) => std::env::set_var("HOME", p),
            None => std::env::remove_var("HOME"),
        }
    }
}

struct Ctx {
    fx: GitWorktreeFixture,
    home: PathBuf,
    data: PathBuf,
}

impl Ctx {
    fn new() -> Self {
        let fx = setup_git_worktree();
        let home = fx._root.path().join("fake-home");
        let data = home.join(".redwhisk");
        fs::create_dir_all(&data).expect("create fake data_dir");
        Self { fx, home, data }
    }

    fn local_at(&self, base: &Path, name: &str) -> SkillMaterializationSource {
        src(None, name, Local, seed_skill_dir(base, name, "Body"))
    }

    fn try_run(
        &self,
        sid: i64,
        agent: AgentType,
        wt: &Path,
        skills: Vec<SkillMaterializationSource>,
        base_codex: Option<PathBuf>,
    ) -> Result<MaterializedSessionSkills, CommandError> {
        let req = MaterializeSessionSkillsRequest {
            data_dir: self.data.clone(),
            session_id: sid,
            agent_type: agent,
            workspace_mode: WorkspaceMode::Worktree,
            worktree_path: Some(wt.to_path_buf()),
            skills,
            base_codex_home: base_codex,
        };
        materialize_session_skills(&req)
    }

    fn run1(
        &self,
        sid: i64,
        agent: AgentType,
        s: SkillMaterializationSource,
    ) -> MaterializedSessionSkills {
        self.try_run(sid, agent, &self.fx.worktree_dir, vec![s], None)
            .expect("materialize")
    }

    fn skip(&self, sid: i64, agent: AgentType, wt: &Path, s: SkillMaterializationSource) {
        let res = self
            .try_run(sid, agent, wt, vec![s], None)
            .expect("materialize");
        assert!(res.extra_args.is_empty() && res.extra_env.is_empty() && res.receipts.is_empty());
        assert!(!session_control_dir(&self.data, sid).exists());
    }

    fn mat(&self, sid: i64, agent: AgentType, s: SkillMaterializationSource, exp: &str) {
        assert_eq!(self.run1(sid, agent, s).receipts.len(), 1);
        assert!(self.fx.worktree_dir.join(exp).is_file());
    }
}

fn src(
    skill_id: Option<i64>,
    name: &str,
    source_kind: crate::types::saved_agent_skill::SkillSourceKind,
    source_dir: PathBuf,
) -> SkillMaterializationSource {
    SkillMaterializationSource {
        skill_id,
        skill_name: name.into(),
        source_kind,
        source_dir,
    }
}

#[test]
fn skips_native_global_local_skills_for_fallback_agents_without_control_dir_or_manifest() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let shared = seed_skill_dir(&ctx.home.join(".agents/skills"), "shared", "Body");
    let gem = seed_skill_dir(&ctx.home.join(".gemini/config/skills"), "gem", "Body");
    let manifest_dir = ctx.data.join("runtime/worktree-materializations");
    for (sid, agent, name, dir, rel) in [
        (101, Antigravity, "shared", &shared, ".agent/skills"),
        (102, OpenCode, "shared", &shared, ".opencode/skills"),
        (103, Grok, "shared", &shared, ".grok/skills"),
        (104, Antigravity, "gem", &gem, ".agent/skills"),
    ] {
        ctx.skip(
            sid,
            agent,
            &ctx.fx.worktree_dir,
            src(None, name, Local, dir.clone()),
        );
        assert!(!ctx.fx.worktree_dir.join(rel).exists() && !manifest_dir.exists());
    }
}

#[test]
fn mixed_native_local_and_managed_skills_only_materializes_managed() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let native_s = ctx.local_at(&ctx.home.join(".agents/skills"), "native-local");
    let m_dir = seed_skill_dir(
        &ctx.fx._root.path().join("managed"),
        "managed-skill",
        "Body",
    );
    let skills = vec![native_s, src(Some(7), "managed-skill", Managed, m_dir)];
    let res = ctx
        .try_run(201, Antigravity, &ctx.fx.worktree_dir, skills, None)
        .expect("mat");
    assert_eq!(res.receipts.len(), 1);
    assert_eq!(res.receipts[0].skill_name, "managed-skill");
    assert_eq!(res.receipts[0].source_kind, Managed);
    assert_eq!(res.receipts[0].delivery_mode, WorktreeNativeFallback);
    assert!(ctx
        .fx
        .worktree_dir
        .join(".agent/skills/managed-skill/SKILL.md")
        .is_file());
    assert!(!ctx
        .fx
        .worktree_dir
        .join(".agent/skills/native-local")
        .exists());

    let excl_path = session_control_dir(&ctx.data, 201).join("git-excludes");
    let excl = fs::read_to_string(excl_path).expect("read git-excludes");
    assert!(excl.contains(".agent/skills/managed-skill") && !excl.contains("native-local"));

    let m_dir_path = ctx.data.join("runtime/worktree-materializations");
    let jsons: Vec<PathBuf> = fs::read_dir(m_dir_path)
        .expect("read manifests")
        .filter_map(|e| e.ok().map(|v| v.path()))
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
        .collect();
    assert_eq!(jsons.len(), 1);
    let body = fs::read_to_string(&jsons[0]).expect("read manifest");
    assert!(body.contains(".agent/skills/managed-skill") && !body.contains("native-local"));
}

#[test]
fn managed_skill_in_native_like_path_is_not_skipped() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let dir = seed_skill_dir(&ctx.home.join(".agents/skills"), "managed-native", "Body");
    let s = src(Some(9), "managed-native", Managed, dir);
    ctx.mat(301, OpenCode, s, ".opencode/skills/managed-native/SKILL.md");
}

#[test]
fn mismatched_agent_native_paths_are_not_skipped() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let claude = ctx.local_at(&ctx.home.join(".claude/skills"), "claude-only");
    ctx.mat(
        401,
        Antigravity,
        claude,
        ".agent/skills/claude-only/SKILL.md",
    );

    let shared = ctx.local_at(&ctx.home.join(".agents/skills"), "not-deepseek");
    let ds = ctx.run1(402, DeepSeek, shared);
    assert_eq!(ds.receipts.len(), 1);
    let mat = ds.receipts[0]
        .materialized_path
        .as_deref()
        .expect("materialized path");
    assert!(ctx.fx.worktree_dir.join(mat).join("SKILL.md").is_file());
}

#[test]
fn current_worktree_native_dirs_skip_while_nested_and_other_worktree_do_not() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let wt = &ctx.fx.worktree_dir;
    let wt_dotdot = wt.join(".agent/..");
    ctx.skip(
        501,
        Antigravity,
        &wt_dotdot,
        ctx.local_at(&wt.join(".agent/skills"), "wt-ag"),
    );
    ctx.skip(
        502,
        Antigravity,
        wt,
        ctx.local_at(&wt.join(".gemini/skills"), "wt-gem"),
    );
    ctx.skip(
        503,
        DeepSeek,
        wt,
        ctx.local_at(&wt.join(".agents/skills"), "wt-ds"),
    );

    let nested = ctx.local_at(&ctx.home.join(".agents/skills/nested"), "deep");
    ctx.mat(504, Antigravity, nested, ".agent/skills/deep/SKILL.md");

    let other_wt = ctx.fx._root.path().join("wt-2");
    let other_arg = other_wt.to_string_lossy().to_string();
    run_git(
        &ctx.fx.repo_dir,
        &["worktree", "add", "-b", "wt-b2", &other_arg],
        &[],
    );
    let other_s = ctx.local_at(&other_wt.join(".agent/skills"), "other-wt");
    ctx.mat(505, Antigravity, other_s, ".agent/skills/other-wt/SKILL.md");
}

#[test]
fn native_local_skill_missing_skill_md_is_not_skipped_and_fails_validation() {
    let ctx = Ctx::new();
    let _guard = HomeEnvGuard::set(Some(&ctx.home));
    let broken = ctx.home.join(".agents/skills/broken-native");
    fs::create_dir_all(&broken).expect("create broken dir");
    fs::write(broken.join("README.md"), "missing").expect("write readme");
    let s = vec![src(None, "broken-native", Local, broken)];
    let err = ctx
        .try_run(601, Antigravity, &ctx.fx.worktree_dir, s, None)
        .expect_err("must fail");
    assert!(
        format!("{err:?}").contains("skillContentReadFailed"),
        "unexpected: {err:?}"
    );
}

#[test]
fn claude_and_codex_still_materialize_native_local_skills() {
    let ctx = Ctx::new();
    let base_codex = ctx.home.join(".codex");
    fs::create_dir_all(&base_codex).expect("create base codex home");
    let _guard = HomeEnvGuard::set(Some(&ctx.home));

    let s = ctx.local_at(&ctx.home.join(".agents/skills"), "native-ptr");
    let claude = ctx.run1(701, Claude, s.clone());
    assert!(claude.extra_args.iter().any(|arg| arg == "--plugin-dir"));
    assert_eq!(claude.receipts.len(), 1);
    assert_eq!(claude.receipts[0].delivery_mode, PointerCli);

    let codex = ctx
        .try_run(702, Codex, &ctx.fx.worktree_dir, vec![s], Some(base_codex))
        .expect("codex");
    assert!(codex.extra_env.iter().any(|(k, _)| k == "CODEX_HOME"));
    assert_eq!(codex.receipts.len(), 1);
    assert_eq!(codex.receipts[0].delivery_mode, CodexHome);
}

#[test]
fn home_env_isolation_respects_custom_data_dir_and_rejects_empty_or_unset_home() {
    let mut ctx = Ctx::new();
    ctx.data = ctx.fx._root.path().join("custom-data");
    fs::create_dir_all(&ctx.data).expect("create custom data_dir");
    let skill = ctx.local_at(&ctx.home.join(".agents/skills"), "home-iso");

    {
        let _guard = HomeEnvGuard::set(Some(&ctx.home));
        ctx.skip(801, Antigravity, &ctx.fx.worktree_dir, skill.clone());
    }
    for (sid, home_val) in [(802, None), (803, Some(Path::new("")))] {
        let _guard = HomeEnvGuard::set(home_val);
        assert_eq!(
            user_home_from_data_dir(&ctx.data),
            home_val.map(Path::to_path_buf)
        );
        assert_eq!(ctx.run1(sid, Antigravity, skill.clone()).receipts.len(), 1);
    }
    assert!(!is_natively_discoverable_in_worktree(
        Path::new(".redwhisk"),
        &ctx.fx.worktree_dir,
        &Antigravity,
        &skill
    ));
}
