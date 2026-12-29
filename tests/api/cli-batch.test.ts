/*
 * `autocode batch` against a live server (1.8.0): as the owner, and as an
 * agent in its shell. The texts come from a file or a pipe, and the results
 * go into files.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
import { textsOf } from "../../cli/src/batch.ts"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  type TestServer,
  testServer,
} from "../helpers/server.ts"

const main = join(resolve(import.meta.dir, "../.."), "cli/src/main.ts")
let t: TestServer
let home: string
let lead: string
let other: string

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-batch-"))
  await hello(t, "m:1")
  lead = await registered(t, "m:1", "ses_1", "kaggle:lead")
  other = await registered(t, "m:1", "ses_2", "kaggle:other")
  for (const i of await instructions(t, "m:1")) await ack(t, "m:1", i.id)
  await call(t.url, t.admin, "PUT", "/v1/jobs/build", {
    host: "m:1",
    model: "fake/main",
    prompt: "Build.",
    trigger: "fire-only",
    to: "owner",
    max_runs: 8,
    run_usd: 2,
  })
})
afterAll(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})

async function cli(args: string[], token = t.admin, input = "") {
  const proc = Bun.spawn(["bun", main, "batch", ...args], {
    cwd: home,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: token,
      // (an agent's shell, as the plugin sets it up)
      ...(token === t.admin ? {} : { AUTOCODE_SESSION: "ses_1" }),
    },
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, code }
}
const idIn = (text: string) => /b_[0-9a-f]{8}/.exec(text)![0]

test("a file's texts: one a line, without empty lines, or a JSON list", () => {
  expect(textsOf("\uFEFFone\r\n\n  two  \n")).toEqual(["one", "two"])
  expect(textsOf('[ "one\\nmore", "two" ]')).toEqual(["one\nmore", "two"])
  expect(() => textsOf("[1]")).toThrow("no JSON list of texts")
  expect(() => textsOf('["a", ]')).toThrow("no JSON list")
  // 1.8.1 (seen live: a JSON object was read line by line, 7 empty runs)
  for (const object of [
    '{\n  "texts": [\n    "a",\n    "b"\n  ]\n}\n',
    '{"texts": ["a", "b"]}',
    '{ "texts": ["a", ]\n}',
    '{"prompts": ["a", "b"]}',
    "{\n}",
  ])
    expect(() => textsOf(object), object).toThrow(
      'the texts are a JSON object: give a list, like ["one", "two"], or ' +
        "one text a line",
    )
  // a JSON object on each line is a text on each line
  expect(textsOf('{"seed": 1}\n{"seed": 2}')).toEqual([
    '{"seed": 1}',
    '{"seed": 2}',
  ])
  expect(textsOf('{"seed": 1}')).toEqual(['{"seed": 1}'])
  expect(textsOf('{"seeds": [1, 2]}').length).toBe(1)
  // (the review: lines that only begin and end like one)
  expect(textsOf('{"seed": 1} build {a}\n{"seed": 2} build {b}').length).toBe(2)
  expect(textsOf("{seed} one\n{seed} two").length).toBe(2)
  // lines that begin with a bracket
  expect(textsOf("[lane 1] seed 2\nseed 3")).toEqual([
    "[lane 1] seed 2",
    "seed 3",
  ])
})

test("in an agent's shell: start, show, set, save and cancel, of its own only", async () => {
  writeFileSync(join(home, "texts.txt"), "seed 1\nseed 2\nseed 3\n")
  const started = await cli(
    [
      ...["start", "build", "--texts", "texts.txt", "--at-once", "2"],
      ...["--usd", "20", "--tell", "first 2, failed"],
    ],
    lead,
  )
  expect(started.stderr).toBe("")
  expect(started.stdout).toMatch(
    /^started batch b_[0-9a-f]{8}: 3 runs of build; ceiling \$20\.00\n$/,
  )
  const id = idIn(started.stdout)
  t.clock.advance(1000)
  t.server.tick()
  const db = t.server.db
  // the first one ends (played in the database)
  db.run(
    "UPDATE runs SET state = 'succeeded', ended_at = started_at + 1, " +
      "result = 'Score 0.9\nand more' WHERE batch_n = 1",
  )
  t.clock.advance(1000)
  t.server.tick()
  const show = await cli(["show", id], lead)
  expect(show.stdout.split("\n")[0]).toBe(
    `batch ${id} of build: working, 1 of 3 over, 1 at work, 1 waiting, ` +
      "$0.00 of $20.00",
  )
  expect(show.stdout).toMatch(/1 +build:\S+ +succeeded +\$0\.00 +seed 1 +Score/)
  expect((await cli(["show", id], other)).stderr).toContain(`no batch ${id}`)
  const set = await cli(["set", id, "--at-once", "1", "--tell", ""], lead)
  expect(set.code).toBe(0)
  const json = JSON.parse((await cli(["show", id, "--json"], lead)).stdout)
  expect(json).toMatchObject({ at_once: 1, usd: 20, tell: null })
  const saved = await cli(["save", id, "out"], lead)
  expect(saved.stdout).toBe(
    `1 result of 3 in ${join(home, "out", id)}; not over yet: 2\n`,
  )
  expect(readdirSync(join(home, "out", id))).toEqual(["001-succeeded.md"])
  expect(readFileSync(join(home, "out", id, "001-succeeded.md"), "utf8")).toBe(
    "Score 0.9\nand more",
  )
  // an agent says why
  expect((await cli(["cancel", id], lead)).code).toBe(1)
  const gone = await cli(["cancel", id, "--text", "enough", "--running"], lead)
  expect(gone.stdout).toContain("cancelled, 2 of 3 over, 1 never started")
  // the cancelled one's file says why it has no result
  await cli(["save", id, "out"], lead)
  expect(
    readFileSync(join(home, "out", id, "002-cancelled.md"), "utf8"),
  ).toStartWith("(no result: by kaggle:lead: its batch")
  // a failed one's says why, with what OpenCode said of it (1.8.1)
  db.run(
    "UPDATE runs SET state = 'failed', reason = 'its turn failed (x); not " +
      "retried', error_message = 'Too many pictures.' WHERE batch_n = 2",
  )
  await cli(["save", id, "out"], lead)
  expect(readFileSync(join(home, "out", id, "002-failed.md"), "utf8")).toBe(
    "(no result: its turn failed (x); not retried. OpenCode said: Too many " +
      "pictures.)\n",
  )
})

test("the owner: texts from a pipe, the list, and usage", async () => {
  const started = await cli(
    ["start", "build", "--texts", "-"],
    t.admin,
    '["a", "b"]',
  )
  // 1.8.1: that it has no ceiling is said
  expect(started.stdout).toEndWith("2 runs of build; no ceiling\n")
  const id = idIn(started.stdout)
  const list = await cli(["list", "--job", "build"])
  expect(list.stdout).toContain(id)
  expect(list.stdout).toContain("0 of 2 over, 2 waiting")
  expect(list.stdout).toContain("kaggle:lead")
  expect((await cli(["list", "--job", "none"])).stdout).toBe("no batches\n")
  for (const bad of [
    ["start", "build"],
    ["show"],
    ["save", id],
    ["set", id],
    ["what", id],
  ])
    expect((await cli(bad)).code, bad.join(" ")).toBe(2)
  expect((await cli(["start", "build", "--texts", "none.txt"])).code).toBe(1)
  // a number that is none is no ceiling left out, and starts nothing
  writeFileSync(join(home, "one.txt"), "x\n")
  const count = async () =>
    JSON.parse((await cli(["list", "--json"])).stdout).length
  const before = await count()
  for (const flags of [
    ["--usd", "3O"],
    ["--usd", ""],
    ["--at-once", "two"],
  ]) {
    const res = await cli(["start", "build", "--texts", "one.txt", ...flags])
    expect([res.code, res.stderr], flags.join(" ")).toEqual([
      2,
      flags[1]
        ? `${flags[0]} ${flags[1]} is no number\n`
        : `${flags[0]} needs a number\n`,
    ])
    expect((await cli(["set", id, ...flags])).code).toBe(2)
  }
  expect(await count()).toBe(before)
  // 1.8.1: an option that it does not know is refused, and starts nothing
  // (seen live: the batch ran with no ceiling)
  const live = await cli([
    ...["start", "build", "--texts", "one.txt", "--batch-usd", "22"],
  ])
  expect(live.code).toBe(2)
  expect(live.stdout).toBe("")
  expect(live.stderr).toStartWith("unknown option --batch-usd (autocode ")
  expect(await count()).toBe(before)
  // help after a command is help, and does nothing
  const help = await cli(["start", "build", "--texts", "one.txt", "--help"])
  expect([help.code, help.stdout.slice(0, 24)]).toEqual([
    0,
    "usage: autocode <command",
  ])
  expect(await count()).toBe(before)
  // dollars with their sign; off: none
  const set = await cli(["set", id, "--usd", "$30", "--json"])
  expect(JSON.parse(set.stdout).usd).toBe(30)
  const off = await cli(["set", id, "--usd", "off", "--json"])
  expect(JSON.parse(off.stdout).usd).toBeNull()
  expect((await cli(["cancel", id])).stdout).toContain("2 never started")
})
