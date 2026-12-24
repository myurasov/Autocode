/*
 * `autocode plugin install` and `uninstall` with many folders open in
 * OpenCode (spec, CLI; 1.6.11; the owner, 2026-12-24: "yes" to a warning).
 * When one plugin's file changes, OpenCode loads all of its plugins again in
 * every open folder at once: with 309 folders it answered nothing for so
 * long that its clients replaced it, and 16 turns were cut. Run as a process
 * against an in-process server; the folders say hello over their channels.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { machineName } from "@autocode/shared"
import { generate } from "../../cli/build.ts"
import { call, hello, type TestServer, testServer } from "../helpers/server.ts"

const main = join(resolve(import.meta.dir, "../.."), "cli/src/main.ts")
const HERE = machineName()
let t: TestServer
let home: string
let oc: string
let plugin: string
let config: string

const env = (more: Record<string, string> = {}) => ({
  PATH: process.env.PATH ?? "",
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  ...more,
})

async function cli(args: string[]) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: env(),
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => proc.kill(), 20_000)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  return { stdout, stderr, code }
}

// The same on a terminal, where somebody answers the question.
async function onTerminal(
  args: string[],
  answer: string,
  more: Record<string, string> = {},
  command = ["bun", main],
) {
  let out = ""
  let answered = false
  const proc = Bun.spawn([...command, ...args], {
    env: env(more),
    terminal: {
      cols: 200,
      rows: 40,
      data(terminal, data) {
        out += new TextDecoder().decode(data)
        if (answered || !out.includes("[y/N] ")) return
        answered = true
        terminal.write(`${answer}\n`)
      },
    },
  })
  const timer = setTimeout(() => proc.kill(), 20_000)
  const code = await proc.exited
  clearTimeout(timer)
  return { out, code, answered }
}

const installs = (...more: string[]) => [
  "plugin",
  "install",
  "--url",
  t.url,
  "--consumer-token",
  t.consumer,
  "--opencode-config-dir",
  oc,
  ...more,
]
const uninstalls = (...more: string[]) => [
  "plugin",
  "uninstall",
  "--opencode-config-dir",
  oc,
  ...more,
]

// So many more folders open on a machine, in this process or another one.
let folders = 0
async function open(n: number, machine = HERE, pid = process.pid) {
  for (let i = 0; i < n; i++) {
    const res = await hello(t, `${machine}:f${++folders}`, {
      machine,
      directory: `/work/${folders}`,
      process: { pid, kind: "service" },
    })
    expect(res.status).toBe(200)
  }
}

// A server that is none of Autocode's: what it was asked, and with a token
// or without.
function stranger(id: string) {
  const asked: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url)
      const token = req.headers.get("authorization") ? " with a token" : ""
      asked.push(`${pathname}${token}`)
      if (pathname === "/v1/info")
        return Response.json({ id, version: "1.0.0" })
      if (pathname === "/v1/whoami") return Response.json({ kind: "consumer" })
      return Response.json(
        { error: { code: "x", message: "no" } },
        { status: 500 },
      )
    },
  })
  return { asked, url: `http://127.0.0.1:${server.port}`, server }
}

beforeAll(async () => {
  await generate()
}, 60_000)
beforeEach(async () => {
  folders = 0
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-folders-"))
  oc = join(home, "oc")
  plugin = join(oc, "plugins", "autocode", "index.js")
  config = join(home, ".autocode", "client.json")
})
afterEach(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})

describe("a change of the plugin while many folders are open", () => {
  test("50 are not many: it installs without a word of them; with one more it changes nothing, says why and what is better, and ends with 1", async () => {
    await open(50)
    const first = await cli(installs())
    expect(first.stderr).toBe("")
    expect(first.code).toBe(0)
    expect(first.stdout).not.toMatch(/folders open|open folders/)
    // what a second install would write anew
    writeFileSync(plugin, "the old one")
    const before = readFileSync(config, "utf8")

    await open(1)
    const res = await cli(installs("--admin-token", t.admin))
    expect(res.code).toBe(1)
    expect(res.stdout).toBe("")
    const said = res.stderr.replace(/\s+/g, " ")
    expect(said).toContain(`OpenCode has 51 folders open on ${HERE}.`)
    expect(said).toContain(
      "When the plugin changes, OpenCode loads it again in all of them at " +
        "once, other plugins with it, and answers nothing until that is done.",
    )
    expect(said).toContain(
      "Better: restart OpenCode first (opencode service restart)",
    )
    expect(said).toContain(
      "Nothing is changed. The same command with --yes installs the plugin " +
        "all the same.",
    )
    expect(readFileSync(plugin, "utf8")).toBe("the old one")
    expect(readFileSync(config, "utf8")).toBe(before)
  }, 60_000)

  test("--yes installs it, and says that OpenCode may be silent for a while", async () => {
    expect((await cli(installs())).stdout).toContain(
      "restart running OpenCode servers to pick it up",
    )
    writeFileSync(plugin, "the old one")
    await open(51)
    const res = await cli(installs("--yes"))
    expect(res.stderr).toBe("")
    expect(res.code).toBe(0)
    expect(res.stdout).toContain("plugin installed in ")
    expect(res.stdout.replace(/\s+/g, " ")).toContain(
      "OpenCode loads it by itself, in 51 open folders at once: it may " +
        "answer nothing for a while",
    )
    expect(readFileSync(plugin, "utf8")).toContain('id: "autocode"')
  }, 60_000)

  test("on a terminal it asks: y installs it, anything else changes nothing", async () => {
    await open(51)
    for (const no of ["", "n", "later"]) {
      const res = await onTerminal(installs(), no)
      expect(res.out).toContain("Install the plugin now all the same? [y/N] ")
      expect(res.out).toContain("Nothing is changed.")
      expect(res.out).not.toContain("--yes")
      expect(res.code).toBe(1)
      expect(existsSync(plugin)).toBe(false)
      expect(existsSync(config)).toBe(false)
    }
    const res = await onTerminal(installs(), "y")
    expect(res.out).toContain("plugin installed in ")
    expect(res.code).toBe(0)
    expect(existsSync(plugin)).toBe(true)
    // with few it does not ask there either
    await t.stop()
    t = await testServer()
    const few = await onTerminal(installs(), "n")
    expect(few).toMatchObject({ answered: false, code: 0 })
  }, 90_000)

  test("the folders of other machines, and those that are closed, do not count", async () => {
    await open(50)
    await open(20, "another")
    const gone = `${HERE}:f1`
    expect(
      (await call(t.url, t.admin, "GET", "/v1/hosts")).body.hosts.length,
    ).toBe(70)
    expect((await cli(installs())).code).toBe(0)
    // one more here, but one that was open is closed by now
    t.clock.advance(120_000)
    t.server.maintenance()
    await open(3)
    const online = (
      await call(t.url, t.admin, "GET", "/v1/hosts")
    ).body.hosts.filter((h: any) => h.online)
    expect(online.length).toBe(3)
    expect(online.some((h: any) => h.id === gone)).toBe(false)
    expect((await cli(installs())).code).toBe(0)
  }, 60_000)

  /*
   * The review: right after the restart that the command advises it said the
   * same again, for a minute: the server has the folders of the OpenCode
   * that is gone as open until they are missed.
   */
  test("the folders of an OpenCode that has ended do not count", async () => {
    const ended = Bun.spawn(["true"])
    await ended.exited
    await open(60, HERE, ended.pid)
    await open(50)
    expect(await cli(installs())).toMatchObject({ code: 0, stderr: "" })
    writeFileSync(plugin, "the old one")
    await open(1)
    const res = await cli(installs())
    expect(res.stderr).toContain("OpenCode has 51 folders open")
    expect(res.code).toBe(1)
  }, 60_000)

  /*
   * The review: the token's rotation has this command run again on each
   * machine, with the same plugin. Writing the same text makes OpenCode load
   * it again all the same; and the plugin reads a new token by itself.
   */
  test("the same plugin for the same server is left alone, and nothing is asked: a new token goes into the client config", async () => {
    expect((await cli(installs())).code).toBe(0)
    await open(51)
    const at = statSync(plugin)
    const res = await cli(installs("--admin-token", t.admin))
    expect(res).toMatchObject({ code: 0, stderr: "" })
    expect(res.stdout).toContain(
      `plugin installed in ${join(oc, "plugins", "autocode")} (the same as ` +
        "before)",
    )
    expect(res.stdout).not.toContain("OpenCode loads")
    expect(statSync(plugin)).toMatchObject({ ino: at.ino, mtimeMs: at.mtimeMs })
    expect(JSON.parse(readFileSync(config, "utf8")).admin_token).toBe(t.admin)
    // it reads its server's address and ID only as it is loaded: another one
    // is a change, though the text is the same
    const id = await cli(installs("--server-id", "api-test"))
    expect(id.stderr).toContain("OpenCode has 51 folders open")
    expect(JSON.parse(readFileSync(config, "utf8")).server_id).toBeUndefined()
    writeFileSync(
      config,
      JSON.stringify({ url: "http://old:4848", consumer_token: t.consumer }),
    )
    expect((await cli(installs())).code).toBe(1)
    expect((await cli(installs("--yes"))).code).toBe(0)
    expect(statSync(plugin).ino).not.toBe(at.ino)
    expect(JSON.parse(readFileSync(config, "utf8")).url).toBe(t.url)
  }, 60_000)

  test("nobody is asked where nobody can answer: in an agent's shell, or where the question would not be seen", async () => {
    await open(51)
    const agent = await onTerminal(installs(), "y", {
      OPENCODE_SESSION_ID: "ses_x",
    })
    expect(agent.out).toContain("The same command with --yes")
    expect(agent).toMatchObject({ answered: false, code: 1 })
    const log = join(home, "log")
    const piped = await onTerminal(installs(), "y", {}, [
      "sh",
      "-c",
      `exec "$@" >${log}`,
      "sh",
      "bun",
      main,
    ])
    expect(piped.out).toContain("The same command with --yes")
    expect(piped).toMatchObject({ answered: false, code: 1 })
    expect(readFileSync(log, "utf8")).toBe("")
    expect(existsSync(plugin)).toBe(false)
  }, 60_000)

  test("a server that does not say which folders are open holds nothing up", async () => {
    const { url, server } = stranger("odd")
    try {
      const args = installs()
      args[3] = url
      const res = await cli(args)
      expect(res.stderr).toBe("")
      expect(res.code).toBe(0)
      expect(existsSync(plugin)).toBe(true)
    } finally {
      server.stop(true)
    }
  }, 60_000)

  test("plugin uninstall gives the token to no other server, asks none with --yes, and works without a sane client config", async () => {
    const { url, asked, server } = stranger("another")
    const again = async () => {
      expect((await cli(installs("--yes"))).code).toBe(0)
      writeFileSync(
        config,
        JSON.stringify({ url, consumer_token: "x", server_id: "home" }),
      )
    }
    try {
      await again()
      expect((await cli(uninstalls())).code).toBe(0)
      expect(asked).toEqual(["/v1/info"])
      expect(existsSync(plugin)).toBe(false)
      await again()
      asked.length = 0
      expect((await cli(uninstalls("--yes"))).code).toBe(0)
      expect(asked).toEqual([])
      for (const odd of ["null", "7", "{", "[]"]) {
        await again()
        writeFileSync(config, odd)
        const res = await cli(uninstalls())
        expect(res, odd).toMatchObject({ code: 0, stderr: "" })
        expect(existsSync(plugin), odd).toBe(false)
      }
    } finally {
      server.stop(true)
    }
  }, 90_000)

  test("plugin uninstall asks alike, by the server of the client config; without one it does not", async () => {
    // nothing was ever installed here: nothing to ask, nothing to remove
    const none = await cli(uninstalls())
    expect(none).toMatchObject({ code: 0, stderr: "" })
    expect((await cli(installs())).code).toBe(0)
    await open(51)
    const res = await cli(uninstalls())
    expect(res.code).toBe(1)
    expect(res.stderr.replace(/\s+/g, " ")).toContain(
      "Nothing is changed. The same command with --yes removes the plugin " +
        "all the same.",
    )
    expect(existsSync(plugin)).toBe(true)
    const asked = await onTerminal(uninstalls(), "n")
    expect(asked.out).toContain("Remove the plugin now all the same? [y/N] ")
    expect(existsSync(plugin)).toBe(true)
    const yes = await cli(uninstalls("--yes"))
    expect(yes.code).toBe(0)
    expect(yes.stdout).toContain("removed ")
    expect(existsSync(plugin)).toBe(false)
    // it is gone: whatever is open, there is nothing to change
    expect(await cli(uninstalls())).toMatchObject({ code: 0, stderr: "" })
    // and a server that is gone holds nothing up
    expect((await cli(installs("--yes"))).code).toBe(0)
    await t.stop()
    expect((await cli(uninstalls())).code).toBe(0)
    expect(existsSync(plugin)).toBe(false)
    t = await testServer()
  }, 90_000)
})
