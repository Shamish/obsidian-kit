import type { DOMPurify } from "dompurify";

/** Export a read-only document, retaining native math and diagram markup. */
export function sanitizePreview(purifier: DOMPurify, html: string): string {
  return purifier.sanitize(html, {
    CUSTOM_ELEMENT_HANDLING: {
      tagNameCheck: /^mjx-[a-z0-9-]+$/,
      attributeNameCheck:
        /^(?:jax|display|overflow|breakable|size|space|ic|height|width|depth|texclass|scriptlevel|displaystyle|mathvariant)$/,
      allowCustomizedBuiltInElements: false,
    },
    // Mermaid uses SVG foreignObject for HTML labels. DOMPurify still walks and
    // sanitizes every HTML descendant; this does not allow scripts or handlers.
    ADD_TAGS: ["foreignObject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true, "annotation-xml": true },
    ADD_ATTR: ["data-preview-link"],
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "form",
      "video",
      "audio",
    ],
    FORBID_ATTR: ["srcdoc", "formaction"],
  });
}
