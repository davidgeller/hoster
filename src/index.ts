import { dirname } from "path";
import { createServer } from "./server";
import { cleanExpiredSessions, cleanExpiredPending2fa, migrateLegacyAdmin } from "./auth";
import { cleanExpiredChallenges } from "./webauthn";
import { pruneExpired as pruneExpiredOauth } from "./oauth";
import { rebuildCurrentSymlinks, UPLOAD_TMP_DIR } from "./sites";
import { cleanTempDir } from "./chunked";
import { purgeExpiredRepoTrash, cleanRepoTemp, purgeStaleRepoShares } from "./repo";

export const VERSION = "__BUILD_VERSION__";
// Release number from package.json, stamped by build-pi.sh. Falls back to
// reading package.json when running from source.
export const APP_VERSION: string = (() => {
  const stamped = "__APP_VERSION__";
  if (!stamped.startsWith("__")) return stamped;
  try { return JSON.parse(require("fs").readFileSync(require("path").join(process.env.HOSTER_HOME || dirname(process.execPath), "package.json"), "utf8")).version || "dev"; }
  catch { try { return JSON.parse(require("fs").readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "dev"; } catch { return "dev"; } }
})();
const PORT = parseInt(process.env.PORT || "3500");
const BASE = process.env.HOSTER_HOME || dirname(process.execPath);

console.log(`
  ╦ ╦╔═╗╔═╗╔╦╗╔═╗╦═╗
  ╠═╣║ ║╚═╗ ║ ║╣ ╠╦╝
  ╩ ╩╚═╝╚═╝ ╩ ╚═╝╩╚═

  Lightweight Web Hosting Platform
  Port: ${PORT}
  Version: ${APP_VERSION} (build ${VERSION})
  Admin:   http://localhost:${PORT}/_admin
  Base:    ${BASE}
`);

// v1.5 upgrade: convert the pre-multi-admin config-table administrator into a
// real account (username "admin"). No-op on databases that already migrated.
const migration = migrateLegacyAdmin();
if (migration.migrated) {
  console.log(`  Migrated the platform administrator to account '${migration.username}'. Sign in with that username.`);
}

// Self-heal: at startup, walk every site in the DB and (re)create _current
// symlinks. Catches missing/broken links from any cause — restore that
// stripped them, manual filesystem fixes, partial deploys, etc. Idempotent
// on healthy sites (no-op); only writes when something is wrong.
const rebuild = rebuildCurrentSymlinks();
if (rebuild.repaired.length > 0) {
  console.log(`  Self-heal: repaired _current for ${rebuild.repaired.length} site(s): ${rebuild.repaired.join(", ")}`);
}
for (const w of rebuild.warnings) {
  console.warn(`  Warning: ${w}`);
}

const server = createServer(PORT);
console.log(`  Server running at http://localhost:${server.port}`);

// --- Periodic cleanup ---
// Runs hourly: expires sessions, pending 2FA tokens, WebAuthn challenges, OAuth codes, dead OAuth
// tokens, and unused DCR registrations. Keeps the DB from accumulating dead
// state and lets time-based revocations actually take effect.
function runPeriodicCleanup() {
  try {
    cleanExpiredSessions();
    cleanExpiredPending2fa();
    cleanExpiredChallenges();
    pruneExpiredOauth();
    // Repository sites: empty trash older than the retention window and drop
    // abandoned upload temp files.
    purgeExpiredRepoTrash();
    cleanRepoTemp();
    cleanTempDir(UPLOAD_TMP_DIR);
    purgeStaleRepoShares();
  } catch (e: any) {
    console.error("Periodic cleanup error:", e?.message || e);
  }
}
// Run once at startup (catches sessions etc. that expired while the process was down),
// then every hour.
runPeriodicCleanup();
setInterval(runPeriodicCleanup, 60 * 60 * 1000);
