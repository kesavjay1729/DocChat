import { GoogleGenAI, type GenerateContentParameters } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error("GEMINI_API_KEY missing: copy .env.example to .env and set it");

export const ai = new GoogleGenAI({ apiKey });
export const CHAT_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
// Side tasks (query rewrite, document summary). Lite by default; kept separate so a paid setup can upgrade CHAT_MODEL alone.
export const FAST_MODEL = process.env.GEMINI_FAST_MODEL ?? "gemini-3.5-flash-lite";
const EMBED_MODEL = process.env.EMBED_MODEL ?? "gemini-embedding-001";
export const EMBED_DIM = 768;

async function retry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      const status = e?.status ?? e?.code;
      const msg = String(e?.message);
      const retryable = status === 429 || status >= 500 || /fetch failed|ECONNRESET/i.test(msg);
      if (!retryable || i >= tries - 1) throw e;
      // Rate limits say how long to wait ("retry in 23.4s"); honour it, capped so a request can't hang forever.
      const hinted = Number(msg.match(/retry in ([\d.]+)s/i)?.[1] ?? msg.match(/"retryDelay":"(\d+)s"/)?.[1]);
      const wait = hinted ? Math.min(hinted + 1, 60) * 1000 : 1000 * 2 ** i;
      console.warn(`gemini ${status ?? "network"} error, retry ${i + 1}/${tries - 1} in ${Math.round(wait / 1000)}s: ${msg.slice(0, 120)}`);
      await new Promise((r) => setTimeout(r, wait + Math.random() * 500));
    }
  }
}

type GenParams = Omit<GenerateContentParameters, "model"> & { model?: string };

export async function generate(params: GenParams): Promise<string> {
  const res = await retry(() => ai.models.generateContent({ model: CHAT_MODEL, ...params }));
  return res.text ?? "";
}

export async function generateJson<T>(params: GenParams): Promise<T> {
  const text = await generate({ ...params, config: { ...params.config, responseMimeType: "application/json" } });
  return JSON.parse(text) as T;
}

function normalize(v: number[]): Float32Array {
  const out = new Float32Array(v);
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/** Embeds texts, returning unit-length vectors (so dot product = cosine similarity). */
export async function embed(texts: string[], taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 50) {
    const batch = texts.slice(i, i + 50);
    const res = await retry(() =>
      ai.models.embedContent({ model: EMBED_MODEL, contents: batch, config: { taskType, outputDimensionality: EMBED_DIM } }),
    );
    for (const e of res.embeddings ?? []) out.push(normalize(e.values ?? []));
  }
  if (out.length !== texts.length) throw new Error(`Embedding count mismatch: ${out.length}/${texts.length}`);
  return out;
}
