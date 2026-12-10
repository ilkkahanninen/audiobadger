<script lang="ts">
  import type { Snippet } from 'svelte';
  import Artwork from './Artwork.svelte';
  import Equalizer from './Equalizer.svelte';
  import { clock } from './format';

  /**
   * One row of a tracklist, as in TIDAL: number, artwork, title over artist, optional columns,
   * duration and actions. Render inside an <ol>. Column widths come from the parent through
   * `--meta-w` and `--actions-w`, so a header row can line up with the rows.
   */
  let {
    index,
    title,
    artist,
    artworkUrl,
    durationMs,
    note,
    playing = false,
    paused = false,
    pending = false,
    compact = false,
    meta,
    actions,
    onclick,
    label,
    popup = true,
    disabled = false,
  }: {
    index?: number;
    title: string;
    artist: string | null;
    artworkUrl: string | null;
    /** Omit to hide the time column. */
    durationMs?: number | null;
    note?: string;
    playing?: boolean;
    paused?: boolean;
    pending?: boolean;
    compact?: boolean;
    meta?: Snippet;
    actions?: Snippet;
    /** Makes the whole row a button, e.g. to open a menu. Give it a `label`. */
    onclick?: () => void;
    label?: string;
    /** The row's button opens a menu or dialog. */
    popup?: boolean;
    /**
     * The row's button can't be pressed now. It stays, so it keeps focus and screen readers
     * still find the song and why (the note), unlike a row without `onclick`.
     */
    disabled?: boolean;
  } = $props();

  const id = $props.id();
  /**
   * A row that's a button is one stop for screen readers: the button says `label`, and the
   * rest of the row is its description instead of separate text after it.
   */
  const button = $derived(!!onclick);
  const details = $derived(
    [`${id}-artist`, note && `${id}-note`, durationMs !== undefined && `${id}-time`].filter(Boolean).join(' '),
  );
</script>

<li class="row" class:playing class:pending class:compact>
  {#if onclick}
    <button
      class="hit"
      aria-label={label}
      aria-describedby={details}
      aria-haspopup={popup ? 'dialog' : undefined}
      aria-disabled={disabled || undefined}
      onclick={() => !disabled && onclick?.()}
    ></button>
  {/if}
  {#if index !== undefined}
    <span class="index" aria-hidden={button || undefined}>{#if playing}<Equalizer {paused} />{:else}{index}{/if}</span>
  {/if}
  <Artwork src={artworkUrl} size={compact ? 32 : 40} />
  <div class="main" aria-hidden={button || undefined}>
    <p class="title">{title}</p>
    <p class="artist" id="{id}-artist">{artist ?? 'Unknown artist'}</p>
    {#if note}<p class="note" id="{id}-note">{note}</p>{/if}
  </div>
  {#if meta}<div class="meta">{@render meta()}</div>{/if}
  {#if durationMs !== undefined}<span class="time" id="{id}-time" aria-hidden={button || undefined}>{clock(durationMs)}</span>{/if}
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</li>

<style>
  .row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.875rem;
    min-height: 3.5rem;
    padding: 0.5rem 0.75rem;
    border-radius: var(--r-s);
    transition: background-color 100ms;
  }
  .row:hover,
  .row:focus-within {
    background: var(--hover);
  }
  /* The whole row's button, over its content. */
  .hit {
    position: absolute;
    inset: 0;
    border-radius: inherit;
  }
  .hit:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .hit[aria-disabled='true'] {
    cursor: default;
  }
  .row.compact {
    min-height: 2.75rem;
    padding-block: 0.3rem;
  }
  .pending {
    opacity: 0.5;
  }
  .index {
    flex: none;
    width: 1.5rem;
    display: grid;
    place-items: center;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .main p {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    font-size: var(--title-size, 0.9375rem);
    font-weight: 550;
  }
  .playing .title {
    color: var(--accent);
  }
  .artist {
    color: var(--text-2);
  }
  .note {
    margin-top: 0.1rem;
    font-size: 0.75rem;
    color: var(--text-3);
  }
  .meta {
    flex: none;
    width: var(--meta-w, auto);
    min-width: 0;
    color: var(--text-2);
  }
  .time {
    flex: none;
    width: 3rem;
    text-align: right;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .actions {
    flex: none;
    width: var(--actions-w, auto);
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
  }
</style>
