function controller() {
  if (typeof getCurrentPages !== 'function') return;
  const stack = getCurrentPages();
  const demo = stack.find(page => page.route === 'pages/demo/index' && page.currentStep?.());
  if (demo) return demo;
  for (const page of stack) {
    const guide = page.selectComponent?.('#quick-guide');
    if (guide?.currentStep?.()) return guide;
  }
}

module.exports = { controller };
