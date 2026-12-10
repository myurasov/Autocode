#!/usr/bin/env bash
# Checks one archive of a release on a machine of its kind, Linux or macOS:
#   ci/asset-check.sh <autocode-TARGET.tar.gz>
# It needs no other file of the repository, so it can be copied alone to the
# machine, beside the archive. What it checks, in this order:
#   - the archive's sum, when SHA256SUMS lies beside the archive;
#   - the archive's name fits this machine;
#   - it holds the binary, autocode, which may be run, and its two license
#     files, and nothing else;
#   - the binary starts and prints its version (AUTOCODE_EXPECT_VERSION, like
#     v1.3.3-build113, when set: exactly that one);
#   - under a throwaway home folder, autocode serve answers GET /v1/info with
#     that version, keeps the owner's tokens 0600 and serves the web UI,
#     whose page carries the version; the command line reaches it as the
#     owner.
# A check that fails ends the run when the later ones depend on it. The
# binary is started with none of the caller's values (env -i) and with its
# data folder named, so the user's own folders are never touched; the server
# is stopped at the end. The work folder is made under TMPDIR (/tmp): set
# TMPDIR when programs may not be run there (a noexec mount).
# AUTOCODE_CHECK_WAIT: how many seconds the server may take to answer (60;
# more in an emulated machine).
set -uo pipefail

archive=${1:-}
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  echo "usage: ci/asset-check.sh <autocode-TARGET.tar.gz>" >&2
  exit 2
fi
for tool in curl tar; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "asset-check: $tool is needed and is not installed" >&2
    exit 2
  fi
done
# The server is on this machine: never through a proxy.
curl() { command curl --noproxy '*' "$@"; }

work=$(mktemp -d)
pass=0
fail=0
pid=""

cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
    # ten seconds to end by itself, then it is made to
    local left=50
    while [ "$left" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do
      sleep 0.2
      left=$((left - 1))
    done
    if [ "$left" -eq 0 ]; then kill -9 "$pid" 2>/dev/null; fi
    wait "$pid" 2>/dev/null
  fi
  rm -rf "$work"
}
trap cleanup EXIT

# The checks are functions that read this script's variables: check's own
# are named so that they hide none of them.
check() {
  local check_label="$1"
  shift
  if "$@" >"$work/last.log" 2>&1; then
    pass=$((pass + 1))
    printf 'pass  %s\n' "$check_label"
  else
    fail=$((fail + 1))
    printf 'FAIL  %s\n' "$check_label"
    sed 's/^/      /' "$work/last.log" | tail -20
    return 1
  fi
}

finish() {
  echo "asset-check: $pass passed, $fail failed"
  [ "$fail" -eq 0 ]
  exit $?
}

name=$(basename "$archive")
dir=$(cd "$(dirname "$archive")" && pwd)

# The sum.
sum_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}
# SHA256SUMS names the archive once, with its sum.
same_sum() {
  local want got
  want=$(awk -v n="$name" '$2 == n { print $1 }' "$dir/SHA256SUMS")
  got=$(sum_of "$dir/$name")
  echo "SHA256SUMS says ${want:-nothing for $name}; the archive is $got"
  [ -n "$got" ] && [ "$want" = "$got" ]
}
if [ -f "$dir/SHA256SUMS" ]; then
  check "its sum is the one in SHA256SUMS" same_sum || finish
else
  echo "skip  no SHA256SUMS beside the archive"
fi

# The machine.
case "$(uname -s) $(uname -m)" in
  "Linux x86_64") here=linux-x64 ;;
  "Linux aarch64" | "Linux arm64") here=linux-arm64 ;;
  "Darwin arm64") here=darwin-arm64 ;;
  *) here="none: $(uname -s) $(uname -m)" ;;
esac
for_here() {
  echo "this machine takes autocode-$here.tar.gz; the archive is $name"
  [ "$name" = "autocode-$here.tar.gz" ]
}
check "the archive is for this machine ($here)" for_here || finish

# The files: the binary, a file of its own and no link, and the two
# license files.
bin="$work/bin/autocode"
holds_files() {
  local list
  list=$(tar -tzf "$dir/$name") || return 1
  echo "the archive holds:"
  echo "$list"
  [ "$list" = "autocode
LICENSE
THIRD-PARTY-NOTICES.txt" ] || return 1
  mkdir -p "$work/bin"
  tar -xzf "$dir/$name" -C "$work/bin" || return 1
  [ -f "$bin" ] && [ ! -L "$bin" ] && [ -s "$work/bin/LICENSE" ] &&
    [ -s "$work/bin/THIRD-PARTY-NOTICES.txt" ] || return 1
  if [ ! -x "$bin" ]; then
    echo "$work/bin/autocode may not be run. If the file's mode allows" \
      "it, programs may not be run there: set TMPDIR to a folder where" \
      "they may"
    return 1
  fi
}
check "it holds the binary, autocode, and its two license files" \
  holds_files || finish

# The binary starts with none of the caller's values, under a home folder
# of its own: run from an agent's shell, or with AUTOCODE_HOME set, it would
# else reach for that session or for the owner's real data.
export HOME="$work/home"
mkdir -p "$HOME"
clean=(env -i HOME="$HOME" PATH="$PATH" LANG="${LANG:-C}"
  USER="${USER:-}" LOGNAME="${LOGNAME:-}" TMPDIR="$work")

# The version.
said=$("${clean[@]}" "$bin" --version 2>"$work/version.err" | head -1)
expect=${AUTOCODE_EXPECT_VERSION:-}
says_version() {
  cat "$work/version.err"
  echo "it says: ${said:-nothing}"
  if [ -n "$expect" ]; then
    [ "$said" = "$expect" ]
  else
    grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+[0-9]*)?-(build[0-9]+|dev)$' \
      <<<"$said"
  fi
}
check "it starts and prints its version (${expect:-$said})" says_version ||
  finish
version=${said#v}

# A folder's .env and bunfig.toml are not read. The 1.4.4 binaries read
# them, as a program that Bun compiles does by default: a folder's
# AUTOCODE_URL sent the command line, with its token, to another server, and
# a preload ran inside autocode.
folder_ignored() {
  mkdir -p "$work/a-folder"
  printf 'AUTOCODE_URL=http://127.0.0.1:1\n' >"$work/a-folder/.env"
  printf 'preload = ["./pre.ts"]\n' >"$work/a-folder/bunfig.toml"
  printf 'console.log("PRELOAD RAN")\n' >"$work/a-folder/pre.ts"
  local there
  there=$(cd "$work/a-folder" && "${clean[@]}" "$bin" --version 2>&1)
  echo "in that folder it says: ${there:-nothing}"
  [ "$there" = "$said" ]
}
check "it reads no .env and no bunfig.toml from the folder it is run in" \
  folder_ignored

# The server, on a port where nothing answers yet.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  port=$((20000 + RANDOM % 20000))
  url="http://127.0.0.1:$port"
  curl -s --max-time 2 -o /dev/null "$url/" || break
done
"${clean[@]}" "$bin" serve --listen "127.0.0.1:$port" --id asset-check \
  --data "$HOME/.autocode" >"$work/serve.log" 2>&1 &
pid=$!
info_says() {
  local info=""
  for _ in $(seq "${AUTOCODE_CHECK_WAIT:-60}"); do
    info=$(curl -fsS --max-time 5 "$url/v1/info" 2>/dev/null) && break
    sleep 1
  done
  echo "GET /v1/info: ${info:-no answer}"
  tail -5 "$work/serve.log"
  grep -q '"id":"asset-check"' <<<"$info" &&
    grep -q "\"version\":\"$version\"" <<<"$info"
}
check "autocode serve answers GET /v1/info with that version" info_says ||
  finish
tokens_private() {
  ls -l "$HOME/.autocode"
  [ -n "$(find "$HOME/.autocode/admin.token" -perm 600)" ] &&
    [ -n "$(find "$HOME/.autocode/consumer.token" -perm 600)" ]
}
check "the first start saved the owner's tokens 0600" tokens_private
web_ui() {
  local page
  page=$(curl -fsS --max-time 20 "$url/") || return 1
  grep -o '<meta name="autocode-version"[^>]*>' <<<"$page"
  grep -q '<app-root' <<<"$page" &&
    grep -qF "<meta name=\"autocode-version\" content=\"$version\">" \
      <<<"$page"
}
check "it serves the web UI, and the page carries that version" web_ui
as_owner() {
  "${clean[@]}" "$bin" agents --url "$url" \
    --token-file "$HOME/.autocode/admin.token"
}
check "the command line reaches the server as the owner" as_owner
finish
