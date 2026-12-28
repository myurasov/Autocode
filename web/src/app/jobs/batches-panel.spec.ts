/*
 * Unit tests of the batches of runs on the Jobs page (1.8.0) against a mocked
 * server: nothing without a batch; how far each is, what it spent of its
 * ceiling and what it waits for; its sub-row with a line a run; Go On,
 * Change, Cancel Rest and Cancel All; the 10 s refresh.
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
import { REFRESH_MS } from '../agents/agents-page';
import type { Batch } from '../api';
import { BatchesPanel } from './batches-panel';

const batch = (more: Partial<Batch> = {}): Batch => ({
  id: 'b_1a2b3c4d',
  job: 'team:build',
  started_by: 'team:lead',
  state: 'working',
  total: 40,
  waiting: 20,
  working: 8,
  over: 12,
  succeeded: 11,
  failed: 1,
  cancelled: 0,
  not_started: 0,
  spent: 14.2,
  at_once: 8,
  usd: 80,
  tell: null,
  waits: null,
  created_at: '2026-12-28T06:00:00.000Z',
  ended_at: null,
  ...more,
});
const URL = '/v1/batches/b_1a2b3c4d';

describe('BatchesPanel', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<BatchesPanel>;
  let said: { text: string; failed: boolean }[];

  beforeEach(() => {
    http = setup();
    said = [];
  });
  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
  });

  const load = async (batches: Batch[]) => {
    http.expectOne('/v1/batches').flush({ batches });
    await settle(fixture);
  };
  async function open(batches: Batch[]): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(BatchesPanel);
    fixture.componentInstance.said.subscribe((s) => said.push(s));
    await settle(fixture);
    await load(batches);
    return el(fixture);
  }
  const row = (page: HTMLElement, id = 'b_1a2b3c4d') =>
    page.querySelector(`table.batches tr[data-batch="${id}"]`)!;
  const buttons = (page: HTMLElement) =>
    [...row(page).querySelectorAll('button')].map((b) => text(b));

  it('is not there without a batch', async () => {
    const page = await open([]);
    expect(text(page)).toBe('');
  });

  it('says how far each is, its cost of its ceiling, and what it waits for', async () => {
    const page = await open([
      batch({ waits: 'team:lead is at its daily cap' }),
      batch({
        id: 'b_00000002',
        started_by: 'owner',
        state: 'cancelled',
        reason: 'cancelled by the owner: enough',
        waiting: 0,
        working: 0,
        not_started: 28,
        usd: null,
        at_once: null,
        created_at: '2026-12-28T05:00:00.000Z',
        ended_at: '2026-12-28T05:30:00.000Z',
      }),
    ]);
    const one = text(row(page));
    expect(one).toContain('b_1a2b3c4d');
    expect(one).toContain('Working');
    expect(one).toContain('team:lead is at its daily cap');
    expect(one).toContain('12 of 40 over (1 failed), 8 at work, 20 waiting');
    expect(one).toContain('at most 8 at a time');
    expect(one).toContain('$14.20 of $80.00');
    expect(buttons(page)).toEqual(['Change', 'Cancel Rest', 'Cancel All']);
    const two = row(page, 'b_00000002');
    expect(text(two)).toContain('Cancelled');
    expect(text(two)).toContain('cancelled by the owner: enough');
    expect(text(two)).toContain('28 never started');
    expect(text(two)).not.toContain('at a time');
    expect(two.querySelectorAll('button').length).toBe(0);
    // newest first
    expect(
      [...page.querySelectorAll('tr[data-batch]')].map((r) =>
        r.getAttribute('data-batch'),
      ),
    ).toEqual(['b_1a2b3c4d', 'b_00000002']);
  });

  it('opens a line for each run that started', async () => {
    const page = await open([batch()]);
    (row(page) as HTMLElement).click();
    await settle(fixture);
    expect(text(page.querySelector('tr.detail')!)).toContain('Loading...');
    http.expectOne(URL).flush({
      batch: {
        ...batch(),
        runs: [
          {
            n: 1,
            run: 'team:build:2026-12-28T06:00',
            state: 'failed',
            cost: 0.4,
            text: 'seed 1',
            line: 'time limit (1h)',
          },
          { n: 2, run: null, state: 'waiting', cost: 0, text: 'x', line: '' },
        ],
      },
    });
    await settle(fixture);
    const lines = [...page.querySelectorAll('tr[data-line]')];
    expect(lines.length).toBe(1);
    expect([...lines[0]!.children].map((c) => text(c))).toEqual([
      '1',
      'team:build:2026-12-28T06:00',
      'Failed',
      '$0.40',
      'seed 1',
      'time limit (1h)',
    ]);
    expect(lines[0]!.querySelector('a')!.getAttribute('href')).toContain(
      '/jobs?run=team:build',
    );
    (row(page) as HTMLElement).click();
    await settle(fixture);
    expect(page.querySelector('tr.detail')).toBeNull();
  });

  it('Go On, for one that holds', async () => {
    const page = await open([batch({ state: 'held' })]);
    expect(text(row(page))).toContain('Holds');
    button(row(page), 'Go On')!.click();
    await settle(fixture);
    const patch = http.expectOne(URL);
    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ go_on: true });
    patch.flush({ batch: batch() });
    await settle(fixture);
    await load([batch()]);
    expect(said).toEqual([
      { text: 'Batch b_1a2b3c4d goes on.', failed: false },
    ]);
  });

  it('Change asks for both; empty is none; the server says what it does not take', async () => {
    const page = await open([batch()]);
    const asked = vi
      .spyOn(window, 'prompt')
      .mockReturnValueOnce(' 4 ')
      .mockReturnValueOnce('');
    button(row(page), 'Change')!.click();
    await settle(fixture);
    expect(asked.mock.calls.map((c) => c[1])).toEqual(['8', '80']);
    const patch = http.expectOne(URL);
    expect(patch.request.body).toEqual({ at_once: 4, usd: null });
    apiError(
      patch,
      400,
      'bad_request',
      'the job team:build runs at most 2 at a time',
    );
    await settle(fixture);
    await load([batch()]);
    expect(said[0]!.failed).toBe(true);
    expect(said[0]!.text).toContain('at most 2 at a time');
    // the ceiling alone: the other is not sent
    asked.mockReturnValueOnce('8').mockReturnValueOnce('$90');
    button(row(page), 'Change')!.click();
    await settle(fixture);
    const one = http.expectOne(URL);
    expect(one.request.body).toEqual({ usd: 90 });
    one.flush({ batch: batch({ usd: 90 }) });
    await settle(fixture);
    await load([batch()]);
    // nothing changed: nothing sent
    asked.mockReturnValueOnce('8').mockReturnValueOnce('80');
    button(row(page), 'Change')!.click();
    await settle(fixture);
    // the second question cancelled: nothing changes
    asked.mockReturnValueOnce('4').mockReturnValueOnce(null);
    button(row(page), 'Change')!.click();
    await settle(fixture);
  });

  it('Cancel Rest and Cancel All, with a reason when one is given', async () => {
    const page = await open([batch()]);
    const asked = vi.spyOn(window, 'prompt').mockReturnValueOnce(' enough ');
    button(row(page), 'Cancel Rest')!.click();
    await settle(fixture);
    expect(asked.mock.calls[0]![0]).toContain('the 20 that wait');
    const rest = http.expectOne(`${URL}/cancel`);
    expect(rest.request.body).toEqual({ text: 'enough' });
    rest.flush({ batch: batch({ state: 'ending', waiting: 0 }) });
    await settle(fixture);
    await load([batch({ state: 'ending', waiting: 0, not_started: 20 })]);
    expect(buttons(page)).toEqual(['Cancel All']);
    asked.mockReturnValueOnce('');
    button(row(page), 'Cancel All')!.click();
    await settle(fixture);
    expect(asked.mock.calls[1]![0]).toContain('its 8 working runs');
    const all = http.expectOne(`${URL}/cancel`);
    expect(all.request.body).toEqual({ running: true });
    all.flush({ batch: batch({ state: 'cancelled' }) });
    await settle(fixture);
    await load([]);
    asked.mockReturnValueOnce(null);
  });

  it('Cancel Rest of one that waits says so', async () => {
    const page = await open([batch({ waiting: 1 })]);
    const asked = vi.spyOn(window, 'prompt').mockReturnValueOnce(null);
    button(row(page), 'Cancel Rest')!.click();
    await settle(fixture);
    expect(asked.mock.calls[0]![0]).toContain(
      'OK does not start the one that waits; what works goes on.',
    );
  });

  it('refreshes every 10 s, the open one too', async () => {
    vi.useFakeTimers();
    // (settle() waits for real timers)
    const later = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
    try {
      signedIn();
      fixture = TestBed.createComponent(BatchesPanel);
      await later();
      http.expectOne('/v1/batches').flush({ batches: [batch()] });
      await later();
      fixture.detectChanges();
      const page = el(fixture);
      (row(page) as HTMLElement).click();
      await later();
      http.expectOne(URL).flush({ batch: { ...batch(), runs: [] } });
      await later(REFRESH_MS - 1);
      http.expectNone('/v1/batches');
      await later(1);
      http.expectOne('/v1/batches').flush({ batches: [batch({ over: 13 })] });
      await later();
      http.expectOne(URL).flush({ batch: { ...batch(), runs: [] } });
      await later();
      fixture.detectChanges();
      expect(text(row(page))).toContain('13 of 40 over');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });
});
