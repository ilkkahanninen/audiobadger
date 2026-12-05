<script lang="ts">
  import { extractLink, guessProvider, type CollectionView, type SearchResultView } from '@badger/shared';
  import { api, uploadFile, type AddResponse, type SubmitResponse } from '../lib/api';
  import { addedMessage, SOURCE_NAMES } from '../lib/format';
  import Icon from '../lib/Icon.svelte';
  import PickSongs from './PickSongs.svelte';
  import SearchResults from './SearchResults.svelte';

  let {
    open = $bindable(false),
    maxQueued,
    maxUploadMb,
    canSearch,
    onAdded,
  }: {
    open: boolean;
    maxQueued: number;
    maxUploadMb: number;
    /** Words can be searched for; otherwise only links work. */
    canSearch: boolean;
    onAdded: (message: string) => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let fileInput = $state<HTMLInputElement>();
  let link = $state('');
  let busy = $state<null | 'link' | 'search' | 'upload'>(null);
  let uploadProgress = $state(0);
  let error = $state<string | null>(null);
  /** The link was an album or playlist: its songs, to pick from. */
  let collection = $state<CollectionView | null>(null);
  /** Picked songs are being added. */
  let picking = $state(false);
  /** The last search: its words and what it found. */
  let search = $state<{ query: string; results: SearchResultView[] } | null>(null);
  /** The link of the search result being added. */
  let addingResult = $state<string | null>(null);

  const locked = $derived(!!busy || picking || !!addingResult);
  const typed = $derived(link.trim());
  const isLink = $derived(!!typed && (!canSearch || !!extractLink(typed)));
  const provider = $derived(isLink ? guessProvider(typed) : null);
  /** Results stay shown while the next words are typed, not once it's a link or cleared. */
  const showResults = $derived(!!search && !!typed && !isLink);

  $effect(() => {
    if (open && !dialog.open) {
      dialog.showModal();
      error = null;
      collection = null;
      search = null;
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  function done(res: AddResponse) {
    finish(addedMessage(res));
  }

  function finish(message: string) {
    link = '';
    collection = null;
    search = null;
    open = false;
    onAdded(message);
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (isLink) void addLink();
    else void runSearch();
  }

  async function runSearch() {
    busy = 'search';
    error = null;
    try {
      const query = typed;
      const { results } = await api.get<{ results: SearchResultView[] }>(`/api/search?q=${encodeURIComponent(query)}`);
      search = { query, results };
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = null;
    }
  }

  async function addResult(result: SearchResultView) {
    addingResult = result.link;
    error = null;
    try {
      done(await api.post<AddResponse>('/api/queue', { link: result.link }));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      addingResult = null;
    }
  }

  async function addLink() {
    busy = 'link';
    error = null;
    try {
      const res = await api.post<SubmitResponse>('/api/queue', { link });
      if ('collection' in res) collection = res.collection;
      else done(res);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = null;
    }
  }

  async function upload() {
    const file = fileInput?.files?.[0];
    if (fileInput) fileInput.value = '';
    if (!file) return;
    if (file.size > maxUploadMb * 1_000_000) {
      error = `That file is too large (max ${maxUploadMb} MB).`;
      return;
    }
    busy = 'upload';
    error = null;
    uploadProgress = 0;
    try {
      done(await uploadFile<AddResponse>('/api/uploads', file, (f) => (uploadProgress = f)));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = null;
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="add-heading"
  onclose={() => (open = false)}
  oncancel={(e) => locked && e.preventDefault()}
  onclick={(e) => e.target === dialog && !locked && (open = false)}
>
  <div class="sheet" class:tall={collection || showResults}>
    <span class="grab" aria-hidden="true"></span>
    <div class="top">
      {#if collection}
        <button class="btn-icon back" onclick={() => (collection = null)} disabled={picking} aria-label="Back to the link">
          <Icon name="back" />
        </button>
      {/if}
      <h2 id="add-heading">{collection ? 'Pick songs' : 'Add a song'}</h2>
      <button class="btn-icon" onclick={() => (open = false)} disabled={locked} aria-label="Close">
        <Icon name="close" />
      </button>
    </div>

    {#if collection}
      <PickSongs {collection} bind:busy={picking} onDone={finish} />
    {:else}
      <form onsubmit={submit}>
        <label for="link">{canSearch ? 'Search or paste a link' : 'Paste a link'}</label>
        <input
          id="link"
          type="text"
          inputmode={canSearch ? 'search' : 'url'}
          enterkeyhint={isLink ? 'go' : 'search'}
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder={canSearch ? 'Song, artist or link' : 'https://…'}
          bind:value={link}
          disabled={!!busy}
        />
        <p class="hint" aria-live="polite">
          {#if provider}
            {provider === 'web' ? 'We’ll try to find the audio on that page.' : `${SOURCE_NAMES[provider]} link`}
          {:else if typed}
            Searches YouTube.
          {:else if canSearch}
            Search YouTube, or paste a link to a song, album or playlist from Spotify, TIDAL, YouTube,
            SoundCloud, Bandcamp and most music sites.
          {:else}
            A song, album or playlist from Spotify, TIDAL, YouTube, SoundCloud, Bandcamp and most music sites.
          {/if}
        </p>
        <button class="btn btn-primary" disabled={locked || !typed}>
          {#if busy === 'link'}
            Checking the link…
          {:else if busy === 'search'}
            Searching…
          {:else if typed && !isLink}
            Search
          {:else}
            Add to queue
          {/if}
        </button>
      </form>

      {#if error}<p class="error" role="alert">{error}</p>{/if}

      {#if showResults && search}
        <SearchResults
          results={search.results}
          query={search.query}
          adding={addingResult}
          stale={busy === 'search'}
          onPick={addResult}
        />
      {:else}
        <div class="or" aria-hidden="true"><span>or</span></div>

        <input
          bind:this={fileInput}
          type="file"
          accept="audio/*,.mp3,.m4a,.flac,.wav,.ogg,.opus,.aac"
          class="visually-hidden"
          id="file"
          onchange={upload}
          disabled={!!busy}
        />
        <label for="file" class="btn upload" class:disabled={!!busy}>
          {#if busy === 'upload'}
            Uploading… {Math.round(uploadProgress * 100)}%
          {:else}
            <Icon name="upload" /> Upload an audio file
          {/if}
        </label>

        <p class="limits">You can have {maxQueued} {maxQueued === 1 ? 'song' : 'songs'} waiting at a time.</p>
      {/if}
    {/if}
  </div>
</dialog>

<style>
  dialog {
    margin: auto auto 0;
    padding: 0;
    width: 100%;
    max-width: 34rem;
    max-height: calc(100dvh - 2rem);
    border: 0;
    border-radius: 1rem 1rem 0 0;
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
    padding: 0.5rem var(--edge) calc(1.5rem + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }
  .sheet.tall {
    height: min(85dvh, calc(100dvh - 2rem));
  }
  .grab {
    align-self: center;
    width: 2.25rem;
    height: 0.3rem;
    border-radius: var(--pill);
    background: var(--surface-3);
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-right: -0.5rem;
  }
  .top h2 {
    flex: 1;
    font-size: 1.375rem;
  }
  .back {
    margin-left: -0.5rem;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
  }
  label[for='link'] {
    font-weight: 600;
  }
  .hint,
  .limits {
    font-size: 0.8125rem;
    color: var(--text-2);
  }
  .limits {
    text-align: center;
  }
  .or {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    color: var(--text-3);
    font-size: 0.8125rem;
  }
  .or::before,
  .or::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .upload {
    cursor: pointer;
  }
  .upload.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
</style>
