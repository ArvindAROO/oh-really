/**
 * A seccomp filter, as the raw classic-BPF program bwrap's `--seccomp FD`
 * reads, that blocks the two ioctls that push input into a terminal:
 *
 * - TIOCSTI: "simulate terminal input". Without it blocked, a sandboxed
 *   process shares the user's terminal and can type commands that the
 *   user's shell runs after the tool exits, outside the sandbox.
 * - TIOCLINUX: the Linux console's equivalent (paste selection).
 *
 * The same filter Flatpak uses. Everything else is allowed. Built by hand so
 * no C compiler or libseccomp is needed.
 *
 * The program checks the architecture first: an x86_64 process can also make
 * i386 and x32 system calls, where ioctl has other numbers, and an arm64
 * process can make 32-bit ARM ones. Missing one would let the call through.
 */

// struct seccomp_data { int nr; __u32 arch; __u64 instruction_pointer; __u64 args[6]; }
const OFFSET_NR = 0;
const OFFSET_ARCH = 4;
/** Low 32 bits of args[1] on little-endian machines (x86 and ARM both are). */
const OFFSET_ARG1_LOW = 16 + 8;

// Classic BPF opcodes.
const LD_W_ABS = 0x20; // BPF_LD | BPF_W | BPF_ABS
const JEQ_K = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const RET_K = 0x06; // BPF_RET | BPF_K

const RET_ALLOW = 0x7fff0000; // SECCOMP_RET_ALLOW
const EPERM = 1;
const RET_EPERM = 0x00050000 | EPERM; // SECCOMP_RET_ERRNO | EPERM

export const AUDIT_ARCH = {
  x86_64: 0xc000003e,
  i386: 0x40000003,
  aarch64: 0xc00000b7,
  arm: 0x40000028,
} as const;

/** ioctl's system call number for each ABI. x32 shares x86_64's arch value. */
export const IOCTL_NR = {
  x86_64: 16,
  x32: 0x40000000 + 514,
  i386: 54,
  aarch64: 29,
  arm: 54,
} as const;

export const TIOCSTI = 0x5412;
export const TIOCLINUX = 0x541c;

/** One classic-BPF instruction, before jump labels are resolved. */
type Op =
  | { code: number; k: number }
  | { code: typeof JEQ_K; k: number; jt: string | 0; jf: string | 0 }
  | { label: string };

export interface Instruction {
  code: number;
  jt: number;
  jf: number;
  k: number;
}

/** The filter as instructions; exported so tests can run it. */
export function tiocstiFilter(): Instruction[] {
  const ld = (k: number): Op => ({ code: LD_W_ABS, k });
  const jeq = (k: number, jt: string | 0, jf: string | 0 = 0): Op => ({ code: JEQ_K, k, jt, jf });
  const ret = (k: number): Op => ({ code: RET_K, k });
  const label = (name: string): Op => ({ label: name });

  return assemble([
    ld(OFFSET_ARCH),
    jeq(AUDIT_ARCH.x86_64, "x86_64"),
    jeq(AUDIT_ARCH.i386, "i386"),
    jeq(AUDIT_ARCH.aarch64, "aarch64"),
    jeq(AUDIT_ARCH.arm, "arm"),
    // An ABI this filter does not know cannot occur on a supported machine;
    // refuse everything rather than let it through unchecked.
    ret(RET_EPERM),

    label("x86_64"),
    ld(OFFSET_NR),
    jeq(IOCTL_NR.x86_64, "ioctl"),
    jeq(IOCTL_NR.x32, "ioctl"),
    ret(RET_ALLOW),

    label("i386"),
    ld(OFFSET_NR),
    jeq(IOCTL_NR.i386, "ioctl"),
    ret(RET_ALLOW),

    label("aarch64"),
    ld(OFFSET_NR),
    jeq(IOCTL_NR.aarch64, "ioctl"),
    ret(RET_ALLOW),

    label("arm"),
    ld(OFFSET_NR),
    jeq(IOCTL_NR.arm, "ioctl"),
    ret(RET_ALLOW),

    // The kernel reads an ioctl request as a 32-bit unsigned int, so only
    // the low 32 bits are compared: setting high bits cannot get around it.
    label("ioctl"),
    ld(OFFSET_ARG1_LOW),
    jeq(TIOCSTI, "deny"),
    jeq(TIOCLINUX, "deny"),
    ret(RET_ALLOW),

    label("deny"),
    ret(RET_EPERM),
  ]);
}

/** Resolve labels into the relative jump offsets classic BPF uses. */
function assemble(ops: Op[]): Instruction[] {
  const at = new Map<string, number>();
  let n = 0;
  for (const op of ops) {
    if ("label" in op) at.set(op.label, n);
    else n++;
  }
  const out: Instruction[] = [];
  for (const op of ops) {
    if ("label" in op) continue;
    const here = out.length;
    const offset = (target: string | 0 | undefined): number => {
      if (target === 0 || target === undefined) return 0;
      const to = at.get(target);
      if (to === undefined) throw new Error(`unknown label ${target}`);
      const jump = to - here - 1;
      if (jump < 0 || jump > 255) throw new Error(`jump to ${target} out of range`);
      return jump;
    };
    const jt = "jt" in op ? offset(op.jt) : 0;
    const jf = "jf" in op ? offset(op.jf) : 0;
    out.push({ code: op.code, jt, jf, k: op.k >>> 0 });
  }
  return out;
}

/** Encode as `struct sock_filter[]`: u16 code, u8 jt, u8 jf, u32 k, in the machine's byte order. */
export function encode(program: Instruction[]): Buffer {
  const buf = Buffer.alloc(program.length * 8);
  program.forEach(({ code, jt, jf, k }, i) => {
    buf.writeUInt16LE(code, i * 8);
    buf.writeUInt8(jt, i * 8 + 2);
    buf.writeUInt8(jf, i * 8 + 3);
    buf.writeUInt32LE(k, i * 8 + 4);
  });
  return buf;
}
