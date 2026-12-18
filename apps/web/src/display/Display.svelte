<script lang="ts">
  import type { DisplayStateView } from '@badger/shared';
  import { fly } from 'svelte/transition';
  import Artwork from '../lib/Artwork.svelte';
  import Backdrop from '../lib/Backdrop.svelte';
  import { fitLine } from '../lib/fit-line';
  import { sourceLabel } from '../lib/format';
  import Icon from '../lib/Icon.svelte';
  import { Live } from '../lib/live.svelte';
  import { lockDown } from '../lib/lockdown';
  import Progress from '../lib/Progress.svelte';
  import TrackRow from '../lib/TrackRow.svelte';

  const params = new URLSearchParams(location.search);
  const kiosk = params.get('kiosk') === '1';
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // After an update, AudioBadger serves new pages: this one reloads itself, as the kiosk has no keys for it.
  const live = new Live<DisplayStateView>(kiosk ? '/ws/display?kiosk=1' : '/ws/display', 'display-state', { reloadOnUpdate: true });
  $effect(() => live.start());
  $effect(() => lockDown());
  // Everything on this page is sized in rem, so scale rem with the screen (TVs, 4K, portrait).
  $effect(() => {
    const root = document.documentElement;
    const previous = root.style.fontSize;
    root.style.fontSize = 'clamp(14px, 1.75vmin, 44px)';
    return () => (root.style.fontSize = previous);
  });

  const s = $derived(live.state);
  const np = $derived(s?.party.nowPlaying ?? null);
  const queued = $derived(s ? s.party.queue.filter((q) => q.status === 'queued') : []);

  // Show as many songs as fit on the screen, then "and N more". On short screens that can be none.
  let listHeight = $state(0);
  let rowHeight = $state(0);
  let moreHeight = $state(0);
  let listEl = $state<HTMLOListElement>();
  // Row height, from the first rendered row (rows are TrackRow components, so measure the DOM).
  $effect(() => {
    upNext;
    listHeight;
    const first = listEl?.firstElementChild as HTMLElement | null | undefined;
    if (first) rowHeight = first.offsetHeight;
  });
  const fits = $derived.by(() => {
    if (!rowHeight || !listHeight) return 4;
    const all = Math.floor(listHeight / rowHeight);
    if (queued.length <= all) return all;
    return Math.max(0, Math.floor((listHeight - (moreHeight || rowHeight / 2)) / rowHeight));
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

<div class="display" class:hide-pointer={kiosk || pointerIdle} class:idle={s && !np && queued.length === 0}>
  <Backdrop src={np?.artworkUrl ?? null} variant="full" />
  {#if !s}
    <p class="starting">Starting…</p>
  {:else}
    <!-- Like TIDAL's full-screen player: big cover over a field of the artwork's colors. -->
    <main class="now" aria-label="Now playing">
      {#if np}
        {#key np.id}
          <div class="np" in:fly={{ y: reduceMotion ? 0 : 24, duration: reduceMotion ? 0 : 450 }}>
            <div class="cover"><Artwork src={np.artworkUrl} size={600} fluid /></div>
            <div class="meta">
              <h2 class:long={np.title.length > 40}>{np.title}</h2>
              {#if np.artist}<p class="artist">{np.artist}</p>{/if}
              <p class="pick">
                {np.filler ? 'From earlier' : `${np.addedBy.nickname}’s pick`} ·
                {np.fallback ? 'YouTube' : sourceLabel(np.sourceKind, np.url)}
              </p>
            </div>
          </div>
        {/key}
        <div class="progress">
          <Progress
            positionMs={np.positionMs}
            durationMs={np.durationMs}
            sampledAt={np.sampledAt}
            paused={np.paused}
            starting={np.starting}
            clockOffset={live.clockOffset}
          />
        </div>
      {:else}
        <div class="empty-now">
          <h2>Nothing playing yet.</h2>
          <p class="artist">Scan the code and pick the first song.</p>
        </div>
      {/if}
    </main>

    <aside class="side">
      <section class="card join" class:with-wifi={!!s.wifi} aria-label="Join the party">
        {#if s.relay}
          <!-- Over the Internet: no Wi-Fi needed. The code logs in; others type the password. -->
          <div class="join-text">
            <h1>{s.party.partyName}</h1>
            <p class="lead">Scan to add songs and vote on what plays next.</p>
            <p class="url" use:fitLine={s.relay.host}>{s.relay.host}</p>
            <p class="password">Password <span class="code" use:fitLine={s.relay.password}>{s.relay.password.toUpperCase()}</span></p>
          </div>
          <div class="qr"><img src={s.relay.qrUrl} alt="" /></div>
        {:else if s.wifi}
          <!-- Two steps: phones that aren't on the Wi-Fi can't open the party app. -->
          <h1>{s.party.partyName}</h1>
          <div class="steps">
            <div class="step">
              <div class="qr"><img src={s.wifi.qrUrl} alt="" /></div>
              <p class="step-label"><span class="num">1</span>Join the Wi-Fi</p>
              <p class="value">{s.wifi.name}</p>
              {#if s.wifi.password}<p class="password">Password <span class="secret">{s.wifi.password}</span></p>{/if}
            </div>
            <div class="step">
              <div class="qr"><img src="/api/display/qr.svg?url={encodeURIComponent(joinUrl)}" alt="" /></div>
              <p class="step-label"><span class="num">2</span>Scan to add songs</p>
              <p class="value" use:fitLine={joinUrl}>{joinUrl.replace(/^http:\/\//, '')}</p>
            </div>
          </div>
        {:else}
          <div class="join-text">
            <h1>{s.party.partyName}</h1>
            <p class="lead">Scan to add songs and vote on what plays next.</p>
            <p class="url" use:fitLine={joinUrl}>{joinUrl.replace(/^http:\/\//, '')}</p>
          </div>
          <div class="qr"><img src="/api/display/qr.svg?url={encodeURIComponent(joinUrl)}" alt="" /></div>
        {/if}
      </section>

      <section class="card next" aria-label="Up next">
        <h3 class="eyebrow">Up next</h3>
        {#if queued.length === 0}
          <p class="empty">
            {np?.filler ? 'Songs from earlier play until someone adds one.' : 'The queue is empty. Add something!'}
          </p>
        {:else}
          <div class="fit" bind:clientHeight={listHeight}>
            <ol bind:this={listEl} style:--index-w="{String(upNext.length).length}ch">
              {#each upNext as item, i (item.id)}
                <TrackRow
                  index={i + 1}
                  title={item.title}
                  artist={item.artist}
                  artworkUrl={item.artworkUrl}
                  note="{item.addedBy.nickname}’s pick"
                >
                  {#snippet actions()}
                    {#if item.votes > 0}
                      <span class="votes" aria-label="{item.votes} votes"><Icon name="up" size={14} />{item.votes}</span>
                    {/if}
                  {/snippet}
                </TrackRow>
              {/each}
            </ol>
            {#if more > 0}
              <p class="more" bind:clientHeight={moreHeight}>
                {upNext.length > 0 ? `and ${more} more` : more} {more === 1 ? 'song' : 'songs'}{upNext.length > 0 ? '' : ' waiting'}
              </p>
            {/if}
          </div>
        {/if}
      </section>
    </aside>

    {#if !live.connected}<p class="status">Reconnecting…</p>{/if}
    {#if !kiosk && !fullscreen}<p class="status hint">Click anywhere to show full screen</p>{/if}
  {/if}
</div>

<style>
  .display {
    position: fixed;
    inset: 0;
    isolation: isolate;
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
    gap: 4vmin;
    padding: 5vmin;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    overflow: hidden;
  }
  .hide-pointer,
  .hide-pointer :global(*) {
    cursor: none !important;
  }
  .starting {
    grid-column: 1 / -1;
    place-self: center;
    color: var(--text-2);
    font-size: 2rem;
  }

  /* ---------- now playing ---------- */
  /*
   * The cover takes the height the words leave, staying square, so the block starts and ends level
   * with the cards beside it. On short screens it shrinks; the words never do.
   */
  .now {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 3vmin;
    container-type: inline-size;
  }
  .np {
    display: flex;
    flex-direction: column;
    /* Should the cover reach the column's width first, the words stay with the progress bar. */
    justify-content: flex-end;
    gap: 3.5vmin;
    flex: 1 1 auto;
    min-height: 0;
  }
  .cover {
    flex: 1 1 0;
    min-height: 0;
    max-height: 100cqi;
    aspect-ratio: 1;
    align-self: flex-start;
    border-radius: 0.4rem;
    box-shadow: 0 2vmin 6vmin rgb(0 0 0 / 0.45);
    --art-radius: 0.4rem;
  }
  .meta {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    min-width: 0;
    /* The title's size follows the room it has. */
    container-type: inline-size;
  }
  h2 {
    font-size: clamp(1.5rem, 9cqi, 3.5rem);
    line-height: 1.08;
    letter-spacing: -0.025em;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  /* Long titles, like a DJ set's, in smaller type. */
  h2.long {
    font-size: clamp(1.25rem, 6.5cqi, 2.75rem);
  }
  .artist {
    font-size: 1.75rem;
    font-weight: 550;
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .pick {
    font-size: 1.125rem;
    color: var(--text-2);
  }
  .progress {
    flex: none;
    --bar: 0.35rem;
    font-size: 1.125rem;
  }
  .empty-now {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }
  .empty-now h2 {
    margin-top: 1.5rem;
    font-size: 4rem;
  }

  /* ---------- side column: join card and up next ---------- */
  .side {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 3vmin;
  }
  .card {
    border-radius: 1.2vmin;
    /* No backdrop blur: the background is already soft, and a live blur over it shows seams. */
    background: rgb(0 0 0 / 0.38);
    padding: 3vmin;
  }
  .join {
    display: flex;
    align-items: center;
    gap: 3vmin;
    container-type: inline-size;
  }
  .join-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    container-type: inline-size;
  }
  /* Smaller in a narrow column, so a one-word name fits (4:3 screens). */
  .join h1 {
    font-size: min(2.25rem, 18cqi);
    line-height: 1.1;
    overflow-wrap: anywhere;
  }
  .lead {
    font-size: 1.125rem;
    color: var(--text-2);
  }
  /* Addresses shrink to fit their column on one line (fitLine) rather than break. */
  .url {
    font-size: 1.375rem;
    font-weight: 650;
  }
  /* At most half the card, so the party's name and password beside it never break mid-word. */
  .qr {
    flex: none;
    width: min(30vmin, 50cqi);
    padding: 1.2vmin;
    border-radius: 1vmin;
    background: #fff;
  }
  .qr img {
    display: block;
    width: 100%;
    aspect-ratio: 1;
    image-rendering: pixelated;
  }
  .join.with-wifi {
    flex-direction: column;
    align-items: stretch;
    gap: 2.5vmin;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 3vmin;
  }
  .step {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
    container-type: inline-size;
  }
  .step .qr {
    width: 100%;
    max-width: 30vmin;
    margin-bottom: 0.75rem;
  }
  .step-label {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-2);
    font-size: 1rem;
    font-weight: 600;
  }
  .num {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 0.875rem;
    font-weight: 750;
  }
  .value {
    font-size: min(1.375rem, 10cqi);
    font-weight: 650;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .password {
    color: var(--text-2);
    font-size: 1.125rem;
    overflow-wrap: anywhere;
  }
  .password .secret {
    color: var(--text);
    font-weight: 650;
  }
  /* Typed by guests who don't scan: big, and spaced so letters are easy to tell apart. */
  .password .code {
    display: block;
    /* Its own width doesn't stretch the column: it shrinks to fit instead (fitLine). */
    contain: inline-size;
    margin-top: 0.25rem;
    color: var(--text);
    font-size: 2.5rem;
    font-weight: 750;
    letter-spacing: 0.18em;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .next {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .next h3 {
    font-size: 0.875rem;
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
  }
  /* Rows can't be pointed at here, so they need no room for a hover background. */
  .next :global(.row) {
    padding-inline: 0;
  }
  .next :global(.row:hover) {
    background: none;
  }
  /* As tall as the three lines beside it: title, artist and whose pick. */
  .next :global(.art) {
    width: 4rem;
    height: 4rem;
  }
  /*
   * The numbers' column is as wide as the longest one, so they start on the heading's edge and sit
   * as far from the cover as the cover from the title.
   */
  .next :global(.index) {
    width: var(--index-w);
    justify-items: end;
  }
  .next {
    --title-size: 1.125rem;
  }
  .votes :global(svg) {
    width: 0.85em;
    height: 0.85em;
  }
  .votes {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
    padding: 0.2rem 0.65rem;
    border-radius: var(--pill);
    background: var(--accent);
    color: var(--accent-ink);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .empty,
  .more {
    padding-block: 0.5rem;
    color: var(--text-2);
    font-size: 1.0625rem;
  }

  /* Nothing playing or queued: the QR code is the whole point, so make it big. */
  .idle .join {
    flex-direction: column;
    align-items: stretch;
    text-align: center;
  }
  .idle .qr {
    width: min(48vmin, 100%);
    align-self: center;
  }
  .idle .side {
    justify-content: center;
  }
  .idle .next {
    flex: none;
    text-align: center;
  }
  .idle .step {
    align-items: center;
  }

  .status {
    position: fixed;
    right: 2vmin;
    bottom: 2vmin;
    padding: 0.5rem 1rem;
    border-radius: var(--pill);
    background: rgb(0 0 0 / 0.6);
    color: var(--text-2);
  }
  .hint {
    background: var(--surface-3);
    color: var(--text);
  }

  /* Portrait screens: now playing on top, the queue, then the join card. The queue gets what's left. */
  @media (orientation: portrait) {
    .display {
      display: flex;
      flex-direction: column;
    }
    .now {
      flex: none;
    }
    .cover {
      flex-basis: min(34vh, 100cqi);
    }
    .side {
      flex: 1 1 0;
      flex-direction: column-reverse;
    }
    .join {
      flex: none;
    }
    .qr {
      width: min(24vmin, 50cqi);
    }
    .step .qr {
      max-width: 24vmin;
    }
    /* One column, centred as one group: the words over the join card share its centre. */
    .display.idle {
      justify-content: center;
    }
    .idle .side {
      flex: none;
    }
    .idle .empty-now {
      text-align: center;
    }
  }
  /* Portrait tablets: the cover beside the words, so the queue still has room. Tall screens (TVs) keep the big cover. */
  @media (orientation: portrait) and (max-height: 1300px) {
    .np {
      flex-direction: row;
      align-items: center;
      gap: 4vmin;
    }
    .cover {
      flex: none;
      width: min(32vw, 26vh);
      align-self: center;
    }
    .meta {
      flex: 1 1 0;
    }
  }
</style>
