/*
 * autocode_me action=model (1.4.0; the owner, 2026-12-05: "make it possible
 * to changer model/effort of the agent from web ui, cli and plugin with
 * admin token"): the one owner operation among the tools. An agent that the
 * owner gave the admin token's file sets an agent's model and effort. The
 * token itself is never an argument: a tool's arguments stay in the
 * session's record and in the model's context, so the tool takes the file's
 * path and the plugin reads it. Here the tool's own part, with the server
 * and the file played: what it says of itself, what it sends, and what it
 * answers; and the two small helpers of the plugin's side: where a token
 * file is, and OpenCode's words for a refusal.
 */
import { describe, expect, test } from "bun:test"
import { tokenPath } from "../../plugin/src/config.ts"
import { wordsOf } from "../../plugin/src/localapi.ts"
import { ME_TOOL, type MeInput, runMe } from "../../plugin/src/tools.ts"

// The tool run with the session's calls and the owner's call played.
function rig(me: unknown = { registered: true, agent: { id: "team:lead" } }) {
  const calls: unknown[][] = []
  const owner: unknown[][] = []
  const run = (input: Partial<MeInput>, answer?: unknown) =>
    runMe(
      { action: "model", ...input } as MeInput,
      async (method, path) => {
        calls.push([method, path])
        return me
      },
      {
        asOwner: async (file, method, path, body) => {
          owner.push([file, method, path, body])
          if (answer instanceof Error) throw answer
          return (
            answer ?? {
              agent: { id: "team:worker", model: "hub/opus", effort: "high" },
            }
          )
        },
      },
    )
  return { run, calls, owner }
}

describe("autocode_me action=model", () => {
  test("the tool names the action and says what it takes; token_file says that the token is never an argument", () => {
    const props = ME_TOOL.input.properties as Record<string, any>
    expect(props.action.enum).toContain("model")
    expect(ME_TOOL.description).toContain(
      "model (agent, model, effort, token_file: the owner's change of an " +
        "agent's model and effort; needs the path of a file that holds " +
        "the admin token)",
    )
    expect(props.agent.description).toBe(
      "model: whose model to set (default: you)",
    )
    expect(props.model.description).toBe(
      "job_set: provider/model for its runs; model: the agent's new " +
        "provider/model (left out: its model stays)",
    )
    expect(props.effort.description).toBe(
      'model: the model\'s effort (its variant), like high; "" for none ' +
        "(a new model without it gets none)",
    )
    expect(props.token_file.description).toBe(
      "model: the path of a file that holds the admin token (the owner " +
        "gives it); never the token itself: a tool's arguments stay in " +
        "the session's record",
    )
  })

  test("with token_file it calls the owner's route for the agent named, with what was given, and says what the agent runs on now", async () => {
    const { run, calls, owner } = rig()
    expect(
      await run({
        agent: "team:worker",
        model: "hub/opus",
        effort: "high",
        token_file: "/keys/admin.token",
      }),
    ).toBe(
      "team:worker now runs on hub/opus, effort high; its next model call " +
        "uses it.",
    )
    expect(owner).toEqual([
      [
        "/keys/admin.token",
        "POST",
        "/v1/agents/team%3Aworker/model",
        { model: "hub/opus", effort: "high" },
      ],
    ])
    // the agent was named: the session's own registration is not asked for
    expect(calls).toEqual([])
  })

  test('a model alone, an effort alone, and no effort ("") are sent as given', async () => {
    const { run, owner } = rig()
    const token_file = "/keys/admin.token"
    await run({ agent: "team:worker", model: "hub/opus", token_file })
    await run({ agent: "team:worker", effort: "low", token_file })
    expect(
      await run(
        { agent: "team:worker", model: "hub/opus", effort: "", token_file },
        { agent: { id: "team:worker", model: "hub/opus", effort: null } },
      ),
    ).toBe(
      "team:worker now runs on hub/opus, with no effort set; its next " +
        "model call uses it.",
    )
    expect(owner.map((c) => c[3])).toEqual([
      { model: "hub/opus" },
      { effort: "low" },
      { model: "hub/opus", effort: "" },
    ])
  })

  test("no agent named: the caller's own", async () => {
    const { run, calls, owner } = rig()
    await run({ effort: "low", token_file: "/keys/admin.token" })
    expect(calls).toEqual([["GET", "/v1/me"]])
    expect(owner[0]?.[2]).toBe("/v1/agents/team%3Alead/model")
    // a session that is no agent has none to default to
    const plain = rig({ registered: false })
    expect(
      await plain.run({ effort: "low", token_file: "/keys/admin.token" }),
    ).toBe(
      "error: this session is not registered as an agent: name the agent " +
        "whose model is to be set",
    )
    expect(plain.owner).toEqual([])
  })

  test("without token_file it is refused, with words that say why; nothing is asked of the server", async () => {
    const { run, calls, owner } = rig()
    const refusal =
      "error: model is the owner's operation: it needs token_file, the " +
      "path of a file that holds the admin token. The token itself is " +
      "never an argument: a tool's arguments stay in the session's record " +
      "and in the model's context."
    expect(await run({ agent: "team:worker", effort: "low" })).toBe(refusal)
    expect(await run({ model: "hub/opus", token_file: "  " })).toBe(refusal)
    expect(calls).toEqual([])
    expect(owner).toEqual([])
  })

  test("with neither a model nor an effort there is nothing to set", async () => {
    const { run, owner } = rig()
    expect(await run({ agent: "team:worker", token_file: "/k" })).toBe(
      "error: model needs a model (provider/model), an effort, or both",
    )
    expect(owner).toEqual([])
  })
})

describe("the helpers the tool and the instruction use", () => {
  test("a token file's path: ~/ is the home folder, a relative path is in the session's folder, an absolute one stays", () => {
    const env = { HOME: "/home/someone" }
    expect(tokenPath("~/.autocode/admin.token", "/work", env)).toBe(
      "/home/someone/.autocode/admin.token",
    )
    expect(tokenPath("keys/admin.token", "/work/project", env)).toBe(
      "/work/project/keys/admin.token",
    )
    expect(tokenPath("/keys/admin.token", "/work", env)).toBe(
      "/keys/admin.token",
    )
    // a name that only starts with a tilde is a file of that name
    expect(tokenPath("~admin.token", "/work", env)).toBe("/work/~admin.token")
  })

  test("OpenCode's words for a refusal: its error's message, else its text, as one short line", () => {
    expect(wordsOf('{"name":"ModelError","message":"no such model"}')).toBe(
      "no such model",
    )
    expect(wordsOf('{"error":{"message":"variant unavailable"}}')).toBe(
      "variant unavailable",
    )
    expect(wordsOf('{"data":{"message":"not here"}}')).toBe("not here")
    expect(wordsOf('{"error":"bad model"}')).toBe("bad model")
    expect(wordsOf("no\n  such\tmodel ")).toBe("no such model")
    expect(wordsOf("")).toBe("")
    // an error without words of its own: what it sent, shortened
    expect(wordsOf('{"code":7}')).toBe('{"code":7}')
    expect(wordsOf("x".repeat(500)).length).toBe(300)
  })
})
