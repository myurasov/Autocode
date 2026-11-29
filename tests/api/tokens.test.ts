/*
 * Tokens: the owner's admin and consumer tokens, made at the first start and
 * saved in 0600 files, with only hashes in the database; the 401 and 403
 * answers; and the session tokens the plugin gets for its sessions.
 */
import { afterEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  call,
  hello,
  sessionToken,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const running: TestServer[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const t of running.splice(0)) await t.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "autocode-tokens-"))
  dirs.push(dir)
  return join(dir, "data")
}

async function start(options: Parameters<typeof testServer>[0]) {
  const t = await testServer(options)
  running.push(t)
  return t
}

const TOKEN = /^ac[acs]_[A-Za-z0-9_-]{43}$/
// any token in a text: the owner's and a session's kinds, and a link's
const ANY_TOKEN = /ac[acls]_[A-Za-z0-9_-]{43}/

describe("owner tokens", () => {
  test("the first start creates admin and consumer tokens, saved 0600 in a 0700 folder and shown once", async () => {
    const dir = freshDir()
    const t = await start({ dataDir: dir, presets: false })
    const admin = t.server.firstStartTokens?.admin ?? ""
    const consumer = t.server.firstStartTokens?.consumer ?? ""
    expect(admin).toMatch(TOKEN)
    expect(consumer).toMatch(TOKEN)
    expect(admin.startsWith("aca_")).toBe(true)
    expect(consumer.startsWith("acc_")).toBe(true)
    expect(readFileSync(join(dir, "admin.token"), "utf8").trim()).toBe(admin)
    expect(readFileSync(join(dir, "consumer.token"), "utf8").trim()).toBe(
      consumer,
    )
    expect(statSync(join(dir, "admin.token")).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, "consumer.token")).mode & 0o777).toBe(0o600)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect((await call(t.url, admin, "GET", "/v1/agents")).status).toBe(200)
    // the database and SQLite's own files beside it are the owner's alone too
    for (const file of ["autocode.db", "autocode.db-wal", "autocode.db-shm"])
      expect(
        `${file} ${(statSync(join(dir, file)).mode & 0o777).toString(8)}`,
      ).toBe(`${file} 600`)
  })

  test("the database holds only hashes of tokens, also after a rotation", async () => {
    const dir = freshDir()
    const t = await start({ dataDir: dir, presets: false })
    await hello(t, "m:1")
    const old = await sessionToken(t, "m:1", "ses_abc")
    expect(
      (await call(t.url, old, "POST", "/v1/agents", { id: "a:rot" })).status,
    ).toBe(201)
    expect(
      (await call(t.url, t.admin, "POST", "/v1/agents/a:rot/token/rotate"))
        .status,
    ).toBe(200)
    // the plugin polls, fetches its new token and acknowledges, as a real
    // plugin does
    const polled = await call(
      t.url,
      t.consumer,
      "GET",
      "/v1/hosts/m:1/next?wait=1&instance=inst-m:1",
    )
    const instruction = polled.body.instructions.find(
      (i: any) => i.type === "token",
    )
    const fresh = await sessionToken(t, "m:1", "ses_abc")
    await call(t.url, t.consumer, "POST", "/v1/hosts/m:1/events", {
      events: [
        {
          type: "ack",
          id: instruction.id,
          ok: true,
          result: { renewed: true },
        },
      ],
    })
    // a link to another server (1.2.0): its token is a file, the database
    // has its hash; a message that waits for that server carries none
    const link = `acl_${"T".repeat(43)}`
    expect(
      (
        await call(t.url, t.admin, "POST", "/v1/links", {
          server: "far",
          url: "http://127.0.0.1:9",
          token: link,
        })
      ).status,
    ).toBe(201)
    const waits = await call(t.url, fresh, "POST", "/v1/messages", {
      to: "far/x:y",
      text: "Anyone?",
    })
    expect(waits.body.waiting?.length).toBe(1)
    expect(readFileSync(join(dir, "links", "far.token"), "utf8")).toBe(
      `${link}\n`,
    )
    await t.server.checkpoint()
    const raw = readFileSync(join(dir, "autocode.db")).toString("latin1")
    for (const token of [t.admin, t.consumer, old, fresh, link])
      expect(raw.includes(token)).toBe(false)
    expect(ANY_TOKEN.test(raw)).toBe(false)
    expect(
      JSON.stringify(t.server.db.query("SELECT * FROM instructions").all()),
    ).not.toMatch(/ac[acls]_/)
    // nor does the history, or what the owner reads of the link
    expect(
      JSON.stringify(t.server.db.query("SELECT * FROM history").all()),
    ).not.toMatch(/ac[acls]_/)
    expect(
      JSON.stringify((await call(t.url, t.admin, "GET", "/v1/links")).body),
    ).not.toMatch(/ac[acls]_/)
  })

  test("a first start that cannot save the token files commits nothing, so the next start makes working ones", async () => {
    const dir = freshDir()
    const { startServer } = await import("@autocode/server")
    const options = {
      dataDir: dir,
      id: "t",
      listen: ["127.0.0.1:0"],
      maintenanceEvery: 0,
      log: () => {},
    }
    mkdirSync(join(dir, "admin.token"), { recursive: true })
    await expect(startServer(options)).rejects.toThrow()
    rmSync(join(dir, "admin.token"), { recursive: true, force: true })
    const server = await startServer(options)
    try {
      const admin = readFileSync(join(dir, "admin.token"), "utf8").trim()
      expect(server.firstStartTokens?.admin).toBe(admin)
      expect((await call(server.url, admin, "GET", "/v1/agents")).status).toBe(
        200,
      )
    } finally {
      await server.stop()
    }
  })

  test("when only one owner token is missing, only that one is made; the other's file is left alone", async () => {
    const dir = freshDir()
    const first = await testServer({ dataDir: dir, presets: false })
    const admin = first.admin
    first.server.db
      .query("UPDATE tokens SET revoked_at = 1 WHERE kind = 'consumer'")
      .run()
    await first.server.stop()
    const second = await start({ dataDir: dir, presets: false })
    expect(second.server.firstStartTokens?.admin).toBeUndefined()
    const consumer = second.server.firstStartTokens?.consumer ?? ""
    expect(consumer).toMatch(TOKEN)
    expect(readFileSync(join(dir, "admin.token"), "utf8").trim()).toBe(admin)
    expect(readFileSync(join(dir, "consumer.token"), "utf8").trim()).toBe(
      consumer,
    )
    expect((await call(second.url, admin, "GET", "/v1/agents")).status).toBe(
      200,
    )
    expect((await call(second.url, consumer, "GET", "/v1/hosts")).status).toBe(
      200,
    )
  })

  test("maintenance drops revoked tokens and acknowledged instructions after a day", async () => {
    const t = await start({ dataDir: freshDir() })
    await hello(t, "m:1")
    const old = await sessionToken(t, "m:1", "ses_1")
    await call(t.url, old, "POST", "/v1/agents", { id: "a:b" })
    await call(t.url, t.admin, "POST", "/v1/agents/a:b/token/rotate")
    const polled = await call(
      t.url,
      t.consumer,
      "GET",
      "/v1/hosts/m:1/next?wait=1&instance=inst-m:1",
    )
    await call(t.url, t.consumer, "POST", "/v1/hosts/m:1/events", {
      events: polled.body.instructions.map((i: any) => ({
        type: "ack",
        id: i.id,
        ok: true,
      })),
    })
    const count = (sql: string) =>
      (t.server.db.query(sql).get() as { n: number }).n
    t.server.maintenance()
    expect(
      count("SELECT COUNT(*) AS n FROM tokens WHERE revoked_at IS NOT NULL"),
    ).toBe(1)
    // the rotation's instruction, the registration's notice (tier 0b), and
    // the request to account for the session's earlier steps (1.1.0-rc3)
    expect(polled.body.instructions.map((i: any) => i.type).sort()).toEqual([
      "account",
      "registration",
      "token",
    ])
    expect(count("SELECT COUNT(*) AS n FROM instructions")).toBe(3)
    t.clock.advance(25 * 3600_000)
    t.server.maintenance()
    expect(
      count("SELECT COUNT(*) AS n FROM tokens WHERE revoked_at IS NOT NULL"),
    ).toBe(0)
    expect(count("SELECT COUNT(*) AS n FROM instructions")).toBe(0)
  })

  test("a later start creates nothing new and shows nothing; the old tokens still work", async () => {
    const dir = freshDir()
    const first = await testServer({ dataDir: dir, presets: false })
    const admin = first.admin
    await first.server.stop()
    const second = await start({ dataDir: dir, presets: false })
    expect(second.server.firstStartTokens).toBeUndefined()
    expect((await call(second.url, admin, "GET", "/v1/agents")).status).toBe(
      200,
    )
  })

  test("preset tokens (for automation) are used at the first start; malformed presets are refused", async () => {
    const t = await start({ dataDir: freshDir() })
    expect((await call(t.url, t.admin, "GET", "/v1/agents")).status).toBe(200)
    const { startServer } = await import("@autocode/server")
    await expect(
      startServer({
        dataDir: freshDir(),
        id: "x",
        listen: ["127.0.0.1:0"],
        presetTokens: { admin: "short" },
        log: () => {},
      }),
    ).rejects.toThrow(/admin token/)
  })
})

/*
 * Replacing a leaked owner token (the documentation pass for 1.0.0: an
 * operator could not replace the admin or the consumer token; the consumer
 * token can act for any session): POST /v1/tokens/{admin|consumer}/rotate and
 * `autocode token rotate --admin | --consumer`.
 */
describe("replacing an owner token", () => {
  test("rotate makes a new consumer token: the old one stops at once, the new one is in the server's file", async () => {
    const dir = freshDir()
    const t = await start({ dataDir: dir, presets: false })
    const admin = t.server.firstStartTokens?.admin ?? ""
    const old = t.server.firstStartTokens?.consumer ?? ""
    const res = await call(t.url, admin, "POST", "/v1/tokens/consumer/rotate")
    expect(res.status).toBe(200)
    const file = join(dir, "consumer.token")
    expect(res.body).toEqual({
      kind: "consumer",
      file,
      token: expect.stringMatching(TOKEN),
    })
    const fresh = readFileSync(file, "utf8").trim()
    expect(fresh).toBe(res.body.token)
    expect(fresh).not.toBe(old)
    expect(fresh.startsWith("acc_")).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect((await call(t.url, old, "GET", "/v1/whoami")).status).toBe(401)
    expect((await call(t.url, fresh, "GET", "/v1/whoami")).body).toEqual({
      kind: "consumer",
    })
    // the admin token is as it was
    expect((await call(t.url, admin, "GET", "/v1/whoami")).status).toBe(200)
    // the history says so, without the token
    const entry = (
      await call(t.url, admin, "GET", "/v1/history?kind=token.rotated")
    ).body.history[0]
    expect(entry.data).toEqual({ kind: "consumer" })
    // a later start makes nothing new: the rotated one stays
    await t.stop()
    running.splice(running.indexOf(t), 1)
    const again = await start({ dataDir: dir, presets: false })
    expect(again.server.firstStartTokens).toBeUndefined()
    expect((await call(again.url, fresh, "GET", "/v1/whoami")).status).toBe(200)
    expect(readFileSync(file, "utf8").trim()).toBe(fresh)
  })

  test("rotate makes a new admin token; only the owner may, and only these two kinds", async () => {
    const dir = freshDir()
    const t = await start({ dataDir: dir, presets: false })
    const admin = t.server.firstStartTokens?.admin ?? ""
    const consumer = t.server.firstStartTokens?.consumer ?? ""
    expect(
      (await call(t.url, consumer, "POST", "/v1/tokens/admin/rotate")).status,
    ).toBe(403)
    expect(
      (await call(t.url, undefined, "POST", "/v1/tokens/admin/rotate")).status,
    ).toBe(401)
    const bad = await call(t.url, admin, "POST", "/v1/tokens/session/rotate")
    expect(bad.status).toBe(400)
    expect(bad.body.error.code).toBe("bad_request")
    const res = await call(t.url, admin, "POST", "/v1/tokens/admin/rotate")
    expect(res.status).toBe(200)
    const fresh = readFileSync(join(dir, "admin.token"), "utf8").trim()
    expect(res.body).toEqual({
      kind: "admin",
      file: join(dir, "admin.token"),
      token: fresh,
    })
    expect(fresh.startsWith("aca_")).toBe(true)
    expect((await call(t.url, admin, "GET", "/v1/agents")).status).toBe(401)
    expect((await call(t.url, fresh, "GET", "/v1/agents")).status).toBe(200)
    expect((await call(t.url, consumer, "GET", "/v1/whoami")).status).toBe(200)
  })
})

describe("autocode token rotate --admin | --consumer", () => {
  const main = join(resolve(import.meta.dir, "../.."), "cli/src/main.ts")
  async function cli(args: string[], home: string) {
    const proc = Bun.spawn(["bun", main, ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
      },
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

  test("says where the new token is, never the token; this machine's client config follows", async () => {
    const dir = freshDir()
    const t = await start({ dataDir: dir, presets: false })
    const admin = t.server.firstStartTokens?.admin ?? ""
    const consumer = t.server.firstStartTokens?.consumer ?? ""
    // another machine, connected with both tokens in its client config
    const home = mkdtempSync(join(tmpdir(), "autocode-rotate-"))
    dirs.push(home)
    mkdirSync(join(home, ".autocode"), { mode: 0o700 })
    const config = join(home, ".autocode", "client.json")
    writeFileSync(
      config,
      JSON.stringify({
        url: t.url,
        consumer_token: consumer,
        admin_token: admin,
      }),
      { mode: 0o600 },
    )
    const read = () => JSON.parse(readFileSync(config, "utf8"))

    const usage = await cli(["token", "rotate"], home)
    expect(usage.code).toBe(2)
    expect(usage.stderr).toContain(
      "usage: autocode token rotate AGENT | --admin | --consumer",
    )
    expect(
      (await cli(["token", "rotate", "--admin", "--consumer"], home)).code,
    ).toBe(2)

    const c = await cli(["token", "rotate", "--consumer"], home)
    expect(c.code, c.stderr).toBe(0)
    const fresh = readFileSync(join(dir, "consumer.token"), "utf8").trim()
    expect(fresh).not.toBe(consumer)
    expect(c.stdout).toContain(
      `new consumer token: saved on the server in ${join(dir, "consumer.token")}`,
    )
    expect(c.stdout).toContain("the old one no longer works")
    expect(c.stdout).toContain("autocode plugin install")
    expect(c.stdout).not.toContain(fresh)
    expect(c.stdout).toContain(`updated ${config}`)
    expect(read()).toMatchObject({ consumer_token: fresh, admin_token: admin })
    expect(statSync(config).mode & 0o777).toBe(0o600)

    const a = await cli(["token", "rotate", "--admin", "--json"], home)
    expect(a.code, a.stderr).toBe(0)
    const newAdmin = readFileSync(join(dir, "admin.token"), "utf8").trim()
    expect(JSON.parse(a.stdout)).toEqual({
      kind: "admin",
      file: join(dir, "admin.token"),
    })
    expect(a.stdout).not.toContain(newAdmin)
    expect(read().admin_token).toBe(newAdmin)
    // the CLI goes on working with the new one
    expect((await cli(["agents"], home)).code).toBe(0)
    // an agent's session token: as before
    const bad = await cli(["token", "rotate", "nobody:here"], home)
    expect(bad.code).not.toBe(0)
    expect(bad.stderr).toContain("nobody:here")
  })

  /*
   * The adversarial review before 1.0.0: the command wrote the new token
   * into this machine's client config whatever server that config was for;
   * it took an agent together with --admin; and when the config could not be
   * written it left only a stack trace.
   */
  test("another server's token never goes into this machine's client config; an agent with --admin is refused; a config that cannot be written is said", async () => {
    const mine = await start({ dataDir: freshDir(), presets: false })
    const other = await start({ dataDir: freshDir(), presets: false })
    const home = mkdtempSync(join(tmpdir(), "autocode-rotate-"))
    dirs.push(home)
    mkdirSync(join(home, ".autocode"), { mode: 0o700 })
    const config = join(home, ".autocode", "client.json")
    const before = {
      url: mine.url,
      consumer_token: mine.server.firstStartTokens?.consumer,
      admin_token: mine.server.firstStartTokens?.admin,
    }
    writeFileSync(config, JSON.stringify(before), { mode: 0o600 })
    const read = () => JSON.parse(readFileSync(config, "utf8"))
    // the other server's consumer token, with --url and --token
    const res = await cli(
      [
        "token",
        "rotate",
        "--consumer",
        "--url",
        other.url,
        "--token",
        other.server.firstStartTokens?.admin ?? "",
      ],
      home,
    )
    expect(res.code, res.stderr).toBe(0)
    expect(read()).toEqual(before)
    expect(res.stdout).toContain(
      `${config} on this machine is for another server: left as it is`,
    )
    // an agent and a kind together: which one is meant?
    for (const args of [
      ["token", "rotate", "some:agent", "--admin"],
      ["token", "rotate", "--admin=no"],
    ]) {
      const bad = await cli(args, home)
      expect(bad.code, args.join(" ")).toBe(2)
      expect(bad.stderr).toContain(
        "usage: autocode token rotate AGENT | --admin | --consumer",
      )
    }
    expect(read()).toEqual(before)
    expect((await cli(["agents"], home)).code).toBe(0)
    // the config cannot be written: the server rotated all the same, and
    // the command says where the new token is and what was not done. Not
    // as root (the CI's containers), who writes whatever the mode says.
    if (process.getuid?.() === 0) return
    chmodSync(config, 0o400)
    chmodSync(join(home, ".autocode"), 0o500)
    try {
      const stuck = await cli(["token", "rotate", "--consumer"], home)
      expect(stuck.code).toBe(1)
      expect(stuck.stdout).toContain("new consumer token: saved on the server")
      expect(stuck.stderr).toContain(`could not update ${config}`)
      expect(stuck.stderr).not.toContain("    at ")
      expect(stuck.stderr + stuck.stdout).not.toContain("acc_")
    } finally {
      chmodSync(join(home, ".autocode"), 0o700)
      chmodSync(config, 0o600)
    }
  })
})

describe("authentication", () => {
  test("no token is 401, a wrong kind is 403, an unknown token is 401", async () => {
    const t = await start({})
    expect((await call(t.url, undefined, "GET", "/v1/agents")).status).toBe(401)
    expect((await call(t.url, "aca_nope", "GET", "/v1/agents")).status).toBe(
      401,
    )
    expect(
      (await call(t.url, t.consumer, "PATCH", "/v1/settings", { server: {} }))
        .status,
    ).toBe(403)
    expect(
      (await call(t.url, t.admin, "POST", "/v1/hosts/m:1/hello", {})).status,
    ).toBe(403)
  })
})

describe("session tokens", () => {
  test("the plugin gets a token for a session; it authenticates that session", async () => {
    const t = await start({})
    await hello(t, "m:1")
    const token = await sessionToken(t, "m:1", "ses_one")
    expect(token).toMatch(TOKEN)
    expect(token.startsWith("acs_")).toBe(true)
    const me = await call(t.url, token, "GET", "/v1/me")
    expect(me.status).toBe(200)
    expect(me.body).toMatchObject({ registered: false, session: "ses_one" })
  })

  test("a session token is refused on owner and plugin routes", async () => {
    const t = await start({})
    await hello(t, "m:1")
    const token = await sessionToken(t, "m:1", "ses_one")
    expect(
      (await call(t.url, token, "PATCH", "/v1/settings", { server: {} }))
        .status,
    ).toBe(403)
    expect(
      (await call(t.url, token, "POST", "/v1/hosts/m:1/hello", {})).status,
    ).toBe(403)
  })

  test("asking again (a plugin restart) adds a token; the earlier one keeps working", async () => {
    const t = await start({})
    await hello(t, "m:1")
    const one = await sessionToken(t, "m:1", "ses_one")
    const two = await sessionToken(t, "m:1", "ses_one")
    expect(one).not.toBe(two)
    expect((await call(t.url, one, "GET", "/v1/me")).status).toBe(200)
    expect((await call(t.url, two, "GET", "/v1/me")).status).toBe(200)
  })

  // The owner, 2026-11-05: older session tokens are cleaned up; a running
  // job keeps the token it started with, so only unused ones go.
  test("a session token unused for 30 days is revoked; one in use is kept", async () => {
    const t = await start({})
    await hello(t, "m:1")
    const old = await sessionToken(t, "m:1", "ses_one")
    const used = await sessionToken(t, "m:1", "ses_one")
    const DAY = 86_400_000
    for (let day = 0; day < 29; day++) {
      t.clock.advance(DAY)
      // its host is heard from, as a live one is (a host offline for a week
      // is forgotten with its sessions' tokens: 1.0.1)
      await hello(t, "m:1")
      expect((await call(t.url, used, "GET", "/v1/me")).status).toBe(200)
    }
    t.clock.advance(2 * DAY)
    await hello(t, "m:1")
    t.server.maintenance()
    expect((await call(t.url, old, "GET", "/v1/me")).status).toBe(401)
    expect((await call(t.url, used, "GET", "/v1/me")).status).toBe(200)
    // the owner's tokens never expire this way
    expect((await call(t.url, t.admin, "GET", "/v1/info")).status).toBe(200)
    expect((await call(t.url, t.consumer, "GET", "/v1/hosts")).status).toBe(200)
  })

  test("a token for a session needs a host that said hello, and valid IDs", async () => {
    const t = await start({})
    const res = await call(
      t.url,
      t.consumer,
      "POST",
      "/v1/hosts/m:9/sessions/ses_x/token",
      {},
    )
    expect(res.status).toBe(404)
    await hello(t, "m:1")
    const bad = await call(
      t.url,
      t.consumer,
      "POST",
      "/v1/hosts/m:1/sessions/bad%20id/token",
      {},
    )
    expect(bad.status).toBe(400)
  })
})
