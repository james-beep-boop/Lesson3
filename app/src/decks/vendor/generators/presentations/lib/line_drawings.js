'use strict';
// Line drawings for teacher handouts (mostly biology) that no parametric figure family covers: black outlines built from the figure primitives
// (line / ell / rect / text), so every stroke stays an editable Word shape.
//   {"family":"drawing","spec":{"drawing":"tilapia"}, "width":450, "tall":300}
// Drawings carry labels only where the sheet is a labelled reference. No measurements are drawn:
// these are schematics, not scale drawings.

const paths = require('./figure_paths');
const { parts: MAIZE } = require('./maize_outline');

const INK = '1A1A1A', GREY = '7A7A7A';

function sheet() {
  const shapes = [];
  const line = (x1, y1, x2, y2, o = {}) => shapes.push({ t: 'line', x1, y1, x2, y2, color: o.color || INK, w: o.w || 1.25, dash: o.dash, arrow: o.arrow });
  const poly = (pts, o = {}) => {
    const q = o.close ? pts.concat([pts[0]]) : pts;
    for (let i = 1; i < q.length; i++) line(q[i - 1][0], q[i - 1][1], q[i][0], q[i][1], { ...o, arrow: i === q.length - 1 ? o.arrow : undefined });
  };
  // ['M',x,y] ['L',x,y] ['C',x1,y1,x2,y2,x,y] ['Z'], flat list
  const path = (d, o = {}) => {
    const tok = d.trim().split(/[\s,]+/);
    let i = 0;
    const points = [], num = () => Number(tok[i++]);
    while (i < tok.length) {
      const c = tok[i++];
      if (c === 'M' || c === 'L') points.push({ x: num(), y: num(), moveTo: c === 'M' });
      else if (c === 'C') {
        const curve = { type: 'cubic', x1: num(), y1: num(), x2: num(), y2: num() };
        points.push({ x: num(), y: num(), curve });
      } else if (c === 'Z') points.push({ close: true });
      else throw new Error(`path: unknown command ${c}`);
    }
    shapes.push(paths.path(points, o));
  };
  const ell = (cx, cy, rx, ry = rx, o = {}) => shapes.push({ t: 'ell', cx, cy, rx, ry, fill: o.fill, line: o.line === undefined ? INK : o.line, w: o.w || 1.25 });
  const dot = (x, y, r = 0.9) => ell(x, y, r, r, { fill: INK, w: 0.5 });
  const rect = (x, y, w, h, o = {}) => shapes.push({ t: 'rect', x, y, w, h, fill: o.fill, line: o.line === undefined ? INK : o.line, w_: o.w || 1.25, r: o.r });
  const text = (x, y, s, o = {}) => shapes.push({ t: 'text', x, y, text: s, pt: o.pt || 10, bold: !!o.bold, color: o.color || INK, align: o.align || 'c', wu: o.wu || 70 });
  // leader line from the structure (px,py) to a label at (tx,ty); side 'l' = text to the right of the line end
  const label = (px, py, tx, ty, s, side = 'l', o = {}) => {
    // a centred label stops the leader short of the words
    line(px, py, tx, side === 'c' ? ty + (py > ty ? 10 : -10) : ty, { w: 0.6, color: GREY });
    dot(px, py, 0.8);
    text(tx + (side === 'l' ? 4 : side === 'r' ? -4 : 0), ty, s, { ...o, align: side });
  };
  return { shapes, line, poly, path, ell, dot, rect, text, label };
}

const done = (s, w, h) => ({ w, h, shapes: s.shapes, errors: [] });

function knifeEdges() {
  const s = sheet();
  for (const [x, half, title, width] of [[65, 0.7, 'Sharp knife', '0.1 mm'], [195, 7, 'Blunt knife', '1 mm']]) {
    s.text(x, 8, title, { bold: true, pt: 16 });
    s.line(x, 19, x, 42, { w: 2, arrow: true });
    s.text(x + 24, 28, '40 N', { pt: 14 });
    s.poly([[x - 17, 48], [x + 17, 48], [x + half, 75], [x - half, 75]], { close: true, w: 2 });
    s.ell(x, 96, 29, 21, { w: 1.35 });
    s.line(x - half, 75, x - 16, 80, { w: 1 });
    s.line(x + half, 75, x + 16, 80, { w: 1 });
    s.line(x - 16, 80, x - 16, 84, { w: 1 });
    s.line(x + 16, 80, x + 16, 84, { w: 1 });
    s.text(x, 129, width, { pt: 15, bold: true });
  }
  return done(s, 260, 139);
}

function kenyaFlag() {
  const s = sheet(), border = '111111';
  s.rect(10, 10, 180, 36, { fill: border, line: border });
  s.rect(10, 46, 180, 6, { fill: 'FFFFFF', line: null });
  s.rect(10, 52, 180, 36, { fill: 'BB0000', line: null });
  s.rect(10, 88, 180, 6, { fill: 'FFFFFF', line: null });
  s.rect(10, 94, 180, 36, { fill: '006600', line: border });
  for (const dir of [-1, 1]) {
    const x = v => 100 + dir * v;
    s.line(x(29), 32, x(-29), 108, { color: 'FFFFFF', w: 2 });
    s.poly([[x(29), 29], [x(25), 36], [x(32), 35]], { close: true, color: 'FFFFFF', w: 1.4 });
  }
  for (let y = 24; y <= 116; y += 1) {
    const f = (y - 70) / 46;
    const half = 14 * Math.sqrt(Math.max(0, 1 - f * f));
    s.line(100 - half, y, 100 + half, y, { w: 2, color: border });
    s.line(100 - half * 0.63, y, 100 + half * 0.63, y, { w: 1.25, color: 'BB0000' });
  }
  s.line(100, 29, 100, 62, { w: 1.5, color: 'FFFFFF' });
  s.ell(100, 70, 2.5, 6, { fill: 'FFFFFF', line: null });
  s.line(100, 78, 100, 111, { w: 1.5, color: 'FFFFFF' });
  return { ...done(s, 200, 140), preserveColour: true };
}

// ---------------------------------------------------------------- fish and mosquito
function tilapia() {
  const s = sheet();
  // body outline: blunt head on the left, narrow tail stalk on the right
  s.path('M 14 62 C 22 44 44 26 78 24 C 116 22 146 40 168 54 C 172 57 176 58 180 56');
  s.path('M 14 62 C 16 66 20 68 26 70 C 44 86 66 98 96 96 C 128 94 150 78 168 70 C 172 68 176 68 180 70');
  s.path('M 180 56 C 190 48 200 40 212 36 C 206 52 206 74 212 90 C 200 86 190 78 180 70');       // tail fin
  s.path('M 184 58 L 204 46 M 185 63 L 205 63 M 184 68 L 204 80', { w: 0.6 });
  // long dorsal fin: spiny front part, rounded soft rear part
  s.path('M 58 28 L 62 12 L 68 23 L 74 8 L 80 22 L 87 9 L 92 23 L 100 11 L 104 25 L 112 15 L 116 30 C 128 18 146 26 148 44');
  s.path('M 118 92 C 128 108 146 104 150 82');                     // anal fin
  s.path('M 130 93 L 136 102 M 138 89 L 145 97', { w: 0.6 });
  s.path('M 62 90 C 60 104 68 112 80 108 C 78 102 76 98 74 94');   // pelvic fin
  s.path('M 60 66 C 72 62 86 66 92 76 C 80 80 68 78 60 72');       // pectoral fin
  s.path('M 64 68 L 84 74 M 63 71 L 78 76', { w: 0.6 });
  // head: eye, mouth, gill cover
  s.ell(34, 52, 6.5); s.dot(34, 52, 2.6);
  s.path('M 14 62 C 20 62 26 64 30 68');
  s.path('M 50 33 C 62 46 63 70 48 88');                           // edge of the gill cover
  s.path('M 44 40 C 52 52 52 68 42 80', { w: 0.6 });
  // overlapping scales along the side
  for (let row = 0; row < 5; row++) for (let col = 0; col < 8; col++) {
    const x = 74 + col * 11 + (row % 2) * 5.5, y = 38 + row * 10;
    const inFin = x < 96 && y > 58 && y < 82;
    const inside = y > 28 + Math.max(0, x - 100) * 0.4 && y < 90 - Math.max(0, x - 110) * 0.45;
    if (inside && !inFin && x < 164) s.path(`M ${x} ${y - 4.5} C ${x + 6} ${y - 3} ${x + 6} ${y + 3} ${x} ${y + 4.5}`, { w: 0.7 });
  }
  return done(s, 224, 118);
}

function mosquito() {
  const s = sheet();
  // seen from above, head at the left
  s.ell(46, 80, 9, 9);                                             // head
  s.ell(42, 73.5, 3.4, 3); s.ell(42, 86.5, 3.4, 3);                // eyes
  s.path('M 37 80 L 6 80', { w: 2.2 });                            // proboscis
  s.path('M 38 77 L 12 74 M 38 83 L 12 86', { w: 1.2 });           // palps (as long as the proboscis in Anopheles)
  s.path('M 46 71 C 40 58 30 50 16 46 M 46 89 C 40 102 30 110 16 114');  // antennae
  for (const [x, y] of [[38, 62], [30, 55], [22, 50]]) { s.line(x, y, x - 4, y + 3, { w: 0.6 }); s.line(x, y, x + 1, y - 5, { w: 0.6 }); s.line(x, 160 - y, x - 4, 157 - y, { w: 0.6 }); s.line(x, 160 - y, x + 1, 165 - y, { w: 0.6 }); }
  s.ell(70, 80, 17, 13);                                           // thorax
  s.path('M 86 75 C 106 70 150 72 172 78 C 176 79 176 81 172 82 C 150 88 106 90 86 85');   // abdomen
  for (const x of [100, 114, 128, 142, 156]) s.path(`M ${x} ${73.5 + (x > 140 ? 2 : 0)} C ${x + 3} 78 ${x + 3} 82 ${x} ${86.5 - (x > 140 ? 2 : 0)}`, { w: 0.7 });
  for (const m of [1, -1]) {
    const Y = y => 80 + m * y;
    // one pair of long narrow wings, from the thorax
    s.path(`M 74 ${Y(-11)} C 92 ${Y(-40)} 128 ${Y(-52)} 158 ${Y(-50)} C 168 ${Y(-49)} 168 ${Y(-40)} 158 ${Y(-36)} C 132 ${Y(-26)} 100 ${Y(-16)} 82 ${Y(-9)}`);
    s.path(`M 78 ${Y(-11)} C 104 ${Y(-30)} 134 ${Y(-42)} 162 ${Y(-45)} M 80 ${Y(-10)} C 108 ${Y(-24)} 134 ${Y(-32)} 156 ${Y(-37)}`, { w: 0.5 });
    // three jointed legs on this side, all from the thorax
    s.poly([[62, Y(11)], [50, Y(30)], [32, Y(44)], [14, Y(58)]]);
    s.poly([[72, Y(13)], [78, Y(38)], [96, Y(56)], [108, Y(72)]]);
    s.poly([[80, Y(11)], [112, Y(32)], [146, Y(52)], [186, Y(68)]]);
  }
  return done(s, 196, 160);
}

// ---------------------------------------------------------------- animal cell
const CELL_EDGE = 'M 44 40 C 80 12 130 26 172 18 C 226 8 290 30 296 84 C 302 128 318 168 270 196 C 232 220 190 196 142 208 C 92 222 30 206 24 160 C 18 126 4 112 16 82 C 22 64 30 52 44 40 Z';
function animalCellOutline() {
  const s = sheet();
  s.path(CELL_EDGE, { w: 2 });
  return done(s, 320, 224);
}

function mitochondrionAt(s, cx, cy, k = 1) {
  s.ell(cx, cy, 24 * k, 13 * k);
  s.path(`M ${cx - 17 * k} ${cy} L ${cx - 12 * k} ${cy - 7 * k} L ${cx - 7 * k} ${cy + 5 * k} L ${cx - 2 * k} ${cy - 7 * k} L ${cx + 3 * k} ${cy + 6 * k} L ${cx + 8 * k} ${cy - 7 * k} L ${cx + 13 * k} ${cy + 5 * k} L ${cx + 17 * k} ${cy - 1 * k}`, { w: 0.8 });
}

function animalCellLabelled() {
  const s = sheet();
  const X = 110;                                                   // room for the labels on the left
  const P = d => { let isX = true; return d.replace(/-?\d+(\.\d+)?/g, n => { const v = isX ? +n + X : +n; isX = !isX; return v; }); };
  s.path(P(CELL_EDGE), { w: 2 });
  // nucleus with a double envelope and a nucleolus
  s.ell(X + 128, 104, 40, 36, { w: 1.5 }); s.ell(X + 128, 104, 36, 32, { w: 1 });
  s.ell(X + 116, 96, 10, 10, { fill: '555555' });
  // rough ER: membranes beside the nucleus, studded with ribosomes
  for (const dy of [0, 9, 18]) {
    s.path(P(`M 174 ${76 + dy} C 184 ${70 + dy} 196 ${82 + dy} 208 ${76 + dy}`));
    for (const [x, y] of [[178, 73], [188, 74], [197, 78], [205, 76]]) s.dot(X + x, y + dy - 0.6, 1.1);
  }
  // smooth ER: curved tubes, no dots, joined to the rough ER
  s.path(P('M 208 94 C 224 98 214 112 230 116 C 246 118 244 130 258 130'));
  s.path(P('M 204 98 C 214 106 208 118 226 123 C 240 126 240 136 254 137'));
  s.path(P('M 258 130 C 263 131 260 138 254 137'));
  // free ribosomes
  for (const [x, y] of [[84, 70], [90, 76], [80, 80], [166, 150], [172, 156], [69, 152], [76, 158]]) s.dot(X + x, y, 1.3);
  // Golgi: a stack of curved flattened sacs
  for (const [dy, a] of [[0, 26], [8, 30], [16, 26], [24, 20]]) s.path(P(`M ${96 - a} ${168 + dy} C ${90} ${158 + dy} ${102} ${158 + dy} ${96 + a} ${168 + dy} C ${104} ${163 + dy} ${88} ${163 + dy} ${96 - a} ${168 + dy} Z`), { w: 0.9 });
  mitochondrionAt(s, X + 232, 62); mitochondrionAt(s, X + 204, 176); mitochondrionAt(s, X + 58, 56, 0.85);
  // lysosomes: small round sacs marked with short strokes
  for (const [x, y] of [[258, 162], [150, 186]]) {
    s.ell(X + x, y, 10, 10);
    for (const [dx, dy] of [[-5, -3], [1, -5], [3, 1], [-3, 3], [1, 5]]) s.line(X + x + dx, y + dy, X + x + dx + 3, y + dy + 1.5, { w: 1 });
  }
  // small empty vacuoles
  for (const [x, y, r] of [[52, 100, 8], [262, 98, 9], [176, 36, 7]]) s.ell(X + x, y, r, r);
  // centrioles: two short cylinders at right angles
  s.rect(X + 70, 122, 22, 10); s.ell(X + 92, 127, 3, 5);
  s.rect(X + 96, 134, 10, 20); s.ell(X + 101, 134, 5, 3);
  for (const y of [125, 129]) s.line(X + 70, y, X + 92, y, { w: 0.5 });
  for (const x of [99, 103]) s.line(X + x, 137, X + x, 154, { w: 0.5 });
  const L = 92, R = X + 340;
  s.label(X + 18, 76, L, 30, 'Cell membrane', 'r', { wu: 90 });
  s.label(X + 41, 97, L, 66, 'Small vacuole', 'r', { wu: 90 });
  s.label(X + 90, 95, L, 100, 'Cytoplasm', 'r', { wu: 90 });
  s.label(X + 74, 127, L, 132, 'Centrioles', 'r', { wu: 90 });
  s.label(X + 66, 170, L, 176, 'Golgi apparatus', 'r', { wu: 90 });
  s.label(X + 116, 96, X + 100, 6, 'Nucleolus', 'r', { wu: 80 });
  s.label(X + 140, 80, X + 150, 6, 'Nucleus', 'l', { wu: 60 });
  s.label(X + 232, 55, R, 28, 'Mitochondrion', 'l', { wu: 90 });
  s.label(X + 165, 104, R, 52, 'Nuclear envelope', 'l', { wu: 90 });
  s.label(X + 196, 86.5, R, 78, 'Rough ER', 'l', { wu: 90 });
  s.label(X + 244, 128, R, 120, 'Smooth ER', 'l', { wu: 90 });
  s.label(X + 263, 164, R, 154, 'Lysosome', 'l', { wu: 90 });
  s.label(X + 172, 156, R, 208, 'Ribosomes', 'l', { wu: 90 });
  return done(s, R + 94, 224);
}

// ---------------------------------------------------------------- specialised animal cells
function redBloodCell() {
  const s = sheet();
  s.ell(70, 62, 42, 42, { w: 1.75 }); s.ell(70, 62, 19, 19, { w: 0.6, line: GREY });
  s.path('M 206 34 C 224 34 224 56 240 56 C 256 56 256 34 274 34 C 292 34 292 90 274 90 C 256 90 256 68 240 68 C 224 68 224 90 206 90 C 188 90 188 34 206 34 Z', { w: 1.75 });
  s.text(70, 120, 'Face view'); s.text(240, 120, 'Side view (cut through)', { wu: 140 });
  s.label(240, 56, 170, 14, 'Thin middle', 'r', { wu: 80 });
  s.label(276, 40, 298, 14, 'Thick rim', 'l', { wu: 60 });
  s.label(95, 62, 134, 62, 'No nucleus', 'l', { wu: 60 });
  return done(s, 360, 130);
}
function nerveCell() {
  const s = sheet();
  s.path('M 40 52 C 48 46 62 46 66 56 C 74 60 76 66 68 70 C 66 82 52 86 46 76 C 34 76 30 66 38 62 C 32 58 34 52 40 52 Z', { w: 1.5 });
  s.ell(52, 64, 7);
  s.path('M 40 52 L 26 34 L 14 30 M 26 34 L 24 20 M 36 62 L 16 62 L 6 52 M 16 62 L 6 74 M 46 76 L 34 94 L 18 98 M 34 94 L 34 108 M 58 48 L 62 28 L 54 16 M 62 28 L 76 20');
  s.path('M 74 63 L 306 63 M 74 68 L 306 68');
  for (const x of [88, 142, 196, 250]) s.rect(x, 58, 46, 15, { r: true, fill: 'FFFFFF' });
  s.path('M 306 65 L 326 46 M 306 65 L 332 65 M 306 65 L 326 86');
  for (const [x, y] of [[328, 44], [335, 65], [328, 88]]) s.ell(x, y, 3.5);
  s.label(52, 79, 70, 112, 'Cell body', 'l', { wu: 60 });
  s.label(52, 63, 100, 30, 'Nucleus', 'l', { wu: 50 });
  s.label(20, 32, 22, 6, 'Dendrites', 'c', { wu: 60 });
  s.label(165, 58, 165, 36, 'Myelin sheath', 'c', { wu: 90 });
  s.label(239, 67, 239, 100, 'Axon', 'c', { wu: 40 });
  s.label(330, 88, 300, 112, 'Axon terminals', 'c', { wu: 90 });
  return done(s, 350, 122);
}
function muscleCell() {
  const s = sheet();
  s.path('M 20 40 C 70 30 250 30 320 40 C 334 46 334 78 320 84 C 250 94 70 94 20 84 C 6 78 6 46 20 40 Z', { w: 1.75 });
  for (const y of [48, 62, 76]) s.line(18, y, 322, y, { w: 0.8 });
  for (const x of [60, 150, 240]) s.ell(x, 40, 14, 5, { fill: '9A9A9A' });
  for (const [x, y] of [[40, 55], [96, 69], [130, 55], [176, 69], [206, 55], [262, 69], [296, 55], [70, 83], [230, 83]]) mitochondrionAt(s, x, y, 0.4);
  s.label(150, 38, 150, 12, 'Nuclei (more than one)', 'c', { wu: 130 });
  s.line(60, 38, 135, 16, { w: 0.6, color: GREY }); s.line(240, 38, 165, 16, { w: 0.6, color: GREY });
  s.label(115, 76, 90, 110, 'Myofilaments', 'c', { wu: 90 });
  s.label(262, 69, 262, 110, 'Mitochondrion', 'c', { wu: 90 });
  return done(s, 340, 118);
}
function spermCell() {
  const s = sheet();
  s.path('M 30 50 C 30 34 58 30 74 42 C 80 46 80 54 74 58 C 58 70 30 66 30 50 Z', { w: 1.75 });
  s.ell(54, 50, 16, 11);
  s.path('M 44 35 C 34 40 34 60 44 65', { w: 0.8 });
  s.path('M 77 44 L 126 46 L 126 54 L 77 56', { w: 1.5 });
  for (let x = 82; x <= 118; x += 9) mitochondrionAt(s, x + 2, 50, 0.19);
  s.path('M 126 50 C 160 50 170 24 200 40 C 230 56 240 76 270 62 C 290 52 306 40 330 46', { w: 1.75 });
  s.label(54, 45, 40, 10, 'Head with nucleus', 'c', { wu: 110 });
  s.label(100, 55, 100, 86, 'Midpiece with mitochondria', 'c', { wu: 150 });
  s.label(270, 62, 260, 90, 'Flagellum (tail)', 'c', { wu: 100 });
  return done(s, 340, 100);
}
function eggCell() {
  const s = sheet();
  s.ell(90, 78, 66, 66, { w: 1.5 }); s.ell(90, 78, 56, 56, { w: 1.5 });
  s.ell(104, 62, 14, 14); s.dot(108, 58, 3.5);
  for (const [x, y] of [[60, 50], [70, 78], [56, 94], [84, 102], [112, 96], [124, 80], [72, 36], [92, 44], [94, 82], [46, 74], [106, 116], [72, 116], [130, 100]]) s.ell(x, y, 3.2);
  s.label(104, 56, 180, 30, 'Nucleus', 'l', { wu: 60 });
  s.label(112, 96, 180, 86, 'Cytoplasm with food store', 'l', { wu: 140 });
  s.label(128, 132, 180, 134, 'Outer layer', 'l', { wu: 70 });
  return done(s, 320, 150);
}
function neutrophil() {
  const s = sheet();
  s.path('M 60 20 C 90 6 112 26 134 28 C 160 30 160 64 144 78 C 132 92 140 116 108 120 C 84 124 74 106 48 110 C 20 112 14 88 24 72 C 34 58 16 40 34 28 C 42 22 50 25 60 20 Z', { w: 1.75 });
  // one nucleus in three lobes joined by thin strands
  s.ell(56, 56, 15, 18, { fill: 'C8C8C8' }); s.ell(96, 42, 17, 13, { fill: 'C8C8C8' }); s.ell(104, 84, 16, 16, { fill: 'C8C8C8' });
  s.path('M 68 47 L 81 43 M 70 50 L 82 47 M 101 55 L 104 68 M 106 54 L 109 68');
  for (const [x, y] of [[44, 34], [70, 26], [120, 40], [140, 56], [128, 68], [80, 68], [68, 86], [42, 90], [54, 100], [124, 104], [90, 108], [36, 70], [134, 86], [116, 60]]) s.ell(x, y, 3.4);
  s.label(96, 36, 180, 18, 'Lobed nucleus', 'l', { wu: 90 });
  s.label(140, 56, 180, 56, 'Lysosomes', 'l', { wu: 70 });
  s.label(134, 98, 180, 100, 'Flexible cell membrane', 'l', { wu: 130 });
  return done(s, 318, 128);
}

// ---------------------------------------------------------------- plant cell sketches for matching cards
function rootHairCell() {
  const s = sheet();
  s.path('M 10 12 L 52 12 L 52 38 C 74 38 112 36 128 40 C 138 42 138 52 128 54 C 112 58 74 56 52 56 L 52 84 L 10 84 Z', { w: 1.75 });
  s.ell(24, 26, 7);
  s.ell(31, 58, 15, 19, { w: 0.8 });                               // large vacuole
  return done(s, 144, 96);
}
function rootHairInRoot() {
  const s = sheet();
  const wall = '486D39', fill = 'E9F1D8';
  s.rect(28, 18, 97, 141, { fill: 'F7FAEF', line: null });
  s.rect(125, 18, 137, 141, { fill: 'FAF4EC', line: null });
  for (const y of [23, 67, 111]) {
    s.rect(35, y, 43, 43, { fill, line: wall, r: 3 });
    if (y !== 67) s.rect(78, y, 47, 43, { fill, line: wall, r: 3 });
  }
  for (const [x, y, rx, ry] of [[144, 43, 6, 4], [170, 55, 8, 5], [214, 49, 6, 4], [145, 132, 7, 4],
    [175, 119, 6, 4], [204, 129, 8, 5], [247, 120, 7, 5], [238, 59, 7, 5]]) {
    s.ell(x, y, rx, ry, { fill: 'DFC8AB', line: 'A68565', w: 0.65 });
  }
  s.path('M 78 68 L 123 68 C 126 76 132 79 146 80 L 217 80 C 235 80 235 97 217 97 L 146 97 C 132 97 127 100 123 110 L 78 110 Z',
    { fill: 'CFE9BB', color: wall, w: 1.65 });
  s.ell(100, 89, 6.5, 4.5, { fill: '80549B', line: '62387F', w: 0.8 });
  s.text(65, 10, 'Root tissue', { pt: 16, bold: true });
  s.text(204, 10, 'Soil', { pt: 16, bold: true });
  s.label(213, 80, 226, 69, 'Root hair', 'l', { pt: 14 });
  s.label(125, 115, 142, 152, 'Root surface', 'l', { pt: 14 });
  return done(s, 302, 163);
}
function guardCells() {
  const s = sheet();
  for (const m of [1, -1]) {
    const X = x => 72 + m * x;
    s.path(`M ${X(0)} 12 C ${X(30)} 2 ${X(50)} 22 ${X(50)} 48 C ${X(50)} 74 ${X(30)} 94 ${X(0)} 84 C ${X(4)} 76 ${X(10)} 66 ${X(10)} 48 C ${X(10)} 30 ${X(4)} 20 ${X(0)} 12 Z`, { w: 1.75 });
    for (const [x, y] of [[24, 22], [38, 38], [38, 60], [24, 74], [21, 36], [21, 62]]) s.ell(X(x), y, 4.2, 3, { fill: 'B0B0B0', w: 0.7 });
    s.dot(X(31), 49, 4);
  }
  return done(s, 144, 96);
}
function stomaComparison() {
  const s = sheet();
  for (const [cx, gap, caption] of [[65, 12, 'Open stoma'], [190, 0, 'Closed stoma']]) {
    for (const side of [-1, 1]) {
      const x = offset => cx + side * offset;
      s.path(`M ${cx} 10 C ${x(30)} 8 ${x(47)} 21 ${x(47)} 42 C ${x(47)} 63 ${x(30)} 77 ${cx} 74 C ${x(gap)} 59 ${x(gap)} 25 ${cx} 10 Z`, { w: 1.75 });
      for (const [dx, y] of [[20, 20], [36, 31], [37, 52], [24, 63]]) s.ell(x(dx), y, 3.5, 2.5, { w: 0.8 });
      s.ell(x(27), 42, 4, 4, { w: 1.15 });
    }
    s.text(cx, 86, caption, { pt: 16, bold: true, wu: 60 });
  }
  return done(s, 255, 96);
}
function pollenGrain() {
  const s = sheet();
  s.ell(72, 48, 33, 33, { w: 1.5 }); s.ell(72, 48, 27, 27, { w: 1.5 });
  for (let i = 0; i < 18; i++) {
    const a = i * Math.PI / 9, p = (r, d) => [72 + r * Math.cos(a + d), 48 + r * Math.sin(a + d)];
    s.poly([p(33, -0.09), p(42, 0), p(33, 0.09)]);
  }
  s.ell(64, 44, 6); s.ell(82, 56, 5);
  return done(s, 144, 96);
}
function palisadeCell() {
  const s = sheet();
  s.rect(50, 4, 44, 90, { r: true, w: 1.75 });
  s.rect(62, 24, 20, 50, { r: true, w: 0.8 });
  for (const [x, y] of [[56, 14], [68, 11], [80, 13], [88, 24], [56, 30], [56, 46], [88, 40], [88, 56], [56, 62], [56, 78], [88, 72], [68, 84], [81, 85]]) s.ell(x, y, 4.5, 3.4, { fill: 'B0B0B0' });
  return done(s, 144, 98);
}

// ---------------------------------------------------------------- maize plant (lib/maize_outline.js strokes)
function maizeStrokes(s, x0, y0, k) {
  const d = MAIZE.map(([cmd, ...v]) => `${cmd} ${v.map((n, i) => +((i % 2 ? y0 : x0) + n * k).toFixed(2)).join(' ')}`).join(' ');
  s.path(d, { w: 1.4 });
}
function maize() {
  const s = sheet();
  maizeStrokes(s, 0, 0, 3);
  return done(s, 300, 300);
}
function maizeLabelled() {
  const s = sheet();
  const k = 3, X = 90, P = (x, y) => [X + x * k, y * k];
  maizeStrokes(s, X, 0, k);
  const tag = (pt, tx, ty, words, side) => s.label(...P(...pt), tx, ty, words, side, { wu: 82 });
  tag([80, 17], X + 305, 40, 'Upper leaf', 'l');
  tag([51, 42], X + 305, 120, 'Stem', 'l');
  tag([75, 84], X + 305, 232, 'Soil', 'l');
  tag([50.2, 95], X + 305, 280, 'Roots', 'l');
  tag([40, 49], X - 4, 130, 'Developing cob', 'r');
  tag([20, 62], X - 4, 196, 'Mature leaf', 'r');
  return done(s, X + 390, 300);
}

// ---------------------------------------------------------------- gas exchange outlines (unlabelled)
function leafSection() {
  const s = sheet();
  s.line(10, 8, 310, 8, { w: 1.5 }); s.rect(10, 12, 300, 18);       // upper cuticle and epidermis
  for (let x = 40; x < 310; x += 30) s.line(x, 12, x, 30, { w: 1 });
  for (let x = 12; x <= 288; x += 23) {                             // palisade cells
    s.rect(x, 31, 21, 58, { r: true });
    for (const [dx, dy] of [[6, 9], [15, 20], [6, 33], [15, 45], [8, 51]]) s.ell(x + dx, 31 + dy, 3, 2.4, { w: 0.7 });
  }
  // spongy cells: irregular, with wide air spaces; none over the pore or guard cells
  for (const [x, y, rx, ry] of [[32, 104, 18, 12], [76, 114, 15, 14], [112, 100, 20, 10], [62, 138, 17, 10], [26, 134, 13, 13], [106, 130, 15, 14], [232, 102, 19, 11], [278, 112, 17, 14], [208, 128, 16, 14], [250, 136, 18, 11], [292, 140, 12, 11], [190, 102, 14, 11], [150, 97, 17, 8]]) s.ell(x, y, rx, ry);
  // lower epidermis, broken at the stoma
  s.rect(10, 152, 126, 18); s.rect(184, 152, 126, 18);
  for (const x of [36, 62, 88, 112, 208, 232, 258, 284]) s.line(x, 152, x, 170, { w: 1 });
  s.path('M 136 152 C 150 149 154 156 154 161 C 154 166 150 173 136 170 Z', { w: 1.5 });
  s.path('M 184 152 C 170 149 166 156 166 161 C 166 166 170 173 184 170 Z', { w: 1.5 });
  s.dot(144, 158, 2); s.dot(176, 158, 2);
  s.line(10, 174, 134, 174, { w: 1.5 }); s.line(186, 174, 310, 174, { w: 1.5 });   // lower cuticle
  s.line(10, 30, 10, 152, { w: 0.8 }); s.line(310, 30, 310, 152, { w: 0.8 });
  s.line(157, 200, 157, 143, { arrow: true, w: 1.5 }); s.line(163, 143, 163, 200, { arrow: true, w: 1.5 });
  return done(s, 320, 204);
}
function leafAndCell() {
  const leaf = leafSection();
  const cell = palisadeCell();
  const s = sheet();
  s.shapes.push(...leaf.shapes);
  for (const shape of cell.shapes) {
    const translated = { ...shape };
    for (const key of ['x', 'cx', 'x1', 'x2']) {
      if (key in translated) translated[key] += 298;
    }
    for (const key of ['y', 'cy', 'y1', 'y2']) {
      if (key in translated) translated[key] += 55;
    }
    s.shapes.push(translated);
  }
  s.text(160, 217, 'Leaf cross-section', { pt: 16, bold: true });
  s.text(370, 170, 'Palisade cell', { pt: 16, bold: true });
  return done(s, 420, 228);
}
function stemLenticel() {
  const s = sheet();
  // cork layer as rows of flat cells, pushed apart into one raised opening
  for (let i = 0; i < 6; i++) { s.rect(10 + i * 19, 46, 19, 9); s.rect(10 + i * 19, 55, 19, 9); s.rect(216 + i * 19, 46, 19, 9); s.rect(216 + i * 19, 55, 19, 9); }
  s.path('M 124 46 C 134 44 140 30 150 26 M 216 46 C 206 44 200 30 190 26', { w: 2 });
  s.path('M 124 64 C 136 66 142 72 150 82 M 216 64 C 204 66 198 72 190 82', { w: 1.5 });
  for (const [x, y] of [[155, 30], [169, 23], [183, 31], [146, 42], [162, 40], [178, 44], [194, 42], [137, 54], [153, 56], [169, 54], [186, 57], [202, 54], [147, 70], [163, 69], [179, 71], [193, 69], [158, 82], [174, 83]]) s.ell(x, y, 6.5, 5.5);
  // living cells below
  for (let i = 0; i < 8; i++) s.rect(10 + i * 40, 90, 40, 24, { r: true });
  return done(s, 340, 118);
}
function mangroveRoot() {
  const s = sheet();
  s.path('M 8 44 L 112 44 M 138 44 L 214 44 M 240 44 L 312 44', { dash: true });   // water line
  s.path('M 8 92 L 114 92 M 134 92 L 216 92 M 236 92 L 312 92', { w: 2 });          // mud surface
  for (const [x, y] of [[20, 104], [46, 118], [70, 102], [94, 126], [150, 108], [180, 124], [202, 104], [262, 108], [288, 124], [300, 102], [34, 140], [128, 142], [232, 140], [276, 144], [168, 146], [62, 144]]) s.line(x, y, x + 7, y, { w: 0.8 });
  // cable root running under the mud, with upward roots that taper to a blunt tip above the water
  s.path('M 14 126 C 60 132 92 130 112 124 C 116 100 118 50 120 24 C 122 16 128 16 130 24 C 132 50 134 100 137 122 C 160 126 190 126 214 122 C 218 100 220 54 222 34 C 224 26 228 26 230 34 C 232 54 234 100 238 122 C 264 128 290 130 308 128', { w: 1.75 });
  s.path('M 14 136 C 90 146 230 140 308 138', { w: 1.75 });
  for (const [x, y] of [[124, 30], [126, 54], [122, 72], [129, 84], [225, 40], [227, 62], [223, 80]]) s.dot(x, y, 1.2);
  return done(s, 320, 150);
}

// ---------------------------------------------------------------- chewing mouthparts (exploded view)
// Left and right are as seen on the page. Numbers match the lesson: 1 labrum, 2 left mandible,
// 3 right mandible, 4 left maxilla, 5 right maxilla, 6 labium, 7 hypopharynx.
function mouthparts(kind, names) {
  const s = sheet(), termite = kind === 'termite';
  const C = 210;
  // labrum
  if (termite) s.path(`M 180 14 C 196 6 224 6 240 14 C 240 36 236 58 ${C} 64 C 184 58 180 36 180 14 Z`, { w: 1.5 });
  else s.path(`M 170 14 C 190 6 230 6 250 14 C 256 34 250 52 232 58 C 222 60 214 54 ${C} 46 C 206 54 198 60 188 58 C 170 52 164 34 170 14 Z`, { w: 1.5 });
  // mandibles and maxillae, mirrored about the centre line
  for (const m of [1, -1]) {
    const X = x => C - m * x;
    if (termite) {
      // long jaw with one sharp apical tooth and smaller marginal teeth
      s.path(`M ${X(108)} 62 C ${X(122)} 72 ${X(118)} 110 ${X(92)} 126 C ${X(72)} 138 ${X(50)} 144 ${X(30)} 138 L ${X(50)} 130 L ${X(40)} 118 L ${X(62)} 112 L ${X(56)} 102 L ${X(70)} 96 L ${X(64)} 84 C ${X(66)} 76 ${X(72)} 68 ${X(76)} 62 Z`, { w: 1.5 });
    } else {
      // short broad jaw: cutting teeth at the tip, ridged grinding face near the base
      s.path(`M ${X(108)} 62 C ${X(126)} 80 ${X(122)} 116 ${X(94)} 132 C ${X(78)} 140 ${X(64)} 142 ${X(52)} 140 L ${X(56)} 130 L ${X(40)} 128 L ${X(50)} 118 L ${X(36)} 112 L ${X(52)} 104 L ${X(44)} 96 L ${X(62)} 94 C ${X(54)} 84 ${X(58)} 72 ${X(70)} 62 Z`, { w: 1.5 });
      s.path(`M ${X(62)} 94 L ${X(74)} 92 M ${X(59)} 86 L ${X(72)} 83 M ${X(60)} 78 L ${X(74)} 74`, { w: 0.9 });
    }
    // maxilla: base pieces, toothed inner lobe, hood-like outer lobe, five-segment palp
    s.path(`M ${X(116)} 178 L ${X(86)} 176 L ${X(82)} 194 L ${X(112)} 198 Z`);
    s.path(`M ${X(112)} 198 L ${X(82)} 194 L ${X(76)} 226 L ${X(106)} 232 Z`);
    s.path(`M ${X(82)} 196 C ${X(66)} 204 ${X(54)} 220 ${X(52)} 252 L ${X(60)} 244 L ${X(62)} 252 C ${X(70)} 236 ${X(74)} 228 ${X(78)} 218`, { w: 1.5 });
    s.path(`M ${X(78)} 226 C ${X(64)} 244 ${X(66)} 268 ${X(80)} 268 C ${X(92)} 268 ${X(96)} 248 ${X(94)} 230`, { w: 1.5 });
    const palp = [[108, 204], [124, 212], [134, 226], [140, 244], [142, 262], [142, 280]];
    for (let i = 0; i < 5; i++) {
      const [x1, y1] = palp[i], [x2, y2] = palp[i + 1], d = Math.hypot(x2 - x1, y2 - y1), nx = -(y2 - y1) / d * 4.5, ny = (x2 - x1) / d * 4.5;
      s.poly([[X(x1 + nx), y1 + ny], [X(x2 + nx), y2 + ny], [X(x2 - nx), y2 - ny], [X(x1 - nx), y1 - ny]], { close: true });
    }
  }
  // hypopharynx: a tongue-like lobe in the middle
  s.path(`M ${C - 12} 150 C ${C - 22} 170 ${C - 24} 204 ${C - 10} 222 C ${C - 4} 228 ${C + 4} 228 ${C + 10} 222 C ${C + 24} 204 ${C + 22} 170 ${C + 12} 150 Z`, { w: 1.5 });
  s.path(`M ${C} 158 L ${C} 214`, { w: 0.6 });
  // labium: joined base, four tip lobes, two three-segment palps
  s.path(`M ${C - 34} 284 L ${C + 34} 284 L ${C + 38} 312 L ${C - 38} 312 Z`, { w: 1.5 });
  for (const m of [1, -1]) {
    const X = x => C - m * x;
    s.path(`M ${X(1)} 312 L ${X(1)} 344 C ${X(3)} 354 ${X(11)} 354 ${X(13)} 344 L ${X(14)} 312`);
    s.path(`M ${X(16)} 312 L ${X(17)} 346 C ${X(21)} 360 ${X(34)} 358 ${X(36)} 344 L ${X(36)} 312`, { w: 1.5 });
    const palp = [[37, 294], [52, 308], [59, 327], [61, 348]];
    for (let i = 0; i < 3; i++) {
      const [x1, y1] = palp[i], [x2, y2] = palp[i + 1], d = Math.hypot(x2 - x1, y2 - y1), nx = -(y2 - y1) / d * 4.5, ny = (x2 - x1) / d * 4.5;
      s.poly([[X(x1 + nx), y1 + ny], [X(x2 + nx), y2 + ny], [X(x2 - nx), y2 - ny], [X(x1 - nx), y1 - ny]], { close: true });
    }
  }
  const tags = [
    [[238, 28], 330, 16, 'Labrum', 'l'],
    [[C - 98, 96], 66, 76, 'Left mandible', 'r'],
    [[C + 98, 96], 354, 76, 'Right mandible', 'l'],
    [[C - 98, 214], 66, 190, 'Left maxilla', 'r'],
    [[C + 98, 214], 354, 190, 'Right maxilla', 'l'],
    [[C + 30, 300], 330, 370, 'Labium', 'l'],
    [[C + 12, 180], 330, 142, 'Hypopharynx', 'l'],
  ];
  tags.forEach(([p, tx, ty, name, side], i) => {
    if (names) s.label(p[0], p[1], tx, ty, `${i + 1}  ${name}`, side, { wu: 150 });
    else {
      // long leader ending in the number, with room to write the name
      s.label(p[0], p[1], tx, ty, String(i + 1), side, { wu: 16, bold: true, pt: 12 });
      s.line(side === 'l' ? tx + 14 : tx - 14, ty + 6, side === 'l' ? tx + 92 : tx - 92, ty + 6, { w: 0.6, color: GREY });
    }
  });
  return done(s, 500, 380);
}

// ---------------------------------------------------------------- beak outlines
function flamingoBeak() {
  const s = sheet();
  // head on the left; the bill runs right then bends sharply down (side view, cut open for learners' detail)
  s.path('M 40 150 C 36 118 30 70 44 46 C 58 20 100 18 122 40 C 130 46 140 48 158 48 C 196 46 228 58 246 84 C 262 108 270 138 266 168 C 265 176 258 178 252 172', { w: 2 });
  s.path('M 84 150 C 82 128 82 110 96 100 C 112 92 128 96 140 108 C 156 126 178 142 204 150 C 222 158 236 174 250 184 C 256 188 262 180 252 172', { w: 2 });
  s.path('M 122 62 C 160 66 200 70 222 96 C 240 118 250 146 252 172', { w: 2 });   // line between the two halves
  s.path('M 122 40 C 118 48 118 56 122 62 C 114 72 106 86 96 100', { w: 1 });
  s.ell(80, 54, 6); s.dot(80, 54, 2);
  return done(s, 300, 196);
}
function sunbirdBeak() {
  const s = sheet();
  // bird's head and shoulder, long thin down-curved bill reaching into a tube-shaped flower
  s.path('M 24 140 C 14 104 24 56 56 46 C 80 38 102 52 106 68', { w: 2 });
  s.path('M 66 150 C 72 120 90 100 106 86', { w: 2 });
  s.path('M 106 68 C 160 54 226 62 282 108', { w: 2 });
  s.path('M 106 86 C 160 72 222 78 282 108', { w: 2 });
  s.path('M 106 68 C 102 74 102 80 106 86', { w: 1 });
  s.ell(78, 68, 6); s.dot(78, 68, 2);
  // flower: flared mouth, long tube, nectar chamber at the base
  s.path('M 236 56 C 250 66 254 78 262 86 C 290 100 314 112 334 136 C 344 148 362 152 370 140 C 378 128 368 112 352 112 C 330 104 300 82 284 72 C 274 64 270 52 272 40', { w: 1.75 });
  s.path('M 352 134 C 370 150 384 164 392 180 M 340 146 C 360 160 374 172 382 186', { w: 1.5 });
  return done(s, 400, 190);
}

// ---------------------------------------------------------------- teeth
const TOOTH = {
  CH: 'M 2 2 L 4 24 L 20 24 L 22 2 Z',
  PT: 'M 3 2 L 4 14 L 12 28 L 20 14 L 21 2 Z',
  LP: 'M 4 2 C 6 20 10 34 17 44 C 18 30 20 14 20 2 Z',
  SH: 'M 1 2 L 1 12 L 10 28 L 16 14 L 24 26 L 33 10 L 33 2 Z',
  BR: 'M 1 2 L 2 20 C 6 26 9 20 12 21 C 15 20 18 26 22 20 L 23 2 Z',
  RG: 'M 1 2 L 2 22 L 6 17 L 10 24 L 14 17 L 18 24 L 22 17 L 25 22 L 27 2 Z',
  X: null,
};
const TOOTH_W = { SH: 34, RG: 28, X: 20 };
const toothWidth = code => TOOTH_W[code] || 24;
function toothAt(s, code, x, y, upper) {
  const w = toothWidth(code);
  if (code === 'X') { s.path(`M ${x + 2} ${y} L ${x + 2} ${y + (upper ? 1 : -1) * 16} L ${x + w - 2} ${y + (upper ? 1 : -1) * 16} L ${x + w - 2} ${y} Z`, { dash: true, w: 1 }); return w; }
  let isX = true;
  const d = TOOTH[code].replace(/-?\d+(\.\d+)?/g, n => { const v = isX ? x + Number(n) : y + (upper ? 1 : -1) * (Number(n) - 2); isX = !isX; return v; });
  s.path(d, { w: 1.4 });
  return w;
}
function toothKey() {
  const s = sheet();
  const rows = [['CH', 'Chisel-shaped'], ['PT', 'Pointed'], ['LP', 'Long and pointed'], ['SH', 'Shearing edge'], ['BR', 'Broad'], ['RG', 'Broad and ridged'], ['X', 'Tooth present; shape not shown']];
  rows.forEach(([code, words], i) => {
    const x = i < 4 ? 8 : 240, y = (i % 4) * 52 + 8;
    toothAt(s, code, x + 18 - toothWidth(code) / 2, y, true);
    s.text(x + 44, y + 18, words, { align: 'l', wu: 190 });
  });
  return done(s, 470, 210);
}
// rows: {upper:[incisors,canines,premolars,molars], lower:[...]}, each a list of shape codes
const JAWS = {
  lion: { upper: [['CH', 'CH', 'CH'], ['LP'], ['X', 'X', 'SH'], ['X']], lower: [['CH', 'CH', 'CH'], ['LP'], ['X', 'X'], ['SH']] },
  cow: { upper: [['PAD'], ['-'], ['RG', 'RG', 'RG'], ['RG', 'RG', 'RG']], lower: [['CH', 'CH', 'CH'], ['CH*'], ['RG', 'RG', 'RG'], ['RG', 'RG', 'RG']] },
  human: { upper: [['CH', 'CH'], ['PT'], ['BR', 'BR'], ['BR', 'BR', 'BR']], lower: [['CH', 'CH'], ['PT'], ['BR', 'BR'], ['BR', 'BR', 'BR']] },
};
function halfJaw(animal) {
  const s = sheet(), j = JAWS[animal];
  if (!j) throw new Error('half_jaw: animal must be lion, cow or human');
  const cols = [[46, 130], [130, 182], [182, 294], [294, 406]];
  ['Incisors', 'Canines', 'Premolars', 'Molars'].forEach((n, i) => s.text((cols[i][0] + cols[i][1]) / 2, 8, n, { bold: true, wu: cols[i][1] - cols[i][0] }));
  for (const x of [130, 182, 294]) s.line(x, 2, x, 128, { dash: true, w: 0.6, color: GREY });
  s.text(20, 36, 'Upper', { wu: 44 }); s.text(20, 108, 'Lower', { wu: 44 });
  s.line(46, 22, 406, 22, { w: 1.5 }); s.line(46, 122, 406, 122, { w: 1.5 });
  for (const [row, y, upper] of [['upper', 22, true], ['lower', 122, false]]) {
    j[row].forEach((teeth, i) => {
      const [a, b] = cols[i], mid = (a + b) / 2;
      if (teeth[0] === 'PAD') { s.rect(a + 6, 22, b - a - 12, 12, { r: true, fill: 'D9D9D9' }); s.text(mid, 46, 'Dental pad', { wu: b - a }); return; }
      if (teeth[0] === '-') { s.text(mid, 36, 'none', { wu: 40, color: GREY }); return; }
      const gap = 3, total = teeth.reduce((n, t) => n + toothWidth(t.replace('*', '')) + gap, -gap);
      let x = mid - total / 2;
      for (const t of teeth) {
        const code = t.replace('*', '');
        const w = toothAt(s, code, x, y, upper);
        if (t.endsWith('*')) s.text(x + w / 2, y - 36, '★', { wu: 20, pt: 11 });
        x += w + gap;
      }
    });
  }
  return done(s, 410, 130);
}

// ---------------------------------------------------------------- runner
function runner() {
  const s = sheet();
  s.ell(150, 34, 20, 22, { w: 2 });
  // one closed outline of the body in mid-stride, facing right
  s.path('M 136 52 C 122 58 112 70 106 84 L 82 104 L 54 92 C 46 90 42 100 50 104 L 84 122 L 116 100 C 114 118 108 136 104 150 L 66 180 L 26 172 C 16 172 14 184 24 188 L 72 198 L 122 168 C 126 162 130 158 134 154 L 160 176 L 148 220 L 140 246 C 140 254 148 256 152 254 L 174 256 C 182 254 180 246 172 244 L 160 242 L 186 180 C 188 172 186 168 182 164 L 152 136 C 156 122 160 108 160 96 L 180 118 L 214 104 C 222 100 218 90 210 92 L 186 100 L 164 70 C 160 62 156 56 148 55', { w: 2 });
  return done(s, 240, 262);
}

// ---------------------------------------------------------------- grasshopper internal drawing (teacher copy)
function grasshopperInternal() {
  const s = sheet();
  // side outline, head on the left
  s.path('M 40 96 C 30 76 38 56 60 54 C 74 52 84 58 88 66 L 132 60 C 150 58 158 62 162 68 C 220 62 300 72 352 96 C 360 100 358 108 348 108 C 300 126 220 132 164 124 L 92 122 C 84 122 80 118 78 114 C 62 122 46 114 40 96 Z', { w: 1.75 });
  s.ell(56, 74, 7, 10); s.path('M 58 54 C 62 34 80 20 108 16 M 52 55 C 52 32 62 18 84 8');
  s.path('M 88 66 C 82 82 80 100 78 114 M 162 68 C 158 86 160 106 164 124', { w: 0.8 });
  s.path('M 106 122 L 92 142 L 78 150 M 134 123 L 140 144 L 130 154 M 168 124 L 236 92 L 268 150 L 286 154', { w: 1.5 });
  // dorsal pumping tube along the upper edge
  s.path('M 92 74 L 130 68 C 200 68 280 76 334 96 M 92 81 L 130 76 C 200 76 278 84 330 103 M 334 96 C 337 99 334 103 330 103');
  // gut and another organ inside the body
  s.path('M 78 98 C 110 88 130 94 156 100 C 190 112 216 94 250 98 C 284 102 304 110 326 106 M 80 106 C 108 98 128 102 154 108 C 190 120 218 102 250 106 C 282 110 304 118 326 110', { w: 0.9 });
  s.ell(128, 110, 16, 7, { w: 0.9 });
  // haemolymph in the body spaces
  for (const [x, y] of [[96, 90], [112, 84], [142, 86], [176, 90], [200, 86], [230, 88], [262, 92], [292, 96], [100, 116], [150, 118], [182, 118], [206, 112], [226, 118], [262, 120], [296, 114], [320, 98], [170, 104], [70, 92], [62, 108]]) s.dot(x, y, 1.4);
  s.label(120, 72, 120, 30, 'Dorsal vessel', 'l', { wu: 90 });
  s.label(230, 118, 214, 172, 'Haemocoel (space around the organs)', 'r', { wu: 210 });
  s.rect(268, 82, 58, 26, { line: GREY, w: 0.8 });
  s.line(268, 108, 236, 196, { w: 0.6, color: GREY, dash: true }); s.line(326, 108, 400, 196, { w: 0.6, color: GREY, dash: true });
  // large inset of the rear part of the tube, with paired openings
  s.rect(220, 196, 196, 92, { line: GREY, w: 0.8 });
  s.path('M 244 228 L 286 228 M 302 228 L 342 228 M 358 228 L 388 228 C 402 228 402 258 388 258 L 358 258 M 342 258 L 302 258 M 286 258 L 244 258', { w: 2 });
  for (const x of [294, 350]) { s.line(x, 206, x, 236, { arrow: true, w: 1.25 }); s.line(x, 280, x, 250, { arrow: true, w: 1.25 }); }
  s.line(340, 243, 232, 243, { arrow: true, w: 2 });
  s.text(322, 188, 'Inset: rear part of the tube', { wu: 170, bold: true });
  s.label(302, 228, 392, 212, 'Ostia', 'l', { wu: 40 }); s.line(358, 228, 392, 212, { w: 0.6, color: GREY });
  s.text(228, 274, 'To the head', { wu: 70, align: 'l', pt: 9 });
  // flow: forward along the tube and out into the body space
  s.line(236, 72, 190, 71, { arrow: true, w: 2 });
  s.line(92, 77, 72, 86, { arrow: true, w: 2 });
  s.line(312, 116, 318, 101, { arrow: true, w: 1.25 });
  s.dot(30, 306, 1.6); s.text(38, 306, 'Dots = haemolymph, shown as pale yellow-green', { align: 'l', wu: 300 });
  return done(s, 440, 316);
}

// ---------------------------------------------------------------- four circulation flow sketches
function circulation(animal) {
  const s = sheet();
  const box = (cx, cy, words, w = 96) => {
    s.rect(cx - w / 2, cy - 15, w, 30, { r: true });
    s.text(cx, cy, words, { wu: w - 2 });
  };
  const arrow = (pts, o = {}) => s.poly(pts, { ...o, arrow: true, w: 1.5 });
  if (animal === 'grasshopper') {
    box(80, 34, 'Dorsal pumping tube', 130); box(320, 34, 'Open body spaces', 120);
    arrow([[145, 26], [260, 26]]); arrow([[260, 44], [145, 44]]);
    s.text(320, 62, '(haemolymph bathes the organs)', { wu: 180, pt: 9 });
    s.text(30, 92, 'Oxygen:', { align: 'l', wu: 60, bold: true });
    box(130, 92, 'Outside air', 80); box(250, 92, 'Tracheae (air tubes)', 130); box(370, 92, 'Cells', 60);
    arrow([[170, 92], [185, 92]]); arrow([[315, 92], [340, 92]]);
    return done(s, 420, 112);
  }
  if (animal === 'tilapia') {
    box(48, 30, 'Body', 70); box(156, 30, 'Atrium (B)', 90); box(276, 30, 'Ventricle (B)', 100); box(390, 30, 'Gills', 70);
    arrow([[83, 30], [111, 30]]); arrow([[201, 30], [226, 30]]); arrow([[326, 30], [355, 30]]);
    arrow([[390, 45], [390, 74], [48, 74], [48, 45]]);
    s.text(218, 66, '(R)', { wu: 30 }); s.text(97, 20, '(B)', { wu: 24, pt: 9 }); s.text(341, 20, '(B)', { wu: 24, pt: 9 });
    return done(s, 440, 82);
  }
  const lizard = animal === 'lizard';
  if (!lizard && animal !== 'frog') throw new Error('circulation: animal must be grasshopper, tilapia, frog or lizard');
  box(56, 30, 'Lungs', 80); box(56, 100, lizard ? 'Body' : 'Body and moist skin', lizard ? 80 : 108);
  box(186, 30, 'Left atrium (R)'); box(186, 100, 'Right atrium (B)');
  box(318, 65, 'Ventricle (M)');
  arrow([[96, 30], [138, 30]]); arrow([[lizard ? 96 : 110, 100], [138, 100]]);
  arrow([[234, 30], [318, 30], [318, 50]]); arrow([[234, 100], [318, 100], [318, 80]]);
  if (lizard) s.text(318, 118, 'partial septum inside', { wu: 130, pt: 9 });
  box(440, 30, lizard ? 'Lungs' : 'Lungs and moist skin', lizard ? 80 : 112); box(440, 100, 'Body', 80);
  arrow([[366, 58], [lizard ? 400 : 384, 34]]); arrow([[366, 72], [400, 98]]);
  return done(s, 500, lizard ? 124 : 118);
}

// ---------------------------------------------------------------- mammal heart reference
function heartOutside() {
  const s = sheet();
  s.path('M 100 62 C 78 44 48 56 46 92 C 44 140 90 184 148 214 C 172 176 206 136 202 92 C 200 60 172 46 148 58 C 132 46 114 50 100 62 Z', { w: 2 });
  // stubs of the large vessels at the broad end
  s.path('M 80 52 L 78 14 L 98 14 L 100 50 M 112 52 C 112 26 118 12 140 10 C 158 9 170 16 172 30 L 154 34 C 152 26 134 24 132 34 L 132 50 M 162 52 L 184 26 L 198 36 L 182 60', { w: 1.5 });
  s.ell(88, 14, 10, 4); s.ell(163, 32, 9, 4, { w: 1 });
  // coronary vessels on the surface
  s.path('M 122 58 C 118 88 134 116 132 142 C 132 162 140 180 146 196 M 126 92 L 106 108 L 98 130 M 106 108 L 84 112 M 132 134 L 158 150 L 166 168 M 131 118 L 160 110 L 184 118 M 160 110 L 170 94', { w: 1.25 });
  s.label(70, 58, 26, 30, 'A', 'r', { wu: 16, bold: true, pt: 12 });
  s.label(166, 168, 222, 172, 'B', 'l', { wu: 16, bold: true, pt: 12 });
  s.label(148, 213, 206, 218, 'C', 'l', { wu: 16, bold: true, pt: 12 });
  return done(s, 250, 226);
}
function heartCut() {
  const s = sheet();
  const tag = (px, py, tx, ty, t, side) => s.label(px, py, tx, ty, t, side, { wu: 18, bold: true, pt: 12 });
  // outer wall; page-left is the animal's right
  s.path('M 130 94 C 96 92 84 128 88 172 C 92 234 140 284 222 316 C 290 282 342 224 344 166 C 346 122 332 94 300 94', { w: 2 });
  // upper chambers
  s.path('M 130 94 C 148 86 176 88 206 100 M 222 100 C 246 88 274 86 300 94', { w: 2 });
  // septum
  s.path('M 207 100 L 207 172 C 207 222 211 266 219 303 M 221 100 L 221 172 C 221 214 226 250 226 282', { w: 2 });
  // inner walls of the lower chambers: thin on page-left, thick on page-right
  s.path('M 98 170 C 102 226 146 272 219 303', { w: 1.5 });
  s.path('M 312 172 C 310 210 278 254 226 282', { w: 1.5 });
  // flaps between upper and lower chambers, two shapes each side; the outlet vessels rise beside them
  for (const [a, b, foot] of [[98, 174, [126, 242]], [254, 312, [293, 235]]]) {
    const m = (a + b) / 2;
    s.path(`M ${a} 170 C ${a + 12} 174 ${m - 10} 184 ${m - 3} 196 M ${b} 170 C ${b - 12} 174 ${m + 10} 184 ${m + 3} 196`, { w: 2 });
    // cords from the flap edges to small muscles on the chamber wall
    for (const [fx, fy] of [[m - 18, 182], [m - 3, 196], [m + 3, 196], [m + 18, 182]]) s.line(fx, fy, foot[0], foot[1], { w: 0.7 });
    s.ell(foot[0], foot[1] + 4, 7, 5, { fill: '9A9A9A', w: 0.8 });
  }
  // L: vena cava into D
  s.path('M 122 96 L 122 30 M 146 90 L 146 30', { w: 1.5 }); s.ell(134, 30, 12, 4);
  // M: pulmonary vein into E
  s.path('M 308 96 C 318 80 334 74 364 74 M 330 114 C 336 98 346 94 364 94', { w: 1.5 }); s.ell(364, 84, 4, 10);
  // N: pulmonary artery from F, valve P at its root
  s.path('M 174 170 C 170 140 160 100 160 30 M 198 190 C 196 150 182 110 182 30', { w: 1.5 }); s.ell(171, 30, 11, 4);
  s.path('M 175 166 L 186 178 L 197 166', { w: 2.5 });
  // O: aorta from G, valve Q at its root
  s.path('M 232 190 C 232 150 236 110 238 58 C 238 24 290 24 292 56 M 254 170 C 256 140 260 110 260 62 C 262 50 270 48 272 58', { w: 1.5 });
  s.path('M 272 58 L 292 56', { w: 1.5 });
  s.path('M 232 166 L 243 178 L 254 166', { w: 2.5 });
  tag(134, 60, 60, 46, 'L', 'r'); tag(171, 60, 192, 12, 'N', 'l'); tag(282, 40, 326, 24, 'O', 'l'); tag(356, 84, 384, 56, 'M', 'l');
  tag(120, 130, 58, 118, 'D', 'r'); tag(306, 130, 378, 122, 'E', 'l');
  tag(118, 180, 56, 170, 'I', 'r'); tag(300, 175, 378, 166, 'J', 'l');
  tag(128, 214, 56, 208, 'K', 'r'); tag(283, 214, 378, 206, 'K', 'l');
  tag(160, 254, 90, 284, 'F', 'r'); tag(264, 240, 350, 272, 'G', 'l');
  tag(214, 248, 170, 330, 'H', 'r'); tag(180, 171, 70, 148, 'P', 'r'); tag(249, 171, 378, 144, 'Q', 'l');
  return done(s, 420, 340);
}

// ---------------------------------------------------------------- chest, breathing in and out
function chestViews() {
  const s = sheet();
  const view = (X, inhale) => {
    const grow = inhale ? 9 : 0, dome = inhale ? 214 : 186;
    // trachea and two bronchi
    s.path(`M ${X - 6} 26 L ${X - 6} 82 L ${X - 22} 100 M ${X + 6} 26 L ${X + 6} 82 L ${X + 22} 100 M ${X - 14} 104 L ${X} 90 L ${X + 14} 104`, { w: 1.5 });
    for (const y of [36, 46, 56, 66, 76]) s.line(X - 6, y, X + 6, y, { w: 0.8 });
    for (const m of [1, -1]) {
      const at = x => X + m * x;
      // lung, resting on the diaphragm
      s.path(`M ${at(14)} 78 C ${at(36)} 60 ${at(62 + grow)} 96 ${at(68 + grow)} ${dome - 14} C ${at(56)} ${dome - 16} ${at(32)} ${dome - 30} ${at(12)} ${dome - 30} C ${at(10)} 140 ${at(10)} 100 ${at(14)} 78 Z`, { w: 1.5 });
      // cut ribs down each side of the chest wall
      for (let i = 0; i < 5; i++) s.ell(at(54 + grow + i * 6.5 + (i > 2 ? 2 : 0)), 74 + i * 26 - (inhale ? 6 : 0), 5, 7, { fill: 'D9D9D9' });
      s.path(`M ${at(20)} 46 C ${at(50 + grow)} 50 ${at(78 + grow)} 96 ${at(88 + grow)} 196`, { w: 0.8, color: GREY });
      // rib movement: up and out (in), down and in (out)
      const ax = at(98 + grow), bx = at(118 + grow);
      if (inhale) s.line(ax, 136, bx, 112, { arrow: true, w: 2 }); else s.line(bx, 112, ax, 136, { arrow: true, w: 2 });
    }
    // diaphragm: domed (out) or flattened (in)
    s.path(`M ${X - 88 - grow} 196 C ${X - 46} ${dome - 30} ${X + 46} ${dome - 30} ${X + 88 + grow} 196`, { w: 3 });
    if (inhale) s.line(X, 198, X, 224, { arrow: true, w: 2 }); else s.line(X, 224, X, 196, { arrow: true, w: 2 });
    s.text(X, 250, inhale ? 'Inhalation' : 'Exhalation', { bold: true, wu: 120, pt: 16 });
  };
  view(122, true); view(392, false);
  s.label(128, 40, 164, 14, 'Trachea', 'l', { wu: 84, pt: 15 });
  s.label(398, 40, 428, 14, 'Trachea', 'l', { wu: 84, pt: 15 });
  s.label(80, 120, 26, 40, 'Lung', 'c', { wu: 52, pt: 15 });
  s.label(433, 118, 488, 40, 'Lung', 'c', { wu: 52, pt: 15 });
  s.label(185, 120, 232, 62, 'Rib', 'c', { wu: 40, pt: 15 });
  s.label(337, 146, 280, 62, 'Rib', 'c', { wu: 40, pt: 15 });
  s.line(230, 70, 185, 120, { w: 0.1, color: 'FFFFFF' });
  s.label(70, 184, 46, 236, 'Diaphragm', 'c', { wu: 104, pt: 15 });
  s.label(440, 176, 468, 236, 'Diaphragm', 'c', { wu: 104, pt: 15 });
  return done(s, 516, 262);
}

// ---------------------------------------------------------------- mitochondrion outline (unlabelled)
function mitochondrion() {
  const s = sheet();
  s.path('M 20 110 C 20 40 90 20 180 20 C 270 20 340 40 340 110 C 340 180 270 200 180 200 C 90 200 20 180 20 110 Z', { w: 2 });
  // closed inner membrane folded into cristae
  s.path('M 36 110 C 36 70 48 52 74 42 L 86 40 L 90 112 C 92 124 108 124 110 112 L 112 36 L 136 34 L 140 138 C 142 150 158 150 160 138 L 162 34 L 186 33 L 190 108 C 192 120 208 120 210 108 L 212 34 L 236 36 L 240 140 C 242 152 258 152 260 140 L 262 41 C 300 52 324 74 324 110 C 324 142 310 160 286 170 L 280 98 C 278 86 262 86 260 98 L 254 182 L 224 186 L 216 134 C 214 122 198 122 196 134 L 190 187 L 160 186 L 152 162 C 148 150 136 154 134 166 L 130 183 L 100 178 L 92 144 C 90 132 74 132 72 144 L 68 166 C 46 154 36 136 36 110 Z', { w: 1.5 });
  return done(s, 360, 220);
}

// ---------------------------------------------------------------- Lewis atom card
function lewisAtom(symbol, electrons) {
  const s = sheet();
  if (!(electrons >= 1 && electrons <= 8)) throw new Error('lewis_atom: electrons 1 to 8');
  s.text(40, 30, symbol, { pt: 20, bold: true, wu: 26 });
  const sides = [0, 0, 0, 0];                                      // top, right, bottom, left: one each, then pair
  if (electrons === 1) sides[1] = 1; else for (let i = 0; i < electrons; i++) sides[i % 4]++;
  sides.forEach((n, i) => {
    const [dx, dy] = [[0, -1], [1, 0], [0, 1], [-1, 0]][i];
    for (let k = 0; k < n; k++) {
      const off = n === 2 ? (k ? 5 : -5) : 0;
      s.dot(40 + dx * 19 + (dx ? 0 : off), 30 + dy * 19 + (dy ? 0 : off), 2.6);
    }
  });
  return done(s, 80, 60);
}

// ---------------------------------------------------------------- mensuration schematics
// Numbers are the ones printed on the lesson's sheet; shapes keep their proportions but not print size.
function cone() {                                                  // r 3, h 4, slant 5 (cm)
  const s = sheet(), k = 36, cx = 160, by = 170, r = 3 * k, top = by - 4 * k, b = 24;
  s.line(cx - r, by, cx, top, { w: 1.75 }); s.line(cx + r, by, cx, top, { w: 1.75 });
  s.path(`M ${cx - r} ${by} C ${cx - r} ${by + b * 1.33} ${cx + r} ${by + b * 1.33} ${cx + r} ${by}`, { w: 1.75 });
  s.path(`M ${cx - r} ${by} C ${cx - r} ${by - b * 1.33} ${cx + r} ${by - b * 1.33} ${cx + r} ${by}`, { dash: true });
  s.line(cx, top, cx, by, { dash: true }); s.line(cx, by, cx + r, by, { w: 1.5 });
  s.poly([[cx, by - 10], [cx + 10, by - 10], [cx + 10, by]]); s.dot(cx, by, 2);
  s.text(cx - 6, by - 66, 'h = 4 cm', { align: 'r', pt: 11, wu: 60 });
  s.text(cx + r / 2 + 12, by - 88, 'slant height 5 cm', { align: 'l', pt: 11, wu: 120 });
  s.text(cx + r / 2, by - 12, 'r = 3 cm', { pt: 11, wu: 60 });
  return done(s, 320, by + b + 6);
}
function squarePyramidNet() {                                      // base 4, face height 3 (cm)
  const s = sheet(), k = 26, c = 170, a = 2 * k, t = 5 * k;
  const sq = [[c - a, c - a], [c + a, c - a], [c + a, c + a], [c - a, c + a]];
  s.poly(sq, { close: true, w: 1.5 });
  s.poly([sq[0], [c, c - t], sq[1]], { w: 1.75 }); s.poly([sq[1], [c + t, c], sq[2]], { w: 1.75 });
  s.poly([sq[2], [c, c + t], sq[3]], { w: 1.75 }); s.poly([sq[3], [c - t, c], sq[0]], { w: 1.75 });
  s.line(c, c - t, c, c - a, { dash: true }); s.poly([[c, c - a - 9], [c + 9, c - a - 9], [c + 9, c - a]]);
  s.text(c + 7, c - a - 30, '3 cm', { align: 'l', pt: 11, wu: 40 });
  s.text(c, c + a - 13, '4 cm', { pt: 11, wu: 40 });
  return done(s, 340, 340);
}
function pyramidFrustumNet() {                                     // base 6, outer side 2, face height 5 (cm)
  const s = sheet(), k = 18, c = 170, a = 3 * k, b = k, t = a + 5 * k;
  s.poly([[c - a, c - a], [c + a, c - a], [c + a, c + a], [c - a, c + a]], { close: true, dash: true });
  for (const m of [1, -1]) {
    s.poly([[c - a, c - m * a], [c - b, c - m * t], [c + b, c - m * t], [c + a, c - m * a]], { w: 1.75 });
    s.poly([[c - m * a, c - a], [c - m * t, c - b], [c - m * t, c + b], [c - m * a, c + a]], { w: 1.75 });
  }
  s.line(c, c - t, c, c - a, { dash: true }); s.poly([[c, c - a - 9], [c + 9, c - a - 9], [c + 9, c - a]]);
  s.text(c - 6, c - a - 45, '5 cm', { align: 'r', pt: 11, wu: 40 });
  s.text(c, c - t - 12, '2 cm', { pt: 11, wu: 40 });
  s.text(c, c + a - 13, '6 cm', { pt: 11, wu: 40 });
  s.rect(360, c - b, 2 * b, 2 * b, { w: 1.75 });
  s.text(360 + b, c - b - 12, '2 cm', { pt: 11, wu: 40 });
  s.text(360 + b, c + b + 14, 'lid', { pt: 11, wu: 40 });
  return done(s, 410, 340);
}
// two circles with a 60 degree central angle: sector hatched on the left, segment on the right
function sectorSegment() {
  const s = sheet(), R = 100, rad = Math.PI / 180;
  const hatch = poly => {
    const ks = poly.map(p => p[1] + p[0]);
    for (let k = Math.min(...ks) + 9; k < Math.max(...ks); k += 9) {
      const xs = [];
      poly.forEach(([x1, y1], i) => {
        const [x2, y2] = poly[(i + 1) % poly.length], f1 = y1 + x1 - k, f2 = y2 + x2 - k;
        if ((f1 < 0) !== (f2 < 0)) { const t = f1 / (f1 - f2); xs.push([x1 + t * (x2 - x1), y1 + t * (y2 - y1)]); }
      });
      xs.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i + 1 < xs.length; i += 2) s.line(...xs[i], ...xs[i + 1], { w: 0.6, color: GREY });
    }
  };
  [[120, true], [370, false]].forEach(([cx, sector]) => {
    const cy = 130, at = a => [cx + R * Math.cos(a * rad), cy - R * Math.sin(a * rad)];
    const arcPts = Array.from({ length: 65 }, (_, i) => at(60 + 60 * i / 64));
    hatch(sector ? arcPts.concat([[cx, cy]]) : arcPts);
    const A = at(120), B = at(60);
    s.ell(cx, cy, R, R, { w: 1.75 });
    s.line(cx, cy, ...A, { w: 1.5, dash: !sector }); s.line(cx, cy, ...B, { w: 1.5, dash: !sector });
    s.line(...A, ...B, { w: 1.5, dash: sector });
    s.dot(cx, cy, 2.5); s.dot(...A, 2.5); s.dot(...B, 2.5);
    s.shapes.push(paths.path(paths.arcPoints(cx, cy, 24, 24, -120 * rad, -60 * rad)));
    s.line(cx, cy - 14, cx + 46, cy + 12, { w: 0.6, color: GREY });
    s.text(cx + 48, cy + 16, '60°', { align: 'l', pt: 11, wu: 36 });
    s.line(cx, cy + R - 9, cx, cy + R + 9, { w: 1.5 });
  });
  return done(s, 490, 244);
}

// ---------------------------------------------------------------- maths worksheets and maps
// Ruler worksheet: ABCD and its image, plotted as offsets from an unmarked point (0,0) near the lower left.
function enlargementOutlines() {
  const s = sheet(), k = 20, P = ([x, y]) => [20 + x * k, 230 - y * k];
  const quad = (pts, names, dash, below) => {
    s.poly(pts.map(P), { close: true, dash, w: 1.75 });
    pts.forEach((p, i) => { const [x, y] = P(p); s.dot(x, y, 1.8); s.text(x + (i === 0 || i === 3 ? -10 : 10), y + (i < 2 ? 10 : -10), names[i], { pt: 12, bold: true, wu: 18 }); });
  };
  quad([[6, 1], [11, 1], [10, 5], [6, 5]], ['A', 'B', 'C', 'D'], false);
  quad([[12, 2], [22, 2], [20, 10], [12, 10]], ['A′', 'B′', 'C′', 'D′'], true);
  return done(s, 480, 240);
}
// Two right-angled triangles on the 120 m base, drawn to scale (38° to the lighthouse top, 22° to the cliff top).
function lighthouseMarkScheme() {
  const s = sheet(), k = 2.6, B = [50, 280], F = [50 + 120 * k, 280], C = [F[0], 280 - 48.5 * k], T = [F[0], 280 - 93.8 * k];
  s.line(20, 280, F[0] + 20, 280, { w: 1.75 });
  s.line(F[0], F[1], C[0], C[1], { w: 2.5 }); s.line(C[0], C[1], T[0], T[1], { w: 2.5 });
  s.line(...B, ...T, { w: 1.25 }); s.line(...B, ...C, { w: 1.25 });
  s.poly([[F[0] - 10, F[1]], [F[0] - 10, F[1] - 10], [F[0], F[1] - 10]]);
  s.line(C[0], C[1], C[0] - 120, C[1], { dash: true });
  const arc = (c, r, a0, a1) => s.shapes.push(paths.path(
    paths.arcPoints(...c, r, r, -a0 * Math.PI / 180, -a1 * Math.PI / 180), { w: 0.9 }));
  arc(B, 34, 0, 22); arc(B, 62, 0, 38); arc(C, 70, 180, 202);
  s.text(B[0] + 40, B[1] - 8, '22°', { align: 'l', wu: 30 });
  s.text(B[0] + 58, B[1] - 34, '38°', { align: 'l', wu: 30 });
  s.text(C[0] - 78, C[1] + 14, '22°', { align: 'r', wu: 30 });
  s.text((B[0] + F[0]) / 2, 296, '120 m', { wu: 60 });
  s.text(B[0] - 8, B[1] - 12, 'B (boat)', { align: 'r', wu: 40 });
  s.text(F[0] + 8, F[1] - 8, 'F (cliff foot)', { align: 'l', wu: 90 });
  s.text(C[0] + 8, C[1], 'cliff top', { align: 'l', wu: 60 });
  s.text(T[0] + 8, T[1], 'lighthouse top', { align: 'l', wu: 90 });
  s.text(F[0] + 8, (F[1] + C[1]) / 2, 'h₁', { align: 'l', wu: 30 });
  s.text(F[0] + 30, (F[1] + T[1]) / 2 - 44, 'h₂ (F to top)', { align: 'l', wu: 90 });
  return done(s, F[0] + 130, 306);
}
// The Kericho plot at 1 cm : 5 m. Frame units are points, so width = w prints at true size.
// Peg positions are those drawn in the lesson deck (sides 18, 22, 15, 20, 25, 17, 19 m).
function kerichoPlot() {
  const s = sheet(), k = 72 / 2.54 / 5;                            // points per metre
  const pegs = { A: [0, 0], B: [13.416408, -12], C: [31.855497, 0], D: [28.355497, 14.585952], E: [16.355497, 30.585952], F: [-8.644503, 30.585952], G: [-12.748, 14.09] };
  const P = ([x, y]) => [96 + x * k, 196 - y * k];
  s.poly(Object.values(pegs).map(P), { close: true, w: 1.5 });
  const cx = 70 / 7, cy = 77 / 7;
  Object.entries(pegs).forEach(([n, p]) => {
    const [x, y] = P(p), dx = p[0] - cx, dy = p[1] - cy, d = Math.hypot(dx, dy);
    s.dot(x, y, 2); s.text(x + dx / d * 12, y - dy / d * 12, n, { pt: 12, bold: true, wu: 16 });
  });
  s.line(330, 80, 330, 30, { w: 1.75, arrow: true }); s.text(330, 18, 'N', { bold: true, pt: 13, wu: 20 });
  const x0 = 96, y = 296, unit = k;
  for (let i = 0; i < 5; i++) s.rect(x0 + i * unit, y, unit, 6, { fill: i % 2 ? 'FFFFFF' : INK, w: 0.75 });
  s.text(x0, y + 16, '0', { wu: 16 }); s.text(x0 + 5 * unit, y + 16, '5 m', { wu: 24 });
  s.text(x0 + 5 * unit + 20, y + 3, 'Scale 1 cm : 5 m', { align: 'l', wu: 90 });
  return done(s, 360, 320);
}
// Regular octagon, side 6 cm on paper (3 m at 1 cm : 0.5 m). Frame units are points.
function courtyardPlan() {
  const s = sheet(), side = 6 * 72 / 2.54, c = side * (1 + Math.SQRT2) / 2, h = side / 2, m = 6, O = c + m;
  const pts = [[-h, -c], [h, -c], [c, -h], [c, h], [h, c], [-h, c], [-c, h], [-c, -h]].map(([x, y]) => [O + x, O + y]);
  s.poly(pts, { close: true, w: 1.75 });
  s.dot(O, O, 2.5); s.text(O + 12, O + 10, 'O', { pt: 13, bold: true, wu: 16 });
  return done(s, 2 * O, 2 * O);
}
function matatuMap() {
  const s = sheet(), X = i => 80 + i * 90, Y = j => 30 + j * 55;
  for (let i = 0; i < 5; i++) s.line(X(i), Y(0), X(i), Y(4), { color: 'A0A0A0', w: 2 });
  for (let j = 0; j < 5; j++) s.line(X(0), Y(j), X(4), Y(j), { color: 'A0A0A0', w: 2 });
  s.line(...[X(2), Y(2)], X(0) + 6, Y(0) + 4, { w: 2.75, arrow: true });
  s.line(...[X(2), Y(2)], X(4) - 6, Y(4) - 4, { w: 2.75, arrow: true, dash: true });
  s.ell(X(2), Y(2), 6, 6, { fill: INK });
  const tag = (x, y, words, w) => { s.rect(x - w / 2, y - 9, w, 18, { fill: 'FFFFFF', line: 'FFFFFF' }); s.text(x, y, words, { wu: w, bold: true }); };
  tag(X(0), Y(0) - 16, 'Westlands', 70); tag(X(4), Y(4) + 16, 'South B', 60);
  tag(X(2) + 66, Y(2) - 12, 'Kencom Bus Stop', 110);
  tag(X(0) + 62, Y(1) + 8, 'Route A: 8 km', 92); tag(X(3) - 6, Y(3) + 16, 'Route B: 8 km', 92);
  s.line(X(2) - 28, Y(0) - 8, X(2) + 36, Y(0) - 8, { arrow: true, w: 1.5 }); s.text(X(2) + 4, Y(0) - 18, 'ONE WAY', { wu: 70 });
  s.line(X(0) - 10, Y(3) + 34, X(0) - 10, Y(3) - 28, { arrow: true, w: 1.5 }); s.text(X(0) - 16, Y(3), 'ONE WAY', { align: 'r', wu: 62 });
  return done(s, 480, 276);
}
function sketchAxes() {
  const s = sheet();
  s.line(60, 230, 440, 230, { w: 1.75, arrow: true }); s.line(60, 230, 60, 30, { w: 1.75, arrow: true });
  s.text(250, 248, 'Time', { wu: 60, pt: 12 }); s.text(12, 14, 'Displacement from start', { align: 'l', wu: 200, pt: 12 });
  s.text(52, 240, '0', { wu: 14 });
  return done(s, 460, 260);
}

// ---------------------------------------------------------------- physics
function springCurve() {                                           // schematic loading curve, no values
  const s = sheet();
  s.line(50, 210, 380, 210, { w: 1.75, arrow: true }); s.line(50, 210, 50, 24, { w: 1.75, arrow: true });
  s.line(50, 210, 190, 100, { w: 2.25 });                          // straight: force proportional to extension
  s.path('M 190 100 C 218 78 244 66 280 60 C 306 56 330 54 356 53', { w: 2.25 });
  s.label(226, 76, 250, 108, 'E', 'l', { wu: 16, bold: true, pt: 12 });
  s.text(14, 10, 'Force (N)', { align: 'l', wu: 70 }); s.text(330, 228, 'Extension (cm)', { wu: 110 });
  return done(s, 400, 240);
}
function frozenBottle(panel) {
  const s = sheet();
  const bottle = 'M 122 46 L 122 80 C 122 96 82 98 82 130 L 82 236 C 82 246 90 250 100 250 L 180 250 C 190 250 198 246 198 236 L 198 130 C 198 98 158 96 158 80 L 158 46';
  s.path(bottle, { w: 2.25 }); s.line(118, 46, 126, 46, { w: 2.25 }); s.line(154, 46, 162, 46, { w: 2.25 });
  if (panel === 3) {
    s.rect(117, 24, 46, 22, { r: true, w: 2 });
    for (let x = 123; x < 162; x += 8) s.line(x, 27, x, 43, { w: 0.6 });
    for (const y of [150, 190, 230]) { s.line(112, y, 84, y, { arrow: true, w: 1.75 }); s.line(168, y, 196, y, { arrow: true, w: 1.75 }); }
    s.text(140, 130, 'ice', { wu: 40, pt: 12 });
    s.label(163, 34, 226, 34, 'Cap', 'l', { wu: 40 });
    s.label(183, 190, 226, 170, 'Push on the glass wall', 'l', { wu: 140 });
  } else {
    s.rect(125, 14, 30, 66, { fill: 'CFCFCF' });
    // jagged cracks running through the wall
    s.path('M 82 150 L 96 160 L 90 172 L 108 182 L 104 194 L 118 204 M 96 160 L 112 156 M 90 172 L 84 184', { w: 1.25 });
    s.path('M 198 196 L 184 204 L 190 216 L 170 224 L 174 236 L 160 242 M 184 204 L 172 198 M 170 224 L 156 220', { w: 1.25 });
    s.label(155, 28, 226, 28, 'Ice plug', 'l', { wu: 60 });
    s.label(188, 214, 226, 214, 'Crack lines', 'l', { wu: 80 });
  }
  return done(s, 370, 262);
}
// Modulation traces, four equal intervals. The voice signal is one slow cycle; the FM wave keeps
// its amplitude and speeds up where the voice is above the middle level.
function waveTrace(kind, interval) {
  const s = sheet();
  s.line(2, 18, 70, 18, { color: '999999', dash: true, w: 0.5 });
  const pts = [], n = 192, carrier = 2, deviation = 0.9;
  for (let i = 0; i <= n; i++) {
    const t = interval + i / n;                                    // in intervals
    let v;
    if (kind === 'voice') v = Math.sin(Math.PI * t / 2);
    else {
      const phase = carrier * t + (kind === 'fm' ? deviation * (2 / Math.PI) * (1 - Math.cos(Math.PI * t / 2)) : 0);
      v = Math.sin(2 * Math.PI * phase);
    }
    pts.push([3 + 66 * i / n, 18 - 13 * v]);
  }
  if (!['carrier', 'voice', 'fm'].includes(kind)) throw new Error('wave_trace: kind must be carrier, voice or fm');
  s.shapes.push(paths.path(paths.smooth(pts), { w: 1 }));
  return done(s, 72, 36);
}
// alpha stops at paper, beta-minus at aluminium, gamma is only weakened by thick lead
function penetration() {
  const s = sheet(), barrier = (x, w, words, fill) => { s.rect(x, 34, w, 176, { fill }); s.text(x + w / 2, 20, words, { bold: true, wu: 80 }); };
  s.rect(6, 60, 30, 124, { fill: 'EDEDED' }); s.text(21, 198, 'Source', { wu: 44 });
  barrier(178, 8, 'Paper', 'FFFFFF'); barrier(266, 18, 'Aluminium', 'CFCFCF'); barrier(356, 56, 'Thick lead', '8F8F8F');
  const cross = (x, y) => { s.line(x - 7, y - 7, x + 7, y + 7, { w: 2.25 }); s.line(x - 7, y + 7, x + 7, y - 7, { w: 2.25 }); };
  [['Alpha (α)', 76, 178], ['Beta-minus (β⁻)', 122, 266]].forEach(([name, y, end]) => {
    s.line(36, y, end - 6, y, { arrow: true, w: 2 }); cross(end - 2, y); s.text(42, y - 11, name, { align: 'l', wu: 110 });
  });
  s.line(36, 168, 356, 168, { arrow: true, w: 2 }); s.text(42, 157, 'Gamma (γ)', { align: 'l', wu: 110 });
  s.line(412, 168, 474, 168, { arrow: true, dash: true, w: 1.25 }); s.text(444, 150, 'weaker', { wu: 60 });
  return done(s, 480, 214);
}
function tidalBulges() {
  const s = sheet();
  s.ell(170, 100, 112, 70, { fill: 'D6E8F5', w: 1.25 });
  s.ell(170, 100, 66, 66, { fill: 'FFFFFF', w: 1.75 });
  s.dot(170, 100, 3); s.text(170, 116, 'Earth’s centre', { wu: 90 });
  s.ell(430, 100, 24, 24, { fill: 'D9D9D9', w: 1.5 }); s.text(430, 138, 'Moon', { wu: 50, bold: true });
  s.label(70, 100, 40, 182, 'Ocean bulge', 'c', { wu: 90 });
  s.label(270, 100, 300, 182, 'Ocean bulge', 'c', { wu: 90 });
  s.line(300, 100, 390, 100, { dash: true, w: 0.9 });
  return done(s, 466, 194);
}
function atmosphereStarter() {
  const s = sheet();
  const band = (y, h, words, fill) => { s.rect(10, y, 460, h, { fill, line: GREY, w: 0.8 }); s.text(240, y + 14, words, { bold: true, wu: 110 }); };
  band(10, 60, 'Space', 'FFFFFF'); band(70, 90, 'Stratosphere', 'F4F4F4'); band(160, 90, 'Troposphere', 'EAEAEA'); band(250, 34, 'Earth’s surface', 'CFCFCF');
  s.ell(46, 40, 16, 16, { w: 1.5 });
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; s.line(46 + 20 * Math.cos(a), 40 + 20 * Math.sin(a), 46 + 27 * Math.cos(a), 40 + 27 * Math.sin(a), { w: 1.25 }); }
  s.text(84, 26, 'Sun', { align: 'l', wu: 40 });
  s.line(62, 62, 112, 248, { arrow: true, w: 2.5 });
  s.text(104, 100, 'incoming solar', { align: 'l', wu: 110 }); s.text(104, 116, 'shortwave radiation', { align: 'l', wu: 130 });
  s.line(422, 248, 422, 24, { arrow: true, w: 2.5 });
  s.text(414, 100, 'outgoing infrared', { align: 'r', wu: 110 }); s.text(414, 116, 'radiation', { align: 'r', wu: 110 });
  return done(s, 480, 294);
}

// ---------------------------------------------------------------- one electron between two energy levels
function electronJump() {
  const s = sheet();
  s.line(90, 30, 300, 30, { w: 1.75, dash: true }); s.line(90, 130, 300, 130, { w: 1.75 });
  s.text(82, 30, 'Higher energy level', { align: 'r', wu: 110 }); s.text(82, 130, 'Shell 3', { align: 'r', wu: 60 });
  s.ell(195, 30, 7, 7); s.dot(195, 130, 7);
  s.line(165, 121, 165, 40, { arrow: true, w: 2 }); s.line(225, 40, 225, 121, { arrow: true, w: 2 });
  s.text(150, 80, 'A', { bold: true, pt: 13, wu: 20 }); s.text(240, 80, 'B', { bold: true, pt: 13, wu: 20 });
  return done(s, 310, 150);
}

const DRAWINGS = {
  knife_edges: knifeEdges, kenya_flag: kenyaFlag,
  enlargement_outlines: enlargementOutlines, lighthouse_mark_scheme: lighthouseMarkScheme, kericho_plot: kerichoPlot, courtyard_plan: courtyardPlan,
  matatu_map: matatuMap, sketch_axes: sketchAxes,
  spring_curve: springCurve, frozen_bottle: sp => frozenBottle(sp.panel), wave_trace: sp => waveTrace(sp.kind, sp.interval),
  penetration, tidal_bulges: tidalBulges, atmosphere_starter: atmosphereStarter,
  electron_jump: electronJump, cone, square_pyramid_net: squarePyramidNet, pyramid_frustum_net: pyramidFrustumNet, sector_segment: sectorSegment,
  tilapia, mosquito, animal_cell_outline: animalCellOutline, animal_cell_labelled: animalCellLabelled,
  red_blood_cell: redBloodCell, nerve_cell: nerveCell, muscle_cell: muscleCell, sperm_cell: spermCell, egg_cell: eggCell, neutrophil,
  root_hair_cell: rootHairCell, root_hair_in_root: rootHairInRoot, guard_cells: guardCells, stoma_comparison: stomaComparison, pollen_grain: pollenGrain, palisade_cell: palisadeCell,
  maize, maize_labelled: maizeLabelled, leaf_section: leafSection, leaf_and_cell: leafAndCell, stem_lenticel: stemLenticel, mangrove_root: mangroveRoot,
  grasshopper_mouthparts: sp => mouthparts('grasshopper', !!sp.names), termite_mouthparts: () => mouthparts('termite', true),
  flamingo_beak: flamingoBeak, sunbird_beak: sunbirdBeak, tooth_key: toothKey, half_jaw: sp => halfJaw(sp.animal),
  runner, grasshopper_internal: grasshopperInternal, circulation: sp => circulation(sp.animal),
  heart_outside: heartOutside, heart_cut: heartCut, chest_views: chestViews, mitochondrion,
  lewis_atom: sp => lewisAtom(sp.symbol, sp.electrons),
};

function buildDrawing(sp) {
  if (!DRAWINGS[sp.drawing]) return { errors: [`drawing: drawing must be one of ${Object.keys(DRAWINGS).join(', ')}`] };
  return DRAWINGS[sp.drawing](sp);
}

module.exports = { buildDrawing, DRAWINGS };
