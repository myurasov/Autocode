/*
 * An agent is told when the settings that hold for it change (1.2.3; the
 * owner, 2026-11-29: "i want agents tp be informed when their effective
 * settings are altered"): a notice that names each setting, what it is
 * for, its value before and its value now.
 */

import {
  resolveSettings,
  SETTINGS,
  type SettingsLayers,
  type SettingValue,
} from "@autocode/shared"

/*
 * The server-wide settings an agent goes by too: the time zone, in which
 * its wakes at a clock time fall due and its day of spend begins.
 */
const SERVER_WIDE = ["timezone"]

// The settings that hold for an agent: the per-agent ones as they resolve
// for its ID (default, server, rule, its own), and those above.
export function effective(
  layers: SettingsLayers,
  agent: string,
): Record<string, SettingValue> {
  const { values } = resolveSettings(layers, agent)
  const out: Record<string, SettingValue> = {}
  for (const [key, def] of Object.entries(SETTINGS))
    if (def.scope === "agent" || SERVER_WIDE.includes(key))
      out[key] = values[key] as SettingValue
  return out
}

export interface SettingChange {
  key: string
  from: SettingValue
  to: SettingValue
}

// What differs between two sets of values, in the settings' own order.
export function settingChanges(
  before: Record<string, SettingValue>,
  after: Record<string, SettingValue>,
): SettingChange[] {
  return Object.keys(after)
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .map((key) => ({
      key,
      from: before[key] as SettingValue,
      to: after[key] as SettingValue,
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
