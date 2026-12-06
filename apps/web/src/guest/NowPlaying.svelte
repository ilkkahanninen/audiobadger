<script lang="ts">
  import type { NowPlayingView } from '@badger/shared';
  import { api } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { sourceLabel } from '../lib/format';
  import Progress from '../lib/Progress.svelte';

  let { np, clockOffset, onError }: { np: NowPlayingView | null; clockOffset: number; onError: (msg: string) => void } =
    $props();
  let busy = $state(false);

  async function skip(vote: boolean) {
    busy = true;
    try {
      await api.post('/api/skip', { vote });
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = false;
    }
  }
</script>

<!-- Like TIDAL's mobile album page: a centered cover (the page draws the blurred artwork behind it). -->
<section class="now" aria-labelledby="now-title">
  {#if np}
    <p class="eyebrow">Now playing</p>
    <div class="cover"><Artwork src={np.artworkUrl} size={288} fluid /></div>
    <div class="meta">
      <h1 id="now-title" class="title">{np.title}</h1>
      {#if np.artist}<p class="artist">{np.artist}</p>{/if}
      <p class="pick">
        {np.filler ? 'From earlier' : np.mine ? 'Your pick' : `${np.addedBy.nickname}’s pick`} ·
        {np.fallback ? 'YouTube' : sourceLabel(np.sourceKind, np.url)}
      </p>
    </div>
    <div class="progress">
      <Progress
        positionMs={np.positionMs}
        durationMs={np.durationMs}
        sampledAt={np.sampledAt}
        paused={np.paused}
        starting={np.starting}
        {clockOffset}
      />
    </div>
    <div class="skip">
      {#if np.canSkipNow}
        <button class="btn btn-danger" disabled={busy} onclick={() => skip(true)}>
          {np.mine && !np.filler ? 'Skip my song' : 'Skip'}
        </button>
      {:else}
        <button
          class="btn"
          class:voted={np.skipVotedByMe}
          aria-pressed={np.skipVotedByMe}
          disabled={busy}
          onclick={() => skip(!np.skipVotedByMe)}
        >
          {np.skipVotedByMe ? 'Voted to skip' : 'Vote to skip'}
        </button>
        <span class="count">{np.skipVotes} of {np.skipNeeded} {np.skipNeeded === 1 ? 'vote' : 'votes'}</span>
      {/if}
    </div>
  {:else}
    <h1 id="now-title" class="title idle">Silence, for now.</h1>
    <p class="artist">Add a song and it starts playing right away.</p>
  {/if}
</section>

<style>
  .now {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1rem;
    padding: 1.25rem var(--edge) 1.5rem;
    text-align: center;
  }
  .cover {
    width: min(58vw, 15rem);
    box-shadow: 0 16px 48px rgb(0 0 0 / 0.5);
    border-radius: var(--r-xs);
  }
  .meta {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.35rem;
    max-width: 100%;
  }
  .title {
    font-size: 1.625rem;
    line-height: 1.2;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .title.idle {
    margin-top: 3rem;
    font-size: 2rem;
  }
  .artist {
    font-size: 1.0625rem;
    color: var(--text-2);
    overflow-wrap: anywhere;
  }
  .pick {
    margin-top: 0.25rem;
    font-size: 0.8125rem;
    color: var(--text-3);
  }
  .progress {
    width: 100%;
    font-size: 0.75rem;
  }
  .skip {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    flex-wrap: wrap;
  }
  .count {
    font-size: 0.8125rem;
    color: var(--text-2);
  }
  .voted {
    background: var(--accent-soft);
    color: var(--accent);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .voted:not(:disabled):hover {
    background: var(--accent-soft);
  }
</style>
