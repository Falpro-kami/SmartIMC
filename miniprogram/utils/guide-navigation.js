function controller() {
  if (typeof getCurrentPages !== 'function') return;
  for (const page of getCurrentPages()) {
    const guide = page.selectComponent?.('#quick-guide');
    if (guide?.currentStep?.()) return guide;
  }
}

module.exports = { controller };
