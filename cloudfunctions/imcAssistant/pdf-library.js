// The PDF.js build bundled with unpdf uses Promise.try in its message handler.
// CloudBase Node 22 lacks this method, including in forked readers and workers.
module.exports = async function pdfLibrary() {
  if (typeof Promise.try !== 'function') {
    Object.defineProperty(Promise, 'try', {
      configurable: true, writable: true,
      value(callback, ...args) {
        return new this(resolve => resolve(callback(...args)));
      }
    });
  }
  return import('unpdf');
};
