/*
 * Unit tests of the Settings page's Model Fallback section (1.5.0; the
 * owner, 2026-12-12: "instead of per-agent fallback models list i want
 * per-model (eg which model gets superseeded with each one, and
 * +1/+2/-1/-2 on effort"): the table with each model's substitute, shift,
 * state and agents; the form that adds a row and changes one; the marks by
 * hand; Remove; the list of models to pick from; "N down" beside the
 * heading; and the 10 s refresh.
 */

import type {
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  apiError,
  button,
  choose,
  el,
  settle,
  setup,
  signedIn,
  text,
  type,
} from '../../testing/helpers';
import { localTime } from '../format';
import { writing } from '../upgrade';
import { ModelFallback, REFRESH_MS, shiftText } from './model-fallback';

const GW = 'gateway/claude-opus-5-5';
const DIRECT = 'anthropic/claude-opus-5-5';
const OTHER = 'openai/gpt-5.5';
const SINCE = '2026-12-12T20:02:00.000Z';

const row = (change: Record<string, unknown>) => ({
  model: GW,
  substitute: DIRECT,
  shift: 0,
  effort: null,
  down: null,
  agents: 0,
  away: 0,
  ...change,
});

const TABLE = [
  row({ model: DIRECT, substitute: OTHER, shift: 1, effort: 'low', agents: 3 }),
  // 1.6.0: Autocode's mark is of a model on a machine
  row({
    down: { since: SINCE, by: 'autocode', machines: ['mac', 'spark'] },
    agents: 1,
    away: 5,
  }),
  row({
    model: OTHER,
    substitute: 'anthropic/claude-sonnet-5-5',
    shift: -2,
    down: { since: SINCE, by: 'owner' },
    agents: 2,
  }),
];

describe('ModelFallback', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ModelFallback>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  const read = () => http.expectOne({ method: 'GET', url: '/v1/fallbacks' });
  const sent = () => http.expectOne({ method: 'POST', url: '/v1/fallbacks' });

  async function open(table: unknown[] = TABLE): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(ModelFallback);
    read().flush({ fallbacks: table });
    await settle(fixture);
    return el(fixture);
  }

  const cells = (page: HTMLElement) =>
    [...page.querySelectorAll('table.fallback tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].slice(0, 5).map((td) => text(td)),
    );
  const tr = (page: HTMLElement, model: string) =>
    page.querySelector(`table.fallback tr[data-model="${model}"]`)!;
  const field = (page: HTMLElement, name: string) =>
    page.querySelector<HTMLInputElement & HTMLSelectElement>(
      `#fallback-${name}`,
    )!;
  const options = (select: Element) =>
    [...select.querySelectorAll('option')].map((o) => [o.value, text(o)]);
  const listed = (page: HTMLElement) =>
    [...page.querySelectorAll('datalist#fallback-models option')].map(
      (o) => (o as HTMLOptionElement).value,
    );
  const heading = (page: HTMLElement) =>
    page.querySelector<HTMLButtonElement>('h2.fold-heading > button')!;

  it("the table: each model with its substitute, the effort's shift, its state and its agents; a model that is down says since when and by whom", async () => {
    const page = await open();
    expect(
      [...page.querySelectorAll('table.fallback thead th')].map((th) =>
        text(th),
      ),
    ).toEqual(['Model', 'Substitute', 'Effort', 'State', 'Agents', '']);
    const since = localTime(SINCE);
    expect(cells(page)).toEqual([
      [DIRECT, OTHER, '+1 without an effort: low', 'Up', '3'],
      [
        GW,
        DIRECT,
        'same',
        `Down on mac, spark since ${since}, marked by Autocode`,
        '1, 5 away',
      ],
      [
        OTHER,
        'anthropic/claude-sonnet-5-5',
        '−2',
        `Down since ${since}, marked by you`,
        '2',
      ],
    ]);
    // 1.6.0: what a mark on machines means; the owner's mark has no
    // machines, and says nothing more
    expect(tr(page, GW).querySelector('td.state')!.getAttribute('title')).toBe(
      'Autocode marked the model down on mac, spark only: an agent there ' +
        'moves at its first failed turn. Agents on other machines stay on ' +
        'it. A turn that works on it on one of them marks it up there; ' +
        'Mark Up marks it up on all.',
    );
    expect(
      tr(page, OTHER).querySelector('td.state')!.getAttribute('title'),
    ).toBeNull();
    expect(
      tr(page, DIRECT).querySelector('td.state')!.getAttribute('title'),
    ).toBeNull();
    // a model as every table shows one: its provider in grey
    const model = tr(page, GW).querySelector('td.model app-model')!;
    expect(text(model.querySelector('.provider'))).toBe('gateway/');
    expect(text(model.querySelector('.slug'))).toBe('claude-opus-5-5');
    // the state's dot: an online host's while up, an offline one's while down
    expect(tr(page, DIRECT).querySelector('td.state .dot')!.className).toBe(
      'dot ok',
    );
    const state = tr(page, GW).querySelector('td.state')!;
    expect(state.classList).toContain('down');
    expect(state.querySelector('.dot')!.className).toBe('dot off');
    expect(state.querySelector('.time')!.getAttribute('title')).toBe(SINCE);
    // what the short words stand for
    expect(
      tr(page, DIRECT).querySelector('td.shift')!.getAttribute('title'),
    ).toBe(
      "The agent's effort, one step higher. An agent that runs without an " +
        'effort gets low.',
    );
    expect(tr(page, GW).querySelector('td.shift')!.getAttribute('title')).toBe(
      "The agent's effort as it is. An agent that runs without an effort " +
        "gets the substitute's default.",
    );
    expect(tr(page, GW).querySelector('td.count')!.getAttribute('title')).toBe(
      '1 agent runs on this model now; 5 are away from it, on a substitute',
    );
    expect(
      tr(page, DIRECT).querySelector('td.count')!.getAttribute('title'),
    ).toBe('3 agents run on this model now');
    // each row's buttons: a model that is down can be marked up
    const buttons = (model: string) =>
      [...tr(page, model).querySelectorAll('td.actions button')].map((b) =>
        text(b),
      );
    expect(buttons(DIRECT)).toEqual(['Edit', 'Mark Down', 'Remove']);
    // (the review before 1.6.0) a model that Autocode marked down on
    // some machines can be marked down by hand too, for every machine:
    // the reference says so, and the row had Mark Up alone
    expect(buttons(GW)).toEqual(['Edit', 'Mark Down', 'Mark Up', 'Remove']);
    // marked by hand: up is all there is to do
    expect(buttons(OTHER)).toEqual(['Edit', 'Mark Up', 'Remove']);
    // each says whose it is to one who hears the page: what it shows,
    // then the row's model
    expect(
      [...tr(page, GW).querySelectorAll('td.actions button')].map((b) =>
        b.getAttribute('aria-label'),
      ),
    ).toEqual([
      `Edit ${GW}`,
      `Mark Down ${GW}`,
      `Mark Up ${GW}`,
      `Remove ${GW}`,
    ]);
    expect(button(tr(page, GW), 'Mark Down')!.getAttribute('title')).toBe(
      'Mark it down yourself, on every machine: your mark takes the place ' +
        "of Autocode's, and stays until you take it away.",
    );
    expect(button(tr(page, DIRECT), 'Mark Down')!.getAttribute('title')).toBe(
      null,
    );
    // how many are down stands beside the heading
    expect(text(heading(page).querySelector('.fold-note'))).toBe(
      '2 models down',
    );
  });

  it("the shift in the table's words", () => {
    expect([2, 1, 0, -1, -2].map(shiftText)).toEqual([
      '+2',
      '+1',
      'same',
      '−1',
      '−2',
    ]);
  });

  it('"N down" beside the heading: none while every model is up, and there also while the section is folded', async () => {
    const page = await open([TABLE[0], TABLE[1]]);
    expect(text(heading(page).querySelector('.fold-note'))).toBe(
      '1 model down',
    );
    heading(page).click();
    await settle(fixture);
    expect(page.querySelector<HTMLElement>('#section-fallback')!.hidden).toBe(
      true,
    );
    expect(text(heading(page).querySelector('.fold-note'))).toBe(
      '1 model down',
    );
    heading(page).click();
    await settle(fixture);
    fixture.destroy();
    const up = await open([TABLE[0]]);
    expect(heading(up).querySelector('.fold-note')).toBeNull();
    expect(text(heading(up))).toBe('Model Fallback');
  });

  it('an empty table says that nothing changes; a failed read says why', async () => {
    const page = await open([]);
    expect(page.querySelector('table.fallback')).toBeNull();
    expect(text(page.querySelector('p.none'))).toBe(
      'No model has a substitute: nothing changes for any agent.',
    );
    // the form that adds one is there, and how rows are proposed
    expect(button(page, 'Add')).toBeDefined();
    expect(text(page.querySelector('p.hint'))).toBe(
      'autocode fallback defaults proposes rows from the models that ' +
        'OpenCode offers on your machines, and writes them when you say ' +
        'yes.',
    );
    fixture.destroy();
    signedIn();
    fixture = TestBed.createComponent(ModelFallback);
    apiError(read(), 500, 'internal', 'database locked');
    await settle(fixture);
    expect(text(el(fixture).querySelector('p.errmsg[role="alert"]'))).toBe(
      'database locked',
    );
    expect(el(fixture).querySelector('table.fallback, p.none')).toBeNull();
  });

  it('Add: sends the row, shows the table the server answers and says so; the form is empty again', async () => {
    const page = await open([]);
    // nothing to send before both models are typed
    expect(button(page, 'Add')!.disabled).toBe(true);
    expect(options(field(page, 'shift'))).toEqual([
      ['2', '+2'],
      ['1', '+1'],
      ['0', 'same'],
      ['-1', '−1'],
      ['-2', '−2'],
      // 1.6.0: an effort by its name, for every agent
      ['always', 'always…'],
    ]);
    expect(field(page, 'shift').value).toBe('0');
    // what OpenCode offers is not known: the ladder's efforts
    expect(options(field(page, 'effort'))).toEqual([
      ['', "the substitute's default"],
      ...['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(
        (e) => [e, e],
      ),
    ]);
    type(field(page, 'model'), ` ${GW} `);
    await settle(fixture);
    expect(button(page, 'Add')!.disabled).toBe(true);
    type(field(page, 'substitute'), DIRECT);
    choose(field(page, 'shift'), '-1');
    choose(field(page, 'effort'), 'high');
    await settle(fixture);
    // a model typed and not sent is a draft: the page does not reload
    // itself meanwhile (upgrade.ts)
    for (const name of ['model', 'substitute'])
      expect(field(page, name).hasAttribute('data-draft'), name).toBe(true);
    expect(writing(document)).toBe(true);
    button(page, 'Add')!.click();
    await settle(fixture);
    const req = sent();
    expect(req.request.body).toEqual({
      model: GW,
      substitute: DIRECT,
      shift: -1,
      effort: 'high',
    });
    // one change at a time
    expect(button(page, 'Add')!.disabled).toBe(true);
    req.flush({
      fallbacks: [row({ shift: -1, effort: 'high' })],
    });
    await settle(fixture);
    expect(cells(page)).toEqual([
      [GW, DIRECT, '−1 without an effort: high', 'Up', '0'],
    ]);
    expect(text(page.querySelector('p.notice[role="status"]'))).toBe(
      `${GW} has the substitute ${DIRECT}.`,
    );
    expect(field(page, 'model').value).toBe('');
    expect(field(page, 'substitute').value).toBe('');
    expect(field(page, 'shift').value).toBe('0');
    expect(field(page, 'effort').value).toBe('');
    expect(writing(document)).toBe(false);
  });

  it("a refusal shows the server's words and keeps what was typed; Enter in a model's field sends nothing", async () => {
    const page = await open();
    type(field(page, 'model'), OTHER);
    type(field(page, 'substitute'), GW);
    await settle(fixture);
    /*
     * The review before 1.5.0: Enter also picks an entry of the field's
     * list, and would have sent a model that is half typed. Only the
     * button sends.
     */
    for (const name of ['model', 'substitute'])
      field(page, name).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter' }),
      );
    await settle(fixture);
    http.expectNone('/v1/fallbacks');
    button(page, 'Add')!.click();
    await settle(fixture);
    const req = sent();
    // no effort chosen: the substitute's default
    expect(req.request.body).toEqual({
      model: OTHER,
      substitute: GW,
      shift: 0,
      effort: null,
    });
    const full = 'the table holds at most 500 rows';
    apiError(req, 400, 'bad_request', full);
    await settle(fixture);
    expect(text(page.querySelector('p.errmsg[role="alert"]'))).toBe(full);
    expect(page.querySelector('p.notice')).toBeNull();
    expect(field(page, 'model').value).toBe(OTHER);
    expect(field(page, 'substitute').value).toBe(GW);
    expect(cells(page).length).toBe(3);
    expect(button(page, 'Add')!.disabled).toBe(false);
  });

  /*
   * 1.6.0 (the owner, 2026-12-19: "implement 2,3,6", of "let a row name
   * the effort on the substitute, for providers whose efforts have their
   * own names").
   */
  it('Effort "always…" opens a field for the effort\'s name: the row is sent with always alone; the table says "always E"; Edit brings it back', async () => {
    const page = await open([]);
    expect(page.querySelector('#fallback-always')).toBeNull();
    type(field(page, 'model'), GW);
    type(field(page, 'substitute'), DIRECT);
    choose(field(page, 'shift'), 'always');
    await settle(fixture);
    // an effort for agents without one has no place beside it
    expect(page.querySelector('#fallback-effort')).toBeNull();
    expect(text(page.querySelector('label[for="fallback-always"]'))).toBe(
      'Every agent gets the effort',
    );
    // no name yet, or one with a space: nothing to send
    expect(button(page, 'Add')!.disabled).toBe(true);
    type(field(page, 'always'), 'think hi');
    await settle(fixture);
    expect(button(page, 'Add')!.disabled).toBe(true);
    type(field(page, 'always'), ' think-hi ');
    await settle(fixture);
    button(page, 'Add')!.click();
    await settle(fixture);
    const req = sent();
    expect(req.request.body).toEqual({
      model: GW,
      substitute: DIRECT,
      always: 'think-hi',
    });
    req.flush({ fallbacks: [row({ always: 'think-hi' })] });
    await settle(fixture);
    expect(cells(page)).toEqual([[GW, DIRECT, 'always think-hi', 'Up', '0']]);
    expect(tr(page, GW).querySelector('td.shift')!.getAttribute('title')).toBe(
      'Every agent that goes on with the substitute gets the effort ' +
        'think-hi, whatever effort it had.',
    );
    // the form is empty again, with the shift's own field back
    expect(field(page, 'shift').value).toBe('0');
    expect(page.querySelector('#fallback-always')).toBeNull();
    expect(page.querySelector('#fallback-effort')).not.toBeNull();
    button(tr(page, GW), 'Edit')!.click();
    await settle(fixture);
    http.expectOne((r) => r.url === '/v1/agents').flush({ agents: [] });
    await settle(fixture);
    expect(field(page, 'shift').value).toBe('always');
    expect(field(page, 'always').value).toBe('think-hi');
    // back to a shift: the name goes with it
    choose(field(page, 'shift'), '1');
    await settle(fixture);
    button(page, 'Save')!.click();
    await settle(fixture);
    const again = sent();
    expect(again.request.body).toEqual({
      model: GW,
      substitute: DIRECT,
      shift: 1,
      effort: null,
    });
    again.flush({ fallbacks: [row({ shift: 1 })] });
    await settle(fixture);
    expect(cells(page)[0]![2]).toBe('+1');
  });

  /*
   * 1.6.0 (the same order: "warn when a row's substitute is on a provider
   * where Autocode's tools are absent, as on Cursor").
   */
  it("a substitute on a provider without Autocode's tools: the server's warning shows after the save, and the row says so", async () => {
    const WARNING =
      'cursor/gpt-9 is on the provider cursor, where a session has none ' +
      "of Autocode's tools.";
    const page = await open([]);
    type(field(page, 'model'), GW);
    type(field(page, 'substitute'), 'cursor/gpt-9');
    await settle(fixture);
    button(page, 'Add')!.click();
    await settle(fixture);
    const marked = row({ substitute: 'cursor/gpt-9', toolless: true });
    sent().flush({ fallbacks: [marked], warning: WARNING });
    await settle(fixture);
    expect(text(page.querySelector('p.notice'))).toBe(
      `${GW} has the substitute cursor/gpt-9.`,
    );
    expect(text(page.querySelector('p.warning[role="alert"]'))).toBe(WARNING);
    const mark = tr(page, GW).querySelector('.toolless')!;
    expect(text(mark)).toBe('no Autocode tools');
    expect(mark.getAttribute('title')).toBe(
      "A session on this model's provider has none of Autocode's tools: " +
        'an agent that goes on with it still gets prompts, but cannot ' +
        'answer a message, set a wake, take a lock or ask for an approval.',
    );
    // a change that the server does not warn of takes the warning away;
    // the row stays marked for as long as it stands
    button(tr(page, GW), 'Mark Down')!.click();
    await settle(fixture);
    sent().flush({
      fallbacks: [{ ...marked, down: { since: SINCE, by: 'owner' } }],
    });
    await settle(fixture);
    expect(page.querySelector('p.warning')).toBeNull();
    expect(tr(page, GW).querySelector('.toolless')).not.toBeNull();
    // a row without the mark has none
    expect((await open()).querySelector('.toolless')).toBeNull();
    // 1.8.4: missing on some machines only: the mark names them
    const some = await open([{ ...marked, toolless_on: ['m1', 'm2'] }]);
    expect(text(tr(some, GW).querySelector('.toolless')!)).toBe(
      'no Autocode tools on m1, m2',
    );
  });

  it("Edit: the row's values in the form with the model fixed; Save sends them; Cancel leaves the row as it is", async () => {
    const page = await open();
    button(tr(page, DIRECT), 'Edit')!.click();
    await settle(fixture);
    // the models to pick from are asked for, as at a focus on a field
    http.expectOne((r) => r.url === '/v1/agents').flush({ agents: [] });
    await settle(fixture);
    expect(tr(page, DIRECT).classList).toContain('editing');
    expect(field(page, 'model').value).toBe(DIRECT);
    expect(field(page, 'model').readOnly).toBe(true);
    expect(field(page, 'substitute').value).toBe(OTHER);
    expect(field(page, 'shift').value).toBe('1');
    expect(field(page, 'effort').value).toBe('low');
    expect(button(page, 'Add')).toBeUndefined();
    // the other rows' buttons wait meanwhile
    expect(button(tr(page, GW), 'Edit')!.disabled).toBe(true);
    expect(button(tr(page, GW), 'Remove')!.disabled).toBe(true);
    button(page, 'Cancel')!.click();
    await settle(fixture);
    expect(tr(page, DIRECT).classList).not.toContain('editing');
    expect(field(page, 'model').value).toBe('');
    expect(field(page, 'model').readOnly).toBe(false);
    expect(button(page, 'Add')).toBeDefined();
    // and again, with a change
    button(tr(page, DIRECT), 'Edit')!.click();
    await settle(fixture);
    choose(field(page, 'shift'), '2');
    choose(field(page, 'effort'), '');
    await settle(fixture);
    button(page, 'Save')!.click();
    await settle(fixture);
    const req = sent();
    expect(req.request.body).toEqual({
      model: DIRECT,
      substitute: OTHER,
      shift: 2,
      effort: null,
    });
    req.flush({
      fallbacks: [{ ...TABLE[0], shift: 2, effort: null }, TABLE[1], TABLE[2]],
    });
    await settle(fixture);
    expect(cells(page)[0]).toEqual([DIRECT, OTHER, '+2', 'Up', '3']);
    expect(text(page.querySelector('p.notice'))).toBe(
      `${DIRECT} has the substitute ${OTHER}.`,
    );
    expect(tr(page, DIRECT).classList).not.toContain('editing');
    expect(button(page, 'Add')).toBeDefined();
  });

  it('Mark Down and Mark Up send the mark by hand; Remove asks first', async () => {
    const page = await open();
    // (the review before 1.6.0) over Autocode's marks: the same mark by
    // hand, and Mark Up beside it sends the other
    button(tr(page, GW), 'Mark Down')!.click();
    await settle(fixture);
    let over = sent();
    expect(over.request.body).toEqual({ model: GW, down: true });
    over.flush({ fallbacks: TABLE });
    await settle(fixture);
    button(tr(page, GW), 'Mark Up')!.click();
    await settle(fixture);
    over = sent();
    expect(over.request.body).toEqual({ model: GW, down: false });
    over.flush({ fallbacks: TABLE });
    await settle(fixture);
    button(tr(page, DIRECT), 'Mark Down')!.click();
    await settle(fixture);
    let req = sent();
    expect(req.request.body).toEqual({ model: DIRECT, down: true });
    req.flush({
      fallbacks: [
        { ...TABLE[0], down: { since: SINCE, by: 'owner' } },
        TABLE[1],
        TABLE[2],
      ],
    });
    await settle(fixture);
    expect(text(page.querySelector('p.notice'))).toBe(
      `${DIRECT} is marked down: its agents go on with ${OTHER} when a turn ` +
        'of theirs fails, until you mark it up.',
    );
    expect(text(heading(page).querySelector('.fold-note'))).toBe(
      '3 models down',
    );
    button(tr(page, DIRECT), 'Mark Up')!.click();
    await settle(fixture);
    req = sent();
    expect(req.request.body).toEqual({ model: DIRECT, down: false });
    req.flush({ fallbacks: TABLE });
    await settle(fixture);
    expect(text(page.querySelector('p.notice'))).toBe(
      `${DIRECT} is marked up: the agents that are away from it go back ` +
        'between turns.',
    );
    // Remove: only after a yes
    const asked: string[] = [];
    const confirm = vi.spyOn(window, 'confirm').mockImplementation((q) => {
      asked.push(String(q));
      return asked.length > 1;
    });
    try {
      button(tr(page, GW), 'Remove')!.click();
      await settle(fixture);
      http.expectNone('/v1/fallbacks');
      button(tr(page, GW), 'Remove')!.click();
      await settle(fixture);
      req = sent();
      expect(req.request.body).toEqual({ model: GW, remove: true });
      req.flush({ fallbacks: [TABLE[0], TABLE[2]] });
      await settle(fixture);
    } finally {
      confirm.mockRestore();
    }
    expect(asked).toEqual([
      `Remove the substitute of ${GW}? 5 agents are away from it: they go ` +
        'back to it between turns.',
      `Remove the substitute of ${GW}? 5 agents are away from it: they go ` +
        'back to it between turns.',
    ]);
    expect(cells(page).map((c) => c[0])).toEqual([DIRECT, OTHER]);
    expect(text(page.querySelector('p.notice'))).toBe(
      `${GW} has no substitute any more.`,
    );
  });

  it("the models to pick from: the table's at once; from the first focus the ones the agents run on and what OpenCode offers on each machine, asked of one agent a machine", async () => {
    const page = await open();
    expect(field(page, 'model').getAttribute('list')).toBe('fallback-models');
    expect(field(page, 'substitute').getAttribute('list')).toBe(
      'fallback-models',
    );
    expect(listed(page)).toEqual([
      'anthropic/claude-opus-5-5',
      'anthropic/claude-sonnet-5-5',
      'gateway/claude-opus-5-5',
      'openai/gpt-5.5',
    ]);
    http.expectNone((r) => r.url === '/v1/agents');
    field(page, 'model').dispatchEvent(new Event('focus'));
    await settle(fixture);
    http
      .expectOne((r) => r.url === '/v1/agents')
      .flush({
        agents: [
          {
            id: 'a:one',
            status: 'idle',
            machine: 'm1',
            model: 'gateway/gpt-5.5',
            // away from its own model
            home_model: 'gateway/claude-haiku-5-5',
          },
          { id: 'a:two', status: 'working', machine: 'm1', model: GW },
          // an offline agent's machine cannot be asked
          { id: 'b:off', status: 'offline', machine: 'm2', model: GW },
          { id: 'b:on', status: 'idle', machine: 'm2', model: null },
          { id: 'c:gone', status: 'offline', machine: 'm3', model: 'x/y' },
        ],
      });
    await settle(fixture);
    // what the agents run on shows before the machines answer
    expect(listed(page)).toEqual([
      'anthropic/claude-opus-5-5',
      'anthropic/claude-sonnet-5-5',
      'gateway/claude-haiku-5-5',
      'gateway/claude-opus-5-5',
      'gateway/gpt-5.5',
      'openai/gpt-5.5',
      'x/y',
    ]);
    http.expectOne('/v1/agents/a%3Aone/models').flush({
      models: [
        { id: 'local/qwen', name: null, efforts: [] },
        { id: OTHER, name: 'GPT 5.5', efforts: ['low', 'medium', 'high'] },
      ],
      model: null,
      effort: null,
    });
    // a machine that does not answer adds nothing, and breaks nothing
    apiError(
      http.expectOne('/v1/agents/b%3Aon/models'),
      504,
      'timeout',
      'no answer',
    );
    await settle(fixture);
    http.expectNone((r) => r.url.endsWith('/models'));
    expect(listed(page)).toEqual([
      'anthropic/claude-opus-5-5',
      'anthropic/claude-sonnet-5-5',
      'gateway/claude-haiku-5-5',
      'gateway/claude-opus-5-5',
      'gateway/gpt-5.5',
      'local/qwen',
      'openai/gpt-5.5',
      'x/y',
    ]);
    expect(page.querySelector('p.errmsg')).toBeNull();
    // asked once: a second focus asks nothing
    field(page, 'substitute').dispatchEvent(new Event('focus'));
    await settle(fixture);
    http.expectNone((r) => r.url === '/v1/agents');
    // a substitute whose efforts are known offers those
    type(field(page, 'substitute'), OTHER);
    await settle(fixture);
    expect(options(field(page, 'effort'))).toEqual([
      ['', "the substitute's default"],
      ['low', 'low'],
      ['medium', 'medium'],
      ['high', 'high'],
    ]);
    // a row's own effort stays in the list where the substitute lacks it
    button(tr(page, DIRECT), 'Edit')!.click();
    await settle(fixture);
    choose(field(page, 'effort'), 'low');
    type(field(page, 'substitute'), 'local/qwen');
    await settle(fixture);
    // a model that offers no efforts: the ladder's
    expect(options(field(page, 'effort')).length).toBe(8);
    expect(field(page, 'effort').value).toBe('low');
  });

  it('refreshes every 10 seconds, one read at a time; a later read that fails keeps the table and says why', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(ModelFallback);
      read().flush({ fallbacks: [TABLE[0]] });
      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      http.expectNone('/v1/fallbacks');
      await vi.advanceTimersByTimeAsync(1);
      const req = read();
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectNone('/v1/fallbacks');
      req.flush({ fallbacks: TABLE });
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(cells(el(fixture)).length).toBe(3);
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      apiError(read(), 500, 'internal', 'database locked');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(cells(el(fixture)).length).toBe(3);
      expect(text(el(fixture).querySelector('p.errmsg'))).toBe(
        'database locked',
      );
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });
});
