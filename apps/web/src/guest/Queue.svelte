<script lang="ts">
  import type { QueueItemView } from '@badger/shared';
  import { api } from '../lib/api';
  import { clock, sourceLabel } from '../lib/format';
  import Icon from '../lib/Icon.svelte';
  import Notice from '../lib/Notice.svelte';
  import TrackRow from '../lib/TrackRow.svelte';
  import SongMenu from './SongMenu.svelte';

  let {
    queue,
    myFailed,
    recent,
    filling = false,
    cohost = false,
    onError,
    onNotify,
  }: {
    queue: QueueItemView[];
    myFailed: QueueItemView[];
    recent: QueueItemView[];
    /** A song from earlier is playing because the queue is empty. */
    filling?: boolean;
    /** Co-hosts can also remove songs from the history. */
    cohost?: boolean;
    onError: (msg: string) => void;
    onNotify: (msg: string) => void;
  } = $props();

  /** The song from "Played earlier" whose menu is open. */
  let menuSong = $state<QueueItemView | null>(null);

  /** "Played earlier" shows the newest few; the rest of the last 24 hours when asked. */
  const FEW = 5;
  let showAll = $state(false);
  const shown = $derived(showAll ? recent : recent.slice(0, FEW));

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
    const parts = [
      item.mine ? 'Your pick' : `${item.addedBy.nickname}’s pick`,
      item.fallback ? 'YouTube' : sourceLabel(item.sourceKind, item.url),
    ];
    if (item.durationMs) parts.push(clock(item.durationMs));
    return parts.join(' · ');
  }
</script>

{#each failed as f (f.id)}
  <div class="failed">
    <Notice tone="error" role="alert">
      <strong>Couldn’t add “{f.title}”.</strong>
      {f.error}
      {#snippet action()}
        <button class="btn-icon" aria-label="Dismiss" title="Dismiss" onclick={() => dismiss(f.id)}><Icon name="close" /></button>
      {/snippet}
    </Notice>
  </div>
{/each}

<section class="queue" aria-labelledby="next-heading">
  <div class="heading">
    <h2 id="next-heading">Up next</h2>
    {#if queue.length > 0}<span class="eyebrow">{queue.length} {queue.length === 1 ? 'song' : 'songs'}</span>{/if}
  </div>
  {#if queue.length === 0}
    <p class="empty muted">
      {filling
        ? 'The queue is empty, so songs from earlier are playing. Add one and it plays right away.'
        : 'The queue is empty. The next song is yours to pick.'}
    </p>
  {:else}
    <ol>
      {#each queue as item, i (item.id)}
        <TrackRow
          index={i + 1}
          title={item.title}
          artist={item.artist}
          artworkUrl={item.artworkUrl}
          note={note(item)}
          pending={item.status === 'pending'}
        >
          {#snippet actions()}
            {#if item.mine}
              {#if confirmRemove === item.id}
                <button class="btn btn-danger btn-small" onclick={() => remove(item)} aria-label="Confirm removing {item.title}">
                  Remove?
                </button>
              {:else}
                <button class="btn-icon" onclick={() => remove(item)} aria-label="Remove {item.title}">
                  <Icon name="close" />
                </button>
              {/if}
            {:else}
              <button
                class="vote"
                class:on={voted(item)}
                aria-pressed={voted(item)}
                aria-label="{voted(item) ? 'Remove your vote for' : 'Vote for'} {item.title}, {voteCount(item)} votes"
                onclick={() => toggleVote(item)}
              >
                <Icon name="up" size={16} />
                <span>{voteCount(item)}</span>
              </button>
            {/if}
          {/snippet}
        </TrackRow>
      {/each}
    </ol>
  {/if}
</section>

{#if recent.length > 0}
  <details class="recent">
    <summary><h2>Played earlier</h2><span class="chevron" aria-hidden="true"></span></summary>
    <ol>
      {#each shown as item (item.id)}
        <TrackRow
          compact
          title={item.title}
          artist={item.artist}
          artworkUrl={item.artworkUrl}
          note="{item.mine ? 'Your pick' : `${item.addedBy.nickname}’s pick`}{item.status === 'skipped' ? ' · skipped' : ''}"
          label="{item.title}: add again, copy the link and more"
          onclick={() => (menuSong = item)}
        >
          {#snippet actions()}
            <span class="more" aria-hidden="true"><Icon name="more" size={20} /></span>
          {/snippet}
        </TrackRow>
      {/each}
    </ol>
    {#if recent.length > FEW}
      <button class="btn btn-quiet btn-small more-songs" aria-expanded={showAll} onclick={() => (showAll = !showAll)}>
        {showAll ? 'Show fewer' : 'Show more'}
      </button>
    {/if}
  </details>
{/if}

<SongMenu bind:item={menuSong} {cohost} onDone={onNotify} />

<style>
  .queue,
  .recent {
    padding: 0 calc(var(--edge) - 0.75rem);
  }
  .heading,
  summary {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
    padding: 1rem 0.75rem 0.5rem;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .empty {
    padding: 0.5rem 0.75rem 1rem;
  }
  .failed {
    margin: 0.75rem var(--edge) 0;
  }

  .vote {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.3rem;
    min-width: 3.5rem;
    height: 2.5rem;
    padding: 0 0.85rem;
    border-radius: var(--pill);
    background: var(--glass);
    color: var(--text-2);
    font-weight: 650;
    font-variant-numeric: tabular-nums;
    transition:
      background-color 120ms,
      color 120ms,
      transform 120ms;
  }
  .vote:hover {
    color: var(--text);
  }
  .vote.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .vote:active {
    transform: scale(0.94);
  }

  .recent {
    margin-top: 0.5rem;
  }
  summary {
    cursor: pointer;
    list-style: none;
    align-items: center;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary h2 {
    color: var(--text-2);
  }
  .chevron {
    width: 0.5rem;
    height: 0.5rem;
    border-right: 2px solid var(--text-3);
    border-bottom: 2px solid var(--text-3);
    transform: translateY(-2px) rotate(45deg);
    transition: transform 150ms;
  }
  details[open] .chevron {
    transform: translateY(2px) rotate(-135deg);
  }
  .recent :global(.row) {
    opacity: 0.75;
  }
  /* Its text lines up with the rows' artwork. */
  .more-songs {
    margin-top: 0.5rem;
    padding: 0 0.75rem;
  }
  .recent :global(.row:hover),
  .recent :global(.row:focus-within) {
    opacity: 1;
  }
  .more {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    color: var(--text-3);
  }
</style>
