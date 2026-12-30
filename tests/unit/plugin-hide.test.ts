/*
 * Autocode's tokens are hidden in what a session reads (1.8.3; the owner,
 * 2026-12-30: "a", to a list with "tokens hidden in tool output"): a job's
 * prompt had its agent print the environment, and the token stayed in the
 * kept session.
 */
import { describe, expect, test } from "bun:test"
import { runCheck } from "../../plugin/src/checks.ts"
import { HIDDEN, hideInMessages, hideTokens } from "../../plugin/src/hide.ts"
import { newToken } from "../../server/src/tokens.ts"
import { newLinkToken } from "../../shared/src/link.ts"

// (made up: 43 characters with a capital, a small letter, "-" and "_")
const BODY = `${"Ab1-_".repeat(8)}xyw`
const T = `acs_${BODY}`

describe("a token in a text", () => {
  test("every kind that Autocode makes goes, wherever it stands", () => {
    for (const kind of ["admin", "consumer", "session"] as const)
      for (let i = 0; i < 50; i++)
        expect(hideTokens(`a=${newToken(kind)}\n`)).toBe(`a=${HIDDEN}\n`)
    expect(hideTokens(newLinkToken())).toBe(HIDDEN)
    expect(hideTokens(`"${T}","${T}"`)).toBe(`"${HIDDEN}","${HIDDEN}"`)
    // a colour in front of it, and a file's name behind
    expect(hideTokens(`\x1b[32m${T}\x1b[0m ${T}.txt`)).toBe(
      `\x1b[32m${HIDDEN}\x1b[0m ${HIDDEN}.txt`,
    )
  })

  test("what only looks like one stays: names, another length, one kind of letters", () => {
    for (const text of [
      `acc_${"a".repeat(43)}`,
      `acc_${"gradient_accumulation_steps".padEnd(43, "x")}`,
      `ACC_${"A".repeat(43)}`,
      // a model's name: 32 bytes never end in a "9"
      "acc_ConvNeXtBase_lr3e-4_bs64_seed42_fold0_ema99",
      `acs_${"A".repeat(43)}`,
      `${T}x`,
      `acs_${BODY.slice(1)}`,
      `acx_${BODY}`,
      "acc_loss acl_policy aca_",
      "",
    ])
      expect(hideTokens(text)).toBe(text)
  })
})

describe("a tool's result", () => {
  test("in its texts and its data; the rest and the original stay as they are", () => {
    const image = { type: "file", uri: "data:image/png;base64,AAAA" }
    const was = {
      output: { exitCode: 0, output: `x ${T}`, list: [1, null, T] },
      content: [{ type: "text", text: T }, image],
      metadata: { truncated: false },
    }
    const now = hideTokens(was)
    expect(now).toEqual({
      output: { exitCode: 0, output: `x ${HIDDEN}`, list: [1, null, HIDDEN] },
      content: [{ type: "text", text: HIDDEN }, image],
      metadata: { truncated: false },
    })
    expect(was.output.output).toBe(`x ${T}`)
    expect(now.content[1]).toBe(image)
    expect(now.metadata).toBe(was.metadata)
  })

  test("one without a token is the same object; bytes and nothing too", () => {
    const was = { output: ["a", { b: 1 }], content: [] }
    expect(hideTokens(was)).toBe(was)
    const bytes = new TextEncoder().encode(T)
    expect(hideTokens(bytes)).toBe(bytes)
    expect(hideTokens(undefined)).toBeUndefined()
    expect(hideTokens(null)).toBeNull()
  })

  test("an instance of a class stays one", () => {
    class Part {
      constructor(readonly text: string) {}
    }
    const now = hideTokens({ content: [new Part(T)] })
    expect(now.content[0]).toBeInstanceOf(Part)
    expect(now.content[0]!.text).toBe(HIDDEN)
  })
})

test("a check's output is cut after its tokens are hidden: no half of one is left", async () => {
  const out = await runCheck({
    command: `printf 'x=%s' '${T}'`,
    directory: "/",
    timeoutMs: 5000,
    outputLimit: 2 + T.length - 1,
    env: process.env,
  })
  expect(out.output).toBe(`x=${HIDDEN}`)
})

describe("the messages of a request", () => {
  const user = (text: string) => ({
    role: "user",
    content: [{ type: "text", text }],
  })
  const END = `<background-result kind="shell">\n${T}\n</background-result>`

  test("the ends of background work, and a person's own command, are shown without it", () => {
    const shell = `The following shell command was executed by the user:\n${END}`
    const was = [user("go"), user(END), user(shell)]
    expect(hideInMessages(was)).toEqual([
      user("go"),
      user(END.replace(T, HIDDEN)),
      user(shell.replace(T, HIDDEN)),
    ])
    expect(was[1]).toEqual(user(END))
  })

  test("what a person typed and the model wrote stays, and nothing is copied then", () => {
    const was = [
      user(`use ${T}`),
      user(`what is <background-result> with ${T}?`),
      { role: "assistant", content: [{ type: "text", text: T }] },
      { role: "assistant", content: [{ type: "text", text: END }] },
      { role: "tool", content: [{ type: "tool-result", result: T }] },
      user('<background-result kind="shell">\nok\n</background-result>'),
      { role: "user", content: `plain ${T}` },
      { role: "user" },
    ]
    expect(hideInMessages(was)).toBe(was)
  })
})
