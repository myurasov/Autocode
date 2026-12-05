/*
 * The Graph tab's layout (1.4.0; the owner, 2026-12-05, of five mockups:
 * "use 4th variant - gravity"): a web laid out by forces, with the numbers
 * of the mockup he chose. Two agents that wrote to each other are joined by
 * a spring, the shorter and the stronger the more they wrote; all agents
 * push each other apart; a weak pull to the middle holds the ones with
 * nobody near. Circles and names are kept off each other and inside the
 * drawing. Nothing in it is random, and it reads no clock: the same agents
 * and messages give the same picture each time, and the time that went by
 * is handed in. No Angular and no page here: plain data and functions over
 * it, so that the page only draws what this places.
 */

// The drawing's own measure: 980 wide, and the higher the more agents it
// holds. The page hands in the room it has (the owner, 2026-12-05: "taking
// 100% content width available"); without one it is this.
export const WIDTH = 980;
// It cools in this many steps, which take a second and a half.
export const TICKS = 300;
export const SETTLE_MS = 1500;
/*
 * The most steps one frame runs (the review of 1.4.0). A step compares
 * every pair of circles, and a frame that took long asks for more steps
 * in the next one: with several hundred ends each frame was slower than
 * the last, up to all the steps in one, and the tab froze. A frame at its
 * pace asks for 3 or 4.
 */
export const FRAME_STEPS = 8;

// A character of a name is this wide and a line of it this high (12 px,
// monospace); circles and names keep this far from each other.
const CH = 7.3;
const LH = 14;
const PAD = 3;
// The push between two agents, how much nearer sideways counts (names are
// wide), the pull to the middle, and how fast the whole web is centered.
const PUSH = 650;
const SIDE = 0.6;
const PULL = 0.1;
const MID = 0.1;
// The drawing's edge.
const EDGE = 6;
// How much more than its room's width a web is stretched sideways.
const WIDER = 1.25;
// A step is done with: what is left of the heat.
const COLD = 0.001;
// How warm the web is kept while a circle is dragged, at least how warm
// a drag makes it, and how warm a circle that is let go makes it.
const DRAGGED = 0.3;
const DRAG_LEAST = 0.1;
const LET_GO = 0.3;
/*
 * How warm a web starts whose ends or lines changed under kept places (a
 * refresh). It does not rest where the forces balance: it cools before
 * that, so any new heat moves it on. This much brings a new end to its
 * place and moves the others a few names' heights at most.
 */
const CHANGED = 0.1;

// An agent to place: its circle's radius, and what stands under it (its
// name first).
export interface Dot {
  id: string;
  // the first part of its ID: a group starts at its own side
  group: string;
  r: number;
  lines: readonly string[];
}

// Two agents that wrote to each other, whichever way, and how much.
export interface Tie {
  a: string;
  b: string;
  n: number;
}

// Where an agent lies, and whether it is held where it was dropped.
export interface Spot {
  x: number;
  y: number;
  pin: boolean;
}

// The places of a web, to lay the next one out from (a refresh): its ends
// and lines as one text, each end's spot, and how warm it was.
export interface Kept {
  shape: string;
  spots: Record<string, Spot>;
  alpha: number;
  target: number;
}

export interface Body extends Spot {
  id: string;
  r: number;
  // half the width of its name, and the name's height
  lw: number;
  lh: number;
  vx: number;
  vy: number;
  // how many springs it has
  deg: number;
}

export interface Spring {
  a: Body;
  b: Body;
  n: number;
  len: number;
  k: number;
  // how much of the pull moves b: the one with fewer springs moves more
  bias: number;
}

// The room a drawing has on its page.
export interface Room {
  width: number;
  height: number;
}

export interface Web {
  width: number;
  height: number;
  // how many times wider and higher its room is than the drawing's own
  // measure: the forces count their distances in that measure (1 and 1
  // without a room)
  sx: number;
  sy: number;
  bodies: Body[];
  springs: Spring[];
  // the heat, and what it goes to (above 0 while a circle is dragged)
  alpha: number;
  target: number;
  // the steps the time that went by still asks for
  owed: number;
  shape: string;
}

// The drawing's height for so many agents: room for 8 at least, and no
// more than 60 need.
export function height(count: number): number {
  return 440 + 14 * Math.max(8, Math.min(60, count));
}

const key = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);

/*
 * A web of agents and their ties. Without kept places it starts around the
 * middle, each group at its own side, and hot. With them (a refresh) every
 * agent that has one starts there, held if it was; when the ends and lines
 * are the same it goes on as it was (still, when it had come to rest), and
 * when one came or went it starts warm.
 */
export function web(
  dots: readonly Dot[],
  ties: readonly Tie[],
  kept?: Kept,
  room?: Room,
): Web {
  const width = room?.width ?? WIDTH;
  const high = room?.height ?? height(dots.length);
  const mx = width / 2;
  const my = high / 2;
  /*
   * A room of another size than the drawing's own measure: the web is the
   * one of that measure, stretched to the room, so it takes as much of a
   * wide page as of a narrow one. The springs, the push and the pull count
   * their distances in the own measure (a step sideways in a room twice as
   * wide counts half), which is the same as laying it out there and then
   * stretching it; the circles and names stay as large as they are, and
   * are kept off each other and inside the room in the room's measure.
   * Sideways it is stretched a quarter more: the web of the own measure
   * leaves about a fifth of its width free, which a wide page should not.
   */
  const sx = (width / WIDTH) * (room ? WIDER : 1);
  const sy = high / height(dots.length);
  const groups = [...new Set(dots.map((d) => d.group))];
  const bodies = dots.map((d, i): Body => {
    const ga = (groups.indexOf(d.group) / groups.length) * 2 * Math.PI;
    const ja = i * 2.399963;
    const spot = kept?.spots[d.id];
    return {
      id: d.id,
      r: d.r,
      lw: (Math.max(0, ...d.lines.map((s) => s.length)) * CH) / 2 + 2,
      lh: d.lines.length * LH,
      x: spot?.x ?? mx + (230 * Math.cos(ga) + 60 * Math.cos(ja)) * sx,
      y: spot?.y ?? my + (230 * Math.sin(ga) + 60 * Math.sin(ja)) * sy,
      pin: spot?.pin ?? false,
      vx: 0,
      vy: 0,
      deg: 0,
    };
  });
  const at = new Map(bodies.map((b) => [b.id, b]));

  // one spring for two agents, the weakest first
  const pairs = new Map<string, Spring>();
  for (const t of ties) {
    const a = at.get(t.a < t.b ? t.a : t.b);
    const b = at.get(t.a < t.b ? t.b : t.a);
    if (!a || !b || a === b) continue;
    const k = key(a.id, b.id);
    const s = pairs.get(k);
    if (s) s.n += t.n;
    else pairs.set(k, { a, b, n: t.n, len: 0, k: 0, bias: 0.5 });
  }
  const springs = [...pairs.values()].sort((s, t) => s.n - t.n);
  const most = Math.max(1, ...springs.map((s) => s.n));
  for (const s of springs) {
    s.a.deg++;
    s.b.deg++;
  }
  for (const s of springs) {
    const t = Math.log(1 + s.n) / Math.log(1 + most);
    s.len = s.a.r + s.b.r + 150 - 100 * t;
    // an agent with many springs is pulled less by each, and moves less
    s.k = (0.3 + 0.7 * t) / Math.min(s.a.deg, s.b.deg);
    s.bias = s.a.deg / (s.a.deg + s.b.deg);
  }

  const shape = JSON.stringify([
    bodies.map((b) => b.id).sort(),
    [...pairs.keys()].sort(),
  ]);
  const w: Web = {
    width,
    height: high,
    sx,
    sy,
    bodies,
    springs,
    alpha: 1,
    target: 0,
    owed: 0,
    shape,
  };
  if (kept) {
    // as warm as it was (it may still have been moving, or dragged), and
    // warm again when an end or a line came or went
    w.target = kept.target;
    w.alpha = kept.shape === shape ? kept.alpha : Math.max(kept.alpha, CHANGED);
    // as it lay; a circle that grew still makes itself room
    if (!busy(w)) rest(w);
  }
  return w;
}

// The places of a web, for the next one.
export function keep(w: Web): Kept {
  const spots: Record<string, Spot> = {};
  for (const b of w.bodies) spots[b.id] = { x: b.x, y: b.y, pin: b.pin };
  return { shape: w.shape, spots, alpha: w.alpha, target: w.target };
}

// Inside the drawing, the name too.
function hold(w: Web, p: Body): void {
  const half = Math.max(p.r, p.lw);
  const x = Math.max(EDGE + half, Math.min(w.width - EDGE - half, p.x));
  const y = Math.max(
    EDGE + p.r,
    Math.min(w.height - EDGE - p.r - 2 - p.lh, p.y),
  );
  if (x !== p.x) p.vx = 0;
  if (y !== p.y) p.vy = 0;
  p.x = x;
  p.y = y;
}

// b away from a; one that is held where it was dropped stays.
function push(a: Body, b: Body, x: number, y: number): void {
  const wa = a.pin ? 0 : b.pin ? 1 : 0.5;
  const wb = b.pin ? 0 : a.pin ? 1 : 0.5;
  a.x -= x * wa;
  a.y -= y * wa;
  b.x += x * wb;
  b.y += y * wb;
}

// left, right, top, bottom
type Box = [number, number, number, number];

// The room an agent takes: its circle (here the square around it) and the
// box of its name.
function room(p: Body): [Box, Box] {
  return [
    [p.x - p.r, p.x + p.r, p.y - p.r, p.y + p.r],
    [p.x - p.lw, p.x + p.lw, p.y + p.r + 2, p.y + p.r + 2 + p.lh],
  ];
}

const near = (s: Box, t: Box) =>
  s[0] < t[1] + PAD &&
  t[0] < s[1] + PAD &&
  s[2] < t[3] + PAD &&
  t[2] < s[3] + PAD;

// Whether a circle reaches into a box.
function dotOn(c: Body, box: Box): boolean {
  const dx = Math.max(box[0], Math.min(box[1], c.x)) - c.x;
  const dy = Math.max(box[2], Math.min(box[3], c.y)) - c.y;
  return dx * dx + dy * dy < (c.r + PAD) ** 2;
}

/*
 * A name on a name, or under the other's circle: b goes right, left, down
 * or up, whichever is the shortest way that clears the whole of a, circle
 * and name. One way for the two of them: each part pushed on its own can
 * ask for opposite ways, and then they never part.
 */
function names(a: Body, b: Body): number {
  const A = room(a);
  const B = room(b);
  if (!near(A[1], B[1]) && !dotOn(a, B[1]) && !dotOn(b, A[1])) return 0;
  let right = 0;
  let left = 0;
  let down = 0;
  let up = 0;
  for (let i = 0; i < 2; i++)
    for (let j = i ? 0 : 1; j < 2; j++) {
      const s = A[i]!;
      const t = B[j]!;
      if (s[2] < t[3] + PAD && t[2] < s[3] + PAD) {
        right = Math.max(right, s[1] + PAD - t[0]);
        left = Math.max(left, t[1] + PAD - s[0]);
      }
      if (s[0] < t[1] + PAD && t[0] < s[1] + PAD) {
        down = Math.max(down, s[3] + PAD - t[2]);
        up = Math.max(up, t[3] + PAD - s[2]);
      }
    }
  // the two circles are round: they may pass each other's corners
  const need = a.r + b.r + 2 * PAD;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dy) < need) {
    const wide = Math.sqrt(need * need - dy * dy);
    right = Math.max(right, wide - dx);
    left = Math.max(left, wide + dx);
  }
  if (Math.abs(dx) < need) {
    const high = Math.sqrt(need * need - dx * dx);
    down = Math.max(down, high - dy);
    up = Math.max(up, high + dy);
  }
  const least = Math.min(right, left, down, up);
  if (least === down) push(a, b, 0, down);
  else if (least === up) push(a, b, 0, -up);
  else if (least === right) push(a, b, right, 0);
  else push(a, b, -left, 0);
  return 1;
}

// One pass that parts what lies on each other; how many pairs it found.
function apart(w: Web): number {
  const P = w.bodies;
  let hit = 0;
  for (let i = 0; i < P.length; i++)
    for (let j = i + 1; j < P.length; j++) {
      const a = P[i]!;
      const b = P[j]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const need = a.r + b.r + 2 * PAD;
      if (d < 0.01) {
        push(a, b, 0, need);
        hit++;
      } else if (d < need) {
        push(a, b, (dx / d) * (need - d), (dy / d) * (need - d));
        hit++;
      }
      hit += names(a, b);
    }
  for (const p of P) hold(w, p);
  return hit;
}

// Whether it still moves: it is warm, or a circle is being dragged.
export function busy(w: Web): boolean {
  return w.alpha >= COLD || w.target > 0;
}

// One step: springs, the push between all, the pull to the middle; it
// cools as it goes, so it comes to rest.
export function tick(w: Web): void {
  const P = w.bodies;
  const mx = w.width / 2;
  const my = w.height / 2;
  w.alpha += (w.target - w.alpha) * (1 - COLD ** (1 / TICKS));
  const alpha = w.alpha;
  for (const s of w.springs) {
    const dx = s.b.x + s.b.vx - s.a.x - s.a.vx || 0.01;
    const dy = s.b.y + s.b.vy - s.a.y - s.a.vy || 0.01;
    // how far apart in the drawing's own measure
    const d = Math.sqrt((dx / w.sx) ** 2 + (dy / w.sy) ** 2);
    const f = ((d - s.len) / d) * alpha * s.k;
    s.b.vx -= dx * f * s.bias;
    s.b.vy -= dy * f * s.bias;
    s.a.vx += dx * f * (1 - s.bias);
    s.a.vy += dy * f * (1 - s.bias);
  }
  for (let i = 0; i < P.length; i++)
    for (let j = i + 1; j < P.length; j++) {
      const a = P[i]!;
      const b = P[j]!;
      // names are wide: sideways counts as nearer, so it pushes harder
      const ex = (a.x - b.x) * SIDE || 0.01;
      const ey = a.y - b.y || 0.01;
      const f =
        (PUSH * alpha) / Math.max(400, (ex / w.sx) ** 2 + (ey / w.sy) ** 2);
      a.vx += ex * f;
      a.vy += ey * f;
      b.vx -= ex * f;
      b.vy -= ey * f;
    }
  for (const p of P) {
    if (p.pin) {
      p.vx = 0;
      p.vy = 0;
      continue;
    }
    p.vx = (p.vx + (mx - p.x) * PULL * alpha) * 0.6;
    p.vy = (p.vy + (my - p.y) * PULL * alpha) * 0.6;
    p.x += p.vx;
    p.y += p.vy;
  }
  // the whole web to the middle of the drawing, unless one is held
  if (P.length && !P.some((p) => p.pin)) {
    let x0 = w.width;
    let x1 = 0;
    let y0 = w.height;
    let y1 = 0;
    for (const p of P) {
      const half = Math.max(p.r, p.lw);
      x0 = Math.min(x0, p.x - half);
      x1 = Math.max(x1, p.x + half);
      y0 = Math.min(y0, p.y - p.r);
      y1 = Math.max(y1, p.y + p.r + 2 + p.lh);
    }
    const sx = (mx - (x0 + x1) / 2) * MID;
    const sy = (my - (y0 + y1) / 2) * MID;
    for (const p of P) {
      p.x += sx;
      p.y += sy;
    }
  }
  apart(w);
  apart(w);
}

// It has cooled: what still lies on each other parts, and it stays.
export function rest(w: Web): void {
  for (let i = 0; i < 200 && apart(w); i++);
  w.alpha = 0;
  w.owed = 0;
}

// To rest at once, with no frames between (reduced motion).
export function settle(w: Web): void {
  while (busy(w)) tick(w);
  rest(w);
}

/*
 * The steps that so much time asks for: 300 of them take a second and a
 * half, however many frames that was, and a long gap between two frames
 * asks for no more than all of them. One call runs FRAME_STEPS of them at
 * most and leaves the rest owed to the next: the picture then rests
 * later, in the same places. Whether it still moves afterwards.
 */
export function advance(w: Web, ms: number): boolean {
  if (!busy(w)) return false;
  w.owed = Math.min(TICKS, w.owed + (ms * TICKS) / SETTLE_MS);
  for (let n = 0; n < FRAME_STEPS && w.owed >= 1 && busy(w); n++, w.owed--)
    tick(w);
  if (busy(w)) return true;
  rest(w);
  return false;
}

/*
 * A circle goes with the pointer: it is held from now on, inside the
 * drawing, and the web stays warm for as long as it is dragged, so the
 * others give way.
 */
export function drag(w: Web, id: string, x: number, y: number): void {
  const p = w.bodies.find((b) => b.id === id);
  if (!p) return;
  p.pin = true;
  p.x = x;
  p.y = y;
  hold(w, p);
  w.target = DRAGGED;
  w.alpha = Math.max(w.alpha, DRAG_LEAST);
}

// It is dropped: the web cools to rest, and the circle stays.
export function drop(w: Web): void {
  w.target = 0;
}

// A double click lets a held circle go: the forces take it again.
export function release(w: Web, id: string): void {
  const p = w.bodies.find((b) => b.id === id);
  if (!p) return;
  p.pin = false;
  w.target = 0;
  w.alpha = Math.max(w.alpha, LET_GO);
}
