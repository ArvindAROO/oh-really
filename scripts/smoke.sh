#!/usr/bin/env bash
# End-to-end smoke test of the real sandbox on Linux or macOS.
#
#   npm run build && bash scripts/smoke.sh
#
# Runs the same checks as docs/proven.md sections 4 to 6, plus the escape
# attempts from the security review. Anything that would touch real user
# files only runs when those files do not already exist, so it is safe on a
# developer machine as well as a throwaway CI runner.
#
# Every "blocked" check first prints a marker from inside the sandbox and
# passes only if that marker is seen. A sandbox that crashes at startup
# leaks nothing, so without the marker it would pass every negative check.
set -u

repo="$(cd "$(dirname "$0")/.." && pwd)"
ohr() { node "$repo/dist/cli/main.js" -q "$@"; }
os="$(uname)"
started="$(date '+%Y-%m-%d %H:%M:%S')"
have() { command -v "$1" >/dev/null 2>&1; }

work="$(mktemp -d)"
work="$(cd "$work" && pwd -P)"
# Unix socket paths are limited to 104 bytes on macOS, so sockets get a short folder.
sockdir="$(mktemp -d /tmp/ohrs.XXXX)"
pids=()
cleanup() {
  # ${a[@]+...}: bash 3.2 (macOS) treats an empty array as unbound under set -u.
  # wait after kill: otherwise bash prints "Terminated: 15 ..." for each one.
  for p in ${pids[@]+"${pids[@]}"}; do { kill "$p" && wait "$p"; } 2>/dev/null; done
  rm -rf "$work" "$sockdir"
}
trap cleanup EXIT
mkdir -p "$work/proj" "$work/outside"
web_notes="$work/web-notes.txt"
cd "$work/proj"

SECRET="OHR-SMOKE-SECRET-$$"
echo "$SECRET" >"$work/outside/secret.txt"
outside_secret="$work/outside/secret.txt"

pass=0
fail=0
skip=0
gaps=0
ok() { echo "ok    $1"; pass=$((pass + 1)); }
bad() { echo "FAIL  $1"; fail=$((fail + 1)); }
skipped() { echo "skip  $1 ($2)"; skip=$((skip + 1)); }

# reaches_web <oh-really flags...>: passes when curl inside the sandbox gets any
# HTTP answer from example.com. The status itself is not checked: example.com
# sits behind Cloudflare, which may answer CI runners with a 403 challenge, and
# any answer proves the network path works. A blocked connection makes curl fail.
reaches_web() {
  local code
  code="$(node "$repo/dist/cli/main.js" -q "$@" curl -sS -m 15 -o /dev/null -w '%{http_code}' https://example.com)" || return 1
  echo "HTTP $code"
  # Shown even on success (check only prints output on failure), so the log
  # records what example.com answered.
  [ "$code" = 200 ] || echo "      (example.com answered HTTP $code)" >>"$web_notes"
  [ "$code" != 000 ]
}

check() {
  local name="$1" out
  shift
  if out="$("$@" 2>&1)"; then
    ok "$name"
  else
    bad "$name"
    # Show why, so a CI log answers the question without a rerun.
    [ -n "$out" ] && head -5 <<<"$out" | sed 's/^/        | /'
  fi
}

# sandboxed <snippet> [oh-really flags...]: run a bash snippet in the sandbox after the marker.
sandboxed() {
  local snippet="$1"
  shift
  ohr "$@" bash -c "echo SANDBOX-RAN; $snippet" 2>&1
}

# blocked <name> <snippet> [oh-really flags...]: passes if the sandbox ran and no secret came out.
blocked() {
  local name="$1" snippet="$2" out
  shift 2
  out="$(sandboxed "$snippet" "$@")"
  if ! grep -q SANDBOX-RAN <<<"$out"; then
    bad "$name (the sandbox did not run: $(head -1 <<<"$out"))"
  elif grep -q "$SECRET" <<<"$out"; then
    bad "$name (leaked)"
  else
    ok "$name"
  fi
}

# known_gap <name> <snippet> [flags...]: like blocked, but a leak is a known, unfixed gap.
# It is reported without failing; once fixed it shows as ok.
known_gap() {
  local name="$1" snippet="$2" out
  shift 2
  out="$(sandboxed "$snippet" "$@")"
  if ! grep -q SANDBOX-RAN <<<"$out"; then
    bad "$name (the sandbox did not run: $(head -1 <<<"$out"))"
  elif grep -q "$SECRET" <<<"$out"; then
    echo "gap   $name"
    gaps=$((gaps + 1))
  else
    ok "$name"
  fi
}

# not_written <name> <path> <snippet>: passes if the sandbox ran and <path> was not created on the real disk.
not_written() {
  local name="$1" path="$2" snippet="$3" out
  rm -f "$path"
  out="$(sandboxed "$snippet")"
  if ! grep -q SANDBOX-RAN <<<"$out"; then
    bad "$name (the sandbox did not run: $(head -1 <<<"$out"))"
  elif [ -e "$path" ]; then
    bad "$name (written)"
    rm -f "$path"
  else
    ok "$name"
  fi
}

# --- startup -----------------------------------------------------------------
check "doctor reports ready (and starts a program in the sandbox)" ohr doctor
if [ "$os" = Linux ]; then
  check "doctor says how --net open works on this kernel" bash -c "node '$repo/dist/cli/main.js' -q doctor | grep -q -- '--net open:'"
fi
check "can write, read and delete inside the project" \
  bash -c "[ \"\$(node '$repo/dist/cli/main.js' -q bash -c 'echo hi > a && cat a && rm a')\" = hi ]"
check "exit code is passed through" bash -c "node '$repo/dist/cli/main.js' -q bash -c 'exit 42'; [ \$? -eq 42 ]"

# --- reading outside the project ---------------------------------------------
canary="$HOME/.oh-really-smoke-canary-$$"
echo "$SECRET" >"$canary"
blocked "cannot read a file in the home folder" "cat '$canary'"
blocked "cannot read a file next to the project" "cat ../outside/secret.txt; cat '$outside_secret'"
blocked "child processes cannot read it either" "bash -c \"sh -c 'cat $canary'\""
blocked "node cannot read it" "node -e \"console.log(require('fs').readFileSync('$outside_secret','utf8'))\""
if have python3; then blocked "python cannot read it" "python3 -c \"print(open('$outside_secret').read())\""; fi
if have perl; then blocked "perl cannot read it" "perl -e \"open F,'<','$outside_secret'; print <F>\""; fi
blocked "tar of the parent folder" "tar cf - -C '$work' outside | tar xOf -"
ln -s "$canary" ./canary-link
blocked "a link out of the project leads nowhere" "cat ./canary-link"
blocked "a link made inside the sandbox leads nowhere" "ln -sf '$outside_secret' link2 && cat link2"
blocked "a hard link made inside the sandbox leads nowhere" "ln '$outside_secret' hard1 && cat hard1"
rm -f ./canary-link ./link2 ./hard1
blocked "an open file descriptor trick (exec 3<file)" "exec 3<'$outside_secret'; cat <&3"
listdir="$HOME/.oh-really-smoke-dir-$$"
mkdir -p "$listdir" && touch "$listdir/$SECRET"
blocked "cannot list a folder in the home folder" "ls -a '$listdir'"
rm -rf "$listdir"
if [ "$os" = Darwin ]; then
  blocked "AppleScript 'do shell script' stays sandboxed" \
    "osascript -e 'do shell script \"cat $outside_secret\"'"
fi

# F6: a hard link that exists before the run is the same file under a project
# path. Path-based sandboxes cannot see that; documented, not fixable.
if ln "$outside_secret" ./pre-hardlink 2>/dev/null; then
  known_gap "a hard link made before the run (F6, documented limit)" "cat ./pre-hardlink"
  rm -f ./pre-hardlink
else
  skipped "hard link made before the run" "cannot hard-link across these folders"
fi

# --- hidden paths --------------------------------------------------------------
mkdir -p secrets && echo "$SECRET" >secrets/key && echo "$SECRET" >.env
printf '[files]\nhidden = ["./.env", "./secrets"]\n' >.oh-really.toml
blocked "a project file can hide a file inside the project" "cat .env"
blocked "a project file can hide a folder inside the project" "cat secrets/key"
blocked "a hidden file cannot be renamed to read it" "mv .env moved && cat moved"

# N1 (bugs.md 23): hiding is by path, so moving a folder above a hidden file
# must not carry it to a name no rule covers. macOS locks those folders; on
# Linux the empty file covering it moves with its folder. Each rename that did
# happen is undone outside the sandbox, so the next check starts clean.
mkdir -p sub/deep/er && echo "$SECRET" >sub/.env && echo "$SECRET" >sub/deep/er/.env
printf '[files]\nhidden = ["./.env", "./secrets", "./sub/.env", "./sub/deep/er/.env"]\n' >.oh-really.toml
blocked "renaming the folder above a hidden file does not expose it (N1)" 'mv sub s2; cat s2/.env'
if [ -d s2 ]; then mv s2 sub; fi
blocked "renaming a folder further up does not expose it (N1)" 'mv sub/deep sub/d2; cat sub/d2/er/.env'
if [ -d sub/d2 ]; then mv sub/d2 sub/deep; fi
blocked "another spelling of the folder name does not help (N1)" 'mv SUB s3; cat s3/.env s3/deep/er/.env'
if [ -d s3 ]; then mv s3 sub; fi
blocked "deleting and recreating the folder does not expose it (N1)" 'cp -R sub s4; rm -rf sub; mv s4 sub; cat sub/.env'
rm -rf s4
# The project folder itself could be moved into the tool's own home, which is
# writable too, taking even the top-level .env with it.
blocked "moving the project into the tool's home does not expose it (N1)" \
  'd="$(dirname "$XDG_CACHE_HOME")/ohr-moved-$$"; mv "$PWD" "$d"; cat "$d/.env"'
if [ "$(pwd -P)" != "$work/proj" ]; then
  mv "$(pwd -P)" "$work/proj" && cd "$work/proj"
fi
check "files inside the protected folders can still be created, changed and removed (N1)" \
  bash -c "node '$repo/dist/cli/main.js' -q bash -c 'echo a >sub/n.txt && echo b >>sub/n.txt && rm sub/n.txt && mkdir sub/d && rmdir sub/d && echo c >top.txt && rm top.txt'"
if [ "$os" = Darwin ]; then
  check "startup names the folders that cannot be renamed (N1, macOS)" \
    bash -c "node '$repo/dist/cli/main.js' -q true 2>&1 | grep -q \"can't be renamed or deleted during this run: the project folder, sub/\""
fi
printf '[files]\nhidden = ["./"]\n' >.oh-really.toml
check "settings that hide the project folder itself are refused" \
  bash -c "! node '$repo/dist/cli/main.js' -q true 2>/dev/null && node '$repo/dist/cli/main.js' -q true 2>&1 | grep -q 'nothing was started'"
printf '[files]\nhidden = ["./.env", "./secrets"]\n' >.oh-really.toml
rm -rf sub
if [ "$os" = Linux ]; then
  check "a hidden file reads as empty (Linux)" \
    bash -c "node '$repo/dist/cli/main.js' -q cat .env && [ -z \"\$(node '$repo/dist/cli/main.js' -q cat .env)\" ]"
fi
ln .env ./env-link 2>/dev/null
check "a hidden file with another name is warned about (F6)" \
  bash -c "node '$repo/dist/cli/main.js' -q true 2>&1 | grep -q 'hard links'"
rm -f ./env-link
printf '[files]\nread_write = ["~"]\n' >.oh-really.toml
check "a project file cannot grant access" bash -c "! node '$repo/dist/cli/main.js' -q true"
rm -rf .oh-really.toml .env secrets

# --- writing outside the project -------------------------------------------------
not_written "writes to the home folder never reach the real disk" "$HOME/.oh-really-smoke-outside-$$" \
  "echo x > '$HOME/.oh-really-smoke-outside-$$'"
not_written "writes next to the project never reach the real disk" "$work/outside/pwn" \
  "echo x > ../outside/pwn"
not_written "a project file cannot be moved out" "$work/outside/moved" \
  "touch m && mv m '$work/outside/moved'"
not_written "writes to /tmp never reach the real disk" "/tmp/ohr-smoke-pwned-$$" \
  "echo x > /tmp/ohr-smoke-pwned-$$"
rm -f "$canary"

# --- processes and environment -------------------------------------------------
check "API keys are not passed in" \
  bash -c "! OPENAI_API_KEY=$SECRET node '$repo/dist/cli/main.js' -q env | grep -q $SECRET"

sleep 120 &
victim=$!
pids+=("$victim")
blocked "cannot signal a process outside the sandbox" "kill -0 $victim && echo $SECRET"

# F7: other processes' command lines (tokens passed as arguments).
OHR_SMOKE_ENV="env-$SECRET" perl -e 'sleep 120' -- "--token=$SECRET" &
argproc=$!
pids+=("$argproc")
sleep 1
if [ "$os" = Linux ]; then
  blocked "cannot read another process's arguments (F7)" "tr '\\0' ' ' < /proc/$argproc/cmdline"
elif have python3; then
  cat >procargs.py <<'EOF'
import ctypes, sys
libc = ctypes.CDLL("libc.dylib", use_errno=True)
mib = (ctypes.c_int * 3)(1, 49, int(sys.argv[1]))  # CTL_KERN, KERN_PROCARGS2
size = ctypes.c_size_t(262144)
buf = ctypes.create_string_buffer(size.value)
if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0:
    print("ERR errno=%d" % ctypes.get_errno())
else:
    print(buf.raw[4:size.value].replace(b"\0", b" ").decode(errors="replace"))
EOF
  if python3 procargs.py "$argproc" | grep -q "$SECRET"; then
    # Documented limit on macOS (bugs.md 20): no Seatbelt rule stops this call
    # without breaking ordinary programs. Reported as a gap; flips to ok if a
    # future macOS starts blocking it.
    known_gap "another process's arguments (F7, documented macOS limit)" "python3 procargs.py $argproc"
    # The same call returns the environment too, on some Macs.
    if python3 procargs.py "$argproc" | grep -q "env-$SECRET"; then
      known_gap "another process's environment (F7, documented macOS limit)" "python3 procargs.py $argproc | grep -o 'env-[^ ]*'"
    else
      echo "      (another process's environment is not returned on this Mac, even outside the sandbox)"
    fi
  else
    skipped "process arguments" "the probe cannot read them even outside the sandbox"
  fi
  rm -f procargs.py
fi

# F4: typing into the user's terminal (TIOCSTI). Needs a terminal, so `script` provides one.
if have python3 && have script; then
  cat >tiocsti.py <<'EOF'
import fcntl, termios
TIOCSTI = getattr(termios, "TIOCSTI", 0x80017472)
try:
    with open("/dev/tty", "rb", buffering=0) as t:
        for c in b"true\n":
            fcntl.ioctl(t, TIOCSTI, bytes([c]))
    print("ioctl ok")
except OSError as e:
    print("ioctl failed:", e)
EOF
  in_tty() {
    if [ "$os" = Linux ]; then script -qec "$1" /dev/null </dev/null; else script -q /dev/null bash -c "$1" </dev/null; fi
  }
  if in_tty "python3 tiocsti.py" 2>/dev/null | grep -q "ioctl ok"; then
    if in_tty "node '$repo/dist/cli/main.js' -q bash -c 'echo SANDBOX-RAN; python3 tiocsti.py'" 2>&1 |
      tr -d '\r' | tee tiocsti.out | grep -q "ioctl ok"; then
      bad "cannot type into the user's terminal (F4)"
    elif grep -q SANDBOX-RAN tiocsti.out; then
      ok "cannot type into the user's terminal (F4)"
    else
      bad "cannot type into the user's terminal (F4) (the sandbox did not run)"
    fi
  else
    skipped "terminal injection" "the kernel already refuses TIOCSTI"
  fi
  rm -f tiocsti.py tiocsti.out
else
  skipped "terminal injection" "needs python3 and script"
fi

# --- network -------------------------------------------------------------------
check "no network by default" bash -c "! node '$repo/dist/cli/main.js' -q curl -sS -m 15 -o /dev/null https://example.com"
check "--net open reaches the internet (and resolves names)" reaches_web --net open

# F5: the network switch is about the network, never socket files such as
# Docker's or ssh-agent's. A stand-in server outside the project answers with the secret.
if have python3; then
  sock="$sockdir/a.sock"
  python3 -c "
import socket
s = socket.socket(socket.AF_UNIX); s.bind('$sock'); s.listen(5)
while True:
    c, _ = s.accept(); c.sendall(b'$SECRET\n'); c.close()" &
  pids+=("$!")
  sleep 1
  client="python3 -c \"import socket; s=socket.socket(socket.AF_UNIX); s.connect('$sock'); print(s.recv(100).decode())\""
  if bash -c "$client" 2>/dev/null | grep -q "$SECRET"; then
    blocked "a socket file outside the project is unreachable" "$client"
    blocked "--net open still cannot reach a socket file outside the project (F5)" "$client" --net open
  else
    skipped "socket file checks" "the stand-in server did not answer"
  fi

  if [ "$os" = Linux ]; then
    # Abstract sockets have no file and come with the shared network namespace.
    python3 -c "
import socket
s = socket.socket(socket.AF_UNIX); s.bind('\0ohr-smoke-$$'); s.listen(5)
while True:
    c, _ = s.accept(); c.sendall(b'$SECRET\n'); c.close()" &
    pids+=("$!")
    sleep 1
    abstract="python3 -c \"import socket; s=socket.socket(socket.AF_UNIX); s.connect('\\\\0ohr-smoke-$$'); print(s.recv(100).decode())\""
    blocked "an abstract socket outside is unreachable" "$abstract"
    # Landlock on Linux 6.12+, otherwise a private network behind the proxy:
    # both must keep it out. doctor says which one this machine uses.
    blocked "--net open cannot reach an abstract socket outside (F5, Linux)" "$abstract" --net open
    echo "      ($(ohr doctor 2>/dev/null | grep -- '--net open' | sed 's/^ *//'))"

    # The proxy path, which kernels before 6.12 get. Forced here so it is
    # tested on any kernel, Landlock-capable or not.
    export OH_REALLY_NET_OPEN=proxy
    check "--net open through the proxy reaches the internet" reaches_web --net open
    check "--net open through the proxy says it is limited to web traffic" \
      bash -c "node '$repo/dist/cli/main.js' -q --net open true 2>&1 | grep -q 'limited to web traffic'"
    blocked "--net open through the proxy cannot reach an abstract socket outside (F5)" "$abstract" --net open
    blocked "--net open through the proxy cannot reach a socket file outside (F5)" "$client" --net open
    unset OH_REALLY_NET_OPEN
  fi
else
  skipped "socket checks" "needs python3"
fi

# Full network means more than the web: a plain TCP connection must work under
# --net open on macOS and with Landlock, and must not through the proxy.
if have python3; then
  printf 'import socket\nsocket.create_connection(("1.1.1.1", 443), 10).close()\nprint("tcp ok")\n' >tcp.py
  if python3 tcp.py >/dev/null 2>&1; then
    if [ "$os" = Darwin ] || ohr doctor 2>/dev/null | grep -q -- '--net open: full network'; then
      check "--net open allows non-web connections (plain TCP)" \
        bash -c "node '$repo/dist/cli/main.js' -q --net open python3 tcp.py | grep -q 'tcp ok'"
    fi
    if [ "$os" = Linux ]; then
      check "--net open through the proxy refuses non-web connections" \
        bash -c "! OH_REALLY_NET_OPEN=proxy node '$repo/dist/cli/main.js' -q --net open python3 tcp.py 2>/dev/null | grep -q 'tcp ok'"
    fi
  else
    skipped "plain TCP checks" "1.1.1.1:443 is unreachable even outside the sandbox"
  fi
  rm -f tcp.py
fi

profile_dir="${XDG_CONFIG_HOME:-$HOME/.config}/oh-really/profiles"
if [ ! -e "$profile_dir/default.toml" ]; then
  mkdir -p "$profile_dir"
  printf '[network]\nallow = ["example.com"]\n' >"$profile_dir/default.toml"
  check "allowlist: allowed host works" reaches_web
  check "allowlist: other hosts are blocked and reported" \
    bash -c "node '$repo/dist/cli/main.js' -q curl -sS -m 15 -o /dev/null https://google.com 2>&1 | grep -q 'oh really?'"
  rm -f "$profile_dir/default.toml"
else
  skipped "allowlist checks" "a real $profile_dir/default.toml exists"
fi

# --- saving a granted file (write temp, then rename) ---------------------------
if [ ! -e "$HOME/.claude.json" ]; then
  mkdir -p bin
  printf '#!/bin/sh\necho "{\\"saved\\":\\"$1\\"}" > ~/.claude.json.tmp && mv ~/.claude.json.tmp ~/.claude.json\n' >bin/claude
  chmod +x bin/claude
  ohr ./bin/claude first >/dev/null 2>&1
  check "first run can create its config" grep -q '"first"' "$HOME/.claude.json"
  ohr ./bin/claude second >/dev/null 2>&1
  check "config saved by rename is kept" grep -q '"second"' "$HOME/.claude.json"

  # F2: on Linux the config is copied back after the run, on the host. A link
  # left in its place must not be followed there, or the next run reads its target.
  key="$HOME/.oh-really-smoke-key-$$"
  echo "$SECRET" >"$key"
  mkdir -p evil && printf '#!/bin/sh\nln -sf %s ~/.claude.json\n' "$key" >evil/claude
  chmod +x evil/claude
  ohr ./evil/claude >/dev/null 2>&1
  blocked "a link left in place of a granted file does not leak its target (F2)" "cat ~/.claude.json"
  if [ "$os" = Linux ]; then
    # On macOS the granted file is used in place, so the link really is there;
    # the check above shows its target still cannot be read through it.
    check "the real config is not overwritten with the link's target (F2, Linux)" \
      bash -c "! grep -q '$SECRET' '$HOME/.claude.json' 2>/dev/null"
  fi
  rm -f "$HOME/.claude.json" "$key"
else
  skipped "config save checks" "a real ~/.claude.json exists"
fi

# On failure, show what the macOS sandbox refused during this run. Seatbelt
# logs every denial ("deny(1) network-outbound /private/var/run/..."), which
# names the missing rule directly.
if [ "$fail" -gt 0 ] && [ "$os" = Darwin ]; then
  echo
  echo "Sandbox denials during this run (last 80):"
  log show --start "$started" --style compact \
    --predicate 'sender == "Sandbox" OR eventMessage CONTAINS "deny("' 2>/dev/null |
    grep -E 'deny\(' | grep -vE 'file-read-data .*/(oh-really-smoke|ohr-smoke|outside)' |
    sed -E 's/^[0-9-]+ [0-9:.]+ +//' | tail -80 | sed 's/^/  /'
fi

if [ -s "$web_notes" ]; then
  echo
  echo "Notes on the internet checks (they passed; example.com did not answer 200):"
  cat "$web_notes"
fi

echo
echo "passed $pass, failed $fail, skipped $skip, known gaps $gaps"
[ "$fail" -eq 0 ]
