/*
 * The order of the agent rules (1.6.13; the owner, 2026-12-26: "I think
 * autocode misses a way to set rule priority from cli"). The first rule
 * that matches an ID holds, as a whole; a new one goes last, where an older
 * one may hold for the same agents.
 */
import { matchesPattern, parsePattern } from "@autocode/shared"
import { CliError, type Parsed } from "./args.ts"

export interface Rule {
  match: string
  settings: Record<string, unknown>
}

export type Place = "first" | "last" | { before: string } | null

// Where --first, --last or --before OTHER puts a rule; null: none is named.
export function placeOf(args: Parsed): Place {
  const before = args.flags.before
  const named: Place[] = []
  if (args.switches.has("first")) named.push("first")
  if (args.switches.has("last")) named.push("last")
  if (before !== undefined) named.push({ before })
  if (named.length > 1)
    throw new CliError("name one of --first, --last or --before", 2)
  return named[0] ?? null
}

function indexOf(rules: Rule[], match: string): number {
  const index = rules.findIndex((r) => r.match === match)
  if (index < 0)
    throw new CliError(
      `no rule for ${match}; ` +
        (rules.length
          ? `there are: ${rules.map((r) => r.match).join(", ")}`
          : "there are none"),
    )
  return index
}

// The rules with that one moved; the others keep their order.
export function moved(rules: Rule[], match: string, place: Place): Rule[] {
  const rule = rules[indexOf(rules, match)] as Rule
  if (!place) return rules
  const rest = rules.filter((r) => r !== rule)
  if (place === "first") return [rule, ...rest]
  if (place === "last") return [...rest, rule]
  if (place.before === match)
    throw new CliError(`${match} cannot stand before itself`)
  const at = indexOf(rest, place.before)
  return [...rest.slice(0, at), rule, ...rest.slice(at)]
}

export const listed = (rules: Rule[]): string[] =>
  rules.map(
    (r, i) =>
      `  ${i + 1}. ${r.match}: ${Object.entries(r.settings)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")}`,
  )

// IDs made up from a pattern: they speak for agents that come later, like a
// job's runs.
const made = (match: string) =>
  parsePattern(match).map((item) => item.replaceAll("*", "x"))
const holder = (rules: Rule[], id: string) =>
  rules.findIndex((r) => matchesPattern(r.match, id))
const named = (rules: Rule[], i: number) => `${i + 1} (${rules[i]?.match})`

/*
 * What to say of a value that was set for a pattern while an earlier rule
 * holds for IDs that it matches: for the agents of today (`ids`), and for a
 * made-up one. Null when it holds for all of them, or they have the same
 * value from the earlier rule. The advice to move it goes only with an
 * earlier rule that is the wider one: before a special rule it would hide
 * that one (the review).
 */
export function shadowed(
  rules: Rule[],
  match: string,
  key: string,
  ids: string[],
): string | null {
  const own = rules.findIndex((r) => r.match === match)
  if (own < 1) return null
  const value = String(rules[own]?.settings[key])
  const holding = (list: string[]) =>
    [
      ...new Set(
        list
          .filter((id) => matchesPattern(match, id))
          .map((id) => holder(rules, id))
          .filter((i) => i < own && String(rules[i]?.settings[key]) !== value),
      ),
    ].sort((a, b) => a - b)
  const wider = holding(made(match))
  const all = holding([...made(match), ...ids])
  if (!all.length) return null
  const names = all.map((i) => named(rules, i))
  const one = names.length === 1
  const said = one
    ? names[0]
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  return (
    `warning: rule${one ? "" : "s"} ${said} stand${one ? "s" : ""} before ` +
    `this one (rule ${own + 1}) and hold${one ? "s" : ""} for agents that ` +
    "it matches too: they do not get this value. " +
    (wider.length
      ? "To put this one before: autocode settings move " +
        `'${match}' --before '${rules[wider[0] as number]?.match}'`
      : `That is as it should be when ${one ? "that is" : "those are"} for ` +
        "special cases: only the first rule that matches an agent holds.")
  )
}

/*
 * What a new order took from agents: values of the rule that held for them,
 * which the rule that holds now does not name. Only one rule holds for an
 * agent, so putting one first hides all that the others gave.
 */
export function lost(before: Rule[], after: Rule[], ids: string[]): string[] {
  const out = new Map<string, string>()
  for (const id of [...before, ...after]
    .flatMap((r) => made(r.match))
    .concat(ids)) {
    const was = before[holder(before, id)]
    const now = holder(after, id)
    const rule = after[now]
    if (!was || !rule || was.match === rule.match) continue
    const gone = Object.entries(was.settings).filter(
      ([key]) => !(key in rule.settings),
    )
    if (!gone.length) continue
    const old = after.findIndex((r) => r.match === was.match)
    out.set(
      `${was.match} ${rule.match}`,
      `note: where rule ${named(after, now)} holds now, ` +
        `${gone.map(([k, v]) => `${k}=${v}`).join(", ")} of rule ` +
        `${named(after, old)} holds no longer. To keep it there, set it in ` +
        "that rule too: autocode settings set KEY VALUE --match " +
        `'${rule.match}'`,
    )
  }
  return [...out.values()]
}
