/*
 * `autocode fallback` (1.5.0; the owner, 2026-12-12: "instead of per-agent
 * fallback models list i want per-model (eg which model gets superseeded
 * with each one, and +1/+2/-1/-2 on effort"): the owner reads and changes
 * the model fallback's table from a terminal, and marks a model down or up.
 * The command run as a process against an in-process server.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
import {
  call,
  hello,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
let t: TestServer
let home: string

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-fallback-"))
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
const table = async () =>
  (await call(t.url, t.admin, "GET", "/v1/fallbacks")).body.fallbacks
const lines = (text: string) =>
  text
    .trimEnd()
    .split("\n")
    .map((l) => l.trimEnd().replace(/ {2,}/g, " | "))

describe("autocode fallback", () => {
  test("an empty table says so, and how a row is set", async () => {
    const out = await cli(["fallback"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "No model has a substitute. Set one: autocode fallback set MODEL " +
        "SUBSTITUTE [--shift N] [--effort EFFORT]",
    )
  })

  test("set makes a row, with a shift of the effort and an effort for agents without one; the table lists them", async () => {
    let out = await cli(["fallback", "set", "gw/opus", "direct/opus"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "gw/opus: its substitute is direct/opus, with the same effort",
    )
    out = await cli([
      "fallback",
      "set",
      "direct/opus",
      "other/big",
      "--shift",
      "-1",
      "--effort",
      "low",
    ])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "direct/opus: its substitute is other/big, with the effort one " +
        "step lower; an agent without an effort gets low",
    )
    out = await cli(["fallback", "set", "a/one", "b/two", "--shift", "+2"])
    expect(out.stdout.trim()).toBe(
      "a/one: its substitute is b/two, with the effort two steps higher",
    )
    expect(await table()).toMatchObject([
      { model: "a/one", substitute: "b/two", shift: 2, effort: null },
      { model: "direct/opus", substitute: "other/big", shift: -1 },
      { model: "gw/opus", substitute: "direct/opus", shift: 0 },
    ])
    out = await cli(["fallback"])
    expect(out.code).toBe(0)
    expect(lines(out.stdout)).toEqual([
      "MODEL | SUBSTITUTE | SHIFT | NO EFFORT | STATE | AGENTS | AWAY",
      "a/one | b/two | +2 | (default) | up | 0 | 0",
      "direct/opus | other/big | -1 | low | up | 0 | 0",
      "gw/opus | direct/opus | 0 | (default) | up | 0 | 0",
    ])
    // as JSON: the server's own answer
    out = await cli(["fallback", "--json"])
    expect(JSON.parse(out.stdout)).toEqual({ fallbacks: await table() })
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "a model marked
   * down per machine"): Autocode's mark is of a model on a machine.
   */
  test("a model that Autocode marked down: STATE says on which machines", async () => {
    for (const [machine, since] of [
      ["spark", 2_000],
      ["mac", 1_000],
    ] as const)
      t.server.db.run(
        "INSERT INTO fallback_down (model, machine, since, error) " +
          "VALUES ('gw/opus', ?, ?, 'provider.internal')",
        [machine, since],
      )
    try {
      const out = await cli(["fallback"])
      expect(out.code).toBe(0)
      expect(lines(out.stdout)[3]).toMatch(
        /^gw\/opus \| direct\/opus \| 0 \| \(default\) \| down on mac, spark since \d{4}-\d\d-\d\d \d\d:\d\d \S+ \(autocode\) \| 0 \| 0$/,
      )
      // `up` takes every machine's mark away
      expect((await cli(["fallback", "up", "gw/opus"])).code).toBe(0)
      expect((await table())[2].down).toBeNull()
    } finally {
      t.server.db.run("DELETE FROM fallback_down")
    }
  })

  test("down and up mark a model by hand; rm removes its row", async () => {
    let out = await cli(["fallback", "down", "gw/opus"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "gw/opus is marked down: its agents go on with direct/opus when a " +
        "turn of theirs fails, until you mark it up",
    )
    out = await cli(["fallback"])
    expect(lines(out.stdout)[3]).toMatch(
      /^gw\/opus \| direct\/opus \| 0 \| \(default\) \| down since \d{4}-\d\d-\d\d \d\d:\d\d \S+ \(owner\) \| 0 \| 0$/,
    )
    out = await cli(["fallback", "up", "gw/opus"])
    expect(out.stdout.trim()).toBe(
      "gw/opus is marked up: the agents that are away from it go back " +
        "between turns",
    )
    expect((await table())[2].down).toBeNull()
    out = await cli(["fallback", "rm", "a/one"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe("a/one has no substitute any more")
    expect((await table()).map((r: any) => r.model)).toEqual([
      "direct/opus",
      "gw/opus",
    ])
  })

  test("what the server refuses is said with its words; a wrong use says the use", async () => {
    let out = await cli(["fallback", "set", "gw/opus", "gw/opus"])
    expect(out.code).toBe(1)
    expect(out.stderr).toContain("gw/opus cannot be its own substitute")
    out = await cli(["fallback", "rm", "no/row"])
    expect(out.code).toBe(1)
    expect(out.stderr).toContain("no/row has no row")
    out = await cli(["fallback", "set", "gw/opus", "x/y", "--shift", "two"])
    expect(out.code).toBe(2)
    expect(out.stderr).toContain("--shift is -2, -1, 0, +1 or +2")
    for (const args of [
      ["fallback", "set", "gw/opus"],
      ["fallback", "rm"],
      ["fallback", "down"],
      ["fallback", "nope"],
    ]) {
      out = await cli(args)
      expect(out.code, args.join(" ")).toBe(2)
      expect(out.stderr, args.join(" ")).toContain(
        "usage: autocode fallback [set MODEL SUBSTITUTE [--shift N] " +
          "[--effort EFFORT] | rm MODEL | down MODEL | up MODEL | " +
          "defaults [--yes]]",
      )
    }
  })

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "let a row name
   * the effort on the substitute, for providers whose efforts have their
   * own names").
   */
  test("set --always names the effort that every agent gets on the substitute; the table's SHIFT says =EFFORT; not with --shift or --effort", async () => {
    let out = await cli([
      "fallback",
      "set",
      "plan/astra",
      "gw/astra",
      "--always",
      "think-hi",
    ])
    expect(out.code).toBe(0)
    expect(out.stdout.trim()).toBe(
      "plan/astra: its substitute is gw/astra, always with the effort " +
        "think-hi",
    )
    expect(
      (await table()).find((r: any) => r.model === "plan/astra"),
    ).toMatchObject({ always: "think-hi", shift: 0, effort: null })
    out = await cli(["fallback"])
    expect(lines(out.stdout)).toContain(
      "plan/astra | gw/astra | =think-hi | — | up | 0 | 0",
    )
    for (const more of [
      ["--shift", "1"],
      ["--effort", "low"],
    ]) {
      out = await cli([
        "fallback",
        "set",
        "plan/astra",
        "gw/astra",
        "--always",
        "think-hi",
        ...more,
      ])
      expect(out.code, more.join(" ")).toBe(2)
      expect(out.stderr, more.join(" ")).toContain(
        "--always takes the place of --shift and --effort",
      )
    }
    // a wrong use names this form too
    out = await cli(["fallback", "nope"])
    expect(out.stderr).toContain(
      "autocode fallback set MODEL SUBSTITUTE --always EFFORT",
    )
  })

  /*
   * 1.6.0 (the same order: "warn when a row's substitute is on a provider
   * where Autocode's tools are absent, as on Cursor").
   */
  test("a substitute on a provider without Autocode's tools: set says the warning; the table marks the row and says it under itself", async () => {
    const WARNING =
      "Warning: cursor/gpt-9 is on the provider cursor, where a session " +
      "has none of Autocode's tools: an agent that goes on with it still " +
      "gets Autocode's prompts, but cannot answer a message, write to " +
      "you, set a wake, take a lock or ask for an approval."
    let out = await cli(["fallback", "set", "plan/gpt-9", "cursor/gpt-9"])
    expect(out.code).toBe(0)
    expect(out.stdout.trim().split("\n")).toEqual([
      "plan/gpt-9: its substitute is cursor/gpt-9, with the same effort",
      WARNING,
    ])
    // a second row with the same substitute: the warning stands once
    await cli(["fallback", "set", "plan/gpt-8", "cursor/gpt-9"])
    out = await cli(["fallback"])
    const text = lines(out.stdout)
    expect(text).toContain(
      "plan/gpt-9 | cursor/gpt-9 (no Autocode tools) | 0 | (default) | up " +
        "| 0 | 0",
    )
    expect(text.slice(-2)).toEqual(["", WARNING])
    expect(text.filter((l) => l.startsWith("Warning:")).length).toBe(1)
    // --json: the server's own answer, with its warning
    out = await cli(["fallback", "set", "plan/gpt-9", "cursor/gpt-9", "--json"])
    expect(JSON.parse(out.stdout).warning).toBe(
      WARNING.slice("Warning: ".length),
    )
    for (const model of ["plan/gpt-9", "plan/gpt-8"])
      await cli(["fallback", "rm", model])
    // a table without such a row has no warning
    expect((await cli(["fallback"])).stdout).not.toContain("Warning:")
  })

  // 1.8.4: an OpenCode plugin for that provider may pass the tools on, so
  // it goes by the machine
  test("where only some machines lack the tools, the table and the warning name them; where none does, there is neither", async () => {
    const says = (machine: string, tools: boolean) =>
      report(t, `${machine}:1`, [
        { type: "provider.tools", providers: tools ? ["cursor"] : [] },
      ])
    for (const m of ["m1", "m2", "m3"]) await hello(t, `${m}:1`)
    await says("m1", true)
    let out = await cli(["fallback", "set", "plan/gpt-9", "cursor/gpt-9"])
    const WARNING =
      "Warning: On m2, m3 cursor/gpt-9 is on the provider cursor, where a " +
      "session has none of Autocode's tools: an agent that goes on with it " +
      "there still gets Autocode's prompts"
    expect(out.stdout).toContain(WARNING)
    out = await cli(["fallback"])
    expect(lines(out.stdout)).toContain(
      "plan/gpt-9 | cursor/gpt-9 (no Autocode tools on m2, m3) | 0 | " +
        "(default) | up | 0 | 0",
    )
    expect(out.stdout).toContain(WARNING)
    await says("m2", true)
    await says("m3", true)
    out = await cli(["fallback"])
    expect(out.stdout).toContain("cursor/gpt-9")
    expect(out.stdout).not.toContain("no Autocode tools")
    expect(out.stdout).not.toContain("Warning:")
    await cli(["fallback", "rm", "plan/gpt-9"])
  })
})
