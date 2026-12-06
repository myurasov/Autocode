/*
 * The demo's Graph tab (Autocode 1.4.1, as of commit fd81aae): who wrote to whom, drawn as the web
 * UI draws it. The layout is a port of the web UI's own graph/layout.ts, the
 * page of its graph/graph-page.ts and graph-page.html, with the same numbers
 * and class names, so that the UI's stylesheet applies as it is. The data is
 * the invented world's messages and spend; nothing here talks to a server.
 *
 * Unlike the other tabs, this one is drawn once when it opens and then kept:
 * the drawing moves by itself while the forces settle, and the page's timer
 * does not draw it again (main.js asks AC.graphKeep()).
 */
(() => {
  'use strict';
  const AC = window.AC;
  const { W, ui, esc, costText, dayText, matches } = AC;

  // ------------------------------------------------- the layout (layout.ts)

  const WIDTH = 980;
  const TICKS = 300;
  const SETTLE_MS = 1500;
  const FRAME_STEPS = 8;
  const CH = 7.3;
  const LH = 14;
  const PAD = 3;
  const PUSH = 650;
  const SIDE = 0.6;
  const PULL = 0.1;
  const MID = 0.1;
  const EDGE = 6;
  const WIDER = 1.25;
  const COLD = 0.001;
  const DRAGGED = 0.3;
  const DRAG_LEAST = 0.1;
  const LET_GO = 0.3;

  const height = (count) => 440 + 14 * Math.max(8, Math.min(60, count));
  const key = (a, b) => (a < b ? `${a} ${b}` : `${b} ${a}`);

  function web(dots, ties, room) {
    const width = room?.width ?? WIDTH;
    const high = room?.height ?? height(dots.length);
    const mx = width / 2;
    const my = high / 2;
    const sx = (width / WIDTH) * (room ? WIDER : 1);
    const sy = high / height(dots.length);
    const groups = [...new Set(dots.map((d) => d.group))];
    const bodies = dots.map((d, i) => {
      const ga = (groups.indexOf(d.group) / groups.length) * 2 * Math.PI;
      const ja = i * 2.399963;
      return {
        id: d.id,
        r: d.r,
        lw: (Math.max(0, ...d.lines.map((s) => s.length)) * CH) / 2 + 2,
        lh: d.lines.length * LH,
        x: mx + (230 * Math.cos(ga) + 60 * Math.cos(ja)) * sx,
        y: my + (230 * Math.sin(ga) + 60 * Math.sin(ja)) * sy,
        pin: false,
        vx: 0,
        vy: 0,
        deg: 0,
      };
    });
    const at = new Map(bodies.map((b) => [b.id, b]));
    const pairs = new Map();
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
      s.k = (0.3 + 0.7 * t) / Math.min(s.a.deg, s.b.deg);
      s.bias = s.a.deg / (s.a.deg + s.b.deg);
    }
    return { width, height: high, sx, sy, bodies, springs, alpha: 1, target: 0, owed: 0 };
  }

  function hold(w, p) {
    const half = Math.max(p.r, p.lw);
    const x = Math.max(EDGE + half, Math.min(w.width - EDGE - half, p.x));
    const y = Math.max(EDGE + p.r, Math.min(w.height - EDGE - p.r - 2 - p.lh, p.y));
    if (x !== p.x) p.vx = 0;
    if (y !== p.y) p.vy = 0;
    p.x = x;
    p.y = y;
  }

  function push(a, b, x, y) {
    const wa = a.pin ? 0 : b.pin ? 1 : 0.5;
    const wb = b.pin ? 0 : a.pin ? 1 : 0.5;
    a.x -= x * wa;
    a.y -= y * wa;
    b.x += x * wb;
    b.y += y * wb;
  }

  const roomOf = (p) => [
    [p.x - p.r, p.x + p.r, p.y - p.r, p.y + p.r],
    [p.x - p.lw, p.x + p.lw, p.y + p.r + 2, p.y + p.r + 2 + p.lh],
  ];
  const near = (s, t) =>
    s[0] < t[1] + PAD && t[0] < s[1] + PAD && s[2] < t[3] + PAD && t[2] < s[3] + PAD;
  function dotOn(c, box) {
    const dx = Math.max(box[0], Math.min(box[1], c.x)) - c.x;
    const dy = Math.max(box[2], Math.min(box[3], c.y)) - c.y;
    return dx * dx + dy * dy < (c.r + PAD) ** 2;
  }

  function names(a, b) {
    const A = roomOf(a);
    const B = roomOf(b);
    if (!near(A[1], B[1]) && !dotOn(a, B[1]) && !dotOn(b, A[1])) return 0;
    let right = 0;
    let left = 0;
    let down = 0;
    let up = 0;
    for (let i = 0; i < 2; i++)
      for (let j = i ? 0 : 1; j < 2; j++) {
        const s = A[i];
        const t = B[j];
        if (s[2] < t[3] + PAD && t[2] < s[3] + PAD) {
          right = Math.max(right, s[1] + PAD - t[0]);
          left = Math.max(left, t[1] + PAD - s[0]);
        }
        if (s[0] < t[1] + PAD && t[0] < s[1] + PAD) {
          down = Math.max(down, s[3] + PAD - t[2]);
          up = Math.max(up, t[3] + PAD - s[2]);
        }
      }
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

  function apart(w) {
    const P = w.bodies;
    let hit = 0;
    for (let i = 0; i < P.length; i++)
      for (let j = i + 1; j < P.length; j++) {
        const a = P[i];
        const b = P[j];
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

  const busy = (w) => w.alpha >= COLD || w.target > 0;

  function tick(w) {
    const P = w.bodies;
    const mx = w.width / 2;
    const my = w.height / 2;
    w.alpha += (w.target - w.alpha) * (1 - COLD ** (1 / TICKS));
    const alpha = w.alpha;
    for (const s of w.springs) {
      const dx = s.b.x + s.b.vx - s.a.x - s.a.vx || 0.01;
      const dy = s.b.y + s.b.vy - s.a.y - s.a.vy || 0.01;
      const d = Math.sqrt((dx / w.sx) ** 2 + (dy / w.sy) ** 2);
      const f = ((d - s.len) / d) * alpha * s.k;
      s.b.vx -= dx * f * s.bias;
      s.b.vy -= dy * f * s.bias;
      s.a.vx += dx * f * (1 - s.bias);
      s.a.vy += dy * f * (1 - s.bias);
    }
    for (let i = 0; i < P.length; i++)
      for (let j = i + 1; j < P.length; j++) {
        const a = P[i];
        const b = P[j];
        const ex = (a.x - b.x) * SIDE || 0.01;
        const ey = a.y - b.y || 0.01;
        const f = (PUSH * alpha) / Math.max(400, (ex / w.sx) ** 2 + (ey / w.sy) ** 2);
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
      const dx = (mx - (x0 + x1) / 2) * MID;
      const dy = (my - (y0 + y1) / 2) * MID;
      for (const p of P) {
        p.x += dx;
        p.y += dy;
      }
    }
    apart(w);
    apart(w);
  }

  function rest(w) {
    for (let i = 0; i < 200 && apart(w); i++);
    w.alpha = 0;
    w.owed = 0;
  }
  function settle(w) {
    while (busy(w)) tick(w);
    rest(w);
  }
  function advance(w, ms) {
    if (!busy(w)) return false;
    w.owed = Math.min(TICKS, w.owed + (ms * TICKS) / SETTLE_MS);
    for (let n = 0; n < FRAME_STEPS && w.owed >= 1 && busy(w); n++, w.owed--) tick(w);
    if (busy(w)) return true;
    rest(w);
    return false;
  }
  function drag(w, id, x, y) {
    const p = w.bodies.find((b) => b.id === id);
    if (!p) return;
    p.pin = true;
    p.x = x;
    p.y = y;
    hold(w, p);
    w.target = DRAGGED;
    w.alpha = Math.max(w.alpha, DRAG_LEAST);
  }
  function drop(w) {
    w.target = 0;
  }
  function release(w, id) {
    const p = w.bodies.find((b) => b.id === id);
    if (!p) return;
    p.pin = false;
    w.target = 0;
    w.alpha = Math.max(w.alpha, LET_GO);
  }

  // ---------------------------------------------- the data (server graph.ts)

  const SIZES = [
    { value: 'all', label: 'All Messages' },
    { value: 'sent', label: 'Sent' },
    { value: 'received', label: 'Received' },
    { value: 'cost', label: 'Cost' },
  ];
  const sizeOf = (text) => SIZES.find((s) => s.value === text)?.value ?? 'all';
  const byText = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  function groupOf(id) {
    const own = id.includes('/') ? id.slice(id.indexOf('/') + 1) : id;
    return own.split(':')[0] ?? own;
  }
  const kindOf = (id) => (id === 'owner' ? 'owner' : id.includes('/') ? 'remote' : 'agent');
  const DAY = 864e5;
  // The viewer's day of an instant, as the server counts days in its zone.
  const dayKey = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  /*
   * What the server answers: every end of a message (Autocode's own notices
   * are no messages here) with what it sent, received and spent in the
   * period, and one link for two ends with the count each way. A registered
   * agent that wrote nothing is an end too.
   */
  function view(days) {
    const t = AC.now();
    const to = dayKey(t);
    const first = days ? dayKey(t - (days - 1) * DAY) : null;
    const since = first ? new Date(`${first}T00:00:00`).getTime() : 0;
    const all = W.messages.filter((m) => m.from !== 'autocode');
    const kept = all.filter((m) => Date.parse(m.created_at) >= since);
    const spend = (id) => {
      const a = AC.agentOf(id) ?? W.gone.find((g) => g.id === id);
      if (!a) return null;
      if (!days) return a.cost.total_usd;
      return a.week.slice(-days).reduce((n, b) => n + b.usd, 0);
    };
    const ends = new Map();
    const end = (id) => {
      let e = ends.get(id);
      if (!e) {
        const kind = kindOf(id);
        const agent = AC.agentOf(id);
        e = {
          id,
          kind,
          registered: kind === 'owner' || !!agent,
          machine:
            kind === 'remote' ? id.slice(0, id.indexOf('/')) : agent ? AC.hostOf(agent.host)?.machine ?? null : null,
          sent: 0,
          received: 0,
          usd: kind === 'agent' ? spend(id) : null,
        };
        ends.set(id, e);
      }
      return e;
    };
    for (const a of W.agents) end(a.id);
    const links = new Map();
    const groups = new Set();
    for (const m of all) for (const id of [m.from, m.to]) if (id !== 'owner') groups.add(groupOf(id));
    for (const m of kept) {
      end(m.from).sent += 1;
      end(m.to).received += 1;
      const [a, b] = m.from < m.to ? [m.from, m.to] : [m.to, m.from];
      const k = `${a} ${b}`;
      let l = links.get(k);
      if (!l) {
        l = { a, b, ab: 0, ba: 0 };
        links.set(k, l);
      }
      if (m.from === a) l.ab += 1;
      else l.ba += 1;
    }
    for (const e of ends.values()) if (e.kind !== 'owner') groups.add(groupOf(e.id));
    const oldest = all.length ? Math.min(...all.map((m) => Date.parse(m.created_at))) : null;
    return {
      from: first ?? (oldest === null ? null : dayKey(oldest)),
      to,
      days: days || null,
      groups: [...groups].sort(byText),
      ends: [...ends.values()].sort((x, y) => byText(x.id, y.id)),
      links: [...links.values()].sort((x, y) => byText(x.a, y.a) || byText(x.b, y.b)),
    };
  }

  // ------------------------------------------------ the page (graph-page.ts)

  // What the controls leave of the answer, as the web UI's shown().
  function shown(v, match, unregistered) {
    const fits = (id) => !String(match ?? '').trim() || matches(match, id);
    const visible = (e) => e.registered || e.kind === 'remote' || unregistered;
    const ends = new Map(v.ends.map((e) => [e.id, e]));
    const nodes = new Map();
    const node = (e) => {
      let n = nodes.get(e.id);
      if (!n) {
        n = { end: e, sent: 0, received: 0 };
        nodes.set(e.id, n);
      }
      return n;
    };
    const lines = [];
    for (const l of v.links) {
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
    for (const e of v.ends) if (e.kind === 'agent' && e.registered && fits(e.id)) node(e);
    return {
      nodes: [...nodes.values()].sort(
        (x, y) => byText(groupOf(x.end.id), groupOf(y.end.id)) || byText(x.end.id, y.end.id),
      ),
      lines,
      messages: lines.reduce((sum, l) => sum + l.n, 0),
    };
  }

  const R_MIN = 8;
  const R_MAX = 44;
  const spent = (n) => (n.end.usd === null ? null : Math.round(n.end.usd * 100) / 100);
  const topSpend = (nodes) => Math.max(1, ...nodes.map((n) => spent(n) ?? 0));
  function radius(size, node, top) {
    if (size === 'cost') {
      const usd = spent(node);
      return usd === null ? R_MIN : Math.max(R_MIN, (R_MAX * usd) / top);
    }
    const n = size === 'sent' ? node.sent : size === 'received' ? node.received : node.sent + node.received;
    return Math.min(17, 4 + 1.05 * Math.sqrt(n));
  }
  const lineWidth = (n) => 1 + 1.3 * Math.log2(1 + n);
  const short = (id, most = 28) => (id.length > most ? `${id.slice(0, most - 1)}…` : id);
  const plural = (n, thing) => `${n} ${thing}${n === 1 ? '' : 's'}`;

  function summaryText(v, picture, size, match) {
    if (!picture.nodes.length) {
      if (String(match ?? '').trim()) return `No agent matches ${match.trim()}.`;
      const d = v.days;
      const when = !d ? 'yet' : d === 1 ? 'in the last day' : `in the last ${d} days`;
      return `No agents and no messages ${when}.`;
    }
    const parts = [plural(picture.nodes.length, 'agent')];
    if (picture.lines.length)
      parts.push(plural(picture.lines.length, 'connection'), plural(picture.messages, 'message'));
    else parts.push('no messages');
    if (v.from) parts.push(`${dayText(v.from)} to ${dayText(v.to)}`);
    const paid = picture.nodes.filter((n) => spent(n) !== null);
    if (size === 'cost' && paid.length) {
      const sum = paid.reduce((usd, n) => usd + (spent(n) ?? 0), 0);
      parts.push(`${costText(sum)} spent by ${paid.length} of them`);
    }
    return parts.join(' · ');
  }

  const lit = (text) => ({ text, dim: false });
  const dimmed = (text) => ({ text, dim: true });
  function nameParts(e) {
    if (e.kind === 'agent' && e.machine) return [lit(e.machine), dimmed('/'), lit(e.id)];
    const cut = e.kind === 'remote' ? e.id.indexOf('/') : -1;
    return cut > 0 ? [lit(e.id.slice(0, cut)), dimmed('/'), lit(e.id.slice(cut + 1))] : [lit(e.id)];
  }

  const ZOOM_MOST = 8;
  const ZOOM_STEP = 1.2;
  // A wheel that scrolled the page stays the page's this long after its last
  // event, so a flick's run-on does not turn into a zoom.
  const WHEEL_RUN_MS = 400;
  const within = (z, width, high) => ({
    k: z.k,
    x: Math.max(0, Math.min(width - width / z.k, z.x)),
    y: Math.max(0, Math.min(high - high / z.k, z.y)),
  });
  function zoomAt(z, k, px, py, width, high) {
    const to = Math.max(1, Math.min(ZOOM_MOST, k));
    return within({ k: to, x: px - ((px - z.x) * z.k) / to, y: py - ((py - z.y) * z.k) / to }, width, high);
  }
  const ROOM_LEAST = 480;
  const ROOM_UNDER = 114;

  // The page's state while the tab is open.
  const G = {
    v: null,
    picture: null,
    sim: null,
    nodeParts: new Map(),
    lineParts: [],
    focus: null,
    lit: null,
    pointer: [0, 0],
    held: null,
    shut: false,
    zoom: { k: 1, x: 0, y: 0 },
    panning: false,
    pan: null,
    grip: null,
    frame: 0,
    last: null,
    laidFor: '',
    laidAt: null,
    fresh: 0,
    typing: null,
    pageWheel: 0,
  };

  const controls = () => {
    const q = ui.route.query;
    return {
      match: q.match ?? '',
      days: q.days ?? '',
      unregistered: q.unregistered === '1',
      size: sizeOf(q.size ?? null),
    };
  };
  const period = () => {
    const d = G.v?.days;
    return !d ? 'in total' : d === 1 ? 'in the last day' : `in the last ${d} days`;
  };
  const colorOf = (group) =>
    group === 'owner' ? 'var(--tint)' : `var(--g${Math.max(0, G.v.groups.indexOf(group)) % 10})`;

  function nodeTip(n, cost) {
    const e = n.end;
    const usd = spent(n);
    const what =
      e.kind === 'owner' ? 'you' : e.kind === 'remote' ? 'an agent of a linked server' : !e.registered ? 'not registered now' : null;
    return [
      nameParts(e),
      ...(what ? [[dimmed(what)]] : []),
      [dimmed('sent '), lit(String(n.sent)), dimmed(', received '), lit(String(n.received))],
      ...(usd !== null
        ? [[dimmed('spent '), lit(costText(usd)), dimmed(` ${period()}`)]]
        : !cost
          ? []
          : e.kind === 'owner'
            ? [[dimmed('no spend is counted for you')]]
            : e.kind === 'remote'
              ? [[dimmed('its spend is counted on its server')]]
              : [[dimmed("a job's run: its spend counts for who paid for it")]]),
    ];
  }

  function nodePart(n, r, cost) {
    const e = n.end;
    const color = colorOf(groupOf(e.id));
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
      tip: nodeTip(n, cost),
    };
  }

  function legend(c) {
    const nodes = G.picture?.nodes ?? [];
    const cost = c.size === 'cost';
    const marks = [...new Set(nodes.map((n) => groupOf(n.end.id)))].map((g) => ({ kind: 'dot', color: colorOf(g), text: g }));
    if (nodes.some((n) => n.end.kind === 'remote'))
      marks.push({ kind: cost ? 'box' : 'square', color: null, text: 'agent of a linked server' });
    if (nodes.some((n) => n.end.kind === 'agent' && !n.end.registered))
      marks.push({ kind: 'dashed', color: null, text: 'not registered now' });
    if (cost && nodes.some((n) => n.end.usd === null))
      marks.push({
        kind: 'hollow',
        color: null,
        text:
          'no spend counted: you, agents of linked servers' +
          (nodes.some((n) => n.end.kind === 'agent' && n.end.usd === null) ? ", jobs' runs" : ''),
      });
    return marks;
  }

  // The room the drawing has: the width of the line that counts, and what
  // the window leaves under it.
  function room(count) {
    const line = document.getElementById('graph-line');
    const at = line?.getBoundingClientRect();
    if (!at || at.width < 1) return undefined;
    const wide = Math.max(ROOM_LEAST, Math.floor(at.width));
    const need = (WIDTH * height(count)) / wide;
    const free = window.innerHeight - (at.bottom + window.scrollY) - ROOM_UNDER;
    const bar = free >= need ? Math.max(0, window.innerWidth - document.documentElement.clientWidth) : 0;
    return { width: wide + bar, height: Math.floor(Math.max(ROOM_LEAST / 2, need, free)) };
  }

  function lay(c) {
    G.v = view(Number(c.days) > 0 ? Math.floor(Number(c.days)) : 0);
    G.picture = shown(G.v, c.match, c.unregistered);
    G.focus = null;
    G.lit = null;
    G.held = null;
    G.grip = null;
    G.pan = null;
    G.panning = false;
    G.shut = false;
    G.zoom = { k: 1, x: 0, y: 0 };
    const picture = G.picture;
    if (!picture.nodes.length) {
      G.sim = null;
      return;
    }
    const cost = c.size === 'cost';
    const top = topSpend(picture.nodes);
    G.nodeParts = new Map(picture.nodes.map((n) => [n.end.id, nodePart(n, radius(c.size, n, top), cost)]));
    const lines = [...picture.lines].sort((x, y) => x.n - y.n);
    G.lineParts = lines.map((l, i) => {
      const from = colorOf(groupOf(l.a));
      const to = colorOf(groupOf(l.b));
      const grad = from === to ? null : { id: `graph-line-${i}`, from, to };
      const width = lineWidth(l.n);
      return {
        key: `${l.a} ${l.b}`,
        a: l.a,
        b: l.b,
        width,
        hit: Math.max(10, width),
        stroke: grad ? `url(#${grad.id})` : from,
        grad,
        tip: [
          [lit(l.a), dimmed(' → '), lit(l.b), dimmed(': '), lit(String(l.ab))],
          [lit(l.b), dimmed(' → '), lit(l.a), dimmed(': '), lit(String(l.ba))],
        ],
      };
    });
    const dots = picture.nodes.map((n) => {
      const part = G.nodeParts.get(n.end.id);
      return { id: n.end.id, group: groupOf(n.end.id), r: part.r, lines: part.lines };
    });
    const ties = lines.map((l) => ({ a: l.a, b: l.b, n: l.n }));
    G.sim = web(dots, ties, room(dots.length));
    G.laidAt = [window.innerWidth, window.innerHeight];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) settle(G.sim);
  }

  // ----------------------------------------------------------- the drawing

  const f1 = (x) => x.toFixed(1);
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = () => document.querySelector('svg.graph-drawing');

  function box() {
    const z = G.zoom;
    const f = (x) => String(Math.round(x * 100) / 100);
    return `${f(z.x)} ${f(z.y)} ${f(G.sim.width / z.k)} ${f(G.sim.height / z.k)}`;
  }

  // The circles joined to the one pointed at, itself among them.
  function nearSet() {
    const s = new Set();
    if (!G.focus) return s;
    s.add(G.focus);
    for (const l of G.lineParts) if (l.a === G.focus || l.b === G.focus) s.add(l.a).add(l.b);
    return s;
  }

  // Everything that moves or lights up: the places, the lines, the dimming,
  // the zoom, the tooltip. The elements stay; only their attributes change.
  function paint() {
    const svg = svgEl();
    const sim = G.sim;
    if (!svg || !sim) return;
    svg.setAttribute('viewBox', box());
    svg.classList.toggle('zoomed', G.zoom.k > 1);
    svg.classList.toggle('panning', G.panning);
    if (G.zoom.k > 1) svg.setAttribute('data-zoom', G.zoom.k.toFixed(2));
    else svg.removeAttribute('data-zoom');
    if (busy(sim)) svg.removeAttribute('data-settled');
    else svg.setAttribute('data-settled', '1');
    const at = new Map(sim.bodies.map((b) => [b.id, b]));
    const near = nearSet();
    for (const g of svg.querySelectorAll('g.node')) {
      const b = at.get(g.dataset.id);
      if (!b) continue;
      g.setAttribute('transform', `translate(${f1(b.x)} ${f1(b.y)})`);
      if (b.pin) g.setAttribute('data-pinned', '1');
      else g.removeAttribute('data-pinned');
      g.classList.toggle('held', G.held === b.id);
      g.classList.toggle('dimmed', !!G.focus && !near.has(b.id));
    }
    for (const g of svg.querySelectorAll('g.line')) {
      const a = at.get(g.dataset.a);
      const b = at.get(g.dataset.b);
      if (!a || !b) continue;
      const d = `M${f1(a.x)},${f1(a.y)} L${f1(b.x)},${f1(b.y)}`;
      for (const p of g.querySelectorAll('path')) p.setAttribute('d', d);
      const k = `${g.dataset.a} ${g.dataset.b}`;
      g.classList.toggle('lit', G.lit === k || G.focus === g.dataset.a || G.focus === g.dataset.b);
      g.classList.toggle('dimmed', !!G.focus && G.focus !== g.dataset.a && G.focus !== g.dataset.b);
      const grad = g.dataset.grad && document.getElementById(g.dataset.grad);
      if (grad) {
        grad.setAttribute('x1', f1(a.x));
        grad.setAttribute('y1', f1(a.y));
        grad.setAttribute('x2', f1(b.x));
        grad.setAttribute('y2', f1(b.y));
      }
    }
    const reset = document.getElementById('graph-zoom-reset');
    if (reset) reset.hidden = !(G.zoom.k > 1);
    tipPaint();
  }

  function tipPaint() {
    const el = document.getElementById('graph-tip');
    const sim = G.sim;
    if (!el || !sim) return;
    const t = tip();
    if (!t) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.className = `graph-tip${t.below ? ' below' : ''}${t.side === 'start' ? ' start' : ''}${t.side === 'end' ? ' end' : ''}`;
    el.style.left = `${t.left}%`;
    el.style.top = `${t.top}%`;
    el.innerHTML = t.lines
      .map(
        (row, i) =>
          `<span${t.named && i === 0 ? ' class="id"' : ''}>${row
            .map((s) => `<span${s.dim ? ' class="dim"' : ''}>${esc(s.text)}</span>`)
            .join('')}</span>`,
      )
      .join('');
  }

  function tip() {
    const sim = G.sim;
    if (!sim || G.held || G.panning || G.shut) return null;
    const z = G.zoom;
    const inside = (v) => Math.max(0, Math.min(1, v));
    const across = (x) => inside(((x - z.x) * z.k) / sim.width);
    const down = (y) => inside(((y - z.y) * z.k) / sim.height);
    const side = (x) => (across(x) < 0.2 ? 'start' : across(x) > 0.8 ? 'end' : 'middle');
    const high = (y) => down(y) * sim.height < 40;
    const b = G.focus ? sim.bodies.find((x) => x.id === G.focus) : null;
    if (b) {
      const part = G.nodeParts.get(b.id);
      const under = b.y + b.r + 2 + 14 * part.lines.length;
      const below = high(b.y - b.r) && ((under - z.y) * z.k) / sim.height < 1;
      const y = below ? under : b.y - b.r;
      return { left: across(b.x) * 100, top: down(y) * 100, below, side: side(b.x), named: true, lines: part.tip };
    }
    const l = G.lit ? G.lineParts.find((x) => x.key === G.lit) : null;
    if (!l) return null;
    const [x, y] = G.pointer;
    return { left: across(x) * 100, top: down(y) * 100, below: high(y), side: side(x), named: false, lines: l.tip };
  }

  function run() {
    if (G.frame) return;
    G.last = null;
    const step = (t) => {
      G.frame = 0;
      if (!G.sim || !svgEl()) return;
      const ms = G.last === null ? SETTLE_MS / TICKS : t - G.last;
      G.last = t;
      const moving = advance(G.sim, Math.max(0, ms));
      paint();
      if (moving) G.frame = requestAnimationFrame(step);
    };
    G.frame = requestAnimationFrame(step);
  }
  function stop() {
    if (G.frame) cancelAnimationFrame(G.frame);
    G.frame = 0;
  }

  // The page's HTML, as graph-page.html has it; the drawing's elements
  // carry their first places, and paint() moves them from there.
  function page() {
    const c = controls();
    const want = JSON.stringify([c, G.fresh]);
    if (want !== G.laidFor || !G.v) {
      G.laidFor = want;
      G.pending = true;
    }
    const v = G.v ?? view(Number(c.days) > 0 ? Math.floor(Number(c.days)) : 0);
    const picture = G.picture ?? shown(v, c.match, c.unregistered);
    const summary = summaryText(v, picture, c.size, c.match);
    const option = (s) => `<option value="${s.value}"${s.value === c.size ? ' selected' : ''}>${esc(s.label)}</option>`;
    const typed = ui.graphTyped ?? { match: c.match, days: c.days };
    return (
      '<div class="toolbar">' +
      '<button type="button" data-act="graph-refresh">Refresh</button>' +
      '<label for="graph-size">Size</label>' +
      `<select id="graph-size" title="What a circle's size means" data-graph="size">${SIZES.map(option).join('')}</select>` +
      '<button type="button" id="graph-zoom-reset" title="Show the whole drawing again" data-act="graph-reset-zoom" hidden>Reset Zoom</button>' +
      '<span class="result"></span>' +
      '<label for="graph-match">Agent</label>' +
      `<input id="graph-match" type="text" spellcheck="false" placeholder="for example team:* or a,b:*" data-graph="match" value="${esc(typed.match)}">` +
      '<label for="graph-days">Days</label>' +
      `<input id="graph-days" class="days-field" type="number" min="1" step="1" placeholder="all" title="The messages of the last so many days (empty: all time)" data-graph="days" value="${esc(typed.days)}">` +
      `<label class="check" for="graph-unregistered"><input id="graph-unregistered" type="checkbox" data-graph="unregistered"${c.unregistered ? ' checked' : ''}> Unregistered</label>` +
      '</div>' +
      `<p id="graph-line" class="graph-summary muted">${esc(summary)}</p>` +
      '<div id="graph-body"></div>' +
      '<footer class="muted">Updated <span data-updated>0</span>s ago.</footer>'
    );
  }

  // The legend and the drawing, once the page has its width.
  function drawBody() {
    const body = document.getElementById('graph-body');
    if (!body) return;
    const c = controls();
    if (G.pending) {
      G.pending = false;
      lay(c);
      const line = document.getElementById('graph-line');
      if (line) line.textContent = summaryText(G.v, G.picture, c.size, c.match);
    }
    const sim = G.sim;
    if (!sim) {
      body.innerHTML = '';
      return;
    }
    const marks = legend(c)
      .map(
        (m) =>
          `<span><i class="mark ${m.kind}"${m.color ? ` style="background: ${m.color};"` : ''}></i>${esc(m.text)}</span>`,
      )
      .join('');
    const at = new Map(sim.bodies.map((b) => [b.id, b]));
    const grads = G.lineParts
      .filter((l) => l.grad)
      .map(
        (l) =>
          `<linearGradient id="${l.grad.id}" gradientUnits="userSpaceOnUse">` +
          `<stop offset="0.15" style="stop-color: ${l.grad.from};"></stop>` +
          `<stop offset="0.85" style="stop-color: ${l.grad.to};"></stop></linearGradient>`,
      )
      .join('');
    const lines = G.lineParts
      .map(
        (l) =>
          `<g class="line" data-a="${esc(l.a)}" data-b="${esc(l.b)}"${l.grad ? ` data-grad="${l.grad.id}"` : ''}>` +
          `<path class="link" stroke="${l.stroke}" stroke-width="${l.width.toFixed(2)}"></path>` +
          `<path class="hit" stroke="transparent" stroke-width="${l.hit.toFixed(2)}"></path></g>`,
      )
      .join('');
    const nodes = sim.bodies
      .map((b) => {
        const n = G.nodeParts.get(b.id);
        const shape = n.square
          ? `<rect x="${-0.85 * n.r}" y="${-0.85 * n.r}" width="${1.7 * n.r}" height="${1.7 * n.r}"`
          : `<circle r="${n.r}"`;
        const extra =
          ` fill="${n.fill}" stroke="${n.stroke}" stroke-width="${n.strokeWidth}"` +
          (n.dash ? ` stroke-dasharray="${n.dash}"` : '') +
          (n.fillOpacity !== null ? ` fill-opacity="${n.fillOpacity}"` : '');
        const labels = n.lines
          .map(
            (s, i) =>
              `<text class="lab${i > 0 ? ' more' : ''}" x="0" y="${n.r + 13 + i * 14}" text-anchor="middle">${esc(s)}</text>`,
          )
          .join('');
        return (
          `<g class="node${n.gone ? ' gone' : ''}${n.hollow ? ' hollow' : ''}" data-id="${esc(b.id)}" ` +
          `transform="translate(${f1(b.x)} ${f1(at.get(b.id).y)})">${shape}${extra}></${n.square ? 'rect' : 'circle'}>${labels}</g>`
        );
      })
      .join('');
    body.innerHTML =
      `<div class="graph-legend">${marks}</div>` +
      '<div class="graph-web">' +
      `<svg class="graph-drawing" role="img" aria-label="${esc(`Who wrote to whom: ${summaryText(G.v, G.picture, c.size, c.match)}`)}" viewBox="${box()}">` +
      `<defs>${grads}</defs><g class="lines">${lines}</g><g class="nodes">${nodes}</g></svg>` +
      '<div id="graph-tip" class="graph-tip" role="tooltip" hidden></div></div>';
    paint();
    if (busy(sim)) run();
  }

  // ------------------------------------------------------------- pointers

  const unit = () => {
    const r = svgEl()?.getBoundingClientRect();
    const k = r && G.sim && r.width > 0 ? G.sim.width / r.width : 1;
    return k / G.zoom.k;
  };
  function where(event) {
    const r = svgEl()?.getBoundingClientRect();
    const k = unit();
    return [G.zoom.x + (event.clientX - (r?.left ?? 0)) * k, G.zoom.y + (event.clientY - (r?.top ?? 0)) * k];
  }
  const onGraph = () => ui.route.path === 'graph' && !!G.sim && !!svgEl();

  document.addEventListener(
    'wheel',
    (event) => {
      if (!onGraph() || !event.target.closest?.('svg.graph-drawing') || !event.deltaY) return;
      const z = G.zoom;
      const held = event.ctrlKey || event.metaKey;
      if (!held && z.k <= 1) {
        if (event.deltaY > 0) return;
        const t = Date.now();
        if (window.scrollY > 0 || t - G.pageWheel < WHEEL_RUN_MS) {
          G.pageWheel = t;
          return;
        }
      }
      event.preventDefault();
      const [x, y] = where(event);
      const pinch = event.ctrlKey && event.deltaMode === 0 && Math.abs(event.deltaY) < 50;
      const delta = event.deltaY * (pinch ? 10 : 1);
      const notches = event.deltaMode === 1 ? delta / 3 : delta / 100;
      const by = ZOOM_STEP ** -Math.max(-3, Math.min(3, notches));
      G.zoom = zoomAt(z, z.k * by, x, y, G.sim.width, G.sim.height);
      paint();
    },
    { passive: false },
  );

  document.addEventListener('pointerover', (event) => {
    if (!onGraph() || G.grip || G.pan) return;
    const node = event.target.closest?.('svg.graph-drawing g.node');
    const line = event.target.closest?.('svg.graph-drawing g.line');
    if (node) {
      if (G.focus !== node.dataset.id) {
        G.focus = node.dataset.id;
        G.shut = false;
        paint();
      }
    } else if (line) {
      const k = `${line.dataset.a} ${line.dataset.b}`;
      if (G.lit !== k) G.shut = false;
      G.lit = k;
      G.pointer = where(event);
      paint();
    }
  });
  document.addEventListener('pointerout', (event) => {
    if (!onGraph() || G.grip) return;
    const node = event.target.closest?.('svg.graph-drawing g.node');
    const line = event.target.closest?.('svg.graph-drawing g.line');
    const to = event.relatedTarget;
    if (node && !(to && node.contains(to))) {
      G.focus = null;
      paint();
    } else if (line && !(to && line.contains(to))) {
      G.lit = null;
      paint();
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!onGraph() || event.button) return;
    const node = event.target.closest?.('svg.graph-drawing g.node');
    if (node) {
      const b = G.sim.bodies.find((x) => x.id === node.dataset.id);
      if (!b) return;
      const [x, y] = where(event);
      G.grip = { id: b.id, dx: b.x - x, dy: b.y - y, x, y, moved: false };
      G.focus = b.id;
      try {
        node.setPointerCapture(event.pointerId);
      } catch {
        // no such pointer
      }
      paint();
      return;
    }
    const svg = event.target.closest?.('svg.graph-drawing');
    if (svg && G.zoom.k > 1) {
      G.pan = { x: event.clientX, y: event.clientY, from: G.zoom };
      try {
        svg.setPointerCapture(event.pointerId);
      } catch {
        // no such pointer
      }
    }
  });
  document.addEventListener('pointermove', (event) => {
    if (!onGraph()) return;
    const grip = G.grip;
    if (grip) {
      const [x, y] = where(event);
      if (!grip.moved && Math.hypot(x - grip.x, y - grip.y) / unit() < 4) return;
      grip.moved = true;
      G.held = grip.id;
      drag(G.sim, grip.id, x + grip.dx, y + grip.dy);
      paint();
      run();
      return;
    }
    const pan = G.pan;
    if (pan) {
      if (!G.panning && Math.hypot(event.clientX - pan.x, event.clientY - pan.y) < 4) return;
      G.panning = true;
      G.lit = null;
      const k = unit();
      G.zoom = within(
        { k: pan.from.k, x: pan.from.x - (event.clientX - pan.x) * k, y: pan.from.y - (event.clientY - pan.y) * k },
        G.sim.width,
        G.sim.height,
      );
      paint();
      return;
    }
    const line = event.target.closest?.('svg.graph-drawing g.line');
    if (line && G.lit) {
      G.pointer = where(event);
      tipPaint();
    }
  });
  const up = () => {
    if (!onGraph()) return;
    const grip = G.grip;
    if (grip) {
      G.grip = null;
      G.held = null;
      if (!grip.moved) G.shut = true;
      else drop(G.sim);
      paint();
      run();
    }
    if (G.pan) {
      G.pan = null;
      G.panning = false;
      paint();
    }
  };
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
  document.addEventListener('dblclick', (event) => {
    if (!onGraph()) return;
    const node = event.target.closest?.('svg.graph-drawing g.node');
    const b = node && G.sim.bodies.find((x) => x.id === node.dataset.id);
    if (!b?.pin) return;
    release(G.sim, b.id);
    run();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && onGraph() && tip()) {
      G.shut = true;
      paint();
    }
  });

  // The controls go into the address, as the web UI's do (Back keeps them).
  function go(changes) {
    const q = { ...ui.route.query, ...changes };
    for (const k of Object.keys(q)) if (q[k] === null || q[k] === '') delete q[k];
    const s = new URLSearchParams(q).toString();
    location.hash = `#/graph${s ? `?${s}` : ''}`;
  }
  function applyTyped() {
    clearTimeout(G.typing);
    const t = ui.graphTyped;
    if (!t) return;
    const c = controls();
    if (t.match.trim() === c.match && t.days.trim() === c.days) return;
    ui.graphTyped = null;
    go({ match: t.match.trim() || null, days: t.days.trim() || null });
  }
  document.addEventListener('input', (event) => {
    const el = event.target;
    const which = el?.dataset?.graph;
    if (which !== 'match' && which !== 'days') return;
    const c = controls();
    ui.graphTyped = { match: c.match, days: c.days, ...ui.graphTyped, [which]: el.value };
    clearTimeout(G.typing);
    G.typing = setTimeout(applyTyped, 1000);
  });
  document.addEventListener('keydown', (event) => {
    const which = event.target?.dataset?.graph;
    if (event.key === 'Enter' && (which === 'match' || which === 'days')) applyTyped();
  });
  document.addEventListener('change', (event) => {
    const el = event.target;
    const which = el?.dataset?.graph;
    if (which === 'size') go({ size: sizeOf(el.value) === 'all' ? null : el.value });
    else if (which === 'unregistered') go({ unregistered: el.checked ? '1' : null });
  });

  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    if (!onGraph() || window.innerWidth === width) return;
    width = window.innerWidth;
    G.pending = true;
    AC.render('route');
  });

  // Its two buttons: main.js has no action of these names, so it draws
  // nothing for them.
  document.addEventListener('click', (event) => {
    const el = event.target.closest?.('[data-act]');
    if (!el || ui.route.path !== 'graph') return;
    if (el.dataset.act === 'graph-refresh') {
      G.fresh++;
      ui.graphTyped = null;
      AC.render('action');
    } else if (el.dataset.act === 'graph-reset-zoom') {
      G.zoom = { k: 1, x: 0, y: 0 };
      paint();
    }
  });

  AC.pages.graph = page;
  AC.graph = {
    page,
    drawBody,
    stop,
    refresh() {
      G.fresh++;
      ui.graphTyped = null;
    },
    resetZoom() {
      G.zoom = { k: 1, x: 0, y: 0 };
      paint();
    },
    // for the browser checks: what lies where
    state: () => G,
  };
})();
