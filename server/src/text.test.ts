import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, quoteInSource, splitPages } from "./text.ts";

test("splitPages reads markers and ignores preamble", () => {
  const pages = splitPages("Sure!\n<<<PAGE 3>>>\nalpha\n<<<PAGE 4>>>\n\n<<<PAGE 5>>>\nbeta");
  assert.deepEqual(pages, [
    { page: 3, text: "alpha" },
    { page: 5, text: "beta" },
  ]);
  assert.deepEqual(splitPages("plain text"), [{ page: null, text: "plain text" }]);
});

test("big tables split by rows with header repeated", () => {
  const header = "| Item | Price |\n|---|---|";
  const rows = Array.from({ length: 200 }, (_, i) => `| widget-${i} | ${i}.00 |`).join("\n");
  const chunks = chunkText(`Intro paragraph.\n\n${header}\n${rows}`, 500);
  const tableChunks = chunks.filter((c) => c.includes("widget-"));
  assert.ok(tableChunks.length > 1);
  for (const c of tableChunks) {
    assert.ok(c.includes("| Item | Price |"), "every table chunk keeps the header");
    assert.ok(c.length <= 600);
  }
  assert.ok(chunks.join("\n").includes("widget-199"), "no rows lost");
});

test("long prose stays under the limit", () => {
  const text = "This is a sentence about contracts. ".repeat(300);
  for (const c of chunkText(text, 800)) assert.ok(c.length <= 800);
});

test("quote verification tolerates formatting, not changed words", () => {
  const src = "| Notice period | 30 days |\nThe tenant must give **written** notice.";
  assert.ok(quoteInSource("Notice period: 30 days", src));
  assert.ok(quoteInSource("The tenant must give written notice", src));
  assert.ok(!quoteInSource("Notice period: 60 days", src));
  assert.ok(!quoteInSource("30 days", src), "too short to be evidence");
});
