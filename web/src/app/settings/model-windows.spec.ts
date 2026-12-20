/*
 * Unit tests of the Settings page's Model Windows section (1.6.0; the
 * owner, 2026-12-19: "implement 2,3,6", of "The same work would stop a
 * compaction threshold from being set above a model's real window."): the
 * models' windows as Autocode learned them from refusals, each with the
 * cap it puts on agent.compact_at and how it was learned, and Forget. The
 * section shows only when something is learned or remembered.
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  apiError,
  button,
  el,
  settle,
  setup,
  signedIn,
  text,
} from '../../testing/helpers';
import { localTime } from '../format';
import { ModelWindows } from './model-windows';

const AT = '2026-12-19T20:02:00.000Z';
const BIG = {
  model: 'gw/big',
  window: 400_000,
  cap: 360_000,
  by: 'text',
  learned_at: AT,
  refused: null,
  held: 150_000,
  agents: 3,
};
const TWICE = {
  ...BIG,
  model: 'gw/two',
  window: 391_000,
  cap: 351_900,
  by: 'twice',
  agents: 1,
};
const ONCE = {
  model: 'plan/astra',
  window: null,
  cap: null,
  by: null,
  learned_at: null,
  refused: { context: 380_000, at: AT, agent: 'team:a' },
  held: 380_000,
  agents: 2,
};

describe('ModelWindows', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ModelWindows>;

  let asked: string[];

  beforeEach(() => {
    http = setup();
    asked = [];
    vi.spyOn(window, 'confirm').mockImplementation((q) => {
      asked.push(String(q));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    http.verify();
  });

  const read = () => http.expectOne({ method: 'GET', url: '/v1/windows' });
  const sent = () => http.expectOne({ method: 'POST', url: '/v1/windows' });

  async function open(windows: unknown[]): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(ModelWindows);
    read().flush({ windows });
    await settle(fixture);
    return el(fixture);
  }
  const cells = (page: HTMLElement) =>
    [...page.querySelectorAll('table.windows tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].slice(0, 6).map((td) => text(td)),
    );

  it('nothing learned: no section at all; a list that cannot be read shows none either', async () => {
    const page = await open([]);
    expect(page.querySelector('section.model-windows')).toBeNull();
    fixture.destroy();
    signedIn();
    fixture = TestBed.createComponent(ModelWindows);
    apiError(read(), 404, 'not_found', 'no such route');
    await settle(fixture);
    expect(el(fixture).querySelector('section.model-windows')).toBeNull();
  });

  it('the table: each model with its window, the cap, how it was learned, what it took and its agents; one refusal alone is not a window yet', async () => {
    const page = await open([BIG, TWICE, ONCE]);
    expect(text(page.querySelector('h2.fold-heading'))).toBe('Model Windows');
    expect(text(page.querySelector('section.model-windows p.muted'))).toContain(
      "No agent's compaction threshold on a model is above 90% of its " +
        'learned window',
    );
    expect(
      [...page.querySelectorAll('table.windows thead th')].map((th) =>
        text(th),
      ),
    ).toEqual([
      'Model',
      'Window',
      'Compacted At',
      'Learned',
      'Took',
      'Agents',
      '',
    ]);
    const when = localTime(AT);
    expect(cells(page)).toEqual([
      [
        'gw/big',
        '400,000',
        '360,000',
        `from a refusal's text, ${when}`,
        '150,000',
        '3',
      ],
      [
        'gw/two',
        '391,000',
        '351,900',
        `from two refusals, ${when}`,
        '150,000',
        '1',
      ],
      [
        'plan/astra',
        '—',
        '—',
        `not yet: one refusal at 380,000 tokens, ${when}`,
        '380,000',
        '2',
      ],
    ]);
    expect(
      [...page.querySelectorAll('table.windows tbody button')].map((b) =>
        b.getAttribute('aria-label'),
      ),
    ).toEqual(['Forget gw/big', 'Forget gw/two', 'Forget plan/astra']);
  });

  it('Forget sends the model to be cleared, and the table follows; the last one gone, the section goes', async () => {
    const page = await open([BIG, ONCE]);
    button(page, 'Forget gw/big')!.click();
    expect(asked).toEqual([
      "Forget what was learned of gw/big's window? Its agents' compaction " +
        "thresholds are the settings' again.",
    ]);
    const req = sent();
    expect(req.request.body).toEqual({ model: 'gw/big', clear: true });
    req.flush({ windows: [ONCE] });
    await settle(fixture);
    expect(cells(page).map((r) => r[0])).toEqual(['plan/astra']);
    expect(text(page.querySelector('p.notice'))).toBe(
      "gw/big: what was learned of its window is forgotten; its agents' " +
        "thresholds are the settings' again.",
    );
    button(page, 'Forget plan/astra')!.click();
    sent().flush({ windows: [] });
    await settle(fixture);
    expect(page.querySelector('section.model-windows')).toBeNull();
  });

  it('a Forget that fails says why, and the table stays', async () => {
    const page = await open([BIG]);
    button(page, 'Forget gw/big')!.click();
    apiError(sent(), 404, 'no_window', 'nothing is learned of gw/big');
    await settle(fixture);
    expect(text(page.querySelector('p.errmsg'))).toBe(
      'nothing is learned of gw/big',
    );
    expect(cells(page).length).toBe(1);
  });

  it('a Forget that is not confirmed sends nothing', async () => {
    const page = await open([BIG]);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    button(page, 'Forget gw/big')!.click();
    await settle(fixture);
    http.expectNone('/v1/windows');
    expect(cells(page).length).toBe(1);
  });
});
