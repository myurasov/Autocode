/*
 * Spike check 6 with the real plugin: each session's shells get its own
 * AUTOCODE_* values through OpenCode's session environment, on top of
 * OpenCode's own environment, Subagent shells included, and the token acts as
 * that session; the owner's own ! commands in that session get them too.
 */
import { expect, test } from "bun:test"
import {
  admin,
  hostSeenAfter,
  readySession,
  WORK,
} from "../helpers/autocode.ts"
import { dockerExec } from "../helpers/docker.ts"
import { autocodeUrl, nodes } from "../helpers/env.ts"
import { FakeModel, toolResults } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { fetchJson, until } from "../helpers/wait.ts"

const probe =
  'echo "url=$AUTOCODE_URL server=$AUTOCODE_SERVER_ID ' +
  'session=$AUTOCODE_SESSION own=[$FAKE_MODEL_URL]"; ' +
  // where `autocode plugin install` put the binary, first on the PATH
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's own
  'echo "path=${PATH%%:*} bin=$(test -x "$HOME/.autocode/bin/autocode" ' +
  '&& echo yes) found=$(command -v autocode)"; ' +
  'curl -s --max-time 5 -H "Authorization: Bearer $AUTOCODE_TOKEN" ' +
  '"$AUTOCODE_URL/v1/me"'

test.each(nodes)(
  "a shell in a session on %s acts as that session",
  async (node) => {
    const oc = new OpenCode(node)
    const fake = new FakeModel(node)
    const s = await readySession(oc)
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command: probe } }],
        },
        { session: s.id, reply: "done" },
      ],
      true,
    )
    await oc.run(s.id, "probe the shell")
    const out = toolResults(await fake.requests(), s.id).join("")
    expect(out).toContain("url=http://server:4848 server=ci-server")
    expect(out).toContain(`session=${s.id}`)
    expect(out).toContain(`"session":"${s.id}"`)
    // the session environment replaces OpenCode's own: the plugin keeps it
    expect(out).toContain(`own=[http://fake-model:9000/${node}/v1]`)
    // scripts find autocode by name: plugin install copied the binary to the
    // Autocode home, and the plugin put its folder first on the PATH (the
    // documentation pass for 1.0.0)
    expect(out).toContain(
      "path=/home/dev/.autocode/bin bin=yes " +
        "found=/home/dev/.autocode/bin/autocode",
    )
  },
)

test("the owner's own ! command in a session gets its values once the session's shells have them", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const s = await readySession(oc)
  const file = `/tmp/bang-${crypto.randomUUID().slice(0, 8)}`
  // What a ! command in the session sees, as it writes it to a file.
  const bang = async (name: string) => {
    await oc.api("POST", `/api/session/${s.id}/shell`, {
      command: `echo "[$AUTOCODE_SESSION]" > ${file}-${name}`,
    })
    return until(
      async () => {
        const res = await dockerExec(node, ["cat", `${file}-${name}`])
        return res.code === 0 && res.stdout ? res.stdout.trim() : undefined
      },
      { what: `the ! command's file ${name}` },
    )
  }
  expect(await bang("before")).toBe("[]")
  await fake.script(
    [
      {
        session: s.id,
        tool_calls: [{ name: "shell", arguments: { command: "true" } }],
      },
      { session: s.id, reply: "done" },
    ],
    true,
  )
  await oc.run(s.id, "one shell call")
  expect(await bang("after")).toBe(`[${s.id}]`)
})

test("a Subagent's shell acts as its top-level session", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const s = await readySession(oc)
  const marker = `SUBSHELL-${crypto.randomUUID().slice(0, 8)}`
  /*
   * OpenCode 2.3 runs a Subagent in the background: the tool returns at once,
   * the calling session's turn ends, and it is told when the Subagent is done
   * (a turn of its own). The calling session's requests hold its prompt; the
   * Subagent's hold only the marker.
   */
  const prompt = "a subagent probes its shell"
  await fake.script(
    [
      {
        session: s.id,
        match: prompt,
        tool_calls: [
          {
            name: "subagent",
            arguments: {
              agent: "general",
              description: "probe",
              prompt: `${marker} shell`,
            },
          },
        ],
      },
      { match: prompt, reply: "launched" },
      {
        match: marker,
        tool_calls: [
          {
            name: "shell",
            arguments: {
              command:
                `echo ${marker}; ` +
                `echo "oc=$OPENCODE_SESSION_ID"; ` +
                `${probe}`,
            },
          },
        ],
      },
      { match: marker, reply: "child done" },
      { match: prompt, reply: "parent done" },
    ],
    true,
  )
  await oc.run(s.id, prompt, 90_000)
  // The Subagent's shell output is the tool result that starts with the marker
  // line; it comes once the Subagent, in the background, has run its shell.
  const out = await until(
    async () =>
      (await fake.requests())
        .flatMap((r) =>
          (r.messages as any[])
            .filter((m) => m?.role === "tool")
            .map((m) => String(m.content)),
        )
        .find((text) => text.startsWith(`${marker}\n`)),
    { timeoutMs: 60_000, intervalMs: 300, what: "the Subagent's shell output" },
  )
  expect(out).toBeTruthy()
  // The shell ran in the Subagent's own session, yet acts as the top-level one.
  const own = /oc=(ses_\S+)/.exec(out ?? "")?.[1]
  expect(own).toBeTruthy()
  expect(own).not.toBe(s.id)
  expect(out).toContain(`session=${s.id}`)
  expect(out).toContain(`"session":"${s.id}"`)
})

// The session a token acts as, asked from the runner.
async function sessionOf(
  token: string | undefined,
): Promise<string | undefined> {
  if (!token) return undefined
  return (
    await fetchJson(`${autocodeUrl}/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).session
}

// A shell says whose session its token is (the token itself is hidden in
// what the model reads: 1.8.3).
const WHOSE =
  'curl -s --max-time 5 -H "Authorization: Bearer $AUTOCODE_TOKEN" ' +
  '"$AUTOCODE_URL/v1/me"'
const whose = (text: string) => /"session":"(ses_[^"]+)"/.exec(text)?.[1]

test("two sessions running the same command at once each get their own session's token", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const cmd = `sleep 1; ${WHOSE}`
  const a = await readySession(oc)
  const b = await readySession(oc)
  for (const s of [a, b])
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command: cmd } }],
        },
        { session: s.id, reply: "done" },
      ],
      true,
    )
  await Promise.all([oc.run(a.id, "token"), oc.run(b.id, "token")])
  const reqs = await fake.requests()
  expect({
    a: whose(toolResults(reqs, a.id).join("")),
    b: whose(toolResults(reqs, b.id).join("")),
  }).toEqual({ a: a.id, b: b.id })
})

test("a shell call that fails before its shell starts does not hand its token to another session's shell", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const cmd = `echo "stale-check"; ${WHOSE}`
  const a = await readySession(oc)
  const b = await readySession(oc)
  // ses A's call has an input the shell tool refuses (a timeout that is not a
  // number): no shell starts for it
  await fake.script(
    [
      {
        session: a.id,
        tool_calls: [
          { name: "shell", arguments: { command: cmd, timeout: "soon" } },
        ],
      },
      { session: a.id, reply: "done" },
    ],
    true,
  )
  await oc.run(a.id, "a refused shell call")
  // the tool's error repeats the arguments, with the variable not expanded: no
  // shell ran
  const refused = toolResults(await fake.requests(), a.id).join("")
  expect(refused).toContain("Invalid arguments")
  expect(whose(refused)).toBeUndefined()
  /*
   * yet the plugin saw the call (execute.before runs before OpenCode checks the
   * input): it got A's token for it, so A's call was pending when B's shell
   * came
   */
  const tokens = (
    await admin("GET", "/v1/history?kind=session.token&limit=500")
  ).history
  expect(tokens.some((h: any) => h.session === a.id)).toBe(true)
  await fake.script(
    [
      {
        session: b.id,
        tool_calls: [{ name: "shell", arguments: { command: cmd } }],
      },
      { session: b.id, reply: "done" },
    ],
    true,
  )
  await oc.run(b.id, "the same command in another session")
  expect(whose(toolResults(await fake.requests(), b.id).join(""))).toBe(b.id)
})

/*
 * 1.8.3 (the owner, 2026-12-30: "a", to a list with "tokens hidden in tool
 * output"): a run printed its environment, and its token stayed in the kept
 * session. The shell writes the token to a file, for the test to know it;
 * what the model is sent, and OpenCode's own record, do not have it.
 */
test("a session's token is hidden in what it reads: a command's output, an error, a Subagent's shell, a background command's end, a person's ! command", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const s = await readySession(oc)
  const mark = crypto.randomUUID().slice(0, 8)
  const file = `/tmp/token-${mark}`
  const NOTE = "[an Autocode token, hidden]"
  const shell = (command: string, more: object = {}) => ({
    tool_calls: [{ name: "shell", arguments: { command, ...more } }],
  })
  await fake.script(
    [
      {
        session: s.id,
        ...shell(
          `echo "$AUTOCODE_TOKEN" | tee ${file}; env | grep AUTOCODE; exit 3`,
        ),
      },
      { session: s.id, ...shell(`cat "$(cat ${file})"`) },
      { session: s.id, reply: "printed" },
    ],
    true,
  )
  await oc.run(s.id, "print the environment")
  const token = (await dockerExec(node, ["cat", file])).stdout.trim()
  expect(token).toMatch(/^acs_[A-Za-z0-9_-]{43}$/)
  expect(await sessionOf(token)).toBe(s.id)
  const requests = async (session: string) =>
    (await fake.requests()).filter((r) => r.session === session)
  const results = toolResults(await requests(s.id), s.id)
  expect(results[0]).toContain(`${NOTE}\n`)
  expect(results[0]).toContain(`AUTOCODE_TOKEN=${NOTE}`)
  // the rest of it is there, with how it ended
  expect(results[0]).toContain(`AUTOCODE_SESSION=${s.id}`)
  expect(results[0]).toContain("Exit code: 3")
  expect(results[1]).toContain(`${NOTE}: No such file or directory`)
  expect(JSON.stringify(await requests(s.id))).not.toContain(token)
  expect(JSON.stringify(await oc.messages(s.id))).not.toContain(token)
  // a file that the read tool shows
  await fake.script(
    [
      {
        session: s.id,
        tool_calls: [{ name: "read", arguments: { path: file } }],
      },
      { session: s.id, reply: "read it" },
      {
        session: s.id,
        ...shell(`sleep 2; echo "late ${mark}"; cat ${file}`, {
          background: true,
        }),
      },
      { session: s.id, reply: "I wait" },
      { session: s.id, match: `late ${mark}`, reply: "it came" },
    ],
    true,
  )
  await oc.run(s.id, "read the file")
  expect(toolResults(await requests(s.id), s.id).at(-1)).toContain(NOTE)
  await oc.prompt(s.id, "and in the background")
  const end = await until(
    async () =>
      (await requests(s.id))
        .flatMap((r) => r.messages as any[])
        .map((m) => (m?.role === "user" ? JSON.stringify(m.content) : ""))
        .find((x) => x.includes("<background-result") && x.includes(mark)),
    { timeoutMs: 60_000, what: "the background command's end" },
  )
  expect(end).toContain(NOTE)
  expect(JSON.stringify(await requests(s.id))).not.toContain(token)
  // a person's own command: OpenCode shows it to them as it is, the model
  // reads it without the token
  await until(async () => (await oc.getSession(s.id)).outcome || undefined, {
    timeoutMs: 30_000,
    what: "the turn to end",
  })
  // (what it wrote waits in OpenCode for the session's next prompt)
  await oc.api("POST", `/api/session/${s.id}/shell`, {
    command: `cat ${file}; touch ${file}-shown`,
  })
  await until(
    async () =>
      (await dockerExec(node, ["test", "-e", `${file}-shown`])).code === 0,
    { what: "the ! command to run" },
  )
  await Bun.sleep(1500)
  await fake.script([{ session: s.id, reply: "seen" }], true)
  await oc.run(s.id, "what was that?")
  const last = JSON.stringify((await requests(s.id)).at(-1))
  expect(last).toContain("executed by the user")
  expect(last).not.toContain(token)
  // a Subagent's shell (its requests are the ones with the marker alone)
  const marker = `SUBPRINT-${mark}`
  await fake.script(
    [
      {
        session: s.id,
        match: `delegate ${mark}`,
        tool_calls: [
          {
            name: "subagent",
            arguments: { agent: "general", description: "x", prompt: marker },
          },
        ],
      },
      { match: `delegate ${mark}`, reply: "launched" },
      { match: marker, ...shell(`echo ${marker}; cat ${file}`) },
      { match: marker, reply: "child done" },
      { match: `delegate ${mark}`, reply: "parent done" },
    ],
    true,
  )
  await oc.run(s.id, `delegate ${mark}`)
  const child = await until(
    async () =>
      (await fake.requests())
        .filter((r) => {
          const text = JSON.stringify(r.messages)
          return text.includes(marker) && !text.includes(`delegate ${mark}`)
        })
        .map((r) => JSON.stringify(r.messages))
        .find((text) => text.includes('"role":"tool"')),
    { timeoutMs: 30_000, what: "the Subagent's shell" },
  )
  expect(child).toContain(`${marker}\\n${NOTE}`)
  expect(child).not.toContain(token)
  await until(
    async () =>
      JSON.stringify(await oc.messages(s.id)).includes("parent done") ||
      undefined,
    { timeoutMs: 30_000, what: "the Subagent's end in its session" },
  )
  // the shell itself has the token as before
  await fake.script(
    [
      { session: s.id, ...shell(WHOSE) },
      { session: s.id, reply: "done" },
    ],
    true,
  )
  await oc.run(s.id, "who am I?")
  expect(whose(toolResults(await requests(s.id), s.id).at(-1) ?? "")).toBe(s.id)
}, 240_000)

/*
 * The owner, 2026-11-08 ("reproduce/fix"): a session's shell lost
 * AUTOCODE_TOKEN after the folder's plugin reloaded (machine-b's update loop,
 * and this repo's own sessions). The reloaded plugin starts with nothing in
 * `shellSet`, so it sets the session's environment again at the next shell
 * call; this checks that the next shell in the same session still acts as it.
 */
test("after the folder's plugin reloads, a session's next shell still has its values", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const s = await readySession(oc)
  const shell = async (label: string) => {
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command: probe } }],
        },
        { session: s.id, reply: "done" },
      ],
      true,
    )
    await oc.run(s.id, label)
    return toolResults(await fake.requests(), s.id).at(-1) ?? ""
  }
  expect(await shell("before the reload")).toContain(`"session":"${s.id}"`)
  // the folder's instance (its plugins) reloads, as after a plugin update
  const reloaded = Date.now()
  const where = new URLSearchParams({ "location[directory]": WORK })
  await oc.api("POST", `/api/location/reload?${where}`, {})
  await hostSeenAfter(node, reloaded)
  const after = await shell("after the reload")
  expect(after).toContain(`session=${s.id}`)
  expect(after).toContain(`"session":"${s.id}"`)
})

/*
 * The cause (2026-11-08): an OpenCode client (the TUI, an editor) that
 * attaches to a session sets the session's environment to its own
 * (PUT /api/session/{id}/environment), which drops the AUTOCODE_* values the
 * plugin set there; the plugin, which remembered them as set, did not set them
 * again. The next shell must act as the session again. (The client's own
 * variables do not survive: OpenCode lets nobody read a session's
 * environment, so the plugin sets OpenCode's own plus its values, as at the
 * first shell.)
 */
test("after a client replaces a session's environment, the next shell has its values again", async () => {
  const node = nodes[0]!
  const oc = new OpenCode(node)
  const fake = new FakeModel(node)
  const s = await readySession(oc)
  const shell = async (command: string, label: string) => {
    await fake.script(
      [
        {
          session: s.id,
          tool_calls: [{ name: "shell", arguments: { command } }],
        },
        { session: s.id, reply: "done" },
      ],
      true,
    )
    await oc.run(s.id, label)
    return toolResults(await fake.requests(), s.id).at(-1) ?? ""
  }
  expect(await shell(probe, "before the client")).toContain(
    `"session":"${s.id}"`,
  )
  // a client attaches: the session's shells get its environment
  await oc.api("PUT", `/api/session/${s.id}/environment`, {
    variables: {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: "/home/dev",
      CLIENT_VAR: "from-the-client",
    },
  })
  const after = await shell(probe, "after the client")
  expect(after).toContain(`session=${s.id}`)
  expect(after).toContain(`"session":"${s.id}"`)
  // OpenCode's own environment again, as the plugin sets it
  expect(after).toContain(`own=[http://fake-model:9000/${node}/v1]`)
})
