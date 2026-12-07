import { statSync } from "node:fs";
import path from "node:path";
import which from "which";

/**
 * Locate a command on PATH (honouring PATHEXT on Windows) with the `which`
 * package npm itself uses. Always returns an absolute path: the sandbox
 * backends mount the tool's folder by path, and a relative one would land in
 * the wrong place.
 *
 * Two things `which` does differently are corrected here:
 * - On Windows it always looks in the current folder first, as cmd.exe
 *   does. A project could then shadow the real tool with its own
 *   `claude.cmd`, so only matches from a PATH folder count.
 * - It resolves relative paths against process.cwd(), not the folder given.
 */
export function findExecutable(
  command: string,
  env: Record<string, string | undefined>,
  cwd: string = process.cwd(),
): string | undefined {
  const explicit = /[\\/]/.test(command);
  const dirs = (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.resolve(cwd, dir));

  const found =
    which.sync(explicit ? path.resolve(cwd, command) : command, {
      path: dirs.join(path.delimiter),
      ...(env.PATHEXT ? { pathExt: env.PATHEXT } : {}),
      all: true,
      nothrow: true,
    }) ?? [];
  if (explicit) {
    // A path the user typed that exists but is not runnable (no execute bit,
    // no PATHEXT extension) is passed on, so starting it reports "could not
    // start" with the reason instead of a misleading "command not found".
    const file = path.resolve(cwd, found[0] ?? command);
    return isFile(file) ? file : undefined;
  }
  const match = found.find((file) => dirs.includes(path.dirname(file)));
  return match === undefined ? undefined : path.resolve(cwd, match);
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export interface ExecRootsInput {
  /** The executable as found on PATH (may be a link or shim). */
  executable: string;
  /** process.execPath of the Node running the tool. */
  nodeExecPath: string;
  realpath: (p: string) => string;
}

/**
 * Folders the sandbox must be able to read for the tool to start at all:
 * where it was found, where its code really lives, and the Node runtime.
 * For npm-installed tools that is the whole `node_modules` it sits in,
 * since packages load their dependencies from siblings. All read-only.
 */
export function execRoots({ executable, nodeExecPath, realpath }: ExecRootsInput): string[] {
  const p = /^[A-Za-z]:[\\/]|\\/.test(executable) ? path.win32 : path.posix;
  const real = realpath(executable);
  const parts = real.split(/[\\/]/);
  const nm = parts.indexOf("node_modules");
  const codeRoot = nm === -1 ? p.dirname(real) : parts.slice(0, nm + 1).join(p.sep);

  const nodeDir = p.dirname(nodeExecPath);
  const nodeRoot = p.basename(nodeDir) === "bin" ? p.dirname(nodeDir) : nodeDir;

  return [...new Set([p.dirname(executable), codeRoot, nodeRoot])];
}
