module.exports = function skipGuide() {
  for (const page of getCurrentPages()) {
    const guide = page.selectComponent?.('#quick-guide');
    if (guide) { guide.skipAll(); return; }
  }
};
