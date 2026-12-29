import { render } from 'preact';
import { imageExports } from '../export/actions';
import { normalizeScene } from '../scene/normalize';
import type { Scene } from '../scene/types';
import { type Theme, isTheme } from '../viewer/theme';
import { VIEWER_CSS, Viewer } from '../viewer/Viewer';


const TAG = 'mermaid-archify';

const SHADOW_CSS = `
:host { display: block; position: relative; height: var(--ma-height, 480px); contain: content; }
:host([hidden]) { display: none; }
.ma-embed { all: initial; display: block; position: absolute; inset: 0; overflow: hidden; border-radius: inherit; }
.ma-embed .ma-viewer:focus-visible { outline: 2px solid var(--arrow-emphasis); outline-offset: -2px; }
.ma-message { box-sizing: border-box; height: 100%; display: grid; place-items: center; padding: 16px; background: var(--bg);
  color: var(--text-muted); font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-align: center; white-space: pre-wrap; }
.ma-message.error { color: var(--security-stroke); }
`;

/** Theme of the host page: `<html data-theme>` (Docusaurus, Starlight), `<html class="dark">` (VitePress, Tailwind), else the OS. */
function hostTheme(): Theme {
  const root = document.documentElement;
  const set = root.dataset.theme;
  if (set === 'light' || set === 'dark') return set;
  if (root.classList.contains('dark')) return 'dark';
  if (root.classList.contains('light')) return 'light';
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Shared by every element on the page: one observer each for `<html>` and the OS preference. */
const themeListeners = new Set<() => void>();
let watching = false;
function watchHostTheme(fn: () => void): () => void {
  themeListeners.add(fn);
  if (!watching) {
    watching = true;
    const notify = () => themeListeners.forEach((f) => f());
    new MutationObserver(notify).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', notify);
  }
  return () => themeListeners.delete(fn);
}

/**
 * The viewer's stylesheet, shared by every element: a constructed sheet when the
 * browser has them (a host CSP without `style-src 'unsafe-inline'` allows those),
 * else a `<style>` per shadow root.
 */
let sheet: CSSStyleSheet | undefined;
function adoptStyles(root: ShadowRoot) {
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(VIEWER_CSS + SHADOW_CSS);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = VIEWER_CSS + SHADOW_CSS;
    root.prepend(style);
  }
}

/** Starts work only once the element is near the viewport. */
let lazy: IntersectionObserver | undefined;
const onVisible = new WeakMap<Element, () => void>();
function whenVisible(el: Element, fn: () => void) {
  if (typeof IntersectionObserver === 'undefined') return fn();
  lazy ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        lazy!.unobserve(e.target);
        const run = onVisible.get(e.target);
        onVisible.delete(e.target);
        run?.();
      }
    },
    { rootMargin: '200px' },
  );
  onVisible.set(el, fn);
  lazy.observe(el);
}
function cancelVisible(el: Element) {
  onVisible.delete(el);
  lazy?.unobserve(el);
}

const toHeight = (v: string | null) => (!v ? null : /^\d+(\.\d+)?$/.test(v.trim()) ? `${v.trim()}px` : v);

// Defined against a stub outside the browser, so SSR builds can import this module.
const Base = (typeof HTMLElement === 'undefined' ? class {} : HTMLElement) as typeof HTMLElement;

/**
 * `<mermaid-archify>`: an interactive Archify diagram, isolated in shadow DOM.
 *
 * Content, first match wins: `scene="diagram.json"`, an inline
 * `<script type="application/json">` Scene (or `scene-json` attribute), as
 * written by the Markdown plugins, `src="diagram.mmd"`, or Mermaid source as
 * the element's text (or in a child `<script type="text/mermaid">`). Only Mermaid source loads Mermaid + ELK, on demand.
 *
 * Attributes: `theme` (`auto` | `light` | `dark` | `print`), `height` (CSS length,
 * number = px), `controls` (`false` hides toolbar, legend and minimap).
 */
export class MermaidArchifyElement extends Base {
  static observedAttributes = ['scene', 'scene-json', 'src', 'theme', 'height', 'controls'];

  #mount?: HTMLDivElement;
  #scene?: Scene;
  /** Shown instead of the diagram; kept, so that any later repaint (a theme change, a move) shows it again. */
  #message?: { text: string; error: boolean };
  #userTheme?: Theme;
  #started = false;
  #load = 0;
  #unwatch?: () => void;
  /** Inline content (source text or a child script) replaced after the first render, e.g. by a framework re-render. */
  #content?: MutationObserver;

  connectedCallback() {
    if (!this.shadowRoot) {
      const root = this.attachShadow({ mode: 'open' });
      this.#mount = document.createElement('div');
      this.#mount.className = 'ma-embed';
      this.#mount.setAttribute('part', 'viewer');
      root.append(this.#mount);
      adoptStyles(root);
    }
    this.#upgrade('scene');
    this.#upgrade('theme');
    this.#applyHeight();
    this.#unwatch = watchHostTheme(() => this.#paint());
    this.#content ??= new MutationObserver(() => {
      if (this.#started && !this.hasAttribute('scene') && !this.hasAttribute('scene-json')) this.#start();
    });
    this.#content.observe(this, { childList: true, characterData: true, subtree: true });
    this.#paint();
    if (!this.#started) whenVisible(this, () => this.#start());
  }

  /** A property set before this class was defined sits on the element itself, hiding the accessor: apply it. */
  #upgrade(name: 'scene' | 'theme') {
    if (!Object.hasOwn(this, name)) return;
    const value = this[name];
    delete (this as Partial<this>)[name];
    (this as Record<typeof name, unknown>)[name] = value;
  }

  disconnectedCallback() {
    cancelVisible(this);
    this.#content?.disconnect();
    this.#unwatch?.();
    this.#unwatch = undefined;
    // Unmount so listeners and timers go; reconnecting (moving the element) renders again.
    if (this.#mount) render(null, this.#mount);
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null) {
    if (old === value || !this.#mount) return;
    if (name === 'height') this.#applyHeight();
    else if (name === 'theme') {
      this.#userTheme = undefined;
      this.#paint();
    } else if (name === 'controls') this.#paint();
    else if (this.#started) this.#start();
  }

  /** The laid-out diagram, once loaded. */
  get scene(): Scene | undefined {
    return this.#scene;
  }

  /**
   * Render a Scene directly (e.g. one produced by the `mermaid-archify` library).
   * A string is the `scene` attribute's URL: frameworks (React 19, Preact, Vue) set
   * a property rather than an attribute when the element has one by that name.
   */
  set scene(scene: Scene | string | undefined) {
    if (typeof scene === 'string') {
      this.setAttribute('scene', scene);
      return;
    }
    this.#load++;
    this.#started = true;
    cancelVisible(this);
    try {
      this.#scene = scene === undefined ? undefined : normalizeScene(scene);
      this.#message = undefined;
    } catch (err) {
      this.#scene = undefined;
      this.#message = { text: (err as Error).message, error: true };
    }
    this.#paint();
  }

  get theme(): Theme {
    const attr = this.getAttribute('theme');
    return this.#userTheme ?? (isTheme(attr) ? attr : hostTheme());
  }

  /** The `theme` attribute, as a property (frameworks set properties when one exists). */
  set theme(value: 'auto' | Theme | undefined) {
    if (value === undefined || value === 'auto') this.removeAttribute('theme');
    else this.setAttribute('theme', value);
  }

  #applyHeight() {
    const h = toHeight(this.getAttribute('height'));
    if (h) this.style.setProperty('--ma-height', h);
    else this.style.removeProperty('--ma-height');
  }

  async #start() {
    this.#started = true;
    const load = ++this.#load;
    const done = (scene?: Scene, error?: string) => {
      if (load !== this.#load) return; // superseded by a newer load
      this.#scene = scene;
      this.#message = error === undefined ? undefined : { text: error, error: true };
      this.#paint();
      if (scene) this.dispatchEvent(new CustomEvent('ma-ready', { detail: { scene } }));
      else this.dispatchEvent(new CustomEvent('ma-error', { detail: { message: error } }));
    };
    try {
      const sceneUrl = this.getAttribute('scene');
      const inline = this.getAttribute('scene-json') ?? this.querySelector(':scope > script[type="application/json"]')?.textContent;
      if (sceneUrl) return done(normalizeScene(await fetchText(sceneUrl).then(JSON.parse)));
      // Inline JSON is a Scene, or a JSON string of Mermaid source that could not go in a text/mermaid script.
      const json: unknown = inline ? JSON.parse(inline) : undefined;
      if (json !== undefined && typeof json !== 'string') return done(normalizeScene(json));
      const src = this.getAttribute('src');
      const source = typeof json === 'string' ? json : src ? await fetchText(src) : sourceText(this);
      if (!source.trim()) return done(undefined, 'No diagram: set scene, src, or put Mermaid source inside the element.');
      if (load !== this.#load) return; // superseded while fetching
      this.#message = { text: 'Rendering…', error: false };
      this.#paint();
      const { renderScene } = await import('./render');
      done(await renderScene(source));
    } catch (err) {
      const e = err as Error & { line?: number };
      const message = e?.message || String(err);
      done(undefined, e?.line ? `Line ${e.line}: ${message}` : message);
    }
  }

  #paint() {
    const mount = this.#mount;
    // A load may end after the element left the page; connecting it again paints the result.
    if (!mount || !this.isConnected) return;
    const theme = this.theme;
    mount.dataset.theme = theme;
    if (!this.#scene || this.#message) {
      const { text = '', error = false } = this.#message ?? {};
      render(<div class={`ma-message${error ? ' error' : ''}`} role={error ? 'alert' : 'status'}>{text}</div>, mount);
      return;
    }
    render(
      <Viewer
        key={this.#load}
        scene={this.#scene}
        embedded
        theme={theme}
        onThemeChange={(t) => {
          this.#userTheme = t;
          this.#paint();
        }}
        controls={this.getAttribute('controls') !== 'false'}
        exports={imageExports}
      />,
      mount,
    );
  }
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return res.text();
}

/**
 * Inline Mermaid source, dedented (Markdown and templates indent it). A child
 * `<script type="text/mermaid">` keeps `<br>` and friends from being parsed as HTML.
 */
function sourceText(el: HTMLElement): string {
  const script = el.querySelector(':scope > script[type="text/mermaid"]');
  const raw = script ? script.textContent ?? '' : [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('');
  const lines = raw.replace(/^\s*\n/, '').trimEnd().split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length));
  return lines.map((l) => l.slice(indent)).join('\n');
}

if (typeof customElements !== 'undefined' && !customElements.get(TAG)) customElements.define(TAG, MermaidArchifyElement);

declare global {
  interface HTMLElementTagNameMap {
    [TAG]: MermaidArchifyElement;
  }
}
