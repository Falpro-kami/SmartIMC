const posix = require('node:path').posix;
const { DOMParser } = require('@xmldom/xmldom');
const { jpeg, imageType } = require('./vision');

const images = new Set(['png', 'jpg', 'jpeg']);
const supports = ext => images.has(ext) || ext === 'pptx' || ext === 'pdf';
const visualOnly = ext => images.has(ext) || ext === 'pptx';
const elements = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));

function pptx(bytes) {
  const archive = new (require('adm-zip'))(bytes);
  const entries = archive.getEntries();
  if (!entries.length || entries.length > 2500 || entries.reduce((total, item) => total + item.header.size, 0) > 60 * 1024 * 1024) {
    throw new Error('Presentation archive exceeds processing bounds');
  }
  function xml(path) {
    const source = archive.readAsText(path);
    if (!source || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Invalid presentation XML');
    return new DOMParser({ errorHandler: { warning() {}, error() { throw new Error('Invalid presentation XML'); },
      fatalError() { throw new Error('Invalid presentation XML'); } } }).parseFromString(source, 'application/xml');
  }
  function relations(part) {
    const name = posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
    if (!archive.getEntry(name)) return new Map();
    return new Map(elements(xml(name), 'Relationship').flatMap(rel => {
      if (rel.getAttribute('TargetMode') === 'External') return [];
      const target = rel.getAttribute('Target');
      const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
      return archive.getEntry(path) ? [[rel.getAttribute('Id'), path]] : [];
    }));
  }
  const attribute = (node, name) => node.getAttribute('r:' + name) ||
    Array.from(node.attributes || []).find(attr => attr.localName === name && /relationships/.test(attr.namespaceURI || ''))?.value;
  const main = 'ppt/presentation.xml';
  const slideRels = relations(main);
  const slides = elements(xml(main), 'sldId').map(item => slideRels.get(attribute(item, 'id'))).filter(Boolean);
  return { count: slides.length, close: async () => {}, async read(index, { textOnly = false } = {}) {
    const path = slides[index];
    const document = xml(path);
    const linked = relations(path);
    const paragraphs = elements(document, 'p').map(node => elements(node, 't').map(item => item.textContent).join('')).filter(Boolean);
    const pictures = new Set(elements(document, 'blip').map(item => linked.get(attribute(item, 'embed'))).filter(Boolean));
    const rendered = [];
    let partial = false;
    let total = 0;
    for (const picture of textOnly ? [] : pictures) {
      const source = archive.readFile(picture);
      if (!source || !imageType(source) || rendered.length >= 12) { partial = true; continue; }
      try {
        const converted = await jpeg(source);
        if (total + converted.length > 8 * 1024 * 1024) { partial = true; continue; }
        rendered.push(converted);
        total += converted.length;
      } catch (_) { partial = true; }
    }
    for (const chart of elements(document, 'chart')) {
      const part = linked.get(attribute(chart, 'id'));
      if (!part) continue;
      for (const series of elements(xml(part), 'ser')) {
        const name = elements(series, 'tx').flatMap(node => elements(node, 'v').map(value => value.textContent)).join(' ');
        const values = elements(series, 'v').map(node => node.textContent).filter(Boolean);
        if (values.length) paragraphs.push(`图表系列 ${name || '未命名'}：${values.join('、')}`);
      }
    }
    return { text: paragraphs.join('\n'), images: rendered, partial };
  } };
}

async function pdf(bytes, textOnly = false) {
  const library = await require('./pdf-library')();
  const canvasImport = async () => require('@napi-rs/canvas');
  // Text extraction also runs on hosts without native drawing support.
  const CanvasFactory = textOnly ? undefined : await library.createIsomorphicCanvasFactory(canvasImport).catch(() => undefined);
  const remote = typeof bytes === 'string';
  const document = await library.getDocumentProxy(remote ? undefined : new Uint8Array(bytes), { ...(CanvasFactory ? { CanvasFactory } : {}), isEvalSupported: false,
    ...(remote ? { url: bytes, rangeChunkSize: 262144, disableStream: true, disableAutoFetch: true } : {}) });
  const { OPS } = await library.getResolvedPDFJS();
  const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat]);
  return { count: document.numPages, close: () => document.destroy(), async read(index, { includeText = false } = {}) {
    const page = await document.getPage(index + 1);
    try {
      const content = await page.getTextContent();
      const text = content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : '')).join('').trim();
      if (textOnly) return { text, images: [], partial: true };
      const { fnArray } = await page.getOperatorList();
      const graphic = fnArray.some(op => paint.has(op)) || fnArray.filter(op => op === OPS.constructPath).length >= 5;
      if (text && !graphic) return { text: includeText ? text : '', images: [] };
      if (!CanvasFactory) return { text: includeText ? text : '', images: [], partial: true };
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(1700 / Math.max(size.width, size.height), 3);
      const png = await library.renderPageAsImage(document, index + 1, { scale, canvasImport });
      return { text: includeText ? text : '', images: [await jpeg(Buffer.from(png))] };
    } finally { page.cleanup(); }
  } };
}

async function open(file, bytes) {
  if (file.ext === 'pdf') return pdf(bytes);
  if (file.ext === 'pptx') return pptx(bytes);
  if (!images.has(file.ext)) throw new Error('Unsupported visual attachment');
  return { count: 1, close: async () => {}, read: async () => ({ text: '', images: [await jpeg(bytes)] }) };
}

module.exports = { open, pdf, supports, visualOnly };
