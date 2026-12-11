import { posix, win32 } from "node:path";
import type { SandboxPolicy } from "./resolve.js";

export interface SetupIssue {
  /** error: refuse to start. warning: works, but not as the settings suggest. note: has no effect. */
  level: "error" | "warning" | "note";
  message: string;
}

export interface SetupReport {
  issues: SetupIssue[];
  /**
   * Folders that must not be renamed or deleted during the run (macOS), because
   * a hidden path sits inside them. See `lockedFolders`.
   */
  locked: string[];
}

const pathsFor = (platform: NodeJS.Platform) => (platform === "win32" ? win32 : posix);

/** Whether `child` is `parent` or somewhere below it. */
function inside(child: string, parent: string, path: typeof posix): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Folders a tool must not rename or delete, so that a hidden path cannot be
 * moved to a name no rule covers (bugs.md 23).
 *
 * Hiding works by path on macOS. Renaming `sub` to `s2` moves `sub/.env` to
 * `s2/.env`, which nothing hides, and the project grant then lets the tool
 * read it. A rename needs both the old and the new name to be writable, so
 * only folders inside a read-write grant can be moved. For each hidden path
 * inside one, every folder from its parent up to the outermost read-write
 * grant around it is locked, that grant included: the project folder itself
 * could otherwise be moved into the tool's home, which is writable too.
 */
export function lockedFolders(policy: SandboxPolicy, platform: NodeJS.Platform): string[] {
  const path = pathsFor(platform);
  const locked = new Set<string>();
  for (const hidden of policy.hidden) {
    const around = policy.readWrite.filter((g) => g !== hidden && inside(hidden, g, path));
    if (around.length === 0) continue;
    const outermost = around.reduce((a, b) => (a.length <= b.length ? a : b));
    for (let dir = path.dirname(hidden); inside(dir, outermost, path); dir = path.dirname(dir)) {
      locked.add(dir);
      if (dir === outermost) break;
    }
  }
  return [...locked].sort();
}

/**
 * Settings that cannot work as written. Shown by `explain` and `doctor`, and
 * checked at startup, where an error stops the run.
 */
export function checkSetup(policy: SandboxPolicy, platform: NodeJS.Platform): SetupReport {
  const path = pathsFor(platform);
  const issues: SetupIssue[] = [];
  const granted = [...policy.readWrite, ...policy.readOnly];
  for (const hidden of policy.hidden) {
    if (inside(policy.cwd, hidden, path)) {
      issues.push({
        level: "error",
        message: `${hidden} is hidden, but it is or contains the project folder: the tool would have nothing to work on. Remove it from "hidden".`,
      });
      continue;
    }
    for (const grant of granted) {
      if (grant === policy.cwd || grant === policy.toolHome) continue;
      if (inside(grant, hidden, path)) {
        issues.push({
          level: "warning",
          message: `${grant} is granted, but it is also hidden${grant === hidden ? "" : ` (inside ${hidden})`}. Hidden wins: the tool cannot reach it.`,
        });
      }
    }
    if (!granted.some((g) => inside(hidden, g, path))) {
      issues.push({
        level: "note",
        message: `${hidden} is hidden, but it is outside every folder the tool can reach, so hiding it changes nothing.`,
      });
    }
  }
  return { issues, locked: platform === "darwin" ? lockedFolders(policy, platform) : [] };
}

/** One line per issue, for startup and `explain`. */
export function describeIssue(issue: SetupIssue): string {
  return `${issue.level === "error" ? "error" : issue.level}: ${issue.message}`;
}
