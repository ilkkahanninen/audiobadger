<script lang="ts">
  import type { NowPlayingView, QueueItemView } from '@badger/shared';
  import { api, type AddResponse } from '../lib/api';
  import Artwork from '../lib/Artwork.svelte';
  import { copyText } from '../lib/clipboard';
  import { addedMessage, sourceLabel } from '../lib/format';
  import Icon from '../lib/Icon.svelte';

  /**
   * What can be done with a song from "Played earlier", as a bottom sheet like TIDAL's track
   * menu: add it to the queue again, copy or open its link, and for co-hosts, remove it from the
   * history. For the song playing now, only its link.
   */
  let {
    item = $bindable(null),
    cohost = false,
    linksOnly = false,
    onDone,
  }: {
    /** The song to show the menu for; null closes it. */
    item: QueueItemView | NowPlayingView | null;
    cohost?: boolean;
    /** Only copying and opening the link: for the song playing now. */
    linksOnly?: boolean;
    /** A finished action, for a toast. */
    onDone: (message: string) => void;
  } = $props();

  let dialog: HTMLDialogElement;
  // The song stays shown while the sheet closes.
  let song = $state<QueueItemView | NowPlayingView | null>(null);
  let busy = $state<null | 'add' | 'remove'>(null);
  let confirmRemove = $state(false);
  let error = $state<string | null>(null);
  /** The link, to copy by hand when the browser didn't allow copying. */
  let manualLink = $state<string | null>(null);

  $effect(() => {
    if (item && !dialog.open) {
      song = item;
      busy = null;
      confirmRemove = false;
      error = null;
      manualLink = null;
      dialog.showModal();
    } else if (!item && dialog.open) {
      dialog.close();
    }
  });

  function finish(message: string) {
    item = null;
    onDone(message);
  }

  async function run(kind: 'add' | 'remove', action: () => Promise<string>) {
    busy = kind;
    error = null;
    try {
      finish(await action());
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = null;
    }
  }

  const addAgain = (s: QueueItemView) =>
    run('add', async () => addedMessage(await api.post<AddResponse>(`/api/history/${s.id}/add`)));

  function remove(s: QueueItemView) {
    if (!confirmRemove) {
      confirmRemove = true;
      return;
    }
    return run('remove', async () => {
      await api.delete(`/api/history/${s.id}`);
      return `Removed “${s.title}” from the history.`;
    });
  }

  async function copyLink(url: string) {
    if (await copyText(url, dialog)) finish('Link copied.');
    else manualLink = url;
  }

  const selectAll = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="song-menu-title"
  onclose={() => (item = null)}
  onclick={(e) => e.target === dialog && !busy && (item = null)}
>
  {#if song}
    <div class="sheet">
      <span class="grab" aria-hidden="true"></span>
      <div class="song">
        <Artwork src={song.artworkUrl} size={56} />
        <div class="text">
          <h2 id="song-menu-title">{song.title}</h2>
          <p class="artist">{song.artist ?? 'Unknown artist'}</p>
          <p class="note">
            {'filler' in song && song.filler ? 'From earlier' : song.mine ? 'Your pick' : `${song.addedBy.nickname}’s pick`} ·
            {sourceLabel(song.sourceKind, song.url)}
          </p>
        </div>
      </div>

      <ul class="actions" role="list">
        {#if !linksOnly}
          <li>
            <button disabled={!!busy || !song.addable} onclick={() => addAgain(song!)}>
              <Icon name="plus" />
              <span class="label">
                {busy === 'add' ? 'Adding…' : 'Add to queue'}
                {#if !song.addable}<small>Its file has been deleted since it played.</small>{/if}
              </span>
            </button>
          </li>
        {/if}
        {#if song.url}
          <li>
            <button disabled={!!busy} onclick={() => copyLink(song!.url!)}>
              <Icon name="link" />
              <span class="label">Copy link</span>
            </button>
          </li>
          <li>
            <a href={song.url} target="_blank" rel="noopener noreferrer" onclick={() => (item = null)}>
              <Icon name="open" />
              <span class="label">Open</span>
            </a>
          </li>
        {/if}
        {#if cohost && !linksOnly}
          <li>
            <button class:danger={confirmRemove} disabled={!!busy} onclick={() => remove(song!)}>
              <Icon name="trash" />
              <span class="label">
                {#if busy === 'remove'}
                  Removing…
                {:else if confirmRemove}
                  Tap again to remove it
                  <small>Every play of it is forgotten, and its file deleted.</small>
                {:else}
                  Remove from history
                {/if}
              </span>
            </button>
          </li>
        {/if}
      </ul>

      {#if manualLink}
        <div class="manual">
          <p>This browser didn’t allow copying. Copy the link from here:</p>
          <input type="text" readonly value={manualLink} use:selectAll aria-label="Link" />
        </div>
      {/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </div>
  {/if}
</dialog>

<style>
  /* Above the on-screen keyboard while it's up (see lib/keyboard.ts). */
  dialog {
    margin: auto auto var(--keyboard, 0px);
    padding: 0;
    width: 100%;
    max-width: 34rem;
    max-height: calc(var(--visible-height, 100dvh) - 2rem);
    overflow-y: auto;
    border: 0;
    border-radius: var(--r-xl) var(--r-xl) 0 0;
    background: var(--surface);
    color: var(--text);
    box-shadow: 0 -12px 48px rgb(0 0 0 / 0.6);
  }
  dialog[open] {
    animation: rise 200ms ease-out;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 0.7);
  }
  @keyframes rise {
    from {
      transform: translateY(2rem);
      opacity: 0;
    }
  }
  .sheet {
    padding: 0.5rem var(--edge) calc(1rem + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .grab {
    align-self: center;
    width: 2.25rem;
    height: 0.3rem;
    border-radius: var(--pill);
    background: var(--surface-3);
  }
  .song {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 0.25rem 0 0.75rem;
    border-bottom: 1px solid var(--line);
  }
  .text {
    min-width: 0;
  }
  .text > * {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  h2 {
    font-size: 1.0625rem;
    letter-spacing: -0.01em;
  }
  .artist {
    color: var(--text-2);
  }
  .note {
    margin-top: 0.1rem;
    font-size: 0.75rem;
    color: var(--text-3);
  }
  .actions {
    list-style: none;
    margin: 0 calc(var(--edge) * -0.5);
    padding: 0;
  }
  .actions button,
  .actions a {
    width: 100%;
    min-height: 3.5rem;
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.5rem calc(var(--edge) * 0.5);
    border-radius: var(--r-s);
    text-align: left;
    font-size: 1rem;
    font-weight: 500;
    color: inherit;
    text-decoration: none;
    transition: background-color 100ms;
  }
  .actions button:not(:disabled):hover,
  .actions button:not(:disabled):active,
  .actions a:hover,
  .actions a:active {
    background: var(--hover);
  }
  .actions button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .actions :global(svg) {
    flex: none;
    color: var(--text-2);
  }
  .actions button.danger,
  .actions button.danger :global(svg) {
    color: var(--danger);
  }
  .label {
    display: flex;
    flex-direction: column;
  }
  small {
    font-size: 0.8125rem;
    font-weight: 400;
    color: var(--text-2);
  }
  .manual {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    font-size: 0.875rem;
    color: var(--text-2);
  }
  .error {
    font-size: 0.9375rem;
  }
</style>
