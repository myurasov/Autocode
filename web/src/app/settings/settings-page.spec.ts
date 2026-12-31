/*
 * Unit tests of the Settings page against a mocked server: server values saved,
 * reset and refused, lists and checkboxes, the agent rules' editor and the
 * per-agent overrides (agent IDs link to their rows on the Agents page); a
 * setting's name without its group; the sections that fold.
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
  parts,
  settle,
  setup,
  signedIn,
  text,
  type,
} from '../../testing/helpers';
import type { SettingsView, SettingValue } from '../api';
import { SettingsPage } from './settings-page';

function view(change: Partial<SettingsView> = {}): SettingsView {
  return {
    defaults: {
      'agent.min_interval': '1m',
      'agent.question_mode': 'ask',
      'agent.approval_mode': 'ask',
      'server.history_days': 30,
      sample_switch: true,
    },
    server: {},
    rules: [
      { match: 'kaggle:*', settings: { 'agent.question_mode': 'auto_answer' } },
      { match: 'a:*', settings: { 'agent.min_interval': '5m' } },
    ],
    agents: { 'kaggle:lead': { 'agent.min_interval': '2m' } },
    schema: {
      'agent.min_interval': {
        kind: 'duration',
        scope: 'agent',
        topic: 'Delivery',
        default: '1m',
        help: 'a prompt starts a turn at most this often; so do wakes that go into a running turn',
      },
      'agent.question_mode': {
        kind: 'enum',
        scope: 'agent',
        topic: 'Asks',
        default: 'ask',
        values: ['ask', 'auto_answer'],
        help:
          'questions go to the owner (ask) or are answered at once ' +
          '(auto_answer)',
      },
      'server.history_days': {
        kind: 'int',
        scope: 'server',
        default: 30,
        help: 'days of history kept',
      },
      // A mode: its own values, or agent:<id> or job:<name> (tier 0d).
      'agent.approval_mode': {
        kind: 'mode',
        scope: 'agent',
        topic: 'Asks',
        default: 'ask',
        values: ['ask', 'allow'],
        help: 'approvals go to the owner, are approved, or go to an agent',
      },
      // No setting of the server is a switch now (the owner, 2026-11-07):
      // one made up here, for the checkbox.
      sample_switch: {
        kind: 'bool',
        scope: 'server',
        default: true,
        help: 'a switch, for this test only',
      },
    },
    ...change,
  };
}

// The view once `server` was set server-wide.
function withServer(server: Record<string, SettingValue>): SettingsView {
  return view({ server, defaults: { ...view().defaults, ...server } });
}

describe('SettingsPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<SettingsPage>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  async function open(
    start = view(),
    links: unknown[] = [],
    fallbacks: unknown[] = [],
  ): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(SettingsPage);
    http.expectOne('/v1/settings').flush(start);
    // the links to other servers (1.2.0)
    http.expectOne('/v1/links').flush({ links });
    // the model fallback's table (1.5.0)
    http.expectOne('/v1/fallbacks').flush({ fallbacks });
    // the models' learned windows (1.6.0): none, so no section
    http.expectOne('/v1/windows').flush({ windows: [] });
    await settle(fixture);
    http
      .expectOne((r) => r.url === '/v1/agents')
      .flush({ agents: [{ id: 'kaggle:lead' }, { id: 'kaggle:worker' }] });
    // the jobs, for a mode's Job… choice
    http
      .expectOne((r) => r.url === '/v1/jobs')
      .flush({ jobs: [{ name: 'answerer' }, { name: 'nightly' }] });
    await settle(fixture);
    return el(fixture);
  }

  function patch(): TestRequest {
    return http.expectOne({ method: 'PATCH', url: '/v1/settings' });
  }

  function row(page: HTMLElement, key: string): Element {
    return page.querySelector(`table.settings tr[data-key="${key}"]`)!;
  }

  // What a row's Value column shows: its edit control's value.
  function shown(page: HTMLElement, key: string): string | boolean {
    const control = row(page, key).querySelector(
      'td.value input, td.value select',
    ) as HTMLInputElement | HTMLSelectElement;
    return control instanceof HTMLInputElement && control.type === 'checkbox'
      ? control.checked
      : control.value;
  }

  /*
   * After 1.4.4 (the owner, 2026-12-12: "on settings page i want sections to
   * be collabsible"): each section's heading is a button that folds and
   * opens the section; the folded ones are kept in the browser; a folded
   * section is hidden, not removed.
   */
  const SECTIONS: [name: string, heading: string, holds: string][] = [
    ['server', 'Server Settings', 'table.settings[data-group="server"]'],
    ['agent', 'Agent Settings', 'table.settings[data-group="agent"]'],
    // the owner, 2026-12-12: "rename rules to Agent Rules", "rename agents
    // own values to Per-Agent Overrides"; Resolved for an Agent went to the
    // Agents tab ("move resolve per agent to be a button in agents tab")
    ['rules', 'Agent Rules', 'table.rules'],
    ['agent-values', 'Per-Agent Overrides', 'table.agent-values'],
    // 1.5.0 (the owner, 2026-12-12): the model fallback's table, before the
    // links
    ['fallback', 'Model Fallback', '.add-row'],
    ['links', 'Linked Servers', 'p.none'],
  ];

  // A section's heading button, by the heading's words.
  function heading(page: HTMLElement, title: string): HTMLButtonElement {
    return [
      ...page.querySelectorAll<HTMLButtonElement>('h2.fold-heading > button'),
    ].find((b) => text(b) === title)!;
  }

  // The part of the page that a heading folds and opens.
  function body(page: HTMLElement, title: string): HTMLElement {
    const id = heading(page, title).getAttribute('aria-controls');
    return page.querySelector<HTMLElement>(`[id="${id}"]`)!;
  }

  function folded(): unknown {
    return JSON.parse(localStorage.getItem('autocode.fold.settings') ?? '[]');
  }

  it('sections: each has a heading that is a button, and is open at first', async () => {
    const page = await open();
    expect([...page.querySelectorAll('h2')].map((h) => text(h))).toEqual(
      SECTIONS.map(([, title]) => title),
    );
    for (const [name, title, holds] of SECTIONS) {
      const button = heading(page, title);
      expect(button.type, title).toBe('button');
      expect(button.getAttribute('aria-expanded'), title).toBe('true');
      expect(button.parentElement!.classList.contains('folded'), title).toBe(
        false,
      );
      // the grouped tables' marker, before the name
      const marker = button.firstElementChild!;
      expect(marker.className, title).toBe('chevron');
      expect(marker.getAttribute('aria-hidden'), title).toBe('true');
      // what the heading opens: the section's own part of the page
      const section = body(page, title);
      expect(section.id, title).toBe(`section-${name}`);
      expect(section.classList.contains('fold-body'), title).toBe(true);
      expect(section.hidden, title).toBe(false);
      expect(section.querySelector(holds), title).not.toBeNull();
      expect(section.contains(button), title).toBe(false);
    }
    expect(folded()).toEqual([]);
    // no lookup of an agent ID here any more
    expect(page.querySelector('#resolve-agent, table.resolved')).toBeNull();
    expect(text(page)).not.toContain('Resolved for an Agent');
  });

  it('sections: a click on the heading folds one and opens it; the folded ones are kept in the browser', async () => {
    const page = await open();
    heading(page, 'Agent Rules').click();
    await settle(fixture);
    expect(heading(page, 'Agent Rules').getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(heading(page, 'Agent Rules').parentElement!.classList).toContain(
      'folded',
    );
    expect(body(page, 'Agent Rules').hidden).toBe(true);
    // the others are as they were
    for (const [, title] of SECTIONS.filter(([name]) => name !== 'rules')) {
      expect(body(page, title).hidden, title).toBe(false);
      expect(heading(page, title).getAttribute('aria-expanded'), title).toBe(
        'true',
      );
    }
    expect(folded()).toEqual(['rules']);
    heading(page, 'Linked Servers').click();
    await settle(fixture);
    expect(body(page, 'Linked Servers').hidden).toBe(true);
    expect(folded()).toEqual(['links', 'rules']);
    // and open again
    heading(page, 'Agent Rules').click();
    await settle(fixture);
    expect(heading(page, 'Agent Rules').getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(heading(page, 'Agent Rules').parentElement!.classList).not.toContain(
      'folded',
    );
    expect(body(page, 'Agent Rules').hidden).toBe(false);
    expect(folded()).toEqual(['links']);
  });

  it('sections: a page opened with sections folded in this browser starts with them folded', async () => {
    localStorage.setItem(
      'autocode.fold.settings',
      // "resolved" is a section this page had once: a name it does not
      // know folds nothing
      JSON.stringify(['agent', 'agent-values', 'resolved']),
    );
    const page = await open();
    for (const [name, title] of SECTIONS) {
      const is = name === 'agent' || name === 'agent-values';
      expect(body(page, title).hidden, title).toBe(is);
      expect(heading(page, title).getAttribute('aria-expanded'), title).toBe(
        String(!is),
      );
    }
    // every heading shows, a folded section's too
    expect(page.querySelectorAll('h2').length).toBe(6);
  });

  it('sections: a folded one is hidden, not removed: what was typed in it is there when it opens', async () => {
    const page = await open();
    const field = () =>
      row(page, 'agent.min_interval').querySelector(
        'input',
      ) as HTMLInputElement;
    type(field(), '7m');
    await settle(fixture);
    const typed = field();
    heading(page, 'Agent Settings').click();
    await settle(fixture);
    expect(body(page, 'Agent Settings').hidden).toBe(true);
    // the same field, with its mark of a text that is not sent (the page
    // does not reload itself over it)
    expect(field()).toBe(typed);
    expect(shown(page, 'agent.min_interval')).toBe('7m');
    expect(
      row(page, 'agent.min_interval').querySelector('[data-draft]'),
    ).not.toBeNull();
    heading(page, 'Agent Settings').click();
    await settle(fixture);
    expect(body(page, 'Agent Settings').hidden).toBe(false);
    expect(shown(page, 'agent.min_interval')).toBe('7m');
  });

  /*
   * 1.2.0 (the owner, 2026-11-28: "1 token file on each side"): the links
   * to other servers, read-only: they are added and removed with the CLI,
   * where the token file is.
   */
  it('Linked Servers: each link with its state, last contact, what waits for it, the next try and the last error', async () => {
    const page = await open(view(), [
      {
        server: 'lab',
        url: 'http://lab:4848',
        state: 'ok',
        created_at: '2026-11-28T10:00:00.000Z',
        contact_at: '2026-11-28T12:00:00.000Z',
        error: null,
        error_at: null,
        retry_at: null,
        waiting: 0,
      },
      {
        server: 'far',
        url: 'http://far:4848',
        state: 'failing',
        created_at: '2026-11-28T10:00:00.000Z',
        contact_at: null,
        error: 'cannot reach the Autocode server at http://far:4848',
        error_at: '2026-11-28T12:00:00.000Z',
        retry_at: '2026-11-28T12:02:00.000Z',
        waiting: 3,
      },
      {
        server: 'new',
        url: 'http://new:4848',
        state: 'unused',
        created_at: '2026-11-28T10:00:00.000Z',
        contact_at: null,
        error: null,
        error_at: null,
        retry_at: null,
        waiting: 0,
      },
    ]);
    const section = page.querySelector('section.linked-servers')!;
    expect(text(section.querySelector('h2'))).toBe('Linked Servers');
    expect(text(section.querySelector('p.muted'))).toBe(
      "An agent writes to a linked server's agent as SERVER/AGENT. Links " +
        'are added and removed with autocode link add and autocode link ' +
        'remove, where the token file is.',
    );
    expect(
      [...section.querySelectorAll('thead th')].map((th) => text(th)),
    ).toEqual([
      'Server',
      'URL',
      'State',
      'Last Contact',
      'Waiting',
      'Next Try',
      'Error',
    ]);
    const rows = [...section.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => text(td)),
    );
    expect(rows.map((r) => [r[0], r[1], r[2], r[4], r[6]])).toEqual([
      ['lab', 'http://lab:4848', 'OK', '0', ''],
      [
        'far',
        'http://far:4848',
        'Failing',
        '3',
        'cannot reach the Autocode server at http://far:4848',
      ],
      ['new', 'http://new:4848', 'Not Used Yet', '0', ''],
    ]);
    // the times: a last contact and a next try where there is one
    expect(rows[0]![3]).toMatch(/^\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d/);
    expect(rows[1]![3]).toBe('—');
    expect(rows[1]![5]).toMatch(/^\d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d/);
    expect(rows[0]![5]).toBe('—');
    // each state has its dot: ok green, failing red (as an offline host),
    // not used yet sky blue
    expect(
      [...section.querySelectorAll('tbody tr td.state .dot')].map(
        (dot) => [...dot.classList].find((c) => c !== 'dot') ?? '',
      ),
    ).toEqual(['ok', 'off', 'idle']);
  });

  it('Linked Servers: none says how one is added; a failed load says why', async () => {
    const page = await open();
    const section = page.querySelector('section.linked-servers')!;
    expect(section.querySelector('table')).toBeNull();
    expect(text(section.querySelector('p.none'))).toBe('No linked servers.');
    fixture.destroy();
    signedIn();
    fixture = TestBed.createComponent(SettingsPage);
    http.expectOne('/v1/settings').flush(view());
    http
      .expectOne('/v1/links')
      .flush(
        { error: { code: 'forbidden', message: 'not open to this token' } },
        { status: 403, statusText: 'Forbidden' },
      );
    http.expectOne('/v1/fallbacks').flush({ fallbacks: [] });
    http.expectOne('/v1/windows').flush({ windows: [] });
    await settle(fixture);
    http.expectOne((r) => r.url === '/v1/agents').flush({ agents: [] });
    http.expectOne((r) => r.url === '/v1/jobs').flush({ jobs: [] });
    await settle(fixture);
    expect(
      text(el(fixture).querySelector('section.linked-servers .errmsg')),
    ).toContain('not open to this token');
  });

  // 1.3.0 (the owner, 2026-11-29: "separate settings into groups - for the
  // server and for agents"; topics are headings, not names).
  it("shows the settings in two groups: the server's, and the agents' under their topics", async () => {
    const page = await open(withServer({ 'server.history_days': 7 }));
    expect(
      [...page.querySelectorAll('h2')].slice(0, 2).map((h) => text(h)),
    ).toEqual(['Server Settings', 'Agent Settings']);
    const tables = [...page.querySelectorAll('table.settings')];
    expect(tables.map((table) => table.getAttribute('data-group'))).toEqual([
      'server',
      'agent',
    ]);
    for (const table of tables)
      expect(
        [...table.querySelectorAll('thead th')].map((th) => text(th)),
      ).toEqual(['Setting', 'Value', 'From', 'Description']);
    // each row: a topic's heading, or a setting by its name
    const rows = (table: Element) =>
      [...table.querySelectorAll('tbody tr')].map((tr) =>
        tr.classList.contains('topic')
          ? `# ${text(tr)}`
          : tr.getAttribute('data-key'),
      );
    // the server's own settings: no topics
    expect(rows(tables[0]!)).toEqual(['server.history_days', 'sample_switch']);
    // the agents': under their topics, in the settings' order
    expect(rows(tables[1]!)).toEqual([
      '# Delivery',
      'agent.min_interval',
      '# Asks',
      'agent.question_mode',
      'agent.approval_mode',
    ]);
    // a topic's heading spans the table and is a heading of its rows
    const topic = tables[1]!.querySelector('tr.topic th')!;
    expect(topic.getAttribute('colspan')).toBe('4');
    expect(topic.getAttribute('scope')).toBe('rowgroup');
    // what the page says of each group
    expect(text(page.querySelector('p.group-server'))).toBe(
      'Settings of the server itself. Each has one value. A change tells ' +
        'no agent.',
    );
    expect(text(page.querySelector('p.group-agent'))).toBe(
      'Settings that hold per agent. A value here holds for all agents; ' +
        'the agent rules and the per-agent overrides below change it ' +
        'further. An ' +
        'active agent is told when a value changes for it; one that is ' +
        'not active learns it inside its next turn.',
    );
  });

  it('shows every setting: its value in its edit control, where it comes from and its help', async () => {
    const page = await open(withServer({ 'server.history_days': 7 }));
    expect(page.querySelectorAll('table.settings tr[data-key]').length).toBe(5);
    const min = row(page, 'agent.min_interval');
    expect(shown(page, 'agent.min_interval')).toBe('1m');
    expect(button(min.querySelector('td.value')!, 'Save')).toBeTruthy();
    expect(button(min.querySelector('td.value')!, 'Reset')).toBeTruthy();
    expect(text(min.querySelector('td.from'))).toBe('built-in default');
    // A setting's key breaks only after "_" (the owner, 2026-11-03). It
    // shows without its group, which the section says (the owner,
    // 2026-12-12: "omit server. and agent. prefixes"); the whole name is
    // its tooltip.
    expect(min.querySelector('td.key')!.classList).toContain('id-like');
    expect(parts(min.querySelector('td.key'))).toEqual(['min_', 'interval']);
    expect(text(min.querySelector('td.key'))).toBe('min_interval');
    expect(min.querySelector('td.key')!.getAttribute('title')).toBe(
      'agent.min_interval',
    );
    expect(min.querySelector('td.help')!.classList).not.toContain('id-like');
    // the group says whose a setting is: no Scope column
    expect(min.querySelector('td.scope')).toBeNull();
    expect(text(min.querySelector('td.help'))).toBe(
      'a prompt starts a turn at most this often; so do wakes that go into a running turn',
    );
    const days = row(page, 'server.history_days');
    expect(text(days.querySelector('td.key'))).toBe('history_days');
    expect(days.querySelector('td.key')!.getAttribute('title')).toBe(
      'server.history_days',
    );
    // a name without a group shows as it is
    expect(text(row(page, 'sample_switch').querySelector('td.key'))).toBe(
      'sample_switch',
    );
    // the field's label keeps the whole name
    expect(
      days.querySelector('td.value input')!.getAttribute('aria-label'),
    ).toBe('Value of server.history_days');
    expect(shown(page, 'server.history_days')).toBe('7');
    expect(text(days.querySelector('td.from'))).toBe('set');
    expect(shown(page, 'sample_switch')).toBe(true);
  });

  // 1.3.2: the page does not reload itself for another version of the
  // server while a text is not sent (upgrade.ts); a setting's value is one
  // while it differs from the saved value
  it('marks a value as a draft while it differs from the saved one', async () => {
    const page = await open();
    const edit = () =>
      row(page, 'agent.min_interval').querySelector('.inline-edit')!;
    const field = 'input[aria-label="Value of agent.min_interval"]';
    expect(edit().hasAttribute('data-draft')).toBe(false);
    type(edit().querySelector(field), '2m');
    await settle(fixture);
    expect(edit().hasAttribute('data-draft')).toBe(true);
    // typed back to the saved value: no draft
    type(edit().querySelector(field), '1m');
    await settle(fixture);
    expect(edit().hasAttribute('data-draft')).toBe(false);
    // saved: the value is the server's now
    type(edit().querySelector(field), '2m');
    await settle(fixture);
    button(edit(), 'Save')!.click();
    patch().flush(withServer({ 'agent.min_interval': '2m' }));
    await settle(fixture);
    expect(edit().hasAttribute('data-draft')).toBe(false);
    // no other row is marked
    expect(page.querySelectorAll('table.settings [data-draft]').length).toBe(0);
  });

  // The review's second look before 1.3.2: the server takes 120s as 2m;
  // with 2m saved already nothing changed for the page, which kept "120s"
  // in the field, Save enabled, and the value marked as not sent for good.
  it('a saved value shows as the server keeps it: one that the server reads as the saved one is no draft', async () => {
    const page = await open(withServer({ 'agent.min_interval': '2m' }));
    const edit = () =>
      row(page, 'agent.min_interval').querySelector('.inline-edit')!;
    const field = () =>
      edit().querySelector(
        'input[aria-label="Value of agent.min_interval"]',
      ) as HTMLInputElement;
    type(field(), '120s');
    await settle(fixture);
    expect(edit().hasAttribute('data-draft')).toBe(true);
    button(edit(), 'Save')!.click();
    const req = patch();
    expect(req.request.body).toEqual({
      server: { 'agent.min_interval': '120s' },
    });
    // the server's answer: 2m, as before
    req.flush(withServer({ 'agent.min_interval': '2m' }));
    await settle(fixture);
    expect(field().value).toBe('2m');
    expect(edit().hasAttribute('data-draft')).toBe(false);
    expect(button(edit(), 'Save')!.disabled).toBe(true);
    // Reset does the same: the default shows, and nothing is marked
    type(field(), '3m');
    await settle(fixture);
    button(edit(), 'Reset')!.click();
    patch().flush(withServer({}));
    await settle(fixture);
    expect(field().value).toBe('1m');
    expect(edit().hasAttribute('data-draft')).toBe(false);
  });

  it('admin sets a value as typed and sees the saved one', async () => {
    const page = await open();
    const min = row(page, 'agent.min_interval');
    const save = button(min, 'Save')!;
    expect(save.disabled).toBe(true);
    type(
      min.querySelector('input[aria-label="Value of agent.min_interval"]'),
      '2m',
    );
    await settle(fixture);
    expect(save.disabled).toBe(false);
    save.click();
    const req = patch();
    expect(req.request.body).toEqual({
      server: { 'agent.min_interval': '2m' },
    });
    req.flush(withServer({ 'agent.min_interval': '2m' }));
    await settle(fixture);
    expect(shown(page, 'agent.min_interval')).toBe('2m');
    expect(save.disabled).toBe(true);
    expect(text(row(page, 'agent.min_interval').querySelector('td.from'))).toBe(
      'set for all agents',
    );
    expect(text(page.querySelector('.notice'))).toBe('Saved min_interval.');
    // the outcome stands in the group of the setting: above the agents' table
    expect(
      page
        .querySelector('.notice')!
        .compareDocumentPosition(
          page.querySelector('table.settings[data-group="agent"]')!,
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      page
        .querySelector('.notice')!
        .compareDocumentPosition(
          page.querySelector('table.settings[data-group="server"]')!,
        ) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });

  it('saving one server value keeps what the owner typed, but did not save yet, in another row', async () => {
    const page = await open();
    type(row(page, 'server.history_days').querySelector('input'), '7');
    type(row(page, 'agent.min_interval').querySelector('input'), '2m');
    await settle(fixture);
    button(row(page, 'agent.min_interval'), 'Save')!.click();
    patch().flush(withServer({ 'agent.min_interval': '2m' }));
    await settle(fixture);
    const days = row(page, 'server.history_days');
    expect((days.querySelector('input') as HTMLInputElement).value).toBe('7');
    expect(button(days, 'Save')!.disabled).toBe(false);
    expect(
      (
        row(page, 'agent.min_interval').querySelector(
          'input',
        ) as HTMLInputElement
      ).value,
    ).toBe('2m');
  });

  it("a rule's second setting cannot be one the rule already has, so no value is ever dropped", async () => {
    const page = await open(view({ rules: [] }));
    button(page, 'Add a Rule')!.click();
    await settle(fixture);
    const editor = page.querySelector('.editor')!;
    type(editor.querySelector('#rule-match'), 'b:*');
    const first = (
      editor.querySelector(
        'select[aria-label="Setting 1"]',
      ) as HTMLSelectElement
    ).value;
    expect(first).toBe('agent.min_interval');
    type(editor.querySelector('input[aria-label="Value 1"]'), '3m');
    button(editor, 'Add a Setting')!.click();
    await settle(fixture);
    const second = editor.querySelector(
      'select[aria-label="Setting 2"]',
    ) as HTMLSelectElement;
    expect([...second.options].map((o) => o.value)).not.toContain(first);
    // the third: neither of the first two
    button(editor, 'Add a Setting')!.click();
    await settle(fixture);
    const third = editor.querySelector(
      'select[aria-label="Setting 3"]',
    ) as HTMLSelectElement;
    expect([...third.options].map((o) => o.value)).not.toContain(first);
    expect([...third.options].map((o) => o.value)).not.toContain(second.value);
    // every agent setting is in the rule now: there is nothing left to add
    button(editor, 'Add a Setting')!.click();
    await settle(fixture);
    expect(editor.querySelector('select[aria-label="Setting 4"]')).toBeNull();
    button(editor, 'Save Rule')!.click();
    const req = patch();
    expect(Object.keys(req.request.body.rules[0].settings).sort()).toEqual([
      'agent.approval_mode',
      'agent.min_interval',
      'agent.question_mode',
    ]);
    req.flush(view({ rules: req.request.body.rules }));
    await settle(fixture);
  });

  it('admin resets a value to its built-in default (sends null)', async () => {
    const page = await open(withServer({ 'agent.min_interval': '5m' }));
    expect(button(row(page, 'agent.question_mode'), 'Reset')!.disabled).toBe(
      true,
    );
    button(row(page, 'agent.min_interval'), 'Reset')!.click();
    const req = patch();
    expect(req.request.body).toEqual({
      server: { 'agent.min_interval': null },
    });
    req.flush(view());
    await settle(fixture);
    expect(text(row(page, 'agent.min_interval').querySelector('td.from'))).toBe(
      'built-in default',
    );
    expect(text(page.querySelector('.notice'))).toBe(
      'min_interval is back to its built-in default.',
    );
  });

  it('choices are a list and switches a checkbox', async () => {
    const page = await open();
    const mode = row(page, 'agent.question_mode').querySelector('select')!;
    expect([...mode.options].map((o) => o.value)).toEqual([
      'ask',
      'auto_answer',
    ]);
    expect(mode.value).toBe('ask');
    choose(mode, 'auto_answer');
    await settle(fixture);
    button(row(page, 'agent.question_mode'), 'Save')!.click();
    const first = patch();
    expect(first.request.body).toEqual({
      server: { 'agent.question_mode': 'auto_answer' },
    });
    first.flush(withServer({ 'agent.question_mode': 'auto_answer' }));
    await settle(fixture);

    const box = row(page, 'sample_switch').querySelector(
      'input[type=checkbox]',
    ) as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    button(row(page, 'sample_switch'), 'Save')!.click();
    expect(patch().request.body).toEqual({
      server: { sample_switch: false },
    });
  });

  // The owner, 2026-11-08: a mode is a list of its values, Agent… and Job…,
  // each with a second list of the registered agents or the defined jobs.
  it('a mode is its values, Agent… or Job…, with a list of agents or jobs', async () => {
    const page = await open();
    const cell = () =>
      row(page, 'agent.approval_mode').querySelector('td.value')!;
    const kind = () =>
      cell().querySelector(
        'select[aria-label="Value of agent.approval_mode"]',
      ) as HTMLSelectElement;
    const pick = () =>
      cell().querySelector('select.mode-target') as HTMLSelectElement | null;
    expect([...kind().options].map((o) => text(o))).toEqual([
      'ask',
      'allow',
      'Agent…',
      'Job…',
    ]);
    expect(kind().value).toBe('ask');
    expect(pick()).toBeNull();

    choose(kind(), 'agent:');
    await settle(fixture);
    expect(pick()!.getAttribute('aria-label')).toBe(
      'Agent for agent.approval_mode',
    );
    expect([...pick()!.options].map((o) => o.value)).toEqual([
      '',
      'kaggle:lead',
      'kaggle:worker',
    ]);
    // no agent picked yet: nothing to save
    expect(button(cell(), 'Save')!.disabled).toBe(true);
    choose(pick(), 'kaggle:worker');
    await settle(fixture);
    button(cell(), 'Save')!.click();
    const saved = patch();
    expect(saved.request.body).toEqual({
      server: { 'agent.approval_mode': 'agent:kaggle:worker' },
    });
    saved.flush(withServer({ 'agent.approval_mode': 'agent:kaggle:worker' }));
    await settle(fixture);
    expect(kind().value).toBe('agent:');
    expect(pick()!.value).toBe('kaggle:worker');

    choose(kind(), 'job:');
    await settle(fixture);
    expect(pick()!.getAttribute('aria-label')).toBe(
      'Job for agent.approval_mode',
    );
    expect([...pick()!.options].map((o) => o.value)).toEqual([
      '',
      'answerer',
      'nightly',
    ]);
    choose(pick(), 'answerer');
    await settle(fixture);
    button(cell(), 'Save')!.click();
    expect(patch().request.body).toEqual({
      server: { 'agent.approval_mode': 'job:answerer' },
    });
  });

  it('a saved mode whose agent or job is gone still shows, marked', async () => {
    const page = await open(
      withServer({ 'agent.approval_mode': 'agent:team:gone' }),
    );
    const cell = row(page, 'agent.approval_mode').querySelector('td.value')!;
    const pick = cell.querySelector('select.mode-target') as HTMLSelectElement;
    expect(pick.value).toBe('team:gone');
    expect(
      [...pick.options].map((o) => text(o)).filter((t) => t.includes('gone')),
    ).toEqual(['team:gone (not registered)']);
    // nothing changed: Save stays off
    expect(button(cell, 'Save')!.disabled).toBe(true);
  });

  it("shows the server's message, naming the key, when it refuses a change", async () => {
    const page = await open();
    const min = row(page, 'agent.min_interval');
    type(min.querySelector('input'), 'soon');
    await settle(fixture);
    button(min, 'Save')!.click();
    apiError(
      patch(),
      400,
      'bad_setting',
      'agent.min_interval: expected a duration like 90s, 5m or 1h30m (got ' +
        '"soon")',
    );
    await settle(fixture);
    expect(text(page.querySelector('.errmsg'))).toContain(
      'agent.min_interval: expected a duration',
    );
    // What was typed stays, unsaved, for the owner to fix.
    expect(shown(page, 'agent.min_interval')).toBe('soon');
    expect(button(row(page, 'agent.min_interval'), 'Save')!.disabled).toBe(
      false,
    );
    expect(text(row(page, 'agent.min_interval').querySelector('td.from'))).toBe(
      'built-in default',
    );
  });

  it('rules: admin adds a rule; the whole list is sent', async () => {
    const page = await open();
    const rules = () =>
      [...page.querySelectorAll('table.rules tbody tr[data-rule]')].map((r) =>
        text(r.querySelector('td.match')),
      );
    expect(rules()).toEqual(['kaggle:*', 'a:*']);
    // a rule's settings by their names without the group; the whole name
    // is the tooltip
    const pair = page.querySelector('table.rules tr[data-rule="1"] .pair')!;
    expect(text(pair)).toBe('question_mode = auto_answer');
    expect(pair.querySelector('code')!.getAttribute('title')).toBe(
      'agent.question_mode',
    );
    expect(text(page.querySelector('app-rules p.muted'))).toBe(
      'A rule sets values for the agents whose ID matches its pattern (* ' +
        'matches anything; separate several patterns with commas). The ' +
        'first matching rule counts; a per-agent override counts more.',
    );
    button(page, 'Add a Rule')!.click();
    await settle(fixture);
    const editor = page.querySelector('.editor')!;
    type(editor.querySelector('#rule-match'), 'b:*');
    const key = editor.querySelector(
      'select[aria-label="Setting 1"]',
    ) as HTMLSelectElement;
    expect(key.value).toBe('agent.min_interval');
    expect([...key.options].map((o) => o.value)).toEqual([
      'agent.min_interval',
      'agent.question_mode',
      'agent.approval_mode',
    ]);
    // the list shows the names without the group; what is sent is whole
    expect([...key.options].map((o) => text(o))).toEqual([
      'min_interval',
      'question_mode',
      'approval_mode',
    ]);
    type(editor.querySelector('input[aria-label="Value 1"]'), '3m');
    button(editor, 'Add a Setting')!.click();
    await settle(fixture);
    choose(editor.querySelector('select[aria-label="Value 2"]'), 'auto_answer');
    await settle(fixture);
    button(editor, 'Save Rule')!.click();
    const req = patch();
    expect(req.request.body).toEqual({
      rules: [
        {
          match: 'kaggle:*',
          settings: { 'agent.question_mode': 'auto_answer' },
        },
        { match: 'a:*', settings: { 'agent.min_interval': '5m' } },
        {
          match: 'b:*',
          settings: {
            'agent.min_interval': '3m',
            'agent.question_mode': 'auto_answer',
          },
        },
      ],
    });
    req.flush(view({ rules: req.request.body.rules }));
    await settle(fixture);
    expect(rules()).toEqual(['kaggle:*', 'a:*', 'b:*']);
    expect(page.querySelector('.editor')).toBeNull();
  });

  it('rules: admin edits, moves and removes rules', async () => {
    const page = await open();
    button(page.querySelector('tr[data-rule="1"]')!, 'Edit')!.click();
    await settle(fixture);
    const editor = page.querySelector('.editor')!;
    expect(
      (editor.querySelector('#rule-match') as HTMLInputElement).value,
    ).toBe('kaggle:*');
    type(editor.querySelector('#rule-match'), 'kaggle:*,casmi:*');
    await settle(fixture);
    button(editor, 'Save Rule')!.click();
    const edited = patch();
    expect(edited.request.body.rules[0]).toEqual({
      match: 'kaggle:*,casmi:*',
      settings: { 'agent.question_mode': 'auto_answer' },
    });
    apiError(
      edited,
      400,
      'bad_pattern',
      'a pattern is one or more IDs with * wildcards',
    );
    await settle(fixture);
    expect(text(page.querySelector('.errmsg'))).toContain(
      'a pattern is one or more IDs',
    );
    expect(page.querySelector('.editor')).not.toBeNull();
    button(page.querySelector('.editor')!, 'Cancel')!.click();
    await settle(fixture);

    button(page, 'Move rule 1 down')!.click();
    const moved = patch();
    expect(
      moved.request.body.rules.map((r: { match: string }) => r.match),
    ).toEqual(['a:*', 'kaggle:*']);
    moved.flush(view({ rules: moved.request.body.rules }));
    await settle(fixture);
    expect(button(page, 'Move rule 1 up')!.disabled).toBe(true);
    expect(button(page, 'Move rule 2 down')!.disabled).toBe(true);

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    button(page.querySelector('tr[data-rule="2"]')!, 'Remove')!.click();
    expect(confirm).toHaveBeenCalledWith('Remove rule 2 (kaggle:*)?');
    expect(patch().request.body).toEqual({
      rules: [{ match: 'a:*', settings: { 'agent.min_interval': '5m' } }],
    });
    confirm.mockRestore();
  });

  it('per-agent overrides: admin adds, changes and removes one', async () => {
    const page = await open();
    expect(text(page.querySelector('app-agent-values p.muted'))).toBe(
      'Values set for one agent ID. They count more than the agent rules ' +
        'and the values for all agents.',
    );
    const own = page.querySelector(
      'table.agent-values ' +
        'tr[data-agent="kaggle:lead"][data-key="agent.min_interval"]',
    )!;
    expect(text(own.querySelector('td.value'))).toBe('2m');
    expect(own.querySelector('td.id a.id-link')!.getAttribute('href')).toBe(
      '/agents?agent=kaggle:lead',
    );
    for (const c of ['id', 'key'])
      expect(own.querySelector(`td.${c}`)!.classList, c).toContain('id-like');
    // A rule's pattern too.
    const match = page.querySelector('table.rules tr[data-rule="1"] td.match')!;
    expect(match.classList).toContain('id-like');
    expect(parts(match)).toEqual(['kaggle:', '*']);
    expect(parts(own.querySelector('td.key'))).toEqual(['min_', 'interval']);
    expect(own.querySelector('td.key')!.getAttribute('title')).toBe(
      'agent.min_interval',
    );
    expect(
      [...page.querySelectorAll('#agent-value-key option')].map((o) => [
        o.getAttribute('value'),
        text(o),
      ]),
    ).toEqual([
      ['agent.min_interval', 'min_interval'],
      ['agent.question_mode', 'question_mode'],
      ['agent.approval_mode', 'approval_mode'],
    ]);
    expect(text(own.querySelector('td.id code'))).toBe('kaggle:lead');
    expect(
      [...page.querySelectorAll('#known-agents option')].map((o) =>
        o.getAttribute('value'),
      ),
    ).toEqual(['kaggle:lead', 'kaggle:worker']);

    type(page.querySelector('#agent-value-id'), 'kaggle:worker');
    choose(page.querySelector('#agent-value-key'), 'agent.question_mode');
    await settle(fixture);
    choose(
      page.querySelector('select[aria-label="Value for the agent"]'),
      'auto_answer',
    );
    await settle(fixture);
    button(page.querySelector('.add-row')!, 'Add')!.click();
    const added = patch();
    expect(added.request.body).toEqual({
      agents: { 'kaggle:worker': { 'agent.question_mode': 'auto_answer' } },
    });
    const both = {
      'kaggle:lead': { 'agent.min_interval': '2m' },
      'kaggle:worker': { 'agent.question_mode': 'auto_answer' },
    };
    added.flush(view({ agents: both }));
    await settle(fixture);
    expect(text(page.querySelector('.notice'))).toBe(
      'Set question_mode for kaggle:worker.',
    );
    expect(
      page.querySelectorAll('table.agent-values tbody tr[data-agent]').length,
    ).toBe(2);
    expect(
      (page.querySelector('#agent-value-key') as HTMLSelectElement).value,
    ).toBe('agent.question_mode');
    expect(
      (page.querySelector('#agent-value-id') as HTMLInputElement).value,
    ).toBe('');

    const lead = () =>
      page.querySelector('table.agent-values tr[data-agent="kaggle:lead"]')!;
    button(lead(), 'Change')!.click();
    await settle(fixture);
    type(lead().querySelector('input[type=text]'), '4m');
    await settle(fixture);
    button(lead(), 'Save')!.click();
    const changed = patch();
    expect(changed.request.body).toEqual({
      agents: { 'kaggle:lead': { 'agent.min_interval': '4m' } },
    });
    changed.flush(
      view({ agents: { 'kaggle:lead': { 'agent.min_interval': '4m' } } }),
    );
    await settle(fixture);
    expect(text(lead().querySelector('td.value'))).toBe('4m');

    button(lead(), 'Remove')!.click();
    const removed = patch();
    expect(removed.request.body).toEqual({
      agents: { 'kaggle:lead': { 'agent.min_interval': null } },
    });
    removed.flush(view({ agents: {} }));
    await settle(fixture);
    expect(text(page.querySelector('.notice'))).toBe(
      'Removed min_interval from kaggle:lead.',
    );
    expect(text(page.querySelector('table.agent-values tbody'))).toBe(
      'No per-agent overrides.',
    );
  });
});
