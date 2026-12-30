/*
 * The web UI's typed client for the Autocode REST API: the shapes of its
 * answers, one method per call, and every failure (a 15 s timeout included)
 * turned into an ApiError that carries the server's message when it sent one.
 */

import {
  HttpClient,
  HttpErrorResponse,
  HttpHeaders,
  HttpParams,
} from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { InboxCount } from './inbox-count';
import { firstValueFrom, type Observable, TimeoutError, timeout } from 'rxjs';

export type TokenKind = 'admin' | 'consumer' | 'session';
export type SettingValue = string | number | boolean;

export interface Info {
  id: string;
  version: string;
}

export interface WhoAmI {
  kind: TokenKind;
  session?: string;
}

// An agent's error state: its last turn failed (tier 0b3).
export interface AgentError {
  // OpenCode's error type, like provider.internal, or "failed"
  type: string;
  // when the streak of failures started, and the last failure
  since: string;
  at: string;
  // the retries sent so far, and when the next one comes
  retries: number;
  next_retry: string | null;
  // false for failures that come back the same way: not retried
  retryable: boolean;
  // a blocked reply's next step (Phase 2): a retry, a compaction (then a
  // retry), or none
  recovery?: 'retry' | 'compact' | null;
  // what OpenCode said of the last failed turn (1.6.0): one line, keys
  // masked, at most 500 characters; absent when the plugin sent none
  message?: string;
  // that text says the session's context was too long for its model
  // (1.6.0): `recovery` is then its compaction, or the retry after it
  overflow?: boolean;
}

// A model that OpenCode has on an agent's machine (the model form).
export interface ListedModel {
  // provider/model
  id: string;
  // OpenCode's name of it; null: it has none
  name: string | null;
  // the efforts it offers (its variants); none: only its default
  efforts: string[];
  // OpenCode's status of it (active, deprecated...); null: it says none
  status?: string | null;
  // OpenCode's price of it, dollars per million tokens; null: it has none
  price?: { input: number; output: number } | null;
}

export interface ModelsList {
  // sorted by ID
  models: ListedModel[];
  // the agent's session's own model and effort, as OpenCode says them now
  model: string | null;
  effort: string | null;
}

export interface Agent {
  id: string;
  // false for an unregistered agent (its spend kept), listed on request
  registered?: boolean;
  description: string;
  // idle, working, paused, offline or error
  status: string;
  last_active: string;
  session?: string;
  host?: string;
  machine?: string;
  directory?: string;
  registered_at?: string;
  // Who paused its injections: '' (nobody), 'owner', 'stop-all' or 'cap'.
  paused?: string;
  // A turn of its session runs now, whatever the status says (1.6.1).
  busy?: boolean;
  idle_since?: string | null;
  last_outcome?: string | null;
  // While its turns fail (also when paused or offline).
  error?: AgentError | null;
  // Its spend and context (tier 0g; the owner's view only), and its last
  // step's provider/model.
  cost?: CostNumbers;
  model?: string | null;
  // the model's name as OpenCode's model list has it ("Fable 5.2")
  model_name?: string | null;
  // and its effort: the model's variant (high, max...), when it has one
  effort?: string | null;
  // for a claude-agent session: which model answered last, and which was
  // asked for (1.1.0-rc7)
  answered_model?: string | null;
  requested_model?: string | null;
  // while the model fallback has it on a substitute (1.5.0): its own
  // model and effort, and since when it is away from them
  home_model?: string | null;
  home_effort?: string | null;
  away_since?: string;
}

/*
 * A row of the model fallback's table (1.5.0): which model takes a
 * model's place when it keeps failing, how the agent's effort moves
 * (-2 to 2 steps), what an agent without an effort gets (null: the
 * substitute's default), whether the model is down (since when, and by
 * whom: autocode or owner; 1.6.0: Autocode's mark is of a model on a
 * machine, and `machines` names those), how many agents run on it and how
 * many are away from it.
 */
export interface Fallback {
  model: string;
  substitute: string;
  shift: number;
  effort: string | null;
  // 1.6.0: the effort that every agent gets on the substitute, in place
  // of a shift (absent: none)
  always?: string;
  // 1.6.0: the substitute is on a provider where a session has none of
  // Autocode's tools
  toolless?: boolean;
  // 1.8.4: only on these machines
  toolless_on?: string[];
  down: { since: string; by: string; machines?: string[] } | null;
  agents: number;
  away: number;
}

// A change of the table: a row set (with a shift, or with the effort that
// every agent gets), a row removed, or a model marked.
export type FallbackChange =
  | { model: string; substitute: string; shift: number; effort: string | null }
  | { model: string; substitute: string; always: string }
  | { model: string; remove: true }
  | { model: string; down: boolean };

// The table after a change, and what the server warns of (1.6.0: a
// substitute on a provider without Autocode's tools).
export interface FallbackChanged {
  fallbacks: Fallback[];
  warning?: string;
}

/*
 * A period's spend by kind (1.1.0-rc7): the dollars these numbers know of
 * (the steps since that version), their parts for cache writes, cache
 * reads, new input and output (which add up to less where a step could not
 * be split), the tokens of each kind, the Subagents' part, the reload (the
 * context part of each turn's first step) and the turns.
 */
export interface CostSplit {
  usd: number;
  cache_write_usd: number;
  cache_read_usd: number;
  input_usd: number;
  output_usd: number;
  cache_write_tokens: number;
  cache_read_tokens: number;
  input_tokens: number;
  output_tokens: number;
  subagents_usd: number;
  // of usd, OpenCode's cache warming between the turns (1.1.4 and later
  // servers say it)
  warming_usd?: number;
  // of usd, the agent's job runs (1.2.0 and later servers say it)
  runs_usd?: number;
  reload_usd: number;
  turns: number;
}

/*
 * A link to another server (1.2.0): an agent here writes to its agents as
 * SERVER/AGENT. unused: nothing was tried yet; ok: the last try went;
 * failing: it did not, and `error` says why.
 */
export interface ServerLink {
  server: string;
  url: string;
  state: 'unused' | 'ok' | 'failing';
  created_at: string;
  contact_at: string | null;
  error: string | null;
  error_at: string | null;
  retry_at: string | null;
  // the messages that wait for it
  waiting: number;
}

// An agent's spend under one cause: what started the turn (1.1.0-rc7).
export interface CostCause {
  cause: string;
  turns: number;
  steps: number;
  usd: number;
  subagents_usd: number;
  reload_usd: number;
  cache_write_usd: number;
  cache_read_usd: number;
  input_usd: number;
  output_usd: number;
}

/*
 * An agent's spend and context (tier 0g): today and in total, the daily cap
 * and what is left of it today, the last step's context, the model's window,
 * the compaction threshold in tokens and the context's share of it (a
 * percentage); null where there is none.
 */
export interface CostNumbers {
  today_usd: number;
  total_usd: number;
  // of which its runs' (the owner, 2026-11-09)
  runs_today_usd?: number;
  runs_total_usd?: number;
  daily_usd: number | 'off';
  left_usd: number | null;
  context: number | null;
  context_limit: number | null;
  compact_at: number | null;
  // 1.6.0: compact_at is the cap of the model's window as Autocode
  // learned it from a refusal (this many tokens), not the setting's own
  compact_capped?: boolean;
  learned_window?: number;
  context_share: number | null;
}

/*
 * A model's window as Autocode learned it from what the model refused
 * (1.6.0), or a refusal that is remembered and has taught nothing yet.
 */
export interface ModelWindow {
  model: string;
  // the learned window in tokens, and the cap it puts on agent.compact_at
  window: number | null;
  cap: number | null;
  by: 'text' | 'twice' | null;
  learned_at: string | null;
  refused: { context: number; at: string; agent: string | null } | null;
  // the largest context the model is known to have taken
  held: number;
  agents: number;
}

// One agent on the Costs page: registered, or gone with its spend kept.
export interface AgentCost extends CostNumbers {
  agent: string;
  registered: boolean;
  // its status, or unregistered; job for a job's row (job:<name>: the runs
  // of the job no agent started)
  status: string;
  job?: string;
  machine?: string;
  model?: string | null;
  // its last 7 days, oldest first, today last (up to 7: from its first day;
  // none if it never spent)
  week: CostDay[];
  // the period's spend by kind (1.1.0-rc7; an older server says none)
  split?: CostSplit;
}

// One day's spend.
export interface CostDay {
  day: string;
  usd: number;
}

// An end of the messages on the Graph tab (1.4.0): an agent, the owner,
// or an agent of a linked server (SERVER/AGENT).
export interface GraphEnd {
  id: string;
  kind: 'agent' | 'owner' | 'remote';
  // registered now; the owner always, a linked server's agent never
  registered: boolean;
  // its session's machine, or the linked server; none for the owner and
  // for an ID that is not registered now
  machine: string | null;
  // over the period, all it wrote and got
  sent: number;
  received: number;
  // what it spent in the period; null where no spend is counted under
  // the ID: you, a linked server's agent, a job's run
  usd: number | null;
}

// Two ends that wrote to each other, a before b by their IDs: what a sent
// b, and b sent a.
export interface GraphLink {
  a: string;
  b: string;
  ab: number;
  ba: number;
}

// Who wrote to whom in a period of the server's days.
export interface GraphView {
  // the period's first and last day; over all time the first is the day
  // of the oldest message kept (null with none)
  from: string | null;
  to: string;
  // the last so many days (null: all time)
  days: number | null;
  // the first parts of all the IDs known, whatever the period: a group's
  // place among them is its colour
  groups: string[];
  ends: GraphEnd[];
  links: GraphLink[];
}

// Every agent's spend, today's date, the zone days are counted in, and the
// totals of what is listed.
export interface CostsView {
  day: string;
  // the server's time when it answered
  time: string;
  timezone: string;
  // the days Total counts back (null: all time)
  days: number | null;
  agents: AgentCost[];
  totals: {
    agents: number;
    today_usd: number;
    total_usd: number;
    split?: CostSplit;
  };
}

// One day of an agent's spend, with its kinds (1.1.0-rc7).
export interface CostDayRow {
  day: string;
  usd: number;
  steps: number;
  split?: CostSplit;
}

// One agent's spend per day, newest first; and over a period (the last
// `period_days` days, or all time) by kind and by what started the turn.
export interface CostDays {
  agent: string;
  registered: boolean;
  day: string;
  timezone: string;
  cost: CostNumbers;
  days: CostDayRow[];
  period_days?: number | null;
  split?: CostSplit;
  causes?: CostCause[];
}

/*
 * A job (tier 0f): a fresh agent run on a host (an OpenCode folder of a
 * machine) with a model and a prompt, on a trigger or when asked; its result
 * goes to `to` (owner, an agent or a pattern).
 */
export interface Job {
  name: string;
  description: string;
  host: string;
  machine: string | null;
  directory: string | null;
  online: boolean;
  model: string;
  // its name as OpenCode's model list has it, when an agent's step said it
  model_name?: string | null;
  variant?: string;
  agent?: string;
  prompt: string;
  // every 30m, at <ISO>, cron "..." zone, fire-only
  trigger: string;
  next: string | null;
  to: string;
  // a run's time limit, like 1h
  timeout: string;
  // a run's cap in dollars, or off
  run_usd: number | 'off';
  delete_session: boolean;
  // the most runs of it that work at the same time (absent: 1), and how
  // many do now (1.6.0)
  max_runs?: number;
  running?: number;
  // the agent that set it (the owner, 2026-11-09), else null: the owner's
  created_by?: string | null;
  // who changed it last (1.6.7): owner or an agent; null: not on record
  changed_by?: string | null;
  last_run: { id: string; state: string; started: string } | null;
  // what its runs spent today, all of them, in dollars (1.4.0)
  cost_today: number;
  created_at: string;
  updated_at: string;
}

// A job as the owner sets it.
export interface JobInput {
  host: string;
  model: string;
  prompt: string;
  trigger: string;
  to?: string;
  description?: string;
  variant?: string;
  agent?: string;
  timeout?: string;
  run_usd?: number | 'off';
  delete_session?: boolean;
  // 1.6.0: left out, the job has one run at a time
  max_runs?: number;
}

// What a set of a job answers (1.6.7): the job, and why its effort was not
// checked against what the model has, when it was not.
export interface JobSet {
  job: Job;
  unchecked?: string;
}

// A run of a job, newest first.
// A batch of runs of a job (1.8.0).
export interface Batch {
  id: string;
  job: string;
  // owner, or the agent that started it
  started_by: string;
  // ending: nothing of it starts any more, some of it still works
  // (stopped: by itself, at its ceiling, or its job or its starter went)
  state: 'working' | 'held' | 'ending' | 'done' | 'cancelled' | 'stopped';
  // why the rest is not started, or nothing new for now
  reason?: string;
  total: number;
  waiting: number;
  working: number;
  over: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  not_started: number;
  spent: number;
  at_once: number | null;
  // the ceiling for all its runs
  usd: number | null;
  tell: string | null;
  // what it waits for, when that is not just its turn
  waits: string | null;
  created_at: string;
  ended_at: string | null;
}

export interface BatchLine {
  n: number;
  run: string | null;
  state: string;
  cost: number;
  text: string;
  line: string;
}

export interface BatchView extends Batch {
  runs: BatchLine[];
}

export interface Run {
  id: string;
  job: string;
  // owner, schedule, ask, or the agent that started it
  by: string;
  // the text the starter added to the prompt
  text?: string;
  // the model and the effort (its variant) the run started with; none
  // for a run from before 1.2.0
  model?: string | null;
  model_name?: string | null;
  variant?: string | null;
  session: string | null;
  // cancelled (1.6.8): somebody ended it, or deleted its session
  state:
    | 'starting'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'skipped';
  // why it failed or was skipped; who cancelled it, and why
  reason: string | null;
  // what OpenCode and the provider said of the failed turn that ended it
  // (1.8.1; a server before it sends none)
  error_message?: string | null;
  result: string | null;
  cost: number;
  started: string;
  ended: string | null;
  // a failed run's session is there, and is no agent's
  session_kept: boolean;
  // when Autocode deletes it (1.6.7); null: not by itself
  session_until?: string | null;
  ask?: string;
}

// One run with the prompt its session was sent (1.4.0): null for a run
// from before, or one that has not been prompted yet.
export interface RunDetail extends Run {
  prompt: string | null;
}

// A lock or semaphore (tier 0c): its capacity (1: a mutex), the agents that
// hold it (until when) and the ones in its queue, in order.
export interface LockHolder {
  agent: string;
  since: string;
  expires: string;
  ttl: string;
}

export interface LockWaiter {
  agent: string;
  // 1: the next to hold it
  position: number;
  since: string;
  ttl: string;
}

export interface Lock {
  name: string;
  max: number;
  created_at: string;
  holders: LockHolder[];
  queue: LockWaiter[];
}

// A history entry: a server event, newest first by time, then ID.
export interface HistoryEntry {
  id: number;
  at: string;
  kind: string;
  agent?: string;
  host?: string;
  session?: string;
  data: Record<string, unknown>;
}

export interface HistoryKind {
  kind: string;
  count: number;
}

// A page of the history: an agent pattern, a kind (or a prefix like wake.*),
// only entries older than before (an entry's ID), at most limit of them.
export interface HistoryQuery {
  match?: string;
  kind?: string;
  before?: number;
  limit?: number;
}

export interface Host {
  id: string;
  machine: string;
  directory: string;
  online: boolean;
  instance: string;
  opencode_version: string;
  // false: its OpenCode is older than Autocode's minimum, opencode_needs
  // (the owner, 2026-11-17); it is not served
  opencode_supported?: boolean;
  opencode_needs?: string;
  plugin_version: string;
  // The OpenCode process it runs in: service, serve, run, tui, ... ('' when
  // its plugin did not say).
  process_kind: string;
  process_pid: number | null;
  // Whether the plugin can set its sessions' shell values (null when its
  // plugin did not say).
  shell_values: boolean | null;
  first_seen: string;
  last_seen: string;
}

export interface Wake {
  agent: string;
  name: string;
  text: string;
  trigger: string;
  check: string | null;
  next: string | null;
  // when it falls due: `next` for timed wakes, for an idle one when it does
  // if the session stays idle (the review of 0b2)
  due?: string | null;
  set_by: string;
  created_at: string;
  updated_at: string;
  last_fired_at: string | null;
  check_failures: number;
  // its check's own time limit ("5m"), or null: check_timeout (1.1.0)
  check_timeout?: string | null;
  // its last 7 days (1.1.0): how often it fell due, how often its check
  // skipped it, the turns its prompts started and their dollars
  week?: {
    due: number;
    skipped: number;
    turns: number;
    usd: number;
    // of usd, what its turns' first steps cost to load the context
    // (1.1.0-rc7)
    reload_usd?: number;
  };
}

// A wake as set. It has no end of its own (the owner, 2026-11-07): a
// periodic trigger may say `until` (1.1.0-rc5).
export interface WakeInput {
  text: string;
  trigger: string;
  check?: string;
  check_timeout?: string;
}

// A message: always text (the owner, 2026-11-07).
export interface Message {
  id: string;
  send_id: string;
  from: string;
  to: string;
  subject: string;
  reply_to: string | null;
  size: number;
  // A text message's first 100 characters (the owner's list only).
  preview?: string;
  // queued, then processed (the owner, 2026-11-09: one state, however it got
  // there; 2026-11-10: processed, not read), or dropped: its agent
  // unregistered first
  state: 'queued' | 'processed' | 'dropped';
  created_at: string;
  processed_at: string | null;
  // how it was processed: in a prompt, into a running turn, by the agent's
  // read or wait, or (the owner's) when its Inbox item was answered or closed
  processed_via: 'prompt' | 'steer' | 'read' | 'wait' | 'inbox' | null;
  // not urgent: kept, to come with others (1.7.0)
  buffered?: boolean;
  // when its sender wants an answer, while none has come (1.7.0)
  answer_by?: string;
}

// A message whole, as the owner reads it: its text.
export interface FullMessage extends Message {
  text: string;
}

export interface Outgoing {
  to: string | string[];
  subject?: string;
  text: string;
}

export interface Sent {
  send_id: string;
  recipients: string[];
  messages: { id: string; to: string }[];
  // 1.8.1: the question that this send answered, and what its receivers
  // still wait for from the sender
  answered?: string;
  asked?: { id: string; from: string; subject: string; by: string }[];
}

// What an agent's turn waits for (tier 0d): an "ask".
export type AskKind = 'question' | 'permission' | 'approval';

export interface AskQuestion {
  question: string;
  options: string[];
  // more than one option may be chosen
  multiple: boolean;
}

/*
 * An item of the owner's inbox: a message to the owner, an alert, or an ask
 * (a question, a permission prompt or an approval), oldest first.
 */
export interface InboxItem {
  id: string;
  kind: 'message' | 'alert' | AskKind;
  agent: string | null;
  message_id?: string | null;
  title: string;
  body?: string;
  created_at: string;
  closed_at?: string | null;
  // a message marked as a report: it needs no answer (1.1.0)
  report?: boolean;
  // until when its sender wants an answer, while none has come (1.7.0)
  answer_by?: string;
  // a message's answer (its text); an ask's (its decision, option, text...)
  answer?: unknown;
  // An ask's: who it went to (owner, agent:<id>; auto_answer or allow when
  // a setting answered it at once), notes (an agent could not answer), state,
  // expiry.
  routed?: string;
  notes?: string[];
  state?: string;
  expires?: string | null;
  // a question's questions
  questions?: AskQuestion[];
  // a permission's action, resources and message
  action?: string;
  resources?: string[];
  message?: string | null;
  decisions?: string[];
  // an approval's text and options
  text?: string;
  options?: string[];
  // who answered a closed ask
  by?: string | null;
}

// An ask's answer: a question's text (one question) or answers (one per
// question), a permission's decision (and a reason to reject), an approval's
// decision (and an option, a note).
export type AskAnswer =
  | { text: string }
  | { answers: string[] }
  | { decision: 'once' | 'always' | 'reject'; text?: string }
  | { decision: 'approve' | 'reject'; option?: string; text?: string };

export interface SettingDef {
  kind: string;
  scope: 'agent' | 'server';
  // of an agent's setting: the heading it stands under (1.3.0)
  topic?: string;
  default: SettingValue;
  values?: string[];
  help: string;
}

export interface Rule {
  match: string;
  settings: Record<string, SettingValue>;
}

export interface SettingsView {
  defaults: Record<string, SettingValue>;
  server: Record<string, SettingValue>;
  rules: Rule[];
  agents: Record<string, Record<string, SettingValue>>;
  schema: Record<string, SettingDef>;
}

export interface ResolvedSettings {
  agent: string;
  values: Record<string, SettingValue>;
  sources: Record<string, string>;
}

export interface SettingsChange {
  server?: Record<string, SettingValue | null>;
  rules?: Rule[];
  agents?: Record<string, Record<string, SettingValue | null> | null>;
}

// An API failure, with the server's own message when it sent one.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Every call gives up after this long.
export const API_TIMEOUT_MS = 15_000;

/*
 * A change of an agent's model (1.4.0) is given longer: the server answers
 * it only when the plugin of the agent's machine has, or after 15 seconds
 * without its answer. With the usual limit the page would give up at that
 * same moment, and never show the server's own words for it.
 */
export const MODEL_TIMEOUT_MS = 25_000;

export function toApiError(err: unknown, ms = API_TIMEOUT_MS): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof TimeoutError)
    return new ApiError(
      0,
      'timeout',
      `The server did not answer within ${ms / 1000} s.`,
    );
  if (err instanceof HttpErrorResponse) {
    const body = err.error?.error;
    if (body && typeof body.message === 'string')
      return new ApiError(
        err.status,
        String(body.code ?? 'error'),
        body.message,
      );
    if (err.status === 0)
      return new ApiError(0, 'unreachable', 'The server did not answer.');
    return new ApiError(
      err.status,
      'http',
      `The server answered ${err.status} ${err.statusText ?? ''}`.trim(),
    );
  }
  return new ApiError(
    0,
    'error',
    err instanceof Error ? err.message : String(err),
  );
}

export function errorText(err: unknown): string {
  return toApiError(err).message;
}

const path = (id: string) => encodeURIComponent(id);

// The Autocode REST API, at /v1 on the server that serves this app.
// authInterceptor adds the token.
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  // what waits for the owner in the Inbox: the tab's highlight
  private readonly waiting = inject(InboxCount);

  private async call<T>(
    request: Observable<T>,
    ms = API_TIMEOUT_MS,
  ): Promise<T> {
    try {
      return await firstValueFrom(request.pipe(timeout(ms)));
    } catch (err) {
      throw toApiError(err, ms);
    }
  }

  info(): Promise<Info> {
    return this.call(this.http.get<Info>('/v1/info'));
  }

  // With a token, checks that token instead of the signed-in one.
  whoami(token?: string): Promise<WhoAmI> {
    const headers = token
      ? new HttpHeaders({ Authorization: `Bearer ${token}` })
      : undefined;
    return this.call(this.http.get<WhoAmI>('/v1/whoami', { headers }));
  }

  // Registered agents; with `unregistered` the gone ones (with spend) too.
  async agents(match?: string, unregistered = false): Promise<Agent[]> {
    let params = new HttpParams();
    if (match?.trim()) params = params.set('match', match.trim());
    if (unregistered) params = params.set('unregistered', '1');
    return (
      await this.call(
        this.http.get<{ agents: Agent[] }>('/v1/agents', { params }),
      )
    ).agents;
  }

  async setDescription(id: string, description: string): Promise<Agent> {
    return (
      await this.call(
        this.http.patch<{ agent: Agent }>(`/v1/agents/${path(id)}`, {
          description,
        }),
      )
    ).agent;
  }

  unregister(id: string): Promise<{ unregistered: string }> {
    return this.call(
      this.http.delete<{ unregistered: string }>(`/v1/agents/${path(id)}`),
    );
  }

  rotateToken(
    id: string,
  ): Promise<{ rotated: boolean; agent: string; session: string }> {
    return this.call(
      this.http.post<{ rotated: boolean; agent: string; session: string }>(
        `/v1/agents/${path(id)}/token/rotate`,
        {},
      ),
    );
  }

  // A retry of an agent's failed turn now (tier 0b3).
  async retry(id: string): Promise<Agent> {
    return (
      await this.call(
        this.http.post<{ agent: Agent }>(`/v1/agents/${path(id)}/retry`, {}),
      )
    ).agent;
  }

  /*
   * Sets an agent's model and effort (1.4.0): `model` left out keeps the
   * agent's, `effort` '' is none. The answer is the agent as it is once
   * its machine has set it in OpenCode; a refusal carries the reason.
   */
  async setModel(
    id: string,
    change: { model?: string; effort?: string },
  ): Promise<Agent> {
    return (
      await this.call(
        this.http.post<{ agent: Agent }>(
          `/v1/agents/${path(id)}/model`,
          change,
        ),
        MODEL_TIMEOUT_MS,
      )
    ).agent;
  }

  /*
   * The models that OpenCode has on an agent's machine, each with its
   * efforts, and the model and effort the agent's session is set to now:
   * the lists of the model form. The server asks the plugin of that
   * machine, and answers within 10 seconds; a refusal carries the reason.
   */
  models(id: string): Promise<ModelsList> {
    return this.call(
      this.http.get<ModelsList>(`/v1/agents/${path(id)}/models`),
    );
  }

  // The jobs (tier 0f), by name.
  async jobs(): Promise<Job[]> {
    return (await this.call(this.http.get<{ jobs: Job[] }>('/v1/jobs'))).jobs;
  }

  // Sets a job, or replaces the one of that name. (The server may ask the
  // job's machine for the model's efforts first: at most 6 seconds.)
  setJob(name: string, job: JobInput): Promise<JobSet> {
    return this.call(this.http.put<JobSet>(`/v1/jobs/${path(name)}`, job));
  }

  // Changes the given settings of a job; the others stay (1.6.7).
  changeJob(name: string, fields: Partial<JobInput>): Promise<JobSet> {
    return this.call(this.http.patch<JobSet>(`/v1/jobs/${path(name)}`, fields));
  }

  // Deletes a job; its runs' history stays.
  deleteJob(name: string): Promise<{ deleted: string }> {
    return this.call(
      this.http.delete<{ deleted: string }>(`/v1/jobs/${path(name)}`),
    );
  }

  // Starts a run now, with text added to its prompt; refused while one runs.
  async runJob(name: string, text?: string): Promise<Run> {
    return (
      await this.call(
        this.http.post<{ run: Run }>(
          `/v1/jobs/${path(name)}/run`,
          text ? { text } : {},
        ),
      )
    ).run;
  }

  // The runs, newest first: every job's, or one job's.
  async runs(job?: string): Promise<Run[]> {
    const params = job ? new HttpParams().set('job', job) : undefined;
    return (
      await this.call(this.http.get<{ runs: Run[] }>('/v1/runs', { params }))
    ).runs;
  }

  // One run, with the prompt it was sent.
  async run(id: string): Promise<RunDetail> {
    return (
      await this.call(this.http.get<{ run: RunDetail }>(`/v1/runs/${path(id)}`))
    ).run;
  }

  // Ends a run now, with no result (1.6.8); `text`: why. `session_agent`:
  // another agent has its session by now, which goes on.
  cancelRun(
    id: string,
    text?: string,
  ): Promise<{ run: Run; session_agent?: string }> {
    return this.call(
      this.http.post<{ run: Run; session_agent?: string }>(
        `/v1/runs/${path(id)}/cancel`,
        text ? { text } : {},
      ),
    );
  }

  // The batches of runs (1.8.0), newest first; one with a line a run.
  async batches(): Promise<Batch[]> {
    return (await this.call(this.http.get<{ batches: Batch[] }>('/v1/batches')))
      .batches;
  }

  async batch(id: string): Promise<BatchView> {
    return (
      await this.call(
        this.http.get<{ batch: BatchView }>(`/v1/batches/${path(id)}`),
      )
    ).batch;
  }

  async changeBatch(
    id: string,
    change: { at_once?: number | null; usd?: number | null; go_on?: true },
  ): Promise<Batch> {
    return (
      await this.call(
        this.http.patch<{ batch: Batch }>(`/v1/batches/${path(id)}`, change),
      )
    ).batch;
  }

  // What has not started never does; `running`: what works ends too.
  async cancelBatch(
    id: string,
    text: string | undefined,
    running: boolean,
  ): Promise<Batch> {
    return (
      await this.call(
        this.http.post<{ batch: Batch }>(`/v1/batches/${path(id)}/cancel`, {
          ...(text ? { text } : {}),
          ...(running ? { running } : {}),
        }),
      )
    ).batch;
  }

  // Deletes a failed run's kept session.
  deleteRunSession(id: string): Promise<{ deleted: string }> {
    return this.call(
      this.http.delete<{ deleted: string }>(`/v1/runs/${path(id)}/session`),
    );
  }

  // Every lock, or those whose names match a pattern (gpu-*, a,b:*).
  // Every agent's spend and context (tier 0g), filtered by an ID pattern;
  // with `days`, the total over the last so many days.
  costs(match?: string, days?: string): Promise<CostsView> {
    let params = new HttpParams();
    if (match?.trim()) params = params.set('match', match.trim());
    if (days?.trim()) params = params.set('days', days.trim());
    return this.call(this.http.get<CostsView>('/v1/costs', { params }));
  }

  // One agent's spend per day (tier 0g); with `days`, its split and its
  // causes over the last so many days (1.1.0-rc7).
  costDays(agent: string, days?: string): Promise<CostDays> {
    let params = new HttpParams();
    if (days?.trim()) params = params.set('days', days.trim());
    return this.call(
      this.http.get<CostDays>(`/v1/costs/${encodeURIComponent(agent)}`, {
        params,
      }),
    );
  }

  // Who wrote to whom (the Graph tab, 1.4.0); with `days`, in the last so
  // many days.
  graph(days?: string): Promise<GraphView> {
    let params = new HttpParams();
    if (days?.trim()) params = params.set('days', days.trim());
    return this.call(this.http.get<GraphView>('/v1/graph', { params }));
  }

  async locks(match?: string): Promise<Lock[]> {
    const params = match?.trim()
      ? new HttpParams().set('match', match.trim())
      : undefined;
    return (
      await this.call(this.http.get<{ locks: Lock[] }>('/v1/locks', { params }))
    ).locks;
  }

  // The owner frees an agent's hold on a lock (or takes it out of the queue).
  releaseLock(
    name: string,
    agent: string,
  ): Promise<{ released: 'held' | 'queued' }> {
    return this.call(
      this.http.post<{ released: 'held' | 'queued' }>(
        `/v1/locks/${path(name)}/release`,
        { agent },
      ),
    );
  }

  // A page of the history, newest first (see HistoryQuery).
  async history(query: HistoryQuery = {}): Promise<HistoryEntry[]> {
    let params = new HttpParams();
    if (query.match?.trim()) params = params.set('match', query.match.trim());
    if (query.kind) params = params.set('kind', query.kind);
    if (query.before !== undefined)
      params = params.set('before', String(query.before));
    if (query.limit !== undefined)
      params = params.set('limit', String(query.limit));
    return (
      await this.call(
        this.http.get<{ history: HistoryEntry[] }>('/v1/history', { params }),
      )
    ).history;
  }

  // The kinds of entries there are, with how many of each, most first.
  async historyKinds(): Promise<HistoryKind[]> {
    return (
      await this.call(
        this.http.get<{ kinds: HistoryKind[] }>('/v1/history/kinds'),
      )
    ).kinds;
  }

  // The model fallback's table (1.5.0), by model.
  async fallbacks(): Promise<Fallback[]> {
    return (
      await this.call(this.http.get<{ fallbacks: Fallback[] }>('/v1/fallbacks'))
    ).fallbacks;
  }

  // One change of the table; the answer is the table after it.
  async changeFallback(change: FallbackChange): Promise<FallbackChanged> {
    return await this.call(
      this.http.post<FallbackChanged>('/v1/fallbacks', change),
    );
  }

  // The models' windows as they were learned from refusals (1.6.0).
  async windows(): Promise<ModelWindow[]> {
    return (
      await this.call(this.http.get<{ windows: ModelWindow[] }>('/v1/windows'))
    ).windows;
  }

  // Forgets what was learned of a model; the answer is the list after it.
  async clearWindow(model: string): Promise<ModelWindow[]> {
    return (
      await this.call(
        this.http.post<{ windows: ModelWindow[] }>('/v1/windows', {
          model,
          clear: true,
        }),
      )
    ).windows;
  }

  // The links to other servers (1.2.0).
  async links(): Promise<ServerLink[]> {
    return (
      await this.call(this.http.get<{ links: ServerLink[] }>('/v1/links'))
    ).links;
  }

  async hosts(): Promise<Host[]> {
    return (await this.call(this.http.get<{ hosts: Host[] }>('/v1/hosts')))
      .hosts;
  }

  settings(): Promise<SettingsView> {
    return this.call(this.http.get<SettingsView>('/v1/settings'));
  }

  resolved(agent: string): Promise<ResolvedSettings> {
    const params = new HttpParams().set('agent', agent);
    return this.call(
      this.http.get<ResolvedSettings>('/v1/settings', { params }),
    );
  }

  changeSettings(change: SettingsChange): Promise<SettingsView> {
    return this.call(this.http.patch<SettingsView>('/v1/settings', change));
  }

  async pause(id: string): Promise<Agent> {
    return (
      await this.call(
        this.http.post<{ agent: Agent }>(`/v1/agents/${path(id)}/pause`, {}),
      )
    ).agent;
  }

  async resume(id: string): Promise<Agent> {
    return (
      await this.call(
        this.http.post<{ agent: Agent }>(`/v1/agents/${path(id)}/resume`, {}),
      )
    ).agent;
  }

  // Pauses every agent and interrupts every running turn.
  stopAll(): Promise<{ paused: string[]; interrupted: string[] }> {
    return this.call(
      this.http.post<{ paused: string[]; interrupted: string[] }>(
        '/v1/stop-all',
        {},
      ),
    );
  }

  // Resumes the agents that Stop All paused.
  resumeAll(): Promise<{ resumed: string[] }> {
    return this.call(
      this.http.post<{ resumed: string[] }>('/v1/resume-all', {}),
    );
  }

  async wakes(): Promise<Wake[]> {
    return (await this.call(this.http.get<{ wakes: Wake[] }>('/v1/wakes')))
      .wakes;
  }

  async setWake(agent: string, name: string, wake: WakeInput): Promise<Wake> {
    return (
      await this.call(
        this.http.put<{ wake: Wake }>(
          `/v1/agents/${path(agent)}/wakes/${path(name)}`,
          wake,
        ),
      )
    ).wake;
  }

  fireWake(
    agent: string,
    name: string,
  ): Promise<{ fired: string; agent: string }> {
    return this.call(
      this.http.post<{ fired: string; agent: string }>(
        `/v1/agents/${path(agent)}/wakes/${path(name)}/fire`,
        {},
      ),
    );
  }

  cancelWake(agent: string, name: string): Promise<{ cancelled: string }> {
    return this.call(
      this.http.delete<{ cancelled: string }>(
        `/v1/agents/${path(agent)}/wakes/${path(name)}`,
      ),
    );
  }

  // Every message, newest first; from and to: ID patterns of the sender and
  // the recipient (the owner, 2026-11-17); processed: those too.
  async messages(from = '', to = '', processed = true): Promise<Message[]> {
    let params = new HttpParams();
    if (from.trim()) params = params.set('from', from.trim());
    if (to.trim()) params = params.set('to', to.trim());
    // without the processed ones: the server leaves them out
    if (!processed) params = params.set('processed', '0');
    return (
      await this.call(
        this.http.get<{ messages: Message[] }>('/v1/messages', { params }),
      )
    ).messages;
  }

  // Any message whole; the owner's read leaves its state as it was.
  async message(id: string): Promise<FullMessage> {
    return (
      await this.call(
        this.http.get<{ message: FullMessage }>(`/v1/messages/${path(id)}`),
      )
    ).message;
  }

  // Sends a message as the owner.
  send(message: Outgoing): Promise<Sent> {
    return this.call(this.http.post<Sent>('/v1/messages', message));
  }

  // The open items, or with all every item.
  // The owner's inbox: open items, or every one; match: an agent pattern (the
  // item's agent, or the agent an ask was sent to).
  async inbox(all = false, match = ''): Promise<InboxItem[]> {
    let params = new HttpParams();
    if (all) params = params.set('all', '1');
    if (match.trim()) params = params.set('match', match.trim());
    const res = await this.call(
      this.http.get<{ items: InboxItem[]; open?: number }>('/v1/inbox', {
        params,
      }),
    );
    // how much waits for the owner, whatever the filter: the Inbox tab's
    // highlight follows the list (1.1.0-rc2)
    if (typeof res.open === 'number') this.waiting.open.set(res.open);
    return res.items;
  }

  // How much waits for the owner: the Inbox tab's highlight.
  async inboxCount(): Promise<number> {
    const open = (
      await this.call(this.http.get<{ open: number }>('/v1/inbox/count'))
    ).open;
    this.waiting.open.set(open);
    return open;
  }

  // Answers a message to the owner: the answer goes back to its agent.
  async answer(id: string, text: string): Promise<InboxItem> {
    return (
      await this.call(
        this.http.post<{ item: InboxItem }>(`/v1/inbox/${path(id)}/answer`, {
          text,
        }),
      )
    ).item;
  }

  // Answers an ask (a question, a permission or an approval); the first
  // answer counts, a later one is refused (ask_closed).
  async answerAsk(id: string, answer: AskAnswer): Promise<InboxItem> {
    return (
      await this.call(
        this.http.post<{ ask: InboxItem }>(
          `/v1/asks/${path(id)}/answer`,
          answer,
        ),
      )
    ).ask;
  }

  // Close All (the owner, 2026-11-17): the open messages and alerts among
  // the items given (the ones a page shows), of the agents that match; asks
  // stay open. How many closed.
  async closeAll(ids: readonly string[], match = ''): Promise<number> {
    const params = match.trim()
      ? new HttpParams().set('match', match.trim())
      : undefined;
    return (
      await this.call(
        this.http.post<{ closed: number }>(
          '/v1/inbox/close-all',
          { ids },
          { params },
        ),
      )
    ).closed;
  }

  async closeItem(id: string): Promise<InboxItem> {
    return (
      await this.call(
        this.http.post<{ item: InboxItem }>(`/v1/inbox/${path(id)}/close`, {}),
      )
    ).item;
  }
}
