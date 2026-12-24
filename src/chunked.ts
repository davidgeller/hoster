// Chunked uploads, shared by repository files and site ZIP deploys.
//
// A reverse proxy in front of Hoster may cap each request body well below our
// own limits (Cloudflare's Free/Pro plans refuse anything over 100 MB with a
// 413 before Hoster sees it). Large files therefore arrive as a sequence of
// parts appended to one temp file, hashed as they come. Sessions live in
// memory: a restart abandons them, and a temp-file sweep removes what's left.
//
// `scope` names what the upload is for (e.g. "repo:docs"); a session can only
// be continued with the same scope and by the account that started it.

import { createHash, randomBytes } from "crypto";
import { appendFileSync, existsSync, readdirSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";

const CHUNK_MAX_MB = 64; // per part; well under proxy caps
export const CHUNK_MAX_BYTES = CHUNK_MAX_MB * 1024 * 1024;
const SESSION_IDLE_MS = 60 * 60 * 1000;
const MAX_SESSIONS = 50;

interface ChunkSession {
  scope: string;
  owner: string | null;
  tmpPath: string;
  hash: ReturnType<typeof createHash>;
  size: number;
  total: number;
  busy: boolean;
  touched: number;
}
const sessions = new Map<string, ChunkSession>();

function sweepSessions(): void {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (!s.busy && now - s.touched > SESSION_IDLE_MS) {
      sessions.delete(id);
      try { unlinkSync(s.tmpPath); } catch (_) {}
    }
  }
}

function getSession(scope: string, id: string, owner: string | null): ChunkSession {
  const s = sessions.get(id);
  if (!s || s.scope !== scope || s.owner !== owner) throw new Error("Upload session not found or expired");
  return s;
}

// Start an upload of `total` bytes into `dir` (which must exist). Callers
// check their own size limits and quotas first.
export function beginChunks(scope: string, dir: string, total: number, owner: string | null): { id: string; chunk_bytes: number } {
  sweepSessions();
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Invalid file size");
  if (sessions.size >= MAX_SESSIONS) throw new Error("Too many uploads in progress; try again shortly");
  const id = randomBytes(16).toString("hex");
  const tmpPath = join(dir, `${Date.now()}-chunked-${id}`);
  writeFileSync(tmpPath, new Uint8Array(0));
  sessions.set(id, { scope, owner, tmpPath, hash: createHash("sha256"), size: 0, total, busy: false, touched: Date.now() });
  return { id, chunk_bytes: CHUNK_MAX_BYTES };
}

// Append one part. `offset` must equal the bytes received so far; on a
// mismatch (a retried part whose response was lost, say) the error carries
// `received` so the client can carry on from there.
export async function appendChunk(scope: string, id: string, owner: string | null, offset: number, body: ReadableStream<Uint8Array> | null): Promise<{ received: number }> {
  const s = getSession(scope, id, owner);
  if (s.busy) throw Object.assign(new Error("A part of this upload is already being received"), { received: s.size });
  if (offset !== s.size) throw Object.assign(new Error(`Expected offset ${s.size}`), { received: s.size });
  s.busy = true;
  try {
    const parts: Uint8Array[] = [];
    let len = 0;
    if (body) {
      const reader = body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        len += value.byteLength;
        if (len > CHUNK_MAX_BYTES) { try { reader.cancel(); } catch (_) {} throw new Error(`Each part must be ${CHUNK_MAX_MB} MB or smaller`); }
        if (s.size + len > s.total) { try { reader.cancel(); } catch (_) {} throw new Error("Upload is larger than the size it declared"); }
        parts.push(value);
      }
    }
    for (const p of parts) { appendFileSync(s.tmpPath, p); s.hash.update(p); }
    s.size += len;
    s.touched = Date.now();
    return { received: s.size };
  } finally {
    s.busy = false;
  }
}

// Close the session and hand the temp file over to the caller, who must move
// or delete it.
export function finishChunks(scope: string, id: string, owner: string | null): { tmpPath: string; sha256: string; size: number } {
  const s = getSession(scope, id, owner);
  if (s.busy) throw new Error("A part of this upload is still being received");
  if (s.size !== s.total) throw Object.assign(new Error(`Upload incomplete: ${s.size} of ${s.total} bytes received`), { received: s.size });
  sessions.delete(id);
  return { tmpPath: s.tmpPath, sha256: s.hash.digest("hex"), size: s.size };
}

export function abortChunks(scope: string, id: string, owner: string | null): void {
  const s = sessions.get(id);
  if (!s || s.scope !== scope || s.owner !== owner || s.busy) return;
  sessions.delete(id);
  try { unlinkSync(s.tmpPath); } catch (_) {}
}

// Remove temp files untouched for `maxAgeMs` (crashed or abandoned uploads).
export function cleanTempDir(dir: string, maxAgeMs = 24 * 60 * 60 * 1000): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    try {
      if (Date.now() - statSync(p).mtimeMs > maxAgeMs) unlinkSync(p);
    } catch (_) {}
  }
}
