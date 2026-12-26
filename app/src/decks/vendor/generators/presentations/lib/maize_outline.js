'use strict';

// A mature maize plant in outline, with the transport pathways left for learners to add.
// Drawn on a 100 x 100 grid: stem, tassel, five leaves joined to the stem, one cob, prop roots and roots.
// ['M', x, y] starts a stroke; ['L', x, y] is straight; ['C', x1, y1, x2, y2, x, y] is a curve.
const parts = [
  // ground, broken where the stem and roots pass
  ['M', 14, 84], ['L', 31, 84], ['M', 68, 84], ['L', 86, 84],
  // stem, two sides, slightly wider at the foot
  ['M', 47.3, 84], ['L', 48.2, 56], ['L', 49.2, 18], ['L', 51.8, 18], ['L', 52.8, 56], ['L', 53.7, 84],
  // nodes
  ['M', 48.8, 33], ['L', 52.2, 33], ['M', 48.4, 49], ['L', 52.6, 49], ['M', 47.9, 68], ['L', 53.1, 68],
  // tassel: spike and four branches, all from the top of the stem
  ['M', 50.5, 18], ['L', 50.5, 3],
  ['M', 50.5, 16], ['C', 48, 11, 45, 8, 40, 7],
  ['M', 50.5, 16], ['C', 53, 11, 56, 8, 61, 7],
  ['M', 50.5, 12], ['C', 49, 8, 47, 5, 44, 3],
  ['M', 50.5, 12], ['C', 52, 8, 54, 5, 57, 3],
  // upper right leaf: upper edge out to the tip, lower edge back to the stem, then midrib
  ['M', 52, 26], ['C', 62, 13, 80, 15, 91, 34], ['C', 79, 24, 64, 23, 52.3, 33],
  ['M', 52.2, 29.5], ['C', 63, 19, 79, 19, 91, 34],
  // second leaf, left
  ['M', 48.9, 32], ['C', 36, 19, 20, 22, 8, 42], ['C', 21, 31, 36, 30, 48.6, 40],
  ['M', 48.7, 36], ['C', 36, 25, 21, 26, 8, 42],
  // third leaf, right
  ['M', 52.6, 44], ['C', 66, 34, 83, 39, 93, 62], ['C', 80, 47, 66, 46, 52.8, 52],
  ['M', 52.7, 48], ['C', 66, 40, 82, 43, 93, 62],
  // cob in its husk, joined to the stem, with silks at the tip
  ['M', 48.3, 56], ['C', 42, 56, 37, 52, 35, 45], ['C', 41, 44, 47, 48, 48.4, 51],
  ['M', 48.3, 56], ['C', 44, 52, 40, 48, 35, 45],
  ['M', 35, 45], ['C', 33, 42, 31, 42, 29, 43],
  ['M', 35, 45], ['C', 34, 42, 33, 40, 31, 39],
  ['M', 35, 45], ['C', 36, 42, 36, 40, 35, 38],
  // fourth leaf, left
  ['M', 47.9, 61], ['C', 33, 52, 18, 58, 9, 77], ['C', 20, 65, 34, 64, 47.8, 68],
  ['M', 47.85, 64.5], ['C', 34, 58, 20, 61, 9, 77],
  // lowest leaf, right
  ['M', 53.1, 67], ['C', 64, 61, 77, 64, 86, 79], ['C', 74, 71, 64, 70, 53.4, 74],
  ['M', 53.2, 70.5], ['C', 64, 65, 76, 67, 86, 79],
  // prop roots from just above the ground
  ['M', 47.5, 77], ['C', 43, 78, 41, 81, 39, 84], ['M', 53.5, 77], ['C', 58, 78, 60, 81, 62, 84],
  // roots below ground
  ['M', 48, 84], ['C', 44, 87, 40, 89, 33, 90], ['M', 49, 84], ['C', 47, 89, 45, 93, 41, 96],
  ['M', 50.5, 84], ['C', 50, 89, 51, 93, 50, 98], ['M', 52, 84], ['C', 54, 89, 56, 93, 60, 96],
  ['M', 53, 84], ['C', 57, 87, 61, 89, 68, 90],
  ['M', 41, 89], ['L', 37, 93], ['M', 60, 89], ['L', 64, 93], ['M', 50.3, 91], ['L', 46, 95],
];

function drawMaizeOutline(pptx, slide, x, y, size, alt) {
  const k = size / 100;
  const points = parts.map(([cmd, ...v]) => {
    if (cmd === 'C') {
      return { x: v[4] * k, y: v[5] * k, curve: { type: 'cubic', x1: v[0] * k, y1: v[1] * k, x2: v[2] * k, y2: v[3] * k } };
    }
    const point = { x: v[0] * k, y: v[1] * k };
    if (cmd === 'M') point.moveTo = true;
    return point;
  });
  slide.addShape(pptx.ShapeType.custGeom, {
    x, y, w: size, h: size, points, objectName: alt,
    line: { color: '202020', width: 1.6 },
  });
}

module.exports = { drawMaizeOutline, parts };
