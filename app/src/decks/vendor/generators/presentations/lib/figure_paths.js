'use strict';

// Shared editable Bézier paths. Coordinates are in figure units, increasing downwards.
function path(points, options = {}) {
  return { t: 'path', points, line: options.line === undefined ? options.color || '1A1A1A' : options.line,
    fill: options.fill, w: options.w || 1.5, dash: options.dash, arrow: options.arrow };
}

function transform(points, X, Y) {
  return points.map(p => {
    if (p.close) return p;
    const q = { ...p, x: X(p.x), y: Y(p.y) };
    if (p.curve) q.curve = { type: 'cubic', x1: X(p.curve.x1), y1: Y(p.curve.y1),
      x2: X(p.curve.x2), y2: Y(p.curve.y2) };
    return q;
  });
}

function bounds(points) {
  const xs = [], ys = [];
  for (const p of points) {
    if (p.close) continue;
    xs.push(p.x); ys.push(p.y);
    if (p.curve) { xs.push(p.curve.x1, p.curve.x2); ys.push(p.curve.y1, p.curve.y2); }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function segments(points) {
  const out = [];
  let prev, start;
  for (const p of points) {
    if (!prev || p.moveTo) { prev = start = p; continue; }
    const end = p.close ? start : p;
    if (p.curve) {
      const { x1, y1, x2, y2 } = p.curve;
      let from = prev;
      for (let i = 1; i <= 64; i++) {
        const t = i / 64, u = 1 - t;
        const at = (a, b, c, d) => u ** 3 * a + 3 * u ** 2 * t * b + 3 * u * t ** 2 * c + t ** 3 * d;
        const to = { x: at(prev.x, x1, x2, p.x), y: at(prev.y, y1, y2, p.y) };
        out.push([from.x, from.y, to.x, to.y]); from = to;
      }
    } else out.push([prev.x, prev.y, end.x, end.y]);
    prev = end;
  }
  return out;
}

function arcPoints(cx, cy, rx, ry, start, end) {
  const count = Math.max(1, Math.ceil(Math.abs(end - start) / (Math.PI / 2)));
  const sweep = (end - start) / count;
  const at = a => ({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  const points = [at(start)];
  for (let i = 0; i < count; i++) {
    const a = start + sweep * i, b = a + sweep, p = points.at(-1), q = at(b);
    const k = 4 / 3 * Math.tan(sweep / 4);
    q.curve = { type: 'cubic', x1: p.x - k * rx * Math.sin(a), y1: p.y + k * ry * Math.cos(a),
      x2: q.x + k * rx * Math.sin(b), y2: q.y - k * ry * Math.cos(b) };
    points.push(q);
  }
  return points;
}

// closed: the last point repeats the first, and the curve runs smoothly through the join.
function smooth(points, closed) {
  const q = closed ? [points.at(-2), ...points, points[1]] : [points[0], ...points, points.at(-1)];
  const result = [{ x: points[0][0], y: points[0][1] }];
  for (let i = 1; i < q.length - 2; i++) {
    const [a, b, c, d] = q.slice(i - 1, i + 3);
    result.push({ x: c[0], y: c[1], curve: { type: 'cubic',
      x1: b[0] + (c[0] - a[0]) / 6, y1: b[1] + (c[1] - a[1]) / 6,
      x2: c[0] - (d[0] - b[0]) / 6, y2: c[1] - (d[1] - b[1]) / 6 } });
  }
  return result;
}

module.exports = { path, transform, bounds, segments, arcPoints, smooth };
