import type { Report } from "../platform/evaluate.js";
import { describeIssue, type SetupReport } from "../policy/check.js";
import type { SandboxPolicy } from "../policy/resolve.js";

/** Text for `oh-really doctor`. */
export function formatReport(report: Report): string {
  const lines = [`Sandbox backend: ${report.backend ?? "none"}`, ""];
  for (const c of report.checks) {
    const status = c.skipped ? "skip" : !c.ok ? "FAIL" : c.note ? "note" : "ok  ";
    lines.push(`  ${status}  ${c.label}: ${c.detail}`);
    if (c.hint) lines.push(`        ${c.hint}`);
  }
  lines.push(
    "",
    report.supported
      ? "This system is ready: every protection can be enforced."
      : "This system cannot run sandboxed yet. Fix the items marked FAIL, or use --yolo to run without protection.",
  );
  return lines.join("\n") + "\n";
}

/** Text for `oh-really explain <tool>`. */
export function formatExplain(
  tool: string,
  policy: SandboxPolicy,
  sources: string[],
  setup: SetupReport = { issues: [], locked: [] },
): string {
  const list = (paths: string[]) => (paths.length ? paths.map((p) => `  ${p}`) : ["  (nothing)"]);
  const internet = {
    off: "Internet: none",
    open: "Internet: anything (no filtering)",
    allowlist: `Internet: only ${policy.network.allow.join(", ") || "(no sites)"}`,
  }[policy.network.mode];

  return (
    [
      `${tool} can read and change:`,
      ...list(policy.readWrite),
      "",
      `${tool} can read:`,
      ...list(policy.readOnly),
      "  (plus the system files programs need to run)",
      "",
      ...(policy.hidden.length
        ? [`Hidden even inside the folder:`, ...list(policy.hidden), ""]
        : []),
      ...(setup.locked.length
        ? [
            "Locked in place (they hold hidden files, so they cannot be renamed or deleted):",
            ...list(setup.locked),
            "",
          ]
        : []),
      internet,
      // oh-really cannot tell a push from a fetch (bugs.md 27), so it only
      // states what it does: it never hands over SSH keys or git logins.
      "Git push: not blocked, but no SSH keys or git logins are passed in",
      `Environment variables passed: ${policy.envPass.join(", ") || "basics only"}`,
      "",
      ...sources.map((s) => `Settings from: ${s}`),
      ...(setup.issues.length
        ? ["", "Problems with these settings:", ...setup.issues.map((i) => `  ${describeIssue(i)}`)]
        : []),
    ].join("\n") + "\n"
  );
}
