<script lang="ts">
  import { clock } from './format';

  /**
   * Thin song progress bar, interpolated locally between server updates.
   * `inline` puts the times either side of the bar (player bar); `stacked` puts them below.
   * Set `--bar` on a parent to change the bar's thickness.
   */
  let {
    positionMs,
    durationMs,
    sampledAt,
    paused,
    clockOffset = 0,
    variant = 'stacked',
  }: {
    positionMs: number;
    durationMs: number | null;
    sampledAt: number;
    paused: boolean;
    clockOffset?: number;
    variant?: 'inline' | 'stacked';
  } = $props();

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
</script>

<div
  class="progress {variant}"
  role="progressbar"
  aria-label="Song progress"
  aria-valuemin={0}
  aria-valuemax={Math.round((durationMs ?? 0) / 1000)}
  aria-valuenow={Math.round(position / 1000)}
  aria-valuetext="{clock(position)} of {clock(durationMs)}"
>
  {#if variant === 'inline'}<span class="time">{clock(position)}</span>{/if}
  <div class="track"><div class="fill" style:transform="scaleX({fraction})"></div></div>
  {#if variant === 'inline'}
    <span class="time">{clock(durationMs)}</span>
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
