import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalAnchor,
  collectTags,
  extractLinks,
  extractOutline,
  parseFrontmatter,
  patchMarkdown,
  sliceSection,
  updateFrontmatterProps,
} from "../src/core/markdown";

describe("markdown helpers", () => {
  const sample = [
    "---",
    "type: note",
    "Статус: draft",
    "tags:",
    "  - topic/research",
    "  - example",
    "---",
    "",
    "# Заголовок 1",
    "",
    "Текст со ссылкой [[Другая Заметка|алиас]] и ![[Схема#Раздел]] и #inline/тег.",
    "",
    "```bash",
    "#not_a_tag [[NotALink]]",
    "```",
    "",
    "## Подраздел",
    "",
    "Важный абзац ^blk-42",
    "",
  ].join("\r\n");

  it("parses frontmatter, tags, links and outline with CRLF", () => {
    const parsed = parseFrontmatter(sample);
    assert.equal(parsed.hasFrontmatter, true);
    assert.equal(parsed.frontmatter.type, "note");
    assert.equal(parsed.frontmatter["Статус"], "draft");

    const tags = collectTags(parsed.frontmatter, parsed.body);
    assert.deepEqual(tags.sort(), ["example", "inline/тег", "topic/research"]);
    assert.equal(tags.includes("not_a_tag"), false);

    const links = extractLinks(parsed.body);
    assert.equal(links.length, 2);
    assert.equal(links[0].target, "Другая Заметка");
    assert.equal(links[1].isEmbed, true);
    assert.equal(links[1].anchor, "Раздел");

    const outline = extractOutline(sample);
    assert.deepEqual(outline.headings, ["Заголовок 1", "Заголовок 1::Подраздел"]);
    assert.deepEqual(outline.blocks, ["blk-42"]);
    assert.deepEqual(outline.frontmatterFields, ["tags", "type", "Статус"]);
    assert.equal(canonicalAnchor("Раздел `Один`!"), "раздел один!");
  });

  it("updates frontmatter via AST preserving dominant CRLF", () => {
    const res = updateFrontmatterProps(sample, {
      set: { Статус: "active", обновлено: "2026-11-26" },
      remove: ["missing_key"],
    });
    assert.equal(res.after["Статус"], "active");
    assert.equal(res.after["обновлено"], "2026-11-26");
    assert.deepEqual(res.notFound, ["missing_key"]);
    assert.match(res.text, /\r\n/);
    assert.equal(res.text.includes("Статус: active"), true);
  });

  it("slices and patches heading and block sections", () => {
    const headingText = sliceSection(sample, "heading", "Заголовок 1::Подраздел");
    assert.equal(headingText, "Важный абзац ^blk-42");

    const blockText = sliceSection(sample, "block", "blk-42");
    assert.equal(blockText, "Важный абзац ^blk-42");

    const patched = patchMarkdown(sample, {
      targetType: "heading",
      target: "Заголовок 1::Подраздел",
      operation: "append",
      content: "Добавленная строка",
    });
    assert.match(patched, /Важный абзац \^blk-42\r\nДобавленная строка/);
  });

  it("inserts content below an unterminated final heading", () => {
    for (const operation of ["replace", "prepend", "append"] as const) {
      const text = patchMarkdown("# Final", {
        targetType: "heading",
        target: "Final",
        operation,
        content: "content",
      });
      assert.equal(sliceSection(text, "heading", "Final"), "content");
    }
  });

  it("preserves YAML scalar contents and BOM while updating frontmatter", () => {
    const text = "\uFEFF---\r\ndescription: |\r\n  ---\r\n  ...\r\n---\r\n\r\nBody\n";
    const added = updateFrontmatterProps(text, { set: { status: "active" } });
    assert.equal(added.after.description, "---\n...\n");
    assert.ok(added.text.startsWith("\uFEFF---\r\n"));
    assert.ok(added.text.endsWith("\r\n\r\nBody\n"));

    const removed = updateFrontmatterProps(text, { remove: ["description"] });
    assert.equal(removed.text, "\uFEFFBody\n");

    const created = updateFrontmatterProps("\uFEFFBody\n", { set: { status: "active" } });
    assert.equal(created.text, "\uFEFF---\nstatus: active\n---\n\nBody\n");
  });

  it("rejects malformed or non-map frontmatter and leaves missing-key removal untouched", () => {
    assert.throws(() => updateFrontmatterProps("---\n[unclosed\n---\n", { remove: ["x"] }), /YAML/);
    assert.throws(() => updateFrontmatterProps("---\n- value\n---\n", { set: { status: "active" } }), /YAML/);
    const text = "---\nstatus:  active\n---\nBody";
    assert.equal(updateFrontmatterProps(text, { remove: ["missing"] }).text, text);
  });

  it("handles nested fences, multi-backtick inline code, BOM, and frontmatter wikilinks", () => {
    const md = [
      "\uFEFF---",
      'parent: "[[MOC]]"',
      "refs:",
      "  - \"[[Ref Note|Алиас]]\"",
      "---",
      "",
      "````markdown",
      "```bash",
      "#not_tag_1 [[NotLink1]]",
      "```",
      "~~~",
      "#not_tag_2 [[NotLink2]]",
      "~~~",
      "````",
      "",
      "Вне блока: ``[[FakeLink]] #fake_tag`` и настоящая [[RealNote]] с #real_tag.",
      "",
    ].join("\n");

    const parsed = parseFrontmatter(md);
    assert.equal(parsed.hasFrontmatter, true);
    assert.equal(parsed.frontmatter.parent, "[[MOC]]");

    const tags = collectTags(parsed.frontmatter, parsed.body);
    assert.deepEqual(tags, ["real_tag"]);

    const links = extractLinks(md);
    assert.deepEqual(
      links.map((l) => l.target),
      ["MOC", "Ref Note", "RealNote"],
    );

    const outline = extractOutline(md);
    assert.deepEqual(outline.headings, []);
  });

  it("preserves leading newlines when removing missing key without frontmatter and enforces patchMarkdown rules", () => {
    const noFm = "\n\n# Заголовок\n\nТекст ^blk-42\n";
    const propRes = updateFrontmatterProps(noFm, { remove: ["absent"] });
    assert.equal(propRes.text, noFm);

    const blockPreserved = patchMarkdown(noFm, {
      targetType: "block",
      target: "blk-42",
      operation: "replace",
      content: "Обновлённый абзац",
    });
    assert.equal(blockPreserved.includes("Обновлённый абзац ^blk-42"), true);

    const blockWhole = patchMarkdown(noFm, {
      targetType: "block",
      target: "blk-42",
      operation: "replace",
      content: "Полная замена",
      targetScope: "markerAndContent",
    });
    assert.equal(blockWhole.includes("^blk-42"), false);
    assert.equal(blockWhole.includes("Полная замена"), true);

    assert.throws(
      () =>
        patchMarkdown(noFm, {
          targetType: "heading",
          target: "   ",
          operation: "append",
          content: "text",
          createTargetIfMissing: true,
        }),
      /пустым|cannot be empty/,
    );

    assert.throws(
      () =>
        patchMarkdown(noFm, {
          targetType: "frontmatter",
          target: "missing",
          operation: "append",
          content: "val",
          createTargetIfMissing: false,
        }),
      /не найден|not found/,
    );
  });
});
