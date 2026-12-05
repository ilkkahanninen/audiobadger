<script lang="ts">
  import { fade } from 'svelte/transition';

  /**
   * The current song's artwork, blurred and darkened behind content, as TIDAL does behind
   * album headers (`hero`), the full-screen player (`full`) and the player bar (`bar`).
   * Plain CSS on an <img>, so artwork from other sites works without CORS.
   * The parent needs `position: relative` (or similar) and `isolation: isolate`.
   */
  let { src, variant = 'hero' }: { src: string | null; variant?: 'hero' | 'full' | 'bar' } = $props();
  let failed = $state<string | null>(null);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const duration = reduceMotion ? 0 : 900;
</script>

<div class="backdrop {variant}" aria-hidden="true">
  {#if src && failed !== src}
    {#key src}
      <img {src} alt="" transition:fade={{ duration }} onerror={() => (failed = src)} />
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
  img {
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

  /* Album header: the artwork, softened, fading into the page. */
  .hero img {
    filter: blur(28px) saturate(1.2) brightness(0.55);
    transform: scale(1.15);
  }
  .hero::after {
    background: linear-gradient(to bottom, rgb(0 0 0 / 0.15) 0%, rgb(0 0 0 / 0.55) 60%, var(--bg) 100%);
  }

  /* Full-screen player: a field of the artwork's colors. */
  .full img {
    filter: blur(90px) saturate(1.5) brightness(0.65);
    transform: scale(1.4);
  }
  .full::after {
    background: radial-gradient(ellipse at 30% 40%, rgb(0 0 0 / 0.05), rgb(0 0 0 / 0.5) 80%);
  }

  /* Player bar: just a tint. */
  .bar {
    background: var(--surface);
  }
  .bar img {
    filter: blur(40px) saturate(1.4) brightness(0.5);
    transform: scale(1.5);
    opacity: 0.55;
  }
  .bar::after {
    background: rgb(24 24 27 / 0.55);
  }
</style>
