<script lang="ts">
  import type { PartyStateView } from '@badger/shared';
  import { api } from '../lib/api';
  import Mark from '../lib/Mark.svelte';

  let { partyName, onJoined }: { partyName: string; onJoined: (state: PartyStateView) => void } = $props();
  let nickname = $state(localStorage.getItem('badger:nickname') ?? '');
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function join(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    error = null;
    try {
      const state = await api.post<PartyStateView>('/api/join', { nickname });
      localStorage.setItem('badger:nickname', nickname.trim());
      onJoined(state);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<main class="join">
  <Mark size={56} />
  <h1>{partyName}</h1>
  <p class="lead">Add songs and vote on what plays next.</p>
  <form onsubmit={join}>
    <label for="nickname">Your name</label>
    <input
      id="nickname"
      type="text"
      bind:value={nickname}
      maxlength="24"
      autocomplete="nickname"
      autocapitalize="words"
      required
      placeholder="What should we call you?"
    />
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <button class="btn btn-primary" disabled={busy || !nickname.trim()}>{busy ? 'Joining…' : 'Join the party'}</button>
  </form>
</main>

<style>
  .join {
    min-height: 100dvh;
    padding: 16vh var(--edge) 2rem;
    max-width: 26rem;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 0.75rem;
    background: radial-gradient(ellipse 80% 40% at 50% 0%, rgb(51 255 238 / 0.08), transparent);
  }
  h1 {
    margin-top: 1.25rem;
    font-size: 2.25rem;
    line-height: 1.1;
    overflow-wrap: anywhere;
  }
  .lead {
    font-size: 1rem;
    color: var(--text-2);
  }
  form {
    align-self: stretch;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-top: 2rem;
    text-align: left;
  }
  label {
    font-weight: 600;
    font-size: 0.875rem;
  }
  .btn {
    margin-top: 0.5rem;
  }
</style>
