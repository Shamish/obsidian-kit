---
name: json-canvas
description: Create or edit JSON Canvas (.canvas) boards, mind maps, and flowcharts.
---

# JSON Canvas

Start with `{"nodes": [], "edges": []}`. For edits, parse the existing file and preserve unrelated objects, IDs and node order (back to front). Generate unique 16-character hex IDs for new nodes and edges.

- Each node needs `id`, `type`, and integer pixel geometry (`x`, `y`, `width`, `height`). Text, file and link nodes require `text`, `file` (vault-relative path) and `url` respectively. Put groups behind their members. Allow 50–100 px between neighboring nodes.
- Each edge needs `id`, `fromNode` and `toNode`. Optional sides are top/right/bottom/left and ends are none/arrow. Colors are strings: presets `"1"`–`"6"` or hex.
- Parse the result as JSON, check ID uniqueness across both arrays, and resolve both endpoints of every edge.

See [node and edge fields, colors and sizing](references/schema.md) for optional attributes or [complete examples](references/EXAMPLES.md) for board layouts.
