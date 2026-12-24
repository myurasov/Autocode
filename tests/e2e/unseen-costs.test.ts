/*
 * The costs that no cap sees (1.6.10; the owner, 2026-12-24: "yes" to two
 * alerts), with a real OpenCode: a model that its config gives no price, and
 * a call that breaks off in the middle of its answer and starts again, three
 * times in a row, in a job's run that an agent started. And one that no cap
 * saw before: the call of a turn that was stopped while its tool ran.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  admin,
  callTool,
  hostOf,
  readySession,
  settingsTold,
} from "../helpers/autocode.ts"
import { dockerExec } from "../helpers/docker.ts"
import { nodes } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const node = nodes.at(-1)!
const oc = new OpenCode(node)
const run = crypto.randomUUID().slice(0, 6)
const enc = encodeURIComponent
const id = `e2e:${run}:unseen`
const job = `e2e-${run}-breaks`
// (a job of its own: one with one run at a time starts one a minute)
const held = `e2e-${run}-held`
let session: string

const alert = async (title: string) =>
  ((await admin("GET", "/v1/inbox")).items as any[]).find(
    (i) => i.kind === "alert" && i.title === title,
  )

beforeAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  session = (await readySession(oc)).id
  await callTool(oc, session, "autocode_me", { action: "register", id })
})

afterAll(async () => {
  await admin("DELETE", `/v1/agents/${enc(id)}`).catch(() => {})
  for (const name of [job, held])
    await admin("DELETE", `/v1/jobs/${enc(name)}`).catch(() => {})
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": null },
  })
})

test("a model without a price in OpenCode's config: the owner is told once its calls of the day pass 1,000,000 tokens", async () => {
  const own = `${id}:free`
  const s = await oc.createSession({
    model: { providerID: "fake", id: "unpriced" },
  })
  const title =
    "Fake without a price (fake/unpriced): its calls count as $0 on " +
    (await hostOf(node)).machine
  await callTool(oc, s.id, "autocode_me", { action: "register", id: own })
  await settingsTold(own, oc, s.id)
  try {
    const usage = { prompt_tokens: 300_000, completion_tokens: 10 }
    const fake = new FakeModel(node)
    for (let i = 1; i <= 3; i++) {
      await fake.script([{ session: s.id, reply: `call ${i}`, usage }], true)
      await oc.run(s.id, `call ${i}`)
    }
    await Bun.sleep(1000)
    expect(await alert(title)).toBeUndefined()
    await fake.script([{ session: s.id, reply: "call 4", usage }], true)
    await oc.run(s.id, "call 4")
    const told = await until(() => alert(title), {
      timeoutMs: 20_000,
      intervalMs: 300,
      what: "the alert",
    })
    expect(told.body).toContain(`with 1.2 million tokens, for ${own}.`)
    // OpenCode has no price for it, and nobody said that it cost $0
    expect(told.body).toContain("OpenCode has no price for this model on ")
  } finally {
    await admin("DELETE", `/v1/agents/${enc(own)}`).catch(() => {})
  }
}, 180_000)

test("a run's call that breaks off in the middle of its answer three times in a row: the owner and the agent that started the run are told while OpenCode goes on trying", async () => {
  await admin("PUT", `/v1/jobs/${job}`, {
    host: (await hostOf(node)).id,
    model: "fake/main",
    prompt: `Break off ${run}.`,
    trigger: "fire-only",
  })
  const cut = { match: `Break off ${run}.`, cut: true as const, reply: "half" }
  await new FakeModel(node).script(
    [cut, cut, cut, { match: `Break off ${run}.`, reply: `whole ${run}` }],
    true,
  )
  const said = await callTool(oc, session, "autocode_me", {
    action: "run",
    job,
  })
  const started = /Started run (\S+);/.exec(said)?.[1] ?? said
  const title = `Job ${job}: its calls to Fake main (fake/main) fail and start again`
  const told = await until(() => alert(title), {
    timeoutMs: 90_000,
    intervalMs: 300,
    what: "the alert",
  })
  expect(told.body).toContain(
    `In the run ${started}, 3 calls in a row failed after they had begun to ` +
      "answer",
  )
  // the fourth went through: the run ends well, with its answer
  const done = await until(
    async () => {
      const r = (await admin("GET", `/v1/runs/${enc(started)}`)).run
      return r.state === "running" ? undefined : r
    },
    { timeoutMs: 90_000, intervalMs: 500, what: "the run to end" },
  )
  expect(done).toMatchObject({ state: "succeeded", result: `whole ${run}` })
  const list = (await admin("GET", `/v1/messages?agent=${enc(id)}`))
    .messages as any[]
  expect(list.map((m) => m.subject)).toContain(
    `the calls of run ${started} fail and start again`,
  )
  const history = (await admin("GET", "/v1/history?kind=call.failing"))
    .history as any[]
  expect(history.filter((h) => h.agent === started).length).toBe(1)
}, 240_000)

/*
 * The review of 1.6.10: when the call was over and the turn was stopped
 * while the tool ran that the call had asked for, OpenCode says that the
 * step failed, with its cost ($0.10 here), and Autocode did not hear it.
 */
describe("a turn that is stopped while its tool runs", () => {
  const COST = 0.10002
  // a call with that cost, whose shell says that it runs and would go on (it
  // fits the model's window: costs.test.ts looks at one that does not)
  const holds = (file: string) => ({
    usage: { prompt_tokens: 100_000, completion_tokens: 10 },
    tool_calls: [
      {
        name: "shell",
        arguments: { command: `touch ${file}; sleep 60`, description: "hold" },
      },
    ],
  })
  const works = (file: string) =>
    until(
      async () => (await dockerExec(node, ["test", "-e", file])).code === 0,
      {
        timeoutMs: 60_000,
        intervalMs: 300,
        what: `the shell of ${file}`,
      },
    )

  test("an agent's: the call before it counts, once", async () => {
    const own = `${id}:stopped`
    const file = `/tmp/unseen-${run}-agent`
    const s = await readySession(oc)
    await callTool(oc, s.id, "autocode_me", { action: "register", id: own })
    const spent = async () =>
      (await admin("GET", `/v1/costs/${enc(own)}`)).cost.today_usd as number
    try {
      const before = await spent()
      await new FakeModel(node).script(
        [{ session: s.id, ...holds(file) }],
        true,
      )
      await oc.prompt(s.id, `Hold on ${run}.`)
      await works(file)
      await oc.api("POST", `/api/session/${s.id}/interrupt`)
      await until(async () => (await spent()) > before + COST - 0.001, {
        timeoutMs: 20_000,
        intervalMs: 300,
        what: "the stopped turn's cost",
      })
      // (a session title's request costs a little more)
      await Bun.sleep(3000)
      expect(await spent()).toBeLessThan(before + COST + 0.01)
    } finally {
      await admin("DELETE", `/v1/agents/${enc(own)}`).catch(() => {})
    }
  }, 120_000)

  test("a run's that is cancelled: its cost has the call", async () => {
    const file = `/tmp/unseen-${run}-run`
    await admin("PUT", `/v1/jobs/${held}`, {
      host: (await hostOf(node)).id,
      model: "fake/main",
      prompt: `Hold the run ${run}.`,
      trigger: "fire-only",
    })
    await new FakeModel(node).script(
      [{ match: `Hold the run ${run}.`, ...holds(file) }],
      true,
    )
    const said = await callTool(oc, session, "autocode_me", {
      action: "run",
      job: held,
    })
    expect(said).toContain("Started run ")
    const started = /Started run (\S+);/.exec(said)![1]!
    await works(file)
    await callTool(oc, session, "autocode_me", {
      action: "cancel",
      id: started,
      text: "not needed",
    })
    const recorded = async () =>
      (await admin("GET", `/v1/runs/${enc(started)}`)).run
    const over = await until(
      async () => {
        const r = await recorded()
        return r.cost > COST - 0.001 ? r : undefined
      },
      { timeoutMs: 20_000, intervalMs: 300, what: "the cancelled run's cost" },
    )
    expect(over.state).toBe("cancelled")
    await Bun.sleep(3000)
    expect((await recorded()).cost).toBeLessThan(COST + 0.01)
  }, 180_000)
})
