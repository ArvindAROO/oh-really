import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  type Stats,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import writeFileAtomic from "write-file-atomic";

export interface StageOptions {
  /** The user's real home folder. */
  realHome: string;
  /** Private folder that becomes the home inside the sandbox. */
  stagedHome: string;
  /** Read-write grants. Only those inside the home that are files or do not exist yet are staged. */
  grants: string[];
}

interface Entry {
  real: string;
  staged: string;
  /** Content at start, or undefined if the grant did not exist yet. */
  original: Buffer | undefined;
}

export interface Staged {
  entries: Entry[];
}

/**
 * Why staging exists: a single file bind-mounted into the sandbox cannot be
 * replaced by rename (EBUSY), which is how most programs save settings
 * safely. So granted files are copied into a private home before the run
 * and copied back afterwards. Grants that do not exist yet are watched, so
 * a tool's first run can create its config. Existing folders are not staged;
 * they are mounted live, where renames work.
 */
export function stageIn({ realHome, stagedHome, grants }: StageOptions): Staged {
  mkdirSync(stagedHome, { recursive: true });
  const entries: Entry[] = [];
  for (const real of grants) {
    const rel = relative(realHome, real);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) continue;
    const kind = hostKindOf(real);
    if (kind === "dir") continue;

    const staged = join(stagedHome, rel);
    mkdirSync(dirname(staged), { recursive: true });
    if (kind === "file") {
      copyFileSync(real, staged);
      entries.push({ real, staged, original: readFileSync(real) });
    } else {
      entries.push({ real, staged, original: undefined });
    }
  }
  return { entries };
}

export interface StageOutResult {
  /** Real paths written. */
  written: string[];
  /**
   * Staged paths left as they were because they were not a regular file or
   * folder (links, FIFOs, sockets, devices). Copying one back would follow it
   * on the host, outside the sandbox.
   */
  skipped: string[];
}

/**
 * Copy changes back to the real home.
 * A copy the tool deleted is never turned into a deletion of the real file.
 * Changes made outside the sandbox during the run are overwritten (by design).
 *
 * This runs on the host, outside the sandbox, on paths the tool controlled,
 * so nothing here may follow a link: everything is checked with lstat, and
 * only regular files and folders are copied.
 */
export function stageOut({ entries }: Staged): StageOutResult {
  const written: string[] = [];
  const skipped: string[] = [];
  for (const { real, staged, original } of entries) {
    const kind = kindOf(staged);
    if (kind === "missing") continue;
    if (kind === "other") {
      skipped.push(staged);
      continue;
    }
    if (kind === "dir") {
      if (original !== undefined) continue; // was a file; a folder in its place is not copied back
      if (existsSync(real)) continue; // appeared on the host during the run; never merge into it
      cpSync(staged, real, {
        recursive: true,
        errorOnExist: true,
        force: false,
        filter: (src) => {
          if (kindOf(src) !== "other") return true;
          skipped.push(src);
          return false;
        },
      });
      written.push(real);
      continue;
    }
    const content = readFileSync(staged);
    if (original !== undefined && content.equals(original)) continue;
    atomicWrite(real, content);
    written.push(real);
  }
  return { written, skipped };
}

/**
 * Settings files often hold login tokens, so a new one is private to the
 * user. The tool cannot choose this: it only controlled its staged copy.
 */
const NEW_FILE_MODE = 0o600;

/**
 * Replace the real file by write-temp-then-rename (write-file-atomic). An
 * existing file keeps its permissions and owner: a fresh temp file would get
 * default permissions, usually 0644, and make a 0600 token file readable by
 * every user on the machine. A real file that is a link the user made
 * (dotfile managers) is written through, so the link survives.
 */
function atomicWrite(path: string, content: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileAtomic.sync(path, content, existsSync(path) ? {} : { mode: NEW_FILE_MODE });
}

/**
 * For the user's real home, before the run: follows links, since the user
 * made them (dotfile managers link settings files).
 */
function hostKindOf(path: string): "file" | "dir" | "missing" {
  if (!existsSync(path)) return "missing";
  return statSync(path).isDirectory() ? "dir" : "file";
}

/** For paths the tool controlled. Never follows links: a link is "other", whatever it points to. */
function kindOf(path: string): "file" | "dir" | "other" | "missing" {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch {
    return "missing";
  }
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "dir";
  return "other";
}
