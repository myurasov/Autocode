/*
 * The efforts as levels (a model's variants, by their names), lowest first.
 * A name that is not here is no level. The plugin takes the nearest level a
 * model offers by it (1.4.0), and the model fallback moves an agent's effort
 * along it (1.5.0; the owner, 2026-12-12: "+1/+2/-1/-2 on effort").
 */
export const EFFORT_LADDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const

// An effort moved a number of steps along the ladder, stopping at its
// ends; a name that is no level stays as it is.
export function shiftEffort(effort: string, steps: number): string {
  const ladder: readonly string[] = EFFORT_LADDER
  const at = ladder.indexOf(effort)
  if (at < 0) return effort
  const to = Math.min(ladder.length - 1, Math.max(0, at + Math.trunc(steps)))
  return ladder[to] ?? effort
}
