/*
 * The text of a failed turn's error, as the plugin sends it and the server
 * keeps it (1.6.0; the owner, 2026-12-19: "implement 2,3,6"): one line, what
 * looks like a key masked, at most 500 characters.
 */
import { expect, test } from "bun:test"
import { ERROR_TEXT_MAX, errorText } from "@autocode/shared"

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
