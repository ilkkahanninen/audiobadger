<script lang="ts">
  import type { DisplayStateView } from '@badger/shared';
  import { fly } from 'svelte/transition';
  import Artwork from '../lib/Artwork.svelte';
  import { sourceLabel } from '../lib/format';
  import { Live } from '../lib/live.svelte';
  import { lockDown } from '../lib/lockdown';
  import Stripe from '../lib/Stripe.svelte';

  const params = new URLSearchParams(location.search);
  const kiosk = params.get('kiosk') === '1';
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const live = new Live<DisplayStateView>(kiosk ? '/ws/display?kiosk=1' : '/ws/display', 'display-state');
  $effect(() => live.start());
  $effect(() => lockDown());

  const s = $derived(live.state);
  const np = $derived(s?.party.nowPlaying ?? null);
  const queued = $derived(s ? s.party.queue.filter((q) => q.status === 'queued') : []);

  // Show as many songs as fit on the screen, then "and N more".
  let listHeight = $state(0);
  let rowHeight = $state(0);
  let moreHeight = $state(0);
  const fits = $derived.by(() => {
    if (!rowHeight || !listHeight) return 4;
    const all = Math.floor(listHeight / rowHeight);
    if (queued.length <= all) return Math.max(1, all);
    return Math.max(1, Math.floor((listHeight - (moreHeight || rowHeight / 2)) / rowHeight));
  });
  const upNext = $derived(queued.slice(0, fits));
  const more = $derived(queued.length - upNext.length);
  const joinUrl = $derived.by(() => {
    const wanted = params.get('join');
    return s && wanted && s.joinUrls.includes(wanted) ? wanted : (s?.joinUrl ?? '');
  });

  // Outside kiosk mode: offer full screen, and hide the pointer when it's idle.
  let fullscreen = $state(!!document.fullscreenElement);
  let pointerIdle = $state(true);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  function onPointer() {
    pointerIdle = false;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => (pointerIdle = true), 2000);
    if (!kiosk && !document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
  }
  $effect(() => {
    const onChange = () => (fullscreen = !!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  });
</script>

<svelte:window onpointerdown={onPointer} onpointermove={onPointer} />

<div class="display" class:hide-pointer={kiosk || pointerIdle}>
  {#if !s}
    <p class="starting">Starting…</p>
  {:else}
    <aside class="join">
      <h1>{s.party.partyName}</h1>
      <p class="lead">Scan to add songs and vote on what plays next.</p>
      <img class="qr" src="/api/display/qr.svg?url={encodeURIComponent(joinUrl)}" alt="" />
      <p class="url">{joinUrl.replace(/^http:\/\//, '')}</p>
    </aside>

    <main>
      <section class="now" aria-label="Now playing">
        {#if np}
          {#key np.id}
            <div class="np" in:fly={{ y: reduceMotion ? 0 : 24, duration: reduceMotion ? 0 : 450 }}>
              <div class="art"><Artwork src={np.artworkUrl} size={1000} /></div>
              <div class="meta">
                <h2>{np.title}</h2>
                {#if np.artist}<p class="artist">{np.artist}</p>{/if}
                <p class="pick">
                  {np.addedBy.nickname}’s pick, {np.fallback ? 'via YouTube' : `from ${sourceLabel(np.sourceKind, np.url)}`}
                </p>
              </div>
            </div>
          {/key}
          <div class="progress">
            <Stripe
              positionMs={np.positionMs}
              durationMs={np.durationMs}
              sampledAt={np.sampledAt}
              paused={np.paused}
              clockOffset={live.clockOffset}
            />
          </div>
        {:else}
          <h2 class="idle">Nothing playing yet.</h2>
          <p class="artist">Scan the code and pick the first song.</p>
        {/if}
      </section>

      <section class="next" aria-label="Up next">
        <h3>Up next</h3>
        {#if upNext.length === 0}
          <p class="empty">The queue is empty. Add something!</p>
        {:else}
          <div class="fit" bind:clientHeight={listHeight}>
            <ol>
              {#each upNext as item, i (item.id)}
                <li bind:clientHeight={() => 0, (h) => i === 0 && (rowHeight = h)}>
                  <Artwork src={item.artworkUrl} size={56} />
                  <div class="text">
                    <p class="title">{item.title}</p>
                    <p class="sub">
                      {item.artist ?? 'Unknown artist'}<span class="by">{item.addedBy.nickname}’s pick</span>
                    </p>
                  </div>
                  {#if item.votes > 0}
                    <span class="votes" aria-label="{item.votes} votes">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5l7 9H5z" /></svg>{item.votes}
                    </span>
                  {/if}
                </li>
              {/each}
            </ol>
            {#if more > 0}
              <p class="more" bind:clientHeight={moreHeight}>and {more} more {more === 1 ? 'song' : 'songs'}</p>
            {/if}
          </div>
        {/if}
      </section>
    </main>

    {#if !live.connected}<p class="status">Reconnecting…</p>{/if}
    {#if !kiosk && !fullscreen}<p class="status hint">Click anywhere to show full screen</p>{/if}
  {/if}
</div>

<style>
  .display {
    position: fixed;
    inset: 0;
    display: grid;
    grid-template-columns: minmax(0, 30fr) minmax(0, 70fr);
    background: var(--moss);
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    overflow: hidden;
    font-size: clamp(14px, 1.6vmin, 30px);
  }
  .hide-pointer,
  .hide-pointer :global(*) {
    cursor: none !important;
  }
  .starting {
    grid-column: 1 / -1;
    place-self: center;
    color: var(--fur);
    font-size: 2em;
  }

  /* Join panel: the bright stripe of the badger, visible from across the room. */
  .join {
    background: var(--stripe);
    color: var(--moss);
    padding: 6vmin 4vmin;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1.2em;
  }
  .join h1 {
    font-size: 3.2em;
    font-variation-settings: var(--casual);
    font-weight: 850;
    line-height: 1.05;
    overflow-wrap: anywhere;
  }
  .lead {
    font-size: 1.5em;
    line-height: 1.3;
  }
  .qr {
    width: 100%;
    max-width: 62vmin;
    aspect-ratio: 1;
    image-rendering: pixelated;
  }
  .url {
    font-size: 2em;
    font-weight: 750;
    font-variation-settings: var(--casual);
    overflow-wrap: anywhere;
  }

  main {
    min-width: 0;
    padding: 6vmin 5vmin;
    display: flex;
    flex-direction: column;
    gap: 5vmin;
    overflow: hidden;
  }

  .now {
    display: flex;
    flex-direction: column;
    gap: 3vmin;
  }
  .np {
    display: flex;
    align-items: center;
    gap: 4vmin;
  }
  .art {
    flex: none;
    width: 34vmin;
    height: 34vmin;
  }
  .art :global(.art) {
    width: 100% !important;
    height: 100% !important;
    border-radius: 1.2vmin;
  }
  .meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4em;
  }
  h2 {
    font-size: 4em;
    font-variation-settings: var(--casual);
    font-weight: 850;
    line-height: 1.05;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .artist {
    font-size: 2em;
  }
  .pick {
    font-size: 1.2em;
    color: var(--fur);
  }
  .idle {
    font-size: 4.5em;
  }
  .progress {
    font-size: 1.3em;
  }
  .progress :global(.band) {
    height: 1.6vmin;
    min-height: 10px;
  }
  .progress :global(.times) {
    font-size: 0.9em;
  }

  .next {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  h3 {
    font-size: 1.6em;
    font-variation-settings: var(--casual);
    font-weight: 800;
    margin-bottom: 0.5em;
  }
  .fit {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow: hidden;
  }
  li {
    display: flex;
    align-items: center;
    gap: 1em;
    padding: 0.55em 0;
    border-bottom: 1px solid var(--root);
  }
  li :global(.art) {
    width: 2.8em !important;
    height: 2.8em !important;
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .text p {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    font-size: 1.3em;
    font-weight: 650;
  }
  .sub {
    color: var(--fur);
  }
  .by {
    margin-left: 1.2em;
  }
  .votes {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 0.2em;
    padding: 0.25em 0.7em;
    border-radius: 999px;
    background: var(--lantern);
    color: var(--lantern-ink);
    font-weight: 750;
    font-size: 1.2em;
    font-variant-numeric: tabular-nums;
  }
  .votes svg {
    width: 0.9em;
    fill: currentColor;
  }
  .empty,
  .more {
    color: var(--fur);
    font-size: 1.2em;
    padding-top: 0.6em;
  }
  .status {
    position: fixed;
    right: 2vmin;
    bottom: 2vmin;
    padding: 0.5em 1em;
    border-radius: 999px;
    background: var(--burrow);
    color: var(--fur);
  }
  .hint {
    background: var(--root);
    color: var(--stripe);
  }

  /* Portrait screens: stack everything, QR at the bottom. */
  @media (orientation: portrait) {
    .display {
      grid-template-columns: 1fr;
      grid-template-rows: 1fr auto;
    }
    .join {
      order: 2;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      padding: 4vmin;
    }
    .join h1,
    .join .lead {
      flex-basis: 100%;
    }
    .qr {
      width: 32vmin;
    }
    .art {
      width: 28vmin;
      height: 28vmin;
    }
  }
</style>
