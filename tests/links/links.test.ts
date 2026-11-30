/*
 * A link between two servers, end to end (1.2.0; the owner, 2026-11-28: "1
 * token file on each side", "2 every agent"). Two servers, ci-a and ci-b,
 * each with its own OpenCode machine and a real session registered as an
 * agent. The owner links them with the CLI and one token file. Then an agent
 * of one writes to the other's as SERVER/AGENT under its own name, is
 * answered, and is refused where there is nobody; a message for a server
 * that is down waits and goes when it is back; and without the link nothing
 * crosses.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { adminAt, callTool, readySession } from "../helpers/autocode.ts"
import { containerName, docker, dockerExec } from "../helpers/docker.ts"
import { autocodeUrl, autocodeUrlB } from "../helpers/env.ts"
import { FakeModel } from "../helpers/fake.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const run = crypto.randomUUID().slice(0, 6)

interface Side {
  // the server's ID, its Compose service, its address for the runner, and
  // for the other server
  server: string
  service: string
  url: string
  link: string
  node: string
  oc: OpenCode
  session: string
  // the agent's ID, and its address on the other server
  id: string
  address: string
}
const side = (
  server: string,
  service: string,
  url: string,
  node: string,
): Side => ({
  server,
  service,
  url,
  link: `http://${service}:4848`,
  node,
  oc: new OpenCode(node),
  session: "",
  id: `link:${run}:${node}`,
  address: `${server}/link:${run}:${node}`,
})
const A = side("ci-a", "server-a", autocodeUrl, "node-a")
const B = side("ci-b", "server-b", autocodeUrlB, "node-b")

// The link's token file: a volume that both servers' containers have, which
// stands for the owner's copying it from one machine to the other.
const FILE = "/link/ci.link.token"
const TOKEN = /ac[acls]_[A-Za-z0-9_-]{20,}/

// The owner's CLI on a server's own machine.
const cli = (s: Side, args: string[]) =>
  dockerExec(s.service, [
    "/src/dist/autocode",
    ...args,
    "--url",
    "http://127.0.0.1:4848",
    "--token-file",
    "/root/.autocode/admin.token",
  ])
const links = async (s: Side): Promise<any[]> =>
  (await adminAt(s.url, "GET", "/v1/links")).links
const message = (s: Side, args: Record<string, unknown>) =>
  callTool(s.oc, s.session, "autocode_message", args)

// A message's text: a string, or the text of its parts.
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((p: any) => p?.text ?? "").join("")
      : JSON.stringify(content ?? "")

// The user text of the session's model requests, oldest first.
async function prompts(s: Side): Promise<string[]> {
  const out: string[] = []
  for (const r of await new FakeModel(s.node).requests()) {
    if (r.session !== s.session || r.kind !== "primary") continue
    const users = (r.messages as any[]).filter((m) => m?.role === "user")
    const last = users.at(-1)
    if (last) out.push(textOf(last.content))
  }
  return out
}
const promptWith = (s: Side, text: string, timeoutMs = 60_000) =>
  until(async () => (await prompts(s)).find((p) => p.includes(text)), {
    timeoutMs,
    intervalMs: 500,
    what: `a prompt with ${text} on ${s.node}`,
  })

beforeAll(async () => {
  for (const s of [A, B]) {
    expect((await adminAt(s.url, "GET", "/v1/info")).id).toBe(s.server)
    await adminAt(s.url, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": "1s" },
    })
    s.session = (await readySession(s.oc)).id
    await callTool(s.oc, s.session, "autocode_me", {
      action: "register",
      id: s.id,
    })
    // each server knows its own agent, and not the other's
    const ids = (await adminAt(s.url, "GET", "/v1/agents")).agents.map(
      (a: any) => a.id,
    )
    expect(ids).toContain(s.id)
  }
  expect(
    (await adminAt(A.url, "GET", "/v1/agents")).agents.map((a: any) => a.id),
  ).not.toContain(B.id)
})

afterAll(async () => {
  for (const s of [A, B])
    await adminAt(s.url, "PATCH", "/v1/settings", {
      server: { "agent.min_interval": null },
    }).catch(() => undefined)
})

describe("before the servers are linked", () => {
  test("nothing crosses: the address of the other server's agent is refused", async () => {
    expect(await links(A)).toEqual([])
    const out = await message(A, {
      action: "send",
      to: B.address,
      text: `Too early ${run}.`,
    })
    expect(out).toBe(
      `error (no_link): no link to server ${B.server}; the owner adds one ` +
        "with autocode link add",
    )
    // and an agent's status names no linked server
    expect(
      await callTool(A.oc, A.session, "autocode_me", { action: "status" }),
    ).not.toContain("Linked servers")
  })
})

describe("the owner links the two servers", () => {
  test("link add on each, with one token file: the first makes it, the second reads it; no token on the screen", async () => {
    const first = await cli(A, [
      "link",
      "add",
      B.server,
      "--link-url",
      B.link,
      "--link-token-file",
      FILE,
    ])
    expect(first.code, first.stderr).toBe(0)
    expect(first.stdout).toBe(
      `linked to server ${B.server} at ${B.link}\n` +
        `a new link token is in ${FILE} (mode 0600)\n` +
        `copy that file to ${B.server}'s machine, and there run:\n` +
        `  autocode link add ${A.server} --link-url URL-OF-THIS-SERVER ` +
        "--link-token-file FILE\n",
    )
    const second = await cli(B, [
      "link",
      "add",
      A.server,
      "--link-url",
      A.link,
      "--link-token-file",
      FILE,
    ])
    expect(second.code, second.stderr).toBe(0)
    expect(second.stdout).toBe(
      `linked to server ${A.server} at ${A.link}, with the link token in ` +
        `${FILE}\n`,
    )
    for (const res of [first, second])
      expect(res.stdout + res.stderr).not.toMatch(TOKEN)
    // the file, and each server's own copy: one token, the owner's alone
    for (const [s, path] of [
      [A, FILE],
      [A, `/root/.autocode/links/${B.server}.token`],
      [B, `/root/.autocode/links/${A.server}.token`],
    ] as const) {
      const stat = await dockerExec(s.service, ["stat", "-c", "%a %s", path])
      expect(stat.stdout.trim(), path).toBe("600 48")
    }
    // each lists the other, not used yet
    for (const [s, other] of [
      [A, B],
      [B, A],
    ] as const) {
      expect(await links(s)).toMatchObject([
        { server: other.server, url: other.link, state: "unused", waiting: 0 },
      ])
      const list = await cli(s, ["links"])
      expect(list.code, list.stderr).toBe(0)
      expect(list.stdout).toMatch(
        new RegExp(`^${other.server}\\s+${other.link}\\s+unused\\b`, "m"),
      )
      expect(list.stdout).not.toMatch(TOKEN)
    }
  })

  test("an agent's status names the linked server", async () => {
    expect(
      await callTool(A.oc, A.session, "autocode_me", { action: "status" }),
    ).toContain(
      `Linked servers: ${B.server}. Write to an agent there as SERVER/AGENT.`,
    )
  })
})

describe("writing across the link", () => {
  let sent = ""

  test("an agent writes to SERVER/AGENT: the other server's agent gets it in a prompt, from SERVER/AGENT, under the same ID", async () => {
    const out = await message(A, {
      action: "send",
      to: B.address,
      subject: "Go",
      text: `Ready ${run}?`,
    })
    const match = /^Sent to (\S+) \((m_[0-9a-f]{20})\)\.$/.exec(out)
    expect(match, out).not.toBeNull()
    expect(match![1]).toBe(B.address)
    sent = match![2]!
    const prompt = await promptWith(B, `Ready ${run}?`)
    expect(prompt).toContain("[autocode] 1 message")
    expect(prompt).toContain(
      `Message ${sent} from agent ${A.address}, subject "Go":\n> Ready ${run}?`,
    )
    // each server's own record of it
    expect(
      (await adminAt(A.url, "GET", `/v1/messages/${sent}`)).message,
    ).toMatchObject({
      from: A.id,
      to: B.address,
      state: "processed",
      processed_via: "link",
    })
    expect(
      (await adminAt(B.url, "GET", `/v1/messages/${sent}`)).message,
    ).toMatchObject({ from: A.address, to: B.id })
    // both sides of the link are fine now
    expect(await links(A)).toMatchObject([{ state: "ok", waiting: 0 }])
    expect(await links(B)).toMatchObject([{ state: "ok", waiting: 0 }])
  })

  test("the answer goes back to SERVER/AGENT with reply_to, and says what it answers", async () => {
    const out = await message(B, {
      action: "send",
      to: A.address,
      reply_to: sent,
      text: `Yes ${run}.`,
    })
    expect(out).toMatch(
      new RegExp(`^Sent to ${A.address} \\(m_[0-9a-f]{20}\\)\\.$`),
    )
    const prompt = await promptWith(A, `Yes ${run}.`)
    expect(prompt).toContain(`from agent ${B.address}, in reply to ${sent}:`)
  })

  test("nobody of that name there: the send is refused with the other server's word; in a list the rest still goes", async () => {
    const none = await message(A, {
      action: "send",
      to: `${B.server}/link:${run}:nobody`,
      text: `Anyone ${run}?`,
    })
    expect(none).toBe(
      `error (no_recipient): no agent link:${run}:nobody is registered ` +
        `on server ${B.server}`,
    )
    const list = await message(A, {
      action: "send",
      to: `${B.server}/link:${run}:nobody,${B.address}`,
      text: `List ${run}.`,
    })
    expect(list).toMatch(
      new RegExp(
        `^Sent to ${B.address} \\(m_[0-9a-f]{20}\\)\\. Not sent: ` +
          `${B.server}/link:${run}:nobody \\(no agent link:${run}:nobody ` +
          `is registered on server ${B.server}\\)\\.$`,
      ),
    )
    await promptWith(B, `List ${run}.`)
    // a pattern does not cross
    expect(
      await message(A, {
        action: "send",
        to: `${B.server}/link:*`,
        text: "All?",
      }),
    ).toContain("error (bad_pattern): a pattern cannot name another server's")
  })
})

describe("a server that is down", () => {
  test("the message waits, and the sender is told until when; it goes by itself once the server is back", async () => {
    const stopped = await docker(["stop", containerName(B.service)])
    expect(stopped.code, stopped.stderr).toBe(0)
    const out = await message(A, {
      action: "send",
      to: B.address,
      text: `Later ${run}.`,
    })
    const match = new RegExp(
      `^Sent to ${B.address} \\((m_[0-9a-f]{20})\\)\\. Waiting: \\1 to ` +
        `${B.address} is not handed over yet \\(cannot reach the Autocode ` +
        `server at ${B.link}.*\\); Autocode keeps trying until .* and ` +
        "tells you if it gives up\\.$",
    ).exec(out)
    expect(match, out).not.toBeNull()
    const id = match![1]!
    expect(
      (await adminAt(A.url, "GET", `/v1/messages/${id}`)).message,
    ).toMatchObject({ to: B.address, state: "queued" })
    expect(await links(A)).toMatchObject([
      { server: B.server, state: "failing", waiting: 1 },
    ])
    const list = await cli(A, ["links"])
    expect(list.stdout).toMatch(
      new RegExp(`^${B.server}\\s+${B.link}\\s+failing\\b.*cannot reach`, "m"),
    )
    // the server comes back on its data: the link tries again by itself
    const started = await docker(["start", containerName(B.service)])
    expect(started.code, started.stderr).toBe(0)
    await until(
      async () => (await adminAt(B.url, "GET", "/v1/info")).id === B.server,
      { timeoutMs: 60_000, intervalMs: 500, what: "server ci-b to be back" },
    )
    await until(
      async () =>
        (await adminAt(A.url, "GET", `/v1/messages/${id}`)).message.state ===
        "processed",
      // the link's pauses are real here: 30 seconds, then a minute
      {
        timeoutMs: 150_000,
        intervalMs: 1000,
        what: "the waiting message to be handed over",
      },
    )
    expect(await links(A)).toMatchObject([
      { state: "ok", waiting: 0, error: null },
    ])
    // and it reaches the agent there, whose machine connected again
    const prompt = await promptWith(B, `Later ${run}.`, 120_000)
    expect(prompt).toContain(`Message ${id} from agent ${A.address}:`)
  })
})

describe("the owner removes the link", () => {
  test("link remove on one server: its agents cannot write across any more; the other side's messages wait", async () => {
    const gone = await cli(A, ["link", "remove", B.server])
    expect(gone.code, gone.stderr).toBe(0)
    expect(gone.stdout).toBe(`removed the link to server ${B.server}\n`)
    expect(await links(A)).toEqual([])
    const none = await cli(A, ["links"])
    expect(none.stdout).toContain("no links:")
    const check = await dockerExec(A.service, ["ls", "/root/.autocode/links"])
    expect(check.stdout.trim()).toBe("")
    expect(
      await message(A, {
        action: "send",
        to: B.address,
        text: `Gone ${run}.`,
      }),
    ).toContain(`error (no_link): no link to server ${B.server}`)
    // the other server still has its side: its message is not taken here
    // (no link token is known), so it waits there
    const out = await message(B, {
      action: "send",
      to: A.address,
      text: `One side ${run}.`,
    })
    expect(out).toContain(
      `is not handed over yet (server ${A.server} answered: a valid link ` +
        "token is required (unauthorized))",
    )
    expect(await links(B)).toMatchObject([{ state: "failing", waiting: 1 }])
    const removed = await cli(B, ["link", "remove", A.server])
    expect(removed.stdout).toBe(
      `removed the link to server ${A.server}; 1 waiting message was ` +
        "dropped\n",
    )
    // its sender is told
    const notice = await promptWith(B, "[autocode] message not delivered")
    expect(notice).toContain(
      `was not delivered: the link to server ${A.server} was removed.`,
    )
  })
})
