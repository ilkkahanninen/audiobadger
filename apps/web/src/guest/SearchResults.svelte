<script lang="ts">
  import type { SearchResultView } from '@badger/shared';
  import Icon from '../lib/Icon.svelte';
  import TrackRow from '../lib/TrackRow.svelte';

  /** Songs found by a search; tapping one adds it. */
  let {
    results,
    query,
    heading = null,
    adding,
    stale = false,
    onPick,
  }: {
    results: SearchResultView[];
    /** The words searched for. */
    query: string;
    /** Above the results, like "Songs on YouTube"; none when tabs show where they're from. */
    heading?: string | null;
    /** The key of the song being added, if any. */
    adding: string | null;
    /** A new search is under way; these results are about to be replaced. */
    stale?: boolean;
    onPick: (result: SearchResultView) => void;
  } = $props();

  function note(r: SearchResultView): string | undefined {
    if (r.problem) return r.problem;
    if (r.inQueue === 'playing') return 'Playing now';
    if (r.inQueue === 'yours') return 'Your pick is in the queue';
    if (r.inQueue === 'waiting') return 'In the queue: tap to vote';
    return undefined;
  }
</script>

<div class="results" class:stale aria-busy={stale}>
  {#if results.length === 0}
    <p class="empty">Nothing found for “{query}”. Try other words, or paste a link.</p>
  {:else}
    {#if heading}<p class="eyebrow">{heading}</p>{/if}
    <!-- role="list": Safari doesn't tell VoiceOver a list without bullets is a list. -->
    <ol role="list" aria-label="Search results">
      {#each results as r (r.key)}
        {@const pickable = !r.problem && !adding && !stale && r.inQueue !== 'playing' && r.inQueue !== 'yours'}
        <TrackRow
          title={r.title}
          artist={r.artist}
          artworkUrl={r.artworkUrl}
          durationMs={r.durationMs ?? undefined /* Roon doesn't say: no column rather than –:–– */}
          note={note(r)}
          pending={!!r.problem || r.inQueue === 'playing' || r.inQueue === 'yours' || (!!adding && adding !== r.key)}
          popup={false}
          label="{r.inQueue === 'waiting' ? 'Vote for' : 'Add'} {r.title}"
          disabled={!pickable}
          onclick={() => onPick(r)}
        >
          {#snippet actions()}
            <span class="add" aria-hidden="true">
              {#if adding === r.key}
                <span class="spinner"></span>
              {:else if r.inQueue === 'waiting'}
                <Icon name="up" size={18} />
              {:else if !r.problem && !r.inQueue}
                <Icon name="plus" size={20} />
              {/if}
            </span>
          {/snippet}
        </TrackRow>
      {/each}
    </ol>
  {/if}
</div>

<style>
  .results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    margin: 0 calc(var(--edge) * -0.5);
    overscroll-behavior: contain;
    transition: opacity 150ms;
  }
  .stale {
    opacity: 0.4;
  }
  /* Video titles are long and often start alike: show two lines. */
  .results :global(.title) {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    line-height: 1.3;
  }
  .eyebrow {
    padding: 0.25rem calc(var(--edge) * 0.5) 0.25rem;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .empty {
    padding: 1rem calc(var(--edge) * 0.5);
    color: var(--text-2);
    text-align: center;
  }
  .add {
    display: grid;
    place-items: center;
    width: 2rem;
    height: 2rem;
    color: var(--text-2);
  }
  .spinner {
    width: 1.125rem;
    height: 1.125rem;
    border: 2px solid var(--surface-3);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 700ms linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
