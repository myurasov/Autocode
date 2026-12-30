/*
 * What `autocode fallback defaults` proposes (1.5.0; the owner,
 * 2026-12-12: "i want sensible defaults that autocode cli can configure on
 * request for the user from whats currently in oc config"): a row for each
 * model that an agent runs on and that has none. The substitute is the
 * same model through another provider; else the nearest model of the same
 * line; else nothing. It must be offered on every machine (of those that
 * answered) where the model's agents run, and deprecated on none of them.
 * Two models may get each other (1.6.12); among equals one that does not
 * lead back comes first: it covers more.
 * Another provider (the ID's first part) comes before the model's own:
 * while a provider is down, all of its routes are.
 *
 * A model is told by the last part of its ID, as words. The review before
 * 1.5.0 found that anything looser calls a variant "the same model" (a
 * name's "(Non-Reasoning)", a "-fast", a larger context window), and
 * `--yes` writes what is proposed: so every word that is no number, no
 * cloud, no region and no maker is part of the model's line.
 */

import { toolless } from "@autocode/shared"

// A model as OpenCode's list of a machine has it.
export interface Offered {
  // provider/model
  id: string
  name?: string | null
  status?: string | null
}

export interface Proposal {
  model: string
  substitute: string | null
  /*
   * same: the same model; line: the nearest of its line. Nothing proposed:
   * none (nothing of its line is offered), deprecated (what is offered is
   * deprecated), partial (it is not offered on every machine of the
   * model's agents), unasked (none of its agents' machines answered).
   */
  why:
    | "same"
    | "line"
    | "none"
    | "deprecated"
    | "partial"
    | "unasked"
    // 1.6.0: all that could take its place is on a provider without
    // Autocode's tools
    | "toolless"
  // the substitute comes through the model's own provider: no help while
  // that provider is down
  same_provider?: boolean
}

// A model told as words: its line (opus, gpt-mini), its version's
// numbers, and a snapshot's date (20261101) where its ID has one.
export interface ModelKey {
  line: string
  version: number[]
  date: string
}

// Words that say nothing of which model it is: a cloud, a region, a maker.
const NOISE = new Set([
  "bedrock",
  "vertex",
  "azure",
  "aws",
  "gcp",
  "us",
  "eu",
  "apac",
  "global",
  "latest",
  "anthropic",
  "openai",
  "google",
  "claude",
])

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !NOISE.has(w))
const isNumber = (w: string) => /^\d+$/.test(w)
const isDate = (w: string) => /^\d{8}$/.test(w)

/*
 * A model's line, version and date, from the last part of its ID. Its
 * name in OpenCode's list gives the version where the ID has none ("Fable
 * 5.2" of claude-agent/fable), and nothing else; what a name says in
 * brackets is left out.
 */
export function modelKey(model: Offered): ModelKey {
  const own = words(model.id.slice(model.id.lastIndexOf("/") + 1))
  let version = own.filter((w) => isNumber(w) && !isDate(w)).map(Number)
  if (!version.length && model.name)
    version = words(model.name.replace(/\[[^\]]*\]|\([^)]*\)/g, ""))
      .filter((w) => isNumber(w) && !isDate(w))
      .map(Number)
  return {
    line: own.filter((w) => !isNumber(w)).join("-"),
    version,
    date: own.find(isDate) ?? "",
  }
}

const same = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n, i) => n === b[i])

// A version as one whole number, for how near two are: 5.5 and 5.4 are
// nearer than 5.5 and 4.9. Up to four parts, each below 1000.
const size = (v: number[]) =>
  v
    .slice(0, 4)
    .reduce((sum, n, i) => sum + Math.min(n, 999) * 1000 ** (3 - i), 0)

// A model's provider as OpenCode has it: its ID's first part.
const provider = (id: string) => id.slice(0, id.indexOf("/"))

export function propose(input: {
  // the models the agents run on, each with its agents' machines
  inUse: Record<string, string[]>
  // what OpenCode offers on each machine that answered
  offered: Record<string, Offered[]>
  // the providers without Autocode's tools on each of them (1.8.4), as its
  // server says; a machine that is not here: those of TOOLLESS_PROVIDERS
  without?: Record<string, string[]>
  // the table's rows: a model and its substitute
  rows: Record<string, string>
}): Proposal[] {
  const rows = new Map(Object.entries(input.rows))
  // 1 when MODEL going on with TO would come back to MODEL, else 0
  const back = (model: string, to: string) => {
    const seen = new Set<string>()
    for (let at: string | undefined = to; at; at = rows.get(at)) {
      if (at === model) return 1
      if (seen.has(at)) return 0
      seen.add(at)
    }
    return 0
  }
  const out: Proposal[] = []
  for (const model of Object.keys(input.inUse).sort()) {
    if (rows.has(model)) continue
    const lists = (input.inUse[model] ?? [])
      .map((m) => input.offered[m])
      .filter((l): l is Offered[] => !!l)
    if (!lists.length) {
      out.push({ model, substitute: null, why: "unasked" })
      continue
    }
    // the model itself, with its name where a machine's list has it
    const key = modelKey(
      lists.flat().find((o) => o.id === model && o.name) ?? { id: model },
    )
    // what is offered of its line, on any of its machines: each once
    const related = [
      ...new Map(
        lists
          .flat()
          .filter((o) => o.id !== model && modelKey(o).line === key.line)
          .map((o) => [o.id, o]),
      ).values(),
    ]
    if (!key.line || !related.length) {
      out.push({ model, substitute: null, why: "none" })
      continue
    }
    // 1.6.0: a model on a provider where a session has none of
    // Autocode's tools is no substitute for an agent
    // (1.8.4: on one of the machines of the model's agents)
    const usable = related.filter(
      (o) =>
        !(input.inUse[model] ?? []).some((m) =>
          toolless(o.id, input.without?.[m]),
        ),
    )
    if (!usable.length) {
      out.push({ model, substitute: null, why: "toolless" })
      continue
    }
    const live = usable.filter(
      (o) =>
        !lists.flat().some((x) => x.id === o.id && x.status === "deprecated"),
    )
    const fit = live.filter((o) =>
      lists.every((l) => l.some((x) => x.id === o.id)),
    )
    if (!fit.length) {
      const why = live.length ? "partial" : "deprecated"
      out.push({ model, substitute: null, why })
      continue
    }
    /*
     * A model without a version (an alias, like "fable") stands for the
     * newest of its line: as the model in use, and as a candidate.
     */
    const newest = Math.max(
      size(key.version),
      ...fit.map((o) => size(modelKey(o).version)),
    )
    const at = (k: ModelKey) => (k.version.length ? size(k.version) : newest)
    const twin = (k: ModelKey) =>
      same(k.version, key.version) &&
      (k.date === key.date || !k.date || !key.date)
    const own = (o: Offered) => (provider(o.id) === provider(model) ? 1 : 0)
    const used = (o: Offered) => (input.inUse[o.id] ? 0 : 1)
    const ranked = fit
      .map((o) => {
        const k = modelKey(o)
        return { o, k, twin: twin(k), far: Math.abs(at(k) - at(key)) }
      })
      .sort(
        (a, b) =>
          // another provider first; then the same model; then the nearest
          // version, the newer of two equally near, the later snapshot;
          // then one that does not lead back; then one that agents run
          // on; then by ID
          own(a.o) - own(b.o) ||
          Number(b.twin) - Number(a.twin) ||
          a.far - b.far ||
          at(b.k) - at(a.k) ||
          (a.k.date < b.k.date ? 1 : a.k.date > b.k.date ? -1 : 0) ||
          back(model, a.o.id) - back(model, b.o.id) ||
          used(a.o) - used(b.o) ||
          (a.o.id < b.o.id ? -1 : 1),
      )
    const pick = ranked[0]
    if (!pick) continue
    rows.set(model, pick.o.id)
    out.push({
      model,
      substitute: pick.o.id,
      why: pick.twin ? "same" : "line",
      same_provider: own(pick.o) === 1,
    })
  }
  return out
}
