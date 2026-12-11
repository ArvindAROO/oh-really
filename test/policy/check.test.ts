import { describe, expect, it } from "vitest";
import { checkSetup, lockedFolders } from "../../src/policy/check.js";
import type { SandboxPolicy } from "../../src/policy/resolve.js";

const base: SandboxPolicy = {
  cwd: "/p",
  toolHome: "/th",
  readWrite: ["/p", "/th", "/home/me/.claude"],
  readOnly: ["/home/me/.gitconfig"],
  hidden: [],
  network: { mode: "off", allow: [] },
  envPass: [],
  gitPush: false,
};
const withHidden = (...hidden: string[]): SandboxPolicy => ({ ...base, hidden });

describe("lockedFolders", () => {
  it("locks the folders between a hidden path and the project, the project included", () => {
    expect(lockedFolders(withHidden("/p/a/b/.env"), "darwin")).toEqual(["/p", "/p/a", "/p/a/b"]);
  });

  it("locks a hidden folder's parents, not the hidden folder (it is denied already)", () => {
    expect(lockedFolders(withHidden("/p/secrets"), "darwin")).toEqual(["/p"]);
  });

  it("works for a hidden path inside another read-write grant", () => {
    expect(lockedFolders(withHidden("/home/me/.claude/keys/k"), "darwin")).toEqual([
      "/home/me/.claude",
      "/home/me/.claude/keys",
    ]);
  });

  it("goes up to the outermost read-write grant when grants are nested", () => {
    const policy = { ...withHidden("/p/vendor/x/.env"), readWrite: ["/p", "/th", "/p/vendor"] };
    expect(lockedFolders(policy, "darwin")).toEqual(["/p", "/p/vendor", "/p/vendor/x"]);
  });

  it("locks nothing for a hidden path outside every read-write grant", () => {
    expect(lockedFolders(withHidden("/home/me/.gitconfig", "/etc/x"), "darwin")).toEqual([]);
  });

  it("handles Windows paths", () => {
    const policy = {
      ...base,
      cwd: "C:\\p",
      readWrite: ["C:\\p"],
      hidden: ["C:\\p\\sub\\.env"],
    };
    expect(lockedFolders(policy, "win32")).toEqual(["C:\\p", "C:\\p\\sub"]);
  });
});

describe("checkSetup", () => {
  it("reports nothing for an ordinary setup", () => {
    expect(checkSetup(withHidden("/p/.env"), "linux")).toEqual({ issues: [], locked: [] });
  });

  it("lists locked folders on macOS only, where the sandbox enforces them", () => {
    expect(checkSetup(withHidden("/p/sub/.env"), "darwin").locked).toEqual(["/p", "/p/sub"]);
    expect(checkSetup(withHidden("/p/sub/.env"), "linux").locked).toEqual([]);
  });

  it("refuses to hide the project folder itself", () => {
    const { issues } = checkSetup(withHidden("/p"), "linux");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.level).toBe("error");
    expect(issues[0]?.message).toContain("project folder");
  });

  it("refuses to hide a folder that contains the project", () => {
    expect(checkSetup(withHidden("/"), "linux").issues[0]?.level).toBe("error");
  });

  it("warns when a path is both granted and hidden", () => {
    const { issues } = checkSetup(withHidden("/home/me/.claude"), "linux");
    expect(issues).toEqual([
      expect.objectContaining({
        level: "warning",
        message: expect.stringContaining("Hidden wins"),
      }),
    ]);
  });

  it("warns when a grant sits inside a hidden folder", () => {
    const policy = { ...withHidden("/home/me"), readOnly: ["/home/me/.gitconfig"] };
    const messages = checkSetup(policy, "linux").issues.map((i) => i.message);
    expect(
      messages.some((m) => m.includes("/home/me/.gitconfig") && m.includes("inside /home/me")),
    ).toBe(true);
  });

  it("notes a hidden path the tool could not reach anyway", () => {
    expect(checkSetup(withHidden("/etc/secret"), "linux").issues).toEqual([
      expect.objectContaining({
        level: "note",
        message: expect.stringContaining("changes nothing"),
      }),
    ]);
  });
});
