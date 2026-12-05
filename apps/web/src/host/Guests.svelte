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
  <p class="muted empty">No guests yet. Show them the QR code.</p>
{:else}
  <ul>
    {#each sorted as u (u.id)}
      <li class:banned={u.banned}>
        <span class="avatar" aria-hidden="true">
          {u.nickname.slice(0, 1).toUpperCase()}
          <span class="dot" class:on={u.online}></span>
        </span>
        <div class="who">
          {#if renaming === u.id}
            <form onsubmit={(e) => saveName(u.id, e)}>
              <input type="text" bind:value={draft} maxlength="24" aria-label="New name for {u.nickname}" />
              <button class="btn btn-primary btn-small">Save</button>
              <button type="button" class="btn btn-quiet btn-small" onclick={() => (renaming = null)}>Cancel</button>
            </form>
          {:else}
            <p class="name">
              {u.nickname}
              {#if u.role === 'cohost'}<span class="tag">Co-host</span>{/if}
              {#if u.banned}<span class="tag danger">Banned</span>{/if}
            </p>
            <p class="status">
              <span class="visually-hidden">{u.online ? 'Online' : 'Offline'}.</span>
              {u.online ? 'Online' : `Seen ${seen(u.lastSeenAt)}`} · {u.queued} {u.queued === 1 ? 'song' : 'songs'} waiting
            </p>
          {/if}
        </div>
        {#if renaming !== u.id}
          <div class="actions">
            <button class="btn btn-quiet btn-small" onclick={() => ((renaming = u.id), (draft = u.nickname))}>Rename</button>
            <button
              class="btn btn-quiet btn-small"
              onclick={() => run(() => api.post(`/api/host/users/${u.id}/role`, { role: u.role === 'cohost' ? 'guest' : 'cohost' }))}
            >
              {u.role === 'cohost' ? 'Remove co-host' : 'Make co-host'}
            </button>
            <button
              class="btn btn-quiet btn-small"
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
  <p class="help">Co-hosts can skip any song and remove any song from their phone.</p>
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
    gap: 0.875rem;
    min-height: 3.75rem;
    padding: 0.5rem 0.75rem;
    border-radius: var(--r-s);
    flex-wrap: wrap;
  }
  li:hover,
  li:focus-within {
    background: var(--hover);
  }
  li.banned .who,
  li.banned .avatar {
    opacity: 0.45;
  }
  /* Round, like TIDAL's artist pictures. */
  .avatar {
    position: relative;
    flex: none;
    width: 2.5rem;
    height: 2.5rem;
    border-radius: 50%;
    background: var(--surface-2);
    display: grid;
    place-items: center;
    font-weight: 700;
  }
  .dot {
    position: absolute;
    right: -1px;
    bottom: -1px;
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 50%;
    border: 2px solid var(--bg);
    background: var(--surface-3);
  }
  .dot.on {
    background: var(--accent);
  }
  .who {
    flex: 1;
    min-width: 12rem;
  }
  .who form {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .who input {
    max-width: 16rem;
    min-height: 2.25rem;
  }
  .name {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.9375rem;
    font-weight: 550;
  }
  .tag {
    padding: 0.05rem 0.45rem;
    border-radius: var(--r-xs);
    background: var(--glass);
    color: var(--text-2);
    font-size: 0.6875rem;
    font-weight: 650;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .status {
    color: var(--text-2);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .danger {
    color: var(--danger);
  }
  .tag.danger {
    background: var(--danger-soft);
  }
  .empty {
    padding: 0 0.75rem;
  }
  .help {
    margin-top: 1rem;
    padding: 0 0.75rem;
    font-size: 0.8125rem;
    color: var(--text-2);
  }
</style>
