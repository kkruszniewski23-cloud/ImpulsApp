// audit J10: Vite copies everything under public/ into dist/ verbatim, and
// Capacitor's `cap sync` copies dist/ wholesale into the native app bundle.
// The marketing landing page and legal docs (regulamin/polityka/cookies)
// only exist for the real website (impulsapp.pl) -- every in-app link to
// them is an absolute https://impulsapp.pl/... URL (see Onboarding.tsx,
// ProfileView.tsx), so the native app never opens its own bundled copies.
// app-icon.html is a design-preview tool, not app-facing at all.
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
