/*
 * What autocode_message and autocode_me say of messages that are not urgent
 * and of answers wanted by an hour (1.7.0).
 */
import { expect, test } from "bun:test"
import { runMe, runMessage } from "../../plugin/src/tools.ts"

const ME = {
  registered: true,
  agent: { id: "a:b", description: "", paused: "" },
  session: { id: "ses_1", busy: true },
  host: { machine: "m", online: true },
  server: {
    id: "s",
    time: "2026-12-28T06:00:00.000Z",
    timezone: "America/Los_Angeles",
  },
  settings: { "agent.min_interval": "1m", "agent.max_tool_wait": "5m" },
  wakes: [],
  waiting: 0,
  locks: { held: [], queued: [] },
}
const calls: any[] = []
const answer =
  (res: any, me: any = {}) =>
  async (method: string, path: string, body?: unknown): Promise<any> => {
    calls.push([method, path, body])
    return path === "/v1/me" ? { ...ME, ...me } : res
  }

test("send passes them on, and says when it comes and until when an answer is waited for", async () => {
  calls.length = 0
  const sent = await runMessage(
    {
      action: "send",
      to: "t:x",
      text: "Hi.",
      buffer: true,
      replaces: "m_1",
    },
    answer({
      recipients: ["t:x"],
      messages: [
        { id: "m_2", to: "t:x", kept_until: "2026-12-28T06:10:00.000Z" },
      ],
      replaced: { id: "m_1", taken_back: true },
    }) as any,
  )
  expect(calls[0]).toEqual([
    "POST",
    "/v1/messages",
    { to: "t:x", text: "Hi.", buffer: true, replaces: "m_1" },
  ])
  expect(sent).toBe(
    "Sent to t:x (m_2). Kept as not urgent: it comes with others, by " +
      "2026-12-27 22:10 PST, or after a turn that runs then. m_1 is taken " +
      "back.",
  )
  calls.length = 0
  const asked = await runMessage(
    {
      action: "send",
      to: "t:x",
      text: "Hi?",
      buffer: false,
      answer_by: "40m",
      remind: true,
    },
    answer({
      recipients: ["t:x"],
      messages: [
        { id: "m_3", to: "t:x", answer_by: "2026-12-28T06:40:00.000Z" },
      ],
      replaced: { id: "m_1", taken_back: false },
    }) as any,
  )
  expect(calls[0][2]).toEqual({
    to: "t:x",
    text: "Hi?",
    buffer: false,
    answer_by: "40m",
    remind: true,
  })
  expect(asked).toBe(
    "Sent to t:x (m_3). Without an answer (a message with reply_to) by " +
      "2026-12-27 22:40 PST you are told. m_1 was delivered already: it stays.",
  )
})

test("close says what became of a message to an agent", async () => {
  const close = (res: any) =>
    runMessage({ action: "close", id: "m_1", text: "why" }, answer(res) as any)
  const message = { id: "m_1", to: "t:x", state: "processed" }
  expect(await close({ message, taken_back: true })).toBe(
    "Took back m_1: t:x does not get it.",
  )
  expect(
    await close({ message, taken_back: false, deadline_ended: true }),
  ).toBe("You wait no more for an answer to m_1; t:x has the message.")
  const ended = (state: string) =>
    close({
      message: { ...message, state },
      taken_back: false,
      deadline_ended: true,
    })
  expect(await ended("dropped")).toEndWith("it was dropped before t:x got it.")
  expect(await ended("queued")).toEndWith("it is on its way to t:x.")
})

test("send says of a replaced one what became of it", async () => {
  const says = async (state: string) =>
    runMessage(
      { action: "send", to: "t:x", text: "Hi.", replaces: "m_1" },
      answer({
        recipients: ["t:x"],
        messages: [{ id: "m_2", to: "t:x" }],
        replaced: { id: "m_1", taken_back: false, state },
      }) as any,
    )
  expect(await says("processed")).toEndWith(
    " m_1 was delivered already: it stays.",
  )
  expect(await says("queued")).toEndWith(
    " m_1 is on its way already: it stays.",
  )
  expect(await says("dropped")).toEndWith(
    " m_1 was taken back or dropped before.",
  )
})

test("status says how many are not urgent, and who waits for whose answer", async () => {
  const text = await runMe(
    { action: "status" },
    answer(null, {
      waiting: 3,
      kept: 2,
      kept_until: "2026-12-28T06:10:00.000Z",
      answers: {
        mine: [
          {
            id: "m_1",
            to: "t:x",
            subject: "s",
            by: "2026-12-28T06:40:00.000Z",
          },
        ],
        others: [
          {
            id: "m_2",
            from: "t:y",
            subject: "",
            by: "2026-12-28T07:00:00.000Z",
          },
        ],
      },
    }) as any,
  )
  expect(text).toContain(
    "Messages waiting: 3 (2 not urgent: they come by 2026-12-27 22:10 PST). " +
      "See autocode_message list or read.",
  )
  expect(text).toContain(
    'Answers you wait for: m_1 to t:x ("s") by 2026-12-27 22:40 PST. One ' +
      "that you need no more: autocode_message action=close id=ID.",
  )
  expect(text).toContain(
    "Others wait for your answer: m_2 from agent t:y by 2026-12-27 23:00 " +
      "PST. Answer with autocode_message action=send reply_to=ID.",
  )
  // past its time: a turn runs, this one
  const late = await runMe(
    { action: "status" },
    answer(null, {
      waiting: 1,
      kept: 1,
      kept_until: "2026-12-28T05:50:00.000Z",
    }) as any,
  )
  expect(late).toContain(
    "Messages waiting: 1 (all not urgent: they come after this turn).",
  )
  const plain = await runMe({ action: "status" }, answer(null) as any)
  expect(plain).not.toContain("Answers you wait for")
})
