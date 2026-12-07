import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SandboxPolicy } from "../policy/resolve.js";
import { execRoots } from "../run/executable.js";
import { buildBwrapArgs } from "../sandbox/linux/bwrap.js";
import { encode, tiocstiFilter } from "../sandbox/linux/seccomp.js";
import { buildSeatbeltProfile } from "../sandbox/macos/seatbelt.js";
import { pathKind } from "../sandbox/path-kind.js";
import { SYSTEM_READ_ONLY } from "../sandbox/system-paths.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const LANDLOCK_MAIN = fileURLToPath(new URL("../sandbox/linux/landlock-main.js", import.meta.url));

export interface ProbeOptions {
  /**
   * Linux: run as `--net open` does on kernels with Landlock socket scoping,
   * through landlock-main.js, which refuses to start anything if the kernel
   * will not apply the restriction.
   */
  openWithLandlock?: boolean;
}

/**
 * Start `true` under a sandbox built by the same generators a real run uses,
 * with no grants and no network. Checking that bwrap or sandbox-exec exists
 * is not enough: a profile the kernel rejects, or one under which programs
 * crash before main, makes every run fail while the tools look installed.
 *
 * Returns undefined when it was not tried (unsupported platform, or no
 * `true` to run).
 */
export function probeSandbox(
  platform: NodeJS.Platform = process.platform,
  options: ProbeOptions = {},
): boolean | undefined {
  if (platform !== "darwin" && platform !== "linux") return undefined;
  if (options.openWithLandlock && platform !== "linux") return undefined;
  const truePath = ["/usr/bin/true", "/bin/true"].find((p) => existsSync(p));
  if (!truePath) return undefined;

  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "oh-really-probe-")));
  let fd: number | undefined;
  try {
    const project = join(dir, "project");
    const home = join(dir, "home");
    mkdirSync(project);
    mkdirSync(home);
    const policy: SandboxPolicy = {
      cwd: project,
      toolHome: project,
      readWrite: [project],
      readOnly: [],
      hidden: [],
      network: { mode: options.openWithLandlock ? "open" : "off", allow: [] },
      envPass: [],
      gitPush: false,
    };
    const systemReadOnly = [
      ...(SYSTEM_READ_ONLY[platform] ?? []),
      ...(options.openWithLandlock
        ? [
            ...execRoots({
              executable: truePath,
              nodeExecPath: process.execPath,
              realpath: (p) => realpathSync.native(p),
            }),
            PACKAGE_ROOT,
          ]
        : []),
    ];
    const run = (file: string, args: string[], extraFds: number[] = []) => {
      execFileSync(file, args, {
        cwd: project,
        stdio: ["ignore", "ignore", "ignore", ...extraFds],
        timeout: 10000,
      });
      return true;
    };

    if (platform === "darwin") {
      const profile = buildSeatbeltProfile(policy, {
        systemReadOnly,
        tmpDir: dir,
        proxyPort: undefined,
        kindOf: pathKind,
      });
      return run("/usr/bin/sandbox-exec", ["-p", profile, "--", truePath]);
    }

    const filter = join(dir, "seccomp.bpf");
    writeFileSync(filter, encode(tiocstiFilter()));
    const emptyFile = join(dir, "empty");
    writeFileSync(emptyFile, "");
    fd = openSync(filter, "r");
    const args = buildBwrapArgs(
      policy,
      {
        home,
        systemReadOnly,
        tmpDir: dir,
        emptyFile,
        proxySocket: undefined,
        seccompFd: 3,
        kindOf: pathKind,
      },
      options.openWithLandlock ? process.execPath : truePath,
      options.openWithLandlock ? [LANDLOCK_MAIN, "--", truePath] : [],
    );
    return run("bwrap", args, [fd]);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
