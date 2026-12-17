use std::fs;

use redwhisk_lib::db::connection::{
    DatabaseConfig, DATABASE_FILE_NAME, DEFAULT_JOURNAL_SIZE_LIMIT_BYTES,
};
use redwhisk_lib::db::migrations::MigrationRunner;
use redwhisk_lib::local_data_service::LocalDataService;
use redwhisk_lib::types::errors::{CommandError, CommandErrorCode, ErrorDetail};
use rusqlite::Connection;

#[test]
fn local_data_initialization_creates_database_and_records_migration() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let database = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("database");
    let status = MigrationRunner::default()
        .run(&database.connection)
        .expect("migration status");

    assert!(database.path.ends_with("redwhisk.sqlite3"));
    assert!(database.path.exists());
    assert_eq!(status.applied_versions, expected_versions());
    assert_eq!(status.current_version, expected_versions().last().cloned());

    let schema_migrations_count: i64 = database
        .connection
        .query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = '0001_core'",
            [],
            |row| row.get(0),
        )
        .expect("schema migration count");
    assert_eq!(schema_migrations_count, 1);
}

#[test]
fn migrations_are_idempotent_after_first_run() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let database = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("database");
    let runner = MigrationRunner::default();

    let first_status = runner.run(&database.connection).expect("first run");
    let second_status = runner.run(&database.connection).expect("second run");

    assert_eq!(first_status.applied_versions, expected_versions());
    assert!(second_status.applied_versions.is_empty());
    assert_eq!(
        second_status.current_version,
        expected_versions().last().cloned()
    );

    let schema_migrations_count: i64 = database
        .connection
        .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .expect("schema migration count");
    assert_eq!(schema_migrations_count, expected_versions().len() as i64);
}

#[test]
fn failed_migration_rolls_back_schema_and_version_record() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let database = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("database");
    let runner = MigrationRunner::from_static_migrations(vec![(
        "9999_broken",
        "CREATE TABLE transient_table (id TEXT PRIMARY KEY); SELECT * FROM missing_table;",
    )]);

    let result = runner.run(&database.connection);

    assert!(result.is_err());
    let table_count: i64 = database
        .connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'transient_table'",
            [],
            |row| row.get(0),
        )
        .expect("transient table count");
    assert_eq!(table_count, 0);

    let version_count: i64 = database
        .connection
        .query_row(
            "SELECT COUNT(*) FROM schema_migrations WHERE version = '9999_broken'",
            [],
            |row| row.get(0),
        )
        .expect("broken migration version count");
    assert_eq!(version_count, 0);
}

#[test]
fn database_open_creates_parent_directory() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let data_dir = temp_dir.path().join("nested").join("redwhisk");

    let database = DatabaseConfig::new(&data_dir).open().expect("database");

    assert!(fs::metadata(data_dir).expect("metadata").is_dir());
    assert!(database.path.exists());
}

#[test]
fn command_error_serializes_with_code_message_and_typed_details() {
    let error = CommandError::new(
        CommandErrorCode::LocalDataInitializationFailed,
        "本地数据初始化失败。",
    )
    .with_detail(ErrorDetail::new("DatabasePath").with_value("path", "/tmp/redwhisk"));

    let value = serde_json::to_value(error).expect("serialized error");

    assert_eq!(value["code"], "LOCAL_DATA_INITIALIZATION_FAILED");
    assert_eq!(value["message"], "本地数据初始化失败。");
    assert_eq!(value["details"][0]["@type"], "DatabasePath");
    assert_eq!(value["details"][0]["path"], "/tmp/redwhisk");
}

#[test]
fn local_data_service_migrates_legacy_none_auto_vacuum_database_and_preserves_projects() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let db_path = temp_dir.path().join(DATABASE_FILE_NAME);
    {
        let connection = Connection::open(&db_path).expect("open legacy sqlite");
        connection
            .execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA auto_vacuum = NONE;
                 PRAGMA journal_mode = WAL;",
            )
            .expect("configure legacy pragmas");
        MigrationRunner::default()
            .run(&connection)
            .expect("run legacy migrations");
        connection
            .execute(
                "INSERT INTO projects (id, name, repo_path, created_at, last_opened_at)
                 VALUES (42, 'Legacy Repo', '/tmp/legacy-repo', 1700000000, 1700000100)",
                [],
            )
            .expect("insert legacy project");
        let auto_vacuum_before: i64 = connection
            .query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))
            .expect("query auto_vacuum before");
        assert_eq!(auto_vacuum_before, 0);
    }

    let status = LocalDataService::new()
        .initialize(temp_dir.path())
        .expect("initialize local data service");
    assert!(status.database_exists);
    assert_eq!(status.current_version, expected_versions().last().cloned());

    let reopened = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("reopen upgraded database");
    let auto_vacuum_after: i64 = reopened
        .connection
        .query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))
        .expect("query auto_vacuum after");
    assert_eq!(auto_vacuum_after, 2);

    let journal_size_limit: i64 = reopened
        .connection
        .query_row("PRAGMA journal_size_limit;", [], |row| row.get(0))
        .expect("query journal_size_limit");
    assert_eq!(journal_size_limit, DEFAULT_JOURNAL_SIZE_LIMIT_BYTES);

    let project_row: (i64, String, String, i64, i64) = reopened
        .connection
        .query_row(
            "SELECT id, name, repo_path, created_at, last_opened_at FROM projects WHERE id = 42",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .expect("legacy project row preserved");
    assert_eq!(
        project_row,
        (
            42,
            "Legacy Repo".to_string(),
            "/tmp/legacy-repo".to_string(),
            1700000000,
            1700000100
        )
    );
}

#[test]
fn local_data_service_reclaims_freelist_pages_on_already_incremental_database() {
    let temp_dir = tempfile::tempdir().expect("temp dir");
    let (initial_freelist, initial_page_count) = {
        let status = LocalDataService::new()
            .initialize(temp_dir.path())
            .expect("initial setup");
        assert!(status.database_exists);

        let database = DatabaseConfig::new(temp_dir.path())
            .open()
            .expect("open initialized db");
        let auto_vacuum: i64 = database
            .connection
            .query_row("PRAGMA auto_vacuum;", [], |row| row.get(0))
            .expect("query auto_vacuum");
        assert_eq!(auto_vacuum, 2);

        let padding = "p".repeat(4096);
        {
            let tx = database
                .connection
                .unchecked_transaction()
                .expect("begin tx");
            for id in 1..=120 {
                let name = format!("bloat-{id}");
                let repo_path = format!("/tmp/bloat-{id}-{padding}");
                tx.execute(
                    "INSERT INTO projects (name, repo_path, created_at, last_opened_at)
                     VALUES (?1, ?2, 1, 1)",
                    rusqlite::params![name, repo_path],
                )
                .expect("insert project bloat row");
            }
            tx.commit().expect("commit inserts");
        }
        database
            .connection
            .execute("DELETE FROM projects WHERE name LIKE 'bloat-%'", [])
            .expect("delete project bloat rows");

        let freelist: i64 = database
            .connection
            .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
            .expect("query freelist_count");
        let page_count: i64 = database
            .connection
            .query_row("PRAGMA page_count;", [], |row| row.get(0))
            .expect("query page_count");
        assert!(
            freelist > 0,
            "expected non-zero freelist_count before re-initialize"
        );
        (freelist, page_count)
    };

    LocalDataService::new()
        .initialize(temp_dir.path())
        .expect("re-initialize should not block on incremental vacuum");

    let after_init = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("reopen after initialize");
    let freelist_after_init: i64 = after_init
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("query freelist_count after initialize");
    let page_count_after_init: i64 = after_init
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("query page_count after initialize");
    assert_eq!(
        freelist_after_init, initial_freelist,
        "initialize must defer incremental vacuum out of startup path"
    );
    assert_eq!(page_count_after_init, initial_page_count);
    drop(after_init);

    LocalDataService::reclaim_incremental_pages_in_data_dir(temp_dir.path());

    let reopened = DatabaseConfig::new(temp_dir.path())
        .open()
        .expect("reopen after background reclaim");
    let final_freelist: i64 = reopened
        .connection
        .query_row("PRAGMA freelist_count;", [], |row| row.get(0))
        .expect("query final freelist_count");
    let final_page_count: i64 = reopened
        .connection
        .query_row("PRAGMA page_count;", [], |row| row.get(0))
        .expect("query final page_count");
    assert!(
        final_freelist < initial_freelist,
        "reclaim_incremental_pages_in_data_dir should reclaim incremental freelist pages: before={initial_freelist}, after={final_freelist}"
    );
    assert!(
        final_page_count < initial_page_count,
        "reclaim_incremental_pages_in_data_dir should shrink page_count after reclaim: before={initial_page_count}, after={final_page_count}"
    );
}

fn expected_versions() -> Vec<String> {
    MigrationRunner::default().registered_versions()
}
