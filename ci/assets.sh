#!/usr/bin/env bash
# Packs a build's binaries as a release's assets, on the Linux machine that
# built them:
#   AUTOCODE_TARGETS=all ci/dist.sh && ci/assets.sh [dist folder]
# For each target, <dist>/autocode-<target> becomes
# <dist>/assets/autocode-<target>.tar.gz, which holds one file, autocode
# (mode 0755), and <dist>/assets/SHA256SUMS has the archives' sums. The dist
# folder is dist/ unless named. A release carries every target: a missing one
# is refused, unless AUTOCODE_ASSET_TARGETS names the ones to pack.
# An archive's bytes depend only on the binary and its time: fixed order and
# owner, and no time of packing (gzip -n).
set -euo pipefail

dist=${1:-"$(dirname "$0")/../dist"}
targets=${AUTOCODE_ASSET_TARGETS:-linux-arm64 linux-x64 darwin-arm64}

for target in $targets; do
  if [ ! -f "$dist/autocode-$target" ]; then
    echo "assets: $dist/autocode-$target is missing: build every target" \
      "with AUTOCODE_TARGETS=all ci/dist.sh" >&2
    exit 1
  fi
done

out="$dist/assets"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -rf "$out"
mkdir -p "$out"
for target in $targets; do
  rm -rf "$work/in"
  mkdir "$work/in"
  cp -p "$dist/autocode-$target" "$work/in/autocode"
  chmod 0755 "$work/in/autocode"
  tar -C "$work/in" --owner=0 --group=0 --numeric-owner -cf - autocode |
    gzip -n -9 >"$out/autocode-$target.tar.gz"
done
(cd "$out" && sha256sum autocode-*.tar.gz >SHA256SUMS)
ls -l "$out"
echo "assets: $out holds the release's files; check each archive on a" \
  "machine of its kind with ci/asset-check.sh"
