/*
 * OpenCode's automations are off for an agent (1.4.0; spec, OpenCode
 * Plugin; the owner, 2026-12-04: "can we automatically disable automations
 * for agents that register themselves?").
 *
 * OpenCode 2.4 gives every session automations: a prompt, a Code Mode
 * program or a shell command at a time, on an interval, on a cron or on an
 * MCP event. Autocode neither sees nor holds them: an automation's prompt
 * starts turns in an agent the owner paused, and in one its daily cap
 * paused. So in a registered agent's session the tools that make an
 * automation run are refused (the plugin's tool hook), and the automations
 * of the session are paused: at its registration, and when the agent is
 * paused.
 *
 * Listing and pausing go through OpenCode's /api/experimental/automation
 * routes: the one place where Autocode calls a route OpenCode marks
 * experimental (nothing published lists a session's automations). A route
 * that is gone, or that answers another shape, costs the pause only.
 */

// The tools that make an automation run. Listing, pausing and deleting
// stay: an agent may look at and remove what is there.
const REFUSED = new Set(["automation_create", "automation_resume"])

// OpenCode names a tool of a namespace NAMESPACE_NAME in its tool hook
// (seen on 2.4.5, called directly or from Code Mode); a dot is taken too.
export function refusedTool(tool: unknown): boolean {
  return typeof tool === "string" && REFUSED.has(tool.replace(".", "_"))
}

// What the model reads in place of the tool's result.
export const REFUSAL =
  "OpenCode's automations are off for this session: it is an Autocode " +
  "agent. Use autocode_wake (action=set) for a prompt on a schedule: " +
  "the owner's pause and the daily cap hold it."

export interface Paused {
  id: string
  name: string
}

// An automation of the session: one it made, or one whose prompt goes to it
// (another session's, the desktop app's or the API's).
export function ofSession(automation: any, session: string): boolean {
  if (!automation || typeof automation !== "object") return false
  return (
    automation.sessionID === session ||
    automation.action?.to?.session === session
  )
}

const ROUTE = "/api/experimental/automation"

// OpenCode's local API, as the plugin calls it: an error carries the HTTP
// status it answered with.
export type LocalCall = (method: string, path: string) => Promise<any>

/*
 * Pauses every active automation of the session. The automations the
 * session made are asked for by its ID; the ones aimed at it are found in
 * the whole list. `failed` says what could not be done; an OpenCode that
 * has no automations (404: before 2.4) is not a failure.
 */
export async function pauseFor(
  call: LocalCall,
  session: string,
): Promise<{ paused: Paused[]; failed?: string }> {
  const found = new Map<string, any>()
  const failures: string[] = []
  for (const path of [
    `${ROUTE}?sessionID=${encodeURIComponent(session)}`,
    ROUTE,
  ])
    try {
      const list = await call("GET", path)
      for (const a of Array.isArray(list) ? list : [])
        if (typeof a?.id === "string" && ofSession(a, session))
          found.set(a.id, a)
    } catch (err) {
      if ((err as any)?.status === 404) return { paused: [] }
      failures.push((err as Error)?.message ?? String(err))
    }
  const paused: Paused[] = []
  for (const a of found.values()) {
    if (a.status !== "active") continue
    try {
      await call("POST", `${ROUTE}/${encodeURIComponent(a.id)}/pause`)
      paused.push({ id: a.id, name: String(a.name ?? a.id) })
    } catch (err) {
      failures.push(
        `automation ${a.id}: ${(err as Error)?.message ?? String(err)}`,
      )
    }
  }
  return {
    paused,
    ...(failures.length ? { failed: [...new Set(failures)].join("; ") } : {}),
  }
}

// What the register tool adds to its answer.
export function pausedText(paused: Paused[]): string {
  if (!paused.length) return ""
  const names = paused.map((a) => `"${a.name}"`).join(", ")
  return (
    "OpenCode's automations are off for an agent: " +
    (paused.length === 1
      ? "1 automation of this session was paused"
      : `${paused.length} automations of this session were paused`) +
    ` (${names}). Set wakes instead (autocode_wake action=set).`
  )
}
