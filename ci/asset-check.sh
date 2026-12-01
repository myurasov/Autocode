#!/usr/bin/env bash
# Checks one archive of a release on a machine of its kind, Linux or macOS:
#   ci/asset-check.sh <autocode-TARGET.tar.gz>
# It needs no other file of the repository, so it can be copied alone to the
# machine, beside the archive. What it checks, in this order:
#   - the archive's sum, when SHA256SUMS lies beside the archive;
#   - the archive's name fits this machine;
#   - it holds one file, autocode, which may be run;
#   - the binary starts and prints its version (AUTOCODE_EXPECT_VERSION, like
#     v1.3.3-build113, when set: exactly that one);
#   - under a throwaway home folder, autocode serve answers GET /v1/info with
#     that version, keeps the owner's tokens 0600 and serves the web UI,
#     whose page carries the version; the command line reaches it as the
#     owner.
# A check that fails ends the run when the later ones depend on it. The
# user's own folders are never touched, and the server is stopped at the
# end. AUTOCODE_CHECK_WAIT: how many seconds the server may take to answer
# (60; more in an emulated machine).
set -uo pipefail

archive=${1:-}
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  echo "usage: ci/asset-check.sh <autocode-TARGET.tar.gz>" >&2
  exit 2
fi

work=$(mktemp -d)
pass=0
fail=0
pid=""

cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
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
same_sum() {
  local want got
  want=$(grep " $name\$" "$dir/SHA256SUMS" | cut -d' ' -f1)
  got=$(sum_of "$dir/$name")
  echo "SHA256SUMS says ${want:-nothing for $name}; the archive is $got"
  [ -n "$want" ] && [ "$want" = "$got" ]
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

# The one file.
bin="$work/bin/autocode"
one_file() {
  local list
  list=$(tar -tzf "$dir/$name") || return 1
  echo "the archive holds: $list"
  [ "$list" = autocode ] || return 1
  mkdir -p "$work/bin"
  tar -xzf "$dir/$name" -C "$work/bin" && [ -x "$bin" ]
}
check "it holds one file, autocode" one_file || finish

# Run from an agent's shell, this script would pass that session's values on:
# the binary starts without them, under a home folder of its own.
export HOME="$work/home"
mkdir -p "$HOME"
clean=(env -u OPENCODE_SESSION_ID -u OPENCODE -u AGENT -u AI_AGENT
  -u OPENCODE_CALLER -u OPENCODE_TERMINAL -u AUTOCODE_URL -u AUTOCODE_TOKEN
  -u AUTOCODE_SERVER_ID -u AUTOCODE_SESSION -u XDG_CONFIG_HOME
  -u XDG_DATA_HOME -u XDG_STATE_HOME -u XDG_CACHE_HOME)

# The version.
said=$("${clean[@]}" "$bin" --version 2>"$work/version.err" | head -1)
expect=${AUTOCODE_EXPECT_VERSION:-}
says_version() {
  cat "$work/version.err"
  echo "it says: ${said:-nothing}"
  if [ -n "$expect" ]; then
    [ "$said" = "$expect" ]
  else
    printf '%s' "$said" |
      grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+-(build[0-9]+|dev)$'
  fi
}
check "it starts and prints its version (${expect:-$said})" says_version ||
  finish
version=${said#v}

# The server.
port=$((20000 + RANDOM % 20000))
url="http://127.0.0.1:$port"
"${clean[@]}" "$bin" serve --listen "127.0.0.1:$port" --id asset-check \
  >"$work/serve.log" 2>&1 &
pid=$!
info_says() {
  local info=""
  for _ in $(seq "${AUTOCODE_CHECK_WAIT:-60}"); do
    info=$(curl -fsS --max-time 5 "$url/v1/info" 2>/dev/null) && break
    sleep 1
  done
  echo "GET /v1/info: ${info:-no answer}"
  tail -5 "$work/serve.log"
  printf '%s' "$info" | grep -q '"id":"asset-check"' &&
    printf '%s' "$info" | grep -q "\"version\":\"$version\""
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
  printf '%s' "$page" | grep -o '<meta name="autocode-version"[^>]*>'
  printf '%s' "$page" | grep -q '<app-root' &&
    printf '%s' "$page" |
    grep -q "<meta name=\"autocode-version\" content=\"$version\">"
}
check "it serves the web UI, and the page carries that version" web_ui
as_owner() {
  "${clean[@]}" "$bin" agents --url "$url" \
    --token-file "$HOME/.autocode/admin.token"
}
check "the command line reaches the server as the owner" as_owner
finish
