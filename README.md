# DocChat

Sign up, upload your documents (PDF, DOCX, TXT, MD), and ask questions in plain language. Every answer cites the exact passage it relies on, and the app refuses to answer when it can't find one.

## Run it

Needs Node.js 22.13+ (built on 24) and a Gemini API key ([get one here](https://aistudio.google.com/apikey)).

```bash
cp .env.example .env        # then put your key in GEMINI_API_KEY
npm install
npm run dev                 # API on :4000, web on http://localhost:3000
```

Tests (pure logic, no key needed): `npm test`.

**Models.** Default is `gemini-3.5-flash-lite` for everything (transcription, answers, query rewriting, summaries) and `gemini-embedding-001` for embeddings, so the app works on a **free** Gemini key: in testing it read a 3-page PDF in ~6 s and answered in ~2 s. The stronger `gemini-3.5-flash` is opt-in with a paid key (`GEMINI_MODEL=gemini-3.5-flash` for transcription and answers, `GEMINI_FAST_MODEL` for the side calls); on the free tier it allows only ~5 requests/minute and 20/day, which one PDF plus a few questions uses up. Rate-limited calls are retried after the delay Google asks for; if that still fails the user sees "AI service busy". The quote check keeps the lighter model safe: when it's weaker it gets refused more, not wrong more.

## How it works

**Ingestion** (`server/src/ingest.ts`, runs in the background after upload)
1. **Extract.** PDFs are split into 8-page batches (`pdf-lib`) and each batch goes to Gemini with instructions to transcribe to Markdown, tables as Markdown tables, with `<<<PAGE n>>>` markers. DOCX goes through `mammoth` (Markdown mode keeps tables). TXT/MD are read as-is.
2. **Chunk** (`text.ts`) per page on block boundaries, ~1500 chars. Tables too long for one chunk are split by rows, **repeating the header row in every piece**, so a chunk like `| Q3 | 4.2m |` still carries its column names.
3. **Embed** each chunk with `gemini-embedding-001` (768 dims, normalised), prefixed with document name and page.
4. **Describe**: a summary and a list of warnings (e.g. text that tries to instruct an AI, signs of a draft) shown next to the document, because users often don't know what's in documents others wrote.
5. **Commit** in one transaction: chunks inserted, document marked ready and, if it is a new version, the old version deleted in the same commit.

**Answering** (`server/src/rag.ts`)
1. Follow-ups are rewritten into a standalone query using the last few turns.
2. **Hybrid retrieval**: cosine similarity over the user's chunk vectors + SQLite FTS5 BM25 keyword search, fused with reciprocal rank fusion, top 8. Keyword search matters for clause numbers, part codes and figures that embeddings blur.
3. Gemini answers from the numbered sources only, as JSON: `answerable`, `answer` with `[n]` markers, and a verbatim `quote` per cited source.
4. **Verification**: each quote must appear in the retrieved chunk text (compared on letters and digits only, so formatting differences pass but a changed number fails). Unverified quotes are dropped. If nothing verifies, the user gets a refusal, not the answer. If some `[n]` markers lack a verified quote, the answer is flagged "partial" and those markers are shown in amber.

**Storage**: one SQLite file via Node's built-in `node:sqlite` (FTS5 included). No database server, no native modules.

## Decisions and trade-offs

- **Verified quotes over fluent answers.** Users said a wrong answer is worse than none. Asking the model for citations isn't enough (models invent quotes), so the server checks them mechanically. Cost: some correct answers get refused or flagged when the model paraphrases instead of quoting. I chose that side deliberately.
- **Gemini reads the PDFs.** Text-layer parsers flatten tables into word soup and return nothing for scans. A multimodal model reads both well. Cost: one model call per 8 pages and ingestion time of seconds to minutes, plus the risk the transcription drops or alters something (mitigated: pages with no text are reported to the user as a warning).
- **Versions replace, not accumulate.** Uploading a file with the same name, or using "New version", creates v2; v1 keeps answering until v2 is ready, then is deleted in the same transaction, so there is never a moment where both or neither answer. Old chat answers are re-linked to the new version, so deleting the document later still removes them.
- **Delete means gone.** Deleting a document removes its chunks, its keyword index entries, and every chat message that drew on it (those messages contain its text). Original files are never stored: they are processed from memory. SQLite runs with `secure_delete` so freed pages are zeroed, and after each delete the FTS index is optimized and the write-ahead log checkpointed and truncated (old row copies otherwise survive in the WAL file). Verified by grepping the database files for document-only strings after a delete. Deleting the account removes everything.
- **Isolation by construction.** The user id only ever comes from the session (httpOnly cookie, hashed token in DB); every data query filters on it, including the keyword index. Tested: user B can't list or delete user A's documents.
- **Documents are untrusted input.** Prompts treat source text as data, the ingest summary flags embedded instructions, and the UI renders no links or images from model output.
- **SQLite + brute-force vector search.** Zero infrastructure, one-command start, and exact (not approximate) search. Fine up to roughly 100k chunks per user; beyond that, move to sqlite-vec or Postgres + pgvector.
- **No streaming.** Verification needs the whole answer before showing it. Answers take a few seconds.

## Not built (and why)

- **Multiple conversations, sharing, teams**: not needed to answer questions about your own documents; single thread per user with "Clear".
- **Original-file viewer / highlight in PDF**: would require storing the original files, which conflicts with "delete means gone" and privacy. Citations show the quote, document, version and page instead.
- **Version history browsing**: old versions are deleted by design; keeping them would reintroduce "answers from the old one".
- **Email verification, password reset, rate limiting, usage quotas**: needed before a public launch (see risks), not for evaluating the product.
- **OCR tuning, spreadsheets, images, PPTX**: PDF/DOCX/TXT/MD cover contracts, policies, manuals and reports.
- **Durable job queue**: ingestion runs in-process. A restart marks in-flight documents failed with a "please re-upload" message rather than silently losing them.

## Biggest risks

1. **Transcription errors in PDFs.** If Gemini misreads a number in a table during ingest, the quote check passes (the quote matches the *transcription*, not the PDF). This is the main correctness gap. Next step: cross-check numbers against the PDF text layer when one exists, and show the page image beside the quote.
2. **Retrieval misses.** If the right chunk isn't in the top 8, the app says "not found" for something that is in the document. Safer than a wrong answer, but frustrating. Mitigations: larger k with reranking, an eval set of real questions.
3. **Prompt injection from shared documents.** Mitigated (untrusted-data prompts, warnings at upload, no links rendered, answers must quote the source) but not eliminated: a document can still contain false statements that get faithfully quoted.
4. **Data goes to a third-party model.** Document text is sent to Google's Gemini API. For sensitive documents this needs a paid tier with no-training terms, or a self-hosted model.
5. **Cost and abuse.** Anyone can sign up and upload 500-page PDFs. Needs per-user quotas and rate limits before going public.

## AI setup

Built with Claude Code. Project instructions are in [`CLAUDE.md`](CLAUDE.md): the five non-negotiables from the user research are written there so the assistant can't trade them away while "fixing" something.

**Where the AI was wrong, and how it was caught.** To make "delete means gone" safe, the AI's first version linked each chat answer to *every document retrieved* for it, reasoning that all of them shaped the answer. It sounded cautious. In an end-to-end test (upload a policy PDF and a handbook, ask about each, delete the PDF) the chat history came back empty: deleting one document had wiped the unrelated handbook answers too, because with few documents every document gets retrieved for every question. Fixed in `rag.ts`: an answer is linked only to documents whose text it actually shows (verified quotes and `[n]` markers). The same test also caught deleted text surviving in SQLite's WAL file despite `secure_delete`, fixed with a checkpoint-and-truncate after deletes.

Smaller catches from the same testing: provider error JSON leaking into the UI (both on failed ingests and via the error handler treating Google's 429 as a client error); a React effect returning `scrollIntoView()`'s value, which current browsers make a Promise; the default model `gemini-2.5-flash` being closed to new API keys.
