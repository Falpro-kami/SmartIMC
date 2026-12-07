const knowledge = require('../../services/knowledge');
const { distance, layout, fit, project, segmentDistance } = require('./graph-layout');

const NODE_RADIUS = 9;
const short = (text, limit) => text.length > limit ? text.slice(0, limit) + '…' : text;
const center = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

Page(require('../../utils/member-page')({
  data: { query: '', appliedQuery: '', count: 0, edgeCount: 0, updated: '', page: 0, hasNext: false, loading: true,
    indexing: false, error: '', selection: null, documents: [], relationDetail: null, detailLoading: false, detailError: '' },
  onLoad() { this._cursors = [null]; this._detailToken = 0; },
  onShow() { return this.reload(); },
  onHide() {
    clearTimeout(this._indexTimer);
    this._token++;
    this.closeRelations();
    this.releaseCanvas();
    this._gesture = null;
  },
  onUnload() { clearTimeout(this._indexTimer); this._detailToken++; this.releaseCanvas(); },
  async onPullDownRefresh() {
    try { await this.load(0, this.data.appliedQuery); } finally { wx.stopPullDownRefresh(); }
  },
  reload() { return this.load(this.data.page, this.data.appliedQuery); },
  queryInput(event) { this.setData({ query: event.detail.value }); },
  search() { this.closeRelations(); return this.load(0, this.data.query.trim()); },
  searchEntity(event) {
    const query = event.currentTarget.dataset.entity;
    this.closeRelations();
    this.setData({ query });
    return this.load(0, query);
  },
  previous() { return this.load(this.data.page - 1, this.data.appliedQuery); },
  next() { return this.load(this.data.page + 1, this.data.appliedQuery); },
  async load(page, query, background = false) {
    const token = this._token = (this._token || 0) + 1;
    const current = () => this._token === token && this._memberActive && !this._memberUnloaded;
    const cursor = page ? this._cursors[page] : null;
    if (page < 0 || page && !cursor) return;
    clearTimeout(this._indexTimer);
    if (!background) this.setData({ loading: true, error: '' });
    try {
      const result = await knowledge.call('graph', { query, cursor });
      if (!current()) return;
      if (result.pending) this._indexTimer = setTimeout(() => this.load(page, query, true), 20000);
      if (background && this._network && result.updatedMs === this._network.updatedMs &&
        result.nodes.length === this._network.nodes.length && result.edges.length === this._network.edges.length) {
        this.setData({ indexing: !!result.pending });
        return;
      }
      this._cursors.length = page + 1;
      if (result.next) this._cursors.push(result.next);
      this._network = result;
      this._selected = null;
      this._gesture = null;
      this.setData({ appliedQuery: query, page, count: result.nodes.length, edgeCount: result.edges.length,
        documents: result.documents || [], updated: knowledge.date(result.updatedMs),
        hasNext: !!result.next, indexing: !!result.pending, selection: null }, () => {
        if (current()) this.prepareCanvas(current);
      });
    } catch (error) {
      this._selected = null;
      this._gesture = null;
      if (current()) this.setData({ error: error.message, count: 0, edgeCount: 0, selection: null, documents: [], updated: '' }, () => {
        if (current() && this._canvas) this._canvas.ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
      });
    } finally {
      if (current()) this.setData({ loading: false });
    }
  },
  prepareCanvas(current) {
    wx.createSelectorQuery().select('#knowledge-network').fields({ node: true, size: true, rect: true }).exec(([result]) => {
      if (!current()) return;
      if (!result?.node || !result.width || !result.height) {
        this.setData({ count: 0, error: '图谱画布暂时无法显示，请重试。' });
        return;
      }
      const ratio = wx.getWindowInfo?.().pixelRatio || 1;
      const { node, width, height, left, top } = result;
      node.width = width * ratio;
      node.height = height * ratio;
      const ctx = node.getContext('2d');
      ctx.scale(ratio, ratio);
      this.releaseCanvas();
      this._canvas = { node, ctx, width, height, left, top, frame: null };
      this._layout = layout(this._network.nodes, this._network.edges, width, height);
      this.resetView();
    });
  },
  resetView() {
    if (!this._canvas) return;
    const { width, height } = this._canvas;
    this._view = fit(this._layout.positions, width, height);
    this.draw();
  },
  zoom(event) {
    if (!this._canvas) return;
    const { width, height } = this._canvas;
    const point = { x: width / 2, y: height / 2 };
    this.zoomAt(this._view, point, point, Number(event.currentTarget.dataset.factor));
  },
  zoomAt(view, origin, target, factor) {
    const scale = Math.max(0.18, Math.min(3.5, view.scale * factor));
    const multiplier = scale / view.scale;
    this._view = { scale, x: target.x - (origin.x - view.x) * multiplier, y: target.y - (origin.y - view.y) * multiplier };
    this.requestDraw();
  },
  requestDraw() {
    const canvas = this._canvas;
    if (!canvas || !this.data.count || canvas.frame != null) return;
    if (!canvas.node.requestAnimationFrame) return this.draw();
    canvas.frame = canvas.node.requestAnimationFrame(() => {
      canvas.frame = null;
      if (canvas === this._canvas && this.data.count) this.draw();
    });
  },
  releaseCanvas() {
    const canvas = this._canvas;
    this._canvas = null;
    if (canvas?.frame != null) canvas.node.cancelAnimationFrame?.(canvas.frame);
  },
  draw() {
    const { ctx, width, height } = this._canvas;
    const { positions, links } = this._layout;
    const selected = this._selected;
    const points = new Map(positions.map(node => [node.id, project(node, this._view)]));
    ctx.clearRect(0, 0, width, height);
    for (const edge of links) {
      const a = points.get(edge.from), b = points.get(edge.to);
      const active = selected === edge.id || selected === edge.from || selected === edge.to;
      const length = distance(a, b);
      if (length < 2) continue;
      const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
      const end = { x: b.x - ux * (NODE_RADIUS + 1), y: b.y - uy * (NODE_RADIUS + 1) };
      ctx.strokeStyle = ctx.fillStyle = active ? '#4f78ae' : '#a9b8cb';
      ctx.lineWidth = active ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      if (length > 30) {
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - ux * 6 - uy * 3, end.y - uy * 6 + ux * 3);
        ctx.lineTo(end.x - ux * 6 + uy * 3, end.y - uy * 6 - ux * 3);
        ctx.fill();
      }
      if (active || (positions.length < 14 && length > 62)) {
        const point = center(a, b);
        this.drawLabel(short(edge.label, 10), point.x, point.y - 5, '#344e6e');
      }
    }
    for (const node of positions) {
      const { x, y } = points.get(node.id);
      const active = selected === node.id;
      ctx.fillStyle = node.type === '云盘文件' ? '#468779' : '#4f78ae';
      ctx.beginPath();
      ctx.arc(x, y, NODE_RADIUS + (active ? 3 : 0), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = active ? '#264a7f' : '#fff';
      ctx.lineWidth = active ? 2 : 1.5;
      ctx.stroke();
      if (active || positions.length < 20 || this._view.scale >= 0.85) {
        this.drawLabel(short(node.label, 10), x, y + NODE_RADIUS + 13, '#203751');
      }
    }
  },
  drawLabel(label, x, y, color) {
    const { ctx } = this._canvas;
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fbfcfe';
    ctx.strokeText(label, x, y);
    ctx.fillStyle = color;
    ctx.fillText(label, x, y);
  },
  touchPoint(touch) {
    return { x: touch.x ?? touch.clientX - this._canvas.left, y: touch.y ?? touch.clientY - this._canvas.top };
  },
  hitNode(point) {
    return this._layout.positions.map(node => ({ node, distance: distance(project(node, this._view), point) }))
      .filter(hit => hit.distance <= 20).sort((a, b) => a.distance - b.distance)[0]?.node;
  },
  startTouch(event) {
    if (!this._canvas || !this.data.count) return;
    const [a, b] = event.touches.map(touch => this.touchPoint(touch));
    if (!a) return;
    this._gesture = b ? { view: { ...this._view }, point: center(a, b), span: distance(a, b), moved: true } :
      { view: { ...this._view }, point: a, node: this.hitNode(a), moved: false };
  },
  moveTouch(event) {
    if (!this._canvas || !this._gesture) return;
    const [a, b] = event.touches.map(touch => this.touchPoint(touch));
    if (!a) return;
    const drag = this._gesture;
    if (b && drag.span) {
      this.zoomAt(drag.view, drag.point, center(a, b), distance(a, b) / drag.span);
      return;
    }
    if (b || drag.span || !drag.moved && distance(a, drag.point) < 5) return;
    drag.moved = true;
    if (drag.node) {
      drag.node.x = (a.x - this._view.x) / this._view.scale;
      drag.node.y = (a.y - this._view.y) / this._view.scale;
    } else this._view = { scale: drag.view.scale, x: drag.view.x + a.x - drag.point.x, y: drag.view.y + a.y - drag.point.y };
    this.requestDraw();
  },
  endTouch(event) {
    const drag = this._gesture;
    this._gesture = null;
    if (!this._canvas || !drag || drag.moved || event.touches.length) return;
    const hit = drag.node;
    const edge = hit ? null : this._layout.links.map(item => ({ item,
      distance: segmentDistance(drag.point, project(item.a, this._view), project(item.b, this._view)) }))
      .filter(item => item.distance <= 12).sort((a, b) => a.distance - b.distance)[0]?.item;
    this._selected = hit?.id || edge?.id;
    const selection = hit ? { title: hit.label + ' · ' + hit.type, sources: hit.sources, entity: hit.label } :
      edge ? { title: edge.a.label + ' → ' + (edge.relation || edge.label) + ' → ' + edge.b.label, sources: edge.sources } : null;
    this.setData({ selection });
    this.draw();
  },
  cancelTouch() { this._gesture = null; },
  openRelations(event) { return this.loadRelations(event.currentTarget.dataset.id); },
  retryRelations() { return this.loadRelations(this.data.relationDetail.id); },
  moreRelations() {
    const detail = this.data.relationDetail;
    if (detail?.next) return this.loadRelations(detail.id, detail.next);
  },
  closeRelations() {
    this._detailToken++;
    this.setData({ relationDetail: null, detailLoading: false, detailError: '' });
  },
  async loadRelations(id, cursor = '') {
    if (this.data.detailLoading || !/^kb_[a-f0-9]{32}$/.test(id)) return;
    const token = this._detailToken = (this._detailToken || 0) + 1;
    const current = () => token === this._detailToken && this._memberActive && !this._memberUnloaded;
    this.setData({ detailLoading: true, detailError: '',
      ...(cursor ? {} : { relationDetail: { id, title: this.data.documents.find(item => item.id === id)?.title || '', relations: [] } }) });
    try {
      const result = await knowledge.call('graphDetails', { id, cursor });
      if (!current()) return;
      const previous = cursor ? this.data.relationDetail.relations : [];
      const relations = [...new Map([...previous, ...result.relations].map(item => [item.id, item])).values()];
      this.setData({ relationDetail: { id, title: result.title, relations, next: result.next } });
    } catch (error) {
      if (current()) this.setData({ detailError: error.message });
    } finally {
      if (current()) this.setData({ detailLoading: false });
    }
  },
  openSource(event) {
    const { id } = event.currentTarget.dataset;
    if (/^kb_[a-f0-9]{32}$/.test(id)) wx.navigateTo({ url: knowledge.ROOT + '?id=' + id });
  }
}));
