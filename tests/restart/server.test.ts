/*
 * Restarts: the server restarted on its persistent volume, and an OpenCode
 * machine restarted, also under a running turn, which is then resumed (tier
 * 0e).
 */
import { expect, test } from "bun:test"
import {
  admin,
  agentStatus,
  callTool,
  hostOf,
  hostSeenAfter,
  readySession,
} from "../helpers/autocode.ts"
import { containerName, docker } from "../helpers/docker.ts"
import { autocodeUrl, nodes } from "../helpers/env.ts"
import { FakeModel, toolResults } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { fetchJson, until } from "../helpers/wait.ts"

const node = nodes[0]!
const id = `restart:${crypto.randomUUID().slice(0, 6)}:lead`

test("an agent stays registered across a server restart, and its machine reconnects", async () => {
  const oc = new OpenCode(node)
  const s = await readySession(oc)
  expect(
    await callTool(oc, s.id, "autocode_me", {
      action: "register",
      id,
      description: "survivor",
    }),
  ).toContain("Registered")
  const before = await hostOf(node)

  expect(
    (await docker(["restart", "--time=2", containerName("server")])).code,
  ).toBe(0)
  const restarted = Date.now()
  await until(() => fetchJson(`${autocodeUrl}/v1/info`, { timeoutMs: 2000 }), {
    timeoutMs: 30_000,
    what: "the server",
  })

  const agent = (await admin("GET", `/v1/agents/${id}`)).agent
  expect(agent).toMatchObject({ id, description: "survivor", session: s.id })
  const after = await hostSeenAfter(node, restarted)
  expect(after.id).toBe(before.id)
  expect(after.instance).toBe(before.instance)
  await agentStatus(id, "idle", 30_000)
  expect(
    await callTool(oc, s.id, "autocode_me", { action: "status" }),
  ).toContain(`Registered as ${id}: survivor.`)
})

test("while the server is down, sessions' shells run at once, without a token, and the plugin reconnects after", async () => {
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  await hostOf(node)
  expect(
    (await docker(["stop", "--time=2", containerName("server")])).code,
  ).toBe(0)
  try {
    for (let round = 0; round < 2; round++) {
      const s = await readySession(oc)
      await fake.script(
        [
          {
            session: s.id,
            tool_calls: [
              {
                name: "shell",
                arguments: { command: 'echo "token=[$AUTOCODE_TOKEN]"' },
              },
            ],
          },
          { session: s.id, reply: "done" },
        ],
        true,
      )
      await oc.run(s.id, "a shell while the server is down")
      const reqs = (await fake.requests()).filter(
        (r) => r.session === s.id && r.kind === "primary",
      )
      expect(toolResults(reqs, s.id).join("")).toContain("token=[]")
      // The shell started without waiting on the unreachable server.
      const gap = Date.parse(reqs[1]!.at) - Date.parse(reqs[0]!.at)
      expect(gap).toBeLessThan(1500)
    }
  } finally {
    expect((await docker(["start", containerName("server")])).code).toBe(0)
  }
  const restarted = Date.now()
  await until(() => fetchJson(`${autocodeUrl}/v1/info`, { timeoutMs: 2000 }), {
    timeoutMs: 30_000,
    what: "the server",
  })
  await hostSeenAfter(node, restarted)
})

test("while the server hangs without answering, a new session's shell still starts within seconds, without a token", async () => {
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  await hostOf(node)
  const s = await readySession(oc)
  // A paused container keeps its connections open and answers nothing: the
  // plugin's channel still looks connected.
  expect((await docker(["pause", containerName("server")])).code).toBe(0)
  try {
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [
            {
              name: "shell",
              arguments: { command: 'echo "token=[$AUTOCODE_TOKEN]"' },
            },
          ],
        },
        { session: s.id, reply: "done" },
      ],
      true,
    )
    await oc.run(s.id, "a shell while the server hangs")
    const reqs = (await fake.requests()).filter(
      (r) => r.session === s.id && r.kind === "primary",
    )
    expect(toolResults(reqs, s.id).join("")).toContain("token=[]")
    // The token request gave up after its 3 s limit; the shell did not wait on
    // the server beyond that.
    const gap = Date.parse(reqs[1]!.at) - Date.parse(reqs[0]!.at)
    expect(gap).toBeLessThan(6000)
  } finally {
    expect((await docker(["unpause", containerName("server")])).code).toBe(0)
  }
  const resumed = Date.now()
  await hostSeenAfter(node, resumed)
})

test("an OpenCode restart keeps the same host and the agent's session", async () => {
  const before = await hostOf(node)
  expect(
    (await docker(["restart", "--time=3", containerName(node)])).code,
  ).toBe(0)
  const restarted = Date.now()
  await until(() => new OpenCode(node).info().catch(() => undefined), {
    timeoutMs: 60_000,
    what: "OpenCode to answer",
  })
  await new OpenCode(node).loadLocation()
  const after = await hostSeenAfter(node, restarted)
  expect(after.id).toBe(before.id)
  expect(after.instance).not.toBe(before.instance)
  const agent = await agentStatus(id, "idle", 30_000)
  const oc = new OpenCode(node)
  expect(
    await callTool(oc, agent.session, "autocode_me", { action: "status" }),
  ).toContain(`Registered as ${id}`)
})

/*
 * Tier 0e: a turn cut by OpenCode going away is resumed when it is back.
 * Two can do that (1.4.3; the owner picked it from the open points,
 * 2026-12-05): OpenCode itself and Autocode's resume prompt. One of them
 * acts on a session, never both: a turn that was resumed twice would do
 * its work twice. OpenCode goes on with a cut turn only as the background
 * service (`opencode serve --service`; tests/power has that one, on a
 * whole machine); the machines of this suite run a plain `opencode serve`,
 * which never does, however it went away and wherever the turn was: here
 * Autocode's prompt resumes the turn, once.
 */
const RESUMES = [
  "[autocode] resume",
  "The server restarted while you were working",
]
const count = (text: string, part: string) => text.split(part).length - 1

// How OpenCode goes away under the turn: each is a list of docker commands.
const WAYS: Record<string, string[][]> = {
  // told to stop, killed a second later
  "restarted (a second to stop)": [["restart", "--time=1"]],
  // told to stop, with the time to do it
  "restarted (20 s to stop)": [["restart", "--time=20"]],
  // killed outright
  killed: [["kill", "--signal=KILL"], ["start"]],
}
// Where the turn is when OpenCode goes: what the model answers, and how
// many requests of the turn it got by then.
const shell = (command: string) => ({
  tool_calls: [{ name: "shell", arguments: { command } }],
})
const PLACES: Record<string, { steps: any[]; asked: number }> = {
  "at its first step": { steps: [{ hang: true }], asked: 1 },
  "after a step": { steps: [shell("echo one"), { hang: true }], asked: 2 },
  "inside a command": { steps: [shell("sleep 300")], asked: 1 },
}

async function resumedOnce(way: string, place: string) {
  const agent = await agentStatus(id, "idle", 60_000)
  const fake = new FakeModel(node)
  const mine = async (since: number) =>
    (await fake.requests()).filter(
      (r: any) =>
        r.session === agent.session &&
        r.kind === "primary" &&
        Date.parse(r.at) > since,
    )
  const said = (r: any) => JSON.stringify(r.messages)
  // the turn hangs where it is; OpenCode goes away under it
  const began = Date.now()
  await fake.script(
    PLACES[place]!.steps.map((s) => ({ session: agent.session, ...s })),
    true,
  )
  const oc = new OpenCode(node)
  await oc.prompt(agent.session, "a long turn")
  await agentStatus(id, "working", 30_000)
  const before = await until(
    async () => {
      const got = await mine(began)
      return got.length >= PLACES[place]!.asked ? got : undefined
    },
    { timeoutMs: 60_000, intervalMs: 500, what: "the turn to get there" },
  )
  // a command has started by then
  await Bun.sleep(2000)
  // the lines of earlier turns stay in the conversation: counted from here
  const base = RESUMES.map((line) => count(said(before.at(-1)), line))
  const restarted = Date.now()
  for (const command of WAYS[way]!)
    expect((await docker([...command, containerName(node)])).code).toBe(0)
  await until(() => new OpenCode(node).info().catch(() => undefined), {
    timeoutMs: 60_000,
    what: "OpenCode to answer",
  })
  await new OpenCode(node).loadLocation()
  const after = () => mine(restarted)
  // the model is asked again, with a line that says the turn goes on
  const again = await until(
    async () =>
      (await after()).find((r: any) =>
        RESUMES.some((line) => said(r).includes(line)),
      ),
    { timeoutMs: 120_000, intervalMs: 1000, what: "the turn to be resumed" },
  )
  // the turn's own prompt is still in what the model is sent
  expect(said(again)).toContain("a long turn")
  // that turn ends; then long enough for a second prompt to come: the
  // resume prompt's wait (5 s), the server's tick and the plugin's poll
  await until(
    async () => {
      const now = (await admin("GET", `/v1/agents/${id}`)).agent
      return now?.status === "idle" &&
        Date.parse(now.idle_since) > Date.parse(again.at)
        ? now
        : undefined
    },
    { timeoutMs: 120_000, intervalMs: 500, what: "the resumed turn to end" },
  )
  await Bun.sleep(15_000)
  await agentStatus(id, "idle", 60_000)
  const all = await after()
  // the newest request has the whole conversation: one line in it, of one
  // of the two kinds
  const whole = said(all.at(-1))
  const lines = RESUMES.map((line, i) => count(whole, line) - base[i]!)
  expect(lines[0]! + lines[1]!, JSON.stringify(lines)).toBe(1)
  // and the model was asked once since
  expect(all.length).toBe(1)
  const history = async (kind: string) =>
    (
      await admin(
        "GET",
        `/v1/history?kind=${kind}&agent=${encodeURIComponent(id)}`,
      )
    ).history.filter((h: any) => Date.parse(h.at) > restarted)
  const [cut, resumed, uncut] = [
    await history("turn.cut"),
    await history("turn.resumed"),
    await history("turn.uncut"),
  ]
  console.log(
    `${way}, ${place}: by ${lines[0] ? "Autocode" : "OpenCode"}: turn.cut ` +
      `${cut.length}, turn.resumed ${resumed.length}, turn.uncut ` +
      `${uncut.length}`,
  )
  if (lines[0]) {
    // Autocode's prompt: it found the cut, and nothing went on by itself
    expect(said(again)).toContain("Your last turn was cut off")
    expect(cut.length).toBe(1)
    expect(resumed.length).toBe(1)
    expect(uncut.length).toBe(0)
  } else {
    // OpenCode's own: a cut that Autocode found was taken back, before its
    // resume prompt went or when the plugin did not type it
    expect(uncut.length).toBe(cut.length)
    expect(resumed.length).toBeLessThanOrEqual(cut.length)
  }
}

// Three of the nine pairs (all nine were run once, with the same result).
for (const [way, place] of [
  ["restarted (a second to stop)", "at its first step"],
  ["restarted (20 s to stop)", "inside a command"],
  ["killed", "after a step"],
] as const)
  test(`a turn cut ${place} by an OpenCode that was ${way} is resumed once: by OpenCode itself or by Autocode's resume prompt, not by both`, async () => {
    await resumedOnce(way, place)
  }, 300_000)

/*
 * 1.6.13 (the owner, 2026-12-26: "yes", to "A run then stays open while a
 * command of its own still runs, and goes on when the command ends"). A
 * restart of OpenCode ends that command, and OpenCode never says so
 * (measured with 2.4.5): Autocode tells the run.
 */
test("a run that waits for a command of its own when OpenCode restarts is told that the command is gone, and goes on", async () => {
  const run = crypto.randomUUID().slice(0, 6)
  const name = `restart-waits-${run}`
  const fake = new FakeModel(node)
  await new OpenCode(node).loadLocation()
  await admin("PUT", `/v1/jobs/${name}`, {
    host: (await hostOf(node)).id,
    model: "fake/main",
    prompt: `Test ${run}.`,
    trigger: "fire-only",
    to: "owner",
  })
  const of = async () =>
    (await admin("GET", `/v1/runs?job=${name}`)).runs[0] as any
  const ends = async (id: string) =>
    (
      await admin(
        "GET",
        `/v1/history?kind=turn.ended&match=${encodeURIComponent(id)}`,
      )
    ).history.map((h: any) => h.data)
  try {
    await fake.script(
      [
        {
          match: "every command that you still had in the background ended",
          reply: `done without it ${run}`,
        },
        { match: "moved to the background", reply: `I wait ${run}` },
        {
          match: `Test ${run}.`,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: "sleep 600",
                description: "w",
                background: true,
              },
            },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    await until(
      async () => {
        const r = await of()
        return r?.state === "running" && (await ends(r.id)).length
          ? r
          : undefined
      },
      { timeoutMs: 60_000, intervalMs: 250, what: "the run to wait" },
    )
    const { id } = await of()
    expect(await ends(id)).toEqual([{ outcome: "succeeded", commands: 1 }])
    expect(
      (await docker(["restart", "--time=3", containerName(node)])).code,
    ).toBe(0)
    await until(() => new OpenCode(node).info().catch(() => undefined), {
      timeoutMs: 60_000,
      what: "OpenCode to answer",
    })
    await new OpenCode(node).loadLocation()
    const done = await until(
      async () => {
        const r = await of()
        return r.state !== "running" ? r : undefined
      },
      { timeoutMs: 60_000, intervalMs: 500, what: "the run to end" },
    )
    expect(done).toMatchObject({
      state: "succeeded",
      result: `done without it ${run}`,
    })
    const cut = (
      await admin(
        "GET",
        `/v1/history?kind=turn.cut&match=${encodeURIComponent(id)}`,
      )
    ).history.map((h: any) => h.data)
    expect(cut).toEqual([{ commands: 1 }])
  } finally {
    await admin("DELETE", `/v1/jobs/${name}`).catch(() => {})
  }
}, 200_000)
