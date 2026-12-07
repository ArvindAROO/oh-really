import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canonicalHome, prepare } from "../../src/run/prepare.js";
import { stageIn } from "../../src/run/stage.js";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ohr-prepare-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * Bug 9: Fedora Silverblue links /home to /var/home. A junction needs no
 * admin rights on Windows, so this runs everywhere.
 */
function homeBehindLink(): { real: string; linked: string } {
  const real = join(root, "var-home", "me");
  mkdirSync(real, { recursive: true });
  const linkedParent = join(root, "home");
  symlinkSync(join(root, "var-home"), linkedParent, "junction");
  return { real, linked: join(linkedParent, "me") };
}

describe("home folder behind a link (bug 9)", () => {
  const { real, linked } = homeBehindLink();

  it("resolves the link", () => {
    expect(canonicalHome(linked)).toBe(real);
    expect(canonicalHome(join(root, "missing"))).toBe(join(root, "missing"));
  });

  it("prepare reports the resolved home, matching the canonical grants", () => {
    const envKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
    const before = process.env[envKey];
    process.env[envKey] = linked;
    try {
      writeFileSync(join(real, ".claude.json"), "{}");
      const configDir = join(root, "config");
      const { home, policy } = prepare("claude", root, {
        APPDATA: configDir,
        LOCALAPPDATA: configDir,
        XDG_CONFIG_HOME: configDir,
        XDG_DATA_HOME: configDir,
      });
      expect(home).toBe(real);
      const grant = policy.readWrite.find((p) => p.endsWith(".claude.json"));
      expect(grant).toBe(join(real, ".claude.json"));

      // The point of the fix: staging now sees the granted file as inside home.
      const staged = stageIn({
        realHome: home,
        stagedHome: join(root, "staged"),
        grants: [grant ?? ""],
      });
      expect(staged.entries.map((e) => e.real)).toEqual([join(real, ".claude.json")]);
    } finally {
      if (before === undefined) Reflect.deleteProperty(process.env, envKey);
      else process.env[envKey] = before;
    }
  });
});
