/*
 * Autocode's tokens in what a session reads (1.8.3; the owner, 2026-12-30:
 * "a", to a list with "tokens hidden in tool output"): a job's prompt had
 * its agent print the environment, and the token stayed in the kept
 * session. A tool's result and the end of a background command are shown
 * with HIDDEN in a token's place.
 *
 * It keeps a token from getting into a conversation by accident. It is no
 * wall: an agent has its own token in its shell, and may use it there.
 */

// What Autocode makes: a prefix and 32 random bytes in base64url (newToken in
// the server's tokens.ts, newLinkToken in shared/src/link.ts): 43 characters,
// of which the last has only four bits to say.
const TOKEN = /ac[acls]_([A-Za-z0-9_-]{42}[048AEIMQUYcgkosw])(?![A-Za-z0-9_-])/g

export const HIDDEN = "[an Autocode token, hidden]"

// (a name in a program may begin with acc_ too: 43 random characters have a
// capital and a small letter among them)
const hide = (text: string) =>
  text.replace(TOKEN, (whole, body: string) =>
    /[A-Z]/.test(body) && /[a-z]/.test(body) ? HIDDEN : whole,
  )

/*
 * A value without tokens: itself when it has none, else a copy with what
 * holds one replaced. Nothing is changed in place: OpenCode may keep it.
 */
export function hideTokens<T>(value: T): T {
  if (typeof value === "string") return hide(value) as T
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value))
    return value
  if (Array.isArray(value)) {
    const next = value.map(hideTokens)
    return next.some((v, i) => v !== value[i]) ? (next as T) : value
  }
  let copy: any
  for (const [key, was] of Object.entries(value)) {
    const now = hideTokens(was)
    if (now === was) continue
    // (OpenCode's parts are instances of its classes)
    copy ??= Object.assign(Object.create(Object.getPrototypeOf(value)), value)
    copy[key] = now
  }
  return copy ?? value
}

// How the messages begin that OpenCode makes of the end of background work,
// and of a command that a person ran with `!` (2.4.5).
const ENDS = [
  "<background-result",
  "The following shell command was executed by the user:\n<background-result",
]

/*
 * A request's messages without tokens in those. No hook of a tool sees
 * them. What a person typed stays: they gave it to be used.
 */
export function hideInMessages(messages: any[]): any[] {
  let changed = false
  const next = messages.map((message) => {
    if (message?.role !== "user" || !Array.isArray(message.content))
      return message
    const text = message.content[0]?.text
    if (typeof text !== "string" || !ENDS.some((e) => text.startsWith(e)))
      return message
    const now = hideTokens(message)
    if (now !== message) changed = true
    return now
  })
  return changed ? next : messages
}
