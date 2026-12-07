import { describe, expect, it } from "vitest";
import {
  AUDIT_ARCH,
  encode,
  IOCTL_NR,
  type Instruction,
  TIOCLINUX,
  TIOCSTI,
  tiocstiFilter,
} from "../../src/sandbox/linux/seccomp.js";

const ALLOW = 0x7fff0000;
const EPERM = 0x00050001;
const TIOCGWINSZ = 0x5413; // terminal size: what interactive tools really use
const TCGETS = 0x5401;

/**
 * A small classic-BPF interpreter for the three instructions the filter uses,
 * following the kernel's rules: jumps are relative to the next instruction,
 * and a program that runs off the end is invalid.
 */
function run(program: Instruction[], data: { nr: number; arch: number; args?: bigint[] }): number {
  const mem = Buffer.alloc(64);
  mem.writeInt32LE(data.nr | 0, 0);
  mem.writeUInt32LE(data.arch, 4);
  (data.args ?? []).forEach((a, i) => mem.writeBigUInt64LE(a, 16 + 8 * i));
  let acc = 0;
  for (let pc = 0; pc < program.length;) {
    const ins = program[pc];
    if (!ins) break;
    switch (ins.code) {
      case 0x20:
        acc = mem.readUInt32LE(ins.k);
        pc++;
        break;
      case 0x15:
        pc += 1 + (acc === ins.k ? ins.jt : ins.jf);
        break;
      case 0x06:
        return ins.k;
      default:
        throw new Error(`unexpected opcode ${ins.code}`);
    }
  }
  throw new Error("program ran off the end");
}

const filter = tiocstiFilter();
const ioctl = (arch: number, nr: number, request: bigint) =>
  run(filter, { arch, nr, args: [3n, request] });

const abis = [
  ["x86_64", AUDIT_ARCH.x86_64, IOCTL_NR.x86_64],
  ["x32", AUDIT_ARCH.x86_64, IOCTL_NR.x32],
  ["i386", AUDIT_ARCH.i386, IOCTL_NR.i386],
  ["aarch64", AUDIT_ARCH.aarch64, IOCTL_NR.aarch64],
  ["arm", AUDIT_ARCH.arm, IOCTL_NR.arm],
] as const;

describe("TIOCSTI seccomp filter", () => {
  for (const [name, arch, nr] of abis) {
    describe(name, () => {
      it("blocks TIOCSTI and TIOCLINUX", () => {
        expect(ioctl(arch, nr, BigInt(TIOCSTI))).toBe(EPERM);
        expect(ioctl(arch, nr, BigInt(TIOCLINUX))).toBe(EPERM);
      });

      it("cannot be bypassed by setting the high 32 bits of the request", () => {
        expect(ioctl(arch, nr, (1n << 32n) | BigInt(TIOCSTI))).toBe(EPERM);
        expect(ioctl(arch, nr, 0xffffffff00000000n | BigInt(TIOCSTI))).toBe(EPERM);
      });

      it("allows the terminal ioctls interactive tools need", () => {
        expect(ioctl(arch, nr, BigInt(TIOCGWINSZ))).toBe(ALLOW);
        expect(ioctl(arch, nr, BigInt(TCGETS))).toBe(ALLOW);
      });
    });
  }

  it("allows every other system call, even with TIOCSTI's value as an argument", () => {
    // x86_64 write(2) is 1, read(2) is 0; aarch64 openat is 56.
    expect(run(filter, { arch: AUDIT_ARCH.x86_64, nr: 1, args: [1n, BigInt(TIOCSTI)] })).toBe(
      ALLOW,
    );
    expect(run(filter, { arch: AUDIT_ARCH.x86_64, nr: 0 })).toBe(ALLOW);
    expect(run(filter, { arch: AUDIT_ARCH.aarch64, nr: 56 })).toBe(ALLOW);
  });

  it("does not confuse ABIs: x86_64 ioctl's number is a different call on i386", () => {
    // i386 syscall 16 is lchown, not ioctl.
    expect(run(filter, { arch: AUDIT_ARCH.i386, nr: 16, args: [0n, BigInt(TIOCSTI)] })).toBe(ALLOW);
  });

  it("refuses system calls from an ABI it does not know", () => {
    expect(run(filter, { arch: 0x12345678, nr: 1 })).toBe(EPERM);
  });

  it("encodes as struct sock_filter: 8 bytes per instruction, little-endian", () => {
    const bytes = encode(filter);
    expect(bytes.length).toBe(filter.length * 8);
    const first = filter[0];
    expect(bytes.readUInt16LE(0)).toBe(first?.code);
    expect(bytes.readUInt32LE(4)).toBe(first?.k);
    // The kernel limit is 4096 instructions; this one is tiny.
    expect(filter.length).toBeLessThan(64);
  });
});
