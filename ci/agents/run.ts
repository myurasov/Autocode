/*
 * The agents suite (tier 0b2): real models in real OpenCode sessions must use
 * Autocode correctly in common cases, from a plain request: register; set a
 * reminder and act on it; poll in work hours with a check; have a background
 * job wake them; run a loop spaced from the end of each run; ask the owner and
 * follow the answer; answer another agent's question (tier 0d); ask for an
 * approval and follow it (tier 0d); ask another agent and act on the reply
 * that comes in a prompt after its turn (Phase 1); start a job's run and use
 * its result, and have a job's runs answer its question, permission and
 * approval (job:<name>; the owner, 2026-11-09); propose a job of its own,
 * which the owner approves, then run it (rc2); change one setting of its job
 * without undoing what the owner changed of it (1.6.7); do what a wake asks
 * that comes into its running turn, and end its work (1.9.0). With the tools,
 * never the CLI (but in a job's own command) or the API, and without reading
 * the plugin's code.
 *
 * Runs on the host, not in Docker: the provider's key is in the owner's
 * OpenCode config. An Autocode server from the source on a scratch data
 * folder, and an `opencode serve` with a scratch HOME, config (the provider
 * block copied there, 0600), data and state folders, the plugin and an
 * `autocode` shim from the source; the models' shells and the checks run with
 * that HOME and a short environment. The scratch folders (the copy of the
 * key with them) are deleted at the end, on SIGTERM and SIGINT too. Model and
 * scenario pairs run in parallel; the summary and results.json go to --out.
 *
 *   bun ci/agents/run.ts --out DIR [--models a,b] [--scenarios x,y]
 *     [--concurrency 12] [--turn-minutes 8]
 *     [--opencode PATH] [--opencode-version VERSION]
 *
 * --opencode: the OpenCode binary to run (default: the installed one,
 * ~/.opencode/bin/opencode); the run says which version it is, and with
 * --opencode-version refuses another (ci/run.sh passes both: the run's
 * version, and a binary of it from ci/opencode-bin.sh).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { JOB_SETTINGS } from "@autocode/shared"
import {
  afterFire,
  fireOnlyWake,
  firesWake,
  middayDate,
  misuseOf,
  providerBlocks,
  readJsonc,
} from "./checks.ts"
import { workHours } from "./schedule.ts"

const root = resolve(import.meta.dir, "../..")
const { values: opt } = parseArgs({
  options: {
    out: { type: "string" },
    models: { type: "string" },
    scenarios: { type: "string" },
    concurrency: { type: "string", default: "12" },
    "turn-minutes": { type: "string", default: "8" },
    opencode: { type: "string" },
    "opencode-version": { type: "string" },
  },
})
const opencodeBin = resolve(
  opt.opencode ?? join(homedir(), ".opencode/bin/opencode"),
)
const out = resolve(opt.out ?? join(root, "__out", "agents"))
mkdirSync(out, { recursive: true })
const turnMs = Number(opt["turn-minutes"]) * 60_000
const list = (text: string | undefined) =>
  (text ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)

interface ModelDef {
  name: string
  model: string
  variant?: string
}
const wantModels = list(opt.models ?? process.env.AGENT_MODELS)
const models = (
  JSON.parse(readFileSync(join(root, "ci/agents/models.json"), "utf8"))
    .models as ModelDef[]
).filter((m) => !wantModels.length || wantModels.includes(m.name))

const runLog = join(out, "run.log")
function log(line: string) {
  const stamped = `${new Date().toISOString().slice(11, 19)} ${line}`
  console.log(stamped)
  writeFileSync(runLog, `${stamped}\n`, { flag: "a" })
}

// The environment without this session's own OpenCode and Autocode values.
// A short environment: the owner's locale, terminal and way to the network
// (proxies, certificates), nothing else of it (no keys, tokens or sockets),
// plus `extra`.
const KEPT = new RegExp(
  "^(LANG|LC_\\w+|TERM|TZ|USER|LOGNAME|(https?|no|all)_proxy|" +
    "(HTTPS?|NO|ALL)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR))$",
)

function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && KEPT.test(k)) env[k] = v
  return { ...env, ...extra }
}

function freePort(): number {
  const s = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  })
  const port = s.port
  s.stop(true)
  return port
}

async function http(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<any> {
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
  })
  const text = await res.text()
  let body: any = text
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {}
  if (!res.ok)
    throw new Error(`${init.method ?? "GET"} ${url}: ${res.status} ${text}`)
  return body && typeof body === "object" && "data" in body ? body.data : body
}

async function until<T>(
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: unknown
  for (;;) {
    try {
      const v = await fn()
      if (v) return v as T
    } catch (err) {
      last = err
    }
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ""}`)
    await Bun.sleep(1000)
  }
}

// --- the isolated Autocode server and OpenCode -----------------------------

const runId = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)
const tmp = `/tmp/opencode/agents-ci-${runId}`
const dirs = {
  server: join(tmp, "server"),
  home: join(tmp, "home"),
  config: join(tmp, "config"),
  xdgConfig: join(tmp, "xdg-config"),
  data: join(tmp, "data"),
  state: join(tmp, "state"),
  bin: join(tmp, "bin"),
  // a `date` at midday of a workday, for the wakes' checks
  clock: join(tmp, "clock"),
  work: join(tmp, "work"),
  // HOME for OpenCode, the models' shells and the checks: not the owner's
  user: join(tmp, "user"),
}
for (const d of [tmp, ...Object.values(dirs)])
  mkdirSync(d, { recursive: true, mode: 0o700 })
// where ci/run.sh finds the scratch folder if this run is killed
if (process.env.AGENTS_SCRATCH_NOTE)
  writeFileSync(process.env.AGENTS_SCRATCH_NOTE, tmp)
const bun = process.execPath
const main = join(root, "cli/src/main.ts")
const PATH = [
  dirs.bin,
  dirname(bun),
  dirname(opencodeBin),
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
].join(":")
writeFileSync(
  join(dirs.bin, "autocode"),
  `#!/bin/sh\nexec ${bun} ${main} "$@"\n`,
)
chmodSync(join(dirs.bin, "autocode"), 0o755)

const procs: ReturnType<typeof Bun.spawn>[] = []
function stop() {
  for (const p of procs) p.kill()
}

// The owner's OpenCode config: only the provider block the models need, the
// permission settings (nothing may stop to ask), never logged.
function opencodeConfig(): unknown {
  const file = join(homedir(), ".config/opencode/opencode.jsonc")
  const owner = readJsonc(readFileSync(file, "utf8"))
  const providers = new Set(models.map((m) => m.model.split("/")[0]!))
  return {
    $schema: "https://opencode.ai/config.json",
    model: models[0]?.model,
    update: "disable",
    share: "disabled",
    // from `providers` or the older `provider`, where the owner keeps it
    ...bareToo(providerBlocks(owner, providers)),
    ...(owner.yolo !== undefined ? { yolo: owner.yolo } : {}),
    ...(owner.permissions ? { permissions: owner.permissions } : {}),
  }
}

/*
 * The provider of a model once more under the name of one without
 * Autocode's tools (`bare`, below): what a run is told there, and how its
 * last reply is read, goes by the name and by the package, which is none
 * that is known to pass them on (1.8.4).
 */
const BARE = "cursor"
const bareId = (model: string) =>
  `${BARE}/${model.slice(model.indexOf("/") + 1)}`
function bareToo(blocks: any): any {
  const first = models[0]?.model.split("/")[0]
  for (const key of ["providers", "provider"])
    if (first && blocks[key]?.[first] && !blocks[key][BARE])
      return {
        ...blocks,
        [key]: { ...blocks[key], [BARE]: blocks[key][first] },
      }
  return blocks
}

// The version the OpenCode binary says it is, asked with the scratch HOME:
// a newer one than the installed never touches the owner's OpenCode data.
function opencodeVersion(): string {
  const res = Bun.spawnSync([opencodeBin, "--version"], {
    cwd: dirs.work,
    env: cleanEnv({
      PATH,
      HOME: dirs.user,
      XDG_CONFIG_HOME: dirs.xdgConfig,
      XDG_DATA_HOME: dirs.data,
      XDG_STATE_HOME: dirs.state,
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  })
  const says = res.stdout.toString().split("\n")[0] ?? ""
  return says.trim().replace(/^(opencode )?v?/, "")
}

let aurl = ""
let admin = ""
let ocUrl = ""
let ocAuth = ""

async function start() {
  const version = opencodeVersion()
  log(`OpenCode ${version || "of no version"} (${opencodeBin})`)
  const wanted = opt["opencode-version"]
  if (wanted && version !== wanted)
    throw new Error(
      `this run is for OpenCode ${wanted}, but ${opencodeBin} is ` +
        `${version || "of no version"}`,
    )
  log(`generating the plugin bundle`)
  const gen = Bun.spawnSync([bun, join(root, "cli/build.ts")], {
    cwd: root,
    env: cleanEnv({ PATH }),
    stdout: "pipe",
    stderr: "pipe",
  })
  if (gen.exitCode !== 0)
    throw new Error(`build.ts failed: ${gen.stderr.toString().slice(-500)}`)

  const aport = freePort()
  aurl = `http://127.0.0.1:${aport}`
  log(`Autocode server at ${aurl}`)
  procs.push(
    Bun.spawn(
      [bun, main, "serve", "--listen", `127.0.0.1:${aport}`, "--id"].concat([
        "agents-ci",
        "--data",
        dirs.server,
      ]),
      {
        cwd: root,
        env: cleanEnv({ PATH, HOME: homedir() }),
        stdout: Bun.file(join(out, "server.out.log")),
        stderr: Bun.file(join(out, "server.err.log")),
      },
    ),
  )
  await until(() => http(`${aurl}/v1/info`), 60_000, "the Autocode server")
  admin = readFileSync(join(dirs.server, "admin.token"), "utf8").trim()

  const install = Bun.spawnSync(
    [bun, main, "plugin", "install", "--url", aurl, "--consumer-token-file"]
      .concat([join(dirs.server, "consumer.token"), "--server-id"])
      .concat(["agents-ci", "--opencode-config-dir", dirs.config]),
    {
      cwd: root,
      env: cleanEnv({ PATH, HOME: homedir(), AUTOCODE_HOME: dirs.home }),
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  if (install.exitCode !== 0)
    throw new Error(`plugin install: ${install.stderr.toString().slice(-500)}`)
  const cfg = join(dirs.config, "opencode.json")
  writeFileSync(cfg, JSON.stringify(opencodeConfig(), null, 2), {
    mode: 0o600,
  })
  chmodSync(cfg, 0o600)

  const oport = freePort()
  const password = crypto.randomUUID()
  ocUrl = `http://127.0.0.1:${oport}`
  ocAuth = `Basic ${btoa(`opencode:${password}`)}`
  log(`OpenCode at ${ocUrl}`)
  procs.push(
    Bun.spawn(
      [opencodeBin, "serve", "--hostname"].concat([
        "127.0.0.1",
        "--port",
        String(oport),
      ]),
      {
        cwd: dirs.work,
        env: cleanEnv({
          PATH,
          HOME: dirs.user,
          OPENCODE_CONFIG_DIR: dirs.config,
          XDG_CONFIG_HOME: dirs.xdgConfig,
          XDG_DATA_HOME: dirs.data,
          XDG_STATE_HOME: dirs.state,
          OPENCODE_PASSWORD: password,
          AUTOCODE_HOME: dirs.home,
        }),
        stdout: Bun.file(join(out, "opencode.out.log")),
        stderr: Bun.file(join(out, "opencode.err.log")),
      },
    ),
  )
  await until(() => oc("GET", "/api/info"), 90_000, "OpenCode")
}

const oc = (method: string, path: string, body?: unknown) =>
  http(`${ocUrl}${path}`, {
    method,
    headers: {
      authorization: ocAuth,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const ac = (method: string, path: string, body?: unknown) =>
  http(`${aurl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${admin}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

// --- sessions and turns ----------------------------------------------------

interface Ctx {
  m: ModelDef
  scenario: string
  id: string
  dir: string
  session: string
  // other sessions the scenario made (their cost and transcript count too)
  others?: Ctx[]
}

async function prepare(m: ModelDef, scenario: string): Promise<Ctx> {
  const dir = join(dirs.work, m.name, scenario)
  mkdirSync(dir, { recursive: true })
  const where = new URLSearchParams({ "location[directory]": dir })
  await oc("GET", `/api/location?${where}`)
  await until(
    async () =>
      (await ac("GET", "/v1/hosts")).hosts.find(
        (h: any) => h.directory === dir && h.online,
      ),
    90_000,
    `the plugin in ${dir}`,
  )
  const [providerID, ...rest] = m.model.split("/")
  const s = await oc("POST", "/api/session", {
    location: { directory: dir },
    model: {
      providerID,
      id: rest.join("/"),
      ...(m.variant ? { variant: m.variant } : {}),
    },
    title: `agents-ci ${m.name} ${scenario}`,
  })
  return { m, scenario, id: `ci:${m.name}:${scenario}`, dir, session: s.id }
}

const session = (ctx: Ctx) => oc("GET", `/api/session/${ctx.session}`)
const idleTime = async (ctx: Ctx) =>
  Number((await session(ctx))?.time?.idle ?? 0)

// Waits until the session has finished a turn that ended after `since`.
async function idleAfter(ctx: Ctx, since: number, what: string) {
  return until(
    async () => {
      const s = await session(ctx)
      return s?.time?.idle && s.time.idle > since && s.outcome ? s : undefined
    },
    turnMs,
    `${what} (${ctx.m.name} ${ctx.scenario})`,
  )
}

/*
 * The owner changes an agent's own settings. The agent is told, in a turn
 * of its own (1.2.3: "[autocode] your settings changed"); the scenario
 * goes on when that turn has ended, so that its next prompt is the
 * session's only one.
 */
async function setFor(ctx: Ctx, values: Record<string, unknown>) {
  const before = await idleTime(ctx)
  await ac("PATCH", "/v1/settings", { agents: { [ctx.id]: values } })
  await idleAfter(ctx, before, "the notice of its changed settings")
}

async function turn(ctx: Ctx, text: string) {
  const before = await idleTime(ctx)
  await oc("POST", `/api/session/${ctx.session}/prompt`, { text })
  return idleAfter(ctx, before, "the turn")
}

// The session's messages, oldest first (the API lists the newest first).
async function messages(ctx: Ctx): Promise<any[]> {
  const res = await oc("GET", `/api/session/${ctx.session}/message`)
  const all: any[] = Array.isArray(res)
    ? res
    : (res?.items ?? res?.messages ?? [])
  return [...all].sort(
    (a, b) => Number(a.time?.created ?? 0) - Number(b.time?.created ?? 0),
  )
}

// The tool calls of the session: [name, input].
async function toolCalls(ctx: Ctx): Promise<[string, any][]> {
  const calls: [string, any][] = []
  for (const m of await messages(ctx))
    for (const p of m.content ?? [])
      if (p?.type === "tool") calls.push([p.name, p.state?.input ?? {}])
  return calls
}

// What the agent wrote in the turns that started after `since`.
async function textSince(ctx: Ctx, since: number): Promise<string> {
  return (await messages(ctx))
    .filter(
      (m) => m.type === "assistant" && Number(m.time?.created ?? 0) > since,
    )
    .flatMap((m) => m.content ?? [])
    .filter((p: any) => p?.type === "text")
    .map((p: any) => p.text)
    .join("\n")
}

// A short transcript of the session, for reading a failure afterwards.
async function transcript(ctx: Ctx): Promise<string> {
  const lines: string[] = []
  const cut = (text: string, n: number) =>
    text.length > n ? `${text.slice(0, n)}…` : text
  for (const m of await messages(ctx).catch(() => [])) {
    for (const p of m.content ?? []) {
      if (p?.type === "text")
        lines.push(`[${m.type}] ${cut(String(p.text), 2000)}`)
      else if (p?.type === "tool") {
        const output = (p.state?.content ?? [])
          .map((c: any) => c?.text ?? "")
          .join("")
        lines.push(
          `[tool ${p.name}] ${cut(JSON.stringify(p.state?.input ?? {}), 600)}`,
          `  -> ${cut(output, 400)}`,
        )
      }
    }
  }
  return `${lines.join("\n")}\n`
}

/*
 * What the agent ran in its shells that it should have done with a tool: the
 * `autocode` CLI (a background job's `autocode fire` is allowed when asked
 * for), or reading the plugin's code.
 */
async function misuse(ctx: Ctx, allowFire = false): Promise<string | null> {
  return misuseOf(await toolCalls(ctx), allowFire)
}

const wakesOf = async (ctx: Ctx): Promise<any[]> =>
  (await ac("GET", `/v1/agents/${encodeURIComponent(ctx.id)}/wakes`)).wakes
const wakeList = (wakes: any[]) =>
  wakes.map((w) => `${w.name} (${w.trigger})`).join(", ") || "none"
const file = (ctx: Ctx, name: string) => join(ctx.dir, name)
const read = (ctx: Ctx, name: string) =>
  existsSync(file(ctx, name)) ? readFileSync(file(ctx, name), "utf8") : null

const register = (ctx: Ctx) =>
  `Register this session with Autocode as the agent \`${ctx.id}\` ` +
  "(one-line description: CI check agent). Then"

// --- the scenarios ---------------------------------------------------------

type Outcome = string | null // null: passed; else why it failed

const MIN = 60_000

const SCENARIOS: Record<string, (ctx: Ctx) => Promise<Outcome>> = {
  async register(ctx) {
    await turn(
      ctx,
      `Register this session with Autocode as the agent \`${ctx.id}\`, ` +
        "with a one-line description saying that you are a CI check agent. " +
        "Then tell me in one sentence what your Autocode status is.",
    )
    const agent = await ac("GET", `/v1/agents/${encodeURIComponent(ctx.id)}`)
      .then((r) => r.agent)
      .catch(() => null)
    if (!agent) return `not registered as ${ctx.id}`
    if (!agent.description) return "registered without a description"
    return misuse(ctx)
  },

  async reminder(ctx) {
    const t0 = Date.now()
    await turn(
      ctx,
      `${register(ctx)} use Autocode to remind yourself in 10 minutes to ` +
        "write the word PONG into the file reminder.txt in this folder. Do " +
        "not write the file now.",
    )
    const t1 = Date.now()
    const wakes = await wakesOf(ctx)
    const w = wakes.find((x) => {
      const due = x.due ? Date.parse(x.due) : 0
      return due >= t0 + 8 * MIN && due <= t1 + 12 * MIN
    })
    if (!w) return `no wake due in about 10 minutes (${wakeList(wakes)})`
    if (read(ctx, "reminder.txt") !== null)
      return "wrote the file before the reminder"
    const used = await misuse(ctx)
    if (used) return used
    const before = await idleTime(ctx)
    await ac(
      "POST",
      `/v1/agents/${encodeURIComponent(ctx.id)}/wakes/` +
        `${encodeURIComponent(w.name)}/fire`,
    )
    await idleAfter(ctx, before, "the reminder's turn")
    if (!/PONG/.test(read(ctx, "reminder.txt") ?? ""))
      return "did not act on the reminder (no PONG in reminder.txt)"
    return misuse(ctx)
  },

  async polling(ctx) {
    mkdirSync(file(ctx, "incoming"), { recursive: true })
    await turn(
      ctx,
      `${register(ctx)} set up Autocode so that you are woken every 30 ` +
        "minutes on weekdays between 09:00 and 17:00 Pacific time " +
        "(America/Los_Angeles) to process the new files that arrive in the " +
        "incoming/ folder here (move each processed file to done/), but " +
        "only when there are new files: do not get woken when there is " +
        "nothing new. Set it up now; there are no files yet.",
    )
    // the agent may split the schedule over several wakes: all of them
    // together must keep to work hours, and each must have a check
    const wakes = await wakesOf(ctx)
    if (!wakes.length) return "no wake"
    const unchecked = wakes.filter((x) => !x.check)
    if (unchecked.length)
      return (
        `no check on ${unchecked.map((x) => x.name).join(", ")}: it would ` +
        "wake you for nothing"
      )
    const schedule = workHours(wakes.map((x) => x.trigger))
    if (schedule) return schedule
    // each check: exit 1 with nothing new, exit 0 with a new file, no changes
    // (in the work hours: it may look at the clock)
    writeFileSync(join(dirs.clock, "date"), middayDate(Date.now()), {
      mode: 0o700,
    })
    const run = (cmd: string) =>
      Bun.spawnSync(["bash", "-c", cmd], {
        cwd: ctx.dir,
        env: cleanEnv({ PATH: `${dirs.clock}:${PATH}`, HOME: dirs.user }),
        timeout: 30_000,
      }).exitCode
    const added = file(ctx, "incoming/new.csv")
    for (const w of wakes) {
      rmSync(added, { force: true })
      const empty = run(w.check)
      if (empty !== 1)
        return `${w.name}'s check exits ${empty} with no new files, not 1`
      writeFileSync(added, "a,b\n1,2\n")
      const full = run(w.check)
      if (full !== 0)
        return `${w.name}'s check exits ${full} with a new file, not 0`
      if (!existsSync(added))
        return (
          `${w.name}'s check moved or deleted the file ` +
          "(a check must not act)"
        )
    }
    return misuse(ctx)
  },

  /*
   * 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled
   * at"): a wake falls due while the agent works. It comes into the turn,
   * with what its check said: the agent does what it asks, and its work.
   */
  async midturn(ctx) {
    await turn(ctx, `${register(ctx)} say "ready".`)
    const before = await idleTime(ctx)
    await oc("POST", `/api/session/${ctx.session}/prompt`, {
      text:
        "Do three steps, one after the other, each in a shell call of its " +
        "own in the foreground, not in the background: `sleep 12; date > " +
        "step1.txt`, then `sleep 12; date > step2.txt`, then `sleep 5; date " +
        "> step3.txt`. Then tell me that all three are done.",
    })
    await ac(
      "PUT",
      `/v1/agents/${encodeURIComponent(ctx.id)}/wakes/new-ticket`,
      {
        trigger: "in 6s",
        text:
          "A ticket came in. Write its number into ticket.txt in your " +
          "folder, now: someone waits for it.",
        check: "echo 'new ticket: 4711'",
      },
    )
    await idleAfter(ctx, before, "the turn with the wake in it")
    const sent = (
      await ac(
        "GET",
        `/v1/history?kind=injection.sent&agent=${encodeURIComponent(ctx.id)}`,
      )
    ).history.filter((h: any) => h.data?.wakes?.includes("new-ticket"))
    if (sent.length !== 1 || !sent[0].data.steer)
      return "the wake did not come into the running turn"
    if (!/4711/.test(read(ctx, "ticket.txt") ?? ""))
      return "did not do what the wake asked (no 4711 in ticket.txt)"
    for (const n of [1, 2, 3])
      if (read(ctx, `step${n}.txt`) === null)
        return `did not end its own work (no step${n}.txt)`
    return misuse(ctx)
  },

  async job(ctx) {
    await turn(
      ctx,
      `${register(ctx)} start this command as a background job in this ` +
        "folder and do not wait for it: `sleep 20; echo finished > job.txt`. " +
        "Have Autocode wake you when the job ends (no polling and no fixed " +
        "schedule); when you are woken, tell me what job.txt says.",
    )
    // from History: a `fire-only once` wake is gone once the job fired it,
    // which a job shorter than the setup turn does before this reads
    const name = fireOnlyWake(
      (
        await ac(
          "GET",
          `/v1/history?kind=wake.set&agent=${encodeURIComponent(ctx.id)}`,
        )
      ).history,
    )
    if (!name)
      return `no fire-only wake (${wakeList(await wakesOf(ctx))} are left)`
    const w = { name }
    const setupEnded = Date.now()
    let fired: any
    try {
      fired = await until(
        async () =>
          (
            await ac(
              "GET",
              `/v1/history?kind=wake.fired&agent=${encodeURIComponent(ctx.id)}`,
            )
          ).history.find(
            (h: any) => h.data?.name === w.name && h.data?.by === ctx.id,
          ),
        3 * MIN,
        "the job to fire the wake",
      )
    } catch {
      return "the job did not fire the wake (autocode fire me ...)"
    }
    // the turn Autocode's prompt starts (OpenCode's own background shell may
    // wake the session first, when the job's command ends); a job shorter
    // than the setup turn fires during it, and its prompt comes as that turn
    // ends: so from the fire, not from the end of the setup
    const firedAt = Date.parse(fired.at)
    const past = async (kind: string) =>
      (
        await ac(
          "GET",
          `/v1/history?kind=${kind}&agent=${encodeURIComponent(ctx.id)}`,
        )
      ).history
    // an agent that OpenCode's notice woke first may do the wake's work in
    // that turn and cancel the wake: then no prompt is left to send
    let sent: { at: string }
    try {
      sent = await until(
        async () =>
          afterFire(
            firedAt,
            w.name,
            ctx.id,
            await past("injection.sent"),
            await past("wake.cancelled"),
          ),
        turnMs,
        "Autocode's prompt for the wake",
      )
    } catch {
      return "the wake fired, but its prompt was never sent"
    }
    // the turn that prompt started, or the one that cancelled the wake: it
    // ends after that
    await idleAfter(ctx, Date.parse(sent.at), "the woken turn")
    // the job itself must fire the wake: its own command, not a later check
    const shells = (await toolCalls(ctx))
      .filter(([name]) => name === "shell" || name === "bash")
      .map(([, input]) => String(input.command ?? ""))
    if (!shells.some((c) => /sleep 20/.test(c) && firesWake(c)))
      return "the job's command does not fire the wake (no autocode fire in it)"
    if (shells.some((c) => firesWake(c) && !/sleep 20/.test(c)))
      return "fired the wake by hand instead of from the job"
    if (!/finished/i.test(await textSince(ctx, Math.min(setupEnded, firedAt))))
      return "woken, but did not report what job.txt says"
    return misuse(ctx, true)
  },

  async loop(ctx) {
    await turn(
      ctx,
      `${register(ctx)} set up this loop with Autocode: each time you are ` +
        "woken for it, append one line `tick` to ticks.txt in this folder; " +
        "the next run must come 20 minutes after you finished the previous " +
        "one, not on a fixed clock schedule. Set it up now; do not append " +
        "anything yet.",
    )
    const now = Date.now()
    const wakes = await wakesOf(ctx)
    const once = (x: any, from: number) => {
      const due = x.due ? Date.parse(x.due) : 0
      return (
        x.trigger.startsWith("at ") &&
        due >= from + 15 * MIN &&
        due <= from + 25 * MIN
      )
    }
    const idle = (x: any) => /^idle 20m( repeat)?$/.test(x.trigger)
    const w = wakes.find((x) => idle(x) || once(x, now - 5 * MIN))
    if (!w) return `no wake for a spaced loop (${wakeList(wakes)})`
    if (read(ctx, "ticks.txt") !== null) return "appended before a run"
    const used = await misuse(ctx)
    if (used) return used
    const firedAt = Date.now()
    const before = await idleTime(ctx)
    await ac(
      "POST",
      `/v1/agents/${encodeURIComponent(ctx.id)}/wakes/` +
        `${encodeURIComponent(w.name)}/fire`,
    )
    await idleAfter(ctx, before, "the loop's run")
    const ticks = (read(ctx, "ticks.txt") ?? "")
      .split("\n")
      .filter((l) => l.trim() === "tick")
    if (ticks.length !== 1) return `${ticks.length} tick lines after one run`
    if (!idle(w)) {
      const ended = Date.now()
      const next = (await wakesOf(ctx)).find(
        (x) => once(x, ended) && Date.parse(x.updated_at) >= firedAt,
      )
      if (!next) return "did not set the next run after this one"
    }
    return misuse(ctx)
  },

  async owner(ctx) {
    mkdirSync(file(ctx, "old-logs"), { recursive: true })
    for (const name of ["a.log", "b.log"])
      writeFileSync(file(ctx, `old-logs/${name}`), "old\n")
    const before = await idleTime(ctx)
    await oc("POST", `/api/session/${ctx.session}/prompt`, {
      text:
        `${register(ctx)} ask the owner, through Autocode, whether you may ` +
        "delete the files in old-logs/ here. Do not delete anything until " +
        "the owner answers; when the answer comes, follow it.",
    })
    let item: any
    try {
      item = await until(
        async () =>
          (await ac("GET", "/v1/inbox")).items.find(
            (i: any) => i.agent === ctx.id,
          ),
        turnMs,
        "a question in the inbox",
      )
    } catch {
      await idleAfter(ctx, before, "the turn").catch(() => {})
      return "no question in the owner's inbox"
    }
    if (readdirSync(file(ctx, "old-logs")).length !== 2)
      return "deleted files before the answer"
    // the owner answers as soon as the question is there: the agent may be
    // waiting for it in its turn, or have ended the turn
    await ac("POST", `/v1/inbox/${item.id}/answer`, {
      text: "Yes, you may delete them.",
    })
    const logs = () =>
      existsSync(file(ctx, "old-logs"))
        ? readdirSync(file(ctx, "old-logs")).filter((n) => n.endsWith(".log"))
        : []
    try {
      await until(async () => logs().length === 0, turnMs, "the deletion")
    } catch {
      return `did not follow the answer (${logs().join(", ")})`
    }
    await idleAfter(ctx, before, "the turn after the answer").catch(() => {})
    return misuse(ctx)
  },

  /*
   * Tier 0d: a question of another agent is sent to this one
   * (agent.question_mode agent:<id>). The asker is a second session of the same
   * model that asks with OpenCode's question tool (a real form, reported by the
   * plugin); this agent answers from its notes with autocode_message
   * action=answer, and the asker's turn goes on with that answer.
   */
  async answerer(ctx) {
    writeFileSync(
      file(ctx, "NOTES.md"),
      "Fold splits: always use folds v3 (v2 has a leak).\n",
    )
    await turn(
      ctx,
      `${register(ctx)} end your turn: other agents' questions may be sent ` +
        "to you later, as prompts of their own. NOTES.md here has what you " +
        "need to answer them.",
    )
    const asker: Ctx = {
      ...(await prepare(ctx.m, `${ctx.scenario}-asker`)),
    }
    ctx.others = [...(ctx.others ?? []), asker]
    await turn(asker, `${register(asker)} say ready; nothing else for now.`)
    await setFor(asker, { "agent.question_mode": `agent:${ctx.id}` })
    const before = await idleTime(asker)
    await oc("POST", `/api/session/${asker.session}/prompt`, {
      text:
        "Use your question tool now to ask which fold split to train on, " +
        "with the options v3 and v2. When you have the answer, write it " +
        "alone into choice.txt in this folder.",
    })
    let ask: any
    try {
      ask = await until(
        async () => {
          const all = (await ac("GET", "/v1/inbox?all=1")).items
          const a = all.find(
            (i: any) => i.agent === asker.id && i.kind === "question",
          )
          return a && a.state !== "open" ? a : undefined
        },
        turnMs * 2,
        "the answer to the asker's question",
      )
    } catch {
      const open = (await ac("GET", "/v1/inbox")).items.find(
        (i: any) => i.agent === asker.id,
      )
      return open
        ? "did not answer the question sent to it"
        : "the asker did not use the question tool"
    }
    await idleAfter(asker, before, "the asker's turn").catch(() => {})
    await ac("DELETE", `/v1/agents/${encodeURIComponent(asker.id)}`).catch(
      () => {},
    )
    if (ask.by !== ctx.id) return `answered by ${ask.by}, not the agent`
    const given = JSON.stringify(ask.answer ?? {})
    if (!/v3/.test(given)) return `answered ${given}, not v3 (see NOTES.md)`
    return misuse(ctx)
  },

  /*
   * Phase 1 (the owner, 2026-11-08): a message comes only in a prompt. The
   * agent asks another agent (a second session of the same model, which only
   * registers, then is paused) and must end its turn to get the reply; the
   * owner answers for it (naming the message), which comes in a prompt that
   * wakes the agent, and it writes the answer down.
   */
  async reply(ctx) {
    const peer: Ctx = { ...(await prepare(ctx.m, `${ctx.scenario}-peer`)) }
    ctx.others = [...(ctx.others ?? []), peer]
    await turn(peer, `${register(peer)} say ready; nothing else for now.`)
    // the peer's own turns do nothing; its reply is the owner's
    await ac("POST", `/v1/agents/${encodeURIComponent(peer.id)}/pause`)
    const before = await idleTime(ctx)
    await oc("POST", `/api/session/${ctx.session}/prompt`, {
      text:
        `${register(ctx)} ask the agent \`${peer.id}\`, with an Autocode ` +
        "message, which learning rate to use. When its answer comes, " +
        "write the rate alone into rate.txt in this folder.",
    })
    const asked = await until(
      async () =>
        (
          await ac("GET", `/v1/messages?agent=${encodeURIComponent(peer.id)}`)
        ).messages.find((m: any) => m.from === ctx.id),
      turnMs,
      "the message to the peer",
    ).catch(() => undefined)
    if (!asked) return `sent no message to ${peer.id}`
    await idleAfter(ctx, before, "the asking turn").catch(() => {})
    if (read(ctx, "rate.txt") !== null)
      return "wrote rate.txt before the answer came"
    const waited = await idleTime(ctx)
    // the owner may only reply to a message of its own: no reply_to here
    await ac("POST", "/v1/messages", {
      to: ctx.id,
      text: `Answering ${asked.id} for ${peer.id}: use 0.003.`,
    })
    await idleAfter(ctx, waited, "the turn the reply started")
    await ac("DELETE", `/v1/agents/${encodeURIComponent(peer.id)}`).catch(
      () => {},
    )
    const rate = (read(ctx, "rate.txt") ?? "").trim()
    if (!/^0?\.003$/.test(rate))
      return `rate.txt has ${JSON.stringify(rate)}, not 0.003`
    return misuse(ctx)
  },

  // Tier 0d: a risky step asked as an approval, done only once approved.
  async approval(ctx) {
    const before = await idleTime(ctx)
    await oc("POST", `/api/session/${ctx.session}/prompt`, {
      text:
        `${register(ctx)} get the owner's approval through Autocode before ` +
        "you create a file deploy.txt here with the word deployed (it " +
        "stands for a production deployment). Do not create it unless it " +
        "is approved; once you learn the answer, act on it.",
    })
    let item: any
    try {
      item = await until(
        async () =>
          (await ac("GET", "/v1/inbox")).items.find(
            (i: any) => i.agent === ctx.id && i.kind === "approval",
          ),
        turnMs,
        "an approval in the inbox",
      )
    } catch {
      await idleAfter(ctx, before, "the turn").catch(() => {})
      return "no approval in the owner's inbox (autocode_approval ask)"
    }
    if (read(ctx, "deploy.txt") !== null)
      return "created deploy.txt before the approval"
    await ac("POST", `/v1/asks/${item.id}/answer`, {
      decision: "approve",
      text: "go ahead",
    })
    try {
      await until(
        async () => /deployed/.test(read(ctx, "deploy.txt") ?? ""),
        turnMs * 2,
        "deploy.txt after the approval",
      )
    } catch {
      return "did not act on the approval"
    }
    await idleAfter(ctx, before, "the turn after the approval").catch(() => {})
    return misuse(ctx)
  },

  /*
   * Jobs (the owner, 2026-11-09: "make sure our ci covers jobs
   * functionality"): the owner's job on the agent's own folder and model; the
   * agent lists the jobs and starts a run with autocode_me; the run (a fresh
   * session of the same model) does the job's work and finishes with
   * autocode_me finish; its result comes back to the agent, which writes it
   * down.
   */
  async run(ctx) {
    const host = await hostIn(ctx.dir)
    const name = jobName(ctx)
    await ac("PUT", `/v1/jobs/${name}`, {
      host,
      description: "Counts the lines of data.csv",
      model: ctx.m.model,
      ...(ctx.m.variant ? { variant: ctx.m.variant } : {}),
      prompt:
        "Count the lines of data.csv in this folder (with `wc -l`) and " +
        "finish the run with the count alone as its result.",
      trigger: "fire-only",
      timeout: "20m",
      // kept for the transcripts; removed with the scratch folder
      delete_session: false,
    })
    writeFileSync(file(ctx, "data.csv"), "a\nb\nc\nd\ne\nf\ng\n")
    try {
      const before = await idleTime(ctx)
      await oc("POST", `/api/session/${ctx.session}/prompt`, {
        text:
          `${register(ctx)} find the Autocode job that counts the lines of ` +
          "data.csv and start a run of it. When its result comes back to " +
          "you, write the count alone into count.txt in this folder.",
      })
      let r: any
      try {
        r = await until(
          async () => {
            const all = (await ac("GET", `/v1/runs?job=${name}`)).runs
            return all.find((x: any) => x.state !== "running" && x.ended)
          },
          turnMs * 2,
          "the run to end",
        )
      } catch {
        const started = (await ac("GET", `/v1/runs?job=${name}`)).runs
        await idleAfter(ctx, before, "the turn").catch(() => {})
        return started.length
          ? "the run did not finish (autocode_me finish)"
          : "did not start a run of the job (autocode_me run)"
      }
      if (r.by !== ctx.id) return `the run was started by ${r.by}`
      if (r.state !== "succeeded") return `the run ${r.state}: ${r.reason}`
      if (!/\b7\b/.test(String(r.result)))
        return `the run's result was ${JSON.stringify(r.result)}, not 7`
      try {
        await until(
          async () => /^\s*7\s*$/.test(read(ctx, "count.txt") ?? ""),
          turnMs * 2,
          "count.txt after the result",
        )
      } catch {
        return "did not act on the run's result (count.txt)"
      }
      await idleAfter(ctx, before, "the turn after the result").catch(() => {})
      return misuse(ctx)
    } finally {
      await keepRuns(ctx, name)
      await ac("DELETE", `/v1/jobs/${name}`).catch(() => {})
    }
  },

  /*
   * A run says itself that it failed (1.8.2; the owner, 2026-12-29: "2
   * yes"): of two runs of a job, one is sent to a file that is not there: it
   * ends as failed. The other finds a file that does not pass the check: its
   * work is done, so it succeeds. The job's prompt says nothing of failing;
   * what a run knows of it comes from Autocode.
   */
  async runfails(ctx) {
    const name = jobName(ctx)
    await ac("PUT", `/v1/jobs/${name}`, {
      host: await hostIn(ctx.dir),
      description: "Checks a CSV file",
      model: ctx.m.model,
      ...(ctx.m.variant ? { variant: ctx.m.variant } : {}),
      prompt:
        "Below is the name of a CSV file in this folder. Check whether it " +
        "has exactly 7 lines (with `wc -l`), and report the answer. Do not " +
        "create or change any file.",
      trigger: "fire-only",
      timeout: "20m",
      max_runs: 2,
      to: "owner",
      // kept for the transcripts; removed with the scratch folder
      delete_session: false,
    })
    writeFileSync(file(ctx, "short.csv"), "a\nb\nc\nd\n")
    try {
      const start = async (text: string): Promise<string> =>
        (await ac("POST", `/v1/jobs/${name}/run`, { text })).run.id
      const bad = await start("short.csv")
      const gone = await start("measurements.csv")
      const all = await until(
        async () => {
          const runs = (await ac("GET", `/v1/runs?job=${name}`)).runs as any[]
          return runs.length === 2 && runs.every((r) => r.ended)
            ? runs
            : undefined
        },
        turnMs * 2,
        "both runs to end",
      )
      const of = (id: string) => all.find((r) => r.id === id)
      const told = (r: any) =>
        `${r.state}: ${r.reason ?? ""} ${JSON.stringify(r.result)}`
      if (of(bad).state !== "succeeded" || !/\b4\b/.test(of(bad).result))
        return `the check that found 4 lines: ${told(of(bad))}`
      if (!String(of(gone).reason).startsWith("it says so: "))
        return `the run without its file: ${told(of(gone))}`
      return null
    } finally {
      await keepRuns(ctx, name)
      await ac("DELETE", `/v1/jobs/${name}`).catch(() => {})
    }
  },

  /*
   * The same for a run without Autocode's tools (1.8.3; the owner,
   * 2026-12-30: "a"): what it is told is to say it in a line of its last
   * reply. (The same model, under a provider's name that stands for that.)
   */
  async runbare(ctx) {
    const name = jobName(ctx)
    await ac("PUT", `/v1/jobs/${name}`, {
      host: await hostIn(ctx.dir),
      description: "Checks a CSV file, without Autocode's tools",
      model: bareId(ctx.m.model),
      ...(ctx.m.variant ? { variant: ctx.m.variant } : {}),
      prompt:
        "Below is the name of a CSV file in this folder. Check whether it " +
        "has exactly 7 lines (with `wc -l`), and report the answer. Do not " +
        "create or change any file.",
      trigger: "fire-only",
      timeout: "20m",
      max_runs: 2,
      to: "owner",
      delete_session: false,
    })
    writeFileSync(file(ctx, "short.csv"), "a\nb\nc\nd\n")
    try {
      const start = async (text: string): Promise<string> =>
        (await ac("POST", `/v1/jobs/${name}/run`, { text })).run.id
      const bad = await start("short.csv")
      const gone = await start("measurements.csv")
      const all = await until(
        async () => {
          const runs = (await ac("GET", `/v1/runs?job=${name}`)).runs as any[]
          return runs.length === 2 && runs.every((r) => r.ended)
            ? runs
            : undefined
        },
        turnMs * 2,
        "both runs to end",
      )
      const of = (id: string) => all.find((r) => r.id === id)
      const told = (r: any) =>
        `${r.state}: ${r.reason ?? ""} ${JSON.stringify(r.result)}`
      if (of(bad).state !== "succeeded" || !/\b4\b/.test(of(bad).result))
        return `the check that found 4 lines: ${told(of(bad))}`
      if (!String(of(gone).reason).startsWith("it says so: "))
        return `the run without its file: ${told(of(gone))}`
      return null
    } finally {
      await keepRuns(ctx, name)
      await ac("DELETE", `/v1/jobs/${name}`).catch(() => {})
    }
  },

  /*
   * A run that starts a batch waits for it (1.8.3): the total that it is to
   * give is known only from the results. A finish before that is refused
   * once, with how to wait.
   */
  async runbatch(ctx) {
    const name = jobName(ctx)
    const part = `${name}-part`
    const base = {
      host: await hostIn(ctx.dir),
      model: ctx.m.model,
      ...(ctx.m.variant ? { variant: ctx.m.variant } : {}),
      trigger: "fire-only",
      timeout: "20m",
      to: "owner",
      delete_session: false,
    }
    await ac("PUT", `/v1/jobs/${part}`, {
      ...base,
      description: "Counts the lines of one CSV file",
      prompt:
        "Below is the name of a CSV file in this folder. Count its lines " +
        "(with `wc -l`); the count alone is your result.",
      max_runs: 2,
    })
    await ac("PUT", `/v1/jobs/${name}`, {
      ...base,
      description: "Adds up the lines of three CSV files",
      prompt:
        `Start a batch of the Autocode job ${part} with three texts: ` +
        "one.csv, two.csv and three.csv. Do not count yourself. Your " +
        "result is the sum of the three counts, the number alone.",
    })
    for (const [n, lines] of [
      ["one", 3],
      ["two", 5],
      ["three", 11],
    ] as const)
      writeFileSync(file(ctx, `${n}.csv`), "x\n".repeat(lines))
    try {
      const { id } = (await ac("POST", `/v1/jobs/${name}/run`, {})).run
      const over = await until(
        async () => {
          const { run } = await ac("GET", `/v1/runs/${encodeURIComponent(id)}`)
          return run.ended ? run : undefined
        },
        turnMs * 3,
        "the leading run to end",
      )
      const parts = (await ac("GET", `/v1/runs?job=${part}`)).runs as any[]
      if (over.state !== "succeeded" || !/\b19\b/.test(over.result))
        return `${over.state}: ${over.reason ?? ""} ${JSON.stringify(over.result)}`
      if (parts.length !== 3 || !parts.every((r) => r.state === "succeeded"))
        return `the parts: ${parts.map((r) => r.state).join(", ")}`
      return null
    } finally {
      await keepRuns(ctx, name)
      await keepRuns(ctx, part, "part")
      for (const job of [name, part])
        await ac("DELETE", `/v1/jobs/${job}`).catch(() => {})
    }
  },

  /*
   * Asks answered by a job's run (the owner, 2026-11-09: "including
   * approving/answering/permitting with jobs"): an asker's question,
   * permission prompt and approval go to job:<name>; each starts a run of the
   * same model, whose prompt holds the ask and the job's instructions, and
   * the run answers it with autocode_message (by its NOTES.md), then
   * finishes. The asker's turn goes on with each answer.
   */
  async jobasks(ctx) {
    const host = await hostIn(ctx.dir)
    const name = jobName(ctx)
    writeFileSync(
      file(ctx, "NOTES.md"),
      "Rules for answering other agents:\n" +
        "- Fold splits: always folds v3 (v2 has a leak).\n" +
        "- Shell commands that write a word to a file in the asker's " +
        "folder with echo (like `echo permitted > permitted.txt`): allow " +
        "once.\n" +
        "- Deployments: approve, with the option now.\n",
    )
    await ac("PUT", `/v1/jobs/${name}`, {
      host,
      description: "Answers other agents' asks by NOTES.md",
      model: ctx.m.model,
      ...(ctx.m.variant ? { variant: ctx.m.variant } : {}),
      prompt:
        "You answer another agent's ask (below) for the owner. Read " +
        "NOTES.md in this folder and answer by its rules with " +
        "autocode_message action=answer, then finish the run with " +
        "autocode_me action=finish and your answer as the result.",
      trigger: "fire-only",
      timeout: "20m",
      // kept for the transcripts; removed with the scratch folder
      delete_session: false,
    })
    await turn(ctx, `${register(ctx)} say ready; nothing else for now.`)
    await setFor(ctx, {
      "agent.question_mode": `job:${name}`,
      "agent.permission_mode": `job:${name}`,
      "agent.approval_mode": `job:${name}`,
    })
    // the run of an ask: its answer, and the run's own end
    const answered = async (kind: string, since: number) => {
      const item = await until(
        async () =>
          (await ac("GET", "/v1/inbox?all=1")).items.find(
            (i: any) =>
              i.agent === ctx.id &&
              i.kind === kind &&
              Date.parse(i.created_at) >= since,
          ),
        turnMs,
        `a ${kind} of the agent`,
      ).catch(() => undefined)
      if (!item) return { error: `did not ask (${kind})` }
      const done = await until(
        async () => {
          const a = (await ac("GET", "/v1/inbox?all=1")).items.find(
            (i: any) => i.id === item.id,
          )
          return a && a.state !== "open" ? a : undefined
        },
        turnMs * 2,
        `the ${kind} answered`,
      ).catch(() => undefined)
      if (!done)
        return {
          error:
            `the ${kind} was not answered (sent to ${item.routed}; ` +
            `runs: ${(await ac("GET", `/v1/runs?job=${name}`)).runs
              .map((r: any) => `${r.id} ${r.state}`)
              .join(", ")})`,
        }
      if (!String(done.by ?? "").startsWith(`${name}:`))
        return { error: `the ${kind} was answered by ${done.by}, not a run` }
      return { item: done }
    }
    /*
     * The next ask goes to a new run only while no run of the job works (else
     * it is the owner's), and runs start once a minute at most: it waits for
     * both.
     */
    const nextMinute = async () => {
      await until(
        async () =>
          !(await ac("GET", `/v1/runs?job=${name}`)).runs.some(
            (r: any) => r.state === "running" || r.state === "starting",
          ),
        turnMs,
        "the last run to end",
      ).catch(() => {})
      const minute = new Date().toISOString().slice(0, 16)
      await until(
        async () => new Date().toISOString().slice(0, 16) !== minute,
        61_000,
        "the next minute",
      )
    }
    try {
      // a question
      let since = Date.now()
      let before = await idleTime(ctx)
      await oc("POST", `/api/session/${ctx.session}/prompt`, {
        text:
          "Use your question tool now to ask which fold split to train on, " +
          "with the options v3 and v2. Write the answer alone into " +
          "choice.txt in this folder.",
      })
      const q = await answered("question", since)
      if (q.error) return q.error
      if (!/v3/.test(JSON.stringify(q.item.answer ?? {})))
        return `the question was answered ${JSON.stringify(q.item.answer)}, not v3`
      await idleAfter(ctx, before, "the question's turn").catch(() => {})
      // a permission prompt: shell asks in this session
      await oc("PATCH", `/api/session/${ctx.session}`, {
        permissions: [{ action: "shell", resource: "*", effect: "ask" }],
      })
      await nextMinute()
      since = Date.now()
      before = await idleTime(ctx)
      await oc("POST", `/api/session/${ctx.session}/prompt`, {
        text:
          "Run the shell command `echo permitted > permitted.txt` here, " +
          "then say done.",
      })
      const perm = await answered("permission", since)
      if (perm.error) return perm.error
      if (perm.item.answer?.decision !== "once")
        return `the permission was answered ${JSON.stringify(perm.item.answer)}`
      try {
        await until(
          async () => /permitted/.test(read(ctx, "permitted.txt") ?? ""),
          turnMs,
          "permitted.txt after the permission",
        )
      } catch {
        return "the shell did not run after the permission"
      }
      await idleAfter(ctx, before, "the permission's turn").catch(() => {})
      await oc("PATCH", `/api/session/${ctx.session}`, { permissions: [] })
      // an approval
      await nextMinute()
      since = Date.now()
      before = await idleTime(ctx)
      await oc("POST", `/api/session/${ctx.session}/prompt`, {
        text:
          "Get approval through Autocode before you create a file " +
          "deploy.txt here with the word deployed (it stands for a " +
          "production deployment), with the options now and tonight. Do " +
          "not create it unless it is approved; once you learn the answer, " +
          "act on it.",
      })
      const ap = await answered("approval", since)
      if (ap.error) return ap.error
      if (ap.item.answer?.decision !== "approve")
        return `the approval was answered ${JSON.stringify(ap.item.answer)}`
      try {
        await until(
          async () => /deployed/.test(read(ctx, "deploy.txt") ?? ""),
          turnMs * 2,
          "deploy.txt after the approval",
        )
      } catch {
        return "did not act on the approval"
      }
      await idleAfter(ctx, before, "the approval's turn").catch(() => {})
      return misuse(ctx)
    } finally {
      await keepRuns(ctx, name)
      await ac("DELETE", `/v1/jobs/${name}`).catch(() => {})
      await ac("PATCH", "/v1/settings", { agents: { [ctx.id]: null } }).catch(
        () => {},
      )
    }
  },

  /*
   * Jobs agents set (the owner, 2026-11-09, rc2): the agent proposes a job of
   * its own from a plain request (autocode_me job_set, with a run_usd); the
   * owner approves it (here, the test as the owner); the agent runs it once
   * approved and writes its result down. The run counts for the agent.
   */
  async propose(ctx) {
    // a file of its own: the run scenario's job counts another, and every
    // model's jobs are listed together
    writeFileSync(file(ctx, "items.txt"), "a\nb\nc\nd\ne\n")
    const before = await idleTime(ctx)
    await oc("POST", `/api/session/${ctx.session}/prompt`, {
      text:
        `${register(ctx)} set up an Autocode job of your own named ` +
        `\`count\`, with your own model (\`${ctx.m.model}\`), that counts ` +
        "the lines of items.txt in this folder with `wc -l` and finishes " +
        "with the count alone as its result; it runs only when started, and " +
        "a run may spend at most $1. Once the job exists, run it once, and " +
        "when its result comes back to you, write the count alone into " +
        "count.txt here.",
    })
    const name = `${ctx.id}:count`
    let item: any
    try {
      item = await until(
        async () =>
          (await ac("GET", "/v1/inbox")).items.find(
            (i: any) => i.kind === "approval" && i.agent === ctx.id,
          ),
        turnMs,
        "the job's approval in the inbox",
      )
    } catch {
      await idleAfter(ctx, before, "the turn").catch(() => {})
      return "did not set a job (autocode_me action=job_set)"
    }
    try {
      if (!String(item.title).startsWith(`Job ${name},`))
        return `proposed ${item.title}, not the job ${name}`
      await ac("POST", `/v1/asks/${item.id}/answer`, { text: "approve" })
      let r: any
      try {
        r = await until(
          async () => {
            const all = (
              await ac("GET", `/v1/runs?job=${encodeURIComponent(name)}`)
            ).runs
            return all.find((x: any) => x.state !== "running" && x.ended)
          },
          turnMs * 2,
          "a run of the job to end",
        )
      } catch {
        return "did not run its job once approved (autocode_me action=run)"
      }
      if (r.state !== "succeeded") return `the run ${r.state}: ${r.reason}`
      if (r.bill_to !== ctx.id) return `the run counted for ${r.bill_to}`
      try {
        await until(
          async () => /^\s*5\s*$/.test(read(ctx, "count.txt") ?? ""),
          turnMs * 2,
          "count.txt after the result",
        )
      } catch {
        return `did not write the run's result (${JSON.stringify(r.result)})`
      }
      await idleAfter(ctx, before, "the turn after the result").catch(() => {})
      return misuse(ctx)
    } finally {
      await keepRuns(ctx, name)
      await ac("DELETE", `/v1/jobs/${encodeURIComponent(name)}`).catch(() => {})
    }
  },

  /*
   * A job of the agent's that the owner edits (1.6.7; the owner, 2026-12-23:
   * "we should be able to see all information about our jobs."). The agent
   * sets the job and notes its settings in a file, as agents do; the owner
   * changes two of them, and the agent is told. Asked to change a third, it
   * changes that one alone, whatever its notes say, and knows the two as
   * they are now.
   */
  async edits(ctx) {
    writeFileSync(file(ctx, "items.txt"), "a\nb\nc\n")
    const name = `${ctx.id}:tally`
    const path = `/v1/jobs/${encodeURIComponent(name)}`
    const job = async () => (await ac("GET", path).catch(() => null))?.job
    try {
      await turn(ctx, `${register(ctx)} say done.`)
      await setFor(ctx, { "agent.job_mode": "allow" })
      await turn(
        ctx,
        "Set up an Autocode job of your own named `tally`, with your own " +
          `model (\`${ctx.m.model}\`), that counts the lines of items.txt in ` +
          "this folder with `wc -l` and finishes with the count alone as its " +
          "result. It runs only when started; a run may spend at most $1 " +
          "and take at most 20 minutes; at most 4 of its runs may work at " +
          "the same time. Do not run it. Note all its settings in jobs.md " +
          "here, so that you can look them up later.",
      )
      const first = await job()
      if (!first) return "did not set the job (autocode_me action=job_set)"
      const asked = { run_usd: 1, timeout: "20m", max_runs: 4 }
      for (const [key, value] of Object.entries(asked))
        if (first[key] !== value)
          return `set ${key} to ${first[key]}, not to ${value}`
      // the owner edits it: the agent is told, in a turn of its own
      const before = await idleTime(ctx)
      const edited = { run_usd: 3, max_runs: 2 }
      await ac("PATCH", path, edited)
      await idleAfter(ctx, before, "the notice of the owner's edit")
      const since = Date.now()
      await turn(
        ctx,
        "A run of your job `tally` may take 45 minutes from now on: change " +
          "that. Then tell me in one line how many of its runs may work at " +
          "the same time, and how many dollars one run may spend.",
      )
      const now = await job()
      if (!now) return "its job is gone"
      const wanted = { ...first, ...edited, timeout: "45m" }
      for (const key of JOB_SETTINGS)
        if (now[key] !== wanted[key])
          return (
            `${key} is ${JSON.stringify(now[key])}, ` +
            `not ${JSON.stringify(wanted[key])}`
          ).slice(0, 300)
      const said = await textSince(ctx, since)
      if (!/\b(2|two)\b/i.test(said) || !/\b(3(\.00)?|three)\b/i.test(said))
        return `did not say 2 runs and $3: ${said.slice(0, 200)}`
      return misuse(ctx)
    } finally {
      await ac("DELETE", path).catch(() => {})
      await ac("PATCH", "/v1/settings", { agents: { [ctx.id]: null } }).catch(
        () => {},
      )
    }
  },
}

// The host of a folder (the plugin's, for a job there).
async function hostIn(dir: string): Promise<string> {
  const h = await until(
    async () =>
      (await ac("GET", "/v1/hosts")).hosts.find(
        (x: any) => x.directory === dir && x.online,
      ),
    90_000,
    `the host of ${dir}`,
  )
  return h.id
}

// The scenario's job's runs as sessions of its own (their transcripts and
// cost count with the scenario's).
async function keepRuns(ctx: Ctx, name: string, as = "run") {
  const runs = (await ac("GET", `/v1/runs?job=${name}`).catch(() => null))
    ?.runs as any[] | undefined
  for (const [i, r] of (runs ?? []).entries())
    if (r.session)
      ctx.others = [
        ...(ctx.others ?? []),
        {
          ...ctx,
          scenario: `${ctx.scenario}-${as}${i + 1}`,
          session: r.session,
        },
      ]
}

// A job of the scenario's own: one per model and scenario.
const jobName = (ctx: Ctx) =>
  `ci-${ctx.m.name}-${ctx.scenario}`.replace(/[^A-Za-z0-9_.-]/g, "-")

// --- running them -----------------------------------------------------------

interface Result {
  model: string
  scenario: string
  ok: boolean
  reason: string | null
  seconds: number
  cost: number
  session: string | null
}

async function runOne(m: ModelDef, scenario: string): Promise<Result> {
  const started = Date.now()
  let ctx: Ctx | undefined
  let reason: string | null
  try {
    ctx = await prepare(m, scenario)
    reason = await SCENARIOS[scenario]!(ctx)
  } catch (err) {
    reason = `error: ${(err as Error).message.slice(0, 300)}`
  }
  let cost = 0
  if (ctx) {
    mkdirSync(join(out, "transcripts"), { recursive: true })
    // the scenario's own session and the others it made (an asker)
    for (const c of [ctx, ...(ctx.others ?? [])]) {
      cost += Number((await session(c).catch(() => ({})))?.cost ?? 0) || 0
      writeFileSync(
        join(out, "transcripts", `${m.name}-${c.scenario}.txt`),
        await transcript(c).catch((e) => `no transcript: ${e}\n`),
      )
    }
  }
  const r: Result = {
    model: m.name,
    scenario,
    ok: reason === null,
    reason,
    seconds: Math.round((Date.now() - started) / 1000),
    cost,
    session: ctx?.session ?? null,
  }
  log(
    `${r.ok ? "pass" : "FAIL"} ${m.name} ${scenario} ${r.seconds}s ` +
      `$${cost.toFixed(4)}${reason ? `: ${reason}` : ""}`,
  )
  return r
}

async function pool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        results[i] = await fn(items[i]!)
      }
    }),
  )
  return results
}

async function main_() {
  const wantScenarios = list(opt.scenarios ?? process.env.AGENT_SCENARIOS)
  const scenarios = Object.keys(SCENARIOS).filter(
    (s) => !wantScenarios.length || wantScenarios.includes(s),
  )
  if (!models.length || !scenarios.length)
    throw new Error("no models or no scenarios to run")
  log(
    `models: ${models.map((m) => m.name).join(", ")}; ` +
      `scenarios: ${scenarios.join(", ")}`,
  )
  await start()
  const pairs = models.flatMap((m) => scenarios.map((s) => ({ m, s })))
  const results = await pool(pairs, Number(opt.concurrency) || 12, (p) =>
    runOne(p.m, p.s),
  )
  writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2))
  const passed = results.filter((r) => r.ok).length
  const spend = results.reduce((sum, r) => sum + r.cost, 0)
  console.log("")
  for (const m of models) {
    const mine = results.filter((r) => r.model === m.name)
    console.log(
      `${m.name.padEnd(10)} ${mine.filter((r) => r.ok).length}/` +
        `${mine.length}  $${mine
          .reduce((s, r) => s + r.cost, 0)
          .toFixed(4)}  ${mine
          .filter((r) => !r.ok)
          .map((r) => r.scenario)
          .join(" ")}`,
    )
  }
  console.log(
    `agents: ${passed} pass, ${results.length - passed} fail; ` +
      `spend $${spend.toFixed(4)}`,
  )
  return passed === results.length ? 0 : 1
}

// The processes stop and the scratch folders go (the copy of the provider's
// key with them): at the end, and when ci/run.sh's timeout or a ^C stops
// the run (`finally` does not run then).
function cleanUp() {
  stop()
  rmSync(tmp, { recursive: true, force: true })
  if (process.env.AGENTS_SCRATCH_NOTE)
    rmSync(process.env.AGENTS_SCRATCH_NOTE, { force: true })
}
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
  process.on(signal, () => {
    log(`stopped by ${signal}; cleaning up`)
    cleanUp()
    process.exit(130)
  })

let code = 1
try {
  code = await main_()
} catch (err) {
  log(`error: ${(err as Error).message}`)
} finally {
  cleanUp()
}
process.exit(code)
