/**
 * Keeps article HTML that the rich-text editor cannot represent.
 *
 * TipTap drops everything outside its schema: images, styled product boxes,
 * figures, button links. Editing one word in the visual editor used to strip
 * them from the saved article. Each top-level block that contains such markup is
 * now carried through the editor as one locked block holding its original HTML.
 *
 *   stored HTML --toEditorHtml--> editor --fromEditorHtml--> stored HTML
 *
 * The conversion happens on load and save only, so text pasted from elsewhere
 * is still cleaned down to plain formatting.
 */

import { Extension, Node } from "@tiptap/core";

const MARKER = "data-preserved-html";

/** Tags the editor can represent, with the attributes it keeps on each. */
const EDITABLE: Record<string, readonly string[]> = {
  p: [],
  h1: ["id"],
  h2: ["id"],
  h3: ["id"],
  h4: ["id"],
  h5: ["id"],
  h6: ["id"],
  ul: [],
  ol: ["start", "type"],
  li: [],
  blockquote: [],
  hr: [],
  br: [],
  strong: [],
  b: [],
  em: [],
  i: [],
  u: [],
  s: [],
  code: [],
  a: ["href", "target", "rel", "class", "title"],
};

function isEditable(element: Element): boolean {
  return [element, ...element.querySelectorAll("*")].every((el) => {
    const kept = EDITABLE[el.localName];
    return kept !== undefined && el.getAttributeNames().every((name) => kept.includes(name));
  });
}

function parse(html: string): HTMLElement {
  return new DOMParser().parseFromString(html, "text/html").body;
}

/** Wraps the blocks the editor would damage. Call on HTML going into the editor. */
export function toEditorHtml(html: string): string {
  // The editor only exists in the browser; on the server the value is unused.
  if (typeof DOMParser === "undefined") return html;
  const body = parse(html);
  for (const element of [...body.children]) {
    if (isEditable(element)) continue;
    const marker = body.ownerDocument.createElement("div");
    marker.setAttribute(MARKER, element.outerHTML);
    element.replaceWith(marker);
  }
  return body.innerHTML;
}

/** Puts the original blocks back. Call on HTML coming out of the editor. */
export function fromEditorHtml(html: string): string {
  if (!html.includes(MARKER)) return html;
  const body = parse(html);
  for (const marker of body.querySelectorAll(`[${MARKER}]`)) {
    const original = parse(marker.getAttribute(MARKER) ?? "");
    marker.replaceWith(...original.childNodes);
  }
  // The editor keeps an empty paragraph after a closing locked block so there is
  // somewhere to type; it is not part of the article.
  const last = body.lastElementChild;
  if (last?.localName === "p" && !last.hasChildNodes()) last.remove();
  return body.innerHTML;
}

/** Copy for display inside the editor: nothing in it can run or navigate. */
function previewNodes(html: string): ChildNode[] {
  const body = parse(html);
  body
    .querySelectorAll("script, style, iframe, object, embed, link, meta, base, form")
    .forEach((el) => el.remove());
  for (const el of body.querySelectorAll("*")) {
    for (const name of el.getAttributeNames()) {
      if (name.startsWith("on") || name === "href" || name === "id") el.removeAttribute(name);
    }
  }
  return [...body.childNodes];
}

export const PreservedBlock = Node.create({
  name: "preservedBlock",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      html: {
        default: "",
        parseHTML: (element) => element.getAttribute(MARKER) ?? "",
        renderHTML: (attributes) => ({ [MARKER]: attributes.html }),
      },
    };
  },

  parseHTML() {
    return [{ tag: `div[${MARKER}]` }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", HTMLAttributes];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.className = "rte-preserved";
      const label = document.createElement("span");
      label.className = "rte-preserved-label";
      label.textContent = "Image or styled block. Edit it in the HTML tab.";
      const preview = document.createElement("div");
      preview.inert = true;
      preview.append(...previewNodes(node.attrs.html));
      dom.append(label, preview);
      return { dom };
    };
  },
});

/** Keeps heading anchors, which tables of contents and shared links point at. */
export const HeadingId = Extension.create({
  name: "headingId",
  addGlobalAttributes() {
    return [
      {
        types: ["heading"],
        attributes: {
          id: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("id"),
            renderHTML: (attributes) => (attributes.id ? { id: attributes.id } : {}),
          },
        },
      },
    ];
  },
});
