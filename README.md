# Hoster

A lightweight, self-hosted web hosting platform that runs as a single Linux binary. Works equally well on a Raspberry Pi behind a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), on a VPS with a public IP and a reverse proxy, or anywhere else a Linux process can run. Multi-site, versioned, with a web admin panel.

Upload a ZIP file through the admin panel and your site is live at `https://yourdomain.com/your-site/` within seconds. Or attach a custom domain so the site lives at its own root.

Hoster also takes **web content management** seriously. Beyond static-file hosting, its MCP command surface gives an AI tool everything it needs to build and maintain a real, complex site end-to-end: create, read, overwrite, rename/move, and delete files; resize and re-encode images server-side; import media straight from a URL; drive an optional zero-build CMS; and snapshot/roll back every change. You can browse and manage all of it from the **Site Explorer** without leaving the admin panel.

![Dashboard](assets/dashboard.jpg)

## What you can use it for

Hoster started as a home-lab Pi project but the same binary works as a general-purpose static-site host on production infrastructure. Real uses:

- **Multi-tenant static hosting** — one server, many sites, each at its own slug or its own custom domain. Drop in a ZIP, get a versioned URL back.
- **A replacement for Firebase Hosting / Netlify / Vercel** for projects that don't need edge CDN or serverless functions. You own the box, no per-build pricing.
- **A staging server for client work** — give each client a slug or a custom subdomain, snapshot before changes, roll back instantly.
- **An AI authoring target** — point Claude Code / Cursor / Claude.ai at a blank site over MCP and let it build the content. Every edit is versioned; auto-snapshot before the first AI write preserves the pre-AI state.
- **A self-hosted analytics-included CDN** for personal projects you don't want third parties tracking. Hoster logs requests locally to SQLite; nothing leaves the box.
- **A drop-in webserver behind nginx/Caddy** when you want admin tooling around static content (versioning, snapshots, host aliases, MCP) without writing your own.

The footprint is small enough to run on a Raspberry Pi with room to spare, but Bun.serve itself handles tens of thousands of requests per second — the constraint is whatever your machine and uplink can deliver.

## Deployment topologies

Hoster speaks plain HTTP on a configurable port (default `3500`). How TLS gets terminated and how requests reach the box is decoupled. Common topologies:

| Topology | TLS terminated by | Best for |
|---|---|---|
| Cloudflare Tunnel | Cloudflare edge | Home lab / Pi behind NAT, no port-forwarding, free SSL, DDoS protection |
| VPS + Cloudflare proxy (orange-cloud DNS) | Cloudflare edge | DigitalOcean / Linode / etc. with an open `:443` and Cloudflare proxying |
| VPS + Caddy reverse proxy | Caddy (Let's Encrypt) | Any VPS, single-binary TLS with auto-renewal, no Cloudflare |
| VPS + nginx reverse proxy | nginx + certbot | Existing nginx setups, custom routing, sharing :80/:443 with other services |
| LAN-only / direct | nothing (HTTP) | Internal tools, dev/staging, behind a VPN |

In every case the Hoster binary itself is identical — only the front-end TLS layer differs.

## Features

- **Zero-config HTTPS** — when paired with Cloudflare or Caddy, certificates and renewal are handled outside Hoster
- **Web admin panel** — deploy, update, and manage sites from anywhere
- **Site Explorer** — a three-pane admin view to browse every site, inspect version/size/alias/MCP status at a glance, and live-preview the active deployment without leaving the panel
- **Version management** — each upload creates a new version; roll back instantly
- **SPA support** — auto-detects Angular, React, and Vue builds (with deep root directory detection); rewrites `<base href>` for subpath hosting
- **Custom 404 pages** — ship a `404.html` at a site's root and Hoster serves it for any missing path, with a real 404 status and the same `<base href>` rewrite as every other page; sites without one get the built-in page
- **Default landing page** — send the hostname root to any hosted site or external URL instead of the admin sign-in, with an optional footer bar over the default site that links back to the admin panel
- **Repository sites** — a second site type: a document library with a built-in interface, no HTML to upload. Drag and drop files or whole folders, browse in grid or list view, move and copy between folders, preview images / video / audio / PDFs / text / Markdown, create and edit text and Markdown files in place, package any selection as a ZIP, share files or folders with expiring links, and keep per-file version history with one-click restore. Deleted items sit in a trash for 30 days. Each repository has its own storage limit, versions-per-file cap, public or private visibility, optional banner image, per-site user grants, and a self-contained backup archive
- **Collections** — a third site type: one page that gathers any of your sites and repositories as cards. Choose a grid or a 3D card carousel, set a background color or image and a banner, give each card an optional title, description, and picture, and drag the cards into order
- **Protected paths** — put a simple access code in front of a whole site (`/`) or any folder (`/members/`). Each path can have several named codes; visitors enter one once and stay unlocked, and the request log shows which code they used
- **Per-site country restrictions** — every site (web or repository) can inherit the global allow-list, open itself to every country, or use its own list
- **Custom domains (host aliases)** — point any domain at a specific site so `spryly.com/about` serves the same content as `/spryly/about` on the canonical hostname, with no slug in the URL
- **Configuration backup** — save and restore your entire hoster setup (settings, sites, versions) to a `.hoster` file with optional AES-256-GCM encryption for device migration; restore auto-rebuilds active-version symlinks and reports broken sites
- **Self-healing site state** — `_current` symlinks rebuild at startup, after restore, or on demand from a database-driven repair pass; broken sites surface a red badge in the admin UI
- **System health** — an administrators-only System page with disk capacity and free space (including how much older site versions and repositories take), database size, write-ahead log, reclaimable space, table row counts and sizes, request-log retention, memory, load, and uptime; one-click integrity check, checkpoint, analytics pruning, and compaction; a dashboard banner when the disk passes 85%
- **Analytics dashboard** — request logs, visitor stats, countries, top pages, status codes, blocked request intelligence, min/avg/max response times
- **Page analytics** — the Analytics page separates people from bots and page views from asset/polling noise, lists top pages per site, and breaks any site or single page down by country, referrer, browser, operating system, device, language, day-and-hour pattern (in your local time), bots, status codes, and access codes used. Works on existing history — nothing to backfill
- **Country allow-list with a real picker** — search countries by name or code, add them from a list of who actually visited last week, and never look up an ISO code again; the server validates every code it saves
- **Repository API** — an external REST API (`/api/v1`) for apps such as a CRM to browse, search, download from and share a repository. Keys are created in each repository's settings and can only ever reach that one repository; share links are idempotent and come back as relative paths. Reference: [`API.md`](API.md)
- **Admin hostname** — serve the admin panel (and OAuth consent) on its own hostname so no hosted site can ever run script in the admin's origin; MCP connectors keep working unchanged, with a CLI and localhost escape hatch
- **Bot protection** — scanner "trap" paths (`/.env`, `/.git/`, `/wp-login.php`, `*.php`, …) get an instant 404 and a few of them block the IP; bursts of 404s block too (search and link-preview crawlers exempt); optional per-IP rate limit; per-site refusal of AI-training crawlers; an allow-list, and never blocking an IP with a signed-in administrator
- **IP auto-blocking** — automatically block IPs that accumulate too many geo-denied requests, block any IP by hand (Settings → Security or straight from the Logs page), with configurable thresholds and duration
- **Multiple administrators and site users** — every person gets their own username (a handle or an email address) and password; any number of accounts can be administrators, and site users see only the sites assigned to them. Every account can enable TOTP and register passkeys
- **Secure auth** — Argon2id password hashing, passkeys (WebAuthn) for passwordless sign-in, TOTP two-factor authentication, session tokens, CSRF protection, rate-limited login, step-up password checks for sensitive changes, per-actor audit log
- **File manager** — browse, upload, create folders, rename/move, duplicate, and delete files or whole folders in a site's working version, with bulk selection and auto-snapshot before the first destructive change
- **Release notes on versions** — attach a label and free-text notes to any deploy or snapshot (from the admin UI or MCP) and edit them later, so every admin can see what changed and why
- **Light/Dark/Auto themes** — admin panel respects system preference
- **Single binary** — compiles to a standalone executable with no runtime dependencies
- **MCP server** — a full content-management command surface for AI tools (Claude Code, Cursor, etc.) over the Model Context Protocol: read/write/rename/delete files, chunked media uploads (JPEG, PNG, GIF, SVG, MP3, MP4) with magic-byte / XML-script validation, server-side `fetch_remote_media` for importing assets from public URLs, and server-side `resize_image` to scale, re-encode, and recompress images in place
- **AI-first authoring** — create blank sites that AI tools populate via MCP; auto-snapshot the working version before the first AI edit so every session has a rollback point; MCP `initialize` returns a context block that briefs the agent on the bound site (including CMS schema when enabled)
- **Optional CMS** — per-site, zero-build, JSON-driven blog/content system with a globally editable vanilla-JS library at `/_cms/cms.js` that every CMS-enabled site shares
- **Bulk uploads** — admin Upload modal accepts multi-file drops and entire folders, preserving directory structure
- **Tiny footprint** — runs comfortably on a Raspberry Pi with minimal resources

## How It Works

```
User → [Cloudflare Tunnel | Cloudflare proxy | Caddy | nginx | nothing]
     → Hoster (HTTP :3500)
     → Static files (versioned, slug- or host-routed)
```

Sites are served at `yourdomain.com/<slug>/` where each slug maps to an uploaded site. Or attach a custom domain via a Host alias and the site lives at the domain root. The admin panel lives at `/_admin`, OAuth/MCP under `/oauth/*` and `/_mcp/*` on the canonical hostname.

## Site Explorer

The **Site Explorer** is the admin panel's central management view. A filterable list of every site sits alongside a details pane and a live preview of the selected site's active deployment — so you can manage a fleet of sites from one screen.

![Site Explorer](assets/site-explorer.jpg)

For the selected site it surfaces, at a glance:

- **Current version, size, file count, and last-updated time**
- **Root directory** detection and **SPA** status
- **MCP** on/off and read-only state
- **Aliases** (path aliases) and **Host** aliases (custom domains)

Inline actions cover the full lifecycle without leaving the page: **Visit**, **Files** (the file manager), **Versions** (with release notes), **Update**, **Upload File**, **Settings**, **Reload**, plus **Disable** and **Delete**. The preview pane refreshes on demand so you can confirm a deploy or an AI edit immediately.

## Repository sites

Besides classic web sites, Hoster can host **repositories**: document libraries with a built-in UI. Create one from *Sites → New Repository*; it opens at `/<slug>/` (or at the root of a custom domain) with nothing to design or upload.

What a repository gives you:

- **Uploads** — drag files or entire folders anywhere on the page, or use the Upload button (Shift-click to pick a folder). Uploads stream to disk and are hashed; identical content is stored once.
- **Browsing** — folders, breadcrumbs, grid and list views, search across the whole tree, multi-select, shareable `?path=` / `?file=` links. Files show familiar type icons (PDF, Word, Excel, PowerPoint, a globe for web pages…). The list view has a Type column, a Name column you can drag wider (double-click its divider to fit the longest name), and click-to-sort headers on every column (click again to reverse).
- **Live updates** — an open repository page checks for other people's changes every 30 seconds while it's visible (and as soon as you return to the tab), and re-renders when something was added, changed, or removed. The ↻ button in the toolbar checks right away. Unchanged checks cost a bodiless `304`: `GET _repo/api/tree` returns a content hash as `rev` and `ETag` and honours `If-None-Match`.
- **Move and copy** — *Move to…* / *Copy to…* on any selection open a folder picker; or drag items onto a folder or breadcrumb (hold Alt/Option to copy). Moves keep each file's version history; copies share the stored content, so they use no extra space and get a "… copy" name if the target name is taken.
- **Previews** — images, video, audio, PDFs, plain text, and rendered Markdown in a side pane; everything else is offered as a download.
- **Packaging** — select any mix of files and folders and download them as one ZIP with the folder structure preserved.
- **Web links** — *New link* saves a URL as an item in the folder. *Fetch details* pulls the page's title, description, and preview image (Open Graph) server-side through the same SSRF-hardened fetcher MCP uses; you can edit any of it before saving. Links render as cards with the preview image, open in a new tab, and are ordinary versioned `.weblink` files underneath, so they can be shared, moved, copied, and restored like anything else.
- **In-place editing** — create and edit `.md`, `.txt`, `.csv`, `.json` and other text files in a built-in editor with live Markdown preview; every save is a new version with an optional note.
- **Per-file versions** — every upload or edit of an existing path records a version. Restore any version (the restore itself is a new version), download old versions, or delete one. The versions-per-file cap prunes the oldest automatically.
- **Trash** — deletes are soft; restore from the trash for 30 days, or purge early.
- **Storage limit** — a per-repository quota counted across every stored version (content-addressed, so re-uploads and restores are free).
- **Share links** — *Share…* on any file or folder creates a link that works without an account, even on a private repository. Pick an expiry (1 hour to 90 days, or never), add a label, copy the link. A file link serves the current version (add `?dl=1` to force a download); a folder link opens a plain listing page with per-file links and a "download everything" ZIP. Links are random 256-bit tokens stored only as hashes, can be revoked at any time, and stop working if the item is moved, renamed, or deleted. The 🔗 button lists every link with its usage count.
- **External API** — *Settings → API Keys* creates keys that let another application list, search, download and share this repository over `/api/v1`. See [Repository API](#repository-api-apiv1).
- **Banner + description** — set from Site Settings; shown across the top of the page (best at 5:1, e.g. 1600 × 320 px).
- **Backup & restore** — *Settings → Backup* downloads a ZIP with every current document as plain files (`files/`) plus the full history (`objects/`, `repository.json`); an administrator can restore it into any repository. Repositories are also included in the platform-wide configuration backup.

### Access model

- **Readers**: everyone when the repository is *public*; otherwise only writers.
- **Writers**: platform administrators and site users assigned to the repository. Grant or revoke access, or create a new site user, from the repository's own *Settings → Users* tab (every site has one); the platform-wide list under *Settings → Users* shows the same grants.
- **Sign-in on the repository page** accepts username + password (plus the account's 2FA code), or a **passkey**: a "Sign in with a passkey" button appears on the sign-in dialog and on the private-repository gate whenever an account has registered a passkey for that hostname (*Settings → Account → Passkeys*). Passkeys are hostname-bound, so register one on each address you use. On a custom domain (host alias) the admin panel isn't reachable, so a signed-in user gets an **Add passkey** button on the repository page itself (password confirmation required). Uploading, editing, renaming, deleting, and restoring always require signing in — the repository page has its own sign-in dialog that uses the same accounts, passwords, and TOTP as the admin panel.
- Mutations require the session's CSRF token; raw file bytes are served with `nosniff`, a content-hash ETag, and — for HTML/SVG/XML — a `sandbox` Content-Security-Policy so a hostile document can never run script on the site's origin. Office documents and unknown types are always served as attachments.
- **Share links** bypass visibility for exactly one path (and, for a folder, what's beneath it) until they expire or are revoked. Traversal outside a shared folder is refused, share pages carry a strict CSP and `noindex`, and creating or revoking links requires a writer session.
- Per-site country restrictions apply to repositories too, including share links. They don't apply to `/api/v1` calls (see below).

### Repository API (`/api/v1`)

Repositories can be reached by other applications (a CRM, an integration) through a small REST API. The full reference, with every endpoint, object and error code, is [`API.md`](API.md).

- **Keys belong to one repository.** Create them under the repository's *Settings → API Keys* (administrators, and site users assigned to the repository; your password is required). A key can list, browse, search, download from and share that repository and nothing else. Every other repository answers `not_found` as if it didn't exist. Deleting the repository deletes its keys, and changing its slug doesn't affect them.
- **Scopes and lifetime.** A key is read-only or may also create and revoke share links. It can expire (the client reads `expires_at` from `GET /api/v1/whoami`) and can be revoked at any time. Hoster stores only a SHA-256 of each key.
- **Shares.** `POST …/items/{id}/shares` honours `Idempotency-Key`: a retry with the same key returns the same share and URL. URLs are root-relative (`/<slug>/_repo/s/<token>`); the client prepends its configured Hoster base URL.
- **Contract.** It never redirects (trailing slashes are answered in place). Errors are always `{ "error": { "code", "message" } }` with stable codes. Lists are bare arrays. Ids are strings and survive renames, moves and slug changes.
- **Limits.** 240 requests per minute per key, request bodies up to 16 KB. The IP blocklist applies, but country allow-lists don't, so a client hosted abroad keeps working.
- **Local testing.** `HOSTER_HOME=<dev dir> bun run scripts/seed-api-demo.ts` creates a demo repository with nested folders and prints a fresh key.

Repositories store data under `sites/<slug>/_repo/objects/` (content-addressed blobs) with the tree and history in SQLite (`repo_files`, `repo_versions`, `repo_blobs`).

## Collections

A **collection** is a single page of cards, each linking to one of your sites or repositories — a simple way to group related content on one Hoster. Create one from *Sites → New Collection*; it opens at `/<slug>/` (or at the root of a custom domain).

- **Cards** — *Settings → Cards* (or the *Cards* button on the collection) lists the cards. Add any web site or repository, drag the handle or use the arrows to reorder, and remove cards you no longer want. Each card can override the title (defaults to the site's name), the link (defaults to the site's custom domain, else `/<slug>/` — set any `https://` address, such as the domain your app runs on), and description (defaults to a public repository's description) and take its own picture; without one, a public repository's banner is used, and anything else gets a colored tile with its initials. Card changes save as you make them.
- **Layout** — *Grid* lays the cards out in rows; *Carousel* shows them as a 3D card flow visitors move through with the arrows, the dots, the keyboard, a swipe, or by clicking a side card. Without JavaScript the carousel falls back to a plain wrapped list.
- **Look** — an optional background color (heading text turns white on dark colors), background image (the heading sits on a dark glass panel over it), and a full-width banner (best at 5:1, e.g. 1600 × 320 px).
- **What shows** — disabled or deleted sites drop off the page automatically. A card for a site with a custom domain links to that domain. On a collection served from a custom domain, cards for path-routed sites need either their own link or the sites hostname from *Settings → Security → Admin Hostname*; without one they appear but aren't clickable.
- **Access** — collections are public pages, but they support access codes (*Settings → Protection*), per-site countries, AI-crawler refusal, aliases, and custom domains like any site. Site users granted a collection can change its look and cards: they can reorder or remove any card, and add sites they manage themselves.

Collections store their images under `sites/<slug>/_collection/` and their cards in SQLite (`collection_items`); both are included in the platform backup.

## Updating from a GitHub release

Every release on the [Releases page](https://github.com/davidgeller/hoster/releases) carries ready-built installers (`hoster-x64.sh` for Intel/AMD servers, `hoster-arm64.sh` for Raspberry Pi and ARM VPSes). A running server can update itself in one command — no build machine needed:

```bash
curl -fsSL https://raw.githubusercontent.com/davidgeller/hoster/main/deploy/update-from-github.sh | bash
```

Run it on the server as the user that owns `~/hoster`. It detects the architecture, downloads the matching installer from the latest release, installs it (your `data/` database and `sites/` are preserved), restarts the `hoster` systemd service, and prints the running build. The script also copies itself to `~/hoster/update-from-github.sh`, so later updates are just `bash ~/hoster/update-from-github.sh`.

- Pin a version: `HOSTER_VERSION=v2.0.1 bash ~/hoster/update-from-github.sh`
- Install without restarting: `HOSTER_NO_RESTART=1 bash ~/hoster/update-from-github.sh`, then `sudo systemctl restart hoster` when convenient.

Roll back by pinning the previous tag the same way. Take a configuration backup (Settings → Backup & Restore) before a major upgrade.

## Prerequisites

- A Linux machine — Raspberry Pi, VPS (DigitalOcean, Linode, Hetzner, EC2, etc.), or anything that runs a static binary
- [Bun](https://bun.sh) installed on your **build machine** (Mac/Linux) — not needed on the target host
- A domain (optional but recommended for TLS)
- One of: a Cloudflare Tunnel, a public IP + reverse proxy (Caddy/nginx), or just LAN access

## Setup Guide — Cloudflare Tunnel (Pi or any Linux host behind NAT)

This is the original topology — no open ports, no static IP needed. Skip ahead to [Setup Guide — VPS with a public IP](#setup-guide--vps-with-a-public-ip) if you have a server with `:443` directly reachable.

### 1. Set Up Cloudflare Tunnel

Install `cloudflared` on your Pi:

```bash
# For Raspberry Pi (ARM64)
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64 -o cloudflared
sudo mv cloudflared /usr/local/bin/
sudo chmod +x /usr/local/bin/cloudflared

# Authenticate with Cloudflare
cloudflared tunnel login
```

Create a tunnel:

```bash
cloudflared tunnel create hoster
```

This outputs a tunnel ID (UUID) and creates a credentials file at `~/.cloudflared/<TUNNEL_ID>.json`.

### 2. Configure DNS

Route your domain to the tunnel:

```bash
cloudflared tunnel route dns hoster yourdomain.com
# Recommended: a separate hostname for the admin panel (see "Admin Hostname")
cloudflared tunnel route dns hoster admin.yourdomain.com
```

Add `admin.yourdomain.com` to the tunnel's ingress rules too, pointing at the same `http://localhost:3500` service.

This creates a CNAME record in Cloudflare DNS pointing your domain to the tunnel.

### 3. Configure the Tunnel

Create the config file at `~/.cloudflared/config.yml`:

```yaml
tunnel: hoster
credentials-file: /home/youruser/.cloudflared/<TUNNEL_ID>.json

ingress:
  - hostname: yourdomain.com
    service: http://localhost:3500
  - service: http_status:404
```

> **Tip:** You can add multiple services on the same device. Just add more ingress rules with different hostnames or subdomains, each pointing to a different local port.

### 4. Install Tunnel as a Service

```bash
sudo cloudflared service install
sudo systemctl enable cloudflared
sudo systemctl start cloudflared
```

> **Important:** When installed as a service, cloudflared reads config from `/etc/cloudflared/config.yml`, not `~/.cloudflared/config.yml`. Make sure your config is in the right place, or copy it:
> ```bash
> sudo cp ~/.cloudflared/config.yml /etc/cloudflared/
> sudo cp ~/.cloudflared/<TUNNEL_ID>.json /etc/cloudflared/
> ```

### 5. Build Hoster

On your build machine (Mac or Linux with Bun installed):

```bash
git clone https://github.com/davidgeller/hoster.git
cd hoster
bash build-pi.sh                   # ARM64 (Pi, ARM VPS) — default
# or:
ARCH=x64 bash build-pi.sh          # x86_64 (most VPS droplets)
```

This compiles a standalone binary for the chosen architecture and packages it into a self-extracting installer named `hoster-<arch>.sh` (e.g. `hoster-arm64.sh` or `hoster-x64.sh`).

### 6. Deploy to Your Pi

```bash
scp hoster-arm64.sh youruser@yourpi:~/
ssh youruser@yourpi 'bash ~/hoster-arm64.sh'
```

### 7. Start Hoster

```bash
# Install as a systemd service
sudo cp ~/hoster/hoster.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now hoster

# Check it's running
sudo journalctl -u hoster -f
```

### 8. Create the First Administrator

Open `https://yourdomain.com/_admin` in your browser. On first visit, you'll be prompted to create the first administrator account — a username (defaults to `admin`) and a password of at least 8 characters. You can add more administrators and site users later under **Settings → Users**.

Next, if you created `admin.yourdomain.com`, open Settings → Security → **Admin Hostname** and move the admin panel there. That keeps every hosted site out of the admin panel's browser origin — see [Hosting content from people you don't fully trust](#hosting-content-from-people-you-dont-fully-trust).

## Setup Guide — VPS with a public IP

If your machine has a publicly routable IP (DigitalOcean, Linode, Hetzner, EC2, …), you don't need Cloudflare Tunnel. Three popular front-ends:

### Option A — Cloudflare proxy (orange-cloud DNS)

The simplest non-tunnel path. Cloudflare still terminates TLS at the edge and proxies HTTP to your origin.

1. Open `:80` on the droplet's firewall.
2. In Cloudflare DNS, create an `A` record pointing `yourdomain.com` at the droplet's public IP. Keep it proxied (orange cloud). Add a second proxied record for `admin.yourdomain.com` pointing at the same IP. You'll turn it on as the admin panel's own hostname after setup (see [Admin Hostname](#admin-hostname-recommended)).
3. Set SSL/TLS mode to **Flexible** (HTTPS to browser, HTTP origin) or **Full** if you also run TLS on the origin.
4. Hoster listens on `:3500`. Either run a tiny proxy on `:80` (Caddy/nginx, see Option B/C) or change Hoster's port to `80` directly:

   ```bash
   # In /etc/systemd/system/hoster.service, set Environment=PORT=80
   # and grant the binary cap_net_bind_service so non-root can bind :80:
   sudo setcap 'cap_net_bind_service=+ep' /home/youruser/hoster/hoster
   sudo systemctl daemon-reload
   sudo systemctl restart hoster
   ```

### Option B — Caddy reverse proxy (recommended for standalone TLS)

Caddy auto-fetches Let's Encrypt certificates and renews them. Single config file, no Cloudflare required:

```caddyfile
yourdomain.com {
    reverse_proxy localhost:3500
}
spryly.com, www.spryly.com {
    reverse_proxy localhost:3500
}
```

Install Caddy from the official repos, drop the config in `/etc/caddy/Caddyfile`, and `sudo systemctl reload caddy`. The same Hoster service stays unchanged on `:3500`.

### Option C — nginx + certbot

Use when you already run nginx for other services. Sketch:

```nginx
server {
    listen 443 ssl http2;
    server_name yourdomain.com;
    ssl_certificate     /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3500;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

> **Note:** Hoster's analytics use Cloudflare's `cf-connecting-ip` and `cf-ipcountry` headers to detect the real client IP and country. Behind a non-Cloudflare proxy, those headers are absent and the dashboard will show your proxy's IP. The IP auto-block feature still works but operates on the proxy IP rather than the visitor IP unless you forward the equivalent headers yourself.

### Build for x86_64 VPS

```bash
ARCH=x64 bash build-pi.sh
scp hoster-x64.sh user@your-vps:~/
ssh user@your-vps 'bash ~/hoster-x64.sh'
```

The installer creates `~/hoster/`, drops a `hoster.service` file you can `sudo cp` into `/etc/systemd/system/`, and the rest follows the same systemd flow as the Pi.

### LAN-only / no public access

Skip TLS entirely and just run Hoster as-is. The admin panel and sites are reachable at `http://<host-ip>:3500/`. Combine with a VPN (Tailscale, WireGuard) for remote access without exposing anything.

### 9. Enable Two-Factor Authentication (Recommended)

After logging in, go to **Settings → Account** and click **Enable 2FA** to add TOTP-based two-factor authentication to your account. Every account — administrator or site user — sets up its own 2FA the same way:

1. Scan the QR code with any authenticator app (Authy, Google Authenticator, 1Password, etc.)
2. Enter the 6-digit code to confirm
3. Save the recovery codes in a safe place — each can only be used once

With 2FA enabled, login requires both your password and a code from your authenticator app. Recovery codes work as a backup if you lose your device.

### 10. Register a Passkey (Optional)

A passkey signs you in with Touch ID, Windows Hello, or a hardware security key — no password and no authenticator code. Because it combines something you have (the device) with something you are (biometric or PIN), it replaces the whole password + 2FA flow in one tap rather than acting as a second factor.

Go to **Settings → Account → Passkeys**, enter your password to confirm, click **Add Passkey**, and approve the prompt from your browser or OS. From then on, the login screen offers **Sign in with a passkey** above the password form. Passkeys are per account: the credential your browser presents identifies which account is signing in, so no username is typed first, and every account (administrators and site users alike) can register its own.

Two things are worth knowing before you rely on it:

- **A passkey is tied to the hostname you created it on.** One registered at `https://yourdomain.com` will not be offered at `https://admin.yourdomain.com` or at `http://192.168.1.50:3500`. Register a separate passkey for each address you actually sign in from; the Settings list shows which host each one belongs to.
- **Passkeys need HTTPS, or localhost.** This is a browser rule, not a Hoster one — WebAuthn is unavailable in a non-secure context. On a LAN-only install reached over plain HTTP, the Settings card says so and the option is hidden.

Your password (and TOTP, if enabled) stays active the whole time, so losing the device that holds a passkey never locks you out. Adding or removing a passkey re-checks your password, so a hijacked session cannot quietly enroll one.

### 11. Add More Administrators and Site Users

Hoster has two kinds of accounts, both managed under **Settings → Users** (administrators only):

- **Administrators** see and control everything: every site, Settings, users, MCP/OAuth, backups. There can be as many as you like, and the last one can never be demoted or deleted.
- **Site users** sign in the same way but see the full admin panel for their assigned sites only. They can upload and manage files, snapshot and roll back versions, edit site settings, and read that site's analytics — but cannot create or delete sites, and never see the platform-wide Settings tabs.

To add an account, enter a username and a password — or click **Generate** for a random 16-character one — tick **Administrator** if it should be one (you'll be asked for *your* password to confirm), or pick the sites a site user may manage. Leave **Require a new password at first sign-in** ticked to make the password temporary: the account can do nothing but choose its own password until it has (in the admin panel, or on a repository's own page). Once the account exists, a pop-up shows the sign-in address, username, and password with copy buttons, so you can pass them on by email, chat, or whatever you like; the password is not shown again after that. **Reset password** on an existing account works the same way (generate or type, temporary or not, then the same pop-up). From the same panel you can also promote or demote accounts, reassign sites, delete accounts, and — for someone who has lost their phone or security key — disable their 2FA or remove their passkeys so they can sign in again. Every account manages its own password, 2FA, and passkeys under **Settings → Account**.

Anything that touches an administrator account asks for your own password again, so a briefly hijacked session can't quietly take over a peer. All of these actions are written to the audit log with the acting username.

> **Upgrading from an earlier release?** Older versions had a single admin who signed in with a blank username. On first start of v1.5+, that identity becomes an ordinary administrator account named **`admin`** (or `platform-admin` if a site user already had that name), keeping its password, 2FA, passkeys, and even its open sessions. Sign in with that username from now on; the startup log names the account it created.

## Deploying Sites

![Sites](assets/sites.jpg)

1. Go to `https://yourdomain.com/_admin`
2. Click **Deploy Site**
3. Enter a slug (e.g., `my-app`) — this becomes the URL path
4. Upload a ZIP file containing your site files
5. Optionally add a **version label** and **release notes** describing what's in this deploy
6. Your site is live at `https://yourdomain.com/my-app/`

### Updating a Site

Click **Update** on a site card, upload a new ZIP. This creates a new version while keeping previous versions available for rollback.

From a shell on the host, the same deploy works without signing in:

```bash
sudo -u <service-user> /path/to/hoster deploy <slug> /absolute/path/to/site.zip [--label "..."] [--notes "..."] [--yes] [--dry-run]
```

It only updates existing web sites (it never creates one), must run as the account that owns `data/hoster.db` (never root), checks the ZIP (a real file with a ZIP signature, under 500 MB, containing an `index.html` or `index.htm`, and enough free disk space) and asks for confirmation. When there's no terminal, `--yes` is required. Each run is recorded in the audit log as `site_updated_cli` with the OS user and the ZIP's SHA-256. When running from source, set `HOSTER_HOME`.

For piecemeal edits to an existing version, use **Upload File** instead — the modal accepts one or more files at once and supports dropping entire folders (directory structure is preserved). Use the **Destination Path** field as an optional prefix to place the dropped files into a subdirectory.

### SPA (Single Page App) Support

Hoster automatically detects Angular, React, and Vue builds:

- **Root directory detection** — Hoster recursively searches for the shallowest directory containing `index.html` (or `index.htm`), handling nested structures like `dashboard_pwa/browser/` automatically. Well-known directories (`browser/`, `dist/`, `build/`, `public/`, `out/`, `www/`) are preferred. The root directory is re-detected on each deploy, so changing your build output structure between versions just works.
- **Base href rewriting** — `<base href="/">` is automatically rewritten to `<base href="/your-slug/">` so asset paths work correctly under a subpath
- **Index documents** — a folder URL serves its `index.html`, or `index.htm` when there's no `index.html`; extensionless URLs try `.html` then `.htm`
- **SPA routing** — enable SPA mode in site Settings to serve `index.html` (or `index.htm`) for all unmatched routes (required for client-side routing)

You can adjust these settings per site via the **Settings** button on each site card.

### Creating a Blank Site

For AI-driven authoring workflows, you can create an empty site without uploading a ZIP:

1. Go to **Sites** in the admin panel
2. Click **New Blank Site**
3. Enter a slug and optional display name — the site is created with a placeholder `index.html`
4. Open **Settings** on the new site and enable **MCP Access** so AI tools can populate it

Blank sites work exactly like deployed sites: they version, snapshot, and can be rolled back. The first MCP write replaces the placeholder.

### Version Snapshots

Every deploy creates a version, but you can also snapshot the current working state at any time — useful for marking checkpoints during AI editing sessions:

1. Open **Versions** on a site card
2. Optionally enter a label (e.g. "first draft", "after hero redesign") and release notes
3. Click **Snapshot Current**

The current version is frozen under that label and a new mutable copy is forked for further edits. You can roll back to any snapshot from the same Versions dialog.

### Release Notes

Every version can carry a short label (up to 120 characters) and free-text release notes (up to 2000 characters). Add them when you deploy a ZIP, when you snapshot, or from an AI tool via the MCP `commit_version` tool's `notes` argument — and edit or clear them any time with **Edit notes** in the Versions dialog. Notes are shown to every admin who can see the site, so they're the place to record *why* a version exists ("hotfix for the broken contact form", "client-approved copy") before you roll forward or back.

### Managing Files

Click **Files** on a site card (or in the Site Explorer) to open the file manager for the site's current working version. It lists every file and folder under the served content directory — the same paths the upload dialog and the MCP tools use — and lets you:

- **Upload** files or whole folders (drag-and-drop or picker), preserving structure
- **New folder** — create an empty directory
- **Rename / move** a file or folder to any path; destination folders are created as needed, and you'll be asked before an existing file is replaced (folders are never replaced)
- **Duplicate** a file or an entire folder tree
- **Delete** one item from its row, or tick several (or **select all** of a filtered view) and delete them together — folders are removed recursively

Every change is made to the working version only, is audit-logged with your username, and honors the site's **Auto-snapshot before edits** setting: the first change to an untouched version freezes it first, so there is always a rollback point. With auto-snapshot off, a delete is permanent unless you have a snapshot or a backup — the confirmation dialog tells you which case you're in.

### Protected Paths (Access Codes)

Site Settings → **Protection** puts a code in front of the whole site (`/`) or a folder (`/members/`, `/docs/drafts/`). Each protected path takes any number of codes, each with a friendly name (for example "Board members" or "Contractor – Acme"). Codes are 6–64 letters or digits, aren't case-sensitive, and can be generated for you.

- A visitor without a pass sees a small "enter your access code" page (non-page files such as images get a plain 401). A correct code sets a signed, HttpOnly cookie on that browser for the length you picked (1 day to 1 year).
- Every request made under a code is logged with its name — look for the 🔑 chip on the Logs page. Each code also shows how many times it was used and when it was last seen.
- Editing a code's value, deleting it, or removing the rule signs out everyone who used it, immediately. Turning a rule off opens the path without losing its codes.
- When paths nest, the most specific one wins: a `/members/board/` rule needs its own code even when `/members/` is also protected.
- Ten wrong codes from one IP in 15 minutes pauses attempts from it.
- Protected responses are sent `Cache-Control: private` and `X-Robots-Tag: noindex`, so Cloudflare never caches them for other visitors and search engines don't index them. Link previews won't show protected pages.
- Codes are stored so admins can look them up again — this is simple access control for sharing, not account security. Repository sites use their own sign-in instead.
- Protecting a folder whose files were already public? Purge that path in Cloudflare too — copies it cached earlier don't expire on their own.
- Sites served at `/<slug>/` share one browser origin with each other, so a script on one of them can read another's unlocked pages. Give sites you don't fully trust their own custom domain, and give the admin panel its own hostname (see **Admin Hostname** above).

### Bot Protection

Settings → Security → **Bot Protection** holds three defenses, all counted in memory so normal requests never wait on the database:

- **Trap scanner paths** (on by default). Requests for well-known secret and admin paths — `.env*`, `.git/`, `.aws/`, `wp-admin`, `wp-login.php`, `xmlrpc.php`, any `.php`/`.asp(x)`/`.ashx`/`.jsp`, `phpmyadmin`, `secrets.yml`, `docker-compose.yml`, `*.sql`/`*.bak`, and so on — get an immediate bare 404 without touching the disk or the SPA fallback. Three in an hour (configurable) blocks the IP for 24 hours. A site that really ships one of those files still has it served.
- **Limit not-found requests** (on by default). 30 page 404s in 5 minutes blocks an IP for an hour. Missing scripts, styles, and fonts aren't counted, and search and link-preview crawlers (Google, Bing, Facebook, X, Slack, LinkedIn, Discord, WhatsApp, …) are exempt.
- **Rate-limit each IP** (off by default). Answers 429 above a per-minute ceiling without blocking.

Safety rails: the admin panel, MCP, and OAuth are never blocked or limited; allow-listed IPs and any IP with a live administrator session are never blocked; every block records its reason. The Logs page tags shield actions (**Probe**, **Blocked**, **Rate-limited**, **AI bot**, **Geo**), filters to them with **Shield actions**, and has a **Block** link on each row.

Each site's Settings → Access tab also has **Refuse AI crawlers**: GPTBot, ClaudeBot, CCBot, PerplexityBot, Bytespider, and similar get a 403 on that site.

Behind Cloudflare, adding a free WAF custom rule for the obvious probes (URI path contains `/.env`, `/.git`, or `wp-`) stops them before they reach Hoster at all.

### Site Aliases

You can create aliases so a site is reachable at multiple URL paths. For example, if your site is deployed at `/ekg`, you can add an alias so it's also accessible at `/ecg`.

1. Go to **Sites** in the admin panel
2. Click **Settings** on the site card
3. In the **Aliases** section, type the alias slug and click **Add Alias**

Aliases share the same content, versions, and settings as the original site. They appear on the site card alongside the primary slug.

### Changing a Site's Slug

An administrator can rename a site's slug — its URL path, folder, and MCP identity — under **Settings → Aliases → Slug**. Every reference moves with it: versions, path and host aliases, site-user grants, MCP and OAuth tokens, delegates, protected paths, analytics history, collection cards, groups, and the default landing page.

- **Keep the old URL working** (on by default) leaves the old slug behind as a path alias, so existing links and bookmarks don't break. Remove that alias later if you want the old slug free again.
- **Collisions are refused**: the new slug can't be another site's slug, another site's alias, a reserved word (`blank`, `repair`, `repository`, `collection`), or the name of any folder already in the sites directory. Renaming onto one of the site's *own* aliases is allowed — the alias is consumed.
- Visitors unlocked by an access code get a cookie scoped to the old path, so on the new URL they enter their code once more.

### Site Groups

With many sites, groups give the **Sites** page one-click filter buttons. Click **Manage groups** (or **+ Create a group**) above the site cards to add groups and tick their sites; or tick groups for one site under its **Settings → General**. A site can be in any number of groups, and pinned sites still sort to the top within each group.

Creating a site, repository or collection while a group is selected adds it to that group, so it appears in the list you're looking at. Redeploying an existing site doesn't change its groups.

The selected group is remembered per account on the server, so it survives sign-out and follows you to another browser. Groups are shared by every administrator and only administrators can edit them; a site user sees each group narrowed to the sites assigned to them (groups with none of their sites are hidden).

### Default Landing Page

By default, visiting the root of your Hoster hostname (`https://yourdomain.com/`) redirects to the admin sign-in. If you'd rather greet visitors with one of your sites — or send them somewhere else entirely — set a default landing page:

1. Go to **Settings → Landing Page** (administrators only)
2. Choose **A hosted site** and pick the site, or **An external URL** and enter any `http(s)` address
3. Click **Save**

The root then 302-redirects to `/<slug>/` (query strings are carried along) or to the URL. Custom domains mapped with host aliases are unaffected — they already serve their site at the domain root.

When the landing page is a hosted site, a slim **admin footer bar** is added over the bottom of that site's pages on the canonical hostname, linking to `/_admin` so you can still find the panel once the root no longer points at it. Visitors can dismiss it for the page view, and you can turn it off with the checkbox on the same settings tab. The bar is never injected on host-aliased (custom domain) requests, where the admin panel is not reachable anyway. Deleting the default site resets the landing page to the admin sign-in.

### Admin Hostname (recommended)

*Why this matters, and what else to do: see [Hosting content from people you don't fully trust](#hosting-content-from-people-you-dont-fully-trust).*

Sites served at `/<slug>/` share one browser origin with everything else on their hostname. If the admin panel lives on that hostname too, a script on **any** of those sites can call the admin API as a signed-in administrator. Browser cookie and CSRF protections can't stop same-origin script. So anyone who can put a file on a site (a site user, an MCP delegate, an AI tool) could take over an administrator who visits that site while signed in.

Give the admin panel its own hostname to close that off:

1. Point a new name at this server, the same way your current one is. For example, add a proxied Cloudflare DNS record for `admin.example.com`, or a tunnel ingress rule, next to `hoster.example.com`.
2. In Settings → Security → **Admin Hostname**, enter `admin.example.com`, check that **Sites hostname** shows the address your `/<slug>/` sites use, enter your password, and choose **Check and switch**. Hoster fetches the new hostname through DNS to confirm it reaches this installation before changing anything.
3. Sign in again on the new hostname. Passkeys belong to the hostname they were created on, so sign in with your password (and 2FA) the first time, then register a passkey there.

Afterwards:

- The admin panel, its API, and the OAuth consent screen are served only on the admin hostname. Elsewhere `/_admin` redirects there and the API answers 404.
- The admin hostname serves no sites; site paths redirect to the sites hostname.
- MCP endpoints, OAuth token/registration/revocation, and OAuth discovery keep working on every hostname, so **existing MCP connectors and OAuth grants carry on unchanged**. New authorizations show the consent screen on the admin hostname.
- `localhost` / `127.0.0.1` always reach the admin panel. That's how the deploy and update scripts check the running version, and it's your way in through an SSH tunnel (`ssh -L 3500:localhost:3500 you@server`, then open `http://localhost:3500/_admin`).
- To undo it from the server shell, run `hoster admin-host --clear` and then `sudo systemctl restart hoster`. `hoster admin-host` shows the current setting.

Custom domains (host aliases) were already separate origins and never serve the admin panel.

Whether or not you set an admin hostname, the admin panel asks for your password before anything that would create lasting access: creating an MCP token, an MCP delegate, or any account; granting someone additional sites; or setting a site user's password or removing their 2FA/passkeys. So a hijacked session can't set up a way back in for later.

### Host Aliases (Custom Domains)

Map a custom domain to a site so visitors hit it at the domain root instead of under a path prefix. For example, if your site lives at `/spryly` on the canonical hostname, you can add `spryly.com` as a host alias and requests to `https://spryly.com/about` will serve the same content as `https://yourdomain.com/spryly/about`.

This is the right choice when:

- You own a vanity domain you want pointed at one specific site
- You want clean URLs without the `/<slug>/` prefix
- You're consolidating projects from other hosts onto Hoster while preserving their domains

#### 1. Add the host alias in Hoster

1. Go to **Sites → Settings** on the site card
2. In the **Host Aliases** section, enter the domain (e.g. `spryly.com`) and click **Add Host**
3. The host appears in the site card listing as `host: spryly.com`

You can add multiple hosts to the same site (for example, both `spryly.com` and `www.spryly.com`).

#### 2. Point DNS to your tunnel

Route the new hostname through the same Cloudflare Tunnel:

```bash
cloudflared tunnel route dns hoster spryly.com
```

This creates a CNAME record on Cloudflare pointing `spryly.com` to your tunnel.

> If `spryly.com` is hosted on a DNS provider other than Cloudflare, you'll first need to add it as a Cloudflare site (free tier works) so Cloudflare can issue the CNAME and provision SSL.

#### 3. Add an ingress rule to your tunnel config

Edit `/etc/cloudflared/config.yml` and add an entry for the new hostname pointing at the same Hoster port:

```yaml
ingress:
  - hostname: spryly.com
    service: http://localhost:3500
  - hostname: www.spryly.com
    service: http://localhost:3500
  - hostname: yourdomain.com           # canonical Hoster hostname
    service: http://localhost:3500
  - service: http_status:404
```

Then reload cloudflared:

```bash
sudo systemctl restart cloudflared
```

That's it — `https://spryly.com/` now serves the site you mapped, with Cloudflare-provisioned SSL.

#### Behavior

- **Path preservation** — `spryly.com/foo/bar` serves the same content as `/spryly/foo/bar` on the canonical hostname; the slug is no longer in the URL
- **Base href** — `<base href="/">` is left as-is on host-aliased requests (instead of being rewritten to `<base href="/spryly/">`), so relative asset paths in HTML resolve at the domain root
- **Admin/MCP/OAuth are canonical-only** — `spryly.com/_admin`, `spryly.com/_mcp`, `spryly.com/oauth/*`, and `spryly.com/.well-known/oauth-*` all return 404. Those surfaces only respond on your canonical Hoster hostname so a custom domain never accidentally exposes them.
- **Path aliases still work** — if the target site has a path alias (e.g. `/spryly` aliases to `/spryly-v2`), host alias resolution runs through the path alias too.

## MCP (Model Context Protocol) Support

Hoster includes a built-in MCP server that turns AI tools like Claude Code, Cursor, Claude.ai, and other MCP-compatible clients into full content managers for your hosted sites. Beyond reading and writing files, the tool surface covers renaming/moving files, server-side image resizing and format conversion, importing media from public URLs, driving the optional CMS, and snapshotting versions — enough for an agent to build and maintain a complex, multi-page site without a build step or a local checkout.

Two transports are supported:

- **Static bearer tokens** at `https://yourdomain.com/_mcp` — for CLI tools (Claude Code, Cursor) that don't need an interactive login. The admin issues a token and pastes it into the tool's config.
- **OAuth 2.1** at `https://yourdomain.com/_mcp/<slug>` — for chat clients (Claude.ai, ChatGPT) that auto-discover the auth server and walk the admin through a consent flow. Each MCP-enabled site is its own OAuth-protected resource with per-site scopes.

Static and OAuth tokens coexist; you can use both at the same time.

### Enabling MCP for a Site

1. Go to **Sites** in the admin panel
2. Click **Settings** on a site card
3. Check **MCP Access** (optionally enable **Read Only** to block writes)

### Generating an Access Token

1. Go to **Settings** → **MCP Access Tokens**
2. Enter a label, choose a scope (all sites or a specific site), and set an expiration
3. Click **Generate** — the token is shown once, so copy it immediately
4. Click **Copy Config** to get the full JSON config ready to paste into your AI tool

### Connecting Your AI Tool

When you generate a token, Hoster provides ready-to-copy config using the token's label as the server name. For example, a token labeled "My Project" produces:

**Claude Code (CLI):**

```bash
claude mcp add --transport http my-project https://yourdomain.com/_mcp \
  --header "Authorization: Bearer <your-token>"
```

By default the server is registered for the current project only. Pick **All projects for this user** in the setup dialog (or pass `--scope user` manually) to make the server available across every project on this machine — useful when you want one Hoster connection wherever you happen to be working:

```bash
claude mcp add --transport http --scope user my-project https://yourdomain.com/_mcp \
  --header "Authorization: Bearer <your-token>"
```

**JSON config** (Claude Code `settings.json`, Cursor, etc.):

```json
{
  "mcpServers": {
    "my-project": {
      "type": "http",
      "url": "https://yourdomain.com/_mcp",
      "headers": {
        "Authorization": "Bearer <your-token>"
      }
    }
  }
}
```

The server name is derived from the token label, so each token gets a distinct, recognizable name in your AI tool's config.

### Connecting a Chat Client (OAuth)

For chat clients that don't accept a static bearer token — Claude.ai web and desktop, ChatGPT custom connectors, etc. — Hoster speaks OAuth 2.1 with the MCP authorization profile.

Each MCP-enabled site is its own connector at `https://yourdomain.com/_mcp/<slug>`. To connect:

1. Go to **Settings → OAuth Connections** in Hoster admin and click **Copy** next to the site you want to connect.
2. In your chat client, choose "Add MCP server" (or equivalent) and paste the URL.
3. The client auto-registers itself, then redirects you to Hoster's consent screen showing the client's name, the target site, and the requested scopes (`read`, `write`, `commit`).
4. Type your admin password (and 2FA code if enabled) and click **Authorize**.
5. The client receives a token and is connected.

The active connection appears in **Settings → OAuth Connections**, where you can revoke it at any time. Revocation is instant — the next request from that client will fail.

### Sharing a Site with a Collaborator (Site Delegates)

If you want to give a friend or client AI access to one site without sharing your admin password, mint a **site delegate** — a per-site password that authorizes the OAuth consent screen for that one site only. Delegates can never reach `/_admin`, never touch other sites, and can be revoked instantly.

1. Open **Site Settings** on the site you want to share.
2. Under **Site Delegates**, enter a label (e.g. `joe` or `acme-client`), choose a password, and pick an expiry. Click **Add**.
3. Hoster shows a copy-pasteable instruction block. Send it to your collaborator — it includes the connector URL, the delegate name, and the password.
4. Your collaborator pastes the connector URL into their chat client. When they hit the consent screen, they enter the delegate name and password instead of leaving the delegate field empty.
5. Each authorization creates an entry in **Settings → OAuth Connections** tagged `delegate <name>` — you can see at a glance which connections came through delegates and revoke any of them.

Deleting a delegate stops new authorizations but leaves any tokens already issued in place until they expire (typically within an hour for access tokens; up to 30 days for refresh). To kill an active connection immediately, revoke it from **Settings → OAuth Connections**.

#### OAuth Scopes

| Scope | Tools |
|---|---|
| `read` | `list_files`, `read_file`, `list_versions` |
| `write` | `write_file`, `write_media_file`, `delete_file` |
| `commit` | `commit_version` |

The chat client requests scopes during the authorize flow; the admin sees them on the consent screen and can decline. Sites configured as **Read Only** silently reduce any granted scopes to `read`.

#### Endpoints

For client implementers:

| URL | Purpose |
|---|---|
| `/.well-known/oauth-authorization-server` | RFC 8414 AS metadata |
| `/.well-known/oauth-protected-resource/_mcp/<slug>` | RFC 9728 resource metadata |
| `/oauth/register` | RFC 7591 Dynamic Client Registration |
| `/oauth/authorize` | Authorization endpoint (PKCE-only) |
| `/oauth/token` | Token endpoint (`authorization_code`, `refresh_token`) |
| `/oauth/revoke` | RFC 7009 token revocation |

Tokens are short-lived (1 hour access, 30-day rotating refresh) and bound to a single site via the `resource` parameter (RFC 8707).

### Available MCP Tools

| Tool | Description |
|------|-------------|
| `list_sites` | List all MCP-enabled sites (now reports `cms_enabled` per site) |
| `list_files` | List all files in a site's current deployment |
| `read_file` | Read a file (text or base64 for binary) |
| `write_file` | Write/overwrite a text file (blocked in read-only mode) |
| `write_media_file` | Write/overwrite an image, vector, or audio/video file (JPEG, PNG, GIF, SVG, MP3, MP4) via base64, with format validation and chunked-upload support up to 100 MB |
| `fetch_remote_media` | Import a media file directly from a public URL (no base64 round-trip). Server fetches the bytes, enforces SSRF defenses, and validates against the destination's expected format |
| `resize_image` | Resize, re-encode, and/or recompress a PNG or JPEG already in the site, writing the result back (blocked in read-only mode) |
| `rename_file` | Rename or move a file within a site, across folders, creating destination directories as needed (blocked in read-only mode) |
| `delete_file` | Delete a file (blocked in read-only mode) |
| `list_versions` | List all snapshot versions of a site with labels, release notes, sizes, and modified flags |
| `commit_version` | Freeze the current working state as a labeled snapshot (with optional release `notes`) and fork a new mutable copy |

### Media File Uploads

`write_media_file` accepts base64-encoded image, vector, and audio/video content and enforces two layers of validation:

- **Extension allowlist** — only `.jpg`, `.jpeg`, `.png`, `.gif`, `.svg`, `.mp3`, `.mp4` are accepted
- **Content validation**:
  - Binary formats — first chunk must contain a valid magic-byte header (e.g. a `.png` path requires a real PNG header on disk)
  - SVG — must contain a valid `<svg>` root element and may not include `<script>`, `<foreignObject>`, `javascript:` URLs, or inline event handlers (`on*=`), so an agent can't drop in a vector that executes code when a visitor views it directly

For binary formats larger than ~7 MB raw, the tool supports **chunked uploads**: the first call with `append: false` creates and validates the file, and subsequent calls with `append: true` extend it. Per-call payload is limited to 10 MB of base64; total file size is limited to 100 MB. SVG must be uploaded in a single call so the full document is in front of the validator.

### Importing Remote Media

`fetch_remote_media` lets an agent ask Hoster to download an image, vector, or media file from a public URL and write it directly into a site. Useful when building or updating a site that needs assets from a CDN, icon library, or stock-photo site — the bytes never round-trip through chat.

The server does the fetch and applies layered SSRF defenses:

- **Scheme**: only `http:` and `https:`
- **Port**: only 80 and 443
- **DNS**: every resolved `A`/`AAAA` record must be a public unicast address — rejects RFC1918, loopback (127/8, ::1), CGNAT (100.64/10), link-local (169.254/16, fe80::/10, including cloud metadata IPs), multicast, ULA, and documentation ranges
- **Redirects**: followed manually with a max of 5 hops, every hop re-validated
- **Time**: 15 s per request, 30 s total
- **Size**: 50 MB cap, enforced both via `Content-Length` pre-flight and stream-counting (aborts mid-stream if a server lies)
- **Format**: the downloaded bytes must match the destination extension's validator — the same magic-byte / SVG-script check as `write_media_file`

The tool returns the destination path, bytes written, final URL after redirects, content type, and whether a file was replaced. Blocked when the site is read-only.

### Resizing & Re-encoding Images

`resize_image` lets an agent shrink and convert raster images **server-side**, so a freshly imported 4 MB hero PNG doesn't ship to visitors at full size. It works on `.png`, `.jpg`, and `.jpeg` sources and can do any combination of:

- **Scale down** — pass `width` and/or `height` (treated as max bounds, aspect ratio preserved, never upscaled) or `scale` (a `0–1` fraction)
- **Convert format** — set `output` to a path with a different extension; PNG→JPEG flattens transparency onto a `background` color (default white), JPEG→PNG is lossless
- **Recompress** — for JPEG output, lower `quality` (`1–100`, default 80) for a smaller, lossier file; PNG output is always lossless

Omit `output` to overwrite the source in place. The result is size-checked against the 100 MB limit and the tool returns the original vs. output byte counts and final dimensions. Image processing uses the pure-JS [jimp](https://github.com/jimp-dev/jimp) library, so it runs inside the single cross-compiled binary with no native dependencies.

### Renaming & Moving Files

`rename_file` renames or moves a file within a site in one call — including across folders (e.g. `draft.html` → `archive/draft.html`), creating destination directories as needed. It refuses to clobber an existing file unless `replace: true`, and only operates on files, not directories. Both source and destination paths are validated against the same path-traversal guard as every other file tool.

### Auto-snapshot Before AI Edits

Enable **Auto-snapshot before AI edits** in a site's Settings to automatically freeze the current version the first time MCP writes to it. The pre-AI state is preserved as a labeled snapshot you can roll back to, and the mutable copy gets a `mcp_modified` badge in the Versions dialog so you can see at a glance which versions were touched by an AI session.

Combine with manual `commit_version` calls mid-session for finer-grained checkpoints.

Tokens can be scoped to a single site, set to expire, and revoked at any time. All MCP activity is logged in the **MCP Activity Log** in Settings.

![MCP Activity Log](assets/mcp.jpg)

## CMS (Optional, Per-Site)

Hoster includes an optional **JSON-driven content system** that any site can opt into. There's no build step: posts are JSON files, the rendering library is vanilla JS, and editing a JSON file = publishing. Designed so AI tools can author content via MCP without any framework knowledge.

### Enabling It

1. Open **Site Settings** on the site you want to add a blog to
2. Switch to the **CMS** tab and tick **CMS**
3. Click **Save**

Hoster scaffolds a `.cms/` directory inside the site:

```
.cms/
├── VERSION                 — scaffold layout version
├── templates/
│   ├── list.html           — listing page (visited at /<slug>/.cms/templates/list.html)
│   └── story.html          — single-post page (?slug=... + optional ?preview=1)
└── content/
    ├── index.json          — master post list (metadata only — no bodies)
    ├── categories.json     — category definitions
    └── posts/
        └── welcome.json    — sample post (metadata + body)
```

Existing templates and content are preserved on re-init, so you can customize freely.

### The Shared Library

The JS + default CSS live globally at `/_cms/cms.js` and `/_cms/cms.css`, stored in SQLite and shared by every CMS-enabled site. This works on canonical, host-aliased, and path-routed hosts identically.

Edit them once under **Settings → CMS Library** and every CMS-enabled site picks up the change on the next request (clients revalidate via ETag). "Reset to bundled defaults" reverts to whatever shipped with your current Hoster binary.

### Authoring Posts

Post files are flat JSON with a markdown (or HTML) body:

```json
{
  "slug": "my-post",
  "title": "My Post",
  "excerpt": "Short summary shown in listings.",
  "publishedAt": "2026-05-12T09:00:00Z",
  "updatedAt": "2026-05-12T09:00:00Z",
  "categories": ["announcements"],
  "tags": ["intro"],
  "author": "Name",
  "coverImage": null,
  "draft": false,
  "body": { "format": "markdown", "content": "# Heading\n\nBody…" },
  "seo": { "metaDescription": null, "ogImage": null }
}
```

Adding a post is two writes: the new `posts/<slug>.json` plus a matching metadata entry spliced into `index.json` (the index never carries body content).

When MCP connects to a CMS-enabled site, the `initialize` response includes the full schema and the read-mutate-write-index pattern as context — so any agent that opens the connection gets briefed automatically and doesn't need to be told the layout.

### Drafts

Set `"draft": true` in both the post file and its index entry. Drafts are hidden from listings and single-post views by default. Append `?preview=1` to any CMS URL to reveal them; drafts render with a `cms-draft` CSS class and a visible badge.

### Styling

All custom elements render into the light DOM with documented `.cms-*` class names (`.cms-title`, `.cms-meta`, `.cms-body`, `.cms-card`, `.cms-draft`, etc.). Your site's regular CSS targets them directly — no shadow DOM, no overrides needed.

## Configuration Backup & Restore

Hoster can save its entire configuration — settings, sites, and file data — to a single `.hoster` file for backup or device migration.

### Saving a Backup

1. Go to **Settings** → **Configuration Backup**
2. Optionally enter a password to encrypt the backup
3. Choose whether to include all site versions or just the current version of each site (default)
4. Click **Save Configuration** — the file downloads to your browser

### Loading a Backup

1. In the same section, drop or select a `.hoster` file
2. Enter the password if the backup was encrypted
3. Click **Load Configuration** — a confirmation dialog shows what's in the backup
4. Click **Replace Everything** to proceed

Loading a backup replaces all settings, sites, and data. Sessions are cleared, so you'll be redirected to log in with the restored password.

After restore, Hoster automatically walks every restored site and rebuilds its `_current` symlink from the recorded active version. The restore-success summary reports how many symlinks were rebuilt and lists any sites whose version directory is missing as warnings — so you see broken sites immediately instead of discovering them by clicking through later. The same rebuild also runs at server startup (self-heal) and is exposed as a **Repair All Sites** button under Settings → Repair Sites for manual triggering.

Sites whose on-disk state doesn't match the database appear in the admin UI with a red **Broken** badge, with a tooltip showing the specific problem (missing version directory, missing `_current` symlink, `_current` pointing at the wrong version, or no current version recorded).

### What's Included

| Data | Included |
|------|----------|
| All accounts (administrators and site users): usernames, password hashes, TOTP secrets, recovery codes, site assignments | Yes |
| Registered passkeys (public keys) | Yes |
| Version labels and release notes | Yes |
| Country restrictions, auto-block config | Yes |
| All sites (files, versions, aliases) | Yes (current version only by default) |
| Site groups and each account's selected group | Yes |
| MCP tokens (hashed), blocked IPs | Yes |
| Repository API keys (hashed) and their share-idempotency records | Yes |
| Sessions, login attempts, analytics logs | No |

### File Format

The `.hoster` file is a standard ZIP archive containing a `manifest.json`, `database.json`, and the `sites/` directory. When a password is provided, the entire ZIP is encrypted with AES-256-GCM using a PBKDF2-derived key (100,000 iterations, SHA-256).

## Upgrading Hoster

On your build machine:

```bash
cd hoster
git pull

# Pi or ARM VPS:
bash build-pi.sh
scp hoster-arm64.sh youruser@yourhost:~/
ssh youruser@yourhost 'bash ~/hoster-arm64.sh && sudo systemctl restart hoster'

# x86_64 VPS (DigitalOcean default droplets, most cloud providers):
ARCH=x64 bash build-pi.sh
scp hoster-x64.sh youruser@yourhost:~/
ssh youruser@yourhost 'bash ~/hoster-x64.sh && sudo systemctl restart hoster'
```

Your data (accounts, sites, analytics) is preserved across upgrades. The startup self-heal also rebuilds any missing `_current` symlinks automatically — so even if a previous upgrade or restore left sites in a half-broken state, restarting picks them up.

**Upgrading to v1.5 or later from an earlier release:** the single blank-username admin becomes a real account named `admin` on first start (see [Add More Administrators and Site Users](#11-add-more-administrators-and-site-users)). Sign in with username `admin` and your existing password; 2FA and passkeys carry over.

## Verifying Your Setup

```bash
# If using Cloudflare Tunnel, check it's connected:
sudo systemctl status cloudflared

# Check hoster is running:
sudo systemctl status hoster
curl -s http://localhost:3500/_admin/api/version

# Check from the internet:
curl -s https://yourdomain.com/_admin/api/version
```

## Project Structure

```
hoster/
├── admin/              # Admin panel (HTML/CSS/JS)
│   ├── index.html
│   ├── style.css
│   └── app.js
├── src/                # Server source (TypeScript)
│   ├── index.ts        # Entry point
│   ├── server.ts       # HTTP server & routing
│   ├── auth.ts         # Accounts (admins + site users), sessions, TOTP
│   ├── webauthn.ts     # Passkeys (per account)
│   ├── admin-api.ts    # Admin REST API (incl. file manager, users, version notes)
│   ├── countries.ts    # ISO 3166-1 list + allow-list validation
│   ├── analytics.ts    # Request logging & dashboard queries
│   ├── sites.ts        # Site management & versioning
│   ├── backup.ts       # Configuration backup & restore
│   ├── mcp.ts          # MCP server & token management
│   ├── repo.ts         # Repository storage, versions, trash, share links
│   ├── repo-site.ts    # Repository page UI + its _repo/api
│   ├── api-v1.ts       # External repository API (/api/v1) and its keys
│   ├── db.ts           # SQLite database setup
│   └── setup.ts        # CLI password setup
├── deploy/
│   └── install.sh      # Pi installer template
├── scripts/
│   └── seed-api-demo.ts # Demo repository + API key for a dev install
├── API.md              # Repository API reference (/api/v1)
├── SECURITY-AUDIT.md   # Security reviews and their fixes
├── build-pi.sh         # Build script (ARM64 default; `ARCH=x64 bash build-pi.sh` for x86_64)
├── package.json
└── .gitignore
```

Runtime directories (created on the Pi, not in git):

```
~/hoster/
├── data/               # SQLite database
│   └── hoster.db
├── sites/              # Deployed sites
│   └── <slug>/
│       ├── <version>/  # Timestamped version directories
│       └── _current    # Symlink to active version
├── admin/              # Admin panel assets
└── hoster              # Compiled binary
```

## Security

Hoster is designed to be safe for public exposure. Since the source code is public, security relies on defense in depth rather than obscurity.

### Hosting content from people you don't fully trust

**Read this if anyone besides you can put files on your sites.** That includes site users, MCP delegates, AI tools with write access, and any third-party script your sites load.

**The risk.** A browser keeps pages apart by *origin*: scheme plus hostname plus port. Every site served at `https://hoster.example.com/<slug>/` shares one origin, and out of the box the admin panel at `https://hoster.example.com/_admin` shares it too. So a script on **any** of those sites can call the admin API using a signed-in administrator's session and read the answers. Cookie flags, CSRF tokens, Cloudflare Access, and Referer checks can't stop this, because to the browser the script *is* the admin panel. **No password is needed.** Anyone who can add a file to one site can take over an administrator who opens that site while signed in. They can deploy or delete sites, change settings, and read logs and access codes. For the same reason, sites on that hostname can read each other's pages, including pages you unlocked with an access code, and act inside a repository site you're signed in to.

**Who's affected.** Only sites served at `/<slug>/` on a shared hostname. A site on its own custom domain (host alias) is a separate origin and can't do any of this.

**To fully mitigate it:**

1. **Give the admin panel its own hostname** — see [Admin Hostname](#admin-hostname-recommended). This is the fix for administrator takeover. The admin panel and the OAuth consent screen then live on an origin that serves no hosted content, and your MCP connectors keep working.
2. **Put anything you don't fully trust on its own custom domain** — see [Host Aliases](#host-aliases-custom-domains). An admin hostname doesn't separate `/<slug>/` sites from *each other*. A site other people can edit should get its own domain, and so should a repository or a site with access-code-protected pages that must stay private from the other sites. That way it can't read them and they can't read it.
3. **Keep the origin reachable only through Cloudflare** (or your reverse proxy). Hoster trusts `cf-connecting-ip` / `X-Real-IP` for client IPs. If the server is reachable directly, those headers can be forged to dodge IP blocks and lockouts.
4. **Until step 1 is done,** use a separate browser profile for admin work, so pages you browse normally never carry an admin session.

**Already in place regardless of the steps above:** the admin panel asks for your password before anything that creates lasting access — a new account, MCP token, or MCP delegate; granting someone more sites; resetting a site user's password or removing their 2FA/passkeys. A hijacked session can do damage while it lasts, but it can't leave itself a way back in.

If you're the only person who ever puts files on your sites and they load no third-party scripts, the practical risk is low. Steps 1 and 3 are still worth doing. The full analysis is in `SECURITY-AUDIT.md`.

### Accounts & Roles

Since v1.5 there is no special, anonymous administrator. Every principal is a row in one `admin_users` table with an `is_admin` flag, and every login names an account. Design decisions and why:

- **Two roles, one code path.** Administrators see everything; site users see only their assigned sites. Authorization is decided once per request from the session's account, and every per-site route checks the slug against that account's grants. There is no "owner" tier — administrators are peers — so accountability comes from the audit log, which records the acting username on every entry.
- **The last administrator is protected.** It can be neither demoted nor deleted, enforced in the account module itself so the rule holds for every caller. Nobody can change their own role or delete their own account.
- **Step-up for anything that touches an administrator.** Creating an administrator, granting or revoking admin rights, resetting an administrator's password, disabling their 2FA or removing their passkeys, and deleting an administrator all require the acting admin's own password, rate-limited through the same lockout as login. Since v2.7 the same goes for anything else that creates lasting access: creating any account, MCP token, or MCP delegate; granting a user additional sites; and setting a site user's password or removing their 2FA/passkeys. A briefly hijacked admin session therefore cannot leave itself a way back in once the session ends. Revoking access and toggling "must change password" need no password.
- **No username enumeration.** A login for a username that doesn't exist still performs a full Argon2id verification against a random dummy hash, and the OAuth consent screen returns the same error for a wrong account password and a wrong delegate password.
- **Deleting an account is complete.** Its sessions, passkeys, pending 2FA tokens, and in-flight WebAuthn challenges go with it, and any session whose account has disappeared is rejected on its next request.
- **Per-account 2FA and passkeys.** TOTP secrets and recovery codes live on the account; a pending 2FA token is bound to the account (and IP) it was issued for, so one user's recovery code can never complete another user's login. A passkey credential carries its owner, so passkey sign-in never asks for a username and can never be redeemed for a different account.
- **Migration keeps you in.** The pre-v1.5 config-table admin is converted to an ordinary administrator on first start; its sessions and passkeys are re-parented rather than dropped.

Residual risk: login lockout is per source IP. A distributed attacker can spread guesses across accounts and addresses. Per-username lockout was deliberately not added because it would let anyone lock out a named administrator; the mitigation is strong passwords plus TOTP or a passkey on every administrator account.

### Authentication & Sessions

- Passwords hashed with **Argon2id** (memory-hard, GPU-resistant; memoryCost=64KB, timeCost=3)
- **Passkeys (WebAuthn)** — phishing-resistant passwordless sign-in. Discoverable credentials with user verification required, so a passkey is possession + biometric/PIN on its own; only public keys are stored. Credentials are bound to the RP ID (hostname) they were created on, challenges are single-use with a 5-minute TTL, and the signature counter is checked on every assertion to detect cloned authenticators. Enrolling or removing one requires the password.
- **TOTP two-factor authentication** — RFC 6238 compliant, compatible with all major authenticator apps
- 8 one-time **recovery codes** (SHA-256 hashed, constant-time comparison) for account recovery
- 256-bit cryptographically random session tokens with per-session **CSRF tokens**
- Session cookies are `HttpOnly`, `Secure`, `SameSite=Strict`
- Sessions bound to IP address — stolen tokens cannot be used from a different IP
- Login **rate-limited** to 5 attempts per 15 minutes per IP; 2FA verification separately rate-limited
- 24-hour session duration
- Password change requires current password verification
- **Audit logging** — login (password or passkey), password changes, 2FA enable/disable, passkey enrollment/removal, user management, file operations, version changes, settings changes, and site deletion are logged with IP, timestamp, and the acting username

### Passkeys (WebAuthn)

A passkey replaces the password + 2FA flow rather than adding to it. The private key never leaves the authenticator, so there is no shared secret to phish, reuse, leak, or keylog — the classes of attack that dominate real-world admin compromise.

Design decisions and why:

- **Discoverable credentials, user verification required.** Registration and every assertion demand `userVerification: "required"`, so a passkey is possession of the device *plus* a biometric or PIN. That's what makes it sound as a single-step login instead of a second factor. Requiring the resident key also lets the login screen offer the passkey before you type anything.
- **Only public keys are stored.** A dump of `webauthn_credentials` yields nothing an attacker can authenticate with.
- **Credentials are bound to their RP ID** — the hostname the browser was on when the passkey was created. Hoster answers on whatever hostnames your proxy sends it, so the RP ID is derived per-request from the `Origin` header and stored alongside the credential. A passkey registered at one host is neither offered nor accepted at another. Register one per address you sign in from.
- **Challenges are single-use, 5-minute, and origin-checked.** Replaying a captured assertion fails because the challenge is consumed on first use, and the origin the authenticator signed into `clientDataJSON` must match the one that issued the challenge.
- **Signature counters detect cloned authenticators.** Every assertion must report a counter above the stored value; a regression is refused.
- **Challenges are IP-bound when an IP is verifiable.** Deliberately weaker than the TOTP pending-token check, which rejects an unverifiable address outright. A pending 2FA token is a bearer credential — holding it plus a code gets you in — whereas completing a WebAuthn challenge additionally requires a signature from the private key. Treating an unknown address as fatal would break passkeys on every deployment not behind a proxy that sets `cf-connecting-ip` or `x-real-ip`, while buying nothing. Differing addresses are still refused.
- **Enrolling or removing a passkey re-checks the password**, matching the bar set by disabling 2FA. A hijacked session cannot quietly mint itself a durable second way in.
- **A passkey is never the only way in.** The password (and TOTP, if enabled) stays active. Losing the device that holds a passkey does not lock you out — which also matters because WebAuthn requires a secure context, so the LAN-over-plain-HTTP path can't use passkeys at all.

Failed passkey sign-ins feed the same per-IP lockout as password logins, and both enrollment and sign-in are written to the audit log.

### Network & Transport

- **No open ports** — all traffic enters through Cloudflare's encrypted tunnel
- Cloudflare provides DDoS protection, WAF, bot management, and IP reputation filtering at the edge
- Country-based access restriction (configurable, uses Cloudflare's `cf-ipcountry` header). The allow-list only accepts codes from the server's ISO 3166-1 table (plus Cloudflare's `XK`, `T1`, `XX`); an unknown code is rejected by name and the previous list is kept, so a typo can no longer produce a list that silently blocks every visitor
- **IP auto-blocking** — IPs exceeding a configurable number of blocked requests within a time window are automatically denied access. Threshold, window, and block duration are all configurable in Settings. Uses real client IPs from Cloudflare's `cf-connecting-ip` header, so it works correctly behind a tunnel.
- Proxy header trust validation — `cf-connecting-ip` only trusted when Cloudflare signal headers are present
- **Security headers, applied on every response.** First-party surfaces (the admin UI document *and* its static assets, the admin/OAuth/MCP APIs, and discovery endpoints) carry the full set: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Strict-Transport-Security`, `Permissions-Policy`, and a `Content-Security-Policy` of `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`. `X-Frame-Options: DENY` + `frame-ancestors 'none'` make the admin panel unframable (anti-clickjacking); `object-src 'none'` and `base-uri 'self'` blunt plugin and base-tag injection. (`script-src` retains `'unsafe-inline'` because the admin SPA renders action buttons with inline `onclick=` handlers; the planned hardening is to move those to delegated listeners and drop it.)
- **Hosted (customer) content gets a deliberately reduced set** — only `X-Content-Type-Options: nosniff` and `Referrer-Policy`. A restrictive CSP or `X-Frame-Options` is *not* imposed on customer sites (it would break inline scripts, third-party assets, and intentional embedding), and HSTS is left to the edge to avoid an `includeSubDomains` footgun on host-aliased custom domains.

### File Serving & Path Traversal

- All file paths validated with `resolve()` + a **strict containment check** to prevent directory traversal. Containment requires the resolved path to equal the site root or begin with `siteRoot + path.sep` — the trailing separator matters: a bare `startsWith(siteRoot)` would treat a sibling like `.../sites/blog-evil` as inside `.../sites/blog`, letting one slug read a prefix-sharing neighbor. (Not reachable over HTTP, since URLs normalize `..`, but the check is the last line of defense and is strict regardless of caller.)
- **Symlink resolution** — served files are verified via `realpathSync()` (with the same trailing-separator containment check) to ensure symlinks don't escape the site directory
- Admin static file paths are bounds-checked against the admin directory
- URL pathname normalization by the URL parser prevents encoded traversal (`%2e%2e`, etc.)

### Upload & Deployment

- Uploaded ZIPs are size-limited (500 MB max). The admin panel sends ZIPs over 32 MB in parts, so a proxy's per-request cap (100 MB on Cloudflare Free/Pro) doesn't block them
- ZIP files are extracted to a **staging directory**, validated, then moved to the final location — no unvalidated content is ever served
- All **symlinks are removed** before content is published
- Post-extraction verification ensures no files escaped the target directory (zip slip protection)
- Site slugs validated against strict regex (`[a-z0-9-]+`, no leading/trailing hyphens)
- Site aliases validated with the same rules; aliases cannot shadow existing site slugs or reserved prefixes
- `root_dir` setting validated at configuration time — rejects path traversal sequences

### File Management

The admin file manager can now delete, rename, copy, and create folders, which extends what an authenticated session can do from "add content" to "destroy content". The controls:

- **One containment helper for every operation.** Upload, delete, rename, copy, and mkdir all resolve paths through the same function: normalized relative path (no `..`, no NUL, leading slashes stripped), logical containment under the site's served content directory, and *realpath* containment for anything that already exists — including the leaf. A symlink inside a site that points outside it is refused for every operation, deletion included. Deploy already strips symlinks from uploaded ZIPs; this is the backstop.
- **No dereferencing.** Copies never follow symlinks and deletes never descend into a link's target.
- **Directories are never replaced.** Rename and copy will replace a *file* only when you explicitly confirm; a directory at the destination always aborts. A directory cannot be moved or copied into itself.
- **Batches validate before they act.** A bulk delete checks every path first; one bad path aborts the whole request before anything is removed.
- **Bounded.** Copies are capped at 500 MB (the ZIP deploy limit) so a single request can't fill the disk. Bulk deletes are capped at 5000 paths.
- **Rollback-aware.** Every operation honors the site's auto-snapshot setting exactly like MCP writes: the first change to an untouched working version freezes it first. Version statistics are recomputed after each change.
- **Audited.** Each operation is logged with the acting username, slug, and paths (truncated for very large batches).
- **Scoped.** Site users can manage files only on sites assigned to them; the same per-site gate that protects upload protects these routes.

Residual risk: with auto-snapshot off, deletion is permanent unless a snapshot or backup exists. The confirmation dialog says which case applies. Enable auto-snapshot on sites that people edit by hand.

### MCP Access

#### Static Tokens

- Bearer tokens are SHA-256 hashed before storage — raw tokens are never persisted
- Token validation uses **constant-time comparison** to prevent timing attacks
- Tokens can be scoped to a single site, given an expiration date, and revoked instantly
- File path traversal protection (same as static file serving) prevents escape from site directories
- Per-site **read-only mode** blocks write and delete operations
- All MCP tool calls are logged with token label, tool name, site, path, and success/failure
- Text writes (`write_file`) are capped at 10 MB per call
- Media writes (`write_media_file`) enforce an extension allowlist (JPEG, PNG, GIF, MP3, MP4) plus magic-byte verification on the first chunk, blocking disguised executables (`.exe` renamed to `.jpg`) before any bytes are written to disk
- Media uploads are capped at 10 MB per call (base64) and 100 MB total per file
- **Auto-snapshot** freezes the pre-AI working version on the first MCP write, preserving a rollback point if an AI session corrupts or defaces content
- The `X-Content-Type-Options: nosniff` header is set on all site responses, blocking MIME-sniffing attacks against uploaded polyglot media

#### Residual Risks of MCP Writes

MCP tokens are by design trusted credentials — anyone holding one can modify the sites they're scoped to. A few risk categories are worth understanding:

- **Disk-fill DoS** — there is no per-site storage quota. A compromised token can loop 100 MB media uploads to fill the Pi's disk. Monitor the host's free space and revoke suspicious tokens from the **MCP Activity Log**.
- **Domain reputation** — `write_media_file` restricts content types so the domain can't be used to host arbitrary executables, but a token holder can still upload objectionable media that would be served from your domain until removed.
- **Non-atomic chunked writes** — during a multi-chunk `write_media_file` upload, the target path contains a partial file that is served as-is. Visitors mid-upload see a corrupt asset. Use versioned paths or auto-snapshot if this matters for your workflow.
- **Append-phase polyglots** — a valid media header on chunk 1 followed by arbitrary bytes on subsequent chunks produces a polyglot file on disk. The `nosniff` header blocks browsers from executing this as script, and the file extension remains an allowlisted media type, but the bytes themselves are not re-validated after the first chunk.
- **Auto-snapshot scope** — auto-snapshot only fires on the **first** MCP write to a given working version. Further writes within the same session mutate the working copy; use `commit_version` to create additional checkpoints mid-session.

#### OAuth 2.1 Connections

OAuth-issued tokens stored alongside static tokens (same hashing, expiration, and audit-logging guarantees), with several added properties:

- **Audience binding** — OAuth tokens are bound to a single site at issue time and rejected if presented at a different `/_mcp/<slug>` URL. The `WWW-Authenticate` challenge on a 401 response includes a `resource_metadata` link per RFC 9728.
- **PKCE-only** authorization (S256). Plain `code_challenge_method` is not supported.
- **Single-use authorization codes** with a 60-second lifetime; replay returns `invalid_grant`. The code is claimed with an atomic `UPDATE ... WHERE consumed = 0` (checked via affected-row count), so two concurrent exchanges of the same code can never both mint tokens — the check-then-act race is closed at the database.
- **Refresh token rotation** — every refresh issues a new access + refresh pair and invalidates the previous one, so a leaked refresh token only works until the legitimate client next refreshes.
- **Per-tool scope enforcement** — `write_file`, `write_media_file`, and `delete_file` require the `write` scope; `commit_version` requires `commit`. Read-only sites silently downgrade any granted scopes to `read`.
- **Consent re-authentication** — every authorization requires either the admin password (and TOTP, if enabled) or a per-site delegate password. The consent flow does not rely on the admin session cookie surviving a cross-site redirect, and rate-limits failed attempts using the same window as admin login.
- **Site delegates** are Argon2id-hashed (same algorithm and parameters as the admin password) and stored per-site with optional expiration. Delete cascades to no longer accept new authorizations under that delegate; existing tokens must be revoked separately. Delegates cannot bypass per-site read-only mode and cannot use TOTP recovery codes (TOTP is admin-only).
- **Anonymous Dynamic Client Registration** — required by the MCP profile so chat clients can self-register. Hoster surfaces all registered clients in **Settings → OAuth Connections** with a one-click delete that cascades to the client's tokens.
- **Open redirect protection** — `redirect_uri` must exactly match a value supplied at registration; mismatches show an error page rather than redirecting.
- **CSP-safe consent screen** — the consent page uses no inline JavaScript; the Deny button is a real form submission so it works under the strict `script-src 'self'` policy.

##### Residual Risks of OAuth

- **Anyone can register a client.** The MCP profile mandates anonymous DCR, so anyone on the internet who hits `/oauth/register` gets a `client_id`. PKCE + the consent password gate prevent that registration from ever obtaining a token without admin approval, but a flood of registrations can still bloat the `oauth_clients` table. The endpoint is globally rate-limited to ~30 registrations per hour and unused clients can be pruned from the admin UI.
- **Phishing the consent screen.** An attacker who registers a client with a misleading `client_name` ("System Update") could trick a careless admin into authorizing it. The consent screen prominently displays the registered name, client URI, and "first time client" warnings, but the human review remains the trust anchor — read what you're approving.
- **Refresh tokens are long-lived.** A leaked refresh token allows silent renewal until detected. Revoke any unrecognized connection from **Settings → OAuth Connections**; revocation is immediate and ends future refreshes.
- **Static tokens still permit cross-site access** when their scope is "All sites" — that's by design for CLI batch tools. OAuth-issued tokens are always single-site, so prefer OAuth when narrower blast radius matters.
- **Site delegate passwords are shared secrets.** Once you send the delegate name and password to a collaborator, they can authorize any number of clients against that site. Treat delegate credentials like any other shared password — share over a secure channel, set an expiry, and revoke when the relationship ends. Delegates can also create OAuth tokens that survive after the delegate row is deleted (up to refresh-token TTL); revoke those tokens explicitly in **Settings → OAuth Connections**.

### Repository API

- **One key, one repository.** Each key row carries the repository's site id; every query the API runs (items, folders, search, content, shares, idempotency records) is filtered on it. A foreign repository id, item id or share id gets the same `404` as one that doesn't exist, so a key can't even learn that other repositories exist. Responses carry no Hoster account names.
- **Keys** are 256-bit random values (`hk_…`), shown once, stored as SHA-256, looked up by hash. Creating one needs the per-site admin permission, CSRF and a password step-up. Expired and revoked keys get distinct error codes; deleting the repository deletes its keys.
- **Share tokens** stay stored as hashes only. For idempotent replays the token is an HMAC of a server secret and a random per-share nonce, so a revoked link that has been purged can never be re-created by a retry.
- **Folder shares** reach only their own folder: path traversal is refused, and folder matching is case-sensitive, so `Public/` never exposes a sibling `public/`.
- **Resource limits:** request bodies are read as a stream to the end, keeping at most 16 KB, so neither oversized chunked bodies (memory) nor abandoned bodies (request smuggling) are possible. Rate limits are 240 requests per minute per key, plus 30 unknown-key attempts per minute per IP (valid keys are never caught by the IP limit). Oversized headers are refused by Bun.
- **Network:** `/api/v1` uses no cookies (CORS `*` is safe), honours the IP blocklist, and is not served on custom-domain (host-alias) hostnames. Country allow-lists deliberately don't apply to it.
- **Accepted risks.** A stolen key can read and share its own repository until revoked. Share links it created outlive it; revoke them from the repository's 🔗 list. A share-capable key can also revoke links people created in its repository.

### Configuration Backup

- Backup export and import require an authenticated admin session with valid CSRF token
- Uploaded backup files are size-limited (500 MB max)
- Restored archives are stripped of symlinks and verified against zip slip (path escape) attacks before any files are written
- Optional **AES-256-GCM encryption** with PBKDF2 key derivation (100,000 iterations, 32-byte random salt) protects backups at rest
- **Unencrypted backups contain sensitive data** — every account's password hash, TOTP secret, and recovery code hashes are included. Anyone with an unencrypted `.hoster` file could attempt offline cracking of any account. Use a password for backups stored off-device.
- Restoring a backup requires the acting administrator's own password (step-up) and invalidates every session, since it replaces every account.
- Import requires explicit confirmation (`confirm=yes`) to prevent accidental overwrites
- All backup and restore operations are audit-logged with IP address

### Data Protection

- Error responses return generic messages — no stack traces, file paths, or SQL details leak to clients
- **Malformed request bodies fail closed with `400`, not `500`** — auth endpoints (setup, login, 2FA, passkey verify, change-password) parse JSON through a guarded helper that returns a clean `400 Invalid request body` instead of letting a `SyntaxError` bubble up to the generic 500 handler
- Errors logged server-side only (visible via `journalctl`)
- Request logs auto-rotate at 500K rows to prevent disk exhaustion
- All SQL queries use parameterized statements (no SQL injection)
- LIKE wildcard characters escaped in search queries
- Query parameter bounds enforced on all analytics endpoints to prevent DoS
- XSS protection via HTML entity escaping on all user-controlled output

### What Cloudflare Handles

- TLS termination (free SSL certificates)
- DDoS mitigation and rate limiting
- Bot detection and challenge pages
- IP reputation and threat intelligence
- HTTP/2 and HTTP/3 support
- Edge caching (configurable per-path)

### Release Notes — v2.0.0

v2.0.0 is the first release where a Hoster instance can present itself as a **website rather than an admin panel**: the root of your hostname can now be one of your sites (or any URL), and the admin panel becomes something you reach from a footer link or by typing `/_admin`. That shift in the default front door is why this is a major version — an upgrade changes nothing until you opt in, but the product's posture is different.

**New**

- **Default landing page** (Settings → Landing Page). Choose where `/` on the canonical hostname goes: the admin sign-in (default, unchanged), a hosted site (302 to `/<slug>/`, query string preserved), or an external `http(s)` URL. Path aliases are accepted as targets. See [Default Landing Page](#default-landing-page).
- **Admin footer bar.** When the landing page is a hosted site, a slim bar is added over the bottom of that site's pages linking to `/_admin`, so the panel stays discoverable. Visitors can dismiss it per page; administrators can disable it. It is only ever injected on the canonical hostname — host-aliased custom domains never carry it — and it changes the page ETag so browsers that cached the page before you enabled it fetch a fresh copy.
- **Safety nets.** Targets are validated when saved (unknown slugs, non-http schemes, and URLs with embedded credentials are rejected), and deleting the default site resets the landing page to the admin sign-in rather than leaving `/` pointing at a 404.
- **Audit and backup.** Landing-page changes are recorded in the audit log, and the setting is included in configuration backups.

**Fixed**

- A site whose display name contained an apostrophe (e.g. *David's Software Projects*) broke every action button on its Sites card. Names embedded in inline event handlers were HTML-escaped but not JavaScript-escaped, so the apostrophe terminated the handler's string literal. Values are now emitted as properly quoted JS string literals; any name is safe.

**Upgrading** needs no action. Existing instances keep redirecting `/` to the admin sign-in until an administrator picks a landing page.

### Security Hardening Log — v2.10.0

v2.10.0 adds the repository API (`/api/v1`). Before release it went through an adversarial review: an independent code review, plus live attacks against a running server using one repository's key against a second repository and a web site (about 40 cross-repository probes, encoded-path and id tricks, Host spoofing, folder-share traversal, oversized bodies and headers, raw-socket request smuggling, and script injection through share labels). No way for a key to reach another repository was found. Issues found and fixed before release (details in [`SECURITY-AUDIT.md`](SECURITY-AUDIT.md), November 2026 section):

| # | Severity | Issue | Fix |
|---|----------|-------|-----|
| 1 | High | A chunked request body was buffered whole before the 16 KB check; one 400 MB request took the server from 48 MB to 957 MB of memory. | Bodies are read as a stream, keeping at most 16 KB and draining the rest (no early cancel, which can smuggle requests on some Bun versions). |
| 2 | High (pre-existing) | Folder operations matched child paths with case-insensitive `LIKE`: a share of `Public/` listed and zipped `public/…`, and deleting, renaming, moving, copying or restoring `Public` also hit `public/`. | Every folder-prefix query adds a case-sensitive prefix test. |
| 3 | Medium | Idempotent share tokens were derived from the API key and `Idempotency-Key` alone, so after a revoked share was purged, a retry re-created the identical, leaked URL. | Tokens are derived from a random per-share nonce. |
| 4 | Low | Another repository's id answered `403`, an unused id `404`, revealing which ids are repositories. | Both answer `404`. |
| 5 | Low | Items included Hoster account usernames (`created_by` / `updated_by`). | Removed from the API. |
| 6 | Low | 30 bad keys from one IP also locked out valid keys on that IP (shared NAT / integration platforms). | The IP limit applies to unknown keys only. |
| 7 | Low | The API skipped the IP blocklist. | Blocked IPs get `403`. |
| 8 | Low | The bad-key tracker could grow without bound under a flood from spoofed addresses. | Capped, with at most one sweep per second. |

### Security Hardening Log — v1.5.0

v1.5.0 adds multi-administrator accounts, the file manager, version release notes, and the country picker. The full design review is in [`SECURITY-AUDIT.md`](SECURITY-AUDIT.md) (September 2026 section). Fixes that shipped alongside the features:

| # | Severity | Issue | Fix |
|---|----------|-------|-----|
| 1 | Medium (test integrity) | The test preload set `HOSTER_HOME` *after* hoisted static imports, so the whole suite had been running against a persistent database in the Bun install directory with a months-old schema. | Preload uses dynamic imports; every run now gets a fresh temp directory. |
| 2 | Low | Failed **delegate** logins on the OAuth consent screen did not feed the login lockout. | They now record a failed attempt like every other password check. |
| 3 | Info | Several HTML `pattern` attributes were invalid under the browser's `v` regex flag, disabling client-side validation for slug/username fields (server validation was unaffected). | Patterns fixed. |

### Security Hardening Log — v1.4.1

v1.4.1 is a security point release following a threat-analysis pass against a live deployment. The assessment combined a **source-assisted code review** of the auth, routing, OAuth/MCP, SSRF, and file-serving paths with **non-destructive live probing** of the running site (headers, path-traversal attempts, malformed input, OAuth/MCP discovery). No way to gain unauthorized access was found — the authentication, OAuth 2.1/PKCE, SSRF, and path-traversal defenses all held. The pass did surface a set of defense-in-depth gaps, all fixed in this release:

| # | Severity | Issue | Fix |
|---|----------|-------|-----|
| 1 | Medium | The admin UI **document and static assets** (`/_admin`, `app.js`, `style.css`) were served with **no security headers** — only the JSON API responses carried them. The admin panel was therefore framable (clickjacking) and ran with no CSP. | Full header set now applied to the admin document + assets, including `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'`. CSP hardened with `object-src 'none'` and `base-uri 'self'`. |
| 2 | Low | Hosted-site responses (and 404s) carried **no security headers** at all. | A content-safe subset (`nosniff`, `Referrer-Policy`) now applied to all hosted responses — deliberately without CSP/XFO/HSTS so customer content isn't broken. |
| 3 | Low | A malformed JSON body to the login (and other auth) endpoints produced an unhandled **`500 Internal Server Error`** instead of a clean client error. | Auth endpoints parse bodies through a guarded helper that returns `400 Invalid request body`. |
| 4 | Low | The OAuth **authorization-code single-use** check was a non-atomic check-then-act (`if (row.consumed)` … later `UPDATE`), a TOCTOU race under concurrent exchange. | Code is now claimed atomically with `UPDATE ... WHERE consumed = 0`, rejecting on zero affected rows. |
| 5 | Info | `resolveSitePath` used `startsWith(siteRoot)` without a trailing separator — a prefix-match bug (not reachable over HTTP, since URLs normalize `..`). | Tightened to a strict `child === root || child.startsWith(root + sep)` containment check on both logical and realpath comparisons. |

#### Testing methodology

The changes were validated at three levels, so a header tweak can't silently break the admin UI or a customer site:

1. **Static review** — read the security-critical modules end to end (`server.ts`, `auth.ts`, `admin-api.ts`, `oauth.ts`, `webauthn.ts`, `sites.ts`, `remote-fetch.ts`) to map every response path and confirm which ones did/didn't receive headers.
2. **Live black-box probing** (non-destructive) — against the running site: full header dumps on `/_admin`, `/_admin/app.js`, and the API; encoded/`..` path-traversal attempts (all `400`); a malformed login body; and OAuth/MCP discovery endpoints. Confirmed the header gap and the 500 before fixing.
3. **CSP compatibility check** — grepped `admin/app.js` for inline `onclick=` handlers and inline `<script>` blocks *before* choosing the document CSP, because a strict `script-src 'self'` would have broken every admin action button. This is why `script-src` keeps `'unsafe-inline'` for now.
4. **Local boot verification** — booted the server with the changes and re-ran the probes, asserting: full headers on the admin document/assets/API, `400` (not `500`) on a malformed login body, and **only** `nosniff` + `Referrer-Policy` on both a real hosted page and a hosted 404 (proving customer content keeps working with no restrictive CSP/XFO).
5. **Automated suite** — `bun test` (now 118 tests across auth/accounts, passkeys, uploads, file operations, version notes, countries, backup/restore, host-aliases) passing, plus the build's own compile-and-boot preflight in `build-pi.sh`.

## Performance

Hoster is optimized for fast, low-memory static file serving:

- **Zero-copy file streaming** — static files are served via Bun's `sendfile` path, never loaded into memory
- **ETag support** — weak ETags based on file mtime+size enable `304 Not Modified` responses, saving bandwidth on repeat visits
- **In-memory site config cache** — site configuration is cached with a 60-second TTL, eliminating database queries and filesystem stat calls from the hot path
- **Cached path resolution** — resolved real paths for site directories are cached, cutting redundant syscalls per request

On a Raspberry Pi 5, this comfortably handles hundreds of concurrent users. Bun.serve itself can handle tens of thousands of requests per second — the bottleneck is never the HTTP layer.

## Analytics

Hoster captures request metadata for every visitor:

- IP address, country, city (via Cloudflare headers)
- User agent, referrer, accept-language
- Request path, method, status code, response time
- All data stored locally in SQLite — nothing sent to third parties

The admin dashboard shows traffic over time, top sites, top paths, countries, status codes, and recent request logs.

![Request Logs](assets/log.jpg)

### Blocked Request Intelligence

When country restrictions are active, the dashboard surfaces blocked request data to help identify bad actors:

- **Blocked Requests card** — total blocked count prominently displayed in dashboard stats
- **Blocked Countries** — which restricted countries are generating the most requests, with unique IP counts
- **Blocked Paths** — most-targeted paths that were denied, revealing scanning or attack patterns
- **Top Blocked IPs** — repeat offenders ranked by request volume
- **Log viewer chips** — blocked requests in the log table are tagged with a red "Blocked" chip for quick identification
- **Dedicated filter** — filter the log viewer to show only 403 Blocked requests
- **Response time range** — min, average, and max response times displayed in dashboard stats
- **Adaptive chart resolution** — traffic chart uses 5-minute buckets for short time ranges, scaling up to daily buckets for longer views

## Multiple Services on One Device

Cloudflare Tunnel supports multiple ingress rules, so you can run several services on one Pi. Example config:

```yaml
tunnel: my-tunnel
credentials-file: /etc/cloudflared/<TUNNEL_ID>.json

ingress:
  - hostname: api.yourdomain.com
    service: http://localhost:3000
  - hostname: yourdomain.com
    service: http://localhost:3500
  - service: http_status:404
```

## License

MIT
