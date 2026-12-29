# Audit, 29 December 2026

Whole-repo audit of `main` at `eb09e91`: bugs, security, dependencies, performance and
missing tests. Every finding was reproduced (against the built CLI, a unit test or real
Chrome) unless it says otherwise. Baseline before any change: build clean, 2,478 unit and
corpus tests and 504 browser tests passing.

Findings are ranked by impact. Each fix is one commit on `feat/audit-fixes`, with tests.

## Findings

| # | Impact | Area | Finding | Status |
|---|---|---|---|---|
| 1 | High | Bug | A group sharing its id with a node, or groups nested in each other, exhaust memory or crash | Fixed |
| 2 | High | Bug | CLI, library and Markdown plugins drop label text before the first tag, and `<=` | Fixed |
| 3 | High | Bug | Sequence and state labels lose the text between `<` and `>` | Fixed |
| 4 | High | Security | Vulnerable runtime dependencies: `dompurify`, `es-toolkit`, `ws` | Fixed |
| 5 | High | Security | Critical advisory in the Vite dev server | Fixed |
| 6 | High | Bug | PNG from the CLI draws Polish, Czech, Turkish… letters as empty boxes | Fixed |
| 7 | Medium | Security | A malformed or hostile Scene can hang or crash the page that embeds it | Fixed |
| 8 | Medium | Bug | A class or icon named `constructor` crashes rendering; `#constructor;` prints JavaScript source | Fixed |
| 9 | Medium | Bug | Large diagrams get a share link that opens as nothing | Fixed |
| 10 | Medium | Bug | `<mermaid-archify>` error messages vanish when the page's theme changes | Fixed |
| 11 | Medium | Bug | A sequence diagram without participants has width `-Infinity` | Fixed |
| 12 | Medium | Bug | markdown-it: a dead render worker stalls the build for 60 s per diagram | Fixed |
| 13 | Medium | Performance | Dragging a node on a large diagram with pins takes about 0.3 s a frame | Fixed |
| 14 | Medium | Bug | One failed lazy download breaks rendering until the page is reloaded | Fixed |
| 15 | Medium | CI | The deploy job fails on every Dependabot PR | Fixed |
| 16 | Medium | Tests | `pages-cleanup.mjs`, which deletes deployments, has no tests | Fixed |
| 17 | Medium | Bug | With several diagrams on a page, one layout timing out stalls the others; the code has no tests | Fixed |
| 18 | Low | Bug | A control character in a label makes the SVG invalid and PNG export fail | Fixed |
| 19 | Low | Bug | `el.scene = …` set before the element's script loads is ignored | Fixed |
| 20 | Low | Bug | Pasting a share link into an open tab ignores its `focus` | Fixed |
| 21 | Low | Bug | CLI: a glob at the filesystem root writes outside `--out-dir` | Fixed |
| 22 | Low | Bug | An interrupted run leaves a truncated font that later runs load (source checkouts only) | Fixed |
| 23 | Low | Dependencies | Development tools behind on minor releases | Fixed |
| 24 | Low | Dependencies | `elkjs` 0.12.0 → 0.12.2 | Fixed |
| 25 | Low | Dependencies | `mermaid` 12.2.0 → 12.4.1; the README names the wrong pinned version | Fixed |
| 26 | Low | Docs | `docs/embedding.md` leaves out the `print` theme | Fixed |

### Details

**1. Id collisions and group cycles.** `namespace Foo { class Foo }` makes the class its own
parent: `siblingOrder` walks up forever until the array hits its size limit (seconds, and
gigabytes). `namespace Foo` beside `class Foo`, and an ER subgraph named after an entity,
crash with a TypeError. Two ER or flowchart subgraphs that contain each other overflow the
stack. In the app this happens on the main thread, while typing.

**2. Headless labels.** `A["a <b>bold</b>"]` renders as `bold`, and `A["n <= 3, m >= 4"]` as
`= 4`; Chrome shows both whole. DOMPurify reads `nodeName` through `Node.prototype`, where
happy-dom returns an empty string, so it removes `<body>` and the first text as unknown
elements. happy-dom's HTML parser also drops `<` before `=`. The unit tests run on happy-dom too, so
they could not notice; five of them even relied on a crash that only this bug causes.

**3. `<` in sequence and state labels.** `A->>B: x < 5 and y > 3` renders as `x 3`, in the app
too: `cleanLabel` removes anything between `<` and `>`, tag or not.

**4. Runtime dependencies.** `npm audit --omit=dev`: three high. `dompurify` ≤ 3.4.18
(template bypass) and `es-toolkit` < 1.53.1 (code injection through `template`) come with
Mermaid, `ws` ≤ 8.22.2 (memory exhaustion) with happy-dom. No reachable path was found here
(the template options are not used and no socket is opened). The lockfile decides what the
site and the bundled element ship; projects that install the package resolve their own copies,
and Mermaid's ranges already allow the fixed versions.

**5. Vite 8.3.0–8.3.6.** Remote code execution through a dev server exposed to the network.
`npm run dev` binds to localhost, so this needs `--host`.

**6. PNG glyphs.** The bundled JetBrains Mono is the Latin-1 subset, but `BEYOND_LATIN` treats
everything up to U+024F, and all of U+2000–206F, as covered, so system fonts are not loaded
for `ł`, `č`, `ş`, `ő`…

**7. Scenes from outside.** `normalizeScene` promises a scene that is safe to render, but lets
through groups that are each other's parent (clicking a node inside loops forever) and
malformed compartments (a crash while rendering).

**8. Prototype keys.** Lookup tables are plain objects read with `table[key]`, so the key
`constructor` finds `Object`. Affects classes, architecture icons and entities.

**9. Share links.** Links over 32,768 packed characters are refused on open, but still
created, with "Share link copied".

**10. Element messages.** A theme change repaints without the error text. The same goes for
the `controls` attribute and for moving the element.

**11. Empty sequence.** Seen in the app right after typing `sequenceDiagram`: invalid SVG
attributes and console errors. A block without participants does it too.

**12. Dead worker.** The code expects `worker.threadId` to turn `-1`, but that needs the event
loop, which is blocked while waiting, so every failure takes the full timeout.

**13. Pins.** Every pin is applied again on every frame of a drag: 40 pins on a 480-edge diagram
take 290 ms. Most of it goes into testing each candidate route against each node, some into
deep-copying the scene once per pin.

**14. Lazy imports.** The promise for Mermaid and for the icon table is kept even when it
rejects, so a brief network failure lasts until a reload. Found by reading.

**15. Dependabot.** Its runs get no secrets, so `wrangler` has no API token (seen on PR #40).
A permanently red check hides real failures.

**17. Shared ELK worker.** Found while writing the missing tests. A layout that timed out ended
the shared worker, and with it the other elements' layouts: they waited out their own 20 s,
then ended the *new* worker as well.

**22. Fonts.** Written straight to their final path in the temp folder, and any existing file
is trusted.

## Not fixed, and why

Left for a decision, or not worth the risk now.

- **Major upgrades**: `mermaid` 13, `preact` 11, `elkjs` 0.13 and `@fontsource/jetbrains-mono`
  6. Each can change parsing, layout or text widths, so each deserves its own PR with a
  visual review.
- **`@preact/preset-vite`'s advisories** (`css-select`, `domutils`, `node-html-parser`): the
  only fix npm offers is a downgrade to 2.9.4. They are used only for prerendering at build
  time, which this repo does not do.
- **Diagrams over 500 edges** are refused with Mermaid's own message, which suggests a setting
  users cannot reach. Raising `maxEdges` is easy, but how much layout time to allow is a
  product decision.
- **Headless layout has no timeout.** ELK runs in-process, so a very dense graph can block a
  build for a long time. Moving it to a worker changes how the library behaves.
- **`--inline-styles` is silently ignored** for HTML and PNG, whereas `--embed-fonts` is a
  usage error. Making it an error could break existing scripts.
- **npm updates are not automated**: `dependabot.yml` covers only GitHub Actions, possibly on
  purpose.
- **The Markdown plugins' caches never shrink.** Only matters in a dev server left running
  through thousands of edits.
