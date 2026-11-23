const { lexer } = require('./vendor/marked');

const text = value => ({ type: 'text', text: String(value ?? '') });
const element = (name, children, style) => ({ type: 'node', name, ...(style ? { attrs: { style } } : {}), children });
const headings = [20, 17, 15, 14, 14, 14];
const inlineStyles = {
  strong: ['strong'], em: ['em'], del: ['span', 'text-decoration:line-through'],
  codespan: ['code', 'font-family:monospace;background:#e8edf6;padding:1px 3px;border-radius:3px']
};
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function unescape(value) {
  return String(value ?? '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code) => {
    if (code[0] !== '#') return entities[code.toLowerCase()] || entity;
    const hex = code[1].toLowerCase() === 'x';
    const point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

function inline(tokens) {
  return (tokens || []).flatMap(token => {
    const style = inlineStyles[token.type];
    if (style) return [element(style[0], token.tokens ? inline(token.tokens) : [text(unescape(token.text))], style[1])];
    if (token.type === 'br') return [element('br', [])];
    if (token.type === 'image') return [text(token.text || '图片')];
    if (token.type === 'link') return token.tokens ? inline(token.tokens) : [text(unescape(token.text))];
    return token.tokens ? inline(token.tokens) : [text(unescape(token.text ?? token.raw))];
  });
}

function blockNode(token) {
  const contents = () => token.tokens ? inline(token.tokens) : [text(unescape(token.text ?? token.raw))];
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading':
      return element('div', contents(), `font-size:${headings[token.depth - 1] || 14}px;font-weight:650;line-height:1.4;margin:8px 0 5px;color:#101b2b`);
    case 'code':
      return element('pre', [text(token.text)], 'font-family:monospace;white-space:pre-wrap;word-break:break-all;background:#e8edf6;padding:7px 9px;border-radius:6px;margin:5px 0');
    case 'blockquote':
      return element('div', token.tokens.map(blockNode).filter(Boolean), 'border-left:2px solid #91a8d1;padding-left:8px;margin:5px 0;color:#526173');
    case 'hr':
      return element('div', [], 'height:1px;background:#d7e0ed;margin:9px 0');
    case 'list':
      return element('div', token.items.map((item, index) => {
        const marker = item.task ? item.checked ? '☑ ' : '☐ ' : token.ordered ? `${(token.start || 1) + index}. ` : '• ';
        const children = item.tokens.map(part => part.type === 'text' ? element('span',
          part.tokens ? inline(part.tokens) : [text(unescape(part.text))]) : blockNode(part)).filter(Boolean);
        return element('div', [text(marker), ...children], 'padding-left:5px;margin:3px 0');
      }), 'margin:4px 0');
    default:
      return element('div', contents(), 'margin:3px 0');
  }
}

function table(token, id) {
  const row = (cells, index, header = false) => ({ id: index, header, cells: cells.map((cell, column) => ({
    id: column, align: token.align[column] || 'left', nodes: inline(cell.tokens)
  })) });
  return { id, type: 'table', rows: [row(token.header, 0, true), ...token.rows.map((cells, index) => row(cells, index + 1))] };
}

function parseReply(value, streaming = false) {
  if (!value) return { blocks: [], hasTable: false };
  const envelope = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:markdown|md)[ \t]*\r?\n([\s\S]*)$/i.exec(value.trim());
  let source = value;
  if (envelope) {
    const closingFence = new RegExp(`^ {0,3}${envelope[1][0]}{${envelope[1].length},}[ \\t]*$`, 'm').exec(envelope[2]);
    if (closingFence && closingFence.index + closingFence[0].length === envelope[2].length) {
      source = envelope[2].slice(0, closingFence.index).replace(/\r?\n$/, '');
    }
    else if (!closingFence && streaming) source = envelope[2];
  }
  try {
    const blocks = [];
    let nodes = [];
    const flush = () => {
      if (nodes.length) blocks.push({ id: blocks.length, type: 'rich', nodes });
      nodes = [];
    };
    for (const token of lexer(source, { gfm: true, breaks: true })) {
      if (token.type === 'table') { flush(); blocks.push(table(token, blocks.length)); }
      else {
        const node = blockNode(token);
        if (node) nodes.push(node);
      }
    }
    flush();
    return { blocks, hasTable: blocks.some(block => block.type === 'table') };
  } catch (_) {
    return { blocks: [{ id: 0, type: 'rich', nodes: [text(value)] }], hasTable: false };
  }
}

module.exports = { parseReply };
