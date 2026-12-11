import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { TAGLINE } from "../../src/cli/banner.js";
import { runCli } from "../../src/cli/program.js";

async function cli(...argv: string[]) {
  const out = new PassThrough();
  const err = new PassThrough();
  let stdout = "";
  let stderr = "";
  out.on("data", (d) => (stdout += d));
  err.on("data", (d) => (stderr += d));
  const code = await runCli(argv, { stdout: out, stderr: err, cwd: process.cwd() });
  return { code, stdout, stderr };
}

describe("oh-really CLI", () => {
  it("runs a command with --yolo and passes its exit code through", async () => {
    expect((await cli("--yolo", process.execPath, "-e", "process.exit(5)")).code).toBe(5);
  });

  it("passes the tool's own flags through untouched", async () => {
    // `--` is node's own separator here; oh-really must forward it and everything after it.
    const script = "process.exit(process.argv.slice(-3).join(' ') === '--resume -p x' ? 0 : 1)";
    expect(
      (await cli("--yolo", process.execPath, "-e", script, "--", "--resume", "-p", "x")).code,
    ).toBe(0);
  });

  it("exits 127 for a command that does not exist", async () => {
    const result = await cli("--yolo", "no-such-tool-xyz");
    expect(result.code).toBe(127);
    expect(result.stderr).toMatch(/command not found: no-such-tool-xyz/);
  });

  it.runIf(process.platform === "win32")(
    "reports a file that exists but cannot be started, without a stack trace",
    async () => {
      const { mkdtempSync, writeFileSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const file = join(mkdtempSync(join(tmpdir(), "ohr-cli-")), "script-without-extension");
      writeFileSync(file, "#!/bin/sh");
      const result = await cli("--yolo", file);
      expect(result.code).toBe(126);
      expect(result.stderr).toMatch(/could not start/);
    },
  );

  it("explains a tool's rules", async () => {
    const result = await cli("explain", "claude");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("claude can read and change:");
    expect(result.stdout).toContain("api.anthropic.com");
  });

  it("doctor prints the report and exits non-zero when unsupported", async () => {
    const result = await cli("doctor");
    expect(result.stdout).toMatch(/Sandbox backend:/);
    expect(result.code).toBe(result.stdout.includes("FAIL") ? 1 : 0);
  });

  describe("settings that cannot work (bugs.md 23)", () => {
    async function inProject(toml: string, ...argv: string[]) {
      const { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } =
        await import("node:fs");
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const project = realpathSync.native(mkdtempSync(join(tmpdir(), "ohr-cli-setup-")));
      mkdirSync(join(project, "sub"));
      writeFileSync(join(project, ".oh-really.toml"), toml);
      const out = new PassThrough();
      const err = new PassThrough();
      let stdout = "";
      let stderr = "";
      out.on("data", (d) => (stdout += d));
      err.on("data", (d) => (stderr += d));
      try {
        const code = await runCli(argv, { stdout: out, stderr: err, cwd: project });
        return { code, stdout, stderr, project };
      } finally {
        rmSync(project, { recursive: true, force: true });
      }
    }

    it("explain lists the problems", async () => {
      const r = await inProject(
        '[files]\nhidden = ["./", "/etc/oh-really-x"]\n',
        "explain",
        "claude",
      );
      expect(r.stdout).toContain("Problems with these settings:");
      expect(r.stdout).toMatch(/error: .* project folder/);
      expect(r.stdout).toMatch(/note: .*changes nothing/);
    });

    it("explain lists the locked folders on macOS", async () => {
      const r = await inProject('[files]\nhidden = ["./sub/.env"]\n', "explain", "claude");
      if (process.platform === "darwin") {
        expect(r.stdout).toContain("Locked in place");
      } else {
        expect(r.stdout).not.toContain("Locked in place");
      }
    });

    it("doctor checks every profile against this folder and fails on an error", async () => {
      const r = await inProject('[files]\nhidden = ["./"]\n', "doctor");
      expect(r.stdout).toContain("Settings in this folder");
      expect(r.stdout).toMatch(/FAIL {2}claude: .*project folder/);
      expect(r.code).toBe(1);
    });

    it("startup refuses, with exit code 1 and the reason", async () => {
      const r = await inProject('[files]\nhidden = ["./"]\n', process.execPath, "-e", "");
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("these settings cannot work, so nothing was started");
    });
  });

  describe("banner", () => {
    /** Run with stderr pretending to be an interactive terminal and a clean environment. */
    async function cliTty(...argv: string[]) {
      const out = new PassThrough();
      const err = Object.assign(new PassThrough(), { isTTY: true, columns: 120 });
      let stdout = "";
      let stderr = "";
      out.on("data", (d) => (stdout += d));
      err.on("data", (d) => (stderr += d));
      const code = await runCli(argv, { stdout: out, stderr: err, cwd: process.cwd(), env: {} });
      return { code, stdout, stderr };
    }

    it.each([[[]], [["--help"]], [["doctor"]], [["doctor", "--help"]], [["explain", "claude"]]])(
      "is shown on stderr for oh-really's own commands: %j",
      async (argv) => {
        const result = await cliTty(...argv);
        expect(result.stderr).toContain(TAGLINE);
        expect(result.stdout).not.toContain(TAGLINE);
      },
    );

    it("is shown once, even when help is printed", async () => {
      const result = await cliTty("--help");
      expect(result.stderr.split(TAGLINE)).toHaveLength(2);
    });

    it("is never shown when launching a tool", async () => {
      const result = await cliTty("--yolo", process.execPath, "-e", "process.exit(0)");
      expect(result.stderr).not.toContain(TAGLINE);
    });

    it.each([[["-q", "doctor"]], [["doctor", "-q"]], [["--quiet", "--help"]]])(
      "is not shown with --quiet: %j",
      async (argv) => {
        expect((await cliTty(...argv)).stderr).not.toContain(TAGLINE);
      },
    );

    it("is not shown when stderr is not a terminal", async () => {
      expect((await cli("doctor")).stderr).not.toContain(TAGLINE);
    });
  });

  it("rejects an invalid --net value", async () => {
    const result = await cli("--net", "sometimes", "claude");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/off, allowlist, open/);
  });
});
