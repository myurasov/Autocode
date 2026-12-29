#!/usr/bin/env bun
/*
 * The `autocode` command, one binary for the server (`autocode serve`) and the
 * owner's CLI: reads the command line, runs the command, and turns errors into
 * exit codes (1 refused or failed, 2 wrong usage, 3 the server cannot be
 * reached).
 */
// first of all: the runtime's crash reporter is switched off (quiet.ts)
import "./quiet.ts"
import { join } from "node:path"
import { startServer } from "@autocode/server"
import {
  ApiError,
  AutocodeError,
  shownVersion,
  Unreachable,
  VERSION,
} from "@autocode/shared"
import { CliError, type Parsed, parseArgs } from "./args.ts"
import { batch } from "./batch.ts"
import {
  agents,
  costs,
  history,
  hosts,
  info,
  settings,
  token,
} from "./commands.ts"
import { autocodeHome, inAgentShell, tokenFromFile } from "./connect.ts"
import { fallback } from "./fallback.ts"
import webFiles from "./generated/web.ts"
import { install, uninstall } from "./install.ts"
import { link, links } from "./links.ts"
import { checkOptions, wantsHelp } from "./options.ts"
import { pluginInstall, pluginUninstall } from "./plugin.ts"
import {
  answer,
  fire,
  inbox,
  job,
  locks,
  me,
  messages,
  model,
  pause,
  resumeAll,
  retry,
  send,
  stopAll,
  wake,
  wakes,
} from "./tier0b.ts"
import { windows } from "./windows.ts"

const USAGE = `usage: autocode <command> [flags]

Set Up
  serve [--id ID] [--listen ADDRESSES] [--data DIR]
                             run the server in the foreground
  install [--id ID] [--listen ADDRESSES] [--data DIR]
                             install the server as a systemd user service
                             and start it (Linux); the binary goes to
                             ~/.autocode/bin/autocode
  uninstall                  remove the service; the binary and data stay
  plugin install --url URL --consumer-token-file FILE
      [--admin-token-file FILE] [--server-id ID] [--opencode-config-dir DIR]
      [--yes]                connect this machine's OpenCode: the plugin,
                             the client config, and the binary copied to
                             ~/.autocode/bin/autocode. --admin-token-file
                             is for the owner's commands on a machine other
                             than the server's. --consumer-token TOKEN and
                             --admin-token TOKEN take a token itself. With
                             more than 50 folders open in OpenCode it asks
                             first, or needs --yes
  plugin uninstall [--opencode-config-dir DIR] [--yes]
                             remove the plugin; the client config stays.
                             It asks first as plugin install does
  version                    this binary's version (also --version, -v)
  help                       this text (also --help, -h; after a command
                             too, which then does nothing)

Look
  info                       the server's ID and version
  hosts                      the OpenCode folders that have connected:
                             online or not, OpenCode's and the plugin's
                             version
  agents [PATTERN]           agents: status, spend today, context; and
                             the errors of those whose turns failed
  costs [--match PATTERN] [--days N]
                             every agent's spend, daily cap and context,
                             its shares by kind (cache writes, cache
                             reads, input, output) and its Subagents';
                             --days N: over the last N days
  costs AGENT [--days N]     one agent's spend: by kind, by what started
                             the turn, and per day
  costs account AGENT        count what its session spent before it
                             registered (once; for an agent that registered
                             before v1.1.0-rc3)

Agents
  agents register AGENT --session SESSION [--description TEXT] [--force]
                             give a session an agent ID; --force takes the
                             ID from a session that still exists
  agents rm AGENT            unregister an agent; its history stays
  agents rename AGENT NEW-ID
                             rename an agent in place: everything of its
                             comes along, and the old ID forwards
  pause AGENT                send it no new prompts; a running turn goes on
  resume AGENT               resume a paused agent
  retry AGENT                retry an agent in the error state now
  model AGENT [MODEL] [--effort EFFORT]
                             set an agent's model, its effort, or both
                             (MODEL: provider/model; a new model without
                             --effort gets none; --effort "" for none);
                             with neither, print them as they are. It
                             answers once the agent's machine has set it
  stop-all                   pause every agent and interrupt their turns,
                             and their Subagents
  resume-all                 resume the agents that stop-all paused

Wakes
  wakes [AGENT]              every wake, or one agent's
  wake set AGENT NAME --trigger TRIGGER --text TEXT [--check COMMAND]
      [--check-timeout DURATION]
                             set or replace a wake
  wake cancel AGENT NAME     remove a wake
  fire AGENT WAKE [--text TEXT]
                             deliver a wake now

Messages and Inbox
  send TO TEXT... [--subject SUBJECT] [--reply-to ID] [--buffer]
       [--answer-by TIME [--remind]] [--replaces ID]
                             send a message as the owner; TO: an agent ID,
                             a pattern or a comma list. --buffer: not urgent,
                             it comes with others; --answer-by 22:30 or 40m:
                             you get an alert without an answer by then,
                             --remind: the agent is reminded before
  messages [--from PATTERN] [--to PATTERN]
                             the newest 200 messages, with their state
  messages read ID           one message, whole
  messages close ID [--text WHY]
                             take back one that you sent, while it waits, or
                             stop waiting for its answer
  inbox [--all] [--match PATTERN]
                             the open Inbox items; --all: closed ones too;
                             --match: only those of matching agents
  answer ID TEXT...          answer a message, a question, a permission
                             (once, always, reject) or an approval
  inbox close ID             close a message or an alert; an ask (ask_...)
                             too: its agent stops waiting
  inbox close --all [--match PATTERN]
                             close every open message and alert; asks stay

Locks
  locks [PATTERN]            every lock, with its holders and its queue
  locks release NAME AGENT   end an agent's hold, or its place in the queue

Jobs
  job set NAME --host HOST --model PROVIDER/MODEL --prompt TEXT
      --trigger TRIGGER [--to TO] [--description TEXT] [--variant VARIANT]
      [--agent OPENCODE_AGENT] [--timeout DURATION] [--run-usd DOLLARS]
      [--max-runs N] [--keep-session]
                             set or replace a job (--max-runs: how many of
                             its runs may work at the same time; 1)
  job list                   the jobs, with their next and last runs
  job run NAME [--text TEXT]
                             start a run now
  job cancel RUN [--text WHY]
                             end a run now, with no result
  job runs [NAME]            the runs: who started each, state, cost, result
  job delete NAME            delete a job
  job delete-session RUN     delete the session that a failed run left
  batch start JOB --texts FILE [--at-once N] [--usd DOLLARS] [--tell STEPS]
                             a run of JOB for each text (FILE: one a line, or
                             a JSON list; - from a pipe), at most N at a time;
                             DOLLARS: a ceiling for all (it says which it has,
                             or that it has none); one notice at the end,
                             and at STEPS: "first 4, every 25%, failed"
  batch list [--job JOB]     the batches: state, runs, cost
  batch show ID              one, with a line for each run
  batch set ID [--at-once N] [--usd DOLLARS] [--tell STEPS] [--go-on]
                             change one that works; --go-on: one that holds
                             after 5 failed runs goes on
  batch cancel ID [--text WHY] [--running]
                             what has not started never does; --running: the
                             runs that work are cancelled too
  batch save ID DIR          write every result into a file in DIR/ID

Settings and History
  settings                   every setting, the rules, agents' own values
  settings --agent AGENT     the values one agent gets, and from where
  settings set KEY VALUE [--agent AGENT | --match PATTERN]
  settings unset KEY [--agent AGENT | --match PATTERN]
                             set or clear a value: a server.NAME on
                             the server; an agent.NAME for all agents,
                             one agent, or the agents a pattern matches
  settings set KEY VALUE --match PATTERN [--first | --before OTHER]
                             a pattern's rule in its place: the first
                             rule that matches an agent holds, and a new
                             one goes last
  settings move PATTERN --first | --last | --before OTHER
                             move a rule
  fallback                   the model fallback's table: which model takes
                             a model's place when it keeps failing, and
                             each model's state
  fallback set MODEL SUBSTITUTE [--shift N] [--effort EFFORT]
                             set a row (MODEL, SUBSTITUTE: provider/model;
                             --shift: the effort moves -2, -1, 0, +1 or +2
                             steps; --effort: what an agent without an
                             effort gets)
  fallback set MODEL SUBSTITUTE --always EFFORT
                             set a row whose substitute runs with that
                             effort for every agent, whatever it had (for
                             efforts with names of their own)
  fallback rm MODEL          remove a model's row
  fallback down MODEL        mark a model down by hand (it needs a row): its
                             agents move at their first failed turn
  fallback up MODEL          mark it up: the agents away from it go back
  fallback defaults [--yes]  propose a row for each model that an agent
                             runs on and that has none, from the models
                             OpenCode offers on the agents' machines: the
                             same model through another provider, else the
                             nearest of its line. On a terminal it asks
                             before it writes; elsewhere --yes writes them
  windows                    the models' windows as Autocode learned them
                             from what the models refused, and the cap
                             each puts on agent.compact_at
  windows clear MODEL        forget what was learned of a model's window
  history [--agent AGENT] [--kind KIND] [--since TIME] [--until TIME]
      [--limit N]            what happened, newest first: 100 entries, or
                             N (up to 1000)
  hosts rm HOST              remove an offline host's record now; the others
                             go by themselves after
                             server.host_expire_after

Links to Other Servers
  An agent writes to a linked server's agent as SERVER/AGENT.
  links                      the linked servers: state, last contact, the
                             messages that wait for each
  link add SERVER --link-url URL --link-token-file FILE
                             link this server to SERVER, which answers at
                             URL; FILE holds the token both servers share
                             (made here when it is not there). Then copy
                             FILE to SERVER and run link add there
  link remove SERVER         end the link; what waits for it is dropped

Tokens
  Three forms; give an agent or one flag, never two of them:
  token rotate AGENT         replace an agent's session token; a command
                             it started earlier keeps the old one
  token rotate --admin       replace the admin token; the new one is saved
                             on the server (admin.token), never printed
  token rotate --consumer    replace the consumer token (consumer.token);
                             every session token ends with it; then run
                             plugin install again on every other machine

In an Agent's Shell
  A script that an agent starts acts as that agent. It finds autocode by
  name where hosts says yes under SHELL VALUES. Only these commands work
  there, besides info, serve, install, uninstall and plugin:
  me                         this agent's registration and status
  fire me|AGENT WAKE [--text TEXT]
                             deliver one of this agent's wakes now, or
                             another agent's
  send TO TEXT... [--subject SUBJECT] [--reply-to ID] [--report]
       [--buffer] [--answer-by TIME [--remind]] [--replaces ID]
                             send a message; TO may also be owner
                             (--report: to the owner, needing no answer;
                             --buffer: not urgent, it comes with others;
                             --answer-by 22:30 or 40m: you are told without
                             an answer by then)

Flags Everywhere (but serve, install, uninstall and plugin have their own)
  A flag or a word that a command does not know is refused, and nothing is
  done. After a lone -- everything is a word, also one that begins with --.
  --json                     print the data as JSON, not as a table
  --url URL                  the server's address
  --token TOKEN              the token to use
  --token-file FILE          the token to use, read from a file (it then
                             does not show in the process list)
  --server-id ID             refuse a server that has another ID

Environment
  AUTOCODE_URL               the server's address, without --url
  AUTOCODE_TOKEN             the token to use, without --token and
                             --token-file
  AUTOCODE_SERVER_ID         the server ID to expect, without --server-id
  AUTOCODE_HOME              the Autocode home, in place of ~/.autocode
  AUTOCODE_CONFIG            the client config, in place of client.json
                             in the home
  With no token given: the client config's admin token; on the server's
  own machine its admin.token; else the client config's consumer token.

AGENT is an agent's ID, like kaggle:lead. PATTERN matches IDs with *, like
kaggle:*; several are separated by commas.
Exit codes: 0 done, 1 refused or failed, 2 wrong usage, 3 server unreachable.`

// The machine's own setup: no token of the CLI's is used.
const SETUP_COMMANDS = new Set(["serve", "install", "uninstall", "plugin"])
// What a script in an agent's shell may run.
const SHELL_COMMANDS = new Set([
  "me",
  "fire",
  "send",
  "batch",
  "info",
  "serve",
  "install",
  "uninstall",
  "plugin",
])

async function serve(args: Parsed): Promise<number> {
  const f = args.flags
  const server = await startServer({
    web: f["web-dir"]
      ? { dir: f["web-dir"] }
      : Object.keys(webFiles).length
        ? { files: webFiles }
        : undefined,
    dataDir: f.data ?? autocodeHome(),
    id: f.id,
    listen: f.listen ? [f.listen] : undefined,
    pollWait: f["poll-wait"] ? Number(f["poll-wait"]) : undefined,
    offlineAfter: f["offline-after"] ? Number(f["offline-after"]) : undefined,
    presetTokens: {
      admin: process.env.AUTOCODE_ADMIN_TOKEN || undefined,
      consumer: process.env.AUTOCODE_CONSUMER_TOKEN || undefined,
    },
  })
  console.log(
    `autocode ${shownVersion(VERSION)}, server ${server.id}, listening on ` +
      `${server.urls.join(", ") || "(no address yet)"}`,
  )
  const made = server.firstStartTokens
  if (made) {
    const dir = f.data ?? autocodeHome()
    const files = [
      made.admin && join(dir, "admin.token"),
      made.consumer && join(dir, "consumer.token"),
    ]
      .filter(Boolean)
      .join(" and ")
    // Shown once, and only on a terminal: a service's output goes to a log that
    // keeps it.
    if (process.stdout.isTTY) {
      console.log(
        "first start: the owner's new tokens, shown once " +
          `(also saved 0600 in ${files}):`,
      )
      if (made.admin) console.log(`  admin token:    ${made.admin}`)
      if (made.consumer) console.log(`  consumer token: ${made.consumer}`)
    } else
      console.log(
        `first start: the owner's new tokens are saved 0600 in ${files}`,
      )
  }
  const stop = async () => {
    await server.stop()
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  await new Promise(() => {})
  return 0
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    command === "help"
  ) {
    console.log(USAGE)
    return 0
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(shownVersion(VERSION))
    return 0
  }
  const args = parseArgs(rest)
  // (before anything is done: `stop-all --help` paused every agent)
  if (wantsHelp(command, args)) {
    console.log(USAGE)
    return 0
  }
  checkOptions(command, args)
  // --token-file counts as --token (not for the machine's own setup
  // commands, which take no token)
  if (!SETUP_COMMANDS.has(command)) tokenFromFile(args)
  /*
   * A script in an agent's shell acts as that agent with me, fire, send and
   * (1.8.0) batch only (the owner, 2026-11-07); a token passed with --token or
   * --token-file decides for itself, and the machine's own setup commands
   * stay.
   */
  if (inAgentShell() && !args.flags.token && !SHELL_COMMANDS.has(command))
    throw new CliError(
      "in an agent's shell the CLI has only me, fire, send and batch (and " +
        "the machine's own setup: info, serve, install, uninstall, plugin); " +
        "in the conversation, use the autocode_* tools",
      2,
    )
  switch (command) {
    case "serve":
      return serve(args)
    case "install":
      return install(args)
    case "uninstall":
      return uninstall()
    case "plugin": {
      const [sub] = args.words
      if (sub === "install") return pluginInstall(args)
      if (sub === "uninstall") return pluginUninstall(args)
      throw new CliError("usage: autocode plugin install|uninstall ...", 2)
    }
    case "info":
      return info(args)
    case "agents":
      return agents(args)
    case "hosts":
      return hosts(args)
    case "links":
      return links(args)
    case "link":
      return link(args)
    case "token":
      return token(args)
    case "settings":
      return settings(args)
    case "history":
      return history(args)
    case "costs":
      return costs(args)
    case "me":
      return me(args)
    case "wakes":
      return wakes(args)
    case "wake":
      return wake(args)
    case "fire":
      return fire(args)
    case "send":
      return send(args)
    case "messages":
      return messages(args)
    case "inbox":
      return inbox(args)
    case "answer":
      return answer(args)
    case "pause":
      return pause(args, false)
    case "resume":
      return pause(args, true)
    case "retry":
      return retry(args)
    case "model":
      return model(args)
    case "fallback":
      return fallback(args)
    case "windows":
      return windows(args)
    case "locks":
      return locks(args)
    case "batch":
      return batch(args)
    case "job":
      return job(args)
    case "stop-all":
      return stopAll(args)
    case "resume-all":
      return resumeAll(args)
    default:
      throw new CliError(`unknown command: ${command}\n\n${USAGE}`, 2)
  }
}

try {
  process.exit(await main(process.argv.slice(2)))
} catch (err) {
  if (err instanceof CliError) {
    console.error(err.message)
    process.exit(err.code)
  }
  if (err instanceof Unreachable) {
    console.error(err.message)
    process.exit(3)
  }
  if (err instanceof ApiError) {
    console.error(`refused (${err.code}): ${err.message}`)
    process.exit(1)
  }
  if (err instanceof AutocodeError) {
    console.error(err.message)
    process.exit(1)
  }
  console.error(String((err as Error)?.stack ?? err))
  process.exit(1)
}
