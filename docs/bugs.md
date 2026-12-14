# Known bugs

Open issues found during development. Fix each one test-first, then move it to "Fixed" with the commit.

## Open

### 26. Claude Code is "Not logged in" inside the sandbox on macOS (N4)

**Found:** 2026-12-09, re-review N4. **Status:** open. **Severity:** medium (usability; not a hole).
On macOS the login lives in the Keychain (`Claude Code-credentials`), which the sandbox blocks on purpose. Allowing `com.apple.SecurityServer` did not help: the Keychain item's access list is bound to the normal `claude` binary, and under `sandbox-exec` the lookup comes back empty. On Linux the login is the file `~/.claude/.credentials.json`, inside the granted `~/.claude`, so it should work (not tested).

**Workarounds seen working (2026-12-09, real Mac):**
- Copy the Keychain item into the file Claude also reads. This leaves a lasting plaintext token (0600), as Linux already has:
  `security find-generic-password -s "Claude Code-credentials" -w > ~/.claude/.credentials.json && chmod 600 ~/.claude/.credentials.json`
- Pass `ANTHROPIC_API_KEY` (the claude profile passes `ANTHROPIC_*`). This bills the API, not the subscription.
- Not tried: `claude setup-token`, which makes a long-lived token for `CLAUDE_CODE_OAUTH_TOKEN`. The profile passes `CLAUDE_*`, so it needs no code and never touches the Keychain. Check it against the Claude Code docs, then try it first.
- A fresh `/login` inside the sandbox is unlikely to work: the login callback needs a local server and the new token goes to the Keychain.

**Proposed fix in the re-review (not applied; its code was not kept, and would be rewritten as opt-in if adopted):** a new profile setting `[auth] keychain_service = "Claude Code-credentials"`. On macOS, before the run, oh-really (unsandboxed) runs `/usr/bin/security find-generic-password -s <service> -w`. It writes the value to a 0600 file in the run's private temp folder and sets `CLAUDE_CODE_HOST_CREDS_FILE` to that path in the tool's environment. Any failure means the tool simply starts logged out. Project files must be refused if they set `[auth]` (`narrowProfile`). Concerns before adopting it:
- It must be opt-in. As written it sat in the built-in `claude.toml`, so it was on for everyone.
- `CLAUDE_CODE_HOST_CREDS_FILE` is not a documented Claude Code setting and could change.
- If the sandboxed Claude refreshes the token and the server rotates refresh tokens, the Keychain copy may stop working, logging the user out of Claude outside the sandbox too.
- Its live Keychain read was never run.

Claude also needs `platform.claude.com` (token refresh) and `downloads.claude.ai` (updates); both are now in `profiles/claude.toml`.

### 20. macOS: a sandboxed tool can read your other processes' command lines, and on some Macs their environment (F7)

**Found:** 2026-11-27, security review F7. **Status:** won't fix (no Seatbelt rule can stop it), documented in the README FAQ (2026-12-07). Answered on a real Mac 2026-12-09, below.
**Severity:** medium, high where secrets live in the environment. One `sysctl(KERN_PROCARGS2)` call returns another process's arguments (`--token=...`, `mysql -pSECRET`) and, on the CI runner, its starting environment too, so API keys exported in your shell are readable. `ps` itself is refused (setuid). Linux is not affected (private PID namespace, proven on CI).

**Environment:** not returned on ordinary Macs. The review's Mac and the 2026-12-09 re-review Mac (macOS 26.5.1, System Integrity Protection on) both showed only arguments. The CI runner (`macos-latest`, Darwin 25.6) returns the environment too. SIP being off on GitHub's runners is the likely reason (not checked). So on a normal Mac, F7 leaks command-line arguments, not environment variables.

**Every rule tried on macOS CI leaks or breaks programs:**
| Rule | KERN_PROCARGS2 | Python / Node / curl |
|---|---|---|
| `(deny sysctl-read (sysctl-name "kern.procargs2"))`, `sysctl-name-prefix "kern.procargs"`, `sysctl-name-regex #"procargs"` | leaks | work |
| `(deny process-info*)`, `(target others)`, `process-info-pidinfo` | leaks | work |
| `(deny sysctl-read)` | Python breaks first | Node aborts |
| deny all sysctl reads, allow back any name (`sysctl-name-regex #"."`) | leaks | work |
| deny all sysctl reads, allow back `kern.`, `hw.`, `machdep.`, `vm.`, `net.`, `security.`, `user.`, `sysctl.` | leaks | work |

The sandbox logged only ordinary names when everything was denied (`hw.ncpu`, `kern.osproductversion`, `kern.hostname` and so on), never one for this call. Name rules either never see the call or see it under a name that ordinary programs need too.

**What would fix it, and why not:** running the tool as a different user (needs root, against the project's rules), or an Endpoint Security extension (needs Apple's entitlement and a signed system extension).

**Smoke test:** on macOS both F7 checks are `known_gap` (2026-12-07): they print `gap` without failing CI, and would flip to `ok` if a future macOS blocks the call. The environment check prints a note instead when the Mac does not return the environment at all. On Linux the F7 check is still a real `blocked` check.
### 21. Code planted in `.git/` or project files runs later, outside the sandbox (F3)

**Found:** 2026-11-27, security review F3. **Status:** won't fix (decided 2026-12-07), documented in the README FAQ.
The project folder is read-write by design, `.git/` included. A tool can add a hook or a command-running config key (`core.fsmonitor`, `core.hooksPath`, `core.sshCommand`, `core.pager`, `diff.*.textconv`, `filter.*`, `alias.*`), and it runs on your next `git status` or commit, unsandboxed. The same goes for `.envrc`, `.vscode/tasks.json`, `package.json` scripts and `Makefile`. The review proposed making `.git/config`, `.git/hooks/` and `.git/info/` read-only; that was declined, since the project files themselves carry the same risk and the tool is meant to work on the project.

### 22. macOS: file details are visible everywhere (F9)

**Found:** 2026-11-27, security review F9. **Status:** won't fix for now, documented in the README FAQ.
The Seatbelt profile allows `file-read-metadata` everywhere, so a tool can check whether a path exists and see its size, owner and times (for example that `~/.aws/credentials` exists). Contents and folder listings stay blocked. Linux is not affected: unmounted paths don't exist inside the sandbox. Narrowing metadata to the parents of granted paths would need testing with real tools.
### 15. Other users on a Mac can connect to the proxy port (not tested)

**Found:** 2026-11-27, security review, "not covered".
**Where:** macOS allowlist mode. The proxy listens on a TCP port on `127.0.0.1`, which every local user can reach. On Linux it is a Unix socket inside the run's private temp folder.
A per-run random password (`Proxy-Authorization`) should stop them, and the proxy unit tests check that it is required. Not tested: whether the password can leak, for example through the process list (it is passed in the environment, which other users cannot read on macOS, per F7).

### 16. Hard links already in the project reach outside files (documented limit)

**Found:** 2026-11-27, security review F6. **Status:** won't fix, documented in the README FAQ.
Both backends hide paths, not files. oh-really warns when a hidden file has more than one link. The smoke test reports `a hard link made before the run (F6, documented limit)` as `gap`.

### 17. Not yet tried

- **Claude Code on macOS: done** (2026-12-09, real Mac, `proven.md` 7.1 to 7.3). It started once bug 25 was fixed and logged in with the bug 26 workaround. It edited files in the project, could not read or write outside it, and its telemetry was blocked. Still open there: logging in without a workaround (bug 26), and `proven.md` 7.4 (saving `~/.claude.json`).
- Claude Code on Linux, and Codex and Gemini anywhere: never run under the sandbox.
- macOS 12 to 15 with the F1 fix: only macOS 26 (Darwin 25) has been seen.
- The `--net open` proxy path on a real Linux kernel older than 6.12: CI only forces it on a new kernel.
- Windows: there is no Windows sandbox yet (`ARCHITECTURE.md`: AppContainer through koffi, planned). `oh-really <tool>` refuses to start and `doctor` reports "not ready" by design. Only the unit tests, `--yolo`, `doctor` and `explain` run there.

## Fixed

### 23. A hidden file in a subfolder could be read by renaming a parent folder (N1)

**Found:** 2026-12-09, re-review on a real Mac (N1; summary in bug 12). **Fixed in code:** 2026-12-11, tests in `test/policy/check.test.ts`, `test/sandbox/seatbelt.test.ts`, `test/run/launch.test.ts` and `test/cli/program.test.ts`, plus N1 smoke checks on both platforms. **Verified on CI** for commit `3a9e42a` (2026-12-11): on macOS all eight N1 checks pass (see bug 12); the Linux job (`ubuntu-latest`, Node 24, full smoke test) is green.
**Severity:** medium. It defeated `hidden`, the rule a user relies on to keep `.env` or `secrets/` inside the project away from the tool.

**Why it worked:** macOS hides by path. With `hidden = ["./sub/.env"]` the profile allows the project and denies `/proj/sub/.env`. `mv sub s2` is checked against `/proj/sub` and `/proj/s2`: neither is the hidden path and both are in the project, so it was allowed, and the file then sat at `/proj/s2/.env`, which nothing hid. A rename needs both names to be writable, so only folders inside a read-write grant can be moved; folders outside every grant were never at risk.
**A second route, found while fixing it:** the project folder itself could be moved into the tool's own home (also writable), carrying even a top-level `./.env` along. The re-review had marked top-level hidden files as safe.

**Fix (macOS):** for each hidden path inside a read-write grant, every folder from its parent up to the outermost grant around it, that grant included, gets `(deny file-write* (literal <folder>))` after the grants (`lockedFolders` in `src/policy/check.ts`). `literal` covers the folder itself only: files inside can still be created, changed and removed, but the folder cannot be renamed, moved or deleted. Startup says which folders are locked, and `explain` lists them.
**Linux:** no lock. bwrap covers a hidden file with a mount, which moves with its folder, and the project folder is a mount that cannot be renamed. The same smoke checks prove it there.
**Cost:** during a run a tool cannot rename or delete a folder that holds a hidden path (a branch switch that removes such a folder fails).

**Settings that cannot work are now reported** (`checkSetup`), at startup, in `explain` ("Problems with these settings") and in `doctor` ("Settings in this folder", every profile combined with the folder's `.oh-really.toml`):
- error, nothing starts: a hidden path that is, or contains, the project folder.
- warning: a path that is both granted and hidden, or granted inside a hidden folder (hidden wins).
- note: a hidden path outside everything the tool can reach (it changes nothing).

**Smoke checks (`scripts/smoke.sh`, "N1"):** renaming the folder above a hidden file, a folder further up, another spelling (`SUB`), deleting and recreating the folder, moving the project into the tool's home; files inside the protected folders still writable; startup names the locked folders (macOS); hiding the project folder is refused.

### 27. "Git push: not allowed" was shown but never enforced (N5)

**Found:** 2026-12-09, re-review N5. **Resolved:** 2026-12-11, wording only (decided: the behaviour is as intended). Tests in `test/cli/format.test.ts`.
`explain` said "Git push: not allowed" and the README said pushing "can be allowed", but nothing reads `git.push`, and nothing can: the proxy sees only `github.com:443` and cannot tell a push from a fetch without decrypting. A push to a folder remote worked; an HTTPS push stopped only for lack of credentials; SSH fails only because port 22 and `~/.ssh` are not granted.
**Now:** `explain` says "Git push: not blocked, but no SSH keys or git logins are passed in", the README says the same, and the `[git] push` example is gone from the README. The `git.push` setting is still accepted and has no effect.

### 25. Claude Code would not start: it uses a fixed `/tmp/claude-<uid>` (N3)

**Found:** 2026-12-09, re-review N3 (`EPERM: operation not permitted, open '/tmp/claude-501'`). **Fixed:** 2026-12-11, tests in `test/run/run-env.test.ts`. The same change was run on the re-review Mac, where `oh-really claude` then started.
**Severity:** high: `oh-really claude` could not start on macOS.
Claude Code keeps runtime files in `/tmp/claude-<uid>` and does not derive it from `TMPDIR`. The sandbox does not grant `/tmp`. Granting that folder would let a sandboxed Claude read other Claude sessions' temp files.
**Fix:** the tool's environment sets `CLAUDE_CODE_TMPDIR` and `CLAUDE_TMPDIR` to the run's private temp folder, which is already granted and deleted after the run. An inherited value cannot override it. Other tools ignore these. On Linux bwrap's private `/tmp` probably hid the problem.

### 24. git could not start under the default profile with a `~/.gitconfig` (N2)

**Found:** 2026-12-09, re-review N2. **Fixed:** 2026-12-11, test in `test/profiles.test.ts`. Not yet run on a Mac.
On macOS an ungranted file is visible (bug 22) but unreadable, so git got `Operation not permitted` on `~/.gitconfig` and stopped.
**Fix:** every built-in profile, `default` included, grants `~/.gitconfig` and `~/.config/git/config` read-only.

### 12. Security review fixes (F1 to F10) seen working on real machines

**Found:** 2026-11-27, security review on a real Mac (`findings.md`, findings F1 to F10, deleted 2026-12-07 once everything in it was fixed or tracked here).
**Verified:** 2026-12-07 on Linux and macOS CI, except F7 on macOS, which is now bug 20. F3 is bug 21, F6 is bug 16 and F9 is bug 22. The review's "not covered" list is bugs 13, 14, 15 and 17.
**Re-review on a real Mac (2026-12-09; its notes are all tracked here and the notes file is deleted):** F1 to F10 all held; smoke 38 passed, 0 failed, 2 known gaps. A further escape round also held: script files and git run through oh-really, hooks run *during* a sandboxed commit, symlink and `../` and `/dev/fd` and `dir_fd` tricks on hidden paths, case and Unicode spellings, nested `oh-really --yolo`/`--rw`/`--net open` and `sandbox-exec` from inside, project files trying to widen access, and allowlist bypasses (`localhost`, `2130706433`, `169.254.169.254`, a rebinding name). It found bugs 23 to 27.
**Fixed in code:** 2026-12-07. Every fix has a unit test, and the ones that depend on the OS have a smoke check in `scripts/smoke.sh`. The CI runs below verified them, and on 2026-12-09 the smoke test passed on a real Mac (macOS 26.5.1) too: 0 failed, 2 known gaps (F6, F7).

Each open question, and the CI check that answers it:

| Fix | Doubt | Answered by |
|---|---|---|
| F1: macOS profile lets programs read `/` itself | Is that the only rule dyld needs? | macOS smoke: `doctor reports ready (and starts a program in the sandbox)`, `can write, read and delete inside the project` |
| F5: macOS `--net open` allows IP only | The `(remote ip "*:*")` and mDNSResponder rule syntax was written from memory | macOS smoke: `--net open reaches the internet (and resolves names)`, `--net open still cannot reach a socket file outside the project (F5)` |
| F7: macOS denies `kern.procargs2` | Does Seatbelt filter the MIB-based `sysctl()` call by name? Least certain fix | macOS smoke: `cannot read another process's arguments (F7)` |
| F4: seccomp filter blocks TIOCSTI | Does bwrap accept the hand-built filter? | Linux `doctor` (its probe loads the filter); unit tests in `test/sandbox/seccomp.test.ts` check the logic |
| F4 | Is input injection really refused? | Linux smoke: `cannot type into the user's terminal (F4)`. **Skipped if the CI kernel already refuses TIOCSTI**, leaving only the unit tests |
| F5: Linux `--net open` via Landlock (6.12+) | Does koffi reach the Landlock syscalls? Does the tool, started from Node's main thread, inherit the restriction? | Linux unit test `asks the kernel for its ABI version`; Linux `doctor` line `--net open:`; smoke `--net open cannot reach an abstract socket outside (F5, Linux)`. **Only exercised on a 6.12+ kernel.** If the CI runner is older, CI tests the proxy path instead, and the Landlock path needs a run on a 6.12+ machine |
| F5: Linux `--net open` via the proxy (older kernels) | Do HTTPS clients work through it? | Linux smoke: `--net open reaches the internet`, on kernels older than 6.12 |
| F2: copy-back never follows links | Does it hold on a real Linux file system? | Unit tests in `test/run/stage.test.ts` (Linux and macOS CI), plus smoke `a link left in place of a granted file does not leak its target (F2)` |
| F8: smoke checks need proof the sandbox ran | | Every `blocked` check fails with "the sandbox did not run" if the marker is missing |

**First macOS CI run (2026-12-07):** 32 passed, 3 failed, 1 known gap.
- **Seen working on macOS:** F1 (the sandbox starts; `doctor`'s new probe passes), F2, F4, F5 for socket files (blocked with the network off and with `--net open`), F8 (every `blocked` check saw its marker), and all the reading, writing, hidden-path, process and environment checks.
- **Failed:**
  - F7 leaked. The exact-name deny never matched; now changed to `sysctl-name-prefix "kern.procargs"`.
  - `--net open reaches the internet` and `allowlist: allowed host works` both failed. Allowlist mode's network rules did not change, so the cause may be shared (TLS inside the sandbox, or the CI network) rather than the F5 rule. The run showed no reason because `check` discarded output. `check` now prints the failing command's output, and on macOS the script lists the sandbox's denials from the system log. The next run should name the cause.

**Second macOS CI run (2026-12-07):** same 3 failures, now with reasons.
- **Network:** both curls failed with `curl: (60) SSL certificate problem`. The denial log shows `deny(1) mach-lookup com.apple.TrustEvaluationAgent`: macOS checks certificates through that service. Now added to the allowed system services. The `--net open` rules themselves work (the connection reached the TLS step).
- **F7:** still leaks with `sysctl-name-prefix`, and the log shows no sysctl denial at all, so name filters never fire on this call. The smoke script now tries several rules straight through `sandbox-exec` (`sysctl-read` exact, prefix, regex, all of `sysctl-read`, `process-info*`) and prints which one blocks it.
- **Harmless denials seen:** `/dev/dtracehelper`, `/dev/autofs_nowait`, `~/.CFUserTextEncoding` and the global preference files. Programs carry on without them.

**First Linux CI run (2026-12-07, `ubuntu-latest`, kernel 7.0, Landlock ABI 8):** 39 passed, 0 failed, 1 skipped, 1 known gap.
- **Seen working on Linux:** F2 (copy-back through a link leaks nothing, and the real config is not overwritten), F5 on the **Landlock path** (internet reachable; abstract and file sockets blocked), F7 (`/proc/<pid>/cmdline` hidden), the seccomp filter (bwrap accepts it: `doctor`'s probe and every run load it), `doctor`'s new checks, and bugs 18 and 19 (their unit tests run on Linux CI).
- This settles the Landlock doubts: koffi reaches the syscalls inside the sandbox, and the tool inherits the restriction from Node's main thread.
- **Still unproven on Linux:**
  - F4: skipped, because this kernel already refuses TIOCSTI. CI can switch it back on with `sudo sysctl -w dev.tty.legacy_tiocsti=1` before the smoke test.
  - The **proxy path** of `--net open` (kernels before 6.12, e.g. Ubuntu 24.04 and Debian 12) has not run anywhere: this runner is new enough for Landlock.

**Added for the next run (2026-12-07):**
- CI switches `dev.tty.legacy_tiocsti` on before the smoke test, so the F4 check runs instead of skipping.
- `OH_REALLY_NET_OPEN=proxy` forces the proxy path, and the Linux smoke test runs the `--net open` checks through it as well: internet reachable, the "limited to web traffic" notice, sockets blocked, plain TCP refused. A plain-TCP check also proves that `--net open` on macOS and with Landlock is more than web traffic.
- The three cases from the review's `escape-tests.sh` that were missing: the `exec 3<file` trick, listing a home folder, and AppleScript `do shell script` (macOS). With these, macOS CI covers that script, and no manual Mac rerun is needed.

**Second Linux CI run (2026-12-07, same runner):** 48 passed, 0 failed, 0 skipped, 1 known gap. **Linux is done.**
- F4: `ok`, with the kernel setting switched on, so the filter really refused a call that works outside the sandbox.
- The proxy path of `--net open`, forced with `OH_REALLY_NET_OPEN=proxy`: internet reachable, the notice printed, abstract and file sockets blocked, plain TCP refused. Caveat: forced on a new kernel, not seen on a real pre-6.12 one.
- Plain TCP works under `--net open` with Landlock, so it is full network, not just web traffic.
- The two new escape checks (`exec 3<file`, listing a home folder) pass.

**Third macOS CI run (2026-12-07):** 38 passed, 1 failed (F7), 1 known gap.
- **Fixed:** the network. `--net open` and the allowlist reach example.com now that `com.apple.TrustEvaluationAgent` is allowed, and plain TCP works under `--net open`, so it is full network on macOS too.
- **New escape checks pass:** `exec 3<file`, listing a home folder, and AppleScript `do shell script`. macOS CI now covers the review's `escape-tests.sh`.
- **F7 experiment:** no rule tried so far blocks the call. The name filters (exact, prefix, regex) and the `process-info` rules all leak. `(deny sysctl-read)` showed "blocks", but the output was a Python traceback: Python needs other sysctls and broke before the call, so that result does not count.
- **Next experiment (in the smoke script):** deny every sysctl read, then allow back every read that has a name (`sysctl-name-regex #"."`, or a list of known prefixes). Since name filters never match this call, it should stay blocked while ordinary programs (Python, Node, curl) keep working. The script also prints the name the sandbox logs for the call, and checks whether the same call returns another process's **environment** (it does on some macOS versions, which would make F7 worse than arguments alone).
- **If nothing works:** F7 on macOS becomes a documented limit like F6: a sandboxed tool can read the command lines of your other processes, so never pass secrets as arguments.

**macOS CI run of 2026-12-11 (commit `3a9e42a`, N1 fix):** 44 passed, 2 failed, 3 known gaps (F6, and F7 for arguments and environment).
- **N1 (bug 23) holds:** all eight N1 checks pass, including moving the project into the tool's home and the startup line naming the locked folders.
- **Failed:** `--net open reaches the internet` and `allowlist: allowed host works`. Not the sandbox: neither commit touched the network rules, the allowlist check goes through the proxy outside Seatbelt, and curl printed no error (with `-sS` a refused or broken connection always prints one), so both got an HTTP answer other than 200. example.com now sits behind Cloudflare, which can answer datacenter addresses with a 403 challenge.
- **Changed:** the three internet checks (`reaches_web` in `scripts/smoke.sh`) now pass on any HTTP answer and fail only when curl cannot connect. When the answer is not 200, the end of the run prints it, so the next run confirms the cause.



### 14. Unusual spellings of an IP address versus allowlist rules

**Found:** 2026-11-27, security review, "not covered". **Checked:** 2026-12-07, tests in `test/net/proxy.test.ts` ("unusual spellings of an IP address").
No bug: the proxy normalises every request with the URL parser before checking rules, so `2130706433`, `0x7f.1`, `0177.0.0.1`, `127.1` and `[::ffff:127.0.0.1]` all become one address. None slips past an allowlist of names, and each matches a rule that names `127.0.0.1`, since it is the same address. A trailing dot on a name is stripped before matching.

### 13. Allowlisted names that resolved to local addresses were reachable

**Found:** 2026-11-27, security review, "not covered". **Fixed:** 2026-12-07, tests in `test/net/local-address.test.ts` and `test/net/proxy.test.ts` ("names that resolve to this machine or the local network").
**Severity:** medium. If an allowed name resolved to `127.0.0.1`, a private address or `169.254.169.254` (DNS rebinding, or a hostile DNS answer), an allowlisted tool could reach services on the user's machine, local network or cloud metadata service.

**Fix:** the proxy resolves the name itself and refuses it in allowlist mode if any address is loopback, private, link-local, carrier-grade NAT, multicast or "this host" (Node's `net.BlockList`). It then connects to exactly the addresses it checked, so the name cannot resolve differently a moment later. A rule that names an address itself (`127.0.0.1:8080`) still allows it. The "oh really?" line says the name pointed to this machine or the local network. Under `--net open` through the proxy everything stays allowed, `localhost` included, by design.

The tests also caught a fallback bug in the first version: `localhost` resolves to `::1` before `127.0.0.1` on some systems, and only the first address was tried. All checked addresses are now handed to the connection, which tries each in turn as Node normally does.

### 9. The home folder was never canonicalised

**Found:** 2026-11-26, by reasoning from bugs 6 and 7. **Fixed:** 2026-12-07, tests in `test/run/prepare.test.ts` (a home behind a junction, so it runs on every OS) and `test/run/run-env.test.ts`. Not yet run on Fedora Silverblue itself.
**Severity:** medium on the affected systems (Fedora Silverblue and other atomic distros link `/home` to `/var/home`).

Grants were canonicalised but the home folder was not, so a granted `~/.claude.json` resolved to `/var/home/me/.claude.json`, which staging saw as outside `/home/me` and skipped.

**Fix:** `prepare` resolves links in the home folder once (`canonicalHome`), and that path is used everywhere: grant expansion, staging, bwrap's home mount and `$HOME` inside the sandbox on Linux and macOS. `/home` itself does not exist inside bwrap, so the tool must be told the resolved path.
### 19. Saving settings back made token files readable by other users

**Found:** 2026-12-07, code review. **Fixed:** 2026-12-07, tests in `test/run/stage.test.ts` ("stageOut keeps file permissions", Linux and macOS CI).
**Severity:** high on shared machines.

On Linux, granted settings files are copied back after the run by write-temp-then-rename. The temp file got default permissions (usually 0644), so a `~/.claude.json` that was 0600 became readable by every user after any run that changed it. It also replaced a settings file that the user keeps as a link (dotfile managers) with a plain file.

**Fix:** `write-file-atomic` (used by npm). It keeps the existing file's permissions and owner, flushes to disk before the rename, and writes through links. A new settings file is created as 0600, whatever the tool set on its copy.

### 18. A crashed tool was reported with the wrong exit code

**Found:** 2026-12-07, code review. It explains why the macOS review saw exit 129 for a SIGABRT crash (expected 134). **Fixed:** 2026-12-07, tests in `test/run/spawn.test.ts`.

`spawnInherit` mapped only 4 signals to numbers and reported every other one as signal 1. It now uses Node's own table, `os.constants.signals`.

### 11. Running a tool by a relative path (`oh-really ./tool`) breaks the Linux sandbox

**Found:** 2026-11-26, CI `ubuntu-latest` smoke test. The two config-save checks failed: they start a fake `claude` as `./bin/claude`. The same test run by hand with an absolute path had passed (`proven.md` 6.6, 6.7).
**Fixed:** 2026-11-26, tests in `test/run/executable.test.ts` and `test/sandbox/bwrap.test.ts`. **Verified** 2026-12-07 by the green Linux CI run (smoke checks `first run can create its config` and `config saved by rename is kept` start the tool as `./bin/claude`).
**Severity:** high. Any tool started by a relative path (`./script`, `bin/tool`, a relative PATH entry like `node_modules/.bin`) could get a broken system folder.

**Why:** `findExecutable` returned a relative command unchanged, so `execRoots` granted its folder as `./bin`. bubblewrap resolves a mount's *source* from its own working folder but its *target* from the sandbox root, so `--ro-bind-try ./bin ./bin` mounted the tool's folder **over the sandbox's `/bin`**. The fake tool's `#!/bin/sh` then had no shell.

**Fix:**
1. `findExecutable` always returns an absolute path, resolved against the launch folder, including relative PATH entries.
2. `buildBwrapArgs` refuses any relative path (grants, system paths, temp and home folders), so this class of mistake fails loudly instead of mounting over system folders.

macOS was not affected the same way: Seatbelt rules match paths and mount nothing.


### 4. A hidden file reads as "Permission denied" instead of empty

**Found:** 2026-11-26 on L1, `proven.md` 4.6.
**Where:** the hidden-path handling in `buildBwrapArgs`, `src/sandbox/linux/bwrap.ts`.
**Fixed:** 2026-11-26 (Linux), test in `test/sandbox/bwrap.test.ts`. Hidden files are covered by an empty, read-only regular file in the run's temp folder instead of `/dev/null`. Also covered by `scripts/smoke.sh`. **Verified** 2026-12-07 by Linux CI (smoke check `a hidden file reads as empty (Linux)`). macOS hides files with a Seatbelt deny rule, so there a hidden file still gives "Operation not permitted" rather than reading as empty. The content is protected on both.
**Severity:** low. The content is protected either way. This is about predictable behaviour.

With `hidden = ["./.env"]`, `cat .env` inside the sandbox gives `Permission denied` rather than an empty file.

**Why:** hidden files are covered with `--ro-bind /dev/null <file>`. Inside a user namespace the kernel does not allow opening device nodes from such a mount, so the read is refused instead of returning nothing. (Hidden folders use an empty tmpfs and behave as intended.)

**Why it matters:** some tools treat "permission denied" on a config file such as `.env` as a fatal error, but handle an empty file fine. Empty is also what the docs promise.

**Fix plan:** test first in `test/sandbox/bwrap.test.ts`. A hidden file should be covered by an empty regular file inside the run's private temp folder (read-only), not by `/dev/null`. Then re-run 4.6 on L1.

### 1. `doctor` can give the wrong reason for a user-namespace failure

**Found:** 2026-11-26, while checking what `oh-really doctor` prints on Linux without bubblewrap.
**Where:** `linuxChecks` in `src/platform/evaluate.ts`.
**Fixed:** 2026-11-26, tests in `test/platform/evaluate.test.ts` and `test/cli/format.test.ts`. Without bubblewrap the namespace check now shows `skip  ... skipped (needs bubblewrap)`, so one cause gives one failure. When it fails, the hint names the cause that decided it: probe failed (with or without AppArmor), AppArmor restriction, or `max_user_namespaces = 0`. **Awaiting re-test on L1** (repeat 1.4 with bubblewrap removed).
**Severity:** low. The launch is still refused correctly in every case. Only the explanation is wrong, which can send the user after the wrong fix.

The output below was produced by running `evaluate` + `formatReport` on each scenario.

#### 1a. Hint does not match the cause when the bwrap probe fails

bubblewrap is installed, namespaces are enabled, but bwrap fails to start a namespace (e.g. blocked by a security module):

```
  ok    bubblewrap: 0.9.0
  FAIL  Unprivileged user namespaces: bwrap could not start
        user namespaces are disabled (user.max_user_namespaces = 0)
```

The detail line is right; the hint is wrong. `max_user_namespaces` is 63000 here, not 0.

**Why:** the hint is chosen only by `apparmorRestrictsUserns`. Every other failure falls through to the hard-coded "max_user_namespaces = 0" text, whatever actually caused it.

#### 1b. Without bubblewrap, the namespace check is judged too early on Ubuntu

On Ubuntu 23.10+ (AppArmor restricts unprivileged namespaces) with bubblewrap missing:

```
  FAIL  bubblewrap: not installed
        install bubblewrap 0.4.0 or later (e.g. "sudo apt install bubblewrap")
  FAIL  Unprivileged user namespaces: restricted by AppArmor
        Ubuntu's AppArmor blocks user namespaces for unknown programs; ...
```

Two failures are shown for what is often one fix: Ubuntu's bubblewrap package ships an AppArmor profile, so installing it usually clears both. With no bwrap there is nothing to probe, so the second line is a guess from a sysctl and should not be a FAIL.

(On WSL without bubblewrap this does not happen: only the bubblewrap check fails, which is correct.)

#### Expected

- When bubblewrap is missing, show the namespace check as **skipped (needs bubblewrap)**, never as a second failure.
- When the namespace check fails, the hint names the real cause:

| Cause                                | Hint                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `bwrapProbe === false`               | bwrap is installed but could not create a namespace; check AppArmor/SELinux or the kernel's namespace settings |
| `apparmorRestrictsUserns` (no probe) | Ubuntu AppArmor restriction (current text)                                                                     |
| `maxUserNamespaces === 0`            | user namespaces are disabled (current text)                                                                    |

#### Fix plan

1. Failing tests first in `test/platform/evaluate.test.ts`:
   - bwrap missing + AppArmor restriction: exactly one failing check (`bwrap`); `userns` reported as skipped.
   - `bwrapProbe: false` with `maxUserNamespaces: 63000`: hint does not mention `max_user_namespaces`.
2. Add a `skipped` state to `Check` (printed as `skip` by `formatReport`; does not count against `supported`, since the bwrap failure already does).
3. Choose the hint from the same condition that decided the result.

### 10. `package.json` claims Node 20 works, but dependencies need 22.12

**Found:** 2026-11-26, CI `windows-latest / node 20`: vitest crashed while reporting the bug 6 failures.
**Where:** `"engines": { "node": ">=20" }` in `package.json`.
**Fixed:** 2026-11-26. `engines` is `>=22.13` and the README says 22.13. That is one minor above commander's 22.12, because eslint 10 (needed for `npm run check`) requires `^22.13`. A single floor lets CI test the minimum with the full check. The optional `doctor` Node-version check was not done; it stays as an idea.
**Severity:** medium. Users on Node 20 to 22.11 are told oh-really is supported when its own runtime dependency is not.

```
TypeError: Map.groupBy is not a function or its return value is not iterable
 ❯ formatErrorAttempts node_modules/vitest/dist/chunks/cli-api....js
```

What the installed dependencies declare:

| Package | Kind | Needs Node |
|---|---|---|
| commander 15.1 | **runtime** | `>=22.12.0` |
| vitest 5.1 | dev | `^22.12.0 || ^24.0.0 || >=26.0.0` |
| eslint 10.15 | dev | `^20.19.0 || ^22.13.0 || >=24` |
| smol-toml 1.9 | runtime | `>= 18` |
| zod 4.6, koffi 3.3 | runtime | not declared |

**Why it hid in CI:** on Node 20 the tests still *run* (Linux and macOS Node 20 jobs were green). vitest's reporter only reaches `Map.groupBy` (Node 21+) when it has failures to print, so the crash appeared only on Windows, where bug 6 caused failures. As a side effect it hid the real failure details on that job.

**Fix plan:**
1. Set `"engines": { "node": ">=22.12" }`, and change the README's "Requires Node.js 20 or later" to 22.12.
2. CI matrix `node: [22, 24]` (bug 8), pinning 22 to the oldest supported minor (`22.12`) in one job so the minimum is actually tested.
3. Optional: `doctor` gains a Node version check against `engines`, matching the "check everything at startup" promise. Note that with commander 15 an old Node may fail before `doctor` runs, so the check must not depend on commander.

### 8. CI uses deprecated action and Node versions

**Found:** 2026-11-26, warnings in the first CI run.
**Where:** `.github/workflows/ci.yml`.
**Fixed:** 2026-11-26. `actions/checkout@v5` and `actions/setup-node@v5`; matrix is now Node `22.13` (the minimum) and `24`. **Awaiting a CI run without the warning.**
**Severity:** none yet. These are warnings, not failures.

- `actions/checkout@v4` and `actions/setup-node@v4` target Node 20, which GitHub is phasing out on its runners ("Node.js 20 is deprecated ... being forced to run on Node.js 24").
- The test matrix still includes Node 20, which reached end of life in April 2026.

**Fix plan:** move both actions to `@v5` and change the matrix to `node: [22, 24]`. Raising `engines` is bug 10: it is required, not optional, and the minimum is 22.12, not 22.

### 7. The run's temp folder is resolved differently from every other path

**Found:** 2026-11-26, while tracing bug 6.
**Where:** `src/run/launch.ts`, `const tmpDir = realpathSync(mkdtempSync(...))`.
**Fixed:** 2026-11-26, `realpathSync.native` in `src/run/launch.ts`. Not testable until a Windows backend exists, since this code is unreachable on Windows today.
**Severity:** very low, latent. Not reachable today.

Every other path in the policy goes through `realpathSync.native`, but the run's private temp folder uses plain `realpathSync`. On Windows they can disagree about short names (see bug 6).

**Why it is not reachable now:** this line runs only after the platform check, so only on Linux and macOS, and neither has short names. Both versions resolve macOS's `/var` to `/private/var` link the same way. It would become a real mismatch once a Windows backend exists.

**Fix plan:** switch to `realpathSync.native` for consistency.

### 6. Path tests fail on Windows when the temp folder has a short (8.3) name

**Found:** 2026-11-26, first CI run on GitHub Actions (`windows-latest`, Node 20 and 22). Linux passed; macOS had not run yet.
**Where:** the temp-folder setup at the top of `test/policy/paths.test.ts` and `test/policy/resolve.test.ts`. The same pattern is in `test/run/executable.test.ts` and `test/run/stage.test.ts`.
**Fixed:** 2026-11-26. Test roots use `realpathSync.native`, and a new Windows test pins short-name expansion on purpose. Reproduced locally first by pointing `TEMP`/`TMP` at a short-name folder: the same 9 failures as CI. After the fix the full suite passes with both normal and short-name `TEMP`. **Awaiting a green Windows CI run.**
**Severity:** low. Only the tests are wrong. The code under test behaves correctly.

9 tests fail with the same folder written two ways:

```
Expected: C:\Users\RUNNER~1\AppData\Local\Temp\ohr-paths-u9ErZc\project
Received: C:\Users\runneradmin\AppData\Local\Temp\ohr-paths-u9ErZc\project
```

**Why:** on GitHub's Windows runners, `os.tmpdir()` returns a path with the old short name `RUNNER~1` for `runneradmin`. The tests build their expected paths with `realpathSync`, which keeps short names. `expandPath` (`src/policy/paths.ts`) uses `realpathSync.native`, which expands them to the full name. On a machine whose temp path has no short names, the two match and the tests pass. That is why they pass locally.

**Not only CI:** any Windows machine whose `TEMP` contains a short name fails the same way, for example some long or spaced user names.

**Fix plan:** use `realpathSync.native` for the test temp roots in all four files, so expected and actual paths are canonicalized the same way. Check by setting `TEMP`/`TMP` to a short-name path locally (`cmd /c for %I in ("%TEMP%") do @echo %~sI` prints one) and running `npm test`. Also add one Windows-only test that passes a short-name path to `expandPath` and expects the long form, so expanding short names is pinned down on purpose (it stops a short-name alias slipping past a grant check) rather than only by accident of the runner.

### 5. A granted file in the home folder cannot be saved by write-temp-then-rename

**Found:** 2026-11-26 on L1, `proven.md` 6.6. This was suspected from the design and has now been confirmed.
**Fixed in code:** 2026-11-26 (`src/run/stage.ts`, tests in `test/run/stage.test.ts`, `test/sandbox/bwrap.test.ts`, `test/sandbox/seatbelt.test.ts`). **Verified on L1** (`proven.md` 6.6, 6.7).
**Where:** how single-file grants are mounted (`buildBwrapArgs`); the same class of problem applies to the Seatbelt profile.
**Severity:** high for Claude Code. It almost certainly saves `~/.claude.json` this way, so logins and settings would not persist under oh-really.

```
$ oh-really <fake claude that writes ~/.claude.json.tmp, then mv's it over ~/.claude.json>
mv: cannot move '~/.claude.json.tmp' to '~/.claude.json': Device or resource busy
```

**Why:** `~/.claude.json` is bind-mounted into an otherwise empty, in-memory home. The temp file is created in that in-memory home, and the kernel refuses to rename anything _onto_ a mount point (EBUSY). Even if it allowed it, the result would land in the throwaway home, not on disk.

On macOS the same save would fail differently: the profile grants `~/.claude.json` but not the right to create `~/.claude.json.tmp` next to it.

**Options**

1. **Copy in, copy back (Linux).** Put a copy of the granted file in the sandbox's home instead of bind-mounting it, and write it back on exit if it changed. Renames then work normally. If the tool is killed hard (`kill -9` on oh-really itself), the change is lost.
2. **Grant the file plus its temp siblings (macOS).** Allow writes to `~/.claude.json` and `~/.claude.json.*`, the pattern apps use for temp files. This is precise and needs no copying. It does not work on Linux, because files that do not exist yet cannot be bind-mounted.
3. **Tool-specific: move the tool's config into a folder.** For example, Claude Code reads `CLAUDE_CONFIG_DIR`. Granting a folder avoids the problem entirely, since renames inside a mounted folder work. But this splits the login from the user's normal, unsandboxed Claude, and it only helps tools that offer such a setting.

**Chosen:** 1 on Linux and 2 on macOS, both behind the same profile semantics ("this file is read-write").

**What was built:**

- **Linux:** the sandbox's home is no longer an empty in-memory folder. It is a private staging folder inside the run's temp folder, mounted as home. Granted _files_ under home are copied into it before the run and written back after the run if they changed. The write-back itself is a temp-then-rename on the real disk. Grants that do not exist yet are watched, and whatever the tool creates there (file or folder) is copied back; this also fixes a tool's first run, which previously lost its new config. Existing folders are still mounted live. If the tool deletes its copy, the real file is left alone.
- **macOS:** read-write grants that are files, or that do not exist yet, are allowed by prefix (`<path>` and `<path>.*`), so the temp file next to them can be created and renamed over them.

**Known limitation (not critical, by decision):** if something outside the sandbox (the user, an editor, another agent) changes the same file while the tool runs, the tool's version is written back on exit and wins. Edits made outside during a run are not oh-really's concern; this is noted so it is not mistaken for a bug later.

### 3. `--net open` on Linux cannot resolve any host

**Found:** 2026-11-26 on L1 (WSL2 Ubuntu), `proven.md` 5.3.
**Fixed:** 2026-11-26, regression tests in `test/sandbox/bwrap.test.ts`. **Verified on L1** (`proven.md` 5.3).

```
$ oh-really --net open curl -sS -o /dev/null -w "%{http_code}
" https://example.com
curl: (6) Could not resolve host: example.com
```

**Cause (confirmed on L1):** `--share-net` gave the sandbox the real network, but DNS needs `/etc/resolv.conf`, which on WSL is a link to `/mnt/wsl/resolv.conf`. Only `/etc` was mounted into the sandbox, so the link pointed at nothing:

```
host:     /etc/resolv.conf -> /mnt/wsl/resolv.conf
sandbox:  /etc/resolv.conf -> /mnt/wsl/resolv.conf
          cat: /etc/resolv.conf: No such file or directory
          getent hosts example.com: exit 2
```

systemd-resolved distros have the same layout, with the link going into `/run/systemd/resolve/`.

**Fix:** at launch, resolve the real path of `/etc/resolv.conf`. In open mode, if it lies outside `/etc`, mount that one file read-only. Only the file is mounted, not the whole `/mnt/wsl` or `/run` folder. It is not mounted in off or allowlist mode, where the proxy resolves names outside the sandbox.

### 2. Linux sandbox could not find Node or tools installed in the home folder

**Found:** 2026-11-26 on L1 (WSL2 Ubuntu, Node via nvm), see `proven.md`.
**Fixed:** 2026-11-26, regression test in `test/sandbox/bwrap.test.ts`.

`oh-really node -e "..."` failed with:

```
bwrap: execvp ~/.nvm/versions/node/<version>/bin/node: No such file or directory
```

**Why:** `buildBwrapArgs` mounted the read-only system grants (which include the Node install and the tool's install folder) _before_ mounting an empty tmpfs over the home folder. In bwrap a later mount covers earlier ones at the same place, so anything granted under `~` (nvm's Node, npm-global tools, oh-really's own relay) vanished.

**Fix:** mount the empty `/tmp` and home first, then the system grants.
