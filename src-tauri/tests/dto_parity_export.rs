//! DTO parity 导出器：解析 src/types/*.rs，导出归一化签名 JSON。
//! 由 dto-parity 前端测试消费。零生产依赖（syn 仅 dev-dep）。
//!
//! 签名 schema：
//! ```json
//! {
//!   "structs": { "<RustStructName>": { "fields": { "<camelCaseFieldName>": "required"|"optional" } } },
//!   "enums":   { "<RustEnumName>":   { "rename": "camelCase"|"snake_case"|"SCREAMING_SNAKE_CASE",
//!                                       "variants": ["<serialized variant string>"] } }
//! }
//! ```

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use syn::punctuated::Punctuated;
use syn::{Item, ItemEnum, ItemStruct, Token};

/// 归一化签名（序列化为 rust-dto-signatures.json）。
#[derive(serde::Serialize, serde::Deserialize, PartialEq, Debug)]
struct DtoSignatures {
    structs: BTreeMap<String, StructSig>,
    enums: BTreeMap<String, EnumSig>,
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq, Debug)]
struct StructSig {
    fields: BTreeMap<String, FieldOptionality>,
}

struct RawStruct {
    fields: BTreeMap<String, FieldOptionality>,
    flatten_into: Vec<FlattenTarget>,
}

struct FlattenTarget {
    field_name: String,
    type_name: String,
}

#[derive(Clone, serde::Serialize, serde::Deserialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum FieldOptionality {
    Required,
    Optional,
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq, Debug)]
struct EnumSig {
    rename: String,
    variants: Vec<String>,
}

// ---------------------------------------------------------------------------
// serde 属性解析（rename_all / per-field rename / default / skip / Option）
// ---------------------------------------------------------------------------

/// 从 struct/enum 的 `#[serde(...)]` 属性取 `rename_all` 值。
fn extract_rename_all(attrs: &[syn::Attribute]) -> Option<String> {
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        let mut hit: Option<String> = None;
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("rename_all") {
                let value = meta.value()?;
                let s: syn::LitStr = value.parse()?;
                hit = Some(s.value());
            }
            Ok(())
        });
        if hit.is_some() {
            return hit;
        }
    }
    None
}

/// 字段是否被 serde skip（不跨边界）。
fn is_skipped(attrs: &[syn::Attribute]) -> bool {
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        let mut hit = false;
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("skip")
                || meta.path.is_ident("skip_serializing")
                || meta.path.is_ident("skip_deserializing")
            {
                hit = true;
            }
            Ok(())
        });
        if hit {
            return true;
        }
    }
    false
}

fn field_has_default(attrs: &[syn::Attribute]) -> bool {
    let mut hit = false;
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("default") {
                hit = true;
            }
            Ok(())
        });
    }
    hit
}

/// 字段是否带 `#[serde(skip_serializing_if = "...")]`。
///
/// 这是判断「序列化时键是否可能缺失」的唯一可靠信号：
/// - `Option<T>` 单独存在时 serde 仍会序列化为 `null`（键始终存在）；
/// - `Vec<T>` 单独存在时始终序列化为数组（哪怕是空）；
/// - 只有 `skip_serializing_if` 让 serde 在条件成立时省略键，TS 端才能用 `field?: ...`。
fn field_has_skip_serializing_if(attrs: &[syn::Attribute]) -> bool {
    let mut hit = false;
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("skip_serializing_if") {
                // 取一下 value 以推进解析；具体函数名不影响判定。
                let _ = meta.value()?;
                hit = true;
            }
            Ok(())
        });
    }
    hit
}

fn is_option(ty: &syn::Type) -> bool {
    let syn::Type::Path(tp) = ty else {
        return false;
    };
    tp.path
        .segments
        .last()
        .map(|s| s.ident == "Option")
        .unwrap_or(false)
}

/// per-field `#[serde(rename = "...")]`，若存在返回其值。
fn field_rename(attrs: &[syn::Attribute]) -> Option<String> {
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        let mut out: Option<String> = None;
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("rename") {
                let value = meta.value()?;
                let s: syn::LitStr = value.parse()?;
                out = Some(s.value());
            }
            Ok(())
        });
        if out.is_some() {
            return out;
        }
    }
    None
}

/// struct/enum 是否 derive 了 `Serialize` 或 `Deserialize`（跨边界 DTO 标识）。
fn derives_serde(attrs: &[syn::Attribute]) -> bool {
    for attr in attrs.iter().filter(|a| a.path().is_ident("derive")) {
        if let Ok(list) = attr.meta.require_list() {
            if let Ok(paths) =
                list.parse_args_with(Punctuated::<syn::Path, Token![,]>::parse_terminated)
            {
                for p in paths {
                    if p.is_ident("Serialize") || p.is_ident("Deserialize") {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// struct 是否仅 derive `Deserialize`（无 Serialize）。
///
/// Deserialize-only 表示「输入 DTO」：前端写、后端读。
/// 这类结构体在 wire 上由发送方（前端）决定键是否存在：
/// - `Option<T>`：键可以缺失（serde 反序列化 None）；
/// - `#[serde(default)]`：键可以缺失（用默认值填充）。
/// 因此对 Deserialize-only struct，Option<T> / default 字段都标记为 optional，
/// 与前端 TS 习惯用 `field?: ...` 一致。
fn is_deserialize_only(attrs: &[syn::Attribute]) -> bool {
    let mut has_ser = false;
    let mut has_de = false;
    for attr in attrs.iter().filter(|a| a.path().is_ident("derive")) {
        if let Ok(list) = attr.meta.require_list() {
            if let Ok(paths) =
                list.parse_args_with(Punctuated::<syn::Path, Token![,]>::parse_terminated)
            {
                for p in paths {
                    if p.is_ident("Serialize") {
                        has_ser = true;
                    } else if p.is_ident("Deserialize") {
                        has_de = true;
                    }
                }
            }
        }
    }
    has_de && !has_ser
}

// ---------------------------------------------------------------------------
// rename_all 文本转换
// ---------------------------------------------------------------------------

fn to_camel_case(snake: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for (i, ch) in snake.chars().enumerate() {
        if ch == '_' {
            upper = true;
        } else if upper {
            out.extend(ch.to_uppercase());
            upper = false;
        } else if i == 0 {
            out.extend(ch.to_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

fn pascal_to_snake(name: &str) -> String {
    let mut out = String::new();
    for (i, ch) in name.chars().enumerate() {
        if ch.is_uppercase() && i != 0 {
            out.push('_');
        }
        out.extend(ch.to_lowercase());
    }
    out
}

fn apply_enum_rename(variant_ident: &str, rename_all: &str) -> String {
    match rename_all {
        "snake_case" => pascal_to_snake(variant_ident),
        "SCREAMING_SNAKE_CASE" => pascal_to_snake(variant_ident).to_uppercase(),
        "camelCase" => {
            let s = pascal_to_snake(variant_ident);
            to_camel_case(&s)
        }
        _ => variant_ident.to_string(),
    }
}

// ---------------------------------------------------------------------------
// 主解析
// ---------------------------------------------------------------------------

fn parse_struct(item: &ItemStruct) -> Option<(String, RawStruct)> {
    if !derives_serde(&item.attrs) {
        return None;
    }
    let rename_all = extract_rename_all(&item.attrs);
    // Deserialize-only 表示「输入 DTO」（前端写、后端读）。这类结构体的 Option<T> /
    // #[serde(default)] 字段在 wire 上键可以缺失，对应 TS 习惯的 `field?: ...`。
    // 否则按序列化语义判定（skip_serializing_if 是唯一可选信号）。
    let is_input_dto = is_deserialize_only(&item.attrs);
    let mut fields: BTreeMap<String, FieldOptionality> = BTreeMap::new();
    let mut flatten_into = Vec::new();
    if let syn::Fields::Named(named) = &item.fields {
        for f in &named.named {
            if is_skipped(&f.attrs) {
                continue;
            }
            let raw = f.ident.as_ref().unwrap().to_string();
            let name = field_name(&f.attrs, &raw, rename_all.as_deref());
            if is_flatten(&f.attrs) {
                if let Some(type_name) = path_ident(&f.ty) {
                    flatten_into.push(FlattenTarget {
                        field_name: name,
                        type_name,
                    });
                    continue;
                }
            }
            // 「键在序列化时是否可能缺失」唯一信号是 skip_serializing_if：
            // - `Option<T>` 无 skip：serde 始终写出键（值为 null）→ required
            // - `Vec<T>` 无 skip：始终写出键（值可能为空数组）→ required
            // - 任何类型 + skip_serializing_if：键可能缺失 → optional
            // `#[serde(default)]` 只影响反序列化，不影响序列化输出，不计入。
            //
            // 例外：Deserialize-only（输入 DTO）的 Option<T> / default 字段在 wire 上
            // 由发送方决定键是否存在，前端 TS 用 `field?: ...` 表达，标记为 optional。
            let optional = if is_input_dto {
                field_has_skip_serializing_if(&f.attrs)
                    || is_option(&f.ty)
                    || field_has_default(&f.attrs)
            } else {
                field_has_skip_serializing_if(&f.attrs)
            };
            fields.insert(
                name,
                if optional {
                    FieldOptionality::Optional
                } else {
                    FieldOptionality::Required
                },
            );
        }
    }
    Some((
        item.ident.to_string(),
        RawStruct {
            fields,
            flatten_into,
        },
    ))
}

fn parse_enum(item: &ItemEnum) -> Option<(String, EnumSig)> {
    if !derives_serde(&item.attrs) {
        return None;
    }
    // serde 无 rename_all 时默认用变体名原样（Rust enum 变体惯例为 PascalCase），
    // 不能 fallback 到 camelCase，否则会误转未来漏标 rename_all 的 enum。
    let rename_all = extract_rename_all(&item.attrs).unwrap_or_else(|| "PascalCase".into());
    let variants = item
        .variants
        .iter()
        .map(|v| {
            let ident = v.ident.to_string();
            // per-variant #[serde(rename = "...")] 优先；否则按 enum rename_all 转换。
            // 与 serde 运行时语义一致：变体 rename 覆盖 enum 级 rename_all
            // （例如 OpenCode 在 snake_case 下默认是 "open_code"，加 rename 后应为 "opencode"）。
            field_rename(&v.attrs).unwrap_or_else(|| apply_enum_rename(&ident, &rename_all))
        })
        .collect();
    Some((
        item.ident.to_string(),
        EnumSig {
            rename: rename_all,
            variants,
        },
    ))
}

fn collect_signatures() -> DtoSignatures {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/types");
    let mut raw_structs = BTreeMap::new();
    let mut enums = BTreeMap::new();
    for entry in fs::read_dir(&dir).expect("read types dir") {
        let path = entry.expect("dir entry").path();
        if path.extension().and_then(|s| s.to_str()) != Some("rs") {
            continue;
        }
        let src = fs::read_to_string(&path).expect("read type file");
        let file = syn::parse_file(&src).expect("parse file");
        for item in file.items {
            match item {
                Item::Struct(s) => {
                    if let Some((name, raw)) = parse_struct(&s) {
                        raw_structs.insert(name, raw);
                    }
                }
                Item::Enum(e) => {
                    if let Some((name, sig)) = parse_enum(&e) {
                        enums.insert(name, sig);
                    }
                }
                _ => {}
            }
        }
    }
    DtoSignatures {
        structs: expand_flattened_structs(&raw_structs),
        enums,
    }
}

fn field_name(attrs: &[syn::Attribute], raw: &str, rename_all: Option<&str>) -> String {
    field_rename(attrs).unwrap_or_else(|| match rename_all {
        Some("camelCase") => to_camel_case(raw),
        _ => raw.to_string(),
    })
}

fn is_flatten(attrs: &[syn::Attribute]) -> bool {
    let mut hit = false;
    for attr in attrs.iter().filter(|attr| attr.path().is_ident("serde")) {
        let _ = attr.parse_nested_meta(|meta| {
            if meta.path.is_ident("flatten") {
                hit = true;
            }
            Ok(())
        });
    }
    hit
}

fn path_ident(ty: &syn::Type) -> Option<String> {
    let syn::Type::Path(path) = ty else {
        return None;
    };
    path.path
        .segments
        .last()
        .map(|segment| segment.ident.to_string())
}

fn expand_flattened_structs(
    raw_structs: &BTreeMap<String, RawStruct>,
) -> BTreeMap<String, StructSig> {
    raw_structs
        .keys()
        .map(|name| {
            (
                name.clone(),
                StructSig {
                    fields: expanded_fields(name, raw_structs, &mut Vec::new()),
                },
            )
        })
        .collect()
}

fn expanded_fields(
    name: &str,
    raw_structs: &BTreeMap<String, RawStruct>,
    stack: &mut Vec<String>,
) -> BTreeMap<String, FieldOptionality> {
    if stack.iter().any(|seen| seen == name) {
        return BTreeMap::new();
    }
    let Some(raw) = raw_structs.get(name) else {
        return BTreeMap::new();
    };
    stack.push(name.to_string());
    let mut fields = raw.fields.clone();
    for target in &raw.flatten_into {
        if raw_structs.contains_key(&target.type_name) {
            for (field, optionality) in expanded_fields(&target.type_name, raw_structs, stack) {
                fields.entry(field).or_insert(optionality);
            }
        } else {
            fields
                .entry(target.field_name.clone())
                .or_insert(FieldOptionality::Required);
        }
    }
    stack.pop();
    fields
}

fn snapshot_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../src/shared/commands/__parity__/rust-dto-signatures.json")
}

/// 只列出类型名和字段名，避免把整份 JSON 打进失败输出。
fn signature_mismatches(snapshot: &DtoSignatures, code: &DtoSignatures) -> Vec<String> {
    let mut mismatches = Vec::new();
    for (name, sig) in &code.structs {
        match snapshot.structs.get(name) {
            None => mismatches.push(format!("struct {name}: 快照缺少")),
            Some(prev) => {
                for (field, opt) in &sig.fields {
                    match prev.fields.get(field) {
                        None => mismatches.push(format!("{name}.{field}: 快照缺少 ({opt:?})")),
                        Some(prev_opt) if prev_opt != opt => mismatches
                            .push(format!("{name}.{field}: 快照={prev_opt:?} 代码={opt:?}")),
                        _ => {}
                    }
                }
                for field in prev.fields.keys() {
                    if !sig.fields.contains_key(field) {
                        mismatches.push(format!("{name}.{field}: 代码缺少"));
                    }
                }
            }
        }
    }
    for name in snapshot.structs.keys() {
        if !code.structs.contains_key(name) {
            mismatches.push(format!("struct {name}: 代码缺少"));
        }
    }
    for (name, sig) in &code.enums {
        match snapshot.enums.get(name) {
            None => mismatches.push(format!("enum {name}: 快照缺少")),
            Some(prev) => {
                if prev.rename != sig.rename {
                    mismatches.push(format!(
                        "enum {name}: rename 快照={} 代码={}",
                        prev.rename, sig.rename
                    ));
                }
                for variant in &sig.variants {
                    if !prev.variants.contains(variant) {
                        mismatches.push(format!("enum {name}: 快照缺少变体 {variant}"));
                    }
                }
                for variant in &prev.variants {
                    if !sig.variants.contains(variant) {
                        mismatches.push(format!("enum {name}: 代码缺少变体 {variant}"));
                    }
                }
            }
        }
    }
    for name in snapshot.enums.keys() {
        if !code.enums.contains_key(name) {
            mismatches.push(format!("enum {name}: 代码缺少"));
        }
    }
    mismatches
}

#[test]
fn export_dto_signatures_matches_snapshot() {
    let sigs = collect_signatures();
    // 关键类型存在性断言（驱动实现正确）
    let project = sigs
        .structs
        .get("ProjectSummary")
        .expect("ProjectSummary 存在");
    assert_eq!(project.fields.get("id"), Some(&FieldOptionality::Required));
    // ProjectSummary.code_workspaces 是 `Vec<CodeWorkspaceRoot>` 带 `#[serde(default)]`
    // 但无 `skip_serializing_if` —— 序列化时键始终存在（值为数组，可能为空）。
    // 按序列化语义判定为 required（前端 TS 须配 `codeWorkspaces: ...` 才能对齐）。
    assert_eq!(
        project.fields.get("codeWorkspaces"),
        Some(&FieldOptionality::Required)
    );
    assert!(sigs.enums.contains_key("ProjectWorktreeLocation"));
    assert!(sigs.enums.contains_key("CommandErrorCode"));

    // AgentType 的 OpenCode 变体经 #[serde(rename = "opencode")] 与 DB/migration 值对齐；
    // parity 收集器须尊重变体级 rename，不能只按 enum rename_all 误推成 "open_code"。
    let agent_type = sigs.enums.get("AgentType").expect("AgentType 存在");
    assert_eq!(
        agent_type.variants,
        vec![
            "codex".to_string(),
            "claude".to_string(),
            "opencode".to_string(),
            "grok".to_string(),
            "deepseek".to_string(),
            "antigravity".to_string(),
        ]
    );

    let board_record = sigs
        .structs
        .get("IssueBoardRecord")
        .expect("IssueBoardRecord 存在");
    assert_eq!(
        board_record.fields.get("pullRequestUrl"),
        Some(&FieldOptionality::Required)
    );
    assert_eq!(
        board_record.fields.get("title"),
        Some(&FieldOptionality::Required)
    );
    assert!(!board_record.fields.contains_key("issue"));
    let error_detail = sigs.structs.get("ErrorDetail").expect("ErrorDetail 存在");
    assert_eq!(
        error_detail.fields.get("values"),
        Some(&FieldOptionality::Required)
    );

    let out = snapshot_path();
    if std::env::var("UPDATE_DTO_SNAPSHOT").ok().as_deref() == Some("1") {
        fs::create_dir_all(out.parent().unwrap()).unwrap();
        let json = serde_json::to_string_pretty(&sigs).unwrap();
        fs::write(&out, format!("{json}\n")).unwrap();
        return;
    }

    let raw = fs::read_to_string(&out).expect("read dto snapshot");
    let snapshot: DtoSignatures = serde_json::from_str(&raw).expect("parse dto snapshot");
    let mismatches = signature_mismatches(&snapshot, &sigs);
    assert!(
        mismatches.is_empty(),
        "DTO 快照与代码不一致（{} 处）。需要更新时设置 UPDATE_DTO_SNAPSHOT=1 后重跑本测试。\n{}",
        mismatches.len(),
        mismatches.join("\n")
    );
}
