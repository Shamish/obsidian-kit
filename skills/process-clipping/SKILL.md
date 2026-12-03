---
name: process-clipping
description: Condense a raw Obsidian clipping using the preferred language and output mode («обработай клиппинг», «переведи и сожми»).
---

Use the supplied file path or the clipping identified in context. Ask if ambiguous. Read the source and `vault_status().workflows`. Explicit instructions and vault conventions take priority. Use `clippingLanguage` or keep the source language. With `clippingOutput: "replace"` rewrite the same note. Otherwise create a sibling summary with a distinct title and a link to the original, without overwriting any file. Preserve source attribution, links, technical details and factual meaning.

By default, use the vault's native structure or a short Markdown summary. Do not impose a fixed outline. For a copy, use create mode without force and avoid duplicating unique note identifiers.

Only for `clippingLayout: "summary"` or an explicit request for this layout, follow the format below. Localize headings, labels and attribution to the chosen language. The examples are Russian.

1. For in-place edits preserve every frontmatter field. When translating, translate only `title` (concise, factual) and `description` (one sentence). Keep source metadata and tags intact.
2. Under `## Ресурсы`, collect all body links as bullets using descriptive labels. Group related tools, libraries and services on one line with ` · `.
3. Under `## Конспект`, organize facts, figures, advice and conclusions by topic with `###` headings. Use tables for price, feature or option comparisons. Condense first-person impressions in the author's voice and retain technical terms such as VRAM and inference. Omit timestamps as headings, filler, repetition, greetings and promotion. Add no opinions of your own.
4. Collapse promotional, social and hashtag material into one final attribution line, using source details when present: `> *Источник: [Канал/Автор](url_источника). При поддержке X.*`

Report the resulting path in one line.
