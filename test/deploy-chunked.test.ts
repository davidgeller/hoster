// Site ZIPs larger than a proxy's per-request cap are deployed in parts:
// begin → part (repeated) → finish.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { createBlankSite, deleteSite, getSite, listVersions, SITES_DIR, UPLOAD_TMP_DIR } from "../src/sites";
import { createAdminUser, createSession, deleteAdminUser } from "../src/auth";
import { handleAdminApi } from "../src/admin-api";

const SLUG = "chunked-deploy";
const OTHER = "chunked-other";
const NEW = "chunked-new";
const IP = "203.0.113.45";
const work = mkdtempSync(join(tmpdir(), "hoster-chunked-"));
let zip: Uint8Array;
let admin: number, editor: number;

async function call(userId: number, slug: string, op: string, body?: any) {
  const { sessionToken, csrfToken } = createSession(IP, userId);
  const path = `/_admin/api/sites/${slug}/deploy/${op.split("?")[0]}`;
  const req = new Request(`http://localhost/_admin/api/sites/${slug}/deploy/${op}`, {
    method: "POST",
    headers: { cookie: `hoster_session=${sessionToken}`, "x-csrf-token": csrfToken, "x-real-ip": IP },
    body: body instanceof Uint8Array ? body : JSON.stringify(body ?? {}),
  });
  const res = (await handleAdminApi(req, path))!;
  return { status: res.status, data: await res.json() as any };
}
const tempFiles = () => existsSync(UPLOAD_TMP_DIR) ? readdirSync(UPLOAD_TMP_DIR) : [];

describe("chunked ZIP deploy", () => {
  beforeAll(async () => {
    writeFileSync(join(work, "index.html"), "<h1>chunked</h1>");
    const file = join(work, "site.zip");
    if (Bun.spawnSync(["zip", "-q", file, "index.html"], { cwd: work }).exitCode !== 0) throw new Error("zip failed");
    zip = new Uint8Array(readFileSync(file));
    createBlankSite(SLUG, "Chunked");
    createBlankSite(OTHER, "Other");
    admin = await createAdminUser("chunk-admin", "correct-horse-battery", { isAdmin: true });
    editor = await createAdminUser("chunk-editor", "correct-horse-battery", { sites: [SLUG] });
  });
  afterAll(() => {
    for (const s of [SLUG, OTHER, NEW]) try { deleteSite(s); } catch (_) {}
    for (const u of [editor, admin]) try { deleteAdminUser(u); } catch (_) {}
    rmSync(work, { recursive: true, force: true });
  });

  test("a site user redeploys their site in parts, resuming after a repeated part", async () => {
    const before = getSite(SLUG)!.current_version;
    const { data: { id } } = await call(editor, SLUG, "begin", { size: zip.length });
    const half = Math.floor(zip.length / 2);

    expect((await call(editor, SLUG, `part?id=${id}&offset=0`, zip.slice(0, half))).data.received).toBe(half);
    const repeat = await call(editor, SLUG, `part?id=${id}&offset=0`, zip.slice(0, half));
    expect(repeat.status).toBe(409);
    expect(repeat.data.received).toBe(half);
    expect((await call(editor, SLUG, `finish?id=${id}`)).status).toBe(409); // incomplete
    expect(getSite(SLUG)!.current_version).toBe(before);

    // Only the account that started an upload can continue it, for that site.
    expect((await call(admin, SLUG, `part?id=${id}&offset=${half}`, zip.slice(half))).status).toBe(404);

    expect((await call(editor, SLUG, `part?id=${id}&offset=${half}`, zip.slice(half))).data.received).toBe(zip.length);
    const done = await call(editor, SLUG, `finish?id=${id}`, { name: "Chunked", label: "big one", notes: "in parts" });
    expect(done.status).toBe(200);

    const live = getSite(SLUG)!.current_version!;
    expect(live).not.toBe(before);
    expect(readFileSync(join(SITES_DIR, SLUG, live, "index.html"), "utf8")).toBe("<h1>chunked</h1>");
    const v = listVersions(SLUG).find(v => v.version === live)!;
    expect(v.label).toBe("big one");
    expect(v.notes).toBe("in parts");
    expect(tempFiles()).toEqual([]);
  });

  test("permissions, limits and abort", async () => {
    const begin = { size: zip.length };
    expect((await call(editor, OTHER, "begin", begin)).status).toBe(403);
    expect((await call(editor, NEW, "begin", begin)).status).toBe(403);
    expect((await call(admin, "bad-", "begin", begin)).status).toBe(400);
    expect((await call(admin, SLUG, "begin", { size: 501 * 1024 * 1024 })).status).toBe(413);

    const { data: { id } } = await call(admin, NEW, "begin", begin);
    // An upload started for one site can't be published to another.
    expect((await call(admin, SLUG, `part?id=${id}&offset=0`, zip)).status).toBe(404);
    expect((await call(admin, NEW, `abort?id=${id}`)).status).toBe(200);
    expect((await call(admin, NEW, `part?id=${id}&offset=0`, zip)).status).toBe(404);
    expect(tempFiles()).toEqual([]);

    // Administrators can create a new site this way.
    const again = (await call(admin, NEW, "begin", begin)).data.id;
    await call(admin, NEW, `part?id=${again}&offset=0`, zip);
    expect((await call(admin, NEW, `finish?id=${again}`, { name: "New" })).status).toBe(200);
    expect(getSite(NEW)!.name).toBe("New");
  });
});
