/*
 * Autocode's OpenCode 2 plugin: links this OpenCode server's sessions to an
 * Autocode server. It stays out of the way when the machine has no client
 * config.
 */

import {
  errorText,
  failureWords,
  parseDuration,
  readTokenFile,
  writeServiceRecord,
} from "@autocode/shared"
import { answeredBy, Said } from "./answered.ts"
import { carryOut, formEvent, listOf, permissionEvent } from "./asks.ts"
import {
  type Paused,
  pausedText,
  pauseFor,
  REFUSAL,
  refusedTool,
} from "./automations.ts"
import { Channel, type Instruction } from "./channel.ts"
import { runCheck } from "./checks.ts"
import { request, ServerError } from "./client.ts"
import {
  autocodeHome,
  hostId,
  machineName,
  processOf,
  readClientConfig,
  tokenPath,
} from "./config.ts"
import { costEvent, type Kinds, nameOf, ratesOf, windowOf } from "./costs.ts"
import { sessionIsGone } from "./errors.ts"
import { Failing, failedCall } from "./failing.ts"
import {
  agentLine,
  type GuideFacts,
  guideText,
  helpText,
  SKILL_DESCRIPTION,
  SKILL_ID,
} from "./guide.ts"
import { hideInMessages, hideTokens } from "./hide.ts"
import {
  agentTitle,
  Background,
  backgroundCount,
  backgroundRefs,
  commandCount,
  lastReply,
  Stopping,
  spawnInput,
  subagentSessions,
  usedSince,
} from "./jobs.ts"
import {
  activeSessions,
  binDir,
  cancelForm,
  findLocalApi,
  type LocalApi,
  listForms,
  localCall,
  localGet,
  pathWith,
  replyForm,
  setEnvironment,
  shellVariables,
} from "./localapi.ts"
import { log } from "./log.ts"
import {
  offered,
  recovery,
  restoring,
  sessionModel,
  setting,
} from "./models.ts"
import { account, compactionSteps, typedThere } from "./past.ts"
import { toolProviders } from "./provider-tools.ts"
import { keptToken, SessionTokens, tokenToKeep } from "./sessions.ts"
import { CompactionRuns, Inputs, Shells, Steered } from "./starts.ts"
import {
  APPROVAL_TOOL,
  type ApprovalInput,
  type Call,
  LOCK_TOOL,
  type LockInput,
  ME_TOOL,
  MESSAGE_TOOL,
  type MeInput,
  type MessageInput,
  ownSetting,
  runApproval,
  runLock,
  runMe,
  runMessage,
  runWake,
  TOOLS,
  WAKE_TOOL,
  type WakeInput,
} from "./tools.ts"
import { Outside, type Ping, pingEvent } from "./usage.ts"
import { readCall, waitInCalls } from "./waits.ts"

type Ctx = any

// OpenCode's providers or their models changed (1.8.4: another Cursor plugin).
const MODEL_EVENTS = ["provider.updated", "model.updated"]

// OpenCode's events of forms (the question tool) and permission requests.
const ASK_EVENTS = [
  "form.created",
  "form.replied",
  "form.cancelled",
  "permission.asked",
  "permission.replied",
] as const

// OpenCode's events of a session's inputs: what starts a turn (1.1.0-rc2).
// The provider whose sessions say which model answered (1.1.0-rc7).
const ANSWERED_PROVIDER = "claude-agent"
// How long a turn's start waits for its session's model (1.1.0-rc7).
const MODEL_WAIT_MS = 3000
// How long the owner's change of a model waits for the end of the turn it
// stopped (1.4.2), so that the server hears of that end before the answer.
const STOP_WAIT_MS = 5000

// A promise's value, or nothing once the time is up.
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      },
    )
  })
}

// A promise's value, or a failure that says `late` once the time is up.
function inTime<T>(promise: Promise<T>, ms: number, late: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(late)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

const INBOX_EVENTS = [
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
] as const

// OpenCode's events of commands: every shell's start and end (1.1.0-rc2:
// the ones that outlive their turn are that turn's work).
const SHELL_EVENTS = ["shell.created", "shell.exited"] as const

const TURN_EVENTS = {
  "session.execution.started": "started",
  "session.execution.succeeded": "succeeded",
  "session.execution.failed": "failed",
  "session.execution.interrupted": "interrupted",
} as const

/*
 * What a failed turn's report says of OpenCode's message (1.6.0; the owner,
 * 2026-12-19: "implement 2,3,6"): its text as one line, what looks like a
 * key masked, at most 500 characters; nothing for a turn that did not
 * fail, and when OpenCode gave no text. 1.8.1: with what the provider
 * itself said, when OpenCode's error carries its answer.
 */
function failureText(
  outcome: string,
  // (1.8.1: the whole error, for what its provider said)
  error: unknown,
): { error_message?: string } {
  const text = outcome === "failed" ? failureWords(error) : undefined
  return text ? { error_message: text } : {}
}

/*
 * What the report of a failed compaction says of it (1.6.4): OpenCode's
 * error as "type: message", one line, what looks like a key masked, at most
 * 500 characters.
 */
function compactionError(error: unknown): { error?: string } {
  const e = error as { type?: unknown; message?: unknown } | null | undefined
  const type = typeof e?.type === "string" ? e.type : ""
  const text = errorText(
    [type, typeof e?.message === "string" ? e.message : ""]
      .filter(Boolean)
      .join(": "),
  )
  return text ? { error: text } : {}
}

// A compaction runs (true) or has ended: its totals are its own (usage.ts).
const COMPACTION_EVENTS = {
  "session.compaction.started": true,
  "session.compaction.ended": false,
  "session.compaction.failed": false,
} as const

export default {
  id: "autocode",
  setup: async (ctx: Ctx) => {
    const config = readClientConfig()
    if (!config) {
      log(
        "no client config: the plugin stays off (run autocode plugin install)",
      )
      return
    }
    const directory = String(ctx.location?.directory ?? process.cwd())
    const host = hostId(directory)
    const instance = crypto.randomUUID()
    // This OpenCode server's local API, where the plugin sets each session's
    // shell values; none when the plugin cannot reach it (spec, Shell values).
    const api = await findLocalApi()
    // What the background service runs as, kept on this machine for the
    // server to start it again the same way (spec, OpenCode Plugin: Restart).
    if (processOf().kind === "service")
      try {
        if (writeServiceRecord(process.execPath, process.env))
          log(`service record written: ${process.execPath}`)
      } catch (err) {
        log(`service record not written: ${(err as Error).message}`)
      }

    // This folder's top-level sessions the plugin knows of, and the registered
    // ones with their agent IDs (the server tells it).
    const mine = new Set<string>()
    // sessions spawned for runs of jobs (their turns report their reply)
    const runs = new Set<string>()
    const registered = new Map<string, string>()
    // each session's provider, as last read (the answering model is read
    // for the claude-agent provider's sessions only), and what was said
    // last of each session's answering model (1.1.0-rc7)
    const providers = new Map<string, string>()
    const said = new Said()
    // whether Cursor's models have Autocode's tools here (1.8.4): said after
    // each hello, and when it became another
    let providersSaid: string | undefined
    let providersRead = 0
    let providersDone = 0
    let providersTimer: ReturnType<typeof setTimeout> | undefined
    const readProviders = async () => {
      const read = ++providersRead
      const models = await ctx.model.list({}).catch(() => undefined)
      // (a newer look that could read it has answered)
      if (!models || read < providersDone) return
      providersDone = read
      const providers = toolProviders(listOf(models))
      if (String(providers) === providersSaid) return
      providersSaid = String(providers)
      channel.report({ type: "provider.tools", providers })
    }
    // the consumer token was replaced: after the next hello, the sessions'
    // shells get new tokens
    let renewAll = false

    const channel: Channel = new Channel({
      config,
      host,
      instance,
      machine: machineName(),
      directory,
      opencodeVersion: String(ctx.app?.version ?? ""),
      // a replaced consumer token (autocode token rotate --consumer) is read
      // again from the client config
      reloadToken: () => readClientConfig()?.consumer_token,
      // every session token ended with the old one: forgotten, and after
      // the next hello the sessions' shells get new ones
      onTokenReplaced: () => {
        renewAll = true
        void tokens.forgetAll()
      },
      process: processOf(),
      shellValues: api !== undefined,
      log,
      onInstruction: (instruction: Instruction) => handle(instruction),
      goneSessions: async (sessions) => {
        const gone: string[] = []
        for (const sessionID of sessions) {
          try {
            await ctx.session.get({ sessionID })
          } catch (err) {
            if (sessionIsGone(err)) gone.push(sessionID)
          }
        }
        return gone
      },
      // The newest top-level sessions of this folder (ctx.session.list covers
      // every folder unless told one).
      sessions: async () => {
        const page = await ctx.session.list({
          directory,
          parentID: null,
          limit: 200,
        })
        const list = (Array.isArray(page?.data) ? page.data : [])
          .filter((s: any) => typeof s?.id === "string" && !s.parentID)
          .map((s: any) => ({
            id: s.id as string,
            directory: String(s.location?.directory ?? directory),
          }))
        for (const s of list) mine.add(s.id)
        return list
      },
      active: async () => (api ? activeSessions(api) : undefined),
      onHello: (reply) => {
        registered.clear()
        // the server may have forgotten what it was told: said anew
        said.clear()
        providersSaid = undefined
        void readProviders()
        for (const [session, agent] of Object.entries(reply?.registered ?? {}))
          if (typeof agent === "string") {
            registered.set(session, agent)
            mine.add(session)
          }
        void ctx.skill?.reload?.().catch?.(() => {})
        // the sessions that are runs of jobs (a restarted plugin forgot them)
        for (const session of Array.isArray(reply?.runs) ? reply.runs : [])
          if (typeof session === "string") runs.add(session)
        // questions and permissions already pending (tier 0d)
        void reportPending([...registered.keys()])
        // new tokens for the shells of the sessions that hold dead ones,
        // without waiting for a tool call
        const renew = () => {
          for (const root of new Set([...shellSet.values()].map((s) => s.root)))
            void renewShellValues(root).catch(() => {})
        }
        /*
         * The server did not know this host: a new folder, or one whose record
         * went (server.host_expire_after, or the owner removed it: 1.0.1). Its
         * sessions' tokens went with the record, so the ones kept here, in
         * OpenCode's storage too, are dead: a shell would be refused with one
         * (seen on real OpenCode: `autocode me` said "refused (unauthorized)"
         * until a tool call renewed the token).
         */
        if (reply?.created === true) {
          renewAll = false
          void tokens.forgetAll().then(renew, () => {})
        } else if (renewAll) {
          // after a replaced consumer token
          renewAll = false
          renew()
        }
      },
    })

    // Tokens kept in OpenCode's plugin storage, per server URL and session,
    // each with the mark of the consumer token in use (see sessions.ts).
    const tokenKey = (session: string) =>
      `token/${encodeURIComponent(config.url)}/${session}`
    const tokens: SessionTokens = new SessionTokens({
      store: ctx.storage
        ? {
            get: async (session) =>
              keptToken(
                await ctx.storage.get(tokenKey(session)),
                channel.consumerToken,
              ),
            set: (session, token) =>
              ctx.storage.set(
                tokenKey(session),
                tokenToKeep(token, channel.consumerToken),
              ),
            remove: (session) => ctx.storage.remove(tokenKey(session)),
          }
        : undefined,
      parentOf: async (sessionID) => {
        const info = await ctx.session.get({ sessionID })
        return info?.parentID || undefined
      },
      // a kept token is dead only when the server says so: any other
      // failure (no answer in 3 s, the server down) leaves it in use
      alive: async (token) => {
        try {
          await request(config.url, token, "GET", "/v1/whoami", undefined, 3000)
          return true
        } catch (err) {
          return !(err instanceof ServerError && err.status === 401)
        }
      },
      requestToken: async (session) => {
        /*
         * Only the first connection is worth a short wait; while the server is
         * known to be down (or the wrong one), fail at once, so that tools and
         * shells never wait on it. A superseded instance still asks: the server
         * answers it.
         */
        if (
          !channel.reachable &&
          (channel.state !== "starting" || !(await channel.whenConnected(1000)))
        )
          // an OpenCode older than the minimum: the server's own reason
          throw new Error(
            channel.refused ?? "the Autocode server is not reachable",
          )
        const res = await request(
          config.url,
          // the token in use: a replaced one is read again from the config
          channel.consumerToken,
          "POST",
          `/v1/hosts/${encodeURIComponent(host)}` +
            `/sessions/${encodeURIComponent(session)}/token`,
          { instance, directory },
          3000,
        )
        return res.token as string
      },
    })

    // Calls the agent API as the session (a Subagent as its top-level session);
    // a refused token is renewed once.
    const callAs = async (
      sessionID: string,
      method: string,
      path: string,
      body?: unknown,
      timeoutMs = 10_000,
      signal?: AbortSignal,
    ) => {
      // an OpenCode the server refused (older than the minimum) serves no
      // session, also one whose token is stored (the review before 1.0.0)
      if (channel.state === "unsupported" && channel.refused)
        throw new Error(channel.refused)
      const root = await tokens.root(sessionID)
      for (let attempt = 0; ; attempt++) {
        const token = await tokens.token(root)
        try {
          return await request(
            config.url,
            token,
            method,
            path,
            body,
            timeoutMs,
            signal,
          )
        } catch (err) {
          if (
            err instanceof ServerError &&
            err.status === 401 &&
            attempt === 0
          ) {
            await tokens.drop(root)
            continue
          }
          throw err
        }
      }
    }

    // agent.max_tool_wait in seconds (its status has it): the longest
    // a tool of the session waits inside a turn.
    const maxToolWait = async (sessionID: string) => {
      const me = await callAs(sessionID, "GET", "/v1/me", undefined, 5000)
      return parseDuration(String(ownSetting(me, "max_tool_wait"))) / 1000
    }

    // The values a session's shells (and its checks) carry.
    const valuesFor = async (root: string) => ({
      AUTOCODE_URL: config.url,
      AUTOCODE_TOKEN: await tokens.token(root),
      AUTOCODE_SERVER_ID: channel.serverId ?? "",
      AUTOCODE_SESSION: root,
    })

    /*
     * Shell values: each session's environment holds its top-level session's
     * values on top of OpenCode's own environment, set before each of the
     * session's shell calls (not only the first) and again after a rotation.
     * An OpenCode client (the TUI, an editor's extension) sets a session's
     * environment to its own when it opens the session, which drops the
     * values, and nothing tells the plugin (the owner, 2026-11-08: shells
     * without AUTOCODE_TOKEN). `shellSet` is the sessions the plugin set, for
     * a rotation.
     */
    const shellSet = new Map<string, { root: string; token: string }>()
    const shellPending = new Map<string, Promise<void>>()
    const putShellValues = async (session: string, root: string) => {
      // none in an OpenCode the server refused
      if (!api || channel.state === "unsupported") return
      const values = await valuesFor(root)
      // with the installed binary's folder on the PATH: scripts call
      // `autocode` by name
      await setEnvironment(
        api,
        session,
        shellVariables(process.env, values, binDir(autocodeHome())),
      )
      shellSet.set(session, { root, token: values.AUTOCODE_TOKEN })
    }
    // Once per session at a time; a failure leaves the shell as it was.
    const shellValuesFor = (session: string, root: string) => {
      let pending = shellPending.get(session)
      if (!pending) {
        pending = putShellValues(session, root)
          .catch((err) =>
            log(`no shell values for ${session}: ${(err as Error).message}`),
          )
          .finally(() => shellPending.delete(session))
        shellPending.set(session, pending)
      }
      return pending
    }
    // After a rotation: each of the root's sessions, once any setting still
    // under way (with the old token) is done.
    const renewShellValues = async (root: string) => {
      const sessions = [...shellSet]
        .filter(([, set]) => set.root === root)
        .map(([session]) => session)
      await Promise.all(
        sessions.map(async (session) => {
          await shellPending.get(session)
          await shellValuesFor(session, root)
        }),
      )
    }

    // Sessions Stop All stopped together with Subagents (see Stopping).
    const stopping = new Stopping()
    // The server's instructions for this host's sessions.
    /*
     * OpenCode's automations are off for an agent (1.4.0; automations.ts):
     * the session's are paused at its registration and when the agent is
     * paused. The register tool and the registration's instruction both
     * come here: one pass serves both (the tool's answer names what was
     * paused), and the server is told once.
     */
    const sweeps = new Map<string, { at: number; pass: Promise<Paused[]> }>()
    const pauseAutomations = (
      session: string,
      why: "registration" | "pause",
    ): Promise<Paused[]> => {
      if (!api) return Promise.resolve([])
      const last = sweeps.get(session)
      if (why === "registration" && last && Date.now() - last.at < 10_000)
        return last.pass
      const local = api
      const pass = (async () => {
        const res = await pauseFor(
          (method, path) => localCall(local, method, path),
          session,
        )
        if (res.failed) log(`automations of ${session}: ${res.failed}`)
        if (res.paused.length) {
          log(`paused ${res.paused.length} automations of ${session} (${why})`)
          channel.report({
            type: "automations.paused",
            session,
            why,
            automations: res.paused,
          })
        }
        return res.paused
      })().catch((err: unknown) => {
        log(`automations of ${session}: ${(err as Error)?.message ?? err}`)
        return [] as Paused[]
      })
      sweeps.set(session, { at: Date.now(), pass })
      return pass
    }

    // A session's model is set through OpenCode's local API only.
    const NO_API = {
      changed: false,
      why:
        "this OpenCode's local API is not open to its plugin, so the " +
        "session's model cannot be set",
    }
    // What OpenCode offers in a session's folder: its list of models.
    const modelsFor = async (
      local: LocalApi,
      info: any,
      timeoutMs: number,
      // how long the plugin's own list may take; none: as long as it does
      ownMs?: number,
    ) => {
      const folder = String(info?.location?.directory ?? directory)
      // the folder as the published client sends it
      const where = new URLSearchParams({ "location[directory]": folder })
      return (
        (await localCall(
          local,
          "GET",
          `/api/model?${where}`,
          undefined,
          timeoutMs,
        ).catch(() => undefined)) ?? (await ownModels(ownMs))
      )
    }
    // The plugin's own list of models; none when it fails or is late.
    const ownModels = async (ms?: number) => {
      const own = ctx.model.list({}).catch(() => undefined)
      return listOf(ms === undefined ? await own : await within(own, ms))
    }
    /*
     * The models OpenCode has for a session's folder, each with its
     * efforts, and what the session is set to now: the lists of the
     * owner's model form (models.ts). The list a change is checked
     * against: the local API's for the folder, the plugin's own when that
     * does not answer or is not open to it. No list at all is said, not
     * answered as an empty one. Each look has its time (the review of
     * 1.4.4), together less than the 10 seconds the server waits: 2 for
     * the session, 4 for the local API, 3 for the plugin's own list.
     */
    // Without a session (1.6.7) it is this folder's list: a job's effort is
    // checked against it, and the server waits 6 seconds for that.
    const listModels = async (session?: string) => {
      const info: any = !session
        ? undefined
        : await inTime(
            ctx.session.get({ sessionID: session }),
            2000,
            "OpenCode did not answer about the session in 2 seconds",
          ).catch((err: unknown) => {
            if (sessionIsGone(err))
              throw new Error(`OpenCode has no session ${session}`)
            throw err
          })
      const own = session ? 3000 : 2000
      const models = offered(
        api
          ? await modelsFor(api, info, session ? 4000 : 3000, own)
          : await ownModels(own),
      )
      if (!models.length)
        throw new Error("OpenCode's list of models could not be read")
      const now = sessionModel(info)
      return {
        models,
        model: now?.model ?? null,
        effort: now?.effort ?? null,
      }
    }
    /*
     * A session whose turn could not start as its model is set (1.4.0;
     * models.ts): what the model offers now in the session's folder, from
     * OpenCode's local API (the plugin's own list when that does not
     * answer), then the same model with the nearest effort it still has,
     * set through OpenCode's own route for it.
     */
    const recoverModel = async (session: string) => {
      if (!api) return NO_API
      const info: any = await ctx.session.get({ sessionID: session })
      const models = await modelsFor(api, info, 15_000)
      const found = recovery(info?.model, models)
      if (!found.changed) {
        log(`model of ${session}: not changed: ${found.why}`)
        return found
      }
      await localCall(
        api,
        "POST",
        `/api/session/${encodeURIComponent(session)}/model`,
        { model: found.model },
      )
      // the effort as OpenCode says it of the session now (set without
      // one, 2.3.0 reads back "default"): what its next step will say
      const now: any = await ctx.session
        .get({ sessionID: session })
        .catch(() => undefined)
      const effort =
        typeof now?.model?.variant === "string" && now.model.variant
          ? now.model.variant
          : found.effort
      log(
        `model of ${session}: the effort ${found.was} is no longer ` +
          `offered, now ${effort ?? "none"}`,
      )
      return {
        changed: true,
        model: `${found.model.providerID}/${found.model.id}`,
        effort,
        was_effort: found.was,
      }
    }

    /*
     * The effort's way back (1.5.2; models.ts): the server asks for an
     * effort that a session lost to be set again. Set only when the
     * session is still as the look left it and the model offers the
     * effort now, by OpenCode's local API for the session's folder (not
     * the plugin's own list: nothing is set on a guess).
     */
    const restoreEffort = async (
      session: string,
      model: unknown,
      effort: unknown,
      from: unknown,
    ) => {
      if (!api) return NO_API
      // each look has its time: the server gives the whole two minutes,
      // and starts no turn of the agent meanwhile
      const info: any = await inTime(
        ctx.session.get({ sessionID: session }),
        5000,
        "OpenCode did not answer about the session in 5 seconds",
      ).catch((err: unknown) => {
        if (sessionIsGone(err))
          throw new Error(`OpenCode has no session ${session}`)
        throw err
      })
      const folder = String(info?.location?.directory ?? directory)
      const where = new URLSearchParams({ "location[directory]": folder })
      const models = await localCall(
        api,
        "GET",
        `/api/model?${where}`,
        undefined,
        5000,
      ).catch(() => undefined)
      const found = restoring(info?.model, model, effort, from, models)
      if (!found.set) {
        log(`model of ${session}: its effort is not set back: ${found.why}`)
        return {
          changed: false,
          ...(found.other ? { other: true } : {}),
          ...(found.gone ? { gone: true } : {}),
          why: found.why,
        }
      }
      // between turns only: a turn that began meanwhile (in OpenCode
      // itself) is not to go on with another effort than it began with
      const busy = await activeSessions(api).catch(() => undefined)
      if (busy?.includes(session)) {
        const why = "the session runs a turn right now"
        log(`model of ${session}: its effort is not set back: ${why}`)
        return { changed: false, why }
      }
      try {
        await localCall(
          api,
          "POST",
          `/api/session/${encodeURIComponent(session)}/model`,
          { model: found.model },
        )
      } catch (err) {
        // OpenCode answered, and refused: its words are the reason
        const { status, words } = err as { status?: number; words?: string }
        if (status === undefined) throw err
        const reason = words ? `: ${words}` : ""
        const why = `OpenCode refused it (${status})${reason}`
        log(`model of ${session}: its effort is not set back: ${why}`)
        return { changed: false, why }
      }
      const now = sessionModel(
        await inTime(
          ctx.session.get({ sessionID: session }),
          5000,
          "late",
        ).catch(() => undefined),
      ) ?? {
        model: `${found.model.providerID}/${found.model.id}`,
        effort: found.effort,
      }
      log(
        `model of ${session}: the effort ${found.effort} is offered ` +
          "again, set back by Autocode",
      )
      return { changed: true, model: now.model, effort: now.effort }
    }

    /*
     * The owner changes an agent's model and effort (1.4.0; models.ts):
     * the same look at what the session's folder offers, so that what
     * would only fail the agent's next turn is refused with the reason,
     * then OpenCode's own route. The answer is the model and effort as
     * OpenCode says them of the session afterwards. The server waits 15
     * seconds for it: the look is given 5, so that nothing is set after
     * the owner was told that no answer came.
     *
     * An effort alone comes without a model (the review of 1.4.0): the
     * model is then the session's own as OpenCode says it here and now.
     * The server only knows the model of the session's last step, which
     * is another one after the owner switched the session in OpenCode.
     */
    /*
     * The sessions whose turn is in OpenCode's retries (1.4.2): the
     * provider failed a request and OpenCode asks again
     * (session.retry.scheduled, "Retrying in 7s · attempt 3" in its
     * pages), until a step of the session ends or its turn does.
     */
    const retrying = new Set<string>()
    // The calls that failed after they had begun to answer, by session
    // (1.6.10).
    const failing = new Failing()
    // Who waits for a session's turn to end: called once its end is
    // reported.
    const turnEnds = new Map<string, Set<() => void>>()
    const turnEnd = (session: string, ms: number) =>
      new Promise<void>((resolve) => {
        const list = turnEnds.get(session) ?? new Set<() => void>()
        const done = () => {
          clearTimeout(timer)
          list.delete(done)
          if (!list.size) turnEnds.delete(session)
          resolve()
        }
        const timer = setTimeout(done, ms)
        list.add(done)
        turnEnds.set(session, list)
      })

    const setModel = async (
      session: string,
      model: unknown,
      effort: unknown,
      // the model fallback: the nearest effort in place of a refusal
      nearest = false,
    ) => {
      if (!api) return NO_API
      const info: any = await ctx.session
        .get({ sessionID: session })
        .catch((err: unknown) => {
          // core's error for a missing session carries no words
          if (sessionIsGone(err))
            throw new Error(`OpenCode has no session ${session}`)
          throw err
        })
      const found = setting(
        model,
        effort,
        await modelsFor(api, info, 5000),
        info?.model,
        nearest,
      )
      if (!found.set) {
        log(`model of ${session}: not set: ${found.why}`)
        return {
          changed: false,
          // neither the owner nor the session says a model
          ...(found.unknown ? { unknown: true } : {}),
          why: found.why,
        }
      }
      try {
        await localCall(
          api,
          "POST",
          `/api/session/${encodeURIComponent(session)}/model`,
          { model: found.model },
        )
      } catch (err) {
        // OpenCode answered, and refused: its words are the reason
        const { status, words } = err as { status?: number; words?: string }
        if (status === undefined) throw err
        const reason = words ? `: ${words}` : ""
        const why = `OpenCode refused it (${status})${reason}`
        log(`model of ${session}: ${why}`)
        return { changed: false, why }
      }
      const now = sessionModel(
        await ctx.session.get({ sessionID: session }).catch(() => undefined),
      ) ?? {
        model: `${found.model.providerID}/${found.model.id}`,
        effort: found.effort,
      }
      log(
        `model of ${session}: set by ${nearest ? "Autocode" : "the owner"} ` +
          `to ${now.model}, effort ${now.effort ?? "none"}`,
      )
      /*
       * Another model, while the turn retries on the old one (1.4.2; the
       * owner, 2026-12-05: "when i switch model, agent shopuld cancel old
       * model retruies ..."): the turn is stopped, so that the agent goes
       * on on the new model at once (the server tells it). The turn's end
       * is awaited: the server hears of it before this answer.
       */
      let interrupted = false
      if (now.model !== sessionModel(info)?.model && retrying.has(session)) {
        const ended = turnEnd(session, STOP_WAIT_MS)
        const done = await ctx.session
          .interrupt({ sessionID: session, resume: false })
          .catch((err: unknown) => {
            log(`interrupt ${session}: ${(err as Error)?.message ?? err}`)
            return undefined
          })
        if (done?.interrupted) {
          interrupted = true
          retrying.delete(session)
          log(`interrupt ${session}: it retried on the model it had`)
          await ended
        }
      }
      return {
        changed: true,
        model: now.model,
        effort: now.effort,
        ...(interrupted ? { interrupted: true } : {}),
      }
    }

    const handle = async (instruction: Instruction): Promise<unknown> => {
      const p = instruction.payload ?? {}
      const session = String(p.session ?? "")
      switch (instruction.type) {
        case "token":
          // The owner rotated the session's token: the old one is dead; get a
          // new one now, and put it into the shells that had the old one.
          await tokens.drop(session)
          await tokens.token(session)
          await renewShellValues(session)
          return { renewed: true }
        case "inject": {
          /*
           * queue: a prompt that meets a running turn waits for its end;
           * steer (messages into a running turn, the owner 2026-11-09): at
           * its next step
           */
          /*
           * The resume prompt of a cut turn (1.4.3) is not typed into a
           * session that runs a turn already: OpenCode's background
           * service goes on with such a turn by itself (with a line of
           * its own), and this prompt, typed behind it, would have the
           * work done a second time. The server takes the answer as the
           * turn going on. Where OpenCode cannot say which sessions work,
           * the prompt is typed as before.
           */
          if (p.resume === true && api) {
            const working = await activeSessions(api).catch(() => undefined)
            if (working?.includes(session)) {
              log(`resume ${session}: not typed, its turn goes on already`)
              return { injected: false, working: true }
            }
          }
          // what Autocode types is never the turn a Stop All stops
          stopping.forget(session)
          // 1.6.5: a prompt into a running turn: its delivery is reported
          const steer = p.delivery === "steer"
          if (steer) steered.add(String(p.prompt_id))
          try {
            await ctx.session.prompt({
              sessionID: session,
              id: String(p.prompt_id),
              text: String(p.text),
              delivery: steer ? "steer" : "queue",
            })
          } catch (err) {
            steered.delete(String(p.prompt_id))
            throw err
          }
          return { injected: true }
        }
        case "answer":
          // a question's or permission's answer (tier 0d)
          log(`answer ${p.kind} ${p.ref} in ${session}`)
          return await carryOut(p, {
            formReply: (i) => {
              if (!api) throw new Error("no local API for forms")
              return replyForm(api, i)
            },
            formCancel: (i) => {
              if (!api) throw new Error("no local API for forms")
              return cancelForm(api, i)
            },
            permissionReply: (i) => ctx.permission.reply(i),
          })
        case "spawn": {
          // a run of a job: a fresh session in this folder (tier 0f)
          const created = await ctx.session.create(spawnInput(directory, p))
          const id = String(created?.id ?? created?.data?.id ?? "")
          if (!id) throw new Error("no session was created")
          mine.add(id)
          runs.add(id)
          log(`spawned ${id} for ${p.run}`)
          return { session: id }
        }
        case "remove":
          // a finished run's session (delete_session), or a failed one that
          // the owner deleted, or whose time is over (1.6.7: that one only
          // when nobody typed there, and nothing changed there since the
          // server last heard of it)
          if (typeof p.unused_since === "number") {
            const read = () =>
              ctx.session.get({ sessionID: session }).catch((err: unknown) => {
                if (sessionIsGone(err)) return null
                throw err
              })
            // until nothing changed there during a look: what somebody
            // types meanwhile is not missed
            let info = await read()
            for (let looks = 1; info !== null; looks++) {
              if (!api)
                throw new Error("OpenCode's records cannot be read here")
              if (
                usedSince(info, p.unused_since) ||
                (await typedThere(
                  (path) => localGet(api, path, 5000),
                  session,
                  Number(p.ended),
                ))
              ) {
                log(`not removed ${session}: somebody used it`)
                return { removed: null, used: true }
              }
              const before = JSON.stringify(info.time)
              info = await read()
              if (JSON.stringify(info?.time) === before) break
              if (looks === 3)
                throw new Error("the session changes while it is looked into")
            }
            if (info === null) return { removed: session, gone: true }
          }
          log(`remove ${session}`)
          await ctx.session.remove({ sessionID: session })
          return { removed: session }
        case "compact":
          // a context past agent.compact_at, or asked for (tier 0e)
          // 1.6.4: or INTO the running turn (`steer`: the turn went on
          // past the threshold after its notices): OpenCode compacts at
          // the turn's next step, and the turn goes on from the summary
          log(`compact ${session}${p.steer === true ? " (into its turn)" : ""}`)
          return await ctx.session.compact({
            sessionID: session,
            delivery: p.steer === true ? "steer" : "queue",
          })
        case "interrupt": {
          /*
           * Stop All. The session's Subagents first (OpenCode 2.3 runs
           * them in the background, also after its turn ended): left at
           * work they go on spending, and their result starts a turn in
           * the stopped session (the review before 1.0.0, proven in
           * tests/e2e/stop-all). Then the session itself.
           */
          const under = await subagentSessions(async (parent) => {
            const page = await ctx.session.list({ parentID: parent, limit: 50 })
            return (Array.isArray(page?.data) ? page.data : [])
              .map((s: any) => s?.id)
              .filter((id: unknown): id is string => typeof id === "string")
          }, session)
          let cut = 0
          for (const sub of under)
            try {
              const done = await ctx.session.interrupt({
                sessionID: sub,
                resume: false,
              })
              if (done?.interrupted) cut++
            } catch (err) {
              log(`interrupt ${sub}: ${(err as Error).message}`)
            }
          // a stopped Subagent tells its session, which starts a turn
          // there: that turn is stopped as it starts (the events below)
          if (cut) {
            stopping.mark(session, Date.now())
            log(`interrupt ${session}: and ${cut} of its Subagents`)
          }
          return await ctx.session.interrupt({
            sessionID: session,
            resume: false,
          })
        }
        case "check": {
          // always the session's shell: the CLI there never uses the owner's
          // token, even when the session's values could not be had
          const env: Record<string, string | undefined> = {
            ...process.env,
            AUTOCODE_SESSION: session,
          }
          try {
            Object.assign(env, await valuesFor(session))
          } catch {}
          // a check finds `autocode` by name, as the session's shells do
          env.PATH = pathWith(env.PATH, binDir(autocodeHome()))
          return await runCheck({
            command: String(p.command),
            directory: String(p.directory || directory),
            timeoutMs: Number(p.timeout_ms) || 60_000,
            outputLimit: Number(p.output_limit) || 0,
            env,
          })
        }
        case "registration": {
          if (typeof p.agent === "string") {
            registered.set(session, p.agent)
            mine.add(session)
          } else {
            registered.delete(session)
            // its run is over, and its token with it (1.8.3): whoever types
            // there later gets a new one
            if (p.ended === true) await tokens.drop(session)
          }
          // a new registration has no answering model yet: said anew
          said.forget(session)
          // its title "@<agent ID>" (the owner, 2026-11-17); a rename that
          // fails leaves the registration as it is
          const title = agentTitle(
            typeof p.agent === "string" ? p.agent : null,
            runs.has(session),
          )
          if (title)
            await ctx.session
              .update({ sessionID: session, title })
              .catch((err: unknown) =>
                log(`title of ${session}: ${(err as Error)?.message ?? err}`),
              )
          // an agent's session has no working OpenCode automations
          if (typeof p.agent === "string")
            await pauseAutomations(session, "registration")
          return { ok: true }
        }
        case "models":
          // the lists of the owner's model form; a job's effort is checked
          // (no session: this folder's)
          return await listModels(session || undefined)
        case "model":
          // a turn that could not start: its effort is no longer offered
          if (p.recover === true) return await recoverModel(session)
          // 1.5.2: an effort the session lost is offered again
          if (p.restore === true)
            return await restoreEffort(session, p.model, p.effort, p.from)
          // the owner's change: a model with an effort or none, or an
          // effort alone for the model the session has
          if (typeof p.model === "string" || p.effort !== undefined)
            return await setModel(
              session,
              p.model,
              p.effort,
              p.nearest === true,
            )
          throw new Error(
            "model: neither a recovery nor a model or an effort to set",
          )
        case "automations":
          // the agent was paused (the owner, Stop All, its cap): what is
          // aimed at its session from outside is paused too
          return {
            paused: (await pauseAutomations(session, "pause")).length,
          }
        case "account": {
          /*
           * The session registered: its earlier steps, and its Subagents',
           * from OpenCode's records, for the server to file on their days
           * (spec, Costs and Caps: Before a session registered).
           */
          if (!api)
            throw new Error(
              "this OpenCode's local API is not open to its plugin, so the " +
                "session's earlier steps cannot be read",
            )
          const read = await account(
            (path) => localGet(api, path),
            session,
            (steps) =>
              channel.report({
                type: "cost.past",
                session,
                account: true,
                steps,
              }),
            typeof p.before === "number" ? { before: p.before } : {},
          )
          log(
            `account ${session}: ${read.steps} steps, $${read.usd.toFixed(2)}, ` +
              `${read.sessions} sessions`,
          )
          return read
        }
        case "ping":
          return { pong: true }
        default:
          throw new Error(`unknown instruction ${instruction.type}`)
      }
    }

    // What the guide says of this host (the server's ID once connected).
    const guideFacts = (): GuideFacts => ({
      serverId: channel.serverId,
      url: config.url,
      shellValues: api !== undefined,
      tools: TOOLS,
    })
    const asTool = (
      tool: { name: string; description: string; input: unknown },
      run: (
        input: any,
        call: Call,
        sessionID: string,
        // OpenCode's: aborted when the session stops the call
        signal?: AbortSignal,
      ) => Promise<string>,
    ) => ({
      ...tool,
      options: { codemode: false },
      execute: async (input: any, tctx: any) => {
        try {
          const call: Call = (method, path, body) =>
            callAs(tctx.sessionID, method, path, body)
          return {
            content: await run(input, call, tctx.sessionID, tctx.signal),
          }
        } catch (err) {
          const e = err as ServerError
          const code = e instanceof ServerError ? ` (${e.code})` : ""
          return { content: `error${code}: ${e.message}` }
        }
      },
    })
    await ctx.tool.transform((tools: any) => {
      tools.add(
        asTool(ME_TOOL, (input: MeInput, call, sessionID, signal) =>
          runMe(input, call, {
            guide: (topic) => helpText(guideFacts(), topic),
            /*
             * The owner's call (action=model): the admin token from the
             * file the tool was given, read here and never shown. The
             * server answers once this machine's plugin has set the
             * model, or after 15 seconds: the call is given longer.
             */
            asOwner: (tokenFile, method, path, body) =>
              request(
                config.url,
                readTokenFile(tokenPath(tokenFile, directory)),
                method,
                path,
                body,
                25_000,
                signal,
              ),
            // the session is an agent from here on: its automations are
            // paused, and the tool hook refuses new ones at once (the
            // registration's instruction may still be on its way)
            registered: async (agent) => {
              const root = await tokens.root(sessionID)
              if (!registered.has(root)) registered.set(root, agent)
              return pausedText(await pauseAutomations(root, "registration"))
            },
          }),
        ),
      )
      tools.add(
        asTool(WAKE_TOOL, (input: WakeInput, call) => runWake(input, call)),
      )
      tools.add(
        asTool(MESSAGE_TOOL, (input: MessageInput, call, sessionID, signal) =>
          runMessage(input, call, (body) =>
            // at most agent.max_tool_wait (see waits.ts)
            waitInCalls({
              seconds: Number(body.wait),
              most: () => maxToolWait(sessionID),
              ask: (seconds, more) =>
                readCall(
                  (field) =>
                    callAs(
                      sessionID,
                      "POST",
                      "/v1/me/messages/read",
                      { ...body, wait: seconds, ...field },
                      (seconds + 15) * 1000,
                      signal,
                    ),
                  more,
                ),
              // (1.6.5: or the server ended it for what is on its way
              // into the turn)
              done: (res: any) =>
                !!res.messages?.length || !!res.coming?.length,
            }),
          ),
        ),
      )
      tools.add(
        asTool(LOCK_TOOL, (input: LockInput, call) => runLock(input, call)),
      )
      tools.add(
        asTool(APPROVAL_TOOL, (input: ApprovalInput, call, sessionID, signal) =>
          runApproval(input, call, (id, seconds) =>
            // at most agent.max_tool_wait (see waits.ts)
            waitInCalls({
              seconds,
              most: () => maxToolWait(sessionID),
              ask: (call) =>
                callAs(
                  sessionID,
                  "GET",
                  `/v1/me/approvals/${encodeURIComponent(id)}?wait=${call}`,
                  undefined,
                  (call + 15) * 1000,
                  signal,
                ),
              done: (res: any) => res.approval?.state !== "open",
            }),
          ),
        ),
      )
    })

    // OpenCode awaits this before it builds the shell's environment, so the
    // session's values are in place for each shell.
    await ctx.tool.hook("execute.before", async (event: any) => {
      if (typeof event.sessionID !== "string") return
      // OpenCode's automations are off for an agent, its Subagents too:
      // the throw is what the model reads, and nothing is made
      if (refusedTool(event.tool)) {
        const root = await tokens.root(event.sessionID).catch(() => "")
        if (registered.has(event.sessionID) || registered.has(root)) {
          log(`refused ${event.tool} in ${event.sessionID}`)
          throw new Error(REFUSAL)
        }
      }
      if (!api || event.tool !== "shell") return
      try {
        await shellValuesFor(
          event.sessionID,
          await tokens.root(event.sessionID),
        )
      } catch (err) {
        log(`no shell values: ${(err as Error).message}`)
      }
    })

    /*
     * Autocode's tokens are hidden in what every session reads (1.8.3,
     * hide.ts): in the results and errors of tools, for the model and for
     * OpenCode's record; and in the ends of background work, which are
     * messages, for the model alone (onRequest). What fails leaves the text
     * as it was.
     */
    const hidden = (what: string, hide: () => void) => {
      try {
        hide()
      } catch (err) {
        log(`tokens in ${what} not hidden: ${(err as Error).message}`)
      }
    }
    try {
      await ctx.tool.hook("execute.after", async (event: any) =>
        hidden(`a result of ${event?.tool}`, () => {
          if (event.status === "completed")
            event.result = hideTokens(event.result)
          else if (typeof event.error?.message === "string") {
            const message = hideTokens(event.error.message)
            // (in place: OpenCode knows its errors by their class)
            if (message !== event.error.message) event.error.message = message
          }
        }),
      )
    } catch (err) {
      log(`no execute.after hook: ${(err as Error).message}`)
    }

    /*
     * The agent guide (spec, Agent Tools): the `autocode` skill for every
     * session, and one line of system text in each model call of a registered
     * session (a Subagent gets its top-level session's).
     *
     * The line goes on every request made with the session's context: a
     * turn's (context), a compaction's, and one that leaves no trace in the
     * conversation (generate: OpenCode's cache warming). With the line on
     * the turns only, the others had a different system text and missed the
     * provider's cache past the first system block (1.1.1).
     */
    try {
      await ctx.skill?.transform?.((editor: any) => {
        editor.add({
          id: SKILL_ID,
          name: "Autocode",
          description: SKILL_DESCRIPTION,
          // the plugin's own folder: nothing is written there
          path: `${import.meta.dir}/SKILL.md`,
          content: guideText(guideFacts()),
        })
      })
    } catch (err) {
      log(`no autocode skill: ${(err as Error).message}`)
    }
    const onRequest = async (event: any) => {
      hidden("a request", () => {
        if (Array.isArray(event?.messages))
          event.messages = hideInMessages(event.messages)
      })
      if (typeof event?.sessionID !== "string" || !registered.size) return
      let agent = registered.get(event.sessionID)
      if (!agent) {
        const root = await tokens.root(event.sessionID).catch(() => "")
        agent = root ? registered.get(root) : undefined
      }
      if (agent && Array.isArray(event.system))
        event.system.push({
          type: "text",
          text: agentLine(agent, channel.serverId),
        })
    }
    await ctx.session.hook("context", onRequest)
    // each on its own: if OpenCode refuses one, the others stay
    for (const name of ["compaction", "generate"])
      try {
        await ctx.session.hook(name, onRequest)
      } catch (err) {
        log(`no agent line on ${name} requests: ${(err as Error).message}`)
      }

    /*
     * New top-level sessions of this folder, deleted sessions and turns are
     * reported to the server; the subscription is renewed if its stream ends.
     * (It carries every folder's events: only this folder's are this host's.)
     */
    const events = new AbortController()
    const ours = (event: any, session: string) => {
      const dir = event?.location?.directory
      return dir ? dir === directory : mine.has(session)
    }
    /*
     * The questions and permission prompts of registered sessions that are
     * pending now (at each hello: none is missed across a reconnect); the
     * server keeps one ask per form or request, and closes the ones OpenCode
     * no longer has (asks.pending: the refs listed, and any reported while
     * listing). A session whose list failed is left out.
     */
    let listing: Set<string> | undefined
    const reportPending = async (sessions: string[]) => {
      const seen = new Set<string>()
      listing = seen
      const pending: Record<string, string[]> = {}
      for (const sessionID of sessions) {
        const refs: string[] = []
        let ok = true
        try {
          if (api)
            for (const form of await listForms(api, sessionID)) {
              const event = formEvent(sessionID, form)
              if (event) {
                channel.report(event)
                refs.push(event.ref)
              }
            }
          else ok = false
        } catch {
          ok = false
        }
        try {
          for (const request of listOf(
            await ctx.permission.list({ sessionID }),
          )) {
            const event = permissionEvent(sessionID, request)
            if (event) {
              channel.report(event)
              refs.push(event.ref)
            }
          }
        } catch {
          ok = false
        }
        if (ok) pending[sessionID] = refs
      }
      if (listing === seen) listing = undefined
      for (const session of Object.keys(pending))
        pending[session]!.push(...seen)
      channel.report({ type: "asks.pending", pending })
    }
    // A Subagent's ask is its top-level session's.
    const askSession = async (session: string) =>
      tokens.root(session).catch(() => session)
    // The sessions running a turn now, when the local API can tell: after a
    // gap in the event stream, and every minute, so no lost event leaves a
    // session busy (or idle) for long.
    // each session's totals, and whether a turn runs in it (usage.ts)
    const outside = new Outside()
    const reportActive = async () => {
      if (!api) return
      const sessions = await activeSessions(api).catch(() => undefined)
      if (sessions) channel.report({ type: "turns.active", sessions })
    }
    const activeTimer = api
      ? setInterval(() => void reportActive(), 60_000)
      : undefined
    /*
     * A model step's cost and context (tier 0e): a Subagent's counts for its
     * top-level session; the context is the top-level session's own.
     */
    /*
     * Each model's window, name and rates, from OpenCode's list. The list
     * is asked again as each turn starts (`fresh`; 1.4.1, the owner,
     * 2026-12-05: "why messages to ... state that "agent.compact_at" is
     * 100,000??"): it can be wrong for a while (the Claude Agent provider's
     * said 200,000 for a model of 1,000,000), and the first answer was kept
     * for as long as the plugin ran. Within a turn the answer is used as it
     * is: a step asks nothing.
     */
    const known = new Map<
      string,
      { limit: number; name?: string; rates?: Kinds }
    >()
    const modelFor = async (ref: any, fresh = false) => {
      const key = `${ref?.providerID}/${ref?.id}`
      if (fresh || !known.has(key)) {
        const models = listOf(await ctx.model.list({}).catch(() => undefined))
        const n = windowOf(models, ref)
        // a failed list is asked again next time; what was known stays
        if (n === undefined) return known.get(key)
        known.set(key, {
          limit: n,
          name: nameOf(models, ref),
          rates: ratesOf(models, ref),
        })
      }
      return known.get(key)
    }
    /*
     * A session's model as a cost event says it: its ID, window, name,
     * effort and rates. Undefined for a session that cannot be read just
     * now: it says nothing of its model, and the server keeps the last
     * model, window and effort (the review before 1.0.0: it was taken for
     * OpenCode's default model, whose smaller window then started a
     * compaction).
     */
    const modelOf = async (raw: string, fresh = false) => {
      let read = true
      const info = await ctx.session.get({ sessionID: raw }).catch(() => {
        read = false
        return undefined
      })
      if (!read) return undefined
      // a session without a model of its own runs OpenCode's default one
      let ref = info?.model
      // its effort: the session's model variant, "" when it has none (the
      // owner, 2026-11-17); not known for the default model
      const effort = ref?.id
        ? typeof ref.variant === "string"
          ? ref.variant
          : ""
        : undefined
      const found = ref ? await modelFor(ref, fresh) : undefined
      let limit = found?.limit
      // its name as OpenCode's list has it (the owner, 2026-11-17)
      let name = found?.name
      let rates = found?.rates
      if (!ref) {
        const def = await ctx.model.default({}).catch(() => undefined)
        const m =
          def && typeof def === "object" && "data" in def ? def.data : def
        if (m?.id) {
          ref = { providerID: m.providerID, id: m.id }
          const n = Number(m.limit?.context)
          const listed =
            Number.isFinite(n) && n > 0 && typeof m.name === "string"
              ? undefined
              : await modelFor(ref, fresh)
          limit = Number.isFinite(n) && n > 0 ? n : listed?.limit
          name = typeof m.name === "string" ? m.name.trim() : listed?.name
          rates = ratesOf([m], ref) ?? listed?.rates
        }
      }
      if (typeof ref?.providerID === "string") {
        providers.delete(raw)
        providers.set(raw, ref.providerID)
        // Subagents' sessions come and go: the newest are kept
        while (providers.size > 5000)
          providers.delete(providers.keys().next().value as string)
      }
      return {
        ...(ref?.id ? { model: `${ref.providerID}/${ref.id}` } : {}),
        ...(limit ? { limit } : {}),
        ...(name === undefined ? {} : { name }),
        ...(effort === undefined ? {} : { effort }),
        ...(rates ? { rates } : {}),
      }
    }
    const onStep = async (event: any) => {
      const data = event?.data ?? {}
      const raw = data.sessionID
      if (typeof raw !== "string" || !ours(event, raw)) return
      const session = await askSession(raw)
      if (!registered.has(session)) return
      // the step's own session's model: a Subagent's for its step
      const report = costEvent(session, data, (await modelOf(raw)) ?? {}, raw)
      if (!report) return
      // a call that failed with no usage: nothing to count, and the context
      // is not 0 (1.6.10)
      if (
        event.type === "session.step.failed" &&
        !report.usd &&
        !report.context
      )
        return
      // a Subagent's context is not its parent's
      if (session !== raw) report.context = undefined as any
      channel.report(report)
    }
    /*
     * What a session spends outside its steps (1.1.2): OpenCode's cache
     * warming pings are requests that leave no message, so no step event
     * has their cost. OpenCode says a session's totals after every request
     * (session.usage.updated); a rise while no turn runs in the session is
     * a ping (usage.ts). This folder's top-level sessions are followed
     * (Subagents are not warmed); a registered one's ping is reported to
     * the server, which files it once. A ping runs on the session's own
     * model: its rates divide the dollars by kind.
     */
    const onPing = async (session: string, ping: Ping) => {
      const rates = (await modelOf(session).catch(() => undefined))?.rates
      channel.report(pingEvent(session, ping, rates))
    }
    /*
     * OpenCode starts a failed call again (1.6.10; spec, Costs That No Cap
     * Sees). One of an agent, a run or their Subagents that had begun to
     * answer is counted, since the provider may charge for it and nothing
     * records what it cost; the third in a row is reported, or an earlier
     * one when they ran long.
     */
    const onRetry = async (sid: string, data: any) => {
      if (!api) return
      try {
        const root = await tokens.root(sid)
        if (!registered.has(root)) return
        const call = await failedCall(
          (path) => localGet(api, path, 5000),
          sid,
          data?.assistantMessageID,
        )
        // (its step, or its turn, may have ended well meanwhile)
        if (!call || !retrying.has(sid)) return
        const many = failing.failed(sid, call.ms)
        if (!many) return
        channel.report({
          type: "call.failing",
          session: root,
          // the failed call's message: a report that is sent again is one
          step: data.assistantMessageID,
          ...(sid === root ? {} : { sub: sid }),
          ...(call.model ? { model: call.model } : {}),
          ...many,
          ...(typeof data?.error?.type === "string"
            ? { error: data.error.type.slice(0, 200) }
            : {}),
          ...failureText("failed", data?.error),
        })
      } catch (err) {
        log(`a failed call of ${sid}: ${(err as Error).message}`)
      }
    }
    /*
     * The model that answered (1.1.0-rc7): for a session on the
     * claude-agent provider, read from the harness's transcript when a
     * turn ends, and said when it is another than was said last. A
     * session on another provider has none: the server forgets it then,
     * and so does the plugin, so that it is said again on the way back
     * (the review before 1.1.0-rc7).
     */
    const reportAnswered = async (session: string) => {
      if (providers.get(session) !== ANSWERED_PROVIDER) {
        if (providers.has(session)) said.forget(session)
        return
      }
      if (!api) return
      try {
        const found = await answeredBy(
          (path) => localGet(api, path, 5000),
          session,
        )
        if (!found || !said.news(session, found)) return
        channel.report({
          type: "answered",
          session,
          model: found.model,
          ...(found.requested ? { requested: found.requested } : {}),
        })
      } catch (err) {
        log(`answering model of ${session}: ${(err as Error).message}`)
      }
    }
    /*
     * OpenCode 2.3 runs Subagents in the background: a session's turn ends
     * while they still work, and their results come to it in later turns.
     * Its idle hook (experimental.idle, new in 2.3) lists what still works
     * when a session's model work is done; the turn's end tells the server
     * how many Subagents do, so a job's run does not end with them at work;
     * and how many commands of a run (1.6.13), which hold it open too.
     */
    const working = new Background()
    try {
      await ctx.session.hook("experimental.idle", (event: any) => {
        const session = event?.sessionID
        // this folder's top-level sessions only (a Subagent's own idle, or
        // another folder's session, is nobody's turn here)
        if (typeof session !== "string" || !mine.has(session)) return
        working.note(
          session,
          Date.now(),
          backgroundCount(event.background),
          backgroundRefs(event.background),
          commandCount(event.background),
        )
      })
    } catch (err) {
      log(`no idle hook: ${(err as Error).message}`)
    }
    // OpenCode's form and permission events, as asks (tier 0d).
    const onAskEvent = async (event: any) => {
      const data = event?.data ?? {}
      const raw =
        event.type === "form.created" ? data.form?.sessionID : data.sessionID
      if (typeof raw !== "string" || !ours(event, raw)) return
      const session = await askSession(raw)
      if (!registered.has(session)) return
      log(`${event.type} in ${session}`)
      if (event.type === "form.created") {
        const ask = formEvent(session, data.form)
        if (ask) {
          listing?.add(ask.ref)
          channel.report(ask)
        }
      } else if (event.type === "permission.asked") {
        const ask = permissionEvent(session, data)
        if (ask) {
          listing?.add(ask.ref)
          channel.report(ask)
        }
      } else {
        const ref =
          event.type === "permission.replied" ? data.requestID : data.id
        if (typeof ref !== "string") return
        channel.report({
          type: "ask.settled",
          session,
          ref,
          how:
            event.type === "form.cancelled"
              ? "cancelled"
              : event.type === "permission.replied"
                ? String(data.reply ?? "replied")
                : "answered",
        })
      }
    }
    // the step reports of each session, chained in order
    const steps = new Map<string, Promise<void>>()
    // the inputs that wait in each session: what starts a turn (1.1.0-rc2)
    const inputs = new Inputs()
    // the commands that run now: one that outlives its turn is its work
    const shells = new Shells()
    // the sessions in which a compaction runs, with its start (1.6.4: by
    // OpenCode's word of it, so also one in the middle of a turn)
    const compacting = new Map<string, number>()
    // the executions that a compaction started (1.6.4): an input that is
    // delivered in one after the compaction's end starts a turn of its own
    const compactionRuns = new CompactionRuns()
    // the input that the session's running compaction is (1.6.4):
    // OpenCode names it with the compaction's start and with its failure,
    // not with its end (seen on 2.4.5)
    const compactionInputs = new Map<string, string>()
    // the prompts that this plugin put into a running turn and whose
    // delivery OpenCode has not announced yet (1.6.5)
    const steered = new Steered()
    /*
     * A compaction's cost (1.1.0-rc3): OpenCode ends a compaction with no
     * session.step.ended, so its cost is read from the session's records
     * once its turn ended, and again for a few seconds while the record has
     * none yet. The server files it once, by the record's ID.
     */
    const compactionCost = async (session: string, since: number) => {
      if (!api) return
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const found = await compactionSteps(
            (path) => localGet(api, path, 5000),
            session,
            since,
          )
          if (found.length) {
            channel.report({ type: "cost.past", session, steps: found })
            return
          }
        } catch (err) {
          log(`compaction cost of ${session}: ${(err as Error).message}`)
          return
        }
        await Bun.sleep(1000)
      }
    }
    let subscribed = 0
    const watch = async () => {
      while (!events.signal.aborted) {
        if (subscribed++) {
          void reportActive()
          // a change of OpenCode's models was missed too (1.8.4)
          void readProviders()
          // 1.6.5: the deliveries of what was steered before are not
          // known any more: the server stops counting on their reports
          channel.report({ type: "inputs.unknown" })
        }
        // a new stream: inputs announced or delivered meanwhile, and
        // commands started or ended, were missed
        inputs.clear()
        shells.clear()
        outside.clear()
        compactionRuns.clear()
        compactionInputs.clear()
        steered.clear()
        retrying.clear()
        failing.clear()
        try {
          const types = [
            "session.created",
            "session.deleted",
            ...Object.keys(TURN_EVENTS),
            ...ASK_EVENTS,
            ...INBOX_EVENTS,
            ...SHELL_EVENTS,
            "session.step.ended",
            "session.step.failed",
            "session.retry.scheduled",
            "session.usage.updated",
            ...Object.keys(COMPACTION_EVENTS),
            ...MODEL_EVENTS,
          ]
          for await (const event of ctx.event.subscribe({
            types,
            signal: events.signal,
          })) {
            const data = event?.data
            if (MODEL_EVENTS.includes(event.type)) {
              // they come in numbers while OpenCode sets its plugins up
              const dir = event.location?.directory
              if (dir && dir !== directory) continue
              clearTimeout(providersTimer)
              providersTimer = setTimeout(() => void readProviders(), 1000)
              continue
            }
            if ((ASK_EVENTS as readonly string[]).includes(event.type)) {
              void onAskEvent(event)
              continue
            }
            if (event.type === "session.retry.scheduled") {
              // OpenCode asks the provider again: the turn retries
              const sid = String(data?.sessionID ?? "")
              if (sid) retrying.add(sid)
              if (sid && ours(event, sid)) void onRetry(sid, data)
              continue
            }
            if (
              event.type === "session.step.ended" ||
              // 1.6.10: with a cost when its call was over (its tools were
              // stopped, or a filter cut the answer): that counts too
              event.type === "session.step.failed"
            ) {
              // in order per session; a turn's end waits for its steps
              const sid = String(data?.sessionID ?? "")
              // a step ended: the retries before it are over
              if (event.type === "session.step.ended") {
                retrying.delete(sid)
                failing.over(sid)
              }
              // a turn runs there: its totals' rises are its own
              if (mine.has(sid)) outside.step(sid)
              const prev = steps.get(sid) ?? Promise.resolve()
              const next = prev.then(() => onStep(event)).catch(() => {})
              steps.set(sid, next)
              void next.finally(() => {
                if (steps.get(sid) === next) steps.delete(sid)
              })
              continue
            }
            if (event.type in COMPACTION_EVENTS) {
              const sid = data?.sessionID
              if (typeof sid === "string" && mine.has(sid)) {
                outside.compaction(
                  sid,
                  COMPACTION_EVENTS[
                    event.type as keyof typeof COMPACTION_EVENTS
                  ],
                )
                const at = Number(event.created) || Date.now()
                if (event.type === "session.compaction.started") {
                  compacting.set(sid, at)
                  if (typeof data?.inputID === "string")
                    compactionInputs.set(sid, data.inputID)
                  else compactionInputs.delete(sid)
                } else {
                  /*
                   * 1.6.4 (the owner, 2026-12-22: "how did gaming master's
                   * context grow to 600+k?"): the server is told that the
                   * compaction ended, or failed, by OpenCode's word.
                   * Through 1.6.3 it took a compaction for over when its
                   * turn ended, and OpenCode runs a prompt typed during
                   * the compaction in the same execution. Its cost is
                   * read now (also one in the middle of a turn).
                   */
                  const ok = event.type === "session.compaction.ended"
                  const since = compacting.get(sid)
                  compacting.delete(sid)
                  const input =
                    typeof data?.inputID === "string"
                      ? data.inputID
                      : compactionInputs.get(sid)
                  compactionInputs.delete(sid)
                  // (one that failed may have cost too: the review)
                  if (since !== undefined) void compactionCost(sid, since)
                  compactionRuns.compactionEnded(sid)
                  // the steps before it are reported first, as before a
                  // turn's end: the server takes a step after this word
                  // for work after the compaction (the review)
                  await steps.get(sid)
                  channel.report({
                    type: "compaction.ended",
                    session: sid,
                    at,
                    ok,
                    ...(input ? { input } : {}),
                    ...(typeof data?.reason === "string"
                      ? { reason: data.reason }
                      : {}),
                    ...(ok ? {} : compactionError(data?.error)),
                  })
                }
              }
              continue
            }
            if (event.type === "session.usage.updated") {
              // in the stream's order: each total is the one before it
              // and one request more
              const sid = data?.sessionID
              if (typeof sid !== "string" || !mine.has(sid)) continue
              const ping = outside.updated(sid, event)
              if (ping && registered.has(sid))
                void onPing(sid, ping).catch(() => {})
              continue
            }
            if (event.type === "shell.created") {
              // every command, in the foreground too: this folder's
              // top-level sessions' are followed until they end
              const of = data?.info?.metadata?.sessionID
              if (typeof of === "string" && mine.has(of))
                shells.created(data.info.id, of)
              continue
            }
            if (event.type === "shell.exited") {
              if (typeof data?.id === "string") shells.exited(data.id)
              continue
            }
            if (typeof data?.sessionID !== "string") continue
            const session = data.sessionID as string
            if ((INBOX_EVENTS as readonly string[]).includes(event.type)) {
              // this folder's sessions' inputs: announced, then delivered
              // into a turn or cancelled
              if (typeof data.inboxID !== "string" || !ours(event, session))
                continue
              if (event.type === "session.inbox.enqueued") {
                inputs.enqueued(session, data.inboxID, data.item)
                // what is typed after a stop is no end of a stopped
                // Subagent's: that turn goes on (1.6.9)
                if (data.item?.type === "user") stopping.forget(session)
                continue
              }
              const input = inputs.take(session, data.inboxID)
              /*
               * 1.6.5 (the owner, 2026-12-22: "implement, cut a release"):
               * a prompt that this plugin put into a running turn (a
               * steer) is in the turn now: OpenCode delivers it at the
               * turn's next step. The server is told, so that it knows
               * what is still on its way: a wait of the agent's would
               * hold that back. Cancelled: it is not on its way either.
               */
              if (steered.delete(data.inboxID))
                channel.report({
                  type:
                    event.type === "session.inbox.delivered"
                      ? "input.delivered"
                      : "input.cancelled",
                  session,
                  prompt: data.inboxID,
                })
              /*
               * 1.6.4: delivered in the execution of a compaction that
               * has ended: OpenCode goes on with it at once, with no idle
               * between. The server is told that a turn started, and
               * what started it: the compaction is over, and this turn is
               * the input's.
               */
              if (
                event.type === "session.inbox.delivered" &&
                compactionRuns.follows(session, input)
              )
                channel.report({
                  type: "turn.started",
                  session,
                  at: Number(event.created) || Date.now(),
                  ...input,
                  ...(inputs.typed(session) ? { typed: true } : {}),
                })
              continue
            }
            if (event.type === "session.deleted") {
              working.forget(session)
              inputs.forget(session)
              shells.forget(session)
              outside.forget(session)
              providers.delete(session)
              said.forget(session)
              // (a finished run's session that was removed when its last
              // turn ended is never told of its un-registration: 1.6.6)
              registered.delete(session)
              channel.report({ type: "session.deleted", session })
              // its token is dead: no need to keep it
              void tokens.drop(session)
            } else if (event.type === "session.created") {
              if (!data.parentID && data.location?.directory === directory) {
                mine.add(session)
                channel.report({ type: "session.created", session, directory })
              } else if (
                typeof data.parentID === "string" &&
                (mine.has(data.parentID) ||
                  data.location?.directory === directory)
              ) {
                // a Subagent: work of the turn that runs now in its
                // top-level session (1.1.0-rc2); one that a Subagent
                // started names that one, whose work it is part of
                const top = mine.has(data.parentID)
                  ? data.parentID
                  : await tokens.root(session).catch(() => "")
                if (top && top !== session && mine.has(top))
                  channel.report({
                    type: "work.started",
                    session: top,
                    ref: session,
                    ...(top === data.parentID ? {} : { parent: data.parentID }),
                  })
              }
            } else if (event.type in TURN_EVENTS) {
              const outcome =
                TURN_EVENTS[event.type as keyof typeof TURN_EVENTS]
              // a turn's start and its end: no retries of it wait
              retrying.delete(session)
              failing.over(session)
              // before anything is awaited: the totals that follow are
              // read against it (the sessions whose totals are followed)
              if (mine.has(session))
                outside.turn(
                  session,
                  outcome,
                  Number(event.created) || Date.now(),
                )
              if (!ours(event, session)) continue
              // what started it: the input that waits now, before its
              // delivery is read ("user": a typed prompt; "notice":
              // OpenCode's own, a Subagent's result or a shell's end)
              const starter =
                outcome === "started" ? inputs.starter(session) : undefined
              // and whether somebody's prompt goes into it, behind another
              const typed = outcome === "started" && inputs.typed(session)
              // a Subagent's turn is part of its session's turn
              if ((await tokens.root(session).catch(() => session)) !== session)
                continue
              // the turn's steps are reported first (their cost counts)
              if (outcome !== "started") await steps.get(session)
              // OpenCode's own time of the event orders them at the server
              const at = Number(event.created) || Date.now()
              // the session's model, said as the turn begins (1.1.0-rc7:
              // the agent's row then changes at once, not when the first
              // step ends); and which model answered, once it ended
              // (within a time limit: this loop reads every session's
              // events, and a turn's start must not wait for a slow read)
              const now =
                outcome === "started" && registered.has(session)
                  ? await within(
                      // the list is asked again: a turn's start says what
                      // OpenCode knows of the model now (1.4.1)
                      modelOf(session, true).catch(() => undefined),
                      MODEL_WAIT_MS,
                    )
                  : undefined
              if (outcome !== "started" && registered.has(session))
                void reportAnswered(session)
              // 1.6.4: an execution that a compaction started
              if (outcome === "started")
                compactionRuns.started(session, starter?.by)
              else compactionRuns.ended(session)
              // a compaction's turn: its cost is read when the turn ends
              // (when OpenCode's word of its end did not come)
              if (outcome === "started") {
                if (starter?.by === "compaction") compacting.set(session, at)
                else compacting.delete(session)
              } else if (compacting.has(session)) {
                const since = compacting.get(session) as number
                compacting.delete(session)
                void compactionCost(session, since)
              }
              // the turn a stopped Subagent's notice starts in a session
              // Stop All stopped: stopped too
              if (
                outcome === "started" &&
                stopping.stops(session, Date.now())
              ) {
                log(`interrupt ${session}: the turn its Subagent's end began`)
                void ctx.session
                  .interrupt({ sessionID: session, resume: false })
                  .catch(() => {})
              }
              // its Subagents still at work (said by this turn's idle hook,
              // which runs before the turn's end is published)
              const noted =
                outcome === "started"
                  ? { count: 0, refs: [], commands: 0 }
                  : working.takeAll(session, at)
              const background = outcome === "succeeded" ? noted.count : 0
              // 1.6.13: a run's commands that still run
              const commands =
                outcome === "succeeded" && runs.has(session)
                  ? noted.commands
                  : 0
              // a run of a job ends with its last reply (tier 0f)
              const reply =
                outcome === "succeeded" && runs.has(session)
                  ? lastReply(
                      await ctx.session
                        .context({ sessionID: session })
                        .catch(() => []),
                    )
                  : null
              // the commands that still run outlive this turn: its work;
              // so do a Code Mode program, a video and an image that the
              // idle hook listed (OpenCode 2.4; 1.4.0)
              if (outcome !== "started")
                for (const ref of [...shells.take(session), ...noted.refs])
                  channel.report({ type: "work.started", session, ref })
              channel.report(
                outcome === "started"
                  ? {
                      type: "turn.started",
                      session,
                      at,
                      ...(starter ?? {}),
                      ...(typed ? { typed } : {}),
                      ...(now?.model
                        ? {
                            model: now.model,
                            ...(now.name === undefined
                              ? {}
                              : { model_name: now.name }),
                            ...(now.limit ? { limit: now.limit } : {}),
                            ...(now.effort === undefined
                              ? {}
                              : { effort: now.effort }),
                          }
                        : {}),
                    }
                  : {
                      type: "turn.ended",
                      session,
                      outcome,
                      at,
                      ...(data.error?.type ? { error: data.error.type } : {}),
                      // 1.6.0: with what OpenCode said of it (one line,
                      // masked, cut): the owner reads it in the alert
                      ...failureText(outcome, data.error),
                      ...(reply ? { reply } : {}),
                      ...(background ? { background } : {}),
                      ...(commands ? { commands } : {}),
                    },
              )
              // its end is reported: who waited for it goes on
              if (outcome !== "started")
                for (const done of [...(turnEnds.get(session) ?? [])]) done()
            }
          }
        } catch (err) {
          if (!events.signal.aborted)
            log(`event stream ended: ${(err as Error).message}`)
        }
        if (!events.signal.aborted) await Bun.sleep(5000)
      }
    }
    void watch()

    channel.start()
    log(`started for ${directory} as ${host}`)
    return async () => {
      events.abort()
      clearTimeout(providersTimer)
      if (activeTimer) clearInterval(activeTimer)
      await channel.stop()
    }
  },
}
