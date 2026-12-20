/*
 * A context that is too long for its model (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6", of "A context that is too long: compact, then retry.
 * That failure reaches Autocode as a bad request, which is never
 * retried."). The provider refuses the request, and OpenCode gives the
 * failure the type provider.invalid-request, as it does to a request that
 * is wrong in any other way: only the error's text tells them apart.
 */

/*
 * How providers and gateways say it. Seen 2026-12 on two servers:
 * "context_length_exceeded: Your input exceeds the context window of this
 * model." and "litellm.ContextWindowExceededError: ... This model's maximum
 * context length is 32768 tokens." Not "too many tokens": a rate limit
 * says that.
 */
const TOO_LONG = [
  // context_length_exceeded, ContextWindowExceeded, "context window exceeded"
  /context[\s_-]*(?:length|window)[\s_-]*exceeded/i,
  // ContextOverflowError, context-overflow
  /context[\s_-]*overflow/i,
  // "exceeds the context window", "exceed context limit", "exceeded the
  // model's context length"
  /exceed(?:s|ed)?\b(?:\W+\w+){0,5}?\W+context\W+(?:window|length|limit)/i,
  /maximum context length/i,
  /prompt is too long/i,
  /input is too long/i,
  /exceeds the maximum number of tokens/i,
]

// Whether a failed turn's text says that its context was too long.
export function contextTooLong(text: unknown): boolean {
  return (
    typeof text === "string" && TOO_LONG.some((pattern) => pattern.test(text))
  )
}

// A number as a text writes it: 400000, 400,000.
const count = (digits: string | undefined) =>
  Number((digits ?? "").replace(/[,_]/g, ""))
/*
 * A whole number that the text finishes (the review before 1.6.0): not
 * one that the text's cut ended (its ellipsis follows), nor the start of
 * one written with a fraction or in thousands (1048.576k, 200k, 1M).
 */
const N = "(\\d[\\d,_]*)(?![\\d,_]|…|\\.\\d|[kKmM]\\b)"
// The least that is a window.
const LEAST = 1000

/*
 * The window that a refusal states (1.6.0, "A model's window, learned from
 * what it refused"): the maximum it names, less the output it says was
 * asked for; null when it names none, or one that is no window (below
 * 1,000, also after the output is taken off, or above 100,000,000).
 */
export function statedWindow(text: unknown): number | null {
  if (typeof text !== "string") return null
  let max: number | null = null
  let asked = 0
  const context = new RegExp(`maximum context length is ${N}`, "i").exec(text)
  const prompt = new RegExp(
    `prompt is too long:\\s*${N}\\s*tokens?\\s*>\\s*${N}`,
    "i",
  ).exec(text)
  const limit = new RegExp(
    `exceed\\w*\\s+context limit:\\s*${N}\\s*\\+\\s*${N}\\s*>\\s*${N}`,
    "i",
  ).exec(text)
  const allowed = new RegExp(
    `exceeds the maximum number of tokens allowed\\s*\\(${N}\\)`,
    "i",
  ).exec(text)
  if (context) {
    max = count(context[1])
    const output = new RegExp(`requested ${N} output tokens`, "i").exec(text)
    if (output) asked = count(output[1])
  } else if (prompt) max = count(prompt[2])
  else if (limit) {
    asked = count(limit[2])
    max = count(limit[3])
  } else if (allowed) max = count(allowed[1])
  if (max === null || !(max >= LEAST) || max > 100_000_000) return null
  const window = max - asked
  return window >= LEAST ? window : null
}
