/**
 * Makes a page hard to tamper with from its own keyboard, mouse or touch screen:
 * no context menu, selection, dragging, zooming, in-page shortcuts or back navigation,
 * and the screen is kept awake. Browser/OS shortcuts (Cmd+Q, Cmd+Tab) can't be blocked
 * by a web page; the server reopens the kiosk if it's quit.
 */
export function lockDown(): () => void {
  const prevent = (e: Event) => e.preventDefault();
  const onKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) e.preventDefault();
  };
  const onTouch = (e: TouchEvent) => {
    if (e.touches.length > 1) e.preventDefault();
  };
  // Trap back/forward navigation (keyboard, mouse buttons, swipe gestures).
  history.pushState({ locked: true }, '', location.href);
  const onPop = () => history.pushState({ locked: true }, '', location.href);

  const opts = { capture: true, passive: false } as const;
  addEventListener('contextmenu', prevent, opts);
  addEventListener('selectstart', prevent, opts);
  addEventListener('dragstart', prevent, opts);
  addEventListener('keydown', onKey, opts);
  addEventListener('keyup', onKey, opts);
  addEventListener('wheel', onWheel, opts);
  addEventListener('touchmove', onTouch, opts);
  addEventListener('gesturestart', prevent, opts);
  addEventListener('popstate', onPop);

  let wakeLock: WakeLockSentinel | null = null;
  const keepAwake = async () => {
    try {
      wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
    } catch {
      // Not allowed here (e.g. plain http on another device); the server keeps the laptop awake.
    }
  };
  const onVisible = () => document.visibilityState === 'visible' && void keepAwake();
  void keepAwake();
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    removeEventListener('contextmenu', prevent, opts);
    removeEventListener('selectstart', prevent, opts);
    removeEventListener('dragstart', prevent, opts);
    removeEventListener('keydown', onKey, opts);
    removeEventListener('keyup', onKey, opts);
    removeEventListener('wheel', onWheel, opts);
    removeEventListener('touchmove', onTouch, opts);
    removeEventListener('gesturestart', prevent, opts);
    removeEventListener('popstate', onPop);
    document.removeEventListener('visibilitychange', onVisible);
    void wakeLock?.release();
  };
}
