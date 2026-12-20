/*
 * A context that is too long for its model (1.6.0; the owner, 2026-12-19:
 * "implement 2,3,6"): known by the error's text, whatever the type OpenCode
 * gave the failure.
 */
import { expect, test } from "bun:test"
import { contextTooLong, statedWindow } from "@autocode/server/overflow"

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

/*
 * The window that a refusal states (1.6.0, "A model's window, learned from
 * what it refused"): the maximum, less the output it says was asked for.
 */
test("the maximum that a refusal states, less the output that was asked for", () => {
  const cases: [string, number | null][] = [
    [
      "This model's maximum context length is 400000 tokens. However, your " +
        "messages resulted in 412345 tokens.",
      400_000,
    ],
    [
      "litellm.ContextWindowExceededError: This model's maximum context " +
        "length is 32768 tokens. However, you requested 21662 output " +
        "tokens and your prompt contains at least 11107 input tokens",
      11_106,
    ],
    ["prompt is too long: 205000 tokens > 200000 maximum", 200_000],
    [
      "input length and `max_tokens` exceed context limit: 190000 + 21333 " +
        "> 200000, decrease input length or `max_tokens` and try again",
      178_667,
    ],
    [
      "The input token count (1234567) exceeds the maximum number of " +
        "tokens allowed (1048576).",
      1_048_576,
    ],
    [
      "This endpoint's maximum context length is 200,000 tokens. However, " +
        "you requested about 250000 tokens",
      200_000,
    ],
    // no number, or none that is a window
    [
      "context_length_exceeded: Your input exceeds the context window of " +
        "this model. Please adjust your input and try again.",
      null,
    ],
    ["Input is too long for requested model.", null],
    ["maximum context length is 12 tokens", null],
    ["maximum context length is 999999999999 tokens", null],
    // the output asked for is as much as the maximum: nothing is left
    [
      "maximum context length is 32768 tokens. However, you requested " +
        "32768 output tokens",
      null,
    ],
    ["Rate limit reached: limit 30000, used 29500", null],
    // The review before 1.6.0: numbers that are no window.
    // what is left after the output is below a window's least
    [
      "maximum context length is 32768 tokens. However, you requested " +
        "32000 output tokens",
      null,
    ],
    // a number that the text's cut ended (the 500 characters' ellipsis)
    ["This model's maximum context length is 1310…", null],
    ["prompt is too long: 209845 tokens > 2000…", null],
    [
      "input length and `max_tokens` exceed context limit: 190000 + " +
        "21333 > 20…",
      null,
    ],
    // a number written with a fraction, or in thousands
    ["maximum context length is 1048.576k tokens", null],
    ["maximum context length is 200k tokens", null],
    ["maximum context length is 1M tokens", null],
  ]
  for (const [text, window] of cases)
    expect(statedWindow(text), text).toBe(window)
  for (const none of [undefined, null, 42, {}])
    expect(statedWindow(none)).toBeNull()
})
