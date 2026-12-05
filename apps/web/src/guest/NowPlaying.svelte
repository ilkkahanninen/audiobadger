<script lang="ts">
  import type { NowPlayingView } from '@badger/shared';
  import { api } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { sourceLabel } from '../lib/format';
  import Stripe from '../lib/Stripe.svelte';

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

<section class="now" aria-labelledby="now-title">
  {#if np}
    <div class="head">
      <Artwork src={np.artworkUrl} size={104} />
      <div class="meta">
        <h2 id="now-title" class="title">{np.title}</h2>
        {#if np.artist}<p class="artist">{np.artist}</p>{/if}
        <p class="pick muted">
          {np.mine ? 'Your pick' : `${np.addedBy.nickname}’s pick`}, from {np.fallback ? 'YouTube' : sourceLabel(np.sourceKind, np.url)}
        </p>
      </div>
    </div>
    <Stripe positionMs={np.positionMs} durationMs={np.durationMs} sampledAt={np.sampledAt} paused={np.paused} {clockOffset} />
    <div class="skip">
      {#if np.canSkipNow}
        <button class="btn btn-danger" disabled={busy} onclick={() => skip(true)}>
          {np.mine ? 'Skip my song' : 'Skip'}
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
        <span class="muted">{np.skipVotes} of {np.skipNeeded} {np.skipNeeded === 1 ? 'vote' : 'votes'}</span>
      {/if}
    </div>
  {:else}
    <h2 id="now-title" class="title idle">Silence, for now.</h2>
    <p class="muted">Add a song and it starts playing right away.</p>
  {/if}
</section>

<style>
  .now {
    padding: 1.25rem var(--edge) 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 1.1rem;
  }
  .head {
    display: flex;
    gap: 1rem;
    align-items: flex-start;
  }
  .meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
  }
  .title {
    font-size: var(--step-2);
    font-variation-settings: var(--casual);
    font-weight: 800;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .title.idle {
    font-size: var(--step-3);
  }
  .artist {
    font-size: var(--step-1);
    overflow-wrap: anywhere;
  }
  .pick {
    font-size: var(--step--1);
  }
  .skip {
    display: flex;
    align-items: center;
    gap: 0.9rem;
    flex-wrap: wrap;
  }
  .skip .muted {
    font-size: var(--step--1);
  }
  .voted {
    background: var(--coral);
    color: var(--moss);
  }
</style>
