// audit J10: Vite copies everything under public/ into dist/ verbatim, and
// Capacitor's `cap sync` copies dist/ wholesale into the native app bundle.
// app-icon.html is a design-preview tool, not app-facing at all.
//
// The impulsapp.pl website (landing page + regulamin/polityka/cookies/
// usun-konto) lives in website/ and is deployed separately (static files
// over FTP), so it never enters dist/ -- every in-app link to those
// documents is an absolute https://impulsapp.pl/... URL. The old copies
// that used to sit in public/ were removed; their names stay listed below
// so a stray re-added copy still never ships inside the native apps.
//
// Run this between `vite build` and `npx cap sync` -- it only touches
// dist/, so a plain `npm run build` (used for the real website deploy)
// is completely unaffected.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const DIST_DIR = join(process.cwd(), "dist");

const MOBILE_ONLY_EXCLUDES = [
  "impulsapp.html",
  "regulamin.html",
  "polityka-prywatnosci.html",
  "usun-konto.html",
  "cookies.html",
  "app-icon.html",
];

if (!existsSync(DIST_DIR)) {
  console.error("[strip-mobile-only-assets] dist/ not found -- run `vite build` first.");
  process.exit(1);
}

let removed = 0;
for (const file of MOBILE_ONLY_EXCLUDES) {
  const filePath = join(DIST_DIR, file);
  if (existsSync(filePath)) {
    rmSync(filePath);
    removed++;
    console.log(`[strip-mobile-only-assets] removed dist/${file}`);
  }
}

console.log(`[strip-mobile-only-assets] done (${removed}/${MOBILE_ONLY_EXCLUDES.length} files removed from dist/ for native sync).`);
