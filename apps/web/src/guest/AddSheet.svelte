<script lang="ts">
  import { flushSync, tick } from 'svelte';
  import { extractLink, guessProvider, supportedSite, type CollectionView, type SearchResultView, type SearchSource } from '@badger/shared';
  import { api, uploadFile, type AddResponse, type SubmitResponse } from '../lib/api';
  import { addedMessage, SOURCE_NAMES } from '../lib/format';
  import { closeKeyboard } from '../lib/keyboard';
  import Icon from '../lib/Icon.svelte';
  import PickSongs from './PickSongs.svelte';
  import SearchResults from './SearchResults.svelte';

  let {
    open = $bindable(false),
    maxQueued,
    maxUploadMb,
    sources,
    overInternet,
    onAdded,
  }: {
    open: boolean;
    maxQueued: number;
    maxUploadMb: number;
    /** Where words can be searched for, best first; with none, only links work. */
    sources: SearchSource[];
    /** Connected through the relay: only links to sites yt-dlp knows can be added. */
    overInternet: boolean;
    onAdded: (message: string) => void;
  } = $props();

  const SOURCE_KEY = 'badger:searchSource';

  let dialog: HTMLDialogElement;
  let heading: HTMLElement;
  let linkInput: HTMLInputElement | undefined;
  let fileInput = $state<HTMLInputElement>();
  let link = $state('');
  let busy = $state<null | 'link' | 'search' | 'upload'>(null);
  let uploadProgress = $state(0);
  let error = $state<string | null>(null);
  /** The link was an album or playlist: its songs, to pick from. */
  let collection = $state<CollectionView | null>(null);
  /** Picked songs are being added. */
  let picking = $state(false);
  /** Each tab's last search: its words and what it found. */
  let searches = $state<Partial<Record<SearchSource, { query: string; results: SearchResultView[] }>>>({});
  /** The key of the search result being added. */
  let addingResult = $state<string | null>(null);
  /** The tab the guest picked last time, used while it's available. */
  let chosen = $state(localStorage.getItem(SOURCE_KEY));
  /** Only the latest search's end clears "Searching…" and shows its error. */
  let searchSeq = 0;

  const canSearch = $derived(sources.length > 0);
  const source = $derived<SearchSource>(sources.find((s) => s === chosen) ?? sources[0] ?? 'youtube');
  const search = $derived(searches[source] ?? null);
  const names = $derived(listNames(sources));
  const locked = $derived(!!busy || picking || !!addingResult);
  const typed = $derived(link.trim());
  const isLink = $derived(!!typed && (!canSearch || !!extractLink(typed)));
  const provider = $derived(isLink ? guessProvider(typed) : null);
  /** The site a link to some other page is on ("Mixcloud"), when yt-dlp knows it. */
  const site = $derived(provider === 'web' ? supportedSite(extractLink(typed) ?? '') : null);
  /** Results stay shown while the next words are typed, not once it's a link or cleared. */
  const showResults = $derived(Object.keys(searches).length > 0 && !!typed && !isLink);
  /** For screen readers: what's going on, and what a search found (focus isn't on the results). */
  const status = $derived.by(() => {
    if (busy === 'search') return `Searching ${SOURCE_NAMES[source]}…`;
    if (busy === 'link') return 'Checking the link…';
    if (busy === 'upload') return 'Uploading…';
    if (!showResults || !search) return '';
    const n = search.results.length;
    return n === 0
      ? `Nothing found on ${SOURCE_NAMES[source]}.`
      : `${n} ${n === 1 ? 'song' : 'songs'} found on ${SOURCE_NAMES[source]}.`;
  });

  /**
   * After the sheet's content changes under it (the song picker comes or goes), focus goes to
   * the heading, so keyboards and screen readers carry on from the top instead of nowhere.
   */
  async function focusHeading() {
    await tick();
    heading.focus();
  }

  /** "Roon, TIDAL or YouTube". */
  function listNames(list: SearchSource[]): string {
    const all = list.map((s) => SOURCE_NAMES[s]);
    return all.length > 1 ? `${all.slice(0, -1).join(', ')} or ${all.at(-1)}` : (all[0] ?? '');
  }

  $effect(() => {
    if (open && !dialog.open) {
      dialog.showModal();
      error = null;
      collection = null;
      searches = {};
    } else if (!open && dialog.open) {
      // Put the keyboard away before the field goes; see submit().
      closeKeyboard();
      dialog.close();
    }
  });

  /**
   * Opens the sheet with the field focused, so one more tap on it offers Paste. Call it from the
   * tap itself: iOS shows the keyboard only for focus given while handling a tap.
   */
  export function show() {
    open = true;
    flushSync();
    linkInput?.focus();
  }

  function done(res: AddResponse) {
    finish(addedMessage(res));
  }

  function finish(message: string) {
    link = '';
    collection = null;
    searches = {};
    open = false;
    onAdded(message);
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    // Close the keyboard before the field is disabled or replaced by the song picker. iOS Safari
    // otherwise hides it without scrolling back, and taps land below where they're aimed (on the
    // first song instead of the close button) until the page is scrolled.
    closeKeyboard();
    if (isLink) void addLink();
    else void runSearch();
  }

  async function runSearch(where = source) {
    const seq = ++searchSeq;
    busy = 'search';
    error = null;
    try {
      const query = typed;
      const params = new URLSearchParams({ q: query, source: where });
      const { results } = await api.get<{ results: SearchResultView[] }>(`/api/search?${params}`);
      // Kept even if the guest switched tabs meanwhile: it shows when they switch back.
      searches[where] = { query, results };
    } catch (err) {
      if (seq === searchSeq) error = (err as Error).message;
    } finally {
      if (seq === searchSeq) busy = null;
    }
  }

  /** Another tab: shows what it found for these words, or searches it for them. */
  function pickSource(next: SearchSource) {
    chosen = next;
    localStorage.setItem(SOURCE_KEY, next);
    error = null;
    if (searches[next]?.query !== typed) void runSearch(next);
  }

  async function addResult(result: SearchResultView) {
    addingResult = result.key;
    error = null;
    try {
      // Songs found on Roon have no link: Roon finds them again by title and artist.
      const res = result.roon
        ? await api.post<AddResponse>('/api/queue/roon', result.roon)
        : await api.post<AddResponse>('/api/queue', { link: result.link });
      done(res);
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
      if ('collection' in res) {
        collection = res.collection;
        void focusHeading();
      } else done(res);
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
        <button
          class="btn-icon back"
          onclick={() => {
            collection = null;
            void focusHeading();
          }}
          disabled={picking}
          aria-label="Back to the link"
        >
          <Icon name="back" />
        </button>
      {/if}
      <h2 id="add-heading" tabindex="-1" bind:this={heading}>{collection ? 'Pick songs' : 'Add a song'}</h2>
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
          bind:this={linkInput}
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
          aria-describedby="link-hint"
        />
        <p class="hint" id="link-hint" aria-live="polite">
          {#if provider === 'web'}
            {#if site}
              {site} link
            {:else if overInternet}
              Links to that site work only on the party’s Wi-Fi. Try YouTube, SoundCloud, Bandcamp or Mixcloud.
            {:else}
              We’ll try to find the audio on that page.
            {/if}
          {:else if provider}
            {SOURCE_NAMES[provider]} link
          {:else if typed}
            Searches {SOURCE_NAMES[source]}.
          {:else if canSearch}
            Search {names}, or paste a link to a song, album or playlist from Spotify, TIDAL, YouTube,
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

      {#if showResults}
        {#if sources.length > 1}
          <div class="sources" role="group" aria-label="Search in">
            {#each sources as s (s)}
              <button
                type="button"
                class="btn btn-small"
                class:on={s === source}
                aria-pressed={s === source}
                disabled={!!addingResult}
                onclick={() => s !== source && pickSource(s)}
              >
                {SOURCE_NAMES[s]}
              </button>
            {/each}
          </div>
        {/if}
        {#if search}
          <SearchResults
            results={search.results}
            query={search.query}
            heading={sources.length > 1 ? null : `Songs on ${SOURCE_NAMES[source]}`}
            adding={addingResult}
            stale={busy === 'search'}
            onPick={addResult}
          />
        {:else if busy === 'search'}
          <p class="searching" aria-hidden="true">Searching {SOURCE_NAMES[source]}…</p>
        {:else}
          <div class="spacer"></div>
        {/if}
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
    <p class="visually-hidden" role="status">{status}</p>
  </div>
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
    height: min(85dvh, calc(var(--visible-height, 100dvh) - 2rem));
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
  .sources {
    display: flex;
    gap: 0.5rem;
    margin-bottom: -0.25rem;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sources .btn {
    flex: none;
    min-height: 2rem;
    padding: 0 0.875rem;
  }
  .sources .btn.on {
    background: var(--accent);
    color: var(--accent-ink);
  }
  .searching {
    flex: 1;
    padding: 1rem 0;
    color: var(--text-2);
    text-align: center;
  }
  .spacer {
    flex: 1;
  }
  .upload {
    cursor: pointer;
  }
  /* The file field itself is hidden: its focus shows on the button-like label. */
  #file:focus-visible + .upload {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .upload.disabled {
    opacity: 0.4;
    pointer-events: none;
  }
</style>
