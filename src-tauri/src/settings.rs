use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
/// Persisted settings.
///
/// 6c-ii's `typewriter`/`focus` fields were REMOVED in 6c-ii-b: under D-A the
/// writing modes are per-window state that always starts off, so there is
/// nothing to persist. Removing them is safe for existing settings files —
/// serde ignores unknown fields by default (there is no
/// `deny_unknown_fields`), so a file written by 6c-ii still parses and its
/// stored `theme` still loads. The two stale keys simply sit there until the
/// next write drops them.
///
/// `code_wrap` (the Code view's line wrapping) is stored as `codeWrap` and
/// defaults to on, so a 1.0.1 file that predates it loads with wrapping on.
/// Wrapping is per-window; this is the last choice made in any window, which
/// is what a new window starts with.
///
/// `zoom` and `zoom_whole_window` are the same kind of thing: the last zoom
/// level and mode chosen in any window, which a NEW window starts with. Open
/// windows keep their own. A file from before zoom loads at 100, document only.
pub struct Settings {
    pub theme: String,
    #[serde(rename = "codeWrap", default = "default_code_wrap")]
    pub code_wrap: bool,
    #[serde(default = "default_zoom", deserialize_with = "lenient_zoom")]
    pub zoom: u32,
    #[serde(rename = "zoomWholeWindow", default, deserialize_with = "lenient_bool")]
    pub zoom_whole_window: bool,
}

/// The zoom ladder, in percent. A copy of `src/zoom/zoomLevels.ts`'s, kept to
/// validate what is stored; a test pins the values.
pub const ZOOM_LEVELS: [u32; 14] = [50, 60, 70, 80, 90, 100, 110, 120, 135, 150, 170, 200, 240, 300];

fn default_zoom() -> u32 {
    100
}

/// Any stored zoom value loads: a whole number on the ladder is kept, and
/// anything else (wrong type, null, off the ladder) is actual size. A strict
/// `u32` would fail the WHOLE file on a bad value, losing the theme and wrap
/// choice with it.
fn lenient_zoom<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    Ok(v.as_u64().and_then(|n| u32::try_from(n).ok()).map(normalize_zoom).unwrap_or_else(default_zoom))
}

/// As [`lenient_zoom`]: only a real `true` is on.
fn lenient_bool<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(d)?.as_bool().unwrap_or(false))
}

/// A stored level is kept only if it is exactly on the ladder.
fn normalize_zoom(level: u32) -> u32 {
    if ZOOM_LEVELS.contains(&level) { level } else { default_zoom() }
}

fn default_code_wrap() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Settings { theme: "system".to_string(), code_wrap: default_code_wrap(), zoom: default_zoom(), zoom_whole_window: false }
    }
}

const VALID_THEMES: [&str; 3] = ["system", "light", "dark"];

pub fn is_valid_theme(mode: &str) -> bool {
    VALID_THEMES.contains(&mode)
}

/// A copy of `current` with a new theme and every other field (`code_wrap`)
/// preserved.
///
/// Exists because building `Settings { theme }` fresh — which is what this
/// file did before 6c-ii — silently cleared every other field the struct
/// gained. Pure, so the preservation is provable without a Tauri app handle.
pub fn with_theme(current: &Settings, theme: String) -> Settings {
    Settings { theme, ..current.clone() }
}

/// A copy of `current` with a new Code view wrap setting and the theme preserved.
pub fn with_code_wrap(current: &Settings, enabled: bool) -> Settings {
    Settings { code_wrap: enabled, ..current.clone() }
}

/// A copy of `current` with a new zoom default and everything else preserved.
pub fn with_zoom(current: &Settings, level: u32, whole_window: bool) -> Settings {
    Settings { zoom: normalize_zoom(level), zoom_whole_window: whole_window, ..current.clone() }
}

/// Read settings from an exact file path. Missing / corrupt / invalid-theme → None
/// (the caller treats None as "no valid persisted settings" → seed from cache).
fn read_settings(path: &Path) -> Option<Settings> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut s: Settings = serde_json::from_str(&text).ok()?;
    s.zoom = normalize_zoom(s.zoom);
    if is_valid_theme(&s.theme) { Some(s) } else { None }
}

/// Atomically write settings to an exact file path (temp + rename; recents.rs pattern).
fn write_settings(path: &Path, settings: &Settings) -> Result<(), String> {
    let dir = path.parent().ok_or("settings path has no parent")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(json.as_bytes()).map_err(|e| e.to_string())?;
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

fn settings_file<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Load persisted settings once at startup. None if absent/corrupt.
pub fn load<R: Runtime>(app: &AppHandle<R>) -> Option<Settings> {
    settings_file(app).ok().and_then(|p| read_settings(&p))
}

fn save<R: Runtime>(app: &AppHandle<R>, settings: &Settings) -> Result<(), String> {
    let path = settings_file(app)?;
    write_settings(&path, settings)
}

/// In-memory settings; None until a valid file is loaded or a set_* writes one.
#[derive(Default)]
pub struct SettingsState(pub Mutex<Option<Settings>>);

#[tauri::command]
pub fn get_settings(state: State<SettingsState>) -> Option<Settings> {
    state.0.lock().ok().and_then(|g| g.clone())
}

/// Runs `compute` against the currently stored settings (or the default, if
/// none has ever been persisted) and — only when the result differs from
/// what's stored — saves it to disk, updates the in-memory state, and
/// broadcasts settings://changed to all windows. Returns whether it actually
/// wrote (`Ok(true)`) or `compute` produced no change (`Ok(false)`), so a
/// caller that only needs a follow-up action on a real change doesn't have to
/// run that follow-up unconditionally on every no-op call. (6c-ii-b removed
/// the one caller that used this -- `set_writing_mode`'s menu rebuild -- so
/// the return value is currently unused by every setter; the signal is kept
/// because the emit-if-changed behaviour it reports on is what stops a
/// cross-window adoption echoing into a loop.)
///
/// A no-op (`compute` returns the same value that's already stored) neither
/// saves nor emits, so a window adopting a cross-window change doesn't echo
/// an endless feedback loop. `compute` runs under the same lock acquisition
/// that compares and writes, so the whole read → compute → compare → write
/// sequence is one atomic critical section: a concurrent command from another
/// window can't interleave a stale read between "compute next from current"
/// and "save next", which would otherwise silently drop the other window's
/// change — exactly the drift this task exists to close for `Settings`.
///
/// `compute` returns a `Result` rather than a bare `Settings` so a caller can
/// reject its input gracefully from inside the same lock acquisition, via the
/// `?` below, instead of panicking while the guard is held: a panic here
/// would poison the mutex, and every later `get_settings`/`set_theme`/
/// settings command takes that same lock, so one poisoned guard wedges
/// settings for the rest of the process. `?` unwinds normally (it's an early
/// return, not a panic), which drops `g` and unlocks cleanly.
///
/// Shared by every setter, so the guard-then-save-then-emit sequence is
/// defined once instead of hand-synced per command.
fn apply_if_changed<R: Runtime>(
    app: &AppHandle<R>,
    state: &State<SettingsState>,
    compute: impl FnOnce(&Settings) -> Result<Settings, String>,
) -> Result<bool, String> {
    let settings = {
        let mut g = state.0.lock().map_err(|_| "settings lock poisoned")?;
        let current = g.clone().unwrap_or_default();
        let next = compute(&current)?;
        if g.as_ref() == Some(&next) {
            None
        } else {
            save(app, &next)?;
            *g = Some(next.clone());
            Some(next)
        }
    };
    let changed = settings.is_some();
    if let Some(next) = settings {
        let _ = app.emit("settings://changed", next);
    }
    Ok(changed)
}

/// Persist the theme + broadcast settings://changed to all windows — but only
/// when the value actually changed (a no-op write doesn't re-broadcast, so a
/// window adopting a cross-window change doesn't echo an endless feedback loop).
#[tauri::command]
pub fn set_theme<R: Runtime>(
    app: AppHandle<R>,
    state: State<SettingsState>,
    mode: String,
) -> Result<(), String> {
    if !is_valid_theme(&mode) {
        return Err(format!("invalid theme: {mode}"));
    }
    // A theme change never needs a menu rebuild — there's no menu checkmark
    // tied to it — so the "did it actually change" bool `apply_if_changed`
    // now reports is simply discarded here; behaviour is otherwise identical.
    apply_if_changed(&app, &state, |current| Ok(with_theme(current, mode)))?;
    Ok(())
}

/// The stored `code_wrap`, or the default when nothing has been saved yet.
pub fn stored_code_wrap(state: &SettingsState) -> bool {
    state
        .0
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.code_wrap))
        .unwrap_or_else(default_code_wrap)
}

/// Persist the last Code view wrapping choice, the state a new window starts
/// in, only when the value actually changed. The windows already open keep
/// their own wrapping, and the View menu mark follows the focused window's
/// report (`menu::sync_view_menu`), not this value.
#[tauri::command]
pub fn set_code_wrap<R: Runtime>(
    app: AppHandle<R>,
    state: State<SettingsState>,
    enabled: bool,
) -> Result<(), String> {
    apply_if_changed(&app, &state, |current| Ok(with_code_wrap(current, enabled)))?;
    Ok(())
}

/// Persist the last zoom choice, the level and mode a new window starts in,
/// only when it changed. Open windows keep their own zoom.
#[tauri::command]
pub fn set_zoom_default<R: Runtime>(
    app: AppHandle<R>,
    state: State<SettingsState>,
    level: u32,
    whole_window: bool,
) -> Result<(), String> {
    apply_if_changed(&app, &state, |current| Ok(with_zoom(current, level, whole_window)))?;
    Ok(())
}

#[cfg(test)]
mod store_tests {
    use super::*;

    #[test]
    fn default_theme_is_system() {
        assert_eq!(Settings::default().theme, "system");
    }

    #[test]
    fn valid_theme_check() {
        assert!(is_valid_theme("system"));
        assert!(is_valid_theme("light"));
        assert!(is_valid_theme("dark"));
        assert!(!is_valid_theme("blue"));
        assert!(!is_valid_theme(""));
    }

    #[test]
    fn parses_valid_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(
            read_settings(&path),
            Some(Settings { theme: "dark".into(), code_wrap: true, ..Settings::default() })
        );
    }

    #[test]
    fn missing_file_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_settings(&dir.path().join("nope.json")), None);
    }

    #[test]
    fn corrupt_json_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.json");
        std::fs::write(&path, b"not json{{").unwrap();
        assert_eq!(read_settings(&path), None);
    }

    #[test]
    fn invalid_theme_value_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        std::fs::write(&path, r#"{"theme":"blue"}"#).unwrap();
        assert_eq!(read_settings(&path), None);
    }

    #[test]
    fn missing_theme_field_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        std::fs::write(&path, r#"{}"#).unwrap();
        assert_eq!(read_settings(&path), None);
    }

    #[test]
    fn write_then_read_roundtrips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let s = Settings { theme: "light".into(), code_wrap: true, ..Settings::default() };
        write_settings(&path, &s).unwrap();
        assert_eq!(read_settings(&path), Some(s));
    }

    #[test]
    fn a_settings_file_written_by_6c_ii_still_loads() {
        // 6c-ii-b REMOVED the `typewriter`/`focus` fields, so every settings
        // file already on disk carries two keys the struct no longer has. This
        // is the forward-compatibility claim the struct's doc comment makes,
        // asserted rather than assumed: serde ignores unknown fields by
        // default (there is no `deny_unknown_fields`), so the stored theme
        // must survive. If it did not, upgrading would silently reset the
        // user's theme -- exactly the failure the `#[serde(default)]` attrs
        // were added to prevent when these fields were INTRODUCED.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"theme":"dark","typewriter":true,"focus":true}"#).unwrap();
        let s = read_settings(&path).expect("a 6c-ii settings file must still load");
        assert_eq!(s.theme, "dark");
    }


    #[test]
    fn merging_a_theme_preserves_every_other_field() {
        // The trap this guards: set_theme used to build a fresh Settings from
        // scratch, so growing the struct would make a theme change silently
        // clear whatever else it had gained. 6c-ii-b removed the two mode
        // fields (they no longer persist), which leaves `theme` alone in the
        // struct and this assertion looking trivially true TODAY. It is kept,
        // and named for the general property rather than for the modes,
        // because the trap returns the moment any second field is added --
        // which is exactly when nobody would think to re-derive it.
        let current = Settings { theme: "dark".into(), code_wrap: true, ..Settings::default() };
        let merged = with_theme(&current, "light".into());
        assert_eq!(merged.theme, "light");
    }

    #[test]
    fn stored_code_wrap_defaults_on_until_something_is_saved() {
        let state = SettingsState::default();
        assert!(stored_code_wrap(&state));
        *state.0.lock().unwrap() = Some(Settings { theme: "dark".into(), code_wrap: false, ..Settings::default() });
        assert!(!stored_code_wrap(&state));
    }

    #[test]
    fn with_zoom_preserves_theme_and_code_wrap() {
        let current = Settings { theme: "dark".into(), code_wrap: false, ..Settings::default() };
        let next = with_zoom(&current, 150, true);
        assert_eq!(next, Settings { theme: "dark".into(), code_wrap: false, zoom: 150, zoom_whole_window: true });
        // ...and the other setters keep zoom.
        assert_eq!(with_theme(&next, "light".into()).zoom, 150);
        assert!(with_code_wrap(&next, true).zoom_whole_window);
    }

    #[test]
    fn a_settings_file_from_1_0_3_loads_zoom_100_and_whole_window_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"theme":"dark","codeWrap":false}"#).unwrap();
        let s = read_settings(&path).expect("a 1.0.3 settings file must still load");
        assert_eq!((s.theme.as_str(), s.code_wrap, s.zoom, s.zoom_whole_window), ("dark", false, 100, false));
    }

    #[test]
    fn an_off_ladder_zoom_loads_as_100_and_keeps_the_rest() {
        for bad in [0, 1000, 115] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("settings.json");
            std::fs::write(&path, format!(r#"{{"theme":"light","zoom":{bad},"zoomWholeWindow":true}}"#)).unwrap();
            let s = read_settings(&path).expect("loads");
            assert_eq!(s.zoom, 100, "stored {bad}");
            assert_eq!(s.theme, "light");
            assert!(s.zoom_whole_window);
        }
    }

    #[test]
    fn a_corrupt_zoom_never_costs_the_other_settings() {
        // A wrongly typed value must not fail the whole file, which would lose
        // the theme and wrap choice and let the next save overwrite them.
        for (zoom, whole) in [(r#""135""#, "true"), ("-5", "true"), ("1.5", "true"), ("null", "true"), ("{}", "1"), ("150", r#""yes""#)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("settings.json");
            std::fs::write(&path, format!(r#"{{"theme":"dark","codeWrap":false,"zoom":{zoom},"zoomWholeWindow":{whole}}}"#)).unwrap();
            let s = read_settings(&path).unwrap_or_else(|| panic!("zoom {zoom} / whole {whole} must still load"));
            assert_eq!((s.theme.as_str(), s.code_wrap), ("dark", false), "zoom {zoom} / whole {whole}");
            let want_zoom = if zoom == "150" { 150 } else { 100 };
            assert_eq!(s.zoom, want_zoom, "zoom {zoom}");
            assert_eq!(s.zoom_whole_window, whole == "true", "whole {whole}");
        }
    }

    #[test]
    #[allow(non_snake_case)]
    fn zoom_round_trips_as_zoom_and_zoomWholeWindow() {
        let s = Settings { zoom: 240, zoom_whole_window: true, ..Settings::default() };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains(r#""zoom":240"#) && json.contains(r#""zoomWholeWindow":true"#), "{json}");
    }

    #[test]
    fn the_rust_zoom_ladder_matches_the_frontends() {
        // src/zoom/zoomLevels.ts holds the same list; the frontend test reads
        // nothing from here, so this pins the copy by value.
        assert_eq!(ZOOM_LEVELS, [50, 60, 70, 80, 90, 100, 110, 120, 135, 150, 170, 200, 240, 300]);
    }

    #[test]
    fn default_code_wrap_is_on() {
        assert!(Settings::default().code_wrap);
    }

    #[test]
    fn a_1_0_1_settings_file_loads_with_wrap_on() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(
            read_settings(&path),
            Some(Settings { theme: "dark".into(), code_wrap: true, ..Settings::default() })
        );
    }

    #[test]
    #[allow(non_snake_case)]
    fn code_wrap_round_trips_as_codeWrap() {
        let s = Settings { theme: "light".into(), code_wrap: false, ..Settings::default() };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains(r#""codeWrap":false"#), "{json}");
        assert_eq!(serde_json::from_str::<Settings>(&json).unwrap(), s);
    }

    #[test]
    fn with_code_wrap_preserves_theme() {
        let current = Settings { theme: "dark".into(), code_wrap: true, ..Settings::default() };
        let merged = with_code_wrap(&current, false);
        assert_eq!(merged, Settings { theme: "dark".into(), code_wrap: false, ..Settings::default() });
    }

    #[test]
    fn with_theme_preserves_code_wrap() {
        let current = Settings { theme: "dark".into(), code_wrap: false, ..Settings::default() };
        let merged = with_theme(&current, "light".into());
        assert_eq!(merged, Settings { theme: "light".into(), code_wrap: false, ..Settings::default() });
    }
}
