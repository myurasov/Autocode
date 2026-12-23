/*
 * An agent is told when the settings that hold for it change (1.2.3; the
 * owner, 2026-11-29: "i want agents tp be informed when their effective
 * settings are altered"): a notice that names each setting, what it is
 * for, its value before and its value now.
 *
 * Since 1.3.0 (the owner, the same day: "for change of server/non-agent
 * settings there is no need to inform agents", "on settings change, only
 * "active" agents whose effective sttings are changed will be notified";
 * of one that is not active: "next turn yes"): only the agents' settings
 * count (agent.NAME); an agent that is active (it works, or it was active
 * less than server.active_threshold ago) is told at once; one that is not
 * is not woken, and gets the notice inside its next turn. What the agent
 * knew is kept meanwhile (agents.settings_told), so that several changes
 * come as one notice and one that was taken back says nothing.
 */

import type { Database } from "bun:sqlite"
import {
  builtinDefaults,
  parseDuration,
  resolveSettings,
  SETTINGS,
  type SettingsLayers,
  type SettingValue,
} from "@autocode/shared"
import type { SettingsStore } from "./settings-store.ts"

type Values = Record<string, SettingValue>

// The settings that hold for an agent: the agents' settings as they
// resolve for its ID (default, all agents, rule, its own).
export function effective(layers: SettingsLayers, agent: string): Values {
  const { values } = resolveSettings(layers, agent)
  const out: Values = {}
  // (not one that is read for runs' IDs only: 1.6.6)
  for (const [key, def] of Object.entries(SETTINGS))
    if (def.scope === "agent" && !def.runs)
      out[key] = values[key] as SettingValue
  return out
}

export interface SettingChange {
  key: string
  from: SettingValue
  to: SettingValue
}

/*
 * What differs between the values an agent knew and those that hold, in
 * the settings' own order. A setting that it knew no value of (one that
 * came with a later version) is no change.
 */
export function settingChanges(knew: Values, holds: Values): SettingChange[] {
  return Object.keys(holds)
    .filter(
      (key) =>
        Object.hasOwn(knew, key) &&
        JSON.stringify(knew[key]) !== JSON.stringify(holds[key]),
    )
    .map((key) => ({
      key,
      from: knew[key] as SettingValue,
      to: holds[key] as SettingValue,
    }))
}

export const SETTINGS_SUBJECT = "your settings changed"

// A value as the notice says it: a text as it is (an empty one in quotes).
const said = (value: SettingValue) =>
  typeof value === "string" ? value || '""' : JSON.stringify(value)

// The notice's text: why, then a line per setting.
export function settingsText(changes: SettingChange[], why: string): string {
  return [
    `${why} Each line: a setting, what it is for, its value before, ` +
      "its value now.",
    ...changes.map(
      (c) =>
        `- ${c.key} (${SETTINGS[c.key]?.help ?? "a setting"}): ` +
        `${said(c.from)}, now ${said(c.to)}`,
    ),
  ].join("\n")
}

export const BY_OWNER = "The owner changed settings that hold for you."
export const BY_RENAME =
  "Under your new ID other settings hold for you (the owner's rules go by " +
  "the ID)."
export const BY_OTHER_RENAME = "An agent that your settings name has a new ID."
export const WHILE_AWAY =
  "Settings that hold for you changed while you were not active."

interface Row {
  id: string
  last_active: number
  busy: number | null
  settings_told: string | null
}

export class SettingsNotices {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsStore,
    private readonly now: () => number,
    // sends the notice to an agent; returns the message's ID
    private readonly send: (agent: string, text: string) => string,
  ) {}

  /*
   * The registered agents but the runs of jobs. A run ends with its last
   * reply as its result, and a notice in between would become that reply's
   * subject; its limits are its job's anyway.
   */
  private rows(id?: string): Row[] {
    // busy: a turn runs now, on a machine that is there. One that was
    // running when its machine went away is no work (the review).
    return this.db
      .query(
        `SELECT a.id, a.last_active, a.settings_told,
                CASE WHEN h.online = 1 THEN s.busy ELSE 0 END AS busy
         FROM agents a LEFT JOIN sessions s ON s.id = a.session_id
         LEFT JOIN hosts h ON h.id = s.host_id
         WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = a.id)
           AND (? IS NULL OR a.id = ?)
         ORDER BY a.id`,
      )
      .all(id ?? null, id ?? null) as Row[]
  }

  /*
   * Active: it works now, or its last activity (a turn's start, step or
   * end, or its own call) is less than server.active_threshold ago; with
   * 0 every agent is.
   */
  private active(row: Row): boolean {
    if (row.busy) return true
    const within = this.threshold()
    return within === 0 || this.now() - row.last_active < within
  }

  /*
   * Whether a registered agent is active (1.4.3: the notice of a changed
   * model waits for one that is not, as the settings' does). A run of a
   * job, and an ID that is not there, count as active: nothing is held
   * for them.
   */
  isActive(agent: string): boolean {
    try {
      const [row] = this.rows(agent)
      return !row || this.active(row)
    } catch {
      return true
    }
  }

  // server.active_threshold in ms; a stored value that is no duration (a
  // database edited by hand) counts as the built-in default.
  private threshold(): number {
    const key = "server.active_threshold"
    try {
      return parseDuration(String(this.settings.value(key)))
    } catch {
      return parseDuration(String(builtinDefaults()[key]))
    }
  }

  // What the agent was last told, when that is kept; else `held`.
  private knew(row: Row, held: () => Values): Values {
    if (row.settings_told)
      try {
        const kept = JSON.parse(row.settings_told)
        if (kept && typeof kept === "object") return kept as Values
      } catch {}
    return held()
  }

  private keep(agent: string, values: Values | null) {
    this.db
      .query("UPDATE agents SET settings_told = ? WHERE id = ?")
      .run(values ? JSON.stringify(values) : null, agent)
  }

  private compare(row: Row, held: () => Values, why: string) {
    const knew = this.knew(row, held)
    const holds = effective(this.settings.layers(), row.id)
    const changes = settingChanges(knew, holds)
    if (!changes.length) {
      // a change that was taken back while it was away
      if (row.settings_told) this.keep(row.id, null)
      return
    }
    if (this.active(row)) {
      this.send(row.id, settingsText(changes, why))
      this.keep(row.id, null)
      // not active: what it knew stays kept, for its next turn
    } else if (!row.settings_told) this.keep(row.id, knew)
  }

  /*
   * The settings were changed; `before`: the layers before the change. The
   * change is done by then: a notice that cannot be made for one agent
   * fails neither the change nor the others' notices.
   */
  changed(before: SettingsLayers) {
    for (const row of this.rows())
      try {
        this.compare(row, () => effective(before, row.id), BY_OWNER)
      } catch {}
  }

  /*
   * An agent was renamed: the owner's rules go by the ID, so other
   * settings may hold for it; and the settings of others that name it
   * (agent:<id>) name its new ID now (the review before 1.3.0).
   */
  renamed(from: string, to: string, before: SettingsLayers) {
    for (const row of this.rows())
      try {
        if (row.id === to)
          this.compare(row, () => effective(before, from), BY_RENAME)
        else this.compare(row, () => effective(before, row.id), BY_OTHER_RENAME)
      } catch {}
  }

  /*
   * A prompt is being written for the agent, or a turn starts in its
   * session: what changed while it was not active is sent now. Returns the
   * notice's ID, or undefined when there is nothing to tell.
   */
  due(agent: string): string | undefined {
    try {
      const [row] = this.rows(agent)
      if (!row?.settings_told) return undefined
      const changes = settingChanges(
        this.knew(row, () => ({})),
        effective(this.settings.layers(), agent),
      )
      this.keep(agent, null)
      return changes.length
        ? this.send(agent, settingsText(changes, WHILE_AWAY))
        : undefined
    } catch {
      // never in the way of the prompt or the turn it would have joined
      return undefined
    }
  }
}
