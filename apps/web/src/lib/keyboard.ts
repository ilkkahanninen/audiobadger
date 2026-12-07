/**
 * iOS Safari doesn't shrink the page when the on-screen keyboard opens: the keyboard covers its
 * bottom, and bottom sheets with it. This follows the part of the page left visible (the visual
 * viewport) and sets on the root element
 * - `--keyboard`: how much of the page's bottom is covered
 * - `--visible-height`: the height still visible.
 * Bottom sheets use them to sit above the keyboard. Without a keyboard they aren't set.
 */
export function followKeyboard(): void {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement.style;
  let frame = 0;

  const update = () => {
    frame = 0;
    const covered = window.innerHeight - viewport.height - viewport.offsetTop;
    // Zoomed in, less shows for another reason; the page is laid out as without zoom.
    if (viewport.scale < 1.01 && window.innerHeight - viewport.height > 1) {
      root.setProperty('--keyboard', `${Math.max(0, Math.round(covered))}px`);
      root.setProperty('--visible-height', `${Math.round(viewport.height)}px`);
    } else {
      root.removeProperty('--keyboard');
      root.removeProperty('--visible-height');
    }
  };
  const schedule = () => {
    frame ||= requestAnimationFrame(update);
  };
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  update();
}

/**
 * Puts the on-screen keyboard away by taking focus from the field. Call it before a sheet with a
 * focused field closes or changes: iOS Safari otherwise hides the keyboard without scrolling back,
 * and taps land below where they're aimed until the page is scrolled.
 */
export function closeKeyboard(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}
