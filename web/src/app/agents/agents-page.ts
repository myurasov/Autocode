/*
 * The Agents page: the agents (optionally filtered by an ID pattern) by
 * machine, with their hosts (links to the Hosts page), their model, spend
 * today and in total, and the context (now / threshold / window, with a bar
 * of the threshold's share under it; tier 0g; links to the Costs page),
 * refreshed every 10 s;
 * the agent a link led to (?agent=) highlighted and scrolled into view, a
 * filter that would hide it cleared, or a line that says it is not there.
 * An agent in the error state (its turns fail) shows its error type and how
 * its retries go. The owner can edit an agent's description (a click on its
 * cell: the owner, 2026-11-17; the rows keep their order meanwhile), pause or
 * resume
 * its injections, retry one in error now, give it a new token or unregister it
 * (the last two ask for a confirmation first), and stop all agents (after a
 * confirmation) or resume the ones Stop All paused; each action's result shows
 * in the toolbar. The table sorts by a click on a heading, within each
 * machine, by Last Active (newest first) by default (the owner, 2026-11-17).
 * A click on an agent's Model cell (1.4.0, then by a Model... button; the
 * owner, 2026-12-05: "make it possible to changer
 * model/effort of the agent from web ui, cli and plugin with admin token")
 * opens a small form under the agent's row, with its model and effort: Set
 * sends them, the row shows the new ones, and a refusal's words show in the
 * form, which stays open. The row's last button, Settings (the owner,
 * 2026-12-12), shows under the row the settings as the agent gets them and
 * where each value comes from (settings/resolved.ts).
 */

import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  type Agent,
  type AgentError,
  Api,
  ApiError,
  errorText,
  type ListedModel,
} from '../api';
import { AgentId, Breaks, IdParts, TimeText } from '../breaks';
import {
  contextBar,
  contextParts,
  contextTitle,
  dotClass,
  localTime,
  spendParts,
} from '../format';
import { HostLink, highlightParam, scrollToHighlight } from '../links';
import { FoldRow, Folds } from '../fold';
import { contains } from '../filter';
import { Latest } from '../latest';
import { awayTip, ModelText, modelTip, priceText, shown } from '../model';
import { MoreRow, Paged, paged } from '../more';
import { ResolvedTable } from '../settings/resolved';
import { SortHead, Sorting } from '../sort';
import { Updated } from '../updated';

export const REFRESH_MS = 10_000;

// How long after the last key the typed filter applies.
export const FILTER_DELAY_MS = 1000;

// Who paused an agent, for its status's tooltip ('' when it is not paused):
// the owner, Stop All, or its daily cost cap (tier 0e).
export function pausedText(agent: Agent): string {
  if (!agent.paused) return '';
  if (agent.paused === 'stop-all') return 'Paused by Stop All';
  if (agent.paused === 'cap') return 'Paused by its daily cost cap';
  return 'Paused by the owner';
}

// An agent's status as its row says it (1.6.1; the owner, 2026-12-19: "ok,
// for now impl busy, 1, 3"): a pause does not stop a turn, so a paused
// agent whose turn still runs says so. Every other status is its word.
export function statusText(agent: Agent): string {
  return agent.status === 'paused' && agent.busy
    ? 'paused (a turn runs)'
    : agent.status;
}

// A wait as people say it: "40s", "2m 30s", "1h 5m" (rounded up to seconds).
function waitText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
  const m = Math.floor((s % 3600) / 60);
  return `${Math.floor(s / 3600)}h${m ? ` ${m}m` : ''}`;
}

/*
 * How an agent's retries go, at a time (the page's last load): the next one
 * and when it comes, one under way, a failure that is not retried, or retries
 * that ran out (agent.retry_attempts); '' when it is not in the error state.
 */
export function retryState(agent: Agent, now: number): string {
  const error = agent.error;
  if (!error) return '';
  // Phase 2: a blocked reply's steps say so; 1.6.0: so do those of a
  // context that is too long for its model
  const why = error.overflow ? 'too long' : 'blocked';
  if (error.next_retry) {
    const wait = Date.parse(error.next_retry) - now;
    if (error.recovery === 'compact')
      return wait > 0
        ? `${why}: compaction in ${waitText(wait)}, then a retry`
        : `${why}: compacting`;
    const retry =
      wait > 0
        ? `retry ${error.retries + 1} in ${waitText(wait)}`
        : 'retrying now';
    return error.recovery === 'retry' ? `${why}: ${retry}` : retry;
  }
  // the compaction of a context that is too long runs: its retry follows
  if (error.overflow && error.recovery === 'retry')
    return 'too long: compacting';
  if (agent.status === 'working') return 'retrying now';
  return error.retryable ? 'retries ran out' : 'not retried';
}

// An error state's times in full, for its tooltip.
export function errorTimes(error: AgentError): string {
  const sent = `${error.retries} ${error.retries === 1 ? 'retry' : 'retries'}`;
  return (
    `Failing since ${localTime(error.since)}; ` +
    `last failure ${localTime(error.at)}; ${sent} sent` +
    (error.next_retry ? `; next retry ${localTime(error.next_retry)}` : '')
  );
}

// Whether a filter shows an ID: IDs with * wildcards, separated by commas.
export function matchesPattern(pattern: string, id: string): boolean {
  return pattern
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      const parts = part
        .split('*')
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
      return new RegExp(`^${parts.join('.*')}$`).test(id);
    });
}

// "1 agent", "2 agents".
function count(n: number, thing: string): string {
  return `${n} ${thing}${n === 1 ? '' : 's'}`;
}

// An entry of the model form's list of models.
interface ModelOption {
  // provider/model; '' for "Choose a model"
  id: string;
  label: string;
  // OpenCode calls the model deprecated
  deprecated?: boolean;
}

@Component({
  selector: 'app-agents-page',
  imports: [
    AgentId,
    Breaks,
    FoldRow,
    HostLink,
    IdParts,
    ModelText,
    MoreRow,
    ResolvedTable,
    RouterLink,
    SortHead,
    TimeText,
    Updated,
  ],
  templateUrl: './agents-page.html',
})
export class AgentsPage {
  private readonly api = inject(Api);

  protected readonly agents = signal<Agent[]>([]);
  // by a heading, within each machine; Last Active, newest first, by default
  // (the owner, 2026-11-17)
  protected readonly sorting = new Sorting<Agent>('agents', {
    columns: {
      id: { text: (a) => a.id },
      desc: { text: (a) => a.description },
      status: { text: (a) => a.status },
      // by what the cell shows: provider/model@effort
      model: { text: (a) => shown(a.model, a.effort) },
      spend: { number: (a) => a.cost?.today_usd },
      context: { number: (a) => a.cost?.context },
      host: { text: (a) => a.host },
      folder: { text: (a) => a.directory },
      session: { text: (a) => a.session },
      registered: { time: (a) => a.registered_at },
      active: { time: (a) => a.last_active },
    },
    by: 'active',
  });
  /*
   * The rows' order while a description is edited, or the model form is
   * open: the one they had when that began, so a refresh that would move
   * the row (it worked since) does not take the focus out of its field (the
   * review before 1.0.0). Another heading clicked sorts again.
   */
  private readonly held = signal<{
    key: string;
    dir: string;
    ids: string[];
  } | null>(null);
  private readonly ordered = computed(() => {
    const sorted = this.sorting.sort(this.agents());
    const held = this.held();
    if (
      !held ||
      held.key !== this.sorting.key() ||
      held.dir !== this.sorting.dir()
    )
      return sorted;
    const place = new Map(held.ids.map((id, i) => [id, i]));
    // agents that came since go last, in the table's order
    const at = (a: Agent) => place.get(a.id) ?? held.ids.length;
    return [...sorted].sort((a, b) => at(a) - at(b));
  });
  // The agents by machine: machines in alphabetical order, agents in the
  // table's order within each.
  protected readonly machines = computed(() => {
    const by = new Map<string, Agent[]>();
    for (const a of this.ordered()) {
      const machine = a.machine ?? '';
      by.set(machine, [...(by.get(machine) ?? []), a]);
    }
    return [...by]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([machine, agents]) => ({ machine, agents }));
  });
  protected readonly loaded = signal(false);
  // Why the list did not load.
  protected readonly error = signal('');
  // How the last action went, shown in the toolbar.
  protected readonly notice = signal('');
  protected readonly failed = signal('');
  protected readonly updatedAt = signal<number | null>(null);
  protected readonly busy = signal(false);

  // The filter as typed, and the one the table shows (applied with Enter or
  // Refresh).
  protected readonly pattern = signal('');
  protected readonly applied = signal('');

  protected readonly editing = signal<string | null>(null);
  protected readonly draft = signal('');
  /*
   * The model form (1.4.0): the agent whose form is open (one at a time), what
   * is chosen or typed in it, and why the last Set was refused.
   */
  protected readonly modelFor = signal<string | null>(null);
  /*
   * The agent whose settings, as it gets them, show under its row (the
   * owner, 2026-12-12: "move resolve per agent to be a button in agents
   * tab"): one agent's at a time. They are read again with each refresh of
   * the list, which `reads` counts.
   */
  protected readonly settingsFor = signal<string | null>(null);
  protected readonly reads = signal(0);
  protected readonly modelDraft = signal('');
  protected readonly effortDraft = signal('');
  protected readonly modelError = signal('');
  /*
   * The model and the effort as lists (the owner, 2026-12-06: "i want
   * model selector to be dropdown list that has all models configured on
   * oc on the machine where an agent lives, effort to be the list of
   * configyured efforts for this model"). Which models there are only the
   * agent's machine knows, so the form asks for them each time it opens:
   * `reading` until the answer is there, then `listed` (the two lists), or
   * `typed` when the list could not be had (an older plugin there, no
   * answer): the two typed fields of 1.4.0 stand in, with the reason,
   * since the change itself may still work. `unable` when the change
   * would be refused for the same reason (the agent's host is not
   * connected, its session was deleted): no fields, only why (the owner,
   * 2026-12-06: "on [an agent] model selector is not
   * drop down list for some reason"; that agent was offline).
   */
  protected readonly modelMode = signal<
    'reading' | 'listed' | 'typed' | 'unable'
  >('reading');
  protected readonly modelList = signal<ListedModel[]>([]);
  // Why the list could not be had.
  protected readonly modelWhy = signal('');
  /*
   * The entry before the providers': the session's model when OpenCode's
   * list lacks it (it stays to go back to), or "Choose a model" when
   * neither OpenCode nor the page knows one.
   */
  protected readonly modelLone = signal<ModelOption | null>(null);
  // Which opening of the form a list is for: one that comes after its form
  // went (closed, another agent's opened) is for nobody.
  private modelAsk = 0;
  /*
   * The listed models by provider (the first part of an ID), each with
   * OpenCode's name of it unless that says what the ID does; then its
   * price where OpenCode has one, and "deprecated" where OpenCode calls
   * it so (the owner, 2026-12-06: "in dropdown list mark deprecated
   * models if you can; also display the price if u can too").
   */
  protected readonly modelGroups = computed(() => {
    const groups = new Map<string, ModelOption[]>();
    for (const m of this.modelList()) {
      const cut = m.id.indexOf('/');
      const provider = m.id.slice(0, cut);
      const named =
        m.name && m.name.toLowerCase() !== m.id.slice(cut + 1).toLowerCase();
      const deprecated = m.status === 'deprecated';
      const group = groups.get(provider) ?? [];
      group.push({
        id: m.id,
        label: [
          named ? `${m.id} (${m.name})` : m.id,
          m.price ? priceText(m.price) : '',
          deprecated ? 'deprecated' : '',
        ]
          .filter(Boolean)
          .join(' · '),
        deprecated,
      });
      groups.set(provider, group);
    }
    return [...groups].map(([provider, models]) => ({ provider, models }));
  });
  // The Model list's tooltip: what stands after a model in it.
  protected readonly priceHint =
    "A model's price is OpenCode's, in dollars per million tokens: " +
    'input/output';
  // The chosen model's efforts; "(default)", no effort, stands before
  // them (not "none": a model may have an effort of that name).
  protected readonly effortOptions = computed(
    () =>
      this.modelList().find((m) => m.id === this.modelDraft())?.efforts ?? [],
  );
  // The typed Model field's suggestions: the models the page already has,
  // each once.
  protected readonly modelOptions = computed(() =>
    [
      ...new Set(
        this.agents()
          .map((a) => a.model)
          .filter((m): m is string => !!m),
      ),
    ].sort(),
  );
  // the model cell's tooltip: its name, and which model answered
  protected readonly modelTip = modelTip;
  protected readonly shown = shown;
  protected readonly pausedText = pausedText;
  protected readonly statusText = statusText;
  protected readonly dotClass = dotClass;
  protected readonly spendParts = spendParts;
  protected readonly contextBar = contextBar;
  protected readonly contextParts = contextParts;
  protected readonly contextTitle = contextTitle;
  protected readonly errorTimes = errorTimes;

  // The agent a link led to, and the filter the list on show was loaded with.
  protected readonly target = highlightParam('agent');
  // folded groups and at most 25 rows a group (the owner, 2026-11-09)
  protected readonly folds = new Folds('agents');
  protected readonly paging = new Paged();
  protected groupRows(group: string, rows: Agent[]) {
    if (this.folds.folded(group)) return { rows: [], left: 0 };
    return paged(rows, this.paging.count(group), (a) => a.id === this.target());
  }
  /*
   * The unregistered agents too (the owner, 2026-11-08): off by default; a
   * link that asks for them (?unregistered=1, from the Costs tab) turns it
   * on.
   */
  private readonly goneParam = highlightParam('unregistered');
  protected readonly showGone = signal(false);
  private readonly listedFor = signal<string | null>(null);
  // The agent a link led to when the list (for this filter) does not have it.
  protected readonly missing = computed(() => {
    const id = this.target();
    const applied = this.applied();
    if (!id || this.listedFor() !== applied) return null;
    if (this.agents().some((a) => a.id === id)) return null;
    return applied && !matchesPattern(contains(applied), id) ? null : id;
  });

  private inFlight = 0;
  // an older answer never takes a newer one's place
  private readonly latest = new Latest();
  private typing?: ReturnType<typeof setTimeout>;

  constructor() {
    // a link that asks for the gone agents: at once, then as the address goes
    if (this.goneParam() === '1') this.showGone.set(true);
    effect(() => {
      if (this.goneParam() === '1') untracked(() => this.setShowGone(true));
    });
    void this.refresh();
    // A tick is skipped while the last refresh is still out.
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
    });
    scrollToHighlight(
      this.target,
      (id) => this.agents().some((a) => a.id === id),
      'data-agent',
    );
    // A link into a folded group opens it.
    effect(() => {
      const id = this.target();
      const row = id ? this.agents().find((a) => a.id === id) : undefined;
      if (row) untracked(() => this.folds.open(row.machine ?? ''));
    });
    // A filter that would hide the agent a link leads to goes.
    effect(() => {
      const id = this.target();
      untracked(() => {
        const applied = this.applied();
        if (id && applied && !matchesPattern(contains(applied), id))
          this.clearFilter();
      });
    });
  }

  protected setShowGone(on: boolean): void {
    if (on === this.showGone()) return;
    this.showGone.set(on);
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    const match = this.applied();
    const gone = this.showGone();
    // the filter's own answer, and not one older than the list on show
    const sent = this.latest.next();
    const mine = () =>
      match === this.applied() &&
      gone === this.showGone() &&
      this.latest.take(sent);
    this.inFlight++;
    try {
      // what was typed matches anywhere (the owner, 2026-11-17)
      const agents = await this.api.agents(contains(match), gone);
      if (!mine()) return;
      this.agents.set(agents);
      // an agent that is gone takes its model form with it
      const open = this.modelFor();
      if (open && !agents.some((a) => a.id === open && a.registered !== false))
        this.closeModel();
      // and its settings
      const settings = this.settingsFor();
      if (
        settings &&
        !agents.some((a) => a.id === settings && a.registered !== false)
      )
        this.settingsFor.set(null);
      this.reads.update((n) => n + 1);
      this.listedFor.set(match);
      this.error.set('');
      this.updatedAt.set(Date.now());
    } catch (err) {
      if (mine()) this.error.set(errorText(err));
    } finally {
      this.inFlight--;
      this.loaded.set(true);
    }
  }

  // The filter as typed applies a second after the last key.
  protected typed(value: string): void {
    this.pattern.set(value);
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.applyFilter(), FILTER_DELAY_MS);
  }

  protected applyFilter(): void {
    clearTimeout(this.typing);
    this.applied.set(this.pattern().trim());
    this.notice.set('');
    this.failed.set('');
    void this.refresh();
  }

  protected clearFilter(): void {
    this.pattern.set('');
    this.applyFilter();
  }

  // A click (or Enter) on a description's cell edits it (the owner,
  // 2026-11-17); a click inside the field while it edits does nothing more.
  protected startEdit(agent: Agent, event?: Event): void {
    if (agent.registered === false || this.editing() === agent.id) return;
    event?.preventDefault();
    // the rows stay where they are until the edit ends
    this.hold();
    this.editing.set(agent.id);
    this.draft.set(agent.description);
    setTimeout(() => {
      const field = document.querySelector<HTMLInputElement>(
        `tr[data-agent="${CSS.escape(agent.id)}"] td.desc input`,
      );
      field?.focus();
      field?.select();
    });
  }

  // The rows keep the order they have now (see `held`).
  private hold(): void {
    this.held.set({
      key: this.sorting.key(),
      dir: this.sorting.dir(),
      ids: this.ordered().map((a) => a.id),
    });
  }

  // The table's order again, once nothing is typed into a row any more.
  private release(): void {
    if (this.editing() === null && this.modelFor() === null)
      this.held.set(null);
  }

  // The edit ends: the table's order again, and the focus back on the cell,
  // so the keyboard goes on from there.
  private endEdit(): void {
    const id = this.editing();
    this.editing.set(null);
    this.release();
    if (!id) return;
    setTimeout(() => {
      document
        .querySelector<HTMLElement>(
          `tr[data-agent="${CSS.escape(id)}"] td.desc`,
        )
        ?.focus();
    });
  }

  protected cancelEdit(): void {
    this.endEdit();
  }

  protected async saveDescription(agent: Agent): Promise<void> {
    await this.act(async () => {
      const changed = await this.api.setDescription(agent.id, this.draft());
      this.agents.update((list) =>
        list.map((a) => (a.id === changed.id ? changed : a)),
      );
      this.endEdit();
      return `Saved the description of ${agent.id}.`;
    });
  }

  protected async rotate(agent: Agent): Promise<void> {
    const ok = confirm(
      `Give ${agent.id} a new token?\n\n` +
        "The plugin hands the new token to the agent's session; " +
        'the old token stops working at once.',
    );
    if (!ok) return;
    await this.act(async () => {
      await this.api.rotateToken(agent.id);
      return `${agent.id} has a new token.`;
    });
  }

  protected async unregister(agent: Agent): Promise<void> {
    const ok = confirm(
      `Unregister ${agent.id}?\n\n` +
        'Its session keeps running, without the agent ID.',
    );
    if (!ok) return;
    await this.act(async () => {
      await this.api.unregister(agent.id);
      this.agents.update((list) => list.filter((a) => a.id !== agent.id));
      if (this.editing() === agent.id) this.endEdit();
      if (this.modelFor() === agent.id) this.closeModel();
      if (this.settingsFor() === agent.id) this.settingsFor.set(null);
      return `Unregistered ${agent.id}.`;
    });
  }

  // The agent's Settings button: its settings open under its row, or close.
  protected toggleSettings(agent: Agent): void {
    this.settingsFor.update((id) => (id === agent.id ? null : agent.id));
  }

  protected closeSettings(agent: Agent): void {
    if (this.settingsFor() === agent.id) this.settingsFor.set(null);
  }

  protected async pause(agent: Agent): Promise<void> {
    const done = await this.act(async () => {
      await this.api.pause(agent.id);
      return `Paused ${agent.id}.`;
    });
    if (done) await this.refresh();
  }

  protected async resume(agent: Agent): Promise<void> {
    const done = await this.act(async () => {
      await this.api.resume(agent.id);
      return `Resumed ${agent.id}.`;
    });
    if (done) await this.refresh();
  }

  // A retry of an agent's failed turn now.
  protected async retry(agent: Agent): Promise<void> {
    const done = await this.act(async () => {
      await this.api.retry(agent.id);
      return `Retrying ${agent.id}.`;
    });
    if (done) await this.refresh();
  }

  /*
   * A Model cell's tooltip: the model's name and which model answered,
   * and under them what a click on the cell does (not for an agent that
   * is gone).
   */
  protected modelTitle(agent: Agent): string | null {
    const tip = modelTip(
      agent.model_name,
      agent.answered_model,
      agent.requested_model,
    );
    // while the model fallback has it on a substitute (1.5.0)
    const away = awayTip(agent.home_model, agent.home_effort, agent.away_since);
    if (agent.registered === false)
      return [tip, away].filter(Boolean).join('\n') || null;
    return [tip, away, 'Click to set the model and effort']
      .filter(Boolean)
      .join('\n');
  }

  /*
   * A click (or Enter) on an agent's Model cell opens the model form,
   * or closes it (the owner, 2026-12-06: "i want model selection to
   * appear on click on model cell on agents tab"), as a click on a
   * description edits it. Not for an agent that is gone, and not while
   * Set waits for the server: a refusal is written into the form.
   */
  protected clickModel(agent: Agent, event?: Event): void {
    if (agent.registered === false || this.busy()) return;
    event?.preventDefault();
    this.toggleModel(agent);
  }

  /*
   * Opens the model form under the agent's row and asks the agent's
   * machine for OpenCode's models, or closes the form when it is this
   * agent's that is open. The rows stay where they are meanwhile, as for a
   * description.
   */
  protected toggleModel(agent: Agent): void {
    if (this.modelFor() === agent.id) {
      this.closeModel();
      return;
    }
    this.hold();
    this.modelFor.set(agent.id);
    this.modelDraft.set(agent.model ?? '');
    this.effortDraft.set(agent.effort ?? '');
    this.modelError.set('');
    this.modelMode.set('reading');
    this.modelList.set([]);
    this.modelLone.set(null);
    this.modelWhy.set('');
    void this.readModels(agent, ++this.modelAsk);
  }

  /*
   * The lists of the form: what OpenCode has on the agent's machine. The
   * model chosen is the one the session is set to in OpenCode now (the
   * owner may have switched it there since the agent's last step), else
   * the one the page has. Its effort is chosen when the model offers it:
   * one it does not offer (OpenCode's "default" too) is no effort.
   */
  private async readModels(agent: Agent, ask: number): Promise<void> {
    const mine = () => ask === this.modelAsk && this.modelFor() === agent.id;
    try {
      const list = await this.api.models(agent.id);
      if (!mine()) return;
      const model = list.model ?? agent.model ?? '';
      const effort = (list.model ? list.effort : agent.effort) ?? '';
      const found = list.models.find((m) => m.id === model);
      this.modelList.set(list.models);
      this.modelLone.set(
        found
          ? null
          : model
            ? { id: model, label: `${model} (not in OpenCode's list)` }
            : { id: '', label: 'Choose a model' },
      );
      this.modelDraft.set(model);
      this.effortDraft.set(found?.efforts.includes(effort) ? effort : '');
      this.modelMode.set('listed');
    } catch (err) {
      if (!mine()) return;
      this.modelWhy.set(errorText(err));
      // what refuses the list refuses the change as well: nothing to fill
      const code = err instanceof ApiError ? err.code : '';
      this.modelMode.set(
        code === 'host_offline' || code === 'session_gone' ? 'unable' : 'typed',
      );
    }
    /*
     * The focus goes into the form: to Model, the field to change first,
     * or to Close when the agent cannot be set. Only from where the form
     * was opened (the page itself, the agent's own row) or from the form:
     * not away from what the owner went on to meanwhile (the review of
     * 1.4.4).
     */
    setTimeout(() => {
      if (!mine()) return;
      const at = document.activeElement;
      if (at && at !== document.body && !at.closest('tr.model-form')) {
        // a field that is typed into keeps the focus, the agent's own
        // description too: the next keys would choose a model
        const typing =
          at instanceof HTMLInputElement ||
          at instanceof HTMLTextAreaElement ||
          at instanceof HTMLSelectElement;
        const row = `tr[data-agent="${CSS.escape(agent.id)}"]`;
        if (typing || !at.closest(row)) return;
      }
      const target = document.querySelector<HTMLElement>(
        this.modelMode() === 'unable'
          ? 'tr.model-form button'
          : 'tr.model-form #agent-model',
      );
      target?.focus();
      if (target instanceof HTMLInputElement) target.select();
    });
  }

  // Escape on an agent's Model cell closes its form, as a click does.
  protected escapeModel(agent: Agent): void {
    if (this.modelFor() === agent.id) this.cancelModel();
  }

  // Another model: its efforts; the one chosen stays when it offers it.
  protected chooseModel(id: string): void {
    this.modelDraft.set(id);
    if (!this.effortOptions().includes(this.effortDraft()))
      this.effortDraft.set('');
  }

  /*
   * `inside`: the focus was in the form when what closes it began. Set
   * says it for itself: a browser takes the focus from its button while
   * the button is disabled (the review of 1.4.4).
   */
  protected closeModel(
    inside = !!document.activeElement?.closest('tr.model-form'),
  ): void {
    const id = this.modelFor();
    // the focus was in the form: it goes back to the agent's Model cell,
    // so the keyboard goes on from there (as after a description's edit)
    this.modelFor.set(null);
    this.modelError.set('');
    // a list still on its way is for nobody
    this.modelAsk++;
    this.release();
    if (!id || !inside) return;
    setTimeout(() => {
      document
        .querySelector<HTMLElement>(
          `tr[data-agent="${CSS.escape(id)}"] td.model`,
        )
        ?.focus();
    });
  }

  /*
   * Cancel and Escape: not while Set waits for the server's answer (the
   * review of 1.4.0). A refusal is written into the form: closed before
   * it came, the form took the refusal with it, and nothing said that the
   * change was not made.
   */
  protected cancelModel(): void {
    if (this.busy()) return;
    this.closeModel();
  }

  /*
   * Set: the model and effort as chosen, or as typed. An empty Model
   * leaves the agent's as it is; an empty Effort is none. Not while the
   * lists are read. The server answers once the agent's
   * machine has set it: the row then shows what it runs on now. A refusal
   * (a model the folder does not have, an effort the model does not offer,
   * a host that is not connected) shows in the form, which stays open; a
   * refusal whose form went meanwhile (its agent left the list) shows
   * beside Refresh, like any other action's.
   */
  protected async setModel(agent: Agent): Promise<void> {
    if (this.busy() || this.modelMode() === 'reading') return;
    const model = this.modelDraft().trim();
    const effort = this.effortDraft().trim();
    // no model chosen in the list: nothing to set
    if (this.modelMode() === 'listed' && !model) return;
    const inside = !!document.activeElement?.closest('tr.model-form');
    this.busy.set(true);
    this.notice.set('');
    this.failed.set('');
    this.modelError.set('');
    try {
      const changed = await this.api.setModel(agent.id, {
        ...(model ? { model } : {}),
        effort,
      });
      this.agents.update((list) =>
        list.map((a) => (a.id === changed.id ? { ...a, ...changed } : a)),
      );
      // not when the owner went on to something else while Set waited
      const at = document.activeElement;
      this.closeModel(
        inside &&
          (!at || at === document.body || !!at.closest('tr.model-form')),
      );
      this.notice.set(
        `Set the model of ${agent.id} to ` +
          `${shown(changed.model, changed.effort)}.`,
      );
    } catch (err) {
      if (this.modelFor() === agent.id) this.modelError.set(errorText(err));
      else this.failed.set(errorText(err));
    } finally {
      this.busy.set(false);
    }
  }

  // How an agent's retries go, as of the list's last load.
  protected retryText(agent: Agent): string {
    return retryState(agent, this.updatedAt() ?? Date.now());
  }

  protected async stopAll(): Promise<void> {
    const ok = confirm(
      'Stop all agents?\n\n' +
        'Every agent is paused (nothing is typed into its session) and ' +
        'every running turn is interrupted. Resume All resumes them.',
    );
    if (!ok) return;
    const done = await this.act(async () => {
      const { paused, interrupted } = await this.api.stopAll();
      return (
        `Stop All paused ${count(paused.length, 'agent')} and ` +
        `interrupted ${count(interrupted.length, 'session')}.`
      );
    });
    if (done) await this.refresh();
  }

  protected async resumeAll(): Promise<void> {
    const done = await this.act(async () => {
      const { resumed } = await this.api.resumeAll();
      return resumed.length
        ? `Resumed ${count(resumed.length, 'agent')}.`
        : 'No agent was paused by Stop All.';
    });
    if (done) await this.refresh();
  }

  // Runs an action and shows how it went; true when it worked.
  private async act(work: () => Promise<string>): Promise<boolean> {
    this.busy.set(true);
    this.notice.set('');
    this.failed.set('');
    try {
      this.notice.set(await work());
      return true;
    } catch (err) {
      this.failed.set(errorText(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
