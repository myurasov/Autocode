/*
 * Many folders open in one OpenCode (1.6.9). A project's scripts that work in
 * a new temp folder for each call had 320 of them loaded, and with a poll of
 * the plugin for each, that OpenCode had no room for another request: Bun lets
 * a process have 256 at the same time. Here one that may have only 20 opens
 * 60 folders: all of them are online, and its agent's calls to the server and
 * to its model are answered as before.
 */
import { afterAll, expect, test } from "bun:test"
import { admin, callTool } from "../helpers/autocode.ts"
import { containerName, docker, dockerExec } from "../helpers/docker.ts"
import { nodes, opencode23 } from "../helpers/env.ts"
import { OpenCode } from "../helpers/opencode.ts"
import { until } from "../helpers/wait.ts"

const node = nodes[0]!
const PORT = 4097
const TWIN = 4098
const ROOM = 20
const FOLDERS = 60
const HOME = "/home/dev/many"
const TEMP = "/tmp/many/work"
const oc = new OpenCode(node, `http://${node}:${PORT}`)
const agent = `many:${crypto.randomUUID().slice(0, 6)}`
let session = ""

const sh = async (script: string) => {
  const res = await dockerExec(node, ["sh", "-c", script], 60_000)
  if (res.code !== 0)
    throw new Error(`${script} exited ${res.code}: ${res.stdout}${res.stderr}`)
  return res.stdout.trim()
}

afterAll(async () => {
  await admin("DELETE", `/v1/agents/${encodeURIComponent(agent)}`).catch(
    () => {},
  )
  for (const port of [PORT, TWIN])
    await dockerExec(node, ["pkill", "-f", `port ${port}`])
})

// The temp folders of this machine that are online on the server.
const online = async (): Promise<string[]> =>
  (await admin("GET", "/v1/hosts")).hosts
    .filter(
      (h: any) =>
        h.machine === node && h.online && h.directory.startsWith(TEMP),
    )
    .map((h: any) => h.directory)

// The machine's open connections to the server (port 4848 is 12F0).
const connections = async () =>
  Number(
    await sh(
      "cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | " +
        "awk '$3 ~ /:12F0$/ && $4 == \"01\"' | wc -l",
    ),
  )

test("an OpenCode with room for 20 requests serves 60 open folders, and its agent's calls are answered at once", async () => {
  await sh(`mkdir -p ${HOME} ${TEMP}`)
  const started = await docker([
    "exec",
    "-d",
    containerName(node),
    "sh",
    "-c",
    `cd ${HOME} && BUN_CONFIG_MAX_HTTP_REQUESTS=${ROOM} ` +
      "XDG_DATA_HOME=/tmp/many/data XDG_STATE_HOME=/tmp/many/state " +
      `exec opencode serve --hostname 0.0.0.0 --port ${PORT} ` +
      ">/tmp/many/serve.log 2>&1",
  ])
  expect(started.code).toBe(0)
  await until(() => oc.info().catch(() => undefined), {
    timeoutMs: 60_000,
    what: "the second OpenCode",
  })
  // (the first folder makes the line of all: the agent's is another one)
  const before = `${TEMP}/first`
  await sh(`mkdir -p ${before}`)
  await oc.loadLocation(before)
  await until(async () => (await online()).includes(before), {
    timeoutMs: 30_000,
    intervalMs: 200,
    what: "the first folder to be online",
  })
  await oc.loadLocation(HOME)
  session = (await oc.createSession({ location: { directory: HOME } })).id
  const said = await callTool(oc, session, "autocode_me", {
    action: "register",
    id: agent,
  })
  expect(said).toContain(agent)

  for (let i = 0; i < FOLDERS; i++) {
    await sh(`mkdir -p ${TEMP}/${i}`)
    await oc.loadLocation(`${TEMP}/${i}`)
  }
  await until(async () => (await online()).length === FOLDERS + 1, {
    timeoutMs: 60_000,
    intervalMs: 500,
    what: `${FOLDERS} folders to be online`,
  })
  for (let i = 0; i < 3; i++) {
    const at = Date.now()
    const status = await callTool(oc, session, "autocode_me", {
      action: "status",
    })
    expect(status).toContain(agent)
    expect(status).not.toContain("timed out")
    expect(Date.now() - at).toBeLessThan(10_000)
  }
  // and a message reaches the agent while they are all open
  await admin("POST", "/v1/messages", {
    to: agent,
    subject: "with sixty folders open",
    text: "are you there?",
  })
  await until(
    async () =>
      JSON.stringify(await oc.messages(session)).includes(
        "with sixty folders open",
      ),
    { timeoutMs: 30_000, intervalMs: 500, what: "the message to arrive" },
  )
  // one poll for all of them (and those of the machine's other OpenCode)
  expect(await connections()).toBeLessThan(FOLDERS / 2)

  /*
   * 1.6.11: a change of the plugin makes OpenCode load it again in every
   * open folder at once. So with so many open the plugin's own commands
   * change nothing: one that would is refused, and an install of the same
   * plugin leaves its file alone.
   */
  const files =
    'sha256sum "$HOME/.config/opencode/plugins/autocode/index.js" ' +
    '"$HOME/.autocode/client.json"; ' +
    'stat -c %i:%Y "$HOME/.config/opencode/plugins/autocode/index.js"'
  const was = await sh(files)
  const again = await dockerExec(node, ["autocode", "plugin", "uninstall"])
  expect(again.code).toBe(1)
  const many = /OpenCode has (\d+) folders open on (\S+)\./.exec(again.stderr)
  expect(Number(many?.[1])).toBeGreaterThan(FOLDERS)
  expect(many?.[2]).toBe(node)
  expect(again.stderr).toContain("Nothing is changed.")
  const same = await sh(
    'autocode plugin install --url "$AUTOCODE_URL" ' +
      '--consumer-token "$AUTOCODE_CONSUMER_TOKEN"',
  )
  expect(same).toContain("(the same as before)")
  expect(await sh(files)).toBe(was)
}, 240_000)

test.skipIf(opencode23)(
  "a folder that OpenCode unloads goes offline by itself; the others stay",
  async () => {
    const gone = (i: number) => i >= 5
    for (let i = 0; i < FOLDERS; i++)
      if (gone(i))
        await oc.api(
          "DELETE",
          `/api/debug/location?${new URLSearchParams({
            "location[directory]": `${TEMP}/${i}`,
          })}`,
        )
    const left = await until(
      async () => {
        const now = await online()
        return now.length <= 6 ? now : undefined
      },
      {
        timeoutMs: 120_000,
        intervalMs: 1000,
        what: "the unloaded ones to go offline",
      },
    )
    expect(left.sort()).toEqual(
      [0, 1, 2, 3, 4, "first"].map((i) => `${TEMP}/${i}`),
    )
    expect(
      await callTool(oc, session, "autocode_me", { action: "status" }),
    ).toContain(agent)
  },
  240_000,
)

/*
 * The review before 1.6.9: OpenCode evaluates the plugin's file anew for every
 * folder, and only the first folder of a process knew the server's
 * "superseded" for what it is. Any other folder that was open in two OpenCodes
 * of the same user went from the one to the other every few seconds, its
 * turns taken for cut.
 */
test("a folder that is open in two OpenCodes stays with the one that opened it last", async () => {
  const both = "/home/dev/both"
  const holder = async (directory = both): Promise<number | undefined> =>
    (await admin("GET", "/v1/hosts")).hosts.find(
      (h: any) => h.machine === node && h.directory === directory && h.online,
    )?.process_pid
  // one folder after the other: the first makes the process's line
  const opens = async (on: OpenCode, directory: string, other?: number) => {
    await sh(`mkdir -p ${directory}`)
    await on.loadLocation(directory)
    return until(
      async () => {
        const pid = await holder(directory)
        return pid && pid !== other ? pid : undefined
      },
      { timeoutMs: 30_000, intervalMs: 100, what: `${directory} to be online` },
    )
  }
  const own = new OpenCode(node)
  await opens(own, "/home/dev/one-first")
  const first = await opens(own, both)

  const twin = new OpenCode(node, `http://${node}:${TWIN}`)
  const started = await docker([
    "exec",
    "-d",
    containerName(node),
    "sh",
    "-c",
    `cd /tmp && exec opencode serve --hostname 0.0.0.0 --port ${TWIN} ` +
      ">/tmp/many/twin.log 2>&1",
  ])
  expect(started.code).toBe(0)
  await until(() => twin.info().catch(() => undefined), {
    timeoutMs: 60_000,
    what: "the twin of the first OpenCode",
  })
  await opens(twin, "/home/dev/two-first")
  const last = await opens(twin, both, first)
  const seen: (number | undefined)[] = []
  for (let i = 0; i < 60; i++) {
    seen.push(await holder())
    await Bun.sleep(250)
  }
  expect([...new Set(seen)]).toEqual([last])
}, 180_000)
