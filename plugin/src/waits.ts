/*
 * A tool's wait inside a turn (autocode_message wait, autocode_approval
 * wait): asked of the server in calls of at most 240 s each, until an answer
 * comes or the time is over. The time is the tool's `seconds`, and never
 * more than agent.max_tool_wait. The server caps each call at that
 * setting, not their sum, so with 4 minutes or more a wait of 900 s lasted
 * 900 s (the documentation's fact check before 1.0.0); the plugin reads the
 * setting and stops there. When it cannot be read, a call that the server
 * answered early with nothing still ends the wait.
 */

// The longest one call holds (the server's own limit).
export const CALL_SECONDS = 240

/*
 * One call of a wait for messages (1.7.0): `more` says that another one goes
 * on after it, and is left out for a server from before that, which refuses
 * what it does not know.
 */
export async function readCall<T>(
  read: (field: { more?: true }) => Promise<T>,
  more: boolean,
): Promise<T> {
  if (!more) return read({})
  return read({ more: true }).catch((err: Error) => {
    if (/unknown field/.test(err.message)) return read({})
    throw err
  })
}

export async function waitInCalls<T>(o: {
  seconds: number
  // agent.max_tool_wait, in seconds
  most: () => Promise<number | undefined>
  // one call that waits at most so many seconds; `more`: another one goes
  // on after it (1.7.0: messages that are not urgent do not end it then)
  ask: (seconds: number, more: boolean) => Promise<T>
  // whether an answer came
  done: (res: T) => boolean
  now?: () => number
}): Promise<T> {
  const now = o.now ?? Date.now
  const start = now()
  const most = await o.most().catch(() => undefined)
  const total =
    typeof most === "number" && most > 0 ? Math.min(o.seconds, most) : o.seconds
  const end = start + total * 1000
  for (;;) {
    const left = Math.ceil((end - now()) / 1000)
    const call = Math.max(1, Math.min(left, CALL_SECONDS))
    const asked = now()
    const res = await o.ask(call, left - call > 1)
    if (
      o.done(res) ||
      now() >= end - 1000 ||
      // the server cut the call short itself
      now() - asked < (call - 2) * 1000
    )
      return res
  }
}
