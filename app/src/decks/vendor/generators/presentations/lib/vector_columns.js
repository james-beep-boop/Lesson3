'use strict';

const { widthIn, heightIn } = require('./measure');
const TAG = 'Column vector ';

function measureColumns(block, width, pt) {
  const entries = block.vectors.map(({ name, rows }) => {
    const nameW = name ? widthIn(name + ' = ', pt, true) + pt / 110 : 0;
    const rowsW = Math.max(...rows.map(row => widthIn(row, pt, true))) + pt / 55;
    return { name, rows, nameW, rowsW, width: nameW + rowsW };
  });
  const lines = [[]];
  const rowHeight = pt * 2.75 / 72 + 0.1, gap = 0.28;
  let used = 0;
  for (const entry of entries) {
    if (used && used + gap + entry.width > width) { lines.push([]); used = 0; }
    const x = used ? used + gap : 0;
    lines.at(-1).push({ ...entry, x });
    used = x + entry.width;
  }
  const headingH = block.text ? heightIn(block.text, pt, width) + 0.12 : 0;
  return { lines, rowHeight, headingH, height: lines.length * rowHeight + headingH };
}

function drawColumns(pptx, slide, block, x, y, w, pt, options) {
  const g = measureColumns(block, w, pt), u = pt / 72;
  const base = { ...options, bold: true, wrap: false, margin: 0, fontSize: pt, valign: 'middle' };
  if (block.text) slide.addText(block.text, { ...options, x, y, w, h: g.headingH, fontSize: pt, valign: 'middle' });
  g.lines.forEach((line, i) => {
    const cy = y + g.headingH + (i + 0.5) * g.rowHeight;
    line.forEach(entry => {
      const left = x + entry.x, middle = left + entry.nameW, right = middle + entry.rowsW;
      if (entry.name) {
        const labelW = widthIn(entry.name, pt, true) + 0.04;
        slide.addText(entry.name, { ...base, objectName: TAG + 'name', x: left, y: cy - u * 0.53, w: labelW, h: u * 1.06 });
        slide.addShape(pptx.ShapeType.line, { objectName: TAG + 'arrow', x: left, y: cy - u * .62, w: labelW * .92, h: 0,
          line: { color: options.color, width: 1, endArrowType: 'triangle' } });
        slide.addText('=', { ...base, objectName: TAG + 'equals', x: left + labelW + 0.07,
          y: cy - u / 2, w: entry.nameW - labelW, h: u });
      }
      for (const [sign, x0] of [[1, middle], [-1, right]]) {
        const bracket = sign > 0 ? x0 : x0 - u * .20;
        slide.addShape(pptx.ShapeType.custGeom, { objectName: TAG + 'bracket', x: bracket, y: cy - u * 1.13, w: u * .20, h: u * 2.26,
          points: [{ x: sign > 0 ? u * .20 : 0, y: 0 }, { x: sign > 0 ? 0 : u * .20, y: 0 },
            { x: sign > 0 ? 0 : u * .20, y: u * 2.26 }, { x: sign > 0 ? u * .20 : 0, y: u * 2.26 }],
          line: { color: options.color, width: 1.25 }, fill: { type: 'none' } });
      }
      entry.rows.forEach((row, j) => slide.addText(row, { ...base, objectName: TAG + 'entry',
        x: middle + u * .12, y: cy + (j - 1) * u * 1.08, w: entry.rowsW - u * .24, h: u * 1.08, align: 'center' }));
    });
  });
}

// Group each adjacent equation's drawing and text without losing editable components.
function groupColumns(xml) {
  if (!xml.includes(TAG)) return xml;
  const idPattern = /<p:cNvPr id="(\d+)" name="([^"]*)"/;
  let nextId = Math.max(...[...xml.matchAll(/<p:cNvPr id="(\d+)"/g)].map(m => Number(m[1]))) + 1;
  return xml.replace(/(?:<p:(?:sp|cxnSp)>(?:(?!<\/p:(?:sp|cxnSp)>)[\s\S])*?<\/p:(?:sp|cxnSp)>)+/g, run => {
    if (!run.includes(TAG)) return run;
    let partial = [], out = '';
    for (const match of run.matchAll(/<p:(?:sp|cxnSp)>[\s\S]*?<\/p:(?:sp|cxnSp)>/g)) {
      const shape = match[0], name = idPattern.exec(shape)?.[2];
      if (!name?.startsWith(TAG)) { out += shape; continue; }
      partial.push(shape);
      if (partial.filter(part => idPattern.exec(part)?.[2] === TAG + 'entry').length < 2) continue;
      const boxes = partial.map(part => {
        const [, x, y, w, h] = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(part);
        return [Number(x), Number(y), Number(w), Number(h)];
      });
      const x = Math.min(...boxes.map(b => b[0])), y = Math.min(...boxes.map(b => b[1]));
      const w = Math.max(...boxes.map(b => b[0] + b[2])) - x, h = Math.max(...boxes.map(b => b[1] + b[3])) - y;
      out += `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${nextId++}" name="Column vector"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
        + `<p:grpSpPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${w}" cy="${h}"/></a:xfrm></p:grpSpPr>`
        + partial.join('') + '</p:grpSp>';
      partial = [];
    }
    return out + partial.join('');
  });
}

module.exports = { measureColumns, drawColumns, groupColumns };
