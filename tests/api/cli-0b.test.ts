/*
 * The CLI's tier 0b commands, run as a process against an in-process server:
 * the agent commands a script uses in an agent's shell (me, fire, send: the
 * owner, 2026-11-07) and the owner's (inbox, answer, pause, resume, stop-all,
 * resume-all, any agent's wakes, every message, locks).
 */
import { Database } from "bun:sqlite"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
let t: TestServer
let home: string
let lead: string
let worker: string

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-0b-"))
  await hello(t, "m:1")
  lead = await registered(t, "m:1", "ses_1", "kaggle:lead")
  worker = await registered(t, "m:1", "ses_2", "kaggle:worker")
  for (const i of await instructions(t, "m:1")) await ack(t, "m:1", i.id)
})

afterAll(async () => {
  await t.stop()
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

const asAdmin = () => ({ AUTOCODE_URL: t.url, AUTOCODE_TOKEN: t.admin })
// An agent's shell, as the plugin sets it up.
const asAgent = (token: string, session: string) => ({
  AUTOCODE_URL: t.url,
  AUTOCODE_TOKEN: token,
  AUTOCODE_SESSION: session,
})
const asLead = () => asAgent(lead, "ses_1")
const asWorker = () => asAgent(worker, "ses_2")

describe("agent commands, from a script in an agent's shell", () => {
  test("me: the agent's registration and status", async () => {
    const res = await cli(["me"], asLead())
    expect(res.code).toBe(0)
    expect(res.stdout).toContain("kaggle:lead: idle on m (session ses_1)")
    const json = JSON.parse((await cli(["me", "--json"], asLead())).stdout)
    expect(json).toMatchObject({
      registered: true,
      agent: { id: "kaggle:lead" },
    })
  })

  // A check script reads its own agent's locks (2026-11-07: an update
  // loop's check, whose `autocode locks` is refused in the shell).
  test("me --json: the agent's own held locks", async () => {
    await call(t.url, lead, "POST", "/v1/locks/cli-me-lock/acquire", {
      ttl: "10m",
    })
    const me = async (env: Record<string, string>) =>
      JSON.parse((await cli(["me", "--json"], env)).stdout).locks
    expect((await me(asLead())).held.map((l: any) => l.name)).toEqual([
      "cli-me-lock",
    ])
    // another agent's hold is not in its own view
    expect(await me(asWorker())).toEqual({ held: [], queued: [] })
    await call(t.url, lead, "POST", "/v1/locks/cli-me-lock/release")
    expect((await me(asLead())).held).toEqual([])
  })

  // The owner, 2026-11-07: a script in an agent's shell has me, fire and
  // send; the rest is the tools' (or the owner's).
  test("in an agent's shell, only me, fire, send and batch", async () => {
    for (const args of [
      ["wakes"],
      ["wake", "set", "me", "x", "--trigger", "every 1h", "--text", "x"],
      ["wake", "cancel", "me", "x"],
      ["messages"],
      ["messages", "read", "m_x"],
      ["locks"],
      ["inbox"],
      ["job", "list"],
    ]) {
      const res = await cli(args, asLead())
      expect(res.code, args.join(" ")).toBe(2)
      expect(res.stderr, args.join(" ")).toContain(
        "in an agent's shell the CLI has only me, fire, send and batch (and the " +
          "machine's own setup: info, serve, install, uninstall, plugin)",
      )
    }
  })

  test("fire: its own wake with extra text; the prompt names the agent", async () => {
    await cli(
      [
        "wake",
        "set",
        "kaggle:worker",
        "poll",
        "--trigger",
        "fire-only",
        "--text",
        "Poll.",
      ],
      asAdmin(),
    )
    const fired = await cli(
      ["fire", "me", "poll", "--text", "data ready"],
      asWorker(),
    )
    expect(fired.stdout).toContain("fired poll of kaggle:worker")
    t.server.tick()
    const inject = (await instructions(t, "m:1")).find(
      (i) => i.type === "inject" && i.payload.session === "ses_2",
    )
    expect(inject.payload.text).toStartWith(
      '[autocode] wake "poll" fired by kaggle:worker',
    )
    expect(inject.payload.text).toContain("data ready")
    await ack(t, "m:1", inject.id)
    // the injected turn runs and ends, as the plugin reports it
    await report(t, "m:1", [
      { type: "turn.ended", session: "ses_2", outcome: "succeeded" },
    ])
  })

  test("send: text to an agent, with a subject; no files", async () => {
    const sent = await cli(
      ["send", "kaggle:worker", "hello", "there", "--subject", "hi"],
      asLead(),
    )
    expect(sent.code).toBe(0)
    expect(sent.stdout).toMatch(/^sent to kaggle:worker \(m_\w+\)$/m)
    const id = /(m_\w+)/.exec(sent.stdout)![1]!
    const read = await cli(["messages", "read", id], asAdmin())
    expect(read.stdout).toContain(
      `message ${id} from kaggle:lead to kaggle:worker, subject "hi":`,
    )
    expect(read.stdout).toContain("hello there")
    const file = await cli(["send", "kaggle:worker", "--file", "x"], asLead())
    expect(file.code).toBe(2)
  })

  // 1.7.0: not urgent, an answer by a set time, taken back for a newer one
  test("send --buffer, --answer-by, --remind and --replaces", async () => {
    const first = await cli(
      ["send", "kaggle:worker", "one", "--buffer"],
      asLead(),
    )
    expect(first.stdout).toMatch(
      /^sent to kaggle:worker \(m_\w+\); not urgent: with others, by 2026-\d\d-\d\d \d\d:\d\d/m,
    )
    const id = /(m_\w+)/.exec(first.stdout)![1]!
    const second = await cli(
      [
        ...["send", "kaggle:worker", "two", "--answer-by", "40m"],
        ...["--remind", "--replaces", id],
      ],
      asLead(),
    )
    expect(second.stdout).toMatch(
      new RegExp(
        "^sent to kaggle:worker \\(m_\\w+\\); an answer is wanted by " +
          `2026-\\d\\d-\\d\\d \\d\\d:\\d\\d.*; ${id} is taken back$`,
        "m",
      ),
    )
    const newer = /(m_\w+)/.exec(second.stdout)![1]!
    const list = JSON.parse(
      (await cli(["messages", "--to", "kaggle:worker", "--json"], asAdmin()))
        .stdout,
    )
    const rows = (list.messages ?? list) as any[]
    expect(rows.find((m) => m.id === id).state).toBe("dropped")
    expect(rows.find((m) => m.id === newer).answer_by).toBeString()
    // the owner takes back their own
    const mine = /(m_\w+)/.exec(
      (await cli(["send", "kaggle:worker", "three", "--buffer"], asAdmin()))
        .stdout,
    )![1]!
    const back = await cli(["messages", "close", mine], asAdmin())
    expect(back.stdout).toBe(
      `took back ${mine}: kaggle:worker does not get it\n`,
    )
    expect((await cli(["messages", "close"], asAdmin())).code).toBe(2)
    // the two do not go together
    const both = await cli(
      ["send", "kaggle:worker", "x", "--buffer", "--answer-by", "40m"],
      asLead(),
    )
    expect(both.code).toBe(1)
    expect(both.stderr).toContain("buffer")
  })

  // 1.8.1: a send that is no answer says so, and an answer what it answered
  test("send says whether it counted as an answer, and who still waits", async () => {
    const ask = async (subject: string) =>
      /(m_\w+)/.exec(
        (
          await cli(
            [
              ...["send", "kaggle:worker", "which?", "--subject", subject],
              ...["--answer-by", "40m"],
            ],
            asLead(),
          )
        ).stdout,
      )![1]!
    const one = await ask("one")
    const two = await ask("two")
    // the worker reads both
    const read = await call(t.url, worker, "POST", "/v1/me/messages/read", {})
    expect(read.body.messages.map((m: any) => m.id)).toContain(two)
    // (an earlier test's question of kaggle:lead may be open as well)
    const day = "2026-\\d\\d-\\d\\d \\d\\d:\\d\\d \\S+"
    const waits = (id: string, how: string) =>
      new RegExp(`; ${how} ${id} by ${day} \\(--reply-to ${id}\\)(;|$)`, "m")
    const none = "not an answer: kaggle:lead waits for one to"
    const still = "kaggle:lead still waits for an answer to"
    const plain = await cli(["send", "kaggle:lead", "busy"], asWorker())
    expect(plain.stdout).toMatch(/^sent to kaggle:lead \(m_\w+\); not an /)
    expect(plain.stdout).toMatch(waits(one, none))
    expect(plain.stdout).toMatch(waits(two, none))
    expect(plain.stdout).not.toContain("counts as")
    const first = await cli(
      ["send", "kaggle:lead", "card 3", "--reply-to", one],
      asWorker(),
    )
    expect(first.stdout).toMatch(
      new RegExp(
        `^sent to kaggle:lead \\(m_\\w+\\); it counts as the answer to ` +
          `${one}; ${still} `,
      ),
    )
    expect(first.stdout).toMatch(waits(two, still))
    expect(first.stdout).not.toContain("not an answer")
    const second = await cli(
      ["send", "kaggle:lead", "card 4", "--reply-to", two],
      asWorker(),
    )
    expect(second.stdout).toMatch(
      new RegExp(
        `^sent to kaggle:lead \\(m_\\w+\\); it counts as the answer to ` +
          `${two}(;|$)`,
        "m",
      ),
    )
    expect(second.stdout).not.toContain(one)
  })

  // The review of 0b2: a list's unknown names are named.
  test("send to a list: the names skipped are named", async () => {
    const sent = await cli(
      ["send", "kaggle:worker,kaggle:typo", "hello"],
      asLead(),
    )
    expect(sent.code).toBe(0)
    expect(sent.stdout).toMatch(
      /^sent to kaggle:worker \(m_\w+\); skipped \(not registered\): kaggle:typo$/m,
    )
  })

  test("an agent's shell without its token says to use the tools", async () => {
    const res = await cli(["me"], {
      AUTOCODE_URL: t.url,
      OPENCODE_SESSION_ID: "ses_9",
    })
    expect(res.code).toBe(1)
    expect(res.stderr).toContain("has no AUTOCODE_TOKEN")
    expect(res.stderr).toContain(
      "in the conversation, use the autocode_* tools instead",
    )
  })

  test("an agent's shell never acts as the owner", async () => {
    const res = await cli(["pause", "kaggle:worker"], asLead())
    expect(res.code).toBe(2)
    expect(res.stderr).toContain("only me, fire, send and batch")
    // with the agent's token passed on, the server refuses it
    const passed = await cli(["pause", "kaggle:worker", "--token", lead], {
      AUTOCODE_URL: t.url,
    })
    expect(passed.code).toBe(1)
    expect(passed.stderr).toContain("refused")
  })
})

describe("owner commands", () => {
  test("every wake, and any agent's", async () => {
    const set = await cli(
      [
        "wake",
        "set",
        "kaggle:lead",
        "standup",
        "--trigger",
        'cron "0 9 * * 1-5" UTC',
        "--text",
        "Standup.",
        "--check",
        "test -f todo",
        // 1.1.0: the check's own time limit
        "--check-timeout",
        "5m",
      ],
      asAdmin(),
    )
    expect(set.stdout).toContain(
      'wake standup of kaggle:lead set: cron "0 9 * * 1-5" UTC; next',
    )
    const all = await cli(["wakes"], asAdmin())
    expect(all.stdout).toMatch(/test -f todo \(up to 5m\)/)
    // 1.1.0: what each wake cost in the last 7 days
    expect(all.stdout).toMatch(
      /AGENT\s+NAME\s+TRIGGER\s+NEXT\s+CHECK\s+TURNS 7D\s+COST 7D\s+RELOAD 7D\s+LAST SET\s+TEXT/,
    )
    // and of it, what reloaded the context (1.1.0-rc7)
    expect(all.stdout).toMatch(/\(up to 5m\)\s+0\s+\$0\.00\s+\$0\.00\s+\d{4}-/)
    // when each was last set, in the machine's local time
    expect(all.stdout).toMatch(
      /kaggle:lead\s+standup\s+.*\d{4}-\d\d-\d\d \d\d:\d\d [A-Z]{3,5}\s+Standup\./,
    )
    expect(all.stdout).toMatch(/kaggle:lead\s+standup\s+cron/)
    expect(all.stdout).toMatch(/kaggle:worker\s+poll\s+fire-only/)
    expect(
      (await cli(["wakes", "kaggle:worker"], asAdmin())).stdout,
    ).not.toContain("standup")
    expect(
      (await cli(["wake", "cancel", "kaggle:lead", "standup"], asAdmin()))
        .stdout,
    ).toContain("cancelled wake standup of kaggle:lead")
  })

  test("inbox, answer and close", async () => {
    await cli(["send", "owner", "May", "I?", "--subject", "budget"], asLead())
    await cli(["send", "owner", "FYI"], asWorker())
    const inbox = await cli(["inbox"], asAdmin())
    expect(inbox.stdout).toMatch(/ID\s+KIND\s+AGENT\s+TO\s+TITLE\s+CREATED/)
    expect(inbox.stdout).toContain('Message from kaggle:lead: "budget"')
    // an agent pattern, as on the Inbox tab (the owner, 2026-11-17)
    const mine = await cli(["inbox", "--match", "kaggle:w*"], asAdmin())
    expect(mine.code, mine.stderr).toBe(0)
    expect(mine.stdout).toContain("Message from kaggle:worker")
    expect(mine.stdout).not.toContain("kaggle:lead")
    const none = await cli(["inbox", "--match", "other:*"], asAdmin())
    expect(none.stdout).toContain("no inbox item matches other:*")
    const items = JSON.parse((await cli(["inbox", "--json"], asAdmin())).stdout)
    const [first, second] = items
    const answered = await cli(["answer", first.id, "Yes,", "go."], asAdmin())
    expect(answered.stdout).toContain(`answered ${first.id}`)
    expect(
      (await cli(["inbox", "close", second.id], asAdmin())).stdout,
    ).toContain(`closed ${second.id}`)
    expect((await cli(["inbox"], asAdmin())).stdout).toContain(
      "the inbox is empty",
    )
    // Close All (the owner, 2026-11-17), of the agents that match too
    await cli(["send", "owner", "one"], asWorker())
    await cli(["send", "owner", "two"], asLead())
    const some = await cli(
      ["inbox", "close", "--all", "--match", "kaggle:w*"],
      asAdmin(),
    )
    expect(some.code, some.stderr).toBe(0)
    expect(some.stdout).toContain("closed 1 inbox item; asks stay open")
    // an empty pattern (an unset variable in a script) is not "all" (the
    // review before 1.0.0)
    const empty = await cli(
      ["inbox", "close", "--all", "--match", ""],
      asAdmin(),
    )
    expect(empty.code).toBe(2)
    expect(empty.stderr).toContain("--match needs a pattern")
    const rest = await cli(["inbox", "close", "--all"], asAdmin())
    expect(rest.stdout).toContain("closed 1 inbox item; asks stay open")
    expect((await cli(["inbox"], asAdmin())).stdout).toContain(
      "the inbox is empty",
    )
    const reply = (await cli(["messages", "--json"], asAdmin())).stdout
    expect(
      JSON.parse(reply).some(
        (m: any) => m.from === "owner" && m.to === "kaggle:lead",
      ),
    ).toBe(true)
  })

  test("every message, newest first", async () => {
    const all = await cli(["messages"], asAdmin())
    expect(all.stdout).toMatch(/ID\s+FROM\s+TO\s+SUBJECT\s+SIZE\s+STATE/)
    // the owner's answer to kaggle:lead, earlier in this file
    expect(all.stdout).toMatch(/\bowner\s+kaggle:lead\b/)
    // by sender and recipient: ID patterns (the owner, 2026-11-17)
    const some = await cli(
      ["messages", "--from", "owner", "--to", "kaggle:*"],
      asAdmin(),
    )
    expect(some.code, some.stderr).toBe(0)
    expect(some.stdout).toMatch(/\bowner\s+kaggle:lead\b/)
    expect(some.stdout).not.toMatch(/\bkaggle:\w+\s+owner\b/)
    const none = await cli(["messages", "--from", "nobody:*"], asAdmin())
    expect(none.stdout).toContain("no message matches")
  })

  /*
   * 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3"): a pause
   * does not stop a turn, and the table said "paused" while one still ran.
   */
  test('1.6.1: agents: a paused agent whose turn still runs reads "paused (a turn runs)"; --json has busy', async () => {
    // an agent of its own: the other tests count the worker's turns
    await registered(t, "m:1", "ses_busy", "kaggle:busy")
    try {
      await report(t, "m:1", [{ type: "turn.started", session: "ses_busy" }])
      expect((await cli(["pause", "kaggle:busy"], asAdmin())).stdout).toContain(
        "kaggle:busy paused",
      )
      const res = await cli(["agents"], asAdmin())
      expect(res.stdout).toMatch(/kaggle:busy\s+paused \(a turn runs\)\s/)
      expect(res.stdout).toMatch(/kaggle:lead\s+idle\s/)
      const busy = async () =>
        JSON.parse((await cli(["agents", "--json"], asAdmin())).stdout)
          .filter((x: any) => x.id !== "kaggle:worker")
          .map((x: any) => [x.id, x.status, x.busy])
      expect(await busy()).toEqual([
        ["kaggle:busy", "paused", true],
        ["kaggle:lead", "idle", false],
      ])
      // an agent's own table has the status word alone
      const mine = await cli(["agents"], {
        AUTOCODE_URL: t.url,
        AUTOCODE_TOKEN: lead,
      })
      expect(mine.stdout).toMatch(/kaggle:busy\s+paused\s/)
      expect(mine.stdout).not.toContain("a turn runs")
      // the turn ends: the word alone
      await report(t, "m:1", [
        { type: "turn.ended", session: "ses_busy", outcome: "succeeded" },
      ])
      const after = await cli(["agents"], asAdmin())
      expect(after.stdout).toMatch(/kaggle:busy\s+paused\s/)
      expect(after.stdout).not.toContain("a turn runs")
      expect(await busy()).toEqual([
        ["kaggle:busy", "paused", false],
        ["kaggle:lead", "idle", false],
      ])
    } finally {
      // the file's tests share one server: nothing of this one stays
      await report(t, "m:1", [
        { type: "turn.ended", session: "ses_busy", outcome: "succeeded" },
      ])
      await cli(["agents", "rm", "kaggle:busy"], asAdmin())
    }
  })

  test("pause, resume, stop-all and resume-all", async () => {
    expect((await cli(["pause", "kaggle:lead"], asAdmin())).stdout).toContain(
      "kaggle:lead paused",
    )
    expect((await cli(["agents"], asAdmin())).stdout).toMatch(
      /kaggle:lead\s+paused/,
    )
    expect((await cli(["resume", "kaggle:lead"], asAdmin())).stdout).toContain(
      "kaggle:lead resumed",
    )
    expect((await cli(["stop-all"], asAdmin())).stdout).toContain(
      "paused 2 agents (kaggle:lead, kaggle:worker); interrupted 2 sessions",
    )
    expect((await cli(["resume-all"], asAdmin())).stdout).toContain(
      "resumed 2 agents (kaggle:lead, kaggle:worker)",
    )
  })

  // Tier 0b3: a retry now for an agent in the error state.
  test("retry: an agent in the error state now; one that is not is refused", async () => {
    const refused = await cli(["retry", "kaggle:worker"], asAdmin())
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain("not in the error state")
    await report(t, "m:1", [
      {
        type: "turn.ended",
        session: "ses_2",
        outcome: "failed",
        error: "provider.internal",
      },
    ])
    expect((await cli(["agents"], asAdmin())).stdout).toMatch(
      /kaggle:worker\s+error/,
    )
    const res = await cli(["retry", "kaggle:worker"], asAdmin())
    expect(res.code).toBe(0)
    expect(res.stdout).toContain("kaggle:worker: a retry comes now")
    await report(t, "m:1", [
      { type: "turn.ended", session: "ses_2", outcome: "succeeded" },
    ])
  })

  // The owner, 2026-11-05: viewing or listing a message does not make it
  // read.
  test("messages and messages read by the owner leave a message queued", async () => {
    const sent = await cli(["send", "kaggle:worker", "for", "later"], asLead())
    const id = /(m_\w+)/.exec(sent.stdout)![1]!
    const all = await cli(["messages"], asAdmin())
    expect(all.stdout).toContain(id)
    const whole = await cli(["messages", "read", id], asAdmin())
    expect(whole.stdout).toContain("for later")
    const json = JSON.parse(
      (await cli(["messages", "--json"], asAdmin())).stdout,
    )
    expect(json.find((m: any) => m.id === id)?.state).toBe("queued")
  })

  // The owner, 2026-11-09: one state, with how (prompt, steer, read, wait,
  // inbox); 2026-11-10: the state is processed, no longer read.
  test("messages: a processed copy says how it was processed", async () => {
    const sent = await cli(["send", "kaggle:worker", "hello"], asLead())
    const id = /(m_\w+)/.exec(sent.stdout)![1]!
    const read = await call(t.url, worker, "POST", "/v1/me/messages/read", {
      id,
    })
    expect(read.status).toBe(200)
    const all = await cli(["messages"], asAdmin())
    const line = all.stdout.split("\n").find((l) => l.includes(id))!
    expect(line).toMatch(/\sprocessed \(read\)\s/)
    expect(all.stdout.split("\n")[0]).toMatch(/\bSTATE\b/)
  })

  // Tier 0c: every lock, by pattern; the owner releases a hold.
  test("locks: holders and queues, by pattern; the owner releases a hold", async () => {
    const acquire = (token: string, name: string, body: object) =>
      call(t.url, token, "POST", `/v1/locks/${name}/acquire`, body)
    await acquire(lead, "gpu:0", { ttl: "1h" })
    await acquire(worker, "gpu:0", { ttl: "10m" })
    await acquire(worker, "data:x", { ttl: "10m", max: 2 })
    const all = await cli(["locks"], asAdmin())
    expect(all.code).toBe(0)
    expect(all.stdout).toMatch(/LOCK\s+MAX\s+HOLDER\s+EXPIRES\s+QUEUE/)
    expect(all.stdout).toMatch(
      /gpu:0\s+1\s+kaggle:lead\s+\S+ \S+ [A-Z]{3,5}\s+kaggle:worker/,
    )
    expect(all.stdout).toMatch(/data:x\s+2\s+kaggle:worker/)
    const some = await cli(["locks", "gpu:*"], asAdmin())
    expect(some.stdout).toContain("gpu:0")
    expect(some.stdout).not.toContain("data:x")
    const json = JSON.parse((await cli(["locks", "--json"], asAdmin())).stdout)
    expect(json.map((l: any) => l.name)).toEqual(["data:x", "gpu:0"])
    const freed = await cli(
      ["locks", "release", "gpu:0", "kaggle:lead"],
      asAdmin(),
    )
    expect(freed.code).toBe(0)
    expect(freed.stdout).toContain("released kaggle:lead's hold on gpu:0")
    expect((await cli(["locks", "gpu:0"], asAdmin())).stdout).toMatch(
      /gpu:0\s+1\s+kaggle:worker/,
    )
    for (const name of ["gpu:0", "data:x"])
      await call(t.url, worker, "POST", `/v1/locks/${name}/release`, {})
    expect((await cli(["locks"], asAdmin())).stdout.trim()).toBe("no locks")
  })

  // Tier 0d: questions, permissions and approvals in the inbox; answer
  // takes any kind.
  test("inbox lists asks with where they went; answer answers them", async () => {
    await report(t, "m:1", [
      {
        type: "ask.opened",
        kind: "question",
        session: "ses_1",
        ref: "frm_cli",
        questions: [
          {
            header: "Fold",
            question: "Which fold?",
            options: [{ label: "v3" }, { label: "v2" }],
          },
        ],
      },
      {
        type: "ask.opened",
        kind: "permission",
        session: "ses_2",
        ref: "per_cli",
        action: "shell",
        resources: ["rm -rf build"],
      },
    ])
    const list = await cli(["inbox"], asAdmin())
    expect(list.stdout).toMatch(/ID\s+KIND\s+AGENT\s+TO\s+TITLE\s+CREATED/)
    expect(list.stdout).toMatch(/ask_\w+\s+question\s+kaggle:lead\s+owner/)
    expect(list.stdout).toMatch(/ask_\w+\s+permission\s+kaggle:worker\s+owner/)
    const items = JSON.parse((await cli(["inbox", "--json"], asAdmin())).stdout)
    const q = items.find((i: any) => i.kind === "question")
    const perm = items.find((i: any) => i.kind === "permission")
    const answered = await cli(["answer", q.id, "v3"], asAdmin())
    expect(answered.code).toBe(0)
    expect(answered.stdout).toContain(`answered ${q.id}`)
    const once = await cli(["answer", perm.id, "once"], asAdmin())
    expect(once.stdout).toContain(`answered ${perm.id}`)
    const late = await cli(["answer", q.id, "v2"], asAdmin())
    expect(late.code).toBe(1)
    expect(late.stderr).toContain("already answered by the owner")
    for (const i of await instructions(t, "m:1")) await ack(t, "m:1", i.id)
  })

  // Tier 0f: jobs from the CLI.
  // The review of 0f: --keep-session is a switch (anywhere on the line);
  // delete-session deletes a failed run's kept session.
  // The review of 0b2: the CLI's times say their zone.
  test("wakes: times in the server's zone, named", async () => {
    await cli(
      ["wake", "set", "kaggle:lead", "zoned", "--trigger", "every 1h"].concat([
        "--text",
        "x",
      ]),
      asAdmin(),
    )
    const res = await cli(["wakes", "kaggle:lead"], asAdmin())
    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toMatch(
      /\d{4}-\d\d-\d\d \d\d:\d\d (UTC|[A-Z]{3,5}|GMT[+-]\d+)/,
    )
    await cli(["wake", "cancel", "kaggle:lead", "zoned"], asAdmin())
  })

  test("job set --keep-session; job delete-session", async () => {
    const set = await cli(
      [
        "job",
        "set",
        "keeper",
        "--keep-session",
        "--host",
        "m:1",
        "--model",
        "fake/main",
        "--prompt",
        "Keep it.",
        "--trigger",
        "fire-only",
      ],
      asAdmin(),
    )
    expect(set.code, set.stderr).toBe(0)
    const jobs = JSON.parse(
      (await cli(["job", "list", "--json"], asAdmin())).stdout,
    )
    expect(jobs.find((j: any) => j.name === "keeper").delete_session).toBe(
      false,
    )
    const none = await cli(["job", "delete-session", "keeper:x"], asAdmin())
    expect(none.code).toBe(1)
    expect(none.stderr).toContain("no run keeper:x")
    expect((await cli(["job", "delete", "keeper"], asAdmin())).code).toBe(0)
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "cant we just allow multiple runs of
   * the same job in parallel?").
   */
  test("job set --max-runs: the job has it; job list says how many of its runs work, of how many; what is no number is refused", async () => {
    const def = [
      "--host",
      "m:1",
      "--model",
      "fake/main",
      "--prompt",
      "Build.",
      "--trigger",
      "fire-only",
    ]
    const set = await cli(
      ["job", "set", "pool", ...def, "--max-runs", "3"],
      asAdmin(),
    )
    expect(set.code, set.stderr).toBe(0)
    expect(set.stdout.trim()).toBe(
      "job pool set: fire-only on m:1; up to 3 runs at a time",
    )
    const jobs = JSON.parse(
      (await cli(["job", "list", "--json"], asAdmin())).stdout,
    )
    expect(jobs.find((j: any) => j.name === "pool")).toMatchObject({
      max_runs: 3,
      running: 0,
    })
    const list = await cli(["job", "list"], asAdmin())
    expect(list.stdout).toMatch(/^pool\s.*\s0 of 3 running\s+owner$/m)
    const bad = await cli(
      ["job", "set", "pool", ...def, "--max-runs", "many"],
      asAdmin(),
    )
    // (1.8.1: the CLI refuses it itself; the server, one out of its range)
    expect([bad.code, bad.stderr]).toEqual([
      2,
      "--max-runs many is no number\n",
    ])
    const most = await cli(
      ["job", "set", "pool", ...def, "--max-runs", "51"],
      asAdmin(),
    )
    expect(most.code).toBe(1)
    expect(most.stderr).toContain("max_runs is a whole number from 1 to 50")
    // (the review before 1.6.0) two runs at work, then one at a time:
    // the list still says that more than one works
    for (const _ of [1, 2])
      expect((await cli(["job", "run", "pool"], asAdmin())).code).toBe(0)
    // set again without it: one at a time
    const one = await cli(["job", "set", "pool", ...def], asAdmin())
    expect(one.stdout.trim()).toBe("job pool set: fire-only on m:1")
    expect((await cli(["job", "list"], asAdmin())).stdout).toMatch(
      /^pool\s.*, 2 of 1 running\s+owner$/m,
    )
    expect((await cli(["job", "delete", "pool"], asAdmin())).code).toBe(0)
  })

  // 1.6.8: a run is ended before its time
  // 1.8.1: nothing is done with an option that a command does not know
  test("an unknown option, or --help after a command, does nothing: no agent is paused, no job set, no message sent", async () => {
    const paused = async () =>
      (
        t.server.db
          .query("SELECT COUNT(*) AS n FROM agents WHERE paused != ''")
          .get() as { n: number }
      ).n
    const before = await paused()
    const dry = await cli(["stop-all", "--dry-run"], asAdmin())
    expect([dry.code, dry.stderr.slice(0, 26)]).toEqual([
      2,
      "unknown option --dry-run (",
    ])
    for (const help of ["--help", "-h"]) {
      const res = await cli(["stop-all", help], asAdmin())
      expect([res.code, res.stdout.slice(0, 15)]).toEqual([
        0,
        "usage: autocode",
      ])
    }
    expect(await paused()).toBe(before)
    // a text with an option in it, without quotes, was sent without it
    const sent = await cli(
      ["send", "kaggle:worker", "use", "--usd", "22", "next", "time"],
      asLead(),
    )
    expect([sent.code, sent.stdout]).toEqual([2, ""])
    expect(sent.stderr).toContain("A text with an option in it goes in quotes;")
    // (also --help in it: that is no question for help)
    const asks = await cli(["send", "kaggle:worker", "try", "--help"], asLead())
    expect(asks.code).toBe(2)
    // a cap that is no number was no cap
    const def = ["--host", "m:1", "--model", "fake/main", "--prompt", "Work."]
    for (const flags of [
      ["--run-usd", "5 dollars"],
      ["--run-usd", ""],
      ["--max-runs", "two"],
    ]) {
      const set = await cli(
        ["job", "set", "capped", ...def, "--trigger", "fire-only", ...flags],
        asAdmin(),
      )
      expect([set.code, set.stderr], flags.join(" ")).toEqual([
        2,
        flags[1]
          ? `${flags[0]} ${flags[1]} is no number\n`
          : `${flags[0]} needs a number\n`,
      ])
    }
    const jobs = async () =>
      JSON.parse((await cli(["job", "list", "--json"], asAdmin())).stdout)
    expect((await jobs()).some((j: any) => j.name === "capped")).toBe(false)
    const good = await cli(
      [
        ...["job", "set", "capped", ...def, "--trigger", "fire-only"],
        ...["--run-usd", "$5"],
      ],
      asAdmin(),
    )
    expect(good.code, good.stderr).toBe(0)
    expect((await jobs()).find((j: any) => j.name === "capped").run_usd).toBe(5)
    await cli(["job", "delete", "capped"], asAdmin())
  })

  test("job cancel ends a run, with a reason or without; job runs says who and why", async () => {
    const def = ["--host", "m:1", "--model", "fake/main", "--prompt", "Work."]
    await cli(
      [
        "job",
        "set",
        "long",
        ...def,
        "--trigger",
        "fire-only",
        "--max-runs",
        "2",
      ],
      asAdmin(),
    )
    const ids: string[] = []
    for (const _ of [1, 2])
      ids.push(
        JSON.parse(
          (await cli(["job", "run", "long", "--json"], asAdmin())).stdout,
        ).id,
      )
    const one = await cli(
      ["job", "cancel", ids[0]!, "--text", "the wrong brief"],
      asAdmin(),
    )
    expect(one.code, one.stderr).toBe(0)
    expect(one.stdout.trim()).toBe(`cancelled run ${ids[0]} ($0.00 so far)`)
    const two = await cli(["job", "cancel", ids[1]!, "--json"], asAdmin())
    expect(JSON.parse(two.stdout)).toMatchObject({
      id: ids[1],
      state: "cancelled",
      reason: "by the owner",
    })
    const list = (await cli(["job", "runs", "long"], asAdmin())).stdout
    expect(list).toMatch(/ cancelled .* by the owner: the wrong brief/)
    const again = await cli(["job", "cancel", ids[1]!], asAdmin())
    expect(again.code).toBe(1)
    expect(again.stderr).toContain(`the run ${ids[1]} is over`)
    expect((await cli(["job", "cancel"], asAdmin())).code).toBe(2)
    // another agent has the run's session by now (the review)
    const three = JSON.parse(
      (await cli(["job", "run", "long", "--json"], asAdmin())).stdout,
    ).id
    const holder = t.server.db
      .query("SELECT session_id FROM agents WHERE id = 'kaggle:lead'")
      .get() as { session_id: string }
    t.server.db
      .query("UPDATE runs SET state = 'running', session_id = ? WHERE id = ?")
      .run(holder.session_id, three)
    expect((await cli(["job", "cancel", three], asAdmin())).stdout.trim()).toBe(
      `cancelled run ${three} ($0.00 so far); its session is the agent ` +
        "kaggle:lead now, and goes on",
    )
    // a failed run says why, also when it has a last reply (1.6.13)
    t.server.db
      .query(
        "UPDATE runs SET state = 'failed', reason = 'time limit (30m)', " +
          "result = 'I wait for the tests.' WHERE id = ?",
      )
      .run(three)
    expect((await cli(["job", "runs", "long"], asAdmin())).stdout).toMatch(
      / failed .* time limit \(30m\)$/m,
    )
    expect(
      (await cli(["job", "runs", "long"], asAdmin())).stdout,
    ).not.toContain("OpenCode said")
    // 1.8.1: and what OpenCode said of the turn that ended it, under the
    // table
    t.server.db
      .query(
        "UPDATE runs SET error_message = 'Too many pictures.' WHERE id = ?",
      )
      .run(three)
    expect((await cli(["job", "runs", "long"], asAdmin())).stdout).toEndWith(
      `\n\nOpenCode said:\n${three}: Too many pictures.\n`,
    )
    // (the review: `job run` had lost its description to `job cancel`)
    expect((await cli(["--help"], asAdmin())).stdout).toContain(
      [
        "  job run NAME [--text TEXT]",
        "                             start a run now",
        "  job cancel RUN [--text WHY]",
        "                             end a run now, with no result",
        "  job runs [NAME] ",
      ].join("\n"),
    )
    expect((await cli(["job", "delete", "long"], asAdmin())).code).toBe(0)
  })

  // 1.6.7: this host's plugin (0.1.0) cannot say which efforts a model has
  test("job set --variant: an effort that nobody could check is set, and the line and --json say so", async () => {
    const words = (variant: string) => [
      "job",
      "set",
      "hard",
      "--host",
      "m:1",
      "--model",
      "fake/main",
      "--prompt",
      "Think.",
      "--trigger",
      "fire-only",
      "--variant",
      variant,
    ]
    const why = "the plugin on m is older than 1.6.7"
    const set = await cli(words("high"), asAdmin())
    expect(set.code, set.stderr).toBe(0)
    expect(set.stdout.trim()).toBe(
      `job hard set: fire-only on m:1; its effort was not checked: ${why}`,
    )
    const json = await cli([...words("low"), "--json"], asAdmin())
    expect(JSON.parse(json.stdout)).toMatchObject({
      name: "hard",
      variant: "low",
      unchecked: why,
    })
    // OpenCode's word for none: there is nothing to check
    const none = await cli(words("default"), asAdmin())
    expect(none.stdout.trim()).toBe("job hard set: fire-only on m:1")
    expect((await cli(["job", "delete", "hard"], asAdmin())).code).toBe(0)
  })

  test("job set, list, run, runs and delete", async () => {
    const set = await cli(
      [
        "job",
        "set",
        "digest",
        "--host",
        "m:1",
        "--model",
        "fake/main",
        "--prompt",
        "Write the digest.",
        "--trigger",
        "fire-only",
        "--run-usd",
        "2",
        "--variant",
        "high",
      ],
      asAdmin(),
    )
    expect(set.code).toBe(0)
    expect(set.stdout).toContain("job digest set: fire-only on m:1")
    const list = await cli(["job", "list"], asAdmin())
    expect(list.stdout).toMatch(
      /NAME\s+WHERE\s+MODEL\s+TRIGGER\s+NEXT\s+LAST RUN\s+SET BY/,
    )
    expect(list.stdout).toMatch(/digest\s+m:\/work\s+fake\/main\s+fire-only/)
    // who set it: the owner here (an agent's job names its agent)
    expect(list.stdout).toMatch(/\sowner$/m)
    const run = await cli(
      ["job", "run", "digest", "--text", "short"],
      asAdmin(),
    )
    expect(run.stdout).toMatch(/^started run digest:\S+$/m)
    const twice = await cli(["job", "run", "digest"], asAdmin())
    expect(twice.code).toBe(1)
    expect(twice.stderr).toContain("job digest is running")
    const runs = await cli(["job", "runs", "digest"], asAdmin())
    // the model each run started with, its effort after it (the owner,
    // 2026-11-28: "also, display model/effort in runs table")
    expect(runs.stdout).toMatch(
      /RUN\s+BY\s+STATE\s+STARTED\s+MODEL\s+COST\s+RESULT/,
    )
    expect(runs.stdout).toMatch(
      /digest:\S+\s+owner\s+starting\s+.*\s+fake\/main \(high\)\s+\$0\.00/,
    )
    const del = await cli(["job", "delete", "digest"], asAdmin())
    expect(del.stdout).toContain("deleted job digest")
    for (const i of await instructions(t, "m:1")) await ack(t, "m:1", i.id)
  })

  test("usage errors exit 2", async () => {
    for (const args of [
      ["wake", "set", "me", "x", "--text", "no trigger"],
      ["wake", "cancel", "me"],
      ["fire", "me"],
      ["send", "kaggle:worker"],
      ["answer", "ib_x"],
      ["pause"],
      ["retry"],
      ["locks", "release"],
      ["job", "set", "x"],
      ["job", "run"],
      ["messages", "read"],
    ]) {
      const res = await cli(args, asAdmin())
      expect(res.code, args.join(" ")).toBe(2)
    }
  })
})

// Tier 0g (the owner, 2026-11-08): each agent's spend and context in the CLI.
describe("costs", () => {
  const step = (session: string, usd: number, context: number) => ({
    type: "cost",
    session,
    usd,
    context,
    limit: 200_000,
    model: "fake/main",
  })

  test("costs: every agent's spend today and in total, its cap and what is left, its context and threshold", async () => {
    await call(t.url, t.admin, "PATCH", "/v1/settings", {
      agents: {
        "kaggle:lead": {
          "agent.daily_usd": 2,
          "agent.compact_at": "50% max 500000",
        },
      },
    })
    await report(t, "m:1", [
      step("ses_1", 0.5, 60_000),
      // by kind (1.1.0-rc7): a turn whose one step is four fifths cache
      // writes, the rest output
      { type: "turn.started", session: "ses_2", by: "user" },
      {
        ...step("ses_2", 0.25, 10_000),
        tokens: { input: 0, output: 1000, read: 0, write: 4000 },
        rates: { input: 1, output: 1, read: 1, write: 1 },
      },
      { type: "turn.ended", session: "ses_2", outcome: "succeeded" },
    ])
    const res = await cli(["costs"], asAdmin())
    expect(res.code, res.stderr).toBe(0)
    const lines = res.stdout.trim().split("\n")
    expect(lines[0]?.split(/\s+/)).toEqual([
      "AGENT",
      "STATUS",
      "TODAY",
      "CAP",
      "LEFT",
      "TOTAL",
      "CONTEXT",
      "THRESHOLD",
      "SHARE",
      // 1.1.0-rc7: the spend by kind, as shares, and the Subagents' dollars
      "WRITE",
      "READ",
      "IN",
      "OUT",
      "SUBAGENTS",
    ])
    const lead = lines.find((l) => l.startsWith("kaggle:lead "))
    expect(lead?.split(/\s+/)).toEqual([
      "kaggle:lead",
      "idle",
      "$0.50",
      "$2.00",
      "$1.50",
      "$0.50",
      "60,000",
      "100,000",
      "60.0%",
      // its step said neither tokens nor rates: not split
      "—",
      "—",
      "—",
      "—",
      "$0.00",
    ])
    expect(res.stdout).toMatch(/kaggle:worker\s+idle\s+\$0\.25\s+off\s+—/)
    expect(res.stdout).toMatch(
      /^kaggle:worker .*\s80%\s+0%\s+0%\s+20%\s+\$0\.00$/m,
    )
    // the totals of what is listed (the owner, 2026-11-08)
    expect(lines.at(-2)?.split(/\s+/).slice(0, 3)).toEqual([
      "TOTAL",
      "(2)",
      "$0.75",
    ])
    expect(lines.at(-1)).toMatch(/^days in \S+; today \d{4}-\d\d-\d\d$/)
    // a pattern
    const only = await cli(["costs", "--match", "kaggle:l*"], asAdmin())
    expect(only.stdout).toContain("kaggle:lead")
    expect(only.stdout).not.toContain("kaggle:worker")
    // the last X days (the owner, 2026-11-08)
    const week = await cli(["costs", "--days", "7"], asAdmin())
    expect(week.code, week.stderr).toBe(0)
    expect(week.stdout).toMatch(/^TOTAL \(7 DAYS\)\s/m)
    expect((await cli(["costs", "--days", "0"], asAdmin())).code).toBe(1)
    const day = await cli(["costs", "--days", "1"], asAdmin())
    expect(day.stdout).toMatch(/^TOTAL \(1 DAY\)\s/m)
    const json = JSON.parse((await cli(["costs", "--json"], asAdmin())).stdout)
    expect(json.agents.map((a: any) => a.agent)).toContain("kaggle:lead")
  })

  test("costs AGENT: its numbers and its spend per day", async () => {
    const res = await cli(["costs", "kaggle:lead"], asAdmin())
    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toContain("kaggle:lead (registered)")
    expect(res.stdout).toMatch(
      /today \$\d+\.\d\d of \$2\.00 \(\$\d+\.\d\d left\); in total \$\d+\.\d\d/,
    )
    expect(res.stdout).toMatch(
      /context 60,000 tokens of 200,000; threshold 100,000: 60\.0%/,
    )
    expect(res.stdout).toMatch(
      /DAY\s+SPEND\s+STEPS\s+WRITE\s+READ\s+IN\s+OUT\s+SUBAGENTS\s+WARMING\n\d{4}-\d\d-\d\d\s+\$0\.50\s+1\s/,
    )
    // 1.1.0-rc7: by kind, the Subagents' part, the reload, and by what
    // started the turn; this agent's step was not split
    // (with the dollars that the split covers)
    expect(res.stdout).toContain(
      "by kind, all time ($0.50): uncategorized $0.50 (100%)\n",
    )
    // its step was of no turn: no reload, and no "in 0 turns"
    expect(res.stdout).toContain("Subagents $0.00 (0%); reload $0.00 (0%)\n")
    expect(res.stdout).toMatch(
      /STARTED BY\s+TURNS\s+SPEND\s+PER TURN\s+RELOAD\s+SUBAGENTS\nother\s+0\s+\$0\.50\s+—\s+\$0\.00\s+\$0\.00/,
    )
    expect(res.stdout).not.toContain("before the split was kept")
    const worker = await cli(["costs", "kaggle:worker"], asAdmin())
    expect(worker.stdout).toContain(
      "by kind, all time ($0.25): cache writes $0.20 (80%), cache reads " +
        "$0.00 (0%), input $0.00 (0%), output $0.05 (20%)\n",
    )
    expect(worker.stdout).toContain(
      "Subagents $0.00 (0%); reload $0.20 (80%) in 1 turn, $0.20 a turn\n",
    )
    expect(worker.stdout).toMatch(
      /STARTED BY\s+TURNS\s+SPEND\s+PER TURN\s+RELOAD\s+SUBAGENTS\nowner\s+1\s+\$0\.25\s+\$0\.25\s+\$0\.20\s+\$0\.00/,
    )
    expect(worker.stdout).toMatch(
      /\d{4}-\d\d-\d\d\s+\$0\.25\s+1\s+\$0\.20\s+\$0\.00\s+\$0\.00\s+\$0\.05\s+\$0\.00/,
    )
    // a period
    const last = await cli(["costs", "kaggle:worker", "--days", "1"], asAdmin())
    expect(last.stdout).toContain(
      "by kind, last day ($0.25): cache writes $0.20 (80%)",
    )
    expect(
      (await cli(["costs", "kaggle:worker", "--days", "0"], asAdmin())).code,
    ).toBe(1)
    expect((await cli(["costs", "kaggle:none"], asAdmin())).code).toBe(1)
    /*
     * Spend from before the split was kept (an upgrade from before
     * 1.1.0-rc7) is in the total and in no kind: the output says how much
     * (the review before 1.1.0-rc7: the reference promised it, the CLI did
     * not say it). Here: the agent's parts taken away, as before them.
     */
    const db = new Database(join(t.dataDir, "autocode.db"))
    db.run("DELETE FROM cost_parts WHERE agent_id = 'kaggle:worker'")
    db.close()
    const before = await cli(["costs", "kaggle:worker"], asAdmin())
    expect(before.stdout).toContain("by kind, all time: nothing counted\n")
    expect(before.stdout).toContain(
      "$0.25 was spent before the split was kept (v1.1.0-rc7): it is in no " +
        "kind\n",
    )
    expect(before.stdout).toContain("no turns counted")
  })

  /*
   * The owner, 2026-11-28, of the Costs tab's Details, which this prints
   * too: "its ok if we show number of warming requests as turns" and "add
   * warming col to spend by day table". A warming request is no turn of
   * the agent's: its row said 0 turns and no dollars a turn.
   */
  test("costs AGENT: cache warming's requests are its row's turns, and each day says its warming dollars", async () => {
    await registered(t, "m:1", "ses_warm", "kaggle:warm")
    const ping = (ref: string) => ({
      type: "cost.usage",
      session: "ses_warm",
      source: "generate",
      ref,
      usd: 0.04,
      tokens: { input: 0, output: 0, read: 200_000, write: 0 },
      rates: { input: 1, output: 1, read: 0.2, write: 1 },
    })
    await report(t, "m:1", [
      { type: "turn.started", session: "ses_warm", by: "user" },
      {
        ...step("ses_warm", 0.5, 10_000),
        tokens: { input: 0, output: 1000, read: 0, write: 4000 },
        rates: { input: 1, output: 1, read: 1, write: 1 },
      },
      { type: "turn.ended", session: "ses_warm", outcome: "succeeded" },
      ping("evt_w1"),
      ping("evt_w2"),
      ping("evt_w3"),
    ])
    const res = await cli(["costs", "kaggle:warm"], asAdmin())
    expect(res.code, res.stderr).toBe(0)
    // three requests, $0.04 each
    expect(res.stdout).toMatch(
      /STARTED BY\s+TURNS\s+SPEND\s+PER TURN\s+RELOAD\s+SUBAGENTS\nowner\s+1\s+\$0\.50\s+\$0\.50\s+\$0\.40\s+\$0\.00\nwarming\s+3\s+\$0\.12\s+\$0\.04\s+\$0\.00\s+\$0\.00\n/,
    )
    // the day: its kinds, its Subagents' part, its warming
    expect(res.stdout).toMatch(
      /DAY\s+SPEND\s+STEPS\s+WRITE\s+READ\s+IN\s+OUT\s+SUBAGENTS\s+WARMING\n\d{4}-\d\d-\d\d\s+\$0\.62\s+4\s+\$0\.40\s+\$0\.12\s+\$0\.00\s+\$0\.10\s+\$0\.00\s+\$0\.12\n/,
    )
    // the turns of the split are the agent's own: the reload is a turn's
    expect(res.stdout).toContain("in 1 turn, $0.40 a turn\n")
    // the data says what it is: no turns, three steps
    const json = JSON.parse(
      (await cli(["costs", "kaggle:warm", "--json"], asAdmin())).stdout,
    )
    expect(json.causes.find((c: any) => c.cause === "warming")).toMatchObject({
      turns: 0,
      steps: 3,
      usd: 0.12,
    })
    expect(json.split.warming_usd).toBe(0.12)
  })

  test("costs account AGENT: asks for what its session spent before it registered, once", async () => {
    // an agent whose plugin could not read its OpenCode when it registered
    await registered(t, "m:1", "ses_late", "kaggle:late")
    for (const i of await instructions(t, "m:1"))
      if (i.type === "account")
        await report(t, "m:1", [
          { type: "ack", id: i.id, ok: false, error: "no local API" },
        ])
      else await ack(t, "m:1", i.id)
    const res = await cli(["costs", "account", "kaggle:late"], asAdmin())
    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toContain(
      "asked kaggle:late's OpenCode for what its session spent before it " +
        "registered",
    )
    const asked = (await instructions(t, "m:1")).filter(
      (i) => i.type === "account",
    )
    expect(asked.map((i) => i.payload.session)).toEqual(["ses_late"])
    const again = await cli(["costs", "account", "kaggle:late"], asAdmin())
    expect(again.code).toBe(1)
    expect(again.stderr).toContain("accounted for already")
    expect(
      (await cli(["costs", "account", "kaggle:none"], asAdmin())).code,
    ).toBe(1)
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The error's text
   * sent with its type"): under the table, each agent in the error state
   * with the error's type, since when, and what OpenCode said.
   */
  test("agents: under the table, a line for each agent in the error state: the type, since when, and the error's text", async () => {
    const before = await cli(["agents"], asAdmin())
    expect(before.stdout).not.toContain("In the error state")
    await report(t, "m:1", [
      {
        type: "turn.ended",
        session: "ses_2",
        outcome: "failed",
        error: "provider.internal",
        error_message: "upstream connect error\nor a reset",
      },
      // one without a text: the type and the time alone
      { type: "turn.ended", session: "ses_1", outcome: "failed" },
    ])
    const res = await cli(["agents"], asAdmin())
    expect(res.code).toBe(0)
    const tail = res.stdout.slice(res.stdout.indexOf("\n\nIn the error"))
    // a time to the minute with its zone, as the CLI prints one
    const time = "\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d \\S+"
    expect(tail).toMatch(
      new RegExp(
        "^\n\nIn the error state:\n" +
          `kaggle:lead: failed since ${time}\n` +
          `kaggle:worker: provider.internal since ${time}: ` +
          "upstream connect error or a reset\n$",
      ),
    )
    // a pattern's list has its own
    const one = await cli(["agents", "kaggle:w*"], asAdmin())
    expect(one.stdout).toContain("kaggle:worker: provider.internal since")
    expect(one.stdout).not.toContain("kaggle:lead: failed")
    // --json is the API's answer, with error.message
    const json = JSON.parse((await cli(["agents", "--json"], asAdmin())).stdout)
    expect(json.find((x: any) => x.id === "kaggle:worker").error.message).toBe(
      "upstream connect error or a reset",
    )
    // the machines' token: the lines without the text (Autocode gives a
    // provider's text to the owner alone)
    const short = await cli(["agents"], {
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: t.consumer,
    })
    expect(short.stdout).toMatch(
      /kaggle:worker: provider\.internal since [^:]+:\d\d \S+\n/,
    )
    expect(short.stdout).not.toContain("upstream connect error")
    for (const session of ["ses_1", "ses_2"]) {
      t.clock.advance(11_000)
      await report(t, "m:1", [
        { type: "turn.started", session },
        { type: "turn.ended", session, outcome: "succeeded" },
      ])
    }
    expect((await cli(["agents"], asAdmin())).stdout).not.toContain(
      "In the error state",
    )
  })

  test("agents shows each agent's spend today and its context's share of the threshold", async () => {
    const res = await cli(["agents"], asAdmin())
    expect(res.stdout).toMatch(
      /^ID\s+STATUS\s+MACHINE\s+TODAY\s+CONTEXT\s+LAST ACTIVE\s+DESCRIPTION$/m,
    )
    expect(res.stdout).toMatch(/kaggle:lead\s+idle\s+\S+\s+\$0\.50\s+60\.0%/)
  })
})

// The owner, 2026-11-09 (rc2): a run counts for whom it was for; runs no
// agent started count for their job's row. A server of its own: the costs it
// makes do not reach the shared one's checks.
describe("costs of runs", () => {
  let own: TestServer
  afterAll(async () => {
    await own?.stop()
  })
  test("costs: a job's row for its owner runs; an agent's runs' share", async () => {
    own = await testServer()
    await hello(own, "m:1")
    const me = await registered(own, "m:1", "ses_1", "kaggle:lead")
    for (const i of await instructions(own, "m:1")) await ack(own, "m:1", i.id)
    const env = { AUTOCODE_URL: own.url, AUTOCODE_TOKEN: own.admin }
    for (const name of ["nightly", "helper"])
      await call(own.url, own.admin, "PUT", `/v1/jobs/${name}`, {
        host: "m:1",
        model: "fake/main",
        prompt: "x",
        trigger: "fire-only",
      })
    const spawnRun = async (session: string) => {
      own.server.tick()
      for (const i of await instructions(own, "m:1"))
        await ack(
          own,
          "m:1",
          i.id,
          i.type === "spawn" ? { session } : { ok: true },
        )
      own.server.tick()
      for (const i of await instructions(own, "m:1"))
        await ack(own, "m:1", i.id)
    }
    await call(own.url, own.admin, "POST", "/v1/jobs/nightly/run")
    await spawnRun("ses_r1")
    await call(own.url, me, "POST", "/v1/jobs/helper/run", {})
    await spawnRun("ses_r2")
    await report(own, "m:1", [
      { type: "cost", session: "ses_r1", usd: 0.4, context: 100 },
      { type: "cost", session: "ses_r2", usd: 0.3, context: 100 },
    ])
    const res = await cli(["costs"], env)
    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toMatch(/^job:nightly\s+job\s+\$0\.40\s+off\s+—/m)
    expect(res.stdout).toMatch(/^kaggle:lead\s+idle\s+\$0\.30\s/m)
    expect(res.stdout).not.toMatch(/nightly:20|helper/)
    const one = await cli(["costs", "kaggle:lead"], env)
    expect(one.stdout).toContain("($0.30 of it its runs')")
    const job = await cli(["costs", "job:nightly"], env)
    expect(job.stdout).toContain(
      "job:nightly (a job's runs that no agent started)",
    )
  })
})

// Last here: the tests above count the server's messages and Inbox items.
describe("a report from a script", () => {
  // 1.1.0 (the owner, 2026-11-20): `autocode send owner TEXT --report`
  test("send owner --report marks the message; inbox lists it as a report", async () => {
    const sent = await cli(
      ["send", "owner", "The", "nightly", "run", "ended.", "--report"],
      asWorker(),
    )
    expect([sent.code, sent.stdout.trim()]).toEqual([
      0,
      expect.stringMatching(/^sent to owner \(m_\w+\), as a report$/),
    ])
    const inbox = await cli(["inbox"], asAdmin())
    expect(inbox.stdout).toMatch(
      /ib_\w+\s+report\s+kaggle:worker\s+Report from kaggle:worker/,
    )
    // only to the owner
    const bad = await cli(
      ["send", "kaggle:lead", "Done.", "--report"],
      asWorker(),
    )
    expect(bad.code).toBe(1)
    expect(bad.stderr).toContain("report marks a message to the owner")
  })
})
