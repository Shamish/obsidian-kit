import assert from "node:assert/strict";
import { test } from "node:test";
import { patchSection } from "../src/core/markdown.js";

test("moves a subtree up one level, preserving CRLF, fenced headings and EOF", () => {
  const source = "# A\r\n## X\r\n### Y\r\n~~~\r\n# example\r\n~~~\r\n# B";
  assert.equal(patchSection(source, "move_section", {
    target: "A::X", destination: "B", position: "after",
  }), "# A\r\n# B\r\n# X\r\n## Y\r\n~~~\r\n# example\r\n~~~");
});

test("rejects ambiguous targets, cycles and level overflow", () => {
  const source = "# A\n## X\n# B\n## X\n###### Deep";
  assert.throws(() => patchSection(source, "swap_sections", { target: "X", other: "B" }), /found 2|найдено 2/);
  assert.throws(() => patchSection(source, "move_section", {
    target: "B", destination: "B::X", position: "first_child",
  }), /inside source|внутри исходного/);
  assert.throws(() => patchSection(source, "insert_section", {
    target: "Deep", position: "last_child", title: "Child",
  }), /exceeds six|превышает шесть/);
});
