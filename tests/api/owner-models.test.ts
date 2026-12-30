/*
 * The models an agent may be set to (the owner, 2026-12-06: "i want model
 * selector to be dropdown list that has all models configured on oc on the
 * machine where an agent lives, effort to be the list of configyured
 * efforts for this model"). Which models OpenCode has, and which efforts
 * each offers, only the agent's machine knows: GET /v1/agents/{id}/models
 * sends its plugin a `models` instruction and answers what the plugin said.
 * Here the server's part, with the plugin played over its channel.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  ack,
  call,
  hello,
  instructions,
  registered,
  report,
  type TestServer,
  testServer,
} from "../helpers/server.ts"
import { until } from "../helpers/wait.ts"

let t: TestServer
let session: string
const HOST = "m:1"
const PATH = "/v1/agents/team:a/models"

const owner = (method: string, path: string, body?: unknown) =>
  call(t.url, t.admin, method, path, body)

// The `models` instruction the machine has waiting, once it is there.
const asked = () =>
  until(
    async () =>
      (await instructions(t, HOST)).find((i: any) => i.type === "models"),
    { what: "the models instruction", intervalMs: 20 },
  ) as Promise<any>

// How many `models` instructions the database holds, answered or not.
const kept = () =>
  (
    t.server.db
      .query("SELECT COUNT(*) AS n FROM instructions WHERE type = 'models'")
      .get() as { n: number }
  ).n

// The owner's call with the plugin played: its answer, or its failure.
async function list(result: unknown, ok = true, path = PATH) {
  const open = owner("GET", path)
  const instruction = await asked()
  if (ok) await ack(t, HOST, instruction.id, result)
  else
    await report(t, HOST, [
      { type: "ack", id: instruction.id, ok: false, error: result },
    ])
  return { reply: await open, payload: instruction.payload }
}

beforeEach(async () => {
  t = await testServer()
  await hello(t, HOST)
  session = await registered(t, HOST, "ses_a", "team:a")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})
afterEach(() => t.stop())

describe("the owner reads the models of an agent's machine", () => {
  test("which providers have none of Autocode's tools there goes by what the machine's plugin said (1.8.4)", async () => {
    await report(t, HOST, [{ type: "provider.tools", providers: ["cursor"] }])
    const { reply } = await list({
      models: [{ id: "cursor/gpt-9", efforts: [] }],
    })
    expect(reply.body.toolless).toEqual([])
  })

  test("the agent's machine is asked for its session's folder, and the route answers its list: sorted by ID, each with its efforts, and the session's own model and effort", async () => {
    const { reply, payload } = await list({
      models: [
        {
          id: "hub/sonnet",
          name: "Sonnet 5.5",
          efforts: ["low", "high"],
          status: "active",
          price: { input: 3, output: 15 },
        },
        {
          id: "claude-agent/fable",
          name: "Fable",
          efforts: [],
          status: "deprecated",
        },
        { id: "hub/opus", efforts: ["high", "xhigh"] },
      ],
      model: "hub/opus",
      effort: "high",
    })
    expect(payload).toEqual({ session: "ses_a" })
    expect(reply.status).toBe(200)
    expect(reply.body).toEqual({
      // OpenCode's status and price of a model (dollars per million
      // tokens, in and out), where the plugin said them
      models: [
        {
          id: "claude-agent/fable",
          name: "Fable",
          efforts: [],
          status: "deprecated",
          price: null,
        },
        {
          id: "hub/opus",
          name: null,
          efforts: ["high", "xhigh"],
          status: null,
          price: null,
        },
        {
          id: "hub/sonnet",
          name: "Sonnet 5.5",
          efforts: ["low", "high"],
          status: "active",
          price: { input: 3, output: 15 },
        },
      ],
      model: "hub/opus",
      effort: "high",
      // the providers without Autocode's tools there (1.8.4)
      toolless: ["cursor"],
    })
    // nothing is left for the machine, and nothing is kept: the answered
    // instruction is gone with the list it carried (the review of 1.4.4:
    // an answered one stays for a day, and this one holds a machine's
    // whole list at every opening of the form)
    expect(await instructions(t, HOST)).toEqual([])
    expect(kept()).toBe(0)
  })

  test("what is no model is left out: an entry that is not provider/model, a second one of an ID; an effort that is no name; a status that is no word, a price that is not two amounts or charges nothing; a session without a model of its own", async () => {
    const { reply } = await list({
      models: [
        {
          id: "hub/opus",
          name: "Opus",
          efforts: ["high", 7, "", "high"],
          status: 7,
          price: { input: 4, output: "20" },
        },
        { id: "no-slash", efforts: [] },
        { name: "nameless" },
        "hub/text",
        { id: "hub/opus", name: "again", efforts: ["low"] },
        {
          id: "hub/haiku",
          name: 5,
          status: "two words",
          price: { input: 0, output: 0 },
        },
        { id: "hub/mini", status: "beta", price: { input: -1, output: 2 } },
        { id: "hub/nano", price: { input: 0, output: 0.4 } },
      ],
    })
    expect(reply.status).toBe(200)
    expect(reply.body).toEqual({
      models: [
        { id: "hub/haiku", name: null, efforts: [], status: null, price: null },
        {
          id: "hub/mini",
          name: null,
          efforts: [],
          status: "beta",
          price: null,
        },
        {
          id: "hub/nano",
          name: null,
          efforts: [],
          status: null,
          price: { input: 0, output: 0.4 },
        },
        {
          id: "hub/opus",
          name: "Opus",
          efforts: ["high"],
          status: null,
          price: null,
        },
      ],
      model: null,
      effort: null,
      toolless: ["cursor"],
    })
  })

  test("a plugin that does not know the instruction, or has no list: 409 models_unknown with the reason", async () => {
    const old = await list("unknown instruction models", false)
    expect(old.reply.status).toBe(409)
    expect(old.reply.body.error).toEqual({
      code: "models_unknown",
      message:
        "the Autocode plugin of the agent's machine does not know how to " +
        "list OpenCode's models: update it there (autocode plugin install)",
    })
    const none = await list({ models: [] })
    expect(none.reply.status).toBe(409)
    expect(none.reply.body.error).toEqual({
      code: "models_unknown",
      message: "OpenCode on the agent's machine listed no model",
    })
    const failed = await list("OpenCode's local API answered 500", false)
    expect(failed.reply.body.error).toEqual({
      code: "models_unknown",
      message: "OpenCode's local API answered 500",
    })
    // a refusal is not kept either
    expect(kept()).toBe(0)
  })

  test("the agent's host is not connected: 409 host_offline at once, and nothing is sent; a session deleted in OpenCode: 409 session_gone", async () => {
    await report(t, HOST, [{ type: "session.deleted", session: "ses_a" }])
    const gone = await owner("GET", PATH)
    expect(gone.status).toBe(409)
    expect(gone.body.error.code).toBe("session_gone")
    await t.stop()
    t = await testServer({ offlineAfter: 3 })
    await hello(t, HOST)
    await registered(t, HOST, "ses_a", "team:a")
    for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
    t.clock.advance(5000)
    t.server.maintenance()
    const res = await owner("GET", PATH)
    expect(res.status).toBe(409)
    expect(res.body.error).toEqual({
      code: "host_offline",
      message:
        "the host of team:a (m:1) is not connected: its OpenCode does not " +
        "run, or the agent's folder is not open in it",
    })
    await hello(t, HOST)
    expect(
      (await instructions(t, HOST)).filter((i: any) => i.type === "models"),
    ).toEqual([])
  })

  test("no answer in 10 seconds: 504 no_answer, and the instruction is taken back, also one the plugin had fetched; its late answer is for nobody", async () => {
    const open = owner("GET", PATH)
    // the plugin fetches it, and does not answer
    const fetched = await asked()
    t.clock.advance(9000)
    await Bun.sleep(200)
    expect(
      t.server.db
        .query("SELECT COUNT(*) AS n FROM instructions WHERE type = 'models'")
        .get(),
    ).toEqual({ n: 1 })
    t.clock.advance(1000)
    const res = await open
    expect(res.status).toBe(504)
    expect(res.body.error).toEqual({
      code: "no_answer",
      message: "the plugin of the agent's machine did not answer in 10 seconds",
    })
    expect(
      (await instructions(t, HOST)).filter((i: any) => i.type === "models"),
    ).toEqual([])
    expect(kept()).toBe(0)
    // the answer comes after all: taken without harm, and not kept
    const late = await ack(t, HOST, fetched.id, {
      models: [{ id: "hub/late", efforts: [] }],
    })
    expect(late.status).toBe(200)
    expect(kept()).toBe(0)
    // the next opening of the form gets its own answer
    const next = await list({ models: [{ id: "hub/now", efforts: [] }] })
    expect(next.reply.body.models.map((m: any) => m.id)).toEqual(["hub/now"])
  })

  test("what a machine may say is bounded: 5,000 models, 50 efforts of a model, an ID or a name of 200 characters, an effort of 100", async () => {
    const long = (n: number) => "x".repeat(n)
    const { reply } = await list({
      models: [
        {
          id: "hub/a-first",
          name: long(201),
          // the one that is too long stands first: the limit of 50 does
          // not reach it before its length is looked at
          efforts: [
            long(101),
            ...Array.from({ length: 60 }, (_, i) => `e${i}`),
          ],
        },
        { id: `hub/${long(197)}`, efforts: [] },
        ...Array.from({ length: 5200 }, (_, i) => ({
          id: `hub/m${String(i).padStart(4, "0")}`,
          efforts: [],
        })),
      ],
    })
    expect(reply.status).toBe(200)
    const models = reply.body.models
    expect(models.length).toBe(5000)
    expect(models[0]).toEqual({
      id: "hub/a-first",
      // a name that is too long is no name
      name: null,
      efforts: Array.from({ length: 50 }, (_, i) => `e${i}`),
      status: null,
      price: null,
    })
    // an ID over 200 characters is no model
    expect(models.some((m: any) => m.id.length > 200)).toBe(false)
    expect(models.at(-1).id).toBe("hub/m4998")
  })

  test("only the owner: a session's token and the consumer token get 403, no token 401; no such agent: 404; the API's description lists the route", async () => {
    for (const token of [session, t.consumer]) {
      const res = await call(t.url, token, "GET", PATH)
      expect(res.status).toBe(403)
      expect(res.body.error.code).toBe("forbidden")
    }
    expect((await call(t.url, undefined, "GET", PATH)).status).toBe(401)
    expect(await instructions(t, HOST)).toEqual([])
    const none = await owner("GET", "/v1/agents/team:none/models")
    expect(none.status).toBe(404)
    const api = (await call(t.url, undefined, "GET", "/openapi.json")).body
    const route = api.paths["/v1/agents/{id}/models"].get
    expect(route["x-tokens"]).toEqual(["admin"])
    expect(route.summary).toBe(
      "the models that OpenCode has on an agent's machine, each with its " +
        "efforts, and its status and price where OpenCode says them, " +
        "the agent's session's own model and effort, and the providers " +
        "without Autocode's tools there (toolless); asked of the plugin " +
        "there (409 models_unknown, 409 host_offline, 504 no_answer after " +
        "10 s)",
    )
  })
})
