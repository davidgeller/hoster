/* ============================================
   HOSTER — Admin Panel Application
   ============================================ */

const API = "/_admin/api";

// Principal scoping: super-admin (blank-username login) sees everything; a
// site-scoped user sees only their sites and no platform Settings.
let isSuperAdmin = true;
let currentUsername = null;
// True while the signed-in account is on a temporary password; the app stays
// on the "choose a new password" screen until it's replaced.
let mustChangePassword = false;

// Where hosted sites live. Empty = this same host (no dedicated admin
// hostname); otherwise e.g. "https://sites.example.com" — site links must be
// absolute because the admin hostname itself serves no sites.
let sitesBase = "";

// Refresh the principal from the server and apply UI scoping. Called on initial
// load and after every successful login (the SPA doesn't reload on login).
async function refreshAuthScoping() {
  try {
    const auth = await api("/auth-check");
    if (auth.csrf_token) csrfToken = auth.csrf_token;
    sitesBase = auth.sites_origin || "";
    isSuperAdmin = auth.is_super_admin !== false;
    currentUsername = auth.username || null;
    mustChangePassword = !!auth.must_change_password;
  } catch (_) {
    isSuperAdmin = true;
    currentUsername = null;
    mustChangePassword = false;
  }
  applyAuthScoping();
}

// Land in the app after sign-in (or on load with a live session): either the
// dashboard, or the mandatory new-password screen when the account is still on
// a temporary password.
function enterApp() {
  if (mustChangePassword) {
    ["pwchange-current", "pwchange-new", "pwchange-confirm"].forEach(id => { document.getElementById(id).value = ""; });
    document.getElementById("pwchange-error").textContent = "";
    showScreen("pwchange-screen");
    document.getElementById("pwchange-current").focus();
    return;
  }
  showScreen("main-screen");
  loadSidebarVersion();
  navigateTo("dashboard");
}

// Toggle UI surfaces that only administrators may use. Every account can open
// Settings → Account (own password / 2FA / passkeys); the other tabs are
// administrator-only and marked with data-admin-only in the markup.
function applyAuthScoping() {
  document.body.classList.toggle("scoped-user", !isSuperAdmin);
  document.querySelectorAll("[data-admin-only]").forEach(el => { el.hidden = !isSuperAdmin; });
  // Provisioning controls (deploy / create blank site) — administrators only.
  ["upload-btn", "blank-site-btn", "new-repo-btn"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.hidden = !isSuperAdmin;
  });
  const who = document.getElementById("current-user-label");
  if (who) who.textContent = currentUsername ? `${currentUsername} · ${isSuperAdmin ? "administrator" : "site user"}` : "";
  const intro = document.getElementById("account-intro");
  if (intro) intro.textContent = currentUsername
    ? `Signed in as ${currentUsername} (${isSuperAdmin ? "administrator" : "site user"}). These settings apply to your account only.`
    : "";
  // If a site user somehow has an admin-only tab selected, fall back to Account.
  if (!isSuperAdmin) {
    const active = document.querySelector("#view-settings .settings-tab.active");
    if (active && active.hasAttribute("data-admin-only")) selectSettingsTab("account");
  }
}

function selectSettingsTab(name) {
  const tabs = document.querySelectorAll("#view-settings .settings-tab[data-settings-tab]");
  const panels = document.querySelectorAll("#view-settings .settings-page-panel");
  tabs.forEach(t => t.classList.toggle("active", t.dataset.settingsTab === name));
  panels.forEach(p => {
    const match = p.dataset.settingsPanel === name;
    p.classList.toggle("active", match);
    p.hidden = !match;
  });
}

// Country code to name resolver (uses browser's built-in Intl API)
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
function countryName(code) {
  if (!code) return "Unknown";
  try { return countryNames.of(code.toUpperCase()) || code; }
  catch { return code; }
}

// --- Theme Management ---
function initTheme() {
  const saved = localStorage.getItem("hoster-theme") || "auto";
  applyTheme(saved);
  document.querySelectorAll(".theme-toggle button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === saved);
    btn.addEventListener("click", () => {
      const theme = btn.dataset.theme;
      localStorage.setItem("hoster-theme", theme);
      applyTheme(theme);
      document.querySelectorAll(".theme-toggle button").forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
    });
  });
}

function applyTheme(theme) {
  if (theme === "auto") {
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if ((localStorage.getItem("hoster-theme") || "auto") === "auto") {
    applyTheme("auto");
  }
});

// --- API Helpers ---
// A 401 from any authenticated call means the session is gone (expired,
// pruned, or the account was removed). Rather than leaving the page half-alive
// with every action failing, drop straight back to the sign-in screen once.
let sessionLostShown = false;
// `data` is the parsed error body: a wrong password at a step-up prompt is
// also a 401, but the session is fine — don't bounce to the sign-in screen.
function handleSessionLost(res, path, data) {
  if (res.status !== 401 || path === "/auth-check" || path === "/login" || path.startsWith("/login/")) return false;
  if (data && data.error === "Incorrect password") return false;
  if (!sessionLostShown) {
    sessionLostShown = true;
    csrfToken = null;
    const err = document.getElementById("login-error");
    if (err) err.textContent = "Your session has ended. Please sign in again.";
    showScreen("login-screen");
    setTimeout(() => { sessionLostShown = false; }, 1500);
  }
  return true;
}

async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json", ...opts.headers };
  const method = (opts.method || "GET").toUpperCase();
  if (method !== "GET" && csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  const res = await fetch(API + path, { ...opts, headers });
  const data = await res.json();
  if (!res.ok) {
    if (handleSessionLost(res, path, data)) throw new Error("Session ended — please sign in again");
    throw new Error(data.error || "Request failed");
  }
  // Capture CSRF token from responses that provide one
  if (data.csrf_token) csrfToken = data.csrf_token;
  return data;
}

async function apiForm(path, formData) {
  const headers = {};
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  const res = await fetch(API + path, { method: "POST", body: formData, headers });
  // A proxy's own error page (Cloudflare's 413, say) is HTML, not JSON.
  const data = await res.json().catch(() => ({
    error: res.status === 413 ? "Rejected as too large by the server or a proxy in front of it" : `Upload failed (${res.status})`,
  }));
  if (!res.ok) {
    if (handleSessionLost(res, path, data)) throw new Error("Session ended — please sign in again");
    throw new Error(data.error || "Upload failed");
  }
  return data;
}

// Proxies in front of Hoster can cap each request body (Cloudflare Free/Pro:
// 100 MB), so a ZIP larger than one part is deployed as a chunked upload.
const CHUNK_BYTES = 32 * 1024 * 1024;

function sendBody(path, body, onProgress, contentType = "application/octet-stream") {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API + path);
    if (csrfToken) xhr.setRequestHeader("X-CSRF-Token", csrfToken);
    xhr.setRequestHeader("Content-Type", contentType);
    if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (_) {}
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      const lost = handleSessionLost(xhr, path, data);
      const err = new Error(lost ? "Session ended — please sign in again"
        : data.error || (xhr.status === 413 ? "Rejected as too large by the server or a proxy in front of it" : `Upload failed (${xhr.status})`));
      err.status = xhr.status; err.data = data;
      reject(err);
    };
    xhr.onerror = () => { const err = new Error("Network error"); err.network = true; reject(err); };
    xhr.send(body);
  });
}

// `onProgress` gets 0–100 while parts upload, then null while the server
// unpacks and publishes the ZIP.
async function deployChunked(slug, file, fields, onProgress) {
  const base = `/sites/${encodeURIComponent(slug)}/deploy`;
  const pause = (n) => new Promise(r => setTimeout(r, 1000 * n));
  const begin = await sendBody(`${base}/begin`, JSON.stringify({ size: file.size }), null, "application/json");
  const id = encodeURIComponent(begin.id);
  const part = Math.min(CHUNK_BYTES, begin.chunk_bytes || CHUNK_BYTES);
  let offset = 0, retries = 0;
  try {
    while (offset < file.size) {
      const start = offset;
      try {
        const r = await sendBody(`${base}/part?id=${id}&offset=${start}`, file.slice(start, Math.min(start + part, file.size)), (loaded) => {
          onProgress(Math.min(100, Math.round(((start + loaded) / file.size) * 100)));
        });
        offset = r.received; retries = 0;
      } catch (e) {
        // Out of step (a retried part landed after all): resume from what the server has.
        if (e.status === 409 && typeof e.data?.received === "number" && retries < 5) {
          if (e.data.received === offset) await pause(++retries); // still receiving the earlier try
          offset = e.data.received; continue;
        }
        if ((e.network || e.status >= 500) && retries < 3) { await pause(++retries); continue; }
        throw e;
      }
    }
    onProgress(null);
    return await sendBody(`${base}/finish?id=${id}`, JSON.stringify(fields), null, "application/json");
  } catch (e) {
    sendBody(`${base}/abort?id=${id}`, null).catch(() => {});
    throw e;
  }
}

// --- Password reveal ---
// Every password field gets a "Show" checkbox beneath it so you can confirm
// what you typed. Fields are wrapped in a block so the checkbox sits inside
// the same grid/flex cell as the input and never shifts a form row. Works for
// fields that exist at load and any added later (modals), via an observer.
function installPasswordReveal(root = document) {
  const wrap = (input) => {
    if (input.dataset.revealBound) return;
    input.dataset.revealBound = "1";
    const wrapper = document.createElement("span");
    wrapper.className = "pw-wrap";
    if (input.style.width) wrapper.style.width = input.style.width;
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    const label = document.createElement("label");
    label.className = "pw-reveal";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", "Show password");
    label.appendChild(box);
    label.appendChild(document.createTextNode(" Show"));
    wrapper.appendChild(label);
    box.addEventListener("change", () => { input.type = box.checked ? "text" : "password"; });
    // A form reset hides the text again.
    const form = input.closest("form");
    if (form) form.addEventListener("reset", () => { box.checked = false; input.type = "password"; });
  };
  root.querySelectorAll('input[type="password"]').forEach(wrap);
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (!(n instanceof Element)) continue;
      if (n.matches && n.matches('input[type="password"]')) wrap(n);
      n.querySelectorAll?.('input[type="password"]').forEach(wrap);
    }
  }).observe(root.body || root, { childList: true, subtree: true });
}

// --- App State ---
let currentView = "dashboard";
let pendingTotpToken = null;
let csrfToken = null;
// Whether the login screen should offer the passkey button: a passkey is
// enrolled for *this* hostname and the browser implements WebAuthn.
let passkeyLoginAvailable = false;

// --- Init ---
document.addEventListener("DOMContentLoaded", async () => {
  installPasswordReveal();
  initTheme();

  try {
    const auth = await api("/auth-check");
    if (auth.csrf_token) csrfToken = auth.csrf_token;
    sitesBase = auth.sites_origin || "";
    passkeyLoginAvailable = !!auth.passkey_enabled && passkeySupportedByBrowser();
    applyPasskeyLoginVisibility();
    if (!auth.setup) {
      showScreen("setup-screen");
    } else if (!auth.authenticated) {
      showScreen("login-screen");
    } else {
      isSuperAdmin = auth.is_super_admin !== false;
      currentUsername = auth.username || null;
      mustChangePassword = !!auth.must_change_password;
      applyAuthScoping();
      enterApp();
    }
  } catch (e) {
    showScreen("login-screen");
  }

  // --- Forced password change (temporary password) ---
  document.getElementById("pwchange-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("pwchange-error");
    errEl.textContent = "";
    const current = document.getElementById("pwchange-current").value;
    const newPw = document.getElementById("pwchange-new").value;
    const confirm = document.getElementById("pwchange-confirm").value;
    if (newPw !== confirm) { errEl.textContent = "Passwords do not match"; return; }
    if (newPw === current) { errEl.textContent = "Choose a password different from the temporary one"; return; }
    try {
      await api("/change-password", { method: "POST", body: JSON.stringify({ current, password: newPw }) });
      await refreshAuthScoping();
      enterApp();
    } catch (err) { errEl.textContent = err.message; }
  });
  document.getElementById("pwchange-signout-btn").addEventListener("click", async () => {
    try { await api("/logout", { method: "POST" }); } catch (_) {}
    csrfToken = null;
    mustChangePassword = false;
    showScreen("login-screen");
  });

  // --- Setup Form ---
  document.getElementById("setup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("setup-username").value.trim();
    const pw = document.getElementById("setup-password").value;
    const confirm = document.getElementById("setup-confirm").value;
    const errEl = document.getElementById("setup-error");

    if (pw !== confirm) { errEl.textContent = "Passwords do not match"; return; }
    try {
      await api("/setup", { method: "POST", body: JSON.stringify({ username, password: pw }) });
      await refreshAuthScoping();
      showScreen("main-screen");
      navigateTo("dashboard");
    } catch (err) { errEl.textContent = err.message; }
  });

  // --- Login Form ---
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = document.getElementById("login-username")?.value.trim() || "";
    const pw = document.getElementById("login-password").value;
    const errEl = document.getElementById("login-error");
    errEl.textContent = "";
    if (!username) { errEl.textContent = "Username is required"; return; }
    try {
      const res = await fetch(API + "/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: pw }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Login failed");

      if (data.requires_2fa) {
        pendingTotpToken = data.pending_token;
        showScreen("totp-screen");
        document.getElementById("totp-code").value = "";
        document.getElementById("totp-code").focus();
        return;
      }

      if (data.csrf_token) csrfToken = data.csrf_token;
      await refreshAuthScoping();
      enterApp();
    } catch (err) { errEl.textContent = err.message; }
  });

  // --- 2FA Verification Form ---
  document.getElementById("totp-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = document.getElementById("totp-code").value;
    const errEl = document.getElementById("totp-error");
    errEl.textContent = "";
    try {
      await api("/login/2fa", {
        method: "POST",
        body: JSON.stringify({ pending_token: pendingTotpToken, code }),
      });
      pendingTotpToken = null;
      await refreshAuthScoping();
      enterApp();
    } catch (err) { errEl.textContent = err.message; }
  });

  // --- Passkey Sign-In ---
  document.getElementById("login-passkey-btn").addEventListener("click", async () => {
    const btn = document.getElementById("login-passkey-btn");
    const errEl = document.getElementById("login-passkey-error");
    errEl.textContent = "";
    btn.disabled = true;
    try {
      const options = await api("/login/passkey/options", { method: "POST", body: "{}" });
      const assertion = await navigator.credentials.get({
        publicKey: decodeRequestOptions(options),
      });
      if (!assertion) throw new Error("No passkey selected");
      await api("/login/passkey/verify", {
        method: "POST",
        body: JSON.stringify({ response: encodeAssertion(assertion) }),
      });
      await refreshAuthScoping();
      enterApp();
    } catch (err) {
      // NotAllowedError is the user dismissing the OS prompt — not worth an error.
      errEl.textContent = err.name === "NotAllowedError" ? "" : err.message;
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("totp-back-btn").addEventListener("click", () => {
    pendingTotpToken = null;
    showScreen("login-screen");
  });

  // --- Navigation ---
  document.querySelectorAll("[data-view]").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      navigateTo(link.dataset.view);
    });
  });

  // --- Logout ---
  document.getElementById("logout-btn").addEventListener("click", async () => {
    await api("/logout", { method: "POST" });
    showScreen("login-screen");
  });

  // --- Upload Modal ---
  document.getElementById("upload-btn").addEventListener("click", () => {
    document.getElementById("upload-modal").hidden = false;
  });
  document.getElementById("upload-cancel").addEventListener("click", closeUploadModal);
  document.querySelector("#upload-modal .modal-backdrop")?.addEventListener("click", closeUploadModal);

  // --- Blank Site Modal ---
  const blankModal = document.getElementById("blank-site-modal");
  document.getElementById("blank-site-btn").addEventListener("click", () => {
    blankModal.hidden = false;
  });
  document.getElementById("blank-cancel").addEventListener("click", closeBlankModal);
  blankModal.querySelector(".modal-backdrop").addEventListener("click", closeBlankModal);

  document.getElementById("blank-site-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = document.getElementById("blank-slug").value.toLowerCase().trim();
    const name = document.getElementById("blank-name").value.trim() || slug;
    const errEl = document.getElementById("blank-error");
    const submitBtn = document.getElementById("blank-submit");
    errEl.textContent = "";
    if (!slug) { errEl.textContent = "Slug is required"; return; }
    submitBtn.disabled = true;
    try {
      await api("/sites/blank", {
        method: "POST",
        body: JSON.stringify({ slug, name }),
      });
      closeBlankModal();
      navigateTo("sites");
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  // --- New Repository Modal ---
  const repoModal = document.getElementById("repo-site-modal");
  const closeRepoModal = () => {
    repoModal.hidden = true;
    document.getElementById("repo-site-form").reset();
    document.getElementById("repo-error").textContent = "";
  };
  document.getElementById("new-repo-btn").addEventListener("click", () => { repoModal.hidden = false; });
  document.getElementById("repo-cancel").addEventListener("click", closeRepoModal);
  repoModal.querySelector(".modal-backdrop").addEventListener("click", closeRepoModal);
  document.getElementById("repo-site-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = document.getElementById("repo-slug").value.toLowerCase().trim();
    const errEl = document.getElementById("repo-error");
    const submitBtn = document.getElementById("repo-submit");
    errEl.textContent = "";
    if (!slug) { errEl.textContent = "Slug is required"; return; }
    submitBtn.disabled = true;
    try {
      await api("/sites/repository", {
        method: "POST",
        body: JSON.stringify({
          slug,
          name: document.getElementById("repo-name").value.trim() || slug,
          description: document.getElementById("repo-description").value.trim(),
          quota_bytes: parseInt(document.getElementById("repo-quota").value, 10),
          max_versions: parseInt(document.getElementById("repo-max-versions").value, 10) || 0,
          visibility: document.getElementById("repo-visibility").value,
        }),
      });
      closeRepoModal();
      navigateTo("sites");
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  // --- New Collection Modal ---
  const collModal = document.getElementById("coll-site-modal");
  const closeCollModal = () => {
    collModal.hidden = true;
    document.getElementById("coll-site-form").reset();
    document.getElementById("coll-error").textContent = "";
  };
  document.getElementById("new-coll-btn").addEventListener("click", () => { collModal.hidden = false; });
  document.getElementById("coll-cancel").addEventListener("click", closeCollModal);
  collModal.querySelector(".modal-backdrop").addEventListener("click", closeCollModal);
  document.getElementById("coll-site-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = document.getElementById("coll-slug").value.toLowerCase().trim();
    const errEl = document.getElementById("coll-error");
    const submitBtn = document.getElementById("coll-submit");
    errEl.textContent = "";
    if (!slug) { errEl.textContent = "Slug is required"; return; }
    submitBtn.disabled = true;
    try {
      await api("/sites/collection", {
        method: "POST",
        body: JSON.stringify({
          slug,
          name: document.getElementById("coll-name").value.trim() || slug,
          description: document.getElementById("coll-description").value.trim(),
          layout: document.getElementById("coll-layout").value,
        }),
      });
      closeCollModal();
      await navigateTo("sites");
      // Straight to the card picker: an empty collection isn't much use.
      showSiteSettings(slug, null, null, null, null, null, null, "cards");
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
    }
  });

  // File drop: show the chosen ZIP so it's obvious something was picked.
  attachFileDrop(document.getElementById("file-drop"), document.getElementById("upload-file"), { ext: ".zip" });

  // --- Upload Form ---
  document.getElementById("upload-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = document.getElementById("upload-slug").value.toLowerCase().trim();
    const name = document.getElementById("upload-name").value.trim() || slug;
    const file = document.getElementById("upload-file").files[0];
    const errEl = document.getElementById("upload-error");
    const progress = document.getElementById("upload-progress");
    const submitBtn = document.getElementById("upload-submit");

    errEl.textContent = "";
    if (!file) { errEl.textContent = "Please select a ZIP file"; return; }

    progress.hidden = false;
    submitBtn.disabled = true;

    const label = document.getElementById("upload-label").value.trim();
    const notes = document.getElementById("upload-notes").value.trim();

    try {
      if (file.size > CHUNK_BYTES) {
        await deployChunked(slug, file, { name, label, notes }, setDeployProgress);
      } else {
        const fd = new FormData();
        fd.append("slug", slug);
        fd.append("name", name);
        fd.append("file", file);
        if (label) fd.append("label", label);
        if (notes) fd.append("notes", notes);
        await apiForm("/sites", fd);
      }
      closeUploadModal();
      navigateTo("sites");
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      progress.hidden = true;
      setDeployProgress(null);
      submitBtn.disabled = false;
    }
  });

  // --- Dashboard range change ---
  document.getElementById("dash-range").addEventListener("change", () => loadDashboard());

  // --- Analytics range change ---
  document.getElementById("analytics-range").addEventListener("change", () => loadAnalytics());

  // --- Refresh logs ---
  document.getElementById("refresh-logs").addEventListener("click", () => loadLogs());

  // --- Password form ---
  document.getElementById("password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("pw-error");
    const successEl = document.getElementById("pw-success");
    errEl.textContent = "";
    successEl.textContent = "";

    const current = document.getElementById("pw-current").value;
    const newPw = document.getElementById("pw-new").value;
    const confirm = document.getElementById("pw-confirm").value;

    if (newPw !== confirm) { errEl.textContent = "Passwords do not match"; return; }
    try {
      await api("/change-password", {
        method: "POST",
        body: JSON.stringify({ current, password: newPw }),
      });
      successEl.textContent = "Password updated successfully";
      e.target.reset();
    } catch (err) { errEl.textContent = err.message; }
  });

  // --- Log filters ---
  document.getElementById("apply-log-filters").addEventListener("click", () => loadLogs());
  document.getElementById("clear-log-filters").addEventListener("click", () => {
    document.getElementById("log-filter-status").value = "";
    document.getElementById("log-filter-country").value = "";
    document.getElementById("log-filter-site").value = "";
    document.getElementById("log-filter-search").value = "";
    loadLogs();
  });
  document.getElementById("log-filter-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); loadLogs(); }
  });

  // --- Country restriction form (chip picker; see loadCountryPicker) ---
  bindCountryPicker();

  // --- Default landing page form ---
  bindLandingForm();

  bindSystemView();
  bindAnalyticsView();

  // --- Admin hostname form ---
  document.getElementById("origin-form").addEventListener("submit", (e) => { e.preventDefault(); submitOrigin(false); });
  document.getElementById("origin-off").addEventListener("click", () => submitOrigin(true));

  // --- Bot protection (shield) form ---
  document.getElementById("shield-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("shield-error");
    const successEl = document.getElementById("shield-success");
    errEl.textContent = "";
    successEl.textContent = "";
    const num = id => parseInt(document.getElementById(id).value, 10);
    try {
      const { config } = await api("/settings/shield", {
        method: "POST",
        body: JSON.stringify({
          traps_enabled: document.getElementById("shield-traps").checked,
          trap_threshold: num("shield-trap-threshold"),
          trap_block_hours: num("shield-trap-hours"),
          notfound_enabled: document.getElementById("shield-notfound").checked,
          notfound_threshold: num("shield-nf-threshold"),
          notfound_window_minutes: num("shield-nf-window"),
          notfound_block_hours: num("shield-nf-hours"),
          rate_limit_enabled: document.getElementById("shield-rate").checked,
          rate_limit_per_minute: num("shield-rate-limit"),
          allowlist: document.getElementById("shield-allowlist").value,
        }),
      });
      fillShieldForm(config);
      successEl.textContent = "Bot protection saved";
    } catch (err) { errEl.textContent = err.message; }
  });

  document.getElementById("manual-block-btn").addEventListener("click", async () => {
    const errEl = document.getElementById("manual-block-error");
    errEl.textContent = "";
    const ipEl = document.getElementById("manual-block-ip");
    try {
      await api("/settings/blocked-ips", {
        method: "POST",
        body: JSON.stringify({ ip: ipEl.value.trim(), hours: parseInt(document.getElementById("manual-block-hours").value, 10) }),
      });
      ipEl.value = "";
      loadBlockedIps();
    } catch (err) { errEl.textContent = err.message; }
  });

  // --- Auto-block form ---
  document.getElementById("autoblock-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("autoblock-error");
    const successEl = document.getElementById("autoblock-success");
    errEl.textContent = "";
    successEl.textContent = "";
    try {
      await api("/settings/autoblock", {
        method: "POST",
        body: JSON.stringify({
          enabled: document.getElementById("autoblock-enabled").checked,
          threshold: parseInt(document.getElementById("autoblock-threshold").value) || 20,
          window_minutes: parseInt(document.getElementById("autoblock-window").value) || 10,
          duration_hours: parseInt(document.getElementById("autoblock-duration").value) || 0,
        }),
      });
      successEl.textContent = "Auto-block settings saved";
    } catch (err) { errEl.textContent = err.message; }
  });
});

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => (s.hidden = true));
  document.getElementById(id).hidden = false;
}

function navigateTo(view) {
  currentView = view;
  document.querySelectorAll(".view").forEach((v) => (v.hidden = true));
  document.getElementById("view-" + view).hidden = false;
  document.querySelectorAll("[data-view]").forEach((a) =>
    a.classList.toggle("active", a.dataset.view === view)
  );

  if (view === "dashboard") loadDashboard();
  else if (view === "sites") loadSites();
  else if (view === "explorer") loadExplorer();
  else if (view === "analytics") loadAnalytics();
  else if (view === "logs") loadLogs();
  else if (view === "settings") loadSettings();
  else if (view === "system") loadSystem();
  else if (view === "about") loadAbout();
}

async function loadSettings() {
  bindSettingsTabs();
  applyAuthScoping();

  // Account tab — every signed-in user.
  loadTotpSettings();
  loadPasskeySettings();

  if (!isSuperAdmin) return;

  // Administrator-only tabs.
  loadCountryPicker();
  loadLandingSettings();

  try {
    const config = await api("/settings/autoblock");
    document.getElementById("autoblock-enabled").checked = config.enabled;
    document.getElementById("autoblock-threshold").value = config.threshold;
    document.getElementById("autoblock-window").value = config.window_minutes;
    document.getElementById("autoblock-duration").value = config.duration_hours;
  } catch (_) {}

  try { fillShieldForm(await api("/settings/shield")); } catch (_) {}
  loadOriginSettings();

  loadBlockedIps();
  loadMcpTokens();
  loadOauthGrants();
  loadMcpAudit();
  loadCmsLibEditor();
  loadUsers();
}

// --- Users (administrators only) ---
// Lists every account and lets an administrator add accounts, grant or revoke
// administrator rights, reassign sites, reset passwords, clear a locked-out
// user's 2FA/passkeys, and delete accounts. Actions that touch an administrator
// account ask for the acting admin's own password (server-enforced step-up).
let usersAllSites = [];

async function loadUsers() {
  const card = document.getElementById("users-card");
  if (!card) return;
  try {
    const [{ users }, { sites }] = await Promise.all([
      api("/users"),
      api("/sites"),
    ]);
    usersAllSites = sites || [];
    renderUserSitePicker("user-new-sites", new Set());
    renderUsersList(users || []);
  } catch (e) {
    const errEl = document.getElementById("users-error");
    if (errEl) errEl.textContent = e.message;
  }
  bindUserAddForm();
}

// Render a set of site checkboxes into a container. `selected` is a Set of slugs.
function renderUserSitePicker(containerId, selected) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!usersAllSites.length) {
    el.innerHTML = '<span class="text-sm text-muted">No sites yet.</span>';
    return;
  }
  el.innerHTML = usersAllSites.map(s => `
    <label style="display:inline-flex;align-items:center;gap:4px;font-weight:normal">
      <input type="checkbox" value="${esc(s.slug)}" ${selected.has(s.slug) ? "checked" : ""} style="width:auto;margin:0">
      <span class="text-sm">${esc(s.name)} <span class="text-muted">/${esc(s.slug)}</span></span>
    </label>
  `).join("");
}

function pickedSlugs(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return [];
  return Array.from(el.querySelectorAll('input[type="checkbox"]:checked')).map(i => i.value);
}

// Fill a password field with a server-generated temporary password and reveal
// it, so the admin can see what they're about to hand out.
async function fillGeneratedPassword(input, errEl) {
  try {
    const { password } = await api("/users/generate-password", { method: "POST", body: "{}" });
    input.value = password;
    input.type = "text";
    const reveal = input.closest(".pw-wrap")?.querySelector(".pw-reveal input");
    if (reveal) reveal.checked = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  } catch (e) {
    if (errEl) errEl.textContent = e.message;
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // Clipboard API needs a secure context; fall back to a hidden textarea.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove();
    return ok;
  }
}

// After an account is created or its password reset: show the sign-in details
// once, with copy buttons, so the admin can pass them on by whatever channel
// they like. The password is never shown again after this closes.
function showCredentialsModal({ title, username, password, signInUrl, mustChange, note }) {
  const lines = [
    `Sign in at: ${signInUrl}`,
    `Username: ${username}`,
    `Password: ${password}`,
  ];
  if (mustChange) lines.push("You'll be asked to choose a new password the first time you sign in.");
  const all = lines.join("\n");
  const modal = document.createElement("div");
  modal.className = "modal credentials-modal";
  const row = (label, value, id) => `
      <div style="display:grid;grid-template-columns:90px 1fr auto;gap:8px;align-items:center;margin-bottom:8px">
        <span class="text-sm text-muted">${label}</span>
        <code id="${id}" style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:6px 10px;font-size:0.9rem;word-break:break-all;user-select:all">${esc(value)}</code>
        <button type="button" class="btn btn-sm" data-copy="${id}">Copy</button>
      </div>`;
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:520px">
      <h2>${esc(title || "Account ready")}</h2>
      <p class="text-sm text-muted" style="margin-bottom:14px">${note ? esc(note) + " " : ""}These details are shown once — copy them now and share them with the user however you like.</p>
      ${row("Sign in at", signInUrl, "cred-url")}
      ${row("Username", username, "cred-user")}
      ${row("Password", password, "cred-pass")}
      ${mustChange ? '<p class="text-sm text-muted" style="margin-top:4px">They will be asked to choose a new password the first time they sign in.</p>' : ""}
      <div class="modal-actions" style="margin-top:14px;gap:8px">
        <button type="button" class="btn btn-primary" id="cred-copy-all">Copy all</button>
        <button type="button" class="btn btn-ghost close-modal">Done</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const flash = (btn, label) => { const was = btn.textContent; btn.textContent = label; setTimeout(() => { btn.textContent = was; }, 1400); };
  modal.querySelectorAll("[data-copy]").forEach(btn => btn.addEventListener("click", async () => {
    const ok = await copyText(modal.querySelector("#" + btn.dataset.copy).textContent);
    flash(btn, ok ? "Copied" : "Copy failed");
  }));
  modal.querySelector("#cred-copy-all").addEventListener("click", async (e) => {
    flash(e.currentTarget, (await copyText(all)) ? "Copied" : "Copy failed");
  });
  const close = () => modal.remove();
  modal.querySelector(".modal-backdrop").addEventListener("click", close);
  modal.querySelector(".close-modal").addEventListener("click", close);
  return modal;
}

// Reset another account's password: type one or generate it, optionally make
// it temporary, then hand the details over via the credentials pop-up.
function openPasswordResetModal(u, onDone) {
  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:440px">
      <h2>Reset password</h2>
      <p class="text-sm text-muted" style="margin-bottom:14px">Set a new password for <strong>${esc(u.username)}</strong>. They will be signed out everywhere.</p>
      <form id="pwreset-form">
        <div style="display:flex;gap:8px;align-items:flex-start">
          <input type="password" id="pwreset-password" placeholder="New password (min 8 chars)" minlength="8" autocomplete="new-password" required style="flex:1">
          <button type="button" class="btn btn-sm" id="pwreset-generate">Generate</button>
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-weight:normal;margin:10px 0 0;flex-direction:row">
          <input type="checkbox" id="pwreset-must-change" checked style="width:auto;margin:0"> Require a new password at next sign-in
        </label>
        <label style="margin-top:12px">Your password <small>Required to set someone's password.</small>
          <input type="password" id="pwreset-confirm" autocomplete="current-password" required>
        </label>
        <div class="modal-actions" style="margin-top:14px;gap:8px">
          <button type="button" class="btn btn-ghost close-modal">Cancel</button>
          <button type="submit" class="btn btn-primary">Reset password</button>
        </div>
        <div class="form-error" id="pwreset-error" style="margin-top:8px"></div>
      </form>
    </div>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector(".modal-backdrop").addEventListener("click", close);
  modal.querySelector(".close-modal").addEventListener("click", close);
  const pwEl = modal.querySelector("#pwreset-password");
  const errEl = modal.querySelector("#pwreset-error");
  modal.querySelector("#pwreset-generate").addEventListener("click", () => fillGeneratedPassword(pwEl, errEl));
  setTimeout(() => pwEl.focus(), 0);
  modal.querySelector("#pwreset-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const password = pwEl.value;
    const mustChange = modal.querySelector("#pwreset-must-change").checked;
    const body = { password, must_change_password: mustChange };
    body.confirm_password = modal.querySelector("#pwreset-confirm").value;
    try {
      await api(`/users/${u.id}`, { method: "PUT", body: JSON.stringify(body) });
      close();
      showCredentialsModal({ title: "Password reset", username: u.username, password, signInUrl: adminSignInUrl(), mustChange });
      if (onDone) onDone();
    } catch (err) { errEl.textContent = err.message; }
  });
}

function adminSignInUrl() {
  return `${location.origin}/_admin/`;
}

// Ask the acting admin for their own password when the server will demand it.
function confirmPasswordPrompt(what) {
  const pw = prompt(`${what}\n\nEnter YOUR password to confirm:`);
  return pw ? pw : null;
}

function renderUsersList(users) {
  const el = document.getElementById("users-list");
  if (!el) return;
  if (!users.length) {
    el.innerHTML = '<div class="text-sm text-muted">No accounts yet.</div>';
    return;
  }
  const adminCount = users.filter(u => u.is_admin).length;
  el.innerHTML = users.map(u => {
    const isMe = u.username === currentUsername;
    const factors = [
      u.totp_enabled ? "2FA on" : null,
      u.passkey_count ? `${u.passkey_count} passkey${u.passkey_count === 1 ? "" : "s"}` : null,
      u.must_change_password ? "must set a new password" : null,
    ].filter(Boolean).join(" · ");
    return `
    <div class="user-row" data-user-id="${u.id}" data-admin="${u.is_admin ? 1 : 0}">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <strong>${esc(u.username)}</strong>
        <span class="site-badge ${u.is_admin ? "badge-admin" : "badge-user"}">${u.is_admin ? "Administrator" : "Site user"}</span>
        ${isMe ? '<span class="text-sm text-muted">(you)</span>' : ""}
        <span class="text-sm text-muted">${u.is_admin ? "all sites" : `${u.sites.length} site${u.sites.length === 1 ? "" : "s"}`}${factors ? " · " + factors : ""}${u.last_login ? " · last login " + timeAgo(u.last_login) : " · never signed in"}</span>
        <span style="flex:1"></span>
        ${isMe ? "" : `<button type="button" class="btn btn-sm" data-act="role">${u.is_admin ? "Make site user" : "Make administrator"}</button>`}
        <button type="button" class="btn btn-sm" data-act="reset">Reset password</button>
        <button type="button" class="btn btn-sm" data-act="more">More ▾</button>
        ${isMe ? "" : `<button type="button" class="btn btn-sm btn-danger" data-act="delete" ${u.is_admin && adminCount <= 1 ? "disabled title=\"The last administrator cannot be deleted\"" : ""}>Delete</button>`}
      </div>
      <div class="user-more" data-more hidden style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button type="button" class="btn btn-sm" data-act="disable-totp" ${u.totp_enabled ? "" : "disabled"}>Disable their 2FA</button>
        <button type="button" class="btn btn-sm" data-act="remove-passkeys" ${u.passkey_count ? "" : "disabled"}>Remove their passkeys</button>
        <span class="text-sm text-muted" style="align-self:center">Recovery tools for a locked-out user. They're audit-logged.</span>
      </div>
      ${u.is_admin ? "" : `
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px" data-sites></div>
      <div style="margin-top:6px">
        <button type="button" class="btn btn-sm btn-primary" data-act="save-sites">Save sites</button>
      </div>`}
      <span class="form-error" data-err style="display:block;margin-top:4px;min-height:0"></span>
    </div>`;
  }).join("");

  users.forEach(u => {
    const row = el.querySelector(`[data-user-id="${u.id}"]`);
    if (!row) return;
    const errEl = row.querySelector("[data-err]");
    const sitesBox = row.querySelector("[data-sites]");
    if (sitesBox) {
      sitesBox.innerHTML = usersAllSites.map(s => `
        <label style="display:inline-flex;align-items:center;gap:4px;font-weight:normal">
          <input type="checkbox" value="${esc(s.slug)}" ${u.sites.includes(s.slug) ? "checked" : ""} style="width:auto;margin:0">
          <span class="text-sm">${esc(s.name)} <span class="text-muted">/${esc(s.slug)}</span></span>
        </label>
      `).join("") || '<span class="text-sm text-muted">No sites available.</span>';
    }

    const put = async (body) => {
      errEl.textContent = "";
      try {
        await api(`/users/${u.id}`, { method: "PUT", body: JSON.stringify(body) });
        loadUsers();
      } catch (e) { errEl.textContent = e.message; }
    };

    row.querySelector('[data-act="save-sites"]')?.addEventListener("click", () => {
      const slugs = Array.from(sitesBox.querySelectorAll('input:checked')).map(i => i.value);
      const body = { sites: slugs };
      // Granting access needs your password; only removing it doesn't.
      if (slugs.some(slug => !u.sites.includes(slug))) {
        const confirm_password = confirmPasswordPrompt(`Give "${u.username}" access to the newly selected sites?`);
        if (!confirm_password) return;
        body.confirm_password = confirm_password;
      }
      put(body);
    });
    row.querySelector('[data-act="reset"]').addEventListener("click", () => {
      openPasswordResetModal(u, () => loadUsers());
    });
    row.querySelector('[data-act="role"]')?.addEventListener("click", () => {
      const toAdmin = !u.is_admin;
      const confirm_password = confirmPasswordPrompt(toAdmin
        ? `Make "${u.username}" an administrator? They will gain access to every site, Settings, users, and backups.`
        : `Remove administrator rights from "${u.username}"? They will keep no site access until you assign sites.`);
      if (!confirm_password) return;
      put({ is_admin: toAdmin, confirm_password });
    });
    row.querySelector('[data-act="more"]').addEventListener("click", () => {
      const more = row.querySelector("[data-more]");
      more.hidden = !more.hidden;
    });
    row.querySelector('[data-act="disable-totp"]').addEventListener("click", () => {
      if (!confirm(`Disable two-factor authentication for "${u.username}"? They should re-enable it once they can sign in.`)) return;
      const body = { disable_totp: true };
      const confirm_password = confirmPasswordPrompt(`Turn off 2FA for "${u.username}".`);
      if (!confirm_password) return;
      body.confirm_password = confirm_password;
      put(body);
    });
    row.querySelector('[data-act="remove-passkeys"]').addEventListener("click", () => {
      if (!confirm(`Remove all passkeys registered by "${u.username}"?`)) return;
      const body = { remove_passkeys: true };
      const confirm_password = confirmPasswordPrompt(`Remove the passkeys of "${u.username}".`);
      if (!confirm_password) return;
      body.confirm_password = confirm_password;
      put(body);
    });
    row.querySelector('[data-act="delete"]')?.addEventListener("click", async () => {
      if (!confirm(`Delete "${u.username}"? They lose access immediately and their passkeys are removed.`)) return;
      const body = {};
      if (u.is_admin) {
        const confirm_password = confirmPasswordPrompt(`"${u.username}" is an administrator.`);
        if (!confirm_password) return;
        body.confirm_password = confirm_password;
      }
      errEl.textContent = "";
      try {
        await api(`/users/${u.id}`, { method: "DELETE", body: JSON.stringify(body) });
        loadUsers();
      } catch (e) { errEl.textContent = e.message; }
    });
  });
}

function bindUserAddForm() {
  const form = document.getElementById("user-add-form");
  if (!form || form.dataset.bound) return;
  form.dataset.bound = "1";
  const adminBox = document.getElementById("user-new-admin");
  const sitesWrap = document.getElementById("user-new-sites-wrap");
  const pwEl = document.getElementById("user-new-password");
  const mustChangeBox = document.getElementById("user-new-must-change");
  adminBox.addEventListener("change", () => { sitesWrap.hidden = adminBox.checked; });
  document.getElementById("user-new-generate").addEventListener("click", () => fillGeneratedPassword(pwEl, document.getElementById("users-error")));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("users-error");
    errEl.textContent = "";
    const username = document.getElementById("user-new-username").value.trim();
    const password = pwEl.value;
    const is_admin = adminBox.checked;
    const sites = is_admin ? [] : pickedSlugs("user-new-sites");
    const must_change_password = mustChangeBox.checked;
    const body = { username, password, is_admin, sites, must_change_password };
    const confirm_password = confirmPasswordPrompt(is_admin
      ? `Create administrator "${username}" with access to everything?`
      : `Create site user "${username}"?`);
    if (!confirm_password) return;
    body.confirm_password = confirm_password;
    try {
      await api("/users", { method: "POST", body: JSON.stringify(body) });
      form.reset();
      mustChangeBox.checked = true;
      sitesWrap.hidden = false;
      showCredentialsModal({ title: "Account created", username: username.toLowerCase(), password, signInUrl: adminSignInUrl(), mustChange: must_change_password });
      loadUsers();
    } catch (e) { errEl.textContent = e.message; }
  });
}

// Settings page tabs — Access / MCP / OAuth / Security / Backup / CMS Library.
// Bound once; the buttons live in the static view so this is idempotent.
// --- Default landing page (Settings → Landing Page) ---
// Mirrors /_admin/api/settings/default-site: target is "" (admin sign-in),
// a site slug, or an absolute http(s) URL; footer toggles the admin bar.
function landingModeFor(target) {
  if (!target) return "admin";
  return /^https?:\/\//i.test(target) ? "url" : "site";
}

function syncLandingRows() {
  const mode = document.getElementById("landing-mode").value;
  document.getElementById("landing-site-row").hidden = mode !== "site";
  document.getElementById("landing-url-row").hidden = mode !== "url";
  document.getElementById("landing-footer-row").hidden = mode !== "site";
}

function bindLandingForm() {
  const form = document.getElementById("landing-form");
  if (!form) return;
  document.getElementById("landing-mode").addEventListener("change", syncLandingRows);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("landing-error");
    const successEl = document.getElementById("landing-success");
    errEl.textContent = "";
    successEl.textContent = "";
    const mode = document.getElementById("landing-mode").value;
    let target = "";
    if (mode === "site") target = document.getElementById("landing-site").value;
    else if (mode === "url") target = document.getElementById("landing-url").value.trim();
    if (mode !== "admin" && !target) {
      errEl.textContent = mode === "site" ? "Pick a site" : "Enter a URL";
      return;
    }
    try {
      await api("/settings/default-site", {
        method: "POST",
        body: JSON.stringify({ target, footer: document.getElementById("landing-footer").checked }),
      });
      successEl.textContent = "Landing page saved";
    } catch (err) { errEl.textContent = err.message; }
  });
}

async function loadLandingSettings() {
  const modeEl = document.getElementById("landing-mode");
  if (!modeEl) return;
  try {
    const [config, { sites }] = await Promise.all([api("/settings/default-site"), api("/sites")]);
    const siteEl = document.getElementById("landing-site");
    siteEl.innerHTML = sites.map(s => `<option value="${esc(s.slug)}">${esc(s.name)} (/${esc(s.slug)}/)</option>`).join("");
    const mode = landingModeFor(config.target);
    modeEl.value = mode;
    if (mode === "site") siteEl.value = config.target;
    if (mode === "url") document.getElementById("landing-url").value = config.target;
    document.getElementById("landing-footer").checked = config.footer !== false;
    syncLandingRows();
  } catch (_) {}
}

function bindSettingsTabs() {
  const tabs = document.querySelectorAll("#view-settings .settings-tab[data-settings-tab]");
  if (!tabs.length || tabs[0].dataset.bound) return;
  const panels = document.querySelectorAll("#view-settings .settings-page-panel");
  tabs.forEach(tab => {
    tab.dataset.bound = "1";
    tab.addEventListener("click", () => selectSettingsTab(tab.dataset.settingsTab));
  });
  void panels;
}

// --- CMS Library editor ---
// Shows the JS + CSS served at /_cms/<file>. Stored in SQLite (cms_lib_files),
// shared across every CMS-enabled site. Each file has its own version+etag
// so edits propagate to browsers on the next request without forcing a reload.
const cmsLibState = {
  files: {},          // path -> last-loaded file record
  current: "cms.js",
  dirty: false,
};

async function loadCmsLibEditor() {
  const editor = document.getElementById("cms-lib-content");
  if (!editor) return;
  try {
    const { files } = await api("/cms-lib");
    cmsLibState.files = {};
    for (const f of files) cmsLibState.files[f.path] = f;
    await selectCmsLibFile(cmsLibState.current);
    bindCmsLibHandlers();
  } catch (e) {
    const err = document.getElementById("cms-lib-error");
    if (err) err.textContent = e.message || "Failed to load CMS library";
  }
}

async function selectCmsLibFile(path) {
  cmsLibState.current = path;
  document.getElementById("cms-lib-file").value = path;
  document.getElementById("cms-lib-error").textContent = "";
  document.getElementById("cms-lib-success").textContent = "";
  try {
    const file = await api("/cms-lib/" + encodeURIComponent(path));
    cmsLibState.files[path] = file;
    document.getElementById("cms-lib-content").value = file.content;
    cmsLibState.dirty = false;
    renderCmsLibMeta(file);
  } catch (e) {
    document.getElementById("cms-lib-error").textContent = e.message;
  }
}

function renderCmsLibMeta(file) {
  const meta = document.getElementById("cms-lib-meta");
  if (!meta) return;
  const dirty = cmsLibState.dirty ? ' · <span style="color:var(--warning,#b07000)">unsaved changes</span>' : "";
  meta.innerHTML = `version <code>${esc(file.version)}</code> · ${file.size.toLocaleString()} bytes · updated ${esc(file.updated_at)}${dirty}`;
}

function bindCmsLibHandlers() {
  const editor = document.getElementById("cms-lib-content");
  const fileSelect = document.getElementById("cms-lib-file");
  if (!editor || editor.dataset.bound) return;
  editor.dataset.bound = "1";

  editor.addEventListener("input", () => {
    cmsLibState.dirty = true;
    const current = cmsLibState.files[cmsLibState.current];
    if (current) renderCmsLibMeta(current);
  });

  fileSelect.addEventListener("change", async () => {
    if (cmsLibState.dirty && !confirm("Discard unsaved changes?")) {
      fileSelect.value = cmsLibState.current;
      return;
    }
    await selectCmsLibFile(fileSelect.value);
  });

  document.getElementById("cms-lib-discard-btn").addEventListener("click", async () => {
    if (!cmsLibState.dirty) return;
    if (!confirm("Discard unsaved changes?")) return;
    await selectCmsLibFile(cmsLibState.current);
  });

  document.getElementById("cms-lib-save-btn").addEventListener("click", async () => {
    const path = cmsLibState.current;
    const content = editor.value;
    const err = document.getElementById("cms-lib-error");
    const ok = document.getElementById("cms-lib-success");
    err.textContent = "";
    ok.textContent = "";
    try {
      const file = await api("/cms-lib/" + encodeURIComponent(path), {
        method: "PUT",
        body: JSON.stringify({ content }),
      });
      cmsLibState.files[path] = file;
      cmsLibState.dirty = false;
      renderCmsLibMeta(file);
      ok.textContent = `Saved ${path} (${file.size.toLocaleString()} bytes)`;
    } catch (e) {
      err.textContent = e.message;
    }
  });

  document.getElementById("cms-lib-reset-btn").addEventListener("click", async () => {
    const path = cmsLibState.current;
    if (!confirm(`Reset ${path} to the bundled default? Any edits to ${path} will be lost.`)) return;
    const err = document.getElementById("cms-lib-error");
    const ok = document.getElementById("cms-lib-success");
    err.textContent = "";
    ok.textContent = "";
    try {
      await api("/cms-lib/reset", { method: "POST", body: JSON.stringify({ path }) });
      await selectCmsLibFile(path);
      ok.textContent = `Reset ${path} to bundled default.`;
    } catch (e) {
      err.textContent = e.message;
    }
  });
}

// --- Country allow-list picker ---
//
// The server owns the code→name list (/settings/countries/list) and validates
// what's saved, so the picker is purely a convenience: search by name or code,
// click to add, ✕ to remove, plus quick-add chips built from the countries
// that actually visited in the last 7 days. State lives in `countryState`.
const countryState = {
  all: [],            // [{code, name}]
  byCode: new Map(),
  selected: [],       // codes
  loaded: false,
};

function flagEmoji(code) {
  if (!/^[A-Z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...code.split("").map(c => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function countryLabel(code) {
  const entry = countryState.byCode.get(code);
  const name = entry ? entry.name : countryName(code);
  return `${flagEmoji(code)} ${name} (${code})`.trim();
}

async function loadCountryPicker() {
  try {
    if (!countryState.loaded) {
      const { countries } = await api("/settings/countries/list");
      countryState.all = countries || [];
      countryState.byCode = new Map(countryState.all.map(c => [c.code, c]));
      countryState.loaded = true;
    }
    const data = await api("/settings/countries");
    countryState.selected = data.countries || [];
    renderCountryChips();
    loadRecentVisitorCountries();
  } catch (e) {
    const errEl = document.getElementById("country-error");
    if (errEl) errEl.textContent = e.message;
  }
}

function renderCountryChips() {
  const box = document.getElementById("country-chips");
  if (!box) return;
  if (!countryState.selected.length) {
    box.innerHTML = '<span class="text-sm text-muted" id="country-chips-empty">All countries allowed</span>';
    return;
  }
  const sorted = [...countryState.selected].sort((a, b) => countryLabel(a).localeCompare(countryLabel(b)));
  box.innerHTML = sorted.map(code => `
    <span class="chip" data-code="${esc(code)}">
      <span>${esc(countryLabel(code))}</span>
      <button type="button" class="chip-remove" title="Remove ${esc(code)}" aria-label="Remove ${esc(code)}">✕</button>
    </span>`).join("");
  box.querySelectorAll(".chip-remove").forEach(btn => {
    btn.addEventListener("click", () => {
      const code = btn.closest(".chip").dataset.code;
      countryState.selected = countryState.selected.filter(c => c !== code);
      renderCountryChips();
      renderRecentVisitorCountries();
    });
  });
}

function addCountry(code) {
  if (!countryState.byCode.has(code)) return;
  if (!countryState.selected.includes(code)) countryState.selected.push(code);
  renderCountryChips();
  renderRecentVisitorCountries();
}

let recentVisitorCountries = [];
async function loadRecentVisitorCountries() {
  try {
    recentVisitorCountries = await api("/analytics/countries?hours=168");
  } catch (_) { recentVisitorCountries = []; }
  renderRecentVisitorCountries();
}

function renderRecentVisitorCountries() {
  const el = document.getElementById("country-recent");
  if (!el) return;
  const candidates = recentVisitorCountries
    .filter(r => r.country && countryState.byCode.has(r.country) && !countryState.selected.includes(r.country))
    .slice(0, 12);
  if (!candidates.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<span class="text-muted">Visitors in the last 7 days — click to allow:</span>
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${candidates.map(r => `
      <button type="button" class="chip chip-add" data-code="${esc(r.country)}" title="${fmt(r.hits)} requests">${esc(countryLabel(r.country))} <span class="text-muted">· ${fmt(r.hits)}</span></button>`).join("")}
    </div>`;
  el.querySelectorAll(".chip-add").forEach(btn => btn.addEventListener("click", () => addCountry(btn.dataset.code)));
}

function bindCountryPicker() {
  const form = document.getElementById("country-form");
  const search = document.getElementById("country-search");
  const suggest = document.getElementById("country-suggest");
  if (!form || form.dataset.bound) return;
  form.dataset.bound = "1";

  let highlighted = -1;
  let matches = [];

  const closeSuggest = () => { suggest.hidden = true; suggest.innerHTML = ""; highlighted = -1; matches = []; };

  const renderSuggest = () => {
    const q = search.value.trim().toLowerCase();
    if (!q) { closeSuggest(); return; }
    matches = countryState.all
      .filter(c => !countryState.selected.includes(c.code))
      .filter(c => c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q || c.code.toLowerCase().startsWith(q))
      .sort((a, b) => {
        // Exact code, then name-prefix, then substring.
        const score = c => c.code.toLowerCase() === q ? 0 : c.name.toLowerCase().startsWith(q) ? 1 : 2;
        return score(a) - score(b) || a.name.localeCompare(b.name);
      })
      .slice(0, 8);
    if (!matches.length) {
      suggest.innerHTML = '<div class="country-suggest-item text-muted">No matching country</div>';
      suggest.hidden = false;
      return;
    }
    highlighted = 0;
    suggest.innerHTML = matches.map((c, i) => `
      <button type="button" class="country-suggest-item ${i === highlighted ? "active" : ""}" data-code="${esc(c.code)}">
        ${esc(flagEmoji(c.code))} ${esc(c.name)} <span class="text-muted">${esc(c.code)}</span>
      </button>`).join("");
    suggest.hidden = false;
    suggest.querySelectorAll("[data-code]").forEach(btn => {
      btn.addEventListener("mousedown", (e) => { e.preventDefault(); pick(btn.dataset.code); });
    });
  };

  const pick = (code) => {
    addCountry(code);
    search.value = "";
    closeSuggest();
    search.focus();
  };

  search.addEventListener("input", renderSuggest);
  search.addEventListener("focus", renderSuggest);
  search.addEventListener("blur", () => setTimeout(closeSuggest, 120));
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeSuggest(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!matches.length) return;
      e.preventDefault();
      highlighted = (highlighted + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      suggest.querySelectorAll(".country-suggest-item").forEach((el, i) => el.classList.toggle("active", i === highlighted));
      return;
    }
    if (e.key === "Enter" || e.keyCode === 13) {
      e.preventDefault(); // never submit the form from the search box
      if (matches.length && highlighted >= 0) pick(matches[highlighted].code);
      return;
    }
    if (e.key === "Backspace" && !search.value && countryState.selected.length) {
      // Backspace in an empty box removes the last chip, like a tag input.
      countryState.selected.pop();
      renderCountryChips();
      renderRecentVisitorCountries();
    }
  });

  document.getElementById("country-clear").addEventListener("click", () => {
    countryState.selected = [];
    renderCountryChips();
    renderRecentVisitorCountries();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("country-error");
    const successEl = document.getElementById("country-success");
    errEl.textContent = "";
    successEl.textContent = "";
    try {
      const res = await api("/settings/countries", {
        method: "POST",
        body: JSON.stringify({ countries: countryState.selected }),
      });
      countryState.selected = res.countries || [];
      renderCountryChips();
      successEl.textContent = countryState.selected.length
        ? `Saved. Only visitors from ${countryState.selected.map(countryLabel).join(", ")} can reach your sites.`
        : "Saved. All countries allowed.";
    } catch (err) { errEl.textContent = err.message; }
  });
}

// --- Admin hostname (origin isolation) ---
function originForHost(hostPort) {
  const h = hostPort.replace(/:\d+$/, "");
  const local = h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
  return `${local ? "http" : "https"}://${hostPort}`;
}

let originSettings = null;
async function loadOriginSettings() {
  try { originSettings = await api("/settings/origin"); } catch (_) { return; }
  const c = originSettings;
  const status = document.getElementById("origin-status");
  document.getElementById("origin-admin-host").value = c.admin_host || "";
  document.getElementById("origin-sites-host").value = c.sites_host || (c.current_host !== c.admin_host ? c.current_host : "");
  document.getElementById("origin-off").hidden = !c.admin_host;
  status.innerHTML = c.admin_host
    ? `<span class="chip-access" style="margin:0">On</span> Admin panel only on <strong>${esc(c.admin_host)}</strong>; sites on <strong>${esc(c.sites_host || "")}</strong>.`
    : `<span class="chip-blocked" style="margin:0">Off</span> The admin panel is reachable on every hostname that reaches this server, alongside your sites.`;
}

async function submitOrigin(turnOff) {
  const errEl = document.getElementById("origin-error");
  const okEl = document.getElementById("origin-success");
  errEl.textContent = ""; okEl.textContent = "";
  const password = document.getElementById("origin-password").value;
  if (!password) { errEl.textContent = "Enter your password to confirm"; return; }
  const adminHost = turnOff ? "" : document.getElementById("origin-admin-host").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const sitesHost = turnOff ? "" : document.getElementById("origin-sites-host").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!turnOff) {
    if (!adminHost) { errEl.textContent = "Enter the admin hostname"; return; }
    if (!confirm(`Move the admin panel to ${originForHost(adminHost)}?\n\nHoster first checks that ${adminHost} reaches this server. You'll sign in again there; sites stay on ${sitesHost || "this hostname"}.`)) return;
  } else if (!confirm("Turn off the dedicated admin hostname? The admin panel will be reachable alongside your sites again.")) {
    return;
  }
  const send = (force) => api("/settings/origin", { method: "POST", body: JSON.stringify({ admin_host: adminHost || null, sites_host: sitesHost || null, confirm_password: password, force }) });
  try {
    let r;
    try {
      r = await send(false);
    } catch (err) {
      // The server couldn't reach the new hostname itself (common when it
      // can't loop back through Cloudflare). Offer to switch anyway.
      if (!/^Not switched/.test(err.message)) throw err;
      if (!confirm(`${err.message}\n\nSwitch anyway? Only do this if ${originForHost(adminHost)}/_hoster/instance opens in your browser. If the new hostname doesn't work, undo it from the server shell with "hoster admin-host --clear", or reach the panel through an SSH tunnel to localhost.`)) {
        errEl.textContent = err.message;
        return;
      }
      r = await send(true);
    }
    document.getElementById("origin-password").value = "";
    if (r.admin_origin && location.host !== r.admin_host) {
      okEl.textContent = `Switched. Taking you to ${r.admin_origin}/_admin …`;
      setTimeout(() => { location.href = `${r.admin_origin}/_admin/`; }, 1200);
      return;
    }
    okEl.textContent = r.admin_host ? "Saved." : "Turned off.";
    sitesBase = r.sites_origin || "";
    loadOriginSettings();
  } catch (err) { errEl.textContent = err.message; }
}

function fillShieldForm(c) {
  document.getElementById("shield-traps").checked = c.traps_enabled;
  document.getElementById("shield-trap-threshold").value = c.trap_threshold;
  document.getElementById("shield-trap-hours").value = c.trap_block_hours;
  document.getElementById("shield-notfound").checked = c.notfound_enabled;
  document.getElementById("shield-nf-threshold").value = c.notfound_threshold;
  document.getElementById("shield-nf-window").value = c.notfound_window_minutes;
  document.getElementById("shield-nf-hours").value = c.notfound_block_hours;
  document.getElementById("shield-rate").checked = c.rate_limit_enabled;
  document.getElementById("shield-rate-limit").value = c.rate_limit_per_minute;
  document.getElementById("shield-allowlist").value = (c.allowlist || []).join("\n");
}

// Block an IP straight from the Logs page.
async function blockIpFromLogs(ip) {
  if (!confirm(`Block ${ip} from every hosted site for 24 hours?\n\nUnblock it any time under Settings → Security.`)) return;
  try {
    await api("/settings/blocked-ips", { method: "POST", body: JSON.stringify({ ip, hours: 24, reason: "Blocked from the Logs page" }) });
    loadLogs();
  } catch (err) { alert(err.message); }
}

async function loadBlockedIps() {
  const el = document.getElementById("blocked-ips-list");
  if (!el) return;
  try {
    const { ips } = await api("/settings/blocked-ips");
    if (!ips.length) {
      el.innerHTML = '<p class="text-sm text-muted">No blocked IPs</p>';
      return;
    }
    el.innerHTML = `<h4 style="margin:0 0 8px;font-size:0.85rem;color:var(--text-muted)">Currently Blocked IPs</h4>
      <ul class="ranked-list">${ips.map(ip => `
        <li class="ranked-item">
          <div style="flex:1;min-width:0">
            <span class="label text-mono">${esc(ip.ip)}</span>
            <span class="text-sm text-muted">${esc(ip.reason || "")}</span>
            ${ip.expires_at ? `<span class="text-sm text-muted">expires ${ip.expires_at.replace("T", " ").substring(0, 16)}</span>` : '<span class="text-sm text-muted">permanent</span>'}
          </div>
          <button class="btn btn-sm" onclick="unblockIp(${ip.id})" title="Unblock">Unblock</button>
        </li>`).join("")}
      </ul>`;
  } catch (_) {
    el.innerHTML = '';
  }
}

async function unblockIp(id) {
  try {
    await api(`/settings/blocked-ips/${id}`, { method: "DELETE" });
    loadBlockedIps();
  } catch (err) { console.error(err); }
}

/* ============================================
   Passkeys (WebAuthn)
   ============================================

   Hand-rolled encoding rather than @simplewebauthn/browser: the admin panel
   ships as three static files with no bundler, and the wire format is only a
   handful of base64url conversions.

   A passkey is bound to the hostname it was created on, so the settings list
   is grouped by host and the login button only appears where a credential for
   that exact host exists. */

function passkeySupportedByBrowser() {
  return typeof window.PublicKeyCredential !== "undefined" &&
    !!(navigator.credentials && navigator.credentials.create);
}

function applyPasskeyLoginVisibility() {
  const block = document.getElementById("login-passkey-block");
  if (block) block.hidden = !passkeyLoginAvailable;
}

function b64uToBuf(value) {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function bufToB64u(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// The server speaks the JSON WebAuthn dialect (base64url strings); the browser
// API wants ArrayBuffers. These four functions are the translation layer.
function decodeCreationOptions(options) {
  return {
    ...options,
    challenge: b64uToBuf(options.challenge),
    user: { ...options.user, id: b64uToBuf(options.user.id) },
    excludeCredentials: (options.excludeCredentials || []).map(c => ({
      ...c, id: b64uToBuf(c.id),
    })),
  };
}

function decodeRequestOptions(options) {
  return {
    ...options,
    challenge: b64uToBuf(options.challenge),
    allowCredentials: (options.allowCredentials || []).map(c => ({
      ...c, id: b64uToBuf(c.id),
    })),
  };
}

function encodeAttestation(credential) {
  const r = credential.response;
  return {
    id: credential.id,
    rawId: bufToB64u(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      attestationObject: bufToB64u(r.attestationObject),
      transports: typeof r.getTransports === "function" ? r.getTransports() : [],
    },
  };
}

function encodeAssertion(credential) {
  const r = credential.response;
  return {
    id: credential.id,
    rawId: bufToB64u(credential.rawId),
    type: credential.type,
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      authenticatorData: bufToB64u(r.authenticatorData),
      signature: bufToB64u(r.signature),
      userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined,
    },
  };
}

async function loadPasskeySettings() {
  const container = document.getElementById("passkey-settings");
  if (!container) return;

  if (!passkeySupportedByBrowser()) {
    container.innerHTML = '<p class="text-sm text-muted">This browser does not support passkeys.</p>';
    return;
  }

  let data;
  try {
    data = await api("/webauthn/credentials");
  } catch (err) {
    container.innerHTML = `<div class="form-error">${esc(err.message)}</div>`;
    return;
  }

  const list = data.credentials.length
    ? `<ul class="ranked-list">${data.credentials.map(c => `
        <li class="ranked-item">
          <div style="flex:1;min-width:0">
            <span class="label">${esc(c.label)}</span>
            <span class="text-sm text-muted">${esc(c.rp_id)}${c.current_host ? " · this address" : ""} · added ${timeAgo(c.created_at)}${c.last_used ? " · last used " + timeAgo(c.last_used) : " · never used"}</span>
          </div>
          <button class="btn btn-sm btn-danger" data-passkey-remove="${c.id}">Remove</button>
        </li>`).join("")}
      </ul>`
    : '<p class="text-sm text-muted">No passkeys registered yet.</p>';

  // Registration needs a WebAuthn-capable origin. Say so plainly rather than
  // offering a button that can only fail — this is the LAN-over-HTTP case.
  const addForm = data.supported
    ? `<form id="passkey-add-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px">
         <input type="text" id="passkey-label" placeholder="Name (e.g. MacBook Touch ID)" maxlength="60" autocomplete="off" style="flex:1;min-width:160px">
         <input type="password" id="passkey-password" placeholder="Your password" autocomplete="current-password" required style="flex:1;min-width:160px">
         <button type="submit" class="btn btn-sm btn-primary">Add Passkey</button>
       </form>
       <p class="text-sm text-muted" style="margin-top:6px">Will be registered for <strong>${esc(data.rp_id)}</strong>.</p>`
    : '<p class="text-sm text-muted" style="margin-top:12px">Passkeys can only be added over HTTPS (or on localhost). Reach this panel through your domain to register one.</p>';

  container.innerHTML = list + addForm + '<div class="form-error" id="passkey-error" style="margin-top:8px"></div>';

  container.querySelectorAll("[data-passkey-remove]").forEach(btn => {
    btn.addEventListener("click", () => removePasskey(parseInt(btn.dataset.passkeyRemove)));
  });

  const form = document.getElementById("passkey-add-form");
  if (form) form.addEventListener("submit", addPasskey);
}

async function addPasskey(e) {
  e.preventDefault();
  const errEl = document.getElementById("passkey-error");
  const label = document.getElementById("passkey-label").value;
  const passwordEl = document.getElementById("passkey-password");
  errEl.textContent = "";
  try {
    const options = await api("/webauthn/register/options", {
      method: "POST",
      body: JSON.stringify({ password: passwordEl.value }),
    });
    passwordEl.value = "";
    const credential = await navigator.credentials.create({
      publicKey: decodeCreationOptions(options),
    });
    if (!credential) throw new Error("Registration cancelled");
    await api("/webauthn/register/verify", {
      method: "POST",
      body: JSON.stringify({ response: encodeAttestation(credential), label }),
    });
    passkeyLoginAvailable = passkeySupportedByBrowser();
    applyPasskeyLoginVisibility();
    loadPasskeySettings();
  } catch (err) {
    if (err.name === "InvalidStateError") {
      errEl.textContent = "That device already has a passkey for this address.";
    } else if (err.name !== "NotAllowedError") {
      errEl.textContent = err.message;
    }
  }
}

async function removePasskey(id) {
  const errEl = document.getElementById("passkey-error");
  const password = prompt("Enter your password to remove this passkey:");
  if (!password) return;
  errEl.textContent = "";
  try {
    await api(`/webauthn/credentials/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ password }),
    });
    loadPasskeySettings();
  } catch (err) { errEl.textContent = err.message; }
}

async function loadTotpSettings() {
  const container = document.getElementById("totp-settings");
  if (!container) return;
  try {
    const status = await api("/totp/status");
    if (status.enabled) {
      container.innerHTML = `
        <p style="margin-bottom:12px;color:var(--success);font-weight:500">2FA is enabled</p>
        <p class="text-sm text-muted" style="margin-bottom:12px">Recovery codes remaining: <strong>${status.recovery_codes_remaining}</strong></p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" id="totp-regen-recovery">Regenerate Recovery Codes</button>
          <button class="btn btn-sm btn-danger" id="totp-disable-btn">Disable 2FA</button>
        </div>
        <div class="form-error" id="totp-settings-error" style="margin-top:8px"></div>
      `;
      document.getElementById("totp-disable-btn").addEventListener("click", async () => {
        const password = prompt("Enter your password to disable 2FA:");
        if (!password) return;
        const errEl = document.getElementById("totp-settings-error");
        errEl.textContent = "";
        try {
          await api("/totp/disable", {
            method: "POST",
            body: JSON.stringify({ password }),
          });
          loadTotpSettings();
        } catch (err) { errEl.textContent = err.message; }
      });
      document.getElementById("totp-regen-recovery").addEventListener("click", async () => {
        const password = prompt("Enter your password to regenerate recovery codes:");
        if (!password) return;
        const errEl = document.getElementById("totp-settings-error");
        errEl.textContent = "";
        try {
          const data = await api("/totp/recovery-codes", {
            method: "POST",
            body: JSON.stringify({ password }),
          });
          showRecoveryCodes(data.recovery_codes);
          loadTotpSettings();
        } catch (err) { errEl.textContent = err.message; }
      });
    } else {
      container.innerHTML = `
        <p class="text-sm text-muted" style="margin-bottom:12px">Add an extra layer of security by requiring a code from an authenticator app (like Authy, Google Authenticator, or 1Password) when you sign in.</p>
        <button class="btn btn-primary btn-sm" id="totp-setup-btn">Enable 2FA</button>
      `;
      document.getElementById("totp-setup-btn").addEventListener("click", startTotpSetup);
    }
  } catch (_) {}
}

async function startTotpSetup() {
  try {
    const data = await api("/totp/setup", { method: "POST" });
    const modal = document.createElement("div");
    modal.className = "modal totp-setup-modal";
    modal.innerHTML = `
      <div class="modal-backdrop"></div>
      <div class="modal-content" style="max-width:420px">
        <h2>Set Up 2FA</h2>
        <p class="text-sm text-muted" style="margin-bottom:16px">Scan this QR code with your authenticator app, then enter the 6-digit code to confirm.</p>
        <div style="text-align:center;margin-bottom:16px">
          <img src="${data.qr}" alt="QR Code" style="width:200px;height:200px;image-rendering:pixelated;border-radius:8px">
        </div>
        <p class="text-sm text-muted" style="margin-bottom:4px">Or enter this key manually:</p>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:8px 12px;font-family:monospace;font-size:0.85rem;word-break:break-all;margin-bottom:16px;user-select:all;text-align:center;letter-spacing:0.1em">${data.secret}</div>
        <form id="totp-confirm-form">
          <input type="text" id="totp-confirm-code" placeholder="000000" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]*" maxlength="6" required style="text-align:center;font-size:1.3rem;letter-spacing:0.3em;font-family:monospace">
          <div class="modal-actions" style="margin-top:12px">
            <button type="button" class="btn btn-ghost close-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">Verify & Enable</button>
          </div>
          <div class="form-error" id="totp-confirm-error" style="margin-top:8px"></div>
        </form>
      </div>
    `;
    document.body.appendChild(modal);
    modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
    modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());
    modal.querySelector("#totp-confirm-code").focus();

    modal.querySelector("#totp-confirm-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = document.getElementById("totp-confirm-code").value;
      const errEl = document.getElementById("totp-confirm-error");
      errEl.textContent = "";
      try {
        const result = await api("/totp/confirm", {
          method: "POST",
          body: JSON.stringify({ code }),
        });
        modal.remove();
        showRecoveryCodes(result.recovery_codes);
        loadTotpSettings();
      } catch (err) { errEl.textContent = err.message; }
    });
  } catch (err) { alert(err.message); }
}

function showRecoveryCodes(codes) {
  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:420px">
      <h2>Recovery Codes</h2>
      <p class="text-sm" style="margin-bottom:12px;color:var(--danger);font-weight:500">Save these codes in a safe place. Each code can only be used once.</p>
      <p class="text-sm text-muted" style="margin-bottom:16px">If you lose access to your authenticator app, you can use one of these codes to sign in.</p>
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:16px;font-family:monospace;font-size:0.95rem;margin-bottom:16px;column-count:2;column-gap:16px;line-height:2">${codes.map(c => `<div>${c}</div>`).join("")}</div>
      <div class="modal-actions" style="gap:8px">
        <button class="btn btn-sm" id="recovery-copy-btn">Copy Codes</button>
        <button class="btn btn-primary close-modal">I've Saved These</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());
  modal.querySelector("#recovery-copy-btn").addEventListener("click", () => {
    navigator.clipboard.writeText(codes.join("\n"));
    modal.querySelector("#recovery-copy-btn").textContent = "Copied!";
  });
}

async function loadMcpTokens() {
  const container = document.getElementById("mcp-token-list");
  if (!container) return;
  try {
    const [{ tokens }, { sites }] = await Promise.all([
      api("/mcp/tokens"),
      api("/sites"),
    ]);
    const mcpSites = sites.filter(s => s.mcp_enabled);

    let html = "";
    if (tokens.length) {
      html += `<table style="width:100%;font-size:0.85rem;margin-bottom:12px">
        <thead><tr><th style="text-align:left">Label</th><th style="text-align:left">Scope</th><th style="text-align:left">Expires</th><th></th></tr></thead>
        <tbody>`;
      for (const t of tokens) {
        const scopeText = t.site_slug ? esc(t.site_slug) : "All sites";
        const expiresText = t.expired ? '<span style="color:var(--danger)">Expired</span>' : timeUntil(t.expires_at);
        html += `<tr>
          <td>${esc(t.label)}</td>
          <td><code>${scopeText}</code></td>
          <td>${expiresText}</td>
          <td style="text-align:right;white-space:nowrap">
            <button class="btn btn-sm" data-setup-token="${t.id}">Setup</button>
            <button class="btn btn-sm btn-danger" data-delete-token="${t.id}">Revoke</button>
          </td>
        </tr>`;
      }
      html += "</tbody></table>";
    } else {
      html += `<p class="text-muted" style="margin-bottom:12px">No tokens. Generate one to enable MCP access.</p>`;
    }

    // Generate form
    html += `<div style="border-top:1px solid var(--border);padding-top:12px;margin-top:4px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">
        <label style="flex:1;min-width:120px;margin:0">
          <small>Label</small>
          <input type="text" id="mcp-token-label" placeholder="e.g. Claude Code" style="margin:0">
        </label>
        <label style="min-width:120px;margin:0">
          <small>Scope</small>
          <select id="mcp-token-scope" style="margin:0">
            <option value="">All MCP sites</option>
            ${mcpSites.map(s => `<option value="${esc(s.slug)}">${esc(s.name)}</option>`).join("")}
          </select>
        </label>
        <label style="min-width:100px;margin:0">
          <small>Expires</small>
          <select id="mcp-token-expires" style="margin:0">
            <option value="30">30 days</option>
            <option value="90" selected>90 days</option>
            <option value="365">1 year</option>
            <option value="">Never</option>
          </select>
        </label>
        <button class="btn btn-primary btn-sm" id="mcp-generate-btn" style="height:38px">Generate</button>
      </div>
    </div>`;

    container.innerHTML = html;

    // Bind delete buttons
    container.querySelectorAll("[data-delete-token]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!confirm("Revoke this token? It will immediately stop working.")) return;
        await api(`/mcp/tokens/${btn.dataset.deleteToken}`, { method: "DELETE" });
        loadMcpTokens();
      });
    });

    // Bind setup buttons
    container.querySelectorAll("[data-setup-token]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tokenId = btn.dataset.setupToken;
        const tokenData = tokens.find(t => String(t.id) === tokenId);
        showMcpSetup(tokenData?.label);
      });
    });

    // Bind generate button
    document.getElementById("mcp-generate-btn")?.addEventListener("click", async () => {
      const label = document.getElementById("mcp-token-label").value.trim();
      if (!label) { alert("Label is required"); return; }
      const siteSlug = document.getElementById("mcp-token-scope").value || undefined;
      const expiresVal = document.getElementById("mcp-token-expires").value;
      const expiresInDays = expiresVal ? parseInt(expiresVal) : undefined;
      const confirm_password = confirmPasswordPrompt(`Create MCP token "${label}" (${siteSlug ? `site ${siteSlug}` : "every site"})?`);
      if (!confirm_password) return;
      try {
        const { token } = await api("/mcp/tokens", {
          method: "POST",
          body: JSON.stringify({ label, site_slug: siteSlug, expires_in_days: expiresInDays, confirm_password }),
        });
        showMcpToken(token, label);
        loadMcpTokens();
      } catch (err) { alert(err.message); }
    });
  } catch (_) {}
}

// --- Repository API keys (/api/v1), inside Repository Settings → API Keys ---
function bindRepoApiKeys(modal, slug) {
  const listEl = modal.querySelector("#settings-apikeys-list");
  const errEl = modal.querySelector("#settings-apikey-error");
  const render = async () => {
    try {
      const { keys } = await api(`/sites/${slug}/api-keys`);
      if (!keys.length) { listEl.innerHTML = '<span class="text-muted">No keys yet.</span>'; return; }
      listEl.innerHTML = `<table style="width:100%;font-size:0.85rem">
        <thead><tr><th style="text-align:left">Label</th><th style="text-align:left">Expires</th><th style="text-align:left">Last used</th><th></th></tr></thead><tbody>
        ${keys.map(k => {
          const status = k.status === "revoked" ? '<span style="color:var(--danger)">Revoked</span>'
            : k.status === "expired" ? '<span style="color:var(--danger)">Expired</span>' : timeUntil(k.expires_at);
          return `<tr>
            <td>${esc(k.label)}${k.scopes.includes("share") ? "" : ' <small class="text-muted">(read-only)</small>'}<br><code style="font-size:0.75rem">${esc(k.key_id)}</code></td>
            <td>${status}</td>
            <td>${k.last_used_at ? esc(new Date(k.last_used_at).toLocaleString()) : '<span class="text-muted">Never</span>'}</td>
            <td style="text-align:right;white-space:nowrap">${k.status === "revoked"
              ? `<button type="button" class="btn btn-sm" data-delete-apikey="${k.id}">Remove</button>`
              : `<button type="button" class="btn btn-sm btn-danger" data-revoke-apikey="${k.id}">Revoke</button>`}</td>
          </tr>`;
        }).join("")}</tbody></table>`;
      listEl.querySelectorAll("[data-revoke-apikey]").forEach(btn => btn.addEventListener("click", async () => {
        if (!confirm("Revoke this key? Apps using it get key_revoked immediately.")) return;
        try { await api(`/sites/${slug}/api-keys/${btn.dataset.revokeApikey}/revoke`, { method: "POST" }); } catch (e) { errEl.textContent = e.message; }
        render();
      }));
      listEl.querySelectorAll("[data-delete-apikey]").forEach(btn => btn.addEventListener("click", async () => {
        try { await api(`/sites/${slug}/api-keys/${btn.dataset.deleteApikey}`, { method: "DELETE" }); } catch (e) { errEl.textContent = e.message; }
        render();
      }));
    } catch (e) { listEl.textContent = e.message; }
  };
  render();

  modal.querySelector("#settings-apikey-create").addEventListener("click", async () => {
    errEl.textContent = "";
    const labelEl = modal.querySelector("#settings-apikey-label");
    const label = labelEl.value.trim();
    if (!label) { errEl.textContent = "Label is required"; return; }
    const expiresVal = modal.querySelector("#settings-apikey-expires").value;
    const confirm_password = confirmPasswordPrompt(`Create API key "${label}" for ${slug}?`);
    if (!confirm_password) return;
    try {
      const { key } = await api(`/sites/${slug}/api-keys`, {
        method: "POST",
        body: JSON.stringify({ label, can_share: modal.querySelector("#settings-apikey-share").checked,
          expires_in_days: expiresVal ? parseInt(expiresVal) : null, confirm_password }),
      });
      labelEl.value = "";
      showApiKey(key, label);
      render();
    } catch (e) { errEl.textContent = e.message; }
  });
}

function showApiKey(key, label) {
  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:560px">
      <h2>API key for ${esc(label)}</h2>
      <p style="margin-bottom:12px;color:var(--text-muted)">Copy this key now — it won't be shown again. It works for this repository only. The app sends it as <code>Authorization: Bearer &lt;key&gt;</code> to <code>&lt;Hoster base URL&gt;/api/v1/…</code>.</p>
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-family:monospace;font-size:0.85rem;word-break:break-all;margin-bottom:16px;user-select:all">${esc(key)}</div>
      <div class="modal-actions" style="gap:8px">
        <button class="btn btn-sm" id="apikey-copy">Copy key</button>
        <button class="btn btn-primary btn-sm" id="apikey-close">Done</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector(".modal-backdrop").addEventListener("click", close);
  modal.querySelector("#apikey-close").addEventListener("click", close);
  modal.querySelector("#apikey-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(key); modal.querySelector("#apikey-copy").textContent = "Copied!"; } catch (_) {}
  });
}

function showDelegateShareModal(label, password, connectorUrl) {
  const shareText = `Hi! Here are the details to connect your AI tool to my site:

Connector URL: ${connectorUrl}

When prompted on the consent screen:
  Delegate name: ${label}
  Password: ${password}

Paste the URL into your chat client's "Add MCP server" dialog
(Claude.ai → Settings → Connectors, or equivalent), and use the
delegate name and password above when it asks you to authorize.`;

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:580px">
      <h2>Delegate Created</h2>
      <p class="text-sm text-muted" style="margin-bottom:12px">Copy these instructions and send them to your collaborator. The password won't be shown again.</p>
      <textarea readonly style="width:100%;min-height:200px;font-family:monospace;font-size:0.85rem;padding:10px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);resize:vertical;box-sizing:border-box">${esc(shareText)}</textarea>
      <div class="modal-actions" style="margin-top:12px;gap:8px">
        <button class="btn btn-sm" id="share-copy-btn">Copy Instructions</button>
        <button class="btn btn-ghost close-modal">Done</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());
  modal.querySelector("#share-copy-btn").addEventListener("click", () => {
    navigator.clipboard.writeText(shareText);
    modal.querySelector("#share-copy-btn").textContent = "Copied!";
  });
}

async function loadOauthGrants() {
  const urlsEl = document.getElementById("oauth-site-urls");
  const grantsEl = document.getElementById("oauth-grants");
  const clientsEl = document.getElementById("oauth-clients");
  if (!urlsEl || !grantsEl || !clientsEl) return;

  try {
    const [{ grants }, { clients }, { sites }] = await Promise.all([
      api("/oauth/grants"),
      api("/oauth/clients"),
      api("/sites"),
    ]);
    const mcpSites = sites.filter(s => s.mcp_enabled);
    const origin = window.location.origin;

    // --- Per-site connector URLs (helper for pasting into chat clients) ---
    if (mcpSites.length === 0) {
      urlsEl.innerHTML = '<p class="text-muted text-sm" style="margin:0">No MCP-enabled sites yet. Enable MCP on a site under Sites → Settings.</p>';
    } else {
      urlsEl.innerHTML = `
        <div style="font-size:0.85rem;font-weight:500;margin-bottom:6px">Connector URLs</div>
        <table style="width:100%;font-size:0.85rem">
          <thead><tr><th style="text-align:left">Site</th><th style="text-align:left">Connector URL</th><th></th></tr></thead>
          <tbody>
            ${mcpSites.map(s => `
              <tr>
                <td>${esc(s.name)}</td>
                <td><code style="font-size:0.8rem">${esc(origin)}/_mcp/${esc(s.slug)}</code></td>
                <td style="text-align:right"><button class="btn btn-sm" data-copy-url="${esc(origin)}/_mcp/${esc(s.slug)}">Copy</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
      urlsEl.querySelectorAll("[data-copy-url]").forEach(btn => {
        btn.addEventListener("click", () => {
          navigator.clipboard.writeText(btn.dataset.copyUrl);
          const orig = btn.textContent;
          btn.textContent = "Copied!";
          setTimeout(() => { btn.textContent = orig; }, 1500);
        });
      });
    }

    // --- Active OAuth grants ---
    if (grants.length === 0) {
      grantsEl.innerHTML = '<div style="font-size:0.85rem;font-weight:500;margin-bottom:6px">Active Connections</div><p class="text-muted text-sm" style="margin:0">No active OAuth connections. Connections appear here after a chat client completes the authorize flow.</p>';
    } else {
      let html = `<div style="font-size:0.85rem;font-weight:500;margin-bottom:6px">Active Connections</div>
        <table style="width:100%;font-size:0.85rem">
          <thead><tr><th style="text-align:left">Client</th><th style="text-align:left">Site</th><th style="text-align:left">Authorized by</th><th style="text-align:left">Scopes</th><th style="text-align:left">Issued</th><th></th></tr></thead>
          <tbody>`;
      for (const g of grants) {
        const principalLabel = g.principal === "admin" || !g.principal
          ? '<span class="text-sm text-muted">admin (legacy)</span>'
          : g.principal.startsWith("user:")
            ? `<span class="text-sm">user <code>${esc(g.principal.replace(/^user:/, ""))}</code></span>`
            : `<span class="text-sm">delegate <code>${esc(g.principal.replace(/^delegate:/, ""))}</code></span>`;
        html += `<tr>
          <td>${esc(g.client_name)}${g.client_uri ? ` <a href="${esc(g.client_uri)}" target="_blank" rel="noopener" style="font-size:0.75rem">↗</a>` : ""}</td>
          <td><code>${esc(g.site_slug)}</code></td>
          <td>${principalLabel}</td>
          <td><code style="font-size:0.78rem">${esc(g.scopes)}</code></td>
          <td>${timeAgo(g.issued_at)}</td>
          <td style="text-align:right"><button class="btn btn-sm btn-danger" data-revoke-grant="${g.token_id}">Revoke</button></td>
        </tr>`;
      }
      html += "</tbody></table>";
      grantsEl.innerHTML = html;

      grantsEl.querySelectorAll("[data-revoke-grant]").forEach(btn => {
        btn.addEventListener("click", async () => {
          if (!confirm("Revoke this OAuth connection? The client will need to re-authorize.")) return;
          try {
            await api(`/oauth/grants/${btn.dataset.revokeGrant}`, { method: "DELETE" });
            loadOauthGrants();
          } catch (err) { alert(err.message); }
        });
      });
    }

    // --- Registered clients (collapsed by default) ---
    if (clients.length === 0) {
      clientsEl.innerHTML = "";
    } else {
      let html = `<details style="font-size:0.85rem">
        <summary style="cursor:pointer;font-weight:500;margin-bottom:6px">Registered Clients (${clients.length})</summary>
        <table style="width:100%;font-size:0.85rem;margin-top:6px">
          <thead><tr><th style="text-align:left">Name</th><th style="text-align:left">Client ID</th><th style="text-align:left">Last Used</th><th style="text-align:left">Active Grants</th><th></th></tr></thead>
          <tbody>`;
      for (const c of clients) {
        html += `<tr>
          <td>${esc(c.name)}${c.client_uri ? ` <a href="${esc(c.client_uri)}" target="_blank" rel="noopener" style="font-size:0.75rem">↗</a>` : ""}</td>
          <td><code style="font-size:0.78rem">${esc(c.id.slice(0, 12))}…</code></td>
          <td>${c.last_used_at ? timeAgo(c.last_used_at) : '<span class="text-muted">never</span>'}</td>
          <td>${c.active_grants}</td>
          <td style="text-align:right"><button class="btn btn-sm btn-danger" data-delete-client="${esc(c.id)}">Delete</button></td>
        </tr>`;
      }
      html += "</tbody></table></details>";
      clientsEl.innerHTML = html;

      clientsEl.querySelectorAll("[data-delete-client]").forEach(btn => {
        btn.addEventListener("click", async () => {
          if (!confirm("Delete this client and all its tokens? It will need to re-register before it can connect again.")) return;
          try {
            await api(`/oauth/clients/${btn.dataset.deleteClient}`, { method: "DELETE" });
            loadOauthGrants();
          } catch (err) { alert(err.message); }
        });
      });
    }
  } catch (_) {}
}

async function loadMcpAudit() {
  const container = document.getElementById("mcp-audit-log");
  if (!container) return;
  try {
    const { entries } = await api("/mcp/audit?limit=20");
    if (!entries.length) {
      container.innerHTML = `<p class="text-muted">No MCP activity yet.</p>`;
      return;
    }
    container.innerHTML = `<table style="width:100%;font-size:0.8rem">
      <thead><tr><th style="text-align:left">Time</th><th style="text-align:left">Token</th><th style="text-align:left">Tool</th><th style="text-align:left">Site</th><th style="text-align:left">Path</th><th></th></tr></thead>
      <tbody>${entries.map(e => `<tr>
        <td>${timeAgo(e.created_at)}</td>
        <td>${esc(e.token_label || "—")}</td>
        <td><code>${esc(e.tool)}</code></td>
        <td>${esc(e.site_slug || "—")}</td>
        <td class="truncate" style="max-width:150px" title="${esc(e.path || "")}">${esc(e.path || "—")}</td>
        <td>${e.success ? '<span style="color:var(--success)">OK</span>' : '<span style="color:var(--danger)" title="' + esc(e.error || "") + '">ERR</span>'}</td>
      </tr>`).join("")}</tbody>
    </table>`;
  } catch (_) {}
}

// --- Configuration Backup ---
(function initBackup() {
  let pendingBackupFile = null;

  document.addEventListener("DOMContentLoaded", () => {
    const fileInput = document.getElementById("backup-file");
    const fileDrop = document.getElementById("backup-file-drop");
    const loadBtn = document.getElementById("backup-load-btn");
    const saveBtn = document.getElementById("backup-save-btn");

    if (fileInput) {
      fileInput.addEventListener("change", () => {
        if (fileInput.files.length > 0) {
          pendingBackupFile = fileInput.files[0];
          fileDrop.querySelector("p").innerHTML = `Selected: <strong>${esc(pendingBackupFile.name)}</strong> (${formatBytes(pendingBackupFile.size)})`;
          loadBtn.disabled = false;
        }
      });
    }

    if (saveBtn) saveBtn.addEventListener("click", handleBackupSave);
    if (loadBtn) loadBtn.addEventListener("click", handleBackupLoad);

    const repairBtn = document.getElementById("repair-sites-btn");
    if (repairBtn) repairBtn.addEventListener("click", async () => {
      const resultEl = document.getElementById("repair-result");
      const errEl = document.getElementById("repair-error");
      resultEl.textContent = "";
      errEl.textContent = "";
      repairBtn.disabled = true;
      const original = repairBtn.textContent;
      repairBtn.textContent = "Repairing…";
      try {
        const data = await api("/sites/repair", { method: "POST" });
        const parts = [];
        if (data.repaired.length > 0) {
          parts.push(esc(`Rebuilt _current for ${data.repaired.length} site${data.repaired.length !== 1 ? "s" : ""}: ${data.repaired.join(", ")}`));
        }
        if (data.ok.length > 0 && data.repaired.length === 0) {
          parts.push(esc(`All ${data.ok.length} site${data.ok.length !== 1 ? "s are" : " is"} already healthy.`));
        }
        if (data.warnings.length > 0) {
          parts.push('<strong style="color:var(--danger)">Warnings:</strong>');
          for (const w of data.warnings) parts.push(`• ${esc(w)}`);
        }
        resultEl.innerHTML = parts.join("<br>");
        // Refresh sites list so badges update
        loadSites();
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        repairBtn.disabled = false;
        repairBtn.textContent = original;
      }
    });

    const cancelBtn = document.getElementById("backup-confirm-cancel");
    if (cancelBtn) cancelBtn.addEventListener("click", () => {
      document.getElementById("backup-confirm-modal").hidden = true;
    });

    // Close modal on backdrop click
    const modal = document.getElementById("backup-confirm-modal");
    if (modal) {
      modal.querySelector(".modal-backdrop").addEventListener("click", () => {
        modal.hidden = true;
      });
    }
  });

  async function handleBackupSave() {
    const password = document.getElementById("backup-password").value || "";
    const allVersions = document.getElementById("backup-all-versions").checked;
    const progressEl = document.getElementById("backup-save-progress");
    const fillEl = document.getElementById("backup-save-fill");
    const statusEl = document.getElementById("backup-save-status");
    const saveBtn = document.getElementById("backup-save-btn");
    const errEl = document.getElementById("backup-error");
    const successEl = document.getElementById("backup-success");

    errEl.textContent = "";
    successEl.textContent = "";
    progressEl.hidden = false;
    saveBtn.disabled = true;
    statusEl.textContent = "Preparing backup...";
    fillEl.style.width = "";
    fillEl.style.animation = "progress-indeterminate 1.5s ease-in-out infinite";

    try {
      const headers = { "Content-Type": "application/json" };
      if (csrfToken) headers["X-CSRF-Token"] = csrfToken;

      const res = await fetch(API + "/config/export", {
        method: "POST",
        headers,
        body: JSON.stringify({ password: password || undefined, all_versions: allVersions }),
      });

      if (!res.ok) {
        const data = await res.json();
        if (handleSessionLost(res, "/config/export")) throw new Error("Session ended — please sign in again");
        throw new Error(data.error || "Export failed");
      }

      statusEl.textContent = "Downloading...";
      fillEl.style.animation = "none";
      fillEl.style.width = "80%";

      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") || "";
      const filenameMatch = disposition.match(/filename="(.+?)"/);
      const filename = filenameMatch ? filenameMatch[1] : `hoster-backup-${new Date().toISOString().slice(0, 10)}.hoster`;

      // Trigger download
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      fillEl.style.width = "100%";
      statusEl.textContent = "Done!";
      successEl.textContent = `Backup saved (${formatBytes(blob.size)})`;

      setTimeout(() => { progressEl.hidden = true; }, 2000);
    } catch (err) {
      errEl.textContent = err.message;
      progressEl.hidden = true;
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function handleBackupLoad() {
    if (!pendingBackupFile) return;

    const password = document.getElementById("backup-load-password").value || "";
    const errEl = document.getElementById("backup-error");
    const progressEl = document.getElementById("backup-load-progress");
    const fillEl = document.getElementById("backup-load-fill");
    const statusEl = document.getElementById("backup-load-status");

    errEl.textContent = "";
    progressEl.hidden = false;
    statusEl.textContent = "Reading backup...";
    fillEl.style.width = "";
    fillEl.style.animation = "progress-indeterminate 1.5s ease-in-out infinite";

    try {
      // Preview the backup first
      const previewForm = new FormData();
      previewForm.append("file", pendingBackupFile);
      if (password) previewForm.append("password", password);

      const previewHeaders = {};
      if (csrfToken) previewHeaders["X-CSRF-Token"] = csrfToken;

      const previewRes = await fetch(API + "/config/preview", {
        method: "POST",
        body: previewForm,
        headers: previewHeaders,
      });
      const previewData = await previewRes.json();
      if (!previewRes.ok) throw new Error(previewData.error || "Preview failed");

      progressEl.hidden = true;

      // Show confirmation modal with preview info
      const manifest = previewData.manifest;
      const previewInfo = document.getElementById("backup-preview-info");
      previewInfo.innerHTML = `
        <div style="background:var(--bg-hover);border-radius:var(--radius-sm);padding:12px;font-size:0.85rem">
          <div style="margin-bottom:6px"><strong>Backup date:</strong> ${new Date(manifest.created_at).toLocaleString()}</div>
          <div style="margin-bottom:6px"><strong>Hoster version:</strong> ${esc(manifest.hoster_version)}</div>
          <div style="margin-bottom:6px"><strong>Sites:</strong> ${manifest.site_count}</div>
          <div style="margin-bottom:6px"><strong>Versions:</strong> ${manifest.all_versions ? "All versions" : "Current only"}</div>
          <div><strong>Encrypted:</strong> ${manifest.encrypted ? "Yes" : "No"}</div>
        </div>
      `;

      const modal = document.getElementById("backup-confirm-modal");
      const adminPwInput = document.getElementById("backup-confirm-admin-password");
      const confirmErrEl = document.getElementById("backup-confirm-error");
      adminPwInput.value = "";
      confirmErrEl.textContent = "";
      modal.hidden = false;
      setTimeout(() => adminPwInput.focus(), 50);

      // Wait for confirm or cancel
      const confirmBtn = document.getElementById("backup-confirm-ok");
      const cancelBtn = document.getElementById("backup-confirm-cancel");

      const adminPassword = await new Promise((resolve, reject) => {
        const cleanup = () => {
          confirmBtn.removeEventListener("click", onConfirm);
          cancelBtn.removeEventListener("click", onCancel);
          modal.querySelector(".modal-backdrop").removeEventListener("click", onCancel);
        };
        const onConfirm = () => {
          const pw = adminPwInput.value;
          if (!pw) { confirmErrEl.textContent = "Admin password is required."; return; }
          cleanup();
          modal.hidden = true;
          resolve(pw);
        };
        const onCancel = () => { cleanup(); modal.hidden = true; reject(new Error("Cancelled")); };
        confirmBtn.addEventListener("click", onConfirm);
        cancelBtn.addEventListener("click", onCancel);
        modal.querySelector(".modal-backdrop").addEventListener("click", onCancel);
      });

      // User confirmed — proceed with import
      progressEl.hidden = false;
      statusEl.textContent = "Restoring configuration...";
      fillEl.style.animation = "progress-indeterminate 1.5s ease-in-out infinite";

      const importForm = new FormData();
      importForm.append("file", pendingBackupFile);
      if (password) importForm.append("password", password);
      importForm.append("admin_password", adminPassword);
      importForm.append("confirm", "yes");

      const importHeaders = {};
      if (csrfToken) importHeaders["X-CSRF-Token"] = csrfToken;

      const importRes = await fetch(API + "/config/import", {
        method: "POST",
        body: importForm,
        headers: importHeaders,
      });
      const importData = await importRes.json();
      if (!importRes.ok) { if (handleSessionLost(importRes, "/config/import", importData)) throw new Error("Session ended — please sign in again"); throw new Error(importData.error || "Import failed"); }

      fillEl.style.animation = "none";
      fillEl.style.width = "100%";
      statusEl.textContent = "Done!";

      const m = importData.manifest;
      const successEl = document.getElementById("backup-success");
      const warnings = m.warnings || [];
      const repairedCount = (m.repaired || []).length;

      // Build a multi-line success message: counts on the first line, then
      // a "repaired" note if symlinks had to be rebuilt, then warnings (one
      // per site) so the admin sees broken sites immediately instead of
      // discovering them by clicking around.
      let lines = [`Restored ${m.site_count} site${m.site_count !== 1 ? "s" : ""}.`];
      if (repairedCount > 0) {
        lines.push(`Rebuilt _current symlink for ${repairedCount} site${repairedCount !== 1 ? "s" : ""}.`);
      }
      if (warnings.length > 0) {
        lines.push(`<strong style="color:var(--danger)">${warnings.length} warning${warnings.length !== 1 ? "s" : ""}:</strong>`);
        for (const w of warnings) lines.push(`• ${esc(w)}`);
        lines.push("Reloading in 10 seconds...");
      } else {
        lines.push("Reloading...");
      }
      successEl.innerHTML = lines.join("<br>");

      // Session was cleared during import — give the admin time to read
      // warnings before the page reloads.
      const reloadDelay = warnings.length > 0 ? 10000 : 2000;
      setTimeout(() => { window.location.reload(); }, reloadDelay);

    } catch (err) {
      progressEl.hidden = true;
      if (err.message !== "Cancelled") {
        errEl.textContent = err.message;
      }
    }
  }
})();

function mcpServerName(label) {
  // Convert label to a slug-like name for use as the MCP server identifier
  return (label || "hoster").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "hoster";
}

function getMcpConfigJson(token, label) {
  const origin = window.location.origin;
  const name = mcpServerName(label);
  return JSON.stringify({
    mcpServers: {
      [name]: {
        type: "http",
        url: `${origin}/_mcp`,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  }, null, 2);
}

function getMcpCliCommand(token, label, userScope) {
  const origin = window.location.origin;
  const name = mcpServerName(label);
  const scope = userScope ? " --scope user" : "";
  return `claude mcp add --transport http${scope} ${name} ${origin}/_mcp --header "Authorization: Bearer ${token}"`;
}

function showMcpToken(token, label) {
  const configJson = getMcpConfigJson(token, label);
  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:560px">
      <h2>MCP Token Generated</h2>
      <p style="margin-bottom:12px;color:var(--text-muted)">Copy this token now — it won't be shown again.</p>
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-family:monospace;font-size:0.85rem;word-break:break-all;margin-bottom:16px;user-select:all">${esc(token)}</div>

      <h3 style="font-size:0.9rem;margin-bottom:8px">Option 1: JSON Config</h3>
      <p class="text-sm text-muted" style="margin-bottom:8px">Add to your AI tool's MCP settings (e.g. Claude Code <code>settings.json</code>, Cursor, etc.):</p>
      <pre style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-size:0.8rem;overflow-x:auto;margin-bottom:8px;white-space:pre-wrap">${esc(configJson)}</pre>
      <button class="btn btn-sm" id="mcp-copy-config" style="margin-bottom:16px">Copy JSON</button>

      <h3 style="font-size:0.9rem;margin-bottom:8px">Option 2: Claude Code CLI</h3>
      <fieldset style="border:1px solid var(--border);border-radius:6px;padding:8px 12px;margin-bottom:8px;font-size:0.85rem">
        <legend style="padding:0 6px;font-size:0.8rem;color:var(--text-muted)">Scope</legend>
        <label style="display:flex;align-items:center;gap:6px;margin:4px 0;flex-direction:row">
          <input type="radio" name="mcp-cli-scope" value="local" checked style="width:auto;margin:0">
          <span>This project only <small style="display:inline;margin:0;color:var(--text-muted)">(default)</small></span>
        </label>
        <label style="display:flex;align-items:center;gap:6px;margin:4px 0;flex-direction:row">
          <input type="radio" name="mcp-cli-scope" value="user" style="width:auto;margin:0">
          <span>All projects for this user <small style="display:inline;margin:0;color:var(--text-muted)">(<code>--scope user</code>)</small></span>
        </label>
      </fieldset>
      <pre id="mcp-cli-pre" style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-size:0.8rem;overflow-x:auto;margin-bottom:8px;white-space:pre-wrap"></pre>
      <button class="btn btn-sm" id="mcp-copy-cli" style="margin-bottom:16px">Copy Command</button>

      <p class="text-sm text-muted" style="margin-bottom:16px">Restart your AI tool after adding the config.</p>
      <div class="modal-actions" style="gap:8px">
        <button class="btn btn-sm" id="mcp-copy-token">Copy Token Only</button>
        <button class="btn btn-ghost close-modal">Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const cliPre = modal.querySelector("#mcp-cli-pre");
  const getScope = () => modal.querySelector('input[name="mcp-cli-scope"]:checked')?.value === "user";
  const renderCli = () => { cliPre.textContent = getMcpCliCommand(token, label, getScope()); };
  modal.querySelectorAll('input[name="mcp-cli-scope"]').forEach(r => r.addEventListener("change", renderCli));
  renderCli();

  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());
  modal.querySelector("#mcp-copy-token").addEventListener("click", () => {
    navigator.clipboard.writeText(token);
    modal.querySelector("#mcp-copy-token").textContent = "Copied!";
  });
  modal.querySelector("#mcp-copy-config").addEventListener("click", () => {
    navigator.clipboard.writeText(configJson);
    modal.querySelector("#mcp-copy-config").textContent = "Copied!";
  });
  modal.querySelector("#mcp-copy-cli").addEventListener("click", () => {
    navigator.clipboard.writeText(getMcpCliCommand(token, label, getScope()));
    modal.querySelector("#mcp-copy-cli").textContent = "Copied!";
  });
}

function showMcpSetup(label) {
  const placeholder = "<your-token>";

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:600px">
      <h2>MCP Setup Instructions</h2>
      <p class="text-sm text-muted" style="margin-bottom:16px">Connect your AI tool to this Hoster instance via the Model Context Protocol (MCP).</p>

      <label style="font-size:0.85rem;font-weight:500;display:block;margin-bottom:4px">Your Token</label>
      <input type="text" id="mcp-setup-token-input" placeholder="Paste your MCP token here" style="width:100%;padding:8px 10px;font-family:monospace;font-size:0.85rem;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);margin-bottom:16px;box-sizing:border-box">

      <h3 style="font-size:0.9rem;margin-bottom:8px">Option 1: JSON Config</h3>
      <p class="text-sm text-muted" style="margin-bottom:8px">Add to your tool's MCP settings file (e.g. Claude Code <code>settings.json</code>, Cursor config, etc.):</p>
      <pre id="mcp-setup-json" style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-size:0.8rem;overflow-x:auto;margin-bottom:8px;white-space:pre-wrap"></pre>
      <button class="btn btn-sm" id="mcp-copy-setup-json" style="margin-bottom:16px">Copy JSON</button>

      <h3 style="font-size:0.9rem;margin-bottom:8px">Option 2: Claude Code CLI</h3>
      <fieldset style="border:1px solid var(--border);border-radius:6px;padding:8px 12px;margin-bottom:8px;font-size:0.85rem">
        <legend style="padding:0 6px;font-size:0.8rem;color:var(--text-muted)">Scope</legend>
        <label style="display:flex;align-items:center;gap:6px;margin:4px 0;flex-direction:row">
          <input type="radio" name="mcp-setup-cli-scope" value="local" checked style="width:auto;margin:0">
          <span>This project only <small style="display:inline;margin:0;color:var(--text-muted)">(default)</small></span>
        </label>
        <label style="display:flex;align-items:center;gap:6px;margin:4px 0;flex-direction:row">
          <input type="radio" name="mcp-setup-cli-scope" value="user" style="width:auto;margin:0">
          <span>All projects for this user <small style="display:inline;margin:0;color:var(--text-muted)">(<code>--scope user</code>)</small></span>
        </label>
      </fieldset>
      <pre id="mcp-setup-cli" style="background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:12px;font-size:0.8rem;overflow-x:auto;margin-bottom:8px;white-space:pre-wrap"></pre>
      <button class="btn btn-sm" id="mcp-copy-setup-cli" style="margin-bottom:16px">Copy Command</button>

      <p class="text-sm text-muted" style="margin-bottom:16px">Paste your token above to fill in the config, then copy. Restart your AI tool after adding the config.</p>

      <div class="modal-actions">
        <button class="btn btn-ghost close-modal">Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());

  const tokenInput = modal.querySelector("#mcp-setup-token-input");
  const jsonPre = modal.querySelector("#mcp-setup-json");
  const cliPre = modal.querySelector("#mcp-setup-cli");

  const currentToken = () => tokenInput.value.trim() || placeholder;
  const userScope = () => modal.querySelector('input[name="mcp-setup-cli-scope"]:checked')?.value === "user";

  function updateConfigs() {
    jsonPre.textContent = getMcpConfigJson(currentToken(), label);
    cliPre.textContent = getMcpCliCommand(currentToken(), label, userScope());
  }
  tokenInput.addEventListener("input", updateConfigs);
  modal.querySelectorAll('input[name="mcp-setup-cli-scope"]').forEach(r => r.addEventListener("change", updateConfigs));
  updateConfigs();

  modal.querySelector("#mcp-copy-setup-json").addEventListener("click", () => {
    navigator.clipboard.writeText(getMcpConfigJson(currentToken(), label));
    modal.querySelector("#mcp-copy-setup-json").textContent = "Copied!";
  });
  modal.querySelector("#mcp-copy-setup-cli").addEventListener("click", () => {
    navigator.clipboard.writeText(getMcpCliCommand(currentToken(), label, userScope()));
    modal.querySelector("#mcp-copy-setup-cli").textContent = "Copied!";
  });
}

function releaseVersion(data) {
  return data.app_version && data.app_version !== "dev" ? data.app_version : null;
}

// --- System (health) ---
function meterBar(pct) {
  const cls = pct >= 95 ? "critical" : pct >= 85 ? "warn" : "";
  return `<div class="meter"><div class="meter-fill ${cls}" style="width:${Math.min(100, Math.max(0, pct))}%"></div></div>`;
}

function formatUptime(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

function kvRows(rows) {
  return `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
}

async function loadSystem() {
  let h;
  try { h = await api("/system/health"); }
  catch (err) { document.getElementById("system-warnings").innerHTML = `<div class="health-banner critical">${esc(err.message)}</div>`; return; }

  document.getElementById("system-warnings").innerHTML = h.warnings.map(w =>
    `<div class="health-banner ${w.level}">${esc(w.message)}</div>`).join("");

  const db = h.database, disk = h.disk, mem = h.host.memory, log = db.request_log;
  const logPct = Math.round((log.rows / log.cap) * 100);
  document.getElementById("system-stats").innerHTML = `
    <div class="stat-card"><div class="stat-label">Disk free</div><div class="stat-value">${disk ? formatBytes(disk.free_bytes) : "—"}</div><div class="stat-detail">${disk ? `${disk.used_pct}% used of ${formatBytes(disk.total_bytes)}` : "unavailable"}</div></div>
    <div class="stat-card"><div class="stat-label">Database</div><div class="stat-value">${formatBytes(db.size_bytes + db.wal_bytes)}</div><div class="stat-detail">${formatBytes(db.reclaimable_bytes)} reclaimable</div></div>
    <div class="stat-card"><div class="stat-label">Memory available</div><div class="stat-value">${formatBytes(mem.available_bytes)}</div><div class="stat-detail">${mem.used_pct}% used of ${formatBytes(mem.total_bytes)}</div></div>
    <div class="stat-card"><div class="stat-label">Hoster uptime</div><div class="stat-value">${formatUptime(h.process.uptime_seconds)}</div><div class="stat-detail">host up ${formatUptime(h.host.uptime_seconds)}</div></div>`;

  const st = h.storage;
  document.getElementById("system-disk").innerHTML = disk ? `
    ${meterBar(disk.used_pct)}
    <p class="text-sm" style="margin:6px 0 14px"><strong>${formatBytes(disk.used_bytes)}</strong> used · <strong>${formatBytes(disk.free_bytes)}</strong> free · ${formatBytes(disk.total_bytes)} total</p>
    ${h.sites_disk ? `<p class="text-sm text-muted">Sites volume: ${h.sites_disk.used_pct}% used, ${formatBytes(h.sites_disk.free_bytes)} free</p>` : ""}
    ${kvRows([
      ["Live site versions", `${formatBytes(st.live_versions.bytes)} <span class="text-muted">(${st.web_sites} site${st.web_sites === 1 ? "" : "s"})</span>`],
      ["Older site versions", `${formatBytes(st.older_versions.bytes)} <span class="text-muted">(${st.older_versions.count} version${st.older_versions.count === 1 ? "" : "s"} — delete old ones from each site's Versions list to reclaim)</span>`],
      ["Repository documents", `${formatBytes(st.repository_blobs.bytes)} <span class="text-muted">(${st.repositories} repositor${st.repositories === 1 ? "y" : "ies"})</span>`],
      ["Database files", formatBytes(db.size_bytes + db.wal_bytes + db.shm_bytes)],
      ["Install directory", `<code>${esc(disk.path)}</code>`],
    ])}` : '<p class="text-muted text-sm">Disk statistics aren\'t available on this platform.</p>';

  const load = h.host.load_avg;
  document.getElementById("system-host").innerHTML = `
    ${meterBar(mem.used_pct)}
    <p class="text-sm" style="margin:6px 0 14px">Memory: <strong>${formatBytes(mem.total_bytes - mem.available_bytes)}</strong> in use of ${formatBytes(mem.total_bytes)}</p>
    ${kvRows([
      ["Hostname", esc(h.host.hostname)],
      ["System", `${esc(h.host.platform)} ${esc(h.host.arch)} · ${esc(h.host.os_release)}`],
      ["CPU", `${h.host.cpu_count} × ${esc(h.host.cpu_model || "unknown")}`],
      ["Load average", `${load.join(" · ")} <span class="text-muted">(1 · 5 · 15 min${load[0] > h.host.cpu_count ? " — busier than the CPU count" : ""})</span>`],
      ["Hoster process", `PID ${h.process.pid} · ${formatBytes(h.process.rss_bytes)} resident · Bun ${esc(h.process.bun_version || "?")}`],
    ])}`;

  const retention = log.oldest ? timeAgo(log.oldest).replace(" ago", "") : "—";
  document.getElementById("system-db").innerHTML = `
    ${kvRows([
      ["Main file", formatBytes(db.size_bytes)],
      ["Write-ahead log", formatBytes(db.wal_bytes)],
      ["Free space inside", `${formatBytes(db.reclaimable_bytes)} <span class="text-muted">(${db.free_pages.toLocaleString()} of ${db.page_count.toLocaleString()} pages)</span>`],
      ["Journal mode", esc(String(db.journal_mode || "?").toUpperCase())],
      ["SQLite", esc(db.sqlite_version)],
      ["Location", `<code>${esc(db.path)}</code>`],
    ])}
    <h4 class="kv-heading">Request log</h4>
    ${meterBar(logPct)}
    ${kvRows([
      ["Rows kept", `${log.rows.toLocaleString()} of ${log.cap.toLocaleString()} <span class="text-muted">(oldest rows are dropped past the cap)</span>`],
      ["Reaches back", retention],
      ["Last 24 hours", `${log.last_24h.toLocaleString()} requests${log.last_24h ? ` <span class="text-muted">— at this rate the log holds about ${Math.max(1, Math.round(log.cap / log.last_24h))} days</span>` : ""}`],
    ])}`;

  renderSystemTables(db.tables, null);
}

function renderSystemTables(tables, sizes) {
  const sizeOf = {};
  (sizes || []).forEach(t => { sizeOf[t.name] = t.bytes; });
  const el = document.getElementById("system-tables");
  el.innerHTML = `<table class="kv-table"><thead><tr><th>Table</th><th style="text-align:right">Rows</th>${sizes ? '<th style="text-align:right">Size</th>' : ""}</tr></thead><tbody>${
    tables.map(t => `<tr><td><code>${esc(t.name)}</code></td><td style="text-align:right">${t.rows < 0 ? "—" : t.rows.toLocaleString()}</td>${sizes ? `<td style="text-align:right">${sizeOf[t.name] != null ? formatBytes(sizeOf[t.name]) : "—"}</td>` : ""}</tr>`).join("")
  }</tbody></table>`;
  el.dataset.tables = JSON.stringify(tables);
}

function bindSystemView() {
  document.getElementById("system-refresh").addEventListener("click", loadSystem);
  document.getElementById("system-table-sizes").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const { tables: sizes } = await api("/system/table-sizes");
      const tables = JSON.parse(document.getElementById("system-tables").dataset.tables || "[]");
      if (!sizes) { btn.textContent = "Not supported by this SQLite build"; return; }
      renderSystemTables(tables, sizes);
    } catch (err) { alert(err.message); }
    finally { btn.disabled = false; }
  });
  document.querySelectorAll("[data-maint]").forEach(btn => btn.addEventListener("click", async () => {
    const action = btn.dataset.maint;
    const okEl = document.getElementById("maint-result");
    const errEl = document.getElementById("maint-error");
    okEl.textContent = ""; errEl.textContent = "";
    const days = parseInt(document.getElementById("maint-prune-days").value, 10);
    if (action === "prune" && !confirm(`Delete every logged request older than ${days} days? This can't be undone.`)) return;
    if (action === "vacuum" && !confirm("Compact the database now? Writes pause until it finishes.")) return;
    btn.disabled = true;
    try {
      const r = await api(`/system/db/${action}`, { method: "POST", body: JSON.stringify(action === "prune" ? { days } : {}) });
      okEl.textContent =
        action === "check" ? (r.ok ? `Integrity check passed (${r.ms} ms).` : `Problems found: ${r.messages.join("; ")}`) :
        action === "checkpoint" ? `Checkpoint done — write-ahead log ${formatBytes(r.wal_before_bytes)} → ${formatBytes(r.wal_after_bytes)}.` :
        action === "prune" ? `Deleted ${r.deleted.toLocaleString()} requests older than ${r.days} days. Compact the database to give the space back to the disk.` :
        `Compacted ${formatBytes(r.before_bytes)} → ${formatBytes(r.after_bytes)} in ${(r.ms / 1000).toFixed(1)} s.`;
      if (action === "check" && !r.ok) { errEl.textContent = okEl.textContent; okEl.textContent = ""; }
      loadSystem();
    } catch (err) { errEl.textContent = err.message; }
    finally { btn.disabled = false; }
  }));
}

// Dashboard: one-line disk warning for administrators.
async function loadHealthBanner() {
  const el = document.getElementById("dash-health-banner");
  if (!el) return;
  if (!isSuperAdmin) { el.hidden = true; return; }
  try {
    const s = await api("/system/summary");
    if (s.level === "ok") { el.hidden = true; return; }
    el.className = `health-banner ${s.level}`;
    el.innerHTML = `Disk is <strong>${s.disk_used_pct}%</strong> full (${formatBytes(s.disk_free_bytes)} free). <a href="#" data-goto-system>Open System</a>`;
    el.querySelector("[data-goto-system]").addEventListener("click", (e) => { e.preventDefault(); navigateTo("system"); });
    el.hidden = false;
  } catch (_) { el.hidden = true; }
}

async function loadAbout() {
  try {
    const data = await api("/version");
    const el = document.getElementById("about-version");
    const rel = releaseVersion(data);
    // Link to the release list, not /releases/tag/v<version>: not every
    // deployed version is published as a GitHub release (direct deploys with
    // deploy.sh aren't), and a tag page for an unpublished one is a 404.
    el.innerHTML = rel
      ? `Version <strong>${esc(rel)}</strong> · build ${esc(data.version)} · <a href="https://github.com/davidgeller/hoster/releases" target="_blank" rel="noopener">release notes</a>`
      : `Development build ${esc(data.version)}`;
  } catch (_) {}
}

async function loadSidebarVersion() {
  const el = document.getElementById("sidebar-version");
  if (!el) return;
  try {
    const data = await api("/version");
    const rel = releaseVersion(data);
    el.textContent = rel ? `Hoster v${rel}` : "Hoster dev build";
    el.title = `Build ${data.version}`;
  } catch (_) {}
}

// Wire a .file-drop zone to its file input and show what was chosen — name,
// size, and a check — so a drop or a pick visibly registers. A file that
// doesn't match `ext` is rejected with an inline message. Returns a reset().
function attachFileDrop(drop, input, { ext, onChange } = {}) {
  const prompt = drop.querySelector("p");
  const emptyHtml = prompt.innerHTML;
  const setEmpty = () => { drop.classList.remove("has-file", "bad-file"); prompt.innerHTML = emptyHtml; };
  const render = () => {
    const file = input.files && input.files[0];
    if (!file) { setEmpty(); return; }
    if (ext && !file.name.toLowerCase().endsWith(ext)) {
      input.value = "";
      drop.classList.remove("has-file");
      drop.classList.add("bad-file");
      prompt.innerHTML = `<span class="file-drop-name">${esc(file.name)}</span> isn't a <strong>${esc(ext)}</strong> file — drop a ${esc(ext)} file or click to browse`;
      return;
    }
    drop.classList.remove("bad-file");
    drop.classList.add("has-file");
    prompt.innerHTML = `<span class="file-drop-check">✓</span> <span class="file-drop-name">${esc(file.name)}</span> <span class="file-drop-size">${formatBytes(file.size)}</span><br><span class="file-drop-hint">Ready — click or drop to choose a different file</span>`;
  };
  input.addEventListener("change", () => { render(); if (onChange) onChange(); });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragover"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("dragover");
    if (!e.dataTransfer.files.length) return;
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event("change"));
  });
  drop._resetFileDrop = () => { input.value = ""; setEmpty(); };
  return drop._resetFileDrop;
}

// Percentage while a large ZIP uploads; null = the indeterminate "Deploying..." bar.
function setDeployProgress(pct) {
  const progress = document.getElementById("upload-progress");
  const fill = progress.querySelector(".progress-fill");
  fill.style.animation = pct === null ? "" : "none";
  fill.style.width = pct === null ? "" : `${pct}%`;
  progress.querySelector("span").textContent = pct === null ? "Deploying..." : `Uploading ${pct}%`;
}

function closeUploadModal() {
  document.getElementById("upload-modal").hidden = true;
  document.getElementById("upload-form").reset();
  document.getElementById("file-drop")._resetFileDrop?.();
  document.getElementById("upload-title").textContent = "Deploy New Site";
  document.getElementById("upload-error").textContent = "";
  document.getElementById("upload-progress").hidden = true;
}

function closeBlankModal() {
  document.getElementById("blank-site-modal").hidden = true;
  document.getElementById("blank-site-form").reset();
  document.getElementById("blank-error").textContent = "";
}

// --- Dashboard ---
// Loading state. The first load (nothing on screen yet) fills every panel
// with animated skeletons; a reload — range change, coming back to the view —
// keeps the old numbers visible, dimmed, under a sweeping progress bar.
let dashLoadSeq = 0;

function dashSkeletonChart() {
  const bars = Array.from({ length: 24 }, (_, i) =>
    `<span class="skel-bar" style="animation-delay:${(i * 0.06).toFixed(2)}s"></span>`).join("");
  return `<div class="skel-chart" aria-hidden="true">${bars}</div>`;
}

function dashSkeletonList(rows) {
  return `<ul class="ranked-list skel-list" aria-hidden="true">${Array.from({ length: rows }, (_, i) =>
    `<li class="ranked-item"><span class="skel skel-line" style="width:${70 - (i * 9) % 40}%"></span><span class="skel skel-num"></span></li>`).join("")}</ul>`;
}

function showDashboardLoading() {
  const view = document.getElementById("view-dashboard");
  const stats = document.getElementById("dash-stats");
  view.setAttribute("aria-busy", "true");
  if (stats.children.length) { view.classList.add("dash-refreshing"); return; }
  stats.innerHTML = ["Requests", "Unique Visitors", "Active Sites", "Avg Response", "Bandwidth Out"].map((l) =>
    `<div class="stat-card"><div class="stat-label">${l}</div><div class="skel skel-value"></div></div>`).join("");
  document.getElementById("dash-traffic-chart").innerHTML = dashSkeletonChart();
  document.getElementById("dash-bandwidth-chart").innerHTML = dashSkeletonChart();
  document.getElementById("dash-bandwidth-legend").innerHTML = "";
  document.getElementById("dash-top-sites").innerHTML = dashSkeletonList(8);
  document.getElementById("dash-countries").innerHTML = dashSkeletonList(6);
  document.getElementById("dash-status-codes").innerHTML = dashSkeletonList(4);
  const blockedEl = document.getElementById("dash-blocked");
  if (blockedEl) blockedEl.innerHTML = dashSkeletonList(4);
}

function hideDashboardLoading() {
  const view = document.getElementById("view-dashboard");
  view.classList.remove("dash-refreshing");
  view.removeAttribute("aria-busy");
}

async function loadDashboard() {
  const hours = document.getElementById("dash-range").value;
  const seq = ++dashLoadSeq;
  loadHealthBanner();
  showDashboardLoading();

  let results;
  try {
    results = await Promise.all([
      api(`/analytics/overview?hours=${hours}`),
      api(`/analytics/top-sites?hours=${hours}`),
      api(`/analytics/traffic?hours=${hours}`),
      api(`/analytics/bandwidth?hours=${hours}`),
      api(`/analytics/countries?hours=${hours}`),
      api(`/analytics/status-codes?hours=${hours}`),
      api(`/analytics/blocked?hours=${hours}`),
    ]);
  } catch (err) {
    if (seq === dashLoadSeq) hideDashboardLoading();
    throw err;
  }
  // A newer load (the range was changed mid-flight) owns the screen now.
  if (seq !== dashLoadSeq) return;
  hideDashboardLoading();
  const [overview, topSites, traffic, bandwidth, countries, statusCodes, blocked] = results;

  // Stats cards
  document.getElementById("dash-stats").innerHTML = `
    <div class="stat-card"><div class="stat-label">Requests</div><div class="stat-value">${fmt(overview.total_requests)}</div></div>
    <div class="stat-card"><div class="stat-label">Unique Visitors</div><div class="stat-value">${fmt(overview.unique_visitors)}</div></div>
    <div class="stat-card"><div class="stat-label">Active Sites</div><div class="stat-value">${fmt(overview.active_sites)}</div></div>
    <div class="stat-card"><div class="stat-label">Avg Response</div><div class="stat-value">${overview.avg_response_ms ?? 0}ms</div><div class="stat-detail">${overview.min_response_ms ?? 0}ms – ${overview.max_response_ms ?? 0}ms</div></div>
    <div class="stat-card"><div class="stat-label">Bandwidth Out</div><div class="stat-value">${formatBytes(overview.total_response_bytes)}</div><div class="stat-detail">${formatBytes(overview.total_request_bytes)} in</div></div>
    ${blocked.total > 0 ? `<div class="stat-card stat-card-blocked"><div class="stat-label">Blocked</div><div class="stat-value">${fmt(blocked.total)}</div></div>` : ""}
  `;

  // Traffic chart
  renderBarChart("dash-traffic-chart", traffic, "hits", "bucket");

  // Bandwidth chart (stacked: response bytes on bottom, request bytes on top)
  renderBandwidthChart("dash-bandwidth-chart", "dash-bandwidth-legend", bandwidth);

  // Top sites
  renderRankedList("dash-top-sites", topSites, "site_slug", "hits");

  // Countries — resolve codes to full names
  const countriesNamed = countries.map(c => ({ ...c, countryLabel: countryName(c.country) }));
  renderRankedList("dash-countries", countriesNamed, "countryLabel", "hits");

  // Status codes
  renderRankedList("dash-status-codes", statusCodes, "status_group", "count");

  // Blocked requests section
  const blockedEl = document.getElementById("dash-blocked");
  if (blockedEl) {
    if (blocked.total === 0) {
      blockedEl.innerHTML = '<div class="empty-state"><p>No blocked requests</p></div>';
    } else {
      let html = "";

      if (blocked.countries.length) {
        html += `<h4 style="margin:0 0 8px;font-size:0.85rem;color:var(--text-muted)">Blocked Countries</h4>`;
        html += `<ul class="ranked-list" style="margin-bottom:16px">`;
        const maxC = Math.max(...blocked.countries.map(c => c.hits), 1);
        for (const c of blocked.countries) {
          html += `<li class="ranked-item">
            <div style="flex:1;min-width:0">
              <span class="label">${esc(countryName(c.country))}</span>
              <span class="ranked-bar ranked-bar-blocked" style="width:${(c.hits / maxC) * 100}%"></span>
            </div>
            <span class="value" style="white-space:nowrap">${fmt(c.hits)} <span class="text-sm text-muted">(${c.ips} IP${c.ips !== 1 ? "s" : ""})</span></span>
          </li>`;
        }
        html += `</ul>`;
      }

      if (blocked.paths.length) {
        html += `<h4 style="margin:0 0 8px;font-size:0.85rem;color:var(--text-muted)">Blocked Paths</h4>`;
        html += `<ul class="ranked-list" style="margin-bottom:16px">`;
        const maxP = Math.max(...blocked.paths.map(p => p.hits), 1);
        for (const p of blocked.paths) {
          html += `<li class="ranked-item">
            <div style="flex:1;min-width:0">
              <span class="label truncate" title="${esc(p.path)}">${esc(p.path)}</span>
              <span class="ranked-bar ranked-bar-blocked" style="width:${(p.hits / maxP) * 100}%"></span>
            </div>
            <span class="value">${fmt(p.hits)}</span>
          </li>`;
        }
        html += `</ul>`;
      }

      if (blocked.ips.length) {
        html += `<h4 style="margin:0 0 8px;font-size:0.85rem;color:var(--text-muted)">Top Blocked IPs</h4>`;
        html += `<ul class="ranked-list">`;
        const maxI = Math.max(...blocked.ips.map(i => i.hits), 1);
        for (const i of blocked.ips) {
          html += `<li class="ranked-item">
            <div style="flex:1;min-width:0">
              <span class="label text-mono">${esc(i.ip)}</span> <span class="text-sm text-muted">${esc(i.country ? countryName(i.country) : "")}</span>
              <span class="ranked-bar ranked-bar-blocked" style="width:${(i.hits / maxI) * 100}%"></span>
            </div>
            <span class="value">${fmt(i.hits)}</span>
          </li>`;
        }
        html += `</ul>`;
      }

      blockedEl.innerHTML = html;
    }
  }
}

// --- Sites ---
// Site groups: filter buttons above the site cards. The selection is stored
// on the account server-side so it survives sign-out and follows the user
// between browsers; groups themselves are shared and edited by administrators.
let siteGroups = [];
let selectedSiteGroup = null;   // group id, or null for "All sites"
let lastSitesList = [];

async function loadSites() {
  const [{ sites }, groupData] = await Promise.all([
    api("/sites"),
    api("/site-groups").catch(() => ({ groups: [], selected: null })),
  ]);
  siteGroups = groupData.groups || [];
  selectedSiteGroup = groupData.selected ?? null;
  lastSitesList = sites;
  renderSites();
}

function renderSiteGroupsBar(sites) {
  const bar = document.getElementById("site-groups-bar");
  if (!bar) return;
  if (!siteGroups.length && !isSuperAdmin) { bar.hidden = true; bar.innerHTML = ""; return; }
  bar.hidden = false;
  const visible = new Set(sites.map(s => s.slug));
  const btn = (id, label, count) => `
    <button type="button" class="group-chip${selectedSiteGroup === id ? " active" : ""}" data-group="${id === null ? "" : id}" aria-pressed="${selectedSiteGroup === id}">
      ${esc(label)}<span class="group-chip-count">${count}</span>
    </button>`;
  bar.innerHTML = `
    <div class="group-chips" role="toolbar" aria-label="Filter sites by group">
      ${btn(null, "All sites", sites.length)}
      ${siteGroups.map(g => btn(g.id, g.name, g.slugs.filter(s => visible.has(s)).length)).join("")}
    </div>
    ${isSuperAdmin ? `<button type="button" class="btn btn-sm btn-ghost" id="manage-groups-btn">${siteGroups.length ? "Manage groups" : "+ Create a group"}</button>` : ""}`;
  bar.querySelectorAll("[data-group]").forEach(b => b.addEventListener("click", () => {
    const id = b.dataset.group === "" ? null : Number(b.dataset.group);
    if (id === selectedSiteGroup) return;
    selectedSiteGroup = id;
    renderSites();
    api("/site-groups/selected", { method: "POST", body: JSON.stringify({ group_id: id }) }).catch(() => {});
  }));
  const manage = bar.querySelector("#manage-groups-btn");
  if (manage) manage.addEventListener("click", () => showManageGroups());
}

function renderSites() {
  const all = lastSitesList;
  const el = document.getElementById("sites-list");
  // A remembered group that no longer exists (or has nothing this account can
  // see) falls back to All sites.
  if (selectedSiteGroup !== null && !siteGroups.some(g => g.id === selectedSiteGroup)) selectedSiteGroup = null;
  renderSiteGroupsBar(all);

  if (!all.length) {
    el.innerHTML = `<div class="empty-state"><p>No sites deployed yet. Click <strong>Deploy Site</strong> to get started.</p></div>`;
    return;
  }
  // Filtering keeps the server's order, so pinned sites stay on top within a group.
  const group = siteGroups.find(g => g.id === selectedSiteGroup);
  const members = group ? new Set(group.slugs) : null;
  const sites = members ? all.filter(s => members.has(s.slug)) : all;
  if (!sites.length) {
    el.innerHTML = `<div class="empty-state"><p>No sites in <strong>${esc(group.name)}</strong> yet.${isSuperAdmin ? " Use <strong>Manage groups</strong> or a site's Settings to add some." : ""}</p></div>`;
    return;
  }

  el.innerHTML = sites.map((s) => s.site_type === "repository" ? renderRepositoryCard(s) : s.site_type === "collection" ? renderCollectionCard(s) : `
    <div class="site-card" data-slug="${esc(s.slug)}">
      <div class="site-card-header">
        <div>
          <h2>${s.pinned_at ? '📌 ' : ''}${esc(s.name)}</h2>
          <div class="site-slug">/${esc(s.slug)}${s.aliases && s.aliases.length ? ` <span class="text-muted text-sm">(also: ${s.aliases.map(a => "/" + esc(a)).join(", ")})</span>` : ""}${s.host_aliases && s.host_aliases.length ? ` <span class="text-muted text-sm">· host: ${s.host_aliases.map(h => esc(h)).join(", ")}</span>` : ""}</div>
          <div class="site-version-info">
            ${s.current_version ? `v${s.current_version}` : "no version"}
            ${s.root_dir ? ` · root: <code>${esc(s.root_dir)}</code>` : ""}
            ${s.spa ? " · SPA" : ""}
            ${s.mcp_enabled ? (s.mcp_read_only ? " · MCP (read-only)" : s.mcp_auto_commit ? " · MCP (auto-snapshot)" : " · MCP") : ""}
            ${s.allowed_countries !== null && s.allowed_countries !== undefined ? ` · countries: ${s.allowed_countries === "" ? "all" : esc(s.allowed_countries)}` : ""}
          </div>
        </div>
        <div class="site-card-badges">
          <span class="site-badge ${s.active ? "badge-active" : "badge-inactive"}">
            ${s.active ? "Active" : "Inactive"}
          </span>
          ${s.health && s.health !== "ok" ? `
            <span class="site-badge badge-broken" title="${esc(s.health_detail || s.health)}">Broken</span>
          ` : ""}
        </div>
      </div>
      <div class="site-meta">
        <span>${formatBytes(s.size_bytes)}</span>
        <span>${s.file_count} files</span>
        <span>${timeAgo(s.updated_at)}</span>
      </div>
      <div class="site-actions">
        <a href="${esc(sitesBase)}/${esc(s.slug)}/${s.current_version ? "?_v=" + esc(s.current_version) : ""}" target="_blank" rel="noopener" class="btn btn-sm">Visit</a>
        <button class="btn btn-sm" onclick="showSiteFiles(${jsArg(s.slug)}, ${jsArg(s.name)}, loadSites)">Files</button>
        <button class="btn btn-sm" onclick="showSiteDetail(${jsArg(s.slug)})">Versions</button>
        <button class="btn btn-sm" onclick="redeploySite(${jsArg(s.slug)}, ${jsArg(s.name)})">Update</button>
        <button class="btn btn-sm" onclick="showUploadFile(${jsArg(s.slug)}, ${jsArg(s.name)}, loadSites)">Upload File</button>
        <button class="btn btn-sm" data-settings="${esc(s.slug)}">Settings</button>
        <button class="btn btn-sm" onclick="reloadSiteCache(${jsArg(s.slug)}, this)">Reload</button>
        <button class="btn btn-sm" onclick="toggleSitePinned(${jsArg(s.slug)}, ${s.pinned_at ? "false" : "true"}).then(()=>loadSites())">${s.pinned_at ? "Unpin" : "Pin"}</button>
        <button class="btn btn-sm ${s.active ? "btn-danger" : "btn-primary"}" onclick="toggleSiteActive(${jsArg(s.slug)}, ${!s.active})">
          ${s.active ? "Disable" : "Enable"}
        </button>
        ${isSuperAdmin ? `<button class="btn btn-sm btn-danger" onclick="confirmDeleteSite(${jsArg(s.slug)})">Delete</button>` : ""}
      </div>
    </div>
  `).join("");

  // Bind settings buttons (avoids inline onclick quoting issues)
  el.querySelectorAll("[data-settings]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slug = btn.dataset.settings;
      const site = sites.find((s) => s.slug === slug);
      if (site) showSiteSettings(slug, site.root_dir, site.spa, site.mcp_enabled, site.mcp_read_only, site.mcp_auto_commit, site.cms_enabled);
    });
  });
  el.querySelectorAll("[data-repo-backup]").forEach((btn) => {
    btn.addEventListener("click", () => downloadRepositoryBackup(btn.dataset.repoBackup));
  });
  el.querySelectorAll("[data-coll-cards]").forEach((btn) => {
    btn.addEventListener("click", () => showSiteSettings(btn.dataset.collCards, null, null, null, null, null, null, "cards"));
  });
}

// Card for a repository site (document library). No versions/deploy/file
// manager — those concepts live inside the repository's own UI.
function renderRepositoryCard(s) {
  const quota = s.repo_quota_bytes > 0 ? ` of ${formatBytes(s.repo_quota_bytes)}` : "";
  const pct = s.repo_quota_bytes > 0 ? Math.min(100, Math.round((s.size_bytes / s.repo_quota_bytes) * 100)) : 0;
  return `
    <div class="site-card site-card-repo" data-slug="${esc(s.slug)}">
      <div class="site-card-header">
        <div>
          <h2>${s.pinned_at ? '📌 ' : ''}${esc(s.name)}</h2>
          <div class="site-slug">/${esc(s.slug)}${s.aliases && s.aliases.length ? ` <span class="text-muted text-sm">(also: ${s.aliases.map(a => "/" + esc(a)).join(", ")})</span>` : ""}${s.host_aliases && s.host_aliases.length ? ` <span class="text-muted text-sm">· host: ${s.host_aliases.map(h => esc(h)).join(", ")}</span>` : ""}</div>
          <div class="site-version-info">
            Repository · ${s.repo_visibility === "public" ? "public" : "private"}
            ${s.allowed_countries !== null && s.allowed_countries !== undefined ? ` · countries: ${s.allowed_countries === "" ? "all" : esc(s.allowed_countries)}` : ""}
          </div>
        </div>
        <div class="site-card-badges">
          <span class="site-badge badge-repo">Repository</span>
          <span class="site-badge ${s.active ? "badge-active" : "badge-inactive"}">${s.active ? "Active" : "Inactive"}</span>
          ${s.health && s.health !== "ok" ? `<span class="site-badge badge-broken" title="${esc(s.health_detail || s.health)}">Broken</span>` : ""}
        </div>
      </div>
      <div class="site-meta">
        <span>${formatBytes(s.size_bytes)}${quota}</span>
        <span>${s.file_count} files</span>
        <span>${timeAgo(s.updated_at)}</span>
      </div>
      ${s.repo_quota_bytes > 0 ? `<div class="repo-quota-bar" title="${pct}% of storage used"><div class="repo-quota-fill${pct >= 98 ? " full" : pct >= 85 ? " warn" : ""}" style="width:${pct}%"></div></div>` : ""}
      <div class="site-actions">
        <a href="${esc(sitesBase)}/${esc(s.slug)}/" target="_blank" rel="noopener" class="btn btn-sm btn-primary">Open</a>
        <button class="btn btn-sm" data-settings="${esc(s.slug)}">Settings</button>
        <button class="btn btn-sm" data-repo-backup="${esc(s.slug)}">Backup</button>
        <button class="btn btn-sm" onclick="toggleSitePinned(${jsArg(s.slug)}, ${s.pinned_at ? "false" : "true"}).then(()=>loadSites())">${s.pinned_at ? "Unpin" : "Pin"}</button>
        <button class="btn btn-sm ${s.active ? "btn-danger" : "btn-primary"}" onclick="toggleSiteActive(${jsArg(s.slug)}, ${!s.active})">
          ${s.active ? "Disable" : "Enable"}
        </button>
        ${isSuperAdmin ? `<button class="btn btn-sm btn-danger" onclick="confirmDeleteSite(${jsArg(s.slug)})">Delete</button>` : ""}
      </div>
    </div>
  `;
}

// Card for a collection: a page of cards linking to other sites. Its content
// is chosen in Settings → Cards, so there are no files or versions here.
function renderCollectionCard(s) {
  const n = s.collection_count || 0;
  return `
    <div class="site-card site-card-coll" data-slug="${esc(s.slug)}">
      <div class="site-card-header">
        <div>
          <h2>${s.pinned_at ? '📌 ' : ''}${esc(s.name)}</h2>
          <div class="site-slug">/${esc(s.slug)}${s.aliases && s.aliases.length ? ` <span class="text-muted text-sm">(also: ${s.aliases.map(a => "/" + esc(a)).join(", ")})</span>` : ""}${s.host_aliases && s.host_aliases.length ? ` <span class="text-muted text-sm">· host: ${s.host_aliases.map(h => esc(h)).join(", ")}</span>` : ""}</div>
          <div class="site-version-info">
            Collection · ${s.coll_layout === "carousel" ? "carousel" : "grid"}
            ${s.allowed_countries !== null && s.allowed_countries !== undefined ? ` · countries: ${s.allowed_countries === "" ? "all" : esc(s.allowed_countries)}` : ""}
          </div>
        </div>
        <div class="site-card-badges">
          <span class="site-badge badge-coll">Collection</span>
          <span class="site-badge ${s.active ? "badge-active" : "badge-inactive"}">${s.active ? "Active" : "Inactive"}</span>
        </div>
      </div>
      <div class="site-meta">
        <span>${n} card${n === 1 ? "" : "s"}</span>
        <span>${timeAgo(s.updated_at)}</span>
      </div>
      <div class="site-actions">
        <a href="${esc(sitesBase)}/${esc(s.slug)}/" target="_blank" rel="noopener" class="btn btn-sm btn-primary">Open</a>
        <button class="btn btn-sm" data-coll-cards="${esc(s.slug)}">Cards</button>
        <button class="btn btn-sm" data-settings="${esc(s.slug)}">Settings</button>
        <button class="btn btn-sm" onclick="toggleSitePinned(${jsArg(s.slug)}, ${s.pinned_at ? "false" : "true"}).then(()=>loadSites())">${s.pinned_at ? "Unpin" : "Pin"}</button>
        <button class="btn btn-sm ${s.active ? "btn-danger" : "btn-primary"}" onclick="toggleSiteActive(${jsArg(s.slug)}, ${!s.active})">
          ${s.active ? "Disable" : "Enable"}
        </button>
        ${isSuperAdmin ? `<button class="btn btn-sm btn-danger" onclick="confirmDeleteSite(${jsArg(s.slug)})">Delete</button>` : ""}
      </div>
    </div>
  `;
}

// --- Manage site groups (administrators) ---
// One dialog: the group list on the left (select, reorder, add), and the
// selected group's name and a searchable site checklist on the right.
window.showManageGroups = async function (focusId) {
  let groups = [];
  let sites = lastSitesList.length ? lastSitesList : (await api("/sites")).sites;
  let current = null;   // group id being edited
  const modal = document.createElement("div");
  modal.className = "modal groups-modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content">
      <h2>Site Groups</h2>
      <p class="text-sm text-muted" style="margin-top:-4px">Groups become one-click filters at the top of the Sites page. A site can be in any number of groups. Groups are shared by every administrator; site users see only the groups that contain their sites.</p>
      <div class="groups-layout">
        <div class="groups-list-col">
          <div id="groups-list"></div>
          <form id="group-new-form" class="group-new">
            <input type="text" id="group-new-name" placeholder="New group name" maxlength="60" autocomplete="off">
            <button type="submit" class="btn btn-sm btn-primary">Add</button>
          </form>
        </div>
        <div class="groups-edit-col" id="group-edit"></div>
      </div>
      <div class="form-error" id="groups-error"></div>
      <div class="modal-actions" style="margin-top:12px">
        <button type="button" class="btn close-modal">Done</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const errEl = modal.querySelector("#groups-error");
  const close = () => { modal.remove(); if (currentView === "sites") loadSites(); };
  modal.querySelector(".modal-backdrop").addEventListener("click", close);
  modal.querySelector(".close-modal").addEventListener("click", close);

  async function refresh() {
    groups = (await api("/site-groups")).groups || [];
    if (current !== null && !groups.some(g => g.id === current)) current = null;
    if (current === null && groups.length) current = groups[0].id;
    renderList();
    renderEdit();
  }

  function renderList() {
    const listEl = modal.querySelector("#groups-list");
    if (!groups.length) { listEl.innerHTML = '<p class="text-sm text-muted">No groups yet. Add one below.</p>'; return; }
    listEl.innerHTML = groups.map((g, i) => `
      <div class="group-row${g.id === current ? " active" : ""}" data-id="${g.id}">
        <button type="button" class="group-row-name" data-pick="${g.id}">${esc(g.name)} <span class="text-muted">(${g.slugs.length})</span></button>
        <button type="button" class="btn btn-sm btn-ghost" data-move="${i}" data-dir="-1" title="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
        <button type="button" class="btn btn-sm btn-ghost" data-move="${i}" data-dir="1" title="Move down" ${i === groups.length - 1 ? "disabled" : ""}>↓</button>
      </div>`).join("");
    listEl.querySelectorAll("[data-pick]").forEach(b => b.addEventListener("click", () => { current = Number(b.dataset.pick); renderList(); renderEdit(); }));
    listEl.querySelectorAll("[data-move]").forEach(b => b.addEventListener("click", async () => {
      const i = Number(b.dataset.move), j = i + Number(b.dataset.dir);
      const ids = groups.map(g => g.id);
      [ids[i], ids[j]] = [ids[j], ids[i]];
      try { await api("/site-groups/reorder", { method: "POST", body: JSON.stringify({ ids }) }); await refresh(); }
      catch (err) { errEl.textContent = err.message; }
    }));
  }

  function renderEdit() {
    const edit = modal.querySelector("#group-edit");
    const g = groups.find(x => x.id === current);
    if (!g) { edit.innerHTML = '<p class="text-sm text-muted">Create a group to choose its sites.</p>'; return; }
    const members = new Set(g.slugs);
    edit.innerHTML = `
      <label>Name
        <input type="text" id="group-edit-name" value="${esc(g.name)}" maxlength="60">
      </label>
      <div class="group-sites-head">
        <input type="text" id="group-site-filter" placeholder="Filter sites…" autocomplete="off">
        <span class="text-sm text-muted" id="group-site-count"></span>
      </div>
      <div class="group-sites" id="group-sites">
        ${sites.map(s => `
          <label class="group-site" data-search="${esc((s.name + " " + s.slug).toLowerCase())}">
            <input type="checkbox" value="${esc(s.slug)}" ${members.has(s.slug) ? "checked" : ""}>
            <span>${s.pinned_at ? "📌 " : ""}${esc(s.name)} <code>/${esc(s.slug)}</code></span>
          </label>`).join("")}
      </div>
      <div class="group-edit-actions">
        <button type="button" class="btn btn-sm btn-danger" id="group-delete">Delete group</button>
        <span style="flex:1"></span>
        <span class="text-sm" id="group-saved"></span>
        <button type="button" class="btn btn-sm btn-primary" id="group-save">Save</button>
      </div>`;
    const count = () => { edit.querySelector("#group-site-count").textContent = `${edit.querySelectorAll("#group-sites input:checked").length} selected`; };
    count();
    edit.querySelectorAll("#group-sites input").forEach(cb => cb.addEventListener("change", count));
    edit.querySelector("#group-site-filter").addEventListener("input", (e) => {
      const q = e.target.value.trim().toLowerCase();
      edit.querySelectorAll(".group-site").forEach(row => { row.hidden = !!q && !row.dataset.search.includes(q); });
    });
    edit.querySelector("#group-save").addEventListener("click", async () => {
      errEl.textContent = "";
      const slugs = Array.from(edit.querySelectorAll("#group-sites input:checked")).map(cb => cb.value);
      try {
        await api(`/site-groups/${g.id}`, { method: "POST", body: JSON.stringify({ name: edit.querySelector("#group-edit-name").value, slugs }) });
        await refresh();
        const saved = modal.querySelector("#group-saved");
        if (saved) { saved.textContent = "Saved"; setTimeout(() => { saved.textContent = ""; }, 1500); }
      } catch (err) { errEl.textContent = err.message; }
    });
    edit.querySelector("#group-delete").addEventListener("click", async () => {
      if (!confirm(`Delete the group "${g.name}"? Its sites are not affected.`)) return;
      errEl.textContent = "";
      try { await api(`/site-groups/${g.id}`, { method: "DELETE" }); current = null; await refresh(); }
      catch (err) { errEl.textContent = err.message; }
    });
  }

  modal.querySelector("#group-new-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const input = modal.querySelector("#group-new-name");
    if (!input.value.trim()) return;
    try {
      const { group } = await api("/site-groups", { method: "POST", body: JSON.stringify({ name: input.value }) });
      input.value = "";
      current = group.id;
      await refresh();
      modal.querySelector("#group-site-filter")?.focus();
    } catch (err) { errEl.textContent = err.message; }
  });

  if (focusId) current = focusId;
  await refresh();
};

// Download a repository's full backup archive (current files + every stored
// version + metadata). A GET, so the session cookie authorizes it.
window.downloadRepositoryBackup = function (slug) {
  const a = document.createElement("a");
  a.href = `${API}/sites/${slug}/repo/backup`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
};

// --- Site Explorer (experimental three-column layout) ---
let explorerSites = [];
let explorerSelectedSlug = null;

async function loadExplorer() {
  const { sites } = await api("/sites");
  explorerSites = sites;
  const countEl = document.getElementById("explorer-count");
  if (countEl) countEl.textContent = `${sites.length} site${sites.length === 1 ? "" : "s"}`;

  renderExplorerList();

  const searchEl = document.getElementById("explorer-search");
  if (searchEl && !searchEl.dataset.bound) {
    searchEl.dataset.bound = "1";
    searchEl.addEventListener("input", renderExplorerList);
  }

  // Restore previous selection if still present, else select first
  const remembered = localStorage.getItem("explorer.selectedSlug");
  const initial = (remembered && sites.find(s => s.slug === remembered)) ? remembered : (sites[0]?.slug || null);
  if (initial) selectExplorerSite(initial);
  else {
    document.getElementById("explorer-actions").innerHTML = '<div class="explorer-empty">No sites deployed yet.</div>';
    document.getElementById("explorer-preview").innerHTML = '<div class="explorer-empty">Preview appears here.</div>';
    document.getElementById("explorer-preview-url").textContent = "No site selected";
    document.getElementById("explorer-preview-open").hidden = true;
    document.getElementById("explorer-preview-refresh").hidden = true;
  }
}

function renderExplorerList() {
  const listEl = document.getElementById("explorer-list");
  if (!listEl) return;
  const q = (document.getElementById("explorer-search")?.value || "").trim().toLowerCase();

  const filtered = explorerSites.filter(s => {
    if (!q) return true;
    return s.slug.toLowerCase().includes(q)
      || (s.name || "").toLowerCase().includes(q)
      || (s.aliases || []).some(a => a.toLowerCase().includes(q))
      || (s.host_aliases || []).some(h => h.toLowerCase().includes(q));
  });

  if (!filtered.length) {
    listEl.innerHTML = '<div class="explorer-empty" style="height:auto;padding:30px 16px">No matching sites.</div>';
    return;
  }

  listEl.innerHTML = filtered.map(s => {
    const dotClass = !s.active ? "" : (s.health && s.health !== "ok" ? "broken" : "active");
    const tags = [];
    if (s.site_type === "repository") tags.push("Repository");
    if (s.site_type === "collection") tags.push("Collection");
    if (s.spa) tags.push("SPA");
    if (s.mcp_enabled) tags.push(s.mcp_read_only ? "MCP·RO" : "MCP");
    return `
      <button type="button" class="explorer-item ${s.slug === explorerSelectedSlug ? "active" : ""}" data-slug="${esc(s.slug)}">
        <div class="explorer-item-name"><span class="badge-dot ${dotClass}"></span>${s.pinned_at ? '<span title="Pinned">📌</span> ' : ""}${esc(s.name)}</div>
        <div class="explorer-item-slug">/${esc(s.slug)}</div>
        <div class="explorer-item-meta">${formatBytes(s.size_bytes)} · ${s.file_count} files${tags.length ? " · " + tags.join(" · ") : ""}</div>
      </button>
    `;
  }).join("");

  listEl.querySelectorAll(".explorer-item").forEach(btn => {
    btn.addEventListener("click", () => selectExplorerSite(btn.dataset.slug));
  });
}

function selectExplorerSite(slug) {
  explorerSelectedSlug = slug;
  localStorage.setItem("explorer.selectedSlug", slug);

  // Update active state in list
  document.querySelectorAll(".explorer-item").forEach(el => {
    el.classList.toggle("active", el.dataset.slug === slug);
  });

  const site = explorerSites.find(s => s.slug === slug);
  if (!site) return;

  renderExplorerActions(site);
  renderExplorerPreview(site);
}

function renderExplorerActions(site) {
  const el = document.getElementById("explorer-actions");
  if (site.site_type === "repository") { renderExplorerRepositoryActions(site, el); return; }
  if (site.site_type === "collection") { renderExplorerCollectionActions(site, el); return; }
  const aliasLine = (site.aliases && site.aliases.length)
    ? site.aliases.map(a => `/${esc(a)}`).join(", ")
    : '<span class="text-muted">none</span>';
  const hostLine = (site.host_aliases && site.host_aliases.length)
    ? site.host_aliases.map(h => esc(h)).join(", ")
    : '<span class="text-muted">none</span>';
  const mcpLabel = !site.mcp_enabled ? "off"
    : (site.mcp_read_only ? "read-only" : site.mcp_auto_commit ? "auto-snapshot" : "on");

  el.innerHTML = `
    <h2>${esc(site.name)}
      <span class="site-badge ${site.active ? "badge-active" : "badge-inactive"}" style="margin-left:6px;vertical-align:middle">${site.active ? "Active" : "Inactive"}</span>
      ${site.health && site.health !== "ok" ? '<span class="site-badge badge-broken" style="margin-left:4px">Broken</span>' : ""}
    </h2>
    <div class="slug-line">/${esc(site.slug)}</div>
    <dl class="meta-grid">
      <dt>Version</dt><dd>${site.current_version ? esc(site.current_version) : '<span class="text-muted">none</span>'}</dd>
      <dt>Size</dt><dd>${formatBytes(site.size_bytes)} · ${site.file_count} files</dd>
      <dt>Updated</dt><dd>${timeAgo(site.updated_at)}</dd>
      <dt>Root</dt><dd>${site.root_dir ? `<code>${esc(site.root_dir)}</code>` : '<span class="text-muted">—</span>'}</dd>
      <dt>SPA</dt><dd>${site.spa ? "yes" : "no"}</dd>
      <dt>MCP</dt><dd>${mcpLabel}</dd>
      <dt>Aliases</dt><dd>${aliasLine}</dd>
      <dt>Hosts</dt><dd>${hostLine}</dd>
    </dl>
    <div class="action-group">
      <a href="${esc(sitesBase)}/${esc(site.slug)}/${site.current_version ? "?_v=" + esc(site.current_version) : ""}" target="_blank" rel="noopener" class="btn btn-sm">Visit</a>
      <button class="btn btn-sm" data-act="files">Files</button>
      <button class="btn btn-sm" data-act="versions">Versions</button>
      <button class="btn btn-sm" data-act="update">Update</button>
      <button class="btn btn-sm" data-act="upload">Upload File</button>
      <button class="btn btn-sm" data-act="settings">Settings</button>
      <button class="btn btn-sm" data-act="reload">Reload</button>
      <button class="btn btn-sm" data-act="pin">${site.pinned_at ? "Unpin" : "Pin"}</button>
      <button class="btn btn-sm ${site.active ? "btn-danger" : "btn-primary"}" data-act="toggle" style="grid-column:1 / -1">${site.active ? "Disable" : "Enable"}</button>
      ${isSuperAdmin ? '<button class="btn btn-sm btn-danger" data-act="delete" style="grid-column:1 / -1">Delete</button>' : ""}
    </div>
  `;

  const slug = site.slug;
  el.querySelector('[data-act="files"]').addEventListener("click", () => showSiteFiles(slug, site.name, () => loadExplorer()));
  el.querySelector('[data-act="versions"]').addEventListener("click", () => showSiteDetail(slug));
  el.querySelector('[data-act="update"]').addEventListener("click", () => redeploySite(slug, site.name));
  el.querySelector('[data-act="upload"]').addEventListener("click", () => showUploadFile(slug, site.name, () => loadExplorer()));
  el.querySelector('[data-act="settings"]').addEventListener("click", () =>
    showSiteSettings(slug, site.root_dir, site.spa, site.mcp_enabled, site.mcp_read_only, site.mcp_auto_commit, site.cms_enabled));
  el.querySelector('[data-act="reload"]').addEventListener("click", (e) => reloadSiteCache(slug, e.currentTarget));
  el.querySelector('[data-act="pin"]').addEventListener("click", async () => {
    await toggleSitePinned(slug, !site.pinned_at);
    loadExplorer();
  });
  el.querySelector('[data-act="toggle"]').addEventListener("click", async () => {
    await toggleSiteActive(slug, !site.active);
    loadExplorer();
  });
  const delBtn = el.querySelector('[data-act="delete"]');
  if (delBtn) delBtn.addEventListener("click", async () => {
    await confirmDeleteSite(slug);
    loadExplorer();
  });
}

function renderExplorerRepositoryActions(site, el) {
  const slug = site.slug;
  const aliasLine = (site.aliases && site.aliases.length) ? site.aliases.map(a => `/${esc(a)}`).join(", ") : '<span class="text-muted">none</span>';
  const hostLine = (site.host_aliases && site.host_aliases.length) ? site.host_aliases.map(h => esc(h)).join(", ") : '<span class="text-muted">none</span>';
  const countries = site.allowed_countries === null || site.allowed_countries === undefined ? "global list" : (site.allowed_countries === "" ? "all" : esc(site.allowed_countries));
  el.innerHTML = `
    <h2>${esc(site.name)}
      <span class="site-badge badge-repo" style="margin-left:6px;vertical-align:middle">Repository</span>
      <span class="site-badge ${site.active ? "badge-active" : "badge-inactive"}" style="margin-left:4px;vertical-align:middle">${site.active ? "Active" : "Inactive"}</span>
    </h2>
    <div class="slug-line">/${esc(site.slug)}</div>
    <dl class="meta-grid">
      <dt>Storage</dt><dd>${formatBytes(site.size_bytes)}${site.repo_quota_bytes > 0 ? ` of ${formatBytes(site.repo_quota_bytes)}` : " (no limit)"} · ${site.file_count} files</dd>
      <dt>Visibility</dt><dd>${site.repo_visibility === "public" ? "public" : "private (sign-in required)"}</dd>
      <dt>Versions</dt><dd>${site.repo_max_versions > 0 ? `${site.repo_max_versions} per file` : "unlimited"}</dd>
      <dt>Countries</dt><dd>${countries}</dd>
      <dt>Updated</dt><dd>${timeAgo(site.updated_at)}</dd>
      <dt>Aliases</dt><dd>${aliasLine}</dd>
      <dt>Hosts</dt><dd>${hostLine}</dd>
    </dl>
    <div class="action-group">
      <a href="${esc(sitesBase)}/${esc(site.slug)}/" target="_blank" rel="noopener" class="btn btn-sm btn-primary">Open</a>
      <button class="btn btn-sm" data-act="settings">Settings</button>
      <button class="btn btn-sm" data-act="backup">Backup</button>
      <button class="btn btn-sm" data-act="pin">${site.pinned_at ? "Unpin" : "Pin"}</button>
      <button class="btn btn-sm ${site.active ? "btn-danger" : "btn-primary"}" data-act="toggle" style="grid-column:1 / -1">${site.active ? "Disable" : "Enable"}</button>
      ${isSuperAdmin ? '<button class="btn btn-sm btn-danger" data-act="delete" style="grid-column:1 / -1">Delete</button>' : ""}
    </div>
  `;
  el.querySelector('[data-act="settings"]').addEventListener("click", () => showSiteSettings(slug));
  el.querySelector('[data-act="backup"]').addEventListener("click", () => downloadRepositoryBackup(slug));
  el.querySelector('[data-act="pin"]').addEventListener("click", async () => { await toggleSitePinned(slug, !site.pinned_at); loadExplorer(); });
  el.querySelector('[data-act="toggle"]').addEventListener("click", async () => { await toggleSiteActive(slug, !site.active); loadExplorer(); });
  const delBtn = el.querySelector('[data-act="delete"]');
  if (delBtn) delBtn.addEventListener("click", async () => { await confirmDeleteSite(slug); loadExplorer(); });
}

function renderExplorerCollectionActions(site, el) {
  const slug = site.slug;
  const aliasLine = (site.aliases && site.aliases.length) ? site.aliases.map(a => `/${esc(a)}`).join(", ") : '<span class="text-muted">none</span>';
  const hostLine = (site.host_aliases && site.host_aliases.length) ? site.host_aliases.map(h => esc(h)).join(", ") : '<span class="text-muted">none</span>';
  const n = site.collection_count || 0;
  el.innerHTML = `
    <h2>${esc(site.name)}
      <span class="site-badge badge-coll" style="margin-left:6px;vertical-align:middle">Collection</span>
      <span class="site-badge ${site.active ? "badge-active" : "badge-inactive"}" style="margin-left:4px;vertical-align:middle">${site.active ? "Active" : "Inactive"}</span>
    </h2>
    <div class="slug-line">/${esc(site.slug)}</div>
    <dl class="meta-grid">
      <dt>Cards</dt><dd>${n}</dd>
      <dt>Layout</dt><dd>${site.coll_layout === "carousel" ? "carousel" : "grid"}</dd>
      <dt>Updated</dt><dd>${timeAgo(site.updated_at)}</dd>
      <dt>Aliases</dt><dd>${aliasLine}</dd>
      <dt>Hosts</dt><dd>${hostLine}</dd>
    </dl>
    <div class="action-group">
      <a href="${esc(sitesBase)}/${esc(site.slug)}/" target="_blank" rel="noopener" class="btn btn-sm btn-primary">Open</a>
      <button class="btn btn-sm" data-act="cards">Cards</button>
      <button class="btn btn-sm" data-act="settings">Settings</button>
      <button class="btn btn-sm" data-act="pin">${site.pinned_at ? "Unpin" : "Pin"}</button>
      <button class="btn btn-sm ${site.active ? "btn-danger" : "btn-primary"}" data-act="toggle" style="grid-column:1 / -1">${site.active ? "Disable" : "Enable"}</button>
      ${isSuperAdmin ? '<button class="btn btn-sm btn-danger" data-act="delete" style="grid-column:1 / -1">Delete</button>' : ""}
    </div>
  `;
  el.querySelector('[data-act="cards"]').addEventListener("click", () => showSiteSettings(slug, null, null, null, null, null, null, "cards"));
  el.querySelector('[data-act="settings"]').addEventListener("click", () => showSiteSettings(slug));
  el.querySelector('[data-act="pin"]').addEventListener("click", async () => { await toggleSitePinned(slug, !site.pinned_at); loadExplorer(); });
  el.querySelector('[data-act="toggle"]').addEventListener("click", async () => { await toggleSiteActive(slug, !site.active); loadExplorer(); });
  const delBtn = el.querySelector('[data-act="delete"]');
  if (delBtn) delBtn.addEventListener("click", async () => { await confirmDeleteSite(slug); loadExplorer(); });
}

// --- Per-site country picker (used inside Site Settings → Access) ---
//
// Three modes: inherit the global allow-list, allow everyone, or a custom
// list. Returns an object whose value() yields what the settings API expects:
// null (inherit), [] (allow all), or ["US", ...].
const siteCountryList = { all: null, byCode: null };
async function ensureSiteCountryList() {
  if (siteCountryList.all) return;
  const { countries } = await api("/countries");
  siteCountryList.all = countries || [];
  siteCountryList.byCode = new Map(siteCountryList.all.map(c => [c.code, c]));
}
function createSiteCountryPicker(container, allowedCountries) {
  const mode = allowedCountries === null || allowedCountries === undefined ? "inherit" : (allowedCountries === "" ? "all" : "custom");
  let selected = mode === "custom" ? allowedCountries.split(",").map(c => c.trim()).filter(Boolean) : [];
  container.innerHTML = `
    <label>
      Country access
      <select class="site-country-mode">
        <option value="inherit" ${mode === "inherit" ? "selected" : ""}>Use the global allow-list (Settings → Security)</option>
        <option value="all" ${mode === "all" ? "selected" : ""}>Allow visitors from every country</option>
        <option value="custom" ${mode === "custom" ? "selected" : ""}>Only these countries</option>
      </select>
      <small>Applies to this site only. Visitors from anywhere else — and anyone whose country can't be determined — get a 403.</small>
    </label>
    <div class="site-country-custom" ${mode === "custom" ? "" : "hidden"}>
      <div class="chip-box site-country-chips"></div>
      <div class="country-search-wrap">
        <input type="text" class="site-country-search" placeholder="Type a country name or code (e.g. Canada, CA)…" autocomplete="off" spellcheck="false">
        <div class="country-suggest site-country-suggest" hidden></div>
      </div>
    </div>`;
  const modeEl = container.querySelector(".site-country-mode");
  const customEl = container.querySelector(".site-country-custom");
  const chips = container.querySelector(".site-country-chips");
  const search = container.querySelector(".site-country-search");
  const suggest = container.querySelector(".site-country-suggest");
  const label = (code) => { const e = siteCountryList.byCode && siteCountryList.byCode.get(code); return `${flagEmoji(code)} ${e ? e.name : countryName(code)}`; };
  function renderChips() {
    if (!selected.length) { chips.innerHTML = '<span class="text-sm text-muted">No countries yet — nobody can reach this site until you add one.</span>'; return; }
    chips.innerHTML = [...selected].sort((a, b) => label(a).localeCompare(label(b))).map(code =>
      `<span class="chip" data-code="${esc(code)}"><span>${esc(label(code))}</span><button type="button" class="chip-remove" aria-label="Remove">✕</button></span>`).join("");
    chips.querySelectorAll(".chip-remove").forEach(b => b.addEventListener("click", () => {
      selected = selected.filter(c => c !== b.closest(".chip").dataset.code); renderChips();
    }));
  }
  let matches = [], highlighted = 0;
  function renderSuggest() {
    const q = search.value.trim().toLowerCase();
    if (!q || !siteCountryList.all) { suggest.hidden = true; return; }
    matches = siteCountryList.all.filter(c => !selected.includes(c.code) && (c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q)).slice(0, 12);
    highlighted = 0;
    suggest.hidden = false;
    suggest.innerHTML = matches.length
      ? matches.map((c, i) => `<button type="button" class="country-suggest-item ${i === 0 ? "active" : ""}" data-code="${esc(c.code)}">${flagEmoji(c.code)} ${esc(c.name)} <span class="text-muted">${esc(c.code)}</span></button>`).join("")
      : '<div class="country-suggest-item text-muted">No matching country</div>';
    suggest.querySelectorAll("[data-code]").forEach(b => b.addEventListener("mousedown", (e) => { e.preventDefault(); add(b.dataset.code); }));
  }
  function add(code) { if (!selected.includes(code)) selected.push(code); search.value = ""; suggest.hidden = true; renderChips(); search.focus(); }
  modeEl.addEventListener("change", () => { customEl.hidden = modeEl.value !== "custom"; if (modeEl.value === "custom") ensureSiteCountryList().then(renderChips); });
  search.addEventListener("input", renderSuggest);
  search.addEventListener("focus", renderSuggest);
  search.addEventListener("blur", () => setTimeout(() => { suggest.hidden = true; }, 120));
  search.addEventListener("keydown", (e) => {
    if (suggest.hidden || !matches.length) { if (e.key === "Enter") e.preventDefault(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); highlighted = (highlighted + 1) % matches.length; }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlighted = (highlighted - 1 + matches.length) % matches.length; }
    else if (e.key === "Enter") { e.preventDefault(); add(matches[highlighted].code); return; }
    else if (e.key === "Escape") { suggest.hidden = true; return; }
    else return;
    suggest.querySelectorAll(".country-suggest-item").forEach((el, i) => el.classList.toggle("active", i === highlighted));
  });
  ensureSiteCountryList().then(renderChips).catch(() => renderChips());
  return {
    value() {
      if (modeEl.value === "inherit") return null;
      if (modeEl.value === "all") return [];
      return [...selected];
    },
  };
}

// Pin or unpin a site (sorts it to the top of listings, shared across admins).
window.toggleSitePinned = async function (slug, pinned) {
  await api(`/sites/${slug}/${pinned ? "pin" : "unpin"}`, { method: "POST" });
};

function renderExplorerPreview(site) {
  const previewEl = document.getElementById("explorer-preview");
  const urlEl = document.getElementById("explorer-preview-url");
  const openEl = document.getElementById("explorer-preview-open");
  const refreshEl = document.getElementById("explorer-preview-refresh");

  const url = `${sitesBase}/${site.slug}/${site.current_version ? "?_v=" + site.current_version : ""}`;
  urlEl.textContent = url;
  openEl.href = url;
  openEl.hidden = false;
  refreshEl.hidden = false;

  // Hosted sites are served from the same origin as /_admin; if the iframe ran
  // with allow-same-origin, scripts inside could reach window.parent and read
  // the admin's CSRF token to forge requests. Omitting allow-same-origin gives
  // the iframe an opaque origin so same-origin policy blocks that path. Scripts,
  // forms, and popups still work, so the preview remains useful.
  previewEl.innerHTML = `<iframe src="${esc(url)}" loading="lazy" sandbox="allow-scripts allow-forms allow-popups"></iframe>`;

  refreshEl.onclick = () => {
    const iframe = previewEl.querySelector("iframe");
    if (!iframe) return;
    // Append a cache-buster so the iframe actually re-fetches instead of
    // pulling from disk cache (matters after an Upload File).
    const bust = `_r=${Date.now()}`;
    const base = url.includes("?") ? `${url}&${bust}` : `${url}?${bust}`;
    iframe.src = base;
  };
}

window.showSiteDetail = async function (slug) {
  const { site, versions } = await api(`/sites/${slug}`);

  const modal = document.createElement("div");
  modal.className = "modal site-detail-modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content">
      <h2>${esc(site.name)} — Versions</h2>
      <p class="text-sm text-muted mb-2">Current: <code>${site.current_version || "none"}</code></p>
      ${site.current_version ? `
        <div class="snapshot-form">
          <input type="text" id="commit-label" placeholder="Label (optional, e.g. 'first draft')" maxlength="120">
          <textarea id="commit-notes" rows="2" maxlength="2000" placeholder="Release notes (optional) — what's in this snapshot?"></textarea>
          <div style="display:flex;justify-content:flex-end">
            <button class="btn btn-sm btn-primary" id="commit-btn">Snapshot Current</button>
          </div>
        </div>
        <div class="form-error" id="commit-error" style="margin-bottom:8px"></div>
      ` : ""}
      <div class="version-list">
        ${versions.map((v) => `
          <div class="version-item ${v.version === site.current_version ? "active" : ""}" data-version="${esc(v.version)}">
            <div class="version-meta">
              <span class="version-id">${esc(v.version)}${v.label ? ` — ${esc(v.label)}` : ""}${v.mcp_modified ? ' <span class="text-sm text-muted">(edited since)</span>' : ""}</span>
              <span class="version-date">${formatBytes(v.size_bytes)} · ${v.file_count} files · ${timeAgo(v.created_at)}</span>
              ${v.notes ? `<div class="version-notes">${esc(v.notes)}</div>` : ""}
              <div class="version-edit" hidden>
                <input type="text" class="version-edit-label" value="${esc(v.label || "")}" maxlength="120" placeholder="Label">
                <textarea class="version-edit-notes" rows="3" maxlength="2000" placeholder="Release notes">${esc(v.notes || "")}</textarea>
                <div style="display:flex;gap:6px;justify-content:flex-end">
                  <button type="button" class="btn btn-sm btn-ghost version-edit-cancel">Cancel</button>
                  <button type="button" class="btn btn-sm btn-primary version-edit-save">Save</button>
                </div>
                <div class="form-error version-edit-error" style="margin-top:4px;min-height:0"></div>
              </div>
            </div>
            <div class="version-actions">
              <button class="btn btn-sm btn-ghost version-edit-btn" title="Edit label and release notes">${v.notes || v.label ? "Edit notes" : "Add notes"}</button>
              ${v.version !== site.current_version ? `
                <button class="btn btn-sm btn-primary" onclick="activateVersion(${jsArg(slug)}, ${jsArg(v.version)})">Activate</button>
                <button class="btn btn-sm btn-danger" onclick="deleteVersionBtn(${jsArg(slug)}, ${jsArg(v.version)})">Delete</button>
              ` : '<span class="site-badge badge-active">Current</span>'}
            </div>
          </div>
        `).join("")}
      </div>
      <div class="modal-actions mt-4">
        <button class="btn btn-ghost close-modal">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());

  const commitBtn = modal.querySelector("#commit-btn");
  if (commitBtn) {
    commitBtn.addEventListener("click", async () => {
      const errEl = modal.querySelector("#commit-error");
      const label = modal.querySelector("#commit-label").value.trim();
      const notes = modal.querySelector("#commit-notes").value.trim();
      errEl.textContent = "";
      commitBtn.disabled = true;
      try {
        const body = {};
        if (label) body.label = label;
        if (notes) body.notes = notes;
        await api(`/sites/${slug}/commit`, { method: "POST", body: JSON.stringify(body) });
        modal.remove();
        showSiteDetail(slug);
      } catch (err) {
        errEl.textContent = err.message;
        commitBtn.disabled = false;
      }
    });
  }

  // Inline label/notes editor per version.
  modal.querySelectorAll(".version-item").forEach(item => {
    const version = item.dataset.version;
    const editor = item.querySelector(".version-edit");
    const errEl = item.querySelector(".version-edit-error");
    item.querySelector(".version-edit-btn").addEventListener("click", () => {
      editor.hidden = !editor.hidden;
      if (!editor.hidden) item.querySelector(".version-edit-notes").focus();
    });
    item.querySelector(".version-edit-cancel").addEventListener("click", () => { editor.hidden = true; errEl.textContent = ""; });
    item.querySelector(".version-edit-save").addEventListener("click", async () => {
      errEl.textContent = "";
      const label = item.querySelector(".version-edit-label").value.trim();
      const notes = item.querySelector(".version-edit-notes").value.trim();
      try {
        await api(`/sites/${slug}/versions/${version}/meta`, {
          method: "POST",
          body: JSON.stringify({ label: label || null, notes: notes || null }),
        });
        modal.remove();
        showSiteDetail(slug);
      } catch (err) { errEl.textContent = err.message; }
    });
  });
};

window.activateVersion = async function (slug, version) {
  await api(`/sites/${slug}/versions/${version}/activate`, { method: "POST" });
  document.querySelector(".site-detail-modal")?.remove();
  loadSites();
};

window.deleteVersionBtn = async function (slug, version) {
  if (!confirm(`Delete version ${version}?`)) return;
  try {
    await api(`/sites/${slug}/versions/${version}`, { method: "DELETE" });
    document.querySelector(".site-detail-modal")?.remove();
    showSiteDetail(slug);
  } catch (err) { alert(err.message); }
};

// --- Collection settings (General look + Cards editor) ---
//
// Look settings (name, description, layout, colour) save with the modal's
// Save button like every other site. Images and cards save as you go: each
// upload, add, remove, or reorder is persisted immediately, and a card's
// title/description when its field loses focus.
function collectionSettingsPanels(slug, site, siteName) {
  const imgPreview = (kind, has) => has
    ? `<img src="${esc(sitesBase)}/${esc(slug)}/_collection/${kind}?t=${Date.now()}" alt="">`
    : `<span class="text-sm text-muted">No ${kind === "banner" ? "banner" : "background image"} set.</span>`;
  const imageRow = (kind, has, label) => `
          <div class="coll-img-preview" data-coll-preview="${kind}" style="margin-bottom:8px">${imgPreview(kind, has)}</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input type="file" data-coll-file="${kind}" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <button type="button" class="btn btn-sm" data-coll-upload="${kind}">${has ? `Replace ${label}` : `Upload ${label}`}</button>
            <button type="button" class="btn btn-sm btn-danger" data-coll-remove="${kind}" ${has ? "" : "hidden"}>Remove</button>
            <span class="text-sm" data-coll-status="${kind}"></span>
          </div>`;
  return `
        <div class="settings-tab-panel active" data-panel="general">
          <label>
            Display Name
            <input type="text" id="settings-name" value="${esc(siteName || "")}" maxlength="200" placeholder="Shown as the collection's title">
            <small>The page heading and browser title. To change the slug (<code>/${esc(slug)}/</code>), use the Aliases tab.</small>
          </label>
          <label>
            Description <small>(optional, shown under the title)</small>
            <textarea id="settings-coll-description" rows="2" maxlength="1000">${esc(site.coll_description || "")}</textarea>
          </label>
          <label style="margin-bottom:4px">Layout</label>
          <div class="coll-layout-choice">
            <label><input type="radio" name="settings-coll-layout" value="grid" ${site.coll_layout !== "carousel" ? "checked" : ""}> <span><strong>Grid</strong><br><small style="margin:0">Cards in tidy rows</small></span></label>
            <label><input type="radio" name="settings-coll-layout" value="carousel" ${site.coll_layout === "carousel" ? "checked" : ""}> <span><strong>Carousel</strong><br><small style="margin:0">A 3D card flow you swipe through</small></span></label>
          </div>
          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label style="margin-bottom:4px">Background color</label>
          <div class="coll-color-row">
            <input type="checkbox" id="settings-coll-bg-custom" ${site.coll_bg_color ? "checked" : ""} style="width:auto;margin:0">
            <input type="color" id="settings-coll-bg-color" value="${esc(site.coll_bg_color || "#f4f5f8")}" ${site.coll_bg_color ? "" : "disabled"}>
            <span class="text-sm text-muted">Custom color (otherwise a soft light grey). Heading text switches to white on dark colors.</span>
          </div>
          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Background image
            <small>Covers the whole page behind the cards and stays put while visitors scroll; the heading gets a dark glass panel so it stays readable. A large landscape image (2400 × 1600 px) works best. PNG, JPEG, WebP, or GIF up to 8 MB. Saved as soon as you upload.</small>
          </label>
          ${imageRow("background", !!site.coll_bg_image, "background")}
          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Banner image
            <small>A full-width strip across the top of the page. <strong>Best at 5:1 — 1600 × 320 px, or 2400 × 480 px for high-DPI screens.</strong> The top and bottom may be cropped slightly on very wide or narrow screens, so keep the subject centred. Saved as soon as you upload.</small>
          </label>
          ${imageRow("banner", !!site.coll_banner, "banner")}
        </div>
        <div class="settings-tab-panel" data-panel="cards">
          <label>
            Cards
            <small>Each card links to one of your sites or repositories. Drag the handle (or use the arrows) to set the order. Titles, links, and descriptions are optional — leave them blank to use the site's own name, its address (its custom domain when it has one), and a public repository's description. Set a link to send visitors somewhere else, such as the domain your app runs on. A card without a picture gets a colored tile with its initials; a public repository's banner is used automatically. <strong>Changes here save automatically.</strong></small>
          </label>
          <div class="coll-items" id="coll-items"><div class="text-sm text-muted">Loading…</div></div>
          <div class="coll-add">
            <select id="coll-add-select"><option value="">Loading sites…</option></select>
            <button type="button" class="btn btn-sm btn-primary" id="coll-add-btn">Add card</button>
          </div>
          <div class="form-error" id="coll-items-error" style="margin-top:6px"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px">
            <span class="text-sm text-muted" id="coll-items-status"></span>
            <a href="${esc(sitesBase)}/${esc(slug)}/" target="_blank" rel="noopener" class="btn btn-sm">Open collection ↗</a>
          </div>
        </div>`;
}

// Where a card leads when no link is set: the site's first custom domain,
// else its path on the sites hostname.
function collDefaultLink(i) {
  const site = collSitesBySlug.get(i.item_slug);
  if (site && site.host_aliases && site.host_aliases.length) return `https://${site.host_aliases[0]}/`;
  return `/${i.item_slug}/`;
}
const collSitesBySlug = new Map();

function collInitials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
}
function collHue(slug) {
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

function mountCollectionSettings(modal, slug, site) {
  // --- Background color toggle ---
  const bgCustom = modal.querySelector("#settings-coll-bg-custom");
  const bgColor = modal.querySelector("#settings-coll-bg-color");
  bgCustom.addEventListener("change", () => { bgColor.disabled = !bgCustom.checked; });

  // --- Banner / background images (saved immediately) ---
  for (const kind of ["banner", "background"]) {
    const fileEl = modal.querySelector(`[data-coll-file="${kind}"]`);
    const uploadBtn = modal.querySelector(`[data-coll-upload="${kind}"]`);
    const removeBtn = modal.querySelector(`[data-coll-remove="${kind}"]`);
    const statusEl = modal.querySelector(`[data-coll-status="${kind}"]`);
    const previewEl = modal.querySelector(`[data-coll-preview="${kind}"]`);
    const label = kind === "banner" ? "banner" : "background";
    uploadBtn.addEventListener("click", () => fileEl.click());
    fileEl.addEventListener("change", async () => {
      const file = fileEl.files && fileEl.files[0];
      if (!file) return;
      statusEl.style.color = "";
      statusEl.textContent = "Uploading…";
      try {
        await uploadBinary(`/sites/${slug}/collection/${kind}`, file);
        statusEl.textContent = "Saved.";
        previewEl.innerHTML = `<img src="${esc(sitesBase)}/${esc(slug)}/_collection/${kind}?t=${Date.now()}" alt="">`;
        uploadBtn.textContent = `Replace ${label}`;
        removeBtn.hidden = false;
      } catch (e) { statusEl.textContent = e.message; statusEl.style.color = "var(--danger)"; }
      fileEl.value = "";
    });
    removeBtn.addEventListener("click", async () => {
      try {
        await api(`/sites/${slug}/collection/${kind}`, { method: "DELETE" });
        previewEl.innerHTML = `<span class="text-sm text-muted">No ${kind === "banner" ? "banner" : "background image"} set.</span>`;
        uploadBtn.textContent = `Upload ${label}`;
        removeBtn.hidden = true;
        statusEl.textContent = "";
      } catch (e) { statusEl.textContent = e.message; statusEl.style.color = "var(--danger)"; }
    });
  }

  // --- Cards editor ---
  const listEl = modal.querySelector("#coll-items");
  const addSelect = modal.querySelector("#coll-add-select");
  const addBtn = modal.querySelector("#coll-add-btn");
  const errEl = modal.querySelector("#coll-items-error");
  const statusEl = modal.querySelector("#coll-items-status");
  let items = [];
  let candidates = [];   // sites this account can add
  let saving = Promise.resolve();

  const setStatus = (msg) => { statusEl.textContent = msg; };

  // Serialize saves so a fast sequence of moves lands in order.
  function persist() {
    const payload = items.map(i => ({ slug: i.item_slug, title: i.title || null, blurb: i.blurb || null, url: i.url || null }));
    errEl.textContent = "";
    setStatus("Saving…");
    saving = saving.then(async () => {
      try {
        const res = await api(`/sites/${slug}/collection/items`, { method: "PUT", body: JSON.stringify({ items: payload }) });
        items = res.items;
        setStatus("All changes saved.");
      } catch (e) {
        errEl.textContent = e.message;
        setStatus("");
        await reload();
      }
      render();
    });
    return saving;
  }

  async function reload() {
    try { items = (await api(`/sites/${slug}/collection/items`)).items; } catch (e) { errEl.textContent = e.message; }
  }

  function thumb(i) {
    if (i.has_image) return `<img src="${esc(sitesBase)}/${esc(slug)}/_collection/card/${esc(i.item_slug)}?t=${Date.now()}" alt="">`;
    const h = collHue(i.item_slug);
    return `<span style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,hsl(${h} 70% 55%),hsl(${h + 40} 65% 42%))">${esc(collInitials(i.title || i.name))}</span>`;
  }

  function renderAddOptions() {
    const inList = new Set(items.map(i => i.item_slug));
    const avail = candidates.filter(c => !inList.has(c.slug));
    addSelect.innerHTML = avail.length
      ? `<option value="">Choose a site or repository…</option>` + avail.map(c =>
          `<option value="${esc(c.slug)}">${esc(c.name)} — /${esc(c.slug)}${c.site_type === "repository" ? " (repository)" : ""}${c.active ? "" : " (disabled)"}</option>`).join("")
      : `<option value="">${candidates.length ? "Every site is already in this collection" : "No sites or repositories to add yet"}</option>`;
    addSelect.disabled = addBtn.disabled = !avail.length;
  }

  function render() {
    renderAddOptions();
    if (!items.length) {
      listEl.innerHTML = '<div class="text-sm text-muted">No cards yet. Pick a site or repository below to add the first one.</div>';
      return;
    }
    listEl.innerHTML = items.map((i, idx) => `
      <div class="coll-item${i.active ? "" : " inactive"}" data-idx="${idx}">
        <span class="coll-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
        <div class="coll-thumb">${thumb(i)}</div>
        <div class="coll-fields">
          <div><span class="coll-name">${esc(i.name)}</span> <span class="coll-sub">/${esc(i.item_slug)} · ${i.site_type === "repository" ? "Repository" : "Site"}${i.active ? "" : " · disabled, hidden on the page"}</span></div>
          <input type="text" data-field="title" maxlength="120" placeholder="Card title (default: ${esc(i.name)})" value="${esc(i.title || "")}">
          <input type="url" data-field="url" maxlength="2000" placeholder="Link (default: ${esc(collDefaultLink(i))})" value="${esc(i.url || "")}">
          <textarea data-field="blurb" rows="1" maxlength="500" placeholder="${esc(i.description ? "Default: " + i.description.slice(0, 80) + (i.description.length > 80 ? "…" : "") : "Short description (optional)")}">${esc(i.blurb || "")}</textarea>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
            <input type="file" data-card-file accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <button type="button" class="btn btn-sm" data-card-upload>${i.image ? "Replace picture" : "Add picture"}</button>
            ${i.image ? '<button type="button" class="btn btn-sm" data-card-clear>Remove picture</button>' : ""}
            <span class="text-sm text-muted" data-card-status></span>
          </div>
        </div>
        <div class="coll-buttons">
          <button type="button" class="btn btn-sm" data-move="-1" title="Move up" aria-label="Move up" ${idx === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="btn btn-sm" data-move="1" title="Move down" aria-label="Move down" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="btn btn-sm btn-danger" data-remove title="Remove from collection" aria-label="Remove">✕</button>
        </div>
      </div>`).join("");

    listEl.querySelectorAll(".coll-item").forEach(row => {
      const idx = Number(row.dataset.idx);
      const item = items[idx];
      row.querySelectorAll("[data-field]").forEach(input => {
        input.addEventListener("change", () => {
          item[input.dataset.field] = input.value.trim();
          persist();
        });
      });
      row.querySelectorAll("[data-move]").forEach(btn => btn.addEventListener("click", () => {
        const to = idx + Number(btn.dataset.move);
        if (to < 0 || to >= items.length) return;
        items.splice(to, 0, items.splice(idx, 1)[0]);
        render();
        persist();
      }));
      row.querySelector("[data-remove]").addEventListener("click", () => {
        if (item.image && !confirm(`Remove "${item.title || item.name}"? Its custom picture will be deleted.`)) return;
        items.splice(idx, 1);
        render();
        persist();
      });
      const fileEl = row.querySelector("[data-card-file]");
      const cardStatus = row.querySelector("[data-card-status]");
      row.querySelector("[data-card-upload]").addEventListener("click", () => fileEl.click());
      fileEl.addEventListener("change", async () => {
        const file = fileEl.files && fileEl.files[0];
        if (!file) return;
        cardStatus.textContent = "Uploading…";
        try {
          await saving;
          await uploadBinary(`/sites/${slug}/collection/items/${item.item_slug}/image`, file);
          await reload();
          render();
          setStatus("Picture saved.");
        } catch (e) { cardStatus.textContent = e.message; cardStatus.style.color = "var(--danger)"; }
      });
      row.querySelector("[data-card-clear]")?.addEventListener("click", async () => {
        try {
          await api(`/sites/${slug}/collection/items/${item.item_slug}/image`, { method: "DELETE" });
          await reload();
          render();
          setStatus("Picture removed.");
        } catch (e) { cardStatus.textContent = e.message; }
      });

      // Drag to reorder, started only from the handle so text fields stay
      // selectable.
      const grip = row.querySelector(".coll-grip");
      grip.addEventListener("mousedown", () => { row.draggable = true; });
      grip.addEventListener("touchstart", () => { row.draggable = true; }, { passive: true });
      row.addEventListener("dragstart", (e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(idx));
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => {
        row.draggable = false;
        row.classList.remove("dragging");
        listEl.querySelectorAll(".drop-before,.drop-after").forEach(r => r.classList.remove("drop-before", "drop-after"));
      });
      row.addEventListener("dragover", (e) => {
        e.preventDefault();
        const after = e.offsetY > row.offsetHeight / 2 || e.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
        row.classList.toggle("drop-after", after);
        row.classList.toggle("drop-before", !after);
      });
      row.addEventListener("dragleave", () => row.classList.remove("drop-before", "drop-after"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        const from = Number(e.dataTransfer.getData("text/plain"));
        const after = row.classList.contains("drop-after");
        row.classList.remove("drop-before", "drop-after");
        if (!Number.isInteger(from) || from === idx) return;
        const moved = items.splice(from, 1)[0];
        let to = idx + (after ? 1 : 0);
        if (from < to) to--;
        items.splice(to, 0, moved);
        render();
        persist();
      });
    });
  }

  addBtn.addEventListener("click", () => {
    const pick = candidates.find(c => c.slug === addSelect.value);
    if (!pick) return;
    items.push({ item_slug: pick.slug, name: pick.name, site_type: pick.site_type, active: pick.active, title: null, blurb: null, url: null, image: null, has_image: false, description: pick.repo_description || null });
    render();
    persist();
  });

  // Enter in a card field saves that field instead of submitting the modal.
  modal.querySelector('[data-panel="cards"]').addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); e.target.blur(); }
  });

  (async () => {
    await reload();
    try {
      const { sites } = await api("/sites");
      candidates = sites.filter(s => (s.site_type === "web" || s.site_type === "repository") && s.slug !== slug);
      for (const s of sites) collSitesBySlug.set(s.slug, s);
    } catch (_) {}
    render();
  })();
}

// POST raw bytes (an image) to an admin endpoint.
async function uploadBinary(path, file) {
  const res = await fetch(`${API}${path}`, { method: "POST", headers: { "X-CSRF-Token": csrfToken, "Content-Type": file.type || "application/octet-stream" }, body: file });
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok) {
    if (handleSessionLost(res, path)) throw new Error("Session ended — please sign in again");
    throw new Error(data.error || "Upload failed");
  }
  return data;
}

window.showSiteSettings = async function (slug, rootDir, spa, mcpEnabled, mcpReadOnly, mcpAutoCommit, cmsEnabled, initialTab) {
  // Always re-fetch the site so the modal reflects the current DB state. The
  // caller's data may be stale: after a prior save, only the originating view
  // (sites or explorer) gets refreshed, so opening Settings from the other
  // view would otherwise show pre-save values and look like checkboxes "lost"
  // their state.
  let aliases = [];
  let hostAliases = [];
  let siteName = slug;
  let siteRecord = null;
  try {
    const data = await api(`/sites/${slug}`);
    if (data && data.site) {
      const s = data.site;
      siteRecord = s;
      rootDir = s.root_dir;
      spa = s.spa;
      mcpEnabled = s.mcp_enabled;
      mcpReadOnly = s.mcp_read_only;
      mcpAutoCommit = s.mcp_auto_commit;
      cmsEnabled = s.cms_enabled;
      siteName = s.name || slug;
    }
    aliases = (data && data.aliases) || [];
    hostAliases = (data && data.host_aliases) || [];
  } catch (_) {}
  // Group membership (administrators edit it; site users don't see it).
  let allGroups = [];
  let memberOf = new Set();
  if (isSuperAdmin) {
    try {
      const [g, m] = await Promise.all([api("/site-groups"), api(`/sites/${slug}/groups`)]);
      allGroups = g.groups || [];
      memberOf = new Set(m.group_ids || []);
    } catch (_) {}
  }

  const isRepo = !!siteRecord && siteRecord.site_type === "repository";
  const isColl = !!siteRecord && siteRecord.site_type === "collection";
  const kindWord = isRepo ? "repository" : isColl ? "collection" : "site";
  const collPanels = isColl ? collectionSettingsPanels(slug, siteRecord, siteName) : "";
  const repoGeneralPanel = isRepo ? `
        <div class="settings-tab-panel active" data-panel="general">
          <label>
            Display Name
            <input type="text" id="settings-name" value="${esc(siteName || "")}" maxlength="200" placeholder="Friendly name shown as the repository title">
            <small>Shown as the title of the repository page and in the admin. To change the slug (<code>/${esc(slug)}/</code>), use the Aliases tab.</small>
          </label>
          <label>
            Description <small>(optional, shown under the title)</small>
            <textarea id="settings-repo-description" rows="2" maxlength="1000">${esc(siteRecord.repo_description || "")}</textarea>
          </label>
          <label>
            Who can view
            <select id="settings-repo-visibility">
              <option value="private" ${siteRecord.repo_visibility !== "public" ? "selected" : ""}>Private — signed-in administrators and assigned site users</option>
              <option value="public" ${siteRecord.repo_visibility === "public" ? "selected" : ""}>Public — anyone with the link can browse and download</option>
            </select>
            <small>Uploading, editing, and deleting always require signing in with a Hoster account that has access to this site.</small>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <label>
              Storage limit
              ${(() => {
                const q = siteRecord.repo_quota_bytes || 0;
                const unit = q >= 1024 ** 4 && q % (1024 ** 4) === 0 ? "TB" : q >= 1024 ** 3 ? "GB" : "MB";
                const val = +(q / QUOTA_UNITS[unit]).toFixed(2);
                return `<span class="size-field">
                  <input type="number" class="num-input" id="settings-repo-quota" min="0" step="any" value="${val}">
                  <select id="settings-repo-quota-unit" aria-label="Storage limit unit">${Object.keys(QUOTA_UNITS).map(u => `<option ${u === unit ? "selected" : ""}>${u}</option>`).join("")}</select>
                </span>`;
              })()}
              <small>0 = no limit. The total for the whole repository, counting every stored version; a single file can be up to 2 GB.</small>
            </label>
            <label>
              Versions kept per file
              <input type="number" class="num-input" id="settings-repo-versions" min="0" max="1000" value="${siteRecord.repo_max_versions ?? 20}">
              <small>0 = keep every version</small>
            </label>
          </div>
          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Banner image
            <small>Shown as a full-width strip across the top of the repository page. <strong>Best at a 5:1 aspect ratio — 1600 × 320 px, or 2400 × 480 px for sharp high-DPI screens.</strong> The image always spans the full page width; on very wide or very narrow screens a little of the top and bottom is cropped (from the centre), so keep the subject in the middle. PNG, JPEG, WebP, or GIF up to 8 MB.</small>
          </label>
          <div id="settings-banner-preview" style="margin-bottom:8px">${siteRecord.repo_banner ? `<img src="${esc(sitesBase)}/${esc(slug)}/_repo/banner?t=${Date.now()}" alt="" style="max-width:100%;max-height:120px;border-radius:6px;border:1px solid var(--border)">` : '<span class="text-sm text-muted">No banner set.</span>'}</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input type="file" id="settings-banner-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
            <button type="button" class="btn btn-sm" id="settings-banner-upload">${siteRecord.repo_banner ? "Replace banner" : "Upload banner"}</button>
            ${siteRecord.repo_banner ? '<button type="button" class="btn btn-sm btn-danger" id="settings-banner-remove">Remove</button>' : ""}
            <span class="text-sm" id="settings-banner-status"></span>
          </div>
        </div>
        <div class="settings-tab-panel" data-panel="apikeys">
          <label>
            API keys
            <small>Keys let an external app (a CRM, an integration) browse and search <strong>this repository only</strong> and create share links to its files, through <code>/api/v1</code>. A key can never reach another repository or anything else on Hoster. Each key is shown once, when it's created.</small>
          </label>
          <div id="settings-apikeys-list" class="text-sm text-muted">Loading…</div>
          <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">
          <label>New key</label>
          <div style="display:grid;grid-template-columns:1fr 120px auto;gap:6px;align-items:center">
            <input type="text" id="settings-apikey-label" placeholder="Label, e.g. CRM production" maxlength="100" autocomplete="off">
            <select id="settings-apikey-expires" title="When the key stops working">
              <option value="90">90 days</option>
              <option value="180">180 days</option>
              <option value="365" selected>1 year</option>
              <option value="">Never</option>
            </select>
            <button type="button" class="btn btn-sm btn-primary" id="settings-apikey-create">Create key</button>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-weight:normal;margin:8px 0 0;flex-direction:row;color:var(--text)">
            <input type="checkbox" id="settings-apikey-share" checked style="width:auto;margin:0"> May create and revoke share links
          </label>
          <div class="form-error" id="settings-apikey-error" style="margin-top:4px"></div>
        </div>
        <div class="settings-tab-panel" data-panel="backup">
          <label>
            Backup
            <small>Download a ZIP containing every current document (readable as plain files) plus the full version history and metadata Hoster needs to restore it.</small>
          </label>
          <div id="settings-repo-stats" class="text-sm text-muted" style="margin-bottom:8px">Loading…</div>
          <button type="button" class="btn btn-sm" id="settings-repo-backup-btn">Download backup (.zip)</button>
          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Restore
            <small style="color:var(--danger)">Replaces every document, folder, and version in this repository with the archive's contents. Administrators only; your password is required.</small>
          </label>
          <div class="file-drop" id="settings-repo-restore-drop" style="padding:14px">
            <input type="file" id="settings-repo-restore-file" accept=".zip">
            <p>Drop a repository backup <strong>.zip</strong> here or click to browse</p>
          </div>
          <input type="password" id="settings-repo-restore-password" placeholder="Your password" autocomplete="current-password" style="margin:8px 0">
          <button type="button" class="btn btn-sm btn-danger" id="settings-repo-restore-btn" disabled>Restore from backup</button>
          <div class="form-error" id="settings-repo-restore-error"></div>
          <div class="form-success" id="settings-repo-restore-success"></div>
        </div>` : "";

  const modal = document.createElement("div");
  modal.className = "modal site-settings-modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content">
      <h2>${isRepo ? "Repository Settings" : isColl ? "Collection Settings" : "Site Settings"} — ${esc(slug)}</h2>
      <div class="settings-tabs" role="tablist">
        <button type="button" class="settings-tab active" role="tab" data-tab="general">General</button>
        ${isColl ? '<button type="button" class="settings-tab" role="tab" data-tab="cards">Cards</button>' : ""}
        ${isRepo || isColl ? "" : '<button type="button" class="settings-tab" role="tab" data-tab="mcp">MCP</button>'}
        <button type="button" class="settings-tab" role="tab" data-tab="access">Access</button>
        ${isRepo ? "" : '<button type="button" class="settings-tab" role="tab" data-tab="protection">Protection</button>'}
        ${isSuperAdmin ? '<button type="button" class="settings-tab" role="tab" data-tab="users">Users</button>' : ""}
        <button type="button" class="settings-tab" role="tab" data-tab="aliases">Aliases</button>
        ${isRepo ? '<button type="button" class="settings-tab" role="tab" data-tab="apikeys">API Keys</button>' : ""}
        ${isRepo ? '<button type="button" class="settings-tab" role="tab" data-tab="backup">Backup</button>' : isColl ? "" : '<button type="button" class="settings-tab" role="tab" data-tab="cms">CMS</button>'}
      </div>
      <form id="site-settings-form">
        ${repoGeneralPanel}${collPanels}
        <div class="settings-tab-panel" data-panel="access">
          ${isRepo ? `
          <label>
            Signing in on the repository page
            <small>The repository's own sign-in accepts every Hoster account: username and password (plus the account's authentication code when 2FA is on), or a <strong>passkey</strong>. A "Sign in with a passkey" button appears automatically on the sign-in dialog and on the private-repository gate whenever an account has registered a passkey for this hostname (Settings → Account → Passkeys). Passkeys are bound to the hostname, so register one on each address you use — including any custom domain aliased to this repository.</small>
          </label>
          <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">` : ""}
          <div id="settings-access-countries"></div>
          <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row">
            <input type="checkbox" id="settings-block-ai" ${siteRecord && siteRecord.block_ai_bots ? "checked" : ""} style="width:auto;margin:0">
            <span>Refuse AI crawlers <small style="display:inline;margin:0">(GPTBot, ClaudeBot, CCBot, PerplexityBot, Bytespider, and similar get a 403; search engines and link previews are unaffected)</small></span>
          </label>
        </div>
        ${isRepo ? "" : `
        <div class="settings-tab-panel" data-panel="protection">
          <label>
            Access codes
            <small>Put a simple code in front of the whole site (<code>/</code>) or a folder such as <code>/members/</code>. Each protected path can have several codes — give each audience its own, and the Logs page shows which code a visitor used. Visitors enter the code once and stay unlocked on that browser for the session length you choose. Changes apply immediately; editing or deleting a code signs out everyone who used it.</small>
          </label>
          <div id="settings-protection-list" class="text-sm text-muted">Loading…</div>
          <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">
          <label>Protect a path</label>
          <div style="display:grid;grid-template-columns:1fr 1fr 110px auto;gap:6px;align-items:center">
            <input type="text" id="settings-protect-path" placeholder="/ or /members/" autocomplete="off">
            <input type="text" id="settings-protect-label" placeholder="Heading (optional)" maxlength="120">
            <select id="settings-protect-days" title="How long a visitor stays unlocked">
              <option value="1">1 day</option>
              <option value="7">7 days</option>
              <option value="30" selected>30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </select>
            <button type="button" class="btn btn-sm btn-primary" id="settings-protect-add">Protect</button>
          </div>
          <div class="form-error" id="settings-protect-error" style="margin-top:4px"></div>
          <p class="text-sm text-muted" style="margin-top:10px">Good to know: protected pages don't get link previews when shared, and search engines are told not to index them. On a single-page app, protecting a route folder only guards URLs under it — the app's own scripts stay public.</p>
        </div>`}
        ${isSuperAdmin ? `
        <div class="settings-tab-panel" data-panel="users">
          <label>
            Who can manage this ${kindWord}
            <small>${isRepo
              ? "Administrators can always upload, edit, and delete here. Site users you grant below can too (and can view it even when it's private). Everyone else gets the public view, or nothing if the repository is private."
              : isColl
              ? "Administrators can always manage every collection. Site users you grant below can edit this collection's look and cards — reorder or remove any card, and add sites they manage themselves."
              : "Administrators can always manage every site. Site users you grant below see this site in their admin panel and can update its files, versions, and settings — but can't create or delete sites."}
          </small>
          </label>
          <div id="settings-users-list" class="text-sm text-muted">Loading…</div>
          <hr style="border:none;border-top:1px solid var(--border);margin:14px 0">
          <label>
            Add a new site user with access
            <small>Creates the account and grants it this ${kindWord} right away. They sign in with these credentials${isRepo ? " — on the repository page or at /_admin" : " at /_admin"}.</small>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:6px;align-items:start">
            <input type="text" id="settings-user-new-name" placeholder="username or email" pattern="[A-Za-z0-9._+\\-]{1,64}(@[A-Za-z0-9\\-]+(\\.[A-Za-z0-9\\-]+)+)?" title="A handle or an email address" autocomplete="off">
            <input type="password" id="settings-user-new-password" placeholder="password (min 8 chars)" minlength="8" autocomplete="new-password">
            <button type="button" class="btn btn-sm" id="settings-user-generate-btn" title="Fill in a random 16-character password">Generate</button>
            <button type="button" class="btn btn-sm btn-primary" id="settings-user-add-btn">Add</button>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-weight:normal;margin:8px 0 0;flex-direction:row;color:var(--text)">
            <input type="checkbox" id="settings-user-must-change" checked style="width:auto;margin:0"> Require a new password at first sign-in
          </label>
          <div class="form-error" id="settings-users-error" style="margin-top:4px"></div>
          <p class="text-sm text-muted" style="margin-top:10px">Passwords, 2FA, and administrator rights for every account are managed under <a href="#" id="settings-users-go">Settings → Users</a>.</p>
        </div>` : ""}
        ${isRepo || isColl ? "" : `
        <div class="settings-tab-panel active" data-panel="general">
          <label>
            Display Name
            <input type="text" id="settings-name" value="${esc(siteName || "")}" maxlength="200" placeholder="Friendly name shown in the admin">
            <small>The site's label in the admin. To change the slug (URL <code>/${esc(slug)}/</code> and MCP identity), use the Aliases tab.</small>
          </label>
          <label>
            Root Directory
            <input type="text" id="settings-root-dir" value="${esc(rootDir || "")}" placeholder="e.g. browser, dist, build (leave empty for top level)">
            <small>Subdirectory containing index.html (or index.htm). Auto-detected for Angular/React/Vue builds.</small>
          </label>
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row">
            <input type="checkbox" id="settings-spa" ${spa ? "checked" : ""} style="width:auto;margin:0">
            <span>SPA Mode <small style="display:inline;margin:0">(serve index.html for all unmatched routes)</small></span>
          </label>

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Export
            <small>Download the site's <strong>current version</strong> as a ZIP. Other versions are not included.</small>
          </label>
          <button type="button" class="btn btn-sm" id="settings-download-btn">Download current version (.zip)</button>
        </div>
        `}

        ${isRepo || isColl ? "" : `
        <div class="settings-tab-panel" data-panel="mcp">
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row">
            <input type="checkbox" id="settings-mcp" ${mcpEnabled ? "checked" : ""} style="width:auto;margin:0">
            <span>MCP Access <small style="display:inline;margin:0">(allow AI tools to access site files via MCP)</small></span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row;margin-left:28px">
            <input type="checkbox" id="settings-mcp-readonly" ${mcpReadOnly ? "checked" : ""} style="width:auto;margin:0">
            <span>Read Only <small style="display:inline;margin:0">(block write and delete operations)</small></span>
          </label>
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row;margin-left:28px">
            <input type="checkbox" id="settings-mcp-autocommit" ${mcpAutoCommit ? "checked" : ""} style="width:auto;margin:0">
            <span>Auto-snapshot before AI edits <small style="display:inline;margin:0">(freeze the current version the first time MCP writes to it, preserving a rollback point)</small></span>
          </label>

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Site Delegates
            <small>Per-site OAuth credentials you can share with collaborators. Each delegate authorizes via the OAuth consent screen using their own password — they can only access this site, never <code>/_admin</code> or other sites.</small>
          </label>
          <div id="settings-delegates-list" style="margin-bottom:8px"></div>
          <div style="display:grid;grid-template-columns:1fr 1fr 110px auto;gap:6px;align-items:center">
            <input type="text" id="settings-delegate-label" placeholder="Label (e.g. 'Joe')" maxlength="60" pattern="[\\w .@\\-]+">
            <input type="password" id="settings-delegate-password" placeholder="Password (min 8 chars)" minlength="8">
            <select id="settings-delegate-expires">
              <option value="30">30 days</option>
              <option value="90" selected>90 days</option>
              <option value="365">1 year</option>
              <option value="">Never</option>
            </select>
            <button type="button" class="btn btn-sm btn-primary" id="add-delegate-btn">Add</button>
          </div>
          <div class="form-error" id="delegate-error" style="margin-top:4px"></div>
        </div>
        `}

        <div class="settings-tab-panel" data-panel="aliases">
          <label>
            Aliases
            <small>Alternative URL paths that serve this site's content.</small>
          </label>
          <div id="settings-aliases-list" style="margin-bottom:8px">
            ${aliases.length ? aliases.map(a => `
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px" data-alias="${esc(a)}">
                <code style="flex:1">/${esc(a)}</code>
                <button type="button" class="btn btn-sm btn-danger remove-alias-btn">Remove</button>
              </div>
            `).join("") : '<div class="text-sm text-muted" id="no-aliases-msg">No aliases configured.</div>'}
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <input type="text" id="settings-new-alias" placeholder="e.g. ecg" style="flex:1" pattern="[a-z0-9][a-z0-9\\-]*[a-z0-9]?">
            <button type="button" class="btn btn-sm btn-primary" id="add-alias-btn">Add Alias</button>
          </div>
          <div class="form-error" id="alias-error" style="margin-top:4px"></div>

          <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
          <label>
            Host Aliases
            <small>Custom domains that map to this site. Requests to <code>example.com/about</code> will serve the same content as <code>/${esc(slug)}/about</code> on this server. Configure your DNS / Cloudflare Tunnel to route the hostname here.</small>
          </label>
          <div id="settings-host-aliases-list" style="margin-bottom:8px">
            ${hostAliases.length ? hostAliases.map(h => `
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px" data-host-alias="${esc(h)}">
                <code style="flex:1">${esc(h)}</code>
                <button type="button" class="btn btn-sm btn-danger remove-host-alias-btn">Remove</button>
              </div>
            `).join("") : '<div class="text-sm text-muted" id="no-host-aliases-msg">No host aliases configured.</div>'}
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <input type="text" id="settings-new-host-alias" placeholder="e.g. example.com" style="flex:1">
            <button type="button" class="btn btn-sm btn-primary" id="add-host-alias-btn">Add Host</button>
          </div>
          <div class="form-error" id="host-alias-error" style="margin-top:4px"></div>
        </div>

        ${isRepo || isColl ? "" : `
        <div class="settings-tab-panel" data-panel="cms">
          <label style="display:flex;align-items:center;gap:10px;flex-direction:row">
            <input type="checkbox" id="settings-cms" ${cmsEnabled ? "checked" : ""} style="width:auto;margin:0">
            <span>CMS <small style="display:inline;margin:0">(enable a JSON-driven blog/content system for this site)</small></span>
          </label>
          <p class="text-sm text-muted" style="margin-left:28px;margin-top:4px;line-height:1.45">
            When enabled, a <code>.cms/</code> directory is laid down in this site containing a zero-dependency JS library, two HTML page templates, and sample content. Posts are JSON files — edit them directly or have an AI tool write them via MCP. <strong>No build step.</strong>
          </p>

          <div id="cms-status-block" style="margin-top:16px;margin-left:28px"></div>

          <div class="form-error" id="cms-error" style="margin-top:4px;margin-left:28px"></div>
        </div>
        `}

        <div class="modal-actions" style="margin-top:16px">
          <button type="button" class="btn btn-ghost close-modal">Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
        <div class="form-error" id="settings-error"></div>
      </form>
    </div>
  `;

  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());

  // --- Groups (General tab, administrators) ---
  const generalPanel = modal.querySelector('.settings-tab-panel[data-panel="general"]');
  if (isSuperAdmin && generalPanel) {
    const block = document.createElement("div");
    block.innerHTML = `
      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">
      <label>Groups
        <small>Filter buttons on the Sites page. A ${kindWord} can be in any number of groups.</small>
      </label>
      <div class="settings-groups">
        ${allGroups.length ? allGroups.map(g => `
          <label class="settings-group-check"><input type="checkbox" data-group-check value="${g.id}" ${memberOf.has(g.id) ? "checked" : ""}> ${esc(g.name)}</label>`).join("")
          : '<span class="text-sm text-muted">No groups yet.</span>'}
      </div>
      <button type="button" class="btn btn-sm btn-ghost" id="settings-manage-groups" style="margin-top:6px">Manage groups…</button>`;
    generalPanel.appendChild(block);
    block.querySelector("#settings-manage-groups").addEventListener("click", () => { modal.remove(); showManageGroups(); });
  }

  // --- Change slug (Aliases tab, administrators) ---
  const aliasPanel = modal.querySelector('.settings-tab-panel[data-panel="aliases"]');
  if (isSuperAdmin && aliasPanel) {
    const block = document.createElement("div");
    block.innerHTML = `
      <label>Slug
        <small>The ${kindWord}'s URL path (<code>/${esc(slug)}/</code>), folder name, and MCP identity. Changing it updates every reference — versions, aliases, custom domains, users, tokens, analytics, collections, and groups. Visitors with a protected-path cookie will need to re-enter their code.</small>
      </label>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="text-muted">/</span>
        <input type="text" id="settings-new-slug" value="${esc(slug)}" style="flex:1" autocomplete="off" spellcheck="false" pattern="[a-z0-9][a-z0-9\\-]*[a-z0-9]?">
        <button type="button" class="btn btn-sm btn-primary" id="change-slug-btn">Change slug</button>
      </div>
      <label style="display:flex;align-items:center;gap:6px;font-weight:normal;margin:8px 0 0;flex-direction:row;color:var(--text)">
        <input type="checkbox" id="settings-slug-keep-alias" checked style="width:auto;margin:0"> Keep <code>/${esc(slug)}/</code> working as an alias, so existing links don't break
      </label>
      <div class="form-error" id="slug-error" style="margin-top:4px"></div>
      <hr style="border:none;border-top:1px solid var(--border);margin:16px 0">`;
    aliasPanel.prepend(block);
    const slugInput = block.querySelector("#settings-new-slug");
    slugInput.addEventListener("input", () => { slugInput.value = slugInput.value.toLowerCase().replace(/[^a-z0-9-]/g, ""); });
    block.querySelector("#change-slug-btn").addEventListener("click", async () => {
      const errEl = block.querySelector("#slug-error");
      errEl.textContent = "";
      const newSlug = slugInput.value.trim();
      if (!newSlug || newSlug === slug) { errEl.textContent = "Enter a different slug."; return; }
      const keep = block.querySelector("#settings-slug-keep-alias").checked;
      if (!confirm(`Change /${slug}/ to /${newSlug}/?${keep ? `\n\n/${slug}/ will keep working as an alias.` : `\n\nLinks to /${slug}/ will stop working.`}\n\nUnsaved changes in this dialog are discarded.`)) return;
      try {
        await api(`/sites/${slug}/slug`, { method: "POST", body: JSON.stringify({ new_slug: newSlug, keep_alias: keep }) });
        modal.remove();
        if (currentView === "explorer") {
          if (explorerSelectedSlug === slug) { explorerSelectedSlug = newSlug; try { localStorage.setItem("explorer.selectedSlug", newSlug); } catch (_) {} }
          loadExplorer();
        } else loadSites();
      } catch (err) { errEl.textContent = err.message; }
    });
  }

  // Download current version as a ZIP. It's a GET — the session cookie
  // authorizes it (no CSRF needed) and the attachment response keeps the SPA in
  // place. A temporary anchor triggers the browser download.
  const dlBtn = modal.querySelector("#settings-download-btn");
  if (dlBtn) dlBtn.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = `${API}/sites/${slug}/download`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  // Tab switching
  modal.querySelectorAll(".settings-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      modal.querySelectorAll(".settings-tab").forEach(t => t.classList.toggle("active", t === tab));
      modal.querySelectorAll(".settings-tab-panel").forEach(p => {
        p.classList.toggle("active", p.dataset.panel === target);
      });
    });
  });
  if (initialTab) modal.querySelector(`.settings-tab[data-tab="${initialTab}"]`)?.click();

  // Add alias
  modal.querySelector("#add-alias-btn").addEventListener("click", async () => {
    const input = document.getElementById("settings-new-alias");
    const alias = input.value.trim().toLowerCase();
    const errEl = document.getElementById("alias-error");
    errEl.textContent = "";
    if (!alias) return;
    try {
      const data = await api(`/sites/${slug}/aliases`, {
        method: "POST",
        body: JSON.stringify({ alias }),
      });
      // Refresh alias list in modal
      input.value = "";
      const listEl = document.getElementById("settings-aliases-list");
      const noMsg = document.getElementById("no-aliases-msg");
      if (noMsg) noMsg.remove();
      const div = document.createElement("div");
      div.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:4px";
      div.dataset.alias = alias;
      div.innerHTML = `<code style="flex:1">/${esc(alias)}</code><button type="button" class="btn btn-sm btn-danger remove-alias-btn">Remove</button>`;
      div.querySelector(".remove-alias-btn").addEventListener("click", () => removeAliasHandler(div, alias));
      listEl.appendChild(div);
    } catch (err) {
      errEl.textContent = err.message;
    }
  });

  // Remove alias handler
  async function removeAliasHandler(el, alias) {
    const errEl = document.getElementById("alias-error");
    errEl.textContent = "";
    try {
      await api(`/sites/${slug}/aliases/${alias}`, { method: "DELETE" });
      el.remove();
      const listEl = document.getElementById("settings-aliases-list");
      if (!listEl.children.length) {
        listEl.innerHTML = '<div class="text-sm text-muted" id="no-aliases-msg">No aliases configured.</div>';
      }
    } catch (err) {
      errEl.textContent = err.message;
    }
  }

  // Bind existing remove buttons
  modal.querySelectorAll(".remove-alias-btn").forEach(btn => {
    const alias = btn.closest("[data-alias]").dataset.alias;
    btn.addEventListener("click", () => removeAliasHandler(btn.closest("[data-alias]"), alias));
  });

  // --- Host aliases ---
  modal.querySelector("#add-host-alias-btn").addEventListener("click", async () => {
    const input = document.getElementById("settings-new-host-alias");
    const host = input.value.trim().toLowerCase();
    const errEl = document.getElementById("host-alias-error");
    errEl.textContent = "";
    if (!host) return;
    try {
      await api(`/sites/${slug}/host-aliases`, {
        method: "POST",
        body: JSON.stringify({ host }),
      });
      input.value = "";
      const listEl = document.getElementById("settings-host-aliases-list");
      const noMsg = document.getElementById("no-host-aliases-msg");
      if (noMsg) noMsg.remove();
      const div = document.createElement("div");
      div.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:4px";
      div.dataset.hostAlias = host;
      div.innerHTML = `<code style="flex:1">${esc(host)}</code><button type="button" class="btn btn-sm btn-danger remove-host-alias-btn">Remove</button>`;
      div.querySelector(".remove-host-alias-btn").addEventListener("click", () => removeHostAliasHandler(div, host));
      listEl.appendChild(div);
    } catch (err) {
      errEl.textContent = err.message;
    }
  });

  async function removeHostAliasHandler(el, host) {
    const errEl = document.getElementById("host-alias-error");
    errEl.textContent = "";
    try {
      await api(`/sites/${slug}/host-aliases/${encodeURIComponent(host)}`, { method: "DELETE" });
      el.remove();
      const listEl = document.getElementById("settings-host-aliases-list");
      if (!listEl.children.length) {
        listEl.innerHTML = '<div class="text-sm text-muted" id="no-host-aliases-msg">No host aliases configured.</div>';
      }
    } catch (err) {
      errEl.textContent = err.message;
    }
  }

  modal.querySelectorAll(".remove-host-alias-btn").forEach(btn => {
    const host = btn.closest("[data-host-alias]").dataset.hostAlias;
    btn.addEventListener("click", () => removeHostAliasHandler(btn.closest("[data-host-alias]"), host));
  });

  // --- Site delegates ---
  // --- Protection tab: path rules and their named access codes ---
  async function loadProtection() {
    const listEl = modal.querySelector("#settings-protection-list");
    if (!listEl) return;
    let data;
    try { data = await api(`/sites/${slug}/protection`); }
    catch (err) { listEl.textContent = err.message; return; }
    const { rules, suggested_code } = data;
    if (!rules.length) {
      listEl.innerHTML = '<div class="text-sm text-muted">Nothing is protected — every page on this site is public.</div>';
      return;
    }
    const daysLabel = d => d === 1 ? "1 day" : d === 365 ? "1 year" : `${d} days`;
    listEl.innerHTML = rules.map(r => `
      <div class="protect-rule${r.enabled ? "" : " disabled"}" data-rule="${r.id}">
        <div class="protect-rule-head">
          <div>
            <code class="protect-path">${esc(r.path_prefix)}</code>
            ${r.path_prefix === "/" ? '<span class="text-sm text-muted">whole site</span>' : ""}
            ${r.enabled ? "" : '<span class="chip-blocked" style="background:var(--bg-hover);color:var(--text-muted)">Off</span>'}
            ${r.enabled && !r.codes.length ? '<span class="chip-blocked" title="No code can open this path yet">No codes — locked</span>' : ""}
            <div class="text-sm text-muted">${r.label ? esc(r.label) + " · " : ""}stays unlocked ${daysLabel(r.session_days)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button type="button" class="btn btn-sm" data-toggle-rule="${r.id}" data-enabled="${r.enabled ? 1 : 0}">${r.enabled ? "Turn off" : "Turn on"}</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-rule="${r.id}">Remove</button>
          </div>
        </div>
        ${r.codes.length ? `<table class="protect-codes">
          <thead><tr><th>Name</th><th>Code</th><th>Uses</th><th>Last used</th><th></th></tr></thead>
          <tbody>${r.codes.map(c => `
            <tr>
              <td>${esc(c.name)}</td>
              <td><code class="protect-code">${esc(c.code)}</code> <button type="button" class="btn-link" data-copy-code="${esc(c.code)}" title="Copy code">Copy</button></td>
              <td>${c.use_count}</td>
              <td>${c.last_used_at ? timeAgo(c.last_used_at) : '<span class="text-muted">never</span>'}</td>
              <td style="text-align:right;white-space:nowrap">
                <button type="button" class="btn-link" data-edit-code="${c.id}" data-rule-id="${r.id}" data-name="${esc(c.name)}" data-code="${esc(c.code)}">Edit</button>
                <button type="button" class="btn-link danger" data-delete-code="${c.id}" data-rule-id="${r.id}" data-name="${esc(c.name)}">Delete</button>
              </td>
            </tr>`).join("")}</tbody></table>` : ""}
        <div class="protect-add-code">
          <input type="text" placeholder="Name, e.g. Board members" maxlength="80" data-new-name="${r.id}">
          <input type="text" placeholder="Code" value="${esc(suggested_code)}" maxlength="64" pattern="[A-Za-z0-9]{6,64}" data-new-code="${r.id}" class="text-mono">
          <button type="button" class="btn btn-sm" data-add-code="${r.id}">Add code</button>
        </div>
        <div class="form-error" data-rule-error="${r.id}"></div>
      </div>`).join("");

    const ruleError = (id, msg) => { const el = listEl.querySelector(`[data-rule-error="${id}"]`); if (el) el.textContent = msg || ""; };
    listEl.querySelectorAll("[data-toggle-rule]").forEach(btn => btn.addEventListener("click", async () => {
      try {
        await api(`/sites/${slug}/protection/rules/${btn.dataset.toggleRule}`, { method: "POST", body: JSON.stringify({ enabled: btn.dataset.enabled !== "1" }) });
        loadProtection();
      } catch (err) { ruleError(btn.dataset.toggleRule, err.message); }
    }));
    listEl.querySelectorAll("[data-delete-rule]").forEach(btn => btn.addEventListener("click", async () => {
      if (!confirm("Remove this protection? The path becomes public and its codes are deleted.")) return;
      try { await api(`/sites/${slug}/protection/rules/${btn.dataset.deleteRule}`, { method: "DELETE" }); loadProtection(); }
      catch (err) { ruleError(btn.dataset.deleteRule, err.message); }
    }));
    listEl.querySelectorAll("[data-add-code]").forEach(btn => btn.addEventListener("click", async () => {
      const id = btn.dataset.addCode;
      const name = listEl.querySelector(`[data-new-name="${id}"]`).value.trim();
      const code = listEl.querySelector(`[data-new-code="${id}"]`).value.trim();
      ruleError(id, "");
      if (!name) { ruleError(id, "Give the code a name so you can recognize it in the logs"); return; }
      try {
        await api(`/sites/${slug}/protection/rules/${id}/codes`, { method: "POST", body: JSON.stringify({ name, code }) });
        loadProtection();
      } catch (err) { ruleError(id, err.message); }
    }));
    listEl.querySelectorAll("[data-copy-code]").forEach(btn => btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(btn.dataset.copyCode); btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 1200); } catch (_) {}
    }));
    listEl.querySelectorAll("[data-edit-code]").forEach(btn => btn.addEventListener("click", async () => {
      const name = prompt("Name for this code:", btn.dataset.name);
      if (name === null) return;
      const code = prompt("Code (changing it signs out everyone who used the old one):", btn.dataset.code);
      if (code === null) return;
      try {
        await api(`/sites/${slug}/protection/rules/${btn.dataset.ruleId}/codes/${btn.dataset.editCode}`, { method: "POST", body: JSON.stringify({ name, code }) });
        loadProtection();
      } catch (err) { ruleError(btn.dataset.ruleId, err.message); }
    }));
    listEl.querySelectorAll("[data-delete-code]").forEach(btn => btn.addEventListener("click", async () => {
      if (!confirm(`Delete the code "${btn.dataset.name}"? Anyone who unlocked with it is signed out.`)) return;
      try { await api(`/sites/${slug}/protection/rules/${btn.dataset.ruleId}/codes/${btn.dataset.deleteCode}`, { method: "DELETE" }); loadProtection(); }
      catch (err) { ruleError(btn.dataset.ruleId, err.message); }
    }));
  }

  modal.querySelector("#settings-protect-add")?.addEventListener("click", async () => {
    const errEl = modal.querySelector("#settings-protect-error");
    errEl.textContent = "";
    const pathVal = modal.querySelector("#settings-protect-path").value.trim();
    if (!pathVal) { errEl.textContent = "Enter a path — / protects the whole site"; return; }
    try {
      await api(`/sites/${slug}/protection/rules`, {
        method: "POST",
        body: JSON.stringify({
          path_prefix: pathVal,
          label: modal.querySelector("#settings-protect-label").value.trim(),
          session_days: parseInt(modal.querySelector("#settings-protect-days").value, 10),
        }),
      });
      modal.querySelector("#settings-protect-path").value = "";
      modal.querySelector("#settings-protect-label").value = "";
      loadProtection();
    } catch (err) { errEl.textContent = err.message; }
  });
  // Enter in a Protection field acts on that field's button instead of
  // submitting (and closing) the whole settings form.
  modal.querySelector('[data-panel="protection"]')?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
    e.preventDefault();
    const addCode = e.target.dataset.newName || e.target.dataset.newCode;
    const btn = addCode
      ? modal.querySelector(`[data-add-code="${addCode}"]`)
      : modal.querySelector("#settings-protect-add");
    btn?.click();
  });
  if (!isRepo) loadProtection();

  async function loadDelegates() {
    const listEl = modal.querySelector("#settings-delegates-list");
    if (!listEl) return;
    try {
      const { delegates } = await api(`/sites/${slug}/delegates`);
      if (!delegates.length) {
        listEl.innerHTML = '<div class="text-sm text-muted" style="margin-bottom:6px">No delegates yet. Create one to share MCP access without giving out your admin password.</div>';
        return;
      }
      listEl.innerHTML = `<table style="width:100%;font-size:0.85rem;margin-bottom:8px">
        <thead><tr><th style="text-align:left">Name</th><th style="text-align:left">Last Used</th><th style="text-align:left">Expires</th><th></th></tr></thead>
        <tbody>${delegates.map(d => `
          <tr>
            <td><code>${esc(d.label)}</code></td>
            <td>${d.last_used_at ? timeAgo(d.last_used_at) : '<span class="text-muted">never</span>'}</td>
            <td>${d.expired ? '<span style="color:var(--danger)">Expired</span>' : (d.expires_at ? timeUntil(d.expires_at) : 'Never')}</td>
            <td style="text-align:right"><button type="button" class="btn btn-sm btn-danger" data-delete-delegate="${d.id}">Delete</button></td>
          </tr>
        `).join("")}</tbody></table>`;
      listEl.querySelectorAll("[data-delete-delegate]").forEach(btn => {
        btn.addEventListener("click", async () => {
          if (!confirm("Delete this delegate? Their OAuth tokens will continue to work until they expire — revoke those separately from Settings → OAuth Connections.")) return;
          try {
            await api(`/sites/${slug}/delegates/${btn.dataset.deleteDelegate}`, { method: "DELETE" });
            loadDelegates();
          } catch (err) { alert(err.message); }
        });
      });
    } catch (_) {}
  }

  modal.querySelector("#add-delegate-btn")?.addEventListener("click", async () => {
    const label = modal.querySelector("#settings-delegate-label").value.trim();
    const password = modal.querySelector("#settings-delegate-password").value;
    const expVal = modal.querySelector("#settings-delegate-expires").value;
    const expiresInDays = expVal ? parseInt(expVal) : null;
    const errEl = modal.querySelector("#delegate-error");
    errEl.textContent = "";
    if (!label) { errEl.textContent = "Label is required"; return; }
    if (!password || password.length < 8) { errEl.textContent = "Password must be at least 8 characters"; return; }
    const confirm_password = confirmPasswordPrompt(`Create delegate "${label}" with MCP access to ${slug}?`);
    if (!confirm_password) return;
    try {
      await api(`/sites/${slug}/delegates`, {
        method: "POST",
        body: JSON.stringify({ label, password, expires_in_days: expiresInDays, confirm_password }),
      });
      // Show shareable instructions, then refresh the list
      const origin = window.location.origin;
      const connectorUrl = `${origin}/_mcp/${slug}`;
      showDelegateShareModal(label, password, connectorUrl);
      modal.querySelector("#settings-delegate-label").value = "";
      modal.querySelector("#settings-delegate-password").value = "";
      loadDelegates();
    } catch (err) { errEl.textContent = err.message; }
  });

  loadDelegates();

  // --- CMS panel ---
  async function loadCmsStatus() {
    const block = modal.querySelector("#cms-status-block");
    if (!block) return;
    block.innerHTML = '<div class="text-sm text-muted">Loading…</div>';
    try {
      const status = await api(`/sites/${slug}/cms/status`);
      renderCmsStatus(status);
    } catch (e) {
      block.innerHTML = `<div class="text-sm" style="color:var(--danger)">${esc(e.message || "Failed to load CMS status")}</div>`;
    }
  }

  function renderCmsStatus(status) {
    const block = modal.querySelector("#cms-status-block");
    if (!block) return;
    const enabledCheckbox = modal.querySelector("#settings-cms");
    const enabledNow = enabledCheckbox && enabledCheckbox.checked;

    if (!enabledNow && !status.scaffolded) {
      block.innerHTML = `<div class="text-sm text-muted">Check the box above and click <strong>Save</strong> to initialize the CMS for this site.</div>`;
      return;
    }
    if (enabledNow && !status.scaffolded) {
      block.innerHTML = `
        <div class="text-sm" style="margin-bottom:10px">CMS will be scaffolded on save. Files written:</div>
        <ul class="text-sm text-muted" style="margin:0 0 10px 16px;line-height:1.6">
          <li><code>.cms/lib/cms.js</code>, <code>.cms/lib/cms.css</code></li>
          <li><code>.cms/templates/list.html</code>, <code>.cms/templates/story.html</code></li>
          <li><code>.cms/content/index.json</code>, <code>categories.json</code>, <code>posts/welcome.json</code></li>
        </ul>
      `;
      return;
    }

    const rows = [
      ["Scaffold version", `<code>${esc(status.installed_version || "—")}</code>`],
      ["Posts", `${status.post_count}${status.draft_count ? ` <span class="text-muted">(${status.draft_count} draft${status.draft_count === 1 ? "" : "s"})</span>` : ""}`],
      ["Categories", String(status.categories)],
    ];
    const urlList = status.list_url
      ? `<div style="margin-top:10px"><strong>URLs</strong><div class="text-sm" style="margin-top:4px;line-height:1.7">
          <div>List: <a href="${esc(sitesBase + status.list_url)}" target="_blank" rel="noopener"><code>${esc(status.list_url)}</code></a></div>
          <div>Story: <code>${esc(status.story_url)}?slug=…</code></div>
          <div class="text-muted" style="font-size:0.85em">Add <code>?preview=1</code> to any CMS URL to reveal drafts.</div>
        </div></div>`
      : "";

    const reinitBtn = `<button type="button" class="btn btn-sm btn-ghost" id="cms-reinit-btn" title="Re-create any missing scaffold files (existing files are preserved)">Re-initialize</button>`;

    block.innerHTML = `
      <table class="text-sm" style="border-collapse:collapse;margin-bottom:8px">
        ${rows.map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#666;vertical-align:top">${esc(k)}</td><td style="padding:2px 0">${v}</td></tr>`).join("")}
      </table>
      ${urlList}
      <p class="text-sm text-muted" style="margin-top:10px;margin-bottom:0">
        The JS library and CSS are served globally from <code>/_cms/cms.js</code> and <code>/_cms/cms.css</code>. Edit them once under <a href="#" data-go-settings="1">Settings → CMS Library</a> and every CMS-enabled site picks up the change.
      </p>
      <div style="margin-top:12px;display:flex;gap:6px;flex-wrap:wrap">
        ${reinitBtn}
      </div>
    `;

    const goSettings = block.querySelector('[data-go-settings]');
    if (goSettings) goSettings.addEventListener("click", (e) => {
      e.preventDefault();
      modal.remove();
      navigateTo("settings");
      setTimeout(() => {
        const card = document.getElementById("cms-lib-content");
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
    });
    const reinitEl = modal.querySelector("#cms-reinit-btn");
    if (reinitEl) reinitEl.addEventListener("click", async () => {
      const errEl = modal.querySelector("#cms-error");
      errEl.textContent = "";
      reinitEl.disabled = true;
      reinitEl.textContent = "Re-initializing…";
      try {
        const result = await api(`/sites/${slug}/cms/init`, { method: "POST" });
        renderCmsStatus(result.status);
      } catch (e) {
        errEl.textContent = e.message;
        reinitEl.disabled = false;
        reinitEl.textContent = "Re-initialize";
      }
    });
  }

  // Re-render the CMS status block whenever the toggle changes so the user
  // sees "will be scaffolded on save" vs the active status panel without
  // having to save first.
  modal.querySelector("#settings-cms")?.addEventListener("change", () => loadCmsStatus());

  // Initial load: only fetch when the CMS tab gains focus, but prime once so
  // it's ready immediately when the tab opens.
  if (!isRepo && !isColl) loadCmsStatus();

  // --- Access tab: per-site country override (both site types) ---
  const accessPicker = createSiteCountryPicker(modal.querySelector("#settings-access-countries"), siteRecord ? siteRecord.allowed_countries : null);

  // --- Users tab: per-site grants (administrators only) ---
  // Reuses the platform user endpoints, so Settings → Users stays in sync.
  async function loadSiteUsers() {
    const listEl = modal.querySelector("#settings-users-list");
    if (!listEl) return;
    try {
      const { users } = await api("/users");
      const admins = users.filter(u => u.is_admin);
      const siteUsers = users.filter(u => !u.is_admin);
      listEl.innerHTML = `
        <div style="margin-bottom:8px"><strong style="color:var(--text)">Administrators</strong> <span class="text-muted">(always)</span>:
          ${admins.map(u => `<code>${esc(u.username)}</code>`).join(", ")}</div>
        ${siteUsers.length ? `
          <div style="margin-bottom:4px"><strong style="color:var(--text)">Site users</strong> — check to grant access:</div>
          <div style="display:flex;flex-direction:column;gap:4px">
            ${siteUsers.map(u => `
              <label style="display:flex;align-items:center;gap:8px;flex-direction:row;margin:0;font-weight:normal;color:var(--text)">
                <input type="checkbox" data-grant-user="${u.id}" ${u.sites.includes(slug) ? "checked" : ""} style="width:auto;margin:0">
                <code>${esc(u.username)}</code>
                <span class="text-muted text-sm">${u.sites.length ? `${u.sites.length} site${u.sites.length === 1 ? "" : "s"}` : "no sites yet"}${u.totp_enabled ? " · 2FA" : ""}</span>
              </label>`).join("")}
          </div>`
          : `<div>No site users exist yet — add one below.</div>`}`;
      listEl.querySelectorAll("[data-grant-user]").forEach(cb => cb.addEventListener("change", async () => {
        const errEl = modal.querySelector("#settings-users-error");
        errEl.textContent = "";
        const user = siteUsers.find(u => u.id === parseInt(cb.dataset.grantUser, 10));
        const sites = cb.checked ? Array.from(new Set([...user.sites, slug])) : user.sites.filter(x => x !== slug);
        const body = { sites };
        // Granting needs your password; revoking doesn't.
        if (cb.checked) {
          const confirm_password = confirmPasswordPrompt(`Give "${user.username}" access to ${slug}?`);
          if (!confirm_password) { cb.checked = false; return; }
          body.confirm_password = confirm_password;
        }
        cb.disabled = true;
        try {
          await api(`/users/${user.id}`, { method: "PUT", body: JSON.stringify(body) });
          user.sites = sites;
        } catch (err) {
          cb.checked = !cb.checked;
          errEl.textContent = err.message;
        } finally { cb.disabled = false; }
      }));
    } catch (err) {
      listEl.innerHTML = `<span style="color:var(--danger)">${esc(err.message)}</span>`;
    }
  }
  modal.querySelector("#settings-user-generate-btn")?.addEventListener("click", () => {
    fillGeneratedPassword(modal.querySelector("#settings-user-new-password"), modal.querySelector("#settings-users-error"));
  });
  modal.querySelector("#settings-user-add-btn")?.addEventListener("click", async () => {
    const nameEl = modal.querySelector("#settings-user-new-name");
    const pwEl = modal.querySelector("#settings-user-new-password");
    const mustChangeBox = modal.querySelector("#settings-user-must-change");
    const errEl = modal.querySelector("#settings-users-error");
    errEl.textContent = "";
    const username = nameEl.value.trim().toLowerCase();
    const password = pwEl.value;
    const mustChange = mustChangeBox.checked;
    if (!username) { errEl.textContent = "Username is required"; return; }
    if (password.length < 8) { errEl.textContent = "Password must be at least 8 characters"; return; }
    const confirm_password = confirmPasswordPrompt(`Create site user "${username}" with access to ${slug}?`);
    if (!confirm_password) return;
    try {
      await api("/users", { method: "POST", body: JSON.stringify({ username, password, is_admin: false, sites: [slug], must_change_password: mustChange, confirm_password }) });
      nameEl.value = ""; pwEl.value = ""; pwEl.type = "password";
      const reveal = pwEl.closest(".pw-wrap")?.querySelector(".pw-reveal input");
      if (reveal) reveal.checked = false;
      // Repository users sign in on the repository page itself (its custom
      // domain when it has one); everyone else uses the admin panel.
      const signInUrl = isRepo
        ? (hostAliases.length ? `https://${hostAliases[0]}/` : `${sitesBase || location.origin}/${slug}/`)
        : adminSignInUrl();
      showCredentialsModal({ title: "Account created", username, password, signInUrl, mustChange, note: `${username} can now manage this ${kindWord}.` });
      loadSiteUsers();
    } catch (err) { errEl.textContent = err.message; }
  });
  modal.querySelector("#settings-users-go")?.addEventListener("click", (e) => {
    e.preventDefault();
    modal.remove();
    navigateTo("settings");
    setTimeout(() => selectSettingsTab("users"), 50);
  });
  if (isSuperAdmin) loadSiteUsers();

  // --- Collection-only panels: look and cards ---
  if (isColl) mountCollectionSettings(modal, slug, siteRecord);

  // --- Repository-only panels: banner, backup, restore ---
  if (isRepo) {
    const bannerFile = modal.querySelector("#settings-banner-file");
    const bannerStatus = modal.querySelector("#settings-banner-status");
    modal.querySelector("#settings-banner-upload").addEventListener("click", () => bannerFile.click());
    bannerFile.addEventListener("change", async () => {
      const file = bannerFile.files && bannerFile.files[0];
      if (!file) return;
      bannerStatus.textContent = "Uploading…";
      try {
        const res = await fetch(`${API}/sites/${slug}/repo/banner`, { method: "POST", headers: { "X-CSRF-Token": csrfToken, "Content-Type": file.type || "application/octet-stream" }, body: file });
        const data = await res.json();
        if (!res.ok) { if (handleSessionLost(res, "/repo/banner")) throw new Error("Session ended — please sign in again"); throw new Error(data.error || "Upload failed"); }
        bannerStatus.textContent = "Banner updated.";
        modal.querySelector("#settings-banner-preview").innerHTML = `<img src="${esc(sitesBase)}/${esc(slug)}/_repo/banner?t=${Date.now()}" alt="" style="max-width:100%;max-height:120px;border-radius:6px;border:1px solid var(--border)">`;
      } catch (e) { bannerStatus.textContent = e.message; bannerStatus.style.color = "var(--danger)"; }
      bannerFile.value = "";
    });
    modal.querySelector("#settings-banner-remove")?.addEventListener("click", async () => {
      try {
        await api(`/sites/${slug}/repo/banner`, { method: "DELETE" });
        modal.querySelector("#settings-banner-preview").innerHTML = '<span class="text-sm text-muted">No banner set.</span>';
        modal.querySelector("#settings-banner-remove").remove();
        modal.querySelector("#settings-banner-upload").textContent = "Upload banner";
      } catch (e) { bannerStatus.textContent = e.message; }
    });

    bindRepoApiKeys(modal, slug);

    api(`/sites/${slug}/repo/stats`).then(st => {
      modal.querySelector("#settings-repo-stats").innerHTML =
        `${st.file_count} file${st.file_count === 1 ? "" : "s"} in ${st.dir_count} folder${st.dir_count === 1 ? "" : "s"} · ${st.version_count} stored version${st.version_count === 1 ? "" : "s"} · ${formatBytes(st.used_bytes)} used${st.quota_bytes > 0 ? ` of ${formatBytes(st.quota_bytes)}` : ""}${st.trash_count ? ` · ${st.trash_count} in trash` : ""}`;
    }).catch(() => {});
    modal.querySelector("#settings-repo-backup-btn").addEventListener("click", () => downloadRepositoryBackup(slug));

    const restoreDrop = modal.querySelector("#settings-repo-restore-drop");
    const restoreFile = modal.querySelector("#settings-repo-restore-file");
    const restoreBtn = modal.querySelector("#settings-repo-restore-btn");
    const restoreErr = modal.querySelector("#settings-repo-restore-error");
    const restoreOk = modal.querySelector("#settings-repo-restore-success");
    const syncRestoreBtn = () => { restoreBtn.disabled = !(restoreFile.files && restoreFile.files.length) || !isSuperAdmin; };
    attachFileDrop(restoreDrop, restoreFile, { ext: ".zip", onChange: syncRestoreBtn });
    if (!isSuperAdmin) restoreDrop.insertAdjacentHTML("afterend", '<div class="text-sm text-muted">Only administrators can restore a repository.</div>');
    restoreBtn.addEventListener("click", async () => {
      restoreErr.textContent = ""; restoreOk.textContent = "";
      const file = restoreFile.files && restoreFile.files[0];
      const password = modal.querySelector("#settings-repo-restore-password").value;
      if (!file) return;
      if (!password) { restoreErr.textContent = "Your password is required to restore."; return; }
      if (!confirm(`Replace EVERYTHING in "${siteName}" with the contents of ${file.name}? This cannot be undone.`)) return;
      restoreBtn.disabled = true;
      try {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("confirm_password", password);
        const result = await apiForm(`/sites/${slug}/repo/restore`, fd);
        restoreOk.textContent = `Restored ${result.manifest.file_count} file(s) and ${result.manifest.version_count} version(s) from the backup taken ${timeAgo(result.manifest.created_at)}.`;
        modal.querySelector("#settings-repo-restore-password").value = "";
      } catch (e) { restoreErr.textContent = e.message; }
      finally { syncRestoreBtn(); }
    });
  }

  // Save settings form
  modal.querySelector("#site-settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newName = document.getElementById("settings-name").value.trim();
    // Group membership first: it's independent of the site-type branches below.
    const groupChecks = modal.querySelectorAll("[data-group-check]");
    if (groupChecks.length) {
      const chosen = Array.from(groupChecks).filter(cb => cb.checked).map(cb => Number(cb.value));
      const changed = chosen.length !== memberOf.size || chosen.some(id => !memberOf.has(id));
      if (changed) {
        try { await api(`/sites/${slug}/groups`, { method: "POST", body: JSON.stringify({ group_ids: chosen }) }); memberOf = new Set(chosen); }
        catch (err) { document.getElementById("settings-error").textContent = err.message; return; }
      }
    }
    if (isColl) {
      try {
        await api(`/sites/${slug}/settings`, {
          method: "POST",
          body: JSON.stringify({
            name: newName,
            allowed_countries: accessPicker.value(),
            block_ai_bots: modal.querySelector("#settings-block-ai").checked,
            collection: {
              description: modal.querySelector("#settings-coll-description").value,
              layout: modal.querySelector('input[name="settings-coll-layout"]:checked').value,
              bg_color: modal.querySelector("#settings-coll-bg-custom").checked ? modal.querySelector("#settings-coll-bg-color").value : null,
            },
          }),
        });
        modal.remove();
        if (currentView === "explorer") loadExplorer(); else loadSites();
      } catch (err) {
        document.getElementById("settings-error").textContent = err.message;
      }
      return;
    }
    if (isRepo) {
      try {
        await api(`/sites/${slug}/settings`, {
          method: "POST",
          body: JSON.stringify({
            name: newName,
            allowed_countries: accessPicker.value(),
            block_ai_bots: modal.querySelector("#settings-block-ai").checked,
            repo: {
              description: modal.querySelector("#settings-repo-description").value,
              visibility: modal.querySelector("#settings-repo-visibility").value,
              quota_bytes: Math.round(Math.max(0, parseFloat(modal.querySelector("#settings-repo-quota").value) || 0) * QUOTA_UNITS[modal.querySelector("#settings-repo-quota-unit").value]),
              max_versions: Math.max(0, parseInt(modal.querySelector("#settings-repo-versions").value, 10) || 0),
            },
          }),
        });
        modal.remove();
        if (currentView === "explorer") loadExplorer(); else loadSites();
      } catch (err) {
        document.getElementById("settings-error").textContent = err.message;
      }
      return;
    }
    const newRoot = document.getElementById("settings-root-dir").value.trim() || null;
    const newSpa = document.getElementById("settings-spa").checked;
    const newMcp = document.getElementById("settings-mcp").checked;
    const newMcpReadOnly = document.getElementById("settings-mcp-readonly").checked;
    const newMcpAutoCommit = document.getElementById("settings-mcp-autocommit").checked;
    const newCms = document.getElementById("settings-cms").checked;
    try {
      // Persist the settings (display name, root_dir, spa, mcp flags, cms_enabled).
      await api(`/sites/${slug}/settings`, {
        method: "POST",
        body: JSON.stringify({ name: newName, root_dir: newRoot, spa: newSpa, mcp_enabled: newMcp, mcp_read_only: newMcpReadOnly, mcp_auto_commit: newMcpAutoCommit, cms_enabled: newCms, allowed_countries: accessPicker.value(), block_ai_bots: modal.querySelector("#settings-block-ai").checked }),
      });
      // If CMS was just turned on and isn't scaffolded yet, lay the files down.
      if (newCms && !cmsEnabled) {
        try {
          const status = await api(`/sites/${slug}/cms/status`);
          if (!status.scaffolded) await api(`/sites/${slug}/cms/init`, { method: "POST" });
        } catch (_) {}
      }
      modal.remove();
      // Refresh whichever site listing the user is currently viewing so the
      // cards reflect new badges/flags. Both list functions hold their own
      // `sites` closures, so refreshing only one would leave the other stale.
      if (currentView === "explorer") loadExplorer();
      else loadSites();
    } catch (err) {
      document.getElementById("settings-error").textContent = err.message;
    }
  });
};

window.redeploySite = function (slug, name) {
  document.getElementById("upload-title").textContent = `Update ${name || slug}`;
  document.getElementById("upload-slug").value = slug;
  document.getElementById("upload-name").value = name;
  document.getElementById("upload-modal").hidden = false;
};

window.showUploadFile = function (slug, name, onSuccess) {
  // Queue entries are { file, relativePath }. For a plain file pick the
  // relativePath is just the filename; for a dropped folder we preserve the
  // path within the dropped tree (e.g. "images/icons/logo.svg"). We store
  // our own array rather than the input's FileList because FileList is
  // read-only and doesn't carry the path-within-folder for dropped dirs.
  const queue = [];
  const MAX_FILES = 5000;

  const modal = document.createElement("div");
  modal.className = "modal upload-file-modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:560px">
      <h2>Upload Files — ${esc(name)}</h2>
      <p class="text-sm text-muted mb-2">Drop files <strong>or folders</strong> into <code>/${esc(slug)}</code>. Folder structure is preserved — dropping <code>images/</code> with nested files writes them as <code>images/&lt;subdir&gt;/&lt;file&gt;</code>. The destination field is an optional prefix prepended to each path.</p>
      <form id="upload-file-form">
        <label>
          Files
          <div class="file-drop" id="upload-file-drop">
            <input type="file" id="upload-file-input" multiple>
            <input type="file" id="upload-folder-input" webkitdirectory directory hidden>
            <p>Drop files or folders here, <strong>click to browse files</strong>, or <a href="#" id="upload-folder-pick">choose a folder…</a></p>
            <p class="text-sm text-muted" id="upload-file-hint" style="margin-top:6px">No files selected.</p>
          </div>
        </label>
        <div id="upload-file-list" style="display:none;border:1px solid var(--border);border-radius:4px;max-height:220px;overflow:auto;margin-bottom:12px"></div>
        <label>
          Destination Path <small>(optional prefix — leave empty for the site root)</small>
          <input type="text" id="upload-file-path" placeholder="e.g. media/  (prefix prepended to each file's path)" autocomplete="off">
        </label>
        <label style="display:flex;align-items:center;gap:10px;flex-direction:row">
          <input type="checkbox" id="upload-file-replace" style="width:auto;margin:0">
          <span>Replace existing files <small style="display:inline;margin:0">(overwrite if a file already exists at the destination)</small></span>
        </label>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost close-modal">Cancel</button>
          <button type="submit" class="btn btn-primary" id="upload-file-submit" disabled>Upload</button>
        </div>
        <div class="form-error" id="upload-file-error"></div>
        <div class="upload-progress" id="upload-file-progress" hidden>
          <div class="progress-bar"><div class="progress-fill" id="upload-file-fill"></div></div>
          <span id="upload-file-status">Uploading…</span>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  modal.querySelector(".close-modal").addEventListener("click", () => modal.remove());

  const drop = modal.querySelector("#upload-file-drop");
  const fileInput = modal.querySelector("#upload-file-input");
  const folderInput = modal.querySelector("#upload-folder-input");
  const hintEl = modal.querySelector("#upload-file-hint");
  const listEl = modal.querySelector("#upload-file-list");
  const submitBtn = modal.querySelector("#upload-file-submit");
  const pathEl = modal.querySelector("#upload-file-path");

  // Path field placeholder adapts: with a single plain file, "rename to" mode
  // is allowed (path = full destination filename). Once any folder structure
  // is involved (multi-file or any relativePath containing a slash), the
  // path is purely a folder prefix.
  function hasFolderEntries() {
    return queue.some(e => e.relativePath.includes("/"));
  }
  function refreshPathPlaceholder() {
    if (queue.length > 1 || hasFolderEntries()) {
      pathEl.placeholder = "e.g. media/  (prefix prepended to each file's path)";
    } else if (queue.length === 1) {
      pathEl.placeholder = "e.g. media/logo.png  or  media/  (rename, or use as folder)";
    } else {
      pathEl.placeholder = "e.g. media/  (prefix prepended to each file's path)";
    }
  }

  function renderList() {
    if (!queue.length) {
      listEl.style.display = "none";
      listEl.innerHTML = "";
      hintEl.textContent = "No files selected.";
      submitBtn.disabled = true;
      refreshPathPlaceholder();
      return;
    }
    const total = queue.reduce((s, e) => s + e.file.size, 0);
    const folderNote = hasFolderEntries() ? " · folder structure preserved" : "";
    hintEl.textContent = `${queue.length} file${queue.length === 1 ? "" : "s"} selected · ${formatBytes(total)} total${folderNote}`;
    listEl.style.display = "block";
    listEl.innerHTML = queue.map((e, i) => `
      <div class="upload-row" data-i="${i}" style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--border)">
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.relativePath)}">${esc(e.relativePath)}</span>
        <span class="text-muted text-sm">${formatBytes(e.file.size)}</span>
        <span class="upload-row-status text-sm text-muted" style="min-width:70px;text-align:right" data-status="${i}">queued</span>
        <button type="button" class="btn btn-sm btn-ghost" data-remove="${i}" title="Remove from queue" style="padding:2px 8px">×</button>
      </div>
    `).join("");
    const rows = listEl.querySelectorAll(".upload-row");
    if (rows.length) rows[rows.length - 1].style.borderBottom = "none";
    listEl.querySelectorAll("[data-remove]").forEach(btn => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.dataset.remove, 10);
        queue.splice(idx, 1);
        renderList();
      });
    });
    submitBtn.disabled = false;
    refreshPathPlaceholder();
  }

  // Add entries, skipping duplicates by relativePath + size.
  function addEntries(entries) {
    let added = 0, skipped = 0;
    for (const e of entries) {
      if (queue.length + added >= MAX_FILES) { skipped++; continue; }
      if (queue.some(q => q.relativePath === e.relativePath && q.file.size === e.file.size)) continue;
      queue.push(e);
      added++;
    }
    renderList();
    if (skipped > 0) {
      const errEl = modal.querySelector("#upload-file-error");
      errEl.textContent = `Truncated at ${MAX_FILES} files — ${skipped} more were skipped. Upload in batches if needed.`;
    }
  }

  // Recursively walk a FileSystemEntry tree, collecting all FileSystemFileEntry
  // leaves with their full path (relative to the dropped root). Wraps the
  // callback-based APIs as Promises. webkitGetAsEntry is non-standard but
  // implemented in every major browser (Chrome, Firefox, Edge, Safari).
  function readDirectoryEntries(dirReader) {
    return new Promise((resolve, reject) => {
      const out = [];
      const readBatch = () => {
        dirReader.readEntries(batch => {
          if (!batch.length) { resolve(out); return; }
          out.push(...batch);
          readBatch();  // readEntries returns a partial batch; keep calling until empty
        }, reject);
      };
      readBatch();
    });
  }
  async function walkEntry(entry, pathPrefix) {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      // Strip the leading slash that some browsers add to fullPath.
      const rel = (pathPrefix ? pathPrefix + "/" : "") + entry.name;
      return [{ file, relativePath: rel }];
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = await readDirectoryEntries(reader);
      const nested = await Promise.all(
        children.map(c => walkEntry(c, (pathPrefix ? pathPrefix + "/" : "") + entry.name))
      );
      return nested.flat();
    }
    return [];
  }

  // For a DataTransferItemList drop, prefer the entry-based traversal so
  // folders are preserved. Fall back to plain file collection if items isn't
  // available (very old browsers).
  async function extractDroppedEntries(dataTransfer) {
    const items = dataTransfer.items;
    if (items && items.length && typeof items[0].webkitGetAsEntry === "function") {
      const entries = [];
      for (const item of items) {
        const entry = item.webkitGetAsEntry();
        if (entry) entries.push(entry);
      }
      const collected = await Promise.all(entries.map(e => walkEntry(e, "")));
      return collected.flat();
    }
    // Fallback — no folder support.
    return Array.from(dataTransfer.files || []).map(file => ({ file, relativePath: file.name }));
  }

  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length) {
      addEntries(Array.from(fileInput.files).map(file => ({ file, relativePath: file.name })));
    }
    fileInput.value = "";  // Allow re-picking the same file.
  });
  modal.querySelector("#upload-folder-pick").addEventListener("click", (e) => {
    e.preventDefault();
    folderInput.click();
  });
  folderInput.addEventListener("change", () => {
    // The folder picker populates each File's webkitRelativePath, e.g.
    // "images/icons/logo.svg" — exactly the shape we want.
    if (folderInput.files && folderInput.files.length) {
      addEntries(Array.from(folderInput.files).map(file => ({
        file,
        relativePath: file.webkitRelativePath || file.name,
      })));
    }
    folderInput.value = "";
  });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("dragover"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    drop.classList.remove("dragover");
    try {
      const entries = await extractDroppedEntries(e.dataTransfer);
      if (entries.length) addEntries(entries);
    } catch (err) {
      const errEl = modal.querySelector("#upload-file-error");
      errEl.textContent = "Couldn't read dropped folder: " + (err.message || err);
    }
  });

  // Compute the destination path for a single queue entry.
  //   - Empty prefix → use the relativePath as-is.
  //   - Prefix without trailing slash, single plain file, no folder structure
  //     anywhere → treat prefix as a full destination filename (rename mode).
  //   - Otherwise → prefix + "/" + relativePath, with prefix normalized.
  function destinationFor(rawPrefix, entry, treatAsPrefix) {
    const p = rawPrefix.trim().replace(/^\/+/, "");
    if (!p) return entry.relativePath;
    if (treatAsPrefix) {
      const prefix = p.endsWith("/") ? p : p + "/";
      return prefix + entry.relativePath;
    }
    // Single plain file, prefix without trailing slash → use as full path.
    return p;
  }

  modal.querySelector("#upload-file-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!queue.length) return;

    const rawPath = pathEl.value;
    const replace = modal.querySelector("#upload-file-replace").checked;
    const errEl = modal.querySelector("#upload-file-error");
    const progressEl = modal.querySelector("#upload-file-progress");
    const fillEl = modal.querySelector("#upload-file-fill");
    const statusEl = modal.querySelector("#upload-file-status");

    errEl.textContent = "";
    submitBtn.disabled = true;
    progressEl.hidden = false;
    fillEl.style.width = "0%";

    // "Rename mode" is only available when the user dropped a single plain
    // file with no folder structure AND typed a prefix that doesn't end in /.
    const treatAsPrefix = queue.length > 1 || hasFolderEntries() || rawPath.trim().endsWith("/");
    const total = queue.length;
    let succeeded = 0;
    const failures = []; // { name, message }

    // Sequential — keeps order predictable, avoids slamming the server with
    // parallel large uploads, and lets one failure not abort the rest.
    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i];
      const dest = destinationFor(rawPath, entry, treatAsPrefix);
      const statusCell = listEl.querySelector(`[data-status="${i}"]`);
      statusEl.textContent = `Uploading ${i + 1} of ${total}: ${dest}`;
      if (statusCell) { statusCell.textContent = "uploading…"; statusCell.style.color = ""; }

      const fd = new FormData();
      fd.append("file", entry.file);
      fd.append("path", dest);
      fd.append("replace", replace ? "true" : "false");

      try {
        await apiForm(`/sites/${slug}/upload-file`, fd);
        succeeded++;
        if (statusCell) { statusCell.textContent = "done"; statusCell.style.color = "var(--success,#2a8a2a)"; }
      } catch (err) {
        failures.push({ name: entry.relativePath, message: err.message || "Upload failed" });
        if (statusCell) {
          statusCell.textContent = "failed";
          statusCell.style.color = "var(--danger,#c33)";
          statusCell.title = err.message || "Upload failed";
        }
      }
      fillEl.style.width = `${Math.round(((i + 1) / total) * 100)}%`;
    }

    if (failures.length === 0) {
      statusEl.textContent = `Uploaded ${succeeded} file${succeeded === 1 ? "" : "s"}.`;
      modal.remove();
      if (typeof onSuccess === "function") onSuccess({ count: succeeded });
      return;
    }
    statusEl.textContent = `Uploaded ${succeeded} of ${total} — ${failures.length} failed.`;
    errEl.innerHTML = failures.map(f =>
      `<div><code>${esc(f.name)}</code>: ${esc(f.message)}</div>`
    ).join("");
    submitBtn.disabled = false;
  });
};

window.toggleSiteActive = async function (slug, active) {
  await api(`/sites/${slug}/${active ? "enable" : "disable"}`, { method: "POST" });
  loadSites();
};

window.confirmDeleteSite = async function (slug) {
  if (!confirm(`Delete site "${slug}" and ALL its versions? This cannot be undone.`)) return;
  await api(`/sites/${slug}`, { method: "DELETE" });
  loadSites();
};

// --- Site File Manager ---
//
// Lists the current version's files and folders (relative to the served
// content directory) and lets the admin upload, create folders, rename/move,
// duplicate, and delete — singly or in bulk. Every mutation round-trips through
// the server, which enforces path containment and auto-snapshot, and the list
// is re-fetched afterwards so what's shown is always what's on disk.
window.showSiteFiles = async function (slug, name, onChanged) {
  const modal = document.createElement("div");
  modal.className = "modal site-files-modal";
  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-content" style="max-width:900px;max-height:90vh;display:flex;flex-direction:column">
      <h2>${esc(name)} — Files</h2>
      <p class="text-sm text-muted">Loading...</p>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector(".modal-backdrop").addEventListener("click", () => modal.remove());
  const content = modal.querySelector(".modal-content");

  const state = {
    entries: [],          // [{path, kind:"file"|"dir", size, modified}]
    selected: new Set(),
    sortKey: "path",
    sortAsc: true,
    filter: "",
    meta: {},
    dirty: false,         // whether anything changed (to refresh the caller)
  };

  const notify = (msg, isError) => {
    const el = content.querySelector("#fm-status");
    if (!el) return;
    el.textContent = msg || "";
    el.style.color = isError ? "var(--danger)" : "var(--success)";
  };

  async function reload() {
    const data = await api(`/sites/${slug}/files`);
    state.meta = data;
    const files = (data.files || []).map(f => ({ ...f, kind: "file" }));
    const dirs = (data.dirs || []).map(d => ({ path: d, kind: "dir", size: 0, modified: null }));
    state.entries = [...dirs, ...files];
    // Drop selections that no longer exist.
    const live = new Set(state.entries.map(e => e.path));
    state.selected = new Set([...state.selected].filter(p => live.has(p)));
    renderShell();
    renderRows();
  }

  function renderShell() {
    const files = state.entries.filter(e => e.kind === "file");
    const totalSize = files.reduce((sum, f) => sum + f.size, 0);
    const rootNote = state.meta.root_dir ? ` · root: <code>${esc(state.meta.root_dir)}</code>` : "";
    const snapNote = state.meta.auto_snapshot ? ' · <span title="The first change to an untouched version freezes it as a rollback point">auto-snapshot on</span>' : "";
    if (!content.querySelector("#fm-table")) {
      content.innerHTML = `
        <div style="flex:0 0 auto">
          <h2>${esc(name)} — Files</h2>
          <p class="text-sm text-muted" id="fm-summary" style="margin-bottom:10px"></p>
          <div class="fm-toolbar">
            <input type="text" id="fm-search" placeholder="Filter…" autocomplete="off" spellcheck="false">
            <span style="flex:1"></span>
            <button type="button" class="btn btn-sm" id="fm-upload">Upload</button>
            <button type="button" class="btn btn-sm" id="fm-mkdir">New folder</button>
            <button type="button" class="btn btn-sm" id="fm-rename" disabled>Rename / move</button>
            <button type="button" class="btn btn-sm" id="fm-copy" disabled>Duplicate</button>
            <button type="button" class="btn btn-sm btn-danger" id="fm-delete" disabled>Delete</button>
          </div>
        </div>
        <div style="flex:1 1 auto;overflow-y:auto;border:1px solid var(--border);border-radius:6px;min-height:200px">
          <table class="fm-table" id="fm-table">
            <thead>
              <tr>
                <th style="width:28px"><input type="checkbox" id="fm-select-all" title="Select all shown"></th>
                <th data-sort="path" style="cursor:pointer">Path</th>
                <th data-sort="size" style="text-align:right;white-space:nowrap;cursor:pointer">Size</th>
                <th data-sort="modified" style="text-align:right;white-space:nowrap;cursor:pointer">Modified</th>
                <th style="width:1%;white-space:nowrap"></th>
              </tr>
            </thead>
            <tbody id="fm-body"></tbody>
          </table>
        </div>
        <div style="flex:0 0 auto;display:flex;align-items:center;gap:10px;margin-top:10px">
          <span class="text-sm" id="fm-status" style="flex:1;min-height:1.2em"></span>
          <button class="btn btn-ghost close-modal">Close</button>
        </div>
      `;
      bindShell();
    }
    content.querySelector("#fm-summary").innerHTML =
      `Version <code>${esc(state.meta.version || "—")}</code>${rootNote} · ${files.length} files · ${formatBytes(totalSize)}${snapNote}`;
  }

  function visibleEntries() {
    const q = state.filter.toLowerCase();
    const filtered = q ? state.entries.filter(e => e.path.toLowerCase().includes(q)) : state.entries;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (state.sortKey === "path") cmp = a.path.localeCompare(b.path);
      else if (state.sortKey === "size") cmp = a.size - b.size;
      else if (state.sortKey === "modified") cmp = (a.modified || "").localeCompare(b.modified || "");
      return state.sortAsc ? cmp : -cmp;
    });
  }

  function renderRows() {
    const tbody = content.querySelector("#fm-body");
    const rows = visibleEntries();
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="padding:16px;text-align:center;color:var(--text-muted)">No matching files</td></tr>';
    } else {
      tbody.innerHTML = rows.map(e => {
        const slash = e.path.lastIndexOf("/");
        const dir = slash >= 0 ? e.path.substring(0, slash + 1) : "";
        const base = slash >= 0 ? e.path.substring(slash + 1) : e.path;
        const modStr = e.modified ? new Date(e.modified).toLocaleDateString() + " " + new Date(e.modified).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
        const checked = state.selected.has(e.path) ? "checked" : "";
        return `<tr data-path="${esc(e.path)}" class="${checked ? "selected" : ""}">
          <td><input type="checkbox" class="fm-check" ${checked}></td>
          <td class="fm-path" style="font-family:var(--font-mono)">
            ${e.kind === "dir" ? '<span class="fm-icon" title="Folder">📁</span>' : '<span class="fm-icon">📄</span>'}
            ${dir ? '<span class="text-muted">' + esc(dir) + '</span>' : ''}${esc(base)}
          </td>
          <td style="text-align:right;white-space:nowrap">${e.kind === "dir" ? '<span class="text-muted">folder</span>' : formatBytes(e.size)}</td>
          <td style="text-align:right;white-space:nowrap">${modStr}</td>
          <td style="white-space:nowrap;text-align:right">
            <button type="button" class="btn btn-sm btn-ghost" data-row-act="rename" title="Rename or move">Rename</button>
            <button type="button" class="btn btn-sm btn-ghost" data-row-act="copy" title="Duplicate">Copy</button>
            <button type="button" class="btn btn-sm btn-ghost fm-danger" data-row-act="delete" title="Delete">Delete</button>
          </td>
        </tr>`;
      }).join("");
    }
    tbody.querySelectorAll(".fm-check").forEach(cb => {
      cb.addEventListener("change", () => {
        const path = cb.closest("tr").dataset.path;
        if (cb.checked) state.selected.add(path); else state.selected.delete(path);
        cb.closest("tr").classList.toggle("selected", cb.checked);
        updateToolbar();
      });
    });
    tbody.querySelectorAll("[data-row-act]").forEach(btn => {
      btn.addEventListener("click", () => {
        const path = btn.closest("tr").dataset.path;
        const act = btn.dataset.rowAct;
        if (act === "rename") doRename(path);
        else if (act === "copy") doCopy(path);
        else if (act === "delete") doDelete([path]);
      });
    });
    const all = content.querySelector("#fm-select-all");
    all.checked = rows.length > 0 && rows.every(r => state.selected.has(r.path));
    all.indeterminate = !all.checked && rows.some(r => state.selected.has(r.path));
    content.querySelectorAll("[data-sort]").forEach(th => {
      th.textContent = th.textContent.replace(/ [▲▼]$/, "");
      if (th.dataset.sort === state.sortKey) th.textContent += state.sortAsc ? " ▲" : " ▼";
    });
    updateToolbar();
  }

  function updateToolbar() {
    const n = state.selected.size;
    content.querySelector("#fm-rename").disabled = n !== 1;
    content.querySelector("#fm-copy").disabled = n !== 1;
    const del = content.querySelector("#fm-delete");
    del.disabled = n === 0;
    del.textContent = n > 1 ? `Delete (${n})` : "Delete";
  }

  function entryFor(path) { return state.entries.find(e => e.path === path); }

  function reportSnapshot(result) {
    if (result && result.snapshot_version) {
      notify(`Done. The previous state was frozen as version ${result.snapshot_version} before this change.`);
      return true;
    }
    return false;
  }

  async function run(label, fn) {
    notify("");
    try {
      const result = await fn();
      state.dirty = true;
      await reload();
      if (!reportSnapshot(result)) notify(label);
    } catch (err) {
      notify(err.message || "Operation failed", true);
    }
  }

  async function doRename(path) {
    const to = prompt(`Rename or move "${path}".\nEnter the new path (folders are created as needed):`, path);
    if (to == null) return;
    const target = to.trim();
    if (!target || target === path) return;
    await run(`Renamed ${path} → ${target}`, async () => {
      try {
        return await api(`/sites/${slug}/files/rename`, { method: "POST", body: JSON.stringify({ from: path, to: target }) });
      } catch (err) {
        if (/already exists/.test(err.message) && entryFor(path)?.kind === "file" &&
            confirm(`"${target}" already exists. Replace it?`)) {
          return await api(`/sites/${slug}/files/rename`, { method: "POST", body: JSON.stringify({ from: path, to: target, replace: true }) });
        }
        throw err;
      }
    });
  }

  function suggestCopyName(path) {
    const slash = path.lastIndexOf("/");
    const dir = slash >= 0 ? path.substring(0, slash + 1) : "";
    const base = slash >= 0 ? path.substring(slash + 1) : path;
    const dot = base.lastIndexOf(".");
    const isDir = entryFor(path)?.kind === "dir";
    if (isDir || dot <= 0) return `${dir}${base} copy`;
    return `${dir}${base.substring(0, dot)} copy${base.substring(dot)}`;
  }

  async function doCopy(path) {
    const to = prompt(`Duplicate "${path}".\nEnter the destination path:`, suggestCopyName(path));
    if (to == null) return;
    const target = to.trim();
    if (!target || target === path) return;
    await run(`Copied ${path} → ${target}`, async () => {
      try {
        return await api(`/sites/${slug}/files/copy`, { method: "POST", body: JSON.stringify({ from: path, to: target }) });
      } catch (err) {
        if (/already exists/.test(err.message) && entryFor(path)?.kind === "file" &&
            confirm(`"${target}" already exists. Replace it?`)) {
          return await api(`/sites/${slug}/files/copy`, { method: "POST", body: JSON.stringify({ from: path, to: target, replace: true }) });
        }
        throw err;
      }
    });
  }

  async function doDelete(paths) {
    if (!paths.length) return;
    const dirs = paths.filter(p => entryFor(p)?.kind === "dir");
    const preview = paths.slice(0, 10).map(p => `  • ${p}${entryFor(p)?.kind === "dir" ? "/ (folder and everything in it)" : ""}`).join("\n");
    const more = paths.length > 10 ? `\n  …and ${paths.length - 10} more` : "";
    const warn = dirs.length ? "\n\nFolders are deleted recursively." : "";
    const snap = state.meta.auto_snapshot ? "\n\nAuto-snapshot is on: the current state is frozen first if it hasn't been already." : "\n\nThis cannot be undone unless you have a snapshot.";
    if (!confirm(`Delete ${paths.length} item${paths.length === 1 ? "" : "s"} from ${name}?\n\n${preview}${more}${warn}${snap}`)) return;
    await run(`Deleted ${paths.length} item${paths.length === 1 ? "" : "s"}`, async () => {
      const result = await api(`/sites/${slug}/files/delete`, { method: "POST", body: JSON.stringify({ paths }) });
      const failed = (result.results || []).filter(r => !r.ok);
      if (failed.length) throw new Error(`Deleted ${result.deleted}; failed: ${failed.map(f => `${f.path} (${f.error})`).join(", ")}`);
      return result;
    });
  }

  async function doMkdir() {
    const dir = prompt("New folder path (e.g. images/icons):");
    if (dir == null) return;
    const target = dir.trim();
    if (!target) return;
    await run(`Created folder ${target}`, () =>
      api(`/sites/${slug}/files/mkdir`, { method: "POST", body: JSON.stringify({ path: target }) }));
  }

  function bindShell() {
    content.querySelector(".close-modal").addEventListener("click", () => modal.remove());
    content.querySelector("#fm-search").addEventListener("input", (e) => { state.filter = e.target.value.trim(); renderRows(); });
    content.querySelectorAll("[data-sort]").forEach(th => {
      th.addEventListener("click", () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortAsc = !state.sortAsc;
        else { state.sortKey = key; state.sortAsc = true; }
        renderRows();
      });
    });
    content.querySelector("#fm-select-all").addEventListener("change", (e) => {
      const rows = visibleEntries();
      rows.forEach(r => { if (e.target.checked) state.selected.add(r.path); else state.selected.delete(r.path); });
      renderRows();
    });
    content.querySelector("#fm-upload").addEventListener("click", () => {
      showUploadFile(slug, name, () => { state.dirty = true; reload().catch(err => notify(err.message, true)); });
    });
    content.querySelector("#fm-mkdir").addEventListener("click", doMkdir);
    content.querySelector("#fm-rename").addEventListener("click", () => {
      const [path] = [...state.selected];
      if (path) doRename(path);
    });
    content.querySelector("#fm-copy").addEventListener("click", () => {
      const [path] = [...state.selected];
      if (path) doCopy(path);
    });
    content.querySelector("#fm-delete").addEventListener("click", () => doDelete([...state.selected]));
  }

  // Refresh whichever list opened us once the dialog closes after changes.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(modal)) {
      observer.disconnect();
      if (state.dirty && typeof onChanged === "function") onChanged();
    }
  });
  observer.observe(document.body, { childList: true });

  try {
    await reload();
  } catch (err) {
    content.innerHTML = `
      <h2>${esc(name)} — Files</h2>
      <p style="color:var(--danger)">${esc(err.message)}</p>
      <div class="modal-actions"><button class="btn btn-ghost close-modal">Close</button></div>
    `;
    content.querySelector(".close-modal").addEventListener("click", () => modal.remove());
  }
};

// --- Reload Site Cache ---
window.reloadSiteCache = async function (slug, btn) {
  const origText = btn.textContent;
  btn.textContent = "Reloading...";
  btn.disabled = true;
  try {
    await api(`/sites/${slug}/reload`, { method: "POST" });
    btn.textContent = "Reloaded!";
    setTimeout(() => {
      btn.textContent = origText;
      btn.disabled = false;
      loadSites();
    }, 1000);
  } catch (err) {
    btn.textContent = origText;
    btn.disabled = false;
    alert("Reload failed: " + err.message);
  }
};

// --- Analytics ---
// Which page the Analytics view is drilled into (null = overview).
const analyticsState = { path: null, site: null };
let analyticsSitesLoaded = false;
const languageNames = (() => { try { return new Intl.DisplayNames([navigator.language || "en"], { type: "language" }); } catch { return null; } })();

async function loadAnalyticsSites() {
  if (analyticsSitesLoaded) return;
  try {
    const { sites } = await api("/sites");
    const sel = document.getElementById("analytics-site");
    const current = sel.value;
    sel.innerHTML = '<option value="">All sites</option>' +
      [...sites].sort((a, b) => (a.name || a.slug).localeCompare(b.name || b.slug))
        .map(site => `<option value="${esc(site.slug)}">${esc(site.name || site.slug)}</option>`).join("");
    sel.value = current;
    analyticsSitesLoaded = true;
  } catch (e) { console.error("Couldn't load the analytics site list", e); }
}

function bindAnalyticsView() {
  const reload = () => { analyticsState.path = null; analyticsState.site = null; loadAnalytics(); };
  document.getElementById("analytics-site").addEventListener("change", reload);
  ["analytics-humans", "analytics-pages"].forEach(id => document.getElementById(id).addEventListener("change", () => loadAnalytics()));
}

function openAnalyticsPage(site, path) {
  analyticsState.site = site;
  analyticsState.path = path;
  loadAnalytics();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function loadAnalytics() {
  await loadAnalyticsSites();
  const hours = document.getElementById("analytics-range").value;
  const site = analyticsState.path ? analyticsState.site : document.getElementById("analytics-site").value;
  const params = new URLSearchParams({
    hours,
    humans: document.getElementById("analytics-humans").checked ? "1" : "0",
    pages: document.getElementById("analytics-pages").checked ? "1" : "0",
  });
  if (site) params.set("site", site);
  if (analyticsState.path) params.set("path", analyticsState.path);

  let r;
  try { r = await api(`/analytics/insights?${params}`); }
  catch (err) { document.getElementById("analytics-stats").innerHTML = `<div class="text-sm" style="color:var(--danger)">${esc(err.message)}</div>`; return; }

  // Breadcrumb when drilled into one page.
  const crumb = document.getElementById("analytics-crumb");
  if (analyticsState.path) {
    crumb.hidden = false;
    crumb.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="analytics-back">&larr; All pages</button>
      <span class="analytics-crumb-path"><code>${esc(analyticsState.path)}</code>${analyticsState.site ? ` <span class="text-muted text-sm">on ${esc(analyticsState.site)}</span>` : ""}</span>`;
    document.getElementById("analytics-back").addEventListener("click", () => { analyticsState.path = null; analyticsState.site = null; loadAnalytics(); });
  } else {
    crumb.hidden = true;
  }
  document.getElementById("analytics-pages-card").hidden = !!analyticsState.path;
  document.getElementById("analytics-traffic-title").textContent = analyticsState.path ? "Views of this page" : "Traffic";

  const t = r.totals;
  const botPct = t.all_hits ? Math.round((t.bot_hits / t.all_hits) * 100) : 0;
  const topCountry = r.countries[0];
  const topRef = r.referrers[0];
  const unit = r.filter.pages ? "Page views" : "Requests";
  document.getElementById("analytics-stats").innerHTML = `
    <div class="stat-card"><div class="stat-label">${unit}</div><div class="stat-value">${fmt(t.hits)}</div><div class="stat-detail">${r.filter.humans ? "people only" : "everyone"}</div></div>
    <div class="stat-card"><div class="stat-label">Visitors</div><div class="stat-value">${fmt(t.visitors)}</div><div class="stat-detail">distinct IP addresses</div></div>
    <div class="stat-card"><div class="stat-label">Bots &amp; scripts</div><div class="stat-value">${botPct}%</div><div class="stat-detail">${fmt(t.bot_hits)} of ${fmt(t.all_hits)} ${r.filter.pages ? "page fetches" : "requests"}</div></div>
    <div class="stat-card"><div class="stat-label">Top source</div><div class="stat-value analytics-stat-text">${topRef ? esc(topRef.key) : "Direct"}</div><div class="stat-detail">${topCountry ? `most visits from ${esc(countryName(topCountry.key))}` : "no country data"}</div></div>`;

  renderBarChart("analytics-traffic-chart", r.traffic, "hits", "bucket");

  if (!analyticsState.path) {
    const el = document.getElementById("analytics-pages-table");
    if (!r.pages.length) el.innerHTML = '<div class="empty-state"><p>No page views in this range</p></div>';
    else {
      const max = Math.max(...r.pages.map(p => p.hits), 1);
      el.innerHTML = `<table class="analytics-pages"><thead><tr><th>Page</th><th>Site</th><th class="num">Views</th><th class="num">Visitors</th></tr></thead><tbody>${
        r.pages.map((p, i) => `<tr data-page-row="${i}" tabindex="0" title="Show details for ${esc(p.path)}">
          <td><div class="truncate">${esc(p.path)}</div><span class="ranked-bar" style="width:${(p.hits / max) * 100}%"></span></td>
          <td class="text-sm text-muted">${esc(p.site_slug || "—")}</td>
          <td class="num">${fmt(p.hits)}</td><td class="num">${fmt(p.visitors)}</td></tr>`).join("")
      }</tbody></table>`;
      el.querySelectorAll("[data-page-row]").forEach(row => {
        const p = r.pages[row.dataset.pageRow];
        const open = () => openAnalyticsPage(p.site_slug, p.path);
        row.addEventListener("click", open);
        row.addEventListener("keydown", e => { if (e.key === "Enter") open(); });
      });
    }
  }

  const labeled = (rows, label) => rows.map(x => ({ label: label(x.key), hits: x.hits }));
  renderRankedList("analytics-countries", labeled(r.countries, k => countryName(k)), "label", "hits");
  const refs = labeled(r.referrers, k => k);
  if (r.direct_hits) refs.push({ label: "Direct / no referrer", hits: r.direct_hits });
  refs.sort((a, b) => b.hits - a.hits);
  renderRankedList("analytics-referrers", refs, "label", "hits", true);
  renderRankedList("analytics-browsers", labeled(r.browsers, k => k), "label", "hits");
  renderRankedList("analytics-os", labeled(r.os, k => k), "label", "hits");
  renderRankedList("analytics-devices", labeled(r.devices, k => k), "label", "hits");
  renderRankedList("analytics-languages", labeled(r.languages, k => {
    try { return `${languageNames?.of(k) || k} (${k})`; } catch { return k; }
  }), "label", "hits");
  renderRankedList("analytics-bots", r.bots.map(b => ({ label: `${b.name} · ${fmt(b.ips)} IP${b.ips === 1 ? "" : "s"}`, hits: b.hits })), "label", "hits", true);

  renderHeatmap("analytics-heatmap", r.heatmap);

  // Access codes when any were used; otherwise status codes (useful for a single page).
  const extraTitle = document.getElementById("analytics-extra-title");
  if (r.access_codes.length) {
    extraTitle.textContent = "Access codes";
    renderRankedList("analytics-extra", r.access_codes.map(c => ({ label: `🔑 ${c.key} · ${fmt(c.visitors)} visitor${c.visitors === 1 ? "" : "s"}, last ${timeAgo(c.last_seen)}`, hits: c.hits })), "label", "hits", true);
  } else {
    extraTitle.textContent = "Status codes";
    renderRankedList("analytics-extra", labeled(r.statuses, k => String(k)), "label", "hits");
  }
}

// Day-of-week × hour grid in the viewer's local time. The server groups by
// UTC; shift by the local offset (rounded to the hour) here.
function renderHeatmap(containerId, cells) {
  const el = document.getElementById(containerId);
  const offsetMin = -new Date().getTimezoneOffset();
  const shift = Math.round(offsetMin / 60);
  let tzName = "";
  try { tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
  const tzEl = document.getElementById("analytics-tz");
  if (tzEl) tzEl.textContent = `— your local time${tzName ? ` (${tzName})` : ""}`;
  if (!cells.length) { el.innerHTML = '<div class="empty-state"><p>No data</p></div>'; return; }
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const c of cells) {
    let h = c.hour + shift, d = c.dow;
    if (h < 0) { h += 24; d = (d + 6) % 7; }
    if (h > 23) { h -= 24; d = (d + 1) % 7; }
    grid[d][h] += c.hits;
  }
  const max = Math.max(1, ...grid.flat());
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const order = [1, 2, 3, 4, 5, 6, 0]; // Monday first
  const hourLabel = h => h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`;
  el.innerHTML = `<div class="heatmap" role="table" aria-label="Visits by day and hour">
    <div class="heatmap-row heatmap-head" role="row"><span></span>${Array.from({ length: 24 }, (_, h) => `<span class="heatmap-hour">${h % 3 === 0 ? hourLabel(h) : ""}</span>`).join("")}</div>
    ${order.map(d => `<div class="heatmap-row" role="row"><span class="heatmap-day">${days[d]}</span>${grid[d].map((v, h) => {
      const pct = v ? Math.max(12, Math.round((v / max) * 100)) : 0;
      return `<span class="heatmap-cell" style="--level:${pct}%" title="${days[d]} ${hourLabel(h)}–${hourLabel((h + 1) % 24)}: ${fmt(v)}"></span>`;
    }).join("")}</div>`).join("")}
  </div>`;
}

// --- Logs ---
async function loadLogs() {
  // Build query string from filters
  const params = new URLSearchParams({ limit: "200" });
  const statusFilter = document.getElementById("log-filter-status").value;
  const countryFilter = document.getElementById("log-filter-country").value;
  const siteFilter = document.getElementById("log-filter-site").value;
  const searchFilter = document.getElementById("log-filter-search").value.trim();

  if (statusFilter) params.set("status", statusFilter);
  if (countryFilter) params.set("country", countryFilter);
  if (siteFilter) params.set("site", siteFilter);
  if (searchFilter) params.set("search", searchFilter);

  const logs = await api(`/analytics/recent?${params}`);
  const tbody = document.getElementById("logs-body");

  // Populate filter dropdowns with unique values from results
  populateLogFilterOptions(logs);

  if (!logs.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted)">No matching requests</td></tr>`;
    return;
  }

  tbody.innerHTML = logs.map((r) => {
    const statusClass = r.status < 300 ? "status-2xx" : r.status < 400 ? "status-3xx" : r.status < 500 ? "status-4xx" : "status-5xx";
    const isBlocked = r.status === 403 || r.flag === "blocked";
    const flagChip = FLAG_CHIPS[r.flag] || (r.status === 403 ? FLAG_CHIPS.blocked : "");
    // Annotate /_mcp rows with the site(s) the call touched, when known.
    const isMcp = r.path === "/_mcp" || r.path?.startsWith("/_mcp/");
    const pathDisplay = isMcp && r.site_slug
      ? `${esc(r.path)} <span class="text-sm text-muted">(${esc(r.site_slug)})</span>`
      : esc(r.path);
    const pathTitle = isMcp && r.site_slug ? `${r.path} (${r.site_slug})` : r.path;
    return `
      <tr${isBlocked ? ' class="row-blocked"' : ""}>
        <td>${timeAgo(r.created_at)}</td>
        <td>${r.method}</td>
        <td class="truncate" title="${esc(pathTitle)}${r.access_code ? ` — access code: ${esc(r.access_code)}` : ""}">${pathDisplay}${r.access_code ? ` <span class="chip-access" title="Access code used">🔑 ${esc(r.access_code)}</span>` : ""}</td>
        <td><span class="status-badge ${statusClass}">${r.status}</span>${flagChip}</td>
        <td class="text-sm">${esc(r.browser || "—")}</td>
        <td class="text-mono text-sm log-ip">${esc(r.ip)}${isSuperAdmin && r.ip && r.ip !== "unknown" && r.flag !== "blocked" ? ` <button type="button" class="btn-link danger log-block" data-block-ip="${esc(r.ip)}" title="Block this IP for 24 hours">Block</button>` : ""}</td>
        <td>${countryName(r.country)}</td>
        <td class="text-mono text-sm">${r.response_time_ms?.toFixed(1) ?? "—"}ms</td>
      </tr>
    `;
  }).join("");
  tbody.querySelectorAll("[data-block-ip]").forEach(btn => btn.addEventListener("click", () => blockIpFromLogs(btn.dataset.blockIp)));
}

const FLAG_CHIPS = {
  blocked: ' <span class="chip-blocked" title="IP is blocked">Blocked</span>',
  trap: ' <span class="chip-blocked chip-trap" title="Scanner probe — counted toward a block">Probe</span>',
  ratelimited: ' <span class="chip-blocked chip-soft" title="Over the per-IP rate limit">Rate-limited</span>',
  "ai-bot": ' <span class="chip-blocked chip-soft" title="AI crawler refused by this site">AI bot</span>',
  geo: ' <span class="chip-blocked chip-soft" title="Country not allowed">Geo</span>',
};

function populateLogFilterOptions(logs) {
  // Countries
  const countrySelect = document.getElementById("log-filter-country");
  const currentCountry = countrySelect.value;
  const countries = [...new Set(logs.map(r => r.country).filter(Boolean))].sort();
  countrySelect.innerHTML = '<option value="">All Countries</option>' +
    countries.map(c => `<option value="${esc(c)}" ${c === currentCountry ? "selected" : ""}>${esc(countryName(c))}</option>`).join("");

  // Sites
  const siteSelect = document.getElementById("log-filter-site");
  const currentSite = siteSelect.value;
  const sites = [...new Set(logs.map(r => r.site_slug).filter(Boolean))].sort();
  siteSelect.innerHTML = '<option value="">All Sites</option>' +
    sites.map(s => `<option value="${esc(s)}" ${s === currentSite ? "selected" : ""}>${esc(s)}</option>`).join("");
}

// --- Render Helpers ---
function renderBarChart(containerId, data, valueKey, labelKey) {
  const el = document.getElementById(containerId);
  if (!data || !data.length) {
    el.innerHTML = '<div class="empty-state"><p>No data</p></div>';
    return;
  }
  const max = Math.max(...data.map((d) => d[valueKey]), 1);

  // Pick ~4-6 evenly spaced X-axis labels
  const labelCount = Math.min(data.length, 6);
  const labelIndices = new Set();
  if (data.length <= 6) {
    data.forEach((_, i) => labelIndices.add(i));
  } else {
    for (let i = 0; i < labelCount; i++) {
      labelIndices.add(Math.round(i * (data.length - 1) / (labelCount - 1)));
    }
  }

  // Format Y-axis values
  const mid = Math.round(max / 2);
  const fmtVal = (v) => v >= 1000 ? (v / 1000).toFixed(1) + "k" : v;

  el.innerHTML = `<div class="chart-wrap">
    <div class="chart-y-axis">
      <span>${fmtVal(max)}</span>
      <span>${fmtVal(mid)}</span>
      <span>0</span>
    </div>
    <div class="chart-main">
      <div class="bar-chart">
        ${data.map((d, i) => {
          const pct = (d[valueKey] / max) * 100;
          const label = d[labelKey]?.replace("T", " ").substring(5, 16) || "";
          return `<div class="bar" style="height:${d[valueKey] ? Math.max(pct, 2) : 0}%" title="${label}: ${d[valueKey]}">
            <div class="bar-tooltip">${label}<br>${d[valueKey]} hits</div>
          </div>`;
        }).join("")}
      </div>
      <div class="chart-x-axis">
        ${data.map((d, i) => {
          const label = d[labelKey]?.replace("T", " ").substring(5, 16) || "";
          // Show time only (HH:MM) for shorter labels when there are many bars
          const shortLabel = label.length > 6 ? label.substring(6) : label;
          return `<span class="chart-x-label" style="visibility:${labelIndices.has(i) ? "visible" : "hidden"}">${shortLabel}</span>`;
        }).join("")}
      </div>
    </div>
  </div>`;
}

// Stacked bandwidth chart: response bytes (out) on bottom, request bytes (in)
// stacked above. Y-axis labels and tooltips auto-format with formatBytes.
function renderBandwidthChart(containerId, legendId, data) {
  const el = document.getElementById(containerId);
  const legendEl = legendId ? document.getElementById(legendId) : null;
  if (legendEl) legendEl.innerHTML = "";
  if (!data || !data.length || !data.some(d => (d.request_bytes || 0) + (d.response_bytes || 0) > 0)) {
    el.innerHTML = '<div class="empty-state"><p>No data</p></div>';
    return;
  }

  const totals = data.map(d => (d.request_bytes || 0) + (d.response_bytes || 0));
  const max = Math.max(...totals, 1);
  const mid = Math.round(max / 2);

  const labelCount = Math.min(data.length, 6);
  const labelIndices = new Set();
  if (data.length <= 6) {
    data.forEach((_, i) => labelIndices.add(i));
  } else {
    for (let i = 0; i < labelCount; i++) {
      labelIndices.add(Math.round(i * (data.length - 1) / (labelCount - 1)));
    }
  }

  el.innerHTML = `<div class="chart-wrap">
    <div class="chart-y-axis">
      <span>${formatBytes(max)}</span>
      <span>${formatBytes(mid)}</span>
      <span>0</span>
    </div>
    <div class="chart-main">
      <div class="bar-chart">
        ${data.map((d, i) => {
          const out = d.response_bytes || 0;
          const inn = d.request_bytes || 0;
          const total = out + inn;
          const pct = (total / max) * 100;
          const outPct = total > 0 ? (out / total) * 100 : 0;
          const label = d.bucket?.replace("T", " ").substring(5, 16) || "";
          return `<div class="bar bar-stacked" style="height:${Math.max(pct, 2)}%" title="${label}: ${formatBytes(total)}">
            <div class="bar-seg bar-seg-in" style="height:${100 - outPct}%"></div>
            <div class="bar-seg bar-seg-out" style="height:${outPct}%"></div>
            <div class="bar-tooltip">${label}<br>${formatBytes(out)} out<br>${formatBytes(inn)} in</div>
          </div>`;
        }).join("")}
      </div>
      <div class="chart-x-axis">
        ${data.map((d, i) => {
          const label = d.bucket?.replace("T", " ").substring(5, 16) || "";
          const shortLabel = label.length > 6 ? label.substring(6) : label;
          return `<span class="chart-x-label" style="visibility:${labelIndices.has(i) ? "visible" : "hidden"}">${shortLabel}</span>`;
        }).join("")}
      </div>
    </div>
  </div>`;

  if (legendEl) {
    legendEl.innerHTML = `
      <span class="legend-item"><span class="legend-swatch legend-swatch-out"></span>Sent (out)</span>
      <span class="legend-item"><span class="legend-swatch legend-swatch-in"></span>Received (in)</span>
    `;
  }
}

function renderRankedList(containerId, data, labelKey, valueKey, truncateLabel = false) {
  const el = document.getElementById(containerId);
  if (!data || !data.length) {
    el.innerHTML = '<div class="empty-state"><p>No data</p></div>';
    return;
  }
  const max = Math.max(...data.map((d) => d[valueKey]), 1);
  el.innerHTML = `<ul class="ranked-list">
    ${data.map((d) => `
      <li class="ranked-item">
        <div style="flex:1;min-width:0">
          <span class="label ${truncateLabel ? "truncate" : ""}">${esc(String(d[labelKey] || "—"))}</span>
          <span class="ranked-bar" style="width:${(d[valueKey] / max) * 100}%"></span>
        </div>
        <span class="value">${fmt(d[valueKey])}</span>
      </li>
    `).join("")}
  </ul>`;
}

// --- Utility ---
// HTML-escape for text *and* attribute contexts. Quotes must be escaped too:
// values such as access-code names (editable by site users) and client IPs
// (from request headers) are interpolated into quoted attributes, where an
// unescaped " would let them break out and inject handlers.
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Encode a value as a JavaScript string literal safe to embed inside an
// inline event-handler attribute. esc() alone is not enough there: it
// HTML-escapes, but an apostrophe survives and terminates a single-quoted
// JS string (a site named "David's Software Projects" broke every button
// on its card). JSON.stringify yields a double-quoted literal with inner
// quotes/backslashes escaped; the quotes are then entity-encoded here (esc()
// can't do it — text-node serialization leaves quotes alone) so the attribute
// parser decodes them back before the JS runs.
function jsArg(v) {
  return JSON.stringify(String(v ?? ""))
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmt(n) {
  if (n == null) return "0";
  return n.toLocaleString();
}

const QUOTA_UNITS = { MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${bytes.toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

function timeAgo(dateStr) {
  if (!dateStr) return "—";
  const date = new Date(dateStr + (dateStr.includes("Z") ? "" : "Z"));
  const diff = (Date.now() - date.getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return date.toLocaleDateString();
}

function timeUntil(dateStr) {
  if (!dateStr) return "Never";
  const date = new Date(dateStr + (dateStr.includes("Z") ? "" : "Z"));
  const diff = (date.getTime() - Date.now()) / 1000;
  if (diff <= 0) return "Expired";
  if (diff < 3600) return `in ${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `in ${Math.floor(diff / 3600)}h`;
  if (diff < 604800) return `in ${Math.floor(diff / 86400)}d`;
  return date.toLocaleDateString();
}
