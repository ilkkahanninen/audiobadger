<script lang="ts">
  import type { PartyStateView } from '@badger/shared';
  import Backdrop from '../lib/Backdrop.svelte';
  import Icon from '../lib/Icon.svelte';
  import { Live } from '../lib/live.svelte';
  import AddSheet from './AddSheet.svelte';
  import Join from './Join.svelte';
  import NameSheet from './NameSheet.svelte';
  import NowPlaying from './NowPlaying.svelte';
  import Queue from './Queue.svelte';

  const live = new Live<PartyStateView>('/ws', 'state');
  $effect(() => live.start());

  let adding = $state(false);
  let addSheet: AddSheet | undefined = $state();
  let renaming = $state(false);
  let toast = $state<{ text: string; error: boolean } | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function notify(text: string, error = false) {
    toast = { text, error };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 4500);
  }

  function joined(state: PartyStateView) {
    live.state = state;
    live.reconnect();
  }

  const s = $derived(live.state);
  const myWaiting = $derived(s ? s.queue.filter((q) => q.mine).length : 0);
  const full = $derived(s ? myWaiting >= s.limits.maxQueuedPerUser : false);
</script>

{#if live.kicked}
  <main class="message">
    <h1>You’ve left the party.</h1>
    <p class="muted">The host removed you from this party.</p>
  </main>
{:else if !s && live.partyOffline}
  <main class="message">
    <h1>The party isn’t on right now</h1>
    <p class="muted">The laptop running the party isn’t connected. This page opens the party when it is.</p>
  </main>
{:else if !s}
  <main class="message"><p class="muted">Connecting to the party…</p></main>
{:else if !s.me}
  <Join partyName={s.partyName} onJoined={joined} />
{:else}
  <div class="top" aria-hidden="true"><Backdrop src={s.nowPlaying?.artworkUrl ?? null} /></div>
  <header>
    <div class="brand">
      <span>{s.partyName}</span>
    </div>
    <button class="me" aria-haspopup="dialog" onclick={() => (renaming = true)}>
      <span class="avatar" aria-hidden="true">{s.me.nickname.slice(0, 1).toUpperCase()}</span>
      <span class="name">{s.me.nickname}{s.me.role === 'cohost' ? ' (co-host)' : ''}</span>
      <span class="visually-hidden">, change your name</span>
      <span class="pen" aria-hidden="true"><Icon name="edit" size={14} /></span>
    </button>
  </header>

  <!-- Live regions stay on the page, empty when there's nothing to say: screen readers often
       miss one that arrives together with its message. -->
  <p class="offline" class:connected={live.connected} role="status">
    {#if !live.connected}
      {live.partyOffline ? 'The party’s laptop is offline. Waiting for it…' : 'Reconnecting…'}
    {/if}
  </p>

  <main>
    <NowPlaying
      np={s.nowPlaying}
      clockOffset={live.clockOffset}
      onError={(m) => notify(m, true)}
      onNotify={(m) => notify(m)}
    />
    <Queue
      queue={s.queue}
      myFailed={s.myFailed}
      recent={s.recent}
      filling={!!s.nowPlaying?.filler}
      cohost={s.me?.role === 'cohost'}
      onError={(m) => notify(m, true)}
      onNotify={(m) => notify(m)}
    />
  </main>

  <div class="dock">
    <div class="toasts" role="status">
      {#if toast}
        <p class="toast" class:error={toast.error}>
          {#if toast.error}<Icon name="error" size={20} />{/if}<span>{toast.text}</span>
        </p>
      {/if}
    </div>
    <button class="btn btn-primary add" onclick={() => addSheet?.show()} disabled={full}>
      {#if full}
        You have {myWaiting} songs waiting
      {:else}
        <Icon name="plus" /> Add a song
      {/if}
    </button>
  </div>

  <AddSheet
    bind:this={addSheet}
    bind:open={adding}
    maxQueued={s.limits.maxQueuedPerUser}
    maxUploadMb={s.limits.maxUploadMb}
    sources={s.searchSources}
    overInternet={s.overInternet}
    onAdded={(m) => notify(m)}
  />
  <NameSheet bind:open={renaming} nickname={s.me.nickname} onDone={(m) => notify(m)} />
{/if}

<style>
  /* The current song's artwork behind the header and now playing, fading into black. */
  .top {
    position: absolute;
    inset: 0 0 auto 0;
    height: min(46rem, 100dvh);
    z-index: -1;
    isolation: isolate;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 3;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    padding: calc(0.625rem + env(safe-area-inset-top)) var(--edge) 0.625rem;
    background: rgb(0 0 0 / 0.7);
    -webkit-backdrop-filter: blur(24px) saturate(1.4);
    backdrop-filter: blur(24px) saturate(1.4);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-width: 0;
    font-size: 1rem;
    font-weight: 650;
  }
  .brand span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .me {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    padding: 0.25rem 0.75rem 0.25rem 0.25rem;
    border-radius: var(--pill);
    background: var(--glass);
    font-size: 0.8125rem;
    font-weight: 550;
    white-space: nowrap;
    transition: background-color 120ms;
  }
  .me:hover {
    background: rgb(255 255 255 / 0.14);
  }
  .me:active {
    transform: scale(0.97);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pen {
    display: grid;
    margin-left: -0.125rem;
    color: var(--text-3);
  }
  .avatar {
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    border-radius: 50%;
    background: var(--surface-3);
    font-size: 0.75rem;
    font-weight: 700;
  }
  main {
    max-width: 40rem;
    margin: 0 auto;
    padding-bottom: 8rem;
    font-size: 0.9375rem;
  }
  .message {
    padding: 22vh var(--edge);
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 0.75rem;
  }
  .message h1 {
    margin-top: 0.75rem;
    font-size: 1.75rem;
  }
  .offline {
    position: sticky;
    top: calc(3.25rem + env(safe-area-inset-top));
    z-index: 2;
    padding: 0.4rem var(--edge);
    background: var(--surface);
    color: var(--text-2);
    font-size: 0.8125rem;
    text-align: center;
  }
  /* Stays, empty, for screen readers. */
  .offline.connected {
    padding: 0;
  }
  .dock {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 3;
    padding: 2rem var(--edge) calc(1rem + env(safe-area-inset-bottom));
    background: linear-gradient(to top, var(--bg) 55%, transparent);
    display: flex;
    flex-direction: column;
    align-items: center;
    pointer-events: none;
  }
  .dock > * {
    pointer-events: auto;
  }
  .add {
    width: 100%;
    max-width: 34rem;
    min-height: 3.25rem;
    font-size: 1.0625rem;
  }
  .toasts {
    width: 100%;
    max-width: 34rem;
  }
  /* TIDAL's notification: a raised gray card, dark red for errors. */
  .toast {
    margin-bottom: 0.75rem;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    border-radius: var(--r-xl);
    background: var(--toast);
    color: var(--text);
    font-size: 0.9375rem;
    font-weight: 500;
    line-height: 1.4;
    box-shadow: 0 16px 32px rgb(0 0 0 / 0.65);
  }
  .toast.error {
    background: var(--toast-error);
  }
  .toast :global(svg) {
    flex: none;
  }
</style>
