// Hoster repository site — built-in document library UI.
//
// Talks to the site's own API under `_repo/api/` (relative to <base href>, so
// the same bundle works at /<slug>/ and at the root of a custom domain).
// No inline handlers anywhere: the page runs under `script-src 'self'`.

(() => {
  "use strict";

  const API = "_repo/api/";
  const $ = (id) => document.getElementById(id);

  // ---------- State ----------
  const state = {
    info: null,          // GET info
    csrf: null,
    canWrite: false,
    canRead: false,
    files: [],           // flat list from GET tree
    dirs: [],
    tags: [],            // this repository's tag library (GET tree / GET tags)
    tagFilter: new Set(),// tag ids the listing is filtered to (all must match)
    stats: null,
    cwd: "",             // current folder ("" = root)
    view: localStorage.getItem("repo.view") || "grid",
    sort: ({ kind: "type" })[localStorage.getItem("repo.sort")] || localStorage.getItem("repo.sort") || "name",
    sortDir: localStorage.getItem("repo.sortDir") || defaultSortDir(localStorage.getItem("repo.sort") || "name"),
    nameWidth: Number(localStorage.getItem("repo.nameWidth")) || 0, // 0 = share the space
    search: "",
    selected: new Set(), // paths
    previewPath: null,
    trashMode: false,
    uploads: [],         // { name, size, status, pct }
    treeRev: null,       // content hash of the last tree applied (GET tree `rev`)
  };

  // ---------- Helpers ----------
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  function fmtDate(s) {
    if (!s) return "";
    const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
    if (Number.isNaN(d.getTime())) return s;
    return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }
  function timeAgo(s) {
    if (!s) return "";
    const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return "just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
    return d.toLocaleDateString();
  }
  function baseName(p) { const i = p.lastIndexOf("/"); return i === -1 ? p : p.slice(i + 1); }
  function parentOf(p) { const i = p.lastIndexOf("/"); return i === -1 ? "" : p.slice(0, i); }
  function joinPath(dir, name) { return dir ? `${dir}/${name}` : name; }
  function fileUrl(path, opts = {}) {
    let u = `${API}file?path=${encodeURIComponent(path)}`;
    if (opts.v) u += `&v=${opts.v}`;
    if (opts.dl) u += "&dl=1";
    return u;
  }
  function extOf(name) { const m = /\.([a-z0-9]+)$/i.exec(name); return m ? m[1].toLowerCase() : ""; }

  const isLink = (f) => f && f.kind === "file" && f.mime === "application/x-hoster-weblink";
  const displayName = (f) => isLink(f) ? f.name.replace(/\.weblink$/i, "") : f.name;
  // Link files are tiny JSON docs; fetched lazily and cached per version so
  // cards can show the page's title/image without a round trip per render.
  const linkCache = new Map();
  async function loadLink(f) {
    const key = `${f.path}@${f.version_no}`;
    if (linkCache.has(key)) return linkCache.get(key);
    const p = fetch(fileUrl(f.path) + `&_v=${f.version_no}`, { credentials: "same-origin" })
      .then(r => r.ok ? r.json() : null).then(d => (d && typeof d.url === "string") ? d : null).catch(() => null);
    linkCache.set(key, p);
    return p;
  }
  // ---------- File types ----------
  // One table drives both the list's Type column and the icons, so the two
  // always agree. Matched by extension first (what people recognize), then
  // by MIME type for files whose name doesn't say.
  const FT = {
    folder:  { label: "Folder", color: "#e0a100", glyph: "folder" },
    link:    { label: "Link", color: "#2563eb", glyph: "link" },
    html:    { label: "Web page", color: "#2563eb", glyph: "globe" },
    pdf:     { label: "PDF", color: "#d93025", badge: "PDF" },
    word:    { label: "Word document", color: "#2b579a", badge: "DOC" },
    excel:   { label: "Excel workbook", color: "#1d7044", badge: "XLS" },
    csv:     { label: "CSV", color: "#1d7044", badge: "CSV" },
    ppt:     { label: "PowerPoint", color: "#c43e1c", badge: "PPT" },
    keynote: { label: "Keynote", color: "#1d6fd8", badge: "KEY" },
    pages:   { label: "Pages document", color: "#e8792b", badge: "PGS" },
    numbers: { label: "Numbers sheet", color: "#1f9d55", badge: "NUM" },
    odt:     { label: "OpenDocument text", color: "#2b579a", badge: "ODT" },
    ods:     { label: "OpenDocument sheet", color: "#1d7044", badge: "ODS" },
    odp:     { label: "OpenDocument slides", color: "#c43e1c", badge: "ODP" },
    rtf:     { label: "Rich text", color: "#2b579a", badge: "RTF" },
    image:   { label: "Image", color: "#0d9488", glyph: "image" },
    video:   { label: "Video", color: "#7c3aed", glyph: "video" },
    audio:   { label: "Audio", color: "#db2777", glyph: "audio" },
    archive: { label: "Archive", color: "#6b7280", badge: "ZIP" },
    markdown:{ label: "Markdown", color: "#334155", badge: "MD" },
    json:    { label: "JSON", color: "#b45309", badge: "{ }" },
    xml:     { label: "XML", color: "#b45309", badge: "XML" },
    code:    { label: "Code", color: "#b45309", badge: "</>" },
    text:    { label: "Text", color: "#64748b", glyph: "text" },
    file:    { label: "File", color: "#64748b" },
  };
  const FT_EXT = {
    pdf: "pdf", html: "html", htm: "html", doc: "word", docx: "word", dot: "word", dotx: "word",
    xls: "excel", xlsx: "excel", xlsm: "excel", csv: "csv", tsv: "csv", ppt: "ppt", pptx: "ppt", pps: "ppt", ppsx: "ppt",
    key: "keynote", pages: "pages", numbers: "numbers", odt: "odt", ods: "ods", odp: "odp", rtf: "rtf",
    md: "markdown", markdown: "markdown", json: "json", xml: "xml", txt: "text", log: "text",
    zip: "archive", gz: "archive", tgz: "archive", tar: "archive", "7z": "archive", rar: "archive", bz2: "archive",
    js: "code", ts: "code", css: "code", py: "code", sh: "code", sql: "code", yml: "code", yaml: "code",
    jpg: "image", jpeg: "image", png: "image", gif: "image", webp: "image", svg: "image", heic: "image", avif: "image", bmp: "image", tif: "image", tiff: "image", ico: "image",
    mp4: "video", mov: "video", m4v: "video", webm: "video", avi: "video", mkv: "video",
    mp3: "audio", m4a: "audio", wav: "audio", aac: "audio", ogg: "audio", flac: "audio",
  };
  function fileTypeKey(f) {
    if (f.kind === "dir") return "folder";
    const m = f.mime || "";
    if (m === "application/x-hoster-weblink") return "link";
    const byExt = FT_EXT[extOf(f.name || f.path || "")];
    if (byExt) return byExt;
    if (m === "text/html") return "html";
    if (m === "application/pdf") return "pdf";
    if (m.startsWith("image/")) return "image";
    if (m.startsWith("video/")) return "video";
    if (m.startsWith("audio/")) return "audio";
    if (m === "text/markdown") return "markdown";
    if (m === "application/json") return "json";
    if (/xml/.test(m)) return "xml";
    if (/wordprocessing|msword/.test(m)) return "word";
    if (/spreadsheet|excel/.test(m)) return "excel";
    if (/presentation|powerpoint/.test(m)) return "ppt";
    if (/zip|tar|gzip|7z|rar|compressed/.test(m)) return "archive";
    if (m.startsWith("text/")) return "text";
    return "file";
  }
  // "PNG image", "MP4 video" — the format matters for media; the rest read
  // best as the app people know them by.
  function typeLabel(f) {
    const key = fileTypeKey(f), ext = extOf(f.name || "").toUpperCase();
    if (["image", "video", "audio"].includes(key) && ext) return `${ext} ${FT[key].label.toLowerCase()}`;
    if (key === "archive" && ext) return `${ext} archive`;
    if (key === "code" && ext) return `${ext} file`;
    if (key === "file" && ext) return `${ext} file`;
    return FT[key].label;
  }
  const GLYPHS = {
    folder: (c) => `<path d="M2.5 6.5a2 2 0 0 1 2-2h4.6l2 2.2h8.4a2 2 0 0 1 2 2v9.8a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="${c}" stroke="${c}" stroke-width="1"/><path d="M2.5 9.5h19" stroke="#fff" stroke-opacity=".45" stroke-width="1"/>`,
    globe: (c) => `<g fill="none" stroke="${c}" stroke-width="1.8"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c2.6 2.6 3.9 5.8 3.9 9.5s-1.3 6.9-3.9 9.5c-2.6-2.6-3.9-5.8-3.9-9.5S9.4 5.1 12 2.5z"/></g>`,
    link: (c) => `<g fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></g>`,
    image: (c) => `<rect x="2.5" y="3.5" width="19" height="17" rx="2.5" fill="${c}" fill-opacity=".12" stroke="${c}" stroke-width="1.6"/><circle cx="8.5" cy="9" r="1.8" fill="${c}"/><path d="M3.5 18.5l5.5-5.5 3.5 3.5 3-3 5 5" fill="none" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>`,
    video: (c) => `<rect x="2.5" y="4.5" width="19" height="15" rx="2.5" fill="${c}" fill-opacity=".12" stroke="${c}" stroke-width="1.6"/><path d="M10 8.8v6.4l5.4-3.2z" fill="${c}"/>`,
    audio: (c) => `<g fill="${c}"><path d="M9 17.5V5.2l11-2.2v12.3" fill="none" stroke="${c}" stroke-width="1.8"/><circle cx="6.5" cy="17.5" r="2.8"/><circle cx="17.5" cy="15.3" r="2.8"/></g>`,
  };
  const PAGE = `M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z`;
  function fileTypeSvg(key) {
    const t = FT[key] || FT.file, c = t.color;
    let inner;
    if (t.glyph && GLYPHS[t.glyph]) inner = GLYPHS[t.glyph](c);
    else {
      inner = `<path d="${PAGE}" fill="var(--bg-card, #fff)" stroke="${c}" stroke-width="1.5"/><path d="M14.5 2v5.5H20" fill="none" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"/>`;
      if (t.badge) {
        // The badge overhangs the page's left edge (the familiar Office/PDF
        // look) so three letters stay legible at list-row size.
        const w = t.badge.length > 2 ? 19 : 14, x = Math.max(0.5, 11.5 - w / 2);
        inner += `<rect x="${x}" y="10.5" width="${w}" height="9.5" rx="1.6" fill="${c}"/><text x="${x + w / 2}" y="17.7" text-anchor="middle" font-family="-apple-system,'Segoe UI',Helvetica,Arial,sans-serif" font-size="7.2" font-weight="800" letter-spacing="-.2" fill="#fff">${esc(t.badge)}</text>`;
      } else if (t.glyph === "text" || key === "text") {
        inner += `<path d="M7.5 11h9M7.5 14h9M7.5 17h6" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/>`;
      }
    }
    return `<svg class="ficon" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  }
  function iconFor(file) { return fileTypeSvg(fileTypeKey(file)); }
  function previewKind(mime) {
    if (!mime) return "none";
    if (mime === "application/x-hoster-weblink") return "link";
    if (mime === "text/html") return "html";
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    if (mime === "application/pdf") return "pdf";
    if (mime === "text/markdown") return "markdown";
    if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml") return "text";
    return "none";
  }
  const isTextFile = (f) => ["text", "markdown"].includes(previewKind(f.mime)) && !["text/html", "application/xml", "text/xml"].includes(f.mime);

  let toastTimer = null;
  function toast(msg, isError = false) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.toggle("error", !!isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 5000 : 2600);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body && typeof opts.body === "string" && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    if (opts.method && opts.method !== "GET" && state.csrf) headers["X-CSRF-Token"] = state.csrf;
    const res = await fetch(API + path, { ...opts, headers, credentials: "same-origin" });
    const type = res.headers.get("content-type") || "";
    if (!type.includes("application/json")) {
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return res;
    }
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.signIn = !!data.sign_in;
      err.data = data;
      if (err.signIn) sessionLost();
      throw err;
    }
    return data;
  }

  // The server answered "sign in required" to something that used to work:
  // the session expired or was revoked. Re-read the shell (which flips the
  // page back to its signed-out state) and put the sign-in dialog up once.
  let sessionLostAt = 0;
  function sessionLost() {
    if (Date.now() - sessionLostAt < 2000) return;
    sessionLostAt = Date.now();
    state.csrf = null;
    closeModals(); // whatever was in flight can't complete without a session
    loadInfo().then(() => {
      toast("Your session has ended — please sign in again", true);
      if (state.canRead) loadTree(); else render();
      openSignIn();
    }).catch(() => {});
  }

  // ---------- Markdown (small, safe) ----------
  // Escapes the whole input first, then applies block + inline patterns to the
  // escaped text, so no raw HTML from the document ever reaches the DOM.
  function renderMarkdown(src) {
    const lines = src.replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;
    const inline = (t) => {
      t = esc(t);
      t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
      t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `<img alt="${alt}" src="${safeUrl(url, true)}">`);
      t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, url) => `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`);
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_]+)__/g, "<strong>$1</strong>");
      t = t.replace(/(^|[^*\w])\*([^*]+)\*(?!\w)/g, "$1<em>$2</em>").replace(/(^|[^_\w])_([^_]+)_(?!\w)/g, "$1<em>$2</em>");
      t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
      t = t.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_, pre, url) => `${pre}<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`);
      return t;
    };
    const safeUrl = (u, isImage = false) => {
      // Already HTML-escaped input; decode the few entities we might have hit.
      const raw = u.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      if (/^(https?:|mailto:)/i.test(raw)) return esc(raw);
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return "#"; // javascript:, data:, etc.
      // Relative → a file in this repository, resolved against the current folder.
      const rel = raw.replace(/^\.\//, "");
      const target = rel.startsWith("/") ? rel.slice(1) : joinPath(parentOf(state.previewPath || ""), rel);
      return esc(isImage ? fileUrl(target) : `?file=${encodeURIComponent(target)}`);
    };
    while (i < lines.length) {
      let line = lines[i];
      if (/^\s*$/.test(line)) { i++; continue; }
      let m;
      if ((m = /^(`{3,}|~{3,})\s*(\w+)?\s*$/.exec(line))) {
        const fence = m[1][0]; const buf = [];
        i++;
        while (i < lines.length && !new RegExp(`^${fence}{3,}\\s*$`).test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`);
        continue;
      }
      if ((m = /^(#{1,6})(?:\s+(.*?))?\s*#*$/.exec(line))) { out.push(`<h${m[1].length}>${inline(m[2] || "")}</h${m[1].length}>`); i++; continue; }
      if (/^(\s*[-*_]){3,}\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (/^>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
        out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
        continue;
      }
      if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()));
        const head = cells(line); i += 2; const rows = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push(`<table><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
        continue;
      }
      if ((m = /^\s*([-*+]|\d+[.)])\s+/.exec(line))) {
        const ordered = /\d/.test(m[1]); const items = [];
        const re = /^\s*([-*+]|\d+[.)])\s+(.*)$/;
        while (i < lines.length && re.test(lines[i])) {
          let text = re.exec(lines[i])[2]; i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !re.test(lines[i])) text += " " + lines[i++].trim();
          const task = /^\[([ xX])\]\s+/.exec(text);
          if (task) text = `<input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}>` + inline(text.slice(task[0].length));
          else text = inline(text);
          items.push(`<li>${text}</li>`);
        }
        out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
        continue;
      }
      // Paragraph: always consume the current line (even if it looks like the
      // start of another block that didn't fully match, e.g. "## " while a
      // heading is still being typed) so the loop can never stall.
      const buf = [lines[i++]];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}(\s|$)|>|`{3}|~{3}|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<p>${inline(buf.join("\n")).replace(/ {2}\n/g, "<br>").replace(/\n/g, " ")}</p>`);
    }
    return out.join("\n");
  }

  // ---------- Loading ----------
  async function loadInfo() {
    const info = await api("info");
    state.info = info;
    state.csrf = info.auth.csrf_token;
    state.canWrite = info.auth.can_write;
    state.canRead = info.auth.can_read;
    state.stats = info.stats;
    document.title = info.name;
    $("repo-title").textContent = info.name;
    const desc = $("repo-description");
    desc.textContent = info.description || "";
    desc.hidden = !info.description;
    const banner = $("hero-banner");
    if (info.banner) {
      banner.style.backgroundImage = `url("_repo/banner?t=${Date.now()}")`;
      banner.hidden = false;
    } else banner.hidden = true;
    renderWho();
    renderStorage();
    document.querySelectorAll(".writer-only").forEach(el => { el.hidden = !state.canWrite; });
    $("gate").hidden = state.canRead;
    $("toolbar").hidden = !state.canRead;
    $("main").hidden = !state.canRead || state.trashMode;
    if (!state.canRead) {
      $("gate-title").textContent = info.auth.authenticated ? "You don't have access to this repository" : "Sign in to view this repository";
      $("gate-text").textContent = info.auth.authenticated
        ? `You're signed in as ${info.auth.username}, but this repository isn't shared with your account.`
        : "These documents are private. Sign in with your Hoster account to continue.";
      $("gate-signin").textContent = info.auth.authenticated ? "Switch account" : "Sign in";
      $("gate-passkey").hidden = info.auth.authenticated || !passkeyAvailable();
      $("gate-signin").classList.toggle("btn-primary", info.auth.authenticated || !passkeyAvailable());
      $("gate-error").textContent = "";
    }
    // Signed in on a temporary password: nothing else works until it's
    // replaced, so the dialog comes up over whatever the page shows.
    if (info.auth.authenticated && info.auth.must_change_password) openPasswordChange();
    else $("pwchange-modal").hidden = true;
  }

  function openPasswordChange() {
    ["pwchange-current", "pwchange-new", "pwchange-confirm"].forEach(id => { $(id).value = ""; });
    $("pwchange-error").textContent = "";
    $("pwchange-modal").hidden = false;
    setTimeout(() => $("pwchange-current").focus(), 0);
  }
  $("pwchange-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("pwchange-error");
    errEl.textContent = "";
    const current = $("pwchange-current").value, password = $("pwchange-new").value;
    if (password !== $("pwchange-confirm").value) { errEl.textContent = "Passwords do not match"; return; }
    if (password === current) { errEl.textContent = "Choose a password different from the temporary one"; return; }
    try {
      await api("auth/change-password", { method: "POST", body: JSON.stringify({ current, password }) });
      closeModals();
      await boot();
      toast("Password set — you're all signed in");
    } catch (err) { errEl.textContent = err.message; }
  });
  $("pwchange-signout").addEventListener("click", async () => { closeModals(); await signOut(); });

  function renderWho() {
    const a = state.info.auth;
    const el = $("who");
    if (a.authenticated) {
      const offerPasskey = state.info.passkey_supported && !state.info.passkey_for_you && passkeysInBrowser();
      el.innerHTML = `<span class="name">${esc(a.username)}</span><span class="muted">${a.can_write ? "· can edit" : "· view only"}</span> ${offerPasskey ? '<button type="button" class="btn btn-sm" id="add-passkey-btn" title="Sign in here with Touch ID / Face ID / a security key next time">Add passkey</button> ' : ""}<button type="button" class="btn btn-sm" id="signout-btn">Sign out</button>`;
      $("signout-btn").addEventListener("click", signOut);
      $("add-passkey-btn")?.addEventListener("click", openPasskeyDialog);
    } else {
      el.innerHTML = `<button type="button" class="btn btn-primary" id="signin-btn">Sign in</button>`;
      $("signin-btn").addEventListener("click", () => openSignIn());
    }
  }

  function renderStorage() {
    const s = state.stats;
    const el = $("storage-meter");
    if (!s || !state.canWrite) { el.hidden = true; return; }
    el.hidden = false;
    const pct = s.quota_bytes > 0 ? Math.min(100, (s.used_bytes / s.quota_bytes) * 100) : 0;
    const fill = $("storage-fill");
    fill.style.width = `${pct}%`;
    fill.className = "storage-fill" + (pct >= 98 ? " full" : pct >= 85 ? " warn" : "");
    $("storage-label").textContent = s.quota_bytes > 0
      ? `${fmtBytes(s.used_bytes)} of ${fmtBytes(s.quota_bytes)} used · ${s.file_count} file${s.file_count === 1 ? "" : "s"}`
      : `${fmtBytes(s.used_bytes)} used · ${s.file_count} file${s.file_count === 1 ? "" : "s"}`;
    const tc = $("trash-count");
    if (tc) tc.textContent = s.trash_count ? String(s.trash_count) : "";
  }

  async function loadTree() {
    if (!state.canRead) return;
    applyTree(await api("tree"));
  }

  function applyTree(data) {
    state.treeRev = data.rev || null;
    state.files = data.files;
    state.dirs = data.dirs;
    state.tags = data.tags || [];
    state.stats = data.stats;
    for (const id of [...state.tagFilter]) if (!state.tags.some(t => t.id === id)) state.tagFilter.delete(id);
    // Prune selections that vanished.
    const live = new Set([...state.files, ...state.dirs].map(f => f.path));
    for (const p of [...state.selected]) if (!live.has(p)) state.selected.delete(p);
    if (state.previewPath && !live.has(state.previewPath)) closePreview();
    renderStorage();
    render();
    if (state.previewPath) showPreview(state.previewPath, { keep: true });
  }

  // ---------- Picking up other people's changes ----------
  // The tree response carries a content hash (also its ETag). While the page
  // is visible we re-ask with If-None-Match: an unchanged repository costs a
  // bodiless 304, a changed one hands back the new tree to apply.
  const POLL_MS = 30000;
  let checking = false, lastCheck = 0;

  function busy() {
    return !!dragPaths
      || document.querySelector(".modal:not([hidden])")
      || state.uploads.some(u => u.status === "queued" || u.status === "uploading");
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (!state.canRead || checking) return;
    if (!manual && (document.hidden || !state.treeRev || busy())) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const headers = state.treeRev ? { "If-None-Match": `"${state.treeRev}"` } : {};
      const res = await fetch(API + "tree", { headers, credentials: "same-origin", cache: "no-store" });
      if (res.status === 304) { if (manual) toast("Already up to date"); return; }
      if (!res.ok) {
        if (manual) {
          const data = await res.json().catch(() => ({}));
          if (data.sign_in) sessionLost(); else toast(data.error || `Refresh failed (${res.status})`, true);
        }
        return;
      }
      const data = await res.json();
      if (data.rev && data.rev === state.treeRev) { if (manual) toast("Already up to date"); return; }
      const before = state.files.length;
      applyTree(data);
      const added = state.files.length - before;
      toast(added > 0 ? `${added} new file${added === 1 ? "" : "s"} — repository updated` : "Repository updated");
    } catch (e) {
      if (manual) toast(e.message || "Refresh failed", true);
    } finally {
      checking = false;
    }
  }

  // Tick often but only ask every POLL_MS, so a manual refresh or a
  // tab-return check pushes the next poll back instead of doubling up.
  setInterval(() => { if (Date.now() - lastCheck >= POLL_MS) checkForUpdates(); }, 5000);
  const checkSoon = () => { if (!document.hidden && Date.now() - lastCheck > 5000) checkForUpdates(); };
  document.addEventListener("visibilitychange", checkSoon);
  window.addEventListener("focus", checkSoon);

  $("refresh-btn").addEventListener("click", async () => {
    const btn = $("refresh-btn");
    if (btn.classList.contains("spinning")) return;
    btn.classList.add("spinning");
    try { await checkForUpdates({ manual: true }); }
    finally { setTimeout(() => btn.classList.remove("spinning"), 400); }
  });

  // ---------- Rendering ----------
  function currentEntries() {
    const q = state.search.trim().toLowerCase();
    const filtering = state.tagFilter.size > 0;
    let list;
    if (q) {
      list = [...state.dirs, ...state.files].filter(f =>
        f.path.toLowerCase().includes(q) ||
        (f.description || "").toLowerCase().includes(q) ||
        (f.tags || []).some(id => (tagById(id)?.name || "").toLowerCase().includes(q)));
    } else if (filtering) {
      // A tag filter searches the whole repository, like a query does.
      list = [...state.dirs, ...state.files];
    } else {
      list = [...state.dirs, ...state.files].filter(f => parentOf(f.path) === state.cwd);
    }
    if (filtering) list = list.filter(f => [...state.tagFilter].every(id => (f.tags || []).includes(id)));
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    const sizeOf = (f) => f.kind === "dir" ? folderStats(f.path).bytes : (f.size || 0);
    const firstTag = (f) => (f.tags || []).map(id => tagById(id)?.name || "").filter(Boolean).sort()[0] || "";
    const base = {
      name: byName,
      type: (a, b) => typeLabel(a).localeCompare(typeLabel(b)),
      tags: (a, b) => { const x = firstTag(a), y = firstTag(b); return x === y ? 0 : !x ? 1 : !y ? -1 : x.localeCompare(y); },
      size: (a, b) => sizeOf(a) - sizeOf(b),
      modified: (a, b) => (a.updated_at || "").localeCompare(b.updated_at || ""),
      by: (a, b) => (a.updated_by || "").localeCompare(b.updated_by || ""),
      version: (a, b) => (a.version_no || 0) - (b.version_no || 0),
    }[state.sort] || byName;
    const dir = state.sortDir === "desc" ? -1 : 1;
    // Ties fall back to name (always A→Z) so the order is stable and predictable.
    const cmp = (a, b) => (base(a, b) * dir) || byName(a, b);
    list.sort((a, b) => (a.kind === b.kind ? cmp(a, b) : a.kind === "dir" ? -1 : 1));
    return list;
  }

  // Recursive contents of a folder: files (documents) and direct/nested folders.
  function folderStats(dirPath) {
    const prefix = dirPath + "/";
    let files = 0, bytes = 0, dirs = 0;
    for (const f of state.files) if (f.path.startsWith(prefix)) { files++; bytes += f.size || 0; }
    for (const d of state.dirs) if (d.path.startsWith(prefix)) dirs++;
    return { files, bytes, dirs };
  }
  function folderSummary(dirPath) {
    const st = folderStats(dirPath);
    if (!st.files && !st.dirs) return "Empty folder";
    const parts = [];
    if (st.files) parts.push(`${st.files} document${st.files === 1 ? "" : "s"}`);
    if (st.dirs) parts.push(`${st.dirs} folder${st.dirs === 1 ? "" : "s"}`);
    return parts.join(" · ");
  }

  function render() {
    renderCrumbs();
    const listing = $("listing");
    const entries = currentEntries();
    listing.className = `listing ${state.view}${state.selected.size ? " selecting" : ""}`;
    const empty = $("empty");
    if (!entries.length) {
      listing.innerHTML = "";
      empty.hidden = false;
      empty.innerHTML = state.search
        ? `No files match <strong>${esc(state.search)}</strong>.`
        : state.canWrite
          ? `<strong>This folder is empty.</strong><br>Drag files or folders here, or use <strong>Upload</strong>.`
          : `<strong>This folder is empty.</strong>`;
    } else {
      empty.hidden = true;
      const searching = !!state.search.trim();
      const rows = entries.map(f => {
        const sel = state.selected.has(f.path);
        const thumb = f.kind === "file" && (f.mime || "").startsWith("image/")
          ? `<div class="thumb"><img src="${esc(fileUrl(f.path))}" alt="" loading="lazy"></div>`
          : `<div class="thumb${f.kind === "dir" ? " dir" : isLink(f) ? " link" : ""}">${iconFor(f)}</div>`;
        const wide = searching || state.tagFilter.size > 0;
        const label = wide ? f.path : displayName(f);
        const chips = renderChips(f.tags, "mini");
        return `<div class="item${sel ? " selected" : ""}" data-path="${esc(f.path)}" data-kind="${f.kind}" tabindex="0" role="button" draggable="${state.canWrite ? "true" : "false"}">
          <div class="check" data-check>${sel ? "✓" : ""}</div>
          ${thumb}
          <div class="info"><div class="name" title="${esc(f.description ? `${f.path}\n${f.description}` : f.path)}">${esc(label)}</div>
          <div class="sub">${f.kind === "dir" ? esc(folderSummary(f.path)) : `${fmtBytes(f.size)} · ${timeAgo(f.updated_at)}`}</div>
          ${f.description ? `<div class="desc">${esc(f.description)}</div>` : ""}
          ${chips ? `<div class="tags">${chips}</div>` : ""}</div>
          <div class="col col-type" title="${esc(f.kind === "dir" ? "Folder" : f.mime || typeLabel(f))}">${esc(typeLabel(f))}</div>
          <div class="col col-tags">${chips}</div>
          <div class="col col-size" title="${f.kind === "dir" ? esc(folderSummary(f.path)) : ""}">${f.kind === "dir" ? (() => { const st = folderStats(f.path); return st.files ? `${st.files} doc${st.files === 1 ? "" : "s"}` : "empty"; })() : fmtBytes(f.size)}</div>
          <div class="col col-mod" title="${esc(fmtDate(f.updated_at))}">${esc(fmtDate(f.updated_at))}</div>
          <div class="col col-by">${esc(f.updated_by || "")}</div>
          <div class="col col-v">${f.kind === "file" && f.version_no > 1 ? `<span class="vbadge">v${f.version_no}</span>` : ""}</div>
        </div>`;
      });
      const hcell = (key, label, cls = "") => {
        const on = state.sort === key;
        const arrow = on ? `<span class="sort-arrow" aria-hidden="true">${state.sortDir === "desc" ? "▼" : "▲"}</span>` : "";
        return `<button type="button" class="hcell${cls ? " " + cls : ""}${on ? " sorted" : ""}" data-sort="${key}" aria-sort="${on ? (state.sortDir === "desc" ? "descending" : "ascending") : "none"}" title="Sort by ${label.replace(/\.$/, "")}">${label}${arrow}</button>`;
      };
      const head = state.view === "list"
        ? `<div class="head"><div></div><div></div><div class="hname">${hcell("name", "Name")}<span class="col-resize" data-resize title="Drag to resize · double-click to fit the longest name"></span></div>${hcell("type", "Type", "col-type")}${hcell("tags", "Tags", "col-tags")}${hcell("size", "Size", "col-size")}${hcell("modified", "Modified", "col-mod")}${hcell("by", "By", "col-by")}${hcell("version", "Ver.", "col-v")}</div>`
        : "";
      listing.innerHTML = head + rows.join("");
      applyNameWidth();
      // Fill in link cards (image + site) once their JSON arrives.
      for (const f of entries.filter(isLink)) {
        loadLink(f).then(link => {
          if (!link) return;
          const item = listing.querySelector(`.item[data-path="${CSS.escape(f.path)}"]`);
          if (!item) return;
          const thumb = item.querySelector(".thumb");
          if (link.image && thumb) thumb.innerHTML = `<img class="og" src="${esc(link.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
          const sub = item.querySelector(".sub");
          if (sub) sub.textContent = link.site_name || new URL(link.url).hostname.replace(/^www\./, "");
          const nameEl = item.querySelector(".name");
          if (nameEl && !state.search.trim()) nameEl.textContent = link.title;
          item.title = link.url;
        });
      }
    }
    renderSelbar();
    renderTagbar();
    document.querySelectorAll(".seg [data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === state.view));
    $("sort").value = state.sort;
    const dirBtn = $("sort-dir");
    if (dirBtn) {
      dirBtn.textContent = state.sortDir === "desc" ? "↓" : "↑";
      dirBtn.title = state.sortDir === "desc" ? "Descending — click for ascending" : "Ascending — click for descending";
      dirBtn.setAttribute("aria-label", dirBtn.title);
    }
  }

  // ---------- Tags ----------
  function tagById(id) { return state.tags.find(t => t.id === id) || null; }
  function chipStyle(tag) { return tag.color ? ` style="--chip:${esc(tag.color)}"` : ""; }
  function renderChips(ids, extra = "") {
    return (ids || []).map(tagById).filter(Boolean)
      .map(t => `<span class="chip ${extra}"${chipStyle(t)} title="${esc(t.description || t.name)}">${esc(t.name)}</span>`).join("");
  }

  // Filter bar above the listing: one chip per tag with its item count;
  // active chips narrow the listing (all selected tags must match).
  function renderTagbar() {
    const bar = $("tagbar");
    const show = state.canRead && !state.trashMode && (state.tags.length > 0 || state.canWrite);
    bar.hidden = !show;
    if (!show) return;
    $("tagbar-chips").innerHTML = state.tags.length
      ? state.tags.map(t => `<button type="button" class="chip${state.tagFilter.has(t.id) ? " active" : ""}"${chipStyle(t)} data-tag="${t.id}" title="${esc(t.description || `Filter by ${t.name}`)}">${esc(t.name)}<span class="count">${t.item_count}</span></button>`).join("")
        + (state.tagFilter.size ? `<button type="button" class="btn btn-sm btn-ghost" data-clear-tags>Clear filter</button>` : "")
      : `<span class="muted" style="font-size:.8rem">No tags yet.</span>`;
  }
  $("tagbar-chips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tag]");
    if (chip) {
      const id = Number(chip.dataset.tag);
      if (state.tagFilter.has(id)) state.tagFilter.delete(id); else state.tagFilter.add(id);
      state.selected.clear();
      render();
      return;
    }
    if (e.target.closest("[data-clear-tags]")) { state.tagFilter.clear(); state.selected.clear(); render(); }
  });
  $("manage-tags-btn").addEventListener("click", () => openTagManager());

  // Apply/remove tags on one or more items. Checkboxes start in the state the
  // items share; an item-set with mixed membership shows indeterminate and is
  // left alone unless the user clicks it.
  async function openTagDialog(paths) {
    const items = paths.map(entryAt).filter(Boolean);
    if (!items.length) return;
    const modal = $("tag-modal");
    const picker = $("tag-picker");
    const errEl = $("tag-error");
    errEl.textContent = "";
    $("tag-title").textContent = items.length === 1 ? `Tags for "${displayName(items[0])}"` : `Tags for ${items.length} items`;
    $("tag-text").textContent = items.length === 1 ? "" : "Checked tags are added to every selected item; unchecked ones are removed.";
    const initial = new Map(); // id -> "all" | "some" | "none"
    const paint = () => {
      if (!state.tags.length) { picker.innerHTML = `<div class="empty-note">This repository has no tags yet. Add one below.</div>`; return; }
      picker.innerHTML = state.tags.map(t => {
        const n = items.filter(i => (i.tags || []).includes(t.id)).length;
        const st = n === items.length ? "all" : n ? "some" : "none";
        if (!initial.has(t.id)) initial.set(t.id, st);
        return `<label><input type="checkbox" data-tag="${t.id}"${st === "all" ? " checked" : ""}${st === "some" ? ' data-mixed="1"' : ""}><span class="chip"${chipStyle(t)}>${esc(t.name)}</span>${t.description ? `<span class="tdesc">${esc(t.description)}</span>` : ""}</label>`;
      }).join("");
      picker.querySelectorAll("[data-mixed]").forEach(cb => { cb.indeterminate = true; });
    };
    paint();
    $("tag-new-name").value = "";
    modal.hidden = false;
    $("tag-new-name").focus();
    return new Promise((resolve) => {
      const form = $("tag-form");
      const addBtn = $("tag-new-add");
      const onAdd = async () => {
        const name = $("tag-new-name").value.trim();
        if (!name) return;
        addBtn.disabled = true;
        try {
          const { tag } = await api("tags/create", { method: "POST", body: JSON.stringify({ name, color: pickColor(state.tags.length) }) });
          state.tags.push(tag);
          initial.set(tag.id, "none");
          paint();
          picker.querySelector(`[data-tag="${tag.id}"]`).checked = true;
          $("tag-new-name").value = "";
        } catch (e) { errEl.textContent = e.message; }
        finally { addBtn.disabled = false; }
      };
      const onNewKey = (e) => { if (e.key === "Enter") { e.preventDefault(); onAdd(); } };
      const onSubmit = async (e) => {
        e.preventDefault();
        const add = [], remove = [];
        picker.querySelectorAll("input[data-tag]").forEach(cb => {
          const id = Number(cb.dataset.tag);
          if (cb.indeterminate) return;
          if (cb.checked && initial.get(id) !== "all") add.push(id);
          if (!cb.checked && initial.get(id) !== "none") remove.push(id);
        });
        if (!add.length && !remove.length) { cleanup(); resolve(false); return; }
        try {
          await api("tag", { method: "POST", body: JSON.stringify({ paths: items.map(i => i.path), add, remove }) });
          cleanup(); resolve(true);
          await loadTree();
        } catch (err) { errEl.textContent = err.message; }
      };
      const onClose = () => { cleanup(); resolve(false); };
      const cleanup = () => {
        form.removeEventListener("submit", onSubmit); addBtn.removeEventListener("click", onAdd);
        $("tag-new-name").removeEventListener("keydown", onNewKey);
        modal.querySelectorAll("[data-close]").forEach(b => b.removeEventListener("click", onClose));
        modal.hidden = true;
      };
      form.addEventListener("submit", onSubmit);
      addBtn.addEventListener("click", onAdd);
      $("tag-new-name").addEventListener("keydown", onNewKey);
      modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", onClose));
    });
  }

  const TAG_PALETTE = ["#2f6fed", "#17a36a", "#d98a0b", "#d93a3a", "#8b5cf6", "#0ea5e9", "#db2777", "#65a30d", "#f97316", "#64748b"];
  function pickColor(n) { return TAG_PALETTE[n % TAG_PALETTE.length]; }

  // Library editor: rename, recolour, describe, or delete tags. Edits save on
  // blur/change; deleting removes the tag from every item.
  async function openTagManager() {
    const modal = $("tagmgr-modal");
    const list = $("tagmgr-list");
    const errEl = $("tagmgr-error");
    errEl.textContent = "";
    $("tagmgr-color").value = pickColor(state.tags.length);
    $("tagmgr-name").value = ""; $("tagmgr-desc").value = "";
    const paint = () => {
      if (!state.tags.length) { list.innerHTML = `<div class="tagmgr-empty">No tags yet. Add the first one above.</div>`; return; }
      list.innerHTML = state.tags.map(t => `
        <div class="tagmgr-row" data-id="${t.id}">
          <input type="color" data-f="color" value="${esc(t.color || "#9aa1ad")}" title="Colour">
          <input type="text" data-f="name" value="${esc(t.name)}" maxlength="40" aria-label="Tag name">
          <input type="text" data-f="description" value="${esc(t.description || "")}" maxlength="200" placeholder="Description" aria-label="Description">
          <span class="count">${t.item_count} item${t.item_count === 1 ? "" : "s"}</span>
          <button type="button" class="btn btn-sm btn-ghost" data-del title="Delete tag">✕</button>
        </div>`).join("");
      list.querySelectorAll("[data-f]").forEach(input => {
        const save = async () => {
          const row = input.closest(".tagmgr-row");
          const id = Number(row.dataset.id);
          const tag = tagById(id);
          if (!tag) return;
          const field = input.dataset.f;
          const value = input.value.trim();
          if ((tag[field] || "") === value) return;
          try {
            const { tag: updated } = await api("tags/update", { method: "POST", body: JSON.stringify({ id, [field]: value || null }) });
            Object.assign(tag, updated);
            errEl.textContent = "";
            render();
          } catch (e) { errEl.textContent = e.message; input.value = tag[field] || (field === "color" ? "#9aa1ad" : ""); }
        };
        input.addEventListener("change", save);
        if (input.type === "text") input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
      });
      list.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
        const id = Number(b.closest(".tagmgr-row").dataset.id);
        const tag = tagById(id);
        if (!tag) return;
        const ok = await confirmDialog({ title: `Delete tag "${tag.name}"?`, text: tag.item_count ? `It will be removed from ${tag.item_count} item${tag.item_count === 1 ? "" : "s"}.` : "It isn't applied to anything.", ok: "Delete tag" });
        if (!ok) return;
        modal.hidden = false; // confirmDialog hides every modal; keep the manager open
        try {
          await api("tags/delete", { method: "POST", body: JSON.stringify({ id }) });
          await loadTree();
          paint();
        } catch (e) { errEl.textContent = e.message; }
      }));
    };
    paint();
    modal.hidden = false;
    $("tagmgr-name").focus();
    const form = $("tagmgr-form");
    const onSubmit = async (e) => {
      e.preventDefault();
      try {
        await api("tags/create", { method: "POST", body: JSON.stringify({ name: $("tagmgr-name").value, description: $("tagmgr-desc").value || null, color: $("tagmgr-color").value }) });
        $("tagmgr-name").value = ""; $("tagmgr-desc").value = "";
        errEl.textContent = "";
        await loadTree();
        $("tagmgr-color").value = pickColor(state.tags.length);
        paint();
      } catch (err) { errEl.textContent = err.message; }
    };
    const onClose = () => { form.removeEventListener("submit", onSubmit); modal.querySelectorAll("[data-close]").forEach(b => b.removeEventListener("click", onClose)); modal.hidden = true; };
    form.addEventListener("submit", onSubmit);
    modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", onClose));
  }

  // ---------- Descriptions ----------
  async function openDescriptionDialog(path) {
    const f = entryAt(path);
    if (!f) return;
    const modal = $("desc-modal");
    const input = $("desc-input");
    const errEl = $("desc-error");
    $("desc-title").textContent = f.description ? "Edit description" : "Add a description";
    $("desc-text").textContent = f.kind === "dir" ? `Folder: ${f.path}` : displayName(f);
    input.value = f.description || "";
    errEl.textContent = "";
    modal.hidden = false;
    input.focus();
    return new Promise((resolve) => {
      const form = $("desc-form");
      const onSubmit = async (e) => {
        e.preventDefault();
        try {
          await api("describe", { method: "POST", body: JSON.stringify({ path, description: input.value }) });
          cleanup(); resolve(true);
          await loadTree();
        } catch (err) { errEl.textContent = err.message; }
      };
      const onClose = () => { cleanup(); resolve(false); };
      const cleanup = () => { form.removeEventListener("submit", onSubmit); modal.querySelectorAll("[data-close]").forEach(b => b.removeEventListener("click", onClose)); modal.hidden = true; };
      form.addEventListener("submit", onSubmit);
      modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", onClose));
    });
  }

  function renderCrumbs() {
    const el = $("crumbs");
    const parts = state.cwd ? state.cwd.split("/") : [];
    let html = `<a href="?path=" data-path="" class="${parts.length ? "" : "current"}">${esc(state.info.name)}</a>`;
    let acc = "";
    parts.forEach((p, idx) => {
      acc = acc ? `${acc}/${p}` : p;
      const last = idx === parts.length - 1;
      html += `<span class="sep">›</span>` + (last
        ? `<span class="current">${esc(p)}</span>`
        : `<a href="?path=${encodeURIComponent(acc)}" data-path="${esc(acc)}">${esc(p)}</a>`);
    });
    if (state.search.trim()) html += `<span class="sep">›</span><span class="muted">search results</span>`;
    el.innerHTML = html;
  }

  function renderSelbar() {
    const bar = $("selbar");
    const n = state.selected.size;
    bar.hidden = n === 0;
    if (!n) return;
    $("sel-count").textContent = `${n} selected`;
    $("sel-rename").hidden = !state.canWrite || n !== 1;
    $("sel-tag").hidden = !state.canWrite;
    $("sel-describe").hidden = !state.canWrite || n !== 1;
    $("sel-share").hidden = !state.canWrite || n !== 1;
    $("sel-move").hidden = !state.canWrite;
    $("sel-copy").hidden = !state.canWrite;
    $("sel-delete").hidden = !state.canWrite;
  }

  // ---------- Navigation ----------
  function navigate(dir, { push = true } = {}) {
    state.cwd = dir;
    state.search = "";
    state.tagFilter.clear();
    $("search").value = "";
    state.selected.clear();
    if (push) history.pushState({ path: dir }, "", dir ? `?path=${encodeURIComponent(dir)}` : location.pathname);
    render();
  }

  function readUrlState() {
    const params = new URLSearchParams(location.search);
    const file = params.get("file");
    if (file) {
      state.cwd = parentOf(file);
      return { file };
    }
    state.cwd = (params.get("path") || "").replace(/^\/+|\/+$/g, "");
    return {};
  }

  // ---------- Selection & interaction ----------
  function entryAt(path) {
    return state.files.find(f => f.path === path) || state.dirs.find(d => d.path === path) || null;
  }

  function toggleSelect(path, on) {
    if (on === undefined) on = !state.selected.has(path);
    if (on) state.selected.add(path); else state.selected.delete(path);
    render();
  }

  $("listing").addEventListener("click", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    const path = item.dataset.path;
    if (e.target.closest("[data-check]") || e.metaKey || e.ctrlKey) { toggleSelect(path); return; }
    if (e.shiftKey && state.selected.size) {
      const entries = currentEntries().map(f => f.path);
      const anchor = [...state.selected].pop();
      const a = entries.indexOf(anchor), b = entries.indexOf(path);
      if (a !== -1 && b !== -1) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) state.selected.add(entries[i]);
        render();
        return;
      }
    }
    if (item.dataset.kind === "dir") { navigate(path); return; }
    showPreview(path);
  });
  $("listing").addEventListener("dblclick", (e) => {
    const item = e.target.closest(".item");
    if (!item || item.dataset.kind !== "file") return;
    const f = entryAt(item.dataset.path);
    if (f && isLink(f)) { loadLink(f).then(l => { if (l) window.open(l.url, "_blank", "noopener,noreferrer"); }); return; }
    if (f && state.canWrite && isTextFile(f)) openEditor(f);
    else if (f) window.open(fileUrl(f.path, { dl: previewKind(f.mime) === "none" }), "_blank", "noopener");
  });
  $("listing").addEventListener("keydown", (e) => {
    const item = e.target.closest(".item");
    if (!item) return;
    if (e.key === "Enter") { e.preventDefault(); item.click(); }
    if (e.key === " ") { e.preventDefault(); toggleSelect(item.dataset.path); }
  });

  $("crumbs").addEventListener("click", (e) => {
    const a = e.target.closest("a[data-path]");
    if (!a) return;
    e.preventDefault();
    navigate(a.dataset.path);
  });
  window.addEventListener("popstate", () => { readUrlState(); state.selected.clear(); render(); });

  $("search").addEventListener("input", (e) => { state.search = e.target.value; state.selected.clear(); render(); });
  // Text-like columns start A→Z; numbers and dates start biggest/newest first.
  function defaultSortDir(key) { return ["size", "modified", "version"].includes(key) ? "desc" : "asc"; }
  function setSort(key, dir) {
    state.sort = key;
    state.sortDir = dir || defaultSortDir(key);
    localStorage.setItem("repo.sort", state.sort);
    localStorage.setItem("repo.sortDir", state.sortDir);
    render();
  }
  $("sort").addEventListener("change", (e) => setSort(e.target.value));
  $("sort-dir").addEventListener("click", () => setSort(state.sort, state.sortDir === "desc" ? "asc" : "desc"));
  // Header cells: click sorts by that column; clicking it again flips direction.
  $("listing").addEventListener("click", (e) => {
    const h = e.target.closest(".head [data-sort]");
    if (!h) return;
    const key = h.dataset.sort;
    setSort(key, state.sort === key ? (state.sortDir === "desc" ? "asc" : "desc") : undefined);
  });

  // ---------- Resizable Name column (list view) ----------
  // A width of 0 means "share the space" (the default). A set width is fixed
  // in px; the row grows past the container and the list scrolls sideways.
  function applyNameWidth() {
    const listing = $("listing");
    const on = state.view === "list" && state.nameWidth > 0;
    listing.classList.toggle("named", on);
    if (on) listing.style.setProperty("--name-w", `${state.nameWidth}px`);
    else listing.style.removeProperty("--name-w");
  }
  function saveNameWidth(w) {
    state.nameWidth = w;
    if (w) localStorage.setItem("repo.nameWidth", String(w)); else localStorage.removeItem("repo.nameWidth");
    applyNameWidth();
  }
  $("listing").addEventListener("pointerdown", (e) => {
    const grip = e.target.closest("[data-resize]");
    if (!grip) return;
    e.preventDefault();
    const cell = grip.closest(".hname");
    const startX = e.clientX, startW = cell.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add("col-resizing");
    const move = (ev) => {
      state.nameWidth = Math.round(Math.min(1200, Math.max(120, startW + ev.clientX - startX)));
      applyNameWidth();
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      document.body.classList.remove("col-resizing");
      saveNameWidth(state.nameWidth);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  });
  // Double-click the divider: fit the longest name; again: back to shared width.
  $("listing").addEventListener("dblclick", (e) => {
    if (!e.target.closest("[data-resize]")) return;
    const names = [...$("listing").querySelectorAll(".item .name")];
    if (!names.length) return;
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
    names[0].appendChild(probe);
    let widest = 0;
    for (const n of names) { probe.textContent = n.textContent; widest = Math.max(widest, probe.getBoundingClientRect().width); }
    probe.remove();
    const fit = Math.round(Math.min(1200, Math.max(120, widest + 16)));
    saveNameWidth(state.nameWidth === fit ? 0 : fit);
  });
  document.querySelectorAll(".seg [data-view]").forEach(b => b.addEventListener("click", () => {
    state.view = b.dataset.view; localStorage.setItem("repo.view", state.view); render();
  }));

  $("sel-clear").addEventListener("click", () => { state.selected.clear(); render(); });
  $("sel-download").addEventListener("click", () => downloadPaths([...state.selected]));
  $("sel-delete").addEventListener("click", () => confirmDelete([...state.selected]));
  $("sel-rename").addEventListener("click", () => { const p = [...state.selected][0]; if (p) promptRename(p); });
  $("sel-share").addEventListener("click", () => { const p = [...state.selected][0]; if (p) openShareDialog(p); });
  $("sel-tag").addEventListener("click", () => openTagDialog([...state.selected]));
  $("sel-describe").addEventListener("click", () => { const p = [...state.selected][0]; if (p) openDescriptionDialog(p); });
  $("sel-move").addEventListener("click", () => moveOrCopyDialog([...state.selected], "move"));
  $("sel-copy").addEventListener("click", () => moveOrCopyDialog([...state.selected], "copy"));

  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select")) return;
    if (document.querySelector(".modal:not([hidden])")) { if (e.key === "Escape" && $("pwchange-modal").hidden) closeModals(); return; }
    if (e.key === "Escape") { if (state.selected.size) { state.selected.clear(); render(); } else closePreview(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && state.canRead && !state.trashMode) {
      e.preventDefault();
      currentEntries().forEach(f => state.selected.add(f.path));
      render();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && state.selected.size && state.canWrite) { e.preventDefault(); confirmDelete([...state.selected]); }
  });

  // ---------- Download / package ----------
  async function downloadPaths(paths) {
    if (!paths.length) return;
    const single = paths.length === 1 ? entryAt(paths[0]) : null;
    if (single && single.kind === "file") {
      triggerDownload(fileUrl(single.path, { dl: true }));
      return;
    }
    toast("Packaging…");
    try {
      const headers = { "Content-Type": "application/json" };
      if (state.csrf) headers["X-CSRF-Token"] = state.csrf;
      const name = paths.length === 1 ? baseName(paths[0]) : `${state.info.slug}-files`;
      const res = await fetch(`${API}zip`, { method: "POST", headers, body: JSON.stringify({ paths, name }), credentials: "same-origin" });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `Packaging failed (${res.status})`); }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const m = /filename\*=UTF-8''([^;]+)/.exec(cd) || /filename="([^"]+)"/.exec(cd);
      const filename = m ? decodeURIComponent(m[1]) : "download.zip";
      const url = URL.createObjectURL(blob);
      triggerDownload(url, filename);
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) { toast(e.message, true); }
  }
  function triggerDownload(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    if (filename) a.download = filename;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ---------- Preview ----------
  let previewVersionsToken = 0;
  async function showPreview(path, { keep = false } = {}) {
    const f = entryAt(path);
    if (!f || f.kind !== "file") return;
    state.previewPath = path;
    if (!keep) history.replaceState(null, "", `?file=${encodeURIComponent(path)}`);
    const pane = $("preview");
    pane.hidden = false;
    $("preview-title").textContent = displayName(f);
    const body = $("preview-body");
    const kind = previewKind(f.mime);
    const url = fileUrl(path) + `&_v=${f.version_no}`;
    if (kind === "image") body.innerHTML = `<img src="${esc(url)}" alt="${esc(f.name)}">`;
    else if (kind === "video") body.innerHTML = `<video controls preload="metadata" src="${esc(url)}"></video>`;
    else if (kind === "audio") body.innerHTML = `<audio controls preload="metadata" src="${esc(url)}"></audio>`;
    else if (kind === "pdf") body.innerHTML = `<iframe src="${esc(url)}" title="${esc(f.name)}"></iframe>`;
    // HTML renders in a fully sandboxed frame (no scripts, opaque origin); the
    // raw route serves it under a sandbox CSP as well, so it's inert twice over.
    else if (kind === "html") body.innerHTML = `<iframe sandbox="" referrerpolicy="no-referrer" src="${esc(url)}" title="${esc(f.name)}"></iframe>`;
    else if (kind === "link") {
      body.innerHTML = `<div class="linkbox muted">Loading…</div>`;
      loadLink(f).then(link => {
        if (state.previewPath !== path) return;
        if (!link) { body.innerHTML = `<div class="none">This link file couldn't be read.</div>`; return; }
        $("preview-title").textContent = link.title;
        body.innerHTML = `<div class="linkbox">
          ${link.image ? `<img src="${esc(link.image)}" alt="" referrerpolicy="no-referrer">` : ""}
          <div class="lt">${esc(link.title)}</div>
          ${link.description ? `<div class="ld">${esc(link.description)}</div>` : ""}
          <div class="lu"><a href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.url)}</a></div>
        </div>`;
      });
    }
    else if (kind === "text" || kind === "markdown") {
      body.innerHTML = `<pre class="muted">Loading…</pre>`;
      if (f.size > 2 * 1024 * 1024) body.innerHTML = `<div class="none"><div class="big">${iconFor(f)}</div>Too large to preview here.</div>`;
      else fetch(url, { credentials: "same-origin" }).then(r => r.text()).then(t => {
        if (state.previewPath !== path) return;
        body.innerHTML = kind === "markdown" ? `<div class="md-preview">${renderMarkdown(t)}</div>` : `<pre></pre>`;
        if (kind !== "markdown") body.querySelector("pre").textContent = t;
      }).catch(() => { body.innerHTML = `<div class="none">Couldn't load the file.</div>`; });
    } else body.innerHTML = `<div class="none"><div class="big">${iconFor(f)}</div>No preview for this file type.</div>`;

    const descEl = $("preview-desc");
    descEl.innerHTML = f.description
      ? `${esc(f.description)}${state.canWrite ? ` <button type="button" class="btn btn-sm btn-ghost edit-desc" data-act="describe">Edit</button>` : ""}`
      : state.canWrite ? `<span class="muted">No description.</span> <button type="button" class="btn btn-sm btn-ghost edit-desc" data-act="describe">Add one</button>` : "";
    descEl.hidden = !descEl.innerHTML;
    descEl.querySelector('[data-act="describe"]')?.addEventListener("click", () => openDescriptionDialog(path));
    const tagsEl = $("preview-tags");
    const chips = renderChips(f.tags);
    tagsEl.innerHTML = chips + (state.canWrite ? `<button type="button" class="btn btn-sm btn-ghost" data-act="tags">${chips ? "Edit tags" : "Add tags"}</button>` : "");
    tagsEl.hidden = !tagsEl.innerHTML;
    tagsEl.querySelector('[data-act="tags"]')?.addEventListener("click", () => openTagDialog([path]));

    $("preview-meta").innerHTML = `
      <dt>Path</dt><dd class="mono">${esc(f.path)}</dd>
      <dt>Size</dt><dd>${fmtBytes(f.size)}</dd>
      <dt>Type</dt><dd>${esc(f.mime || "unknown")}</dd>
      <dt>Modified</dt><dd>${esc(fmtDate(f.updated_at))}${f.updated_by ? ` by ${esc(f.updated_by)}` : ""}</dd>
      <dt>Created</dt><dd>${esc(fmtDate(f.created_at))}${f.created_by ? ` by ${esc(f.created_by)}` : ""}</dd>
      <dt>Version</dt><dd>${f.version_no}</dd>`;
    const acts = $("preview-actions");
    acts.innerHTML = `
      ${kind === "link" ? `<button type="button" class="btn btn-sm btn-primary" data-act="open-link">Open link ↗</button>` : `<a class="btn btn-sm" href="${esc(fileUrl(path, { dl: true }))}">Download</a>`}
      ${kind !== "none" && kind !== "link" ? `<a class="btn btn-sm" href="${esc(fileUrl(path))}" target="_blank" rel="noopener">Open</a>` : ""}
      ${kind === "link" && state.canWrite ? `<button type="button" class="btn btn-sm" data-act="edit-link">Edit link</button>` : ""}
      <button type="button" class="btn btn-sm" data-act="copy">Copy link</button>
      ${state.canWrite && isTextFile(f) ? `<button type="button" class="btn btn-sm btn-primary" data-act="edit">Edit</button>` : ""}
      ${state.canWrite ? `<button type="button" class="btn btn-sm" data-act="share">Share…</button><button type="button" class="btn btn-sm" data-act="rename">Rename</button><button type="button" class="btn btn-sm" data-act="move">Move to…</button><button type="button" class="btn btn-sm" data-act="copy">Copy to…</button><button type="button" class="btn btn-sm btn-danger" data-act="delete">Delete</button>` : ""}`;
    acts.querySelector('[data-act="copy"]').addEventListener("click", () => {
      const link = new URL(`?file=${encodeURIComponent(path)}`, document.baseURI).href;
      navigator.clipboard?.writeText(link).then(() => toast("Link copied")).catch(() => toast(link));
    });
    acts.querySelector('[data-act="edit"]')?.addEventListener("click", () => openEditor(f));
    acts.querySelector('[data-act="open-link"]')?.addEventListener("click", async () => { const l = await loadLink(f); if (l) window.open(l.url, "_blank", "noopener,noreferrer"); });
    acts.querySelector('[data-act="edit-link"]')?.addEventListener("click", async () => { const l = await loadLink(f); if (l) openLinkDialog({ path: f.path, link: l }); });
    acts.querySelector('[data-act="rename"]')?.addEventListener("click", () => promptRename(path));
    acts.querySelector('[data-act="share"]')?.addEventListener("click", () => openShareDialog(path));
    acts.querySelector('[data-act="move"]')?.addEventListener("click", () => moveOrCopyDialog([path], "move"));
    acts.querySelector('[data-act="copy"]')?.addEventListener("click", () => moveOrCopyDialog([path], "copy"));
    acts.querySelector('[data-act="delete"]')?.addEventListener("click", () => confirmDelete([path]));

    const vEl = $("preview-versions");
    const token = ++previewVersionsToken;
    vEl.innerHTML = "";
    try {
      const { versions } = await api(`versions?path=${encodeURIComponent(path)}`);
      if (token !== previewVersionsToken) return;
      if (versions.length <= 1 && !state.canWrite) return;
      vEl.innerHTML = `<h4>Versions (${versions.length})</h4>` + versions.map(v => `
        <div class="version${v.current ? " current" : ""}" data-v="${v.version_no}">
          <div><div class="v">v${v.version_no}<small>${fmtBytes(v.size)} · ${esc(timeAgo(v.created_at))}${v.created_by ? ` · ${esc(v.created_by)}` : ""}</small></div>
          ${v.note ? `<div class="note">${esc(v.note)}</div>` : ""}</div>
          <div class="acts">
            <a class="btn btn-sm btn-ghost" href="${esc(fileUrl(path, { v: v.version_no, dl: true }))}" title="Download this version">↓</a>
            ${state.canWrite && !v.current ? `<button type="button" class="btn btn-sm btn-ghost" data-restore="${v.version_no}" title="Make this the current version">Restore</button><button type="button" class="btn btn-sm btn-ghost" data-delv="${v.version_no}" title="Delete this version">✕</button>` : ""}
          </div>
        </div>`).join("");
      vEl.querySelectorAll("[data-restore]").forEach(b => b.addEventListener("click", async () => {
        try {
          await api("restore-version", { method: "POST", body: JSON.stringify({ path, version: Number(b.dataset.restore) }) });
          toast(`Restored version ${b.dataset.restore}`);
          await loadTree();
        } catch (e) { toast(e.message, true); }
      }));
      vEl.querySelectorAll("[data-delv]").forEach(b => b.addEventListener("click", async () => {
        try {
          await api("delete-version", { method: "POST", body: JSON.stringify({ path, version: Number(b.dataset.delv) }) });
          await loadTree();
        } catch (e) { toast(e.message, true); }
      }));
    } catch (e) { /* versions are optional in the pane */ }
  }
  function closePreview() {
    state.previewPath = null;
    $("preview").hidden = true;
    $("preview-body").innerHTML = "";
    if (new URLSearchParams(location.search).has("file")) {
      history.replaceState(null, "", state.cwd ? `?path=${encodeURIComponent(state.cwd)}` : location.pathname);
    }
  }
  $("preview-close").addEventListener("click", closePreview);

  // ---------- Modals ----------
  function closeModals() { document.querySelectorAll(".modal").forEach(m => { m.hidden = true; }); }
  document.querySelectorAll("[data-close]").forEach(el => el.addEventListener("click", closeModals));

  function promptDialog({ title, text, label = "Name", value = "", ok = "OK", validate }) {
    return new Promise((resolve) => {
      const modal = $("prompt-modal");
      $("prompt-title").textContent = title;
      $("prompt-text").textContent = text || "";
      $("prompt-label").textContent = label;
      $("prompt-ok").textContent = ok;
      const input = $("prompt-input");
      input.value = value;
      $("prompt-error").textContent = "";
      modal.hidden = false;
      setTimeout(() => { input.focus(); const dot = value.lastIndexOf("."); input.setSelectionRange(0, dot > 0 ? dot : value.length); }, 0);
      const form = $("prompt-form");
      const onSubmit = (e) => {
        e.preventDefault();
        const v = input.value.trim();
        const err = validate ? validate(v) : (v ? null : "Name is required");
        if (err) { $("prompt-error").textContent = err; return; }
        cleanup(); resolve(v);
      };
      const onClose = () => { cleanup(); resolve(null); };
      const cleanup = () => { form.removeEventListener("submit", onSubmit); modal.querySelectorAll("[data-close]").forEach(b => b.removeEventListener("click", onClose)); modal.hidden = true; };
      form.addEventListener("submit", onSubmit);
      modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", onClose));
    });
  }
  function confirmDialog({ title, text, ok = "Delete" }) {
    return new Promise((resolve) => {
      const modal = $("confirm-modal");
      $("confirm-title").textContent = title;
      $("confirm-text").textContent = text;
      const okBtn = $("confirm-ok");
      okBtn.textContent = ok;
      modal.hidden = false;
      const onOk = () => { cleanup(); resolve(true); };
      const onClose = () => { cleanup(); resolve(false); };
      const cleanup = () => { okBtn.removeEventListener("click", onOk); modal.querySelectorAll("[data-close]").forEach(b => b.removeEventListener("click", onClose)); modal.hidden = true; };
      okBtn.addEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", onClose));
      setTimeout(() => okBtn.focus(), 0);
    });
  }
  const nameCheck = (v) => {
    if (!v) return "Name is required";
    if (v.includes("/") || v.includes("\\")) return "Use Move to… to change folders";
    if (v === "." || v === "..") return "Invalid name";
    if (/[\x00-\x1f]/.test(v)) return "Name contains invalid characters";
    return null;
  };

  // ---------- Write actions ----------
  $("new-folder-btn").addEventListener("click", async () => {
    const name = await promptDialog({ title: "New folder", label: "Folder name", ok: "Create", validate: nameCheck });
    if (!name) return;
    try {
      await api("mkdir", { method: "POST", body: JSON.stringify({ path: joinPath(state.cwd, name) }) });
      await loadTree();
    } catch (e) { toast(e.message, true); }
  });

  $("new-text-btn").addEventListener("click", async () => {
    const name = await promptDialog({
      title: "New text file", text: "Markdown (.md) files get a live preview; .txt, .csv, .json and other text types open in the plain editor.",
      label: "File name", value: "untitled.md", ok: "Create",
      validate: (v) => nameCheck(v) || (/\.(md|markdown|txt|csv|tsv|json|yaml|yml|xml|log|toml|ini)$/i.test(v) ? null : "Use a text extension such as .md, .txt, .csv or .json"),
    });
    if (!name) return;
    const path = joinPath(state.cwd, name);
    if (entryAt(path)) { toast(`'${name}' already exists`, true); return; }
    openEditor({ path, name, mime: /\.(md|markdown)$/i.test(name) ? "text/markdown" : "text/plain", size: 0, version_no: 0 }, { create: true });
  });

  async function promptRename(path) {
    const f = entryAt(path);
    if (!f) return;
    const dir = parentOf(path);
    const oldName = baseName(path);
    const name = await promptDialog({
      title: f.kind === "dir" ? "Rename folder" : "Rename file",
      text: dir ? `In ${dir}. Use "Move to…" to put it in a different folder.` : `Use "Move to…" to put it in a different folder.`,
      label: "Name", value: oldName, ok: "Save",
      validate: (v) => nameCheck(v) || (v === oldName ? "Unchanged" : null),
    });
    if (!name) return;
    const to = joinPath(dir, name);
    if (entryAt(to)) { toast(`'${name}' already exists`, true); return; }
    try {
      const r = await api("rename", { method: "POST", body: JSON.stringify({ from: path, to }) });
      state.selected.clear();
      if (state.previewPath === path) state.previewPath = r.to;
      await loadTree();
      if (state.previewPath === r.to) showPreview(r.to);
    } catch (e) { toast(e.message, true); }
  }

  async function confirmDelete(paths) {
    if (!paths.length) return;
    const names = paths.map(p => baseName(p));
    const ok = await confirmDialog({
      title: paths.length === 1 ? `Delete "${names[0]}"?` : `Delete ${paths.length} items?`,
      text: `Deleted items go to the trash and can be restored for ${state.info.trash_ttl_days} days.`,
    });
    if (!ok) return;
    try {
      await api("delete", { method: "POST", body: JSON.stringify({ paths }) });
      state.selected.clear();
      if (paths.includes(state.previewPath)) closePreview();
      toast(`Moved ${paths.length === 1 ? `"${names[0]}"` : `${paths.length} items`} to the trash`);
      await loadTree();
    } catch (e) { toast(e.message, true); }
  }

  // ---------- Share links ----------
  // With a path: create links for that file/folder and list its links.
  // Without: list every link in the repository.
  let shareCtxPath = null;
  async function openShareDialog(path) {
    shareCtxPath = path || null;
    const f = path ? entryAt(path) : null;
    if (path && !f) return;
    $("share-title").textContent = path ? `Share ${f.kind === "dir" ? "folder" : "file"} "${f.name}"` : "Share links";
    $("share-text").textContent = path
      ? (f.kind === "dir"
        ? "Anyone with the link can browse and download everything in this folder until it expires, even if the repository is private. The link stops working if the folder is moved, renamed, or deleted."
        : "Anyone with the link can view or download this file until it expires, even if the repository is private. The link always serves the current version and stops working if the file is moved, renamed, or deleted.")
      : "Every link created for this repository. Revoke any you no longer need.";
    $("share-form").hidden = !path;
    $("share-result").hidden = true;
    $("share-url").value = "";
    $("share-error").textContent = "";
    $("share-label").value = "";
    $("share-modal").hidden = false;
    await loadShareList();
  }
  async function loadShareList() {
    const list = $("share-list");
    list.innerHTML = '<div class="share-item muted">Loading…</div>';
    try {
      const { shares } = await api(`shares${shareCtxPath ? `?path=${encodeURIComponent(shareCtxPath)}` : ""}`);
      $("share-list-title").textContent = shareCtxPath ? `Links for this ${entryAt(shareCtxPath)?.kind === "dir" ? "folder" : "file"}` : "All links";
      if (!shares.length) { list.innerHTML = '<div class="share-item muted">No links yet.</div>'; return; }
      list.innerHTML = shares.map(sh => {
        const status = sh.revoked_at ? "revoked" : sh.expired ? "expired" : sh.expires_at ? `expires ${fmtDate(sh.expires_at)}` : "never expires";
        return `<div class="share-item${sh.active ? "" : " dead"}" data-id="${sh.id}">
          <span>${sh.kind === "dir" ? "📁" : "📄"}</span>
          <span class="p" title="${esc(sh.path)}">${esc(shareCtxPath ? (sh.label || "(no label)") : sh.path)}<small>${esc(shareCtxPath ? "" : (sh.label ? sh.label + " · " : ""))}created ${esc(timeAgo(sh.created_at))}${sh.created_by ? ` by ${esc(sh.created_by)}` : ""} · used ${sh.uses}×</small></span>
          <span class="st">${esc(status)}</span>
          ${sh.active ? `<button type="button" class="btn btn-sm btn-danger" data-revoke="${sh.id}">Revoke</button>` : ""}
        </div>`;
      }).join("");
      list.querySelectorAll("[data-revoke]").forEach(b => b.addEventListener("click", async () => {
        try { await api("share/revoke", { method: "POST", body: JSON.stringify({ id: Number(b.dataset.revoke) }) }); toast("Link revoked"); await loadShareList(); }
        catch (e) { $("share-error").textContent = e.message; }
      }));
    } catch (e) { list.innerHTML = `<div class="share-item">${esc(e.message)}</div>`; }
  }
  $("share-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!shareCtxPath) return;
    const btn = $("share-create");
    btn.disabled = true;
    $("share-error").textContent = "";
    try {
      const hours = $("share-expiry").value;
      const r = await api("share", { method: "POST", body: JSON.stringify({ path: shareCtxPath, expires_in_hours: hours ? Number(hours) : null, label: $("share-label").value }) });
      const full = new URL(r.url, location.href).href;
      $("share-url").value = full;
      $("share-result").hidden = false;
      $("share-url").focus(); $("share-url").select();
      navigator.clipboard?.writeText(full).then(() => toast("Link created and copied")).catch(() => toast("Link created"));
      await loadShareList();
    } catch (err) { $("share-error").textContent = err.message; }
    finally { btn.disabled = false; }
  });
  $("share-copy").addEventListener("click", () => {
    const v = $("share-url").value;
    if (!v) return;
    navigator.clipboard?.writeText(v).then(() => toast("Link copied")).catch(() => { $("share-url").select(); });
  });
  $("shares-btn").addEventListener("click", () => openShareDialog(null));

  // ---------- Move / copy to a chosen folder ----------
  function pickFolder({ title, text, ok, disabled = new Set(), initial = state.cwd }) {
    return new Promise((resolve) => {
      const modal = $("folder-modal");
      $("folder-title").textContent = title;
      $("folder-text").textContent = text || "";
      $("folder-ok").textContent = ok;
      $("folder-error").textContent = "";
      const tree = $("folder-tree");
      let chosen = initial;
      const dirs = [...state.dirs].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));
      const rows = [{ path: "", depth: 0, name: state.info.name }].concat(dirs.map(d => ({ path: d.path, depth: d.path.split("/").length, name: d.name })));
      tree.innerHTML = rows.map(r => {
        const off = disabled.has(r.path) || [...disabled].some(d => d && r.path.startsWith(d + "/"));
        return `<button type="button" data-path="${esc(r.path)}" style="padding-left:${8 + r.depth * 18}px" ${off ? "disabled" : ""} class="${r.path === chosen ? "active" : ""}">${r.path === "" ? "🏠" : "📁"} ${esc(r.name)}</button>`;
      }).join("");
      if (!tree.querySelector(`button.active`) || tree.querySelector(`button.active`).disabled) { chosen = ""; tree.querySelector('[data-path=""]').classList.add("active"); }
      tree.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
        chosen = b.dataset.path;
        tree.querySelectorAll("button").forEach(x => x.classList.toggle("active", x === b));
      }));
      tree.querySelectorAll("button").forEach(b => b.addEventListener("dblclick", () => { if (!b.disabled) onOk(); }));
      modal.hidden = false;
      const okBtn = $("folder-ok");
      const onOk = () => { cleanup(); resolve(chosen); };
      const onClose = () => { cleanup(); resolve(null); };
      const cleanup = () => { okBtn.removeEventListener("click", onOk); modal.querySelectorAll("[data-close]").forEach(x => x.removeEventListener("click", onClose)); modal.hidden = true; };
      okBtn.addEventListener("click", onOk);
      modal.querySelectorAll("[data-close]").forEach(x => x.addEventListener("click", onClose));
    });
  }

  async function moveOrCopyDialog(paths, op) {
    if (!paths.length) return;
    const isMove = op === "move";
    // A folder can't be moved/copied into itself; when moving, the current
    // parent is pointless too.
    const disabled = new Set(paths.filter(p => entryAt(p)?.kind === "dir"));
    const dest = await pickFolder({
      title: isMove ? `Move ${paths.length === 1 ? `"${baseName(paths[0])}"` : `${paths.length} items`} to…` : `Copy ${paths.length === 1 ? `"${baseName(paths[0])}"` : `${paths.length} items`} to…`,
      text: isMove ? "Choose the destination folder. Version history moves with each file." : "Choose the destination folder. Copies share stored content, so they use no extra space; if a name is taken the copy is named “… copy”.",
      ok: isMove ? "Move here" : "Copy here",
      disabled,
      initial: paths.length && parentOf(paths[0]) === state.cwd ? "" : state.cwd,
    });
    if (dest === null) return;
    await performMoveCopy(paths, dest, op);
  }

  async function performMoveCopy(paths, dest, op) {
    try {
      const r = await api(op, { method: "POST", body: JSON.stringify({ paths, to: dest }) });
      state.selected.clear();
      const n = op === "move" ? r.moved.length : r.copied.length;
      const where = dest ? `"${baseName(dest)}"` : "the top level";
      toast(op === "move" ? (n ? `Moved ${n} item${n === 1 ? "" : "s"} to ${where}` : "Nothing to move") : `Copied ${n} item${n === 1 ? "" : "s"} to ${where}`);
      if (op === "move" && state.previewPath) {
        const hit = r.moved.find(m => state.previewPath === m.from || state.previewPath.startsWith(m.from + "/"));
        if (hit) state.previewPath = hit.to + state.previewPath.slice(hit.from.length);
      }
      await loadTree();
    } catch (e) { toast(e.message, true); }
  }

  // Move via drag-and-drop within the listing (onto folders or breadcrumbs).
  // Hold Alt/Option while dropping to copy instead.
  let dragPaths = null;
  $("listing").addEventListener("dragstart", (e) => {
    const item = e.target.closest(".item");
    if (!item || !state.canWrite) return;
    const p = item.dataset.path;
    dragPaths = state.selected.has(p) ? [...state.selected] : [p];
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/x-repo-paths", JSON.stringify(dragPaths));
  });
  $("listing").addEventListener("dragend", () => { dragPaths = null; document.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target")); });
  function internalDrag(e) { return dragPaths && e.dataTransfer.types.includes("text/x-repo-paths"); }
  async function moveInto(targetDir, copy = false) {
    const paths = (dragPaths || []).filter(p => !(joinPath(targetDir, baseName(p)) === p || targetDir === p || targetDir.startsWith(p + "/")));
    dragPaths = null;
    if (!paths.length) return;
    await performMoveCopy(paths, targetDir, copy ? "copy" : "move");
  }
  for (const [container, selector] of [[$("listing"), ".item[data-kind='dir']"], [$("crumbs"), "a[data-path]"]]) {
    container.addEventListener("dragover", (e) => {
      if (!internalDrag(e)) return;
      const t = e.target.closest(selector);
      container.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target"));
      if (!t) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
      t.classList.add("drop-target");
    });
    container.addEventListener("drop", (e) => {
      if (!internalDrag(e)) return;
      const t = e.target.closest(selector);
      if (!t) return;
      e.preventDefault();
      e.stopPropagation();
      t.classList.remove("drop-target");
      moveInto(t.dataset.path, e.altKey);
    });
  }

  // ---------- Uploads (drag & drop of files and folders) ----------
  const browser = $("browser");
  let dragDepth = 0;
  browser.addEventListener("dragenter", (e) => {
    if (!state.canWrite || internalDrag(e) || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    browser.classList.add("dragover");
    $("dropzone-hint").hidden = false;
  });
  browser.addEventListener("dragover", (e) => {
    if (!state.canWrite || internalDrag(e) || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  browser.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) { dragDepth = 0; browser.classList.remove("dragover"); $("dropzone-hint").hidden = true; }
  });
  browser.addEventListener("drop", async (e) => {
    if (internalDrag(e)) return;
    if (!state.canWrite || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth = 0;
    browser.classList.remove("dragover");
    $("dropzone-hint").hidden = true;
    try {
      const entries = await extractDropped(e.dataTransfer);
      if (entries.length) uploadEntries(entries, state.cwd);
    } catch (err) { toast("Couldn't read the dropped items: " + err.message, true); }
  });
  $("upload-btn").addEventListener("click", (e) => {
    if (e.altKey || e.shiftKey) $("upload-folder-input").click(); else $("upload-input").click();
  });
  $("upload-btn").title = "Upload files (Shift-click to pick a folder)";
  $("upload-input").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []).map(file => ({ file, relativePath: file.name }));
    e.target.value = "";
    if (files.length) uploadEntries(files, state.cwd);
  });
  $("upload-folder-input").addEventListener("change", (e) => {
    const files = Array.from(e.target.files || []).map(file => ({ file, relativePath: file.webkitRelativePath || file.name }));
    e.target.value = "";
    if (files.length) uploadEntries(files, state.cwd);
  });

  function readAllEntries(reader) {
    return new Promise((resolve, reject) => {
      const out = [];
      const step = () => reader.readEntries(batch => { if (!batch.length) resolve(out); else { out.push(...batch); step(); } }, reject);
      step();
    });
  }
  async function walkEntry(entry, prefix) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      return [{ file, relativePath: (prefix ? prefix + "/" : "") + entry.name }];
    }
    if (entry.isDirectory) {
      const children = await readAllEntries(entry.createReader());
      const nested = await Promise.all(children.map(c => walkEntry(c, (prefix ? prefix + "/" : "") + entry.name)));
      return nested.flat();
    }
    return [];
  }
  async function extractDropped(dt) {
    const items = dt.items;
    if (items && items.length && typeof items[0].webkitGetAsEntry === "function") {
      const entries = [];
      for (const item of items) { const en = item.webkitGetAsEntry(); if (en) entries.push(en); }
      return (await Promise.all(entries.map(en => walkEntry(en, "")))).flat();
    }
    return Array.from(dt.files || []).map(file => ({ file, relativePath: file.name }));
  }

  const MAX_PARALLEL = 3;
  async function uploadEntries(entries, destDir) {
    const max = state.info.max_file_bytes || Infinity;
    const panel = $("uploads");
    panel.hidden = false;
    const jobs = entries.map(e => ({ ...e, dest: joinPath(destDir, e.relativePath.replace(/^\/+/, "")), pct: 0, status: e.file.size > max ? "too large" : "queued" }));
    state.uploads = jobs;
    renderUploads();
    let done = 0, failed = 0, idx = 0;
    const worker = async () => {
      while (idx < jobs.length) {
        const job = jobs[idx++];
        if (job.status === "too large") { failed++; continue; }
        try {
          await uploadOne(job);
          job.status = "done"; job.pct = 100; done++;
        } catch (e) {
          job.status = "error: " + (e.message || "failed"); failed++;
          if (e.signIn) { toast("Your session expired — sign in again", true); }
        }
        renderUploads();
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, jobs.length) }, worker));
    $("uploads-title").textContent = failed ? `Uploaded ${done}, ${failed} failed` : `Uploaded ${done} file${done === 1 ? "" : "s"}`;
    if (!failed) setTimeout(() => { if (state.uploads === jobs) panel.hidden = true; }, 4000);
    await loadTree();
    const info = await api("info"); state.stats = info.stats; renderStorage();
  }
  // Proxies in front of Hoster can cap each request body (Cloudflare Free/Pro:
  // 100 MB), so anything larger than one part goes up as a chunked upload.
  const CHUNK_BYTES = 32 * 1024 * 1024;
  function uploadOne(job) {
    if (job.file.size > CHUNK_BYTES) return uploadChunked(job);
    return sendBody(`${API}upload?path=${encodeURIComponent(job.dest)}`, job.file, (loaded, total) => {
      job.pct = Math.round((loaded / total) * 100); job.status = "uploading"; renderUploads();
    });
  }
  function sendBody(url, body, onProgress, contentType = "application/octet-stream") {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      xhr.setRequestHeader("X-CSRF-Token", state.csrf || "");
      xhr.setRequestHeader("Content-Type", contentType);
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
        const msg = data.error || (xhr.status === 413 ? "Rejected as too large by the server or a proxy in front of it" : `Upload failed (${xhr.status})`);
        const err = new Error(msg);
        err.status = xhr.status; err.data = data; err.signIn = !!data.sign_in;
        if (err.signIn) sessionLost();
        reject(err);
      };
      xhr.onerror = () => { const err = new Error("Network error"); err.network = true; reject(err); };
      xhr.send(body);
    });
  }
  async function uploadChunked(job) {
    const file = job.file;
    const begin = await sendBody(`${API}upload/begin`, JSON.stringify({ size: file.size }), null, "application/json");
    const id = begin.id;
    const part = Math.min(CHUNK_BYTES, begin.chunk_bytes || CHUNK_BYTES);
    let offset = 0, retries = 0;
    try {
      while (offset < file.size) {
        const end = Math.min(offset + part, file.size);
        const base = offset;
        try {
          const r = await sendBody(`${API}upload/part?id=${encodeURIComponent(id)}&offset=${offset}`, file.slice(offset, end), (loaded) => {
            job.pct = Math.min(99, Math.round(((base + loaded) / file.size) * 100)); job.status = "uploading"; renderUploads();
          });
          offset = r.received; retries = 0;
        } catch (e) {
          // Out of step (a retried part landed after all): resume from what the server has.
          if (e.status === 409 && typeof e.data?.received === "number" && retries < 5) {
            if (e.data.received === offset) { retries++; await new Promise(r => setTimeout(r, 1000 * retries)); } // still receiving the earlier try
            offset = e.data.received; continue;
          }
          if ((e.network || e.status >= 500) && retries < 3) { retries++; await new Promise(r => setTimeout(r, 1000 * retries)); continue; }
          throw e;
        }
      }
      return await sendBody(`${API}upload/finish?id=${encodeURIComponent(id)}&path=${encodeURIComponent(job.dest)}`, null, null);
    } catch (e) {
      sendBody(`${API}upload/abort?id=${encodeURIComponent(id)}`, null, null).catch(() => {});
      throw e;
    }
  }
  function renderUploads() {
    const list = $("uploads-list");
    const jobs = state.uploads;
    const active = jobs.filter(j => j.status === "uploading" || j.status === "queued").length;
    $("uploads-title").textContent = active ? `Uploading ${jobs.length - active + 1} of ${jobs.length}…` : "Uploads";
    list.innerHTML = jobs.slice(-60).map(j => `
      <div class="upload-row">
        <div class="line"><span class="n" title="${esc(j.dest)}">${esc(j.relativePath)}</span>
        <span class="s ${j.status.startsWith("error") || j.status === "too large" ? "err" : j.status === "done" ? "ok" : ""}">${j.status === "uploading" ? j.pct + "%" : j.status === "done" ? "✓" : esc(j.status)}</span></div>
        <div class="bar"><div class="fill" style="width:${j.pct}%"></div></div>
      </div>`).join("");
  }
  $("uploads-close").addEventListener("click", () => { $("uploads").hidden = true; });

  // ---------- Web links ----------
  $("new-link-btn").addEventListener("click", () => openLinkDialog({}));
  function openLinkDialog({ path = null, link = null }) {
    $("link-title").textContent = path ? "Edit link" : "New link";
    $("link-path").value = path || "";
    $("link-url").value = link ? link.url : "";
    $("link-name").value = link ? link.title : "";
    $("link-desc").value = link ? (link.description || "") : "";
    $("link-image").value = link ? (link.image || "") : "";
    $("link-site-name").value = link ? (link.site_name || "") : "";
    $("link-fetched-at").value = link ? (link.fetched_at || "") : "";
    $("link-error").textContent = "";
    updateLinkPreviewBox();
    $("link-modal").hidden = false;
    setTimeout(() => $("link-url").focus(), 0);
  }
  function updateLinkPreviewBox() {
    const img = $("link-image").value.trim();
    const site = $("link-site-name").value.trim();
    const box = $("link-preview-box");
    box.hidden = !img && !site;
    $("link-preview-img").hidden = !img;
    if (img) $("link-preview-img").src = img;
    $("link-preview-site").textContent = site;
  }
  $("link-image").addEventListener("input", updateLinkPreviewBox);
  $("link-fetch").addEventListener("click", async () => {
    const btn = $("link-fetch");
    const errEl = $("link-error");
    errEl.textContent = "";
    const url = $("link-url").value.trim();
    if (!url) { errEl.textContent = "Enter a URL first"; return; }
    btn.disabled = true; btn.textContent = "Fetching…";
    try {
      const { preview } = await api("link-preview", { method: "POST", body: JSON.stringify({ url }) });
      $("link-url").value = preview.url;
      if (preview.title && !$("link-name").value.trim()) $("link-name").value = preview.title;
      else if (preview.title && $("link-name").value.trim() === "") $("link-name").value = preview.title;
      if (preview.description && !$("link-desc").value.trim()) $("link-desc").value = preview.description;
      if (preview.image) $("link-image").value = preview.image;
      $("link-site-name").value = preview.site_name || "";
      $("link-fetched-at").value = preview.fetched_at;
      updateLinkPreviewBox();
      if (!preview.title && !preview.description && !preview.image) toast("The page didn't offer any details — fill them in by hand");
    } catch (e) { errEl.textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = "Fetch details"; }
  });
  $("link-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("link-error");
    errEl.textContent = "";
    const path = $("link-path").value;
    const body = {
      url: $("link-url").value.trim(), title: $("link-name").value.trim(), description: $("link-desc").value.trim(),
      image: $("link-image").value.trim(), site_name: $("link-site-name").value, fetched_at: $("link-fetched-at").value || null,
    };
    if (path) body.path = path; else body.dir = state.cwd;
    $("link-save").disabled = true;
    try {
      const r = await api("link", { method: "POST", body: JSON.stringify(body) });
      $("link-modal").hidden = true;
      toast(path ? "Link updated" : "Link saved");
      await loadTree();
      showPreview(r.file.path);
    } catch (err) { errEl.textContent = err.message; }
    finally { $("link-save").disabled = false; }
  });

  // ---------- Text editor ----------
  const editor = { file: null, create: false, dirty: false };
  function openEditor(file, { create = false } = {}) {
    editor.file = file; editor.create = create; editor.dirty = false;
    const modal = $("editor-modal");
    $("editor-title").textContent = (create ? "New: " : "Edit: ") + file.path;
    $("editor-error").textContent = "";
    $("editor-note").value = "";
    $("editor-status").textContent = create ? "" : `v${file.version_no} · ${fmtBytes(file.size)}`;
    const isMd = file.mime === "text/markdown";
    $("editor-mode").hidden = !isMd;
    setEditorMode(isMd ? (localStorage.getItem("repo.editorMode") || "split") : "edit");
    const ta = $("editor-text");
    ta.value = "";
    modal.hidden = false;
    if (create) { ta.focus(); return; }
    fetch(fileUrl(file.path) + `&_v=${file.version_no}`, { credentials: "same-origin" }).then(r => r.ok ? r.text() : Promise.reject(new Error(`Couldn't load (${r.status})`)))
      .then(t => { ta.value = t; updateEditorPreview(); ta.focus(); })
      .catch(e => { $("editor-error").textContent = e.message; });
  }
  function setEditorMode(mode) {
    $("editor-body").dataset.mode = mode;
    document.querySelectorAll("#editor-mode button").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
    if (editor.file && editor.file.mime === "text/markdown") localStorage.setItem("repo.editorMode", mode);
    updateEditorPreview();
  }
  function updateEditorPreview() {
    if (!editor.file || editor.file.mime !== "text/markdown" || $("editor-body").dataset.mode === "edit") return;
    $("editor-preview").innerHTML = renderMarkdown($("editor-text").value);
  }
  document.querySelectorAll("#editor-mode button").forEach(b => b.addEventListener("click", () => setEditorMode(b.dataset.mode)));
  let previewTimer = null;
  $("editor-text").addEventListener("input", () => { editor.dirty = true; clearTimeout(previewTimer); previewTimer = setTimeout(updateEditorPreview, 150); });
  $("editor-text").addEventListener("keydown", (e) => {
    if (e.key === "Tab") { e.preventDefault(); const ta = e.target; const s = ta.selectionStart; ta.setRangeText("  ", s, ta.selectionEnd, "end"); editor.dirty = true; }
    if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); saveEditor(); }
  });
  $("editor-cancel").addEventListener("click", async () => {
    if (editor.dirty && !(await confirmDialog({ title: "Discard changes?", text: "Your unsaved edits will be lost.", ok: "Discard" }))) return;
    $("editor-modal").hidden = true;
  });
  $("editor-save").addEventListener("click", saveEditor);
  async function saveEditor() {
    const btn = $("editor-save");
    btn.disabled = true;
    $("editor-error").textContent = "";
    try {
      const r = await api("text", { method: "POST", body: JSON.stringify({ path: editor.file.path, content: $("editor-text").value, note: $("editor-note").value, create: editor.create }) });
      $("editor-modal").hidden = true;
      toast(r.new_version ? `Saved v${r.file.version_no}` : "No changes to save");
      await loadTree();
      showPreview(r.file.path);
    } catch (e) { $("editor-error").textContent = e.message; }
    finally { btn.disabled = false; }
  }

  // ---------- Trash ----------
  $("trash-btn").addEventListener("click", () => openTrash());
  $("trash-back").addEventListener("click", () => closeTrash());
  $("trash-empty").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Empty the trash?", text: "Every deleted item and its version history will be permanently removed.", ok: "Empty trash" }))) return;
    try { await api("trash/purge", { method: "POST", body: "{}" }); await openTrash(); await loadTree(); } catch (e) { toast(e.message, true); }
  });
  async function openTrash() {
    state.trashMode = true;
    $("main").hidden = true; $("toolbar").hidden = true; $("selbar").hidden = true;
    $("trash-view").hidden = false;
    try {
      const { entries, ttl_days } = await api("trash");
      $("trash-note").textContent = `Items are kept for ${ttl_days} days, then removed automatically. Restoring a folder brings back everything deleted with it.`;
      const list = $("trash-list");
      if (!entries.length) { list.innerHTML = `<div class="empty">The trash is empty.</div>`; return; }
      list.innerHTML = entries.map(t => `
        <div class="trash-row" data-id="${t.id}">
          <div>${iconFor(t)}</div>
          <div class="path" title="${esc(t.path)}">${esc(t.path)}</div>
          <div class="muted">${t.kind === "dir" ? "folder" : fmtBytes(t.size)}</div>
          <div class="muted">${esc(fmtDate(t.deleted_at))}${t.deleted_by ? ` · ${esc(t.deleted_by)}` : ""}</div>
          <div class="acts"><button type="button" class="btn btn-sm" data-restore>Restore</button><button type="button" class="btn btn-sm btn-danger" data-purge>Delete forever</button></div>
        </div>`).join("");
      list.querySelectorAll("[data-restore]").forEach(b => b.addEventListener("click", async () => {
        const id = Number(b.closest(".trash-row").dataset.id);
        try { const r = await api("trash/restore", { method: "POST", body: JSON.stringify({ ids: [id] }) }); toast(`Restored ${r.restored.length} item${r.restored.length === 1 ? "" : "s"}`); await openTrash(); await loadTree(); }
        catch (e) { toast(e.message, true); }
      }));
      list.querySelectorAll("[data-purge]").forEach(b => b.addEventListener("click", async () => {
        const id = Number(b.closest(".trash-row").dataset.id);
        if (!(await confirmDialog({ title: "Delete forever?", text: "This item and all of its versions will be permanently removed.", ok: "Delete forever" }))) return;
        try { await api("trash/purge", { method: "POST", body: JSON.stringify({ ids: [id] }) }); await openTrash(); await loadTree(); }
        catch (e) { toast(e.message, true); }
      }));
    } catch (e) { $("trash-list").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  function closeTrash() {
    state.trashMode = false;
    $("trash-view").hidden = true;
    $("toolbar").hidden = false; $("main").hidden = false;
    render();
  }

  // ---------- Passkeys (WebAuthn) ----------
  // Same wire format as the admin panel: the server speaks base64url JSON,
  // the browser API wants ArrayBuffers.
  function b64uToBuf(value) {
    const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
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
  const passkeysInBrowser = () => typeof window.PublicKeyCredential !== "undefined" && !!(navigator.credentials && navigator.credentials.get);
  function passkeyAvailable() { return !!state.info?.passkey_enabled && passkeysInBrowser(); }
  async function signInWithPasskey(errEl, btn) {
    errEl.textContent = "";
    btn.disabled = true;
    try {
      const options = await api("auth/passkey/options", { method: "POST", body: "{}" });
      const assertion = await navigator.credentials.get({
        publicKey: {
          ...options,
          challenge: b64uToBuf(options.challenge),
          allowCredentials: (options.allowCredentials || []).map(c => ({ ...c, id: b64uToBuf(c.id) })),
        },
      });
      if (!assertion) throw new Error("No passkey selected");
      const r = assertion.response;
      const result = await api("auth/passkey/verify", {
        method: "POST",
        body: JSON.stringify({ response: {
          id: assertion.id, rawId: bufToB64u(assertion.rawId), type: assertion.type,
          clientExtensionResults: assertion.getClientExtensionResults(),
          authenticatorAttachment: assertion.authenticatorAttachment || undefined,
          response: {
            clientDataJSON: bufToB64u(r.clientDataJSON), authenticatorData: bufToB64u(r.authenticatorData),
            signature: bufToB64u(r.signature), userHandle: r.userHandle ? bufToB64u(r.userHandle) : undefined,
          },
        } }),
      });
      closeModals();
      state.csrf = result.csrf_token;
      await boot();
      toast(`Signed in as ${result.username}`);
    } catch (err) {
      // NotAllowedError is the user dismissing the OS prompt — not worth an error.
      errEl.textContent = err.name === "NotAllowedError" ? "" : err.message;
    } finally { btn.disabled = false; }
  }
  $("signin-passkey-btn").addEventListener("click", () => signInWithPasskey($("signin-error"), $("signin-passkey-btn")));

  // Registering a passkey for this hostname (custom domains can't reach the
  // admin panel, so this is the only place to do it there).
  function openPasskeyDialog() {
    $("passkey-password").value = ""; $("passkey-label").value = ""; $("passkey-error").textContent = "";
    $("passkey-modal").hidden = false;
    setTimeout(() => $("passkey-password").focus(), 0);
  }
  $("passkey-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("passkey-submit"), errEl = $("passkey-error");
    errEl.textContent = ""; btn.disabled = true;
    try {
      const options = await api("auth/passkey/register/options", { method: "POST", body: JSON.stringify({ password: $("passkey-password").value }) });
      const credential = await navigator.credentials.create({
        publicKey: {
          ...options,
          challenge: b64uToBuf(options.challenge),
          user: { ...options.user, id: b64uToBuf(options.user.id) },
          excludeCredentials: (options.excludeCredentials || []).map(c => ({ ...c, id: b64uToBuf(c.id) })),
        },
      });
      if (!credential) throw new Error("No passkey was created");
      const r = credential.response;
      await api("auth/passkey/register/verify", {
        method: "POST",
        body: JSON.stringify({ label: $("passkey-label").value.trim() || undefined, response: {
          id: credential.id, rawId: bufToB64u(credential.rawId), type: credential.type,
          clientExtensionResults: credential.getClientExtensionResults(),
          authenticatorAttachment: credential.authenticatorAttachment || undefined,
          response: {
            clientDataJSON: bufToB64u(r.clientDataJSON), attestationObject: bufToB64u(r.attestationObject),
            transports: typeof r.getTransports === "function" ? r.getTransports() : [],
          },
        } }),
      });
      closeModals();
      toast("Passkey added — use it next time you sign in here");
      await loadInfo();
    } catch (err) {
      errEl.textContent = err.name === "NotAllowedError" ? "The passkey prompt was dismissed." : err.message;
    } finally { btn.disabled = false; }
  });
  $("gate-passkey").addEventListener("click", () => signInWithPasskey($("gate-error"), $("gate-passkey")));

  // ---------- Sign in / out ----------
  function openSignIn() {
    $("signin-passkey-block").hidden = !passkeyAvailable();
    $("signin-error").textContent = "";
    $("signin-code-row").hidden = true;
    $("signin-code").value = "";
    $("signin-password").value = "";
    $("signin-modal").hidden = false;
    setTimeout(() => $("signin-username").focus(), 0);
  }
  $("gate-signin").addEventListener("click", async () => {
    if (state.info.auth.authenticated) await signOut({ silent: true });
    openSignIn();
  });
  document.querySelector("#who #signin-btn")?.addEventListener("click", openSignIn);
  $("signin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("signin-error");
    errEl.textContent = "";
    const body = { username: $("signin-username").value.trim(), password: $("signin-password").value };
    const code = $("signin-code").value.trim();
    if (code) body.code = code;
    try {
      const r = await api("auth/login", { method: "POST", body: JSON.stringify(body) });
      if (r.requires_2fa) { $("signin-code-row").hidden = false; $("signin-code").focus(); return; }
      closeModals();
      state.csrf = r.csrf_token;
      await boot();
      toast(`Signed in as ${r.username}`);
    } catch (err) {
      if (err.data && err.data.requires_2fa) $("signin-code-row").hidden = false;
      errEl.textContent = err.message;
    }
  });
  async function signOut({ silent = false } = {}) {
    try { await api("auth/logout", { method: "POST", body: "{}" }); } catch (_) {}
    state.csrf = null;
    if (!silent) { await boot(); toast("Signed out"); }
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

  // ---------- Boot ----------
  async function boot() {
    try {
      await loadInfo();
      const urlState = readUrlState();
      if (state.canRead) {
        await loadTree();
        if (urlState.file && entryAt(urlState.file)) showPreview(urlState.file, { keep: true });
      }
      $("app").dataset.state = "ready";
    } catch (e) {
      $("app").dataset.state = "ready";
      toast(e.message || "Couldn't load the repository", true);
    }
  }
  installPasswordReveal();
  boot();
})();
