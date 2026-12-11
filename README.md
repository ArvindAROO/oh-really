```text
       _                            _ _         ___  ___
  ___ | |__        _ __  ___   __ _| | |_   _  |__ \|__ \
 / _ \| '_ \ _____| '__|/ _ \ / _` | | | | | |   / /  / /
| (_) | | | |_____| |  |  __/| (_| | | | |_| |  |_|  |_|
 \___/|_| |_|     |_|   \___| \__,_|_|_|\__, |  (_)  (_)
                                        |___/
```

<div align="center">

**Your CLI tools, on a leash.**

Run any command-line tool so it can only touch the folder you're working in.
No setup, no admin rights, no lock-in.

```bash
npx oh-really claude
```

_Status: early development. Everything below describes the planned behaviour._

</div>

---

## The problem

Every CLI you install runs with **your** full permissions. It can read any file in your home folder, including the login files of your _other_ tools, and send whatever it wants to the internet.

Most tools behave. Some don't. In November 2026, a popular AI coding app was caught reading users' Claude and Codex login files, without asking, just to count unique users.

You shouldn't have to take every tool's good intentions on faith.

## The fix

Put `oh-really` in front of the command. That's the whole workflow.

```bash
oh-really claude        # instead of: claude
oh-really codex         # instead of: codex
oh-really npx some-cli  # works with anything
```

The tool runs exactly as it normally would, except it can't see what it shouldn't.

---

## Install

> 🚧 **Coming soon.** oh-really isn't on npm yet. The commands below are what installing will look like.

```bash
npm install -g oh-really
```

Or try it without installing:

```bash
npx oh-really <tool>
```

Requires Node.js 22.13 or later. Works on **Windows 10/11**, **macOS 12+** and **most modern Linux** distributions.

---

## What you get

### 📁 Stays in its lane

The tool can read, write and run things **inside the current folder only**. Your documents, other projects and SSH keys simply don't exist as far as it's concerned.

### 🔐 Secrets stay separate

Claude sees Claude's settings. Codex sees Codex's. Neither can peek at the other, and an unrelated app can see neither.

### 🌐 Only talks to who it should

Each tool gets a short list of sites it's allowed to reach, usually just its own API. Analytics, trackers and telemetry are quietly blocked.

```
$ oh-really log t3code
  ✓ api.anthropic.com
  ✗ telemetry.example.com     blocked
```

### 👀 Calls out bad behaviour

When a tool reaches for something it shouldn't, you hear about it:

```
oh really? t3code tried to read ~/.claude.json, denied
```

### 🛠️ Everyday work just works

- **Git:** commit, branch and diff as usual. Your SSH keys and git logins are never passed in, so the tool can only push where it has its own access (a folder remote, or a token you gave it).
- **Packages:** `npm i -g`, `pip install` and friends work. They install into a private space for that tool, so your real setup is never touched.
- **Everything it starts** (shells, scripts, sub-agents) follows the same rules automatically.

### 🚨 Break glass when you need it

Sometimes you just want the tool to go wild. That's your call, and only yours. A tool can never lift its own restrictions.

```bash
oh-really --net open claude          # allow full internet
oh-really --rw ../other-repo claude  # allow one extra folder
oh-really --yolo claude              # all guards down
```

`--net open` opens the network and nothing else. The tool can reach any address, including services on `localhost`, but local sockets such as Docker's, ssh-agent's or your X11 display stay out of reach, and the folder rules do not change. On Linux older than 6.12 the kernel can't keep those sockets out of a shared network, so `--net open` goes through a proxy instead and is limited to web traffic (HTTP and HTTPS). `oh-really doctor` tells you which one you get.

---

## Promises

oh-really is a **convenience, not a cage**. It never takes anything away from you.

|                            |                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Never locks your files** | Restrictions vanish the moment the tool exits. Uninstall any time and nothing needs undoing.                                                         |
| **Never limits you**       | Your terminal, editor and a plain `claude` run exactly as before. Only what you launch through oh-really is restricted.                              |
| **Never needs admin**      | Everyday use requires no root, sudo or administrator rights.                                                                                         |
| **Never phones home**      | No telemetry, no accounts, no analytics. Ironically, that's the whole point.                                                                         |
| **Never guesses**          | Before each run it checks that your system really supports every protection it promises. If something's missing, it tells you instead of pretending. |

---

## Commands

| Command                         | What it does                                                |
| ------------------------------- | ----------------------------------------------------------- |
| `oh-really <tool>`              | Run a tool, confined to the current folder                  |
| `oh-really explain <tool>`      | Show in plain words what that tool may do                   |
| `oh-really log <tool>`          | See what it accessed and what got blocked                   |
| `oh-really doctor`              | Check that your system is fully supported                   |
| `oh-really shim install <tool>` | _Optional:_ make plain `<tool>` always go through oh-really |
| `oh-really cleanup`             | Remove every trace oh-really has left behind                |

Popular tools (Claude, Codex, Gemini, Aider and more) come with ready-made settings. Unknown tools get the strictest settings by default: current folder only, no internet.

```
$ oh-really doctor
  ✓ Windows 10 22H2, supported
  ✓ project drive is NTFS
  ✓ folder isolation working
  ✓ network filtering working
```

---

## Configuration

You don't need to configure anything, but if you want to, settings live in simple TOML files.

- **Per tool:** `~/.config/oh-really/profiles/<tool>.toml` changes how that tool runs everywhere.
- **Per project:** `.oh-really.toml` in a project folder applies only there. It can only _tighten_ the rules, never loosen them, so a downloaded repo can't grant itself extra access.

```toml
# ~/.config/oh-really/profiles/claude.toml

[files]
read_write = ["./"]                 # the current folder (always allowed)
read_only  = ["~/.gitconfig"]       # extra files it may read
hidden     = ["./.env"]             # keep these out of reach, even inside the folder

[network]
allow = ["api.anthropic.com", "github.com"]   # everything else is blocked

```

Run `oh-really explain claude` anytime to see the final rules in plain words. It also points out settings that can't work, such as hiding the project folder itself; `oh-really doctor` checks every profile against the current folder the same way.

On macOS, a folder that holds a hidden file (and the project folder around it) can't be renamed or deleted while the tool runs, so the hidden file can't be moved out from under its rule. Files inside those folders work as normal. oh-really tells you which folders are locked when it starts.

Two environment variables, set in your own shell. You normally need neither:

- `OH_REALLY_QUIET=1` hides the banner, like `-q`.
- `OH_REALLY_NET_OPEN=proxy` (Linux only) makes `--net open` use the proxy even on Linux 6.12 or later, so you get web traffic only. The test suite uses it to check the proxy path on new kernels. You might also set it if a tool misbehaves under `--net open` and you want to rule out the newer path. It can only reduce access, and a sandboxed tool can't set it for oh-really.

---

## FAQ

**Will it break my project if I stop using it?**
No. Nothing about your folder changes. Stop using oh-really and everything is exactly as it was.

**Does it slow tools down?**
Startup takes a moment longer. After that, the tool runs at normal speed.

**Can a tool detect it and get around it?**
A tool can notice it's restricted, but it can't turn the restrictions off. They're enforced by your operating system, not by oh-really itself.

**Does it stop a tool from misusing its _own_ login?**
Partly. A tool still has its own credentials (it needs them to work), but the network allowlist stops it from sending data anywhere you haven't approved.

**Do I need to configure anything?**
No. Sensible defaults ship for popular tools. You can tweak them per tool or per project if you want.

**What can't it protect against?**
A few things, on purpose or because no sandbox can:

- **Hard links.** oh-really hides and blocks _paths_. A hard link is the same file under a second name, so a link that already exists inside the project reads its file even when that file sits outside the project or is `hidden`. The tool can't create new ones; it can only use links that were there before the run. oh-really warns when a hidden file has other names. pnpm hard-links `node_modules` to a shared store by default, so a tool that edits a package there changes it in your other projects too. Set `package-import-method = copy` in `.npmrc` to avoid that.
- **File details on macOS.** A tool can't read or list files outside the project, but it can check whether a path exists and see its size and dates (for example, whether `~/.aws/credentials` exists). On Linux, paths outside the sandbox don't exist at all.
- **Your other programs' command lines on macOS.** A tool can read the command line of any program you're running, and on some Macs the environment variables it started with. macOS's sandbox has no rule that stops this. Don't pass secrets as command-line arguments (`--token=...`, `mysql -pSECRET`), and prefer a password manager or keychain to API keys exported in your shell profile while a sandboxed tool runs. On Linux, other programs aren't visible at all.
- **Project files that run code later.** Anything the tool writes in your project is yours to review: git hooks and config, `package.json` scripts, `Makefile`, `.envrc`, editor tasks. These run with your full rights when _you_ use them.
- **Local services under `--net open`.** Open means the whole network, including services listening on `localhost` (a local database, a dev server).

---

## Contributing

Ideas, bug reports and new tool profiles are welcome. Open an issue or a pull request.

## License

[Apache-2.0](LICENSE)
