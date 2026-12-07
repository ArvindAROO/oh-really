/**
 * Entry point used inside the Linux sandbox under `--net open`:
 *   node landlock-main.js -- <command> [args...]
 * Shuts out abstract Unix sockets (see landlock.ts), then runs the command
 * and exits with its exit code. If the restriction cannot be applied, the
 * command never runs.
 */
import { spawnInherit } from "../../run/spawn.js";
import { restrictAbstractSockets } from "./landlock.js";

const [separator, command, ...args] = process.argv.slice(2);
if (separator !== "--" || !command) {
  process.stderr.write("usage: landlock-main -- <command> [args...]\n");
  process.exit(2);
}

try {
  restrictAbstractSockets();
} catch (err) {
  process.stderr.write(
    `oh-really: could not keep local sockets out of the sandbox (${err instanceof Error ? err.message : String(err)}); not starting ${command}\n`,
  );
  process.exit(126);
}

process.exit(await spawnInherit(command, args, { cwd: process.cwd(), env: process.env }));
