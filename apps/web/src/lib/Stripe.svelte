<script lang="ts">
  import { clock } from './format';

  /**
   * The badger stripe: a thick band that fills as the song plays.
   * Position is interpolated locally between server updates.
   */
  let {
    positionMs,
    durationMs,
    sampledAt,
    paused,
    clockOffset = 0,
  }: { positionMs: number; durationMs: number | null; sampledAt: number; paused: boolean; clockOffset?: number } = $props();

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
  class="stripe"
  role="progressbar"
  aria-label="Song progress"
  aria-valuemin={0}
  aria-valuemax={Math.round((durationMs ?? 0) / 1000)}
  aria-valuenow={Math.round(position / 1000)}
  aria-valuetext="{clock(position)} of {clock(durationMs)}"
>
  <div class="band"><div class="fill" style:transform="scaleX({fraction})" class:paused></div></div>
  <div class="times">
    <span>{clock(position)}</span>
    <span>{paused ? 'Paused' : ''}</span>
    <span>{clock(durationMs)}</span>
  </div>
</div>

<style>
  .band {
    height: 0.875rem;
    border-radius: 999px;
    background: var(--root);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: var(--stripe);
    transform-origin: left center;
    transition: transform 250ms linear;
  }
  .fill.paused {
    background: var(--fur);
  }
  .times {
    display: flex;
    justify-content: space-between;
    margin-top: 0.4rem;
    font-size: var(--step--1);
    color: var(--fur);
    font-variant-numeric: tabular-nums;
  }
</style>
