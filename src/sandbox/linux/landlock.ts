import { createRequire } from "node:module";

/**
 * Landlock, the Linux kernel's unprivileged sandboxing feature, used for one
 * thing only: keeping abstract Unix sockets out of reach under `--net open`.
 *
 * Abstract sockets have no file: their names live in the network namespace,
 * which `--net open` shares with the host. An X11 display
 * (`@/tmp/.X11-unix/X0`) is one, and a program connected to it can read
 * keystrokes and take screenshots. Mounts cannot hide them and seccomp
 * cannot see the address, but Landlock ABI 6 (Linux 6.12) can refuse
 * connections to abstract sockets created outside the sandbox.
 *
 * Called through koffi, so no C compiler is needed.
 */

type Koffi = typeof import("koffi");
const require = createRequire(import.meta.url);

/** First Landlock ABI with LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET (Linux 6.12). */
export const SOCKET_SCOPE_MIN_ABI = 6;

// The Landlock system calls have the same numbers on x86_64 and aarch64.
const SYS_LANDLOCK_CREATE_RULESET = 444;
const SYS_LANDLOCK_RESTRICT_SELF = 446;
const LANDLOCK_CREATE_RULESET_VERSION = 1;
const LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET = 1;
const PR_SET_NO_NEW_PRIVS = 38;

/** glibc first, then musl (Alpine). */
const LIBC_NAMES = ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"];

interface Libc {
  syscall: (...args: unknown[]) => number | bigint;
  prctl: (...args: unknown[]) => number;
  close: (fd: number) => number;
}

let libc: Libc | undefined;

function loadLibc(): Libc {
  if (libc) return libc;
  const koffi: Koffi = require("koffi");
  let lastError: unknown;
  for (const name of LIBC_NAMES) {
    try {
      const lib = koffi.load(name);
      libc = {
        syscall: lib.func("long syscall(long number, ...)"),
        prctl: lib.func("int prctl(int option, ...)"),
        close: lib.func("int close(int fd)"),
      };
      return libc;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`could not load the C library: ${String(lastError)}`);
}

/** The kernel's Landlock ABI version, or undefined if Landlock is missing, disabled or cannot be asked. */
export function landlockAbi(): number | undefined {
  try {
    const n = Number(
      loadLibc().syscall(
        SYS_LANDLOCK_CREATE_RULESET,
        "void *",
        null,
        "size_t",
        0,
        "uint32_t",
        LANDLOCK_CREATE_RULESET_VERSION,
      ),
    );
    return n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Whether this ABI can keep abstract sockets out. Pure, for evaluate() and tests. */
export function canScopeSockets(abi: number | undefined): boolean {
  return abi !== undefined && abi >= SOCKET_SCOPE_MIN_ABI;
}

/**
 * Restrict this thread, and every process it starts from now on, so that it
 * cannot connect to abstract Unix sockets created outside. Throws if the
 * kernel refuses: the caller must then not start the tool.
 *
 * Landlock applies per thread. Node starts child processes from the main
 * thread, which is the one calling this, so children inherit it.
 */
export function restrictAbstractSockets(): void {
  const c = loadLibc();
  // struct landlock_ruleset_attr { u64 handled_access_fs; u64 handled_access_net; u64 scoped; }
  const attr = Buffer.alloc(24);
  attr.writeBigUInt64LE(BigInt(LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET), 16);
  const fd = Number(
    c.syscall(SYS_LANDLOCK_CREATE_RULESET, "void *", attr, "size_t", attr.length, "uint32_t", 0),
  );
  if (fd < 0) throw new Error("the kernel refused to create a Landlock ruleset");
  try {
    // Required by landlock_restrict_self for unprivileged processes. bwrap sets it already.
    if (
      c.prctl(
        PR_SET_NO_NEW_PRIVS,
        "unsigned long",
        1,
        "unsigned long",
        0,
        "unsigned long",
        0,
        "unsigned long",
        0,
      ) !== 0
    ) {
      throw new Error("could not set no_new_privs");
    }
    if (Number(c.syscall(SYS_LANDLOCK_RESTRICT_SELF, "int", fd, "uint32_t", 0)) !== 0) {
      throw new Error("the kernel refused to apply the Landlock ruleset");
    }
  } finally {
    c.close(fd);
  }
}
