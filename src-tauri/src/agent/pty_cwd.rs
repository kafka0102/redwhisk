#[cfg(any(target_os = "macos", test))]
fn parse_cstr_utf8(all_bytes: &[u8]) -> Option<String> {
    let len = all_bytes
        .iter()
        .position(|&b| b == 0)
        .unwrap_or(all_bytes.len());
    let path = std::str::from_utf8(&all_bytes[..len]).ok()?;
    if path.is_empty() {
        None
    } else {
        Some(path.to_string())
    }
}

/// 读取指定 PID 的当前工作目录。best-effort：失败返回 `None`。
pub(crate) fn read_cwd_for_pid(pid: i32) -> Option<String> {
    if pid <= 0 {
        return None;
    }

    #[cfg(target_os = "macos")]
    {
        let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
        let expected = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDVNODEPATHINFO,
                0,
                (&mut info as *mut libc::proc_vnodepathinfo).cast::<libc::c_void>(),
                expected,
            )
        };
        if written != expected {
            return None;
        }
        let raw = &info.pvi_cdir.vip_path;
        let all_bytes: &[u8] = unsafe {
            std::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), std::mem::size_of_val(raw))
        };
        parse_cstr_utf8(all_bytes)
    }

    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/{pid}/cwd"))
            .ok()
            .and_then(|path| path.to_str().map(|s| s.to_string()))
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_cstr_utf8, read_cwd_for_pid};

    #[test]
    fn parse_cstr_utf8_handles_nul_unterminated_empty_and_invalid_utf8() {
        assert_eq!(
            parse_cstr_utf8(b"/tmp/app\0ignored"),
            Some("/tmp/app".to_string())
        );
        assert_eq!(parse_cstr_utf8(b"/tmp/full"), Some("/tmp/full".to_string()));
        assert_eq!(parse_cstr_utf8(b"\0/tmp"), None);
        assert_eq!(parse_cstr_utf8(b""), None);
        assert_eq!(parse_cstr_utf8(&[0xff, 0xfe, 0]), None);
    }

    #[test]
    fn read_cwd_for_pid_rejects_non_positive_pids() {
        assert_eq!(read_cwd_for_pid(0), None);
        assert_eq!(read_cwd_for_pid(-1), None);
    }

    #[test]
    fn read_cwd_for_pid_returns_current_process_cwd() {
        let pid = std::process::id() as i32;
        let actual = read_cwd_for_pid(pid).expect("current process cwd should be readable");
        let expected = std::env::current_dir().expect("current_dir");
        let actual_canonical = std::fs::canonicalize(&actual).expect("canonicalize actual");
        let expected_canonical = std::fs::canonicalize(&expected).expect("canonicalize expected");
        assert_eq!(actual_canonical, expected_canonical);
    }

    #[test]
    fn read_cwd_for_pid_returns_none_for_unknown_pid() {
        assert_eq!(read_cwd_for_pid(i32::MAX), None);
    }
}
