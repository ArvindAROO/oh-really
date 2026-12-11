import { lockedFolders } from "../../policy/check.js";
import type { SandboxPolicy } from "../../policy/resolve.js";
import type { PathKind } from "../path-kind.js";

export interface SeatbeltExtras {
  /** System locations every program needs to read (runtime, libraries, the tool's install). */
  systemReadOnly: string[];
  /** Private temp folder for this run. */
  tmpDir: string;
  /** Port of the local proxy, used in allowlist mode. */
  proxyPort: number | undefined;
  /** What each read-write grant is on disk. Folders are granted as a subtree; anything else by prefix. */
  kindOf?: (path: string) => PathKind;
}

/** System services nearly every program talks to. Keychain access is left out on purpose. */
const MACH_SERVICES = [
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.logd",
  "com.apple.trustd.agent",
  // Certificate checks for HTTPS. Without it every TLS client fails with
  // "unable to get local issuer certificate" (seen on macOS CI).
  "com.apple.TrustEvaluationAgent",
  "com.apple.FSEvents",
  "com.apple.SystemConfiguration.configd",
  "com.apple.diagnosticd",
];

const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const subpath = (p: string) => `(subpath ${quote(p)})`;
/**
 * `<path>`, anything below it, and the temp files programs write next to a
 * file before renaming them over it (`<path>.tmp`, `<path>.3f9a1c`, `<path>~`).
 * Anchored so that `~/.newtool` does not also grant `~/.newtoolbox`.
 */
const prefix = (p: string) =>
  `(regex #"^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/"/g, '\\"')}(/.*|[.~][^/]*)?$")`;

/**
 * Build a Seatbelt (SBPL) profile. The kernel evaluates rules in order and
 * the last match wins, so hidden paths are denied after all grants.
 */
export function buildSeatbeltProfile(policy: SandboxPolicy, extra: SeatbeltExtras): string {
  const lines = [
    "(version 1)",
    "(deny default)",
    "",
    "; dyld aborts before main unless it can read the root folder itself.",
    "; literal matches only / (top-level names), never what is below it.",
    `(allow file-read* (literal "/"))`,
    "",
    "; processes",
    "(allow process-fork)",
    "(allow process-exec)",
    "(allow signal (target same-sandbox))",
    "; Includes KERN_PROCARGS2, other processes' arguments. No Seatbelt rule",
    "; blocks that call without breaking programs (bugs.md 20).",
    "(allow sysctl-read)",
    "(allow ipc-posix-shm)",
    "(allow pseudo-tty)",
    `(allow mach-lookup ${MACH_SERVICES.map((s) => `(global-name ${quote(s)})`).join(" ")})`,
    "",
    "; metadata (stat, realpath) everywhere; file contents only where granted",
    "(allow file-read-metadata)",
    "",
    "; terminals and devices",
    `(allow file-read* file-write* file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$"))`,
    `(allow file-read* (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/zero"))`,
    "",
    "; system (read-only)",
    ...extra.systemReadOnly.map((p) => `(allow file-read* ${subpath(p)})`),
    "",
    "; granted by the profile",
    ...policy.readOnly.map((p) => `(allow file-read* ${subpath(p)})`),
    ...[...policy.readWrite, extra.tmpDir].map((p) => {
      const isDir =
        p === policy.cwd || p === extra.tmpDir || (extra.kindOf?.(p) ?? "dir") === "dir";
      return `(allow file-read* file-write* ${isDir ? subpath(p) : prefix(p)})`;
    }),
    "",
    "; hidden (must stay after the grants)",
    ...policy.hidden.map((p) => `(deny file-read* file-write* ${subpath(p)})`),
    "; ...and the folders around them cannot be renamed or deleted, or the hidden",
    "; path would move to a name no rule covers (bugs.md 23). literal: the folder",
    "; itself only, so files inside it can still be created and changed.",
    ...lockedFolders(policy, "darwin").map((p) => `(deny file-write* (literal ${quote(p)}))`),
    "",
    "; network",
    ...networkRules(policy.network.mode, extra.proxyPort),
  ];
  return lines.join("\n") + "\n";
}

/**
 * The network switch is about IP traffic only. Unix sockets are files, and
 * `(allow network*)` would also open every socket file on the disk (Docker,
 * ssh-agent), so open mode allows IP and nothing else. This matches Linux,
 * where socket files outside the mounts do not exist inside the sandbox.
 */
function networkRules(
  mode: SandboxPolicy["network"]["mode"],
  proxyPort: number | undefined,
): string[] {
  switch (mode) {
    case "open":
      return [
        `(allow network-outbound (remote ip "*:*"))`,
        `(allow network-bind network-inbound (local ip "*:*"))`,
        "(allow system-socket)",
        "; name lookups go through this socket on macOS",
        `(allow network-outbound (literal "/private/var/run/mDNSResponder"))`,
      ];
    case "allowlist":
      if (proxyPort === undefined) throw new Error("allowlist mode needs a proxy port");
      return [`(allow network-outbound (remote ip "localhost:${proxyPort}"))`];
    case "off":
      return ["; none"];
  }
}
