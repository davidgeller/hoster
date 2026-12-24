import {
  createSession, destroySession, destroyAllSessions, validateSession,
  getSessionToken, getClientIp, isRateLimited, isSetup,
  sessionCookie, cleanExpiredSessions, validateCsrf, getCsrfToken,
  isTotpEnabled, generateTotpSecret, getTotpQrDataUrl, verifyTotpCode,
  enableTotp, disableTotp, generateRecoveryCodes, getRemainingRecoveryCodes,
  setPendingTotpSecret, getPendingTotpSecret, clearPendingTotpSecret,
  getTotpSecret, verifyTotpOrRecovery,
  createPending2faToken, consumePending2faToken, peekPending2faUser,
  cleanExpiredPending2fa,
  isTotpRateLimited, recordTotpAttempt,
  recordLoginAttempt,
  auditLog, getAuditLog,
  getSessionUser, destroySessionsForUser, pruneSessionsForUser, verifyUserPassword, verifyPasswordForUser,
  setUserPassword, getUser, generatePassword,
  getUserSiteSlugs, listAdminUsers, createAdminUser, updateAdminUser, deleteAdminUser,
  type Principal,
} from "./auth";
import {
  listSites, getSite, deploySite, assertDeployable, createBlankSite, deleteSite, toggleSite,
  listVersions, switchVersion, deleteVersion, commitVersion, setVersionMeta, updateSiteSettings,
  setSitePinned, renameSite, zipCurrentVersion, changeSiteSlug,
  getAliases, addAlias, removeAlias,
  getHostAliases, addHostAlias, removeHostAlias, listAllHostAliases,
  listSiteTree, reloadSite, uploadFileToSite,
  deleteSitePaths, renameSitePath, copySitePath, createSiteDirectory,
  checkSiteHealth, rebuildCurrentSymlinks,
  getCmsStatus, cmsInit,
  setSiteAllowedCountries, updateRepoSettings, setSiteBlockAiBots,
  MAX_UPLOAD_SIZE, UPLOAD_TMP_DIR,
} from "./sites";
import { beginChunks, appendChunk, finishChunks, abortChunks } from "./chunked";
import { mkdirSync, unlinkSync } from "fs";
import { listGroups, createGroup, updateGroup, deleteGroup, reorderGroups, setSiteGroups, getSiteGroupIds, getSelectedGroup, setSelectedGroup, joinSelectedGroup } from "./groups";
import {
  createRepositorySite, repoStats, exportRepoBackup, importRepoBackup, setRepoBanner, clearRepoBanner,
} from "./repo";
import {
  listCmsLibFiles, getCmsLibFile, updateCmsLibFile, resetCmsLibFile,
} from "./cms-lib";
import {
  getOverviewStats, getTopSites, getTopPaths, getTrafficOverTime,
  getBandwidthOverTime,
  getTopCountries, getTopBrowsers, getRecentRequests,
  getStatusCodeBreakdown, getSiteStats, getBlockedRequests,
  getAllowedCountries, setAllowedCountries,
  getAutoBlockConfig, setAutoBlockConfig, getBlockedIps, unblockIp, blockIp,
} from "./analytics";
import { getInsights } from "./insights";
import { getOriginConfig, setOriginConfig, instanceId, adminOrigin, sitesOrigin, normalizeHostSetting, verifyReachesThisServer } from "./origin";
import { getHealth, getHealthSummary, checkpointWal, quickCheck, tableSizes, pruneRequests, vacuum } from "./health";
import { getShieldConfig, setShieldConfig, resetShieldCounters, isValidIp } from "./shield";
import { listCountries } from "./countries";
import { listRules, createRule, updateRule, deleteRule, addCode, updateCode, deleteCode, generateCode } from "./protect";
import { getDefaultSite, setDefaultSite } from "./sites";
import { createMcpToken, listMcpTokens, deleteMcpToken, getMcpAuditLog } from "./mcp";
import { listApiKeys, createApiKey, revokeApiKey, deleteApiKey } from "./api-v1";
import {
  listOauthGrants, revokeOauthGrant, listOauthClients, deleteOauthClient,
  listSiteDelegates, createSiteDelegate, deleteSiteDelegate,
} from "./oauth";
import { createBackup, previewBackup, restoreBackup } from "./backup";
import {
  createCollectionSite, updateCollectionSettings, countCollectionItems, listCollectionItemViews, planCollectionItems, setCollectionItems,
  setCollectionImage, clearCollectionImage, setCardImage, clearCardImage,
} from "./collection";
import {
  getRpContext, beginRegistration, finishRegistration,
  beginLogin as beginPasskeyLogin, finishLogin as finishPasskeyLogin,
  listCredentials, deleteCredential, hasCredentialsForRp,
} from "./webauthn";

function json(data: any, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

// Parse a JSON request body without letting a malformed/empty body escalate to
// an unhandled 500. Returns null on any parse failure so callers can answer a
// clean 400 instead. (A raw `await req.json()` throws SyntaxError on bad input,
// which the top-level handler would otherwise surface as "Internal Server Error".)
async function readJsonBody<T = any>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

// Variant for endpoints where an empty body is legitimate (optional params).
async function readJsonBodyOrEmpty<T = any>(req: Request): Promise<T> {
  return ((await readJsonBody<T>(req)) ?? {}) as T;
}

function unauthorized(): Response {
  return json({ error: "Unauthorized" }, 401);
}

function sessionResponse(ip: string, userId: number): Response {
  // Each login gets its own session; the account's other devices stay signed
  // in. Only the oldest sessions past the per-account cap are dropped.
  pruneSessionsForUser(userId);
  const { sessionToken, csrfToken } = createSession(ip, userId);
  // Tell the client up front when the account is on a temporary password so
  // it can go straight to the "choose a new password" screen.
  const mustChange = !!getUser(userId)?.mustChangePassword;
  return json({ ok: true, csrf_token: csrfToken, must_change_password: mustChange }, 200, { "Set-Cookie": sessionCookie(sessionToken) });
}

function clampInt(value: string | null, defaultVal: number, min: number, max: number): number {
  const parsed = parseInt(value || String(defaultVal)) || defaultVal;
  return Math.min(Math.max(min, parsed), max);
}

export async function handleAdminApi(req: Request, path: string): Promise<Response | null> {
  const ip = getClientIp(req);

  // --- Setup endpoint (first administrator) ---
  if (path === "/_admin/api/setup" && req.method === "POST") {
    if (isSetup()) return json({ error: "Already configured" }, 400);
    const body = await readJsonBody<{ username?: string; password?: string }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    if (!body.password || body.password.length < 8) {
      return json({ error: "Password must be at least 8 characters" }, 400);
    }
    const username = (body.username || "admin").trim();
    try {
      const userId = await createAdminUser(username, body.password, { isAdmin: true });
      auditLog("setup", `Initial administrator '${username.toLowerCase()}' created`, ip, username.toLowerCase());
      return sessionResponse(ip, userId);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Login (username + password) ---
  if (path === "/_admin/api/login" && req.method === "POST") {
    if (!isSetup()) return json({ error: "Not configured — create the first administrator" }, 400);
    if (isRateLimited(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
    const body = await readJsonBody<{ username?: string; password?: string }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const username = (body.username || "").trim();
    if (!username || !body.password) return json({ error: "Username and password required" }, 400);

    const user = await verifyUserPassword(username, body.password, ip);
    if (!user) {
      auditLog("login_failed", `user:${username.toLowerCase()}`, ip, null);
      return json({ error: "Invalid credentials" }, 401);
    }

    // If 2FA is enabled on this account, don't create a session yet — issue a
    // pending 2FA token bound to the account and the IP.
    if (isTotpEnabled(user.userId)) {
      const pendingToken = createPending2faToken(ip, user.userId);
      return json({ requires_2fa: true, pending_token: pendingToken });
    }

    auditLog("login", null, ip, user.username);
    return sessionResponse(ip, user.userId);
  }

  // --- 2FA Verification (during login) ---
  if (path === "/_admin/api/login/2fa" && req.method === "POST") {
    if (isTotpRateLimited(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
    const body = await readJsonBody<{ pending_token?: string; code?: string }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    if (!body.pending_token || !body.code) return json({ error: "Token and code required" }, 400);

    const userId = peekPending2faUser(body.pending_token);
    if (userId == null) return json({ error: "Session expired. Please log in again." }, 401);
    const user = getUser(userId);
    if (!user) return json({ error: "Session expired. Please log in again." }, 401);

    // Try TOTP code first, then recovery code
    if (verifyTotpOrRecovery(userId, body.code)) {
      // Atomically consume the pending token — prevents race conditions.
      // Also enforces IP-binding: the consume must come from the same IP that
      // began the login flow. Refuses to complete 2FA across an IP change.
      const consumedFor = consumePending2faToken(body.pending_token, ip);
      if (consumedFor == null || consumedFor !== userId) {
        return json({ error: "Session expired or IP changed. Please log in again." }, 401);
      }
      recordTotpAttempt(ip, true);
      auditLog("login_2fa", null, ip, user.username);
      return sessionResponse(ip, userId);
    }

    recordTotpAttempt(ip, false);
    auditLog("login_2fa_failed", null, ip, user.username);
    return json({ error: "Invalid code" }, 401);
  }

  // --- Passkey login (standalone, no password) ---
  //
  // A passkey is possession + user verification in one step, so it stands in
  // for the whole password+TOTP flow rather than bolting onto it. The
  // credential identifies the account, so no username is typed first.
  if (path === "/_admin/api/login/passkey/options" && req.method === "POST") {
    if (!isSetup()) return json({ error: "Not configured — create the first administrator" }, 400);
    if (isRateLimited(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
    const rp = getRpContext(req);
    if (!rp) return json({ error: "Passkeys require HTTPS (or localhost)" }, 400);
    try {
      return json(await beginPasskeyLogin(rp, ip));
    } catch (e: any) {
      return json({ error: e?.message || "Could not start passkey sign-in" }, 400);
    }
  }

  if (path === "/_admin/api/login/passkey/verify" && req.method === "POST") {
    if (!isSetup()) return json({ error: "Not configured — create the first administrator" }, 400);
    if (isRateLimited(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
    const rp = getRpContext(req);
    if (!rp) return json({ error: "Passkeys require HTTPS (or localhost)" }, 400);
    const body = await readJsonBody<{ response?: any }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    if (!body.response) return json({ error: "Passkey response required" }, 400);
    try {
      const credential = await finishPasskeyLogin(rp, ip, body.response);
      const owner = credential.user_id != null ? getUser(credential.user_id) : null;
      if (!owner) throw new Error("Unrecognized passkey");
      recordLoginAttempt(ip, true);
      auditLog("login_passkey", credential.label, ip, owner.username);
      return sessionResponse(ip, owner.userId);
    } catch (e: any) {
      recordLoginAttempt(ip, false);
      auditLog("login_passkey_failed", e?.message || null, ip, null);
      return json({ error: e?.message || "Passkey sign-in failed" }, 401);
    }
  }

  // --- Logout ---
  if (path === "/_admin/api/logout" && req.method === "POST") {
    const token = getSessionToken(req);
    if (token) destroySession(token);
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("deleted", 0) });
  }

  // --- Auth check ---
  if (path === "/_admin/api/auth-check") {
    const token = getSessionToken(req);
    const authed = validateSession(token, ip);
    const csrf = authed ? getCsrfToken(token) : null;
    const who = authed ? getSessionUser(token) : null;
    // Passkeys are hostname-scoped, so both flags are answered for the host
    // this request arrived on: `passkey_supported` is whether WebAuthn can run
    // here at all (HTTPS/localhost), `passkey_enabled` whether any account has
    // one enrolled for this host (that's what the anonymous login screen needs).
    const rp = getRpContext(req);
    return json({
      authenticated: authed && !!who,
      setup: isSetup(),
      csrf_token: csrf,
      is_super_admin: !!who && who.isAdmin,
      is_admin: !!who && who.isAdmin,
      username: who?.username ?? null,
      must_change_password: !!who && who.mustChangePassword,
      totp_enabled: who ? isTotpEnabled(who.userId) : false,
      passkey_supported: rp !== null,
      passkey_enabled: rp !== null && hasCredentialsForRp(rp.rpId),
      rp_id: rp?.rpId ?? null,
      // With a dedicated admin hostname, site links in the panel point here.
      sites_origin: sitesOrigin(),
    });
  }

  // All remaining admin API routes require auth
  const sessionToken = getSessionToken(req);
  if (!validateSession(sessionToken, ip)) {
    return unauthorized();
  }

  // CSRF validation for all state-changing requests
  if (req.method !== "GET" && !validateCsrf(req, sessionToken)) {
    return json({ error: "Invalid CSRF token" }, 403);
  }

  // --- Authorization: resolve the account and gate access ---
  // Administrators see everything. Site users may only touch their assigned
  // sites and are blocked from platform-wide surfaces.
  const principal: Principal | null = getSessionUser(sessionToken);
  if (!principal) return unauthorized(); // account deleted while session alive

  // An account still on a temporary password may do exactly one thing:
  // replace it. Everything else waits, whatever the role.
  if (principal.mustChangePassword && path !== "/_admin/api/change-password") {
    return json({ error: "Choose a new password to continue", must_change_password: true }, 403);
  }
  const isSuper = principal.isAdmin;
  const actor = principal.username;
  const allowedSlugs: Set<string> | null = isSuper ? null : new Set(getUserSiteSlugs(principal.userId));
  const canSite = (slug: string) => isSuper || allowedSlugs!.has(slug);
  const forbidden = () => json({ error: "Forbidden" }, 403);
  const audit = (action: string, detail: string | null) => auditLog(action, detail, ip, actor);

  if (!isSuper) {
    // 1) Platform-only surfaces — administrator required. Account self-service
    //    (change-password, totp/*, webauthn/*) is deliberately NOT here: every
    //    account manages its own credentials.
    const isPlatformPath =
      path.startsWith("/_admin/api/settings/") ||
      path.startsWith("/_admin/api/mcp/") ||
      path.startsWith("/_admin/api/oauth/") ||
      path === "/_admin/api/audit" ||
      path === "/_admin/api/cleanup" ||
      path.startsWith("/_admin/api/config/") ||
      path.startsWith("/_admin/api/system/") ||
      path === "/_admin/api/cms-lib" || path.startsWith("/_admin/api/cms-lib/") ||
      path === "/_admin/api/host-aliases" ||
      path === "/_admin/api/users" || path.startsWith("/_admin/api/users/") ||
      path === "/_admin/api/sites/repair" ||
      path === "/_admin/api/sites/blank" ||
      path === "/_admin/api/sites/repository" ||
      path === "/_admin/api/sites/collection" ||
      /^\/_admin\/api\/sites\/[a-z0-9-]+\/repo\/restore$/.test(path);
    if (isPlatformPath) return forbidden();

    // Creating/deleting whole sites is a provisioning action — administrators only.
    const siteRootDelete = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)$/);
    if (siteRootDelete && req.method === "DELETE") return forbidden();
    // Changing a slug moves a site's URL — a provisioning action too. Groups
    // are shared across accounts, so only administrators edit them; site users
    // may read them and remember their own selection.
    if (/^\/_admin\/api\/sites\/[a-z0-9-]+\/(slug|groups)$/.test(path) && req.method !== "GET") return forbidden();
    if (path.startsWith("/_admin/api/site-groups") &&
        !(path === "/_admin/api/site-groups" && req.method === "GET") &&
        path !== "/_admin/api/site-groups/selected") return forbidden();

    // 2) Per-site surfaces — must own the slug. The reserved words blank/repair
    // are handled by the platform list above; everything else is a real slug.
    const siteScoped = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)(?:\/|$)/);
    if (siteScoped) {
      const slug = siteScoped[1];
      if (slug !== "blank" && slug !== "repair" && slug !== "repository" && slug !== "collection" && !canSite(slug)) return forbidden();
    }
    const analyticsSite = path.match(/^\/_admin\/api\/analytics\/site\/([a-z0-9-]+)$/);
    if (analyticsSite && !canSite(analyticsSite[1])) return forbidden();
  }

  // Slugs to scope global analytics to, or null for the full (administrator) view.
  const scopeSlugs: string[] | null = isSuper ? null : Array.from(allowedSlugs!);

  // Step-up: re-verify the acting account's own password. Used before any
  // change that would give a hijacked session a durable foothold.
  const stepUp = async (password: string | undefined): Promise<Response | null> => {
    if (!password) return json({ error: "Your password is required to confirm this action" }, 400);
    if (isRateLimited(ip)) return json({ error: "Too many attempts. Try again later." }, 429);
    if (!(await verifyPasswordForUser(principal.userId, password, ip))) {
      audit("step_up_failed", path);
      return json({ error: "Incorrect password" }, 401);
    }
    return null;
  };

  // --- Account: change own password ---
  if (path === "/_admin/api/change-password" && req.method === "POST") {
    const body = await readJsonBody<{ current?: string; password?: string }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    if (!body.current || !body.password) return json({ error: "Both current and new password required" }, 400);
    const valid = await verifyPasswordForUser(principal.userId, body.current, ip);
    if (!valid) return json({ error: "Current password is incorrect" }, 401);
    try {
      await setUserPassword(principal.userId, body.password);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
    audit("password_changed", principal.mustChangePassword ? "replaced temporary password" : null);
    return json({ ok: true });
  }

  // --- Account: TOTP 2FA ---
  if (path === "/_admin/api/totp/status" && req.method === "GET") {
    const enabled = isTotpEnabled(principal.userId);
    return json({
      enabled,
      recovery_codes_remaining: enabled ? getRemainingRecoveryCodes(principal.userId) : 0,
    });
  }

  if (path === "/_admin/api/totp/setup" && req.method === "POST") {
    if (isTotpEnabled(principal.userId)) return json({ error: "2FA is already enabled" }, 400);
    const { secret, uri } = generateTotpSecret(principal.username);
    setPendingTotpSecret(principal.userId, secret);
    const qrDataUrl = await getTotpQrDataUrl(uri);
    return json({ secret, qr: qrDataUrl });
  }

  if (path === "/_admin/api/totp/confirm" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ code?: string }>(req);
    if (!body.code) return json({ error: "Verification code required" }, 400);

    const pendingSecret = getPendingTotpSecret(principal.userId);
    if (!pendingSecret) return json({ error: "No pending 2FA setup. Start setup first." }, 400);

    if (!verifyTotpCode(pendingSecret, body.code.trim())) {
      return json({ error: "Invalid code. Check your authenticator app and try again." }, 400);
    }

    const recoveryCodes = generateRecoveryCodes();
    enableTotp(principal.userId, pendingSecret, recoveryCodes);
    clearPendingTotpSecret(principal.userId);
    audit("totp_enabled", null);

    return json({ ok: true, recovery_codes: recoveryCodes });
  }

  if (path === "/_admin/api/totp/disable" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ password?: string }>(req);
    const denied = await stepUp(body.password);
    if (denied) return denied;
    disableTotp(principal.userId);
    audit("totp_disabled", null);
    return json({ ok: true });
  }

  if (path === "/_admin/api/totp/recovery-codes" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ password?: string }>(req);
    const denied = await stepUp(body.password);
    if (denied) return denied;
    if (!isTotpEnabled(principal.userId)) return json({ error: "2FA is not enabled" }, 400);

    const secret = getTotpSecret(principal.userId)!;
    const recoveryCodes = generateRecoveryCodes();
    enableTotp(principal.userId, secret, recoveryCodes);
    audit("totp_recovery_codes_regenerated", null);

    return json({ recovery_codes: recoveryCodes });
  }

  // --- Account: passkeys ---
  //
  // Enrolling or removing a passkey re-checks the password, matching the bar
  // set by TOTP disable / recovery-code regeneration: a hijacked session must
  // not be able to mint itself a durable second way in.
  if (path === "/_admin/api/webauthn/credentials" && req.method === "GET") {
    const rp = getRpContext(req);
    return json({
      supported: rp !== null,
      rp_id: rp?.rpId ?? null,
      credentials: listCredentials(principal.userId).map(c => ({
        id: c.id,
        label: c.label,
        rp_id: c.rp_id,
        created_at: c.created_at,
        last_used: c.last_used,
        current_host: rp !== null && c.rp_id === rp.rpId,
      })),
    });
  }

  if (path === "/_admin/api/webauthn/register/options" && req.method === "POST") {
    const rp = getRpContext(req);
    if (!rp) return json({ error: "Passkeys require HTTPS (or localhost)" }, 400);
    const body = await readJsonBodyOrEmpty<{ password?: string }>(req);
    const denied = await stepUp(body.password);
    if (denied) return denied;
    try {
      return json(await beginRegistration(rp, ip, principal.userId));
    } catch (e: any) {
      return json({ error: e?.message || "Could not start passkey registration" }, 400);
    }
  }

  if (path === "/_admin/api/webauthn/register/verify" && req.method === "POST") {
    const rp = getRpContext(req);
    if (!rp) return json({ error: "Passkeys require HTTPS (or localhost)" }, 400);
    const body = await readJsonBodyOrEmpty<{ response?: any; label?: string }>(req);
    if (!body.response) return json({ error: "Passkey response required" }, 400);
    try {
      const credential = await finishRegistration(rp, ip, body.response, body.label, principal.userId);
      audit("passkey_added", `${credential.label} (${credential.rp_id})`);
      return json({ ok: true, credential: { id: credential.id, label: credential.label, rp_id: credential.rp_id } });
    } catch (e: any) {
      return json({ error: e?.message || "Passkey registration failed" }, 400);
    }
  }

  const passkeyDelete = path.match(/^\/_admin\/api\/webauthn\/credentials\/(\d+)$/);
  if (passkeyDelete && req.method === "DELETE") {
    const body = await readJsonBodyOrEmpty<{ password?: string }>(req);
    const denied = await stepUp(body.password);
    if (denied) return denied;
    const removed = deleteCredential(parseInt(passkeyDelete[1]), principal.userId);
    if (!removed) return json({ error: "Passkey not found" }, 404);
    audit("passkey_removed", `id:${passkeyDelete[1]}`);
    return json({ ok: true });
  }

  // --- Sites CRUD ---
  if (path === "/_admin/api/sites" && req.method === "GET") {
    const sites = listSites()
      .filter(s => isSuper || allowedSlugs!.has(s.slug))
      .map(s => {
        const health = checkSiteHealth(s.slug);
        return {
          ...s,
          aliases: getAliases(s.slug),
          host_aliases: getHostAliases(s.slug),
          health: health.status,
          health_detail: health.status === "ok" ? null : health.detail,
          ...(s.site_type === "collection" ? { collection_count: countCollectionItems(s.slug) } : {}),
        };
      });
    return json({ sites });
  }

  // Deploying creates a new site or redeploys an existing one. Site users may
  // redeploy sites assigned to them; creating a site is a provisioning action
  // reserved for administrators. The slug comes from the client, so the
  // existence check is what keeps a site user from provisioning a new site by
  // naming an unused slug.
  const canDeploy = (slug: string) => isSuper || (!!getSite(slug) && canSite(slug));
  const deployZip = async (slug: string, name: string, zip: ArrayBuffer, label?: string, notes?: string): Promise<Response> => {
    const existed = !!getSite(slug);
    try {
      const result = await deploySite(slug, name, zip, label, notes);
      if (!existed) joinSelectedGroup(principal.userId, slug);
      audit(existed ? "site_updated" : "site_created", `${slug} -> ${result.version.version}${notes ? " (with notes)" : ""}`);
      return json(result);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  };

  if (path === "/_admin/api/sites" && req.method === "POST") {
    let formData: FormData;
    try { formData = await req.formData(); }
    catch { return json({ error: "Invalid multipart body" }, 400); }
    const slug = (formData.get("slug") as string)?.toLowerCase().trim();
    const name = (formData.get("name") as string)?.trim() || slug;
    const label = (formData.get("label") as string)?.trim() || undefined;
    const notes = (formData.get("notes") as string) || undefined;
    const file = formData.get("file") as File;

    if (!slug) return json({ error: "Slug is required" }, 400);
    if (!file || !file.name.endsWith(".zip")) return json({ error: "ZIP file is required" }, 400);

    if (!canDeploy(slug)) return forbidden();
    return deployZip(slug, name, await file.arrayBuffer(), label, notes);
  }

  // --- Chunked ZIP deploy, for archives larger than a fronting proxy accepts
  // in one request: begin → part (repeated) → finish. ---
  const deployMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/deploy\/(begin|part|finish|abort)$/);
  if (deployMatch && req.method === "POST") {
    const [, slug, op] = deployMatch;
    const url = new URL(req.url);
    if (!canDeploy(slug)) return forbidden();
    const scope = `deploy:${slug}`;
    const id = url.searchParams.get("id") || "";
    if (op !== "begin" && !id) return json({ error: "id is required" }, 400);

    if (op === "begin") {
      const body = await readJsonBody<{ size?: unknown }>(req);
      if (!body || typeof body.size !== "number") return json({ error: "size is required" }, 400);
      if (body.size > MAX_UPLOAD_SIZE) return json({ error: `Upload exceeds maximum size of ${MAX_UPLOAD_SIZE / (1024 * 1024)} MB` }, 413);
      try {
        // Refuse a bad slug or a non-web site now, not after the whole upload.
        assertDeployable(slug);
        mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
        return json({ ok: true, ...beginChunks(scope, UPLOAD_TMP_DIR, body.size, actor) });
      } catch (e: any) {
        return json({ error: e?.message || "Couldn't start the upload" }, 400);
      }
    }
    if (op === "part") {
      const offset = Number(url.searchParams.get("offset") ?? NaN);
      if (!Number.isSafeInteger(offset)) return json({ error: "offset is required" }, 400);
      try {
        return json({ ok: true, ...(await appendChunk(scope, id, actor, offset, req.body)) });
      } catch (e: any) {
        if (typeof e?.received === "number") return json({ error: e.message, received: e.received }, 409);
        const msg = e?.message || "Upload failed";
        return json({ error: msg }, /not found/.test(msg) ? 404 : /smaller|larger/.test(msg) ? 413 : 400);
      }
    }
    if (op === "finish") {
      const body = await readJsonBodyOrEmpty<{ name?: string; label?: string; notes?: string }>(req);
      let staged;
      try {
        staged = finishChunks(scope, id, actor);
      } catch (e: any) {
        if (typeof e?.received === "number") return json({ error: e.message, received: e.received }, 409);
        return json({ error: e?.message || "Upload failed" }, 404);
      }
      try {
        const zip = await Bun.file(staged.tmpPath).arrayBuffer();
        return await deployZip(slug, body.name?.trim() || slug, zip, body.label?.trim() || undefined, body.notes || undefined);
      } finally {
        try { unlinkSync(staged.tmpPath); } catch (_) {}
      }
    }
    abortChunks(scope, id, actor);
    return json({ ok: true });
  }

  // --- Create blank site (no ZIP — AI tools populate via MCP) ---
  if (path === "/_admin/api/sites/blank" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ slug?: string; name?: string }>(req);
    const slug = body.slug?.toLowerCase().trim();
    const name = body.name?.trim() || slug;
    if (!slug) return json({ error: "Slug is required" }, 400);
    try {
      const result = createBlankSite(slug, name!);
      joinSelectedGroup(principal.userId, slug);
      audit("site_created_blank", slug);
      return json(result);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Create a repository site (document library with built-in UI) ---
  if (path === "/_admin/api/sites/repository" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ slug?: string; name?: string; quota_bytes?: number; max_versions?: number; visibility?: "public" | "private"; description?: string }>(req);
    const slug = body.slug?.toLowerCase().trim();
    if (!slug) return json({ error: "Slug is required" }, 400);
    try {
      const site = createRepositorySite(slug, body.name || slug, {
        quota_bytes: body.quota_bytes, max_versions: body.max_versions, visibility: body.visibility, description: body.description,
      });
      joinSelectedGroup(principal.userId, slug);
      audit("site_created_repository", `${slug} (${site.repo_visibility}, ${Math.round(site.repo_quota_bytes / (1024 * 1024))} MB)`);
      return json({ site });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Create a collection (a page of cards linking to sites and repositories) ---
  if (path === "/_admin/api/sites/collection" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ slug?: string; name?: string; description?: string; layout?: "grid" | "carousel"; bg_color?: string | null }>(req);
    const slug = body.slug?.toLowerCase().trim();
    if (!slug) return json({ error: "Slug is required" }, 400);
    try {
      const site = createCollectionSite(slug, body.name || slug, { description: body.description, layout: body.layout, bg_color: body.bg_color });
      joinSelectedGroup(principal.userId, slug);
      audit("site_created_collection", `${slug} (${site.coll_layout})`);
      return json({ site });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Country list for the per-site picker (any signed-in account) ---
  if (path === "/_admin/api/countries" && req.method === "GET") {
    return json({ countries: listCountries() });
  }

  const siteMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)$/);
  if (siteMatch) {
    const slug = siteMatch[1];
    if (req.method === "GET") {
      const site = getSite(slug);
      if (!site) return json({ error: "Not found" }, 404);
      const versions = listVersions(slug);
      const aliases = getAliases(slug);
      const host_aliases = getHostAliases(slug);
      return json({ site, versions, aliases, host_aliases });
    }
    if (req.method === "DELETE") {
      const ok = deleteSite(slug);
      if (ok) audit("site_deleted", slug);
      return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
    }
  }

  // --- Toggle active/inactive ---
  const toggleMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/(enable|disable)$/);
  if (toggleMatch && req.method === "POST") {
    const [, slug, action] = toggleMatch;
    const ok = toggleSite(slug, action === "enable");
    if (ok) audit(action === "enable" ? "site_enabled" : "site_disabled", slug);
    return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
  }

  // --- Site groups (Sites-page filter buttons) ---
  if (path === "/_admin/api/site-groups" && req.method === "GET") {
    return json({ groups: listGroups(allowedSlugs), selected: getSelectedGroup(principal.userId) });
  }
  if (path === "/_admin/api/site-groups" && req.method === "POST") {
    const body = await readJsonBody<{ name?: string; slugs?: string[] }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    try {
      const group = createGroup(body.name, body.slugs ?? []);
      audit("site_group_created", group.name);
      return json({ group });
    } catch (e: any) { return json({ error: e.message }, 400); }
  }
  if (path === "/_admin/api/site-groups/selected" && req.method === "POST") {
    const body = await readJsonBody<{ group_id?: number | null }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const id = body.group_id == null ? null : Number(body.group_id);
    if (id !== null && !Number.isInteger(id)) return json({ error: "group_id must be an integer or null" }, 400);
    try { return json({ selected: setSelectedGroup(principal.userId, id) }); }
    catch (e: any) { return json({ error: e.message }, 400); }
  }
  if (path === "/_admin/api/site-groups/reorder" && req.method === "POST") {
    const body = await readJsonBody<{ ids?: number[] }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    try { return json({ groups: reorderGroups(body.ids) }); }
    catch (e: any) { return json({ error: e.message }, 400); }
  }
  const groupMatch = path.match(/^\/_admin\/api\/site-groups\/(\d+)$/);
  if (groupMatch) {
    const id = Number(groupMatch[1]);
    if (req.method === "POST") {
      const body = await readJsonBody<{ name?: string; slugs?: string[] }>(req);
      if (!body) return json({ error: "Invalid request body" }, 400);
      try {
        const group = updateGroup(id, { name: body.name, slugs: body.slugs });
        audit("site_group_updated", `${group.name} (${group.slugs.length} site${group.slugs.length === 1 ? "" : "s"})`);
        return json({ group });
      } catch (e: any) { return json({ error: e.message }, e.message === "Group not found" ? 404 : 400); }
    }
    if (req.method === "DELETE") {
      const ok = deleteGroup(id);
      if (ok) audit("site_group_deleted", String(id));
      return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
    }
  }
  const siteGroupsMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/groups$/);
  if (siteGroupsMatch) {
    const slug = siteGroupsMatch[1];
    if (!getSite(slug)) return json({ error: "Not found" }, 404);
    if (req.method === "GET") return json({ group_ids: getSiteGroupIds(slug) });
    if (req.method === "POST") {
      const body = await readJsonBody<{ group_ids?: number[] }>(req);
      if (!body) return json({ error: "Invalid request body" }, 400);
      try {
        const ids = setSiteGroups(slug, body.group_ids);
        audit("site_groups_updated", `${slug}: ${ids.length} group${ids.length === 1 ? "" : "s"}`);
        return json({ group_ids: ids });
      } catch (e: any) { return json({ error: e.message }, 400); }
    }
  }

  // --- Change a site's slug (URL path, folder, and every reference) ---
  const slugChangeMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/slug$/);
  if (slugChangeMatch && req.method === "POST") {
    const slug = slugChangeMatch[1];
    const body = await readJsonBody<{ new_slug?: string; keep_alias?: boolean }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    if (!getSite(slug)) return json({ error: "Not found" }, 404);
    try {
      const result = changeSiteSlug(slug, String(body.new_slug ?? ""), { keepAlias: !!body.keep_alias });
      audit("site_slug_changed", `${slug} -> ${result.slug}${result.alias_kept ? " (old slug kept as alias)" : ""}`);
      return json(result);
    } catch (e: any) { return json({ error: e.message }, 400); }
  }

  // --- Pin/unpin (sorts to top of site listings, shared across admins) ---
  const pinMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/(pin|unpin)$/);
  if (pinMatch && req.method === "POST") {
    const [, slug, action] = pinMatch;
    const ok = setSitePinned(slug, action === "pin");
    if (ok) audit(action === "pin" ? "site_pinned" : "site_unpinned", slug);
    return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
  }

  // --- Site settings (root_dir, SPA, MCP, CMS, display name) ---
  const settingsMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/settings$/);
  if (settingsMatch && req.method === "POST") {
    const slug = settingsMatch[1];
    const body = await readJsonBody<{
      name?: string; root_dir?: string | null; spa?: boolean; mcp_enabled?: boolean; mcp_read_only?: boolean; mcp_auto_commit?: boolean; cms_enabled?: boolean;
      allowed_countries?: string[] | null;
      block_ai_bots?: boolean;
      repo?: { quota_bytes?: number; max_versions?: number; visibility?: "public" | "private"; description?: string | null };
      collection?: { description?: string | null; layout?: "grid" | "carousel"; bg_color?: string | null };
    }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    try {
      // Rename the display name if a (changed) name was provided.
      if (typeof body.name === "string" && body.name.trim()) {
        if (body.name.trim() !== site.name) {
          renameSite(slug, body.name);
          audit("site_renamed", `${slug} -> ${body.name.trim()}`);
        }
      }
      // Per-site country override: omit to leave alone, null to inherit the
      // global list, [] to allow everyone, [codes] to restrict.
      if ("allowed_countries" in body) {
        const value = body.allowed_countries;
        if (value !== null && !Array.isArray(value)) return json({ error: "allowed_countries must be an array or null" }, 400);
        const before = site.allowed_countries;
        setSiteAllowedCountries(slug, value);
        const after = getSite(slug)!.allowed_countries;
        if (before !== after) audit("site_countries_updated", `${slug}: ${after === null ? "inherit global" : after === "" ? "allow all" : after}`);
      }
      if ("block_ai_bots" in body && !!body.block_ai_bots !== !!site.block_ai_bots) {
        setSiteBlockAiBots(slug, !!body.block_ai_bots);
        audit("site_ai_bots_updated", `${slug}: ${body.block_ai_bots ? "blocked" : "allowed"}`);
      }
      if (site.site_type === "collection") {
        if (body.collection && typeof body.collection === "object") {
          updateCollectionSettings(slug, body.collection);
          audit("collection_settings_updated", slug);
        }
        return json({ ok: true });
      }
      if (site.site_type === "repository") {
        if (body.repo && typeof body.repo === "object") {
          updateRepoSettings(slug, body.repo);
          audit("repository_settings_updated", slug);
        }
        return json({ ok: true });
      }
      const ok = updateSiteSettings(slug, body.root_dir ?? null, body.spa ?? false, body.mcp_enabled, body.mcp_read_only, body.mcp_auto_commit, body.cms_enabled);
      if (ok) audit("site_settings_updated", slug);
      return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- CMS status / init / upgrade-lib ---
  const cmsStatusMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/cms\/status$/);
  if (cmsStatusMatch && req.method === "GET") {
    const slug = cmsStatusMatch[1];
    if (!getSite(slug)) return json({ error: "Not found" }, 404);
    return json(getCmsStatus(slug));
  }
  const cmsInitMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/cms\/init$/);
  if (cmsInitMatch && req.method === "POST") {
    const slug = cmsInitMatch[1];
    try {
      const result = cmsInit(slug);
      audit("cms_initialized", `${slug} (${result.scaffolded_files.length} files)`);
      return json({ ok: true, ...result, status: getCmsStatus(slug) });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  // --- Global CMS library (editable JS + CSS shared by every CMS-enabled site) ---
  if (path === "/_admin/api/cms-lib" && req.method === "GET") {
    // Strip the content from the list endpoint — it can be large and the index
    // view doesn't need it. /cms-lib/:path returns content.
    const files = listCmsLibFiles().map(f => ({
      path: f.path, version: f.version, etag: f.etag,
      updated_at: f.updated_at, size: f.size,
    }));
    return json({ files });
  }
  const cmsLibFileMatch = path.match(/^\/_admin\/api\/cms-lib\/([a-z0-9._-]+)$/);
  if (cmsLibFileMatch && req.method === "GET") {
    const file = getCmsLibFile(cmsLibFileMatch[1]);
    if (!file) return json({ error: "Not found" }, 404);
    return json(file);
  }
  if (cmsLibFileMatch && req.method === "PUT") {
    const filePath = cmsLibFileMatch[1];
    const body = await readJsonBody<{ content?: string; version?: string }>(req);
    if (!body || typeof body.content !== "string") {
      return json({ error: "content is required" }, 400);
    }
    try {
      const file = updateCmsLibFile(filePath, body.content, body.version);
      audit("cms_lib_updated", `${filePath} -> v${file.version} (${file.size} bytes)`);
      return json(file);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (path === "/_admin/api/cms-lib/reset" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ path?: string }>(req);
    try {
      const updated = resetCmsLibFile(body.path);
      audit("cms_lib_reset", body.path || "all");
      return json({ files: updated });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Commit current working version (freeze + fork new mutable copy) ---
  const commitMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/commit$/);
  if (commitMatch && req.method === "POST") {
    const slug = commitMatch[1];
    const body = await readJsonBodyOrEmpty<{ label?: string; notes?: string }>(req);
    try {
      const result = commitVersion(slug, body.label || null, body.notes || null);
      if (!result) return json({ error: "Site not found or has no current version" }, 404);
      audit("version_committed", `${slug} -> ${result.version}${body.label ? ` (${body.label})` : ""}${body.notes ? " (with notes)" : ""}`);
      return json({ ok: true, version: result });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Site file listing (root_dir-relative; includes directories) ---
  const filesMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/files$/);
  if (filesMatch && req.method === "GET") {
    const slug = filesMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    const tree = listSiteTree(slug);
    return json({
      files: tree.files, dirs: tree.dirs,
      version: site.current_version, root_dir: site.root_dir,
      auto_snapshot: !!site.mcp_auto_commit,
    });
  }

  // --- File management: delete / rename / copy / mkdir ---
  //
  // All four operate on the current version's content directory with the same
  // containment rules as upload (see sites.ts). Every call is audit-logged with
  // the acting account, and honors the site's auto-snapshot setting.
  const fileOpMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/files\/(delete|rename|copy|mkdir)$/);
  if (fileOpMatch && req.method === "POST") {
    const [, slug, op] = fileOpMatch;
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    const body = await readJsonBody<{ paths?: unknown; from?: unknown; to?: unknown; replace?: unknown; path?: unknown }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    try {
      if (op === "delete") {
        const paths = Array.isArray(body.paths) ? body.paths.filter((p): p is string => typeof p === "string") : [];
        if (!paths.length) return json({ error: "paths is required" }, 400);
        const result = deleteSitePaths(slug, paths);
        const okPaths = result.results.filter(r => r.ok).map(r => r.path);
        audit("files_deleted", `${slug}: ${okPaths.length} item(s) — ${okPaths.slice(0, 20).join(", ")}${okPaths.length > 20 ? ", …" : ""}`);
        return json({ ok: result.results.every(r => r.ok), ...result });
      }
      if (op === "mkdir") {
        if (typeof body.path !== "string") return json({ error: "path is required" }, 400);
        const result = createSiteDirectory(slug, body.path);
        if (result.created) audit("directory_created", `${slug}:${result.path}`);
        return json({ ok: true, ...result });
      }
      if (typeof body.from !== "string" || typeof body.to !== "string") {
        return json({ error: "from and to are required" }, 400);
      }
      const replace = body.replace === true;
      if (op === "rename") {
        const result = renameSitePath(slug, body.from, body.to, { replace });
        audit("file_renamed", `${slug}: ${result.from} -> ${result.to}${result.replaced ? " (replaced)" : ""}`);
        return json({ ok: true, ...result });
      }
      const result = copySitePath(slug, body.from, body.to, { replace });
      audit("file_copied", `${slug}: ${result.from} -> ${result.to}${result.replaced ? " (replaced)" : ""}`);
      return json({ ok: true, ...result });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Download the current version as a ZIP (only the active version) ---
  const downloadMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/download$/);
  if (downloadMatch && req.method === "GET") {
    const slug = downloadMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    if (!site.current_version) return json({ error: "Site has no current version" }, 400);
    try {
      const result = await zipCurrentVersion(slug);
      if (!result) return json({ error: "Nothing to download" }, 404);
      audit("site_downloaded", `${slug} (${site.current_version})`);
      return new Response(result.buffer, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${result.filename}"`,
          "Content-Length": String(result.buffer.length),
        },
      });
    } catch (e: any) {
      return json({ error: e.message }, 500);
    }
  }

  // --- Site reload (clear caches, recalculate from disk) ---
  const reloadMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/reload$/);
  if (reloadMatch && req.method === "POST") {
    const slug = reloadMatch[1];
    const ok = reloadSite(slug);
    if (ok) audit("site_reloaded", slug);
    return ok ? json({ ok: true }) : json({ error: "Not found or no active version" }, 404);
  }

  // --- Upload a single file into a site (admin) ---
  // multipart fields: file (required), path (optional dest path), replace ("true"/"false")
  // If `path` is empty or ends with "/", the uploaded file's own name is appended.
  const uploadFileMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/upload-file$/);
  if (uploadFileMatch && req.method === "POST") {
    const slug = uploadFileMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);

    // Cap single-file uploads to prevent an admin (or hijacked session) from
    // filling the host disk via one POST. Full-site ZIP deploys use a separate
    // endpoint and code path.
    const MAX_UPLOAD_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
    const declared = parseInt(req.headers.get("content-length") || "0", 10);
    if (declared && declared > MAX_UPLOAD_FILE_SIZE) {
      return json({ error: `Upload exceeds ${MAX_UPLOAD_FILE_SIZE / (1024 * 1024)} MB limit` }, 413);
    }

    let formData: FormData;
    try { formData = await req.formData(); }
    catch { return json({ error: "Invalid multipart body" }, 400); }

    const file = formData.get("file");
    if (!file || !(file instanceof File)) return json({ error: "File is required" }, 400);
    if (file.size > MAX_UPLOAD_FILE_SIZE) {
      return json({ error: `File exceeds ${MAX_UPLOAD_FILE_SIZE / (1024 * 1024)} MB limit` }, 413);
    }

    const rawPath = ((formData.get("path") as string) || "").trim();
    const replace = (formData.get("replace") as string) === "true";

    // If no path or trailing slash, append the original filename
    let destPath = rawPath;
    if (!destPath || destPath.endsWith("/")) {
      destPath = destPath + (file.name || "upload.bin");
    }

    try {
      const result = uploadFileToSite(slug, destPath, await file.arrayBuffer(), { replace });
      audit("file_uploaded", `${slug}:${result.path}${result.replaced ? " (replaced)" : ""}`);
      return json({ ok: true, ...result });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Repository sites: stats, backup archive, restore, banner ---
  const repoMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/repo\/(stats|backup|restore|banner)$/);
  if (repoMatch) {
    const [, slug, op] = repoMatch;
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    if (site.site_type !== "repository") return json({ error: "Not a repository site" }, 400);
    try {
      if (op === "stats" && req.method === "GET") {
        return json(repoStats(slug));
      }
      if (op === "backup" && req.method === "GET") {
        const result = await exportRepoBackup(slug);
        audit("repository_backup_downloaded", `${slug} (${result.manifest.file_count} files, ${result.manifest.version_count} versions)`);
        return new Response(result.file, {
          status: 200,
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${result.filename}"`,
            "Content-Length": String(result.size),
          },
        });
      }
      if (op === "restore" && req.method === "POST") {
        const declared = parseInt(req.headers.get("content-length") || "0", 10) || 0;
        if (declared > 1024 * 1024 * 1024 + 1024 * 1024) return json({ error: "Restore archives are limited to 1 GB" }, 413);
        // Replaces every document and every version in the repository, so it
        // asks for the acting administrator's password like a platform restore.
        let formData: FormData;
        try { formData = await req.formData(); }
        catch { return json({ error: "Invalid multipart body" }, 400); }
        const file = formData.get("file");
        if (!file || !(file instanceof File)) return json({ error: "Backup file is required" }, 400);
        const denied = await stepUp((formData.get("confirm_password") as string) || undefined);
        if (denied) { audit("repository_restore_denied", slug); return denied; }
        const manifest = await importRepoBackup(slug, Buffer.from(await file.arrayBuffer()), actor);
        audit("repository_restored", `${slug} from ${manifest.slug} backup of ${manifest.created_at} (${manifest.file_count} files)`);
        return json({ ok: true, manifest, stats: repoStats(slug) });
      }
      if (op === "banner" && req.method === "POST") {
        const declared = parseInt(req.headers.get("content-length") || "0", 10) || 0;
        if (declared > 8 * 1024 * 1024) return json({ error: "Banner image must be 8 MB or smaller" }, 413);
        const result = setRepoBanner(slug, new Uint8Array(await req.arrayBuffer()));
        audit("repo_banner_set", `${slug} (${result.mime})`);
        return json({ ok: true, ...result });
      }
      if (op === "banner" && req.method === "DELETE") {
        clearRepoBanner(slug);
        audit("repo_banner_cleared", slug);
        return json({ ok: true });
      }
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Collections: cards, banner, background, card images ---
  const collMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/collection\/(items|banner|background|items\/([a-z0-9-]+)\/image)$/);
  if (collMatch) {
    const [, slug, op, itemSlug] = collMatch;
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    if (site.site_type !== "collection") return json({ error: "Not a collection" }, 400);
    try {
      if (op === "items" && req.method === "GET") {
        return json({ items: listCollectionItemViews(slug) });
      }
      if (op === "items" && req.method === "PUT") {
        const body = await readJsonBody<{ items?: unknown }>(req);
        if (!body) return json({ error: "Invalid request body" }, 400);
        const plan = planCollectionItems(slug, body.items);
        // A site user may keep whatever an administrator put here, but may
        // only add sites they manage themselves.
        const denied = plan.added.filter(s => !canSite(s));
        if (denied.length) return json({ error: `You don't have access to: ${denied.join(", ")}` }, 403);
        setCollectionItems(slug, plan.items);
        audit("collection_items_updated", `${slug} (${plan.items.length} card${plan.items.length === 1 ? "" : "s"})`);
        return json({ ok: true, items: listCollectionItemViews(slug) });
      }
      const isImageUpload = req.method === "POST" && op !== "items";
      if (isImageUpload) {
        const declared = parseInt(req.headers.get("content-length") || "0", 10) || 0;
        if (declared > 8 * 1024 * 1024) return json({ error: "Images must be 8 MB or smaller" }, 413);
      }
      if (op === "banner" || op === "background") {
        if (req.method === "POST") {
          const result = setCollectionImage(slug, op, new Uint8Array(await req.arrayBuffer()));
          audit(`collection_${op}_set`, `${slug} (${result.mime})`);
          return json({ ok: true, ...result });
        }
        if (req.method === "DELETE") {
          clearCollectionImage(slug, op);
          audit(`collection_${op}_cleared`, slug);
          return json({ ok: true });
        }
      }
      if (itemSlug) {
        if (req.method === "POST") {
          const result = setCardImage(slug, itemSlug, new Uint8Array(await req.arrayBuffer()));
          audit("collection_card_image_set", `${slug}:${itemSlug}`);
          return json({ ok: true, ...result });
        }
        if (req.method === "DELETE") {
          clearCardImage(slug, itemSlug);
          audit("collection_card_image_cleared", `${slug}:${itemSlug}`);
          return json({ ok: true });
        }
      }
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Site aliases ---
  const aliasMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/aliases$/);
  if (aliasMatch && req.method === "GET") {
    const slug = aliasMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    return json({ aliases: getAliases(slug) });
  }
  if (aliasMatch && req.method === "POST") {
    const slug = aliasMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    const body = await readJsonBodyOrEmpty<{ alias?: string }>(req);
    const alias = body.alias?.toLowerCase().trim();
    if (!alias) return json({ error: "Alias is required" }, 400);
    try {
      addAlias(alias, slug);
      audit("alias_added", `${alias} -> ${slug}`);
      return json({ ok: true, aliases: getAliases(slug) });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  const aliasDeleteMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/aliases\/([a-z0-9-]+)$/);
  if (aliasDeleteMatch && req.method === "DELETE") {
    const [, slug, alias] = aliasDeleteMatch;
    const ok = removeAlias(alias, slug);
    if (ok) audit("alias_removed", `${alias} -> ${slug}`);
    return ok ? json({ ok: true, aliases: getAliases(slug) }) : json({ error: "Alias not found" }, 404);
  }

  // --- Host aliases (custom domain -> site slug) ---
  if (path === "/_admin/api/host-aliases" && req.method === "GET") {
    return json({ host_aliases: listAllHostAliases() });
  }

  const hostAliasMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/host-aliases$/);
  if (hostAliasMatch && req.method === "GET") {
    const slug = hostAliasMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    return json({ host_aliases: getHostAliases(slug) });
  }
  if (hostAliasMatch && req.method === "POST") {
    const slug = hostAliasMatch[1];
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    const body = await readJsonBodyOrEmpty<{ host?: string }>(req);
    const host = body.host?.trim();
    if (!host) return json({ error: "Host is required" }, 400);
    try {
      const normalized = addHostAlias(host, slug);
      audit("host_alias_added", `${normalized} -> ${slug}`);
      return json({ ok: true, host_aliases: getHostAliases(slug) });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // Host segments contain dots, so the param regex is more permissive than slug-only routes.
  const hostAliasDeleteMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/host-aliases\/([a-z0-9.\-]+)$/);
  if (hostAliasDeleteMatch && req.method === "DELETE") {
    const [, slug, host] = hostAliasDeleteMatch;
    const ok = removeHostAlias(decodeURIComponent(host), slug);
    if (ok) audit("host_alias_removed", `${host} -> ${slug}`);
    return ok ? json({ ok: true, host_aliases: getHostAliases(slug) }) : json({ error: "Host alias not found" }, 404);
  }

  // --- Version management ---
  const versionSwitchMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/versions\/(\d+(?:-\d+)?)\/activate$/);
  if (versionSwitchMatch && req.method === "POST") {
    const [, slug, version] = versionSwitchMatch;
    const ok = switchVersion(slug, version);
    if (ok) audit("version_activated", `${slug} -> ${version}`);
    return ok ? json({ ok: true }) : json({ error: "Version not found" }, 404);
  }

  // Edit a version's label and/or release notes. Fields left out are untouched;
  // an empty string clears the field.
  const versionMetaMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/versions\/(\d+(?:-\d+)?)\/meta$/);
  if (versionMetaMatch && req.method === "POST") {
    const [, slug, version] = versionMetaMatch;
    const body = await readJsonBody<{ label?: string | null; notes?: string | null }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const meta: { label?: string | null; notes?: string | null } = {};
    if ("label" in body) meta.label = body.label == null ? null : String(body.label);
    if ("notes" in body) meta.notes = body.notes == null ? null : String(body.notes);
    if (!("label" in meta) && !("notes" in meta)) return json({ error: "Nothing to update" }, 400);
    try {
      const updated = setVersionMeta(slug, version, meta);
      if (!updated) return json({ error: "Version not found" }, 404);
      audit("version_notes_updated", `${slug} ${version}`);
      return json({ ok: true, version: updated });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  const versionDeleteMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/versions\/(\d+(?:-\d+)?)$/);
  if (versionDeleteMatch && req.method === "DELETE") {
    const [, slug, version] = versionDeleteMatch;
    try {
      const ok = deleteVersion(slug, version);
      if (ok) audit("version_deleted", `${slug} ${version}`);
      return ok ? json({ ok: true }) : json({ error: "Version not found" }, 404);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Analytics ---
  // Site users see only their sites' data (scopeSlugs); administrators (null) see all.
  if (path === "/_admin/api/analytics/overview") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getOverviewStats(hours, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/top-sites") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getTopSites(hours, 10, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/insights" && req.method === "GET") {
    const url = new URL(req.url);
    const site = url.searchParams.get("site") || null;
    if (site && !isSuper && !canSite(site)) return forbidden();
    const pagePath = url.searchParams.get("path");
    return json(getInsights({
      hours: clampInt(url.searchParams.get("hours"), 24, 1, 8760),
      slugs: scopeSlugs,
      site,
      path: pagePath ? pagePath.slice(0, 2048) : null,
      humans: url.searchParams.get("humans") !== "0",
      pages: url.searchParams.get("pages") !== "0",
    }));
  }

  if (path === "/_admin/api/analytics/top-paths") {
    const url = new URL(req.url);
    const hours = clampInt(url.searchParams.get("hours"), 24, 1, 8760);
    const site = url.searchParams.get("site") || null;
    // A scoped user may only query a site they own; without a site they get nothing
    // (top-paths can't aggregate across multiple sites).
    if (!isSuper) {
      if (site && !canSite(site)) return forbidden();
      if (!site) return json([]);
    }
    return json(getTopPaths(site, hours));
  }

  if (path === "/_admin/api/analytics/traffic") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getTrafficOverTime(hours, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/bandwidth") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getBandwidthOverTime(hours, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/countries") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getTopCountries(hours, 15, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/browsers") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getTopBrowsers(hours, 10, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/status-codes") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getStatusCodeBreakdown(hours, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/blocked") {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getBlockedRequests(hours, 10, scopeSlugs));
  }

  if (path === "/_admin/api/analytics/recent") {
    const url = new URL(req.url);
    const limit = clampInt(url.searchParams.get("limit"), 100, 1, 500);
    const filters = {
      status: url.searchParams.get("status") || undefined,
      country: url.searchParams.get("country") || undefined,
      site: url.searchParams.get("site") || undefined,
      search: url.searchParams.get("search") || undefined,
    };
    return json(getRecentRequests(limit, filters, scopeSlugs));
  }

  const siteStatsMatch = path.match(/^\/_admin\/api\/analytics\/site\/([a-z0-9-]+)$/);
  if (siteStatsMatch) {
    const hours = clampInt(new URL(req.url).searchParams.get("hours"), 24, 1, 8760);
    return json(getSiteStats(siteStatsMatch[1], hours));
  }

  // --- Country restriction settings ---
  // The full code→name list drives the admin picker; the same list validates
  // what gets saved, so a typo can't silently block the whole world.
  if (path === "/_admin/api/settings/countries/list" && req.method === "GET") {
    return json({ countries: listCountries() });
  }
  if (path === "/_admin/api/settings/countries" && req.method === "GET") {
    return json({ countries: getAllowedCountries() });
  }
  if (path === "/_admin/api/settings/countries" && req.method === "POST") {
    const body = await readJsonBody<{ countries?: string[] }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    try {
      setAllowedCountries(body.countries || []);
      const saved = getAllowedCountries();
      audit("countries_updated", saved.length ? saved.join(",") : "all allowed");
      return json({ ok: true, countries: saved });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Auto-block settings ---
  if (path === "/_admin/api/settings/autoblock" && req.method === "GET") {
    return json(getAutoBlockConfig());
  }
  if (path === "/_admin/api/settings/autoblock" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object") return json({ error: "Invalid request body" }, 400);
    const updated = setAutoBlockConfig(body);
    audit("autoblock_updated", JSON.stringify(updated));
    return json({ ok: true, config: updated });
  }

  // --- Default landing page ---
  // Root of the canonical host: admin sign-in (unset), a hosted site, or a URL.
  if (path === "/_admin/api/settings/default-site" && req.method === "GET") {
    return json(getDefaultSite());
  }
  if (path === "/_admin/api/settings/default-site" && req.method === "POST") {
    const body = await readJsonBody<{ target?: string; footer?: boolean }>(req);
    if (!body || typeof body !== "object") return json({ error: "Invalid request body" }, 400);
    try {
      const updated = setDefaultSite({ target: body.target, footer: body.footer });
      audit("default_site_updated", JSON.stringify(updated));
      return json({ ok: true, config: updated });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- System health (administrators only; see isPlatformPath) ---
  if (path === "/_admin/api/system/health" && req.method === "GET") {
    return json(getHealth());
  }
  if (path === "/_admin/api/system/summary" && req.method === "GET") {
    return json(getHealthSummary());
  }
  if (path === "/_admin/api/system/table-sizes" && req.method === "GET") {
    return json({ tables: tableSizes() });
  }
  const sysAction = path.match(/^\/_admin\/api\/system\/db\/(checkpoint|check|prune|vacuum)$/);
  if (sysAction && req.method === "POST") {
    try {
      switch (sysAction[1]) {
        case "checkpoint": {
          const r = checkpointWal();
          audit("db_checkpoint", `WAL ${r.wal_before_bytes} -> ${r.wal_after_bytes} bytes`);
          return json({ ok: true, ...r });
        }
        case "check": {
          const r = quickCheck();
          audit("db_integrity_check", r.ok ? "ok" : r.messages.slice(0, 3).join("; "));
          return json({ ok: true, ...r });
        }
        case "prune": {
          const body = await readJsonBodyOrEmpty<{ days?: number }>(req);
          const r = pruneRequests(Number(body.days) || 90);
          audit("analytics_pruned", `${r.deleted} requests older than ${r.days} days`);
          return json({ ok: true, ...r });
        }
        case "vacuum": {
          const r = vacuum();
          audit("db_vacuum", `${r.before_bytes} -> ${r.after_bytes} bytes in ${r.ms}ms`);
          return json({ ok: true, ...r });
        }
      }
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Origin isolation: dedicated admin hostname (see origin.ts) ---
  if (path === "/_admin/api/settings/origin" && req.method === "GET") {
    const cfg = getOriginConfig();
    return json({ ...cfg, current_host: req.headers.get("host") || "", instance_id: instanceId() });
  }
  if (path === "/_admin/api/settings/origin" && req.method === "POST") {
    const body = await readJsonBody<{ admin_host?: string | null; sites_host?: string | null; confirm_password?: string; force?: boolean }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const denied = await stepUp(body.confirm_password);
    if (denied) return denied;
    try {
      // Switching to a hostname that doesn't reach this server would lock
      // everyone out of the panel (short of the CLI or an SSH tunnel), so
      // check first unless the admin has seen the warning and insists.
      const target = normalizeHostSetting(body.admin_host, "Admin hostname");
      if (target && target !== getOriginConfig().admin_host && !body.force) {
        const check = await verifyReachesThisServer(target);
        if (!check.ok) return json({ error: `Not switched: ${check.reason}.`, unverified: true }, 409);
      }
      const before = getOriginConfig();
      const cfg = setOriginConfig(body, { hostAliases: listAllHostAliases().map(a => a.host) });
      // Moving the panel to a (new) admin hostname: end every session. Old
      // cookies are scoped to hostnames that no longer serve the admin API,
      // and everyone signs in again on the new one anyway.
      if (cfg.admin_host && cfg.admin_host !== before.admin_host) destroyAllSessions();
      audit("origin_isolation_updated", cfg.admin_host
        ? `admin on ${cfg.admin_host}, sites on ${cfg.sites_host}`
        : `off (was ${before.admin_host || "off"})`);
      return json({ ok: true, ...cfg, admin_origin: adminOrigin(), sites_origin: sitesOrigin() });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Bot shield (trap paths, 404 limit, rate limit, allow-list) ---
  if (path === "/_admin/api/settings/shield" && req.method === "GET") {
    return json(getShieldConfig());
  }
  if (path === "/_admin/api/settings/shield" && req.method === "POST") {
    const body = await readJsonBody(req);
    if (!body || typeof body !== "object") return json({ error: "Invalid request body" }, 400);
    try {
      const updated = setShieldConfig(body);
      audit("shield_updated", JSON.stringify(updated));
      return json({ ok: true, config: updated });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Blocked IPs management ---
  if (path === "/_admin/api/settings/blocked-ips" && req.method === "GET") {
    return json({ ips: getBlockedIps() });
  }
  if (path === "/_admin/api/settings/blocked-ips" && req.method === "POST") {
    const body = await readJsonBody<{ ip?: string; hours?: number; reason?: string }>(req);
    if (!body) return json({ error: "Invalid request body" }, 400);
    const target = String(body.ip || "").trim().toLowerCase();
    if (!isValidIp(target)) return json({ error: "Enter a valid IP address" }, 400);
    if (target === ip) return json({ error: "That's the address you're connected from" }, 400);
    const hours = Math.min(8760, Math.max(0, Math.round(Number(body.hours ?? 24)) || 0));
    const reason = String(body.reason || "").trim().slice(0, 200) || `Blocked by ${actor || "admin"}`;
    blockIp(target, reason, hours);
    audit("ip_blocked", `${target} (${hours ? hours + "h" : "permanent"})`);
    return json({ ok: true });
  }
  const unblockMatch = path.match(/^\/_admin\/api\/settings\/blocked-ips\/(\d+)$/);
  if (unblockMatch && req.method === "DELETE") {
    const unblocked = unblockIp(parseInt(unblockMatch[1]));
    if (unblocked) resetShieldCounters(unblocked);
    audit("ip_unblocked", unblocked || `id:${unblockMatch[1]}`);
    return json({ ok: true });
  }

  // --- MCP token management ---
  if (path === "/_admin/api/mcp/tokens" && req.method === "GET") {
    return json({ tokens: listMcpTokens() });
  }
  if (path === "/_admin/api/mcp/tokens" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ label?: string; site_slug?: string; expires_in_days?: number; confirm_password?: string }>(req);
    const label = body.label?.trim();
    if (!label) return json({ error: "Label is required" }, 400);
    // A token is lasting file access that outlives the session: password first.
    const denied = await stepUp(body.confirm_password);
    if (denied) return denied;
    const token = createMcpToken(label, body.site_slug || null, body.expires_in_days || null);
    audit("mcp_token_created", `${label}${body.site_slug ? ` (${body.site_slug})` : ""}`);
    return json({ token });
  }
  const mcpTokenDeleteMatch = path.match(/^\/_admin\/api\/mcp\/tokens\/(\d+)$/);
  if (mcpTokenDeleteMatch && req.method === "DELETE") {
    const id = parseInt(mcpTokenDeleteMatch[1]);
    const ok = deleteMcpToken(id);
    if (ok) audit("mcp_token_revoked", `id:${id}`);
    return ok ? json({ ok: true }) : json({ error: "Token not found" }, 404);
  }

  // --- Repository API keys (/api/v1) ---
  // Each key belongs to one repository. These routes sit under
  // /sites/<slug>/, so the per-site gate above already limits site users to
  // repositories they manage.
  const apiKeysMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/api-keys(?:\/(\d+)(\/revoke)?)?$/);
  if (apiKeysMatch) {
    const [, slug, idStr, revoke] = apiKeysMatch;
    try {
      if (!idStr && req.method === "GET") return json({ keys: listApiKeys(slug) });
      if (!idStr && req.method === "POST") {
        const body = await readJsonBodyOrEmpty<{ label?: string; can_share?: boolean; expires_at?: string | null; expires_in_days?: number | null; confirm_password?: string }>(req);
        // A key is lasting access that outlives the session: password first.
        const denied = await stepUp(body.confirm_password);
        if (denied) return denied;
        const { key, info } = createApiKey(slug, body, actor);
        audit("api_key_created", `${slug}: ${info.label} (${info.key_id})${info.scopes.includes("share") ? "" : " read-only"}`);
        return json({ key, api_key: info });
      }
      if (idStr && revoke && req.method === "POST") {
        const info = revokeApiKey(slug, parseInt(idStr));
        if (!info) return json({ error: "Key not found" }, 404);
        audit("api_key_revoked", `${slug}: ${info.label} (${info.key_id})`);
        return json({ ok: true, api_key: info });
      }
      if (idStr && !revoke && req.method === "DELETE") {
        const ok = deleteApiKey(slug, parseInt(idStr));
        if (ok) audit("api_key_deleted", `${slug}: id ${idStr}`);
        return ok ? json({ ok: true }) : json({ error: "Key not found" }, 404);
      }
    } catch (e: any) {
      return json({ error: e.message }, /not found/i.test(e.message) ? 404 : 400);
    }
  }

  // --- MCP audit log ---
  if (path === "/_admin/api/mcp/audit" && req.method === "GET") {
    const limit = clampInt(new URL(req.url).searchParams.get("limit"), 50, 1, 500);
    return json({ entries: getMcpAuditLog(limit) });
  }

  // --- OAuth grants (active access tokens issued via OAuth) ---
  if (path === "/_admin/api/oauth/grants" && req.method === "GET") {
    return json({ grants: listOauthGrants() });
  }
  const oauthGrantDeleteMatch = path.match(/^\/_admin\/api\/oauth\/grants\/(\d+)$/);
  if (oauthGrantDeleteMatch && req.method === "DELETE") {
    const id = parseInt(oauthGrantDeleteMatch[1]);
    const ok = revokeOauthGrant(id);
    if (ok) audit("oauth_grant_revoked", `grant ${id}`);
    return ok ? json({ ok: true }) : json({ error: "Grant not found" }, 404);
  }

  // --- Per-site delegate credentials (used at the OAuth consent screen) ---
  // --- Protected paths (access codes) — web sites only ---
  const protectMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9-]+)\/protection(?:\/rules(?:\/(\d+)(?:\/codes(?:\/(\d+))?)?)?)?$/);
  if (protectMatch) {
    const [, slug, ruleIdStr, codeIdStr] = protectMatch;
    const site = getSite(slug);
    if (!site) return json({ error: "Not found" }, 404);
    if (site.site_type === "repository") return json({ error: "Repositories use their own sign-in; access codes apply to web sites" }, 400);
    const ruleId = ruleIdStr ? parseInt(ruleIdStr, 10) : null;
    const codeId = codeIdStr ? parseInt(codeIdStr, 10) : null;
    const isCodes = path.includes("/codes");
    try {
      if (!ruleIdStr && !path.endsWith("/rules") && req.method === "GET") {
        return json({ rules: listRules(slug), suggested_code: generateCode() });
      }
      if (path.endsWith("/rules") && req.method === "POST") {
        const body = await readJsonBody<any>(req);
        if (!body) return json({ error: "Invalid request body" }, 400);
        const rule = createRule(slug, body);
        audit("protection_rule_added", `${slug}${rule.path_prefix === "/" ? " (whole site)" : ": " + rule.path_prefix}`);
        return json({ ok: true, rule });
      }
      if (ruleId && !isCodes && req.method === "POST") {
        const body = await readJsonBody<any>(req);
        if (!body) return json({ error: "Invalid request body" }, 400);
        const rule = updateRule(slug, ruleId, body);
        audit("protection_rule_updated", `${slug}: ${rule.path_prefix}${rule.enabled ? "" : " (disabled)"}`);
        return json({ ok: true, rule });
      }
      if (ruleId && !isCodes && req.method === "DELETE") {
        const ok = deleteRule(slug, ruleId);
        if (ok) audit("protection_rule_removed", `${slug} rule ${ruleId}`);
        return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
      }
      if (ruleId && isCodes && !codeId && req.method === "POST") {
        const body = await readJsonBody<any>(req);
        if (!body) return json({ error: "Invalid request body" }, 400);
        const code = addCode(slug, ruleId, body);
        audit("protection_code_added", `${slug} rule ${ruleId}: ${code.name}`);
        return json({ ok: true, code });
      }
      if (ruleId && codeId && req.method === "POST") {
        const body = await readJsonBody<any>(req);
        if (!body) return json({ error: "Invalid request body" }, 400);
        const code = updateCode(slug, ruleId, codeId, body);
        audit("protection_code_updated", `${slug} rule ${ruleId}: ${code.name}`);
        return json({ ok: true, code });
      }
      if (ruleId && codeId && req.method === "DELETE") {
        const ok = deleteCode(slug, ruleId, codeId);
        if (ok) audit("protection_code_removed", `${slug} rule ${ruleId} code ${codeId}`);
        return ok ? json({ ok: true }) : json({ error: "Not found" }, 404);
      }
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
    return json({ error: "Method not allowed" }, 405);
  }

  const siteDelegateMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9][a-z0-9-]*)\/delegates$/);
  if (siteDelegateMatch && req.method === "GET") {
    return json({ delegates: listSiteDelegates(siteDelegateMatch[1]) });
  }
  if (siteDelegateMatch && req.method === "POST") {
    const slug = siteDelegateMatch[1];
    const body = await readJsonBodyOrEmpty<{ label?: string; password?: string; expires_in_days?: number | null; confirm_password?: string }>(req);
    // A delegate is a standing credential for this site's MCP: password first.
    const denied = await stepUp(body.confirm_password);
    if (denied) return denied;
    try {
      const result = await createSiteDelegate({
        siteSlug: slug,
        label: body.label || "",
        password: body.password || "",
        expiresInDays: body.expires_in_days ?? null,
      });
      audit("site_delegate_created", `${slug}/${body.label}`);
      return json({ ok: true, id: result.id });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  const siteDelegateDeleteMatch = path.match(/^\/_admin\/api\/sites\/([a-z0-9][a-z0-9-]*)\/delegates\/(\d+)$/);
  if (siteDelegateDeleteMatch && req.method === "DELETE") {
    const slug = siteDelegateDeleteMatch[1];
    const id = parseInt(siteDelegateDeleteMatch[2]);
    const ok = deleteSiteDelegate(slug, id);
    if (ok) audit("site_delegate_deleted", `${slug}/${id}`);
    return ok ? json({ ok: true }) : json({ error: "Delegate not found" }, 404);
  }

  // --- OAuth registered clients ---
  if (path === "/_admin/api/oauth/clients" && req.method === "GET") {
    return json({ clients: listOauthClients() });
  }
  const oauthClientDeleteMatch = path.match(/^\/_admin\/api\/oauth\/clients\/([a-f0-9]+)$/);
  if (oauthClientDeleteMatch && req.method === "DELETE") {
    const ok = deleteOauthClient(oauthClientDeleteMatch[1]);
    if (ok) audit("oauth_client_deleted", oauthClientDeleteMatch[1]);
    return ok ? json({ ok: true }) : json({ error: "Client not found" }, 404);
  }

  // --- Audit log ---
  if (path === "/_admin/api/audit" && req.method === "GET") {
    const limit = clampInt(new URL(req.url).searchParams.get("limit"), 50, 1, 500);
    return json({ entries: getAuditLog(limit) });
  }

  // --- User management (administrators only; gated above) ---
  //
  // Anything that touches an administrator account — creating one, granting or
  // revoking admin rights, resetting an admin's password, or disabling an
  // admin's 2FA/passkeys — requires the acting admin's own password
  // (`confirm_password`). Otherwise a briefly hijacked admin session could
  // mint or take over a peer account and keep access after the session dies.
  // Changes to plain site users don't carry that risk and need no step-up.
  if (path === "/_admin/api/users" && req.method === "GET") {
    return json({ users: listAdminUsers() });
  }
  // A fresh temporary password for the "Generate" buttons. Never stored: the
  // client sends it back with the create/reset request like any other password.
  if (path === "/_admin/api/users/generate-password" && req.method === "POST") {
    return json({ password: generatePassword(16) });
  }
  if (path === "/_admin/api/users" && req.method === "POST") {
    const body = await readJsonBodyOrEmpty<{ username?: string; password?: string; sites?: string[]; is_admin?: boolean; must_change_password?: boolean; confirm_password?: string }>(req);
    const makeAdmin = body.is_admin === true;
    // Every new account is a way back in, so creating one — administrator or
    // site user — needs the acting admin's password. A hijacked session (e.g.
    // a hosted site's script riding an admin's cookie) can't mint one.
    {
      const denied = await stepUp(body.confirm_password);
      if (denied) return denied;
    }
    const mustChange = body.must_change_password === true;
    try {
      const id = await createAdminUser(body.username || "", body.password || "", { isAdmin: makeAdmin, sites: body.sites || [], mustChangePassword: mustChange });
      audit("admin_user_created", `${(body.username || "").toLowerCase()} (${makeAdmin ? "administrator" : `${(body.sites || []).length} sites`}${mustChange ? ", must change password" : ""})`);
      return json({ ok: true, id, users: listAdminUsers() });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  const userMatch = path.match(/^\/_admin\/api\/users\/(\d+)$/);
  if (userMatch && req.method === "PUT") {
    const id = parseInt(userMatch[1]);
    const target = getUser(id);
    if (!target) return json({ error: "User not found" }, 404);
    const body = await readJsonBodyOrEmpty<{
      password?: string; sites?: string[]; is_admin?: boolean; must_change_password?: boolean;
      disable_totp?: boolean; remove_passkeys?: boolean; confirm_password?: string;
    }>(req);

    const changesRole = typeof body.is_admin === "boolean" && body.is_admin !== target.isAdmin;
    if (id === principal.userId && changesRole) {
      return json({ error: "Use another administrator account to change your own role" }, 400);
    }
    // Step-up when the target is (or becomes) an administrator, and for any
    // change that could hand someone lasting access: setting a password,
    // granting sites, or stripping 2FA/passkeys. Only removing sites or
    // toggling "must change password" goes through without it.
    const currentSites = getUserSiteSlugs(id);
    const addsSites = Array.isArray(body.sites) && body.sites.some(slug => !currentSites.includes(slug));
    const sensitive = target.isAdmin || body.is_admin === true || addsSites ||
      (typeof body.password === "string" && body.password.length > 0) ||
      body.disable_totp === true || body.remove_passkeys === true;
    if (sensitive) {
      const denied = await stepUp(body.confirm_password);
      if (denied) return denied;
    }
    try {
      const opts: { password?: string; sites?: string[]; isAdmin?: boolean; mustChangePassword?: boolean } = {};
      if (typeof body.password === "string" && body.password.length) opts.password = body.password;
      if (Array.isArray(body.sites)) opts.sites = body.sites;
      if (typeof body.is_admin === "boolean") opts.isAdmin = body.is_admin;
      if (typeof body.must_change_password === "boolean") opts.mustChangePassword = body.must_change_password;
      const ok = await updateAdminUser(id, opts);
      if (!ok) return json({ error: "User not found" }, 404);
      const changed: string[] = [];
      if (opts.password) { destroySessionsForUser(id); changed.push(opts.mustChangePassword ? "temporary password set" : "password reset"); }
      else if (opts.mustChangePassword !== undefined) changed.push(opts.mustChangePassword ? "must change password" : "password change no longer required");
      if (opts.sites) changed.push(`${opts.sites.length} sites`);
      if (changesRole) changed.push(body.is_admin ? "promoted to administrator" : "demoted to site user");
      if (body.disable_totp === true) { disableTotp(id); changed.push("2FA disabled"); }
      if (body.remove_passkeys === true) {
        for (const c of listCredentials(id)) deleteCredential(c.id, id);
        changed.push("passkeys removed");
      }
      audit("admin_user_updated", `${target.username}: ${changed.join(", ") || "no changes"}`);
      return json({ ok: true, users: listAdminUsers() });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (userMatch && req.method === "DELETE") {
    const id = parseInt(userMatch[1]);
    const target = getUser(id);
    if (!target) return json({ error: "User not found" }, 404);
    if (id === principal.userId) return json({ error: "You cannot delete your own account" }, 400);
    if (target.isAdmin) {
      const body = await readJsonBodyOrEmpty<{ confirm_password?: string }>(req);
      const denied = await stepUp(body.confirm_password);
      if (denied) return denied;
    }
    try {
      const ok = deleteAdminUser(id);
      if (ok) audit("admin_user_deleted", target.username);
      return ok ? json({ ok: true, users: listAdminUsers() }) : json({ error: "User not found" }, 404);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Session cleanup ---
  if (path === "/_admin/api/cleanup" && req.method === "POST") {
    cleanExpiredSessions();
    cleanExpiredPending2fa();
    return json({ ok: true });
  }

  // --- Configuration backup/restore ---
  if (path === "/_admin/api/config/export" && req.method === "POST") {
    try {
      const body = await readJsonBodyOrEmpty<{ password?: string; all_versions?: boolean }>(req);
      const buffer = await createBackup(body.password || undefined, !!body.all_versions);
      audit("config_exported", body.password ? "encrypted" : "unencrypted");
      return new Response(buffer, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="hoster-backup-${new Date().toISOString().slice(0, 10)}.hoster"`,
          "Content-Length": String(buffer.length),
        },
      });
    } catch (e: any) {
      return json({ error: e.message }, 500);
    }
  }

  if (path === "/_admin/api/config/preview" && req.method === "POST") {
    try {
      const formData = await req.formData();
      const file = formData.get("file") as File;
      const password = (formData.get("password") as string) || undefined;
      if (!file) return json({ error: "Backup file is required" }, 400);
      const buffer = Buffer.from(await file.arrayBuffer());
      const manifest = await previewBackup(buffer, password);
      return json({ manifest });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  if (path === "/_admin/api/config/import" && req.method === "POST") {
    try {
      const formData = await req.formData();
      const file = formData.get("file") as File;
      const password = (formData.get("password") as string) || undefined;
      const adminPassword = (formData.get("admin_password") as string) || "";
      const confirm = formData.get("confirm") as string;
      if (!file) return json({ error: "Backup file is required" }, 400);
      if (confirm !== "yes") return json({ error: "Confirmation required" }, 400);

      // Restoring a backup replaces every account, password hash, and TOTP
      // secret — equivalent privilege to taking over the platform. Require the
      // acting admin's password as a step-up so a brief session compromise
      // can't do it.
      if (!adminPassword) {
        return json({ error: "Your password is required to import a backup" }, 400);
      }
      const denied = await stepUp(adminPassword);
      if (denied) {
        audit("config_import_denied", "wrong password");
        return denied;
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const manifest = await restoreBackup(buffer, password);
      // Restore replaces every account — invalidate every session including
      // this one so a stale cookie in another tab can't keep using the (now
      // possibly different) credentials.
      destroyAllSessions();
      const auditDetail = `${manifest.site_count} sites restored, ` +
        `${manifest.repaired.length} _current symlink(s) rebuilt, ` +
        `${manifest.warnings.length} warning(s)`;
      audit("config_imported", auditDetail);
      return json({ ok: true, manifest });
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // --- Manual repair: walk every site and (re)create _current from DB ---
  // Same logic that runs at startup and after restore; exposed so an admin
  // can fix a broken site without restarting the server.
  if (path === "/_admin/api/sites/repair" && req.method === "POST") {
    const result = rebuildCurrentSymlinks();
    if (result.repaired.length > 0 || result.warnings.length > 0) {
      audit("sites_repaired", `repaired ${result.repaired.length}, ${result.warnings.length} warning(s)`);
    }
    return json({ ok: true, ...result });
  }

  return null;
}
