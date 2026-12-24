/*
 * Calls that fail after they had begun to answer, and start again (spec,
 * Costs That No Cap Sees; 1.6.10): what the plugin counts. The messages are
 * as OpenCode 2.4.5 gives them (GET /api/session/ID/message).
 */
import { describe, expect, test } from "bun:test"
import {
  FAILING,
  FAILING_MS,
  Failing,
  failedCall,
} from "../../plugin/src/failing.ts"

const MODEL = { providerID: "cursor", id: "gpt-6.3-astra", variant: "medium" }
const message = (time: Record<string, number>, more = {}) => ({
  id: "msg_1",
  type: "assistant",
  model: MODEL,
  time: { created: 1000, ...time },
  error: { type: "provider.unknown", message: "Cursor run stalled" },
  ...more,
})
const answers = (...data: unknown[]) => {
  const asked: string[] = []
  return {
    asked,
    get: async (path: string) => {
      asked.push(path)
      return { data }
    },
  }
}

describe("a call that has just failed", () => {
  test("one that had begun to answer: how long it ran, and its model", async () => {
    const api = answers(message({ firstToken: 3000, completed: 604_000 }))
    expect(await failedCall(api.get, "ses_a", "msg_1")).toEqual({
      ms: 603_000,
      model: "cursor/gpt-6.3-astra",
    })
    expect(api.asked).toEqual([
      "/api/session/ses_a/message?type=assistant&limit=5&order=desc",
    ])
  })

  // The review: OpenCode has a new message for the next try, and it can be
  // there by the time the list is read.
  test("it is found by its ID, behind the message of the next try", async () => {
    const next = message({}, { id: "msg_2", time: { created: 700_000 } })
    const api = answers(
      next,
      message({ firstToken: 3000, completed: 604_000 }),
      message({ firstToken: 3000, completed: 9000 }, { id: "msg_0" }),
    )
    expect(await failedCall(api.get, "ses_a", "msg_1")).toMatchObject({
      ms: 603_000,
    })
    // which one it is has to be said
    expect(await failedCall(api.get, "ses_a", undefined)).toBeUndefined()
  })

  /*
   * The second review: a call that was refused before any answer is tried
   * again on the same message, which can have begun to answer by the time it
   * is read: it says no error then. And one whose cost OpenCode knows (an
   * answer that ended for no known reason) is no cost that nobody sees.
   */
  test("nor is one whose message is the next try's by now, or whose cost is known", async () => {
    const times = { firstToken: 3000, completed: 604_000 }
    for (const more of [{ error: undefined }, { cost: 0.5 }])
      expect(
        await failedCall(answers(message(times, more)).get, "ses_a", "msg_1"),
      ).toBeUndefined()
    // (a cost of $0 is none)
    expect(
      await failedCall(
        answers(message(times, { cost: 0 })).get,
        "ses_a",
        "msg_1",
      ),
    ).toMatchObject({ ms: 603_000 })
  })

  test("one that had not is none: a limit, an outage, a refusal; nor another message, or none", async () => {
    for (const data of [
      [message({ completed: 6000 })],
      [message({ firstToken: 0, completed: 6000 })],
      [message({ firstToken: 3000, completed: 6000 }, { id: "msg_2" })],
      [message({ firstToken: 3000 }, { time: undefined })],
      [],
      [null],
    ])
      expect(
        await failedCall(answers(...data).get, "ses_a", "msg_1"),
      ).toBeUndefined()
    expect(
      await failedCall(async () => undefined, "ses_a", "msg_1"),
    ).toBeUndefined()
    // what OpenCode does not name is still told of
    expect(
      await failedCall(
        answers(message({ firstToken: 2000 }, { model: undefined })).get,
        "ses_a",
        "msg_1",
      ),
    ).toEqual({ ms: 0 })
  })
})

describe("so many in a row", () => {
  test("the third is told of, once, with how long they ran in all; a step that ends well starts the count anew", () => {
    const f = new Failing()
    expect(FAILING).toBe(3)
    expect(f.failed("ses_a", 100)).toBeUndefined()
    expect(f.failed("ses_a", 200)).toBeUndefined()
    expect(f.failed("ses_b", 5)).toBeUndefined()
    expect(f.failed("ses_a", 300)).toEqual({ calls: 3, ms: 600 })
    expect(f.failed("ses_a", 400)).toBeUndefined()
    f.over("ses_a")
    expect(f.failed("ses_a", 1)).toBeUndefined()
    expect(f.failed("ses_a", 1)).toBeUndefined()
    expect(f.failed("ses_a", 1)).toEqual({ calls: 3, ms: 3 })
    expect(f.size).toBe(2)
    f.clear()
    expect(f.size).toBe(0)
  })

  /*
   * The review: a provider that lets a call stall for an hour before it
   * gives up would have to do so three times, past any run's time limit.
   */
  test("or fewer, once they ran for 30 minutes in all", () => {
    const f = new Failing()
    expect(FAILING_MS).toBe(1_800_000)
    expect(f.failed("ses_a", 3_600_000)).toEqual({ calls: 1, ms: 3_600_000 })
    // told of: not again before a step ends well
    expect(f.failed("ses_a", 1)).toBeUndefined()
    expect(f.failed("ses_a", 1)).toBeUndefined()
    expect(f.failed("ses_b", 900_000)).toBeUndefined()
    expect(f.failed("ses_b", 900_000)).toEqual({ calls: 2, ms: 1_800_000 })
  })
})
