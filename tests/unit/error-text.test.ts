/*
 * The text of a failed turn's error, as the plugin sends it and the server
 * keeps it (1.6.0; the owner, 2026-12-19: "implement 2,3,6"): one line, what
 * looks like a key masked, at most 500 characters.
 */
import { expect, test } from "bun:test"
import {
  ERROR_TEXT_MAX,
  errorText,
  failureWords,
  providerWords,
} from "@autocode/shared"

const M = "[masked]"

test("nothing to say: not a text, an empty one, only spaces", () => {
  expect(errorText(undefined)).toBeUndefined()
  expect(errorText(null)).toBeUndefined()
  expect(errorText(42)).toBeUndefined()
  expect(errorText({ message: "x" })).toBeUndefined()
  expect(errorText("")).toBeUndefined()
  expect(errorText(" \n\t ")).toBeUndefined()
})

test("one line: line breaks, tabs and runs of spaces become one space", () => {
  expect(
    errorText(
      "  Claude Code process exited with code 1.\n\nstderr:\tYour " +
        "organization   requires remote managed settings\r\n",
    ),
  ).toBe(
    "Claude Code process exited with code 1. stderr: Your organization " +
      "requires remote managed settings",
  )
})

test("at most 500 characters: a longer one is cut and ends with an ellipsis", () => {
  expect(ERROR_TEXT_MAX).toBe(500)
  const exact = "word ".repeat(100).trim()
  expect(exact.length).toBe(499)
  expect(errorText(exact)).toBe(exact)
  const long = errorText("word ".repeat(300))
  expect(long?.length).toBe(500)
  expect(long?.endsWith("…")).toBe(true)
  expect(long?.startsWith("word word word")).toBe(true)
})

test("what follows Bearer is masked, and an Authorization header's credential", () => {
  expect(errorText("401 for Authorization: Bearer abc.def-123 at /v1")).toBe(
    `401 for Authorization: Bearer ${M} at /v1`,
  )
  expect(errorText("sent 'bearer dXNlcjpwYXNz9' and got 403")).toBe(
    `sent 'bearer ${M}' and got 403`,
  )
  expect(errorText("Authorization: Basic dXNlcjpwYXNz was refused")).toBe(
    `Authorization: Basic ${M} was refused`,
  )
  expect(errorText('headers {"authorization": "abc123"} refused')).toBe(
    `headers {"authorization": "${M}"} refused`,
  )
  // "Bearer" before a plain word is a sentence, not a credential
  for (const text of [
    "Bearer token expired",
    "Bearer authentication, then Basic auth, are not supported",
  ])
    expect(errorText(text)).toBe(text)
})

test("the value of a name that holds a key is masked, after = or :, when it has a digit or 16 characters", () => {
  expect(errorText("api_key=abc123 rejected")).toBe(`api_key=${M} rejected`)
  expect(errorText('{"apiKey": "abc123", "model": "big/one"}')).toBe(
    `{"apiKey": "${M}", "model": "big/one"}`,
  )
  expect(errorText("x-api-key: abc123; retry later")).toBe(
    `x-api-key: ${M}; retry later`,
  )
  expect(errorText("password = hunter2, user = bob")).toBe(
    `password = ${M}, user = bob`,
  )
  expect(errorText("the secret:abc1 and the auth_token: xyz9zz")).toBe(
    `the secret:${M} and the auth_token: ${M}`,
  )
  expect(errorText("client_secret=abcdefghijklmnopqrst was wrong")).toBe(
    `client_secret=${M} was wrong`,
  )
  // a URL's query
  expect(
    errorText("GET https://g.example/v1/models?key=AbC123&alt=json failed"),
  ).toBe(`GET https://g.example/v1/models?key=${M}&alt=json failed`)
  expect(errorText("url ...?alt=json&access_token=zzz9 gave 500")).toBe(
    `url ...?alt=json&access_token=${M} gave 500`,
  )
  // a field's name before what is wrong with it is no key
  for (const text of [
    "messages.1.content.0.thinking.signature: Field required",
    "Invalid token: expired",
    "tools.0.input_schema.properties.key: Extra inputs are not permitted",
    "max_tokens: 100000 > 64000, the maximum for this model",
  ])
    expect(errorText(text)).toBe(text)
})

test("words with a known key's start are masked", () => {
  for (const key of [
    "sk-proj-abcdEFGH1234",
    "sk-ant-api03-abcdEFGH1234",
    "pk-abcdefgh1234",
    "rk-abcdefgh1234",
    "nvapi-abcdEFGH1234_x",
    "ghp_abcdEFGH1234abcd",
    "gho_abcdEFGH1234abcd",
    "ghs_abcdEFGH1234abcd",
    "github_pat_11ABCDEFG0abcd",
    "xoxb-1234-5678-abcd",
    "xoxp-1234-5678-abcd",
    "AIzaSyA1234567890abcdefg",
    "aca_abcdEFGH1234",
    "acc_abcdEFGH1234",
    "acl_abcdEFGH1234",
    "acs_abcdEFGH1234",
  ])
    expect(errorText(`Incorrect key provided: ${key}. Check it.`)).toBe(
      `Incorrect key provided: ${M}. Check it.`,
    )
})

test("a JSON Web Token is masked", () => {
  expect(
    errorText(
      "expired: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcDEF123-_x now",
    ),
  ).toBe(`expired: ${M} now`)
})

test("long runs that look like keys are masked: 40 letters and digits, 32 hex digits", () => {
  const mixed = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6kL9nP2"
  expect(mixed.length).toBeGreaterThanOrEqual(40)
  expect(errorText(`got ${mixed} back`)).toBe(`got ${M} back`)
  const hex = "0123456789abcdef0123456789abcdef"
  expect(errorText(`digest ${hex}!`)).toBe(`digest ${M}!`)
  expect(errorText(`id req_${hex}`)).toBe(`id req_${M}`)
})

test("what is no key stays: a model's name, a request's ID, a UUID, a path, a long word", () => {
  for (const text of [
    "Variant unavailable for claude-agent/fable: xhigh",
    "No endpoints for nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5 now",
    "request req_011CSHoEeqs5C35K2UUqR7Fy failed with HTTP 529",
    "trace 123e4567-e89b-12d3-a456-426614174000 was dropped",
    "ENOENT: no such file, open '/home/user/My-Project/src/deep/File1.ts'",
    "This model's maximum context length is 400000 tokens. However, your " +
      "messages resulted in 412345 tokens.",
    'Cursor run ended with status "error"',
    "prompt is too long: 1000001 tokens > 1000000 maximum",
    `an ${"a".repeat(60)} of letters alone`,
    "Rate limit reached for tokens per minute: limit 30000, used 29500",
    "keys: none; tokens used 12; the secret is out",
  ])
    expect(errorText(text)).toBe(text)
})

test("masking comes before the cut: no half of a key at the end", () => {
  const text = `${"x ".repeat(245)}Bearer abcdefghijklmnopqrstuvwxyz0123456789`
  const out = errorText(text) ?? ""
  expect(out.length).toBeLessThanOrEqual(500)
  expect(out).not.toContain("abcdefghij")
})

/*
 * The review before 1.6.0: credentials that the masks let through. A
 * provider's or a gateway's text may echo the request's URL and headers.
 */
test("the review: a URL's user and password, an Authorization header of any scheme, a bare Basic credential, a cookie and a signature are masked", () => {
  for (const [text, masked] of [
    [
      "connect to https://svc_user:Pr0xyPassw0rd@proxy.example.com:8443 failed",
      `connect to https://${M}@proxy.example.com:8443 failed`,
    ],
    [
      "could not reach postgres://litellm:hunter2secret@db.internal/spend",
      `could not reach postgres://${M}@db.internal/spend`,
    ],
    [
      "401 for Authorization: Token 9f8e7d6c5b4a3f2e1d0c",
      `401 for Authorization: Token ${M}`,
    ],
    [
      "sent Authorization: ApiKey Zm9vYmFyOmJhego= and got 403",
      `sent Authorization: ApiKey ${M} and got 403`,
    ],
    [
      "proxy said: Basic dXNlcjpwYXNzd29yZA== is not allowed",
      `proxy said: Basic ${M} is not allowed`,
    ],
    // base64 of letters alone has capitals inside a word
    [
      "proxy said: Basic dXNlcjpwYXNz refused",
      `proxy said: Basic ${M} refused`,
    ],
    [
      "upstream sent Set-Cookie: session=abc123def456ghi789; Path=/",
      `upstream sent Set-Cookie: session=${M}; Path=/`,
    ],
    [
      "GET https://acct.blob.example.net/c/f?sv=2024&sig=Zx8Qw3Er5Ty7Ui9Op1As failed",
      `GET https://acct.blob.example.net/c/f?sv=2024&sig=${M} failed`,
    ],
    [
      "bad request to /v1/x?api_key%3Dabcdef0123456789abcd",
      `bad request to /v1/x?api_key%3D${M}`,
    ],
    ["token hf_AbCdEfGhIjKlMnOpQrStUvWxYz012345 refused", `token ${M} refused`],
    ["key fw_3ZkJ8sLq2Wm9XnB4Tc7Vr6Yp refused", `key ${M} refused`],
  ] as const)
    expect(errorText(text), text).toBe(masked)
  // what is no credential stays
  for (const text of [
    "Basic authentication is required for this endpoint",
    "Authorization: missing header",
    "Authorization: Bearer token expired",
    "see https://example.com/docs/errors#context for more",
    "mailto:someone@example.com bounced",
    "the design=modern2024 option is unknown",
    "Cookie: none was sent",
  ])
    expect(errorText(text), text).toBe(text)
})

/*
 * 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the Russian layout, to
 * "Build a small 1.8.1? Six fixes for things seen live today"): the
 * provider's own words, which OpenCode's error carries in its answer's body.
 * Seen that day: a gateway said "Provider returned error", and why was two
 * levels below.
 */
const AZURE = JSON.stringify(
  {
    error: {
      message: "Exceeded maximum number of images (50) allowed in the request.",
      type: "invalid_request_error",
      param: "input",
      code: null,
    },
  },
  null,
  2,
)
const GATEWAY = JSON.stringify({
  error: {
    message: "Provider returned error",
    code: 400,
    metadata: { raw: AZURE, provider_name: "Azure", is_byok: true },
  },
  user_id: "org_x",
})

test("the provider's words: the innermost error message of the answer's body, also inside a gateway's raw text", () => {
  expect(providerWords(GATEWAY)).toBe(
    "Exceeded maximum number of images (50) allowed in the request.",
  )
  expect(providerWords(AZURE)).toBe(
    "Exceeded maximum number of images (50) allowed in the request.",
  )
  // an error that is a text, a message at the top, a detail
  expect(providerWords('{"error":"model overloaded"}')).toBe("model overloaded")
  expect(providerWords('{"message":"Too many requests"}')).toBe(
    "Too many requests",
  )
  expect(providerWords('{"detail":"Not found"}')).toBe("Not found")
  // a body that is an object already
  expect(
    providerWords({ error: { message: "Budget has been exceeded!" } }),
  ).toBe("Budget has been exceeded!")
  // a raw text that is no JSON is the provider's word itself
  expect(
    providerWords({
      error: { message: "x", metadata: { raw: "upstream timeout" } },
    }),
  ).toBe("upstream timeout")
})

test("no words: no body, no JSON, nothing that says something, a page, a body nested without end", () => {
  for (const none of [
    undefined,
    null,
    "",
    42,
    "<html><body>502 Bad Gateway</body></html>",
    "{}",
    '{"error":{}}',
    '{"error":{"code":400}}',
    "[1,2]",
  ])
    expect(providerWords(none), String(none)).toBeUndefined()
  let deep: unknown = { error: { message: "the bottom" } }
  for (let n = 0; n < 12; n++)
    deep = {
      error: { message: "level", metadata: { raw: JSON.stringify(deep) } },
    }
  expect(providerWords(deep)).toBe("level")
})

test("a failed turn's text: OpenCode's message, then what the provider said, unless it says the same", () => {
  expect(
    failureWords({
      type: "provider.invalid-request",
      message: "Provider returned error",
      status: 400,
      response: { body: GATEWAY },
    }),
  ).toBe(
    "Provider returned error. The provider said: Exceeded maximum number " +
      "of images (50) allowed in the request.",
  )
  // the message has them already, or is them
  expect(
    failureWords({
      message: "Budget has been exceeded! Current cost: 10044.24",
      response: {
        body: '{"error":{"message":"Budget has been exceeded! Current cost: 10044.24"}}',
      },
    }),
  ).toBe("Budget has been exceeded! Current cost: 10044.24")
  expect(
    failureWords({
      message: "Provider request failed: model overloaded (HTTP 529)",
      response: { body: '{"error":{"message":"model overloaded"}}' },
    }),
  ).toBe("Provider request failed: model overloaded (HTTP 529)")
  // no message of OpenCode's: the provider's words alone
  expect(
    failureWords({ response: { body: '{"error":{"message":"slow down"}}' } }),
  ).toBe("The provider said: slow down")
  // as before without a body, and for what is no error
  expect(failureWords({ message: "slow down" })).toBe("slow down")
  expect(failureWords({ message: "x", response: { body: "<html>" } })).toBe("x")
  for (const none of [undefined, null, "text", 5, {}])
    expect(failureWords(none)).toBeUndefined()
})

test("the provider's words are one line, masked, and inside the 500 characters with the message", () => {
  const body = JSON.stringify({
    error: {
      message:
        "Invalid key\n  Authorization: Bearer abc.def-123456 was refused " +
        "x".repeat(900),
    },
  })
  const text = failureWords({
    message: "Provider returned error",
    response: { body },
  })!
  expect(text.length).toBe(ERROR_TEXT_MAX)
  expect(text).toStartWith(
    "Provider returned error. The provider said: Invalid key " +
      `Authorization: Bearer ${M} was refused`,
  )
  expect(text).not.toContain("abc.def")
  expect(text).not.toContain("\n")
})

/*
 * The review of 1.8.1 (12, 18, 19) and the gaps its mutations found.
 */
test("the same words are not said twice: without case, without the mark at the end, or when the message is a part of them", () => {
  const body = (message: string) => JSON.stringify({ error: { message } })
  const of = (message: string, said: string) =>
    failureWords({ message, response: { body: body(said) } })
  expect(of("Rate limit exceeded", "Rate limit exceeded.")).toBe(
    "Rate limit exceeded",
  )
  expect(of("Rate limit exceeded.", "Rate limit exceeded")).toBe(
    "Rate limit exceeded.",
  )
  expect(of("RATE LIMIT exceeded!", "rate limit Exceeded")).toBe(
    "RATE LIMIT exceeded!",
  )
  // OpenCode's message is a part of the provider's words: those alone
  expect(of("Rate limit exceeded", "Rate limit exceeded. Retry in 20 s.")).toBe(
    "Rate limit exceeded. Retry in 20 s.",
  )
  // a message that ends with a mark gets no period
  expect(of("Refused!", "No such model")).toBe(
    "Refused! The provider said: No such model",
  )
  expect(of("Provider error:", "No such model")).toBe(
    "Provider error: The provider said: No such model",
  )
  expect(of("Refused", "No such model")).toBe(
    "Refused. The provider said: No such model",
  )
})

test("the provider's words: a raw text that is JSON of a text, a body that is a list, a raw text at the body's top", () => {
  expect(
    providerWords({
      error: {
        message: "x",
        metadata: { raw: JSON.stringify("upstream timeout") },
      },
    }),
  ).toBe("upstream timeout")
  // (as a streaming API answers)
  expect(
    providerWords(
      JSON.stringify([{ error: { code: 429, message: "Resource exhausted" } }]),
    ),
  ).toBe("Resource exhausted")
  expect(
    providerWords([5, {}, { error: { message: "second" } }, { error: "x" }]),
  ).toBe("second")
  expect(providerWords('"model overloaded"')).toBe("model overloaded")
  // a text in a text
  expect(
    providerWords(JSON.stringify(JSON.stringify({ error: "deep down" }))),
  ).toBe("deep down")
  expect(providerWords({ metadata: { raw: '{"error":"at the top"}' } })).toBe(
    "at the top",
  )
  // still nothing: a page as JSON of a text, a list that says nothing, a
  // body past the bound
  for (const none of [
    JSON.stringify("<html>502</html>"),
    "[[], [1], null]",
    '""',
    JSON.stringify({ error: { message: "m".repeat(200_000) } }),
  ])
    expect(providerWords(none), none.slice(0, 30)).toBeUndefined()
})

test("at the 500 characters OpenCode's message gives way, not the provider's words", () => {
  const said = "Exceeded maximum number of images (50)."
  const text = failureWords({
    message: `Provider returned error for the request ${"x ".repeat(240)}`,
    response: { body: JSON.stringify({ error: { message: said } }) },
  })!
  expect(text.length).toBeLessThanOrEqual(ERROR_TEXT_MAX)
  expect(text.length).toBeGreaterThan(ERROR_TEXT_MAX - 3)
  expect(text).toStartWith("Provider returned error for the request x x ")
  expect(text).toEndWith(`x… The provider said: ${said}`)
  // both long: 200 characters of the message stay, and the words are cut
  const both = failureWords({
    message: `Provider returned error ${"y ".repeat(300)}`,
    response: {
      body: JSON.stringify({ error: { message: "w ".repeat(400) } }),
    },
  })!
  expect(both.length).toBe(ERROR_TEXT_MAX)
  expect(both).toMatch(
    /^Provider returned error (y ){87}y… The provider said: (w )+w?…$/,
  )
  // a key in either part is masked before the cut
  const keys = failureWords({
    message: `Bearer abc.def-1234567 ${"z ".repeat(300)}`,
    response: {
      body: JSON.stringify({ error: { message: "key sk-abcdefgh12345678" } }),
    },
  })!
  expect(keys).toStartWith(`Bearer ${M} z z `)
  expect(keys).toEndWith(`… The provider said: key ${M}`)
})

// The second look at 1.8.1: the agent's text goes to a terminal too.
test("control characters are taken out, and a long row of end marks is compared at once", () => {
  expect(errorText("bad \u001b[2J\u001b[31mred\u0007\u009b1m end\u0000")).toBe(
    "bad [2J[31mred1m end",
  )
  // (a key with one inside is masked whole)
  expect(errorText("the key sk-abcdef\u0000gh12345678 is bad")).toBe(
    `the key ${M} is bad`,
  )
  expect(errorText("\u0000\u001b\u0007")).toBeUndefined()
  const dots = `${".".repeat(19_999)}x`
  const t0 = performance.now()
  const text = failureWords({
    message: dots,
    response: { body: JSON.stringify({ error: { message: `${dots}y` } }) },
  })
  expect(performance.now() - t0).toBeLessThan(200)
  expect(text!.length).toBeLessThanOrEqual(ERROR_TEXT_MAX)
})

test("nothing in an odd body throws, and the result stays one line of at most 500 characters", () => {
  let deep = '{"error":{"message":"bottom"}}'
  for (let n = 0; n < 5000; n++) deep = `{"error":{"metadata":{"raw":${deep}}}}`
  for (const odd of [
    deep,
    `{"a":${"[".repeat(100_000)}`,
    "[".repeat(100_000),
    `[${'"x",'.repeat(50_000)}"y"]`,
    '{"error":{"message":{"a":1}}}',
    '{"error":["a"]}',
    '{"error":{"metadata":{"raw":5}}}',
    '{"error":{"metadata":{"raw":["x"]}}}',
    "\u0000{",
    '"',
    { error: { message: "y".repeat(2_000_000) } },
    { error: { metadata: { raw: `{"error":"${"z".repeat(300_000)}"}` } } },
    { __proto__: null, error: "bare" },
  ]) {
    const text = failureWords({ message: "m\nn", response: { body: odd } })
    expect(typeof text).toBe("string")
    expect(text!.length).toBeLessThanOrEqual(ERROR_TEXT_MAX)
    expect(text).not.toContain("\n")
  }
})
