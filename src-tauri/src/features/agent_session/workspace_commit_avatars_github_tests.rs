use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::workspace_commit_avatars::{
    resolve_commit_author_avatars_with_runner_and_cache,
    resolve_commit_author_avatars_with_runner_and_cache_at, CommitAvatarCache,
};
use super::workspace_commit_avatars_tests::{assert_hit, author, init_repo_with_remote, to_map};

#[test]
fn workspace_commit_avatar_github_noreply_works_without_cli_and_validates_id() {
    let repo = init_repo_with_remote(Some("git@github.com:acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let mut calls = 0usize;
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &[
            author("Alice", Some("12345+alice@USERS.NOREPLY.GITHUB.COM"), None),
            author("BadPrefix", Some("abc+bob@users.noreply.github.com"), None),
            author("NoId", Some("carol@users.noreply.github.com"), None),
        ],
        |_| false,
        |_, _, _| {
            calls += 1;
            Ok(String::new())
        },
        &cache,
    );
    let map = to_map(resp);
    assert_eq!(calls, 0);
    assert_hit(
        &map,
        "email:12345+alice@users.noreply.github.com",
        "https://avatars.githubusercontent.com/u/12345?v=4&s=32",
    );
    assert!(!map.contains_key("email:abc+bob@users.noreply.github.com"));
    assert!(!map.contains_key("email:carol@users.noreply.github.com"));

    let resp2 = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &[author(
            "Alice",
            Some("987+alice@users.noreply.github.com"),
            Some("sha1"),
        )],
        |_| true,
        |_, _, _| {
            calls += 1;
            Ok("[]".to_string())
        },
        &cache,
    );
    assert_eq!(calls, 0);
    assert_eq!(resp2.avatars.len(), 1);
}

#[test]
fn workspace_commit_avatar_github_batch_matches_priority_and_supplements_up_to_8() {
    let repo = init_repo_with_remote(Some("git@github.com:acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let mut authors = vec![
        author("BySha", Some("bysha@example.com"), Some("sha-match")),
        author("ByEmail", Some("emailhit@example.com"), Some("sha-other")),
        author("octocat", Some("other@example.com"), None),
        author("Display Name", Some("disp@example.com"), None),
    ];
    for i in 0..10 {
        let sha = (i % 2 == 0).then(|| format!("miss-sha-{i}"));
        authors.push(author(
            &format!("Miss {i}"),
            Some(&format!("miss{i}@example.com")),
            sha.as_deref(),
        ));
    }
    let mut calls = 0usize;
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "gh",
        |_, _, args| {
            calls += 1;
            let ep = args.get(1).copied().unwrap_or_default();
            if ep == "repos/acme/redwhisk/commits?per_page=100" {
                return Ok(r#"[
                  {"sha":"sha-match","commit":{"author":{"name":"OtherShaName","email":"othersha@example.com"}},"author":{"login":"otherlogin","avatar_url":"https://avatars.githubusercontent.com/u/1"}},
                  {"sha":"sha-e","commit":{"author":{"name":"Other","email":"emailhit@example.com"}},"author":{"login":"l2","avatar_url":"https://avatars.githubusercontent.com/u/2"}},
                  {"sha":"sha-l","commit":{"author":{"name":"Other","email":"e3@example.com"}},"author":{"login":"octocat","avatar_url":"https://avatars.githubusercontent.com/u/3"}},
                  {"sha":"sha-n","commit":{"author":{"name":"Display Name","email":"e4@example.com"}},"author":{"login":"l4","avatar_url":"https://avatars.githubusercontent.com/u/4"}}
                ]"#.to_string());
            }
            if ep.starts_with("repos/acme/redwhisk/commits/miss-sha-") {
                return Ok(
                    r#"{"author":{"avatar_url":"https://avatars.githubusercontent.com/u/50"}}"#
                        .to_string(),
                );
            }
            if ep.starts_with("search/users?q=") {
                return Ok(
                    r#"{"items":[{"avatar_url":"https://avatars.githubusercontent.com/u/60"}]}"#
                        .to_string(),
                );
            }
            Err(format!("unexpected: {ep}"))
        },
        &cache,
    );
    let map = to_map(resp);
    assert_hit(
        &map,
        "email:bysha@example.com",
        "https://avatars.githubusercontent.com/u/1",
    );
    assert_hit(
        &map,
        "email:emailhit@example.com",
        "https://avatars.githubusercontent.com/u/2",
    );
    assert_hit(
        &map,
        "email:other@example.com",
        "https://avatars.githubusercontent.com/u/3",
    );
    assert_hit(
        &map,
        "email:disp@example.com",
        "https://avatars.githubusercontent.com/u/4",
    );
    assert_eq!(calls, 9);
    assert!(map.contains_key("email:miss0@example.com"));
    assert!(map.contains_key("email:miss7@example.com"));
    assert!(!map.contains_key("email:miss8@example.com"));
    assert!(!map.contains_key("email:miss9@example.com"));
}

#[test]
fn workspace_commit_avatar_github_batch_priority_order_isolates_collisions() {
    let repo = init_repo_with_remote(Some("git@github.com:acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let authors = [
        author("ShaWin", Some("sha-clash@example.com"), Some("sha-win")),
        author("login-clash", Some("email-win@example.com"), None),
        author("NameClash", Some("login-win@example.com"), None),
        author("Pure Display Name", Some("pure-name@example.com"), None),
    ];
    let mut calls = 0usize;
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "gh",
        |_, _, args| {
            calls += 1;
            let ep = args.get(1).copied().unwrap_or_default();
            if ep == "repos/acme/redwhisk/commits?per_page=100" {
                return Ok(r#"[
                  {"sha":"sha-lose-email","commit":{"author":{"name":"OtherName1b","email":"sha-clash@example.com"}},"author":{"login":"otherlogin1b","avatar_url":"https://avatars.githubusercontent.com/u/11"}},
                  {"sha":"sha-win","commit":{"author":{"name":"OtherName1","email":"other1@example.com"}},"author":{"login":"otherlogin1","avatar_url":"https://avatars.githubusercontent.com/u/10"}},
                  {"sha":"sha-lose-login","commit":{"author":{"name":"OtherName2b","email":"other2b@example.com"}},"author":{"login":"login-clash","avatar_url":"https://avatars.githubusercontent.com/u/21"}},
                  {"sha":"sha-email-win","commit":{"author":{"name":"OtherName2","email":"email-win@example.com"}},"author":{"login":"otherlogin2","avatar_url":"https://avatars.githubusercontent.com/u/20"}},
                  {"sha":"sha-lose-name","commit":{"author":{"name":"NameClash","email":"other3b@example.com"}},"author":{"login":"otherlogin3b","avatar_url":"https://avatars.githubusercontent.com/u/31"}},
                  {"sha":"sha-login-win","commit":{"author":{"name":"OtherName3","email":"other3@example.com"}},"author":{"login":"nameclash","avatar_url":"https://avatars.githubusercontent.com/u/30"}},
                  {"sha":"sha-name-win","commit":{"author":{"name":"Pure Display Name","email":"other4@example.com"}},"author":{"login":"otherlogin4","avatar_url":"https://avatars.githubusercontent.com/u/40"}}
                ]"#.to_string());
            }
            Err(format!("unexpected supplement call: {ep}"))
        },
        &cache,
    );
    let map = to_map(resp);
    assert_eq!(calls, 1);
    assert_hit(
        &map,
        "email:sha-clash@example.com",
        "https://avatars.githubusercontent.com/u/10",
    );
    assert_hit(
        &map,
        "email:email-win@example.com",
        "https://avatars.githubusercontent.com/u/20",
    );
    assert_hit(
        &map,
        "email:login-win@example.com",
        "https://avatars.githubusercontent.com/u/30",
    );
    assert_hit(
        &map,
        "email:pure-name@example.com",
        "https://avatars.githubusercontent.com/u/40",
    );
}

#[test]
fn workspace_commit_avatar_github_supplement_falls_back_from_commit_sha_to_email_search() {
    let repo = init_repo_with_remote(Some("git@github.com:acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let authors = [
        author(
            "NullAuthor",
            Some("null-author+tag@example.com"),
            Some("sha-null-author"),
        ),
        author(
            "ErrCommit",
            Some("err-commit@example.com"),
            Some("sha-err-commit"),
        ),
    ];
    let mut invoked: Vec<String> = Vec::new();
    let resp = resolve_commit_author_avatars_with_runner_and_cache(
        repo.path(),
        &authors,
        |cli| cli == "gh",
        |_, _, args| {
            let ep = args.get(1).copied().unwrap_or_default().to_string();
            invoked.push(ep.clone());
            match ep.as_str() {
                "repos/acme/redwhisk/commits?per_page=100" => Ok("[]".to_string()),
                "repos/acme/redwhisk/commits/sha-null-author" => {
                    Ok(r#"{"author": null}"#.to_string())
                }
                "search/users?q=null-author%2Btag%40example.com+in:email&per_page=1" => Ok(
                    r#"{"items":[{"avatar_url":"https://avatars.githubusercontent.com/u/71"}]}"#
                        .to_string(),
                ),
                "repos/acme/redwhisk/commits/sha-err-commit" => Err("404 Not Found".to_string()),
                "search/users?q=err-commit%40example.com+in:email&per_page=1" => Ok(
                    r#"{"items":[{"avatar_url":"https://avatars.githubusercontent.com/u/72"}]}"#
                        .to_string(),
                ),
                _ => Err(format!("unexpected: {ep}")),
            }
        },
        &cache,
    );
    let map = to_map(resp);
    assert_hit(
        &map,
        "email:null-author+tag@example.com",
        "https://avatars.githubusercontent.com/u/71",
    );
    assert_hit(
        &map,
        "email:err-commit@example.com",
        "https://avatars.githubusercontent.com/u/72",
    );
    assert_eq!(
        invoked,
        vec![
            "repos/acme/redwhisk/commits?per_page=100",
            "repos/acme/redwhisk/commits/sha-null-author",
            "search/users?q=null-author%2Btag%40example.com+in:email&per_page=1",
            "repos/acme/redwhisk/commits/sha-err-commit",
            "search/users?q=err-commit%40example.com+in:email&per_page=1",
        ]
    );
}

#[test]
fn workspace_commit_avatar_github_batch_failure_short_circuits_and_negative_caches() {
    let repo = init_repo_with_remote(Some("https://github.com/acme/redwhisk.git"));
    let cache = Mutex::new(CommitAvatarCache::new());
    let t0 = Instant::now();
    let mut calls = 0usize;
    let query = [author("Alice", Some("alice@example.com"), Some("sha1"))];

    let r1 = resolve_commit_author_avatars_with_runner_and_cache_at(
        repo.path(),
        &query,
        |c| c == "gh",
        |_, _, _| {
            calls += 1;
            Err("401".into())
        },
        &cache,
        t0,
    );
    assert!(r1.avatars.is_empty());
    assert_eq!(calls, 1);

    let r2 = resolve_commit_author_avatars_with_runner_and_cache_at(
        repo.path(),
        &query,
        |c| c == "gh",
        |_, _, _| {
            calls += 1;
            Ok("[]".into())
        },
        &cache,
        t0 + Duration::from_secs(30),
    );
    assert!(r2.avatars.is_empty());
    assert_eq!(calls, 1);
}
