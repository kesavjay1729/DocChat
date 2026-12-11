import express from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { extname } from "node:path";
import { db, tx, purge } from "./db.ts";
import { signup, login, logout, me, requireUser } from "./auth.ts";
import { ACCEPTED, startIngest } from "./ingest.ts";
import { answer } from "./rag.ts";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024, files: 1 } });

app.post("/api/auth/signup", signup);
app.post("/api/auth/login", login);
app.post("/api/auth/logout", logout);
app.get("/api/auth/me", requireUser, me);

app.get("/api/documents", requireUser, (req, res) => {
  const docs = db
    .prepare(
      `SELECT id, name, size, version, replaces_id, status, error, summary, warnings, pages, created_at
       FROM documents WHERE user_id = ? ORDER BY created_at DESC`,
    )
    .all(req.userId) as any[];
  res.json(docs.map((d) => ({ ...d, warnings: d.warnings ? JSON.parse(d.warnings) : [] })));
});

app.post("/api/documents", requireUser, upload.single("file"), (req, res) => {
  const f = req.file;
  if (!f) return res.status(400).json({ error: "No file uploaded" });
  // Multer decodes filenames as latin1.
  const name = Buffer.from(f.originalname, "latin1").toString("utf8").slice(0, 200);
  const ext = extname(name).toLowerCase();
  if (!ACCEPTED[ext]) return res.status(400).json({ error: "Supported files: PDF, DOCX, TXT, MD" });
  if (ext === ".pdf" && f.buffer.subarray(0, 5).toString() !== "%PDF-") return res.status(400).json({ error: "That file is not a valid PDF" });
  const replacesId = typeof req.body?.replacesId === "string" && req.body.replacesId ? req.body.replacesId : undefined;
  const id = startIngest(req.userId, { name, ext, size: f.size, buffer: f.buffer }, replacesId);
  res.status(202).json({ id });
});

app.delete("/api/documents/:id", requireUser, (req, res) => {
  const found = tx(() => {
    // Answers drawn from this document go with it: they contain its text.
    db.prepare(
      `DELETE FROM messages WHERE user_id = ? AND id IN (SELECT message_id FROM message_sources WHERE document_id = ?)`,
    ).run(req.userId, req.params.id);
    return db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(req.params.id, req.userId).changes > 0;
  });
  if (!found) return res.status(404).json({ error: "Not found" });
  purge();
  res.json({ ok: true });
});

app.get("/api/messages", requireUser, (req, res) => {
  const rows = db
    .prepare("SELECT id, role, content, citations FROM messages WHERE user_id = ? ORDER BY created_at, rowid")
    .all(req.userId) as any[];
  res.json(rows.map((m) => ({ id: m.id, role: m.role, content: m.content, ...(m.citations ? JSON.parse(m.citations) : {}) })));
});

app.delete("/api/messages", requireUser, (req, res) => {
  db.prepare("DELETE FROM messages WHERE user_id = ?").run(req.userId);
  res.json({ ok: true });
});

app.post("/api/chat", requireUser, async (req, res) => {
  const question = String(req.body?.question ?? "").trim();
  if (!question || question.length > 2000) return res.status(400).json({ error: "Question must be 1-2000 characters" });
  res.json(await answer(req.userId, question));
});

app.delete("/api/account", requireUser, (req, res) => {
  db.prepare("DELETE FROM users WHERE id = ?").run(req.userId); // cascades to sessions, documents, chunks, messages
  purge();
  res.clearCookie("sid").json({ ok: true });
});

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "File too large (max 30 MB)" });
  if (err?.expose) return res.status(err.status ?? 400).json({ error: err.message }); // only errors we raised ourselves
  if (err?.status === 429) return res.status(503).json({ error: "The AI service is busy (rate limit). Please wait a minute and try again." });
  console.error(err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`api listening on http://localhost:${port}`));
