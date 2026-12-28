/*
 * Unit tests of the Inbox page against a mocked server: the open items with
 * their kind, agent (a link to its row on the Agents page), who they were sent
 * to, title, body and time; answering a message and closing an item (the list
 * refreshes after each) with the result in the toolbar; asks (tier 0d): a
 * question answered by an option, its own words or a form of several
 * questions, a permission allowed once, always (after a confirmation) or
 * rejected with a reason, an approval approved or rejected with an option and
 * a note, their notes and expiry, the server's error when someone answered
 * first; Closed with the answers given; the empty inbox; a failed
 * answer; "Updated" in the footer; and the 10 s refresh (one at a time); the
 * Agent filter (the owner, 2026-11-17), in the address, a second after the
 * last key; Close All (the owner, 2026-11-17): the open messages and alerts
 * listed, after a confirmation, the filter's agents only; newest first by
 * default, sorted by a click on a heading, and with Closed on the open items
 * always shown past the 25 rows (the owner, 2026-11-17).
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  apiError,
  button,
  el,
  parts,
  press,
  settle,
  setup,
  signedIn,
  text,
  type,
} from '../../testing/helpers';
import { FILTER_DELAY_MS, REFRESH_MS } from '../agents/agents-page';
import type { InboxItem } from '../api';
import { contains } from '../filter';
import { localTime } from '../format';
import { InboxPage } from './inbox-page';

const ITEMS: InboxItem[] = [
  {
    id: 'ib_1',
    kind: 'message',
    agent: 'kaggle:lead',
    message_id: 'msg_1',
    title: 'Message from kaggle:lead: "Plan"',
    body: 'Line one.\nLine two.',
    created_at: '2026-10-28T10:00:00.000Z',
    closed_at: null,
    answer: null,
  },
  {
    id: 'ib_2',
    kind: 'alert',
    agent: 'kaggle:worker',
    message_id: null,
    title: 'The check of wake standup failed three times',
    body: 'exit 2',
    created_at: '2026-10-28T11:00:00.000Z',
    closed_at: null,
    answer: null,
  },
];

const ANSWERED: InboxItem = {
  ...ITEMS[0]!,
  closed_at: '2026-10-28T12:00:00.000Z',
  answer: 'Yes, go on.',
};

describe('InboxPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<InboxPage>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  function load(items = ITEMS, all = false, match?: string): void {
    const req = http.expectOne((r) => r.url === '/v1/inbox');
    expect(req.request.params.get('all')).toBe(all ? '1' : null);
    // what was typed, matched anywhere (the owner, 2026-11-17)
    expect(req.request.params.get('match')).toBe(
      match ? contains(match) : null,
    );
    req.flush({ items });
  }

  async function open(items = ITEMS): Promise<HTMLElement> {
    signedIn();
    fixture = TestBed.createComponent(InboxPage);
    load(items);
    await settle(fixture);
    return el(fixture);
  }

  const row = (page: HTMLElement, id: string) =>
    page.querySelector(`table.inbox tr[data-item="${id}"]`)!;

  it('lists the open items with kind, agent, title, body and local time (ISO in the tooltip)', async () => {
    const page = await open();
    expect(page.querySelector('h2')).toBeNull();
    // When the list last loaded: in the footer, the page's last item.
    expect(page.querySelector('.toolbar app-updated')).toBeNull();
    expect(page.lastElementChild!.tagName).toBe('FOOTER');
    expect(text(page.querySelector('footer'))).toBe('Updated 0s ago.');
    expect(
      [...page.querySelectorAll('table.inbox thead th')].map((th) => text(th)),
    ).toEqual(['Time', 'Kind', 'Agent', 'Sent To', 'Item', '']);
    // newest first (the owner, 2026-11-17)
    const rows = [...page.querySelectorAll('table.inbox tr[data-item]')];
    expect(rows.map((r) => r.getAttribute('data-item'))).toEqual([
      'ib_2',
      'ib_1',
    ]);
    const message = row(page, 'ib_1');
    const time = message.querySelector('td.time')!;
    expect(time.getAttribute('title')).toBe('2026-10-28T10:00:00.000Z');
    expect(text(time)).toBe(localTime('2026-10-28T10:00:00.000Z'));
    expect(text(message.querySelector('td.kind'))).toBe('Message');
    expect(text(message.querySelector('td.sent-to'))).toBe('owner');
    expect(parts(message.querySelector('td.agent code'))).toEqual([
      'kaggle:',
      'lead',
    ]);
    // An agent ID breaks only at its punctuation (the owner, 2026-11-23).
    for (const c of ['td.agent code', 'td.sent-to span'])
      expect(message.querySelector(c)!.classList, c).toContain('agent-id');
    expect(message.querySelector('td.agent')!.classList).toContain('id-like');
    expect(message.querySelector('td.item')!.classList).not.toContain(
      'id-like',
    );
    expect(
      message.querySelector('td.agent a.id-link')!.getAttribute('href'),
    ).toBe('/agents?agent=kaggle:lead');
    expect(text(message.querySelector('.title'))).toBe(
      'Message from kaggle:lead: "Plan"',
    );
    // The body as markdown, its lines kept (the owner, 2026-11-09).
    const body = message.querySelector('app-markdown.body')!;
    expect(body.querySelector('p')!.innerHTML).toBe('Line one.<br>Line two.');
    expect(
      message.querySelector('textarea[aria-label="Answer"]'),
    ).not.toBeNull();
    expect(button(message, 'Answer')!.disabled).toBe(true);
    expect(button(message, 'Close')!.disabled).toBe(false);
    // An alert is closed, not answered.
    const alert = row(page, 'ib_2');
    expect(text(alert.querySelector('td.kind'))).toBe('Alert');
    expect(alert.querySelector('textarea')).toBeNull();
    expect(button(alert, 'Answer')).toBeUndefined();
    expect(button(alert, 'Close')).toBeDefined();
  });

  it('says until when an answer is wanted (1.7.0)', async () => {
    const by = '2026-10-28T12:30:00.000Z';
    const page = await open([{ ...ITEMS[0]!, answer_by: by }, ITEMS[1]!]);
    expect(text(row(page, 'ib_1').querySelector('.answer-by'))).toBe(
      `Answer wanted by ${localTime(by)}`,
    );
    expect(row(page, 'ib_2').querySelector('.answer-by')).toBeNull();
  });

  it('admin answers a message: the answer goes out and the list refreshes without it', async () => {
    const page = await open();
    const message = row(page, 'ib_1');
    type(message.querySelector('textarea'), 'Yes, go on.');
    await settle(fixture);
    expect(button(message, 'Answer')!.disabled).toBe(false);
    button(message, 'Answer')!.click();
    const req = http.expectOne('/v1/inbox/ib_1/answer');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ text: 'Yes, go on.' });
    req.flush({ item: ANSWERED });
    await settle(fixture);
    load([ITEMS[1]!]);
    await settle(fixture);
    expect(page.querySelector('tr[data-item="ib_1"]')).toBeNull();
    // The result shows in the toolbar, right after Refresh.
    const toolbar = page.querySelector('.toolbar')!;
    const notice = toolbar.querySelector('.notice')!;
    expect(text(notice)).toBe('Sent the answer to kaggle:lead.');
    expect(
      button(toolbar, 'Refresh')!.nextElementSibling!.contains(notice),
    ).toBe(true);
    expect(page.querySelector('p.notice')).toBeNull();
  });

  it('admin closes an item, and the list refreshes without it', async () => {
    const page = await open();
    button(row(page, 'ib_2'), 'Close')!.click();
    const req = http.expectOne('/v1/inbox/ib_2/close');
    expect(req.request.method).toBe('POST');
    req.flush({
      item: { ...ITEMS[1]!, closed_at: '2026-10-28T12:00:00.000Z' },
    });
    await settle(fixture);
    load([ITEMS[0]!]);
    await settle(fixture);
    expect(page.querySelector('tr[data-item="ib_2"]')).toBeNull();
    expect(text(page.querySelector('.toolbar .notice'))).toBe(
      'Closed the alert about kaggle:worker.',
    );
  });

  // The review before 1.0.0: a refresh sent before an action answered after
  // the refresh that followed it, and put the closed item back.
  it('an older answer does not replace a newer list', async () => {
    const page = await open();
    button(page, 'Refresh')!.click();
    const slow = http.expectOne((r) => r.url === '/v1/inbox');
    button(row(page, 'ib_2'), 'Close')!.click();
    http.expectOne('/v1/inbox/ib_2/close').flush({
      item: { ...ITEMS[1]!, closed_at: '2026-10-28T12:00:00.000Z' },
    });
    await settle(fixture);
    load([ITEMS[0]!]);
    await settle(fixture);
    // the answer from before the close
    slow.flush({ items: ITEMS });
    await settle(fixture);
    expect(page.querySelector('tr[data-item="ib_2"]')).toBeNull();
    expect(page.querySelector('tr[data-item="ib_1"]')).not.toBeNull();
  });

  // The owner, 2026-11-17: "on inbox i want close all button".
  describe('Close All', () => {
    const ASK: InboxItem = {
      ...ITEMS[0]!,
      id: 'ask_1',
      kind: 'approval',
      title: 'Approval',
      text: 'Go?',
      routed: 'owner',
    };

    it('closes the open messages and alerts after a confirmation; asks stay', async () => {
      const page = await open([...ITEMS, ASK]);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const all = page.querySelector('.toolbar button.close-all');
      expect(text(all)).toBe('Close All');
      (all as HTMLButtonElement).click();
      expect(confirm).toHaveBeenCalledWith(
        'Close 1 message and 1 alert?\n\n' +
          'Questions, permissions and approvals stay open.',
      );
      const req = http.expectOne((r) => r.url === '/v1/inbox/close-all');
      expect(req.request.method).toBe('POST');
      expect(req.request.params.get('match')).toBeNull();
      // the items shown (the owner, 2026-11-17), newest first
      expect(req.request.body).toEqual({ ids: ['ib_2', 'ib_1'] });
      req.flush({ closed: 2 });
      await settle(fixture);
      load([ASK]);
      await settle(fixture);
      expect(text(page.querySelector('.toolbar .notice'))).toBe(
        'Closed 2 items.',
      );
      confirm.mockRestore();
    });

    it('asks nothing and does nothing when cancelled; off when none is open', async () => {
      const page = await open([...ITEMS, ASK]);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      (
        page.querySelector('.toolbar button.close-all') as HTMLButtonElement
      ).click();
      http.expectNone((r) => r.url === '/v1/inbox/close-all');
      confirm.mockRestore();
      fixture.destroy();
      const only = await open([ASK]);
      expect(
        (only.querySelector('.toolbar button.close-all') as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });

    // The review before 1.0.0: while a new filter's list was on its way,
    // the confirmation named the new filter and counted the old one's rows.
    it('is off until the list of the filter in the address shows', async () => {
      const page = await open();
      const all = () =>
        page.querySelector('.toolbar button.close-all') as HTMLButtonElement;
      expect(all().disabled).toBe(false);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      await TestBed.inject(Router).navigateByUrl('/?match=worker');
      await settle(fixture);
      expect(all().disabled).toBe(true);
      // and it closes nothing if it is reached all the same
      await (
        fixture.componentInstance as unknown as { closeAll(): Promise<void> }
      ).closeAll();
      expect(confirm).not.toHaveBeenCalled();
      http.expectNone((r) => r.url === '/v1/inbox/close-all');
      load([ITEMS[1]!], false, 'worker');
      await settle(fixture);
      expect(all().disabled).toBe(false);
      all().click();
      expect(confirm).toHaveBeenCalledWith(
        'Close 1 alert of worker?\n\n' +
          'Questions, permissions and approvals stay open.',
      );
      http
        .expectOne((r) => r.url === '/v1/inbox/close-all')
        .flush({ closed: 1 });
      await settle(fixture);
      load([], false, 'worker');
      confirm.mockRestore();
    });

    it("keeps to the Agent filter's agents", async () => {
      signedIn();
      await TestBed.inject(Router).navigateByUrl('/?match=kaggle:w*');
      fixture = TestBed.createComponent(InboxPage);
      await settle(fixture);
      load([ITEMS[1]!], false, 'kaggle:w*');
      await settle(fixture);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      (
        el(fixture).querySelector(
          '.toolbar button.close-all',
        ) as HTMLButtonElement
      ).click();
      expect(confirm).toHaveBeenCalledWith(
        'Close 1 alert of kaggle:w*?\n\n' +
          'Questions, permissions and approvals stay open.',
      );
      const req = http.expectOne((r) => r.url === '/v1/inbox/close-all');
      expect(req.request.params.get('match')).toBe('*kaggle:w*');
      expect(req.request.body).toEqual({ ids: ['ib_2'] });
      req.flush({ closed: 1 });
      await settle(fixture);
      load([], false, 'kaggle:w*');
      await settle(fixture);
      expect(text(el(fixture).querySelector('.toolbar .notice'))).toBe(
        'Closed 1 item.',
      );
      confirm.mockRestore();
    });
  });

  // The owner, 2026-11-17: "close all button should close only sessions
  // visible (considering filter if any)": the page sends the IDs it shows.
  it('Close All sends the open messages and alerts shown; with Closed on, not the closed ones or the asks', async () => {
    const ASK: InboxItem = {
      ...ITEMS[0]!,
      id: 'ask_9',
      kind: 'approval',
      title: 'Approval',
      text: 'Go?',
      routed: 'owner',
    };
    const closed = (n: number): InboxItem => ({
      ...ITEMS[0]!,
      id: `ib_c${n}`,
      created_at: new Date(Date.UTC(2026, 9, 29, 0, n)).toISOString(),
      closed_at: '2026-10-30T00:00:00.000Z',
    });
    const page = await open([]);
    const toggle = page.querySelector('#show-closed') as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    load(
      [...ITEMS, ASK, ...Array.from({ length: 30 }, (_, n) => closed(n))],
      true,
    );
    await settle(fixture);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    (
      page.querySelector('.toolbar button.close-all') as HTMLButtonElement
    ).click();
    // closed items are behind "...", but every open one shows (the Closed
    // box never hides them): no "only the items shown"
    expect(page.querySelector('tr.more-rows')).not.toBeNull();
    expect(confirm).toHaveBeenCalledWith(
      'Close 1 message and 1 alert?\n\n' +
        'Questions, permissions and approvals stay open.',
    );
    const req = http.expectOne((r) => r.url === '/v1/inbox/close-all');
    expect(req.request.body).toEqual({ ids: ['ib_2', 'ib_1'] });
    req.flush({ closed: 2 });
    await settle(fixture);
    load([ASK], true);
    await settle(fixture);
    confirm.mockRestore();
  });

  /*
   * 1.1.0 (the owner, 2026-11-20, from the review of real sessions: 51
   * messages to the owner in a week, most of them status that needs no
   * answer): a message marked as a report reads Report, in grey, and the
   * Reports box hides and shows them.
   */
  describe('reports', () => {
    const REPORT: InboxItem = {
      ...ITEMS[0]!,
      id: 'ib_3',
      report: true,
      title: 'Report from kaggle:lead: "Nightly run"',
      body: 'All three folds finished.',
      created_at: '2026-10-28T12:00:00.000Z',
    };
    const KEY = 'autocode.inbox.reports';
    beforeEach(() => localStorage.removeItem(KEY));
    afterEach(() => localStorage.removeItem(KEY));

    it('a report reads Report in its own color; the Reports box, on at first, hides and shows them and is kept in the browser', async () => {
      const page = await open([...ITEMS, REPORT]);
      const box = page.querySelector('#show-reports') as HTMLInputElement;
      expect(text(page.querySelector('label[for="show-reports"]'))).toBe(
        'Reports',
      );
      expect(box.checked).toBe(true);
      const kind = row(page, 'ib_3').querySelector('td.kind')!;
      expect(text(kind)).toBe('Report');
      expect(kind.classList).toContain('kind-report');
      expect(kind.classList).not.toContain('kind-message');
      // a plain message is a Message; a report is answered and closed alike
      expect(text(row(page, 'ib_1').querySelector('td.kind'))).toBe('Message');
      expect(button(row(page, 'ib_3'), 'Close')).toBeDefined();
      // off: the reports go from the list, with no new request
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      await settle(fixture);
      expect(page.querySelector('tr[data-item="ib_3"]')).toBeNull();
      expect(page.querySelectorAll('tr[data-item]').length).toBe(2);
      expect(localStorage.getItem(KEY)).toBe('off');
      // Close All closes what shows: not the hidden report
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      (page.querySelector('button.close-all') as HTMLButtonElement).click();
      expect(confirm).toHaveBeenCalledWith(
        'Close 1 message and 1 alert?\n\n' +
          'Questions, permissions and approvals stay open.',
      );
      // on again: back, and Close All counts it by its name
      box.checked = true;
      box.dispatchEvent(new Event('change'));
      await settle(fixture);
      expect(page.querySelector('tr[data-item="ib_3"]')).not.toBeNull();
      expect(localStorage.getItem(KEY)).toBeNull();
      (page.querySelector('button.close-all') as HTMLButtonElement).click();
      expect(confirm).toHaveBeenLastCalledWith(
        'Close 1 message, 1 report and 1 alert?\n\n' +
          'Questions, permissions and approvals stay open.',
      );
      confirm.mockRestore();
    });

    it('a page opened with the box off starts without the reports; sorting by Kind puts them under their own name', async () => {
      localStorage.setItem(KEY, 'off');
      const page = await open([...ITEMS, REPORT]);
      expect(
        (page.querySelector('#show-reports') as HTMLInputElement).checked,
      ).toBe(false);
      expect(page.querySelector('tr[data-item="ib_3"]')).toBeNull();
      // with only reports and the box off, the page says where they are
      fixture.destroy();
      const only = await open([REPORT]);
      expect(text(only.querySelector('table.inbox tbody td.muted'))).toBe(
        'Nothing but reports, which are hidden: tick Reports to see them.',
      );
    });
  });

  // The box is "Closed" (the owner, 2026-11-09).
  it('Closed lists closed items too, with the answer given', async () => {
    const page = await open([ITEMS[1]!]);
    const toggle = page.querySelector('#show-closed') as HTMLInputElement;
    expect(text(page.querySelector('label[for="show-closed"]'))).toBe('Closed');
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    load([ANSWERED, ITEMS[1]!], true);
    await settle(fixture);
    const closed = row(page, 'ib_1');
    expect(closed.classList).toContain('closed');
    expect(text(closed.querySelector('.answer'))).toBe('Answer: Yes, go on.');
    expect(closed.querySelector('textarea')).toBeNull();
    expect(closed.querySelectorAll('button').length).toBe(0);
    const state = closed.querySelector('td.actions .muted')!;
    expect(text(state)).toBe('closed');
    expect(state.getAttribute('title')).toBe(
      localTime('2026-10-28T12:00:00.000Z'),
    );
    expect(row(page, 'ib_2').classList).not.toContain('closed');

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    load([ITEMS[1]!]);
    await settle(fixture);
    expect(page.querySelector('tr[data-item="ib_1"]')).toBeNull();
  });

  // The owner, 2026-11-17: sorting by a heading; newest first by default; and
  // "closed checkbox should not hide active messages".
  describe('order', () => {
    const ids = (page: HTMLElement) =>
      [...page.querySelectorAll('table.inbox tbody tr[data-item]')].map((r) =>
        r.getAttribute('data-item'),
      );
    const sortBy = async (page: HTMLElement, label: string) => {
      const th = [...page.querySelectorAll('table.inbox thead th')].find(
        (h) => text(h) === label,
      )!;
      (th.querySelector('button.sort') as HTMLButtonElement).click();
      await settle(fixture);
      return th;
    };

    it('sorts by Time (newest first), Kind and Agent; Sent To, Item and the last column do not sort', async () => {
      const page = await open();
      const heads = [...page.querySelectorAll('table.inbox thead th')];
      expect(heads.map((h) => !!h.querySelector('button.sort'))).toEqual([
        true,
        true,
        true,
        false,
        false,
        false,
      ]);
      expect(heads[0]!.getAttribute('aria-sort')).toBe('descending');
      const time = await sortBy(page, 'Time');
      expect(time.getAttribute('aria-sort')).toBe('ascending');
      expect(ids(page)).toEqual(['ib_1', 'ib_2']);
      await sortBy(page, 'Kind');
      // Alert before Message, as they read
      expect(ids(page)).toEqual(['ib_2', 'ib_1']);
      await sortBy(page, 'Agent');
      expect(ids(page)).toEqual(['ib_1', 'ib_2']);
      expect(JSON.parse(localStorage.getItem('autocode.sort.inbox')!)).toEqual({
        key: 'agent',
        dir: 'asc',
      });
    });

    /*
     * 1.4.3 (the owner picked it from the open points, 2026-12-05). The
     * server lists the items oldest first, and two of one millisecond in
     * the order they were made. Newest first, the tie kept that order: the
     * older of the two stood first (a browser test failed on it several
     * times: "Closed 26" was not at the head).
     */
    it('two items of one millisecond: the one made later stands first when the newest come first, and last the other way round', async () => {
      const at = '2026-10-29T00:00:00.000Z';
      const same = (id: string): InboxItem => ({
        ...ITEMS[0]!,
        id,
        created_at: at,
      });
      // as the server lists them: in the order they were made
      const page = await open([same('ib_a'), same('ib_b'), same('ib_c')]);
      expect(ids(page)).toEqual(['ib_c', 'ib_b', 'ib_a']);
      await sortBy(page, 'Time');
      expect(ids(page)).toEqual(['ib_a', 'ib_b', 'ib_c']);
    });

    it('with Closed on, the open items show past the 25 rows, at their place in the order', async () => {
      const closed = (n: number): InboxItem => ({
        ...ITEMS[0]!,
        id: `ib_c${n}`,
        created_at: new Date(Date.UTC(2026, 9, 29, 0, n)).toISOString(),
        closed_at: '2026-10-30T00:00:00.000Z',
      });
      const page = await open([]);
      const toggle = page.querySelector('#show-closed') as HTMLInputElement;
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      // 30 closed items, newer than the two open ones (oldest first, as the
      // server lists them)
      load(
        [...ITEMS, ...Array.from({ length: 30 }, (_, n) => closed(n))],
        true,
      );
      await settle(fixture);
      const shown = ids(page);
      expect(shown).toContain('ib_1');
      expect(shown).toContain('ib_2');
      expect(shown.length).toBe(27);
      // the 25 newest, then the open ones after them; then "..."
      expect(shown.slice(0, 25)).toEqual(
        Array.from({ length: 25 }, (_, n) => `ib_c${29 - n}`),
      );
      expect(shown.slice(25)).toEqual(['ib_2', 'ib_1']);
      expect(page.querySelector('tr.more-rows')).not.toBeNull();
    });
  });

  it('says when the inbox is empty', async () => {
    const page = await open([]);
    expect(text(page.querySelector('table.inbox tbody'))).toBe(
      'Nothing in the inbox.',
    );
  });

  // The owner, 2026-11-17: "add filtering by agent name on inbox tab".
  describe('the Agent filter', () => {
    const ids = (page: HTMLElement) =>
      [...page.querySelectorAll('table.inbox tbody tr[data-item]')].map((r) =>
        r.getAttribute('data-item'),
      );

    it('filters by an agent pattern; the filter goes into the address, and the address sets it', async () => {
      const page = await open();
      const router = TestBed.inject(Router);
      const input = page.querySelector('#inbox-match') as HTMLInputElement;
      expect(text(page.querySelector('label[for="inbox-match"]'))).toBe(
        'Agent',
      );
      expect(input.getAttribute('placeholder')).toBe(
        'for example kaggle:* or a,b:*',
      );
      type(input, 'kaggle:w*');
      press(input, 'Enter');
      await settle(fixture);
      expect(router.url).toBe('/?match=kaggle:w*');
      load([ITEMS[1]!], false, 'kaggle:w*');
      await settle(fixture);
      expect(ids(page)).toEqual(['ib_2']);

      // a link or Back: the field follows the address
      await router.navigateByUrl('/?match=kaggle:lead');
      await settle(fixture);
      load([ITEMS[0]!], false, 'kaggle:lead');
      await settle(fixture);
      expect(input.value).toBe('kaggle:lead');
      expect(ids(page)).toEqual(['ib_1']);
      await router.navigateByUrl('/');
      await settle(fixture);
      load();
      await settle(fixture);
      expect(input.value).toBe('');
      expect(ids(page)).toEqual(['ib_2', 'ib_1']);
    });

    it('applies the typed pattern a second after the last key', async () => {
      vi.useFakeTimers();
      try {
        signedIn();
        fixture = TestBed.createComponent(InboxPage);
        await vi.advanceTimersByTimeAsync(0);
        load();
        await vi.advanceTimersByTimeAsync(0);
        fixture.detectChanges();
        const input = el(fixture).querySelector('#inbox-match');
        type(input, 'kag');
        await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS - 400);
        type(input, 'kaggle:*');
        await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS - 1);
        http.expectNone((r) => r.url === '/v1/inbox');
        await vi.advanceTimersByTimeAsync(1);
        load(ITEMS, false, 'kaggle:*');
        await vi.advanceTimersByTimeAsync(0);
        expect(TestBed.inject(Router).url).toBe('/?match=kaggle:*');
      } finally {
        fixture.destroy();
        vi.useRealTimers();
      }
    });

    it('keeps the filter with Closed on, and says when nothing matches', async () => {
      signedIn();
      await TestBed.inject(Router).navigateByUrl('/?match=other:*');
      fixture = TestBed.createComponent(InboxPage);
      await settle(fixture);
      load([], false, 'other:*');
      await settle(fixture);
      const page = el(fixture);
      expect(text(page.querySelector('table.inbox tbody'))).toBe(
        'Nothing in the inbox matches other:*.',
      );
      const toggle = page.querySelector('#show-closed') as HTMLInputElement;
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      load([ANSWERED], true, 'other:*');
      await settle(fixture);
      expect(ids(page)).toEqual(['ib_1']);
    });

    it("shows a bad pattern's error", async () => {
      const page = await open();
      const input = page.querySelector('#inbox-match');
      type(input, 'a b');
      press(input, 'Enter');
      await settle(fixture);
      apiError(
        http.expectOne((r) => r.url === '/v1/inbox'),
        400,
        'bad_pattern',
        'a pattern is one or more IDs with * wildcards',
      );
      await settle(fixture);
      expect(text(page.querySelector('p.errmsg'))).toBe(
        'a pattern is one or more IDs with * wildcards',
      );
    });
  });

  it('shows why an answer failed and keeps the text', async () => {
    const page = await open();
    const message = row(page, 'ib_1');
    type(message.querySelector('textarea'), 'Yes.');
    await settle(fixture);
    button(message, 'Answer')!.click();
    apiError(
      http.expectOne('/v1/inbox/ib_1/answer'),
      409,
      'closed',
      'inbox item ib_1 is closed',
    );
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
      'inbox item ib_1 is closed',
    );
    expect(page.querySelector('p.errmsg')).toBeNull();
    expect(
      (message.querySelector('textarea') as HTMLTextAreaElement).value,
    ).toBe('Yes.');
  });

  it('refreshes every 10 seconds, one refresh at a time, keeping a typed answer', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(InboxPage);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const field = () =>
        el(fixture).querySelector(
          'tr[data-item="ib_1"] textarea',
        ) as HTMLTextAreaElement;
      type(field(), 'Half an ans');
      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      http.expectNone((r) => r.url === '/v1/inbox');
      await vi.advanceTimersByTimeAsync(1);
      const req = http.expectOne((r) => r.url === '/v1/inbox');
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectNone((r) => r.url === '/v1/inbox');
      req.flush({ items: ITEMS });
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(field().value).toBe('Half an ans');
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      load();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  describe('asks: questions, permissions and approvals', () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const BASE = {
      agent: 'team:worker',
      routed: 'owner',
      notes: [] as string[],
      state: 'open',
      created_at: '2026-10-28T12:00:00.000Z',
      expires: null,
    };
    // One question with options; two questions (one of several choices, one
    // free) sent to another agent, which could not answer; a permission; an
    // approval with options that expires.
    function asks(): InboxItem[] {
      return [
        {
          ...BASE,
          id: 'ask_q1',
          kind: 'question',
          title: 'Question from team:worker: Which fold?',
          questions: [
            {
              question: 'Which fold split should I use?',
              options: ['v3', 'v2'],
              multiple: false,
            },
          ],
        },
        {
          ...BASE,
          id: 'ask_q2',
          kind: 'question',
          title: 'Question from team:worker: Data',
          routed: 'agent:team:lead',
          notes: ['team:lead cannot answer: not my area'],
          questions: [
            {
              question: 'Which data sets?',
              options: ['train', 'test', 'extra'],
              multiple: true,
            },
            { question: 'How many epochs?', options: [], multiple: false },
          ],
        },
        {
          ...BASE,
          id: 'ask_p1',
          kind: 'permission',
          title: 'Permission for team:worker: shell rm -rf build, rm -rf dist',
          action: 'shell',
          resources: ['rm -rf build', 'rm -rf dist'],
          message: 'Clean the build folders.',
          decisions: ['once', 'always', 'reject'],
        },
        {
          ...BASE,
          id: 'ask_a1',
          kind: 'approval',
          agent: 'team:lead',
          title: 'Approval for team:lead: Deploy the new model.',
          expires: at(570_000),
          text: 'Deploy the new model.\nIt replaces v2.',
          options: ['now', 'tonight'],
        },
      ];
    }

    // The ask's answer call: its body; the server answers with the ask, then
    // the list reloads.
    async function answered(id: string, list = asks()): Promise<unknown> {
      const req = http.expectOne(`/v1/asks/${id}/answer`);
      expect(req.request.method).toBe('POST');
      const body = req.request.body;
      req.flush({ ask: { id, state: 'answered' } });
      await settle(fixture);
      load(list.filter((a) => a.id !== id));
      await settle(fixture);
      return body;
    }

    // The list again, the asks open as before.
    async function again(page: HTMLElement, list = asks()): Promise<void> {
      button(page, 'Refresh')!.click();
      load(list);
      await settle(fixture);
    }

    const notice = (page: HTMLElement) =>
      text(page.querySelector('.toolbar .notice'));

    it('lists asks beside messages and alerts: kind, agent, Sent To, title, notes and expiry', async () => {
      const list = asks();
      const page = await open([...ITEMS, ...list]);
      expect(
        [...page.querySelectorAll('table.inbox tr[data-item]')].map((r) =>
          text(r.querySelector('td.kind')),
        ),
      ).toEqual([
        // newest first; the asks came at one time: the last made first
        // (1.4.3)
        'Approval',
        'Permission',
        'Question',
        'Question',
        'Alert',
        'Message',
      ]);
      // each kind its color (the owner, 2026-11-09)
      expect(
        [...page.querySelectorAll('table.inbox tr[data-item] td.kind')].map(
          (td) => td.className,
        ),
      ).toEqual([
        'kind kind-approval',
        'kind kind-permission',
        'kind kind-question',
        'kind kind-question',
        'kind kind-alert',
        'kind kind-message',
      ]);
      const q1 = row(page, 'ask_q1');
      expect(text(q1.querySelector('.title'))).toBe(
        'Question from team:worker: Which fold?',
      );
      expect(q1.querySelector('td.agent a.id-link')!.getAttribute('href')).toBe(
        '/agents?agent=team:worker',
      );
      expect(text(q1.querySelector('td.sent-to'))).toBe('owner');
      expect(q1.querySelector('td.sent-to')!.classList).toContain('id-like');
      // Sent to another agent: a link to it; its note under the title.
      const q2 = row(page, 'ask_q2');
      expect(
        q2.querySelector('td.sent-to a.id-link')!.getAttribute('href'),
      ).toBe('/agents?agent=team:lead');
      expect([...q2.querySelectorAll('.note')].map((n) => text(n))).toEqual([
        'Note: team:lead cannot answer: not my area',
      ]);
      expect(q2.querySelector('.title + .note')).not.toBeNull();
      // An approval's expiry: when, and how long from now.
      const approval = row(page, 'ask_a1');
      const expires = approval.querySelector('.expires')!;
      expect(text(expires)).toBe(
        `expires ${localTime(list[3]!.expires)} (in 9m)`,
      );
      expect(expires.getAttribute('title')).toBe(list[3]!.expires);
      expect(q1.querySelector('.expires')).toBeNull();
      // Asks are answered, not closed.
      for (const id of ['ask_q1', 'ask_q2', 'ask_p1', 'ask_a1'])
        expect(button(row(page, id), 'Close'), id).toBeUndefined();
    });

    it('a question with options: a click on an option answers it at once; its own words go with Answer', async () => {
      const page = await open(asks());
      const confirm = vi.spyOn(window, 'confirm');
      try {
        const q1 = row(page, 'ask_q1');
        expect(text(q1.querySelector('.question .ask-text'))).toBe(
          'Which fold split should I use?',
        );
        const options = [...q1.querySelectorAll('button.option')];
        expect(options.map((b) => text(b))).toEqual(['v3', 'v2']);
        (options[0] as HTMLButtonElement).click();
        expect(await answered('ask_q1')).toEqual({ text: 'v3' });
        expect(confirm).not.toHaveBeenCalled();
        expect(notice(page)).toBe('Answered question from team:worker.');
        expect(page.querySelector('tr[data-item="ask_q1"]')).toBeNull();
      } finally {
        confirm.mockRestore();
      }

      // Its own words, for the same question asked again.
      await again(page);
      const q1 = row(page, 'ask_q1');
      const answer = button(q1, 'Answer')!;
      expect(answer.disabled).toBe(true);
      type(q1.querySelector('input[aria-label="Your answer"]'), ' v4 ');
      await settle(fixture);
      expect(answer.disabled).toBe(false);
      answer.click();
      expect(await answered('ask_q1')).toEqual({ text: 'v4' });
    });

    it('several questions, or several choices: a form, one answer per question', async () => {
      const page = await open(asks());
      const q2 = row(page, 'ask_q2');
      expect(
        [...q2.querySelectorAll('.question .ask-text')].map((q) => text(q)),
      ).toEqual(['Which data sets? (one or more)', 'How many epochs?']);
      // No buttons that answer at once here: the choices are checkboxes.
      expect(q2.querySelector('button.option')).toBeNull();
      const boxes = [
        ...q2.querySelectorAll('input[type="checkbox"]'),
      ] as HTMLInputElement[];
      expect(boxes.map((b) => b.closest('label')!.textContent!.trim())).toEqual(
        ['train', 'test', 'extra'],
      );
      const answer = button(q2, 'Answer')!;
      for (const box of [boxes[0]!, boxes[2]!]) {
        box.checked = true;
        box.dispatchEvent(new Event('change'));
      }
      await settle(fixture);
      // Every question needs an answer.
      expect(answer.disabled).toBe(true);
      type(q2.querySelector('input[aria-label="Answer to question 2"]'), '12');
      await settle(fixture);
      expect(answer.disabled).toBe(false);
      answer.click();
      expect(await answered('ask_q2')).toEqual({
        answers: ['train, extra', '12'],
      });
    });

    it('a single choice of several questions is a radio button; typed words win over it', async () => {
      const two: InboxItem = {
        ...asks()[1]!,
        questions: [
          { question: 'Which fold?', options: ['v3', 'v2'], multiple: false },
          { question: 'Why?', options: [], multiple: false },
        ],
      };
      const page = await open([two]);
      const item = row(page, 'ask_q2');
      const radios = [
        ...item.querySelectorAll('input[type="radio"]'),
      ] as HTMLInputElement[];
      expect(radios.map((r) => r.name)).toEqual(['ask_q2-q0', 'ask_q2-q0']);
      radios[1]!.checked = true;
      radios[1]!.dispatchEvent(new Event('change'));
      type(
        item.querySelector('input[aria-label="Answer to question 1"]'),
        'v5',
      );
      type(
        item.querySelector('input[aria-label="Answer to question 2"]'),
        'newer',
      );
      await settle(fixture);
      button(item, 'Answer')!.click();
      expect(await answered('ask_q2', [two])).toEqual({
        answers: ['v5', 'newer'],
      });
    });

    it('a permission: its action and resources; Allow Once, Allow Always after a confirmation, Reject with an optional reason', async () => {
      const page = await open(asks());
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      try {
        const p1 = () => row(page, 'ask_p1');
        expect(text(p1().querySelector('.action'))).toBe('Action: shell');
        expect(
          [...p1().querySelectorAll('.resources code')].map((c) => text(c)),
        ).toEqual(['rm -rf build', 'rm -rf dist']);
        expect(text(p1().querySelector('.ask-text'))).toBe(
          'Clean the build folders.',
        );
        button(p1(), 'Allow Once')!.click();
        expect(await answered('ask_p1', asks())).toEqual({ decision: 'once' });
        expect(notice(page)).toBe('Answered permission from team:worker.');
        await again(page);

        // Always: OpenCode saves the rule, so it asks first.
        button(p1(), 'Allow Always')!.click();
        expect(confirm).toHaveBeenCalledWith(
          'Allow always?\n\nOpenCode saves the rule for the project.',
        );
        http.expectNone('/v1/asks/ask_p1/answer');
        confirm.mockReturnValue(true);
        button(p1(), 'Allow Always')!.click();
        expect(await answered('ask_p1', asks())).toEqual({
          decision: 'always',
        });
        await again(page);

        // Reject, with the reason typed beside it.
        const reason = p1().querySelector(
          'input[aria-label="Reason to reject"]',
        ) as HTMLInputElement;
        expect(reason.nextElementSibling).toBe(button(p1(), 'Reject'));
        type(reason, ' not the build folder ');
        await settle(fixture);
        button(p1(), 'Reject')!.click();
        expect(await answered('ask_p1', asks())).toEqual({
          decision: 'reject',
          text: 'not the build folder',
        });
        await again(page);
        button(p1(), 'Reject')!.click();
        expect(await answered('ask_p1')).toEqual({ decision: 'reject' });
      } finally {
        confirm.mockRestore();
      }
    });

    it('an approval: its text, its options as radio buttons, a note, Approve or Reject', async () => {
      const page = await open(asks());
      const a1 = () => row(page, 'ask_a1');
      expect(a1().querySelector('.ask-text')!.textContent).toBe(
        'Deploy the new model.\nIt replaces v2.',
      );
      // its text once: the title names the agent only (the owner, 2026-11-07)
      expect(text(a1().querySelector('.title'))).toBe('Approval for team:lead');
      expect(a1().textContent!.split('Deploy the new model.').length).toBe(2);
      const radios = [
        ...a1().querySelectorAll('input[type="radio"]'),
      ] as HTMLInputElement[];
      expect(
        radios.map((r) => r.closest('label')!.textContent!.trim()),
      ).toEqual(['now', 'tonight']);
      radios[1]!.checked = true;
      radios[1]!.dispatchEvent(new Event('change'));
      type(a1().querySelector('input[aria-label="Note"]'), 'after 22:00');
      await settle(fixture);
      button(a1(), 'Approve')!.click();
      expect(await answered('ask_a1', asks())).toEqual({
        decision: 'approve',
        option: 'tonight',
        text: 'after 22:00',
      });
      expect(notice(page)).toBe('Answered approval from team:lead.');
      await again(page);
      button(a1(), 'Reject')!.click();
      expect(await answered('ask_a1')).toEqual({ decision: 'reject' });
    });

    it("shows the server's message when someone answered first, and reloads", async () => {
      const page = await open(asks());
      (
        row(page, 'ask_q1').querySelector('button.option') as HTMLElement
      ).click();
      apiError(
        http.expectOne('/v1/asks/ask_q1/answer'),
        409,
        'ask_closed',
        'ask ask_q1 is already answered by team:lead',
      );
      await settle(fixture);
      load(asks().slice(1));
      await settle(fixture);
      expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
        'ask ask_q1 is already answered by team:lead',
      );
      expect(page.querySelector('tr[data-item="ask_q1"]')).toBeNull();
    });

    it('Closed: a closed ask shows its answer, who gave it, and its state, without buttons', async () => {
      const closed = (item: InboxItem, change: Partial<InboxItem>) => ({
        ...item,
        state: 'answered',
        closed_at: '2026-10-28T13:00:00.000Z',
        ...change,
      });
      const [q1, q2, p1, a1] = asks();
      const page = await open([
        closed(q1!, { answer: { answer: { q0: 'v3' } }, by: 'owner' }),
        closed(q2!, {
          answer: { answer: { q0: ['train', 'extra'], q1: '12' } },
          by: 'team:lead',
        }),
        closed(p1!, {
          answer: { decision: 'reject', text: 'not here' },
          by: 'owner',
        }),
        closed(a1!, {
          answer: { decision: 'approve', option: 'tonight', text: 'late' },
          by: 'owner',
        }),
        // answered at once by a setting: routed says which value it was
        // (1.1.0-rc6: auto_answer and allow; before, auto and approve)
        closed(q1!, {
          id: 'ask_q3',
          routed: 'auto_answer',
          answer: { cancel: 'Use your judgement.' },
          by: 'auto',
        }),
        closed(p1!, {
          id: 'ask_p2',
          routed: 'allow',
          answer: { decision: 'once' },
          by: 'auto',
        }),
        closed(a1!, { id: 'ask_a2', state: 'expired', answer: null, by: null }),
        // 1.1.0-rc4: closed by the agent that asked, with its reason; and
        // by the owner
        closed(a1!, {
          id: 'ask_a3',
          state: 'gone',
          answer: { text: 'the plan changed' },
          by: 'team:lead',
        }),
        closed(a1!, { id: 'ask_a4', state: 'gone', answer: null, by: 'owner' }),
      ]);
      const answer = (id: string) =>
        text(row(page, id).querySelector('.answer'));
      expect(answer('ask_q1')).toBe('Answer: v3 (by the owner)');
      expect(answer('ask_q2')).toBe('Answer: train, extra; 12 (by team:lead)');
      expect(answer('ask_p1')).toBe('Answer: reject: not here (by the owner)');
      expect(answer('ask_a1')).toBe(
        'Answer: approve tonight: late (by the owner)',
      );
      // a closed approval still says what was asked, once
      expect(text(row(page, 'ask_a1').querySelector('.title'))).toBe(
        'Approval for team:lead',
      );
      expect(row(page, 'ask_a1').querySelector('.ask-text')!.textContent).toBe(
        'Deploy the new model.\nIt replaces v2.',
      );
      expect(answer('ask_q3')).toBe(
        'Answer: dismissed: Use your judgement. (at once)',
      );
      // closed is not answered
      expect(answer('ask_a3')).toBe('Closed by team:lead: the plan changed');
      expect(answer('ask_a4')).toBe('Closed by the owner');
      for (const id of ['ask_q3', 'ask_p2'])
        expect(text(row(page, id).querySelector('td.sent-to')), id).toBe(
          'answered at once',
        );
      expect(
        row(page, 'ask_q3').querySelector('td.sent-to')!.classList,
      ).not.toContain('id-like');
      expect(row(page, 'ask_a2').querySelector('.answer')).toBeNull();
      for (const id of ['ask_q1', 'ask_q2', 'ask_p1', 'ask_a1', 'ask_q3'])
        expect(text(row(page, id).querySelector('td.actions')), id).toBe(
          'answered',
        );
      expect(text(row(page, 'ask_a2').querySelector('td.actions'))).toBe(
        'expired',
      );
      expect(page.querySelectorAll('table.inbox tbody button').length).toBe(0);
      expect(page.querySelectorAll('table.inbox tbody input').length).toBe(0);
    });
  });
});
