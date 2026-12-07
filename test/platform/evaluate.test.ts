import { describe, expect, it } from "vitest";
import { evaluate, type Facts, linuxOpenNetwork } from "../../src/platform/evaluate.js";

const linuxFacts: NonNullable<Facts["linux"]> = {
  bwrapVersion: "0.9.0",
  maxUserNamespaces: 63000,
  apparmorRestrictsUserns: false,
  wsl1: false,
};
const linux: Facts = {
  platform: "linux",
  arch: "x64",
  kernel: "6.8.0-45-generic",
  linux: linuxFacts,
};
const mac: Facts = {
  platform: "darwin",
  arch: "arm64",
  kernel: "24.1.0",
  macos: { sandboxExec: true },
};
const win: Facts = {
  platform: "win32",
  arch: "x64",
  kernel: "10.0.19045",
  windows: { build: 19045, projectFileSystem: "NTFS" },
};

const failing = (facts: Facts) =>
  evaluate(facts)
    .checks.filter((c) => !c.ok)
    .map((c) => c.id);

describe("--net open on Linux", () => {
  const netOpen = (l: Partial<NonNullable<Facts["linux"]>>) =>
    evaluate({ ...linux, linux: { ...linuxFacts, ...l } }).checks.find((c) => c.id === "net-open");

  it("uses Landlock when the kernel can keep abstract sockets out (ABI 6, Linux 6.12)", () => {
    expect(linuxOpenNetwork({ ...linuxFacts, landlockAbi: 6 })).toBe("landlock");
    expect(linuxOpenNetwork({ ...linuxFacts, landlockAbi: 7 })).toBe("landlock");
    const check = netOpen({ landlockAbi: 6 });
    expect(check?.ok).toBe(true);
    expect(check?.note).toBeUndefined();
    expect(check?.detail).toMatch(/full network.*Landlock ABI 6/);
  });

  it("falls back to the proxy on older kernels, and doctor says so without failing", () => {
    expect(linuxOpenNetwork({ ...linuxFacts, landlockAbi: 5 })).toBe("proxy");
    const check = netOpen({ landlockAbi: 5 });
    expect(check).toMatchObject({ ok: true, note: true });
    expect(check?.detail).toMatch(/web traffic only/);
    expect(check?.hint).toMatch(/ABI 5.*needs ABI 6.*6\.12/);
    expect(check?.hint).toMatch(/ssh/);
    expect(evaluate({ ...linux, linux: { ...linuxFacts, landlockAbi: 5 } }).supported).toBe(true);
  });

  it("falls back to the proxy when Landlock is missing or disabled", () => {
    expect(linuxOpenNetwork({ ...linuxFacts, landlockAbi: undefined })).toBe("proxy");
    expect(netOpen({ landlockAbi: undefined })?.hint).toMatch(/not available/);
  });

  it("falls back to the proxy when doctor could not apply Landlock inside the sandbox", () => {
    expect(linuxOpenNetwork({ ...linuxFacts, landlockAbi: 6, landlockProbe: false })).toBe("proxy");
    expect(netOpen({ landlockAbi: 6, landlockProbe: false })?.hint).toMatch(/could not be applied/);
  });
});

describe("evaluate", () => {
  describe("sandbox start probe (doctor)", () => {
    it("is not reported when it was not run", () => {
      expect(evaluate(mac).checks.map((c) => c.id)).not.toContain("sandbox-start");
      expect(evaluate(linux).checks.map((c) => c.id)).not.toContain("sandbox-start");
    });

    it("passes when a program started under the generated sandbox", () => {
      const report = evaluate({ ...mac, macos: { sandboxExec: true, sandboxProbe: true } });
      expect(report.supported).toBe(true);
      expect(report.checks.map((c) => c.id)).toContain("sandbox-start");
    });

    it("rejects macOS when sandbox-exec exists but programs crash under the profile", () => {
      // Regression: F1, every run aborted while doctor said "ready".
      const report = evaluate({ ...mac, macos: { sandboxExec: true, sandboxProbe: false } });
      expect(report.supported).toBe(false);
      expect(failing({ ...mac, macos: { sandboxExec: true, sandboxProbe: false } })).toEqual([
        "sandbox-start",
      ]);
    });

    it("rejects Linux when bwrap works but the generated arguments do not start", () => {
      expect(failing({ ...linux, linux: { ...linuxFacts, sandboxProbe: false } })).toEqual([
        "sandbox-start",
      ]);
    });
  });

  it("accepts a modern Linux with bubblewrap", () => {
    const report = evaluate(linux);
    expect(report.backend).toBe("linux-bwrap");
    expect(report.supported).toBe(true);
  });

  it("rejects Linux without bubblewrap and says how to get it", () => {
    const report = evaluate({ ...linux, linux: { ...linuxFacts, bwrapVersion: undefined } });
    expect(report.supported).toBe(false);
    expect(report.checks.find((c) => c.id === "bwrap")?.hint).toMatch(/install/i);
  });

  it("rejects bubblewrap older than 0.4", () => {
    expect(failing({ ...linux, linux: { ...linuxFacts, bwrapVersion: "0.3.3" } })).toContain(
      "bwrap",
    );
  });

  it("rejects Linux where user namespaces are switched off", () => {
    expect(failing({ ...linux, linux: { ...linuxFacts, maxUserNamespaces: 0 } })).toContain(
      "userns",
    );
  });

  it("explains Ubuntu's user-namespace restriction without requiring a fix", () => {
    const report = evaluate({
      ...linux,
      linux: { ...linuxFacts, apparmorRestrictsUserns: true },
    });
    expect(report.supported).toBe(false);
    expect(report.checks.find((c) => c.id === "userns")?.hint).toMatch(/AppArmor/);
  });

  it("trusts a successful bwrap probe over the AppArmor setting", () => {
    const report = evaluate({
      ...linux,
      linux: { ...linuxFacts, apparmorRestrictsUserns: true, bwrapProbe: true },
    });
    expect(report.supported).toBe(true);
  });

  it("fails when the bwrap probe fails even if settings look fine", () => {
    expect(failing({ ...linux, linux: { ...linuxFacts, bwrapProbe: false } })).toContain("userns");
  });

  // Bug 1a: the hint must match the cause that failed the check.
  it("blames bwrap, not the namespace limit, when the probe fails with namespaces enabled", () => {
    const report = evaluate({ ...linux, linux: { ...linuxFacts, bwrapProbe: false } });
    const userns = report.checks.find((c) => c.id === "userns");
    expect(userns?.hint).toMatch(/could not create a namespace/);
    expect(userns?.hint).not.toMatch(/max_user_namespaces/);
  });

  it("names the namespace limit only when it really is zero", () => {
    const report = evaluate({ ...linux, linux: { ...linuxFacts, maxUserNamespaces: 0 } });
    expect(report.checks.find((c) => c.id === "userns")?.hint).toMatch(/max_user_namespaces = 0/);
  });

  // Bug 1b: without bubblewrap the namespace check cannot be judged; one cause, one failure.
  it("skips the namespace check when bubblewrap is missing, even under AppArmor", () => {
    const report = evaluate({
      ...linux,
      linux: { ...linuxFacts, bwrapVersion: undefined, apparmorRestrictsUserns: true },
    });
    expect(
      failing({
        ...linux,
        linux: { ...linuxFacts, bwrapVersion: undefined, apparmorRestrictsUserns: true },
      }),
    ).toEqual(["bwrap"]);
    const userns = report.checks.find((c) => c.id === "userns");
    expect(userns).toMatchObject({ ok: true, skipped: true });
    expect(userns?.detail).toMatch(/needs bubblewrap/);
    expect(report.supported).toBe(false);
  });

  it("rejects WSL1", () => {
    expect(failing({ ...linux, linux: { ...linuxFacts, wsl1: true } })).toContain("wsl1");
  });

  it("rejects unsupported CPU architectures", () => {
    expect(failing({ ...linux, arch: "ia32" })).toContain("arch");
  });

  it("accepts macOS 12+ with sandbox-exec", () => {
    expect(evaluate(mac)).toMatchObject({ backend: "macos-seatbelt", supported: true });
  });

  it("rejects macOS 11 (Darwin 20)", () => {
    expect(failing({ ...mac, kernel: "20.6.0" })).toContain("os-version");
  });

  it("rejects macOS without sandbox-exec", () => {
    expect(failing({ ...mac, macos: { sandboxExec: false } })).toContain("sandbox-exec");
  });

  it("checks the Windows build and the project drive's file system", () => {
    expect(failing({ ...win, windows: { build: 17134, projectFileSystem: "NTFS" } })).toContain(
      "os-version",
    );
    expect(failing({ ...win, windows: { build: 19045, projectFileSystem: "exFAT" } })).toContain(
      "filesystem",
    );
  });

  it("is honest that the Windows sandbox is not built yet", () => {
    const report = evaluate(win);
    expect(report.supported).toBe(false);
    expect(failing(win)).toEqual(["backend-ready"]);
  });

  it("rejects platforms it does not know", () => {
    expect(evaluate({ platform: "freebsd", arch: "x64", kernel: "14.0" })).toMatchObject({
      backend: undefined,
      supported: false,
    });
  });
});
