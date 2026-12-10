<script lang="ts">
  import { clock } from './format';

  /**
   * Thin song progress bar, interpolated locally between server updates.
   * `inline` puts the times either side of the bar (player bar); `stacked` puts them below.
   * Set `--bar` on a parent to change the bar's thickness.
   * `starting`: the song hasn't started yet, and what's going on; `stacked` shows it instead of the
   * times, after a moment, so quick starts don't flash it.
   */
  let {
    positionMs,
    durationMs,
    sampledAt,
    paused,
    clockOffset = 0,
    variant = 'stacked',
    starting = null,
  }: {
    positionMs: number;
    durationMs: number | null;
    sampledAt: number;
    paused: boolean;
    clockOffset?: number;
    variant?: 'inline' | 'stacked';
    starting?: string | null;
  } = $props();
  const waiting = $derived(starting !== null && variant === 'stacked');

  let now = $state(Date.now());
  $effect(() => {
    if (paused) return;
    const t = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });

  const position = $derived.by(() => {
    const p = paused ? positionMs : positionMs + (now + clockOffset - sampledAt);
    return durationMs ? Math.min(Math.max(p, 0), durationMs) : Math.max(p, 0);
  });
  const fraction = $derived(durationMs ? position / durationMs : 0);
  /** Without a length, or before the song starts, screen readers hear no made-up numbers. */
  const known = $derived(!!durationMs && !waiting);
</script>

<div
  class="progress {variant}"
  role="progressbar"
  aria-label="Song progress"
  aria-valuemin={known ? 0 : undefined}
  aria-valuemax={known ? Math.round(durationMs! / 1000) : undefined}
  aria-valuenow={known ? Math.round(position / 1000) : undefined}
  aria-valuetext={waiting ? starting : known ? `${clock(position)} of ${clock(durationMs)}` : clock(position)}
>
  {#if variant === 'inline'}<span class="time">{clock(position)}</span>{/if}
  <div class="track">
    {#if waiting}<div class="sweep"></div>{:else}<div class="fill" style:transform="scaleX({fraction})"></div>{/if}
  </div>
  {#if variant === 'inline'}
    <span class="time">{clock(durationMs)}</span>
  {:else if waiting}
    <p class="times"><span class="time starting">{starting}</span></p>
  {:else}
    <div class="times">
      <span class="time">{clock(position)}</span>
      <span class="time">{paused ? 'Paused' : ''}</span>
      <span class="time">{clock(durationMs)}</span>
    </div>
  {/if}
</div>

<style>
  .progress.inline {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }
  .track {
    flex: 1;
    height: var(--bar, 4px);
    border-radius: var(--bar, 4px);
    background: rgb(252 252 252 / 0.15);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: var(--text);
    transform-origin: left center;
    transition: transform 250ms linear;
    /* Moves on its own layer, without repainting what's behind it. */
    will-change: transform;
  }
  .times {
    display: flex;
    justify-content: space-between;
    margin-top: 0.5em;
  }
  /* A light that sweeps along the bar while the song gets ready. */
  .sweep {
    width: 30%;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, transparent, var(--text-2), transparent);
    animation:
      appear 300ms 1s both,
      sweep 1.6s 1s ease-in-out infinite;
  }
  .starting {
    flex: 1;
    min-width: 0;
    color: var(--text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    animation: appear 300ms 1s both;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  @keyframes sweep {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(333%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .sweep {
      animation: appear 300ms 1s both;
      transform: translateX(117%);
    }
  }
  .time {
    font-size: 0.75rem;
    line-height: 1.5;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .inline .time {
    min-width: 2.25rem;
  }
  .inline .time:first-child {
    text-align: right;
  }
  .times .time {
    font-size: inherit;
  }
</style>
