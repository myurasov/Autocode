#!/usr/bin/env bash
# Prints the path of an OpenCode binary of one version for this machine:
#   ci/opencode-bin.sh VERSION
# For the suite that runs on the machine itself (agents), so that it runs the
# OpenCode the run names. The installed OpenCode (~/.opencode/bin/opencode)
# when it is that version; else the release's archive, downloaded once,
# checked against ci/images/opencode/sums.txt and kept in the cache
# (AUTOCODE_CI_CACHE, default ~/.cache/autocode-ci). A binary is asked for its
# version with an empty home folder, so one that is newer than the installed
# OpenCode never touches the machine's own OpenCode data.
# Env for tests: OPENCODE_SUMS (another table), OPENCODE_FILES (another
# address than https://opencode.ai/files/bin).
set -euo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "usage: ci/opencode-bin.sh VERSION (for example 2.4.5)" >&2
  exit 2
fi
version="$1"
here="$(cd "$(dirname "$0")" && pwd)"
sums="${OPENCODE_SUMS:-$here/images/opencode/sums.txt}"
files="${OPENCODE_FILES:-https://opencode.ai/files/bin}"
cache="${AUTOCODE_CI_CACHE:-$HOME/.cache/autocode-ci}/opencode/$version"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home"

# What a binary says its version is: "opencode v2.4.5" gives 2.4.5.
version_of() {
  env -i PATH="$PATH" HOME="$work/home" OPENCODE_DISABLE_AUTOUPDATE=1 \
    timeout 30 "$1" --version </dev/null 2>/dev/null | head -1 |
    sed -E 's/^(opencode )?v?//'
}

installed="$HOME/.opencode/bin/opencode"
if [ -x "$installed" ] && [ "$(version_of "$installed")" = "$version" ]; then
  echo "$installed"
  exit 0
fi
if [ -x "$cache/opencode" ] &&
  [ "$(version_of "$cache/opencode")" = "$version" ]; then
  echo "$cache/opencode"
  exit 0
fi

case "$(uname -s)-$(uname -m)" in
  Linux-aarch64 | Linux-arm64) asset=opencode-linux-arm64.tar.gz ;;
  Linux-x86_64) asset=opencode-linux-x64-baseline.tar.gz ;;
  *)
    echo "OpenCode $version is not installed here, and this script \
downloads it for Linux only: install OpenCode $version" >&2
    exit 1
    ;;
esac
sum="$(awk -v v="$version" -v a="$asset" \
  '$1 == v && $2 == a { print $3 }' "$sums")"
if [ -z "$sum" ]; then
  echo "no sum for OpenCode $version ($asset) in $sums: add its line \
(sums.txt says how)" >&2
  exit 1
fi
curl -fsSL --max-time 600 -o "$work/opencode.tgz" "$files/$version/$asset"
if ! echo "$sum  $work/opencode.tgz" | sha256sum -c - >/dev/null 2>&1; then
  echo "$files/$version/$asset does not have the sum $sums lists for it" >&2
  exit 1
fi
tar -xzf "$work/opencode.tgz" -C "$work" opencode
chmod 0755 "$work/opencode"
says="$(version_of "$work/opencode")"
if [ "$says" != "$version" ]; then
  echo "the binary in $files/$version/$asset says it is ${says:-nothing}, \
not $version" >&2
  exit 1
fi
mkdir -p "$cache"
mv -f "$work/opencode" "$cache/opencode"
echo "$cache/opencode"
