import { describe, expect, it } from "vitest";
import type { SandboxPolicy } from "../../src/policy/resolve.js";
import { buildSeatbeltProfile } from "../../src/sandbox/macos/seatbelt.js";

const policy: SandboxPolicy = {
  cwd: "/Users/me/project",
  toolHome: "/Users/me/.local/share/oh-really/homes/claude",
  readWrite: [
    "/Users/me/project",
    "/Users/me/.local/share/oh-really/homes/claude",
    "/Users/me/.claude",
  ],
  readOnly: ["/Users/me/.gitconfig"],
  hidden: ["/Users/me/project/.env"],
  network: { mode: "allowlist", allow: ["api.anthropic.com"] },
  envPass: [],
  gitPush: false,
};
const extra = {
  systemReadOnly: ["/usr", "/System"],
  tmpDir: "/private/tmp/ohr-1",
  proxyPort: 41234,
};

describe("buildSeatbeltProfile", () => {
  const profile = buildSeatbeltProfile(policy, extra);

  it("denies everything by default", () => {
    expect(profile.startsWith("(version 1)\n(deny default)")).toBe(true);
  });

  it("grants read-write to the project, tool home and the tool's own config", () => {
    for (const path of policy.readWrite) {
      expect(profile).toContain(`(allow file-read* file-write* (subpath "${path}"))`);
    }
    expect(profile).toContain(`(allow file-read* file-write* (subpath "/private/tmp/ohr-1"))`);
  });

  it("grants read-only paths without write access", () => {
    expect(profile).toContain(`(allow file-read* (subpath "/Users/me/.gitconfig"))`);
    expect(profile).not.toContain(`file-write* (subpath "/Users/me/.gitconfig")`);
    expect(profile).toContain(`(allow file-read* (subpath "/usr"))`);
  });

  it("never grants the home folder as a whole", () => {
    expect(profile).not.toContain(`(subpath "/Users/me")`);
  });

  it("hides paths after the grants so the deny wins", () => {
    const deny = profile.indexOf(
      `(deny file-read* file-write* (subpath "/Users/me/project/.env"))`,
    );
    const grant = profile.indexOf(`(subpath "/Users/me/project"))`);
    expect(deny).toBeGreaterThan(grant);
  });

  it("only lets the network reach the local proxy in allowlist mode", () => {
    expect(profile).toContain(`(allow network-outbound (remote ip "localhost:41234"))`);
    expect(profile).not.toContain("(allow network*)");
  });

  it("allows no network at all when off", () => {
    const off = buildSeatbeltProfile({ ...policy, network: { mode: "off", allow: [] } }, extra);
    expect(off).not.toMatch(/allow network/);
  });

  it("carries no sysctl name rule for other processes' arguments (it never matched, bugs.md 20)", () => {
    expect(profile).not.toContain("procargs)");
    expect(profile).not.toContain("(deny sysctl-read");
  });

  describe("folders around hidden paths (bugs.md 23)", () => {
    const nested = buildSeatbeltProfile(
      { ...policy, hidden: ["/Users/me/project/a/b/c/.env", "/Users/me/project/sub/.env"] },
      extra,
    );
    const lock = (p: string) => `(deny file-write* (literal "${p}"))`;

    it("locks every folder from the hidden path up to the project folder", () => {
      for (const p of [
        "/Users/me/project/a/b/c",
        "/Users/me/project/a/b",
        "/Users/me/project/a",
        "/Users/me/project/sub",
        // The project itself could otherwise be moved into the tool's home.
        "/Users/me/project",
      ]) {
        expect(nested).toContain(lock(p));
      }
    });

    it("locks only the folders themselves, so files inside them stay writable", () => {
      expect(nested).not.toContain(`(deny file-write* (subpath "/Users/me/project/a"))`);
      expect(nested).not.toContain(lock("/Users/me"));
    });

    it("puts the locks after the grants, so they win", () => {
      expect(nested.indexOf(lock("/Users/me/project/sub"))).toBeGreaterThan(
        nested.indexOf(`(allow file-read* file-write* (subpath "/Users/me/project"))`),
      );
    });

    it("locks the project folder for a top-level hidden file too", () => {
      expect(profile).toContain(lock("/Users/me/project"));
    });

    it("locks nothing without hidden paths", () => {
      const none = buildSeatbeltProfile({ ...policy, hidden: [] }, extra);
      expect(none).not.toContain("(deny file-write* (literal");
    });
  });

  it("lets TLS clients check certificates (regression: curl failed with error 60 on macOS CI)", () => {
    expect(profile).toContain(`(global-name "com.apple.TrustEvaluationAgent")`);
    expect(profile).toContain(`(global-name "com.apple.trustd.agent")`);
  });

  it("lets dyld read the root folder itself, but nothing below it", () => {
    expect(profile).toContain(`(allow file-read* (literal "/"))`);
    expect(profile).not.toContain(`(subpath "/")`);
  });

  describe("open network", () => {
    const open = buildSeatbeltProfile({ ...policy, network: { mode: "open", allow: [] } }, extra);

    it("allows IP traffic to anywhere", () => {
      expect(open).toContain(`(allow network-outbound (remote ip "*:*"))`);
      expect(open).toContain(`(allow network-bind network-inbound (local ip "*:*"))`);
    });

    it("does not open socket files such as Docker's or ssh-agent's", () => {
      expect(open).not.toContain("(allow network*)");
      expect(open).not.toMatch(/\(allow network-outbound\)/);
      expect(open).not.toContain("docker.sock");
    });

    it("allows the one socket macOS needs for name lookups", () => {
      expect(open).toContain(`(allow network-outbound (literal "/private/var/run/mDNSResponder"))`);
    });
  });

  it("lets a granted file be saved by write-temp-then-rename (temp files next to it allowed)", () => {
    const withFile = buildSeatbeltProfile(
      { ...policy, readWrite: [...policy.readWrite, "/Users/me/.claude.json"] },
      { ...extra, kindOf: (p) => (p.endsWith(".json") ? "file" : "dir") },
    );
    expect(withFile).toContain(
      `(allow file-read* file-write* (regex #"^/Users/me/\\.claude\\.json(/.*|[.~][^/]*)?$"))`,
    );
    expect(withFile).not.toContain(`(subpath "/Users/me/.claude.json")`);
    expect(withFile).toContain(`(allow file-read* file-write* (subpath "/Users/me/.claude"))`);
  });

  it("treats a grant that does not exist yet like a file, so a first run can create it", () => {
    const missing = buildSeatbeltProfile(
      { ...policy, readWrite: ["/Users/me/project", "/Users/me/.newtool"] },
      { ...extra, kindOf: (p) => (p.endsWith(".newtool") ? "missing" : "dir") },
    );
    expect(missing).toContain(`(regex #"^/Users/me/\\.newtool(/.*|[.~][^/]*)?$")`);
  });

  it("does not let a file or missing grant reach siblings that share its prefix", () => {
    const missing = buildSeatbeltProfile(
      { ...policy, readWrite: ["/Users/me/project", "/Users/me/.newtool"] },
      { ...extra, kindOf: (p) => (p.endsWith(".newtool") ? "missing" : "dir") },
    );
    const source = missing.match(/\(regex #"(\^\/Users\/me\/[^"]*)"\)/)?.[1];
    expect(source).toBeDefined();
    const rule = new RegExp(source ?? "");
    for (const ok of [
      "/Users/me/.newtool",
      "/Users/me/.newtool/config.json",
      "/Users/me/.newtool.tmp",
      "/Users/me/.newtool.3f9a1c",
      "/Users/me/.newtool~",
    ]) {
      expect(rule.test(ok), ok).toBe(true);
    }
    for (const bad of [
      "/Users/me/.newtoolbox",
      "/Users/me/.newtoolbox/secret",
      "/Users/me/.newtool-other/secret",
      "/Users/me/.newtool.tmp/secret",
    ]) {
      expect(rule.test(bad), bad).toBe(false);
    }
  });

  it("escapes quotes and backslashes in paths", () => {
    const odd = buildSeatbeltProfile({ ...policy, readOnly: ['/tmp/a"b\\c'] }, extra);
    expect(odd).toContain(`(subpath "/tmp/a\\"b\\\\c")`);
  });
});
