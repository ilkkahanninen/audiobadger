<script lang="ts">
  import type { HostUserView } from '@badger/shared';
  import { api } from '../lib/api';

  let { users, onError }: { users: HostUserView[]; onError: (msg: string) => void } = $props();
  let renaming = $state<number | null>(null);
  let draft = $state('');

  const sorted = $derived(
    [...users].sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt),
  );

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      onError((err as Error).message);
    }
  }

  async function saveName(id: number, e: SubmitEvent) {
    e.preventDefault();
    await run(() => api.post(`/api/host/users/${id}/rename`, { nickname: draft }));
    renaming = null;
  }

  function seen(t: number): string {
    const min = Math.round((Date.now() - t) / 60_000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    return `${Math.round(min / 60)} h ago`;
  }
</script>

{#if users.length === 0}
  <p class="muted">No guests yet. Show them the QR code.</p>
{:else}
  <ul>
    {#each sorted as u (u.id)}
      <li class:banned={u.banned}>
        <span class="dot" class:on={u.online} aria-label={u.online ? 'Online' : 'Offline'}></span>
        <div class="who">
          {#if renaming === u.id}
            <form onsubmit={(e) => saveName(u.id, e)}>
              <input type="text" bind:value={draft} maxlength="24" aria-label="New name for {u.nickname}" />
              <button class="btn btn-primary">Save</button>
              <button type="button" class="btn btn-quiet" onclick={() => (renaming = null)}>Cancel</button>
            </form>
          {:else}
            <p class="name">{u.nickname}{u.role === 'cohost' ? ' (co-host)' : ''}{u.banned ? ' (banned)' : ''}</p>
            <p class="muted small">
              {u.online ? 'Online' : `Seen ${seen(u.lastSeenAt)}`}, {u.queued} {u.queued === 1 ? 'song' : 'songs'} waiting
            </p>
          {/if}
        </div>
        {#if renaming !== u.id}
          <div class="actions">
            <button class="btn btn-quiet" onclick={() => ((renaming = u.id), (draft = u.nickname))}>Rename</button>
            <button
              class="btn btn-quiet"
              onclick={() => run(() => api.post(`/api/host/users/${u.id}/role`, { role: u.role === 'cohost' ? 'guest' : 'cohost' }))}
            >
              {u.role === 'cohost' ? 'Remove co-host' : 'Make co-host'}
            </button>
            <button
              class="btn btn-quiet"
              class:danger={!u.banned}
              onclick={() => run(() => api.post(`/api/host/users/${u.id}/ban`, { banned: !u.banned }))}
            >
              {u.banned ? 'Let back in' : 'Ban'}
            </button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
  <p class="muted small help">Co-hosts can skip any song and remove any song from their phone.</p>
{/if}

<style>
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: 0.85rem;
    padding: 0.6rem 0;
    border-bottom: 1px solid var(--root);
    flex-wrap: wrap;
  }
  li.banned .who {
    opacity: 0.5;
  }
  .dot {
    width: 0.6rem;
    height: 0.6rem;
    border-radius: 50%;
    background: var(--root);
  }
  .dot.on {
    background: var(--lantern);
  }
  .who {
    flex: 1;
    min-width: 12rem;
  }
  .who form {
    display: flex;
    gap: 0.5rem;
  }
  .name {
    font-weight: 650;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
  }
  .danger {
    color: var(--coral);
  }
  .small {
    font-size: var(--step--1);
  }
  .help {
    margin-top: 1rem;
  }
</style>
