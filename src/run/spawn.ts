import { spawn } from "node:child_process";
import { constants } from "node:os";

export interface SpawnOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  /** Open file descriptors passed to the child as fd 3, 4, ... (bwrap reads its seccomp filter from one). */
  extraFds?: number[];
}

const FORWARDED = ["SIGTERM", "SIGHUP"] as const;

/**
 * Run a program attached to this terminal and resolve with its exit code
 * (128 + signal number if it was killed, like a shell).
 */
export function spawnInherit(file: string, args: string[], options: SpawnOptions): Promise<number> {
  const { extraFds = [], ...spawnOptions } = options;
  const child = isWindowsScript(file)
    ? spawn(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/s", "/c", `"${[file, ...args].map(quoteWindowsArg).join(" ")}"`],
        {
          ...spawnOptions,
          stdio: "inherit",
          windowsVerbatimArguments: true,
        },
      )
    : spawn(file, args, {
        ...spawnOptions,
        stdio: extraFds.length ? ["inherit", "inherit", "inherit", ...extraFds] : "inherit",
      });

  // Ctrl+C reaches the child directly through the terminal; oh-really must
  // stay alive until the child has exited so it can clean up afterwards.
  const ignore = () => {};
  const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
  const handlers = FORWARDED.map((s) => [s, forward(s)] as const);
  process.on("SIGINT", ignore);
  for (const [signal, handler] of handlers) process.on(signal, handler);

  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      process.off("SIGINT", ignore);
      for (const [s, handler] of handlers) process.off(s, handler);
      resolve(code ?? 128 + signalNumber(signal));
    });
  });
}

const isWindowsScript = (file: string) =>
  process.platform === "win32" && /\.(cmd|bat)$/i.test(file);

/** Quote one argument for cmd.exe + the C runtime's argv parser. */
function quoteWindowsArg(arg: string): string {
  if (arg !== "" && !/[\s"&|<>^()%!]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * The signal's number on this OS, from Node's own table. A crash must show
 * as itself: SIGABRT is 128 + 6 = 134, never folded into a generic 129.
 */
export function signalNumber(signal: NodeJS.Signals | null): number {
  return (signal && constants.signals[signal]) || 1;
}
