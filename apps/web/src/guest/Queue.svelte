<script lang="ts">
  import type { QueueItemView } from '@badger/shared';
  import { api } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { clock, sourceLabel } from '../lib/format';

  let {
    queue,
    myFailed,
    recent,
    onError,
  }: { queue: QueueItemView[]; myFailed: QueueItemView[]; recent: QueueItemView[]; onError: (msg: string) => void } =
    $props();

  // Optimistic vote state so taps feel instant; cleared when the server state arrives.
  let pendingVotes = $state<Record<number, boolean>>({});
  let confirmRemove = $state<number | null>(null);
  let dismissed = $state<number[]>(JSON.parse(sessionStorage.getItem('badger:dismissed') ?? '[]'));

  $effect(() => {
    queue; // new server state supersedes optimistic votes
    pendingVotes = {};
  });

  const failed = $derived(myFailed.filter((f) => !dismissed.includes(f.id)));

  function voted(item: QueueItemView): boolean {
    return pendingVotes[item.id] ?? item.votedByMe;
  }

  function voteCount(item: QueueItemView): number {
    const p = pendingVotes[item.id];
    if (p === undefined || p === item.votedByMe) return item.votes;
    return item.votes + (p ? 1 : -1);
  }

  async function toggleVote(item: QueueItemView) {
    const next = !voted(item);
    pendingVotes[item.id] = next;
    try {
      await api.post(`/api/queue/${item.id}/vote`, { vote: next });
    } catch (err) {
      delete pendingVotes[item.id];
      onError((err as Error).message);
    }
  }

  async function remove(item: QueueItemView) {
    if (confirmRemove !== item.id) {
      confirmRemove = item.id;
      setTimeout(() => confirmRemove === item.id && (confirmRemove = null), 4000);
      return;
    }
    confirmRemove = null;
    try {
      await api.delete(`/api/queue/${item.id}`);
    } catch (err) {
      onError((err as Error).message);
    }
  }

  function dismiss(id: number) {
    dismissed = [...dismissed, id];
    sessionStorage.setItem('badger:dismissed', JSON.stringify(dismissed));
  }

  function note(item: QueueItemView): string {
    if (item.status === 'pending') return item.fallback ? 'Finding it on YouTube…' : 'Getting it ready…';
    const from = item.fallback ? 'via YouTube' : `from ${sourceLabel(item.sourceKind, item.url)}`;
    return `${item.mine ? 'Your pick' : `${item.addedBy.nickname}’s pick`}, ${from}`;
  }
</script>

{#each failed as f (f.id)}
  <div class="failed" role="alert">
    <p><strong>Couldn’t add “{f.title}”.</strong> {f.error}</p>
    <button class="btn-quiet btn" onclick={() => dismiss(f.id)}>Dismiss</button>
  </div>
{/each}

<section class="queue" aria-labelledby="next-heading">
  <h2 id="next-heading">Up next</h2>
  {#if queue.length === 0}
    <p class="empty muted">The queue is empty. The next song is yours to pick.</p>
  {:else}
    <ol>
      {#each queue as item (item.id)}
        <li class:pending={item.status === 'pending'}>
          <Artwork src={item.artworkUrl} />
          <div class="text">
            <p class="title">{item.title}</p>
            <p class="artist">
              {item.artist ?? 'Unknown artist'}
              {#if item.durationMs}<span class="muted dur">{clock(item.durationMs)}</span>{/if}
            </p>
            <p class="note muted">{note(item)}</p>
          </div>
          {#if item.mine}
            <button
              class="remove"
              class:confirm={confirmRemove === item.id}
              onclick={() => remove(item)}
              aria-label={confirmRemove === item.id ? `Confirm removing ${item.title}` : `Remove ${item.title}`}
            >
              {confirmRemove === item.id ? 'Remove?' : '✕'}
            </button>
          {:else}
            <button
              class="vote"
              class:on={voted(item)}
              aria-pressed={voted(item)}
              aria-label="{voted(item) ? 'Remove your vote for' : 'Vote for'} {item.title}, {voteCount(item)} votes"
              onclick={() => toggleVote(item)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5l7 9H5z" /></svg>
              <span>{voteCount(item)}</span>
            </button>
          {/if}
        </li>
      {/each}
    </ol>
  {/if}
</section>

{#if recent.length > 0}
  <details class="recent">
    <summary>Played earlier</summary>
    <ol>
      {#each recent as item (item.id)}
        <li>
          <Artwork src={item.artworkUrl} size={36} />
          <div class="text">
            <p class="title">{item.title}</p>
            <p class="note muted">
              {item.artist ? `${item.artist}, ` : ''}{item.mine ? 'your pick' : `${item.addedBy.nickname}’s pick`}{item.status === 'skipped' ? ' (skipped)' : ''}
            </p>
          </div>
        </li>
      {/each}
    </ol>
  </details>
{/if}

<style>
  .queue,
  .recent {
    padding: 0 var(--edge);
  }
  h2 {
    padding: 1.25rem 0 0.5rem;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: 0.85rem;
    padding: 0.7rem 0;
    border-bottom: 1px solid var(--root);
  }
  li:last-child {
    border-bottom: 0;
  }
  li.pending {
    opacity: 0.6;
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
    font-weight: 650;
  }
  .artist {
    font-size: 0.9375rem;
  }
  .note {
    font-size: var(--step--1);
  }
  .dur {
    margin-left: 0.35rem;
    font-size: var(--step--1);
    font-variant-numeric: tabular-nums;
  }
  .empty {
    padding: 0.5rem 0 1rem;
  }

  .vote {
    flex: none;
    width: 3.25rem;
    height: 3.25rem;
    border-radius: 0.8rem;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.05rem;
    color: var(--fur);
    box-shadow: inset 0 0 0 2px var(--root);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    transition:
      background-color 120ms,
      color 120ms,
      transform 120ms;
  }
  .vote svg {
    width: 1.1rem;
    fill: currentColor;
  }
  .vote.on {
    background: var(--lantern);
    color: var(--lantern-ink);
    box-shadow: none;
  }
  .vote:active {
    transform: scale(0.94);
  }

  .remove {
    flex: none;
    min-width: 3.25rem;
    height: 3.25rem;
    padding: 0 0.6rem;
    border-radius: 0.8rem;
    color: var(--fur);
    font-size: 1.1rem;
  }
  .remove.confirm {
    color: var(--coral);
    font-size: var(--step--1);
    font-weight: 700;
    box-shadow: inset 0 0 0 2px var(--coral);
  }

  .failed {
    margin: 0.75rem var(--edge) 0;
    padding: 0.75rem 0.9rem;
    border-radius: 0.6rem;
    border-left: 4px solid var(--coral);
    background: var(--burrow);
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .failed p {
    flex: 1;
    font-size: 0.9375rem;
  }

  .recent {
    margin-top: 1rem;
    color: var(--fur);
  }
  .recent summary {
    cursor: pointer;
    padding: 0.75rem 0;
    font-weight: 600;
  }
  .recent li {
    padding: 0.45rem 0;
  }
  .recent .title {
    font-weight: 500;
    color: var(--stripe);
  }
</style>
