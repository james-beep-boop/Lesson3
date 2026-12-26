'use strict';

function drawEchoFrame(pptx, slide, x, y, size, alt) {
  const scale = size / 100;
  const line = { color: '24303A', width: 1.4 };
  const path = segments => slide.addShape(pptx.ShapeType.custGeom, {
    x, y, w: size, h: size, line, objectName: alt,
    points: segments.flatMap(segment => segment.map(([px, py], i) => ({
      x: px * scale, y: py * scale, moveTo: i === 0,
    }))),
  });
  const shape = (type, left, top, width, height) => slide.addShape(type, {
    x: x + left * scale, y: y + top * scale, w: width * scale, h: height * scale, line,
  });

  path([
    [[4, 20], [60, 20], [60, 80], [4, 80], [4, 20]],
    [[65, 40], [96, 40], [96, 80], [65, 80], [65, 40]],
    [[8, 74], [55, 74]],
    [[44, 29], [50, 29], [47, 37], [50, 42], [47, 51], [49, 57], [45, 67], [46, 74]],
    [[19, 58], [19, 65], [16, 73]],
    [[19, 65], [22, 73]],
    [[15, 62], [19, 59], [24, 61]],
  ]);
  shape(pptx.ShapeType.ellipse, 16, 51, 6, 7);
}

function drawNoonClock(pptx, slide, x, y, size, alt) {
  const centre = size / 2;
  const line = { color: '252E37', width: 1.5 };
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + 0.04 * size, y: y + 0.04 * size, w: 0.92 * size, h: 0.92 * size,
    line, fill: { color: 'FBFBF8' }, objectName: alt,
  });
  for (let hour = 1; hour <= 12; hour++) {
    const angle = hour * Math.PI / 6;
    const labelX = centre + size * 0.36 * Math.sin(angle);
    const labelY = centre - size * 0.36 * Math.cos(angle);
    const labelSize = size * 0.12;
    slide.addText(String(hour), {
      x: x + labelX - labelSize / 2, y: y + labelY - labelSize / 2,
      w: labelSize, h: labelSize, fontFace: 'Calibri', fontSize: 16,
      color: line.color, align: 'center', valign: 'middle', margin: 0,
    });
  }
  // At twelve o'clock both hands point straight up. The minute hand extends beyond the hour hand.
  for (const [length, width] of [[0.28, 2], [0.17, 5]]) {
    slide.addShape(pptx.ShapeType.line, {
      x: x + centre, y: y + centre - length * size, w: 0, h: length * size,
      line: { color: line.color, width },
    });
  }
  const pin = 0.045 * size;
  slide.addShape(pptx.ShapeType.ellipse, {
    x: x + centre - pin / 2, y: y + centre - pin / 2, w: pin, h: pin,
    line: { color: line.color, transparency: 100 }, fill: { color: line.color },
  });
}

function drawSievePlate(pptx, slide, x, y, size, alt) {
  const scale = size / 100;
  const cell = { color: '334155', width: 1.5 };
  const wall = '475569';
  slide.addShape(pptx.ShapeType.rect, {
    x: x + 34 * scale, y: y + 8 * scale, w: 32 * scale, h: 84 * scale,
    line: cell, fill: { color: 'E5F2EC' }, objectName: alt,
  });
  slide.addShape(pptx.ShapeType.rect, {
    x: x + 34 * scale, y: y + 47 * scale, w: 32 * scale, h: 6 * scale,
    line: { color: wall, transparency: 100 }, fill: { color: wall },
  });
  for (const left of [37, 43, 49, 55, 61]) {
    slide.addShape(pptx.ShapeType.roundRect, {
      x: x + left * scale, y: y + 47 * scale, w: 2 * scale, h: 6 * scale,
      line: { transparency: 100 }, fill: { color: 'E5F2EC' },
    });
  }
  for (const [label, left, top, targetX, targetY] of [
    ['Sieve tube\nelement', 0, 24, 40, 31], ['Sieve plate', 0, 53, 36, 50], ['Pore', 69, 34, 62, 49],
  ]) {
    const end = left ? left : 31;
    slide.addShape(pptx.ShapeType.line, {
      x: x + Math.min(end, targetX) * scale, y: y + Math.min(top, targetY) * scale,
      w: Math.abs(targetX - end) * scale, h: Math.abs(targetY - top) * scale,
      flipV: (targetX - end) * (targetY - top) < 0, line: { color: wall, width: 1.2 },
    });
    slide.addText(label, { x: x + left * scale, y: y + top * scale - 0.38, w: scale * 30, h: 0.76, margin: 0,
      fontFace: 'Calibri', fontSize: Math.min(17, size * 3.6), color: wall, align: left ? 'left' : 'right', valign: 'middle' });
  }
}

// Blank worksheet panels and tube outlines are editable PowerPoint shapes on a plain background.
function drawWorksheet(pptx, slide, id, alt, x, y, w, h) {
  const tubes = id === 'nairobi_four_unconnected_tube_outlines';
  const line = { color: '334155', width: 1.6 };
  const count = tubes ? 4 : 2;
  const height = Math.min(h, w * (tubes ? 0.48 : 0.66));
  const cell = w / count;
  for (let i = 0; i < count; i++) {
    const cx = x + (i + 0.5) * cell, top = y + (h - height) / 2;
    const width = tubes ? Math.min(cell / 3, 0.28) : cell - 0.16;
    slide.addShape(tubes ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
      x: cx - width / 2, y: top + 0.36, w: width, h: height - 0.38, line,
      fill: { color: 'FFFFFF' }, objectName: i ? 'Outline ' + (i + 1) : alt,
    });
    slide.addText(String(i + 1), { x: cx - 0.2, y: top, w: 0.4, h: 0.32, margin: 0, align: 'center',
      fontSize: 17, fontFace: 'Calibri', color: line.color, bold: true });
  }
}

module.exports = { drawEchoFrame, drawNoonClock, drawSievePlate, drawWorksheet };
