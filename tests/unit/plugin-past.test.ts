/*
 * A session's earlier steps, as the plugin reads them from OpenCode's records
 * (spec, Costs and Caps: Before a session registered): the assistant and
 * compaction messages of the session and of its Subagents' sessions, page by
 * page through OpenCode's local API, reported in batches; and a compaction's
 * cost when its turn ends. Since 1.6.7 also whether somebody typed into a
 * job run's session, before it is deleted.
 */
import { describe, expect, test } from "bun:test"
import {
  account,
  childSessions,
  compactionSteps,
  stepsOf,
  typedThere,
} from "../../plugin/src/past.ts"

// A message of OpenCode 2.3.0, as GET /api/session/{id}/message gives it.
const assistant = (id: string, completed: number, cost?: number) => ({
  id,
  type: "assistant",
  time: { created: completed - 5000, completed },
  ...(cost === undefined ? {} : { cost }),
  tokens: { input: 2, output: 600 },
})
const compaction = (id: string, created: number, cost?: number) => ({
  id,
  type: "compaction",
  time: { created },
  status: cost === undefined ? "running" : "completed",
  ...(cost === undefined ? {} : { cost }),
})

/*
 * OpenCode's local API, played: sessions with their messages by type, pages
 * of `limit`, the next page by cursor.next, and never `order` with a cursor.
 */
function opencode(
  sessions: Record<string, { parent?: string; messages: any[] }>,
) {
  const asked: string[] = []
  const get = async (path: string): Promise<any> => {
    asked.push(path)
    const url = new URL(path, "http://local")
    const q = url.searchParams
    if (q.has("cursor") && q.has("order"))
      throw new Error("400: a cursor with an order")
    const limit = Number(q.get("limit") ?? 50)
    const from = q.has("cursor") ? Number(atob(q.get("cursor")!)) : 0
    let all: any[]
    if (url.pathname === "/api/session") {
      all = Object.entries(sessions)
        .filter(([, s]) => s.parent === q.get("parentID"))
        .map(([id]) => ({ id }))
    } else {
      const id = decodeURIComponent(url.pathname.split("/")[3] ?? "")
      const session = sessions[id]
      if (!session) throw new Error("404")
      // newest first, as order=desc asks
      all = session.messages
        .filter((m) => m.type === q.get("type"))
        .slice()
        .reverse()
    }
    const page = all.slice(from, from + limit)
    const more = from + limit < all.length
    return {
      data: page,
      cursor: more ? { next: btoa(String(from + limit)) } : {},
    }
  }
  return { get, asked }
}

describe("a page of messages", () => {
  test("a step is a message with a cost: its ID, when it ended, its dollars", () => {
    expect(
      stepsOf([
        assistant("msg_1", 1000, 0.25),
        // still running: no cost yet
        assistant("msg_2", 2000),
        compaction("msg_3", 3000, 0.4),
        { id: "msg_4", type: "assistant", time: {}, cost: 1 },
        { id: "msg_5", type: "assistant", time: { created: 5 }, cost: -1 },
        { id: 6, type: "assistant", time: { created: 5 }, cost: 1 },
        { id: "msg_7", type: "assistant", time: { created: 5 }, cost: "1" },
        null,
      ]),
    ).toEqual([
      ["msg_1", 1000, 0.25],
      ["msg_3", 3000, 0.4],
    ])
  })
})

describe("a session's Subagents", () => {
  test("its own and theirs, five levels deep, through every page", async () => {
    const sessions: Record<string, { parent?: string; messages: any[] }> = {
      ses_top: { messages: [] },
    }
    for (let i = 0; i < 5; i++)
      sessions[`ses_k${i}`] = { parent: "ses_top", messages: [] }
    sessions.ses_g = { parent: "ses_k0", messages: [] }
    let parent = "ses_g"
    for (let level = 3; level <= 7; level++) {
      sessions[`ses_l${level}`] = { parent, messages: [] }
      parent = `ses_l${level}`
    }
    const oc = opencode(sessions)
    const found = await childSessions(oc.get, "ses_top", 2)
    expect(found.sort()).toEqual(
      [
        "ses_g",
        "ses_k0",
        "ses_k1",
        "ses_k2",
        "ses_k3",
        "ses_k4",
        "ses_l3",
        "ses_l4",
        "ses_l5",
      ].sort(),
    )
    // pages of two: the next by its cursor
    expect(oc.asked.filter((p) => p.includes("parentID=ses_top")).length).toBe(
      3,
    )
  })

  test("a list that fails counts as none", async () => {
    const get = async () => {
      throw new Error("500")
    }
    expect(await childSessions(get, "ses_top")).toEqual([])
  })
})

/*
 * 1.6.7: a failed run's session is deleted once its day is over, unless
 * somebody typed there. Looked for in OpenCode's records, every page of
 * them: a session's context has only what follows its last compaction.
 */
describe("whether somebody typed into a run's session", () => {
  const ENDED = 1_000_000
  const OWN = "msg_019b51c40a0f43b45feaa595"
  const user = (id: string, created = 1) => ({
    id,
    type: "user",
    time: { created },
  })
  const theirs = "msg_01a21e50bc9fABCDefgh123456"
  const top = (...messages: any[]) => ({ ses_top: { messages } })
  const sub = (...messages: any[]) => ({
    ses_top: { messages: [user(OWN)] },
    ses_sub: { parent: "ses_top", messages: [] as any[] },
    ses_deep: { parent: "ses_sub", messages },
  })
  const look = (sessions: any, limit?: number) =>
    typedThere(opencode(sessions).get, "ses_top", ENDED, limit)

  test("Autocode's own prompts are nobody's; a prompt under another ID is somebody's, whenever it was; so is a ! command", async () => {
    expect(await look(top(user(OWN), assistant("msg_a", 5)))).toBe(false)
    expect(await look(top())).toBe(false)
    expect(await look(top(user(OWN), user(theirs)))).toBe(true)
    expect(await look(top(user(OWN), { id: "msg_s", type: "shell" }))).toBe(
      true,
    )
    expect(await look(top({ type: "user" }))).toBe(true)
  })

  // what OpenCode 2.4.5 writes into a session as a synthetic message
  const note = (metadata?: unknown, text = "A note.", created = 5) => ({
    id: "msg_01a21e50bc9fABCDefgh654321",
    type: "synthetic",
    text,
    ...(metadata ? { metadata } : {}),
    time: { created },
  })
  const BY_ITSELF = [
    note({ source: "shell", shellID: "sh_1", jobID: "sh_1" }),
    note({ source: "subagent", childID: "ses_c", agent: "general" }),
    note({ source: "generate_image", path: "/work/x.png" }),
    note({ source: "generate_video", path: "/work/x.mp4" }),
    note({ source: "codemode", jobID: "job_1" }),
    note({ source: "durable", jobID: "job_2" }),
    // a push or a pull request of the session's, watched for it
    note({ source: "console.watch", events: ["e_1"] }),
    note({ notice: "restart" }),
    note({ instruction: { paths: ["/work/sub/AGENTS.md"] } }),
    note(
      undefined,
      "Your last response hit the output token limit (stop reason: " +
        "length). Do not apologize, recap, or repeat yourself.",
    ),
  ]
  const BY_SOMEBODY = [
    note({ source: "goal", goalID: "g_1" }),
    note(
      undefined,
      "User requested that active blocking work be moved to the background.",
    ),
    // what is not known may be somebody's
    note({ source: "not known" }),
    note({ notice: "not known" }),
    note({ instruction: null }),
    note(),
    { id: "msg_k", type: "skill", skill: "x", time: { created: 5 } },
    // a command that somebody ran with !, whatever stands beside it
    {
      id: "msg_c",
      type: "shell",
      metadata: { source: "shell", background: true },
      time: { created: 5 },
    },
  ]

  test("what OpenCode writes there by itself is nobody's; a goal, a skill, work moved to the background and any note it does not know are somebody's", async () => {
    for (const own of BY_ITSELF)
      expect(await look(top(user(OWN), own)), JSON.stringify(own)).toBe(false)
    for (const theirs of BY_SOMEBODY)
      expect(await look(top(user(OWN), theirs)), JSON.stringify(theirs)).toBe(
        true,
      )
  })

  test("so in a Subagent's session, whenever it was", async () => {
    for (const own of BY_ITSELF)
      expect(await look(sub(user(theirs), own)), JSON.stringify(own)).toBe(
        false,
      )
    for (const message of [
      ...BY_SOMEBODY,
      { id: "msg_s", type: "shell", time: { created: 5 } },
    ])
      expect(await look(sub(message)), JSON.stringify(message)).toBe(true)
  })

  test("on any page: also what came before a compaction", async () => {
    const many = Array.from({ length: 9 }, () => user(OWN, 50))
    const messages = [user(theirs), compaction("msg_c", 10, 0.1), ...many]
    expect(await look(top(...messages), 2)).toBe(true)
  })

  test("in a Subagent's session the run's agent wrote the prompts: only one from after the run's end is somebody's", async () => {
    expect(await look(sub(user(theirs, ENDED - 1)))).toBe(false)
    expect(await look(sub(user(theirs, ENDED)))).toBe(false)
    expect(await look(sub(user(theirs, ENDED + 1)))).toBe(true)
    // one that says no time may be from any
    expect(await look(sub({ id: theirs, type: "user" }))).toBe(true)
  })

  test("what cannot be read is not taken for unused", async () => {
    const oc = opencode(sub(user(theirs, 1)))
    for (const broken of [
      "/api/session/ses_top/message",
      "/api/session?parentID=ses_top",
      "/api/session/ses_deep/message",
    ]) {
      const get = async (path: string) => {
        if (path.startsWith(broken)) throw new Error("500")
        return oc.get(path)
      }
      await expect(typedThere(get, "ses_top", ENDED), broken).rejects.toThrow(
        "500",
      )
    }
  })
})

describe("an answer that is no list", () => {
  test("is not taken for an empty one before a session is deleted", async () => {
    const oc = opencode({
      ses_top: { messages: [] },
      ses_sub: { parent: "ses_top", messages: [] },
    })
    for (const path of [
      "/api/session/ses_top/message",
      "/api/session?parentID=ses_top",
      "/api/session/ses_sub/message",
    ])
      for (const body of [{}, null, { data: {} }, { messages: [] }, "none"]) {
        const get = async (asked: string) =>
          asked.startsWith(path) ? body : oc.get(asked)
        await expect(
          typedThere(get, "ses_top", 1),
          `${path}: ${JSON.stringify(body)}`,
        ).rejects.toThrow("no list")
      }
    expect(await typedThere(oc.get, "ses_top", 1)).toBe(false)
  })
})

describe("accounting for a session", () => {
  test("every step of the session and its Subagents, compactions too, in batches; it says how much it read", async () => {
    const oc = opencode({
      ses_top: {
        messages: [
          assistant("msg_1", 1000, 1),
          { id: "msg_u", type: "user", time: { created: 1500 } },
          assistant("msg_2", 2000, 2),
          compaction("msg_c", 2500, 0.5),
          assistant("msg_3", 3000, 3),
          assistant("msg_4", 4000),
        ],
      },
      ses_kid: {
        parent: "ses_top",
        messages: [assistant("msg_k1", 2100, 0.25)],
      },
      ses_other: { messages: [assistant("msg_x", 1, 9)] },
    })
    const sent: unknown[][] = []
    const result = await account(
      oc.get,
      "ses_top",
      (steps) => {
        sent.push(steps)
      },
      { limit: 2, batch: 3 },
    )
    expect(result).toEqual({ steps: 5, usd: 6.75, sessions: 2 })
    expect(sent.map((b) => b.length)).toEqual([3, 2])
    expect(sent.flat()).toEqual([
      ["msg_3", 3000, 3],
      ["msg_2", 2000, 2],
      ["msg_1", 1000, 1],
      ["msg_c", 2500, 0.5],
      ["msg_k1", 2100, 0.25],
    ])
    // the first page asks for an order, the later ones only for the cursor
    const pages = oc.asked.filter((p) =>
      p.startsWith("/api/session/ses_top/message?type=assistant"),
    )
    expect(pages.length).toBe(2)
    expect(pages[0]).toContain("order=desc")
    expect(pages[1]).toContain("cursor=")
    expect(pages[1]).not.toContain("order=")
  })

  test("only the steps before a time, when the server says one", async () => {
    const oc = opencode({
      ses_top: {
        messages: [
          assistant("msg_1", 1000, 1),
          assistant("msg_2", 2000, 2),
          assistant("msg_3", 3000, 3),
        ],
      },
    })
    const sent: unknown[][] = []
    const result = await account(
      oc.get,
      "ses_top",
      (steps) => {
        sent.push(steps)
      },
      { before: 2000 },
    )
    expect(result).toEqual({ steps: 1, usd: 1, sessions: 1 })
    expect(sent).toEqual([[["msg_1", 1000, 1]]])
  })

  test("a session whose messages cannot be read fails the whole: nothing half-counted is called whole", async () => {
    const get = async (path: string) => {
      if (path.startsWith("/api/session?")) return { data: [], cursor: {} }
      throw new Error("OpenCode's local API answered 500")
    }
    await expect(account(get, "ses_top", () => {})).rejects.toThrow("500")
  })

  test("a Subagent's session that went meanwhile is passed over", async () => {
    const oc = opencode({
      ses_top: { messages: [assistant("msg_1", 1000, 1)] },
    })
    const get = async (path: string) => {
      if (path.startsWith("/api/session?parentID=ses_top"))
        return { data: [{ id: "ses_gone" }], cursor: {} }
      return oc.get(path)
    }
    const result = await account(get, "ses_top", () => {})
    expect(result).toEqual({ steps: 1, usd: 1, sessions: 1 })
  })
})

describe("a compaction's cost", () => {
  test("the compactions from the turn's start on that have a cost", async () => {
    const oc = opencode({
      ses_top: {
        messages: [
          compaction("msg_c1", 1000, 0.3),
          assistant("msg_1", 5000, 1),
          compaction("msg_c2", 60_000, 0.4),
        ],
      },
    })
    expect(await compactionSteps(oc.get, "ses_top", 60_500)).toEqual([
      ["msg_c2", 60_000, 0.4],
    ])
    expect(await compactionSteps(oc.get, "ses_top", 0)).toEqual([
      ["msg_c2", 60_000, 0.4],
      ["msg_c1", 1000, 0.3],
    ])
  })

  test("one that has no cost yet is none yet", async () => {
    const oc = opencode({
      ses_top: { messages: [compaction("msg_c1", 1000)] },
    })
    expect(await compactionSteps(oc.get, "ses_top", 0)).toEqual([])
  })
})
