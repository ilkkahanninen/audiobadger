<script lang="ts">
  import { tick } from 'svelte';
  import { api } from '../lib/api';
  import { closeKeyboard } from '../lib/keyboard';

  /** Changing your own name: a bottom sheet opened from the name badge. */
  let {
    open = $bindable(false),
    nickname,
    onDone,
  }: {
    open: boolean;
    nickname: string;
    /** The name was changed, for a toast. */
    onDone: (message: string) => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let draft = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open && !dialog.open) {
      draft = nickname;
      busy = false;
      error = null;
      dialog.showModal();
      // Selected, to type over, once the field shows the name.
      void tick().then(() => input.select());
    } else if (!open && dialog.open) {
      // The name field has focus: put the keyboard away first (see closeKeyboard).
      closeKeyboard();
      dialog.close();
    }
  });

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const name = draft.trim();
    if (name === nickname) {
      open = false;
      return;
    }
    busy = true;
    error = null;
    try {
      await api.post('/api/me/name', { nickname: name });
      // The join form fills it in next time, as with the name joined with.
      localStorage.setItem('badger:nickname', name);
      open = false;
      onDone(`Your name is now ${name}.`);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="name-title"
  onclose={() => (open = false)}
  oncancel={(e) => busy && e.preventDefault()}
  onclick={(e) => e.target === dialog && !busy && (open = false)}
>
  <form class="sheet" onsubmit={save}>
    <span class="grab" aria-hidden="true"></span>
    <h2 id="name-title">Your name</h2>
    <p class="hint" id="name-hint">Everyone sees it next to the songs you add.</p>
    <input
      bind:this={input}
      type="text"
      bind:value={draft}
      maxlength="24"
      autocomplete="nickname"
      autocapitalize="words"
      enterkeyhint="done"
      required
      aria-labelledby="name-title"
      aria-describedby="name-hint"
    />
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="buttons">
      <button type="button" class="btn btn-quiet" disabled={busy} onclick={() => (open = false)}>Cancel</button>
      <button class="btn btn-primary" disabled={busy || !draft.trim()}>{busy ? 'Saving…' : 'Save'}</button>
    </div>
  </form>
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
  h2 {
    margin-top: 0.25rem;
    font-size: 1.0625rem;
    letter-spacing: -0.01em;
  }
  .hint {
    margin-top: -0.5rem;
    font-size: 0.875rem;
    color: var(--text-2);
  }
  .error {
    font-size: 0.9375rem;
  }
  .buttons {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.25rem;
  }
  .buttons .btn {
    flex: 1;
  }
</style>
