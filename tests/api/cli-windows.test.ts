/*
 * `autocode windows` (1.6.0; the owner, 2026-12-19: "implement 2,3,6", of
 * "The same work would stop a compaction threshold from being set above a
 * model's real window."): the owner reads the models' windows as Autocode
 * learned them from refusals, and forgets one. The command run as a
 * process against an in-process server.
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

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
let t: TestServer
let home: string
const HOST = "m:1"
const BAD = "provider.invalid-request"

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-windows-"))
  await hello(t, HOST)
  await registered(t, HOST, "ses_a", "team:a")
  await registered(t, HOST, "ses_b", "team:b")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})

afterAll(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})

async function cli(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: t.admin,
      TZ: "UTC",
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
const lines = (text: string) =>
  text
    .trimEnd()
    .split("\n")
    .map((l) => l.trimEnd().replace(/ {2,}/g, " | "))
let steps = 0
const works = (session: string, model: string, context: number) =>
  report(t, HOST, [
    { type: "turn.started", session },
    {
      type: "cost",
      session,
      usd: 0.01,
      context,
      limit: 1_000_000,
      model,
      effort: "high",
      step: `st_${++steps}`,
    },
    { type: "turn.ended", session, outcome: "succeeded" },
  ])
const refused = (session: string, message: string) =>
  report(t, HOST, [
    { type: "turn.started", session },
    {
      type: "turn.ended",
      session,
      outcome: "failed",
      error: BAD,
      error_message: message,
    },
  ])

describe("autocode windows", () => {
  test("nothing learned: it says so, and when Autocode learns one", async () => {
    const out = await cli(["windows"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "No model's window is learned. Autocode learns one when a model " +
        "refuses a context that is too long for it.",
    )
  })

  test("the table: a learned window with its cap and how it was learned; a refusal that is only remembered", async () => {
    // 12:00 UTC by the test server's clock
    await works("ses_a", "gw/big", 150_000)
    await refused(
      "ses_a",
      "This model's maximum context length is 400000 tokens. However, " +
        "your messages resulted in 412345 tokens.",
    )
    await works("ses_b", "plan/astra", 380_000)
    await refused(
      "ses_b",
      "context_length_exceeded: Your input exceeds the context window of " +
        "this model.",
    )
    const out = await cli(["windows"])
    expect(out.code).toBe(0)
    expect(lines(out.stdout)).toEqual([
      "MODEL | WINDOW | COMPACTED AT | LEARNED | TOOK | AGENTS",
      "gw/big | 400,000 | 360,000 | from a refusal's text, 2026-10-28 " +
        "12:00 UTC | 150,000 | 1",
      "plan/astra | — | — | not yet: one refusal at 380,000 tokens, " +
        "2026-10-28 12:00 UTC | 380,000 | 1",
    ])
    // --json: the API's own data
    const json = JSON.parse((await cli(["windows", "--json"])).stdout)
    expect(json.map((w: any) => [w.model, w.window, w.by])).toEqual([
      ["gw/big", 400_000, "text"],
      ["plan/astra", null, null],
    ])
  })

  test("clear MODEL forgets what was learned of it; a model with nothing learned, and a wrong use, are refused", async () => {
    const out = await cli(["windows", "clear", "gw/big"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "gw/big: what was learned of its window is forgotten; its agents' " +
        "thresholds are the settings' again",
    )
    const left = (await call(t.url, t.admin, "GET", "/v1/windows")).body.windows
    expect(left.map((w: any) => w.model)).toEqual(["plan/astra"])
    const none = await cli(["windows", "clear", "gw/big"])
    expect(none.code).toBe(1)
    expect(none.stderr).toContain("nothing is learned of gw/big")
    for (const bad of [
      ["windows", "clear"],
      ["windows", "forget", "gw/big"],
    ]) {
      const res = await cli(bad)
      expect(res.code, bad.join(" ")).toBe(2)
      expect(res.stderr).toContain("usage: autocode windows [clear MODEL]")
    }
  })

  /*
   * 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3"; the way
   * back that the fix of the wrong window needs): a model with nothing
   * learned has the largest context it took forgotten, and the command
   * says that, not that a learned window went (the review before 1.6.1).
   */
  test("1.6.1: clear MODEL of a model with nothing learned forgets what it took, and says so", async () => {
    await works("ses_a", "gw/held", 612_345)
    const out = await cli(["windows", "clear", "gw/held"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "gw/held: the largest context it took (612,345 tokens) is forgotten; " +
        "a window that OpenCode lists for it is believed again",
    )
    const none = await cli(["windows", "clear", "gw/held"])
    expect(none.code).toBe(1)
    expect(none.stderr).toContain("nothing is learned of gw/held")
    // --json: the API's answer, which says what went
    await works("ses_a", "gw/held", 300_000)
    const json = JSON.parse(
      (await cli(["windows", "clear", "gw/held", "--json"])).stdout,
    )
    expect(json.forgotten).toEqual({
      model: "gw/held",
      window: null,
      held: 300_000,
    })
  })
})
