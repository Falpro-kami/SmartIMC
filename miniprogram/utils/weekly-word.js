const { zipSync, strToU8 } = require('./vendor/fflate');
const form = require('./weekly-form');
const ns = 'http://schemas.openxmlformats.org';
const rel = ns + '/officeDocument/2006/relationships';
const xml = text => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const run = (text, style = '') => '<w:r><w:rPr>' + style + '</w:rPr><w:t xml:space="preserve">' + xml(text) + '</w:t></w:r>';
const para = (text, size = 22, center = false) => '<w:p><w:pPr>' + (center ? '<w:jc w:val="center"/>' : '') + '</w:pPr>' + run(text, (size > 22 ? '<w:b/>' : '') + '<w:sz w:val="' + size + '"/>') + '</w:p>';
const relationships = items => '<Relationships xmlns="' + ns + '/package/2006/relationships">' + items.join('') + '</Relationships>';
function drawing(id, width, height) {
  const scale = Math.min(9525, 5486400 / width, 8000000 / height);
  const cx = Math.round(scale * width), cy = Math.round(scale * height);
  return `<w:r><w:drawing><wp:inline><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="图片${id}"/><a:graphic><a:graphicData uri="${ns}/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="图片"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}
module.exports = async function weeklyWord({ period, owner, dateLabel, version, schema, loadImage }) {
  const parts = {}, links = [], images = new Map();
  const files = new Map(version.files.map(file => [file.id, file]));
  const body = [para(owner, 32, true), para(period.title), para('提交时间 ' + dateLabel)];
  let drawingId = 0;
  async function rich(ops) {
    let line = '';
    for (const op of ops) {
      if (typeof op.insert !== 'string') {
        const file = files.get(op.insert.image.slice(10));
        if (!file) throw new Error('提交记录中的图片不存在。');
        if (!images.has(file.id)) {
          const image = await loadImage(file), id = images.size + 1, path = 'media/' + id + '.' + file.ext;
          parts['word/' + path] = new Uint8Array(image.data);
          links.push(`<Relationship Id="img${id}" Type="${rel}/image" Target="${path}"/>`);
          images.set(file.id, { id, width: image.width, height: image.height });
        }
        const img = images.get(file.id);
        line += drawing(img.id, img.width, img.height).replace('wp:docPr id="' + img.id + '"', 'wp:docPr id="' + (++drawingId) + '"');
        continue;
      }
      const attr = op.attributes || {};
      const style = (attr.bold ? '<w:b/>' : '') + (attr.italic ? '<w:i/>' : '') + (attr.underline ? '<w:u w:val="single"/>' : '') + (attr.strike ? '<w:strike/>' : '');
      const segments = op.insert.split('\n');
      segments.forEach((segment, i) => {
        if (i) { body.push('<w:p>' + line + '</w:p>'); line = ''; }
        if (segment) line += run(segment, style);
      });
    }
    if (line) body.push('<w:p>' + line + '</w:p>');
  }
  for (const section of form.view(schema, version.answers, version.selectedFields, true)) {
    if (!section.fields.length) continue;
    body.push(para(section.titleLabel, 28));
    for (const field of section.fields) {
      if (!field.root) body.push(para(field.labelLabel, 24));
      if (field.isGroup) continue;
      if (field.value?.ops) await rich(field.value.ops);
      else if (field.type === 'attachment') field.value.forEach(id => body.push(para(files.get(id)?.name || '附件')));
      else body.push(para(field.displayValue));
    }
  }
  if (!schema) { body.push(para('提交附件', 26)); version.files.forEach(file => body.push(para(file.name))); }
  const add = (path, value) => { parts[path] = strToU8(value); };
  add('[Content_Types].xml', `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`);
  add('_rels/.rels', relationships([`<Relationship Id="doc" Type="${rel}/officeDocument" Target="word/document.xml"/>`]));
  add('word/_rels/document.xml.rels', relationships(links));
  add('word/document.xml', `<w:document xmlns:w="${ns}/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="${ns}/drawingml/2006/wordprocessingDrawing" xmlns:a="${ns}/drawingml/2006/main" xmlns:pic="${ns}/drawingml/2006/picture"><w:body>${body.join('')}<w:sectPr/></w:body></w:document>`);
  return zipSync(parts, { level: 0 }).buffer;
};
