function formatBytes(bytes) {
  if (bytes < 1024) return Math.round(bytes) + ' B';
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  return (bytes / 1024 ** unit).toFixed(1) + [' B',' KB',' MB',' GB'][unit];
}

module.exports = function progress(files, render, now = Date.now) {
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let index, offset, sent, phase, sampled, lastTime, speed;
  function draw() {
    const at = now(), elapsed = at - lastTime;
    if (elapsed >= 500) {
      speed = Math.max(0, sent - sampled) * 1000 / elapsed;
      sampled = sent;
      lastTime = at;
    }
    const bytes = Math.min(total, offset + sent);
    render({name: files[index].name, position: (index + 1) + '/' + files.length, phase,
      percent: Math.floor(100 * bytes / total), size: formatBytes(files[index].size), sent: formatBytes(bytes),
      total: formatBytes(total), speed: ['正在上传','正在下载','分块下载中'].includes(phase) && speed != null ? formatBytes(speed) + '/s' : ''});
  }
  return {
    start(i, alreadySent, initialPhase = '准备上传') {
      index = i;
      offset = files.slice(0,i).reduce((sum, f) => sum + f.size, 0);
      sent = sampled = alreadySent ? files[i].size : 0;
      lastTime = now(); speed = null; phase = initialPhase; draw();
    },
    update(stage, bytes) {
      const changed = phase !== stage;
      phase = stage; sent = Math.max(sent, Math.min(files[index].size, bytes || 0));
      if (changed) draw();
    },
    draw
  };
};
