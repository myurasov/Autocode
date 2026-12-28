/*
 * A link between two servers (1.2.0; the owner, 2026-11-28: "ok, now lets
 * get back to cross-server communication", then "1 token file on each side"
 * and "2 every agent"). Until then agents of two servers wrote to each other
 * with the CLI and the other server's admin token, as "the owner". With a
 * link an agent writes to SERVER/AGENT under its own name: its server hands
 * the message to the other one with the link's token, tries again while
 * that one is not reached, and tells the sender when it gives up.
 *
 * Two servers run here in one process, on one clock; they speak real HTTP.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import {
  ack,
  call,
  FakeClock,
  hello,
  instructions,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"
import { until } from "../helpers/wait.ts"

const HOST = "m:1"
const TOKEN = `acl_${"L".repeat(43)}`
// another link's: each link has its own
const TOKEN2 = `acl_${"K".repeat(43)}`
const HOUR = 3_600_000
const sha256 = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex")

let clock: FakeClock
let A: TestServer
let B: TestServer
// team:a on ci-a, lab:b on ci-b
let a: string
let b: string

const admin = (t: TestServer, method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)
const link = (t: TestServer, server: string, url: string, token = TOKEN) =>
  admin(t, "POST", "/v1/links", { server, url, token })
const linked = async () => {
  expect((await link(A, "ci-b", B.url)).status).toBe(201)
  expect((await link(B, "ci-a", A.url)).status).toBe(201)
}
const send = (
  t: TestServer,
  token: string,
  to: unknown,
  text: string,
  more: Record<string, unknown> = {},
) => call(t.url, token, "POST", "/v1/messages", { to, text, ...more })
// what waits for an agent, without text
const waiting = async (t: TestServer, token: string) =>
  (await call(t.url, token, "GET", "/v1/me/messages")).body.messages as any[]
const links = async (t: TestServer) =>
  (await admin(t, "GET", "/v1/links")).body.links as any[]
// the kinds of a server's history that start so, newest first
const kinds = async (t: TestServer, prefix: string) =>
  ((await admin(t, "GET", "/v1/history?limit=200")).body.history as any[])
    .map((e) => e.kind as string)
    .filter((kind) => kind.startsWith(prefix))
// the owner's view of a message
const seen = async (t: TestServer, id: string) =>
  (await admin(t, "GET", `/v1/messages/${id}`)).body.message
// a server's tick, and its passes over the links' outboxes done
const tick = async (t: TestServer) => {
  t.server.tick()
  await t.server.linksIdle()
}
// a URL where nothing listens
const nowhere = "http://127.0.0.1:9"

beforeEach(async () => {
  clock = new FakeClock()
  A = await testServer({ id: "ci-a", clock })
  B = await testServer({ id: "ci-b", clock })
  for (const t of [A, B]) await hello(t, HOST)
  a = await registered(A, HOST, "ses_a", "team:a")
  b = await registered(B, HOST, "ses_b", "lab:b")
  for (const t of [A, B])
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(async () => {
  await A.stop()
  await B.stop()
})

describe("setting a link up", () => {
  test("the owner adds it with the other server's ID, its URL and the token; the token is a file, its hash is in the database", async () => {
    const made = await link(A, "ci-b", B.url)
    expect(made.status).toBe(201)
    expect(made.body.link).toEqual({
      server: "ci-b",
      url: B.url,
      // nothing was tried yet
      state: "unused",
      created_at: new Date(clock.now()).toISOString(),
      contact_at: null,
      error: null,
      error_at: null,
      retry_at: null,
      waiting: 0,
    })
    expect(JSON.stringify(made.body)).not.toContain("acl_")
    const file = join(A.dataDir, "links", "ci-b.token")
    expect(readFileSync(file, "utf8")).toBe(`${TOKEN}\n`)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(
      A.server.db.query("SELECT server, url, token_hash FROM links").all(),
    ).toEqual([{ server: "ci-b", url: B.url, token_hash: sha256(TOKEN) }])
    expect(await links(A)).toEqual([made.body.link])
    expect(await kinds(A, "link.")).toEqual(["link.added"])
    // again for the same server: its URL and token are replaced
    const other = `acl_${"M".repeat(43)}`
    const again = await link(A, "ci-b", "http://lab:4848/", other)
    expect(again.status).toBe(201)
    // a slash at the end goes
    expect(again.body.link.url).toBe("http://lab:4848")
    expect(readFileSync(file, "utf8")).toBe(`${other}\n`)
    expect((await links(A)).length).toBe(1)
  })

  test("refused: this server itself, a reserved or malformed ID, a URL that is none, a token of another form; and anyone but the owner", async () => {
    const bad = async (body: Record<string, unknown>) => {
      const res = await admin(A, "POST", "/v1/links", {
        server: "ci-b",
        url: B.url,
        token: TOKEN,
        ...body,
      })
      return [res.status, res.body.error?.code]
    }
    expect(await bad({ server: "ci-a" })).toEqual([400, "bad_request"])
    for (const server of ["owner", "autocode", "a/b", "", "..", 7])
      expect((await bad({ server }))[0]).toBe(400)
    for (const url of ["lab:4848", "ftp://lab", "http://", "", 7, undefined])
      expect(await bad({ url })).toEqual([400, "bad_request"])
    // a URL is shown to the owner and kept in the history: it carries no
    // password, and nothing after its path
    for (const url of [
      "http://user:secret@lab:4848",
      "http://user@lab:4848",
      "http://lab:4848/?key=1",
      "http://lab:4848/#part",
    ])
      expect(await bad({ url })).toEqual([400, "bad_request"])
    // a path before the API is fine (a proxy)
    const proxied = await admin(A, "POST", "/v1/links", {
      server: "ci-p",
      url: "https://proxy.example/autocode/",
      token: TOKEN,
    })
    expect([proxied.status, proxied.body.link?.url]).toEqual([
      201,
      "https://proxy.example/autocode",
    ])
    expect((await admin(A, "DELETE", "/v1/links/ci-p")).body.removed).toBe(
      "ci-p",
    )
    for (const token of [A.admin, `acl_${"L".repeat(42)}`, "", undefined])
      expect(await bad({ token })).toEqual([400, "bad_request"])
    expect((await bad({ extra: 1 }))[0]).toBe(400)
    expect(await links(A)).toEqual([])
    for (const token of [a, A.consumer]) {
      const body = { server: "ci-b", url: B.url, token: TOKEN }
      expect((await call(A.url, token, "POST", "/v1/links", body)).status).toBe(
        403,
      )
      expect((await call(A.url, token, "GET", "/v1/links")).status).toBe(403)
    }
  })

  test("removing it ends it: the file goes; a server that is not linked is not found", async () => {
    await linked()
    const gone = await admin(A, "DELETE", "/v1/links/ci-b")
    expect(gone.status).toBe(200)
    expect(gone.body).toEqual({ removed: "ci-b", dropped: 0 })
    expect(existsSync(join(A.dataDir, "links", "ci-b.token"))).toBe(false)
    expect(await links(A)).toEqual([])
    expect(await kinds(A, "link.")).toEqual(["link.removed", "link.added"])
    const again = await admin(A, "DELETE", "/v1/links/ci-b")
    expect([again.status, again.body.error.code]).toEqual([404, "no_link"])
    // and its agents cannot be written to any more
    const sent = await send(A, a, "ci-b/lab:b", "Anyone?")
    expect([sent.status, sent.body.error]).toEqual([
      404,
      {
        code: "no_link",
        message:
          "no link to server ci-b; the owner adds one with autocode link add",
      },
    ])
  })
})

describe("writing to another server's agent", () => {
  test("SERVER/AGENT: handed over at once; the recipient sees the sender as SERVER/AGENT, under the same ID; a reply and a wait for it work across", async () => {
    await linked()
    const sent = await send(A, a, "ci-b/lab:b", "Ready?", { subject: "Go" })
    expect(sent.status).toBe(201)
    const id = sent.body.messages[0].id
    expect(sent.body).toEqual({
      send_id: expect.stringMatching(/^s_[0-9a-f]{20}$/),
      recipients: ["ci-b/lab:b"],
      skipped: [],
      messages: [{ id, to: "ci-b/lab:b" }],
    })
    // the sender's server: handed over
    expect(await seen(A, id)).toMatchObject({
      from: "team:a",
      to: "ci-b/lab:b",
      state: "processed",
      processed_via: "link",
      subject: "Go",
      text: "Ready?",
    })
    expect(
      A.server.db.query("SELECT COUNT(*) AS n FROM link_outbox").get(),
    ).toEqual({ n: 0 })
    // the recipient's server: one more message for its agent
    expect(await waiting(B, b)).toMatchObject([
      { id, from: "ci-a/team:a", to: "lab:b", subject: "Go", reply_to: null },
    ])
    expect(await seen(B, id)).toMatchObject({
      from: "ci-a/team:a",
      to: "lab:b",
      state: "queued",
      text: "Ready?",
    })
    // in its prompt
    B.server.tick()
    const prompt = (await instructions(B, HOST)).find(
      (i) => i.type === "inject",
    )
    expect(prompt.payload.text).toContain(
      `Message ${id} from agent ci-a/team:a, subject "Go":\n> Ready?`,
    )
    // each side's history, and the link's last contact
    expect(await kinds(A, "message.")).toEqual([
      "message.forwarded",
      "message.sent",
    ])
    expect((await kinds(B, "message.")).at(-1)).toBe("message.received")
    for (const [t, server] of [
      [A, "ci-b"],
      [B, "ci-a"],
    ] as const)
      expect(await links(t)).toMatchObject([
        {
          server,
          state: "ok",
          contact_at: new Date(clock.now()).toISOString(),
          error: null,
          waiting: 0,
        },
      ])
    // the answer names what it answers; the sender waits for exactly that
    const reply = await send(B, b, "ci-a/team:a", "Yes.", { reply_to: id })
    expect(reply.status).toBe(201)
    expect(reply.body.recipients).toEqual(["ci-a/team:a"])
    const got = await call(
      A.url,
      a,
      "GET",
      `/v1/me/messages?reply_to=${id}&from=ci-b/lab:b`,
    )
    expect(got.body.messages).toMatchObject([
      { id: reply.body.messages[0].id, from: "ci-b/lab:b", reply_to: id },
    ])
  })

  test("the owner's list of messages filters by another server's agent, as a sender or a recipient", async () => {
    await linked()
    const sent = await send(A, a, "ci-b/lab:b", "Ready?")
    const id = sent.body.messages[0].id
    const list = async (t: TestServer, query: string) => {
      const res = await admin(t, "GET", `/v1/messages?${query}`)
      return res.status === 200
        ? res.body.messages.map((m: any) => m.id)
        : res.body.error.code
    }
    expect(await list(A, "to=ci-b/lab:b")).toEqual([id])
    expect(await list(A, "to=ci-b/*")).toEqual([id])
    expect(await list(A, "to=ci-x/*")).toEqual([])
    expect(await list(B, "from=ci-a/team:a")).toEqual([id])
    expect(await list(B, "from=ci-a/team:*,lab:b")).toEqual([id])
    expect(await list(B, "from=ci-a")).toEqual([])
    // still refused: what is no ID, pattern or address
    expect(await list(B, "from=a b")).toBe("bad_pattern")
    expect(await list(B, "from=a/b/c")).toBe("bad_pattern")
  })

  test("in a list beside local agents: one send, one ID each; this server's own name is the local agent", async () => {
    await linked()
    await registered(A, HOST, "ses_c", "team:c")
    const sent = await send(
      A,
      a,
      ["team:c", "ci-b/lab:b", "ci-a/team:c"],
      "All: status?",
    )
    expect(sent.status).toBe(201)
    expect(sent.body.recipients).toEqual(["ci-b/lab:b", "team:c"])
    expect(sent.body.messages.map((m: any) => m.to).sort()).toEqual([
      "ci-b/lab:b",
      "team:c",
    ])
    const [remote, local] = ["ci-b/lab:b", "team:c"].map(
      (to) => sent.body.messages.find((m: any) => m.to === to).id,
    )
    // one send on the sender's side
    const [x, y] = [await seen(A, remote), await seen(A, local)]
    expect(x.send_id).toBe(sent.body.send_id)
    expect(y.send_id).toBe(sent.body.send_id)
    expect((await waiting(B, b)).map((m) => m.id)).toEqual([remote])
    // a comma list as a text, as the CLI and the tool give it
    const text = await send(A, a, "ci-b/lab:b, team:c", "Again.")
    expect(text.body.recipients).toEqual(["ci-b/lab:b", "team:c"])
  })

  test("refused at once: no such agent there, alone (the send's error) or in a list (left out, with the reason)", async () => {
    await linked()
    const alone = await send(A, a, "ci-b/lab:x", "Anyone?")
    expect([alone.status, alone.body.error]).toEqual([
      404,
      {
        code: "no_recipient",
        message: "no agent lab:x is registered on server ci-b",
      },
    ])
    // nothing is kept of it
    expect(
      A.server.db.query("SELECT COUNT(*) AS n FROM messages").get(),
    ).toEqual({ n: 0 })
    const list = await send(A, a, ["ci-b/lab:x", "ci-b/lab:b"], "Anyone?")
    expect(list.status).toBe(201)
    expect(list.body.recipients).toEqual(["ci-b/lab:b"])
    expect(list.body.refused).toEqual([
      {
        to: "ci-b/lab:x",
        reason: "no agent lab:x is registered on server ci-b",
      },
    ])
    // a list with nobody left
    const none = await send(A, a, ["ci-b/lab:x", "team:nobody"], "Anyone?")
    expect([none.status, none.body.error.code]).toEqual([404, "no_recipient"])
  })

  test("refused before anything is sent: a pattern, the other server's owner, a server that is not linked, the owner as the sender", async () => {
    await linked()
    const error = async (token: string, to: unknown) => {
      const res = await send(A, token, to, "Hello.")
      return [res.status, res.body.error?.code]
    }
    expect(await error(a, "ci-b/lab:*")).toEqual([400, "bad_pattern"])
    expect(await error(a, "ci-b/owner")).toEqual([400, "bad_address"])
    expect(await error(a, "ci-b/lab/b")).toEqual([400, "bad_address"])
    expect(await error(a, "ci-z/lab:b")).toEqual([404, "no_link"])
    // in a list a server that is not linked is left out, with the reason
    const list = await send(A, a, ["ci-z/lab:b", "ci-b/lab:b"], "Hello.")
    expect(list.body.refused).toEqual([
      {
        to: "ci-z/lab:b",
        reason:
          "no link to server ci-z; the owner adds one with autocode link add",
      },
    ])
    // the owner writes to another server's agents on that server
    const owner = await send(A, A.admin, "ci-b/lab:b", "Hello.")
    expect([owner.status, owner.body.error]).toEqual([
      400,
      {
        code: "bad_request",
        message:
          "the owner writes to another server's agents on that server, " +
          "not through a link",
      },
    ])
    // a report is the owner's copy
    expect(await error(a, "ci-b/lab:b")).toEqual([201, undefined])
    const report = await send(A, a, "ci-b/lab:b", "Done.", { report: true })
    expect([report.status, report.body.error.code]).toEqual([
      400,
      "bad_request",
    ])
    // bad text is refused here, before the other server is asked
    const long = await send(A, a, "ci-b/lab:b", "x".repeat(32_001))
    expect(long.body.error.code).toBe("too_large")
    // the two that went: the list's, and the plain one
    expect((await waiting(B, b)).length).toBe(2)
  })

  test("an agent that was renamed there gets it under its new ID, and the sender is told", async () => {
    await linked()
    const renamed = await admin(B, "POST", "/v1/agents/lab:b/rename", {
      id: "lab:beta",
    })
    expect(renamed.status).toBeLessThan(300)
    const sent = await send(A, a, "ci-b/lab:b", "Still there?")
    expect(sent.status).toBe(201)
    expect(sent.body.recipients).toEqual(["ci-b/lab:beta"])
    expect(sent.body.renamed).toEqual({ "ci-b/lab:b": "ci-b/lab:beta" })
    expect((await waiting(B, b)).map((m) => m.to)).toEqual(["lab:beta"])
  })

  test("an agent's status names the linked servers", async () => {
    expect((await call(A.url, a, "GET", "/v1/me")).body.links).toEqual([])
    await linked()
    await link(A, "ci-c", nowhere, TOKEN2)
    expect((await call(A.url, a, "GET", "/v1/me")).body.links).toEqual([
      "ci-b",
      "ci-c",
    ])
  })
})

describe("a server that is not reached", () => {
  test("the copy waits: the send says so, with the reason and until when; it goes when the server answers, in the order sent", async () => {
    await link(A, "ci-b", nowhere)
    await link(B, "ci-a", A.url)
    const first = await send(A, a, "ci-b/lab:b", "One.")
    expect(first.status).toBe(201)
    const id = first.body.messages[0].id
    expect(first.body.recipients).toEqual(["ci-b/lab:b"])
    expect(first.body.waiting).toEqual([
      {
        id,
        to: "ci-b/lab:b",
        // six hours
        until: new Date(clock.now() + 6 * HOUR).toISOString(),
        reason: expect.stringContaining(
          `cannot reach the Autocode server at ${nowhere}`,
        ),
      },
    ])
    expect(await seen(A, id)).toMatchObject({
      to: "ci-b/lab:b",
      state: "queued",
      processed_via: null,
    })
    // it is nobody's to read here
    expect(await waiting(A, a)).toEqual([])
    expect(await links(A)).toMatchObject([
      {
        server: "ci-b",
        state: "failing",
        contact_at: null,
        error: first.body.waiting[0].reason,
        error_at: new Date(clock.now()).toISOString(),
        // the next try: in 30 seconds
        retry_at: new Date(clock.now() + 30_000).toISOString(),
        waiting: 1,
      },
    ])
    // a second one goes behind it, without a try of its own
    const second = await send(A, a, "ci-b/lab:b", "Two.")
    expect(second.body.waiting).toMatchObject([
      { reason: "1 earlier message waits for server ci-b" },
    ])
    // not yet due: nothing is tried
    clock.advance(29_000)
    await tick(A)
    expect((await links(A))[0].retry_at).toBe(
      new Date(clock.now() + 1000).toISOString(),
    )
    // due, and still not reached: the pause doubles (30 s, 1 min, 2 min)
    for (const pause of [60_000, 120_000]) {
      clock.advance(pause)
      await tick(A)
      expect((await links(A))[0]).toMatchObject({
        state: "failing",
        waiting: 2,
        retry_at: new Date(clock.now() + pause).toISOString(),
      })
    }
    // the owner mends the link: a try at once, both go, the first first
    expect((await link(A, "ci-b", B.url)).status).toBe(201)
    await tick(A)
    expect((await waiting(B, b)).map((m) => m.id)).toEqual([
      id,
      second.body.messages[0].id,
    ])
    expect(await seen(A, id)).toMatchObject({
      state: "processed",
      processed_via: "link",
    })
    expect(await links(A)).toMatchObject([
      { state: "ok", error: null, retry_at: null, waiting: 0 },
    ])
    expect(
      (await kinds(A, "message.")).filter((k) => k === "message.forwarded")
        .length,
    ).toBe(2)
  })

  test("the pause grows to 30 minutes at most", async () => {
    await link(A, "ci-b", nowhere)
    await send(A, a, "ci-b/lab:b", "One.")
    let pause = 30_000
    for (let n = 0; n < 9; n++) {
      clock.advance(pause)
      await tick(A)
      pause = Math.min(pause * 2, 30 * 60_000)
      expect((await links(A))[0].retry_at).toBe(
        new Date(clock.now() + pause).toISOString(),
      )
    }
    expect(pause).toBe(30 * 60_000)
  })

  test("after 6 hours it gives up: the copy is dropped and the sender is told, once", async () => {
    await link(A, "ci-b", nowhere)
    const sent = await send(A, a, "ci-b/lab:b", "One.", { subject: "Go" })
    const id = sent.body.messages[0].id
    clock.advance(6 * HOUR - 1000)
    await tick(A)
    expect((await seen(A, id)).state).toBe("queued")
    expect(await waiting(A, a)).toEqual([])
    clock.advance(1000)
    await tick(A)
    expect((await seen(A, id)).state).toBe("dropped")
    // the notice goes out with the same tick's prompt
    const prompt = (await instructions(A, HOST)).find(
      (i) => i.type === "inject",
    )
    const text: string = prompt.payload.text
    expect(text).toContain("[autocode] message not delivered")
    expect(text).toContain(
      `Message ${id} to ci-b/lab:b, subject "Go", was not delivered: ` +
        `cannot reach the Autocode server at ${nowhere}: `,
    )
    expect(text).toMatch(
      /[^.?!][.?!] Autocode tried for 6 hours\. Send it again if it still matters\./,
    )
    expect(await links(A)).toMatchObject([{ waiting: 0 }])
    expect(await kinds(A, "message.forward")).toEqual([
      "message.forward_failed",
    ])
    // nothing more comes of it
    clock.advance(HOUR)
    await tick(A)
    expect(
      A.server.db
        .query(
          "SELECT COUNT(*) AS n FROM messages WHERE from_id = 'autocode' " +
            "AND subject = 'message not delivered'",
        )
        .get(),
    ).toEqual({ n: 1 })
  })

  test("a copy that the other server refuses on a later try ends at once, with the reason; the ones behind it go on", async () => {
    await link(A, "ci-b", nowhere)
    await link(B, "ci-a", A.url)
    const lost = await send(A, a, "ci-b/lab:gone", "One.")
    const kept = await send(A, a, "ci-b/lab:b", "Two.")
    expect(lost.status).toBe(201)
    await link(A, "ci-b", B.url)
    await tick(A)
    expect((await seen(A, lost.body.messages[0].id)).state).toBe("dropped")
    expect((await waiting(B, b)).map((m) => m.id)).toEqual([
      kept.body.messages[0].id,
    ])
    const read = await call(A.url, a, "POST", "/v1/me/messages/read", {})
    expect(read.body.messages.map((m: any) => m.text)).toEqual([
      `Message ${lost.body.messages[0].id} to ci-b/lab:gone was not ` +
        "delivered: no agent lab:gone is registered on server ci-b. Send " +
        "it again if it still matters.",
    ])
  })

  test("a sender that unregistered meanwhile gets no notice, and nothing breaks", async () => {
    await link(A, "ci-b", nowhere)
    const sent = await send(A, a, "ci-b/lab:b", "One.")
    await call(A.url, a, "DELETE", "/v1/me")
    clock.advance(6 * HOUR)
    await tick(A)
    expect((await seen(A, sent.body.messages[0].id)).state).toBe("dropped")
    expect(await kinds(A, "message.forward")).toEqual([
      "message.forward_failed",
    ])
  })

  test("removing a link drops what waits for it, with a notice to each sender", async () => {
    await link(A, "ci-b", nowhere)
    const sent = await send(A, a, "ci-b/lab:b", "One.")
    const gone = await admin(A, "DELETE", "/v1/links/ci-b")
    expect(gone.body).toEqual({ removed: "ci-b", dropped: 1 })
    expect((await seen(A, sent.body.messages[0].id)).state).toBe("dropped")
    const read = await call(A.url, a, "POST", "/v1/me/messages/read", {})
    expect(read.body.messages[0].text).toBe(
      `Message ${sent.body.messages[0].id} to ci-b/lab:b was not ` +
        "delivered: the link to server ci-b was removed. Send it again if " +
        "it still matters.",
    )
  })

  test("another server at the URL gets no token: the copy waits, and the link says who is there", async () => {
    // the link names ci-c, and ci-b answers at its URL
    await link(A, "ci-c", B.url)
    const sent = await send(A, a, "ci-c/lab:b", "One.")
    expect(sent.status).toBe(201)
    expect(sent.body.waiting[0].reason).toBe(
      `the server at ${B.url} is ci-b, not ci-c`,
    )
    expect(await waiting(B, b)).toEqual([])
    expect(await links(A)).toMatchObject([{ server: "ci-c", state: "failing" }])
  })

  test("a link that is set up on one side only, or with another token there: the copy waits", async () => {
    await link(A, "ci-b", B.url)
    const one = await send(A, a, "ci-b/lab:b", "One.")
    expect(one.body.waiting[0].reason).toBe(
      "server ci-b answered: a valid link token is required (unauthorized)",
    )
    await link(B, "ci-a", A.url, `acl_${"M".repeat(43)}`)
    clock.advance(30_000)
    await tick(A)
    expect((await links(A))[0].state).toBe("failing")
    // the same token on both sides: it goes
    await link(B, "ci-a", A.url)
    clock.advance(60_000)
    await tick(A)
    expect((await waiting(B, b)).length).toBe(1)
  })
})

describe("what the receiving server takes", () => {
  const post = (body: unknown, token: string | undefined = TOKEN) =>
    call(B.url, token, "POST", "/v1/links/messages", body)
  let n = 0
  const message = (more: Record<string, unknown> = {}) => ({
    id: `m_${String(++n).padStart(20, "0")}`,
    send_id: `s_${String(n).padStart(20, "0")}`,
    from: "team:a",
    to: "lab:b",
    subject: "",
    text: "Hello.",
    reply_to: null,
    ...more,
  })
  const wrapped = (more: Record<string, unknown> = {}, m = message()) => ({
    from_server: "ci-a",
    to_server: "ci-b",
    message: m,
    ...more,
  })

  test("only the link's token opens it, and only for its own server's messages to this one", async () => {
    await linked()
    const error = async (body: unknown, token?: string) => {
      const res = await post(body, token)
      return [res.status, res.body.error?.code]
    }
    expect((await post(wrapped())).status).toBe(201)
    for (const token of [B.admin, B.consumer, b, `acl_${"X".repeat(43)}`])
      expect(await error(wrapped(), token)).toEqual([401, "unauthorized"])
    const none = await fetch(`${B.url}/v1/links/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(wrapped()),
    })
    expect(none.status).toBe(401)
    // another server's name under this link's token
    const other = await post(wrapped({ from_server: "ci-x" }))
    expect([other.status, other.body.error]).toEqual([
      403,
      {
        code: "forbidden",
        message: "this link token is server ci-a's, not ci-x's",
      },
    ])
    // meant for another server
    const lost = await post(wrapped({ to_server: "ci-x" }))
    expect([lost.status, lost.body.error]).toEqual([
      409,
      { code: "wrong_server", message: "this server is ci-b, not ci-x" },
    ])
    expect((await waiting(B, b)).length).toBe(1)
  })

  test("a message as any other: a registered recipient, a valid sender, a subject and text within the limits", async () => {
    await linked()
    const error = async (more: Record<string, unknown>) => {
      const res = await post(wrapped({}, message(more)))
      return [res.status, res.body.error?.code]
    }
    expect(await error({ to: "lab:x" })).toEqual([404, "no_recipient"])
    expect(await error({ to: "owner" })).toEqual([404, "no_recipient"])
    expect(await error({ to: "lab:*" })).toEqual([400, "bad_id"])
    for (const from of ["owner", "autocode", "a/b", "", 7])
      expect((await error({ from }))[0]).toBe(400)
    for (const id of ["m_1", "x_00000000000000000001", "", 7])
      expect(await error({ id })).toEqual([400, "bad_request"])
    expect(await error({ text: "" })).toEqual([400, "bad_request"])
    expect(await error({ text: "x".repeat(32_001) })).toEqual([
      400,
      "too_large",
    ])
    expect(await error({ subject: "two\nlines" })).toEqual([400, "bad_request"])
    expect(await error({ extra: 1 })).toEqual([400, "bad_request"])
    expect((await post({ ...wrapped(), extra: 1 })).status).toBe(400)
    expect(await waiting(B, b)).toEqual([])
  })

  test("the same ID again is taken as done; the same ID from another sender is refused", async () => {
    await linked()
    const m = message()
    const first = await post(wrapped({}, m))
    expect([first.status, first.body]).toEqual([201, { id: m.id, to: "lab:b" }])
    const again = await post(wrapped({}, m))
    expect([again.status, again.body]).toEqual([
      200,
      { id: m.id, to: "lab:b", duplicate: true },
    ])
    expect((await waiting(B, b)).length).toBe(1)
    // a local message's ID
    await registered(B, HOST, "ses_c", "lab:c")
    const local = await send(B, b, "lab:c", "Hi.")
    const taken = await post(
      wrapped({}, message({ id: local.body.messages[0].id })),
    )
    expect([taken.status, taken.body.error.code]).toEqual([409, "conflict"])
  })

  test("at most 120 messages an hour from one server: past it the sender's copy waits, and goes when the hour has passed", async () => {
    await linked()
    for (let i = 0; i < 120; i++) {
      const res = await post(wrapped())
      if (res.status !== 201) throw new Error(JSON.stringify(res.body))
    }
    const over = await post(wrapped())
    expect([over.status, over.body.error]).toEqual([
      429,
      {
        code: "too_many",
        message:
          "server ci-a sent 120 messages in the last hour, the most a " +
          "link takes; try later",
      },
    ])
    // a local agent's messages do not count toward it
    await registered(B, HOST, "ses_c", "lab:c")
    expect((await send(B, b, "lab:c", "Hi.")).status).toBe(201)
    // an agent's send meets it as a server that is not reached
    const sent = await send(A, a, "ci-b/lab:b", "One more.")
    expect(sent.status).toBe(201)
    expect(sent.body.waiting[0].reason).toContain("(too_many)")
    clock.advance(HOUR + 1000)
    await tick(A)
    expect((await seen(A, sent.body.messages[0].id)).state).toBe("processed")
    expect((await waiting(B, b)).length).toBe(121)
  }, 60_000)
})

/*
 * What the review before 1.2.0 found (a separate reviewer, 2026-11-28). The
 * other server here is a small HTTP server with switches for what a real
 * one never does: it answers late, with a page, or with a redirect.
 */
describe("the review before 1.2.0", () => {
  const stops: (() => void)[] = []
  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
  })
  // a door that an answer waits at until the test opens it
  const door = () => {
    let open!: () => void
    const waits = new Promise<void>((resolve) => {
      open = resolve
    })
    return { waits, open }
  }
  function other(
    id: string,
    options: {
      info?: () => Promise<void> | void
      post?: (body: any) => Promise<Response | undefined> | Response | undefined
    } = {},
  ) {
    const seen: string[] = []
    const taken: any[] = []
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const path = new URL(req.url).pathname
        seen.push(
          `${req.method} ${path}` +
            (req.headers.get("authorization") ? " +token" : ""),
        )
        if (path === "/v1/info") {
          await options.info?.()
          return Response.json({ id, version: "test" })
        }
        if (path === "/v1/links/messages") {
          const body = await req.json()
          const own = await options.post?.(body)
          if (own) return own
          taken.push(body.message)
          return Response.json(
            { id: body.message.id, to: body.message.to },
            { status: 201 },
          )
        }
        return new Response("not found", { status: 404 })
      },
    })
    stops.push(() => server.stop(true))
    return { url: `http://127.0.0.1:${server.port}`, seen, taken }
  }
  const sleep = (ms: number) => Bun.sleep(ms)
  const count = (t: TestServer, where: string) =>
    (
      t.server.db
        .query(`SELECT COUNT(*) AS n FROM messages WHERE ${where}`)
        .get() as { n: number }
    ).n

  test("a local recipient that unregisters while the other server is asked: the send answers, the rest has its copy, nothing is half done", async () => {
    const slow = door()
    const far = other("ci-f", { post: () => slow.waits.then(() => undefined) })
    await link(A, "ci-f", far.url)
    const c = await registered(A, HOST, "ses_c", "team:c")
    await registered(A, HOST, "ses_d", "team:d")
    const going = send(A, a, ["team:c", "team:d", "ci-f/x:y"], "All?")
    // the other server is being asked
    await until(() => far.seen.includes("POST /v1/links/messages +token"))
    expect((await call(A.url, c, "DELETE", "/v1/me")).status).toBeLessThan(300)
    slow.open()
    const sent = await going
    expect(sent.status, JSON.stringify(sent.body)).toBe(201)
    expect(sent.body.recipients).toEqual(["ci-f/x:y", "team:c", "team:d"])
    // the one that stayed has its copy waiting, and it was announced
    expect(count(A, "to_id = 'team:d' AND state = 'queued'")).toBe(1)
    expect(
      (
        A.server.db
          .query(
            "SELECT COUNT(*) AS n FROM queue q JOIN messages m " +
              "ON m.id = q.message_id WHERE m.to_id = 'team:d'",
          )
          .get() as { n: number }
      ).n,
    ).toBe(1)
    // one send in the history, and one hand-over
    expect(
      (await kinds(A, "message.")).filter((k) => k === "message.sent").length,
    ).toBe(1)
    expect(far.taken.length).toBe(1)
  })

  test("an answer that is not the other server's own (a page from a proxy) is no hand-over: the copy waits, and the link says why", async () => {
    const far = other("ci-f", {
      post: () =>
        new Response("<html>Sign in</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    })
    await link(A, "ci-f", far.url)
    const sent = await send(A, a, "ci-f/x:y", "Hello.")
    expect(sent.status).toBe(201)
    expect(sent.body.waiting).toMatchObject([
      {
        to: "ci-f/x:y",
        reason:
          `server ci-f at ${far.url} did not answer as an Autocode ` +
          "server does: is that its address?",
      },
    ])
    expect(await seen(A, sent.body.messages[0].id)).toMatchObject({
      state: "queued",
      processed_via: null,
    })
    expect(await links(A)).toMatchObject([{ state: "failing", waiting: 1 }])
    expect(await kinds(A, "message.forwarded")).toEqual([])
  })

  test("a redirect is not followed: the token stays at the URL of the link", async () => {
    const elsewhere = other("ci-f")
    const far = other("ci-f", {
      post: () =>
        new Response(null, {
          status: 307,
          headers: { location: `${elsewhere.url}/v1/links/messages` },
        }),
    })
    await link(A, "ci-f", far.url)
    const sent = await send(A, a, "ci-f/x:y", "Hello.")
    expect(sent.body.waiting?.length).toBe(1)
    expect(elsewhere.seen).toEqual([])
    expect(elsewhere.taken).toEqual([])
  })

  test("two servers that do not answer: the send comes back within its own wait, and both copies wait", async () => {
    const never = door()
    const one = other("ci-f", { info: () => never.waits })
    const two = other("ci-g", { info: () => never.waits })
    await link(A, "ci-f", one.url)
    await link(A, "ci-g", two.url, TOKEN2)
    const started = Date.now()
    const sent = await send(A, a, ["ci-f/x:y", "ci-g/x:y"], "Hello.")
    const took = Date.now() - started
    never.open()
    expect(sent.status).toBe(201)
    // the plugin gives a call 10 seconds
    expect(took).toBeLessThan(8000)
    expect(sent.body.waiting.map((w: any) => w.to).sort()).toEqual([
      "ci-f/x:y",
      "ci-g/x:y",
    ])
    expect(count(A, "state = 'queued'")).toBe(2)
    expect(
      A.server.db.query("SELECT COUNT(*) AS n FROM link_outbox").get(),
    ).toEqual({ n: 2 })
  }, 30_000)

  test("two links cannot share one token: the second is refused", async () => {
    expect((await link(A, "ci-b", B.url)).status).toBe(201)
    const second = await link(A, "ci-c", "http://lab:4848")
    expect([second.status, second.body.error]).toEqual([
      400,
      {
        code: "bad_request",
        message:
          "this link token is the one of the link to server ci-b: each " +
          "link has its own (name another file)",
      },
    ])
    expect((await links(A)).map((l) => l.server)).toEqual(["ci-b"])
    // the same server again, with its own token, is a replacement
    expect((await link(A, "ci-b", B.url)).status).toBe(201)
  })

  test("a link that is replaced while a try runs: the new URL is asked who it is before it gets the token", async () => {
    const slow = door()
    const old = other("ci-f", { info: () => slow.waits })
    const next = other("ci-f")
    await link(A, "ci-f", old.url)
    const going = send(A, a, "ci-f/x:y", "Hello.")
    await until(() => old.seen.includes("GET /v1/info"))
    // replaced with the try in flight: another URL, another token
    const other2 = `acl_${"N".repeat(43)}`
    expect((await link(A, "ci-f", next.url, other2)).status).toBe(201)
    slow.open()
    const sent = await going
    expect(sent.status).toBe(201)
    await tick(A)
    // the old URL got no token; the new one was asked first
    expect(old.seen.filter((s) => s.endsWith("+token"))).toEqual([])
    expect(next.seen.slice(0, 2)).toEqual([
      "GET /v1/info",
      "POST /v1/links/messages +token",
    ])
    expect(next.taken.map((m) => m.text)).toEqual(["Hello."])
    expect(await links(A)).toMatchObject([{ state: "ok", waiting: 0 }])
  })

  test("two sends in flight arrive in the order they were sent", async () => {
    const slow = door()
    let first = true
    const far = other("ci-f", {
      post: async () => {
        // the first one's answer is late
        if (first) {
          first = false
          await slow.waits
        }
        return undefined
      },
    })
    await link(A, "ci-f", far.url)
    const one = send(A, a, "ci-f/x:y", "One.")
    await until(() => far.seen.includes("POST /v1/links/messages +token"))
    const two = send(A, a, "ci-f/x:y", "Two.")
    await sleep(300)
    // the second waits its turn behind the first
    expect(far.seen.filter((s) => s.startsWith("POST")).length).toBe(1)
    // six hours pass in that moment (a clock that jumps): neither is
    // given up while its send still waits for it
    clock.advance(6 * HOUR)
    A.server.tick()
    expect(count(A, "state = 'dropped'")).toBe(0)
    slow.open()
    expect((await one).status).toBe(201)
    expect((await two).status).toBe(201)
    await tick(A)
    expect(far.taken.map((m) => m.text)).toEqual(["One.", "Two."])
    expect(count(A, "state = 'processed' AND processed_via = 'link'")).toBe(2)
  })

  test("a message is stored before it is handed over: a server that stops in the middle still has it, and tries again under the same ID", async () => {
    const slow = door()
    const far = other("ci-f", { post: () => slow.waits.then(() => undefined) })
    await link(A, "ci-f", far.url)
    const going = send(A, a, "ci-f/x:y", "Hello.")
    await until(() => far.seen.includes("POST /v1/links/messages +token"))
    // in flight: the copy is there, queued, in the link's outbox
    expect(count(A, "to_id = 'ci-f/x:y' AND state = 'queued'")).toBe(1)
    expect(
      A.server.db.query("SELECT COUNT(*) AS n FROM link_outbox").get(),
    ).toEqual({ n: 1 })
    slow.open()
    const sent = await going
    expect(sent.body.waiting).toBeUndefined()
    expect(far.taken.map((m) => m.id)).toEqual([sent.body.messages[0].id])
  })

  test("a link removed while a send is in flight: a copy the other server took is sent; one it did not take is the send's error; no copy is left waiting for nothing", async () => {
    const none = () => {
      expect(count(A, "state = 'queued'")).toBe(0)
      expect(
        A.server.db.query("SELECT COUNT(*) AS n FROM link_outbox").get(),
      ).toEqual({ n: 0 })
    }
    // the other server takes it, a moment after the link went
    const slow = door()
    const far = other("ci-f", { post: () => slow.waits.then(() => undefined) })
    await link(A, "ci-f", far.url)
    const going = send(A, a, "ci-f/x:y", "Hello.")
    await until(() => far.seen.includes("POST /v1/links/messages +token"))
    const gone = await admin(A, "DELETE", "/v1/links/ci-f")
    // the copy in flight is its try's to settle: not dropped here
    expect([gone.status, gone.body]).toEqual([
      200,
      { removed: "ci-f", dropped: 0 },
    ])
    slow.open()
    const sent = await going
    expect(sent.status, JSON.stringify(sent.body)).toBe(201)
    expect(sent.body.waiting).toBeUndefined()
    expect(await seen(A, sent.body.messages[0].id)).toMatchObject({
      state: "processed",
      processed_via: "link",
    })
    expect(far.taken.length).toBe(1)
    none()
    expect(await links(A)).toEqual([])
    // the other server does not take it: the send says the link went, and
    // nothing is kept of the copy
    const slow2 = door()
    const far2 = other("ci-g", {
      post: () => slow2.waits.then(() => new Response("busy", { status: 503 })),
    })
    await link(A, "ci-g", far2.url, TOKEN2)
    const going2 = send(A, a, "ci-g/x:y", "Hello.")
    await until(() => far2.seen.includes("POST /v1/links/messages +token"))
    expect((await admin(A, "DELETE", "/v1/links/ci-g")).status).toBe(200)
    slow2.open()
    const sent2 = await going2
    expect([sent2.status, sent2.body.error]).toEqual([
      404,
      { code: "no_link", message: "the link to server ci-g was removed" },
    ])
    none()
    expect(count(A, "to_id = 'ci-g/x:y'")).toBe(0)
    // the send's answer said it: no notice on top
    expect(await waiting(A, a)).toEqual([])
  })

  test("the IDs in a send's answer stand in the order of its recipients, local and linked ones together", async () => {
    await linked()
    // a local ID that sorts before the other server's, and one after it
    await registered(A, HOST, "ses_c", "alpha:c")
    await registered(A, HOST, "ses_d", "zeta:d")
    const sent = await send(A, a, ["zeta:d", "ci-b/lab:b", "alpha:c"], "All.")
    expect(sent.status).toBe(201)
    expect(sent.body.recipients).toEqual(["alpha:c", "ci-b/lab:b", "zeta:d"])
    expect(sent.body.messages.map((m: any) => m.to)).toEqual(
      sent.body.recipients,
    )
    // each ID is its recipient's own copy
    for (const m of sent.body.messages)
      expect((await seen(A, m.id)).to).toBe(m.to)
  })

  test("a copy that waits for a server with no link (a database put back) is ended at once, with the true reason", async () => {
    A.server.db.run(
      "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, body, " +
        "size, state, created_at) VALUES ('m_00000000000000000099', " +
        "'s_00000000000000000099', 'team:a', 'ci-q/x:y', 'ci-q/x:y', " +
        "'Lost.', 5, 'queued', ?)",
      [clock.now()],
    )
    A.server.db.run(
      "INSERT INTO link_outbox (message_id, server, created_at, " +
        "expires_at) VALUES ('m_00000000000000000099', 'ci-q', ?, ?)",
      [clock.now(), clock.now() + 6 * HOUR],
    )
    // and one whose six hours are over already: the same true reason
    A.server.db.run(
      "INSERT INTO messages (id, send_id, from_id, to_id, to_spec, body, " +
        "size, state, created_at) VALUES ('m_00000000000000000098', " +
        "'s_00000000000000000098', 'team:a', 'ci-q/x:z', 'ci-q/x:z', " +
        "'Old.', 4, 'queued', ?)",
      [clock.now() - 7 * HOUR],
    )
    A.server.db.run(
      "INSERT INTO link_outbox (message_id, server, created_at, " +
        "expires_at) VALUES ('m_00000000000000000098', 'ci-q', ?, ?)",
      [clock.now() - 7 * HOUR, clock.now() - HOUR],
    )
    await tick(A)
    expect((await seen(A, "m_00000000000000000098")).state).toBe("dropped")
    expect(
      (
        A.server.db
          .query(
            "SELECT COUNT(*) AS n FROM messages WHERE from_id = 'autocode' " +
              "AND body LIKE '%m_00000000000000000098%there is no link to " +
              "server ci-q.%'",
          )
          .get() as { n: number }
      ).n,
    ).toBe(1)
    expect((await seen(A, "m_00000000000000000099")).state).toBe("dropped")
    expect(
      (
        A.server.db
          .query(
            "SELECT body FROM messages WHERE from_id = 'autocode' AND " +
              "subject = 'message not delivered' AND body LIKE '%0099%'",
          )
          .get() as { body: string }
      ).body,
    ).toBe(
      "Message m_00000000000000000099 to ci-q/x:y was not delivered: " +
        "there is no link to server ci-q. Send it again if it still matters.",
    )
    expect(
      A.server.db.query("SELECT COUNT(*) AS n FROM link_outbox").get(),
    ).toEqual({ n: 0 })
  })

  test("a copy is not given up while it is being handed over; the pause starts afresh once nothing waits", async () => {
    await link(A, "ci-f", nowhere)
    const stuck = await send(A, a, "ci-f/x:y", "One.")
    expect(stuck.body.waiting?.length).toBe(1)
    // the owner mends the link, to a server that answers late
    const slow = door()
    const far = other("ci-f", { post: () => slow.waits.then(() => undefined) })
    await link(A, "ci-f", far.url)
    A.server.tick()
    await until(() => far.seen.includes("POST /v1/links/messages +token"))
    // its six hours end with the try in flight
    clock.advance(6 * HOUR)
    A.server.tick()
    expect((await seen(A, stuck.body.messages[0].id)).state).toBe("queued")
    slow.open()
    await A.server.linksIdle()
    expect((await seen(A, stuck.body.messages[0].id)).state).toBe("processed")
    expect(await waiting(A, a)).toEqual([])
    // an outage that ends with nothing waiting: the next message is
    // tried at once, and its failure pauses 30 seconds, not 30 minutes
    expect((await link(A, "ci-g", nowhere, TOKEN2)).status).toBe(201)
    await send(A, a, "ci-g/x:y", "Two.")
    // past its six hours
    for (let n = 0; n < 13; n++) {
      clock.advance(31 * 60_000)
      await tick(A)
    }
    expect(await links(A)).toMatchObject([
      { server: "ci-f" },
      { server: "ci-g", waiting: 0, retry_at: null },
    ])
    const fresh = await send(A, a, "ci-g/x:y", "Three.")
    expect(fresh.body.waiting?.length).toBe(1)
    expect((await links(A))[1].retry_at).toBe(
      new Date(clock.now() + 30_000).toISOString(),
    )
  })

  test("small things: a URL's empty query goes, a server's ID has a limit, a refusal still counts as contact, the notice has one period, twice the same address is one", async () => {
    const made = await link(A, "ci-f", "http://lab:4848/?")
    expect([made.status, made.body.link?.url]).toEqual([201, "http://lab:4848"])
    const hash = await link(A, "ci-f", "http://lab:4848/prefix/#")
    expect(hash.body.link?.url).toBe("http://lab:4848/prefix")
    await admin(A, "DELETE", "/v1/links/ci-f")
    const long = await link(A, "x".repeat(201), B.url)
    expect([long.status, long.body.error?.message]).toEqual([
      400,
      "a linked server's ID is at most 200 characters",
    ])
    // a refused message is contact too
    await linked()
    const before = (await links(B))[0].contact_at
    expect(before).toBeNull()
    expect((await send(A, a, "ci-b/lab:x", "Anyone?")).status).toBe(404)
    expect((await links(B))[0].contact_at).toBe(
      new Date(clock.now()).toISOString(),
    )
    // the same address twice is one recipient: its refusal is the send's
    const twice = await send(A, a, "ci-b/lab:x,ci-b/lab:x", "Anyone?")
    expect([twice.status, twice.body.error]).toEqual([
      404,
      {
        code: "no_recipient",
        message: "no agent lab:x is registered on server ci-b",
      },
    ])
    // a list of which nothing goes says why
    const none = await send(A, a, ["ci-b/lab:x", "ci-z/q:r"], "Anyone?")
    expect([none.status, none.body.error]).toEqual([
      404,
      {
        code: "no_recipient",
        message:
          "nothing was sent: ci-b/lab:x (no agent lab:x is registered on " +
          "server ci-b); ci-z/q:r (no link to server ci-z; the owner " +
          "adds one with autocode link add)",
      },
    ])
    // the notice of a copy given up: its reason, then one period
    expect((await link(A, "ci-n", nowhere, TOKEN2)).status).toBe(201)
    const lost = await send(A, a, "ci-n/x:y", "One.")
    clock.advance(6 * HOUR)
    await tick(A)
    // (the notice went out with the same tick's prompt: its text as kept)
    const text = (
      A.server.db
        .query(
          "SELECT body FROM messages WHERE from_id = 'autocode' AND " +
            "subject = 'message not delivered' ORDER BY rowid DESC LIMIT 1",
        )
        .get() as { body: string }
    ).body
    expect(text).toContain(`Message ${lost.body.messages[0].id} to ci-n/x:y`)
    // the reason ends its own sentence: no second mark after it
    expect(text).not.toMatch(/[.?!]\.( |$)/)
    expect(text).toMatch(
      /[^.?!][.?!] Autocode tried for 6 hours\. Send it again if it still matters\.$/,
    )
  })
})

test("two servers, each with the other's agents: nothing crosses without a link", async () => {
  const sent = await send(A, a, "ci-b/lab:b", "Hello.")
  expect([sent.status, sent.body.error.code]).toEqual([404, "no_link"])
  expect(await waiting(B, b)).toEqual([])
  // the wait helper is here for the tests above
  expect(await until(async () => true)).toBe(true)
})

/*
 * Buffered messages and reply deadlines over a link (1.7.0): the receiver's
 * server keeps and reminds, the sender's watches the hour.
 */
describe("not urgent, and an answer by a set time", () => {
  // what a server's folder is sent now
  const prompted = async (t: TestServer) => {
    t.server.tick()
    const out = await instructions(t, HOST)
    for (const i of out) await ack(t, HOST, i.id, { ok: true })
    const prompts = out.filter((i) => i.type === "inject")
    // (each starts a turn, which ends)
    for (const { payload } of prompts)
      for (const event of [
        { type: "turn.started", session: payload.session },
        {
          type: "turn.ended",
          session: payload.session,
          outcome: "succeeded",
        },
      ])
        await report(t, HOST, [event])
    return prompts.map((i) => String(i.payload.text))
  }
  const quiet = async () => {
    for (const t of [A, B]) {
      await admin(t, "PATCH", "/v1/settings", {
        server: { "agent.min_interval": "1s" },
      })
      await prompted(t)
    }
    clock.advance(5000)
  }

  test("a buffered one is kept where its receiver is; its rule by sender works across the link", async () => {
    await linked()
    await quiet()
    expect(
      (await send(A, a, "ci-b/lab:b", "One.", { buffer: true })).status,
    ).toBe(201)
    await tick(A)
    expect((await waiting(B, b))[0]).toMatchObject({ buffered: true })
    expect(await prompted(B)).toEqual([])
    clock.advance(10 * 60_000)
    expect((await prompted(B))[0]).toStartWith("[autocode] 1 buffered message")
    await admin(B, "PATCH", "/v1/settings", {
      server: { "agent.buffer_from": "ci-a/*" },
    })
    await send(A, a, "ci-b/lab:b", "Two.")
    await send(A, a, "ci-b/lab:b", "Three.", { buffer: false })
    await tick(A)
    expect(
      (await waiting(B, b))
        .filter((m) => m.from === "ci-a/team:a")
        .map((m) => !!m.buffered),
    ).toEqual([true, false])
  })

  test("the sender is told by its own server; the other one says the hour and reminds", async () => {
    await linked()
    await quiet()
    const id = (
      await send(A, a, "ci-b/lab:b", "Ready?", {
        answer_by: "40m",
        remind: true,
      })
    ).body.messages[0].id as string
    await tick(A)
    expect((await prompted(B))[0]).toContain(", answer by ")
    clock.advance(31 * 60_000)
    expect((await prompted(B)).join()).toContain("[autocode] answer due ")
    expect(await prompted(A)).toEqual([])
    clock.advance(10 * 60_000)
    expect((await prompted(A)).join()).toContain(
      "[autocode] no answer from ci-b/lab:b",
    )
    expect(await prompted(B)).toEqual([])
    // with an answer: nothing
    const two = (
      await send(A, a, "ci-b/lab:b", "Ready now?", { answer_by: "40m" })
    ).body.messages[0].id as string
    await tick(A)
    await prompted(B)
    await send(B, b, "ci-a/team:a", "Yes.", { reply_to: two })
    await tick(B)
    clock.advance(60 * 60_000)
    const heard = (await prompted(A)).join()
    expect(heard).toContain("> Yes.")
    expect(heard).not.toContain("no answer")
    expect(id).not.toBe(two)
  })

  test("a server from before 1.7.0 gets it without what it does not know", async () => {
    await linked()
    const got: any[] = []
    const old = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname
        if (path === "/v1/links/messages") {
          const m = ((await req.json()) as any).message
          got.push(m)
          const extra = Object.keys(m).find((k) =>
            ["buffer", "answer_by", "remind"].includes(k),
          )
          if (extra)
            return Response.json(
              {
                error: {
                  code: "bad_request",
                  message: `unknown field ${extra}`,
                },
              },
              { status: 400 },
            )
          return Response.json({ id: m.id, to: m.to }, { status: 201 })
        }
        return fetch(B.url + path, { headers: req.headers })
      },
    })
    try {
      await admin(A, "DELETE", "/v1/links/ci-b")
      expect(
        (await link(A, "ci-b", `http://127.0.0.1:${old.port}`)).status,
      ).toBe(201)
      const res = await send(A, a, "ci-b/lab:b", "One.", { buffer: true })
      expect(res.status).toBe(201)
      await tick(A)
      expect(got.map((m) => m.buffer)).toEqual([true, undefined])
      expect(await seen(A, res.body.messages[0].id)).toMatchObject({
        state: "processed",
        processed_via: "link",
      })
    } finally {
      old.stop(true)
    }
  })
})
