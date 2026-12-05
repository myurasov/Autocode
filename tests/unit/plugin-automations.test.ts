/*
 * OpenCode's automations are off for an agent (1.4.0; the owner, 2026-12-04:
 * "can we automatically disable automations for agents that register
 * themselves?"). OpenCode 2.4 gives every session automations, which
 * Autocode neither sees nor holds: one prompts an agent the owner paused.
 * The plugin refuses the tools that make an automation run in an agent's
 * session, and pauses the automations of the session at its registration
 * and when the agent is paused. Here: which tools, which automations, and
 * the pass that pauses them, against a stand-in for OpenCode's local API.
 */
import { describe, expect, test } from "bun:test"
import {
  ofSession,
  pausedText,
  pauseFor,
  REFUSAL,
  refusedTool,
} from "../../plugin/src/automations.ts"

const S = "ses_agent"
const LIST = "/api/experimental/automation"

// An automation as OpenCode 2.4.5 lists it (the fields the plugin reads).
const automation = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: `name of ${id}`,
  sessionID: S,
  status: "active",
  action: { type: "prompt", prompt: "tick" },
  ...more,
})

const status = (code: number, path: string) =>
  Object.assign(new Error(`OpenCode's local API answered ${code} to ${path}`), {
    status: code,
  })

// OpenCode's local API with these automations; `fail` makes a call fail.
function opencode(
  list: any[],
  fail: (method: string, path: string) => Error | undefined = () => undefined,
) {
  const calls: string[] = []
  const call = async (method: string, path: string) => {
    calls.push(`${method} ${path}`)
    const err = fail(method, path)
    if (err) throw err
    if (method === "GET" && path === LIST) return list
    if (method === "GET" && path.startsWith(`${LIST}?sessionID=`)) {
      const session = decodeURIComponent(path.split("=")[1]!)
      return list.filter((a) => a.sessionID === session)
    }
    const paused = /^\/api\/experimental\/automation\/([^/]+)\/pause$/.exec(
      path,
    )
    if (method === "POST" && paused) {
      const a = list.find((x) => x.id === paused[1])
      if (!a) throw status(404, path)
      a.status = "paused"
      return a
    }
    throw status(404, path)
  }
  return { call, calls }
}

describe("the tools an agent's session may not call", () => {
  test("the ones that make an automation run are refused, however OpenCode names them", () => {
    for (const tool of [
      "automation_create",
      "automation_resume",
      "automation.create",
      "automation.resume",
    ])
      expect(`${tool}: ${refusedTool(tool)}`).toBe(`${tool}: true`)
  })

  test("looking, pausing and deleting stay; no other tool is touched", () => {
    for (const tool of [
      "automation_list",
      "automation_pause",
      "automation_delete",
      "automation",
      "automation_create_more",
      "autocode_wake",
      "shell",
      "execute",
      "",
      undefined,
      7,
    ])
      expect(`${tool}: ${refusedTool(tool)}`).toBe(`${tool}: false`)
  })

  test("the refusal says why and what to use", () => {
    expect(REFUSAL).toBe(
      "OpenCode's automations are off for this session: it is an Autocode " +
        "agent. Use autocode_wake (action=set) for a prompt on a schedule: " +
        "the owner's pause and the daily cap hold it.",
    )
  })
})

describe("the automations of a session", () => {
  test("the ones it made, and the ones whose prompt goes to it", () => {
    expect(ofSession(automation("a"), S)).toBe(true)
    expect(
      ofSession(
        automation("b", { action: { type: "shell", command: "date" } }),
        S,
      ),
    ).toBe(true)
    expect(
      ofSession(
        automation("c", {
          sessionID: "ses_other",
          action: { type: "prompt", prompt: "x", to: { session: S } },
        }),
        S,
      ),
    ).toBe(true)
  })

  test("not another session's own, nor one for a new Subagent of another", () => {
    expect(ofSession(automation("d", { sessionID: "ses_other" }), S)).toBe(
      false,
    )
    expect(
      ofSession(
        automation("e", {
          sessionID: "ses_other",
          action: { type: "prompt", prompt: "x", to: { subagent: "build" } },
        }),
        S,
      ),
    ).toBe(false)
    expect(ofSession(undefined, S)).toBe(false)
    expect(ofSession({ id: "f" }, S)).toBe(false)
  })
})

describe("the pass that pauses a session's automations", () => {
  test("each active one of the session is paused once; the rest is left", async () => {
    const list = [
      automation("mine"),
      automation("mine-paused", { status: "paused" }),
      automation("theirs", { sessionID: "ses_other" }),
      automation("aimed", {
        sessionID: "ses_other",
        action: { type: "prompt", prompt: "x", to: { session: S } },
      }),
    ]
    const oc = opencode(list)
    const res = await pauseFor(oc.call, S)
    expect(res).toEqual({
      paused: [
        { id: "mine", name: "name of mine" },
        { id: "aimed", name: "name of aimed" },
      ],
    })
    expect(list.map((a) => `${a.id}:${a.status}`)).toEqual([
      "mine:paused",
      "mine-paused:paused",
      "theirs:active",
      "aimed:paused",
    ])
    expect(oc.calls.filter((c) => c.startsWith("POST"))).toEqual([
      `POST ${LIST}/mine/pause`,
      `POST ${LIST}/aimed/pause`,
    ])
    // a second pass finds nothing to do
    expect(await pauseFor(oc.call, S)).toEqual({ paused: [] })
  })

  test("one that cannot be paused is said, the others are paused", async () => {
    const list = [automation("one"), automation("two")]
    const oc = opencode(list, (method, path) =>
      method === "POST" && path.includes("/one/")
        ? status(500, path)
        : undefined,
    )
    const res = await pauseFor(oc.call, S)
    expect(res.paused).toEqual([{ id: "two", name: "name of two" }])
    expect(res.failed).toContain("one")
    expect(res.failed).toContain("500")
  })

  test("an OpenCode without automations (before 2.4): nothing, and no failure", async () => {
    const oc = opencode([], (_method, path) => status(404, path))
    expect(await pauseFor(oc.call, S)).toEqual({ paused: [] })
  })

  test("a list that cannot be read is a failure, not an exception", async () => {
    const oc = opencode([], (_method, path) => status(500, path))
    const res = await pauseFor(oc.call, S)
    expect(res.paused).toEqual([])
    expect(res.failed).toContain("500")
  })

  test("a list of another shape pauses nothing", async () => {
    const call = async () => ({ not: "a list" })
    expect(await pauseFor(call, S)).toEqual({ paused: [] })
  })
})

describe("what the register tool says of it", () => {
  test("nothing when nothing was paused", () => {
    expect(pausedText([])).toBe("")
  })

  test("one, and several, with their names", () => {
    expect(pausedText([{ id: "a", name: "nightly" }])).toBe(
      "OpenCode's automations are off for an agent: 1 automation of this " +
        'session was paused ("nightly"). Set wakes instead (autocode_wake ' +
        "action=set).",
    )
    expect(
      pausedText([
        { id: "a", name: "nightly" },
        { id: "b", name: "hourly" },
      ]),
    ).toBe(
      "OpenCode's automations are off for an agent: 2 automations of this " +
        'session were paused ("nightly", "hourly"). Set wakes instead ' +
        "(autocode_wake action=set).",
    )
  })
})
