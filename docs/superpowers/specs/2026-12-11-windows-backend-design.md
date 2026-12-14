# Windows backend design

Status: draft, parked 2026-12-11 with open questions. The questions were tested
on 2026-12-14 (see "Results of the open-question tests" at the end): a blocker
with no fix that avoids admin was found. Everything on Windows: NEEDS DECISION.
Evidence: throwaway koffi tests run on a Windows 10 22H2 (build 19045) machine
with Node 24 and koffi 3.3.8. Nothing below is product code yet.

## Why

oh-really runs CLIs such as claude, codex and gemini so they can touch only the
current project and their own settings folder. On Linux (bubblewrap) and macOS
(Seatbelt) that works and is tested in CI. On Windows, `doctor` reports
"not available yet" (`COMPAT.windows.backendReady = false`), so a Windows user
gets no protection at all. The threat that started the project (a tool reading
`~/.claude.json` or `~/.codex/auth.json` and sending it away) is just as real
on Windows.

## Goals

- `oh-really <tool>` on Windows 10 1809+ and Windows 11 keeps the tool out of
  everything but its grants: the project folder (read-write), the tool home
  (read-write), the read-only list, and nothing else in the user's profile.
- Hidden paths inside a granted folder can't be read, changed, deleted, hard
  linked or reached by renaming a folder above them (bugs.md 23, N1).
- `--net off` blocks all network. `--net open` gives the internet.
- No admin rights, ever, at install or at run time.
- A crash, power loss or kill never takes access away from the user.
- `doctor`, `explain` and startup say plainly what Windows does differently.

## Non-goals

- A network allowlist on Windows (decided: see "Network").
- Reaching services the user started outside the sandbox (see "Localhost").
- Protecting hidden files that don't exist yet when the run starts. If the tool
  creates a new `.env` during the run, it can read it. The user accepted this.
- ARM64-specific work beyond what koffi gives for free.

## Anti-goals (a failure even if it "works")

- Asking for admin, a UAC prompt, a service, a driver or a firewall rule.
- Leaving any file the user can no longer open, even after a crash.
- Silently giving the tool more than `explain` says.
- A separate C launcher or other native binary we must build and ship (no C
  compiler on the dev machine; koffi is already a dependency).

## Constraints

- TypeScript, npm package, koffi FFI (already used by
  `src/platform/windows/volume.ts`). Node 22.13+.
- Existing rules: fail closed; pure decision functions with unit tests; project
  `.oh-really.toml` can only narrow.
- README promises: never locks your files, never needs admin, never guesses.
  This design changes one promise's wording (see "Changes to earlier promises").

## What the tests showed

| Question | Result |
|---|---|
| Start a process in an LPAC AppContainer from Node via koffi | Works (`CreateAppContainerProfile`, `STARTUPINFOEXW`, security-capabilities and LPAC attributes, `CreateProcessW`). No C launcher needed. |
| Node inside LPAC | Fails (`WSAStartup`) unless the capabilities `registryRead` and `lpacCom` are given. With them it runs. |
| Node starting a script | Fails: Node's JS realpath calls `lstat("C:\")`, which an AppContainer may not do, and granting `C:\` needs admin. Works with `--preserve-symlinks --preserve-symlinks-main`. |
| Read, append, overwrite, save-by-temp-and-rename inside the grant | All work. |
| Read outside the grant (another folder, the home folder) | Denied. |
| Hide with a deny entry for the sandbox SID | **Ignored by Windows**: the tool read, renamed, deleted and overwrote the file. |
| Hide with a Medium integrity label (no-read-up) | **Reads not stopped.** |
| Hide by giving the file its own protected permission list without the sandbox SID | Works: read, rename-parent-then-read, hard link and delete all denied; the user still reads it. |
| Grant time, inheritable entry | 20,000 files + 200 folders: grant 2.0 s, remove 1.9 s. Windows writes the entry into every file (no folder-level shortcut exists). |
| Kill during a grant | The user's own access stayed intact on every sampled file. Windows marks files first and the top folder last. Running the removal afterwards cleared everything. |
| Network, no capability | Nothing: no internet, no LAN, no localhost, cannot even listen on its own localhost. |
| Network, `internetClient` | Internet works. LAN blocked. The user's localhost blocked. Its own localhost works. |
| Network, `privateNetworkClientServer` | Internet blocked. **LAN reachable** (home router answered). The user's localhost blocked. |
| Pipe between oh-really and the sandbox | A pipe the sandbox creates as `\\.\pipe\LOCAL\x` is reachable from outside at `\\.\pipe\Sessions\<session>\AppContainerNamedObjects\<sandbox SID>\x`; a test round trip worked. A pipe oh-really creates was refused. |
| The tool starting `node` / `npm` from `C:\Program Files\nodejs` | **Denied** (LPAC and plain). That folder has no AppContainer entries, unlike Program Files, Git and System32; adding them needs admin. **Blocker, see Open questions.** |
| The tool starting `git` | git starts, then fails: `could not open '/dev/null'`. The `NUL` device is denied inside the sandbox (LPAC and plain). In the test the child had no stdio handles, which makes git open `NUL`; with real stdio it may only fail in some commands. **Blocker, see Open questions.** |
| Leftovers after the tests | No sandbox identities left registered. |

Test scripts (throwaway): the session scratchpad, `spike/run*.cjs`.

## Approaches considered

**Sandbox mechanism**

1. **LPAC AppContainer via koffi** (chosen). The only no-admin Windows
   mechanism that blocks *reads*. LPAC also drops the broad "all app packages"
   read grants, so only System32-style folders and our grants are readable.
2. Restricted or write-restricted token (what Chromium/Codex and the DeepSeek
   `dsh-win32-process` package use). Rejected: the tool can still read
   everything the user can, including `~/.claude.json`.
3. Depend on `@jarkkojs/landstrip`. Rejected: a native binary per platform, one
   maintainer, and no network support on Windows. It confirms the approach
   (LPAC + persistent entries) though.

**Network allowlist**

1. Admin loopback exemption so the sandbox reaches the proxy. Rejected: needs
   admin per sandbox identity (so per new project), and opens all of localhost.
2. In-sandbox relay over a pipe, no admin. Works, but the relay needs a network
   capability to listen on localhost, and every such capability also opens
   either the internet or the LAN.
3. **No allowlist on Windows** (chosen by the user): only `off` and `open`.

**Hiding paths**

1. Deny entries. Rejected: ignored for AppContainer SIDs (tested).
2. Integrity labels. Rejected: reads not stopped (tested).
3. **Own protected permission list without the sandbox SID** (chosen). Works,
   and it travels with the file, so it also closes N1 on Windows with no folder
   locks. Cost: the file's permission list is changed for the run and must be
   restored exactly.

**When grants are written**

1. **Add before every run, remove after** (chosen by the user: "a clear no" to
   keeping them). Nothing is left behind after a run. Cost: about 2 s per
   20,000 files at start and again at exit (~10 s each way on a big
   `node_modules`). `doctor`/startup may say why a big project starts slowly.
2. Add once and keep between runs, removed by `oh-really cleanup` (what
   landstrip does). Rejected: leaves entries on disk between runs and needs a
   lasting registry of grants.

## Design

### Identity

One AppContainer profile per tool + project:
`oh-really.<tool>.<first 16 hex chars of sha256(lower-cased canonical project path)>`
(AppContainer names are limited to 64 characters; the builder clamps the tool
name if needed). `DeriveAppContainerSidFromAppContainerName` gives the SID; the
profile is created on first use. Two projects never share an identity, so
project B's sandbox can't use project A's entries.

### Grants

| What | Access | Entry |
|---|---|---|
| Project folder | read-write | allow, inheritable (folders and files) |
| Tool home (`%LOCALAPPDATA%\oh-really\homes\<tool>`) | read-write | allow, inheritable |
| Extra `read_write` paths | read-write | allow, inheritable |
| `read_only` paths (e.g. `~/.gitconfig`) | read + execute | allow, inheritable for folders, plain for files |
| The tool's own install folder (npm package folder, or the folder of a native exe) | read + execute | allow, inheritable |
| The run's temp folder | read-write | allow, inheritable |

- Every grant names the run's own (per tool + project) SID, shared folders such
  as the tool home included. Two projects of the same tool running at once each
  add and remove their own entry on the shared folders, so one run ending never
  cuts off the other.
- **Single files in the home folder** (`~/.claude.json`, `read_write` files
  outside any granted folder): staged like Linux (`src/run/stage.ts`). Copied
  into a private home inside the run's temp folder, `USERPROFILE`/`HOME` point
  there, copied back after the run. A file-level entry can't work: the tool
  saves by writing a temp file next to it and renaming, which needs "create
  file" on the whole home folder, and the replacement would lose the entry.
- **Programs installed in the user profile** (Python in
  `%LOCALAPPDATA%\Programs`, Scoop, cargo, a per-user Git): not readable unless
  they are the tool's own install folder or oh-really's own Node (`execRoots`),
  the same as Linux and macOS, where the home folder is closed apart from grants.
  Users add others through `read_only` in their profile; `explain` lists them.
- Only allow entries for sandbox identities are added; existing entries are
  never touched; ownership never changes.
- Grants are added before the tool starts and removed after it exits (the
  user's choice). Each grant is written to the journal before it is added, so a
  crash leaves a record and the next start removes it.
- Two runs of the same tool in the same project share the SID: the journal
  counts live runs per SID and removes the grants only when the last one ends.
- Removal uses "revoke every entry for this SID" on the top folder, which
  Windows carries down to every file (tested, including after a killed grant).

### Hidden paths

Before the tool starts, for each hidden path that exists and lies inside a
grant:

1. Write the path's current security descriptor (SDDL, including whether its
   permission list is protected) to the journal.
2. Set a protected permission list: every entry it has now (inherited ones
   copied as explicit), minus the entries for **this run's** sandbox SID. Other
   sandbox identities keep what they had.
3. After the run (and at the next start, after a crash), put the saved
   descriptor back exactly, including the protected/unprotected flag. Never
   restore by writing an empty list: the test showed that leaves a file nobody
   can open (recoverable only because the user owns it).

Two runs of the same tool in the same project share the SID: the journal counts
live runs per hidden path and restores only when the last one ends.

The N1 folder locks (`lockedFolders`) stay macOS-only.

### Network

| Profile says | `--net` given | Windows does |
|---|---|---|
| allowlist with hosts (claude, codex, gemini) | none | **open**, with one line each run: `oh-really: Windows can't limit the network to <tool>'s list of sites, so it gets the full internet (not services on your own machine). Use --net off to block the network.` |
| allowlist with no hosts (default profile, or narrowed to none by the project) | none | off |
| off / open | none | as the profile says |
| any | `off` / `open` | as given |
| any | `allowlist` | refused: `oh-really: Windows can't limit the network to a list of sites. Use --net off or --net open.` |

`open` = capabilities `internetClient`, registered on the AppContainer profile
(the tests reached the internet that way). No proxy runs on Windows.

`off` = no network capability.

### Localhost (state this plainly in README, `explain` and `doctor`)

- Under `--net open`, a tool **can** reach a server **it started itself inside
  the sandbox**: e.g. Claude runs `npm run dev`, then curls
  `http://localhost:3000`. Both are in the same sandbox, which Windows allows.
- A tool **cannot** reach a server **you started outside** oh-really (your own
  terminal, Docker, a database service). Windows blocks every sandbox from the
  machine's localhost; only an admin setting lifts that. Linux and macOS
  `--net open` do reach those; Windows is the exception.
- Under `--net off` there is no localhost at all, not even for a server the
  tool starts itself (listening needs a network capability).
- Follow-up, not in this version: `forward_ports = [3000]`, carrying chosen
  ports over the tested pipe to the user's real localhost without admin.

### Launch

1. Build the attribute list: security capabilities (SID + `registryRead`,
   `lpacCom`, plus `internetClient` for open), the LPAC opt-out, and a handle
   list holding only the three stdio handles.
2. Node clears inheritability on its stdio handles; set it back on the three
   handles (`SetHandleInformation`) just for the `CreateProcessW` call
   (pattern from `dsh-win32-process`).
3. `CreateProcessW` with `CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT |
   CREATE_UNICODE_ENVIRONMENT`, the environment block from `runEnvironment`, the
   project as working folder.
4. Assign to a Job Object with `KILL_ON_JOB_CLOSE`, no breakaway; resume.
5. Wait without blocking the event loop (worker thread, or
   `RegisterWaitForSingleObject`), forward Ctrl+C, return the exit code.
6. Node-based tools: add `--preserve-symlinks --preserve-symlinks-main` (via
   `NODE_OPTIONS` or the command line) so Node's startup realpath doesn't touch
   `C:\`.

### Journal and recovery ("fsck")

- `%LOCALAPPDATA%\oh-really\journal.json` (or one file per run, builder's call),
  written and flushed **before** each change. Replaying a restore is harmless.
- Each run records its PID and process start time (PIDs are reused).
- At every start: for runs whose PID + start time is no longer alive, restore
  their hidden paths, remove their grants (unless a live run uses the same SID),
  and remove their temp folder.
- `doctor` lists leftovers without changing them. `oh-really cleanup` does the
  same recovery on demand and deletes the AppContainer profiles.

### Startup checks (`evaluate`, `doctor`)

- Windows build >= 17763 and NTFS/ReFS (already there).
- Project or a grant on a network share or FAT: refuse (already there for the
  project).
- The `NUL` / Node-in-Program-Files findings, once their fix is known, get a
  doctor line each.
- Flip `COMPAT.windows.backendReady` only when the escape suite passes on the
  Windows CI runner.

### Where the code goes

- `src/platform/windows/ffi.ts`: koffi declarations, loaded lazily (as
  `volume.ts` does).
- `src/sandbox/windows/plan.ts`: pure. Policy -> list of grants, hidden paths,
  capabilities, AppContainer name. Unit-tested on every OS.
- `src/run/windows/` (or similar): acl writes, journal, recovery, launch, job.
- `launch.ts`: the Windows branch can't use `spawnInherit`; it calls the
  Windows launcher instead. The proxy is not started on Windows.
- `check.ts`: on win32, `locked` stays empty.

### Tests

- Unit (all OSes): name derivation, grant plan, network table above, journal
  replay logic, SDDL restore round trip with a fake ACL layer.
- Windows integration (Windows CI runner and this machine): the escape checks
  from `scripts/smoke.sh` ported (PowerShell or Node): outside read, home read,
  hidden read/rename/link/delete, write inside, `--net off` blocks, `--net open`
  reaches the internet and not the host's localhost, a server started inside is
  reachable from inside, kill mid-run leaves the user's access and restores
  hidden files at the next start, hide-then-restore gives back the exact
  original descriptor.

### Docs to update with the code

README (Windows network and localhost, the `--net` table, the promise wording),
ARCHITECTURE backends table, bugs.md entries for: no allowlist on Windows, the
localhost difference, new hidden files not protected, and the two blockers until
solved; proven.md rows from the Windows runs.

## Changes to earlier promises and the original plan

- Original plan: "ACEs removed on exit". Unchanged: grants are added per run and
  removed on exit, or at the next start after a crash.
- Original plan: "`PROTECTED_DACL` is never set". Now: set on hidden paths for
  the length of a run, journaled, restored exactly. The user keeps full access
  throughout.
- Original plan: admin loopback exemption for the allowlist. Dropped.
- README "Uninstall any time and nothing needs undoing": still true after a
  clean exit. After a crash, entries for sandbox identities stay until the next
  start or `oh-really cleanup`; they never block the user.

## Results of the open-question tests (2026-12-14)

Throwaway koffi tests on the same machine (Windows 10 22H2, Node 24, Git for
Windows 2.56), each case in LPAC (`registryRead` + `lpacCom`) and plain
AppContainer, with real stdio handles. Every test removed its entries and
AppContainer profiles; none were left.

### What the tests showed

| Question | Result |
|---|---|
| NUL with real stdio | Still denied. The device's own permission list is `Everyone` (read-write), SYSTEM, admins, RESTRICTED (read): nothing for app packages, so no capability helps. Changing it needs admin. |
| git and NUL | git opens `/dev/null` read-write at the start of **every** command (`sanitize_stdfds`), so every git command fails, `git --version` included. |
| NUL via a per-process device map (`ProcessDeviceMap`) | Works for the first process only (with no shadow directory). Children do not inherit it: `cmd -> cmd` is denied again. Not enough. |
| NUL via a new logon session | Works, no admin. `CreateProcessWithLogonW(LOGON_NETCREDENTIALS_ONLY)` (what `runas /netonly` uses) starts a broker as the same user in a new logon session; the broker creates `\??\NUL` -> a file as a temporary object link in that session's own device folder, then starts the sandbox. All descendants inherit it; the user's own `NUL` never changes (checked before, during, after). The link disappears when the broker's handle closes, so a crash leaves nothing. `DefineDosDevice("NUL")` is refused; the object link is not. Cost: NUL becomes a real file (reads return earlier writes; must be emptied). |
| Paths: handle -> DOS path (`GetFinalPathNameByHandleW`, `VOLUME_NAME_DOS` or `GUID`) | **Denied in every mode.** NT and volume-less names work. The DOS name needs the mount manager, whose permission list has nothing for app packages or capabilities. Changing it needs admin. |
| Effect of that on git | With NUL fixed: `git --version` works, `git init` and every repo command fail: `unable to get current working directory` (Git for Windows' `getcwd` calls `GetFinalPathNameByHandleW`). **No fix found without admin.** |
| Effect on Node | `fs.realpathSync.native` fails (same call). `fs.realpathSync` fails on `lstat C:\` (the drive root has no entry for app packages; admin-owned). |
| Spawning from a sandboxed Node | Hangs forever: libuv creates its stdio pipes in the global pipe namespace, gets "access denied", and treats it as a name clash (endless retry). Fixed in the logon-session broker by pointing that session's `\??\pipe` at the sandbox's own pipe space (`\Device\NamedPipe\Sessions\<n>\AppContainerNamedObjects\<SID>`). Then spawn (pipes, `cmd`, `git --version`) and listening on a pipe work. It also stops the tool reaching the user's global pipes (Docker, ssh-agent), which matches the Linux/macOS rule. |
| Node in `C:\Program Files\nodejs` (question 1) | Not visible to the tool at all (`'node' is not recognized`). A private copy of that folder (99 MB, 1,993 files, user-owned, RX grant about 0.6 s) works: `node`, `npm`, `npx`, `npm run`, `fork`, spawn of `process.execPath`. The copy must also be the first process: started from Program Files, `fork` and spawning `process.execPath` fail with `ENOENT`. npm also needs `NODE_OPTIONS=--preserve-symlinks --preserve-symlinks-main`. |
| LPAC vs plain | `npm install` of a `file:` dependency fails in LPAC (`EPERM` on `symlink`: npm makes a junction); plain AppContainer installs it. |
| Console (question 3) | Under a pseudo console, both modes: TTY detected, size right, VT colours pass, raw keys arrive (Ctrl+C as byte 03), resize events arrive. Ctrl+C as a signal in cooked mode failed in the unsandboxed control too, so that is the test harness, not the sandbox. A check in a real terminal is still to do. |
| claude, native (question 4) | `--version` works. TUI starts and renders its first screen with `--net open`. With `--net off` it exits ("Unable to connect"), as expected. Its git use will hit the git blocker. |
| codex, native (question 4) | `--version` works. Start fails: it can't find the home folder from the profile API, and with `CODEX_HOME` set it fails to canonicalize it (`GetFinalPathNameByHandleW`, access denied). Same blocker as git. Its Node launcher fails earlier on `lstat C:\`. |
| gemini, Node (question 4) | `--version` works. TUI fails: `realpath` of the project walks to `lstat C:\`. |
| Hiding a folder (question 5) | Works in both modes: 1,104 items hidden in about 0.3 s (Windows re-propagates); list, read, stat, create, append, rename, delete, hard link, renaming the folder: all denied. The user keeps full access. Restore of the folder's saved descriptor gives back all 1,104 descriptors exactly, including a file with its own explicit entry and one with its own protected list. Killed mid-apply on 20,402 items: the user could read every sampled file, and replaying the journal restored all descriptors exactly. |
| Hiding: other app-package entries | A hidden file that has an explicit entry for a capability the sandbox holds (`registryRead`) stayed readable in LPAC. Hiding must also drop entries for capability SIDs and ALL (RESTRICTED) APPLICATION PACKAGES, not only this run's SID. |
| Restricted token instead (not run, permission lists read) | `\Device\Afd` (network) and NUL both grant only Everyone for write, so no choice of restricting SIDs gives NUL without the network; `C:\` grants only Users/Authenticated Users, and a secondary drive here grants Users full control, so allowing Users would open whole drives. Not a way out. |

### Answers

Every point below is **NEEDS DECISION** (user, 2026-12-14). Nothing in the
Windows backend is agreed beyond the design above until then.

1. **Node in Program Files: NEEDS DECISION.** The tests show a private copy
   of Node works, but the user rejected oh-really keeping its own copy of Node.
   No other fix without admin is known.
2. **NUL: NEEDS DECISION.** The logon-session broker works in tests, but it is
   not agreed. And the test found a second, deeper blocker: an AppContainer
   can't turn a file handle into a DOS path, and can't stat `C:\`. git (every
   repo command), Rust's `canonicalize` (codex) and Node's `realpath` (gemini)
   all depend on one of the two. No fix found without admin.
3. **Console: NEEDS DECISION.** Works in tests; a real-terminal check is
   still to do.
4. **Real tools: NEEDS DECISION.** claude starts; codex, gemini and git don't.
5. **Hiding a folder: NEEDS DECISION.** Works in tests. If used, it must also
   drop capability and app-package entries.
6. **Decision: NEEDS DECISION.** Proposal, not agreed: the earlier rule was "if git can't
   work, stop the Windows backend and decide again". git can't work, and neither
   can codex. Options:
   - **Stop the native backend** (proposed). Keep `doctor` saying Windows is
     not available; point Windows users to WSL2, where the Linux backend applies
     (not yet tested: no WSL distro on the dev machine).
   - **Reconsider admin.** A one-time admin step that opens the mount manager
     and NUL to app packages. Untested: device permissions are set by drivers at
     start-up, and it is unknown whether a lasting setting exists.
   - **Ship for claude only.** Not useful: claude relies on git.

## Open questions (parked by the user on 2026-12-11, to pick up later)

These must be answered before the plan is written; 1 and 2 can stop the
backend.

1. **Node installed in `C:\Program Files\nodejs`.** A sandboxed tool can't start
   `node`/`npm` from there, so "Claude runs `npm run dev`" fails for anyone with
   the standard Node installer. oh-really itself *can* start that `node.exe` as
   the sandbox's first process (every test did), so Node-based tools such as
   gemini still start, provided oh-really resolves npm's `.cmd` shim to
   `node.exe <script>` instead of going through `cmd.exe`. Only processes the
   tool starts later are affected. Candidates to test: user-level Node installs
   (nvm-windows, fnm, volta, the zip) which can be granted without admin;
   whether claude's native exe even needs Node. If nothing works without admin,
   this is a documented limit with a `doctor` line, or a reason to revisit the
   admin question.
2. **The `NUL` device.** Retest with real stdio handles. Then check what git
   still needs `NUL` for (diff against `/dev/null`, hooks, `2>nul` in scripts)
   and whether anything without admin opens it.
3. **Console.** The tests redirected output to files. An interactive tool must
   keep working with the inherited console: colours, raw input, resize. Test
   with claude itself.
4. **Real tools.** claude (native exe), codex (native exe), gemini (Node) each
   started under LPAC with the grants above.
5. **Hiding a folder.** Tested on a file only. A protected list on a folder
   re-propagates to its children (cost like a grant) and must restore the same
   way.
6. **What if 1 or 2 has no fix that avoids admin?** Ship, stop, or reconsider
   admin. Proposal, not yet agreed: for Node in Program Files, ship with a
   `doctor` line naming the fixes (a per-user Node install, or an admin command
   the user may choose to run; oh-really never asks for admin). For `NUL`, if
   git can't work, stop the Windows backend and decide again, since Claude can't
   do real work without git.
