const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function layout(nodes, edges, width, height) {
  const unit = Math.max(48, Math.min(86, Math.sqrt(width * height / Math.max(1, nodes.length))));
  const positions = nodes.map((node, i) => {
    const angle = i * 2.3999632297;
    const radius = i ? unit * Math.sqrt(i) * 0.52 : 0;
    return { ...node, x: width / 2 + Math.cos(angle) * radius, y: height / 2 + Math.sin(angle) * radius, dx: 0, dy: 0 };
  });
  const byId = new Map(positions.map(node => [node.id, node]));
  const links = edges.map(edge => ({ ...edge, a: byId.get(edge.from), b: byId.get(edge.to) })).filter(edge => edge.a && edge.b);
  for (let step = 0; step < 110; step++) {
    for (const node of positions) {
      node.dx = (width / 2 - node.x) * 0.027;
      node.dy = (height / 2 - node.y) * 0.027;
    }
    for (let i = 0; i < positions.length; i++) {
      const a = positions[i];
      for (let j = i + 1; j < positions.length; j++) {
        const b = positions[j], length = Math.max(1, distance(a, b));
        const force = Math.min(15, unit * unit * 5 / (length * length)) / length;
        a.dx += (a.x - b.x) * force;
        a.dy += (a.y - b.y) * force;
        b.dx -= (a.x - b.x) * force;
        b.dy -= (a.y - b.y) * force;
      }
    }
    for (const { a, b } of links) {
      const length = Math.max(1, distance(a, b));
      const force = (length - unit * 1.3) * 0.12 / length;
      a.dx += (b.x - a.x) * force;
      a.dy += (b.y - a.y) * force;
      b.dx -= (b.x - a.x) * force;
      b.dy -= (b.y - a.y) * force;
    }
    const cooling = 1 - step / 120;
    for (const node of positions) {
      node.x += Math.max(-22, Math.min(22, node.dx)) * cooling;
      node.y += Math.max(-22, Math.min(22, node.dy)) * cooling;
    }
  }
  return { positions, links };
}

function fit(positions, width, height) {
  if (!positions.length) return { scale: 1, x: 0, y: 0 };
  const xs = positions.map(node => node.x), ys = positions.map(node => node.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const scale = Math.min(1, (width - 65) / Math.max(1, right - left), (height - 100) / Math.max(1, bottom - top));
  return { scale, x: (width - (left + right) * scale) / 2, y: (height - (top + bottom) * scale) / 2 };
}

function project(node, view) { return { x: node.x * view.scale + view.x, y: node.y * view.scale + view.y }; }

function segmentDistance(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const ratio = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return distance(point, { x: a.x + ratio * dx, y: a.y + ratio * dy });
}

module.exports = { distance, layout, fit, project, segmentDistance };
