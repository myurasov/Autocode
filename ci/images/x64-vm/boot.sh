#!/usr/bin/env bash
# Inside the x64-vm container (ci/x64-check.sh starts it): boots an x86-64
# Ubuntu under QEMU's full-system emulation and runs /assets/asset-check.sh
# there, as the image's user ubuntu, on /assets/autocode-linux-x64.tar.gz.
#   /vm      the cache: the cloud image, downloaded once and checked against
#            Ubuntu's own SHA256SUMS; this run's disk and its serial log
#   /assets  the archive, SHA256SUMS when there is one, asset-check.sh
# The machine's serial console is the log; the check's lines are printed
# from it, and this script ends as the check did.
set -euo pipefail

cd /vm
site=https://cloud-images.ubuntu.com/releases/24.04/release
base=ubuntu-24.04-server-cloudimg-amd64.img
if [ ! -s "$base" ]; then
  echo "x64-check: downloading $base (about 600 MB, once)"
  curl -fsSL --max-time 1800 -o "$base.part" "$site/$base"
  want=$(curl -fsSL --max-time 60 "$site/SHA256SUMS" |
    awk -v n="*$base" '$2 == n { print $1 }' || true)
  got=$(sha256sum "$base.part" | cut -d' ' -f1)
  if [ -z "$want" ] || [ "$want" != "$got" ]; then
    echo "x64-check: $base is not the file Ubuntu's SHA256SUMS names" >&2
    rm -f "$base.part"
    exit 1
  fi
  mv "$base.part" "$base"
fi

rm -rf run
mkdir run
# what this run leaves in the cache belongs to the cache folder's owner
trap 'chown -R --reference=/vm /vm/run /vm/*.img 2>/dev/null || true' EXIT
qemu-img create -q -f qcow2 -b "/vm/$base" -F qcow2 run/disk.qcow2 12G
cat >run/user-data <<UD
#cloud-config
runcmd:
  - |
    mkdir -p /mnt/assets
    mount -o ro /dev/disk/by-label/ASSETS /mnt/assets
    {
      echo X64-CHECK-BEGIN
      su - ubuntu -c 'uname -sm; \
        AUTOCODE_EXPECT_VERSION="${AUTOCODE_EXPECT_VERSION:-}" \
        AUTOCODE_CHECK_WAIT=600 bash /mnt/assets/asset-check.sh \
        /mnt/assets/autocode-linux-x64.tar.gz'
      echo "X64-CHECK-EXIT \$?"
    } > /dev/ttyS0 2>&1
    poweroff
UD
printf 'instance-id: x64-check\nlocal-hostname: x64-check\n' >run/meta-data
cloud-localds run/seed.iso run/user-data run/meta-data
genisoimage -quiet -V ASSETS -r -J -o run/assets.iso /assets

# -cpu Nehalem: a CPU of 2008, with SSE4.2 and without AVX and AVX2, so the
# run also shows that the baseline binary needs neither.
echo "x64-check: booting the emulated machine (some minutes)"
timeout -k 30 "${AUTOCODE_X64_TIMEOUT:-2400}" qemu-system-x86_64 \
  -machine q35 -cpu Nehalem -smp 4 -m 4096 -nographic -no-reboot \
  -drive file=run/disk.qcow2,if=virtio \
  -drive file=run/seed.iso,if=virtio,format=raw \
  -drive file=run/assets.iso,if=virtio,format=raw,readonly=on \
  -netdev user,id=n0 -device virtio-net-pci,netdev=n0 \
  >run/serial.log 2>&1 || true

tr -d '\r' <run/serial.log |
  sed -n '/^X64-CHECK-BEGIN/,/^X64-CHECK-EXIT/p' | sed '1d;$d'
code=$(tr -d '\r' <run/serial.log |
  sed -n 's/^X64-CHECK-EXIT \([0-9]*\)$/\1/p' | tail -1)
if [ -z "$code" ]; then
  echo "x64-check: the machine ended without a result: see" \
    "run/serial.log in the cache folder" >&2
  exit 1
fi
rm -f run/disk.qcow2 run/assets.iso
exit "$code"
