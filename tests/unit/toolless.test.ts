/*
 * The providers on which a session has none of Autocode's tools (1.6.0;
 * the owner, 2026-12-19: "implement 2,3,6", of "warn when a row's
 * substitute is on a provider where Autocode's tools are absent, as on
 * Cursor"). Found 2026-12-18: on that provider the model works with the
 * provider's own tools only.
 */
import { expect, test } from "bun:test"
import { TOOLLESS_PROVIDERS, toolless, toollessWarning } from "@autocode/shared"

test("the list: cursor", () => {
  expect([...TOOLLESS_PROVIDERS]).toEqual(["cursor"])
})

test("a model is on such a provider by the first part of its ID", () => {
  expect(toolless("cursor/gpt-9")).toBe(true)
  expect(toolless("cursor/a/b")).toBe(true)
  for (const model of [
    "gw/cursor",
    "gw/cursor/gpt-9",
    "cursors/gpt-9",
    "Cursor/gpt-9",
    "cursor",
    "",
  ])
    expect(toolless(model), model).toBe(false)
  for (const none of [undefined, null, 5])
    expect(toolless(none as any)).toBe(false)
})

test("the warning names the model and its provider, and says what an agent there cannot do", () => {
  expect(toollessWarning("cursor/gpt-9")).toBe(
    "cursor/gpt-9 is on the provider cursor, where a session has none of " +
      "Autocode's tools: an agent that goes on with it still gets " +
      "Autocode's prompts, but cannot answer a message, write to you, set " +
      "a wake, take a lock or ask for an approval.",
  )
})
