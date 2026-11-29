/*
 * The CLI's commands for a link between two servers (1.2.0; the owner,
 * 2026-11-28: "1 token file on each side"): link add, link remove, links,
 * and what send says of a message for another server's agent. Run as a
 * process against two servers in this process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
import {
  ack,
  call,
  FakeClock,
  hello,
  instructions,
  registered,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
let A: TestServer
let B: TestServer
let home: string
let a: string

beforeAll(async () => {
  await generate()
  const clock = new FakeClock()
  A = await testServer({ id: "ci-a", clock })
  B = await testServer({ id: "ci-b", clock })
  home = mkdtempSync(join(tmpdir(), "autocode-cli-links-"))
  for (const t of [A, B]) await hello(t, "m:1")
  a = await registered(A, "m:1", "ses_a", "team:a")
  await registered(B, "m:1", "ses_b", "lab:b")
  for (const t of [A, B])
    for (const i of await instructions(t, "m:1")) await ack(t, "m:1", i.id)
})

afterAll(async () => {
  await A.stop()
  await B.stop()
  rmSync(home, { recursive: true, force: true })
})

async function cli(args: string[], env: Record<string, string>) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      ...env,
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
const owner = (t: TestServer) => ({
  AUTOCODE_URL: t.url,
  AUTOCODE_TOKEN: t.admin,
})
const links = async (t: TestServer) =>
  (await call(t.url, t.admin, "GET", "/v1/links")).body.links as any[]

describe("autocode link", () => {
  test("add makes the token file when it is not there, and says what to run on the other server; there the same file completes the link", async () => {
    const file = join(home, "ci.link.token")
    const first = await cli(
      ["link", "add", "ci-b", "--link-url", B.url, "--link-token-file", file],
      owner(A),
    )
    expect(first.code, first.stderr).toBe(0)
    const token = readFileSync(file, "utf8").trim()
    expect(token).toMatch(/^acl_[A-Za-z0-9_-]{43}$/)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    // the token is in the file, never on the screen
    expect(first.stdout).not.toContain("acl_")
    expect(first.stdout).toBe(
      `linked to server ci-b at ${B.url}\n` +
        `a new link token is in ${file} (mode 0600)\n` +
        "copy that file to ci-b's machine, and there run:\n" +
        "  autocode link add ci-a --link-url URL-OF-THIS-SERVER " +
        "--link-token-file FILE\n",
    )
    expect(await links(A)).toMatchObject([{ server: "ci-b", url: B.url }])
    // the other side, with the same file
    const second = await cli(
      ["link", "add", "ci-a", "--link-url", A.url, "--link-token-file", file],
      owner(B),
    )
    expect(second.code, second.stderr).toBe(0)
    expect(second.stdout).toBe(
      `linked to server ci-a at ${A.url}, with the link token in ${file}\n`,
    )
    // the file is as it was
    expect(readFileSync(file, "utf8").trim()).toBe(token)
    // an agent's script writes across
    const sent = await cli(["send", "ci-b/lab:b", "Hello", "there"], {
      AUTOCODE_URL: A.url,
      AUTOCODE_TOKEN: a,
      AUTOCODE_SESSION: "ses_a",
    })
    expect(sent.code, sent.stderr).toBe(0)
    expect(sent.stdout).toMatch(/^sent to ci-b\/lab:b \(m_[0-9a-f]{20}\)\n$/)
    // links: one line each, with the state and the last contact
    const list = await cli(["links"], owner(A))
    expect(list.code, list.stderr).toBe(0)
    const lines = list.stdout.trim().split("\n")
    expect(lines[0]?.split(/\s{2,}/)).toEqual([
      "SERVER",
      "URL",
      "STATE",
      "LAST CONTACT",
      "WAITING",
      "NEXT TRY",
      "ERROR",
    ])
    expect(lines[1]).toMatch(
      new RegExp(`^ci-b\\s+${B.url}\\s+ok\\s+\\d{4}-\\d\\d-\\d\\d .*\\s+0\\b`),
    )
    const json = JSON.parse((await cli(["links", "--json"], owner(A))).stdout)
    expect(json).toMatchObject([{ server: "ci-b", state: "ok", waiting: 0 }])
  })

  test("remove ends it; a server that is not linked is said so", async () => {
    const gone = await cli(["link", "remove", "ci-b"], owner(A))
    expect(gone.code, gone.stderr).toBe(0)
    expect(gone.stdout).toBe("removed the link to server ci-b\n")
    expect(await links(A)).toEqual([])
    const again = await cli(["link", "remove", "ci-b"], owner(A))
    expect(again.code).toBe(1)
    expect(again.stderr).toContain("no link to server ci-b")
    const none = await cli(["links"], owner(A))
    expect(none.stdout).toBe(
      "no links: autocode link add SERVER --link-url URL " +
        "--link-token-file FILE adds one\n",
    )
  })

  test("remove says how many waiting messages were dropped", async () => {
    const file = join(home, "nowhere.link.token")
    await cli(
      [
        "link",
        "add",
        "ci-z",
        "--link-url",
        "http://127.0.0.1:9",
        "--link-token-file",
        file,
      ],
      owner(A),
    )
    const sent = await cli(["send", "ci-z/lab:b", "Hello"], {
      AUTOCODE_URL: A.url,
      AUTOCODE_TOKEN: a,
      AUTOCODE_SESSION: "ses_a",
    })
    expect(sent.code, sent.stderr).toBe(0)
    // what waits, why, and until when (the server's clock, six hours on)
    expect(sent.stdout).toMatch(
      /^sent to ci-z\/lab:b \((m_[0-9a-f]{20})\); waiting: \1 to ci-z\/lab:b \(cannot reach the Autocode server at http:\/\/127\.0\.0\.1:9: .*\), tried until \d{4}-\d\d-\d\d .*\n$/,
    )
    const gone = await cli(["link", "remove", "ci-z"], owner(A))
    expect(gone.stdout).toBe(
      "removed the link to server ci-z; 1 waiting message was dropped\n",
    )
  })

  test("send says what was not sent, with the reason", async () => {
    const sent = await cli(["send", "team:a,ci-q/x:y", "Hello"], owner(A))
    expect(sent.code).toBe(1)
    // the owner does not write through a link
    expect(sent.stderr).toContain(
      "the owner writes to another server's agents on that server",
    )
    await registered(A, "m:1", "ses_c", "team:c")
    const list = await cli(["send", "team:c,ci-q/x:y", "Hello"], {
      AUTOCODE_URL: A.url,
      AUTOCODE_TOKEN: a,
      AUTOCODE_SESSION: "ses_a",
    })
    expect(list.code, list.stderr).toBe(0)
    expect(list.stdout).toMatch(
      /^sent to team:c \(m_[0-9a-f]{20}\); not sent: ci-q\/x:y \(no link to server ci-q; the owner adds one with autocode link add\)\n$/,
    )
  })

  test("refused: no server, no URL or no file named; a file that holds no link token; a folder", async () => {
    const usage =
      "usage: autocode link add SERVER --link-url URL " +
      "--link-token-file FILE | link remove SERVER"
    for (const args of [
      ["link"],
      ["link", "add"],
      ["link", "add", "ci-b"],
      ["link", "add", "ci-b", "--link-url", B.url],
      ["link", "add", "ci-b", "--link-token-file", join(home, "x.token")],
      ["link", "remove"],
      ["link", "list"],
    ]) {
      const res = await cli(args, owner(A))
      expect([res.code, res.stderr.trim()], args.join(" ")).toEqual([2, usage])
    }
    // no file was made by a refused command
    expect(existsSync(join(home, "x.token"))).toBe(false)
    const other = join(home, "other.token")
    writeFileSync(other, `${A.admin}\n`, { mode: 0o600 })
    const wrong = await cli(
      ["link", "add", "ci-b", "--link-url", B.url, "--link-token-file", other],
      owner(A),
    )
    expect(wrong.code).toBe(1)
    expect(wrong.stderr).toContain(
      `the file ${other} holds no link token (acl_ and 43 characters)`,
    )
    expect(wrong.stderr).not.toContain("aca_")
    const dir = join(home, "dir.token")
    mkdirSync(dir)
    const folder = await cli(
      ["link", "add", "ci-b", "--link-url", B.url, "--link-token-file", dir],
      owner(A),
    )
    expect(folder.code).toBe(1)
    expect(folder.stderr).toContain(
      `cannot read the token file ${dir}: it is a folder`,
    )
    // a URL the server refuses: the new file is not left behind
    const fresh = join(home, "fresh.token")
    const bad = await cli(
      [
        "link",
        "add",
        "ci-b",
        "--link-url",
        "lab:4848",
        "--link-token-file",
        fresh,
      ],
      owner(A),
    )
    expect(bad.code).toBe(1)
    expect(bad.stderr).toContain("a link's URL is the other server's")
    expect(existsSync(fresh)).toBe(false)
    expect(await links(A)).toEqual([])
  })

  /*
   * The review before 1.2.0: a made file went on any error, also when the
   * server had taken the link and only its answer was lost. It goes only
   * when the server refused.
   */
  test("a server that is not reached: no file is made; an answer that is lost: the new file is kept, and the same command again completes the link", async () => {
    // the server is not reached: nothing was started, no file is made
    const away = join(home, "away.link.token")
    const none = await cli(
      ["link", "add", "ci-y", "--link-url", B.url, "--link-token-file", away],
      { AUTOCODE_URL: "http://127.0.0.1:9", AUTOCODE_TOKEN: A.admin },
    )
    expect(none.code).toBe(3)
    expect(none.stderr).toContain("cannot reach the Autocode server")
    expect(existsSync(away)).toBe(false)
    // the server takes the link, and its answer is lost on the way
    const lost = join(home, "lost.link.token")
    const proxy = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url)
        const res = await fetch(`${A.url}${url.pathname}`, {
          method: req.method,
          headers: {
            authorization: req.headers.get("authorization") ?? "",
            "content-type": "application/json",
          },
          body: req.method === "GET" ? undefined : await req.text(),
        })
        // what is asked comes back; what is added is taken, and the
        // answer to it is lost
        if (req.method === "GET")
          return new Response(await res.text(), { status: res.status })
        return new Response("Bad Gateway", { status: 502 })
      },
    })
    try {
      const res = await cli(
        ["link", "add", "ci-y", "--link-url", B.url, "--link-token-file", lost],
        {
          AUTOCODE_URL: `http://127.0.0.1:${proxy.port}`,
          AUTOCODE_TOKEN: A.admin,
        },
      )
      expect(res.code).toBe(1)
      expect(res.stderr).toContain(
        `the new token file ${lost} is kept: run the command again`,
      )
    } finally {
      proxy.stop(true)
    }
    expect(existsSync(lost)).toBe(true)
    const token = readFileSync(lost, "utf8")
    expect((await links(A)).map((l) => l.server)).toContain("ci-y")
    // again, to the server itself: the file is read, the link is whole
    const again = await cli(
      ["link", "add", "ci-y", "--link-url", B.url, "--link-token-file", lost],
      owner(A),
    )
    expect(again.code, again.stderr).toBe(0)
    expect(again.stdout).toBe(
      `linked to server ci-y at ${B.url}, with the link token in ${lost}\n`,
    )
    expect(readFileSync(lost, "utf8")).toBe(token)
    expect(
      readFileSync(join(A.dataDir, "links", "ci-y.token"), "utf8"),
    ).toBe(token)
    await cli(["link", "remove", "ci-y"], owner(A))
  })

  /*
   * The review before 1.2.0: to change a link's URL the owner names the
   * token's file again. A path typed wrong made a new token there, and so
   * gave a working link another key without a word of warning.
   */
  test("no new token is made for a server that is linked already: a file that is not there is refused, and the link stays as it is", async () => {
    const file = join(home, "kept.link.token")
    const first = await cli(
      ["link", "add", "ci-k", "--link-url", B.url, "--link-token-file", file],
      owner(A),
    )
    expect(first.code, first.stderr).toBe(0)
    const hash = () =>
      (
        A.server.db
          .query("SELECT token_hash FROM links WHERE server = 'ci-k'")
          .get() as { token_hash: string }
      ).token_hash
    const before = hash()
    const typo = join(home, "kept.link.tokem")
    const again = await cli(
      ["link", "add", "ci-k", "--link-url", B.url, "--link-token-file", typo],
      owner(A),
    )
    expect(again.code).toBe(1)
    expect(again.stderr.trim()).toBe(
      `server ci-k is linked already, and the file ${typo} is not there. ` +
        "To change the link's URL, name its token file (this server " +
        "keeps a copy in its home: links/ci-k.token). For a new token, " +
        "remove the link first: autocode link remove ci-k",
    )
    expect(existsSync(typo)).toBe(false)
    expect(hash()).toBe(before)
    // with the file that is there: the URL changes, the token stays
    const moved = await cli(
      [
        "link",
        "add",
        "ci-k",
        "--link-url",
        "http://lab.example:4848",
        "--link-token-file",
        file,
      ],
      owner(A),
    )
    expect(moved.code, moved.stderr).toBe(0)
    expect(hash()).toBe(before)
    expect(
      (await links(A)).find((l) => l.server === "ci-k")?.url,
    ).toBe("http://lab.example:4848")
    await cli(["link", "remove", "ci-k"], owner(A))
  })

  test("an agent's shell has no link commands", async () => {
    for (const args of [["links"], ["link", "remove", "ci-b"]]) {
      const res = await cli(args, {
        AUTOCODE_URL: A.url,
        AUTOCODE_TOKEN: a,
        AUTOCODE_SESSION: "ses_a",
      })
      expect(res.code).toBe(2)
      expect(res.stderr).toContain("in an agent's shell the CLI has only")
    }
  })
})
