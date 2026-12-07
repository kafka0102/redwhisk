use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::workspace_commit_avatars::{
    resolve_commit_author_avatars_with_runner_and_cache,
    resolve_commit_author_avatars_with_runner_and_cache_at, CommitAvatarCache,
};
use super::workspace_commit_avatars_tests::{assert_hit, author, init_repo_with_remote, to_map};

#[test]
fn workspace_commit_avatar_gitlab_members_search_avatar_and_limit_8() {
    let repo = init_repo_with_remote(Some("http://gitlab.internal/team/app.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let mut authors = vec![
        author("jdoe", Some("jdoe@internal.dev"), None),
        author("Jane Smith", Some("jane@internal.dev"), None),
        author("ExactEmail", Some("exact@internal.dev"), None),
        author("SingleMatch", Some("single@internal.dev"), None),
        author("Ambiguous", Some("ambig@internal.dev"), None),
    ];
    for i in 0..7 {
        authors.push(author(
            &format!("Extra{i}"),
            Some(&format!("extra{i}@internal.dev")),
            None,
        ));
    }

    let mut invoked: Vec<String> = Vec::new();
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "glab",
        |repo_dir, cli, args| {
            assert_eq!(cli, "glab");
            assert_eq!(repo_dir, repo.path());
            let ep = args.get(1).copied().unwrap_or_default().to_string();
            invoked.push(ep.clone());
            if ep == "projects/:fullpath/members/all?per_page=100" {
                return Ok(r#"[{"username":"jdoe","name":"John Doe","avatar_url":"/uploads/-/system/user/avatar/1/jdoe.png"},{"username":"jsmith","name":"Jane Smith","avatar_url":"//cdn.internal/jane.png"}]"#.to_string());
            }
            if ep == "users?search=exact%40internal.dev&per_page=5" {
                return Ok(r#"[{"username":"other","name":"Other","email":"other@internal.dev","avatar_url":"https://gitlab.internal/other.png"},{"username":"ex","name":"Ex","public_email":"EXACT@internal.dev","avatar_url":"/uploads/exact.png"}]"#.to_string());
            }
            if ep == "users?search=single%40internal.dev&per_page=5" {
                return Ok(
                    r#"[{"username":"single","name":"Single","avatar_url":"/uploads/single.png"}]"#
                        .to_string(),
                );
            }
            if ep == "users?search=ambig%40internal.dev&per_page=5" {
                return Ok(r#"[{"username":"u1","name":"U1","email":"u1@internal.dev","avatar_url":"https://gitlab.internal/u1.png"},{"username":"u2","name":"U2","email":"u2@internal.dev","avatar_url":"https://gitlab.internal/u2.png"}]"#.to_string());
            }
            if ep == "avatar?email=ambig%40internal.dev&size=32" {
                return Ok(
                    r#"{"avatar_url":"https://gitlab.internal/fallback-ambig.png"}"#.to_string(),
                );
            }
            if ep.starts_with("users?search=") {
                return Ok("[]".to_string());
            }
            if ep.starts_with("avatar?email=") {
                return Ok(r#"{"avatar_url":"/uploads/extra.png"}"#.to_string());
            }
            Err(format!("unexpected: {ep}"))
        },
        &cache,
    );
    let map = to_map(resp);
    assert_hit(
        &map,
        "email:jdoe@internal.dev",
        "http://gitlab.internal/uploads/-/system/user/avatar/1/jdoe.png",
    );
    assert_hit(
        &map,
        "email:jane@internal.dev",
        "http://cdn.internal/jane.png",
    );
    assert_hit(
        &map,
        "email:exact@internal.dev",
        "http://gitlab.internal/uploads/exact.png",
    );
    assert_hit(
        &map,
        "email:single@internal.dev",
        "http://gitlab.internal/uploads/single.png",
    );
    assert_hit(
        &map,
        "email:ambig@internal.dev",
        "https://gitlab.internal/fallback-ambig.png",
    );
    assert!(map.contains_key("email:extra4@internal.dev"));
    assert!(!map.contains_key("email:extra5@internal.dev"));
    assert!(!map.contains_key("email:extra6@internal.dev"));
    assert!(!invoked.iter().any(|e| e.contains("extra5")));
}

#[test]
fn workspace_commit_avatar_gitlab_batch_failure_short_circuits_and_negative_caches() {
    let repo = init_repo_with_remote(Some("git@gitlab.com:acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let t0 = Instant::now();
    let mut calls = 0usize;
    let query = [author("Alice", Some("alice@acme.com"), None)];

    let r1 = resolve_commit_author_avatars_with_runner_and_cache_at(
        repo.path(),
        &query,
        |c| c == "glab",
        |_, _, _| {
            calls += 1;
            Err("403".into())
        },
        &cache,
        t0,
    );
    assert!(r1.avatars.is_empty());
    assert_eq!(calls, 1);

    let r2 = resolve_commit_author_avatars_with_runner_and_cache_at(
        repo.path(),
        &query,
        |c| c == "glab",
        |_, _, _| {
            calls += 1;
            Ok("[]".into())
        },
        &cache,
        t0 + Duration::from_secs(20),
    );
    assert!(r2.avatars.is_empty());
    assert_eq!(calls, 1);
}

#[test]
fn workspace_commit_avatar_gitlab_members_prefers_username_over_name_on_collision() {
    let repo = init_repo_with_remote(Some("http://gitlab.internal/team/app.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let authors = [author("collide", Some("collide@internal.dev"), None)];
    let mut calls = 0usize;
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "glab",
        |_, _, args| {
            calls += 1;
            let ep = args.get(1).copied().unwrap_or_default();
            if ep == "projects/:fullpath/members/all?per_page=100" {
                return Ok(r#"[
                  {"username":"other-user","name":"collide","avatar_url":"/uploads/member-b.png"},
                  {"username":"collide","name":"Member A Full Name","avatar_url":"/uploads/member-a.png"}
                ]"#.to_string());
            }
            Err(format!("unexpected: {ep}"))
        },
        &cache,
    );
    let map = to_map(resp);
    assert_eq!(calls, 1);
    assert_hit(
        &map,
        "email:collide@internal.dev",
        "http://gitlab.internal/uploads/member-a.png",
    );
}

#[test]
fn workspace_commit_avatar_gitlab_search_multi_results_isolate_exact_fields() {
    let repo = init_repo_with_remote(Some("http://gitlab.internal/team/app.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let authors = [
        author("OnlyEmail Null", Some("only-email-null@internal.dev"), None),
        author(
            "OnlyEmail Empty",
            Some("only-email-empty@internal.dev"),
            None,
        ),
        author("OnlyUsername", Some("only-username@internal.dev"), None),
        author("Only Name", Some("only-name@internal.dev"), None),
        author("Fuzzy Multi", Some("fuzzy-multi@internal.dev"), None),
    ];
    let mut invoked: Vec<String> = Vec::new();
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "glab",
        |_, _, args| {
            let ep = args.get(1).copied().unwrap_or_default().to_string();
            invoked.push(ep.clone());
            match ep.as_str() {
                "projects/:fullpath/members/all?per_page=100" => Ok("[]".to_string()),
                "users?search=only-email-null%40internal.dev&per_page=5" => Ok(r#"[
                  {"username":"decoy-e1","name":"Decoy E1","email":"decoy-e1@internal.dev","public_email":"decoy-e1@internal.dev","avatar_url":"/uploads/decoy-e1.png"},
                  {"username":"not-only-email-null","name":"Other E1","email":"ONLY-EMAIL-NULL@internal.dev","public_email":null,"avatar_url":"/uploads/exact-email-null.png"}
                ]"#.to_string()),
                "users?search=only-email-empty%40internal.dev&per_page=5" => Ok(r#"[
                  {"username":"decoy-e2","name":"Decoy E2","email":"decoy-e2@internal.dev","public_email":"decoy-e2@internal.dev","avatar_url":"/uploads/decoy-e2.png"},
                  {"username":"not-only-email-empty","name":"Other E2","email":"ONLY-EMAIL-EMPTY@internal.dev","public_email":"","avatar_url":"/uploads/exact-email-empty.png"}
                ]"#.to_string()),
                "users?search=only-username%40internal.dev&per_page=5" => Ok(r#"[
                  {"username":"decoy-u","name":"Decoy U","email":"decoy-u@internal.dev","public_email":"decoy-u@internal.dev","avatar_url":"/uploads/decoy-u.png"},
                  {"username":"onlyusername","name":"Other Display","email":"other-u@internal.dev","public_email":null,"avatar_url":"/uploads/exact-username.png"}
                ]"#.to_string()),
                "users?search=only-name%40internal.dev&per_page=5" => Ok(r#"[
                  {"username":"decoy-n","name":"Decoy N","email":"decoy-n@internal.dev","public_email":"decoy-n@internal.dev","avatar_url":"/uploads/decoy-n.png"},
                  {"username":"other-login-n","name":"only name","email":"other-n@internal.dev","public_email":"","avatar_url":"/uploads/exact-name.png"}
                ]"#.to_string()),
                "users?search=fuzzy-multi%40internal.dev&per_page=5" => Ok(r#"[
                  {"username":"fuzzy-1","name":"Fuzzy One","email":"fuzzy-1@internal.dev","public_email":"fuzzy-1@internal.dev","avatar_url":"/uploads/fuzzy-1.png"},
                  {"username":"fuzzy-2","name":"Fuzzy Two","email":"fuzzy-2@internal.dev","public_email":"","avatar_url":"/uploads/fuzzy-2.png"}
                ]"#.to_string()),
                "avatar?email=fuzzy-multi%40internal.dev&size=32" => {
                    Ok(r#"{"avatar_url":null}"#.to_string())
                }
                _ => Err(format!("unexpected: {ep}")),
            }
        },
        &cache,
    );
    let map = to_map(resp);
    assert_hit(
        &map,
        "email:only-email-null@internal.dev",
        "http://gitlab.internal/uploads/exact-email-null.png",
    );
    assert_hit(
        &map,
        "email:only-email-empty@internal.dev",
        "http://gitlab.internal/uploads/exact-email-empty.png",
    );
    assert_hit(
        &map,
        "email:only-username@internal.dev",
        "http://gitlab.internal/uploads/exact-username.png",
    );
    assert_hit(
        &map,
        "email:only-name@internal.dev",
        "http://gitlab.internal/uploads/exact-name.png",
    );
    assert!(!map.contains_key("email:fuzzy-multi@internal.dev"));
    assert!(invoked.contains(&"avatar?email=fuzzy-multi%40internal.dev&size=32".to_string()));
    assert!(!invoked
        .iter()
        .any(|ep| ep.starts_with("avatar?email=only-")));
}
