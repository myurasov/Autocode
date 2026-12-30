/*
 * Which OpenCode plugin serves a provider's models, and whether it gives
 * them Autocode's tools (1.8.4; the owner, 2026-12-30: "to be clear, models
 * on oficcial cursor plugin stil cant use autocode toools"). Two plugins
 * register the provider cursor: its name alone says nothing.
 */
import { expect, test } from "bun:test"
import { passesTools } from "@autocode/shared"

test("the package that gives Cursor's models OpenCode's tools, as OpenCode's list names it", () => {
  for (const name of [
    "aisdk:cursor-opencode-provider",
    "cursor-opencode-provider",
    "aisdk:cursor-opencode-provider@0.11.0",
    "aisdk:cursor-opencode-provider@latest",
    "aisdk:file:///home/a/plugins/cursor-opencode-provider@0.11.0-p2/cursor-opencode-provider/dist/index.js",
    "aisdk:file:///home/a/.cache/npm/x/node_modules/cursor-opencode-provider/dist/index.js",
    "aisdk:file:///C:/Users/a/node_modules/cursor-opencode-provider/dist/index.js",
    "aisdk:file:///Users/a%20b/node_modules/cursor-opencode-provider/dist/index.js",
  ])
    expect(passesTools(name), name).toBe(true)
})

test("the other Cursor plugin, and a name that only looks like it, do not", () => {
  for (const name of [
    "aisdk:@stablekernel/opencode-cursor@0.10.3",
    "@stablekernel/opencode-cursor",
    "aisdk:file:///home/a/node_modules/@stablekernel/opencode-cursor/dist/index.js",
    // the package counts, not a folder that it happens to lie in
    "aisdk:file:///home/a/cursor-opencode-provider/node_modules/@stablekernel/opencode-cursor/dist/index.js",
    "aisdk:my-cursor-opencode-provider",
    "aisdk:cursor-opencode-provider-old",
    "aisdk:@someone/cursor-opencode-provider",
    "aisdk:file:///home/a/node_modules/@someone/cursor-opencode-provider/dist/index.js",
    // the review of 1.8.4: another package in a folder of that name, or
    // under that name
    "aisdk:file:///home/a/cursor-opencode-provider/opencode-cursor/dist/index.js",
    "aisdk:file:///home/a/cursor-opencode-provider/index.js",
    "aisdk:cursor-opencode-provider@npm:@stablekernel/opencode-cursor",
    // the second look: an address that leaves the package's dist again
    "aisdk:file:///home/a/cursor-opencode-provider/dist/node_modules/other/index.js",
    "aisdk:file:///home/a/cursor-opencode-provider/dist/packages/other/index.js",
    "aisdk:file:///home/a/cursor-opencode-provider/dist/../../other/index.js",
    "aisdk:file:///home/a/cursor-opencode-provider/dist/..",
    "aisdk:file:///home/a/cursor-opencode-provider/other/index.js",
    "aisdk:file:///home/a/node_modules/%40someone/cursor-opencode-provider/dist/index.js",
    "aisdk:file:///home/a/other/index.js?x=/cursor-opencode-provider/dist/index.js",
    "aisdk:file:///home/a/other/index.js#/cursor-opencode-provider/dist/index.js",
    "",
  ])
    expect(passesTools(name), name).toBe(false)
})

test("what is no name is no package", () => {
  for (const none of [undefined, null, 7, {}, []])
    expect(passesTools(none as any)).toBe(false)
})
