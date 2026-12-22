import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname, relative } from "node:path";

/**
 * Guards against binary images committed in a text-mangled state: every
 * Android launcher icon/splash and every iOS splash PNG in the repo had its
 * non-UTF-8 bytes replaced with U+FFFD (EF BF BD), which broke the iOS asset
 * catalog compile (CompileAssetCatalogVariant) and would break Android's
 * aapt2 as well. Checks the file signature of every image the native
 * projects, the web app and the impulsapp.pl website (website/) ship.
 */

const ROOT = join(__dirname, "..");
const DIRS = ["android/app/src/main/res", "ios/App/App/Assets.xcassets", "public", "website"];

const SIGNATURES: Record<string, number[]> = {
  ".png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  ".jpg": [0xff, 0xd8, 0xff],
  ".jpeg": [0xff, 0xd8, 0xff],
  ".webp": [0x52, 0x49, 0x46, 0x46],
};

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else if (extname(p).toLowerCase() in SIGNATURES) out.push(p);
  }
  return out;
}

describe("native/web image assets", () => {
  const files = DIRS.flatMap((d) => walk(join(ROOT, d)));

  it("finds the images it is meant to check", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("every image has a valid file signature", () => {
    const broken = files.filter((f) => {
      const sig = SIGNATURES[extname(f).toLowerCase()];
      const head = readFileSync(f).subarray(0, sig.length);
      return !sig.every((b, i) => head[i] === b);
    });
    expect(broken.map((f) => relative(ROOT, f))).toEqual([]);
  });
});
