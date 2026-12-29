/*
 * What autocode_me says of batches of runs (1.8.0), and what it asks the
 * server for.
 */
import { expect, test } from "bun:test"
import { runMe } from "../../plugin/src/tools.ts"

const calls: any[] = []
const answer =
  (res: any) => async (method: string, path: string, body?: any) => {
    calls.push([method, path, body])
    return typeof res === "function" ? res(path) : res
  }
const run = (input: any, res: any) => {
  calls.length = 0
  return runMe(input, answer(res) as any)
}

const BATCH = {
  id: "b_1a2b3c4d",
  job: "build",
  started_by: "a:b",
  state: "working",
  total: 40,
  waiting: 20,
  working: 8,
  over: 12,
  succeeded: 11,
  failed: 1,
  cancelled: 0,
  not_started: 0,
  spent: 14.2,
  at_once: 8,
  usd: 80,
  tell: "first 4, every 25%",
  waits: null,
}
const LINE =
  "Batch b_1a2b3c4d of build: working, 12 of 40 over (1 failed), 8 at " +
  "work, 20 waiting; $14.20 of its $80.00; at most 8 at a time."

test("run with texts starts a batch, with what was given and nothing else", async () => {
  const text = await run(
    {
      action: "run",
      job: "a:b:build",
      texts: ["one", "two"],
      at_once: 8,
      batch_usd: 80,
      tell: "first 4, every 25%",
    },
    { batch: BATCH, note: "it may be passed" },
  )
  expect(calls).toEqual([
    [
      "POST",
      "/v1/jobs/a%3Ab%3Abuild/batch",
      {
        texts: ["one", "two"],
        at_once: 8,
        usd: 80,
        tell: "first 4, every 25%",
      },
    ],
  ])
  expect(text).toBe(
    "Started batch b_1a2b3c4d: 40 runs of build, with a ceiling of $80.00. " +
      "You are told once, when all are over, and before that: first 4, " +
      "every 25%. Start none of them yourself, and set no wake to look " +
      "after them. Note: it may be passed.",
  )
  // 1.8.1: that it has no ceiling is said
  expect(
    await run(
      { action: "run", job: "build", texts: ["one"] },
      { batch: { ...BATCH, total: 1, tell: null, usd: null } },
    ),
  ).toStartWith(
    "Started batch b_1a2b3c4d: 1 run of build, with NO ceiling (batch_usd). " +
      "You are told once,",
  )
  expect(calls[0][2]).toEqual({ texts: ["one"] })
  // one run, or a batch: not both
  expect(
    await run({ action: "run", job: "build", text: "x", texts: ["y"] }, {}),
  ).toStartWith("error: ")
  expect(calls).toEqual([])
})

test("batch shows one, with a line for each run that started", async () => {
  const text = await run(
    { action: "batch", id: "b_1a2b3c4d" },
    {
      batch: {
        ...BATCH,
        waits: "team:x is at its daily cap",
        runs: [
          {
            n: 1,
            run: "build:1",
            state: "failed",
            cost: 0.4,
            text: "seed 1",
            line: "time limit (1h)",
          },
          { n: 2, run: null, state: "waiting", cost: 0, text: "x", line: "" },
        ],
      },
    },
  )
  expect(calls).toEqual([["GET", "/v1/batches/b_1a2b3c4d", undefined]])
  expect(text).toBe(
    `${LINE.slice(0, -1)}; it waits: team:x is at its daily cap.\n` +
      "n | run | state | cost | text | result\n" +
      "1 | build:1 | failed | $0.40 | seed 1 | time limit (1h)\n" +
      "A result whole: action=batch id=b_1a2b3c4d n=N; all as files, in a " +
      "shell: autocode batch save b_1a2b3c4d DIR.",
  )
  expect(await run({ action: "batch" }, {})).toStartWith("error: batch needs")
})

test("batch of a thousand runs: what failed first, then what fits, and how many lines are left out", async () => {
  const runs = Array.from({ length: 1000 }, (_, i) => ({
    n: i + 1,
    run: `build:${i + 1}`,
    state: i === 900 ? "failed" : "succeeded",
    cost: 1,
    text: "seed",
    line: "x".repeat(100),
  }))
  const text = await run(
    { action: "batch", id: "b_1" },
    { batch: { ...BATCH, runs } },
  )
  expect(text.length).toBeLessThan(21_000)
  const lines = text.split("\n")
  expect(lines[2]).toStartWith("901 | build:901 | failed | ")
  expect(lines[3]).toStartWith("1 | build:1 | ")
  const shown = lines.filter((l) => l.includes(" | build:")).length
  expect(text).toContain(
    `(${1000 - shown} lines left out: in a shell, autocode batch show b_1)`,
  )
})

test("batch with a setting changes it", async () => {
  const text = await run(
    { action: "batch", id: "b_1", at_once: 4, batch_usd: 90, go_on: true },
    { batch: BATCH },
  )
  expect(calls).toEqual([
    ["PATCH", "/v1/batches/b_1", { at_once: 4, usd: 90, go_on: true }],
  ])
  expect(text).toBe(`Changed. ${LINE}`)
})

test("batch with n gives one run's text and its whole result", async () => {
  const of = (result: string | null, more = {}) =>
    run(
      { action: "batch", id: "b_1", n: 3 },
      {
        run: {
          n: 3,
          run: "build:3",
          state: "succeeded",
          text: "seed 3",
          reason: null,
          cost: 1.5,
          result,
          ...more,
        },
      },
    )
  expect(await of("Score 0.9\nmore")).toBe(
    "Run 3 of batch b_1 (build:3): succeeded, $1.50.\nIts text: seed 3\n" +
      "Its result:\nScore 0.9\nmore",
  )
  expect(calls[0]).toEqual(["GET", "/v1/batches/b_1/runs/3", undefined])
  const long = await of("x".repeat(40_000))
  expect(long.length).toBeLessThan(30_300)
  expect(long).toEndWith("(cut; whole in a shell: autocode batch save b_1 DIR)")
  expect(await of(null, { run: null, state: "waiting", cost: 0 })).toBe(
    "Run 3 of batch b_1: waiting, $0.00.\nIts text: seed 3",
  )
  // 1.8.1: a failed run, with what OpenCode said of the turn that ended it
  expect(
    await of(null, {
      state: "failed",
      reason: "its turn failed (provider.invalid-request); not retried",
      error_message: "Provider returned error. The provider said: Too many.",
    }),
  ).toBe(
    "Run 3 of batch b_1 (build:3): failed, its turn failed " +
      "(provider.invalid-request); not retried, $1.50.\n" +
      "OpenCode said: Provider returned error. The provider said: Too " +
      "many.\nIts text: seed 3",
  )
})

test("cancel takes a batch's ID: what has not started, or all", async () => {
  const cancel = (batch: any, more = {}) =>
    run(
      { action: "cancel", id: "b_1a2b3c4d", text: "wrong list", ...more },
      { batch: { ...BATCH, ...batch } },
    )
  const text = await cancel({
    state: "ending",
    waiting: 0,
    not_started: 20,
    reason: "cancelled by a:b: wrong list",
  })
  expect(calls).toEqual([
    ["POST", "/v1/batches/b_1a2b3c4d/cancel", { text: "wrong list" }],
  ])
  expect(text).toContain("20 never started")
  expect(text).toEndWith(" You are told when the runs that work are over.")
  await cancel({ state: "cancelled", working: 0 }, { running: true })
  expect(calls[0][2]).toEqual({ text: "wrong list", running: true })
})

test("status has a line for each batch, and none for each of its runs", async () => {
  const text = await run(
    { action: "status" },
    {
      registered: true,
      agent: { id: "a:b", description: "", paused: "" },
      session: { id: "ses_1", busy: true },
      host: { machine: "m", online: true },
      server: {
        id: "s",
        time: "2026-12-28T06:00:00.000Z",
        timezone: "America/Los_Angeles",
      },
      settings: { "agent.min_interval": "1m" },
      wakes: [],
      waiting: 0,
      locks: { held: [], queued: [] },
      batches: [BATCH],
      cost: {
        today: 20,
        total: 30,
        runs_today: [
          {
            id: "build:1",
            state: "running",
            today_usd: 1,
            cost: 1,
            batch: "b",
          },
          { id: "other:1", state: "running", today_usd: 2, cost: 2 },
        ],
      },
    },
  )
  expect(text).toContain(`${LINE} (action=batch id=b_1a2b3c4d)`)
  expect(text).toContain("Your runs today: 2, $3.00; 1 of them in batches.")
  expect(text).toContain("- other:1: running")
  expect(text).not.toContain("- build:1")
})
