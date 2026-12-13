/*
 * What `autocode fallback defaults` proposes (1.5.0; the owner,
 * 2026-12-12: "i want sensible defaults that autocode cli can configure on
 * request for the user from whats currently in oc config"): a row for each
 * model that an agent runs on and that has none. The substitute is the
 * same model through another provider; else the nearest model of the same
 * line; else nothing. It must be offered on every machine (of those that
 * answered) where the model's agents run, may not be deprecated, and may
 * not close a loop with the table's rows and the proposals before it.
 * Another provider (the ID's first part) comes before another route of the
 * model's own provider: while a provider is down, all of its routes are.
 */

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
  // same: the same model through another provider; line: the nearest of
  // its line; none: nothing found; unasked: none of its machines answered
  why: "same" | "line" | "none" | "unasked"
  // the substitute comes through the model's own provider: no help while
  // that provider is down
  same_provider?: boolean
}

// A model told as words: its line (opus, gpt-mini) and its version.
export interface ModelKey {
  line: string
  version: number[]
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

function keyOf(text: string): ModelKey {
  const words = text
    .toLowerCase()
    // what stands in brackets: claude-fable-5-2[1m], "Opus 5.5 (pilot)"
    .replace(/\[[^\]]*\]|\([^)]*\)/g, "")
    .split(/[^a-z0-9]+/)
    .filter(
      (w) =>
        w &&
        !NOISE.has(w) &&
        // a date (20261101), a context size (1m, 200k)
        !/^\d{6,8}$/.test(w) &&
        !/^\d+[km]$/.test(w),
    )
  return {
    line: words.filter((w) => !/^\d+$/.test(w)).join("-"),
    version: words.filter((w) => /^\d+$/.test(w)).map(Number),
  }
}

const same = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n, i) => n === b[i])

/*
 * The ways a model is told: by its ID's last part, and by its name in
 * OpenCode's list where that says another thing ("Fable 5.2" of
 * claude-agent/fable).
 */
export function modelKeys(model: Offered): ModelKey[] {
  const keys = [keyOf(model.id.slice(model.id.lastIndexOf("/") + 1))]
  if (model.name) {
    const named = keyOf(model.name)
    if (
      named.line &&
      !keys.some((k) => k.line === named.line && same(k.version, named.version))
    )
      keys.push(named)
  }
  return keys.filter((k) => k.line)
}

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
  // the table's rows: a model and its substitute
  rows: Record<string, string>
}): Proposal[] {
  const rows = new Map(Object.entries(input.rows))
  // whether MODEL going on with TO would come back to MODEL
  const loops = (model: string, to: string) => {
    const seen = new Set([model])
    for (let at: string | undefined = to; at; at = rows.get(at)) {
      if (seen.has(at)) return true
      seen.add(at)
    }
    return false
  }
  const out: Proposal[] = []
  for (const model of Object.keys(input.inUse).sort()) {
    if (rows.has(model)) continue
    const machines = (input.inUse[model] ?? []).filter((m) => input.offered[m])
    if (!machines.length) {
      out.push({ model, substitute: null, why: "unasked" })
      continue
    }
    const lists = machines.map((m) => input.offered[m] ?? [])
    // the model itself, with its name where a machine's list has it
    const own =
      lists.flat().find((o) => o.id === model && o.name) ??
      ({ id: model } as Offered)
    const keys = modelKeys(own)
    // offered on every one of its machines, and fit to be taken
    const fit = (lists[0] ?? []).filter(
      (o) =>
        o.id !== model &&
        o.status !== "deprecated" &&
        lists.every((l) => l.some((x) => x.id === o.id)) &&
        !loops(model, o.id),
    )
    // another provider first, then one that agents run on, then by ID
    const own_ = (o: Offered) => (provider(o.id) === provider(model) ? 1 : 0)
    const used = (o: Offered) => (input.inUse[o.id] ? 0 : 1)
    const rank = (a: Offered, b: Offered) =>
      own_(a) - own_(b) || used(a) - used(b) || (a.id < b.id ? -1 : 1)
    const twin = (o: Offered) =>
      modelKeys(o).some((k) =>
        keys.some(
          (mine) => mine.line === k.line && same(mine.version, k.version),
        ),
      )
    let pick: Offered | undefined = fit.filter(twin).sort(rank)[0]
    let why: Proposal["why"] = "same"
    if (!pick) {
      /*
       * The same line, another version: the nearest one, the newer of two
       * equally near. A model without a version (an alias like "fable")
       * stands for the newest of its line: the newest is its nearest.
       */
      const near = (o: Offered): [far: number, size: number] | null => {
        let best: [number, number] | null = null
        for (const k of modelKeys(o))
          for (const mine of keys) {
            if (mine.line !== k.line) continue
            const at = size(k.version)
            const far = mine.version.length
              ? Math.abs(at - size(mine.version))
              : -at
            if (!best || far < best[0] || (far === best[0] && at > best[1]))
              best = [far, at]
          }
        return best
      }
      pick = fit
        .map((o) => ({ o, n: near(o) }))
        .filter((c): c is { o: Offered; n: [number, number] } => !!c.n)
        .sort(
          (a, b) => a.n[0] - b.n[0] || b.n[1] - a.n[1] || rank(a.o, b.o),
        )[0]?.o
      why = "line"
    }
    if (!pick) {
      out.push({ model, substitute: null, why: "none" })
      continue
    }
    rows.set(model, pick.id)
    out.push({
      model,
      substitute: pick.id,
      why,
      same_provider: provider(pick.id) === provider(model),
    })
  }
  return out
}
