"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type User = { id: string; email: string };
type Doc = {
  id: string;
  name: string;
  size: number;
  version: number;
  replaces_id: string | null;
  status: "processing" | "ready" | "failed";
  error: string | null;
  summary: string | null;
  warnings: string[];
  pages: number | null;
  created_at: string;
};
type Citation = { n: number; documentId: string; documentName: string; version: number; page: number | null; quote: string };
type Msg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: "answered" | "partial" | "not_found" | "unverified" | "no_documents";
  citations?: Citation[];
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: init?.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init?.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status });
  return data as T;
}

export default function Home() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  useEffect(() => {
    api<User>("/auth/me").then(setUser, () => setUser(null));
  }, []);
  if (user === undefined) return <div className="p-8 text-zinc-500">Loading…</div>;
  if (!user) return <AuthForm onDone={setUser} />;
  return <App user={user} onLogout={() => setUser(null)} />;
}

function AuthForm({ onDone }: { onDone: (u: User) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onDone(await api<User>(`/auth/${mode}`, { method: "POST", body: JSON.stringify({ email, password }) }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold">DocChat</h1>
          <p className="text-sm text-zinc-500">Ask questions about your documents. Every answer shows its source.</p>
        </div>
        <label className="block text-sm">
          Email
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2" />
        </label>
        <label className="block text-sm">
          Password
          <input type="password" required minLength={8} autoComplete={mode === "signup" ? "new-password" : "current-password"}
            value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2" />
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button disabled={busy} className="w-full rounded-md bg-zinc-900 py-2 text-white disabled:opacity-50">
          {busy ? "…" : mode === "login" ? "Sign in" : "Create account"}
        </button>
        <button type="button" onClick={() => setMode(mode === "login" ? "signup" : "login")} className="w-full text-sm text-zinc-600 underline">
          {mode === "login" ? "New here? Create an account" : "Have an account? Sign in"}
        </button>
      </form>
    </main>
  );
}

function App({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [error, setError] = useState("");

  const loadDocs = useCallback(() => api<Doc[]>("/documents").then(setDocs, (e) => setError(e.message)), []);
  const loadMessages = useCallback(() => api<Msg[]>("/messages").then(setMessages, (e) => setError(e.message)), []);
  useEffect(() => {
    loadDocs();
    loadMessages();
  }, [loadDocs, loadMessages]);

  // Poll while anything is processing.
  const processing = docs.some((d) => d.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocs, 2500);
    return () => clearInterval(t);
  }, [processing, loadDocs]);

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    onLogout();
  }
  async function deleteAccount() {
    if (!confirm("Delete your account, all documents and all chats? This cannot be undone.")) return;
    await api("/account", { method: "DELETE" });
    onLogout();
  }

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-4 py-2">
        <span className="font-semibold">DocChat</span>
        <div className="flex items-center gap-3 text-sm text-zinc-600">
          <span>{user.email}</span>
          <button onClick={logout} className="underline">Sign out</button>
          <button onClick={deleteAccount} className="text-red-600 underline">Delete account</button>
        </div>
      </header>
      {error && (
        <div role="alert" className="bg-red-50 px-4 py-2 text-sm text-red-700">
          {error} <button onClick={() => setError("")} className="ml-2 underline">dismiss</button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <DocsPanel docs={docs} reload={loadDocs} reloadMessages={loadMessages} onError={setError} />
        <Chat messages={messages} setMessages={setMessages} hasDocs={docs.some((d) => d.status === "ready")} onError={setError} />
      </div>
    </div>
  );
}

function DocsPanel({ docs, reload, reloadMessages, onError }: {
  docs: Doc[]; reload: () => void; reloadMessages: () => void; onError: (e: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  async function upload(file: File, replacesId?: string) {
    const fd = new FormData();
    fd.append("file", file);
    if (replacesId) fd.append("replacesId", replacesId);
    setUploading(true);
    try {
      await api("/documents", { method: "POST", body: fd });
      reload();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function remove(d: Doc) {
    if (!confirm(`Delete "${d.name}"? Its text, and any chat answers drawn from it, will be permanently removed.`)) return;
    try {
      await api(`/documents/${d.id}`, { method: "DELETE" });
      reload();
      reloadMessages();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  // A pending new version shows under the version it will replace.
  const pendingFor = new Map(docs.filter((d) => d.replaces_id && d.status !== "ready").map((d) => [d.replaces_id!, d]));
  const shown = docs.filter((d) => !(d.replaces_id && d.status !== "ready" && docs.some((o) => o.id === d.replaces_id)));

  return (
    <aside className="flex w-full flex-col border-b border-zinc-200 bg-white md:w-80 md:border-b-0 md:border-r">
      <div className="border-b border-zinc-200 p-3">
        <label className={`flex cursor-pointer items-center justify-center rounded-md border-2 border-dashed border-zinc-300 p-4 text-sm text-zinc-600 hover:bg-zinc-50 ${uploading ? "opacity-50" : ""}`}>
          {uploading ? "Uploading…" : "Upload PDF, DOCX, TXT or MD"}
          <input type="file" className="sr-only" accept=".pdf,.docx,.txt,.md" disabled={uploading}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
        </label>
        <p className="mt-2 text-xs text-zinc-500">Uploading a file with the same name replaces the old version.</p>
      </div>
      <ul className="flex-1 space-y-2 overflow-y-auto p-3">
        {!docs.length && <li className="text-sm text-zinc-500">No documents yet.</li>}
        {shown.map((d) => {
          const pending = pendingFor.get(d.id);
          return (
            <li key={d.id} className="rounded-md border border-zinc-200 p-2 text-sm">
              <div className="flex items-start justify-between gap-2">
                <button onClick={() => setOpen(open === d.id ? null : d.id)} className="min-w-0 text-left">
                  <div className="truncate font-medium" title={d.name}>{d.name}</div>
                  <div className="text-xs text-zinc-500">
                    v{d.version}{d.pages ? ` · ${d.pages} pages` : ""} · <StatusLabel s={d.status} />
                  </div>
                </button>
                <div className="flex shrink-0 gap-2 text-xs">
                  {d.status === "ready" && (
                    <label className="cursor-pointer text-zinc-600 underline">
                      New version
                      <input type="file" className="sr-only" accept=".pdf,.docx,.txt,.md"
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, d.id); e.target.value = ""; }} />
                    </label>
                  )}
                  <button onClick={() => remove(d)} className="text-red-600 underline">Delete</button>
                </div>
              </div>
              {pending && (
                <div className="mt-1 text-xs text-zinc-500">
                  v{pending.version} <StatusLabel s={pending.status} />
                  {pending.status === "failed" ? `: ${pending.error} (v${d.version} still in use)` : `, answers use v${d.version} until it's ready`}
                </div>
              )}
              {d.status === "failed" && <p className="mt-1 text-xs text-red-600">{d.error}</p>}
              {d.warnings.length > 0 && (
                <p className="mt-1 text-xs text-amber-700">⚠ {d.warnings.length} note{d.warnings.length > 1 ? "s" : ""}: open to review</p>
              )}
              {open === d.id && (
                <div className="mt-2 space-y-2 text-xs text-zinc-700">
                  {d.summary && <p>{d.summary}</p>}
                  {d.warnings.map((w, i) => <p key={i} className="rounded bg-amber-50 p-1 text-amber-800">⚠ {w}</p>)}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

function StatusLabel({ s }: { s: Doc["status"] }) {
  if (s === "ready") return <span className="text-green-700">ready</span>;
  if (s === "failed") return <span className="text-red-600">failed</span>;
  return <span className="text-blue-600">processing…</span>;
}

function Chat({ messages, setMessages, hasDocs, onError }: {
  messages: Msg[]; setMessages: React.Dispatch<React.SetStateAction<Msg[]>>; hasDocs: boolean; onError: (e: string) => void;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" }); // braces: newer browsers return a Promise here, which React rejects
  }, [messages, busy]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const question = q.trim();
    if (!question || busy) return;
    setQ("");
    setBusy(true);
    setMessages((m) => [...m, { id: `tmp-${Date.now()}`, role: "user", content: question }]);
    try {
      const reply = await api<Msg>("/chat", { method: "POST", body: JSON.stringify({ question }) });
      setMessages((m) => [...m, reply]);
    } catch (err) {
      onError((err as Error).message);
      setMessages((m) => m.filter((x) => !x.id.startsWith("tmp-")));
      setQ(question);
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    if (!confirm("Clear the whole conversation?")) return;
    await api("/messages", { method: "DELETE" }).catch((e) => onError(e.message));
    setMessages([]);
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {!messages.length && (
          <div className="mx-auto mt-16 max-w-md text-center text-sm text-zinc-500">
            {hasDocs ? "Ask a question about your documents." : "Upload a document to get started."}
            <br />Answers only come from your documents, with the exact passage they rely on.
          </div>
        )}
        {messages.map((m) => (m.role === "user" ? (
          <div key={m.id} className="ml-auto w-fit max-w-2xl rounded-lg bg-zinc-900 px-3 py-2 text-white">{m.content}</div>
        ) : (
          <Answer key={m.id} m={m} />
        )))}
        {busy && <div className="text-sm text-zinc-500">Searching your documents…</div>}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="flex gap-2 border-t border-zinc-200 bg-white p-3">
        <textarea value={q} onChange={(e) => setQ(e.target.value)} rows={1} maxLength={2000} placeholder="Ask about your documents…"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          className="flex-1 resize-none rounded-md border border-zinc-300 px-3 py-2" aria-label="Question" />
        <button disabled={busy || !q.trim()} className="rounded-md bg-zinc-900 px-4 text-white disabled:opacity-50">Ask</button>
        {messages.length > 0 && <button type="button" onClick={clear} className="text-sm text-zinc-500 underline">Clear</button>}
      </form>
    </section>
  );
}

const STATUS_NOTE: Partial<Record<NonNullable<Msg["status"]>, string>> = {
  partial: "Some statements in this answer could not be matched to an exact passage. Check them against the sources.",
  unverified: "No answer could be traced to an exact passage, so none is given.",
  not_found: "Not found in your documents.",
};

function Answer({ m }: { m: Msg }) {
  const [active, setActive] = useState<number | null>(null);
  const cites = m.citations ?? [];
  // Turn [n] markers into links we render as citation chips.
  const md = m.content.replace(/\[(\d+)\]/g, (_, n) => `[${n}](#cite-${n})`);
  const note = m.status && STATUS_NOTE[m.status];

  return (
    <div className="max-w-2xl rounded-lg border border-zinc-200 bg-white px-3 py-2">
      {note && (
        <p className={`mb-2 text-xs ${m.status === "not_found" ? "text-zinc-500" : "text-amber-700"}`}>
          {m.status === "not_found" ? "" : "⚠ "}{note}
        </p>
      )}
      <div className="prose-answer text-sm leading-relaxed">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          a: ({ href, children }) => {
            const n = href?.startsWith("#cite-") ? Number(href.slice(6)) : null;
            if (n === null) return <span>{children}</span>; // never render links that came from document text
            const ok = cites.some((c) => c.n === n);
            return (
              <button onClick={() => setActive(active === n ? null : n)} title={ok ? "Show source" : "No verified quote for this source"}
                className={`mx-0.5 rounded px-1 align-super text-xs ${ok ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-800"}`}>
                {n}
              </button>
            );
          },
          img: () => null, // no remote images from model output
        }}>{md}</ReactMarkdown>
      </div>
      {cites.length > 0 && (
        <ol className="mt-3 space-y-1 border-t border-zinc-100 pt-2 text-xs">
          {cites.map((c, i) => (
            <li key={i} className={`rounded p-1 ${active === c.n ? "bg-blue-50" : ""}`}>
              <span className="font-medium">[{c.n}] {c.documentName}</span>
              <span className="text-zinc-500"> · v{c.version}{c.page ? ` · page ${c.page}` : ""}</span>
              <blockquote className="mt-0.5 border-l-2 border-zinc-300 pl-2 text-zinc-700">“{c.quote}”</blockquote>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
