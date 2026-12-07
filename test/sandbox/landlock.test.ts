import { describe, expect, it } from "vitest";
import {
  canScopeSockets,
  landlockAbi,
  SOCKET_SCOPE_MIN_ABI,
} from "../../src/sandbox/linux/landlock.js";

describe("Landlock", () => {
  it("can keep abstract sockets out from ABI 6 (Linux 6.12) on", () => {
    expect(SOCKET_SCOPE_MIN_ABI).toBe(6);
    expect(canScopeSockets(undefined)).toBe(false);
    expect(canScopeSockets(5)).toBe(false);
    expect(canScopeSockets(6)).toBe(true);
    expect(canScopeSockets(8)).toBe(true);
  });

  it.skipIf(process.platform === "linux")("reports no Landlock off Linux, without throwing", () => {
    expect(landlockAbi()).toBeUndefined();
  });

  it.runIf(process.platform === "linux")(
    "asks the kernel for its ABI version without throwing",
    () => {
      const abi = landlockAbi();
      // CI kernels differ; what matters is a sane answer and no crash in koffi.
      expect(abi === undefined || (Number.isInteger(abi) && abi >= 1)).toBe(true);
    },
  );
});
