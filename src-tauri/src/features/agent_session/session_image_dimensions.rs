//! 纯 Rust 字节头探测图片宽高（不引入外部 image crate）。

pub(crate) fn probe_image_dimensions(extension: &str, bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    match extension.to_ascii_lowercase().as_str() {
        "png" => probe_png(bytes),
        "gif" => probe_gif(bytes),
        "bmp" => probe_bmp(bytes),
        "jpg" | "jpeg" => probe_jpeg(bytes),
        "webp" => probe_webp(bytes),
        "svg" => probe_svg(bytes),
        _ => (None, None),
    }
}

fn positive_dims(width: u32, height: u32) -> (Option<u32>, Option<u32>) {
    if width > 0 && height > 0 {
        (Some(width), Some(height))
    } else {
        (None, None)
    }
}

fn probe_png(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 24 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" || &bytes[12..16] != b"IHDR" {
        return (None, None);
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    positive_dims(width, height)
}

fn probe_gif(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 10 || (&bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a") {
        return (None, None);
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
    let height = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
    positive_dims(width, height)
}

fn probe_bmp(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 22 || &bytes[..2] != b"BM" {
        return (None, None);
    }
    let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if dib_size == 12 {
        let width = u16::from_le_bytes([bytes[18], bytes[19]]) as u32;
        let height = u16::from_le_bytes([bytes[20], bytes[21]]) as u32;
        return positive_dims(width, height);
    }
    if dib_size >= 40 && bytes.len() >= 26 {
        let raw_width = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
        let raw_height = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
        if raw_width <= 0 || raw_height == 0 {
            return (None, None);
        }
        return positive_dims(raw_width as u32, raw_height.unsigned_abs());
    }
    (None, None)
}

fn probe_jpeg(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return (None, None);
    }
    let mut index = 2usize;
    while index < bytes.len() {
        if bytes[index] != 0xFF {
            break;
        }
        while index < bytes.len() && bytes[index] == 0xFF {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        let marker = bytes[index];
        index += 1;
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if marker == 0x00 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if index + 2 > bytes.len() {
            break;
        }
        let segment_len = u16::from_be_bytes([bytes[index], bytes[index + 1]]) as usize;
        if segment_len < 2 || index + segment_len > bytes.len() {
            break;
        }
        let is_sof = matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        );
        if is_sof {
            if segment_len < 7 {
                return (None, None);
            }
            let height = u16::from_be_bytes([bytes[index + 3], bytes[index + 4]]) as u32;
            let width = u16::from_be_bytes([bytes[index + 5], bytes[index + 6]]) as u32;
            return positive_dims(width, height);
        }
        index += segment_len;
    }
    (None, None)
}

fn probe_webp(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    if bytes.len() < 20 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return (None, None);
    }
    match &bytes[12..16] {
        b"VP8 " => {
            if bytes.len() < 30 || bytes[23..26] != [0x9d, 0x01, 0x2a] {
                return (None, None);
            }
            let width = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            let height = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
            positive_dims(width, height)
        }
        b"VP8L" => {
            if bytes.len() < 25 || bytes[20] != 0x2f {
                return (None, None);
            }
            let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let width = (bits & 0x3FFF) + 1;
            let height = ((bits >> 14) & 0x3FFF) + 1;
            positive_dims(width, height)
        }
        b"VP8X" => {
            if bytes.len() < 30 {
                return (None, None);
            }
            let width = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]) + 1;
            let height = u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]) + 1;
            positive_dims(width, height)
        }
        _ => (None, None),
    }
}

fn probe_svg(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return (None, None);
    };
    let Some(svg_tag) = extract_svg_opening_tag(text) else {
        return (None, None);
    };
    let attr_w = extract_svg_attr(svg_tag, "width").and_then(parse_svg_length);
    let attr_h = extract_svg_attr(svg_tag, "height").and_then(parse_svg_length);
    if let (Some(w), Some(h)) = (attr_w, attr_h) {
        return positive_dims(w, h);
    }
    if let Some((vb_w, vb_h)) = extract_svg_attr(svg_tag, "viewbox").and_then(parse_svg_viewbox) {
        let w = attr_w.or(Some(vb_w));
        let h = attr_h.or(Some(vb_h));
        if let (Some(w), Some(h)) = (w, h) {
            return positive_dims(w, h);
        }
    }
    (None, None)
}

fn extract_svg_opening_tag(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    let mut index = 0usize;
    while index + 4 <= bytes.len() {
        if bytes[index] == b'<'
            && bytes[index + 1..index + 4].eq_ignore_ascii_case(b"svg")
            && (index + 4 == bytes.len()
                || bytes[index + 4].is_ascii_whitespace()
                || bytes[index + 4] == b'>')
        {
            let mut quote: Option<u8> = None;
            let mut cursor = index + 4;
            while cursor < bytes.len() {
                let byte = bytes[cursor];
                if let Some(q) = quote {
                    if byte == q {
                        quote = None;
                    }
                } else if byte == b'"' || byte == b'\'' {
                    quote = Some(byte);
                } else if byte == b'>' {
                    return text.get(index..=cursor);
                }
                cursor += 1;
            }
            return None;
        }
        index += 1;
    }
    None
}

fn extract_svg_attr<'a>(tag: &'a str, attr_name: &str) -> Option<&'a str> {
    let bytes = tag.as_bytes();
    let name_bytes = attr_name.as_bytes();
    let mut index = 0usize;
    while index + name_bytes.len() < bytes.len() {
        let preceded_by_ws = index > 0 && bytes[index - 1].is_ascii_whitespace();
        if preceded_by_ws && bytes[index..index + name_bytes.len()].eq_ignore_ascii_case(name_bytes)
        {
            let mut cursor = index + name_bytes.len();
            while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            if cursor < bytes.len() && bytes[cursor] == b'=' {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                    let quote = bytes[cursor];
                    let start = cursor + 1;
                    if let Some(rel_end) = bytes[start..].iter().position(|&b| b == quote) {
                        return tag.get(start..start + rel_end);
                    }
                }
            }
        }
        index += 1;
    }
    None
}

fn parse_svg_length(raw: &str) -> Option<u32> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let numeric = if trimmed.len() >= 2 && trimmed[trimmed.len() - 2..].eq_ignore_ascii_case("px") {
        trimmed[..trimmed.len() - 2].trim()
    } else {
        trimmed
    };
    let value: f64 = numeric.parse().ok()?;
    positive_f64_to_u32(value)
}

fn parse_svg_viewbox(raw: &str) -> Option<(u32, u32)> {
    let numbers: Vec<f64> = raw
        .split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<f64>().ok())
        .collect();
    if numbers.len() != 4 {
        return None;
    }
    let width = positive_f64_to_u32(numbers[2])?;
    let height = positive_f64_to_u32(numbers[3])?;
    Some((width, height))
}

fn positive_f64_to_u32(value: f64) -> Option<u32> {
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    let rounded = value.round();
    if rounded < 1.0 || rounded > u32::MAX as f64 {
        return None;
    }
    Some(rounded as u32)
}

#[cfg(test)]
mod tests {
    use super::probe_image_dimensions;

    #[test]
    fn probes_dimensions_across_supported_raster_and_svg_formats() {
        let png = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H',
            b'D', b'R', 0x00, 0x00, 0x01, 0x40, 0x00, 0x00, 0x00, 0xF0,
        ];
        assert_eq!(probe_image_dimensions("png", &png), (Some(320), Some(240)));

        let gif = b"GIF89a\x20\x03\x58\x02\x00";
        assert_eq!(probe_image_dimensions("gif", gif), (Some(800), Some(600)));

        let mut bmp_v3 = vec![0u8; 26];
        bmp_v3[..2].copy_from_slice(b"BM");
        bmp_v3[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp_v3[18..22].copy_from_slice(&640i32.to_le_bytes());
        bmp_v3[22..26].copy_from_slice(&(-480i32).to_le_bytes());
        assert_eq!(
            probe_image_dimensions("bmp", &bmp_v3),
            (Some(640), Some(480))
        );

        let jpeg_sof2 = [
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC2, 0x00, 0x0B, 0x08, 0x04,
            0x38, 0x07, 0x80, 0x03, 0x01, 0x11, 0x00, 0xFF, 0xD9,
        ];
        assert_eq!(
            probe_image_dimensions("jpeg", &jpeg_sof2),
            (Some(1920), Some(1080))
        );

        let mut webp_vp8 = vec![0u8; 30];
        webp_vp8[0..4].copy_from_slice(b"RIFF");
        webp_vp8[8..12].copy_from_slice(b"WEBP");
        webp_vp8[12..16].copy_from_slice(b"VP8 ");
        webp_vp8[23..26].copy_from_slice(&[0x9d, 0x01, 0x2a]);
        webp_vp8[26..28].copy_from_slice(&1280u16.to_le_bytes());
        webp_vp8[28..30].copy_from_slice(&720u16.to_le_bytes());
        assert_eq!(
            probe_image_dimensions("webp", &webp_vp8),
            (Some(1280), Some(720))
        );

        let mut webp_vp8l = vec![0u8; 25];
        webp_vp8l[0..4].copy_from_slice(b"RIFF");
        webp_vp8l[8..12].copy_from_slice(b"WEBP");
        webp_vp8l[12..16].copy_from_slice(b"VP8L");
        webp_vp8l[20] = 0x2f;
        let bits = 511u32 | (255u32 << 14);
        webp_vp8l[21..25].copy_from_slice(&bits.to_le_bytes());
        assert_eq!(
            probe_image_dimensions("webp", &webp_vp8l),
            (Some(512), Some(256))
        );

        let mut webp_vp8x = vec![0u8; 30];
        webp_vp8x[0..4].copy_from_slice(b"RIFF");
        webp_vp8x[8..12].copy_from_slice(b"WEBP");
        webp_vp8x[12..16].copy_from_slice(b"VP8X");
        let w = 1023u32.to_le_bytes();
        let h = 767u32.to_le_bytes();
        webp_vp8x[24..27].copy_from_slice(&w[..3]);
        webp_vp8x[27..30].copy_from_slice(&h[..3]);
        assert_eq!(
            probe_image_dimensions("webp", &webp_vp8x),
            (Some(1024), Some(768))
        );

        let svg_attrs = br#"<svg stroke-width="2" width="120px" height="80"></svg>"#;
        assert_eq!(
            probe_image_dimensions("svg", svg_attrs),
            (Some(120), Some(80))
        );

        let svg_viewbox = br#"<svg width="100%" viewBox="0 0 640 360"></svg>"#;
        assert_eq!(
            probe_image_dimensions("svg", svg_viewbox),
            (Some(640), Some(360))
        );
    }

    #[test]
    fn returns_none_for_malformed_or_truncated_image_headers() {
        assert_eq!(probe_image_dimensions("png", b"\x89PNG"), (None, None));
        assert_eq!(probe_image_dimensions("gif", b"GIF89a\x00"), (None, None));
        assert_eq!(probe_image_dimensions("bmp", b"BM\x00"), (None, None));
        assert_eq!(
            probe_image_dimensions("jpg", &[0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x03]),
            (None, None)
        );
        assert_eq!(
            probe_image_dimensions("webp", b"RIFF\x00\x00\x00\x00WEBP"),
            (None, None)
        );
        assert_eq!(
            probe_image_dimensions("svg", b"<svg viewBox=\"0 0 -10 20\"></svg>"),
            (None, None)
        );
        assert_eq!(probe_image_dimensions("ico", &[0, 0, 1, 0]), (None, None));
    }
}
