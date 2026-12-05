/*
 * `autocode model AGENT [MODEL] [--effort EFFORT]` (1.4.0; the owner,
 * 2026-12-05: "make it possible to changer model/effort of the agent from
 * web ui, cli and plugin with admin token"): the owner sets an agent's
 * model and effort from a terminal, and reads them. Before, the CLI had no
 * word for an agent's model: it was changed in the agent's OpenCode
 * session. The command run as a process against an in-process server, with
 * the plugin of the agent's machine played over its channel.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { generate } from "../../cli/build.ts"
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

const root = resolve(import.meta.dir, "../..")
const main = join(root, "cli/src/main.ts")
const HOST = "m:1"
let t: TestServer
let home: string
let worker: string

beforeAll(async () => {
  await generate()
  t = await testServer()
  home = mkdtempSync(join(tmpdir(), "autocode-cli-model-"))
  await hello(t, HOST)
  worker = await registered(t, HOST, "ses_w", "kaggle:worker")
  for (const i of await instructions(t, HOST)) await ack(t, HOST, i.id)
})

afterAll(async () => {
  await t.stop()
  rmSync(home, { recursive: true, force: true })
})

async function cli(args: string[], env: Record<string, string>) {
  const proc = Bun.spawn(["bun", main, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => proc.kill(), 20_000)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  return { stdout, stderr, code }
}
const asAdmin = () => ({ AUTOCODE_URL: t.url, AUTOCODE_TOKEN: t.admin })

/*
 * The command with the plugin played: it ends only when the plugin has
 * answered, so the instruction is fetched and answered while it runs.
 * Returns the command's result and what the machine was sent.
 */
async function change(args: string[], result: unknown) {
  const running = cli(["model", ...args], asAdmin())
  const instruction = (await until(
    async () =>
      (await instructions(t, HOST)).find((i: any) => i.type === "model"),
    { what: "the model instruction", intervalMs: 50, timeoutMs: 15_000 },
  )) as any
  await ack(t, HOST, instruction.id, result)
  return { ...(await running), payload: instruction.payload }
}
const SET = (model: string, effort: string | null) => ({
  changed: true,
  model,
  effort,
})

describe("autocode model", () => {
  test("with neither a model nor an effort it prints the agent's model and effort as they are; nothing is sent", async () => {
    const unknown = await cli(["model", "kaggle:worker"], asAdmin())
    expect(unknown.code, unknown.stderr).toBe(0)
    expect(unknown.stdout).toBe(
      "kaggle:worker: model not known yet (the agent has run no step)\n",
    )
    await report(t, HOST, [
      {
        type: "cost",
        session: "ses_w",
        usd: 0.01,
        context: 1000,
        model: "hub/opus",
        effort: "high",
        step: "st_1",
      },
    ])
    const known = await cli(["model", "kaggle:worker"], asAdmin())
    expect(known.stdout).toBe("kaggle:worker: model hub/opus, effort high\n")
    expect(await instructions(t, HOST)).toEqual([])
  })

  test("a model and an effort: the machine is told, and the command prints them as they are now", async () => {
    const res = await change(
      ["kaggle:worker", "claude-agent/fable", "--effort", "xhigh"],
      SET("claude-agent/fable", "xhigh"),
    )
    expect(res.code, res.stderr).toBe(0)
    expect(res.payload).toEqual({
      session: "ses_w",
      model: "claude-agent/fable",
      effort: "xhigh",
    })
    expect(res.stdout).toBe(
      "kaggle:worker: model claude-agent/fable, effort xhigh\n",
    )
    expect((await cli(["model", "kaggle:worker"], asAdmin())).stdout).toBe(
      "kaggle:worker: model claude-agent/fable, effort xhigh\n",
    )
  })

  // An effort alone goes out without a model (the review of 1.4.0): the
  // session keeps the one it has, which the plugin answers.
  test("a model alone gets no effort; an effort alone keeps the model", async () => {
    const model = await change(
      ["kaggle:worker", "hub/sonnet"],
      SET("hub/sonnet", null),
    )
    expect(model.payload).toEqual({
      session: "ses_w",
      model: "hub/sonnet",
      effort: null,
    })
    expect(model.stdout).toBe("kaggle:worker: model hub/sonnet, no effort\n")
    const effort = await change(
      ["kaggle:worker", "--effort", "low"],
      SET("hub/sonnet", "low"),
    )
    expect(effort.payload).toEqual({ session: "ses_w", effort: "low" })
    expect(effort.stdout).toBe("kaggle:worker: model hub/sonnet, effort low\n")
  })

  test('--effort "" is none: the model\'s default (both ways of writing the flag)', async () => {
    for (const flag of [["--effort", ""], ["--effort="]]) {
      await change(
        ["kaggle:worker", "--effort", "max"],
        SET("hub/sonnet", "max"),
      )
      const res = await change(
        ["kaggle:worker", ...flag],
        SET("hub/sonnet", null),
      )
      expect(res.code, res.stderr).toBe(0)
      expect(res.payload).toEqual({ session: "ses_w", effort: null })
      expect(res.stdout).toBe("kaggle:worker: model hub/sonnet, no effort\n")
    }
  })

  test("--json prints the API's data: the agent's view", async () => {
    const res = await change(
      ["kaggle:worker", "hub/opus", "--effort", "high", "--json"],
      SET("hub/opus", "high"),
    )
    expect(JSON.parse(res.stdout).agent).toMatchObject({
      id: "kaggle:worker",
      model: "hub/opus",
      effort: "high",
    })
    const read = await cli(["model", "kaggle:worker", "--json"], asAdmin())
    expect(JSON.parse(read.stdout).agent).toMatchObject({
      id: "kaggle:worker",
      model: "hub/opus",
      effort: "high",
    })
  })

  test("a refusal is said with its reason, and exits 1; the agent is as it was", async () => {
    const why =
      "the model hub/opus does not offer the effort turbo; it offers: " +
      "low, high"
    const res = await change(["kaggle:worker", "--effort", "turbo"], {
      changed: false,
      why,
    })
    expect(res.code).toBe(1)
    expect(res.stderr).toBe(`refused (model_refused): ${why}\n`)
    expect(res.stdout).toBe("")
    expect((await cli(["model", "kaggle:worker"], asAdmin())).stdout).toBe(
      "kaggle:worker: model hub/opus, effort high\n",
    )
    // an agent that is not registered
    const none = await cli(["model", "kaggle:nobody", "hub/opus"], asAdmin())
    expect(none.code).toBe(1)
    expect(none.stderr).toContain("refused (not_registered)")
  })

  test("wrong usage exits 2 and says how it is written", async () => {
    for (const args of [
      ["model"],
      ["model", "kaggle:worker", "hub/opus", "high"],
    ]) {
      const res = await cli(args, asAdmin())
      expect(res.code, args.join(" ")).toBe(2)
      expect(res.stderr).toBe(
        "usage: autocode model AGENT [MODEL] [--effort EFFORT]\n",
      )
    }
  })

  test("it is the owner's: an agent's shell has no such command, and a session's token is refused", async () => {
    const shell = await cli(["model", "kaggle:worker", "hub/opus"], {
      AUTOCODE_URL: t.url,
      AUTOCODE_TOKEN: "",
      AUTOCODE_SESSION: "ses_w",
    })
    expect(shell.code).toBe(2)
    expect(shell.stderr).toContain("in an agent's shell the CLI has only")
    const token = await cli(
      ["model", "kaggle:worker", "hub/opus", "--token", worker],
      { AUTOCODE_URL: t.url },
    )
    expect(token.code).toBe(1)
    expect(token.stderr).toContain("refused (forbidden)")
    expect(
      (await call(t.url, t.admin, "GET", "/v1/agents/kaggle:worker")).body.agent
        .model,
    ).toBe("hub/opus")
  })

  test("the usage text has the command, under Agents", async () => {
    const help = (await cli(["help"], {})).stdout
    const agents = help.slice(
      help.indexOf("\nAgents\n"),
      help.indexOf("\nWakes\n"),
    )
    expect(agents).toContain(
      "  model AGENT [MODEL] [--effort EFFORT]\n" +
        "                             set an agent's model, its effort, or " +
        "both\n",
    )
    expect(agents).toContain('--effort ""')
  })
})
