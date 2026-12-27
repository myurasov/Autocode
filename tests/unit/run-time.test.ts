import { expect, test } from "bun:test"
import {
  Pace,
  stopHour,
  TIME_HALF,
  TIME_LAST,
  TIME_LATE,
  timeLevel,
} from "../../server/src/run-time.ts"

const MIN = 60_000

test("how far a run's time is over: half, three quarters, the last call", () => {
  const at = (age: number, lead = 0) => timeLevel(180 * MIN, age * MIN, lead)
  expect([0, 89, 90, 134, 135, 161, 162, 180, 200].map((m) => at(m))).toEqual([
    0,
    0,
    TIME_HALF,
    TIME_HALF,
    TIME_LATE,
    TIME_LATE,
    TIME_LAST,
    TIME_LAST,
    TIME_LAST,
  ])
  // earlier for slow steps, at most a quarter of the limit
  expect(at(155, 24 * MIN)).toBe(TIME_LATE)
  expect(at(156, 24 * MIN)).toBe(TIME_LAST)
  expect(at(134, 100 * MIN)).toBe(TIME_HALF)
  expect(at(135, 100 * MIN)).toBe(TIME_LAST)
})

test("a run's usual step: the middle one of its last five, none before three", () => {
  const pace = new Pace()
  const steps = (...minutes: number[]) => {
    for (const m of minutes) {
      now += m * MIN
      pace.step("r", now)
    }
  }
  let now = 0
  expect(pace.usual("r")).toBe(0)
  pace.started("r", now)
  steps(50, 50)
  expect(pace.usual("r")).toBe(0)
  steps(2)
  expect(pace.usual("r")).toBe(50 * MIN)
  steps(3, 4)
  expect(pace.usual("r")).toBe(4 * MIN)
  steps(1, 1)
  expect(pace.usual("r")).toBe(2 * MIN)
  // four of them count too: the lower one of the middle
  const other = new Pace()
  other.started("r", 0)
  for (const at of [1, 3, 6, 10]) other.step("r", at * MIN)
  expect(other.usual("r")).toBe(2 * MIN)
})

test("the rest between two turns is no step; a run that ended is forgotten", () => {
  const pace = new Pace()
  // (when this one began is not known: it says no length)
  pace.step("r", 0)
  pace.step("r", MIN)
  pace.started("r", 200 * MIN)
  pace.step("r", 202 * MIN)
  pace.started("r", 300 * MIN)
  pace.step("r", 303 * MIN)
  pace.step("r", 307 * MIN)
  expect(pace.usual("r")).toBe(2 * MIN)
  pace.keep(new Set(["r"]))
  expect(pace.usual("r")).toBe(2 * MIN)
  pace.keep(new Set())
  expect(pace.usual("r")).toBe(0)
})

test("the hour of its end: with the day when that is another than today's, in the server's zone", () => {
  const at = Date.parse("2026-12-27T07:03:58Z")
  const now = Date.parse("2026-12-27T06:00:00Z")
  expect(stopHour(at, now, "UTC")).toBe("07:03 UTC")
  expect(stopHour(at, now, "America/Los_Angeles")).toBe("23:03 PST")
  expect(stopHour(at, now - 86_400_000, "America/Los_Angeles")).toBe(
    "2026-12-26 23:03 PST",
  )
  // midnight between them, there but not in UTC
  expect(stopHour(at + 3_600_000, now + 3_600_000, "America/Los_Angeles")).toBe(
    "2026-12-27 00:03 PST",
  )
})
