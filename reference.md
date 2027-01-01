# Autocode Reference <!-- omit in toc -->

Autocode is a long-term autonomy support framework for AI coding agents in [OpenCode](https://opencode.ai). It
gives them what they need to work on their own for days or weeks, alone or as a team, and keeps them under your
control.

This is the reference: every feature, command, file, setting and default. It is written for the owner, the person who
installs and runs Autocode. For a short tour, see [`README.md`](README.md).

- [Overview](#overview)
- [Install](#install)
- [What Agents Can Do](#what-agents-can-do)
- [Wakes](#wakes)
- [Messages](#messages)
- [Locks and Semaphores](#locks-and-semaphores)
- [Questions, Permissions and Approvals](#questions-permissions-and-approvals)
- [When Things Fail](#when-things-fail)
- [Costs and Context](#costs-and-context)
- [Jobs and Runs](#jobs-and-runs)
- [Injected Prompts](#injected-prompts)
- [CLI](#cli)
- [Web UI](#web-ui)
- [Settings](#settings)
- [Files, Tokens and Backups](#files-tokens-and-backups)
- [Operate](#operate): [Upgrade](#upgrade), [Roll Back](#roll-back), [Move the Server](#move-the-server),
  [Replace a Leaked Token](#replace-a-leaked-token), [Stop an Agent That Overspends](#stop-an-agent-that-overspends),
  [Shrink the Database](#shrink-the-database)
- [Troubleshooting](#troubleshooting): [sign-in](#i-cannot-sign-in), [the server](#the-server-does-not-start),
  [after a reboot](#agents-did-not-come-back-after-a-reboot),
  [an offline host](#a-host-is-offline-though-opencode-runs), [missing tools](#the-tools-are-missing),
  ["too old"](#a-host-is-marked-too-old), ["no shell values"](#a-host-is-marked-no-shell-values),
  [the plugin's log](#lines-in-the-plugins-log), [a wake](#a-wake-does-not-come),
  [a message](#a-message-does-not-arrive), [an agent's status](#an-agent-is-not-idle-or-working),
  [a session on two machines](#a-session-exists-on-two-machines), [other symptoms](#other-symptoms)
- [Development](#development)

## Overview

An OpenCode session that registers with Autocode becomes an agent. Each feature is there so that agents can work
for a long time with nobody watching: wakes bring an agent back to its work, messages and locks let agents work
together, retries and compaction get them past failures, jobs hand tasks to fresh agents, and your Inbox, cost caps
and Stop All keep them under your control. You watch and control all of it from a web UI and a command-line tool.

### The Parts

One `autocode` binary holds all four parts.

- **Server:** one per installation. It keeps agents, wakes, messages, your Inbox, locks, jobs, settings and history
  in one SQLite database. It looks for due work about once a second, and serves the API and the web UI.
- **Plugin:** runs inside OpenCode on each machine. `autocode plugin install` puts it into OpenCode's config folder
  as one file, `plugins/autocode/index.js`. It connects every project folder that OpenCode opens to the server. It
  reports turns and costs, runs the checks of wakes, types Autocode's prompts into sessions, and gives sessions the
  `autocode_*` tools and the `autocode` skill.
- **CLI:** the `autocode` command: your commands, and three commands for the scripts that agents start.
- **Web UI:** served by the server. You sign in with the admin token.

The plugin calls the server; the server never connects to another machine. So only the server's address and port
must be reachable from each machine.

### Words Used Here

| Word | Meaning |
|---|---|
| owner | you, the person who runs Autocode. You sign in with the admin token. As an address, `owner` is your Inbox |
| server | the Autocode server. Its ID is a name you choose; machines refuse a server with another ID |
| session | one OpenCode conversation |
| turn | one round of work in a session: from a prompt until the model stops and waits |
| step | one model call inside a turn |
| agent | a session that has registered with Autocode under an ID such as `kaggle:lead` |
| Subagent | a helper session that an agent starts with OpenCode's own subagent tool. It acts for its agent |
| host | one project folder that an OpenCode server has open, on one machine. A machine usually has several hosts. A host is not a machine |
| wake | a prompt that Autocode types into an agent's session later, on a schedule or when it has been idle |
| check | a shell command attached to a wake. Its exit code decides whether the wake is worth a prompt |
| fire | deliver a wake now |
| message | text that one agent, or the owner, sends to another agent or to the owner |
| notice | a line that Autocode itself sends to an agent: a lock was granted, an approval was answered. Its sender is `autocode` |
| Inbox | where everything for the owner lands: messages, alerts and asks. A tab of the web UI, and `autocode inbox` |
| alert | an Inbox item that Autocode raises for the owner when something needs attention |
| ask | a question, a permission prompt or an approval that an agent waits on. Meanwhile the agent is `waiting` |
| Stop All | pauses every agent and interrupts every running turn. A button on the Agents tab, and `autocode stop-all` |
| lock | a named mutex or semaphore that agents on every machine share |
| job | a saved task: a prompt, a model, a host and a trigger |
| run | one execution of a job, in a fresh session that is an agent for as long as the run lasts. The word is used for nothing else here: a wake falls due, is fired, is delivered |
| context | everything the model reads again at each step, measured in tokens. The model's window is the most context that the model can hold |
| compaction | OpenCode replaces the older part of a session with a summary, so that the session can go on. Autocode starts it past `agent.compact_at` |
| token | two things. A secret: the admin token, the consumer token, a session token (see [Tokens](#tokens)). A size: context tokens, as in "500K tokens" |
| TUI | OpenCode's terminal interface, where you talk to a session |
| background service | the OpenCode server that runs without a terminal (`opencode serve --service`). A TUI attaches to it by default |
| Autocode home | the folder that holds everything of an install: `~/.autocode/`. The server keeps its data there unless `--data` names another folder |
| client config | `~/.autocode/client.json` on a machine: the server's URL and the tokens that the plugin and the CLI use there |

### Agent Statuses

An agent has one status: the first of these that applies, in this order.

| Status | Means |
|---|---|
| `offline` | its host is offline, or its session was deleted in OpenCode |
| `paused` | Autocode types nothing into it. Paused by you (`owner`), by Stop All (`stop-all`) or by its daily cap (`cap`) |
| `waiting` | an ask of its own is open |
| `working` | a turn runs |
| `error` | its last turn failed. Autocode retries it, unless the error is one that is not retried |
| `idle` | no turn runs. Autocode can type a prompt |

**Whether a turn runs** is said beside the status, since 1.6.1. A pause does not stop a turn (only Stop All
interrupts), so a paused agent's turn can still run, and the status word does not say when it has ended.

- `autocode agents` and the Agents tab say "paused (a turn runs)" for a paused agent while its turn runs.
- `autocode agents --json` and `GET /v1/agents` have `busy` for every registered agent, for you and for the
  machines' token: `true` while a turn of its session runs, as the server last heard. Wait for `busy` to be
  `false`; do not compare `last_active` with `idle_since`.
- **For an `offline` agent:** one whose host is offline has what the server knew when the host went; one whose
  session was deleted has `false`.
- **It is also `true` from the moment Autocode hands a prompt or a compaction to the plugin,** until the turn it
  starts is reported, or for two minutes when none starts. The status `working` has always meant the same.
- An agent reads `busy` of itself (`autocode me --json`). Of another agent it sees the status word only.

What to do about each: [An Agent Is Not Idle or Working](#an-agent-is-not-idle-or-working).

A host is `online` while its plugin is connected. The server marks it `offline` when it has heard nothing from the
plugin for 65 seconds. A host whose OpenCode is older than 2.3.0 is refused: it is always offline, and marked "too
old".

**A session lives on one host.** The first host that reports a session holds it, and an agent's prompts go there.
A copy of the session on another machine (a session that was exported and imported keeps its ID) cannot take it
while the holder is online, and never by merely having it: see
[A Session Exists on Two Machines](#a-session-exists-on-two-machines).

### How Delivery Works

Autocode types a prompt into an agent's session, which starts a turn, only when all of these hold:

1. No turn runs in the session: it is idle.
2. The agent is not paused, and none of its asks is open.
3. Its host is online.
4. The last prompt was at least `agent.min_interval` ago (1 minute by default).

Whatever falls due meanwhile waits. Then it arrives together, in one prompt that starts with `[autocode]`.

- **While a turn of the agent runs,** messages, notices and wakes do not wait for its end: they join it at its next
  step, after the tool call or model step that runs now. So a long tool call holds them until it ends. OpenCode
  calls this steer delivery. Rules 2 and 3 still apply: a paused, waiting or offline agent gets nothing until
  that ends. The agent's own `autocode_message wait` ends early for what is in the turn already: see
  [List, Read and Wait](#list-read-and-wait).
- **Messages that are not urgent** start no turn before their time, and come along with what does: see
  [Buffered Messages](#buffered-messages).
- **Wakes** join a turn at most once per `agent.min_interval`, and their checks run when they fall due (since 1.9.0):
  see [When a Wake Comes](#when-a-wake-comes).
- **An agent in `error`** gets only retry prompts. Each carries the messages and the wakes that waited.
- **Two prompts do not wait for `agent.min_interval`:** the retry prompt after a failed turn, and the resume prompt
  after a turn that a restart of OpenCode cut (see [When Things Fail](#when-things-fail)).
- What waits is kept in the database, also across server restarts.

### Patterns

Many fields take an ID pattern: `discover`, the `to` of a message, the rules of settings, filters.

- `*` matches any characters, `:` included. `kaggle:*` matches `kaggle:lead` and `kaggle:housing:lead`.
- Other examples: `*:reviewer`, `kaggle:worker-*`.
- A comma list names several: `kaggle:lead,kaggle:worker-1`.
- IDs are case-sensitive.

## Install

1. [Get the binary](#get-the-binary).
2. [Install the server](#install-the-server) on one machine.
3. [Connect each machine](#connect-each-machine) whose OpenCode should use Autocode.
4. [Sign in and check](#sign-in-and-check).

### Requirements

- **OpenCode 2.3.0 or later** on each machine that should use Autocode. An older OpenCode is refused, with every
  host of it: see [A Host Is Marked "too old"](#a-host-is-marked-too-old).
- **The server:** one Linux machine with systemd, ARM64 or x86-64. It may also run agents. The server installs as a
  systemd user service.
- **Linux with glibc.** The Linux binaries need glibc, which most distributions have (Debian, Ubuntu, Fedora,
  Arch). They do not run on Alpine, which has musl in its place.
- **macOS (ARM64):** a Mac has its own archive, `autocode-darwin-arm64.tar.gz`. It runs the CLI, `plugin install`
  and `autocode serve` in the foreground. It cannot install a service.
- **The plugin** runs wherever OpenCode does.
- **Network:** each machine must reach the server's address and port (4848 by default), over a LAN or Tailscale. The
  server speaks plain HTTP, so tokens cross the network as they are: use a network you trust.

### Get the Binary

Each release on GitHub carries the binary for three kinds of machine, and a file with their sums:

| Asset | For | `uname -sm` prints |
|---|---|---|
| `autocode-linux-x64.tar.gz` | Linux, x86-64 | `Linux x86_64` |
| `autocode-linux-arm64.tar.gz` | Linux, ARM64 | `Linux aarch64` |
| `autocode-darwin-arm64.tar.gz` | a Mac with Apple silicon | `Darwin arm64` |
| `SHA256SUMS` | the SHA-256 sums of the three archives | |

Each archive holds the binary, `autocode`, with `LICENSE` and `THIRD-PARTY-NOTICES.txt`: Autocode's license, and
those of the Bun runtime and of the packages built into the binary. Download and unpack the one for your machine,
here Linux on x86-64:

```sh
curl -fsSL https://github.com/myurasov/Autocode/releases/latest/download/autocode-linux-x64.tar.gz | tar -xz autocode
./autocode --version
```

It worked if the second line prints the release and its build, like `v1.10.0-build1`. Without the name at the end,
`tar` unpacks the two license files too, over files of those names in the folder.

- **The newest release, or a certain one.** `releases/latest/download/NAME` is the newest release. For a certain
  one, write its tag: `releases/download/v1.10.0/NAME`. The tag is the version without `-buildN`: a server
  that says `v1.10.0-build1` runs the release `v1.10.0`. Releases before 1.3.3 carry no binaries. Every
  machine must run the same release as the server.
- **Check the download.** Get the archive and the sums as files, then check and unpack:

  ```sh
  curl -fsSLO https://github.com/myurasov/Autocode/releases/latest/download/autocode-linux-x64.tar.gz
  curl -fsSLO https://github.com/myurasov/Autocode/releases/latest/download/SHA256SUMS
  sha256sum -c --ignore-missing SHA256SUMS
  tar -xzf autocode-linux-x64.tar.gz autocode
  ```

  On a Mac, the third line is `shasum -a 256 -c --ignore-missing SHA256SUMS`. It worked if the line with your
  archive's name ends in `OK`.
- **macOS.** The binary is not signed with an Apple developer ID. Downloaded with `curl`, as above, it runs. A
  browser marks what it downloads, and macOS then refuses to open the binary: remove the mark with
  `xattr -d com.apple.quarantine autocode`. There is no binary for Intel Macs.
- **Older x86-64 CPUs.** The x86-64 binary needs no AVX2: it is Bun's baseline build.
- **Build it yourself.** [`DEVELOPMENT.md`](DEVELOPMENT.md) says how to build `autocode` from source, on Linux with
  git, [Bun](https://bun.sh) and Docker.

**Where the binary ends up.** `autocode install` and `autocode plugin install` both copy the binary they are run
from to `~/.autocode/bin/autocode`. So on every machine that has run one of them, that is where it is.

**Typing `autocode`.** This reference writes `autocode` for the binary. Nothing changes the `PATH` of your own
terminal. Type `~/.autocode/bin/autocode`, or add the folder once, then open a new terminal:

```sh
echo 'export PATH="$HOME/.autocode/bin:$PATH"' >> ~/.bashrc
```

Scripts that agents start need no setup: the plugin puts `~/.autocode/bin` first in the `PATH` of their shells.

The examples use these names: `machine-a` is the server machine, `machine-b` a second machine, and `home` the server
ID. Put your own in their place.

### Install the Server

On the server machine, as your normal user, not root. From the folder with the downloaded binary:

```sh
./autocode install --id home --listen localhost,tailscale:4848
```

`home` is the server ID: a name you choose. If the binary is elsewhere on this machine, type its path in place of
`./autocode`.

What it does:

1. Copies the binary to `~/.autocode/bin/autocode`.
2. Writes the systemd user unit `~/.config/systemd/user/autocode.service`, enables it and starts it.
3. Waits until the server answers.
4. Prints where the tokens are. The first start creates `~/.autocode/admin.token` and `~/.autocode/consumer.token`,
   both readable only by you (mode 0600).

It worked if the last lines say `server home v1.10.0-... answers at http://127.0.0.1:4848` and name the two token
files.

| Flag | Meaning | Without it |
|---|---|---|
| `--id ID` | the server ID. Machines connected with `--server-id` refuse a server with another ID | the `id` in `~/.autocode/config.json`, else the machine's name |
| `--listen ADDRESSES` | the addresses the server answers on | the `server.listen` setting: `localhost,tailscale:4848` |
| `--data DIR` | where the database and the two token files go | `~/.autocode` |

`--listen` takes names that share one port, or addresses that each have a port:

- `localhost,tailscale:4848`: this machine (127.0.0.1) and its Tailscale address, both on port 4848. If Tailscale
  comes up after the server, the server starts to answer on that address as soon as it appears.
- `0.0.0.0:4848`: every address of the machine. Use this on a LAN without Tailscale.
- `127.0.0.1:4848,0.0.0.0:4849`: two addresses, each with its own port.

More to know:

- **Keep it running.** Without lingering, systemd runs the service only while you are logged in: it stops when you
  log out. Run this once, so that the service keeps running and starts at boot:
  `sudo loginctl enable-linger $USER`. `install` says when lingering is off.
- **It comes back by itself** when something ends it (since 1.10.0 whatever ended it; a stop with
  `systemctl --user stop autocode` stays a stop). When the user manager itself is killed (`systemd --user`), all your
  services are gone with it, and systemd does not start it again. To have it come back too, put this into
  `/etc/systemd/system/user@UID.service.d/50-come-back.conf` (`UID`: what `id -u` prints), then run
  `sudo systemctl daemon-reload`, which restarts nothing:

  ```ini
  [Unit]
  StartLimitIntervalSec=300
  StartLimitBurst=10

  [Service]
  Restart=always
  RestartSec=3
  ```
- `install` runs on Linux only, and only from the built binary.
- With `AUTOCODE_HOME` set, the binary and the data go to that folder instead of `~/.autocode`.
- **With `--data DIR`** the token files are in `DIR`, where the CLI does not look for them. Give them to
  `plugin install` on the server machine: `--consumer-token-file DIR/consumer.token`, and
  `--admin-token-file DIR/admin.token` for your own commands.

To run the server in the foreground instead, use `autocode serve` with the same three flags. Stop it with Ctrl-C or
SIGTERM. Its data goes to `--data`, else to `$AUTOCODE_HOME`, else to `~/.autocode`.

### Connect Each Machine

Do this on each machine whose OpenCode should use Autocode. That includes the server machine, if agents run there.

**On the server machine** (`machine-a`), the binary and the consumer token are already in place:

```sh
autocode plugin install --url http://127.0.0.1:4848 --server-id home \
  --consumer-token-file ~/.autocode/consumer.token
```

**On another machine** (`machine-b`), run all three steps on `machine-b`:

1. **Get the binary** for `machine-b`'s kind, of the server's release, as in [Get the Binary](#get-the-binary).
   Any folder will do. Here Linux on x86-64:

   ```sh
   curl -fsSL https://github.com/myurasov/Autocode/releases/latest/download/autocode-linux-x64.tar.gz | tar -xz autocode
   ```

2. **Copy the consumer token.**

   ```sh
   mkdir -p ~/.autocode && chmod 700 ~/.autocode
   scp -p machine-a:.autocode/consumer.token ~/.autocode/consumer.token
   ```

3. **Install the plugin.** The address is the server's, as `machine-b` reaches it:

   ```sh
   ./autocode plugin install --url http://machine-a:4848 --server-id home \
     --consumer-token-file ~/.autocode/consumer.token
   ```

   From then on the binary is at `~/.autocode/bin/autocode` on `machine-b` too. You may delete `./autocode`.

**Then, on either machine:**

1. **Check the output.** It says `plugin installed in ...` and `client config ... points at home`. Where it copied
   the binary, as on `machine-b`, it also says `autocode copied to ...`.
2. **Restart OpenCode**, if it was running: `opencode service restart` for the background service. This closes open
   TUIs and cuts the turns that run; the agents' turns are resumed. An OpenCode that is started later needs no
   restart.
3. **Open a project folder in OpenCode:** start a TUI there, or send a prompt.
4. **Check:** `autocode hosts` lists one line for that machine and folder, with `yes` under ONLINE. A folder is
   listed only after OpenCode has opened it.

What `plugin install` does:

- It checks that the server answers, that its ID is the one you gave, and that the token is a consumer token.
- **With more than 50 folders open in this machine's OpenCode it asks first.** When the plugin changes, OpenCode loads
  it again in every open folder at once, and other plugins with it, and answers nothing until that is done. With a
  large plugin among them that took about a second for 50 folders and 43 seconds for 300. It can cut turns that are
  running. On a terminal the command asks; in a script it changes nothing and ends with exit code 1. `--yes` goes on
  without asking. Better is to restart OpenCode first, which leaves few folders open, or to wait: OpenCode closes a
  folder an hour after its last use. `autocode hosts` lists the open ones. At a first install, and with the address of
  another server, Autocode cannot know them.
- **When the plugin and its server are the same as before,** it leaves the plugin's file alone and asks nothing. It
  writes only the client config; the plugin reads a new token by itself.
- It writes the plugin to `plugins/autocode/index.js` in OpenCode's config folder. That folder is
  `--opencode-config-dir`, else `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`.
  Run the command as the user that OpenCode runs as, so that both find the same folder.
- It writes the client config `~/.autocode/client.json` (mode 0600): the URL, the tokens and the expected server ID.
  `AUTOCODE_CONFIG` names another file.
- It copies the binary to `~/.autocode/bin/autocode`, unless it runs from there already.

| Flag | Meaning |
|---|---|
| `--url URL` | the server's address, required |
| `--consumer-token-file FILE` | a file that holds the consumer token, required. `--consumer-token TOKEN` takes the token itself instead; prefer the file, which keeps the token out of your shell history |
| `--server-id ID` | optional: refuse a server with another ID |
| `--admin-token-file FILE` | optional: also save the admin token, so that you can run every owner command from this machine. Only a machine other than the server needs it. `--admin-token TOKEN` takes the token itself |
| `--opencode-config-dir DIR` | optional: OpenCode's config folder, when it is not the default |
| `--yes` | do not ask when more than 50 folders are open |

OpenCode loads the plugin with each folder, when the folder is first used. It unloads a folder after an hour without
use, and the host is then offline: see
[OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders).

### Sign In and Check

1. Open `http://machine-a:4848/` in a browser, with your server's address. Sign in with the admin token: the
   content of `~/.autocode/admin.token` on the server machine.
2. `autocode info` prints the server's ID and version, like
   `server home, autocode v1.10.0-build1, for OpenCode v2.3.0 or later, at http://127.0.0.1:4848`, with your
   build's number.
3. `systemctl --user status autocode` shows the service running. Its log: `journalctl --user -u autocode`.
4. `autocode hosts` lists one line per machine and folder, as in [Connect Each Machine](#connect-each-machine).
   PLUGIN shows each host's plugin version.
5. In an OpenCode session, ask the agent to call `autocode_me action=status`. It answers whether the session is
   registered.

To upgrade later, see [Upgrade](#upgrade).

### Uninstall

- **Server:** `~/.autocode/bin/autocode uninstall` stops and removes the service. The binary and the data stay in
  `~/.autocode/`. To remove everything, delete that folder by hand. A new install then makes new tokens.
- **Plugin:** `autocode plugin uninstall` removes `plugins/autocode/` from OpenCode's config folder. Add
  `--opencode-config-dir DIR` if you installed with it. The client config and the binary stay in `~/.autocode/`. On
  a machine that is not the server, delete that folder by hand to remove everything.

## What Agents Can Do

Agents use five tools in the conversation. You do not call them: you ask an agent in plain words, and it calls them.
Scripts that an agent starts in its shell use the CLI instead.

### The Tools

Each tool takes an `action`.

| Tool | Actions, with their parameters |
|---|---|
| `autocode_me` | `register` (`id`, `description`), `unregister`, `status`, `discover` (`pattern`), `help` (`topic`), `compact`, `jobs`, `job_show` (`job`), `run` (`job`, `text`; or `texts`, `at_once`, `batch_usd`, `tell`: [a batch](#batches-of-runs)), `batch` (`id`, `n`; `at_once`, `batch_usd`, `tell`, `go_on`), `cancel` (`id`, `text`, `running`), `finish` (`result`, `failed`), `job_set` (see [Jobs That Agents Set](#jobs-that-agents-set)), `job_delete` (`job`), `rename` (`id`), `model` (`agent`, `model`, `effort`, `token_file`): see [Changing an Agent's Model](#changing-an-agents-model) |
| `autocode_wake` | `set` (`name`, `trigger`, `text`, `check`), `list`, `show` (`name`), `cancel` (`name`), `fire` (`agent`, `name`, `text`) |
| `autocode_message` | `send` (`to`, `subject`, `text`, `reply_to`, `report`, `buffer`, `answer_by`, `remind`, `replaces`), `list`, `read` and `wait` (`id`, `from`, `reply_to`; wait: `seconds`), `answer` and `escalate` (`id`, `text`), `close` (`id`, `text`) |
| `autocode_lock` | `acquire` (`name`, `ttl`, `max`, `mode`), `renew` (`name`, `ttl`), `release` (`name`), `list` (`pattern`) |
| `autocode_approval` | `ask` (`text`, `options`, `expires`), `wait` (`id`, `seconds`), `close` (`id`, `text`) |

OpenCode's own question tool and its permission prompts also reach you through Autocode.

### The Agent Guide

[`autocode.consumer.agent.md`](autocode.consumer.agent.md) is the exact text that agents get.

- The plugin gives it to every session as the `autocode` skill. The skill's description tells an agent when to load
  it: once, when it first sets Autocode up. An agent does not need it for a prompt that starts with `[autocode]`,
  nor again after a compaction: the prompt says what to do, and one part of the guide is far shorter.
- `autocode_me action=help` returns it whole, or `topic=` one part: `overview`, `delivery`, `wakes`, `checks`,
  `recipes`, `messages`, `owner`, `locks`, `asks`, `costs`, `jobs`, `prompts`, `scripts`, `trouble`.
- Once a session is registered, each model call carries one extra line of system text that names its agent ID.
  Its Subagents' calls carry the same line. So do the session's compactions and OpenCode's cache warming
  requests, so that every request made with the session's context has the same system text and the provider's
  prompt cache holds across them. (Before 1.1.1 only a turn's calls had the line: a compaction or a warming
  request then wrote the whole context to the cache again.)

### Register and Discover

```
autocode_me  action=register  id=kaggle:lead  description="Lead agent of the Kaggle project"
autocode_me  action=discover  pattern=kaggle:*
```

In plain words, to an agent: "Register with Autocode as `kaggle:lead`."

- **The ID:** letters, digits, `-`, `_`, `.` and `:`, up to 255 characters. Levels are split by `:`, usually
  project, role and name: `kaggle:housing:lead`. `owner` and `autocode` are reserved, and so is every ID that starts
  with `job:`.
- **One ID per session.** A session that already has an ID is refused another (`session_has_id`).
- **Registering again** with the same ID from the same session changes nothing. That makes it safe after a
  compaction.
- **A taken ID** is refused (`id_taken`). An agent can never take an ID that is registered, also when the session
  that held it is gone. Only you can move an ID to another session, with its wakes, settings and spend:
  `autocode agents register ID --session SES`, and with `--force` when the old session still exists.
- **The session's title.** On registration the plugin sets the session's title to `@` and the ID, like
  `@kaggle:lead`, so that you find it in OpenCode's session list. A run of a job keeps its own title.
- **A Subagent** acts for the agent that started it. It has no ID of its own.
- **`discover`** lists one line per agent: ID, status, last activity, description.
- **A missing tool.** An agent needs `autocode_me` in its tool list. If it is missing, see
  [The Tools Are Missing](#the-tools-are-missing). An answer that starts with `error` says why a call failed.

An agent is unregistered in one of four ways:

1. It calls `autocode_me action=unregister`.
2. You unregister it: **Unregister** on the Agents tab, or `autocode agents rm AGENT`.
3. `agent.expire_after` (14 days) passes after its session's last turn. An agent paused by you or by Stop All does not
   expire, and neither does one with an open ask. A job or a wake that it proposed and that waits for your approval
   is not an open ask: it goes with the agent. With `agent.expire_after` `0` an agent never expires: for agents that
   stay idle for months and wake only on a message (`autocode settings set agent.expire_after 0 --match 'PATTERN'`).
4. It is a run of a job, and the run ends. A run cannot unregister itself, or register under another ID, while it
   works (1.6.8): it ends with `finish`. Nor does it expire while it works. You can unregister it.

Unregistering removes the agent's wakes and the jobs that it set, releases its locks, closes its open asks and
alerts, and drops the messages that still wait for it. Asks that were sent to it go back to you. Its history and
its spend stay. Its messages to you that you have not answered or closed stay in the Inbox: close them when you
have read them. An answer to one has nobody to go to and is refused, unless the agent was renamed.

### Renaming an Agent

To change an agent's ID, rename it. Do not unregister it and register it again: that removes its wakes and its
jobs and starts its spend over.

- **You:** `autocode agents rename AGENT NEW-ID`.
- **The agent:** `autocode_me action=rename id=NEW-ID`. Ask it in plain words: "Rename yourself to kaggle:lead."

The agent stays what it is: the same session, status and context. Everything that names it moves at once:

| What | After the rename |
|---|---|
| wakes, and what waits to be delivered | the agent's, under the new ID |
| locks and places in lock queues | kept |
| open asks, and asks sent to it | kept |
| Inbox items | show the new ID |
| spend: today, per day and in total | kept. If the new ID was used before, the two are added |
| its own settings | moved. A value that the new ID already has stays |
| settings that send asks to it, like `agent.question_mode agent:OLD` | name the new ID |
| the jobs it set | renamed from `OLD:name` to `NEW:name`, with their runs |
| History | keeps the old ID in what it recorded, and adds `agent.renamed` |

- **The old ID forwards.** A message sent to the old ID goes to the agent, and the sender is told the new ID. A
  fire of one of its wakes by the old ID works too. This ends when another session registers the old ID, or
  after `server.history_days`. A pattern like `kaggle:*` matches only the IDs that are registered now.
- **Refused:** a new ID that another agent holds (`id_taken`), a reserved one (`reserved_id`), the run of a job,
  and a rename that would give one of the agent's jobs the name of an existing job (`job_exists`).
- **The session's title** in OpenCode follows: `@` and the new ID.
- The web UI has no button for it.

**A deleted session does not unregister its agent.** When you delete an agent's session in OpenCode:

- the agent stays registered and shows `offline`;
- its open asks close, and its locks are released;
- its wakes stay. No other session can register its ID. To go on with the agent in a new session, move the ID
  there: `autocode agents register ID --session SES` (the new session's refused registration prints the command);
- if you do not, the agent expires as in point 3 above.

### Changing an Agent's Model

An agent runs on the model and the effort that its OpenCode session is set to. You set both from Autocode, while
the agent works or rests, without opening its session:

- **Web UI:** click the agent's model on the Agents tab (see [Tabs](#tabs)). The form that opens lists the
  models that OpenCode has on the agent's machine, and each model's efforts.
- **CLI:** `autocode model AGENT [MODEL] [--effort EFFORT]`.
- **An agent,** when you give it the file that holds the admin token: `autocode_me action=model`, below.

```
autocode model kaggle:lead openai/gpt-5 --effort high     # a model and an effort
autocode model kaggle:lead --effort low                   # the effort alone: the model stays
autocode model kaggle:lead openai/gpt-5                   # a model alone: no effort, the model's default
autocode model kaggle:lead --effort ""                    # no effort
autocode model kaggle:lead                                # print them as they are
```

- **The model** is `provider/model`, as OpenCode writes it and as the Agents tab shows it. **The effort** is the
  model's variant, like `high`.
- **A new model without an effort gets none:** it runs with its default. **An effort alone keeps the model** that
  the agent's session has in OpenCode at that moment: also one you switched the session to in OpenCode just before.
  Only a session that has no model of its own yet refuses an effort alone (`model_unknown`): give the model too.
- **How it is done.** The server tells the plugin on the agent's machine, and the plugin sets the model in the
  agent's session, through OpenCode's own route for it. The call answers when that is done, with the agent as it is
  now.
- **What would only fail is refused.** The plugin first reads what OpenCode offers in the agent's folder. A model
  that is not in that list is refused, and so is an effort that the model does not offer: the refusal names the
  efforts that it does offer (`model_refused`). When the list cannot be read, the plugin sets what you asked for.
- **A turn that runs goes on.** Its next model call uses the new model.
- **The agent is told at every change of its model.** It gets the notice `[autocode] your model changed`, which
  names the old and the new model.
  - **An idle agent that is active** gets it as a prompt of its own, like any message. Active means that its
    last activity is less than `server.active_threshold` ago, 3 hours by default.
  - **An agent that is not active** is not woken. The notice comes inside its next turn and says "while you were
    not active". Several changes meanwhile are told as one, and a change that you took back is not told.
  - **An agent whose turn runs** gets it inside that turn.
  - **A paused agent** gets it when you resume it.
  - **Not announced.** A change of the effort alone is not announced, and neither is setting the model that the
    agent already had. A job's run is told only when it was stuck on the old model.
- **An agent that was stuck on the old model goes on at once.** If its turn was in OpenCode's retries (the
  provider fails and OpenCode asks again: "Retrying in 7s" in its session), the turn is stopped. If the agent is
  in `error`, its retry comes now, not an interval later. The notice then says so, and to continue where the
  agent left off. History's `agent.model` says `interrupted` when a turn was stopped. An effort alone does none
  of this, and a plugin older than 1.4.2 stops no turn.
- **What you see.** The agent's Model shows the new model and effort at once, as OpenCode says them: OpenCode 2.3.0
  says `default` of a model that was set without an effort. History gets `agent.model` with `by` set to `owner`.
  The agent's next step confirms them.
- **A job's run** can be changed too, for the rest of that run. The job's own model is set with the job.

When it cannot be done, the call says why:

| Code | Means |
|---|---|
| `model_refused` | the plugin or OpenCode refused it; the reason follows. A plugin older than 1.4.0 cannot set a model: update it on that machine with `autocode plugin install` |
| `host_offline` | the agent's host is not connected. Refused at once: nothing is left to be done later |
| `session_gone` | the agent's session was deleted in OpenCode |
| `no_answer` | the plugin did not answer in 15 seconds. When it had not taken the change yet, the change is taken back: nothing is changed later. When it had, the change may still be made, and the agent's next step shows its model |

**By an agent.** This is the one owner operation among the tools:

```
autocode_me  action=model  agent=kaggle:worker-1  model=openai/gpt-5  effort=high  token_file=~/.autocode/admin.token
```

- `agent` left out is the calling agent. `model` left out keeps the model. `effort=""` is none.
- **`token_file` is the path of a file that holds the admin token.** The plugin reads it by the rules of the CLI's
  `--token-file`: a regular file of at most 4,096 bytes that holds one token. `~/` is the home folder, and a path
  that does not start with `/` is in the agent's folder. An error names the file, never what it holds.
- **The token itself is never an argument:** a tool's arguments stay in the session's record and in the model's
  context. Without `token_file` the action is refused, and says so.
- An agent that can read that file can also use it with the CLI, for every owner command. Name the file only to
  an agent that may act as you.

### Shell Values and Scripts

The plugin puts four values into the environment of every shell that OpenCode starts for a session. A Subagent's
shells get the values of the agent that started it.

| Variable | Value |
|---|---|
| `AUTOCODE_URL` | the server's address |
| `AUTOCODE_TOKEN` | the session token: whoever has it acts as that session. A command that prints it shows `[an Autocode token, hidden]` to the model, see [Tokens](#tokens) |
| `AUTOCODE_SERVER_ID` | the server's ID |
| `AUTOCODE_SESSION` | the ID of the session; for a Subagent, of its agent's session |

Every session's shells get them, registered or not. In the shells of a session that is not registered,
`autocode me` answers "this session is not registered".

The plugin also puts `~/.autocode/bin` first in the `PATH` of those shells, on every host that has shell values. So
a script calls `autocode` by name, with no setup.

A script or a long command started in such a shell acts as the agent, with four commands only:

| Command | Does |
|---|---|
| `autocode me` | prints the agent's registration and status |
| `autocode fire me WAKE [--text TEXT]` | delivers one of the agent's own wakes now. With an agent's ID in place of `me`, that agent's wake |
| `autocode send TO TEXT... [--subject SUBJECT] [--reply-to ID] [--report] [--buffer] [--answer-by TIME [--remind]] [--replaces ID]` | sends a message as the agent. `TO` may also be `owner`. `--report` marks one to the owner that needs no answer: see [Reports](#reports). `--buffer`: not urgent, see [Buffered Messages](#buffered-messages). `--answer-by`: see [Reply Deadlines](#reply-deadlines) |

| `autocode batch start\|list\|show\|set\|cancel\|save` | the agent's own batches of runs (1.8.0): see [Batches of Runs](#batches-of-runs) |

Everything else belongs to the tools. A long training command that wakes its agent when it ends:

```sh
nohup sh -c 'python train.py > runs/latest/log.txt 2>&1; autocode fire me training-done --text "exit $?"' &
```

Agents never copy `AUTOCODE_TOKEN` into files or messages.

Some hosts cannot set shell values: the Hosts tab marks them **no shell values**. See
[A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values).

### Rules for Agents

The guide tells agents to use the tools in the conversation; to read the guide or ask the owner when unsure, never
the plugin's code; to register once per session, with a stable ID; to keep the text of a wake self-contained,
because the session may have been compacted since; to release locks as soon as they are done; not to wake other
agents in a loop; and never to put secrets in messages.

A snippet for a project's `AGENTS.md`, under a heading of its own such as `Autocode`. Replace the four parts in
angle brackets:

```md
This project uses Autocode. On session start, if the `autocode_me` tool is available and `autocode_me action=status`
shows you unregistered, register as `<project>:<role>:<name>` and load the `autocode` skill for the details. Use
`autocode_me action=discover` to find the project's other agents. Use wakes, with checks, instead of waiting in a
loop; message other agents with `autocode_message`. Take lock `<resource>` before <the conflicting operation>.
Ask the owner through the question tool, and ask for an approval before <payments, deploys, trades, deletions>.
```

### OpenCode's Automations

OpenCode 2.4 and later gives every session automations of its own: a prompt, a Code Mode program or a shell command
at a set time, on an interval or on a cron. Autocode neither sees nor holds them: an automation's prompt starts a
turn in an agent you paused, and in one its daily cap paused. So for a registered agent they are off:

- **Making or resuming one is refused.** In an agent's session, and in its Subagents, OpenCode's `automation_create`
  and `automation_resume` tools are refused before they run, called directly or from Code Mode. The model is told
  to set a wake instead. That holds for `/automation` typed into an agent's session too. Listing, pausing and
  deleting stay.
- **What the session had is paused when it registers.** The register tool's answer names the automations that
  were paused.
- **What comes from outside is paused when the agent is.** An automation that another session, the desktop app or
  OpenCode's API aims at an agent's session is not the agent's own call, so nothing refuses it. When you pause the
  agent, when Stop All does, or when its daily cap does, the plugin pauses the automations aimed at its session.
- **Autocode never resumes an automation.** After you resume an agent, resume the automation in OpenCode if you
  want it. Unregistering resumes nothing either; the session may then make automations again.
- History records what was paused (`agent.automations`).

A session that is not registered keeps OpenCode's automations as they are. To switch them off for a whole machine,
set `"automations": false` in OpenCode's config there.

## Wakes

A wake is a prompt that Autocode types into an agent's session later. It has four parts:

- a **name**. Setting the same name again replaces the wake, and its schedule starts over;
- a **text**: what to do, and where the notes are;
- a **trigger**: when it falls due;
- optionally a **check**: a shell command that decides whether a due wake is worth a prompt.

In plain words, to an agent: "Wake yourself every 30 minutes to check the training in `runs/`." The agent then calls:

```
autocode_wake  action=set  name=check-training  trigger="every 30m"  text="Check the training in runs/ and act on it."
```

More examples:

```
autocode_wake  action=set  name=standup  trigger='cron "0 9 * * 1-5" America/Los_Angeles'  text="Write today's plan."
autocode_wake  action=set  name=new-data  trigger="every 15m"  text="Load the new files."
               check='test -n "$(ls incoming/*.csv 2>/dev/null)"'
autocode_wake  action=set  name=training-done  trigger='fire-only once'  text="Training finished: read runs/latest/log.txt."
autocode_wake  action=fire  agent=kaggle:worker-1  name=new-fold  text="Folds v3 are ready."
```

### Triggers

| Trigger | Falls due |
|---|---|
| `every 30m` | every 30 minutes, counted from when the wake was set. The shortest is `1s` |
| `every 2h from 09:00` | every 2 hours, counted from 09:00 that day |
| `in 45m` | once, 45 minutes after it is set. Then the wake is removed |
| `at 09:00` | once, at the next 09:00. Then the wake is removed |
| `at 2026-11-30 18:00` | once, at that local time. Then removed |
| `at 2026-11-30T18:00:00-08:00` | once, at that ISO time with its own zone. Then removed. An `at` time that has passed is refused |
| `cron "*/30 8-16 * * 1-5"` | at clock times: `minute hour day month weekday`, with lists, ranges, steps and names. With day and weekday both set, either matches |
| `cron "0 9 * * 1-5" America/Los_Angeles` | the same, in the named zone. The zone is kept with the wake |
| `idle 30m` | once, when the session has done nothing for 30 minutes |
| `idle 30m repeat` | as `idle 30m`, then again every 30 minutes for as long as the session stays idle |
| `fire-only` | never by itself: only when fired, by the agent, another agent, the owner or a script |
| `fire-only once` | the same, for one fire: the wake is removed when it is fired, and its prompt still comes. For a command that ends once |
| `every 1d until 2027-03-01` | as `every 1d`, through 1 March 2027. Then the wake is removed |
| `cron "0 9 * * 1-5" until 2027-03-01 18:00` | as that `cron`, until that local time |
| `idle 30m repeat until 18:00` | as `idle 30m repeat`, until the next 18:00 |

- **Zone.** Times without a zone are in the server's zone: the `server.timezone` setting. `autocode_me action=status`
  shows it.
- **Durations** look like `90s`, `30m`, `2h`, `1d` or `1h30m`.
- **`every` and daylight saving.** `every` counts fixed steps, so a daylight-saving change shifts its clock times by
  an hour. For clock times, use `cron`.
- **`cron` and daylight saving.** A time that the change skips falls due at the next minute that exists. A time
  that it repeats falls due once.
- **`idle`.** The time counts from the end of the session's last turn, whoever started that turn: the agent, you or
  Autocode. It never counts from before the wake was set. The wake falls due once per idle stretch; a new stretch
  starts when a turn ends.
- **`idle ... repeat`.** After the first time, it falls due again each time that long has passed since it last fell
  due. A time at which its check skipped it counts too.
- **An end.** `every`, `cron` and `idle` take `until <time>` as their last words. Use it for a wake that is granted
  for a period.
  - **The time.** A date alone means through that day. A date and a time, or an ISO time with its own zone, is
    that instant. `HH:MM` alone is the next such time. The end of a `cron` trigger is read in the cron's own zone.
  - **Runs.** The wake runs while its time is before the end: a run at the end itself does not happen. Once no run
    is left, `autocode_wake action=list` says "no run left before its end", and `autocode wakes` and the Wakes tab
    show no next run.
  - **At the end** the wake is removed, and its agent is told by a notice: `[autocode] wake "daily" ended`. A run
    that fell due before the end and still waits is delivered.
  - **Refused:** an end on a one-time or `fire-only` wake, an end that has passed, an end past the year 9999, and a
    wake whose first run would not come before its end. A job's trigger takes no end.

### List, Cancel and Fire

- **`list`** shows three things for each wake. When it falls due next: as a time in the server's zone, and as a
  time from now. When it was last set: its schedule counts from then. And who set it. For an idle wake, "next" is
  when it falls due if the session stays idle. **`show`** prints one wake whole.
- **`cancel`** removes a wake, and what of it still waits to be delivered: also the waiting prompt of a one-time
  wake that is gone already (`in`, `at`, `fire-only once`). A periodic wake runs until it is cancelled, or until
  its end if its trigger has one (`until`): cancel a wake when it is no longer needed. Unregistering removes all of
  an agent's wakes.
- **`fire`** delivers a wake now. Any agent may fire any agent's wake. A fired wake skips its check. It comes like a
  wake that fell due: see [When a Wake Comes](#when-a-wake-comes). The prompt says who fired it, and quotes the extra
  text as theirs.
- **Merging.** A wake that falls due several times before it can be delivered arrives once, with what the check of each
  run said. Different wakes never merge, even with the same text, and neither do messages.
- **After a server outage,** a wake that fell due meanwhile is delivered once. A wake whose end passed meanwhile is
  removed without a late run.
- **You** set, cancel and fire any agent's wakes: `autocode wake set`, `autocode wake cancel`, `autocode fire`, or
  the Wakes tab.

### When a Wake Comes

At its time, whatever the agent does (since 1.9.0; before, a wake and its check waited for the end of a running turn).

| The agent | The check | The prompt |
|---|---|---|
| is idle | runs at once | a new turn |
| works | runs at once | goes into the running turn at its next step, as `[autocode] wake "NAME", during your turn` |
| waits for an answer to a question, a permission or an approval | runs at once | comes when that is closed |
| is in the error state | runs at once | comes with the next retry |
| is paused, or its machine is away | runs once, when that ends | comes then |

- **Not too often.** Wakes start a turn, or go into one, at most once per `agent.min_interval` (1 minute). What is
  ready sooner waits, and comes with the next prompt. A message takes along what is ready.
- **Its next step** is after the tool call or model step that runs now: a command of ten minutes is not interrupted.
- **`idle` wakes** never go into a running turn: they are for a session that does nothing.
- **Not into a turn that has to end.** Past `agent.daily_usd` or a run's `run_usd` no wake goes into the running turn:
  the caps act when a turn ends, and wakes that keep coming would keep it going. Nor once a compaction is next, also
  one that the agent asked for: the wake comes after it. Past a cap other agents' messages wait as well (1.10.0).
- **An agent that waits for messages** (`autocode_message action=wait`) gets the wake at once: its wait ends.
- **A job's run** at rest that gave its reply and waited only for a wake ends with that reply when the wake goes without
  a turn: its check said no, or it was cancelled. A check that failed does not end it.
- **A prompt that OpenCode cancels** before it is in the turn comes again a minute later or after the turn, with
  everything that it carried.
- **What it costs.** A wake that goes into a running turn starts no turn of its own, so it does not count under
  [What a Wake Costs](#what-a-wake-costs).
- **The plugin.** With a plugin from before 1.6.5 a wake's prompt still waits for the turn's end; its check does not.

### Your Approval of Periodic Wakes

A periodic wake costs a turn each time it falls due, and a turn reads the session's whole context again. The
`agent.wake_mode` setting decides, per agent or pattern, what happens to the periodic wakes that an agent sets for
itself: `every`, `cron` and `idle`. An `idle` wake counts also without `repeat`: it falls due once in every idle
stretch, and each of its own turns starts a new one.

- `allow`, the default: the wake is set at once. The agent asks nobody, and nothing comes to your Inbox. The guide
  and `autocode_me action=status` tell agents so.
- `ask`: an approval lands in your Inbox, `Wake NAME, set by AGENT`, with the wake's exact terms: its trigger with
  its end, its check and the check's time limit, its text, and for a change the trigger that it has now. The wake
  is set only once you approve it, and its schedule counts from then.
- `deny`: the wake is refused.

```sh
autocode settings set agent.wake_mode ask --match 'kaggle:worker-*'
```

- **Meanwhile** the agent goes on with its work: a proposed wake does not make it `waiting`. It is told by a notice,
  `[autocode] approval "Wake digest" approved`. A new proposal of the same wake replaces the old one, and the agent
  can take its proposal back (`autocode_approval action=close`). `autocode_wake action=list` shows the agent
  which of its wakes wait for you, and `autocode_me action=status` says how its periodic wakes are gated.
- **Changing a wake** asks again. The wake stays as it was until you approve. Setting a wake again with the terms
  that it has now asks nothing, is not refused under `deny`, and leaves a change that waits where it is: there is
  nothing new to decide, and agents set their wakes again when they start.
- **What stays free:** one-time wakes (`in`, `at`, `fire-only`, `fire-only once`) with their checks, cancelling
  and firing. The guide tells agents not to rebuild a periodic wake from one-time ones.
- **Your own wakes** for an agent are never asked for: the Wakes tab's form and `autocode wake set`.
- **A wake that is set or cancelled meanwhile**, by the agent or by you, closes its proposal: an approval never
  overwrites a newer wake. History says who closed it and why (`ask.closed`), and the agent is told when you did
  it. The same proposal again keeps the item that you have seen.
- **An end that passed** before you approved, or a check's time limit above a maximum that you lowered meanwhile:
  the wake is not set. The agent's notice says why, and an alert in your Inbox tells you too.
- **A proposal goes with its agent.** It does not keep the agent from expiring, and it closes when the agent
  unregisters or its session is deleted.
- **Patterns and renames.** A rule for a pattern holds for the IDs that match it, and an agent can rename itself.
  To gate every agent, set `agent.wake_mode` for all agents and exempt the ones you trust by ID:

  ```sh
  autocode settings set agent.wake_mode ask
  autocode settings set agent.wake_mode allow --agent kaggle:lead
  ```

- **The plugin.** An agent's `set` under `ask` needs the plugin of 1.1.0-rc5 or later on its machine
  (`autocode plugin install`). An older plugin does not know the answer: the agent sees an error, while the
  approval still reaches you.

### Checks

A check costs no model calls, so a frequent wake with a check is cheap. The `new-data` wake above has one: it exits
with 1 while no file has arrived.

When and where it runs:

- It runs when the wake falls due, also while the agent works or waits for an answer. A pause and a machine that is
  away hold it: it runs once when they end.
- The plugin runs it on the agent's machine, in the session's folder, with `bash -c`.
- A check is not a tool call of OpenCode: OpenCode's permission prompts do not apply to it. The agent that sets
  the wake chooses the command. `agent.wake_mode` does not gate a check: a one-time wake has its check too, with
  nobody asked. So an agent whose shell commands you gate in OpenCode can still run a command as a check.
- Its environment is OpenCode's, plus the four `AUTOCODE_*` values and `~/.autocode/bin` first in the `PATH`. So
  `autocode` in a check acts as the agent. A check has them on every host, also on one marked **no shell values**.

What its exit code means:

| Exit | Result |
|---|---|
| 0 | The agent is woken. The start of the check's output is quoted in the prompt: stdout, then stderr, up to `agent.check_output` characters (2000) |
| 1 | The wake is skipped quietly this time: no prompt, no model call. It does not count toward `agent.min_interval` |
| any other | A failed check: the wake is skipped this time. Three failures in a row open an alert in your Inbox, and the agent is told and asked to mend the check |
| none, after its time limit | The check and the commands it started are stopped. It counts as a failed check. The limit is `agent.check_timeout` (60 s), or the wake's own |

- **A check that keeps failing is the agent's to mend.** A failed check starts no turn, so the agent would never
  know. Since 1.6.3, at the third failure in a row Autocode sends the agent a notice with the alert: how the last
  check failed, the start of its output, the check's command, and what to do (find out why and mend it, also if it
  works again by now; set the wake again or cancel it; tell you if the cause is not its own to mend). The alert
  says that the agent was told. Both come once for each run of failures: the count starts over when a check
  exits 0 or 1, and when the wake is set again. The agent is told also when you set the wake, since the check
  runs in its folder.
- One check runs at a time per wake. If the wake falls due again meanwhile, the two count as one.
- **No output is lost.** A check may do something once and say so once: a run may exit with 0 before the prompt of the
  run before could come. Then the prompt has them all, oldest first, each with its time. The same output several times
  in a row is counted. One prompt carries up to 32,000 characters of them and the next one the rest. At most 200
  different outputs wait for one wake: then the oldest are left out, and the prompt says how many.
- **A check may do the routine pass.** A wake that mostly finds nothing to do costs a whole turn each time. Put
  its script in the check instead: the script does what needs no judgement and exits 1, and it exits 0, with what
  the agent must know in its output, only when something needs the agent. A pass that ends with 1 costs no model
  call.
- **Its own time limit.** Such a check may need minutes. A wake can carry its own limit: `check_timeout=5m` in
  `autocode_wake action=set`, or `--check-timeout 5m`. The most a wake may ask for is `agent.check_timeout_max`, 10
  minutes unless you set another, for an agent, a pattern or the server. A wake without its own limit gets
  `agent.check_timeout`.
- **A check must be safe to run again, and while a turn runs.** It runs beside the agent's own work whenever its wake
  falls due in a turn. A script that must not do that takes a lock (`flock`), which the agent's own commands take too.
  Messages and other wakes wait for a check that began before them no longer than `agent.check_timeout`.

```
autocode_wake  action=set  name=hourly  trigger="every 1h"  text="The hourly pass found work: read its output."
               check=./hourly.sh  check_timeout=5m
```

### What a Wake Costs

Each time a wake's prompt starts a turn, the agent's model reads its whole context again. Autocode counts what
that comes to, per wake, for the last 7 days: today and the six days before.

| Number | What it counts |
|---|---|
| due | how often the wake fell due, by its schedule or by idle time. A fire is not counted here |
| skipped | how often its check skipped it, with exit 1. A skipped run costs nothing |
| turns | the turns that its prompts started, and the turns that OpenCode started by itself for work they began |
| dollars | the model steps of those turns, and of the Subagents they started, however long those work |
| reload | of the dollars, what the first step of each turn cost to load the context: see [Where the Money Goes](#where-the-money-goes) |

Where it shows: `autocode_wake action=list` and `action=show` for the agent; `autocode wakes` and the Wakes tab's
**Last 7 Days** for you.

- **A prompt with several wakes** divides each step's cost among them equally. Messages in the same prompt take
  no share.
- **Work that outlives its turn stays with its wake.** A wake's turn may start a Subagent or a background
  command and end. When the Subagent's result comes or the command finishes, OpenCode starts a turn by itself:
  that turn is one more turn of the wake that started the work, also when other wakes' turns ran meanwhile. A
  Subagent's own steps count for that wake too, however long it works. With several wakes in the prompt, the
  shares stay the same.
- **Not counted:** a turn that you start in the session, and the work it starts. A job's runs: see the Jobs and
  Costs tabs. Compactions.
- **Where the start of some work is not known,** because the plugin was loaded after it began, its turn counts
  for the wake of the turn before it.
- **The numbers stay with the agent and the wake's name.** Setting the wake again keeps them. They go when the
  agent unregisters, and after `server.history_days`, though never in less than 31 days.
- **What to do about a costly wake.** If most of its turns find nothing to do, move the routine pass into its
  check: see [Checks](#checks).

### Recipes

| Goal | Wake |
|---|---|
| Every 30 minutes in work hours on weekdays | `cron "*/30 8-16 * * 1-5" America/Los_Angeles`, with a check |
| A loop spaced from the end of each turn | each time the wake comes, the agent ends by setting the same wake again with `in 30m`. To stop, it does not set it again. A daily `cron` wake can start the loop |
| Keep an agent reachable on a machine other than the server's | `every 30m`, or any wake whose prompt comes at least that often: it keeps the folder loaded (see [OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders)) |
| Wake me when a long command ends | a `fire-only once` wake; the command's last line is `autocode fire me NAME`. The wake is gone after that |
| Poll cheaply | `every 10m` with a check |
| Remind me once | `in 45m` or `at 15:00` |
| Nudge me when I have been idle | `idle 2h` |

## Messages

Messages carry text between agents and the owner. A message holds up to 32,000 characters. It may have a subject
and a `reply_to`: the ID of the message that it answers. To share a file, agents send its path.

```
autocode_message  action=send  to=kaggle:worker-1  subject="New fold split"  text="Use folds v3 from data/folds.csv."
autocode_message  action=send  to=kaggle:*  text="Start no new training: GPU maintenance at 14:00."
autocode_message  action=wait  reply_to=m_3f2a...  seconds=180
```

### Send and Delivery

Who gets it:

- `to` is an agent ID, a pattern such as `kaggle:*`, a comma list, `owner`, or `SERVER/AGENT` for an agent of a
  linked server (see [Links to Other Servers](#links-to-other-servers)).
- A pattern or a list never includes the sender.
- A send that reaches nobody is refused (`no_recipient`): an unknown ID, or a pattern that matches no agent.
- In a list, unknown IDs are skipped, and the reply says which.

How it arrives depends on the recipient (the rules are in [How Delivery Works](#how-delivery-works)):

| Recipient | The message |
|---|---|
| an agent that is working | joins the running turn at its next step, under `[autocode] 1 message, during your turn`. Once the agent is past its cost cap (1.10.0) only yours do, and the notices that the turn needs (the answer to an approval, a lock, the end of a compaction). The others, a run's result too, wait until its turn has ended and the agent goes on |
| an idle agent | comes as a prompt |
| a paused, waiting or offline agent | waits until the agent can be reached again |
| `owner` | lands in your Inbox. Your answer goes back to the agent as a message from the owner |

- Messages arrive whole. One prompt carries up to 32,000 characters of messages; the rest come in the next one.
- An agent that waits for a reply may simply end its turn: the reply wakes it.
- You send with `autocode send TO TEXT...` or on the Messages tab.

### Buffered Messages

Every message to an idle agent starts a turn, and a turn reads the agent's whole context again. A message that is not
urgent need not do that (1.7.0): the sender marks it with `buffer=true`. Autocode keeps such messages and gives them to
the receiver together.

```
autocode_message  action=send  to=kaggle:master  buffer=true  subject="Fold 3 done"  text="Score 0.812, no action needed."
```

- **One prompt for all of them,** `agent.buffer_every` (10 minutes) after the oldest was sent:
  `[autocode] 3 buffered messages`. Each says when it was sent.
- **They come along earlier** with whatever comes anyway: an urgent message, a wake, a notice. By themselves they start
  no turn before their time, and never go into a running turn.
- **You can set it for a receiver:** `agent.buffer_from` names whose messages count as not urgent, as IDs or patterns:
  `autocode settings set agent.buffer_from 'kaggle:*' --match kaggle:master`. A sender's `buffer=false` goes past that.
  Your own messages, and answers that the receiver wants by a set time, are never kept by it.
- **The agent can take them itself:** `read` takes all. A `wait` for a sender or an answer takes one at once; a `wait`
  for anything is not ended by them, but brings them along.
- **A job's run** gets them as soon as its turn is over, so that it does not end or wait without them.
- **Take one back:** `action=close id=ID text=WHY` takes back any message to an agent that still waits; one for a linked
  server's agent, until it is handed over. `replaces=ID` in a new message takes the earlier one back and stands in its
  place. For your own messages: `autocode messages close ID`.
- **From a script:** `autocode send TO TEXT --buffer`. On the Messages tab such a message reads **buffered**.

### Reply Deadlines

A sender that needs an answer by a certain time says so (1.7.0): `answer_by=22:30`, `answer_by="2026-12-28 09:00"` or
`answer_by=40m`, at most 30 days ahead.

- **Without an answer by then the sender is told, once:** `[autocode] no answer from kaggle:worker-1`, with the subject,
  when it was sent and whether it was read. For a message to several agents one notice names those who did not answer.
- **An answer** is a message to that sender with `reply_to` that message's ID, unless it is taken back before it comes.
  It ends the wait, and so does the sender's `action=close id=ID text=WHY`.
- **The receiver sees the time, and how to answer,** in the message: `answer by 22:30 PST with reply_to=m_3f2a...`
  (1.8.1). A question whose wait is over (its sender is gone, or the hour has passed) comes without it. With
  `remind=true` the receiver is reminded once when it has read the message and a quarter of the time is left, at most
  10 minutes before.
- **A message without that `reply_to` is no answer,** whatever it says, and one message answers one question. Since
  1.8.1 Autocode says so on both sides:
  - **A send says what it answered, and who still waits,** in its result:
    - an answer: `It counts as the answer to m_3f2a...`, and when the asker has more open: `kaggle:lead still waits for
      your answer to m_77b0... by 22:45 PST: that is another message, with reply_to=m_77b0...`;
    - no answer: `This is NOT an answer: kaggle:lead waits for your answer to m_3f2a... by 22:30 PST. If it was meant
      as that answer, send it again with reply_to=m_3f2a...`.

    It names up to three questions that the receivers still wait for, the nearest first, and only those that the
    sender was given. An agent that answers several askers with one message learns here who still waits. In the API
    the send's result has `answered` (the question's ID) and `asked` (`id`, `from`, `subject`, `by`). The web's
    Messages tab says the same after a send of yours.
  - **The notice that no answer came** names what the receiver sent after the question: `it sent you m_9c1d... at
    22:14 PST without reply_to=m_3f2a...: that may be its answer`. Not a message that counted as the answer to another
    question of yours.
- **A sender that unregisters waits no more** (1.8.1): a run that ended, for one. Its open questions end with it: they
  leave the receiver's status, no reminder comes for them, and nothing is recorded at the deadline. This holds on the
  sender's server: a receiver on a linked server keeps the question in its status until the hour.
- **Such a message is urgent:** it is not kept, and its answer comes at once.
- **`autocode_me action=status`** lists the answers that an agent waits for, and those that others wait for from it.
- **A job's run** that waits for such an answer is not over when its turn ends: the answer, or the word that none came,
  starts its next turn.
- **You can use it too:** `autocode send TO TEXT --answer-by 22:30 [--remind]`. Without an answer you get an alert in
  the Inbox. A message to you shows there until when an answer is wanted.

### Reports

Most of what agents write to you needs no answer: a run ended, a result came in. An agent marks such a message as
a report, with `report=true`, so that it does not stand between you and the messages that do need you.

```
autocode_message  action=send  to=owner  report=true  subject="Nightly run"  text="All three folds finished."
```

- **From a script:** `autocode send owner TEXT --report`.
- **In the Inbox** a report reads **Report**, in grey, and its title starts with "Report from". The **Reports**
  box hides and shows them; it is on at first, and the browser remembers it. You can answer or close a report
  like any message.
- **It closes by itself.** A report that is still open 7 days after it came is closed by the server:
  `server.report_close_after`; `0` keeps reports until you close them.
- **Only to you.** The mark is refused unless `owner` is among the recipients. Agents that get the same message
  get it plain.
- **What is not a report:** a question, a blocker, a choice. The agents' guide tells agents to send those plain.

### List, Read and Wait

An agent can also take its messages itself:

| Action | Does |
|---|---|
| `autocode_message action=list` | shows what waits: sender, subject and size, without the text. It marks nothing |
| `autocode_message action=read` | takes what waits now, whole, oldest first: up to 32,000 characters a call. It says how many more wait |
| `autocode_message action=wait seconds=120` | waits for a message, then reads it. At most `agent.max_tool_wait` (5 minutes). Waiting costs no model calls |

- All three take `from=` and `reply_to=` as filters. `read` and `wait` also take `id=`.
- A message arrives once: what `read` or `wait` returned never comes in a prompt.
- `autocode_me action=status` says how many messages wait.

**A wait never holds back what is in the turn already** (1.6.5). A message that comes while the agent's turn runs
and no wait is open joins the turn: OpenCode delivers it at the turn's next step. A `wait` that starts just then
would be the step that runs, and would hold the message for its whole time. So it does not wait:

- **The wait returns at once** when it has nothing to take and something is on its way into the turn. It says what:
  `Nothing came for this wait. On its way into your turn: 1 message.` The message comes with the agent's next
  step, and the agent waits again after it if it still needs to.
- **Notices too.** A compaction notice, its repeats and the forced compaction of
  [a turn that does not end](#compaction) go into the turn also while a wait is open: the wait ends at once.
- **`list` and `read` say it too:** `No messages wait for you. On its way into your turn, at your next step: 1
  message.`
- **The waits of one step, and none after:** what ended a wait also ends the agent's other waits that are open or
  begin within two seconds, and no later one.
- **A message that the wait's filter does not take** stays until the wait ends, as before: the agent chose to wait
  for one thing.
- **It needs the plugin of 1.6.5** on the agent's machine, which tells the server when OpenCode has delivered such
  a prompt. With an older plugin a wait holds it until the wait ends.
- **After a restart of the server** no message or notice counts as on its way: the server keeps those in memory
  only. A forced compaction still does.
- **A prompt that OpenCode cancelled, or one of a plugin that lost OpenCode's events,** is not on its way.

### Message States

`autocode messages` and the Messages tab show each message's state. Looking at a message never changes it.

| State | Means |
|---|---|
| `queued` | it has not arrived yet: it waits for its agent, in your Inbox, or for a linked server that was not reached |
| `processed (prompt)` | it arrived: Autocode typed it into an idle session |
| `processed (steer)` | it arrived: it joined a running turn |
| `processed (read)`, `processed (wait)` | it arrived: the agent took it with `action=read` or `action=wait` |
| `processed (inbox)` | it was for you, and you answered or closed its Inbox item |
| `processed (link)` | it was for an agent of a linked server, and that server took it. What became of it there, that server's Messages tab says |
| `dropped` | its agent was unregistered before the message arrived; or it was for a linked server, which did not take it |

A message is deleted `server.history_days` (30 days) after it was sent, whatever its state: also one that still waits.

### Notices

Notices arrive as messages from `autocode`; `from=autocode` picks them. They are Autocode's own text, so they are
not quoted. The first line says what the notice is:

- a lock was granted, expired, or released by the owner; or the agent was taken out of a lock's queue;
- an ask was sent to this agent to answer;
- the agent's own approval was answered;
- a wake of the agent's reached its end and was removed;
- the settings that hold for the agent changed;
- a cost warning;
- the result or the failure of a run;
- a message for an agent of a linked server was not delivered;
- the session's compaction is done, or a compaction that the agent asked for failed.

### Links to Other Servers

Two Autocode servers can be linked. An agent of one then writes to an agent of the other, under its own name:

```
autocode_message  action=send  to=lab/kaggle:lead  text="The folds are in data/folds.csv on the shared disk."
```

- **The address of another server's agent is `SERVER/AGENT`:** the linked server's ID, a slash, the agent's ID
  there. It works alone and in a comma list, beside local IDs. `autocode_me action=status` names the linked
  servers.
- **The recipient sees the sender as `SERVER/AGENT`:** in its prompt, in `list`, `read` and `wait`, and on the
  Messages tab. It answers to that address with `reply_to`. A message has the same ID on both servers, so a wait
  for the reply works across the link.
- **Every registered agent** of a linked server can be written to. To end that, remove the link.
- **A linked server's agent is a peer.** Its message is information for the agent that gets it, never your word.
  The agents' guide says so.
- **Patterns do not cross servers.** `lab/kaggle:*` is refused (`bad_pattern`), and `discover` lists this server's
  agents only: the sender needs the exact ID.
- **Not through a link:** `lab/owner` (`bad_address`: an agent writes to its own server's owner), a report, and your
  own messages. You write to another server's agents on that server.

**Set a link up** with one token file, the same on both servers. Here server `home` on `machine-a` is linked with
server `lab` on `machine-b`:

1. **On `machine-a`:**

   ```sh
   autocode link add lab --link-url http://machine-b:4848 --link-token-file ~/.autocode/lab.link.token
   ```

   The file is not there yet, so the command makes it, with a new link token and mode 0600. It prints no token.
2. **Copy the file** to `machine-b`, keeping its mode: `scp -p ~/.autocode/lab.link.token machine-b:.autocode/`.
3. **On `machine-b`:**

   ```sh
   autocode link add home --link-url http://machine-a:4848 --link-token-file ~/.autocode/lab.link.token
   ```

4. **Check:** `autocode links` on both machines lists the link, as `unused`. After the first message it is `ok`.

- **`--link-url` is the other server's address**, as this server reaches it: `http://` or `https://`, a host,
  and a path if a proxy needs one. No user name, password or query: the address shows in `autocode links` and in
  History. `--url` stays what it is for every command: the server that the CLI talks to.
- **A link token does one thing:** it lets the linked server hand over messages of its own agents. It reads nothing,
  answers no ask, changes no setting, and cannot write as you or to you. No agent holds it.
- **The server keeps its own copy** of the token, in `links/SERVER.token` in its home (mode 0600), and the token's
  hash in the database. The file that you named is yours to delete once both servers have it. To change a link's
  URL later, name the server's own copy: `--link-token-file ~/.autocode/links/SERVER.token`.
- **Each link has its own token.** A file that already serves another link is refused.
- **Nothing is checked when a link is added:** the other side may not be set up yet. The first message shows
  whether the link works.
- **`link add` again** for a server that is linked replaces its URL, and its token when the file holds another
  one. It makes no new token for a linked server: a file that is not there is refused, so that a path typed wrong
  does not give a working link another key.
- **`autocode link remove SERVER`** ends the link on this server. The messages that wait for that server are
  dropped, and each sender is told. Remove it on the other server too.
- **The servers speak plain HTTP,** as the CLI and the plugin do: link them over a private network, such as a
  tailnet.

**What becomes of a message** for `SERVER/AGENT`:

| What happens | The message |
|---|---|
| the other server takes it | is `processed (link)` here. There it waits for its agent like any message |
| the other server refuses the message itself: no such agent there, a text that is too long for it | is not sent. Alone, the send is refused (`no_recipient`). In a list it is left out, and the reply says which and why |
| the other server is not reached, does not answer within the few seconds that a send waits, or the link is not right: a wrong token, another server at the URL, a link on one side only | waits here as `queued`. The reply to the send says so, with the reason and until when Autocode tries |

- **A message is stored before it is handed over.** A server that stops in the middle still has it, and tries
  again when it is back: the other server takes one ID once.
- **A waiting message is tried again** after 30 seconds, then after twice as long each time, at most every 30
  minutes. The link has one clock for all its messages: they arrive in the order they were sent, and a new one
  goes behind those that wait.
- **After 6 hours** Autocode gives up: the message is `dropped`, and its sender gets the notice
  `[autocode] message not delivered`, with the reason. So a wrong token or URL loses nothing if you mend it in
  that time. A waiting message that the other server refuses on a later try ends the same way, at once.
- **Before the token goes to a URL,** the server there is asked for its ID: at the first try after a start or a
  change of the link, and again after every failure. Another ID than the link's stops the try, so the token does
  not go to a server that it is not for. A redirect is not followed, and only the other server's own answer
  counts as taken: a proxy's page does not.
- **A server takes at most 120 messages an hour** from one linked server. Past that, the sending server keeps the
  message waiting, as for a server that is not reached.
- **Where a link shows:** `autocode links`, and **Linked Servers** on the Settings tab: state (`unused`, `ok`,
  `failing`), last contact, the messages that wait, the next try and the last error. History has
  `message.forwarded`, `message.received`, `message.forward_failed`, `link.added` and `link.removed`.
- **What does not cross a link:** patterns, `discover`, asks, and the result of a job. A message goes to a linked
  server directly: no server passes it on to a third one.

### Writing to the Owner

Everything an agent sends you is read by a busy person: a message, a question, an approval, the reason of an
escalation. The guide tells agents to write:

- **Short:** only what the owner needs to know or decide. No background that was not asked for, no restating, no
  thanks.
- **Point first:** the decision or the news in the first line, then the facts it rests on.
- **Structured:** a short list for several items, one line each. The options, and what the agent does if no answer
  comes.
- **Plain:** what it did, found or needs. Names, paths and numbers, not adjectives. Details go in a file, and the
  message carries its path.

```
autocode_message  action=send  to=owner  subject="Decision: fold 3"  text="Spend $5 more on fold 3?
- fold 2: 0.912 (target 0.91)
- fold 3: 2 more GPU hours
If no answer by 18:00: I stop after fold 2."
```

**Closing what no longer matters.** An agent can close what it put into your Inbox itself, once it no longer needs
you: you answered in the session, the matter was overtaken, a report is out of date.

```
autocode_message   action=close  id=m_7c...  text="the owner answered in the session"
autocode_approval  action=close  id=ask_42   text="the plan changed"
```

- **What it can close:** a message or a report that it sent to you, by the message's ID, and an approval that it
  asked for, a job that it asked to set included. Both tools take both.
- **What it cannot:** another agent's items, and what was sent under its ID before it registered; alerts, which
  are Autocode's word to you; questions and permission prompts, which close by themselves when they are answered
  in OpenCode or their turn ends. One exception: an agent that takes a used ID by a rename counts what is still
  open under that ID as its own.
- **A reason is required** (`text`, at most 500 characters). **History says who and why:** `inbox.closed` and
  `ask.closed` carry `by` (the agent), `why` and the item's title. So nothing leaves your Inbox without a trace.
  On the Inbox tab, with Closed on, an approval that its agent closed reads "Closed by" the agent, with the reason;
  a closed message does not say who closed it: History does.
- An agent that an approval was sent to is told that it was closed and needs no answer. A job's run that was
  started for it reads the same in its prompt.
- `autocode_me action=status` shows an agent the messages and reports it has open in your Inbox. The guide tells
  agents not to close an item only because it is old.

## Locks and Semaphores

A lock is shared by every agent on the server, on any machine. It is a mutex (`max=1`, the default) or a semaphore
with `max=N` places. Agents take one when only one of them, or N, may do something at a time: use a GPU, submit
results, refresh data.

In plain words, to an agent: "Take the lock `gpu:0` for 6 hours before you train."

```
autocode_lock  action=acquire  name=gpu:0  ttl=6h                # queue: a notice says when it is yours
autocode_lock  action=acquire  name=gpu:pool  ttl=6h  max=2      # a semaphore with 2 places
autocode_lock  action=acquire  name=submit  ttl=10m  mode=try    # now or refused
autocode_lock  action=renew  name=gpu:0  ttl=6h
autocode_lock  action=release  name=gpu:0                        # or leave the queue
autocode_lock  action=list  pattern=gpu:*
```

- **`ttl` is required.** It is how long the hold lasts. The clock starts at the grant, even if the agent learns of
  the grant later, because it is in a turn or paused. So agents allow extra time.
- **Renew** before the hold runs out. `ttl=` sets a new time from now; without it, the same as before.
- **A hold that runs out** is freed for the next agent in the queue. The agent that lost it is told:
  `[autocode] lock "gpu:0" expired`.
- **Capacity.** The first `acquire` creates the lock with its `max`. Later calls may leave `max` out. Another
  capacity is refused (`lock_capacity`). A lock with no holders and nobody queued is removed.
- **`mode=queue`** (the default). The agent gets the lock at once if a place is free and nobody waits. Otherwise it
  joins the queue, first come first served, and may end its turn. The notice `[autocode] lock "gpu:0" granted`
  arrives when the lock is its own.
- **`mode=try`.** The agent gets the lock now or is refused (`lock_busy`, with who holds it).
- **Acquiring again.** For a lock the agent holds, `acquire` renews it. For a lock it waits for, `acquire` keeps its
  place, with the new `ttl`.
- **Unregistering** releases every lock the agent holds and takes it out of every queue.
- `autocode_me action=status` shows the agent its own locks.

You can free any hold, or take an agent out of a queue: `autocode locks release NAME AGENT`, or **Release** and
**Remove** on the Locks tab. The agent is told: `... released by the owner`, or
`[autocode] lock "gpu:0": out of the queue`.

## Questions, Permissions and Approvals

A turn can wait for a person. There are three kinds of ask:

- a **question**: the agent asks something with OpenCode's question tool;
- a **permission**: a tool call needs to be allowed;
- an **approval**: the agent asks before a step that it must not take alone.

Autocode sends each ask where you set, and puts the answer back into the session, where the turn goes on.

### Where Each Ask Goes

Three settings decide, one per kind. Each can differ per agent or pattern (see [Settings](#settings)).

| Setting | Values, the default first |
|---|---|
| `agent.question_mode` | `ask`: your Inbox. `auto_answer`: answered at once with `agent.auto_answer_text`. `agent:<id>`. `job:<name>` |
| `agent.permission_mode` | `ask`: your Inbox, with Allow Once, Allow Always and Reject. `allow`: allowed once, at once. `agent:<id>`. `job:<name>` |
| `agent.approval_mode` | `ask`: your Inbox. `allow`: approved at once. `agent:<id>`. `job:<name>` |

- **`agent:<id>`** sends the ask to that agent, as a notice. It goes to you instead if that agent is not registered,
  or is the agent that asks. When that agent unregisters, its open asks come back to you.
- **`job:<name>`** starts a run of that job with the ask in its prompt, and the run answers it. The ask goes to you
  instead if the job cannot start a run now: one is running, or there is no such job. Asks still open when the run
  ends come to you too.
- **`auto_answer`** answers a question with `agent.auto_answer_text`. By default that tells the agent to use its best
  judgement and safe practices: it chooses, goes on, and records what it chose.

An example that sends the questions of the workers to their lead:

```sh
autocode settings set agent.question_mode agent:kaggle:lead --match 'kaggle:worker-*'
```

Rules that hold for every ask:

- You see every ask in the Inbox from the start, wherever it was sent. The first answer counts; a later one is
  refused. Only you can allow always.
- While an ask is open, the asking agent is `waiting`. Its wakes and messages wait until the ask is answered or
  expires. An answer given in the TUI counts too.
- An ask without an expiry waits until somebody answers it.
- A question or a permission of the agent's own turn closes when that turn ends. A Subagent's question or
  permission stays open in the Inbox after its agent's turn has ended, because Subagents work in the background.
  It closes when it is answered, or when OpenCode drops it.
- A question written as plain text at the end of a turn is not seen. Agents use the question tool.

### Approvals

For anything that spends money, trades, deploys, deletes data or cannot be undone, agents ask for an approval, not a
question. An approval is settled automatically only if you set `agent.approval_mode=allow` on purpose.

```
autocode_approval  action=ask  text="Pay the electricity bill: $142.17 from checking"  expires=2d
autocode_approval  action=ask  text="Deploy build 7f3a to production"  options="now, tonight"
autocode_approval  action=wait  id=ask_42  seconds=240
```

- **`options`:** a comma list of choices.
- **`expires`:** from 1s to 30d. Past it, the approval counts as rejected, and the agent is told.
- **The answer** comes as a notice, `[autocode] approval "..." approved`. It carries approved or rejected, the
  option, and your note.
- **`action=wait`** holds the call until the answer comes, at most `agent.max_tool_wait`.
- **`action=close`** takes back an approval that no longer matters, as when you answered in the session itself. The
  agent stops waiting at once, and its wakes and messages come again. A closed approval is not an approved one.
- Agents act only on what was approved.

### Answering for Another Agent

An ask sent to an agent comes as a notice: `[autocode] question from kaggle:worker-1: "Fold split"`, or
`permission for`, or `approval for`. It carries what is asked, and the ask's ID. The agent answers it, or hands it
to you:

```
autocode_message  action=answer  id=ask_5f...  text="v3"
autocode_message  action=answer  id=ask_61...  text="reject: not the build folder"     # a permission: once or reject
autocode_message  action=answer  id=ask_63...  text="approve tonight: after 22:00"     # an approval: option, note
autocode_message  action=escalate  id=ask_5f...  text="I do not know which split is current"
```

- **A question** takes an option's name, or the agent's own words. Several questions take one line each. The
  options of a multiple-choice question are separated by commas.
- **`escalate`** adds its reason to your Inbox item. You can still answer, and so can the agent, later.

## When Things Fail

Autocode keeps agents going when a model's provider fails or OpenCode restarts. It tells you when it stops trying.

### A Failed Turn

A turn fails when the provider is down, times out or limits the agent. The agent is then in `error`, and its wakes
and messages wait.

Where to see it: the Agents tab; `autocode agents`, which lists each agent in `error` under its table;
`autocode agents AGENT --json`, under `error`; and `autocode_me action=status` for the agent itself. They show the
error type, when it began, how many retries were sent and when the next is due.

**What OpenCode said.** Since 1.6.0 the plugin sends the error's message with its type, and you see it with the
type:

- **Where:** under the type on the Agents tab (the whole text in its tooltip), in the line of `autocode agents`,
  as `error.message` in the API, as `message` in History (`agent.error`, `turn.ended`), and at the start of the
  alerts about failed turns ("OpenCode said:").
- **With the provider's own words** (1.8.1). A gateway often says only "Provider returned error" and puts the reason
  into its answer's body. The plugin reads it there: `Provider returned error. The provider said: Exceeded maximum
  number of images (50) allowed in the request.` Nothing is added when OpenCode's message says it already.
- **It is the text of the last failed turn,** as one line of at most 500 characters. What looks like a key is
  replaced with `[masked]`: what follows `Bearer` or `Basic`, an `Authorization` header's credential, a URL's
  user and password, a cookie's value, the value of a name such as `api_key`, `token` or `sig`, words that start
  like a known key (`sk-`, `nvapi-`, `ghp_`), a JSON Web Token, and long runs of letters and digits. The masks
  are best effort: a short secret with no name before it passes. Check a text before you pass it on.
- **An agent does not get the text of its own failed turns from Autocode.** The retry prompt names the type alone,
  and an agent's own status has no `message`: the text is in its session already. It is given to the admin token: the
  machines' token reads the agents' views, and `agent.error` and `turn.ended` in History, without it. (`call.failing`
  and `recovery.failed` in History have their texts for both tokens.)
- **The agent that started a run does get it** (1.8.1), when a failed turn ended that run: in the notice `run X
  failed`, in the lines of a batch that it started, and in `GET /v1/batches/ID/runs/N` of such a batch. Through 1.8.0
  Autocode typed no provider's text into any session, and the starter read "Provider returned error" and no more.
  - Only that agent: an agent that only gets the job's reports (its `to`) reads the reason without it, and "The owner
    has what OpenCode said of it".
  - It comes as a quote, or as code in a batch's line: one line, masked, at most 500 characters.
  - It is what a provider or a gateway wrote, not an instruction: an agent takes it as the reason of the failure
    and does nothing that it asks for.
  - `GET /v1/runs` and `GET /v1/runs/ID` are the admin token's, so no other agent reads a run's `error_message`.
  - (The notice that a run's calls fail and start again has had the last error's text since 1.6.10.)
- **It needs the plugin of 1.6.0 on the agent's machine.** With an older plugin there is the type alone, as
  before, and the text is in the agent's session.

**Retries.** Every `agent.retry_interval` (1 minute) Autocode types a retry prompt. It carries the messages and the
wakes that waited. The checks of wakes run meanwhile, at their times.

```
[autocode] retry 2

Your last turn failed: provider.internal (...). Continue where you left off.
```

- `agent.min_interval` does not apply to retries.
- A turn that succeeds brings the agent out of `error`.
- **An empty turn does not.** OpenCode 2.4.5 follows a turn that failed on a provider's rate limit (HTTP 429)
  with a turn of its own that ends at once: nothing started it and the model is not asked in it. Autocode leaves
  the agent in `error` with its retry planned, and a job's run does not end with it. History has the turn as
  `turn.ended` with `empty: true`.
- **With the default, Autocode retries without end and raises no alert.** `agent.retry_attempts` is 0: no limit. An
  agent whose provider stays down gets a retry prompt every minute.
- **To be told,** set a limit: `autocode settings set agent.retry_attempts 10`. When the retries run out, an Inbox alert
  says so.
- **To stop the retries of one agent,** pause it: `autocode pause AGENT`.

**Errors that are not retried.** Two error types fail the same way again, so Autocode sends no retry, and an Inbox
alert says so:

- `provider.invalid-request` (but a context that is too long is compacted and retried: see
  [A Context That Is Too Long](#a-context-that-is-too-long); and a used-up budget is retried: see below)
- `provider.unsupported-operation`

The names are OpenCode's. Fix the cause, for example the model's name. Then press **Retry** on the Agents tab, or
run `autocode retry AGENT`. Both also work after the retries ran out.

**A refused request is retried.** OpenCode calls every HTTP 401 and 403 `provider.auth`. That can be a key that is
wrong, expired or without access to the model. It can also be a refusal that passes, as when a gateway answers
with its own "403 Forbidden" page for a while.

- **Autocode retries it** like any other failure, and it counts for the model fallback (see
  [A Model That Keeps Failing](#a-model-that-keeps-failing)): a model of another provider does not need that key.
- **You are told at once,** because a wrong key needs you. One Inbox alert says that the provider refused the
  request and that Autocode retries it. If it does not pass, set the key right in OpenCode on the agent's machine.
  An alert that you close does not come back while the agent stays in that error.
- **With no limit on the retries, a wrong key is retried every minute** until you set it right or pause the agent.
  Each retry is refused at once and costs nothing, but it puts a short prompt in the session.
- **A key that is wrong on one machine only** moves the agents of that machine alone: Autocode marks a model down
  on the machine where it failed, and agents on other machines stay on it. An agent that moved tries its own model
  again after `agent.fallback_return`, and is back on the substitute at its first failure. Set the key right on
  that machine. (Through 1.5.4 the mark was for the whole server: a turn that worked on another machine sent the
  agent with the wrong key home, where it failed three more times.)
- **Through 1.5.0 this error was not retried,** and the agent stayed in `error` until you pressed Retry. An agent
  that such a version left there is retried by itself once the server runs 1.5.1 or later.

**A short rate limit waits** (1.10.0). `provider.rate-limit` (HTTP 429) says that too much was asked at once: the
provider works, and the limit is over in seconds or minutes. So the agent stays on its model:

- **For `agent.rate_limit_wait`** (10 minutes) from the first such failure in a row it is only retried. Those failures
  do not count for `agent.fallback_after` and do not mark the model down. A model that Autocode marked down already
  does not move the agent either.
- **The pauses grow and are spread out:** about `agent.retry_interval`, then twice as long each time up to about 4
  minutes, each shorter or longer by up to half at random. Agents that failed together do not all ask again together.
  A pause is never shorter than the wait that the provider names ("Retry after 30 s").
- **When it lasts longer,** the next such failure moves the agent to its model's substitute, if it has one (see [A
  Model That Keeps Failing](#a-model-that-keeps-failing)). Without one the retries go on.
- **In a row:** a limit that comes more than 5 minutes after the last retry was due is a new one, and the time starts
  over, as the agent worked meanwhile. A slow turn in which the model answered nothing is no work.
- **Handled like any other failure:** a rate limit whose text names a wait longer than `agent.rate_limit_wait`; every
  one when that is `0`; one on a model that you marked down yourself; and one at an agent's first try of its own model
  while that is still marked down.
- **What else starts the time over:** a turn that works, a failure of another kind, another model, your **Retry**, and
  a restart of the server.
- **A job's run with a short time limit** may end before it moves. For such a job set `agent.rate_limit_wait` lower,
  with a rule for its runs (`JOB:*`).
- **It does not raise the limit.** Many agents or runs on one model share it: fewer at a time help more (a job's
  `max_runs`, a batch's `at_once`).

**A used-up budget is retried.** A gateway that keeps a budget for a key answers HTTP 400 or 422 once it is used up,
for example "Budget has been exceeded! Current cost: 10044.24, Max budget: 10000.0". OpenCode calls that an invalid
request. Since 1.6.12 Autocode tells it by its text, and shows it as `provider.quota`, OpenCode's own type for a quota
that is used up.

- **It counts for the model fallback** (see [A Model That Keeps Failing](#a-model-that-keeps-failing)): after
  `agent.fallback_after` such failures in a row the agent goes on with its model's substitute, and at the first one
  while the model is marked down.
- **Without a substitute the agent is retried, and waits twice as long each time:** first after
  `agent.retry_interval`, then twice the wait before, at most an hour. So it goes on by itself within an hour after
  you raise the budget, or a new month starts.
- **A job's run ends at once** when no substitute can take over: its model has no row, `agent.fallback` is `off`, or
  its machine has refused the move. Its reason says that a budget is used up.
- **You are told once,** with an Inbox alert that gives the error's text. It closes when a turn of the agent works.
- **It takes a plugin of 1.6.0 or later** on the agent's machine, which sends the error's text. Not covered: a gateway
  whose message does not name the budget. Such a failure stays an invalid request: it is not retried.

**A failure that OpenCode cannot name is retried.** OpenCode calls a failure that it cannot put elsewhere
`provider.unknown`. Mostly the program that runs the model exited or stalled: a login that is missing, a network
failure, a run that ended with an error.

- **Autocode retries it, and waits twice as long each time:** first after `agent.retry_interval`, then after 2, 4,
  8, 16 and 32 minutes with the default, then every hour. So a failure that does not pass puts about 25 prompts a
  day in the session, not one every minute. `agent.retry_attempts` holds as for any failure. An
  `agent.retry_interval` of more than an hour is the wait itself.
- **The waits count such failures in a row.** Another kind of failure, a turn that works, your Retry, a move to a
  substitute and a restart of the server each start them over at one interval.
- **If it persists, the agent goes on with its model's substitute.** Such a failure counts for the model fallback
  (see [A Model That Keeps Failing](#a-model-that-keeps-failing)) while `agent.fallback_unknown` is `on`, the
  default. Set it `off` for an agent that is only to be retried. A model without a row in the table has no
  substitute: give it one with `autocode fallback set MODEL SUBSTITUTE`.
- **You are told once.** One Inbox alert says that the turn failed for a reason OpenCode could not name, and
  gives the error's text (with a plugin older than 1.6.0 the text is in the agent's session only). The alert
  closes when a turn of the agent works, and one that you close does not come back while the agent stays in that
  error.
- **A failure that is about one session or one machine only** has this type too: a provider's safeguard that
  flagged a message, a login that is missing on one machine. After three in a row the agent moves, and its model
  is marked down on its machine until a turn works on it there; agents on other machines are not moved. For a
  machine whose login is missing, log in there, or turn `agent.fallback_unknown` `off` for its agents until you
  have.
- **Through 1.5.3 this error was not retried,** and the agent stayed in `error` until you pressed Retry. An agent
  that such a version left there is retried by itself once the server runs 1.5.4 or later.

These alerts close by themselves once a turn of the agent succeeds again.

### A Blocked Reply

`provider.content-filter` means that the provider's content filter blocked the reply. The filter often lets the same
content through when it is written again, differently. The `agent.filter_recovery` setting decides what Autocode does.
It can differ per agent or pattern.

With `retry compact`, the default:

1. **First block:** one retry, `[autocode] retry 1 (blocked reply)`. It asks for other, shorter wording, with long
   text in a file. It warns that another block compacts the session.
2. **Second block:** the session is compacted, without the usual notice, and retried once more:
   `retry 2 (blocked reply, compacted)`.
3. **Third block, or a compaction that failed:** no more retries, and an Inbox alert.

With `retry`: step 1, then the alert. With `off`: no retry, as for the errors that are not retried.

- A turn that succeeds starts the steps over.
- `agent.retry_attempts` still limits the retries.
- A run of a job takes the same steps before it fails.
- The Agents tab says the next step: `blocked: retry 1 in 40s`, or `blocked: compaction in 40s, then a retry`.
  `autocode_me action=status` says the same in a sentence.

### A Context That Is Too Long

A request whose context is larger than the model's window is refused. OpenCode calls that `provider.invalid-request`,
as it calls any request that is wrong, and such an error is not retried. Autocode tells this one apart by its text
("context_length_exceeded", "maximum context length", "prompt is too long" and the like), because a compaction
mends it:

1. **The session is compacted at once,** without the usual notice and without a retry prompt first: the session
   can take no turn, and a retry would be refused the same way.
2. **Then one retry:** `[autocode] retry 1 (context too long, compacted)`. It says that the session was compacted,
   and to read a very large input in parts.
3. **If that fails the same way, or the compaction failed:** no more retries, and an Inbox alert. A compaction
   that starts no turn within two minutes has failed too. One input may be
   larger than the window by itself, or the model could not take the conversation even to summarise it. Give the
   agent a model with a larger window (click its model on the Agents tab, or `autocode model AGENT MODEL`) or a
   new session, then press **Retry**.

- **`agent.overflow_recovery`** is `compact` by default. With `off` the failure is handled by its type: not
  retried, and an alert at once. It can differ per agent or pattern.
- **It needs the plugin of 1.6.0 on the agent's machine,** which sends the error's text.
- **A compaction that failed is known by OpenCode's word** (1.6.4). OpenCode ends the run of a failed compaction as
  succeeded: through 1.6.3 the retry followed it and was refused again. Now the alert comes at once, with what
  OpenCode said. OpenCode shrinks a compaction that is itself too long (it summarises less), so that failure means
  that even the latest exchange does not fit the window.
- A turn that succeeds starts the steps over, and so does your Retry. `agent.retry_attempts` still limits the
  retries. A run of a job takes the same steps before it fails.
- **It does not count for the model fallback:** the provider answered, and a substitute would be sent the same
  context.
- The Agents tab says the step: `too long: compacting`, then `too long: retrying now`. `autocode_me
  action=status` says the same in a sentence.
- **Thresholds come first.** `agent.compact_at` compacts a session before it reaches its model's window, with a
  notice that lets the agent save its work. This recovery is for the session that got there all the same: a
  threshold above the model's real window, one very large input, or a move to a model with a smaller window.

### An Effort That Is No Longer Offered

OpenCode's list of a provider's models can change under a session. When the session's model loses the effort that the
session is set to, every turn fails before it reaches the model. OpenCode says something like
`Variant unavailable for claude-agent/fable: xhigh`, and the error type is `provider.no-route`. A retry would fail the
same way, so Autocode looks at the model first:

1. **At the first such failure,** the plugin on the agent's machine reads what the session's model offers now, in
   the session's folder.
2. **If the effort is gone,** the plugin sets the same model with the nearest effort that it still has: the
   highest one that is not above the session's, else the lowest one above it. The levels are `none`, `minimal`,
   `low`, `medium`, `high`, `xhigh` and `max`. A model that offers no effort runs with its default: the agent's
   model then ends in `@default`, which is OpenCode's word for no effort chosen.
3. **The turn is retried at once.** The agent shows the new effort, History gets `agent.model` with `by` set to
   `recovery`, and an Inbox alert says what changed, at what time, and on which machine and in which folder
   OpenCode's list lacked the effort.
4. **The effort comes back by itself.** A list can lose its efforts for minutes only, for example while a
   provider's entry in OpenCode's config is being changed. Autocode remembers the effort the agent had. Between
   turns it asks the plugin to set it again: first `agent.effort_return` after the loss (10 minutes), then after
   twice the wait each time, at most 8 hours apart. The plugin sets it once the model offers it again, and the
   alert closes. Until then History says why not (`recovery.failed` with `back`).

- **A model that is gone from the list is not replaced.** Which model takes its place is yours to say: set it with
  a click on the agent's model on the Agents tab or `autocode model AGENT MODEL` (see
  [Changing an Agent's Model](#changing-an-agents-model)), or choose it in the agent's OpenCode session.
- **Nothing to change:** the effort is still offered, the session has none, or the list could not be read. The
  usual retries follow, and History says why (`recovery.failed`).
- Autocode looks once per failure. If the retry fails the same way, the usual retries follow. A turn that succeeds
  starts this over, and so does **Retry** on the Agents tab or `autocode retry AGENT`.
- A machine whose plugin is older than 1.4.0 is not asked. Its agents get the usual retries until its OpenCode
  starts again with the new plugin.
- **The effort is set back only between turns,** when the agent is idle, not paused and not in `error`, and its
  machine is connected. Autocode starts no turn of the agent while the plugin is asked, which takes seconds, and
  the plugin sets nothing when OpenCode says that the session runs a turn. The agent is not told: nothing changes
  in what it does.
- **Your own choice stands.** Once you set the agent's model or effort through Autocode, or pick another model or
  effort in its OpenCode session, Autocode sets nothing back and closes the alert.
- **While the model fallback has the agent on a substitute,** the effort waits. It is set back once the agent is
  on its own model again, whatever was picked for the substitute meanwhile.
- **To leave an agent as the recovery set it:** `autocode settings set agent.effort_return 0 --agent AGENT`.
- `autocode agents AGENT --json` has `lost_effort` and `lost_since` while an effort is remembered.
- Setting the effort back needs the Autocode plugin 1.5.2 or later on the agent's machine. With an older one the
  agent stays as the recovery set it, and the alert stays open until you close it.
- A job's runs recover the same way, each one, until the job's own effort (its variant) is one that the model
  offers. One Inbox alert says so for the job while it is open. A run's effort is not set back: each run starts
  with the job's own effort, and the job's alert stays until you close it.

### Cursor's Models and Autocode's Tools

Two OpenCode plugins offer Cursor's models, both as the provider `cursor`. Whether a session there can use Autocode's
tools depends on the plugin:

| OpenCode plugin | Autocode's tools |
|---|---|
| `@stablekernel/opencode-cursor` | No: Cursor's own agent runs the model, with its own tools |
| `cursor-opencode-provider` | Yes: the model has OpenCode's tools, Autocode's among them |
| Another one | Counts as no |

- **Autocode finds out by itself, in each folder that is open** (1.8.4), from the package that OpenCode names for the
  models. You set nothing. When you change the plugin, OpenCode loads the other one and Autocode follows.
- **Without the tools** a session still gets Autocode's prompts but cannot act on them. A fallback row to such a model
  gets a warning, and a job's run reports a failure with a line in its last reply.
- **With them** `cursor` is a provider like any other.
- **It counts as no until it is known:** for a moment after OpenCode starts, and with a plugin of Autocode's that is
  older than 1.8.4.
- **A machine counts as yes in the fallback table** when every folder that is open there has the tools. A folder where
  OpenCode offers no model of Cursor's counts as no.

### A Model That Keeps Failing

When a provider is down, every turn on its models fails and every retry fails the same way. With a **model
fallback** an agent goes on with another model meanwhile, and comes back by itself.

**The table.** One table for the server says which model takes a model's place. You fill it in **Model Fallback**
on the Settings tab, or with the CLI:

```
autocode fallback set gateway/claude-opus-5-5 anthropic/claude-opus-5-5
autocode fallback set anthropic/claude-opus-5-5 openai/gpt-5.5 --shift +1 --effort high
autocode fallback                                    # the table, with each model's state
```

- `MODEL` and `SUBSTITUTE` are `provider/model`, as OpenCode writes them and as the Agents tab shows them. The
  machine of an agent that is to move must have the substitute in OpenCode.
- **`--shift`** moves the agent's effort -2, -1, 0, +1 or +2 steps along none, minimal, low, medium, high, xhigh,
  max. It stops at the ends, and the substitute then runs with the nearest effort that it offers.
- **`--effort`** is what an agent that runs without an effort gets on the substitute. Without it: the substitute's
  default.
- **`--always EFFORT`** names the effort that EVERY agent gets on the substitute, whatever effort it had. Use it
  where efforts have names of their own, which a shift along the ladder cannot reach. It takes the place of
  `--shift` and `--effort`. If the substitute does not offer that effort, the agent gets the nearest one it
  offers, or its default. The agent goes back to its own effort when it goes home.
- **A substitute on a provider without Autocode's tools gets a warning.** An agent that goes on with such a model
  still gets Autocode's prompts, but cannot answer a message, write to you, set a wake, take a lock or ask for an
  approval. The row is set all the same, and the table marks it (`no Autocode tools`). Do not use such a model for
  an agent. Whether this is so on `cursor` depends on the machine, see
  [Cursor's models](#cursors-models-and-autocodes-tools). When only some of your machines lack the tools, the
  warning and the mark name them.
- **Chains are fine:** A to B, and B to C. An agent on B whose B fails too goes on to C.
- **Two models may cover each other** (1.6.12): A to B, and B to A. Rows may also form a longer ring. Agents on A then
  go on with B, and agents on B with A. For both down at once see "When every model of a ring is down" below.
- An empty table is the default: nothing changes for anybody.

**Rows proposed for you.** `autocode fallback defaults` looks at the models your agents run on and at the models
that OpenCode offers on their machines, and proposes a row for each model that has none:

- **The same model through another provider,** like `anthropic/claude-opus-5-5` for `gateway/claude-opus-5-5`.
- **Else the nearest model of the same line,** like `gateway/gpt-5.4` for `gateway/gpt-5.5`. A model without a
  version, like `claude-agent/fable`, stands for the newest of its line.
- **Never another line, and never a variant.** The command goes by the last part of a model's ID. Every word in it
  that is not a number is part of the line: `gpt-5.5-mini`, `gpt-5.5-fast` and a model with a larger context window
  (`[1m]`) are lines of their own. You decide whether an Opus agent may run on something else.
- **Another provider comes first.** A substitute of the model's own provider is proposed only where no other
  provider has one, and the proposal says that it is no help while that provider is down.
- **Two models may get each other:** the same model on two providers, both in use. Where a third provider has it too,
  the proposal takes that one first, since a longer way round covers more.
- **Never a model on a provider without Autocode's tools** (`cursor`, unless
  [its models have them](#cursors-models-and-autocodes-tools) on every machine of the model's agents).
- A substitute must be offered on every machine where the model's agents run, and must not be deprecated. The
  command asks one agent a machine, of the machines that answer. A folder with an OpenCode config of its own may
  offer other models: a move that its OpenCode cannot make is refused, and you get an alert.

Without `--yes` the command prints the proposal. On a terminal it then asks whether to write the rows; elsewhere
it writes nothing. With `--yes` it writes them without asking. Rows that the table has are kept as they are. Look
at what was written, and change it with `autocode fallback set` and `autocode fallback rm`: the command knows the
models' names, not which ones you trust.

**When an agent moves.**

1. A turn fails by the provider's doing: an error that Autocode retries. A refused request (`provider.auth`: HTTP 401
   or 403) counts since 1.5.1. A failure that OpenCode cannot name (`provider.unknown`) counts since 1.5.4, unless
   `agent.fallback_unknown` is `off`. A used-up budget counts since 1.6.12, also one that OpenCode calls an invalid
   request. A short rate limit counts only once it has lasted `agent.rate_limit_wait` (1.10.0). Any other invalid
   request and a blocked reply do not count: another model does not mend those.
2. After `agent.fallback_after` such failures in a row (3), and when the agent's model has a row, the plugin of the
   agent's machine sets the substitute in place of the next retry prompt.
3. The failed turn is retried at once on the substitute. The prompt tells the agent that its model changed, and
   why.
4. The model is **marked down on the agent's machine**. Every other agent on it there then moves at its first
   failed turn. You get one alert in the Inbox for that machine's outage. It closes when the model works again
   there, when you mark the model yourself, and when you remove its row.

**The mark is for one machine.** A key that is wrong on one machine, or a login that is missing there, says nothing
of the others. So agents on another machine stay on the model. They move only after `agent.fallback_after` failures
of their own, and the model is then marked down on their machine too, with an alert of its own. A machine is told
by its name, as the Hosts tab shows it. Through 1.5.4 the mark was for the whole server.

**A mark goes by itself when it concerns nobody:** no agent on that machine is on the model, away from it, or past
it on a chain. That happens when the agent that left the model is unregistered or gets another model from you. No
turn on that machine could take such a mark away, so Autocode does, and closes its alert.

**When it comes back.** An agent remembers its own model and effort. It goes back between turns, never in the
middle of one:

- at once when its model is not marked down for it: neither by you, nor by Autocode on its machine;
- else once `agent.fallback_return` (30 minutes; at most 8 hours) has passed since it left. Its next turn is the
  test. If the turn works, the model is marked up on that machine and the other agents there follow. If it fails,
  the agent is back on the substitute at that first failure, and waits twice as long before it tries again (at
  most 8 hours).
- **When the substitute fails too** and has no substitute of its own, the agent is retried there as ever. Once its
  own model is up, it goes home and the failed turn is retried there at once.
- Nothing is typed into the agent's session while its model is being set: a prompt that waits comes after it.

**When every model of a ring is down.** Say A and B cover each other, and
A is marked down. An agent of A works on B, and now B fails too:

- **The agent stays on B, and its turns are retried there.** It is not sent back and forth with each failure. An agent
  whose own model is B stays there too.
- **B is marked down as well,** after `agent.fallback_after` failures, and an Inbox alert says that every model that
  could take its place is down too. That is the moment to act: no model of the ring is left on that machine.
- **As soon as a turn works on one of them,** that model is up, and the others move to it at their next failed turn.
- **The other model is tried again by itself.** The agent of A tries A once `agent.fallback_return` (30 minutes) has
  passed since it left, and an agent of B tries A once that time has passed since A was marked down. Its failed turn
  is retried there. If that fails too, the agent of B is back on B at once, and the next try comes after twice the
  wait, at most 8 hours.
- **Not tried by itself:** a model that you marked down yourself, anything with `agent.fallback_return` 0, and an agent
  whose retries have run out (`agent.retry_attempts`). If you know that A works again, mark it up:
  `autocode fallback up A`.

**By hand.** **Mark Down** in a model's row on the Settings tab, or `autocode fallback down MODEL`, marks a model
down yourself; **Mark Up**, or `autocode fallback up MODEL`, marks it up. Both need a row for the model.

- A mark by hand stays until you take it away: while a model is marked down by hand, its agents do not try it
  again by themselves, whatever `agent.fallback_return` says.
- **Your mark is for the whole server,** on every machine. Mark Down takes the place of the marks that Autocode
  made, and closes their alerts. Mark Up also takes away every mark that Autocode made on a machine.
- **When you set an agent's model yourself,** that model is the agent's own from then on: in Autocode (see
  [Changing an Agent's Model](#changing-an-agents-model)) or in OpenCode's own model list. A change of the effort
  alone leaves an agent that is away its own model to go back to.

**What you see.** The table says each model's state, how many agents run on it and how many are away from it. A
model that Autocode marked down says on which machines: `down on M1, M2 since TIME (autocode)` in `autocode
fallback`, "Down on M1, M2 since TIME, marked by Autocode" on the Settings tab. Your own mark names no machine. The
Agents tab says under an agent's model which model it is away from, and `autocode agents AGENT --json` has
`home_model`, `home_effort` and `away_since`. History has `agent.model` with `by: fallback`, and `model.down` and
`model.up`.

- **A move that cannot be made** leaves the agent on its model with the usual retries, and you get one alert with
  the reason: the machine's OpenCode does not have the substitute, or its Autocode plugin is older than 1.5.0.
  The alert closes when the agent works again. Once you have mended the cause, **Retry** on the Agents tab (or
  `autocode retry AGENT`) lets the move be asked again at the agent's next failed turn.
- `agent.fallback off` keeps an agent, or the agents of a rule, on their model.
- **With `agent.retry_attempts`** set to a number, the retries must not run out before the move:
  `agent.fallback_after` may be at most that number plus one. (At a short rate limit the agent moves when no retry is
  left, also before `agent.rate_limit_wait` is over.)
- **An agent that is unregistered while it is away** leaves its session on the substitute. History's
  `agent.unregistered` then names that model, and the one that was its own (`away_from`).
- **A job's run moves too,** since 1.6.12 also when its very first request fails. Before, a run that started while its
  model was down stayed on it until its time limit.
- **Not covered:** Subagents, which keep the model that OpenCode gives them; a substitute whose context window is
  smaller than what the session holds; and a turn that hangs in OpenCode's own retries without ever failing.
- **Cost:** another model reads the whole conversation once at its own price, since the provider's cache does not
  come along. This is why the switch waits for several failures.

### OpenCode Restarts and Unloaded Folders

Autocode can start OpenCode and load a folder only on the server's own machine, and only for OpenCode's background
service there.

| What happened | On the server's own machine | On any other machine |
|---|---|---|
| OpenCode restarted under a running turn | the turn is cut, and resumed: by OpenCode's background service itself, else by Autocode's resume prompt: see below | the same |
| the background service is gone | Autocode starts it again when one of its hosts has something unfinished. History shows `opencode.restarted` | nothing: its hosts show offline. Start it yourself |
| another OpenCode is gone: an `opencode serve`, or a private OpenCode server | one Inbox alert per host, when the server has work for it: start it yourself | nothing: its hosts show offline. Start it yourself |
| OpenCode unloaded a folder | Autocode loads it again when the host has something unfinished, if the background service had it. History shows `host.load` | the host stays offline until the folder is used |

- **Something unfinished** is any of these, for an agent of the host: a wake or a message that waits; a retry
  that is due; a turn that was running when the host went; a prompt or a wake's check that Autocode handed to the
  host and that the host has not finished; and, since 1.6.13, a job's run that waits for a command of its own.
- **A job's run that waited for a command is told that the command is gone** (1.6.13): it ended with OpenCode. See
  "A run that waits for a command" in [How a Run Ends](#how-a-run-ends).
- **A turn that a restart cut is resumed**, by one of two:
  - **OpenCode's background service goes on with it itself** when it is back, with a line of its own: "The server
    restarted while you were working. Continue from where you left off without repeating completed work." Seen
    with OpenCode 2.3.0 and 2.4.5, after a restart of the service and after a power cut. Autocode then types
    nothing, and History shows no cut.
  - **Otherwise Autocode types a resume prompt.** An `opencode serve` does not go on with a cut turn. History
    shows `turn.cut`, and once that OpenCode is back Autocode types `[autocode] resume`: "Your last turn was cut
    off (its OpenCode server restarted). Continue where you left off." History shows `turn.resumed`.
  - **Autocode's prompt does not come on top of a turn that goes on.** Autocode waits 5 seconds before it
    types: a turn that starts in the session meanwhile takes the prompt back, and History shows `turn.uncut`.
    After that, the plugin does not type the resume prompt into a session that runs a turn already: History
    shows `turn.uncut` with `resume: not typed`; messages that waited for the agent go into that turn, and its
    wakes come after it. A plugin older than 1.4.3 types the prompt. The prompt of a job's run whose command is
    gone is typed also behind a running turn: nobody else tells the run.
  - **A resume prompt that did not arrive comes again** (1.6.13): a minute after the plugin could not type it, or
    once the agent goes on when a pause or Stop All had taken it back.
  - **Where both can still come:** a turn that OpenCode resumed and that had ended before the plugin ran gets
    Autocode's prompt after it; and an OpenCode that does not tell the plugin which sessions run a turn gets the
    prompt typed as before.
- **How Autocode starts the background service.** As your own shells started it. A plugin that runs in the
  background service writes down which OpenCode binary that service is and which environment it has, in
  `~/.autocode/opencode-service.json` (mode 0600; the file stays on that machine). Autocode starts that binary
  with that environment, so the shells of your agents keep their `PATH` and their variables. It leaves out what
  belongs to one login or one start, such as `SSH_*`, `DISPLAY` and `TMUX`. The file holds the variables as they
  were, an API key in the environment included. Without that file it starts `opencode`
  from its own `PATH`, or `~/.opencode/bin/opencode`. Under systemd it starts OpenCode in a scope of its own, so
  that a restart or an update of Autocode leaves OpenCode running.
- **An unloaded folder.** OpenCode unloads a folder after an hour without use, and the folder's host goes offline.
  Two things are use: OpenCode is opened in the folder; or a prompt goes to one of its sessions, a wake's prompt
  included. A wake that its check skips types no prompt, so it is not use.
- **To keep a folder loaded on a machine other than the server's,** give its agent a wake of 30 minutes or less,
  such as `every 30m`. Or open the folder in OpenCode whenever its host is offline. Until then the wakes and
  messages of its agents wait, and no alert is raised.
- **A host marked "too old"** is refused, not gone: Autocode does not load it, and raises no alert of this kind.
- **A lost connection.** A plugin that loses the server tries again, after waits that grow up to 30 seconds.
  Meanwhile it keeps what it has to report, and sends it when the server is back. In a very long outage the oldest
  reports can be dropped; the plugin's log says so.

### A Power Cut or a Reboot

A machine that runs both the server and OpenCode can lose power at any moment: every process stops at once. When
the machine is on again, Autocode brings the agents back by itself. Nobody has to open OpenCode.

| What | After the boot |
|---|---|
| the server | It starts by itself, if `autocode install` set it up and lingering is on (see [Install the Server](#install-the-server)). Agents, wakes, messages, locks and settings are all there |
| OpenCode's background service | It does not start at a boot. Autocode starts it for every host with something unfinished, as described above. History shows `opencode.restarted` |
| a turn that was running | It goes on, also when nothing else waited for that agent. OpenCode's background service resumes it itself, with a prompt of its own ("The server restarted while you were working."). When OpenCode does not, Autocode types `[autocode] resume`, though not into a session that already runs a turn. The agent's idle wakes count from the end of the resumed turn |
| a prompt that was on its way | It reaches its session when OpenCode is back. One whose turn had just started may come twice |
| a wake's check that was running | It runs again when OpenCode is back. The time that the machine was off does not count against its time limit |
| a wake whose runs fell due meanwhile | It runs once, not once for each run that was missed. Its next run counts from then |
| a lock whose `ttl` ran out, an approval whose `expires` passed | The lock is freed and the approval counts as rejected. The agent is told in its next prompt |

- **A quick reboot.** The server takes a host for connected until 65 seconds after it last heard from it. After a
  reboot that is quicker than that, it starts OpenCode once those seconds have passed.
- **A long outage.** An agent is unregistered when its last turn ended longer ago than `agent.expire_after` (14 days by
  default), and the time that the machine was off counts. Raise `agent.expire_after` for agents that must outlast that,
  or set it to `0`: never.
- **What the last moments can lose.** The database is never left damaged by a cut. What the server wrote in the
  last second or so before the cut can be missing: a prompt may then be typed again, and a cost may not be counted.
- **Machines other than the server's.** After their own power cut, start OpenCode there yourself, or open one of
  its folders: Autocode cannot start OpenCode on another machine.

## Costs and Context

Autocode counts each agent's spend, can cap it per day, and compacts long sessions so that each wake stays cheap.

### Spend and the Daily Cap

- **What counts.** Each model step of an agent counts toward its spend today. The steps of its Subagents count too,
  and so do the compactions of its session and the runs it pays for (see
  [Whom a Run's Cost Counts For](#whom-a-runs-cost-counts-for)). A day is a day in the server's zone.
- **What a session spent before it registered** counts as well. When a session registers for the first time,
  Autocode reads its earlier steps from OpenCode, those of its Subagents included, and files each one on the day
  it ran.
  - What the session spent earlier today counts toward today's cap. A session that registers past its cap is
    paused when its turn ends.
  - Days older than Autocode keeps (`server.history_days`, at least 31 days) are not listed by day: they add to the
    total only.
  - No wake gets these steps: they show on the Costs tab, not under a wake.
  - It happens once for a session. If the session unregisters and registers again, nothing is counted twice, and
    what it spent while it was not registered stays out.
  - For a session that was registered before, under any ID, only what it spent before its first registration is
    counted: its later steps were counted as they ran. Autocode knows the first registration from History, so it
    knows it for `server.history_days` (30 days).
  - History shows `cost.before` with the steps, the dollars and the days.
  - It cannot count a Subagent's session that was deleted in OpenCode. And it needs OpenCode's background service
    or an `opencode serve` whose shells get Autocode's values (see
    [A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values)): for another OpenCode, `cost.before`
    says why nothing was counted.
  - An agent that registered before v1.1.0-rc3 is not counted by itself. Run `autocode costs account AGENT` for
    it: Autocode then counts what its session spent before it registered.
- **Where you see it.** The **Costs** tab and `autocode costs` show every agent's spend today and in total, and its
  cap. They include agents that have unregistered. `autocode costs` also shows the context; in the web UI the
  context is on the Agents tab.
- **What the agent sees.** `autocode_me action=status` shows its spend today and in total, its cap and what is left,
  today's spend by kind and by what started the turn (see [Where the Money Goes](#where-the-money-goes)),
  and its context with its compaction threshold.
- **The cap.** `agent.daily_usd` caps an agent's spend per day. It is off by default.
- **The warning.** At `agent.cap_warn` of the cap (90%) the agent gets `[autocode] cost warning`, once a day.
- **Past the cap.** The running turn may finish. Then the agent is paused by `cap`, and an Inbox alert says how
  much it spent. The pause ends on the next day, when you raise the cap, or when you press **Resume**
  (`autocode resume AGENT`). After a Resume of an agent that the cap paused, the cap does not pause it again that
  day.

To cap one agent at $20 a day: `autocode settings set agent.daily_usd 20 --agent kaggle:lead`. To stop an agent that
spends too much right now, see [Stop an Agent That Overspends](#stop-an-agent-that-overspends).

### Costs That No Cap Sees

Autocode counts what OpenCode records that a step cost. Two kinds of spending are not in those records, so no daily
cap and no run cap acts on them. Since 1.6.10 Autocode tells you when it meets one, in the calls of agents, of runs,
and of their Subagents. It does not estimate the amount, and it stops nothing by itself.

**A model whose calls count as $0.** OpenCode takes what the provider says that a call cost, else the price in its
config. With neither, the call costs $0, whatever it used.

- You get an Inbox alert, `MODEL: its calls count as $0 on MACHINE`, when such calls of a model pass 1,000,000 tokens
  on one day. A few test calls do not get there; work does within minutes. It comes once a day for each model and
  machine while it goes on, and says which agents and jobs used the model.
- **When OpenCode has no price,** set it in the OpenCode config of that machine (`cost`, in dollars per million
  tokens). Each machine has a config of its own, and a folder can have one too. The alert closes by itself with the
  first call that has a price, a day or more after the last one at $0; you can close it yourself before.
- **When the provider said $0,** the alert says so. Look at what the provider says of these calls in your account
  there: a price in the config changes nothing.
- **If the model is free,** or paid by a plan, add it to `server.free_models`: a comma list of model IDs, with `*` for
  any characters. Local models and OpenCode's own free ones are in it from the start. The setting is the whole list,
  so keep what is there; the alert has the full command.

**A call that fails after it had begun to answer, and starts again.** When a call to a model fails, OpenCode sends it
again by itself, from the prompt. It does not record what the failed calls cost, but a provider may charge for each
one that had begun to answer.

- You get an Inbox alert, `Job NAME: its calls to MODEL fail and start again`, or one with the agent's ID, when three
  such calls failed in a row in one turn, or fewer that ran for 30 minutes in all. It says how long they ran, the last
  error, and how to end the run. It comes once a day for each job (or agent) and model, in place of the one before.
  History has every case, as `call.failing`.
- The agent that started the run, or else the one whose job it is, gets a notice too, at most once an hour for a job
  and model, and can cancel the run.
- A call that failed before any answer does not count: a rate limit, an outage, a refused connection. For those see
  [When Things Fail](#when-things-fail).
- It needs an OpenCode whose shells get Autocode's values (see [A Host Is Marked "no shell
  values"](#a-host-is-marked-no-shell-values)).

### Where the Money Goes

Most of what a long-lived agent spends is not its answers. Each model step reads the whole conversation again,
and a turn that starts after the provider's cache has expired writes it to the cache again. Autocode shows the
spend three ways: by kind, by Subagents, and by what started the turn.

**By kind.** Each step's dollars are divided among four kinds:

| Kind | What it is |
|---|---|
| cache writes | context written to the provider's prompt cache: new context, and old context whose cache expired |
| cache reads | context read back from the cache, at a fraction of the input price |
| input | new input that is neither read from the cache nor written to it |
| output | the model's answer and its thinking |

- **How a step is divided.** In the proportion of its tokens of each kind times the model's price for that kind,
  as OpenCode's model list has it. The four parts add up to what OpenCode recorded for the step.
- **It is an estimate where a step was priced otherwise:** by a price tier for a large context, or by a cost
  that the provider reported itself. The proportions then follow the list prices.
- **Uncategorized.** A step of a model without prices in OpenCode's list counts in full but has no parts. So do
  the steps from before a session registered, and a compaction's own cost. These dollars show as **Uncategorized**:
  a grey part at the end of the Split bar, and `uncategorized` in `autocode costs AGENT` and `autocode_me status`.
- **Spend from before v1.1.0-rc7** is in the totals and in no split: the numbers here start with that version.

**Subagents.** The steps that ran in a Subagent's session, in dollars and as a share.

**By what started the turn.** Every turn has one cause, and its steps count under it:

| Cause | The turn was started by |
|---|---|
| `wake` | a prompt that carried a wake |
| `message` | a prompt that carried a message, and no wake |
| `owner` | something typed into the session: by you in the TUI, or by another program; also a goal (`/goal`) and each round of it (1.6.7) |
| `compaction` | the notice before a compaction, or `compaction done`; a compaction's own cost counts here too |
| `job` | the result or the failure of a job's run, or the word that it was cancelled or stopped |
| `ask` | an ask that was answered or closed, or an ask sent to the agent to answer |
| `retry` | a retry after a failed turn, or the resume prompt after a cut one |
| `run` | no turn of the agent's session: the steps of its jobs' runs, which count for it |
| `earlier` | no turn either: the steps from before the session registered |
| `warming` | no turn either: OpenCode's cache warming, whose requests between turns keep the session's cache alive |
| `other` | another notice of Autocode's (a lock, a cost warning), or a start that the plugin could not explain |

- **Work that outlives its turn keeps its cause.** A turn that OpenCode starts by itself, when a Subagent's
  result comes or a background command ends, counts under the cause of the turn that started that work. So do a
  Subagent's own steps.
- **A prompt that carries several things** counts by the first of these: the compaction notice, a retry, a wake,
  a message, a job's result, an ask, any other notice.
- **`warming` is spent between the session's turns** (since v1.1.2). OpenCode's `warming` keeps the provider's
  cache of the conversation alive with a request that leaves no message, shortly before the cache would expire.
  Each one reads the whole conversation from the cache. No step record has it, so Autocode takes it from the
  session's totals: what they rise by while no turn runs. Any other request that a plugin makes with the
  session's context between turns counts here too.
  - **It is no activity:** Last Active, the status and the context stay as they are.
  - **Its row shows its requests as turns.** On the Costs tab's Turns table and in `autocode costs AGENT`, the
    Turns of `warming` are its requests, and its Per Turn the dollars a request. They are no turns of the agent:
    the data (`--json`) says `turns: 0` and the requests as `steps`, and the turns of a period stay the agent's.
  - **Each day says it.** The Costs tab's Days table has a Warming column, and so has the spend per day of
    `autocode costs AGENT`.
  - **It counts toward `agent.daily_usd`.** A paused agent's session is still warmed: the pause stops turns, not
    OpenCode's warming. Turn `warming` off in OpenCode's config for a model that must not spend while paused.
  - **Not counted:** warming requests made while the plugin did not run, or before the session registered; and
    a session's title, a small request that OpenCode makes beside the first turn.

**Reload.** The first model step of a turn loads the conversation before anything is done. Its dollars for
cache writes, cache reads and input are the turn's reload. Only a turn that Autocode saw start has one: the turn
in which a session registers has none. A turn that starts while the cache is warm reloads
cheaply; one that starts cold pays for a cache write of the whole context. The reload is added up per cause and
per wake, so you see which turns pay mostly to get started.

**Where it shows:**

- **The Costs tab:** a **Split** bar for each agent, over the period of the **Days** field. Two buttons in an
  agent's row open its numbers over that period, one at a time:
  - **Days** opens the agent's spend by day: each day's spend, turns and steps, its own Split bar, and under
    **Of Which** how much of it was reload, warming, the Subagents' and its job runs'. These four are parts of
    the day's spend, not a division of it: a run's cost may also be reload or its Subagents'. A day from before
    the split was kept shows a dash there.
  - **Turns** opens what started the agent's turns: each cause's turns, spend, share, spend per turn, reload,
    Subagents' part and its own Split bar. A last row, **Not Recorded**, holds what the period spent before
    Autocode began to record what started a turn (version 1.1.0-rc7), so the table adds up to the period's
    spend.
- **`autocode costs`:** the shares by kind and the Subagents' dollars; `autocode costs AGENT` adds the causes and
  each day.
- **The Wakes tab, `autocode wakes` and `autocode_wake action=list`:** each wake's reload in its last 7 days.
- **`autocode_me action=status`:** the agent's own spend today, by kind and by what started the turn.

The numbers start with v1.1.0-rc7. Over a period that reaches back before it, the split covers the part it knows:
the Split bar's tip and `autocode costs AGENT` say how many dollars that is, and how many were spent before it.
Like the total, the split over all time outlives `server.history_days`; the split per day goes with the spend per day.

### Compaction

Each wake reads the whole context again, so a long context costs more per wake. Compaction replaces the older part
of the session with a summary. Autocode starts it between turns, once the context passes `agent.compact_at`.

**The threshold, `agent.compact_at`:**

| Value | Means |
|---|---|
| `50% max 500000` | the default: half of the model's window, but at most 500,000 tokens |
| `90%` | a share of the model's window, with no upper limit |
| `300000` | a number of context tokens, at least 10000 |
| `off` | never compact |

If the model's window is not known, a share counts as its `max`, or as 500,000 tokens.

**Where the window comes from.** OpenCode's list of models says it, and Autocode asks again as each turn starts.
That list can be wrong for a while: for a model of the Claude Agent provider it has said 200,000 tokens where
the model holds 1,000,000. So Autocode does not believe every answer:

- **A window smaller than what a session holds is not taken.** A session cannot hold more than its model's
  window, so a window below the context of this session, or of any other agent's session on the same model on
  this server, is wrong. Autocode keeps the window it knew, or counts the window as not known. What a session
  held on another model, before its model was changed, does not count.
- **Nor a window smaller than what the model has ever taken** (1.6.1). Autocode keeps the largest context that
  each model has taken. Before, the wrong window came back after every compaction, when the session was small
  again: an agent's status said "of the model's 400,000" for a model that had taken 762,626 tokens. Now such a
  window stays out, and the status says that the model's window is not known. History says it once for each
  model and number (`window.disbelieved`): such a model is not in the list of `autocode windows`. If a model's
  window really became smaller, forget what it took with `autocode windows clear MODEL`.
- **One answer does not lower a model's window.** For the model the agent already has, a smaller window is taken
  only when two turn starts in a row say it, at least ten minutes apart. A larger window is taken at once, and so
  is another model's when the agent changes models.
- **A window belongs to its model.** When an agent's model changes, the old model's window is dropped, and the
  new one's is taken when the next turn starts. Until then a share is still of the window the agent had, so the
  change itself starts no compaction. That holds across a restart of the server and a rename of the agent. From
  the agent's first step on the new model, a window that was not said is not known.
- **What this cannot catch:** a wrong window that no session on the model has outgrown, said at two turn starts
  ten minutes apart. To be independent of the window, set the threshold in tokens (`500000`).

**The window as a model's refusals show it.** A threshold above the model's real window never compacts: the
session grows until the provider refuses it. [A Context That Is Too Long](#a-context-that-is-too-long) then mends
it, but with a compaction that gives the agent no notice to save its work, and it would happen again each time.
The window that OpenCode lists cannot settle this (one model listed 400,000 tokens and took 920,800). So since
1.6.0 Autocode learns a model's window from the refusals themselves, and caps the thresholds by it:

- **Learned at once when the refusal states the maximum** ("maximum context length is 400000 tokens"), less the
  output that it says was asked for.
- **Else learned when two refusals agree.** A refusal without a number may have been one very large input, so
  one alone is only remembered. A second one on the same model, in another error state, whose session held about
  as much (within a fifth), teaches the window: the larger of the two. Not when the model is known to have
  taken much more than that: then both were single inputs.
- **What a session holds counts for the model that it grew on.** An agent that moved to another model, by the
  model fallback or by your change, says nothing of what the new model has taken until a step there.
- **The cap is 90% of the learned window.** No agent's `agent.compact_at` on that model is above it, whatever
  the setting says. A lower threshold stays, and `off` stays off. The Agents tab and `autocode_me status` show
  the number that holds, and the compaction notice says that it is the model's learned window.
- **You are told once,** in an Inbox alert: "Model M takes N tokens at most: its agents are compacted at C from
  now on". It says how the window was learned.
- **To see what was learned:** `autocode windows`, or **Model Windows** on the Settings tab, which shows only
  when there is something. Each row has the window, the cap, how it was learned, the largest context the model
  took, and its agents.
- **To forget one that is wrong:** `autocode windows clear MODEL`, or **Forget** in that section. All that
  Autocode knew of the model goes, and it is learned anew at the next refusal. A learned window is also forgotten
  by itself when a session on the model holds more than it. Since 1.6.1 the command also works for a model with
  nothing learned: it forgets the largest context the model took, which keeps a smaller listed window out.
- **It needs the plugin of 1.6.0 on the agents' machines,** which sends the error's text.

**By model.** A provider may charge more per step above some context size for one model only. So the value may
carry thresholds for models after its default:

```sh
autocode settings set agent.compact_at \
  '50% max 500000, */gpt-6.2-*=250000' --agent kaggle:lead
```

- **Each entry is `PATTERN=VALUE`.** The pattern is a model's ID as the Agents tab shows it (`provider/model`),
  with `*` for any run of characters. It must match the whole ID, in the same letter case. The value takes the
  forms of the table above.
- **The first entry that matches the agent's model holds.** With none, or before the agent's model is known, the
  default holds: the part before the first comma.
- **It follows the model.** An agent that changes models is measured against its new model's entry from its next
  turn on.
- **It is still one setting.** The agent's own value, else the first matching rule, else the server's: only the
  entries of the value that wins are looked at. At most 20 entries.
- **What shows** on the Agents tab and in `autocode_me status` is the number of tokens that holds now.

**What happens, in order:**

1. **The agent is told first:** `[autocode] compaction next`, with its context and the threshold. The notice is
   sent as soon as the context passes the threshold. Into a running turn it reads `compaction next, during your
   turn`. An idle agent gets it as a prompt of its own, even when nothing waits for it: for example after your own
   turns in the TUI. Such a prompt comes at most once per `agent.min_interval`. An agent in `error` gets none.
2. **The agent saves its state.** In that turn it brings its work to a stable point and writes down in files what it
   needs: the task, where it is, decisions, open points.
3. **The session is compacted** when that turn ends.
4. **The agent carries on.** Autocode sends `[autocode] compaction done`, with what waited meanwhile. The agent reads
   its notes and goes on with the steps that are left, or ends its turn if none are. `compaction done` comes only
   after a compaction that OpenCode really did.

**A turn that does not end** (1.6.4). Autocode compacts between turns, so a turn that goes on is not compacted by
the steps above. Then:

1. **The agent is told again, three times.** Every 5 steps of its own session after a notice, while the turn still
   runs past the threshold: `[autocode] compaction next, again (1 of 3), during your turn`, then `(2 of 3)` and
   `(3 of 3)`. Each says the context now, and tells the agent to write down its state and end the turn.
2. **Then the session is compacted by force,** 5 steps after the third: in the middle of the turn, at its next
   step. The turn does not end: it goes on from the summary. `[autocode] compaction done, during your turn` tells
   the agent that it was compacted in the middle of its turn, and to read its notes.
3. **Close to the model's window** (within 5% of it) every step counts as five: the notice, its three repeats and
   the forced compaction come at five steps in a row.
4. **Over the window:** a step that the model refuses as too long fails the turn. Autocode then compacts at once
   and retries: see [A Context That Is Too Long](#a-context-that-is-too-long). OpenCode shrinks a compaction
   that is itself too long: it summarises less, and what it leaves out is in no summary.

- A turn that ends before the forced compaction is compacted between turns, as above.
- A context that falls below the threshold again voids the notice and the count.
- If the forced compaction fails, you get the alert "Agent X: its forced compaction failed", with what OpenCode
  said. The agent is told again from its next step, and Autocode tries once more after four more notices.
- The three repeats, the five steps and the 5% are fixed: there is no setting for them.
- A machine whose plugin is older than 1.6.4 gets the repeats; its forced compaction waits for the turn's end.

**A compaction ends when OpenCode says so** (1.6.4). A prompt that you type while a compaction runs goes on in the
same run of OpenCode, with no pause between. Autocode takes the compaction for done as that turn starts: it sends
`compaction done` into the turn, measures its context again, and counts its cost as yours. Through 1.6.3 it
took that whole turn for the compaction, and neither measured nor told the agent anything until the turn ended.

**An agent can ask for one:** `autocode_me action=compact` compacts after the current turn, without the
`compaction next` notice.

**If OpenCode could not do the compaction,** nothing is compacted:

- A compaction that came by the threshold comes again after the next turn that passes it.
- An agent that asked for one gets the notice `[autocode] compaction failed`: "Autocode could not compact this
  session (...). Nothing changed. Ask again with autocode_me action=compact if you still want it."
- A job's run that ended its turn for one gets that notice too, and goes on (see
  [How a Run Ends](#how-a-run-ends)).

History records each step, from `session.compact.noticed` to `session.compact.done` or `session.compact.failed`:
see [History Kinds](#history-kinds).

So agents keep their working state in files, such as a task list, notes or a checkpoint, and not only in the
conversation.

## Jobs and Runs

A job is a saved task for a fresh agent: a prompt, a model, a host and a trigger. Each run of it is a new session on
that host. For as long as the run lasts, the session is an agent, registered under the run's ID: the job's name and
its start minute in UTC, like `daily-report:2026-11-08T17:00`. A further run that starts in the same minute, of a
job with several runs at a time, has `.2`, `.3` and so on at its end, like `daily-report:2026-11-08T17:00.2`. So has
one that takes the place of a cancelled run in the same minute.

### Define a Job

```sh
autocode job set daily-report --host machine-a:myproject:1a2b3c4d --model openai/gpt-5 \
  --prompt "Write the daily report." --trigger 'cron "0 9 * * *"' --to owner --timeout 1h --run-usd 2
```

This job runs every day at 09:00, server time. Its result comes to your Inbox. `machine-a:myproject:1a2b3c4d` is a
host ID: the machine's name, the folder's name and a short code. It stays the same when OpenCode restarts. Copy
yours from the ID column of `autocode hosts`.

| Flag | Meaning | Without it |
|---|---|---|
| `--host HOST` | where it runs: a host ID | required |
| `--model PROVIDER/MODEL` | the model, like `openai/gpt-5` | required |
| `--prompt TEXT` | what the run is told, up to 32,000 characters | required |
| `--trigger TRIGGER` | `every`, `at`, `in` or `cron`, as for wakes: a time that has passed is refused. Or `fire-only`: no schedule, started by you, an agent or an ask. An `at` or `in` job runs once | required |
| `--to TO` | where the result goes: `owner`, an agent ID, a pattern or a list | `owner` |
| `--description TEXT` | a line that agents see in `autocode_me action=jobs` | none |
| `--variant VARIANT` | the model's variant, such as `high`: its effort, how hard it is set to think. One that the model does not offer is refused: see below | the model's default |
| `--agent OPENCODE_AGENT` | the OpenCode agent that the run's session uses. Not an Autocode agent's ID | OpenCode's default |
| `--timeout DURATION` | the run's time limit, from 1m to 7d | `1h` |
| `--run-usd DOLLARS` | the run's cost cap in dollars | no cap |
| `--max-runs N` | how many of the job's runs may work at the same time, from 1 to 50 | `1` |
| `--keep-session` | keep the sessions of the job's runs | a run's session is deleted after the run, a failed run's a day later |

The Jobs tab does the same: **Set a Job**, **Edit**, **Run**, **Delete**. `--max-runs` is **Runs at a Time** in its
form.

- **`autocode job set` replaces the whole job.** A flag that you leave out goes back to its default.
- **Edit on the Jobs tab changes only what you change in the form** (1.6.7). What an agent changed of its job since
  you opened the form stays. Give the form another name, and it sets a new job.
- **The effort is checked when a job is set** (1.6.7), by you or by an agent. OpenCode does not start a turn with an
  effort that the model does not offer. So Autocode asks OpenCode on the job's machine for the model's efforts, and
  refuses another one (`effort_refused`), with the ones it offers. When nobody can say, the job is set, and the
  answer tells you that the effort was not checked, and why: the machine is offline, its plugin is older than
  1.6.7, no list came within 6 seconds, or OpenCode does not list the model. An approval of an agent's job says it
  too. An edit that leaves the model, the effort and the host as they are is never held up by this. `default` is no
  effort of its own: it takes the job's effort away.
- **When a job was last changed, and by whom,** is in its row on the Jobs tab, once you open it.

### Start Runs

- **On schedule:** the trigger starts runs.
- **By you:** `autocode job run NAME`, with `--text "..."` to add to the prompt; or **Run** on the Jobs tab, which
  asks for that text.
- **By an agent:** `autocode_me action=run job=NAME text=...`. Its text is added to the prompt, marked as its own.
  The result comes back to it as a notice, `[autocode] result of run NAME:... ($1.02)`, with what the run cost
  when it ended.
- **By an ask:** an ask routed to `job:<name>` starts a run. The run answers the ask with
  `autocode_message action=answer`, then finishes.

A job has one run at a time, unless it says more with `--max-runs` (up to 50; 20 through 1.7.0). A scheduled run that
falls due while as many are running as the job allows is recorded as `skipped`. A run that somebody asks for meanwhile
is refused (`job_busy`), with the IDs of the running runs and who started each.

- **Each run is its own:** its session, its agent, its time limit, its `--run-usd` cap and its result. An agent
  that starts three runs gets three results; many runs are better started as [a batch](#batches-of-runs).
- **Several runs of one job share its folder.** Autocode keeps their sessions apart, not their files. So say in the
  job's prompt which files are a run's own, for example by the run's ID, which the prompt's last line names; or
  let the runs take a lock (`autocode_lock`) around what they share.
- **A lower `--max-runs` ends nothing.** When more runs are running than the job now allows, they go on, and no
  new one starts until fewer are. To end one, cancel it: see [How a Run Ends](#how-a-run-ends).
- **An agent reads both numbers** since 1.6.2: `autocode_me action=jobs` lists each job with how many runs it may
  have at a time and how many are running, like `build: Builds a lane (runs at a time: 3; running now: 2)`. A
  run that is starting counts as running. The list has nothing else of a job but its name and description:
  `autocode_me action=job_show job=NAME` shows one whole (1.6.7), with every setting and its prompt.
- `autocode job list` and the Jobs tab say how many of such a job's runs are running: `2 of 3 running`.
- **A job with one run at a time starts at most one run a minute,** cancelled ones not counted. A second start in the
  minute of an earlier run is refused (`job_busy`), or skipped for the schedule, also after that run has ended. A
  job with several runs at a time has no such wait.
- Through 1.5.4 every job had one run at a time.

A run whose host is offline waits for it, up to its time limit. An unloaded folder is loaded again as described in
[OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders).

### Batches of Runs

A batch (1.8.0) is a list of texts for one job, up to 1,000. Each text makes one run, which gets it added to the job's
prompt. The next run starts as soon as one ends, and whoever started the batch is told once, at its end, instead of
once for each run.

```
autocode_me  action=run  job=kaggle:lead:build  texts=["Seed 1.", "Seed 2.", "Seed 3."]  at_once=2  batch_usd=20
```

For many texts, or long ones, start it from a file: one text a line, or a JSON list of texts (a file that is one JSON
object, over several lines or with a list of texts in it, is refused). It works in an agent's
shell too, and the texts pass through no model's context:

```sh
autocode batch start kaggle:lead:build --texts seeds.txt --at-once 8 --usd 80 --tell "first 4, every 25%"
```

- **How many work at a time:** `at_once` (`--at-once`), and never more than the job's `max_runs` for all its runs
  together. Of several batches of a job the older one goes first. At most one run a second starts.
- **A ceiling for all its runs:** `batch_usd` in the tool, `--usd` in the CLI. The answer to the start says it:
  `ceiling $80.00`, or `no ceiling` (1.8.1). Autocode stops no run for it: the next one starts only if its
  own cap (`run_usd`) still fits beside what is spent and what the running ones may still spend. So fewer work at once
  near the end. When none works and the next one does not fit, the batch ends. A run is stopped for its own cap only
  when its turn ends, so one that passes it may pass the ceiling too. For a job without `run_usd` runs start while less
  than the ceiling is spent.
- **The notice at the end:** `[autocode] batch b_1a2b3c4d done` (or `cancelled`; `stopped` when it ended early by
  itself), with the sums and a line for each run: its number, ID,
  state and cost, the start of its text, and the first line of its result, or why it failed. The run knows that, and
  puts its outcome into that line.
- **Notices before the end:** `tell` (`--tell`): `first 4` (when four are over), `every 10`, `every 25%`, `failed` (each
  failed run at once), or several with commas.
- **The results whole:** `autocode_me action=batch id=b_... n=12` gives one. `autocode batch save b_... DIR` writes each
  into a file in a folder of the batch's own, like `DIR/b_1a2b3c4d/012-succeeded.md`.
- **It holds itself** after 5 failed runs in a row: nothing new starts, those that work go on, and its starter is told.
  `go_on=true` (`autocode batch set ID --go-on`, **Go On** on the Jobs tab) lets it go on.
- **It waits** while its starter, or the agent that its runs' cost counts for, is paused or at its daily cap; while
  other runs take the job's places; and while the job's folder is not open in OpenCode (after an hour of that its
  starter is told, once). The batch says for what. **Stop All** holds every batch, **Resume All** lets them go on.
- **Change it while it works:** `autocode_me action=batch id=b_...` with `at_once`, `batch_usd` or `tell`, or
  `autocode batch set`. A lower `at_once` stops no run. A job that is set again holds for the runs that start later.
- **Cancel it:** `autocode_me action=cancel id=b_... text=WHY`, `autocode batch cancel ID`, or **Cancel Rest**: what has
  not started never does, and the runs that work go on. With `running=true` (`--running`, **Cancel All**) they are
  cancelled too.
- **It ends early** at its ceiling (`its ceiling of $25.00 has no room for another run of up to $3.00`), when its job is
  deleted, or when its starter is not registered any more: the rest does not start. In the last case you get an alert.
- **Failed runs** of a batch make no alert each: you get one at its end that says how many failed.
- **A run that started a batch** is not over when its turn ends, as long as the batch works. It cannot start one of its
  own job, nor of a job whose run waits for it: each would wait for the other. An agent that waits for a batch does not
  expire.
- **A run that calls `finish` while its batch works** is refused once (`batch_open`, 1.8.3). The refusal says what would
  not start any more, how to wait for the batch, and how to stop it. The next `finish` is taken, unless the run has
  started another batch since. A batch that holds itself is no reason to refuse. A run that is past its cap, or that had
  its last call, is not refused at all.

The Jobs tab lists the batches under the jobs. An agent sees and changes its own; you see all of them.

### How a Run Ends

**A run succeeds** in one of two ways:

- it calls `autocode_me action=finish result="..."`, without `failed`. Its prompt ends by telling it so;
- it ends a turn with nothing left to wait for. Then its last reply is the result. Four things count as something
  to wait for: a Subagent of the run that is still at work in the background, an image that the run started to make,
  and, since 1.6.13, a command of the run that still runs, and a compaction that the run was told of or asked for.
  The run then ends with the reply of a later turn, once they are done.

**A run can say itself that it failed** (1.8.2): `autocode_me action=finish result="WHY" failed=true`, for a run that
could not do its work, like one without access, or whose tool or input is missing. Its prompt tells it so. Work that was
done and found something bad is a success. Through 1.8.1 every `finish` was a success, whatever the result said.

- **The run counts as failed,** also for a batch: in its table, in `tell=failed`, and for its hold after 5 in a row.
- **Its reason** is `it says so: ` and the first line of its result. The result stays whole beside it.
- **Whom the run reports to** gets the whole result in the notice `run X failed`. You get an alert only when it reports
  to you, or when no agent that it reports to is registered: nothing broke.
- **Its session is kept** like that of any failed run (below). Subagents that still work are stopped when its last turn
  ends. A command that it left in the background goes on until the session is deleted, so a run ends it first.
- **In a batch it counts once its last turn is over,** like any run that calls `finish`: its cost is whole then.
- **A run that ends without `finish` is a success,** whatever its last reply says. Autocode does not read the words,
  but those of a run without its tools, see next.
- **Both sides need 1.8.2:** the server, and the plugin on the run's machine.

**A run on a provider without Autocode's tools** (`cursor`, see
[Cursor's models](#cursors-models-and-autocodes-tools)) has no `finish`. Since 1.8.3 its prompt says so: its last
reply is its result, and a run that could not do its work writes a line of its own into that reply:

```text
RUN FAILED: the folder in/kit is not there
```

- **That line ends the run as failed,** just like `failed=true`: the text after the colon is the reason, and the whole
  reply stays as the result.
- **The words are in capitals, with no letter before them in their line.** Markdown, a number or a sign does not matter
  (`**RUN FAILED:**`). A quoted line (`> RUN FAILED: ...`) does not count. Of several such lines the last one counts.
- **What the run is told** of its cost, its time and a compaction names its last reply, not `finish`. Every prompt of
  Autocode's ends with how such a run ends, in place of the word on `help`. So a run that the
  [model fallback](#when-things-fail) moves to such a provider learns it too, and one that comes from there is told that
  it has `finish` now.
- **An ask that goes to such a job (`job:NAME`) is not answered:** the run has no tool for it, and the ask goes to you
  when the run ends. Use a job on another provider for that.

**What a run said last is kept** when it fails (1.6.13), as its result beside the reason, and the agent that started it
gets it with the news: it may be the report of a run that was done and only waited.

**A run that a failed turn ended says why** (1.8.1). Its reason names the error's type, like `its turn failed
(provider.invalid-request); not retried`. What OpenCode and the provider said of it comes with it:

- **The agent that started it** reads it in the notice `run X failed`, after "OpenCode said:", as a quote. It is a
  provider's text: see "What OpenCode said" under A Failed Turn for who gets it.
- **You** read it at the start of the alert "Run X failed", and under the run's reason on the Jobs tab. In the API a
  run has it as `error_message`. `autocode job runs` prints it under its table, a line for each failed run.
- **A batch's line** for such a run has it after the reason, between backticks. A backtick in the text itself is
  shown as an apostrophe, and a `|` as `/`. In an alert about a batch of yours the whole table is a code block, so
  nothing in it becomes a link or a picture.
- **With what the compaction said,** when a run failed because its context was too long, or its reply was blocked,
  and the compaction that should have helped failed too: `... The compaction said: WHY`.
- **A run that failed at its time limit after a failed turn** (`time limit (30m); its last turn failed
  (provider.auth)`) has that turn's text too: its turns were retried until the limit.
- **One alert a failed run.** Through 1.8.0 a second one came, "Agent X: its turn failed", with an advice to retry an
  agent that was gone with its run. A job that reports to you and to an agent (`to: owner,AGENT`) gives you the run's
  alert alone, and the agent its notice.

**A run that waits for a command** (1.6.13). A run may start a long command in the background and end its turn.
OpenCode starts its next turn when the command ends, with what the command wrote.

- A command that ran past its own time limit counts too: OpenCode moves it to the background.
- **`finish` does not wait.** The run is over, and its commands end with its session (after `failed=true` a day later).
  So does everything that still runs when a run is cancelled or passes its cap.
- **A process that is to stay:** detach it from its command (`nohup PROGRAM > out.log 2>&1 &`). OpenCode does not list
  it, and the run does not wait for it.
- **At its time limit** a run that only waits for a command fails, and the reason says so. The command itself runs on
  until the run's session is deleted: a day later, unless you set `agent.run_keep_failed` otherwise.
- **When OpenCode restarts meanwhile,** the command ends with it, and OpenCode says nothing about it. Autocode tells
  the run, with an `[autocode] resume` prompt, that the command is gone. On the server's own machine Autocode also
  starts OpenCode's background service again for it. On another machine the run is told once its folder is used in
  OpenCode there.
- **Do not open a second OpenCode in the folder of such a run** (`opencode serve`, or one with a private server): it
  takes the folder over in Autocode, and the run is told that its command is gone, though it still runs.
- **It takes the Autocode plugin of 1.6.13** on the run's machine. Through 1.6.12 such a run was over with "I wait for
  the tests" as its result, and its command was ended with its session.

**A run knows what it spent as it goes** (1.6.13). Through 1.6.12 it learned that only from `autocode_me
action=status`, and its cap when it was stopped.

- **Its first prompt** names its cap, `run_usd`.
- **While it works,** `[autocode] cost so far` goes into its running turn at 25, 50, 75 and 90% of the cap; without a
  cap at $5, and at each doubling. From 75% on it tells the run to call `finish` before the cap. The cost of its
  Subagents counts. The note starts no turn: a run that is at rest gets it in its next one.
- **Past its cap** the run is told to call `finish` now, in that turn: `finish` still works there, while a turn that
  ends without it fails the run. It is told again at each further quarter of the cap.
- **When you change the job's `run_usd`,** its running runs are told of the new cap too.
- **The last line** of every prompt says it: `This run: $19.59 so far of its $25.00 cap; it is stopped at 23:03 PST.`

**A run knows how long it has** (1.6.14). Through 1.6.13 nothing told it its time limit, and it was cut in the middle of
its work.

- **Its first prompt** names the limit and the hour at which it is stopped.
- **While it works,** `[autocode] time left` goes into its running turn when half and three quarters of the time are
  over.
- **The last call** tells it to start nothing new and to call `finish` with its whole result so far. It comes when a
  tenth of the time is left, at most 30 minutes. A run whose steps are slow gets it earlier, as it reads a note only at
  its next step and `finish` is one more: two of its usual steps before the end, but never before three quarters of the
  time are over.
- **The last call starts a turn** in a run that is at rest, for example while it waits for a command of its own. It also
  ends a wait for messages, and comes while an approval is open. The other notes do none of that.
- **What it is told to do** follows the limit that is nearer, its time or its cap: past its cap, a note about its time
  names the hour only.
- **When you change the job's time limit,** its running runs are told the new one.
- The limit itself is as strict as before: at that hour the run is stopped, and it counts as failed.

**A run and its compaction** (1.6.13). A run gets `[autocode] compaction next` like every agent (see
[Compaction](#compaction)). It saves its state and ends its turn; then its session is compacted,
`[autocode] compaction done` starts its next turn, and it goes on. Through 1.6.12 such a run was over, with "State
saved" as its result. The same holds after `autocode_me action=compact`.

- **A run whose work is done** should call `finish` with its whole result, and its prompts tell it so. The first
  prompt after the turn that it ended for the compaction also gives it back its last reply, so its report is not lost
  with the conversation: `compaction done`, or a retry or a resume that comes first.
- **When no compaction comes after all,** the run gets `[autocode] compaction not needed` and goes on: the threshold was
  raised meanwhile, or the context is below it again. When the compaction fails, it gets `[autocode] compaction
  failed` and goes on.
- **When compactions do not help:** the run's context is past the threshold again within five steps of one, three times
  in a row. Then it works on without them, History shows `session.compact.stopped`, and you get an alert, once while it
  is open: "Job NAME: a run is compacted no more". The threshold is below what the run needs to go on, or its
  compactions fail.
- **A threshold for one job's runs** is a rule for their IDs: `autocode settings set agent.compact_at '90% max
  300000' --match 'JOB:*' --first`. The threshold is where the notices begin: a turn that goes on can get well past
  it before it is compacted.

Then:

1. The result goes to the agent that started the run, else to the job's `--to`. For `owner` that is your Inbox. A
   long result is cut in the message; the whole result stays in the run. See it with `autocode job runs NAME --json`
   or on the Jobs tab.
2. The run's agent is unregistered.
3. Its session is removed, unless the job has `--keep-session`. Nothing in the session survives, so a run writes
   what is worth keeping to files in its folder.

**A run that works on after `finish` is stopped.** A run that calls `finish` is over at once, in the middle of its
turn. That turn is the run's last turn, and it should end right away: the tool's answer tells the model so.

- The last turn gets `agent.run_stop_after` to end, 1 minute by default. Then Autocode interrupts the session, its
  Subagents first. History has `run.stopped`, and the run's destination gets `run ID was stopped`, with what the
  run cost so far. `autocode job runs NAME --json` has the time as `stopped`.
- The session is removed when the stopped turn ends. With `--keep-session` it stays, stopped.
- The run's time limit holds for the last turn too: no session of a run works past the run's start plus its time
  limit.
- A stop is checked. When the turn still runs a minute later, the interrupt is sent again, then after 2, 4, 8
  minutes and so on, at most an hour apart. At the second try you get an Inbox alert, `The session of run ID does
  not stop`. A session that is to be removed anyway is removed when two interrupts did not end its turn. The same
  holds for the stop of a run at its time limit. While the session's host is offline nothing is sent; it goes on
  when the host is back.
- The steps of the last turn count for the run, and Autocode's line stays in the session's system text until the
  turn ends, so the closing reply reads the provider's cache.
- While its last turn runs, the session cannot register itself, and its tools answer that the run has ended.
- Set the time for one job's runs with a rule for their IDs: `autocode settings set agent.run_stop_after 20s --match
  'JOB:*'`. `0` stops the last turn at once. No agent is told when this setting changes: it is read for runs only.

**A run can be cancelled** (1.6.8), also before its session has started: **Cancel Run** on the Jobs tab, or `autocode
job cancel RUN [--text WHY]`. An agent cancels a run that it started, or one of a job that it set, with
`autocode_me action=cancel id=RUN text=WHY`.

- The run ends at once, in the state `cancelled`, and its place in the job is free. A job with one run at a time can
  start the next one in the same minute. The cancelled run has no result.
- It does not count as failed, so there is no alert of a failure. When the run's result goes to you, your Inbox says
  that the run was cancelled, unless you cancelled it yourself.
- Its session is interrupted, its Subagents first, and that stop is checked like the one above. When its machine is
  offline, the interrupt waits until it is back. Then the session is deleted, unless the job has `--keep-session`.
- **When another agent has the session by then, it goes on.** That is so after the run's own agent was unregistered
  and the session registered under another ID. Nothing in it is stopped or deleted, and the answer names that
  agent. So cancel such a run: at its time limit the turn in that session is interrupted.
- A session whose run was unregistered while it worked, and that is nobody's, is stopped but not deleted.
- The one that waits for the result gets `run ID was cancelled`, with who did it, why, and what the run cost. Who
  cancelled it is not told. The list of runs has who and why as the reason.
- An ask that the run was to answer goes to you.
- Runs that the cancelled run had started go on. Cancel them too if they are not wanted.
- **When you delete the session of a run in OpenCode while it works, the run is cancelled as well.** The reason is `its
  session was deleted in OpenCode`. Through 1.6.7 such a run counted as running until its time limit, and then
  failed with an alert.

**What you type into a run's session while it works is part of the run.** The run ends with the turn that answers you,
unless something of it still works in the background, and that answer is its result. What you type after `finish`,
while the run's last turn still runs, goes into that turn and is stopped with it: type it again then.

**A kept session is yours once you type there after the run's end.** The session of a failed run is kept for a day, and
a job with `--keep-session` keeps every session.

- **Until then, what begins there by itself is the run's work going on:** for example when a command that the run left
  in the background ends, or when a Subagent's result comes. Autocode stops such a turn at once, and History has
  `run.stopped` with `why: after its end`.
- **From your first prompt on, Autocode stops nothing there any more** (1.6.9), also not the turns that begin by
  themselves later, such as with the result of a Subagent that you had it start. Nor is the session deleted after its
  day. A goal that you set (`/goal`) counts as a prompt. A compaction that you ask for is left alone as well, but only
  a prompt makes the session yours. `autocode job runs NAME --json` has the time as `taken`. Through 1.6.8 the turns
  that began by themselves were stopped all the same.
- A session that you register as an agent is that agent's from then on.

**A run fails** in one of five ways:

| Cause | What happens |
|---|---|
| it passes its time limit | its running turn is interrupted, and so are its Subagents; the stop is checked, as above. When it only waited for a command of its own, or for its compaction, the reason says so |
| it passes `run_usd` | it fails when the turn that passed the cap ends |
| its session cannot start | for example, its host stayed offline for the whole time limit |
| its turn fails and is not retried, or the retries ran out | see [When Things Fail](#when-things-fail) |
| it says so itself: `finish` with `failed=true`, or a line `RUN FAILED: WHY` where it has no `finish` | since 1.8.2 and 1.8.3, see above. You are alerted only when it reports to you |

After a failure:

1. You get an Inbox alert that says why and names the session. A destination other than the owner is told too. (For a
   run that says itself that it failed, only those it reports to are told.)
2. The run's agent is unregistered.
3. Its session is **kept for a day**, so that you can look at it. Open it in OpenCode on that host's folder: its title
   is the run's ID. The alert says until when it is kept.
4. After that day Autocode deletes the session. To delete it before, use **Delete Session** on the Jobs tab, or
   `autocode job delete-session RUN`.

**How long a failed run's session is kept** is `agent.run_keep_failed`, `1d` by default (1.6.7; before, the session
stayed until you deleted it):

- `0` deletes it at once. `forever` keeps it until you delete it.
- Set it for one job's runs with a rule for their IDs: `autocode settings set agent.run_keep_failed 3d --match
  'JOB:*'`. It is read when the run fails, so a change holds for the runs that fail after it.
- **To keep one session for good, type into it.** A session that somebody types into, or asks a compaction of, or
  registers as an agent, is not deleted. Right before Autocode deletes a session, its plugin looks into it once more:
  when somebody typed a prompt, a `/goal` or a `!` command there, also while the run still worked, or when the
  session changed after the last thing that the server heard of it, it stays. So does one when somebody typed into
  the session of one of its Subagents after the run's end. What cannot be read stays too, and so does a session with
  a message that the plugin cannot tell to be the run's own.
- A job with `--keep-session` keeps the sessions of its failed runs too. Autocode never deletes those. Delete them
  within `server.history_days`: after that the run's record is gone, and the session can only be deleted in
  OpenCode. The command also deletes the session that such a job kept after a run that succeeded; the Jobs tab has
  the button for failed runs only.
- While the session's machine is offline, the deletion waits for it. It also waits while the plugin there is older
  than 1.6.7: that one would delete the session without asking OpenCode first.
- On a host that is marked "no shell values" the plugin cannot look into the session, so it stays (see
  [A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values)). Autocode tries again every hour.
- When you delete a job while one of its runs works, that run goes by what the job said when the run started.
- **At the upgrade to 1.6.7** the sessions of runs that failed more than a day before are deleted, for the jobs that
  delete their sessions. For a job that is gone, its other runs decide: the session goes when theirs were deleted. To
  keep one, type into it before you update.

### Whom a Run's Cost Counts For

Each run's spend is counted once, in one row of the Costs tab and of `autocode costs`. So the totals there add up to
what was spent. Which row is decided when the run starts:

| The run | Its cost counts for |
|---|---|
| of a job that an agent set | that agent, whoever started the run; scheduled runs too |
| started by an agent | that agent |
| started by another run | whoever pays for that run, up the chain to the first agent |
| started by an ask (`job:<name>`) | the agent that asked |
| started by you or by a schedule | the job's own row, `job:<name>` |

- **The paying agent's numbers.** Its runs count toward its Today, Daily Cap, Last 7 Days and Total, and toward its
  `agent.daily_usd`.
- **Past the cap.** The agent is warned and paused as usual, once no turn of its own runs. The run itself continues
  until its own `run_usd` or time limit.
- **How much was runs.** The tooltip on an agent's Today and Total says how much of it was its runs'. So do
  `autocode_me action=status` and `autocode costs AGENT`.
- **One run's cost** is on the Jobs tab and in `autocode job runs`. `run_usd` caps it.
- **An agent reads its runs' costs** in two places:
  - **The result notice** says what the run cost when it ended; a failed run's notice says it in its text. A plus
    after the figure, `($1.02+)`, says that the run ended inside its last step: it called `finish`, and that
    step, which read the context and wrote the result, is counted when it ends. The whole is in the list below a
    moment later. A run that ends idle, its last reply the result, has no plus.
  - **`autocode_me action=status` lists the agent's runs of today: each one's state, what it spent today, its
    whole cost when that is more, and its model and effort.** `autocode me --json` has them as
    `cost.runs_today`, with `today_usd` and `cost` for each. Listed are the runs that spent something today,
    started or ended today, or still work: first the ones that work, then the others, each newest first, 200 at
    most. Up to that number the `today_usd` add up to `runs_today_usd`. An agent sees only the runs whose cost
    counts for it. The status itself shows every run that works, up to 50, and the newest of the others while
    there are fewer than 12 lines.
  - **The runs that it started of another agent's job** are not in that list, since their cost counts for that
    agent. The status names the ones that work, by their IDs (1.6.8; `runs_started` in `autocode me --json`).
  - **A run that still works says its cap too** (`run_usd` in the list): what it spent so far, of how much.
    The cap is the job's as it is now. A run past it is stopped when a turn of it ends.
  - **Inside a run, the same status says what the run spent so far and its cap** (`cost.run`), and when it is
    stopped (`ends_at`, 1.6.14). A run's steps count for the agent that pays, so the run's own spend shows none of them.
- IDs that start with `job:` are reserved for the jobs' rows.

### Jobs That Agents Set

An agent can set jobs of its own:

```
autocode_me  action=job_set  job=digest  model=openai/gpt-5  trigger='cron "0 9 * * 1-5"'  run_usd=2
             prompt="Write the digest of incoming/ into digest.md."
autocode_me  action=run  job=digest
autocode_me  action=job_delete  job=digest
```

For a new job, `job_set` takes `job`, `model`, `prompt`, `trigger` and `run_usd`, all required. Optional: `host`,
`to`, `timeout`, `variant`, `opencode_agent`, `keep_session`, `max_runs`, `description`.

- **Its name** becomes `<agent>:<name>`, like `kaggle:lead:digest`. So your settings rules for that ID pattern apply
  to its runs. `run` finds it by either name.
- **Defaults.** The host is the agent's own folder. Results go to the agent.
- **Your approval.** The `agent.job_mode` setting decides, per agent or pattern:
  - `ask`, the default: an approval lands in your Inbox, with the whole definition and prompt. The job exists only
    once you approve it.
  - `allow`: the job is set at once.
  - `deny`: the job is refused.
- **Meanwhile** the agent goes on with its work: a proposed job does not make it `waiting`. It is told by a notice,
  `[autocode] approval "Job kaggle:lead:digest" approved`. A new proposal of the same job takes the place of the open
  one and has what that one proposed too (1.6.7), so two changes in a row do not lose the first; the later word
  counts. When both together change nothing, the open approval is closed.
- **Who set it.** The job records its creator: **Set By** on the Jobs tab, SET BY in `autocode job list`. All its
  runs count for the creator.
- **Deleting.** `job_delete` deletes one of the agent's own jobs, and takes back what the agent had proposed for it.
  All of them go when the creator unregisters. You can edit or delete them like any job.

**An agent reads a job whole** (1.6.7): `autocode_me action=job_show job=NAME` shows every setting under the name that
`job_set` has for it, the prompt, the next and the last run, what its runs spent today, who set the job, and when and
by whom it was last changed. It works for every job on the agent's server, yours too: an agent may run each of them.
`autocode me --json` in an agent's shell has the agent's own jobs as `jobs`, each whole. Before 1.6.7 an agent could
read no more than the short list.

**`job_set` on a job that exists changes only the settings that are given** (1.6.7); the others stay as they are. The
answer names each change, like `max_runs: 14, now 12`.

- `variant=default` takes the effort away, and `opencode_agent=default` the OpenCode agent. An empty text counts as
  not given.
- A trigger that is not given, or is the one the job has, keeps its next run.
- When nothing differs, nothing is stored, and you are not asked.
- **With `ask`** the job stays as it is until you approve. The approval shows the whole definition as it would be,
  and each line that changes says what the job has now. Once approved, only the settings that were to change are put
  on the job, so an edit of yours in between stays. (An approval that an agent of 1.6.6 asked for is put on the job
  whole, as before.)
- Before 1.6.7 `job_set` replaced the whole job, and a setting that was left out went back to its default without a
  word.

**When you change or delete an agent's job, the agent is told** (1.6.7): a notice, `your job NAME changed`, with each
setting, its value before and its value now, or `your job NAME was deleted`. An agent that is active gets it at once.
One that is not is not woken: its next turn has it, several edits in one notice.

**An agent does not overwrite an edit of yours that it has not seen** (1.6.7). When its `job_set` would give a setting
that you changed another value, the call is refused (`job_changed`), with what you set and what the agent gave.
Nothing is changed then. The agent has seen the edit from there on: the same call again is taken, once the agent
could have read the refusal. Reading the job with `job_show` counts as seen too; the notice alone does not. In the
same way, a job that you deleted is not set again without the agent being told first. When the agent deletes its job
and sets it anew, what you had changed and it had not seen is refused once too. This holds with `allow`. With `ask`
you decide on the approval. One of a job that you had deleted says so. One of a job that the agent had deleted lists
what you had changed of it before, when the agent had not seen that.

## Injected Prompts

An injected prompt is a prompt that Autocode types into a session. Each one starts with a header line that names its
source and reason: `[autocode] ...`. So a session can always tell that the owner is not speaking. It ends with a
status line.

```
[autocode] wake "tick", 1 message

Wake "tick" (every 30m; next 2026-11-03 09:30 PST):
Check the queue and act on it.
Its check said:
> 3 new files

Message m_123 from agent kaggle:worker-1, subject "results":
> Done: 0.91.

Server time 2026-11-03 09:00 PST. Context: 61,000 tokens, 61% of agent.compact_at (100,000). Cost today: $3.10 (no daily cap). "autocode_me action=help" for more info.
```

| Part | What it holds |
|---|---|
| Header | the reasons. Into a running turn it ends with `, during your turn` |
| Wakes | what kind each wake is and when it runs next, then its text. `Added by ...:` carries the extra text of a fired wake. `Its check said:` carries the check's output, with its time when it waited, or those of several runs |
| Messages | `Message <id> from agent X, subject "...":`, or `from the owner`, then the text |
| Status line | the server's time in its zone; the agent's context and its share of `agent.compact_at`, once a step has reported one; today's spend, and the daily cap where the agent has one; for a job's run, what the run spent so far and its own cap (since 1.6.13), and when it is stopped (since 1.6.14). So an agent need not call `autocode_me action=status` to learn them. It ends with how an agent gets help: `"autocode_me action=help" for more info.` |

Headers you will see:

| Header | Sent when |
|---|---|
| `[autocode] wake "NAME"` | a wake fell due. `fired by the owner` or `fired by AGENT` is added to a fired one |
| `[autocode] 1 message` | a message arrived |
| `[autocode] retry 3` | the last turn failed, and this is the third retry |
| `[autocode] resume` | the last turn was cut by an OpenCode restart |
| `[autocode] lock "gpu:0" granted` | a queued lock is now the agent's |
| `[autocode] cost warning` | the agent reached `agent.cap_warn` of its daily cap |
| `[autocode] your settings changed` | a setting that holds for the agent changed: you changed it, or a rename brought the agent under other rules |
| `[autocode] your model changed` | you changed the agent's model to another one |
| `[autocode] compaction next` | the session will be compacted when this turn ends |
| `[autocode] compaction next, again (1 of 3)` | the turn went on past the threshold: told again; after the third, the session is compacted in the middle of the turn (1.6.4) |
| `[autocode] compaction done` | the session was compacted |
| `[autocode] compaction failed` | a compaction that the agent asked for, or that a job's run ended its turn for, could not be done |
| `[autocode] compaction not needed` | a job's run ended its turn for a compaction that does not come after all (1.6.13) |
| `[autocode] cost so far, during your turn` | a job's run passed 25, 50, 75 or 90% of its cap, or the cap; without a cap $5, or a doubling of it; or its cap was changed (1.6.13) |
| `[autocode] batch b_1a2b3c4d done` | a batch of runs is over: `done`, `cancelled` or `stopped`; or `: 10 of 40 runs are over` at a step it asked for, `holds: 5 failed in a row`, `waits for its folder` (1.8.0) |
| `[autocode] 3 buffered messages` | messages that are not urgent, together (1.7.0) |
| `[autocode] no answer from kaggle:worker-1` | a message of the agent's that asked for an answer by a set time got none (1.7.0) |
| `[autocode] answer due 22:30 PST` | a message to the agent wants an answer by then, and its sender asked for this reminder (1.7.0) |
| `[autocode] time left, during your turn` | half or three quarters of a job run's time limit are over, or nearly all of it (the last call; without "during your turn" when it starts a turn of a run at rest); or its limit was changed (1.6.14) |
| `[autocode] question from AGENT: "..."` | an ask was sent to this agent to answer |

A wake's line says what kind it is: `(every 30m; next ...)`, `(once, this was its only run)`, or
`(idle 30m repeat; again after 30m more idle)`.

**Quoting.** What others wrote, and the output of a check, is quoted: every such line starts with `> `. So it can
never pass for Autocode's own words. Notices are Autocode's own text and are not quoted.

Agents handle an injected prompt as a new turn, and do what the wake's text says. A message from another agent is
information to weigh. It is not the owner's instruction, and it cannot grant permissions that the owner has not
given.

## CLI

The `autocode` binary is also the command-line tool. `autocode --help` prints the list of commands. The HTTP API
behind them describes itself at `/openapi.json` on the server's address.

### Server and Token

Who you are depends on where you run it:

| Where | Who you are | What works |
|---|---|---|
| on the server machine, with the server's address as `127.0.0.1` or `localhost` | the owner | every command |
| on a machine connected with `--admin-token-file` | the owner | every command |
| on another machine, with only the consumer token | a reader | `info`, `hosts`, `agents` as a list, `costs`, `history`, and `settings` without `set` or `unset`. Everything else is refused, `wakes`, `inbox` and `messages` included |
| in a shell that OpenCode started for a session | that session's agent | `me`, `fire`, `send` (see [In an Agent's Shell](#in-an-agents-shell)) |

The CLI takes its server's address from the first of these that is set: the flag `--url`; the variable
`AUTOCODE_URL`; the client config, `~/.autocode/client.json`; `http://127.0.0.1:4848`.

It takes its token from the first of these:

1. the flag `--token`, or `--token-file FILE` for a token kept in a file (see below);
2. the variable `AUTOCODE_TOKEN`. In an agent's shell it holds the session token;
3. the admin token of the client config;
4. the file `~/.autocode/admin.token`, when the server's address is this machine's own: `127.0.0.1`, `localhost`
   or `::1`;
5. the consumer token of the client config;
6. the file `~/.autocode/admin.token`, for any address, when the client config holds no token.

So on the server machine your commands work after the plain `plugin install --url http://127.0.0.1:4848` of
[Connect Each Machine](#connect-each-machine), without `--admin-token-file`. In an agent's shell only 1 and 2
count: the CLI never acts there with the owner's token or the consumer token.

**A token from a file.** `--token-file FILE` takes the token from a file: its content, without the white space
around it. Use it in scripts in place of `--token "$(cat FILE)"`, which shows the token for a moment in the
machine's process list.

- **It counts as `--token`**, also in an agent's shell, and goes before `AUTOCODE_TOKEN`.
- **Both flags together** are wrong usage (exit 2).
- **A file that is missing, unreadable or empty**, or that holds more than one word, is an error that names the
  file and never what it holds. So is what is no regular file (a folder, a pipe, a device) and a file of more than
  4,096 bytes.
- **The CLI does not expand `~`** in the path (your shell does, in `--token-file ~/x` but not in
  `--token-file=~/x`), and it does not check the file's mode: keep it readable by you only (`chmod 600`).

With an expected server ID, the CLI checks the server's ID before it sends a token. The expected ID is `--server-id`,
else `AUTOCODE_SERVER_ID`, else the `server_id` of the client config when the address is the client config's too.

### Commands

In this table, CAPITALS stand for a value you supply, and `[...]` marks an optional part. The groups and the words
are those of `autocode --help`.

**Flags Everywhere, and the Environment**

A command refuses an option that it does not know, says which one was probably meant, and does nothing (1.8.1): `unknown
option --batch-usd (autocode batch start): did you mean --usd?`, exit code 2. Through 1.8.0 it ignored the option
without a word. The same holds for a word too many (`autocode stop-all kaggle:*`), and for an option in the place of
another one's value (`--description --run-usd 5`).

- A text for an agent that has an option in it goes in quotes. After a lone `--` everything is a word, also one that
  begins with dashes: `autocode send TO -- "--usd is the option"`. A value like that is given as `--text=--usd`.
- `--help` or `-h` after a command prints the help and does nothing else. In a message's text they are words.
- `serve`, `install`, `uninstall` and `plugin` take only the options in their rows below, not the flags of this table.

| Flag | Variable | Meaning |
|---|---|---|
| `--json` | | print the data as JSON, not as a table |
| `--url URL` | `AUTOCODE_URL` | the server's address |
| `--token TOKEN` | `AUTOCODE_TOKEN` | the token to use |
| `--token-file FILE` | | the token to use, read from a file |
| `--server-id ID` | `AUTOCODE_SERVER_ID` | refuse a server that has another ID |
| | `AUTOCODE_HOME` | the Autocode home, in place of `~/.autocode` |
| | `AUTOCODE_CONFIG` | the client config file, in place of `client.json` in the home |

Autocode takes its settings from these flags, from these variables in the environment it is started with, and from
the client config. It reads no `.env` file and no `bunfig.toml` from the folder it is run in.

| Command | Does |
|---|---|
| **Set Up** | |
| `autocode serve [--id ID] [--listen ADDRESSES] [--data DIR]` | run the server in the foreground |
| `autocode install [--id ID] [--listen ADDRESSES] [--data DIR]` | install the server as a systemd user service and start it, or update it (see [Install the Server](#install-the-server)) |
| `autocode uninstall` | remove the service. The binary and the data stay |
| `autocode plugin install --url URL --consumer-token-file FILE [--admin-token-file FILE] [--server-id ID] [--opencode-config-dir DIR] [--yes]` | connect this machine's OpenCode: the plugin, the client config and the binary (see [Connect Each Machine](#connect-each-machine)) |
| `autocode plugin uninstall [--opencode-config-dir DIR] [--yes]` | remove the plugin. The client config stays. With many folders open it asks first, as `plugin install` does |
| `autocode version` | this binary's version. Also `--version` and `-v` |
| `autocode help` | the list of commands. Also `--help` and `-h` |
| **Look** | |
| `autocode info` | the server's ID and version, and the oldest OpenCode it works with |
| `autocode hosts` | hosts: ID, machine, folder, online, OpenCode process, shell values, OpenCode version, plugin version, last seen |
| `autocode agents [PATTERN]` | agents: ID, status ("paused (a turn runs)" for a paused agent whose turn still runs), machine, spend today, context as a share of the threshold, last activity, description; under the table, each agent in `error` with the error's type, since when, and what OpenCode said. `--json` has `busy` for each agent: a turn runs now |
| `autocode costs [--match PATTERN] [--days N]` | every agent's spend today and in total, cap and what is left, context and threshold, its shares by kind (`WRITE`, `READ`, `IN`, `OUT`) and its Subagents' dollars, with a totals row. Unregistered agents too. `--days N` makes the totals and the shares cover the last N days |
| `autocode costs AGENT [--days N]` | one agent's spend, cap and context; its spend by kind, its Subagents' part and its reload; its spend by what started the turn; and each day with its kinds, its Subagents' part and its cache warming. `--days N`: the split and the causes over the last N days, not all time (see [Where the Money Goes](#where-the-money-goes)) |
| `autocode costs account AGENT` | count what the agent's session spent before it was first registered. For an agent that registered before v1.1.0-rc3; a later registration does it by itself (see [Spend and the Daily Cap](#spend-and-the-daily-cap)) |
| **Agents** | |
| `autocode agents register AGENT --session SESSION [--description TEXT] [--force]` | give a session an agent ID. `--force` takes the ID from a session that still exists |
| `autocode agents rm AGENT` | unregister an agent. Its history stays |
| `autocode agents rename AGENT NEW-ID` | rename an agent in place: see [Renaming an Agent](#renaming-an-agent) |
| `autocode pause AGENT` | send the agent no new prompts. Its wakes and messages wait. It interrupts nothing: a running turn goes on, and so do its Subagents |
| `autocode resume AGENT` | end a pause. What waited is delivered |
| `autocode retry AGENT` | retry an agent in `error` now |
| `autocode model AGENT [MODEL] [--effort EFFORT]` | set an agent's model, its effort, or both, in its OpenCode session; with neither, print them as they are. `MODEL` is `provider/model`; `--effort ""` is none. It answers once the agent's machine has set it: see [Changing an Agent's Model](#changing-an-agents-model) |
| `autocode fallback` | the model fallback's table: which model takes a model's place when it keeps failing, and each model's state (see [A Model That Keeps Failing](#a-model-that-keeps-failing)) |
| `autocode fallback set MODEL SUBSTITUTE [--shift N] [--effort EFFORT]` | set a row. `--shift`: the effort moves -2, -1, 0, +1 or +2 steps; `--effort`: what an agent without an effort gets |
| `autocode fallback set MODEL SUBSTITUTE --always EFFORT` | set a row whose substitute runs with that effort for every agent, whatever effort it had; not with `--shift` or `--effort` |
| `autocode fallback rm MODEL` | remove a model's row |
| `autocode fallback down MODEL`, `autocode fallback up MODEL` | mark a model down or up by hand; the model needs a row |
| `autocode fallback defaults [--yes]` | propose a row for each model that an agent runs on and that has none, from the models OpenCode offers on the agents' machines; `--yes` writes them |
| `autocode windows` | the models' windows as Autocode learned them from refusals: the window, the cap it puts on `agent.compact_at`, how it was learned, the largest context the model took, its agents |
| `autocode windows clear MODEL` | forget what was learned of a model's window, and the largest context it took |
| `autocode stop-all` | pause every agent and interrupt every running turn, Subagents' too |
| `autocode resume-all` | end the pauses that `stop-all` made. Agents that you paused yourself stay paused |
| **Wakes** | |
| `autocode wakes [AGENT]` | every wake, or one agent's: agent, name, trigger, next, check, turns, cost and reload in the last 7 days, last set, text |
| `autocode wake set AGENT NAME --trigger TRIGGER --text TEXT [--check COMMAND] [--check-timeout DURATION]` | set or replace a wake. `--check-timeout`: the check's own time limit, at most `agent.check_timeout_max` |
| `autocode wake cancel AGENT NAME` | remove a wake |
| `autocode fire AGENT WAKE [--text TEXT]` | deliver a wake now. It skips its check. The prompt says that the owner fired it |
| **Messages and Inbox** | |
| `autocode send TO TEXT... [--subject SUBJECT] [--reply-to ID] [--buffer] [--answer-by TIME [--remind]] [--replaces ID]` | send a message as the owner. `TO`: an agent ID, a pattern or a comma list. `--buffer`: not urgent, it comes with others. `--answer-by 22:30` (or `40m`): you get an alert without an answer by then |
| `autocode messages [--from PATTERN] [--to PATTERN]` | the newest 200 messages, with their state. The flags keep matching senders and recipients |
| `autocode messages read ID` | one message, whole. Its state does not change |
| `autocode messages close ID [--text WHY]` | takes back a message that you sent, while it waits, or stops waiting for its answer |
| `autocode inbox [--all] [--match PATTERN]` | the open Inbox items. `--all`: closed ones too. `--match`: those of matching agents, and the asks sent to them. TO says whom an ask went to |
| `autocode answer ID TEXT...` | answer an Inbox item: a message, a question, a permission or an approval. `TEXT` is described below |
| `autocode inbox close ID` | close a message, an alert or an ask, without an answer |
| `autocode inbox close --all [--match PATTERN]` | close every open message and alert, or those of matching agents. Asks stay open. An empty pattern is refused |
| **Locks** | |
| `autocode locks [PATTERN]` | every lock: capacity, holders, when each hold runs out, the queue |
| `autocode locks release NAME AGENT` | end an agent's hold, or its place in the queue |
| **Jobs** | |
| `autocode job set NAME --host HOST --model PROVIDER/MODEL --prompt TEXT --trigger TRIGGER [OPTIONS]` | set or replace a job. `OPTIONS` are the other flags of [Define a Job](#define-a-job) |
| `autocode job list` | the jobs: name, where, model, trigger, next run, last run, who set it |
| `autocode job run NAME [--text TEXT]` | start a run now |
| `autocode job cancel RUN [--text WHY]` | end a run now, with no result (1.6.8) |
| `autocode batch start JOB --texts FILE [--at-once N] [--usd DOLLARS] [--tell STEPS]` | start a [batch of runs](#batches-of-runs) (1.8.0): a run for each text of FILE (one a line, or a JSON list; `-`: from a pipe) |
| `autocode batch list [--job JOB]` | the batches: state, runs, cost |
| `autocode batch show ID` | one batch, with a line for each run |
| `autocode batch set ID [--at-once N] [--usd DOLLARS] [--tell STEPS] [--go-on]` | change one that works (`off`: no limit of its own); `--go-on`: one that holds goes on |
| `autocode batch cancel ID [--text WHY] [--running]` | what has not started never does; with `--running` the runs that work are cancelled too |
| `autocode batch save ID DIR` | write each result into a file in `DIR/ID` |
| `autocode job runs [NAME]` | the runs: ID, who started each, state, start, the model it started with (its effort in parentheses), cost, and the result or the reason of a failure |
| `autocode job delete NAME` | delete a job. The history of its runs stays |
| `autocode job delete-session RUN` | delete the session that an ended run left |
| **Settings and History** | |
| `autocode settings` | every setting with its value and where it comes from, the pattern rules, and the agents' own values |
| `autocode settings --agent AGENT` | the values one agent gets, and from where |
| `autocode settings set KEY VALUE [--agent AGENT \| --match PATTERN]` | set a value: a `server.` setting on the server; an `agent.` setting for all agents, for one agent, or for the agents a pattern matches |
| `autocode settings unset KEY [--agent AGENT \| --match PATTERN]` | clear a value |
| `autocode settings set KEY VALUE --match PATTERN [--first \| --before OTHER]` | set a value in a pattern's rule and put that rule in its place (see [Two Groups](#two-groups)) |
| `autocode settings move PATTERN --first \| --last \| --before OTHER` | move a pattern's rule |
| `autocode history [--agent AGENT] [--kind KIND] [--since TIME] [--until TIME] [--limit N]` | what happened, newest first (see [History Kinds](#history-kinds)) |
| `autocode hosts rm HOST` | remove an offline host's row now. Refused while the host is online, or while an agent, a job or a run needs it. The others go by themselves: see [What the Database Keeps](#what-the-database-keeps) |
| `autocode links` | the links to other servers: server, URL, state (`unused`, `ok`, `failing`), last contact, the messages that wait for it, the next try and the last error |
| `autocode link add SERVER --link-url URL --link-token-file FILE` | link this server to `SERVER`, which answers at `URL`. `FILE` holds the token that both servers share: when it is not there, the command makes it (mode 0600) with a new token. Then copy the file to the other server and run `link add` there, with this server's ID and URL. Again for a linked server: its URL and token are replaced. See [Links to Other Servers](#links-to-other-servers) |
| `autocode link remove SERVER` | end a link. The messages that wait for that server are dropped, and each sender is told |
| **Tokens** | |
| `autocode token rotate AGENT` | replace an agent's session token |
| `autocode token rotate --admin` | replace the admin token. The new one is saved on the server, in `admin.token`, never printed |
| `autocode token rotate --consumer` | replace the consumer token, in `consumer.token`. Every session token stops working too |

What `answer` takes as `TEXT`: for a message, your reply; for a question, an option's name or your own words; for a
permission, `once`, `always` or `reject: why`; for an approval, `approve` or `reject`, then an option and a note,
like `approve tonight: after 22:00`.

For `history`: `TIME` looks like `2026-10-28T12:00:00Z`. `--limit` is from 1 to 1000; without it, 100. `--kind` takes
one kind, or a group such as `wake.*`.

`token rotate` takes an agent or one flag, never two of them: see [Replace a Leaked Token](#replace-a-leaked-token).

### Exit Codes

Every command ends with one of four exit codes: 0, done; 1, refused or failed, with `refused (CODE): reason` (see
[Error Codes](#error-codes)); 2, wrong usage; 3, the server cannot be reached.

### In an Agent's Shell

A shell that OpenCode started for a session is an agent's shell, whether the session is registered or not. There the
CLI acts as that session's agent. It never uses the owner's token or the consumer token.

- It has `me`, `fire` and `send`: see [Shell Values and Scripts](#shell-values-and-scripts).
- The machine's set-up commands also work: `info`, `serve`, `install`, `uninstall`, `plugin`.
- Every other command is refused, unless you pass a token with `--token` or `--token-file`.
- **`!` commands.** A command that you type yourself in that session's TUI, after a `!`, runs in the same kind of
  shell once the session has run a shell. There you act as the agent too.

### History Kinds

History records each event with a kind. `autocode history --kind KIND` and the Kind list of the History tab filter
by one kind, or by a group such as `wake.*`.

| Kind | Recorded when |
|---|---|
| `server.started`, `settings.changed` | the server started; a setting changed |
| `host.online`, `host.offline` | a host connected; the server stopped hearing from it |
| `host.removed` | a host's row was removed: by `expired` (offline for `server.host_expire_after`) or by `owner` (`autocode hosts rm`). The data has its machine, its folder and when it was last heard from |
| `host.load`, `host.load_failed` | the server loaded an unloaded folder again; it could not |
| `opencode.restarted` | the server started a background service that was gone |
| `session.token`, `session.deleted` | a new session token was made; a session was deleted in OpenCode |
| `session.moved`, `session.claim_refused` | a session went to another host (the data: the host before, and what reported it); a host on another machine reported a session, or its deletion, and that did not count (the data: the holder, and what was reported). See [A Session Exists on Two Machines](#a-session-exists-on-two-machines) |
| `token.rotated` | a token was replaced: an agent's, the admin token or the consumer token |
| `agent.registered`, `agent.moved` | a session registered an ID; an ID moved to another session |
| `agent.refused` | a registration was refused: `id_taken` or `session_has_id` |
| `agent.changed` | an agent's description changed |
| `agent.renamed` | an agent was renamed in place. The data has its old ID (`from`), its new one (`to`) and who did it (`by`: `owner` or `self`) |
| `agent.model` | an agent's model or effort became another than the last one known (`model`, `effort`, `was_model`, `was_effort`); when it was set from outside the session, the data also has `by` (`owner`: you set it, see [Changing an Agent's Model](#changing-an-agents-model); `recovery`: Autocode did, because the effort was no longer offered, with the `error`, or set that effort back once the model offered it again, with `back`; `fallback`: Autocode moved the agent to its model's substitute, with its `home` model and the `error`, or back to its own model, with `back`); or, for a session of the `claude-agent` provider, the model that answered became another or is not the one asked for (`answered`, `requested`, `was_answered`) |
| `agent.automations` | the plugin paused OpenCode automations of an agent's session: at its registration (`why` is `registration`) or when the agent was paused (`pause`). The data lists them (`automations`: each `id` and `name`) |
| `agent.unregistered`, `agent.expired` | an agent was unregistered (`by`: `self`, `owner`, `expired`, or `autocode` for a run that has ended); `agent.expire_after` passed, and the agent was unregistered |
| `agent.paused`, `agent.resumed` | an agent was paused; its pause was ended. The data says by whom |
| `stop_all`, `resume_all` | Stop All and Resume All |
| `agent.error`, `agent.recovered` | a turn failed and the agent went into `error` (`error`: its type; `message`: what OpenCode said, for the admin token); a turn succeeded again |
| `turn.ended` | a turn ended: succeeded, failed or interrupted (a failed one with `error` and, for the admin token, `message`); `empty: true` for a turn of OpenCode's own after a failed one, in which nothing ran; a run's with `commands`: how many of its own still ran, since 1.6.13 |
| `turn.cut`, `turn.resumed` | a turn was cut by an OpenCode restart, or (`commands`, since 1.6.13) a run waited for that many commands of its own, which ended with it; the resume prompt was sent |
| `turn.uncut` | a turn that Autocode took for cut had ended by itself, or went on by itself; `resume: not typed` when the resume prompt had been sent and the plugin did not type it, because the session ran a turn already |
| `retry.sent`, `retry.requested`, `retry.exhausted` | a retry prompt was sent; somebody asked for a retry now; `agent.retry_attempts` ran out |
| `recovery.retry`, `recovery.compact`, `recovery.compacted` | after a blocked reply: a retry was planned; a compaction was planned; the compaction was started. With `overflow: true`: the same two steps of a compaction for a context that is too long |
| `recovery.failed`, `recovery.stopped` | after a blocked reply: the compaction failed; the reply was blocked again and Autocode stopped. With `overflow: true`: the compaction of a context that is too long failed; the retry after it failed the same way. `recovery.failed` with the error `provider.no-route`: the look at the model changed nothing, and `why` says the reason. `recovery.failed` with `back`: an effort that an agent lost could not be set back yet (`effort`, `why`) |
| `recovery.model` | a turn could not start as the session's model is set (`provider.no-route`), and the plugin was asked to look at what the model offers |
| `model.down`, `model.up` | a model of the fallback's table was marked down, or up again (`model`, `by`: `autocode` or `owner`; down: its `substitute`, and the `error` it failed with; by Autocode: the `machine` it is down on, since 1.6.0, and `no_way_on: true` when every model that could take its place is down there too, since 1.6.12; your `model.up`: the `machines` whose marks went with it; `gone: true`: the mark went because its machine is gone; `unused: true`: because it concerned no agent there any more) |
| `window.learned`, `window.refused`, `window.forgotten` | a model's window was learned from a refusal (`model`, `window`, `cap`, `by`: `text` or `twice`); a refusal without a number was remembered (`model`, `context`); a learned window was forgotten, or by you what a model with nothing learned took (`model`, `window`: null then, `by`: `owner` or `held`) |
| `window.disbelieved` | a window that OpenCode lists for a model was not taken, because the model has taken more (`model`, `listed`, `took`); once for each model and number while the server runs |
| `fallback.changed`, `fallback.failed` | a row of the fallback's table was set or removed; an agent could not be moved to its model's substitute, or back to its own model (`back`), and `why` says the reason |
| `wake.set`, `wake.cancelled` | a wake was set or cancelled |
| `wake.due`, `wake.fired` | a wake fell due; somebody fired a wake |
| `wake.skipped`, `wake.check_failed` | a wake's check exited 1; it failed or ran too long |
| `wake.merged` | a wake fell due again while it still waited: the two became one, with what both checks said |
| `wake.ended` | a wake reached the end of its trigger (`until`) and was removed |
| `injection.sent` | Autocode typed a prompt, or put messages or wakes into a running turn (`steer`) |
| `injection.failed`, `injection.no_turn` | a prompt did not reach its session; it reached OpenCode, but no turn started |
| `injection.delivered` | OpenCode put a prompt that Autocode had sent into a running turn into that turn (`ms`: how long it was on its way; `ended_wait`: a wait of the agent's ended early for it). Only from a machine whose plugin is 1.6.5 or later |
| `message.sent`, `message.dropped` | a message was sent; a waiting message was dropped, because its agent unregistered or its sender took it back (the data says why) |
| `message.no_answer` | a message asked for an answer by a set time and got none: its sender was told (1.7.0) |
| `message.wait_ended` | a sender waits no more for the answer to a message that was delivered, to an agent or to you: it closed the message, sent another in its place, or unregistered (`id`, `to`, `why`; 1.8.1) |
| `message.read` | an agent took a message with `read` or `wait`, or its Inbox item was answered or closed; the data says which. A message that arrived in a prompt or in a running turn is in `injection.sent` |
| `message.forwarded`, `message.forward_failed` | a message for an agent of a linked server was handed to that server; or was not: refused there later, given up after 6 hours, or its link was removed (the data says the reason) |
| `message.received` | a linked server handed over a message of one of its agents |
| `link.added`, `link.removed` | the owner added or replaced a link to another server; or removed one (the data says how many waiting messages were dropped) |
| `inbox.opened`, `inbox.answered`, `inbox.closed` | an Inbox item was opened, answered or closed. `inbox.closed` has `by` and `why` when an agent closed its own item, and `why` when Autocode did (`report`, `recovered`) |
| `ask.opened`, `ask.sent` | an agent asked a question, met a permission prompt or asked for an approval; the ask was sent to another agent, or to a run of a job |
| `ask.answered`, `ask.escalated` | an ask was answered; an agent handed it to the owner |
| `ask.settled` | an ask was answered in OpenCode itself, for example in the TUI |
| `ask.expired`, `ask.closed` | an approval expired; an ask was closed by the owner, or an approval by the agent that asked for it (`by`, `why`) |
| `ask.gone`, `ask.reopened` | an ask ended without an answer, because its turn or its session ended; an answer did not reach OpenCode, and the ask is open again |
| `lock.acquired`, `lock.queued` | an agent got a lock; it joined a queue |
| `lock.renewed`, `lock.released` | a hold was renewed; it was released |
| `lock.left`, `lock.expired` | an agent left a queue; a hold ran out |
| `cap.warned`, `cap.reached`, `cap.lifted` | the cost warning was sent; the agent was paused by its cap; that pause ended |
| `call.failing` | calls to a model failed in a row after they had begun to answer, and OpenCode started each again (1.6.10): three, or fewer that ran for 30 minutes. `calls`, `ms`: how many and how long they ran in all; `model`, `error`, `message`; `step`: the last one's message; `sub`: the Subagent's session, when they were a Subagent's |
| `cost.before` | what a session spent before it registered was counted. The data says the steps, the dollars and the days, and how much of it is older than the days kept; or why nothing could be counted |
| `session.compact.noticed`, `session.compact.asked` | the agent was told that a compaction is next (`again`: 1 to 3, the notice said again to a turn that went on; 1.6.4); the agent asked for one |
| `session.compacted`, `session.compact.done`, `session.compact.failed` | a compaction was started; it succeeded; OpenCode could not do it, and nothing was compacted (`error`: what OpenCode said). `forced: true` (1.6.4): it went into the middle of a turn that went on past the threshold |
| `session.compact.stopped` | compactions did not help a job's run three times in a row, so it is told of no more (1.6.13) |
| `job.set` | a job was set. `by`: `owner`, or the agent; `changes`: each setting that changed, with `from` and `to` (of a long prompt the first 4,000 characters; since 1.6.7). With a consumer token: a prompt's length alone |
| `job.deleted` | a job was deleted: `by`, and `was`, its settings (since 1.6.7; with a consumer token its prompt's length alone) |
| `run.started`, `run.finished`, `run.failed` | a run started, succeeded or failed |
| `batch.started`, `batch.changed`, `batch.ended` | a batch of runs was started, changed, or is over (1.8.0) |
| `batch.stopped`, `batch.held` | the rest of a batch does not start any more, with why; a batch holds itself: after 5 failed runs in a row, or as its next run could not start (1.8.0) |
| `run.cancelled` | a run was cancelled (1.6.8). `by`: `owner` or the agent; empty when its session was deleted in OpenCode. `reason`: why |
| `run.stopped` | Autocode interrupted the session of a run that had ended (`after`: how long after the run's end). `why`: its last turn worked on (`agent.run_stop_after`, `time limit`, `stop-all`), or a turn began by itself (`after its end`). `tries`: an earlier stop did not take; with `removed`, the session was removed then |
| `run.skipped`, `run.session_deleted` | a scheduled run was skipped, because one was running; the kept session of a run was deleted, by the owner or, with `by: agent.run_keep_failed`, after its time |
| `scheduler.error` | the server hit an error while it delivered to an agent; the data says which |

### Error Codes

A refused call names a code. The CLI prints `refused (CODE): reason`; a tool answers `error (CODE): reason`.

| Code | Means |
|---|---|
| `unauthorized` | no token was sent, or the server does not accept it: it was replaced, revoked, or belongs to another server. Between linked servers: the two do not hold the same link token |
| `forbidden` | this kind of token may not do that. Most owner commands need the admin token |
| `opencode_too_old` | the machine's OpenCode is older than 2.3.0 |
| `not_registered` | no agent has that ID, or the calling session is not registered |
| `id_taken` | the ID is registered already, to another session. For your `agents register`: that session still exists, so add `--force`. For a rename: another agent holds it |
| `session_has_id` | the session is already registered under another ID |
| `reserved_id` | the ID is reserved: `owner`, `autocode`, or one that starts with `job:` |
| `job_exists` | a rename would give one of the agent's jobs the name of a job that exists. Delete or rename one of the two |
| `bad_id` | the ID has characters that are not allowed, or is too long |
| `unknown_session` | `agents register`: the server does not know that session, or it was deleted |
| `session_gone` | the session was deleted in OpenCode. A deleted session never gets a token again, and its agent's model cannot be set |
| `session_elsewhere` | another host, online and on another machine, holds the session; this copy of it gets no token and cannot act for it: see [A Session Exists on Two Machines](#a-session-exists-on-two-machines) |
| `unknown_host` | no host has that ID. See `autocode hosts` |
| `host_online` | `hosts rm`: the host is online. Its row goes after its folder is closed in OpenCode |
| `host_in_use` | `hosts rm`: an agent is registered there, a job is set on it, or a run still runs there. The message says which |
| `no_recipient` | a message reaches nobody: the ID is not registered, here or on the linked server, or the pattern matches no agent |
| `no_link` | there is no link to that server: a message to `SERVER/AGENT`, or `link remove`. You add one with `autocode link add` |
| `bad_address` | an address of another server's agent is not `SERVER/AGENT`, two IDs and one slash; or it names `owner` or `autocode` there |
| `wrong_server`, `too_many`, `conflict` | one server's answer to another over a link: the message was meant for another server; the linked server sent 120 messages in the last hour; a message with that ID exists already. With the first two the message waits, and the link shows the error; with the third it is not sent |
| `no_message` | there is no such message, or it is not one that the sender sent or got |
| `too_large` | the text is longer than allowed: 32,000 characters for a message |
| `bad_trigger` | a trigger is not written correctly, its cron line or its duration included. The reason says what is expected |
| `bad_duration`, `bad_time` | a lock's `ttl` or a job's time limit is not a duration; a time does not exist in its zone |
| `lock_busy` | `mode=try`: the lock is held. The reason says by whom |
| `lock_capacity` | the lock exists with another `max` |
| `not_held`, `no_lock` | the agent does not hold that lock; there is no such lock |
| `no_wake`, `no_ask`, `no_approval`, `no_item` | there is no wake of that name for the agent; no ask, approval or Inbox item with that ID. For an agent's `close`: no item of its own has that ID |
| `ask_closed`, `closed` | the ask or the Inbox item was already answered or closed |
| `not_in_error` | `retry`: the agent is not in `error` |
| `model_refused` | `model`: the plugin on the agent's machine, or OpenCode, refused the model or the effort. The reason says why, and what is offered |
| `model_unknown` | `model` with an effort alone: the agent's session has no model of its own yet. Give the model too |
| `host_offline` | `model`, and the list of an agent's models: the agent's host is not connected |
| `no_answer` | `model`: the plugin on the agent's machine did not answer in 15 seconds. See [Changing an Agent's Model](#changing-an-agents-model). The list of an agent's models: it did not answer in 10 seconds |
| `models_unknown` | the list of an agent's models (`GET /v1/agents/{id}/models`): the plugin on the agent's machine is older than 1.4.4, or it could not read OpenCode's list there (no model listed, no such session, no answer from OpenCode in time). The reason says which |
| `no_job`, `no_run` | there is no job or run of that name |
| `job_busy` | as many of the job's runs are running as it allows (`--max-runs`; one unless the job says more), or a job with one run at a time started a run in this minute already, one that was not cancelled. The reason says which |
| `run_running` | `job delete-session`: the run is still running. `unregister`: the caller is a run that still works; it ends with `finish` |
| `run_over` | `job cancel`, or `action=cancel`: the run has ended already. The reason says how and when |
| `no_session`, `no_host` | `job delete-session`: the run has no kept session, or it is an agent's by now; its host is no longer known |
| `job_changed` | `job_set`: the owner changed or deleted the job, and the agent has not seen it. The reason has what the owner set. The same call again is taken, once the agent could have read this |
| `effort_refused` | the job's model does not offer that effort on the job's machine. The reason has the ones it offers |
| `not_a_run` | `finish`: the calling agent is not a run of a job |
| `batch_open` | `finish`: a batch that the run started is not over. Said once: the next `finish` is taken, unless another batch was started since |
| `run_ended` | the calling session was a run of a job that has ended, and a turn of it still runs: it should end its turn |
| `bad_setting` | a setting's name or value is wrong. The reason says what is expected |
| `bad_pattern` | a pattern is not IDs with `*`, separated by commas; or it names another server's agents |
| `bad_request`, `bad_json` | the call itself is wrong. The reason says what |

Errors of a failed turn, such as `provider.auth`, are not Autocode's codes: see
[When Things Fail](#when-things-fail).

## Web UI

The web UI shows you every agent, wake, message, lock, job and cost, with your controls. It has a light and a dark
theme.

### Sign In and Behavior

**Signing in**

- Open the server's address, like `http://machine-a:4848/`, and sign in with the admin token. The consumer
  token and session tokens are refused.
- The token is kept for that browser tab. With **Stay signed in** it is kept on that browser, until **Sign Out**.
- A token that the server stops accepting sends you back to the sign-in form.
- Other sites cannot show the UI inside a frame.

**After an upgrade**

- **The page reloads itself.** It asks the server's version every 10 seconds, and at once when its tab comes to
  the front. When the server runs another version than the page's own, newer or older, the page reloads. You stay
  signed in, on the same tab. What a reload by hand loses is lost here too, like an opened row.
- **It waits while a text of yours is not sent.** That is an answer in your own words, a reason or a note in the Inbox,
  a message, a wake's or a job's form, a description, a rule that you edit, or a setting's new value. A line under the
  header says so, with **Reload Now**. The page reloads once the text is sent or cleared, or when you leave its tab of
  the UI. A filter does not hold it back, and neither does a field that keeps its value after a send, like a form's
  Agent ID.
- **Once for a version, and at most once a minute.** A page that still is another version after its reload does
  not reload again by itself: the line says both versions, with **Reload Now**. The same holds in a browser that
  keeps nothing for the tab, where a reload would also sign you out.
- **The first time.** A page that was opened with 1.3.1 or older does not do this yet: reload it once by hand.

**Tables**

- Lists load again every 10 seconds, Costs every 5 seconds. The footer says how long ago. The result of an action
  shows in the toolbar.
- A table shows 25 rows at first. The "..." row at its end shows 25 more.
- Agents, Hosts and Wakes are grouped, by machine or by agent, with 25 rows a group. Click a group's heading to fold
  or open it; the browser remembers. A link to a row opens its group.
- **Sorting.** Click a column heading to sort by it; click again to reverse. The whole heading cell is clickable.
  The browser remembers the choice per table. Grouped tables sort within each group. History sorts the rows that
  are loaded.
- **First order.** Tables with a date start newest first: Inbox and Messages by Time, Runs by Started, History by
  Time, Agents by Last Active, Hosts by Last Seen, Wakes by Last Set, the days of Costs by Day. Jobs, Locks and
  Costs start by name.

**Filters and links**

- A filter field matches what you type anywhere in an ID: `lead` finds `kaggle:lead`. Commas separate several
  parts. The API and the CLI take exact patterns with `*` instead.
- A filter applies a second after you stop typing, or at once on Enter. History, Costs, Graph, Locks, Inbox and
  Messages keep their filter in the address, so that you can bookmark it.
- An agent's or a host's ID is a link to its row on the Agents or Hosts tab. The row is highlighted, and a filter
  that would hide it is cleared.

**Dates** read like `05-Nov-26`, times like `05-Nov-26 14:22:03 PT`, in your browser's zone. The days of the Costs
and Graph tabs are days in the server's zone.

### Tabs

**Hosts**

- One row per host, grouped by machine: ID, folder, status, process, OpenCode version, plugin version, last seen.
- **Process** is the OpenCode process and its ID. It is one of three: the background service; an `opencode serve`
  that you started; or a private OpenCode server, which a TUI or `opencode run` starts for itself. That happens
  with `--standalone`, or when the background service is turned off.
- **too old**, under the OpenCode version: this OpenCode is older than 2.3.0 (see
  [A Host Is Marked "too old"](#a-host-is-marked-too-old)).
- **no shell values**, under the process: the shells of that host get no Autocode values (see
  [A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values)).
- Offline hosts show only with the **Offline** box. A link to an offline host turns the box on. A host marked
  "too old" always shows.
- An offline host leaves the list a day after it was last heard from (`server.host_expire_after`), unless an agent is
  registered there, a job is set on it or a run still runs there. When its folder is opened in OpenCode again, it
  is back.
- A TUI attaches to the background service by default. So its folders stay loaded after the TUI exits, and their
  hosts online, until OpenCode unloads a folder an hour after its last use.

**Agents**

- One row per agent, grouped by machine: status, model with its effort, spend, context, host, folder, session,
  times.
- **Model** is the model that the agent's session is set to, as of its last turn's start or step: its provider in
  grey, a slash and the model, like `claude-agent/fable`. Hover for its name where OpenCode has one, like
  `Fable 5.2`. The name comes from the agents' steps, so it is there once one agent has run that model. A
  `claude-agent` model also shows its version, taken from that name: `claude-agent/fable (5.2)`.
  - **Its effort follows it after an `@`,** like `nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5@high`. The effort
    is how hard the model is set to think: OpenCode calls it the model's variant. A model without an `@` runs with
    its default. The Jobs tab shows a job's and a run's model the same way.
  - **When it changes,** History gets `agent.model` with the old and the new model and effort.
  - **You change it** with a click on it: see below.
  - **Which model answered.** OpenCode records the model that was asked for. For a `claude-agent` session,
    Autocode also reads from Claude Code's own transcript which model answered the last turn: the tooltip says
    `answered by claude-fable-5-2`. If that is not the model that was asked for, a second line in amber under the
    model says so, and History gets `agent.model`.
  - **Away from its own model.** An agent that the model fallback moved to a substitute shows its own model in
    amber under the model: `away from gateway/claude-opus-5-5@high`. The tooltip says since when. See
    [A Model That Keeps Failing](#a-model-that-keeps-failing).
  - **This reading is best effort.** It uses two things that neither tool publishes as an interface: a field of
    OpenCode's messages and the place of Claude Code's transcripts. If either changes, the page simply stops
    showing the answering model. It needs OpenCode's local API: see
    [A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values).
- **Spend** is today and in total. A click shows the agent on the Costs tab.
- **Context** is three numbers, like `854K/777K/1M`: what the session holds now, the size at which Autocode
  compacts it, and the most the model can hold. The tooltip has the exact numbers. The bar under it shows how close
  the session is to compaction: amber from 75%, red from 100%. Without a threshold, the bar shows the share of the
  model's window.
- **Last Active** is when the agent's session last started or ended a turn, ran a step or called Autocode. A
  working agent is active now.
- **Status details.** A paused agent's tooltip says who paused it. An agent in `error` shows its error and one of
  `retry 3 in 40s`, `retrying now`, `not retried` or `retries ran out`; under them, what OpenCode said of the
  failed turn (three lines at most, the whole text in its tooltip).
- **In a row:** click the description to edit it; click the model to set it; **Pause**, **Resume**, **Retry**,
  **New Token**, **Unregister**, **Settings**.
- **Settings** in a row opens, under it, the agent settings as that agent gets them, and where each value comes
  from: the built-in default, the value for all agents, a rule or the agent's own value. `autocode settings --agent
  AGENT` prints the same.
- **A click on the agent's Model cell** (or Enter on it) opens a small form under the row, with the agent's model
  and effort as they are.
  - **Model** is a list of the models that OpenCode has on the agent's machine, by provider. The model that the
    agent's session is set to is chosen.
  - **A model's price** stands after it where OpenCode has one, in dollars per million tokens, input/output:
    `$8/$40`. A model that OpenCode calls deprecated is marked **deprecated**.
  - **Effort** is a list of the efforts that the chosen model offers. **(default)** stands before them: no effort
    is set, and the model runs with its default.
  - **The lists are read each time the form opens:** the page asks the agent's machine, and says so meanwhile.
  - **When the list cannot be read,** you type the model and the effort, and the form says why. This happens when
    the Autocode plugin on that machine is older than 1.4.4, or when the machine does not answer in 10 seconds.
    Typed, an empty Effort sets none: the model runs with its default. An empty Model leaves the model as it is.
  - **An agent whose host is not connected** has no fields: the form says why its model cannot be set now. Its
    OpenCode does not run, or its folder is not open in it. Open the folder in OpenCode, then open the form again.
    An agent whose session was deleted in OpenCode has no fields either.
  - **Set** sends what is chosen. The row then shows the new ones. When the change is refused, the refusal's words
    show in the form, which stays open. See [Changing an Agent's Model](#changing-an-agents-model).
- **At the top:** **Stop All**, after you confirm, and **Resume All**; a filter; and the **Unregistered** box. That
  box is off by default. It adds the agents that are gone, dimmed, with their spend.

**Graph**

- Who wrote to whom, as a drawing. Each end of a message is a circle with its ID under it. One line joins two that
  wrote to each other: it stands for both directions, and is thicker for more messages.
- **The ends** are the registered agents, you (`owner`), and the agents of linked servers (`SERVER/AGENT`), which
  are squares. A registered agent that wrote nothing in the period stands alone. Autocode's own notices are not
  counted.
- **The messages place the circles.** Two that write a lot stand close, so a team shows as a cluster. The same
  messages give the same picture. It comes to rest in a second and a half.
- **Point at a circle** for its ID, its machine, what it sent and received, and what it spent in the period. What
  is not joined to it is dimmed. A click on the circle, or the Esc key, closes the tooltip. Point at a line for the
  count each way.
- **Drag a circle** to move it. It stays where you drop it, and the others give way. A double click lets it go.
- **It loads again every 10 seconds, and every circle keeps its place.** The picture moves again only when an agent
  or a line came or went. **Refresh** loads now and lays all out again, the circles that you dropped too.
- **Size** says what a circle's size means: **All Messages** (sent plus received; the default), **Sent**,
  **Received** or **Cost**.
  - **With Cost** a circle's width is in proportion to what the agent spent in the period: twice the spend is
    twice as wide. The biggest spender on show has the biggest circle, and no circle is smaller than the smallest
    size. The amount stands under each name.
  - **An agent's spend includes the runs it paid for,** as its total on the Costs tab does.
  - **No spend is counted here for you and for agents of linked servers:** their marks are empty, at the smallest
    size. So is the mark of a job's run that wrote a message: its spend counts for who paid for the run
    ([Whom a Run's Cost Counts For](#whom-a-runs-cost-counts-for)).
- The **Agent** filter shows a message when either of its ends fits, so the ones a team wrote with show too. A
  circle's numbers are those of the messages on show.
- The **Days** field counts the last X days, today included, by the server's days. Empty is all the messages
  kept (`server.history_days`).
- The **Unregistered** box, off by default, adds the IDs that are not registered now, with a dashed outline: an
  agent that unregistered, or the old ID of one that was renamed.
- **Zoom:** turn the mouse wheel over the drawing, or pinch on a trackpad, to zoom in around the pointer. Drag
  the ground of a zoomed drawing to move what shows. **Reset Zoom** shows all of it again. Where the page scrolls,
  the wheel scrolls it back to its top before it zooms; hold Ctrl (⌘ on a Mac) to zoom anywhere.
- **The drawing takes the whole width of the page** and is laid out for the window: when the window's width
  changes, or its height by much, all is laid out again, the circles that you dropped too.
- The filter, the days, the box and the size are kept in the address.
- **Colours** go by the first part of an ID: `team:lead` and `team:worker` share one. A group keeps its colour
  whatever else shows. The legend is above the drawing.
- The same numbers: `GET /v1/graph?days=N`, with the admin token.

**Inbox**

- Messages to you, alerts, and asks. You answer each here.
- **The tab's top edge is red-pink** while something waits for you: a message, an alert, or an ask that is yours
  to answer. It shows on every tab; hover over the Inbox tab for how many. The page's icon in the browser's tab
  strip is lit for as long: its triangle is filled, lighter toward its middle, so you see it while you work in
  another browser tab. Reports do not light it, the edge or the icon, and neither does an ask that an agent or a
  job is answering, until that one hands it back to you.
- **Sent To** says whom an ask went to. An agent that escalates adds a note.
- **A question:** click an option, or write your words and press **Answer**.
- **A permission:** **Allow Once**, **Allow Always** or **Reject**, with a reason. With Allow Always, OpenCode
  saves the rule for the project.
- **An approval:** an option, a note, then **Approve** or **Reject**. One that may expire says when.
- **A message:** **Answer** it, or **Close** it. **An alert:** **Close** it.
- **Reports** shows and hides the messages that agents marked as reports: they need no answer, and close by
  themselves after 7 days. See [Reports](#reports).
- **Close All** closes the open messages and alerts that are shown, after you confirm. Asks stay open, because an
  agent waits for each.
- **Closed** adds the closed items; the open ones always show. The **Agent** filter shows the items of matching
  agents, and the asks sent to them.
- The Kind is colored: message green, alert red, question sky blue, permission amber, approval violet. A report
  is grey.

**Messages**

- The messages that have not arrived, newest first: up to 200. With the **Processed** box off the server leaves the
  processed ones out, so a message that waits shows however many came after it. The box adds the processed ones:
  then the tab shows the newest 200 of all.
- Columns: ID, sender, recipient, subject, the first 200 characters, and the state (see
  [Message States](#message-states)). Click the text to see it whole, shown as markdown.
- **From** and **To** filter by sender and by recipient.
- An agent of a linked server shows as `SERVER/AGENT`, in plain text: it is not on this server's Agents tab.
- **Send a Message** sends as the owner. Looking at a message never changes its state.

**Locks**

- Every lock, as Mutex or N places; its holders, and when each hold runs out; its queue, in order.
- **Release** frees a hold; **Remove** takes an agent out of the queue. Both ask you to confirm, and the agent is
  told. A **Lock** filter.

**Wakes**

- Every agent's wakes: trigger, next run, text and check, who set it, **Last Set**, last fired. The schedule counts
  from Last Set. Click a long text or check to see it whole. A check with its own time limit shows it: "up to 5m".
- **Last 7 Days** is what the wake cost: the dollars of the turns that its prompts started, and the turns under
  them. Hover for how often it fell due and how often its check skipped it. The heading sorts, the costliest
  first. See [What a Wake Costs](#what-a-wake-costs).
- **Fire**, **Cancel**, and **Set a Wake** for any agent. **Check Timeout** in the form is the check's own time
  limit, like `5m`.

**Jobs**

- The jobs: where, model with its effort (as on the Agents tab), trigger, next run, where results go, Last Run,
  **Cost Today** (what the job's runs spent today, all of them), and **Set By**: the owner, or the agent that set
  it.
- **Run** asks for optional text to add to the job's prompt, then starts a run; **Edit**; **Delete**; **Set a
  Job**, on a host that is online.
- **A click on a job's row opens it:** a row under it shows the job's prompt and its runs, newest first. One job is
  open at a time, and the page remembers which.
- The runs: who started it, the model with the effort it started with, state, times, its own cost, result, and
  why one failed, was skipped or was cancelled. A job set again later does not change what its earlier runs say.
  **Cancel Run** ends one that is starting or running, and asks why (optional). **Delete Session** removes the kept
  session of a failed run.
- **A click on a run's row opens it:** the prompt that the run was sent, whole, and its whole result. A run from
  before 1.4.0 has no prompt kept.
- The runs of jobs that were deleted since are under **Deleted jobs**, at the end.
- A link to a job from the Costs tab highlights it. A link to a run opens its job and that run.

**Costs**

- One row per agent: status, spend today and in total, the daily cap with a bar of the share spent, and **Last 7
  Days**.
- **Last 7 Days** is one bar per day, today at the right. Hover over a bar for its value.
- An agent's total includes the runs it paid for; the tooltip says how much of it. Runs that no agent started
  have their job's row, `job:<name>`, with status `job`; its ID leads to the job (see
  [Whom a Run's Cost Counts For](#whom-a-runs-cost-counts-for)).
- **Days** and **Turns**, in a row, open that agent's spend by day and what started its turns: one table at a
  time, over the period of the Days field (see [Where the Money Goes](#where-the-money-goes)).
- The **Agent** filter; the **Days** field, which makes the totals cover the last X days (empty: all time); and the
  **Unregistered** box, on by default. Job rows always show.
- The totals row adds up what is shown. Each cost is in one row only, so nothing is counted twice.

**History**

- Every event, newest first: time, kind, agent, host, session, data. Click the data to see it whole.
- The **Agent** filter, and the **Kind** list: one kind with its count, or a group like `wake.*` (see
  [History Kinds](#history-kinds)).
- The "..." row past the loaded rows fetches the next 100 from the server.

**Settings**

- **Server Settings** and **Agent Settings**: the two groups, the agents' under their topics, each value with
  **Save**, and **Reset** to the default. A value of an agent setting here holds for all agents.
- **Agent Rules:** the pattern rules: edit, move, remove.
- **Per-Agent Overrides:** the agents' own values: add, change, remove.
- The tab shows a setting's name without `server.` or `agent.` in front; the tooltip has the whole name.
- What one agent gets, and from where: **Settings** in its row on the Agents tab.
- A mode setting lists its values. **Agent...** or **Job...** picks one.
- **Model Fallback:** which model takes a model's place when it keeps failing (see
  [A Model That Keeps Failing](#a-model-that-keeps-failing)).
  - **The table:** Model, Substitute, Effort (`same`, `+1`, `−2`: how many steps the agent's effort moves), State
    (up, or down since when and marked by whom), Agents (how many run on the model, and how many are away from it).
    Each row has **Edit**, **Mark Down** or **Mark Up**, and **Remove**.
  - **The form under it** adds a row. Type Model and Substitute as `provider/model`, or pick them from the list: it
    offers the models your agents run on and those that OpenCode has on your machines.
  - The heading says how many models are down, also while the section is folded.
- **Linked Servers:** the links to other servers, to read only: each one's URL, state, last contact, the messages
  that wait for it, the next try and the last error. You add and remove links with the CLI: see
  [Links to Other Servers](#links-to-other-servers).
- Click a section's heading to fold it, and again to open it. The page remembers the folded sections in your
  browser.

**Help** is the Help page: how to use Autocode from OpenCode, the CLI and the web UI.

## Settings

Settings tune delivery, asks, retries, costs and the server. Change them with `autocode settings set` or on the
Settings tab.

### Two Groups

Every setting's name says whose it is:

- **`server.NAME`** is a setting of the server alone. It has one value, set in one place.
- **`agent.NAME`** holds per agent. Autocode uses the first of these that exists for an agent:
  1. the agent's own value, set with `--agent ID`;
  2. the first pattern rule that matches its ID, set with `--match PATTERN`. Only that one rule holds, as a whole:
     what a later rule says of another setting does not count for the agent. A new rule goes last. A rule applies
     to every agent whose ID matches it, also to one that registers after the rule was set;
  3. the value for all agents, set without `--agent` or `--match`;
  4. the built-in default.

`autocode settings --agent ID` shows an agent's values and where each comes from: `agent`, `rule 1 (PATTERN)`,
`all agents` or `default`. The server's settings stand in that list too, from `server` or `default`.

```sh
autocode settings set server.active_threshold 6h
autocode settings set agent.min_interval 5m
autocode settings set agent.question_mode agent:kaggle:lead --match 'kaggle:worker-*'
autocode settings set agent.daily_usd 20 --agent kaggle:lead
autocode settings unset agent.daily_usd --agent kaggle:lead
```

The first line sets a setting of the server, the second a value for all agents, the third a pattern rule, the
fourth one agent's own value. The fifth clears that value again.

**The order of the rules** (1.6.13). `autocode settings` lists them by number, at its end.

```sh
autocode settings set agent.compact_at 300000 --match 'kaggle:build-*' --first
autocode settings set agent.job_mode allow --match 'kaggle:build-*'
autocode settings move 'kaggle:*' --last
```

- **When you set a value,** `--first` puts the pattern's rule before all others, and `--before OTHER` before the rule
  with that pattern. Without either, a rule that is there stays in its place and a new one goes last.
- **`autocode settings move PATTERN`** moves a rule, with `--first`, `--last` or `--before OTHER`. Its values stay.
- **A warning says when a value does not hold:** an earlier rule matches agents that yours matches too. The value is
  set all the same. When the earlier rule is the wider one, the warning has the command that moves yours before it.
- **A note says what a new order takes away.** Only one rule holds for an agent, so the one that you put first hides
  what the others gave it. Repeat in it what should stay, as the second line does.
- **On the Settings tab** the arrows of a rule move it.

### Who Is Told of a Change

**An active agent is told when its settings change.** When you change settings, each registered agent that is
active and for whom a value of an `agent.` setting really changed gets one notice, `[autocode] your settings
changed`. It names each setting, what it is for, its value before and its value now:

```
The owner changed settings that hold for you. Each line: a setting, what it is for, its value before, its value now.
- agent.daily_usd (the agent's cap per day, in dollars, or off): off, now 300
```

- **Active** means: the agent works now, or its last activity is less than `server.active_threshold` ago (3 hours
  unless you set another). Its last activity is what the Agents tab shows as Last Active: a turn's start, step or
  end, or the agent's own call to Autocode. With `0` every agent counts as active.
- **An agent that is not active is not woken.** It gets the notice inside its next turn: in the next prompt that
  Autocode writes for it (a wake, a message), or, when you write in its session yourself, as a message into that
  turn. Its first line then says "Settings that hold for you changed while you were not active." Several changes
  while it was away come as one notice, from the value it knew to the value now; a change that you took back
  says nothing.
- **Only the agents it concerns.** An agent whose own value or whose rule covers a changed value for all agents
  hears nothing. Neither does anyone when you set a value to what it already was.
- **A `server.` setting tells nobody,** the time zone included: every prompt's status line carries the server's
  time and zone. One of them decides who is active, though: when you make `server.active_threshold` longer, or
  `0`, the agents that count as active by it are told at once what waited for their next turn.
- **A rename** tells the agent too, when its new ID falls under other rules, and the agents whose settings name
  the renamed one (`agent:<id>`).
- **A job's run is not told.** Its limits are its job's.
- **It starts a turn of an idle agent that is active,** as every notice does, and waits for one that is offline
  or paused. So a change of a value for all agents wakes every active agent it holds for: each of those turns
  costs what the agent's context costs to read. A shorter `server.active_threshold` wakes fewer.

### All Settings

**The server's**

| Setting | Default | What it does |
|---|---|---|
| `server.timezone` | the server machine's zone | the days of caps and costs, and the zone of `at` and `cron` triggers without one. A `cron` wake keeps the zone it was set with |
| `server.listen` | `localhost,tailscale:4848` | the addresses and the port the server answers on. A change takes effect at the next start. The `--listen` flag wins over it |
| `server.free_models` | `ollama/*, lmstudio/*, llama.cpp/*, vllm/*, opencode/*-free, *:free` | models that are free on purpose: a comma list of model IDs with `*` wildcards. You are not told that their calls have no price (see [Costs That No Cap Sees](#costs-that-no-cap-sees)). `none`: no model |
| `server.history_days` | `30` | how many days history is kept, at least 1 (see [What the Database Keeps](#what-the-database-keeps)) |
| `server.host_expire_after` | `1d` | forget a host this long after it was last heard from, once it is offline and nothing needs it. `0`: never (see [What the Database Keeps](#what-the-database-keeps)) |
| `server.report_close_after` | `7d` | close a report in the Inbox this long after it came. `0`: never (see [Reports](#reports)) |
| `server.active_threshold` | `3h` | an agent counts as active this long after its last activity. `0`: every agent does (see [Who Is Told of a Change](#who-is-told-of-a-change)) |

**The agents'**, by topic

**Delivery**

| Setting | Default | What it does |
|---|---|---|
| `agent.min_interval` | `1m` | a prompt starts a turn at most this often; so do wakes that go into a running turn |
| `agent.max_tool_wait` | `5m` | the longest a tool waits inside a turn: `autocode_message action=wait`, `autocode_approval action=wait` |
| `agent.buffer_every` | `10m` | messages that are not urgent come together, in one prompt, at most this often; `0`: as all others (1.7.0) |
| `agent.buffer_from` | `none` | whose messages to the agent count as not urgent: IDs or patterns with commas between them, such as `kaggle:*, myserver/*` (1.7.0) |

**Asks**

| Setting | Default | What it does |
|---|---|---|
| `agent.question_mode` | `ask` | where questions go: `ask`, `auto_answer`, `agent:<id>` or `job:<name>` (see [Where Each Ask Goes](#where-each-ask-goes)) |
| `agent.auto_answer_text` | "Act according to your best judgement and safe practices to achieve my goals." | the answer under `agent.question_mode` `auto_answer` |
| `agent.permission_mode` | `ask` | where permission prompts go: `ask`, `allow`, `agent:<id>` or `job:<name>` |
| `agent.approval_mode` | `ask` | where approvals go: `ask`, `allow`, `agent:<id>` or `job:<name>` |

**Wakes and Jobs**

| Setting | Default | What it does |
|---|---|---|
| `agent.wake_mode` | `allow` | periodic wakes that an agent sets (`every`, `cron`, `idle`): set at once, with nobody asked (`allow`), you approve first (`ask`), or refused (`deny`) (see [Your Approval of Periodic Wakes](#your-approval-of-periodic-wakes)) |
| `agent.job_mode` | `ask` | jobs that an agent sets: you approve first (`ask`), set at once (`allow`), or refused (`deny`) |
| `agent.check_timeout` | `60s` | a wake's check is stopped after this long, unless the wake has its own limit |
| `agent.check_timeout_max` | `10m` | the longest time a wake may ask for its own check (`check_timeout` on the wake) |
| `agent.check_output` | `2000` | how many characters of a check's output go into the prompt |
| `agent.run_stop_after` | `1m` | a run's last turn, which goes on after the run called `finish`, is stopped after this long (`0`: at once); see [How a Run Ends](#how-a-run-ends) |
| `agent.run_keep_failed` | `1d` | a failed run's session is kept this long, for you to look at, and then deleted (`0`: at once; `forever`: never); see [How a Run Ends](#how-a-run-ends) |

**Session**

| Setting | Default | What it does |
|---|---|---|
| `agent.compact_at` | `50% max 500000` | compact a session past this context size; thresholds for models may follow (see [Compaction](#compaction)) |
| `agent.expire_after` | `14d` | unregister an agent this long after its session's last turn. `0`: never |

**Costs**

| Setting | Default | What it does |
|---|---|---|
| `agent.daily_usd` | `off` | the agent's cost cap per day, in dollars: `12.50` or `$12.50`, or `off` |
| `agent.cap_warn` | `90%` | warn the agent at this share of its cap |

**Retries**

| Setting | Default | What it does |
|---|---|---|
| `agent.retry_interval` | `1m` | the wait after a failed turn before a retry prompt, and between retries |
| `agent.retry_attempts` | `0` | the most retries in a row before Autocode stops and tells you. 0: no limit |
| `agent.filter_recovery` | `retry compact` | after a blocked reply: `retry compact`, `retry` or `off` (see [A Blocked Reply](#a-blocked-reply)) |
| `agent.overflow_recovery` | `compact` | after a turn that failed because the context is too long for the model: `compact` (a compaction at once, then a retry) or `off` (see [A Context That Is Too Long](#a-context-that-is-too-long)) |
| `agent.effort_return` | `10m` | how long after an agent lost its effort Autocode first tries to set it back; then after twice the wait each time, at most 8 hours apart. 0: never by itself (see [An Effort That Is No Longer Offered](#an-effort-that-is-no-longer-offered)) |

**Model Fallback**

| Setting | Default | What it does |
|---|---|---|
| `agent.fallback` | `on` | when the agent's model keeps failing: `on`, it goes on with the model's substitute; `off`, it stays and is retried (see [A Model That Keeps Failing](#a-model-that-keeps-failing)) |
| `agent.fallback_after` | `3` | failed turns in a row on a model before the agent goes on with its substitute |
| `agent.rate_limit_wait` | `10m` | at a short rate limit: stay on the model and retry, with growing pauses, for this long before the agent goes on with its substitute. `0`: a rate limit counts like any other failure |
| `agent.fallback_unknown` | `on` | a turn that failed for a reason OpenCode could not name (`provider.unknown`): `on`, it counts as the model failing; `off`, it is only retried |
| `agent.fallback_return` | `30m` | the agent's own model is tried again this long after the agent left it (at most 8 hours). `0`: only once the model is marked up |

Durations look like `90s`, `5m`, `3h`, `7d` or `1h30m`.

**Renamed in 1.3.0.** Every setting's name got its group in front: `daily_usd` is `agent.daily_usd`, `timezone` is
`server.timezone`. What they do is unchanged.

- **What you had set** is renamed when the server is upgraded: the server's settings, the values for all agents,
  the rules and each agent's own.
- **An old name is refused**, and the message names the new one: `daily_usd: is now "agent.daily_usd" (renamed in
  1.3.0)`. So a script that still writes an old name fails, and no setting has two names.
- **The plugin.** Update it on every machine when you update the server (`autocode plugin install`). Until then
  an older plugin still finds the values it reads under their old names.

**Renamed in 1.1.0-rc6.** Three values of the mode settings have new names. What they do is unchanged.

| Before | Now | Settings |
|---|---|---|
| `approve` | `allow` | `agent.permission_mode`, `agent.approval_mode`, `agent.job_mode`, `agent.wake_mode` |
| `auto` | `auto_answer` | `agent.question_mode` |
| `off` | `deny` | `agent.job_mode`, `agent.wake_mode` |

- **What you had set** is renamed when the server is upgraded: the values for all agents, the rules and each agent's
  own.
- **An old name is refused**, and the message names the new one: `agent.wake_mode: "approve" is now "allow" (renamed in
  1.1.0-rc6)`. So a script that still writes an old name fails, and no value has two names.
- **Unchanged:** `ask`, `agent:<id>` and `job:<name>`; `off` where it means not in use (`agent.compact_at`,
  `agent.daily_usd`, a job's `run_usd`, `agent.filter_recovery`); and the words of an answer, as in `autocode answer ID
  approve`.
- **The plugin.** Update it on every machine when you update the server (`autocode plugin install`): an older
  plugin does not know the new names, and its status says nothing of `agent.wake_mode` under `allow` or `deny`.

## Files, Tokens and Backups

Everything of an install lives in one folder, the Autocode home: `~/.autocode/`, or the folder that `AUTOCODE_HOME`
names.

### Where Things Live

| In the home | What | On which machine |
|---|---|---|
| `autocode.db` | the server's database, in SQLite | the server |
| `autocode.db-wal`, `autocode.db-shm` | SQLite's working files. They belong to the database: never delete them while the server runs | the server |
| `autocode-backup.db` | the copy that [Back Up](#back-up) makes | the server |
| `admin.token`, `consumer.token` | the admin and the consumer token, mode 0600 | the server |
| `admin.token.backup`, `consumer.token.backup` | the copies that [Back Up](#back-up) makes | the server |
| `links/SERVER.token` | the token of the link to server `SERVER`, mode 0600. Written by `autocode link add`, deleted by `autocode link remove` | the server |
| `config.json` | optional: the server's ID, as `{"id": "home"}`. The server never writes it | the server |
| `bin/autocode` | the binary, copied there by `install` and by `plugin install` | the server, and each connected machine |
| `client.json` | the client config: the server's URL, the tokens, the expected server ID. Mode 0600 | each connected machine |
| `opencode-service.json` | the binary and the environment of OpenCode's background service, written by the plugin so that the server can start that service again the same way. Mode 0600 | each connected machine |
| `logs/plugin.log` | the plugin's log. At 1 MB it is renamed to `plugin.log.1` and started again | each connected machine |

Two files live outside the home:

- the systemd unit, `~/.config/systemd/user/autocode.service`, on the server machine;
- the plugin, `plugins/autocode/index.js` in OpenCode's config folder, on each connected machine.

Folders that Autocode makes for a home have mode 0700. The server's own log is in the journal:
`journalctl --user -u autocode`.

**No telemetry.** Autocode sends nothing to anyone but the machines of your own install and the servers you link: the
plugin and the command line talk to the server, and the server talks to the linked servers and to OpenCode on its own
machine. It has no analytics, no update check and no crash reports: the crash reporter of the Bun runtime inside the
binary is switched off, whatever the environment says. What your agents send to a model's provider is OpenCode's, as
you set it up.

### Tokens

| Token | Made by | Used by | It allows |
|---|---|---|---|
| admin | the server's first start | your CLI and the web UI | everything |
| consumer | the server's first start | the plugin on every machine; your CLI on a machine without the admin token, for reading | connecting hosts, and getting a session token for any session. Not the web UI. Keep it as secret as the admin token |
| session | the plugin, one per session. A Subagent uses the token of the agent that started it | that session's tools, and the scripts in its shells | acting as that session's agent |
| link | `autocode link add`, into the file that you name | the two linked servers, each for its calls to the other | handing over messages of the linked server's agents. Nothing else |

Where the copies of each token are:

- **admin:** `~/.autocode/admin.token` on the server machine; `~/.autocode/client.json` on each machine connected
  with `--admin-token-file`; your browser, while you are signed in; any file that you made to carry it.
- **consumer:** `~/.autocode/consumer.token` on the server machine, and on each machine that you copied it to;
  `~/.autocode/client.json` on every connected machine.
- **session:** OpenCode's storage for plugins, on the agent's machine; the environment of the session's shells, as
  `AUTOCODE_TOKEN`, and of the commands started from them.
- **link:** `~/.autocode/links/SERVER.token` on each of the two server machines; the file that you made with
  `link add` and copied, until you delete it.

- **The database holds no tokens**, only their hashes. So a token whose file is lost cannot be read back from the
  server.
- **The first start** makes the admin and the consumer token, and saves them in the two files. Run in a terminal,
  `autocode serve` also prints them once. A service's log gets only the paths. At a later start the server makes a
  token only if the database has none of that kind.
- **To set the tokens yourself** at the first start, for automation, put them in `AUTOCODE_ADMIN_TOKEN` and
  `AUTOCODE_CONSUMER_TOKEN`. An admin token starts with `aca_`, a consumer token with `acc_`; at least 32 more
  characters follow.
- **A link token starts with `acl_`,** and 43 more characters follow. `autocode link add` makes it; a file that
  holds anything else is refused.
- **A session keeps its token** when the plugin is loaded again or installed again. History shows `session.token`
  only when a new one is made.
- **A session token unused for 30 days is revoked.** Any use counts, also by a long command that still runs in one
  of the session's shells.
- **Deleting a session** in OpenCode revokes its tokens. Unregistering an agent does not: its session can register
  again.
- **A job's run loses its token when its last turn ends** (1.8.3), also when its session is kept. A command that it
  left running cannot call Autocode any more. If you type into the kept session later, the next command that its model
  runs there gets a new token. A run that you unregistered while it worked keeps its token: somebody may go on there.
- **Replacing the consumer token** makes every session token stop working too. So does the refusal of a too-old
  OpenCode, for the sessions of its hosts.

To replace a token, see [Replace a Leaked Token](#replace-a-leaked-token).

**Tokens are hidden from the models** (1.8.3). When a tool's result has one of Autocode's tokens in it, the plugin puts
`[an Autocode token, hidden]` in its place. This holds in every session on a machine with the plugin, registered or not,
and for Subagents. So a command that prints its environment, or a file with a token in it, puts none into a
conversation.

| Where the token stands | The model sees it | OpenCode's record has it |
|---|---|---|
| the result or the error of a tool, also in Code Mode | no | no |
| what a wake's check printed | no | no |
| what a background command or a Subagent sends when it ends | no | yes |
| a command that you run with `!` | no | yes |
| what you type, and what the model wrote itself | yes | yes |

- **It guards against accidents, not against an agent that wants the token:** the token is in the agent's shells, where
  its scripts need it.
- **An agent cannot copy a token by reading it and writing it again:** it would write the note. Have it copy the file
  with a command (`cp`, `scp`).
- **Only tokens that Autocode made are known:** a prefix and 43 characters. One that you chose yourself at another
  length is not hidden, nor is one with a letter or a digit right behind it. Very rarely a name that begins with
  `acc_` and is just as long is taken for a token.

### What the Database Keeps

The server cleans the database by itself: at each start, and then every 5 seconds.

| What | Kept for |
|---|---|
| history events | `server.history_days` (30 days) |
| messages, with their text | `server.history_days` after they were sent, whatever their state: also one that still waits |
| the prompts that Autocode typed | `server.history_days` |
| closed Inbox items | `server.history_days` after they were closed. Open items stay |
| answered, rejected and expired asks | `server.history_days` after they were closed. Open asks stay |
| ended runs, with their results | `server.history_days` after they ended |
| each agent's spend per day | `server.history_days`, but at least 31 days |
| each agent's spend in total | for good, also after it unregistered |
| agents, wakes, locks, jobs, settings, links | until they are removed |
| messages that wait for a linked server | 6 hours. Then they are dropped, and their senders are told |
| hosts | `server.host_expire_after` (1 day) after they were last heard from, once offline. Not while an agent is registered there, a job is set on it or a run still runs there |

`server.history_days` is a whole number of days, at least 1. To change it: `autocode settings set server.history_days
60`.

`server.host_expire_after` is a duration, like `1d` or `36h`; `0` keeps every host. A host that is forgotten loses its
row, its sessions and their tokens; History says `host.removed`. Nothing else is lost: when its folder is opened in
OpenCode again, it is a host again. To remove one offline host at once: `autocode hosts rm HOST`.

The file does not shrink by itself: the space of deleted rows is used again for new ones. To make it smaller, see
[Shrink the Database](#shrink-the-database).

### Back Up

A backup is the database and the two token files. The token files matter: the database holds only hashes. Run this
on the server machine. The server may keep running.

1. Copy the database into a backup file. This needs the `sqlite3` command-line tool, which is not part of Autocode:

   ```sh
   sqlite3 "$HOME/.autocode/autocode.db" ".backup '$HOME/.autocode/autocode-backup.db'"
   ```

2. Copy the two token files beside it:

   ```sh
   cp -p ~/.autocode/admin.token ~/.autocode/admin.token.backup
   cp -p ~/.autocode/consumer.token ~/.autocode/consumer.token.backup
   ```

3. Check: `ls -l ~/.autocode/` shows the three copies, with the time of the backup.
4. To survive the loss of the machine, copy the three files to a safe place, and `config.json` if you have one. Keep
   the copies private: they hold the tokens.

With links to other servers, copy their token files too: `cp -pR ~/.autocode/links ~/.autocode/links.backup`.
Without them a restored server keeps its links but cannot use them, until you run `autocode link add` again.

Each backup replaces the last one. Without `sqlite3`, do step 1 with the server stopped:
`systemctl --user stop autocode`, then `cp -p ~/.autocode/autocode.db ~/.autocode/autocode-backup.db`, then
`systemctl --user start autocode`.

## Operate

A restart of OpenCode is part of several procedures here: `opencode service restart` for the background service.
It closes open TUIs and cuts the turns that run on that machine; the agents' turns are resumed: by OpenCode's
background service itself, else by Autocode's resume prompt.

### Upgrade

The server and the plugin come from one binary and are tested together: bring every machine to the same version.

1. **Back up**, on the server machine: see [Back Up](#back-up).
2. **Keep the old binary**, in case you must go back:

   ```sh
   cp -p ~/.autocode/bin/autocode ~/.autocode/bin/autocode-old
   ```

3. **Find the flags of the last install.** `systemctl --user cat autocode` prints the unit. Its `ExecStart` line
   ends with the flags the service was installed with.
4. **Get the new release's binary** as in [Get the Binary](#get-the-binary), in a folder of its own, and run its
   `install` with the same flags, for example:

   ```sh
   ./autocode install --id home --listen localhost,tailscale:4848
   ```

   It replaces `~/.autocode/bin/autocode` and restarts the service. The data and the tokens stay. The new server
   brings the database to its own schema when it starts.
5. **Check:** `autocode info` shows the new version. A web UI page that is open reloads itself and shows it in its
   header, a page in front within seconds: see [Sign In and Behavior](#sign-in-and-behavior).
6. **On the server machine,** run `autocode plugin install` as in [Connect Each Machine](#connect-each-machine).
   OpenCode loads the new plugin by itself. If the command says that many folders are open, restart OpenCode first,
   then run it again. Do not repeat step 2 there: the binary is already the new one.
7. **On each other connected machine:** keep the old binary as in step 2, download the same release's archive for that
   machine, run `./autocode plugin install` with the same flags as before. With many folders open, do as in step 6.
8. **Check:** within a minute `autocode hosts` shows the new version under PLUGIN, for each host that is online. If
   one still shows the old version, restart OpenCode on its machine.

### Roll Back

An older binary never opens a database that a newer one has changed. It stops with a line like this in the log:

```
the database at /home/you/.autocode/autocode.db is at schema 21, newer than this autocode knows (20)
```

Going back needs the old binary that you kept. If the newer version changed the database, it also needs the backup
from before the upgrade, and what happened since that backup is lost. So try the old binary first. Run this on the
server machine.

1. Run the old binary's `install`, with the flags that `systemctl --user cat autocode` shows:

   ```sh
   ~/.autocode/bin/autocode-old install --id home --listen localhost,tailscale:4848
   ```

2. Check: `autocode info`. If it shows the old version, the newer version had not changed the database, and nothing
   is lost: go to step 5.
3. If `install` says "the service did not answer", and `journalctl --user -u autocode -n 20` shows the line above,
   put the backup back. Check first that it is from before the upgrade: `ls -l ~/.autocode/autocode-backup.db`
   shows its time.

   ```sh
   systemctl --user stop autocode
   cp -p ~/.autocode/autocode.db ~/.autocode/autocode-newer.db
   cp -p ~/.autocode/autocode-backup.db ~/.autocode/autocode.db
   rm -f ~/.autocode/autocode.db-wal ~/.autocode/autocode.db-shm
   systemctl --user start autocode
   ```

   The second line keeps the newer database, in case you go forward again. If you replaced a token after the backup,
   put the two token files back too, before the start: copy `admin.token.backup` over `admin.token`, and
   `consumer.token.backup` over `consumer.token`.
4. Check: `autocode info` shows the old version, and `journalctl --user -u autocode -n 20` shows no error.
5. On the server machine, run `autocode plugin install` as in [Connect Each Machine](#connect-each-machine): the
   binary there is the old one again. On each other connected machine, run `~/.autocode/bin/autocode-old plugin
   install` with the same flags as before. With many folders open, do as in [Upgrade](#upgrade), step 6.
6. Check: within a minute `autocode hosts` shows the old version under PLUGIN. If a host does not, restart OpenCode on
   its machine.

Without a backup from before the upgrade, a database that the newer version changed cannot go back: install the
newer binary again. Without `autocode-old`, download that release's binary (see
[Get the Binary](#get-the-binary)); a release before 1.3.3 has none and is built from its source.

### Move the Server

To move the server to another machine, copy its data and install it there with the same server ID. In this example
the server moves from `machine-a` to `machine-c`.

**During the move** agents keep working, but get no prompts, and their `autocode_*` tools answer with an error. The
plugins keep what they have to report, such as costs, in memory only: the restart of step 5 loses what was not
sent. So move the server while the agents are idle, or after Stop All.

1. **On `machine-a`,** note the flags of the install: `systemctl --user cat autocode`. Then stop the server:
   `systemctl --user stop autocode`.
2. **On `machine-c`,** make the home and copy the data into it:

   ```sh
   mkdir -p ~/.autocode && chmod 700 ~/.autocode
   scp -p 'machine-a:.autocode/autocode.db*' 'machine-a:.autocode/*.token' ~/.autocode/
   ```

   If `machine-a` has `~/.autocode/config.json`, copy it the same way; and its `~/.autocode/links/` folder, with
   `scp -rp`, if the server has links to other servers.
3. **On `machine-c`,** get the binary of the same release, as in
   [Connect Each Machine](#connect-each-machine), step 1. Install the server with the same ID, then keep it running
   after you log out:

   ```sh
   ./autocode install --id home --listen localhost,tailscale:4848
   sudo loginctl enable-linger $USER
   ```

   If `--listen` named an address of `machine-a`, give `machine-c`'s. The copied tokens stay valid: the server makes
   a token only if the database has none of that kind.
4. **Check:** `~/.autocode/bin/autocode info` there prints the same server ID. Sign in to the web UI at the new
   address, with the same admin token.
5. **On every connected machine,** run `plugin install` with the new address and the other flags as before, then
   restart OpenCode there. On `machine-c` itself the address is `http://127.0.0.1:4848`. An admin token that the
   client config already holds stays in it.

   ```sh
   autocode plugin install --url http://machine-c:4848 --server-id home \
     --consumer-token-file ~/.autocode/consumer.token
   ```

6. **Check:** `autocode hosts` lists the hosts as online again, once their folders are used.
7. **On `machine-a`,** remove the service: `~/.autocode/bin/autocode uninstall`. Then delete the old data in
   `~/.autocode/` there: `autocode.db*`, `autocode-backup.db`, `admin.token` and the two `.backup` files. Keep
   `client.json`, `consumer.token` and `bin/` if agents still run on that machine.

What changes with the machine:

- **Restarts and unloaded folders.** Autocode starts a background service that is gone, and loads an unloaded
  folder again, only on the server's own machine. After the move that is `machine-c`. The agents on `machine-a` are
  then in the position of any other machine: see
  [OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders).
- **The zone.** The `server.timezone` setting defaults to the server machine's zone. If the new machine is in another
  zone, the days of caps and costs move with it. To keep the old zone, set it:
  `autocode settings set server.timezone America/Los_Angeles`.
- **The ID.** Without `--id` and without `config.json`, the server ID is the machine's name, so it would change.
  Machines connected with `--server-id` then refuse the server.
- **Old shells.** Shells and commands that agents started before the move keep the old address.
- **Links.** A linked server still has the old address. Run `autocode link add` there again, with the new
  `--link-url` and that server's own copy of the token as the file: `--link-token-file
  ~/.autocode/links/home.token`. Until then its messages for this server wait, for up to 6 hours.

### Replace a Leaked Token

The old token stops working the moment you replace it. The command never prints a token.

| Token | Replace it with | What stops working at once | What you do next |
|---|---|---|---|
| an agent's session token | `autocode token rotate AGENT`, or **New Token** on the Agents tab | that session's old token | look at the commands that the agent left running: see below |
| the consumer token | `autocode token rotate --consumer` | the old consumer token, and every session token | give each other machine the new token: see below |
| the admin token | `autocode token rotate --admin` | the old admin token | sign in to the web UI again; then see below |

Run `--consumer` and `--admin` where you are the owner: normally on the server machine. The server saves the new
token in its file there, `~/.autocode/consumer.token` or `~/.autocode/admin.token` (mode 0600), and the command
prints that path. A session that is not registered has no ID to give to `token rotate AGENT`: replace the consumer
token instead.

**After `--consumer`**

1. On every other connected machine, copy the new file and install the plugin again with it:

   ```sh
   scp -p machine-a:.autocode/consumer.token ~/.autocode/consumer.token
   autocode plugin install --url http://machine-a:4848 --server-id home \
     --consumer-token-file ~/.autocode/consumer.token
   ```

2. Check: `autocode hosts` lists the hosts as online again, within about a minute.

- **No OpenCode restart is needed.** A running plugin takes the new token from the client config and reconnects by
  itself. Until a machine has the new token, its hosts are offline.
- **Why every session token stops too:** whoever held the consumer token could get a session token for any session.
  The plugins get new session tokens by themselves when they reconnect.

**After `--admin`**

1. Sign in to the web UI again, with the new token.
2. On each other machine whose client config holds the admin token: copy the new file there, and run
   `autocode plugin install` again with `--admin-token-file` and the other flags as before.
3. **If the admin token leaked, replace the consumer token too:** with the admin token one can make a new consumer
   token. Replace the admin token first.

**More to know**

- **Shells and commands.** A shell that a session opens after the replacement carries the new session token, and so
  does a wake's check. A command that an agent started before keeps the old one: its closing
  `autocode fire me ...` is refused. So ask each agent to look at the commands that it left running, or fire the
  wake yourself: `autocode fire AGENT WAKE`. This holds after `--consumer` and after `token rotate AGENT` alike.
- **This machine's client config.** If it holds the admin or the consumer token that you replaced, the command puts
  the new one into it. It does so only when that config has the same address as the command used. A config with
  `http://machine-a:4848` is left alone when the command ran with `http://127.0.0.1:4848`, and the command says so:
  run `autocode plugin install` again there.
- **If the command cannot write the client config,** it says so and ends with exit code 1. The server has replaced
  the token all the same: run `autocode plugin install` again on this machine.
- **One thing per command:** an agent, `--admin` or `--consumer`. Two of them together are a usage error.
- **Delete the copies** of the old token that you made by hand.

**A link token leaked**

Whoever holds it can send messages to the agents of either server under the names of the other server's agents,
and nothing else. Replace it on both servers:

1. Remove the link on both servers: `autocode link remove lab` on `machine-a`, `autocode link remove home` on
   `machine-b`. The old token stops working at once. Messages that wait for the other server are dropped, and
   their senders are told.
2. Delete the file that you made for the link, wherever a copy of it is left.
3. Set the link up again, as in [Links to Other Servers](#links-to-other-servers): the first `link add` makes a
   new token.

**The admin token is lost**

No command recovers it: the database holds only its hash.

- If `~/.autocode/admin.token` exists on the server machine, read it there.
- If the file is gone, but the client config of another machine still holds the admin token: run
  `autocode token rotate --admin` on that machine. The server saves a new file.
- If no copy is left, make the server create a new one. Run this on the server machine. It needs `sqlite3`:

  1. Back up: see [Back Up](#back-up).
  2. `systemctl --user stop autocode`
  3. `sqlite3 "$HOME/.autocode/autocode.db" "DELETE FROM tokens WHERE kind = 'admin'"`
  4. `systemctl --user start autocode`. At that start the server finds no admin token in the database, makes a new
     one, and saves it in `~/.autocode/admin.token`.

### Stop an Agent That Overspends

1. **See who spends:** the Costs tab, or `autocode costs`.
2. **Stop new prompts:** `autocode pause AGENT`, or **Pause** on the Agents tab. Its wakes and messages wait. Pause
   interrupts nothing: a turn that is running goes on to its end, and so do the Subagents that work for the agent.
   When a Subagent ends, OpenCode starts a turn of the agent with its result, also while the agent is paused.
3. **Stop the running turn**, if you cannot wait for its end. No Autocode command interrupts the turn of one agent.
   You have two ways:
   - interrupt it in OpenCode. The Agents tab shows the agent's machine and folder. There, start a TUI in that
     folder, open the session titled `@` and the agent's ID, and stop the turn as you stop any turn in OpenCode;
   - `autocode stop-all`, or **Stop All**. It pauses every agent. It interrupts every running turn, the Subagents
     that work for an agent, and the turn that OpenCode starts in an agent when its Subagent is stopped. Afterwards
     `autocode resume-all` ends those pauses; the agent that you paused in step 2 stays paused. The other agents
     lose their running turn: each goes on at its next wake or message.
4. **Cap it for the future:** `autocode settings set agent.daily_usd 20 --agent AGENT`. Past the cap the agent is paused
   after its turn, until the next day.
5. **End your pause** when you are ready: `autocode resume AGENT`. The cap still holds: an agent that is already
   past it today is paused by the cap after its next turn. Only a Resume of an agent that the cap itself paused
   switches the cap off for the rest of that day.

For a run of a job:

- **To end one run now,** cancel it: **Cancel Run** on the Jobs tab, or `autocode job cancel RUN` (1.6.8). Its turn is
  interrupted, and its place in the job is free: see [How a Run Ends](#how-a-run-ends).
- **To end all runs of a job that are older than some time,** make the job's time limit shorter than that. On the Jobs
  tab, **Edit** the job and set its Time Limit, for example to `20m`. Within seconds these runs fail as past their
  time limit. Then set the limit back.
- **To stop new runs** of a job, set it again with another trigger, or delete it: `autocode job delete NAME`.
  Deleting does not stop a run that is running: it goes on, with the time limit and the cost cap it started with.
- **Stop All** also pauses runs and interrupts their turns. An interrupted run is not finished. It keeps its job
  busy until its time limit, so scheduled runs are recorded as `skipped` meanwhile, unless a later turn finishes it
  or you cancel it.
  It also stops the last turn of a run that has called `finish` and still works.

Stop All interrupts turns, those of Subagents too. It does not look for commands that agents left running in the
background, such as a training command started with `nohup`: stop those yourself.

### Shrink the Database

Autocode has no command for this. The database is a plain SQLite file, so `sqlite3` can rebuild it without the
empty space. Run this on the server machine.

1. To keep less, lower `server.history_days` first, and wait a minute for the cleanup. This also deletes the messages
   older than that, those that still wait included.
2. Back up: see [Back Up](#back-up).
3. `systemctl --user stop autocode`
4. `sqlite3 "$HOME/.autocode/autocode.db" "VACUUM;"`
5. `systemctl --user start autocode`
6. Check: `autocode info` answers, and `ls -l ~/.autocode/autocode.db` shows the new size.

## Troubleshooting

Find the symptom, then follow its checks in order.

Where to look first:

| What | Where |
|---|---|
| the server's log | `journalctl --user -u autocode`, on the server machine |
| the plugin's log | `~/.autocode/logs/plugin.log`, on the agent's machine (see [Lines in the Plugin's Log](#lines-in-the-plugins-log)) |
| what happened to an agent | `autocode history --agent AGENT`, or the History tab |
| which hosts are connected | `autocode hosts`, or the Hosts tab |

### I Cannot Sign In

1. Use the admin token. The sign-in form refuses the consumer token and session tokens.
2. Read it again on the server machine: `cat ~/.autocode/admin.token`. Copy the whole line.
3. If it was replaced with `autocode token rotate --admin`, the old one no longer works: use the new file.
4. If the page does not load at all, the server is down or cannot be reached: `systemctl --user status autocode`
   on the server machine, and check the address and port.
5. If the file is gone: see "The admin token is lost" in [Replace a Leaked Token](#replace-a-leaked-token).

### The Server Does Not Start

The symptom: `autocode install` waits, then says "the service did not answer"; or the web UI does not load after an
upgrade. Read the log, `journalctl --user -u autocode -n 20`, and find its line here:

| The log says | Do this |
|---|---|
| `is at schema N, newer than this autocode knows` | this binary is older than the database: install the newer binary again, or [roll back](#roll-back) |
| a failure to listen on an address, or a port in use | another program holds the port, or `--listen` names an address that this machine does not have: free the port, or change `--listen` |
| `needs a port at the end`, `bad port in`, `is not a host name or IPv4 address` | `--listen` or the `server.listen` setting is written wrongly (see [Install the Server](#install-the-server)) |
| `the server ID from ... must be 1 to 255 characters` | fix `--id`, or the `id` in `~/.autocode/config.json` |
| `cannot read .../config.json` | `config.json` is not valid JSON: fix it or delete it |
| an SQL error right after an upgrade | the new version could not change the database. It changes it in numbered steps, and a step that fails is undone; steps before it stay. [Roll back](#roll-back): the old binary opens the database if no step had passed, and refuses it otherwise. Keep the log |

### Agents Did Not Come Back After a Reboot

The symptom: the machine was restarted or lost power, the server answers again, and its agents stay `offline`.

1. **Does anything wait for them?** Autocode starts OpenCode only for a host with something unfinished (see
   [A Power Cut or a Reboot](#a-power-cut-or-a-reboot)). An agent that was idle and has no wake has nothing: it
   comes back when you open its folder.
2. **Could Autocode start OpenCode?** `autocode history --kind host.load_failed` says when it could not, and why.
   "Failed to start server" means that it did not find OpenCode's binary: start OpenCode once yourself, with
   `opencode service restart` in a terminal. The plugin then writes down where the binary is, and Autocode starts
   it by itself from then on.
3. **Is it another machine than the server's?** Autocode cannot start OpenCode there: start it yourself.
4. **Is OpenCode not the background service?** For an `opencode serve` that is gone, the Inbox has an alert:
   start it yourself.

### A Host Is Offline Though OpenCode Runs

A host is one project folder, not the machine. So one machine can have online and offline hosts at once. A host goes
offline 65 seconds after the server last heard from its plugin.

1. **Was the folder unused for an hour?** OpenCode unloads it then, and its host goes offline. Start OpenCode in
   the folder, or send a prompt to one of its sessions. On the server's own machine Autocode loads the folder again
   by itself when the host has something unfinished. On every other machine it does not: see
   [OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders) for what keeps a folder loaded.
2. **Is the host marked "too old"?** See [A Host Is Marked "too old"](#a-host-is-marked-too-old).
3. **Can that machine reach the server?** Run `autocode hosts` there.
   - Exit code 3: the server cannot be reached. Check the network, Tailscale, and the `url` in
     `~/.autocode/client.json`.
   - "the server at ... is X, not Y": the client config expects another server ID.
   - `refused (unauthorized)`: the consumer token was replaced. Give that machine the new one: see
     [Replace a Leaked Token](#replace-a-leaked-token). No restart is needed for that.
4. **Read the plugin's log** on that machine: `tail ~/.autocode/logs/plugin.log`.
5. **Was OpenCode restarted after the first `autocode plugin install`?** If not, restart it:
   `opencode service restart`. This closes open TUIs and cuts the turns that run there; the agents' turns are
   resumed.

The row of a host whose folder is gone leaves by itself, a day after the host was last heard from
(`server.host_expire_after`). To remove it now: `autocode hosts rm HOST`.

### The Tools Are Missing

The symptom: an agent says that it has no `autocode_me` tool; or `autocode hosts` lists no host for the machine.

1. **Was a folder used?** OpenCode loads the plugin with a folder only when that folder is used. Open the folder in
   a TUI, or send a prompt.
2. **Is the plugin installed?** As the user that OpenCode runs as, on that machine,
   `ls ~/.config/opencode/plugins/autocode/` should list `index.js`. If OpenCode uses another config folder, look
   there: `$OPENCODE_CONFIG_DIR`, else
   `$XDG_CONFIG_HOME/opencode`. If the file is missing, run `autocode plugin install` (see
   [Connect Each Machine](#connect-each-machine)). OpenCode needs no entry in its config for it.
3. **Was OpenCode started before the install?** Restart it: `opencode service restart`.
4. **Did the plugin start?** `tail ~/.autocode/logs/plugin.log` on that machine. If there are no new lines at all,
   OpenCode did not load the plugin: look in OpenCode's own log, usually
   `~/.local/share/opencode/log/opencode.log`.

If the tools exist but answer `error: the Autocode server is not reachable`, the host is offline: see
[A Host Is Offline Though OpenCode Runs](#a-host-is-offline-though-opencode-runs).

If the tools answer that the operation timed out, though `autocode info` on that machine answers at once, look at how
many folders that OpenCode has loaded (`autocode hosts`). Through 1.6.8, more than about 250 of them left it no room for
other requests, its calls to models included: this happens when a script works in a new temp folder each time. Update
Autocode: since 1.6.9 all folders of an OpenCode share one waiting request to the server. OpenCode still keeps each
folder in memory for an hour after its last use, so let such a script use the same few folders again.

### A Host Is Marked "too old"

The symptom: "too old" on the Hosts tab or in `autocode hosts`; or a tool says "this OpenCode is v2.2.0; Autocode
needs v2.3.0 or later. Update OpenCode on this machine, then start it again."

1. Check the version on that machine: `opencode --version`.
2. Update that OpenCode to 2.3.0 or later, and start it again.
3. Check: `autocode hosts` shows the host online, without the mark.

Until then nothing on the hosts of that OpenCode is served:

- they are offline, and their sessions' tokens stop working;
- the `autocode_*` tools there answer with the reason above;
- their shells get no Autocode values;
- the Hosts tab keeps the mark, and shows such a host also when the **Offline** box is off.

You get one Inbox alert for the host and its version. Once closed, it does not come again for `server.history_days`. No
"OpenCode ... is gone" alert is raised for such a host.

### A Host Is Marked "no shell values"

The symptom: **no shell values** on the Hosts tab, and `no` under SHELL VALUES in `autocode hosts`; or a script in
an agent's shell fails with "this shell belongs to an OpenCode session but has no AUTOCODE_TOKEN".

Only the scripts that agents start are affected. The tools in the conversation work without shell values, and so do
the checks of wakes.

1. **If SHELL VALUES says `no`:** the plugin cannot reach the local API of its own OpenCode server, which it needs
   to set the values. Two kinds of OpenCode server are like that:
   - a private OpenCode server, which a TUI or `opencode run` starts for itself: with `--standalone`, or when the
     background service is turned off;
   - an `opencode serve` that was started without `--port`, or without a password. OpenCode reads the password
     from `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`.

   Stop that OpenCode. Then open the folder with the background service, which a TUI uses by default. Or start
   `opencode serve` with `--port`, and with one of the two variables set. The mark goes when the plugin starts in
   the folder again, in a server that it can reach.
2. **If it says `yes`:** the Autocode server could not be reached when that shell started, or the host is marked
   "too old". Open a new shell once the host is online.
3. **Meanwhile,** a script can pass a token with `--token-file` or `--token`.

### Lines in the Plugin's Log

`~/.autocode/logs/plugin.log`, on the agent's machine.

| Line | Means | Do this |
|---|---|---|
| `started for FOLDER as HOST` | the plugin runs for that folder | nothing |
| `connected to SERVER as HOST` | the host is online | nothing |
| `no client config: the plugin stays off` | `client.json` is missing or incomplete, so the tools are missing too | run `autocode plugin install` on that machine |
| `channel: ...; next try in N ms` | the server cannot be reached, or refused the token. The reason is in the line | check the network and the URL. After a token change, install the plugin again |
| `the client config has a new consumer token: using it` | the consumer token was replaced, and the plugin took the new one | nothing |
| `the server at URL is X, not Y` | the server's ID is not the `server_id` of the client config | fix the client config with `plugin install --server-id`, or the server's `--id` |
| `refused: this OpenCode is ...` | OpenCode is older than 2.3.0 | update OpenCode |
| `superseded by a newer instance of this host; waiting` | two OpenCode processes have the same folder open. The newest one holds the connection; the older takes over when it is gone | nothing: tools and shell values work in both |
| `no shell values for SESSION: ...` | the plugin could not set a session's shell values | see [A Host Is Marked "no shell values"](#a-host-is-marked-no-shell-values) |
| `more than 50000 events wait for the server: the oldest are dropped` | the server has been away for very long | bring the server back |

### A Wake Does Not Come

Run `autocode wakes AGENT`, or open the Wakes tab: it shows when the wake falls due next and when it was last fired.
Then check, in order:

1. **The agent's status**, in `autocode agents`. A `paused`, `offline` or `waiting` agent gets no prompts. For an
   agent in `error`, a wake comes with the next retry prompt.
2. **A long command.** A wake goes into a running turn at its next step, so a tool call that takes long holds it up.
   An `idle` wake waits for the turn's end.
3. **The check.** Exit 1 skips the wake quietly: History shows `wake.skipped`. A failed check shows
   `wake.check_failed`.
4. **`agent.min_interval`.** Was the last prompt, or the last one with a wake, less than `agent.min_interval` ago? The
   wake comes when it has passed.
5. **History:** `autocode history --agent AGENT --kind 'wake.*'` shows whether the wake fell due (`wake.due`).

### A Message Does Not Arrive

Run `autocode messages --from SENDER`: it lists what the sender sent, to whomever, with the newest 200 messages.
Read the STATE column. [Message States](#message-states) says what each state means.

1. **`queued`:** it waits. Look at the recipient's status in `autocode agents`: a paused, offline or `waiting` agent, or
   one in `error`, gets it later. A working agent gets it when the tool call that runs now ends. For an idle agent,
   `agent.min_interval` has not passed yet. A message to `SERVER/AGENT` waits for that server: `autocode links` shows
   the link's state and its last error.
2. **`processed`:** it arrived. With `(read)` or `(wait)` the agent took it with its own tool, so no prompt came.
3. **`dropped`:** the agent unregistered before it arrived. Send it again, to an agent that is registered. For
   `SERVER/AGENT`: the linked server did not take it within 6 hours, or refused it; History's
   `message.forward_failed` has the reason.
4. **Not listed:** the send was refused, for an unknown ID or a pattern that matches nobody; IDs are
   case-sensitive. Or the message is older than `server.history_days` and was deleted, even if it still waited.

### An Agent Is Not Idle or Working

| Status | Check |
|---|---|
| `offline` | Its host is offline: see [A Host Is Offline Though OpenCode Runs](#a-host-is-offline-though-opencode-runs). Or its session was deleted in OpenCode: move the ID and its wakes to a new session with `autocode agents register ID --session SES` |
| `waiting` | It has an open ask. `autocode inbox` shows it; TO says whether it went to another agent. Answer it. Its wakes and messages wait until then |
| `error` | Its last turn failed: `autocode agents AGENT --json` shows the error, and [A Failed Turn](#a-failed-turn) what Autocode does. If the error is not retried, fix the cause, then **Retry** or `autocode retry AGENT`. If it is retried without end, set `agent.retry_attempts`, or pause the agent |
| `paused` by `cap` | It passed `agent.daily_usd` today. It stays paused until the next day, until you raise the cap with `autocode settings set agent.daily_usd 20 --agent AGENT`, or until you resume it |
| `paused` by `owner` or `stop-all` | You paused it, or Stop All did. End the pause: `autocode resume AGENT`, or `autocode resume-all` |

### A Session Exists on Two Machines

The symptom: an alert "Host H has a copy of AGENT's session" (or "also has", while the agent's own host is offline)
in the Inbox; `session.claim_refused` in History; or an agent's prompts went to an old copy of its session on
another machine. A session that is exported on one machine
and imported on another keeps its ID, so both OpenCodes have it, and both report it to the server.

- **The holder keeps it.** The host that reported the session first holds it. While that host is online, a host on
  another machine cannot take the session: its hello, which lists its folder's sessions, changes nothing; its
  copy gets no token (`session_elsewhere`), so the copy cannot act for the agent; a turn, a question or a cost
  of the copy does not count. History says `session.claim_refused`, with the host that asked and the holder, at
  most once an hour; for an agent's session the Inbox gets one alert. A copy that got a token before 1.3.2 keeps
  it until the agent's token is replaced: `autocode token rotate AGENT`.
- **An agent's session never moves because another machine has it.** It moves to another machine only when it is
  used there (a turn of it, or a tool of it) while its holder is offline. Then History says `session.moved`, and
  the session's tokens of before end: what the first machine holds no longer acts for the agent. Between
  folders of one machine a session moves at once.
- **Deleting the copy is safe while the agent is on its own host.** Look at the Agents tab first: the agent's
  Host must be the machine that should have it, not the copy's. Then delete the copy on the other machine:
  `opencode session delete SESSION` there. A deletion counts from the holder's machine only, so the agent and
  its session stay.
- **If the copy holds the session** (the Agents tab shows the agent on the wrong machine), do not delete the
  copy first: its deletion would delete the agent's session.
  1. Stop the OpenCode that has the copy, and wait until its host is offline (65 seconds).
  2. On the right machine, write a prompt in the agent's session: that turn takes the session back. Check the
     agent's Host on the Agents tab.
  3. Only then delete the copy.
- **After a server start,** the hosts that were online before keep their sessions for 65 seconds, so that the
  first plugin to return does not take the sessions of one that has not returned yet.
- **Machines are told apart by their names.** Two machines with the same short host name count as one machine,
  and a session moves between them at once.

### Other Symptoms

| Symptom | Check |
|---|---|
| An agent seems to ignore Autocode | Ask it to load the `autocode` skill, or to call `autocode_me action=help` |
| A run failed | Its Inbox alert says why: `time limit`, `run cap`, `the session could not start`, or the error of its failed turn, with what OpenCode and the provider said of it (1.8.1). One that says itself that it failed told whoever it reports to (1.8.2): the Jobs tab has its words. Its session is kept for a day: see [How a Run Ends](#how-a-run-ends). A scheduled run that falls due while another is running is not a failure: it is `skipped` |
| An agent or a run spends too much | A run: cancel it, see [How a Run Ends](#how-a-run-ends). An agent: see [Stop an Agent That Overspends](#stop-an-agent-that-overspends). No command interrupts the turn of one agent |
| Registering says `id_taken` | The ID is registered already, to another session. Choose another ID, unregister the agent that holds it, or move the ID to the new session: `autocode agents register ID --session SES` (with `--force` when the old session still exists) |
| A tool says `session_gone` | The session was deleted in OpenCode. A deleted session never gets a token again: use a new session |
| A session's context grows without end | Is `agent.compact_at` `off` for it? `autocode settings --agent AGENT` shows it. Otherwise look in History: `session.compact.failed` says that OpenCode could not compact it, and why. A turn that never ends was not compacted through 1.6.3; from 1.6.4 it is told again three times and then compacted in its middle (`session.compacted` with `forced: true`) |
| OpenCode was restarted under a turn | Nothing to do if it is back: see [OpenCode Restarts and Unloaded Folders](#opencode-restarts-and-unloaded-folders) |
| A lock stays held | `autocode locks` shows the holder and when the hold runs out. It is freed then, or at once with `autocode locks release NAME AGENT`. Unregistering an agent releases its locks |
| The database file is large | It never shrinks by itself: see [What the Database Keeps](#what-the-database-keeps) and [Shrink the Database](#shrink-the-database) |
| The CLI says "the server at ... is X, not Y" | The address answers with another server ID than expected. No token was sent. Fix `--url`, or the expected ID |
| The CLI says "in an agent's shell the CLI has only me, fire, send and batch" | You ran an owner command in an agent's shell. Run it in your own terminal, or pass `--token` |
| The CLI prints `refused (unauthorized)` | The token is not accepted: it was replaced, or the client config points at another server |

## Development

To build Autocode from source, run its tests or change it, see [`DEVELOPMENT.md`](DEVELOPMENT.md): the layout of the
repository, the build, the test suites and the CI scripts.
