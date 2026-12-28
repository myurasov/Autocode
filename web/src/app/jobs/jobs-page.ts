/*
 * The Jobs page (tier 0f): the jobs, each a fresh agent run on a host (an
 * OpenCode folder of a machine) with a model and a prompt, on its trigger or
 * when started: where it runs, its model, trigger, next run, where its result
 * goes and its last run (a link to that run's row). The owner starts a run
 * now (with text added to its prompt), edits a job in the Set a Job form or
 * deletes it (after a confirmation).
 *
 * A job's runs are a sub-row of its row (1.4.0; the owner, 2026-12-05: "make
 * job runs appear as expanding sub-row on each job row, similar to task
 * expansion on [another project's] web ui", "for each job and run show its
 * prompt"): a click on a job's row opens a row under it with the job's prompt
 * and its runs, newest first (who started each, its state, times, cost, result
 * and reason; a failed run's kept session can be deleted); a click on a run's
 * row opens that run the same way: the prompt it was sent, its whole result.
 * One job and one run are open at a time; which job is kept in the browser.
 * The runs of jobs that were deleted since have a row of their own at the
 * table's end. Refreshed every 10 s (one refresh at a time); each action's
 * result in the toolbar. Both tables sort by a click on a heading: the jobs by
 * Name, the runs by Started, newest first, by default (the owner, 2026-11-17).
 */

import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { REFRESH_MS } from '../agents/agents-page';
import {
  Api,
  errorText,
  type Host,
  type Job,
  type JobInput,
  type Run,
  type RunDetail,
} from '../api';
import { AgentId, Breaks, IdParts, TimeText } from '../breaks';
import { folded, localTime } from '../format';
import { AgentLink, highlightParam, scrollToHighlight } from '../links';
import { leftText } from '../locks/locks-page';
import { TRIGGER_HINT } from '../wakes/wakes-page';
import { ModelText, shown } from '../model';
import { BatchesPanel } from './batches-panel';
import { MoreRow, Paged, paged } from '../more';
import { SortHead, Sorting } from '../sort';
import { Updated } from '../updated';

// A run's state as the page says it: Starting, Running, Succeeded...
export function stateText(state: string): string {
  return state ? state[0]!.toUpperCase() + state.slice(1) : state;
}

// A run that has not ended: what it was sent and its result may still come.
function working(run: { state: string }): boolean {
  return run.state === 'starting' || run.state === 'running';
}

// A cost in dollars, to the cent.
export function costText(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

// A run cap as typed: dollars (a $ before is fine), or off.
function capOf(text: string): number | 'off' {
  const cap = text.trim().replace(/^\$/, '');
  if (!cap || cap.toLowerCase() === 'off') return 'off';
  const usd = Number(cap);
  // Not a number: as typed, for the server to say what it takes.
  return Number.isFinite(usd) ? usd : (cap as unknown as number);
}

/*
 * Runs at a Time as typed (1.6.0): a number, or nothing for the one of
 * every job. Not a number: as typed, for the server to say what it takes.
 */
function runsOf(text: string): number {
  const typed = text.trim();
  if (!typed) return 1;
  const n = Number(typed);
  return Number.isFinite(n) ? n : (typed as unknown as number);
}

// What the form has other than the job it was opened with (1.6.7): what the
// owner changed. An emptied field goes as an empty text.
function changedOf(was: Job, now: Required<JobInput>): Partial<JobInput> {
  const before: Required<JobInput> = {
    host: was.host,
    description: (was.description ?? '').trim(),
    model: was.model,
    variant: was.variant ?? '',
    agent: was.agent ?? '',
    prompt: was.prompt,
    trigger: was.trigger,
    to: was.to,
    timeout: was.timeout,
    run_usd: was.run_usd,
    delete_session: was.delete_session,
    max_runs: was.max_runs ?? 1,
  };
  return Object.fromEntries(
    Object.entries(now).filter(
      ([key, value]) => value !== before[key as keyof JobInput],
    ),
  );
}

// A new job as it is sent: what is left empty has its default there, and
// one run at a time is what a job has without the field (1.6.0).
function newJob(all: Required<JobInput>): JobInput {
  const { description, variant, agent, max_runs, ...job } = all;
  return {
    ...job,
    ...(description ? { description } : {}),
    ...(variant ? { variant } : {}),
    ...(agent ? { agent } : {}),
    ...(max_runs === 1 ? {} : { max_runs }),
  };
}

// Who started a run, when not an agent: the owner, a schedule or an ask.
const STARTERS = ['owner', 'schedule', 'ask'];

// The row of the runs whose job was deleted: no job has this name (a name
// has letters, digits, "-", "_", "." and ":").
export const DELETED = '#deleted';

// Where the open job is kept in the browser.
export const OPEN_KEY = 'autocode.jobs.open';

// A click on what acts by itself (a button, a link, a field) is not a
// click on the row.
function onControl(event: Event): boolean {
  const at = event.target as Element | null;
  return !!at?.closest?.('button, a, input, textarea, select, label');
}

function stored(): string {
  try {
    return localStorage.getItem(OPEN_KEY) ?? '';
  } catch {
    // storage off: nothing open
    return '';
  }
}

function store(job: string): void {
  try {
    if (job) localStorage.setItem(OPEN_KEY, job);
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // storage full or off: kept for this page only
  }
}

@Component({
  selector: 'app-jobs-page',
  imports: [
    AgentId,
    AgentLink,
    BatchesPanel,
    Breaks,
    IdParts,
    ModelText,
    MoreRow,
    NgTemplateOutlet,
    RouterLink,
    SortHead,
    TimeText,
    Updated,
  ],
  templateUrl: './jobs-page.html',
})
export class JobsPage {
  private readonly api = inject(Api);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly jobs = signal<Job[]>([]);
  // the newest runs of every job (the server's list: 500 at most)
  protected readonly runs = signal<Run[]>([]);
  // every run of the job that is open
  protected readonly jobRuns = signal<Run[]>([]);
  // The job whose sub-row is open: its name, DELETED, or '' for none.
  protected readonly open = signal(stored());
  // The run that is open in it, and that run as the server gives it alone
  // (with its prompt); why it could not be read.
  protected readonly openRun = signal('');
  protected readonly detail = signal<RunDetail | null>(null);
  protected readonly detailError = signal('');
  protected readonly DELETED = DELETED;
  // at most 25 rows each, then "..."; a run a link points at always shows
  // (the owner, 2026-11-09)
  protected readonly paging = new Paged();
  // by a heading (the owner, 2026-11-17): jobs by Name (they have no date),
  // runs by Started, newest first; a time to come starts soonest first
  protected readonly jobSorting = new Sorting<Job>('jobs', {
    columns: {
      name: { text: (j) => j.name },
      where: { text: (j) => `${j.machine ?? j.host} ${j.directory ?? ''}` },
      // by what the cells show, as on the Agents tab
      model: { text: (j) => shown(j.model, j.variant) },
      trigger: { text: (j) => j.trigger },
      next: { time: (j) => j.next, first: 'asc' },
      to: { text: (j) => j.to },
      last: { time: (j) => j.last_run?.started },
      today: { number: (j) => j.cost_today },
      by: { text: (j) => j.created_by ?? 'owner' },
    },
    by: 'name',
  });
  protected readonly runSorting = new Sorting<Run>('runs', {
    columns: {
      run: { text: (r) => r.id },
      by: { text: (r) => r.by },
      model: { text: (r) => shown(r.model, r.variant) },
      state: { text: (r) => stateText(r.state) },
      started: { time: (r) => r.started },
      ended: { time: (r) => r.ended },
      cost: { number: (r) => r.cost },
    },
    by: 'started',
  });
  protected readonly jobPage = computed(() =>
    paged(
      this.jobSorting.sort(this.jobs()),
      this.paging.count('jobs'),
      (j) => j.name === this.jobTarget(),
    ),
  );
  // The runs whose job is gone: a row of their own, when there are any.
  protected readonly orphans = computed(() => {
    const names = new Set(this.jobs().map((j) => j.name));
    return this.runs().filter((r) => !names.has(r.job));
  });
  // The runs of the open sub-row.
  protected readonly shownRuns = computed(() =>
    this.open() === DELETED ? this.orphans() : this.jobRuns(),
  );
  protected readonly runPage = computed(() =>
    paged(
      this.runSorting.sort(this.shownRuns()),
      this.paging.count('runs'),
      (r) => r.id === this.target() || r.id === this.openRun(),
    ),
  );
  protected readonly hosts = signal<Host[]>([]);
  protected readonly loaded = signal(false);
  // Why the lists did not load.
  protected readonly error = signal('');
  // How the last action went, shown in the toolbar.
  protected readonly notice = signal('');
  protected readonly failed = signal('');
  protected readonly updatedAt = signal<number | null>(null);
  protected readonly busy = signal(false);
  // The run a link led to (?run=): highlighted, and scrolled into view.
  protected readonly target = highlightParam('run');
  // a job a link points at (the Costs tab's job rows: the owner, 2026-11-09)
  protected readonly jobTarget = highlightParam('job');

  // The Set a Job form, and how its last try went.
  protected readonly form = {
    open: signal(false),
    name: signal(''),
    description: signal(''),
    host: signal(''),
    model: signal(''),
    variant: signal(''),
    agent: signal(''),
    prompt: signal(''),
    trigger: signal(''),
    to: signal('owner'),
    timeout: signal('1h'),
    runUsd: signal('off'),
    maxRuns: signal('1'),
    deleteSession: signal(true),
  };
  // The job that Edit put into the form, as it was then: what differs from
  // it is what the owner changed (1.6.7).
  private readonly edited = signal<Job | null>(null);
  protected readonly editing = computed(
    () => this.edited()?.name === this.form.name().trim(),
  );
  protected readonly setting = signal(false);
  protected readonly set = signal('');
  protected readonly setError = signal('');
  protected readonly triggerHint = TRIGGER_HINT.replace(', idle 30m', '');

  /*
   * The form's hosts: the online ones, by machine and folder; and the host a
   * job being edited has, when it is offline (or gone).
   */
  protected readonly hostOptions = computed(() => {
    const label = (h: Host) => `${h.machine} — ${h.directory}`;
    const options = this.hosts()
      .filter((h) => h.online)
      .map((h) => ({ id: h.id, label: label(h) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const chosen = this.form.host();
    if (chosen && !options.some((o) => o.id === chosen)) {
      const known = this.hosts().find((h) => h.id === chosen);
      options.push({
        id: chosen,
        label: known ? `${label(known)} (offline)` : chosen,
      });
    }
    return options;
  });

  protected readonly stateText = stateText;
  protected readonly costText = costText;
  private inFlight = 0;

  constructor() {
    void this.refresh();
    // A tick is skipped while the last refresh is still out.
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
    scrollToHighlight(
      this.jobTarget,
      (name) => this.jobs().some((j) => j.name === name),
      'data-job',
    );
    scrollToHighlight(
      this.target,
      (id) => this.shownRuns().some((r) => r.id === id),
      'data-run',
    );
    // A link to a job opens its sub-row; a link to a run opens its job's
    // (the deleted jobs' row for a run whose job is gone) and the run.
    // Each link leads once: what the owner closes or opens after it stays
    // so at the next refresh.
    let ledJob: string | null = null;
    effect(() => {
      const name = this.jobTarget();
      if (!name) ledJob = null;
      if (!name || name === ledJob) return;
      if (!this.jobs().some((j) => j.name === name)) return;
      ledJob = name;
      untracked(() => this.show(name));
    });
    let led: string | null = null;
    effect(() => {
      const id = this.target();
      if (!id) led = null;
      if (!id || id === led) return;
      const run = this.runs().find((r) => r.id === id);
      if (!run || !this.loaded()) return;
      led = id;
      untracked(() => {
        const names = new Set(this.jobs().map((j) => j.name));
        this.show(names.has(run.job) ? run.job : DELETED);
        this.showRun(id);
      });
    });
  }

  protected async refresh(): Promise<void> {
    const job = this.open();
    const own = job && job !== DELETED;
    this.inFlight++;
    try {
      const [jobs, runs, hosts, mine] = await Promise.all([
        this.api.jobs(),
        this.api.runs(),
        this.api.hosts(),
        own ? this.api.runs(job) : Promise.resolve<Run[]>([]),
      ]);
      this.jobs.set(jobs);
      this.runs.set(runs);
      this.hosts.set(hosts);
      // another job was opened meanwhile: its own load brings its runs
      if (job === this.open()) this.jobRuns.set(mine);
      // a job that is gone, or the deleted jobs' row with nothing in it:
      // nothing is open
      const there =
        this.open() === DELETED
          ? this.orphans().length > 0
          : jobs.some((j) => j.name === this.open());
      if (this.open() && !there) this.close();
      // the open run still works: what it was sent and its result may have
      // come since it was opened
      const shown = this.detail();
      if (shown && shown.id === this.openRun() && working(shown))
        void this.loadRun(shown.id);
      this.error.set('');
      this.updatedAt.set(Date.now());
    } catch (err) {
      this.error.set(errorText(err));
    } finally {
      this.inFlight--;
      this.loaded.set(true);
    }
  }

  protected isOpen(job: string): boolean {
    return this.open() === job;
  }

  // A click on a job's row opens its sub-row, the next closes it; not a
  // click on a button, a link or a field in it, nor one that ends a
  // selection.
  protected rowClick(event: Event, job: string): void {
    if (onControl(event) || window.getSelection()?.toString()) return;
    if (this.isOpen(job)) this.close();
    else this.show(job);
  }

  // Opens a job's sub-row (one at a time), and loads its runs.
  protected show(job: string): void {
    if (this.isOpen(job)) return;
    this.open.set(job);
    this.jobRuns.set([]);
    this.showRun('');
    this.paging.reset('runs');
    store(job);
    if (job !== DELETED) void this.loadRuns(job);
  }

  protected close(): void {
    this.open.set('');
    this.jobRuns.set([]);
    this.showRun('');
    store('');
  }

  private async loadRuns(job: string): Promise<void> {
    try {
      const runs = await this.api.runs(job);
      if (job === this.open()) this.jobRuns.set(runs);
    } catch (err) {
      if (job === this.open()) this.error.set(errorText(err));
    }
  }

  // A click on a run's row opens it under its row, the next closes it.
  protected runClick(event: Event, run: Run): void {
    if (onControl(event) || window.getSelection()?.toString()) return;
    this.showRun(this.openRun() === run.id ? '' : run.id);
  }

  // Opens a run (one at a time): the server is asked for it alone, since
  // only then does it come with its prompt.
  protected showRun(id: string): void {
    if (this.openRun() === id) return;
    this.openRun.set(id);
    this.detail.set(null);
    this.detailError.set('');
    if (id) void this.loadRun(id);
  }

  private async loadRun(id: string): Promise<void> {
    try {
      const run = await this.api.run(id);
      if (id === this.openRun()) this.detail.set(run);
    } catch (err) {
      if (id === this.openRun()) this.detailError.set(errorText(err));
    }
  }

  // What the open run's sub-row says in place of a prompt it does not have.
  protected noPrompt(run: Run): string {
    if (run.state === 'skipped') return 'It was skipped: it was sent nothing.';
    if (run.state === 'starting') return 'Not sent yet: its session starts.';
    return (
      'None kept: this run is from before 1.4.0, or it ended before it ' +
      'was sent one.'
    );
  }

  // How long until a time, as of the lists' last load.
  protected left(time: string | null): string {
    const now = this.updatedAt() ?? Date.now();
    return leftText(Date.parse(time ?? '') - now);
  }

  // When a job was last changed, and by whom (1.6.7).
  protected changedText(job: Job): string {
    const by = job.changed_by === 'owner' ? 'the owner' : job.changed_by;
    return `Last changed ${localTime(job.updated_at)}${by ? ` by ${by}` : ''}.`;
  }

  // What a failed run's kept session is, and until when (1.6.7).
  protected keptText(run: Run): string {
    return (
      "The failed run's session, kept for you to look at" +
      (run.session_until
        ? ` until ${localTime(run.session_until)}; then Autocode deletes it`
        : '')
    );
  }

  // A destination that is one agent (a link), not the owner or a pattern.
  protected isAgent(to: string): boolean {
    return !STARTERS.includes(to) && !/[*,]/.test(to);
  }

  /*
   * A run now. It asks for the text to add to the job's prompt (1.4.0; the
   * owner, 2026-12-05: "rename run now button to run and ask for prompt
   * only when we click it (to save space in col)"): OK with nothing typed
   * starts a run without text, Cancel starts none.
   */
  protected async run(job: Job): Promise<void> {
    const text = prompt(
      `Run job ${job.name} now?\n\nText to add to the job's prompt for ` +
        'this run (optional):',
      '',
    );
    if (text === null) return;
    await this.act(async () => {
      const run = await this.api.runJob(job.name, text.trim() || undefined);
      return `Started run ${run.id}.`;
    });
    await this.refresh();
  }

  protected async remove(job: Job): Promise<void> {
    if (!confirm(`Delete job ${job.name}?\n\nIts runs' history stays.`)) return;
    await this.act(async () => {
      await this.api.deleteJob(job.name);
      return `Deleted job ${job.name}.`;
    });
    await this.refresh();
  }

  // Ends a run that starts or works (1.6.8), with a reason when the owner
  // gives one. (OK is named: "Cancel" in the dialog means not to.)
  protected async cancelRun(run: Run): Promise<void> {
    const text = prompt(
      `Cancel run ${run.id}?\n\nOK ends it now: its turn is interrupted, ` +
        'and no result comes. Its session is deleted, unless the job keeps ' +
        'its sessions.\n\nWhy (optional):',
      '',
    );
    if (text === null) return;
    await this.act(async () => {
      const over = await this.api.cancelRun(run.id, text.trim() || undefined);
      return (
        `Cancelled run ${run.id}.` +
        (over.session_agent
          ? ` Its session is the agent ${over.session_agent} now, which goes on.`
          : '')
      );
    });
    await this.refresh();
  }

  protected async deleteSession(run: Run): Promise<void> {
    if (!confirm(`Delete the session of run ${run.id}?`)) return;
    await this.act(async () => {
      await this.api.deleteRunSession(run.id);
      return `Deleted the session of run ${run.id}.`;
    });
    await this.refresh();
  }

  // How an action on a batch went (1.8.0): in the toolbar, as the others.
  // Its runs may have ended with it: the jobs' rows are read again.
  protected batchSaid(said: { text: string; failed: boolean }): void {
    this.notice.set(said.failed ? '' : said.text);
    this.failed.set(said.failed ? said.text : '');
    void this.refresh();
  }

  // A result in its row: its first 200 characters; the run's sub-row has
  // it whole.
  protected readonly folded = folded;
  protected readonly working = working;

  // Edit: the form, open, with the job in it.
  protected edit(job: Job): void {
    const f = this.form;
    f.name.set(job.name);
    f.description.set(job.description ?? '');
    f.host.set(job.host);
    f.model.set(job.model);
    f.variant.set(job.variant ?? '');
    f.agent.set(job.agent ?? '');
    f.prompt.set(job.prompt);
    f.trigger.set(job.trigger);
    f.to.set(job.to);
    f.timeout.set(job.timeout);
    f.runUsd.set(String(job.run_usd));
    f.maxRuns.set(String(job.max_runs ?? 1));
    f.deleteSession.set(job.delete_session);
    this.edited.set(job);
    f.open.set(true);
    this.set.set('');
    this.setError.set('');
    this.host.nativeElement
      .querySelector('details.panel')
      ?.scrollIntoView?.({ block: 'start' });
  }

  protected canSet(): boolean {
    const f = this.form;
    return (
      !this.setting() &&
      [f.name, f.host, f.model, f.prompt, f.trigger].every(
        (field) => !!field().trim(),
      )
    );
  }

  // The form as it is filled in, each setting of the job.
  private entered(): Required<JobInput> {
    const f = this.form;
    return {
      host: f.host(),
      description: f.description().trim(),
      model: f.model().trim(),
      variant: f.variant().trim(),
      agent: f.agent().trim(),
      prompt: f.prompt(),
      trigger: f.trigger().trim(),
      to: f.to().trim() || 'owner',
      timeout: f.timeout().trim() || '1h',
      run_usd: capOf(f.runUsd()),
      delete_session: f.deleteSession(),
      max_runs: runsOf(f.maxRuns()),
    };
  }

  /*
   * A new job goes to the server whole, as does one that takes the place
   * of another. Of a job that Edit put into the form only what the owner
   * changed goes (1.6.7): what an agent changed of its job since the form
   * was opened stays.
   */
  protected async setJob(): Promise<void> {
    if (!this.canSet()) return;
    const f = this.form;
    const name = f.name().trim();
    const job = this.entered();
    const was = this.editing() ? this.edited() : null;
    this.set.set('');
    this.setError.set('');
    const changed = was ? changedOf(was, job) : null;
    if (changed && !Object.keys(changed).length) {
      this.set.set(`Nothing of job ${name} was changed.`);
      return;
    }
    this.setting.set(true);
    try {
      const { unchecked } = changed
        ? await this.api.changeJob(name, changed)
        : await this.api.setJob(name, newJob(job));
      this.set.set(
        `${changed ? 'Changed' : 'Set'} job ${name}.` +
          (unchecked ? ` Its effort was not checked: ${unchecked}.` : ''),
      );
      this.edited.set(null);
      for (const field of [
        f.name,
        f.description,
        f.variant,
        f.agent,
        f.prompt,
        f.trigger,
      ])
        field.set('');
    } catch (err) {
      this.setError.set(errorText(err));
      return;
    } finally {
      this.setting.set(false);
    }
    await this.refresh();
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
