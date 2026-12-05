# An OpenCode "machine" for tests: a pinned OpenCode release with ripgrep and
# git, run as a normal user. The plugin and the client config are added at start
# (ci/images/node/entrypoint.sh, in the node image built on this one), the way
# `autocode plugin install` does it.
FROM ubuntu:24.04

ARG TARGETARCH
ARG OPENCODE_VERSION=2.4.5

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl ripgrep git tini procps \
  && rm -rf /var/lib/apt/lists/*

# The release's archive, checked against the table of sums: a version the
# table does not list is refused.
COPY sums.txt /tmp/opencode-sums.txt
RUN set -eu; \
  case "${TARGETARCH:-arm64}" in \
    arm64) asset=opencode-linux-arm64.tar.gz ;; \
    amd64) asset=opencode-linux-x64-baseline.tar.gz ;; \
    *) echo "unsupported arch $TARGETARCH"; exit 1 ;; \
  esac; \
  sum="$(awk -v v="$OPENCODE_VERSION" -v a="$asset" \
    '$1 == v && $2 == a { print $3 }' /tmp/opencode-sums.txt)"; \
  if [ -z "$sum" ]; then \
    echo "no sum for OpenCode $OPENCODE_VERSION ($asset) in sums.txt"; \
    exit 1; \
  fi; \
  curl -fsSL --max-time 300 -o /tmp/opencode.tgz \
    "https://opencode.ai/files/bin/${OPENCODE_VERSION}/${asset}"; \
  echo "${sum}  /tmp/opencode.tgz" | sha256sum -c -; \
  tar -xzf /tmp/opencode.tgz -C /usr/local/bin opencode; \
  rm /tmp/opencode.tgz /tmp/opencode-sums.txt; \
  chmod 0755 /usr/local/bin/opencode

RUN useradd -m -s /bin/bash dev \
  && mkdir -p /home/dev/work \
  && chown -R dev:dev /home/dev
USER dev
ENV HOME=/home/dev \
  OPENCODE_DISABLE_AUTOUPDATE=1 \
  OPENCODE_DISABLE_MODELS_FETCH=1 \
  OPENCODE_DISABLE_CLAUDE_CODE=1
RUN opencode --version </dev/null
WORKDIR /home/dev/work
