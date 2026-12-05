<script lang="ts">
  import { fade } from 'svelte/transition';

  /**
   * The current song's artwork as a soft field of its colors behind content, as TIDAL does behind
   * album headers (`hero`), the full-screen player (`full`) and the player bar (`bar`).
   * The parent needs `position: relative` (or similar) and `isolation: isolate`.
   *
   * The blur is made once per song into a small bitmap, not with a live CSS blur: browsers redraw
   * a big live blur in pieces when content above it changes (the progress bar, every second), and
   * the pieces show as hard-edged patches. A bitmap is drawn the same everywhere.
   */
  let { src, variant = 'hero' }: { src: string | null; variant?: 'hero' | 'full' | 'bar' } = $props();
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = reduceMotion ? 0 : 900;

  /** The artwork that's loaded and shown. */
  let shown = $state<{ src: string; img: HTMLImageElement } | null>(null);

  $effect(() => {
    const want = src;
    if (!want) {
      shown = null;
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.src = want;
    img.decode().then(
      () => !cancelled && (shown = { src: want, img }),
      () => !cancelled && (shown = null),
    );
    return () => {
      cancelled = true;
    };
  });

  /** Side of the bitmap; the browser stretches it smoothly over the area. */
  const SIZE = 64;

  /**
   * Shrinks the artwork's middle square to a few pixels and grows it back, halving and doubling:
   * the browser's smoothing blends it into soft color, like a large blur. Works in every browser
   * (canvas blur filters don't), and artwork from other sites can be drawn without CORS.
   */
  function soften(canvas: HTMLCanvasElement, img: HTMLImageElement) {
    const step = (source: CanvasImageSource, size: number, crop?: [number, number, number, number]) => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      if (crop) ctx.drawImage(source, ...crop, 0, 0, size, size);
      else ctx.drawImage(source, 0, 0, size, size);
      return c;
    };
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const crop: [number, number, number, number] = [(img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side];
    let c = step(img, SIZE, crop);
    for (const size of [32, 16, 8, 16, 32]) c = step(c, size);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(c, 0, 0, SIZE, SIZE);
  }
</script>

<div class="backdrop {variant}" aria-hidden="true">
  {#if shown}
    {#key shown.src}
      <canvas width={SIZE} height={SIZE} use:soften={shown.img} transition:fade={{ duration }}></canvas>
    {/key}
  {/if}
</div>

<style>
  .backdrop {
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    pointer-events: none;
    background: var(--bg);
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .backdrop::after {
    content: '';
    position: absolute;
    inset: 0;
  }

  /* Album header: the artwork's colors, darkened, fading into the page. */
  .hero canvas {
    filter: saturate(1.2) brightness(0.55);
    transform: scale(1.15);
  }
  .hero::after {
    background: linear-gradient(to bottom, rgb(0 0 0 / 0.15) 0%, rgb(0 0 0 / 0.55) 60%, var(--bg) 100%);
  }

  /* Full-screen player: a field of the artwork's colors. */
  .full canvas {
    filter: saturate(1.5) brightness(0.65);
    transform: scale(1.4);
  }
  .full::after {
    background: radial-gradient(ellipse at 30% 40%, rgb(0 0 0 / 0.05), rgb(0 0 0 / 0.5) 80%);
  }

  /* Player bar: just a tint. */
  .bar {
    background: var(--surface);
  }
  .bar canvas {
    filter: saturate(1.4) brightness(0.5);
    transform: scale(1.5);
    opacity: 0.55;
  }
  .bar::after {
    background: rgb(24 24 27 / 0.55);
  }
</style>
