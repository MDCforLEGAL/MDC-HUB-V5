//! Lua Doctor: finds and fixes Lua mistakes for the MDC HUB editor.
//!
//! Parsing is done with `full_moon` and lint rules come from `selene-lib`.
//! The same core is compiled to WebAssembly and loaded by the browser editor.

use std::collections::HashSet;
use std::sync::Mutex;

use full_moon::ast::Ast;
use selene_lib::lints::Severity;
use selene_lib::standard_library::{Field, FieldKind, StandardLibrary};
use selene_lib::{Checker, CheckerConfig};
use serde::Serialize;

/// Globals that Roblox executors and games expose. Without these, selene would
/// report every Roblox global as an undefined variable.
const ROBLOX_GLOBALS: &[&str] = &[
    "game",
    "workspace",
    "script",
    "shared",
    "Instance",
    "Enum",
    "task",
    "wait",
    "spawn",
    "delay",
    "tick",
    "time",
    "warn",
    "typeof",
    "getgenv",
    "getrenv",
    "getsenv",
    "getrawmetatable",
    "setrawmetatable",
    "setreadonly",
    "isreadonly",
    "hookfunction",
    "hookmetamethod",
    "newcclosure",
    "checkcaller",
    "islclosure",
    "iscclosure",
    "loadstring",
    "require",
    "getconnections",
    "fireclickdetector",
    "firetouchinterest",
    "sethiddenproperty",
    "gethiddenproperty",
    "setsimulationradius",
    "readfile",
    "writefile",
    "appendfile",
    "isfile",
    "isfolder",
    "listfiles",
    "makefolder",
    "delfile",
    "delfolder",
    "loadfile",
    "dofile",
    "syn",
    "identifyexecutor",
    "getexecutorname",
    "setclipboard",
    "getclipboard",
    "toclipboard",
    "mouse1click",
    "mouse1press",
    "mouse1release",
    "keypress",
    "keyrelease",
    "mousemoverel",
    "mousemoveabs",
    "http_request",
    "request",
    "Drawing",
    "UIS",
    "UserSettings",
    "Stats",
    "settings",
    "DebuggerManager",
    "gethui",
    "protectgui",
    "setfpscap",
    "queue_on_teleport",
    "decompile",
    "getscriptbytecode",
    "getloadedmodules",
    "getnilinstances",
    "getinstances",
    "getgc",
    "getreg",
    "getupvalues",
    "getconstants",
    "getproto",
    "setupvalue",
    "getnamecallmethod",
    "replaceclosure",
    "clonefunction",
    "getinfo",
    "getfunctionhash",
    "is_sirhurt_closure",
    "fluxus",
    "CoreGui",
    "StarterGui",
    "StarterPlayer",
    "ReplicatedStorage",
    "ReplicatedFirst",
    "ServerScriptService",
    "ServerStorage",
    "Lighting",
    "Players",
    "RunService",
    "Camera",
    "Vector2",
    "Vector3",
    "CFrame",
    "Color3",
    "UDim",
    "UDim2",
    "Ray",
    "Region3",
    "Rect",
    "NumberRange",
    "NumberSequence",
    "ColorSequence",
    "BrickColor",
    "TweenInfo",
    "Faces",
    "Axes",
    "PhysicalProperties",
    "Random",
    "DateTime",
    "utf8",
    "buffer",
    "os",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub code: &'static str,
    pub severity: &'static str,
    pub message: String,
    pub notes: Vec<String>,
    pub line: usize,
    pub column: usize,
    pub end_line: usize,
    pub end_column: usize,
    pub fixable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub fixed: String,
    pub changed: bool,
    pub fixed_count: usize,
    pub errors: usize,
    pub warnings: usize,
    pub diagnostics: Vec<Diagnostic>,
}

fn build_standard_library() -> StandardLibrary {
    let mut library = StandardLibrary::roblox_base();
    for name in ROBLOX_GLOBALS {
        library.globals.insert(
            (*name).to_owned(),
            Field::from_field_kind(FieldKind::Any),
        );
    }
    library
}

fn build_checker() -> Option<Checker<serde_json::Value>> {
    let library = build_standard_library();
    let config = CheckerConfig::<serde_json::Value>::default();
    Checker::new(config, library).ok()
}

fn position(source: &str, offset: usize) -> (usize, usize) {
    let mut offset = offset.min(source.len());
    while offset > 0 && !source.is_char_boundary(offset) {
        offset -= 1;
    }
    let before = &source[..offset];
    let line = before.bytes().filter(|byte| *byte == b'\n').count() + 1;
    let line_start = before.rfind('\n').map(|index| index + 1).unwrap_or(0);
    let column = source[line_start..offset].chars().count() + 1;
    (line, column)
}

fn is_ident_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// Returns the length of a Lua long bracket (`[`, zero or more `=`, `[`) at
/// `start`, if one begins there.
fn long_bracket(bytes: &[u8], start: usize) -> Option<usize> {
    if bytes.get(start) != Some(&b'[') {
        return None;
    }
    let mut index = start + 1;
    while bytes.get(index) == Some(&b'=') {
        index += 1;
    }
    if bytes.get(index) == Some(&b'[') {
        Some(index + 1 - start)
    } else {
        None
    }
}

/// Finds the end (exclusive) of a long bracket body that starts after `open_end`.
fn long_bracket_end(bytes: &[u8], open_start: usize, open_len: usize) -> usize {
    let level = open_len - 2;
    let mut index = open_start + open_len;
    while index < bytes.len() {
        if bytes[index] == b']' {
            let mut probe = index + 1;
            let mut equals = 0;
            while probe < bytes.len() && bytes[probe] == b'=' && equals < level {
                equals += 1;
                probe += 1;
            }
            if equals == level && bytes.get(probe) == Some(&b']') {
                return probe + 1;
            }
        }
        index += 1;
    }
    bytes.len()
}

/// Repairs common non-Lua operator aliases (`!=`, `&&`, `||`, unary `!`)
/// outside strings and comments so the parser can read the rest of the code.
fn fix_syntax_aliases(source: &str) -> (String, usize) {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len() + 8);
    let mut fixes = 0usize;
    let mut index = 0usize;

    while index < bytes.len() {
        let byte = bytes[index];

        // Comment: line comment or long comment.
        if byte == b'-' && bytes.get(index + 1) == Some(&b'-') {
            if let Some(open_len) = long_bracket(bytes, index + 2) {
                let end = long_bracket_end(bytes, index + 2, open_len);
                out.push_str(&source[index..end]);
                index = end;
                continue;
            }
            let end = source[index..]
                .find('\n')
                .map(|offset| index + offset)
                .unwrap_or(bytes.len());
            out.push_str(&source[index..end]);
            index = end;
            continue;
        }

        // Long string.
        if byte == b'[' {
            if let Some(open_len) = long_bracket(bytes, index) {
                let end = long_bracket_end(bytes, index, open_len);
                out.push_str(&source[index..end]);
                index = end;
                continue;
            }
        }

        // Quoted string.
        if byte == b'"' || byte == b'\'' {
            let quote = byte;
            let start = index;
            index += 1;
            while index < bytes.len() {
                let current = bytes[index];
                if current == b'\\' {
                    index += 2;
                    continue;
                }
                if current == quote {
                    index += 1;
                    break;
                }
                if current == b'\n' {
                    break;
                }
                index += 1;
            }
            let end = index.min(bytes.len());
            while end > start && !source.is_char_boundary(end) {
                index -= 1;
            }
            out.push_str(&source[start..index]);
            continue;
        }

        // Operator aliases from other languages.
        if byte == b'!' && bytes.get(index + 1) == Some(&b'=') {
            out.push_str("~=");
            fixes += 1;
            index += 2;
            continue;
        }
        if byte == b'&' && bytes.get(index + 1) == Some(&b'&') {
            if out.chars().last().is_some_and(|ch| ch.is_alphanumeric() || ch == '_') {
                out.push(' ');
            }
            out.push_str("and");
            if bytes
                .get(index + 2)
                .is_some_and(|next| is_ident_byte(*next))
            {
                out.push(' ');
            }
            fixes += 1;
            index += 2;
            continue;
        }
        if byte == b'|' && bytes.get(index + 1) == Some(&b'|') {
            if out.chars().last().is_some_and(|ch| ch.is_alphanumeric() || ch == '_') {
                out.push(' ');
            }
            out.push_str("or");
            if bytes
                .get(index + 2)
                .is_some_and(|next| is_ident_byte(*next))
            {
                out.push(' ');
            }
            fixes += 1;
            index += 2;
            continue;
        }
        if byte == b'!' {
            if out.chars().last().is_some_and(|ch| ch.is_alphanumeric() || ch == '_') {
                out.push(' ');
            }
            out.push_str("not");
            if bytes
                .get(index + 1)
                .is_some_and(|next| is_ident_byte(*next) || *next == b'(')
            {
                out.push(' ');
            }
            fixes += 1;
            index += 1;
            continue;
        }

        let ch = source[index..].chars().next().unwrap();
        out.push(ch);
        index += ch.len_utf8();
    }

    (out, fixes)
}

fn is_fixable_code(code: &str) -> bool {
    matches!(code, "unused_variable" | "unscoped_variables")
}

/// `local` can only be inserted before the first name of an assignment statement.
fn can_prepend_local(source: &str, start: usize) -> bool {
    let before = &source[..start];
    let line_start = before.rfind('\n').map(|index| index + 1).unwrap_or(0);
    let prefix = before[line_start..].trim_end();
    if prefix.is_empty() {
        return true;
    }
    let last = prefix.chars().last().unwrap();
    if matches!(last, ',' | '.' | ':') {
        return false;
    }
    if last.is_alphanumeric() || last == '_' {
        let word: String = prefix
            .chars()
            .rev()
            .take_while(|ch| ch.is_alphanumeric() || *ch == '_')
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        return matches!(word.as_str(), "do" | "then" | "else" | "repeat");
    }
    true
}

/// Lints `source` and applies all safe fixes. The returned `fixed` code can be
/// written straight back into the editor.
pub fn analyze(source: &str) -> Analysis {
    let (mut code, syntax_fixes) = fix_syntax_aliases(source);
    let mut fixed_count = 0usize;
    let mut diagnostics_out: Vec<Diagnostic> = Vec::new();
    let checker = build_checker();

    for pass in 0..10 {
        match full_moon::parse(&code) {
            Ok(ast) => {
                let (raw_diagnostics, raw_fixable) = match checker.as_ref() {
                    Some(checker) => lint_ast(checker, &ast, &code),
                    None => (Vec::new(), Vec::new()),
                };

                if raw_fixable.is_empty() || pass == 9 {
                    diagnostics_out = raw_diagnostics
                        .iter()
                        .map(|item| item.to_output(&code))
                        .collect();
                    break;
                }

                code = apply_fixable(&code, &raw_fixable);
                fixed_count += raw_fixable.len();
            }
            Err(errors) => {
                let mut parse_diagnostics = Vec::new();
                for error in errors.iter().take(3) {
                    let range = error.range();
                    let (line, column) = position(&code, range.0.bytes());
                    let (end_line, end_column) = position(&code, range.1.bytes());
                    parse_diagnostics.push(Diagnostic {
                        code: "syntax_error",
                        severity: "error",
                        message: error.error_message().trim().to_owned(),
                        notes: Vec::new(),
                        line,
                        column,
                        end_line,
                        end_column,
                        fixable: false,
                    });
                }
                diagnostics_out = parse_diagnostics;
                break;
            }
        }
    }

    let errors = diagnostics_out
        .iter()
        .filter(|item| item.severity == "error")
        .count();
    let warnings = diagnostics_out
        .iter()
        .filter(|item| item.severity == "warning")
        .count();

    Analysis {
        changed: code != source,
        fixed: code,
        fixed_count: fixed_count + syntax_fixes,
        errors,
        warnings,
        diagnostics: diagnostics_out,
    }
}

struct RawDiagnostic {
    code: &'static str,
    severity: Severity,
    message: String,
    notes: Vec<String>,
    start: usize,
    end: usize,
    fixable: bool,
}

impl RawDiagnostic {
    fn to_output(&self, source: &str) -> Diagnostic {
        let (line, column) = position(source, self.start);
        let (end_line, end_column) = position(source, self.end);
        Diagnostic {
            code: self.code,
            severity: match self.severity {
                Severity::Error => "error",
                Severity::Warning => "warning",
                Severity::Allow => "allow",
            },
            message: self.message.clone(),
            notes: self.notes.clone(),
            line,
            column,
            end_line,
            end_column,
            fixable: self.fixable,
        }
    }
}

struct RawFix {
    start: usize,
    end: usize,
    replacement: String,
}

fn lint_ast(
    checker: &Checker<serde_json::Value>,
    ast: &Ast,
    source: &str,
) -> (Vec<RawDiagnostic>, Vec<RawFix>) {
    let mut diagnostics = Vec::new();
    let mut fixes = Vec::new();
    let mut seen: HashSet<(usize, usize)> = HashSet::new();

    for result in checker.test_on(ast) {
        if result.severity == Severity::Allow || result.diagnostic.code == "invalid_lint_filter" {
            continue;
        }

        let diagnostic = &result.diagnostic;
        let start = diagnostic.primary_label.range.0 as usize;
        let end = diagnostic.primary_label.range.1 as usize;
        let fixable = is_fixable_code(diagnostic.code) && end > start && end <= source.len();
        let mut fixed_here = false;

        if fixable && source.is_char_boundary(start) && source.is_char_boundary(end) {
            let token = &source[start..end];
            if token
                .chars()
                .all(|ch| ch.is_alphanumeric() || ch == '_')
                && !token.is_empty()
            {
                let replacement = match diagnostic.code {
                    "unused_variable" if !token.starts_with('_') => Some(format!("_{token}")),
                    "unscoped_variables" if can_prepend_local(source, start) => {
                        Some(format!("local {token}"))
                    }
                    _ => None,
                };

                if let Some(replacement) = replacement {
                    if seen.insert((start, end)) {
                        fixes.push(RawFix {
                            start,
                            end,
                            replacement,
                        });
                    }
                    fixed_here = true;
                }
            }
        }

        diagnostics.push(RawDiagnostic {
            code: diagnostic.code,
            severity: result.severity,
            message: diagnostic.message.clone(),
            notes: diagnostic.notes.clone(),
            start,
            end,
            fixable: fixed_here,
        });
    }

    (diagnostics, fixes)
}

fn apply_fixable(source: &str, fixes: &[RawFix]) -> String {
    let mut ordered: Vec<&RawFix> = fixes.iter().collect();
    ordered.sort_by(|left, right| right.start.cmp(&left.start));

    let mut result = source.to_owned();
    let mut cursor = source.len() + 1;
    for fix in ordered {
        if fix.end > cursor {
            continue;
        }
        if fix.start > fix.end || fix.end > result.len() {
            continue;
        }
        if !result.is_char_boundary(fix.start) || !result.is_char_boundary(fix.end) {
            continue;
        }
        result.replace_range(fix.start..fix.end, &fix.replacement);
        cursor = fix.start;
    }
    result
}

/* ------------------------------------------------------------------ */
/* WebAssembly ABI                                                     */
/* ------------------------------------------------------------------ */

static RESULT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

/// Allocates a buffer for the JS side to write UTF-8 source code into.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Frees a buffer created by `alloc`.
///
/// # Safety
/// `pointer` and `capacity` must come from a previous `alloc` call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(pointer: *mut u8, capacity: usize) {
    if pointer.is_null() || capacity == 0 {
        return;
    }
    drop(Vec::from_raw_parts(pointer, 0, capacity));
}

/// Runs the linter on UTF-8 code stored at `pointer` with byte length `len`.
///
/// # Safety
/// `pointer` must point to at least `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn run(pointer: *const u8, len: usize) {
    let bytes = if pointer.is_null() || len == 0 {
        &[][..]
    } else {
        std::slice::from_raw_parts(pointer, len)
    };
    let source = std::str::from_utf8(bytes).unwrap_or("");
    let analysis = analyze(source);
    let json = serde_json::to_vec(&analysis).unwrap_or_else(|_| b"{}".to_vec());
    if let Ok(mut slot) = RESULT.lock() {
        *slot = json;
    }
}

/// Pointer to the latest JSON result.
#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    RESULT
        .lock()
        .map(|slot| slot.as_ptr())
        .unwrap_or(std::ptr::null())
}

/// Byte length of the latest JSON result.
#[no_mangle]
pub extern "C" fn result_len() -> usize {
    RESULT.lock().map(|slot| slot.len()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn codes(analysis: &Analysis) -> Vec<&'static str> {
        analysis.diagnostics.iter().map(|item| item.code).collect()
    }

    #[test]
    fn fixes_aliases_and_reports_clean_code() {
        let analysis = analyze("local x = 1\nif x != 2 && x || !x then\n  print(x)\nend");
        assert!(analysis.changed);
        assert!(analysis.errors == 0, "{:?}", analysis.diagnostics);
        assert!(analysis.fixed.contains("~="));
        assert!(analysis.fixed.contains(" and "));
        assert!(analysis.fixed.contains(" or "));
        assert!(analysis.fixed.contains("not"));
        assert!(full_moon::parse(&analysis.fixed).is_ok());
    }

    #[test]
    fn fixes_unused_variable() {
        let analysis = analyze("local unused = 42\nprint(\"ok\")");
        assert!(analysis.fixed.contains("local _unused = 42"));
        assert!(!codes(&analysis).contains(&"unused_variable"));
    }

    #[test]
    fn fixes_unscoped_variable() {
        let analysis = analyze("counter = 0\nprint(counter)");
        assert!(analysis.fixed.contains("local counter = 0"));
        assert!(!codes(&analysis).contains(&"unscoped_variables"));
    }

    #[test]
    fn reports_undefined_variable() {
        let analysis = analyze("print(unknownThing)");
        assert!(analysis.errors >= 1, "{:?}", analysis.diagnostics);
        assert!(codes(&analysis).contains(&"undefined_variable"));
        let diagnostic = analysis
            .diagnostics
            .iter()
            .find(|item| item.code == "undefined_variable")
            .unwrap();
        assert_eq!(diagnostic.line, 1);
        assert!(diagnostic.column > 1);
    }

    #[test]
    fn reports_syntax_error_with_position() {
        let analysis = analyze("local x = ");
        assert_eq!(analysis.errors, 1);
        assert_eq!(analysis.diagnostics[0].code, "syntax_error");
        assert_eq!(analysis.diagnostics[0].line, 1);
    }

    #[test]
    fn understands_roblox_globals_and_luau_syntax() {
        let analysis = analyze(
            "local Players = game:GetService(\"Players\")\nlocal function touch(part: Instance)\n  if part then\n    task.wait(1)\n  end\nend\ntouch(workspace.Baseplate)",
        );
        assert!(
            !codes(&analysis).contains(&"undefined_variable"),
            "{:?}",
            analysis.diagnostics
        );
    }

    #[test]
    fn ignores_strings_and_comments_for_alias_fixes() {
        let analysis = analyze("-- a != b\nlocal s = \"x && y\"\nprint(s)");
        assert!(!analysis.changed, "{:?}", analysis.fixed);
    }

    #[test]
    fn wasm_abi_roundtrip() {
        let source = b"local x = 1\nprint(x)";
        let pointer = alloc(source.len());
        assert!(!pointer.is_null());
        unsafe {
            std::ptr::copy_nonoverlapping(source.as_ptr(), pointer, source.len());
            run(pointer, source.len());
            dealloc(pointer, source.len());
        }
        let length = result_len();
        assert!(length > 0);
        let bytes = unsafe { std::slice::from_raw_parts(result_ptr(), length) };
        let parsed: Value = serde_json::from_slice(bytes).unwrap();
        assert!(parsed.get("fixed").is_some());
    }
}
