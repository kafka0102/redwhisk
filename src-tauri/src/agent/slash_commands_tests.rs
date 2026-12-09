use std::fs;
use tempfile::tempdir;

use super::*;

#[test]
fn codex_draft_omits_compact_while_active_session_includes_compact_and_review() {
    let draft = codex_static_commands(false);
    let draft_names: Vec<&str> = draft.iter().map(|cmd| cmd.name.as_str()).collect();
    assert_eq!(draft_names, vec!["review"]);
    assert!(draft
        .iter()
        .all(|cmd| cmd.source == AgentSlashCommandSource::BuiltIn));

    let active = codex_static_commands(true);
    let active_names: Vec<&str> = active.iter().map(|cmd| cmd.name.as_str()).collect();
    assert_eq!(active_names, vec!["compact", "review"]);
}

#[test]
fn claude_scanner_formats_nested_dirs_overrides_user_and_blocks_symlink_escape() {
    let temp = tempdir().expect("temp");
    let home = temp.path().join("home");
    let workspace = temp.path().join("workspace");
    let outside = temp.path().join("outside");

    let user_cmds = home.join(".claude/commands");
    let proj_cmds = workspace.join(".claude/commands");
    fs::create_dir_all(user_cmds.join("git")).expect("user git dir");
    fs::create_dir_all(proj_cmds.join("git")).expect("proj git dir");
    fs::create_dir_all(&outside).expect("outside dir");

    fs::write(
        user_cmds.join("Deploy.md"),
        "---\ndescription: User deploy\nargument-hint: \"<env>\"\n---\nBody\n",
    )
    .expect("write user deploy");
    fs::write(user_cmds.join("git/commit.md"), "# Commit changes neatly\n")
        .expect("write user git commit");
    fs::write(
        proj_cmds.join("deploy.md"),
        "---\ndescription: Project deploy override\nargument-hint: \"[target]\"\n---\n",
    )
    .expect("write project deploy");
    fs::write(outside.join("secret.md"), "Secret outside command\n").expect("write secret");

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.join("secret.md"), proj_cmds.join("leak.md"))
            .expect("symlink file outside");
        std::os::unix::fs::symlink(&outside, proj_cmds.join("escaped_dir"))
            .expect("symlink dir outside");
    }

    let scanned = scan_claude_custom_commands(Some(&home), Some(&workspace));
    let names: Vec<&str> = scanned.iter().map(|cmd| cmd.name.as_str()).collect();
    assert_eq!(names, vec!["deploy", "git:commit"]);

    assert_eq!(scanned[0].source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(
        scanned[0].description.as_deref(),
        Some("Project deploy override")
    );
    assert_eq!(scanned[0].input_hint.as_deref(), Some("[target]"));

    assert_eq!(scanned[1].source, AgentSlashCommandSource::UserCustom);
    assert_eq!(
        scanned[1].description.as_deref(),
        Some("Commit changes neatly")
    );
    assert_eq!(scanned[1].input_hint, None);
}

#[test]
fn claude_discovery_merges_custom_live_cache_and_builtins_preserving_custom_precedence() {
    let temp = tempdir().expect("temp");
    let workspace = temp.path().join("ws");
    fs::create_dir_all(workspace.join(".claude/commands")).expect("cmds dir");
    fs::write(
        workspace.join(".claude/commands/review.md"),
        "Custom project review\n",
    )
    .expect("write custom review");

    let cache = AgentSlashCommandCache::new();
    cache.update(
        AgentType::Claude,
        7,
        vec![AgentSlashCommand {
            name: "mcp:docs".into(),
            description: Some("Query docs".into()),
            input_hint: Some("<topic>".into()),
            source: AgentSlashCommandSource::LiveSession,
        }],
    );

    let res = discover_slash_commands(
        &AgentType::Claude,
        7,
        false,
        Some(&workspace),
        None,
        None,
        &cache,
    );
    assert_eq!(res.availability, AgentSlashCommandAvailability::Ready);
    let review = res
        .commands
        .iter()
        .find(|c| c.name == "review")
        .expect("review");
    assert_eq!(review.source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(review.description.as_deref(), Some("Custom project review"));
    let docs = res
        .commands
        .iter()
        .find(|c| c.name == "mcp:docs")
        .expect("mcp:docs");
    assert_eq!(docs.source, AgentSlashCommandSource::CachedSession);
    assert!(res.commands.iter().any(|c| c.name == "compact"));
}

#[test]
fn opencode_is_unsupported_and_acp_falls_back_from_live_to_cache_to_pending() {
    let cache = AgentSlashCommandCache::new();

    let opencode = discover_slash_commands(&AgentType::OpenCode, 1, true, None, None, None, &cache);
    assert_eq!(
        opencode.availability,
        AgentSlashCommandAvailability::Unsupported
    );
    assert!(opencode.commands.is_empty());

    let pending = discover_slash_commands(&AgentType::DeepSeek, 1, false, None, None, None, &cache);
    assert_eq!(
        pending.availability,
        AgentSlashCommandAvailability::PendingConnection
    );
    assert!(pending.commands.is_empty());

    cache.update(
        AgentType::DeepSeek,
        1,
        vec![AgentSlashCommand {
            name: "plan".to_string(),
            description: Some("Plan work".to_string()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        }],
    );
    let cached = discover_slash_commands(&AgentType::DeepSeek, 1, false, None, None, None, &cache);
    assert_eq!(cached.availability, AgentSlashCommandAvailability::Ready);
    assert_eq!(
        cached.commands[0].source,
        AgentSlashCommandSource::CachedSession
    );

    let live = discover_slash_commands(
        &AgentType::DeepSeek,
        1,
        true,
        None,
        None,
        Some(vec![AgentSlashCommand {
            name: "live_cmd".to_string(),
            description: None,
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        }]),
        &cache,
    );
    assert_eq!(live.availability, AgentSlashCommandAvailability::Ready);
    assert_eq!(live.commands[0].name, "live_cmd");
    assert_eq!(
        live.commands[0].source,
        AgentSlashCommandSource::LiveSession
    );

    // Explicit empty update in cache keeps PendingConnection, and empty live slice falls back to cache.
    let grok_cache = AgentSlashCommandCache::new();
    grok_cache.update(
        AgentType::Grok,
        2,
        vec![AgentSlashCommand {
            name: "cached_cmd".into(),
            description: None,
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        }],
    );
    let fallback_to_cache = discover_slash_commands(
        &AgentType::Grok,
        2,
        true,
        None,
        None,
        Some(Vec::new()),
        &grok_cache,
    );
    assert_eq!(
        fallback_to_cache.availability,
        AgentSlashCommandAvailability::Ready
    );
    assert_eq!(fallback_to_cache.commands[0].name, "cached_cmd");
    assert_eq!(
        fallback_to_cache.commands[0].source,
        AgentSlashCommandSource::CachedSession
    );

    grok_cache.update(AgentType::Grok, 2, Vec::new());
    let empty_cached =
        discover_slash_commands(&AgentType::Grok, 2, false, None, None, None, &grok_cache);
    assert_eq!(
        empty_cached.availability,
        AgentSlashCommandAvailability::PendingConnection
    );
    assert!(empty_cached.commands.is_empty());
}

#[test]
fn claude_scanner_allows_internal_symlinks_ignores_hidden_or_non_md_and_handles_empty_body() {
    let temp = tempdir().expect("temp");
    let workspace = temp.path().join("workspace");
    let cmds = workspace.join(".claude/commands");
    fs::create_dir_all(cmds.join("sub")).expect("sub dir");
    fs::create_dir_all(cmds.join(".hidden")).expect("hidden dir");

    fs::write(
        cmds.join("sub/target.md"),
        "---\ninput-hint: <arg>\n---\n\n   \n",
    )
    .expect("write target");
    fs::write(cmds.join("notes.txt"), "Not markdown").expect("write txt");
    fs::write(cmds.join(".hidden/secret.md"), "Hidden dir cmd").expect("write hidden");
    #[cfg(unix)]
    std::os::unix::fs::symlink(cmds.join("sub/target.md"), cmds.join("alias.md"))
        .expect("internal symlink");

    let scanned = scan_claude_custom_commands(None, Some(&workspace));
    let names: Vec<&str> = scanned.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, vec!["alias", "sub:target"]);
    assert_eq!(scanned[0].input_hint.as_deref(), Some("<arg>"));
    assert_eq!(scanned[0].description, None);
}

#[test]
fn claude_discovery_falls_back_from_empty_live_slice_to_cached_commands() {
    let cache = AgentSlashCommandCache::new();
    cache.update(
        AgentType::Claude,
        3,
        vec![AgentSlashCommand {
            name: "mcp:cached".into(),
            description: Some("Cached MCP".into()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        }],
    );

    let res = discover_slash_commands(
        &AgentType::Claude,
        3,
        true,
        None,
        None,
        Some(Vec::new()),
        &cache,
    );
    assert_eq!(res.availability, AgentSlashCommandAvailability::Ready);
    let cached = res
        .commands
        .iter()
        .find(|cmd| cmd.name == "mcp:cached")
        .expect("cached command preserved when live slice is empty");
    assert_eq!(cached.source, AgentSlashCommandSource::CachedSession);
}

#[test]
fn claude_discovery_prefers_live_over_cache_and_custom_over_runtime_collisions() {
    let temp = tempdir().expect("temp");
    let home = temp.path().join("home");
    let workspace = temp.path().join("ws");
    fs::create_dir_all(home.join(".claude/commands")).expect("user cmds");
    fs::create_dir_all(workspace.join(".claude/commands")).expect("project cmds");
    fs::write(
        home.join(".claude/commands/deploy.md"),
        "User custom deploy\n",
    )
    .expect("write user deploy");
    fs::write(
        workspace.join(".claude/commands/review.md"),
        "Custom project review\n",
    )
    .expect("write project review");

    let cache = AgentSlashCommandCache::new();
    cache.update(
        AgentType::Claude,
        11,
        vec![
            AgentSlashCommand {
                name: "review".into(),
                description: Some("Cached review".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            },
            AgentSlashCommand {
                name: "deploy".into(),
                description: Some("Cached deploy".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            },
            AgentSlashCommand {
                name: "mcp:shared".into(),
                description: Some("Cached shared".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            },
            AgentSlashCommand {
                name: "mcp:stale".into(),
                description: Some("Cached only".into()),
                input_hint: None,
                source: AgentSlashCommandSource::LiveSession,
            },
        ],
    );

    let live = vec![
        AgentSlashCommand {
            name: "review".into(),
            description: Some("Live review".into()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        },
        AgentSlashCommand {
            name: "deploy".into(),
            description: Some("Live deploy".into()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        },
        AgentSlashCommand {
            name: "mcp:shared".into(),
            description: Some("Live shared".into()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        },
        AgentSlashCommand {
            name: "mcp:live".into(),
            description: Some("Live only".into()),
            input_hint: None,
            source: AgentSlashCommandSource::LiveSession,
        },
    ];

    let live_res = discover_slash_commands(
        &AgentType::Claude,
        11,
        true,
        Some(&workspace),
        Some(&home),
        Some(live),
        &cache,
    );
    assert_eq!(live_res.availability, AgentSlashCommandAvailability::Ready);
    let review = live_res
        .commands
        .iter()
        .find(|c| c.name == "review")
        .expect("review");
    assert_eq!(review.source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(review.description.as_deref(), Some("Custom project review"));

    let deploy = live_res
        .commands
        .iter()
        .find(|c| c.name == "deploy")
        .expect("deploy");
    assert_eq!(deploy.source, AgentSlashCommandSource::UserCustom);
    assert_eq!(deploy.description.as_deref(), Some("User custom deploy"));

    let shared = live_res
        .commands
        .iter()
        .find(|c| c.name == "mcp:shared")
        .expect("mcp:shared");
    assert_eq!(shared.source, AgentSlashCommandSource::LiveSession);
    assert_eq!(shared.description.as_deref(), Some("Live shared"));

    assert!(live_res.commands.iter().any(|c| c.name == "mcp:live"));
    assert!(
        !live_res.commands.iter().any(|c| c.name == "mcp:stale"),
        "cache-only commands must be dropped when live_commands is non-empty"
    );

    // Without live_commands, custom commands still outrank cached runtime collisions.
    let cached_res = discover_slash_commands(
        &AgentType::Claude,
        11,
        false,
        Some(&workspace),
        Some(&home),
        None,
        &cache,
    );
    let cached_review = cached_res
        .commands
        .iter()
        .find(|c| c.name == "review")
        .expect("review");
    assert_eq!(cached_review.source, AgentSlashCommandSource::ProjectCustom);
    assert_eq!(
        cached_review.description.as_deref(),
        Some("Custom project review")
    );
    let cached_deploy = cached_res
        .commands
        .iter()
        .find(|c| c.name == "deploy")
        .expect("deploy");
    assert_eq!(cached_deploy.source, AgentSlashCommandSource::UserCustom);
    assert_eq!(
        cached_deploy.description.as_deref(),
        Some("User custom deploy")
    );
}
