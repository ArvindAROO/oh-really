import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { hiddenWithHardLinks } from "../../src/run/hard-links.js";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ohr-links-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("hiddenWithHardLinks", () => {
  it("reports a hidden file that has another name", () => {
    const env = join(root, ".env");
    writeFileSync(env, "SECRET");
    linkSync(env, join(root, "pre-hardlink"));
    expect(hiddenWithHardLinks([env])).toEqual([{ path: env, links: 2 }]);
  });

  it("ignores hidden files with a single name, folders and missing paths", () => {
    const single = join(root, "single");
    writeFileSync(single, "x");
    const dir = join(root, "secrets");
    mkdirSync(dir);
    expect(hiddenWithHardLinks([single, dir, join(root, "missing")])).toEqual([]);
  });

  it("uses the injected link count", () => {
    const counts: Record<string, number | undefined> = { "/a": 3, "/b": 1, "/c": undefined };
    expect(hiddenWithHardLinks(["/a", "/b", "/c"], (p) => counts[p])).toEqual([
      { path: "/a", links: 3 },
    ]);
  });
});
