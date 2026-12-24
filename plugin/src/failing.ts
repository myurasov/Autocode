/*
 * Calls that fail after they had begun to answer, and start again (spec,
 * Costs That No Cap Sees; 1.6.10; the owner, 2026-12-24: "yes" to an alert
 * when a call does so three times in a row in one turn). OpenCode asks the
 * provider again by itself, from the prompt, and does not record what a
 * failed call cost. A provider charges for what it has begun to answer, and
 * no cap sees it: seen with one whose runs worked for 4 to 14 minutes,
 * stalled, and started again, several times in one turn.
 *
 * A call that failed before any answer (a limit, an outage, a refusal) costs
 * nothing and is not counted: in an outage every agent's calls fail so, again
 * and again.
 */
import type { Get } from "./past.ts"

// So many in a row are told of; and fewer, once they ran for so long in all
// (a call can stall for an hour before its provider gives it up).
export const FAILING = 3
export const FAILING_MS = 30 * 60_000

export interface FailedCall {
  // How long it had run.
  ms: number
  // provider/model
  model?: string
}

/*
 * The call that has just failed, when it had begun to answer: from OpenCode's
 * message of it, one of the session's newest of the model's (the next try
 * has a message of its own). Nothing when it had not begun: such a call is
 * tried again on the same message, which says no error once that try is on
 * its way. Nothing either when OpenCode knows what it cost: that is counted.
 */
export async function failedCall(
  get: Get,
  session: string,
  message: unknown,
): Promise<FailedCall | undefined> {
  if (typeof message !== "string" || !message) return undefined
  const page = await get(
    `/api/session/${encodeURIComponent(session)}/message` +
      "?type=assistant&limit=5&order=desc",
  )
  const list = Array.isArray(page?.data) ? page.data : []
  const m = list.find((x: any) => x?.id === message)
  const { created, firstToken, completed } = m?.time ?? {}
  if (!m?.error || !(Number(firstToken) > 0) || Number(m.cost) > 0)
    return undefined
  const ran = Number(completed) - Number(created)
  const { providerID, id } = m.model ?? {}
  return {
    ms: ran > 0 ? Math.round(ran) : 0,
    ...(providerID && id ? { model: `${providerID}/${id}` } : {}),
  }
}

// Each session's failed calls since its last step that ended well.
export class Failing {
  private readonly calls = new Map<
    string,
    { calls: number; ms: number; told: boolean }
  >()

  // One more: what to tell of, once, when they are too many or ran too long.
  failed(session: string, ms: number) {
    const was = this.calls.get(session)
    const calls = (was?.calls ?? 0) + 1
    const all = (was?.ms ?? 0) + ms
    const many = calls >= FAILING || all >= FAILING_MS
    this.calls.set(session, { calls, ms: all, told: many })
    return many && !was?.told ? { calls, ms: all } : undefined
  }

  // A step of the session ended well, or its turn started or ended.
  over(session: string) {
    this.calls.delete(session)
  }

  // Events were missed (the stream ended): what failed is not known.
  clear() {
    this.calls.clear()
  }

  get size(): number {
    return this.calls.size
  }
}
