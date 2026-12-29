/*
 * The CLI's tier 0b commands: me, fire and send (a script in an agent's shell
 * acts as its agent with these only: the owner, 2026-11-07; the owner names
 * any agent), and the owner's wakes, wake, messages, inbox, answer, pause,
 * resume, stop-all and resume-all; retry (tier 0b3); locks (tier 0c);
 * jobs (tier 0f); and model (1.4.0).
 */

import { CliError, type Parsed } from "./args.ts"
import { local, table } from "./commands.ts"
import { type Connection, connect } from "./connect.ts"
import { numberOf } from "./options.ts"

const enc = encodeURIComponent

function print(args: Parsed, data: unknown, text: () => string) {
  console.log(
    args.switches.has("json") ? JSON.stringify(data, null, 2) : text(),
  )
}

function usage(text: string): never {
  throw new CliError(`usage: autocode ${text}`, 2)
}

// "me" is the calling agent (a script in its shell); any other word an ID.
async function agentOf(c: Connection, word: string): Promise<string> {
  if (word !== "me") return word
  const me = await c.call("GET", "/v1/me")
  if (!me?.registered)
    throw new CliError("this session is not registered as an agent", 1)
  return me.agent.id as string
}

export async function me(args: Parsed): Promise<number> {
  const c = connect(args)
  const res = await c.call("GET", "/v1/me")
  // the jobs that the agent set, each whole (1.6.7; a server from before
  // does not have them)
  if (res.registered && args.switches.has("json")) {
    const own = await c.call("GET", "/v1/me/jobs").catch(() => undefined)
    if (own) res.jobs = own.jobs
  }
  print(args, res, () => {
    if (!res.registered)
      return `this session is not registered (${res.session})`
    const a = res.agent
    return [
      `${a.id}: ${a.status} on ${a.machine} (session ${a.session})`,
      ...(a.description ? [a.description] : []),
    ].join("\n")
  })
  return 0
}

function wakeTable(wakes: any[]): string {
  if (!wakes.length) return "no wakes"
  return table(
    wakes.map((w) => [
      w.agent,
      w.name,
      w.trigger,
      local(w.next),
      // with its own time limit, when it has one (1.1.0)
      (w.check ?? "") + (w.check_timeout ? ` (up to ${w.check_timeout})` : ""),
      // what it cost in the last 7 days (1.1.0): the turns its prompts
      // started, and their dollars
      String(w.week?.turns ?? ""),
      w.week ? `$${Number(w.week.usd).toFixed(2)}` : "",
      // of it, what its turns' first steps cost to load the context
      // (1.1.0-rc7)
      w.week?.reload_usd === undefined
        ? ""
        : `$${Number(w.week.reload_usd).toFixed(2)}`,
      local(w.updated_at),
      String(w.text).split("\n")[0] ?? "",
    ]),
    [
      "AGENT",
      "NAME",
      "TRIGGER",
      "NEXT",
      "CHECK",
      "TURNS 7D",
      "COST 7D",
      "RELOAD 7D",
      "LAST SET",
      "TEXT",
    ],
  )
}

export async function wakes(args: Parsed): Promise<number> {
  const c = connect(args)
  const [agent] = args.words
  const res = await c.call(
    "GET",
    agent ? `/v1/agents/${enc(agent)}/wakes` : "/v1/wakes",
  )
  print(args, res.wakes, () => wakeTable(res.wakes))
  return 0
}

export async function wake(args: Parsed): Promise<number> {
  const [sub, who, name] = args.words
  const f = args.flags
  if (sub === "set") {
    if (!who || !name || !f.trigger || !f.text)
      usage(
        "wake set AGENT NAME --trigger TRIGGER --text TEXT " +
          "[--check COMMAND] [--check-timeout DURATION]",
      )
    const res = await connect(args).call(
      "PUT",
      `/v1/agents/${enc(who)}/wakes/${enc(name)}`,
      {
        text: f.text,
        trigger: f.trigger,
        ...(f.check ? { check: f.check } : {}),
        ...(f["check-timeout"] ? { check_timeout: f["check-timeout"] } : {}),
      },
    )
    const w = res.wake
    print(
      args,
      w,
      () =>
        `wake ${w.name} of ${w.agent} set: ${w.trigger}; ` +
        (w.next ? `next ${local(w.next)}` : "no time of its own"),
    )
    return 0
  }
  if (sub === "cancel") {
    if (!who || !name) usage("wake cancel AGENT NAME")
    const res = await connect(args).call(
      "DELETE",
      `/v1/agents/${enc(who)}/wakes/${enc(name)}`,
    )
    print(args, res, () => `cancelled wake ${name} of ${who}`)
    return 0
  }
  usage("wake set|cancel ...")
}

export async function fire(args: Parsed): Promise<number> {
  const [who, name] = args.words
  if (!who || !name) usage("fire AGENT|me WAKE [--text TEXT]")
  const c = connect(args)
  const agent = await agentOf(c, who)
  const res = await c.call(
    "POST",
    `/v1/agents/${enc(agent)}/wakes/${enc(name)}/fire`,
    args.flags.text ? { text: args.flags.text } : {},
  )
  print(args, res, () => `fired ${name} of ${agent}`)
  return 0
}

export async function send(args: Parsed): Promise<number> {
  const [to, ...words] = args.words
  const f = args.flags
  if (!to || !words.length)
    usage(
      "send TO TEXT... [--subject S] [--reply-to ID] [--report] [--buffer] " +
        "[--answer-by TIME [--remind]] [--replaces ID]",
    )
  // --report: to the owner, needing no answer (1.1.0)
  const report = args.switches.has("report")
  const res = await connect(args).call("POST", "/v1/messages", {
    to: to.includes(",") ? to.split(",").filter(Boolean) : to,
    ...(f.subject ? { subject: f.subject } : {}),
    ...(f["reply-to"] ? { reply_to: f["reply-to"] } : {}),
    text: words.join(" "),
    ...(report ? { report: true } : {}),
    // 1.7.0: not urgent, an answer by a set time, in an earlier one's place
    ...(args.switches.has("buffer") ? { buffer: true } : {}),
    ...(f["answer-by"] ? { answer_by: f["answer-by"] } : {}),
    ...(args.switches.has("remind") ? { remind: true } : {}),
    ...(f.replaces ? { replaces: f.replaces } : {}),
  })
  const kept = res.messages.map((m: any) => m.kept_until).filter(Boolean)
  const by = res.messages.find((m: any) => m.answer_by)?.answer_by
  print(
    args,
    res,
    () =>
      `sent to ${res.recipients.join(", ")} ` +
      `(${res.messages.map((m: any) => m.id).join(", ")})` +
      (report ? ", as a report" : "") +
      (kept.length
        ? `; not urgent: with others, by ${local(kept.sort().at(-1))}`
        : "") +
      (by ? `; an answer is wanted by ${local(by)}` : "") +
      // 1.8.1: what it answered, and what its receivers still wait for
      // from the sender
      (res.answered ? `; it counts as the answer to ${res.answered}` : "") +
      (res.asked ?? [])
        .map(
          (x: any) =>
            (res.answered
              ? `; ${x.from} still waits for an answer to `
              : `; not an answer: ${x.from} waits for one to `) +
            `${x.id} by ${local(x.by)} (--reply-to ${x.id})`,
        )
        .join("") +
      (res.replaced
        ? `; ${res.replaced.id} ` +
          (res.replaced.taken_back
            ? "is taken back"
            : res.replaced.state === "dropped"
              ? "was taken back or dropped before"
              : "was delivered already and stays")
        : "") +
      (res.skipped?.length
        ? `; skipped (not registered): ${res.skipped.join(", ")}`
        : "") +
      // another server's agents (1.2.0): what waits for its server, and
      // what was not sent, each with the reason
      (res.waiting ?? [])
        .map(
          (w: any) =>
            `; waiting: ${w.id} to ${w.to} (${w.reason}), tried until ` +
            local(w.until),
        )
        .join("") +
      (res.refused?.length
        ? `; not sent: ${res.refused
            .map((r: any) => `${r.to} (${r.reason})`)
            .join("; ")}`
        : ""),
  )
  return 0
}

// Every message (its state: queued, processed with how, or dropped), or one
// whole: the owner's; never changes a state.
export async function messages(args: Parsed): Promise<number> {
  const [sub, id] = args.words
  const c = connect(args)
  if (sub === "read") {
    if (!id) usage("messages read ID")
    const res = await c.call("GET", `/v1/messages/${enc(id)}`)
    const m = res.message
    print(
      args,
      res,
      () =>
        `message ${m.id} from ${m.from} to ${m.to}` +
        (m.subject ? `, subject "${m.subject}"` : "") +
        (m.reply_to ? `, in reply to ${m.reply_to}` : "") +
        `:\n${m.text}`,
    )
    return 0
  }
  // 1.7.0: the owner's own is taken back, or its answer waited for no more
  if (sub === "close") {
    if (!id) usage("messages close ID [--text WHY]")
    const res = await c.call(
      "POST",
      `/v1/messages/${enc(id)}/close`,
      args.flags.text ? { text: args.flags.text } : {},
    )
    print(args, res, () =>
      res.taken_back
        ? `took back ${id}: ${res.message.to} does not get it`
        : `no answer to ${id} is waited for any more`,
    )
    return 0
  }
  if (sub)
    usage("messages [--from P] [--to P] | messages read ID | messages close ID")
  // by sender and recipient: ID patterns (the owner, 2026-11-17)
  const query = new URLSearchParams()
  for (const key of ["from", "to"] as const) {
    const v = args.flags[key]
    if (typeof v === "string" && v.trim()) query.set(key, v.trim())
  }
  const q = query.toString()
  const res = await c.call("GET", `/v1/messages${q ? `?${q}` : ""}`)
  print(args, res.messages, () =>
    res.messages.length
      ? table(
          res.messages.map((m: any) => [
            m.id,
            m.from,
            m.to,
            m.subject,
            String(m.size),
            // processed, with how (the owner, 2026-11-09, 2026-11-10)
            m.state === "processed" && m.processed_via
              ? `processed (${m.processed_via})`
              : m.state,
            local(m.created_at),
          ]),
          ["ID", "FROM", "TO", "SUBJECT", "SIZE", "STATE", "CREATED"],
        )
      : q
        ? "no message matches"
        : "no messages",
  )
  return 0
}

export async function inbox(args: Parsed): Promise<number> {
  const [sub, id] = args.words
  const c = connect(args)
  const all = args.switches.has("all")
  // an agent pattern, as on the Inbox tab (the owner, 2026-11-17)
  const match = typeof args.flags.match === "string" ? args.flags.match : ""
  if (sub === "close" && all && !id) {
    // an empty pattern (an unset variable in a script) is not "all" (the
    // review before 1.0.0)
    if (args.flags.match !== undefined && !match.trim())
      throw new CliError("--match needs a pattern, like kaggle:*", 2)
    // Close All (the owner, 2026-11-17): messages and alerts; asks stay
    const q = match.trim() ? `?match=${enc(match.trim())}` : ""
    const res = await c.call("POST", `/v1/inbox/close-all${q}`)
    const n = Number(res.closed)
    print(
      args,
      res,
      () => `closed ${n} inbox item${n === 1 ? "" : "s"}; asks stay open`,
    )
    return 0
  }
  if (sub === "close") {
    if (!id) usage("inbox close ID | inbox close --all [--match PATTERN]")
    const res = await c.call("POST", `/v1/inbox/${enc(id)}/close`)
    print(args, res, () => `closed ${id}`)
    return 0
  }
  if (sub)
    usage(
      "inbox [--all] [--match PATTERN] | inbox close ID | " +
        "inbox close --all [--match PATTERN]",
    )
  const query = new URLSearchParams()
  if (all) query.set("all", "1")
  if (match.trim()) query.set("match", match.trim())
  const q = query.toString()
  const res = await c.call("GET", `/v1/inbox${q ? `?${q}` : ""}`)
  print(args, res.items, () =>
    res.items.length
      ? table(
          res.items.map((i: any) => [
            i.id,
            // a message marked as a report (1.1.0)
            i.report ? "report" : i.kind,
            i.agent ?? "",
            // where an ask went (tier 0d): owner, or agent:<id>
            String(i.routed ?? "").replace(/^agent:/, "") || "",
            i.title,
            local(i.created_at),
          ]),
          ["ID", "KIND", "AGENT", "TO", "TITLE", "CREATED"],
        )
      : match.trim()
        ? `no inbox item matches ${match.trim()}`
        : "the inbox is empty",
  )
  return 0
}

/*
 * Answers an inbox item: a message (the reply goes to the agent), or an ask
 * (tier 0d): a question (an option or words), a permission (once, always or
 * reject: why) or an approval (approve or reject, then an option and a note).
 */
export async function answer(args: Parsed): Promise<number> {
  const [id, ...words] = args.words
  if (!id || !words.length) usage("answer ID TEXT...")
  const path = id.startsWith("ask_")
    ? `/v1/asks/${enc(id)}/answer`
    : `/v1/inbox/${enc(id)}/answer`
  const res = await connect(args).call("POST", path, {
    text: words.join(" "),
  })
  print(args, res, () => `answered ${id}`)
  return 0
}

export async function pause(args: Parsed, resume: boolean): Promise<number> {
  const [agent] = args.words
  if (!agent) usage(`${resume ? "resume" : "pause"} AGENT`)
  const res = await connect(args).call(
    "POST",
    `/v1/agents/${enc(agent)}/${resume ? "resume" : "pause"}`,
  )
  print(args, res, () => `${agent} ${resume ? "resumed" : "paused"}`)
  return 0
}

// Every lock with its holders and queue, one row per holder (tier 0c).
function lockTable(locks: any[]): string {
  if (!locks.length) return "no locks"
  const rows: string[][] = []
  for (const l of locks) {
    const queue = l.queue.map((q: any) => q.agent).join(", ")
    const held = l.holders.length ? l.holders : [null]
    for (const [i, h] of held.entries())
      rows.push([
        i ? "" : l.name,
        i ? "" : String(l.max),
        h?.agent ?? "",
        h ? local(h.expires) : "",
        i ? "" : queue,
      ])
  }
  return table(rows, ["LOCK", "MAX", "HOLDER", "EXPIRES", "QUEUE"])
}

export async function locks(args: Parsed): Promise<number> {
  const [first, name, agent] = args.words
  const c = connect(args)
  if (first === "release") {
    if (!name || !agent) usage("locks release NAME AGENT")
    const whoami = await c.call("GET", "/v1/whoami")
    if (whoami.kind !== "admin")
      throw new CliError(
        "only the owner releases an agent's hold here; an agent releases " +
          "its own in the conversation (autocode_lock action=release)",
        2,
      )
    const res = await c.call("POST", `/v1/locks/${enc(name)}/release`, {
      agent,
    })
    print(args, res, () =>
      res.released === "queued"
        ? `took ${agent} out of the queue of ${name}`
        : `released ${agent}'s hold on ${name}`,
    )
    return 0
  }
  const res = await c.call(
    "GET",
    `/v1/locks${first ? `?match=${enc(first)}` : ""}`,
  )
  print(args, res.locks, () => lockTable(res.locks))
  return 0
}

// A retry now for an agent in the error state (tier 0b3).
export async function retry(args: Parsed): Promise<number> {
  const [agent] = args.words
  if (!agent) usage("retry AGENT")
  const res = await connect(args).call("POST", `/v1/agents/${enc(agent)}/retry`)
  print(args, res, () => `${agent}: a retry comes now`)
  return 0
}

/*
 * The owner sets an agent's model and effort (1.4.0), or reads them (with
 * neither given). The server answers a change only when the plugin of the
 * agent's machine has made it, or after 15 seconds without its answer: the
 * call is given longer than that, so that the server's own words for it
 * come through.
 */
export async function model(args: Parsed): Promise<number> {
  const [agent, to, ...more] = args.words
  if (!agent || more.length) usage("model AGENT [MODEL] [--effort EFFORT]")
  // --effort "" is an effort: none
  const effort = args.flags.effort
  const c = connect(args)
  const res =
    to === undefined && effort === undefined
      ? await c.call("GET", `/v1/agents/${enc(agent)}`)
      : await c.call(
          "POST",
          `/v1/agents/${enc(agent)}/model`,
          {
            ...(to === undefined ? {} : { model: to }),
            ...(effort === undefined ? {} : { effort }),
          },
          25_000,
        )
  print(args, res, () => {
    const a = res.agent
    return a.model
      ? `${a.id}: model ${a.model}, ` +
          (a.effort ? `effort ${a.effort}` : "no effort")
      : `${a.id}: model not known yet (the agent has run no step)`
  })
  return 0
}

const agentsText = (ids: string[]) =>
  `${ids.length} agent${ids.length === 1 ? "" : "s"}` +
  (ids.length ? ` (${ids.join(", ")})` : "")

export async function stopAll(args: Parsed): Promise<number> {
  const res = await connect(args).call("POST", "/v1/stop-all")
  print(
    args,
    res,
    () =>
      `paused ${agentsText(res.paused)}; interrupted ` +
      `${res.interrupted.length} session` +
      (res.interrupted.length === 1 ? "" : "s"),
  )
  return 0
}

export async function resumeAll(args: Parsed): Promise<number> {
  const res = await connect(args).call("POST", "/v1/resume-all")
  print(args, res, () => `resumed ${agentsText(res.resumed)}`)
  return 0
}

// Jobs and their runs (tier 0f).
export async function job(args: Parsed): Promise<number> {
  const [sub, name] = args.words
  const f = args.flags
  const c = connect(args)
  if (sub === "set") {
    if (!name || !f.host || !f.model || !f.prompt || !f.trigger)
      usage(
        "job set NAME --host HOST --model PROVIDER/MODEL --prompt TEXT " +
          "--trigger TRIGGER [--to TO] [--description TEXT] " +
          "[--variant VARIANT] [--agent OPENCODE_AGENT] " +
          "[--timeout DURATION] [--run-usd DOLLARS] [--max-runs N] " +
          "[--keep-session]",
      )
    const res = await c.call("PUT", `/v1/jobs/${enc(name)}`, {
      host: f.host,
      model: f.model,
      prompt: f.prompt,
      trigger: f.trigger,
      ...(f.to ? { to: f.to } : {}),
      ...(f.description ? { description: f.description } : {}),
      ...(f.variant ? { variant: f.variant } : {}),
      ...(f.agent ? { agent: f.agent } : {}),
      ...(f.timeout ? { timeout: f.timeout } : {}),
      // (1.8.1: a cap that is no number is refused; it was no cap)
      ...(f["run-usd"] !== undefined
        ? {
            run_usd:
              f["run-usd"].trim().toLowerCase() === "off"
                ? "off"
                : numberOf("run-usd", f["run-usd"]),
          }
        : {}),
      // 1.6.0: how many runs of it may work at the same time
      ...(f["max-runs"] !== undefined
        ? { max_runs: numberOf("max-runs", f["max-runs"]) }
        : {}),
      ...(args.switches.has("keep-session") ? { delete_session: false } : {}),
    })
    const j = res.job
    // (1.6.7: whether the model has the effort could not be asked)
    const { unchecked } = res
    print(
      args,
      unchecked ? { ...j, unchecked } : j,
      () =>
        `job ${j.name} set: ${j.trigger} on ${j.host}` +
        (j.next ? `; next ${local(j.next)}` : "") +
        (j.max_runs > 1 ? `; up to ${j.max_runs} runs at a time` : "") +
        (unchecked ? `; its effort was not checked: ${unchecked}` : ""),
    )
    return 0
  }
  if (sub === "list" || !sub) {
    const res = await c.call("GET", "/v1/jobs")
    print(args, res.jobs, () =>
      res.jobs.length
        ? table(
            res.jobs.map((j: any) => [
              j.name,
              `${j.machine}:${j.directory}${j.online ? "" : " (offline)"}`,
              j.model,
              j.trigger,
              local(j.next),
              // a job with several runs at a time (1.6.0) says how many
              // of them work now, of how many
              [
                j.last_run
                  ? `${j.last_run.state} ${local(j.last_run.started)}`
                  : "",
                // (also after it was set lower while several work)
                j.max_runs > 1 || j.running > 1
                  ? `${j.running ?? 0} of ${j.max_runs ?? 1} running`
                  : "",
              ]
                .filter(Boolean)
                .join(", "),
              // an agent's job names it (the owner, 2026-11-09)
              j.created_by ?? "owner",
            ]),
            ["NAME", "WHERE", "MODEL", "TRIGGER", "NEXT", "LAST RUN", "SET BY"],
          )
        : "no jobs",
    )
    return 0
  }
  if (sub === "run") {
    if (!name) usage("job run NAME [--text TEXT]")
    const res = await c.call(
      "POST",
      `/v1/jobs/${enc(name)}/run`,
      f.text ? { text: f.text } : {},
    )
    print(args, res.run, () => `started run ${res.run.id}`)
    return 0
  }
  // 1.6.8: a run is ended before its time
  if (sub === "cancel") {
    if (!name) usage("job cancel RUN [--text WHY]")
    const res = await c.call(
      "POST",
      `/v1/runs/${enc(name)}/cancel`,
      f.text ? { text: f.text } : {},
    )
    // (another agent has its session by now: that goes on)
    const other = res.session_agent
    print(
      args,
      other ? { ...res.run, session_agent: other } : res.run,
      () =>
        `cancelled run ${res.run.id} ` +
        `($${Number(res.run.cost ?? 0).toFixed(2)} so far)` +
        (other ? `; its session is the agent ${other} now, and goes on` : ""),
    )
    return 0
  }
  if (sub === "runs") {
    const res = await c.call(
      "GET",
      `/v1/runs${name ? `?job=${enc(name)}` : ""}`,
    )
    // 1.8.1: what OpenCode said of the failed turn that ended a run, a
    // line for each under the table (the table has the reason's start)
    const said = res.runs
      .filter((r: any) => r.error_message)
      .map((r: any) => `${r.id}: ${r.error_message}`)
    print(args, res.runs, () =>
      res.runs.length
        ? table(
            res.runs.map((r: any) => [
              r.id,
              r.by,
              r.state,
              local(r.started),
              // the model it started with, its effort after it
              r.model ? `${r.model}${r.variant ? ` (${r.variant})` : ""}` : "—",
              `$${Number(r.cost ?? 0).toFixed(2)}`,
              // (a failed run may have a last reply, 1.6.13)
              String(r.reason ?? r.result ?? "")
                .split("\n")[0]!
                .slice(0, 60),
            ]),
            ["RUN", "BY", "STATE", "STARTED", "MODEL", "COST", "RESULT"],
          ) + (said.length ? `\n\nOpenCode said:\n${said.join("\n")}` : "")
        : "no runs",
    )
    return 0
  }
  if (sub === "delete-session") {
    if (!name) usage("job delete-session RUN")
    const res = await c.call("DELETE", `/v1/runs/${enc(name)}/session`)
    print(args, res, () => `deleted the session ${res.deleted} of ${name}`)
    return 0
  }
  if (sub === "delete") {
    if (!name) usage("job delete NAME")
    const res = await c.call("DELETE", `/v1/jobs/${enc(name)}`)
    print(args, res, () => `deleted job ${name}`)
    return 0
  }
  usage("job set|list|run|cancel|runs|delete|delete-session ...")
}
