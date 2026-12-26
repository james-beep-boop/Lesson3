'use strict';

// A reviewed drawing can be supplied as an SVG plus an identically framed
// PNG for older viewers. Only a local artwork slug may enter a slide spec.
const fs = require('node:fs');
const path = require('node:path');
const { DIR } = require('./art');
function picture(id, alt, dir = DIR) {
  if (typeof id !== 'string' || !/^[a-z0-9_]+$/i.test(id) || !alt?.trim()) throw new Error('SVG picture needs an artwork ID and alt text');
  const base = path.join(dir, 'final', id);
  const png = fs.readFileSync(base + '.png');
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (!w || !h || !fs.existsSync(base + '.svg')) throw new Error('Missing SVG picture or PNG dimensions for ' + id);
  return { fig: { w, h, errors: [] }, printFigure: { file: base + '.png', alt, svg: id } };
}

async function embedPictures(zip, number, xml, dir = DIR) {
  if (!xml.includes('name="Reference SVG ')) return xml;
  const rel = `ppt/slides/_rels/slide${number}.xml.rels`;
  let rels = await zip.file(rel).async('string');
  const types = '[Content_Types].xml';
  let content = await zip.file(types).async('string');
  if (!content.includes('Extension="svg"')) {
    content = content.replace('<Default ', '<Default Extension="svg" ContentType="image/svg+xml"/><Default ');
    zip.file(types, content);
  }
  let index = 0;
  xml = xml.replace(/<p:pic>[\s\S]*?<\/p:pic>/g, pic => {
    const slug = pic.match(/name="Reference SVG ([a-z0-9_]+)"/i)?.[1];
    if (!slug) return pic;
    const id = 'rIdSvg' + (++index);
    const name = `drawing-${slug}.svg`;
    zip.file('ppt/media/' + name, fs.readFileSync(path.join(dir, 'final', slug + '.svg')));
    const link = `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${name}"/>`;
    rels = rels.replace('</Relationships>', link + '</Relationships>');
    if (!pic.includes('</a:blip>')) throw new Error('Missing picture fallback for ' + slug);
    return pic.replace('Reference SVG ' + slug, 'Reference figure').replace('</a:blip>',
      '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">' +
      `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${id}"/>` +
      '</a:ext></a:extLst></a:blip>');
  });
  zip.file(rel, rels);
  return xml;
}
module.exports = { picture, embedPictures };
