/*
 * The Graph tab's data (spec, The Graph tab; 1.4.0; the owner, 2026-12-05:
 * "a tab that will show a diagram of how agents are \"connected\" to each
 * other through messages"): who wrote to whom in a period of the server's
 * days. Each end of a message is listed once (an agent, the owner, an agent
 * of a linked server, an ID that is not registered now) with what it sent,
 * received and spent, and two ends that wrote to each other share one link
 * with the count each way. Autocode's own notices are no messages here. It
 * reads the messages kept (server.history_days) and changes nothing.
 */
import type { Database } from "bun:sqlite"
import { zonedInstant } from "@autocode/shared"
import { dayBefore } from "./costs.ts"

export type GraphKind = "agent" | "owner" | "remote"

export interface GraphEnd {
  id: string
  kind: GraphKind
  // in the agents table now; the owner always, a linked server's agent never
  registered: boolean
  // its session's machine, or the server of SERVER/AGENT; none for the
  // owner and for an ID that is not registered now
  machine: string | null
  sent: number
  received: number
  // null where this server counts no spend under the ID: the owner, a
  // remote agent, a job's run
  usd: number | null
}

// Two ends, a before b by their IDs; ab is what a sent b.
export interface GraphLink {
  a: string
  b: string
  ab: number
  ba: number
}

export interface GraphView {
  // the period's first and last day (YYYY-MM-DD, the server's); over all
  // time the first is the day of the oldest message kept, null with none
  from: string | null
  to: string
  days: number | null
  // the first parts of all the IDs known, whatever the period
  groups: string[]
  ends: GraphEnd[]
  links: GraphLink[]
}

export interface GraphQuery {
  // the last so many days, today included; null: all time
  days: number | null
  timezone: string
  // an instant's day in the server's zone
  day(at: number): string
  now: number
  // what an agent spent in the period
  spend(agent: string): number
}

const kindOf = (id: string): GraphKind =>
  id === "owner" ? "owner" : id.includes("/") ? "remote" : "agent"

/*
 * The group of an ID, for the page's colours: its first part
 * (team:lead is team's); a remote agent's is its own first part, behind
 * its server. The owner has none.
 */
export function groupOf(id: string): string {
  const own = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id
  return own.split(":")[0] ?? own
}

/*
 * Who wrote to whom, and how often since an instant (its one parameter).
 * Every copy counts, whatever became of it (queued, processed, dropped): a
 * send to several agents or to a pattern is one row for each recipient, so
 * each is counted once. All the pairs kept are read, the period's count
 * beside them: the groups are those of all time, so that a group keeps its
 * colour when the period changes.
 */
export const PAIRS_SQL = `
  SELECT from_id AS f, to_id AS t, MIN(created_at) AS first,
         SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS n
  FROM messages WHERE from_id != 'autocode'
  GROUP BY from_id, to_id`

export function graphView(db: Database, q: GraphQuery): GraphView {
  const to = q.day(q.now)
  const first = q.days === null ? null : dayBefore(to, q.days - 1)
  let since = 0
  if (first) {
    const [y, m, d] = first.split("-").map(Number) as [number, number, number]
    since = zonedInstant(y, m, d, 0, 0, q.timezone)
  }
  const pairs = db.query(PAIRS_SQL).all(since) as {
    f: string
    t: string
    first: number
    n: number
  }[]
  const machines = new Map(
    (
      db
        .query(
          `SELECT a.id, h.machine FROM agents a
           JOIN sessions s ON s.id = a.session_id
           JOIN hosts h ON h.id = s.host_id`,
        )
        .all() as { id: string; machine: string }[]
    ).map((r) => [r.id, r.machine] as const),
  )
  // A job's run is registered while it runs: it is an end only when it
  // wrote or was written to, as an ID that is gone is.
  const runs = new Set(
    (db.query("SELECT id FROM runs").all() as { id: string }[]).map(
      (r) => r.id,
    ),
  )
  const ends = new Map<string, GraphEnd>()
  const end = (id: string): GraphEnd => {
    let e = ends.get(id)
    if (!e) {
      const kind = kindOf(id)
      e = {
        id,
        kind,
        registered: kind === "owner" || machines.has(id),
        machine:
          kind === "remote"
            ? id.slice(0, id.indexOf("/"))
            : (machines.get(id) ?? null),
        sent: 0,
        received: 0,
        // An agent's own daily costs, and in them the runs it paid for:
        // a run's steps are filed under whom they count for, so this is
        // the Costs tab's total for the same days. So a run that is an
        // end has no spend under its own ID: none is said, where 0 read
        // as "$0.00" under a run that had cost (the review of 1.4.0).
        usd: kind === "agent" && !runs.has(id) ? q.spend(id) : null,
      }
      ends.set(id, e)
    }
    return e
  }
  for (const id of machines.keys()) if (!runs.has(id)) end(id)
  const links = new Map<string, GraphLink>()
  const groups = new Set<string>()
  let oldest: number | null = null
  for (const p of pairs) {
    for (const id of [p.f, p.t]) if (id !== "owner") groups.add(groupOf(id))
    if (oldest === null || p.first < oldest) oldest = p.first
    if (!p.n) continue
    end(p.f).sent += p.n
    end(p.t).received += p.n
    const [a, b] = p.f < p.t ? [p.f, p.t] : [p.t, p.f]
    const key = `${a} ${b}`
    let link = links.get(key)
    if (!link) {
      link = { a, b, ab: 0, ba: 0 }
      links.set(key, link)
    }
    if (p.f === a) link.ab += p.n
    else link.ba += p.n
  }
  for (const e of ends.values())
    if (e.kind !== "owner") groups.add(groupOf(e.id))
  const byId = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  return {
    from: first ?? (oldest === null ? null : q.day(oldest)),
    to,
    days: q.days,
    groups: [...groups].sort(byId),
    ends: [...ends.values()].sort((x, y) => byId(x.id, y.id)),
    links: [...links.values()].sort((x, y) => byId(x.a, y.a) || byId(x.b, y.b)),
  }
}
