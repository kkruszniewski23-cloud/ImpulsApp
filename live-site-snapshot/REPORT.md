> **STAN NA 2026-12-22: wszystkie problemy z tego raportu są naprawione na żywej stronie.**
> 19.12.2026 o 22:45 GMT (kilka godzin po tym zrzucie) na impulsapp.pl wgrano nową stronę.
> Jest identyczna bajt w bajt z folderem `website/` w repozytorium.
> Działa przekierowanie http→https i www→bez www, `usun-konto.html` jest dostępne,
> fonty są na serwerze, nagłówki bezpieczeństwa są ustawione i nie ma odnośników `href="#"`.
> Kontrola: `bash scripts/check-live-site.sh` → „WSZYSTKO OK”.
> Poniżej jest oryginalny raport z 19.12.2026, zostawiony do porównania.

# Live snapshot of https://impulsapp.pl — 2026-12-19 (~18:11 UTC)

Taken from a sandbox that can reach only `impulsapp.pl` / `www.impulsapp.pl`. Requests to other hosts
(Google Fonts, cdn.tailwindcss.com, app stores, support sites) are **blocked by the sandbox** and are
recorded as such, not as broken. TLS certificates were not evaluated (the sandbox proxy terminates TLS).

Files in this folder:

| File | Contents |
|---|---|
| `redirects-and-headers.txt` | `curl -D - -L` output for the 4 root URL variants |
| `status.txt` | `status url content-type size_bytes` for each of the 22 requested paths |
| `raw/` | exact response bodies (`root.html` = `/`, `/` inside paths → `__`) + `<name>.headers.txt` |
| `mirror/` | `wget --recursive --level=3 --page-requisites` mirror; log in `wget.log` |
| `links.tsv` | every href/src/srcset/action/CSS url() with resolved URL and result |
| `screenshots/` | full-page PNGs at 1440x900 (`-desktop`) and 390x844 (`-mobile`), plus `index-mobile-menu-open.png` |
| `browser.json` | console errors/warnings, page errors, failed requests, ≥400 responses per page/viewport |

## 1. What the root URL serves

A **hand-written static HTML landing page** (Polish), not a React SPA: there is no `<div id="root">`
and no `/assets/*.js`. It is styled at runtime by the **Tailwind Play CDN** (`<script src="https://cdn.tailwindcss.com"></script>`
followed by an inline `tailwind.config = {...}`) and Google Fonts (Plus Jakarta Sans, JetBrains Mono).
There is no app bundle, no manifest, no favicon, no JS other than inline scripts (mobile menu toggle, smooth scroll).

- `<title>Impuls – Gamifikowany Asystent Nawyków | impulsaspp.pl</title>`
- `/` and `/index.html` return the identical 50 656-byte file
  (`last-modified: Wed, 08 Jul 2026 17:27:12 GMT`, `etag: "c5e0-6561cd16389fe"`).

## 2. Server headers

- `server: Apache` (no version). No `X-Powered-By` header on any response.
- `vary: User-Agent,Accept-Encoding`; HTTPS response also has `alt-svc: h3=":443"; ma=86400` (HTTP/2 + HTTP/3 advertised).
- No security headers seen on `/`: no `Strict-Transport-Security`, `Content-Security-Policy`,
  `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`. No `cache-control`.
- `/index.php` 404 has `content-type: text/html; charset=UTF-8` and body `File not found.` — i.e. PHP is
  enabled on the host (different from Apache's own 404 page used for all other missing paths).

## 3. Redirect chains (final URL)

| Start URL | Result |
|---|---|
| `http://impulsapp.pl/` | `FINAL 200 http://impulsapp.pl/` — **no redirect to HTTPS**; page served over plain HTTP |
| `https://impulsapp.pl/` | `FINAL 200 https://impulsapp.pl/` |
| `http://www.impulsapp.pl/` | `curl: (6) Could not resolve host: www.impulsapp.pl` → `FINAL 000` |
| `https://www.impulsapp.pl/` | proxy `HTTP/1.1 502 Bad Gateway`, `curl: (56) CONNECT tunnel failed, response 502` → `FINAL 000` |

`getent hosts` resolves `impulsapp.pl` → `195.2.223.143` but returns nothing for `www.impulsapp.pl`.
Most likely the `www` subdomain has **no DNS record** (please confirm from outside the sandbox; the 502 is
the sandbox proxy failing to reach the host, consistent with the DNS failure).

## 4. Pages found

Crawl (wget, depth 3, same host) found exactly 4 HTML pages and no other same-site files (no CSS, JS, images):

- `https://impulsapp.pl/` (= `/index.html`)
- `https://impulsapp.pl/polityka-prywatnosci.html` — `<title>Polityka Prywatności | Impuls</title>`
- `https://impulsapp.pl/regulamin.html` — `<title>Regulamin świadczenia usług | Impuls</title>`
- `https://impulsapp.pl/cookies.html` — `<title>Polityka Cookies | Impuls</title>`

All three legal pages show `Aktualizacja: 8 lipca 2026 r.`

## 5. Same-site URLs that do not return 200

| Status | URL |
|---|---|
| 404 (`File not found.`, PHP) | `/index.php` |
| 404 (Apache "Not Found") | `/impulsapp.html`, `/usun-konto.html`, `/app-icon.html`, `/legal-pages.css`, `/manifest.json`, `/icon.png`, `/icon.svg`, `/bolt-logo.png`, `/favicon.ico`, `/robots.txt`, `/sitemap.xml`, `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association`, `/api/health`, `/api/send-code` |
| 403 (Apache "Forbidden") | `/.htaccess` (expected — file exists and is protected) |

Notably missing on the live site: **`/usun-konto.html`** (account-deletion page), `/.well-known/assetlinks.json`
and `/.well-known/apple-app-site-association` (Android App Links / iOS Universal Links), `/api/*` (no backend on this host),
`/favicon.ico`, `/robots.txt`, `/sitemap.xml`, `/manifest.json`.

Every link actually present in the 4 pages that points to the same site returns 200 (see `links.tsv`).

## 6. Browser check (Chromium via Playwright)

Identical on every page and viewport (8 runs):

- Failed request: `https://cdn.tailwindcss.com/` — `net::ERR_TUNNEL_CONNECTION_FAILED` — **blocked by sandbox**.
- Console error: `Failed to load resource: net::ERR_TUNNEL_CONNECTION_FAILED` (same cause).
- Page error: `ReferenceError: tailwind is not defined` at `https://impulsapp.pl/:20:5`
  (also `polityka-prywatnosci.html:19:5`, `regulamin.html:19:5`, `cookies.html:19:5`).
  This is a **consequence of the sandbox block** (inline `tailwind.config = ...` runs after the CDN script failed);
  it would not occur for a normal visitor — but it shows the pages have a hard runtime dependency on the
  Tailwind Play CDN, which Tailwind itself says is not intended for production.
- `index-desktop` only: console error `Failed to load resource: the server responded with a status of 404 ()` with no
  matching page-level response captured — almost certainly the browser's automatic `/favicon.ico` request (404 above).
- Google Fonts requests did not appear in the failed-request list; they are blocked by the sandbox regardless.

**Screenshots are therefore unstyled** (raw HTML without Tailwind) and do not represent what real visitors see.
The mobile hamburger (`#mobile-menu-btn`) exists on `/` only; clicking it removed the `hidden` class from
`#mobile-menu` (`menuOpened: true`), screenshot `screenshots/index-mobile-menu-open.png`. Legal pages have no menu button.

## 7. Other things that look broken or odd

1. **Stray Markdown code fence in the homepage.** `raw/root.html` starts with the bytes `` ```html\n`` before
   `<!DOCTYPE html>` and ends with `</html>\n` followed by `` ``` ``. The fence text is rendered: the page's
   `document.body.innerText` begins with `` "```html\n1\n Impuls\n..." ``. It also puts the document in
   quirks mode since the doctype is no longer first. (The legal pages start correctly with `<!DOCTYPE html>`.)
2. **Domain typo `impulsaspp.pl`** (extra "s") on the homepage: in `<title>`, in the footer blurb
   (`... z gamifikacją i AI. impulsaspp.pl`) and in the bottom bar (`© 2026 Impuls. Wszystkie prawa zastrzeżone. impulsaspp.pl`).
3. **Wrong text in legal-page footers:** `regulamin.html` line 201 and `cookies.html` line 171 read
   `© 2026 Impuls. Wszystkie prawa zastrzeżone. impulsapp.html` (should presumably be `impulsapp.pl`;
   `polityka-prywatnosci.html` correctly says `impulsapp.pl`).
4. **12 placeholder `href="#"` links on the homepage** — logo link, the main CTA **`Rozpocznij swoją podróż`**
   (the only "start" button; no App Store / Google Play / web-app link anywhere on the page),
   3 social icons (Facebook/Twitter-X/third icon, no text), and footer links `Cennik`, `FAQ`, `Roadmapa`,
   `O nas`, `Blog`, `Kariera`, `Kontakt`. There is no way from the site to download or open the app.
5. **Unverified marketing claims** in static text, e.g. `Dołącz do 15,000+ osób, które odkryły swój codzienny rytuał rozwoju.`
6. **Brand-name leftovers:** Tailwind colour token `'starbucks-green': '#00704A'` used in classes (`text-starbucks-green`)
   on the homepage and legal pages.
7. **No HTTPS redirect** for `http://impulsapp.pl/` and **`www.impulsapp.pl` not resolving** (section 3).
8. **No account-deletion page** (`/usun-konto.html` → 404) and no link to one; `regulamin.html` mentions `Google Play` and `App Store` (line 164).
9. Privacy-policy cookie-help links are old `http://` URLs (e.g. `http://support.google.com/chrome/bin/answer.py?hl=pl&answer=95647`,
   `http://help.opera.com/Windows/12.10/pl/cookies.html`, `http://www.windowsphone.com/...`, Internet Explorer) —
   external, not checked here, but likely outdated.
10. Site has no favicon, no `robots.txt`, no `sitemap.xml`, no web manifest, no `og:` meta tags were present in the
    homepage `<head>` (only `description` and `theme-color`).
