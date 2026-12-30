/*
 * A long text is kept with its start and its end (1.8.3): how a run's reply
 * ends counts too, as its result may be there.
 */
import { expect, test } from "bun:test"
import { middleOut } from "../../server/src/quote.ts"

test("a text that fits stays as it is", () => {
  expect(middleOut("abc", 3)).toBe("abc")
})

test("a longer one keeps its start and whole lines of its end, within the limit", () => {
  const text = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n")
  const out = middleOut(text, 10_000)
  expect(out.length).toBeLessThanOrEqual(10_000)
  expect(out.length).toBeGreaterThan(9900)
  expect(out).toStartWith("line 0\nline 1\n")
  expect(out).toMatch(
    /…\n\n\(\d+ characters left out\)\n\nline \d+\n[\s\S]*\nline 2999$/,
  )
})

test("an end with one long line first keeps that line's end, marked as cut, and no half of an emoji", () => {
  const out = middleOut(`${"😀".repeat(20_000)}\nlast`, 10_001)
  const [start, , end] = out.split("\n\n")
  expect(start).toMatch(/^(😀)+…$/)
  expect(end).toMatch(/^…(😀)+\nlast$/u)
  expect(out.length).toBeGreaterThan(9900)
})
