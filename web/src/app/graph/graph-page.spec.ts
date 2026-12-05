/*
 * Unit tests of the Graph page (1.4.0; the owner, 2026-12-05: "a tab that
 * will show a diagram of how agents are \"connected\" to each other through
 * messages. it should also have filter and unregistered tick and Days
 * field") against a mocked server. Guarded here, each from his words: the
 * route is /graph; a circle for each end and one line for two that wrote
 * to each other; the Agent filter, Days and the Unregistered box, kept in
 * the address; Size ("add an option to set circle sizes based on cost in x
 * days, outgoinjg messages, incloming messages, all messages"); no side
 * panel but a tooltip ("just show them as brief tooltip over agent's
 * circle"), which shows at once; no frame and no text above the drawing
 * ("no separate frame around graph, no explaining text before"); the legend
 * right below the line that counts what shows ("move color legend out of
 * diagram to be right below graph summary, left-aligned"), with nothing in
 * it on the circles' sizes ("no legend on circle area"); Size right after
 * Refresh ("move size selector to the left after the refresh button"); a
 * spend as wide as its dollars ("size should be proportional to cost value
 * directly"), never too small to use; a tooltip that names an agent as
 * MACHINE/ID on one line, with all but IDs and numbers grey ("instead of 2
 * lines for agent id and on machine, make it one like machine/agent-id;
 * greay out non-ids and non-numbers"); a group's colour stays whatever else
 * shows; the refresh every 10 seconds keeps every place and a dragged
 * circle's; and what the page says when there is nothing to draw.
 */

import type { HttpTestingController } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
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
import { FILTER_DELAY_MS, REFRESH_MS } from '../agents/agents-page';
import type { GraphView } from '../api';
import { routes } from '../app.routes';
import {
  GraphPage,
  groupOf,
  lineWidth,
  R_MIN,
  radius,
  shown,
  summaryText,
} from './graph-page';

/*
 * A lead that writes with its worker, the owner, an agent of a linked
 * server and one that has unregistered since; and an agent that wrote
 * nothing. All time, the messages kept since November 2.
 */
function view(): GraphView {
  return {
    from: '2026-11-02',
    to: '2026-12-05',
    days: null,
    groups: ['lab', 'old', 'solo', 'team'],
    ends: [
      {
        id: 'machine-b/lab:b',
        kind: 'remote',
        registered: false,
        machine: 'machine-b',
        sent: 1,
        received: 2,
        usd: null,
      },
      {
        id: 'old:one',
        kind: 'agent',
        registered: false,
        machine: null,
        sent: 4,
        received: 0,
        usd: 1.5,
      },
      {
        id: 'owner',
        kind: 'owner',
        registered: true,
        machine: null,
        sent: 3,
        received: 5,
        usd: null,
      },
      {
        id: 'solo:idle',
        kind: 'agent',
        registered: true,
        machine: 'machine-a',
        sent: 0,
        received: 0,
        usd: 0.25,
      },
      {
        id: 'team:lead',
        kind: 'agent',
        registered: true,
        machine: 'machine-a',
        sent: 12,
        received: 9,
        usd: 40,
      },
      {
        id: 'team:worker',
        kind: 'agent',
        registered: true,
        machine: 'laptop',
        sent: 5,
        received: 9,
        usd: 10,
      },
    ],
    links: [
      { a: 'machine-b/lab:b', b: 'team:lead', ab: 1, ba: 2 },
      { a: 'old:one', b: 'team:lead', ab: 4, ba: 0 },
      { a: 'owner', b: 'team:lead', ab: 3, ba: 1 },
      { a: 'owner', b: 'team:worker', ab: 0, ba: 4 },
      { a: 'team:lead', b: 'team:worker', ab: 9, ba: 1 },
    ],
  };
}

describe('the Graph page, what it draws', () => {
  it('the group of an ID is its first part; a remote agent has its own', () => {
    expect(groupOf('team:lead')).toBe('team');
    expect(groupOf('team')).toBe('team');
    expect(groupOf('machine-b/lab:b')).toBe('lab');
    expect(groupOf('owner')).toBe('owner');
  });

  it('shows the registered, the owner and linked servers; the gone ones only with the box', () => {
    const off = shown(view(), '', false);
    expect(off.nodes.map((n) => n.end.id)).toEqual([
      // by group, then by ID
      'machine-b/lab:b',
      'owner',
      'solo:idle',
      'team:lead',
      'team:worker',
    ]);
    expect(off.lines.map((l) => [l.a, l.b, l.ab, l.ba, l.n])).toEqual([
      ['machine-b/lab:b', 'team:lead', 1, 2, 3],
      ['owner', 'team:lead', 3, 1, 4],
      ['owner', 'team:worker', 0, 4, 4],
      ['team:lead', 'team:worker', 9, 1, 10],
    ]);
    expect(off.messages).toBe(21);
    // what an end sent and received is what shows of it
    const lead = off.nodes.find((n) => n.end.id === 'team:lead')!;
    expect([lead.sent, lead.received]).toEqual([12, 5]);
    const on = shown(view(), '', true);
    expect(on.nodes.map((n) => n.end.id)).toContain('old:one');
    expect(on.lines.length).toBe(5);
    expect(on.messages).toBe(25);
    const all = on.nodes.find((n) => n.end.id === 'team:lead')!;
    expect([all.sent, all.received]).toEqual([12, 9]);
  });

  it('a filter keeps a message when either end fits it, and an agent alone when it fits', () => {
    // what is typed matches anywhere in an ID, as on the other tabs
    const worker = shown(view(), 'worker', false);
    expect(worker.nodes.map((n) => n.end.id)).toEqual([
      'owner',
      'team:lead',
      'team:worker',
    ]);
    expect(worker.lines.map((l) => [l.a, l.b])).toEqual([
      ['owner', 'team:worker'],
      ['team:lead', 'team:worker'],
    ]);
    const lead = worker.nodes.find((n) => n.end.id === 'team:lead')!;
    expect([lead.sent, lead.received]).toEqual([9, 1]);
    expect(shown(view(), 'solo', false).nodes.map((n) => n.end.id)).toEqual([
      'solo:idle',
    ]);
    // several, with commas
    expect(
      shown(view(), 'idle, lab', false).nodes.map((n) => n.end.id),
    ).toEqual(['machine-b/lab:b', 'solo:idle', 'team:lead']);
    expect(shown(view(), 'nobody', true).nodes).toEqual([]);
  });

  /*
   * The owner, 2026-12-05: "when cost is selected size should be
   * proportional to cost value directly (but make sure there is a low limit
   * on how small it can be so it is visible an usable)".
   */
  it('a circle is as big as the messages, or as wide as the spend, never under the smallest', () => {
    const lead = shown(view(), '', false).nodes.find(
      (n) => n.end.id === 'team:lead',
    )!;
    expect(radius('all', lead, 40)).toBeCloseTo(4 + 1.05 * Math.sqrt(17), 6);
    expect(radius('sent', lead, 40)).toBeCloseTo(4 + 1.05 * Math.sqrt(12), 6);
    expect(radius('received', lead, 40)).toBeCloseTo(
      4 + 1.05 * Math.sqrt(5),
      6,
    );
    // never more than 17 by messages
    expect(radius('all', { ...lead, sent: 5000 }, 40)).toBe(17);
    // by spend: the biggest spender has the biggest circle, 44
    expect(radius('cost', lead, 40)).toBe(44);
    const spent = (usd: number | null) => ({
      ...lead,
      end: { ...lead.end, usd },
    });
    // half the dollars is half as wide, a quarter a quarter: the radius
    // itself is in proportion, not the area
    expect(radius('cost', spent(20), 40)).toBeCloseTo(22, 6);
    expect(radius('cost', spent(10), 40)).toBeCloseTo(11, 6);
    // the smallest for the rest, and for those with no spend counted: it
    // can still be seen, pointed at and dragged
    expect(R_MIN).toBe(8);
    expect(radius('cost', spent(7), 40)).toBe(8);
    expect(radius('cost', spent(0.01), 40)).toBe(8);
    expect(radius('cost', spent(0), 40)).toBe(8);
    expect(radius('cost', spent(null), 40)).toBe(8);
  });

  it('a line is the thicker the more messages: 1 + 1.3 * log2(1 + n)', () => {
    expect(lineWidth(1)).toBeCloseTo(2.3, 6);
    expect(lineWidth(7)).toBeCloseTo(4.9, 6);
    expect(lineWidth(100)).toBeCloseTo(1 + 1.3 * Math.log2(101), 6);
  });

  it('the line under the toolbar: agents, connections, messages, the period, and the spend with Cost', () => {
    const v = view();
    expect(summaryText(v, shown(v, '', false), 'all', '')).toBe(
      '5 agents · 4 connections · 21 messages · 02-Nov-26 to 05-Dec-26',
    );
    expect(summaryText(v, shown(v, '', false), 'cost', '')).toBe(
      '5 agents · 4 connections · 21 messages · 02-Nov-26 to 05-Dec-26 · ' +
        '$50.25 spent by 3 of them',
    );
    // one of each
    const two = { ...v, from: '2026-12-05', links: [v.links[4]!] };
    two.links[0] = { ...two.links[0]!, ab: 1, ba: 0 };
    expect(summaryText(two, shown(two, 'worker', false), 'all', 'worker')).toBe(
      '2 agents · 1 connection · 1 message · 05-Dec-26 to 05-Dec-26',
    );
    // agents and no message between them
    expect(summaryText(v, shown(v, 'solo', false), 'all', 'solo')).toBe(
      '1 agent · no messages · 02-Nov-26 to 05-Dec-26',
    );
    // nothing at all
    const none = { ...v, from: null, ends: [], links: [] };
    expect(summaryText(none, shown(none, '', false), 'all', '')).toBe(
      'No agents and no messages yet.',
    );
    expect(
      summaryText({ ...none, days: 7 }, shown(none, '', false), 'all', ''),
    ).toBe('No agents and no messages in the last 7 days.');
    expect(summaryText(v, shown(v, 'nobody', false), 'all', 'nobody')).toBe(
      'No agent matches nobody.',
    );
  });
});

describe('GraphPage', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<GraphPage>;

  beforeEach(() => {
    http = setup();
  });

  afterEach(() => http.verify());

  function load(start = view(), days?: string): void {
    const req = http.expectOne((r) => r.url === '/v1/graph');
    expect(req.request.params.get('days')).toBe(days ?? null);
    // the filter is the page's own: the server is not asked for it
    expect(req.request.params.get('match')).toBeNull();
    req.flush(start);
  }

  async function open(start = view(), url?: string): Promise<HTMLElement> {
    signedIn();
    if (url) await TestBed.inject(Router).navigateByUrl(url);
    fixture = TestBed.createComponent(GraphPage);
    await settle(fixture);
    load(start, url?.match(/days=(\d+)/)?.[1]);
    await settle(fixture);
    return el(fixture);
  }

  const node = (page: HTMLElement, id: string) =>
    page.querySelector(`svg.graph-drawing g.node[data-id="${id}"]`)!;
  const ids = (page: HTMLElement) =>
    [...page.querySelectorAll('svg.graph-drawing g.node')].map((g) =>
      g.getAttribute('data-id'),
    );
  const line = (page: HTMLElement, a: string, b: string) =>
    page.querySelector(
      `svg.graph-drawing g.line[data-a="${a}"][data-b="${b}"]`,
    )!;
  const r = (page: HTMLElement, id: string) =>
    Number(node(page, id).querySelector('circle')!.getAttribute('r'));
  // where a circle lies in the drawing
  const place = (page: HTMLElement, id: string) =>
    /translate\(([\d.-]+) ([\d.-]+)\)/
      .exec(node(page, id).getAttribute('transform') ?? '')!
      .slice(1)
      .map(Number) as [number, number];
  const pointer = (
    target: Element,
    kind: string,
    at: [number, number] = [0, 0],
  ) =>
    target.dispatchEvent(
      new MouseEvent(kind, {
        clientX: at[0],
        clientY: at[1],
        button: 0,
        bubbles: true,
      }),
    );
  const tip = (page: HTMLElement) =>
    [...page.querySelectorAll('.graph-tip > span')].map((s) => text(s));

  it('is the /graph route, the third after Hosts and Agents', () => {
    expect(routes.find((x) => x.path === 'graph')?.component).toBe(GraphPage);
    expect(routes.slice(0, 4).map((x) => x.path)).toEqual([
      'hosts',
      'agents',
      'graph',
      'inbox',
    ]);
  });

  it('draws a circle for each end with its ID under it, and one line for two that wrote to each other', async () => {
    const page = await open();
    const svg = page.querySelector('svg.graph-drawing')!;
    // 980 wide, and as high as 8 agents need at least
    expect(svg.getAttribute('viewBox')).toBe('0 0 980 552');
    expect(svg.getAttribute('data-settled')).toBe('1');
    // the gone one does not show: the Unregistered box is off
    expect(ids(page)).toEqual([
      'machine-b/lab:b',
      'owner',
      'solo:idle',
      'team:lead',
      'team:worker',
    ]);
    expect(
      [...node(page, 'team:lead').querySelectorAll('text')].map((t) => text(t)),
    ).toEqual(['team:lead']);
    // as big as what it sent and received of what shows
    expect(r(page, 'team:lead')).toBeCloseTo(4 + 1.05 * Math.sqrt(17), 2);
    expect(r(page, 'solo:idle')).toBe(4);
    // an agent of a linked server is a square
    expect(node(page, 'machine-b/lab:b').querySelector('circle')).toBeNull();
    const square = node(page, 'machine-b/lab:b').querySelector('rect')!;
    expect(Number(square.getAttribute('width'))).toBeCloseTo(
      1.7 * (4 + 1.05 * Math.sqrt(3)),
      2,
    );
    // one line for both directions, from circle to circle
    expect(page.querySelectorAll('svg.graph-drawing g.line').length).toBe(4);
    const pair = line(page, 'team:lead', 'team:worker');
    const ends = /^M([\d.]+),([\d.]+) L([\d.]+),([\d.]+)$/
      .exec(pair.querySelector('path.link')!.getAttribute('d') ?? '')!
      .slice(1)
      .map(Number);
    expect(ends).toEqual([
      ...place(page, 'team:lead'),
      ...place(page, 'team:worker'),
    ]);
    expect(
      Number(pair.querySelector('path.link')!.getAttribute('stroke-width')),
    ).toBeCloseTo(1 + 1.3 * Math.log2(11), 2);
    // a thin line is still easy to point at
    expect(
      Number(pair.querySelector('path.hit')!.getAttribute('stroke-width')),
    ).toBeGreaterThanOrEqual(10);
    // nobody lies on another, and all are inside
    const at = ids(page).map((id) => place(page, id!));
    for (const [x, y] of at) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(980);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(552);
    }
    expect(new Set(at.map((p) => p.join(' '))).size).toBe(5);
    expect(text(page.querySelector('footer'))).toBe('Updated 0s ago.');
  });

  /*
   * The owner, 2026-12-05: "move size selector to the left after the
   * refresh button".
   */
  it('the toolbar: Refresh, Size right after it, then the Agent filter, Days and Unregistered', async () => {
    const page = await open();
    const toolbar = page.querySelector('.toolbar')!;
    expect(text(toolbar.firstElementChild)).toBe('Refresh');
    // Size on the left: before the place of a failed load's message, which
    // takes the room between the two halves
    expect(
      [...toolbar.children]
        .slice(0, 4)
        .map((c) => c.id || c.className || c.getAttribute('for')),
    ).toEqual([null, 'graph-size', 'graph-size', 'result']);
    expect(
      [...toolbar.querySelectorAll('label')].map((l) => [
        text(l),
        l.getAttribute('for'),
      ]),
    ).toEqual([
      ['Size', 'graph-size'],
      ['Agent', 'graph-match'],
      ['Days', 'graph-days'],
      ['Unregistered', 'graph-unregistered'],
    ]);
    const days = page.querySelector('#graph-days') as HTMLInputElement;
    expect(days.type).toBe('number');
    expect(days.placeholder).toBe('all');
    // off by default
    const box = page.querySelector('#graph-unregistered') as HTMLInputElement;
    expect(box.checked).toBe(false);
    const size = page.querySelector('#graph-size') as HTMLSelectElement;
    expect(size.tagName).toBe('SELECT');
    expect([...size.options].map((o) => [o.value, text(o)])).toEqual([
      ['all', 'All Messages'],
      ['sent', 'Sent'],
      ['received', 'Received'],
      ['cost', 'Cost'],
    ]);
    expect(size.value).toBe('all');
  });

  /*
   * The owner, 2026-12-05: "no separate frame around graph, no explaining
   * text before", "no need for side bar with details", and later that day
   * "move color legend out of diagram to be right below graph summary,
   * left-aligned" (before that: "move legenbd to bottom").
   */
  it('nothing explains the drawing above it, no panel stands beside it, and the legend is right below the summary', async () => {
    const page = await open();
    expect(
      [...page.children].map(
        (c) => `${c.tagName.toLowerCase()}.${c.className.split(' ')[0]}`,
      ),
    ).toEqual([
      'div.toolbar',
      // how much shows: one line, no explanation
      'p.graph-summary',
      'div.graph-legend',
      'div.graph-web',
      'footer.muted',
    ]);
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      '5 agents · 4 connections · 21 messages · 02-Nov-26 to 05-Dec-26',
    );
    // the drawing's box holds the drawing alone: no heading, no notes
    const web = page.querySelector('.graph-web')!;
    expect([...web.children].map((c) => c.tagName.toLowerCase())).toEqual([
      'svg',
    ]);
    expect(page.querySelector('aside, .side, h2, h3')).toBeNull();
    // a colour for each group that shows, the owner's own, and the square
    expect(
      [...page.querySelectorAll('.graph-legend > span')].map((s) => text(s)),
    ).toEqual(['lab', 'owner', 'solo', 'team', 'agent of a linked server']);
  });

  it('pointing at a circle shows a brief tooltip at once and dims what is not joined to it', async () => {
    const page = await open();
    expect(page.querySelector('.graph-tip')).toBeNull();
    // no title: the browser shows one late
    expect(page.querySelector('svg.graph-drawing title')).toBeNull();
    pointer(node(page, 'team:worker'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'laptop/team:worker',
      'sent 5, received 9',
      'spent $10.00 in total',
    ]);
    expect(page.querySelector('.graph-tip')!.getAttribute('role')).toBe(
      'tooltip',
    );
    const dimmed = () =>
      [...page.querySelectorAll('svg.graph-drawing .dimmed')].map(
        (g) =>
          g.getAttribute('data-id') ??
          `${g.getAttribute('data-a')} ${g.getAttribute('data-b')}`,
      );
    // the lead and the owner wrote with it; the others did not
    expect(dimmed()).toEqual([
      'machine-b/lab:b team:lead',
      'owner team:lead',
      'machine-b/lab:b',
      'solo:idle',
    ]);
    pointer(node(page, 'team:worker'), 'pointerleave');
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    expect(dimmed()).toEqual([]);
    // the owner, and an agent of a linked server: no spend is counted
    pointer(node(page, 'owner'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual(['owner', 'you', 'sent 3, received 5']);
    pointer(node(page, 'owner'), 'pointerleave');
    pointer(node(page, 'machine-b/lab:b'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'machine-b/lab:b',
      'an agent of a linked server',
      'sent 1, received 2',
    ]);
    pointer(node(page, 'machine-b/lab:b'), 'pointerleave');
    // a line: what went each way
    pointer(line(page, 'team:lead', 'team:worker'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'team:lead → team:worker: 9',
      'team:worker → team:lead: 1',
    ]);
    expect(line(page, 'team:lead', 'team:worker').classList).toContain('lit');
    pointer(line(page, 'team:lead', 'team:worker'), 'pointerleave');
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
  });

  /*
   * The owner, 2026-12-05: "node tooltip should be closing on click on the
   * agent node and on esc key".
   */
  it('a click on a circle closes its tooltip, and so does Esc; pointing anew shows it again', async () => {
    const page = await open();
    const lead = node(page, 'team:lead');
    const worker = node(page, 'team:worker');
    const esc = () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    pointer(lead, 'pointerenter');
    await settle(fixture);
    expect(tip(page)[0]).toBe('machine-a/team:lead');
    // a click: down and up in one place
    pointer(lead, 'pointerdown', [100, 100]);
    pointer(lead, 'pointerup', [100, 100]);
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    // the circle is no drag's: it was not moved
    expect(lead.getAttribute('data-pinned')).toBeNull();
    // what is not joined to it stays dimmed while the pointer is on it
    expect(
      page.querySelectorAll('svg.graph-drawing .node.dimmed').length,
    ).toBeGreaterThan(0);
    // moving on over the circle does not bring it back
    pointer(lead, 'pointermove', [101, 100]);
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    // leaving and pointing at it anew does
    pointer(lead, 'pointerleave');
    pointer(lead, 'pointerenter');
    await settle(fixture);
    expect(tip(page)[0]).toBe('machine-a/team:lead');
    // Esc closes it too, and another circle's shows
    esc();
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    pointer(lead, 'pointerleave');
    pointer(worker, 'pointerenter');
    await settle(fixture);
    expect(tip(page)[0]).toBe('laptop/team:worker');
    // a drag is no click: the tooltip is back once the circle is dropped
    pointer(worker, 'pointerdown', [200, 200]);
    pointer(worker, 'pointermove', [260, 240]);
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    pointer(worker, 'pointerup', [260, 240]);
    await settle(fixture);
    expect(tip(page)[0]).toBe('laptop/team:worker');
    pointer(worker, 'pointerleave');
    // a line's tooltip closes with Esc, and comes back at the next line
    const one = line(page, 'team:lead', 'team:worker');
    pointer(one, 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toHaveLength(2);
    esc();
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    // the pointer moves on over the same line: still closed
    pointer(one, 'pointermove', [5, 5]);
    await settle(fixture);
    expect(page.querySelector('.graph-tip')).toBeNull();
    pointer(one, 'pointerleave');
    pointer(one, 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toHaveLength(2);
    pointer(one, 'pointerleave');
    // Esc while a circle is dragged closes nothing (no tooltip shows
    // then): the tooltip is back once the circle is dropped
    pointer(worker, 'pointerenter');
    pointer(worker, 'pointerdown', [300, 300]);
    pointer(worker, 'pointermove', [340, 330]);
    await settle(fixture);
    esc();
    await settle(fixture);
    pointer(worker, 'pointerup', [340, 330]);
    await settle(fixture);
    expect(tip(page)[0]).toBe('laptop/team:worker');
  });

  /*
   * The owner, 2026-12-05: "make graph zoomable".
   */
  it('the wheel zooms the drawing around the pointer, a drag of its ground moves it, and Reset Zoom shows all again', async () => {
    const page = await open();
    const svg = page.querySelector('svg.graph-drawing')!;
    const wheel = (deltaY: number, at: [number, number] = [0, 0]) => {
      const event = new WheelEvent('wheel', {
        deltaY,
        clientX: at[0],
        clientY: at[1],
        bubbles: true,
        cancelable: true,
      });
      svg.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(svg.getAttribute('viewBox')).toBe('0 0 980 552');
    expect(page.querySelector('#graph-zoom-reset')).toBeNull();
    // all of it shows: farther does nothing, and the page may scroll
    expect(wheel(100)).toBe(false);
    expect(svg.getAttribute('viewBox')).toBe('0 0 980 552');
    // a notch nearer is 1.2 times, around the pointer: the middle stays
    // (with no size on the page a pixel is a unit of the drawing)
    expect(wheel(-100, [490, 276])).toBe(true);
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('81.67 46 816.67 460');
    expect(svg.classList).toContain('zoomed');
    // a drag of the ground moves what shows, and stops at the edge
    pointer(svg, 'pointerdown', [500, 300]);
    pointer(svg, 'pointermove', [440, 270]);
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('131.67 71 816.67 460');
    pointer(svg, 'pointermove', [-2000, -2000]);
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('163.33 92 816.67 460');
    pointer(svg, 'pointerup');
    // never nearer than 8 times
    for (let i = 0; i < 20; i++) wheel(-300, [490, 276]);
    await settle(fixture);
    expect(svg.getAttribute('data-zoom')).toBe('8.00');
    // Reset Zoom shows while it is zoomed, after Size
    const reset = page.querySelector('#graph-zoom-reset') as HTMLButtonElement;
    expect(text(reset)).toBe('Reset Zoom');
    expect(reset.previousElementSibling?.id).toBe('graph-size');
    reset.click();
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('0 0 980 552');
    expect(svg.classList).not.toContain('zoomed');
    expect(page.querySelector('#graph-zoom-reset')).toBeNull();
  });

  /*
   * The review of 1.4.1. A circle that lies outside of what shows had its
   * tooltip outside too; a drag began only after 4 of the drawing's units,
   * which is 32 pixels at 8 times; and a control must show all again.
   */
  it('while zoomed a tooltip stays in what shows, a drag starts after 4 pixels of the page, and a control shows all again', async () => {
    const page = await open();
    const svg = page.querySelector('svg.graph-drawing')!;
    // as near as it goes, at the drawing's corner
    for (let i = 0; i < 20; i++)
      svg.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -300,
          clientX: 0,
          clientY: 0,
          bubbles: true,
          cancelable: true,
        }),
      );
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('0 0 122.5 69');
    // the lead lies outside of that corner: its tooltip stands at the
    // edge of what shows
    pointer(node(page, 'team:lead'), 'pointerenter');
    await settle(fixture);
    const box = page.querySelector('.graph-tip') as HTMLElement;
    for (const at of [box.style.left, box.style.top]) {
      expect(Number.parseFloat(at)).toBeGreaterThanOrEqual(0);
      expect(Number.parseFloat(at)).toBeLessThanOrEqual(100);
    }
    pointer(node(page, 'team:lead'), 'pointerleave');
    // 3 pixels are no drag, 6 are, however near it is
    const worker = node(page, 'team:worker');
    pointer(worker, 'pointerdown', [100, 100]);
    pointer(worker, 'pointermove', [103, 100]);
    await settle(fixture);
    expect(worker.classList).not.toContain('held');
    pointer(worker, 'pointermove', [106, 100]);
    await settle(fixture);
    expect(worker.classList).toContain('held');
    pointer(worker, 'pointerup', [106, 100]);
    await settle(fixture);
    // another Size lays all out again: all of it shows
    choose(page.querySelector('#graph-size')!, 'sent');
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe('0 0 980 552');
    expect(page.querySelector('#graph-zoom-reset')).toBeNull();
  });

  /*
   * The second look of the review of 1.4.1. With Size Cost the biggest
   * spender's circle is 88 across: at 8 times it is larger than what
   * shows. Its top is cut and its name lies under the bottom, and the
   * tooltip went under the drawing, where the page's frame cut it. It
   * stands above, at the top's edge, where the page has room.
   */
  it('a zoomed circle larger than what shows has its tooltip above, at the top edge, not under the drawing', async () => {
    const page = await open(view(), '/?size=cost');
    const svg = page.querySelector('svg.graph-drawing')!;
    expect(r(page, 'team:lead')).toBe(44);
    // as near as it goes, around the lead: it stays under the pointer
    const [x, y] = place(page, 'team:lead');
    for (let i = 0; i < 20; i++)
      svg.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: -300,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    await settle(fixture);
    expect(svg.getAttribute('data-zoom')).toBe('8.00');
    // what shows is 69 high: the circle's top is above it, its name below
    const top = Number(svg.getAttribute('viewBox')!.split(' ')[1]);
    expect(y - 44).toBeLessThan(top);
    expect(y + 44 + 2 + 2 * 14).toBeGreaterThan(top + 69);
    pointer(node(page, 'team:lead'), 'pointerenter');
    await settle(fixture);
    const box = page.querySelector('.graph-tip') as HTMLElement;
    expect(box.classList).not.toContain('below');
    expect(Number.parseFloat(box.style.top)).toBe(0);
  });

  /*
   * The review of 1.4.1. The drawing is as wide as the page, so on a page
   * that scrolls the wheel must give the page its way back up; and a pinch
   * on a trackpad comes as a wheel with Ctrl and small steps.
   */
  it('the wheel scrolls a scrolled page back before it zooms; with Ctrl, and a pinch, it zooms and never the page', async () => {
    const page = await open();
    const svg = page.querySelector('svg.graph-drawing')!;
    const wheel = (deltaY: number, ctrlKey = false) => {
      const event = new WheelEvent('wheel', {
        deltaY,
        ctrlKey,
        clientX: 490,
        clientY: 276,
        bubbles: true,
        cancelable: true,
      });
      svg.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const whole = '0 0 980 552';
    const nearer = '81.67 46 816.67 460';
    const scrolledTo = (value: number) =>
      Object.defineProperty(window, 'scrollY', { value, configurable: true });
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(1_000_000);
    scrolledTo(120);
    try {
      // the page is scrolled down: the wheel up is the page's
      expect(wheel(-100)).toBe(false);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(whole);
      // (the second look) the page comes to its top and the wheel runs
      // on, a flick's momentum: still the page's, it does not zoom
      scrolledTo(0);
      clock.mockReturnValue(1_000_200);
      expect(wheel(-100)).toBe(false);
      clock.mockReturnValue(1_000_500);
      expect(wheel(-100)).toBe(false);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(whole);
      // after a pause the wheel at the page's top zooms
      clock.mockReturnValue(1_001_000);
      expect(wheel(-100)).toBe(true);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(nearer);
      // once it is zoomed the wheel is the drawing's, both ways
      expect(wheel(100)).toBe(true);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(whole);
      // scrolled down again: a pinch (Ctrl and a tenth of a notch) zooms
      // wherever the page is
      scrolledTo(120);
      expect(wheel(-10, true)).toBe(true);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(nearer);
      expect(wheel(10, true)).toBe(true);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(whole);
      // (the second look) Ctrl with a mouse's wheel is a notch, not ten
      expect(wheel(-100, true)).toBe(true);
      await settle(fixture);
      expect(svg.getAttribute('viewBox')).toBe(nearer);
      expect(wheel(100, true)).toBe(true);
    } finally {
      scrolledTo(0);
      clock.mockRestore();
    }
    // a pinch out with all of it showing: nothing to zoom, and the
    // browser does not zoom the page instead
    expect(wheel(10, true)).toBe(true);
    await settle(fixture);
    expect(svg.getAttribute('viewBox')).toBe(whole);
  });

  /*
   * The owner, 2026-12-05: "in tooltips instead of 2 lines for agent id and
   * on machine, make it one like machine/agent-id; greay out non-ids and
   * non-numbers" (for example the "/" between a machine and an ID, and the
   * words sent and received).
   */
  it('a tooltip names an agent as MACHINE/ID on one line, and all but IDs and numbers is grey', async () => {
    const page = await open();
    // each line's parts: what it says, and whether it is grey
    const parts = () =>
      [...page.querySelectorAll('.graph-tip > span')].map((row) =>
        [...row.querySelectorAll('span')].map((s) => [
          s.textContent,
          s.classList.contains('dim'),
        ]),
      );
    pointer(node(page, 'team:worker'), 'pointerenter');
    await settle(fixture);
    expect(parts()).toEqual([
      [
        ['laptop', false],
        ['/', true],
        ['team:worker', false],
      ],
      [
        ['sent ', true],
        ['5', false],
        [', received ', true],
        ['9', false],
      ],
      [
        ['spent ', true],
        ['$10.00', false],
        [' in total', true],
      ],
    ]);
    // the first line is the name
    expect(page.querySelector('.graph-tip > span')!.classList).toContain('id');
    pointer(node(page, 'team:worker'), 'pointerleave');
    // the owner runs nowhere, and words alone are all grey
    pointer(node(page, 'owner'), 'pointerenter');
    await settle(fixture);
    expect(parts().slice(0, 2)).toEqual([[['owner', false]], [['you', true]]]);
    pointer(node(page, 'owner'), 'pointerleave');
    // a linked server's agent: its ID has the server before the slash
    pointer(node(page, 'machine-b/lab:b'), 'pointerenter');
    await settle(fixture);
    expect(parts().slice(0, 2)).toEqual([
      [
        ['machine-b', false],
        ['/', true],
        ['lab:b', false],
      ],
      [['an agent of a linked server', true]],
    ]);
    pointer(node(page, 'machine-b/lab:b'), 'pointerleave');
    // a line: the two IDs and the count
    pointer(line(page, 'team:lead', 'team:worker'), 'pointerenter');
    await settle(fixture);
    expect(parts()).toEqual([
      [
        ['team:lead', false],
        [' → ', true],
        ['team:worker', false],
        [': ', true],
        ['9', false],
      ],
      [
        ['team:worker', false],
        [' → ', true],
        ['team:lead', false],
        [': ', true],
        ['1', false],
      ],
    ]);
  });

  it('Size makes the circles as big as what was sent, received or spent, and is kept in the address', async () => {
    const page = await open();
    const size = page.querySelector('#graph-size')!;
    choose(size, 'sent');
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/?size=sent');
    // nothing new is asked of the server
    http.expectNone((x) => x.url === '/v1/graph');
    expect(r(page, 'team:lead')).toBeCloseTo(4 + 1.05 * Math.sqrt(12), 2);
    expect(r(page, 'team:worker')).toBeCloseTo(4 + 1.05 * Math.sqrt(5), 2);
    choose(size, 'received');
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/?size=received');
    expect(r(page, 'team:lead')).toBeCloseTo(4 + 1.05 * Math.sqrt(5), 2);
    expect(r(page, 'team:worker')).toBeCloseTo(4 + 1.05 * Math.sqrt(9), 2);
    choose(size, 'cost');
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/?size=cost');
    // the biggest spender shown has the biggest circle; a quarter of its
    // dollars is a quarter as wide, and a small spend is the smallest
    expect(r(page, 'team:lead')).toBe(44);
    expect(r(page, 'team:worker')).toBeCloseTo(11, 2);
    expect(r(page, 'solo:idle')).toBe(8);
    // the dollars stand under the name
    expect(
      [...node(page, 'team:lead').querySelectorAll('text')].map((t) => text(t)),
    ).toEqual(['team:lead', '$40.00']);
    // no spend is counted for the owner and a linked server's agent:
    // hollow, at the smallest size, with no amount
    expect(r(page, 'owner')).toBe(8);
    expect(node(page, 'owner').classList).toContain('hollow');
    expect(node(page, 'machine-b/lab:b').classList).toContain('hollow');
    expect(node(page, 'team:lead').classList).not.toContain('hollow');
    expect(
      [...node(page, 'owner').querySelectorAll('text')].map((t) => text(t)),
    ).toEqual(['owner']);
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      '5 agents · 4 connections · 21 messages · 02-Nov-26 to 05-Dec-26 · ' +
        '$50.25 spent by 3 of them',
    );
    // the legend says what the hollow marks mean, and nothing on the
    // sizes ("no legend on circle area")
    expect(page.querySelector('.graph-legend svg, svg.graph-scale')).toBeNull();
    expect(text(page.querySelector('.graph-legend'))).not.toContain('area');
    expect(
      [...page.querySelectorAll('.graph-legend > span')].map((s) => text(s)),
    ).toEqual([
      'lab',
      'owner',
      'solo',
      'team',
      'agent of a linked server',
      'no spend counted: you, agents of linked servers',
    ]);
    pointer(node(page, 'owner'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'owner',
      'you',
      'sent 3, received 5',
      'no spend is counted for you',
    ]);
    pointer(node(page, 'owner'), 'pointerleave');
    choose(size, 'all');
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/');
    expect(page.querySelector('svg.graph-scale')).toBeNull();
  });

  /*
   * The review of 1.4.0: a job's run that wrote a message is an end, and
   * what it spends is counted for whom it runs for. The server said a
   * spend of 0 for it, and with Size Cost "$0.00" stood under a run that
   * had cost. Now the server says none (null), and the page shows it as
   * the others without a spend, with words that say where its spend is.
   */
  it("a job's run that wrote has no spend of its own: with Size Cost it is hollow, with no amount, and its tooltip says who has its spend", async () => {
    const start = view();
    start.ends.push({
      id: 'team:mail:7',
      kind: 'agent',
      registered: true,
      machine: 'machine-a',
      sent: 2,
      received: 0,
      usd: null,
    });
    start.links.push({ a: 'team:lead', b: 'team:mail:7', ab: 0, ba: 2 });
    const page = await open(start, '/?size=cost');
    expect(node(page, 'team:mail:7').classList).toContain('hollow');
    expect(r(page, 'team:mail:7')).toBe(8);
    expect(
      [...node(page, 'team:mail:7').querySelectorAll('text')].map((t) =>
        text(t),
      ),
    ).toEqual(['team:mail:7']);
    pointer(node(page, 'team:mail:7'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'machine-a/team:mail:7',
      'sent 2, received 0',
      "a job's run: its spend counts for who paid for it",
    ]);
    pointer(node(page, 'team:mail:7'), 'pointerleave');
    expect(
      [...page.querySelectorAll('.graph-legend > span')]
        .map((s) => text(s))
        .at(-1),
    ).toBe("no spend counted: you, agents of linked servers, jobs' runs");
    // it spent nothing that the line under the toolbar counts
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      '6 agents · 5 connections · 23 messages · 02-Nov-26 to 05-Dec-26 · ' +
        '$50.25 spent by 3 of them',
    );
    // by messages it is a circle like any other, and says no spend
    choose(page.querySelector('#graph-size')!, 'all');
    await settle(fixture);
    expect(node(page, 'team:mail:7').classList).not.toContain('hollow');
    pointer(node(page, 'team:mail:7'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual(['machine-a/team:mail:7', 'sent 2, received 0']);
  });

  it('the Unregistered box shows the IDs that are not registered now, dashed, and is kept in the address', async () => {
    const page = await open();
    const box = page.querySelector('#graph-unregistered') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/?unregistered=1');
    http.expectNone((x) => x.url === '/v1/graph');
    expect(ids(page)).toContain('old:one');
    expect(node(page, 'old:one').classList).toContain('gone');
    expect(node(page, 'team:lead').classList).not.toContain('gone');
    expect(line(page, 'old:one', 'team:lead')).not.toBeNull();
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      '6 agents · 5 connections · 25 messages · 02-Nov-26 to 05-Dec-26',
    );
    expect(
      [...page.querySelectorAll('.graph-legend > span')].map((s) => text(s)),
    ).toEqual([
      'lab',
      'old',
      'owner',
      'solo',
      'team',
      'agent of a linked server',
      'not registered now',
    ]);
    pointer(node(page, 'old:one'), 'pointerenter');
    await settle(fixture);
    expect(tip(page)).toEqual([
      'old:one',
      'not registered now',
      'sent 4, received 0',
      'spent $1.50 in total',
    ]);
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(TestBed.inject(Router).url).toBe('/');
    expect(ids(page)).not.toContain('old:one');
  });

  it('the address sets the controls: a saved link opens the same picture', async () => {
    const page = await open(
      { ...view(), days: 7, from: '2026-11-29' },
      '/?match=team&days=7&unregistered=1&size=cost',
    );
    expect((page.querySelector('#graph-match') as HTMLInputElement).value).toBe(
      'team',
    );
    expect((page.querySelector('#graph-days') as HTMLInputElement).value).toBe(
      '7',
    );
    expect(
      (page.querySelector('#graph-unregistered') as HTMLInputElement).checked,
    ).toBe(true);
    expect((page.querySelector('#graph-size') as HTMLSelectElement).value).toBe(
      'cost',
    );
    // either end fits: the ones the team wrote with show too
    expect(ids(page)).toEqual([
      'machine-b/lab:b',
      'old:one',
      'owner',
      'team:lead',
      'team:worker',
    ]);
    expect(r(page, 'team:lead')).toBe(44);
    pointer(node(page, 'team:lead'), 'pointerenter');
    await settle(fixture);
    expect(tip(page).at(-1)).toBe('spent $40.00 in the last 7 days');
  });

  it('the Agent filter applies a second after the last key and is kept in the address', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const page = el(fixture);
      const colour = () =>
        node(page, 'team:worker').querySelector('circle')!.getAttribute('fill');
      const before = colour();
      type(page.querySelector('#graph-match'), 'worker');
      await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS - 1);
      expect(ids(page).length).toBe(5);
      await vi.advanceTimersByTimeAsync(1);
      expect(TestBed.inject(Router).url).toBe('/?match=worker');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      http.expectNone((x) => x.url === '/v1/graph');
      expect(ids(page)).toEqual(['owner', 'team:lead', 'team:worker']);
      expect(text(page.querySelector('p.graph-summary'))).toBe(
        '3 agents · 2 connections · 14 messages · 02-Nov-26 to 05-Dec-26',
      );
      // a group keeps its colour whatever else shows
      expect(before).toBe('var(--g3)');
      expect(colour()).toBe(before);
      type(page.querySelector('#graph-match'), 'nobody');
      await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS);
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(page.querySelector('svg.graph-drawing')).toBeNull();
      expect(page.querySelector('.graph-legend')).toBeNull();
      expect(text(page.querySelector('p.graph-summary'))).toBe(
        'No agent matches nobody.',
      );
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('Days asks the server for the last days and is kept in the address', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      const page = el(fixture);
      type(page.querySelector('#graph-days'), '7');
      await vi.advanceTimersByTimeAsync(FILTER_DELAY_MS);
      expect(TestBed.inject(Router).url).toBe('/?days=7');
      await vi.advanceTimersByTimeAsync(0);
      const week = { ...view(), days: 7, from: '2026-11-29' };
      week.links = week.links.slice(3);
      load(week, '7');
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(text(page.querySelector('p.graph-summary'))).toBe(
        '4 agents · 2 connections · 14 messages · 29-Nov-26 to 05-Dec-26',
      );
      // a registered agent with no message in the period still shows
      expect(ids(page)).toEqual([
        'owner',
        'solo:idle',
        'team:lead',
        'team:worker',
      ]);
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('the colours: one for each group by its place among all the groups, the owner its own; a line between two groups runs from one colour to the other', async () => {
    const page = await open();
    const fill = (id: string) =>
      (
        node(page, id).querySelector('circle') ??
        node(page, id).querySelector('rect')
      )?.getAttribute('fill');
    // lab, old, solo, team: old does not show, and keeps its place
    expect(fill('machine-b/lab:b')).toBe('var(--g0)');
    expect(fill('solo:idle')).toBe('var(--g2)');
    expect(fill('team:lead')).toBe('var(--g3)');
    expect(fill('team:worker')).toBe('var(--g3)');
    expect(fill('owner')).toBe('var(--tint)');
    const stroke = (a: string, b: string) =>
      line(page, a, b).querySelector('path.link')!.getAttribute('stroke')!;
    // inside a group: its colour
    expect(stroke('team:lead', 'team:worker')).toBe('var(--g3)');
    // between two: a gradient of its own
    const id = /^url\(#(graph-line-\d+)\)$/.exec(stroke('owner', 'team:lead'));
    expect(id).not.toBeNull();
    const stops = [...page.querySelectorAll(`#${id![1]} stop`)].map((s) =>
      s.getAttribute('style'),
    );
    expect(stops).toEqual([
      'stop-color: var(--tint);',
      'stop-color: var(--g3);',
    ]);
    // an eleventh group takes the first colour again
    fixture.destroy();
    const many = view();
    many.groups = 'abcdefghijk'.split('').map((g) => `${g}g`);
    many.ends = many.ends.map((e) =>
      e.id === 'solo:idle' ? { ...e, id: 'kg:idle' } : e,
    );
    const next = await open(many);
    expect(
      next
        .querySelector('g.node[data-id="kg:idle"] circle')!
        .getAttribute('fill'),
    ).toBe('var(--g0)');
  });

  it('says so when there is nothing to draw', async () => {
    const page = await open({
      from: null,
      to: '2026-12-05',
      days: null,
      groups: [],
      ends: [],
      links: [],
    });
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      'No agents and no messages yet.',
    );
    expect(page.querySelector('svg')).toBeNull();
    expect(page.querySelector('.graph-legend')).toBeNull();
    expect(text(page.querySelector('footer'))).toBe('Updated 0s ago.');
  });

  it('agents that wrote nothing still show, and the line says there are no messages', async () => {
    const quiet = view();
    quiet.links = [];
    const page = await open(quiet);
    expect(ids(page)).toEqual(['solo:idle', 'team:lead', 'team:worker']);
    expect(page.querySelectorAll('svg.graph-drawing g.line').length).toBe(0);
    expect(text(page.querySelector('p.graph-summary'))).toBe(
      '3 agents · no messages · 02-Nov-26 to 05-Dec-26',
    );
  });

  it('a failed load says why beside Refresh, and keeps what was drawn', async () => {
    const page = await open();
    button(page, 'Refresh')!.click();
    apiError(
      http.expectOne((x) => x.url === '/v1/graph'),
      403,
      'forbidden',
      'this needs the admin token',
    );
    await settle(fixture);
    expect(text(page.querySelector('.toolbar .errmsg'))).toBe(
      'this needs the admin token',
    );
    expect(ids(page).length).toBe(5);
  });

  it('it moves to rest in a second and a half where the browser animates', async () => {
    vi.useFakeTimers();
    // jsdom has no matchMedia: a browser that asks for no less motion
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const page = el(fixture);
      const svg = page.querySelector('svg.graph-drawing')!;
      expect(svg.getAttribute('data-settled')).toBeNull();
      const first = place(page, 'team:lead');
      await vi.advanceTimersByTimeAsync(500);
      fixture.detectChanges();
      expect(svg.getAttribute('data-settled')).toBeNull();
      expect(place(page, 'team:lead')).not.toEqual(first);
      await vi.advanceTimersByTimeAsync(1200);
      fixture.detectChanges();
      expect(svg.getAttribute('data-settled')).toBe('1');
      const rested = place(page, 'team:lead');
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      expect(place(page, 'team:lead')).toEqual(rested);
    } finally {
      fixture.destroy();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('refreshes every 10 seconds, one at a time, and keeps every place; a dragged circle stays where it was dropped', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const page = el(fixture);
      const all = () => ids(page).map((id) => [id, ...place(page, id!)]);
      const settledAt = all();
      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      http.expectNone((x) => x.url === '/v1/graph');
      await vi.advanceTimersByTimeAsync(1);
      const req = http.expectOne((x) => x.url === '/v1/graph');
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectNone((x) => x.url === '/v1/graph');
      // the same ends and lines, more messages on one: nobody moves
      const more = view();
      more.links[4] = { ...more.links[4]!, ab: 12 };
      req.flush(more);
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(all()).toEqual(settledAt);
      expect(text(page.querySelector('p.graph-summary'))).toBe(
        '5 agents · 4 connections · 24 messages · 02-Nov-26 to 05-Dec-26',
      );
      // drag the worker 120 sideways and 60 up or down, towards the
      // middle (the drawing's edge would stop it), and drop it
      const worker = node(page, 'team:worker');
      const [x, y] = place(page, 'team:worker');
      const to: [number, number] = [
        x > 490 ? x - 120 : x + 120,
        y > 276 ? y - 60 : y + 60,
      ];
      pointer(worker, 'pointerenter');
      pointer(worker, 'pointerdown', [x, y]);
      // a touch of the pointer is no drag
      pointer(worker, 'pointermove', [x + 2, y + 1]);
      expect(worker.getAttribute('data-pinned')).toBeNull();
      pointer(worker, 'pointermove', to);
      await vi.advanceTimersByTimeAsync(50);
      fixture.detectChanges();
      expect(worker.classList).toContain('held');
      // no tooltip in the way while it is dragged
      expect(page.querySelector('.graph-tip')).toBeNull();
      pointer(worker, 'pointerup', to);
      pointer(worker, 'pointerleave');
      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      expect(worker.classList).not.toContain('held');
      expect(worker.getAttribute('data-pinned')).toBe('1');
      const dropped = place(page, 'team:worker');
      expect(dropped[0]).toBeCloseTo(to[0], 0);
      expect(dropped[1]).toBeCloseTo(to[1], 0);
      // the others gave way: the lead is not where it was
      expect(all()).not.toEqual(settledAt);
      const after = all();
      // the next refresh: all as it lies
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectOne((x) => x.url === '/v1/graph').flush(more);
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(all()).toEqual(after);
      // a new end and its line: the forces run again, the dropped one
      // stays
      const grown = view();
      grown.ends.push({
        id: 'team:new',
        kind: 'agent',
        registered: true,
        machine: 'machine-a',
        sent: 2,
        received: 0,
        usd: 0,
      });
      grown.links.push({ a: 'team:lead', b: 'team:new', ab: 0, ba: 2 });
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectOne((x) => x.url === '/v1/graph').flush(grown);
      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      expect(ids(page)).toContain('team:new');
      expect(place(page, 'team:worker')).toEqual(dropped);
      expect(node(page, 'team:worker').getAttribute('data-pinned')).toBe('1');
      // a double click lets it go
      pointer(node(page, 'team:worker'), 'dblclick');
      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      expect(node(page, 'team:worker').getAttribute('data-pinned')).toBeNull();
      expect(place(page, 'team:worker')).not.toEqual(dropped);
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  /*
   * The review of 1.4.0: a circle that leaves the picture while it is
   * dragged (its agent unregistered, and a refresh came) gets no
   * pointerup, its element is gone. The page went on as if it were still
   * dragged: no tooltip showed any more, and the picture never came to
   * rest, a frame after a frame.
   */
  it('a circle that leaves the picture while it is dragged ends its drag: the picture comes to rest and tooltips show again', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const page = el(fixture);
      const svg = page.querySelector('svg.graph-drawing')!;
      expect(svg.getAttribute('data-settled')).toBe('1');
      const worker = node(page, 'team:worker');
      const [x, y] = place(page, 'team:worker');
      const to: [number, number] = [
        x > 490 ? x - 120 : x + 120,
        y > 276 ? y - 60 : y + 60,
      ];
      pointer(worker, 'pointerenter');
      pointer(worker, 'pointerdown', [x, y]);
      pointer(worker, 'pointermove', to);
      await vi.advanceTimersByTimeAsync(50);
      fixture.detectChanges();
      expect(worker.classList).toContain('held');
      expect(svg.getAttribute('data-settled')).toBeNull();
      // its agent unregisters, the next refresh says so, and the box that
      // shows such ones is off: the circle goes, with no pointerup
      const fewer = view();
      const gone = fewer.ends.find((e) => e.id === 'team:worker')!;
      gone.registered = false;
      gone.machine = null;
      await vi.advanceTimersByTimeAsync(REFRESH_MS);
      http.expectOne((r) => r.url === '/v1/graph').flush(fewer);
      await vi.advanceTimersByTimeAsync(3000);
      fixture.detectChanges();
      expect(ids(page)).not.toContain('team:worker');
      // the others come to rest, none is held, and none is dimmed for a
      // circle that is not there
      expect(svg.getAttribute('data-settled')).toBe('1');
      expect(page.querySelector('svg.graph-drawing .held')).toBeNull();
      expect(page.querySelector('svg.graph-drawing .dimmed')).toBeNull();
      const rested = place(page, 'team:lead');
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      expect(place(page, 'team:lead')).toEqual(rested);
      // a tooltip shows again, and another circle can be dragged
      pointer(node(page, 'team:lead'), 'pointerenter');
      fixture.detectChanges();
      expect(tip(page)[0]).toBe('machine-a/team:lead');
      pointer(node(page, 'team:lead'), 'pointerleave');
      fixture.detectChanges();
      expect(page.querySelector('.graph-tip')).toBeNull();
      const lead = node(page, 'team:lead');
      pointer(lead, 'pointerdown', rested);
      pointer(lead, 'pointermove', [rested[0] + 40, rested[1] + 30]);
      await vi.advanceTimersByTimeAsync(50);
      fixture.detectChanges();
      expect(lead.classList).toContain('held');
      pointer(lead, 'pointerup', [rested[0] + 40, rested[1] + 30]);
      await vi.advanceTimersByTimeAsync(3000);
      fixture.detectChanges();
      expect(lead.classList).not.toContain('held');
      expect(svg.getAttribute('data-settled')).toBe('1');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('Refresh loads now and lays all out again, what was dragged too', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      fixture = TestBed.createComponent(GraphPage);
      await vi.advanceTimersByTimeAsync(0);
      load();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      const page = el(fixture);
      const all = () => ids(page).map((id) => [id, ...place(page, id!)]);
      const first = all();
      const worker = node(page, 'team:worker');
      const [x, y] = place(page, 'team:worker');
      const to: [number, number] = [
        x > 490 ? x - 150 : x + 150,
        y > 276 ? y - 80 : y + 80,
      ];
      pointer(worker, 'pointerdown', [x, y]);
      pointer(worker, 'pointermove', to);
      pointer(worker, 'pointerup', to);
      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      expect(all()).not.toEqual(first);
      button(page, 'Refresh')!.click();
      load();
      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      // the same data gives the same picture
      expect(all()).toEqual(first);
      expect(node(page, 'team:worker').getAttribute('data-pinned')).toBeNull();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  // The review before 1.0.0, as on the other tabs.
  it('an older answer does not replace a newer one', async () => {
    const page = await open();
    button(page, 'Refresh')!.click();
    button(page, 'Refresh')!.click();
    const [slow, fast] = http.match((x) => x.url === '/v1/graph');
    const quiet = view();
    quiet.links = [];
    fast!.flush(quiet);
    await settle(fixture);
    slow!.flush(view());
    await settle(fixture);
    expect(ids(page)).toEqual(['solo:idle', 'team:lead', 'team:worker']);
  });
});
