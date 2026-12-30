/*
 * Whether a session on a provider has Autocode's tools (1.8.4; the owner,
 * 2026-12-30: "to be clear, models on oficcial cursor plugin stil cant use
 * autocode toools"). Two OpenCode plugins register the provider cursor, and
 * one of them gives its models OpenCode's tools, Autocode's among them. So
 * each folder's plugin of ours says which providers of TOOLLESS_PROVIDERS
 * have the tools there (hosts.tool_providers). Without a word none has: a
 * run that is told of a tool it does not have is worse than one that is not
 * told of a tool it has. Another instance's hello forgets the word
 * (hosts.ts).
 */
import type { Database } from "bun:sqlite"
import { TOOLLESS_PROVIDERS, toolless } from "@autocode/shared"

// The word of a folder's plugin: the providers that have the tools there.
export function noteProviderTools(
  db: Database,
  host: string,
  providers: unknown,
): void {
  if (!Array.isArray(providers)) return
  db.query("UPDATE hosts SET tool_providers = ? WHERE id = ?").run(
    JSON.stringify(TOOLLESS_PROVIDERS.filter((p) => providers.includes(p))),
    host,
  )
}

const known = (word: string | null | undefined): string[] =>
  word ? JSON.parse(word) : []

// Whether a session on this model has none of them in this folder.
export function lacksTools(
  db: Database,
  model: unknown,
  host: string | null,
): boolean {
  if (!toolless(model)) return false
  const row = db
    .query("SELECT tool_providers AS word FROM hosts WHERE id = ?")
    .get(host ?? "") as { word: string | null } | null
  const has = known(row?.word)
  return toolless(
    model,
    TOOLLESS_PROVIDERS.filter((p) => !has.includes(p)),
  )
}

/*
 * The providers without them on each machine that has an open folder or an
 * agent. A machine has them when each of its open folders has said so; with
 * none open its agents' folders count, by their last word.
 */
function machines(db: Database): Map<string, string[]> {
  const rows = db
    .query(
      "SELECT h.machine, h.online, h.tool_providers AS word FROM hosts h " +
        "WHERE h.online = 1 OR h.id IN (SELECT s.host_id FROM agents a " +
        "JOIN sessions s ON s.id = a.session_id) ORDER BY h.machine",
    )
    .all() as { machine: string; online: number; word: string | null }[]
  const open = new Set(rows.filter((r) => r.online).map((r) => r.machine))
  const out = new Map<string, string[]>()
  for (const r of rows) {
    if (!r.online && open.has(r.machine)) continue
    const has = known(r.word)
    const lacks = out.get(r.machine) ?? []
    for (const p of TOOLLESS_PROVIDERS)
      if (!has.includes(p) && !lacks.includes(p)) lacks.push(p)
    out.set(r.machine, lacks)
  }
  return out
}

// The providers without them on a machine.
export function toollessOn(db: Database, machine: string): string[] {
  return machines(db).get(machine) ?? [...TOOLLESS_PROVIDERS]
}

/*
 * The machines where a session on this model has none of them. `all`: every
 * one of them (or there is none).
 */
export function machinesWithout(
  db: Database,
  model: string,
): { all: boolean; on: string[] } {
  if (!toolless(model)) return { all: false, on: [] }
  const all = [...machines(db)]
  const on = all.filter(([, lacks]) => toolless(model, lacks))
  return { all: on.length === all.length, on: on.map(([machine]) => machine) }
}
