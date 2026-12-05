<script lang="ts">
  import { guessProvider } from '@badger/shared';
  import { api, uploadFile } from '../lib/api';
  import { SOURCE_NAMES } from '../lib/format';
  import Icon from '../lib/Icon.svelte';

  interface AddResponse {
    itemId: number;
    duplicate: boolean;
    voted?: boolean;
    title: string;
  }

  let {
    open = $bindable(false),
    maxQueued,
    maxUploadMb,
    onAdded,
  }: { open: boolean; maxQueued: number; maxUploadMb: number; onAdded: (message: string) => void } = $props();

  let dialog: HTMLDialogElement;
  let fileInput: HTMLInputElement;
  let link = $state('');
  let busy = $state<null | 'link' | 'upload'>(null);
  let uploadProgress = $state(0);
  let error = $state<string | null>(null);

  const provider = $derived(link.trim() ? guessProvider(link) : null);

  $effect(() => {
    if (open && !dialog.open) {
      dialog.showModal();
      error = null;
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  function done(res: AddResponse) {
    link = '';
    open = false;
    if (!res.duplicate) onAdded(`Added “${res.title}”.`);
    else onAdded(res.voted ? `“${res.title}” was already queued, so your vote went to it.` : `“${res.title}” is already queued.`);
  }

  async function addLink(e: SubmitEvent) {
    e.preventDefault();
    busy = 'link';
    error = null;
    try {
      done(await api.post<AddResponse>('/api/queue', { link }));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = null;
    }
  }

  async function upload() {
    const file = fileInput.files?.[0];
    fileInput.value = '';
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
  onclick={(e) => e.target === dialog && !busy && (open = false)}
>
  <div class="sheet">
    <span class="grab" aria-hidden="true"></span>
    <div class="top">
      <h2 id="add-heading">Add a song</h2>
      <button class="btn-icon" onclick={() => (open = false)} disabled={!!busy} aria-label="Close">
        <Icon name="close" />
      </button>
    </div>

    <form onsubmit={addLink}>
      <label for="link">Paste a link</label>
      <input
        id="link"
        type="text"
        inputmode="url"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        placeholder="https://…"
        bind:value={link}
        disabled={!!busy}
      />
      <p class="hint" aria-live="polite">
        {#if provider}
          {provider === 'web' ? 'We’ll try to find the audio on that page.' : `${SOURCE_NAMES[provider]} link`}
        {:else}
          Spotify, TIDAL, YouTube, SoundCloud, Bandcamp and most music sites work.
        {/if}
      </p>
      <button class="btn btn-primary" disabled={!!busy || !link.trim()}>
        {busy === 'link' ? 'Checking the link…' : 'Add to queue'}
      </button>
    </form>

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

    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <p class="limits">You can have {maxQueued} {maxQueued === 1 ? 'song' : 'songs'} waiting at a time.</p>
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
    font-size: 1.375rem;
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
