<script lang="ts">
  import type { CollectionView } from '@badger/shared';
  import { api, type AddResponse } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { addedMessage, clock, SOURCE_NAMES } from '../lib/format';

  /**
   * The songs of an album or playlist link, to pick which to add. Each picked song is added
   * through its own link, one after another, so the usual rules apply to each.
   */
  let {
    collection,
    busy = $bindable(false),
    onDone,
  }: {
    collection: CollectionView;
    /** Adding is under way; the sheet shouldn't close. */
    busy?: boolean;
    /** Songs were added; the message is for a toast. */
    onDone: (message: string) => void;
  } = $props();

  /** Picked songs, by their place in the list. */
  let picked = $state<number[]>([]);
  let progress = $state(0);
  let error = $state<string | null>(null);

  const pickable = $derived(collection.tracks.flatMap((t, i) => (t.problem ? [] : [i])));
  const room = $derived(Math.min(collection.room, pickable.length));
  const full = $derived(picked.length >= room);
  const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;
  const service = $derived(collection.sourceKind === 'ytdlp' ? null : SOURCE_NAMES[collection.sourceKind]);

  function toggle(i: number) {
    picked = picked.includes(i) ? picked.filter((p) => p !== i) : [...picked, i].sort((a, b) => a - b);
  }

  async function add() {
    busy = true;
    error = null;
    progress = 0;
    const added: AddResponse[] = [];
    const failed: string[] = [];
    for (const i of picked) {
      const track = collection.tracks[i]!;
      progress += 1;
      try {
        added.push(await api.post<AddResponse>('/api/queue', { link: track.link }));
      } catch (err) {
        failed.push(`“${track.title}” couldn’t be added: ${(err as Error).message}`);
      }
    }
    busy = false;
    if (added.length === 0) {
      error = failed.join(' ');
      return;
    }
    onDone([summary(added), ...failed].join(' '));
  }

  function summary(added: AddResponse[]): string {
    const fresh = added.filter((a) => !a.duplicate);
    const parts = fresh.length === 1 ? [addedMessage(fresh[0]!)] : fresh.length > 1 ? [`Added ${songs(fresh.length)}.`] : [];
    return [...parts, ...added.filter((a) => a.duplicate).map(addedMessage)].join(' ');
  }
</script>

<div class="pick">
  <div class="about">
    <Artwork src={collection.artworkUrl} size={72} />
    <div class="text">
      <p class="eyebrow">{collection.kind === 'album' ? 'Album' : 'Playlist'}{service ? ` · ${service}` : ''}</p>
      <h3>{collection.title}</h3>
      {#if collection.by}<p class="by">{collection.by}</p>{/if}
    </div>
  </div>

  <div class="bar">
    <p class="hint" aria-live="polite">
      {#if room === 0}
        {collection.room === 0 ? 'You can’t add more songs right now.' : 'None of these can be added.'}
      {:else if full && room === collection.room}
        That’s as many as you can add now.
      {:else if full}
        Picked all {songs(room)}.
      {:else}
        Pick up to {songs(room)}.
      {/if}
    </p>
    {#if pickable.length > 1 && pickable.length <= room && picked.length < pickable.length}
      <button class="btn btn-quiet btn-small" disabled={busy} onclick={() => (picked = [...pickable])}>Pick all</button>
    {/if}
  </div>

  <ol class="tracks" role="list" aria-label="Songs">
    {#each collection.tracks as track, i (i)}
      {@const on = picked.includes(i)}
      {@const disabled = busy || !!track.problem || (full && !on)}
      <li>
        <label class:on class:disabled>
          <input type="checkbox" checked={on} {disabled} onchange={() => toggle(i)} />
          <span class="index" aria-hidden="true">{i + 1}</span>
          <span class="main">
            <span class="title">{track.title}</span>
            <span class="artist">{track.problem ?? track.artist ?? ''}</span>
          </span>
          {#if track.durationMs}<span class="time">{clock(track.durationMs)}</span>{/if}
        </label>
      </li>
    {/each}
  </ol>
  {#if collection.truncated}<p class="hint more">Only the first {songs(collection.tracks.length)} are listed.</p>{/if}

  <div class="footer">
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <button class="btn btn-primary" disabled={busy || picked.length === 0} onclick={add}>
      {#if busy}
        Adding {progress} of {picked.length}…
      {:else if picked.length === 0}
        Pick songs to add
      {:else}
        Add {songs(picked.length)}
      {/if}
    </button>
  </div>
</div>

<style>
  .pick {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .about {
    display: flex;
    align-items: center;
    gap: 0.875rem;
  }
  .text {
    min-width: 0;
  }
  .text > * {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .eyebrow {
    margin-bottom: 0.2rem;
  }
  h3 {
    font-size: 1.125rem;
    letter-spacing: -0.01em;
  }
  .by {
    color: var(--text-2);
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    min-height: 2.25rem;
  }
  .hint {
    font-size: 0.8125rem;
    color: var(--text-2);
  }
  .tracks {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    list-style: none;
    margin: 0 calc(var(--edge) * -0.5);
    padding: 0;
    overscroll-behavior: contain;
  }
  label {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    min-height: 3.5rem;
    padding: 0.4rem calc(var(--edge) * 0.5);
    border-radius: var(--r-s);
    cursor: pointer;
    transition: background-color 100ms;
  }
  @media (hover: hover) {
    label:not(.disabled):hover {
      background: var(--hover);
    }
  }
  label.disabled {
    cursor: default;
  }
  label.disabled .main,
  label.disabled .time,
  label.disabled .index {
    opacity: 0.45;
  }
  /* TIDAL-like round check mark. */
  input {
    appearance: none;
    flex: none;
    width: 1.375rem;
    height: 1.375rem;
    margin: 0;
    border: 2px solid var(--text-3);
    border-radius: 50%;
    display: grid;
    place-items: center;
    transition:
      background-color 100ms,
      border-color 100ms;
  }
  input:checked {
    border-color: var(--accent);
    background: var(--accent);
  }
  input:checked::after {
    content: '';
    width: 0.3rem;
    height: 0.6rem;
    margin-top: -0.12rem;
    border: solid var(--accent-ink);
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  input:disabled {
    opacity: 0.4;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .index {
    flex: none;
    width: 1.5rem;
    text-align: center;
    color: var(--text-3);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .main > span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    font-weight: 550;
  }
  .on .title {
    color: var(--accent);
  }
  .artist {
    font-size: 0.875rem;
    color: var(--text-2);
  }
  .time {
    flex: none;
    min-width: 2.75rem;
    text-align: right;
    color: var(--text-2);
    font-size: 0.875rem;
    font-variant-numeric: tabular-nums;
  }
  .more {
    text-align: center;
  }
  .footer {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    padding-top: 0.25rem;
  }
  .error {
    font-size: 0.9375rem;
  }
</style>
