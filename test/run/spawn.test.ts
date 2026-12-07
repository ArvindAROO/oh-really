import { constants } from "node:os";
import { describe, expect, it } from "vitest";
import { signalNumber, spawnInherit } from "../../src/run/spawn.js";

describe("signalNumber", () => {
  it("knows every signal this OS has, not just a handful", () => {
    for (const [name, number] of Object.entries(constants.signals)) {
      expect(signalNumber(name as NodeJS.Signals), name).toBe(number);
    }
  });

  it.skipIf(process.platform === "win32")(
    "reports a crash as itself (regression: SIGABRT showed as exit 129 in the macOS review)",
    () => {
      expect(signalNumber("SIGABRT")).toBe(6);
      expect(signalNumber("SIGSEGV")).toBe(11);
      expect(signalNumber("SIGHUP")).toBe(1);
    },
  );

  it("falls back to 1 when there is no signal", () => {
    expect(signalNumber(null)).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("spawnInherit exit codes", () => {
  const run = (script: string) =>
    spawnInherit("/bin/sh", ["-c", script], { cwd: process.cwd(), env: process.env });

  it("passes the exit code through", async () => {
    expect(await run("exit 42")).toBe(42);
  });

  it("turns death by signal into 128 + its number, like a shell", async () => {
    expect(await run("kill -ABRT $$")).toBe(134);
    expect(await run("kill -SEGV $$")).toBe(139);
    expect(await run("kill -TERM $$")).toBe(143);
  });
});
