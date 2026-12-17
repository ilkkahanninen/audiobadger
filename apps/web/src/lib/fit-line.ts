/**
 * Shrinks an element's type until its text fits on one line, for addresses: broken in two, they're
 * hard to read and type. The element's own font size is the largest it gets. Pass the text, so
 * a new one is fitted again.
 */
export function fitLine(node: HTMLElement, _text: string) {
  node.style.whiteSpace = 'nowrap';
  let frame = 0;
  let width = -1;

  const fit = () => {
    node.style.fontSize = '';
    const room = node.clientWidth;
    if (room === 0) return;
    let size = parseFloat(getComputedStyle(node).fontSize);
    // Measured again after each step: the font's optical sizing makes small letters relatively
    // wider, so the text doesn't narrow in proportion to its size.
    for (let step = 0; step < 8 && node.scrollWidth > room; step++) {
      size *= (room / node.scrollWidth) * 0.99;
      node.style.fontSize = `${size}px`;
    }
  };
  // Fitting changes the element's height, so it's done after the resize callback, not in it.
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fit);
  };

  const resized = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    later();
  });
  resized.observe(node);
  // The web font's letters are wider than the fallback's.
  document.fonts.addEventListener('loadingdone', later);
  void document.fonts.ready.then(later);

  return {
    update: later,
    destroy() {
      resized.disconnect();
      document.fonts.removeEventListener('loadingdone', later);
      cancelAnimationFrame(frame);
    },
  };
}
