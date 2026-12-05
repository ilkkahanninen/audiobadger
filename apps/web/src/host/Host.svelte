<script lang="ts">
  import type { HostStateView } from '@badger/shared';
  import { api } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { sourceLabel } from '../lib/format';
  import { Live } from '../lib/live.svelte';
  import Stripe from '../lib/Stripe.svelte';
  import Guests from './Guests.svelte';
  import SettingsForm from './SettingsForm.svelte';
  import Sources from './Sources.svelte';

  const live = new Live<HostStateView>('/ws/host', 'host-state');
  $effect(() => live.start());

  let tab = $state<'queue' | 'guests' | 'sources' | 'settings'>('queue');
  let selectedUrl = $state<string | null>(null);
  let error = $state<string | null>(null);
  let volumeDraft = $state<number | null>(null);
  let screenId = $state<number | null>(null);
  let opening = $state(false);

  const s = $derived(live.state);
  const guestUrl = $derived(selectedUrl ?? s?.guestUrl ?? '');
  const np = $derived(s?.party.nowPlaying ?? null);
  const display = $derived(s?.display ?? null);
  // Default to an external screen: that's most likely the TV.
  const chosenScreen = $derived(screenId ?? display?.screens.find((x) => !x.main)?.id ?? display?.screens[0]?.id ?? null);
  const browserTabUrl = $derived(`/display?join=${encodeURIComponent(guestUrl)}`);

  async function openScreen() {
    opening = true;
    await act(() => api.post('/api/host/display/open', { joinUrl: guestUrl, ...(chosenScreen !== null ? { screenId: chosenScreen } : {}) }));
    opening = false;
  }

  const problems = $derived(s ? s.sources.filter((x) => !x.ok && !x.disabled && x.id !== 'spotify').length : 0);

  async function act(fn: () => Promise<unknown>) {
    error = null;
    try {
      await fn();
    } catch (err) {
      error = (err as Error).message;
    }
  }

  let volumeTimer: ReturnType<typeof setTimeout> | undefined;
  function setVolume(v: number) {
    volumeDraft = v;
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(async () => {
      await act(() => api.post('/api/host/volume', { volume: v }));
      volumeDraft = null;
    }, 150);
  }
</script>

{#if !s}
  <main class="loading">
    <p class="muted">
      {live.connected ? 'Loading…' : 'Connecting… Host controls only work on the laptop running Badger Audio.'}
    </p>
  </main>
{:else}
  <div class="layout">
    <aside class="join" aria-labelledby="join-heading">
      <h1 id="join-heading">{s.party.partyName}</h1>
      <p class="lead">Scan to add songs and vote.</p>
      <img class="qr" src="/api/host/qr?url={encodeURIComponent(guestUrl)}" alt="QR code for {guestUrl}" />
      <p class="url">{guestUrl.replace(/^http:\/\//, '')}</p>
      {#if s.guestUrls.length > 1}
        <label class="muted small">
          Network address
          <select bind:value={selectedUrl}>
            {#each s.guestUrls as u}<option value={u}>{u}</option>{/each}
          </select>
        </label>
      {/if}
      <p class="muted small">Phones must be on the same Wi-Fi as this laptop.</p>

      {#if display}
        <section class="screen" aria-labelledby="screen-heading">
          <h2 id="screen-heading">Party screen</h2>
          {#if display.running}
            <p class="small">
              {display.connected ? `Showing full screen on ${display.screen}.` : `Opening on ${display.screen}…`}
              Press ⌘-Tab to come back here. Quitting the party screen reopens it, so close it with this button.
            </p>
            <button class="btn btn-ink" onclick={() => act(() => api.post('/api/host/display/close'))}>Close party screen</button>
          {:else}
            <p class="small">The QR code, now playing and the queue on a full screen, with no controls.</p>
            {#if display.browser}
              {#if display.screens.length > 1}
                <label class="muted small">
                  Show on
                  <select value={chosenScreen} onchange={(e) => (screenId = Number(e.currentTarget.value))}>
                    {#each display.screens as sc (sc.id)}
                      <option value={sc.id}>{sc.name}{sc.main ? ' (this laptop)' : ''}</option>
                    {/each}
                  </select>
                </label>
              {/if}
              <button class="btn btn-ink" disabled={opening} onclick={openScreen}>
                {opening ? 'Opening…' : 'Open party screen'}
              </button>
            {:else}
              <p class="muted small">Install Google Chrome to lock the party screen in kiosk mode.</p>
            {/if}
            <a class="small" href={browserTabUrl} target="_blank" rel="noopener">Open in a browser tab instead</a>
          {/if}
          {#if display.error}<p class="small screen-error" role="alert">{display.error}</p>{/if}
        </section>
      {/if}
    </aside>

    <main class="control">
      {#if !live.connected}<p class="banner">Connection to the server lost. Reconnecting…</p>{/if}
      {#if s.playback.alert}<p class="banner">{s.playback.alert}</p>{/if}
      {#if error}<p class="banner error" role="alert">{error}</p>{/if}

      <section class="now" aria-label="Now playing">
        {#if np}
          <div class="np">
            <Artwork src={np.artworkUrl} size={88} />
            <div class="meta">
              <h2>{np.title}</h2>
              <p>{np.artist ?? ''}</p>
              <p class="muted small">
                {np.addedBy.nickname}’s pick, {np.fallback ? 'via YouTube' : `from ${sourceLabel(np.sourceKind, np.url)}`}
                {np.skipVotes > 0 ? `. ${np.skipVotes} of ${np.skipNeeded} skip votes` : ''}
              </p>
            </div>
          </div>
          <Stripe
            positionMs={np.positionMs}
            durationMs={np.durationMs}
            sampledAt={np.sampledAt}
            paused={np.paused}
            clockOffset={live.clockOffset}
          />
        {:else}
          <h2 class="idle">{s.playback.state === 'paused' ? 'Paused' : 'Nothing playing'}</h2>
          <p class="muted">Songs start as soon as a guest adds one.</p>
        {/if}

        <div class="controls">
          {#if s.playback.state === 'playing' || s.playback.state === 'starting'}
            <button class="btn" onclick={() => act(() => api.post('/api/host/pause'))}>Pause</button>
          {:else}
            <button class="btn btn-primary" onclick={() => act(() => api.post('/api/host/play'))}>Play</button>
          {/if}
          <button class="btn" disabled={!np} onclick={() => act(() => api.post('/api/host/skip'))}>Skip</button>
          {#if s.volume !== null}
            <label class="volume">
              <span>Volume</span>
              <input
                type="range"
                min="0"
                max="100"
                value={volumeDraft ?? s.volume}
                oninput={(e) => setVolume(Number(e.currentTarget.value))}
              />
              <span class="num">{volumeDraft ?? s.volume}</span>
            </label>
          {/if}
        </div>
      </section>

      <nav class="tabs" aria-label="Host sections">
        <button aria-current={tab === 'queue'} onclick={() => (tab = 'queue')}>Queue ({s.party.queue.length})</button>
        <button aria-current={tab === 'guests'} onclick={() => (tab = 'guests')}>
          Guests ({s.users.filter((u) => u.online).length} online)
        </button>
        <button aria-current={tab === 'sources'} onclick={() => (tab = 'sources')}>
          Music sources{problems > 0 ? ` (${problems} ${problems === 1 ? 'needs' : 'need'} attention)` : ''}
        </button>
        <button aria-current={tab === 'settings'} onclick={() => (tab = 'settings')}>Settings</button>
      </nav>

      {#if tab === 'queue'}
        {#if s.party.queue.length === 0}
          <p class="muted pad">The queue is empty.</p>
        {:else}
          <ol class="list">
            {#each s.party.queue as item (item.id)}
              <li>
                <Artwork src={item.artworkUrl} size={40} />
                <div class="grow">
                  <p class="strong">{item.title}</p>
                  <p class="muted small">
                    {item.artist ?? 'Unknown artist'}, {item.addedBy.nickname}’s pick, {item.votes}
                    {item.votes === 1 ? 'vote' : 'votes'}{item.status === 'pending' ? ', getting ready' : ''}{item.fallback ? ', via YouTube' : ''}
                  </p>
                </div>
                <button class="btn btn-quiet" onclick={() => act(() => api.delete(`/api/host/queue/${item.id}`))}>Remove</button>
              </li>
            {/each}
          </ol>
        {/if}
      {:else if tab === 'guests'}
        <Guests users={s.users} onError={(m) => (error = m)} />
      {:else if tab === 'sources'}
        <Sources sources={s.sources} onError={(m) => (error = m)} />
      {:else}
        <SettingsForm settings={s.settings} onError={(m) => (error = m)} />
      {/if}
    </main>
  </div>
{/if}

<style>
  .loading {
    padding: 20vh 2rem;
    text-align: center;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(18rem, 26rem) 1fr;
    min-height: 100dvh;
  }
  @media (max-width: 52rem) {
    .layout {
      grid-template-columns: 1fr;
    }
  }
  .join {
    background: var(--stripe);
    color: var(--moss);
    padding: 2.5rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .join h1 {
    font-size: var(--step-3);
    font-variation-settings: var(--casual);
    font-weight: 850;
  }
  .lead {
    font-size: var(--step-1);
  }
  .qr {
    width: 100%;
    max-width: 22rem;
    aspect-ratio: 1;
    margin: 0.5rem 0;
  }
  .url {
    font-size: var(--step-2);
    font-weight: 750;
    font-variation-settings: var(--casual);
    overflow-wrap: anywhere;
  }
  .join .muted {
    color: #4d5a51;
  }
  .join select {
    margin-top: 0.3rem;
    background: var(--stripe);
    border-color: #c9cec6;
    color: var(--moss);
  }
  .screen {
    margin-top: auto;
    padding-top: 1.25rem;
    border-top: 1px solid #c9cec6;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.6rem;
  }
  .screen h2 {
    font-size: var(--step-1);
    font-weight: 800;
    font-variation-settings: var(--casual);
  }
  .screen a {
    color: var(--moss);
    text-underline-offset: 0.2em;
  }
  .btn-ink {
    background: var(--moss);
    color: var(--stripe);
  }
  .screen-error {
    color: #a3281b;
    font-weight: 600;
  }
  .control {
    padding: 2rem clamp(1rem, 3vw, 2.5rem);
    max-width: 60rem;
  }
  .banner {
    margin: 0 0 1rem;
    padding: 0.7rem 1rem;
    border-radius: 0.6rem;
    background: var(--burrow);
    border-left: 4px solid var(--lantern);
  }
  .banner.error {
    border-left-color: var(--coral);
  }
  .now {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    padding-bottom: 1.5rem;
  }
  .np {
    display: flex;
    gap: 1.25rem;
    align-items: center;
  }
  .meta {
    min-width: 0;
  }
  .meta h2,
  .idle {
    font-size: var(--step-2);
    font-weight: 800;
  }
  .controls {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    flex-wrap: wrap;
  }
  .volume {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    margin-left: auto;
    color: var(--fur);
  }
  .volume input {
    width: 10rem;
    accent-color: var(--lantern);
  }
  .num {
    width: 2ch;
    font-variant-numeric: tabular-nums;
  }
  .tabs {
    display: flex;
    gap: 0.25rem;
    border-bottom: 1px solid var(--root);
    margin-bottom: 1rem;
    overflow-x: auto;
  }
  .tabs button {
    padding: 0.75rem 1rem;
    color: var(--fur);
    font-weight: 600;
    white-space: nowrap;
    border-bottom: 3px solid transparent;
  }
  .tabs button[aria-current='true'] {
    color: var(--stripe);
    border-bottom-color: var(--lantern);
  }
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 0.85rem;
    padding: 0.6rem 0;
    border-bottom: 1px solid var(--root);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .strong {
    font-weight: 650;
  }
  .small {
    font-size: var(--step--1);
  }
  .pad {
    padding: 1rem 0;
  }
</style>
