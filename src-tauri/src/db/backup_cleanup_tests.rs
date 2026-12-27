use std::fs::{self, File};
#[cfg(unix)]
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::backup_cleanup::{
    cleanup_stale_sqlite_backups, BackupCleanupReport, DEFAULT_MAX_SQLITE_BACKUPS,
};
use super::connection::DATABASE_FILE_NAME;

fn write_file_with_mtime(path: &Path, content: &[u8], mtime: SystemTime) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dir");
    }
    fs::write(path, content).expect("write file");
    let file = File::options().write(true).open(path).expect("open file");
    file.set_modified(mtime).expect("set mtime");
}

fn backup_name(suffix: &str) -> String {
    format!("{DATABASE_FILE_NAME}.bak-{suffix}")
}

fn base_time() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000)
}

#[test]
fn backup_cleanup_keeps_latest_n_groups_and_never_touches_main_db_files() {
    assert_eq!(DEFAULT_MAX_SQLITE_BACKUPS, 5);
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path();
    let t0 = base_time();

    let main_db = dir.join(DATABASE_FILE_NAME);
    let main_wal = dir.join(format!("{DATABASE_FILE_NAME}-wal"));
    let main_shm = dir.join(format!("{DATABASE_FILE_NAME}-shm"));
    let unrelated = dir.join("other.sqlite3.bak-20200101-000001");
    let empty_suffix = dir.join(format!("{DATABASE_FILE_NAME}.bak-"));
    for path in [&main_db, &main_wal, &main_shm, &unrelated, &empty_suffix] {
        write_file_with_mtime(path, b"keep", t0);
    }

    let mut backup_paths = Vec::<PathBuf>::new();
    for idx in 1..=7u64 {
        let path = dir.join(backup_name(&format!("20261224-00000{idx}")));
        write_file_with_mtime(&path, b"bak", t0 + Duration::from_secs(idx * 60));
        backup_paths.push(path);
    }

    let report = cleanup_stale_sqlite_backups(dir, DEFAULT_MAX_SQLITE_BACKUPS);
    assert_eq!(
        report,
        BackupCleanupReport {
            kept_groups: 5,
            removed_groups: 2,
            removed_files: 2,
        }
    );

    assert!(main_db.is_file());
    assert!(main_wal.is_file());
    assert!(main_shm.is_file());
    assert!(unrelated.is_file());
    assert!(empty_suffix.is_file());
    assert!(!backup_paths[0].exists());
    assert!(!backup_paths[1].exists());
    for path in &backup_paths[2..] {
        assert!(path.is_file(), "expected backup to be kept: {path:?}");
    }
}

#[cfg(unix)]
#[test]
fn backup_cleanup_skips_directories_and_symlinks() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path();
    let outside = tempfile::tempdir().expect("outside dir");
    let t0 = base_time();

    let fake_dir = dir.join(backup_name("20261201-000001-dir"));
    fs::create_dir_all(&fake_dir).expect("create dir");
    let target = outside.path().join("external.db");
    write_file_with_mtime(&target, b"external", t0);
    let link_path = dir.join(backup_name("20261201-000002-link"));
    symlink(&target, &link_path).expect("create symlink");

    let mut real_files = Vec::new();
    for idx in 1..=2u64 {
        let path = dir.join(backup_name(&format!("20261224-00000{idx}")));
        write_file_with_mtime(&path, b"bak", t0 + Duration::from_secs(idx * 60));
        real_files.push(path);
    }

    let report = cleanup_stale_sqlite_backups(dir, 1);
    assert_eq!(report.kept_groups, 1);
    assert_eq!(report.removed_groups, 1);
    assert_eq!(report.removed_files, 1);

    assert!(fake_dir.is_dir());
    assert!(fs::symlink_metadata(&link_path).is_ok());
    assert!(target.is_file());
    assert!(!real_files[0].exists());
    assert!(real_files[1].is_file());
}

#[test]
fn backup_cleanup_groups_companion_wal_shm_and_uses_group_latest_mtime() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path();
    let t0 = base_time();

    // Group A main file is oldest, but its -wal companion has the newest mtime.
    let group_a = dir.join(backup_name("20261224-100001"));
    let group_a_wal = dir.join(format!("{}-wal", backup_name("20261224-100001")));
    let group_b = dir.join(backup_name("20261224-100002"));
    let group_b_shm = dir.join(format!("{}-shm", backup_name("20261224-100002")));

    write_file_with_mtime(&group_a, b"a", t0);
    write_file_with_mtime(&group_a_wal, b"a-wal", t0 + Duration::from_secs(600));
    write_file_with_mtime(&group_b, b"b", t0 + Duration::from_secs(120));
    write_file_with_mtime(&group_b_shm, b"b-shm", t0 + Duration::from_secs(180));

    let report = cleanup_stale_sqlite_backups(dir, 1);
    assert_eq!(
        report,
        BackupCleanupReport {
            kept_groups: 1,
            removed_groups: 1,
            removed_files: 2,
        }
    );
    assert!(group_a.is_file());
    assert!(group_a_wal.is_file());
    assert!(!group_b.exists());
    assert!(!group_b_shm.exists());

    // Now make group A oldest (including both -wal and -shm companions) and add newer group C.
    let group_a_shm = dir.join(format!("{}-shm", backup_name("20261224-100001")));
    write_file_with_mtime(&group_a_wal, b"a-wal", t0 + Duration::from_secs(10));
    write_file_with_mtime(&group_a_shm, b"a-shm", t0 + Duration::from_secs(20));
    let group_c = dir.join(backup_name("20261224-100003"));
    write_file_with_mtime(&group_c, b"c", t0 + Duration::from_secs(900));

    let report = cleanup_stale_sqlite_backups(dir, 1);
    assert_eq!(
        report,
        BackupCleanupReport {
            kept_groups: 1,
            removed_groups: 1,
            removed_files: 3,
        }
    );
    assert!(!group_a.exists());
    assert!(!group_a_wal.exists());
    assert!(!group_a_shm.exists());
    assert!(group_c.is_file());
}

#[test]
fn backup_cleanup_breaks_mtime_ties_by_base_name_descending() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path();
    let t0 = base_time();

    let b1 = dir.join(backup_name("20261224-000001"));
    let b2 = dir.join(backup_name("20261224-000002"));
    let b3 = dir.join(backup_name("20261224-000003"));
    for path in [&b1, &b2, &b3] {
        write_file_with_mtime(path, b"same", t0);
    }

    let report = cleanup_stale_sqlite_backups(dir, 2);
    assert_eq!(report.kept_groups, 2);
    assert_eq!(report.removed_groups, 1);
    assert_eq!(report.removed_files, 1);

    assert!(!b1.exists());
    assert!(b2.is_file());
    assert!(b3.is_file());
}

#[test]
fn backup_cleanup_includes_custom_suffix_backups_with_their_own_companions() {
    let temp = tempfile::tempdir().expect("temp dir");
    let dir = temp.path();
    let t0 = base_time();

    let plain = dir.join(backup_name("20261224-144156"));
    let custom = dir.join(backup_name("20261224-144156-workflow-config"));
    let custom_wal = dir.join(format!(
        "{}-wal",
        backup_name("20261224-144156-workflow-config")
    ));
    let newest = dir.join(backup_name("20261224-144157"));

    write_file_with_mtime(&custom, b"custom", t0);
    write_file_with_mtime(&custom_wal, b"custom-wal", t0 + Duration::from_secs(10));
    write_file_with_mtime(&plain, b"plain", t0 + Duration::from_secs(60));
    write_file_with_mtime(&newest, b"newest", t0 + Duration::from_secs(120));

    let report = cleanup_stale_sqlite_backups(dir, 2);
    assert_eq!(
        report,
        BackupCleanupReport {
            kept_groups: 2,
            removed_groups: 1,
            removed_files: 2,
        }
    );
    assert!(!custom.exists());
    assert!(!custom_wal.exists());
    assert!(plain.is_file());
    assert!(newest.is_file());
}

#[test]
fn backup_cleanup_handles_missing_dir_and_zero_max_keep() {
    let temp = tempfile::tempdir().expect("temp dir");
    let missing = temp.path().join("does-not-exist");
    assert_eq!(
        cleanup_stale_sqlite_backups(&missing, DEFAULT_MAX_SQLITE_BACKUPS),
        BackupCleanupReport::default()
    );

    let main_db = temp.path().join(DATABASE_FILE_NAME);
    let bak = temp.path().join(backup_name("20261224-000001"));
    let bare_wal = temp.path().join(format!("{DATABASE_FILE_NAME}.bak-wal"));
    let empty_base_wal = temp.path().join(format!("{DATABASE_FILE_NAME}.bak--wal"));
    write_file_with_mtime(&main_db, b"db", base_time());
    write_file_with_mtime(&bak, b"bak", base_time());
    write_file_with_mtime(&bare_wal, b"bare-wal", base_time());
    write_file_with_mtime(&empty_base_wal, b"empty-base-wal", base_time());

    let report = cleanup_stale_sqlite_backups(temp.path(), 0);
    assert_eq!(
        report,
        BackupCleanupReport {
            kept_groups: 0,
            removed_groups: 1,
            removed_files: 1,
        }
    );
    assert!(main_db.is_file());
    assert!(!bak.exists());
    assert!(
        bare_wal.is_file(),
        "redwhisk.sqlite3.bak-wal must never be treated as a backup even when max_keep = 0"
    );
    assert!(
        empty_base_wal.is_file(),
        "redwhisk.sqlite3.bak--wal must never be treated as a backup even when max_keep = 0"
    );
}
