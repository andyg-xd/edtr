// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act, forwardRef, useEffect, useImperativeHandle } from 'react';
import type { MenuHandlers } from './menuCommands';
import { DocumentSession } from '../files/documentSession';

// Whether the window asks the document view for an outline. The view is
// stubbed, so only EditorWindow's decision is measured: it must agree with the
// pane SidebarShell actually shows, or the outline panel is drawn but never
// filled.
const h = vi.hoisted(() => ({
  handlers: null as unknown as MenuHandlers,
  toggleCodeWrap: vi.fn(),
  syncWrapMenu: vi.fn(),
  reportLiveWrap: vi.fn(),
  docProps: null as null | Record<string, unknown>,
  claim: 'code' as 'live' | 'code',
  seeds: [] as DocumentSession[],
}));

vi.mock('./MenuBridge', () => ({ useMenuAndCloseGuard: (handlers: MenuHandlers) => { h.handlers = handlers; } }));
vi.mock('../settings/useCodeWrap', () => ({
  useCodeWrap: () => ({ codeWrap: true, toggleCodeWrap: h.toggleCodeWrap, syncWrapMenu: h.syncWrapMenu, reportLiveWrap: h.reportLiveWrap }),
}));
vi.mock('../settings/useWindowWritingModes', () => ({
  useWindowWritingModes: () => ({ modes: { typewriter: false, focus: false }, setMode: () => {}, toggleMode: () => {} }),
}));
vi.mock('../zoom/useWindowZoom', () => ({
  useWindowZoom: () => ({
    level: 100, wholeWindow: false, docZoom: 1,
    zoomIn: () => {}, zoomOut: () => {}, zoomReset: () => {}, toggleWholeWindow: () => {},
  }),
}));
vi.mock('./DocumentView', () => ({
  DocumentView: forwardRef(function DocumentViewStub(props: Record<string, unknown>, ref) {
    h.docProps = props;
    useImperativeHandle(ref, () => ({ wrapCommand: () => h.claim }) as never);
    return <div data-testid="doc-view" />;
  }),
}));
vi.mock('./useOpenDocuments', async (orig) => {
  const actual = await orig<typeof import('./useOpenDocuments')>();
  return {
    useOpenDocuments: () => {
      const docs = actual.useOpenDocuments();
      const { open } = docs;
      useEffect(() => { h.seeds.forEach((s) => open(s)); }, [open]);
      return docs;
    },
  };
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(null), convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ onCloseRequested: () => Promise.resolve(() => {}), setTitle: () => Promise.resolve(), label: 'main' }),
}));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => new Promise<() => void>(() => {}) }),
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ listen: () => Promise.resolve(() => {}), label: 'main' }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}), emit: () => Promise.resolve() }));
vi.mock('../files/fileController', async (orig) => ({
  ...(await orig<typeof import('../files/fileController')>()),
  takePendingOpen: () => Promise.resolve(null),
  takeLaunchOpen: () => Promise.resolve(null),
  markFrontendReady: () => Promise.resolve(null),
  registerOpenPath: () => Promise.resolve(),
  releaseOpenPath: () => Promise.resolve(),
}));
vi.mock('../files/fileWatch', () => ({
  watchPath: () => Promise.resolve(), unwatchPath: () => Promise.resolve(), watcherAvailable: () => Promise.resolve(false),
}));

import { EditorWindow } from './EditorWindow';

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

function session(path: string): DocumentSession {
  return new DocumentSession({ path, format: 'markdown', meta: { eol: 'lf', hadBom: false }, text: '# Heading\n' });
}

async function mount(paths: string[]) {
  h.seeds = paths.map(session);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<EditorWindow />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

async function click(label: string) {
  const hit = [...container!.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );
  if (!hit) throw new Error(`no button labelled ${label}`);
  await act(async () => { hit.click(); });
}

beforeEach(() => { h.docProps = null; });
afterEach(async () => {
  if (root) { await act(async () => root!.unmount()); root = null; }
  container?.remove();
  container = null;
});

describe('Outline visibility', () => {
  it('computes the outline when a one-document window shows its sidebar', async () => {
    await mount(['/tmp/one.md']);
    expect(h.docProps!.outlineVisible).toBe(false);
    await click('Show outline');
    expect(container!.textContent).not.toContain('Files');
    expect(h.docProps!.outlineVisible).toBe(true);
  });

  it('skips the outline while a multi-document window shows its Files pane', async () => {
    await mount(['/tmp/a.md', '/tmp/b.md']);
    expect(container!.querySelector('.sidebar-switch')).not.toBeNull();
    expect(h.docProps!.outlineVisible).toBe(false);
    await click('Outline');
    expect(h.docProps!.outlineVisible).toBe(true);
    await click('Files');
    expect(h.docProps!.outlineVisible).toBe(false);
  });
});
