import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useErrorBoundary, useMemo, useRef, useState } from 'preact/hooks';
import { imageExports } from '../export/actions';
import { download, slug } from '../export/download';
import { buildStandaloneHtml } from '../export/html';
import { applyPins, layout } from '../layout';
import { browserElk } from '../layout/elk';
import { type LayoutSettings, type Pins, pinMap, readLayoutSettings, writeLayoutSettings } from '../layout/settings';
import type { DiagramIR } from '../ir/types';
import { MermaidParseError, parseMermaid } from '../parse';
import { SAMPLES } from '../samples';
import type { Scene } from '../scene/types';
import { isTheme } from '../viewer/theme';
import { type ExportAction, Viewer } from '../viewer/Viewer';
import { Editor } from './Editor';
import { LayoutControls } from './LayoutControls';
import { loadLinking, loadSaved, readHash, save, saveLinking, shareUrl, urlWithoutSource } from './share';
import { buildSourceMap } from './sourceMap';

interface Problem {
  message: string;
  line?: number;
}

const initial = readHash();

export function App() {
  const [source, setSource] = useState(() => initial.src ?? loadSaved() ?? SAMPLES[0].source);
  /** The automatic layout, before pins; rebuilt only when the source changes other than its pins. */
  const [base, setBase] = useState<{ scene: Scene; ir: DiagramIR; key: string }>();
  /** A pin being dragged, previewed live and written to the source on release. */
  const [draft, setDraft] = useState<{ id: string; offset?: [number, number] }>();
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const [split, setSplit] = useState(36);
  const [editorOpen, setEditorOpen] = useState(true);
  const [notice, setNotice] = useState<string>();
  const [linking, setLinking] = useState(loadLinking);
  const [cursorLine, setCursorLine] = useState<number>();
  const [reveal, setReveal] = useState<{ line: number }>();
  /** The share link last opened, counted so that each one gets a viewer of its own. */
  const [link, setLink] = useState({ n: 0, focus: initial.focus });
  const focusRef = useRef<string | undefined>(initial.focus);
  const run = useRef(0);

  const layoutSettings = useMemo(() => readLayoutSettings(source), [source]);
  // The source minus its pins: moving a node must not re-run parse and ELK.
  const layoutKey = useMemo(
    () => writeLayoutSettings(source, { ...layoutSettings, pins: undefined }) ?? source,
    [source, layoutSettings],
  );

  // parse → layout, debounced; stale results are dropped, and a layout still running
  // when the source changes again is stopped rather than left to finish.
  useEffect(() => {
    const ticket = ++run.current;
    const superseded = new AbortController();
    const timer = window.setTimeout(async () => {
      setBusy(true);
      try {
        const ir = await parseMermaid(source);
        const next = await layout(ir, browserElk(superseded.signal), { ...readLayoutSettings(source), pins: undefined });
        if (ticket !== run.current) return;
        setBase({ scene: next, ir, key: layoutKey });
        setProblem(undefined);
      } catch (err) {
        if (ticket !== run.current) return;
        setProblem(
          err instanceof MermaidParseError
            ? { message: err.message, line: err.line }
            : { message: `Layout failed: ${(err as Error).message ?? String(err)}` },
        );
      } finally {
        if (ticket === run.current) setBusy(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      superseded.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the pin-free source on purpose
  }, [layoutKey]);

  // A share link's diagram is autosaved only once it is edited, so opening a link
  // never replaces the user's own work. The first edit also drops the link's `src`
  // from the URL, so a reload shows those edits rather than the link again.
  const linkSource = useRef(initial.src);
  useEffect(() => {
    if (linkSource.current !== undefined && source === linkSource.current) return;
    if (linkSource.current !== undefined || new URLSearchParams(location.hash.slice(1)).has('src')) {
      history.replaceState(null, '', urlWithoutSource());
    }
    linkSource.current = undefined;
    save(source);
  }, [source]);

  // Pasting another share link into an open tab only changes the hash.
  useEffect(() => {
    const onHash = () => {
      const { src, focus } = readHash();
      if (src === undefined) return;
      focusRef.current = focus;
      setLink(({ n }) => ({ n: n + 1, focus }));
      // The cursor's line belongs to the old text; its highlight would replace the focus.
      setCursorLine(undefined);
      setReveal(undefined);
      linkSource.current = src;
      setSource(src);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Pins (and a live drag) apply on top of the automatic layout, instantly.
  const pins = useMemo<Pins | undefined>(() => {
    if (!draft) return layoutSettings.pins;
    const next = Object.assign(pinMap(), layoutSettings.pins);
    if (draft.offset) next[draft.id] = draft.offset;
    else delete next[draft.id];
    return next;
  }, [layoutSettings.pins, draft]);
  const pinned = useMemo(
    () => base && applyPins(base.scene, pins, { routing: layoutSettings.routing, ir: base.ir }),
    [base, pins, layoutSettings.routing],
  );
  const scene = pinned?.scene;
  /** The source `scene` was built from; lags `source` while an edit is being laid out. */
  const sceneSource = base && base.key === layoutKey ? source : undefined;

  // A new link's focus applies once its own diagram is there, not to the one still showing.
  const shownLink = useRef(link);
  if (sceneSource !== undefined) shownLink.current = link;

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((m) => (m === msg ? undefined : m)), 2400);
  };

  const copyShare = async () => {
    const url = shareUrl(source, focusRef.current);
    if (!url) return flash('Too large for a link; export HTML or .mmd instead');
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
      flash('Share link copied');
    } catch {
      flash('Share link is in the address bar');
    }
  };

  const exportsList = useMemo<ExportAction[]>(
    () => [
      {
        id: 'html',
        label: 'Interactive HTML',
        run: async ({ scene: s }) => {
          const { default: viewerJs } = await import('virtual:viewer-bundle');
          const set = document.documentElement.dataset.theme;
          const theme = isTheme(set) ? set : matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
          download(buildStandaloneHtml(s, source, viewerJs, theme), `${slug(s.title, s.kind)}.html`, 'text/html');
        },
      },
      ...imageExports,
      {
        id: 'mmd',
        label: 'Mermaid source (.mmd)',
        run: ({ scene: s }) => download(source, `${slug(s.title, s.kind)}.mmd`),
      },
    ],
    [source],
  );

  const changeLayout = (next: LayoutSettings) => {
    const written = writeLayoutSettings(source, next);
    if (written === undefined) flash('Front-matter uses {…} style; edit config.archify by hand');
    else setSource(written);
  };

  const onPin = useCallback(
    (id: string, offset: [number, number] | undefined, final: boolean) => {
      if (!final) return setDraft({ id, offset });
      setDraft(undefined);
      // Keep pins for nodes that still exist; drop ids the source no longer has.
      const ids = new Set(base?.scene.nodes.map((n) => n.id));
      const next = pinMap();
      for (const [k, v] of Object.entries(layoutSettings.pins ?? {})) if (ids.has(k)) next[k] = v;
      if (offset) next[id] = offset;
      else delete next[id];
      changeLayout({ ...layoutSettings, pins: next });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, layoutSettings, source],
  );

  // Two-way linking, only while the map matches the text in the editor.
  const linkActive = linking && editorOpen;
  const sourceMap = useMemo(
    () => (linkActive && scene && sceneSource === source ? buildSourceMap(source, scene) : undefined),
    [linkActive, scene, sceneSource, source],
  );
  const linked = cursorLine === undefined ? undefined : sourceMap?.atLine.get(cursorLine);

  const revealDefinition = useCallback(
    (id: string) => {
      const line = sourceMap?.lineOf.get(id);
      if (!line) return;
      setCursorLine(undefined);
      setReveal({ line });
    },
    [sourceMap],
  );

  const onFocusChange = useCallback(
    (id: string | undefined) => {
      focusRef.current = id;
      if (id) revealDefinition(id);
    },
    [revealDefinition],
  );

  const toggleLinking = () => {
    const next = !linking;
    setLinking(next);
    saveLinking(next);
    if (!next) {
      setCursorLine(undefined);
      setReveal(undefined);
    }
  };

  // Split-pane drag.
  const dragging = useRef(false);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!dragging.current) return;
      setSplit(Math.min(70, Math.max(18, (e.clientX / window.innerWidth) * 100)));
    };
    const up = () => {
      dragging.current = false;
      document.body.classList.remove('resizing');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, []);

  const sampleId = SAMPLES.find((s) => s.source === source)?.id ?? '';

  return (
    <div class="app" style={{ '--split': `${split}%` }}>
      <header class="topbar">
        <div class="brand">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="7" height="6" rx="1.5" />
            <rect x="14" y="14" width="7" height="6" rx="1.5" />
            <path d="M10 7h3a2 2 0 0 1 2 2v5" />
          </svg>
          mermaid<span>·archify</span>
        </div>
        <button class="tb-btn" aria-pressed={editorOpen} onClick={() => setEditorOpen((v) => !v)} title="Show or hide the editor">
          {editorOpen ? 'Hide code' : 'Show code'}
        </button>
        <button
          class="tb-btn toggle"
          aria-pressed={linkActive}
          disabled={!editorOpen}
          onClick={toggleLinking}
          title={
            editorOpen
              ? 'Link code and diagram: clicking an element reveals its line; the cursor line highlights its elements'
              : 'Show the code to link it with the diagram'
          }
        >
          Link code
        </button>
        <label class="sample">
          <span>Sample</span>
          <select
            value={sampleId}
            onChange={(e) => {
              const s = SAMPLES.find((x) => x.id === (e.target as HTMLSelectElement).value);
              if (s) {
                setSource(s.source);
                setCursorLine(undefined);
                setReveal(undefined);
              }
            }}
          >
            <option value="" disabled>
              Custom
            </option>
            {SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div class="spacer" />
        {busy && <span class="busy" aria-live="polite">Laying out…</span>}
        {notice && <span class="notice" role="status">{notice}</span>}
        <button class="tb-btn primary" onClick={copyShare}>
          Copy share link
        </button>
      </header>

      <main class={editorOpen ? 'panes' : 'panes code-hidden'}>
        {editorOpen && (
          <section class="editor-pane" aria-label="Mermaid editor">
            <Editor
              value={source}
              onChange={setSource}
              errorLine={problem?.line}
              errorMessage={problem?.message}
              onCursorLine={setCursorLine}
              reveal={linkActive ? reveal : undefined}
            />
            {problem && (
              <div class="problem" role="alert">
                <strong>{problem.line ? `Line ${problem.line}` : 'Error'}</strong>
                <span>{firstLine(problem.message)}</span>
                {scene && <em>Showing the last valid diagram.</em>}
              </div>
            )}
          </section>
        )}
        {editorOpen && (
          <div
            class="gutter"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize editor"
            onPointerDown={() => {
              dragging.current = true;
              document.body.classList.add('resizing');
            }}
          />
        )}
        <section class="canvas-pane" aria-label="Diagram">
          {scene ? (
            <ViewerBoundary scene={scene}>
              <Viewer
                key={shownLink.current.n}
                scene={scene}
                initialFocus={shownLink.current.focus}
                onFocusChange={onFocusChange}
                onEdgePin={revealDefinition}
                linked={linkActive ? linked : undefined}
                linkFor={(id) => shareUrl(source, id)}
                exports={exportsList}
                arrange={{ pins: pins ?? {}, onPin }}
                toolbarExtra={
                  <LayoutControls
                    settings={layoutSettings}
                    onChange={changeLayout}
                    disabled={scene.kind === 'sequence'}
                    ignoredPins={pinned?.ignored ?? []}
                  />
                }
              />
            </ViewerBoundary>
          ) : (
            <div class="empty">{problem ? 'Fix the error to render the diagram.' : 'Rendering…'}</div>
          )}
        </section>
      </main>
    </div>
  );
}

/**
 * A viewer crash shows a message in the canvas instead of unmounting the app
 * (with the editor) for good; the next scene, e.g. after an edit, mounts a fresh viewer.
 */
function ViewerBoundary({ scene, children }: { scene: Scene; children: ComponentChildren }) {
  const [error, reset] = useErrorBoundary((err) => console.error(err));
  useEffect(() => {
    if (error) reset();
  }, [scene]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <div class="empty">The diagram could not be drawn: {(error as Error).message ?? String(error)}</div>;
  return <>{children}</>;
}

function firstLine(msg: string) {
  const lines = msg.split('\n').filter(Boolean);
  return lines.at(-1) ?? msg;
}
