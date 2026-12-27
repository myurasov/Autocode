/*
 * The order of the agent rules from the command line (1.6.13; the owner,
 * 2026-12-26: "I think autocode misses a way to set rule priority from cli,
 * tell its engineer"). The first rule that matches an ID holds, as a whole,
 * and a new rule goes last: "set" was said of a value that held for nobody.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
import {
  call,
  hello,
  registered,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const main = join(resolve(import.meta.dir, "../.."), "cli/src/main.ts")
let t: TestServer
let home: string

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-rules-"))
  await hello(t, "m:1")
  await registered(t, "m:1", "ses_1", "kaggle:lead")
  await registered(t, "m:1", "ses_2", "kaggle:builder")
  await registered(t, "m:1", "ses_3", "mail:builder")
})
afterAll(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})
beforeEach(async () => {
  await call(t.url, t.admin, "PATCH", "/v1/settings", { rules: [] })
})

async function cli(...args: string[]) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: t.admin,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout: stdout.trim(), stderr: stderr.trim(), code }
}
const rules = async () =>
  (await call(t.url, t.admin, "GET", "/v1/settings")).body.rules
const order = async () => (await rules()).map((r: any) => r.match)
const set = (key: string, value: string, match: string, ...more: string[]) =>
  cli("settings", "set", key, value, "--match", match, ...more)
const holds = async (agent: string) =>
  (await call(t.url, t.admin, "GET", `/v1/settings?agent=${agent}`)).body

describe("a rule that another one stands before", () => {
  test("set says that the value does not hold, for whom, and how to move the rule; --first puts it there at once", async () => {
    expect((await set("agent.job_mode", "allow", "*kaggle:*")).stderr).toBe("")
    const late = await set("agent.compact_at", "300000", "kaggle:build*")
    expect(late.code).toBe(0)
    expect(late.stdout).toBe("set agent.compact_at for kaggle:build*")
    expect(late.stderr).toBe(
      "warning: rule 1 (*kaggle:*) stands before this one (rule 2) and " +
        "holds for agents that it matches too: they do not get this value. " +
        "To put this one before: autocode settings move 'kaggle:build*' " +
        "--before '*kaggle:*'",
    )
    expect((await holds("kaggle:builder")).values["agent.compact_at"]).not.toBe(
      300000,
    )
    const moved = await cli("settings", "move", "kaggle:build*", "--first")
    expect(moved.code).toBe(0)
    // only one rule holds: what the other gave these agents is gone
    expect(moved.stderr).toBe(
      "note: where rule 1 (kaggle:build*) holds now, agent.job_mode=allow " +
        "of rule 2 (*kaggle:*) holds no longer. To keep it there, set it in " +
        "that rule too: autocode settings set KEY VALUE --match " +
        "'kaggle:build*'",
    )
    expect(moved.stdout).toBe(
      "moved: rules (first match wins):\n" +
        "  1. kaggle:build*: agent.compact_at=300000\n" +
        "  2. *kaggle:*: agent.job_mode=allow",
    )
    expect((await holds("kaggle:builder")).values["agent.compact_at"]).toBe(
      300000,
    )
    // a third, put in place as it is set: it hides both others
    const first = await set("agent.wake_mode", "ask", "kaggle:*", "--first")
    expect(first.code).toBe(0)
    expect(first.stderr.split("\n")).toEqual([
      expect.stringContaining(
        "where rule 1 (kaggle:*) holds now, agent.compact_at=300000 of rule " +
          "2 (kaggle:build*) holds no longer",
      ),
      expect.stringContaining(
        "agent.job_mode=allow of rule 3 (*kaggle:*) holds no longer",
      ),
    ])
    expect(await order()).toEqual(["kaggle:*", "kaggle:build*", "*kaggle:*"])
  })

  test("it speaks for IDs that come later (a job's runs), and for agents that are there; --json stays JSON", async () => {
    // nobody has such an ID yet
    await set("agent.job_mode", "allow", "*:jobs:*")
    const later = await set("agent.compact_at", "300000", "x:jobs:build-*")
    expect(later.stderr).toContain("rule 1 (*:jobs:*) stands before")
    // the patterns share no made-up ID, but an agent of today
    await call(t.url, t.admin, "PATCH", "/v1/settings", { rules: [] })
    await set("agent.job_mode", "allow", "mail:*")
    const shared = await set(
      "agent.compact_at",
      "300000",
      "*:builder",
      "--json",
    )
    expect(shared.stderr).toContain("rule 1 (mail:*) stands before")
    expect(JSON.parse(shared.stdout).rules.length).toBe(2)
    // another family: nothing to say
    expect((await set("agent.compact_at", "300000", "cosa:*")).stderr).toBe("")
    // the first of two holds, and several can stand before it
    await set("agent.job_mode", "allow", "*:lead")
    expect((await set("agent.wake_mode", "ask", "*:l*")).stderr).toContain(
      "rule 4 (*:lead) stands before this one (rule 5)",
    )
    expect((await set("agent.wake_mode", "ask", "*")).stderr).toContain(
      "rules 1 (mail:*), 2 (*:builder) and 4 (*:lead) stand before this " +
        "one (rule 6) and hold for agents that it matches too",
    )
  })

  test("a wider rule after a special one is as it should be: no advice to put it first; the same value in both says nothing", async () => {
    await set("agent.compact_at", "300000", "kaggle:build*")
    const wide = await set("agent.compact_at", "400000", "*")
    expect(wide.stderr).toBe(
      "warning: rule 1 (kaggle:build*) stands before this one (rule 2) and " +
        "holds for agents that it matches too: they do not get this value. " +
        "That is as it should be when that is for special cases: only the " +
        "first rule that matches an agent holds.",
    )
    expect((await set("agent.compact_at", "300000", "*")).stderr).toBe("")
    // moved first all the same: it says what that hides
    await set("agent.job_mode", "allow", "kaggle:build*")
    expect(
      (await cli("settings", "move", "*", "--first", "--json")).stderr,
    ).toContain(
      "agent.job_mode=allow of rule 2 (kaggle:build*) holds no longer",
    )
    // moved back: nothing is lost
    expect((await cli("settings", "move", "*", "--last")).stderr).toBe("")
  })

  test("set on a rule that is there leaves it in its place, or moves it when told to", async () => {
    for (const match of ["a:*", "b:*", "c:*"])
      await set("agent.job_mode", "allow", match)
    await set("agent.job_mode", "deny", "c:*")
    expect(await order()).toEqual(["a:*", "b:*", "c:*"])
    await set("agent.wake_mode", "ask", "c:*", "--before", "b:*")
    expect(await rules()).toEqual([
      { match: "a:*", settings: { "agent.job_mode": "allow" } },
      {
        match: "c:*",
        settings: { "agent.job_mode": "deny", "agent.wake_mode": "ask" },
      },
      { match: "b:*", settings: { "agent.job_mode": "allow" } },
    ])
  })
})

describe("settings move", () => {
  test("first, last, before another; the rules' settings stay as they are", async () => {
    for (const match of ["a:*", "b:*", "c:*"])
      await set("agent.job_mode", "allow", match)
    await cli("settings", "move", "a:*", "--last")
    expect(await order()).toEqual(["b:*", "c:*", "a:*"])
    await cli("settings", "move", "a:*", "--before", "c:*")
    expect(await order()).toEqual(["b:*", "a:*", "c:*"])
    const json = await cli("settings", "move", "c:*", "--first", "--json")
    expect(JSON.parse(json.stdout).rules.map((r: any) => r.match)).toEqual([
      "c:*",
      "b:*",
      "a:*",
    ])
    for (const r of await rules())
      expect(r.settings).toEqual({ "agent.job_mode": "allow" })
  })

  test("what makes no sense is refused, and nothing changes", async () => {
    for (const match of ["a:*", "b:*"])
      await set("agent.job_mode", "allow", match)
    const before = await rules()
    for (const [args, code, says] of [
      [["move"], 2, "usage: autocode settings move"],
      [["move", "a:*"], 2, "--first, --last or --before"],
      [["move", "a:*", "--first", "--last"], 2, "one of --first"],
      [["move", "a:*", "--first", "--before", "b:*"], 2, "one of --first"],
      [["move", "x:*", "--first"], 1, "no rule for x:*; there are: a:*, b:*"],
      [["move", "a:*", "--before", "x:*"], 1, "no rule for x:*"],
      [["move", "a:*", "--before", "a:*"], 1, "before itself"],
      [
        ["set", "agent.job_mode", "deny", "--first"],
        2,
        "--first and --before need --match",
      ],
      [
        ["set", "agent.job_mode", "deny", "--agent", "a:b", "--before", "a:*"],
        2,
        "--first and --before need --match",
      ],
      [
        ["set", "agent.job_mode", "deny", "--match", "c:*", "--last"],
        2,
        "goes last by itself",
      ],
      [
        ["set", "agent.job_mode", "deny", "--match", "c:*", "--before", "x:*"],
        1,
        "no rule for x:*",
      ],
      [
        ["unset", "agent.job_mode", "--match", "a:*", "--first"],
        2,
        "--first and --before go with settings set and settings move",
      ],
    ] as const) {
      const res = await cli("settings", ...args)
      expect(res.code, args.join(" ")).toBe(code)
      expect(res.stderr, args.join(" ")).toContain(says)
    }
    expect(await rules()).toEqual(before)
  })

  test("the help names both", async () => {
    const help = (await cli("--help")).stdout
    expect(help).toContain("[--first | --before OTHER]")
    expect(help).toContain(
      "settings move PATTERN --first | --last | --before OTHER",
    )
  })
})
