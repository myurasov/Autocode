/*
 * Unit tests of the Graph tab's layout (1.4.0; the owner, 2026-12-05, of
 * five mockups: "use 4th variant - gravity"): the web laid out by forces,
 * as the mockup he chose did it. Guarded here: it comes to rest in about a
 * second and a half, and no frame runs more than 8 steps (the review of
 * 1.4.0); nothing leaves the drawing, a name neither; circles and names
 * are kept off each other; the same agents and messages give the same
 * picture (nothing is random); two that wrote a lot stand closer than two
 * that wrote once; a circle that is dragged stays where it is dropped and
 * the others give way, and a double click lets it go; a refresh keeps
 * every place and runs no forces unless an end or a line came or went.
 */

import {
  advance,
  type Body,
  busy,
  type Dot,
  drag,
  drop,
  height,
  keep,
  release,
  SETTLE_MS,
  settle,
  type Tie,
  tick,
  type Web,
  WIDTH,
  web,
} from './layout';

// A circle as the page sizes it by messages.
const radius = (n: number) => Math.min(17, 4 + 1.05 * Math.sqrt(n));

/*
 * Two teams that write a lot among themselves, a hub that writes to both
 * and to a dozen agents of a linked server with long names, the owner, and
 * three agents that wrote nothing.
 */
function sample(): { dots: Dot[]; ties: Tie[] } {
  const ties: Tie[] = [];
  const tie = (a: string, b: string, n: number) => ties.push({ a, b, n });
  const alpha = ['lead', 'bookkeeper', 'updater', 'taxes', 'solar', 'dev'];
  const beta = ['manager', 'worker-1', 'worker-2', 'worker-3'];
  alpha.forEach((x, i) =>
    alpha.slice(i + 1).forEach((y, j) => {
      if ((i + j) % 3 !== 2) tie(`alpha:${x}`, `alpha:${y}`, 3 + 7 * i + j);
    }),
  );
  beta.slice(1).forEach((x, i) => tie('beta:manager', `beta:${x}`, 4 + i));
  tie('core:engineer', 'alpha:lead', 40);
  tie('core:engineer', 'beta:manager', 25);
  tie('core:engineer', 'owner', 60);
  tie('alpha:lead', 'owner', 30);
  tie('beta:manager', 'owner', 2);
  for (let i = 0; i < 12; i++)
    tie(
      'core:engineer',
      `machine-b/remote:project-with-a-long-name-${i}`,
      1 + (i % 4),
    );
  const count = new Map<string, number>();
  for (const t of ties)
    for (const id of [t.a, t.b]) count.set(id, (count.get(id) ?? 0) + t.n);
  for (const id of ['idle:one', 'idle:two', 'alpha:new']) count.set(id, 0);
  const group = (id: string) =>
    id === 'owner' ? 'owner' : id.slice(id.indexOf('/') + 1).split(':')[0]!;
  const dots = [...count.keys()].sort().map((id) => ({
    id,
    group: group(id),
    r: radius(count.get(id)!),
    lines: [id.length > 28 ? `${id.slice(0, 27)}…` : id],
  }));
  return { dots, ties };
}

function settled(kept?: Parameters<typeof web>[2]): Web {
  const { dots, ties } = sample();
  const w = web(dots, ties, kept);
  settle(w);
  return w;
}

const places = (w: Web) => w.bodies.map((b) => [b.id, b.x, b.y]);
const at = (w: Web, id: string) => w.bodies.find((b) => b.id === id)!;

// A body's name: the box under its circle.
const name = (b: Body) => ({
  left: b.x - b.lw,
  right: b.x + b.lw,
  top: b.y + b.r + 2,
  bottom: b.y + b.r + 2 + b.lh,
});
type Box = ReturnType<typeof name>;
const boxesMeet = (s: Box, t: Box) =>
  s.left < t.right && t.left < s.right && s.top < t.bottom && t.top < s.bottom;
// Whether a circle reaches into a box.
const circleMeets = (c: Body, t: Box) => {
  const dx = Math.max(t.left, Math.min(t.right, c.x)) - c.x;
  const dy = Math.max(t.top, Math.min(t.bottom, c.y)) - c.y;
  return dx * dx + dy * dy < c.r * c.r;
};

// Every pair that lies on each other: circles, names, a circle on a name.
function overlaps(w: Web): string[] {
  const out: string[] = [];
  for (let i = 0; i < w.bodies.length; i++)
    for (let j = i + 1; j < w.bodies.length; j++) {
      const a = w.bodies[i]!;
      const b = w.bodies[j]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) < a.r + b.r)
        out.push(`circles ${a.id} ${b.id}`);
      if (boxesMeet(name(a), name(b))) out.push(`names ${a.id} ${b.id}`);
      if (circleMeets(a, name(b))) out.push(`circle ${a.id} on ${b.id}`);
      if (circleMeets(b, name(a))) out.push(`circle ${b.id} on ${a.id}`);
    }
  return out;
}

describe('the Graph layout', () => {
  it('the drawing is 980 wide and the higher the more agents it holds', () => {
    expect(WIDTH).toBe(980);
    // room for at least 8, and no higher than 60 need
    expect(height(1)).toBe(440 + 14 * 8);
    expect(height(35)).toBe(440 + 14 * 35);
    expect(height(200)).toBe(440 + 14 * 60);
    const { dots, ties } = sample();
    const w = web(dots, ties);
    expect([w.width, w.height]).toEqual([980, height(dots.length)]);
    expect(w.bodies.map((b) => b.id)).toEqual(dots.map((d) => d.id));
    // one spring for two agents
    expect(w.springs.length).toBe(ties.length);
  });

  it('comes to rest in about a second and a half, as the frames go by', () => {
    const { dots, ties } = sample();
    const w = web(dots, ties);
    expect(busy(w)).toBe(true);
    const before = places(w);
    // a frame every 16 ms
    let ms = 0;
    while (advance(w, 16) && ms < 10_000) ms += 16;
    expect(busy(w)).toBe(false);
    expect(ms).toBeGreaterThan(SETTLE_MS - 100);
    expect(ms).toBeLessThanOrEqual(SETTLE_MS + 100);
    expect(places(w)).not.toEqual(before);
    // at rest it stays: more time moves nothing
    const rested = places(w);
    for (let i = 0; i < 50; i++) advance(w, 16);
    expect(places(w)).toEqual(rested);
  });

  /*
   * The review of 1.4.0: a slow frame asked for more steps in the next
   * one, up to all 300, and a step compares every pair of circles. With
   * several hundred ends each frame so took longer than the last, and the
   * tab froze. A frame now runs 8 steps at most, however much time went
   * by: the page stays alive, and the picture rests later, where it did.
   */
  it('a frame runs 8 steps at most, however long the last one took; the picture rests later, in the same places', () => {
    const { dots, ties } = sample();
    const slow = web(dots, ties);
    const byHand = web(dots, ties);
    const steps = (n: number) => {
      for (let i = 0; i < n; i++) tick(byHand);
    };
    // a minute went by (a tab that was in the back): 8 steps, not all
    expect(advance(slow, 60_000)).toBe(true);
    steps(8);
    expect(places(slow)).toEqual(places(byHand));
    // frames that each took half a second: 8 more each
    for (let i = 0; i < 3; i++) {
      expect(advance(slow, 500)).toBe(true);
      steps(8);
      expect(places(slow)).toEqual(places(byHand));
    }
    // a frame at its own pace runs what its time asks for: 16 ms, 3 steps
    const paced = web(dots, ties);
    const three = web(dots, ties);
    advance(paced, 16);
    for (let i = 0; i < 3; i++) tick(three);
    expect(places(paced)).toEqual(places(three));
    // what is owed runs in the frames that follow: all 300 steps take 38
    // frames, and it rests where it rests without any frames
    let frames = 4;
    for (let moving = true; moving && frames < 1000; frames++)
      moving = advance(slow, 500);
    expect(busy(slow)).toBe(false);
    expect(frames).toBe(38);
    expect(places(slow)).toEqual(places(settled()));
    // at rest it stays
    expect(advance(slow, 60_000)).toBe(false);
    expect(places(slow)).toEqual(places(settled()));
  });

  it('nothing leaves the drawing: a circle and its name stay inside', () => {
    const w = settled();
    for (const b of w.bodies) {
      const half = Math.max(b.r, b.lw);
      expect(b.x - half, b.id).toBeGreaterThanOrEqual(6);
      expect(b.x + half, b.id).toBeLessThanOrEqual(w.width - 6);
      expect(b.y - b.r, b.id).toBeGreaterThanOrEqual(6);
      expect(b.y + b.r + 2 + b.lh, b.id).toBeLessThanOrEqual(w.height - 6);
    }
    // a name is as wide as its longest line, and a line high for each
    const long = at(w, 'machine-b/remote:project-with-a-long-name-3');
    expect(long.lw).toBeCloseTo((28 * 7.3) / 2 + 2, 5);
    expect(long.lh).toBe(14);
  });

  it('circles and names are kept off each other', () => {
    expect(overlaps(settled())).toEqual([]);
  });

  it('the same agents and messages give the same picture: nothing is random', () => {
    expect(places(settled())).toEqual(places(settled()));
    // the frames' pace does not change where it comes to rest
    const { dots, ties } = sample();
    const paced = web(dots, ties);
    while (advance(paced, 7));
    expect(places(paced)).toEqual(places(settled()));
  });

  it('two that wrote a lot stand closer than two that wrote once', () => {
    const dot = (id: string): Dot => ({
      id,
      group: 'team',
      r: 6,
      lines: [id],
    });
    const w = web(['team:a', 'team:b', 'team:c'].map(dot), [
      { a: 'team:a', b: 'team:b', n: 200 },
      { a: 'team:a', b: 'team:c', n: 1 },
    ]);
    settle(w);
    const far = (x: string, y: string) =>
      Math.hypot(at(w, x).x - at(w, y).x, at(w, x).y - at(w, y).y);
    expect(far('team:a', 'team:b')).toBeLessThan(far('team:a', 'team:c'));
  });

  it('an agent that wrote nothing stands alone, inside the drawing', () => {
    const w = settled();
    const lone = at(w, 'idle:one');
    expect(w.springs.some((s) => s.a === lone || s.b === lone)).toBe(false);
    expect(lone.x).toBeGreaterThan(0);
    expect(lone.x).toBeLessThan(w.width);
    // one end alone: in the middle
    const one = web([{ id: 'team:a', group: 'team', r: 6, lines: ['a'] }], []);
    settle(one);
    expect(one.bodies[0]!.x).toBeCloseTo(one.width / 2, 0);
  });

  it('a dragged circle stays where it is dropped, and the others give way', () => {
    const w = settled();
    const hub = at(w, 'core:engineer');
    const lead = at(w, 'alpha:lead');
    // onto another circle
    drag(w, 'core:engineer', lead.x, lead.y);
    expect(hub.pin).toBe(true);
    expect(busy(w)).toBe(true);
    const [x, y] = [hub.x, hub.y];
    // held: it keeps moving the others for as long as it is held
    for (let i = 0; i < 400; i++) advance(w, 16);
    expect(busy(w)).toBe(true);
    drop(w);
    while (advance(w, 16));
    expect(busy(w)).toBe(false);
    expect([hub.x, hub.y]).toEqual([x, y]);
    expect(Math.hypot(lead.x - x, lead.y - y)).toBeGreaterThanOrEqual(
      hub.r + lead.r,
    );
    expect(overlaps(w)).toEqual([]);
    // dragged past the edge, it stays inside
    drag(w, 'core:engineer', -500, -500);
    expect(hub.x).toBeGreaterThanOrEqual(6 + hub.r);
    expect(hub.y).toBe(6 + hub.r);
    drop(w);
    settle(w);
    // a double click lets it go: it is pulled back among the others
    const edge = [hub.x, hub.y];
    release(w, 'core:engineer');
    expect(hub.pin).toBe(false);
    expect(busy(w)).toBe(true);
    settle(w);
    expect([hub.x, hub.y]).not.toEqual(edge);
    expect(overlaps(w)).toEqual([]);
  });

  it('a refresh with the same ends and lines keeps every place and runs no forces', () => {
    const first = settled();
    drag(first, 'beta:manager', 700, 120);
    drop(first);
    settle(first);
    const again = web(sample().dots, sample().ties, keep(first));
    expect(busy(again)).toBe(false);
    expect(places(again)).toEqual(places(first));
    // what was dropped stays held
    expect(at(again, 'beta:manager').pin).toBe(true);
    expect([at(again, 'beta:manager').x, at(again, 'beta:manager').y]).toEqual([
      700, 120,
    ]);
    // one that still moved goes on as warm as it was
    const moving = web(sample().dots, sample().ties);
    advance(moving, 400);
    const on = web(sample().dots, sample().ties, keep(moving));
    expect(busy(on)).toBe(true);
    expect(on.alpha).toBe(moving.alpha);
    expect(places(on)).toEqual(places(moving));
    // more messages on a line that was there: still no forces
    const { dots, ties } = sample();
    ties[0] = { ...ties[0]!, n: ties[0]!.n + 5 };
    const more = web(dots, ties, keep(first));
    expect(busy(more)).toBe(false);
    expect(places(more)).toEqual(places(first));
  });

  it('a new end is placed and the forces run again, from where the others lay', () => {
    const added = () => {
      const { dots, ties } = sample();
      dots.push({ id: 'zeta:new', group: 'zeta', r: 5, lines: ['zeta:new'] });
      ties.push({ a: 'zeta:new', b: 'alpha:lead', n: 3 });
      return { dots, ties };
    };
    const first = settled();
    const next = web(added().dots, added().ties, keep(first));
    expect(busy(next)).toBe(true);
    // the others start where they lay
    for (const b of first.bodies)
      expect([at(next, b.id).x, at(next, b.id).y], b.id).toEqual([b.x, b.y]);
    settle(next);
    expect(overlaps(next)).toEqual([]);
    // the new one came to the one it wrote to
    const far = (x: string, y: string) =>
      Math.hypot(at(next, x).x - at(next, y).x, at(next, x).y - at(next, y).y);
    expect(far('zeta:new', 'alpha:lead')).toBeLessThan(180);
    // it runs gently: nobody that was there goes far
    const moved = first.bodies.map((b) =>
      Math.hypot(at(next, b.id).x - b.x, at(next, b.id).y - b.y),
    );
    expect(Math.max(...moved)).toBeLessThan(60);
    // a circle that was dropped somewhere stays there
    drag(first, 'beta:manager', 700, 120);
    drop(first);
    settle(first);
    const held = web(added().dots, added().ties, keep(first));
    settle(held);
    expect([at(held, 'beta:manager').x, at(held, 'beta:manager').y]).toEqual([
      700, 120,
    ]);
    expect(at(held, 'beta:manager').pin).toBe(true);
    // a line that went: the forces run again too
    const fewer = web(sample().dots, sample().ties.slice(1), keep(first));
    expect(busy(fewer)).toBe(true);
    // an end that went
    const less = sample();
    const gone = web(
      less.dots.filter((d) => d.id !== 'idle:one'),
      less.ties,
      keep(first),
    );
    expect(busy(gone)).toBe(true);
  });

  /*
   * The owner, 2026-12-05: "taking 100% content width available". The
   * page hands in the room it has; a room wider than the layout's own
   * measure is used, and nothing leaves it.
   */
  it('in a wider room the web spreads sideways and stays inside it', () => {
    const { dots, ties } = sample();
    const own = web(dots, ties);
    settle(own);
    const wide = web(dots, ties, undefined, { width: 1900, height: 700 });
    settle(wide);
    expect([wide.width, wide.height]).toEqual([1900, 700]);
    const span = (w: Web) => {
      const xs = w.bodies.map((b) => b.x);
      const ys = w.bodies.map((b) => b.y);
      return [
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      ] as const;
    };
    expect(span(wide)[0]).toBeGreaterThan(span(own)[0] * 1.25);
    expect(span(wide)[0]).toBeGreaterThan(span(wide)[1] * 1.5);
    for (const b of wide.bodies) {
      expect(b.x - b.r).toBeGreaterThanOrEqual(0);
      expect(b.x + b.r).toBeLessThanOrEqual(1900);
      expect(b.y - b.r).toBeGreaterThanOrEqual(0);
      expect(b.y + b.r + 2 + b.lh).toBeLessThanOrEqual(700);
    }
    // without a room it is laid out in its own measure, as it was
    expect([own.sx, own.sy]).toEqual([1, 1]);
    expect([own.width, own.height]).toEqual([980, height(dots.length)]);
  });
});
