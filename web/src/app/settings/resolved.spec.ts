/*
 * Unit tests of the table of the settings as one agent gets them (the owner,
 * 2026-12-12: "move resolve per agent to be a button in agents tab"): read
 * when it opens and again when its page was refreshed, the names without
 * their group, where each value comes from, and what a failed read shows.
 */

import type {
  HttpTestingController,
  TestRequest,
} from '@angular/common/http/testing';
import { Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  apiError,
  el,
  parts,
  settle,
  setup,
  signedIn,
  text,
} from '../../testing/helpers';
import { ResolvedTable, sourceText } from './resolved';

@Component({
  imports: [ResolvedTable],
  template: `<app-resolved-settings [agent]="agent()" [refresh]="n()" />`,
})
class Host {
  readonly agent = signal('kaggle:lead');
  readonly n = signal(1);
}

const ANSWER = {
  agent: 'kaggle:lead',
  values: {
    'agent.min_interval': '2m',
    'agent.question_mode': 'auto_answer',
    'agent.approval_mode': 'allow',
    'server.history_days': 30,
  },
  sources: {
    'agent.min_interval': 'agent',
    'agent.question_mode': 'rule 1 (kaggle:*)',
    'agent.approval_mode': 'all agents',
    'server.history_days': 'default',
  },
};

describe('ResolvedTable', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<Host>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  function asked(agent = 'kaggle:lead'): TestRequest {
    return http.expectOne(
      (r) => r.url === '/v1/settings' && r.params.get('agent') === agent,
    );
  }

  async function open(): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(Host);
    await settle(fixture);
    return el(fixture);
  }

  const rows = (page: HTMLElement) =>
    [...page.querySelectorAll('table.resolved tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => text(td)),
    );

  it('reads the settings as the agent gets them, and says so meanwhile; the names without their group, and where each value comes from', async () => {
    const page = await open();
    expect(text(page.querySelector('p[role="status"]'))).toBe(
      'Reading the settings...',
    );
    expect(page.querySelector('table.resolved')).toBeNull();
    asked().flush(ANSWER);
    await settle(fixture);
    expect(page.querySelector('p[role="status"]')).toBeNull();
    const table = page.querySelector('table.resolved')!;
    expect(table.getAttribute('data-agent')).toBe('kaggle:lead');
    expect(
      [...table.querySelectorAll('thead th')].map((th) => text(th)),
    ).toEqual(['Setting', 'Value', 'From']);
    // the agents' settings alone: a setting of the server is no agent's
    expect(rows(page)).toEqual([
      ['min_interval', '2m', 'a per-agent override'],
      ['question_mode', 'auto_answer', 'rule 1 (kaggle:*)'],
      ['approval_mode', 'allow', 'set for all agents'],
    ]);
    // a name stays on one line; the whole name is its tooltip
    const key = table.querySelector(
      'tr[data-key="agent.min_interval"] td.key',
    )!;
    expect(key.classList).toContain('id-like');
    expect(parts(key)).toEqual(['min_', 'interval']);
    expect(key.getAttribute('title')).toBe('agent.min_interval');
  });

  it("where a value comes from, in the page's words", () => {
    expect(sourceText('default')).toBe('built-in default');
    expect(sourceText('all agents')).toBe('set for all agents');
    expect(sourceText('agent')).toBe('a per-agent override');
    expect(sourceText('rule 2 (a:*)')).toBe('rule 2 (a:*)');
    expect(sourceText(undefined)).toBe('');
  });

  it('reads them again when its page was refreshed; a failed read says why above what was read before; an older answer does not replace a newer one', async () => {
    const page = await open();
    asked().flush(ANSWER);
    await settle(fixture);
    // the page was refreshed: asked again, the table stays meanwhile
    fixture.componentInstance.n.set(2);
    await settle(fixture);
    const second = asked();
    expect(rows(page).length).toBe(3);
    expect(page.querySelector('p[role="status"]')).toBeNull();
    second.flush({
      ...ANSWER,
      values: { ...ANSWER.values, 'agent.min_interval': '9m' },
      sources: { ...ANSWER.sources, 'agent.min_interval': 'all agents' },
    });
    await settle(fixture);
    expect(rows(page)[0]).toEqual(['min_interval', '9m', 'set for all agents']);
    // a read that fails: why, above what was read before
    fixture.componentInstance.n.set(3);
    await settle(fixture);
    apiError(asked(), 500, 'internal', 'the server is busy');
    await settle(fixture);
    expect(text(page.querySelector('p.errmsg'))).toBe('the server is busy');
    expect(rows(page)[0]).toEqual(['min_interval', '9m', 'set for all agents']);
    // the next good read takes the error away
    fixture.componentInstance.n.set(4);
    await settle(fixture);
    const slow = asked();
    fixture.componentInstance.n.set(5);
    await settle(fixture);
    asked().flush(ANSWER);
    await settle(fixture);
    expect(page.querySelector('p.errmsg')).toBeNull();
    expect(rows(page)[0]).toEqual([
      'min_interval',
      '2m',
      'a per-agent override',
    ]);
    // the older answer comes last: it changes nothing
    slow.flush({
      ...ANSWER,
      values: { ...ANSWER.values, 'agent.min_interval': '1h' },
    });
    await settle(fixture);
    expect(rows(page)[0]).toEqual([
      'min_interval',
      '2m',
      'a per-agent override',
    ]);
  });

  it('a first read that fails says why, with no table; another agent is read anew', async () => {
    const page = await open();
    apiError(asked(), 404, 'not_found', 'no such agent');
    await settle(fixture);
    expect(text(page.querySelector('p.errmsg'))).toBe('no such agent');
    expect(page.querySelector('table.resolved')).toBeNull();
    expect(page.querySelector('p[role="status"]')).toBeNull();
    fixture.componentInstance.agent.set('kaggle:worker');
    await settle(fixture);
    // nothing of the agent before shows while the new one is read
    expect(page.querySelector('p.errmsg')).toBeNull();
    expect(text(page.querySelector('p[role="status"]'))).toBe(
      'Reading the settings...',
    );
    asked('kaggle:worker').flush({ ...ANSWER, agent: 'kaggle:worker' });
    await settle(fixture);
    expect(
      page.querySelector('table.resolved')!.getAttribute('data-agent'),
    ).toBe('kaggle:worker');
  });
});
