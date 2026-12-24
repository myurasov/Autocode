/*
 * `autocode plugin install` and `uninstall`: the plugin bundle into OpenCode's
 * global plugin folder, and the machine's client config (client.json in the
 * Autocode home) with the server URL and tokens.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { apiCall, machineName, shownVersion } from "@autocode/shared"
import { CliError, type Parsed } from "./args.ts"
import { asks, canAsk } from "./asks.ts"
import { autocodeHome, readClientConfig, writeClientConfig } from "./connect.ts"
import bundle from "./generated/plugin.ts"
import { copySelf, ownBinary } from "./install.ts"

export function opencodeConfigDir(flag?: string): string {
  if (flag) return flag
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR
  return join(
    process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
    "opencode",
  )
}

function pluginBundle(): string {
  if (!bundle)
    throw new CliError(
      "this autocode has no plugin bundle inside; build it with " +
        "bun cli/build.ts",
    )
  return bundle
}

function secret(args: Parsed, name: string): string | undefined {
  const file = args.flags[`${name}-file`]
  if (file) return readFileSync(file, "utf8").trim()
  return args.flags[name]
}

/*
 * When the plugin's file changes, OpenCode loads it again in every folder
 * that it has open, all at once, and with it the plugins that it sets up
 * after it; it answers nothing until that is done. Measured with 2.4.5 and a
 * large second plugin: silent for 1.4 s with 50 folders, 5 s with 100, 43 s
 * with 300. On a busy machine with 309 its clients took it for dead and
 * replaced it, and 16 turns were cut. So the plugin changes with more folders
 * open than this only on a yes (1.6.11; the owner, 2026-12-24).
 */
const MANY_FOLDERS = 50

/*
 * How many folders this machine's OpenCodes have open, as the server knows
 * them: those that have the plugin. For a minute it also has those of an
 * OpenCode that has ended: its process tells. A server that does not say
 * holds nothing up.
 */
async function openFolders(url: string, token: string): Promise<number> {
  const here = machineName()
  const res = await apiCall(
    url,
    token,
    "GET",
    "/v1/hosts",
    undefined,
    5000,
  ).catch(() => undefined)
  const hosts: any[] = Array.isArray(res?.hosts) ? res.hosts : []
  return hosts.filter(
    (h) => h.online && h.machine === here && !hasEnded(h.process_pid),
  ).length
}

// Whether a process of this machine is gone (an older plugin names none).
function hasEnded(pid: unknown): boolean {
  if (typeof pid !== "number") return false
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ESRCH"
  }
}

/*
 * Whether the plugin may change now: with many folders open only with --yes,
 * or on a yes typed at the terminal.
 */
async function mayChange(
  open: number,
  args: Parsed,
  verb: "Install" | "Remove",
): Promise<boolean> {
  if (open <= MANY_FOLDERS || args.switches.has("yes")) return true
  const why = [
    `OpenCode has ${open} folders open on ${machineName()}. When the plugin ` +
      "changes, OpenCode",
    "loads it again in all of them at once, other plugins with it, and " +
      "answers nothing",
    "until that is done. With a large plugin among them that took about a " +
      "second for",
    "50 folders and 43 seconds for 300. It can cut turns that are running.",
    "",
    "Better: restart OpenCode first (opencode service restart). That leaves " +
      "few",
    "folders open, and Autocode resumes the turns that it cuts. Or wait: " +
      "OpenCode",
    "closes a folder an hour after its last use.",
  ].join("\n")
  if (!canAsk())
    throw new CliError(
      `${why}\n\nNothing is changed. The same command with --yes ` +
        `${verb.toLowerCase()}s the plugin all the\nsame.`,
    )
  console.log(why)
  if (await asks(`\n${verb} the plugin now all the same? [y/N] `)) return true
  console.log("Nothing is changed.")
  return false
}

export async function pluginInstall(args: Parsed): Promise<number> {
  const url = args.flags.url
  const consumer = secret(args, "consumer-token")
  if (!url || !consumer)
    throw new CliError(
      "usage: autocode plugin install --url <server url> " +
        "--consumer-token <token> | --consumer-token-file <file> " +
        "[--server-id <id>] " +
        "[--admin-token <token> | --admin-token-file <file>] " +
        "[--opencode-config-dir <dir>] [--yes]",
      2,
    )
  const info = await apiCall(url, undefined, "GET", "/v1/info", undefined, 5000)
  const expected = args.flags["server-id"]
  if (expected && info.id !== expected)
    throw new CliError(`the server at ${url} is ${info.id}, not ${expected}`)
  await apiCall(url, consumer, "GET", "/v1/whoami", undefined, 5000).then(
    (who) => {
      if (who.kind !== "consumer")
        throw new CliError(
          `the token given as consumer token is a ${who.kind} token`,
        )
    },
    (err) => {
      throw new CliError(
        `the server refused the consumer token: ${(err as Error).message}`,
      )
    },
  )
  const dir = join(
    opencodeConfigDir(args.flags["opencode-config-dir"]),
    "plugins",
    "autocode",
  )
  const file = join(dir, "index.js")
  const text = pluginBundle()
  const had = existsSync(file) ? readFileSync(file, "utf8") : undefined
  const to = url.replace(/\/+$/, "")
  const before = readClientConfig()
  /*
   * The same plugin for the same server: its file is left alone, since
   * writing the same text makes OpenCode load it again too. A new token it
   * reads by itself; its server's address and ID only as it is loaded.
   */
  const same =
    had === text &&
    before.url === to &&
    (!expected || before.server_id === expected)
  const open = same ? 0 : await openFolders(url, consumer)
  if (!(await mayChange(open, args, "Install"))) return 1
  if (!same) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(`${file}.new`, text)
    renameSync(`${file}.new`, file)
  }
  const config = writeClientConfig({
    url: to,
    consumer_token: consumer,
    server_id: expected,
    admin_token: secret(args, "admin-token"),
  })
  // the binary where this machine's agents find it (their shells' PATH)
  const binary = ownBinary(process.execPath, autocodeHome())
  if (binary) copySelf(binary)
  console.log(
    `plugin installed in ${dir}${same ? " (the same as before)" : ""}`,
  )
  if (binary) console.log(`autocode copied to ${binary}`)
  console.log(
    `client config ${config} points at ${info.id} ` +
      `${shownVersion(info.version)} (${url})`,
  )
  if (had === undefined)
    console.log(
      "OpenCode loads it with each workspace folder; restart running " +
        "OpenCode servers to pick it up",
    )
  else if (!same)
    console.log(
      "OpenCode loads it by itself" +
        (open > MANY_FOLDERS
          ? `, in ${open} open folders at once: it may answer nothing for a ` +
            "while"
          : ""),
    )
  return 0
}

// The same by the server of the client config. When the config has that
// server's ID, no other one gets the token.
async function openHere(): Promise<number> {
  const { url, consumer_token, server_id } = readClientConfig()
  if (!url || !consumer_token) return 0
  if (server_id) {
    const info = await apiCall(
      url,
      undefined,
      "GET",
      "/v1/info",
      undefined,
      5000,
    ).catch(() => undefined)
    if (info?.id !== server_id) return 0
  }
  return openFolders(url, consumer_token)
}

export async function pluginUninstall(args: Parsed): Promise<number> {
  const dir = join(
    opencodeConfigDir(args.flags["opencode-config-dir"]),
    "plugins",
    "autocode",
  )
  const existed = existsSync(dir)
  const sure = !existed || args.switches.has("yes")
  if (!sure && !(await mayChange(await openHere(), args, "Remove"))) return 1
  rmSync(dir, { recursive: true, force: true })
  console.log(existed ? `removed ${dir}` : `no plugin at ${dir}`)
  return 0
}
