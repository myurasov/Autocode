/*
 * Tier 0f end to end, with real OpenCode sessions: the owner defines a job on
 * the last machine; an agent on the first starts a run; the plugin spawns a
 * fresh session there with the job's model, which is registered under the
 * run's ID and prompted, finishes with autocode_me finish, and its result
 * comes to the starter as a notice; the session is removed. The owner starts
 * a run, which ends with its last reply. A run past its time limit fails, and
 * its session is kept until the owner deletes it. Asks routed to job:<name>
 * (the owner, 2026-11-09: "make sure our ci covers jobs functionality,
 * including approving/answering/permitting with jobs"): a question, a
 * permission prompt and an approval of the starter are each answered by a run
 * of the job, with autocode_message, and the answer reaches the starter.
 * Since 1.6.7 an agent reads its job whole, changes only what it names, does
 * not undo an edit of the owner's unseen, and is refused an effort that
 * OpenCode does not list for the model; a failed run's session is deleted
 * after agent.run_keep_failed, unless somebody typed into it. Since 1.6.8 an
 * agent cancels a run in the middle of its work, and a run whose session
 * somebody deletes is over; one whose session is another agent's by then
 * is cancelled without a touch to that agent. Since 1.6.9 the kept session of
 * a run is somebody's from the first prompt that they type there.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  admin,
  callTool,
  hostOf,
  readySession,
  settingsTold,
} from "../helpers/autocode.ts"
import { dockerExec } from "../helpers/docker.ts"
import { autocodeUrl, nodes, SUBAGENT_RESULT } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)
const enc = encodeURIComponent
const job = `e2e-${run}-job`
let starter: { oc: OpenCode; session: string; id: string; node: string }
let jobHost: string

beforeAll(async () => {
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": "1s" },
  })
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const s = await readySession(oc)
  const id = `e2e:${run}:starter`
  await callTool(oc, s.id, "autocode_me", { action: "register", id })
  starter = { oc, session: s.id, id, node }
  // the job's host: the last machine's folder
  const last = new OpenCode(nodes.at(-1)!)
  await last.loadLocation()
  jobHost = (await hostOf(nodes.at(-1)!)).id
})

afterAll(async () => {
  await admin("DELETE", `/v1/agents/${enc(starter.id)}`).catch(() => {})
  for (const name of [
    job,
    `${job}-owner`,
    `${job}-slow`,
    `${job}-refused`,
    `${job}-on`,
    `${job}-sub`,
    `${job}-waits`,
    `${job}-compacts`,
    `${job}-costs`,
    `${job}-time`,
    `${job}-asks`,
    `${job}-effort`,
    `${job}-failed`,
    `${job}-cancel`,
    `${job}-theirs`,
    `${job}-token`,
    `${job}-chief`,
    `${job}-part`,
    `${job}-bare`,
    `${starter?.id}:own-${run}`,
    `${starter?.id}:edits-${run}`,
  ])
    await admin("DELETE", `/v1/jobs/${enc(name)}`).catch(() => {})
  await admin("PATCH", "/v1/settings", {
    server: { "agent.min_interval": null },
    agents: { [starter.id]: null },
  })
})

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => p?.text ?? "").join("")
      : JSON.stringify(content ?? "")

// Every text a session's model was sent on a node (tool results too).
async function seen(node: string, session: string): Promise<string> {
  const out: string[] = []
  for (const r of await new FakeModel(node).requests())
    if (r.session === session)
      for (const m of r.messages as any[]) out.push(textOf(m?.content))
  return out.join("\n")
}

const runOf = (name: string, state: string) =>
  until(
    async () => {
      const r = (await admin("GET", `/v1/runs?job=${name}`)).runs.find(
        (x: any) => x.state === state,
      )
      return r?.session ? r : undefined
    },
    { timeoutMs: 120_000, intervalMs: 1000, what: `a ${state} run of ${name}` },
  )

const idle = (oc: OpenCode, session: string) =>
  until(
    async () => {
      const s = await oc.getSession(session)
      return s?.time?.idle && s.outcome ? s : undefined
    },
    { timeoutMs: 90_000, intervalMs: 500, what: `${session} idle` },
  )

// A gateway's HTTP 400 with its provider's reason inside (1.8.1).
const REFUSED = (why: string) => ({
  status: 400,
  body: {
    error: {
      message: "Provider returned error",
      code: 400,
      metadata: {
        raw: JSON.stringify({
          error: { message: why, type: "invalid_request_error" },
        }),
        provider_name: "Azure",
      },
    },
  },
})

describe("jobs across machines", () => {
  test("an agent starts a run; it spawns, finishes, its result comes back; the session goes", async () => {
    const set = await admin("PUT", `/v1/jobs/${job}`, {
      host: jobHost,
      description: "Says a word",
      model: "fake/main",
      prompt: `Say the word ${run}.`,
      trigger: "fire-only",
    })
    expect(set.job.online).toBe(true)
    // the run's model calls finish, then replies
    const fake = new FakeModel(nodes.at(-1)!)
    await fake.script(
      [
        {
          match: `Say the word ${run}.`,
          tool_calls: [
            {
              name: "autocode_me",
              arguments: { action: "finish", result: `word ${run}` },
            },
          ],
        },
        { match: `Finished run`, reply: "done" },
      ],
      true,
    )
    expect(
      await callTool(starter.oc, starter.session, "autocode_me", {
        action: "jobs",
      }),
      // 1.6.2: with how many runs it may have at a time, and how many work
    ).toContain(`${job}: Says a word (runs at a time: 1; running now: 0)`)
    const started = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "run",
      job,
      text: "please",
    })
    const id = /Started run (\S+);/.exec(started)![1]!
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${job}`)).runs[0]
        return r?.state === "succeeded" ? r : undefined
      },
      { timeoutMs: 120_000, intervalMs: 1000, what: "the run to finish" },
    )
    expect(done).toMatchObject({ id, result: `word ${run}`, by: starter.id })
    // the result came to the starter as a notice
    await until(
      async () =>
        (await new FakeModel(starter.node).requests()).some(
          (r: any) =>
            r.session === starter.session &&
            JSON.stringify(r.messages).includes(
              `[autocode] result of run ${id}`,
            ),
        ),
      { timeoutMs: 60_000, intervalMs: 1000, what: "the result notice" },
    )
    // the session was removed
    const oc = new OpenCode(nodes.at(-1)!)
    await until(
      async () => !(await oc.getSession(done.session).catch(() => undefined)),
      { timeoutMs: 60_000, intervalMs: 1000, what: "the session removed" },
    )
  }, 300_000)

  /*
   * 1.8.2 (the owner, 2026-12-29: "2 yes"): a run that could not do its work
   * says so. Through 1.8.1 it counted as succeeded.
   */
  test("a run says itself that it failed: it is failed, its starter reads why, its session stays, and nobody is alerted", async () => {
    const name = `${job}-says`
    const why = `no access to ${run}`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Fetch the word ${run}.`,
      trigger: "fire-only",
    })
    const fake = new FakeModel(nodes.at(-1)!)
    await fake.script(
      [
        {
          match: `Fetch the word ${run}.`,
          tool_calls: [
            {
              name: "autocode_me",
              arguments: {
                action: "finish",
                failed: true,
                result: `${why}\nI tried twice.`,
              },
            },
          ],
        },
        { match: "Finished run", reply: "done" },
      ],
      true,
    )
    const started = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "run",
      job: name,
    })
    const id = /Started run (\S+);/.exec(started)![1]!
    const failed = await runOf(name, "failed")
    expect(failed).toMatchObject({
      id,
      reason: `it says so: ${why}`,
      result: `${why}\nI tried twice.`,
      session_kept: true,
    })
    await until(
      async () =>
        (await seen(starter.node, starter.session)).includes(
          `[autocode] run ${id} failed`,
        ),
      { timeoutMs: 60_000, intervalMs: 1000, what: "the notice" },
    )
    expect(await seen(starter.node, starter.session)).toContain(
      "It says itself that it failed.",
    )
    // its session stays when its last turn is over, and its agent is gone
    const oc = new OpenCode(nodes.at(-1)!)
    await idle(oc, failed.session)
    expect(await oc.getSession(failed.session)).toBeTruthy()
    expect(
      (await admin("GET", "/v1/agents")).agents.map((a: any) => a.id),
    ).not.toContain(id)
    expect(
      (await admin("GET", "/v1/inbox?all=1")).items.filter((i: any) =>
        String(i.title).includes(id),
      ),
    ).toEqual([])
    await admin("DELETE", `/v1/runs/${enc(id)}/session`)
  }, 300_000)

  /*
   * 1.8.3 (the owner, 2026-12-30: "a"): a run's token ends with the run,
   * though its session is kept; whoever goes on there gets a new one.
   */
  test("a run's token is dead once its last turn is over; a shell in its kept session gets a new one after a prompt there", async () => {
    const name = `${job}-token`
    const node = nodes.at(-1)!
    const oc = new OpenCode(node)
    const file = `/tmp/run-token-${run}`
    const save = (to: string) => ({
      tool_calls: [
        {
          name: "shell",
          arguments: { command: `echo "$AUTOCODE_TOKEN" > ${file}-${to}` },
        },
      ],
    })
    const token = async (which: string) =>
      (await dockerExec(node, ["cat", `${file}-${which}`])).stdout.trim()
    const status = async (value: string) =>
      (
        await fetch(`${autocodeUrl}/v1/me`, {
          headers: { authorization: `Bearer ${value}` },
        })
      ).status
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Keep the token ${run}.`,
      trigger: "fire-only",
      to: "owner",
      delete_session: false,
    })
    await new FakeModel(node).script(
      [
        { match: `Go on ${run}`, ...save("later") },
        { match: `Go on ${run}`, reply: "went on" },
        { match: `Keep the token ${run}.`, ...save("run") },
        { match: `Keep the token ${run}.`, reply: `kept ${run}` },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await runOf(name, "succeeded")
    const first = await token("run")
    expect(first).toStartWith("acs_")
    await until(async () => (await status(first)) === 401 || undefined, {
      timeoutMs: 20_000,
      what: "the run's token to end",
    })
    await oc.run(done.session, `Go on ${run}`)
    const second = await token("later")
    expect(second).toStartWith("acs_")
    expect(second).not.toBe(first)
    expect(await status(second)).toBe(200)
    // that turn's end does not take it: the session is somebody's now
    await Bun.sleep(3000)
    expect(await status(second)).toBe(200)
  }, 300_000)

  /*
   * 1.8.3: finish while the run's own batch is not over is refused once,
   * with what it stops.
   */
  test("a run that calls finish while its batch works is told so once; the second finish is taken", async () => {
    const name = `${job}-chief`
    const base = {
      host: jobHost,
      model: "fake/main",
      trigger: "fire-only",
      to: "owner",
    }
    await admin("PUT", `/v1/jobs/${job}-part`, {
      ...base,
      prompt: `Part of ${run}.`,
      timeout: "5m",
    })
    await admin("PUT", `/v1/jobs/${name}`, {
      ...base,
      prompt: `Lead the parts ${run}.`,
    })
    const me = (args: Record<string, unknown>) => ({
      tool_calls: [{ name: "autocode_me", arguments: args }],
    })
    const finish = me({ action: "finish", result: `led ${run}` })
    const model = new FakeModel(nodes.at(-1)!)
    await model.script(
      [
        { match: `Part of ${run}.`, hang: true },
        { match: "Finished run", reply: "bye" },
        { match: "not over yet: your batch", ...finish },
        { match: "Started batch b_", ...finish },
        {
          match: `Lead the parts ${run}.`,
          ...me({ action: "run", job: `${job}-part`, texts: ["a", "b"] }),
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await runOf(name, "succeeded")
    expect(done.result).toBe(`led ${run}`)
    const read = await seen(nodes.at(-1)!, done.session)
    expect(read).toMatch(
      /batch_open.*not over yet: your batch b_[0-9a-f]{8} \((2 of 2 not started|1 of 2 not started, 1 at work)\)/s,
    )
    expect(read).toContain("To finish all the same, call finish again.")
    // what had not started never does
    const stopped = await until(
      async () =>
        (await admin("GET", `/v1/batches?job=${job}-part`)).batches[0].reason,
      { timeoutMs: 20_000, what: "the rest of the batch to be dropped" },
    )
    expect(stopped).toContain("is not registered any more")
    for (const r of (await admin("GET", `/v1/runs?job=${job}-part`)).runs)
      await admin("POST", `/v1/runs/${enc(r.id)}/cancel`, {}).catch(() => {})
  }, 300_000)

  /*
   * 1.8.3: a run on a provider without Autocode's tools (Cursor's; here the
   * fake model under that name, set in the folder's own OpenCode config)
   * says in its last reply that it failed.
   */
  test("a run without Autocode's tools is told to say it in its last reply, and is failed by that line", async () => {
    const name = `${job}-bare`
    const node = nodes.at(-1)!
    const folder = `/home/dev/bare-${run}`
    const config = JSON.stringify({
      providers: {
        cursor: {
          name: "Fake Cursor",
          package: "@opencode/ai/providers/openai-compatible",
          settings: {
            baseURL: `http://fake-model:9000/${node}/v1`,
            apiKey: "fake",
          },
          models: {
            main: { limit: { context: 200_000, output: 8192 } },
          },
        },
      },
    })
    const made = await dockerExec(node, [
      "sh",
      "-c",
      `mkdir -p ${folder} && printf '%s' '${config}' > ${folder}/opencode.json`,
    ])
    expect(made.code).toBe(0)
    await new OpenCode(node).loadLocation(folder)
    const host = await until(
      async () =>
        (await admin("GET", "/v1/hosts")).hosts.find(
          (h: any) => h.machine === node && h.directory === folder && h.online,
        ),
      { timeoutMs: 30_000, what: "the folder's host" },
    )
    await admin("PUT", `/v1/jobs/${name}`, {
      host: host.id,
      model: "cursor/main",
      prompt: `Fetch the bare word ${run}.`,
      trigger: "fire-only",
    })
    await new FakeModel(node).script(
      [
        {
          match: `Fetch the bare word ${run}.`,
          reply: `I will look first.\n\n**RUN FAILED:** no word ${run}\n`,
        },
      ],
      true,
    )
    const started = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "run",
      job: name,
    })
    const id = /Started run (\S+);/.exec(started)![1]!
    expect(await runOf(name, "failed")).toMatchObject({
      id,
      reason: `it says so: no word ${run}`,
      session_kept: true,
    })
    const { prompt } = (await admin("GET", `/v1/runs/${enc(id)}`)).run
    expect(prompt).toContain('that begins with "RUN FAILED:" and says why')
    expect(prompt).toContain("Without that line the run counts as a success")
    expect(prompt).not.toContain("finish")
    await until(
      async () =>
        (await seen(starter.node, starter.session)).includes(
          `[autocode] run ${id} failed`,
        ),
      { timeoutMs: 60_000, intervalMs: 1000, what: "the notice" },
    )
    await admin("DELETE", `/v1/runs/${enc(id)}/session`)
    /*
     * 1.8.4: the same provider from the package that passes the tools on,
     * as OpenCode's own list names it: a run there has `finish`. (Nothing is
     * at that address: the run is looked at, and cancelled.)
     */
    const other = `${folder}-tools`
    const passes = config.replace(
      '"@opencode/ai/providers/openai-compatible"',
      '"aisdk:file:///opt/cursor-opencode-provider@0.11.0/dist/index.js"',
    )
    expect(passes).not.toBe(config)
    await dockerExec(node, [
      "sh",
      "-c",
      `mkdir -p ${other} && printf '%s' '${passes}' > ${other}/opencode.json`,
    ])
    await new OpenCode(node).loadLocation(other)
    const second = await until(
      async () =>
        (await admin("GET", "/v1/hosts")).hosts.find(
          (h: any) => h.machine === node && h.directory === other && h.online,
        ),
      { timeoutMs: 30_000, what: "the other folder's host" },
    )
    await admin("PUT", `/v1/jobs/${name}-tools`, {
      host: second.id,
      model: "cursor/main",
      prompt: `Fetch the word with tools ${run}.`,
      trigger: "fire-only",
      max_runs: 5,
    })
    // (a run that starts before the folder's plugin has spoken is told that
    // it has none: then the next one)
    const told = await until(
      async () => {
        const next = (await admin("POST", `/v1/jobs/${name}-tools/run`)).run.id
        const text = await until(
          async () => (await admin("GET", `/v1/runs/${enc(next)}`)).run.prompt,
          { timeoutMs: 60_000, intervalMs: 300, what: "the run's prompt" },
        )
        await admin("POST", `/v1/runs/${enc(next)}/cancel`, {}).catch(() => {})
        return text.includes("action=finish") ? text : undefined
      },
      { timeoutMs: 90_000, intervalMs: 3000, what: "a run that has finish" },
    )
    expect(told).not.toContain("RUN FAILED")
    await admin("DELETE", `/v1/jobs/${name}-tools`)
  }, 300_000)

  /*
   * The review of 1.8.2: such a run's session is kept, so a Subagent that it
   * left at work would go on, counted for nobody. It is stopped with the
   * run's last turn, and so is the turn that its end starts.
   */
  test("a run says that it failed while its Subagent works: the Subagent is stopped, and its session stays", async () => {
    const name = `${job}-sayssub`
    const mark = `SAYSSUB-${run}`
    const file = `/tmp/says-failed-${run}`
    const there = async (which: string) =>
      (await dockerExec(nodes.at(-1)!, ["test", "-e", `${file}-${which}`]))
        .code === 0
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Delegate and give up ${run}.`,
      trigger: "fire-only",
      to: "owner",
    })
    await new FakeModel(nodes.at(-1)!).script(
      [
        // the turn that the Subagent's end starts: it would run on
        { match: SUBAGENT_RESULT, hang: true },
        { match: "Finished run", reply: `gave up ${run}` },
        {
          match: `up-42-${run}`,
          tool_calls: [
            {
              name: "autocode_me",
              arguments: {
                action: "finish",
                failed: true,
                result: `no way to ${run}`,
              },
            },
          ],
        },
        {
          match: "is working in the background",
          tool_calls: [
            {
              name: "shell",
              arguments: {
                // (what it prints is in no request before its end)
                command:
                  `until test -e ${file}-started; do sleep 0.2; done; ` +
                  `echo up-$((40 + 2))-${run}`,
                description: "w",
              },
            },
          ],
        },
        {
          match: `${mark} helper work`,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: `touch ${file}-started; sleep 20; touch ${file}-done`,
                description: "w",
              },
            },
          ],
        },
        { match: `${mark} helper work`, reply: "helper done" },
        {
          match: `Delegate and give up ${run}.`,
          tool_calls: [
            {
              name: "subagent",
              arguments: {
                agent: "general",
                description: "helper",
                prompt: `${mark} helper work`,
              },
            },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const failed = await runOf(name, "failed")
    expect(failed.reason).toBe(`it says so: no way to ${run}`)
    expect(await there("started")).toBe(true)
    const stopped = await until(
      async () =>
        (
          (await admin("GET", "/v1/history?kind=run.stopped")).history as any[]
        ).find((h) => h.data.id === failed.id && h.data.why === "subagents"),
      { timeoutMs: 60_000, intervalMs: 500, what: "the Subagent's stop" },
    )
    expect(stopped.data.after).toBeLessThan(10_000)
    // past the Subagent's 20 s: it was stopped before it wrote
    await Bun.sleep(25_000)
    expect(await there("done")).toBe(false)
    const oc = new OpenCode(nodes.at(-1)!)
    const busy = (s: any) => !!s?.time?.busy && !(s.time.idle >= s.time.busy)
    const sub = (
      await oc.api("GET", `/api/session?parentID=${failed.session}`)
    )[0]
    expect(busy(await oc.getSession(sub.id))).toBe(false)
    const own = await oc.getSession(failed.session)
    expect(own).toBeTruthy()
    expect(busy(own)).toBe(false)
    // the owner has the run's one alert, and none of the stop
    const titles = (await admin("GET", "/v1/inbox?all=1")).items
      .map((i: any) => String(i.title))
      .filter((x: string) => x.includes(failed.id))
    expect(titles).toEqual([
      `Run ${failed.id} failed: it says so: no way to ${run}`,
    ])
    await admin("DELETE", `/v1/runs/${enc(failed.id)}/session`)
  }, 300_000)

  test("the owner starts a run; it ends with its last reply, which goes to the owner", async () => {
    const name = `${job}-owner`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Report ${run}.`,
      trigger: "fire-only",
      to: "owner",
    })
    await new FakeModel(nodes.at(-1)!).script(
      [{ match: `Report ${run}.`, reply: `report ${run} done` }],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r?.state === "succeeded" ? r : undefined
      },
      { timeoutMs: 120_000, intervalMs: 1000, what: "the run to end" },
    )
    expect(done).toMatchObject({ by: "owner", result: `report ${run} done` })
    // the owner's result: an inbox item of its own
    const item = (await admin("GET", "/v1/inbox?all=1")).items.find(
      // its title ends with the run's cost (1.2.2)
      (i: any) => String(i.title).startsWith(`Result of run ${done.id} ($`),
    )
    expect(item?.body).toBe(`report ${run} done`)
  }, 240_000)

  /*
   * 1.8.0 (the owner, 2026-12-27: "a", to batches of runs): the agent's tool
   * takes a list, the runs start by themselves, and it is told once.
   */
  test("an agent starts a batch: its runs start one after the other, and it is told once, with a line for each", async () => {
    const name = `${job}-batch`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Batch ${run}.`,
      trigger: "fire-only",
      to: "owner",
      max_runs: 4,
      run_usd: 2,
    })
    const model = new FakeModel(nodes.at(-1)!)
    await model.script(
      [1, 2, 3, 4].map((n) => ({
        // (as the run's prompt quotes it: the starter's own turn has it too)
        match: `> part ${n} of ${run}`,
        reply: `Score 0.${n} ${run}\nand the long rest of ${n}`,
      })),
      true,
    )
    const me = (args: Record<string, unknown>) =>
      callTool(starter.oc, starter.session, "autocode_me", args)
    const started = await me({
      action: "run",
      job: name,
      texts: [1, 2, 3, 4].map((n) => `part ${n} of ${run}`),
      at_once: 2,
      batch_usd: 50,
    })
    const id = /b_[0-9a-f]{8}/.exec(started)?.[0]
    expect(started).toContain(
      `: 4 runs of ${name}, with a ceiling of $50.00. You are told once`,
    )
    // never more than two at once
    let most = 0
    const over = await until(
      async () => {
        const { batch } = await admin("GET", `/v1/batches/${id}`)
        most = Math.max(most, batch.working)
        return batch.state === "done" ? batch : undefined
      },
      { timeoutMs: 200_000, intervalMs: 500, what: "the batch to end" },
    )
    expect(most).toBeLessThanOrEqual(2)
    expect(over).toMatchObject({ succeeded: 4, failed: 0, not_started: 0 })
    expect(over.runs.map((r: any) => r.line)).toEqual(
      [1, 2, 3, 4].map((n) => `Score 0.${n} ${run}`),
    )
    const texts = async () =>
      (await new FakeModel(starter.node).requests())
        .filter((r) => r.session === starter.session && r.kind === "primary")
        .map((r) => JSON.stringify(r.messages))
    const told = await until(
      async () => (await texts()).find((x) => x.includes(`batch ${id} done`)),
      { timeoutMs: 60_000, intervalMs: 500, what: "the batch's notice" },
    )
    for (const n of [1, 2, 3, 4])
      expect(told).toContain(`| part ${n} of ${run} | Score 0.${n} ${run}`)
    expect(told).not.toContain("and the long rest")
    for (const r of over.runs)
      expect(told).not.toContain(`result of run ${r.run} `)
    // one whole, from the tool; all as files, from the agent's shell
    expect(await me({ action: "batch", id, n: 3 })).toContain(
      `Score 0.3 ${run}\nand the long rest of 3`,
    )
    // the run was told what it is one of
    const first = (await admin("GET", `/v1/runs/${enc(over.runs[0].run)}`)).run
    expect(first.prompt).toContain(`It is run 1 of 4 of the batch ${id}`)
  }, 300_000)

  /*
   * OpenCode 2.3 (the minimum: the owner, 2026-11-17) runs Subagents in the
   * background: the run's first turn ends as soon as its Subagent is
   * launched. The run does not end there (its "launched" is not its result):
   * it ends with the reply of the turn that got the Subagent's result.
   */
  test("a run that uses a Subagent ends after the Subagent's result, not when it is launched", async () => {
    const name = `${job}-sub`
    const marker = `RUNSUB-${run}`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Delegate ${run}.`,
      trigger: "fire-only",
      to: "owner",
    })
    // by their text, in this order: the run's last request alone holds the
    // Subagent's result; its second the tool's answer; the Subagent's its
    // prompt; the run's first the job's prompt
    await new FakeModel(nodes.at(-1)!).script(
      [
        {
          match: SUBAGENT_RESULT,
          reply: `final ${run}: the helper is done`,
        },
        { match: "is working in the background", reply: `launched ${run}` },
        {
          match: `${marker} helper work`,
          tool_calls: [
            {
              name: "shell",
              arguments: { command: "sleep 3; echo helped", description: "w" },
            },
          ],
        },
        { match: `${marker} helper work`, reply: "helper done" },
        {
          match: `Delegate ${run}.`,
          tool_calls: [
            {
              name: "subagent",
              arguments: {
                agent: "general",
                description: "helper",
                prompt: `${marker} helper work`,
              },
            },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r && r.state !== "running" && r.state !== "starting"
          ? r
          : undefined
      },
      { timeoutMs: 150_000, intervalMs: 1000, what: "the run to end" },
    )
    expect(done).toMatchObject({
      state: "succeeded",
      result: `final ${run}: the helper is done`,
    })
    // its first turn ended with the Subagent in the background
    const ends = (
      await admin("GET", `/v1/history?kind=turn.ended&match=${enc(done.id)}`)
    ).history.map((h: any) => h.data)
    expect(ends).toContainEqual({ outcome: "succeeded", background: 1 })
  }, 240_000)

  /*
   * 1.6.13 (the owner, 2026-12-26: "yes", to "A run then stays open while a
   * command of its own still runs, and goes on when the command ends"): one
   * command that is started in the background, and one that its own time
   * limit puts there. Through 1.6.12 "I wait" was the run's result.
   */
  test("a run that waits for commands of its own ends after the last one, not when it says that it waits", async () => {
    const name = `${job}-waits`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Test ${run}.`,
      trigger: "fire-only",
      to: "owner",
    })
    // (what a command prints is in no request before its end: it is put
    // together as it runs)
    const says = (seconds: number, word: string) =>
      `sleep ${seconds}; echo ${word}-$((40 + 2))-${run}`
    await new FakeModel(nodes.at(-1)!).script(
      [
        { match: `slow-42-${run}`, reply: `both are green ${run}` },
        { match: `quick-42-${run}`, reply: `one is green ${run}` },
        { match: "moved to the background", reply: `I wait ${run}` },
        {
          match: `Test ${run}.`,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: says(4, "quick"),
                description: "w",
                background: true,
              },
            },
            {
              name: "shell",
              arguments: {
                command: says(9, "slow"),
                description: "w",
                timeout: 1500,
              },
            },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r && r.state !== "running" && r.state !== "starting"
          ? r
          : undefined
      },
      { timeoutMs: 90_000, intervalMs: 500, what: "the run to end" },
    )
    expect(done).toMatchObject({
      state: "succeeded",
      result: `both are green ${run}`,
    })
    const ends = (
      await admin("GET", `/v1/history?kind=turn.ended&match=${enc(done.id)}`)
    ).history.map((h: any) => h.data)
    expect(ends.reverse()).toEqual([
      { outcome: "succeeded", commands: 2 },
      { outcome: "succeeded", commands: 1 },
      { outcome: "succeeded" },
    ])
  }, 120_000)

  /*
   * 1.6.13 (the owner, 2026-12-26: "b", to a run that goes on after its
   * compaction). Through 1.6.12 "State saved" was the run's result.
   */
  test("a run that asks for a compaction and ends its turn is compacted by OpenCode, goes on, and ends with its real result", async () => {
    const name = `${job}-compacts`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Compact ${run}.`,
      trigger: "fire-only",
      to: "owner",
    })
    await new FakeModel(nodes.at(-1)!).script(
      [
        {
          kind: "compaction",
          match: `Compact ${run}.`,
          reply: `## Objective\n- the summary of ${run}\n`,
        },
        {
          kind: "primary",
          match: `> State saved ${run}`,
          reply: `the real result ${run}`,
        },
        {
          kind: "primary",
          match: "is compacted after this turn ends",
          reply: `State saved ${run}`,
        },
        {
          kind: "primary",
          match: `Compact ${run}.`,
          tool_calls: [
            { name: "autocode_me", arguments: { action: "compact" } },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r && r.state !== "running" && r.state !== "starting"
          ? r
          : undefined
      },
      { timeoutMs: 150_000, intervalMs: 500, what: "the run to end" },
    )
    expect(done).toMatchObject({
      state: "succeeded",
      result: `the real result ${run}`,
    })
    const kinds = (
      await admin("GET", `/v1/history?match=${enc(done.id)}&limit=100`)
    ).history.map((h: any) => h.kind)
    expect(kinds.filter((k: string) => k === "session.compact.done")).toEqual([
      "session.compact.done",
    ])
  }, 200_000)

  /*
   * 1.6.13 (the owner, 2026-12-26: "job runs should know about their
   * spending as they go"): the note goes into the running turn.
   */
  test("a run is told of its cap at its start, and into its running turn what it spent of it", async () => {
    const name = `${job}-costs`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Spend ${run}.`,
      trigger: "fire-only",
      to: "owner",
      run_usd: 0.4,
    })
    const fake = new FakeModel(nodes.at(-1)!)
    // a step that costs a quarter of the cap at least, and then steps that
    // take their time, until the note is there
    await fake.script(
      [
        {
          kind: "primary",
          match: "This run has spent $",
          reply: `told ${run}`,
        },
        ...Array.from({ length: 12 }, () => ({
          kind: "primary" as const,
          match: "waited-a-little",
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: "sleep 2; echo waited-a-little",
                description: "w",
              },
            },
          ],
        })),
        {
          kind: "primary",
          match: `Spend ${run}.`,
          usage: { prompt_tokens: 1_000, completion_tokens: 60_000 },
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: "sleep 2; echo waited-a-little",
                description: "w",
              },
            },
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r && r.state !== "running" && r.state !== "starting"
          ? r
          : undefined
      },
      { timeoutMs: 120_000, intervalMs: 500, what: "the run to end" },
    )
    expect(done).toMatchObject({ state: "succeeded", result: `told ${run}` })
    const last = JSON.stringify(
      (await fake.requests()).filter((r: any) => r.session === done.session),
    )
    expect(last).toContain("This run may spend $0.40 (run_usd)")
    expect(last).toMatch(
      /\[autocode\] cost so far, during your turn.{0,40}This run has spent \$\d\.\d\d of its \$0\.40 cap \(3\d%\)/,
    )
    expect(last).toMatch(
      /This run: \$\d\.\d\d so far of its \$0\.40 cap; it is stopped at /,
    )
  }, 180_000)

  /*
   * 1.6.14 (the owner, 2026-12-27: "yes", to a run that is told how much
   * time it has left): into its running turn; and at rest, as a turn.
   */
  test("a run is told how long it has in its running turn, and the last call wakes it from its wait: it finishes with what it has", async () => {
    const name = `${job}-time`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Time ${run}.`,
      trigger: "fire-only",
      to: "owner",
      timeout: "1m",
    })
    const waits = {
      name: "shell",
      arguments: { command: "sleep 3; echo waited-a-little", description: "w" },
    }
    const fake = new FakeModel(nodes.at(-1)!)
    await fake.script(
      [
        {
          kind: "primary",
          match: "Start nothing new: call autocode_me",
          tool_calls: [
            {
              name: "autocode_me",
              arguments: { action: "finish", result: `a part of it ${run}` },
            },
          ],
        },
        {
          kind: "primary",
          match: "Half of this run's time limit",
          reply: `I wait ${run}`,
        },
        ...Array.from({ length: 20 }, () => ({
          kind: "primary" as const,
          match: "waited-a-little",
          tool_calls: [waits],
        })),
        {
          kind: "primary",
          match: `Time ${run}.`,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: "sleep 300",
                description: "w",
                background: true,
              },
            },
            waits,
          ],
        },
      ],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r && r.state !== "running" && r.state !== "starting"
          ? r
          : undefined
      },
      { timeoutMs: 90_000, intervalMs: 500, what: "the run to end" },
    )
    expect(done).toMatchObject({
      state: "succeeded",
      result: `a part of it ${run}`,
    })
    const said = JSON.stringify(
      (await fake.requests()).filter((r: any) => r.session === done.session),
    )
    expect(said).toMatch(/Its time limit is 1m: at \d{4}-\d\d-\d\d \d\d:\d\d /)
    expect(said).toContain("[autocode] time left, during your turn")
    expect(said).toMatch(/\[autocode\] time left[^,].{0,12}This run is stopped/)
    const sent = (
      await admin(
        "GET",
        `/v1/history?kind=injection.sent&match=${enc(done.id)}`,
      )
    ).history.map((h: any) => h.data.header)
    expect(sent.reverse()).toEqual([
      ["time left, during your turn"],
      ["time left"],
    ])
  }, 180_000)

  test("a run past its time limit fails; its session is kept until the owner deletes it", async () => {
    const name = `${job}-slow`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Take forever ${run}.`,
      trigger: "fire-only",
      timeout: "1m",
    })
    await new FakeModel(nodes.at(-1)!).script(
      [{ match: `Take forever ${run}.`, hang: true }],
      true,
    )
    await admin("POST", `/v1/jobs/${name}/run`)
    await runOf(name, "running")
    const failed = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r?.state === "failed" ? r : undefined
      },
      { timeoutMs: 150_000, intervalMs: 2000, what: "the run to fail" },
    )
    expect(failed.reason).toContain("time limit")
    const oc = new OpenCode(nodes.at(-1)!)
    // kept for the owner to look at
    expect(await oc.getSession(failed.session)).toBeDefined()
    await admin("DELETE", `/v1/runs/${enc(failed.id)}/session`)
    await until(
      async () => !(await oc.getSession(failed.session).catch(() => undefined)),
      { timeoutMs: 60_000, intervalMs: 1000, what: "the session deleted" },
    )
  }, 300_000)

  /*
   * 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the Russian layout,
   * to "Build a small 1.8.1? Six fixes for things seen live today"). Seen
   * that day: a gateway answered 400 "Provider returned error", with its
   * provider's reason inside (50 pictures at most). The alert and the
   * starter's notice said only the first; the owner got two alerts; and the
   * starter was told that the run's session "began to work again".
   */
  test("a run that its provider refuses fails once: one alert and one notice, both with the provider's own words", async () => {
    const name = `${job}-refused`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Read the pictures ${run}.`,
      trigger: "fire-only",
    })
    const why = `Exceeded maximum number of images (50) allowed ${run}.`
    /*
     * As it was live: the run works (a command), a note of Autocode's goes
     * into its running turn, and the request after it is refused. OpenCode
     * 2.4.5 then follows the failed turn with an empty turn of its own
     * (probed 2026-12-28: with a prompt that went into the turn; in three
     * probes without one, failing at the first, second and third step,
     * none came).
     */
    const fake = new FakeModel(nodes.at(-1)!)
    await fake.script(
      [
        ...Array.from({ length: 6 }, () => ({
          match: `looked-42-${run}`,
          error: REFUSED(why),
        })),
        {
          match: `Read the pictures ${run}.`,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: `sleep 8; echo looked-$((40 + 2))-${run}`,
                description: "looks",
              },
            },
          ],
        },
      ],
      true,
    )
    const started = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "run",
      job: name,
    })
    const id = /Started run (\S+);/.exec(started)![1]!
    // into its running turn, while its command runs
    const at = await runOf(name, "running")
    await until(
      async () =>
        (await fake.requests()).some((r: any) => r.session === at.session),
      { timeoutMs: 60_000, intervalMs: 300, what: "the run's first request" },
    )
    await admin("POST", "/v1/messages", {
      to: id,
      text: `Mind the limit ${run}.`,
    })
    const failed = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
        return r?.state === "failed" ? r : undefined
      },
      { timeoutMs: 120_000, intervalMs: 1000, what: "the run to fail" },
    )
    // (the note was in the turn that failed)
    expect(await seen(nodes.at(-1)!, at.session)).toContain(
      `> Mind the limit ${run}.`,
    )
    const said = `Provider returned error. The provider said: ${why}`
    expect(failed).toMatchObject({
      id,
      reason: "its turn failed (provider.invalid-request); not retried",
      error_message: said,
    })
    // the starter reads why
    const told = async () =>
      (await seen(starter.node, starter.session)).includes(
        `[autocode] run ${id} failed`,
      )
    await until(told, { timeoutMs: 60_000, what: "the starter to be told" })
    expect(await seen(starter.node, starter.session)).toContain(
      `not retried. It cost $0.00. OpenCode said:\n> ${said}`,
    )
    // OpenCode's empty turn after the failed one had its time to end
    await new Promise((r) => setTimeout(r, 12_000))
    // (it came: the session's last turn ended well, after the failed one)
    expect(
      (await new OpenCode(nodes.at(-1)!).getSession(failed.session))?.outcome,
    ).toBe("succeeded")
    const mine = (i: any) => JSON.stringify(i).includes(id)
    const alerts = (await admin("GET", "/v1/inbox")).items.filter(
      (i: any) => i.kind === "alert" && mine(i),
    )
    expect(alerts.map((i: any) => i.title)).toEqual([
      `Run ${id} failed: its turn failed (provider.invalid-request); not retried`,
    ])
    expect(alerts[0].body).toStartWith(`OpenCode said:\n\n    ${said}\n\n`)
    expect(
      (
        (await admin("GET", "/v1/history?kind=run.stopped")).history as any[]
      ).filter((h) => h.data.id === id),
    ).toEqual([])
    expect(await seen(starter.node, starter.session)).not.toContain(
      `run ${id} was stopped`,
    )
    await admin("DELETE", `/v1/runs/${enc(failed.id)}/session`).catch(() => {})
  }, 300_000)

  /*
   * 1.6.6: a run that calls finish and goes on calling tools. Through 1.6.5
   * its session worked on, watched by nothing (two did for hours on
   * 2026-12-22), its steps after finish counted for nobody, and Autocode's
   * line gone from the system text, so the provider's cache was missed.
   */
  test("a run that works on after finish is stopped after agent.run_stop_after; its session goes, its steps count, and Autocode's line stays until then", async () => {
    const name = `${job}-on`
    // for this job's runs alone: a rule for their IDs
    const rules = ((await admin("GET", "/v1/settings")).rules ?? []) as any[]
    await admin("PATCH", "/v1/settings", {
      rules: [
        ...rules,
        { match: `${name}:*`, settings: { "agent.run_stop_after": "6s" } },
      ],
    })
    try {
      await admin("PUT", `/v1/jobs/${name}`, {
        host: jobHost,
        model: "fake/main",
        prompt: `Count the word ${run} on.`,
        trigger: "fire-only",
      })
      const fake = new FakeModel(nodes.at(-1)!)
      const usage = { prompt_tokens: 1000, completion_tokens: 10 }
      await fake.script(
        [
          {
            match: `Count the word ${run} on.`,
            tool_calls: [
              {
                name: "autocode_me",
                arguments: { action: "finish", result: `counted ${run}` },
              },
            ],
            usage,
          },
          // it does not stop there: one tool call after another
          ...Array.from({ length: 60 }, () => ({
            match: `Count the word ${run} on.`,
            tool_calls: [
              { name: "autocode_me", arguments: { action: "status" } },
            ],
            usage,
            delay_ms: 1000,
          })),
        ],
        true,
      )
      await admin("POST", `/v1/jobs/${name}/run`)
      const done = await runOf(name, "succeeded")
      expect(done.result).toBe(`counted ${run}`)
      const stopped = await until(
        async () =>
          (
            (await admin("GET", "/v1/history?kind=run.stopped&limit=200"))
              .history as any[]
          ).find((h) => h.data?.id === done.id),
        { timeoutMs: 60_000, intervalMs: 500, what: "the run's stop" },
      )
      expect(stopped.data).toMatchObject({
        job: name,
        why: "agent.run_stop_after",
      })
      expect(stopped.data.after).toBeGreaterThanOrEqual(6000)
      expect(stopped.data.after).toBeLessThan(20_000)
      // the stopped turn ends, and the session is removed
      const oc = new OpenCode(nodes.at(-1)!)
      await until(
        async () => !(await oc.getSession(done.session).catch(() => undefined)),
        { timeoutMs: 60_000, intervalMs: 1000, what: "the session removed" },
      )
      const asked = ((await fake.requests()) as any[]).filter(
        (r) => r.session === done.session && r.kind === "primary",
      )
      // it worked on after finish, a step a second, and not to the end of
      // what it was given to do
      expect(asked.length).toBeGreaterThanOrEqual(3)
      expect(asked.length).toBeLessThan(40)
      // Autocode's line was in every request, the ones after finish too
      for (const r of asked)
        expect(JSON.stringify(r.messages)).toContain(
          `This session is Autocode agent \`${done.id}\``,
        )
      // the steps after finish count for the run (each 1000 tokens in and
      // 10 out, at $1 and $2 a million); through 1.6.5 none of them did
      const STEP = 0.00102
      const after = await until(
        async () => {
          const r = (await admin("GET", `/v1/runs?job=${name}`)).runs[0]
          return r.cost >= 2 * STEP - 1e-9 ? r : undefined
        },
        { timeoutMs: 30_000, intervalMs: 1000, what: "the run's cost" },
      )
      expect(after.cost).toBeLessThan(asked.length * STEP + 1e-9)
      // (the run's record and History read the clock one after the other)
      expect(
        Math.abs(Date.parse(after.stopped) - Date.parse(stopped.at)),
      ).toBeLessThan(1000)
      // the owner, its destination, was told
      const told = (await admin("GET", "/v1/inbox")).items.find(
        (i: any) => i.title === `Run ${done.id} was stopped`,
      )
      expect(told.body).toContain("after 6s (agent.run_stop_after)")
    } finally {
      await admin("PATCH", "/v1/settings", { rules })
    }
  }, 300_000)

  test("job:<name>: a run answers the starter's question, permission and approval", async () => {
    const name = `${job}-asks`
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Answer for ${run}.`,
      trigger: "fire-only",
    })
    await admin("PATCH", "/v1/settings", {
      agents: {
        [starter.id]: {
          "agent.question_mode": `job:${name}`,
          "agent.permission_mode": `job:${name}`,
          "agent.approval_mode": `job:${name}`,
        },
      },
    })
    // it is told of the change, in a turn of its own (1.2.3)
    await settingsTold(starter.id, starter.oc, starter.session)
    const jobNode = nodes.at(-1)!
    const runFake = new FakeModel(jobNode)
    const starterFake = new FakeModel(starter.node)
    /*
     * The next run's model, before its ask opens (the run starts at once): it
     * waits in a shell while the test reads the ask's ID, then answers it with
     * autocode_message and finishes.
     */
    async function prepare(n: number) {
      // a run's ID is its minute: one run of a job a minute (else the ask
      // would be the owner's), so the next ask waits for a new minute
      if (n > 1) {
        const minute = new Date().toISOString().slice(0, 16)
        await until(
          async () => new Date().toISOString().slice(0, 16) !== minute,
          { timeoutMs: 61_000, intervalMs: 500, what: "the next minute" },
        )
      }
      await runFake.script(
        [
          {
            match: `Answer for ${run}.`,
            tool_calls: [
              {
                name: "shell",
                arguments: { command: "sleep 15", description: `wait ${n}` },
              },
            ],
          },
        ],
        true,
      )
    }
    async function answeredBy(ask: string, text: string) {
      const r = await runOf(name, "running")
      expect(r.ask).toBe(ask)
      await runFake.script(
        [
          {
            session: r.session,
            tool_calls: [
              {
                name: "autocode_message",
                arguments: { action: "answer", id: ask, text },
              },
            ],
          },
          {
            session: r.session,
            tool_calls: [
              {
                name: "autocode_me",
                arguments: { action: "finish", result: `answered ${text}` },
              },
            ],
          },
          { session: r.session, reply: "done" },
        ],
        true,
      )
      const done = await until(
        async () => {
          const x = (await admin("GET", `/v1/runs?job=${name}`)).runs.find(
            (y: any) => y.id === r.id,
          )
          return x?.state === "succeeded" ? x : undefined
        },
        { timeoutMs: 120_000, intervalMs: 1000, what: `the run for ${ask}` },
      )
      expect(done.result).toBe(`answered ${text}`)
      return r.id as string
    }
    const askOf = (kind: string) =>
      until(
        async () =>
          (await admin("GET", "/v1/inbox")).items.find(
            (i: any) => i.agent === starter.id && i.kind === kind,
          ),
        { timeoutMs: 60_000, intervalMs: 500, what: `a ${kind}` },
      )

    // a question
    await prepare(1)
    await starterFake.script(
      [
        {
          session: starter.session,
          tool_calls: [
            {
              name: "question",
              arguments: {
                questions: [
                  {
                    header: "Fold",
                    question: `Which fold for ${run}?`,
                    options: [{ label: "v3", description: "" }],
                  },
                ],
              },
            },
          ],
        },
        { session: starter.session, reply: "noted" },
      ],
      true,
    )
    await starter.oc.prompt(starter.session, "ask the job")
    const question = await askOf("question")
    await answeredBy(question.id, "v3")
    await until(
      async () =>
        (await seen(starter.node, starter.session)).includes(
          `"Which fold for ${run}?"="v3"`,
        ),
      { timeoutMs: 90_000, intervalMs: 500, what: "the answer in the turn" },
    )
    await idle(starter.oc, starter.session)

    // a permission prompt (shell asks, by the session's own rules)
    await starter.oc.api("PATCH", `/api/session/${starter.session}`, {
      permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    })
    await starterFake.script(
      [
        {
          session: starter.session,
          tool_calls: [
            {
              name: "shell",
              arguments: {
                command: `echo permitted-${run}`,
                description: "say",
              },
            },
          ],
        },
        { session: starter.session, reply: "ran it" },
      ],
      true,
    )
    await prepare(2)
    await starter.oc.prompt(starter.session, "run it")
    const permission = await askOf("permission")
    await answeredBy(permission.id, "once")
    await until(
      async () =>
        (await seen(starter.node, starter.session)).includes(
          `permitted-${run}`,
        ),
      { timeoutMs: 90_000, intervalMs: 500, what: "the shell ran" },
    )
    await idle(starter.oc, starter.session)

    // an approval
    await prepare(3)
    const asked = await callTool(
      starter.oc,
      starter.session,
      "autocode_approval",
      { action: "ask", text: `Deploy ${run}?`, options: "now, tonight" },
    )
    const approval = /Approval (ask_\w+)/.exec(asked)![1]!
    const approver = await answeredBy(approval, "approve tonight")
    expect(
      await callTool(starter.oc, starter.session, "autocode_approval", {
        action: "wait",
        id: approval,
        seconds: 30,
      }),
    ).toBe(
      `Approval ${approval}: approved by agent ${approver}. Option: tonight.`,
    )
  }, 600_000)

  /*
   * The owner, 2026-11-09 (rc2): an agent sets a job of its own with
   * autocode_me job_set; the owner approves it in the inbox; the agent runs
   * it; the run's cost counts for the agent.
   */
  test("an agent sets a job, the owner approves it, the agent runs it; its cost counts for the agent", async () => {
    const own = `own-${run}`
    const full = `${starter.id}:${own}`
    const set = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "job_set",
      job: own,
      model: "fake/main",
      prompt: `Count for ${run}.`,
      trigger: "fire-only",
      run_usd: 1,
      host: jobHost,
    })
    expect(set).toContain(`Job ${full} is with the owner for approval`)
    const item = await until(
      async () =>
        (await admin("GET", "/v1/inbox")).items.find(
          (i: any) => i.kind === "approval" && i.agent === starter.id,
        ),
      { timeoutMs: 30_000, intervalMs: 500, what: "the job's approval" },
    )
    expect(item.text).toContain(`${starter.id} asks to set the job ${full}:`)
    await admin("POST", `/v1/asks/${item.id}/answer`, { text: "approve" })
    const listed = (await admin("GET", "/v1/jobs")).jobs.find(
      (j: any) => j.name === full,
    )
    expect(listed).toMatchObject({ created_by: starter.id, run_usd: 1 })
    // its run: a step with a cost, then finish
    await new FakeModel(nodes.at(-1)!).script(
      [
        {
          // the run's own prompt (its footer names its job); the starter's
          // requests carry the prompt too, in its tool call
          match: `of job ${full},`,
          usage: { prompt_tokens: 100_000, completion_tokens: 10_000 },
          tool_calls: [
            {
              name: "autocode_me",
              arguments: { action: "finish", result: `counted ${run}` },
            },
          ],
        },
        { match: "Finished run", reply: "done" },
      ],
      true,
    )
    const before = (await admin("GET", `/v1/costs/${enc(starter.id)}`)).cost
    const started = await callTool(starter.oc, starter.session, "autocode_me", {
      action: "run",
      job: full,
    })
    expect(started).toContain(`Started run ${full}:`)
    const done = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${enc(full)}`)).runs[0]
        return r?.state === "succeeded" ? r : undefined
      },
      { timeoutMs: 120_000, intervalMs: 1000, what: "the run to end" },
    )
    expect(done).toMatchObject({
      bill_to: starter.id,
      result: `counted ${run}`,
    })
    // the step that called finish is reported just after the run ended
    const cost = await until(
      async () => {
        const r = (await admin("GET", `/v1/runs?job=${enc(full)}`)).runs[0]
        return r?.cost > 0 ? r.cost : undefined
      },
      { timeoutMs: 30_000, intervalMs: 500, what: "the run's cost" },
    )
    const after = (await admin("GET", `/v1/costs/${enc(starter.id)}`)).cost
    expect(after.runs_total_usd - before.runs_total_usd).toBeCloseTo(cost, 6)
    // no row of the run's own on Costs
    const ids = (await admin("GET", "/v1/costs")).agents.map(
      (a: any) => a.agent,
    )
    expect(ids).not.toContain(done.id)
  }, 300_000)

  /*
   * 1.6.7 (the owner, 2026-12-23: "we should be able to see all information
   * about our jobs.", and "yes" to what goes with it). Which efforts a model
   * offers OpenCode itself says here, on the job's machine.
   */
  test("an agent reads its job whole and changes only what it names; an effort the model lacks is refused; the owner's edit is told, and not undone unseen", async () => {
    const own = `edits-${run}`
    const full = `${starter.id}:${own}`
    const machine = nodes.at(-1)!
    const me = (args: Record<string, unknown>) =>
      callTool(starter.oc, starter.session, "autocode_me", args)
    const now = async () =>
      (await admin("GET", `/v1/jobs/${enc(full)}`)).job as any
    await admin("PATCH", "/v1/settings", {
      agents: { [starter.id]: { "agent.job_mode": "allow" } },
    })
    await settingsTold(starter.id, starter.oc, starter.session)
    const notes = {
      action: "job_set",
      job: own,
      model: "fake/main",
      prompt: `Edit ${run}.\nTwice.`,
      trigger: "fire-only",
      run_usd: 1,
      max_runs: 3,
      host: jobHost,
    }

    // the effort, by OpenCode's list: the agent's set and the owner's
    const offers =
      "the model fake/main does not offer the effort xhigh on " +
      `${machine}; it offers: high`
    expect(await me({ ...notes, variant: "xhigh" })).toContain(offers)
    const refused = await admin("PUT", `/v1/jobs/${job}-effort`, {
      host: jobHost,
      model: "fake/main",
      variant: "xhigh",
      prompt: "x",
      trigger: "fire-only",
    }).catch((err) => err)
    expect(refused.status).toBe(409)
    expect(refused.body.error).toEqual({
      code: "effort_refused",
      message: offers,
    })
    const names = (await admin("GET", "/v1/jobs")).jobs.map((j: any) => j.name)
    expect(names).not.toContain(full)
    expect(names).not.toContain(`${job}-effort`)
    const set = await me({ ...notes, variant: "high" })
    expect(set).toContain(`Job ${full} is set.`)
    expect(set).not.toContain("not checked")

    // read whole, by its short name
    const shown = await me({ action: "job_show", job: own })
    for (const part of [
      `Job ${full}, set by ${starter.id}; last changed `,
      ` by ${starter.id}:`,
      "- variant: high",
      "- run_usd: 1",
      "- max_runs: 3",
      `- host: ${jobHost} (${machine}, `,
      `\n> Edit ${run}.\n> Twice.`,
    ])
      expect(shown).toContain(part)

    // one setting named: the others stay
    expect(await me({ action: "job_set", job: own, max_runs: 4 })).toContain(
      `Job ${full} is changed:\n- max_runs: 3, now 4\n`,
    )
    expect(await now()).toMatchObject({
      variant: "high",
      run_usd: 1,
      max_runs: 4,
      prompt: notes.prompt,
      changed_by: starter.id,
    })

    // the owner edits it: a notice in the agent's session
    await admin("PATCH", `/v1/jobs/${enc(full)}`, { max_runs: 2, run_usd: 5 })
    await settingsTold(
      starter.id,
      starter.oc,
      starter.session,
      `your job ${full} changed`,
    )
    const told = await seen(starter.node, starter.session)
    expect(told).toContain(`[autocode] your job ${full} changed`)
    expect(told).toContain("- run_usd: 1, now 5\n- max_runs: 4, now 2\n")

    // its own notes would undo that: refused, and nothing is changed
    const again = { ...notes, variant: "high" }
    expect(await me(again)).toContain(
      "and you have not seen it since: run_usd is 5, you gave 1; max_runs " +
        "is 2, you gave 3. Nothing was set.",
    )
    expect(await now()).toMatchObject({
      run_usd: 5,
      max_runs: 2,
      changed_by: "owner",
    })
    // it has seen the edit now: the same call is taken (a real model takes
    // longer to its next step than the fake one, which answers at once)
    await Bun.sleep(1000)
    expect(await me(again)).toContain(
      `Job ${full} is changed:\n- run_usd: 5, now 1\n- max_runs: 2, now 3\n`,
    )
  }, 300_000)

  /*
   * 1.6.8 (the owner, 2026-12-23: "message autocode engineer to implement
   * that", of a way to end a run without waiting out its time limit).
   */
  test("an agent cancels a run in the middle of a command: it stops, and its session goes; a run whose session somebody deletes ends at once, and its starter is told", async () => {
    const name = `${job}-cancel`
    const oc = new OpenCode(nodes.at(-1)!)
    const there = (session: string) =>
      oc.getSession(session).catch(() => undefined)
    const me = (args: Record<string, unknown>) =>
      callTool(starter.oc, starter.session, "autocode_me", args)
    const recorded = async (id: string) =>
      (await admin("GET", `/v1/runs/${enc(id)}`)).run as any
    await admin("PUT", `/v1/jobs/${name}`, {
      host: jobHost,
      model: "fake/main",
      prompt: `Hold ${run}.`,
      trigger: "fire-only",
      max_runs: 2,
    })
    // a run whose turn runs a command that would take a minute
    const working = async () => {
      await new FakeModel(oc.node).script(
        [
          {
            match: `Hold ${run}.`,
            tool_calls: [
              {
                name: "shell",
                arguments: { command: "sleep 60", description: "hold" },
              },
            ],
          },
        ],
        true,
      )
      const said = await me({ action: "run", job: name })
      const id = /Started run (\S+);/.exec(said)?.[1] ?? said
      return until(
        async () => {
          const r = await recorded(id)
          if (r.state !== "running" || !r.session) return undefined
          const said = await oc.messages(r.session)
          return JSON.stringify(said).includes("sleep 60") ? r : undefined
        },
        { timeoutMs: 60_000, intervalMs: 300, what: `${id} to work` },
      )
    }

    const one = await working()
    expect(await me({ action: "cancel", id: one.id })).toContain(
      "error: cancel needs text",
    )
    const at = Date.now()
    expect(
      await me({ action: "cancel", id: one.id, text: "not needed" }),
    ).toContain(`Cancelled run ${one.id}: its place is free`)
    expect(await recorded(one.id)).toMatchObject({
      state: "cancelled",
      reason: `by ${starter.id}: not needed`,
      result: null,
    })
    await until(async () => !(await there(one.session)), {
      timeoutMs: 30_000,
      intervalMs: 300,
      what: "the cancelled run's session deleted",
    })
    // not at the end of the command
    expect(Date.now() - at).toBeLessThan(45_000)
    expect(await me({ action: "cancel", id: one.id, text: "again" })).toContain(
      "run_over",
    )

    const two = await working()
    await oc.deleteSession(two.session)
    const over = await until(
      async () => {
        const r = await recorded(two.id)
        return r.state === "running" ? undefined : r
      },
      { timeoutMs: 15_000, intervalMs: 200, what: `${two.id} to end` },
    )
    expect(over).toMatchObject({
      state: "cancelled",
      reason: "its session was deleted in OpenCode",
    })
    const told = async () =>
      (
        (
          await admin(
            "GET",
            `/v1/history?kind=injection.sent&agent=${enc(starter.id)}`,
          )
        ).history as any[]
      ).some((h) =>
        JSON.stringify(h.data.header).includes(`run ${two.id} was cancelled`),
      )
    await until(told, { timeoutMs: 30_000, what: "the starter to be told" })
    // (and that turn over, so that the next tool call is a turn of its own)
    await settingsTold(
      starter.id,
      starter.oc,
      starter.session,
      `run ${two.id} was cancelled`,
    )
    /*
     * The review before 1.6.8, its worst finding: the owner has made the
     * session of a run that works another agent's. Cancelling the run
     * leaves it alone: its turn goes on, and it is not deleted.
     */
    const three = await working()
    const adopted = `${starter.id}:adopted`
    await admin("DELETE", `/v1/agents/${enc(three.id)}`)
    await admin("POST", "/v1/agents", { id: adopted, session: three.session })
    expect(
      await me({ action: "cancel", id: three.id, text: "not needed" }),
    ).toContain(`Its session is the agent ${adopted} now, which goes on.`)
    expect(await recorded(three.id)).toMatchObject({ state: "cancelled" })
    await Bun.sleep(5000)
    expect(await there(three.session)).toBeDefined()
    expect(
      (await admin("GET", `/v1/agents/${enc(adopted)}`)).agent,
    ).toMatchObject({ busy: true })
    await admin("DELETE", `/v1/agents/${enc(adopted)}`)
    await oc.deleteSession(three.session)
    // none of them is a failure: no alert names them
    const items = (await admin("GET", "/v1/inbox")).items as any[]
    for (const r of [one, two, three])
      expect(items.filter((i) => i.title.includes(r.id))).toEqual([])
  }, 240_000)

  /*
   * 1.6.9, seen live on 2026-12-24: the owner went on in the kept session of
   * a run that had ended. Autocode stopped the turn of their "continue",
   * since it came behind notices of OpenCode's that waited there after a
   * stop; and a turn that a Subagent of theirs began by its result, the
   * other Subagents with it. Here the notice that waits is a command's: it
   * ends while the model is silent in the run's last turn, which is then
   * stopped.
   */
  test("the owner goes on in an ended run's session: what they type behind a notice that waits there runs to its end, and so does a turn that begins by itself after it", async () => {
    const name = `${job}-theirs`
    const mark = `THEIRS-${run}`
    const oc = new OpenCode(nodes.at(-1)!)
    const fake = new FakeModel(oc.node)
    const sleeps = (seconds: number, background = false) => ({
      name: "shell",
      arguments: {
        command: `sleep ${seconds}; echo ok`,
        description: "w",
        ...(background ? { background } : {}),
      },
    })
    const rules = ((await admin("GET", "/v1/settings")).rules ?? []) as any[]
    await admin("PATCH", "/v1/settings", {
      rules: [
        ...rules,
        { match: `${name}:*`, settings: { "agent.run_stop_after": "9s" } },
      ],
    })
    let session = ""
    try {
      await admin("PUT", `/v1/jobs/${name}`, {
        host: jobHost,
        model: "fake/main",
        prompt: `Look at ${mark}.`,
        trigger: "fire-only",
        to: "owner",
        delete_session: false,
      })
      // the run is over, its last turn waits for the model
      await fake.script(
        [
          {
            match: `Look at ${mark}.`,
            tool_calls: [
              sleeps(3, true),
              {
                name: "autocode_me",
                arguments: { action: "finish", result: `looked ${mark}` },
              },
            ],
          },
          { match: `Look at ${mark}.`, hang: true },
        ],
        true,
      )
      await admin("POST", `/v1/jobs/${name}/run`)
      const done = await runOf(name, "succeeded")
      session = done.session as string
      const stops = async () =>
        (
          (await admin("GET", "/v1/history?kind=run.stopped&limit=200"))
            .history as any[]
        ).filter((h) => h.data?.id === done.id)
      const said = async () => JSON.stringify(await oc.messages(session))
      // the run's own work after its end is stopped, as before
      await until(async () => (await stops()).length > 0, {
        timeoutMs: 60_000,
        intervalMs: 300,
        what: "the stop of the run's last turn",
      })
      await idle(oc, session)
      // the command's notice waits there
      const waiting = (await oc.api(
        "GET",
        `/api/session/${session}/inbox`,
      )) as any[]
      expect(waiting.map((i) => i.type)).toEqual(["synthetic"])

      // the owner types there
      await fake.script(
        [{ session, reply: `went on ${mark}`, delay_ms: 5000 }],
        true,
      )
      const typed = await oc.run(session, `Go on with ${mark}.`)
      expect(typed.outcome).toBe("succeeded")
      expect(await said()).toContain(`went on ${mark}`)

      // it starts a Subagent, whose result begins a turn by itself
      await fake.script(
        [
          {
            session,
            tool_calls: [
              {
                name: "subagent",
                arguments: {
                  agent: "general",
                  description: "ask",
                  prompt: `${mark} ask`,
                },
              },
            ],
          },
          { session, reply: `asked ${mark}` },
          { session, reply: `heard ${mark}`, delay_ms: 5000 },
          { match: `${mark} ask`, tool_calls: [sleeps(4)] },
          { match: `${mark} ask`, reply: "asked and done" },
        ],
        true,
      )
      await oc.run(session, `Ask somebody about ${mark}.`)
      await until(async () => (await said()).includes(`heard ${mark}`), {
        timeoutMs: 60_000,
        intervalMs: 500,
        what: "the turn that began by itself to run to its end",
      })
      expect((await stops()).length).toBe(1)
    } finally {
      await admin("PATCH", "/v1/settings", { rules })
      if (session) await oc.deleteSession(session).catch(() => {})
    }
  }, 240_000)

  /*
   * 1.6.7 (the owner, 2026-12-23: "yes" to one day in place of "until the
   * owner deletes it"): here 20 seconds, for this job's runs.
   */
  test("a failed run's session is deleted after agent.run_keep_failed; one that somebody typed into, set a goal in or ran a skill in stays", async () => {
    const name = `${job}-failed`
    const oc = new OpenCode(nodes.at(-1)!)
    const there = (session: string) =>
      oc.getSession(session).catch(() => undefined)
    const recorded = async (id: string) =>
      (await admin("GET", `/v1/runs?job=${name}`)).runs.find(
        (x: any) => x.id === id,
      )
    const rules = ((await admin("GET", "/v1/settings")).rules ?? []) as any[]
    await admin("PATCH", "/v1/settings", {
      rules: [
        ...rules,
        { match: `${name}:*`, settings: { "agent.run_keep_failed": "20s" } },
      ],
    })
    const used: any[] = []
    try {
      // runs of one minute; each step costs more than a run may
      await admin("PUT", `/v1/jobs/${name}`, {
        host: jobHost,
        model: "fake/main",
        prompt: `Overspend ${run}.`,
        trigger: "fire-only",
        run_usd: 0.0005,
        max_runs: 4,
      })
      const usage = { prompt_tokens: 1000, completion_tokens: 10 }
      const step = { match: `Overspend ${run}.`, reply: "spent", usage }
      await new FakeModel(oc.node).script([step, step, step, step], true)
      const failed = async () => {
        const { id } = (await admin("POST", `/v1/jobs/${name}/run`)).run
        const r = await until(
          async () => {
            const x = await recorded(id)
            return x?.state === "failed" ? x : undefined
          },
          { timeoutMs: 120_000, intervalMs: 300, what: `${id} to fail` },
        )
        expect(r.reason).toContain("run cap")
        expect(r.session_kept).toBe(true)
        expect(Date.parse(r.session_until) - Date.parse(r.ended)).toBe(20_000)
        return r
      }

      const typed = await failed()
      used.push(typed)
      const before = (await there(typed.session)).time.updated
      await oc.run(typed.session, `What went wrong with ${run}?`)
      // the plugin's look before a deletion goes by this time of OpenCode's:
      // it moves when somebody uses the session
      expect(before).toBeNumber()
      expect((await there(typed.session)).time.updated).toBeGreaterThan(before)

      // a goal is somebody's too: its turn is not stopped
      const goal = await failed()
      used.push(goal)
      await oc.api("POST", `/api/session/${goal.session}/command`, {
        name: "goal",
        text: `Say what went wrong with ${run}.`,
      })
      // and a skill that somebody runs there
      const skill = await failed()
      used.push(skill)
      await oc.api("POST", `/api/experimental/session/${skill.session}/skill`, {
        id: "autocode",
      })

      const alone = await failed()
      expect(await there(alone.session)).toBeDefined()
      await until(async () => !(await there(alone.session)), {
        timeoutMs: 90_000,
        intervalMs: 1000,
        what: "the failed run's session deleted",
      })
      await until(
        async () =>
          (
            (await admin("GET", "/v1/history?kind=run.session_deleted"))
              .history as any[]
          ).some(
            (h) =>
              h.data?.id === alone.id && h.data.by === "agent.run_keep_failed",
          ),
        { timeoutMs: 15_000, intervalMs: 500, what: "its deletion in History" },
      )
      expect(await recorded(alone.id)).toMatchObject({
        state: "failed",
        session_kept: false,
        session_until: null,
      })
      // the others' time was over before: somebody went on in them
      for (const r of used) {
        await until(async () => (await recorded(r.id)).session_until === null, {
          timeoutMs: 15_000,
          what: `${r.id} to have no end`,
        })
        expect(await there(r.session), r.id).toBeDefined()
        expect((await recorded(r.id)).session_kept).toBe(true)
      }
      const stopped = (await admin("GET", "/v1/history?kind=run.stopped"))
        .history as any[]
      const ids = stopped.map((h) => h.data?.id)
      expect(ids).not.toContain(typed.id)
      expect(ids).not.toContain(goal.id)
    } finally {
      await admin("PATCH", "/v1/settings", { rules })
      for (const r of used)
        await admin("DELETE", `/v1/runs/${enc(r.id)}/session`).catch(() => {})
    }
  }, 300_000)
})
