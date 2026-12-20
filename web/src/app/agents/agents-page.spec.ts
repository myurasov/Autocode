/*
 * Unit tests of the Agents page against a mocked server: the agents by machine,
 * IDs on one line and folders that wrap, the filter and a bad pattern, the
 * 10 s refresh (one at a time), editing a description, New token and
 * Unregister, each after a confirmation, each status's dot, Pause and Resume,
 * and Stop All (after a confirmation) and Resume All, with each action's
 * result in the toolbar and "Updated" in the footer; each agent's host, a link
 * to the Hosts page; the agent a link led to (?agent=): highlighted,
 * scrolled into view once, kept across the refresh, a filter that would hide
 * it cleared, or a line that says it is not there; and an agent in the error
 * state: its status, what is going on with its retries, and Retry; and
 * the small form that sets an agent's model and effort (1.4.0),
 * with both as lists of what OpenCode has on the agent's machine.
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  apiError,
  button,
  el,
  parts,
  choose,
  press,
  settle,
  setup,
  signedIn,
  text,
  type,
} from '../../testing/helpers';
import type { Agent, AgentError, CostNumbers, ModelsList } from '../api';
import { contains } from '../filter';
import {
  contextBar,
  contextParts,
  contextShort,
  localTime,
  tokensShort,
} from '../format';
import { modelVersion } from '../model';
import {
  AgentsPage,
  FILTER_DELAY_MS,
  pausedText,
  statusText,
  REFRESH_MS,
  retryState,
} from './agents-page';

const AGENTS: Agent[] = [
  {
    id: 'kaggle:lead',
    description: 'leads the team',
    status: 'idle',
    session: 'ses_lead',
    host: 'machine-a:1',
    machine: 'machine-a',
    directory: '/home/someone/kaggle',
    registered_at: '2026-10-28T10:00:00.000Z',
    last_active: '2026-10-28T11:30:00.000Z',
    model: 'prov/claude-opus-5-5',
    effort: 'high',
    cost: {
      today_usd: 1.5,
      total_usd: 12.3456,
      daily_usd: 2,
      left_usd: 0.5,
      context: 80_000,
      context_limit: 200_000,
      compact_at: 100_000,
      context_share: 80,
    },
  },
  {
    id: 'kaggle:worker',
    description: '',
    status: 'offline',
    session: 'ses_worker',
    host: 'laptop:1',
    machine: 'laptop',
    directory: '/Users/someone/work',
    registered_at: '2026-10-27T09:00:00.000Z',
    last_active: '2026-10-27T09:05:00.000Z',
  },
];

// What a model cell's tooltip says of a click on it (2026-12-06).
const SET_HINT = 'Click to set the model and effort';

describe('AgentsPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AgentsPage>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  function load(agents = AGENTS, match?: string, unregistered = false): void {
    const req = http.expectOne((r) => r.url === '/v1/agents');
    // what was typed, matched anywhere (the owner, 2026-11-17)
    expect(req.request.params.get('match')).toBe(
      match ? contains(match) : null,
    );
    expect(req.request.params.get('unregistered')).toBe(
      unregistered ? '1' : null,
    );
    req.flush({ agents });
  }

  async function open(agents = AGENTS): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(AgentsPage);
    load(agents);
    await settle(fixture);
    return el(fixture);
  }

  it('lists agents by machine with status, folder, session and local times (ISO in the tooltip)', async () => {
    const page = await open();
    expect(page.querySelector('h2')).toBeNull();
    expect(page.querySelector('td.machine')).toBeNull();
    // When the list last loaded: in the footer, the page's last item.
    expect(page.querySelector('.toolbar app-updated')).toBeNull();
    expect(page.lastElementChild!.tagName).toBe('FOOTER');
    expect(text(page.querySelector('footer'))).toBe('Updated 0s ago.');
    expect(text(page)).not.toContain('refreshes every');
    const machines = [
      ...page.querySelectorAll('table.agents tbody[data-machine]'),
    ];
    expect(machines.map((m) => m.getAttribute('data-machine'))).toEqual([
      'laptop',
      'machine-a',
    ]);
    expect(text(machines[0]!.querySelector('tr.group'))).toBe('laptop');
    expect(machines[0]!.querySelectorAll('tr[data-agent]').length).toBe(1);
    const lead = machines[1]!.querySelector('tr[data-agent="kaggle:lead"]')!;
    expect(text(lead.querySelector('td.id'))).toBe('kaggle:lead');
    expect(text(lead.querySelector('td.desc'))).toBe('leads the team');
    expect(text(lead.querySelector('td.status'))).toBe('idle');
    // idle: its own color (the owner, 2026-11-17)
    expect(lead.querySelector('.dot')!.classList).toContain('idle');
    expect(text(lead.querySelector('td.folder'))).toBe('/home/someone/kaggle');
    expect(text(lead.querySelector('td.session'))).toBe('ses_lead');
    const [registered, active] = [...lead.querySelectorAll('td.time')];
    expect(text(registered)).toBe(localTime('2026-10-28T10:00:00.000Z'));
    expect(active!.getAttribute('title')).toBe('2026-10-28T11:30:00.000Z');
    expect(text(active)).toBe(localTime('2026-10-28T11:30:00.000Z'));
    const worker = page.querySelector('tr[data-agent="kaggle:worker"]')!;
    expect(worker.querySelector('.dot')!.classList).toContain('off');
  });

  // The owner, 2026-11-08: Spend ("$1.50 today / $12.35 total") and Context
  // (its share of the compaction threshold) apart, both linking to the Costs
  // page; the agent's model.
  it("shows each agent's model, spend today and in total, and its context's share of the threshold", async () => {
    const page = await open();
    const row = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    // the model as "provider/model", its provider in grey (the owner,
    // 2026-11-17: "i want it like so: provider-slug-in-grey/model-slug");
    // no name in the tooltip, as OpenCode has none for it
    const model = row.querySelector('td.model')!;
    // its effort, the model's variant, after the model and an @ (1.4.0;
    // the owner, 2026-12-05: "i want model effotrts on all tabs to be
    // displayed not as separate col byt in model col after @ sign, like
    // nvidia-ih/aws/anthropic/bedrock-claude-opus-5-5@high, with @ greyed
    // out like provider name now"); before, a column of its own
    expect(text(model.querySelector('code'))).toBe('prov/claude-opus-5-5@high');
    const provider = model.querySelector('code .provider')!;
    expect(text(provider)).toBe('prov/');
    expect(provider.classList).toContain('muted');
    expect(text(model.querySelector('code .slug'))).toBe('claude-opus-5-5');
    const at = model.querySelector('code .at')!;
    expect(text(at)).toBe('@');
    expect(at.classList).toContain('muted');
    expect(text(model.querySelector('code .effort'))).toBe('high');
    expect(model.querySelector('code .effort')!.classList).not.toContain(
      'muted',
    );
    expect(model.getAttribute('title')).toBe(SET_HINT);
    expect(row.querySelector('td.effort')).toBeNull();
    // a click on Spend opens the Costs tab with this agent's row highlighted
    const spend = row.querySelector('td.spend')!;
    expect(text(spend)).toBe('$1.50 today / $12.35 total');
    expect(spend.querySelector('a')!.getAttribute('href')).toBe(
      '/costs?agent=kaggle:lead',
    );
    // the context, the threshold and the model's window, in K and M (the
    // owner, 2026-11-08)
    const context = row.querySelector('td.context')!;
    expect(text(context)).toBe('80K/100K/200K');
    expect(context.getAttribute('title')).toBe(
      '80,000 tokens now; compacted past 100,000 (agent.compact_at); the ' +
        "model's window 200,000",
    );
    // under the numbers a bar of the threshold's share (the owner,
    // 2026-11-09), amber from 75%, as the Costs tab's Daily Cap
    expect(context.firstElementChild!.className).toBe('numbers');
    // the numbers may break after a slash, and nowhere else: a cell that
    // must be narrow gives up width (the owner, 2026-11-17: the sort arrows'
    // room in the headings; the table must still fit 1280 px)
    const numbers = context.querySelector('.numbers')!;
    expect(
      [...numbers.querySelectorAll('.part')].map((e) => e.textContent),
    ).toEqual(['80K/', '100K/', '200K']);
    expect(numbers.querySelectorAll('.part + wbr').length).toBe(2);
    const bar = context.querySelector('.numbers + .bar') as HTMLElement;
    expect(bar.classList).toContain('near');
    expect(bar.classList).not.toContain('over');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('80%');
    // an agent with no cost or model yet: no bar
    const worker = page.querySelector('tr[data-agent="kaggle:worker"]')!;
    expect(text(worker.querySelector('td.spend'))).toBe('—');
    expect(text(worker.querySelector('td.context'))).toBe('—');
    expect(worker.querySelector('td.context .bar')).toBeNull();
    expect(text(worker.querySelector('td.model'))).toBe('—');
  });

  // The owner, 2026-11-09: "add bar under the context numbers on agents tab".
  // The owner, 2026-11-17: "why i see claude-agent/fable for this agent
  // (why it doesnt say fable 5.2)?"
  /*
   * 1.1.0-rc7: OpenCode records the model that was asked for; for a
   * claude-agent session the server also knows which model answered. The
   * tooltip says it; when it is another than the one asked for, a line
   * under the model says so.
   */
  it('says which model answered a claude-agent session: in the tooltip, and under the model when another was asked for', async () => {
    const base = {
      ...AGENTS[0]!,
      model: 'claude-agent/fable',
      model_name: 'Fable 5.2',
    };
    const page = await open([
      {
        ...base,
        id: 'a:same',
        answered_model: 'claude-fable-5-2',
        requested_model: 'claude-fable-5-2',
      },
      {
        ...base,
        id: 'a:other',
        answered_model: 'claude-opus-4-8',
        requested_model: 'claude-fable-5-2',
      },
      // an older transcript: no requested model, so nothing to compare
      { ...base, id: 'a:old', answered_model: 'claude-fable-5-2' },
      { ...base, id: 'a:none', answered_model: null, requested_model: null },
    ]);
    const cell = (id: string) =>
      page.querySelector(`tr[data-agent="${id}"] td.model`)!;
    expect(cell('a:same').getAttribute('title')).toBe(
      `Fable 5.2; answered by claude-fable-5-2\n${SET_HINT}`,
    );
    expect(cell('a:same').querySelector('.answered')).toBeNull();
    expect(cell('a:other').getAttribute('title')).toBe(
      'Fable 5.2; answered by claude-opus-4-8, not by claude-fable-5-2, ' +
        `which was asked for\n${SET_HINT}`,
    );
    expect(text(cell('a:other').querySelector('.answered'))).toBe(
      'answered by claude-opus-4-8',
    );
    expect(cell('a:old').getAttribute('title')).toBe(
      `Fable 5.2; answered by claude-fable-5-2\n${SET_HINT}`,
    );
    expect(cell('a:old').querySelector('.answered')).toBeNull();
    expect(cell('a:none').getAttribute('title')).toBe(`Fable 5.2\n${SET_HINT}`);
    expect(text(cell('a:none'))).toBe('claude-agent/fable@high (5.2)');
  });

  /*
   * 1.5.0 (the owner, 2026-12-12: "auto switch the model and/or provider
   * after X retries"): an agent that the model fallback moved to a
   * substitute says which model is its own, and since when it is away.
   */
  it('an agent that is away from its own model says so under its model, and since when in the tooltip', async () => {
    const page = await open([
      {
        ...AGENTS[0]!,
        id: 'a:away',
        model: 'anthropic/claude-opus-5-5',
        effort: 'high',
        home_model: 'gateway/claude-opus-5-5',
        home_effort: 'xhigh',
        away_since: '2026-12-12T20:02:00.000Z',
      },
      // its own model ran without an effort
      {
        ...AGENTS[0]!,
        id: 'a:plain',
        model: 'openai/gpt-5.5',
        effort: null,
        home_model: 'gateway/gpt-5.5',
        home_effort: null,
      },
      { ...AGENTS[0]!, id: 'a:home', model: 'gateway/claude-opus-5-5' },
    ]);
    const cell = (id: string) =>
      page.querySelector(`tr[data-agent="${id}"] td.model`)!;
    const away = cell('a:away').querySelector('.away')!;
    expect(text(away)).toBe('away from gateway/claude-opus-5-5@xhigh');
    expect(away.getAttribute('role')).toBe('note');
    expect(text(cell('a:away'))).toBe(
      'anthropic/claude-opus-5-5@high away from gateway/claude-opus-5-5@xhigh',
    );
    expect(cell('a:away').getAttribute('title')).toBe(
      'Its own model is gateway/claude-opus-5-5@xhigh: it runs on a ' +
        `substitute since ${localTime('2026-12-12T20:02:00.000Z')}, and ` +
        'goes back between turns once its own model works again (Model ' +
        `Fallback on the Settings tab)\n${SET_HINT}`,
    );
    expect(text(cell('a:plain').querySelector('.away'))).toBe(
      'away from gateway/gpt-5.5',
    );
    expect(cell('a:plain').getAttribute('title')).toBe(
      'Its own model is gateway/gpt-5.5: it runs on a substitute, and ' +
        'goes back between turns once its own model works again (Model ' +
        `Fallback on the Settings tab)\n${SET_HINT}`,
    );
    expect(cell('a:home').querySelector('.away')).toBeNull();
  });

  it('shows a model by its name where OpenCode has one, its ID in the tooltip; sorts by what shows', async () => {
    const named = {
      ...AGENTS[0]!,
      id: 'a:named',
      model: 'claude-agent/fable',
      model_name: 'Fable 5.2',
    };
    const plain = { ...AGENTS[0]!, id: 'a:plain', model: 'zeta/alpha-1' };
    const deep = {
      ...AGENTS[0]!,
      id: 'a:deep',
      model: 'hub/aws/anthropic/m-1',
    };
    const page = await open([named, plain, deep]);
    const cell = (id: string) =>
      page.querySelector(`tr[data-agent="${id}"] td.model`)!;
    // a named model reads as the others do; its name is the tooltip. A
    // claude-agent model, whose ID has no version, shows the one in its name
    // (the owner, 2026-11-17: "for claude-agent provider also add version in
    // (), like claude-agent/fable (5.2)")
    expect(text(cell('a:named'))).toBe('claude-agent/fable@high (5.2)');
    expect(text(cell('a:named').querySelector('code .version'))).toBe('(5.2)');
    expect(text(cell('a:named').querySelector('.provider'))).toBe(
      'claude-agent/',
    );
    expect(text(cell('a:named').querySelector('.slug'))).toBe('fable');
    expect(cell('a:named').getAttribute('title')).toBe(
      `Fable 5.2\n${SET_HINT}`,
    );
    expect(text(cell('a:plain'))).toBe('zeta/alpha-1@high');
    expect(cell('a:plain').getAttribute('title')).toBe(SET_HINT);
    // only that provider's, and only with a name that has a version
    expect(modelVersion('claude-agent/fable', 'Fable 5.2')).toBe('5.2');
    expect(modelVersion('claude-agent/opus', 'Opus 5.5 (1M context)')).toBe(
      '5.5',
    );
    expect(modelVersion('claude-agent/fable', 'Fable')).toBe('');
    expect(modelVersion('claude-agent/fable', null)).toBe('');
    expect(modelVersion('zeta/alpha', 'Alpha 1.5')).toBe('');
    expect(modelVersion('hub/claude-agent/fable', 'Fable 5.2')).toBe('');
    // the provider is the ID's path before its last part; it may break
    // after its slashes, the model after its hyphens
    const provider = cell('a:deep').querySelector('.provider')!;
    expect(text(provider)).toBe('hub/aws/anthropic/');
    expect(provider.querySelectorAll('wbr').length).toBe(2);
    expect(text(cell('a:deep').querySelector('.slug'))).toBe('m-1');
    // by Model: by what shows, the provider first
    const heading = [...page.querySelectorAll('thead th')].find(
      (th) => text(th) === 'Model',
    ) as HTMLElement;
    heading.click();
    await settle(fixture);
    expect(
      [...page.querySelectorAll('tr[data-agent]')].map((r) =>
        r.getAttribute('data-agent'),
      ),
    ).toEqual(['a:named', 'a:deep', 'a:plain']);
  });

  it("the context's bar: its share of the threshold (amber from 75%, red from 100%, full at most); else of the window", () => {
    const k = (over: Partial<CostNumbers>): CostNumbers => ({
      today_usd: 0,
      total_usd: 0,
      daily_usd: 'off',
      left_usd: null,
      context: 50_000,
      context_limit: 200_000,
      compact_at: 100_000,
      context_share: 50,
      ...over,
    });
    expect(contextBar(k({}))).toEqual({ width: 50, near: false, over: false });
    expect(contextBar(k({ context: 75_000, context_share: 75 }))).toEqual({
      width: 75,
      near: true,
      over: false,
    });
    // past the threshold: a full bar, red
    expect(contextBar(k({ context: 109_900, context_share: 109.9 }))).toEqual({
      width: 100,
      near: true,
      over: true,
    });
    // no threshold (agent.compact_at off): the window's share, never amber or
    // red
    expect(
      contextBar(
        k({ context: 180_000, compact_at: null, context_share: null }),
      ),
    ).toEqual({ width: 90, near: false, over: false });
    // neither: no bar; nor before the first step
    expect(
      contextBar(
        k({ compact_at: null, context_share: null, context_limit: null }),
      ),
    ).toBeNull();
    expect(contextBar(k({ context: null, context_share: null }))).toBeNull();
  });

  // The owner, 2026-11-09: a group's heading folds and opens it, kept per
  // group; at most 25 rows a group, then "...".
  it('a click on a machine folds and opens its group, kept for the next visit', async () => {
    let page = await open();
    const heading = () =>
      page.querySelector(
        'tbody[data-machine="machine-a"] tr.group th',
      ) as HTMLElement;
    const rowsOf = () =>
      page.querySelectorAll('tbody[data-machine="machine-a"] tr[data-agent]')
        .length;
    expect(rowsOf()).toBe(1);
    heading().click();
    await settle(fixture);
    expect(rowsOf()).toBe(0);
    expect(heading().getAttribute('aria-expanded')).toBe('false');
    // the other group stays open
    expect(
      page.querySelectorAll('tbody[data-machine="laptop"] tr[data-agent]')
        .length,
    ).toBe(1);
    fixture.destroy();
    page = await open();
    expect(rowsOf()).toBe(0);
    heading().click();
    await settle(fixture);
    expect(rowsOf()).toBe(1);
  });

  it('shows at most 25 agents a machine, then a "..." row for 25 more', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...AGENTS[0]!,
      id: `team:a${String(i).padStart(2, '0')}`,
    }));
    const page = await open(many);
    const rows = () =>
      page.querySelectorAll('tbody[data-machine="machine-a"] tr[data-agent]');
    expect(rows().length).toBe(25);
    const more = page.querySelector(
      'tbody[data-machine="machine-a"] tr.more-rows',
    )!;
    expect(more.querySelector('td')!.getAttribute('colspan')).toBe('13');
    (more.querySelector('td') as HTMLElement).click();
    await settle(fixture);
    expect(rows().length).toBe(30);
    expect(
      page.querySelector('tbody[data-machine="machine-a"] tr.more-rows'),
    ).toBeNull();
  });

  it('tokens in K and M; the context without a threshold, or without a window', () => {
    expect(tokensShort(853_916)).toBe('854K');
    expect(tokensShort(999)).toBe('999');
    expect(tokensShort(1_000)).toBe('1K');
    expect(tokensShort(999_499)).toBe('999K');
    expect(tokensShort(999_500)).toBe('1M');
    expect(tokensShort(1_000_000)).toBe('1M');
    expect(tokensShort(1_048_576)).toBe('1.0M');
    expect(tokensShort(2_500_000)).toBe('2.5M');
    const k = (over: Partial<CostNumbers>): CostNumbers => ({
      today_usd: 0,
      total_usd: 0,
      daily_usd: 'off',
      left_usd: null,
      context: 853_916,
      context_limit: 1_000_000,
      compact_at: 777_000,
      context_share: 109.9,
      ...over,
    });
    expect(contextShort(k({}))).toBe('854K/777K/1M');
    // no threshold (agent.compact_at off): the context and the window
    expect(contextShort(k({ compact_at: null, context_share: null }))).toBe(
      '854K/1M',
    );
    // no window known: the context and the threshold
    expect(contextShort(k({ context_limit: null }))).toBe('854K/777K');
    expect(contextShort(k({ context: null }))).toBe('—');
    // its parts, each kept whole: a number with the slash after it
    expect(contextParts(k({}))).toEqual(['854K/', '777K/', '1M']);
    expect(contextParts(k({ compact_at: null, context_share: null }))).toEqual([
      '854K/',
      '1M',
    ]);
    expect(contextParts(k({ context: null }))).toEqual(['—']);
  });

  // The owner, 2026-11-08: an Unregistered box right of the filter, off by
  // default, asks for the gone agents too; a link to one turns it on.
  const GONE: Agent = {
    id: 'old:one',
    registered: false,
    description: '',
    status: 'unregistered',
    machine: 'machine-a',
    last_active: '2026-10-27T09:05:00.000Z',
    cost: {
      today_usd: 0,
      total_usd: 3.5,
      daily_usd: 'off',
      left_usd: null,
      context: null,
      context_limit: null,
      compact_at: null,
      context_share: null,
    },
  };

  it('the Unregistered box, right of the filter and off by default, shows the gone agents too', async () => {
    const page = await open();
    const box = page.querySelector(
      '.toolbar #show-unregistered',
    ) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.checked).toBe(false);
    expect(text(box.closest('label'))).toBe('Unregistered');
    // right after the filter field
    expect(box.closest('label')!.previousElementSibling!.id).toBe('match');
    box.click();
    await settle(fixture);
    load([...AGENTS, GONE], undefined, true);
    await settle(fixture);
    const gone = page.querySelector('tr[data-agent="old:one"]')!;
    // dimmed, as on Costs
    expect(gone.classList).toContain('gone');
    expect(text(gone.querySelector('td.status'))).toBe('unregistered');
    expect(gone.querySelector('td.status .dot')).toBeNull();
    // nothing to do with a gone agent
    expect(gone.querySelectorAll('td.actions button').length).toBe(0);
    expect(text(gone.querySelector('td.spend'))).toBe(
      '$0.00 today / $3.50 total',
    );
  });

  it('a link to an unregistered agent turns the box on and highlights it', async () => {
    signedIn();
    await TestBed.inject(Router).navigateByUrl(
      '/?agent=old:one&unregistered=1',
    );
    fixture = TestBed.createComponent(AgentsPage);
    await settle(fixture);
    load([...AGENTS, GONE], undefined, true);
    await settle(fixture);
    const page = el(fixture);
    expect(
      (page.querySelector('#show-unregistered') as HTMLInputElement).checked,
    ).toBe(true);
    expect(page.querySelector('tr[data-agent="old:one"]')!.classList).toContain(
      'highlight',
    );
  });

  it("shows each agent's host after its status, a link to the Hosts page", async () => {
    signedIn();
    fixture = TestBed.createComponent(AgentsPage);
    load([AGENTS[0]!, { ...AGENTS[1]!, host: undefined }]);
    await settle(fixture);
    const page = el(fixture);
    expect(
      [...page.querySelectorAll('table.agents thead th')].map((th) => text(th)),
    ).toEqual([
      'ID',
      'Description',
      'Status',
      'Model',
      'Spend',
      'Context',
      'Host',
      'Folder',
      'Session',
      'Registered',
      'Last Active',
      '',
    ]);
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    expect(
      lead.querySelector(
        'td.status + td.model + td.spend + td.context + td.host',
      ),
    ).not.toBeNull();
    const link = lead.querySelector('td.host a.id-link')!;
    expect(link.getAttribute('href')).toBe('/hosts?host=machine-a:1');
    expect(parts(link.querySelector('code'))).toEqual(['machine-a:', '1']);
    // The agent's own ID is not a link here.
    expect(lead.querySelector('td.id a')).toBeNull();
    const worker = page.querySelector('tr[data-agent="kaggle:worker"]')!;
    expect(text(worker.querySelector('td.host'))).toBe('—');
    expect(worker.querySelector('td.host a')).toBeNull();
    expect(
      page.querySelector('table.agents tr.group th')!.getAttribute('colspan'),
    ).toBe('13');
  });

  /*
   * The page reads the agent to highlight from its address; jsdom has no
   * scrolling, so scrollIntoView is a spy here.
   */
  async function arrive(url: string, agents = AGENTS): Promise<HTMLElement> {
    signedIn();
    await TestBed.inject(Router).navigateByUrl(url);
    fixture = TestBed.createComponent(AgentsPage);
    load(agents);
    await settle(fixture);
    return el(fixture);
  }

  describe('the agent a link led to', () => {
    const scroll = vi.fn();
    beforeEach(() => {
      scroll.mockClear();
      Element.prototype.scrollIntoView = scroll;
    });
    afterEach(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it('is highlighted and scrolled into view, centred, once; it stays highlighted across the refresh', async () => {
      const page = await arrive('/?agent=kaggle:worker');
      const row = (id: string) => page.querySelector(`tr[data-agent="${id}"]`)!;
      expect(row('kaggle:worker').classList).toContain('highlight');
      expect(page.querySelectorAll('tr.highlight').length).toBe(1);
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(row('kaggle:worker'));
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
      expect(page.querySelector('p.missing')).toBeNull();
      button(page, 'Refresh')!.click();
      load();
      await settle(fixture);
      expect(row('kaggle:worker').classList).toContain('highlight');
      expect(scroll).toHaveBeenCalledTimes(1);
      // A link to another agent while on the page: that one now.
      await TestBed.inject(Router).navigateByUrl('/?agent=kaggle:lead');
      await settle(fixture);
      expect(row('kaggle:lead').classList).toContain('highlight');
      expect(row('kaggle:worker').classList).not.toContain('highlight');
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(scroll.mock.contexts[1]).toBe(row('kaggle:lead'));
      // The tab itself (no agent in the address): nothing highlighted.
      await TestBed.inject(Router).navigateByUrl('/');
      await settle(fixture);
      expect(page.querySelector('tr.highlight')).toBeNull();
    });

    it('says so when the agent is not there now', async () => {
      const page = await arrive('/?agent=kaggle:gone');
      expect(text(page.querySelector('p.missing'))).toBe(
        'No agent kaggle:gone now.',
      );
      expect(page.querySelector('tr.highlight')).toBeNull();
      expect(scroll).not.toHaveBeenCalled();
    });

    it('clears a filter that would hide it, and keeps one that shows it', async () => {
      const page = await arrive('/');
      const input = page.querySelector('#match') as HTMLInputElement;
      type(input, 'kaggle:lead');
      press(input, 'Enter');
      load([AGENTS[0]!], 'kaggle:lead');
      await settle(fixture);
      await TestBed.inject(Router).navigateByUrl('/?agent=kaggle:worker');
      await settle(fixture);
      load();
      await settle(fixture);
      expect(input.value).toBe('');
      expect(
        page.querySelector('tr[data-agent="kaggle:worker"]')!.classList,
      ).toContain('highlight');

      type(input, 'kaggle:*');
      press(input, 'Enter');
      load(AGENTS, 'kaggle:*');
      await settle(fixture);
      await TestBed.inject(Router).navigateByUrl('/?agent=kaggle:lead');
      await settle(fixture);
      http.expectNone((r) => r.url === '/v1/agents');
      expect(input.value).toBe('kaggle:*');
      expect(
        page.querySelector('tr[data-agent="kaggle:lead"]')!.classList,
      ).toContain('highlight');
    });
  });

  it('breaks IDs, hosts, sessions and machine names only after ":" or "_"; a folder wraps after "/" (the text stays the same)', async () => {
    const page = await open();
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    const code = (cell: string) => lead.querySelector(`td.${cell} code`)!;
    // An ID may break only right after a ":" or "_" (the owner, 2026-11-03).
    for (const cell of ['id', 'host', 'session'])
      expect(lead.querySelector(`td.${cell}`)!.classList, cell).toContain(
        'id-like',
      );
    expect(parts(code('id'))).toEqual(['kaggle:', 'lead']);
    expect(parts(code('session'))).toEqual(['ses_', 'lead']);
    // The agent's ID breaks only at its punctuation; the host and the
    // session may break anywhere (the owner, 2026-11-23).
    expect(code('id').classList).toContain('agent-id');
    for (const cell of ['host', 'session'])
      expect(code(cell).classList, cell).not.toContain('agent-id');
    expect(code('session').textContent).toBe('ses_lead');
    const machine = page.querySelector('table.agents tr.group th')!;
    expect(machine.classList).toContain('id-like');
    expect(parts(machine)).toEqual(['laptop']);
    // Not IDs: they wrap as before.
    for (const cell of ['desc', 'status', 'folder', 'time'])
      expect(lead.querySelector(`td.${cell}`)!.classList, cell).not.toContain(
        'id-like',
      );
    expect(code('folder').innerHTML).toBe(
      '/<wbr>home/<wbr>someone/<wbr>kaggle',
    );
    expect(code('folder').textContent).toBe('/home/someone/kaggle');
    // A time wraps between its date, its clock and its zone (the owner,
    // 2026-11-09: the Agents table fits a laptop).
    const time = lead.querySelector('td.time')!;
    const [date, clock, zone] = localTime('2026-10-28T10:00:00.000Z').split(
      ' ',
    );
    expect(zone).toBeTruthy();
    expect(
      [...time.querySelectorAll('span')].map((s) => s.textContent),
    ).toEqual([date, clock, zone]);
  });

  // The owner, 2026-11-17: "treat filters as if * is added before and after
  // what is typed".
  it('matches what is typed anywhere in an ID; the field and the address keep it as typed', async () => {
    const page = await open();
    const input = page.querySelector('#match') as HTMLInputElement;
    type(input, 'lead');
    press(input, 'Enter');
    load([AGENTS[0]!], 'lead');
    await settle(fixture);
    expect(input.value).toBe('lead');
    expect(
      [...page.querySelectorAll('table.agents tr[data-agent]')].map((r) =>
        r.getAttribute('data-agent'),
      ),
    ).toEqual(['kaggle:lead']);
  });

  it('filters by pattern on Enter and on Refresh, and shows a bad pattern error', async () => {
    const page = await open();
    const input = page.querySelector('#match');
    type(input, 'kaggle:lead,x:*');
    press(input, 'Enter');
    load([AGENTS[0]!], 'kaggle:lead,x:*');
    await settle(fixture);
    expect(
      page.querySelectorAll('table.agents tbody tr[data-agent]').length,
    ).toBe(1);

    type(input, 'a b');
    button(page, 'Refresh')!.click();
    const req = http.expectOne((r) => r.url === '/v1/agents');
    expect(req.request.params.get('match')).toBe('*a b*');
    apiError(
      req,
      400,
      'bad_pattern',
      'a pattern is one or more IDs with * wildcards',
    );
    await settle(fixture);
    expect(text(page.querySelector('.errmsg'))).toContain(
      'a pattern is one or more IDs',
    );

    type(input, 'nobody:*');
    press(input, 'Enter');
    load([], 'nobody:*');
    await settle(fixture);
    expect(text(page.querySelector('table.agents tbody'))).toBe(
      'No agent matches nobody:*.',
    );
  });

  it('applies the filter as the owner types, a second after the last key', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(AgentsPage);
      load();
      await vi.advanceTimersByTimeAsync(0);
      const input = el(fixture).querySelector('#match');
      type(input, 'kag');
      await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS - 400);
      type(input, 'kaggle:*');
      await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS - 1);
      http.expectNone((r) => r.url === '/v1/agents');
      await vi.advanceTimersByTimeAsync(1);
      load([AGENTS[0]!], 'kaggle:*');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(button(el(fixture), 'Show All')!.classList).not.toContain('small');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('refreshes every 10 seconds, one refresh at a time', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(AgentsPage);
      load();
      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      http.expectNone((r) => r.url === '/v1/agents');
      await vi.advanceTimersByTimeAsync(1);
      const agents = http.expectOne((r) => r.url === '/v1/agents');
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectNone((r) => r.url === '/v1/agents');
      agents.flush({ agents: AGENTS });
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      load();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  // The owner, 2026-11-17: "instead of edit button on agents tab, edit on
  // click to description cell".
  it('admin edits a description by a click on its cell; there is no Edit button', async () => {
    const page = await open();
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    expect(button(lead, 'Edit')).toBeUndefined();
    const cell = lead.querySelector('td.desc') as HTMLElement;
    expect(cell.getAttribute('title')).toBe('Click to edit the description');
    expect(cell.getAttribute('tabindex')).toBe('0');
    cell.click();
    await settle(fixture);
    const input = lead.querySelector(
      'input[aria-label="Description"]',
    ) as HTMLInputElement;
    expect(input.value).toBe('leads the team');
    expect(document.activeElement).toBe(input);
    // a click in the field does not start over
    input.click();
    await settle(fixture);
    type(
      lead.querySelector('input[aria-label="Description"]'),
      'runs the show',
    );
    button(lead, 'Save')!.click();
    const req = http.expectOne('/v1/agents/kaggle%3Alead');
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ description: 'runs the show' });
    req.flush({ agent: { ...AGENTS[0], description: 'runs the show' } });
    await settle(fixture);
    expect(
      text(page.querySelector('tr[data-agent="kaggle:lead"] td.desc')),
    ).toBe('runs the show');
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Saved the description of kaggle:lead.',
    );
  });

  it('an empty description edits too, by Enter on its cell; Escape goes back unchanged', async () => {
    const page = await open();
    const worker = page.querySelector('tr[data-agent="kaggle:worker"]')!;
    const cell = worker.querySelector('td.desc') as HTMLElement;
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    const input = worker.querySelector(
      'input[aria-label="Description"]',
    ) as HTMLInputElement;
    type(input, 'changed');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle(fixture);
    expect(worker.querySelector('input[aria-label="Description"]')).toBeNull();
    expect(text(worker.querySelector('td.desc'))).toBe('');
    http.expectNone('/v1/agents/kaggle%3Aworker');
  });

  // The review before 1.0.0: Cancel's click reached the cell, which opened
  // the editor again.
  it('Cancel goes back unchanged, by a click and by Enter on it; a save leaves the editor', async () => {
    const page = await open();
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    const cell = lead.querySelector('td.desc') as HTMLElement;
    const field = () => lead.querySelector('input[aria-label="Description"]');
    cell.click();
    await settle(fixture);
    type(field(), 'changed');
    button(lead, 'Cancel')!.click();
    await settle(fixture);
    expect(field()).toBeNull();
    expect(text(cell)).toBe('leads the team');
    // the cell has the focus again, so Enter edits once more
    expect(document.activeElement).toBe(cell);
    // Enter on Cancel: the key starts no edit, and its click cancels
    cell.click();
    await settle(fixture);
    const cancel = button(lead, 'Cancel')!;
    cancel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    cancel.click();
    await settle(fixture);
    expect(field()).toBeNull();
    // Save's click does not start over either
    cell.click();
    await settle(fixture);
    type(field(), 'changed');
    button(lead, 'Save')!.click();
    http
      .expectOne('/v1/agents/kaggle%3Alead')
      .flush({ agent: { ...AGENTS[0], description: 'changed' } });
    await settle(fixture);
    expect(field()).toBeNull();
    expect(text(cell)).toBe('changed');
    expect(document.activeElement).toBe(cell);
  });

  // The review before 1.0.0: a refresh that moved the edited row took the
  // focus out of its field, without a word.
  it('keeps the rows where they are while a description is edited; the order applies after', async () => {
    const one = {
      ...AGENTS[0]!,
      id: 'a:one',
      last_active: '2026-10-28T11:00:00.000Z',
    };
    const two = {
      ...AGENTS[0]!,
      id: 'a:two',
      last_active: '2026-10-28T10:00:00.000Z',
    };
    const page = await open([one, two]);
    const order = () =>
      [...page.querySelectorAll('tr[data-agent]')].map((r) =>
        r.getAttribute('data-agent'),
      );
    expect(order()).toEqual(['a:one', 'a:two']);
    const row = page.querySelector('tr[data-agent="a:two"]')!;
    (row.querySelector('td.desc') as HTMLElement).click();
    await settle(fixture);
    const field = row.querySelector(
      'input[aria-label="Description"]',
    ) as HTMLInputElement;
    type(field, 'half typed');
    // a:two worked since: by Last Active it is now the first
    button(page, 'Refresh')!.click();
    load([one, { ...two, last_active: '2026-10-28T12:00:00.000Z' }]);
    await settle(fixture);
    expect(order()).toEqual(['a:one', 'a:two']);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('half typed');
    // Escape: the table's order again
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle(fixture);
    expect(order()).toEqual(['a:two', 'a:one']);
  });

  // The review before 1.0.0: a refresh sent before an action answered after
  // the refresh that followed it, and put the old list back.
  it('an older answer does not replace a newer list', async () => {
    const page = await open();
    const lead = () => page.querySelector('tr[data-agent="kaggle:lead"]')!;
    button(page, 'Refresh')!.click();
    const slow = http.expectOne((r) => r.url === '/v1/agents');
    button(lead(), 'Pause')!.click();
    const paused = { ...AGENTS[0]!, status: 'paused', paused: 'owner' };
    http.expectOne('/v1/agents/kaggle%3Alead/pause').flush({ agent: paused });
    await settle(fixture);
    load([paused, AGENTS[1]!]);
    await settle(fixture);
    expect(text(lead().querySelector('td.status'))).toBe('paused');
    // the answer from before the pause
    slow.flush({ agents: AGENTS });
    await settle(fixture);
    expect(text(lead().querySelector('td.status'))).toBe('paused');
  });

  it("an unregistered agent's description does not edit", async () => {
    const page = await open([{ ...AGENTS[0]!, registered: false }]);
    const cell = page.querySelector(
      'tr[data-agent="kaggle:lead"] td.desc',
    ) as HTMLElement;
    expect(cell.getAttribute('tabindex')).toBeNull();
    cell.click();
    await settle(fixture);
    expect(cell.querySelector('input')).toBeNull();
  });

  // The owner, 2026-11-17: sorting by a heading; newest first by date.
  it('sorts within each machine, by Last Active by default; machines stay in name order', async () => {
    const at = (h: number) => new Date(Date.UTC(2026, 10, 1, h)).toISOString();
    const list: Agent[] = [
      { ...AGENTS[0]!, id: 'm:old', machine: 'm', last_active: at(1) },
      { ...AGENTS[0]!, id: 'm:new', machine: 'm', last_active: at(9) },
      { ...AGENTS[0]!, id: 'm:mid', machine: 'm', last_active: at(5) },
      { ...AGENTS[1]!, id: 'a:one', machine: 'a', last_active: at(2) },
    ];
    const page = await open(list);
    const order = () =>
      [...page.querySelectorAll('table.agents tbody')].map((g) => [
        g.getAttribute('data-machine'),
        ...[...g.querySelectorAll('tr[data-agent]')].map((r) =>
          r.getAttribute('data-agent'),
        ),
      ]);
    expect(order()).toEqual([
      ['a', 'a:one'],
      ['m', 'm:new', 'm:mid', 'm:old'],
    ]);
    const heads = [...page.querySelectorAll('table.agents thead th')];
    const sortable = heads
      .filter((h) => h.querySelector('button.sort'))
      .map((h) => text(h));
    expect(sortable).toEqual([
      'ID',
      'Description',
      'Status',
      'Model',
      'Spend',
      'Context',
      'Host',
      'Folder',
      'Session',
      'Registered',
      'Last Active',
    ]);
    const byId = heads.find((h) => text(h) === 'ID')!;
    (byId.querySelector('button.sort') as HTMLButtonElement).click();
    await settle(fixture);
    expect(order()).toEqual([
      ['a', 'a:one'],
      ['m', 'm:mid', 'm:new', 'm:old'],
    ]);
  });

  it('admin rotates a token and unregisters, each after a confirmation', async () => {
    const page = await open();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    button(lead, 'New Token')!.click();
    button(lead, 'Unregister')!.click();
    expect(confirm).toHaveBeenCalledTimes(2);
    http.expectNone('/v1/agents/kaggle%3Alead/token/rotate');
    http.expectNone('/v1/agents/kaggle%3Alead');

    confirm.mockReturnValue(true);
    button(lead, 'New Token')!.click();
    const rotate = http.expectOne('/v1/agents/kaggle%3Alead/token/rotate');
    expect(rotate.request.method).toBe('POST');
    rotate.flush({ rotated: true, agent: 'kaggle:lead', session: 'ses_lead' });
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'kaggle:lead has a new token.',
    );

    button(lead, 'Unregister')!.click();
    const del = http.expectOne('/v1/agents/kaggle%3Alead');
    expect(del.request.method).toBe('DELETE');
    del.flush({ unregistered: 'kaggle:lead' });
    await settle(fixture);
    expect(page.querySelector('tr[data-agent="kaggle:lead"]')).toBeNull();
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Unregistered kaggle:lead.',
    );
    confirm.mockRestore();
  });

  // idle in a color of its own since the owner, 2026-11-17 ("mak idle status
  // dot different color than green"): it was green, as working is
  it('shows each status with its dot: idle sky blue, working green, paused amber, offline red, error pink-red', async () => {
    signedIn();
    fixture = TestBed.createComponent(AgentsPage);
    const statuses = ['idle', 'working', 'paused', 'offline', 'error'];
    load(
      statuses.map((status) => ({
        ...AGENTS[0]!,
        id: `s:${status}`,
        status,
        paused: status === 'paused' ? 'owner' : '',
      })),
    );
    await settle(fixture);
    const row = (status: string) =>
      el(fixture).querySelector(`tr[data-agent="s:${status}"]`)!;
    const dots = statuses.map((s) => [
      ...row(s).querySelector('td.status .dot')!.classList,
    ]);
    expect(dots).toEqual([
      ['dot', 'idle'],
      ['dot', 'ok'],
      ['dot', 'warn'],
      ['dot', 'off'],
      ['dot', 'err'],
    ]);
    expect(
      statuses.map((s) => text(row(s).querySelector('td.status'))),
    ).toEqual(statuses);
    expect(
      row('paused').querySelector('td.status')!.getAttribute('title'),
    ).toBe('Paused by the owner');
    expect(row('idle').querySelector('td.status')!.getAttribute('title')).toBe(
      null,
    );
  });

  it('admin pauses and resumes an agent, and the list refreshes after each', async () => {
    const page = await open();
    const lead = () => page.querySelector('tr[data-agent="kaggle:lead"]')!;
    expect(button(lead(), 'Resume')).toBeUndefined();
    button(lead(), 'Pause')!.click();
    const pause = http.expectOne('/v1/agents/kaggle%3Alead/pause');
    expect(pause.request.method).toBe('POST');
    const paused = { ...AGENTS[0]!, status: 'paused', paused: 'owner' };
    pause.flush({ agent: paused });
    await settle(fixture);
    load([paused, AGENTS[1]!]);
    await settle(fixture);
    expect(text(lead().querySelector('td.status'))).toBe('paused');
    expect(button(lead(), 'Pause')).toBeUndefined();
    // The result shows in the toolbar, right after its buttons, not on a line
    // of its own.
    const toolbar = page.querySelector('.toolbar')!;
    const notice = toolbar.querySelector('.notice')!;
    expect(text(notice)).toBe('Paused kaggle:lead.');
    expect(
      button(toolbar, 'Resume All')!.nextElementSibling!.contains(notice),
    ).toBe(true);
    expect(page.querySelector('p.notice')).toBeNull();

    button(lead(), 'Resume')!.click();
    const resume = http.expectOne('/v1/agents/kaggle%3Alead/resume');
    expect(resume.request.method).toBe('POST');
    resume.flush({ agent: AGENTS[0] });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(lead().querySelector('td.status'))).toBe('idle');
    expect(button(lead(), 'Pause')).toBeDefined();
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Resumed kaggle:lead.',
    );
  });

  it('says who paused an agent: the owner, Stop All, or its daily cost cap', () => {
    const paused = (by: string) => pausedText({ ...AGENTS[0]!, paused: by });
    expect(paused('')).toBe('');
    expect(paused('owner')).toBe('Paused by the owner');
    expect(paused('stop-all')).toBe('Paused by Stop All');
    expect(paused('cap')).toBe('Paused by its daily cost cap');
  });

  it('1.6.1: a paused agent whose turn still runs says so; every other status is its word', async () => {
    const said = (status: string, busy?: boolean) =>
      statusText({ ...AGENTS[0]!, status, busy });
    expect(said('paused', true)).toBe('paused (a turn runs)');
    expect(said('paused', false)).toBe('paused');
    expect(said('paused')).toBe('paused');
    expect(said('waiting', true)).toBe('waiting');
    expect(said('working', true)).toBe('working');
    expect(said('offline', true)).toBe('offline');
    expect(said('idle', false)).toBe('idle');
    // in the row
    signedIn();
    fixture = TestBed.createComponent(AgentsPage);
    load([
      { ...AGENTS[0]!, status: 'paused', paused: 'owner', busy: true },
      { ...AGENTS[1]!, status: 'paused', paused: 'owner', busy: false },
    ]);
    await settle(fixture);
    const cell = (id: string) =>
      text(el(fixture).querySelector(`tr[data-agent="${id}"] td.status`));
    expect(cell('kaggle:lead')).toBe('paused (a turn runs)');
    expect(cell('kaggle:worker')).toBe('paused');
  });

  it('an offline agent that is paused offers Resume', async () => {
    signedIn();
    fixture = TestBed.createComponent(AgentsPage);
    load([{ ...AGENTS[1]!, paused: 'stop-all' }]);
    await settle(fixture);
    const row = el(fixture).querySelector('tr[data-agent="kaggle:worker"]')!;
    expect(text(row.querySelector('td.status'))).toBe('offline');
    expect(row.querySelector('td.status')!.getAttribute('title')).toBe(
      'Paused by Stop All',
    );
    expect(button(row, 'Resume')).toBeDefined();
    expect(button(row, 'Pause')).toBeUndefined();
  });

  it('admin stops all after a confirmation and resumes all, and the list refreshes after each', async () => {
    const page = await open();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    button(page.querySelector('.toolbar')!, 'Stop All')!.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toContain('interrupt');
    http.expectNone('/v1/stop-all');

    confirm.mockReturnValue(true);
    button(page, 'Stop All')!.click();
    const stop = http.expectOne('/v1/stop-all');
    expect(stop.request.method).toBe('POST');
    stop.flush({
      paused: ['kaggle:lead', 'kaggle:worker'],
      interrupted: ['kaggle:lead'],
    });
    await settle(fixture);
    load(
      AGENTS.map((a) => ({
        ...a,
        status: a.status === 'offline' ? 'offline' : 'paused',
        paused: 'stop-all',
      })),
    );
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Stop All paused 2 agents and interrupted 1 session.',
    );
    const lead = page.querySelector('tr[data-agent="kaggle:lead"]')!;
    expect(lead.querySelector('td.status')!.getAttribute('title')).toBe(
      'Paused by Stop All',
    );

    button(page.querySelector('.toolbar')!, 'Resume All')!.click();
    expect(confirm).toHaveBeenCalledTimes(2);
    const resume = http.expectOne('/v1/resume-all');
    expect(resume.request.method).toBe('POST');
    resume.flush({ resumed: ['kaggle:lead', 'kaggle:worker'] });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Resumed 2 agents.',
    );

    button(page, 'Resume All')!.click();
    http.expectOne('/v1/resume-all').flush({ resumed: [] });
    await settle(fixture);
    load();
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'No agent was paused by Stop All.',
    );
    confirm.mockRestore();
  });

  it('shows why a pause failed', async () => {
    const page = await open();
    button(
      page.querySelector('tr[data-agent="kaggle:lead"]')!,
      'Pause',
    )!.click();
    apiError(
      http.expectOne('/v1/agents/kaggle%3Alead/pause'),
      404,
      'not_registered',
      'no agent kaggle:lead',
    );
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
      'no agent kaggle:lead',
    );
    expect(page.querySelector('p.errmsg')).toBeNull();
    http.expectNone((r) => r.url === '/v1/agents');
  });

  describe('an agent in the error state', () => {
    // An error with its next retry so long from now.
    const error = (next: number | null, change: Partial<AgentError> = {}) => ({
      type: 'provider.internal',
      since: '2026-10-28T11:00:00.000Z',
      at: '2026-10-28T11:20:00.000Z',
      retries: 2,
      next_retry:
        next === null ? null : new Date(Date.now() + next).toISOString(),
      retryable: true,
      ...change,
    });
    const failing = (next: number | null = 40_000): Agent => ({
      ...AGENTS[0]!,
      id: 'kaggle:failing',
      status: 'error',
      error: error(next),
    });

    it('shows its status, the error type and when the next retry comes (full times in the tooltip)', async () => {
      signedIn();
      fixture = TestBed.createComponent(AgentsPage);
      const agent = failing();
      load([agent, AGENTS[1]!]);
      await settle(fixture);
      const cell = el(fixture).querySelector(
        'tr[data-agent="kaggle:failing"] td.status',
      )!;
      expect([...cell.querySelector('.dot')!.classList]).toEqual([
        'dot',
        'err',
      ]);
      const detail = cell.querySelector('.error-detail')!;
      expect(detail.classList).toContain('muted');
      expect(text(detail.querySelector('.error-type'))).toBe(
        'provider.internal',
      );
      expect(text(detail.querySelector('.retry-state'))).toBe('retry 3 in 40s');
      expect(text(cell).replace(text(detail), '').trim()).toBe('error');
      expect(detail.getAttribute('title')).toBe(
        `Failing since ${localTime(agent.error!.since)}; last failure ` +
          `${localTime(agent.error!.at)}; 2 retries sent; next retry ` +
          `${localTime(agent.error!.next_retry)}`,
      );
      // An agent without an error has none of this.
      const other = el(fixture).querySelector(
        'tr[data-agent="kaggle:worker"] td.status',
      )!;
      expect(other.querySelector('.error-detail')).toBeNull();
    });

    // 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "The error's
    // text sent with its type").
    it('shows what OpenCode said of the failed turn under the error type, the whole text in its tooltip; nothing without a text', async () => {
      signedIn();
      fixture = TestBed.createComponent(AgentsPage);
      const said =
        'Claude Code process exited with code 1. stderr: Your ' +
        'organization requires remote managed settings to load <b>x</b>';
      load([
        { ...failing(), error: error(40_000, { message: said }) },
        { ...failing(), id: 'kaggle:plain' },
      ]);
      await settle(fixture);
      const detail = el(fixture).querySelector(
        'tr[data-agent="kaggle:failing"] td.status .error-detail',
      )!;
      const message = detail.querySelector('.error-message')!;
      // as text: nothing in it is markup
      expect(text(message)).toBe(said);
      expect(message.querySelector('b')).toBeNull();
      expect(message.getAttribute('title')).toBe(said);
      // after the type and the retries
      expect([...detail.children].map((c) => c.classList[0])).toEqual([
        'error-type',
        'retry-state',
        'error-message',
      ]);
      const plain = el(fixture).querySelector(
        'tr[data-agent="kaggle:plain"] td.status .error-detail',
      )!;
      expect(plain.querySelector('.error-message')).toBeNull();
    });

    it('says how the retries go: in how long, now, not retried, or ran out', () => {
      const now = Date.parse('2026-10-28T12:00:00.000Z');
      const at = (ms: number) => new Date(now + ms).toISOString();
      const agent = (status: string, change: Partial<AgentError>): Agent => ({
        ...AGENTS[0]!,
        status,
        error: { ...error(0), next_retry: at(40_000), ...change },
      });
      const state = (status: string, change: Partial<AgentError> = {}) =>
        retryState(agent(status, change), now);
      expect(state('error')).toBe('retry 3 in 40s');
      expect(state('error', { next_retry: at(39_200) })).toBe('retry 3 in 40s');
      expect(state('error', { next_retry: at(120_000) })).toBe('retry 3 in 2m');
      expect(state('error', { next_retry: at(150_000) })).toBe(
        'retry 3 in 2m 30s',
      );
      expect(state('error', { next_retry: at(3_900_000) })).toBe(
        'retry 3 in 1h 5m',
      );
      expect(state('error', { retries: 0 })).toBe('retry 1 in 40s');
      // Due, or sent and its turn running.
      expect(state('error', { next_retry: at(0) })).toBe('retrying now');
      expect(state('paused', { next_retry: at(-5_000) })).toBe('retrying now');
      expect(state('working', { next_retry: null })).toBe('retrying now');
      // A failure that comes back the same way.
      expect(
        state('error', {
          type: 'provider.invalid-request',
          next_retry: null,
          retryable: false,
        }),
      ).toBe('not retried');
      // agent.retry_attempts reached.
      expect(state('error', { next_retry: null })).toBe('retries ran out');
      expect(retryState(AGENTS[0]!, now)).toBe('');
      // Phase 2: a blocked reply's retry and compaction (the owner,
      // 2026-11-09)
      const blocked = { type: 'provider.content-filter', retries: 0 };
      expect(state('error', { ...blocked, recovery: 'retry' })).toBe(
        'blocked: retry 1 in 40s',
      );
      expect(
        state('error', { ...blocked, retries: 1, recovery: 'compact' }),
      ).toBe('blocked: compaction in 40s, then a retry');
      expect(
        state('error', {
          ...blocked,
          next_retry: null,
          retryable: false,
          recovery: null,
        }),
      ).toBe('not retried');
      // 1.6.0: a context that is too long for its model: the compaction
      // at once, then one retry (the owner, 2026-12-19)
      const long = {
        type: 'provider.invalid-request',
        retries: 0,
        overflow: true,
      };
      expect(
        state('error', { ...long, next_retry: at(0), recovery: 'compact' }),
      ).toBe('too long: compacting');
      expect(
        state('error', {
          ...long,
          next_retry: at(40_000),
          recovery: 'compact',
        }),
      ).toBe('too long: compaction in 40s, then a retry');
      // the compaction runs: its retry follows
      expect(
        state('working', { ...long, next_retry: null, recovery: 'retry' }),
      ).toBe('too long: compacting');
      expect(
        state('error', { ...long, next_retry: at(0), recovery: 'retry' }),
      ).toBe('too long: retrying now');
      expect(
        state('error', { ...long, next_retry: at(40_000), recovery: 'retry' }),
      ).toBe('too long: retry 1 in 40s');
      // it did not help
      expect(
        state('error', {
          ...long,
          retries: 1,
          next_retry: null,
          retryable: false,
          recovery: null,
        }),
      ).toBe('not retried');
    });

    it('admin retries it now: the result shows in the toolbar and the list reloads; only an agent in error has Retry', async () => {
      signedIn();
      fixture = TestBed.createComponent(AgentsPage);
      load([failing(), AGENTS[1]!]);
      await settle(fixture);
      const page = el(fixture);
      const row = (id: string) => page.querySelector(`tr[data-agent="${id}"]`)!;
      expect(button(row('kaggle:worker'), 'Retry')).toBeUndefined();
      const retry = button(row('kaggle:failing'), 'Retry')!;
      expect(retry.closest('td.actions')).not.toBeNull();
      retry.click();
      const req = http.expectOne('/v1/agents/kaggle%3Afailing/retry');
      expect(req.request.method).toBe('POST');
      req.flush({ agent: failing(0) });
      await settle(fixture);
      load([failing(0), AGENTS[1]!]);
      await settle(fixture);
      expect(text(page.querySelector('.toolbar .notice'))).toBe(
        'Retrying kaggle:failing.',
      );
      expect(text(row('kaggle:failing').querySelector('.retry-state'))).toBe(
        'retrying now',
      );

      // The server refuses: its message in the toolbar, no reload.
      button(row('kaggle:failing'), 'Retry')!.click();
      apiError(
        http.expectOne('/v1/agents/kaggle%3Afailing/retry'),
        409,
        'not_in_error',
        'kaggle:failing is not in the error state',
      );
      await settle(fixture);
      expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
        'kaggle:failing is not in the error state',
      );
      http.expectNone((r) => r.url === '/v1/agents');
    });
  });

  /*
   * The owner changes an agent's model and effort (1.4.0; the owner,
   * 2026-12-05: "make it possible to changer model/effort of the agent from
   * web ui, cli and plugin with admin token"). Before, the Agents tab only
   * showed an agent's model: it was changed in the agent's OpenCode
   * session. Now a row has a small form with Model and Effort, filled
   * with what the agent has (opened by Model... in 1.4.0, by a click on
   * the Model cell since); Set sends it, and the row shows the new
   * values, or the form the refusal's words.
   */
  describe("the form that sets an agent's model and effort", () => {
    const OTHER: Agent = {
      ...AGENTS[0]!,
      id: 'kaggle:second',
      session: 'ses_second',
      model: 'claude-agent/fable',
      effort: null,
    };
    const row = (page: HTMLElement, id: string) =>
      page.querySelector(`tr[data-agent="${id}"]`)!;
    const form = (page: HTMLElement, id?: string) =>
      page.querySelector(
        id ? `tr.model-form[data-model-form="${id}"]` : 'tr.model-form',
      );
    const field = (page: HTMLElement, name: 'model' | 'effort') =>
      page.querySelector(`tr.model-form #agent-${name}`) as HTMLInputElement;
    // a click on an agent's Model cell: it opens its form, or closes it
    // (the Model... button of 1.4.0 is gone: the owner, 2026-12-06)
    const click = async (page: HTMLElement, id: string) => {
      (row(page, id).querySelector('td.model') as HTMLElement).click();
      await settle(fixture);
    };
    // the form's question to the agent's machine: which models are there
    const asked = (id: string) =>
      http.expectOne(`/v1/agents/${encodeURIComponent(id)}/models`);
    const NO_LIST =
      "the Autocode plugin of the agent's machine does not know how to " +
      "list OpenCode's models: update it there (autocode plugin install)";
    /*
     * The form with the two typed fields of 1.4.0: what stands in when the
     * list of the machine's models cannot be had (here: an older plugin).
     * The tests of 1.4.0 below go on with these fields.
     */
    const openForm = async (page: HTMLElement, id: string) => {
      await click(page, id);
      apiError(asked(id), 409, 'models_unknown', NO_LIST);
      await settle(fixture);
    };
    // the form with the lists: the machine answers its models
    const openList = async (
      page: HTMLElement,
      id: string,
      list: ModelsList,
    ) => {
      await click(page, id);
      asked(id).flush(list);
      await settle(fixture);
    };
    const options = (select: Element) =>
      [...select.querySelectorAll('option')].map((o) => [o.value, text(o)]);
    const LIST: ModelsList = {
      models: [
        { id: 'claude-agent/fable', name: 'Fable', efforts: ['low', 'high'] },
        { id: 'claude-agent/opus', name: null, efforts: [] },
        {
          id: 'prov/claude-opus-5-5',
          name: 'Opus 5.5',
          efforts: ['low', 'high', 'max'],
        },
        { id: 'prov/sonnet', name: 'Sonnet 5.5 (1M)', efforts: ['low'] },
      ],
      model: 'prov/claude-opus-5-5',
      effort: 'high',
    };

    /*
     * The model and the effort as lists (the owner, 2026-12-06: "i want
     * model selector to be dropdown list that has all models configured on
     * oc on the machine where an agent lives, effort to be the list of
     * configyured efforts for this model"). Which models there are only the
     * agent's machine knows: the form asks for them each time it opens.
     */
    it("asks the agent's machine for OpenCode's models, and says so meanwhile; then Model is a list by provider with the session's own model chosen, and Effort a list of that model's efforts after '(default)'", async () => {
      const page = await open();
      await click(page, 'kaggle:lead');
      const opened = form(page, 'kaggle:lead')!;
      expect(row(page, 'kaggle:lead').nextElementSibling).toBe(opened);
      // while the machine is asked: no fields yet, and Cancel
      const reading = opened.querySelector('p.reading')!;
      expect(text(reading)).toBe("Reading OpenCode's models...");
      expect(reading.getAttribute('role')).toBe('status');
      expect(field(page, 'model')).toBeNull();
      expect(field(page, 'effort')).toBeNull();
      expect(button(opened, 'Set')).toBeUndefined();
      expect(button(opened, 'Cancel')).toBeDefined();
      const req = asked('kaggle:lead');
      expect(req.request.method).toBe('GET');
      req.flush(LIST);
      await settle(fixture);
      expect(opened.querySelector('p.reading')).toBeNull();
      expect(
        [...opened.querySelectorAll('label')].map((l) => [
          text(l),
          l.getAttribute('for'),
        ]),
      ).toEqual([
        ['Model', 'agent-model'],
        ['Effort', 'agent-effort'],
      ]);
      const model = field(page, 'model');
      expect(model.tagName).toBe('SELECT');
      // by provider; a model's name beside its ID, unless it says the same
      expect(
        [...model.querySelectorAll('optgroup')].map((g) => [
          g.getAttribute('label'),
          g.querySelectorAll('option').length,
        ]),
      ).toEqual([
        ['claude-agent', 2],
        ['prov', 2],
      ]);
      expect(options(model)).toEqual([
        ['claude-agent/fable', 'claude-agent/fable'],
        ['claude-agent/opus', 'claude-agent/opus'],
        ['prov/claude-opus-5-5', 'prov/claude-opus-5-5 (Opus 5.5)'],
        ['prov/sonnet', 'prov/sonnet (Sonnet 5.5 (1M))'],
      ]);
      expect(model.value).toBe('prov/claude-opus-5-5');
      const effort = field(page, 'effort');
      expect(effort.tagName).toBe('SELECT');
      expect(options(effort)).toEqual([
        ['', '(default)'],
        ['low', 'low'],
        ['high', 'high'],
        ['max', 'max'],
      ]);
      expect(effort.value).toBe('high');
      // nothing is typed any more
      expect(opened.querySelector('input')).toBeNull();
      expect(opened.querySelector('datalist')).toBeNull();
      expect(opened.querySelector('p.typed')).toBeNull();
      expect(document.activeElement).toBe(model);
      expect(button(opened, 'Set')).toBeDefined();
      expect(button(opened, 'Cancel')).toBeDefined();
      // closed and opened again: the machine is asked again
      await click(page, 'kaggle:lead');
      expect(form(page)).toBeNull();
      await openList(page, 'kaggle:lead', {
        ...LIST,
        models: LIST.models.slice(2),
      });
      expect(options(field(page, 'model')).map((o) => o[0])).toEqual([
        'prov/claude-opus-5-5',
        'prov/sonnet',
      ]);
      // Escape in either list closes the form, and nothing is sent
      press(field(page, 'model'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      await openList(page, 'kaggle:lead', LIST);
      press(field(page, 'effort'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      http.expectNone((r) => r.url.endsWith('/model'));
    });

    it('another model keeps the effort when it offers it, else the default; Set sends what is chosen, and Enter in a list does not (there it takes an entry)', async () => {
      const page = await open();
      await openList(page, 'kaggle:lead', LIST);
      choose(field(page, 'model'), 'claude-agent/fable');
      await settle(fixture);
      expect(options(field(page, 'effort'))).toEqual([
        ['', '(default)'],
        ['low', 'low'],
        ['high', 'high'],
      ]);
      expect(field(page, 'effort').value).toBe('high');
      choose(field(page, 'model'), 'prov/sonnet');
      await settle(fixture);
      expect(options(field(page, 'effort'))).toEqual([
        ['', '(default)'],
        ['low', 'low'],
      ]);
      expect(field(page, 'effort').value).toBe('');
      choose(field(page, 'effort'), 'low');
      await settle(fixture);
      button(form(page)!, 'Set')!.click();
      await settle(fixture);
      const req = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(req.request.body).toEqual({ model: 'prov/sonnet', effort: 'low' });
      req.flush({
        agent: { ...AGENTS[0], model: 'prov/sonnet', effort: 'low' },
      });
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(text(row(page, 'kaggle:lead').querySelector('td.model'))).toBe(
        'prov/sonnet@low',
      );
      // a model with no efforts: its default alone
      await openList(page, 'kaggle:lead', {
        ...LIST,
        model: 'prov/sonnet',
        effort: 'low',
      });
      expect(field(page, 'model').value).toBe('prov/sonnet');
      expect(field(page, 'effort').value).toBe('low');
      choose(field(page, 'model'), 'claude-agent/opus');
      await settle(fixture);
      expect(options(field(page, 'effort'))).toEqual([['', '(default)']]);
      /*
       * A model with an effort of its own called "none" (seen on the
       * owner's machine at the first look, 2026-12-06: the list then said
       * "none" twice): it is not the entry for no effort, which is why
       * that one says "(default)".
       */
      await click(page, 'kaggle:lead');
      await openList(page, 'kaggle:lead', {
        models: [
          { id: 'local/glm', name: null, efforts: ['none', 'low', 'high'] },
        ],
        model: 'local/glm',
        effort: 'none',
      });
      expect(options(field(page, 'effort'))).toEqual([
        ['', '(default)'],
        ['none', 'none'],
        ['low', 'low'],
        ['high', 'high'],
      ]);
      expect(field(page, 'effort').value).toBe('none');
      await click(page, 'kaggle:lead');
      await openList(page, 'kaggle:lead', LIST);
      choose(field(page, 'model'), 'claude-agent/opus');
      await settle(fixture);
      // Enter in an open list takes the entry: it must not send as well
      press(field(page, 'model'), 'Enter');
      press(field(page, 'effort'), 'Enter');
      await settle(fixture);
      http.expectNone('/v1/agents/kaggle%3Alead/model');
      button(form(page)!, 'Set')!.click();
      const none = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(none.request.body).toEqual({
        model: 'claude-agent/opus',
        effort: '',
      });
      none.flush({
        agent: { ...AGENTS[0], model: 'claude-agent/opus', effort: null },
      });
      await settle(fixture);
      expect(form(page)).toBeNull();
    });

    it("what the session has in OpenCode now is chosen, not what the page last heard; a model the list lacks is added and marked; an effort the model does not offer is none; an agent without a model has 'Choose a model'", async () => {
      const page = await open();
      // the owner switched the session in OpenCode since its last step
      await openList(page, 'kaggle:lead', {
        ...LIST,
        model: 'claude-agent/fable',
        effort: 'low',
      });
      expect(field(page, 'model').value).toBe('claude-agent/fable');
      expect(field(page, 'effort').value).toBe('low');
      await click(page, 'kaggle:lead');
      // OpenCode says no model for the session: the agent's own, as listed
      await openList(page, 'kaggle:lead', {
        ...LIST,
        model: null,
        effort: null,
      });
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'effort').value).toBe('high');
      await click(page, 'kaggle:lead');
      // a model OpenCode no longer lists: first, outside the providers
      await openList(page, 'kaggle:lead', {
        ...LIST,
        model: 'gone/model',
        effort: 'max',
      });
      const model = field(page, 'model');
      const first = model.querySelector('option')!;
      expect([first.value, text(first)]).toEqual([
        'gone/model',
        "gone/model (not in OpenCode's list)",
      ]);
      expect(first.parentElement).toBe(model);
      expect(model.value).toBe('gone/model');
      expect(options(field(page, 'effort'))).toEqual([['', '(default)']]);
      // it stays to go back to
      choose(model, 'prov/sonnet');
      await settle(fixture);
      expect(options(model)[0]![0]).toBe('gone/model');
      await click(page, 'kaggle:lead');
      // an effort the model does not offer (OpenCode's "default" too)
      for (const effort of ['default', 'turbo']) {
        await openList(page, 'kaggle:lead', { ...LIST, effort });
        expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
        expect(field(page, 'effort').value).toBe('');
        await click(page, 'kaggle:lead');
      }
      // neither OpenCode nor the page knows a model of the agent
      await openList(page, 'kaggle:worker', {
        ...LIST,
        model: null,
        effort: null,
      });
      expect(options(field(page, 'model'))[0]).toEqual(['', 'Choose a model']);
      expect(field(page, 'model').value).toBe('');
      expect(options(field(page, 'effort'))).toEqual([['', '(default)']]);
      // nothing to set yet (the review of 1.4.4: Set sent an effort alone,
      // which the agent's machine refused: the session has no model)
      expect(button(form(page)!, 'Set')!.disabled).toBe(true);
      choose(field(page, 'model'), 'prov/sonnet');
      await settle(fixture);
      expect(button(form(page)!, 'Set')!.disabled).toBe(false);
      choose(field(page, 'effort'), 'low');
      await settle(fixture);
      button(form(page)!, 'Set')!.click();
      const req = http.expectOne('/v1/agents/kaggle%3Aworker/model');
      expect(req.request.body).toEqual({ model: 'prov/sonnet', effort: 'low' });
      req.flush({
        agent: { ...AGENTS[1], model: 'prov/sonnet', effort: 'low' },
      });
      await settle(fixture);
    });

    it('when the list cannot be had, the two typed fields stand in, with the reason: the change itself may still work', async () => {
      const page = await open([...AGENTS, OTHER]);
      await click(page, 'kaggle:lead');
      apiError(asked('kaggle:lead'), 409, 'models_unknown', NO_LIST);
      await settle(fixture);
      const opened = form(page, 'kaggle:lead')!;
      expect(opened.querySelector('p.reading')).toBeNull();
      expect(field(page, 'model').tagName).toBe('INPUT');
      expect(field(page, 'effort').tagName).toBe('INPUT');
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'effort').value).toBe('high');
      expect(document.activeElement).toBe(field(page, 'model'));
      const why = opened.querySelector('p.typed')!;
      expect(text(why)).toBe(
        "OpenCode's models could not be listed, so the model and the " +
          `effort are typed. The reason: ${NO_LIST}`,
      );
      // not a refusal of a change
      expect(opened.querySelector('.errmsg')).toBeNull();
      type(field(page, 'effort'), 'low');
      button(opened, 'Set')!.click();
      const req = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(req.request.body).toEqual({
        model: 'prov/claude-opus-5-5',
        effort: 'low',
      });
      req.flush({ agent: { ...AGENTS[0], effort: 'low' } });
      await settle(fixture);
      expect(form(page)).toBeNull();
      // a machine that did not answer: the same, with the server's words
      await click(page, 'kaggle:second');
      apiError(
        asked('kaggle:second'),
        504,
        'no_answer',
        "the plugin of the agent's machine did not answer in 10 seconds",
      );
      await settle(fixture);
      expect(field(page, 'model').tagName).toBe('INPUT');
      expect(text(form(page)!.querySelector('p.typed'))).toBe(
        "OpenCode's models could not be listed, so the model and the " +
          "effort are typed. The reason: the plugin of the agent's machine " +
          'did not answer in 10 seconds',
      );
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
    });

    /*
     * The review of 1.4.4, on the form's keys and focus:
     * - Escape closed nothing while the machine was asked and in the form
     *   of an agent that cannot be set: the key was heard on the fields
     *   only, and those states have none.
     * - The focus went to Model when the lists came, also away from a
     *   button elsewhere that the owner had moved to meanwhile.
     * - After Set by its button the focus did not go back to the Model
     *   cell: a browser takes the focus from a button that is disabled,
     *   as Set is while it waits, so it was no longer in the form.
     * - A list for an earlier opening of the same agent's form was only
     *   kept out by chance.
     */
    it("Escape closes the form in each of its states, and on the Model cell; the focus goes to Model only from where the form was opened; it is back on the cell after Set; an earlier opening's list is dropped", async () => {
      const page = await open([...AGENTS, OTHER]);
      const cell = (id: string) =>
        row(page, id).querySelector('td.model') as HTMLElement;
      // a real key goes up from where it is pressed to the form
      const escape = (at: Element) =>
        at.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      // while the machine is asked: Escape in the form closes it
      await click(page, 'kaggle:lead');
      const first = asked('kaggle:lead');
      escape(button(form(page)!, 'Cancel')!);
      await settle(fixture);
      expect(form(page)).toBeNull();
      // the same agent's form again: the first opening's list is not its
      await click(page, 'kaggle:lead');
      const second = asked('kaggle:lead');
      first.flush({ ...LIST, model: 'prov/sonnet', effort: 'low' });
      await settle(fixture);
      expect(form(page)!.querySelector('p.reading')).not.toBeNull();
      expect(field(page, 'model')).toBeNull();
      // the owner went on to another button meanwhile: it keeps the focus
      const refresh = button(page, 'Refresh')!;
      refresh.focus();
      second.flush(LIST);
      await settle(fixture);
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(document.activeElement).toBe(refresh);
      // Escape on the agent's Model cell closes its form
      press(cell('kaggle:lead'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      // and does nothing to another agent's
      await openList(page, 'kaggle:second', LIST);
      press(cell('kaggle:lead'), 'Escape');
      await settle(fixture);
      expect(form(page, 'kaggle:second')).not.toBeNull();
      await click(page, 'kaggle:second');
      // opened from the cell that has the focus: the focus goes to Model
      const open_ = cell('kaggle:lead');
      open_.focus();
      open_.click();
      await settle(fixture);
      asked('kaggle:lead').flush(LIST);
      await settle(fixture);
      expect(document.activeElement).toBe(field(page, 'model'));
      // Set by its button: a browser blurs the button as it is disabled
      const set = button(form(page)!, 'Set')!;
      set.focus();
      set.click();
      set.blur();
      await settle(fixture);
      http
        .expectOne('/v1/agents/kaggle%3Alead/model')
        .flush({ agent: { ...AGENTS[0] } });
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(document.activeElement).toBe(cell('kaggle:lead'));
      // an agent that cannot be set, its form opened from its cell: Close
      // has the focus, and Escape closes
      cell('kaggle:worker').focus();
      cell('kaggle:worker').click();
      await settle(fixture);
      apiError(asked('kaggle:worker'), 409, 'host_offline', 'not connected');
      await settle(fixture);
      const close = button(form(page)!, 'Close')!;
      expect(document.activeElement).toBe(close);
      escape(close);
      await settle(fixture);
      expect(form(page)).toBeNull();
    });

    /*
     * The second look at 1.4.4, at what the first review's mends left:
     * - The focus went to Model also from a field of the agent's own row
     *   (its description, being edited): the next keys then chose a model.
     * - After Set the focus went back to the Model cell also when the
     *   owner had gone on to another field while Set waited.
     * - Escape where the form was opened closed nothing before the lists
     *   were there: the focus stays there until then (the Model... button
     *   then; the Model cell since that button is gone).
     */
    it('the focus is not taken from the description that is edited in the same row, nor after Set from where the owner went on to; Escape on the Model cell closes a form that still reads its lists', async () => {
      const page = await open();
      const lead = row(page, 'kaggle:lead');
      // the description of the same row is being edited
      (lead.querySelector('td.desc') as HTMLElement).click();
      await settle(fixture);
      const editor = lead.querySelector('td.desc input') as HTMLInputElement;
      expect(document.activeElement).toBe(editor);
      await openList(page, 'kaggle:lead', LIST);
      expect(field(page, 'model').tagName).toBe('SELECT');
      expect(document.activeElement).toBe(editor);
      press(editor, 'Escape');
      await settle(fixture);
      // Set, and the owner goes on to the filter while it waits
      const set = button(form(page)!, 'Set')!;
      set.focus();
      set.click();
      await settle(fixture);
      const filter = page.querySelector('#match') as HTMLInputElement;
      filter.focus();
      http
        .expectOne('/v1/agents/kaggle%3Alead/model')
        .flush({ agent: { ...AGENTS[0] } });
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(document.activeElement).toBe(filter);
      // Escape on the cell that opened the form, before the lists came
      const open_ = lead.querySelector('td.model') as HTMLElement;
      open_.focus();
      open_.click();
      await settle(fixture);
      const waiting = asked('kaggle:lead');
      expect(form(page, 'kaggle:lead')).not.toBeNull();
      press(open_, 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      waiting.flush(LIST);
      await settle(fixture);
      expect(form(page)).toBeNull();
      // and on that cell with no form open: nothing
      press(open_, 'Escape');
      await settle(fixture);
      http.expectNone((r) => r.url.endsWith('/models'));
    });

    /*
     * The owner, 2026-12-06, at his look: "on [an agent] model selector is
     * not drop down list for some reason". That agent
     * was offline: its machine cannot be asked for the list, and a change
     * is refused for the same reason. The typed fields stood in there,
     * with the reason in a grey line under them, though nothing typed
     * could be set. Now the form says that, and has no fields.
     */
    it('an agent whose host is not connected, or whose session was deleted: no fields, only why its model cannot be set now, and Close', async () => {
      const page = await open();
      const offline =
        'the host of kaggle:worker (laptop:1) is not connected: its ' +
        "OpenCode does not run, or the agent's folder is not open in it";
      await click(page, 'kaggle:worker');
      apiError(asked('kaggle:worker'), 409, 'host_offline', offline);
      await settle(fixture);
      const opened = form(page, 'kaggle:worker')!;
      const why = opened.querySelector('p.unable')!;
      expect(text(why)).toBe(`Its model cannot be set now: ${offline}`);
      expect(why.getAttribute('role')).toBe('status');
      expect(field(page, 'model')).toBeNull();
      expect(field(page, 'effort')).toBeNull();
      expect(opened.querySelector('p.typed')).toBeNull();
      expect(opened.querySelector('p.reading')).toBeNull();
      expect(button(opened, 'Set')).toBeUndefined();
      expect(button(opened, 'Cancel')).toBeUndefined();
      // Close closes it, and nothing was sent
      button(opened, 'Close')!.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
      http.expectNone((r) => r.url.endsWith('/model'));
      // a session that was deleted in OpenCode: the same
      const gone =
        'the session of kaggle:lead (ses_lead) was deleted in OpenCode';
      await click(page, 'kaggle:lead');
      apiError(asked('kaggle:lead'), 409, 'session_gone', gone);
      await settle(fixture);
      expect(text(form(page)!.querySelector('p.unable'))).toBe(
        `Its model cannot be set now: ${gone}`,
      );
      expect(field(page, 'model')).toBeNull();
      // the cell closes it too; opened again, the machine is asked again
      (
        row(page, 'kaggle:lead').querySelector('td.model') as HTMLElement
      ).click();
      await settle(fixture);
      expect(form(page)).toBeNull();
      await openList(page, 'kaggle:lead', LIST);
      expect(form(page)!.querySelector('p.unable')).toBeNull();
      expect(field(page, 'model').tagName).toBe('SELECT');
      await click(page, 'kaggle:lead');
    });

    it("a list that comes after its form closed, or after another agent's opened, changes nothing; a refresh neither asks again nor loses what was chosen", async () => {
      const page = await open([...AGENTS, OTHER]);
      await click(page, 'kaggle:lead');
      const first = asked('kaggle:lead');
      await click(page, 'kaggle:second');
      const second = asked('kaggle:second');
      first.flush({ ...LIST, model: 'prov/sonnet', effort: 'low' });
      await settle(fixture);
      // still the second agent's, still reading
      expect(
        form(page, 'kaggle:second')!.querySelector('p.reading'),
      ).not.toBeNull();
      expect(field(page, 'model')).toBeNull();
      second.flush({ ...LIST, model: 'claude-agent/fable', effort: null });
      await settle(fixture);
      expect(field(page, 'model').value).toBe('claude-agent/fable');
      expect(field(page, 'effort').value).toBe('');
      choose(field(page, 'model'), 'prov/sonnet');
      await settle(fixture);
      // the page's refresh: the list stays, and the choice
      button(page, 'Refresh')!.click();
      load([...AGENTS, OTHER]);
      await settle(fixture);
      http.expectNone((r) => r.url.endsWith('/models'));
      expect(field(page, 'model').value).toBe('prov/sonnet');
      // Cancel while the machine is asked: its answer is for nobody
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      await click(page, 'kaggle:lead');
      const late = asked('kaggle:lead');
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
      late.flush(LIST);
      await settle(fixture);
      expect(form(page)).toBeNull();
      // nor does a late refusal open the typed fields
      await click(page, 'kaggle:lead');
      const refused = asked('kaggle:lead');
      await click(page, 'kaggle:lead');
      expect(form(page)).toBeNull();
      apiError(refused, 409, 'models_unknown', NO_LIST);
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(page.querySelector('.toolbar .errmsg')).toBeNull();
    });

    /*
     * The owner, 2026-12-06, after two entries for one model were found in
     * the list of his machine, one of them deprecated: "in dropdown list
     * mark deprecated models if you can; also display the price if u can
     * too". Both are OpenCode's: its status of a model, and its price in
     * dollars per million tokens, input and output.
     */
    it("a model's price stands after it in the list, and a deprecated one is marked; the list's tooltip says what the price is", async () => {
      const page = await open();
      await openList(page, 'kaggle:lead', {
        models: [
          {
            id: 'claude-agent/claude-fable-5-2[1m]',
            name: 'Fable',
            efforts: ['low'],
            status: 'deprecated',
            price: null,
          },
          {
            id: 'claude-agent/fable',
            name: 'Fable',
            efforts: ['low'],
            status: 'active',
            price: { input: 8, output: 40 },
          },
          {
            id: 'prov/claude-opus-5-5',
            name: 'Opus 5.5',
            efforts: ['high'],
            status: 'deprecated',
            price: { input: 2.5, output: 12.5 },
          },
          // cents and less; a status that is not said in the list
          {
            id: 'prov/mini',
            name: null,
            efforts: [],
            status: 'beta',
            price: { input: 0.075, output: 0.3 },
          },
          { id: 'prov/plain', name: null, efforts: [] },
        ],
        model: 'prov/claude-opus-5-5',
        effort: 'high',
      });
      const model = field(page, 'model');
      expect(options(model)).toEqual([
        [
          'claude-agent/claude-fable-5-2[1m]',
          'claude-agent/claude-fable-5-2[1m] (Fable) · deprecated',
        ],
        ['claude-agent/fable', 'claude-agent/fable · $8/$40'],
        [
          'prov/claude-opus-5-5',
          'prov/claude-opus-5-5 (Opus 5.5) · $2.50/$12.50 · deprecated',
        ],
        ['prov/mini', 'prov/mini · $0.075/$0.30'],
        ['prov/plain', 'prov/plain'],
      ]);
      expect(
        [...model.querySelectorAll('option')].map((o) =>
          o.classList.contains('deprecated'),
        ),
      ).toEqual([true, false, true, false, false]);
      expect(model.getAttribute('title')).toBe(
        "A model's price is OpenCode's, in dollars per million tokens: " +
          'input/output',
      );
      // the chosen entry is the session's own, marked or not
      expect(model.value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'effort').getAttribute('title')).toBeNull();
      await click(page, 'kaggle:lead');
    });

    /*
     * The owner, 2026-12-06, at his look at the lists: "i want model
     * selection to appear on click on model cell on agents tab". As a click
     * on a description edits it (2026-11-17). The Model... button stayed
     * in 1.4.4; asked then "Should the Model... button go, now that the
     * cell opens the form?", he said: "yes, in the next release". The cell
     * is the only way in.
     */
    it('a click on the Model cell, or Enter on it, opens the form too, and closes it; the cell says so; not for a gone agent, and not while Set waits; the focus goes back to the cell when the form closes', async () => {
      const gone: Agent = {
        ...AGENTS[0]!,
        id: 'kaggle:gone',
        registered: false,
        model_name: 'Opus 5.5',
      };
      const page = await open([...AGENTS, gone]);
      const cell = (id: string) =>
        row(page, id).querySelector('td.model') as HTMLElement;
      const lead = cell('kaggle:lead');
      expect(lead.classList).toContain('editable');
      expect(lead.getAttribute('tabindex')).toBe('0');
      expect(lead.getAttribute('title')).toBe(SET_HINT);
      lead.click();
      await settle(fixture);
      expect(row(page, 'kaggle:lead').nextElementSibling).toBe(
        form(page, 'kaggle:lead'),
      );
      asked('kaggle:lead').flush(LIST);
      await settle(fixture);
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'effort').value).toBe('high');
      // no Model... button: not in this row, and in no other
      expect(
        [...page.querySelectorAll('table.agents button')].map((b) => text(b)),
      ).not.toContain('Model...');
      // the cell again closes it
      lead.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
      // Enter on the cell, for the keyboard; an agent with no model too
      const worker = cell('kaggle:worker');
      expect(text(worker)).toBe('—');
      expect(worker.classList).toContain('editable');
      worker.focus();
      press(worker, 'Enter');
      await settle(fixture);
      asked('kaggle:worker').flush({ ...LIST, model: null, effort: null });
      await settle(fixture);
      expect(form(page, 'kaggle:worker')).not.toBeNull();
      // Escape in a list: the form goes, and the focus is on the cell
      press(field(page, 'model'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(document.activeElement).toBe(worker);
      // a gone agent: its model's name alone, and nothing opens
      const left = cell('kaggle:gone');
      expect(left.classList).not.toContain('editable');
      expect(left.getAttribute('tabindex')).toBeNull();
      expect(left.getAttribute('title')).toBe('Opus 5.5');
      left.click();
      press(left, 'Enter');
      await settle(fixture);
      expect(form(page)).toBeNull();
      http.expectNone((r) => r.url.endsWith('/models'));
      // while Set waits for the agent's machine, the cell does not close
      // the form: a refusal has its place there
      await openList(page, 'kaggle:lead', LIST);
      button(form(page)!, 'Set')!.click();
      await settle(fixture);
      lead.click();
      press(lead, 'Enter');
      await settle(fixture);
      expect(form(page, 'kaggle:lead')).not.toBeNull();
      apiError(
        http.expectOne('/v1/agents/kaggle%3Alead/model'),
        409,
        'model_refused',
        'no',
      );
      await settle(fixture);
      expect(text(form(page)!.querySelector('.errmsg'))).toBe('no');
      lead.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
    });

    it('the typed fields (no list): the form opens under the row, filled with what the agent has; the suggestions are the models of the agents on the page', async () => {
      const gone: Agent = {
        ...AGENTS[1]!,
        id: 'kaggle:gone',
        registered: false,
      };
      const page = await open([...AGENTS, OTHER, gone]);
      expect(form(page)).toBeNull();
      // a row's actions have no button for it (the owner, 2026-12-06, of
      // the Model... button: gone "in the next release"): the Model cell
      expect(
        [...row(page, 'kaggle:lead').querySelectorAll('td.actions button')].map(
          (b) => text(b),
        ),
      ).toEqual(['Pause', 'New Token', 'Unregister', 'Settings']);
      // a gone agent has nothing to do on it
      expect(
        row(page, 'kaggle:gone').querySelectorAll('td.actions button').length,
      ).toBe(0);
      await openForm(page, 'kaggle:lead');
      const opened = form(page, 'kaggle:lead')!;
      // right under its agent's row
      expect(row(page, 'kaggle:lead').nextElementSibling).toBe(opened);
      expect(
        [...opened.querySelectorAll('label')].map((l) => [
          text(l),
          l.getAttribute('for'),
        ]),
      ).toEqual([
        ['Model', 'agent-model'],
        ['Effort', 'agent-effort'],
      ]);
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'model').getAttribute('placeholder')).toBe(
        'provider/model',
      );
      expect(field(page, 'effort').value).toBe('high');
      // not "none": a model may have an effort of that name (the review
      // of 1.4.4: the list's entry was renamed for it, the field was not)
      expect(field(page, 'effort').getAttribute('placeholder')).toBe(
        '(default)',
      );
      // the field to change first has the focus
      expect(document.activeElement).toBe(field(page, 'model'));
      expect(button(opened, 'Set')).toBeDefined();
      expect(button(opened, 'Cancel')).toBeDefined();
      // the models the page already has, each once, by name
      const list = field(page, 'model').getAttribute('list')!;
      expect(
        [...page.querySelectorAll(`datalist#${list} option`)].map((o) =>
          o.getAttribute('value'),
        ),
      ).toEqual(['claude-agent/fable', 'prov/claude-opus-5-5']);
      // one form at a time: another agent's takes its place; one whose
      // model and effort are not known opens empty
      await openForm(page, 'kaggle:worker');
      expect(form(page, 'kaggle:lead')).toBeNull();
      expect(page.querySelectorAll('tr.model-form').length).toBe(1);
      expect(field(page, 'model').value).toBe('');
      expect(field(page, 'effort').value).toBe('');
      // the cell again closes it; so do Cancel and Escape
      await click(page, 'kaggle:worker');
      expect(form(page)).toBeNull();
      await openForm(page, 'kaggle:second');
      expect(field(page, 'effort').value).toBe('');
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
      await openForm(page, 'kaggle:second');
      press(field(page, 'effort'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      http.expectNone((r) => r.url.endsWith('/model'));
    });

    it('Set sends the model and effort; the row then shows the new values, the form closes and the toolbar says what was set', async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      type(field(page, 'model'), ' prov/sonnet ');
      type(field(page, 'effort'), ' low ');
      const set = button(form(page)!, 'Set')!;
      set.click();
      await settle(fixture);
      // while the agent's machine sets it: nothing is sent twice
      expect(set.disabled).toBe(true);
      const req = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({ model: 'prov/sonnet', effort: 'low' });
      req.flush({
        agent: { ...AGENTS[0], model: 'prov/sonnet', effort: 'low' },
      });
      await settle(fixture);
      expect(form(page)).toBeNull();
      expect(text(row(page, 'kaggle:lead').querySelector('td.model'))).toBe(
        'prov/sonnet@low',
      );
      expect(text(page.querySelector('.toolbar .notice'))).toBe(
        'Set the model of kaggle:lead to prov/sonnet@low.',
      );
      expect(page.querySelector('.toolbar .errmsg')).toBeNull();
    });

    it('Enter in a field sends too; an empty Effort is none, and an empty Model leaves the model as it is', async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      type(field(page, 'effort'), '');
      press(field(page, 'effort'), 'Enter');
      const none = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(none.request.body).toEqual({
        model: 'prov/claude-opus-5-5',
        effort: '',
      });
      none.flush({ agent: { ...AGENTS[0], effort: null } });
      await settle(fixture);
      expect(text(row(page, 'kaggle:lead').querySelector('td.model'))).toBe(
        'prov/claude-opus-5-5',
      );
      expect(text(page.querySelector('.toolbar .notice'))).toBe(
        'Set the model of kaggle:lead to prov/claude-opus-5-5.',
      );
      // the form opens with what the agent has now
      await openForm(page, 'kaggle:lead');
      expect(field(page, 'effort').value).toBe('');
      type(field(page, 'model'), '');
      type(field(page, 'effort'), 'max');
      press(field(page, 'model'), 'Enter');
      const kept = http.expectOne('/v1/agents/kaggle%3Alead/model');
      expect(kept.request.body).toEqual({ effort: 'max' });
      kept.flush({ agent: { ...AGENTS[0], effort: 'max' } });
      await settle(fixture);
      expect(text(row(page, 'kaggle:lead').querySelector('td.model'))).toBe(
        'prov/claude-opus-5-5@max',
      );
    });

    it("a refusal's words show in the form, which stays open with what was typed; the row is as it was, and a corrected Set goes through", async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      type(field(page, 'effort'), 'turbo');
      button(form(page)!, 'Set')!.click();
      const why =
        'the model prov/claude-opus-5-5 does not offer the effort turbo; ' +
        'it offers: low, high';
      apiError(
        http.expectOne('/v1/agents/kaggle%3Alead/model'),
        409,
        'model_refused',
        why,
      );
      await settle(fixture);
      const alert = form(page, 'kaggle:lead')!.querySelector('.errmsg')!;
      expect(text(alert)).toBe(why);
      expect(alert.getAttribute('role')).toBe('alert');
      // not in the toolbar too: the words are where the fields are
      expect(page.querySelector('.toolbar .errmsg')).toBeNull();
      expect(field(page, 'model').value).toBe('prov/claude-opus-5-5');
      expect(field(page, 'effort').value).toBe('turbo');
      expect(button(form(page)!, 'Set')!.disabled).toBe(false);
      expect(text(row(page, 'kaggle:lead').querySelector('td.model'))).toBe(
        'prov/claude-opus-5-5@high',
      );
      type(field(page, 'effort'), 'low');
      button(form(page)!, 'Set')!.click();
      await settle(fixture);
      // the old words go as the next try starts
      expect(form(page)!.querySelector('.errmsg')).toBeNull();
      http
        .expectOne('/v1/agents/kaggle%3Alead/model')
        .flush({ agent: { ...AGENTS[0], effort: 'low' } });
      await settle(fixture);
      expect(form(page)).toBeNull();
      // a host that is not connected: the server's words, at once
      await openForm(page, 'kaggle:worker');
      type(field(page, 'model'), 'prov/sonnet');
      button(form(page)!, 'Set')!.click();
      apiError(
        http.expectOne('/v1/agents/kaggle%3Aworker/model'),
        409,
        'host_offline',
        'the host of kaggle:worker (laptop:1) is not connected',
      );
      await settle(fixture);
      expect(text(form(page)!.querySelector('.errmsg'))).toBe(
        'the host of kaggle:worker (laptop:1) is not connected',
      );
      // closed and opened again, the form says nothing of the last try
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      await openForm(page, 'kaggle:worker');
      expect(form(page)!.querySelector('.errmsg')).toBeNull();
      expect(field(page, 'model').value).toBe('');
    });

    /*
     * The review of 1.4.0: Cancel and Escape closed the form while Set
     * waited for the server (up to 15 seconds). A refusal is written into
     * the form: after Set, Cancel and then the refusal, nothing said that
     * the change was not made. While the change is on its way the form
     * stays; and a refusal whose form went all the same (its agent left
     * the list) shows beside Refresh.
     */
    it('while Set waits for the server, Cancel and Escape do not close the form: the refusal has its place', async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      type(field(page, 'effort'), 'turbo');
      const cancel = button(form(page)!, 'Cancel')!;
      expect(cancel.disabled).toBe(false);
      button(form(page)!, 'Set')!.click();
      await settle(fixture);
      expect(cancel.disabled).toBe(true);
      cancel.click();
      press(field(page, 'model'), 'Escape');
      press(field(page, 'effort'), 'Escape');
      await settle(fixture);
      expect(form(page, 'kaggle:lead')).not.toBeNull();
      expect(field(page, 'effort').value).toBe('turbo');
      const why =
        'the model prov/claude-opus-5-5 does not offer the effort turbo; ' +
        'it offers: low, high';
      apiError(
        http.expectOne('/v1/agents/kaggle%3Alead/model'),
        409,
        'model_refused',
        why,
      );
      await settle(fixture);
      expect(text(form(page, 'kaggle:lead')!.querySelector('.errmsg'))).toBe(
        why,
      );
      // answered: Cancel and Escape close it again
      expect(button(form(page)!, 'Cancel')!.disabled).toBe(false);
      press(field(page, 'effort'), 'Escape');
      await settle(fixture);
      expect(form(page)).toBeNull();
      await openForm(page, 'kaggle:lead');
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      expect(form(page)).toBeNull();
    });

    it('a refusal whose form went while Set waited (its agent left the list) shows beside Refresh', async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      type(field(page, 'model'), 'prov/sonnet');
      button(form(page)!, 'Set')!.click();
      await settle(fixture);
      // the agent unregisters meanwhile: a refresh takes its form
      button(page, 'Refresh')!.click();
      load([AGENTS[1]!]);
      await settle(fixture);
      expect(form(page)).toBeNull();
      apiError(
        http.expectOne('/v1/agents/kaggle%3Alead/model'),
        404,
        'not_registered',
        'no agent kaggle:lead',
      );
      await settle(fixture);
      expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
        'no agent kaggle:lead',
      );
      // not into a form that is opened next
      await openForm(page, 'kaggle:worker');
      expect(form(page)!.querySelector('.errmsg')).toBeNull();
    });

    it('keeps the rows where they are while the form is open: a refresh neither moves it nor loses what was typed', async () => {
      const one = {
        ...AGENTS[0]!,
        id: 'a:one',
        last_active: '2026-10-28T11:00:00.000Z',
      };
      const two = {
        ...AGENTS[0]!,
        id: 'a:two',
        last_active: '2026-10-28T10:00:00.000Z',
      };
      const page = await open([one, two]);
      const order = () =>
        [...page.querySelectorAll('tr[data-agent]')].map((r) =>
          r.getAttribute('data-agent'),
        );
      expect(order()).toEqual(['a:one', 'a:two']);
      await openForm(page, 'a:two');
      const model = field(page, 'model');
      type(model, 'prov/half-typed');
      // a:two worked since: by Last Active it is now the first
      button(page, 'Refresh')!.click();
      load([one, { ...two, last_active: '2026-10-28T12:00:00.000Z' }]);
      await settle(fixture);
      expect(order()).toEqual(['a:one', 'a:two']);
      expect(row(page, 'a:two').nextElementSibling).toBe(form(page, 'a:two'));
      expect(document.activeElement).toBe(model);
      expect(field(page, 'model').value).toBe('prov/half-typed');
      // closed: the table's order again
      button(form(page)!, 'Cancel')!.click();
      await settle(fixture);
      expect(order()).toEqual(['a:two', 'a:one']);
    });

    it('an agent that unregisters while its form is open takes the form with it', async () => {
      const page = await open();
      await openForm(page, 'kaggle:lead');
      button(page, 'Refresh')!.click();
      load([AGENTS[1]!]);
      await settle(fixture);
      expect(form(page)).toBeNull();
      // and the order is no longer held for it
      await openForm(page, 'kaggle:worker');
      expect(form(page, 'kaggle:worker')).not.toBeNull();
    });
  });

  /*
   * The owner, 2026-12-12: "move resolve per agent to be a button in agents
   * tab (in last col after unregister - Settings)": the settings as an agent
   * gets them, and where each comes from, in a row under the agent's row.
   */
  describe('the settings an agent gets', () => {
    const row = (page: HTMLElement, id: string) =>
      page.querySelector(`tr[data-agent="${id}"]`)!;
    const shown = (page: HTMLElement, id?: string) =>
      page.querySelector(
        id ? `tr.agent-settings[data-settings="${id}"]` : 'tr.agent-settings',
      );
    const asked = (id: string) =>
      http.expectOne(
        (r) => r.url === '/v1/settings' && r.params.get('agent') === id,
      );
    const answer = (id: string, interval = '2m') => ({
      agent: id,
      values: { 'agent.min_interval': interval, 'server.history_days': 30 },
      sources: {
        'agent.min_interval': 'agent',
        'server.history_days': 'default',
      },
    });

    it("Settings, the last button of an agent's row, opens them under the row and closes them; one agent's at a time; Escape closes", async () => {
      const page = await open();
      const settings = button(row(page, 'kaggle:lead'), 'Settings')!;
      // the last button, after Unregister
      expect(
        [...row(page, 'kaggle:lead').querySelectorAll('td.actions button')]
          .map((b) => text(b))
          .slice(-2),
      ).toEqual(['Unregister', 'Settings']);
      expect(settings.type).toBe('button');
      expect(settings.getAttribute('aria-expanded')).toBe('false');
      expect(shown(page)).toBeNull();
      http.expectNone((r) => r.url === '/v1/settings');
      settings.click();
      await settle(fixture);
      expect(settings.getAttribute('aria-expanded')).toBe('true');
      const opened = shown(page, 'kaggle:lead')!;
      // right under its agent's row, across the table
      expect(row(page, 'kaggle:lead').nextElementSibling).toBe(opened);
      expect(opened.classList).toContain('detail');
      expect(opened.querySelector('td')!.getAttribute('colspan')).toBe('12');
      expect(text(opened)).toBe('Reading the settings...');
      asked('kaggle:lead').flush(answer('kaggle:lead'));
      await settle(fixture);
      expect(
        [...opened.querySelectorAll('table.resolved tbody tr')].map((tr) =>
          [...tr.querySelectorAll('td')].map((td) => text(td)),
        ),
      ).toEqual([['min_interval', '2m', 'a per-agent override']]);
      // another agent's: the first closes
      button(row(page, 'kaggle:worker'), 'Settings')!.click();
      await settle(fixture);
      expect(shown(page, 'kaggle:lead')).toBeNull();
      expect(settings.getAttribute('aria-expanded')).toBe('false');
      expect(row(page, 'kaggle:worker').nextElementSibling).toBe(
        shown(page, 'kaggle:worker'),
      );
      asked('kaggle:worker').flush(answer('kaggle:worker', '1m'));
      await settle(fixture);
      // a second click closes
      button(row(page, 'kaggle:worker'), 'Settings')!.click();
      await settle(fixture);
      expect(shown(page)).toBeNull();
      // Escape on the button closes, and does nothing when it is closed
      settings.click();
      await settle(fixture);
      asked('kaggle:lead').flush(answer('kaggle:lead'));
      await settle(fixture);
      press(settings, 'Escape');
      await settle(fixture);
      expect(shown(page)).toBeNull();
      press(settings, 'Escape');
      await settle(fixture);
      expect(shown(page)).toBeNull();
    });

    it('they are read again with each refresh of the page, and stand after the model form when both are open', async () => {
      const page = await open();
      button(row(page, 'kaggle:lead'), 'Settings')!.click();
      await settle(fixture);
      asked('kaggle:lead').flush(answer('kaggle:lead'));
      await settle(fixture);
      button(page, 'Refresh')!.click();
      load();
      await settle(fixture);
      asked('kaggle:lead').flush(answer('kaggle:lead', '7m'));
      await settle(fixture);
      expect(
        text(shown(page, 'kaggle:lead')!.querySelector('tbody td.value')),
      ).toBe('7m');
      // the model form opens right under the row; the settings after it
      (
        row(page, 'kaggle:lead').querySelector('td.model') as HTMLElement
      ).click();
      await settle(fixture);
      // (its machine has no list of models: the typed fields stand in)
      apiError(
        http.expectOne('/v1/agents/kaggle%3Alead/models'),
        409,
        'models_unknown',
        'no list',
      );
      await settle(fixture);
      const form = page.querySelector('tr.model-form')!;
      expect(row(page, 'kaggle:lead').nextElementSibling).toBe(form);
      expect(form.nextElementSibling).toBe(shown(page, 'kaggle:lead'));
    });

    it('they go with their agent: unregistered here, or gone from the list; a gone agent has no button', async () => {
      const page = await open();
      button(row(page, 'kaggle:lead'), 'Settings')!.click();
      await settle(fixture);
      asked('kaggle:lead').flush(answer('kaggle:lead'));
      await settle(fixture);
      // gone from the list at a refresh
      button(page, 'Refresh')!.click();
      load([AGENTS[1]!]);
      await settle(fixture);
      expect(shown(page)).toBeNull();
      http.expectNone((r) => r.url === '/v1/settings');
      // it comes back: its settings do not open by themselves
      button(page, 'Refresh')!.click();
      load();
      await settle(fixture);
      expect(shown(page)).toBeNull();
      // unregistered here
      button(row(page, 'kaggle:worker'), 'Settings')!.click();
      await settle(fixture);
      asked('kaggle:worker').flush(answer('kaggle:worker'));
      await settle(fixture);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      button(row(page, 'kaggle:worker'), 'Unregister')!.click();
      http.expectOne('/v1/agents/kaggle%3Aworker').flush({
        unregistered: 'kaggle:worker',
      });
      await settle(fixture);
      confirm.mockRestore();
      expect(shown(page)).toBeNull();
      // shown as gone (the Unregistered box): no button, and nothing opens
      button(page, 'Refresh')!.click();
      load([{ ...AGENTS[1]!, registered: false }, AGENTS[0]!]);
      await settle(fixture);
      expect(button(row(page, 'kaggle:worker'), 'Settings')).toBeUndefined();
      expect(shown(page)).toBeNull();
    });
  });
});
