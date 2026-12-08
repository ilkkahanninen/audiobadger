<script lang="ts">
  import type { HostStateView } from '@badger/shared';
  import { api } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import Backdrop from '../lib/Backdrop.svelte';
  import { clock, sourceLabel } from '../lib/format';
  import Icon, { type IconName } from '../lib/Icon.svelte';
  import { Live } from '../lib/live.svelte';
  import Notice from '../lib/Notice.svelte';
  import Progress from '../lib/Progress.svelte';
  import TrackRow from '../lib/TrackRow.svelte';
  import Guests from './Guests.svelte';
  import SettingsForm from './SettingsForm.svelte';
  import Sources from './Sources.svelte';

  type Tab = 'queue' | 'guests' | 'sources' | 'settings';

  const live = new Live<HostStateView>('/ws/host', 'host-state');
  $effect(() => live.start());

  let tab = $state<Tab>('queue');
  let selectedUrl = $state<string | null>(null);
  let error = $state<string | null>(null);
  let volumeDraft = $state<number | null>(null);
  let screenId = $state<number | null>(null);
  let opening = $state(false);
  type JoinView = 'internet' | 'app' | 'wifi';
  let chosenJoinView = $state<JoinView | null>(null);

  const s = $derived(live.state);
  // The chosen address, unless it's gone (a network change, or a new guest port).
  const guestUrl = $derived(selectedUrl && s?.guestUrls.includes(selectedUrl) ? selectedUrl : (s?.guestUrl ?? ''));
  const np = $derived(s?.party.nowPlaying ?? null);
  const display = $derived(s?.display ?? null);
  // Default to an external screen: that's most likely the TV.
  const chosenScreen = $derived(screenId ?? display?.screens.find((x) => !x.main)?.id ?? display?.screens[0]?.id ?? null);
  const browserTabUrl = $derived(`/display?join=${encodeURIComponent(guestUrl)}`);
  const playing = $derived(s?.playback.state === 'playing' || s?.playback.state === 'starting');
  const volume = $derived(volumeDraft ?? s?.volume ?? null);
  // While songs play through Roon, the slider sets the zone's volume.
  const volumeLabel = $derived.by(() => {
    if (!s?.settings.roonEnabled || !s.sources.find((x) => x.id === 'roon')?.ok) return 'Volume of this Mac';
    const zone = s.roon.zones.find((z) => z.id === s.settings.roonZoneId);
    return zone ? `Volume of ${zone.name} in Roon` : 'Volume';
  });
  const queueMs = $derived(s ? s.party.queue.reduce((sum, q) => sum + (q.durationMs ?? 0), 0) : 0);
  const online = $derived(s ? s.users.filter((u) => u.online).length : 0);
  const problems = $derived(s ? s.sources.filter((x) => !x.ok && !x.disabled).length : 0);
  // Which QR code the join box shows: over the Internet first while the relay is connected.
  const joinViews = $derived.by(() => {
    const views: { id: JoinView; label: string }[] = [];
    if (s?.relayJoin) views.push({ id: 'internet', label: 'Internet' });
    views.push({ id: 'app', label: 'Party app' });
    if (s?.wifi) views.push({ id: 'wifi', label: 'Wi-Fi' });
    return views;
  });
  const joinView = $derived(joinViews.find((v) => v.id === chosenJoinView)?.id ?? joinViews[0]!.id);
  const loginsPausedUntil = $derived(
    s?.relay.lockedUntil ? new Date(s.relay.lockedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null,
  );

  const NAV: { id: Tab; label: string; icon: IconName }[] = [
    { id: 'queue', label: 'Queue', icon: 'queue' },
    { id: 'guests', label: 'Guests', icon: 'guests' },
    { id: 'sources', label: 'Music sources', icon: 'sources' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];

  async function openScreen() {
    opening = true;
    await act(() => api.post('/api/host/display/open', { joinUrl: guestUrl, ...(chosenScreen !== null ? { screenId: chosenScreen } : {}) }));
    opening = false;
  }

  async function act(fn: () => Promise<unknown>) {
    error = null;
    try {
      await fn();
    } catch (err) {
      error = (err as Error).message;
    }
  }

  const togglePlay = () => act(() => api.post(playing ? '/api/host/pause' : '/api/host/play'));
  const skip = () => act(() => api.post('/api/host/skip'));

  let volumeTimer: ReturnType<typeof setTimeout> | undefined;
  function setVolume(v: number) {
    volumeDraft = v;
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(async () => {
      await act(() => api.post('/api/host/volume', { volume: v }));
      volumeDraft = null;
    }, 150);
  }

  function pickNote(item: {
    addedBy: { nickname: string };
    fallback: string | null;
    sourceKind: string;
    url: string | null;
    filler?: boolean;
  }) {
    const who = item.filler ? 'From earlier' : `${item.addedBy.nickname}’s pick`;
    return `${who} · ${item.fallback ? 'YouTube' : sourceLabel(item.sourceKind, item.url)}`;
  }
</script>

{#if !s}
  <main class="loading">
    <p class="muted">
      {live.connected ? 'Loading…' : 'Connecting… Host controls only work on the laptop running AudioBadger.'}
    </p>
  </main>
{:else}
  <div class="app">
    <!-- ---------- sidebar ---------- -->
    <aside class="side">
      <div class="brand"><span>AudioBadger</span></div>

      <section class="join" aria-labelledby="join-heading">
        <p class="eyebrow">Scan to join</p>
        <h1 id="join-heading">{s.party.partyName}</h1>
        {#if joinViews.length > 1}
          <div class="seg" role="group" aria-label="QR code to show">
            {#each joinViews as v (v.id)}
              <button type="button" class:on={joinView === v.id} aria-pressed={joinView === v.id} onclick={() => (chosenJoinView = v.id)}>
                {v.label}
              </button>
            {/each}
          </div>
        {/if}
        {#if s.relayJoin && joinView === 'internet'}
          <div class="qr"><img src={s.relayJoin.qrUrl} alt="QR code for joining over the Internet at {s.relayJoin.host}" /></div>
          <p class="url">{s.relayJoin.host}</p>
          <p class="hint">Password <span class="secret password">{s.relayJoin.password.toUpperCase()}</span></p>
          <p class="hint optional">Works from anywhere. The QR code logs in without the password.</p>
        {:else if s.wifi && joinView === 'wifi'}
          <div class="qr"><img src={s.wifi.qrUrl} alt="QR code for joining the Wi-Fi network {s.wifi.name}" /></div>
          <p class="url">{s.wifi.name}</p>
          {#if s.wifi.password}<p class="hint">Password <span class="secret password">{s.wifi.password}</span></p>{/if}
        {:else}
          <div class="qr"><img src="/api/host/qr?url={encodeURIComponent(guestUrl)}" alt="QR code for {guestUrl}" /></div>
          <p class="url">{guestUrl.replace(/^http:\/\//, '')}</p>
          {#if s.guestUrls.length > 1}
            <label class="field">
              <span class="eyebrow">Network address</span>
              <select bind:value={selectedUrl}>
                {#each s.guestUrls as u}<option value={u}>{u}</option>{/each}
              </select>
            </label>
          {/if}
          {#if !s.wifi}<p class="hint optional">Phones must be on the same Wi-Fi as this laptop.</p>{/if}
        {/if}
      </section>

      <nav class="nav" aria-label="Host sections">
        {#each NAV as item (item.id)}
          <button class:selected={tab === item.id} aria-current={tab === item.id} onclick={() => (tab = item.id)}>
            <Icon name={item.icon} size={20} />
            <span class="label">{item.label}</span>
            {#if item.id === 'queue' && s.party.queue.length > 0}
              <span class="count">{s.party.queue.length}</span>
            {:else if item.id === 'guests' && online > 0}
              <span class="count">{online}</span>
            {:else if item.id === 'sources' && problems > 0}
              <span class="badge" title="{problems} {problems === 1 ? 'needs' : 'need'} attention">{problems}</span>
            {/if}
          </button>
        {/each}
      </nav>

      {#if display}
        <section class="screen" aria-labelledby="screen-heading">
          <h2 id="screen-heading"><Icon name="screen" size={18} /> Party screen</h2>
          {#if display.running}
            <p class="hint">
              {display.connected ? `Showing full screen on ${display.screen}.` : `Opening on ${display.screen}…`}
              Press ⌘-Tab to come back here. Quitting the party screen reopens it, so close it with this button.
            </p>
            <button class="btn btn-small" onclick={() => act(() => api.post('/api/host/display/close'))}>Close party screen</button>
          {:else}
            <p class="hint optional">The QR code, now playing and the queue on a full screen, with no controls.</p>
            {#if display.browser}
              {#if display.screens.length > 1}
                <label class="field">
                  <span class="eyebrow">Show on</span>
                  <select value={chosenScreen} onchange={(e) => (screenId = Number(e.currentTarget.value))}>
                    {#each display.screens as sc (sc.id)}
                      <option value={sc.id}>{sc.name}{sc.main ? ' (this laptop)' : ''}</option>
                    {/each}
                  </select>
                </label>
              {/if}
              <button class="btn btn-small btn-primary" disabled={opening} onclick={openScreen}>
                {opening ? 'Opening…' : 'Open party screen'}
              </button>
            {:else}
              <p class="hint">Install Google Chrome to lock the party screen in kiosk mode.</p>
            {/if}
            <a class="hint" href={browserTabUrl} target="_blank" rel="noopener">Open in a browser tab instead</a>
          {/if}
          {#if display.error}<p class="hint error" role="alert">{display.error}</p>{/if}
        </section>
      {/if}
    </aside>

    <!-- ---------- main ---------- -->
    <main class="main">
      {#if tab === 'queue'}
        <!-- Album-page style header for what's playing. -->
        <header class="hero">
          <Backdrop src={np?.artworkUrl ?? null} />
          <div class="hero-body">
            <div class="cover"><Artwork src={np?.artworkUrl ?? null} size={200} /></div>
            <div class="hero-text">
              <p class="eyebrow">{s.playback.state === 'starting' ? 'Starting' : 'Now playing'}</p>
              {#if np}
                <h2 class="hero-title">{np.title}</h2>
                <p class="hero-artist">{np.artist ?? 'Unknown artist'}</p>
                <p class="eyebrow">
                  {pickNote(np)}{np.durationMs ? ` · ${clock(np.durationMs)}` : ''}{np.skipVotes > 0
                    ? ` · ${np.skipVotes} of ${np.skipNeeded} skip votes`
                    : ''}
                </p>
              {:else}
                <h2 class="hero-title">{s.playback.state === 'paused' ? 'Paused' : 'Nothing playing'}</h2>
                <p class="hero-artist">Songs start as soon as a guest adds one.</p>
              {/if}
            </div>
          </div>
          <div class="hero-actions">
            <button class="btn btn-primary wide" onclick={togglePlay}>
              <Icon name={playing ? 'pause' : 'play'} />{playing ? 'Pause' : 'Play'}
            </button>
            <button class="btn wide" disabled={!np} onclick={skip}><Icon name="next" />Skip</button>
          </div>
        </header>
      {/if}

      <div class="content">
        {#if !live.connected}<Notice tone="warning">Connection to the server lost. Reconnecting…</Notice>{/if}
        {#if s.playback.alert}<Notice>{s.playback.alert}</Notice>{/if}
        {#if s.guestPort.error && tab !== 'settings'}<Notice tone="warning">{s.guestPort.error}</Notice>{/if}
        {#if s.relay.state === 'error' && tab !== 'settings'}
          <Notice tone="warning">Guests can’t join over the Internet. {s.relay.error}</Notice>
        {/if}
        {#if loginsPausedUntil}
          <Notice tone="warning">
            Too many wrong passwords were typed, so the relay stops taking passwords until {loginsPausedUntil}. Someone
            may be guessing it. The QR code still works, and guests who are in stay in.
            {#snippet action()}
              <button class="btn btn-small" onclick={() => act(() => api.post('/api/host/relay/unlock'))}>Allow logins again</button>
            {/snippet}
          </Notice>
        {/if}
        {#if error}<Notice tone="error" role="alert">{error}</Notice>{/if}

        {#if tab === 'queue'}
          <div class="section-head">
            <h2>Up next</h2>
            <p class="eyebrow">
              {s.party.queue.length}
              {s.party.queue.length === 1 ? 'song' : 'songs'}{queueMs > 0 ? ` (${clock(queueMs)})` : ''}
            </p>
          </div>
          {#if s.party.queue.length === 0}
            <p class="muted empty">
              {np?.filler ? 'The queue is empty, so songs from earlier are playing.' : 'The queue is empty.'}
            </p>
          {:else}
            <div class="tracks">
              <div class="th eyebrow" aria-hidden="true">
                <span class="c-index">#</span>
                <span class="c-art"></span>
                <span class="c-title">Title</span>
                <span class="c-meta"><span>Picked by</span><span class="c-votes">Votes</span></span>
                <span class="c-time">Time</span>
                <span class="c-actions"></span>
              </div>
              <ol>
                {#each s.party.queue as item, i (item.id)}
                  <TrackRow
                    index={i + 1}
                    title={item.title}
                    artist={item.artist}
                    artworkUrl={item.artworkUrl}
                    durationMs={item.durationMs}
                    pending={item.status === 'pending'}
                    note={item.status === 'pending' ? 'Getting it ready…' : item.fallback ? 'Plays from YouTube' : undefined}
                  >
                    {#snippet meta()}
                      <span class="picker">
                        <span>{item.addedBy.nickname}</span>
                        <span class="votes" class:has={item.votes > 0}>
                          {#if item.votes > 0}<Icon name="up" size={12} />{/if}{item.votes}
                        </span>
                      </span>
                    {/snippet}
                    {#snippet actions()}
                      <button
                        class="btn-icon remove"
                        aria-label="Remove {item.title}"
                        onclick={() => act(() => api.delete(`/api/host/queue/${item.id}`))}
                      >
                        <Icon name="close" size={20} />
                      </button>
                    {/snippet}
                  </TrackRow>
                {/each}
              </ol>
            </div>
          {/if}
        {:else if tab === 'guests'}
          <div class="page-head">
            <h2>Guests</h2>
            <p class="muted">{online} online, {s.users.length} joined</p>
          </div>
          <Guests users={s.users} onError={(m) => (error = m)} />
        {:else if tab === 'sources'}
          <div class="page-head">
            <h2>Music sources</h2>
            <p class="muted">What plays the songs guests add.</p>
          </div>
          <div class="section"><Sources sources={s.sources} onError={(m) => (error = m)} /></div>
        {:else}
          <div class="page-head"><h2>Settings</h2></div>
          <div class="section"><SettingsForm
                settings={s.settings}
                guestPort={s.guestPort}
                relay={s.relay}
                roon={s.roon}
                history={s.history}
                onError={(m) => (error = m)}
              /></div>
        {/if}
      </div>
    </main>

    <!-- ---------- player bar ---------- -->
    <footer class="player" aria-label="Playback">
      <Backdrop src={np?.artworkUrl ?? null} variant="bar" />
      <div class="track">
        {#if np}
          <Artwork src={np.artworkUrl} size={56} />
          <div class="track-text">
            <p class="track-title">{np.title}</p>
            <p class="track-artist">{np.artist ?? 'Unknown artist'}</p>
            <p class="track-note">{np.starting ?? pickNote(np)}</p>
          </div>
        {:else}
          <Artwork src={null} size={56} />
          <p class="track-artist">{s.playback.state === 'paused' ? 'Paused' : 'Nothing playing'}</p>
        {/if}
      </div>

      <div class="transport">
        <div class="buttons">
          <button class="btn-icon play" onclick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
            <Icon name={playing ? 'pause' : 'play'} size={30} />
          </button>
          <button class="btn-icon" disabled={!np} onclick={skip} aria-label="Skip"><Icon name="next" /></button>
        </div>
        {#if np}
          <Progress
            variant="inline"
            positionMs={np.positionMs}
            durationMs={np.durationMs}
            sampledAt={np.sampledAt}
            paused={np.paused}
            clockOffset={live.clockOffset}
          />
        {:else}
          <Progress variant="inline" positionMs={0} durationMs={null} sampledAt={0} paused />
        {/if}
      </div>

      <div class="extras">
        {#if np && np.skipVotes > 0}
          <span class="skips">{np.skipVotes}/{np.skipNeeded} skip votes</span>
        {/if}
        {#if volume !== null}
          <label class="volume" title={volumeLabel}>
            <Icon name="volume" size={20} />
            <span class="visually-hidden">{volumeLabel}</span>
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              style:--fill="{volume}%"
              oninput={(e) => setVolume(Number(e.currentTarget.value))}
            />
            <span class="num">{volume}</span>
          </label>
        {/if}
      </div>
    </footer>
  </div>
{/if}

<style>
  .loading {
    padding: 20vh 2rem;
    text-align: center;
  }
  .app {
    display: grid;
    grid-template-columns: 17.5rem minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
    height: 100dvh;
  }

  /* ---------- sidebar ---------- */
  .side {
    grid-row: 1;
    overflow-y: auto;
    padding: 1.25rem 1rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    border-right: 1px solid rgb(255 255 255 / 0.06);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0 0.5rem;
    font-size: 1rem;
    font-weight: 700;
  }
  .join {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    padding: 1rem;
    border-radius: var(--r-l);
    background: var(--card);
  }
  .join h1 {
    font-size: 1.375rem;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .qr {
    width: 100%;
    max-width: 11rem;
    margin: 0.25rem 0;
    padding: 0.5rem;
    border-radius: var(--r-m);
    background: #fff;
  }
  .qr img {
    display: block;
    width: 100%;
    aspect-ratio: 1;
  }
  .url {
    font-size: 1.0625rem;
    font-weight: 650;
    overflow-wrap: anywhere;
  }
  .seg {
    display: flex;
    align-self: flex-start;
    gap: 0.125rem;
    padding: 0.1875rem;
    border-radius: var(--pill);
    background: var(--glass);
  }
  .seg button {
    padding: 0.3rem 0.85rem;
    border-radius: var(--pill);
    color: var(--text-2);
    font-size: 0.8125rem;
    font-weight: 600;
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button.on {
    background: var(--text);
    color: #101010;
  }
  .password {
    color: var(--text);
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .hint {
    font-size: 0.8125rem;
    color: var(--text-2);
  }
  a.hint {
    text-underline-offset: 0.2em;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .field select {
    min-height: 2.25rem;
    font-size: 0.875rem;
  }
  .nav {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .nav button {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    height: 2.5rem;
    padding: 0 0.6rem;
    border-radius: var(--r-l);
    color: var(--text-2);
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
    transition:
      background-color 100ms,
      color 100ms;
  }
  .nav button:hover {
    color: var(--text);
  }
  .nav button.selected {
    background: var(--selected);
    color: var(--text);
  }
  .nav button.selected :global(svg) {
    color: var(--accent);
  }
  .label {
    flex: 1;
  }
  .count {
    color: var(--text-3);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
  }
  .badge {
    min-width: 1.25rem;
    height: 1.25rem;
    padding: 0 0.35rem;
    border-radius: var(--pill);
    background: var(--danger);
    color: #fff;
    font-size: 0.75rem;
    font-weight: 700;
    display: grid;
    place-items: center;
  }
  .screen {
    margin-top: auto;
    padding: 1rem;
    border-radius: var(--r-l);
    background: var(--card);
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.6rem;
  }
  .screen h2 {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.9375rem;
  }
  .screen .field {
    align-self: stretch;
  }
  /* Short laptop screens: drop the explanations so the sidebar fits without scrolling. */
  @media (max-height: 62rem) {
    .optional {
      display: none;
    }
    .side {
      gap: 1.25rem;
    }
  }

  /* ---------- main ---------- */
  .main {
    grid-row: 1;
    overflow-y: auto;
    position: relative;
    isolation: isolate;
  }
  .hero {
    position: relative;
    isolation: isolate;
    padding: 3rem 3rem 2rem;
    display: flex;
    flex-direction: column;
    gap: 2rem;
  }
  .hero-body {
    display: flex;
    align-items: flex-end;
    gap: 2rem;
  }
  .cover {
    flex: none;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.45);
    border-radius: var(--r-xs);
  }
  .hero-text {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding-bottom: 0.25rem;
  }
  .hero-title {
    font-size: clamp(2rem, 3.5vw, 3rem);
    line-height: 1.1;
    letter-spacing: -0.02em;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .hero-artist {
    font-size: 1.125rem;
    font-weight: 550;
    color: var(--text-2);
  }
  .hero-text .eyebrow:last-child {
    margin-top: 0.5rem;
  }
  .hero-actions {
    display: flex;
    gap: 1rem;
  }
  .wide {
    min-width: 10rem;
  }
  .content {
    padding: 1rem 2.25rem 3rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .content > :global(.notice) {
    margin: 0 0.75rem;
  }
  .page-head {
    padding: 2rem 0.75rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }
  .page-head h2 {
    font-size: 2.25rem;
    letter-spacing: -0.02em;
  }
  .section {
    padding: 0 0.75rem;
  }
  .section-head {
    display: flex;
    align-items: baseline;
    gap: 1rem;
    padding: 0 0.75rem;
  }
  .empty {
    padding: 0.5rem 0.75rem;
  }
  .tracks {
    --meta-w: 15rem;
    --actions-w: 2.5rem;
  }
  .tracks ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .th {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 0.5rem 0.75rem;
  }
  .c-index {
    width: 1.5rem;
    text-align: center;
  }
  .c-art {
    width: 40px;
  }
  .c-title {
    flex: 1;
  }
  .c-meta,
  .picker {
    width: var(--meta-w);
    display: flex;
    gap: 1rem;
  }
  .c-meta > :first-child,
  .picker > :first-child {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .c-votes,
  .votes {
    width: 3.5rem;
    text-align: right;
  }
  .votes {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.2rem;
    font-variant-numeric: tabular-nums;
    color: var(--text-3);
  }
  .votes.has {
    color: var(--accent);
    font-weight: 650;
  }
  .c-time {
    width: 3rem;
    text-align: right;
  }
  .c-actions {
    width: var(--actions-w);
  }
  .remove {
    opacity: 0;
  }
  .tracks :global(.row:hover .remove),
  .remove:focus-visible {
    opacity: 1;
  }

  /* ---------- player bar ---------- */
  .player {
    grid-column: 1 / -1;
    grid-row: 2;
    position: relative;
    isolation: isolate;
    height: 5.5rem;
    padding: 0 1.125rem;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr);
    align-items: center;
    gap: 1.5rem;
    border-top: 1px solid rgb(255 255 255 / 0.06);
  }
  .track {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    min-width: 0;
  }
  .track-text {
    min-width: 0;
  }
  .track-text p {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .track-title {
    font-weight: 550;
  }
  .track-artist {
    font-size: 0.75rem;
    color: var(--text-2);
  }
  .track-note {
    font-size: 0.75rem;
    color: var(--text-3);
  }
  .transport {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .buttons {
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.75rem;
  }
  .play {
    color: var(--text);
  }
  .extras {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 1.25rem;
  }
  .skips {
    font-size: 0.75rem;
    color: var(--text-2);
  }
  .volume {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    color: var(--text-2);
  }
  .volume input {
    width: 7.5rem;
  }
  .num {
    width: 2ch;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  /* ---------- narrow windows: sidebar on top, player bar at the bottom ---------- */
  @media (max-width: 52rem) {
    .app {
      display: block;
      height: auto;
    }
    .side {
      overflow: visible;
      border-right: 0;
      gap: 1rem;
    }
    .join {
      display: grid;
      grid-template-columns: 8rem 1fr;
      column-gap: 1rem;
      align-items: start;
    }
    .join > * {
      grid-column: 2;
    }
    .qr {
      grid-column: 1;
      grid-row: 1 / span 5;
    }
    .nav {
      flex-direction: row;
      overflow-x: auto;
    }
    .nav .label {
      flex: none;
    }
    .screen {
      margin-top: 0;
    }
    .main {
      overflow: visible;
      padding-bottom: 6rem;
    }
    .hero {
      padding: 2rem 1.25rem 1.5rem;
    }
    .hero-body {
      gap: 1.25rem;
    }
    .cover :global(.art) {
      width: 120px;
      height: 120px;
    }
    .content {
      padding: 0.5rem 0.5rem 2rem;
    }
    .tracks {
      --meta-w: 7rem;
    }
    .c-votes,
    .votes {
      display: none;
    }
    .player {
      position: fixed;
      inset: auto 0 0 0;
      z-index: 5;
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .transport :global(.progress) {
      display: none;
    }
    .extras {
      display: none;
    }
  }
</style>
