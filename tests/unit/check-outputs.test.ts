/*
 * What the checks of a waiting wake said, run by run (1.9.0;
 * server/src/check-outputs.ts): kept in order, the same again counted, at
 * most 200 different ones, and one prompt's share of them.
 */
import { describe, expect, test } from "bun:test"
import {
  added,
  joined,
  kept,
  MAX_OUTPUTS,
  type Outputs,
  outputLines,
  outputsOf,
  shares,
} from "../../server/src/check-outputs.ts"

const NONE: Outputs = { left: 0, runs: [] }
const MIN = 60_000
const at = Date.parse("2026-10-28T12:00:00Z")
const said = (...texts: string[]) =>
  texts.reduce((o, text, i) => added(o, text, at + i * MIN), NONE)
const lines = (o: Outputs, rest = NONE, now = at + 60 * MIN) =>
  outputLines(o, rest, now, "UTC").join("\n")

describe("the list", () => {
  test("nothing said is nothing kept, and it reads back what it stored", () => {
    expect(kept(NONE)).toBeNull()
    expect(kept(added(NONE, " \n", at))).toBeNull()
    expect(outputsOf(null)).toEqual(NONE)
    const o = said("a", 'b "quoted"\n> c')
    expect(outputsOf(kept(o))).toEqual(o)
  })

  test("the same again at once is counted; after another one it is new", () => {
    expect(said("a", "a", "b", "a").runs).toEqual([
      { at, until: at + MIN, n: 2, text: "a" },
      { at: at + 2 * MIN, until: at + 2 * MIN, n: 1, text: "b" },
      { at: at + 3 * MIN, until: at + 3 * MIN, n: 1, text: "a" },
    ])
  })

  test("what comes back goes before what was said since, and counts on; neither list changes", () => {
    const first = said("a", "b")
    const then = added(NONE, "b", at + 9 * MIN)
    const both = joined(first, then)
    expect(both.runs.map((r) => [r.text, r.n, r.until])).toEqual([
      ["a", 1, at],
      ["b", 2, at + 9 * MIN],
    ])
    expect([first.runs[1]!.n, then.runs[0]!.n]).toEqual([1, 1])
  })

  test("past the most, the oldest go, counted by their runs", () => {
    const names = Array.from({ length: MAX_OUTPUTS }, (_, i) => `n${i}`)
    const o = added(said("old", "old", ...names), "new", at + 999 * MIN)
    expect([o.left, o.runs.length]).toEqual([3, MAX_OUTPUTS])
    expect([o.runs[0]!.text, o.runs.at(-1)!.text]).toEqual(["n1", "new"])
    // and what was left out before is still told
    expect(joined({ left: 2, runs: [] }, o).left).toBe(5)
  })
})

describe("one prompt's share", () => {
  const texts = (o: Outputs) => o.runs.map((r) => r.text)
  const each = (lists: Outputs[], room: number) =>
    shares(lists, room).map(({ now, rest }) => [texts(now), texts(rest)])
  const three = said("aaaa", "bbbb", "cccc")

  test("oldest first, as far as the room goes; the oldest of all always fits", () => {
    expect(each([three], 9)).toEqual([[["aaaa", "bbbb"], ["cccc"]]])
    expect(each([three], 12)).toEqual([[["aaaa", "bbbb", "cccc"], []]])
    expect(each([three], 1)).toEqual([[["aaaa"], ["bbbb", "cccc"]]])
    expect(each([NONE], 1)).toEqual([[[], []]])
  })

  test("of several wakes the oldest too, whichever wake's: one that says much keeps no other waiting", () => {
    const late = added(NONE, "late", at + MIN + 1)
    expect(each([three, late], 12)).toEqual([
      [["aaaa", "bbbb"], ["cccc"]],
      [["late"], []],
    ])
    // what is too long waits, and what comes after it of the same wake
    const long = added(added(NONE, "x".repeat(9), at + 1), "y", at + 2)
    expect(each([three, long], 9)).toEqual([
      [["aaaa", "bbbb"], ["cccc"]],
      [[], ["x".repeat(9), "y"]],
    ])
  })

  test("how many are left out is told once, with the wake's oldest", () => {
    const [some] = shares([{ ...three, left: 4 }], 5)
    expect([some!.now.left, some!.rest.left]).toEqual([4, 0])
    const [, none] = shares(
      [said("a"), { left: 4, runs: added(NONE, "long", at + 1).runs }],
      2,
    )
    expect([none!.now.left, none!.rest.left]).toEqual([0, 4])
  })
})

describe("its lines", () => {
  test("one of now, one from before, and nothing", () => {
    expect(lines(NONE)).toBe("")
    expect(lines(said("a\nb"), NONE, at + MIN - 1)).toBe(
      "Its check said:\n> a\n> b",
    )
    expect(lines(said("a"), NONE, at + MIN)).toBe(
      "Its check said, at 2026-10-28 12:00 UTC:\n> a",
    )
  })

  test("several, the same ones counted; more to come; some left out", () => {
    const o = { ...said("a", "b", "b", "c", "c", "c"), left: 1 }
    expect(lines(o, said("d"))).toBe(
      [
        "Its check said, in 6 runs:",
        "At 2026-10-28 12:00 UTC:",
        "> a",
        "At 2026-10-28 12:01 UTC, and once more at 2026-10-28 12:02 UTC:",
        "> b",
        "At 2026-10-28 12:03 UTC, and 2 more times until 2026-10-28 12:05 UTC:",
        "> c",
        "(1 older run is left out: at most 200 different outputs are kept.)",
        "(1 more run waits: the next prompt has it.)",
      ].join("\n"),
    )
    expect(lines(said("a"), said("d", "e"))).toEndWith(
      "(2 more runs wait: the next prompt has them.)",
    )
  })
})
