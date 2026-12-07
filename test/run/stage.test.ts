import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { stageIn, stageOut } from "../../src/run/stage.js";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ohr-stage-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let realHome: string;
let stagedHome: string;
let n = 0;
beforeEach(() => {
  realHome = join(root, `real-${n}`);
  stagedHome = join(root, `staged-${n++}`);
  mkdirSync(realHome);
});

const write = (path: string, text: string) => writeFileSync(path, text);
const read = (path: string) => readFileSync(path, "utf8");

describe("stageIn / stageOut", () => {
  it("copies a granted file into the staged home at the same place", () => {
    write(join(realHome, ".claude.json"), "original");
    stageIn({ realHome, stagedHome, grants: [join(realHome, ".claude.json")] });
    expect(read(join(stagedHome, ".claude.json"))).toBe("original");
  });

  it("writes a file saved by write-temp-then-rename back to the real home", () => {
    const real = join(realHome, ".claude.json");
    write(real, "original");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    // What the tool does inside the sandbox:
    write(join(stagedHome, ".claude.json.tmp"), "saved");
    renameSync(join(stagedHome, ".claude.json.tmp"), join(stagedHome, ".claude.json"));

    expect(stageOut(staged).written).toEqual([real]);
    expect(read(real)).toBe("saved");
  });

  it("leaves an unchanged file untouched", () => {
    const real = join(realHome, ".claude.json");
    write(real, "original");
    const before = statSync(real).mtimeMs;
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    expect(stageOut(staged).written).toEqual([]);
    expect(statSync(real).mtimeMs).toBe(before);
  });

  it("never deletes the real file when the tool deleted its copy", () => {
    const real = join(realHome, ".claude.json");
    write(real, "original");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    rmSync(join(stagedHome, ".claude.json"));
    expect(stageOut(staged).written).toEqual([]);
    expect(read(real)).toBe("original");
  });

  it("keeps a file the tool created when the grant did not exist yet", () => {
    const real = join(realHome, ".claude.json");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".claude.json"), "first run");
    expect(stageOut(staged).written).toEqual([real]);
    expect(read(real)).toBe("first run");
  });

  it("keeps a folder the tool created when the grant did not exist yet", () => {
    const real = join(realHome, ".claude");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    mkdirSync(join(stagedHome, ".claude", "projects"), { recursive: true });
    write(join(stagedHome, ".claude", "projects", "a.json"), "{}");
    expect(stageOut(staged).written).toEqual([real]);
    expect(read(join(real, "projects", "a.json"))).toBe("{}");
  });

  it("does not stage folders that already exist (those are mounted live)", () => {
    mkdirSync(join(realHome, ".claude"));
    write(join(realHome, ".claude", "x"), "live");
    const staged = stageIn({ realHome, stagedHome, grants: [join(realHome, ".claude")] });
    expect(existsSync(join(stagedHome, ".claude", "x"))).toBe(false);
    expect(staged.entries).toEqual([]);
  });

  it("works for files nested in folders that do not exist in the staged home", () => {
    mkdirSync(join(realHome, ".config", "tool"), { recursive: true });
    const real = join(realHome, ".config", "tool", "settings.json");
    write(real, "a");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".config", "tool", "settings.json"), "b");
    stageOut(staged);
    expect(read(real)).toBe("b");
  });

  it("ignores grants outside the home folder", () => {
    const outside = join(root, "elsewhere.txt");
    write(outside, "x");
    expect(stageIn({ realHome, stagedHome, grants: [outside] }).entries).toEqual([]);
  });

  it("still stages a granted file that is a link the user made (dotfile managers)", () => {
    if (!canSymlink) return;
    const target = join(realHome, "dotfiles-claude.json");
    write(target, "original");
    const real = join(realHome, ".claude.json");
    symlinkSync(target, real);
    stageIn({ realHome, stagedHome, grants: [real] });
    expect(read(join(stagedHome, ".claude.json"))).toBe("original");
  });
});

/** Creating links on Windows needs Developer Mode or admin rights; CI on Linux and macOS always runs these. */
const canSymlink = (() => {
  const probe = join(root, "symlink-probe");
  try {
    symlinkSync(join(root, "missing"), probe);
    rmSync(probe);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!canSymlink)("stageOut never follows links the tool left behind", () => {
  const secretFile = () => {
    mkdirSync(join(realHome, ".ssh"), { recursive: true });
    write(join(realHome, ".ssh", "id_rsa"), "PRIVATE KEY");
    return join(realHome, ".ssh", "id_rsa");
  };

  it("does not copy back a link put in place of an existing granted file", () => {
    const secret = secretFile();
    const real = join(realHome, ".claude.json");
    write(real, "original");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    rmSync(join(stagedHome, ".claude.json"));
    symlinkSync(secret, join(stagedHome, ".claude.json"));
    const out = stageOut(staged);
    expect(out.written).toEqual([]);
    expect(out.skipped).toEqual([join(stagedHome, ".claude.json")]);
    expect(read(real)).toBe("original");
  });

  it("does not copy back a link created for a grant that did not exist yet", () => {
    const secret = secretFile();
    const real = join(realHome, ".claude.json");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    symlinkSync(secret, join(stagedHome, ".claude.json"));
    expect(stageOut(staged).written).toEqual([]);
    expect(existsSync(real)).toBe(false);
  });

  it("does not copy a real folder back through a link to it", () => {
    secretFile();
    const real = join(realHome, ".claude");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    symlinkSync(join(realHome, ".ssh"), join(stagedHome, ".claude"), "dir");
    expect(stageOut(staged).written).toEqual([]);
    expect(existsSync(join(real, "id_rsa"))).toBe(false);
  });

  it("does not copy links found inside a new folder", () => {
    const secret = secretFile();
    const real = join(realHome, ".claude");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    mkdirSync(join(stagedHome, ".claude"));
    write(join(stagedHome, ".claude", "settings.json"), "{}");
    symlinkSync(secret, join(stagedHome, ".claude", "key"));
    symlinkSync(join(realHome, ".ssh"), join(stagedHome, ".claude", "ssh"), "dir");
    const out = stageOut(staged);
    expect(out.written).toEqual([real]);
    expect(read(join(real, "settings.json"))).toBe("{}");
    expect(existsSync(join(real, "key"))).toBe(false);
    expect(existsSync(join(real, "ssh"))).toBe(false);
    expect(out.skipped.sort()).toEqual(
      [join(stagedHome, ".claude", "key"), join(stagedHome, ".claude", "ssh")].sort(),
    );
  });
});

describe.skipIf(process.platform === "win32")("stageOut keeps file permissions", () => {
  const mode = (path: string) => statSync(path).mode & 0o777;

  it("keeps a private (0600) file private when writing it back", () => {
    // Regression: a fresh temp file got 0644, so every saved settings file
    // with login tokens became readable by other users.
    const real = join(realHome, ".claude.json");
    write(real, "original");
    chmodSync(real, 0o600);
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".claude.json"), "saved");
    expect(stageOut(staged).written).toEqual([real]);
    expect(read(real)).toBe("saved");
    expect(mode(real)).toBe(0o600);
  });

  it("does not let the tool widen permissions by changing its copy", () => {
    const real = join(realHome, ".claude.json");
    write(real, "original");
    chmodSync(real, 0o600);
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".claude.json"), "saved");
    chmodSync(join(stagedHome, ".claude.json"), 0o666);
    stageOut(staged);
    expect(mode(real)).toBe(0o600);
  });

  it("creates a new settings file as private to the user", () => {
    const real = join(realHome, ".newtool.json");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".newtool.json"), "first run");
    chmodSync(join(stagedHome, ".newtool.json"), 0o644);
    stageOut(staged);
    expect(mode(real)).toBe(0o600);
  });

  it("writes through a settings file that is a link the user made, keeping the link", () => {
    const target = join(realHome, "dotfiles-claude.json");
    write(target, "original");
    const real = join(realHome, ".claude.json");
    symlinkSync(target, real);
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    write(join(stagedHome, ".claude.json"), "saved");
    stageOut(staged);
    expect(lstatSync(real).isSymbolicLink()).toBe(true);
    expect(read(target)).toBe("saved");
  });
});

describe.skipIf(process.platform === "win32")("stageOut and special files", () => {
  it("does not hang on a FIFO left at a staged path", () => {
    const real = join(realHome, ".claude.json");
    write(real, "original");
    const staged = stageIn({ realHome, stagedHome, grants: [real] });
    rmSync(join(stagedHome, ".claude.json"));
    execFileSync("mkfifo", [join(stagedHome, ".claude.json")]);
    expect(stageOut(staged).written).toEqual([]);
    expect(read(real)).toBe("original");
  }, 5000);
});
