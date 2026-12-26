'use strict';

// Inline DrawingML groups keep each line, label and shape editable in Word.
const { ImageRun, ImportedXmlComponent, Paragraph, AlignmentType } = require('docx');
const paths = require('./figure_paths');
const { buildFigure } = require('./figures');
const { widthIn } = require('./measure');

// A text box is at least as wide as its words: Word wraps a label whose box, scaled down with
// the drawing, is narrower than the fixed point size needs ("h = 4 / cm").
const boxWidth = (s, scale) => Math.max(s.wu || 30, (widthIn(s.text, s.pt || 11, s.bold, s.italic) * 72 * 1.08 + 4) / scale);
const NS = 'http://schemas.microsoft.com/office/word/2010/wordprocessing';
const EMU_PER_PT = 12700;
const emu = n => Math.round(n * EMU_PER_PT);
const escape = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colour = c => c ? `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>` : '<a:noFill/>';

function shapeXml(shape, scale) {
  const { t, color, fill, line, dash, arrow } = shape;
  let x, y, width, height, preset, geometry, flip = '', label = '';
  if (t === 'line') {
    x = Math.min(shape.x1, shape.x2);
    y = Math.min(shape.y1, shape.y2);
    width = Math.abs(shape.x2 - shape.x1);
    height = Math.abs(shape.y2 - shape.y1);
    preset = 'line';
    if (shape.x2 < shape.x1) flip += ' flipH="1"';
    if (shape.y2 < shape.y1) flip += ' flipV="1"';
  } else if (t === 'path') {
    const { x0, y0, x1, y1 } = paths.bounds(shape.points);
    x = x0; y = y0; width = Math.max(0.001, x1 - x0); height = Math.max(0.001, y1 - y0);
    const point = (a, b) => `<a:pt x="${emu(a * scale)}" y="${emu(b * scale)}"/>`;
    const commands = paths.transform(shape.points, v => v - x, v => v - y).map((p, i) => {
      if (p.close) return '<a:close/>';
      if (p.curve) return `<a:cubicBezTo>${point(p.curve.x1, p.curve.y1)}${point(p.curve.x2, p.curve.y2)}${point(p.x, p.y)}</a:cubicBezTo>`;
      const tag = p.moveTo || i === 0 ? 'moveTo' : 'lnTo';
      return `<a:${tag}>${point(p.x, p.y)}</a:${tag}>`;
    }).join('');
    geometry = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="${emu(width * scale)}" h="${emu(height * scale)}">${commands}</a:path></a:pathLst></a:custGeom>`;
  } else if (t === 'ell') {
    x = shape.cx - shape.rx;
    y = shape.cy - shape.ry;
    width = shape.rx * 2;
    height = shape.ry * 2;
    preset = 'ellipse';
  } else if (t === 'rect') {
    ({ x, y, w: width, h: height } = shape);
    preset = shape.r ? 'roundRect' : 'rect';
  } else if (t === 'text') {
    width = boxWidth(shape, scale);
    height = (shape.pt || 11) * 1.7 / scale;
    x = shape.x - (shape.align === 'l' ? 0 : shape.align === 'r' ? width : width / 2);
    y = shape.y - height / 2;
    preset = 'rect';
    const justify = { l: 'left', r: 'right' }[shape.align] || 'center';
    const pt = Math.round((shape.pt || 11) * 2);
    label = `<wps:txbx><w:txbxContent><w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:jc w:val="${justify}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>${shape.bold ? '<w:b/>' : ''}<w:sz w:val="${pt}"/><w:color w:val="${color || '222222'}"/></w:rPr><w:t xml:space="preserve">${escape(shape.text)}</w:t></w:r></w:p></w:txbxContent></wps:txbx>`;
  } else {
    throw new Error(`Unknown handout figure shape ${t}`);
  }
  const stroke = t === 'line' ? color || '222222' : line;
  const weight = t === 'rect' ? shape.w_ : shape.w;
  const pen = `<a:ln w="${emu(weight || 1)}">${colour(stroke)}${dash ? '<a:prstDash val="dash"/>' : ''}${arrow ? '<a:tailEnd type="triangle"/>' : ''}</a:ln>`;
  geometry ||= `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`;
  return `<wps:wsp><wps:cNvSpPr${label ? ' txBox="1"' : ''}/><wps:spPr><a:xfrm${flip}><a:off x="${emu(x * scale)}" y="${emu(y * scale)}"/><a:ext cx="${emu(width * scale)}" cy="${emu(height * scale)}"/></a:xfrm>${geometry}${colour(fill)}${pen}</wps:spPr>${label}<wps:bodyPr lIns="0" rIns="0" tIns="0" bIns="0" anchor="ctr"/></wps:wsp>`;
}

// Text boxes can reach past the stated frame; the group frame must hold them too.
function frameOf({ w, h, shapes }, scale) {
  let x0 = 0, y0 = 0, x1 = w, y1 = h;
  for (const s of shapes) {
    let xs, ys;
    if (s.t === 'line') { xs = [s.x1, s.x2]; ys = [s.y1, s.y2]; }
    else if (s.t === 'ell') { xs = [s.cx - s.rx, s.cx + s.rx]; ys = [s.cy - s.ry, s.cy + s.ry]; }
    else if (s.t === 'path') { const b = paths.bounds(s.points); xs = [b.x0, b.x1]; ys = [b.y0, b.y1]; }
    else if (s.t === 'rect') { xs = [s.x, s.x + s.w]; ys = [s.y, s.y + s.h]; }
    else {
      const wide = boxWidth(s, scale), high = (s.pt || 11) * 1.7 / scale;
      const left = s.x - (s.align === 'l' ? 0 : s.align === 'r' ? wide : wide / 2);
      xs = [left, left + wide]; ys = [s.y - high / 2, s.y + high / 2];
    }
    x0 = Math.min(x0, ...xs); x1 = Math.max(x1, ...xs);
    y0 = Math.min(y0, ...ys); y1 = Math.max(y1, ...ys);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function shift(shape, { x, y }) {
  const out = { ...shape };
  if (shape.t === 'path') out.points = paths.transform(shape.points, v => v - x, v => v - y);
  for (const key of ['x', 'x1', 'x2', 'cx']) if (key in out) out[key] -= x;
  for (const key of ['y', 'y1', 'y2', 'cy']) if (key in out) out[key] -= y;
  return out;
}

function wordFigure(data, id, maxWidth = 470, keepNext = false) {
  if (data.family === 'drawing' && data.spec?.svg === true) {
    const { fig, printFigure } = require('./svg_picture').picture(data.spec.drawing, data.spec.alt);
    const scale = Math.min(maxWidth / fig.w, (data.width || maxWidth) / fig.w, (data.tall || 260) / fig.h);
    const image = new ImageRun({
      type: 'png', data: require('node:fs').readFileSync(printFigure.file),
      transformation: { width: fig.w * scale * 96 / 72, height: fig.h * scale * 96 / 72 },
      altText: { name: printFigure.svg, title: printFigure.alt, description: printFigure.alt },
    });
    return new Paragraph({ alignment: AlignmentType.CENTER, keepNext, children: [image] });
  }
  const figure = data.family ? buildFigure(data) : data;
  if (figure.errors?.length) throw new Error(figure.errors.join('; '));
  if (!(figure.w > 0 && figure.h > 0 && figure.shapes?.length)) {
    throw new Error('Handout figure needs a positive-size frame and shapes');
  }
  const tall = data.tall || 260;   // points; a grid that pupils draw on may ask for more
  const target = Math.min(maxWidth, data.width || maxWidth, tall * figure.w / figure.h);
  const frame = frameOf(figure, target / figure.w);
  const scale = Math.min(target / frame.w, tall / frame.h);
  const cx = emu(frame.w * scale), cy = emu(frame.h * scale);
  const extent = `cx="${cx}" cy="${cy}"`;
  // LibreOffice sizes a group by its children, not by chExt: without a full-frame
  // child it stretches, or even turns, the drawing. The first shape pins the frame.
  const contents = [{ t: 'rect', x: 0, y: 0, w: frame.w, h: frame.h }, ...figure.shapes.map(shape => shift(shape, frame))]
    .map(shape => shapeXml(shape, scale)).join('');
  const xml = `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${extent}/><wp:docPr id="${id}" name="Handout figure ${id}" descr="${escape(data.alt || '')}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="${NS}Group"><wpg:wgp xmlns:wpg="${NS}Group" xmlns:wps="${NS}Shape"><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/><a:chOff x="0" y="0"/><a:chExt ${extent}/></a:xfrm></wpg:grpSpPr>${contents}</wpg:wgp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  return new Paragraph({ keepNext, alignment: AlignmentType.CENTER, spacing: { before: 80, after: 100 },
    children: [ImportedXmlComponent.fromXmlString(xml)] });
}

module.exports = { wordFigure };
