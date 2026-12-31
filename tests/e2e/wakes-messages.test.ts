/*
 * Tier 0b end to end, on every machine of the topology: wakes reach real
 * sessions with the [autocode] header, fired or on a schedule; a check that
 * exits 1 skips its wake without a model call, and one that exits 0 puts its
 * output in the prompt; waiting wakes merge; messages go between agents on
 * different machines and to and from the owner; turn status follows real turns;
 * a wake with an end ends by itself, and under agent.wake_mode ask a periodic
 * wake is set once the owner approves it (1.1.0-rc5).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  admin,
  callTool,
  readySession,
  settingsTold,
} from "../helpers/autocode.ts"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)
const agents: { node: string; oc: OpenCode; session: string; id: string }[] = []

// A message's text: a string, or the text of its parts.
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => p?.text ?? "").join("")
      : JSON.stringify(content ?? "")

// The user text of the session's model requests, oldest first.
async function prompts(node: string, session: string): Promise<string[]> {
  const out: string[] = []
  for (const r of await new FakeModel(node).requests()) {
    if (r.session !== session || r.kind !== "primary") continue
    const users = (r.messages as any[]).filter((m) => m?.role === "user")
    const last = users.at(-1)
    if (!last) continue
    out.push(textOf(last.content))
  }
  return out
}

async function promptWith(
  a: (typeof agents)[number],
  text: string,
  timeoutMs = 60_000,
) {
  return until(
    async () =>
      (await prompts(a.node, a.session)).find((p) => p.includes(text)),
    { timeoutMs, intervalMs: 500, what: `a prompt with ${text} on ${a.node}` },
  )
}

const wake = (a: (typeof agents)[number], args: Record<string, unknown>) =>
  callTool(a.oc, a.session, "autocode_wake", args)

beforeAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  // two agents on every machine: on one machine they message each other, on
  // two the first of each machine messages the other machine's
  for (const node of nodes)
    for (const n of [1, 2]) {
      const oc = new OpenCode(node)
      const s = await readySession(oc)
      const id = `e2e:${run}:${node}:${n}`
      await callTool(oc, s.id, "autocode_me", { action: "register", id })
      agents.push({ node, oc, session: s.id, id })
    }
})

afterAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": null },
  })
})

describe("wakes on real sessions", () => {
  test("a fired wake arrives with the [autocode] header and the firer's text", async () => {
    for (const a of agents.filter((_, i) => i % 2 === 0)) {
      expect(
        await wake(a, {
          action: "set",
          name: "go",
          trigger: "fire-only",
          text: `Fired wake for ${a.id}.`,
        }),
      ).toContain('Wake "go" set: fire-only')
      await admin("POST", `/v1/agents/${a.id}/wakes/go/fire`, {
        text: "from the test",
      })
      const prompt = await promptWith(a, `Fired wake for ${a.id}.`)
      expect(prompt).toContain('[autocode] wake "go" fired by the owner')
      expect(prompt).toContain("Added by the owner:\n> from the test")
    }
  })

  test("a scheduled wake arrives on its own", async () => {
    const a = agents[1]!
    await wake(a, {
      action: "set",
      name: "tick",
      trigger: "every 3s",
      text: `Tick for ${a.id}.`,
    })
    await promptWith(a, `Tick for ${a.id}.`, 30_000)
    await wake(a, { action: "cancel", name: "tick" })
  })

  /*
   * 1.1.0-rc5 (asked for by a project): a periodic wake may end, and the
   * owner may approve each periodic wake first (agent.wake_mode ask).
   */
  test("a wake with an end runs, then ends by itself and says so", async () => {
    const a = agents[1]!
    const end = new Date(Date.now() + 9000).toISOString()
    const set = await wake(a, {
      action: "set",
      name: "short",
      trigger: `every 2s until ${end}`,
      text: `Short for ${a.id}.`,
    })
    expect(set).toContain('Wake "short" set: every 2s until ')
    expect(set).toContain("It ends ")
    await promptWith(a, `Short for ${a.id}.`, 30_000)
    const told = await promptWith(a, 'Your wake "short" (every 2s until')
    expect(told).toContain("reached its end and was removed")
    expect(await wake(a, { action: "list" })).not.toContain("short:")
    expect(
      (await admin("GET", `/v1/history?kind=wake.ended&agent=${a.id}`)).history
        .length,
    ).toBe(1)
  }, 240_000)

  test("agent.wake_mode ask: a periodic wake is set once the owner approves it; a one-time wake is free", async () => {
    const a = agents[1]!
    await admin("PATCH", "/v1/settings", {
      agents: { [a.id]: { "agent.wake_mode": "ask" } },
    })
    // it is told of the change, in a turn of its own (1.2.3)
    await settingsTold(a.id, a.oc, a.session)
    try {
      const asked = await wake(a, {
        action: "set",
        name: "gated",
        trigger: "every 3s",
        text: `Gated for ${a.id}.`,
      })
      expect(asked).toStartWith('Wake "gated" is not set yet')
      const id = /\((ask_\w+)\)/.exec(asked)![1]!
      expect(await wake(a, { action: "list" })).toContain(
        `Waiting for the owner's approval: gated (every 3s; approval ${id})`,
      )
      expect(
        await callTool(a.oc, a.session, "autocode_me", { action: "status" }),
      ).toContain("the owner approves each one first (agent.wake_mode ask)")
      expect(
        await wake(a, {
          action: "set",
          name: "once",
          trigger: "in 1h",
          text: "Once.",
        }),
      ).toStartWith('Wake "once" set')
      await admin("POST", `/v1/asks/${id}/answer`, { decision: "approve" })
      const notice = await promptWith(a, 'approval "Wake gated" approved')
      expect(notice).toContain("The wake gated is set.")
      await promptWith(a, `Gated for ${a.id}.`, 30_000)
      await wake(a, { action: "cancel", name: "gated" })
      await wake(a, { action: "cancel", name: "once" })
    } finally {
      await admin("PATCH", "/v1/settings", { agents: { [a.id]: null } })
      // and of the change back, before the next test's prompts
      await settingsTold(a.id, a.oc, a.session)
    }
  }, 240_000)

  test("a check that exits 1 skips the wake without a model call; exit 0 brings its output", async () => {
    const a = agents[0]!
    const calls = async () => (await prompts(a.node, a.session)).length
    const before = await calls()
    await wake(a, {
      action: "set",
      name: "skipper",
      trigger: "every 2s",
      text: `Should never arrive ${run}.`,
      check: "exit 1",
    })
    await until(
      async () =>
        (await admin("GET", `/v1/history?kind=wake.skipped&agent=${a.id}`))
          .history.length >= 2,
      { timeoutMs: 30_000, intervalMs: 500, what: "two skipped runs" },
    )
    await wake(a, { action: "cancel", name: "skipper" })
    // the set and cancel calls are the only model calls: none for the wake
    expect(await calls()).toBe(before + 4)
    expect(
      (await prompts(a.node, a.session)).some((p) =>
        p.includes(`Should never arrive ${run}.`),
      ),
    ).toBe(false)
    await wake(a, {
      action: "set",
      name: "checked",
      trigger: "every 2s",
      text: `Checked wake ${run}.`,
      check: `echo "work-${run}"; test -d /home`,
    })
    const prompt = await promptWith(a, `Checked wake ${run}.`, 30_000)
    expect(prompt).toContain(`work-${run}`)
    await wake(a, { action: "cancel", name: "checked" })
  })

  /*
   * 1.9.0 (the owner, 2026-12-31: "wake should run when it is scheduled
   * at"): a wake that falls due while its agent's turn runs. Its check runs
   * then, and the turn's next model request has the wake with what it said.
   */
  test("a wake that falls due during a turn: its check runs at once, and the wake reaches the model in that turn", async () => {
    const a = agents[1]!
    const fake = new FakeModel(a.node)
    const made = `/tmp/on-time-${run}`
    await fake.script(
      [
        {
          session: a.session,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                // the command itself sees that the check ran meanwhile
                command: `sleep 8; test -e ${made} && echo ran-${run}`,
              },
            },
          ],
        },
        { session: a.session, reply: "saw the wake" },
      ],
      true,
    )
    const turn = a.oc.run(a.session, `busy turn ${run}`, 90_000)
    await until(
      async () =>
        (await admin("GET", `/v1/agents/${a.id}`)).agent.status === "working",
      { timeoutMs: 15_000, intervalMs: 200, what: "the turn to start" },
    )
    await admin("PUT", `/v1/agents/${a.id}/wakes/on-time`, {
      trigger: "in 2s",
      text: `On time ${run}.`,
      check: `touch ${made}; echo "opened-${run}"`,
    })
    await turn
    const requests = (await fake.requests()).filter(
      (r) => r.session === a.session && r.kind === "primary",
    )
    const i = requests.findIndex((r) =>
      JSON.stringify(r.messages).includes(`busy turn ${run}`),
    )
    // one turn: its second model request has the command's word and the wake
    const next = JSON.stringify(requests[i + 1]?.messages ?? "")
    expect(next).toContain(`ran-${run}`)
    expect(next).toContain(`On time ${run}.`)
    expect(next).toContain(`> opened-${run}`)
    expect(next).toContain('wake \\"on-time\\", during your turn')
    const sent = (
      await admin("GET", `/v1/history?kind=injection.sent&agent=${a.id}`)
    ).history.filter((h: any) => h.data.wakes?.includes("on-time"))
    expect(sent.map((h: any) => h.data.steer)).toEqual([true])
  }, 120_000)

  test("wakes fired while paused merge into one prompt after resume", async () => {
    const a = agents[1]!
    await wake(a, {
      action: "set",
      name: "merge",
      trigger: "fire-only",
      text: `Merged ${run}.`,
    })
    await admin("POST", `/v1/agents/${a.id}/pause`)
    for (let i = 0; i < 3; i++)
      await admin("POST", `/v1/agents/${a.id}/wakes/merge/fire`)
    await Bun.sleep(1500)
    expect(
      (await prompts(a.node, a.session)).some((p) =>
        p.includes(`Merged ${run}.`),
      ),
    ).toBe(false)
    await admin("POST", `/v1/agents/${a.id}/resume`)
    const prompt = await promptWith(a, `Merged ${run}.`)
    expect(prompt.split(`Merged ${run}.`).length - 1).toBe(1)
  })
})

describe("messages", () => {
  test("an agent's message reaches another agent (on another machine when there is one)", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    const out = await callTool(from.oc, from.session, "autocode_message", {
      action: "send",
      to: to.id,
      subject: "hello",
      text: `Hello from ${from.node} ${run}.`,
    })
    expect(out).toContain(`Sent to ${to.id}`)
    const prompt = await promptWith(to, `Hello from ${from.node} ${run}.`)
    expect(prompt).toContain("[autocode] 1 message")
    expect(prompt).toContain(`from agent ${from.id}, subject "hello"`)
  })

  test("a message to the owner reaches the inbox, and the answer comes back", async () => {
    const a = agents.at(-1)!
    await callTool(a.oc, a.session, "autocode_message", {
      action: "send",
      to: "owner",
      text: `Question ${run}?`,
    })
    const item = await until(
      async () =>
        (await admin("GET", "/v1/inbox")).items.find((i: any) =>
          i.body.includes(`Question ${run}?`),
        ),
      { timeoutMs: 15_000, what: "the inbox item" },
    )
    await admin("POST", `/v1/inbox/${item.id}/answer`, {
      text: `Answer ${run}.`,
    })
    const prompt = await promptWith(a, `Answer ${run}.`)
    expect(prompt).toContain("from the owner")
  })

  /*
   * The owner, 2026-11-09: a message to an agent whose turn runs goes into
   * that turn at its next step (OpenCode's steer delivery), not after it.
   */
  test("a message sent while the recipient's turn runs reaches its model in that turn", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    const fake = new FakeModel(to.node)
    // a turn with a slow tool call, then a step that sees the steer, then
    // its end
    await fake.script(
      [
        {
          session: to.session,
          tool_calls: [{ name: "shell", arguments: { command: "sleep 6" } }],
        },
        { session: to.session, reply: "saw it" },
      ],
      true,
    )
    const turn = to.oc.run(to.session, `long turn ${run}`, 90_000)
    await until(
      async () =>
        (await admin("GET", `/v1/agents/${to.id}`)).agent.status === "working",
      { timeoutMs: 15_000, intervalMs: 200, what: "the turn to start" },
    )
    await callTool(from.oc, from.session, "autocode_message", {
      action: "send",
      to: to.id,
      text: `Steered ${run}.`,
    })
    await turn
    // one turn: its second model request already carried the message
    const requests = (await fake.requests()).filter(
      (r) => r.session === to.session && r.kind === "primary",
    )
    const i = requests.findIndex((r) =>
      JSON.stringify(r.messages).includes(`long turn ${run}`),
    )
    const later = requests.slice(i + 1)
    expect(
      later.some((r) => JSON.stringify(r.messages).includes(`Steered ${run}.`)),
    ).toBe(true)
    const m = (await admin("GET", `/v1/messages?agent=${to.id}`)).messages.find(
      (x: any) => x.preview.includes(`Steered ${run}.`),
    )
    expect(m).toMatchObject({ state: "processed", processed_via: "steer" })
  }, 120_000)

  /*
   * 1.6.5 (the owner, 2026-12-22: "implement, cut a release"). An agent's
   * `wait seconds=200` sat out its whole time while the reply was in its
   * turn already: the reply came while its model was WRITING the step that
   * then called wait, so it was steered (no wait was open), and OpenCode
   * delivers a steered prompt at the turn's next step, which the wait was
   * holding. Now such a wait ends at once.
   */
  test("a message that comes while the model writes the step that then waits is not held back by that wait", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    const fake = new FakeModel(to.node)
    // the model takes 30 s to write a step that calls wait for 90 s, then
    // a step that sees the steered message, then the turn's end
    await fake.script(
      [
        {
          session: to.session,
          delay_ms: 30_000,
          tool_calls: [
            {
              name: "autocode_message",
              arguments: { action: "wait", seconds: 90, from: from.id },
            },
          ],
        },
        { session: to.session, reply: "saw it" },
      ],
      true,
    )
    const at = Date.now()
    const turn = to.oc.run(to.session, `waiting turn ${run}`, 180_000)
    await until(
      async () =>
        (await admin("GET", `/v1/agents/${to.id}`)).agent.status === "working",
      { timeoutMs: 15_000, intervalMs: 200, what: "the turn to start" },
    )
    await callTool(from.oc, from.session, "autocode_message", {
      action: "send",
      to: to.id,
      text: `Early ${run}.`,
    })
    const m = await until(
      async () =>
        (await admin("GET", `/v1/messages?agent=${to.id}`)).messages.find(
          (x: any) =>
            x.preview.includes(`Early ${run}.`) && x.state === "processed",
        ),
      { timeoutMs: 25_000, intervalMs: 200, what: "the message to be steered" },
    )
    // it went into the turn before the wait began: no wait took it
    expect(m.processed_via).toBe("steer")
    expect(Date.now() - at).toBeLessThan(30_000)
    await turn
    // through 1.6.4 the wait sat out its 90 s first: 120 s and more
    expect(Date.now() - at).toBeLessThan(75_000)
    const requests = (await fake.requests()).filter(
      (r) => r.session === to.session && r.kind === "primary",
    )
    const i = requests.findIndex((r) =>
      JSON.stringify(r.messages).includes(`waiting turn ${run}`),
    )
    // the step after the wait: the wait's result says why it ended, and
    // the message is there
    const next = requests
      .slice(i + 1)
      .find((r) => JSON.stringify(r.messages).includes(`Early ${run}.`))
    expect(next).toBeDefined()
    expect(JSON.stringify(next!.messages)).toContain(
      "Nothing came for this wait. On its way into your turn: 1 message.",
    )
    // the plugin reported the delivery, and History says that a wait ended
    // early for it (other tests steer into this agent too: theirs ended
    // no wait)
    await until(
      async () =>
        (
          await admin(
            "GET",
            `/v1/history?kind=injection.delivered&match=${to.id}`,
          )
        ).history.find((h: any) => h.data.ended_wait === true),
      { timeoutMs: 15_000, intervalMs: 200, what: "the delivery's record" },
    )
  }, 240_000)

  test("an agent reads and waits for a message in its own turn; it is not injected again", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    await admin("POST", `/v1/agents/${to.id}/pause`)
    await callTool(from.oc, from.session, "autocode_message", {
      action: "send",
      to: to.id,
      text: `For reading ${run}.`,
    })
    // paused: nothing comes on its own; read takes it in the agent's turn
    const out = await callTool(to.oc, to.session, "autocode_message", {
      action: "read",
    })
    expect(out).toContain(`> For reading ${run}.`)
    await admin("POST", `/v1/agents/${to.id}/resume`)
    await Bun.sleep(2500)
    expect(
      (await prompts(to.node, to.session)).some(
        (p) => p.startsWith("[autocode]") && p.includes(`For reading ${run}.`),
      ),
    ).toBe(false)
  }, 120_000)

  // 1.7.0 (the owner, 2026-12-27): one turn for what is not urgent
  test("buffered messages come together, in one prompt, or along with an urgent one", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    const rules = ((await admin("GET", "/v1/settings")).rules ?? []) as any[]
    await admin("PATCH", "/v1/settings", {
      rules: [
        ...rules,
        { match: to.id, settings: { "agent.buffer_every": "20s" } },
      ],
    })
    try {
      await settingsTold(to.id, to.oc, to.session)
      const send = (text: string, more: Record<string, unknown> = {}) =>
        callTool(from.oc, from.session, "autocode_message", {
          action: "send",
          to: to.id,
          text: `${text} ${run}.`,
          ...more,
        })
      const of = async (text: string) =>
        (await prompts(to.node, to.session)).filter(
          (p) => p.startsWith("[autocode]") && p.includes(`> ${text} ${run}.`),
        )
      expect(await send("Kept one", { buffer: true })).toContain(
        "Kept as not urgent",
      )
      await send("Kept two", { buffer: true })
      await Bun.sleep(4000)
      expect(await of("Kept one")).toEqual([])
      const prompt = await promptWith(to, `> Kept one ${run}.`)
      expect(prompt).toStartWith("[autocode] 2 buffered messages\n")
      expect(prompt).toContain(`> Kept two ${run}.`)
      expect(new Set(await of("Kept two")).size).toBe(1)
      // along with one that is urgent
      await send("Kept three", { buffer: true })
      await send("Now")
      const now = await promptWith(to, `> Now ${run}.`)
      expect(now).toStartWith("[autocode] 1 message, 1 buffered message\n")
      expect(now).toContain(`> Kept three ${run}.`)
    } finally {
      await admin("PATCH", "/v1/settings", { rules })
    }
  }, 180_000)

  test("without an answer by the set time the sender is told, once; the receiver saw the time", async () => {
    const from = agents[0]!
    const to = nodes.length > 1 ? agents[2]! : agents[1]!
    const out = await callTool(from.oc, from.session, "autocode_message", {
      action: "send",
      to: to.id,
      subject: `by a set time ${run}`,
      text: `Ready? ${run}`,
      answer_by: "1m",
    })
    expect(out).toContain("Without an answer (a message with reply_to) by ")
    const id = /\((m_[0-9a-f]+)\)/.exec(out)![1]!
    // 1.8.1: the receiver reads how to answer
    expect(await promptWith(to, `> Ready? ${run}`)).toMatch(
      new RegExp(`, answer by [^:]+:\\d\\d [A-Z]+ with reply_to=${id}:`),
    )
    // and a message of its own that is no answer says so (seen live: 3 of
    // one agent's 10 answers came without reply_to)
    const plain = await callTool(to.oc, to.session, "autocode_message", {
      action: "send",
      to: from.id,
      text: `Ready. ${run}`,
    })
    expect(plain).toContain(
      `This is NOT an answer: ${from.id} waits for your answer to ${id}`,
    )
    const told = await promptWith(
      from,
      `[autocode] no answer from ${to.id}`,
      100_000,
    )
    expect(told).toContain(`by a set time ${run}`)
    // the sender sees what came instead
    expect(told).toMatch(
      new RegExp(
        `it sent you m_[0-9a-f]+ at [^ ]+ [A-Z]+ without reply_to=${id}`,
      ),
    )
  }, 200_000)
})

describe("turn status", () => {
  test("an agent is working during a turn and idle after it", async () => {
    const a = agents[0]!
    await new FakeModel(a.node).script(
      [{ session: a.session, reply: "slow", delay_ms: 4000 }],
      true,
    )
    const turn = a.oc.run(a.session, "take your time", 60_000)
    await until(
      async () =>
        (await admin("GET", `/v1/agents/${a.id}`)).agent.status === "working",
      { timeoutMs: 10_000, intervalMs: 200, what: "the agent to be working" },
    )
    await turn
    await until(
      async () =>
        (await admin("GET", `/v1/agents/${a.id}`)).agent.status === "idle",
      { timeoutMs: 15_000, intervalMs: 200, what: "the agent to be idle" },
    )
  })
})
