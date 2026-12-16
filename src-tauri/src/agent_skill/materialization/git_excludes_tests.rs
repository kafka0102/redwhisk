use std::collections::BTreeSet;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::{symlink, MetadataExt};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use super::fallback_manifest::worktree_manifests_dir;
use super::git_excludes::{clear_active_worktree_excludes_for_test, sync_git_info_exclude};
use super::materialization_tests::{run_git, seed_skill_dir, setup_git_worktree};
use super::{
    hydrate_active_worktree_materializations, lookup_active_worktree_excludes,
    materialize_session_skills, rollback_session_materialization, MaterializeSessionSkillsRequest,
    MaterializedSessionSkills, SkillMaterializationSource,
};
use crate::git::merge_branch::merge_ref_into_current_branch;
use crate::git::status::read_git_snapshot;
use crate::types::agent_profile::AgentType;
use crate::types::agent_session::WorkspaceMode;
use crate::types::saved_agent_skill::SkillSourceKind;

const START_MARKER: &str = "# >>> redwhisk-skill-materialization >>>";
const END_MARKER: &str = "# <<< redwhisk-skill-materialization <<<";
static TEST_LOCK: Mutex<()> = Mutex::new(());

struct EnvGuard {
    _lock: MutexGuard<'static, ()>,
    saved: Vec<(&'static str, Option<OsString>)>,
}
impl EnvGuard {
    fn acquire(keys: &[&'static str]) -> Self {
        let lock = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let saved = keys.iter().map(|&k| (k, std::env::var_os(k))).collect();
        Self { _lock: lock, saved }
    }
}
impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (k, v) in self.saved.drain(..) {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
    }
}

fn mat(d: &Path, wt: &Path, sid: i64, name: &str) -> MaterializedSessionSkills {
    let src = SkillMaterializationSource {
        skill_id: Some(1),
        skill_name: name.into(),
        source_kind: SkillSourceKind::Managed,
        source_dir: seed_skill_dir(&d.join("managed"), name, "Body"),
    };
    materialize_session_skills(&MaterializeSessionSkillsRequest {
        data_dir: d.into(),
        session_id: sid,
        agent_type: AgentType::Antigravity,
        workspace_mode: WorkspaceMode::Worktree,
        worktree_path: Some(wt.into()),
        skills: vec![src],
        base_codex_home: None,
    })
    .expect("materialize")
}

fn excludes_text(res: &MaterializedSessionSkills) -> String {
    let p = &res
        .extra_env
        .iter()
        .find(|(k, _)| k == "GIT_CONFIG_VALUE_0")
        .unwrap()
        .1;
    fs::read_to_string(p).unwrap()
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap()
}

fn clean(dir: &Path, env: &[(String, String)]) -> bool {
    run_git(dir, &["status", "--porcelain"], env)
        .trim()
        .is_empty()
}

fn add_wt(repo: &Path, wt: &Path, branch: &str) {
    run_git(
        repo,
        &["worktree", "add", "-b", branch, &wt.to_string_lossy()],
        &[],
    );
}

fn rb(d: &Path, sid: i64) {
    rollback_session_materialization(d, sid).expect("rollback");
}

#[test]
fn merges_fake_home_global_ignore_and_handles_empty_home_isolation() {
    let _g = EnvGuard::acquire(&["HOME"]);
    let fix = setup_git_worktree();
    let xdg_git = fix._root.path().join(".config/git");
    fs::create_dir_all(&xdg_git).unwrap();
    fs::write(xdg_git.join("ignore"), "*.localtmp\n").unwrap();

    let res = mat(&fix.data_dir, &fix.worktree_dir, 2001, "alpha-skill");
    fs::write(fix.worktree_dir.join("scratch.localtmp"), "x\n").unwrap();

    let txt = excludes_text(&res);
    assert!(txt.contains("*.localtmp") && txt.contains("/.agent/skills/alpha-skill"));
    assert!(clean(&fix.worktree_dir, &res.extra_env));
    assert!(read_git_snapshot(&fix.worktree_dir).unwrap().is_clean);

    for val in [Some(""), None] {
        match val {
            Some(v) => std::env::set_var("HOME", v),
            None => std::env::remove_var("HOME"),
        }
        let cd = fix._root.path().join("custom-data");
        let cw = fix._root.path().join("plain-wt");
        fs::create_dir_all(&cw).unwrap();
        let body = excludes_text(&mat(&cd, &cw, 2009, "nohome-skill"));
        assert!(body.contains("/.agent/skills/nohome-skill") && !body.contains("*.localtmp"));
        rb(&cd, 2009);
    }
    rb(&fix.data_dir, 2001);
}

#[test]
fn merges_live_home_core_excludes_file_and_xdg_ignore_only_when_home_matches() {
    let _g = EnvGuard::acquire(&["HOME", "XDG_CONFIG_HOME"]);
    let fix = setup_git_worktree();
    let home = fix._root.path();
    let custom_ign = home.join("custom.gitignore");
    fs::write(&custom_ign, "*.customglobal\n").unwrap();
    let xdg = home.join("xdg-custom");
    fs::create_dir_all(xdg.join("git")).unwrap();
    let xdg_ign = xdg.join("git/ignore");
    fs::write(&xdg_ign, "*.xdgtmp\n").unwrap();
    fs::create_dir_all(home.join(".config/git")).unwrap();
    fs::write(home.join(".config/git/ignore"), "*.fallbackcfg\n").unwrap();

    std::env::set_var("HOME", home);
    std::env::set_var("XDG_CONFIG_HOME", &xdg);
    let gitcfg = home.join(".gitconfig");
    let cfg = |p: &Path| format!("[core]\n\texcludesFile = {}\n", p.display());
    fs::write(&gitcfg, cfg(&custom_ign)).unwrap();
    let live = excludes_text(&mat(&fix.data_dir, &fix.worktree_dir, 2002, "live-skill"));
    assert!(live.contains("*.customglobal") && live.contains("*.xdgtmp"));

    fs::write(&gitcfg, cfg(&xdg_ign)).unwrap();
    let dedup = excludes_text(&mat(&fix.data_dir, &fix.worktree_dir, 2005, "dedup-skill"));
    assert_eq!(dedup.matches("*.xdgtmp").count(), 1);

    std::env::set_var("XDG_CONFIG_HOME", "");
    let fb = excludes_text(&mat(&fix.data_dir, &fix.worktree_dir, 2003, "xdg-fb-skill"));
    assert!(fb.contains("*.fallbackcfg"));

    let other = tempfile::tempdir().unwrap();
    let (od, ow) = (other.path().join(".redwhisk"), other.path().join("wt"));
    fs::create_dir_all(&ow).unwrap();
    let iso = excludes_text(&mat(&od, &ow, 2004, "iso-skill"));
    assert!(!iso.contains("*.customglobal") && !iso.contains("*.xdgtmp"));
    [2002, 2005, 2003]
        .into_iter()
        .for_each(|s| rb(&fix.data_dir, s));
    rb(&od, 2004);
}

#[test]
fn shares_git_common_dir_info_exclude_across_worktrees_and_cleans_on_zero_refs() {
    let _g = EnvGuard::acquire(&[]);
    let fix = setup_git_worktree();
    let wt2 = fix._root.path().join("wt-2");
    add_wt(&fix.repo_dir, &wt2, "wt-b2");

    let info_exclude = fix.repo_dir.join(".git/info/exclude");
    let user_header = "# user custom comment\n*.userkeep\n";
    fs::write(&info_exclude, user_header).unwrap();
    let gi_before = read(&fix.repo_dir.join(".gitignore"));

    mat(&fix.data_dir, &fix.worktree_dir, 201, "shared-skill");
    mat(&fix.data_dir, &wt2, 202, "shared-skill");

    let during = read(&info_exclude);
    assert!(during.contains(START_MARKER) && during.contains("/.agent/skills/shared-skill"));
    assert!(during.contains(END_MARKER) && during.contains("*.userkeep"));
    assert!(clean(&fix.worktree_dir, &[]) && clean(&wt2, &[]));

    rb(&fix.data_dir, 201);
    assert!(read(&info_exclude).contains("/.agent/skills/shared-skill"));
    assert!(clean(&wt2, &[]));

    rb(&fix.data_dir, 202);
    let after = read(&info_exclude);
    assert!(!after.contains(START_MARKER) && !after.contains("/.agent/skills/shared-skill"));
    assert_eq!(after, user_header);
    assert_eq!(read(&fix.repo_dir.join(".gitignore")), gi_before);
}

#[test]
fn rollback_clears_info_exclude_even_after_worktree_dir_deleted() {
    let _g = EnvGuard::acquire(&[]);
    let fix = setup_git_worktree();
    mat(&fix.data_dir, &fix.worktree_dir, 203, "deleted-wt-skill");
    let info_exclude = fix.repo_dir.join(".git/info/exclude");
    assert!(read(&info_exclude).contains("/.agent/skills/deleted-wt-skill"));

    fs::remove_dir_all(&fix.worktree_dir).unwrap();
    rb(&fix.data_dir, 203);
    let after = read(&info_exclude);
    assert!(!after.contains(START_MARKER) && !after.contains("/.agent/skills/deleted-wt-skill"));
}

#[test]
fn redwhisk_git_commands_stay_clean_and_merge_when_info_exclude_block_is_removed() {
    let _g = EnvGuard::acquire(&[]);
    let fix = setup_git_worktree();
    fs::write(fix.repo_dir.join("README.md"), "main update\n").unwrap();
    run_git(&fix.repo_dir, &["add", "README.md"], &[]);
    run_git(&fix.repo_dir, &["commit", "-m", "main commit"], &[]);

    mat(&fix.data_dir, &fix.worktree_dir, 204, "b1-fallback-skill");
    fs::write(fix.repo_dir.join(".git/info/exclude"), "").unwrap();
    assert!(!clean(&fix.worktree_dir, &[]));

    let snap = read_git_snapshot(&fix.worktree_dir).expect("snapshot");
    assert!(snap.is_clean, "got {:?}", snap.changed_files);
    let merge = merge_ref_into_current_branch(&fix.worktree_dir, "main").expect("merge");
    assert_eq!(merge.branch, "wt-branch");
    assert!(!merge.already_up_to_date);
    rb(&fix.data_dir, 204);
}

#[test]
fn hydrate_restores_active_prunes_stale_and_handles_lookup_fallbacks_and_non_git() {
    let _g = EnvGuard::acquire(&[]);
    let fix = setup_git_worktree();
    let wt2 = fix._root.path().join("wt-legacy");
    add_wt(&fix.repo_dir, &wt2, "wt-leg");

    mat(&fix.data_dir, &fix.worktree_dir, 205, "active-hydrate");
    let active_excludes = lookup_active_worktree_excludes(&fix.worktree_dir).unwrap();
    fs::remove_file(&active_excludes).unwrap();
    assert!(lookup_active_worktree_excludes(&fix.worktree_dir).is_none());

    let info_exclude = fix.repo_dir.join(".git/info/exclude");
    let gb = format!("{START_MARKER}\n/.agent/skills/ghost-skill\n{END_MARKER}\n");
    fs::write(&info_exclude, gb).unwrap();

    let mdir = worktree_manifests_dir(&fix.data_dir);
    let (ghost_json, ghost_exc) = (mdir.join("ghost.json"), mdir.join("ghost.excludes"));
    fs::write(&ghost_exc, "/.agent/skills/ghost-skill\n").unwrap();
    let g_val = serde_json::json!({"worktreePath": fix._root.path().join("missing-wt"), "gitCommonDir": fix.repo_dir.join(".git"), "entries": {".agent/skills/ghost-skill": [999]}});
    fs::write(&ghost_json, g_val.to_string()).unwrap();
    let empty_json = mdir.join("empty.json");
    let e_val = serde_json::json!({"worktreePath": fix.repo_dir, "entries": {}});
    fs::write(&empty_json, e_val.to_string()).unwrap();
    let l_val =
        serde_json::json!({"worktreePath": wt2, "entries": {".agent/skills/legacy-skill": [206]}});
    fs::write(mdir.join("legacy.json"), l_val.to_string()).unwrap();
    let eg_val = serde_json::json!({"worktreePath": fix.repo_dir, "gitCommonDir": "", "entries": {".agent/skills/empty-gcd": [208]}});
    fs::write(mdir.join("empty-gcd.json"), eg_val.to_string()).unwrap();

    clear_active_worktree_excludes_for_test();
    assert!(lookup_active_worktree_excludes(&fix.worktree_dir).is_none());

    hydrate_active_worktree_materializations(&fix.data_dir);
    assert!(!ghost_json.exists() && !ghost_exc.exists() && !empty_json.exists());
    assert!(lookup_active_worktree_excludes(&fix.worktree_dir).is_some_and(|p| p.is_file()));
    assert!(lookup_active_worktree_excludes(&wt2).is_some_and(|p| p.is_file()));

    let wt_alias = fix._root.path().join("wt-alias");
    symlink(&fix.worktree_dir, &wt_alias).unwrap();
    assert!(lookup_active_worktree_excludes(&wt_alias).is_some());

    let info_after = read(&info_exclude);
    assert!(info_after.contains("/.agent/skills/active-hydrate"));
    assert!(info_after.contains("/.agent/skills/legacy-skill"));
    assert!(info_after.contains("/.agent/skills/empty-gcd"));
    assert!(!info_after.contains("/.agent/skills/ghost-skill"));

    let plain = fix._root.path().join("plain-non-git");
    fs::create_dir_all(&plain).unwrap();
    let plain_res = mat(&fix.data_dir, &plain, 207, "non-git-skill");
    assert!(plain.join(".agent/skills/non-git-skill/SKILL.md").is_file());
    assert!(!plain_res.extra_env.is_empty());
    [205, 206, 207, 208]
        .into_iter()
        .for_each(|s| rb(&fix.data_dir, s));
}

#[test]
fn info_exclude_edge_cases_and_io_failure_degrade_gracefully() {
    let _g = EnvGuard::acquire(&[]);
    let tmp = tempfile::tempdir().unwrap();
    let common = tmp.path().join("git-common");
    fs::create_dir_all(&common).unwrap();
    let ino_of = |p: &Path| fs::metadata(p).unwrap().ino();

    sync_git_info_exclude(&common, &BTreeSet::new());
    assert!(!common.join("info").exists());

    fs::create_dir_all(common.join("info")).unwrap();
    let exclude = common.join("info/exclude");
    fs::write(&exclude, "*.keep\n").unwrap();
    let no_block_ino = ino_of(&exclude);
    sync_git_info_exclude(&common, &BTreeSet::new());
    assert_eq!(ino_of(&exclude), no_block_ino);
    assert_eq!(read(&exclude), "*.keep\n");

    fs::write(&exclude, "").unwrap();
    let active = BTreeSet::from([".agent/skills/x".to_string()]);
    sync_git_info_exclude(&common, &active);
    assert!(read(&exclude).starts_with(START_MARKER));
    let same_ino = ino_of(&exclude);
    sync_git_info_exclude(&common, &active);
    assert_eq!(ino_of(&exclude), same_ino);

    fs::write(&exclude, format!("{END_MARKER}\n*.notrail")).unwrap();
    sync_git_info_exclude(&common, &active);
    assert!(read(&exclude).starts_with(&format!("{END_MARKER}\n*.notrail\n{START_MARKER}")));

    let wrapped = format!("*.before\n{START_MARKER}\n/.agent/skills/old\n{END_MARKER}\n*.after\n");
    fs::write(&exclude, wrapped).unwrap();
    sync_git_info_exclude(&common, &active);
    let updated = read(&exclude);
    assert!(updated.starts_with("*.before\n*.after\n"));
    assert!(updated.contains("/.agent/skills/x") && !updated.contains("/.agent/skills/old"));
    sync_git_info_exclude(&common, &BTreeSet::new());
    assert_eq!(read(&exclude), "*.before\n*.after\n");

    let bad_common = tmp.path().join("bad-common");
    fs::create_dir_all(bad_common.join("info/exclude")).unwrap();
    sync_git_info_exclude(&bad_common, &active);
}
