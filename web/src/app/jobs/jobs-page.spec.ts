/*
 * Unit tests of the Jobs page against a mocked server: the jobs (where they
 * run, model with its effort, trigger, next run, destination, last run
 * linked to its row, what its runs cost today) with Run (which asks for the
 * run's text), Edit and Delete; the Set a Job
 * form (collapsed; its fields, defaults, the body it sends, the server's
 * error), filled by Edit; a job's sub-row (1.4.0: its prompt, and its runs,
 * newest first: who started them, state, times, cost, result folded at 200
 * characters, reason) with Cancel Run for one that works (1.6.8) and Delete
 * Session for a failed run's kept session;
 * a run's sub-row (the prompt it was sent, its whole result); the deleted
 * jobs' row; "Updated" in the footer; and the 10 s refresh (one at a time).
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router } from '@angular/router';
import {
  apiError,
  button,
  choose,
  el,
  parts,
  settle,
  setup,
  signedIn,
  text,
  type,
} from '../../testing/helpers';
import { REFRESH_MS } from '../agents/agents-page';
import type { Host, Job, Run } from '../api';
import { localTime } from '../format';
import { BatchesPanel } from './batches-panel';
import { costText, DELETED, JobsPage, OPEN_KEY, stateText } from './jobs-page';

const at = (ms: number) => new Date(Date.now() + ms).toISOString();

// Two jobs: one every hour on an online host, with a variant and a cap; one
// fire-only on an offline host, with an OpenCode agent, for another agent.
function jobs(): Job[] {
  return [
    {
      name: 'mail',
      description: "Summarizes the day's mail",
      host: 'm:1',
      machine: 'laptop',
      directory: '/Users/someone/mail',
      online: true,
      model: 'openai/gpt-5',
      variant: 'high',
      prompt: "Summarize today's mail in five lines.",
      trigger: 'every 1h',
      next: at(570_000),
      to: 'owner',
      timeout: '1h',
      run_usd: 2,
      delete_session: true,
      last_run: {
        id: 'mail:2026-11-08T09:00',
        state: 'succeeded',
        started: '2026-11-08T09:00:00.000Z',
      },
      cost_today: 0.374,
      created_at: '2026-11-07T09:00:00.000Z',
      updated_at: '2026-11-07T09:00:00.000Z',
    },
    {
      name: 'team:nightly',
      description: '',
      host: 'm:2',
      machine: 'machine-a',
      directory: '/home/someone/work',
      online: false,
      model: 'anthropic/claude-sonnet',
      agent: 'build',
      prompt: 'Build and test.',
      trigger: 'fire-only',
      next: null,
      to: 'team:lead',
      timeout: '30m',
      run_usd: 'off',
      delete_session: false,
      created_by: 'team:lead',
      last_run: null,
      cost_today: 0,
      created_at: '2026-11-07T09:00:00.000Z',
      updated_at: '2026-11-07T09:00:00.000Z',
    },
  ];
}

const RESULT = `Five lines: ${'all quiet on the mail front. '.repeat(10)}`;

const RUNS: Run[] = [
  {
    id: 'mail:2026-11-08T09:00',
    job: 'mail',
    by: 'schedule',
    // what it ran with (1.2.0)
    model: 'hub/claude-opus-5-5',
    model_name: 'Claude Opus 5.5',
    variant: 'high',
    session: 'ses_1',
    state: 'succeeded',
    reason: null,
    result: RESULT,
    cost: 0.1234,
    started: '2026-11-08T09:00:00.000Z',
    ended: '2026-11-08T09:03:00.000Z',
    session_kept: false,
  },
  {
    id: 'team:nightly:2026-11-08T02:00',
    job: 'team:nightly',
    by: 'team:lead',
    model: 'fake/main',
    model_name: null,
    variant: null,
    text: 'Only the tests.',
    session: 'ses_2',
    state: 'failed',
    reason: 'time limit (30m)',
    result: null,
    cost: 1.5,
    started: '2026-11-08T02:00:00.000Z',
    ended: '2026-11-08T02:30:00.000Z',
    session_kept: true,
  },
  {
    id: 'mail:2026-11-08T08:00:skipped',
    job: 'mail',
    by: 'schedule',
    session: null,
    state: 'skipped',
    reason: 'mail:2026-11-08T07:00 still works',
    result: null,
    cost: 0,
    started: '2026-11-08T08:00:00.000Z',
    ended: '2026-11-08T08:00:00.000Z',
    session_kept: false,
  },
];

const HOST = {
  instance: 'i1',
  opencode_version: '2.2.0',
  plugin_version: '0.1.0',
  process_kind: 'service',
  process_pid: 1,
  shell_values: true,
  first_seen: '2026-11-07T09:00:00.000Z',
  last_seen: '2026-11-08T09:00:00.000Z',
};
const HOSTS: Host[] = [
  {
    ...HOST,
    id: 'm:1',
    machine: 'laptop',
    directory: '/Users/someone/mail',
    online: true,
  },
  {
    ...HOST,
    id: 'm:2',
    machine: 'machine-a',
    directory: '/home/someone/work',
    online: false,
  },
  {
    ...HOST,
    id: 'm:3',
    machine: 'machine-a',
    directory: '/home/someone/other',
    online: true,
  },
];

describe('JobsPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<JobsPage>;

  beforeEach(() => {
    localStorage.removeItem(OPEN_KEY);
    http = setup();
  });

  afterEach(() => {
    // (the batches' own requests: batches-panel.spec.ts)
    http.match('/v1/batches');
    http.verify();
    localStorage.removeItem(OPEN_KEY);
  });

  // One job's runs, as the server lists them for ?job=.
  const of = (runs: Run[], job: string) => runs.filter((r) => r.job === job);

  /*
   * One refresh: the jobs, the newest runs of every job, the hosts, and,
   * while a job's sub-row is open, that job's own runs.
   */
  function load(
    list: Job[] = jobs(),
    runs: Run[] = RUNS,
    opened: string | null = null,
  ): void {
    http.expectOne('/v1/jobs').flush({ jobs: list });
    const asked = http.match((r) => r.url === '/v1/runs');
    expect(asked.map((r) => r.request.params.get('job')).sort()).toEqual(
      opened ? [opened, null].sort() : [null],
    );
    for (const req of asked) {
      const job = req.request.params.get('job');
      req.flush({ runs: job ? of(runs, job) : runs });
    }
    http.expectOne('/v1/hosts').flush({ hosts: HOSTS });
  }

  async function open(list = jobs(), runs = RUNS): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(JobsPage);
    await settle(fixture);
    load(list, runs);
    await settle(fixture);
    return el(fixture);
  }

  const job = (page: HTMLElement, name: string) =>
    page.querySelector(`table.jobs tr[data-job="${name}"]`)!;
  // A job's sub-row, when it is open.
  const detail = (page: HTMLElement, name: string) =>
    page.querySelector(`table.jobs tr.detail[data-detail="${name}"]`);
  // A click on a job's row: its sub-row opens, and its runs are asked for.
  async function show(
    page: HTMLElement,
    name: string,
    runs: Run[] = RUNS,
  ): Promise<void> {
    (job(page, name) as HTMLElement).click();
    await settle(fixture);
    if (name !== DELETED) {
      const req = http.expectOne((r) => r.url === '/v1/runs');
      expect(req.request.params.get('job')).toBe(name);
      req.flush({ runs: of(runs, name) });
      await settle(fixture);
    }
  }
  // A click on a run's row: its sub-row opens, and the run is asked for.
  async function showRun(
    page: HTMLElement,
    r: Run,
    prompt: string | null,
  ): Promise<void> {
    (run(page, r.id) as HTMLElement).click();
    await settle(fixture);
    http
      .expectOne(`/v1/runs/${encodeURIComponent(r.id)}`)
      .flush({ run: { ...r, prompt } });
    await settle(fixture);
  }
  const run = (page: HTMLElement, id: string) =>
    page.querySelector(`table.runs tr[data-run="${id}"]`)!;
  const cell = (row: Element, name: string) =>
    text(row.querySelector(`td.${name}`));
  const notice = (page: HTMLElement) =>
    text(page.querySelector('.toolbar .notice'));
  const form = (page: HTMLElement) =>
    page.querySelector('details.panel') as HTMLDetailsElement;
  const value = (page: HTMLElement, selector: string) =>
    (page.querySelector(selector) as HTMLInputElement).value;

  it("lists the jobs: name, where, model with its effort, trigger, next run, destination, last run and today's cost, with Run, Edit and Delete", async () => {
    const list = jobs();
    const page = await open(list);
    expect(page.querySelector('h2.first')).toBeNull();
    expect(page.lastElementChild!.tagName).toBe('FOOTER');
    expect(text(page.querySelector('footer'))).toBe('Updated 0s ago.');
    expect(
      [...page.querySelectorAll('table.jobs thead th')].map((th) => text(th)),
    ).toEqual([
      'Name',
      'Where',
      'Model',
      'Trigger',
      'Next',
      'To',
      'Last Run',
      // 1.4.0 (the owner, 2026-12-05: "i want jobs to have cost today col")
      'Cost Today',
      'Set By',
      '',
    ]);
    const mail = job(page, 'mail');
    // the owner set it (the owner, 2026-11-09: an agent's job names it)
    expect(cell(mail, 'by')).toBe('owner');
    expect(mail.querySelector('td.name')!.classList).toContain('id-like');
    expect(parts(mail.querySelector('td.name code'))).toEqual(['mail']);
    expect(mail.querySelector('td.name')!.getAttribute('title')).toBe(
      "Summarizes the day's mail",
    );
    expect(cell(mail, 'where')).toBe('laptop /Users/someone/mail');
    expect(mail.querySelector('td.where .offline')).toBeNull();
    // a model and its effort as on the Agents tab (the owner, 2026-11-17:
    // "i want models/efforts tho be shown in the same way on agents and jobs
    // tabs", "i want it like so: provider-slug-in-grey/model-slug"): the
    // provider in grey, a slash, the model; then, since 1.4.0, a grey @ and
    // the job's variant (the owner, 2026-12-05: "displayed not as separate
    // col byt in model col after @ sign"); before, an Effort column
    const model = mail.querySelector('td.model')!;
    expect(text(model.querySelector('code'))).toBe('openai/gpt-5@high');
    expect(text(model.querySelector('code .provider'))).toBe('openai/');
    expect(text(model.querySelector('code .slug'))).toBe('gpt-5');
    expect(model.querySelector('code .at')!.classList).toContain('muted');
    expect(text(model.querySelector('code .effort'))).toBe('high');
    expect(cell(mail, 'model')).toBe('openai/gpt-5@high');
    expect(model.getAttribute('title')).toBeNull();
    expect(mail.querySelector('td.effort')).toBeNull();
    expect(cell(mail, 'trigger')).toBe('every 1h');
    const next = mail.querySelector('td.next')!;
    expect(text(next)).toBe(`${localTime(list[0]!.next)} (in 9m)`);
    expect(next.getAttribute('title')).toBe(list[0]!.next);
    expect(cell(mail, 'to')).toBe('owner');
    // The last run: its state and time, a link to its row below.
    const last = mail.querySelector('td.last a.run-link')!;
    // (The page's own address; /jobs in the app.)
    expect(last.getAttribute('href')).toBe('/?run=mail:2026-11-08T09:00');
    expect(cell(mail, 'last')).toBe(
      `Succeeded ${localTime('2026-11-08T09:00:00.000Z')}`,
    );
    // what its runs spent today, in dollars; nothing spent is $0.00, grey
    expect(cell(mail, 'today')).toBe('$0.37');
    expect(mail.querySelector('td.today')!.classList).toContain('num');
    expect(mail.querySelector('td.last + td.today + td.by')).not.toBeNull();
    // Run asks for the run's text when it is clicked: no field in the row
    // (the owner, 2026-12-05: "rename run now button to run and ask for
    // prompt only when we click it (to save space in col)")
    for (const name of ['Run', 'Edit', 'Delete'])
      expect(button(mail, name), name).toBeDefined();
    expect(button(mail, 'Run Now')).toBeUndefined();
    expect(mail.querySelector('td.actions input')).toBeNull();

    const nightly = job(page, 'team:nightly');
    expect(parts(nightly.querySelector('td.name code'))).toEqual([
      'team:',
      'nightly',
    ]);
    expect(nightly.querySelector('td.name')!.getAttribute('title')).toBeNull();
    expect(cell(nightly, 'where')).toBe('machine-a /home/someone/work offline');
    expect(cell(nightly, 'model')).toBe('anthropic/claude-sonnet agent build');
    // no variant: the model alone, no @
    expect(nightly.querySelector('td.model code .at')).toBeNull();
    expect(cell(nightly, 'today')).toBe('$0.00');
    expect(nightly.querySelector('td.today .muted')).not.toBeNull();
    expect(cell(nightly, 'next')).toBe('—');
    expect(nightly.querySelector('td.to a.id-link')!.getAttribute('href')).toBe(
      '/agents?agent=team:lead',
    );
    expect(cell(nightly, 'last')).toBe('—');
    expect(nightly.querySelector('td.by a.id-link')!.getAttribute('href')).toBe(
      '/agents?agent=team:lead',
    );
    // To and Set By break only at punctuation, the owner's word never; a
    // job's name may break anywhere (the owner, 2026-11-23).
    for (const [row, c] of [
      [nightly, 'td.to code'],
      [nightly, 'td.by code'],
      [mail, 'td.to code'],
      [mail, 'td.by span'],
    ] as const)
      expect(row.querySelector(c)!.classList, c).toContain('agent-id');
    expect(mail.querySelector('td.name code')!.classList).not.toContain(
      'agent-id',
    );
  });

  // The owner, 2026-11-09 (rc2): a job's row on Costs links here.
  // The owner, 2026-11-17: a job's model as on the Agents tab.
  it("shows a job's model as the Agents tab does, its name in the tooltip, and sorts by what it shows", async () => {
    const [mail, nightly] = jobs();
    const page = await open([
      { ...mail!, model: 'zeta/alpha-1', model_name: 'Alpha One' },
      {
        ...nightly!,
        model: 'claude-agent/fable',
        model_name: 'Fable 5.2',
        variant: 'max',
      },
    ]);
    // a claude-agent model with its effort and its version, as on the
    // Agents tab
    expect(text(job(page, 'team:nightly').querySelector('td.model code'))).toBe(
      'claude-agent/fable@max (5.2)',
    );
    const model = job(page, 'mail').querySelector('td.model')!;
    expect(text(model.querySelector('code'))).toBe('zeta/alpha-1@high');
    expect(model.getAttribute('title')).toBe('Alpha One');
    const names = () =>
      [...page.querySelectorAll('table.jobs tr[data-job]')].map((r) =>
        r.getAttribute('data-job'),
      );
    const heading = (label: string) =>
      [...page.querySelectorAll('table.jobs thead th')].find(
        (th) => text(th) === label,
      ) as HTMLElement;
    // by Model: "claude-agent/fable" before "zeta/alpha-1", as shown
    heading('Model').click();
    await settle(fixture);
    expect(names()).toEqual(['team:nightly', 'mail']);
    // by Cost Today: the most first, then the least first
    heading('Cost Today').click();
    await settle(fixture);
    expect(names()).toEqual(['mail', 'team:nightly']);
    heading('Cost Today').click();
    await settle(fixture);
    expect(names()).toEqual(['team:nightly', 'mail']);
  });

  it('highlights the job a link led to (?job=), and opens its sub-row', async () => {
    Element.prototype.scrollIntoView = () => {};
    signedIn();
    await TestBed.inject(Router).navigateByUrl('/?job=team:nightly');
    const page = await open(jobs());
    const runs = http.expectOne((r) => r.url === '/v1/runs');
    expect(runs.request.params.get('job')).toBe('team:nightly');
    runs.flush({ runs: of(RUNS, 'team:nightly') });
    await settle(fixture);
    expect(job(page, 'team:nightly').classList).toContain('highlight');
    expect(job(page, 'mail').classList).not.toContain('highlight');
    expect(detail(page, 'team:nightly')).not.toBeNull();
    expect(detail(page, 'mail')).toBeNull();
    // the link opens it once: closed by hand, it stays closed at the next
    // refresh (the review before 1.4.0-alpha1: every refresh opened it
    // again, also after another job was opened)
    (job(page, 'team:nightly') as HTMLElement).click();
    await settle(fixture);
    expect(detail(page, 'team:nightly')).toBeNull();
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load();
    await settle(fixture);
    expect(detail(page, 'team:nightly')).toBeNull();
    await show(page, 'mail');
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load(jobs(), RUNS, 'mail');
    await settle(fixture);
    expect(detail(page, 'mail')).not.toBeNull();
    expect(detail(page, 'team:nightly')).toBeNull();
  });

  /*
   * The review before 1.4.0-alpha1: a row opened by the mouse alone; and a
   * run opened while it was starting kept "Not sent yet" for good, since it
   * was asked for once.
   */
  it('a row opens from the keyboard too; a run that still works is asked for again at each refresh, so its prompt and result come', async () => {
    const page = await open();
    const mail = job(page, 'mail') as HTMLElement;
    expect(mail.getAttribute('tabindex')).toBe('0');
    mail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    const asked = http.expectOne((r) => r.url === '/v1/runs');
    asked.flush({ runs: of(RUNS, 'mail') });
    await settle(fixture);
    expect(detail(page, 'mail')).not.toBeNull();
    // a run that is starting: nothing was sent yet
    const starting = { ...RUNS[0]!, state: 'starting', ended: null };
    const row = run(page, starting.id) as HTMLElement;
    expect(row.getAttribute('tabindex')).toBe('0');
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    const one = `/v1/runs/${encodeURIComponent(starting.id)}`;
    http.expectOne(one).flush({ run: { ...starting, prompt: null } });
    await settle(fixture);
    const sub = () => page.querySelector('tr.run-detail')!;
    expect(text(sub().querySelector('p.none'))).toBe(
      'Not sent yet: its session starts.',
    );
    // the next refresh asks for it again: now it has its prompt
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load(jobs(), RUNS, 'mail');
    await settle(fixture);
    http
      .expectOne(one)
      .flush({ run: { ...starting, state: 'running', prompt: 'Go.' } });
    await settle(fixture);
    expect(sub().querySelector('pre.prompt')!.textContent).toBe('Go.');
    // it ended: asked for once more, then no more
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load(jobs(), RUNS, 'mail');
    await settle(fixture);
    http.expectOne(one).flush({ run: { ...RUNS[0]!, prompt: 'Go.' } });
    await settle(fixture);
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load(jobs(), RUNS, 'mail');
    await settle(fixture);
    http.expectNone(one);
  });

  // The owner, 2026-12-05: "make job runs appear as expanding sub-row on
  // each job row", "for each job and run show its prompt".
  it("a click on a job's row opens its sub-row, the next closes it: its prompt, and its runs, newest first: who started them, state, times, cost, result and reason; one job is open at a time", async () => {
    const page = await open();
    // no table of every job's runs any more, nor its job chooser
    expect(page.querySelector('h2')).toBeNull();
    expect(page.querySelector('#runs-job')).toBeNull();
    expect(page.querySelector('table.runs')).toBeNull();
    expect(text(page.querySelector('p.hint'))).toBe(
      'Click a job to see its prompt and its runs; click a run to see the ' +
        'prompt it was sent and its whole result.',
    );
    const mail = job(page, 'mail');
    expect(mail.classList).toContain('expands');
    expect(mail.getAttribute('aria-expanded')).toBe('false');
    expect(mail.querySelector('td.name .chevron')).not.toBeNull();
    await show(page, 'mail');
    expect(job(page, 'mail').getAttribute('aria-expanded')).toBe('true');
    expect(job(page, 'mail').classList).toContain('sel');
    const sub = detail(page, 'mail')!;
    // right under its job's row, across the table
    expect(job(page, 'mail').nextElementSibling).toBe(sub);
    expect(sub.querySelector('td')!.getAttribute('colspan')).toBe('10');
    expect([...sub.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Prompt',
      'Runs',
    ]);
    expect(sub.querySelector('pre.prompt')!.textContent).toBe(
      "Summarize today's mail in five lines.",
    );
    expect(
      [...sub.querySelectorAll('table.runs thead th')].map((th) => text(th)),
    ).toEqual([
      'Run',
      'Started By',
      // the model and effort a run started with (the owner, 2026-11-28:
      // "also, display model/effort in runs table"), the effort after an
      // @ in the model's cell (1.4.0)
      'Model',
      'State',
      'Started',
      'Ended',
      'Cost',
      'Result',
      'Reason',
      '',
    ]);
    // the job's own runs, by Started, newest first (the owner, 2026-11-17)
    const shown = () =>
      [...page.querySelectorAll('table.runs tr[data-run]')].map((r) =>
        r.getAttribute('data-run'),
      );
    expect(shown()).toEqual([
      'mail:2026-11-08T09:00',
      'mail:2026-11-08T08:00:skipped',
    ]);
    const done = run(page, 'mail:2026-11-08T09:00');
    expect(parts(done.querySelector('td.id code'))).toEqual([
      'mail:',
      '2026-11-08T09:',
      '00',
    ]);
    expect(cell(done, 'by')).toBe('schedule');
    // its model as on the jobs' table: provider/model, the provider in
    // grey, the model's name in the tooltip; its effort after an @
    expect(text(done.querySelector('td.model code'))).toBe(
      'hub/claude-opus-5-5@high',
    );
    expect(done.querySelector('td.model code .provider')!.classList).toContain(
      'muted',
    );
    expect(done.querySelector('td.model')!.getAttribute('title')).toBe(
      'Claude Opus 5.5',
    );
    expect(done.querySelector('td.effort')).toBeNull();
    // a run from before 1.2.0 says neither a model nor an effort
    const old = run(page, 'mail:2026-11-08T08:00:skipped');
    expect(cell(old, 'model')).toBe('—');
    expect(old.querySelector('td.model code')).toBeNull();
    // who started it never breaks inside a word; the run's ID may break
    // anywhere (the owner, 2026-11-23)
    expect(done.querySelector('td.by span')!.classList).toContain('agent-id');
    expect(done.querySelector('td.id code')!.classList).not.toContain(
      'agent-id',
    );
    expect(cell(done, 'state')).toBe('Succeeded');
    expect(cell(done, 'started')).toBe(localTime('2026-11-08T09:00:00.000Z'));
    expect(cell(done, 'ended')).toBe(localTime('2026-11-08T09:03:00.000Z'));
    expect(cell(done, 'cost')).toBe('$0.12');
    expect(cell(done, 'reason')).toBe('—');
    expect(button(done, 'Delete Session')).toBeUndefined();
    expect(cell(old, 'state')).toBe('Skipped');
    expect(cell(old, 'reason')).toBe('mail:2026-11-08T07:00 still works');
    expect(button(old, 'Delete Session')).toBeUndefined();

    // another job: the first one closes
    await show(page, 'team:nightly');
    expect(detail(page, 'mail')).toBeNull();
    expect(job(page, 'mail').getAttribute('aria-expanded')).toBe('false');
    expect(
      detail(page, 'team:nightly')!.querySelector('pre.prompt')!.textContent,
    ).toBe('Build and test.');
    expect(shown()).toEqual(['team:nightly:2026-11-08T02:00']);
    // a model without an effort: the model alone
    const failed = run(page, 'team:nightly:2026-11-08T02:00');
    expect(text(failed.querySelector('td.model code'))).toBe('fake/main');
    expect(failed.querySelector('td.model')!.getAttribute('title')).toBeNull();
    expect(failed.querySelector('td.by a.id-link')!.getAttribute('href')).toBe(
      '/agents?agent=team:lead',
    );
    expect(failed.querySelector('td.by code')!.classList).toContain('agent-id');
    expect(cell(failed, 'state')).toBe('Failed');
    expect(cell(failed, 'cost')).toBe('$1.50');
    expect(cell(failed, 'result')).toBe('—');
    expect(cell(failed, 'reason')).toBe('time limit (30m)');
    expect(button(failed, 'Delete Session')).toBeDefined();

    // a click on what acts by itself in the row is not a click on the row
    button(job(page, 'team:nightly'), 'Edit')!.click();
    await settle(fixture);
    expect(detail(page, 'team:nightly')).not.toBeNull();
    expect(form(page).open).toBe(true);
    // the next click on the row closes it
    (job(page, 'team:nightly') as HTMLElement).click();
    await settle(fixture);
    expect(detail(page, 'team:nightly')).toBeNull();
    expect(page.querySelector('table.runs')).toBeNull();
  });

  it('which job is open is kept in the browser: it is open again after a reload; a job that is gone closes', async () => {
    const page = await open();
    await show(page, 'mail');
    expect(localStorage.getItem(OPEN_KEY)).toBe('mail');
    fixture.destroy();
    // the page again: the job's runs come with the first load
    signedIn();
    fixture = TestBed.createComponent(JobsPage);
    await settle(fixture);
    load(jobs(), RUNS, 'mail');
    await settle(fixture);
    const again = el(fixture);
    expect(detail(again, 'mail')).not.toBeNull();
    expect(again.querySelectorAll('table.runs tr[data-run]').length).toBe(2);
    // the job is deleted elsewhere: its sub-row goes with it
    fixture.componentInstance['refresh']();
    await settle(fixture);
    load([jobs()[1]!], [RUNS[1]!], 'mail');
    await settle(fixture);
    expect(again.querySelector('tr.detail')).toBeNull();
    expect(localStorage.getItem(OPEN_KEY)).toBeNull();
  });

  it("a run's row opens the run: the prompt it was sent, its whole result and its reason; a run from before 1.4.0 says its prompt was not kept and shows its added text", async () => {
    expect(RESULT.length).toBeGreaterThan(200);
    const page = await open();
    await show(page, 'mail');
    const done = RUNS[0]!;
    // in its row a result's first 200 characters
    expect(cell(run(page, done.id), 'result')).toBe(
      `${RESULT.slice(0, 200).trimEnd()}…`,
    );
    expect(run(page, done.id).getAttribute('aria-expanded')).toBe('false');
    const sent =
      "Summarize yesterday's mail.\n\n— You are the run " +
      `${done.id} of job mail, started by Autocode.`;
    await showRun(page, done, sent);
    const sub = page.querySelector(
      `tr.run-detail[data-run-detail="${done.id}"]`,
    )!;
    expect(run(page, done.id).nextElementSibling).toBe(sub);
    expect(run(page, done.id).getAttribute('aria-expanded')).toBe('true');
    expect(run(page, done.id).classList).toContain('sel');
    expect(sub.querySelector('td')!.getAttribute('colspan')).toBe('10');
    expect([...sub.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Prompt',
      'Result',
    ]);
    // the prompt as it was sent, not the job's of now; the result whole
    const blocks = [...sub.querySelectorAll('pre.prompt')];
    expect(blocks.map((b) => b.textContent)).toEqual([sent, RESULT]);

    // a skipped run was sent nothing; one run is open at a time
    const skipped = RUNS[2]!;
    await showRun(page, skipped, null);
    expect(page.querySelectorAll('tr.run-detail').length).toBe(1);
    const none = page.querySelector('tr.run-detail')!;
    expect([...none.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Prompt',
      'Result',
      'Reason',
    ]);
    expect([...none.querySelectorAll('p.none')].map((x) => text(x))).toEqual([
      'It was skipped: it was sent nothing.',
      'None.',
      'mail:2026-11-08T07:00 still works',
    ]);
    // the next click on its row closes it
    (run(page, skipped.id) as HTMLElement).click();
    await settle(fixture);
    expect(page.querySelector('tr.run-detail')).toBeNull();

    // a run from before 1.4.0: no prompt was kept; its added text is
    await show(page, 'team:nightly');
    const before = RUNS[1]!;
    await showRun(page, before, null);
    const kept = page.querySelector('tr.run-detail')!;
    expect([...kept.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Prompt',
      'Added Text',
      'Result',
      'Reason',
    ]);
    // (a run of 1.4.0 that ended before it was sent one has none either)
    expect(text(kept.querySelector('p.none'))).toBe(
      'None kept: this run is from before 1.4.0, or it ended before it ' +
        'was sent one.',
    );
    expect(kept.querySelector('pre.prompt')!.textContent).toBe(
      'Only the tests.',
    );
    // (none said why its turn failed: no such heading)
    expect(kept.querySelector('pre.said')).toBeNull();
  });

  // 1.8.1 (the owner, 2026-12-28: "ф", the "a" key in the Russian layout,
  // to "Build a small 1.8.1? Six fixes for things seen live today")
  it('a run that a failed turn ended shows what OpenCode and the provider said, under its reason', async () => {
    const said =
      'Provider returned error. The provider said: Exceeded maximum ' +
      'number of images (50) allowed in the request.';
    const failed = {
      ...RUNS[1]!,
      reason: 'its turn failed (provider.invalid-request); not retried',
      error_message: said,
    } as Run;
    const runs = [RUNS[0]!, failed, RUNS[2]!];
    const page = await open(jobs(), runs);
    await show(page, 'team:nightly', runs);
    await showRun(page, failed, null);
    const detail = page.querySelector('tr.run-detail')!;
    expect([...detail.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Prompt',
      'Added Text',
      'Result',
      'Reason',
      'OpenCode Said',
    ]);
    expect(detail.querySelector('pre.said')!.textContent).toBe(said);
  });

  it('a run that cannot be read says why in its sub-row', async () => {
    const page = await open();
    await show(page, 'mail');
    (run(page, RUNS[0]!.id) as HTMLElement).click();
    await settle(fixture);
    apiError(
      http.expectOne(`/v1/runs/${encodeURIComponent(RUNS[0]!.id)}`),
      404,
      'no_run',
      `no run ${RUNS[0]!.id}`,
    );
    await settle(fixture);
    expect(text(page.querySelector('tr.run-detail .errmsg'))).toBe(
      `no run ${RUNS[0]!.id}`,
    );
  });

  it('the runs of jobs that were deleted have a row of their own at the end, which opens like a job: their runs, with the job of each', async () => {
    // only the mail job is left: the nightly job's run has no job
    const page = await open([jobs()[0]!]);
    const rows = [...page.querySelectorAll('table.jobs > tbody > tr')];
    const last = rows.at(-1)!;
    expect(last.getAttribute('data-job')).toBe(DELETED);
    expect(text(last)).toBe('Deleted jobs 1 run');
    await show(page, DELETED);
    const sub = detail(page, DELETED)!;
    expect([...sub.querySelectorAll('h3')].map((h) => text(h))).toEqual([
      'Runs',
    ]);
    expect(
      [...sub.querySelectorAll('table.runs thead th')]
        .map((th) => text(th))
        .slice(0, 3),
    ).toEqual(['Run', 'Job', 'Started By']);
    const orphan = run(page, 'team:nightly:2026-11-08T02:00');
    expect(cell(orphan, 'job')).toBe('team:nightly');
    expect(button(orphan, 'Delete Session')).toBeDefined();
    await showRun(page, RUNS[1]!, null);
    expect(
      page.querySelector('tr.run-detail td')!.getAttribute('colspan'),
    ).toBe('11');
    // with every job there, the row is not
    fixture.componentInstance['refresh']();
    await settle(fixture);
    load();
    await settle(fixture);
    expect(page.querySelector(`tr[data-job="${DELETED}"]`)).toBeNull();
    expect(page.querySelector('tr.detail')).toBeNull();
  });

  // The owner, 2026-11-17: sorting by a heading; newest first by date where
  // a table has one (Runs), else by name (Jobs).
  it('sorts the jobs (by Name) and the runs (by Started, newest first) by their headings', async () => {
    const page = await open();
    await show(page, 'mail');
    // the runs' table lies inside the jobs': each table's own headings
    const heads = (table: string) => [
      ...page.querySelectorAll(`table.${table} > thead th`),
    ];
    const sortable = (table: string) =>
      heads(table)
        .filter((h) => h.querySelector('button.sort'))
        .map((h) => text(h));
    expect(sortable('jobs')).toEqual([
      'Name',
      'Where',
      'Model',
      'Trigger',
      'Next',
      'To',
      'Last Run',
      'Cost Today',
      'Set By',
    ]);
    expect(sortable('runs')).toEqual([
      'Run',
      'Started By',
      'Model',
      'State',
      'Started',
      'Ended',
      'Cost',
    ]);
    const jobs = () =>
      [...page.querySelectorAll('table.jobs tr[data-job]')].map((r) =>
        r.getAttribute('data-job'),
      );
    expect(jobs()).toEqual(['mail', 'team:nightly']);
    const byName = heads('jobs').find((h) => text(h) === 'Name')!;
    (byName.querySelector('button.sort') as HTMLButtonElement).click();
    await settle(fixture);
    // a heading's click sorts: it does not close the open job
    expect(jobs()).toEqual(['team:nightly', 'mail']);
    expect(detail(page, 'mail')).not.toBeNull();
    const runs = () =>
      [...page.querySelectorAll('table.runs tr[data-run]')].map((r) =>
        r.getAttribute('data-run'),
      );
    expect(runs()).toEqual([
      'mail:2026-11-08T09:00',
      'mail:2026-11-08T08:00:skipped',
    ]);
    const byCost = heads('runs').find((h) => text(h) === 'Cost')!;
    (byCost.querySelector('button.sort') as HTMLButtonElement).click();
    await settle(fixture);
    expect(runs()[0]).toBe('mail:2026-11-08T09:00');
    (byCost.querySelector('button.sort') as HTMLButtonElement).click();
    await settle(fixture);
    expect(runs()[0]).toBe('mail:2026-11-08T08:00:skipped');
  });

  it('says a state in Title Case and a cost in dollars', () => {
    expect(
      ['starting', 'running', 'succeeded', 'failed', 'skipped'].map(stateText),
    ).toEqual(['Starting', 'Running', 'Succeeded', 'Failed', 'Skipped']);
    expect(costText(0)).toBe('$0.00');
    expect(costText(0.005)).toBe('$0.01');
    expect(costText(12.3)).toBe('$12.30');
  });

  /*
   * 1.4.0 (the owner, 2026-12-05: "rename run now button to run and ask
   * for prompt only when we click it (to save space in col)"). Before, a
   * text field stood beside Run Now in every row.
   */
  it("Run asks for the run's text, then starts the run with it; left empty, a run without text; cancelled, no run; a job already running is refused with the server's message", async () => {
    const page = await open();
    const ask = vi.spyOn(window, 'prompt').mockReturnValue(' Only today. ');
    button(job(page, 'mail'), 'Run')!.click();
    expect(ask).toHaveBeenCalledWith(
      "Run job mail now?\n\nText to add to the job's prompt for this run " +
        '(optional):',
      '',
    );
    // the click is the button's: the job's row does not open
    expect(detail(page, 'mail')).toBeNull();
    const req = http.expectOne('/v1/jobs/mail/run');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ text: 'Only today.' });
    req.flush({ run: { ...RUNS[0]!, id: 'mail:2026-11-08T10:00' } });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(notice(page)).toBe('Started run mail:2026-11-08T10:00.');

    // Cancel: nothing is started
    ask.mockReturnValue(null);
    button(job(page, 'mail'), 'Run')!.click();
    await settle(fixture);
    http.expectNone('/v1/jobs/mail/run');

    // OK with nothing typed: a run without text
    ask.mockReturnValue('');
    button(job(page, 'team:nightly'), 'Run')!.click();
    const busy = http.expectOne('/v1/jobs/team%3Anightly/run');
    expect(busy.request.body).toEqual({});
    apiError(
      busy,
      409,
      'job_busy',
      'job team:nightly is running: team:nightly:2026-11-08T10:00, ' +
        'started by the owner',
    );
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
      'job team:nightly is running: team:nightly:2026-11-08T10:00, ' +
        'started by the owner',
    );
  });

  it('Set a Job: a form that opens from its title; its fields and defaults; it sends what was filled and shows the result', async () => {
    const page = await open();
    const panel = form(page);
    expect(panel.open).toBe(false);
    expect(text(panel.querySelector('summary'))).toBe('Set a Job');
    panel.querySelector('summary')!.click();
    await settle(fixture);
    expect(panel.open).toBe(true);
    expect([...panel.querySelectorAll('label')].map((l) => text(l))).toEqual([
      'Name',
      'Description',
      'Host',
      'Model',
      'Variant',
      'Agent',
      'Prompt',
      'Trigger',
      'To',
      'Time Limit',
      'Run Cap',
      // 1.6.0: several runs of one job at a time
      'Runs at a Time',
      'Delete Session',
    ]);
    // Online hosts only, by machine and folder.
    const host = panel.querySelector('#job-host') as HTMLSelectElement;
    expect([...host.options].map((o) => [o.value, text(o)])).toEqual([
      ['', 'Choose a host'],
      ['m:1', 'laptop — /Users/someone/mail'],
      ['m:3', 'machine-a — /home/someone/other'],
    ]);
    expect(value(page, '#job-to')).toBe('owner');
    expect(value(page, '#job-timeout')).toBe('1h');
    expect(value(page, '#job-run-usd')).toBe('off');
    expect(value(page, '#job-max-runs')).toBe('1');
    const keep = panel.querySelector('#job-delete') as HTMLInputElement;
    expect(keep.checked).toBe(true);
    const set = () => button(panel, 'Set Job')!;
    expect(set().disabled).toBe(true);
    type(panel.querySelector('#job-name'), ' report ');
    choose(host, 'm:3');
    type(panel.querySelector('#job-model'), 'openai/gpt-5');
    type(panel.querySelector('#job-prompt'), 'Report on the runs.');
    type(panel.querySelector('#job-trigger'), 'every 1h');
    type(panel.querySelector('#job-run-usd'), '$2.50');
    await settle(fixture);
    expect(set().disabled).toBe(false);
    set().click();
    const put = http.expectOne('/v1/jobs/report');
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({
      host: 'm:3',
      model: 'openai/gpt-5',
      prompt: 'Report on the runs.',
      trigger: 'every 1h',
      to: 'owner',
      timeout: '1h',
      run_usd: 2.5,
      delete_session: true,
    });
    put.flush(
      { job: { ...jobs()[0]!, name: 'report' } },
      { status: 201, statusText: 'Created' },
    );
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(panel.querySelector('.notice'))).toBe('Set job report.');
    expect(value(page, '#job-name')).toBe('');
    expect(value(page, '#job-prompt')).toBe('');

    // The server refuses: its message, and what was typed stays.
    type(panel.querySelector('#job-name'), 'idle');
    type(panel.querySelector('#job-model'), 'openai/gpt-5');
    type(panel.querySelector('#job-prompt'), 'Go on.');
    type(panel.querySelector('#job-trigger'), 'idle 30m');
    type(panel.querySelector('#job-run-usd'), 'off');
    keep.checked = false;
    keep.dispatchEvent(new Event('change'));
    await settle(fixture);
    set().click();
    const bad = http.expectOne('/v1/jobs/idle');
    expect(bad.request.body).toMatchObject({
      run_usd: 'off',
      delete_session: false,
    });
    apiError(
      bad,
      400,
      'bad_trigger',
      "a job's trigger is every, at, cron or fire-only",
    );
    await settle(fixture);
    expect(text(panel.querySelector('.errmsg'))).toBe(
      "a job's trigger is every, at, cron or fire-only",
    );
    expect(value(page, '#job-trigger')).toBe('idle 30m');
    http.expectNone('/v1/jobs');
  });

  /*
   * 1.6.7 (the owner, 2026-12-23, "yes" to: an edit is not lost): Edit
   * sends what the owner changed in the form, and only that, so what an
   * agent changed of the job meanwhile stays.
   */
  it('Edit fills the form with the job, its host even when offline, and opens it; Set Job sends only what was changed', async () => {
    const page = await open();
    const hint = () => text(form(page).querySelector('.buttons .muted'));
    expect(hint()).toBe(
      "A job of the same name is replaced. A run's session is deleted " +
        "after the run, a failed run's a day later, unless you untick " +
        'Delete Session.',
    );
    button(job(page, 'team:nightly'), 'Edit')!.click();
    await settle(fixture);
    const panel = form(page);
    expect(panel.open).toBe(true);
    expect(value(page, '#job-name')).toBe('team:nightly');
    const host = panel.querySelector('#job-host') as HTMLSelectElement;
    expect(host.value).toBe('m:2');
    expect(text(host.selectedOptions[0]!)).toBe(
      'machine-a — /home/someone/work (offline)',
    );
    expect(value(page, '#job-model')).toBe('anthropic/claude-sonnet');
    expect(value(page, '#job-variant')).toBe('');
    expect(value(page, '#job-agent')).toBe('build');
    expect(value(page, '#job-prompt')).toBe('Build and test.');
    expect(value(page, '#job-trigger')).toBe('fire-only');
    expect(value(page, '#job-to')).toBe('team:lead');
    expect(value(page, '#job-timeout')).toBe('30m');
    expect(value(page, '#job-run-usd')).toBe('off');
    expect(
      (panel.querySelector('#job-delete') as HTMLInputElement).checked,
    ).toBe(false);
    expect(hint()).toBe(
      'Only what you change is set; the rest of team:nightly stays as it is.',
    );

    // nothing changed: nothing is sent
    button(panel, 'Set Job')!.click();
    await settle(fixture);
    expect(text(panel.querySelector('.notice'))).toBe(
      'Nothing of job team:nightly was changed.',
    );

    // a field changed, one emptied, one filled, the box ticked
    type(panel.querySelector('#job-prompt'), 'Build, test, report.');
    type(panel.querySelector('#job-agent'), '');
    type(panel.querySelector('#job-run-usd'), '4');
    (panel.querySelector('#job-delete') as HTMLInputElement).click();
    await settle(fixture);
    button(panel, 'Set Job')!.click();
    const patch = http.expectOne('/v1/jobs/team%3Anightly');
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({
      agent: '',
      prompt: 'Build, test, report.',
      run_usd: 4,
      delete_session: true,
    });
    patch.flush({ job: jobs()[1], changed: [] });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(panel.querySelector('.notice'))).toBe(
      'Changed job team:nightly.',
    );
    // the form is a new job's again
    expect(value(page, '#job-name')).toBe('');
  });

  it('Edit, then another name: a new job, sent whole', async () => {
    const page = await open();
    button(job(page, 'mail'), 'Edit')!.click();
    await settle(fixture);
    const panel = form(page);
    type(panel.querySelector('#job-name'), 'mail-2');
    await settle(fixture);
    expect(text(panel.querySelector('.buttons .muted'))).toContain(
      'A job of the same name is replaced.',
    );
    button(panel, 'Set Job')!.click();
    const put = http.expectOne('/v1/jobs/mail-2');
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({
      host: 'm:1',
      description: "Summarizes the day's mail",
      model: 'openai/gpt-5',
      variant: 'high',
      prompt: "Summarize today's mail in five lines.",
      trigger: 'every 1h',
      to: 'owner',
      timeout: '1h',
      run_usd: 2,
      delete_session: true,
    });
    // the server says that it could not check the effort
    put.flush({ job: jobs()[0], unchecked: 'laptop is offline' });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(panel.querySelector('.notice'))).toBe(
      'Set job mail-2. Its effort was not checked: laptop is offline.',
    );
  });

  it("an effort that the model does not have: the server's refusal is shown, and the form stays", async () => {
    const page = await open();
    button(job(page, 'mail'), 'Edit')!.click();
    await settle(fixture);
    const panel = form(page);
    type(panel.querySelector('#job-variant'), 'xhigh');
    await settle(fixture);
    button(panel, 'Set Job')!.click();
    const patch = http.expectOne('/v1/jobs/mail');
    expect(patch.request.body).toEqual({ variant: 'xhigh' });
    const why =
      'the model openai/gpt-5 does not offer the effort xhigh on laptop; ' +
      'it offers: low, medium, high';
    apiError(patch, 409, 'effort_refused', why);
    await settle(fixture);
    expect(text(panel.querySelector('.errmsg'))).toBe(why);
    expect(value(page, '#job-variant')).toBe('xhigh');
    // the next try still sends only the change
    type(panel.querySelector('#job-variant'), 'low');
    await settle(fixture);
    button(panel, 'Set Job')!.click();
    expect(http.expectOne('/v1/jobs/mail').request.body).toEqual({
      variant: 'low',
    });
  });

  it("a job's sub-row says when it was last changed, and by whom", async () => {
    const list = jobs();
    list[0] = { ...list[0]!, changed_by: 'owner' };
    list[1] = { ...list[1]!, changed_by: 'team:lead' };
    const page = await open(list);
    const said = async (name: string) => {
      await show(page, name);
      return text(detail(page, name)!.querySelector('.changed'));
    };
    const when = localTime('2026-11-07T09:00:00.000Z');
    expect(await said('mail')).toBe(`Last changed ${when} by the owner.`);
    expect(await said('team:nightly')).toBe(
      `Last changed ${when} by team:lead.`,
    );
  });

  /*
   * 1.6.0 (the owner, 2026-12-19, of a second job that was to be defined
   * only so that two runs could work at once: "cant we just allow
   * multiple runs of the same job in parallel?").
   */
  it('Runs at a Time: a job with more than one says how many of its runs work; Edit shows it and Set Job sends it when it was changed; what is no number goes to the server as typed', async () => {
    const list = jobs();
    list[1] = { ...list[1]!, max_runs: 3, running: 2 };
    const page = await open(list);
    // only the job that may have several says so, under its last run
    expect(
      text(job(page, 'team:nightly').querySelector('td.last .places')),
    ).toBe('2 of 3 running');
    expect(job(page, 'mail').querySelector('td.last .places')).toBeNull();
    // (the review before 1.6.0) one at a time now, and two still work:
    // the row says so
    const lowered = jobs();
    lowered[0] = { ...lowered[0]!, max_runs: 1, running: 2 };
    lowered[1] = { ...lowered[1]!, max_runs: 1, running: 1 };
    button(page, 'Refresh')!.click();
    await settle(fixture);
    load(lowered);
    await settle(fixture);
    expect(text(job(page, 'mail').querySelector('td.last .places'))).toBe(
      '2 of 1 running',
    );
    expect(
      job(page, 'team:nightly').querySelector('td.last .places'),
    ).toBeNull();
    // (the jobs as they were)
    button(page, 'Refresh')!.click();
    await settle(fixture);
    load(list);
    await settle(fixture);
    button(job(page, 'team:nightly'), 'Edit')!.click();
    await settle(fixture);
    const panel = form(page);
    expect(text(panel.querySelector('label[for="job-max-runs"]'))).toBe(
      'Runs at a Time',
    );
    expect(value(page, '#job-max-runs')).toBe('3');
    type(panel.querySelector('#job-max-runs'), ' 5 ');
    await settle(fixture);
    button(panel, 'Set Job')!.click();
    const put = http.expectOne('/v1/jobs/team%3Anightly');
    expect(put.request.body).toEqual({ max_runs: 5 });
    put.flush({ job: { ...list[1]!, max_runs: 5 } });
    await settle(fixture);
    load(list);
    await settle(fixture);
    // it keeps what was typed after a Set, as Time Limit and Run Cap do
    expect(value(page, '#job-max-runs')).toBe(' 5 ');
    // one at a time, also left empty
    for (const typed of ['1', '']) {
      button(job(page, 'team:nightly'), 'Edit')!.click();
      await settle(fixture);
      type(panel.querySelector('#job-max-runs'), typed);
      await settle(fixture);
      button(panel, 'Set Job')!.click();
      const one = http.expectOne('/v1/jobs/team%3Anightly');
      expect(one.request.body, typed).toEqual({ max_runs: 1 });
      one.flush({ job: list[1] });
      await settle(fixture);
      load(list);
      await settle(fixture);
    }
    // what is no number: the server says what it takes
    button(job(page, 'team:nightly'), 'Edit')!.click();
    await settle(fixture);
    type(panel.querySelector('#job-max-runs'), 'many');
    await settle(fixture);
    button(panel, 'Set Job')!.click();
    const bad = http.expectOne('/v1/jobs/team%3Anightly');
    expect(bad.request.body).toMatchObject({ max_runs: 'many' });
    apiError(
      bad,
      400,
      'bad_request',
      'max_runs is a whole number from 1 to 50',
    );
    await settle(fixture);
    expect(text(panel.querySelector('.errmsg'))).toBe(
      'max_runs is a whole number from 1 to 50',
    );
    expect(value(page, '#job-max-runs')).toBe('many');
  });

  it("Delete asks first, then deletes the job; its runs' history stays", async () => {
    const page = await open();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      button(job(page, 'mail'), 'Delete')!.click();
      expect(confirm).toHaveBeenCalledWith(
        "Delete job mail?\n\nIts runs' history stays.",
      );
      http.expectNone('/v1/jobs/mail');
      confirm.mockReturnValue(true);
      button(job(page, 'mail'), 'Delete')!.click();
      const del = http.expectOne('/v1/jobs/mail');
      expect(del.request.method).toBe('DELETE');
      del.flush({ deleted: 'mail' });
      await settle(fixture);
      load([jobs()[1]!]);
      await settle(fixture);
      expect(notice(page)).toBe('Deleted job mail.');
      expect(page.querySelector('tr[data-job="mail"]')).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  // 1.6.8 (the owner, 2026-12-23: a way to end a run, "implement that").
  it('Cancel Run asks for the reason, then ends a run that starts or works', async () => {
    const id = 'team:nightly:2026-11-08T03:00';
    const works: Run = {
      ...RUNS[1]!,
      id,
      state: 'running',
      reason: null,
      ended: null,
      session_kept: false,
    };
    const runs = [
      { ...works, id: 'team:nightly:2026-11-08T04:00', state: 'starting' },
      works,
      RUNS[1]!,
    ] as Run[];
    const page = await open(jobs(), runs);
    await show(page, 'team:nightly', runs);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    try {
      // one that has ended has no such button, one that starts has it
      expect(button(run(page, RUNS[1]!.id), 'Cancel Run')).toBeUndefined();
      expect(button(run(page, runs[0]!.id), 'Cancel Run')).toBeDefined();
      button(run(page, id), 'Cancel Run')!.click();
      expect(prompt).toHaveBeenCalledWith(
        `Cancel run ${id}?\n\nOK ends it now: its turn is interrupted, and ` +
          'no result comes. Its session is deleted, unless the job keeps ' +
          'its sessions.\n\nWhy (optional):',
        '',
      );
      http.expectNone((r) => r.url.endsWith('/cancel'));
      prompt.mockReturnValue(' the wrong brief ');
      button(run(page, id), 'Cancel Run')!.click();
      const post = http.expectOne(
        '/v1/runs/team%3Anightly%3A2026-11-08T03%3A00/cancel',
      );
      expect(post.request.method).toBe('POST');
      expect(post.request.body).toEqual({ text: 'the wrong brief' });
      const over = {
        ...works,
        state: 'cancelled',
        reason: 'by the owner: the wrong brief',
        ended: '2026-11-08T03:10:00.000Z',
      } as Run;
      post.flush({ run: over });
      await settle(fixture);
      load(jobs(), [runs[0]!, over, RUNS[1]!], 'team:nightly');
      await settle(fixture);
      expect(notice(page)).toBe(`Cancelled run ${id}.`);
      const row = run(page, id);
      expect(text(row.querySelector('.state'))).toBe('Cancelled');
      expect(text(row.querySelector('.reason'))).toBe(
        'by the owner: the wrong brief',
      );
      expect(button(row, 'Cancel Run')).toBeUndefined();
      // the button's click did not open the run
      expect(page.querySelector('tr.run-detail')).toBeNull();
      // nothing typed: no text is sent
      prompt.mockReturnValue('  ');
      button(run(page, runs[0]!.id), 'Cancel Run')!.click();
      const bare = http.expectOne((r) => r.url.endsWith('/cancel'));
      expect(bare.request.body).toEqual({});
      // it ended meanwhile: the server's words are shown
      apiError(bare, 409, 'run_over', 'the run is over: it succeeded');
      await settle(fixture);
      load(jobs(), runs, 'team:nightly');
      await settle(fixture);
      expect(text(page)).toContain('the run is over: it succeeded');
    } finally {
      prompt.mockRestore();
    }
  });

  // (the review before 1.6.8)
  it("Cancel Run says when the run's session is another agent's by now, and goes on", async () => {
    const works: Run = {
      ...RUNS[1]!,
      state: 'running',
      reason: null,
      ended: null,
      session_kept: false,
    };
    const page = await open(jobs(), [works]);
    await show(page, 'team:nightly', [works]);
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('');
    try {
      button(run(page, works.id), 'Cancel Run')!.click();
      http
        .expectOne((r) => r.url.endsWith('/cancel'))
        .flush({
          run: { ...works, state: 'cancelled' },
          session_agent: 'team:adopted',
        });
      await settle(fixture);
      load(jobs(), [{ ...works, state: 'cancelled' } as Run], 'team:nightly');
      await settle(fixture);
      expect(notice(page)).toBe(
        `Cancelled run ${works.id}. Its session is the agent team:adopted ` +
          'now, which goes on.',
      );
    } finally {
      prompt.mockRestore();
    }
  });

  it("Delete Session asks first, then deletes a failed run's kept session", async () => {
    const page = await open();
    await show(page, 'team:nightly');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const id = 'team:nightly:2026-11-08T02:00';
    try {
      expect(button(run(page, id), 'Delete Session')!.title).toBe(
        "The failed run's session, kept for you to look at",
      );
      button(run(page, id), 'Delete Session')!.click();
      expect(confirm).toHaveBeenCalledWith(`Delete the session of run ${id}?`);
      http.expectNone((r) => r.url.endsWith('/session'));
      confirm.mockReturnValue(true);
      button(run(page, id), 'Delete Session')!.click();
      const del = http.expectOne(
        '/v1/runs/team%3Anightly%3A2026-11-08T02%3A00/session',
      );
      expect(del.request.method).toBe('DELETE');
      del.flush({ deleted: 'ses_2' });
      await settle(fixture);
      load(
        jobs(),
        [RUNS[0]!, { ...RUNS[1]!, session_kept: false }],
        'team:nightly',
      );
      await settle(fixture);
      expect(notice(page)).toBe(`Deleted the session of run ${id}.`);
      expect(button(run(page, id), 'Delete Session')).toBeUndefined();
      // the button's click did not open the run
      expect(page.querySelector('tr.run-detail')).toBeNull();
    } finally {
      confirm.mockRestore();
    }
  });

  // 1.6.7: a failed run's session is kept for a day, then deleted.
  it("Delete Session's tooltip says until when the session is kept", async () => {
    const until = '2026-11-09T02:05:00.000Z';
    const runs = [RUNS[0]!, { ...RUNS[1]!, session_until: until }];
    const page = await open(jobs(), runs);
    await show(page, 'team:nightly', runs);
    expect(
      button(run(page, 'team:nightly:2026-11-08T02:00'), 'Delete Session')!
        .title,
    ).toBe(
      "The failed run's session, kept for you to look at until " +
        `${localTime(until)}; then Autocode deletes it`,
    );
  });

  it("a job's last run is a link: it opens the job's sub-row and that run in it, highlighted and in view; so does a link from another tab (?run=)", async () => {
    const page = await open();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      (job(page, 'mail').querySelector('a.run-link') as HTMLElement).click();
      await settle(fixture);
      const id = 'mail:2026-11-08T09:00';
      const runs = http.expectOne((r) => r.url === '/v1/runs');
      expect(runs.request.params.get('job')).toBe('mail');
      runs.flush({ runs: of(RUNS, 'mail') });
      http
        .expectOne(`/v1/runs/${encodeURIComponent(id)}`)
        .flush({ run: { ...RUNS[0]!, prompt: 'As sent.' } });
      await settle(fixture);
      expect(TestBed.inject(Router).url).toBe(`/?run=${id}`);
      expect(detail(page, 'mail')).not.toBeNull();
      const row = run(page, id);
      expect(row.classList).toContain('highlight');
      expect(row.getAttribute('aria-expanded')).toBe('true');
      expect(page.querySelector('tr.run-detail pre.prompt')!.textContent).toBe(
        'As sent.',
      );
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("a link to a run whose job is gone opens the deleted jobs' row and the run", async () => {
    Element.prototype.scrollIntoView = () => {};
    try {
      signedIn();
      const id = 'team:nightly:2026-11-08T02:00';
      await TestBed.inject(Router).navigateByUrl(`/?run=${id}`);
      fixture = TestBed.createComponent(JobsPage);
      await settle(fixture);
      load([jobs()[0]!]);
      await settle(fixture);
      http
        .expectOne(`/v1/runs/${encodeURIComponent(id)}`)
        .flush({ run: { ...RUNS[1]!, prompt: null } });
      await settle(fixture);
      const page = el(fixture);
      expect(detail(page, DELETED)).not.toBeNull();
      expect(run(page, id).classList).toContain('highlight');
      expect(page.querySelector('tr.run-detail')).not.toBeNull();
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('says when there are no jobs, and when a job has no runs', async () => {
    const page = await open([], []);
    expect(text(page.querySelector('table.jobs tbody'))).toBe(
      'No jobs yet. Set a Job above, or use autocode job set.',
    );
    expect(page.querySelector('table.runs')).toBeNull();
    fixture.componentInstance['refresh']();
    await settle(fixture);
    load(jobs(), []);
    await settle(fixture);
    await show(page, 'mail', []);
    expect(text(page.querySelector('table.runs tbody'))).toBe('No runs yet.');
  });

  it('Refresh reads the batches under the jobs too (1.8.0)', async () => {
    const page = await open();
    expect(http.match('/v1/batches').length).toBe(1);
    button(page.querySelector('.toolbar')!, 'Refresh')!.click();
    await settle(fixture);
    load();
    expect(http.match('/v1/batches').length).toBe(1);
  });

  it('an action on a batch reads the jobs again: its runs may have ended with it (1.8.0)', async () => {
    const page = await open();
    const panel = fixture.debugElement.query(By.directive(BatchesPanel))
      .componentInstance as BatchesPanel;
    panel.said.emit({ text: 'Cancelled batch b_1a2b3c4d.', failed: false });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Cancelled batch b_1a2b3c4d.',
    );
  });

  it('refreshes every 10 seconds, one refresh at a time', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(JobsPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      http.expectNone('/v1/jobs');
      await vi.advanceTimersByTimeAsync(1);
      const req = http.expectOne('/v1/jobs');
      http.expectOne((r) => r.url === '/v1/runs').flush({ runs: RUNS });
      http.expectOne('/v1/hosts').flush({ hosts: HOSTS });
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectNone('/v1/jobs');
      req.flush({ jobs: jobs() });
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      load();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });
});
