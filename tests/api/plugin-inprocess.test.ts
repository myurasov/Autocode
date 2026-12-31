/*
 * The real plugin module, set up with a fake OpenCode plugin context (in the
 * shapes OpenCode 2.3.0 uses), against an in-process server: the parts of its
 * wiring that real OpenCode cannot be made to show on demand.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promptId } from "../../server/src/delivery.ts"
import {
  call,
  PRESET_CONSUMER,
  type TestServer,
  testServer,
} from "../helpers/server.ts"
import { until } from "../helpers/wait.ts"

const root = mkdtempSync(join(tmpdir(), "autocode-plugin-"))
const saved: Record<string, string | undefined> = {}
const savedArgv = [...process.argv]
const cleanups: (() => Promise<void>)[] = []
let t: TestServer
let plugin: any
let api: FakeApi

function setEnv(name: string, value: string | undefined) {
  if (!(name in saved)) saved[name] = process.env[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

// The messages that OpenCode has of a session (1.6.7), by the session; a
// Subagent's session is named after its parent's, with "_" and a word.
// What happens to a session while its messages are read (each time).
const records = new Map<string, any[] | "unreadable" | "no list">()
const meanwhile = new Map<string, () => void>()

interface ApiRequest {
  method: string
  path: string
  // the query, when the request has one ("?type=assistant")
  query?: string
  authorization: string
  body: any
}

interface FakeApi {
  url: string
  requests: ApiRequest[]
  // The process ID /api/info gives: this process unless a test says otherwise.
  infoPid: number
  stop: () => void
}

// The harness's session and message behind each OpenCode session's last
// answer (1.1.0-rc7: which model answered).
const natives = new Map<string, { sessionID: string; messageID: string }>()

// OpenCode's automations, as its local API lists them (2.4 and later); an
// OpenCode without them (`undefined`: the minimum, 2.3.0) answers 404.
let automations: any[] | undefined

/*
 * A session's model (1.4.0): OpenCode's list of models as its local API
 * gives it for a folder (`undefined`: the API does not answer, and the
 * plugin's own list serves); the model each session was set to through the
 * API; and the sessions OpenCode refuses to set one for.
 */
let listed: any[] | undefined
const modelsSet = new Map<string, any>()
const modelRefused = new Set<string>()
// the plugin's own list of models (ctx.model.list) cannot be read either
let ownListFails = false
// models that this OpenCode has besides MODELS (1.8.4: Cursor's)
let moreModels: any[] = []
// how often that list was read, and what a look at it waits for
let ownLists = 0
let slowList: ReturnType<typeof Promise.withResolvers<void>> | undefined

// The sessions that run a turn now, as OpenCode's local API says them
// (`undefined`: it does not answer that).
let working: string[] | undefined

/*
 * An OpenCode server's local API, as far as the plugin uses it: /api/info
 * (version and process ID, as @opencode/client's discovery reads it), a
 * session's environment, and its last assistant message. It wants the
 * password "pw".
 */
function fakeApi(): FakeApi {
  const requests: ApiRequest[] = []
  const state = { infoPid: process.pid }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (req) => {
      const url = new URL(req.url)
      const authorization = req.headers.get("authorization") ?? ""
      const text = await req.text()
      requests.push({
        method: req.method,
        path: url.pathname,
        ...(url.search ? { query: url.search } : {}),
        authorization,
        body: text ? JSON.parse(text) : undefined,
      })
      if (authorization !== `Basic ${btoa("opencode:pw")}`)
        return new Response("unauthorized", { status: 401 })
      if (url.pathname === "/api/info")
        return Response.json({ version: "2.3.0", pid: state.infoPid })
      if (
        req.method === "PUT" &&
        /^\/api\/session\/[^/]+\/environment$/.test(url.pathname)
      )
        return new Response(null, { status: 204 })
      // a session's last assistant message, with the harness's own session
      // and message on its content (a claude-agent session's)
      const message = /^\/api\/session\/([^/]+)\/message$/.exec(url.pathname)
      // a run's session looked into before it is deleted (1.6.7): its
      // messages of a type, and its Subagents' sessions
      const of = message ? decodeURIComponent(message[1]!) : ""
      const said = records.get(of)
      if (req.method === "GET" && said) {
        if (said === "unreadable") return new Response("no", { status: 500 })
        if (said === "no list") return Response.json({ messages: [] })
        const type = url.searchParams.get("type")
        const data = said.filter((m) => m.type === type)
        // (the prompts are read: what comes now is not among them)
        if (type === "user") meanwhile.get(of)?.()
        return Response.json({ data })
      }
      if (req.method === "GET" && url.pathname === "/api/session")
        return Response.json({
          data: [...records.keys()]
            .filter((id) =>
              id.startsWith(`${url.searchParams.get("parentID")}_`),
            )
            .map((id) => ({ id })),
        })
      if (req.method === "GET" && message) {
        const native = natives.get(decodeURIComponent(message[1]!))
        return Response.json({
          data: native
            ? [{ type: "assistant", content: [{ type: "text", native }] }]
            : [],
        })
      }
      // OpenCode 2.4's automations: the list (all, or one session's own)
      // and the pause
      if (automations && url.pathname === "/api/experimental/automation") {
        const of = url.searchParams.get("sessionID")
        return Response.json({
          data: automations.filter((a) => !of || a.sessionID === of),
        })
      }
      const pause = /^\/api\/experimental\/automation\/([^/]+)\/pause$/.exec(
        url.pathname,
      )
      if (automations && req.method === "POST" && pause) {
        const found = automations.find((a) => a.id === pause[1])
        if (!found) return new Response("not found", { status: 404 })
        found.status = "paused"
        return Response.json({ data: found })
      }
      // the sessions that run a turn now: a map from each to its state
      if (working && url.pathname === "/api/session/active")
        return Response.json({
          data: Object.fromEntries(working.map((s) => [s, { type: "busy" }])),
        })
      // OpenCode's models for a folder, and a session's model set
      if (req.method === "GET" && url.pathname === "/api/model" && listed)
        return Response.json({
          location: { directory: url.searchParams.get("location[directory]") },
          data: listed,
        })
      const model = /^\/api\/session\/([^/]+)\/model$/.exec(url.pathname)
      if (req.method === "POST" && model) {
        const id = decodeURIComponent(model[1]!)
        if (modelRefused.has(id))
          return Response.json(
            { name: "ModelError", message: "no such model here" },
            { status: 400 },
          )
        // as OpenCode 2.3.0 keeps it: a model set without a variant reads
        // back with the variant "default"
        modelsSet.set(id, { variant: "default", ...JSON.parse(text).model })
        return new Response(null, { status: 204 })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    get infoPid() {
      return state.infoPid
    },
    set infoPid(pid: number) {
      state.infoPid = pid
    },
    stop: () => server.stop(true),
  }
}

// The environments the plugin set for a session, oldest first.
function environments(session: string): Record<string, string>[] {
  return api.requests
    .filter(
      (r) =>
        r.method === "PUT" && r.path === `/api/session/${session}/environment`,
    )
    .map((r) => r.body.variables)
}

/*
 * How OpenCode was started, as the plugin finds out at setup: `opencode serve`
 * with --port and a password (the fake API), the same with that port
 * answering as another process, the background service (its registration
 * file, as @opencode/client's discover() reads it), one whose registration
 * names another process, or a standalone server (`serve --stdio --port 0`,
 * no password).
 */
type Started =
  | "serve"
  | "serve-elsewhere"
  | "service"
  | "service-other-pid"
  | "standalone"

function startedAs(how: Started) {
  const port = new URL(api.url).port
  const bin = ["/usr/bin/opencode", "/x/opencode"]
  const argv = how.startsWith("serve")
    ? [...bin, "serve", "--hostname", "0.0.0.0", "--port", port]
    : how === "standalone"
      ? [...bin, "serve", "--stdio", "--port", "0"]
      : [...bin, "serve", "--service"]
  process.argv.splice(0, process.argv.length, ...argv)
  // OPENCODE_PASSWORD would win over it (the CI runner has one)
  setEnv("OPENCODE_PASSWORD", undefined)
  setEnv("OPENCODE_SERVER_PASSWORD", how.startsWith("serve") ? "pw" : undefined)
  api.infoPid = how === "serve-elsewhere" ? process.pid + 1 : process.pid
  const state = join(root, `state-${how}`)
  mkdirSync(join(state, "opencode"), { recursive: true })
  if (how.startsWith("service"))
    writeFileSync(
      join(state, "opencode", "service.json"),
      JSON.stringify({
        id: "svc",
        version: "2.3.0",
        url: api.url,
        pid: how === "service-other-pid" ? process.pid + 1 : process.pid,
        password: "pw",
      }),
    )
  setEnv("XDG_STATE_HOME", state)
}

beforeAll(async () => {
  t = await testServer({ pollWait: 1 })
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({ url: t.url, consumer_token: PRESET_CONSUMER }),
  )
  setEnv("AUTOCODE_CONFIG", join(root, "config.json"))
  // the plugin's log (in the Autocode home) and the host ID's data folder stay
  // inside this test's folder
  setEnv("AUTOCODE_HOME", join(root, "home"))
  setEnv("XDG_DATA_HOME", join(root, "data"))
  // the harness's transcripts (1.1.0-rc7: which model answered)
  setEnv("CLAUDE_CONFIG_DIR", join(root, "claude"))
  api = fakeApi()
  plugin = (await import("../../plugin/src/index.ts")).default
})

afterAll(async () => {
  for (const c of cleanups.splice(0)) await c()
  await t.stop()
  api.stop()
  process.argv.splice(0, process.argv.length, ...savedArgv)
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(root, { recursive: true, force: true })
})

interface Session {
  id: string
  parentID?: string
  directory: string
  // its own model (else OpenCode's default one)
  model?: { providerID: string; id: string; variant?: string }
  // when it last changed, as OpenCode says it (none: it does not say)
  updated?: number
  // its last reply
  said?: string
}

// OpenCode's models, the second its default; and sessions whose read fails,
// or does not come back until the test lets it.
const MODELS = [
  { providerID: "big", id: "one", limit: { context: 1_000_000 } },
  { providerID: "small", id: "default", limit: { context: 128_000 } },
  {
    providerID: "claude-agent",
    id: "fable",
    name: "Fable 5.2",
    limit: { context: 1_000_000 },
    cost: [{ input: 8, output: 40, cache: { read: 0.2, write: 10 } }],
  },
]
const unreadable = new Set<string>()
const hanging = new Map<string, Promise<void>>()
// the session hooks this OpenCode refuses: registering one throws
const noHooks = new Set<string>()

interface Fake {
  tools: any[]
  hooks: Record<string, (event: any) => any>
  emit: (event: any) => void
  // ctx.session.prompt and ctx.session.interrupt calls, oldest first
  calls: { kind: string; input: any }[]
  // the skills the plugin's skill transforms add now
  skills: () => any[]
}

// OpenCode's plugin storage (ctx.storage), shared by instances, as on disk.
const storage = new Map<string, unknown>()

/*
 * A plugin context with what the plugin uses: sessions (get, list, prompt,
 * interrupt, hooks), tool and shell hooks, skills, storage, and an event
 * stream that carries every folder's events, as OpenCode's does. OpenCode runs
 * as `opencode serve` with the fake local API unless told otherwise.
 */
async function startPlugin(
  directory: string,
  sessions: Session[],
  how: Started = "serve",
  // the OpenCode it runs in: the minimum unless told otherwise
  version = "2.3.0",
): Promise<Fake> {
  mkdirSync(directory, { recursive: true })
  startedAs(how)
  const tools: any[] = []
  const hooks: Record<string, (event: any) => any> = {}
  const calls: { kind: string; input: any }[] = []
  const skillTransforms: ((editor: any) => void)[] = []
  const queue: any[] = []
  let wake: (() => void) | undefined
  const ctx = {
    location: { directory },
    app: { version },
    storage: {
      get: async (key: string) => structuredClone(storage.get(key)),
      set: async (key: string, value: unknown) => {
        storage.set(key, structuredClone(value))
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, value]) => ({ key, value })),
      }),
    },
    // OpenCode's models: the default one, and the one a session may have
    model: {
      list: async () => {
        ownLists++
        if (ownListFails) throw new Error("no models")
        const now = [...MODELS, ...moreModels]
        await slowList?.promise
        return now
      },
      default: async () => MODELS[1],
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        await hanging.get(sessionID)
        if (unreadable.has(sessionID)) throw new Error("busy")
        const s = sessions.find((x) => x.id === sessionID)
        // core's error for a missing session (in-process), not the HTTP API's
        if (!s)
          throw Object.assign(new Error(""), {
            _tag: "Session.NotFoundError",
            sessionID,
          })
        return {
          id: s.id,
          parentID: s.parentID,
          location: { directory: s.directory },
          ...((modelsSet.get(s.id) ?? s.model)
            ? { model: modelsSet.get(s.id) ?? s.model }
            : {}),
          ...(s.updated === undefined ? {} : { time: { updated: s.updated } }),
        }
      },
      // a run's session (1.6.13)
      create: async (input: any) => {
        const id = `ses_new_${crypto.randomUUID().slice(0, 8)}`
        calls.push({ kind: "create", input })
        sessions.push({ id, directory })
        return { id }
      },
      context: async ({ sessionID }: { sessionID: string }) => {
        const said = sessions.find((s) => s.id === sessionID)?.said
        return said === undefined
          ? []
          : [{ type: "assistant", content: [{ type: "text", text: said }] }]
      },
      remove: async (input: any) => {
        calls.push({ kind: "remove", input })
      },
      // top-level sessions, or a session's Subagents
      list: async (input: {
        directory?: string
        parentID?: string | null
        limit?: number
      }) => ({
        data: sessions
          .filter(
            (s) =>
              (input.directory === undefined ||
                s.directory === input.directory) &&
              (s.parentID ?? null) === (input.parentID ?? null),
          )
          .slice(0, input.limit ?? 50)
          .map((s) => ({ id: s.id, location: { directory: s.directory } })),
        cursor: {},
      }),
      prompt: async (input: any) => {
        calls.push({ kind: "prompt", input })
        return { id: input.id }
      },
      interrupt: async (input: any) => {
        calls.push({ kind: "interrupt", input })
        return { interrupted: true }
      },
      // as OpenCode 2.4.5 answers: the input it made of the compaction
      compact: async (input: any) => {
        calls.push({ kind: "compact", input })
        return {
          id: `msg_cmp_${input.sessionID}`,
          sessionID: input.sessionID,
          time: { created: Date.now() },
          type: "compaction",
          payload: {},
          delivery: input.delivery ?? "queue",
        }
      },
      hook: async (name: string, fn: any) => {
        if (noHooks.has(name)) throw new Error(`no session hook ${name}`)
        hooks[`session.${name}`] = fn
      },
    },
    skill: {
      transform: async (fn: (editor: any) => void) => {
        skillTransforms.push(fn)
      },
      reload: async () => {},
    },
    tool: {
      transform: async (fn: (registry: any) => void) =>
        fn({ add: (tool: any) => tools.push(tool) }),
      hook: async (name: string, fn: any) => {
        hooks[`tool.${name}`] = fn
      },
    },
    shell: {
      hook: async (name: string, fn: any) => {
        hooks[`shell.${name}`] = fn
      },
    },
    event: {
      // as OpenCode's: only the types asked for, when types are named
      subscribe: ({
        signal,
        types,
      }: {
        signal?: AbortSignal
        types?: string[]
      }) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal?.aborted) {
            const next = queue.shift()
            // (this OpenCode's stream ends: the plugin opens another)
            if (next?.type === "stream.ended") return
            if (next) {
              if (!types || types.includes(next.type)) yield next
              continue
            }
            await new Promise<void>((resolve) => {
              wake = resolve
              signal?.addEventListener("abort", () => resolve())
            })
          }
        },
      }),
    },
  }
  const cleanup = await plugin.setup(ctx)
  if (cleanup) cleanups.push(cleanup)
  api.infoPid = process.pid
  return {
    tools,
    hooks,
    calls,
    skills: () => {
      const added: any[] = []
      for (const fn of skillTransforms) fn({ add: (x: any) => added.push(x) })
      return added
    },
    emit: (event) => {
      queue.push(event)
      wake?.()
    },
  }
}

function logCount(text: string): number {
  const file = join(root, "home", "logs", "plugin.log")
  return existsSync(file)
    ? readFileSync(file, "utf8").split(text).length - 1
    : 0
}

async function connected(start: () => Promise<Fake>): Promise<Fake> {
  const before = logCount("connected to")
  const fake = await start()
  await until(() => logCount("connected to") > before, {
    what: "the plugin to connect",
  })
  return fake
}

const me = (fake: Fake) => fake.tools.find((x) => x.name === "autocode_me")

/*
 * What OpenCode 2.2.0 does for one tool call before the tool runs (and, for the
 * shell tool, before it builds the shell's environment): execute.before,
 * awaited.
 */
function toolCall(fake: Fake, tool: string, session: string, id: string) {
  return fake.hooks["tool.execute.before"]!({
    tool,
    sessionID: session,
    id,
    input: tool === "shell" ? { command: "git status" } : {},
  })
}

async function sessionOf(token: string | undefined) {
  return (await call(t.url, token ?? "", "GET", "/v1/me")).body?.session
}

describe("the plugin in-process", () => {
  test("a session in an OpenCode process whose plugin instance was superseded can still register", async () => {
    const dir = join(root, "work-a")
    // two OpenCode processes with the same data folder (so the same sessions)
    // and the same workspace folder
    const sessions: Session[] = [
      { id: "ses_old", directory: dir },
      { id: "ses_new", directory: dir },
    ]
    const older = await connected(() => startPlugin(dir, sessions))
    await startPlugin(dir, sessions)
    await until(() => logCount("superseded by a newer instance") > 0, {
      timeoutMs: 15_000,
      what: "the first instance to step back",
    })
    const out = await me(older).execute(
      { action: "register", id: "inproc:older" },
      { sessionID: "ses_old" },
    )
    expect(out.content).toStartWith("Registered as inproc:older (status idle).")
    // the owner deletes that session in the older process: only that process's
    // event stream carries it
    sessions.splice(0, 1)
    older.emit({ type: "session.deleted", data: { sessionID: "ses_old" } })
    await until(
      async () =>
        (
          await call(t.url, t.admin, "GET", "/v1/history?kind=session.deleted")
        ).body.history.some((h: any) => h.session === "ses_old"),
      {
        timeoutMs: 8000,
        what: "the superseded instance to report the deletion",
      },
    )
  })

  test("each shell call sets its session's environment: OpenCode's own environment plus the session's values", async () => {
    const dir = join(root, "work-b")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_a", directory: dir },
        { id: "ses_b", directory: dir },
      ]),
    )
    await toolCall(fake, "read", "ses_b", "call_read")
    expect(environments("ses_b")).toEqual([])
    await toolCall(fake, "shell", "ses_b", "call_b")
    const put = api.requests.find(
      (r) => r.path === "/api/session/ses_b/environment",
    )!
    expect(put.authorization).toBe(`Basic ${btoa("opencode:pw")}`)
    const [env] = environments("ses_b")
    expect(env!.PATH).toBe(process.env.PATH!)
    expect(env!.AUTOCODE_URL).toBe(t.url)
    expect(env!.AUTOCODE_SERVER_ID).toBe(t.server.id)
    expect(env!.AUTOCODE_SESSION).toBe("ses_b")
    expect(await sessionOf(env!.AUTOCODE_TOKEN)).toBe("ses_b")
    /*
     * set again at the next shell call, with the same token (2026-11-08: an
     * OpenCode client replaces a session's environment when it opens it);
     * another session's shells are left alone
     */
    await toolCall(fake, "shell", "ses_b", "call_b2")
    expect(environments("ses_b").length).toBe(2)
    expect(environments("ses_b")[1]!.AUTOCODE_TOKEN).toBe(env!.AUTOCODE_TOKEN)
    expect(environments("ses_a")).toEqual([])
  })

  /*
   * 1.8.3 (the owner, 2026-12-30: "a"): Autocode's tokens are hidden in what
   * a session reads. The events are as OpenCode 2.4.5 gives them.
   */
  test("a token in a tool's result, in its error and in a background command's end is hidden, in every session", async () => {
    const dir = join(root, "work-hide")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_hide", directory: dir }]),
    )
    const token = `acs_${"Ab1-_".repeat(8)}xyw`
    const note = "[an Autocode token, hidden]"
    const after = fake.hooks["tool.execute.after"]!
    const base = { tool: "shell", sessionID: "ses_hide", id: "c1", input: {} }
    const done: any = {
      ...base,
      status: "completed",
      result: {
        output: { exitCode: 0, output: `${token}\n` },
        content: [{ type: "text", text: `${token}\n` }],
        metadata: { exit: 0 },
      },
    }
    await after(done)
    expect(done.result).toEqual({
      output: { exitCode: 0, output: `${note}\n` },
      content: [{ type: "text", text: `${note}\n` }],
      metadata: { exit: 0 },
    })
    // (OpenCode takes an error on by its class: the same one goes on)
    class ToolFailure extends Error {}
    const error = new ToolFailure(`File not found: ${token}.txt`)
    const failed: any = { ...base, status: "error", error }
    await after(failed)
    expect(failed.error).toBe(error)
    expect(error.message).toBe(`File not found: ${note}.txt`)
    // what cannot be looked at stays, and the tool's result is not lost
    const odd: any = { ...base, status: "completed" }
    odd.result = Object.defineProperty({}, "content", {
      enumerable: true,
      get: () => {
        throw new Error("no")
      },
    })
    const { result } = odd
    await after(odd)
    expect(odd.result).toBe(result)
    for (const kind of ["context", "compaction", "generate"]) {
      const end = `<background-result kind="shell">\n${token}\n</background-result>`
      const user = (text: string) => ({
        role: "user",
        content: [{ type: "text", text }],
      })
      const event = {
        sessionID: "ses_hide",
        system: [],
        messages: [user(`use ${token}`), user(end)],
      }
      await fake.hooks[`session.${kind}`]!(event)
      expect(event.messages).toEqual([
        user(`use ${token}`),
        user(end.replace(token, note)),
      ])
    }
  })

  test("a wake's check that prints the environment wakes the agent without its token", async () => {
    const dir = join(root, "work-check-hide")
    mkdirSync(dir, { recursive: true })
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_checkhide", directory: dir }]),
    )
    await me(fake).execute(
      { action: "register", id: "inproc:checkhide" },
      { sessionID: "ses_checkhide" },
    )
    const { host_id: host } = t.server.db
      .query("SELECT host_id FROM sessions WHERE id = 'ses_checkhide'")
      .get() as { host_id: string }
    t.server.db
      .query(
        "INSERT INTO instructions (id, host_id, type, payload, created_at) " +
          "VALUES ('in_checkhide', ?, 'check', ?, ?)",
      )
      .run(
        host,
        JSON.stringify({
          session: "ses_checkhide",
          command: "env | grep AUTOCODE_TOKEN; echo end",
          output_limit: 4000,
        }),
        Date.now(),
      )
    const row = await until(
      async () =>
        t.server.db
          .query(
            "SELECT result FROM instructions WHERE id = 'in_checkhide' " +
              "AND acked_at IS NOT NULL",
          )
          .get() as { result: string } | undefined,
      { timeoutMs: 40_000, what: "the check's result" },
    )
    expect(JSON.parse(row!.result).result).toMatchObject({
      exit: 0,
      output: "AUTOCODE_TOKEN=[an Autocode token, hidden]\nend\n",
    })
  })

  test("a run is over: the plugin forgets its token, and a shell there later gets a new one", async () => {
    const dir = join(root, "work-over")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_over", directory: dir }]),
    )
    await toolCall(fake, "shell", "ses_over", "o1")
    const old = environments("ses_over")[0]!.AUTOCODE_TOKEN
    const { host_id: host } = t.server.db
      .query("SELECT host_id FROM sessions WHERE id = 'ses_over'")
      .get() as { host_id: string }
    // as jobs.ts does at the end of a run's last turn
    t.server.db
      .query("UPDATE tokens SET revoked_at = 1 WHERE session_id = 'ses_over'")
      .run()
    const told = async (payload: object) => {
      const id = `in_over_${Object.keys(payload).length}`
      t.server.db
        .query(
          "INSERT INTO instructions (id, host_id, type, payload, created_at) " +
            "VALUES (?, ?, 'registration', ?, ?)",
        )
        .run(id, host, JSON.stringify(payload), Date.now())
      await until(
        async () =>
          t.server.db
            .query(
              "SELECT 1 FROM instructions WHERE id = ? AND acked_at IS NOT NULL",
            )
            .get(id),
        { timeoutMs: 40_000, what: "the plugin to take the registration" },
      )
    }
    await told({ session: "ses_over", agent: null, ended: true })
    await toolCall(fake, "shell", "ses_over", "o2")
    const fresh = environments("ses_over").at(-1)!.AUTOCODE_TOKEN
    expect(fresh).not.toBe(old)
    expect(await sessionOf(fresh)).toBe("ses_over")
    // an un-registration that is no run's end leaves the token in use
    await told({ session: "ses_over", agent: null })
    await toolCall(fake, "shell", "ses_over", "o3")
    expect(environments("ses_over").at(-1)!.AUTOCODE_TOKEN).toBe(fresh)
  })

  test("a Subagent's shells get its top-level session's values", async () => {
    const dir = join(root, "work-c")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_top", directory: dir },
        { id: "ses_child", parentID: "ses_top", directory: dir },
      ]),
    )
    await toolCall(fake, "shell", "ses_child", "c1")
    const [env] = environments("ses_child")
    expect(env!.AUTOCODE_SESSION).toBe("ses_top")
    expect(await sessionOf(env!.AUTOCODE_TOKEN)).toBe("ses_top")
  })

  test("after a rotation the plugin sets the new token in the session's environments; the old one is dead", async () => {
    const dir = join(root, "work-d")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_rot", directory: dir },
        { id: "ses_rot_child", parentID: "ses_rot", directory: dir },
      ]),
    )
    await me(fake).execute(
      { action: "register", id: "inproc:rot" },
      { sessionID: "ses_rot" },
    )
    await toolCall(fake, "shell", "ses_rot", "r1")
    await toolCall(fake, "shell", "ses_rot_child", "r2")
    const old = environments("ses_rot")[0]!.AUTOCODE_TOKEN
    expect(environments("ses_rot_child")[0]!.AUTOCODE_TOKEN).toBe(old)
    expect(
      (await call(t.url, t.admin, "POST", "/v1/agents/inproc:rot/token/rotate"))
        .status,
    ).toBe(200)
    await until(
      async () => {
        const rows = t.server.db
          .query(
            "SELECT acked_at, result FROM instructions WHERE type = 'token'",
          )
          .all() as any[]
        return rows.some((r) => r.acked_at && JSON.parse(r.result).ok)
      },
      { what: "the plugin to acknowledge the rotation" },
    )
    expect((await call(t.url, old!, "GET", "/v1/me")).status).toBe(401)
    // set again before the acknowledgement, for the session and its Subagent
    const fresh = environments("ses_rot").at(-1)!.AUTOCODE_TOKEN
    expect(fresh).not.toBe(old)
    expect(environments("ses_rot_child").at(-1)!.AUTOCODE_TOKEN).toBe(fresh)
    expect((await call(t.url, fresh!, "GET", "/v1/me")).body.agent.id).toBe(
      "inproc:rot",
    )
  })

  // The owner, 2026-11-05: a plugin reload or a deploy does not mint a new
  // session token; the one in OpenCode's plugin storage is used again.
  test("a reloaded plugin uses the session's stored token again; a dead one is replaced", async () => {
    const dir = join(root, "work-store")
    const sessions: Session[] = [{ id: "ses_keep", directory: dir }]
    const tokens = () =>
      (
        t.server.db
          .query(
            "SELECT COUNT(*) AS n FROM tokens WHERE session_id = 'ses_keep'",
          )
          .get() as { n: number }
      ).n
    const first = await connected(() => startPlugin(dir, sessions))
    await me(first).execute(
      { action: "register", id: "inproc:keep" },
      { sessionID: "ses_keep" },
    )
    expect(tokens()).toBe(1)
    // OpenCode loads the plugin again (an update, a reload)
    const again = await connected(() => startPlugin(dir, sessions))
    const out = await me(again).execute(
      { action: "status" },
      { sessionID: "ses_keep" },
    )
    expect(out.content).toContain("Registered as inproc:keep")
    expect(tokens()).toBe(1)
    // a stored token the server no longer takes is replaced once
    t.server.db
      .query("UPDATE tokens SET revoked_at = 1 WHERE session_id = 'ses_keep'")
      .run()
    const third = await connected(() => startPlugin(dir, sessions))
    const after = await me(third).execute(
      { action: "status" },
      { sessionID: "ses_keep" },
    )
    expect(after.content).toContain("Registered as inproc:keep")
    expect(tokens()).toBe(2)
  })

  /*
   * 1.0.1 (the owner, 2026-11-19: "fix for stale host records"): a host's
   * record goes with its sessions' tokens (server.host_expire_after, or
   * `autocode hosts rm`). Red on real OpenCode first
   * (tests/restart/hosts.test.ts): a session's next shell said "refused
   * (unauthorized)". The token the plugin holds, or kept in OpenCode's storage,
   * is dead then, and a shell does not renew a refused token as a tool call
   * does.
   */
  test("after its host's record went, a session's next shell has a living token: one a running plugin holds, and one a reloaded plugin kept", async () => {
    const dir = join(root, "work-gone")
    const sessions: Session[] = [{ id: "ses_gone", directory: dir }]
    const shellToken = async (fake: Fake, id: string) => {
      await toolCall(fake, "shell", "ses_gone", id)
      return environments("ses_gone").at(-1)!.AUTOCODE_TOKEN!
    }
    const alive = async (token: string) =>
      (await call(t.url, token, "GET", "/v1/whoami")).status === 200
    const first = await connected(() => startPlugin(dir, sessions))
    const one = await shellToken(first, "g1")
    expect(await alive(one)).toBe(true)

    // 1. the plugin stays up while the server forgets its host (a laptop
    // asleep for days): what the server does at server.host_expire_after
    const host = (
      t.server.db
        .query("SELECT host_id FROM sessions WHERE id = 'ses_gone'")
        .get() as { host_id: string }
    ).host_id
    for (const sql of [
      "DELETE FROM tokens WHERE session_id IN " +
        "(SELECT id FROM sessions WHERE host_id = ?)",
      "DELETE FROM sessions WHERE host_id = ?",
      "DELETE FROM instructions WHERE host_id = ?",
      "DELETE FROM hosts WHERE id = ?",
    ])
      t.server.db.query(sql).run(host)
    expect(await alive(one)).toBe(false)
    // its next poll is refused, it says hello again, and the session's
    // shells get new values at once
    await until(() => environments("ses_gone").at(-1)!.AUTOCODE_TOKEN !== one, {
      what: "new values for the session's shells",
    })
    const two = await shellToken(first, "g2")
    expect(two).not.toBe(one)
    expect(await alive(two)).toBe(true)

    // 2. OpenCode loads the plugin again (its folder was closed meanwhile):
    // the token it kept in OpenCode's storage is dead
    t.server.db.query("DELETE FROM tokens WHERE session_id = 'ses_gone'").run()
    expect(await alive(two)).toBe(false)
    const second = await connected(() => startPlugin(dir, sessions))
    const three = await shellToken(second, "g3")
    expect(three).not.toBe(two)
    expect(await alive(three)).toBe(true)
  })

  test("hello says whether the plugin can set shell values; where it cannot, a shell call sets nothing", async () => {
    const hostAt = async (dir: string) =>
      (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts.find(
        (h: any) => h.directory === dir,
      )
    const cases: [Started, string, boolean, string][] = [
      ["serve", "serve", true, "work-g1"],
      ["service", "service", true, "work-g2"],
      ["service-other-pid", "service", false, "work-g3"],
      ["standalone", "serve", false, "work-g4"],
      // its port answers, but as another OpenCode process: not this one's API
      ["serve-elsewhere", "serve", false, "work-g5"],
    ]
    for (const [how, kind, can, name] of cases) {
      const dir = join(root, name)
      const session = `ses_${name.replace("-", "_")}`
      const fake = await connected(() =>
        startPlugin(dir, [{ id: session, directory: dir }], how),
      )
      const host = await hostAt(dir)
      expect({
        how,
        kind: host?.process_kind,
        shell_values: host?.shell_values,
      }).toEqual({ how, kind, shell_values: can })
      await toolCall(fake, "shell", session, `${name}-1`)
      expect({ how, set: environments(session).length }).toEqual({
        how,
        set: can ? 1 : 0,
      })
    }
  })

  test("hello reports this folder's top-level sessions, and new ones are reported as they come", async () => {
    const dir = join(root, "work-e")
    const other = join(root, "elsewhere")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_listed", directory: dir },
        { id: "ses_sub", parentID: "ses_listed", directory: dir },
        { id: "ses_elsewhere", directory: other },
      ]),
    )
    const bind = (id: string, session: string) =>
      call(t.url, t.admin, "POST", "/v1/agents", { id, session })
    expect((await bind("inproc:listed", "ses_listed")).status).toBe(201)
    expect((await bind("inproc:sub", "ses_sub")).status).toBe(404)
    expect((await bind("inproc:elsewhere", "ses_elsewhere")).status).toBe(404)
    // OpenCode's event stream carries every folder's sessions; only this
    // folder's top-level ones are this host's
    const created = (
      sessionID: string,
      directory: string,
      parentID?: string,
    ) => ({
      type: "session.created",
      data: {
        sessionID,
        location: { directory },
        ...(parentID ? { parentID } : {}),
      },
    })
    fake.emit(created("ses_other_dir", other))
    fake.emit(created("ses_child_new", dir, "ses_listed"))
    fake.emit(created("ses_fresh", dir))
    await until(
      async () => (await bind("inproc:fresh", "ses_fresh")).status === 201,
      { what: "ses_fresh to be known" },
    )
    expect((await bind("inproc:other", "ses_other_dir")).status).toBe(404)
    expect((await bind("inproc:child", "ses_child_new")).status).toBe(404)
  })

  test("at hello, a session the server knows but OpenCode no longer has (core's not-found error) is reported gone", async () => {
    const dir = join(root, "work-f")
    const sessions: Session[] = [{ id: "ses_will_go", directory: dir }]
    const first = await connected(() => startPlugin(dir, sessions))
    await me(first).execute(
      { action: "register", id: "inproc:gone" },
      { sessionID: "ses_will_go" },
    )
    sessions.splice(0)
    // OpenCode restarts: a new instance of the same host says hello and checks
    // the server's list of its sessions
    await connected(() => startPlugin(dir, sessions))
    await until(
      async () =>
        (
          await call(t.url, t.admin, "GET", "/v1/history?kind=session.deleted")
        ).body.history.some((h: any) => h.session === "ses_will_go"),
      { what: "the gone session to be reported" },
    )
    expect(
      (await call(t.url, t.admin, "GET", "/v1/agents/inproc:gone")).body.agent
        .status,
    ).toBe("offline")
  })
})

/*
 * Tier 0b in the plugin: the server's instructions (inject, interrupt, check,
 * registration), turn events, the agent guide (the autocode skill and the line
 * for registered sessions), and the wake and message tools.
 */
/*
 * The owner, 2026-11-17: "make opencode 2.3 base minumum supported versiobn":
 * in an older OpenCode the plugin is refused by the server; its tools say
 * why, and the owner sees the host, offline, with its version.
 */
describe("the plugin in an OpenCode older than the minimum", () => {
  test("the tools say why they cannot work; the host is listed as not supported", async () => {
    const dir = join(root, "work-old")
    const old = await startPlugin(
      dir,
      [{ id: "ses_old23", directory: dir }],
      "serve",
      "2.2.0",
    )
    await until(() => logCount("Autocode needs v2.3.0 or later") > 0, {
      timeoutMs: 15_000,
      what: "the plugin to be refused",
    })
    const out = await me(old).execute(
      { action: "register", id: "inproc:old23" },
      { sessionID: "ses_old23" },
    )
    expect(out.content).toBe(
      "error: this OpenCode is v2.2.0; Autocode needs v2.3.0 or later. " +
        "Update OpenCode on this machine, then start it again.",
    )
    const hosts = (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts
    expect(hosts.find((h: any) => h.directory === dir)).toMatchObject({
      online: false,
      opencode_version: "2.2.0",
      opencode_supported: false,
    })
  })
})

/*
 * The adversarial review before 1.0.0, the plugin's side.
 */
describe("the review before 1.0.0", () => {
  const agentOf = async (id: string) =>
    (await call(t.url, t.admin, "GET", `/v1/agents/${id}`)).body.agent

  // A session registered before the upgrade has its token in the plugin's
  // storage: in a refused OpenCode it must not go on working with it.
  test("in an OpenCode older than the minimum a session with a stored token is not served either", async () => {
    const dir = join(root, "work-old-stored")
    const sessions: Session[] = [{ id: "ses_stored", directory: dir }]
    const first = await connected(() => startPlugin(dir, sessions))
    const out = await me(first).execute(
      { action: "register", id: "inproc:stored" },
      { sessionID: "ses_stored" },
    )
    expect(out.content).toStartWith("Registered as inproc:stored")
    // the same folder and storage, now in an older OpenCode
    const refusals = logCount("Autocode needs v2.3.0 or later")
    const old = await startPlugin(dir, sessions, "serve", "2.2.9")
    await until(() => logCount("Autocode needs v2.3.0 or later") > refusals, {
      timeoutMs: 15_000,
      what: "the plugin to be refused",
    })
    const reason =
      "error: this OpenCode is v2.2.9; Autocode needs v2.3.0 or later. " +
      "Update OpenCode on this machine, then start it again."
    for (const [name, input] of [
      ["autocode_me", { action: "status" }],
      ["autocode_wake", { action: "list" }],
      ["autocode_message", { action: "send", to: "owner", text: "hi" }],
    ] as const) {
      const res = await old.tools
        .find((x) => x.name === name)!
        .execute(input, { sessionID: "ses_stored" })
      expect(res.content, name).toBe(reason)
    }
    // and its shells get no Autocode values
    const before = environments("ses_stored").length
    await toolCall(old, "shell", "ses_stored", "old_1")
    expect(environments("ses_stored").length).toBe(before)
  })

  // A step whose session could not be read was taken for OpenCode's default
  // model: its window replaced the agent's, and compaction followed it.
  test("a step whose session cannot be read keeps the agent's model, window and effort", async () => {
    const dir = join(root, "work-unreadable")
    const sessions: Session[] = [
      {
        id: "ses_unr",
        directory: dir,
        model: { providerID: "big", id: "one", variant: "max" },
      },
    ]
    const fake = await connected(() => startPlugin(dir, sessions))
    await me(fake).execute(
      { action: "register", id: "inproc:unreadable" },
      { sessionID: "ses_unr" },
    )
    // the plugin learns of the registration by an instruction
    await until(
      async () => {
        const system: any[] = []
        await fake.hooks["session.context"]!({ sessionID: "ses_unr", system })
        return system.length > 0
      },
      { what: "the registration to reach the plugin" },
    )
    const step = (n: number) => ({
      type: "session.step.ended",
      location: { directory: dir },
      data: {
        sessionID: "ses_unr",
        cost: 0.01,
        tokens: { input: 300_000 + n },
        assistantMessageID: `msg_unr${n}`,
      },
    })
    const view = async () => {
      const a = await agentOf("inproc:unreadable")
      return [a.model, a.effort, a.cost?.context_limit, a.cost?.context]
    }
    fake.emit(step(1))
    await until(async () => (await view())[3] === 300_001, {
      what: "the first step",
    })
    expect(await view()).toEqual(["big/one", "max", 1_000_000, 300_001])
    unreadable.add("ses_unr")
    try {
      fake.emit(step(2))
      await until(async () => (await view())[3] === 300_002, {
        what: "the second step",
      })
      expect(await view()).toEqual(["big/one", "max", 1_000_000, 300_002])
    } finally {
      unreadable.delete("ses_unr")
    }
  })
})

describe("the plugin in-process, tier 0b", () => {
  const tool = (fake: Fake, name: string) =>
    fake.tools.find((x) => x.name === name)
  const hostOf = async (dir: string) =>
    (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts.find(
      (h: any) => h.directory === dir && h.online,
    ).id as string
  // Sends an instruction to the plugin and waits for its acknowledgement.
  const instruct = async (host: string, type: string, payload: unknown) => {
    const id = t.server.enqueue(host, type, payload)
    return until(
      () => {
        const state = t.server.instruction(id)
        return state?.acked ? state : undefined
      },
      { timeoutMs: 15_000, what: `the plugin to answer ${type}` },
    )
  }
  const agentOf = async (id: string) =>
    (await call(t.url, t.admin, "GET", `/v1/agents/${id}`)).body.agent
  // Registers a session, and waits until the plugin knows of it (it learns
  // of a registration by an instruction): its steps count from then on.
  const register = async (fake: Fake, session: string, id: string) => {
    await tool(fake, "autocode_me").execute(
      { action: "register", id },
      { sessionID: session },
    )
    await until(
      async () => {
        const system: any[] = []
        await fake.hooks["session.context"]!({ sessionID: session, system })
        return system.length > 0
      },
      { what: `the registration of ${id} to reach the plugin` },
    )
  }

  test("inject and interrupt reach the session; inject waits behind a running turn", async () => {
    const dir = join(root, "work-0b-inject")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_inj", directory: dir }]),
    )
    const host = await hostOf(dir)
    const done = await instruct(host, "inject", {
      session: "ses_inj",
      prompt_id: "msg_0123456789abcdef01234567",
      text: '[autocode] wake "w"\n\nWake "w":\nGo.',
    })
    expect(done.ok).toBe(true)
    expect(fake.calls).toContainEqual({
      kind: "prompt",
      input: {
        sessionID: "ses_inj",
        id: "msg_0123456789abcdef01234567",
        text: '[autocode] wake "w"\n\nWake "w":\nGo.',
        delivery: "queue",
      },
    })
    // a steer goes into the running turn at its next step (the owner,
    // 2026-11-09)
    await instruct(host, "inject", {
      session: "ses_inj",
      prompt_id: "msg_0123456789abcdef01234568",
      text: "[autocode] 1 message, during your turn",
      delivery: "steer",
    })
    expect(fake.calls).toContainEqual({
      kind: "prompt",
      input: {
        sessionID: "ses_inj",
        id: "msg_0123456789abcdef01234568",
        text: "[autocode] 1 message, during your turn",
        delivery: "steer",
      },
    })
    await instruct(host, "interrupt", { session: "ses_inj" })
    expect(fake.calls).toContainEqual({
      kind: "interrupt",
      input: { sessionID: "ses_inj", resume: false },
    })
  })

  /*
   * 1.6.10, the review: OpenCode says that a step failed, with its cost,
   * when the call to the model was over and the turn was stopped while its
   * tools ran, and when a filter cut the answer. The plugin heard only of
   * the steps that ended.
   */
  test("a step that failed with a cost counts like one that ended, once; one without a cost is no step", async () => {
    const dir = join(root, "work-1610-failed-step")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_fs", directory: dir }]),
    )
    await register(fake, "ses_fs", "inproc:failed-step")
    const step = (end: "ended" | "failed", id: string, cost?: number) => ({
      type: `session.step.${end}`,
      location: { directory: dir },
      data: {
        sessionID: "ses_fs",
        assistantMessageID: id,
        ...(cost === undefined
          ? {}
          : { cost, tokens: { input: 1000, output: 10 } }),
        ...(end === "failed"
          ? { error: { type: "aborted", message: "Step interrupted" } }
          : {}),
      },
    })
    fake.emit(step("ended", "msg_fs_1", 0.25))
    fake.emit(step("failed", "msg_fs_2", 2.5))
    fake.emit(step("failed", "msg_fs_3"))
    fake.emit(step("failed", "msg_fs_2", 2.5))
    // one for which no usage came says nothing of the context either (the
    // second review: it was 0 until the next step)
    const none = step("failed", "msg_fs_4", 0)
    none.data.tokens = { input: 0, output: 0 }
    fake.emit(none)
    await until(
      async () =>
        (await agentOf("inproc:failed-step")).cost?.today_usd === 2.75,
      { what: "both steps' cost" },
    )
    await Bun.sleep(300)
    const { cost } = await agentOf("inproc:failed-step")
    expect(cost.today_usd).toBe(2.75)
    expect(cost.context).toBe(1000)
  })

  /*
   * 1.6.10 (the owner, 2026-12-24: "yes" to an alert when a call fails and
   * starts again three times in a row in one turn): only the calls that had
   * begun to answer count, by OpenCode's message of the failed one.
   */
  test("the third call in a row that failed after it had begun to answer is reported, a Subagent's too; one without an answer does not count, and a step that ends starts anew", async () => {
    const dir = join(root, "work-1610-failing")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_fl", directory: dir },
        { id: "ses_fl_sub", directory: dir, parentID: "ses_fl" },
        { id: "ses_nobody", directory: dir },
      ]),
    )
    await register(fake, "ses_fl", "inproc:failing")
    const event = (type: string, session: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: session, ...data },
    })
    let n = 0
    // OpenCode announces the retry of the call that has just failed
    const fails = async (session: string, answered = true) => {
      const id = `msg_${session}_${++n}`
      records.set(session, [
        {
          id,
          type: "assistant",
          model: { providerID: "cursor", id: "gpt-6.3-astra" },
          error: { type: "provider.unknown", message: "Cursor run stalled" },
          time: {
            created: 1000,
            ...(answered ? { firstToken: 2000 } : {}),
            completed: 21_000,
          },
        },
      ])
      fake.emit(
        event("session.retry.scheduled", session, {
          assistantMessageID: id,
          attempt: n,
          at: Date.now() + 5000,
          error: { type: "provider.unknown", message: "Cursor run stalled" },
        }),
      )
      await Bun.sleep(60)
    }
    const step = (session: string) =>
      fake.emit(
        event("session.step.ended", session, {
          cost: 0.01,
          tokens: { input: 10 },
          assistantMessageID: `msg_${session}_ok${++n}`,
        }),
      )
    const seen = async () =>
      (
        await call(t.url, t.admin, "GET", "/v1/history?kind=call.failing")
      ).body.history
        .filter((h: any) => h.agent === "inproc:failing")
        // (each names the failed call's message)
        .map(({ data: { step, ...data } }: any) => {
          expect(step).toStartWith("msg_ses_fl")
          return data
        })
        .reverse()
    fake.emit(event("session.execution.started", "ses_fl"))
    await fails("ses_fl")
    await fails("ses_fl")
    await fails("ses_fl", false)
    step("ses_fl")
    await Bun.sleep(60)
    await fails("ses_fl")
    await fails("ses_fl")
    await fails("ses_fl", false)
    expect(await seen()).toEqual([])
    await fails("ses_fl")
    const report = {
      calls: 3,
      ms: 60_000,
      model: "cursor/gpt-6.3-astra",
      error: "provider.unknown",
      message: "Cursor run stalled",
    }
    await until(async () => (await seen()).length === 1, {
      what: "the report of the third",
    })
    expect(await seen()).toEqual([report])
    // the fourth and the fifth say nothing new; a Subagent's are its own
    await fails("ses_fl")
    await fails("ses_fl")
    for (let i = 0; i < 3; i++) await fails("ses_fl_sub")
    // a session that is no agent's is nobody's to tell of
    for (let i = 0; i < 3; i++) await fails("ses_nobody")
    await until(async () => (await seen()).length === 2, {
      what: "the report of the Subagent's third",
    })
    await Bun.sleep(300)
    expect(await seen()).toEqual([report, { ...report, sub: "ses_fl_sub" }])
    for (const s of ["ses_fl", "ses_fl_sub", "ses_nobody"]) records.delete(s)
  })

  /*
   * 1.6.9, seen live on 2026-12-24: the owner went on in the kept session
   * of a run that had ended. Its Subagents had been stopped, their notices
   * waited there, and the owner's "continue" came behind them: the plugin
   * named the oldest notice as what started the turn, and it was stopped.
   */
  test("a prompt that somebody typed is seen as theirs: behind notices that wait, and soon after the session's Subagents were stopped", async () => {
    const dir = join(root, "work-169-typed")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_kept", directory: dir },
        { id: "ses_kept_sub", directory: dir, parentID: "ses_kept" },
        { id: "ses_all", directory: dir },
        { id: "ses_all_sub", directory: dir, parentID: "ses_all" },
        { id: "ses_cmp", directory: dir },
      ]),
    )
    const host = await hostOf(dir)
    const event = (type: string, session: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: session, ...data },
    })
    let n = 0
    const input = (session: string, type: "user" | "synthetic") => {
      const inboxID = `msg_01a21e50bc9fABCDefgh${100000 + ++n}`
      const item = {
        type,
        payload: { text: "x", metadata: { childID: `${session}_sub` } },
        delivery: "steer",
      }
      fake.emit(event("session.inbox.enqueued", session, { inboxID, item }))
      return inboxID
    }
    const starts = (s: string) =>
      fake.emit(event("session.execution.started", s))
    const ends = (s: string) =>
      fake.emit(event("session.execution.interrupted", s))
    const cuts = (session: string) =>
      fake.calls.filter(
        (c) => c.kind === "interrupt" && c.input.sessionID === session,
      ).length
    // the session is interrupted once more; then nothing is on its way
    const cut = async (session: string, starts: () => void) => {
      const before = cuts(session)
      starts()
      await until(() => cuts(session) > before, {
        what: `an interrupt of ${session}`,
      })
      await Bun.sleep(300)
    }

    // the session of a run that is over, kept: a turn by itself is stopped
    // by the server, with the Subagents
    t.server.db.run(
      `INSERT INTO runs (id, job, started_by, session_id, state, started_at,
         ended_at) VALUES ('kept:1', 'kept', 'owner', 'ses_kept', 'succeeded',
         1, 2)`,
    )
    await cut("ses_kept", () => {
      input("ses_kept", "synthetic")
      starts("ses_kept")
    })
    ends("ses_kept")
    // a stopped Subagent says so: a turn that this begins is stopped too
    await cut("ses_kept", () => {
      input("ses_kept", "synthetic")
      starts("ses_kept")
    })
    ends("ses_kept")
    // the owner types behind the notices that wait: that turn is theirs
    let before = cuts("ses_kept")
    input("ses_kept", "user")
    starts("ses_kept")
    await Bun.sleep(700)
    expect(cuts("ses_kept")).toBe(before)

    // behind a notice that came while a compaction ran: OpenCode goes on
    // with both in the compaction's own execution
    t.server.db.run(
      `INSERT INTO runs (id, job, started_by, session_id, state, started_at,
         ended_at) VALUES ('kept:2', 'kept', 'owner', 'ses_cmp', 'succeeded',
         1, 2)`,
    )
    const compaction = "msg_01a21e50bc9fABCDefgh900000"
    const inbox = (inboxID: string, item?: unknown) =>
      event(
        `session.inbox.${item ? "enqueued" : "delivered"}`,
        "ses_cmp",
        item ? { inboxID, item } : { inboxID },
      )
    fake.emit(
      inbox(compaction, { type: "compaction", payload: {}, delivery: "queue" }),
    )
    starts("ses_cmp")
    fake.emit(inbox(compaction))
    fake.emit(event("session.compaction.started", "ses_cmp"))
    const notice = input("ses_cmp", "synthetic")
    input("ses_cmp", "user")
    fake.emit(event("session.compaction.ended", "ses_cmp"))
    fake.emit(inbox(notice))
    await Bun.sleep(700)
    expect(cuts("ses_cmp")).toBe(0)

    // Stop All: the same in any other session
    await instruct(host, "interrupt", { session: "ses_all" })
    expect(cuts("ses_all_sub")).toBe(1)
    expect(cuts("ses_all")).toBe(1)
    await cut("ses_all", () => {
      input("ses_all", "synthetic")
      starts("ses_all")
    })
    ends("ses_all")
    before = cuts("ses_all")
    input("ses_all", "user")
    starts("ses_all")
    await Bun.sleep(700)
    expect(cuts("ses_all")).toBe(before)
  })

  /*
   * 1.6.7 (the owner, 2026-12-23: "yes" to one day for the sessions of
   * failed runs): before such a deletion the plugin looks whether somebody
   * typed there, and whether OpenCode's own time of the session's last
   * change is more than 5 minutes after the last thing that the server
   * knows of in it. What cannot be read is not deleted.
   */
  test("remove: a session whose time is over goes only when OpenCode says that nobody typed there or used it since; any other deletion goes at once", async () => {
    const dir = join(root, "work-remove")
    const since = 1_000_000_000_000
    const user = (id: string, created: number) => ({
      id,
      type: "user",
      time: { created },
    })
    // the run's own prompt, under an ID of the server's
    const own = [user(promptId(since - 60_000), since - 60_000)]
    const typed = (created: number) =>
      user("msg_01a21e50bc9fABCDefgh123456", created)
    const note = (metadata: any) => ({
      id: "msg_n",
      type: "synthetic",
      metadata,
    })
    const all: Record<
      string,
      [updated?: number, said?: any[] | "unreadable" | "no list"]
    > = {
      ses_idle: [since + 300_000, own],
      ses_used: [since + 300_001, own],
      ses_dark: [undefined, own],
      ses_mute: [since, own],
      // its prompt was taken back: nothing was ever said there
      ses_blank: [since, []],
      // somebody typed there, whatever the clocks say
      ses_typed: [since - 1, [...own, typed(since - 5000)]],
      ses_shell: [since, [...own, { id: "msg_d", type: "shell" }]],
      // a goal is somebody's; a command's end came by itself
      ses_goal: [since, [...own, note({ source: "goal", goalID: "g" })]],
      ses_ended: [since, [...own, note({ source: "shell", shellID: "s" })]],
      ses_unread: [since, "unreadable"],
      ses_other: [since, "no list"],
      // a Subagent's prompt is the run's own; one from after its end not
      ses_calm: [since, own],
      ses_late: [since, own],
    }
    records.set("ses_calm_sub", [typed(since)])
    records.set("ses_late_sub", [typed(since + 1)])
    for (const [id, [, said]] of Object.entries(all)) records.set(id, said!)
    const fake = await connected(() =>
      startPlugin(
        dir,
        Object.entries(all).map(([id, [updated]]) => ({
          id,
          directory: dir,
          ...(updated === undefined ? {} : { updated }),
        })),
      ),
    )
    const host = await hostOf(dir)
    const remove = async (session: string, unused_since?: number) => {
      const got = await instruct(host, "remove", {
        session,
        ...(unused_since === undefined
          ? {}
          : { unused_since, ended: unused_since }),
      })
      return got.ok ? got.result : got.error
    }
    const gone = ["ses_idle", "ses_blank", "ses_ended", "ses_calm"]
    for (const id of gone)
      expect(await remove(id, since), id).toEqual({ removed: id })
    for (const id of [
      "ses_used",
      "ses_dark",
      "ses_typed",
      "ses_shell",
      "ses_goal",
      "ses_late",
    ])
      expect(await remove(id, since), id).toEqual({ removed: null, used: true })
    expect(await remove("ses_none", since)).toEqual({
      removed: "ses_none",
      gone: true,
    })
    // OpenCode does not answer about it, or about its messages: not
    // deleted, and the server hears
    expect(await remove("ses_unread", since)).toContain("answered 500")
    expect(await remove("ses_other", since)).toContain("no list")
    unreadable.add("ses_mute")
    try {
      expect(await remove("ses_mute", since)).toBe("busy")
    } finally {
      unreadable.delete("ses_mute")
    }
    // a succeeded run's, or the owner's Delete Session
    expect(await remove("ses_used")).toEqual({ removed: "ses_used" })
    expect(
      fake.calls
        .filter((c) => c.kind === "remove")
        .map((c) => c.input.sessionID),
    ).toEqual([...gone, "ses_used"])
    records.clear()
  })

  test("remove: what somebody types while the plugin looks is not missed; a session that goes on changing stays", async () => {
    const dir = join(root, "work-remove-meanwhile")
    const at = 1_000_000_000_000
    const at_work = ["ses_now", "ses_once", "ses_restless", "ses_going"].map(
      (id): Session => ({ id, directory: dir, updated: at }),
    )
    const [now, once, restless] = at_work as [Session, Session, Session]
    for (const s of at_work) records.set(s.id, [])
    // somebody types a prompt right after the prompts were read
    meanwhile.set(now.id, () => {
      now.updated = at + 1
      records.set(now.id, [
        { id: "msg_01a21e50bc9fABCDefgh123456", type: "user" },
      ])
    })
    // something of OpenCode's own comes meanwhile, once
    meanwhile.set(once.id, () => {
      once.updated = at + 1
    })
    // it changes at each look
    meanwhile.set(restless.id, () => {
      restless.updated = (restless.updated ?? 0) + 1
    })
    // it is deleted meanwhile
    meanwhile.set("ses_going", () => {
      at_work.splice(3, 1)
    })
    const fake = await connected(() => startPlugin(dir, at_work))
    const host = await hostOf(dir)
    const remove = (session: string) =>
      instruct(host, "remove", { session, unused_since: at, ended: at })
    try {
      expect((await remove(now.id)).result).toEqual({
        removed: null,
        used: true,
      })
      expect((await remove(once.id)).result).toEqual({ removed: once.id })
      const got = await remove(restless.id)
      expect(got.ok).toBe(false)
      expect(got.error).toBe("the session changes while it is looked into")
      // (three looks)
      expect(restless.updated).toBe(at + 3)
      expect((await remove("ses_going")).result).toEqual({
        removed: "ses_going",
        gone: true,
      })
    } finally {
      meanwhile.clear()
      records.clear()
    }
    expect(
      fake.calls
        .filter((c) => c.kind === "remove")
        .map((c) => c.input.sessionID),
    ).toEqual([once.id])
  })

  test("remove: where OpenCode's records cannot be asked for, a session whose time is over stays", async () => {
    const dir = join(root, "work-remove-alone")
    const at = 1_000_000_000_000
    const fake = await connected(() =>
      startPlugin(
        dir,
        [{ id: "ses_alone", directory: dir, updated: at }],
        "standalone",
      ),
    )
    const got = await instruct(await hostOf(dir), "remove", {
      session: "ses_alone",
      unused_since: at,
      ended: at,
    })
    expect(got.ok).toBe(false)
    expect(got.error).toBe("OpenCode's records cannot be read here")
    expect(fake.calls.filter((c) => c.kind === "remove")).toEqual([])
  })

  /*
   * 1.4.3 (the owner picked it from the open points, 2026-12-05): the
   * resume prompt of a cut turn is not typed into a session that works
   * already. OpenCode's background service goes on with such a turn by
   * itself, and a prompt typed behind it would do the work again.
   */
  test("the resume prompt is not typed into a session that runs a turn already; into one that does not, and where OpenCode cannot say, it is; other prompts are typed as before", async () => {
    const dir = join(root, "work-0b-resume")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_res", directory: dir },
        { id: "ses_rest", directory: dir },
      ]),
    )
    const host = await hostOf(dir)
    const typed = () =>
      fake.calls.filter((c) => c.kind === "prompt").map((c) => c.input.id)
    const resume = (session: string, n: number) => ({
      session,
      prompt_id: `msg_0123456789abcdef0123450${n}`,
      text:
        "[autocode] resume\n\nYour last turn was cut off (its OpenCode " +
        "server restarted). Continue where you left off.",
      resume: true,
    })
    try {
      working = ["ses_res"]
      const not = await instruct(host, "inject", resume("ses_res", 1))
      expect(not).toMatchObject({
        ok: true,
        result: { injected: false, working: true },
      })
      expect(typed()).toEqual([])
      // another session of the folder, at rest: typed
      const rest = await instruct(host, "inject", resume("ses_rest", 2))
      expect(rest).toMatchObject({ ok: true, result: { injected: true } })
      expect(typed()).toEqual(["msg_0123456789abcdef01234502"])
      // a prompt that is no resume waits behind the turn, as before
      const wake = await instruct(host, "inject", {
        session: "ses_res",
        prompt_id: "msg_0123456789abcdef01234503",
        text: '[autocode] wake "w"\n\nWake "w":\nGo.',
      })
      expect(wake).toMatchObject({ ok: true, result: { injected: true } })
      // OpenCode does not say which sessions work: typed
      working = undefined
      const blind = await instruct(host, "inject", resume("ses_res", 4))
      expect(blind).toMatchObject({ ok: true, result: { injected: true } })
      expect(typed()).toEqual([
        "msg_0123456789abcdef01234502",
        "msg_0123456789abcdef01234503",
        "msg_0123456789abcdef01234504",
      ])
    } finally {
      working = undefined
    }
  })

  test("a check runs in the folder with the session's values, a time limit and an output limit", async () => {
    const dir = join(root, "work-0b-check")
    await connected(() => startPlugin(dir, [{ id: "ses_chk", directory: dir }]))
    const host = await hostOf(dir)
    const ran = await instruct(host, "check", {
      session: "ses_chk",
      directory: dir,
      command: 'echo "in $(pwd)"; echo "as $AUTOCODE_SESSION" >&2; exit 3',
      timeout_ms: 10_000,
      output_limit: 1000,
    })
    expect(ran.result).toEqual({
      exit: 3,
      output: `in ${dir}\nas ses_chk\n`,
      timed_out: false,
    })
    const started = Date.now()
    const slow = await instruct(host, "check", {
      session: "ses_chk",
      directory: dir,
      command: "echo started; sleep 30.4321 & sleep 30.4321",
      timeout_ms: 500,
      output_limit: 1000,
    })
    expect(slow.result).toMatchObject({ exit: null, timed_out: true })
    expect(Date.now() - started).toBeLessThan(10_000)
    // the time limit killed all of it, the background child too (Linux: the
    // command lines in /proc)
    const running = () =>
      readdirSync("/proc")
        .filter((d) => /^\d+$/.test(d))
        .some((d) => {
          try {
            return readFileSync(`/proc/${d}/cmdline`, "utf8").includes(
              "30.4321",
            )
          } catch {
            return false
          }
        })
    await until(() => !running(), { timeoutMs: 3000, what: "no sleep left" })
    // a child left in the background does not keep a finished check waiting
    const quick = Date.now()
    const done = await instruct(host, "check", {
      session: "ses_chk",
      directory: dir,
      command: "(sleep 5.4321 &); echo ok; exit 0",
      timeout_ms: 10_000,
      output_limit: 1000,
    })
    expect(done.result).toEqual({ exit: 0, output: "ok\n", timed_out: false })
    expect(Date.now() - quick).toBeLessThan(4000)
    const cut = await instruct(host, "check", {
      session: "ses_chk",
      directory: dir,
      command: "seq 1 1000",
      timeout_ms: 10_000,
      output_limit: 10,
    })
    expect(cut.result).toEqual({
      exit: 0,
      output: "1\n2\n3\n4\n5\n",
      timed_out: false,
    })
  })

  test("turn events of this folder's top-level sessions are reported; other folders' and Subagents' are not", async () => {
    const dir = join(root, "work-0b-turns")
    const other = join(root, "work-0b-elsewhere")
    const sessions: Session[] = [
      { id: "ses_turn", directory: dir },
      { id: "ses_turn_child", directory: dir, parentID: "ses_turn" },
      { id: "ses_turn_other", directory: other },
    ]
    const fake = await connected(() => startPlugin(dir, sessions))
    await tool(fake, "autocode_me").execute(
      { action: "register", id: "inproc:turns" },
      { sessionID: "ses_turn" },
    )
    const event = (type: string, session: string, at = dir, data = {}) => ({
      type,
      location: { directory: at },
      data: { sessionID: session, ...data },
    })
    fake.emit(event("session.execution.started", "ses_turn"))
    await until(
      async () => (await agentOf("inproc:turns")).status === "working",
      { what: "the agent to be working" },
    )
    // a Subagent's turn ending, and another folder's, change nothing
    fake.emit(event("session.execution.succeeded", "ses_turn_child"))
    fake.emit(event("session.execution.succeeded", "ses_turn_other", other))
    await Bun.sleep(500)
    expect((await agentOf("inproc:turns")).status).toBe("working")
    fake.emit(
      event("session.execution.failed", "ses_turn", dir, {
        error: { type: "rate_limit", message: "slow down" },
      }),
    )
    // a failed turn: the error state, with OpenCode's error type (tier 0b3)
    await until(
      async () => (await agentOf("inproc:turns")).status === "error",
      { what: "the agent to be in the error state" },
    )
    const failed = await agentOf("inproc:turns")
    expect(failed.last_outcome).toBe("failed")
    expect(failed.error.type).toBe("rate_limit")
    // 1.6.0: with what OpenCode said of it
    expect(failed.error.message).toBe("slow down")
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The error's text
   * sent with its type"): the plugin sends a failed turn's message with
   * its type, one line, masked and cut; none when OpenCode gave none.
   */
  test("a failed turn's report has the error's text: one line, a key masked, at most 500 characters; none when OpenCode gave none", async () => {
    const dir = join(root, "work-160-text")
    const sessions: Session[] = [{ id: "ses_text", directory: dir }]
    const fake = await connected(() => startPlugin(dir, sessions))
    await tool(fake, "autocode_me").execute(
      { action: "register", id: "inproc:text" },
      { sessionID: "ses_text" },
    )
    const event = (type: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_text", ...data },
    })
    const fails = async (error: unknown) => {
      fake.emit(event("session.execution.started"))
      fake.emit(event("session.execution.failed", { error }))
    }
    const text = async () =>
      (
        await call(t.url, t.admin, "GET", "/v1/history?kind=turn.ended")
      ).body.history.filter((h: any) => h.agent === "inproc:text")
    await fails({
      type: "provider.auth",
      message:
        "Provider request failed with HTTP 401\n" +
        "  Authorization: Bearer abc.def-123456 was refused",
    })
    await until(async () => (await text()).length === 1, {
      what: "the failed turn's end",
    })
    expect((await text())[0].data).toEqual({
      outcome: "failed",
      error: "provider.auth",
      message:
        "Provider request failed with HTTP 401 Authorization: Bearer " +
        "[masked] was refused",
    })
    expect((await agentOf("inproc:text")).error.message).toBe(
      "Provider request failed with HTTP 401 Authorization: Bearer " +
        "[masked] was refused",
    )
    await fails({ type: "provider.internal", message: "word ".repeat(300) })
    await until(async () => (await text()).length === 2, {
      what: "the second failed turn's end",
    })
    const long = (await text())[0].data.message
    expect(long.length).toBe(500)
    expect(long.endsWith("…")).toBe(true)
    // no message, and one that is no text: the type alone, as before
    await fails({ type: "provider.timeout" })
    await until(async () => (await text()).length === 3, {
      what: "the third failed turn's end",
    })
    expect((await text())[0].data).toEqual({
      outcome: "failed",
      error: "provider.timeout",
    })
    await fails({ type: "provider.timeout", message: { nested: "x" } })
    await until(async () => (await text()).length === 4, {
      what: "the fourth failed turn's end",
    })
    expect((await text())[0].data).toEqual({
      outcome: "failed",
      error: "provider.timeout",
    })
    /*
     * 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the Russian layout,
     * to "Build a small 1.8.1? Six fixes ..."): OpenCode's error carries
     * the provider's answer; a gateway's has its provider's inside. As a
     * real OpenCode 2.4.5 sent it (/tmp probe, 2026-12-28).
     */
    await fails({
      type: "provider.invalid-request",
      message: "Provider returned error",
      status: 400,
      response: {
        body: JSON.stringify({
          error: {
            message: "Provider returned error",
            code: 400,
            metadata: {
              raw: JSON.stringify({
                error: {
                  message:
                    "Exceeded maximum number of images (50) allowed in the request.",
                  type: "invalid_request_error",
                },
              }),
              provider_name: "Azure",
            },
          },
        }),
      },
    })
    await until(async () => (await text()).length === 5, {
      what: "the fifth failed turn's end",
    })
    expect((await text())[0].data).toEqual({
      outcome: "failed",
      error: "provider.invalid-request",
      message:
        "Provider returned error. The provider said: Exceeded maximum " +
        "number of images (50) allowed in the request.",
    })
  })

  /*
   * 1.1.0-rc7, the plugin's part (the review before it: nothing ran this
   * wiring outside Docker). A turn's start says the session's model; a
   * turn's end, for a claude-agent session only, says which model answered,
   * read from the harness's transcript; and it is said again after the
   * agent left that provider and came back, since the server forgot it.
   */
  test("a turn's start says the session's model; a claude-agent session's turn end says which model answered, again after a provider round trip", async () => {
    const dir = join(root, "work-rc7-model")
    const sessions: Session[] = [
      {
        id: "ses_ans",
        directory: dir,
        model: { providerID: "claude-agent", id: "fable", variant: "max" },
      },
      {
        id: "ses_big",
        directory: dir,
        model: { providerID: "big", id: "one" },
      },
    ]
    // the harness's transcript: another model answered than was asked for
    const harness = "29721054-a533-40cb-af6a-bad287b4b2fd"
    const message = "333bc989-c108-41d5-a6f3-bd24742fbb4c"
    mkdirSync(join(root, "claude", "projects", "-work"), { recursive: true })
    writeFileSync(
      join(root, "claude", "projects", "-work", `${harness}.jsonl`),
      `${JSON.stringify({
        type: "assistant",
        uuid: message,
        isSidechain: false,
        requestedModel: "claude-fable-5-2",
        message: { role: "assistant", model: "claude-opus-4-8" },
      })}\n`,
    )
    for (const id of ["ses_ans", "ses_big"])
      natives.set(id, { sessionID: harness, messageID: message })
    const fake = await connected(() => startPlugin(dir, sessions))
    await register(fake, "ses_ans", "inproc:answered")
    await register(fake, "ses_big", "inproc:big")
    const event = (type: string, session: string) => ({
      type,
      location: { directory: dir },
      data: { sessionID: session },
    })
    const shows = (id: string, what: Record<string, unknown>) =>
      until(
        async () => {
          const a = await agentOf(id)
          return Object.entries(what).every(([k, v]) => a[k] === v)
            ? a
            : undefined
        },
        { what: `${id} to show ${JSON.stringify(what)}` },
      )
    // the turn starts: the model shows at once, before any step ends
    fake.emit(event("session.execution.started", "ses_ans"))
    const working = await shows("inproc:answered", {
      status: "working",
      model: "claude-agent/fable",
    })
    expect(working).toMatchObject({ model_name: "Fable 5.2", effort: "max" })
    expect(working.cost).toMatchObject({
      context_limit: 1_000_000,
      context: null,
    })
    expect(working.answered_model).toBeNull()
    // it ends: which model answered, and which was asked for
    fake.emit(event("session.execution.succeeded", "ses_ans"))
    await shows("inproc:answered", {
      answered_model: "claude-opus-4-8",
      requested_model: "claude-fable-5-2",
    })
    // a session on another provider: nothing is read, nothing is said
    fake.emit(event("session.execution.started", "ses_big"))
    await shows("inproc:big", { status: "working", model: "big/one" })
    fake.emit(event("session.execution.succeeded", "ses_big"))
    await shows("inproc:big", { status: "idle" })
    await Bun.sleep(300)
    // (its last answer is asked for with limit=1; the session's records
    // were read page by page when it registered)
    const lastAnswer = (session: string) =>
      api.requests.filter(
        (r) =>
          r.path === `/api/session/${session}/message` &&
          r.query === "?type=assistant&limit=1&order=desc",
      ).length
    expect(lastAnswer("ses_ans")).toBe(1)
    expect(lastAnswer("ses_big")).toBe(0)
    expect((await agentOf("inproc:big")).answered_model).toBeNull()
    // the agent leaves the provider: the server forgets its answering model
    sessions[0]!.model = { providerID: "big", id: "one" }
    fake.emit(event("session.execution.started", "ses_ans"))
    await shows("inproc:answered", { model: "big/one", answered_model: null })
    fake.emit(event("session.execution.succeeded", "ses_ans"))
    await shows("inproc:answered", { status: "idle" })
    // and comes back: the same answer is said again
    sessions[0]!.model = { providerID: "claude-agent", id: "fable" }
    fake.emit(event("session.execution.started", "ses_ans"))
    await shows("inproc:answered", { model: "claude-agent/fable" })
    fake.emit(event("session.execution.succeeded", "ses_ans"))
    await shows("inproc:answered", {
      answered_model: "claude-opus-4-8",
      requested_model: "claude-fable-5-2",
    })
  })

  /*
   * 1.4.1 (the owner, 2026-12-05: "why messages to ... state that
   * "agent.compact_at" is 100,000??"). OpenCode's list of a provider's
   * models can say a wrong window for a while (the Claude Agent
   * provider's: 200,000 for a model of 1,000,000). The plugin kept the
   * first answer for as long as it ran, and half of it compacted sessions
   * at 100,000. It asks again as each turn starts.
   */
  test("a model's window is asked for again as each turn starts: a wrong one lasts a turn", async () => {
    const dir = join(root, "work-141-window")
    const sessions: Session[] = [
      {
        id: "ses_win",
        directory: dir,
        model: { providerID: "claude-agent", id: "fable", variant: "xhigh" },
      },
    ]
    const fable = MODELS.find((m) => m.id === "fable")!
    const windowIs = (n: number) =>
      until(
        async () =>
          (await agentOf("inproc:window")).cost.context_limit === n ||
          undefined,
        { what: `a window of ${n}` },
      )
    const event = (type: string) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_win" },
    })
    fable.limit.context = 200_000
    try {
      const fake = await connected(() => startPlugin(dir, sessions))
      await register(fake, "ses_win", "inproc:window")
      // OpenCode's list is wrong when the plugin first asks
      fake.emit(event("session.execution.started"))
      await windowIs(200_000)
      fake.emit(event("session.execution.succeeded"))
      // it has the model's own window now: the next turn's start says it
      fable.limit.context = 1_000_000
      fake.emit(event("session.execution.started"))
      await windowIs(1_000_000)
      fake.emit(event("session.execution.succeeded"))
    } finally {
      fable.limit.context = 1_000_000
    }
  })

  // The review before 1.1.0-rc7: the plugin's one event loop waited for
  // the session's model at a turn's start, however long that took.
  test("a turn's start does not wait for a session that cannot be read in time: it is said without the model", async () => {
    const dir = join(root, "work-rc7-slow")
    const sessions: Session[] = [
      {
        id: "ses_slow",
        directory: dir,
        model: { providerID: "big", id: "one" },
      },
      { id: "ses_quick", directory: dir },
    ]
    const fake = await connected(() => startPlugin(dir, sessions))
    await register(fake, "ses_slow", "inproc:slow")
    await register(fake, "ses_quick", "inproc:quick")
    let release = () => {}
    hanging.set("ses_slow", new Promise<void>((resolve) => (release = resolve)))
    try {
      const event = (type: string, session: string) => ({
        type,
        location: { directory: dir },
        data: { sessionID: session },
      })
      fake.emit(event("session.execution.started", "ses_slow"))
      // another session's turn, behind it in the same stream
      fake.emit(event("session.execution.started", "ses_quick"))
      await until(
        async () => (await agentOf("inproc:quick")).status === "working",
        { timeoutMs: 10_000, what: "the turn behind the slow read" },
      )
      const slow = await agentOf("inproc:slow")
      expect(slow.status).toBe("working")
      expect(slow.model).toBeNull()
    } finally {
      hanging.delete("ses_slow")
      release()
    }
  })

  /*
   * The review before 1.1.0-rc7: a steer prompt that reached its session
   * just after the turn had ended started a new turn, which counted as the
   * owner's. OpenCode announces a prompt under the ID it was given (pinned
   * on real OpenCode by tests/plugin/spike-1-inprocess.test.ts): the plugin
   * says it with the turn's start, and the turn is that message's.
   */
  test("the plugin says which prompt started a turn: a steer prompt that came after its turn ended is its message's turn", async () => {
    const dir = join(root, "work-rc7-steer")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_steer", directory: dir }]),
    )
    await register(fake, "ses_steer", "inproc:steer")
    const event = (type: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_steer", ...data },
    })
    const step = (n: number) =>
      event("session.step.ended", {
        cost: 0.25,
        tokens: { input: 1000 },
        assistantMessageID: `msg_steer_step${n}`,
      })
    const typed = (id: string, delivery: string) =>
      event("session.inbox.enqueued", {
        inboxID: id,
        item: { type: "user", payload: { text: "x" }, delivery },
      })
    const causes = async () =>
      (
        (await call(t.url, t.admin, "GET", "/v1/costs/inproc:steer")).body
          .causes as any[]
      ).map((c) => [c.cause, c.turns, c.usd])
    // the owner types: a turn
    fake.emit(typed("msg_typed_by_the_owner_1", "queue"))
    fake.emit(event("session.execution.started"))
    fake.emit(
      event("session.inbox.delivered", { inboxID: "msg_typed_by_the_owner_1" }),
    )
    fake.emit(step(1))
    await until(
      async () => (await agentOf("inproc:steer")).status === "working",
      { what: "the agent to be working" },
    )
    // a message for it goes into the running turn: a steer prompt
    await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "inproc:steer",
      text: "Hello.",
    })
    const steer = await until(
      () => {
        t.server.tick()
        return fake.calls.find(
          (c) =>
            c.kind === "prompt" &&
            c.input.sessionID === "ses_steer" &&
            c.input.delivery === "steer",
        )
      },
      { what: "the steer prompt" },
    )
    // but the turn ended first: OpenCode starts a new one with the prompt
    fake.emit(event("session.execution.succeeded"))
    fake.emit(typed(steer.input.id, "steer"))
    fake.emit(event("session.execution.started"))
    fake.emit(event("session.inbox.delivered", { inboxID: steer.input.id }))
    fake.emit(step(2))
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await causes()).length === 2, {
      what: "the second turn's step",
    })
    expect(await causes()).toEqual([
      ["message", 1, 0.25],
      ["owner", 1, 0.25],
    ])
  })

  /*
   * 1.6.5 (the owner, 2026-12-22: "implement, cut a release"): a reply came
   * while an agent's model was writing the step that then called wait. It
   * was steered, so the wait could not take it, and OpenCode could deliver
   * it only when the wait ended: the wait sat out its whole time. Now the
   * plugin reports the delivery of a prompt it steered, and until then the
   * server ends a wait at once. The events are OpenCode 2.4.5's (pinned on
   * real OpenCode by tests/plugin/spike-13-steer.test.ts).
   */
  test("a wait does not hold back a message that is in the turn already: it ends at once and says so; the plugin reports the delivery, and the next wait waits", async () => {
    const dir = join(root, "work-165-coming")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_coming", directory: dir }]),
    )
    await register(fake, "ses_coming", "inproc:coming")
    const event = (type: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_coming", ...data },
    })
    const typed = (id: string, delivery: string) =>
      event("session.inbox.enqueued", {
        inboxID: id,
        item: { type: "user", payload: { text: "x" }, delivery },
      })
    const run = async (input: any) => {
      const at = Date.now()
      const res = await tool(fake, "autocode_message").execute(input, {
        sessionID: "ses_coming",
      })
      return { text: res.content as string, ms: Date.now() - at }
    }
    const deliveries = async () =>
      (
        await call(
          t.url,
          t.admin,
          "GET",
          "/v1/history?kind=injection.delivered",
        )
      ).body.history as any[]
    // the owner types: a turn
    fake.emit(typed("msg_typed_by_the_owner_2", "queue"))
    fake.emit(event("session.execution.started"))
    fake.emit(
      event("session.inbox.delivered", { inboxID: "msg_typed_by_the_owner_2" }),
    )
    await until(
      async () => (await agentOf("inproc:coming")).status === "working",
      { what: "the agent to be working" },
    )
    // a message for it goes into the running turn: a steer prompt
    await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "inproc:coming",
      text: "The reply.",
    })
    const steer = await until(
      () => {
        t.server.tick()
        return fake.calls.find(
          (c) =>
            c.kind === "prompt" &&
            c.input.sessionID === "ses_coming" &&
            c.input.delivery === "steer",
        )
      },
      { what: "the steer prompt" },
    )
    fake.emit(typed(steer.input.id, "steer"))
    // the agent's list says it, and its wait ends at once
    expect((await run({ action: "list" })).text).toBe(
      "No messages wait for you. On its way into your turn, at your next " +
        "step: 1 message.",
    )
    const first = await run({ action: "wait", seconds: 20 })
    expect(first.text).toBe(
      "Nothing came for this wait. On its way into your turn: 1 message. " +
        "It comes at your next step, and this wait ended early so that it " +
        "can. Wait again after it if you still need to.",
    )
    expect(first.ms).toBeLessThan(5000)
    // the tool call ended: OpenCode delivers the prompt at the next step
    fake.emit(event("session.inbox.delivered", { inboxID: steer.input.id }))
    await until(async () => (await deliveries()).length === 1, {
      what: "the delivery's report",
    })
    expect((await deliveries())[0]).toMatchObject({
      agent: "inproc:coming",
      data: { id: steer.input.id, ended_wait: true },
    })
    // nothing is on its way: a wait waits its time
    const second = await run({ action: "wait", seconds: 1 })
    expect(second.text).toStartWith("No message came within 1 seconds")
    expect(second.ms).toBeGreaterThanOrEqual(900)
    expect((await run({ action: "list" })).text).toBe(
      "No messages wait for you.",
    )
    // a prompt that OpenCode cancels before it reaches the turn: the
    // plugin says so, and it is not on its way
    await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "inproc:coming",
      text: "Another.",
    })
    const another = await until(
      () => {
        t.server.tick()
        return fake.calls.find(
          (c) =>
            c.kind === "prompt" &&
            c.input.sessionID === "ses_coming" &&
            c.input.delivery === "steer" &&
            c.input.id !== steer.input.id,
        )
      },
      { what: "the second steer prompt" },
    )
    fake.emit(typed(another.input.id, "steer"))
    expect((await run({ action: "read" })).text).toBe(
      "No messages wait for you. On its way into your turn, at your next " +
        "step: 1 message.",
    )
    fake.emit(event("session.inbox.cancelled", { inboxID: another.input.id }))
    // (1.9.0: its message waits again; through 1.8.4 it was lost)
    const list = await until(
      async () => {
        const { text } = await run({ action: "list" })
        return text.startsWith("No messages wait") ? undefined : text
      },
      { what: "the cancelled prompt's message to wait again" },
    )
    expect(list).toStartWith("Waiting: m_")
    expect(list).not.toContain("On its way into your turn")
    expect(await deliveries()).toHaveLength(1)
    fake.emit(event("session.execution.succeeded"))
  })

  /*
   * 1.6.4 (the owner, 2026-12-22: "how did gaming master's context grow to
   * 600+k?"; "repeat 3 times, forcefully compact after"). The events are
   * those of OpenCode 2.4.5 (pinned on real OpenCode by
   * tests/plugin/spike-12-compaction.test.ts).
   */
  test("compact: queued between turns, or into the running turn when the server says steer", async () => {
    const dir = join(root, "work-164-steer")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_cs", directory: dir }]),
    )
    const host = await hostOf(dir)
    const queued = await instruct(host, "compact", { session: "ses_cs" })
    expect(queued.ok).toBe(true)
    expect(queued.result).toMatchObject({
      id: "msg_cmp_ses_cs",
      type: "compaction",
      delivery: "queue",
    })
    const steered = await instruct(host, "compact", {
      session: "ses_cs",
      steer: true,
    })
    expect(steered.result).toMatchObject({ delivery: "steer" })
    expect(
      fake.calls.filter((c) => c.kind === "compact").map((c) => c.input),
    ).toEqual([
      { sessionID: "ses_cs", delivery: "queue" },
      { sessionID: "ses_cs", delivery: "steer" },
    ])
  })

  // What the two tests below share: a registered session whose turn passes
  // the default threshold (500,000), is told, ends, and is compacted.
  const compacting = async (dir: string, session: string, id: string) => {
    const fake = await connected(() =>
      startPlugin(dir, [{ id: session, directory: dir }]),
    )
    await register(fake, session, id)
    // OpenCode's events carry their time: the server orders a session's
    // turn events by it
    let at = Date.now()
    const event = (type: string, data = {}) => ({
      type,
      created: ++at,
      location: { directory: dir },
      data: { sessionID: session, ...data },
    })
    let n = 0
    const step = (input: number) =>
      event("session.step.ended", {
        cost: 0.25,
        tokens: { input },
        assistantMessageID: `msg_${session}_step${++n}`,
      })
    const enqueued = (inboxID: string, item: unknown) =>
      event("session.inbox.enqueued", { inboxID, item })
    const typed = (inboxID: string) =>
      enqueued(inboxID, {
        type: "user",
        payload: { text: "x" },
        delivery: "steer",
      })
    const history = async (kind: string) =>
      (
        await call(
          t.url,
          t.admin,
          "GET",
          `/v1/history?kind=${kind}&agent=${id}`,
        )
      ).body.history as any[]
    const prompt = (start: string) =>
      until(
        () => {
          t.server.tick()
          return fake.calls.find(
            (c) =>
              c.kind === "prompt" &&
              c.input.sessionID === session &&
              String(c.input.text).startsWith(start),
          )
        },
        { what: `the prompt "${start}"` },
      )
    fake.emit(typed(`msg_${session}_1`))
    fake.emit(event("session.execution.started"))
    fake.emit(event("session.inbox.delivered", { inboxID: `msg_${session}_1` }))
    fake.emit(step(600_000))
    await prompt("[autocode] compaction next, during your turn")
    fake.emit(event("session.execution.succeeded"))
    await until(
      () => {
        t.server.tick()
        return fake.calls.find(
          (c) => c.kind === "compact" && c.input.sessionID === session,
        )
      },
      { what: "the compaction" },
    )
    // OpenCode starts its execution
    const input = `msg_cmp_${session}`
    fake.emit(
      enqueued(input, { type: "compaction", payload: {}, delivery: "queue" }),
    )
    fake.emit(event("session.execution.started"))
    fake.emit(event("session.inbox.delivered", { inboxID: input }))
    fake.emit(
      event("session.compaction.started", { reason: "manual", inputID: input }),
    )
    return { fake, event, step, typed, history, prompt, input }
  }

  test("a prompt typed while a compaction runs: the plugin says the compaction's end and the typed turn's start; that turn is measured and told", async () => {
    const dir = join(root, "work-164-typed")
    const id = "inproc:typed"
    const { fake, event, step, typed, history, prompt } = await compacting(
      dir,
      "ses_ty",
      id,
    )
    // the owner types while it runs; OpenCode goes on with the prompt in
    // the same execution, with no idle between
    fake.emit(typed("msg_ses_ty_2"))
    // (OpenCode 2.4.5 names the input with a compaction's start and with
    // its failure, not with its end: the plugin remembers it)
    fake.emit(
      event("session.compaction.ended", {
        reason: "manual",
        text: "## Objective\n- (none)\n",
      }),
    )
    fake.emit(event("session.inbox.delivered", { inboxID: "msg_ses_ty_2" }))
    // the compaction is done while that turn runs
    await until(
      async () => (await history("session.compact.done")).length === 1,
      { what: "the compaction done" },
    )
    expect((await agentOf(id)).status).toBe("working")
    await prompt("[autocode] compaction done, during your turn")
    // its steps count as the context
    fake.emit(step(40_000))
    await until(async () => (await agentOf(id)).cost?.context === 40_000, {
      what: "the typed turn's step",
    })
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await agentOf(id)).status === "idle", {
      what: "the turn's end",
    })
    // the owner's two turns; the compaction is done once
    const causes = (
      (await call(t.url, t.admin, "GET", `/v1/costs/${id}`)).body
        .causes as any[]
    ).map((c) => [c.cause, c.turns, c.usd])
    expect(causes).toContainEqual(["owner", 2, 0.5])
    expect((await history("session.compact.done")).length).toBe(1)
    expect((await history("session.compacted")).length).toBe(1)
  })

  /*
   * The end of a compaction names no input in OpenCode 2.4.5: the plugin
   * says the one that its start named. So the owner's own compaction, which
   * runs while Autocode's waits behind it, is not taken for Autocode's.
   */
  test("the end of another input's compaction is not Autocode's: the plugin says which input ended", async () => {
    const dir = join(root, "work-164-other")
    const id = "inproc:cother"
    const { fake, event, history, input } = await compacting(dir, "ses_co", id)
    const compactingNow = () =>
      (
        t.server.db
          .query("SELECT compacting FROM agents WHERE id = ?")
          .get(id) as any
      ).compacting
    // the helper started Autocode's; say that another one runs first
    fake.emit(
      event("session.compaction.started", {
        reason: "manual",
        inputID: "msg_the_owners_own",
      }),
    )
    fake.emit(event("session.compaction.ended", { reason: "manual" }))
    fake.emit(
      event("session.compaction.started", { reason: "manual", inputID: input }),
    )
    await new Promise((r) => setTimeout(r, 500))
    expect(compactingNow()).toBe(1)
    fake.emit(event("session.compaction.ended", { reason: "manual" }))
    await until(() => compactingNow() === 2, {
      what: "the end of Autocode's own compaction",
    })
    fake.emit(event("session.execution.succeeded"))
    await until(
      async () => (await history("session.compact.done")).length === 1,
      { what: "the compaction done" },
    )
  })

  test("a compaction that OpenCode says failed: the plugin says so with OpenCode's words, one line, a key masked; no 'compaction done'", async () => {
    const dir = join(root, "work-164-failed")
    const id = "inproc:cfail"
    const { fake, event, history, input } = await compacting(dir, "ses_cf", id)
    const key = "sk-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF"
    fake.emit(
      event("session.compaction.failed", {
        reason: "manual",
        inputID: input,
        error: {
          type: "compaction.failed",
          message:
            "The compaction request cannot be reduced further\n" +
            `without losing the latest exchange or checkpoint (${key})`,
        },
      }),
    )
    // OpenCode ends the execution of a failed compaction as succeeded
    fake.emit(event("session.execution.succeeded"))
    await until(
      async () => (await history("session.compact.failed")).length === 1,
      { what: "the failed compaction" },
    )
    const said = (await history("session.compact.failed"))[0].data.error
    expect(said).toStartWith(
      "compaction.failed: The compaction request cannot be reduced " +
        "further without losing the latest exchange or checkpoint",
    )
    expect(said).not.toContain(key)
    await until(async () => (await agentOf(id)).status === "idle", {
      what: "the turn's end",
    })
    expect(await history("session.compact.done")).toEqual([])
  })

  /*
   * OpenCode 2.3 runs Subagents in the background (the minimum: the owner,
   * 2026-11-17): its idle hook says what still works when a session's turn
   * ends; the plugin tells the server how many Subagents do (a job's run does
   * not end while any does).
   */
  test("a turn that ends while Subagents work in the background says how many; shells do not count", async () => {
    const dir = join(root, "work-23-background")
    const sessions: Session[] = [{ id: "ses_bg", directory: dir }]
    const fake = await connected(() => startPlugin(dir, sessions))
    await tool(fake, "autocode_me").execute(
      { action: "register", id: "inproc:background" },
      { sessionID: "ses_bg" },
    )
    const event = (type: string) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_bg" },
    })
    const ended = async () =>
      (
        await call(
          t.url,
          t.admin,
          "GET",
          "/v1/history?kind=turn.ended&match=inproc:background",
        )
      ).body.history
    const idle = fake.hooks["session.experimental.idle"]!
    fake.emit(event("session.execution.started"))
    await idle({
      sessionID: "ses_bg",
      background: [
        {
          kind: "subagent",
          sessionID: "ses_bg",
          childSessionID: "ses_bg_child1",
          agent: "general",
          description: "one",
        },
        {
          kind: "subagent",
          sessionID: "ses_bg",
          childSessionID: "ses_bg_child2",
          agent: "general",
          description: "two",
        },
        { kind: "shell", sessionID: "ses_bg", shellID: "sh_1", command: "x" },
      ],
    })
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await ended()).length === 1, {
      what: "the first turn's end",
    })
    expect((await ended())[0].data).toEqual({
      outcome: "succeeded",
      background: 2,
    })
    // an image being made counts like a Subagent (the review before 1.0.0)
    fake.emit(event("session.execution.started"))
    await idle({
      sessionID: "ses_bg",
      background: [{ kind: "image", sessionID: "ses_bg", path: "/a.png" }],
    })
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await ended()).length === 2, {
      what: "the image turn's end",
    })
    expect((await ended())[0].data).toEqual({
      outcome: "succeeded",
      background: 1,
    })
    // the next turn: nothing in the background (the last one's count is gone)
    fake.emit(event("session.execution.started"))
    await idle({ sessionID: "ses_bg", background: [] })
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await ended()).length === 3, {
      what: "the second turn's end",
    })
    expect((await ended())[0].data).toEqual({ outcome: "succeeded" })
    // a turn whose idle hook did not run (a failure): none said
    fake.emit(event("session.execution.started"))
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await ended()).length === 4, {
      what: "the third turn's end",
    })
    expect((await ended())[0].data).toEqual({ outcome: "succeeded" })
  })

  /*
   * 1.6.13 (the owner, 2026-12-26: "yes", to "A run then stays open while a
   * command of its own still runs"): the same list has the commands that
   * still run. They are said for a run's session alone.
   */
  test("a run's turn that ends while commands of its own still run says how many, and the run stays open; another session's turn does not say it", async () => {
    const dir = join(root, "work-1613-commands")
    const sessions: Session[] = [{ id: "ses_cmd", directory: dir }]
    // (what its hello says)
    const hellos: any[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (input: any, init: any) => {
      if (String(input).endsWith("/hello")) hellos.push(JSON.parse(init.body))
      return real(input, init)
    }) as typeof fetch
    const fake = await connected(() => startPlugin(dir, sessions)).finally(
      () => {
        globalThis.fetch = real
      },
    )
    const host = (
      await call(t.url, t.admin, "GET", "/v1/hosts")
    ).body.hosts.find((h: any) => h.directory === dir)
    await call(t.url, t.admin, "PUT", "/v1/jobs/inproc-cmd", {
      host: host.id,
      model: "fake/main",
      prompt: "Run the tests.",
      trigger: "fire-only",
    })
    await call(t.url, t.admin, "POST", "/v1/jobs/inproc-cmd/run")
    const run = async () =>
      (await call(t.url, t.admin, "GET", "/v1/runs?job=inproc-cmd")).body
        .runs[0]
    await until(
      async () => {
        t.server.tick()
        return (await run()).state === "running"
      },
      { what: "the run at work" },
    )
    const { id, session } = await run()
    const turn = async (of: string, background: unknown[], last: string) => {
      const event = (type: string) => ({
        type,
        location: { directory: dir },
        data: { sessionID: of },
      })
      const session = sessions.find((s) => s.id === of)
      if (session) session.said = last
      fake.emit(event("session.execution.started"))
      await fake.hooks["session.experimental.idle"]!({
        sessionID: of,
        background,
      })
      fake.emit(event("session.execution.succeeded"))
    }
    const ended = async (agent: string) =>
      (
        await call(
          t.url,
          t.admin,
          "GET",
          `/v1/history?kind=turn.ended&match=${encodeURIComponent(agent)}`,
        )
      ).body.history.map((h: any) => h.data)
    const shell = (n: number) => ({
      kind: "shell",
      sessionID: session,
      shellID: `sh_${n}`,
      command: "x",
    })
    await turn(session, [shell(1), shell(2)], "I wait.")
    await until(async () => (await ended(id)).length === 1, {
      what: "the run's first turn's end",
    })
    expect(await ended(id)).toEqual([{ outcome: "succeeded", commands: 2 }])
    expect((await run()).state).toBe("running")
    // an agent that is no run: its commands are its own choice
    await register(fake, "ses_cmd", "inproc:commands")
    await turn("ses_cmd", [{ ...shell(3), sessionID: "ses_cmd" }], "Up.")
    await until(async () => (await ended("inproc:commands")).length === 1, {
      what: "the agent's turn's end",
    })
    expect(await ended("inproc:commands")).toEqual([{ outcome: "succeeded" }])
    // and the plugin's hello says for how long its process has run
    const said = hellos.find((h) => h.directory === dir)?.process
    expect(said.pid).toBe(process.pid)
    expect(Math.abs(said.up - process.uptime())).toBeLessThan(30)
  })

  /*
   * OpenCode 2.4 runs more in the background (1.4.0): a Code Mode program
   * and a long tool job such as a video. They count like a Subagent at the
   * turn's end (a job's run does not end while one works), and the turn
   * their result starts is the turn's that started them, not the turn's
   * before it.
   */
  test("OpenCode 2.4's background work: a Code Mode program and a video count at the turn's end, and their results' turns are the turn's that started them", async () => {
    const dir = join(root, "work-24-background")
    const fake = await connected(() =>
      startPlugin(dir, [{ id: "ses_cm", directory: dir }]),
    )
    await register(fake, "ses_cm", "inproc:codemode")
    const event = (type: string, data = {}) => ({
      type,
      location: { directory: dir },
      data: { sessionID: "ses_cm", ...data },
    })
    const step = (n: number) =>
      event("session.step.ended", {
        cost: 0.25,
        tokens: { input: 1000 },
        assistantMessageID: `msg_cm_step${n}`,
      })
    const enqueued = (id: string, item: unknown) =>
      event("session.inbox.enqueued", { inboxID: id, item })
    const turn = (id: string, item: unknown, n: number) => {
      fake.emit(enqueued(id, item))
      fake.emit(event("session.execution.started"))
      fake.emit(event("session.inbox.delivered", { inboxID: id }))
      fake.emit(step(n))
    }
    const notice = (metadata: Record<string, unknown>) => ({
      type: "synthetic",
      payload: { text: "<background-result ...>", metadata },
      delivery: "steer",
    })
    const causes = async () =>
      (
        (await call(t.url, t.admin, "GET", "/v1/costs/inproc:codemode")).body
          .causes as any[]
      ).map((c) => [c.cause, c.turns, c.usd])
    const ended = async () =>
      (
        await call(
          t.url,
          t.admin,
          "GET",
          "/v1/history?kind=turn.ended&match=inproc:codemode",
        )
      ).body.history

    // a message's prompt starts a turn, which starts a Code Mode program
    // and a video and ends while they work
    await call(t.url, t.admin, "POST", "/v1/messages", {
      to: "inproc:codemode",
      text: "Render it.",
    })
    const prompt = await until(
      () => {
        t.server.tick()
        return fake.calls.find(
          (c) => c.kind === "prompt" && c.input.sessionID === "ses_cm",
        )
      },
      { what: "the message's prompt" },
    )
    turn(
      prompt.input.id,
      { type: "user", payload: { text: "x" }, delivery: "queue" },
      1,
    )
    await fake.hooks["session.experimental.idle"]!({
      sessionID: "ses_cm",
      background: [
        { kind: "codemode", sessionID: "ses_cm", jobID: "job_cm1" },
        { kind: "video", sessionID: "ses_cm", path: "/work/clip.mp4" },
        { kind: "shell", sessionID: "ses_cm", shellID: "sh_9", command: "x" },
      ],
    })
    fake.emit(event("session.execution.succeeded"))
    await until(async () => (await ended()).length === 1, {
      what: "the first turn's end",
    })
    expect((await ended())[0].data).toEqual({
      outcome: "succeeded",
      background: 2,
    })
    // the owner types in between: a turn of the owner's
    turn(
      "msg_typed_by_the_owner_cm",
      { type: "user", payload: { text: "y" }, delivery: "queue" },
      2,
    )
    fake.emit(event("session.execution.succeeded"))
    // the program's result, then the video's: each a turn that OpenCode's
    // notice starts
    turn("in_cm_result", notice({ source: "codemode", jobID: "job_cm1" }), 3)
    fake.emit(event("session.execution.succeeded"))
    turn(
      "in_video_result",
      notice({
        source: "generate_video",
        jobID: "job_v1",
        state: "completed",
        path: "/work/clip.mp4",
      }),
      4,
    )
    fake.emit(event("session.execution.succeeded"))
    await until(
      async () =>
        (await causes()).reduce((n: number, c: any) => n + c[1], 0) === 4,
      { what: "the four turns' steps" },
    )
    expect(await causes()).toEqual([
      ["message", 3, 0.75],
      ["owner", 1, 0.25],
    ])
  })

  test("the agent guide: the autocode skill for every session, the line only for registered ones and their Subagents", async () => {
    const dir = join(root, "work-0b-guide")
    const sessions: Session[] = [
      { id: "ses_guide", directory: dir },
      { id: "ses_guide_child", directory: dir, parentID: "ses_guide" },
      { id: "ses_guide_free", directory: dir },
    ]
    const fake = await connected(() => startPlugin(dir, sessions))
    const [skill, ...more] = fake.skills()
    expect(more).toEqual([])
    expect(skill).toMatchObject({ id: "autocode", name: "Autocode" })
    // 1.5.3: the description says when to load the whole guide
    expect(skill.description).toContain("Load it once")
    expect(skill.description).toContain(
      "Not for a prompt that starts with [autocode]",
    )
    expect(skill.path).toMatch(/^\/.*SKILL\.md$/)
    expect(skill.content).toContain("`api-test`")
    for (const name of ["autocode_me", "autocode_wake", "autocode_message"])
      expect(skill.content).toContain(`\`${name}\``)
    /*
     * The system text of a request, after the plugin's hook for its kind: a
     * turn's (context), a compaction's, and one that leaves no trace in the
     * conversation (generate: OpenCode's cache warming).
     */
    const KINDS = ["context", "compaction", "generate"]
    const systemOf = async (session: string, kind: string) => {
      const event = { sessionID: session, system: [] as any[], tools: {} }
      await fake.hooks[`session.${kind}`]!(event)
      return event.system
    }
    const context = (session: string) => systemOf(session, "context")
    // 1.1.1: every kind of request has the same line, or none
    const all = (session: string) =>
      Promise.all(KINDS.map((kind) => systemOf(session, kind)))
    expect(KINDS.filter((k) => !fake.hooks[`session.${k}`])).toEqual([])
    expect(await all("ses_guide")).toEqual([[], [], []])
    await tool(fake, "autocode_me").execute(
      { action: "register", id: "inproc:guide" },
      { sessionID: "ses_guide" },
    )
    const line = {
      type: "text",
      text:
        "This session is Autocode agent `inproc:guide` on server `api-test`. " +
        "Use the `autocode_*` tools (not the `autocode` CLI); `autocode_me " +
        "action=help topic=NAME` explains exactly how one part works " +
        "(`wakes`, `messages` and the other topics the tool names). Write " +
        "to the owner briefly: only what they need, the point first, in " +
        "plain words.",
    }
    await until(async () => (await context("ses_guide")).length === 1, {
      what: "the registration to reach the plugin",
    })
    expect(await all("ses_guide")).toEqual([[line], [line], [line]])
    // the same guide through the tool, for agents that do not load skills
    const help = await tool(fake, "autocode_me").execute(
      { action: "help", topic: "wakes" },
      { sessionID: "ses_guide" },
    )
    expect(help.content).toStartWith("## Wakes")
    expect(await all("ses_guide_child")).toEqual([[line], [line], [line]])
    expect(await all("ses_guide_free")).toEqual([[], [], []])
    // after what OpenCode put there itself: the line is the last entry
    const own = { type: "text", text: "OpenCode's own" }
    for (const kind of KINDS) {
      const event = { sessionID: "ses_guide", system: [own] }
      await fake.hooks[`session.${kind}`]!(event)
      expect(event.system).toEqual([own, line])
    }
    await tool(fake, "autocode_me").execute(
      { action: "unregister" },
      { sessionID: "ses_guide" },
    )
    await until(async () => (await context("ses_guide")).length === 0, {
      what: "the unregistration to reach the plugin",
    })
    expect(await all("ses_guide")).toEqual([[], [], []])
  })

  /*
   * 1.1.2 (the owner, 2026-11-27: "yes as 1.1.2"): what a session spends
   * outside its steps. OpenCode's cache warming pings a session with
   * requests that leave no message. A plugin is told the session's totals
   * after every request (session.usage.updated, as real OpenCode says them:
   * tests/plugin/spike-1-inprocess.test.ts): a rise while no turn runs in
   * the session is a ping, reported for the session's agent and filed
   * once. What moves the totals during a turn (its steps, a title, a
   * compaction) is not taken from them.
   */
  test("usage outside the steps: a rise of an idle registered session's totals is a warming ping, counted once; a turn's rises, a free session's and a Subagent's are not", async () => {
    const dir = join(root, "work-112-usage")
    const sessions: Session[] = [
      {
        id: "ses_use",
        directory: dir,
        model: { providerID: "claude-agent", id: "fable" },
      },
      { id: "ses_use_child", directory: dir, parentID: "ses_use" },
      { id: "ses_use_free", directory: dir },
    ]
    const fake = await connected(() => startPlugin(dir, sessions))
    await register(fake, "ses_use", "inproc:usage")
    let n = 0
    const at = Date.now()
    // OpenCode's events of a session: no folder is said with these
    const said = (type: string, session: string, data = {}, late = 0) => ({
      id: `evt_use_${++n}`,
      type,
      created: at + late,
      data: { sessionID: session, ...data },
    })
    // the session's totals so far: the cache's reads, and its dollars
    const totals = (session: string, cost: number, read: number, late = 0) =>
      said(
        "session.usage.updated",
        session,
        {
          cost,
          tokens: {
            input: 10,
            output: 5,
            reasoning: 0,
            cache: { read, write: 0 },
          },
        },
        late,
      )
    const view = async () =>
      (await call(t.url, t.admin, "GET", "/v1/costs/inproc:usage")).body
    const causes = async () =>
      Object.fromEntries(
        ((await view()).causes as any[]).map((c) => [c.cause, c.usd]),
      )
    const before = await agentOf("inproc:usage")
    // where each count starts
    for (const s of ["ses_use", "ses_use_child", "ses_use_free"])
      fake.emit(totals(s, 1, 500_000))
    // a ping: 100,000 tokens read from the cache
    const ping = totals("ses_use", 1.02, 600_000, 60_000)
    fake.emit(ping)
    // a free session's, and a Subagent's (Subagents are not warmed)
    fake.emit(totals("ses_use_free", 1.5, 600_000, 60_000))
    fake.emit(totals("ses_use_child", 1.5, 600_000, 60_000))
    await until(async () => (await causes()).warming === 0.02, {
      what: "the ping to be counted",
    })
    // a turn: a title, then a step and its totals; none is a ping
    fake.emit(said("session.execution.started", "ses_use", {}, 120_000))
    fake.emit(totals("ses_use", 1.03, 601_000, 120_010))
    fake.emit({
      ...said(
        "session.step.ended",
        "ses_use",
        {
          cost: 0.25,
          tokens: { input: 1000 },
          assistantMessageID: "msg_use_step1",
        },
        120_020,
      ),
      location: { directory: dir },
    })
    fake.emit(totals("ses_use", 1.28, 602_000, 120_030))
    fake.emit(said("session.execution.succeeded", "ses_use", {}, 121_000))
    // what comes just after the turn's end is the turn's
    fake.emit(totals("ses_use", 1.3, 603_000, 122_000))
    // a compaction whose turn's start is not said: its own start is
    fake.emit({
      ...said("session.compaction.started", "ses_use", {}, 200_000),
      location: { directory: dir },
    })
    fake.emit(totals("ses_use", 1.5, 603_000, 260_000))
    fake.emit({
      ...said("session.compaction.ended", "ses_use", {}, 261_000),
      location: { directory: dir },
    })
    // a ping a while later: 50,000 tokens more
    fake.emit(totals("ses_use", 1.51, 653_000, 400_000))
    await until(async () => (await causes()).warming === 0.03, {
      what: "the second ping to be counted",
    })
    const { split, cost, causes: rows } = await view()
    // the step, and the two pings: nothing else
    expect(cost.total_usd).toBe(0.28)
    expect(rows.find((c: any) => c.cause === "warming")).toMatchObject({
      usd: 0.03,
      turns: 0,
    })
    // the pings at the session's model's rates, nearly all cache reads:
    // 150,000 x $0.2 a million of the weights (no input or output moved)
    expect(split.cache_read_usd).toBeCloseTo(0.03, 9)
    expect(split.cache_read_tokens).toBe(150_000)
    expect(split.subagents_usd).toBe(0)
    // the pings are no activity of the agent: its turn was
    const after = await agentOf("inproc:usage")
    expect(after.status).toBe("idle")
    expect(before.status).toBe("idle")
  })

  // 1.1.1: each hook is registered on its own, so if OpenCode refuses one,
  // the others still add the line (and the plugin starts).
  test("the agent line: a session hook that OpenCode refuses leaves the others", async () => {
    const dir = join(root, "work-111-hooks")
    const sessions: Session[] = [{ id: "ses_hooks", directory: dir }]
    const said = "no agent line on generate requests"
    const before = logCount(said)
    noHooks.add("generate")
    let fake: Fake
    try {
      fake = await connected(() => startPlugin(dir, sessions))
    } finally {
      noHooks.delete("generate")
    }
    expect(fake.hooks["session.generate"]).toBeUndefined()
    expect(logCount(said)).toBe(before + 1)
    await tool(fake, "autocode_me").execute(
      { action: "register", id: "inproc:hooks" },
      { sessionID: "ses_hooks" },
    )
    const systemOf = async (kind: string) => {
      const event = { sessionID: "ses_hooks", system: [] as any[] }
      await fake.hooks[`session.${kind}`]!(event)
      return event.system.map((s: any) => s.text)
    }
    await until(async () => (await systemOf("context")).length === 1, {
      what: "the registration to reach the plugin",
    })
    const [line] = await systemOf("context")
    expect(line).toStartWith("This session is Autocode agent `inproc:hooks`")
    expect(await systemOf("compaction")).toEqual([line])
  })

  test("the wake and message tools (text messages only)", async () => {
    const dir = join(root, "work-0b-tools")
    const fake = await connected(() =>
      startPlugin(dir, [
        { id: "ses_tool_a", directory: dir },
        { id: "ses_tool_b", directory: dir },
      ]),
    )
    const run = async (name: string, input: any, session: string) =>
      (await tool(fake, name).execute(input, { sessionID: session })).content
    await run(
      "autocode_me",
      { action: "register", id: "tools:a" },
      "ses_tool_a",
    )
    await run(
      "autocode_me",
      { action: "register", id: "tools:b" },
      "ses_tool_b",
    )
    expect(
      await run(
        "autocode_wake",
        { action: "set", name: "daily", trigger: "every 1h", text: "Look." },
        "ses_tool_a",
      ),
    ).toMatch(
      new RegExp(
        '^Wake "daily" set: every 1h\\. ' +
          "Next run [\\d-]{10} \\d\\d:\\d\\d \\S+ \\(in 1h\\)\\.",
      ),
    )
    expect(
      await run("autocode_wake", { action: "list" }, "ses_tool_a"),
    ).toContain("daily: every 1h; next ")
    expect(
      await run(
        "autocode_wake",
        { action: "fire", agent: "tools:a", name: "daily", text: "now" },
        "ses_tool_b",
      ),
    ).toBe(
      'Fired wake "daily" of tools:a: it comes into that session\'s running ' +
        "turn at its next step, else as a new turn.",
    )
    // text only (the owner, 2026-11-07): no file, no path
    expect(
      await run(
        "autocode_message",
        { action: "send", to: "tools:b", subject: "plot", text: "see it" },
        "ses_tool_a",
      ),
    ).toMatch(/^Sent to tools:b \(m_\w+\)\.$/)
    // the owner, 2026-11-09: list and read are back
    expect(
      await run("autocode_message", { action: "list" }, "ses_tool_b"),
    ).toMatch(
      /^Waiting: m_\w+ from agent tools:a, subject "plot", 6 characters\./,
    )
    expect(
      await run("autocode_message", { action: "read" }, "ses_tool_b"),
    ).toMatch(/^Message m_\w+ from agent tools:a, subject "plot":\n> see it$/)
    expect(
      await run("autocode_message", { action: "list" }, "ses_tool_b"),
    ).toBe("No messages wait for you.")
    expect(
      await run(
        "autocode_message",
        { action: "send", to: "tools:b", file: "notes.txt" },
        "ses_tool_a",
      ),
    ).toBe("error: send needs text")
  })

  /*
   * OpenCode's automations are off for an agent (1.4.0; the owner,
   * 2026-12-04): its session may not make or resume one, what it has is
   * paused when it registers, and what is aimed at it from outside when the
   * agent is paused. Autocode's pause and daily cap do not hold OpenCode's
   * automations: one prompts a paused agent.
   */
  describe("OpenCode's automations are off for an agent", () => {
    const REFUSAL =
      "OpenCode's automations are off for this session: it is an Autocode " +
      "agent. Use autocode_wake (action=set) for a prompt on a schedule: " +
      "the owner's pause and the daily cap hold it."
    const automation = (id: string, more: Record<string, unknown> = {}) => ({
      id,
      name: `name of ${id}`,
      sessionID: "ses_auto",
      status: "active",
      action: { type: "prompt", prompt: "tick" },
      ...more,
    })
    const pauses = () =>
      api.requests
        .filter((r) => r.method === "POST" && r.path.endsWith("/pause"))
        .map((r) => r.path.split("/").at(-2))
    // the server is this file's one: an agent's entries, oldest first
    const kept = async (agent: string) =>
      (
        await call(t.url, t.admin, "GET", "/v1/history?kind=agent.automations")
      ).body.history
        .filter((h: any) => h.agent === agent)
        .map((h: any) => [h.agent, h.data.why, h.data.automations])
        .reverse()
    const refused = async (fake: Fake, tool: string, session: string) => {
      try {
        await toolCall(fake, tool, session, `call_${tool}_${session}`)
        return "ran"
      } catch (err) {
        return (err as Error).message
      }
    }
    afterEach(() => {
      automations = undefined
    })

    test("the session's are paused at its registration; making and resuming one is refused for it and its Subagents, and no other session is touched", async () => {
      const dir = join(root, "work-auto")
      automations = [
        automation("aut_mine"),
        automation("aut_was_paused", { status: "paused" }),
        automation("aut_other", { sessionID: "ses_auto_plain" }),
      ]
      const fake = await connected(() =>
        startPlugin(dir, [
          { id: "ses_auto", directory: dir },
          { id: "ses_auto_child", parentID: "ses_auto", directory: dir },
          { id: "ses_auto_plain", directory: dir },
        ]),
      )
      // no agent yet: OpenCode's tools run
      expect(await refused(fake, "automation_create", "ses_auto")).toBe("ran")
      const out = await me(fake).execute(
        { action: "register", id: "inproc:auto" },
        { sessionID: "ses_auto" },
      )
      expect(out.content).toBe(
        "Registered as inproc:auto (status idle). How Autocode works: " +
          "autocode_me action=help. OpenCode's automations are off for an " +
          "agent: 1 automation of this session was paused " +
          '("name of aut_mine"). Set wakes instead (autocode_wake ' +
          "action=set).",
      )
      expect(automations.map((a) => `${a.id}:${a.status}`)).toEqual([
        "aut_mine:paused",
        "aut_was_paused:paused",
        "aut_other:active",
      ])
      // refused from the tool's answer on, the agent's Subagents too
      for (const session of ["ses_auto", "ses_auto_child"])
        for (const tool of ["automation_create", "automation_resume"])
          expect(await refused(fake, tool, session)).toBe(REFUSAL)
      for (const tool of [
        "automation_list",
        "automation_pause",
        "automation_delete",
        "read",
      ])
        expect(await refused(fake, tool, "ses_auto")).toBe("ran")
      expect(await refused(fake, "automation_create", "ses_auto_plain")).toBe(
        "ran",
      )
      // the registration's own instruction pauses nothing twice, and
      // History has it once
      await until(async () => (await kept("inproc:auto")).length > 0, {
        what: "the history's entry",
      })
      await Bun.sleep(1500)
      expect(pauses()).toEqual(["aut_mine"])
      expect(await kept("inproc:auto")).toEqual([
        [
          "inproc:auto",
          "registration",
          [{ id: "aut_mine", name: "name of aut_mine" }],
        ],
      ])

      // one aimed at the agent from outside, after its registration: it
      // runs until the agent is paused
      automations.push(
        automation("aut_outside", {
          sessionID: "ses_auto_plain",
          action: {
            type: "prompt",
            prompt: "go on",
            to: { session: "ses_auto" },
          },
        }),
      )
      expect(
        (await call(t.url, t.admin, "POST", "/v1/agents/inproc:auto/pause"))
          .status,
      ).toBe(200)
      await until(() => pauses().includes("aut_outside"), {
        what: "the outside automation's pause",
      })
      await until(async () => (await kept("inproc:auto")).length > 1, {
        what: "the history's second entry",
      })
      expect((await kept("inproc:auto"))[1]).toEqual([
        "inproc:auto",
        "pause",
        [{ id: "aut_outside", name: "name of aut_outside" }],
      ])
      expect(automations.map((a) => `${a.id}:${a.status}`)).toEqual([
        "aut_mine:paused",
        "aut_was_paused:paused",
        "aut_other:active",
        "aut_outside:paused",
      ])

      // unregistered, the session may make automations again; nothing is
      // resumed
      await me(fake).execute(
        { action: "unregister" },
        { sessionID: "ses_auto" },
      )
      await until(
        async () =>
          (await refused(fake, "automation_create", "ses_auto")) === "ran",
        { what: "the session to be no agent's" },
      )
      expect(automations.filter((a) => a.status === "active").length).toBe(1)
    })

    test("an OpenCode without automations (the minimum, 2.3.0): a registration and a pause are as before", async () => {
      const dir = join(root, "work-auto-old")
      const before = logCount("automations of")
      const fake = await connected(() =>
        startPlugin(dir, [{ id: "ses_auto_old", directory: dir }]),
      )
      const out = await me(fake).execute(
        { action: "register", id: "inproc:auto:old" },
        { sessionID: "ses_auto_old" },
      )
      expect(out.content).toBe(
        "Registered as inproc:auto:old (status idle). How Autocode works: " +
          "autocode_me action=help.",
      )
      expect(
        (await call(t.url, t.admin, "POST", "/v1/agents/inproc:auto:old/pause"))
          .status,
      ).toBe(200)
      // the plugin asked, got "no such route", and said nothing of it
      await until(
        () =>
          api.requests.filter((r) => r.path === "/api/experimental/automation")
            .length >= 2,
        { what: "the plugin to look for automations at the pause" },
      )
      expect(logCount("automations of")).toBe(before)
      expect(await kept("inproc:auto:old")).toEqual([])
    })
  })

  /*
   * A session whose effort is no longer offered recovers by itself
   * (1.4.0-alpha1; the owner, 2026-12-05: "i want to impolement an
   * automatic recovery for such failures", after sessions on
   * claude-agent/fable with the effort xhigh began to fail with "Variant
   * unavailable for claude-agent/fable: xhigh"). The whole way: OpenCode's
   * failed turn, the server's look, the plugin's change of the session's
   * model through OpenCode's local API, the retry.
   */
  describe("a session whose effort is no longer offered", () => {
    const FABLE = { providerID: "claude-agent", id: "fable", name: "Fable 5.2" }
    const fable = (...efforts: string[]) => ({
      ...FABLE,
      variants: efforts.map((id) => ({ id })),
    })
    const session = (id: string, dir: string): Session => ({
      id,
      directory: dir,
      model: { providerID: "claude-agent", id: "fable", variant: "xhigh" },
    })
    // a turn that could not start: OpenCode has no way to run the model so
    const noRoute = (fake: Fake, id: string, dir: string) => {
      const event = (type: string, data = {}) => ({
        type,
        location: { directory: dir },
        data: { sessionID: id, ...data },
      })
      fake.emit(event("session.execution.started"))
      fake.emit(
        event("session.execution.failed", {
          error: {
            type: "provider.no-route",
            message: "Variant unavailable for claude-agent/fable: xhigh",
          },
        }),
      )
    }
    const sets = (id: string) =>
      api.requests
        .filter(
          (r) => r.method === "POST" && r.path === `/api/session/${id}/model`,
        )
        .map((r) => r.body)
    const kept = async (kind: string, agent: string) =>
      (
        await call(t.url, t.admin, "GET", `/v1/history?kind=${kind}`)
      ).body.history
        .filter((h: any) => h.agent === agent)
        .map((h: any) => h.data)
        .reverse()
    const retried = (fake: Fake, id: string) =>
      fake.calls.find(
        (c) =>
          c.kind === "prompt" &&
          c.input.sessionID === id &&
          String(c.input.text).includes("retry 1"),
      )
    afterEach(() => {
      listed = undefined
      working = undefined
      modelsSet.clear()
      modelRefused.clear()
    })

    test("the model lost every effort: the plugin sets the model alone in OpenCode, the agent shows it, and the turn is retried at once", async () => {
      const dir = join(root, "work-rec-none")
      // as it was on 2026-12-05: fable without efforts, a new model has them
      listed = [
        fable(),
        {
          providerID: "claude-agent",
          id: "claude-fable-5-2[1m]",
          variants: ["low", "medium", "high", "xhigh"].map((id) => ({ id })),
        },
      ]
      const fake = await connected(() =>
        startPlugin(dir, [session("ses_rec", dir)]),
      )
      await register(fake, "ses_rec", "inproc:rec")
      noRoute(fake, "ses_rec", dir)
      await until(
        () => {
          t.server.tick()
          return sets("ses_rec").length > 0
        },
        { what: "the plugin to set the session's model" },
      )
      // the same model, without an effort; the list asked for is the
      // session's folder's
      expect(sets("ses_rec")).toEqual([
        { model: { providerID: "claude-agent", id: "fable" } },
      ])
      expect(
        api.requests.find((r) => r.method === "GET" && r.path === "/api/model")
          ?.query,
      ).toBe(`?${new URLSearchParams({ "location[directory]": dir })}`)
      const prompt = await until(
        () => {
          t.server.tick()
          return retried(fake, "ses_rec")
        },
        { what: "the retry" },
      )
      expect(prompt.input.text).toContain("provider.no-route")
      // the effort is what OpenCode says of the session after the change
      expect(await agentOf("inproc:rec")).toMatchObject({
        model: "claude-agent/fable",
        effort: "default",
      })
      const alert = (
        await call(t.url, t.admin, "GET", "/v1/inbox")
      ).body.items.find((i: any) => i.agent === "inproc:rec")
      expect(alert.title).toBe(
        "Agent inproc:rec: its effort xhigh was not offered for " +
          "claude-agent/fable; it now runs with the model's default effort",
      )
      expect(await kept("agent.model", "inproc:rec")).toEqual([
        {
          model: "claude-agent/fable",
          effort: "default",
          was_model: "claude-agent/fable",
          was_effort: "xhigh",
          by: "recovery",
          error: "provider.no-route",
        },
      ])
      // one look, one change: the retry's turn runs with the model as set,
      // and History says nothing more of it
      const event = (type: string) => ({
        type,
        location: { directory: dir },
        data: { sessionID: "ses_rec" },
      })
      fake.emit(event("session.execution.started"))
      fake.emit(event("session.execution.succeeded"))
      await until(async () => (await agentOf("inproc:rec")).status === "idle", {
        what: "the agent to be well again",
      })
      expect(sets("ses_rec").length).toBe(1)
      expect((await kept("agent.model", "inproc:rec")).length).toBe(1)
      expect((await agentOf("inproc:rec")).effort).toBe("default")
    })

    /*
     * 1.5.2 (the owner, 2026-12-13: an alert that an agent's effort "is
     * no longer offered", hours after the model offered it again; "yes"
     * to setting it back). The whole way back: the server's question
     * between turns, the plugin's look at OpenCode's list for the
     * session's folder, the effort set through OpenCode's local API.
     */
    test("the model offers the effort again: asked ten minutes later, the plugin does not set it while the model has none; once it has it, the effort is set back and the alert closes", async () => {
      const dir = join(root, "work-rec-back")
      listed = [fable()]
      const fake = await connected(() =>
        startPlugin(dir, [session("ses_back", dir)]),
      )
      await register(fake, "ses_back", "inproc:back")
      noRoute(fake, "ses_back", dir)
      await until(
        () => {
          t.server.tick()
          return retried(fake, "ses_back")
        },
        { what: "the retry" },
      )
      const event = (type: string) => ({
        type,
        location: { directory: dir },
        data: { sessionID: "ses_back" },
      })
      fake.emit(event("session.execution.started"))
      fake.emit(event("session.execution.succeeded"))
      await until(
        async () => (await agentOf("inproc:back")).status === "idle",
        { what: "the agent to be well again" },
      )
      expect(await agentOf("inproc:back")).toMatchObject({
        effort: "default",
        lost_effort: "xhigh",
      })
      const alerts = async () =>
        (await call(t.url, t.admin, "GET", "/v1/inbox")).body.items.filter(
          (i: any) => i.agent === "inproc:back" && i.kind === "alert",
        )
      expect((await alerts()).length).toBe(1)
      // ten minutes later the model still offers none: asked, not set
      t.clock.advance(10 * 60_000)
      await until(
        async () => {
          t.server.tick()
          return (await kept("recovery.failed", "inproc:back")).length > 0
        },
        { what: "the first try's answer" },
      )
      expect(await kept("recovery.failed", "inproc:back")).toEqual([
        {
          back: true,
          effort: "xhigh",
          why:
            "the model claude-agent/fable does not offer the effort " +
            "xhigh; it offers none",
        },
      ])
      expect(sets("ses_back").length).toBe(1)
      expect((await alerts()).length).toBe(1)
      // the efforts are back in OpenCode's list, but OpenCode says the
      // session runs a turn right then (the review before 1.5.2: the
      // effort would have changed in the middle of that turn)
      listed = [fable("low", "medium", "high", "xhigh")]
      working = ["ses_back"]
      t.clock.advance(20 * 60_000)
      await until(
        async () => {
          t.server.tick()
          return (await kept("recovery.failed", "inproc:back")).length > 1
        },
        { what: "the second try's answer" },
      )
      expect((await kept("recovery.failed", "inproc:back"))[1]).toEqual({
        back: true,
        effort: "xhigh",
        why: "the session runs a turn right now",
      })
      expect(sets("ses_back").length).toBe(1)
      // at rest again
      working = undefined
      t.clock.advance(40 * 60_000)
      await until(
        () => {
          t.server.tick()
          return sets("ses_back").length > 1
        },
        { what: "the plugin to set the effort back" },
      )
      expect(sets("ses_back")[1]).toEqual({
        model: { providerID: "claude-agent", id: "fable", variant: "xhigh" },
      })
      await until(
        async () => {
          t.server.tick()
          return (await agentOf("inproc:back")).effort === "xhigh"
        },
        { what: "the agent's effort to follow" },
      )
      expect((await agentOf("inproc:back")).lost_effort).toBeUndefined()
      expect((await kept("agent.model", "inproc:back")).at(-1)).toEqual({
        model: "claude-agent/fable",
        effort: "xhigh",
        was_model: "claude-agent/fable",
        was_effort: "default",
        by: "recovery",
        back: true,
      })
      expect(await alerts()).toEqual([])
      // and nothing more is set
      t.clock.advance(24 * 3600_000)
      t.server.tick()
      await Bun.sleep(200)
      expect(sets("ses_back").length).toBe(2)
    })

    test("the model lost that effort only: the nearest it still has; with OpenCode's API silent on models, the plugin's own list", async () => {
      const dir = join(root, "work-rec-near")
      const had = (MODELS[2] as any).variants
      ;(MODELS[2] as any).variants = fable("low", "medium", "high").variants
      try {
        const fake = await connected(() =>
          startPlugin(dir, [session("ses_rec_near", dir)]),
        )
        await register(fake, "ses_rec_near", "inproc:rec:near")
        noRoute(fake, "ses_rec_near", dir)
        await until(
          () => {
            t.server.tick()
            return retried(fake, "ses_rec_near")
          },
          { what: "the retry" },
        )
        expect(sets("ses_rec_near")).toEqual([
          {
            model: { providerID: "claude-agent", id: "fable", variant: "high" },
          },
        ])
        expect(await agentOf("inproc:rec:near")).toMatchObject({
          model: "claude-agent/fable",
          effort: "high",
        })
      } finally {
        ;(MODELS[2] as any).variants = had
      }
    })

    test("a model that is gone is not replaced, and a change OpenCode refuses is no change: History says why, the usual retries follow", async () => {
      const dir = join(root, "work-rec-gone")
      listed = [{ providerID: "claude-agent", id: "other", variants: [] }]
      const fake = await connected(() =>
        startPlugin(dir, [
          session("ses_rec_gone", dir),
          session("ses_rec_refused", dir),
        ]),
      )
      await register(fake, "ses_rec_gone", "inproc:rec:gone")
      await register(fake, "ses_rec_refused", "inproc:rec:refused")
      noRoute(fake, "ses_rec_gone", dir)
      await until(
        async () => {
          t.server.tick()
          return (await kept("recovery.failed", "inproc:rec:gone")).length > 0
        },
        { what: "the look's answer" },
      )
      expect(await kept("recovery.failed", "inproc:rec:gone")).toEqual([
        {
          error: "provider.no-route",
          why: "OpenCode no longer lists the model claude-agent/fable",
        },
      ])
      expect(sets("ses_rec_gone")).toEqual([])
      expect((await agentOf("inproc:rec:gone")).effort).toBe("xhigh")

      // the model is there, without the effort, but OpenCode refuses the set
      listed = [fable("low")]
      modelRefused.add("ses_rec_refused")
      noRoute(fake, "ses_rec_refused", dir)
      await until(
        async () => {
          t.server.tick()
          return (
            (await kept("recovery.failed", "inproc:rec:refused")).length > 0
          )
        },
        { what: "the refused change's answer" },
      )
      expect(await kept("recovery.failed", "inproc:rec:refused")).toEqual([
        {
          error: "provider.no-route",
          why:
            "OpenCode's local API answered 400 to " +
            "/api/session/ses_rec_refused/model",
        },
      ])
      expect(await kept("agent.model", "inproc:rec:refused")).toEqual([])
      expect((await agentOf("inproc:rec:refused")).effort).toBe("xhigh")
    })
  })

  /*
   * The owner changes an agent's model and effort (1.4.0; the owner,
   * 2026-12-05: "make it possible to changer model/effort of the agent from
   * web ui, cli and plugin with admin token"). Before, an agent ran on
   * whatever its session last ran on, and the owner changed it in OpenCode.
   * Here the plugin's part: the server's `model` instruction with a model
   * and an effort becomes OpenCode's own call for it, after a look at what
   * the session's folder offers; what would only fail the agent's next turn
   * is refused with words that say what is offered.
   */
  describe("the owner changes an agent's model and effort", () => {
    const FABLE = { providerID: "claude-agent", id: "fable", name: "Fable 5.2" }
    const fable = (...efforts: string[]) => ({
      ...FABLE,
      variants: efforts.map((id) => ({ id })),
    })
    const NEW = {
      providerID: "claude-agent",
      id: "claude-fable-5-2[1m]",
      variants: ["low", "medium", "high"].map((id) => ({ id })),
    }
    const session = (id: string, dir: string): Session => ({
      id,
      directory: dir,
      model: { providerID: "claude-agent", id: "fable", variant: "low" },
    })
    const sets = (id: string) =>
      api.requests
        .filter(
          (r) => r.method === "POST" && r.path === `/api/session/${id}/model`,
        )
        .map((r) => r.body)
    // the owner's form of the instruction, and the plugin's answer to it
    // (no model: an effort alone, as the server sends it)
    const change = async (
      dir: string,
      id: string,
      model: string | undefined,
      effort: unknown,
    ) => {
      const state = await instruct(await hostOf(dir), "model", {
        session: id,
        model,
        effort,
      })
      return state.ok ? state.result : { error: state.error }
    }
    afterEach(() => {
      listed = undefined
      modelsSet.clear()
      modelRefused.clear()
      ownListFails = false
    })

    /*
     * The lists of the model form (the owner, 2026-12-06: "i want model
     * selector to be dropdown list that has all models configured on oc on
     * the machine where an agent lives, effort to be the list of
     * configyured efforts for this model"): the plugin says what OpenCode
     * has for the session's folder, the same list a change is checked
     * against, and what the session is set to now.
     */
    test("the list of models: OpenCode's for the session's folder, each once with its name and efforts, and the session's own model and effort; its own list when the local API has none; a refusal with neither", async () => {
      const dir = join(root, "work-own-list")
      // OpenCode's status and price of each (the owner, 2026-12-06: "in
      // dropdown list mark deprecated models if you can; also display
      // the price if u can too"): passed on where its list has them
      listed = [
        {
          ...fable("low", "xhigh"),
          status: "active",
          cost: [{ input: 8, output: 40, cache: { read: 0.2, write: 10 } }],
        },
        { ...NEW, status: "deprecated", cost: [] },
        {
          providerID: "hub",
          id: "team/opus",
          name: "Opus 5.5",
          // a tier is the price past some context size: not the model's
          cost: [
            {
              tier: { type: "context", size: 200_000 },
              input: 8,
              output: 40,
              cache: { read: 0.8, write: 10 },
            },
            { input: 4, output: 20, cache: { read: 0.4, write: 5 } },
          ],
        },
        // what is no model is left out, and a second one of an ID
        { providerID: "hub" },
        { ...FABLE, variants: [{ id: "max" }] },
        // a provider billed otherwise lists zeros: that is no price of $0
        {
          providerID: "sub",
          id: "auto",
          cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
        },
        // a cost that is one entry, not a list of them; a status of words
        {
          providerID: "sub",
          id: "one",
          status: "not a word",
          cost: { input: 1, output: 2 },
        },
      ]
      await connected(() => startPlugin(dir, [session("ses_list", dir)]))
      const host = await hostOf(dir)
      const got = await instruct(host, "models", { session: "ses_list" })
      expect(got.ok).toBe(true)
      expect(got.result).toEqual({
        models: [
          {
            id: "claude-agent/fable",
            name: "Fable 5.2",
            efforts: ["low", "xhigh"],
            status: "active",
            price: { input: 8, output: 40 },
          },
          {
            id: "claude-agent/claude-fable-5-2[1m]",
            efforts: ["low", "medium", "high"],
            status: "deprecated",
          },
          {
            id: "hub/team/opus",
            name: "Opus 5.5",
            efforts: [],
            price: { input: 4, output: 20 },
          },
          { id: "sub/auto", efforts: [] },
          { id: "sub/one", efforts: [], price: { input: 1, output: 2 } },
        ],
        model: "claude-agent/fable",
        effort: "low",
      })
      // asked of the local API for the session's folder
      expect(
        api.requests.filter(
          (r) =>
            r.method === "GET" &&
            r.path === "/api/model" &&
            r.query ===
              `?${new URLSearchParams({ "location[directory]": dir })}`,
        ).length,
      ).toBe(1)
      // the local API has no list: the plugin's own (the fake's models)
      listed = undefined
      const own = await instruct(host, "models", { session: "ses_list" })
      expect((own.result as any).models.map((m: any) => m.id)).toEqual([
        "big/one",
        "small/default",
        "claude-agent/fable",
      ])
      // neither can be read: said, not an empty list
      ownListFails = true
      const none = await instruct(host, "models", { session: "ses_list" })
      expect(none.ok).toBe(false)
      expect(none.error).toBe("OpenCode's list of models could not be read")
      ownListFails = false
      /*
       * The review of 1.4.4. A list is bounded where it is made: an
       * answer too big for the channel is dropped there, and the owner
       * was told that the machine did not answer.
       */
      listed = Array.from({ length: 5200 }, (_, i) => ({
        providerID: "hub",
        id: `m${i}`,
      }))
      const many = await instruct(host, "models", { session: "ses_list" })
      expect((many.result as any).models.length).toBe(5000)
      listed = [fable("low")]
      // a session OpenCode does not have: said so
      const gone = await instruct(host, "models", { session: "ses_no_such" })
      expect(gone.ok).toBe(false)
      expect(gone.error).toBe("OpenCode has no session ses_no_such")
      /*
       * Every look has its time, all of them inside the server's 10
       * seconds: an OpenCode that does not answer about the session is
       * said within 2 seconds, not left to the server's "no answer".
       */
      let release = () => {}
      hanging.set("ses_list", new Promise<void>((r) => (release = r)))
      try {
        const before = Date.now()
        const slow = await instruct(host, "models", { session: "ses_list" })
        expect(slow.ok).toBe(false)
        expect(slow.error).toBe(
          "OpenCode did not answer about the session in 2 seconds",
        )
        expect(Date.now() - before).toBeLessThan(4000)
      } finally {
        release()
        hanging.delete("ses_list")
      }
    })

    test("a change: the plugin looks at what the session's folder offers, sets the model and effort in OpenCode, and answers what OpenCode says of the session", async () => {
      const dir = join(root, "work-own-change")
      listed = [fable("low"), NEW]
      await connected(() => startPlugin(dir, [session("ses_own", dir)]))
      const lists = () =>
        api.requests.filter(
          (r) =>
            r.method === "GET" &&
            r.path === "/api/model" &&
            r.query ===
              `?${new URLSearchParams({ "location[directory]": dir })}`,
        ).length
      expect(lists()).toBe(0)
      expect(
        await change(
          dir,
          "ses_own",
          "claude-agent/claude-fable-5-2[1m]",
          "high",
        ),
      ).toEqual({
        changed: true,
        model: "claude-agent/claude-fable-5-2[1m]",
        effort: "high",
      })
      expect(sets("ses_own")).toEqual([
        {
          model: {
            providerID: "claude-agent",
            id: "claude-fable-5-2[1m]",
            variant: "high",
          },
        },
      ])
      // the list asked for is the session's folder's
      expect(lists()).toBe(1)
    })

    // 1.5.0, the model fallback: Autocode asks with `nearest`, since the
    // agent's effort moved along the ladder may be one the substitute
    // does not offer
    test("nearest (the model fallback): an effort the model does not offer is not refused: the nearest one it offers is set", async () => {
      const dir = join(root, "work-own-nearest")
      listed = [fable("low"), NEW]
      await connected(() => startPlugin(dir, [session("ses_near", dir)]))
      const ask = async (effort: unknown, nearest: boolean) => {
        const state = await instruct(await hostOf(dir), "model", {
          session: "ses_near",
          model: "claude-agent/claude-fable-5-2[1m]",
          effort,
          ...(nearest ? { nearest: true, fallback: true } : {}),
        })
        return state.ok ? state.result : { error: state.error }
      }
      // the owner's form refuses xhigh: the model offers low, medium, high
      expect(await ask("xhigh", false)).toMatchObject({ changed: false })
      expect(sets("ses_near")).toEqual([])
      expect(await ask("xhigh", true)).toEqual({
        changed: true,
        model: "claude-agent/claude-fable-5-2[1m]",
        effort: "high",
      })
      expect(sets("ses_near")).toEqual([
        {
          model: {
            providerID: "claude-agent",
            id: "claude-fable-5-2[1m]",
            variant: "high",
          },
        },
      ])
    })

    /*
     * 1.4.2 (the owner, 2026-12-05: "when i switch model, agent shopuld
     * cancel old model retruies and receive a message about that so it
     * starts work on new model"; his session still said "Retrying in 7s ·
     * attempt 3 · Model capacity reached for ..." on the old model).
     * OpenCode says each retry it plans (session.retry.scheduled).
     */
    test("a session whose turn is in OpenCode's retries: the model is set, then the turn is stopped and its end awaited, and the answer says so; a turn that is not retrying goes on", async () => {
      const dir = join(root, "work-own-retrying")
      listed = [fable("low"), NEW]
      const fake = await connected(() =>
        startPlugin(dir, [
          session("ses_rty", dir),
          session("ses_run", dir),
          session("ses_over", dir),
        ]),
      )
      const event = (type: string, id: string, data = {}) => ({
        type,
        location: { directory: dir },
        data: { sessionID: id, ...data },
      })
      const retry = (id: string) =>
        event("session.retry.scheduled", id, {
          assistantMessageID: `msg_${id}`,
          attempt: 3,
          at: Date.now() + 7000,
          error: { message: "Model capacity reached" },
        })
      const stops = () =>
        fake.calls.filter((c) => c.kind === "interrupt").map((c) => c.input)
      const to = "claude-agent/claude-fable-5-2[1m]"
      const set = { changed: true, model: to, effort: "high" }
      for (const id of ["ses_rty", "ses_run", "ses_over"])
        fake.emit(event("session.execution.started", id))
      fake.emit(retry("ses_rty"))
      // a retry that was answered: its step ended
      fake.emit(retry("ses_over"))
      fake.emit(
        event("session.step.ended", "ses_over", {
          cost: 0.01,
          tokens: { input: 10 },
          assistantMessageID: "msg_over",
        }),
      )
      await Bun.sleep(500)
      // the retrying one: stopped after the model is set; the plugin
      // answers once OpenCode has said the turn's end
      const answer = change(dir, "ses_rty", to, "high")
      await until(async () => stops().length > 0, {
        what: "the retrying turn to be stopped",
      })
      expect(sets("ses_rty").length).toBe(1)
      // the answer waits for the turn's end: the server hears of that first
      expect(
        await Promise.race([
          answer.then(() => "answered"),
          Bun.sleep(300).then(() => "waits"),
        ]),
      ).toBe("waits")
      fake.emit(event("session.execution.interrupted", "ses_rty"))
      expect(await answer).toEqual({ ...set, interrupted: true })
      expect(stops()).toEqual([{ sessionID: "ses_rty", resume: false }])
      // the others run on: nothing is stopped
      expect(await change(dir, "ses_run", to, "high")).toEqual(set)
      expect(await change(dir, "ses_over", to, "high")).toEqual(set)
      expect(stops().length).toBe(1)
      // the stopped one's next turn retries again: an effort alone, and
      // the model it has, stop nothing
      fake.emit(event("session.execution.started", "ses_rty"))
      fake.emit(retry("ses_rty"))
      await Bun.sleep(500)
      expect(await change(dir, "ses_rty", undefined, "low")).toEqual({
        changed: true,
        model: to,
        effort: "low",
      })
      expect(stops().length).toBe(1)
    })

    /*
     * An effort alone (the review of 1.4.0). The server sent the model
     * it last saw for the agent with it: after the owner had switched the
     * session to another model in OpenCode, and before a step ran on that
     * one, an effort alone set the session back to the old model. Now it
     * comes without a model, and the plugin sets the model the session
     * has at that moment.
     */
    test("effort alone, as the server sends it (no model): the session's own model as OpenCode has it now, with the other effort", async () => {
      const dir = join(root, "work-own-effort")
      listed = [fable("low", "high"), NEW]
      await connected(() => startPlugin(dir, [session("ses_own_e", dir)]))
      expect(await change(dir, "ses_own_e", undefined, "high")).toEqual({
        changed: true,
        model: "claude-agent/fable",
        effort: "high",
      })
      // the owner switches the session in OpenCode; no step ran since, so
      // the server still knows the old model
      modelsSet.set("ses_own_e", {
        providerID: "claude-agent",
        id: "claude-fable-5-2[1m]",
        variant: "low",
      })
      expect(await change(dir, "ses_own_e", undefined, "medium")).toEqual({
        changed: true,
        model: "claude-agent/claude-fable-5-2[1m]",
        effort: "medium",
      })
      expect(sets("ses_own_e")).toEqual([
        { model: { providerID: "claude-agent", id: "fable", variant: "high" } },
        {
          model: {
            providerID: "claude-agent",
            id: "claude-fable-5-2[1m]",
            variant: "medium",
          },
        },
      ])
      // none: the same model alone
      for (const none of ["", null])
        expect(await change(dir, "ses_own_e", undefined, none)).toEqual({
          changed: true,
          model: "claude-agent/claude-fable-5-2[1m]",
          effort: "default",
        })
      // an effort the session's model does not offer: refused with its name
      expect(await change(dir, "ses_own_e", undefined, "xhigh")).toEqual({
        changed: false,
        why:
          "the model claude-agent/claude-fable-5-2[1m] does not offer the " +
          "effort xhigh; it offers: low, medium, high",
      })
      expect(sets("ses_own_e").length).toBe(4)
    })

    test("effort alone for a session that has no model of its own: refused as unknown, and nothing is set; with a model it is", async () => {
      const dir = join(root, "work-own-unknown")
      listed = [fable("low", "high")]
      await connected(() =>
        startPlugin(dir, [{ id: "ses_own_u", directory: dir }]),
      )
      expect(await change(dir, "ses_own_u", undefined, "high")).toEqual({
        changed: false,
        unknown: true,
        why:
          "the agent's session has no model of its own yet: give the " +
          "model too",
      })
      expect(sets("ses_own_u")).toEqual([])
      expect(
        await change(dir, "ses_own_u", "claude-agent/fable", "high"),
      ).toEqual({
        changed: true,
        model: "claude-agent/fable",
        effort: "high",
      })
      // now it has one: an effort alone goes through
      expect(await change(dir, "ses_own_u", undefined, "low")).toEqual({
        changed: true,
        model: "claude-agent/fable",
        effort: "low",
      })
    })

    test('no effort ("", null, or OpenCode\'s own "default"): the model alone is set; the answer is the effort as OpenCode says it', async () => {
      const dir = join(root, "work-own-none")
      listed = [fable("low", "high")]
      await connected(() => startPlugin(dir, [session("ses_own_n", dir)]))
      // 2.3.0 reads a model set without an effort back as "default":
      // the session's next step says the same
      for (const none of ["", null, "default"])
        expect(
          await change(dir, "ses_own_n", "claude-agent/fable", none),
        ).toEqual({
          changed: true,
          model: "claude-agent/fable",
          effort: "default",
        })
      expect(sets("ses_own_n")).toEqual(
        Array(3).fill({
          model: { providerID: "claude-agent", id: "fable" },
        }),
      )
    })

    test("a model the folder does not list, and an effort the model does not offer, are refused with what is offered; nothing is set", async () => {
      const dir = join(root, "work-own-refused")
      listed = [fable("low", "high"), { ...NEW, variants: [] }]
      await connected(() => startPlugin(dir, [session("ses_own_r", dir)]))
      expect(
        await change(dir, "ses_own_r", "claude-agent/gone", "high"),
      ).toEqual({
        changed: false,
        why:
          "OpenCode does not list the model claude-agent/gone in this " +
          "folder",
      })
      expect(
        await change(dir, "ses_own_r", "claude-agent/fable", "xhigh"),
      ).toEqual({
        changed: false,
        why:
          "the model claude-agent/fable does not offer the effort xhigh; " +
          "it offers: low, high",
      })
      expect(
        await change(
          dir,
          "ses_own_r",
          "claude-agent/claude-fable-5-2[1m]",
          "high",
        ),
      ).toEqual({
        changed: false,
        why:
          "the model claude-agent/claude-fable-5-2[1m] does not offer the " +
          "effort high; it offers none",
      })
      expect(await change(dir, "ses_own_r", "fable", "")).toEqual({
        changed: false,
        why: "a model is written provider/model",
      })
      expect(sets("ses_own_r")).toEqual([])
      // the session is as it was
      expect(modelsSet.has("ses_own_r")).toBe(false)
    })

    test("with OpenCode's API silent on models the plugin's own list serves; with no list at all, what was asked is set", async () => {
      const dir = join(root, "work-own-lists")
      await connected(() => startPlugin(dir, [session("ses_own_l", dir)]))
      // the plugin's own list has big/one, and no claude-agent/gone
      expect(await change(dir, "ses_own_l", "claude-agent/gone", "")).toEqual({
        changed: false,
        why:
          "OpenCode does not list the model claude-agent/gone in this " +
          "folder",
      })
      expect(await change(dir, "ses_own_l", "big/one", "")).toMatchObject({
        changed: true,
        model: "big/one",
      })
      // neither list can be read: nothing is known, nothing is refused
      ownListFails = true
      expect(
        await change(dir, "ses_own_l", "claude-agent/gone", "max"),
      ).toEqual({
        changed: true,
        model: "claude-agent/gone",
        effort: "max",
      })
      expect(sets("ses_own_l")).toEqual([
        { model: { providerID: "big", id: "one" } },
        { model: { providerID: "claude-agent", id: "gone", variant: "max" } },
      ])
    })

    test("a change OpenCode itself refuses is a refusal with OpenCode's words; one for a session OpenCode does not have fails", async () => {
      const dir = join(root, "work-own-opencode")
      listed = [fable("low", "high")]
      modelRefused.add("ses_own_o")
      await connected(() => startPlugin(dir, [session("ses_own_o", dir)]))
      expect(
        await change(dir, "ses_own_o", "claude-agent/fable", "high"),
      ).toEqual({
        changed: false,
        why: "OpenCode refused it (400): no such model here",
      })
      expect(modelsSet.has("ses_own_o")).toBe(false)
      expect(
        await change(dir, "ses_own_gone", "claude-agent/fable", "high"),
      ).toEqual({ error: "OpenCode has no session ses_own_gone" })
    })

    test("an OpenCode whose local API is not open to its plugin: refused with the reason", async () => {
      const dir = join(root, "work-own-closed")
      await connected(() =>
        startPlugin(dir, [session("ses_own_c", dir)], "standalone"),
      )
      expect(
        await change(dir, "ses_own_c", "claude-agent/fable", "high"),
      ).toEqual({
        changed: false,
        why:
          "this OpenCode's local API is not open to its plugin, so the " +
          "session's model cannot be set",
      })
    })

    /*
     * The tool (autocode_me action=model): the one owner operation among
     * the tools, by the owner's word. It takes the path of a file that
     * holds the admin token, never the token: a tool's arguments stay in
     * the session's record and in the model's context.
     */
    describe("the tool, with the admin token in a file", () => {
      const history = async (agent: string) =>
        (
          await call(t.url, t.admin, "GET", "/v1/history?kind=agent.model")
        ).body.history
          .filter((h: any) => h.agent === agent)
          .map((h: any) => h.data)
          .reverse()
      const tokenFile = (name: string, content: string) => {
        const file = join(root, name)
        writeFileSync(file, content, { mode: 0o600 })
        return file
      }
      const run = async (fake: Fake, input: any, sessionID: string) =>
        (await me(fake).execute({ action: "model", ...input }, { sessionID }))
          .content as string

      test("with token_file an agent sets another agent's model and effort, the whole way: the tool, the server, the plugin, OpenCode; then its own effort alone", async () => {
        const dir = join(root, "work-own-tool")
        listed = [fable("low", "high"), NEW]
        const fake = await connected(() =>
          startPlugin(dir, [
            session("ses_tool_lead", dir),
            session("ses_tool_work", dir),
          ]),
        )
        await register(fake, "ses_tool_lead", "inproc:own:lead")
        await register(fake, "ses_tool_work", "inproc:own:work")
        const file = tokenFile("admin.token", `${t.admin}\n`)
        const out = await run(
          fake,
          {
            agent: "inproc:own:work",
            model: "claude-agent/claude-fable-5-2[1m]",
            effort: "high",
            token_file: file,
          },
          "ses_tool_lead",
        )
        expect(out).toBe(
          "inproc:own:work now runs on claude-agent/claude-fable-5-2[1m], " +
            "effort high; its next model call uses it.",
        )
        expect(sets("ses_tool_work")).toEqual([
          {
            model: {
              providerID: "claude-agent",
              id: "claude-fable-5-2[1m]",
              variant: "high",
            },
          },
        ])
        expect(sets("ses_tool_lead")).toEqual([])
        expect(await agentOf("inproc:own:work")).toMatchObject({
          model: "claude-agent/claude-fable-5-2[1m]",
          effort: "high",
        })
        expect(await history("inproc:own:work")).toEqual([
          {
            model: "claude-agent/claude-fable-5-2[1m]",
            effort: "high",
            was_model: null,
            was_effort: null,
            by: "owner",
          },
        ])
        // no agent named: the caller; an effort alone keeps its model
        expect(
          await run(
            fake,
            { model: "claude-agent/fable", token_file: file },
            "ses_tool_lead",
          ),
        ).toBe(
          "inproc:own:lead now runs on claude-agent/fable, effort default; " +
            "its next model call uses it.",
        )
        expect(
          await run(
            fake,
            { effort: "high", token_file: file },
            "ses_tool_lead",
          ),
        ).toBe(
          "inproc:own:lead now runs on claude-agent/fable, effort high; " +
            "its next model call uses it.",
        )
        expect(sets("ses_tool_lead")).toEqual([
          { model: { providerID: "claude-agent", id: "fable" } },
          {
            model: { providerID: "claude-agent", id: "fable", variant: "high" },
          },
        ])
        // a refusal comes with its code and its reason
        expect(
          await run(fake, { effort: "max", token_file: file }, "ses_tool_lead"),
        ).toBe(
          "error (model_refused): the model claude-agent/fable does not " +
            "offer the effort max; it offers: low, high",
        )
        // the token never shows in what the tool answers
        expect(out).not.toContain(t.admin)
      })

      /*
       * The review of 1.4.0, the whole way (the tool, the server, the
       * plugin, OpenCode): the server sent the model it last knew with an
       * effort alone. A session that the owner had switched to another
       * model in OpenCode, and that ran no step since, was so set back to
       * the old model, or refused for an effort the old model lacks.
       */
      test("an effort alone after the session was switched to another model in OpenCode keeps that model: the one the server last knew is not set back", async () => {
        const dir = join(root, "work-own-switched")
        listed = [fable("low", "high"), NEW]
        const fake = await connected(() =>
          startPlugin(dir, [session("ses_tool_sw", dir)]),
        )
        await register(fake, "ses_tool_sw", "inproc:own:switched")
        const file = tokenFile("admin-switched.token", `${t.admin}\n`)
        // the server knows the session's model
        expect(
          await run(
            fake,
            { model: "claude-agent/fable", effort: "low", token_file: file },
            "ses_tool_sw",
          ),
        ).toBe(
          "inproc:own:switched now runs on claude-agent/fable, effort low; " +
            "its next model call uses it.",
        )
        // the owner picks another model in OpenCode; no step ran on it
        modelsSet.set("ses_tool_sw", {
          providerID: "claude-agent",
          id: "claude-fable-5-2[1m]",
          variant: "low",
        })
        expect((await agentOf("inproc:own:switched")).model).toBe(
          "claude-agent/fable",
        )
        // an effort that only the new model offers
        expect(
          await run(
            fake,
            { effort: "medium", token_file: file },
            "ses_tool_sw",
          ),
        ).toBe(
          "inproc:own:switched now runs on " +
            "claude-agent/claude-fable-5-2[1m], effort medium; its next " +
            "model call uses it.",
        )
        expect(sets("ses_tool_sw").at(-1)).toEqual({
          model: {
            providerID: "claude-agent",
            id: "claude-fable-5-2[1m]",
            variant: "medium",
          },
        })
        expect(await agentOf("inproc:own:switched")).toMatchObject({
          model: "claude-agent/claude-fable-5-2[1m]",
          effort: "medium",
        })
        expect((await history("inproc:own:switched")).at(-1)).toEqual({
          model: "claude-agent/claude-fable-5-2[1m]",
          effort: "medium",
          was_model: "claude-agent/fable",
          was_effort: "low",
          by: "owner",
        })
      })

      test("without token_file the action is refused with words that say why; nothing is sent", async () => {
        const dir = join(root, "work-own-tool-none")
        listed = [fable("low", "high")]
        const fake = await connected(() =>
          startPlugin(dir, [session("ses_tool_none", dir)]),
        )
        await register(fake, "ses_tool_none", "inproc:own:none")
        const before = api.requests.length
        const refusal =
          "error: model is the owner's operation: it needs token_file, the " +
          "path of a file that holds the admin token. The token itself is " +
          "never an argument: a tool's arguments stay in the session's " +
          "record and in the model's context."
        for (const input of [
          { effort: "high" },
          { model: "claude-agent/fable", effort: "high", token_file: "" },
          // a token given in place of a file is not looked at
          { effort: "high", token: t.admin },
        ])
          expect(await run(fake, input, "ses_tool_none")).toBe(refusal)
        expect(sets("ses_tool_none")).toEqual([])
        expect(api.requests.length).toBe(before)
        // and with the file, what is to be set
        const file = tokenFile("admin-none.token", t.admin)
        expect(await run(fake, { token_file: file }, "ses_tool_none")).toBe(
          "error: model needs a model (provider/model), an effort, or both",
        )
        // a session that is no agent names the agent
        const plain = await connected(() =>
          startPlugin(join(root, "work-own-tool-plain"), [
            session("ses_tool_plain", join(root, "work-own-tool-plain")),
          ]),
        )
        expect(
          await run(
            plain,
            { effort: "high", token_file: file },
            "ses_tool_plain",
          ),
        ).toBe(
          "error: this session is not registered as an agent: name the " +
            "agent whose model is to be set",
        )
      })

      test("a token file that cannot be read, or holds no admin token: the error names the file, never what is in it", async () => {
        const dir = join(root, "work-own-tool-bad")
        listed = [fable("low", "high")]
        const fake = await connected(() =>
          startPlugin(dir, [session("ses_tool_bad", dir)]),
        )
        await register(fake, "ses_tool_bad", "inproc:own:bad")
        const ask = (file: string) =>
          run(fake, { effort: "high", token_file: file }, "ses_tool_bad")
        const missing = join(root, "no-such.token")
        expect(await ask(missing)).toBe(
          `error: cannot read the token file ${missing}: no such file`,
        )
        expect(await ask(root)).toBe(
          `error: cannot read the token file ${root}: it is a folder`,
        )
        const two = tokenFile("two.token", `${t.admin}\nsecret-second-line\n`)
        const said = await ask(two)
        expect(said).toBe(
          `error: the token file ${two} must hold one token and nothing else`,
        )
        expect(said).not.toContain("secret")
        const empty = tokenFile("empty.token", "\n")
        expect(await ask(empty)).toBe(`error: the token file ${empty} is empty`)
        const large = tokenFile("large.token", "x".repeat(5000))
        expect(await ask(large)).toBe(
          `error: cannot read the token file ${large}: it is too large to ` +
            "be a token",
        )
        // a token that is not the admin's: the server's refusal, and the
        // token is not in it
        const consumer = tokenFile("consumer.token", PRESET_CONSUMER)
        const refused = await ask(consumer)
        expect(refused).toBe(
          "error (forbidden): this route is not open to a consumer token",
        )
        const wrong = tokenFile("wrong.token", "aca_not_a_token_of_this_server")
        expect(await ask(wrong)).toBe(
          "error (unauthorized): a valid token is required",
        )
        expect(sets("ses_tool_bad")).toEqual([])
        // a path from the home folder, as an agent would write it
        setEnv("HOME", root)
        tokenFile("home.token", t.admin)
        expect(
          await run(
            fake,
            {
              model: "claude-agent/fable",
              effort: "high",
              token_file: "~/home.token",
            },
            "ses_tool_bad",
          ),
        ).toBe(
          "inproc:own:bad now runs on claude-agent/fable, effort high; its " +
            "next model call uses it.",
        )
      })
    })
  })
})

/*
 * 1.8.4 (the owner, 2026-12-30: "to be clear, models on oficcial cursor
 * plugin stil cant use autocode toools"): the plugin says whether Cursor's
 * models have Autocode's tools with the package that serves them.
 */
describe("whether Cursor's models have Autocode's tools (1.8.4)", () => {
  const WITH = "aisdk:file:///p/cursor-opencode-provider@0.11.0/dist/index.js"
  const WITHOUT = "aisdk:@stablekernel/opencode-cursor@0.10.3"
  const cursor = (...packages: (string | undefined)[]) =>
    packages.map((name, i) => ({
      providerID: "cursor",
      id: `gpt-${9 + i}`,
      limit: { context: 200_000 },
      ...(name ? { package: name } : {}),
    }))
  // what the folder's plugin said last; null: nothing yet
  const word = (dir: string): string[] | null => {
    const row = t.server.db
      .query("SELECT tool_providers AS word FROM hosts WHERE directory = ?")
      .get(dir) as { word: string | null } | null
    return row?.word ? JSON.parse(row.word) : null
  }
  const says = (dir: string, providers: string[]) =>
    until(async () => JSON.stringify(word(dir)) === JSON.stringify(providers), {
      what: `the word ${JSON.stringify(providers)} of ${dir}`,
    })
  const start = async (name: string) => {
    const dir = join(root, name)
    const session = `ses_${name}`
    const fake = await connected(() =>
      startPlugin(dir, [{ id: session, directory: dir }]),
    )
    return { fake, dir, session }
  }
  const changed = (fake: Fake, directory?: string) =>
    fake.emit({
      type: "model.updated",
      ...(directory ? { location: { directory } } : {}),
      data: {},
    })
  beforeEach(() => {
    moreModels = []
  })
  afterEach(() => {
    moreModels = []
    ownListFails = false
  })

  test("after its hello it says whether the package is the one that passes them; every model has to have it", async () => {
    for (const [name, models, providers] of [
      ["with", cursor(WITH), ["cursor"]],
      ["without", cursor(WITHOUT), []],
      ["both", cursor(WITH, WITHOUT), []],
      ["none", [], []],
      ["unnamed", cursor(undefined), []],
    ] as const) {
      moreModels = models as any[]
      const { dir } = await start(`work-184-${name}`)
      await says(dir, [...providers])
    }
  })

  test("what OpenCode adds or changes later is said then; a list that cannot be read says nothing", async () => {
    const { fake, dir } = await start("work-184-late")
    await says(dir, [])
    moreModels = cursor(WITH)
    changed(fake, dir)
    await says(dir, ["cursor"])
    ownListFails = true
    changed(fake, dir)
    await Bun.sleep(1500)
    expect(word(dir)).toEqual(["cursor"])
    // the owner changed the plugin back
    ownListFails = false
    moreModels = cursor(WITHOUT)
    changed(fake)
    await says(dir, [])
  }, 30_000)

  // the second look: that change was announced to nobody
  test("a plugin that was changed while OpenCode's event stream was away is seen once the stream is back", async () => {
    moreModels = cursor(WITH)
    const { fake, dir } = await start("work-184-gap")
    await says(dir, ["cursor"])
    fake.emit({ type: "stream.ended" })
    moreModels = cursor(WITHOUT)
    await says(dir, [])
  }, 30_000)

  test("many changes at once are read once, and another folder's not at all", async () => {
    const { fake, dir } = await start("work-184-many")
    await says(dir, [])
    await Bun.sleep(200)
    const before = ownLists
    for (let n = 0; n < 20; n++) changed(fake, dir)
    await Bun.sleep(1600)
    expect(ownLists - before).toBe(1)
    changed(fake, join(root, "work-184-elsewhere"))
    await Bun.sleep(1600)
    expect(ownLists - before).toBe(1)
  }, 30_000)

  test("a look at the list that ends after a newer one says nothing", async () => {
    moreModels = cursor(WITH)
    const { fake, dir } = await start("work-184-slow")
    await says(dir, ["cursor"])
    await Bun.sleep(200)
    const slow = Promise.withResolvers<void>()
    slowList = slow
    const before = ownLists
    changed(fake, dir)
    await until(() => ownLists > before, { what: "the slow look" })
    slowList = undefined
    moreModels = cursor(WITHOUT)
    changed(fake, dir)
    await says(dir, [])
    slow.resolve()
    await Bun.sleep(300)
    expect(word(dir)).toEqual([])
  }, 30_000)

  // the review of 1.8.4: a first build took such a call as proof
  test("a call of one of Autocode's tools proves nothing: not one that comes after the plugin was changed, nor beside a compaction on another model", async () => {
    moreModels = cursor(WITH)
    const { fake, dir, session } = await start("work-184-calls")
    await says(dir, ["cursor"])
    const request = (hook: string, providerID: string) =>
      fake.hooks[`session.${hook}`]!({
        sessionID: session,
        model: { providerID, id: "gpt-9" },
        messages: [],
        system: [],
      })
    await request("context", "cursor")
    moreModels = cursor(WITHOUT)
    changed(fake, dir)
    await says(dir, [])
    await me(fake).execute({ action: "help" }, { sessionID: session })
    await request("context", "big")
    await request("compaction", "cursor")
    await me(fake).execute({ action: "help" }, { sessionID: session })
    changed(fake, dir)
    await Bun.sleep(1600)
    expect(word(dir)).toEqual([])
  }, 30_000)

  test("a server that forgot it hears it again at the next hello of the same plugin", async () => {
    moreModels = cursor(WITH)
    const { dir } = await start("work-184-again")
    await says(dir, ["cursor"])
    // the host's record went: the plugin's next poll is refused, and it
    // says hello again
    t.server.db
      .query(
        "DELETE FROM sessions WHERE host_id IN " +
          "(SELECT id FROM hosts WHERE directory = ?)",
      )
      .run(dir)
    t.server.db.query("DELETE FROM hosts WHERE directory = ?").run(dir)
    expect(word(dir)).toBeNull()
    await says(dir, ["cursor"])
  }, 30_000)
})
