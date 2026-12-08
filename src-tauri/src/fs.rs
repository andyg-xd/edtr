use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};

const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FileMeta {
    pub eol: Eol,
    #[serde(rename = "hadBom")]
    pub had_bom: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct LoadedFile {
    pub text: String,
    pub meta: FileMeta,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct FolderEntry {
    pub name: String,
    pub path: String,
}

#[derive(Debug, PartialEq)]
pub enum DecodeError {
    NotUtf8,
    LooksBinary,
}

/// Decode raw file bytes into an editor-ready `\n`-normalized string + the
/// metadata needed to reproduce the original bytes on save.
pub fn decode(bytes: &[u8]) -> Result<LoadedFile, DecodeError> {
    // A NUL byte is the cheap, reliable "this is binary" signal.
    if bytes.contains(&0) {
        return Err(DecodeError::LooksBinary);
    }
    let (had_bom, rest) = if bytes.starts_with(&UTF8_BOM) {
        (true, &bytes[UTF8_BOM.len()..])
    } else {
        (false, bytes)
    };
    let raw = std::str::from_utf8(rest).map_err(|_| DecodeError::NotUtf8)?;
    // EOL style is decided by the first CRLF we see; lone CRs are left as
    // content (not treated as line breaks) so they survive the round trip.
    let eol = if raw.contains("\r\n") { Eol::Crlf } else { Eol::Lf };
    let text = raw.replace("\r\n", "\n");
    Ok(LoadedFile {
        text,
        meta: FileMeta { eol, had_bom },
    })
}

/// Re-serialize editor text (always `\n`-separated) back to the original
/// byte conventions: re-apply CRLF if that's what the file used, re-prepend
/// the BOM if it had one.
///
/// Consistent files (all-LF or all-CRLF) round-trip byte-for-byte. A *mixed*
/// file (CRLF classification but containing a bare LF) normalizes to the
/// dominant ending — CodeMirror stores text as `\n` only, so per-line ending
/// variation cannot survive an edit. This is a documented limitation, not a
/// guarantee (see Task 10 carry-forward debt).
pub fn encode(text: &str, meta: FileMeta) -> Vec<u8> {
    let body = match meta.eol {
        Eol::Lf => text.to_string(),
        Eol::Crlf => text.replace('\n', "\r\n"),
    };
    let mut out = Vec::with_capacity(body.len() + UTF8_BOM.len());
    if meta.had_bom {
        out.extend_from_slice(&UTF8_BOM);
    }
    out.extend_from_slice(body.as_bytes());
    out
}

// ---------------------------------------------------------------------------
// Tauri commands — thin wrappers over decode/encode with on-disk atomic write.
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn read_text_file(path: String) -> Result<LoadedFile, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Could not read file: {e}"))?;
    decode(&bytes).map_err(|e| match e {
        DecodeError::LooksBinary => {
            "This looks like a binary file — Edtr edits text files only.".to_string()
        }
        DecodeError::NotUtf8 => "Edtr supports UTF-8 text files only.".to_string(),
    })
}

#[tauri::command]
pub fn write_text_file_atomic(path: String, text: String, meta: FileMeta) -> Result<(), String> {
    let bytes = encode(&text, meta);
    // Through a symlink, replace the file it points at, not the link itself.
    let target = resolve_target(Path::new(&path));
    let dir = target
        .parent()
        .ok_or_else(|| "Invalid file path (no parent directory)".to_string())?;

    // Write to a temp file in the SAME directory, flush to disk, then rename
    // over the original — an atomic replace that can't leave a half-written file.
    // Asking for 0o666 lets the umask decide, so a new file gets the same
    // permissions as any other new file rather than tempfile's owner-only 0o600.
    let mut tmp = tempfile::Builder::new()
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o666))
        .tempfile_in(dir)
        .map_err(|e| format!("Could not create temp file: {e}"))?;
    tmp.write_all(&bytes)
        .map_err(|e| format!("Could not write file: {e}"))?;
    tmp.as_file()
        .sync_all()
        .map_err(|e| format!("Could not flush file: {e}"))?;
    if target.exists() {
        copy_metadata(&target, tmp.path());
    }
    tmp.persist(&target)
        .map_err(|e| format!("Could not save file: {e}"))?;
    Ok(())
}

/// The file a save should replace: a symlink's target, or the path itself when
/// it does not resolve (a new file, or a link whose target is gone).
fn resolve_target(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(target_os = "macos")]
mod copyfile_ffi {
    use std::ffi::{c_char, c_int, c_void};
    // <copyfile.h>. Not COPYFILE_STAT: it would also copy the old modification
    // time, and a save must read as just modified.
    pub const COPYFILE_ACL: u32 = 1 << 0;
    pub const COPYFILE_XATTR: u32 = 1 << 2;
    extern "C" {
        pub fn copyfile(from: *const c_char, to: *const c_char, state: *mut c_void, flags: u32) -> c_int;
    }
}

/// Give the replacement file the original's permissions, extended attributes
/// (Finder tags and comments) and access list. Best effort: the content is
/// what a save is for, so a failure here never fails the save.
fn copy_metadata(from: &Path, to: &Path) {
    if let Ok(meta) = std::fs::metadata(from) {
        let _ = std::fs::set_permissions(to, meta.permissions());
    }
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        if let (Ok(f), Ok(t)) = (CString::new(from.as_os_str().as_bytes()), CString::new(to.as_os_str().as_bytes())) {
            // SAFETY: both are valid NUL-terminated paths for the duration of
            // the call, and a null state is documented as allowed.
            unsafe {
                copyfile_ffi::copyfile(f.as_ptr(), t.as_ptr(), std::ptr::null_mut(), copyfile_ffi::COPYFILE_ACL | copyfile_ffi::COPYFILE_XATTR);
            }
        }
    }
}

/// Extensions Edtr lists in a folder sidebar (frozen design spec §6). NOT `txt`.
const EDITABLE_EXTS: [&str; 4] = ["md", "markdown", "html", "htm"];

/// List a folder's editable files, non-recursively, sorted case-insensitively
/// by name. Directories, non-editable files, and unreadable entries are skipped.
#[tauri::command]
pub fn read_folder(path: String) -> Result<Vec<FolderEntry>, String> {
    let dir = std::fs::read_dir(&path).map_err(|e| format!("Could not read folder: {e}"))?;
    let mut entries: Vec<FolderEntry> = Vec::new();
    for entry in dir.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let editable = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| EDITABLE_EXTS.contains(&e.to_lowercase().as_str()))
            .unwrap_or(false);
        if !editable {
            continue;
        }
        entries.push(FolderEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: p.to_string_lossy().to_string(),
        });
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(entries)
}

/// True if `path` currently exists on disk. Used by the reload path to tell a
/// genuine deletion (→ the 'deleted' banner) from a present-but-unreadable file
/// (→ a distinct notice), without brittle error-string matching (5f, D10c).
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// decode → encode must reproduce the original bytes exactly.
    fn roundtrip(original: &[u8]) -> Vec<u8> {
        let loaded = decode(original).expect("should decode");
        encode(&loaded.text, loaded.meta)
    }

    #[test]
    fn lf_with_trailing_newline_roundtrips() {
        let original = b"# Title\n\nBody line\n";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn lf_without_trailing_newline_roundtrips() {
        let original = b"no trailing newline";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn crlf_with_trailing_roundtrips() {
        let original = b"line one\r\nline two\r\n";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn crlf_without_trailing_roundtrips() {
        let original = b"a\r\nb";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn bom_is_preserved() {
        let original = b"\xEF\xBB\xBF# Title\n";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn lone_cr_is_preserved_as_content() {
        // A consistent-CRLF file containing a lone CR (the `\r` after `a`).
        // The lone CR is never a line break, so it survives the round trip.
        // NOTE: a *mixed* file (CRLF + a bare LF, e.g. b"a\rb\r\nc\n") is
        // intentionally NOT round-tripped byte-for-byte — see the encode()
        // doc comment and the mixed-EOL carry-forward note in Task 10.
        let original = b"a\rb\r\nc\r\n";
        assert_eq!(roundtrip(original), original);
    }

    #[test]
    fn decode_detects_crlf_and_normalizes() {
        let loaded = decode(b"a\r\nb\r\n").unwrap();
        assert_eq!(loaded.meta.eol, Eol::Crlf);
        assert_eq!(loaded.text, "a\nb\n");
    }

    #[test]
    fn decode_strips_and_flags_bom() {
        let loaded = decode(b"\xEF\xBB\xBFhi").unwrap();
        assert!(loaded.meta.had_bom);
        assert_eq!(loaded.text, "hi");
    }

    #[test]
    fn decode_rejects_binary_null_byte() {
        assert_eq!(decode(b"a\0b"), Err(DecodeError::LooksBinary));
    }

    #[test]
    fn decode_rejects_invalid_utf8() {
        assert_eq!(decode(&[0xFF, 0xFE]), Err(DecodeError::NotUtf8));
    }

    // -------------------------------------------------------------------------
    // Task 3: Integration tests — on-disk round-trip via the real Tauri commands
    // -------------------------------------------------------------------------

    #[test]
    fn write_atomic_then_disk_bytes_match_original() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.md");
        let original: &[u8] = b"x\r\ny\r\n";
        std::fs::write(&path, original).unwrap();

        let path_str = path.to_string_lossy().to_string();
        let loaded = read_text_file(path_str.clone()).expect("read");
        write_text_file_atomic(path_str, loaded.text, loaded.meta).expect("write");

        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[test]
    fn write_atomic_leaves_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        std::fs::write(&path, b"hello\n").unwrap();
        let path_str = path.to_string_lossy().to_string();
        let loaded = read_text_file(path_str.clone()).unwrap();
        write_text_file_atomic(path_str, loaded.text, loaded.meta).unwrap();

        let mut entries: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name())
            .collect();
        entries.sort();
        assert_eq!(entries, vec![std::ffi::OsString::from("note.md")]);
    }

    #[test]
    fn read_text_file_refuses_binary() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("blob.bin");
        std::fs::write(&path, b"a\0b").unwrap();
        let err = read_text_file(path.to_string_lossy().to_string()).unwrap_err();
        assert!(err.contains("binary"));
    }

    // -------------------------------------------------------------------------
    // Phase 5b-ii: read_folder
    // -------------------------------------------------------------------------

    #[test]
    fn read_folder_returns_only_editable_sorted() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["Zeta.markdown", "a.md", "B.html", "c.txt", "d.png", "notes.htm", "Report.MD"] {
            std::fs::write(dir.path().join(name), b"x").unwrap();
        }
        // A directory whose name WOULD pass the extension filter — must still be
        // excluded by the is_file() gate (not merely by the extension check).
        std::fs::create_dir(dir.path().join("notdoc.md")).unwrap();
        let entries = read_folder(dir.path().to_string_lossy().to_string()).unwrap();
        let names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
        // Editable only (.txt/.png excluded); UPPERCASE .MD extension included
        // (case-insensitive ext match); the notdoc.md DIRECTORY excluded;
        // case-insensitive sort by name.
        assert_eq!(names, vec!["a.md", "B.html", "notes.htm", "Report.MD", "Zeta.markdown"]);
        assert!(!names.iter().any(|n| n == "notdoc.md"));
        // Paths are absolute (inside the temp dir).
        assert!(entries[0].path.ends_with("a.md"));
    }

    #[test]
    fn read_folder_empty_when_no_editable_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("photo.png"), b"x").unwrap();
        std::fs::write(dir.path().join("data.json"), b"x").unwrap();
        let entries = read_folder(dir.path().to_string_lossy().to_string()).unwrap();
        assert!(entries.is_empty());
    }

    #[test]
    fn read_folder_errors_on_missing_dir() {
        let err = read_folder("/no/such/folder/here".to_string()).unwrap_err();
        assert!(err.contains("Could not read folder"));
    }

    // -------------------------------------------------------------------------
    // A save keeps the file's own metadata: permissions, extended attributes,
    // and a symlink stays a symlink. The content is written exactly as before.
    // -------------------------------------------------------------------------

    #[cfg(target_os = "macos")]
    mod keeps_metadata {
        use super::super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};
        use std::path::Path;
        use std::process::Command;

        const LF: FileMeta = FileMeta { eol: Eol::Lf, had_bom: false };

        fn save(path: &Path, text: &str) {
            write_text_file_atomic(path.to_string_lossy().to_string(), text.to_string(), LF).expect("save");
        }
        fn mode(path: &Path) -> u32 {
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777
        }
        fn xattr_get(path: &Path, name: &str) -> Option<String> {
            let out = Command::new("xattr").args(["-p", name]).arg(path).output().unwrap();
            out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
        }
        fn xattr_set(path: &Path, name: &str, value: &str) {
            assert!(Command::new("xattr").args(["-w", name, value]).arg(path).status().unwrap().success());
        }
        fn temp_leftovers(dir: &Path) -> usize {
            std::fs::read_dir(dir).unwrap().filter(|e| {
                let n = e.as_ref().unwrap().file_name().to_string_lossy().to_string();
                n.starts_with(".tmp")
            }).count()
        }

        #[test]
        fn save_keeps_the_files_permissions() {
            for m in [0o644, 0o640, 0o755] {
                let dir = tempfile::tempdir().unwrap();
                let path = dir.path().join("note.md");
                std::fs::write(&path, b"before\n").unwrap();
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(m)).unwrap();
                save(&path, "after\n");
                assert_eq!(std::fs::read(&path).unwrap(), b"after\n");
                assert_eq!(mode(&path), m, "mode {m:o} kept");
            }
        }

        #[test]
        fn save_keeps_a_read_only_file_read_only() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            std::fs::write(&path, b"before\n").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o444)).unwrap();
            save(&path, "after\n");
            assert_eq!(std::fs::read(&path).unwrap(), b"after\n");
            assert_eq!(mode(&path), 0o444);
        }

        #[test]
        fn save_as_a_new_file_gets_the_default_permissions() {
            let dir = tempfile::tempdir().unwrap();
            let probe = dir.path().join("probe");
            std::fs::File::create(&probe).unwrap();
            let default = mode(&probe);
            let path = dir.path().join("new.md");
            save(&path, "fresh\n");
            assert_eq!(mode(&path), default, "same as any newly created file");
            assert_ne!(mode(&path), 0o600, "not owner-only, unless this machine's default is");
        }

        #[test]
        fn save_keeps_extended_attributes() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            std::fs::write(&path, b"before\n").unwrap();
            xattr_set(&path, "com.edtr.test", "kept");
            let tags = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><array><string>Red\n6</string></array></plist>";
            xattr_set(&path, "com.apple.metadata:_kMDItemUserTags", tags);
            let tags_before = xattr_get(&path, "com.apple.metadata:_kMDItemUserTags");
            save(&path, "after\n");
            assert_eq!(xattr_get(&path, "com.edtr.test").as_deref(), Some("kept"));
            assert_eq!(xattr_get(&path, "com.apple.metadata:_kMDItemUserTags"), tags_before);
        }

        #[test]
        fn save_through_a_symlink_writes_the_real_file() {
            let a = tempfile::tempdir().unwrap();
            let b = tempfile::tempdir().unwrap();
            let real = a.path().join("real.md");
            let link = b.path().join("link.md");
            std::fs::write(&real, b"before\n").unwrap();
            symlink(&real, &link).unwrap();
            save(&link, "after\n");
            assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "still a link");
            assert_eq!(std::fs::read(&real).unwrap(), b"after\n");
            assert_eq!(temp_leftovers(a.path()) + temp_leftovers(b.path()), 0);
        }

        #[test]
        fn save_through_a_dangling_symlink_still_saves() {
            let dir = tempfile::tempdir().unwrap();
            let link = dir.path().join("link.md");
            symlink(dir.path().join("gone.md"), &link).unwrap();
            save(&link, "after\n");
            assert_eq!(std::fs::read(&link).unwrap(), b"after\n");
        }

        #[test]
        fn save_does_not_backdate_the_file() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("note.md");
            std::fs::write(&path, b"before\n").unwrap();
            let year_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(365 * 24 * 3600);
            std::fs::File::options().write(true).open(&path).unwrap().set_modified(year_ago).unwrap();
            save(&path, "after\n");
            let age = std::fs::metadata(&path).unwrap().modified().unwrap().elapsed().unwrap_or_default();
            assert!(age < std::time::Duration::from_secs(60), "modified just now, not a year ago");
        }
    }
}
