/*
 * A context that is too long for its model (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6"): known by the error's text, whatever the type OpenCode
 * gave the failure.
 */
import { expect, test } from "bun:test"
import { contextTooLong } from "@autocode/server/overflow"

test("texts that say the context is too long, as providers and gateways write it", () => {
  for (const text of [
    // seen 2026-12 on a plan's model: no number in it
    "context_length_exceeded: Your input exceeds the context window of " +
      "this model. Please adjust your input and try again.",
    // seen 2026-12 through a gateway
    "litellm.ContextWindowExceededError: litellm.BadRequestError: " +
      'ContextWindowExceededError: OpenAIException - {"error":{"message":' +
      "\"This model's maximum context length is 32768 tokens. However, you " +
      "requested 21662 output tokens and your prompt contains at least " +
      "11107 input tokens",
    "This model's maximum context length is 400000 tokens. However, your " +
      "messages resulted in 412345 tokens.",
    "prompt is too long: 205000 tokens > 200000 maximum",
    "input length and `max_tokens` exceed context limit: 190000 + 21333 " +
      "> 200000, decrease input length or `max_tokens` and try again",
    "Input is too long for requested model.",
    "The input token count (1234567) exceeds the maximum number of " +
      "tokens allowed (1048576).",
    "This endpoint's maximum context length is 200000 tokens. However, " +
      "you requested about 250000 tokens",
    "Context window exceeded for model big/one",
    "ContextOverflowError: the request is larger than the model takes",
    "context-overflow",
    "Request exceeded the model's context length",
    "CONTEXT_LENGTH_EXCEEDED",
  ])
    expect(contextTooLong(text), text).toBe(true)
})

test("texts that say something else: a rate limit, a refused key, a request that is wrong", () => {
  for (const text of [
    "Rate limit reached for tokens per minute: limit 30000, used 29500",
    "Too many tokens per minute: reduce the input or the output tokens",
    "Request too large for big/one in organization org on tokens per " +
      "min (TPM): Limit 30000, Requested 45000.",
    "This request requires more credits, or fewer max_tokens. You " +
      "requested up to 256000 tokens, but can only afford 107751.",
    "No endpoints found for big/one.",
    "Variant unavailable for claude-agent/fable: xhigh",
    "401 Unauthorized",
    "messages.1.content.0.thinking.signature: Field required",
    "max_tokens: 100000 > 64000, the maximum for this model",
    "The context of this conversation was summarised",
    "Claude Code process exited with code 1",
    "",
  ])
    expect(contextTooLong(text), text).toBe(false)
  for (const none of [undefined, null, 42, {}])
    expect(contextTooLong(none)).toBe(false)
})
