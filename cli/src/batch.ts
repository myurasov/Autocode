/*
 * `autocode batch` (1.8.0): a batch of runs of a job, for the owner and, as
 * me, fire and send, in an agent's shell: its texts come from a file and the
 * results go into files, so that neither passes through a model's context.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { CliError, type Parsed } from "./args.ts"
import { local, table } from "./commands.ts"
import { connect } from "./connect.ts"
import { numberOf } from "./options.ts"

const enc = encodeURIComponent
const usd = (n: unknown) => `$${Number(n ?? 0).toFixed(2)}`

function print(args: Parsed, data: unknown, text: () => string) {
  console.log(
    args.switches.has("json") ? JSON.stringify(data, null, 2) : text(),
  )
}

function usage(text: string): never {
  throw new CliError(`usage: autocode batch ${text}`, 2)
}

/*
 * Whether a file is one JSON object (1.8.1; seen live: its lines became
 * runs): over several lines, also a broken one, or with a list of texts in
 * it. An object on each line is a text on each line.
 */
function isObject(text: string): boolean {
  if (!/^\{\s*("|\}|$)/.test(text) || !text.endsWith("}")) return false
  const lines = text.split("\n")
  try {
    const whole = JSON.parse(text)
    return (
      lines.length > 1 ||
      Object.values(whole).some(
        (v) => Array.isArray(v) && v.some((x) => typeof x === "string"),
      )
    )
  } catch {
    return lines[0]!.trim() === "{" || lines.at(-1)!.trim() === "}"
  }
}

// The texts of a file: a JSON list, else one a line, empty lines left out.
export function textsOf(content: string): string[] {
  const text = content.replace(/^\uFEFF/, "").trim()
  if (isObject(text))
    throw new CliError(
      'the texts are a JSON object: give a list, like ["one", "two"], or ' +
        "one text a line",
    )
  // (also one that lost its end: else its lines would start runs)
  if (
    /^\[\s*("|$)/.test(text) ||
    (text.startsWith("[") && text.endsWith("]"))
  ) {
    let list: unknown
    try {
      list = JSON.parse(text)
    } catch (err) {
      throw new CliError(
        `the texts are no JSON list: ${(err as Error).message}`,
      )
    }
    if (!Array.isArray(list) || list.some((x) => typeof x !== "string"))
      throw new CliError("the texts are no JSON list of texts")
    return list
  }
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
}

// How far it is, in a sentence.
export function progress(b: any): string {
  return (
    `${b.over} of ${b.total} over` +
    (b.failed ? ` (${b.failed} failed)` : "") +
    (b.working ? `, ${b.working} at work` : "") +
    (b.waiting ? `, ${b.waiting} waiting` : "") +
    (b.not_started ? `, ${b.not_started} never started` : "")
  )
}

const money = (b: any) => usd(b.spent) + (b.usd ? ` of ${usd(b.usd)}` : "")

const said = (b: any) =>
  `batch ${b.id} of ${b.job}: ${b.state}, ${progress(b)}, ${money(b)}` +
  (b.reason ? `; ${b.reason}` : "") +
  (b.waits ? `; it waits: ${b.waits}` : "")

/*
 * What start and set give. A number that is none is refused here: JSON has
 * no word for it but null, and that is "none" for the server: a mistyped
 * ceiling was no ceiling (the review before 1.8.0). `off`, in a change: none.
 */
function settings(f: Record<string, string>, change = false) {
  const number = (flag: string): number | null | undefined => {
    const typed = f[flag]?.trim()
    if (typed === undefined) return undefined
    if (change && typed.toLowerCase() === "off") return null
    return numberOf(flag, typed)
  }
  const atOnce = number("at-once")
  const ceiling = number("usd")
  return {
    ...(atOnce !== undefined ? { at_once: atOnce } : {}),
    ...(ceiling !== undefined ? { usd: ceiling } : {}),
    ...(f.tell !== undefined ? { tell: f.tell } : {}),
  }
}

export async function batch(args: Parsed): Promise<number> {
  const [sub, name, dir] = args.words
  const f = args.flags
  if (sub === "start") {
    if (!name || !f.texts)
      usage(
        "start JOB --texts FILE [--at-once N] [--usd DOLLARS] [--tell STEPS]",
      )
    const given = settings(f)
    const texts = textsOf(
      f.texts === "-"
        ? await Bun.stdin.text()
        : readFileSync(resolve(f.texts), "utf8"),
    )
    const res = await connect(args).call(
      "POST",
      `/v1/jobs/${enc(name)}/batch`,
      { texts, ...given },
    )
    print(
      args,
      res.batch,
      () =>
        `started batch ${res.batch.id}: ${res.batch.total} run` +
        `${res.batch.total === 1 ? "" : "s"} of ${res.batch.job}` +
        // (1.8.1: a ceiling that was meant and not given is seen here)
        (res.batch.usd ? `; ceiling ${usd(res.batch.usd)}` : "; no ceiling") +
        (res.note ? `; ${res.note}` : ""),
    )
    return 0
  }
  const c = connect(args)
  if (sub === "list" || !sub) {
    const res = await c.call(
      "GET",
      `/v1/batches${f.job ? `?job=${enc(f.job)}` : ""}`,
    )
    print(args, res.batches, () =>
      res.batches.length
        ? table(
            res.batches.map((b: any) => [
              b.id,
              b.job,
              b.started_by,
              b.state,
              progress(b),
              money(b),
              local(b.created_at),
            ]),
            ["BATCH", "JOB", "BY", "STATE", "RUNS", "COST", "STARTED"],
          )
        : "no batches",
    )
    return 0
  }
  if (!name) usage("start | list | show ID | set ID | cancel ID | save ID DIR")
  const path = `/v1/batches/${enc(name)}`
  if (sub === "show") {
    const { batch: b } = await c.call("GET", path)
    print(args, b, () =>
      [
        said(b),
        table(
          b.runs.map((r: any) => [
            String(r.n),
            r.run ?? "—",
            r.state,
            usd(r.cost),
            r.text,
            r.line,
          ]),
          ["N", "RUN", "STATE", "COST", "TEXT", "RESULT"],
        ),
      ].join("\n"),
    )
    return 0
  }
  if (sub === "set") {
    const goOn = args.switches.has("go-on")
    const change = { ...settings(f, true), ...(goOn ? { go_on: true } : {}) }
    if (!Object.keys(change).length)
      usage("set ID [--at-once N] [--usd DOLLARS] [--tell STEPS] [--go-on]")
    const res = await c.call("PATCH", path, change)
    print(args, res.batch, () => said(res.batch))
    return 0
  }
  if (sub === "cancel") {
    const res = await c.call("POST", `${path}/cancel`, {
      ...(f.text ? { text: f.text } : {}),
      ...(args.switches.has("running") ? { running: true } : {}),
    })
    print(args, res.batch, () => said(res.batch))
    return 0
  }
  if (sub === "save") {
    if (!dir) usage("save ID DIR")
    const { batch: b } = await c.call("GET", path)
    // a folder of the batch's own: the runs of another have the same numbers
    const to = resolve(dir, b.id)
    mkdirSync(to, { recursive: true })
    const over = b.runs.filter((r: any) =>
      ["succeeded", "failed", "cancelled"].includes(r.state),
    )
    const digits = Math.max(3, String(b.total).length)
    const files: string[] = []
    for (const r of over) {
      const file = resolve(
        to,
        `${String(r.n).padStart(digits, "0")}-${r.state}.md`,
      )
      files.push(file)
      const { run } = await c.call("GET", `${path}/runs/${r.n}`)
      // (1.8.1: with what OpenCode said of the failed turn)
      const said = run.error_message
        ? `. OpenCode said: ${run.error_message}`
        : ""
      writeFileSync(
        file,
        run.result ??
          `(no result${run.reason ? `: ${run.reason}` : ""}${said})\n`,
      )
    }
    print(
      args,
      files,
      () =>
        `${files.length} result${files.length === 1 ? "" : "s"} of ` +
        `${b.total} in ${to}` +
        (b.working + b.waiting
          ? `; not over yet: ${b.working + b.waiting}`
          : ""),
    )
    return 0
  }
  usage("start | list | show ID | set ID | cancel ID | save ID DIR")
}
