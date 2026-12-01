# QEMU's full-system emulation of an x86-64 machine, for ci/x64-check.sh: it
# boots an Ubuntu cloud image and runs ci/asset-check.sh in it. Bun does not
# run under QEMU's user-mode emulation, so an x86-64 binary is checked in a
# whole emulated machine when no real one is at hand.
FROM debian:trixie-slim

RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y \
    --no-install-recommends \
    qemu-system-x86 qemu-utils cloud-image-utils genisoimage curl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY ci/images/x64-vm/boot.sh /usr/local/bin/boot.sh
CMD ["bash", "/usr/local/bin/boot.sh"]
