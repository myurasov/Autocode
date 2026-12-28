/*
 * The web UI in a real browser against a real server: sign-in, the Hosts,
 * Agents, Inbox, Messages, Locks and Wakes pages (Pause and Resume, an answer,
 * a message sent, a hold released, a wake set, fired and cancelled), History,
 * the Graph tab's drawing (1.4.0, at the end), a settings change, refused
 * tokens, and the layout (the pages fit their frame, the frame's padding, the
 * header's items are centered, the main text is 15 px, a page's first item has
 * no top margin, buttons are as tall as text fields, headings are in Title
 * Case, "Updated" in the footer, an action's result in the toolbar, the forms
 * full width and collapsed, the table cells' padding).
 */
import {
  type APIRequestContext,
  type Dialog,
  expect,
  type Locator,
  type Page,
  request,
  test,
} from "@playwright/test"

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const base = process.env.BASE_URL ?? "http://127.0.0.1:4848"
const admin = env("ADMIN_TOKEN")
const consumer = env("CONSUMER_TOKEN")
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
let sessionToken = ""
let longToken = ""

// An agent with values as long as real ones, for the layout checks.
const LONG = {
  host: "layout:host:1",
  session: "ses_e7d5a9981ffeMI0at2ZTpikxTp",
  agent: "live:laptop:glm-5.3:20261028T1314",
  directory: "/Users/someone/work/projects/autocode/source/__out/live/project",
}

/*
 * The fixture, without OpenCode: a host says hello, gets a token for one of its
 * sessions, and that session registers smoke:agent; a second host does the same
 * for the long agent. Each agent sets a wake and sends the owner a message (for
 * the Wakes, Messages and Inbox pages). agent.min_interval goes back to its
 * default, so every run starts the same way.
 */
test.beforeAll(async () => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const hello = await api.post("/v1/hosts/smoke:host:1/hello", {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        machine: "smoke",
        directory: "/work",
        process: { pid: 4242, kind: "service" },
        shell_values: true,
      },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    const issued = await api.post(
      "/v1/hosts/smoke:host:1/sessions/ses_smoke1/token",
      {
        headers: bearer(consumer),
        data: {},
      },
    )
    expect(issued.ok(), await issued.text()).toBe(true)
    sessionToken = (await issued.json()).token
    const registered = await api.post("/v1/agents", {
      headers: bearer(sessionToken),
      data: { id: "smoke:agent", description: "made by the smoke test" },
    })
    expect([200, 201], await registered.text()).toContain(registered.status())
    const longHello = await api.post(`/v1/hosts/${LONG.host}/hello`, {
      headers: bearer(consumer),
      data: {
        instance: "i2",
        machine: "laptop",
        directory: LONG.directory,
        sessions: [LONG.session],
        process: { pid: 31337, kind: "serve" },
        shell_values: false,
      },
    })
    expect(longHello.ok(), await longHello.text()).toBe(true)
    const longIssued = await api.post(
      `/v1/hosts/${LONG.host}/sessions/${LONG.session}/token`,
      { headers: bearer(consumer), data: {} },
    )
    expect(longIssued.ok(), await longIssued.text()).toBe(true)
    longToken = (await longIssued.json()).token
    const longRegistered = await api.post("/v1/agents", {
      headers: bearer(longToken),
      data: { id: LONG.agent, description: "live check of tier 0a" },
    })
    expect([200, 201], await longRegistered.text()).toContain(
      longRegistered.status(),
    )
    const wakes = [
      {
        token: sessionToken,
        name: "smoke-check",
        data: { text: "Check the smoke.", trigger: "every 30m" },
      },
      {
        token: longToken,
        name: "layout-check-of-a-long-wake-name",
        data: {
          text:
            "Look at the layout of every page of the web UI and report " +
            "what does not fit.\nThen go on.",
          trigger: 'cron "0 9 * * 1-5"',
          check: `test -f ${LONG.directory}/go-on-with-the-layout-check`,
        },
      },
    ]
    for (const w of wakes) {
      const set = await api.put(`/v1/me/wakes/${w.name}`, {
        headers: bearer(w.token),
        data: w.data,
      })
      expect(set.ok(), await set.text()).toBe(true)
    }
    const notes = [
      { token: sessionToken, subject: "Smoke" },
      {
        token: longToken,
        subject: "A long subject line from the layout check of the web UI",
      },
    ]
    for (const n of notes) {
      const sent = await api.post("/v1/messages", {
        headers: bearer(n.token),
        data: {
          to: "owner",
          subject: n.subject,
          text: "Hello from the smoke test.\nA second line.",
        },
      })
      expect(sent.status(), await sent.text()).toBe(201)
    }
    const reset = await api.patch("/v1/settings", {
      headers: bearer(admin),
      data: { server: { "agent.min_interval": null } },
    })
    expect(reset.ok(), await reset.text()).toBe(true)
    await makeLocks(api)
    await setJob(api, "smoke-report", {
      description: "Reports on the smoke test",
      trigger: "every 24h",
    })
  } finally {
    await api.dispose()
  }
})

/*
 * A job on the fixture's host (tier 0f), set through the API: a model that
 * never runs here (the fixture's host has no plugin, so a run stays starting
 * until it fails), a prompt and a trigger.
 */
async function setJob(
  api: APIRequestContext,
  name: string,
  change: Record<string, unknown> = {},
) {
  const res = await api.put(`/v1/jobs/${name}`, {
    headers: bearer(admin),
    data: {
      host: "smoke:host:1",
      model: "test/model",
      prompt: "Report on the smoke test.",
      trigger: "fire-only",
      ...change,
    },
  })
  expect(res.ok(), await res.text()).toBe(true)
}

async function deleteJob(api: APIRequestContext, name: string) {
  await api.delete(`/v1/jobs/${name}`, { headers: bearer(admin) })
}

// An agent's acquire of a lock (queued when it is taken).
async function acquire(
  api: APIRequestContext,
  token: string,
  name: string,
  data: { ttl: string; max?: number },
) {
  const res = await api.post(`/v1/locks/${name}/acquire`, {
    headers: bearer(token),
    data,
  })
  expect(res.ok(), await res.text()).toBe(true)
  return res.json()
}

/*
 * The fixture's locks (tier 0c): a mutex gpu-0 that smoke:agent holds and the
 * long agent waits for, and a semaphore gpu-pool of 2 places that both hold.
 * Acquiring again renews a hold or keeps a place, so this can run again.
 */
async function makeLocks(api: APIRequestContext) {
  await acquire(api, sessionToken, "gpu-0", { ttl: "1h" })
  await acquire(api, longToken, "gpu-0", { ttl: "1h" })
  await acquire(api, sessionToken, "gpu-pool", { ttl: "2h", max: 2 })
  await acquire(api, longToken, "gpu-pool", { ttl: "2h", max: 2 })
}

async function signIn(page: Page, token: string) {
  await page.goto("/")
  await page.getByLabel("Token").fill(token)
  await page.getByRole("button", { name: "Sign In", exact: true }).click()
  await expect(page.getByRole("link", { name: "Agents" })).toBeVisible()
}

// A tab's page once its data is in: its "Loading..." row, which a check could
// catch as it goes, is gone.
const LOADED: Record<string, string> = {
  Hosts: "table.hosts tr[data-host]",
  Agents: "table.agents tr[data-agent]",
  // a drawing, no table: its circles
  Graph: "svg.graph-drawing g.node",
  Inbox: "table.inbox tr[data-item]",
  Messages: "table.messages tr[data-message]",
  Locks: "table.locks tr[data-lock]",
  Wakes: "table.wakes tr[data-wake]",
  Jobs: "table.jobs tr[data-job]",
  Costs: "table.costs tr[data-agent]",
  History: "table.history tr[data-entry]",
  Settings: "table.settings tr[data-key]",
  Help: "article h2",
}
const TABS = Object.keys(LOADED)
// The tabs with a table: all but Graph, which is a drawing (1.4.0).
const TABLE_TABS = TABS.filter((tab) => tab !== "Graph")
// The tab itself: Help's contents link to sections with the same names.
async function openTab(page: Page, tab: string) {
  await page.getByRole("link", { name: tab, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${tab.toLowerCase()}$`))
  // the fixture's hosts go offline between their polls: show them all
  if (tab === "Hosts") {
    const offline = page.getByRole("checkbox", { name: "Offline" })
    if (!(await offline.isChecked())) await offline.check()
  }
  // the fixture's messages are read soon after they are sent: show them all
  // (the Processed box is off by default: the owner, 2026-11-09, -10)
  if (tab === "Messages") {
    const read = page.locator(".toolbar #show-processed")
    if (!(await read.isChecked())) await read.check()
  }
  await expect(page.locator(`#frame ${LOADED[tab]}`).first()).toBeVisible()
}

// The version that the header shows, as the server says it. (Not written out
// here: it was forgotten at a release, 1.6.8.)
async function shownVersion() {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const { version } = await (await api.get("/v1/info")).json()
  await api.dispose()
  expect(version).toMatch(/^\d+\.\d+\.\d+-(dev|build\d+)$/)
  return `v${version}`
}

test("admin: Agents shows smoke:agent under machine smoke, Hosts its host", async ({
  page,
}) => {
  await signIn(page, admin)
  await expect(page.locator("header h1")).toHaveText(
    `Autocode ${await shownVersion()}`,
  )
  await expect(page.locator("header .who")).toHaveText("admin")
  await expect(page.locator("nav a")).toHaveText([
    "Hosts",
    "Agents",
    // the third (1.4.0; the owner, 2026-12-05: "make Graph tab third (after
    // agents)")
    "Graph",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "Costs",
    "History",
    "Settings",
    "Help",
  ])
  const machine = page.locator('table.agents tbody[data-machine="smoke"]')
  await expect(machine.locator("tr.group")).toHaveText("smoke")
  const agent = machine.locator('tr[data-agent="smoke:agent"]')
  await expect(agent.locator("td.desc")).toHaveText("made by the smoke test")
  await expect(agent.getByRole("button", { name: "Unregister" })).toBeVisible()
  // How long ago the page loaded, counting up every second, in the footer.
  const updated = page.locator("#frame footer")
  await expect(updated).toHaveText(/^Updated \d+s ago\.$/)
  await expect(updated).toHaveText(/^Updated [1-9]\d*s ago\.$/)
  await openTab(page, "Hosts")
  await expect(page.locator("#frame .toolbar .muted")).toHaveText(
    "One per OpenCode server folder that the Autocode plugin connects from.",
  )
  await expect(updated).toHaveText(/^Updated \d+s ago\.$/)
  // Hosts by machine, as on Agents; the column is Status, not Online.
  await expect(page.locator("table.hosts thead th")).toHaveText([
    "ID",
    "Folder",
    "Status",
    "Process",
    "OpenCode",
    "Plugin",
    "Last Seen",
  ])
  const hostMachine = page.locator('table.hosts tbody[data-machine="smoke"]')
  await expect(hostMachine.locator("tr.group")).toHaveText("smoke")
  const host = hostMachine.locator('tr[data-host="smoke:host:1"]')
  await expect(host.locator("td.folder")).toHaveText("/work")
  await expect(host.locator("td.process")).toHaveText("bg service (4242)")
  // Shell values are no column of their own: a host whose shells get none
  // says so in its Process cell.
  await expect(page.locator("table.hosts td.shell")).toHaveCount(0)
  const long = page.locator(`table.hosts tr[data-host="${LONG.host}"]`)
  await expect(long.locator("td.process")).toContainText(
    "opencode serve (31337)",
  )
  await expect(long.locator("td.process .no-shell")).toHaveText(
    "no shell values",
  )
  await expect(long.locator("td.process .no-shell")).toHaveAttribute(
    "title",
    /local API/,
  )
})

/*
 * 1.3.2 (the owner, 2026-11-30: "implement now web ui auto-refresh when new
 * autocode version is available, so that i dont have to press page reload
 * in that case and dont forget to do so"). The server writes its version
 * into the page; the page asks the server's version every 10 seconds, and
 * at once when its tab comes to the front or goes to the back; when the
 * server runs another version the page reloads itself. Here the server's
 * answer is put in the browser's way, and the tab "moves" so that no test
 * waits 10 seconds.
 */
const NEXT_VERSION = "9.9.9-build999"

async function serverSays(page: Page, version: string) {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const info = await (await api.get("/v1/info")).json()
  await api.dispose()
  await page.route("**/v1/info", (route) =>
    route.fulfill({ json: { ...info, version } }),
  )
  return info.version as string
}
// The tab comes to the front: the page asks the server's version at once.
// (Its own check every 10 seconds may have reloaded the page a moment
// before: then there is nothing left to move.)
const tabMoves = (page: Page) =>
  page
    .evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
    .catch(() => {})
// A mark that a reload wipes.
const mark = (page: Page) =>
  page.evaluate(() => {
    ;(window as any).__sameLoad = true
  })
const marked = (page: Page) =>
  page.evaluate(() => (window as any).__sameLoad === true)

test("upgrade: the page says its version, and reloads itself when the server runs another, once", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Locks")
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const own = (await (await api.get("/v1/info")).json()).version as string
  await api.dispose()
  // the page's own version: in its head, and in the header
  await expect(page.locator('meta[name="autocode-version"]')).toHaveAttribute(
    "content",
    own,
  )
  await expect(page.locator("header.top h1 small.server")).toHaveText(`v${own}`)
  await expect(page.locator("p.upgrade")).toHaveCount(0)
  // the server and the page agree: the tab moves, nothing happens
  await mark(page)
  await tabMoves(page)
  await page.waitForTimeout(500)
  expect(await marked(page)).toBe(true)
  // the server runs another version: the page reloads itself
  await serverSays(page, NEXT_VERSION)
  await Promise.all([page.waitForEvent("load"), tabMoves(page)])
  expect(await marked(page)).toBe(false)
  // the same page, still signed in
  await expect(page).toHaveURL(/\/locks$/)
  await expect(page.getByRole("link", { name: "Agents" })).toBeVisible()
  await expect(page.locator("table.locks")).toBeVisible()
  // The reload changed nothing here (the server's answer is still in the
  // way): the page does not reload again by itself, and says both versions.
  const line = page.locator("p.upgrade")
  await expect(line).toHaveText(
    `The server runs v${NEXT_VERSION}; this page is v${own}. Reload Now`,
  )
  await mark(page)
  await tabMoves(page)
  await page.waitForTimeout(1000)
  expect(await marked(page)).toBe(true)
  // the line fits its window
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  // page and server agree again: the line goes, and the tab's note
  // (a check that was under way lets this one pass: the next comes within
  // 10 seconds)
  await page.unroute("**/v1/info")
  await tabMoves(page)
  await expect(line).toHaveCount(0, { timeout: 20_000 })
  expect(
    await page.evaluate(() => sessionStorage.getItem("autocode.reloaded")),
  ).toBeNull()
  expect(await marked(page)).toBe(true)
})

test("upgrade: the page waits while a text is not sent, says so, and reloads once it is cleared; Reload Now", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Messages")
  await page.locator("details.panel summary").first().click()
  // a single-line field of the form, and its text box (the review before
  // 1.3.2: a single-line text was lost once the cursor moved on)
  const subject = page.locator("#send-subject")
  const text = page.locator("#send-text")
  await subject.fill("Fold split")
  await text.fill("Use the v3 split, and")
  // the cursor is elsewhere: in the form's recipient, which no send empties
  await page.locator("#send-to").fill("smoke:agent")
  const own = await serverSays(page, NEXT_VERSION)
  await mark(page)
  await tabMoves(page)
  const line = page.locator("p.upgrade")
  await expect(line).toHaveText(
    `v${NEXT_VERSION} is installed. The page reloads once your text is ` +
      "sent or cleared. Reload Now",
  )
  // under the header, above the tabs
  expect(
    await line.evaluate(
      (p) =>
        p.previousElementSibling?.matches("header.top") &&
        p.nextElementSibling?.matches("nav"),
    ),
  ).toBe(true)
  await expect(page.locator("header.top h1 small.server")).toHaveText(`v${own}`)
  // the line fits the window at 600 px and at 1280. At 600 the table of
  // messages is wider than the frame and scrolls inside it, never the
  // window: its columns of text keep a minimum width (1.4.0; the owner,
  // 2026-12-05: "so Check col doesnt end up being tall and skinny")
  for (const width of [600, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const over = await overflow(page)
    expect(over.page, `${width}`).toBe(0)
    if (width === 1280) expect(over.frame, `${width}`).toBe(0)
    const box = (await line.boundingBox())!
    expect(box.x, `${width}`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `${width}`).toBeLessThanOrEqual(width)
  }
  // the text box emptied: the subject alone still holds the reload back
  await text.fill("")
  await tabMoves(page)
  await page.waitForTimeout(700)
  expect(await marked(page)).toBe(true)
  await expect(subject).toHaveValue("Fold split")
  await expect(line).toBeVisible()
  // the subject cleared too: the page reloads at its next look, though
  // the recipient still holds text
  await Promise.all([
    page.waitForEvent("load"),
    subject.fill("").then(() => tabMoves(page)),
  ])
  expect(await marked(page)).toBe(false)
  await expect(page).toHaveURL(/\/messages$/)
  // by hand it reloads whenever asked
  await mark(page)
  await Promise.all([
    page.waitForEvent("load"),
    page
      .locator("p.upgrade")
      .getByRole("button", { name: "Reload Now" })
      .click(),
  ])
  expect(await marked(page)).toBe(false)
  await expect(page.getByRole("link", { name: "Agents" })).toBeVisible()
})

test("admin: Settings shows agent.min_interval 1m and saves 2m", async ({
  page,
}) => {
  await signIn(page, admin)
  await page.getByRole("link", { name: "Settings" }).click()
  // 1.3.0 (the owner, 2026-11-29: "separate settings into groups - for the
  // server and for agents"): two tables, the agents' under their topics
  await expect(page.locator("h2").nth(0)).toHaveText("Server Settings")
  await expect(page.locator("h2").nth(1)).toHaveText("Agent Settings")
  for (const group of ["server", "agent"])
    await expect(
      page.locator(`table.settings[data-group="${group}"] thead th`),
    ).toHaveText(["Setting", "Value", "From", "Description"])
  await expect(
    page.locator('table.settings[data-group="agent"] tr.topic th'),
  ).toHaveText([
    "Delivery",
    "Asks",
    "Wakes and Jobs",
    "Session",
    "Costs",
    "Retries",
    // 1.5.0 (the owner, 2026-12-12)
    "Model Fallback",
  ])
  await expect(
    page.locator('table.settings[data-group="server"] tr.topic'),
  ).toHaveCount(0)
  const groupOf = (key: string) =>
    page
      .locator(`table.settings tr[data-key="${key}"]`)
      .locator("xpath=ancestor::table")
      .getAttribute("data-group")
  expect(await groupOf("server.active_threshold")).toBe("server")
  expect(await groupOf("server.timezone")).toBe("server")
  expect(await groupOf("agent.daily_usd")).toBe("agent")
  await expect(
    page
      .locator('table.settings tr[data-key="server.active_threshold"]')
      .getByLabel("Value of server.active_threshold"),
  ).toHaveValue("3h")
  const row = page.locator('table.settings tr[data-key="agent.min_interval"]')
  const value = row
    .locator("td.value")
    .getByLabel("Value of agent.min_interval")
  await expect(value).toHaveValue("1m")
  await expect(row.locator("td.from")).toHaveText("built-in default")
  await value.fill("2m")
  await row.locator("td.value").getByRole("button", { name: "Save" }).click()
  // the page shows a setting's name without its group (the owner,
  // 2026-12-12)
  await expect(page.getByText("Saved min_interval.")).toBeVisible()
  await expect(value).toHaveValue("2m")
  await expect(row.locator("td.from")).toHaveText("set for all agents")
  await page.reload()
  await expect(value).toHaveValue("2m")
})

// After 1.4.4 (the owner, 2026-12-12: "on settings page i want sections to be
// collabsible"): a section's heading is a button with the group headings'
// chevron; it folds the section and opens it, by a click and by the keyboard,
// and a folded section stays folded after a reload.
test("Settings: a section folds and opens on its heading, by a click and by the keyboard, and stays folded after a reload", async ({
  page,
}) => {
  await signIn(page, admin)
  await page.getByRole("link", { name: "Settings" }).click()
  const heading = (name: string) =>
    page.locator("h2.fold-heading").getByRole("button", { name, exact: true })
  const rules = page.locator("table.rules")
  const agents = page.locator('table.settings[data-group="agent"]')
  await expect(page.locator("h2.fold-heading > button")).toHaveText([
    "Server Settings",
    "Agent Settings",
    // "Agent Rules" and "Per-Agent Overrides" by the owner's word of
    // 2026-12-12; Resolved for an Agent went to the Agents tab
    "Agent Rules",
    "Per-Agent Overrides",
    // 1.5.0 (the owner, 2026-12-12)
    "Model Fallback",
    "Linked Servers",
  ])
  await expect(heading("Agent Rules")).toHaveAttribute("aria-expanded", "true")
  await expect(rules).toBeVisible()
  // the heading looks as it did: its own size and weight, no button's frame
  const h2 = page.locator("h2.fold-heading").nth(2)
  for (const property of ["font-size", "font-weight", "color"])
    await expect(heading("Agent Rules")).toHaveCSS(
      property,
      await h2.evaluate(
        (h, p) => getComputedStyle(h).getPropertyValue(p),
        property,
      ),
    )
  await expect(h2).toHaveCSS("font-size", "16px")
  await expect(heading("Agent Rules")).toHaveCSS("border-top-width", "0px")
  await expect(heading("Agent Rules")).toHaveCSS("padding-left", "0px")
  await expect(heading("Agent Rules")).toHaveCSS("cursor", "pointer")
  // the chevron of the tables' groups, open
  const chevron = heading("Agent Rules").locator(".chevron")
  const groups = await page.evaluate(() => {
    const probe = document.createElement("table")
    probe.innerHTML =
      '<tbody><tr app-fold><th><span class="chevron"></span></th></tr></tbody>'
    document.body.append(probe)
    const css = getComputedStyle(probe.querySelector(".chevron")!)
    const look = [css.backgroundImage, css.width, css.height, css.marginRight]
    probe.remove()
    return look
  })
  expect(
    await chevron.evaluate((e) => {
      const css = getComputedStyle(e)
      return [css.backgroundImage, css.width, css.height, css.marginRight]
    }),
  ).toEqual(groups)
  await expect(chevron).toHaveCSS("transform", "none")
  // a click folds it: its heading stays, the other sections too
  await heading("Agent Rules").click()
  await expect(heading("Agent Rules")).toHaveAttribute("aria-expanded", "false")
  await expect(rules).toBeHidden()
  await expect(agents).toBeVisible()
  await expect(chevron).not.toHaveCSS("transform", "none")
  // a value typed, and its section folded
  const value = agents.getByLabel("Value of agent.max_tool_wait")
  await value.fill("7m")
  await heading("Agent Settings").click()
  await expect(agents).toBeHidden()
  await heading("Agent Settings").click()
  await expect(value).toHaveValue("7m")
  // after a reload the folded section is folded
  await page.reload()
  await expect(heading("Agent Rules")).toHaveAttribute("aria-expanded", "false")
  await expect(rules).toBeHidden()
  await expect(agents).toBeVisible()
  // by the keyboard: Enter and Space on the heading
  await heading("Agent Rules").focus()
  await page.keyboard.press("Enter")
  await expect(rules).toBeVisible()
  await expect(heading("Agent Rules")).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Space")
  await expect(rules).toBeHidden()
  await page.keyboard.press("Space")
  await expect(rules).toBeVisible()
  // nothing is left folded for the tests after this one
  expect(
    await page.evaluate(() => localStorage.getItem("autocode.fold.settings")),
  ).toBe("[]")
})

/*
 * 1.5.0 (the owner, 2026-12-12: "i want to implement the ability to auto
 * switch the model and/or provider after X retries", "instead of per-agent
 * fallback models list i want per-model (eg which model gets superseeded
 * with each one, and +1/+2/-1/-2 on effort"): the model fallback's table
 * on the Settings tab, against the server.
 */
test("Settings: Model Fallback adds a row, refuses a model as its own substitute in the server's words, takes a row that leads back, changes the row, marks its model down and up, and removes it; the heading says how many models are down, folded too", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const GW = "web-gw/opus-9"
  const SUB = "web-direct/opus-9"
  const table = async () =>
    (await (await api.get("/v1/fallbacks", { headers: bearer(admin) })).json())
      .fallbacks
  try {
    await signIn(page, admin)
    await page.getByRole("link", { name: "Settings" }).click()
    const section = page.locator("section.model-fallback")
    const heading = section.locator("h2.fold-heading > button")
    const model = section.getByLabel("Model", { exact: true })
    const substitute = section.getByLabel("Substitute", { exact: true })
    const shift = section.getByLabel("Effort", { exact: true })
    const effort = section.getByLabel("An agent without an effort gets")
    const add = section.getByRole("button", { name: "Add", exact: true })
    await expect(heading).toHaveText("Model Fallback")
    // it stands before the links to other servers
    expect(
      await section.evaluate(
        (e) => e.parentElement?.nextElementSibling?.tagName,
      ),
    ).toBe("APP-LINKED-SERVERS")
    await expect(section.locator("p.none")).toHaveText(
      "No model has a substitute: nothing changes for any agent.",
    )
    await expect(add).toBeDisabled()
    await model.fill(GW)
    await substitute.fill(SUB)
    await shift.selectOption("-1")
    await effort.selectOption("high")
    await add.click()
    await expect(section.locator("p.notice")).toHaveText(
      `${GW} has the substitute ${SUB}.`,
    )
    const row = section.locator(`table.fallback tr[data-model="${GW}"]`)
    await expect(row.locator("td.model")).toHaveText([GW, SUB])
    await expect(row.locator("td.shift")).toHaveText(
      "−1 without an effort: high",
    )
    await expect(row.locator("td.state")).toHaveText("Up")
    await expect(row.locator("td.count")).toHaveText("0")
    await expect(row.locator("td.actions button")).toHaveText([
      "Edit",
      "Mark Down",
      "Remove",
    ])
    expect(await table()).toMatchObject([
      { model: GW, substitute: SUB, shift: -1, effort: "high", down: null },
    ])
    // the form is empty again; the table's models are offered to pick from
    await expect(model).toHaveValue("")
    await expect(substitute).toHaveValue("")
    expect(
      await section
        .locator("datalist#fallback-models option")
        .evaluateAll((list) => list.map((o) => (o as HTMLOptionElement).value)),
    ).toEqual(expect.arrayContaining([GW, SUB]))
    // a model as its own substitute: the server's words, and what was
    // typed stays
    await model.fill(SUB)
    await substitute.fill(SUB)
    await add.click()
    await expect(section.locator("p.errmsg")).toHaveText(
      `${SUB} cannot be its own substitute`,
    )
    await expect(model).toHaveValue(SUB)
    await expect(substitute).toHaveValue(SUB)
    await expect(section.locator("table.fallback tbody tr")).toHaveCount(1)
    // 1.6.12: a row that leads back stands: the two cover each other
    await substitute.fill(GW)
    await add.click()
    await expect(section.locator("p.notice")).toHaveText(
      `${SUB} has the substitute ${GW}.`,
    )
    const other = section.locator(`table.fallback tr[data-model="${SUB}"]`)
    await expect(other.locator("td.model")).toHaveText([SUB, GW])
    page.once("dialog", (dialog) => void dialog.accept())
    await other.getByRole("button", { name: "Remove" }).click()
    await expect(section.locator("table.fallback tbody tr")).toHaveCount(1)
    // Edit: the model is fixed; Save
    await row.getByRole("button", { name: "Edit" }).click()
    await expect(model).toHaveValue(GW)
    await expect(model).not.toBeEditable()
    await expect(substitute).toHaveValue(SUB)
    await expect(shift).toHaveValue("-1")
    await expect(effort).toHaveValue("high")
    await shift.selectOption("2")
    await effort.selectOption("")
    await section.getByRole("button", { name: "Save", exact: true }).click()
    await expect(row.locator("td.shift")).toHaveText("+2")
    await expect(add).toBeVisible()
    expect(await table()).toMatchObject([{ model: GW, shift: 2, effort: null }])
    // Mark Down: the row's state, and beside the heading, in one color
    await row.getByRole("button", { name: "Mark Down" }).click()
    await expect(row.locator("td.state")).toHaveText(
      /^\s*Down since .+, marked by you\s*$/,
    )
    const note = heading.locator(".fold-note")
    await expect(note).toHaveText("1 model down")
    const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color)
    expect(await color(note)).toBe(await color(row.locator("td.state")))
    expect(await color(note)).not.toBe(await color(row.locator("td.count")))
    expect((await table())[0].down).toMatchObject({ by: "owner" })
    // folded, the heading still says it
    await heading.click()
    await expect(section.locator("table.fallback")).toBeHidden()
    await expect(note).toBeVisible()
    await heading.click()
    await expect(section.locator("table.fallback")).toBeVisible()
    await row.getByRole("button", { name: "Mark Up" }).click()
    await expect(row.locator("td.state")).toHaveText("Up")
    await expect(note).toHaveCount(0)
    // Remove asks first
    let asked = ""
    page.once("dialog", (dialog) => {
      asked = dialog.message()
      void dialog.accept()
    })
    await row.getByRole("button", { name: "Remove" }).click()
    await expect(section.locator("p.notice")).toHaveText(
      `${GW} has no substitute any more.`,
    )
    expect(asked).toBe(`Remove the substitute of ${GW}?`)
    await expect(section.locator("table.fallback")).toHaveCount(0)
    expect(await table()).toEqual([])

    /*
     * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", the model
     * fallback's refinements): Effort "always…" opens a field for the
     * effort's name, which every agent gets on the substitute; and a
     * substitute on a provider without Autocode's tools is set with the
     * server's warning, and its row says so.
     */
    const TOOLLESS = "cursor/opus-9"
    await model.fill(GW)
    await substitute.fill(TOOLLESS)
    await shift.selectOption("always")
    await expect(effort).toHaveCount(0)
    const always = section.getByLabel("Every agent gets the effort")
    await expect(add).toBeDisabled()
    await always.fill("think-hi")
    await add.click()
    await expect(section.locator("p.notice")).toHaveText(
      `${GW} has the substitute ${TOOLLESS}.`,
    )
    await expect(section.locator("p.warning")).toHaveText(
      `${TOOLLESS} is on the provider cursor, where a session has none ` +
        "of Autocode's tools: an agent that goes on with it still gets " +
        "Autocode's prompts, but cannot answer a message, write to you, " +
        "set a wake, take a lock or ask for an approval.",
    )
    await expect(row.locator("td.shift")).toHaveText("always think-hi")
    await expect(row.locator("td.model .toolless")).toHaveText(
      "no Autocode tools",
    )
    // the mark is in the warning color, under the model
    const warnColor = await page.evaluate(() => {
      const probe = document.createElement("span")
      probe.style.color = "var(--warn)"
      document.body.append(probe)
      const color = getComputedStyle(probe).color
      probe.remove()
      return color
    })
    await expect(row.locator("td.model .toolless")).toHaveCSS(
      "color",
      warnColor,
    )
    await expect(section.locator("p.warning")).toHaveCSS("color", warnColor)
    expect(await table()).toMatchObject([
      { model: GW, substitute: TOOLLESS, always: "think-hi", toolless: true },
    ])
    await expect(shift).toHaveValue("0")
    await expect(effort).toHaveCount(1)
  } finally {
    // nothing is left for the tests after this one
    await api.post("/v1/fallbacks", {
      headers: bearer(admin),
      data: { model: GW, remove: true },
    })
    await page
      .evaluate(() => localStorage.removeItem("autocode.fold.settings"))
      .catch(() => {})
    await api.dispose()
  }
})

// What the server says of an agent that the fallback moved is played here:
// the move itself is the API tests' (tests/api/fallback.test.ts).
test("Agents: an agent that the model fallback has on a substitute says its own model under its model, in the warning color, and since when in the tooltip", async ({
  page,
}) => {
  const HOME = "web-gw/opus-9"
  await page.route(/\/v1\/agents(\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    for (const a of body.agents ?? [])
      if (a.id === "smoke:agent")
        Object.assign(a, {
          model: "web-direct/opus-9",
          effort: "high",
          home_model: HOME,
          home_effort: "xhigh",
          away_since: "2026-12-12T20:02:00.000Z",
        })
    await route.fulfill({ response, json: body })
  })
  await signIn(page, admin)
  await openTab(page, "Agents")
  const cell = page.locator('tr[data-agent="smoke:agent"] td.model')
  const away = cell.locator(".away")
  await expect(away).toHaveText(`away from ${HOME}@xhigh`)
  await expect(cell.locator("app-model")).toHaveText("web-direct/opus-9@high")
  // on a line of its own under the model, in the warning color
  const [model, line] = await Promise.all([
    cell.locator("app-model").boundingBox(),
    away.boundingBox(),
  ])
  expect(line!.y).toBeGreaterThanOrEqual(model!.y + model!.height - 1)
  const warn = await page.evaluate(() => {
    const probe = document.createElement("span")
    probe.style.color = "var(--warn)"
    document.body.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  await expect(away).toHaveCSS("color", warn)
  await expect(cell).toHaveAttribute(
    "title",
    /^Its own model is web-gw\/opus-9@xhigh: it runs on a substitute since .+, and goes back between turns once its own model works again \(Model Fallback on the Settings tab\)\nClick to set the model and effort$/,
  )
})

/*
 * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The same work would
 * stop a compaction threshold from being set above a model's real
 * window."). With nothing learned the Settings tab has no Model Windows
 * section. A refusal that states the maximum teaches the model's window:
 * the section shows it with its cap, before Model Fallback; the Agents
 * tab says what OpenCode said and that the session is compacted; Forget
 * forgets the window.
 */
test("Settings: Model Windows shows a model's window as it was learned from a refusal, and Forget forgets it", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const agent = "smoke:window"
  const session = "ses_smoke_window"
  const MODEL = "web-gw/window-9"
  const events = (list: unknown[]) =>
    api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: { instance: "i1", events: list },
    })
  try {
    await signIn(page, admin)
    await page.getByRole("link", { name: "Settings" }).click()
    const section = page.locator("section.model-windows")
    await expect(page.locator("section.model-fallback")).toHaveCount(1)
    await expect(section).toHaveCount(0)

    const issued = await api.post(
      `/v1/hosts/smoke:host:1/sessions/${session}/token`,
      { headers: bearer(consumer), data: {} },
    )
    expect(issued.ok(), await issued.text()).toBe(true)
    const registered = await api.post("/v1/agents", {
      headers: bearer((await issued.json()).token),
      data: { id: agent, description: "its model refuses a context" },
    })
    expect([200, 201], await registered.text()).toContain(registered.status())
    // a turn on the model that the provider refuses, with the maximum in
    // its words (no step: this agent leaves no spend behind)
    const sent = await events([
      { type: "turn.started", session, model: MODEL },
      {
        type: "turn.ended",
        session,
        outcome: "failed",
        error: "provider.invalid-request",
        error_message:
          "This model's maximum context length is 400000 tokens. " +
          "However, your messages resulted in 412345 tokens.",
      },
    ])
    expect(sent.ok(), await sent.text()).toBe(true)

    await page.reload()
    await expect(section.locator("h2.fold-heading > button")).toHaveText(
      "Model Windows",
    )
    // it stands before the model fallback's table
    expect(
      await section.evaluate(
        (e) => e.parentElement?.nextElementSibling?.tagName,
      ),
    ).toBe("APP-MODEL-FALLBACK")
    const row = section.locator(`tr[data-model="${MODEL}"]`)
    await expect(row.locator("td")).toHaveText([
      MODEL,
      "400,000",
      "360,000",
      /^from a refusal's text, \d\d-[A-Z][a-z]{2}-\d\d /,
      "0",
      "1",
      "Forget",
    ])
    // what OpenCode said stands under the error's type (1.6.0), and the
    // recovery is the compaction of a context that is too long
    await openTab(page, "Agents")
    await expect(
      page.locator(
        `table.agents tr[data-agent="${agent}"] td.status .retry-state`,
      ),
    ).toHaveText("too long: compacting")
    await expect(
      page.locator(
        `table.agents tr[data-agent="${agent}"] td.status .error-message`,
      ),
    ).toHaveText(/^This model's maximum context length is 400000 tokens\./)

    await page.getByRole("link", { name: "Settings" }).click()
    page.once("dialog", (dialog) => dialog.accept())
    await row.getByRole("button", { name: `Forget ${MODEL}` }).click()
    await expect(section).toHaveCount(0)
    const left = await (
      await api.get("/v1/windows", { headers: bearer(admin) })
    ).json()
    expect(left.windows).toEqual([])
  } finally {
    await api.post("/v1/windows", {
      headers: bearer(admin),
      data: { model: MODEL, clear: true },
    })
    await api.delete(`/v1/agents/${agent}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

// The owner, 2026-12-12, after the mock of the Settings tab: "rename agents
// own values to Per-Agent Overrides", "rename rules to Agent Rules", "omit
// server. and agent. prefixes in setting valuye on settings page in web ui".
test("Settings: a setting's name shows without its group, in the tables, a rule and an override; the whole name is its tooltip", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const change = (data: unknown) =>
    api.patch("/v1/settings", { headers: bearer(admin), data })
  const before = await (
    await api.get("/v1/settings", { headers: bearer(admin) })
  ).json()
  try {
    expect(
      (
        await change({
          rules: [
            ...before.rules,
            { match: "names:*", settings: { "agent.check_output": 1500 } },
          ],
          agents: { "names:one": { "agent.cap_warn": "80%" } },
        })
      ).ok(),
    ).toBe(true)
    await signIn(page, admin)
    await openTab(page, "Settings")
    // the two tables
    const key = (name: string) =>
      page.locator(`table.settings tr[data-key="${name}"] td.key`)
    await expect(key("server.timezone")).toHaveText("timezone")
    await expect(key("server.timezone")).toHaveAttribute(
      "title",
      "server.timezone",
    )
    await expect(key("agent.min_interval")).toHaveText("min_interval")
    await expect(key("agent.min_interval")).toHaveAttribute(
      "title",
      "agent.min_interval",
    )
    expect(
      (await page.locator("table.settings td.key").allTextContents()).filter(
        (name) => /^\s*(server|agent)\./.test(name),
      ),
    ).toEqual([])
    // a rule
    const rule = page.locator("table.rules tr", { hasText: "names:*" })
    await expect(rule.locator(".pair")).toHaveText("check_output = 1500")
    await expect(rule.locator(".pair code")).toHaveAttribute(
      "title",
      "agent.check_output",
    )
    await rule.getByRole("button", { name: "Edit", exact: true }).click()
    const listed = page.locator('.editor select[aria-label="Setting 1"]')
    await expect(listed).toHaveValue("agent.check_output")
    await expect(listed.locator("option:checked")).toHaveText("check_output")
    await page
      .locator(".editor")
      .getByRole("button", { name: "Cancel", exact: true })
      .click()
    // an override
    const own = page.locator(
      'table.agent-values tr[data-agent="names:one"][data-key="agent.cap_warn"]',
    )
    await expect(own.locator("td.key")).toHaveText("cap_warn")
    await expect(own.locator("td.key")).toHaveAttribute(
      "title",
      "agent.cap_warn",
    )
    expect(
      (await page.locator("#agent-value-key option").allTextContents()).filter(
        (name) => name.trim().startsWith("agent."),
      ),
    ).toEqual([])
    await expect(page.locator("#agent-value-key")).toHaveValue(/^agent\./)
    // no lookup of an agent here any more
    await expect(page.locator("#resolve-agent")).toHaveCount(0)
    await expect(page.getByText("Resolved for an Agent")).toHaveCount(0)
  } finally {
    await change({
      rules: before.rules,
      agents: { "names:one": { "agent.cap_warn": null } },
    })
    await api.dispose()
  }
})

// The owner, 2026-12-12: "move resolve per agent to be a button in agents
// tab (in last col after unregister - Settings)".
test("Agents: Settings, the last button of an agent's row, shows the settings as the agent gets them under its row, and reads them again with the page", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const own = (value: unknown) =>
    api.patch("/v1/settings", {
      headers: bearer(admin),
      data: { agents: { "smoke:agent": { "agent.check_output": value } } },
    })
  try {
    await page.setViewportSize({ width: 1280, height: 900 })
    await signIn(page, admin)
    const row = page.locator('table.agents tr[data-agent="smoke:agent"]')
    await expect(row.locator("td.actions button").last()).toHaveText("Settings")
    const button = row.getByRole("button", { name: "Settings", exact: true })
    await expect(button).toHaveAttribute("aria-expanded", "false")
    const wide = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
    const widthBefore = await wide()
    await button.click()
    await expect(button).toHaveAttribute("aria-expanded", "true")
    const opened = page.locator(
      'table.agents tr.agent-settings[data-settings="smoke:agent"]',
    )
    const table = opened.locator("table.resolved")
    await expect(table.locator("thead th")).toHaveText([
      "Setting",
      "Value",
      "From",
    ])
    // every setting of the agents, by its name without the group; none of
    // the server's
    const keys = Object.keys(
      (await (await api.get("/v1/settings", { headers: bearer(admin) })).json())
        .schema,
    )
    await expect(table.locator("tbody td.key")).toHaveText(
      keys
        .filter((key) => key.startsWith("agent."))
        .map((key) => key.slice("agent.".length)),
    )
    const output = table.locator('tr[data-key="agent.check_output"]')
    await expect(output.locator("td.key")).toHaveAttribute(
      "title",
      "agent.check_output",
    )
    await expect(output.locator("td.from")).not.toHaveText(
      "a per-agent override",
    )
    // it does not make the page wider
    expect(await wide()).toBeLessThanOrEqual(widthBefore)
    // an override set meanwhile shows with the page's next refresh (10 s),
    // without a click
    expect((await own(1234)).ok()).toBe(true)
    await expect(output.locator("td.value")).toHaveText("1234", {
      timeout: 20_000,
    })
    await expect(output.locator("td.from")).toHaveText("a per-agent override")
    // a second click closes it
    await button.click()
    await expect(opened).toHaveCount(0)
    await expect(button).toHaveAttribute("aria-expanded", "false")
    // by the keyboard: Enter opens, Escape closes
    await button.focus()
    await page.keyboard.press("Enter")
    await expect(opened).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(opened).toHaveCount(0)
  } finally {
    await own(null)
    await api.dispose()
  }
})

test("admin: Inbox, Messages and Wakes show the fixture's rows", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Inbox")
  await expect(page.locator("table.inbox thead th")).toHaveText([
    "Time",
    "Kind",
    "Agent",
    "Sent To",
    "Item",
    "",
  ])
  const item = page
    .locator("table.inbox tr[data-item]", {
      hasText: 'Message from smoke:agent: "Smoke"',
    })
    .first()
  await expect(item.locator("td.kind")).toHaveText("Message")
  await expect(item.locator("td.agent")).toHaveText("smoke:agent")
  await expect(item.locator("td.sent-to")).toHaveText("owner")
  const body = item.locator(".body")
  await expect(body).toContainText("A second line.")
  // its lines kept: markdown makes each a <br> (the owner, 2026-11-09)
  await expect(body.locator("p br")).toHaveCount(1)
  // a message as markdown in the page's own font (the owner, 2026-11-09)
  const font = await body.evaluate((e) => [
    e.tagName,
    getComputedStyle(e).fontFamily,
    getComputedStyle(document.body).fontFamily,
    getComputedStyle(e).fontSize,
  ])
  expect(font[0]).toBe("APP-MARKDOWN")
  expect(font[1]).toBe(font[2])
  expect(font[3]).toBe("15px")
  await expect(item.getByRole("button", { name: "Close" })).toBeVisible()

  await openTab(page, "Messages")
  await expect(page.locator("table.messages thead th")).toHaveText([
    "ID",
    "Time",
    "From",
    "To",
    "Subject",
    "Text",
    "Size",
    "State",
  ])
  const message = page
    .locator("table.messages tr[data-message]")
    .filter({ has: page.locator("td.subject", { hasText: /^Smoke$/ }) })
    .first()
  // A short text is shown whole, its lines kept, as markdown in the page's
  // font.
  await expect(message.locator("td.text app-markdown p br")).toHaveCount(1)
  expect(await message.locator("td.text").innerText()).toBe(
    "Hello from the smoke test.\nA second line.",
  )
  expect(
    await message
      .locator("td.text app-markdown")
      .evaluate(
        (e) =>
          getComputedStyle(e).fontFamily ===
          getComputedStyle(document.body).fontFamily,
      ),
  ).toBe(true)
  await expect(message.locator("td.text .more")).toHaveCount(0)
  await expect(message.locator("td.sender")).toHaveText("smoke:agent")
  await expect(message.locator("td.recipient")).toHaveText("owner")
  // read once the owner closes or answers it (the owner, 2026-11-09)
  await expect(message.locator("td.state")).toHaveText(
    /^(queued|read \(inbox\))$/,
  )

  await openTab(page, "Wakes")
  await expect(page.locator("table.wakes thead th")).toHaveText([
    "Name",
    "Trigger",
    "Next",
    "Text",
    "Check",
    "Last 7 Days",
    "Set By",
    "Last Set",
    "Last Fired",
    "",
  ])
  const group = page.locator('table.wakes tbody[data-agent="smoke:agent"]')
  await expect(group.locator("tr.group")).toHaveText("smoke:agent")
  const wake = group.locator('tr[data-wake="smoke-check"]')
  await expect(wake.locator("td.trigger")).toHaveText("every 30m")
  await expect(wake.locator("td.text")).toHaveText("Check the smoke.")
  await expect(wake.locator("td.by")).toHaveText("smoke:agent")
  await expect(wake.locator("td.set")).toHaveAttribute(
    "title",
    /^\d{4}-\d\d-\d\dT/,
  )
  await expect(wake.locator("td.check")).toHaveText("—")
})

test("admin: Pause and Resume an agent, then Stop All and Resume All", async ({
  page,
}) => {
  await signIn(page, admin)
  const notice = page.locator(".toolbar .notice")
  const agent = page.locator('table.agents tr[data-agent="smoke:agent"]')
  const pause = agent.getByRole("button", { name: "Pause", exact: true })
  const resume = agent.getByRole("button", { name: "Resume", exact: true })
  await pause.click()
  await expect(notice).toHaveText("Paused smoke:agent.")
  await expect(page.locator("#frame p.notice")).toHaveCount(0)
  await expect(resume).toBeVisible()
  await expect(pause).toHaveCount(0)
  await expect(agent.locator("td.status")).toHaveAttribute(
    "title",
    "Paused by the owner",
  )
  await resume.click()
  await expect(notice).toHaveText("Resumed smoke:agent.")
  await expect(pause).toBeVisible()
  await expect(agent.locator("td.status")).not.toHaveAttribute("title")

  const toolbar = page.locator(".toolbar")
  page.once("dialog", (dialog) => dialog.accept())
  await toolbar.getByRole("button", { name: "Stop All" }).click()
  await expect(notice).toHaveText(
    /^Stop All paused \d+ agents? and interrupted \d+ sessions?\.$/,
  )
  await expect(resume).toBeVisible()
  await expect(agent.locator("td.status")).toHaveAttribute(
    "title",
    "Paused by Stop All",
  )
  await toolbar.getByRole("button", { name: "Resume All" }).click()
  await expect(notice).toHaveText(/^Resumed \d+ agents?\.$/)
  await expect(pause).toBeVisible()
})

/*
 * 1.6.1 (the owner, 2026-12-19: "ok, for now impl busy, 1, 3"): a pause does
 * not stop a turn, and the status said "paused" while one still ran.
 */
test("1.6.1: a paused agent whose turn still runs says so in its status, until the turn ends", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const events = (list: unknown[]) =>
    api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: { instance: "i1", events: list },
    })
  const ended = {
    type: "turn.ended",
    session: "ses_smoke1",
    outcome: "succeeded",
  }
  try {
    const started = await events([
      { type: "turn.started", session: "ses_smoke1", by: "user" },
    ])
    expect(started.status(), await started.text()).toBe(200)
    await signIn(page, admin)
    const agent = page.locator('table.agents tr[data-agent="smoke:agent"]')
    const status = agent.locator("td.status")
    await expect(status).toContainText("working")
    await agent.getByRole("button", { name: "Pause", exact: true }).click()
    await expect(status).toContainText("paused (a turn runs)")
    await events([ended])
    // the page reads the list again every ten seconds
    await expect(status).not.toContainText("a turn runs", { timeout: 20_000 })
    await expect(status).toContainText("paused")
    await agent.getByRole("button", { name: "Resume", exact: true }).click()
    await expect(status).toContainText("idle")
  } finally {
    await events([ended])
    await api.post("/v1/agents/smoke:agent/resume", { headers: bearer(admin) })
    await api.dispose()
  }
})

test("admin: answering an inbox item closes it; Closed shows the answer", async ({
  page,
}) => {
  const subject = `Question ${Date.now()}`
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const sent = await api.post("/v1/messages", {
      headers: bearer(sessionToken),
      data: { to: "owner", subject, text: "May I go on?" },
    })
    expect(sent.status(), await sent.text()).toBe(201)
  } finally {
    await api.dispose()
  }
  await signIn(page, admin)
  await openTab(page, "Inbox")
  const item = page.locator("table.inbox tr[data-item]", { hasText: subject })
  await expect(item.locator(".body")).toHaveText("May I go on?")
  await item.getByRole("textbox", { name: "Answer" }).fill("Yes, go on.")
  await item.getByRole("button", { name: "Answer", exact: true }).click()
  await expect(page.locator(".toolbar .notice")).toHaveText(
    "Sent the answer to smoke:agent.",
  )
  await expect(item).toHaveCount(0)
  await page.getByLabel("Closed", { exact: true }).check()
  await expect(item.locator(".answer")).toHaveText("Answer: Yes, go on.")
  await expect(item).toHaveClass(/\bclosed\b/)
  await expect(item.locator("button")).toHaveCount(0)
  // The answer went to the agent as a message from the owner.
  await openTab(page, "Messages")
  const reply = page.locator("table.messages tr[data-message]").first()
  await expect(reply.locator("td.sender")).toHaveText("owner")
  await expect(reply.locator("td.recipient")).toHaveText("smoke:agent")
})

test("admin: sends a message from the Messages page", async ({ page }) => {
  await signIn(page, admin)
  await openTab(page, "Messages")
  const form = page.locator("details.panel")
  await form.locator("summary", { hasText: "Send a Message" }).click()
  // the form's To (the toolbar has a To filter too: the owner, 2026-11-17)
  await form.getByLabel("To", { exact: true }).fill("smoke:*")
  await form.getByLabel("Text", { exact: true }).fill("Hello from the owner.")
  await expect(form).not.toContainText("Sent as the owner.")
  const sendButton = form.getByRole("button", { name: "Send", exact: true })
  await sendButton.click()
  const result = form.locator(".notice")
  await expect(result).toHaveText("Sent to smoke:agent.")
  // The result sits beside the Send button, on its line (the owner,
  // 2026-11-02).
  const b = (await sendButton.boundingBox())!
  const r = (await result.boundingBox())!
  expect(r.x - (b.x + b.width)).toBeGreaterThan(0)
  expect(r.x - (b.x + b.width)).toBeLessThanOrEqual(16)
  expect(
    Math.abs(r.y + r.height / 2 - (b.y + b.height / 2)),
  ).toBeLessThanOrEqual(2)
  const first = page.locator("table.messages tr[data-message]").first()
  await expect(first.locator("td.recipient")).toHaveText("smoke:agent")
  // "processed", not "read" (the owner, 2026-11-10; migration 19)
  await expect(first.locator("td.state")).toHaveText(
    /^(queued|processed \((prompt|steer|read|wait)\))$/,
  )
  await form.getByLabel("To", { exact: true }).fill("nobody:here")
  await form.getByLabel("Text", { exact: true }).fill("Anyone?")
  await form.getByRole("button", { name: "Send", exact: true }).click()
  await expect(form.locator(".errmsg")).toHaveText(
    "no agent nobody:here is registered",
  )
})

// Sends the owner a message as smoke:agent.
async function messageOwner(subject: string, text: string) {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const sent = await api.post("/v1/messages", {
      headers: bearer(sessionToken),
      data: { to: "owner", subject, text },
    })
    expect(sent.status(), await sent.text()).toBe(201)
  } finally {
    await api.dispose()
  }
}

// What a long text shows folded: its first 200 characters and an ellipsis.
const folded = (text: string) => `${text.slice(0, 200).trimEnd()}…`

// A click in a cell's top right corner: its padding, away from its text.
async function clickCorner(cell: Locator) {
  const box = (await cell.boundingBox())!
  await cell.click({ position: { x: box.width - 3, y: 3 } })
}

/*
 * A long message text shows its first 200 characters and "…"; a click
 * anywhere in its cell (or Enter) shows it whole, its lines kept; the next
 * click folds it (the owner, 2026-11-03). The row itself opens nothing, and
 * the owner's read leaves the message's state.
 */
test("admin: a long message text is truncated to 200 characters; a click anywhere in its cell expands it", async ({
  page,
}) => {
  const subject = `Long ${Date.now()}`
  const long =
    "First line of a long report from the smoke test, long enough to be " +
    "cut at two hundred characters, which takes a while to write out in " +
    "full, so it goes on for a little longer than that.\n" +
    "Second line, shown only when opened."
  expect(long.length).toBeGreaterThan(200)
  await messageOwner(subject, long)
  await signIn(page, admin)
  await openTab(page, "Messages")
  const row = page
    .locator("table.messages tr[data-message]")
    .filter({ has: page.locator("td.subject", { hasText: subject }) })
  const cell = row.locator("td.text")
  const more = cell.locator(".more")
  await expect(more).toHaveText(folded(long))
  await expect(cell).toHaveCSS("cursor", "pointer")
  await expect(more).toHaveAttribute("aria-expanded", "false")
  const state = await row.locator("td.state").textContent()
  await clickCorner(cell)
  await expect(more).toHaveAttribute("aria-expanded", "true")
  // whole, as markdown: its lines a <br> each (the owner, 2026-11-09)
  await expect
    .poll(() => more.locator("app-markdown").evaluate((e) => e.innerText))
    .toBe(long)
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  // A click on the text itself folds it once.
  await more.click()
  await expect(more).toHaveText(folded(long))
  await more.press("Enter")
  await expect
    .poll(() => more.locator("app-markdown").evaluate((e) => e.innerText))
    .toBe(long)
  await expect(row.locator("td.state")).toHaveText(state!)
  await row.locator("td.subject").click()
  await expect(page.locator("table.messages tr.detail")).toHaveCount(0)
  await expect(row).not.toHaveAttribute("tabindex")
})

// The widths of ten narrow and ten wide letters, and of "…" and "i", in an
// element's own font: equal pairs in a fixed-width font.
function widths(element: Locator) {
  return element.evaluate((e) => {
    const width = (text: string) => {
      const probe = document.createElement("span")
      probe.style.display = "inline-block"
      probe.style.whiteSpace = "pre"
      probe.textContent = text
      e.append(probe)
      const w = probe.getBoundingClientRect().width
      probe.remove()
      return w
    }
    return {
      narrow: width("iiiiiiiiii"),
      wide: width("MMMMMMMMMM"),
      ellipsis: width("…"),
      letter: width("i"),
    }
  })
}

/*
 * A long wake text and a long check show their first 200 characters and "…";
 * a click anywhere in the cell (or Enter) shows the whole, its lines kept, and
 * it stays so across the 10 s refresh; the next folds it. The check is in a
 * fixed-width font, folded and open, its "…" too (the owner, 2026-11-03).
 */
test("admin: a long wake text and check are truncated to 200 characters; a click anywhere in the cell expands them; the check is fixed-width", async ({
  page,
}) => {
  const long =
    "Look at every page of the web UI at 1024 and 1280 pixels and list " +
    "what does not fit its frame, which page it is on, at which width, " +
    "and what the owner would want it to look like.\n" +
    "Then fix the worst one first."
  const check =
    'test -n "$(find /home/someone/work/projects/team-tools/autocode/' +
    "source/__out/live/project -name '*.png' -newer " +
    "/home/someone/work/projects/team-tools/autocode/source/__out/live/" +
    'project/.last-look -print -quit)"'
  expect(long.length).toBeGreaterThan(200)
  expect(check.length).toBeGreaterThan(200)
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const set = await api.put("/v1/me/wakes/long-text", {
      headers: bearer(sessionToken),
      data: { text: long, check, trigger: "fire-only" },
    })
    expect(set.ok(), await set.text()).toBe(true)
    await signIn(page, admin)
    await openTab(page, "Wakes")
    const wake = page.locator(
      'table.wakes tbody[data-agent="smoke:agent"] tr[data-wake="long-text"]',
    )
    const text = wake.locator("td.text")
    const more = text.locator(".more")
    await expect(more).toHaveText(folded(long))
    await expect(text).toHaveCSS("cursor", "pointer")
    await clickCorner(text)
    await expect(more).toHaveAttribute("aria-expanded", "true")
    await expect(more).toHaveCSS("white-space", "pre-wrap")
    await expect.poll(() => more.evaluate((e) => e.textContent)).toBe(long)

    const cell = wake.locator("td.check")
    const code = cell.locator("code.more")
    await expect
      .poll(() => code.evaluate((e) => e.textContent))
      .toBe(folded(check))
    await expect(cell).toHaveCSS("cursor", "pointer")
    for (const state of ["folded", "open"]) {
      if (state === "open") {
        await clickCorner(cell)
        await expect(code).toHaveAttribute("aria-expanded", "true")
      }
      const w = await widths(code)
      expect(w.narrow, state).toBeCloseTo(w.wide, 0)
      expect(w.ellipsis, state).toBeCloseTo(w.letter, 0)
    }
    await expect.poll(() => code.evaluate((e) => e.textContent)).toBe(check)
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
    // Still whole after the page's next refresh.
    await page.waitForTimeout(10_500)
    await expect(page.locator("#frame footer")).toHaveText(
      /^Updated [0-9]s ago\.$/,
    )
    expect(await more.evaluate((e) => e.textContent)).toBe(long)
    expect(await code.evaluate((e) => e.textContent)).toBe(check)
    await more.press("Enter")
    await expect(more).toHaveText(folded(long))
    await code.click()
    await expect
      .poll(() => code.evaluate((e) => e.textContent))
      .toBe(folded(check))
    // A short text has nothing to open.
    const short = page.locator(
      'table.wakes tr[data-wake="smoke-check"] td.text',
    )
    await expect(short.locator(".more")).toHaveCount(0)
    await expect(short).not.toHaveCSS("cursor", "pointer")
  } finally {
    await api.delete("/v1/me/wakes/long-text", {
      headers: bearer(sessionToken),
    })
    await api.dispose()
  }
})

// The Wakes Trigger column wraps like the others (the owner, 2026-11-03).
test("layout: the Wakes Trigger column wraps", async ({ page }) => {
  await signIn(page, admin)
  await openTab(page, "Wakes")
  const triggers = page.locator("table.wakes td.trigger")
  await expect(triggers.first()).toBeVisible()
  const spaces = await triggers.evaluateAll((all) => [
    ...new Set(all.map((td) => getComputedStyle(td).whiteSpace)),
  ])
  expect(spaces).toEqual(["normal"])
})

/*
 * Columns keep a minimum width (1.4.0; the owner, 2026-12-05: "set some
 * minimum width on cols, so Check col doesnt end up being tall and
 * skinny"). Seen live at 1440 px: the Wakes tab's Check 76 px wide, its
 * command broken every few letters, rows up to 778 px high, beside a Next
 * of 247 px that was mostly empty. A column of free text or of a command
 * keeps its minimum however the others crowd it; a table that does not fit
 * then scrolls inside the frame, never the window; and the time an idle
 * wake falls due breaks between its parts, like every other time.
 */
test("layout: columns of text keep a minimum width; a crowded Wakes table does not squeeze its Text and Check", async ({
  page,
}) => {
  const check =
    'python3 tools/guard.py --state "$HOME/.work/guard" check && test -n ' +
    "\"$(find /home/someone/work/projects -name '*.png' -newer .last)\""
  const text =
    "The idle guard found open work or a job that needs a look: its lines " +
    "follow. Act on each, and clear what is done."
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const set = await api.put("/v1/me/wakes/min-width", {
      headers: bearer(sessionToken),
      data: { text, check, trigger: "idle 30m repeat" },
    })
    expect(set.ok(), await set.text()).toBe(true)
    await signIn(page, admin)
    const rem = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    )
    for (const width of [1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: 900 })
      await openTab(page, "Wakes")
      const wake = page.locator(
        'table.wakes tbody[data-agent="smoke:agent"] tr[data-wake="min-width"]',
      )
      for (const cell of ["td.text", "td.check"]) {
        await expect(wake.locator(cell), `${cell} ${width}`).toHaveCSS(
          "min-width",
          `${14 * rem}px`,
        )
        const box = (await wake.locator(cell).boundingBox())!
        expect(box.width, `${cell} ${width}`).toBeGreaterThanOrEqual(14 * rem)
      }
      // a check of 120 characters is a few lines, not a column of letters
      const row = (await wake.boundingBox())!
      expect(row.height, `row ${width}`).toBeLessThan(200)
      const over = await overflow(page)
      expect(over.page, `window ${width}`).toBe(0)
      if (width >= 1280) expect(over.frame, `frame ${width}`).toBe(0)
    }
    // the time an idle wake falls due: its parts stay whole, the time breaks
    // between them (it was one line of 200 px, which set the column's width)
    const spaces = await page.evaluate(() => {
      const table = document.createElement("table")
      table.className = "wakes"
      table.innerHTML =
        '<tbody><tr><td class="time next"><span class="when">' +
        "<span>05-Dec-26</span> <span>08:12:58</span></span></td></tr></tbody>"
      document.getElementById("frame")!.append(table)
      const when = table.querySelector(".when")!
      const out = [
        getComputedStyle(when).whiteSpace,
        getComputedStyle(when.firstElementChild!).whiteSpace,
      ]
      table.remove()
      return out
    })
    expect(spaces).toEqual(["normal", "nowrap"])

    // the other tabs' columns of text
    await page.setViewportSize({ width: 1280, height: 900 })
    const minimums: [string, string, number][] = [
      ["Messages", "table.messages td.subject", 10],
      ["Messages", "table.messages td.text", 14],
      ["History", "table.history td.data", 14],
      ["Hosts", "table.hosts td.folder", 10],
      ["Inbox", "table.inbox td.item", 16],
      ["Settings", "table.settings td.help", 10],
    ]
    for (const [tab, cell, rems] of minimums) {
      await openTab(page, tab)
      await expect(page.locator(cell).first(), cell).toHaveCSS(
        "min-width",
        `${rems * rem}px`,
      )
      expect(await overflow(page), tab).toEqual({ frame: 0, page: 0 })
    }
  } finally {
    await api.delete("/v1/me/wakes/min-width", {
      headers: bearer(sessionToken),
    })
    await api.dispose()
  }
})

/*
 * An agent ID shown outside the Agents page links to it, which highlights
 * the agent's row and scrolls it into view; the browser's back returns (the
 * owner, 2026-11-03).
 */
test("link: an agent ID on Wakes, Messages and Inbox opens Agents with its row highlighted and in view; back returns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 })
  await signIn(page, admin)
  const sources: [string, string][] = [
    ["Wakes", 'table.wakes tbody[data-agent="smoke:agent"] tr.group a.id-link'],
    ["Messages", "table.messages td.sender a.id-link"],
    ["Inbox", "table.inbox td.agent a.id-link"],
  ]
  for (const [tab, selector] of sources) {
    await openTab(page, tab)
    const link = page.locator(selector, { hasText: "smoke:agent" }).first()
    await expect(link, tab).toHaveCSS("text-decoration-line", "none")
    await link.hover()
    await expect(link, tab).toHaveCSS("text-decoration-line", "underline")
    await link.click()
    await expect(page, tab).toHaveURL(/\/agents\?agent=smoke(:|%3A)agent$/)
    const row = page.locator('table.agents tr[data-agent="smoke:agent"]')
    await expect(row, tab).toHaveClass(/\bhighlight\b/)
    await expect(row, tab).toBeInViewport()
    await expect(page.locator("table.agents tr.highlight")).toHaveCount(1)
    await page.goBack()
    await expect(page, tab).toHaveURL(new RegExp(`/${tab.toLowerCase()}$`))
    await expect(page.locator(`#frame ${LOADED[tab]}`).first()).toBeVisible()
  }
})

/*
 * How a highlighted row and another row look: the row's background and
 * shadow, and its first cell's background; and what --sel and --link are now.
 */
async function looks(page: Page, table: string, attr: string) {
  return page.evaluate(
    ([table, attr]) => {
      const rows = [...document.querySelectorAll(`table.${table} tr[${attr}]`)]
      const resolved = (prop: "color" | "backgroundColor", value: string) => {
        const probe = document.createElement("span")
        probe.style[prop] = value
        document.body.append(probe)
        const out = getComputedStyle(probe)[prop]
        probe.remove()
        return out
      }
      const look = (r: Element | undefined) => {
        if (!r) return undefined
        const row = getComputedStyle(r)
        return {
          row: row.backgroundColor,
          shadow: row.boxShadow,
          cell: getComputedStyle(r.querySelector("td")!).backgroundColor,
        }
      }
      return {
        sel: resolved("backgroundColor", "var(--sel)"),
        link: resolved("color", "var(--link)"),
        highlight: look(rows.find((r) => r.classList.contains("highlight"))),
        other: look(rows.find((r) => !r.classList.contains("highlight"))),
      }
    },
    [table, attr],
  )
}

/*
 * A host ID on Agents links to the Hosts page, which highlights the host's
 * row, in both themes; the Hosts tab itself highlights nothing; back returns.
 */
test("link: a host ID on Agents opens Hosts with its row highlighted; the tab clears it", async ({
  page,
}) => {
  await signIn(page, admin)
  const link = page.locator(
    'table.agents tr[data-agent="smoke:agent"] td.host a.id-link',
  )
  await expect(link).toHaveText("smoke:host:1")
  await link.click()
  await expect(page).toHaveURL(/\/hosts\?host=smoke(:|%3A)host(:|%3A)1$/)
  const row = page.locator('table.hosts tr[data-host="smoke:host:1"]')
  await expect(row).toHaveClass(/\bhighlight\b/)
  await expect(row).toBeInViewport()
  // The highlight (the owner, 2026-11-03/04): an inset glow in the link
  // color, and no background of its own: it looks as another row does.
  for (const theme of ["one", "the other"]) {
    const look = await looks(page, "hosts", "data-host")
    expect(look.highlight, theme).toEqual({
      row: look.other?.row,
      shadow: `${look.link} 0px 0px 7px 0px inset`,
      cell: look.other?.cell,
    })
    expect(look.highlight?.row, theme).not.toBe(look.sel)
    expect(look.other?.shadow, theme).toBe("none")
    await page.getByRole("button", { name: "Light or dark" }).click()
  }
  await page.getByRole("link", { name: "Hosts", exact: true }).click()
  await expect(page).toHaveURL(/\/hosts$/)
  await expect(page.locator("table.hosts tr.highlight")).toHaveCount(0)
  await page.goBack()
  await expect(row).toHaveClass(/\bhighlight\b/)
  await page.goBack()
  await expect(page).toHaveURL(/\/agents$/)
})

// An ID that is not in the list now: a muted line says so.
test("link: an agent or host that is not there now says so", async ({
  page,
}) => {
  await signIn(page, admin)
  await page.goto("/agents?agent=nobody:here")
  await expect(page.locator("#frame p.missing")).toHaveText(
    "No agent nobody:here now.",
  )
  await expect(page.locator("table.agents tr.highlight")).toHaveCount(0)
  await page.goto("/hosts?host=gone:1")
  await expect(page.locator("#frame p.missing")).toHaveText(
    "No host gone:1 now.",
  )
})

/*
 * The error state (tier 0b3, the owner, 2026-11-04): an agent whose turn
 * failed shows error with a dot of its own, its error type and when the next
 * retry comes (full times in a tooltip), and Retry, which asks for one now
 * (its result in the toolbar); a failure that is not retried says so; a turn
 * that succeeds clears it. At 1280 px the window never scrolls sideways (the
 * Agents table may, inside its frame: the owner, 2026-11-23).
 */
test("error state: an agent whose turn failed shows error, its retries and Retry", async ({
  page,
}) => {
  const failing = "smoke:failing"
  const session = "ses_smoke_failing"
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const turn = (outcome: string, error?: string) =>
    api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [
          {
            type: "turn.ended",
            session,
            outcome,
            ...(error ? { error } : {}),
          },
        ],
      },
    })
  try {
    const issued = await api.post(
      `/v1/hosts/smoke:host:1/sessions/${session}/token`,
      { headers: bearer(consumer), data: {} },
    )
    expect(issued.ok(), await issued.text()).toBe(true)
    const registered = await api.post("/v1/agents", {
      headers: bearer((await issued.json()).token),
      data: { id: failing, description: "fails its turns" },
    })
    expect([200, 201], await registered.text()).toContain(registered.status())
    const failed = await turn("failed", "provider.internal")
    expect(failed.ok(), await failed.text()).toBe(true)

    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    const row = page.locator(`table.agents tr[data-agent="${failing}"]`)
    const status = row.locator("td.status")
    const detail = status.locator(".error-detail")
    await expect(detail.locator(".error-type")).toHaveText("provider.internal")
    // agent.retry_interval is 1m: the first retry comes within a minute.
    await expect(detail.locator(".retry-state")).toHaveText(
      /^retry 1 in (1m|\d+s)$/,
    )
    await expect(status).toContainText(/^\s*error/)
    await expect(detail).toHaveAttribute(
      "title",
      /^Failing since .+; last failure .+; 0 retries sent; next retry .+$/,
    )
    // A dot of its own, not offline's.
    const colors = await page.evaluate(() => {
      const dot = (kind: string) => {
        const d = document.createElement("span")
        d.className = `dot ${kind}`
        document.body.append(d)
        const color = getComputedStyle(d).backgroundColor
        d.remove()
        return color
      }
      return { err: dot("err"), off: dot("off") }
    })
    expect(colors.err).not.toBe(colors.off)
    await expect(status.locator(".dot")).toHaveCSS(
      "background-color",
      colors.err,
    )
    // Only an agent in error has Retry; the page still fits.
    const retry = row.getByRole("button", { name: "Retry", exact: true })
    await expect(
      page
        .locator("table.agents td.actions")
        .getByRole("button", { name: "Retry", exact: true }),
    ).toHaveCount(1)
    expect((await overflow(page)).page).toBe(0)
    await retry.click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Retrying ${failing}.`,
    )
    await expect(detail.locator(".retry-state")).toHaveText(
      /^(retrying now|retry 2 in (1m|\d+s))$/,
    )
    // A failure that comes back the same way is not retried.
    const bad = await turn("failed", "provider.invalid-request")
    expect(bad.ok(), await bad.text()).toBe(true)
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(detail.locator(".error-type")).toHaveText(
      "provider.invalid-request",
    )
    await expect(detail.locator(".retry-state")).toHaveText("not retried")
    // A turn that succeeds clears it.
    const ok = await turn("succeeded")
    expect(ok.ok(), await ok.text()).toBe(true)
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(detail).toHaveCount(0)
    await expect(retry).toHaveCount(0)
    await expect(status).not.toContainText("error")
  } finally {
    await api.delete(`/v1/agents/${failing}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

test("admin: sets, fires and cancels a wake on the Wakes page", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Wakes")
  const form = page.locator("details.panel")
  await form.locator("summary", { hasText: "Set a Wake" }).click()
  await page.getByLabel("Agent ID", { exact: true }).fill("smoke:agent")
  await page.getByLabel("Name", { exact: true }).fill("owner-set")
  await page.getByLabel("Trigger", { exact: true }).fill("fire-only")
  await page.getByLabel("Text", { exact: true }).fill("Set by the owner.")
  await form.getByRole("button", { name: "Set Wake" }).click()
  await expect(form.locator(".notice")).toHaveText(
    "Set smoke:agent's wake owner-set.",
  )
  const wake = page.locator(
    'table.wakes tbody[data-agent="smoke:agent"] tr[data-wake="owner-set"]',
  )
  await expect(wake.locator("td.by")).toHaveText("owner")
  await expect(wake.locator("td.next")).toHaveText("—")
  await expect(wake.locator("td.fired")).toHaveText("—")
  const notice = page.locator(".toolbar .notice")
  await wake.getByRole("button", { name: "Fire" }).click()
  await expect(notice).toHaveText("Fired smoke:agent's wake owner-set.")
  await expect(wake.locator("td.fired")).toHaveText(/^\d\d-[A-Z][a-z]{2}-/)
  page.once("dialog", (dialog) => dialog.accept())
  await wake.getByRole("button", { name: "Cancel" }).click()
  await expect(notice).toHaveText("Cancelled smoke:agent's wake owner-set.")
  await expect(wake).toHaveCount(0)
})

/*
 * How IDs wrap (the owner, 2026-11-23: "make agent ids columns only breaking
 * at punctuation, now everywhere; reso of id-like can break anywhere"). An
 * agent's ID, in every table, breaks only right after a punctuation
 * character: its parts stay whole (white-space: nowrap), and every line of
 * it but the last ends with one. The other id-like names (host, message and
 * session IDs, wake names, setting keys, patterns, machine names) wrap as
 * normal text, at their separators first (after ":" and "_", which the page
 * marks, and where the browser breaks, as after "-"), and anywhere when a
 * part does not fit; the ID and session columns break anywhere, filling the
 * line (the owner, 2026-11-07). At 1024 px: nothing is added around an ID,
 * a long wake name breaks, and the fixture's long IDs are among them.
 */
test("id cells: an agent's ID breaks only at punctuation, the other IDs anywhere, at 1024 px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await signIn(page, admin)
  const seen: Record<string, string[]> = {}
  const lines: Record<string, number> = {}
  let agents = 0
  for (const tab of [
    "Agents",
    "Hosts",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "Costs",
    "History",
    "Settings",
  ]) {
    await openTab(page, tab)
    const cells = await page.locator("#frame .id-like").evaluateAll((all) =>
      all.map((e) => {
        const parts = [...e.querySelectorAll(".id-part")]
        const range = document.createRange()
        range.selectNodeContents(e)
        const style = getComputedStyle(e)
        const agent = e.querySelector(".agent-id")
        const spaces = (of: Element[]) => [
          ...new Set(of.map((p) => getComputedStyle(p).whiteSpace)),
        ]
        return {
          raw: e.textContent ?? "",
          text: (e.textContent ?? "").trim(),
          // an agent's ID (or owner, autocode, schedule in its place)
          agent: agent
            ? {
                text: agent.textContent ?? "",
                lineBreak: getComputedStyle(agent).lineBreak,
                wrap: getComputedStyle(agent).overflowWrap,
              }
            : null,
          wrap: style.overflowWrap,
          parts: parts.map((p) => p.textContent ?? ""),
          spaces: spaces(parts.filter((p) => !p.closest(".agent-id"))),
          agentSpaces: spaces(parts.filter((p) => p.closest(".agent-id"))),
          // The character before each line break: walk the characters and
          // note where the next one starts lower down.
          ends: (() => {
            const out: string[] = []
            const line = Number.parseFloat(style.lineHeight)
            const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
            let last: { ch: string; top: number } | undefined
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const text = n.textContent ?? ""
              for (let i = 0; i < text.length; i++) {
                const r = document.createRange()
                r.setStart(n, i)
                r.setEnd(n, i + 1)
                const top = r.getBoundingClientRect().top
                if (last && top - last.top > line / 2) out.push(last.ch)
                last = { ch: text[i]!, top }
              }
            }
            return out
          })(),
          lines:
            range.getBoundingClientRect().height /
            Number.parseFloat(style.lineHeight),
        }
      }),
    )
    expect(cells.length, tab).toBeGreaterThan(0)
    for (const cell of cells) {
      const name = `${tab}: ${cell.text}`
      // Kept as it is, a space around the ID would show.
      expect(cell.raw, name).toBe(cell.text)
      // No ID: a dash, or an empty cell (History: an entry without one).
      if (cell.text === "—" || cell.text === "") continue
      expect(cell.parts.join(""), name).toBe(cell.text)
      // every id-like cell may break anywhere when a part does not fit
      expect(cell.wrap, name).toBe("anywhere")
      if (cell.agent) {
        agents++
        // an agent's ID is all the cell holds; its parts stay whole, and
        // every line but the last ends with a punctuation character
        expect(cell.agent.text, name).toBe(cell.text)
        expect([cell.agent.lineBreak, cell.agent.wrap], name).toEqual([
          "auto",
          "normal",
        ])
        expect(cell.agentSpaces, name).toEqual(["nowrap"])
        expect(cell.spaces, name).toEqual([])
        expect(
          cell.ends.filter((ch) => /[\p{L}\p{N}]/u.test(ch)),
          name,
        ).toEqual([])
      } else expect(cell.spaces, name).toEqual(["normal"])
      lines[name] = cell.lines
    }
    seen[tab] = cells.map((cell) => cell.text)
  }
  expect(agents).toBeGreaterThan(10)
  // The long ones are among them.
  for (const id of [LONG.agent, LONG.session, LONG.host])
    expect(seen.Agents, id).toContain(id)
  expect(seen.Agents).toContain("laptop")
  expect(seen.Hosts).toContain(LONG.host)
  expect(seen.Wakes).toContain("layout-check-of-a-long-wake-name")
  // A long wake name wraps (it did not with pre).
  expect(lines["Wakes: layout-check-of-a-long-wake-name"]).toBeGreaterThan(1.5)
  expect(seen.Wakes).toContain(LONG.agent)
  expect(seen.Messages).toContain(LONG.agent)
  expect(seen.Messages.some((id) => /^m_\w+$/.test(id))).toBe(true)
  expect(seen.Inbox).toContain(LONG.agent)
  expect(seen.Costs).toContain(LONG.agent)
  // a setting's name, shown without its group (the owner, 2026-12-12)
  expect(seen.Settings).toContain("min_interval")
  expect(seen.History).toContain("smoke:agent")
  expect(seen.History).toContain("smoke:host:1")
  expect(seen.Locks).toContain("gpu-0")
  expect(seen.Locks).toContain("smoke:agent")
  expect(seen.Locks).toContain(LONG.agent)
  expect(seen.Jobs).toContain("smoke-report")
  // The long agent's ID on the Agents page, where its column is at its
  // narrowest: more than one line, each ending at a punctuation character
  // (checked above), none inside a word.
  expect(lines[`Agents: ${LONG.agent}`]).toBeGreaterThan(1.5)
  // The ID and session columns break anywhere, filling the line; the other
  // id-like ones at their separators first; an agent's ID in any of them
  // only between its parts, and so a wake's name (1.1.0-rc7).
  const breaks = await page.evaluate(() => {
    const probe = (cls: string) => {
      const td = document.createElement("td")
      td.className = cls
      const code = document.createElement("code")
      code.className = "agent-id"
      const part = document.createElement("span")
      part.className = "id-part"
      code.append(part)
      td.append(code)
      document.body.append(td)
      const of = (e: Element) => {
        const style = getComputedStyle(e)
        return [style.lineBreak, style.overflowWrap, style.whiteSpace].join(" ")
      }
      const v = { cell: of(td), agent: of(code), part: of(part) }
      td.remove()
      return v
    }
    return {
      id: probe("id id-like"),
      session: probe("session id-like"),
      other: probe("kind id-like"),
    }
  })
  const agent = { agent: "auto normal normal", part: "auto normal nowrap" }
  expect(breaks).toEqual({
    id: { cell: "anywhere anywhere normal", ...agent },
    session: { cell: "anywhere anywhere normal", ...agent },
    other: { cell: "auto anywhere normal", ...agent },
  })
})

// "Updated Ns ago." sits in a footer at the bottom of the page, at the left;
// the toolbar no longer has it.
test("layout: Updated is in the footer, at the bottom left of the page", async ({
  page,
}) => {
  await signIn(page, admin)
  for (const tab of [
    "Hosts",
    "Agents",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "History",
  ]) {
    await openTab(page, tab)
    const footer = page.locator("#frame footer")
    await expect(footer, tab).toHaveText(/^Updated \d+s ago\.$/)
    await expect(page.locator("#frame app-updated"), tab).toHaveCount(1)
    await expect(page.locator(".toolbar app-updated"), tab).toHaveCount(0)
    const place = await page.evaluate(() => {
      const routed = document.querySelector("#frame > router-outlet + *")!
      const footer = routed.querySelector("footer")!
      const tables = [...routed.querySelectorAll("table")]
      const table = tables.at(-1)!.getBoundingClientRect()
      const box = footer.getBoundingClientRect()
      const text = document.createRange()
      text.selectNodeContents(footer)
      return {
        last: routed.lastElementChild === footer,
        left: text.getBoundingClientRect().left - table.left,
        below: box.top - table.bottom,
      }
    })
    expect(place.last, tab).toBe(true)
    expect(Math.abs(place.left), tab).toBeLessThanOrEqual(1)
    expect(place.below, tab).toBeGreaterThan(0)
  }
})

// An action's result shows in the toolbar, right after its buttons, on their
// line, where "Updated" was.
test("layout: an action's result shows in the toolbar after its buttons", async ({
  page,
}) => {
  await signIn(page, admin)
  const toolbar = page.locator(".toolbar")
  const box = (item: Locator) =>
    item.evaluate((e) => {
      const r = e.getBoundingClientRect()
      return { left: r.left, right: r.right, middle: r.top + r.height / 2 }
    })
  const agent = page.locator('table.agents tr[data-agent="smoke:agent"]')
  await agent.getByRole("button", { name: "Pause", exact: true }).click()
  const notice = toolbar.locator(".notice")
  await expect(notice).toHaveText("Paused smoke:agent.")
  const last = await box(toolbar.getByRole("button", { name: "Resume All" }))
  const shown = await box(notice)
  expect(shown.left - last.right).toBeGreaterThan(0)
  expect(shown.left - last.right).toBeLessThan(20)
  expect(Math.abs(shown.middle - last.middle)).toBeLessThanOrEqual(2)
  await agent.getByRole("button", { name: "Resume", exact: true }).click()
  await expect(notice).toHaveText("Resumed smoke:agent.")
})

// The Send a Message and Set a Wake forms span the frame and start
// collapsed: one clickable line with their title, which opens them; the
// title in the neutral text color (the owner, 2026-11-02) after the chevron
// every fold marker has, the line padded 6 px (the owner, 2026-11-07).
test("layout: the forms are full width and start collapsed", async ({
  page,
}) => {
  await signIn(page, admin)
  const forms = [
    { tab: "Messages", title: "Send a Message", field: "#send-to" },
    { tab: "Wakes", title: "Set a Wake", field: "#wake-agent" },
  ]
  for (const { tab, title, field } of forms) {
    await openTab(page, tab)
    const form = page.locator("details.panel")
    const summary = form.locator("summary")
    await expect(summary, tab).toHaveText(title)
    await expect(form, tab).not.toHaveAttribute("open")
    await expect(page.locator(field), tab).toBeHidden()
    await expect(summary, tab).toHaveCSS("cursor", "pointer")
    // the label color of the default (dark) theme (--fg-label; the owner,
    // 2026-11-07), not the link color
    await expect(summary, tab).toHaveCSS("color", "rgb(174, 183, 192)")
    // the chevron's own gap, as on a group's heading (the owner, 2026-11-09:
    // in place of the browser's marker and its 2 px)
    await expect(summary.locator("span"), tab).toHaveCSS("margin-left", "0px")
    await expect(summary, tab).toHaveCSS("padding", "8px")
    const widths = await page.evaluate(() => {
      const width = (s: string) =>
        document.querySelector(s)!.getBoundingClientRect().width
      return { form: width("details.panel"), table: width("#frame table") }
    })
    expect(widths.form, tab).toBeCloseTo(widths.table, 0)
    await summary.click()
    await expect(page.locator(field), tab).toBeVisible()
    expect(await overflow(page), tab).toEqual({ frame: 0, page: 0 })
    await summary.click()
    await expect(page.locator(field), tab).toBeHidden()
  }
})

// The tabs have 2 px rounded top corners (the owner, 2026-11-03); the Help
// page's contents links stay square.
// The active tab (the owner, 2026-11-04): 10 px above its text, a 2 px bottom
// border in the frame's color over the frame's top border, still in front
// (z-index 2); the others keep theirs.
test("layout: the active tab has 10 px above its text and a 2 px bottom border", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Agents")
  const look = (selector: string) =>
    page.locator(selector).evaluate((a) => {
      const s = getComputedStyle(a)
      const probe = document.createElement("span")
      probe.style.color = "var(--panel)"
      document.body.append(probe)
      const panel = getComputedStyle(probe).color
      probe.remove()
      return {
        paddingTop: s.paddingTop,
        bottom: s.borderBottomWidth,
        bottomColor: s.borderBottomColor === panel,
        zIndex: s.zIndex,
      }
    })
  expect(await look("nav:not(.toc) > a.on")).toEqual({
    paddingTop: "10px",
    bottom: "2px",
    bottomColor: true,
    zIndex: "2",
  })
  const other = await look("nav:not(.toc) > a:not(.on) >> nth=0")
  expect(other.paddingTop).toBe("7.2px")
  expect(other.bottom).toBe("1px")
  // the tabs still sit on the frame's top edge
  const tab = (await page.locator("nav:not(.toc) > a.on").boundingBox())!
  const frame = (await page.locator("#frame").boundingBox())!
  expect(tab.y + tab.height).toBeGreaterThanOrEqual(frame.y)
})

test("layout: tabs have 2 px rounded top corners", async ({ page }) => {
  await signIn(page, admin)
  await openTab(page, "Help")
  const radii = (selector: string) =>
    page.locator(selector).evaluateAll((all) =>
      all.map((a) => {
        const s = getComputedStyle(a)
        return [
          s.borderTopLeftRadius,
          s.borderTopRightRadius,
          s.borderBottomRightRadius,
          s.borderBottomLeftRadius,
        ].join(" ")
      }),
    )
  const tabs = await radii("nav:not(.toc) > a")
  expect(tabs.length).toBe(await page.locator("nav:not(.toc) > a").count())
  expect(tabs.length).toBeGreaterThanOrEqual(8)
  expect(new Set(tabs)).toEqual(new Set(["2px 2px 0px 0px"]))
  expect(new Set(await radii("nav.toc a"))).toEqual(
    new Set(["0px 0px 0px 0px"]),
  )
})

/*
 * Help (the owner, 2026-11-02): the last tab, how to use Autocode, with
 * numbered contents at the left (numbers faint, subsections indented, a thin
 * line at their left) that stay in view as the text scrolls; no text heavier
 * than 500.
 */
test("Help: the last tab, with numbered contents that stay in view", async ({
  page,
}) => {
  await signIn(page, admin)
  await expect(page.locator("nav a").last()).toHaveText("Help")
  await openTab(page, "Help")
  await expect(page).toHaveURL(/\/help$/)
  const toc = page.locator("nav.toc")
  await expect(toc.locator("a").first()).toHaveText("1 What Autocode Is")
  // installing comes last: it is needed once (the 1.0.0 documentation pass)
  await expect(toc.locator("a").last()).toHaveText("8.5 Link Two Servers")
  const look = await page.evaluate(() => {
    const toc = document.querySelector("nav.toc")!
    const number = (a: Element) => a.querySelector(".n")!
    const top = toc.querySelector("a:not(.sub)")!
    const sub = toc.querySelector("a.sub")!
    const muted = document.createElement("span")
    muted.className = "muted"
    document.body.append(muted)
    const faint = getComputedStyle(muted).color
    muted.remove()
    const left = (e: Element) => e.getBoundingClientRect().left
    const article = document.querySelector("#frame article")!
    return {
      number: getComputedStyle(number(top)).color,
      faint,
      heading: getComputedStyle(article.querySelector("h2 .n")!).color,
      indent: left(number(sub)) - left(number(top)),
      line: getComputedStyle(toc).borderLeftStyle,
      beside: left(article) - toc.getBoundingClientRect().right,
    }
  })
  expect(look.number).toBe(look.faint)
  expect(look.heading).toBe(look.faint)
  expect(look.indent).toBeGreaterThan(8)
  expect(look.line).toBe("solid")
  expect(look.beside).toBeGreaterThan(16)
  // Scrolled down to section 4, the contents stay at the top of the window.
  await page.evaluate(() => document.getElementById("web")!.scrollIntoView())
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500)
  await expect
    .poll(() => toc.evaluate((e) => Math.round(e.getBoundingClientRect().top)))
    .toBe(16)
  await expect(toc.locator("a").first()).toBeInViewport()
  const heavy = await page.evaluate(() =>
    [...document.querySelectorAll("#frame *")]
      .filter((e) =>
        [...e.childNodes].some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim(),
        ),
      )
      .filter((e) => Number(getComputedStyle(e).fontWeight) > 500)
      .map((e) => e.tagName),
  )
  expect(heavy).toEqual([])
})

// A contents link scrolls its section's heading to the top of the window,
// also when it is the section already in the address.
test("Help: a contents link scrolls to its section", async ({ page }) => {
  await signIn(page, admin)
  await openTab(page, "Help")
  const toc = page.locator("nav.toc")
  const top = (id: string) =>
    page
      .locator(`#frame article #${id}`)
      .evaluate((e) => Math.round(e.getBoundingClientRect().top))
  for (const [name, id] of [
    ["3.2 Wakes", "wakes"],
    ["7.1 Your Commands", "commands"],
    ["1 What Autocode Is", "what"],
    ["3.2 Wakes", "wakes"],
  ]) {
    await toc.getByRole("link", { name, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/help#${id}$`))
    await expect.poll(() => top(id), name).toBeGreaterThanOrEqual(8)
    await expect.poll(() => top(id), name).toBeLessThanOrEqual(24)
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await toc.getByRole("link", { name: "3.2 Wakes", exact: true }).click()
  await expect.poll(() => top("wakes"), "again").toBeLessThanOrEqual(24)
})

// Under 900 px the contents become a wrapping row above the text, without the
// subsections.
test("Help: under 900 px the contents are a row above the text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Help")
  const toc = page.locator("nav.toc")
  await expect(toc).toHaveCSS("flex-direction", "row")
  await expect(toc).toHaveCSS("flex-wrap", "wrap")
  await expect(toc.locator("a.sub").first()).toBeHidden()
  await expect(toc.locator("a", { hasText: "Troubleshooting" })).toBeVisible()
  const place = await page.evaluate(() => ({
    toc: document.querySelector("nav.toc")!.getBoundingClientRect().bottom,
    article: document.querySelector("#frame article")!.getBoundingClientRect()
      .top,
  }))
  expect(place.toc).toBeLessThanOrEqual(place.article)
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
})

/*
 * History (the owner, 2026-11-04): every server event, newest first, with its
 * time, kind, agent and host (links to their pages), session and data (a
 * summary; the whole data as JSON on a click anywhere in the cell).
 */
test("History: the fixture's events show, newest first, with links to Agents and Hosts", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "History")
  await expect(page.locator("table.history thead th")).toHaveText([
    "Time",
    "Kind",
    "Agent",
    "Host",
    "Session",
    "Data",
  ])
  const times = await page
    .locator("table.history td.time")
    .evaluateAll((all) => all.map((td) => td.getAttribute("title") ?? ""))
  expect(times.length).toBeGreaterThan(5)
  expect([...times].sort().reverse()).toEqual(times)
  // smoke:agent's registration (its kind chosen, so that it is on the page).
  await page
    .getByLabel("Kind", { exact: true })
    .selectOption("agent.registered")
  await expect(page).toHaveURL(/\/history\?kind=agent\.registered$/)
  const registered = page
    .locator("table.history tr[data-entry]")
    .filter({ has: page.locator("td.agent", { hasText: /^smoke:agent$/ }) })
    .first()
  await expect(registered.locator("td.kind")).toHaveText("agent.registered")
  await expect(registered.locator("td.data")).toHaveText(
    "description: made by the smoke test",
  )
  await expect(registered.locator("td.host")).toHaveText("smoke:host:1")
  await registered.locator("td.agent a.id-link").click()
  await expect(page).toHaveURL(/\/agents\?agent=smoke(:|%3A)agent$/)
  await expect(
    page.locator('table.agents tr[data-agent="smoke:agent"]'),
  ).toHaveClass(/\bhighlight\b/)
  await page.goBack()
  await expect(page).toHaveURL(/\/history\?kind=agent\.registered$/)
  await registered.locator("td.host a.id-link").click()
  await expect(page).toHaveURL(/\/hosts\?host=smoke(:|%3A)host(:|%3A)1$/)
  await expect(
    page.locator('table.hosts tr[data-host="smoke:host:1"]'),
  ).toHaveClass(/\bhighlight\b/)
})

/*
 * The filters: an agent pattern (a second after the last key, Enter at once)
 * and a kind (a group like agent.*, or one kind with its count); both go into
 * the address, so Back keeps them; a bad pattern shows the server's message.
 */
test("History: filters by an agent pattern and by kind; the address keeps them", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "History")
  const match = page.getByLabel("Agent", { exact: true })
  await match.fill("smoke:*")
  await expect(page).toHaveURL(/\/history\?match=smoke(:|%3A)\*$/)
  const agents = page.locator("table.history td.agent")
  await expect(agents.first()).toHaveText(/^smoke:/)
  for (const agent of await agents.allTextContents())
    expect(agent).toMatch(/^smoke:/)
  const kind = page.getByLabel("Kind", { exact: true })
  await kind.selectOption("agent.*")
  await expect(page).toHaveURL(/match=smoke(:|%3A)\*&kind=agent\.\*$/)
  const kinds = page.locator("table.history td.kind")
  await expect(kinds.first()).toHaveText(/^agent\./)
  for (const k of await kinds.allTextContents()) expect(k).toMatch(/^agent\./)
  // One kind, with its count in the list.
  const option = kind.locator("option", { hasText: /^agent\.registered \(/ })
  await expect(option).toHaveText(/^agent\.registered \(\d+\)$/)
  await kind.selectOption("agent.registered")
  await expect(kinds.first()).toHaveText("agent.registered")
  // Away and Back: the filters stay.
  await page.getByRole("link", { name: "Wakes", exact: true }).click()
  await page.goBack()
  await expect(match).toHaveValue("smoke:*")
  await expect(kind).toHaveValue("agent.registered")
  await expect(kinds.first()).toHaveText("agent.registered")
  // A bad pattern: the server's message in the toolbar.
  await match.fill("a b")
  await match.press("Enter")
  await expect(page.locator(".toolbar .result .errmsg")).toHaveText(/pattern/)
})

// The toolbar is one row: Refresh at the left, Agent and Kind at the right.
test("History: the toolbar is one row at 1280 and 1024 px", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "History")
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 800 })
    const middles = await page
      .locator(
        "#frame .toolbar > button, #frame .toolbar > input, " +
          "#frame .toolbar > select",
      )
      .evaluateAll((all) =>
        all.map((e) => {
          const box = e.getBoundingClientRect()
          return Math.round(box.top + box.height / 2)
        }),
      )
    expect(middles.length, `${width}`).toBe(3)
    expect(new Set(middles).size, `${width}: ${middles}`).toBe(1)
  }
})

// A row's Data opens as JSON on a click anywhere in its cell, and folds again.
test("History: a row's Data opens as JSON and folds again", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "History")
  const cell = page.locator("table.history td.data.folds").first()
  const more = cell.locator(".more")
  const summary = (await more.textContent()) ?? ""
  expect(summary).toMatch(/^\w+: /)
  await expect(cell).toHaveCSS("cursor", "pointer")
  await cell.click({ position: { x: 3, y: 3 } })
  await expect(more).toHaveAttribute("aria-expanded", "true")
  await expect(more).toHaveClass(/\bjson\b/)
  const json = (await more.textContent()) ?? ""
  expect(() => JSON.parse(json)).not.toThrow()
  expect(json).toContain("\n  ")
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  await more.click()
  await expect(more).toHaveAttribute("aria-expanded", "false")
  await expect(more).toHaveText(summary)
})

/*
 * "..." (the owner, 2026-11-09, in place of Older): 25 rows at a time; past
 * the 100 loaded, the next 100 come under them; it goes at the end. The test
 * makes 120 entries of its own (a wake set and cancelled 60 times).
 */
test("History: ... shows 25 more, then loads the next entries past 100", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    for (let i = 0; i < 60; i++) {
      const set = await api.put("/v1/me/wakes/history-paging", {
        headers: bearer(sessionToken),
        data: { text: `Paging ${i}.`, trigger: "fire-only" },
      })
      expect(set.ok(), await set.text()).toBe(true)
      const gone = await api.delete("/v1/me/wakes/history-paging", {
        headers: bearer(sessionToken),
      })
      expect(gone.ok(), await gone.text()).toBe(true)
    }
  } finally {
    await api.dispose()
  }
  await signIn(page, admin)
  await openTab(page, "History")
  const rows = page.locator("table.history tr[data-entry]")
  const more = page.locator("table.history tr.more-rows td")
  await expect(rows).toHaveCount(25)
  await expect(page.getByRole("button", { name: "Older" })).toHaveCount(0)
  for (const n of [50, 75, 100]) {
    await more.click()
    await expect(rows).toHaveCount(n)
  }
  const last = Number(await rows.last().getAttribute("data-entry"))
  await more.click()
  await expect.poll(() => rows.count()).toBe(125)
  // the ones it fetched are all older than the first 100's last
  const added = await rows.evaluateAll((all) =>
    all.slice(100).map((r) => Number(r.getAttribute("data-entry"))),
  )
  for (const id of added) expect(id).toBeLessThan(last)
  // Narrowed to these 120: "..." goes once all of them show.
  await page.getByLabel("Kind", { exact: true }).selectOption("wake.*")
  await page.getByLabel("Agent", { exact: true }).fill("smoke:agent")
  await page.getByLabel("Agent", { exact: true }).press("Enter")
  await expect(rows).toHaveCount(25)
  // each click shows more (past 100 after the next page loads)
  for (let i = 0; i < 12 && (await more.count()); i++) {
    const shown = await rows.count()
    await more.click()
    await expect.poll(() => rows.count()).toBeGreaterThan(shown)
  }
  expect(await rows.count()).toBeGreaterThan(120)
  await expect(more).toHaveCount(0)
})

/*
 * Locks (tier 0c): each lock with its type (a mutex, or N places), its
 * holders (links to Agents; until when, with how long that is from now) and
 * its queue in order. The fixture's mutex gpu-0 has smoke:agent holding it
 * and the long agent in its queue; its semaphore gpu-pool has 2 places, both
 * taken.
 */
test("Locks: a mutex with a holder and one in its queue, and a semaphore of 2 places; agents link to Agents", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Locks")
  await expect(page.locator("table.locks thead th")).toHaveText([
    "Lock",
    "Type",
    "Holders",
    "Queue",
  ])
  const mutex = page.locator('table.locks tr[data-lock="gpu-0"]')
  await expect(mutex.locator("td.capacity")).toHaveText("Mutex")
  const holder = mutex.locator(".holder")
  await expect(holder).toHaveCount(1)
  await expect(holder.locator("app-agent-link")).toHaveText("smoke:agent")
  const until = holder.locator(".until")
  await expect(until).toHaveText(/^until .+ \(in \d+[smh]( \d+[sm])?\)$/)
  await expect(until).toHaveAttribute(
    "title",
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  )
  await expect(
    holder.getByRole("button", { name: "Release", exact: true }),
  ).toBeVisible()
  const waiter = mutex.locator("td.queue .waiter")
  await expect(waiter).toHaveCount(1)
  await expect(waiter).toHaveText(
    new RegExp(`^1\\. ${LONG.agent} \\(since .+\\) Remove\\s*$`),
  )
  const pool = page.locator('table.locks tr[data-lock="gpu-pool"]')
  await expect(pool.locator("td.capacity")).toHaveText("2 places")
  await expect(pool.locator(".holder app-agent-link")).toHaveText([
    "smoke:agent",
    LONG.agent,
  ])
  await expect(pool.locator("td.queue")).toHaveText("—")
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  // A holder's link leads to its row on Agents; Back returns.
  await holder.locator("a.id-link").click()
  await expect(page).toHaveURL(/\/agents\?agent=smoke(:|%3A)agent$/)
  await expect(
    page.locator('table.agents tr[data-agent="smoke:agent"]'),
  ).toHaveClass(/\bhighlight\b/)
  await page.goBack()
  await expect(page).toHaveURL(/\/locks$/)
  await waiter.locator("a.id-link").click()
  await expect(
    page.locator(`table.agents tr[data-agent="${LONG.agent}"]`),
  ).toHaveClass(/\bhighlight\b/)
})

// The Lock filter: a pattern, in the address, so Back keeps it; a bad one
// shows the server's message in the toolbar.
test("Locks: filters by a lock pattern; the address keeps it", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Locks")
  const match = page.getByLabel("Lock", { exact: true })
  await match.fill("gpu-p*")
  await expect(page).toHaveURL(/\/locks\?match=gpu-p\*$/)
  await expect(page.locator("table.locks tr[data-lock]")).toHaveCount(1)
  await expect(page.locator("table.locks tr[data-lock]")).toHaveAttribute(
    "data-lock",
    "gpu-pool",
  )
  await page.getByRole("link", { name: "Wakes", exact: true }).click()
  await page.goBack()
  await expect(match).toHaveValue("gpu-p*")
  await expect(page.locator("table.locks tr[data-lock]")).toHaveCount(1)
  await match.fill("disk-*")
  await match.press("Enter")
  // The row that says so: the only one, across the table.
  await expect(page.locator("table.locks tbody td[colspan]")).toHaveText(
    "No lock matches disk-*.",
  )
  await expect(page.locator("table.locks tr[data-lock]")).toHaveCount(0)
  await match.fill("a b")
  await match.press("Enter")
  await expect(page.locator(".toolbar .result .errmsg")).toHaveText(/pattern/)
})

/*
 * Release (the owner's): it asks first; then the hold is freed, the agent is
 * told, and the next in the queue holds the lock. The notice to the agent is
 * from autocode, which is no agent link on the Messages page.
 */
test("Locks: Release asks first, then frees the hold and the queue moves up", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = "smoke-release"
  try {
    await acquire(api, sessionToken, name, { ttl: "1h" })
    await acquire(api, longToken, name, { ttl: "30m" })
    await signIn(page, admin)
    await openTab(page, "Locks")
    const lock = page.locator(`table.locks tr[data-lock="${name}"]`)
    const release = lock.getByRole("button", { name: "Release", exact: true })
    const asked: string[] = []
    page.once("dialog", (dialog) => {
      asked.push(dialog.message())
      void dialog.dismiss()
    })
    await release.click()
    await expect.poll(() => asked.length).toBe(1)
    expect(asked[0]).toBe(
      `Release smoke:agent's hold on ${name}?\n\n` +
        "The agent is told and the next in the queue gets it.",
    )
    await expect(lock.locator(".holder app-agent-link")).toHaveText(
      "smoke:agent",
    )
    page.once("dialog", (dialog) => void dialog.accept())
    await release.click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Released smoke:agent's hold on ${name}.`,
    )
    await expect(lock.locator(".holder app-agent-link")).toHaveText(LONG.agent)
    await expect(lock.locator(".until")).toHaveText(/\(in (30m|29m)\)$/)
    await expect(lock.locator("td.queue")).toHaveText("—")
    await openTab(page, "Messages")
    const granted = page
      .locator("table.messages tr[data-message]")
      .filter({ hasText: `lock "${name}" granted` })
      .first()
    await expect(granted.locator("td.sender")).toHaveText("autocode")
    await expect(granted.locator("td.sender a")).toHaveCount(0)
    await expect(granted.locator("td.recipient")).toHaveText(LONG.agent)
  } finally {
    for (const agent of ["smoke:agent", LONG.agent])
      await api.post(`/v1/locks/${name}/release`, {
        headers: bearer(admin),
        data: { agent },
      })
    await api.dispose()
  }
})

/*
 * Remove (the owner, 2026-11-05): the owner takes a waiter out of a lock's
 * queue after confirming; the agent is told, the others move up, and nothing
 * else changes. Remove looks like Release and lines up in the queue's grid.
 */
test("Locks: Remove takes a waiter out of the queue", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = "smoke-queue"
  const third = "smoke:waiter"
  try {
    const issued = await api.post(
      "/v1/hosts/smoke:host:1/sessions/ses_smoke_waiter/token",
      { headers: bearer(consumer), data: {} },
    )
    expect(issued.ok(), await issued.text()).toBe(true)
    const token = (await issued.json()).token
    const registered = await api.post("/v1/agents", {
      headers: bearer(token),
      data: { id: third, description: "waits for locks" },
    })
    expect([200, 201], await registered.text()).toContain(registered.status())
    await acquire(api, longToken, name, { ttl: "1h" })
    await acquire(api, sessionToken, name, { ttl: "1h" })
    await acquire(api, token, name, { ttl: "1h" })
    await signIn(page, admin)
    await openTab(page, "Locks")
    // The other locks' agents, to see that they stay as they are.
    const others = () =>
      page
        .locator(
          `table.locks tr[data-lock]:not([data-lock="${name}"]) ` +
            "app-agent-link",
        )
        .allTextContents()
    const before = await others()
    expect(before.length).toBeGreaterThan(0)
    const lock = page.locator(`table.locks tr[data-lock="${name}"]`)
    const waiters = lock.locator("td.queue .waiter")
    await expect(waiters).toHaveText([
      /^1\. smoke:agent \(since .+\) Remove\s*$/,
      /^2\. smoke:waiter \(since .+\) Remove\s*$/,
    ])
    const removes = lock.getByRole("button", { name: "Remove", exact: true })
    await expect(removes).toHaveCount(2)
    // As Release looks, and lined up, one under the other.
    const look = (button: Locator) =>
      button.evaluateAll((all) =>
        all.map((b) => {
          const s = getComputedStyle(b)
          const box = b.getBoundingClientRect()
          return {
            left: Math.round(box.left),
            height: Math.round(box.height),
            style: [s.fontSize, s.padding, s.borderWidth, s.backgroundColor],
          }
        }),
      )
    const [release] = await look(
      lock.getByRole("button", { name: "Release", exact: true }),
    )
    const [first, second] = await look(removes)
    expect(first!.left).toBe(second!.left)
    for (const remove of [first!, second!]) {
      expect(remove.height).toBe(release!.height)
      expect(remove.style).toEqual(release!.style)
    }
    const asked: string[] = []
    page.once("dialog", (dialog) => {
      asked.push(dialog.message())
      void dialog.accept()
    })
    await removes.first().click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Took smoke:agent out of the queue of ${name}.`,
    )
    expect(asked).toEqual([
      `Take smoke:agent out of the queue of ${name}?\n\n` +
        "The agent is told; the others move up.",
    ])
    await expect(waiters).toHaveText([
      /^1\. smoke:waiter \(since .+\) Remove\s*$/,
    ])
    await expect(lock.locator(".holder app-agent-link")).toHaveText(LONG.agent)
    expect(await others()).toEqual(before)
    // The agent was told, by a notice from autocode.
    await openTab(page, "Messages")
    const told = page
      .locator("table.messages tr[data-message]")
      .filter({ hasText: `lock "${name}": out of the queue` })
      .first()
    await expect(told.locator("td.sender")).toHaveText("autocode")
    await expect(told.locator("td.recipient")).toHaveText("smoke:agent")
  } finally {
    await api.delete(`/v1/agents/${third}`, { headers: bearer(admin) })
    for (const agent of ["smoke:agent", LONG.agent])
      await api.post(`/v1/locks/${name}/release`, {
        headers: bearer(admin),
        data: { agent },
      })
    await api.dispose()
  }
})

// With every lock released, the page says how locks come and go; the
// fixture's locks come back after.
test("Locks: the empty page after every lock is released", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    for (let round = 0; round < 5; round++) {
      const res = await api.get("/v1/locks", { headers: bearer(admin) })
      const { locks } = await res.json()
      if (!locks.length) break
      for (const lock of locks)
        for (const entry of [...lock.queue, ...lock.holders])
          await api.post(`/v1/locks/${lock.name}/release`, {
            headers: bearer(admin),
            data: { agent: entry.agent },
          })
    }
    await signIn(page, admin)
    await page.getByRole("link", { name: "Locks", exact: true }).click()
    const empty = page.locator("table.locks tbody td[colspan]")
    await expect(empty).toHaveText(
      "No locks. Agents create one with autocode_lock action=acquire; " +
        "it is gone when nobody holds it or waits.",
    )
    await expect(page.locator("#frame footer")).toHaveText(
      /^Updated \d+s ago\.$/,
    )
  } finally {
    await makeLocks(api)
    await api.dispose()
  }
})

/*
 * Messages are text only (the owner, 2026-11-07): no Kind column, no file in a
 * Text cell, and the Send a Message form has nothing to attach.
 */
test("Messages: every message is text; no Kind column, no file to send", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Messages")
  await expect(page.locator("table.messages thead th")).not.toContainText([
    "Kind",
  ])
  await expect(page.locator("table.messages td.kind")).toHaveCount(0)
  const texts = page.locator("table.messages td.text")
  await expect(texts.first()).toBeVisible()
  await expect(texts.filter({ hasText: / file$/ })).toHaveCount(0)
  // ID, Time, From, To, Subject, Text, Size and State.
  await expect(page.locator("table.messages thead th")).toHaveCount(8)
  const form = page.locator("details.panel")
  await form.locator("summary", { hasText: "Send a Message" }).click()
  await expect(form.locator("input[type=file]")).toHaveCount(0)
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
})

/*
 * A wake has no End of its own (the owner, 2026-11-07): the Set a Wake form
 * has no End field, and the table no End column. Since 1.1.0-rc5 a periodic
 * trigger may say `until`.
 */
test("Wakes: no End in the Set a Wake form or the table", async ({ page }) => {
  await signIn(page, admin)
  await openTab(page, "Wakes")
  await expect(page.locator("table.wakes thead th")).not.toContainText(["End"])
  await expect(page.locator("table.wakes td.end")).toHaveCount(0)
  await expect(page.locator("table.wakes tr.group th").first()).toHaveAttribute(
    "colspan",
    "10",
  )
  const form = page.locator("details.panel")
  await form.locator("summary", { hasText: "Set a Wake" }).click()
  await expect(form.locator("label")).toHaveText([
    "Agent ID",
    "Name",
    "Trigger",
    "Text",
    "Check",
    "Check Timeout",
  ])
  await expect(page.getByLabel("End", { exact: true })).toHaveCount(0)
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
})

// The Settings page shows the settings the server has, one row each, and no
// others (the owner removed four on 2026-11-07).
test("Settings: one row per setting the server has", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  let keys: string[] = []
  try {
    const res = await api.get("/v1/settings", { headers: bearer(admin) })
    expect(res.ok(), await res.text()).toBe(true)
    keys = Object.keys((await res.json()).schema).sort()
  } finally {
    await api.dispose()
  }
  await signIn(page, admin)
  await openTab(page, "Settings")
  const shown = await page
    .locator("table.settings tr[data-key]")
    .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-key") ?? ""))
  expect([...shown].sort()).toEqual(keys)
})

/*
 * 1.3.1: with its group in front (1.3.0) a setting's name no longer fit a
 * column as narrow as its heading, and broke inside a word
 * ("agent.questi" / "on_mode"); and the two groups' tables had columns of
 * their own widths. On a laptop and on a wider window each name stands on
 * one line, with no part of it broken, and the columns of both tables
 * begin at the same places: also when a value is set, which makes the
 * From column's longest text ("set for all agents"). The tables fit their
 * frame. (On a narrow window a name may break, as every id-like name does:
 * the test of the id cells at 1024 px holds that.)
 */
test("layout: Settings keeps each setting's name on one line, and the two groups' columns line up", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const set = (server: Record<string, unknown>) =>
    api.patch("/v1/settings", { headers: bearer(admin), data: { server } })
  try {
    // a value set in each group, so that From says so in both tables
    expect(
      (
        await set({ "agent.max_tool_wait": "6m", "server.history_days": 31 })
      ).ok(),
    ).toBe(true)
    const keys = Object.keys(
      (await (await api.get("/v1/settings", { headers: bearer(admin) })).json())
        .schema,
    )
    await signIn(page, admin)
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      await openTab(page, "Settings")
      await page.reload()
      await expect(
        page.locator(
          'table.settings tr[data-key="agent.max_tool_wait"] td.from',
        ),
      ).toHaveText("set for all agents")
      await expect(
        page.locator(
          'table.settings tr[data-key="server.history_days"] td.from',
        ),
      ).toHaveText("set")
      // each name: the lines its parts stand on, and a part that is broken
      const names = await page
        .locator("table.settings td.key code")
        .evaluateAll((codes) =>
          codes.map((code) => {
            const parts = [...code.querySelectorAll(".id-part")]
            const tops = new Set<number>()
            for (const part of parts)
              for (const r of part.getClientRects()) tops.add(Math.round(r.top))
            return {
              name: code.textContent?.trim() ?? "",
              lines: tops.size,
              broken: parts.filter((p) => p.getClientRects().length !== 1)
                .length,
            }
          }),
        )
      // a name shows without its group (the owner, 2026-12-12)
      expect(names.map((n) => n.name).sort(), `${width}`).toEqual(
        keys.map((key) => key.replace(/^(server|agent)\./, "")).sort(),
      )
      expect(
        names.filter((n) => n.lines !== 1 || n.broken > 0),
        `${width}: names that do not stand on one line`,
      ).toEqual([])
      // where each column begins, in the server's table and in the agents'
      for (const column of ["value", "from", "help"]) {
        const starts = await page
          .locator("table.settings")
          .evaluateAll(
            (tables, cell) =>
              tables.map((table) =>
                Math.round(
                  table.querySelector(`td.${cell}`)!.getBoundingClientRect()
                    .left,
                ),
              ),
            column,
          )
        expect(starts.length).toBe(2)
        expect(starts[0], `${width}: ${column}`).toBe(starts[1])
      }
      // and the tables fit their frame, which fits the window
      expect(await overflow(page), `${width}`).toEqual({ frame: 0, page: 0 })
    }
  } finally {
    await set({ "agent.max_tool_wait": null, "server.history_days": null })
    await api.dispose()
  }
})

// A mode setting (the owner, 2026-11-08): Agent… shows a list of the
// registered agents; the pick is saved as agent:<id>, then reset. Both lists
// fit in the Value column at 1280 px.
test("Settings: a mode's Agent… lists the agents and saves agent:<id>", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Settings")
  const row = page.locator('table.settings tr[data-key="agent.approval_mode"]')
  const kind = row.getByLabel("Value of agent.approval_mode", { exact: true })
  // 1.1.0-rc6: the value that approves at once is called allow
  await expect(kind.locator("option")).toHaveText([
    "ask",
    "allow",
    "Agent…",
    "Job…",
  ])
  await kind.selectOption("agent:")
  const agent = row.getByLabel("Agent for agent.approval_mode", { exact: true })
  await expect(agent.locator("option")).toContainText(["smoke:agent"])
  await agent.selectOption("smoke:agent")
  try {
    await row.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByRole("status").first()).toHaveText(
      "Saved approval_mode.",
    )
    await expect(row.locator("td.from")).toHaveText("set for all agents")
    const cell = await row.locator("td.value").boundingBox()
    for (const list of [kind, agent]) {
      const box = await list.boundingBox()
      expect(box!.x + box!.width).toBeLessThanOrEqual(cell!.x + cell!.width)
    }
    // the agent's list shows the agent: wider than the first, which is as
    // wide as its words
    const [k, a] = [await kind.boundingBox(), await agent.boundingBox()]
    expect(a!.width).toBeGreaterThan(k!.width)
    expect(k!.width).toBeLessThan(140)
  } finally {
    await row.getByRole("button", { name: "Reset", exact: true }).click()
    await expect(row.locator("td.from")).toHaveText("built-in default")
  }
})

// The owner, 2026-11-09: in the Daily Cap cell the share sits at the right,
// the cap at the left, the bar under both; the cell 100 px wide, at least
// 100 and at most 150 ("width 100px, min width 100px, max width 150px").
test("layout: the Costs tab's Daily Cap has its share at the right, 100 to 150 px wide", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const cap = (daily_usd: number | null) =>
    api.patch("/v1/settings", {
      headers: bearer(admin),
      data: { agents: { "smoke:agent": { "agent.daily_usd": daily_usd } } },
    })
  try {
    expect((await cap(100)).ok()).toBe(true)
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    await openTab(page, "Costs")
    const cell = page.locator('table.costs tr[data-agent="smoke:agent"] td.cap')
    await expect(cell.locator(".share")).toHaveText(/^\d+\.\d%$/)
    const box = await cell.evaluate((td) => {
      const r = td.getBoundingClientRect()
      const css = getComputedStyle(td)
      const right = r.right - parseFloat(css.paddingRight)
      const left = r.left + parseFloat(css.paddingLeft)
      const of = (sel: string) => td.querySelector(sel)!.getBoundingClientRect()
      return {
        share: right - of(".share").right,
        amount: of(".amount").left - left,
        bar: right - of(".bar").right,
      }
    })
    expect(Math.abs(box.share), "the share at the right").toBeLessThanOrEqual(1)
    expect(Math.abs(box.amount), "the cap at the left").toBeLessThanOrEqual(1)
    expect(Math.abs(box.bar), "the bar to the right edge").toBeLessThanOrEqual(
      1,
    )
    // 100 px wide, 100 to 150 px (the owner, 2026-11-09)
    const widths = () =>
      page
        .locator("table.costs td.cap")
        .evaluateAll((cells) =>
          cells.map((c) => Math.round(c.getBoundingClientRect().width)),
        )
    const width = () =>
      cell.evaluate((td) => Math.round(td.getBoundingClientRect().width))
    expect((await widths()).length).toBeGreaterThan(0)
    for (const w of await widths()) {
      expect(w, "td.cap").toBeGreaterThanOrEqual(100)
      expect(w, "td.cap").toBeLessThanOrEqual(150)
    }
    const refresh = page.locator(".toolbar button", { hasText: "Refresh" })
    // a short cap: 100 px
    expect((await cap(9)).ok()).toBe(true)
    await refresh.click()
    await expect(cell.locator(".amount")).toHaveText("$9.00")
    expect(await width()).toBe(100)
    // a long one: no wider than 150 px
    expect((await cap(1_000_000)).ok()).toBe(true)
    await refresh.click()
    await expect(cell.locator(".amount")).toHaveText("$1000000.00")
    expect(await width()).toBe(150)
  } finally {
    await cap(null)
    await api.dispose()
  }
})

// The owner, 2026-11-09: no Left Today; Last 7 Days right after Daily Cap
// (it was after Total), a bar per day (up to 7), today at the right, on one
// baseline; the totals row too.
test("layout: the Costs tab's Last 7 Days is a bar per day right after Daily Cap, no Left Today", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    const step = await api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [{ type: "cost", session: "ses_smoke1", usd: 0.01 }],
      },
    })
    expect(step.ok(), await step.text()).toBe(true)
  } finally {
    await api.dispose()
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Costs")
  const heads = page.locator("table.costs thead th")
  await expect(heads).toHaveText([
    "Agent",
    "Status",
    "Today",
    "Daily Cap",
    "Last 7 Days",
    /^\s*(Total|Last \d+ Days?)\s*$/,
    // 1.1.0-rc7; no Subagents column since 1.1.4 (the owner, 2026-11-28)
    "Split",
    "",
  ])
  const row = page.locator('table.costs tr[data-agent="smoke:agent"]')
  const days = row.locator("td.week .graph > .col")
  const count = await days.count()
  expect(count).toBeGreaterThan(0)
  expect(count).toBeLessThanOrEqual(7)
  const box = await row.locator("td.week").evaluate((td) => {
    const graph = td.querySelector(".graph")!.getBoundingClientRect()
    const cols = [...td.querySelectorAll(".graph > .col")].map((c) =>
      c.getBoundingClientRect(),
    )
    const fills = [...td.querySelectorAll(".graph > .col > .fill")].map((s) =>
      s.getBoundingClientRect(),
    )
    return {
      graph: {
        left: graph.left,
        right: graph.right,
        height: graph.height,
        inner: td.querySelector(".graph")!.clientHeight,
      },
      bottoms: fills.map((s) => Math.round(s.bottom)),
      tallest: Math.max(...fills.map((s) => s.height)),
      cols: cols.map((c) => Math.round(c.height)),
      left: Math.min(...fills.map((s) => s.left)),
      right: Math.max(...fills.map((s) => s.right)),
      cell: td.getBoundingClientRect().width,
    }
  })
  expect(new Set(box.bottoms).size, "one baseline").toBe(1)
  expect(box.tallest).toBeGreaterThan(box.graph.height * 0.9)
  // each day's hover area is its whole column (the graph inside its bottom
  // line), however short its bar
  for (const h of box.cols) expect(h).toBe(box.graph.inner)
  expect(box.left).toBeGreaterThanOrEqual(box.graph.left - 0.5)
  expect(box.right, "today at the right").toBeCloseTo(box.graph.right, 0)
  expect(box.cell).toBeLessThan(140)
})

// The owner, 2026-11-09: "on hover over the bar, its daily value sould be
// shown": at once (not the browser's late title), above the bar, also over
// the empty top of a short day's column.
test("Costs: hovering a day of Last 7 Days shows its value at once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Costs")
  const today = page
    .locator('table.costs tr[data-agent="smoke:agent"] td.week .graph > .col')
    .last()
  const tip = today.locator(".tip")
  await expect(tip).toBeHidden()
  // the column's top-left corner: above a bar that may be short
  await today.hover({ position: { x: 1, y: 1 } })
  await expect(tip).toBeVisible({ timeout: 300 })
  await expect(tip.locator(".usd")).toHaveText(/^\$\d+\.\d\d$/)
  await expect(tip).toHaveText(/^\$\d+\.\d\d \d\d-[A-Z][a-z]{2}-\d\d$/)
  const [col, shown] = [await today.boundingBox(), await tip.boundingBox()]
  expect(shown!.y + shown!.height, "above the bar").toBeLessThanOrEqual(
    col!.y + 0.5,
  )
  // whole and in the frame
  const frame = await page.locator("#frame").boundingBox()
  expect(shown!.x).toBeGreaterThanOrEqual(frame!.x)
  expect(shown!.x + shown!.width).toBeLessThanOrEqual(frame!.x + frame!.width)
  // nothing over it (the tip takes no pointer events: for this check only)
  const clear = await tip.evaluate((el: HTMLElement) => {
    el.style.pointerEvents = "auto"
    const r = el.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + 2)
    el.style.pointerEvents = ""
    return !!at && el.contains(at)
  })
  expect(clear, "the tip on top").toBe(true)
  // the totals row's too, and away again
  const sum = page
    .locator("table.costs tfoot tr.totals td.week .graph > .col")
    .last()
  await sum.hover()
  await expect(sum.locator(".tip")).toBeVisible({ timeout: 300 })
  await expect(tip).toBeHidden()
  await page.mouse.move(5, 5)
  await expect(sum.locator(".tip")).toBeHidden()
})

/*
 * 1.1.0-rc7 (the owner, 2026-11-27, from a review of real sessions: cache
 * writes were about half of the spend and nothing showed it): each agent's
 * spend by kind as one bar whose parts show at once on hover. The table had
 * a Subagents column until 1.1.4. Two buttons in a row since 1.2.0 (the
 * owner, 2026-11-28: "split detauls into 2 buttons - Days and Turns", then
 * "YES" to their columns; the one button was Details): Turns is what
 * started the agent's turns, Days the period's days.
 */
test("Costs: the Split bar's parts show at once on hover; no Subagents column; Turns shows what started the turns, Days the period's days", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const tag = Date.now()
  // a step priced at twice its list price: 54% cache writes, 22% cache
  // reads, 2% input, 22% output; no context, so the agent's stays
  const step = (n: number, more: Record<string, unknown> = {}) => ({
    type: "cost",
    session: "ses_smoke1",
    usd: 0.276,
    step: `split-${tag}-${n}`,
    tokens: { input: 1000, output: 2000, read: 100_000, write: 20_000 },
    rates: { input: 3, output: 15, read: 0.3, write: 3.75 },
    ...more,
  })
  const sent = await api.post("/v1/hosts/smoke:host:1/events", {
    headers: bearer(consumer),
    data: {
      instance: "i1",
      events: [
        { type: "turn.started", session: "ses_smoke1", by: "user" },
        step(1),
        { type: "work.started", session: "ses_smoke1", ref: "ses_smoke_kid" },
        step(2, { sub: "ses_smoke_kid" }),
        { type: "turn.ended", session: "ses_smoke1", outcome: "succeeded" },
        // 1.1.2: what the session spends between its turns: a cache
        // warming ping, nearly all of it read from the cache
        {
          type: "cost.usage",
          session: "ses_smoke1",
          source: "generate",
          ref: `ping-${tag}`,
          usd: 0.036105,
          tokens: { input: 10, output: 5, read: 120_000, write: 0 },
          rates: { input: 3, output: 15, read: 0.3, write: 3.75 },
        },
      ],
    },
  })
  expect(sent.ok(), await sent.text()).toBe(true)
  await api.dispose()
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Costs")
  await expect(page.locator("table.costs thead th.split")).toHaveText("Split")
  const row = page.locator('table.costs tr[data-agent="smoke:agent"]')
  const bar = row.locator("> td.split .split-bar")
  await expect(bar.locator(".seg.write")).toBeVisible()
  // the segments fill no more than the bar, and the bar its column
  const sizes = await bar.evaluate((el: HTMLElement) => ({
    bar: el.getBoundingClientRect().width,
    cell: el.closest("td")!.getBoundingClientRect().width,
    segments: [...el.querySelectorAll(":scope > .segs > .seg")].reduce(
      (n, seg) => n + seg.getBoundingClientRect().width,
      0,
    ),
  }))
  expect(sizes.bar).toBe(110)
  expect(sizes.cell).toBeGreaterThanOrEqual(110)
  expect(sizes.segments).toBeGreaterThan(50)
  expect(sizes.segments).toBeLessThanOrEqual(110.5)
  const tip = bar.locator(".tip")
  await expect(tip).toBeHidden()
  await bar.hover()
  await expect(tip).toBeVisible({ timeout: 300 })
  await expect(tip.locator(".line .label")).toHaveText(
    [
      "Cache Writes",
      "Cache Reads",
      "Input",
      "Output",
      // the fixture's other steps said no tokens
      "Uncategorized",
    ].slice(0, await tip.locator(".line").count()),
  )
  await expect(tip.locator(".line").first()).toHaveText(
    /^Cache Writes\$\d+\.\d\d\d+%$/,
  )
  await expect(tip.locator(".of")).toHaveText(/^of \$\d+\.\d\d/)
  /*
   * Whole inside the frame, which clips what leaves it (the review before
   * 1.1.0-rc7: above the bar it was cut in the first row): left of the bar
   * and centred on it. In this row, in the first row, and in the totals
   * row; the frame gets no scroll bar for it.
   */
  const whole = async (of: typeof bar, where: string) => {
    await of.hover()
    const shown = of.locator(".tip")
    await expect(shown, where).toBeVisible({ timeout: 300 })
    const [frame, box, at] = [
      (await page.locator("#frame").boundingBox())!,
      (await shown.boundingBox())!,
      (await of.boundingBox())!,
    ]
    expect(box.x, where).toBeGreaterThanOrEqual(frame.x)
    expect(box.y, where).toBeGreaterThanOrEqual(frame.y)
    expect(box.y + box.height, where).toBeLessThanOrEqual(
      frame.y + frame.height,
    )
    // left of the bar, centred on it, no wider than its lines
    expect(box.x + box.width, where).toBeLessThanOrEqual(at.x)
    expect(
      Math.abs(box.y + box.height / 2 - (at.y + at.height / 2)),
      where,
    ).toBeLessThanOrEqual(1.5)
    expect(box.width, where).toBeLessThan(300)
    expect(
      await page
        .locator("#frame")
        .evaluate((el) => el.scrollHeight - el.clientHeight),
      where,
    ).toBeLessThanOrEqual(0)
  }
  await whole(bar, "smoke:agent's row")
  await whole(
    page.locator("table.costs tbody tr td.split .split-bar").first(),
    "the first row",
  )
  await whole(
    page.locator("table.costs tfoot tr.totals td.split .split-bar"),
    "the totals row",
  )
  await bar.hover()
  await page.mouse.move(5, 5)
  await expect(tip).toBeHidden()
  // by the keyboard too
  await bar.focus()
  await expect(tip).toBeVisible({ timeout: 300 })
  // the Subagents' part has no column in this table (it shows under
  // Days and Turns, per day and per cause)
  await expect(page.locator("table.costs .subagents")).toHaveCount(0)
  // the totals row has its own
  await expect(
    page.locator("table.costs tfoot tr.totals td.split .split-bar"),
  ).toBeVisible()
  // two buttons where Details was
  // (in the row's own cell: an open table's headings sort by a button of
  // the same name)
  const actions = row.locator("> td.actions")
  await expect(actions.locator("button")).toHaveText(["Days", "Turns"])
  const days = actions.getByRole("button", { name: "Days", exact: true })
  const turns = actions.getByRole("button", { name: "Turns", exact: true })
  // Turns: what started the turns, over the period
  await turns.click()
  const open = page.locator('table.costs tr.details[data-agent="smoke:agent"]')
  await expect(open).toHaveAttribute("data-view", "turns")
  await expect(turns).toHaveAttribute("aria-expanded", "true")
  await expect(days).toHaveAttribute("aria-expanded", "false")
  // no text above the table (the owner, 2026-11-28: "remove text before
  // tables in expanded views for days and details"): the table is the
  // cell's first thing; its name says what it is and its period
  await expect(open.locator(".details-title, h3")).toHaveCount(0)
  expect(
    await open
      .locator("> td")
      .evaluate((td) => td.firstElementChild?.tagName ?? ""),
  ).toBe("TABLE")
  await expect(open.locator("table.cost-causes")).toHaveAttribute(
    "aria-label",
    "What Started the Turns, All Time",
  )
  await expect(open.locator("table.cost-causes thead th")).toHaveText([
    "Started By",
    "Turns",
    "Spend",
    "Share",
    "Per Turn",
    "Reload",
    "Subagents",
    "Split",
  ])
  await expect(open.locator("table.cost-days")).toHaveCount(0)
  const typed = open.locator('table.cost-causes tr[data-cause="owner"] > td')
  await expect(typed).toHaveCount(8)
  await expect(typed.first()).toHaveText("Owner")
  // its share of the table's dollars
  await expect(typed.nth(3)).toHaveText(/^\s*\d+\.\d%\s*$/)
  // its Subagent's step counts under the turn that started it
  await expect(typed.nth(6)).toHaveText(/^\$0\.[1-9]\d$/)
  // and its own Split bar, with its tip on hover
  const causeBar = typed.nth(7).locator(".split-bar")
  await expect(causeBar).toBeVisible()
  await causeBar.hover()
  await expect(causeBar.locator(".tip")).toBeVisible({ timeout: 300 })
  await whole(causeBar, "a cause's row")
  await page.mouse.move(5, 5)
  // 1.1.2: cache warming is a row of its own, with no reload and no
  // Subagents' part; its requests show as its turns, with the dollars a
  // request (the owner, 2026-11-28)
  const warming = open.locator(
    'table.cost-causes tr[data-cause="warming"] > td',
  )
  await expect(warming.nth(0)).toHaveText("Cache Warming")
  await expect(warming.nth(1)).toHaveText(/^[1-9]\d*$/)
  await expect(warming.nth(2)).toHaveText(/^\$\d+\.\d\d$/)
  await expect(warming.nth(4)).toHaveText(/^\$\d+\.\d\d$/)
  await expect(warming.nth(5)).toHaveText("$0.00")
  await expect(warming.nth(6)).toHaveText("$0.00")
  // with the table open the page still fits
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  // Days: the other button switches to the period's days
  await days.click()
  await expect(open).toHaveAttribute("data-view", "days")
  await expect(days).toHaveAttribute("aria-expanded", "true")
  await expect(turns).toHaveAttribute("aria-expanded", "false")
  await expect(open.locator(".details-title, h3")).toHaveCount(0)
  await expect(open.locator("table.cost-days")).toHaveAttribute(
    "aria-label",
    "Spend by Day, All Time",
  )
  expect(
    await open
      .locator("> td")
      .evaluate((td) => td.firstElementChild?.tagName ?? ""),
  ).toBe("TABLE")
  await expect(open.locator("table.cost-causes")).toHaveCount(0)
  // two heading rows: the last four under Of Which
  await expect(open.locator("table.cost-days thead th")).toHaveText([
    "Day",
    "Spend",
    "Turns",
    "Steps",
    "Split",
    "Of Which",
    "Reload",
    "Warming",
    "Subagents",
    "Job Runs",
  ])
  await expect(
    open.locator("table.cost-days thead th", { hasText: "Of Which" }),
  ).toHaveAttribute("colspan", "4")
  const today = open.locator("table.cost-days tbody tr").first().locator("> td")
  await expect(today).toHaveCount(9)
  // today's turns, and its own bar
  await expect(today.nth(2)).toHaveText(/^\s*[1-9]\d*\s*$/)
  await expect(today.nth(4).locator(".split-bar")).toBeVisible()
  // today's warming: the ping above, a cent or more (an absent number
  // would show as $0.00); and what its job runs cost, a number
  await expect(today.nth(6)).toHaveText(/^\s*\$(?!0\.00)\d+\.\d\d\s*$/)
  await expect(today.nth(8)).toHaveText(/^\s*\$\d+\.\d\d\s*$/)
  // Of Which sits over its four columns
  const over = await open.locator("table.cost-days").evaluate((table) => {
    const box = (e: Element) => e.getBoundingClientRect()
    const group = box(table.querySelector("thead th.group")!)
    const subs = [...table.querySelectorAll("thead tr:nth-child(2) th")]
    return {
      left: Math.abs(group.left - box(subs[0]!).left),
      right: Math.abs(group.right - box(subs.at(-1)!).right),
      count: subs.length,
    }
  })
  expect(over.count).toBe(4)
  expect(over.left).toBeLessThanOrEqual(1)
  expect(over.right).toBeLessThanOrEqual(1)
  // with the days open the page still fits
  expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  // the open table follows the Days field (the owner, 2026-11-28: "make
  // details section react to change in X days selection")
  await page.locator("#cost-days").fill("1")
  await expect(open.locator("table.cost-days")).toHaveAttribute(
    "aria-label",
    "Spend by Day, Last Day",
  )
  // only the period's days: one day
  await expect(open.locator("table.cost-days tbody tr")).toHaveCount(1)
  await turns.click()
  await expect(open.locator("table.cost-causes")).toHaveAttribute(
    "aria-label",
    "What Started the Turns, Last Day",
  )
  await page.locator("#cost-days").fill("")
  await expect(open.locator("table.cost-causes")).toHaveAttribute(
    "aria-label",
    "What Started the Turns, All Time",
  )
  // the open one's button closes it
  await turns.click()
  await expect(open).toHaveCount(0)
  // a table of one agent: its row's tip and the totals row's are whole too
  await page.locator("#cost-match").fill("smoke:agent")
  await expect(page.locator("table.costs tbody tr[data-agent]")).toHaveCount(1)
  await whole(bar, "the only row")
  await whole(
    page.locator("table.costs tfoot tr.totals td.split .split-bar"),
    "the totals row under one row",
  )
})

/*
 * What a picture of a part of the page shows, read in a blank page: its
 * commonest color (its background), and where its ink is, in CSS pixels
 * (SCALE device pixels each).
 */
const SCALE = 4
type Ink = { top: number; bottom: number; centre: number }
type Seen = { background: number[]; left: Ink; right: Ink; colors: number[][] }
async function seenIn(
  blank: Page,
  png: Buffer,
  // where its left part ends and its right part starts, in CSS pixels
  splitAt = 0,
): Promise<Seen> {
  return blank.evaluate(
    async ({ data, splitAt, scale }) => {
      const img = new Image()
      img.src = `data:image/png;base64,${data}`
      await img.decode()
      const canvas = document.createElement("canvas")
      canvas.width = img.width
      canvas.height = img.height
      const g = canvas.getContext("2d")!
      g.drawImage(img, 0, 0)
      const { width, height } = canvas
      const px = g.getImageData(0, 0, width, height).data
      const at = (x: number, y: number) => {
        const i = (y * width + x) * 4
        return [px[i]!, px[i + 1]!, px[i + 2]!]
      }
      const counts = new Map<string, number>()
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const key = at(x, y).join(",")
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      const ranked = [...counts].sort((a, b) => b[1] - a[1])
      const background = ranked[0]![0].split(",").map(Number)
      const ink = (x: number, y: number) =>
        Math.max(...at(x, y).map((v, i) => Math.abs(v - background[i]!))) > 40
      // away from the picture's own edge (a button's border)
      const edge = 2 * scale
      const rows = (from: number, to: number) => {
        let top = -1
        let bottom = -1
        for (let y = edge; y < height - edge; y++)
          for (let x = from; x < to; x++)
            if (ink(x, y)) {
              if (top < 0) top = y
              bottom = y + 1
              break
            }
        return {
          top: top / scale,
          bottom: bottom / scale,
          centre: (top + bottom) / 2 / scale,
        }
      }
      const split = Math.round(splitAt * scale)
      return {
        background,
        left: rows(edge, split),
        right: rows(split, width - edge),
        // its colors, commonest first, with each one's share
        colors: ranked
          .slice(0, 40)
          .map(([key, n]) => [
            ...key.split(",").map(Number),
            n / (width * height),
          ]),
      }
    },
    { data: png.toString("base64"), splitAt, scale: SCALE },
  )
}
// The contrast of two colors, from 1 (the same) to 21 (black on white).
function contrast(a: number[], b: number[]): number {
  const light = (c: number[]) => {
    const [r, g, bl] = c.slice(0, 3).map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/*
 * Which corners of what a picture shows on a background are cut, as a
 * rounded end's are: the corner pixel of the box around its ink has the
 * background's color.
 */
async function cutCorners(
  blank: Page,
  png: Buffer,
  behind: number[],
): Promise<{ tl: boolean; tr: boolean; bl: boolean; br: boolean }> {
  return blank.evaluate(
    async ({ data, behind }) => {
      const img = new Image()
      img.src = `data:image/png;base64,${data}`
      await img.decode()
      const canvas = document.createElement("canvas")
      canvas.width = img.width
      canvas.height = img.height
      const g = canvas.getContext("2d")!
      g.drawImage(img, 0, 0)
      const { width, height } = canvas
      const px = g.getImageData(0, 0, width, height).data
      const ink = (x: number, y: number) => {
        const i = (y * width + x) * 4
        return (
          Math.max(
            Math.abs(px[i]! - behind[0]!),
            Math.abs(px[i + 1]! - behind[1]!),
            Math.abs(px[i + 2]! - behind[2]!),
          ) > 40
        )
      }
      let [x0, y0, x1, y1] = [width, height, -1, -1]
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          if (ink(x, y)) {
            x0 = Math.min(x0, x)
            y0 = Math.min(y0, y)
            x1 = Math.max(x1, x)
            y1 = Math.max(y1, y)
          }
      return {
        tl: !ink(x0, y0),
        tr: !ink(x1, y0),
        bl: !ink(x0, y1),
        br: !ink(x1, y1),
      }
    },
    { data: png.toString("base64"), behind },
  )
}

/*
 * The owner, 2026-11-27, of the Costs tab: "fix vertical alignment of arrow
 * on details button, so its visually vertically centered" (it sat 2 px
 * under the middle of the label: on the baseline less 2 px, as a group
 * heading's chevron) and "in split col make "not split" more distinct from
 * bg color" (it had the bar's own background), then, of the hatch that
 * followed: "make it light grey color (on dark), dark grey (on ligh
 * theme), instead of striped grey", under the name Uncategorized; and "that
 * split bar does not have rounded corders on the right" (only its first
 * part was rounded, and that one only when it was wider than the corner).
 * All are read from pictures of the page. And the kinds' colors (the
 * owner, 2026-11-28: "make cache writes on spl;it bar pink-red, input -
 * green, output pastel yellow"; they were amber, grey and green; then
 * "make cache writes #ff9fa6", and "make #ff95db color of cache writes", a
 * pink; then, for 1.2.1: "make cache writes d69ced color / make cache reads
 * green / make input sky blue / make output pastel light orange").
 */
test("Costs: the arrow of the Days and Turns buttons sits at the middle of its label; the Split bar's colors: cache writes light purple, cache reads green, input sky blue, output pastel orange, Uncategorized a grey of its own; the bar is round at both ends", async ({
  browser,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  // spend that cannot be split: a ping of a model without prices
  const sent = await api.post("/v1/hosts/smoke:host:1/events", {
    headers: bearer(consumer),
    data: {
      instance: "i1",
      events: [
        {
          type: "cost.usage",
          session: "ses_smoke1",
          source: "generate",
          ref: `look-${Date.now()}`,
          usd: 0.6,
        },
        // and spend of all four kinds, a good part of the bar each
        {
          type: "cost.usage",
          session: "ses_smoke1",
          source: "generate",
          ref: `look-kinds-${Date.now()}`,
          usd: 1.2,
          tokens: {
            input: 100_000,
            output: 20_000,
            read: 1_000_000,
            write: 80_000,
          },
          rates: { input: 3, output: 15, read: 0.3, write: 3.75 },
        },
      ],
    },
  })
  expect(sent.ok(), await sent.text()).toBe(true)
  await api.dispose()
  const context = await browser.newContext({
    baseURL: base,
    deviceScaleFactor: SCALE,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const blank = await context.newPage()
  await signIn(page, admin)
  await openTab(page, "Costs")
  const row = page.locator('table.costs tr[data-agent="smoke:agent"]')
  // Turns, the second of the two (one button, Details, until 1.2.0); Days
  // has the same marker (the expand/collapse test reads both)
  const button = row
    .locator("> td.actions")
    .getByRole("button", { name: "Turns", exact: true })
  // where the label starts in the button, and what the marker should be
  // raised by: half the label's capital height less half the marker
  const place = () =>
    button.evaluate((b) => {
      const node = [...b.childNodes].find(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim(),
      )!
      const range = document.createRange()
      const from = node.textContent!.indexOf("Turns")
      range.setStart(node, from)
      range.setEnd(node, from + "Turns".length)
      const probe = document.createElement("span")
      probe.style.cssText = "display:inline-block;width:1px;height:1cap"
      b.append(probe)
      const cap = probe.getBoundingClientRect().height
      probe.remove()
      const marker = getComputedStyle(b, "::before")
      return {
        label: range.getBoundingClientRect().left,
        left: b.getBoundingClientRect().left,
        raised: Number.parseFloat(marker.verticalAlign),
        wanted: cap / 2 - Number.parseFloat(marker.height) / 2,
        turn: marker.transform,
      }
    })
  const look = async () => {
    const at = await place()
    const seen = await seenIn(
      blank,
      await button.screenshot(),
      at.label - at.left - 2,
    )
    return { ...at, marker: seen.left, label_ink: seen.right }
  }
  // closed: the arrow points right, its middle at the label's middle
  await expect.poll(async () => (await place()).turn).not.toBe("none")
  const closed = await look()
  expect(closed.raised).toBeCloseTo(closed.wanted, 1)
  expect(
    Math.abs(closed.marker.centre - closed.label_ink.centre),
    JSON.stringify(closed),
  ).toBeLessThanOrEqual(0.6)
  // open: it points down, and stays there
  await button.click()
  await expect(button).toHaveAttribute("aria-expanded", "true")
  await expect.poll(async () => (await place()).turn).toBe("none")
  const open = await look()
  expect(
    Math.abs(open.marker.centre - open.label_ink.centre),
    JSON.stringify(open),
  ).toBeLessThanOrEqual(1.1)
  await button.click()
  await expect(button).toHaveAttribute("aria-expanded", "false")
  await expect(page.locator("table.costs tr.details")).toHaveCount(0)
  /*
   * Uncategorized (it was Not Split): one flat grey, light on the dark
   * theme and dark on the light one, well apart from the row behind it;
   * the tip's key for it has the same color.
   */
  // the row's own bar (a cause's row and a day's have one too)
  const bar = row.locator("> td.split .split-bar")
  const rest = bar.locator(".seg.rest")
  await expect(rest).toBeVisible()
  const rgb = (css: string) => (css.match(/\d+/g) ?? []).slice(0, 3).map(Number)
  const color = (of: Locator) =>
    of.evaluate((e) => {
      const css = getComputedStyle(e)
      return { color: css.backgroundColor, image: css.backgroundImage }
    })
  for (const turn of ["one theme", "the other"]) {
    await page.mouse.move(5, 5)
    const dark = await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    )
    const theme = `${turn} (${dark ? "dark" : "light"})`
    const behind = (
      await seenIn(blank, await row.locator("> td.split").screenshot())
    ).background
    const seen = await seenIn(blank, await rest.screenshot())
    // one flat color: the commonest is nearly all of the part (its
    // picture may take in a row of pixels beside the 8 of the bar; the
    // hatch had 56%)
    expect(seen.colors[0]![3], theme).toBeGreaterThanOrEqual(0.8)
    expect(contrast(seen.background, behind), theme).toBeGreaterThanOrEqual(3.5)
    // light grey on dark, dark grey on light
    const [r, g, b] = seen.background
    expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), theme).toBeLessThan(30)
    if (dark) expect(Math.min(r!, g!, b!), theme).toBeGreaterThan(150)
    else expect(Math.max(r!, g!, b!), theme).toBeLessThan(100)
    // not hatched, and the tip's key is the same
    const own = await color(rest)
    expect(own.image, theme).toBe("none")
    expect(rgb(own.color), theme).toEqual(seen.background)
    expect(await color(bar.locator(".tip .key.rest")), theme).toEqual(own)
    // round at both ends: the corners of the bar's picture are the row's
    expect(
      await cutCorners(blank, await bar.screenshot(), behind),
      theme,
    ).toEqual({ tl: true, tr: true, bl: true, br: true })
    /*
     * The kinds' colors, in the bar and in the tip's keys alike: cache
     * writes a light purple, cache reads the green of a working agent's
     * dot, input the sky blue of an idle one, output a pastel light
     * orange; each well apart from every other and from Uncategorized.
     */
    const kinds: Record<string, number[]> = {}
    for (const kind of ["write", "read", "input", "output", "rest"]) {
      const part = await color(bar.locator(`.seg.${kind}`))
      expect(part.image, `${theme} ${kind}`).toBe("none")
      expect(
        await color(bar.locator(`.tip .key.${kind}`)),
        `${theme} ${kind}`,
      ).toEqual(part)
      kinds[kind] = rgb(part.color)
    }
    // #d69ced (the owner, 2026-11-28, for 1.2.1; #ff95db before)
    expect(kinds.write, theme).toEqual([214, 156, 237])
    // green and sky blue changed places
    expect(kinds.read, theme).toEqual(dark ? [68, 204, 153] : [34, 170, 119])
    expect(kinds.input, theme).toEqual(dark ? [102, 204, 255] : [17, 136, 204])
    // pastel light orange: light, red highest, green well under it and
    // blue well under green, but not gone
    const [or, og, ob] = kinds.output as [number, number, number]
    expect(or, `${theme} ${kinds.output}`).toBeGreaterThanOrEqual(235)
    expect(og, `${theme} ${kinds.output}`).toBeGreaterThanOrEqual(170)
    expect(or - og, `${theme} ${kinds.output}`).toBeGreaterThanOrEqual(45)
    expect(og - ob, `${theme} ${kinds.output}`).toBeGreaterThanOrEqual(45)
    expect(ob, `${theme} ${kinds.output}`).toBeGreaterThanOrEqual(100)
    /*
     * Apart: one channel differs by 60 or more. Or one is a grey and the
     * other a color: the owner's light purple and Uncategorized's light
     * grey on the dark theme are nearer than that (45), and differ by
     * color, not by lightness.
     */
    const spread = (c: number[]) => Math.max(...c) - Math.min(...c)
    const names = Object.keys(kinds)
    for (const [i, a] of names.entries())
      for (const b of names.slice(i + 1)) {
        const far = Math.max(
          ...kinds[a]!.map((v, n) => Math.abs(v - kinds[b]![n]!)),
        )
        const greyAndColor =
          Math.min(spread(kinds[a]!), spread(kinds[b]!)) <= 30 &&
          Math.max(spread(kinds[a]!), spread(kinds[b]!)) >= 60
        expect(
          far >= 60 || (far >= 40 && greyAndColor),
          `${theme}: ${a} ${kinds[a]} and ${b} ${kinds[b]}`,
        ).toBe(true)
      }
    await page.getByRole("button", { name: "Light or dark" }).click()
  }
  // however wide its first and last parts are: the parts sit in a box of
  // their own, which is clipped to the bar's rounded ends
  expect(
    await bar.locator(".segs").evaluate((e) => {
      const css = getComputedStyle(e)
      return [
        css.overflow,
        css.borderRadius,
        e.querySelectorAll(":scope > .seg").length > 0,
      ]
    }),
  ).toEqual(["hidden", "2px", true])
  await context.close()
})

// Tier 0g (the owner, 2026-11-08): the Costs tab follows a model step live
// (no reload); Days shows the spend per day; the Agents tab's column too.
test("Costs: spend and context live, an agent's days, and the Agents column", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const step = (usd: number, context: number) =>
    api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [
          {
            type: "cost",
            session: "ses_smoke1",
            usd,
            context,
            limit: 200_000,
            model: "fake/main",
          },
        ],
      },
    })
  try {
    await signIn(page, admin)
    await openTab(page, "Costs")
    const row = page.locator('table.costs tr[data-agent="smoke:agent"]')
    await expect(row.locator("td.agent")).toHaveText("smoke:agent")
    const before = Number(
      (await row.locator("td.total").innerText()).replace(/[$,]/g, ""),
    )
    expect((await step(0.25, 60_000)).ok()).toBe(true)
    // within one refresh (5 s), without a reload
    await expect(row.locator("td.total")).toHaveText(
      `$${(before + 0.25).toFixed(2)}`,
      { timeout: 8000 },
    )
    // no Context column here (the owner, 2026-11-08): it is on Agents
    await expect(row.locator("td.context")).toHaveCount(0)
    // when the data was read, the server's time, right of Refresh (the
    // owner, 2026-11-08)
    await expect(page.locator(".toolbar .clock")).toHaveText(
      /^\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d [A-Z][A-Z0-9+-]{1,5}$/,
    )
    const [refresh, clock] = [
      await page
        .locator(".toolbar button", { hasText: "Refresh" })
        .boundingBox(),
      await page.locator(".toolbar .clock").boundingBox(),
    ]
    expect(clock!.x).toBeGreaterThan(refresh!.x + refresh!.width)
    // the totals row and the Agent filter (the owner, 2026-11-08)
    await expect(page.locator("table.costs tfoot tr.totals")).toContainText(
      "Total (",
    )
    await page.locator("#cost-match").fill("smoke:*")
    await expect(page).toHaveURL(/\/costs\?match=smoke:\*$/)
    await expect(
      page.locator("table.costs tbody tr[data-agent]").first(),
    ).toHaveAttribute("data-agent", /^smoke:/)
    await row
      .locator("> td.actions")
      .getByRole("button", { name: "Days", exact: true })
      .click()
    const days = page.locator('tr.details[data-agent="smoke:agent"]')
    await expect(
      days.locator("table.cost-days tbody tr").first(),
    ).toContainText("$")
    // its day as every date in the web UI: 05-Nov-26 (the owner, 2026-11-09)
    await expect(
      days.locator("table.cost-days tbody tr td").first(),
    ).toHaveText(/^\d\d-[A-Z][a-z]{2}-\d\d$/)
    await openTab(page, "Agents")
    const agent = page.locator('tr[data-agent="smoke:agent"]')
    await expect(agent.locator("td.context")).toHaveText("60K/100K/200K")
    // a bar under the numbers: 60% of the threshold (the owner, 2026-11-09)
    const under = await agent.locator("td.context").evaluate((td) => {
      const n = td.querySelector(".numbers")!.getBoundingClientRect()
      const bar = td.querySelector(".bar") as HTMLElement
      const b = bar.getBoundingClientRect()
      const fill = (
        bar.firstElementChild as HTMLElement
      ).getBoundingClientRect()
      return {
        below: b.top >= n.bottom - 0.5,
        share: Math.round((fill.width / b.width) * 100),
        height: b.height,
        color: getComputedStyle(bar.firstElementChild!).backgroundColor,
      }
    })
    expect(under.below, "the bar under the numbers").toBe(true)
    expect(under.share).toBe(60)
    expect(under.height).toBe(4)
    expect(under.color).not.toBe("rgba(0, 0, 0, 0)")
    await expect(agent.locator("td.spend")).toContainText(" today / $")
    // a click on Spend: the Costs tab with this agent's row highlighted
    await agent.locator("td.spend a").click()
    await expect(page).toHaveURL(/\/costs\?agent=smoke:agent$/)
    await expect(
      page.locator('table.costs tr[data-agent="smoke:agent"]'),
    ).toHaveClass(/highlight/)
    await openTab(page, "Agents")
    // provider/model, the provider in grey (the owner, 2026-11-17: "i want
    // it like so: provider-slug-in-grey/model-slug")
    await expect(agent.locator("td.model code")).toHaveText("fake/main")
    await expect(agent.locator("td.model .provider")).toHaveText("fake/")
    const shades = await agent.locator("td.model code").evaluate((code) => ({
      provider: getComputedStyle(code.querySelector(".provider")!).color,
      model: getComputedStyle(code.querySelector(".slug")!).color,
    }))
    expect(shades.provider).not.toBe(shades.model)
    // the ID column keeps room for the ID's parts (not two letters a line):
    // 6rem since the Effort column (the owner, 2026-11-17; it was 7rem), so
    // the thirteen columns fit 1280 px
    const id = await page
      .locator('tr[data-agent="smoke:agent"] td.id')
      .boundingBox()
    expect(id!.width).toBeGreaterThanOrEqual(96)
  } finally {
    await api.dispose()
  }
})

// The owner, 2026-11-08: toolbar text fields 15rem on every tab, without
// "(empty shows all)"; the Unregistered and Offline boxes.
test("toolbars: text fields 15rem, no '(empty shows all)'; Unregistered and Offline boxes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  for (const tab of ["Agents", "Locks", "Costs", "History"]) {
    await openTab(page, tab)
    const field = page.locator('.toolbar input[type="text"]').first()
    await expect(field, tab).toHaveCSS("width", "240px")
    expect(await field.getAttribute("placeholder"), tab).not.toContain(
      "empty shows all",
    )
  }
  await openTab(page, "Agents")
  await expect(
    page.getByRole("checkbox", { name: "Unregistered" }),
  ).not.toBeChecked()
  await openTab(page, "Costs")
  await expect(
    page.getByRole("checkbox", { name: "Unregistered" }),
  ).toBeChecked()
  await page.getByRole("link", { name: "Hosts", exact: true }).click()
  await expect(
    page.getByRole("checkbox", { name: "Offline" }),
  ).not.toBeChecked()
})

// What the plugin reports when smoke:agent's turn asks something (tier 0d):
// the question tool's form, or a permission prompt.
async function openAsk(api: APIRequestContext, event: Record<string, unknown>) {
  const res = await api.post("/v1/hosts/smoke:host:1/events", {
    headers: bearer(consumer),
    data: {
      instance: "i1",
      events: [{ type: "ask.opened", session: "ses_smoke1", ...event }],
    },
  })
  expect(res.ok(), await res.text()).toBe(true)
}

// A question of smoke:agent's, with two options; its header is unique.
function question(header: string) {
  return {
    kind: "question",
    ref: `frm_${header}`,
    title: "Questions",
    questions: [
      {
        key: "q0",
        header,
        question: `Which fold split should I use (${header})?`,
        multiple: false,
        options: [
          { label: "v3", description: "folds v3" },
          { label: "v2", description: "the old ones" },
        ],
      },
    ],
  }
}

// A permission prompt of smoke:agent's.
function permission(command: string) {
  return {
    kind: "permission",
    ref: `per_${command.replace(/\W+/g, "_")}`,
    title: "shell",
    action: "shell",
    resources: [command],
    save: ["rm *"],
  }
}

// An approval smoke:agent asks for itself; its ID.
async function askApproval(api: APIRequestContext, text: string) {
  const res = await api.post("/v1/me/approvals", {
    headers: bearer(sessionToken),
    data: { text, options: ["now", "tonight"], expires: "1h" },
  })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()).approval.id as string
}

// The open asks in the owner's inbox.
async function openAsks(api: APIRequestContext) {
  const res = await api.get("/v1/inbox", { headers: bearer(admin) })
  return ((await res.json()).items as any[]).filter((i) =>
    ["question", "permission", "approval"].includes(i.kind),
  )
}

// Every open ask answered (rejected where it can be), so smoke:agent is no
// longer waiting.
/*
 * An agent of a test's own, on a host of its own, so what the test closes or
 * changes leaves the fixture's agents as they were; its session token.
 */
async function ownAgent(api: APIRequestContext, id: string): Promise<string> {
  const host = `${id}:host:1`
  const session = `ses_${id.replace(/[^a-z0-9]/gi, "")}`
  const hello = await api.post(`/v1/hosts/${host}/hello`, {
    headers: bearer(consumer),
    data: {
      instance: "i1",
      machine: "smoke",
      directory: `/work/${id}`,
      sessions: [session],
    },
  })
  expect(hello.ok(), await hello.text()).toBe(true)
  const issued = await api.post(`/v1/hosts/${host}/sessions/${session}/token`, {
    headers: bearer(consumer),
    data: {},
  })
  expect(issued.ok(), await issued.text()).toBe(true)
  const token = (await issued.json()).token
  const made = await api.post("/v1/agents", {
    headers: bearer(token),
    data: { id, description: "an agent of one test" },
  })
  expect([200, 201], await made.text()).toContain(made.status())
  return token
}

async function answerAsks(api: APIRequestContext) {
  for (const ask of await openAsks(api))
    await api.post(`/v1/asks/${ask.id}/answer`, {
      headers: bearer(admin),
      data: ask.kind === "question" ? { text: "done" } : { decision: "reject" },
    })
}

/*
 * Asks (tier 0d): a question in the Inbox, with its kind, agent, Sent To and
 * options; a click on an option answers it at once, and it is gone, after a
 * reload too; Closed shows its answer.
 */
test("Inbox: a question answered by an option button", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `Fold ${Date.now()}`
  try {
    await openAsk(api, question(header))
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const row = page.locator("table.inbox tr[data-item]", { hasText: header })
    await expect(row.locator("td.kind")).toHaveText("Question")
    await expect(row.locator("td.agent")).toHaveText("smoke:agent")
    await expect(row.locator("td.sent-to")).toHaveText("owner")
    await expect(row.locator(".title")).toHaveText(
      `Question from smoke:agent: ${header}`,
    )
    const options = row.locator("button.option")
    await expect(options).toHaveText(["v3", "v2"])
    await options.first().click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      "Answered question from smoke:agent.",
    )
    await expect(row).toHaveCount(0)
    await page.reload()
    await expect(
      page.locator("#frame table.inbox tr[data-item]").first(),
    ).toBeVisible()
    await expect(row).toHaveCount(0)
    await page.getByLabel("Closed", { exact: true }).check()
    await expect(row.locator(".answer")).toHaveText("Answer: v3 (by the owner)")
    await expect(row.locator("td.actions")).toHaveText("answered")
    await expect(row.locator("button")).toHaveCount(0)
  } finally {
    await answerAsks(api)
    await api.dispose()
  }
})

// A permission prompt: its action and command; Allow Once lets it run.
test("Inbox: a permission allowed once", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const command = `rm -rf build-${Date.now()}`
  try {
    await openAsk(api, permission(command))
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const row = page.locator("table.inbox tr[data-item]", { hasText: command })
    await expect(row.locator("td.kind")).toHaveText("Permission")
    await expect(row.locator(".action")).toHaveText("Action: shell")
    await expect(row.locator(".resources code")).toHaveText([command])
    for (const name of ["Allow Once", "Allow Always", "Reject"])
      await expect(row.getByRole("button", { name, exact: true })).toBeVisible()
    await expect(
      row.getByRole("textbox", { name: "Reason to reject" }),
    ).toBeVisible()
    await row.getByRole("button", { name: "Allow Once", exact: true }).click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      "Answered permission from smoke:agent.",
    )
    await expect(row).toHaveCount(0)
    await page.getByLabel("Closed", { exact: true }).check()
    await expect(row.locator(".answer")).toHaveText(
      "Answer: once (by the owner)",
    )
  } finally {
    await answerAsks(api)
    await api.dispose()
  }
})

// An approval smoke:agent asked for: approved with an option and a note; the
// agent's own view of it says so.
test("Inbox: an approval approved with an option", async ({ page }) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const what = `Deploy the new model ${Date.now()}.`
  try {
    const id = await askApproval(api, what)
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const row = page.locator("table.inbox tr[data-item]", { hasText: what })
    await expect(row.locator("td.kind")).toHaveText("Approval")
    await expect(row.locator(".ask-text")).toHaveText(what)
    // its text once (the owner, 2026-11-07): the title names the agent
    await expect(row.locator(".title")).toHaveText("Approval for smoke:agent")
    expect((await row.locator("td.item").innerText()).split(what).length).toBe(
      2,
    )
    await expect(row.locator(".expires")).toHaveText(
      /^expires .+ \(in (59m|1h)\)$/,
    )
    await row.getByLabel("tonight", { exact: true }).check()
    await row.getByRole("textbox", { name: "Note" }).fill("after 22:00")
    await row.getByRole("button", { name: "Approve", exact: true }).click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      "Answered approval from smoke:agent.",
    )
    await expect(row).toHaveCount(0)
    const res = await api.get(`/v1/me/approvals/${id}`, {
      headers: bearer(sessionToken),
    })
    const { approval } = await res.json()
    expect(approval).toMatchObject({ option: "tonight", note: "after 22:00" })
    expect(approval.state).toMatch(/^(answered|approved)$/)
  } finally {
    await answerAsks(api)
    await api.dispose()
  }
})

/*
 * Someone answered first (here the owner, through the API): the page's answer
 * is refused with the server's message, and the ask is gone after the list
 * reloads.
 */
test("Inbox: an ask answered first elsewhere says so and goes", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `First ${Date.now()}`
  try {
    await openAsk(api, question(header))
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const row = page.locator("table.inbox tr[data-item]", { hasText: header })
    await expect(row.locator("button.option")).toHaveCount(2)
    const ask = (await openAsks(api)).find((a) => a.title.includes(header))
    const first = await api.post(`/v1/asks/${ask.id}/answer`, {
      headers: bearer(admin),
      data: { text: "v2" },
    })
    expect(first.ok(), await first.text()).toBe(true)
    await row.locator("button.option").first().click()
    await expect(page.locator(".toolbar .errmsg")).toHaveText(
      /already answered by the owner/,
    )
    await expect(row).toHaveCount(0)
  } finally {
    await answerAsks(api)
    await api.dispose()
  }
})

/*
 * An ask sent to another agent (agent.question_mode=agent:<id> for
 * smoke:agent): Sent To links to that agent, and its note (it cannot answer)
 * shows under the title; the owner can still answer.
 */
test("Inbox: an ask sent to another agent shows Sent To and its note", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `Routed ${Date.now()}`
  const mode = (value: string | null) =>
    api.patch("/v1/settings", {
      headers: bearer(admin),
      data: { agents: { "smoke:agent": { "agent.question_mode": value } } },
    })
  try {
    expect((await mode(`agent:${LONG.agent}`)).ok()).toBe(true)
    await openAsk(api, question(header))
    const ask = (await openAsks(api)).find((a) => a.title.includes(header))
    expect(ask.routed).toBe(`agent:${LONG.agent}`)
    const escalated = await api.post(`/v1/asks/${ask.id}/escalate`, {
      headers: bearer(longToken),
      data: { text: "not my area" },
    })
    expect(escalated.ok(), await escalated.text()).toBe(true)
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const row = page.locator("table.inbox tr[data-item]", { hasText: header })
    await expect(row.locator("td.sent-to")).toHaveText(LONG.agent)
    await expect(row.locator("td.sent-to a.id-link")).toHaveAttribute(
      "href",
      /\/agents\?agent=/,
    )
    await expect(row.locator(".note")).toHaveText(
      `Note: ${LONG.agent} cannot answer: not my area`,
    )
    await row.locator("button.option").first().click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      "Answered question from smoke:agent.",
    )
    await expect(row).toHaveCount(0)
  } finally {
    await mode(null)
    await answerAsks(api)
    await api.dispose()
  }
})

/*
 * The owner, 2026-11-17: "add filtering by agent name on inbox tab". The
 * Agent field filters by a pattern: an item's agent, or the agent an ask was
 * sent to; the filter is kept in the address and survives a reload.
 */
test("Inbox: the Agent filter by agent, the agent an ask went to, and the address", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `Filtered ${Date.now()}`
  const mode = (value: string | null) =>
    api.patch("/v1/settings", {
      headers: bearer(admin),
      data: { agents: { "smoke:agent": { "agent.question_mode": value } } },
    })
  try {
    // a question of smoke:agent's, sent to the long agent
    expect((await mode(`agent:${LONG.agent}`)).ok()).toBe(true)
    await openAsk(api, question(header))
    await signIn(page, admin)
    await openTab(page, "Inbox")
    const rows = page.locator("table.inbox tbody tr[data-item]")
    const ask = rows.filter({ hasText: header })
    const fromSmoke = rows.filter({
      hasText: 'Message from smoke:agent: "Smoke"',
    })
    await expect(ask).toHaveCount(1)
    await expect(fromSmoke).toHaveCount(1)
    const field = page.locator(".toolbar #inbox-match")
    await expect(page.locator('.toolbar label[for="inbox-match"]')).toHaveText(
      "Agent",
    )
    // the long agent: its own message, and the question sent to it
    await field.fill(LONG.agent)
    await field.press("Enter")
    await expect(page).toHaveURL(/[?&]match=live/)
    await expect(fromSmoke).toHaveCount(0)
    await expect(ask).toHaveCount(1)
    for (const agent of await rows.locator("td.agent").allInnerTexts())
      expect(["smoke:agent", LONG.agent]).toContain(agent.trim())
    await expect(
      rows.filter({ hasText: `Message from ${LONG.agent}` }),
    ).not.toHaveCount(0)
    // a pattern, typed: applied a second after the last key
    await field.fill("smoke:*")
    await expect(page).toHaveURL(/[?&]match=smoke/, { timeout: 5000 })
    await expect(fromSmoke).toHaveCount(1)
    await expect(ask).toHaveCount(1)
    for (const agent of await rows.locator("td.agent").allInnerTexts())
      expect(agent.trim()).toBe("smoke:agent")
    // kept in the address: a reload keeps it
    await page.reload()
    await expect(field).toHaveValue("smoke:*")
    await expect(fromSmoke).toHaveCount(1)
    // none matches
    await field.fill("nobody:*")
    await field.press("Enter")
    await expect(page.locator("table.inbox tbody")).toHaveText(
      "Nothing in the inbox matches nobody:*.",
    )
    // cleared: everything again
    await field.fill("")
    await field.press("Enter")
    await expect(page).not.toHaveURL(/match=/)
    await expect(fromSmoke).toHaveCount(1)
  } finally {
    await mode(null)
    await answerAsks(api)
    await api.dispose()
  }
})

/*
 * The owner, 2026-11-17: "instead of edit button on agents tab, edit on click
 * to description cell". The review before 1.0.0: Cancel's click reached the
 * cell and opened the editor again; nothing pressed Cancel in a browser.
 */
test("Agents: a click on a description edits it; Cancel and Escape go back, Save saves", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const id = "edit:agent"
  try {
    await ownAgent(api, id)
    await signIn(page, admin)
    // its row alone, wherever the table's order would put it
    await page.locator("#match").fill(id)
    await page.locator("#match").press("Enter")
    const row = page.locator(`table.agents tr[data-agent="${id}"]`)
    const cell = row.locator("td.desc")
    const field = row.getByLabel("Description")
    await expect(cell).toHaveText("an agent of one test")
    await cell.click()
    await expect(field).toBeFocused()
    await field.fill("changed")
    await row.getByRole("button", { name: "Cancel" }).click()
    await expect(field).toHaveCount(0)
    await expect(cell).toHaveText("an agent of one test")
    // the cell has the focus again: Enter edits, Escape goes back
    await expect(cell).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(field).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(field).toHaveCount(0)
    // Enter on Cancel cancels too
    await cell.click()
    await row.getByRole("button", { name: "Cancel" }).press("Enter")
    await expect(field).toHaveCount(0)
    await cell.click()
    await field.fill("edited in the browser")
    await row.getByRole("button", { name: "Save" }).click()
    await expect(field).toHaveCount(0)
    await expect(cell).toHaveText("edited in the browser")
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Saved the description of ${id}.`,
    )
  } finally {
    await api.delete(`/v1/agents/${encodeURIComponent(id)}`, {
      headers: bearer(admin),
    })
    await api.dispose()
  }
})

/*
 * The owner changes an agent's model and effort (1.4.0; the owner,
 * 2026-12-05: "make it possible to changer model/effort of the agent from
 * web ui, cli and plugin with admin token"). A row of the Agents tab has
 * a small form under the row, opened by a click on its Model cell (by a
 * Model... button until 1.4.4). Its Model and Effort are lists of
 * what OpenCode has on the agent's machine (the owner, 2026-12-06: "i want
 * model selector to be dropdown list that has all models configured on oc
 * on the machine where an agent lives, effort to be the list of configyured
 * efforts for this model"). Here against the real server: the test's agent
 * has a host that said hello and runs no plugin. The test answers the
 * form's question for the models as the plugin would; nothing answers the
 * change, so the server waits its 15 seconds and takes it back, and the
 * form shows the server's own words and stays open. A question for the
 * models that nothing answers leaves the two typed fields, with the reason.
 */
test("Agents: the model form lists the models of the agent's machine by provider and the chosen model's efforts; a change that the machine does not answer shows the server's words in the form; with no list the fields are typed", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const id = "model:agent"
  const host = `${id}:host:1`
  const waiting = async (type: string) => {
    const next = await api.get(`/v1/hosts/${host}/next?wait=0&instance=i1`, {
      headers: bearer(consumer),
    })
    expect(next.ok(), await next.text()).toBe(true)
    return (await next.json()).instructions.filter((i: any) => i.type === type)
  }
  // the plugin of the agent's machine, played: its list of models
  const answerModels = async () => {
    let asked: any
    await expect
      .poll(async () => {
        asked = (await waiting("models"))[0]
        return asked?.payload
      })
      .toEqual({ session: "ses_modelagent" })
    const done = await api.post(`/v1/hosts/${host}/events`, {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [
          {
            type: "ack",
            id: asked.id,
            ok: true,
            result: {
              // with OpenCode's status and price of a model, as the
              // plugin passes them on
              models: [
                {
                  id: "other/big",
                  name: "Big One",
                  efforts: [],
                  status: "deprecated",
                },
                {
                  id: "fake/main",
                  name: "Main",
                  efforts: ["low", "high"],
                  status: "active",
                  price: { input: 8, output: 40 },
                },
                { id: "fake/other", efforts: ["low"] },
              ],
              model: "fake/main",
              effort: "high",
            },
          },
        ],
      },
    })
    expect(done.ok(), await done.text()).toBe(true)
  }
  try {
    await ownAgent(api, id)
    // its session ran a step: the server knows its model and effort
    const step = await api.post(`/v1/hosts/${host}/events`, {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [
          {
            type: "cost",
            session: "ses_modelagent",
            usd: 0.01,
            context: 1000,
            limit: 200_000,
            model: "fake/main",
            effort: "high",
          },
        ],
      },
    })
    expect(step.ok(), await step.text()).toBe(true)
    await signIn(page, admin)
    // its row alone, wherever the table's order would put it
    await page.locator("#match").fill(id)
    await page.locator("#match").press("Enter")
    const row = page.locator(`table.agents tr[data-agent="${id}"]`)
    await expect(row.locator("td.model")).toHaveText("fake/main@high")
    const form = page.locator(`table.agents tr.model-form`)
    await expect(form).toHaveCount(0)
    // no Model... button (the owner, 2026-12-06: gone "in the next
    // release"): a click on the Model cell opens the form
    await expect(page.getByRole("button", { name: "Model..." })).toHaveCount(0)
    await row.locator("td.model").click()
    // under its row; the agent's machine is asked for its models
    await expect(form).toHaveAttribute("data-model-form", id)
    await expect(form.locator("p.reading")).toHaveText(
      "Reading OpenCode's models...",
    )
    await answerModels()
    const model = form.getByLabel("Model")
    const effort = form.getByLabel("Effort")
    // two lists: the models by provider, the session's own chosen, and
    // that model's efforts after "(default)", which is no effort
    await expect(model).toHaveJSProperty("tagName", "SELECT")
    await expect(model).toHaveValue("fake/main")
    await expect(model).toBeFocused()
    expect(
      await model
        .locator("optgroup")
        .evaluateAll((groups) =>
          groups.map((g) => [
            g.getAttribute("label"),
            [...g.querySelectorAll("option")].map((o) =>
              (o.textContent ?? "").trim(),
            ),
          ]),
        ),
    ).toEqual([
      // a model's price after it, and OpenCode's mark for a deprecated
      // one (the owner, 2026-12-06)
      ["fake", ["fake/main · $8/$40", "fake/other"]],
      ["other", ["other/big (Big One) · deprecated"]],
    ])
    await expect(effort).toHaveJSProperty("tagName", "SELECT")
    await expect(effort).toHaveValue("high")
    await expect(effort.locator("option")).toHaveText([
      "(default)",
      "low",
      "high",
    ])
    await expect(form.locator("input, datalist")).toHaveCount(0)
    const under = await form.evaluate(
      (tr) => tr.previousElementSibling?.getAttribute("data-agent") ?? "",
    )
    expect(under).toBe(id)
    // Escape in a list that is not open closes the form
    await effort.press("Escape")
    await expect(form).toHaveCount(0)
    // a click on the agent's Model cell opens the form too (the owner,
    // 2026-12-06: "i want model selection to appear on click on model
    // cell on agents tab"), and the cell says so
    const cell = row.locator("td.model")
    await expect(cell).toHaveCSS("cursor", "pointer")
    await expect(cell).toHaveAttribute(
      "title",
      "Click to set the model and effort",
    )
    await cell.click()
    await answerModels()
    await expect(model).toHaveValue("fake/main")
    // the cell again closes it; Enter on the cell opens it
    await cell.click()
    await expect(form).toHaveCount(0)
    await cell.press("Enter")
    await answerModels()
    await expect(model).toHaveValue("fake/main")
    // Enter in a list is the list's own key (Chromium opens the list on
    // it, and takes an entry of an open one): it sends nothing. Leaving
    // the list closes it again.
    await model.press("Enter")
    await model.evaluate((list: HTMLElement) => list.blur())
    await expect(form.locator(".errmsg")).toHaveCount(0)
    await expect(
      form.getByRole("button", { name: "Set", exact: true }),
    ).toBeEnabled()
    expect(await waiting("model")).toEqual([])
    // another model: an effort it does not offer becomes its default
    await model.selectOption("other/big")
    await expect(effort).toHaveValue("")
    await expect(effort.locator("option")).toHaveText(["(default)"])
    await model.selectOption("fake/other")
    await expect(effort.locator("option")).toHaveText(["(default)", "low"])
    await effort.selectOption("low")
    const set = form.getByRole("button", { name: "Set", exact: true })
    await set.click()
    // while the server waits for the agent's machine
    await expect(set).toBeDisabled()
    const refusal = form.locator(".errmsg")
    await expect(refusal).toHaveText(
      "the plugin of the agent's machine did not answer in 15 seconds: " +
        "the change was taken back, nothing is changed",
      { timeout: 30_000 },
    )
    await expect(refusal).toHaveAttribute("role", "alert")
    // the form stays, with what was chosen; the row is as it was
    await expect(model).toHaveValue("fake/other")
    await expect(effort).toHaveValue("low")
    await expect(set).toBeEnabled()
    await expect(row.locator("td.model")).toHaveText("fake/main@high")
    await expect(page.locator(".toolbar .errmsg")).toHaveCount(0)
    // nothing waits for the machine: it is not changed late
    expect(await waiting("model")).toEqual([])
    await form.getByRole("button", { name: "Cancel" }).click()
    await expect(form).toHaveCount(0)
    // nothing answers the question for the models: after the server's 10
    // seconds the two typed fields stand in, with the reason
    await row.locator("td.model").click()
    await expect(form.locator("p.typed")).toHaveText(
      "OpenCode's models could not be listed, so the model and the effort " +
        "are typed. The reason: the plugin of the agent's machine did not " +
        "answer in 10 seconds",
      { timeout: 30_000 },
    )
    await expect(model).toHaveJSProperty("tagName", "INPUT")
    await expect(model).toHaveValue("fake/main")
    await expect(model).toBeFocused()
    await expect(effort).toHaveValue("high")
    await expect(form.locator("datalist option")).toHaveAttribute(
      "value",
      "fake/main",
    )
    expect(await waiting("models")).toEqual([])
    await form.getByRole("button", { name: "Cancel" }).click()
    await expect(form).toHaveCount(0)
    /*
     * A change that the agent's machine makes, chosen in the lists (the
     * review of 1.4.4: after Set by its button the focus was not back on
     * the Model cell, since a browser takes it from a button that is
     * disabled; and Set is not to be had before a model is chosen).
     */
    await cell.click()
    await answerModels()
    await model.selectOption("fake/other")
    await effort.selectOption("low")
    await set.click()
    let change: any
    await expect
      .poll(async () => {
        change = (await waiting("model"))[0]
        return change?.payload
      })
      .toEqual({
        session: "ses_modelagent",
        model: "fake/other",
        effort: "low",
      })
    const made = await api.post(`/v1/hosts/${host}/events`, {
      headers: bearer(consumer),
      data: {
        instance: "i1",
        events: [
          {
            type: "ack",
            id: change.id,
            ok: true,
            result: { changed: true, model: "fake/other", effort: "low" },
          },
        ],
      },
    })
    expect(made.ok(), await made.text()).toBe(true)
    await expect(form).toHaveCount(0)
    await expect(row.locator("td.model")).toHaveText("fake/other@low")
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Set the model of ${id} to fake/other@low.`,
    )
    await expect(cell).toBeFocused()
    // Escape on the cell closes an open form, as a click on it does
    await cell.press("Enter")
    await answerModels()
    await expect(model).toHaveJSProperty("tagName", "SELECT")
    await cell.focus()
    await cell.press("Escape")
    await expect(form).toHaveCount(0)
  } finally {
    await api.delete(`/v1/agents/${encodeURIComponent(id)}`, {
      headers: bearer(admin),
    })
    await api.dispose()
  }
})

/*
 * The owner, 2026-11-17, after 1.0.0 was published ("fold that in 1.0.0";
 * "the sort arrow need to sit on the right of the text in 5 px"): the arrow
 * comes right after its heading's text, 5 px from it, at the middle of the
 * cell's height, on every table; not at the cell's right edge.
 */
test("the sort arrow sits to the right of its heading's text, 5 px from it", async ({
  page,
}) => {
  await signIn(page, admin)
  const places = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#frame thead th.sortable")].map((th) => {
        const button = th.querySelector("button.sort") as HTMLElement
        const arrow = th.querySelector(".arrow") as HTMLElement
        const at = arrow.getBoundingClientRect()
        // the heading's text: what the button holds before the arrow
        const range = document.createRange()
        range.setStart(button, 0)
        range.setEndBefore(arrow)
        const last = [...range.getClientRects()].at(-1)!
        const cell = th.getBoundingClientRect()
        const round = (n: number) => Math.round(n * 10) / 10
        return {
          name: (button.textContent ?? "").trim(),
          gap: round(at.left - last.right),
          off: round(at.top + at.height / 2 - (cell.top + cell.height / 2)),
          size: [round(at.width), round(at.height)],
          flow: getComputedStyle(arrow).position,
        }
      }),
    )
  for (const tab of ["Agents", "Inbox", "Messages", "Wakes", "Costs"]) {
    if (tab !== "Agents") await openTab(page, tab)
    const found = await places()
    expect(found.length, tab).toBeGreaterThan(1)
    for (const p of found) {
      const where = `${tab}: ${p.name}`
      expect(Math.abs(p.gap - 5), `${where}: ${p.gap} px after`).toBeLessThan(1)
      expect(
        Math.abs(p.off),
        `${where}: ${p.off} px off the middle`,
      ).toBeLessThan(1)
      expect(p.size, where).toEqual([8, 8])
      // the owner's rule: placed by the cell (its room is the next test's)
      expect(p.flow, where).toBe("absolute")
    }
  }
})

/*
 * The owner, 2026-11-17: "sorting indicator should be considered in minimal
 * width of a table col (eg it sholdnt be cut off with too narrow cols and it
 * shgouldnt go beyoud righ padding of header cell)", and "make sure sorting
 * mark is not cut off or overlaps right padding when text in th is aligned
 * right". A heading keeps room for its arrow after its text, so a column is
 * never narrower than its heading with the arrow, and the arrow ends before
 * the cell's right padding (8 px, as every cell's): on every tab, in
 * headings aligned left and right, at 1280 px and in a narrow window, where
 * the columns are as narrow as they get. Before, the arrow of a column as
 * narrow as its heading reached 5 px past the cell's padding, into the next
 * cell; in a right-aligned heading it always did.
 */
test("the sort arrow has room in its heading: never in the cell's right padding", async ({
  page,
}) => {
  await signIn(page, admin)
  const places = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#frame thead th.sortable")].map((th) => {
        const button = th.querySelector("button.sort") as HTMLElement
        const arrow = th.querySelector(".arrow") as HTMLElement
        const at = arrow.getBoundingClientRect()
        const cell = th.getBoundingClientRect()
        const style = getComputedStyle(th)
        const pad = Number.parseFloat(style.paddingRight)
        // where the cell's right padding starts
        const inner =
          cell.right - Number.parseFloat(style.borderRightWidth) - pad
        // the heading's lines of text: the widest, and the last one's end
        const range = document.createRange()
        range.setStart(button, 0)
        range.setEndBefore(arrow)
        const lines = [...range.getClientRects()]
        const text = Math.max(...lines.map((r) => r.width))
        const round = (n: number) => Math.round(n * 10) / 10
        return {
          name: (button.textContent ?? "").trim(),
          align: style.textAlign,
          pad,
          past: round(at.right - inner),
          gap: round(at.left - lines.at(-1)!.right),
          // the cell's width inside its padding, less its text and arrow
          spare: round(inner - cell.left - pad - text - 5 - at.width),
        }
      }),
    )
  const tabs = [
    "Hosts",
    "Agents",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "Costs",
    "History",
  ]
  const rights = new Set<string>()
  for (const width of [1280, 700]) {
    await page.setViewportSize({ width, height: 800 })
    for (const tab of tabs) {
      await openTab(page, tab)
      if (tab === "Costs") {
        // an agent's days: a table of its own, with amounts at the right
        const days = page
          .locator('table.costs tr[data-agent="smoke:agent"] > td.actions')
          .getByRole("button", { name: "Days", exact: true })
        if ((await days.getAttribute("aria-expanded")) !== "true")
          await days.click()
        await expect(days).toHaveAttribute("aria-expanded", "true")
      }
      const found = await places()
      if (["Agents", "Inbox", "Messages", "Wakes", "Costs"].includes(tab))
        expect(found.length, tab).toBeGreaterThan(1)
      for (const p of found) {
        const where = `${width} px, ${tab}: ${p.name} (${p.align})`
        if (p.align === "right") rights.add(`${tab}: ${p.name}`)
        expect(p.pad, where).toBe(8)
        expect(
          p.past,
          `${where}: the arrow ends ${p.past} px into the padding`,
        ).toBeLessThan(1)
        expect(
          Math.abs(p.gap - 5),
          `${where}: ${p.gap} px after the text`,
        ).toBeLessThan(1)
        expect(
          p.spare,
          `${where}: ${p.spare} px for the text and the arrow`,
        ).toBeGreaterThan(-1)
      }
    }
  }
  // headings aligned right were among them: the amounts of Costs
  expect([...rights]).toEqual(
    expect.arrayContaining(["Costs: Today", "Costs: Total"]),
  )
})

/*
 * The owner, 2026-11-17: "make table header cell hilight entirely when hover
 * (showing it can sort)": on the Agents tab the heading row is two lines tall
 * ("Last Active" wraps), so a one-line button lit only the middle of a cell.
 * The cell itself lights up, at its very corner too, and a click there sorts.
 */
test("Agents: a sortable heading lights up whole on hover, and sorts from its corner", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  await openTab(page, "Agents")
  const model = page.locator("table.agents thead th", { hasText: "Model" })
  const plain = page.locator("table.agents thead th").last()
  const box = (await model.boundingBox())!
  const button = (await model.locator("button.sort").boundingBox())!
  const background = (th: typeof model) =>
    th.evaluate((e) => getComputedStyle(e).backgroundColor)
  const idle = await background(model)
  expect(idle).toBe(await background(plain))
  // the cell's top left corner, and its bottom right one
  for (const [x, y] of [
    [box.x + 2, box.y + 2],
    [box.x + box.width - 2, box.y + box.height - 2],
  ] as const) {
    await page.mouse.move(x, y)
    await expect.poll(() => background(model)).not.toBe(idle)
    expect(
      await model.evaluate((e) => getComputedStyle(e).cursor),
      "a pointer over the whole cell",
    ).toBe("pointer")
    await page.mouse.move(0, 0)
    await expect.poll(() => background(model)).toBe(idle)
  }
  // the case the owner saw: the row is taller than the heading's one line
  expect(box.height - button.height).toBeGreaterThan(10)
  // by the keyboard, the focus ring goes around the whole cell
  await model.locator("button.sort").focus()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Shift+Tab")
  expect(
    await model.evaluate((e) => getComputedStyle(e).outlineStyle),
    "the cell's focus ring",
  ).toBe("solid")
  await page.mouse.move(0, 0)
  // a heading that does not sort stays as it is
  const plainBox = (await plain.boundingBox())!
  await page.mouse.move(plainBox.x + 2, plainBox.y + 2)
  expect(await background(plain)).toBe(idle)
  // a click at the corner sorts by that column, and again reverses it
  await page.mouse.click(box.x + 2, box.y + 2)
  await expect(model).toHaveAttribute("aria-sort", "ascending")
  await page.mouse.click(box.x + 2, box.y + 2)
  await expect(model).toHaveAttribute("aria-sort", "descending")
  // back to the default, for the tests that follow
  await page.evaluate(() => localStorage.removeItem("autocode.sort.agents"))
})

/*
 * The owner, 2026-11-17: "close all button should close only sessions visible
 * (considering filter if any)": a message that came after the page last
 * loaded is not shown yet, so Close All leaves it open. The page's clock is
 * paused, so its 10 s refresh cannot show it first.
 */
test("Inbox: Close All leaves open what the page does not show yet", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const own = "smoke:close-shown"
  const token = await ownAgent(api, own)
  const send = (subject: string) =>
    api.post("/v1/messages", {
      headers: bearer(token),
      data: { to: "owner", subject, text: "x" },
    })
  try {
    expect((await send("Shown one")).status()).toBe(201)
    expect((await send("Shown two")).status()).toBe(201)
    await page.clock.install()
    await signIn(page, admin)
    await page.goto(`/inbox?match=${encodeURIComponent(own)}`)
    const rows = page.locator("table.inbox tbody tr[data-item]")
    await expect(rows.filter({ hasText: "Shown" })).toHaveCount(2)
    // no refresh from now on
    await page.clock.pauseAt(new Date(Date.now() + 1000))
    expect((await send("Came later")).status()).toBe(201)
    page.once("dialog", (dialog) => dialog.accept())
    const closed = page.waitForResponse((r) =>
      r.url().includes("/v1/inbox/close-all"),
    )
    await page.locator(".toolbar button.close-all").click()
    expect((await (await closed).json()).closed).toBe(2)
    const open = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items.filter((i: any) => i.agent === own)
    expect(open.map((i: any) => i.title)).toEqual([
      `Message from ${own}: "Came later"`,
    ])
  } finally {
    await api.post("/v1/inbox/close-all", {
      headers: bearer(admin),
      params: { match: own },
    })
    await api.delete(`/v1/agents/${own}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * The owner, 2026-11-17: "closed checkbox should not hide active messages".
 * With more than 25 closed items, newer than an open one, Closed on still
 * lists the open item (it was behind the "..." row); newest first.
 */
test("Inbox: with Closed on, an open item shows past 25 newer closed ones", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `Open among closed ${Date.now()}`
  const token = await ownAgent(api, "smoke:closed-box")
  try {
    const open = await api.post("/v1/messages", {
      headers: bearer(token),
      data: { to: "owner", subject: header, text: "Still open." },
    })
    expect(open.status(), await open.text()).toBe(201)
    for (let n = 0; n < 27; n++) {
      const sent = await api.post("/v1/messages", {
        headers: bearer(token),
        data: { to: "owner", subject: `Closed ${n} ${header}`, text: "x" },
      })
      expect(sent.status(), await sent.text()).toBe(201)
    }
    const items = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items.filter(
      (i: any) => i.title.includes(`Closed `) && i.title.includes(header),
    )
    for (const i of items)
      await api.post(`/v1/inbox/${i.id}/close`, { headers: bearer(admin) })
    await signIn(page, admin)
    await openTab(page, "Inbox")
    await page.locator("#show-closed").check()
    const rows = page.locator("table.inbox tbody tr[data-item]")
    await expect(rows.filter({ hasText: `Closed 26 ${header}` })).toHaveCount(1)
    // newest first: the last closed one heads the list
    await expect(rows.first()).toContainText(`Closed 26 ${header}`)
    // the open one shows too, though 27 newer closed ones came after it
    const still = rows.filter({ hasText: `"${header}"` })
    await expect(still).toHaveCount(1)
    await expect(still).not.toHaveClass(/closed/)
    await expect(page.locator("table.inbox tr.more-rows")).toHaveCount(1)
  } finally {
    await api.post("/v1/inbox/close-all", {
      headers: bearer(admin),
      params: { match: "smoke:closed-box" },
    })
    await api.delete("/v1/agents/smoke:closed-box", { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * The owner, 2026-11-17: "on inbox i want close all button". Close All, with
 * the Agent filter on an agent of the test's own: its messages and alerts
 * close after the confirmation, its ask stays, and the other agents' items
 * are not touched.
 */
test("Inbox: Close All closes the listed messages and alerts; asks and other agents' items stay", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const header = `CloseAll ${Date.now()}`
  const own = "smoke:close-all"
  const token = await ownAgent(api, own)
  try {
    for (const subject of [`${header} a`, `${header} b`]) {
      const sent = await api.post("/v1/messages", {
        headers: bearer(token),
        data: { to: "owner", subject, text: "Close me." },
      })
      expect(sent.status(), await sent.text()).toBe(201)
    }
    const asked = await api.post("/v1/me/approvals", {
      headers: bearer(token),
      data: { text: `${header}: may I?` },
    })
    expect(asked.ok(), await asked.text()).toBe(true)
    await signIn(page, admin)
    await page.goto(`/inbox?match=${encodeURIComponent(own)}`)
    const rows = page.locator("table.inbox tbody tr[data-item]")
    await expect(rows.filter({ hasText: header })).toHaveCount(3)
    page.once("dialog", async (dialog) => {
      expect(dialog.message()).toContain(`of ${own}?`)
      expect(dialog.message()).toContain(
        "Questions, permissions and approvals stay open.",
      )
      await dialog.accept()
    })
    await page.locator(".toolbar button.close-all").click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      /^Closed \d+ items?\.$/,
    )
    // only the approval of this test is left of its items
    await expect(rows.filter({ hasText: header })).toHaveCount(1)
    await expect(
      rows.filter({ hasText: header }).locator("td.kind"),
    ).toHaveText("Approval")
    // the other agents' items are still there
    const others = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items.filter((i: any) => i.agent === "smoke:agent")
    expect(others.length).toBeGreaterThan(0)
    const long = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items.filter((i: any) => i.agent === LONG.agent)
    expect(long.length).toBeGreaterThan(0)
  } finally {
    await answerAsks(api)
    await api.delete(`/v1/agents/${own}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * The Inbox with a question, a permission and an approval open: it fits 1280
 * px (at 1024 px it may scroll inside the frame, never the window); its
 * buttons are in Title Case (an option is the agent's words) and their text
 * is 15 px.
 */
test("Inbox: the layout with a question, a permission and an approval at 1280 and 1024", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const stamp = Date.now()
  try {
    await openAsk(api, question(`Layout ${stamp}`))
    await openAsk(api, permission(`rm -rf layout-${stamp}`))
    await askApproval(api, `Approve the layout ${stamp}.`)
    await signIn(page, admin)
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      await openTab(page, "Inbox")
      const asks = page.locator("table.inbox tr[data-item]", {
        hasText: String(stamp),
      })
      await expect(asks).toHaveCount(3)
      const over = await overflow(page)
      if (width === 1280)
        expect(over, `${width}`).toEqual({ frame: 0, page: 0 })
      else expect(over.page, `${width}`).toBe(0)
      const buttons = await asks
        .locator("button:not(.option)")
        .evaluateAll((all) =>
          all.map((b) => ({
            text: (b.textContent ?? "").trim(),
            size: getComputedStyle(b).fontSize,
          })),
        )
      // newest first (the owner, 2026-11-17): the approval, the
      // permission, then the question
      expect(buttons.map((b) => b.text)).toEqual([
        "Approve",
        "Reject",
        "Allow Once",
        "Allow Always",
        "Reject",
        "Answer",
      ])
      for (const b of buttons) {
        expect(titleCase(b.text), b.text).toBe(true)
        expect(b.size, b.text).toBe("15px")
      }
      const sizes = await asks
        .locator('.ask-text, .action, .resources, label, input[type="text"]')
        .evaluateAll((all) => [
          ...new Set(all.map((e) => getComputedStyle(e).fontSize)),
        ])
      expect(sizes, `${width}`).toEqual(["15px"])
    }
  } finally {
    await answerAsks(api)
    await api.dispose()
  }
})

/*
 * Jobs (tier 0f): the owner sets a job through the Set a Job form, on an
 * online host (machine and folder); the job shows where it runs, its model,
 * trigger, next run and destination; the server's message when it refuses.
 */
test("Jobs: a job set through the form on the fixture's host", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `smoke-form-${Date.now()}`
  try {
    // The fixture's host has no plugin: an empty report says it is there.
    const seen = await api.post("/v1/hosts/smoke:host:1/events", {
      headers: bearer(consumer),
      data: { instance: "i1", events: [] },
    })
    expect(seen.ok(), await seen.text()).toBe(true)
    await signIn(page, admin)
    await openTab(page, "Jobs")
    const form = page.locator("details.panel")
    await form.locator("summary", { hasText: "Set a Job" }).click()
    await expect(page.getByLabel("To", { exact: true })).toHaveValue("owner")
    await expect(page.getByLabel("Time Limit", { exact: true })).toHaveValue(
      "1h",
    )
    await expect(page.getByLabel("Run Cap", { exact: true })).toHaveValue("off")
    await expect(page.getByLabel("Delete Session")).toBeChecked()
    await page.getByLabel("Name", { exact: true }).fill(name)
    await page
      .getByLabel("Host", { exact: true })
      .selectOption({ label: "smoke — /work" })
    await page.getByLabel("Model", { exact: true }).fill("test/model")
    await page.getByLabel("Prompt", { exact: true }).fill("Report.")
    await page.getByLabel("Trigger", { exact: true }).fill("idle 30m")
    const set = form.getByRole("button", { name: "Set Job", exact: true })
    await set.click()
    await expect(form.locator(".errmsg")).toHaveText(
      /every, at, cron or fire-only/,
    )
    await page.getByLabel("Trigger", { exact: true }).fill("every 1h")
    await page.getByLabel("Run Cap", { exact: true }).fill("2")
    await set.click()
    await expect(form.locator(".notice")).toHaveText(`Set job ${name}.`)
    const row = page.locator(`table.jobs tr[data-job="${name}"]`)
    await expect(row.locator("td.where")).toHaveText("smoke /work")
    // a model as on the Agents tab: provider/model, the provider in grey;
    // no variant, so no @ and no effort after it (1.4.0: the effort has no
    // column of its own)
    await expect(row.locator("td.model code")).toHaveText("test/model")
    await expect(row.locator("td.model .provider")).toHaveText("test/")
    await expect(row.locator("td.model .at")).toHaveCount(0)
    await expect(row.locator("td.effort")).toHaveCount(0)
    // nothing spent today (1.4.0: the Cost Today column)
    await expect(row.locator("td.today")).toHaveText("$0.00")
    await expect(row.locator("td.trigger")).toHaveText("every 1h")
    await expect(row.locator("td.next")).toHaveText(/\(in (59m|1h)\)$/)
    await expect(row.locator("td.to")).toHaveText("owner")
    await expect(row.locator("td.last")).toHaveText("—")
    const res = await api.get("/v1/jobs", { headers: bearer(admin) })
    const job = (await res.json()).jobs.find((j: any) => j.name === name)
    expect(job).toMatchObject({ run_usd: 2, delete_session: true })
  } finally {
    await deleteJob(api, name)
    await api.dispose()
  }
})

/*
 * A job's runs are a sub-row of its row (1.4.0; the owner, 2026-12-05: "make
 * job runs appear as expanding sub-row on each job row, similar to task
 * expansion on [another project's] web ui", "for each job and run show its
 * prompt"): a click on the job's row opens a row under it with the job's
 * prompt and its runs; there is no table of every job's runs any more. Run
 * asks for the run's text and starts a run with it (the owner, 2026-12-05:
 * "rename run now button to run and ask for prompt only when we click it"; the
 * fixture's host has no plugin, so the run stays starting); its row shows in
 * the sub-row, with the model and, after an @, the effort it started with (the
 * owner, 2026-11-28: "also, display model/effort in runs table"; 2026-12-05:
 * "in model col after @ sign"); the job's Last Run links to it and opens it; a
 * second Run is refused while it runs; the open job is open again after a
 * reload.
 */
test("Jobs: a job's row opens its prompt and its runs; Run asks for the text and starts a run; a second one is refused", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `smoke-run-${Date.now()}`
  try {
    await setJob(api, name, { variant: "high" })
    await signIn(page, admin)
    await openTab(page, "Jobs")
    const row = page.locator(`table.jobs tr[data-job="${name}"]`)
    await expect(page.locator("table.runs")).toHaveCount(0)
    await expect(page.getByLabel("Job", { exact: true })).toHaveCount(0)
    await expect(row).toHaveAttribute("aria-expanded", "false")
    await expect(row).toHaveCSS("cursor", "pointer")
    // a click on the row, away from its buttons, opens the row under it
    await row.locator("td.trigger").click()
    await expect(row).toHaveAttribute("aria-expanded", "true")
    const sub = page.locator(`table.jobs tr.detail[data-detail="${name}"]`)
    await expect(sub.locator("h3")).toHaveText(["Prompt", "Runs"])
    await expect(sub.locator("pre.prompt")).toHaveText(
      "Report on the smoke test.",
    )
    // across the table, under its job's row, on the soft background
    expect(
      await sub.evaluate(
        (tr, job) =>
          tr.previousElementSibling?.getAttribute("data-job") === job &&
          tr.querySelector("td")?.getAttribute("colspan") === "10",
        name,
      ),
    ).toBe(true)
    await expect(sub.locator("table.runs tbody")).toHaveText("No runs yet.")
    await expect(page.locator("table.runs thead th")).toHaveText([
      "Run",
      "Started By",
      "Model",
      "State",
      "Started",
      "Ended",
      "Cost",
      "Result",
      "Reason",
      "",
    ])
    // the job's own cells: its effort after a grey @, no Effort column
    await expect(row.locator("td.model code")).toHaveText("test/model@high")
    expect(
      await row.locator("td.model code").evaluate((code) => {
        const color = (sel: string) =>
          getComputedStyle(code.querySelector(sel)!).color
        return (
          color(".at") === color(".provider") &&
          color(".effort") === color(".slug") &&
          color(".at") !== color(".slug")
        )
      }),
    ).toBe(true)
    await expect(page.locator("table.jobs > thead th")).toHaveText([
      "Name",
      "Where",
      "Model",
      "Trigger",
      "Next",
      "To",
      "Last Run",
      "Cost Today",
      "Set By",
      "",
    ])
    // Run asks for the text; its button does not close the row. No field
    // stands in the row any more.
    await expect(row.locator("td.actions input")).toHaveCount(0)
    const asked: string[] = []
    page.once("dialog", (dialog) => {
      asked.push(`${dialog.type()}: ${dialog.message()}`)
      void dialog.accept("Now.")
    })
    await row.getByRole("button", { name: "Run", exact: true }).click()
    expect(asked).toEqual([
      `prompt: Run job ${name} now?\n\nText to add to the job's prompt ` +
        "for this run (optional):",
    ])
    const notice = page.locator(".toolbar .notice")
    await expect(notice).toHaveText(
      new RegExp(`^Started run ${name}:\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d\\.$`),
    )
    const id = (await notice.textContent())!.slice("Started run ".length, -1)
    await expect(row).toHaveAttribute("aria-expanded", "true")
    const run = sub.locator(`table.runs tr[data-run="${id}"]`)
    await expect(run.locator("td.state")).toHaveText(/^(Starting|Running)$/)
    await expect(run.locator("td.by")).toHaveText("owner")
    // what it started with, shown as on the jobs' table
    await expect(run.locator("td.model code")).toHaveText("test/model@high")
    await expect(run.locator("td.model code .provider")).toHaveText("test/")
    await expect(run.locator("td.model code .effort")).toHaveText("high")
    // the job set again with another model and prompt: this run keeps its
    // own model; the sub-row shows the job's prompt as it is now
    await setJob(api, name, { model: "test/other", prompt: "Count it." })
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(row.locator("td.model code")).toHaveText("test/other")
    await expect(sub.locator("> td > pre.prompt")).toHaveText("Count it.")
    await expect(run.locator("td.model code")).toHaveText("test/model@high")
    await expect(row.locator("td.last")).toHaveText(/^(Starting|Running) /)
    // the Last Run link opens that run under its row: the prompt it was
    // sent (none yet: its session never starts here), its text, its result
    await row.locator("td.last a.run-link").click()
    await expect(page).toHaveURL(/\/jobs\?run=/)
    await expect(run).toHaveClass(/\bhighlight\b/)
    await expect(run).toHaveAttribute("aria-expanded", "true")
    const opened = sub.locator(`tr.run-detail[data-run-detail="${id}"]`)
    await expect(opened.locator("h3")).toHaveText([
      "Prompt",
      "Added Text",
      "Result",
    ])
    await expect(opened.locator("p.none").first()).toHaveText(
      "Not sent yet: its session starts.",
    )
    await expect(opened.locator("pre.prompt")).toHaveText("Now.")
    // a click on the run's row closes it; the next opens it again
    await run.locator("td.state").click()
    await expect(opened).toHaveCount(0)
    await run.locator("td.state").click()
    await expect(opened).toHaveCount(1)
    // Cancel in the dialog starts nothing; OK with no text asks the server
    page.once("dialog", (dialog) => void dialog.dismiss())
    await row.getByRole("button", { name: "Run", exact: true }).click()
    await expect(page.locator(".toolbar .errmsg")).toHaveCount(0)
    page.once("dialog", (dialog) => void dialog.accept(""))
    await row.getByRole("button", { name: "Run", exact: true }).click()
    await expect(page.locator(".toolbar .errmsg")).toHaveText(
      new RegExp(`job ${name} is running: ${id}|started this minute`),
    )
    // the job is open again after a reload
    await page.reload()
    await expect(sub.locator("table.runs tr[data-run]")).toHaveCount(1)
    await expect(row).toHaveAttribute("aria-expanded", "true")
    // and a click on its row closes it
    await row.locator("td.trigger").click()
    await expect(sub).toHaveCount(0)
    await expect(page.locator("table.runs")).toHaveCount(0)
  } finally {
    await deleteJob(api, name)
    await api.dispose()
  }
})

/*
 * 1.6.0 (the owner, 2026-12-19, of a second job that was to be defined only
 * so that two runs could work at once: "cant we just allow multiple runs of
 * the same job in parallel?"): Runs at a Time in the job's form; a job with
 * more than one says under its Last Run how many of its runs work; a run
 * past that is refused with the runs that work (the fixture's host has no
 * plugin, so the runs stay starting).
 */
test("Jobs: Runs at a Time lets a job have several runs at once; its row says how many work; a run past that is refused", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `smoke-pool-${Date.now()}`
  try {
    await setJob(api, name)
    await signIn(page, admin)
    await openTab(page, "Jobs")
    const row = page.locator(`table.jobs tr[data-job="${name}"]`)
    const places = row.locator("td.last .places")
    // one at a time, as every job without it: the row says nothing of it
    await expect(places).toHaveCount(0)
    await row.getByRole("button", { name: "Edit", exact: true }).click()
    const form = page.locator("details.panel")
    const most = page.getByLabel("Runs at a Time", { exact: true })
    await expect(most).toHaveValue("1")
    await most.fill("2")
    await form.getByRole("button", { name: "Set Job", exact: true }).click()
    await expect(form.locator(".notice")).toHaveText(`Changed job ${name}.`)
    await expect(places).toHaveText("0 of 2 running")
    // under the last run's cell, in the muted color
    await expect(places).toHaveCSS("display", "block")
    for (const n of [1, 2]) {
      page.once("dialog", (dialog) => void dialog.accept(""))
      await row.getByRole("button", { name: "Run", exact: true }).click()
      await expect(places).toHaveText(`${n} of 2 running`)
    }
    await expect(page.locator(".toolbar .errmsg")).toHaveCount(0)
    // the third is refused, with the runs that work and the limit
    page.once("dialog", (dialog) => void dialog.accept(""))
    await row.getByRole("button", { name: "Run", exact: true }).click()
    await expect(page.locator(".toolbar .errmsg")).toHaveText(
      new RegExp(
        `^job ${name} has 2 runs at work, its most \\(max_runs 2\\): `,
      ),
    )
    const res = await api.get(`/v1/runs?job=${name}`, {
      headers: bearer(admin),
    })
    const ids: string[] = (await res.json()).runs.map((r: any) => r.id)
    expect(ids.length).toBe(2)
    // each has an ID of its own: a second one of a minute has .2 at its end
    expect(new Set(ids).size).toBe(2)
    for (const id of ids)
      expect(id).toMatch(
        new RegExp(`^${name}:\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d(\\.2)?$`),
      )
    const job = (
      await (await api.get("/v1/jobs", { headers: bearer(admin) })).json()
    ).jobs.find((j: any) => j.name === name)
    expect(job).toMatchObject({ max_runs: 2, running: 2 })
    // (the review before 1.6.0) one at a time again while both work:
    // the row still says that two do
    await row.getByRole("button", { name: "Edit", exact: true }).click()
    await expect(most).toHaveValue("2")
    await most.fill("1")
    await form.getByRole("button", { name: "Set Job", exact: true }).click()
    await expect(form.locator(".notice")).toHaveText(`Changed job ${name}.`)
    await expect(places).toHaveText("2 of 1 running")
  } finally {
    await deleteJob(api, name)
    await api.dispose()
  }
})

/*
 * Edit fills the Set a Job form with the job; Set Job sets what was changed
 * in the form and nothing else (1.6.7: an agent that changes its job while
 * the form is open does not lose that). The job's row, once open, says when
 * it was last changed, and by whom. Delete asks first, then the job is gone.
 */
test("Jobs: Edit fills the form and sets only what was changed in it; Delete asks first", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `smoke-edit-${Date.now()}`
  try {
    await setJob(api, name, {
      description: "Edited by the smoke test",
      trigger: "every 2h",
      run_usd: 3,
      delete_session: false,
    })
    await signIn(page, admin)
    await openTab(page, "Jobs")
    const row = page.locator(`table.jobs tr[data-job="${name}"]`)
    await row.getByRole("button", { name: "Edit", exact: true }).click()
    const form = page.locator("details.panel")
    await expect(form).toHaveAttribute("open", "")
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue(name)
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue(
      "Edited by the smoke test",
    )
    await expect(page.getByLabel("Host", { exact: true })).toHaveValue(
      "smoke:host:1",
    )
    await expect(page.getByLabel("Trigger", { exact: true })).toHaveValue(
      "every 2h",
    )
    await expect(page.getByLabel("Run Cap", { exact: true })).toHaveValue("3")
    await expect(page.getByLabel("Delete Session")).not.toBeChecked()
    await expect(form.locator(".buttons span.muted")).toHaveText(
      `Only what you change is set; the rest of ${name} stays as it is.`,
    )
    // the job changes elsewhere while the form is open
    const meanwhile = await api.patch(`/v1/jobs/${name}`, {
      headers: bearer(admin),
      data: { timeout: "45m", run_usd: 4 },
    })
    expect(meanwhile.status()).toBe(200)
    await page.getByLabel("Trigger", { exact: true }).fill("every 3h")
    await form.getByRole("button", { name: "Set Job", exact: true }).click()
    await expect(form.locator(".notice")).toHaveText(`Changed job ${name}.`)
    await expect(row.locator("td.trigger")).toHaveText("every 3h")
    const one = await api.get(`/v1/jobs/${name}`, { headers: bearer(admin) })
    expect((await one.json()).job).toMatchObject({
      trigger: "every 3h",
      timeout: "45m",
      run_usd: 4,
      description: "Edited by the smoke test",
      delete_session: false,
      changed_by: "owner",
    })
    await row.locator("td.trigger").click()
    await expect(
      page.locator(`table.jobs tr[data-detail="${name}"] p.changed`),
    ).toHaveText(
      /^Last changed \d\d-\w{3}-\d\d \d\d:\d\d:\d\d \S+ by the owner\.$/,
    )
    const asked: string[] = []
    page.once("dialog", (dialog) => {
      asked.push(dialog.message())
      void dialog.dismiss()
    })
    const remove = row.getByRole("button", { name: "Delete", exact: true })
    await remove.click()
    await expect.poll(() => asked.length).toBe(1)
    expect(asked[0]).toBe(`Delete job ${name}?\n\nIts runs' history stays.`)
    await expect(row).toHaveCount(1)
    page.once("dialog", (dialog) => void dialog.accept())
    await remove.click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Deleted job ${name}.`,
    )
    await expect(row).toHaveCount(0)
  } finally {
    await deleteJob(api, name)
    await api.dispose()
  }
})

// The dialogs of one click, answered in their order (null: Cancel); what
// each asked, and the value it offered.
async function answering(
  page: Page,
  answers: (string | null)[],
  click: () => Promise<void>,
) {
  const asked: { message: string; value: string }[] = []
  const answer = (dialog: Dialog) => {
    const text = answers[asked.length]
    asked.push({ message: dialog.message(), value: dialog.defaultValue() })
    void (text === null || text === undefined
      ? dialog.dismiss()
      : dialog.accept(text))
  }
  page.on("dialog", answer)
  try {
    await click()
    await expect.poll(() => asked.length).toBe(answers.length)
  } finally {
    page.off("dialog", answer)
  }
  return asked
}

/*
 * 1.8.0 (the owner, 2026-12-27: "a", to batches of runs): the batches under
 * the jobs. A batch of three texts for a job on a host of the test's own,
 * which has no plugin, so its runs stay starting: how far it is and what it
 * spent of its ceiling; a line for each run that started; Change (both
 * questions, and the server's refusal in the toolbar); Cancel Rest; Cancel
 * All. Refresh reads the batches too. The owner cancelled it: no alert.
 */
test("Jobs: a batch shows how far it is and opens a line for each run; Change, Cancel Rest and Cancel All", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `smoke-batch-${Date.now()}`
  const host = "smoke:batch:1"
  try {
    const hello = await api.post(`/v1/hosts/${host}/hello`, {
      headers: bearer(consumer),
      data: { instance: "i-batch", machine: "smoke", directory: "/work/batch" },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    await setJob(api, name, { host, max_runs: 2, run_usd: 5 })
    await signIn(page, admin)
    await openTab(page, "Jobs")
    const started = await api.post(`/v1/jobs/${name}/batch`, {
      headers: bearer(admin),
      data: { texts: ["Seed 1.", "Seed 2.", "Seed 3."], at_once: 2, usd: 20 },
    })
    expect(started.status(), await started.text()).toBe(201)
    const id: string = (await started.json()).batch.id
    const now = async () =>
      (
        await (
          await api.get(`/v1/batches/${id}`, { headers: bearer(admin) })
        ).json()
      ).batch
    // a run a second starts, two at a time
    await expect
      .poll(async () => (await now()).working, { timeout: 10_000 })
      .toBe(2)
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    const row = page.locator(`table.batches tr[data-batch="${id}"]`)
    // (by Refresh: the list's own next reading is 10 s after the page's)
    await expect(row).toBeVisible({ timeout: 4000 })
    // the job's own row counts the batch's runs
    const places = page.locator(
      `table.jobs tr[data-job="${name}"] td.last .places`,
    )
    await expect(places).toHaveText("2 of 2 running")
    await expect(page.locator("#frame h2")).toHaveText(["Batches"])
    await expect(page.locator("table.batches > thead th")).toHaveText([
      "Batch",
      "Job",
      "Started By",
      "State",
      "Runs",
      "Cost",
      "Started",
      "Ended",
      "",
    ])
    const progress = row.locator("td.progress")
    const buttons = row.locator("td.actions button")
    await expect(row.locator("td.name code")).toHaveText(id)
    await expect(row.locator("td.by")).toHaveText("owner")
    await expect(row.locator("td.state")).toHaveText("Working")
    await expect(progress).toContainText("0 of 3 over, 2 at work, 1 waiting")
    await expect(progress.locator(".muted")).toHaveText("at most 2 at a time")
    await expect(row.locator("td.num")).toHaveText("$0.00 of $20.00")
    await expect(buttons).toHaveText(["Change", "Cancel Rest", "Cancel All"])
    // a click on the row opens a line for each run that started
    await expect(row).toHaveAttribute("aria-expanded", "false")
    await row.locator("td.state").click()
    await expect(row).toHaveAttribute("aria-expanded", "true")
    const sub = page.locator(`table.batches tr.detail[data-detail="${id}"]`)
    await expect(sub.locator("thead th")).toHaveText([
      "No.",
      "Run",
      "State",
      "Cost",
      "Text",
      "Result",
    ])
    const runs: string[] = (await now()).runs
      .map((r: any) => r.run)
      .filter(Boolean)
    expect(runs.length).toBe(2)
    const lines = sub.locator("tr[data-line]")
    await expect(lines).toHaveCount(2)
    for (const [i, run] of runs.entries())
      await expect(lines.nth(i).locator("td")).toHaveText([
        String(i + 1),
        run,
        "Starting",
        "$0.00",
        `Seed ${i + 1}.`,
        "",
      ])
    await expect(lines.nth(0).locator("a")).toHaveAttribute(
      "href",
      /^\/jobs\?run=/,
    )
    // with its row open the page still fits
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
    // Change asks for both. More at a time than the job allows: the
    // server's words, in the toolbar
    const change = row.getByRole("button", { name: "Change", exact: true })
    let asked = await answering(page, ["5", "20"], () => change.click())
    expect(asked.map((a) => a.value)).toEqual(["2", "20"])
    expect(asked[0]!.message).toContain(
      `Batch ${id}: at most how many of its runs at a time?`,
    )
    expect(asked[1]!.message).toContain(
      `Batch ${id}: a ceiling in dollars for all its runs?`,
    )
    await expect(page.locator(".toolbar .errmsg")).toHaveText(
      `the job ${name} runs at most 2 at a time (max_runs): ` +
        "at_once cannot be more",
    )
    // one at a time, which stops no run, and a higher ceiling
    await answering(page, ["1", "$30"], () => change.click())
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Changed batch ${id}.`,
    )
    await expect(progress).toContainText("0 of 3 over, 2 at work, 1 waiting")
    await expect(progress.locator(".muted")).toHaveText("at most 1 at a time")
    await expect(row.locator("td.num")).toHaveText("$0.00 of $30.00")
    expect(await now()).toMatchObject({ at_once: 1, usd: 30, working: 2 })
    // the second question cancelled: nothing changes
    await answering(page, ["2", null], () => change.click())
    expect(await now()).toMatchObject({ at_once: 1, usd: 30 })
    // Cancel Rest: what waits never starts, what works goes on
    asked = await answering(page, ["enough"], () =>
      row.getByRole("button", { name: "Cancel Rest", exact: true }).click(),
    )
    expect(asked[0]!.message).toBe(
      `Cancel batch ${id}?\n\nOK does not start the one that waits; what ` +
        "works goes on.\n\nWhy (optional):",
    )
    await expect(page.locator(".toolbar .notice")).toHaveText(
      `Cancelled batch ${id}.`,
    )
    await expect(row.locator("td.state")).toContainText("Ending")
    await expect(row.locator("td.state .why")).toHaveText(
      "cancelled by the owner: enough",
    )
    await expect(progress).toContainText(
      "0 of 3 over, 2 at work, 1 never started",
    )
    await expect(buttons).toHaveText(["Cancel All"])
    // Cancel All ends the runs that work
    asked = await answering(page, [""], () =>
      row.getByRole("button", { name: "Cancel All", exact: true }).click(),
    )
    expect(asked[0]!.message).toContain(
      "OK ends its 2 working runs now, with no result, and starts none of " +
        "the others.",
    )
    await expect(row.locator("td.state")).toContainText("Cancelled")
    await expect(places).toHaveText("0 of 2 running")
    await expect(progress).toContainText("2 of 3 over, 1 never started")
    await expect(buttons).toHaveCount(0)
    await expect(row.locator("td").nth(7)).not.toHaveText("—")
    for (const [i, run] of runs.entries())
      await expect(lines.nth(i).locator("td")).toHaveText([
        String(i + 1),
        run,
        "Cancelled",
        "$0.00",
        `Seed ${i + 1}.`,
        `by the owner: its batch ${id} was cancelled`,
      ])
    expect(await now()).toMatchObject({
      state: "cancelled",
      cancelled: 2,
      not_started: 1,
    })
    // the owner did it: nothing about it in the Inbox
    const inbox = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items
    expect(
      inbox.filter((i: any) => `${i.title} ${i.body ?? ""}`.includes(id)),
    ).toEqual([])
    // a click on its row closes it
    await row.locator("td.state").click()
    await expect(sub).toHaveCount(0)
  } finally {
    await deleteJob(api, name)
    await api.dispose()
  }
})

/*
 * The Jobs page with two more jobs and their runs: it fits 1280 px (at 1024
 * px it may scroll inside the frame, never the window); its buttons are in
 * Title Case and their text is 15 px.
 */
test("Jobs: the layout with jobs and runs at 1280 and 1024", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const stamp = Date.now()
  const names = [`layout-check-of-a-long-job-name-${stamp}`, `smoke-${stamp}`]
  try {
    await setJob(api, names[0]!, {
      trigger: 'cron "0 9 * * 1-5"',
      to: LONG.agent,
      variant: "high",
      agent: "build",
      run_usd: 5,
    })
    await setJob(api, names[1]!, { trigger: "every 30m" })
    for (const name of names) {
      const res = await api.post(`/v1/jobs/${name}/run`, {
        headers: bearer(admin),
        data: { text: "For the layout." },
      })
      expect(res.status(), await res.text()).toBe(201)
    }
    await signIn(page, admin)
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      await openTab(page, "Jobs")
      // the first job's sub-row: its prompt, its run; the run's own sub-row
      const first = page.locator(`table.jobs tr[data-job="${names[0]}"]`)
      if ((await first.getAttribute("aria-expanded")) !== "true")
        await first.locator("td.trigger").click()
      const runs = page.locator("table.runs tr[data-run]", {
        hasText: String(stamp),
      })
      await expect(runs).toHaveCount(1)
      if ((await runs.getAttribute("aria-expanded")) !== "true")
        await runs.locator("td.state").click()
      await expect(page.locator("tr.run-detail pre.prompt")).toHaveText(
        "For the layout.",
      )
      const over = await overflow(page)
      if (width === 1280)
        expect(over, `${width}`).toEqual({ frame: 0, page: 0 })
      else expect(over.page, `${width}`).toBe(0)
      // a run's ID keeps room for its minute on one line, with the Model
      // and Effort columns beside it (1.2.0: with them it was squeezed to
      // four letters a line at 1024 px)
      const ids = await page
        .locator("table.runs tr[data-run] td.id")
        .evaluateAll((all) => all.map((td) => td.getBoundingClientRect().width))
      expect(ids.length).toBe(1)
      for (const w of ids) expect(w, `${width}`).toBeGreaterThanOrEqual(140)
      // a result and a reason keep their minimums (1.4.0)
      await expect(page.locator("table.runs tr[data-run] td.result")).toHaveCSS(
        "min-width",
        "224px",
      )
      await expect(page.locator("table.runs tr[data-run] td.reason")).toHaveCSS(
        "min-width",
        "160px",
      )
      const buttons = await page
        .locator("table.jobs button, table.runs button")
        .evaluateAll((all) =>
          all.map((b) => ({
            text: (b.textContent ?? "").trim(),
            size: getComputedStyle(b).fontSize,
          })),
        )
      expect(buttons.length).toBeGreaterThan(6)
      for (const b of buttons) {
        expect(titleCase(b.text), b.text).toBe(true)
        expect(b.size, b.text).toBe("15px")
      }
    }
  } finally {
    for (const name of names) await deleteJob(api, name)
    await api.dispose()
  }
})

/*
 * 1.4.3 (the owner picked it from the open points, 2026-12-05; found by
 * the promoter's helper while porting the Jobs tab to the demo). Under
 * "Deleted jobs" the runs' table has a Job column, which had no width of
 * its own: beside the Result and the Reason it shrank to its heading, and
 * a job's name broke every two or three letters ("tr / ip / - / fa / re /
 * s"), which made each row tall.
 */
test("Jobs: under Deleted jobs a run's job name keeps room and is not broken letter by letter, at 1280 and 1024", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const name = `trip-fares-${Date.now()}`
  try {
    await setJob(api, name)
    const res = await api.post(`/v1/jobs/${name}/run`, {
      headers: bearer(admin),
      data: { text: "For the deleted jobs' row." },
    })
    expect(res.status(), await res.text()).toBe(201)
    await deleteJob(api, name)
    await signIn(page, admin)
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      await openTab(page, "Jobs")
      const deleted = page.locator('table.jobs tr.deleted[data-job="#deleted"]')
      if ((await deleted.getAttribute("aria-expanded")) !== "true")
        await deleted.locator("td.name").click()
      const cell = page.locator(
        'tr.detail[data-detail="#deleted"] table.runs tr[data-run] td.job',
        { hasText: name },
      )
      await expect(cell).toHaveCount(1)
      await expect(cell).toHaveCSS("min-width", "144px")
      expect(
        (await cell.boundingBox())!.width,
        `${width}`,
      ).toBeGreaterThanOrEqual(144)
      // the name's lines: two at most (it may break after a hyphen)
      const lines = await cell.locator("code").evaluate((code) => {
        const range = document.createRange()
        range.selectNodeContents(code)
        const tops = [...range.getClientRects()].map((r) => Math.round(r.top))
        return new Set(tops).size
      })
      expect(lines, `${width}`).toBeLessThanOrEqual(2)
      // the page itself still does not scroll sideways
      expect((await overflow(page)).page, `${width}`).toBe(0)
    }
  } finally {
    await api.dispose()
  }
})

async function refused(page: Page, token: string, says: string) {
  await page.goto("/")
  await page.getByLabel("Token").fill(token)
  await page.getByRole("button", { name: "Sign In", exact: true }).click()
  await expect(page.getByRole("alert")).toContainText(says)
  await expect(page.getByRole("link", { name: "Agents" })).toHaveCount(0)
  await expect(page.getByLabel("Token")).toBeVisible()
}

// The web UI takes the admin token only: the consumer token is the plugins'
// credential.
test("the consumer token is refused", async ({ page }) => {
  await refused(page, consumer, "That is the consumer token")
})

test("an agent's session token is refused", async ({ page }) => {
  await refused(page, sessionToken, "session token")
})

// How far the frame and the page scroll sideways (0 when they fit).
async function overflow(page: Page) {
  return page.evaluate(() => {
    const frame = document.getElementById("frame")!
    return {
      frame: frame.scrollWidth - frame.clientWidth,
      page: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
}

// Every page but Agents fits 1280 px (the owner, 2026-11-03: "Fit only at
// 1280 px"). The Agents table keeps an agent's ID in whole parts, so it may
// be wider than the frame there and then scrolls inside it, never the
// window. Its Description has no minimum width any more (the owner,
// 2026-12-05: "rm min-width from table.agents td.desc"; from 2026-11-23
// it kept 250 px). At 1024 px Wakes may be wider too; see the next check.
for (const width of [1280]) {
  test(`layout: every page but Agents fits ${width} px; the Agents table's description has no minimum width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await signIn(page, admin)
    const row = page.locator(`table.agents tr[data-agent="${LONG.agent}"]`)
    await expect(row.locator("td.folder")).toHaveText(LONG.directory)
    await expect(row.locator("td.session")).toHaveText(LONG.session)
    expect((await overflow(page)).page, "Agents").toBe(0)
    await expect(row.locator("td.desc")).not.toHaveCSS("min-width", "250px")
    await openTab(page, "Hosts")
    const host = page.locator(`table.hosts tr[data-host="${LONG.host}"]`)
    await expect(host.locator("td.folder")).toHaveText(LONG.directory)
    expect(await overflow(page), "Hosts").toEqual({ frame: 0, page: 0 })
    for (const tab of [
      "Graph",
      "Inbox",
      "Messages",
      "Locks",
      "Wakes",
      "Jobs",
      "Costs",
      "History",
      "Settings",
      "Help",
    ]) {
      await openTab(page, tab)
      expect(await overflow(page), tab).toEqual({ frame: 0, page: 0 })
    }
  })
}

/*
 * 1.1.0-rc7: below about 750 px the tab row did not wrap, and the window
 * scrolled sideways (11 px at 740, 148 px at 600). The row wraps now, and
 * from 600 px up no page makes the window scroll sideways: toolbars wrap,
 * and a wide table scrolls inside the frame.
 */
for (const width of [740, 600]) {
  test(`layout: at ${width} px the tab row wraps and no page makes the window scroll sideways`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await signIn(page, admin)
    for (const tab of TABS) {
      await openTab(page, tab)
      expect((await overflow(page)).page, tab).toBe(0)
    }
    // every tab whole inside the window, on as many lines as it takes
    // (the app's own row: the Help page has a nav of its contents too)
    const tabs = await page
      .locator("nav")
      .first()
      .locator("a")
      .evaluateAll((all) =>
        all.map((a) => {
          const r = a.getBoundingClientRect()
          return { left: r.left, right: r.right, bottom: Math.round(r.bottom) }
        }),
      )
    expect(tabs.length).toBe(TABS.length)
    for (const t of tabs) {
      expect(t.left).toBeGreaterThanOrEqual(0)
      expect(t.right).toBeLessThanOrEqual(width)
    }
    if (width === 600)
      expect(new Set(tabs.map((t) => t.bottom)).size).toBeGreaterThan(1)
    /*
     * Where the row may wrap, a tab on an upper line has no frame under
     * it: every tab is a closed box of one height, apart from the frame,
     * and the active one keeps its own bottom edge.
     */
    await openTab(page, "Hosts")
    const boxes = await page
      .locator("nav")
      .first()
      .locator("a")
      .evaluateAll((all) =>
        all.map((a) => {
          const style = getComputedStyle(a)
          return {
            on: a.classList.contains("on"),
            height: Math.round(a.getBoundingClientRect().height),
            bottom: style.borderBottomWidth,
            edge: style.borderBottomColor,
            side: style.borderLeftColor,
          }
        }),
      )
    expect(boxes.filter((b) => b.on).length).toBe(1)
    expect(new Set(boxes.map((b) => b.height)).size).toBe(1)
    for (const b of boxes) {
      expect(b.bottom).toBe("1px")
      expect(b.edge).toBe(b.side)
    }
    const nav = (await page.locator("nav").first().boundingBox())!
    const frame = (await page.locator("#frame").boundingBox())!
    expect(frame.y - (nav.y + nav.height)).toBeGreaterThanOrEqual(4)
    // the header fits too
    const header = (await page.locator("header.top").boundingBox())!
    expect(header.x + header.width).toBeLessThanOrEqual(width)
  })
}

// 1.1.0-rc7: the Agents tab's Host column had shrunk to five letters a line
// (about 61 px), which set the rows' height; it keeps 6rem, like the ID's.
test("layout: the Agents Host column is at least 6rem wide", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await signIn(page, admin)
  const cell = page.locator(
    `table.agents tr[data-agent="${LONG.agent}"] td.host`,
  )
  await expect(cell).toHaveText(LONG.host)
  await expect(cell).toHaveCSS("min-width", "96px")
  expect((await cell.boundingBox())!.width).toBeGreaterThanOrEqual(96)
  // the page itself still does not scroll sideways
  expect((await overflow(page)).page).toBe(0)
})

// At 1024 px a page wider than the frame scrolls inside the frame, never the
// window, and its last column can be reached (the owner, 2026-11-03).
test("layout: at 1024 px a wide page scrolls inside the frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await signIn(page, admin)
  const row = page.locator(`table.agents tr[data-agent="${LONG.agent}"]`)
  await expect(row.locator("td.session")).toHaveText(LONG.session)
  for (const tab of [
    "Agents",
    "Hosts",
    "Graph",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "Costs",
    "History",
    "Settings",
    "Help",
  ]) {
    await openTab(page, tab)
    expect((await overflow(page)).page, tab).toBe(0)
  }
  await openTab(page, "Agents")
  // the row's last button (Settings since the owner's word of 2026-12-12)
  const last = row.getByRole("button", { name: "Settings", exact: true })
  await page.locator("#frame").evaluate((f) => {
    f.scrollLeft = f.scrollWidth
  })
  const frame = (await page.locator("#frame").boundingBox())!
  const button = (await last.boundingBox())!
  expect(button.x + button.width).toBeLessThanOrEqual(frame.x + frame.width)
})

test("layout: wrapped action buttons have space between their lines", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await signIn(page, admin)
  const buttons = page.locator(
    `table.agents tr[data-agent="${LONG.agent}"] td.actions button`,
  )
  // Pause, New Token, Unregister, Settings (no Edit: the owner,
  // 2026-11-17; no Model... of 1.4.0 since a click on the Model cell opens
  // its form: the owner, 2026-12-06; Settings: the owner, 2026-12-12)
  await expect(buttons).toHaveText([
    "Pause",
    "New Token",
    "Unregister",
    "Settings",
  ])
  const boxes = await buttons.evaluateAll((all) =>
    all.map((b) => b.getBoundingClientRect()),
  )
  // The space above each button that starts a new line (a button beside the
  // one before it starts above that one's bottom).
  const gaps = boxes
    .slice(1)
    .map((b, i) => b.top - boxes[i]!.bottom)
    .filter((gap) => gap > -1)
  expect(gaps.length, "the buttons wrap at 900 px").toBeGreaterThan(0)
  // 0.3rem less one pixel (the owner's choice).
  for (const gap of gaps) expect(gap).toBeCloseTo(3.8, 1)
})

test("layout: the header's items are centered vertically", async ({ page }) => {
  await signIn(page, admin)
  await expect(page.locator("header .server")).toBeVisible()
  const offsets = await page.evaluate(() => {
    const header = document.querySelector("header.top")!
    const mid = (r: DOMRect) => r.top + r.height / 2
    const center = mid(header.getBoundingClientRect())
    const title = [...document.querySelector("header h1")!.childNodes].find(
      (n) =>
        n.nodeType === Node.TEXT_NODE && n.textContent!.includes("Autocode"),
    )!
    const range = document.createRange()
    range.selectNodeContents(title)
    const boxes: Record<string, DOMRect> = {
      title: range.getBoundingClientRect(),
    }
    for (const s of [".server", ".who", "button.small", "button.theme"])
      boxes[s] = header.querySelector(s)!.getBoundingClientRect()
    return Object.fromEntries(
      Object.entries(boxes).map(([k, r]) => [k, mid(r) - center]),
    )
  })
  // The version sits half its 3 px top margin lower (the owner's choice).
  const { ".server": version, ...rest } = offsets
  expect(version!).toBeGreaterThanOrEqual(0.5)
  expect(version!).toBeLessThanOrEqual(2.5)
  for (const [item, offset] of Object.entries(rest))
    expect(Math.abs(offset), item).toBeLessThanOrEqual(1)
})

/*
 * The favicon's triangle before the title, in light and dark: in its
 * pink-red, 1.25rem, with no shift and no margin of its own (the owner,
 * 2026-11-02), so a little taller than the 1.25rem title's capitals, roughly
 * centered on them, the title's gap before the word;
 * hidden from assistive tech, so the title still reads "Autocode" and its
 * version.
 */
test("layout: the header shows the favicon before the title", async ({
  page,
}) => {
  await signIn(page, admin)
  const title = page.locator("header h1")
  const icon = title.locator("svg.logo")
  await expect(icon).toBeVisible()
  await expect(icon).toHaveAttribute("aria-hidden", "true")
  const words = `Autocode ${await shownVersion()}`
  await expect(title).toHaveText(words)
  await expect(page.getByRole("heading", { level: 1 })).toHaveAccessibleName(
    words,
  )
  // The same triangle as the favicon.
  const href = await page.locator('link[rel="icon"]').getAttribute("href")
  const favicon = decodeURIComponent(href!.slice("data:image/svg+xml,".length))
  const d = /<path\b[^>]*\bd="([^"]*)"/.exec(favicon)![1]!
  await expect(icon.locator("path")).toHaveAttribute("d", d)
  for (const theme of ["light", "dark"]) {
    await page.getByRole("button", { name: "Light or dark" }).click()
    await expect(icon.locator("path"), theme).toHaveCSS(
      "stroke",
      "rgb(232, 67, 110)",
    )
    const place = await page.evaluate(() => {
      const h1 = document.querySelector("header h1")!
      const word = [...h1.childNodes].find(
        (n) =>
          n.nodeType === Node.TEXT_NODE && n.textContent!.includes("Autocode"),
      )!
      const range = document.createRange()
      range.selectNodeContents(word)
      const text = range.getBoundingClientRect()
      // The baseline: where an empty box after the same word in the same
      // font sits, measured from the top of the word.
      const copy = document.createElement("div")
      copy.style.font = getComputedStyle(h1).font
      copy.style.position = "absolute"
      copy.textContent = "Autocode"
      const empty = document.createElement("span")
      empty.style.display = "inline-block"
      copy.append(empty)
      document.body.append(copy)
      const copied = document.createRange()
      copied.selectNodeContents(copy.firstChild!)
      const ascent =
        empty.getBoundingClientRect().bottom -
        copied.getBoundingClientRect().top
      copy.remove()
      // The capital letters' height above the baseline, in the same font.
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.font = getComputedStyle(h1).font
      const caps = ctx.measureText("A").actualBoundingBoxAscent
      // The triangle as drawn: its path and the 2-unit outline around it.
      const svg = h1.querySelector("svg.logo")!
      const unit = svg.getBoundingClientRect().height / 16
      const path = svg.querySelector("path")!.getBoundingClientRect()
      const size = Number.parseFloat(getComputedStyle(h1).fontSize)
      return {
        gap: text.left - (path.right + unit),
        height: (path.bottom - path.top + 2 * unit) / size,
        // its middle against the middle of the capitals
        off: (path.top + path.bottom) / 2 - (text.top + ascent - caps / 2),
      }
    })
    expect(place.gap, theme).toBeGreaterThanOrEqual(3)
    expect(place.gap, theme).toBeLessThanOrEqual(10)
    expect(place.height, theme).toBeGreaterThanOrEqual(0.8)
    expect(place.height, theme).toBeLessThanOrEqual(0.9)
    expect(Math.abs(place.off), theme).toBeLessThanOrEqual(3)
    const box = await icon.evaluate((e) => {
      const c = getComputedStyle(e)
      return [c.width, c.height, c.top, c.marginRight]
    })
    expect(box, theme).toEqual(["20px", "20px", "0px", "0px"])
  }
})

/*
 * The title and every bold text (headings, table headers, the forms' titles,
 * the Inbox's titles, strong and b) have font weight 500, and nothing is
 * heavier (the owner, 2026-11-02): on the sign-in form and every tab, with the
 * forms open.
 */
test("layout: the title and every bold text have font weight 500", async ({
  page,
}) => {
  // Elements with text of their own heavier than 500.
  const heavy = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((e) =>
          [...e.childNodes].some(
            (n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim(),
          ),
        )
        .filter((e) => Number(getComputedStyle(e).fontWeight) > 500)
        .map((e) => `${e.tagName.toLowerCase()}.${e.className}`),
    )
  const weight = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((e) => getComputedStyle(e).fontWeight)
  await page.goto("/")
  await expect(page.locator(".sign-in h2")).toBeVisible()
  expect(await heavy(), "sign-in").toEqual([])
  expect(await weight(".sign-in h2")).toBe("500")
  await signIn(page, admin)
  expect(await weight("header h1")).toBe("500")
  for (const tab of [
    "Hosts",
    "Agents",
    "Inbox",
    "Messages",
    "Locks",
    "Wakes",
    "Jobs",
    "History",
  ]) {
    await page.getByRole("link", { name: tab, exact: true }).click()
    await expect(page.locator("table th").first()).toBeVisible()
    const panel = page.locator("details.panel summary")
    if (await panel.count()) {
      await panel.click()
      expect(await weight("details.panel summary"), tab).toBe("500")
    }
    expect(await weight("table th"), tab).toBe("500")
    if (tab === "Inbox") {
      await expect(page.locator("table.inbox .title").first()).toBeVisible()
      expect(await weight("table.inbox .title")).toBe("500")
    }
    expect(await heavy(), tab).toEqual([])
  }
  await page.getByRole("link", { name: "Settings" }).click()
  await expect(page.locator("h2.first")).toBeVisible()
  expect(await weight("h2.first")).toBe("500")
  expect(await heavy(), "Settings").toEqual([])
})

/*
 * The sign-in form is centered on the page, across and down (the owner,
 * 2026-11-02), clear of the header, whose light/dark button still works; on a
 * window too short for that it sits below the header, still centered across,
 * and can be scrolled to.
 */
test("layout: the sign-in form is centered on the page", async ({ page }) => {
  const form = page.locator("#frame.sign-in")
  for (const [width, height] of [
    [1280, 800],
    [1024, 700],
  ]) {
    await page.setViewportSize({ width: width!, height: height! })
    await page.goto("/")
    await expect(form).toBeVisible()
    const box = (await form.boundingBox())!
    const header = (await page.locator("header.top").boundingBox())!
    expect(
      Math.abs(box.x + box.width / 2 - width! / 2),
      `${width}`,
    ).toBeLessThanOrEqual(1)
    expect(
      Math.abs(box.y + box.height / 2 - height! / 2),
      `${width}`,
    ).toBeLessThanOrEqual(1)
    expect(box.y, `${width}`).toBeGreaterThan(header.y + header.height)
  }
  const dark = await page.evaluate(() =>
    document.documentElement.classList.contains("dark"),
  )
  await page.getByRole("button", { name: "Light or dark" }).click()
  // the theme's class follows a moment after the click
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.classList.contains("dark")),
    )
    .toBe(!dark)
  await page.setViewportSize({ width: 1024, height: 420 })
  const header = (await page.locator("header.top").boundingBox())!
  const box = (await form.boundingBox())!
  expect(box.y).toBeGreaterThan(header.y + header.height)
  // still centered across
  expect(Math.abs(box.x + box.width / 2 - 1024 / 2)).toBeLessThanOrEqual(1)
  await page
    .getByRole("button", { name: "Sign In", exact: true })
    .scrollIntoViewIfNeeded()
  await expect(
    page.getByRole("button", { name: "Sign In", exact: true }),
  ).toBeInViewport()
})

// The sign-in form's texts (the owner, 2026-11-02): only its heading above
// the field, no visible label on the field (named Token for assistive tech),
// and a short "Stay signed in".
test("sign-in: the form says only what is needed", async ({ page }) => {
  await page.goto("/")
  const form = page.locator("#frame.sign-in")
  await expect(form.locator("p")).toHaveCount(0)
  await expect(form.locator("label", { hasText: /^Token$/ })).toHaveCount(0)
  await expect(page.getByLabel("Token", { exact: true })).toBeVisible()
  await expect(page.getByLabel("Token", { exact: true })).toHaveAttribute(
    "placeholder",
    "admin token",
  )
  await expect(
    page.getByRole("checkbox", { name: "Stay signed in", exact: true }),
  ).toBeVisible()
})

// The token field is 30% shorter than the row it used to fill (570 px to
// 25rem, the owner, 2026-11-02), with Sign In right after it.
test("layout: the sign-in token field is 30% shorter", async ({ page }) => {
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto("/")
    const field = (await page
      .getByLabel("Token", { exact: true })
      .boundingBox())!
    const button = (await page
      .getByRole("button", { name: "Sign In", exact: true })
      .boundingBox())!
    expect(field.width, `${width}`).toBeCloseTo(400, 0)
    expect(button.x - (field.x + field.width), `${width}`).toBeCloseTo(9.6, 0)
  }
})

// The sign-in form's heading has 0.6rem below it, down to the token field (the
// owner, 2026-11-02).
test("layout: the sign-in heading has 0.6rem below it", async ({ page }) => {
  await page.goto("/")
  const heading = page.locator("#frame.sign-in h2")
  await expect(heading).toHaveCSS("margin-bottom", "9.6px")
  const h = (await heading.boundingBox())!
  const field = (await page.getByLabel("Token", { exact: true }).boundingBox())!
  expect(field.y - (h.y + h.height)).toBeCloseTo(9.6, 0)
})

// The sign-in form is just as wide as its content: the token row and the
// frame's padding and border (the owner, 2026-11-02).
test("layout: the sign-in form just fits its content", async ({ page }) => {
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto("/")
    const frame = (await page.locator("#frame.sign-in").boundingBox())!
    const field = (await page
      .getByLabel("Token", { exact: true })
      .boundingBox())!
    const button = (await page
      .getByRole("button", { name: "Sign In", exact: true })
      .boundingBox())!
    // 1.25rem of padding and a 1 px border on each side
    const row = button.x + button.width - field.x
    expect(frame.width, `${width}`).toBeCloseTo(row + 2 * 20 + 2, 0)
    expect(field.x - frame.x, `${width}`).toBeCloseTo(21, 0)
  }
})

// Section headings (h2) are 1rem, on the sign-in form and in Settings (the
// owner, 2026-11-02).
test("layout: h2 headings are 1rem", async ({ page }) => {
  const sizes = () =>
    page
      .locator("h2")
      .evaluateAll((all) => all.map((e) => getComputedStyle(e).fontSize))
  await page.goto("/")
  await expect(page.locator(".sign-in h2")).toBeVisible()
  expect(await sizes()).toEqual(["16px"])
  await signIn(page, admin)
  await page.getByRole("link", { name: "Settings" }).click()
  await expect(page.locator("h2.first")).toBeVisible()
  const all = await sizes()
  expect(all.length).toBeGreaterThanOrEqual(3)
  for (const size of all) expect(size).toBe("16px")
})

// All text but headings is 15 px: notes and the header's server ID too.
test("layout: the text is 15 px", async ({ page }) => {
  const sizes = (selectors: string[]) =>
    page.evaluate(
      (all) =>
        Object.fromEntries(
          all.map((s) => {
            const e = document.querySelector(s)
            return [s, e ? getComputedStyle(e).fontSize : "missing"]
          }),
        ),
      selectors,
    )
  await signIn(page, admin)
  await expect(page.locator("table.agents td.desc").first()).toBeVisible()
  await expect(page.locator("header .server")).toBeVisible()
  const agents = await sizes([
    "body",
    "table.agents th",
    "table.agents td.desc",
    "nav a",
    "label[for=match]",
    "#match",
    ".toolbar button",
    "#frame footer",
    "header .server",
    "header .who",
  ])
  await openTab(page, "Hosts")
  const hosts = await sizes([
    "#frame .muted",
    "table.hosts tr.group th",
    "table.hosts td.folder",
  ])
  await openTab(page, "Inbox")
  const inbox = await sizes([
    "label[for=show-closed]",
    "table.inbox .title",
    "table.inbox .body",
    "table.inbox textarea",
  ])
  await openTab(page, "Messages")
  const messages = await sizes([
    "details.panel summary",
    "label[for=send-to]",
    "#send-to",
    "#send-text",
    "table.messages td.subject",
  ])
  await openTab(page, "Locks")
  const locks = await sizes([
    "label[for=lock-match]",
    "#lock-match",
    "table.locks td.capacity",
    "table.locks .until",
    "table.locks .waiter",
  ])
  await openTab(page, "Wakes")
  const wakes = await sizes([
    "#wake-trigger",
    "#wake-text",
    "table.wakes tr.group th",
    "table.wakes td.text",
  ])
  await openTab(page, "Jobs")
  const jobs = await sizes([
    "table.jobs td.where",
    "table.jobs td.trigger",
    "table.jobs td.today",
    "details.panel summary",
  ])
  await openTab(page, "History")
  const history = await sizes([
    "label[for=history-match]",
    "#history-match",
    "#history-kind",
    "table.history td.data",
    "table.history td.agent",
  ])
  await openTab(page, "Help")
  const help = await sizes([
    "nav.toc a",
    "nav.toc a.sub",
    "#frame article p",
    "#frame article li",
    "#frame article td",
  ])
  for (const [item, size] of Object.entries({
    ...agents,
    ...hosts,
    ...inbox,
    ...messages,
    ...locks,
    ...wakes,
    ...jobs,
    ...history,
    ...help,
  }))
    expect(size, item).toBe("15px")
})

test("layout: a page's first item has no top margin", async ({ page }) => {
  await signIn(page, admin)
  for (const tab of TABS) {
    await openTab(page, tab)
    const margin = await page.evaluate(() => {
      const routed = document.querySelector("#frame > router-outlet + *")!
      return getComputedStyle(routed.firstElementChild!).marginTop
    })
    expect(margin, tab).toBe("0px")
  }
})

test("layout: buttons are as tall as the text fields beside them", async ({
  page,
}) => {
  const height = (item: Locator) =>
    item.evaluate((e) => e.getBoundingClientRect().height)
  await page.goto("/")
  const token = await height(page.getByLabel("Token"))
  expect(
    await height(page.getByRole("button", { name: "Sign In", exact: true })),
  ).toBeCloseTo(token, 1)
  await signIn(page, admin)
  const filter = await height(page.locator("#match"))
  const refresh = page.getByRole("button", { name: "Refresh" })
  expect(await height(refresh)).toBeCloseTo(filter, 1)
  await page.locator("#match").fill("smoke:*")
  await page.locator("#match").press("Enter")
  const showAll = page.getByRole("button", { name: "Show All", exact: true })
  await expect(showAll).toBeVisible()
  expect(await height(showAll)).toBeCloseTo(filter, 1)
})

test("the Agents filter applies as you type, a second after the last key", async ({
  page,
}) => {
  await signIn(page, admin)
  const long = page.locator(`table.agents tr[data-agent="${LONG.agent}"]`)
  await expect(long).toBeVisible()
  await page.locator("#match").pressSequentially("smoke:*")
  await expect(long).toHaveCount(0)
  await expect(page.locator('tr[data-agent="smoke:agent"]')).toBeVisible()
})

// Title Case: each word starts with a capital, except a few small words that
// are neither first nor last.
const SMALL = new Set(
  "a an the and but or nor for of in on at to by as per via".split(" "),
)
function titleCase(heading: string): boolean {
  const words = heading.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w))
  return words.every(
    (w, i) =>
      /^[A-Z]/.test(w) || (SMALL.has(w) && i > 0 && i < words.length - 1),
  )
}

test("headings, table headers and buttons are in Title Case on every page", async ({
  page,
}) => {
  const headings = async () =>
    page.locator("h1, h2, h3, thead th, button, summary").evaluateAll((all) =>
      all.map((e) => {
        // Code, the header's server ID and an ask's options (the agent's
        // words) are data: they count as one capitalized word.
        const copy = e.cloneNode(true) as Element
        if (copy.matches(".data")) return "Data"
        for (const data of copy.querySelectorAll("code, small, .data"))
          data.replaceWith("Data")
        return (copy.textContent ?? "").trim()
      }),
    )
  await page.goto("/")
  await expect(page.getByLabel("Token")).toBeVisible()
  const seen = [...(await headings())]
  await signIn(page, admin)
  for (const tab of TABS) {
    await openTab(page, tab)
    seen.push(...(await headings()))
  }
  expect(seen.filter((h) => h && !titleCase(h))).toEqual([])
})

test("the Hosts and Agents pages have no page heading", async ({ page }) => {
  await signIn(page, admin)
  for (const tab of ["Hosts", "Agents"]) {
    await openTab(page, tab)
    await expect(page.locator("#frame h2"), tab).toHaveCount(0)
  }
})

test("the header shows v before the version; the title stays Autocode", async ({
  page,
}) => {
  await signIn(page, admin)
  await expect(page.locator("header .server")).toHaveText(await shownVersion())
  for (const tab of TABS) {
    await openTab(page, tab)
    await expect(page).toHaveTitle("Autocode")
  }
})

test("no page writes a hyphen where a dash belongs", async ({ page }) => {
  await signIn(page, admin)
  for (const tab of TABS) {
    await openTab(page, tab)
    const shown = await page.evaluate(() => document.body.innerText)
    expect(shown.match(/\S - \S/g) ?? [], tab).toEqual([])
  }
})

// Signed out, as with nothing waiting; lit while something waits (below).
test("the favicon is a flat pink-red outlined triangle, transparent", async ({
  page,
}) => {
  await page.goto("/")
  const href = await page.locator('link[rel="icon"]').getAttribute("href")
  const prefix = "data:image/svg+xml,"
  expect(href?.startsWith(prefix)).toBe(true)
  const svg = decodeURIComponent(href!.slice(prefix.length))
  expect(svg).toContain('fill="none"')
  expect(svg).toContain('stroke="#e8436e"')
  expect(svg).not.toMatch(/<(rect|circle|ellipse)\b/)
  // Bold: a 2 px outline on its 16 px grid.
  expect(svg).toContain('stroke-width="2"')
  // Flat: one closed path through three corners, no inner edge.
  const paths = [...svg.matchAll(/<path\b[^>]*\bd="([^"]*)"/g)]
  expect(paths.length).toBe(1)
  const d = paths[0]![1]!
  expect(d.match(/M/gi)?.length, d).toBe(1)
  expect(d.trim().endsWith("Z"), d).toBe(true)
  expect(d.match(/-?\d+(\.\d+)?/g)?.length, d).toBe(6)
})

/*
 * The owner, 2026-11-24: "implement change in favicon when we have unreads in
 * inbox (xcept for reports). i want triangle to befilled with gradiend to a
 * lighter color like it is lit". The fixture's messages to the owner wait:
 * once signed in, the page's icon is the same triangle and outline with its
 * inside filled, lighter toward its middle (drawn here: the middle is opaque
 * and lighter than the outline). With nothing waiting (the count answered for
 * the server here) it is the plain outline again, transparent inside.
 */
test("the favicon is lit while something waits for the owner: filled, lighter toward its middle", async ({
  page,
}) => {
  const prefix = "data:image/svg+xml,"
  const icon = page.locator('link[rel="icon"]')
  const svgOf = async () =>
    decodeURIComponent((await icon.getAttribute("href"))!.slice(prefix.length))
  // The icon drawn 64 px wide: its middle, its outline (the base), a corner
  // outside it.
  const drawn = () =>
    page.evaluate(async () => {
      const href = document
        .querySelector('link[rel="icon"]')!
        .getAttribute("href")!
      const image = new Image()
      image.src = href
      await image.decode()
      const canvas = document.createElement("canvas")
      canvas.width = canvas.height = 64
      const ctx = canvas.getContext("2d")!
      ctx.drawImage(image, 0, 0, 64, 64)
      const at = (x: number, y: number) => [
        ...ctx.getImageData(x, y, 1, 1).data,
      ]
      return { middle: at(32, 41), base: at(32, 54), outside: at(3, 3) }
    })
  await page.goto("/")
  const plain = await icon.getAttribute("href")
  expect(await svgOf()).toContain('fill="none"')
  await signIn(page, admin)
  await expect(
    page.getByRole("link", { name: "Inbox", exact: true }),
  ).toHaveClass(/has-items/)
  await expect(icon).toHaveAttribute("href", /radialGradient/)
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1)
  const svg = await svgOf()
  expect(svg).toContain('stroke="#e8436e"')
  expect(svg).toContain('stroke-width="2"')
  expect(svg).not.toContain('fill="none"')
  expect(svg).toMatch(/fill="url\(#[a-z]+\)"/)
  // the same triangle: one path, the header's
  const paths = [...svg.matchAll(/<path\b[^>]*\bd="([^"]*)"/g)]
  expect(paths.length).toBe(1)
  await expect(page.locator("header h1 svg.logo path")).toHaveAttribute(
    "d",
    paths[0]![1]!,
  )
  const lit = await drawn()
  // the outline in the logo's pink-red, the corner outside transparent
  expect(lit.base).toEqual([232, 67, 110, 255])
  expect(lit.outside[3]).toBe(0)
  // the middle: opaque, and much lighter than the outline
  expect(lit.middle[3]).toBe(255)
  expect(lit.middle[0]).toBeGreaterThan(245)
  expect(lit.middle[1]).toBeGreaterThan(200)
  expect(lit.middle[2]).toBeGreaterThan(210)
  // it stays lit on another tab of the page
  await openTab(page, "Hosts")
  await expect(icon).toHaveAttribute("href", /radialGradient/)
  // nothing waits: the plain outline again
  await page.route("**/v1/inbox/count", (route) =>
    route.fulfill({ json: { open: 0 } }),
  )
  await page.reload()
  await expect(
    page.getByRole("link", { name: "Hosts", exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole("link", { name: "Inbox", exact: true }),
  ).not.toHaveClass(/has-items/)
  expect(await icon.getAttribute("href")).toBe(plain)
  const off = await drawn()
  expect(off.middle[3]).toBe(0)
  expect(off.base).toEqual([232, 67, 110, 255])
})

// Room above every table: 1rem from what comes before it (the owner's choice,
// 2026-11-02; it was 0.8rem).
test("layout: tables have room above them", async ({ page }) => {
  await signIn(page, admin)
  for (const tab of TABLE_TABS) {
    await openTab(page, tab)
    const gaps = await page.locator("#frame table").evaluateAll((tables) =>
      tables.flatMap((table) => {
        let before = table.previousElementSibling
        while (before && before.getBoundingClientRect().height === 0)
          before = before.previousElementSibling
        if (!before) return []
        const top = table.getBoundingClientRect().top
        return [top - before.getBoundingClientRect().bottom]
      }),
    )
    expect(gaps.length, tab).toBeGreaterThan(0)
    for (const gap of gaps) expect(gap, tab).toBeCloseTo(16, 0)
  }
})

// Table cells: 0.5rem (8 px) on all four sides (the owner's choice).
test("layout: table cells have their padding", async ({ page }) => {
  await signIn(page, admin)
  for (const tab of TABLE_TABS) {
    await openTab(page, tab)
    // the cells with another padding, each said by its place and text, so
    // that a failure names the cell
    const cells = page.locator("#frame th, #frame td")
    expect(await cells.count(), tab).toBeGreaterThan(0)
    const other = await cells.evaluateAll((all) =>
      all
        .map((c) => ({
          padding: getComputedStyle(c).padding,
          cell:
            `${c.closest("table")?.className ?? ""} ` +
            `${c.tagName.toLowerCase()}.${c.className} ` +
            `connected=${c.isConnected} ` +
            `"${(c.textContent ?? "").trim().slice(0, 40)}"`,
        }))
        .filter((c) => c.padding !== "8px"),
    )
    expect(other, tab).toEqual([])
  }
})

// The frame: 1.25rem (20 px) on all four sides (the owner's choice), on the
// sign-in page and on every tab.
test("layout: the frame has its padding", async ({ page }) => {
  const padding = () =>
    page.locator("#frame").evaluate((e) => getComputedStyle(e).padding)
  await page.goto("/")
  await expect(page.getByLabel("Token")).toBeVisible()
  expect(await padding(), "Sign In").toBe("20px")
  await signIn(page, admin)
  for (const tab of TABS) {
    await openTab(page, tab)
    expect(await padding(), tab).toBe("20px")
  }
})

// The filter, then the Unregistered box at the right (the owner,
// 2026-11-08).
test("layout: the Agents toolbar has Refresh at the left, the filter and Unregistered at the right", async ({
  page,
}) => {
  const box = (item: Locator) =>
    item.evaluate((e) => {
      const r = e.getBoundingClientRect()
      return { left: r.left, right: r.right }
    })
  await signIn(page, admin)
  const toolbar = await box(page.locator(".toolbar"))
  const refresh = await box(page.getByRole("button", { name: "Refresh" }))
  const label = await box(page.locator(".toolbar label[for=match]"))
  const field = await box(page.locator("#match"))
  const gone = await box(page.locator(".toolbar label[for=show-unregistered]"))
  expect(refresh.left - toolbar.left, "Refresh").toBeLessThanOrEqual(1)
  expect(toolbar.right - gone.right, "Unregistered").toBeLessThanOrEqual(1)
  expect(gone.left, "Unregistered").toBeGreaterThanOrEqual(field.right)
  expect(label.left, "the label").toBeGreaterThan(
    (toolbar.left + toolbar.right) / 2,
  )
  expect(label.right, "the label").toBeLessThanOrEqual(field.left)
  await page.locator("#match").fill("smoke:*")
  await page.locator("#match").press("Enter")
  const showAll = page.getByRole("button", { name: "Show All", exact: true })
  await expect(showAll).toBeVisible()
  expect(toolbar.right - (await box(showAll)).right).toBeLessThanOrEqual(1)
})

// All text but headings is 15 px, the buttons' too; the light/dark switch is
// an icon. A heading that is a button (a section's, on the Settings tab,
// after 1.4.4) is a heading: it keeps the headings' 1rem.
test("layout: every button's text is 15 px", async ({ page }) => {
  await signIn(page, admin)
  const sizes: Record<string, string[]> = {}
  let headings: string[] = []
  for (const tab of TABS) {
    await openTab(page, tab)
    sizes[tab] = await page
      .locator("button:not(.theme)")
      .evaluateAll((all) => [
        ...new Set(
          all
            .filter((b) => !b.parentElement?.matches("h2.fold-heading"))
            .map((b) => getComputedStyle(b).fontSize),
        ),
      ])
    if (tab === "Settings")
      headings = await page
        .locator("h2.fold-heading > button")
        .evaluateAll((all) => all.map((b) => getComputedStyle(b).fontSize))
  }
  expect(sizes).toEqual(Object.fromEntries(TABS.map((t) => [t, ["15px"]])))
  expect(headings).toEqual(Array(6).fill("16px"))
})

// Settings: Save and Reset sit as close as the Agents row buttons and are as
// tall as the edit field; the Value column is 25rem (400 px; the owner,
// 2026-11-07) at 1280 px.
test("layout: Settings' Save and Reset beside the field, in a wide Value column", async ({
  page,
}) => {
  const box = (item: Locator) =>
    item.evaluate((e) => {
      const r = e.getBoundingClientRect()
      return { left: r.left, right: r.right, height: r.height, width: r.width }
    })
  await signIn(page, admin)
  // The Agents row buttons' space between buttons on one line (they may wrap).
  const rowGap = await page
    .locator(`table.agents tr[data-agent="${LONG.agent}"] .row-buttons`)
    .evaluate((e) => Number.parseFloat(getComputedStyle(e).columnGap))
  expect(rowGap).toBeGreaterThan(0)
  await openTab(page, "Settings")
  const value = page.locator(
    'table.settings tr[data-key="agent.min_interval"] td.value',
  )
  const field = await box(value.getByLabel("Value of agent.min_interval"))
  const save = await box(value.getByRole("button", { name: "Save" }))
  const reset = await box(value.getByRole("button", { name: "Reset" }))
  expect(reset.left - save.right, "Save to Reset").toBeCloseTo(rowGap, 0)
  expect(save.height, "Save").toBeCloseTo(field.height, 0)
  expect(reset.height, "Reset").toBeCloseTo(field.height, 0)
  expect((await box(value)).width, "the Value column").toBeCloseTo(400, 0)
})

// The header: the title "Autocode" is 17 px; the "admin" badge has no border.
test("layout: the header's title is 1.25rem, the version has a 3 px top margin, the admin badge has no border", async ({
  page,
}) => {
  await signIn(page, admin)
  await expect(page.locator("header .who")).toHaveText("admin")
  const style = await page.evaluate(() => {
    const who = getComputedStyle(document.querySelector("header .who")!)
    return {
      title: getComputedStyle(document.querySelector("header h1")!).fontSize,
      version: getComputedStyle(document.querySelector("header h1 small")!)
        .marginTop,
      border: who.borderTopStyle,
    }
  })
  expect(style).toEqual({ title: "20px", version: "3px", border: "none" })
})

/*
 * A checked checkbox is a neutral grey (the theme's dim text color; the owner,
 * 2026-11-02), on the sign-in form and on the Inbox, in dark (the default) and
 * light. (No setting is a switch since the owner's 2026-11-07 changes.)
 */
test("checkboxes are a neutral grey", async ({ page }) => {
  const dark = "rgb(154, 164, 174)"
  const light = "rgb(102, 102, 102)"
  await page.goto("/")
  const stay = page.locator(".sign-in input[type=checkbox]")
  await expect(stay).toHaveCSS("accent-color", dark)
  await signIn(page, admin)
  await page.getByRole("link", { name: "Inbox" }).click()
  const closed = page.getByLabel("Closed", { exact: true })
  await expect(closed).toHaveCSS("accent-color", dark)
  await page.getByRole("button", { name: "Light or dark" }).click()
  await expect(closed).toHaveCSS("accent-color", light)
})

// Dropdowns draw their own arrow, the same on every browser, with its right
// end 9 px from the border: 5 px further in than the native one (about 4 px in
// Chromium), which sat too far right on the Mac.
test("dropdowns draw their arrow 9 px from the right border", async ({
  page,
}) => {
  await signIn(page, admin)
  await page.getByRole("link", { name: "Settings" }).click()
  // The Setting list of agents' own values (no setting's value is a list
  // since the mode settings take agent:<id> too, 2026-11-07).
  const select = page.locator("#agent-value-key")
  await expect(select).toHaveCSS("appearance", "none")
  await expect(select).toHaveCSS("background-image", /svg/)
  await expect(select).toHaveCSS(
    "background-position-x",
    /^(right 9px|calc\(100% - 9px\))$/,
  )
  // The text stops before the arrow.
  const padding = await select.evaluate((e) =>
    Number.parseFloat(getComputedStyle(e).paddingRight),
  )
  expect(padding).toBeGreaterThanOrEqual(9 + 9 + 4)
})

// The header's right side: 3 px more space from "admin" to Sign Out than from
// Sign Out to the light/dark icon (its glyph, not its button's padding).
test("layout: the header's admin, Sign Out and icon are spaced as chosen", async ({
  page,
}) => {
  await signIn(page, admin)
  await expect(page.locator("header .who")).toBeVisible()
  const gaps = await page.evaluate(() => {
    const header = document.querySelector("header.top")!
    const who = header.querySelector(".who")!.getBoundingClientRect()
    const out = header.querySelector("button.small")!.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(header.querySelector("button.theme")!)
    const icon = range.getBoundingClientRect()
    return { before: out.left - who.right, after: icon.left - out.right }
  })
  expect(gaps.before - gaps.after, JSON.stringify(gaps)).toBeCloseTo(3, 0)
})

// Buttons in the light theme have a lighter border than before (#888).
test("buttons in the light theme have a light border", async ({ page }) => {
  await page.goto("/")
  await page.evaluate(() => {
    document.documentElement.classList.remove("dark")
  })
  const button = page.getByRole("button", { name: "Sign In", exact: true })
  await expect(button).toHaveCSS("border-top-color", "rgb(170, 170, 170)")
})

// Times show the viewer's own time zone: Pacific time here.
test.describe("in Pacific time", () => {
  test.use({ timezoneId: "America/Los_Angeles" })

  test("times carry the viewer's time zone", async ({ page }) => {
    const time = /^\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d PT$/
    await signIn(page, admin)
    const agent = page.locator('table.agents tr[data-agent="smoke:agent"]')
    await expect(agent.locator("td.time").first()).toHaveText(time)
    await expect(agent.locator("td.time").last()).toHaveText(time)
    await openTab(page, "Hosts")
    const host = page.locator('table.hosts tr[data-host="smoke:host:1"]')
    await expect(host.locator("td.time")).toHaveText(time)
    await openTab(page, "Inbox")
    await expect(page.locator("table.inbox td.time").first()).toHaveText(time)
    await openTab(page, "Messages")
    await expect(page.locator("table.messages td.time").first()).toHaveText(
      time,
    )
    await openTab(page, "Wakes")
    const wake = page.locator('table.wakes tr[data-wake="smoke-check"]')
    await expect(wake.locator("td.next")).toHaveText(time)
    await openTab(page, "History")
    await expect(page.locator("table.history td.time").first()).toHaveText(time)
    await openTab(page, "Jobs")
    const job = page.locator('table.jobs tr[data-job="smoke-report"]')
    await expect(job.locator("td.next")).toHaveText(
      /^\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d PT \(in \S+( \S+)?\)$/,
    )
    await openTab(page, "Locks")
    const until = page.locator('table.locks tr[data-lock="gpu-0"] .until')
    await expect(until).toHaveText(
      /^until \d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d PT \(in \S+( \S+)?\)$/,
    )
  })
})

// The owner, 2026-11-09: --soft (table heads, the totals row, bar tracks) a
// little darker in light and a little lighter in dark.
test("layout: --soft is #efefef in light and #292f36 in dark; a table head shows it", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Agents")
  const head = page.locator("table.agents thead th").first()
  const soft = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--soft")
        .trim(),
    )
  const isDark = () =>
    page.evaluate(() => document.documentElement.classList.contains("dark"))
  const seen: Record<string, [string, string]> = {}
  for (let i = 0; i < 2; i++) {
    const dark = await isDark()
    seen[dark ? "dark" : "light"] = [
      await soft(),
      await head.evaluate((th) => getComputedStyle(th).backgroundColor),
    ]
    await page.getByRole("button", { name: "Light or dark" }).click()
    // the theme's class follows a moment after the click
    await expect.poll(isDark).toBe(!dark)
  }
  expect(seen.light).toEqual(["#efefef", "rgb(239, 239, 239)"])
  expect(seen.dark).toEqual(["#292f36", "rgb(41, 47, 54)"])
})

// The owner, 2026-11-09: the live Agents page overflowed a laptop screen
// (1280 px: 128 px too wide) with agents that have a long description, a
// model, spend and context. The fixture's agents had none of these, so the
// page check above passed. Here, agents shaped like the live ones. Since
// 2026-11-23 (an agent's ID in whole parts; the description's 250 px of
// that day went again on 2026-12-05) the table may be wider than the frame
// at 1280 px and then scrolls inside it, never the window. Since 1.1.0-rc7 its Host column
// keeps 6rem (it had shrunk to five letters a line), which makes the table
// 35 px wider: with these long values it fits from about 1480 px, so 1512.
test("layout: Agents with long descriptions, models, spend and context fits 1512 px; at 1280 px it scrolls inside the frame", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const host = "smoke:fit:1"
  const ids = ["fit:meeting-imports", "fit:update-loop", "fit:update-loop-dev"]
  const sessions = ids.map((_, i) => `ses_e5fd30916ffeIdXcXQ7PtUBb5${i}`)
  try {
    const hello = await api.post(`/v1/hosts/${host}/hello`, {
      headers: bearer(consumer),
      data: {
        instance: "i-fit",
        machine: "smoke",
        directory: "/home/someone/Projects-Work",
        sessions,
      },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    for (const [i, id] of ids.entries()) {
      const t = await api.post(
        `/v1/hosts/${host}/sessions/${sessions[i]}/token`,
        { headers: bearer(consumer), data: { instance: "i-fit" } },
      )
      const token = (await t.json()).token
      const reg = await api.post("/v1/agents", {
        headers: bearer(token),
        data: {
          id,
          description:
            "Developer session for the update-loop agent " +
            "(workspace/_custom/agents/autocode/update-loop/); changes and " +
            "tests the loop's files, never runs the loop.",
        },
      })
      expect([200, 201]).toContain(reg.status())
      const step = await api.post(`/v1/hosts/${host}/events`, {
        headers: bearer(consumer),
        data: {
          instance: "i-fit",
          events: [
            {
              type: "cost",
              session: sessions[i],
              usd: 53.61,
              context: 501_000,
              limit: 1_000_000,
              // one of them on a model with a name in OpenCode's model list
              // (the owner, 2026-11-17), a long one; a name is its model's,
              // for every agent on it, so that one has a model of its own
              ...(i === 1
                ? {
                    model: "nvidia-ih/azure/anthropic/claude-opus-5-5",
                    model_name: "Opus 5.5 (1M context)",
                  }
                : i === 0
                  ? // a claude-agent model: its ID has no version
                    { model: "claude-agent/fable", model_name: "Fable 5.2" }
                  : {
                      model: "nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5",
                    }),
              // the Effort column (the owner, 2026-11-17), a long one
              effort: "medium",
            },
            // and the widest status, working: its turn runs
            { type: "turn.started", session: sessions[i] },
          ],
        },
      })
      expect(step.ok()).toBe(true)
    }
    await signIn(page, admin)
    for (const width of [1280, 1512]) {
      await page.setViewportSize({ width, height: 800 })
      await openTab(page, "Agents")
      const row = page.locator(`table.agents tr[data-agent="${ids[2]}"]`)
      await expect(row.locator("td.model code")).toHaveText(
        "nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5@medium",
      )
      await expect(row.locator("td.model .provider")).toHaveText(
        "nvidia-ih/aws/anthropic/",
      )
      // a model with a name reads the same; its name is the tooltip, and
      // under it what a click on the cell does (1.4.4)
      const named = page.locator(
        `table.agents tr[data-agent="${ids[1]}"] td.model`,
      )
      await expect(named.locator("code")).toHaveText(
        "nvidia-ih/azure/anthropic/claude-opus-5-5@medium",
      )
      await expect(named).toHaveAttribute(
        "title",
        "Opus 5.5 (1M context)\nClick to set the model and effort",
      )
      // a claude-agent model with its version (the owner, 2026-11-17: "like
      // claude-agent/fable (5.2)"); no other provider's
      await expect(
        page.locator(`table.agents tr[data-agent="${ids[0]}"] td.model code`),
      ).toHaveText("claude-agent/fable@medium (5.2)")
      await expect(named.locator(".version")).toHaveCount(0)
      // the effort after a grey @, in no column of its own (1.4.0)
      await expect(row.locator("td.model .at")).toHaveText("@")
      await expect(row.locator("td.model .effort")).toHaveText("medium")
      await expect(row.locator("td.effort")).toHaveCount(0)
      await expect(row.locator("td.status")).toContainText("working")
      await expect(row.locator("td.spend")).toContainText(" today / $")
      const over = await overflow(page)
      expect(over.page, `Agents at ${width}`).toBe(0)
      if (width === 1512) expect(over.frame, `Agents at ${width}`).toBe(0)
      // the ID keeps its parts whole: no line of it is narrower than its
      // longest part (the description has no minimum width since 1.4.0)
      const id = await row.locator("td.id code").evaluate((code) => ({
        parts: [...code.querySelectorAll(".id-part")].map((part) => ({
          text: part.textContent,
          lines: part.getClientRects().length,
        })),
      }))
      expect(id.parts, `Agents at ${width}`).toEqual(
        ["fit:", "update-", "loop-", "dev"].map((text) => ({ text, lines: 1 })),
      )
    }
  } finally {
    for (const id of ids)
      await api.delete(`/v1/agents/${id}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * 1.1.0 (the owner, 2026-11-20: "implement 1-3, 5, 6, 7", from the review of
 * real sessions): what each wake costs, and a check that may run for
 * minutes. An agent of the test's own: its wake is set in the form with a
 * Check Timeout, fired, and the turn its prompt starts costs $1.25 in two
 * steps; Last 7 Days says so, sorts, and the page still fits 1280 px.
 */
test("Wakes: Last 7 Days says what a wake cost; a check shows its own time limit", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 15_000 })
  const host = "smoke:week:1"
  const session = "ses_week1"
  const id = "week:agent"
  const events = (list: unknown[]) =>
    api.post(`/v1/hosts/${host}/events`, {
      headers: bearer(consumer),
      data: { instance: "i-week", events: list },
    })
  try {
    const hello = await api.post(`/v1/hosts/${host}/hello`, {
      headers: bearer(consumer),
      data: {
        instance: "i-week",
        machine: "smoke",
        directory: "/work/week",
        sessions: [session],
      },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    const issued = await api.post(
      `/v1/hosts/${host}/sessions/${session}/token`,
      { headers: bearer(consumer), data: { instance: "i-week" } },
    )
    const reg = await api.post("/v1/agents", {
      headers: bearer((await issued.json()).token),
      data: { id, description: "for the Wakes tab's Last 7 Days" },
    })
    expect([200, 201]).toContain(reg.status())

    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    await openTab(page, "Wakes")
    const form = page.locator("details.panel")
    await form.locator("summary", { hasText: "Set a Wake" }).click()
    await page.getByLabel("Agent ID", { exact: true }).fill(id)
    await page.getByLabel("Name", { exact: true }).fill("hourly")
    await page.getByLabel("Trigger", { exact: true }).fill("fire-only")
    await page.getByLabel("Text", { exact: true }).fill("The hourly pass.")
    await page.getByLabel("Check", { exact: true }).fill("./hourly.sh")
    await page.getByLabel("Check Timeout", { exact: true }).fill("5m")
    // the check and its time limit share one row of the form
    const boxes = await Promise.all(
      ["Check", "Check Timeout"].map((l) =>
        page.getByLabel(l, { exact: true }).boundingBox(),
      ),
    )
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(2)
    await form.getByRole("button", { name: "Set Wake" }).click()
    await expect(form.locator(".notice")).toHaveText(`Set ${id}'s wake hourly.`)
    const wake = page.locator(
      `table.wakes tbody[data-agent="${id}"] tr[data-wake="hourly"]`,
    )
    await expect(wake.locator("td.check code")).toHaveText("./hourly.sh")
    await expect(wake.locator("td.check .limit")).toHaveText("up to 5m")
    await expect(wake.locator("td.week")).toHaveText("—")

    // fired: the plugin's part is played here: the prompt is taken, its
    // turn starts, runs two steps and ends
    await wake.getByRole("button", { name: "Fire" }).click()
    let prompt: any
    await expect
      .poll(
        async () => {
          const next = await api.get(
            `/v1/hosts/${host}/next?wait=0&instance=i-week`,
            { headers: bearer(consumer) },
          )
          prompt = ((await next.json()).instructions ?? []).find(
            (i: any) => i.type === "inject",
          )
          return prompt?.payload?.text ?? ""
        },
        { timeout: 20_000 },
      )
      .toContain('[autocode] wake "hourly" fired by the owner')
    const done = await events([
      { type: "ack", id: prompt.id, ok: true, result: null },
      { type: "turn.started", session },
      { type: "cost", session, usd: 1, context: 1000, step: "week-1" },
      { type: "cost", session, usd: 0.25, context: 1200, step: "week-2" },
      { type: "turn.ended", session, outcome: "succeeded" },
    ])
    expect(done.ok(), await done.text()).toBe(true)

    const week = wake.locator("td.week")
    await expect(week.locator(".usd")).toHaveText("$1.25", { timeout: 15_000 })
    await expect(week.locator(".turns")).toHaveText("1 turn")
    await expect(week).toHaveAttribute(
      "title",
      "Last 7 days: 1 turn, $1.25. It fell due 0 times; its check skipped 0.",
    )
    // the dollars at the right, the turns under them, in the grey of a note
    const right = await week.evaluate((td) => getComputedStyle(td).textAlign)
    expect(right).toBe("right")
    const [usd, turns] = await Promise.all(
      [".usd", ".turns"].map((s) => week.locator(s).boundingBox()),
    )
    expect(turns!.y).toBeGreaterThan(usd!.y + 5)
    // the heading takes two lines at most ("7 Days" stays together), and
    // a text gets a fair share of the table, not a few words a line
    const head = page.locator("table.wakes thead th", {
      hasText: "Last 7 Days",
    })
    const lines = await head.evaluate((th) => {
      const style = getComputedStyle(th)
      const inner =
        th.getBoundingClientRect().height -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom)
      return inner / Number.parseFloat(style.lineHeight)
    })
    expect(lines).toBeLessThan(2.5)
    const textWidth = await wake
      .locator("td.text")
      .evaluate((td) => td.getBoundingClientRect().width)
    expect(textWidth).toBeGreaterThan(250)
    // the heading sorts, and the page fits
    await expect(
      page.locator("table.wakes thead th", { hasText: "Last 7 Days" }),
    ).toHaveCount(1)
    await page
      .locator("table.wakes thead th", { hasText: "Last 7 Days" })
      .getByRole("button")
      .click()
    await expect(week.locator(".usd")).toHaveText("$1.25")
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  } finally {
    await api.delete(`/v1/agents/${id}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

// The owner, 2026-11-17: "mak idle status dot different color than green":
// an idle agent's dot is sky blue (the Inbox's Question color), in both
// themes; working keeps the green, and no two statuses share a color but
// paused and waiting (amber).
test("status dots: idle is sky blue, not working's green, in both themes", async ({
  page,
}) => {
  await signIn(page, admin)
  const colors = () =>
    page.evaluate(() => {
      const dot = (kind: string) => {
        const d = document.createElement("span")
        d.className = `dot ${kind}`
        document.body.append(d)
        const color = getComputedStyle(d).backgroundColor
        d.remove()
        return color
      }
      return {
        idle: dot("idle"),
        ok: dot("ok"),
        warn: dot("warn"),
        off: dot("off"),
        err: dot("err"),
      }
    })
  const isDark = () =>
    page.evaluate(() => document.documentElement.classList.contains("dark"))
  const want = { light: "rgb(17, 136, 204)", dark: "rgb(102, 204, 255)" }
  for (let i = 0; i < 2; i++) {
    const dark = await isDark()
    const seen = await colors()
    expect(seen.idle, dark ? "dark" : "light").toBe(
      want[dark ? "dark" : "light"],
    )
    expect(new Set(Object.values(seen)).size, "five colors").toBe(5)
    await page.getByRole("button", { name: "Light or dark" }).click()
    await expect.poll(isDark).toBe(!dark)
  }
  // an agent of this test's own, just registered: idle, with that dot
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const host = "smoke:dots:1"
  try {
    const hello = await api.post(`/v1/hosts/${host}/hello`, {
      headers: bearer(consumer),
      data: {
        instance: "i-dots",
        machine: "smoke",
        directory: "/home/someone/dots",
        sessions: ["ses_dots"],
      },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    const t = await api.post(`/v1/hosts/${host}/sessions/ses_dots/token`, {
      headers: bearer(consumer),
      data: { instance: "i-dots" },
    })
    const reg = await api.post("/v1/agents", {
      headers: bearer((await t.json()).token),
      data: { id: "dots:idle", description: "An idle agent" },
    })
    expect([200, 201]).toContain(reg.status())
    // the list is loaded anew when its tab opens
    await openTab(page, "Hosts")
    await openTab(page, "Agents")
    const row = page.locator('table.agents tr[data-agent="dots:idle"]')
    await expect(row.locator("td.status")).toContainText("idle")
    await expect(row.locator("td.status .dot")).toHaveClass(/\bidle\b/)
  } finally {
    await api.delete("/v1/agents/dots:idle", { headers: bearer(admin) })
    await api.dispose()
  }
})

// The owner, 2026-11-09: the Inbox's Kind in color: Message green, Alert red,
// Question sky blue (Permission amber, Approval violet), in both themes.
test("the Inbox's Kind is colored by kind, in both themes", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Inbox")
  const kind = page
    .locator("table.inbox tr[data-item] td.kind", { hasText: /^Message$/ })
    .first()
  const isDark = () =>
    page.evaluate(() => document.documentElement.classList.contains("dark"))
  const want = {
    light: {
      message: "rgb(34, 136, 68)",
      alert: "rgb(204, 51, 51)",
      question: "rgb(17, 136, 204)",
      permission: "rgb(187, 119, 0)",
      approval: "rgb(119, 68, 204)",
    },
    dark: {
      message: "rgb(68, 204, 136)",
      alert: "rgb(238, 119, 119)",
      question: "rgb(102, 204, 255)",
      permission: "rgb(221, 170, 68)",
      approval: "rgb(187, 153, 255)",
    },
  }
  for (let i = 0; i < 2; i++) {
    const dark = await isDark()
    const theme = dark ? "dark" : "light"
    // every kind's class, measured on one cell
    const seen = await kind.evaluate((td) => {
      const out: Record<string, string> = {}
      for (const k of [
        "message",
        "alert",
        "question",
        "permission",
        "approval",
      ]) {
        td.className = `kind kind-${k}`
        out[k] = getComputedStyle(td).color
      }
      td.className = "kind kind-message"
      return out
    })
    expect(seen, theme).toEqual(want[theme])
    await page.getByRole("button", { name: "Light or dark" }).click()
    await expect.poll(isDark).toBe(!dark)
  }
})

// The owner, 2026-11-09: the Messages tab's Processed box (2026-11-10: not
// Read), off by default, right of Refresh like the other tabs' boxes; off, no
// read message shows.
/*
 * The owner, 2026-11-17: "add from/to filter fieldfs to messages tab", and
 * "treat filters as if * is added before and after what is typed": From and
 * To filter the real server's messages; a part of an ID finds it; the
 * address keeps them.
 */
test("Messages: the From and To filters, matched anywhere, kept in the address", async ({
  page,
}) => {
  await signIn(page, admin)
  await openTab(page, "Messages")
  await page.locator("#show-processed").check()
  const rows = page.locator("table.messages tbody tr[data-message]")
  await expect(rows.first()).toBeVisible()
  const from = page.locator(".toolbar #message-from")
  const to = page.locator(".toolbar #message-to")
  // a part of the long agent's ID
  await from.fill("laptop:glm")
  await from.press("Enter")
  await expect(page).toHaveURL(/[?&]from=laptop/)
  await expect(rows.first()).toBeVisible()
  for (const sender of await rows.locator("td.sender").allInnerTexts())
    expect(sender.trim()).toBe(LONG.agent)
  await to.fill("own")
  await expect(page).toHaveURL(/[?&]to=own/, { timeout: 5000 })
  for (const recipient of await rows.locator("td.recipient").allInnerTexts())
    expect(recipient.trim()).toBe("owner")
  await page.reload()
  await expect(from).toHaveValue("laptop:glm")
  await expect(to).toHaveValue("own")
  await to.fill("nobody-at-all")
  await to.press("Enter")
  // the reload put the Processed box off again: only what waits is asked
  // for, and the table says so (the review before 1.0.0)
  await expect(page.locator("table.messages tbody")).toHaveText(
    "No message that waits matches the From and To filters " +
      "(the Processed box shows the processed ones).",
  )
  await page.locator("#show-processed").check()
  await expect(page.locator("table.messages tbody")).toHaveText(
    "No message matches the From and To filters.",
  )
  await from.fill("")
  await to.fill("")
  await to.press("Enter")
  await expect(page).not.toHaveURL(/from=|to=/)
})

test("Messages: the Processed box is off by default and hides processed messages", async ({
  page,
}) => {
  await signIn(page, admin)
  await page.getByRole("link", { name: "Messages", exact: true }).click()
  const box = page.locator(".toolbar #show-processed")
  await expect(box).not.toBeChecked()
  await expect(page.locator(".toolbar label.check")).toHaveText("Processed")
  await expect(page.locator("table.messages tbody")).toBeVisible()
  const states = await page
    .locator("table.messages tr[data-message] td.state")
    .allTextContents()
  expect(states.filter((s) => s.startsWith("processed"))).toEqual([])
  await box.check()
  await expect
    .poll(async () =>
      (
        await page
          .locator("table.messages tr[data-message] td.state")
          .allTextContents()
      ).some((s) => s.startsWith("processed")),
    )
    .toBe(true)
})

// The owner, 2026-11-09: a group folds and opens on a click on its heading,
// and stays so after a reload.
test("Agents: a machine's group folds on a click and stays folded after a reload", async ({
  page,
}) => {
  await signIn(page, admin)
  const group = page.locator('table.agents tbody[data-machine="smoke"]')
  const heading = group.locator("tr.group th")
  await expect(group.locator("tr[data-agent]").first()).toBeVisible()
  await heading.click()
  await expect(group.locator("tr[data-agent]")).toHaveCount(0)
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  await page.reload()
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  await expect(group.locator("tr[data-agent]")).toHaveCount(0)
  // the chevron 2 px below the text's baseline; the folded count 11 px after
  // the name (the owner, 2026-11-09)
  await expect(heading.locator(".chevron")).toHaveCSS("vertical-align", "-2px")
  await expect(heading.locator(".fold-count")).toHaveCSS("margin-left", "11px")
  await heading.press("Enter")
  await expect(group.locator("tr[data-agent]").first()).toBeVisible()
})

// The owner, 2026-11-09: "make expand/collapse markers and animation like
// they are on group expansion": the forms' title lines and the Costs tab's
// Days and Turns buttons (one button, Details, until 1.2.0) show the group
// headings' chevron, turned the same way when closed and open, with the
// same turn.
test("expand/collapse markers: the forms and the Costs tab's Days and Turns have the group headings' chevron and turn", async ({
  page,
}) => {
  type Look = {
    image: string
    width: string
    height: string
    gap: string
    transition: string
    transform: string
  }
  // its marker's look, measured in the page (on the element or its ::before)
  const look = (el: Locator, pseudo: string | null): Promise<Look> =>
    el.evaluate((e, p) => {
      const css = getComputedStyle(e, p)
      return {
        image: css.backgroundImage,
        width: css.width,
        height: css.height,
        gap: css.marginRight,
        transition: `${css.transitionProperty} ${css.transitionDuration}`,
        transform: css.transform,
      }
    }, pseudo)
  await signIn(page, admin)
  // the group heading: open, then folded (and back)
  const heading = page.locator(
    'table.agents tbody[data-machine="smoke"] tr.group th',
  )
  const chevron = heading.locator(".chevron")
  const open = await look(chevron, null)
  await heading.click()
  await expect(heading).toHaveAttribute("aria-expanded", "false")
  // after its turn: a quarter turn (rotate(-90deg))
  await expect
    .poll(() => chevron.evaluate((e) => getComputedStyle(e).transform))
    .toBe("matrix(0, -1, 1, 0, 0, 0)")
  const closed = await look(chevron, null)
  await heading.click()
  await expect(heading).toHaveAttribute("aria-expanded", "true")
  expect(open.image).toContain("svg")
  expect(closed.transform).not.toBe(open.transform)
  const settled = async (el: Locator, want: string) =>
    expect
      .poll(() => el.evaluate((e) => getComputedStyle(e, "::before").transform))
      .toBe(want)
  for (const [tab, title] of [
    ["Messages", "Send a Message"],
    ["Wakes", "Set a Wake"],
    ["Jobs", "Set a Job"],
  ]) {
    await openTab(page, tab!)
    const summary = page.locator("details.panel summary", { hasText: title })
    // no marker of the browser's own
    expect(
      await summary.evaluate((e) => getComputedStyle(e).listStyleType),
      tab,
    ).toBe("none")
    await settled(summary, closed.transform)
    expect(await look(summary, "::before"), tab).toEqual(closed)
    // a form's marker sits on its title's baseline (the owner, 2026-11-17:
    // "make details.panel>summary:before vertical align 0px"); a group's
    // chevron keeps its place, 2 px below; the Days and Turns buttons'
    // is at the middle of its label (the owner, 2026-11-27)
    expect(
      await summary.evaluate(
        (e) => getComputedStyle(e, "::before").verticalAlign,
      ),
      tab,
    ).toBe("0px")
    await summary.click()
    await settled(summary, open.transform)
    expect(await look(summary, "::before"), tab).toEqual(open)
    await summary.click()
  }
  await openTab(page, "Costs")
  const buttons = page.locator(
    'table.costs tr[data-agent="smoke:agent"] > td.actions',
  )
  for (const name of ["Days", "Turns"]) {
    const one = buttons.getByRole("button", { name, exact: true })
    await settled(one, closed.transform)
    expect(await look(one, "::before"), name).toEqual(closed)
    expect(
      await one.evaluate((e) => getComputedStyle(e, "::before").verticalAlign),
      name,
    ).not.toBe("-2px")
    await one.click()
    await expect(one).toHaveAttribute("aria-expanded", "true")
    await settled(one, open.transform)
    expect(await look(one, "::before"), name).toEqual(open)
  }
  // Turns is open: Days' marker turned back
  await settled(
    buttons.getByRole("button", { name: "Days", exact: true }),
    closed.transform,
  )
  // the two buttons sit side by side, on one line
  const boxes = await buttons
    .locator("button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top))
  expect(boxes.length).toBe(2)
  expect(Math.abs(boxes[0]! - boxes[1]!)).toBeLessThanOrEqual(1)
})

// The owner, 2026-11-09: the "..." row is only its dots, bigger, centered in
// its cell both ways, and the row itself takes the click (no button).
test("the ... row: only its dots, bigger and centered, the cell its control", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  try {
    for (let i = 0; i < 14; i++) {
      await api.put("/v1/me/wakes/dots-check", {
        headers: bearer(sessionToken),
        data: { text: `Dots ${i}.`, trigger: "fire-only" },
      })
      await api.delete("/v1/me/wakes/dots-check", {
        headers: bearer(sessionToken),
      })
    }
  } finally {
    await api.dispose()
  }
  await signIn(page, admin)
  await openTab(page, "History")
  const td = page.locator("table.history tr.more-rows td")
  await expect(td).toHaveText("...")
  await expect(td.locator("button")).toHaveCount(0)
  const look = await td.evaluate((e) => {
    const css = getComputedStyle(e)
    const body = parseFloat(getComputedStyle(document.body).fontSize)
    return {
      align: css.textAlign,
      valign: css.verticalAlign,
      bigger: parseFloat(css.fontSize) > body,
      cursor: css.cursor,
    }
  })
  expect(look).toEqual({
    align: "center",
    valign: "middle",
    bigger: true,
    cursor: "pointer",
  })
  // the dots themselves (their ink, not the text's box: periods sit on the
  // baseline) in the middle of the cell, up and down
  const gap = await td.evaluate((e) => {
    const dots = e.querySelector(".dots") as HTMLElement
    const probe = document.createElement("span")
    probe.style.cssText =
      "display:inline-block;width:0;height:0;vertical-align:baseline"
    dots.appendChild(probe)
    const baseline = probe.getBoundingClientRect().bottom
    probe.remove()
    const css = getComputedStyle(dots)
    const ctx = document.createElement("canvas").getContext("2d")!
    ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`
    const m = ctx.measureText(dots.textContent ?? "")
    const ink =
      (baseline -
        m.actualBoundingBoxAscent +
        baseline +
        m.actualBoundingBoxDescent) /
      2
    const c = e.getBoundingClientRect()
    return Math.round((ink - (c.top + c.bottom) / 2) * 10) / 10
  })
  expect(Math.abs(gap), `the dots are ${gap} px off the middle`).toBeLessThan(2)
  const rows = page.locator("table.history tr[data-entry]")
  const before = await rows.count()
  await td.press("Enter")
  await expect.poll(() => rows.count()).toBeGreaterThan(before)
})

/*
 * The owner, 2026-11-17: "make opencode 2.3 base minumum supported versiobn":
 * a machine whose OpenCode is older is refused; the Hosts tab lists it,
 * offline and marked under its version, and the Inbox has one alert for it.
 * Last in the file: its host and alert stay out of the other tests' lists.
 */
test("Hosts: a machine whose OpenCode is older than the minimum is marked, and alerted in the Inbox", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const host = "oldmac:work:1"
  const title = `Host ${host} runs OpenCode v2.2.0: too old for Autocode`
  try {
    for (let i = 0; i < 2; i++) {
      const hello = await api.post(`/v1/hosts/${host}/hello`, {
        headers: bearer(consumer),
        data: {
          instance: "i-old",
          machine: "oldmac",
          directory: "/Users/someone/work",
          opencode: { version: "2.2.0" },
          plugin: { version: "1.0.0" },
        },
      })
      expect(hello.status()).toBe(426)
      expect((await hello.json()).error.code).toBe("opencode_too_old")
    }
    await signIn(page, admin)
    await openTab(page, "Hosts")
    const row = page.locator(`table.hosts tr[data-host="${host}"]`)
    await expect(row.locator("td.status")).toHaveText("offline")
    const cell = row.locator("td.opencode")
    const mark = cell.locator(".too-old")
    await expect(mark).toHaveText("too old: needs v2.3.0 or later")
    await expect(cell).toContainText("v2.2.0")
    // under the version, in the error color
    const look = await cell.evaluate((td) => {
      const m = td.querySelector(".too-old") as HTMLElement
      const probe = document.createElement("span")
      probe.className = "errmsg"
      document.body.append(probe)
      const err = getComputedStyle(probe).color
      probe.remove()
      const range = document.createRange()
      range.selectNodeContents(td.firstChild!)
      return {
        color: getComputedStyle(m).color === err,
        under:
          m.getBoundingClientRect().top >=
          range.getBoundingClientRect().bottom - 1,
      }
    })
    expect(look).toEqual({ color: true, under: true })
    // a host of a current OpenCode has no mark
    await expect(
      page.locator("table.hosts tr[data-host] .too-old"),
    ).toHaveCount(1)
    // it shows with the Offline box off too, where the server lists it (the
    // review before 1.0.0: the default view hid the mark)
    await page.getByRole("checkbox", { name: "Offline" }).uncheck()
    await expect(mark).toBeVisible()
    await page.getByRole("checkbox", { name: "Offline" }).check()
    await openTab(page, "Inbox")
    await expect(
      page.locator("table.inbox tr[data-item]").filter({ hasText: title }),
    ).toHaveCount(1)
  } finally {
    const items = (
      await (await api.get("/v1/inbox", { headers: bearer(admin) })).json()
    ).items.filter((i: any) => i.title === title)
    for (const i of items)
      await api.post(`/v1/inbox/${i.id}/close`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * 1.1.0 (the owner, 2026-11-20: "implement 1-3, 5, 6, 7"): a message to the
 * owner that an agent marked as a report (it needs no answer) reads Report,
 * in grey, in both themes; the Reports box, on at first, hides the reports
 * and is remembered across a reload. An agent of the test's own.
 */
test("Inbox: a report reads Report, in grey; the Reports box hides them and is remembered", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 15_000 })
  const host = "smoke:report:1"
  const session = "ses_report1"
  const id = "report:agent"
  try {
    const hello = await api.post(`/v1/hosts/${host}/hello`, {
      headers: bearer(consumer),
      data: {
        instance: "i-report",
        machine: "smoke",
        directory: "/work/report",
        sessions: [session],
      },
    })
    expect(hello.ok(), await hello.text()).toBe(true)
    const issued = await api.post(
      `/v1/hosts/${host}/sessions/${session}/token`,
      { headers: bearer(consumer), data: { instance: "i-report" } },
    )
    const token = (await issued.json()).token
    const reg = await api.post("/v1/agents", {
      headers: bearer(token),
      data: { id, description: "for the Inbox's reports" },
    })
    expect([200, 201]).toContain(reg.status())
    for (const data of [
      {
        to: "owner",
        subject: "Nightly run",
        text: "All three folds finished.",
        report: true,
      },
      { to: "owner", subject: "Budget", text: "May I spend $5 more?" },
    ]) {
      const sent = await api.post("/v1/messages", {
        headers: bearer(token),
        data,
      })
      expect(sent.ok(), await sent.text()).toBe(true)
    }

    await signIn(page, admin)
    await openTab(page, "Inbox")
    await page.getByLabel("Agent", { exact: true }).fill(id)
    const rows = page.locator("table.inbox tr[data-item]")
    await expect(rows).toHaveCount(2)
    const report = rows.filter({
      hasText: 'Report from report:agent: "Nightly',
    })
    const plain = rows.filter({ hasText: 'Message from report:agent: "Budget' })
    await expect(report.locator("td.kind")).toHaveText("Report")
    await expect(plain.locator("td.kind")).toHaveText("Message")
    // grey, not a message's green, in both themes
    const isDark = () =>
      page.evaluate(() => document.documentElement.classList.contains("dark"))
    const color = (row: typeof report) =>
      row.locator("td.kind").evaluate((td) => getComputedStyle(td).color)
    for (let i = 0; i < 2; i++) {
      const dark = await isDark()
      const [grey, green] = [await color(report), await color(plain)]
      expect(grey, dark ? "dark" : "light").not.toBe(green)
      const [r, g, b] = grey.match(/\d+/g)!.map(Number)
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!)).toBeLessThan(40)
      await page.getByRole("button", { name: "Light or dark" }).click()
      await expect.poll(isDark).toBe(!dark)
    }
    // the box: on at first; off hides the reports, and a reload keeps it
    const box = page.getByLabel("Reports", { exact: true })
    await expect(box).toBeChecked()
    await box.uncheck()
    await expect(rows).toHaveCount(1)
    await expect(report).toHaveCount(0)
    await page.reload()
    await expect(page.getByLabel("Reports", { exact: true })).not.toBeChecked()
    await expect(page.locator("table.inbox tr[data-item]")).toHaveCount(1)
    await page.getByLabel("Reports", { exact: true }).check()
    await expect(report).toHaveCount(1)
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
    // closed like any message
    await report.getByRole("button", { name: "Close" }).click()
    await expect(page.locator(".toolbar .notice")).toHaveText(
      "Closed the report from report:agent.",
    )
    await expect(report).toHaveCount(0)
  } finally {
    await page.evaluate(() => localStorage.removeItem("autocode.inbox.reports"))
    await api.delete(`/v1/agents/${id}`, { headers: bearer(admin) })
    // its other message, kept open past the unregistering, is closed here
    const left = await api.get(`/v1/inbox?match=${encodeURIComponent(id)}`, {
      headers: bearer(admin),
    })
    for (const item of (await left.json()).items ?? [])
      await api.post(`/v1/inbox/${item.id}/close`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * 1.1.0-rc2 (the owner, 2026-11-20: "also, add red-pink hilight at the top
 * of inbox tab when it has messages for us", then "i dont see red-pink
 * hilight on inbox tab when we have messages"). The fixture's messages to
 * the owner wait: the Inbox tab's top 3 px are the logo's pink-red, on any
 * tab, in both themes, and the tab is as tall as its neighbours, selected
 * or not. With nothing waiting (the count answered for the server here) the
 * tab looks like the others.
 */
test("the Inbox tab's top edge is red-pink while something waits for the owner, in both themes", async ({
  page,
}) => {
  const TINT = "rgb(232, 67, 110)"
  await signIn(page, admin)
  const tab = (name: string) => page.getByRole("link", { name, exact: true })
  const look = (name: string) =>
    tab(name).evaluate((a) => {
      const s = getComputedStyle(a)
      return {
        top: s.borderTopColor,
        shadow: s.boxShadow,
        height: Math.round(a.getBoundingClientRect().height * 10) / 10,
      }
    })
  await expect(tab("Inbox")).toHaveClass(/has-items/)
  await expect(tab("Inbox")).toHaveAttribute(
    "title",
    /^(1 item waits|\d+ items wait) for you$/,
  )
  const isDark = () =>
    page.evaluate(() => document.documentElement.classList.contains("dark"))
  for (let i = 0; i < 2; i++) {
    const theme = (await isDark()) ? "dark" : "light"
    // not selected: on the Hosts tab
    await openTab(page, "Hosts")
    const inbox = await look("Inbox")
    const other = await look("Messages")
    expect(inbox.top, theme).toBe(TINT)
    expect(inbox.shadow, theme).toContain(`${TINT} 0px 2px 0px 0px inset`)
    expect(other.top, theme).not.toBe(TINT)
    expect(other.shadow, theme).toBe("none")
    expect(inbox.height, theme).toBe(other.height)
    // selected: as tall as another tab when that one is selected
    await openTab(page, "Messages")
    const selected = (await look("Messages")).height
    await openTab(page, "Inbox")
    const on = await look("Inbox")
    expect(on.top, theme).toBe(TINT)
    expect(on.height, theme).toBe(selected)
    await page.getByRole("button", { name: "Light or dark" }).click()
    await expect.poll(isDark).toBe(theme !== "dark")
  }
  // nothing waits: the tab is like the others
  await openTab(page, "Hosts")
  await page.route("**/v1/inbox/count", (route) =>
    route.fulfill({ json: { open: 0 } }),
  )
  await page.reload()
  await expect(tab("Hosts")).toBeVisible()
  await expect(tab("Inbox")).not.toHaveClass(/has-items/)
  expect((await look("Inbox")).top).toBe((await look("Messages")).top)
  expect((await look("Inbox")).shadow).toBe("none")
  await expect(tab("Inbox")).not.toHaveAttribute("title", /.+/)
})

/*
 * 1.2.0: a link between servers (the owner, 2026-11-28: "1 token file on
 * each side", "2 every agent"). Settings lists the links, read-only: a link
 * is added and removed with the CLI, where its token file is. A message
 * from another server's agent names it as SERVER/AGENT, in plain text (it
 * is not on this server's Agents page), and the From filter takes that
 * address.
 */
test("Linked Servers: Settings lists a link with its state, what waits for it and why; a message from SERVER/AGENT is plain text on Messages, and From filters by it", async ({
  page,
}) => {
  const api = await request.newContext({ baseURL: base, timeout: 10_000 })
  const far = "web-far"
  // nothing listens there
  const url = "http://127.0.0.1:9"
  const token = `acl_${"W".repeat(43)}`
  const hex = () => crypto.randomUUID().replaceAll("-", "").slice(0, 20)
  const id = `m_${hex()}`
  try {
    const info = await (await api.get("/v1/info")).json()
    const added = await api.post("/v1/links", {
      headers: bearer(admin),
      data: { server: far, url, token },
    })
    expect(added.status(), await added.text()).toBe(201)
    const local = await ownAgent(api, "link:local")
    // the far server hands over a message of one of its agents
    const taken = await api.post("/v1/links/messages", {
      headers: bearer(token),
      data: {
        from_server: far,
        to_server: info.id,
        message: {
          id,
          send_id: `s_${hex()}`,
          from: "far:lead",
          to: "link:local",
          subject: "From afar",
          text: "Hello from another server.",
          reply_to: null,
        },
      },
    })
    expect(taken.status(), await taken.text()).toBe(201)
    // and a local agent answers: nothing is reached at the link's URL, so
    // its copy waits
    const sent = await api.post("/v1/messages", {
      headers: bearer(local),
      data: { to: `${far}/far:lead`, text: "Anyone there?", reply_to: id },
    })
    expect(sent.status(), await sent.text()).toBe(201)
    const waits = (await sent.json()).waiting
    expect(waits).toHaveLength(1)

    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    await openTab(page, "Settings")
    const section = page.locator("section.linked-servers")
    await expect(section.locator("h2")).toHaveText("Linked Servers")
    await expect(section.locator("thead th")).toHaveText([
      "Server",
      "URL",
      "State",
      "Last Contact",
      "Waiting",
      "Next Try",
      "Error",
    ])
    const cells = section.locator(`tr[data-server="${far}"] td`)
    await expect(cells).toHaveCount(7)
    await expect(cells.nth(0)).toHaveText(far)
    await expect(cells.nth(1)).toHaveText(url)
    await expect(cells.nth(2)).toHaveText("Failing")
    await expect(cells.nth(2).locator(".dot.off")).toBeVisible()
    // a state, with its dot, stays on one line
    await expect(cells.nth(2)).toHaveCSS("white-space", "nowrap")
    // the far server was heard from; the next try has its time
    for (const at of [3, 5])
      await expect(cells.nth(at)).toHaveText(
        /\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d/,
      )
    await expect(cells.nth(4)).toHaveText("1")
    await expect(cells.nth(6)).toContainText(
      `cannot reach the Autocode server at ${url}`,
    )
    // read-only: nothing to press or fill in, but the heading that folds
    // the section (after 1.4.4)
    await expect(
      section.locator(".fold-body").locator("button, input, select"),
    ).toHaveCount(0)
    await expect(section.locator("button")).toHaveText(["Linked Servers"])
    // the section fits the frame, at 1280 and 1024 px
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      expect(await overflow(page), `Settings at ${width}`).toEqual({
        frame: 0,
        page: 0,
      })
    }
    await page.setViewportSize({ width: 1280, height: 800 })

    await openTab(page, "Messages")
    const got = page.locator(`table.messages tr[data-message="${id}"]`)
    const sender = got.locator("td.sender .id-plain")
    await expect(sender).toHaveText(`${far}/far:lead`)
    await expect(sender).toHaveAttribute(
      "title",
      `An agent of the server ${far}`,
    )
    // no link: that agent is not on this server's Agents page
    await expect(got.locator("td.sender a")).toHaveCount(0)
    await expect(got.locator("td.recipient a.id-link")).toHaveText("link:local")
    // the copy that waits for the far server: its recipient is the address
    const waiting = page.locator(
      `table.messages tr[data-message="${waits[0].id}"]`,
    )
    await expect(waiting.locator("td.recipient .id-plain")).toHaveText(
      `${far}/far:lead`,
    )
    await expect(waiting.locator("td.recipient a")).toHaveCount(0)
    // From takes the address, slash and all
    const from = page.locator(".toolbar #message-from")
    await from.fill(`${far}/far`)
    await from.press("Enter")
    await expect(page).toHaveURL(/[?&]from=web-far(%2F|\/)far/)
    const rows = page.locator("table.messages tbody tr[data-message]")
    await expect(got).toBeVisible()
    await expect(waiting).toHaveCount(0)
    for (const text of await rows.locator("td.sender").allInnerTexts())
      expect(text.trim()).toBe(`${far}/far:lead`)
    await from.fill("")
    await from.press("Enter")
    await expect(page).not.toHaveURL(/from=/)
  } finally {
    await api.delete(`/v1/links/${far}`, { headers: bearer(admin) })
    await api.dispose()
  }
})

/*
 * The Graph tab (1.4.0; the owner, 2026-12-05: "a tab that will show a
 * diagram of how agents are \"connected\" to each other through messages.
 * it should also have filter and unregistered tick and Days field"; of five
 * mockups: "name it Graph. use 4th variant - gravity, but add an option to
 * set circle sizes based on cost in x days, outgoinjg messages, incloming
 * messages, all messages"; "no need for side bar with details, just show
 * them as brief tooltip over agent's circle"; "make Graph tab third (after
 * agents)"; "no separate frame around graph, no explaining text before";
 * "move legenbd to bottom"). In a real browser, with real fonts and a real
 * pointer: the circles and lines of the messages, the sizes, the controls
 * in the address, the tooltip, a drag that lasts over a refresh, both
 * themes, and a page that fits its window.
 *
 * Its fixture is its own, made here at the end so that no other test's
 * lists get its messages: a lead that writes with a worker, with the owner
 * and with an agent of a linked server, and an agent that wrote to the lead
 * and unregistered. The filter "graph:" shows these alone.
 */
test.describe("Graph", () => {
  const far = "graph-far"
  const ONLY = "?match=graph:"
  // what the browser's console complained of, in the test that runs
  let errors: string[] = []

  test.beforeAll(async () => {
    const api = await request.newContext({ baseURL: base, timeout: 10_000 })
    try {
      // made already: after a failed test this runs again, and a second
      // set of messages would double every count
      const seen = await api.get("/v1/graph", { headers: bearer(admin) })
      expect(seen.ok(), await seen.text()).toBe(true)
      const ends = (await seen.json()).ends as { id: string }[]
      if (ends.some((e) => e.id === "graph:lead")) return
      const lead = await ownAgent(api, "graph:lead")
      const worker = await ownAgent(api, "graph:worker")
      const gone = await ownAgent(api, "graph:gone")
      const send = async (token: string, to: string, times: number) => {
        for (let i = 0; i < times; i++) {
          const sent = await api.post("/v1/messages", {
            headers: bearer(token),
            data: { to, subject: "Graph", text: `Message ${i + 1}.` },
          })
          expect(sent.status(), await sent.text()).toBe(201)
        }
      }
      await send(lead, "graph:worker", 5)
      await send(worker, "graph:lead", 3)
      await send(lead, "owner", 2)
      await send(admin, "graph:lead", 1)
      await send(gone, "graph:lead", 2)
      const left = await api.delete("/v1/me", { headers: bearer(gone) })
      expect(left.ok(), await left.text()).toBe(true)
      // an agent of a linked server writes to the lead: its server hands
      // the message over with the link's token; the link goes again, the
      // message stays
      const token = `acl_${"G".repeat(43)}`
      const hex = () => crypto.randomUUID().replaceAll("-", "").slice(0, 20)
      const info = await (await api.get("/v1/info")).json()
      const added = await api.post("/v1/links", {
        headers: bearer(admin),
        data: { server: far, url: "http://127.0.0.1:9", token },
      })
      expect(added.status(), await added.text()).toBe(201)
      const taken = await api.post("/v1/links/messages", {
        headers: bearer(token),
        data: {
          from_server: far,
          to_server: info.id,
          message: {
            id: `m_${hex()}`,
            send_id: `s_${hex()}`,
            from: "far:helper",
            to: "graph:lead",
            subject: "From afar",
            text: "Hello from another server.",
            reply_to: null,
          },
        },
      })
      expect(taken.status(), await taken.text()).toBe(201)
      await api.delete(`/v1/links/${far}`, { headers: bearer(admin) })
      // what they spent, for Size Cost: the lead four times the worker
      for (const [id, usd] of [
        ["graph:lead", 4],
        ["graph:worker", 1],
      ] as const) {
        const step = await api.post(`/v1/hosts/${id}:host:1/events`, {
          headers: bearer(consumer),
          data: {
            instance: "i1",
            events: [
              {
                type: "cost",
                session: `ses_${id.replace(/[^a-z0-9]/gi, "")}`,
                usd,
              },
            ],
          },
        })
        expect(step.ok(), await step.text()).toBe(true)
      }
    } finally {
      await api.dispose()
    }
  })

  test.beforeEach(({ page }) => {
    errors = []
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text())
    })
    page.on("pageerror", (e) => errors.push(String(e)))
  })
  // no error in the browser's console, whatever the test did
  test.afterEach(() => {
    expect(errors, "the browser's console").toEqual([])
  })

  const drawing = (page: Page) => page.locator("#frame svg.graph-drawing")
  const node = (page: Page, id: string) =>
    drawing(page).locator(`g.node[data-id="${id}"]`)
  const line = (page: Page, a: string, b: string) =>
    drawing(page).locator(`g.line[data-a="${a}"][data-b="${b}"]`)
  const radius = async (page: Page, id: string) =>
    Number(await node(page, id).locator("circle").getAttribute("r"))
  // The Graph tab at an address of its own, once the drawing lies still.
  async function openGraph(page: Page, query = "") {
    await signIn(page, admin)
    await page.goto(`/graph${query}`)
    await expect(drawing(page)).toHaveAttribute("data-settled", "1")
  }
  // Where every circle lies, by its ID.
  const places = (page: Page) =>
    drawing(page)
      .locator("g.node")
      .evaluateAll((all) =>
        all.map((g) => [
          g.getAttribute("data-id"),
          g.getAttribute("transform"),
        ]),
      )
  const summary = (page: Page) => page.locator("#frame p.graph-summary")
  const DAY = String.raw`\d\d-[A-Z][a-z]{2}-\d\d`
  // A picture for the review, kept with the run's output.
  async function shot(page: Page, name: string) {
    const out = process.env.OUT_DIR
    if (!out) return
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `${out}/graph/${name}.png`, fullPage: true })
  }

  test("the third tab, after Agents: the circles and lines of the messages, with no frame, no text above and the legend right below the line that counts", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    const tabs = page.locator("nav").first().locator("a")
    await expect(tabs.nth(1)).toHaveText("Agents")
    await expect(tabs.nth(2)).toHaveText("Graph")
    await tabs.nth(2).click()
    await expect(page).toHaveURL(/\/graph$/)
    await expect(tabs.nth(2)).toHaveClass(/\bon\b/)
    // the toolbar, as on the other tabs, with Size
    await expect(page.locator("#frame .toolbar label")).toHaveText([
      "Size",
      "Agent",
      "Days",
      "Unregistered",
    ])
    await expect(page.locator("#graph-size option")).toHaveText([
      "All Messages",
      "Sent",
      "Received",
      "Cost",
    ])
    await expect(page.locator("#graph-unregistered")).not.toBeChecked()
    await expect(page.locator("#frame footer")).toHaveText(
      /^Updated \d+s ago\.$/,
    )
    // the fixture's own: the lead, the ones it wrote with, and not the
    // one that unregistered
    await page.locator("#graph-match").fill("graph:")
    await page.locator("#graph-match").press("Enter")
    await expect(page).toHaveURL(/\/graph\?match=graph:$/)
    const svg = drawing(page)
    await expect(svg.locator("g.node")).toHaveCount(4)
    await expect(svg).toHaveAttribute("data-settled", "1")
    expect((await places(page)).map((p) => p[0])).toEqual([
      `${far}/far:helper`,
      "graph:lead",
      "graph:worker",
      "owner",
    ])
    await expect(summary(page)).toHaveText(
      new RegExp(`^4 agents · 3 connections · 12 messages · ${DAY} to ${DAY}$`),
    )
    // a circle with its ID under it; a square for the linked server's
    await expect(node(page, "graph:lead").locator("circle")).toHaveCount(1)
    await expect(node(page, "graph:lead").locator("text")).toHaveText([
      "graph:lead",
    ])
    await expect(node(page, `${far}/far:helper`).locator("rect")).toHaveCount(1)
    await expect(node(page, `${far}/far:helper`).locator("circle")).toHaveCount(
      0,
    )
    // as big as what it sent and received: 12 and 8 messages
    expect(await radius(page, "graph:lead")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(12),
      2,
    )
    expect(await radius(page, "graph:worker")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(8),
      2,
    )
    // one line for two, thicker for more messages
    await expect(svg.locator("g.line")).toHaveCount(3)
    const width = async (a: string, b: string) =>
      Number(
        await line(page, a, b)
          .locator("path.link")
          .getAttribute("stroke-width"),
      )
    expect(await width("graph:lead", "graph:worker")).toBeCloseTo(
      1 + 1.3 * Math.log2(9),
      2,
    )
    expect(await width("graph:lead", "owner")).toBeCloseTo(
      1 + 1.3 * Math.log2(4),
      2,
    )
    // with real fonts: every circle and name inside the drawing, no name
    // on another, and no name wider than the layout counted
    const boxes = await svg.evaluate((el) => {
      const box = (e: Element) => {
        const r = e.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      }
      // a unit of the drawing on the page: what shows of it is as wide
      const scale =
        el.getBoundingClientRect().width /
        Number(el.getAttribute("viewBox")!.split(" ")[2])
      return {
        svg: box(el),
        nodes: [...el.querySelectorAll("g.node")].map((g) => box(g)),
        names: [...el.querySelectorAll("text.lab")].map((t) => ({
          ...box(t),
          room: ((t.textContent ?? "").trim().length * 7.3 + 4) * scale,
        })),
      }
    })
    for (const b of boxes.nodes) {
      expect(b.left).toBeGreaterThanOrEqual(boxes.svg.left)
      expect(b.right).toBeLessThanOrEqual(boxes.svg.right)
      expect(b.top).toBeGreaterThanOrEqual(boxes.svg.top)
      expect(b.bottom).toBeLessThanOrEqual(boxes.svg.bottom)
    }
    boxes.names.forEach((a, i) => {
      expect(a.right - a.left, `name ${i}`).toBeLessThanOrEqual(a.room + 6)
      for (const b of boxes.names.slice(i + 1))
        expect(
          a.left < b.right &&
            b.left < a.right &&
            a.top < b.bottom &&
            b.top < a.bottom,
          `names ${i}`,
        ).toBe(false)
    })
    // no frame of its own and no ground: the page's panel shows through
    const look = await page.evaluate(() =>
      [".graph-web", "svg.graph-drawing"].map((q) => {
        const c = getComputedStyle(document.querySelector(q)!)
        return [
          c.borderTopWidth,
          c.borderLeftWidth,
          c.outlineStyle,
          c.boxShadow,
          c.backgroundColor,
        ].join(" ")
      }),
    )
    expect(look).toEqual([
      "0px 0px none none rgba(0, 0, 0, 0)",
      "0px 0px none none rgba(0, 0, 0, 0)",
    ])
    // nothing above it but the toolbar, the line that counts and the
    // legend right below that line, left-aligned (the owner, 2026-12-05:
    // "move color legend out of diagram to be right below graph summary,
    // left-aligned", "add 15px top margin to graph summary"); nothing
    // beside it
    const order = await page.evaluate(() => {
      const routed = document.querySelector("#frame > router-outlet + *")!
      const frame = document.getElementById("frame")!.getBoundingClientRect()
      const rect = (q: string) =>
        routed.querySelector(q)!.getBoundingClientRect()
      const web = rect(".graph-web")
      const legend = rect(".graph-legend")
      const line = rect("p.graph-summary")
      const first = rect(".graph-legend > span")
      return {
        parts: [...routed.children].map((c) => c.className.split(" ")[0]),
        // the frame's padding is 20 px
        left: web.left - frame.left,
        right: frame.right - web.right,
        legendUnderLine: legend.top - line.bottom,
        legendLeft: first.left - line.left,
        webUnderLegend: web.top - legend.bottom,
        lineMargin: getComputedStyle(routed.querySelector("p.graph-summary")!)
          .marginTop,
      }
    })
    expect(order.parts).toEqual([
      "toolbar",
      "graph-summary",
      "graph-legend",
      "graph-web",
      "muted",
    ])
    expect(order.left).toBeCloseTo(21, 0)
    expect(order.right).toBeCloseTo(21, 0)
    expect(order.legendUnderLine).toBeGreaterThanOrEqual(0)
    expect(order.legendUnderLine).toBeLessThan(12)
    expect(order.legendLeft).toBe(0)
    expect(order.webUnderLegend).toBeGreaterThanOrEqual(0)
    expect(order.lineMargin).toBe("15px")
    // Size stands on the left, right after Refresh ("move size selector to
    // the left after the refresh button"); the filter is on the right
    const bar = await page.evaluate(() => {
      const x = (q: string) =>
        document.querySelector(`#frame ${q}`)!.getBoundingClientRect()
      return {
        refresh: x(".toolbar > button").right,
        size: x("#graph-size").left,
        match: x("#graph-match").left,
        frame: x(".toolbar").width,
      }
    })
    expect(bar.size - bar.refresh).toBeLessThan(70)
    expect(bar.size).toBeGreaterThan(bar.refresh)
    expect(bar.match).toBeGreaterThan(bar.frame / 2)
    await expect(page.locator("#frame .graph-legend > span")).toHaveText([
      "far",
      "graph",
      "owner",
      "agent of a linked server",
    ])
    await expect(page.locator("#frame aside, #frame h2")).toHaveCount(0)
  })

  test("pointing at a circle shows its tooltip at once and dims what is not joined to it; a line says what went each way", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openGraph(page, ONLY)
    const tip = page.locator("#frame .graph-tip")
    await expect(tip).toHaveCount(0)
    // the browser's own tooltip would come late: there is none
    await expect(drawing(page).locator("title")).toHaveCount(0)
    await node(page, "graph:worker").locator("circle").hover()
    // one line names it, as MACHINE/ID (the owner, 2026-12-05: "instead of
    // 2 lines for agent id and on machine, make it one like
    // machine/agent-id")
    await expect(tip.locator("> span")).toHaveText([
      "smoke/graph:worker",
      "sent 3, received 5",
      "spent $1.00 in total",
    ])
    // all but the IDs and the numbers is grey ("greay out non-ids and
    // non-numbers")
    await expect(tip.locator("span.dim")).toHaveText([
      "/",
      "sent",
      ", received",
      "spent",
      "in total",
    ])
    const shades = await tip.evaluate((t) => [
      getComputedStyle(t).color,
      getComputedStyle(t.querySelector("span.dim")!).color,
    ])
    expect(shades[1]).not.toBe(shades[0])
    await expect(tip).toHaveAttribute("role", "tooltip")
    // the owner and the far agent did not write with the worker
    await expect(node(page, "owner")).toHaveCSS("opacity", "0.08")
    await expect(node(page, `${far}/far:helper`)).toHaveCSS("opacity", "0.08")
    await expect(node(page, "graph:lead")).toHaveCSS("opacity", "1")
    await expect(line(page, "graph:lead", "owner")).toHaveCSS("opacity", "0.05")
    await expect(line(page, "graph:lead", "graph:worker")).toHaveCSS(
      "opacity",
      "0.95",
    )
    // whole inside the frame, above its circle
    const inside = async () => {
      const frame = (await page.locator("#frame").boundingBox())!
      const box = (await tip.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(frame.x)
      expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width)
      expect(box.y).toBeGreaterThanOrEqual(frame.y)
      return box
    }
    const over = await inside()
    const circle = (await node(page, "graph:worker")
      .locator("circle")
      .boundingBox())!
    expect(over.y + over.height).toBeLessThanOrEqual(circle.y)
    // a click on the circle closes its tooltip (the owner, 2026-12-05:
    // "node tooltip should be closing on click on the agent node and on esc
    // key"); what is not joined stays dimmed, and the circle is not pinned
    await node(page, "graph:worker").locator("circle").click()
    await expect(tip).toHaveCount(0)
    await expect(node(page, "owner")).toHaveCSS("opacity", "0.08")
    await expect(node(page, "graph:worker")).not.toHaveAttribute(
      "data-pinned",
      "1",
    )
    // pointing at it anew shows it again, and Esc closes it
    await page.mouse.move(0, 0)
    await node(page, "graph:worker").locator("circle").hover()
    await expect(tip).toHaveCount(1)
    await page.keyboard.press("Escape")
    await expect(tip).toHaveCount(0)
    await page.mouse.move(0, 0)
    await expect(tip).toHaveCount(0)
    await expect(node(page, "owner")).toHaveCSS("opacity", "1")
    await node(page, "owner").locator("circle").hover()
    await expect(tip.locator("> span")).toHaveText([
      "owner",
      "you",
      "sent 1, received 2",
    ])
    await node(page, `${far}/far:helper`).locator("rect").hover()
    await expect(tip.locator("> span")).toHaveText([
      `${far}/far:helper`,
      "an agent of a linked server",
      "sent 1, received 0",
    ])
    await inside()
    // a line: both directions
    await line(page, "graph:lead", "graph:worker").locator("path.hit").hover()
    await expect(tip.locator("> span")).toHaveText([
      "graph:lead → graph:worker: 5",
      "graph:worker → graph:lead: 3",
    ])
    await inside()
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  })

  test("Size makes a circle as big as what was sent, received or spent, and stays in the address", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openGraph(page, ONLY)
    const size = page.locator("#graph-size")
    await expect(size).toHaveValue("all")
    const all = await radius(page, "graph:lead")
    await size.selectOption("sent")
    await expect(page).toHaveURL(/[?&]size=sent$/)
    await expect(drawing(page)).toHaveAttribute("data-settled", "1")
    // the lead sent 7 of what shows and received 5; the worker 3 and 5
    expect(await radius(page, "graph:lead")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(7),
      2,
    )
    expect(await radius(page, "graph:lead")).toBeLessThan(all)
    expect(await radius(page, "graph:worker")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(3),
      2,
    )
    await size.selectOption("received")
    await expect(page).toHaveURL(/[?&]size=received$/)
    expect(await radius(page, "graph:lead")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(5),
      2,
    )
    expect(await radius(page, "graph:worker")).toBeCloseTo(
      4 + 1.05 * Math.sqrt(5),
      2,
    )
    await size.selectOption("cost")
    await expect(page).toHaveURL(/[?&]size=cost$/)
    await expect(drawing(page)).toHaveAttribute("data-settled", "1")
    // the lead spent $4 and the worker $1: a quarter as wide (the owner,
    // 2026-12-05: "size should be proportional to cost value directly")
    expect(await radius(page, "graph:lead")).toBe(44)
    expect(await radius(page, "graph:worker")).toBeCloseTo(11, 2)
    await expect(node(page, "graph:lead").locator("text")).toHaveText([
      "graph:lead",
      "$4.00",
    ])
    // on the page it is that big: 88 of the drawing's units
    const scale =
      (await drawing(page).boundingBox())!.width /
      Number((await drawing(page).getAttribute("viewBox"))!.split(" ")[2])
    const lead = (await node(page, "graph:lead")
      .locator("circle")
      .boundingBox())!
    expect(Math.abs(lead.width - 88 * scale)).toBeLessThan(3)
    // no spend is counted for the owner and the far agent: empty marks
    // at the smallest size, which can still be pointed at and dragged
    expect(await radius(page, "owner")).toBe(8)
    await expect(node(page, "owner")).toHaveClass(/\bhollow\b/)
    await expect(node(page, `${far}/far:helper`)).toHaveClass(/\bhollow\b/)
    await expect(node(page, "graph:lead")).not.toHaveClass(/\bhollow\b/)
    await expect(summary(page)).toHaveText(/ · \$5\.00 spent by 2 of them$/)
    // the legend: the empty marks, and nothing on the sizes ("no legend on
    // circle area")
    await expect(page.locator("#frame svg.graph-scale")).toHaveCount(0)
    await expect(page.locator("#frame .graph-legend svg")).toHaveCount(0)
    await expect(page.locator("#frame .graph-legend > span")).toHaveText([
      "far",
      "graph",
      "owner",
      "agent of a linked server",
      "no spend counted: you, agents of linked servers",
    ])
    await node(page, "graph:lead").locator("circle").hover()
    await expect(page.locator(".graph-tip > span")).toHaveText([
      "smoke/graph:lead",
      "sent 7, received 5",
      "spent $4.00 in total",
    ])
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
    // a reload keeps it: it is in the address
    await page.reload()
    await expect(page.locator("#graph-size")).toHaveValue("cost")
    await expect(drawing(page)).toHaveAttribute("data-settled", "1")
    expect(await radius(page, "graph:lead")).toBe(44)
  })

  test("the Agent filter, Days and the Unregistered box choose what shows, and stay in the address", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openGraph(page)
    // everything: the fixture's agents among all the others
    const everyone = await drawing(page).locator("g.node").count()
    expect(everyone).toBeGreaterThan(4)
    await expect(node(page, "smoke:agent")).toHaveCount(1)
    await expect(node(page, "graph:gone")).toHaveCount(0)
    // typed: it applies a second after the last key
    await page.locator("#graph-match").fill("graph:")
    await expect(page).toHaveURL(/\/graph\?match=graph:$/)
    await expect(drawing(page).locator("g.node")).toHaveCount(4)
    await expect(node(page, "smoke:agent")).toHaveCount(0)
    // a group keeps its colour whatever else shows
    const fill = () => node(page, "graph:lead").locator("circle")
    const colour = await fill().getAttribute("fill")
    expect(colour).toMatch(/^var\(--g\d\)$/)
    // the ones that are not registered now, dashed
    await page.getByRole("checkbox", { name: "Unregistered" }).check()
    await expect(page).toHaveURL(/[?&]unregistered=1$/)
    await expect(node(page, "graph:gone")).toHaveCount(1)
    await expect(node(page, "graph:gone")).toHaveClass(/\bgone\b/)
    await expect(node(page, "graph:gone").locator("circle")).toHaveAttribute(
      "stroke-dasharray",
      "3 2",
    )
    await expect(line(page, "graph:gone", "graph:lead")).toHaveCount(1)
    await expect(summary(page)).toHaveText(
      /^5 agents · 4 connections · 14 messages · /,
    )
    await expect(page.locator("#frame .graph-legend > span")).toHaveText([
      "far",
      "graph",
      "owner",
      "agent of a linked server",
      "not registered now",
    ])
    expect(await fill().getAttribute("fill")).toBe(colour)
    // the last day: the server is asked for it, and the line says the
    // period; all of the fixture's messages are today's
    const asked = page.waitForRequest((r) =>
      /\/v1\/graph\?days=1$/.test(r.url()),
    )
    await page.locator("#graph-days").fill("1")
    await page.locator("#graph-days").press("Enter")
    await asked
    await expect(page).toHaveURL(/[?&]days=1(&|$)/)
    await expect(summary(page)).toHaveText(
      new RegExp(`^5 agents · 4 connections · 14 messages · (${DAY}) to \\1$`),
    )
    await expect(drawing(page)).toHaveAttribute("data-settled", "1")
    // a saved link opens the same picture
    const address = page.url()
    await page.goto("/agents")
    await page.goto(address)
    await expect(page.locator("#graph-match")).toHaveValue("graph:")
    await expect(page.locator("#graph-days")).toHaveValue("1")
    await expect(page.locator("#graph-unregistered")).toBeChecked()
    await expect(drawing(page).locator("g.node")).toHaveCount(5)
    // the box off again: the gone one and its line go
    await page.getByRole("checkbox", { name: "Unregistered" }).uncheck()
    await expect(page).not.toHaveURL(/unregistered/)
    await expect(node(page, "graph:gone")).toHaveCount(0)
    await expect(drawing(page).locator("g.node")).toHaveCount(4)
  })

  test("a dragged circle stays where it is dropped, over a refresh too; a double click lets it go", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await openGraph(page, ONLY)
    const svg = drawing(page)
    const worker = node(page, "graph:worker")
    const before = await places(page)
    const centre = async () => {
      const box = (await worker.locator("circle").boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    const from = await centre()
    // towards the middle: the drawing's edge would stop it
    const area = (await svg.boundingBox())!
    const to = {
      x: from.x + (from.x > area.x + area.width / 2 ? -150 : 150),
      y: from.y + (from.y > area.y + area.height / 2 ? -80 : 80),
    }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {
      steps: 5,
    })
    await page.mouse.move(to.x, to.y, { steps: 5 })
    await expect(worker).toHaveClass(/\bheld\b/)
    // no tooltip in the way while it is dragged
    await expect(page.locator(".graph-tip")).toHaveCount(0)
    await page.mouse.up()
    await expect(worker).not.toHaveClass(/\bheld\b/)
    await expect(svg).toHaveAttribute("data-settled", "1")
    await expect(worker).toHaveAttribute("data-pinned", "1")
    // under the pointer, where it was dropped
    const at = await centre()
    expect(Math.abs(at.x - to.x)).toBeLessThan(2)
    expect(Math.abs(at.y - to.y)).toBeLessThan(2)
    const dropped = await places(page)
    expect(dropped).not.toEqual(before)
    // the next refresh (every 10 seconds) moves nothing
    await page.waitForResponse((r) => r.url().includes("/v1/graph") && r.ok(), {
      timeout: 20_000,
    })
    await expect(page.locator("#frame footer")).toHaveText(
      /^Updated [0-3]s ago\.$/,
    )
    expect(await places(page)).toEqual(dropped)
    await expect(worker).toHaveAttribute("data-pinned", "1")
    await expect(svg).toHaveAttribute("data-settled", "1")
    // a double click lets it go: the forces take it again
    await worker.locator("circle").dblclick()
    await expect(svg.locator("g.node[data-pinned]")).toHaveCount(0)
    await expect(svg).toHaveAttribute("data-settled", "1")
    expect(await places(page)).not.toEqual(dropped)
    // Refresh lays all out again: the same picture as at first
    await page.getByRole("button", { name: "Refresh" }).click()
    await expect.poll(() => places(page), { timeout: 15_000 }).toEqual(before)
  })

  /*
   * The owner, 2026-12-05: "make graph zoomable and taking 100% content
   * width available".
   */
  test("the drawing takes the whole width of the page and what the window leaves, and the wheel zooms it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1800, height: 1000 })
    await openGraph(page, ONLY)
    const svg = drawing(page)
    const frame = (await page.locator("#frame").boundingBox())!
    const box = (await svg.boundingBox())!
    // as wide as the frame's content: its padding is 20 px, its border 1
    expect(box.width).toBeCloseTo(frame.width - 42, 0)
    // a pixel of the page to each of its units
    const whole = `0 0 ${Math.round(box.width)} ${Math.round(box.height)}`
    await expect(svg).toHaveAttribute("viewBox", whole)
    // as high as the window leaves: the page need not scroll
    expect(box.height).toBeGreaterThan(600)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight,
      ),
    ).toBeLessThanOrEqual(0)
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
    // the wheel goes nearer around the pointer: a notch is 1.2 times
    await expect(page.locator("#graph-zoom-reset")).toHaveCount(0)
    const lead = node(page, "graph:lead").locator("circle")
    const middle = async () => {
      const b = (await lead.boundingBox())!
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, width: b.width }
    }
    const before = await middle()
    await page.mouse.move(before.x, before.y)
    await page.mouse.wheel(0, -100)
    await expect(svg).toHaveAttribute("data-zoom", "1.20")
    await expect(svg).toHaveClass(/\bzoomed\b/)
    const after = await middle()
    expect(after.width).toBeCloseTo(before.width * 1.2, 0)
    expect(Math.abs(after.x - before.x)).toBeLessThan(2)
    expect(Math.abs(after.y - before.y)).toBeLessThan(2)
    // the box around the drawing cuts no tooltip off (the review of
    // 1.4.1: a tooltip near the top stood out of it and was cut)
    expect(
      await page
        .locator(".graph-web")
        .evaluate((e) => getComputedStyle(e).overflow),
    ).toBe("visible")
    // a drag of the ground moves what shows, as far as the drawing goes
    const view = async () =>
      (await svg.getAttribute("viewBox"))!.split(" ").map(Number)
    const from = await view()
    await page.mouse.move(box.x + 3, box.y + 3)
    await page.mouse.down()
    await page.mouse.move(box.x + 63, box.y + 33, { steps: 4 })
    await expect(svg).toHaveClass(/\bpanning\b/)
    await page.mouse.up()
    await expect(svg).not.toHaveClass(/\bpanning\b/)
    const to = await view()
    expect(to[0]).toBeCloseTo(Math.max(0, from[0]! - 50), 0)
    expect(to[1]).toBeCloseTo(Math.max(0, from[1]! - 25), 0)
    expect(to[2]).toBe(from[2])
    // Reset Zoom, after Size, shows all of it again
    const reset = page.getByRole("button", { name: "Reset Zoom" })
    const size = (await page.locator("#graph-size").boundingBox())!
    const button = (await reset.boundingBox())!
    expect(button.x).toBeGreaterThan(size.x + size.width)
    expect(button.x - size.x - size.width).toBeLessThan(40)
    await reset.click()
    await expect(svg).toHaveAttribute("viewBox", whole)
    await expect(svg).not.toHaveClass(/\bzoomed\b/)
    await expect(page.locator("#graph-zoom-reset")).toHaveCount(0)
    // a window a little lower keeps the picture (a phone's address bar, a
    // find bar); another width lays all out again in the new room
    const laid = await places(page)
    await page.setViewportSize({ width: 1800, height: 950 })
    await page.waitForTimeout(500)
    await expect(svg).toHaveAttribute("viewBox", whole)
    expect(await places(page)).toEqual(laid)
    await page.setViewportSize({ width: 1400, height: 950 })
    const narrow = (await page.locator("#frame").boundingBox())!
    await expect(svg).toHaveAttribute(
      "viewBox",
      new RegExp(`^0 0 ${Math.round(narrow.width - 42)} \\d+$`),
    )
    await expect(svg).toHaveAttribute("data-settled", "1")
    expect(await overflow(page)).toEqual({ frame: 0, page: 0 })
  })

  /*
   * The review of 1.4.1: the drawing is as wide as the page, so where the
   * page scrolls the wheel must scroll it back up before it zooms.
   */
  test("on a page that scrolls the wheel scrolls it down and back up, and zooms only at its top", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 500 })
    await openGraph(page, ONLY)
    const svg = drawing(page)
    const box = (await svg.boundingBox())!
    const scrolled = () => page.evaluate(() => window.scrollY)
    // the drawing is higher than this window leaves: the page scrolls
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight,
      ),
    ).toBeGreaterThan(150)
    await page.mouse.move(box.x + 200, box.y + 20)
    // farther, with all of it showing: the page's
    await page.mouse.wheel(0, 100)
    await expect.poll(scrolled).toBeGreaterThan(50)
    // back up: the page's too, it does not zoom
    await page.mouse.wheel(0, -100)
    await expect.poll(scrolled).toBe(0)
    await expect(svg).not.toHaveClass(/\bzoomed\b/)
    // the wheel runs on at the page's top (a flick's momentum): still no
    // zoom (the second look of the review of 1.4.1)
    await page.mouse.wheel(0, -100)
    await page.waitForTimeout(150)
    await expect(svg).not.toHaveClass(/\bzoomed\b/)
    // after a pause the wheel at the page's top zooms
    await page.waitForTimeout(600)
    await page.mouse.wheel(0, -100)
    await expect(svg).toHaveAttribute("data-zoom", "1.20")
    expect(await scrolled()).toBe(0)
  })

  test("it fits the window at 1280 and 1024 px with everything on show, and every tooltip stays inside the frame", async ({
    page,
  }) => {
    await signIn(page, admin)
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      await page.goto("/graph?unregistered=1")
      await expect(drawing(page)).toHaveAttribute("data-settled", "1")
      expect(await overflow(page), `${width} px`).toEqual({ frame: 0, page: 0 })
      const tip = page.locator(".graph-tip")
      const ids = (await places(page)).map((p) => p[0] as string)
      expect(ids.length).toBeGreaterThan(5)
      for (const id of ids) {
        await node(page, id).locator("circle, rect").hover()
        // its name's line: the ID, after its machine where it has one
        await expect(tip.locator("> span").first(), id).toContainText(id)
        // where the frame is now: pointing at a circle may scroll the page
        const frame = (await page.locator("#frame").boundingBox())!
        const box = (await tip.boundingBox())!
        expect(box.x, id).toBeGreaterThanOrEqual(frame.x)
        expect(box.x + box.width, id).toBeLessThanOrEqual(frame.x + frame.width)
        expect(box.y, id).toBeGreaterThanOrEqual(frame.y)
        expect(await overflow(page), id).toEqual({ frame: 0, page: 0 })
      }
    }
  })

  test("the drawing reads in the dark and in the light theme: names in the text's colour on the panel, a colour for each group", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page, admin)
    const seen: Record<string, string> = {}
    for (const theme of ["dark", "light"]) {
      await page.evaluate(
        (t) => localStorage.setItem("autocode.theme", t),
        theme,
      )
      await page.goto("/graph?unregistered=1")
      await expect(drawing(page)).toHaveAttribute("data-settled", "1")
      await expect(page.locator("html")).toHaveClass(
        theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
      )
      const look = await page.evaluate(() => {
        // a colour as the browser resolves it
        const probe = document.createElement("i")
        document.body.append(probe)
        const of = (value: string) => {
          probe.style.color = value
          return getComputedStyle(probe).color
        }
        const lead = document.querySelector(
          'g.node[data-id="graph:lead"] circle',
        )!
        const name = getComputedStyle(
          document.querySelector('g.node[data-id="graph:lead"] text.lab')!,
        )
        const out = {
          name: name.fill,
          halo: name.stroke,
          lead: getComputedStyle(lead).fill,
          fg: of("var(--fg)"),
          panel: of("var(--panel)"),
          group: of(lead.getAttribute("fill")!),
          owner: getComputedStyle(
            document.querySelector('g.node[data-id="owner"] circle')!,
          ).fill,
          tint: of("var(--tint)"),
          frame: getComputedStyle(document.getElementById("frame")!)
            .backgroundColor,
        }
        probe.remove()
        return out
      })
      expect(look.name, theme).toBe(look.fg)
      // a name's halo is the ground it lies on
      expect(look.halo, theme).toBe(look.panel)
      expect(look.frame, theme).toBe(look.panel)
      expect(look.lead, theme).toBe(look.group)
      expect(look.owner, theme).toBe(look.tint)
      seen[theme] = `${look.name} ${look.lead} ${look.panel}`
      // pictures for the review: all, the fixture's own, by cost, a tooltip
      await shot(page, `graph-all-${theme}`)
      await page.goto("/graph?match=graph:&unregistered=1")
      await expect(drawing(page)).toHaveAttribute("data-settled", "1")
      await shot(page, `graph-filter-${theme}`)
      await page.goto("/graph?unregistered=1&size=cost")
      await expect(drawing(page)).toHaveAttribute("data-settled", "1")
      await shot(page, `graph-cost-${theme}`)
      await page.goto("/graph?match=graph:&size=cost")
      await expect(drawing(page)).toHaveAttribute("data-settled", "1")
      await node(page, "graph:lead").locator("circle").hover()
      await expect(page.locator(".graph-tip")).toBeVisible()
      const out = process.env.OUT_DIR
      if (out)
        await page.screenshot({
          path: `${out}/graph/graph-tooltip-${theme}.png`,
          fullPage: true,
        })
    }
    // each theme has its own shades
    expect(seen.dark).not.toBe(seen.light)
    await page.evaluate(() => localStorage.removeItem("autocode.theme"))
  })
})
