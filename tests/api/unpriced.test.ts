/*
 * A model without a price is told of (spec, Costs That No Cap Sees; 1.6.10;
 * the owner, 2026-12-24: "yes" to an alert once a day for each model whose
 * calls use tokens and have no price). OpenCode counts such a call as $0, so
 * no cap and no run_usd sees it: three gaps of this kind in two weeks were
 * found by people, after days. The plugin is played over its channel.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { normalizeSetting, SETTINGS } from "@autocode/shared"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  settingsRead,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

let t: TestServer
const HOST = "mac:1"
const OTHER = "box:1"
const DAY = 86_400_000

const owner = async (method: string, path: string, body?: unknown) => {
  const res = await call(t.url, t.admin, method, path, body)
  if (method === "PATCH" && path === "/v1/settings") settingsRead(t)
  return res
}
const alerts = async () =>
  (await owner("GET", "/v1/inbox")).body.items
    .filter((i: any) => i.kind === "alert")
    .map((i: any) => ({ title: i.title, body: i.body, id: i.id }))
const titles = async () => (await alerts()).map((a: any) => a.title)

let steps = 0
const step = (tokens: number, more: Record<string, unknown> = {}) => ({
  type: "cost",
  session: "ses_a",
  usd: 0,
  context: 100_000,
  model: "cursor/gpt-6.3-astra",
  model_name: "GPT-6.3 Astra",
  step: `st_${++steps}`,
  tokens: { input: 0, output: 1000, read: tokens - 1000, write: 0 },
  ...more,
})
const DEFAULT =
  "ollama/*, lmstudio/*, llama.cpp/*, vllm/*, opencode/*-free, *:free"
const TITLE =
  "GPT-6.3 Astra (cursor/gpt-6.3-astra): its calls count as $0 on mac"

beforeEach(async () => {
  steps = 0
  t = await testServer()
  await owner("PATCH", "/v1/settings", {
    server: { "server.timezone": "UTC", "agent.min_interval": "1s" },
  })
  await hello(t, HOST)
  await hello(t, OTHER)
  await registered(t, HOST, "ses_a", "team:a")
  await registered(t, OTHER, "ses_b", "team:b")
  for (const h of [HOST, OTHER])
    for (const i of await instructions(t, h)) await ack(t, h, i.id)
})
afterEach(() => t.stop())

describe("a model whose calls have tokens and no price", () => {
  test("the owner is told as its day's tokens pass 1,000,000, once that day; the next day again, in place of the alert before", async () => {
    await report(t, HOST, [step(400_000), step(599_000)])
    expect(await alerts()).toEqual([])
    await report(t, HOST, [step(1000)])
    const [first, ...rest] = await alerts()
    expect(rest).toEqual([])
    expect(first.title).toBe(TITLE)
    expect(first.body).toBe(
      "Today 3 calls with 1.0 million tokens, for team:a. OpenCode has no " +
        "price for this model on mac. No daily cap and no run cap sees these " +
        "calls, whatever the provider charges. Set the price in the OpenCode " +
        "config on mac (the model's `cost`, in dollars per million tokens). " +
        "If the model is free, or paid by a plan, add it to " +
        "server.free_models on the Settings tab, or with " +
        `\`autocode settings set server.free_models "${DEFAULT}, ` +
        'cursor/gpt-6.3-astra"`. You are told once a day while it goes on.',
    )
    // no other one that day, also when the owner has closed this one
    await report(t, HOST, [step(3_000_000)])
    expect(await titles()).toEqual([TITLE])
    await owner("POST", `/v1/inbox/${first.id}/close`)
    await report(t, HOST, [step(3_000_000)])
    expect(await titles()).toEqual([])

    t.clock.advance(DAY)
    await report(t, HOST, [step(2_000_000)])
    const [second] = await alerts()
    expect(second.title).toBe(TITLE)
    expect(second.body).toStartWith("Today 1 call with 2.0 million tokens,")
    // the day after, this one still open: one in its place
    t.clock.advance(DAY)
    await report(t, HOST, [step(2_000_000)])
    const now = await alerts()
    expect(now.map((a: any) => a.title)).toEqual([TITLE])
    expect(now[0].id).not.toBe(second.id)
  })

  test("a restart of the server tells nothing twice", async () => {
    await report(t, HOST, [step(2_000_000)])
    expect(await titles()).toEqual([TITLE])
    await t.server.stop()
    const again = await testServer({ dataDir: t.dataDir, clock: t.clock })
    t = again
    await hello(t, HOST)
    await report(t, HOST, [step(2_000_000)])
    expect(await titles()).toEqual([TITLE])
  })

  test("each machine has prices of its own: the alert names the one without, and a price there says nothing for another", async () => {
    await report(t, OTHER, [
      step(5_000_000, { session: "ses_b", usd: 1.5 }),
      step(5_000_000, { session: "ses_b", usd: 1.5 }),
    ])
    expect(await alerts()).toEqual([])
    await report(t, HOST, [step(2_000_000)])
    expect(await titles()).toEqual([TITLE])
    await report(t, OTHER, [step(2_000_000, { session: "ses_b" })])
    expect((await titles()).sort()).toEqual([
      TITLE.replace(" on mac", " on box"),
      TITLE,
    ])
  })

  /*
   * The review: two folders of one machine can have OpenCode configs of
   * their own, only one of them with the price. A step with a price closed
   * the alert and began the count anew: 500 steps without one, 50 million
   * tokens, and nobody was told.
   */
  test("steps with a price between those without one hide nothing, and close no alert", async () => {
    for (let i = 0; i < 12; i++) {
      t.clock.advance(60_000)
      await report(t, HOST, [
        step(100_000),
        step(5000, { usd: 0.4 }),
        step(5000, { usd: 0.4 }),
      ])
    }
    expect(await titles()).toEqual([TITLE])
    expect((await alerts())[0].body).toStartWith("Today 10 calls with 1.0 ")
  })

  /*
   * The second review: with an hour in place of the day, the alert of a
   * folder that works at night was gone before anybody saw it, closed in the
   * morning by the steps of another folder that has the price.
   */
  test("a step with a price closes the alert once a day has passed without one at $0", async () => {
    await report(t, HOST, [step(2_000_000)])
    expect(await titles()).toEqual([TITLE])
    t.clock.advance(DAY - 1000)
    await report(t, HOST, [step(2_000_000, { usd: 0.4 })])
    expect(await titles()).toEqual([TITLE])
    t.clock.advance(1000)
    await report(t, HOST, [step(2_000_000, { usd: 0.4 })])
    expect(await alerts()).toEqual([])
    const why = (await owner("GET", "/v1/history?kind=inbox.closed")).body
      .history[0].data.why
    expect(why).toBe("its calls have a price now")
    // at $0 again: told of again
    await report(t, HOST, [step(900_000)])
    expect(await alerts()).toEqual([])
    await report(t, HOST, [step(200_000)])
    expect(await titles()).toEqual([TITLE])
  })

  // OpenCode takes a provider's own word on what a call cost before its
  // list of prices, a $0 too (2.4.5; the review).
  test("a model that has a price, whose provider says that each call cost $0: told in other words", async () => {
    const rates = { input: 5, output: 25, read: 0.5, write: 6.25 }
    await report(t, HOST, [step(2_000_000, { rates })])
    const [only] = await alerts()
    expect(only.title).toBe(TITLE)
    expect(only.body).toStartWith(
      "Today 1 call with 2.0 million tokens, for team:a. OpenCode has a " +
        "price for this model on mac, but the provider said that the calls " +
        "cost $0, and OpenCode takes its word. No daily cap and no run cap " +
        "sees these calls, whatever the provider charges. See what the " +
        "provider says of them in your account there. If the model is free,",
    )
  })

  test("a step counts once, and only with tokens and a named model", async () => {
    const one = step(900_000)
    await report(t, HOST, [one, one, one])
    await report(t, HOST, [
      step(900_000, { model: undefined, model_name: undefined }),
      step(900_000, { tokens: undefined }),
      step(900_000, { tokens: { input: 0, output: 0, read: 0, write: 0 } }),
      step(900_000, { model: "x".repeat(400) }),
      step(900_000, { model: 7 }),
    ])
    expect(await alerts()).toEqual([])
    await report(t, HOST, [step(100_000)])
    expect(await titles()).toEqual([TITLE])
  })

  test("Subagents' steps count, and runs' for the one they count for; the three with the most tokens are named", async () => {
    await owner("PUT", "/v1/jobs/mail", {
      host: HOST,
      model: "cursor/gpt-6.3-astra",
      prompt: "Go.",
      trigger: "fire-only",
      to: "owner",
    })
    await owner("POST", "/v1/jobs/mail/run")
    for (let i = 0; i < 2; i++) {
      t.server.tick()
      for (const i of await instructions(t, HOST))
        await ack(t, HOST, i.id, i.type === "spawn" ? { session: "ses_r" } : {})
    }
    for (const [n, id] of ["c", "d", "e"].entries()) {
      await registered(t, HOST, `ses_${id}`, `team:${id}`)
      await report(t, HOST, [step(1000 * (n + 1), { session: `ses_${id}` })])
    }
    await report(t, HOST, [
      step(300_000, { sub: "ses_sub" }),
      step(700_000, { session: "ses_r" }),
    ])
    const [only] = await alerts()
    expect(only.body).toStartWith(
      "Today 5 calls with 1.0 million tokens, for the job mail, team:a, " +
        "team:e and 2 more.",
    )
  })
})

describe("server.free_models", () => {
  const free = (value: unknown) =>
    owner("PATCH", "/v1/settings", { server: { "server.free_models": value } })

  test("a model that is free on purpose is told of to nobody: a local one by default, and what the owner adds", async () => {
    expect(normalizeSetting("server.free_models", DEFAULT)).toBe(DEFAULT)
    expect(SETTINGS["server.free_models"]!.default).toBe(DEFAULT)
    await report(t, HOST, [
      step(5_000_000, { model: "ollama/qwen4-unbound:512k" }),
      step(5_000_000, { model: "or/meta/llama-5:free" }),
      step(5_000_000, { model: "opencode/flint-v1.1-free" }),
    ])
    expect(await alerts()).toEqual([])
    expect((await free("ollama/*,cursor/*")).status).toBe(200)
    await report(t, HOST, [step(5_000_000)])
    expect(await alerts()).toEqual([])
    // it is not in the list any more
    await report(t, HOST, [step(5_000_000, { model: "or/meta/llama-5:free" })])
    expect((await titles()).length).toBe(1)
  })

  test("a model that is added while its alert is open: the alert closes at its next step", async () => {
    await report(t, HOST, [step(2_000_000)])
    expect(await titles()).toEqual([TITLE])
    await free("cursor/*")
    await report(t, HOST, [step(1000)])
    expect(await alerts()).toEqual([])
  })

  // (a model's name in ollama may be anything)
  test("the command that the alert gives is taken, whatever the model is called", async () => {
    const model = "local/my model, v=2"
    await report(t, HOST, [step(2_000_000, { model, model_name: undefined })])
    const [only] = await alerts()
    const list = /server\.free_models "([^"]+)"`/.exec(only.body)?.[1]
    expect(list).toBe(`${DEFAULT}, local/my*model**v*2`)
    expect((await free(list)).status).toBe(200)
    await report(t, HOST, [step(1000, { model })])
    expect(await alerts()).toEqual([])
  })

  test("a comma list of patterns, or none; anything else is refused", async () => {
    for (const [given, kept] of [
      [" ollama/* ,or/x:free,, ", "ollama/*, or/x:free"],
      ["none", "none"],
      [
        "claude-agent/claude-fable-5-2[1m]",
        "claude-agent/claude-fable-5-2[1m]",
      ],
    ]) {
      const res = await free(given)
      expect(res.status, String(given)).toBe(200)
      expect(
        (await owner("GET", "/v1/settings")).body.server["server.free_models"],
      ).toBe(kept)
    }
    // none: every model without a price is told of
    await free("none")
    await report(t, HOST, [step(5_000_000, { model: "ollama/x" })])
    expect((await titles()).length).toBe(1)
    for (const bad of ["", " , ", "a b", "x=1", 7, "y".repeat(3000)]) {
      const res = await free(bad)
      expect(res.status, String(bad)).toBe(400)
    }
  })
})

test("an agent that is renamed keeps its steps under its new ID; the days go with the costs' days", async () => {
  await report(t, HOST, [step(600_000)])
  const moved = await owner("POST", "/v1/agents/team:a/rename", {
    id: "team:z",
  })
  expect(moved.status).toBe(200)
  await report(t, HOST, [step(600_000)])
  expect((await alerts())[0].body).toContain("tokens, for team:z.")
  const rows = () =>
    (t.server.db.query("SELECT count(*) AS n FROM unpriced").get() as any).n
  expect(rows()).toBe(1)
  t.clock.advance(40 * DAY)
  t.server.maintenance()
  expect(rows()).toBe(0)
})
