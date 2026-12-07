import { lstatSync } from "node:fs";

/**
 * Hidden files that also exist under another name (hard links). Both
 * backends hide a path, not a file: a second name for the same file, made
 * before the run, reads it anyway. The sandbox cannot make new hard links
 * itself, so only links that already exist matter. Finding every other name
 * would mean scanning the whole disk, so oh-really can only warn.
 */
export function hiddenWithHardLinks(
  hidden: string[],
  linkCount: (path: string) => number | undefined = defaultLinkCount,
): { path: string; links: number }[] {
  const found: { path: string; links: number }[] = [];
  for (const path of hidden) {
    const links = linkCount(path);
    if (links !== undefined && links > 1) found.push({ path, links });
  }
  return found;
}

/** Link count of a regular file; undefined for folders, links and missing paths. */
function defaultLinkCount(path: string): number | undefined {
  try {
    const stats = lstatSync(path);
    return stats.isFile() ? stats.nlink : undefined;
  } catch {
    return undefined;
  }
}
