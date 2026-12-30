/*
 * `autocode fallback defaults [--yes]` (1.5.0; the owner, 2026-12-12: "i
 * want sensible defaults that autocode cli can configure on request for
 * the user from whats currently in oc config"): the command asks the
 * agents' machines for the models that OpenCode offers there, proposes a
 * row for each model in use that has none, prints the proposal, and writes
 * it on a yes. Run as a process against an in-process server, with the
 * machines' plugins played over their channels.
 */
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
import { until } from "../helpers/wait.ts"

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
let t: TestServer
let home: string

const GW = "gw/claude-opus-5-5"
const DIRECT = "direct/claude-opus-5-5"
// what OpenCode offers on each machine
const LISTS: Record<string, unknown[]> = {
  "one:1": [
    { id: GW, name: "Claude Opus 5.5", efforts: ["low", "high"] },
    { id: DIRECT, name: "Claude Opus 5.5", efforts: ["low", "high"] },
    { id: "gw/gpt-5.5", name: null, efforts: [] },
    { id: "gw/gpt-5.4", name: null, efforts: [] },
  ],
  "two:1": [{ id: "local/qwen3-coder", name: null, efforts: [] }],
}

const step = (session: string, model: string) => ({
  type: "cost",
  session,
  usd: 0.01,
  context: 1000,
  model,
  step: `st_${session}`,
})

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-defaults-"))
  // two agents on one machine, one on another, one on a machine that is
  // gone
  await hello(t, "one:1")
  await registered(t, "one:1", "ses_a", "team:a")
  await registered(t, "one:1", "ses_b", "team:b")
  await hello(t, "two:1")
  await registered(t, "two:1", "ses_c", "team:c")
  await hello(t, "three:1")
  await registered(t, "three:1", "ses_d", "team:d")
  await report(t, "one:1", [step("ses_a", GW), step("ses_b", "gw/gpt-5.5")])
  await report(t, "two:1", [step("ses_c", "local/qwen3-coder")])
  await report(t, "three:1", [step("ses_d", "far/sonnet-5-5")])
  for (const host of ["one:1", "two:1", "three:1"])
    for (const i of await instructions(t, host)) await ack(t, host, i.id)
  // the third machine is gone: its agent is offline; the two others are
  // connected again
  t.clock.advance(5000)
  t.server.maintenance()
  await hello(t, "one:1")
  await hello(t, "two:1")
})

afterAll(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})

/*
 * The command with the machines' plugins played: each `models`
 * instruction is answered with its machine's list while the command runs.
 */
async function cli(args: string[]) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: t.admin,
      TZ: "UTC",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => proc.kill(), 30_000)
  let ended = false
  const asked: string[] = []
  const play = (async () => {
    while (!ended) {
      for (const host of Object.keys(LISTS))
        for (const i of await instructions(t, host))
          if ((i as any).type === "models") {
            asked.push(host)
            await ack(t, host, (i as any).id, {
              models: LISTS[host],
              model: null,
              effort: null,
            })
          }
      await Bun.sleep(25)
    }
  })()
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  ended = true
  await play
  clearTimeout(timer)
  return { stdout, stderr, code, asked: asked.sort() }
}
const table = async () =>
  (await call(t.url, t.admin, "GET", "/v1/fallbacks")).body.fallbacks
const lines = (text: string) =>
  text
    .trimEnd()
    .split("\n")
    .map((l) => l.trimEnd().replace(/ {2,}/g, " | "))

describe("autocode fallback defaults", () => {
  test("it proposes a row for each model in use, says where it found none and which machine it could not ask, and writes nothing without a yes", async () => {
    await until(
      async () =>
        (await call(t.url, t.admin, "GET", "/v1/agents")).body.agents.find(
          (a: any) => a.id === "team:d",
        )?.status === "offline",
      { what: "team:d offline", intervalMs: 50 },
    )
    const out = await cli(["fallback", "defaults"])
    expect(out.code, out.stderr).toBe(0)
    // one agent a machine is asked, of the machines that are there
    expect(out.asked).toEqual(["one:1", "two:1"])
    expect(lines(out.stdout)).toEqual([
      "Proposed rows (2):",
      "MODEL | SUBSTITUTE | WHY",
      `${GW} | ${DIRECT} | the same model through another provider`,
      "gw/gpt-5.5 | gw/gpt-5.4 | the nearest model of its line, of the " +
        "same provider: no help while gw is down",
      "",
      "No substitute found (2):",
      "far/sonnet-5-5: its agents' machines did not answer",
      "local/qwen3-coder: OpenCode on its agents' machines offers no " +
        "other provider of it and no other model of its line",
      "",
      "Not asked: machine three (no agent of it is connected).",
      "",
      "Nothing is written. Write these rows: autocode fallback defaults --yes",
      "Then look at the table (autocode fallback): change a row with " +
        "fallback set, remove one with fallback rm.",
    ])
    expect(await table()).toEqual([])
  })

  test("--json: the proposal as data", async () => {
    const out = await cli(["fallback", "defaults", "--json"])
    expect(out.code, out.stderr).toBe(0)
    expect(JSON.parse(out.stdout)).toEqual({
      proposed: [
        { model: GW, substitute: DIRECT, why: "same", same_provider: false },
        {
          model: "gw/gpt-5.5",
          substitute: "gw/gpt-5.4",
          why: "line",
          same_provider: true,
        },
      ],
      none: [
        { model: "far/sonnet-5-5", why: "unasked" },
        { model: "local/qwen3-coder", why: "none" },
      ],
      kept: 0,
      unasked: [{ machine: "three", reason: "no agent of it is connected" }],
      written: 0,
    })
    expect(await table()).toEqual([])
  })

  test("--yes writes the rows, each with the shift 0 and no effort; rows that exist are kept, and a second run proposes nothing", async () => {
    // a row of the owner's own, for a model in use: it stays as it is
    await call(t.url, t.admin, "POST", "/v1/fallbacks", {
      model: "gw/gpt-5.5",
      substitute: DIRECT,
      shift: 1,
    })
    const out = await cli(["fallback", "defaults", "--yes"])
    expect(out.code, out.stderr).toBe(0)
    expect(lines(out.stdout)).toEqual([
      "Proposed rows (1):",
      "MODEL | SUBSTITUTE | WHY",
      `${GW} | ${DIRECT} | the same model through another provider`,
      "",
      "No substitute found (2):",
      "far/sonnet-5-5: its agents' machines did not answer",
      "local/qwen3-coder: OpenCode on its agents' machines offers no " +
        "other provider of it and no other model of its line",
      "",
      "Kept: the table's 1 row.",
      "Not asked: machine three (no agent of it is connected).",
      "",
      "Wrote 1 row. The table: autocode fallback",
    ])
    // the table, by model: the new row, and the owner's own as it was
    expect(await table()).toMatchObject([
      { model: GW, substitute: DIRECT, shift: 0, effort: null },
      { model: "gw/gpt-5.5", substitute: DIRECT, shift: 1 },
    ])
    const again = await cli(["fallback", "defaults", "--yes"])
    expect(again.code, again.stderr).toBe(0)
    expect(lines(again.stdout)).toEqual([
      "Nothing to propose.",
      "",
      "No substitute found (2):",
      "far/sonnet-5-5: its agents' machines did not answer",
      "local/qwen3-coder: OpenCode on its agents' machines offers no " +
        "other provider of it and no other model of its line",
      "",
      "Kept: the table's 2 rows.",
      "Not asked: machine three (no agent of it is connected).",
    ])
    expect((await table()).length).toBe(2)
  })

  // 1.8.4: Cursor's models have Autocode's tools with one OpenCode plugin,
  // and not with the other
  test("Cursor is proposed where its models have Autocode's tools, as the machine's plugin said; else the proposal says why not", async () => {
    const was = LISTS["two:1"]!
    LISTS["two:1"] = [...was, { id: "cursor/qwen3-coder", efforts: [] }]
    const of = async () => {
      const out = await cli(["fallback", "defaults", "--json"])
      expect(out.code, out.stderr).toBe(0)
      const { proposed, none } = JSON.parse(out.stdout)
      return [...proposed, ...none].find(
        (p: any) => p.model === "local/qwen3-coder",
      )
    }
    try {
      expect(await of()).toEqual({
        model: "local/qwen3-coder",
        why: "toolless",
      })
      await report(t, "two:1", [
        { type: "provider.tools", providers: ["cursor"] },
      ])
      expect(await of()).toMatchObject({
        substitute: "cursor/qwen3-coder",
        why: "same",
      })
    } finally {
      LISTS["two:1"] = was
    }
  })

  test("a wrong use says the use", async () => {
    const out = await cli(["fallback", "defaults", "extra"])
    expect(out.code).toBe(2)
    expect(out.stderr).toContain(
      "usage: autocode fallback [set MODEL SUBSTITUTE [--shift N] " +
        "[--effort EFFORT] | rm MODEL | down MODEL | up MODEL | " +
        "defaults [--yes]]",
    )
  })
})
