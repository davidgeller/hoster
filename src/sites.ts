import db from "./db";
import { deleteRulesForSite, invalidateProtectCache } from "./protect";
import { mkdirSync, rmSync, rmdirSync, existsSync, readdirSync, statSync, symlinkSync, readlinkSync, unlinkSync, realpathSync, lstatSync, writeFileSync, readFileSync, renameSync, copyFileSync } from "fs";
import { basename, join, resolve, sep } from "path";
import { tmpdir } from "os";
import { getScaffoldFiles, CMS_LIB_VERSION } from "./cms-scaffold";
import { normalizeCountryCodes } from "./countries";

import { dirname } from "path";
const BASE_DIR = process.env.HOSTER_HOME || dirname(process.execPath);
export const SITES_DIR = join(BASE_DIR, "sites");
mkdirSync(SITES_DIR, { recursive: true });

export interface Site {
  id: number;
  slug: string;
  name: string;
  created_at: string;
  updated_at: string;
  size_bytes: number;
  file_count: number;
  active: number;
  current_version: string | null;
  root_dir: string | null;  // e.g. "browser" for Angular apps
  spa: number;              // 1 = SPA mode (fallback to index.html)
  mcp_enabled: number;      // 1 = MCP file access enabled
  mcp_read_only: number;    // 1 = MCP can only read, not write/delete
  mcp_auto_commit: number;  // 1 = snapshot current version before first MCP write
  cms_enabled: number;      // 1 = CMS feature enabled (JSON-driven content)
  cms_lib_version: string | null;  // version of the CMS lib currently scaffolded on disk
  pinned_at: string | null; // when the site was pinned to the top of listings (NULL = not pinned)
  site_type: SiteType;      // "web" (static files, versioned tree) or "repository" (document library)
  allowed_countries: string | null; // NULL = inherit the global allow-list; "" = allow all; "US,CA" = custom list
  repo_quota_bytes: number;         // repository sites: storage cap across every stored version
  repo_max_versions: number;        // repository sites: versions kept per file (0 = unlimited)
  repo_visibility: RepoVisibility;  // repository sites: who may browse/download
  repo_description: string | null;  // repository sites: blurb shown under the title
  repo_banner: string | null;       // repository sites: banner filename inside _repo/ (NULL = none)
  block_ai_bots: number;            // 1 = refuse known AI-training crawlers (403)
  coll_layout: CollectionLayout;    // collection sites: "grid" or "carousel"
  coll_description: string | null;  // collection sites: blurb shown under the title
  coll_bg_color: string | null;     // collection sites: page background "#rrggbb" (NULL = default)
  coll_bg_image: string | null;     // collection sites: background filename inside _collection/ (NULL = none)
  coll_banner: string | null;       // collection sites: banner filename inside _collection/ (NULL = none)
}

// Site kinds. A "web" site is the classic versioned static tree served from
// _current. A "repository" is a document library with built-in UI, per-file
// versioning, and content-addressed storage (see repo.ts); it has no
// current_version and no _current symlink. A "collection" is a page of cards
// linking to other sites and repositories (see collection.ts); it stores only
// its images under _collection/.
export type SiteType = "web" | "repository" | "collection";
export type CollectionLayout = "grid" | "carousel";
export const COLLECTION_LAYOUTS: CollectionLayout[] = ["grid", "carousel"];
export type RepoVisibility = "public" | "private";
export const SITE_TYPES: SiteType[] = ["web", "repository", "collection"];
export const REPO_VISIBILITIES: RepoVisibility[] = ["public", "private"];
export const DEFAULT_REPO_QUOTA_BYTES = 1024 * 1024 * 1024; // 1 GB
export const DEFAULT_REPO_MAX_VERSIONS = 20;

export interface SiteVersion {
  id: number;
  site_slug: string;
  version: string;
  label: string | null;
  size_bytes: number;
  file_count: number;
  created_at: string;
  mcp_modified: number;     // 1 = at least one MCP write/delete has touched this version
  notes: string | null;     // free-text release notes shown in the Versions dialog
}

// Ensure version tables exist
db.exec(`
  CREATE TABLE IF NOT EXISTS site_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site_slug TEXT NOT NULL,
    version TEXT NOT NULL,
    label TEXT,
    size_bytes INTEGER DEFAULT 0,
    file_count INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(site_slug, version),
    FOREIGN KEY (site_slug) REFERENCES sites(slug) ON DELETE CASCADE
  );
`);

// Ensure alias table exists
db.exec(`
  CREATE TABLE IF NOT EXISTS site_aliases (
    alias TEXT PRIMARY KEY,
    site_slug TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (site_slug) REFERENCES sites(slug) ON DELETE CASCADE
  );
`);

// Ensure host alias table exists (maps incoming Host header -> site slug)
db.exec(`
  CREATE TABLE IF NOT EXISTS host_aliases (
    host TEXT PRIMARY KEY,
    site_slug TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (site_slug) REFERENCES sites(slug) ON DELETE CASCADE
  );
`);

// Add columns if not present
try { db.exec("ALTER TABLE sites ADD COLUMN current_version TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN root_dir TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN spa INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN mcp_enabled INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN mcp_read_only INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN mcp_auto_commit INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN cms_enabled INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN cms_lib_version TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN pinned_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN site_type TEXT NOT NULL DEFAULT 'web'"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN block_ai_bots INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN allowed_countries TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN repo_quota_bytes INTEGER NOT NULL DEFAULT 1073741824"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN repo_max_versions INTEGER NOT NULL DEFAULT 20"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN repo_visibility TEXT NOT NULL DEFAULT 'private'"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN repo_description TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN repo_banner TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN coll_layout TEXT NOT NULL DEFAULT 'grid'"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN coll_description TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN coll_bg_color TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN coll_bg_image TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE sites ADD COLUMN coll_banner TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE site_versions ADD COLUMN mcp_modified INTEGER DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE site_versions ADD COLUMN notes TEXT"); } catch (_) {}

// --- Version label / notes validation ---
//
// Both fields are rendered back into the admin UI (HTML-escaped there) and
// into MCP tool output, so they're bounded and stripped of control characters
// here. Notes keep newlines and tabs; labels are single-line.
const MAX_VERSION_LABEL = 120;
const MAX_VERSION_NOTES = 2000;

function stripControl(input: string, keepNewlines: boolean): string {
  return Array.from(input)
    .filter(ch => {
      const c = ch.codePointAt(0)!;
      if (keepNewlines && (c === 10 || c === 9)) return true;
      return c >= 32 && c !== 127;
    })
    .join("");
}

export function sanitizeVersionLabel(label: string | null | undefined): string | null {
  if (label == null) return null;
  const cleaned = stripControl(String(label), false).trim();
  if (!cleaned) return null;
  if (cleaned.length > MAX_VERSION_LABEL) throw new Error(`Label exceeds ${MAX_VERSION_LABEL} characters`);
  return cleaned;
}

export function sanitizeVersionNotes(notes: string | null | undefined): string | null {
  if (notes == null) return null;
  const cleaned = stripControl(String(notes).replace(/\r\n?/g, "\n"), true).trim();
  if (!cleaned) return null;
  if (cleaned.length > MAX_VERSION_NOTES) throw new Error(`Notes exceed ${MAX_VERSION_NOTES} characters`);
  return cleaned;
}

// --- Site config cache (avoids DB + filesystem hits on every request) ---
const siteCache = new Map<string, { site: Site; ts: number }>();
const SITE_CACHE_TTL = 60_000; // 60 seconds

export function invalidateSiteCache(slug?: string): void {
  if (slug) {
    siteCache.delete(slug);
  } else {
    siteCache.clear();
  }
}

export function listSites(): Site[] {
  // Pinned sites first (most-recently pinned on top), then everything else by name.
  return db.query(
    "SELECT * FROM sites ORDER BY (pinned_at IS NULL), pinned_at DESC, name"
  ).all() as Site[];
}

export function getSite(slug: string): Site | null {
  const now = Date.now();
  const cached = siteCache.get(slug);
  if (cached && now - cached.ts < SITE_CACHE_TTL) {
    return cached.site;
  }
  const site = db.query("SELECT * FROM sites WHERE slug = ?").get(slug) as Site | null;
  if (site) {
    siteCache.set(slug, { site, ts: now });
  } else {
    siteCache.delete(slug);
  }
  return site;
}

export function listVersions(slug: string): SiteVersion[] {
  return db.query(
    "SELECT * FROM site_versions WHERE site_slug = ? ORDER BY created_at DESC, rowid DESC"
  ).all(slug) as SiteVersion[];
}

function calcDirStats(dir: string): { size: number; count: number } {
  let size = 0;
  let count = 0;
  function walk(d: string) {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        size += statSync(full).size;
        count++;
      }
    }
  }
  walk(dir);
  return { size, count };
}

function removeSymlinks(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      unlinkSync(full);
    } else if (entry.isDirectory()) {
      removeSymlinks(full);
    }
  }
}

function verifyNoEscape(dir: string): void {
  const realDir = realpathSync(dir);
  function walk(d: string) {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      const realPath = realpathSync(full);
      if (!realPath.startsWith(realDir)) {
        rmSync(full, { recursive: true, force: true });
      } else if (entry.isDirectory()) {
        walk(full);
      }
    }
  }
  walk(dir);
}

// Directory index documents, in order of preference. index.htm is the older
// 8.3-era spelling some tools and legacy sites still produce.
export const INDEX_FILES = ["index.html", "index.htm"];

// The first index document present in `dir`, or null.
export function findIndexFile(dir: string): string | null {
  for (const name of INDEX_FILES) {
    const p = join(dir, name);
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

// Recursively search for the shallowest directory containing index.html
// Returns the relative path from baseDir, or null if not found
// Prefers well-known directory names at each level (browser, dist, build, etc.)
function findIndexHtmlRoot(baseDir: string, dir: string, maxDepth = 4): string | null {
  if (maxDepth <= 0) return null;
  const entries = readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith("_"));

  // Prioritize well-known build output directories
  const preferred = ["browser", "dist", "build", "public", "out", "www"];
  const sorted = entries.sort((a, b) => {
    const ai = preferred.indexOf(a.name);
    const bi = preferred.indexOf(b.name);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  // First pass: check immediate children for an index document
  for (const entry of sorted) {
    const candidate = join(dir, entry.name);
    if (findIndexFile(candidate)) {
      const relative = candidate.slice(baseDir.length + 1); // strip baseDir/ prefix
      return relative;
    }
  }

  // Second pass: recurse into subdirectories
  for (const entry of sorted) {
    const candidate = join(dir, entry.name);
    const found = findIndexHtmlRoot(baseDir, candidate, maxDepth - 1);
    if (found) return found;
  }

  return null;
}

// Version ids are second-resolution timestamps (20260311143022). Two versions
// of one site created within the same second (a scripted redeploy, a
// double-clicked Deploy) would collide, so later ones get a -2, -3, ... suffix.
// The id is also a directory name, so both the DB and the disk are checked.
function generateVersion(slug: string): string {
  const base = new Date().toISOString().replace(/[-:T]/g, "").replace(/\..+/, "");
  const taken = (v: string) =>
    !!db.query("SELECT 1 FROM site_versions WHERE site_slug = ? AND version = ?").get(slug, v) ||
    existsSync(join(SITES_DIR, slug, v));
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}

function updateCurrentSymlink(slug: string, version: string) {
  const siteDir = join(SITES_DIR, slug);
  const currentLink = join(siteDir, "_current");
  const versionDir = join(siteDir, version);

  if (existsSync(currentLink)) {
    unlinkSync(currentLink);
  }
  symlinkSync(versionDir, currentLink);
}

export const MAX_UPLOAD_SIZE = 500 * 1024 * 1024; // 500 MB
// Where a site ZIP is assembled while it arrives in parts (see chunked.ts).
export const UPLOAD_TMP_DIR = join(BASE_DIR, "data", "_uploads");

export function validateSlug(slug: string): void {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    throw new Error("Slug must be lowercase alphanumeric with hyphens, not starting/ending with hyphen");
  }
  if (slug.startsWith("_")) {
    throw new Error("Slugs starting with _ are reserved");
  }
  // These words are admin API sub-paths (/_admin/api/sites/<word>); a site
  // with one of them as its slug could never be managed.
  if (RESERVED_SLUGS.has(slug)) {
    throw new Error(`'${slug}' is a reserved word and can't be used as a slug`);
  }
}

const RESERVED_SLUGS = new Set(["blank", "repair", "repository", "collection", "api"]);

const BLANK_INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>New Site</title>
  <style>
    body { font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f5f5f5; color: #333; }
    .card { background: #fff; padding: 32px 40px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.08); max-width: 520px; text-align: center; }
    h1 { font-weight: 400; margin: 0 0 8px; }
    p { color: #666; line-height: 1.5; margin: 8px 0; }
    code { background: #eee; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Ready for content</h1>
    <p>This site is blank. Connect an AI tool via MCP to generate its structure, or upload a ZIP to deploy a new version.</p>
  </div>
</body>
</html>
`;

// The versioned-tree operations (deploy, commit, switch, file manager, MCP)
// only make sense for web sites. A repository site's slug must never be
// silently converted into a web site by a ZIP deploy.
export function assertWebSite(slug: string): void {
  const existing = getSite(slug);
  if (existing && existing.site_type !== "web") {
    throw new Error(`Site '${slug}' is a ${existing.site_type} site, not a web site`);
  }
}

export function isRepositorySite(site: Site | null | undefined): boolean {
  return !!site && site.site_type === "repository";
}

export function createBlankSite(slug: string, name: string): { site: Site; version: SiteVersion } {
  validateSlug(slug);

  if (getSite(slug)) {
    throw new Error(`Site '${slug}' already exists`);
  }

  const version = generateVersion(slug);
  const siteDir = join(SITES_DIR, slug);
  const versionDir = join(siteDir, version);

  mkdirSync(versionDir, { recursive: true });
  writeFileSync(join(versionDir, "index.html"), BLANK_INDEX_HTML, "utf-8");

  const stats = { size: Buffer.byteLength(BLANK_INDEX_HTML, "utf-8"), count: 1 };

  db.run(`
    INSERT INTO sites (slug, name, size_bytes, file_count, current_version, root_dir, spa, mcp_enabled, mcp_read_only, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, 0, 0, 0, datetime('now'))
  `, slug, name, stats.size, stats.count, version);

  db.run(`
    INSERT INTO site_versions (site_slug, version, label, size_bytes, file_count)
    VALUES (?, ?, ?, ?, ?)
  `, slug, version, "Blank site", stats.size, stats.count);

  updateCurrentSymlink(slug, version);
  invalidateSiteCache(slug);

  return { site: getSite(slug)!, version: getVersion(slug, version)! };
}

export function assertDeployable(slug: string): void {
  validateSlug(slug);
  assertWebSite(slug);
}

export async function deploySite(
  slug: string, name: string, zipBuffer: ArrayBuffer, label?: string | null, notes?: string | null
): Promise<{ site: Site; version: SiteVersion }> {
  assertDeployable(slug);
  const cleanLabel = sanitizeVersionLabel(label);
  const cleanNotes = sanitizeVersionNotes(notes);
  if (zipBuffer.byteLength > MAX_UPLOAD_SIZE) {
    throw new Error("Upload exceeds maximum size of 500 MB");
  }

  const version = generateVersion(slug);
  const siteDir = join(SITES_DIR, slug);
  const versionDir = join(siteDir, version);
  const stagingDir = join(siteDir, `_staging_${version}`);

  mkdirSync(stagingDir, { recursive: true });

  // Extract zip into staging directory first
  const tmpZip = join(stagingDir, "__upload.zip");
  await Bun.write(tmpZip, zipBuffer);

  const proc = Bun.spawn(["unzip", "-o", tmpZip, "-d", stagingDir], {
    stdout: "ignore",
    stderr: "ignore",
  });
  await proc.exited;
  rmSync(tmpZip);

  // Security: remove any symlinks that might have been in the zip
  removeSymlinks(stagingDir);

  // Security: verify no files escaped the staging directory (zip slip via ../ entries)
  verifyNoEscape(stagingDir);

  // Check if zip contained a single root folder — hoist its contents
  const entries = readdirSync(stagingDir, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) {
    const innerDir = join(stagingDir, entries[0].name);
    const innerEntries = readdirSync(innerDir);
    for (const e of innerEntries) {
      Bun.spawnSync(["mv", join(innerDir, e), join(stagingDir, e)]);
    }
    rmSync(innerDir, { recursive: true });
  }

  // Calculate stats
  const stats = calcDirStats(stagingDir);

  // Validated — move staging to final version directory (atomic rename)
  Bun.spawnSync(["mv", stagingDir, versionDir]);

  // Auto-detect root directory by finding index.html (or index.htm) recursively
  // Handles varying zip structures like browser/, dist/browser/, dashboard_pwa/browser/, etc.
  let detectedRoot: string | null = null;
  let detectedSpa = 0;
  const topIndex = findIndexFile(versionDir);
  if (!topIndex) {
    detectedRoot = findIndexHtmlRoot(versionDir, versionDir);
  }

  // Auto-detect SPA: look for JS bundles (Angular, React, Vue)
  if (detectedRoot || topIndex) {
    const checkDir = detectedRoot ? join(versionDir, detectedRoot) : versionDir;
    const files = readdirSync(checkDir);
    const hasJsBundle = files.some(f => /^(main|chunk|polyfills|vendor|runtime)[\w.-]*\.js$/.test(f));
    if (hasJsBundle) detectedSpa = 1;
  }

  // For existing sites: always re-detect root_dir (zip structure may change between versions)
  // but preserve SPA setting since the user may have set it manually
  const existing = getSite(slug);
  const rootDir = detectedRoot;
  const spa = existing?.spa ?? detectedSpa;

  // Upsert site record
  db.run(`
    INSERT INTO sites (slug, name, size_bytes, file_count, current_version, root_dir, spa, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(slug) DO UPDATE SET
      name = excluded.name,
      size_bytes = excluded.size_bytes,
      file_count = excluded.file_count,
      current_version = excluded.current_version,
      root_dir = excluded.root_dir,
      spa = excluded.spa,
      updated_at = datetime('now')
  `, slug, name, stats.size, stats.count, version, rootDir, spa);

  // Insert version record
  db.run(`
    INSERT INTO site_versions (site_slug, version, label, notes, size_bytes, file_count)
    VALUES (?, ?, ?, ?, ?, ?)
  `, slug, version, cleanLabel, cleanNotes, stats.size, stats.count);

  // Point _current symlink to this version
  updateCurrentSymlink(slug, version);
  invalidateSiteCache(slug);

  return { site: getSite(slug)!, version: getVersion(slug, version)! };
}

export function getVersion(slug: string, version: string): SiteVersion | null {
  return db.query(
    "SELECT * FROM site_versions WHERE site_slug = ? AND version = ?"
  ).get(slug, version) as SiteVersion | null;
}

export function switchVersion(slug: string, version: string): boolean {
  const v = getVersion(slug, version);
  if (!v) return false;

  const versionDir = join(SITES_DIR, slug, version);
  if (!existsSync(versionDir)) return false;

  updateCurrentSymlink(slug, version);

  const stats = calcDirStats(versionDir);
  db.run(
    "UPDATE sites SET current_version = ?, size_bytes = ?, file_count = ?, updated_at = datetime('now') WHERE slug = ?",
    version, stats.size, stats.count, slug
  );
  invalidateSiteCache(slug);
  return true;
}

// Freeze the current working version (optionally labeling it) and fork a new
// mutable copy. _current is pointed at the new copy so subsequent edits do not
// touch the frozen snapshot.
export function commitVersion(slug: string, label?: string | null, notes?: string | null): SiteVersion | null {
  const site = getSite(slug);
  if (!site || !site.current_version) return null;

  const currentVersionId = site.current_version;
  const currentDir = join(SITES_DIR, slug, currentVersionId);
  if (!existsSync(currentDir)) return null;

  // Update the label / notes on the version being frozen (only the fields the
  // caller supplied; an omitted field leaves any existing value alone).
  const cleanLabel = sanitizeVersionLabel(label);
  const cleanNotes = sanitizeVersionNotes(notes);
  if (cleanLabel) {
    db.run("UPDATE site_versions SET label = ? WHERE site_slug = ? AND version = ?", cleanLabel, slug, currentVersionId);
  }
  if (cleanNotes) {
    db.run("UPDATE site_versions SET notes = ? WHERE site_slug = ? AND version = ?", cleanNotes, slug, currentVersionId);
  }

  // Refresh stats on the frozen version (may have drifted from in-place MCP writes).
  const frozenStats = calcDirStats(currentDir);
  db.run(
    "UPDATE site_versions SET size_bytes = ?, file_count = ? WHERE site_slug = ? AND version = ?",
    frozenStats.size, frozenStats.count, slug, currentVersionId
  );

  // Fork a new version as a copy of the frozen one. Portable across macOS/Linux;
  // sites are small so full copy is acceptable. Optimize to CoW/hardlinks later.
  const newVersion = generateVersion(slug);
  const newDir = join(SITES_DIR, slug, newVersion);
  const cp = Bun.spawnSync(["cp", "-R", currentDir, newDir], {
    stdout: "ignore",
    stderr: "pipe",
  });
  if (cp.exitCode !== 0) {
    const err = cp.stderr ? new TextDecoder().decode(cp.stderr) : "unknown error";
    throw new Error(`Failed to snapshot version: ${err.trim()}`);
  }

  db.run(
    `INSERT INTO site_versions (site_slug, version, label, size_bytes, file_count, mcp_modified)
     VALUES (?, ?, NULL, ?, ?, 0)`,
    slug, newVersion, frozenStats.size, frozenStats.count
  );

  updateCurrentSymlink(slug, newVersion);
  db.run(
    "UPDATE sites SET current_version = ?, updated_at = datetime('now') WHERE slug = ?",
    newVersion, slug
  );
  invalidateSiteCache(slug);

  return getVersion(slug, newVersion);
}

// Set mcp_modified=1 on a specific version. Called after successful MCP writes/deletes.
export function markVersionModified(slug: string, version: string): void {
  db.run(
    "UPDATE site_versions SET mcp_modified = 1 WHERE site_slug = ? AND version = ?",
    slug, version
  );
}

// Edit the label and/or notes on an existing version. Passing null clears a
// field; leaving it undefined keeps the current value.
export function setVersionMeta(
  slug: string, version: string, meta: { label?: string | null; notes?: string | null }
): SiteVersion | null {
  const v = getVersion(slug, version);
  if (!v) return null;
  if (meta.label !== undefined) {
    db.run("UPDATE site_versions SET label = ? WHERE site_slug = ? AND version = ?",
      sanitizeVersionLabel(meta.label), slug, version);
  }
  if (meta.notes !== undefined) {
    db.run("UPDATE site_versions SET notes = ? WHERE site_slug = ? AND version = ?",
      sanitizeVersionNotes(meta.notes), slug, version);
  }
  return getVersion(slug, version);
}

export function deleteVersion(slug: string, version: string): boolean {
  const site = getSite(slug);
  if (!site) return false;

  // Don't delete the current version
  if (site.current_version === version) {
    throw new Error("Cannot delete the active version. Switch to another version first.");
  }

  const versionDir = join(SITES_DIR, slug, version);
  if (existsSync(versionDir)) {
    rmSync(versionDir, { recursive: true });
  }
  db.run("DELETE FROM site_versions WHERE site_slug = ? AND version = ?", slug, version);
  return true;
}

export function deleteSite(slug: string): boolean {
  const site = getSite(slug);
  if (!site) return false;

  // Collections (before the sites row goes, which would cascade the rows
  // away): this site's own card list, and its card in every collection that
  // shows it (plus the custom card image stored in that collection).
  try {
    const cards = db.query("SELECT collection_slug, image FROM collection_items WHERE item_slug = ? AND image IS NOT NULL").all(slug) as { collection_slug: string; image: string }[];
    for (const c of cards) {
      if (/^card-[a-z0-9-]+\.[a-z]+$/.test(c.image)) { try { unlinkSync(join(SITES_DIR, c.collection_slug, "_collection", c.image)); } catch (_) {} }
    }
    db.run("DELETE FROM collection_items WHERE collection_slug = ? OR item_slug = ?", slug, slug);
  } catch (_) {}

  const siteDir = join(SITES_DIR, slug);
  if (existsSync(siteDir)) {
    rmSync(siteDir, { recursive: true });
  }
  db.run("DELETE FROM sites WHERE slug = ?", slug);
  db.run("DELETE FROM site_versions WHERE site_slug = ?", slug);
  db.run("DELETE FROM site_aliases WHERE site_slug = ?", slug);
  db.run("DELETE FROM host_aliases WHERE site_slug = ?", slug);
  db.run("DELETE FROM requests WHERE site_slug = ?", slug);
  // Repository metadata (tables are created by repo.ts; they exist by the
  // time any site can be deleted because index.ts imports the module).
  try { db.run("DELETE FROM repo_shares WHERE site_slug = ?", slug); } catch (_) {}
  try { db.run("DELETE FROM repo_versions WHERE site_slug = ?", slug); } catch (_) {}
  try { db.run("DELETE FROM repo_files WHERE site_slug = ?", slug); } catch (_) {}
  try { db.run("DELETE FROM repo_blobs WHERE site_slug = ?", slug); } catch (_) {}
  // Protected-path rules (codes cascade) — a future site reusing this slug
  // must not inherit them.
  deleteRulesForSite(slug);
  invalidateSiteCache(slug);
  invalidateHostAliasCache();
  // A default landing page pointing at this site would now 404 on every
  // root visit — fall back to the admin sign-in.
  const landing = getDefaultSite();
  if (landing.target && !/^https?:\/\//i.test(landing.target) && resolveAlias(landing.target) === slug) {
    setDefaultSite({ target: "" });
  }
  return true;
}

export function toggleSite(slug: string, active: boolean): boolean {
  const result = db.run("UPDATE sites SET active = ? WHERE slug = ?", active ? 1 : 0, slug);
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// Pin/unpin a site so it sorts to the top of listings (listSites). Shared across
// all admins — the flag lives on the site record, not per-user.
export function setSitePinned(slug: string, pinned: boolean): boolean {
  const result = pinned
    ? db.run("UPDATE sites SET pinned_at = datetime('now') WHERE slug = ?", slug)
    : db.run("UPDATE sites SET pinned_at = NULL WHERE slug = ?", slug);
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// Rename a site's display name. The slug (URL path, MCP identity, custom domains)
// is intentionally left untouched — only the human-facing label changes.
export function renameSite(slug: string, name: string): boolean {
  const trimmed = (name || "").trim();
  if (!trimmed) throw new Error("Name is required");
  if (trimmed.length > 200) throw new Error("Name exceeds 200 characters");
  const result = db.run(
    "UPDATE sites SET name = ?, updated_at = datetime('now') WHERE slug = ?",
    trimmed, slug
  );
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// Zip the site's CURRENT version directory (only that one version) into a
// temporary archive and return its bytes plus a friendly filename. The caller
// is responsible for sending the buffer; the temp file is removed before return.
// Returns null if the site or its current version directory is missing.
export async function zipCurrentVersion(slug: string): Promise<{ buffer: Buffer; filename: string } | null> {
  const site = getSite(slug);
  if (!site || !site.current_version) return null;

  const versionDir = join(SITES_DIR, slug, site.current_version);
  if (!existsSync(versionDir)) return null;

  // Write the archive outside the site tree so it can't be picked up as a
  // version dir or recursively included. Zip the version dir's *contents*
  // (cwd = versionDir, target ".") so it extracts without a wrapper folder.
  const zipPath = join(tmpdir(), `hoster-export-${slug}-${site.current_version}.zip`);
  if (existsSync(zipPath)) rmSync(zipPath, { force: true });

  const proc = Bun.spawnSync(["zip", "-r", "-q", "-y", zipPath, "."], {
    cwd: versionDir,
    stdout: "ignore",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const err = proc.stderr ? new TextDecoder().decode(proc.stderr) : "unknown error";
    try { rmSync(zipPath, { force: true }); } catch (_) {}
    throw new Error(`Failed to create archive: ${err.trim()}`);
  }

  const buffer = Buffer.from(readFileSync(zipPath));
  try { rmSync(zipPath, { force: true }); } catch (_) {}
  return { buffer, filename: `${slug}-${site.current_version}.zip` };
}

export function updateSiteSettings(
  slug: string, rootDir: string | null, spa: boolean,
  mcpEnabled?: boolean, mcpReadOnly?: boolean, mcpAutoCommit?: boolean,
  cmsEnabled?: boolean
): boolean {
  if (rootDir) {
    if (rootDir.includes("..") || rootDir.startsWith("/") || rootDir.includes("\0")) {
      throw new Error("Invalid root directory path");
    }
    if (!/^[a-zA-Z0-9._\-\/]+$/.test(rootDir)) {
      throw new Error("Root directory contains invalid characters");
    }
  }
  const result = db.run(
    `UPDATE sites SET root_dir = ?, spa = ?,
      mcp_enabled = COALESCE(?, mcp_enabled),
      mcp_read_only = COALESCE(?, mcp_read_only),
      mcp_auto_commit = COALESCE(?, mcp_auto_commit),
      cms_enabled = COALESCE(?, cms_enabled),
      updated_at = datetime('now')
    WHERE slug = ?`,
    rootDir, spa ? 1 : 0,
    mcpEnabled !== undefined ? (mcpEnabled ? 1 : 0) : null,
    mcpReadOnly !== undefined ? (mcpReadOnly ? 1 : 0) : null,
    mcpAutoCommit !== undefined ? (mcpAutoCommit ? 1 : 0) : null,
    cmsEnabled !== undefined ? (cmsEnabled ? 1 : 0) : null,
    slug
  );
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// --- Per-site country restrictions ---
//
// NULL inherits the global allow-list (Settings → Security). An empty string
// overrides it to "allow everyone" for this site; a comma list restricts the
// site to exactly those countries regardless of the global list.
export function setSiteAllowedCountries(slug: string, countries: string[] | null): boolean {
  const value = countries === null ? null : normalizeCountryCodes(countries).join(",");
  const result = db.run(
    "UPDATE sites SET allowed_countries = ?, updated_at = datetime('now') WHERE slug = ?",
    value, slug
  );
  invalidateSiteCache(slug);
  return result.changes > 0;
}

export function setSiteBlockAiBots(slug: string, block: boolean): boolean {
  const result = db.run("UPDATE sites SET block_ai_bots = ?, updated_at = datetime('now') WHERE slug = ?", block ? 1 : 0, slug);
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// Effective allow-list for a site: the site's own override when set, else
// the global list. Empty array = no restriction.
export function effectiveAllowedCountries(site: Site | null | undefined, globalList: string[]): string[] {
  if (!site || site.allowed_countries === null || site.allowed_countries === undefined) return globalList;
  return site.allowed_countries.split(",").map(c => c.trim().toUpperCase()).filter(Boolean);
}

export interface RepoSettingsInput {
  quota_bytes?: number;
  max_versions?: number;
  visibility?: RepoVisibility;
  description?: string | null;
}

const MAX_REPO_QUOTA_BYTES = 1024 * 1024 * 1024 * 1024; // 1 TB — sanity cap, not a promise
const MAX_REPO_DESCRIPTION = 1000;

export function updateRepoSettings(slug: string, input: RepoSettingsInput): boolean {
  const site = getSite(slug);
  if (!site) return false;
  if (site.site_type !== "repository") throw new Error("Not a repository site");
  let quota = site.repo_quota_bytes;
  if (input.quota_bytes !== undefined) {
    const q = Number(input.quota_bytes);
    if (!Number.isFinite(q) || q < 0 || q > MAX_REPO_QUOTA_BYTES) throw new Error("Storage limit must be between 0 and 1 TB");
    quota = Math.floor(q);
  }
  let maxVersions = site.repo_max_versions;
  if (input.max_versions !== undefined) {
    const m = Number(input.max_versions);
    if (!Number.isInteger(m) || m < 0 || m > 1000) throw new Error("Versions per file must be a whole number from 0 (unlimited) to 1000");
    maxVersions = m;
  }
  let visibility = site.repo_visibility;
  if (input.visibility !== undefined) {
    if (!REPO_VISIBILITIES.includes(input.visibility)) throw new Error("Visibility must be 'public' or 'private'");
    visibility = input.visibility;
  }
  let description = site.repo_description;
  if (input.description !== undefined) {
    const d = input.description == null ? "" : stripControl(String(input.description).replace(/\r\n?/g, "\n"), true).trim();
    if (d.length > MAX_REPO_DESCRIPTION) throw new Error(`Description exceeds ${MAX_REPO_DESCRIPTION} characters`);
    description = d || null;
  }
  const result = db.run(
    `UPDATE sites SET repo_quota_bytes = ?, repo_max_versions = ?, repo_visibility = ?, repo_description = ?, updated_at = datetime('now') WHERE slug = ?`,
    quota, maxVersions, visibility, description, slug
  );
  invalidateSiteCache(slug);
  return result.changes > 0;
}

// --- Admin file management (upload / delete / rename / copy / mkdir) ---
//
// Every mutation below operates on the CURRENT version's content directory
// (honoring root_dir) and shares one containment helper, so a path-handling
// fix lands in every operation at once. The rules:
//
//   * Paths are relative, normalized, and may not contain "..", NUL, or be
//     empty. Leading slashes are stripped so an "absolute" path lands at the
//     site root rather than escaping.
//   * The logical (resolve()) path must sit under the content dir, AND — for
//     anything that already exists — its realpath must too. Deploy strips
//     symlinks from every uploaded tree, so this second check is defense in
//     depth against a link introduced by manual tampering or a future bug.
//   * The content root itself is never a valid target for delete/rename/copy.
//   * If the site has auto-snapshot on and the working version is untouched,
//     the pre-change state is frozen first so there is always a rollback.
//   * Version stats are recomputed and the working version is marked modified
//     after every successful change, exactly like an MCP write.

const MAX_COPY_BYTES = 500 * 1024 * 1024; // matches the ZIP deploy cap

// Split and validate a user-supplied relative path. Returns the normalized
// "a/b/c" form (no leading/trailing slash, no empty segments).
export function normalizeSitePath(relPath: string, opts: { allowEmpty?: boolean } = {}): string {
  if (typeof relPath !== "string") throw new Error("Invalid path");
  if (relPath.includes("\0")) throw new Error("Invalid path");
  const parts = relPath.replace(/\\/g, "/").replace(/^\/+/, "").split("/").filter(p => p && p !== ".");
  if (parts.some(p => p === ".." || p.includes("\0"))) {
    throw new Error("Path traversal is not allowed");
  }
  const normalized = parts.join("/");
  if (!normalized && !opts.allowEmpty) throw new Error("Path is required");
  return normalized;
}

const within = (child: string, parent: string) => child === parent || child.startsWith(parent + sep);

// Content directory of the site's current version, or throw.
function contentDirFor(site: Site): string {
  if (site.site_type !== "web") throw new Error(`'${site.slug}' is a ${site.site_type} site; use the repository tools instead`);
  if (!site.current_version) throw new Error("Site has no current version");
  const siteDir = join(SITES_DIR, site.slug, "_current");
  if (!existsSync(siteDir)) throw new Error("Site directory not found");
  const contentDir = site.root_dir ? join(siteDir, site.root_dir) : siteDir;
  if (!existsSync(contentDir)) throw new Error("Content directory not found");
  return contentDir;
}

interface ContainedPath {
  rel: string;        // normalized relative path
  abs: string;        // resolved absolute path (logical)
  exists: boolean;
}

// Resolve a relative path inside the content dir with both containment checks.
function containedPath(contentDir: string, relPath: string, opts: { allowRoot?: boolean } = {}): ContainedPath {
  const rel = normalizeSitePath(relPath, { allowEmpty: !!opts.allowRoot });
  const abs = resolve(contentDir, rel);
  if (!within(abs, contentDir)) throw new Error("Path escapes site directory");
  if (!opts.allowRoot && abs === contentDir) throw new Error("Path is required");
  let exists = false;
  try { lstatSync(abs); exists = true; } catch { exists = false; }
  if (exists) {
    // realpath of the target (follows a symlink AT the leaf too, which is what
    // we want to check: if the leaf is a link pointing outside, refuse).
    const realContentDir = realpathSync(contentDir);
    let realAbs: string;
    try { realAbs = realpathSync(abs); } catch { throw new Error("Path escapes site directory"); }
    if (!within(realAbs, realContentDir)) throw new Error("Path escapes site directory");
  }
  return { rel, abs, exists };
}

// After creating intermediate directories, confirm the parent really lives
// inside the content dir (a symlinked parent would have passed the logical
// check while pointing elsewhere).
function assertParentReal(abs: string, contentDir: string): void {
  const realParent = realpathSync(dirname(abs));
  const realContent = realpathSync(contentDir);
  if (!within(realParent, realContent)) throw new Error("Path escapes site directory");
}

// Freeze the working version first if auto-snapshot is on and it's untouched.
// Returns the version id that was frozen, or null if nothing happened.
function snapshotIfNeeded(site: Site): string | null {
  if (!site.mcp_auto_commit || !site.current_version) return null;
  const current = getVersion(site.slug, site.current_version);
  if (!current || current.mcp_modified) return null;
  const frozen = site.current_version;
  const newVer = commitVersion(site.slug, null);
  return newVer ? frozen : null;
}

// Mark the working version modified and refresh size/count on both the version
// row and the site row. Call after every successful mutation.
function finalizeMutation(slug: string): void {
  const refreshed = getSite(slug);
  if (!refreshed?.current_version) return;
  markVersionModified(slug, refreshed.current_version);
  const versionDir = join(SITES_DIR, slug, refreshed.current_version);
  const stats = calcDirStats(versionDir);
  db.run(
    "UPDATE site_versions SET size_bytes = ?, file_count = ? WHERE site_slug = ? AND version = ?",
    stats.size, stats.count, slug, refreshed.current_version
  );
  db.run(
    "UPDATE sites SET size_bytes = ?, file_count = ?, updated_at = datetime('now') WHERE slug = ?",
    stats.size, stats.count, slug
  );
  invalidateSiteCache(slug);
}

// Recursive size of a directory (or the size of a file), counting only regular
// files — symlinks are never followed or counted.
function pathBytes(abs: string): number {
  const st = lstatSync(abs);
  if (st.isSymbolicLink()) return 0;
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    total += pathBytes(join(abs, entry.name));
  }
  return total;
}

// Recursive copy that never follows symlinks (links inside a site tree should
// not exist post-deploy; if one does, it's skipped rather than dereferenced).
function copyTree(src: string, dst: string): void {
  const st = lstatSync(src);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      copyTree(join(src, entry.name), join(dst, entry.name));
    }
    return;
  }
  if (st.isFile()) copyFileSync(src, dst);
}

// Remove a path without ever following a symlink into its target.
function removeTree(abs: string): void {
  const st = lstatSync(abs);
  if (st.isSymbolicLink() || st.isFile()) {
    unlinkSync(abs);
    return;
  }
  if (st.isDirectory()) {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      removeTree(join(abs, entry.name));
    }
    rmdirSync(abs);
  }
}

export interface UploadFileResult {
  path: string;     // relative path inside content dir
  size: number;
  replaced: boolean;
  snapshot_version: string | null;  // version id of the rollback snapshot, if auto-commit fired
}

// Write one file into the current version's content directory. Subdirectories
// are created if missing. If the destination exists, `replace=false` aborts.
export function uploadFileToSite(
  slug: string,
  relPath: string,
  data: ArrayBuffer | Buffer | Uint8Array,
  options: { replace?: boolean } = {}
): UploadFileResult {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  if (!site.current_version) throw new Error("Site has no current version");
  const contentDir = contentDirFor(site);

  let target: ContainedPath;
  try {
    target = containedPath(contentDir, relPath);
  } catch (e: any) {
    if (e?.message === "Path is required") throw new Error("Destination filename is required");
    throw e;
  }

  if (target.exists) {
    if (!options.replace) {
      throw new Error(`File '${target.rel}' already exists. Enable "Replace existing" to overwrite.`);
    }
    if (statSync(target.abs).isDirectory()) {
      throw new Error(`'${target.rel}' is a directory, not a file`);
    }
  }

  const snapshotVersion = snapshotIfNeeded(site);

  mkdirSync(dirname(target.abs), { recursive: true });
  assertParentReal(target.abs, contentDir);

  // Buffer is a Uint8Array subclass, so the view constructor covers both.
  const bytes = data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  writeFileSync(target.abs, bytes);

  finalizeMutation(slug);

  return {
    path: target.rel,
    size: bytes.length,
    replaced: target.exists,
    snapshot_version: snapshotVersion,
  };
}

export interface FileOpResult {
  ok: boolean;
  path: string;
  error?: string;
  kind?: "file" | "dir";
}

export interface FileOpsResult {
  results: FileOpResult[];
  deleted?: number;
  snapshot_version: string | null;
}

// Delete one or more files or directories (recursively). Each path succeeds or
// fails independently; the caller gets a per-path report. The snapshot (if
// any) is taken once, before the first deletion.
export function deleteSitePaths(slug: string, relPaths: string[]): FileOpsResult {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  if (!Array.isArray(relPaths) || relPaths.length === 0) throw new Error("No paths given");
  if (relPaths.length > 5000) throw new Error("Too many paths in one request (max 5000)");
  const contentDir = contentDirFor(site);

  // Validate everything first so a bad path in the batch aborts before any
  // deletion happens — and before the snapshot is taken.
  const targets: ContainedPath[] = [];
  for (const rel of relPaths) {
    const t = containedPath(contentDir, rel);
    if (!t.exists) throw new Error(`'${t.rel}' does not exist`);
    targets.push(t);
  }

  const snapshotVersion = snapshotIfNeeded(site);
  // Re-resolve after a snapshot: _current now points at the forked copy.
  const liveDir = contentDirFor(getSite(slug)!);

  const results: FileOpResult[] = [];
  let deleted = 0;
  for (const t of targets) {
    const live = containedPath(liveDir, t.rel);
    if (!live.exists) { results.push({ ok: false, path: t.rel, error: "does not exist" }); continue; }
    try {
      const kind = lstatSync(live.abs).isDirectory() ? "dir" : "file";
      removeTree(live.abs);
      deleted++;
      results.push({ ok: true, path: t.rel, kind });
    } catch (e: any) {
      results.push({ ok: false, path: t.rel, error: e?.message || "delete failed" });
    }
  }
  finalizeMutation(slug);
  return { results, deleted, snapshot_version: snapshotVersion };
}

export interface MoveCopyResult {
  from: string;
  to: string;
  kind: "file" | "dir";
  replaced: boolean;
  bytes: number;
  snapshot_version: string | null;
}

// Shared validation for rename and copy: both endpoints inside the content
// dir, source exists, destination not inside the source tree, destination
// free unless `replace` (and even then only a file may replace a file).
function prepareMoveCopy(
  contentDir: string, from: string, to: string, replace: boolean
): { src: ContainedPath; dst: ContainedPath; kind: "file" | "dir" } {
  const src = containedPath(contentDir, from);
  if (!src.exists) throw new Error(`'${src.rel}' does not exist`);
  const dst = containedPath(contentDir, to);
  if (src.abs === dst.abs) throw new Error("Source and destination are the same path");
  const srcStat = lstatSync(src.abs);
  const kind: "file" | "dir" = srcStat.isDirectory() ? "dir" : "file";
  if (kind === "dir" && within(dst.abs, src.abs)) {
    throw new Error("Cannot place a directory inside itself");
  }
  if (dst.exists) {
    const dstIsDir = lstatSync(dst.abs).isDirectory();
    if (kind === "dir" || dstIsDir) {
      throw new Error(`'${dst.rel}' already exists. Directories are never replaced — delete it first.`);
    }
    if (!replace) throw new Error(`'${dst.rel}' already exists. Enable "Replace existing" to overwrite.`);
  }
  return { src, dst, kind };
}

export function renameSitePath(slug: string, from: string, to: string, options: { replace?: boolean } = {}): MoveCopyResult {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  const contentDir = contentDirFor(site);
  prepareMoveCopy(contentDir, from, to, !!options.replace); // validate before snapshot

  const snapshotVersion = snapshotIfNeeded(site);
  const liveDir = contentDirFor(getSite(slug)!);
  const { src, dst, kind } = prepareMoveCopy(liveDir, from, to, !!options.replace);

  mkdirSync(dirname(dst.abs), { recursive: true });
  assertParentReal(dst.abs, liveDir);
  const bytes = pathBytes(src.abs);
  renameSync(src.abs, dst.abs);
  finalizeMutation(slug);
  return { from: src.rel, to: dst.rel, kind, replaced: dst.exists, bytes, snapshot_version: snapshotVersion };
}

export function copySitePath(slug: string, from: string, to: string, options: { replace?: boolean } = {}): MoveCopyResult {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  const contentDir = contentDirFor(site);
  const pre = prepareMoveCopy(contentDir, from, to, !!options.replace);
  const bytes = pathBytes(pre.src.abs);
  if (bytes > MAX_COPY_BYTES) {
    throw new Error(`Copy exceeds the ${MAX_COPY_BYTES / (1024 * 1024)} MB limit`);
  }

  const snapshotVersion = snapshotIfNeeded(site);
  const liveDir = contentDirFor(getSite(slug)!);
  const { src, dst, kind } = prepareMoveCopy(liveDir, from, to, !!options.replace);

  mkdirSync(dirname(dst.abs), { recursive: true });
  assertParentReal(dst.abs, liveDir);
  if (dst.exists) unlinkSync(dst.abs);
  copyTree(src.abs, dst.abs);
  finalizeMutation(slug);
  return { from: src.rel, to: dst.rel, kind, replaced: dst.exists, bytes, snapshot_version: snapshotVersion };
}

// Create an (empty) directory. Idempotent if it already exists as a directory.
export function createSiteDirectory(slug: string, relPath: string): { path: string; created: boolean; snapshot_version: string | null } {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  const contentDir = contentDirFor(site);
  const target = containedPath(contentDir, relPath);
  if (target.exists) {
    if (!lstatSync(target.abs).isDirectory()) throw new Error(`'${target.rel}' exists and is a file`);
    return { path: target.rel, created: false, snapshot_version: null };
  }
  const snapshotVersion = snapshotIfNeeded(site);
  const liveDir = contentDirFor(getSite(slug)!);
  const live = containedPath(liveDir, relPath);
  mkdirSync(live.abs, { recursive: true });
  assertParentReal(live.abs, liveDir);
  finalizeMutation(slug);
  return { path: live.rel, created: true, snapshot_version: snapshotVersion };
}

// Cache resolved real paths for site directories (cleared on deploy/switch/delete)
const realPathCache = new Map<string, { realPath: string; ts: number }>();

function getCachedRealPath(dir: string): string {
  const now = Date.now();
  const cached = realPathCache.get(dir);
  if (cached && now - cached.ts < SITE_CACHE_TTL) return cached.realPath;
  const realPath = realpathSync(dir);
  realPathCache.set(dir, { realPath, ts: now });
  return realPath;
}

export interface ResolvedSite {
  filePath: string;
  version: string | null;
}

export function resolveSitePath(slug: string, filePath: string, opts: { spaFallback?: boolean } = {}): ResolvedSite | null {
  const site = getSite(slug);
  if (!site || !site.active) return null;

  const siteDir = join(SITES_DIR, slug, "_current");
  if (!existsSync(siteDir)) return null;

  // If site has a root_dir (e.g. "browser"), serve files from that subdirectory
  const contentDir = site.root_dir ? join(siteDir, site.root_dir) : siteDir;
  if (!existsSync(contentDir)) return null;

  let resolved = resolve(contentDir, filePath);

  // Containment check: `child` must equal `parent` or sit strictly beneath it.
  // Requiring the trailing separator avoids the classic prefix-match bug where
  // e.g. ".../sites/blog-evil" satisfies startsWith(".../sites/blog"); a bare
  // startsWith would let one site's slug read a sibling whose name shares its
  // prefix. Not reachable over HTTP today (URLs normalize `..`), but this is the
  // last line of defense, so it should be strict regardless of the caller.
  const within = (child: string, parent: string) =>
    child === parent || child.startsWith(parent + sep);

  // Security: prevent path traversal (check both logical and real paths)
  const realSiteDir = resolve(SITES_DIR, slug);
  if (!within(resolved, realSiteDir)) return null;

  // Cache the realpath of the site dir — it's the same for all files in this site
  const realSiteDirResolved = getCachedRealPath(realSiteDir);

  const ver = site.current_version || null;

  // Try exact file
  if (existsSync(resolved) && statSync(resolved).isFile()) {
    const realPath = realpathSync(resolved);
    if (!within(realPath, realSiteDirResolved)) return null;
    return { filePath: resolved, version: ver };
  }

  // The server asks for "index.html" when the URL names a directory (/slug/),
  // so a missing index.html falls back to its index.htm sibling.
  if (basename(resolved) === "index.html") {
    const htm = resolved.slice(0, -1);
    if (existsSync(htm) && statSync(htm).isFile()) {
      const realPath = realpathSync(htm);
      if (within(realPath, realSiteDirResolved)) return { filePath: htm, version: ver };
    }
  }

  // Try the index document for directories
  if (existsSync(resolved) && statSync(resolved).isDirectory()) {
    const index = findIndexFile(resolved);
    if (index) {
      const realPath = realpathSync(index);
      if (within(realPath, realSiteDirResolved)) return { filePath: index, version: ver };
    }
  }

  // Try appending .html, then .htm (extensionless URLs)
  for (const ext of [".html", ".htm"]) {
    const htmlPath = resolved + ext;
    if (existsSync(htmlPath) && statSync(htmlPath).isFile()) {
      const realPath = realpathSync(htmlPath);
      if (within(realPath, realSiteDirResolved)) return { filePath: htmlPath, version: ver };
    }
  }

  // SPA fallback: serve the root index document for any unmatched route
  if (site.spa && opts.spaFallback !== false) {
    const spaIndex = findIndexFile(contentDir);
    if (spaIndex) return { filePath: spaIndex, version: ver };
  }

  return null;
}

// --- File listing ---
//
// Paths are relative to the served content directory (root_dir-aware) so they
// line up with what upload / delete / rename / copy and the MCP tools accept.
// Directories are listed separately (including empty ones) so the file
// manager can rename or delete a folder as a unit.

export interface SiteFile {
  path: string;
  size: number;
  modified: string;
}

export interface SiteTree {
  files: SiteFile[];
  dirs: string[];
}

export function listSiteTree(slug: string): SiteTree {
  const site = getSite(slug);
  if (!site || !site.current_version) return { files: [], dirs: [] };

  const siteDir = join(SITES_DIR, slug, "_current");
  const contentDir = site.root_dir ? join(siteDir, site.root_dir) : siteDir;
  if (!existsSync(contentDir)) return { files: [], dirs: [] };

  const files: SiteFile[] = [];
  const dirs: string[] = [];
  function walk(dir: string, prefix: string) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue; // never follow; deploy strips these anyway
      if (entry.isDirectory()) {
        dirs.push(rel);
        walk(full, rel);
      } else if (entry.isFile()) {
        const st = statSync(full);
        files.push({ path: rel, size: st.size, modified: st.mtime.toISOString() });
      }
    }
  }
  walk(contentDir, "");
  files.sort((a, b) => a.path.localeCompare(b.path));
  dirs.sort((a, b) => a.localeCompare(b));
  return { files, dirs };
}

export function listSiteFiles(slug: string): SiteFile[] {
  return listSiteTree(slug).files;
}

// --- Reload site from disk (clear all caches, recalculate stats) ---

export function reloadSite(slug: string): boolean {
  const site = getSite(slug);
  if (!site || !site.current_version) return false;

  const versionDir = join(SITES_DIR, slug, site.current_version);
  if (!existsSync(versionDir)) return false;

  // Clear all caches
  invalidateSiteCache(slug);
  // Clear realpath cache entries for this site
  const sitePrefix = join(SITES_DIR, slug);
  for (const key of realPathCache.keys()) {
    if (key.startsWith(sitePrefix)) {
      realPathCache.delete(key);
    }
  }

  // Recalculate stats from disk
  const stats = calcDirStats(versionDir);

  // Update DB with fresh stats
  db.run(
    "UPDATE sites SET size_bytes = ?, file_count = ?, updated_at = datetime('now') WHERE slug = ?",
    stats.size, stats.count, slug
  );

  // Also update the version record
  db.run(
    "UPDATE site_versions SET size_bytes = ?, file_count = ? WHERE site_slug = ? AND version = ?",
    stats.size, stats.count, slug, site.current_version
  );

  // Re-verify the _current symlink points to the right place
  const currentLink = join(SITES_DIR, slug, "_current");
  if (existsSync(currentLink)) {
    try {
      const target = readlinkSync(currentLink);
      const expectedTarget = versionDir;
      // If symlink is broken or points elsewhere, fix it
      if (!existsSync(currentLink) || realpathSync(currentLink) !== realpathSync(expectedTarget)) {
        unlinkSync(currentLink);
        symlinkSync(versionDir, currentLink);
      }
    } catch {
      // Symlink is broken — recreate it
      try { unlinkSync(currentLink); } catch {}
      symlinkSync(versionDir, currentLink);
    }
  } else {
    symlinkSync(versionDir, currentLink);
  }

  // Clear the site cache again so next request gets fresh DB data
  invalidateSiteCache(slug);

  return true;
}

// --- Changing a site's slug ---
//
// The slug is the site's primary key everywhere: its URL path, its folder
// under sites/, and a column in every table that belongs to a site. Changing
// it renames the folder and rewrites every one of those columns in a single
// transaction (foreign keys are deferred so parent and children can move
// together), then repoints the absolute _current symlink. Every column named
// below is discovered from the live schema rather than listed by hand, so a
// table added later is carried along automatically.
//
// Collisions: the new slug must not be another site's slug or another site's
// path alias, and no folder of that name may exist on disk (an orphan from a
// failed delete is never overwritten). Renaming onto one of the site's OWN
// aliases is allowed — the alias is consumed.
//
// keepAlias leaves the old slug behind as a path alias, so existing links and
// bookmarks to /<old>/ keep working.
const SLUG_COLUMNS = new Set(["site_slug", "collection_slug", "item_slug"]);

export interface SlugChangeResult {
  old_slug: string;
  slug: string;
  alias_kept: boolean;
}

export function changeSiteSlug(oldSlug: string, newSlug: string, opts: { keepAlias?: boolean } = {}): SlugChangeResult {
  const site = getSite(oldSlug);
  if (!site) throw new Error(`Site '${oldSlug}' does not exist`);
  newSlug = (newSlug || "").trim().toLowerCase();
  if (!newSlug) throw new Error("New slug is required");
  if (newSlug === oldSlug) throw new Error("The new slug is the same as the current one");
  validateSlug(newSlug);

  invalidateSiteCache(newSlug);
  if (getSite(newSlug)) throw new Error(`A site with the slug '${newSlug}' already exists`);
  const aliasOwner = db.query("SELECT site_slug FROM site_aliases WHERE alias = ?").get(newSlug) as { site_slug: string } | null;
  if (aliasOwner && aliasOwner.site_slug !== oldSlug) {
    throw new Error(`'${newSlug}' is already an alias of the site '${aliasOwner.site_slug}'`);
  }
  const oldDir = join(SITES_DIR, oldSlug);
  const newDir = join(SITES_DIR, newSlug);
  if (existsSync(newDir) || (() => { try { lstatSync(newDir); return true; } catch { return false; } })()) {
    throw new Error(`A folder named '${newSlug}' already exists in the sites directory; remove it before using this slug`);
  }

  // Every (table, column) pair that holds a site slug, read from the schema.
  const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
  const targets: { table: string; column: string }[] = [];
  for (const { name } of tables) {
    if (name === "sites") continue;
    const cols = db.query(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as { name: string }[];
    for (const c of cols) if (SLUG_COLUMNS.has(c.name)) targets.push({ table: name, column: c.name });
  }

  const movedDir = existsSync(oldDir);
  if (movedDir) renameSync(oldDir, newDir);

  try {
    const tx = db.transaction(() => {
      db.exec("PRAGMA defer_foreign_keys = ON");
      // The alias being consumed must go before anything else claims the name.
      if (aliasOwner) db.run("DELETE FROM site_aliases WHERE alias = ?", newSlug);
      db.run("UPDATE sites SET slug = ?, updated_at = datetime('now') WHERE slug = ?", newSlug, oldSlug);
      for (const t of targets) {
        db.run(`UPDATE "${t.table}" SET "${t.column}" = ? WHERE "${t.column}" = ?`, newSlug, oldSlug);
      }
      if (opts.keepAlias) {
        db.run("INSERT INTO site_aliases (alias, site_slug) VALUES (?, ?)", oldSlug, newSlug);
      }
      // A default landing page that named the old slug follows the site.
      const landing = getDefaultSite();
      if (landing.target === oldSlug) {
        const value = JSON.stringify({ ...landing, target: newSlug });
        db.run("UPDATE config SET value = ? WHERE key = 'default_site'", value);
      }
    });
    tx();
  } catch (e) {
    if (movedDir) { try { renameSync(newDir, oldDir); } catch (_) {} }
    throw e;
  }

  // _current is an absolute symlink into the old folder; repoint it.
  if (site.site_type === "web" && site.current_version && existsSync(join(newDir, site.current_version))) {
    const link = join(newDir, "_current");
    try { unlinkSync(link); } catch (_) {}
    try { symlinkSync(join(newDir, site.current_version), link); } catch (_) {}
  }

  invalidateSiteCache();
  invalidateHostAliasCache();
  invalidateDefaultSiteCache();
  invalidateProtectCache();
  for (const key of realPathCache.keys()) {
    if (key === oldDir || key.startsWith(oldDir + sep)) realPathCache.delete(key);
  }
  return { old_slug: oldSlug, slug: newSlug, alias_kept: !!opts.keepAlias };
}

// --- Site aliases ---

export function resolveAlias(slug: string): string {
  const row = db.query("SELECT site_slug FROM site_aliases WHERE alias = ?").get(slug) as { site_slug: string } | null;
  return row ? row.site_slug : slug;
}

export function getAliases(siteSlug: string): string[] {
  const rows = db.query("SELECT alias FROM site_aliases WHERE site_slug = ? ORDER BY alias").all(siteSlug) as { alias: string }[];
  return rows.map(r => r.alias);
}

export function addAlias(alias: string, siteSlug: string): void {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(alias)) {
    throw new Error("Alias must be lowercase alphanumeric with hyphens, not starting/ending with hyphen");
  }
  if (alias.startsWith("_")) {
    throw new Error("Aliases starting with _ are reserved");
  }
  // Don't allow alias that conflicts with an existing site slug
  const existing = getSite(alias);
  if (existing) {
    throw new Error(`Cannot create alias '${alias}' — a site with that slug already exists`);
  }
  db.run("INSERT INTO site_aliases (alias, site_slug) VALUES (?, ?)", alias, siteSlug);
}

export function removeAlias(alias: string, siteSlug: string): boolean {
  const result = db.run("DELETE FROM site_aliases WHERE alias = ? AND site_slug = ?", alias, siteSlug);
  return result.changes > 0;
}

// --- Host aliases (custom domain -> site slug) ---

// Normalize a Host header value: lowercase, strip port, strip IPv6 brackets.
// Returns "" for missing/empty input. Does not validate — that's a separate step.
export function normalizeHost(hostHeader: string | null | undefined): string {
  if (!hostHeader) return "";
  let h = hostHeader.toLowerCase().trim();
  if (!h) return "";
  if (h.startsWith("[")) {
    // IPv6: [::1]:8080 -> ::1, [::1] -> ::1
    const close = h.indexOf("]");
    if (close === -1) return "";
    h = h.substring(1, close);
  } else {
    // host:port -> host. Bare hosts without ":" are unaffected.
    const colon = h.lastIndexOf(":");
    if (colon !== -1) h = h.substring(0, colon);
  }
  return h;
}

// Validate a host alias: lowercase DNS hostname with at least one dot,
// labels start/end with alphanumeric (no leading/trailing hyphens), max 253 chars.
// Bare IPs and "localhost" are rejected by design — host aliases are for custom
// domains, not the canonical hostname.
const HOST_ALIAS_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export function validateHostAlias(host: string): string {
  const normalized = host.toLowerCase().trim();
  if (!normalized) throw new Error("Host is required");
  if (normalized.length > 253) throw new Error("Host exceeds 253 characters");
  if (!HOST_ALIAS_PATTERN.test(normalized)) {
    throw new Error("Host must be a valid domain (e.g. example.com), lowercase, no underscores or leading/trailing hyphens");
  }
  return normalized;
}

// In-memory cache of host -> slug mapping. Invalidated on any write.
let hostAliasCache: Map<string, string> | null = null;
const hostAliasCacheLock = { ts: 0 };
const HOST_ALIAS_CACHE_TTL = 60_000;

function loadHostAliasCache(): Map<string, string> {
  const rows = db.query("SELECT host, site_slug FROM host_aliases").all() as { host: string; site_slug: string }[];
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.host, r.site_slug);
  return map;
}

export function invalidateHostAliasCache(): void {
  hostAliasCache = null;
  hostAliasCacheLock.ts = 0;
}

// Look up a normalized host. Returns the target site slug, or null if no match.
export function resolveHostAlias(host: string): string | null {
  if (!host) return null;
  const now = Date.now();
  if (!hostAliasCache || now - hostAliasCacheLock.ts > HOST_ALIAS_CACHE_TTL) {
    hostAliasCache = loadHostAliasCache();
    hostAliasCacheLock.ts = now;
  }
  return hostAliasCache.get(host) || null;
}

export function listAllHostAliases(): { host: string; site_slug: string; created_at: string }[] {
  return db.query("SELECT host, site_slug, created_at FROM host_aliases ORDER BY host")
    .all() as { host: string; site_slug: string; created_at: string }[];
}

// --- CMS scaffolding ---
//
// The CMS feature scaffolds a `.cms/` directory into the site's served content
// directory. Layout:
//   .cms/
//     VERSION                 — installed scaffold version
//     templates/list.html     — list page (visited at /<slug>/.cms/templates/list.html)
//     templates/story.html    — single post page
//     content/index.json      — master index (metadata only)
//     content/categories.json
//     content/posts/*.json    — one file per post
//
// The JS library and default CSS live globally at `/_cms/cms.js` and
// `/_cms/cms.css`, sourced from the cms_lib_files table (see cms-lib.ts).
// Templates reference those absolute paths so the same lib serves every site
// regardless of routing mode (canonical, host-aliased, or path-prefixed).

const CMS_DIR_NAME = ".cms";

function getCmsDir(site: Site): string {
  const siteDir = join(SITES_DIR, site.slug, "_current");
  const contentDir = site.root_dir ? join(siteDir, site.root_dir) : siteDir;
  return join(contentDir, CMS_DIR_NAME);
}

export interface CmsStatus {
  enabled: boolean;
  scaffolded: boolean;
  installed_version: string | null;
  current_scaffold_version: string;
  post_count: number;
  draft_count: number;
  categories: number;
  list_url: string | null;
  story_url: string | null;
}

export function getCmsStatus(slug: string): CmsStatus {
  const site = getSite(slug);
  if (!site) {
    return {
      enabled: false, scaffolded: false, installed_version: null,
      current_scaffold_version: CMS_LIB_VERSION,
      post_count: 0, draft_count: 0, categories: 0,
      list_url: null, story_url: null,
    };
  }

  let installed: string | null = null;
  let postCount = 0, draftCount = 0, categories = 0;

  if (site.current_version) {
    const cmsDir = getCmsDir(site);
    const versionFile = join(cmsDir, "VERSION");
    if (existsSync(versionFile)) {
      try { installed = readFileSync(versionFile, "utf-8").trim(); } catch (_) {}
    }
    const indexFile = join(cmsDir, "content", "index.json");
    if (existsSync(indexFile)) {
      try {
        const data = JSON.parse(readFileSync(indexFile, "utf-8"));
        const posts = Array.isArray(data?.posts) ? data.posts : [];
        postCount = posts.length;
        draftCount = posts.filter((p: any) => p && p.draft).length;
      } catch (_) {}
    }
    const catFile = join(cmsDir, "content", "categories.json");
    if (existsSync(catFile)) {
      try {
        const data = JSON.parse(readFileSync(catFile, "utf-8"));
        categories = Array.isArray(data?.categories) ? data.categories.length : 0;
      } catch (_) {}
    }
  }

  const listUrl = `/${slug}/.cms/templates/list.html`;
  const storyUrl = `/${slug}/.cms/templates/story.html`;

  return {
    enabled: !!site.cms_enabled,
    scaffolded: installed !== null,
    installed_version: installed,
    current_scaffold_version: CMS_LIB_VERSION,
    post_count: postCount,
    draft_count: draftCount,
    categories,
    list_url: site.cms_enabled ? listUrl : null,
    story_url: site.cms_enabled ? storyUrl : null,
  };
}

function writeScaffoldFile(cmsDir: string, relPath: string, content: string): void {
  const dest = join(cmsDir, relPath);
  // Defense-in-depth: ensure the resolved path stays inside cmsDir.
  const resolved = resolve(dest);
  if (!resolved.startsWith(resolve(cmsDir) + "/") && resolved !== resolve(cmsDir)) {
    throw new Error("Scaffold path escapes cms directory");
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, content, "utf-8");
}

function recalcSiteStats(slug: string): void {
  const site = getSite(slug);
  if (!site || !site.current_version) return;
  const versionDir = join(SITES_DIR, slug, site.current_version);
  const stats = calcDirStats(versionDir);
  db.run(
    "UPDATE site_versions SET size_bytes = ?, file_count = ? WHERE site_slug = ? AND version = ?",
    stats.size, stats.count, slug, site.current_version
  );
  db.run(
    "UPDATE sites SET size_bytes = ?, file_count = ?, updated_at = datetime('now') WHERE slug = ?",
    stats.size, stats.count, slug
  );
  invalidateSiteCache(slug);
}

export interface CmsInitResult {
  scaffolded_files: string[];
  installed_version: string;
}

// Lay down the .cms/ directory for a site and flip cms_enabled on.
// Templates and content are preserved if already present; only the VERSION
// marker is overwritten so it tracks the scaffold layout the binary knows about.
export function cmsInit(slug: string): CmsInitResult {
  const site = getSite(slug);
  if (!site) throw new Error("Site not found");
  if (!site.current_version) throw new Error("Site has no current version");

  const cmsDir = getCmsDir(site);
  const scaffolded: string[] = [];
  for (const f of getScaffoldFiles()) {
    const dest = join(cmsDir, f.path);
    if (existsSync(dest) && f.preserveIfExists) continue;
    writeScaffoldFile(cmsDir, f.path, f.content);
    scaffolded.push(f.path);
  }

  db.run(
    "UPDATE sites SET cms_enabled = 1, cms_lib_version = ?, updated_at = datetime('now') WHERE slug = ?",
    CMS_LIB_VERSION, slug
  );
  invalidateSiteCache(slug);
  recalcSiteStats(slug);

  return { scaffolded_files: scaffolded, installed_version: CMS_LIB_VERSION };
}

export function getHostAliases(siteSlug: string): string[] {
  const rows = db.query("SELECT host FROM host_aliases WHERE site_slug = ? ORDER BY host")
    .all(siteSlug) as { host: string }[];
  return rows.map(r => r.host);
}

export function addHostAlias(host: string, siteSlug: string): string {
  const normalized = validateHostAlias(host);
  const site = getSite(siteSlug);
  if (!site) {
    throw new Error(`Site '${siteSlug}' does not exist`);
  }
  // Reject collisions across all sites (PRIMARY KEY also enforces this, but a
  // friendlier error tells the admin which site already owns the host).
  const existing = db.query("SELECT site_slug FROM host_aliases WHERE host = ?")
    .get(normalized) as { site_slug: string } | null;
  if (existing) {
    if (existing.site_slug === siteSlug) {
      throw new Error(`Host '${normalized}' is already aliased to this site`);
    }
    throw new Error(`Host '${normalized}' is already aliased to site '${existing.site_slug}'`);
  }
  db.run("INSERT INTO host_aliases (host, site_slug) VALUES (?, ?)", normalized, siteSlug);
  invalidateHostAliasCache();
  return normalized;
}

export function removeHostAlias(host: string, siteSlug: string): boolean {
  const normalized = host.toLowerCase().trim();
  const result = db.run(
    "DELETE FROM host_aliases WHERE host = ? AND site_slug = ?",
    normalized, siteSlug
  );
  if (result.changes > 0) invalidateHostAliasCache();
  return result.changes > 0;
}

// --- Site health: detecting and repairing broken state ---
//
// A site is "broken" when its on-disk layout doesn't match what the DB says.
// Typical causes: a restore that stripped the _current symlink (zip-slip
// defense also strips legitimate _current), a manual rm of a version dir,
// or an interrupted deploy.

export type SiteHealthStatus =
  | "ok"
  | "no_current_version"     // DB has no current_version recorded
  | "missing_version_dir"    // current_version is set but its directory is gone
  | "missing_current_link"   // version dir exists but _current symlink is gone
  | "wrong_current_link";    // _current points at a different version than DB says

export interface SiteHealth {
  slug: string;
  status: SiteHealthStatus;
  current_version: string | null;
  detail: string;
}

// Check whether a site's on-disk state matches the DB. Pure inspection — no writes.
export function checkSiteHealth(slug: string): SiteHealth {
  const site = getSite(slug);
  if (!site) {
    return { slug, status: "missing_version_dir", current_version: null, detail: "site not in database" };
  }
  if (site.site_type === "collection") {
    // A collection is rendered from the database; its _collection/ folder
    // only holds optional images, so there is nothing on disk to verify.
    return { slug, status: "ok", current_version: null, detail: "" };
  }
  if (site.site_type === "repository") {
    // Repositories keep everything under _repo/ (content-addressed objects);
    // there is no version directory or _current link to verify.
    const repoDir = join(SITES_DIR, slug, "_repo");
    return existsSync(repoDir)
      ? { slug, status: "ok", current_version: null, detail: "" }
      : { slug, status: "missing_version_dir", current_version: null, detail: "repository directory missing: _repo" };
  }
  if (!site.current_version) {
    return { slug, status: "no_current_version", current_version: null, detail: "DB has no current_version recorded" };
  }
  const versionDir = join(SITES_DIR, slug, site.current_version);
  if (!existsSync(versionDir)) {
    return { slug, status: "missing_version_dir", current_version: site.current_version, detail: `version directory missing: ${site.current_version}` };
  }
  const currentLink = join(SITES_DIR, slug, "_current");
  if (!existsSync(currentLink)) {
    return { slug, status: "missing_current_link", current_version: site.current_version, detail: "_current symlink missing" };
  }
  try {
    const target = realpathSync(currentLink);
    const expected = realpathSync(versionDir);
    if (target !== expected) {
      return { slug, status: "wrong_current_link", current_version: site.current_version, detail: `_current points at ${target}, expected ${expected}` };
    }
  } catch {
    return { slug, status: "missing_current_link", current_version: site.current_version, detail: "_current symlink unreadable" };
  }
  return { slug, status: "ok", current_version: site.current_version, detail: "" };
}

export function isSiteBroken(slug: string): boolean {
  return checkSiteHealth(slug).status !== "ok";
}

export interface RebuildResult {
  repaired: string[];        // slugs whose _current was (re)created or corrected
  warnings: string[];        // human-readable messages for sites that can't be repaired
  ok: string[];              // slugs that were already healthy
}

// Walk every site in the DB and (re)create the _current symlink to point at
// the version recorded as current. Idempotent: skips sites that are already
// correct. Use case: after restoreBackup strips all symlinks, after manual
// filesystem fixes, or as a self-heal at startup.
//
// Security: only creates symlinks whose target is a real subdirectory of the
// same site's directory. Never follows or creates anything that escapes
// SITES_DIR/<slug>/. The version name is validated against the directory
// listing — we don't trust the DB value as a free-form path.
export function rebuildCurrentSymlinks(): RebuildResult {
  const result: RebuildResult = { repaired: [], warnings: [], ok: [] };
  const sites = db.query("SELECT slug, current_version, site_type FROM sites").all() as { slug: string; current_version: string | null; site_type: string }[];

  for (const row of sites) {
    const { slug, current_version } = row;

    // Repository and collection sites have no _current symlink by design.
    if (row.site_type === "collection") { result.ok.push(slug); continue; }
    if (row.site_type === "repository") {
      if (existsSync(join(SITES_DIR, slug, "_repo"))) result.ok.push(slug);
      else result.warnings.push(`Site '${slug}': repository directory _repo is missing on disk`);
      continue;
    }

    if (!current_version) {
      result.warnings.push(`Site '${slug}': no current version recorded in database`);
      continue;
    }

    const siteDir = join(SITES_DIR, slug);
    if (!existsSync(siteDir)) {
      result.warnings.push(`Site '${slug}': site directory missing entirely`);
      continue;
    }

    // Verify the named version is a real subdirectory — guards against the
    // DB ever storing something like "../etc/passwd". Pull the directory
    // listing and confirm the value is one of its entries.
    const entries = readdirSync(siteDir, { withFileTypes: true });
    const versionEntry = entries.find(e => e.isDirectory() && e.name === current_version);
    if (!versionEntry) {
      result.warnings.push(`Site '${slug}': version directory '${current_version}' is missing on disk`);
      continue;
    }

    const versionDir = join(siteDir, current_version);
    const currentLink = join(siteDir, "_current");

    // Quick health check first so we don't pointlessly re-create a valid link.
    const health = checkSiteHealth(slug);
    if (health.status === "ok") {
      result.ok.push(slug);
      continue;
    }

    // Remove whatever's there (broken symlink, wrong-target symlink, or — in
    // a malicious-archive corner case — a regular file or directory). lstat
    // so we don't follow into the target.
    if (existsSync(currentLink) || (() => { try { lstatSync(currentLink); return true; } catch { return false; } })()) {
      try {
        const st = lstatSync(currentLink);
        if (st.isDirectory() && !st.isSymbolicLink()) {
          rmSync(currentLink, { recursive: true });
        } else {
          unlinkSync(currentLink);
        }
      } catch {
        // Already gone or unreadable; carry on to create fresh symlink.
      }
    }

    try {
      symlinkSync(versionDir, currentLink);
      result.repaired.push(slug);
      invalidateSiteCache(slug);
    } catch (e: any) {
      result.warnings.push(`Site '${slug}': failed to create _current symlink: ${e?.message || e}`);
    }
  }

  return result;
}

// --- Default landing page ---
// Where a visitor lands when they hit the canonical hostname's root ("/").
// Unset: redirect to the admin sign-in (the historical behavior). Set to a
// site slug: redirect to that site. Set to an http(s) URL: redirect there.
// `footer` shows a slim admin-link bar over the default site's pages so an
// administrator can still find the panel once the root no longer points at it.
// Stored as one JSON blob under config.default_site; the config table is
// included wholesale in backups, so this survives restore automatically.

export interface DefaultSiteConfig {
  target: string;   // "" | site slug | absolute http(s) URL
  footer: boolean;  // show the admin footer bar on the default site's pages
}

const DEFAULT_SITE_DEFAULTS: DefaultSiteConfig = { target: "", footer: true };

// Cached like host aliases: the root-route and every HTML response consult it.
let defaultSiteCache: DefaultSiteConfig | null = null;

export function getDefaultSite(): DefaultSiteConfig {
  if (defaultSiteCache) return { ...defaultSiteCache };
  const row = db.query("SELECT value FROM config WHERE key = 'default_site'").get() as { value: string } | null;
  let cfg = { ...DEFAULT_SITE_DEFAULTS };
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value);
      if (parsed && typeof parsed === "object") {
        cfg = {
          target: typeof parsed.target === "string" ? parsed.target : "",
          footer: parsed.footer !== false,
        };
      }
    } catch { /* corrupt value — fall back to defaults */ }
  }
  defaultSiteCache = cfg;
  return { ...cfg };
}

export function invalidateDefaultSiteCache(): void {
  defaultSiteCache = null;
}

// Validate and normalize a target. Returns "" (admin), a site slug, or an
// absolute http(s) URL. Throws on anything else so a typo can't silently
// send every root visit to a 404.
export function normalizeDefaultSiteTarget(raw: unknown): string {
  const target = typeof raw === "string" ? raw.trim() : "";
  if (!target) return "";
  if (/^https?:\/\//i.test(target)) {
    let u: URL;
    try { u = new URL(target); } catch { throw new Error("Default site URL is not valid"); }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Default site URL must use http or https");
    if (u.username || u.password) throw new Error("Default site URL must not contain credentials");
    return u.toString();
  }
  if (!/^[a-z0-9-]+$/.test(target)) {
    throw new Error("Default site must be a site slug (lowercase letters, digits, hyphens) or an http(s) URL");
  }
  // Accept the primary slug or any path alias of a real site.
  if (!getSite(resolveAlias(target))) throw new Error(`Site '${target}' does not exist`);
  return target;
}

export function setDefaultSite(input: Partial<DefaultSiteConfig>): DefaultSiteConfig {
  const current = getDefaultSite();
  const updated: DefaultSiteConfig = {
    target: input.target === undefined ? current.target : normalizeDefaultSiteTarget(input.target),
    footer: input.footer === undefined ? current.footer : !!input.footer,
  };
  const value = JSON.stringify(updated);
  db.run(
    "INSERT INTO config (key, value) VALUES ('default_site', ?) ON CONFLICT(key) DO UPDATE SET value = ?",
    value, value
  );
  invalidateDefaultSiteCache();
  return updated;
}

// The slug (alias-resolved) whose pages should carry the admin footer, or
// null when the default target is unset, an external URL, or footer is off.
export function getDefaultSiteFooterSlug(): string | null {
  const cfg = getDefaultSite();
  if (!cfg.footer || !cfg.target || /^https?:\/\//i.test(cfg.target)) return null;
  return resolveAlias(cfg.target);
}
