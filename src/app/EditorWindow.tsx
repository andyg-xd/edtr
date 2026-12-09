import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Node as PMNode } from 'prosemirror-model';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from '@tauri-apps/api/core';
import { WindowChrome } from './WindowChrome';
import { CloseGuard } from './CloseGuard';
import { OverwriteGuard } from './OverwriteGuard';
import { Sidebar } from './Sidebar';
import { FolderSidebar } from './FolderSidebar';
import { SidebarShell, shownSidebarMode } from './SidebarShell';
import { OutlinePanel } from '../outline/OutlinePanel';
import type { OutlineEntry } from '../outline/types';
import type { SidebarMode } from './SidebarShell';
import { useSidebarOpen } from './sidebarOpenState';
import { useMenuAndCloseGuard } from './MenuBridge';
import { quitVoteFor } from './quitVote';
import { DocumentView, type DocumentViewHandle } from './DocumentView';
import { exportAsHtml, exportAsPdf } from '../export/exportController';
import { toLive } from '../views/ViewSync';
import { resolveExportAsset } from '../export/exportResolve';
import { exportTitle } from '../export/exportTitle';
import { ReloadBanner } from './ReloadBanner';
import { runMenuHistory } from '../undo/menuHistory';
import { pickFiles, pickFolder, pickSavePath, openInNewWindow, takePendingOpen, takeLaunchOpen, saveSession, readFolder, readSession, routeOpenPayload, registerOpenPath, releaseOpenPath } from '../files/fileController';
import { openPayload, docToShow } from '../files/openRouting';
import { basename } from '../files/fileTypes';
import { recordRecent } from '../files/recents';
import { useTheme } from '../settings/useTheme';
import { useWindowZoom } from '../zoom/useWindowZoom';
import { useCodeWrap } from '../settings/useCodeWrap';
import { useWindowWritingModes } from '../settings/useWindowWritingModes';
import { useOpenDocuments } from './useOpenDocuments';
import { docIsDirty, windowIsDirty, type OpenDoc, type ViewMode } from '../files/openDocuments';
import { isEmptyWindow, type OpenPayload } from '../files/openPayload';
import { classifyPath } from '../files/pathKind';
import type { FolderEntry } from '../files/folder';
import { readFile, writeFile, pathExists } from '../files/fileIo';
import { watchPath, unwatchPath, watcherAvailable } from '../files/fileWatch';
import { decideReloadState, type ReloadState } from '../files/reloadDecision';

type FolderView = { path: string; entries: FolderEntry[] };

type PendingIntent =
  | { kind: 'close-window' }
  | { kind: 'close-doc'; id: string }
  | { kind: 'quit' }
  | null;

/** Directory portion of a path (everything before the last '/'). */
function dirOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

export function EditorWindow() {
  const docs = useOpenDocuments();
  const active = docs.active;
  const [error, setError] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<{ label: string; onClick: () => void } | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [pendingIntent, setPendingIntent] = useState<PendingIntent>(null);
  const [activeDirty, setActiveDirty] = useState(false);
  const [activeLiveAvailable, setActiveLiveAvailable] = useState(false);
  const [folderView, setFolderView] = useState<FolderView | null>(null);
  const [watcherUnavailable, setWatcherUnavailable] = useState(false);
  const watcherAvailableRef = useRef(true);
  // A failed durable theme write is surfaced rather than swallowed. It is not
  // fatal — the theme applies for this session — but staying silent cost the
  // user their choice at the next launch with no explanation, because Rust
  // broadcasts a correction only when the stored value actually changes.
  // Phase 5f's pattern: a feature-disabling failure reaches the user through
  // the existing notice.
  const { mode: themeMode, effective: themeEffective, setMode: setThemeMode } = useTheme(
    useCallback(() => {
      setInfoNotice('Your theme choice could not be saved. It will apply until you quit Edtr.');
    }, []),
  );
  const { codeWrap, toggleCodeWrap, syncWrapMenu, reportLiveWrap } = useCodeWrap(
    useCallback(() => {
      setInfoNotice('Your line-wrapping choice could not be saved. It applies to this window, but new windows will not start with it.');
    }, []),
  );
  const zoom = useWindowZoom(
    useCallback(() => {
      setInfoNotice('Your zoom choice could not be saved. It applies to this window, but new windows will not start with it.');
    }, []),
  );
  const { modes: writingModes, setMode: setWritingMode, toggleMode: toggleWritingMode } = useWindowWritingModes();
  const viewRef = useRef<DocumentViewHandle>(null);
  // Per-doc reload-banner state + a per-doc remount nonce. The nonce forces the
  // active DocumentView to remount after a reload so Code + Live re-derive from
  // the freshly-adopted session text.
  const [reloadState, setReloadState] = useState<Record<string, ReloadState>>({});
  const [reloadNonce, setReloadNonce] = useState<Record<string, number>>({});
  // A save waiting on the person: the file changed elsewhere since this window
  // last read or wrote it (`saveSession`). Resolved by the OverwriteGuard.
  const [overwritePrompt, setOverwritePrompt] = useState<{ path: string; resolve: (ok: boolean) => void } | null>(null);
  // Fresh view of the store for the empty-dep fs://changed listener + reload.
  const docsRef = useRef(docs.state);
  docsRef.current = docs.state;
  // The active doc's id + dirty flag, mirrored into refs so the empty-dep
  // listener sees current values (the active doc's Live edits may be unflushed,
  // so its session.isDirty() lags — activeDirty is the authoritative signal).
  const activeIdRef = useRef<string | null>(active?.id ?? null);
  activeIdRef.current = active?.id ?? null;
  const activeDirtyRef = useRef(activeDirty);
  activeDirtyRef.current = activeDirty;
  // The file paths this window currently has the OS watcher subscribed to.
  const watchedRef = useRef<Set<string>>(new Set());

  // Flush the active doc's pending Live edits into its session before it goes
  // inactive (switch/open). false = a serializer throw aborted it.
  const flushActive = useCallback((): boolean => {
    if (active && active.viewMode === 'live' && activeLiveAvailable && viewRef.current) {
      return viewRef.current.flushToSource();
    }
    return true;
  }, [active, activeLiveAvailable]);

  // Single writer for the error banner: an error always resets the action, so a
  // stale "Save As…" button never attaches to an unrelated (open/reload) error.
  const showError = useCallback((message: string | null, action: { label: string; onClick: () => void } | null = null) => {
    setError(message);
    setErrorAction(action);
  }, []);

  // File → Export (6c-iii). Lives here, beside save, because exporting is a
  // file operation: it flushes exactly like a save, then hands a pure input
  // to `exportController` for the dialog + atomic write.
  const handleExport = useCallback(async (kind: 'html' | 'pdf') => {
    if (!active) return;
    const session = active.session;
    const format = session.format;

    // Live edits have to reach the source first: `buildExport` reads the
    // session's text for HTML and re-derives the Markdown projection from it,
    // so an unflushed edit would export the document as it was BEFORE the
    // edit. Same call `saveDoc` makes, and it raises its own banner on a
    // serializer throw -- hence the bare early return.
    if (!flushActive()) return;

    const path = session.path ?? null;
    const title = exportTitle(path);

    // Derived from the SOURCE, not from the Live view's doc: the source is
    // this app's single source of truth, and the live doc is only kept
    // current while Live view is showing -- exporting from Code view would
    // otherwise ship a stale projection, or none at all.
    let pmDoc: PMNode | null = null;
    if (format === 'markdown') {
      const projected = toLive(session.text, path);
      if (!projected.ok) {
        showError("Edtr couldn't build an export from this document. Try again from Code view, or fix the part that won't convert.");
        return;
      }
      pmDoc = projected.doc;
    }

    const input = {
      format,
      doc: pmDoc,
      source: session.text,
      title,
      resolve: (src: string) => resolveExportAsset(src, path),
    };

    // Everything above this line is shared between the two kinds deliberately:
    // a PDF is the same built document as an HTML export, just handed to the
    // print panel instead of written to disk. Two paths here would be two
    // chances for them to disagree about what the document is.
    try {
      if (kind === 'pdf') {
        const { failures } = await exportAsPdf(input);
        if (failures.length > 0) {
          setInfoNotice('Some images could not be embedded and still point at their original files.');
        }
        return;
      }
      const result = await exportAsHtml(input, `${title}.html`);
      if (result.status === 'written' && result.failures.length > 0) {
        setInfoNotice('Some images could not be embedded and still point at their original files.');
      }
    } catch (e) {
      showError(`Edtr couldn't export this document. ${String(e)}`);
    }
  }, [active, flushActive, showError]);

  // Reset the active-status flags whenever the active doc changes wholesale.
  const resetActiveFlags = useCallback(() => {
    setError(null);
    setErrorAction(null);
    setInfoNotice(null);
    setActiveDirty(false);
    setActiveLiveAvailable(false);
  }, []);

  // Load a payload INTO THIS (empty) window. No guard/clear — an empty window
  // has nothing to lose. Used to fill the launch window and on-mount for a
  // spawned window.
  const applyPayload = useCallback(async (payload: OpenPayload) => {
    try {
      if (payload.kind === 'files') {
        const sessions = await Promise.all(payload.paths.map((p) => readSession(p)));
        for (const s of sessions) docs.open(s);
        // Recents is a convenience: a failed write just means this item won't
        // appear in Open Recent — deliberately non-fatal, not surfaced (5f D11).
        for (const p of payload.paths) recordRecent({ kind: 'file', path: p }).catch(() => {});
      } else {
        const entries = await readFolder(payload.path);
        setFolderView({ path: payload.path, entries });
        recordRecent({ kind: 'folder', path: payload.path }).catch(() => {});
      }
      resetActiveFlags();
    } catch (e) {
      showError(`Could not open: ${String(e)}`);
    }
  }, [docs, resetActiveFlags, showError]);

  const appliedRef = useRef(false);
  // On mount: if this window was spawned with a payload, load it once. A useRef
  // latch (not a local cancelled flag) so React StrictMode's double-invoke can't
  // drop the payload — take_pending_open pops server-side, so only one call wins.
  useEffect(() => {
    takePendingOpen()
      .then((payload) => payload ?? takeLaunchOpen())
      .then((payload) => {
        if (!appliedRef.current && payload) {
          appliedRef.current = true;
          applyPayload(payload);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Window-level: dropping a DOCUMENT file opens it in a new window. Image
  // drops fall through to DocumentView's per-doc insert listener (disjoint by
  // extension), so the two never double-handle the same file.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview().onDragDropEvent(async (e) => {
      if (e.payload.type !== 'drop') return;
      const docPaths = e.payload.paths.filter((p) => classifyPath(p) === 'document');
      if (docPaths.length === 0) return; // images/other handled elsewhere or ignored
      try {
        await openInNewWindow({ kind: 'files', paths: docPaths });
      } catch (err) {
        showError(`Could not open the dropped file. ${String(err)}`);
      }
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the Rust file-watcher subscribed to exactly this window's open docs,
  // and the open-file registry told which ones this window has (so no other
  // window opens them again). One place covers every open/close/append/
  // folder-open/Save As path.
  useEffect(() => {
    const current = new Set(docs.state.docs.map((d) => d.session.path));
    for (const p of current) if (!watchedRef.current.has(p)) registerOpenPath(p).catch(() => {});
    for (const p of watchedRef.current) if (!current.has(p)) releaseOpenPath(p).catch(() => {});
    for (const p of current) if (!watchedRef.current.has(p)) watchPath(p).catch(() => {
      // Item 3(b): this file won't get change/conflict banners. If the watcher
      // is globally down, (a)'s banner already says so — suppress the duplicate.
      if (watcherAvailableRef.current) setInfoNotice(`Edtr can't watch "${basename(p)}" for outside changes.`);
    });
    for (const p of watchedRef.current) if (!current.has(p)) unwatchPath(p).catch(() => {});
    watchedRef.current = current;
  }, [docs.state.docs]);

  // A watched file changed on disk: re-read it and decide each open copy's
  // banner state. Comparing on-disk text to the session's savedText makes our
  // own ⌘S suppress naturally (after a save, on-disk == savedText → no banner).
  useEffect(() => {
    let disposed = false;
    const un = getCurrentWebviewWindow().listen<{ path: string }>('fs://changed', async (e) => {
      const path = e.payload.path;
      const hits = docsRef.current.docs.filter((d) => d.session.path === path);
      if (hits.length === 0) return;
      let onDisk: string | null = null;
      let readErr: unknown = null;
      try { onDisk = (await readFile(path)).text; } catch (e) { readErr = e; onDisk = null; }
      if (disposed) return;
      if (readErr !== null) {
        // Item 3(c): a genuine deletion legitimately reads as null → 'deleted'
        // banner (keep). A present-but-unreadable file (permission/IO) must NOT
        // be mislabeled 'deleted' — surface it and leave the banner state alone.
        const stillThere = await pathExists(path).catch(() => false);
        if (disposed) return;
        if (stillThere) {
          for (const d of hits) {
            showError(`"${basename(d.session.path)}" changed on disk but couldn't be read. ${String(readErr)}`);
          }
          return;
        }
        // not present → fall through with onDisk = null → decideReloadState → 'deleted'
      }
      setReloadState((prev) => {
        const next = { ...prev };
        for (const d of hits) {
          // Use docIsDirty (not session.isDirty()) so the active doc's
          // unflushed Live edits count as dirty → 'conflict', not 'changed'.
          const dirty = docIsDirty(d, activeIdRef.current, activeDirtyRef.current);
          const st = decideReloadState(onDisk, d.session.savedText, dirty);
          if (st) next[d.id] = st;
          else delete next[d.id];
        }
        return next;
      });
    });
    return () => { disposed = true; un.then((f) => f()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Item 3(a): if the OS file watcher failed to init, external-change detection
  // is off for the whole session — tell the user once (its own persistent info
  // banner, so a later doc-open's resetActiveFlags can't clear it).
  useEffect(() => {
    let disposed = false;
    watcherAvailable()
      .then((ok) => {
        if (disposed) return;
        watcherAvailableRef.current = ok;
        setWatcherUnavailable(!ok);
      })
      .catch(() => {});
    return () => { disposed = true; };
  }, []);

  const thisWindowEmpty = isEmptyWindow(docs.state.docs.length, folderView !== null);

  // Open a payload from ⌘O / an OS gesture: fill this window if empty, else a
  // new window. The single fill-or-spawn choke point.
  const handleOpenPayload = useCallback(async (payload: OpenPayload) => {
    try {
      await openPayload(payload, thisWindowEmpty, { route: routeOpenPayload, apply: applyPayload, spawn: openInNewWindow });
    } catch (e) {
      showError(`Could not open: ${String(e)}`);
    }
  }, [thisWindowEmpty, applyPayload, showError]);

  // ⌘O: fill this window if empty, else spawn a new window with the selection.
  const handleOpen = useCallback(async () => {
    try {
      const paths = await pickFiles();
      if (paths.length === 0) return;
      await handleOpenPayload({ kind: 'files', paths });
    } catch (e) {
      showError(`Could not open file: ${String(e)}`);
    }
  }, [handleOpenPayload, showError]);

  // ⇧⌘O: fill this window if empty, else spawn a new folder window.
  const handleOpenFolder = useCallback(async () => {
    try {
      const path = await pickFolder();
      if (path == null) return;
      await handleOpenPayload({ kind: 'folder', path });
    } catch (e) {
      showError(`Could not open folder: ${String(e)}`);
    }
  }, [handleOpenPayload, showError]);

  const dirtyFor = useCallback(
    (doc: OpenDoc) => docIsDirty(doc, active?.id ?? null, activeDirty),
    [active, activeDirty],
  );

  const findDoc = useCallback(
    (id: string) => docs.state.docs.find((d) => d.id === id),
    [docs.state.docs],
  );

  const selectDoc = useCallback((id: string) => {
    if (id === active?.id) return;
    if (!flushActive()) return;
    showError(null);
    setInfoNotice(null);
    const target = findDoc(id);
    setActiveDirty(target ? target.session.isDirty() : false);
    setActiveLiveAvailable(false);
    docs.setActive(id);
  }, [active, docs, flushActive, findDoc, showError]);

  // Rust asks this window to show a file it already has, because some gesture
  // tried to open it again. Select only — never route — so it cannot loop.
  const selectDocRef = useRef(selectDoc);
  selectDocRef.current = selectDoc;
  useEffect(() => {
    const un = getCurrentWebviewWindow().listen<{ path: string }>('open://show', (e) => {
      const id = docToShow(docsRef.current.docs, e.payload.path);
      if (id) selectDocRef.current(id);
    });
    return () => { un.then((f) => f()); };
  }, []);

  // Folder-sidebar click: activate the doc if already open, else load + open it.
  const openPath = useCallback(async (path: string) => {
    const existing = docs.state.docs.find((d) => d.session.path === path);
    if (existing) { selectDoc(existing.id); return; }
    if (!flushActive()) return;
    try {
      // Another window may already have it: that window is shown instead.
      if (!(await routeOpenPayload({ kind: 'files', paths: [path] }))) return;
      const session = await readSession(path);
      resetActiveFlags();
      docs.open(session);
      recordRecent({ kind: 'file', path }).catch(() => {});
    } catch (e) {
      showError(`Could not open file: ${String(e)}`);
    }
  }, [docs, selectDoc, flushActive, resetActiveFlags, showError]);

  const confirmOverwrite = useCallback(
    (path: string) => new Promise<boolean>((resolve) => setOverwritePrompt({ path, resolve })),
    [],
  );
  // Declining leaves the buffer unsaved, so the conflict banner comes back for
  // that doc — even one the banner was dismissed for — with Reload on it.
  const keepConflict = useCallback((id: string) => {
    setReloadState((prev) => ({ ...prev, [id]: 'conflict' }));
  }, []);

  // Save one doc (flush first if it's the active/live doc). false = failure.
  const saveDoc = useCallback(async (id: string): Promise<boolean> => {
    const doc = findDoc(id);
    if (!doc) return true;
    if (id === active?.id && !flushActive()) return false;
    if (!doc.session.isDirty()) { if (id === active?.id) setActiveDirty(false); return true; }
    try {
      if (!(await saveSession(doc.session, confirmOverwrite))) { keepConflict(id); return false; }
      if (id === active?.id) setActiveDirty(false);
      return true;
    } catch (e) {
      showError(`Could not save "${basename(doc.session.path)}" — your changes are safe in the editor. ${String(e)}`);
      return false;
    }
  }, [active, flushActive, findDoc, showError, confirmOverwrite, keepConflict]);

  const saveAllDirty = useCallback(async (): Promise<boolean> => {
    if (!flushActive()) return false;
    for (const doc of docs.state.docs) {
      if (!doc.session.isDirty()) continue;
      try {
        if (!(await saveSession(doc.session, confirmOverwrite))) { keepConflict(doc.id); return false; }
      } catch (e) {
        showError(`Could not save "${basename(doc.session.path)}" — your changes are safe in the editor. ${String(e)}`);
        return false;
      }
    }
    setActiveDirty(false);
    return true;
  }, [docs, flushActive, showError, confirmOverwrite, keepConflict]);

  // ⌘S / File → Save: active doc only.
  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!active) return true;
    return saveDoc(active.id);
  }, [active, saveDoc]);

  // ⇧⌘S / File → Save As…: write to a new path first, then rebind the active
  // doc's session onto it (write-first, rebind-on-success — a write failure
  // leaves the buffer + old path untouched).
  const handleSaveAs = useCallback(async () => {
    if (!active) return;
    if (!flushActive()) return; // capture Live edits; abort on serializer throw
    const oldPath = active.session.path;
    let newPath: string | null;
    try {
      newPath = await pickSavePath(basename(oldPath));
    } catch (e) {
      showError(`Could not open the Save As dialog. ${String(e)}`);
      return;
    }
    if (newPath == null) return; // cancelled
    try {
      await writeFile(newPath, active.session.text, active.session.meta); // write FIRST (verbatim)
    } catch (e) {
      showError(`Could not save to "${basename(newPath)}" — your changes are safe in the editor. ${String(e)}`,
        { label: 'Save As…', onClick: () => { void handleSaveAs(); } });
      return;
    }
    // Success: rebind through the store (watcher + UI follow), remount to re-derive.
    const assetsMayBreak = active.session.text.includes('.assets/') && dirOf(newPath) !== dirOf(oldPath);
    docs.rebind(active.id, newPath);
    setReloadNonce((m) => ({ ...m, [active.id]: (m[active.id] ?? 0) + 1 }));
    setActiveDirty(false);
    showError(null);
    setInfoNotice(assetsMayBreak ? 'Saved to a different folder — relative image paths may not resolve here.' : null);
    recordRecent({ kind: 'file', path: newPath }).catch(() => {});
  }, [active, flushActive, docs, showError]);

  // Reload the banner's doc from disk: adopt the on-disk text/meta into its
  // session, then remount its DocumentView (via the nonce) so Code + Live
  // re-derive cleanly. Used only by the 'changed'/'conflict' Reload button.
  const reloadDoc = useCallback(async (id: string) => {
    const doc = docsRef.current.docs.find((d) => d.id === id);
    if (!doc) return;
    try {
      doc.session.reload(await readFile(doc.session.path));
      setReloadNonce((m) => ({ ...m, [id]: (m[id] ?? 0) + 1 }));
      setReloadState((prev) => { const n = { ...prev }; delete n[id]; return n; });
      if (id === active?.id) { setActiveDirty(false); showError(null); }
    } catch (e) {
      showError(`Could not reload the file. ${String(e)}`);
    }
  }, [active, showError]);

  // "Keep mine" / dismiss: clear the banner, keep the in-memory buffer as-is.
  const dismissReload = useCallback((id: string) => {
    setReloadState((prev) => { const n = { ...prev }; delete n[id]; return n; });
  }, []);

  const closeDoc = useCallback((id: string) => {
    const doc = findDoc(id);
    if (!doc) return;
    if (dirtyFor(doc)) setPendingIntent({ kind: 'close-doc', id });
    else {
      docs.close(id);
      setInfoNotice(null);
      showError(null);
    }
  }, [docs, dirtyFor, findDoc, showError]);

  const windowDirty = windowIsDirty(docs.state, activeDirty);
  // Closing a window destroys it; Rust's exit-on-zero quits the app when the
  // last window is gone. No separate "quit" path.
  const closeThisWindow = useCallback(() => { getCurrentWindow().destroy(); }, []);
  const requestClose = useCallback(() => {
    if (windowDirty) setPendingIntent({ kind: 'close-window' });
    else closeThisWindow();
  }, [windowDirty, closeThisWindow]);

  // Atomic ⌘Q (5b-iii-b): Rust polls every window. Clean → vote ready now;
  // dirty → prompt and vote on the guard action. Nothing closes here.
  const voteQuit = useCallback((vote: 'ready' | 'cancel') => {
    void invoke('quit_vote', { vote });
  }, []);
  const onQuitPoll = useCallback(() => {
    // Prove this webview is alive BEFORE showing any guard, so Rust's grace
    // timer can tell a crashed webview (never acks) from a deliberating human.
    void invoke('quit_ack');
    if (windowDirty) setPendingIntent({ kind: 'quit' });
    else voteQuit('ready');
  }, [windowDirty, voteQuit]);
  const onQuitAbort = useCallback(() => {
    // Another window cancelled the quit — drop our prompt if we had one.
    setPendingIntent((prev) => (prev?.kind === 'quit' ? null : prev));
  }, []);

  useMenuAndCloseGuard({
    onOpen: handleOpen,
    onOpenFolder: handleOpenFolder,
    onSave: handleSave,
    onSaveAs: handleSaveAs,
    onCloseRequest: requestClose,
    // File → Print… is the same operation as Export → PDF, not a second one:
    // both build the document and hand it to the native print panel.
    onPrint: () => { void handleExport('pdf'); },
    onQuitPoll,
    onQuitAbort,
    onOpenPayload: handleOpenPayload,
    onFind: () => viewRef.current?.openFind(),
    onFindNext: () => viewRef.current?.findNext(),
    onFindPrev: () => viewRef.current?.findPrev(),
    onReplace: () => viewRef.current?.openReplace(),
    // The View menu items carry no state of their own -- they flip THIS
    // window's mode, and the checkmark follows from the resulting state.
    onToggleTypewriter: () => toggleWritingMode('typewriter'),
    onToggleFocus: () => toggleWritingMode('focus'),
    // In Live view the command flips the caret's code block, not this
    // window's wrapping. The document has already reported the block's new
    // state, but macOS flipped the menu's mark on the click, so it is sent again.
    onToggleWrap: () => {
      if (viewRef.current?.wrapCommand() === 'live') syncWrapMenu();
      else toggleCodeWrap();
    },
    onUndo: () => runMenuHistory('undo', viewRef.current),
    onRedo: () => runMenuHistory('redo', viewRef.current),
    onZoomIn: zoom.zoomIn,
    onZoomOut: zoom.zoomOut,
    onZoomReset: zoom.zoomReset,
    onToggleZoomWholeWindow: zoom.toggleWholeWindow,
  });

  const effectiveViewMode: ViewMode = active && active.viewMode === 'live' && activeLiveAvailable ? 'live' : 'code';
  const degraded = !!active && active.viewMode === 'live' && !activeLiveAvailable;

  const activePath = active?.session.path ?? null;
  const openPaths = useMemo(
    () => new Set(docs.state.docs.map((d) => d.session.path)),
    [docs.state.docs],
  );
  const dirtyForPath = useCallback((path: string) => {
    const doc = docs.state.docs.find((d) => d.session.path === path);
    return doc ? docIsDirty(doc, active?.id ?? null, activeDirty) : false;
  }, [docs.state.docs, active, activeDirty]);

  // Guard actions branch on the pending intent.
  const guardProceed = (intent: { kind: 'close-doc'; id: string } | { kind: 'close-window' }) => {
    switch (intent.kind) {
      case 'close-doc':
        docs.close(intent.id);
        setInfoNotice(null);
        showError(null);
        break;
      case 'close-window': closeThisWindow(); break;
      default: { const _exhaustive: never = intent; void _exhaustive; break; }
    }
  };
  const onGuardSave = async () => {
    const intent = pendingIntent;
    if (!intent) return;
    if (intent.kind === 'quit') {
      const ok = await saveAllDirty();
      setPendingIntent(null);
      voteQuit(quitVoteFor('save', ok));
      return;
    }
    const ok = intent.kind === 'close-doc' ? await saveDoc(intent.id) : await saveAllDirty();
    setPendingIntent(null);
    if (ok) guardProceed(intent);
  };
  const onGuardDiscard = () => {
    const intent = pendingIntent;
    setPendingIntent(null);
    if (!intent) return;
    if (intent.kind === 'quit') { voteQuit(quitVoteFor('discard', false)); return; }
    guardProceed(intent);
  };
  const onGuardCancel = () => {
    const intent = pendingIntent;
    setPendingIntent(null);
    if (intent?.kind === 'quit') voteQuit(quitVoteFor('cancel', false));
  };

  // Per-window and never persisted (spec D8) — the same shape as the writing
  // modes after 6c-ii-b reversed 6c-ii's D5. No settings/ call belongs here.
  // Multi-doc and folder windows start open so nothing disappears for someone
  // who had a sidebar before this phase; a single document starts closed.
  //
  // The policy lives in `useSidebarOpen` rather than inline, because the
  // inline `useState(hasFiles)` this replaces read `hasFiles` only on the
  // first render — before `read_folder` had returned — so a folder window
  // started closed and never reopened. See that hook for the full account.
  const hasFiles = Boolean(folderView) || docs.state.docs.length > 1;
  const [sidebarOpen, toggleSidebar] = useSidebarOpen(hasFiles, zoom.wholeWindow ? zoom.level / 100 : 1);
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>('files');
  // Reported up by the active DocumentView, which is the only component with
  // both the source and the live views. Reset per active doc by the callback
  // itself firing on mount.
  const [outline, setOutline] = useState<{ entries: OutlineEntry[]; activeIndex: number | null }>(
    { entries: [], activeIndex: null },
  );
  const handleOutlineChange = useCallback(
    (entries: OutlineEntry[], activeIndex: number | null) => setOutline({ entries, activeIndex }),
    [],
  );

  const activeReload = active ? reloadState[active.id] : undefined;
  const activeNonce = active ? reloadNonce[active.id] ?? 0 : 0;

  return (
    <div className="editor-window">
      <WindowChrome
        name={active ? basename(active.session.path) : null}
        dirty={active ? activeDirty : false}
        viewMode={effectiveViewMode}
        liveDisabled={!activeLiveAvailable}
        onSetViewMode={(m) => {
          if (!active) return;
          if (m === 'live' && !activeLiveAvailable) return;
          if (m === 'code' && active.viewMode === 'live' && activeLiveAvailable && viewRef.current && !viewRef.current.flushToSource()) return;
          docs.setViewMode(active.id, m);
        }}
        themeMode={themeMode}
        onSetThemeMode={setThemeMode}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={toggleSidebar}
      />
      {degraded && (
        <div className="notice notice-info" role="status">
          Edtr can't live-edit this file safely — showing Code view.
        </div>
      )}
      {watcherUnavailable && (
        <div className="notice notice-info" role="status">
          Live file-change detection is unavailable this session. Edtr won't warn you if an open file changes on disk.
        </div>
      )}
      {error && (
        <div className="notice notice-error" role="alert">
          <span>{error}</span>
          {errorAction && (
            <button className="btn btn--primary notice-action" onClick={errorAction.onClick}>{errorAction.label}</button>
          )}
        </div>
      )}
      {infoNotice && (
        <div className="notice notice-info" role="status">{infoNotice}</div>
      )}
      <div className="editor-body">
        {sidebarOpen && (
          <SidebarShell
            hasFiles={hasFiles}
            mode={sidebarMode}
            onSetMode={setSidebarMode}
            files={folderView ? (
              <FolderSidebar
                entries={folderView.entries}
                activePath={activePath}
                openPaths={openPaths}
                dirtyForPath={dirtyForPath}
                onOpen={openPath}
              />
            ) : (
              <Sidebar
                docs={docs.state.docs}
                activeId={docs.state.activeId}
                dirtyFor={dirtyFor}
                onSelect={selectDoc}
                onClose={closeDoc}
              />
            )}
            outline={
              <OutlinePanel
                entries={outline.entries}
                activeIndex={outline.activeIndex}
                onSelect={(entry) => viewRef.current?.revealOutlineEntry(entry)}
              />
            }
          />
        )}
        <div className="doc-pane">
          {active ? (
            <>
              {activeReload && (
                <ReloadBanner
                  state={activeReload}
                  onReload={() => reloadDoc(active.id)}
                  onKeepMine={() => dismissReload(active.id)}
                  onDismiss={() => dismissReload(active.id)}
                />
              )}
              <DocumentView
                key={`${active.id}:${activeNonce}`}
                ref={viewRef}
                doc={active}
                onOutlineChange={handleOutlineChange}
                // Skip the outline's full-document parse entirely when its
                // panel is not on screen.
                outlineVisible={sidebarOpen && shownSidebarMode(hasFiles, sidebarMode) === 'outline'}
                effectiveTheme={themeEffective}
                codeWrap={codeWrap}
                docZoom={zoom.docZoom}
                zoomLevel={zoom.level}
                onLiveWrapChange={reportLiveWrap}
                modes={writingModes}
                onSetWritingMode={setWritingMode}
                onExport={handleExport}
                onDirtyChange={setActiveDirty}
                onLiveAvailableChange={setActiveLiveAvailable}
                onError={(m) => showError(m)}
                onInfo={(m) => setInfoNotice(m)}
              />
            </>
          ) : folderView ? (
            folderView.entries.length === 0 ? (
              <div className="empty-state">
                <p>This folder has no editable files.</p>
                <button className="btn btn--primary" onClick={handleOpen}>Open a file… (⌘O)</button>
              </div>
            ) : (
              <div className="empty-state">Select a file from the sidebar to start editing.</div>
            )
          ) : (
            <div className="empty-state">
              <button className="btn btn--primary" onClick={handleOpen}>Open a file… (⌘O)</button>
            </div>
          )}
        </div>
      </div>
      {/* One dialog at a time: each traps Tab at the document, so two would fight. */}
      {pendingIntent && !overwritePrompt && (
        <CloseGuard onSave={onGuardSave} onDiscard={onGuardDiscard} onCancel={onGuardCancel} />
      )}
      {overwritePrompt && (
        <OverwriteGuard
          path={overwritePrompt.path}
          onOverwrite={() => { overwritePrompt.resolve(true); setOverwritePrompt(null); }}
          onCancel={() => { overwritePrompt.resolve(false); setOverwritePrompt(null); }}
        />
      )}
    </div>
  );
}
