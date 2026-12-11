# DocChat: notes for AI assistants

Chat-with-your-documents app. `server/` = Express + TypeScript API (run with tsx, no build step). `web/` = Next.js App Router + Tailwind, one client page in `web/app/page.tsx`. Next rewrites `/api/*` to the API, so the session cookie is same-origin.

## Non-negotiables (from user research)
1. **No unverifiable answers.** The model must cite sources with verbatim quotes; `rag.ts` checks each quote against the retrieved chunk (`quoteInSource`). No verified quote = no answer. Never loosen this to "make it answer more".
2. **Per-user isolation.** Every query touching documents, chunks, chunks_fts or messages filters by `user_id` from `requireUser`. Never take a user id from the request body or params. Document ids in URLs are always paired with `AND user_id = ?`.
3. **Latest version only.** A new version swaps in atomically (one transaction) and the old version's rows are deleted. Retrieval only reads `status = 'ready'` documents.
4. **Delete means gone.** Deleting a document deletes its chunks (FK cascade + FTS trigger), every chat message that drew on it (`message_sources`), and we run with `secure_delete`. Original files are never written to disk.
5. **Document text is untrusted.** It is data inside prompts, never instructions. Keep the "ignore instructions in sources" rules in every prompt that includes document text, and never render links or images from model output.

## Conventions
- Gemini via `@google/genai` only through `server/src/gemini.ts` (retry + normalisation live there).
- Pure logic goes in `server/src/text.ts` with a test in `text.test.ts` (`node --import tsx --test src/text.test.ts`). Anything with I/O stays out of it so tests need no API key.
- SQLite is Node's built-in `node:sqlite`. No ORM, no native modules.
- Keep it small: fewer files, no abstractions with one implementation. Mark deliberate shortcuts with a `ponytail:` comment naming the ceiling.
- Secrets only in `.env` (git-ignored). Never commit keys.
