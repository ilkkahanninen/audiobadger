<script lang="ts">
  import type { PartyStateView } from '@badger/shared';
  import { Live } from '../lib/live.svelte';
  import AddSheet from './AddSheet.svelte';
  import Join from './Join.svelte';
  import NowPlaying from './NowPlaying.svelte';
  import Queue from './Queue.svelte';

  const live = new Live<PartyStateView>('/ws', 'state');
  $effect(() => live.start());

  let adding = $state(false);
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
</script>

{#if live.kicked}
  <main class="message">
    <h1>You’ve left the party.</h1>
    <p class="muted">The host removed you from this party.</p>
  </main>
{:else if !s}
  <main class="message"><p class="muted">Connecting to the party…</p></main>
{:else if !s.me}
  <Join partyName={s.partyName} onJoined={joined} />
{:else}
  <header>
    <div class="brand">
      <span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>
      <span>{s.partyName}</span>
    </div>
    <span class="me muted">{s.me.nickname}{s.me.role === 'cohost' ? ' (co-host)' : ''}</span>
  </header>

  {#if !live.connected}
    <p class="offline" role="status">Reconnecting…</p>
  {/if}

  <main>
    <NowPlaying np={s.nowPlaying} clockOffset={live.clockOffset} onError={(m) => notify(m, true)} />
    <Queue queue={s.queue} myFailed={s.myFailed} recent={s.recent} onError={(m) => notify(m, true)} />
  </main>

  <div class="dock">
    {#if toast}
      <p class="toast" class:error={toast.error} role="status">{toast.text}</p>
    {/if}
    <button
      class="btn btn-primary add"
      onclick={() => (adding = true)}
      disabled={myWaiting >= s.limits.maxQueuedPerUser}
    >
      {myWaiting >= s.limits.maxQueuedPerUser ? `You have ${myWaiting} songs waiting` : 'Add a song'}
    </button>
  </div>

  <AddSheet
    bind:open={adding}
    maxQueued={s.limits.maxQueuedPerUser}
    maxUploadMb={s.limits.maxUploadMb}
    onAdded={(m) => notify(m)}
  />
{/if}

<style>
  header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    padding: calc(0.75rem + env(safe-area-inset-top)) var(--edge) 0.75rem;
    background: var(--moss);
    border-bottom: 1px solid var(--root);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    font-weight: 750;
    font-variation-settings: var(--casual);
    min-width: 0;
  }
  .brand span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mark {
    display: flex;
    gap: 2px;
    height: 1.2rem;
  }
  .mark i {
    width: 0.38rem;
    border-radius: 999px;
    background: var(--stripe);
  }
  .mark i:nth-child(2) {
    width: 0.24rem;
    background: var(--lantern);
  }
  .me {
    font-size: var(--step--1);
    white-space: nowrap;
  }
  main {
    max-width: 40rem;
    margin: 0 auto;
    padding-bottom: 7rem;
  }
  .message {
    padding: 20vh var(--edge);
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .message h1 {
    font-variation-settings: var(--casual);
    font-size: var(--step-2);
  }
  .offline {
    margin: 0;
    padding: 0.4rem var(--edge);
    background: var(--burrow);
    color: var(--fur);
    font-size: var(--step--1);
    text-align: center;
  }
  .dock {
    position: fixed;
    inset: auto 0 0 0;
    padding: 0.75rem var(--edge) calc(0.75rem + env(safe-area-inset-bottom));
    background: linear-gradient(to top, var(--moss) 70%, transparent);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.6rem;
  }
  .add {
    width: 100%;
    max-width: 34rem;
    min-height: 3.5rem;
    font-size: var(--step-1);
    font-variation-settings: var(--casual);
  }
  .toast {
    max-width: 34rem;
    width: 100%;
    padding: 0.7rem 1rem;
    border-radius: 0.6rem;
    background: var(--stripe);
    color: var(--moss);
    font-weight: 600;
    font-size: 0.9375rem;
  }
  .toast.error {
    background: var(--coral);
  }
</style>
