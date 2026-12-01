#!/usr/bin/env bash
# Checks the x86-64 archive of a release on a Linux machine of another kind:
#   ci/x64-check.sh <autocode-linux-x64.tar.gz>
# It boots an x86-64 Ubuntu in a container, under QEMU's full-system
# emulation, and runs ci/asset-check.sh in it (ci/images/x64-vm). Bun does
# not run under QEMU's user-mode emulation, so a whole machine is emulated;
# that takes some minutes. On an x86-64 machine, run ci/asset-check.sh
# itself. It needs Docker. Env: AUTOCODE_EXPECT_VERSION as for
# ci/asset-check.sh; AUTOCODE_X64_DIR, the cache folder (default
# ~/.autocode-dev/x64-vm): the cloud image, about 600 MB, is downloaded
# there once; AUTOCODE_X64_TIMEOUT, how many seconds the machine may run
# (2400). One run at a time for a cache folder.
set -euo pipefail

archive=${1:-}
if [ -z "$archive" ] || [ ! -f "$archive" ]; then
  echo "usage: ci/x64-check.sh <autocode-linux-x64.tar.gz>" >&2
  exit 2
fi
if [ "$(basename "$archive")" != autocode-linux-x64.tar.gz ]; then
  echo "x64-check: $(basename "$archive") is not" \
    "autocode-linux-x64.tar.gz" >&2
  exit 2
fi

root="$(cd "$(dirname "$0")/.." && pwd)"
from="$(cd "$(dirname "$archive")" && pwd)"
cache=${AUTOCODE_X64_DIR:-$HOME/.autocode-dev/x64-vm}
image=localhost/autocode-ci/x64-vm:latest
name=autocode-x64-check
for tool in docker flock timeout; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "x64-check: $tool is needed and is not installed (it runs on" \
      "Linux)" >&2
    exit 2
  fi
done
mkdir -p "$cache"
exec 9>"$cache/lock"
if ! flock -n 9; then
  echo "x64-check: another run uses $cache" >&2
  exit 1
fi
limit=${AUTOCODE_X64_TIMEOUT:-2400}
assets=$(mktemp -d)
trap 'rm -rf "$assets"; docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
cp "$from/autocode-linux-x64.tar.gz" "$root/ci/asset-check.sh" "$assets/"
if [ -f "$from/SHA256SUMS" ]; then cp "$from/SHA256SUMS" "$assets/"; fi
chmod -R a+rX "$assets"

timeout 1800 docker build -q --label autocode-ci=1 \
  -f "$root/ci/images/x64-vm/Dockerfile" -t "$image" "$root" >/dev/null
docker rm -f "$name" >/dev/null 2>&1 || true
# --init: the container ends when it is told to; the limit here is the
# machine's and the time to download the cloud image
timeout -k 30 $((limit + 1900)) docker run --rm --init --name "$name" \
  --label autocode-ci=1 \
  -e AUTOCODE_EXPECT_VERSION="${AUTOCODE_EXPECT_VERSION:-}" \
  -e AUTOCODE_X64_TIMEOUT="$limit" \
  -v "$cache:/vm" -v "$assets:/assets:ro" "$image"
