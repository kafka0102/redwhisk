use std::fs;
use std::io::Write;
use std::path::Path;

use flate2::write::DeflateEncoder;
use flate2::Compression;

use super::hash::{compute_skill_dir_sha256, sanitize_skill_dir_name, validate_skill_root};
use super::zip_extractor::extract_zip_to_staging;
use super::{MAX_SKILL_ARCHIVE_BYTES, MAX_SKILL_ARCHIVE_FILES};

pub(super) struct ZipSpecEntry<'a> {
    pub name: &'a [u8],
    pub payload: Vec<u8>,
    pub deflate: bool,
    pub unix_mode: u32,
    pub declared_uncomp_size: Option<u32>,
}

pub(super) fn build_zip(entries: &[ZipSpecEntry<'_>]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();

    for entry in entries {
        let local_offset = out.len() as u32;
        let (method, compressed) = if entry.deflate {
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::fast());
            encoder.write_all(&entry.payload).expect("deflate");
            (8u16, encoder.finish().expect("finish"))
        } else {
            (0u16, entry.payload.clone())
        };
        let uncomp_size = entry
            .declared_uncomp_size
            .unwrap_or(entry.payload.len() as u32);
        let comp_size = compressed.len() as u32;

        // Local File Header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&0u32.to_le_bytes()); // crc32
        out.extend_from_slice(&comp_size.to_le_bytes());
        out.extend_from_slice(&uncomp_size.to_le_bytes());
        out.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(entry.name);
        out.extend_from_slice(&compressed);

        // Central Directory Header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&((3u16 << 8) | 20).to_le_bytes()); // UNIX creator
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&comp_size.to_le_bytes());
        central.extend_from_slice(&uncomp_size.to_le_bytes());
        central.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attr
        central.extend_from_slice(&(entry.unix_mode << 16).to_le_bytes());
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(entry.name);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);

    // EOCD
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn write_zip(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = dir.join(name);
    fs::write(&path, bytes).expect("write zip");
    path
}

fn basic_skill_md() -> Vec<u8> {
    b"---\nname: zip-demo\ndescription: Demo skill from archive\n---\n\n# Zip Demo\n".to_vec()
}

#[test]
fn rejects_path_traversal_variants_in_zip_entries() {
    let temp = tempfile::tempdir().expect("tempdir");
    let bad_names: [&[u8]; 5] = [
        b"../evil",
        b"/etc/passwd",
        b"dir\\evil.txt",
        b"C:evil.txt",
        b"good\0evil.txt",
    ];

    for (idx, bad_name) in bad_names.iter().enumerate() {
        let zip_bytes = build_zip(&[
            ZipSpecEntry {
                name: b"SKILL.md",
                payload: basic_skill_md(),
                deflate: false,
                unix_mode: 0o100644,
                declared_uncomp_size: None,
            },
            ZipSpecEntry {
                name: bad_name,
                payload: b"boom".to_vec(),
                deflate: false,
                unix_mode: 0o100644,
                declared_uncomp_size: None,
            },
        ]);
        let zip_path = write_zip(temp.path(), &format!("bad-{idx}.zip"), &zip_bytes);
        let staging = temp.path().join(format!("stage-{idx}"));
        fs::create_dir_all(&staging).expect("staging");

        let err = extract_zip_to_staging(&zip_path, &staging)
            .expect_err("path traversal entry must be rejected");
        assert_eq!(
            err.reason.as_deref(),
            Some("skillArchivePathTraversal"),
            "case {idx} failed"
        );
        assert!(!temp.path().join("evil").exists());
    }
}

#[test]
fn rejects_unix_symlink_and_special_mode_entries_in_zip() {
    let temp = tempfile::tempdir().expect("tempdir");
    for (idx, mode) in [0o120777u32, 0o010644u32].into_iter().enumerate() {
        let zip_bytes = build_zip(&[
            ZipSpecEntry {
                name: b"SKILL.md",
                payload: basic_skill_md(),
                deflate: false,
                unix_mode: 0o100644,
                declared_uncomp_size: None,
            },
            ZipSpecEntry {
                name: b"link.txt",
                payload: b"/etc/passwd".to_vec(),
                deflate: false,
                unix_mode: mode,
                declared_uncomp_size: None,
            },
        ]);
        let zip_path = write_zip(temp.path(), &format!("sym-{idx}.zip"), &zip_bytes);
        let staging = temp.path().join(format!("stage-sym-{idx}"));
        fs::create_dir_all(&staging).expect("staging");

        let err = extract_zip_to_staging(&zip_path, &staging)
            .expect_err("symlink/special file entry must be rejected");
        assert_eq!(err.reason.as_deref(), Some("skillArchiveSymlinkNotAllowed"));
    }
}

#[test]
fn rejects_zip_bomb_exceeding_20_mib_even_with_spoofed_header_size() {
    let temp = tempfile::tempdir().expect("tempdir");
    let oversized = vec![b'A'; MAX_SKILL_ARCHIVE_BYTES + 1024];
    let zip_bytes = build_zip(&[
        ZipSpecEntry {
            name: b"SKILL.md",
            payload: basic_skill_md(),
            deflate: true,
            unix_mode: 0o100644,
            declared_uncomp_size: None,
        },
        ZipSpecEntry {
            name: b"bomb.txt",
            payload: oversized,
            deflate: true,
            unix_mode: 0o100644,
            declared_uncomp_size: Some(128),
        },
    ]);
    let zip_path = write_zip(temp.path(), "bomb.zip", &zip_bytes);
    let staging = temp.path().join("stage-bomb");
    fs::create_dir_all(&staging).expect("staging");

    let err = extract_zip_to_staging(&zip_path, &staging)
        .expect_err("zip bomb exceeding 20 MiB must be rejected");
    assert_eq!(err.reason.as_deref(), Some("skillArchiveTooLarge"));
}

#[test]
fn rejects_zip_with_more_than_500_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    let names: Vec<String> = (0..=MAX_SKILL_ARCHIVE_FILES)
        .map(|i| format!("files/f-{i:04}.txt"))
        .collect();
    let mut entries = vec![ZipSpecEntry {
        name: b"SKILL.md",
        payload: basic_skill_md(),
        deflate: false,
        unix_mode: 0o100644,
        declared_uncomp_size: None,
    }];
    for name in &names {
        entries.push(ZipSpecEntry {
            name: name.as_bytes(),
            payload: b"x".to_vec(),
            deflate: false,
            unix_mode: 0o100644,
            declared_uncomp_size: None,
        });
    }
    let zip_path = write_zip(temp.path(), "many.zip", &build_zip(&entries));
    let staging = temp.path().join("stage-many");
    fs::create_dir_all(&staging).expect("staging");

    let err = extract_zip_to_staging(&zip_path, &staging)
        .expect_err("archive with > 500 files must be rejected");
    assert_eq!(err.reason.as_deref(), Some("skillArchiveTooLarge"));
}

#[test]
fn rejects_zip_missing_root_skill_md_and_corrupted_bytes() {
    let temp = tempfile::tempdir().expect("tempdir");
    let missing_zip = build_zip(&[ZipSpecEntry {
        name: b"README.md",
        payload: b"hello".to_vec(),
        deflate: false,
        unix_mode: 0o100644,
        declared_uncomp_size: None,
    }]);
    let missing_path = write_zip(temp.path(), "missing.zip", &missing_zip);
    let staging_a = temp.path().join("stage-missing");
    fs::create_dir_all(&staging_a).expect("staging");

    let err =
        extract_zip_to_staging(&missing_path, &staging_a).expect_err("missing SKILL.md must fail");
    assert_eq!(err.reason.as_deref(), Some("skillArchiveMissingSkillMd"));

    let bad_path = write_zip(temp.path(), "corrupt.zip", b"not-a-zip-archive-at-all");
    let staging_b = temp.path().join("stage-corrupt");
    fs::create_dir_all(&staging_b).expect("staging");

    let corrupt_err =
        extract_zip_to_staging(&bad_path, &staging_b).expect_err("corrupted zip must fail");
    assert_eq!(corrupt_err.reason.as_deref(), Some("skillArchiveInvalid"));
}

#[test]
fn strips_single_wrapper_dir_and_ignores_macos_junk_with_deterministic_sha256() {
    let temp = tempfile::tempdir().expect("tempdir");
    let zip_bytes = build_zip(&[
        ZipSpecEntry {
            name: b"__MACOSX/._SKILL.md",
            payload: b"junk".to_vec(),
            deflate: false,
            unix_mode: 0o100644,
            declared_uncomp_size: None,
        },
        ZipSpecEntry {
            name: b"my-skill-pack/.DS_Store",
            payload: b"junk".to_vec(),
            deflate: false,
            unix_mode: 0o100644,
            declared_uncomp_size: None,
        },
        ZipSpecEntry {
            name: b"my-skill-pack/SKILL.md",
            payload: basic_skill_md(),
            deflate: true,
            unix_mode: 0o100644,
            declared_uncomp_size: None,
        },
        ZipSpecEntry {
            name: b"my-skill-pack/scripts/run.sh",
            payload: b"#!/bin/sh\necho ok\n".to_vec(),
            deflate: true,
            unix_mode: 0o100755,
            declared_uncomp_size: None,
        },
    ]);
    let zip_path = write_zip(temp.path(), "wrapped.zip", &zip_bytes);
    let staging = temp.path().join("stage-wrapped");
    fs::create_dir_all(&staging).expect("staging");

    let extracted = extract_zip_to_staging(&zip_path, &staging).expect("extract wrapped zip");
    assert_eq!(extracted.fallback_name.as_deref(), Some("my-skill-pack"));
    assert!(staging.join("SKILL.md").is_file());
    assert!(staging.join("scripts/run.sh").is_file());
    assert!(!staging.join("my-skill-pack").exists());
    assert!(!staging.join("__MACOSX").exists());
    assert!(!staging.join(".DS_Store").exists());

    let meta = validate_skill_root(&staging).expect("validate skill root");
    assert_eq!(meta.name, "zip-demo");
    assert_eq!(meta.summary, "Demo skill from archive");
    assert_eq!(sanitize_skill_dir_name("../My Skill! "), "my-skill");

    let sha_a = compute_skill_dir_sha256(&staging).expect("sha a");
    assert_eq!(sha_a.len(), 64);
    assert!(sha_a
        .chars()
        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));

    // .git 目录必须被忽略，不影响目录 SHA-256
    fs::create_dir_all(staging.join(".git")).expect("git dir");
    fs::write(staging.join(".git/HEAD"), b"ref: refs/heads/main\n").expect("git head");
    let sha_b = compute_skill_dir_sha256(&staging).expect("sha b");
    assert_eq!(sha_a, sha_b);
}
