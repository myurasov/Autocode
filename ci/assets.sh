#!/usr/bin/env bash
# Packs a build's binaries as a release's assets, on the Linux machine that
# built them:
#   AUTOCODE_TARGETS=all ci/dist.sh && ci/assets.sh [dist folder]
# For each target, <dist>/autocode-<target> becomes
# <dist>/assets/autocode-<target>.tar.gz, which holds the binary, autocode
# (mode 0755), Autocode's LICENSE and THIRD-PARTY-NOTICES.txt (what the
# binary contains besides Autocode: ci/notices.ts); <dist>/assets/SHA256SUMS
# has the archives' sums. The dist folder is dist/ unless named. A release
# carries every target: a missing one is refused, unless
# AUTOCODE_ASSET_TARGETS names the ones to pack. AUTOCODE_NOTICES names a
# ready notices file (tests).
# An archive's bytes depend only on its three files and the binary's time:
# fixed order and owner, and no time of packing (gzip -n).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dist=${1:-"$root/dist"}
targets=${AUTOCODE_ASSET_TARGETS:-linux-arm64 linux-x64 darwin-arm64}

# What a build before left goes first: after a refusal below, nothing
# older lies there to be published by mistake.
out="$dist/assets"
rm -rf "$out"
for target in $targets; do
  if [ ! -f "$dist/autocode-$target" ]; then
    echo "assets: $dist/autocode-$target is missing: build every target" \
      "with AUTOCODE_TARGETS=all ci/dist.sh" >&2
    exit 1
  fi
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ -n "${AUTOCODE_NOTICES:-}" ]; then
  cp "$AUTOCODE_NOTICES" "$work/notices"
else
  (cd "$root" && bun ci/notices.ts) >"$work/notices"
fi

mkdir -p "$out"
for target in $targets; do
  rm -rf "$work/in"
  mkdir "$work/in"
  cp -p "$dist/autocode-$target" "$work/in/autocode"
  cp "$root/LICENSE" "$work/in/LICENSE"
  cp "$work/notices" "$work/in/THIRD-PARTY-NOTICES.txt"
  chmod 0755 "$work/in/autocode"
  chmod 0644 "$work/in/LICENSE" "$work/in/THIRD-PARTY-NOTICES.txt"
  # the license files carry the binary's time
  touch -r "$work/in/autocode" "$work/in/LICENSE" \
    "$work/in/THIRD-PARTY-NOTICES.txt"
  tar -C "$work/in" --owner=0 --group=0 --numeric-owner -cf - \
    autocode LICENSE THIRD-PARTY-NOTICES.txt |
    gzip -n -9 >"$out/autocode-$target.tar.gz"
done
(cd "$out" && sha256sum autocode-*.tar.gz >SHA256SUMS)
ls -l "$out"
echo "assets: $out holds the release's files; check each archive on a" \
  "machine of its kind with ci/asset-check.sh"
