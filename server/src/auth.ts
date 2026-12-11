import { randomBytes, randomUUID, scrypt, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Request, Response, NextFunction } from "express";
import { db } from "./db.ts";

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const SESSION_DAYS = 30;
export const COOKIE = "sid";

async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(pw, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(":");
  const got = await scryptAsync(pw, Buffer.from(salt, "hex"), 64);
  return timingSafeEqual(got, Buffer.from(key, "hex"));
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function startSession(res: Response, userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha(token), userId, expires);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    expires: new Date(expires),
  });
}

function readCreds(body: any): { email: string; password: string } | string {
  const email = String(body?.email ?? "").trim().toLowerCase();
  const password = String(body?.password ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return "Enter a valid email";
  if (password.length < 8 || password.length > 200) return "Password must be 8-200 characters";
  return { email, password };
}

export async function signup(req: Request, res: Response) {
  const c = readCreds(req.body);
  if (typeof c === "string") return res.status(400).json({ error: c });
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(c.email)) {
    return res.status(409).json({ error: "An account with that email already exists" });
  }
  const id = randomUUID();
  db.prepare("INSERT INTO users (id, email, pw_hash) VALUES (?, ?, ?)").run(id, c.email, await hashPassword(c.password));
  startSession(res, id);
  res.json({ id, email: c.email });
}

export async function login(req: Request, res: Response) {
  const c = readCreds(req.body);
  const user = typeof c === "string" ? undefined : (db.prepare("SELECT id, email, pw_hash FROM users WHERE email = ?").get(c.email) as any);
  if (typeof c === "string" || !user || !(await checkPassword(c.password, user.pw_hash))) {
    return res.status(401).json({ error: "Wrong email or password" });
  }
  startSession(res, user.id);
  res.json({ id: user.id, email: user.email });
}

export function logout(req: Request, res: Response) {
  const token = req.cookies?.[COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
  res.clearCookie(COOKIE).json({ ok: true });
}

declare global {
  namespace Express {
    interface Request {
      userId: string;
    }
  }
}

/** Every data route goes through this; all queries then filter by req.userId. */
export function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  const row = token
    ? (db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(sha(token)) as any)
    : undefined;
  if (!row || row.expires_at < Date.now()) return res.status(401).json({ error: "Not signed in" });
  req.userId = row.user_id;
  next();
}

export function me(req: Request, res: Response) {
  res.json(db.prepare("SELECT id, email FROM users WHERE id = ?").get(req.userId));
}
