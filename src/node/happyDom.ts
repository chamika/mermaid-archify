/** The parts of a happy-dom window repaired here. */
interface DomWindow {
  Node: { prototype: object };
  DOMParser: { prototype: object };
}

const repaired = new WeakSet<object>();

/**
 * happy-dom differs from browsers in two ways that lose label text in Mermaid's
 * sanitizer (DOMPurify). Both are put right on the given window:
 * - `nodeName` read through `Node.prototype` is always empty, so DOMPurify takes
 *   `<body>` and text nodes for unknown elements and removes them.
 * - Its HTML parser drops a `<` that opens no tag (`n <= 3`, `x <5`), which in HTML is text.
 */
export function repairDom(win: DomWindow): void {
  const node = win.Node.prototype;
  if (!repaired.has(node)) {
    repaired.add(node);
    Object.defineProperty(node, 'nodeName', {
      configurable: true,
      get(this: object) {
        for (let p = Object.getPrototypeOf(this); p && p !== node; p = Object.getPrototypeOf(p)) {
          const own = Object.getOwnPropertyDescriptor(p, 'nodeName');
          if (own?.get) return own.get.call(this);
        }
        return '';
      },
    });
  }
  const parser = win.DOMParser.prototype as { parseFromString(text: string, type: string): unknown };
  if (!repaired.has(parser)) {
    repaired.add(parser);
    const parse = parser.parseFromString;
    parser.parseFromString = function (text, type) {
      return parse.call(this, type === 'text/html' ? String(text).replace(/<(?![a-z/!?])/gi, '&lt;') : text, type);
    };
  }
}
