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

/*
 * 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the Russian layout, to
 * "Build a small 1.8.1? Six fixes for things seen live today"): 3 of one
 * agent's 10 answers came without reply_to and counted as none.
 */
test("send says who still waits for an answer that this message is not", async () => {
  const send = (res: any) =>
    runMessage(
      { action: "send", to: "t:x", text: "Card 3." },
      answer(res) as any,
    )
  const base = { recipients: ["t:x"], messages: [{ id: "m_9", to: "t:x" }] }
  expect(
    await send({
      ...base,
      asked: [
        {
          id: "m_1",
          from: "t:x",
          subject: "which card?",
          by: "2026-12-28T06:40:00.000Z",
        },
      ],
    }),
  ).toBe(
    "Sent to t:x (m_9). This is NOT an answer: t:x waits for your answer " +
      'to m_1 ("which card?") by 2026-12-27 22:40 PST. If it was meant as ' +
      "that answer, send it again with reply_to=m_1; one message answers " +
      "one question.",
  )
  expect(
    await send({
      recipients: ["t:x", "t:y"],
      messages: [
        { id: "m_8", to: "t:x" },
        { id: "m_9", to: "t:y" },
      ],
      asked: [
        { id: "m_1", from: "t:x", subject: "", by: "2026-12-28T06:40:00.000Z" },
        { id: "m_2", from: "t:y", subject: "", by: "2026-12-28T07:00:00.000Z" },
      ],
    }),
  ).toBe(
    "Sent to t:x, t:y (m_8, m_9). This is NOT an answer: t:x waits for " +
      "your answer to m_1 by 2026-12-27 22:40 PST; t:y waits for your " +
      "answer to m_2 by 2026-12-27 23:00 PST. If it was meant as an answer, " +
      "send it again with reply_to=ID, once for each; one message answers " +
      "one question.",
  )
  expect(await send(base)).toBe("Sent to t:x (m_9).")
})

// The review of 1.8.1: a counted answer got the words of one that is none,
// whenever its asker had another question open.
test("send says what it answered, and only then who still waits", async () => {
  const send = (res: any) =>
    runMessage(
      { action: "send", to: "t:x", text: "Card 3.", reply_to: "m_1" },
      answer(res) as any,
    )
  const base = {
    recipients: ["t:x"],
    messages: [{ id: "m_9", to: "t:x" }],
    answered: "m_1",
  }
  const q = (id: string, from: string, subject = "") => ({
    id,
    from,
    subject,
    by: "2026-12-28T07:00:00.000Z",
  })
  expect(await send(base)).toBe(
    "Sent to t:x (m_9). It counts as the answer to m_1.",
  )
  expect(await send({ ...base, asked: [q("m_2", "t:x", "and then?")] })).toBe(
    "Sent to t:x (m_9). It counts as the answer to m_1. t:x still waits " +
      'for your answer to m_2 ("and then?") by 2026-12-27 23:00 PST: that ' +
      "is another message, with reply_to=m_2; one message answers one " +
      "question.",
  )
  expect(
    await send({ ...base, asked: [q("m_2", "t:x"), q("m_3", "owner")] }),
  ).toBe(
    "Sent to t:x (m_9). It counts as the answer to m_1. t:x still waits " +
      "for your answer to m_2 by 2026-12-27 23:00 PST; owner still waits " +
      "for your answer to m_3 by 2026-12-27 23:00 PST: those are other " +
      "messages, with reply_to=ID each; one message answers one question.",
  )
})

test("a message that wants an answer says how to give it, in list and read", async () => {
  const m = {
    id: "m_1",
    from: "t:x",
    subject: "which card?",
    reply_to: null,
    size: 1,
    created_at: new Date(Date.now() - 120_000).toISOString(),
    answer_by: new Date(Date.now() + 40 * 60_000 + 5000).toISOString(),
    text: "?",
  }
  const head =
    'm_1 from agent t:x, subject "which card?", answer wanted in 40m ' +
    "(with reply_to=m_1)"
  expect(
    await runMessage({ action: "list" }, answer({ messages: [m] }) as any),
  ).toBe(`Waiting: ${head}, 1 characters. Read it with autocode_message read.`)
  expect(
    await runMessage({ action: "read" }, answer({ messages: [m] }) as any),
  ).toContain(`${head}:`)
})
