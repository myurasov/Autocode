/*
 * The efforts as levels (1.5.0, for the model fallback: "+1/+2/-1/-2 on
 * effort", the owner, 2026-12-12): an effort moved a number of steps along
 * the ladder, stopping at its ends; a name that is no level stays.
 */
import { expect, test } from "bun:test"
import { EFFORT_LADDER, shiftEffort } from "@autocode/shared"

test("the ladder, lowest first", () => {
  expect([...EFFORT_LADDER]).toEqual([
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ])
})

test("an effort moves along the ladder and stops at its ends; a name that is no level stays as it is", () => {
  expect(shiftEffort("high", 1)).toBe("xhigh")
  expect(shiftEffort("high", 2)).toBe("max")
  expect(shiftEffort("xhigh", 2)).toBe("max")
  expect(shiftEffort("max", 1)).toBe("max")
  expect(shiftEffort("medium", -1)).toBe("low")
  expect(shiftEffort("low", -2)).toBe("none")
  expect(shiftEffort("none", -2)).toBe("none")
  expect(shiftEffort("medium", 0)).toBe("medium")
  expect(shiftEffort("turbo", 2)).toBe("turbo")
  expect(shiftEffort("", 1)).toBe("")
})
