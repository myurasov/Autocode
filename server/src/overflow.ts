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
