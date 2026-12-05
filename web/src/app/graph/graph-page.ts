/*
 * The Graph page (1.4.0; the owner, 2026-12-05: "a tab that will show a
 * diagram of how agents are \"connected\" to each other through messages.
 * it should also have filter and unregistered tick and Days field"; of five
 * mockups: "name it Graph. use 4th variant - gravity, but add an option to
 * set circle sizes based on cost in x days, outgoinjg messages, incloming
 * messages, all messages"). Each end of a message is a circle with its ID
 * under it, and two ends that wrote to each other are joined by one line,
 * thicker for more messages; layout.ts places them by forces, and this page
 * draws what it places. The Agent filter, Days, the Unregistered box and
 * Size are kept in the address. No panel beside the drawing ("just show
 * them as brief tooltip over agent's circle"): pointing at a circle or a
 * line shows its numbers at once and dims what is not joined to it; a
 * click on the circle or the Esc key closes that tooltip. No
 * frame around the drawing and no text above it but the line that counts
 * what shows ("no separate frame around graph, no explaining text
 * before"); the legend stands right below that line, left-aligned ("move
 * color legend out of diagram to be right below graph summary,
 * left-aligned"), and says nothing of the sizes ("no legend on circle
 * area"). The drawing takes the whole width of the page's content and what
 * the window leaves under it, and can be zoomed ("make graph zoomable and
 * taking 100% content width available"). A circle can be dragged: it stays
 * where it is dropped, and a double click lets it go. The data is read
 * again every 10 s and every circle keeps its place; Refresh reads it now
 * and lays all out again.
 */

import {
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import {
  FILTER_DELAY_MS,
  matchesPattern,
  REFRESH_MS,
} from '../agents/agents-page';
import { Api, errorText, type GraphEnd, type GraphView } from '../api';
import { contains } from '../filter';
import { dayText } from '../format';
import { costText } from '../jobs/jobs-page';
import { Latest } from '../latest';
import { Updated } from '../updated';
import {
  advance,
  busy,
  type Dot,
  drag,
  drop,
  height,
  keep,
  release,
  SETTLE_MS,
  settle,
  TICKS,
  type Tie,
  type Room,
  type Web,
  WIDTH,
  web,
} from './layout';

// What a circle's size means.
export type Size = 'all' | 'sent' | 'received' | 'cost';
export const SIZES: readonly { value: Size; label: string }[] = [
  { value: 'all', label: 'All Messages' },
  { value: 'sent', label: 'Sent' },
  { value: 'received', label: 'Received' },
  { value: 'cost', label: 'Cost' },
];

// The size an address names; All Messages for none and for any other.
export function sizeOf(text: string | null): Size {
  return SIZES.find((s) => s.value === text)?.value ?? 'all';
}

/*
 * The group of an ID, which gives it its colour: its first part (team:lead
 * is team's); a remote agent's is its own first part, behind its server.
 */
export function groupOf(id: string): string {
  const own = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
  return own.split(':')[0] ?? own;
}

// An end as it shows: what it sent and received of the messages on show.
export interface Node {
  end: GraphEnd;
  sent: number;
  received: number;
}

// Two ends that wrote to each other: what went each way, and both.
export interface Line {
  a: string;
  b: string;
  ab: number;
  ba: number;
  n: number;
}

export interface Picture {
  nodes: Node[];
  lines: Line[];
  messages: number;
}

const byText = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

/*
 * What the controls leave of the server's answer. An ID that is not
 * registered now shows only with the Unregistered box, and its messages
 * with it; the owner and the agents of linked servers always. A filter
 * keeps a message when either end fits it (what was typed matches anywhere
 * in an ID, as on the other tabs), so the ones a team wrote with show
 * too. A registered agent that wrote nothing that shows stands alone. The
 * ends are in the order of their groups, then of their IDs.
 */
export function shown(
  view: GraphView,
  match: string,
  unregistered: boolean,
): Picture {
  const pattern = contains(match);
  const fits = (id: string) => !pattern || matchesPattern(pattern, id);
  const visible = (e: GraphEnd) =>
    e.registered || e.kind === 'remote' || unregistered;
  const ends = new Map(view.ends.map((e) => [e.id, e]));
  const nodes = new Map<string, Node>();
  const node = (end: GraphEnd): Node => {
    let n = nodes.get(end.id);
    if (!n) {
      n = { end, sent: 0, received: 0 };
      nodes.set(end.id, n);
    }
    return n;
  };
  const lines: Line[] = [];
  for (const l of view.links) {
    const a = ends.get(l.a);
    const b = ends.get(l.b);
    if (!a || !b || !visible(a) || !visible(b)) continue;
    if (!fits(a.id) && !fits(b.id)) continue;
    const from = node(a);
    const to = node(b);
    from.sent += l.ab;
    from.received += l.ba;
    to.sent += l.ba;
    to.received += l.ab;
    lines.push({ a: l.a, b: l.b, ab: l.ab, ba: l.ba, n: l.ab + l.ba });
  }
  for (const e of view.ends)
    if (e.kind === 'agent' && e.registered && fits(e.id)) node(e);
  return {
    nodes: [...nodes.values()].sort(
      (x, y) =>
        byText(groupOf(x.end.id), groupOf(y.end.id)) ||
        byText(x.end.id, y.end.id),
    ),
    lines,
    messages: lines.reduce((sum, l) => sum + l.n, 0),
  };
}

// The smallest and the biggest circle by spend. The smallest can still be
// seen, pointed at and dragged (the owner, 2026-12-05: "make sure there is
// a low limit on how small it can be so it is visible an usable").
export const R_MIN = 8;
export const R_MAX = 44;

// What an end spent, to the cent; null where no spend is counted here
// (the owner, an agent of a linked server).
const spent = (n: Node) =>
  n.end.usd === null ? null : Math.round(n.end.usd * 100) / 100;

// The biggest spend shown, a dollar at least: its circle is the biggest.
export function topSpend(nodes: readonly Node[]): number {
  return Math.max(1, ...nodes.map((n) => spent(n) ?? 0));
}

/*
 * A circle's radius. By messages: all it sent and received, or one of the
 * two, never more than 17. By spend: in direct proportion to its dollars
 * (the owner, 2026-12-05: "size should be proportional to cost value
 * directly"; before, its area was), the biggest spender shown at 44, and
 * never under the smallest circle; that one too where no spend is counted.
 */
export function radius(size: Size, node: Node, top: number): number {
  if (size === 'cost') {
    const usd = spent(node);
    return usd === null ? R_MIN : Math.max(R_MIN, (R_MAX * usd) / top);
  }
  const n =
    size === 'sent'
      ? node.sent
      : size === 'received'
        ? node.received
        : node.sent + node.received;
  return Math.min(17, 4 + 1.05 * Math.sqrt(n));
}

// A line's width for so many messages.
export function lineWidth(n: number): number {
  return 1 + 1.3 * Math.log2(1 + n);
}

// A name under a circle: at most 28 characters.
export function short(id: string, most = 28): string {
  return id.length > most ? `${id.slice(0, most - 1)}…` : id;
}

const count = (n: number, thing: string) =>
  `${n} ${thing}${n === 1 ? '' : 's'}`;

/*
 * The line under the toolbar: how many agents, connections and messages
 * show, the period, and with Size Cost what they spent; or why there is
 * nothing to draw.
 */
export function summaryText(
  view: GraphView,
  picture: Picture,
  size: Size,
  match: string,
): string {
  if (!picture.nodes.length) {
    if (match.trim()) return `No agent matches ${match.trim()}.`;
    const d = view.days;
    const when = !d
      ? 'yet'
      : d === 1
        ? 'in the last day'
        : `in the last ${d} days`;
    return `No agents and no messages ${when}.`;
  }
  const parts = [count(picture.nodes.length, 'agent')];
  if (picture.lines.length)
    parts.push(
      count(picture.lines.length, 'connection'),
      count(picture.messages, 'message'),
    );
  else parts.push('no messages');
  if (view.from) parts.push(`${dayText(view.from)} to ${dayText(view.to)}`);
  const paid = picture.nodes.filter((n) => spent(n) !== null);
  if (size === 'cost' && paid.length) {
    const sum = paid.reduce((usd, n) => usd + (spent(n) ?? 0), 0);
    parts.push(`${costText(sum)} spent by ${paid.length} of them`);
  }
  return parts.join(' · ');
}

/*
 * A part of a tooltip's line. An ID, a machine's name and a number stand
 * out; the words and signs between them are grey (the owner, 2026-12-05:
 * "greay out non-ids and non-numbers", for example the "/" between a
 * machine and an ID, and the words sent and received).
 */
export interface Part {
  text: string;
  dim: boolean;
}
const lit = (text: string): Part => ({ text, dim: false });
const dim = (text: string): Part => ({ text, dim: true });

/*
 * How a tooltip names an end, on one line (the owner, 2026-12-05: "instead
 * of 2 lines for agent id and on machine, make it one like
 * machine/agent-id"): an agent as MACHINE/ID where its machine is known,
 * an agent of a linked server by its ID, which has the server before the
 * slash; anything else by its ID alone.
 */
export function nameParts(end: GraphEnd): Part[] {
  if (end.kind === 'agent' && end.machine)
    return [lit(end.machine), dim('/'), lit(end.id)];
  const cut = end.kind === 'remote' ? end.id.indexOf('/') : -1;
  return cut > 0
    ? [lit(end.id.slice(0, cut)), dim('/'), lit(end.id.slice(cut + 1))]
    : [lit(end.id)];
}

// What shows of the drawing: how far in (1: all of it), and the corner.
export interface Zoom {
  k: number;
  x: number;
  y: number;
}
export const ZOOM_MOST = 8;
// A notch of the wheel goes this much nearer or farther.
const ZOOM_STEP = 1.2;

/*
 * The zoom that is k far in, with the drawing's point (px, py) where it
 * was on the page; never farther out than the whole drawing, never nearer
 * than 8 times, and never past the drawing's edge.
 */
export function zoomAt(
  z: Zoom,
  k: number,
  px: number,
  py: number,
  width: number,
  height: number,
): Zoom {
  const to = Math.max(1, Math.min(ZOOM_MOST, k));
  return within(
    {
      k: to,
      x: px - ((px - z.x) * z.k) / to,
      y: py - ((py - z.y) * z.k) / to,
    },
    width,
    height,
  );
}

// The same zoom, moved so that nothing outside the drawing shows.
export function within(z: Zoom, width: number, height: number): Zoom {
  return {
    k: z.k,
    x: Math.max(0, Math.min(width - width / z.k, z.x)),
    y: Math.max(0, Math.min(height - height / z.k, z.y)),
  };
}

// The drawing is never laid out narrower than this, and the room it leaves
// under itself for the page's footer; a window's new size is used this
// long after its last change.
const ROOM_LEAST = 480;
const ROOM_UNDER = 114;
const RESIZE_DELAY_MS = 200;
// A wheel that scrolled the page back up is the page's for this long.
const WHEEL_RUN_MS = 400;

// The window's size; none without a browser.
const windowSize = (): [number, number] | null =>
  typeof window === 'undefined'
    ? null
    : [window.innerWidth, window.innerHeight];

/*
 * Whether a window is still the one a drawing was laid out for: as wide,
 * and less than 100 px higher or lower (the review of 1.4.1: a phone's
 * address bar that hides, a find bar, do not throw the picture away).
 */
const sameWindow = (a: [number, number] | null, b: [number, number] | null) =>
  !a || !b ? a === b : a[0] === b[0] && Math.abs(a[1] - b[1]) < 100;

// A circle as it is drawn: what does not change as it moves.
interface NodePart {
  id: string;
  square: boolean;
  r: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  dash: string | null;
  fillOpacity: number | null;
  // not registered now
  gone: boolean;
  // with Size Cost: no spend is counted for it
  hollow: boolean;
  // what stands under it, and what its tooltip says
  lines: string[];
  tip: Part[][];
}

interface LinePart {
  key: string;
  a: string;
  b: string;
  width: number;
  hit: number;
  stroke: string;
  // between two groups: from the one colour to the other
  grad: { id: string; from: string; to: string } | null;
  tip: Part[][];
}

interface Drawn {
  width: number;
  height: number;
  settled: boolean;
  nodes: (NodePart & { x: number; y: number; at: string; pin: boolean })[];
  lines: (LinePart & {
    d: string;
    x1: string;
    y1: string;
    x2: string;
    y2: string;
  })[];
}

// A tooltip: where it stands in the drawing (percent of its box), which
// way it opens, and its lines.
interface Tip {
  left: number;
  top: number;
  below: boolean;
  side: 'start' | 'middle' | 'end';
  // a circle's: its first line is its name
  named: boolean;
  lines: Part[][];
}

// An entry of the legend: its mark and what it means.
interface Mark {
  kind: 'dot' | 'square' | 'box' | 'dashed' | 'hollow';
  color: string | null;
  text: string;
}

@Component({
  selector: 'app-graph-page',
  imports: [Updated],
  templateUrl: './graph-page.html',
  // Esc closes the tooltip, wherever the keys go
  host: { '(document:keydown.escape)': 'shutTip()' },
})
export class GraphPage {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  // The filter and the days in the address, and as typed.
  protected readonly match = signal('');
  protected readonly pattern = signal('');
  protected readonly days = signal('');
  protected readonly daysTyped = signal('');
  // The IDs that are not registered now too (off by default).
  protected readonly unregistered = signal(false);
  protected readonly size = signal<Size>('all');
  protected readonly sizes = SIZES;

  protected readonly view = signal<GraphView | null>(null);
  protected readonly error = signal('');
  protected readonly updatedAt = signal<number | null>(null);

  protected readonly picture = computed(() => {
    const view = this.view();
    return view ? shown(view, this.match(), this.unregistered()) : null;
  });
  protected readonly summary = computed(() => {
    const view = this.view();
    const picture = this.picture();
    if (!view || !picture) return this.error() ? '' : 'Loading...';
    return summaryText(view, picture, this.size(), this.match());
  });

  /*
   * Every group known, in the server's order: a group's place among them
   * is its colour, so it keeps it whatever the filter, the box and the
   * days leave on show. One the server did not list comes after them.
   */
  private readonly groups = computed(() => {
    const view = this.view();
    if (!view) return [];
    const more = view.ends
      .filter((e) => e.kind !== 'owner')
      .map((e) => groupOf(e.id))
      .filter((g) => !view.groups.includes(g))
      .sort(byText);
    return [...new Set([...view.groups, ...more])];
  });

  // What is drawn now: the circles and lines where the layout has them.
  protected readonly drawn = signal<Drawn | null>(null);
  // The circle pointed at, the line pointed at and where, and the circle
  // that is being dragged.
  protected readonly focus = signal<string | null>(null);
  protected readonly lit = signal<string | null>(null);
  private readonly pointer = signal<[number, number]>([0, 0]);
  protected readonly held = signal<string | null>(null);
  /*
   * The tooltip was closed: by a click on its circle or by the Esc key
   * (the owner, 2026-12-05: "node tooltip should be closing on click on
   * the agent node and on esc key"). None shows until the pointer comes
   * to a circle or a line anew; what is not joined stays dimmed.
   */
  private readonly shut = signal(false);
  /*
   * The drawing can be zoomed (the owner, 2026-12-05: "make graph
   * zoomable"): the wheel, or a pinch, goes nearer and farther around the
   * pointer; a drag of the ground moves what shows; Reset Zoom shows all
   * again.
   */
  protected readonly zoom = signal<Zoom>({ k: 1, x: 0, y: 0 });
  protected readonly zoomed = computed(() => this.zoom().k > 1);
  protected readonly panning = signal(false);
  // What shows of the drawing, as the SVG's viewBox.
  protected readonly box = computed(() => {
    const d = this.drawn();
    if (!d) return '0 0 0 0';
    const z = this.zoom();
    const f = (x: number) => String(Math.round(x * 100) / 100);
    return `${f(z.x)} ${f(z.y)} ${f(d.width / z.k)} ${f(d.height / z.k)}`;
  });

  // The circles joined to the one pointed at, itself among them.
  protected readonly near = computed(() => {
    const id = this.focus();
    const near = new Set<string>();
    if (!id) return near;
    near.add(id);
    for (const l of this.drawn()?.lines ?? [])
      if (l.a === id || l.b === id) near.add(l.a).add(l.b);
    return near;
  });

  /*
   * The tooltip, in place of a panel beside the drawing: over a circle its
   * ID, where it runs, what it sent and received and what it spent; over a
   * line what went each way. It stands above the circle and goes with it,
   * under it at the drawing's top, and opens inwards at the sides; over a
   * line it stands at the pointer. None while a circle is dragged.
   */
  protected readonly tip = computed((): Tip | null => {
    const d = this.drawn();
    if (!d || this.held() || this.panning() || this.shut()) return null;
    // where a point of the drawing is in what shows of it, 0 to 1: a
    // circle that lies partly outside (it is zoomed) has its tooltip at
    // the edge, not outside with it (the review of 1.4.1)
    const z = this.zoom();
    const inside = (at: number) => Math.max(0, Math.min(1, at));
    const across = (x: number) => inside(((x - z.x) * z.k) / d.width);
    const down = (y: number) => inside(((y - z.y) * z.k) / d.height);
    const side = (x: number) =>
      across(x) < 0.2 ? 'start' : across(x) > 0.8 ? 'end' : 'middle';
    // too near the top for a tooltip above
    const high = (y: number) => down(y) * d.height < 40;
    const id = this.focus();
    const n = id ? d.nodes.find((x) => x.id === id) : undefined;
    if (n) {
      const under = n.y + n.r + 2 + 14 * n.lines.length;
      // under the circle where its top is too near the top of what shows;
      // not where its name lies under the bottom of it too (a zoomed
      // circle larger than what shows): under the drawing the page's
      // frame would cut the tooltip, above it there is room
      const below = high(n.y - n.r) && ((under - z.y) * z.k) / d.height < 1;
      const y = below ? under : n.y - n.r;
      return {
        left: across(n.x) * 100,
        top: down(y) * 100,
        below,
        side: side(n.x),
        named: true,
        lines: n.tip,
      };
    }
    const key = this.lit();
    const l = key ? d.lines.find((x) => x.key === key) : undefined;
    if (!l) return null;
    const [x, y] = this.pointer();
    return {
      left: across(x) * 100,
      top: down(y) * 100,
      below: high(y),
      side: side(x),
      named: false,
      lines: l.tip,
    };
  });

  // The legend: a colour for each group on show, then what the other
  // marks on show mean.
  protected readonly legend = computed((): Mark[] => {
    const nodes = this.picture()?.nodes ?? [];
    const cost = this.size() === 'cost';
    const marks: Mark[] = [...new Set(nodes.map((n) => groupOf(n.end.id)))].map(
      (g) => ({ kind: 'dot', color: this.groupColor(g), text: g }),
    );
    if (nodes.some((n) => n.end.kind === 'remote'))
      marks.push({
        // with Size Cost its square is empty in the drawing too
        kind: cost ? 'box' : 'square',
        color: null,
        text: 'agent of a linked server',
      });
    if (nodes.some((n) => n.end.kind === 'agent' && !n.end.registered))
      marks.push({ kind: 'dashed', color: null, text: 'not registered now' });
    if (cost && nodes.some((n) => n.end.usd === null))
      marks.push({
        kind: 'hollow',
        color: null,
        // a job's run that wrote: its steps count for who paid for it
        text:
          'no spend counted: you, agents of linked servers' +
          (nodes.some((n) => n.end.kind === 'agent' && n.end.usd === null)
            ? ", jobs' runs"
            : ''),
      });
    return marks;
  });

  private readonly svg = viewChild<ElementRef<SVGSVGElement>>('drawing');
  // The line that counts what shows: the drawing is as wide, and under it.
  private readonly line = viewChild<ElementRef<HTMLElement>>('line');

  // The layout, what it was laid out for and from, and the parts of the
  // drawing that do not move.
  private sim: Web | null = null;
  private laidFor = '';
  private made = '';
  private nodeParts = new Map<string, NodePart>();
  private lineParts: LinePart[] = [];
  // Refresh was clicked so many times: each lays all out again.
  private fresh = 0;
  // The room the drawing was laid out in (none: the layout's own measure),
  // and the window's size then.
  private laidIn: Room | undefined;
  private laidAt: [number, number] | null = null;
  // When the wheel was last left to a page that was scrolled down.
  private pageWheel = 0;
  // The ground the pointer went down on: where, and what showed then.
  private pan: { x: number; y: number; from: Zoom } | null = null;
  private sizing?: ReturnType<typeof setTimeout>;
  // How to take back the frame that is asked for (none: no frame is),
  // and when the last one came.
  private unframe: (() => void) | null = null;
  private last: number | null = null;
  // The circle the pointer went down on: where, and whether it moved.
  private grip: {
    id: string;
    dx: number;
    dy: number;
    x: number;
    y: number;
    moved: boolean;
  } | null = null;

  private inFlight = 0;
  private typing?: ReturnType<typeof setTimeout>;
  private loaded = false;
  private readonly latest = new Latest();

  constructor() {
    // The address sets the controls (a link, Back, or the toolbar's own).
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const match = params.get('match') ?? '';
      const days = params.get('days') ?? '';
      this.pattern.set(match);
      this.daysTyped.set(days);
      const period = days !== this.days();
      this.match.set(match);
      this.days.set(days);
      this.unregistered.set(params.get('unregistered') === '1');
      this.size.set(sizeOf(params.get('size')));
      // only the days are the server's: the others are applied here
      if (!this.loaded || period) void this.refresh();
      else this.lay();
    });
    // A tick is skipped while the last refresh is still out.
    const timer = setInterval(() => {
      if (this.inFlight === 0) void this.refresh();
    }, REFRESH_MS);
    // Another window size is another room: all is laid out again in it.
    const resized = () => {
      clearTimeout(this.sizing);
      this.sizing = setTimeout(() => {
        if (this.sim && !sameWindow(windowSize(), this.laidAt)) this.lay();
      }, RESIZE_DELAY_MS);
    };
    if (typeof window !== 'undefined')
      window.addEventListener('resize', resized);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.typing);
      clearTimeout(this.sizing);
      if (typeof window !== 'undefined')
        window.removeEventListener('resize', resized);
      this.stop();
    });
  }

  /*
   * The room the drawing has (the owner, 2026-12-05: "taking 100% content
   * width available"): as wide as the page's content, a page's pixel to
   * each of its units, and as high as the window leaves under the line
   * that counts and the legend, so that the page need not scroll; never
   * less high than gives it the area of the layout's own measure. None
   * where the page has no size (no browser): the layout's own then.
   */
  private room(count: number): Room | undefined {
    const at = this.line()?.nativeElement.getBoundingClientRect();
    if (!at || at.width < 1 || typeof window === 'undefined') return undefined;
    const wide = Math.max(ROOM_LEAST, Math.floor(at.width));
    const need = (WIDTH * height(count)) / wide;
    // from the top of the page, so that scrolling it changes nothing
    const free = window.innerHeight - (at.bottom + window.scrollY) - ROOM_UNDER;
    // the page's scrollbar goes when the new drawing fits the window: the
    // drawing is as much wider (the second look of the review of 1.4.1)
    const bar =
      free >= need
        ? Math.max(0, window.innerWidth - document.documentElement.clientWidth)
        : 0;
    return {
      width: wide + bar,
      height: Math.floor(Math.max(ROOM_LEAST / 2, need, free)),
    };
  }

  protected async refresh(): Promise<void> {
    const days = this.days();
    // the period's own answer, and not one older than the one on show
    const sent = this.latest.next();
    const mine = () => days === this.days() && this.latest.take(sent);
    this.inFlight++;
    this.loaded = true;
    try {
      const view = await this.api.graph(days);
      if (!mine()) return;
      this.view.set(view);
      this.error.set('');
      this.updatedAt.set(Date.now());
      this.lay();
    } catch (err) {
      if (mine()) this.error.set(errorText(err));
    } finally {
      this.inFlight--;
    }
  }

  // Refresh: the data now, and all laid out again, what was dragged too.
  protected again(): void {
    this.fresh++;
    const period = this.daysTyped().trim() !== this.days();
    this.apply();
    // a new period is read once the address has it
    if (!period) void this.refresh();
  }

  // The pattern or the days as typed apply a second after the last key.
  protected typed(value: string): void {
    this.pattern.set(value);
    this.later();
  }

  protected typedDays(value: string): void {
    this.daysTyped.set(value);
    this.later();
  }

  private later(): void {
    clearTimeout(this.typing);
    this.typing = setTimeout(() => this.apply(), FILTER_DELAY_MS);
  }

  // What was typed goes into the address, which sets it (and keeps it for
  // Back).
  protected apply(): void {
    clearTimeout(this.typing);
    const match = this.pattern().trim();
    const days = this.daysTyped().trim();
    if (match === this.match() && days === this.days()) return;
    this.go({ match: match || null, days: days || null });
  }

  protected setUnregistered(on: boolean): void {
    this.go({ unregistered: on ? 1 : null });
  }

  protected setSize(value: string): void {
    const size = sizeOf(value);
    this.go({ size: size === 'all' ? null : size });
  }

  private go(queryParams: Record<string, string | number | null>): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
    });
  }

  // A group's colour: one of ten by its place among the groups; the owner
  // has the logo's.
  private groupColor(group: string): string {
    if (group === 'owner') return 'var(--tint)';
    return `var(--g${Math.max(0, this.groups().indexOf(group)) % 10})`;
  }

  private period(): string {
    const d = this.view()?.days;
    return !d
      ? 'in total'
      : d === 1
        ? 'in the last day'
        : `in the last ${d} days`;
  }

  // What a circle's tooltip says, a line each: its name, what it is when
  // that is not a registered agent, what it sent and received, its spend.
  private nodeTip(n: Node): Part[][] {
    const e = n.end;
    const usd = spent(n);
    const cost = this.size() === 'cost';
    const what =
      e.kind === 'owner'
        ? 'you'
        : e.kind === 'remote'
          ? 'an agent of a linked server'
          : !e.registered
            ? 'not registered now'
            : null;
    return [
      nameParts(e),
      ...(what ? [[dim(what)]] : []),
      [
        dim('sent '),
        lit(String(n.sent)),
        dim(', received '),
        lit(String(n.received)),
      ],
      ...(usd !== null
        ? [[dim('spent '), lit(costText(usd)), dim(` ${this.period()}`)]]
        : !cost
          ? []
          : e.kind === 'owner'
            ? [[dim('no spend is counted for you')]]
            : e.kind === 'remote'
              ? [[dim('its spend is counted on its server')]]
              : // an agent without a spend of its own is a job's run
                [[dim("a job's run: its spend counts for who paid for it")]]),
    ];
  }

  // How a circle looks: solid for a registered agent, the owner and a
  // linked server's agent; dashed and empty for an ID that is gone. With
  // Size Cost empty means that no spend is counted, and a gone one is pale.
  private nodePart(n: Node, r: number): NodePart {
    const e = n.end;
    const color = this.groupColor(groupOf(e.id));
    const cost = this.size() === 'cost';
    const usd = spent(n);
    const gone = e.kind === 'agent' && !e.registered;
    const hollow = cost && usd === null;
    const solid = !gone && !hollow;
    return {
      id: e.id,
      square: e.kind === 'remote',
      r,
      fill: solid || (cost && gone) ? color : 'var(--panel)',
      stroke: solid ? 'var(--panel)' : color,
      strokeWidth: solid ? 1.5 : 2,
      dash: !gone ? null : cost ? '4 3' : '3 2',
      fillOpacity: cost && gone ? 0.3 : null,
      gone,
      hollow,
      lines: [short(e.id), ...(cost && usd !== null ? [costText(usd)] : [])],
      tip: this.nodeTip(n),
    };
  }

  /*
   * Lays the picture out. Under the same controls (a refresh) every circle
   * keeps its place, and the forces run again only when an end or a line
   * came or went; a change of a control, and Refresh, start anew, so that
   * the same data under the same controls gives the same picture.
   */
  private lay(): void {
    const view = this.view();
    const picture = this.picture();
    if (!view || !picture || !picture.nodes.length) {
      this.sim = null;
      this.laidFor = '';
      this.drawn.set(null);
      this.focus.set(null);
      this.lit.set(null);
      this.ungrip();
      // the drawing is gone, and with it the pointer's up of a drag of it
      this.panUp();
      this.zoom.set({ k: 1, x: 0, y: 0 });
      return;
    }
    const size = this.size();
    const top = topSpend(picture.nodes);
    this.nodeParts = new Map(
      picture.nodes.map((n) => [
        n.end.id,
        this.nodePart(n, radius(size, n, top)),
      ]),
    );
    // the thin lines first: a thick one lies over them
    const lines = [...picture.lines].sort((x, y) => x.n - y.n);
    this.lineParts = lines.map((l, i) => {
      const from = this.groupColor(groupOf(l.a));
      const to = this.groupColor(groupOf(l.b));
      const grad = from === to ? null : { id: `graph-line-${i}`, from, to };
      const width = lineWidth(l.n);
      return {
        key: `${l.a} ${l.b}`,
        a: l.a,
        b: l.b,
        width,
        // a thin line is hard to point at: a wide one nobody sees takes
        // the pointer
        hit: Math.max(10, width),
        stroke: grad ? `url(#${grad.id})` : from,
        grad,
        tip: [
          [lit(l.a), dim(' → '), lit(l.b), dim(': '), lit(String(l.ab))],
          [lit(l.b), dim(' → '), lit(l.a), dim(': '), lit(String(l.ba))],
        ],
      };
    });
    const dots: Dot[] = picture.nodes.map((n) => {
      const part = this.nodeParts.get(n.end.id)!;
      return {
        id: n.end.id,
        group: groupOf(n.end.id),
        r: part.r,
        lines: part.lines,
      };
    });
    const ties: Tie[] = lines.map((l) => ({ a: l.a, b: l.b, n: l.n }));
    const controls = JSON.stringify([
      view.days,
      this.match(),
      this.unregistered(),
      size,
      this.fresh,
    ]);
    const made = JSON.stringify([dots, ties]);
    // under the same controls and in the same window the drawing keeps
    // the room it was laid out in, whoever came or went
    const same =
      !!this.sim &&
      controls === this.laidFor &&
      sameWindow(windowSize(), this.laidAt);
    // nothing to place anew: what moves goes on moving
    if (!same || made !== this.made) {
      if (!same) {
        this.laidIn = this.room(dots.length);
        this.laidAt = windowSize();
        // all of the new drawing shows, and no drag of the old one goes on
        this.zoom.set({ k: 1, x: 0, y: 0 });
        this.panUp();
      }
      this.sim = web(
        dots,
        ties,
        same ? keep(this.sim!) : undefined,
        this.laidIn,
      );
      this.laidFor = controls;
      this.made = made;
      this.ungrip();
      // no frames between where the browser asks for less motion
      if (busy(this.sim) && this.sim.target === 0 && this.still())
        settle(this.sim);
    }
    this.paint();
    if (busy(this.sim!)) this.run();
  }

  /*
   * The circle that is dragged left the picture (its agent unregistered,
   * and a refresh came): no pointerup comes for a circle that is gone, so
   * its drag ends here. Else no tooltip showed any more, and the web
   * stayed as warm as a drag keeps it, a frame after a frame (the review
   * of 1.4.0).
   */
  private ungrip(): void {
    const grip = this.grip;
    if (!grip || this.sim?.bodies.some((b) => b.id === grip.id)) return;
    this.grip = null;
    this.held.set(null);
    this.focus.set(null);
    if (this.sim) drop(this.sim);
  }

  // Whether to come to rest at once: the browser asks for less motion, or
  // cannot say.
  private still(): boolean {
    return (
      typeof matchMedia !== 'function' ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  // What is drawn: the parts where the layout has them now.
  private paint(): void {
    const sim = this.sim;
    if (!sim) return;
    const f = (x: number) => x.toFixed(1);
    const at = new Map(sim.bodies.map((b) => [b.id, b]));
    this.drawn.set({
      width: sim.width,
      height: sim.height,
      settled: !busy(sim),
      nodes: sim.bodies.map((b) => ({
        ...this.nodeParts.get(b.id)!,
        x: b.x,
        y: b.y,
        at: `translate(${f(b.x)} ${f(b.y)})`,
        pin: b.pin,
      })),
      lines: this.lineParts.map((l) => {
        const a = at.get(l.a)!;
        const b = at.get(l.b)!;
        const [x1, y1, x2, y2] = [f(a.x), f(a.y), f(b.x), f(b.y)];
        return { ...l, d: `M${x1},${y1} L${x2},${y2}`, x1, y1, x2, y2 };
      }),
    });
  }

  // It moves until it has cooled: a frame at a time, as many steps each
  // as the time that went by asks for.
  private run(): void {
    if (this.unframe) return;
    this.last = null;
    this.next();
  }

  private next(): void {
    const step = (now: number) => {
      this.unframe = null;
      const sim = this.sim;
      if (!sim) return;
      // the first frame owes one step
      const ms = this.last === null ? SETTLE_MS / TICKS : now - this.last;
      this.last = now;
      const moving = advance(sim, Math.max(0, ms));
      this.paint();
      if (moving) this.next();
    };
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(step);
      this.unframe = () => cancelAnimationFrame(frame);
    } else {
      // no frames to ask for: a timer at their pace
      const timer = setTimeout(() => step(Date.now()), 16);
      this.unframe = () => clearTimeout(timer);
    }
  }

  private stop(): void {
    this.unframe?.();
    this.unframe = null;
  }

  // How many of the drawing's units a pixel of the page is, as it shows.
  private unit(): number {
    const box = this.svg()?.nativeElement.getBoundingClientRect();
    const sim = this.sim;
    // a drawing with no size on the page counts one to one
    const k = box && sim && box.width > 0 ? sim.width / box.width : 1;
    return k / this.zoom().k;
  }

  // Where the pointer is in the drawing's own measure.
  private where(event: MouseEvent): [number, number] {
    const box = this.svg()?.nativeElement.getBoundingClientRect();
    const k = this.unit();
    const z = this.zoom();
    return [
      z.x + (event.clientX - (box?.left ?? 0)) * k,
      z.y + (event.clientY - (box?.top ?? 0)) * k,
    ];
  }

  /*
   * The wheel over the drawing goes nearer or farther, around the pointer.
   * The page keeps its scrolling where it needs it (the review of 1.4.1:
   * the drawing is as wide as the page): with all of the drawing showing,
   * a wheel that asks for farther scrolls the page, and so does one that
   * asks for nearer while the page is scrolled down, so it comes back up
   * first, and what the wheel sends within 400 ms after that is the page's
   * too. With Ctrl or the command key the wheel is the drawing's wherever
   * the page is. A pinch on a trackpad comes as a wheel with Ctrl and
   * small steps: it counts tenfold, and never zooms the page.
   */
  protected wheel(event: WheelEvent): void {
    const d = this.drawn();
    if (!d || !event.deltaY) return;
    const z = this.zoom();
    const held = event.ctrlKey || event.metaKey;
    if (!held && z.k <= 1) {
      if (event.deltaY > 0) return;
      // nearer while the page is scrolled down is the page's, and so is
      // what comes right after: a flick's momentum runs on at the page's
      // top, and must not turn into a zoom
      const scrolled = typeof window !== 'undefined' && window.scrollY > 0;
      const now = Date.now();
      if (scrolled || now - this.pageWheel < WHEEL_RUN_MS) {
        this.pageWheel = now;
        return;
      }
    }
    event.preventDefault();
    const [x, y] = this.where(event);
    // a pinch comes in small steps of pixels; a mouse's notch with Ctrl
    // held is a notch
    const pinch =
      event.ctrlKey && event.deltaMode === 0 && Math.abs(event.deltaY) < 50;
    const delta = event.deltaY * (pinch ? 10 : 1);
    // a line of a mouse's wheel is a notch; a trackpad sends pixels
    const notches = event.deltaMode === 1 ? delta / 3 : delta / 100;
    const by = ZOOM_STEP ** -Math.max(-3, Math.min(3, notches));
    this.zoom.set(zoomAt(z, z.k * by, x, y, d.width, d.height));
  }

  protected resetZoom(): void {
    this.zoom.set({ k: 1, x: 0, y: 0 });
  }

  // A drag of the ground moves what shows of a drawing that is zoomed.
  protected panDown(event: PointerEvent): void {
    if (event.button || !this.zoomed()) return;
    // a circle's drag is its own
    if ((event.target as Element | null)?.closest?.('.node')) return;
    this.pan = { x: event.clientX, y: event.clientY, from: this.zoom() };
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // no such pointer: the drag ends at its up
    }
  }

  protected panMove(event: PointerEvent): void {
    const pan = this.pan;
    const d = this.drawn();
    if (!pan || !d) return;
    const k = this.unit();
    const dx = (event.clientX - pan.x) * k;
    const dy = (event.clientY - pan.y) * k;
    // less than 4 pixels of the page is no drag
    if (
      !this.panning() &&
      Math.hypot(event.clientX - pan.x, event.clientY - pan.y) < 4
    )
      return;
    this.panning.set(true);
    this.lit.set(null);
    this.zoom.set(
      within(
        { k: pan.from.k, x: pan.from.x - dx, y: pan.from.y - dy },
        d.width,
        d.height,
      ),
    );
  }

  protected panUp(): void {
    this.pan = null;
    this.panning.set(false);
  }

  protected enter(id: string): void {
    if (this.grip) return;
    this.shut.set(false);
    this.focus.set(id);
  }

  protected leave(): void {
    // what is held stays lit until it is let go
    if (this.grip) return;
    this.focus.set(null);
  }

  protected overLine(key: string, event: MouseEvent): void {
    if (this.grip) return;
    this.pointer.set(this.where(event));
    // a line pointed at anew shows its tooltip again
    if (this.lit() !== key) this.shut.set(false);
    this.lit.set(key);
  }

  // Esc closes the tooltip that shows.
  protected shutTip(): void {
    if (this.tip()) this.shut.set(true);
  }

  protected offLine(): void {
    this.lit.set(null);
  }

  /*
   * A circle can be dragged: it goes with the pointer and stays where it
   * is dropped, and the others give way. A touch that moves less than 4
   * is no drag.
   */
  protected down(event: PointerEvent, id: string): void {
    const body = this.sim?.bodies.find((b) => b.id === id);
    if (event.button || !body) return;
    const [x, y] = this.where(event);
    this.grip = { id, dx: body.x - x, dy: body.y - y, x, y, moved: false };
    this.focus.set(id);
    // the pointer stays the circle's own, also outside the drawing
    try {
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
    } catch {
      // no such pointer (it was let go already): the drag ends at its up
    }
  }

  protected move(event: PointerEvent, id: string): void {
    const grip = this.grip;
    if (grip?.id !== id || !this.sim) return;
    const [x, y] = this.where(event);
    // less than 4 pixels of the page, however near it is zoomed
    if (!grip.moved && Math.hypot(x - grip.x, y - grip.y) / this.unit() < 4)
      return;
    grip.moved = true;
    this.held.set(id);
    drag(this.sim, id, x + grip.dx, y + grip.dy);
    this.run();
  }

  protected up(id: string): void {
    const grip = this.grip;
    if (grip?.id !== id) return;
    this.grip = null;
    this.held.set(null);
    if (!grip.moved) {
      // a click, no drag: its tooltip closes
      this.shut.set(true);
      return;
    }
    if (!this.sim) return;
    drop(this.sim);
    this.run();
  }

  // A double click lets a circle that was dropped go again.
  protected letGo(id: string): void {
    const body = this.sim?.bodies.find((b) => b.id === id);
    if (!this.sim || !body?.pin) return;
    release(this.sim, id);
    this.run();
  }
}
