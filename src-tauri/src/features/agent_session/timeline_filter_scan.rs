//! Zero-allocation JSON byte scanner for timeline envelope filtering.

const MAX_SCAN_DEPTH: usize = 24;

#[derive(Default)]
pub(super) struct LineEventMeta<'a> {
    pub(super) event_type: Option<&'a [u8]>,
    pub(super) item_type: Option<&'a [u8]>,
    pub(super) subagent_id: Option<&'a [u8]>,
}

pub(super) fn scan_line_event_meta(line: &[u8]) -> Option<LineEventMeta<'_>> {
    let mut scan = ByteScan {
        bytes: line,
        pos: 0,
    };
    let mut meta = LineEventMeta::default();
    walk_object(&mut scan, 0, |scan, key| {
        if key != b"event" {
            return skip_value(scan, 1);
        }
        walk_object(scan, 1, |scan, ek| match ek {
            b"type" => {
                meta.event_type = read_plain_string(scan);
                Some(())
            }
            b"item" => walk_object(scan, 2, |scan, ik| match ik {
                b"type" => {
                    meta.item_type = read_plain_string(scan);
                    Some(())
                }
                b"subagentId" => {
                    meta.subagent_id = read_non_empty_opt_string(scan)?;
                    Some(())
                }
                _ => skip_value(scan, 3),
            }),
            _ => skip_value(scan, 2),
        })
    })?;
    scan.skip_ws();
    (scan.pos == scan.bytes.len()).then_some(meta)
}

struct ByteScan<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> ByteScan<'a> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }
    fn next(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }
    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }
    fn skip_string(&mut self) -> Option<&'a [u8]> {
        if self.next()? != b'"' {
            return None;
        }
        let start = self.pos;
        while let Some(b) = self.next() {
            match b {
                b'\\' => {
                    self.next()?;
                }
                b'"' => return Some(&self.bytes[start..self.pos - 1]),
                _ => {}
            }
        }
        None
    }
}

fn walk_object<'a>(
    scan: &mut ByteScan<'a>,
    depth: usize,
    mut on_field: impl FnMut(&mut ByteScan<'a>, &'a [u8]) -> Option<()>,
) -> Option<()> {
    if depth > MAX_SCAN_DEPTH {
        return None;
    }
    scan.skip_ws();
    if scan.next()? != b'{' {
        return None;
    }
    loop {
        scan.skip_ws();
        match scan.peek()? {
            b'}' => {
                scan.next();
                return Some(());
            }
            b',' => {
                scan.next();
            }
            b'"' => {
                let key = scan.skip_string()?;
                scan.skip_ws();
                if scan.next()? != b':' {
                    return None;
                }
                on_field(scan, key)?;
            }
            _ => return None,
        }
    }
}

fn read_plain_string<'a>(scan: &mut ByteScan<'a>) -> Option<&'a [u8]> {
    scan.skip_ws();
    let raw = scan.skip_string()?;
    (!raw.contains(&b'\\')).then_some(raw)
}

fn read_non_empty_opt_string<'a>(scan: &mut ByteScan<'a>) -> Option<Option<&'a [u8]>> {
    scan.skip_ws();
    if scan.bytes[scan.pos..].starts_with(b"null") {
        scan.pos += 4;
        return Some(None);
    }
    let raw = scan.skip_string()?;
    let trimmed = raw
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|s| {
            let e = raw
                .iter()
                .rposition(|b| !b.is_ascii_whitespace())
                .map_or(s, |i| i + 1);
            &raw[s..e]
        })
        .filter(|slice| !slice.is_empty());
    Some(trimmed)
}

fn skip_value(scan: &mut ByteScan<'_>, depth: usize) -> Option<()> {
    if depth > MAX_SCAN_DEPTH {
        return None;
    }
    scan.skip_ws();
    match scan.peek()? {
        b'"' => scan.skip_string().map(|_| ()),
        b'{' => walk_object(scan, depth, |s, _| skip_value(s, depth + 1)),
        b'[' => {
            scan.next();
            loop {
                scan.skip_ws();
                match scan.peek()? {
                    b']' => {
                        scan.next();
                        return Some(());
                    }
                    b',' => {
                        scan.next();
                    }
                    _ => skip_value(scan, depth + 1)?,
                }
            }
        }
        b't' => consume(scan, b"true"),
        b'f' => consume(scan, b"false"),
        b'n' => consume(scan, b"null"),
        b'-' | b'0'..=b'9' => {
            while matches!(
                scan.peek(),
                Some(b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
            ) {
                scan.next();
            }
            Some(())
        }
        _ => None,
    }
}

fn consume(scan: &mut ByteScan<'_>, lit: &[u8]) -> Option<()> {
    scan.bytes[scan.pos..]
        .starts_with(lit)
        .then(|| scan.pos += lit.len())
}
