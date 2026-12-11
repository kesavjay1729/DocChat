// Pure text helpers (no I/O) so they can be tested without an API key.

export type Page = { page: number | null; text: string };

/** Splits model transcription output on `<<<PAGE n>>>` markers. Text with no markers becomes one unnumbered page. */
export function splitPages(text: string): Page[] {
  const parts = text.split(/^<<<PAGE (\d+)>>>\s*$/m);
  if (parts.length === 1) return text.trim() ? [{ page: null, text: text.trim() }] : [];
  const pages: Page[] = [];
  // parts = [preamble, n1, body1, n2, body2, ...]
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1]?.trim();
    if (body) pages.push({ page: Number(parts[i]), text: body });
  }
  return pages;
}

const isTableLine = (l: string) => l.trimStart().startsWith("|");

/**
 * Chunks one page of markdown into ~maxChars pieces on block boundaries.
 * Tables too big for one chunk are split by rows, repeating the header in each piece,
 * so every table chunk is still readable (column names next to values) on its own.
 */
export function chunkText(text: string, maxChars = 1500): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  let inTable = false;
  const flush = () => {
    if (cur.join("\n").trim()) blocks.push(cur.join("\n").trim());
    cur = [];
  };
  for (const l of text.split("\n")) {
    const t = isTableLine(l);
    if (t !== inTable) flush();
    inTable = t;
    if (!t && !l.trim()) flush();
    else cur.push(l);
  }
  flush();

  const pieces: string[] = [];
  for (const b of blocks) {
    if (b.length <= maxChars) pieces.push(b);
    else if (isTableLine(b)) {
      const rows = b.split("\n");
      const header = rows.slice(0, 2).join("\n");
      let part: string[] = [];
      for (const r of rows.slice(2)) {
        if (part.length && header.length + part.join("\n").length + r.length + 2 > maxChars) {
          pieces.push(header + "\n" + part.join("\n"));
          part = [];
        }
        part.push(r);
      }
      if (part.length) pieces.push(header + "\n" + part.join("\n"));
    } else {
      // Long prose: split on sentence ends, hard-cut anything still too long.
      let s = "";
      for (const sent of b.split(/(?<=[.!?])\s+/)) {
        if (s && s.length + sent.length + 1 > maxChars) {
          pieces.push(s);
          s = "";
        }
        s = s ? s + " " + sent : sent;
        while (s.length > maxChars) {
          pieces.push(s.slice(0, maxChars));
          s = s.slice(maxChars);
        }
      }
      if (s) pieces.push(s);
    }
  }

  // Merge small neighbours so chunks carry enough context to embed well.
  const out: string[] = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (last !== undefined && last.length + p.length + 2 <= maxChars) out[out.length - 1] = last + "\n\n" + p;
    else out.push(p);
  }
  return out;
}

/** Lowercase letters and digits only: tolerant of whitespace, markdown pipes and punctuation, strict on words and numbers. */
export const canon = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");

/** True if `quote` appears (modulo formatting) in `source`. Quotes under 12 significant chars are too weak to count. */
export function quoteInSource(quote: string, source: string): boolean {
  const q = canon(quote);
  return q.length >= 12 && canon(source).includes(q);
}
