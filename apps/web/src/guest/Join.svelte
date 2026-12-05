<script lang="ts">
  import type { PartyStateView } from '@badger/shared';
  import { api } from '../lib/api';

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
  <div class="mark" aria-hidden="true"><span></span><span></span><span></span></div>
  <h1>{partyName}</h1>
  <p class="muted">Add songs and vote on what plays next.</p>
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
    padding: 18vh var(--edge) 2rem;
    max-width: 28rem;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .mark {
    display: flex;
    gap: 0.4rem;
    height: 4.5rem;
    margin-bottom: 1rem;
  }
  .mark span {
    width: 1.4rem;
    border-radius: 999px;
    background: var(--stripe);
  }
  .mark span:nth-child(2) {
    width: 0.9rem;
    background: var(--lantern);
  }
  h1 {
    font-size: var(--step-3);
    font-variation-settings: var(--casual);
    font-weight: 800;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-top: 1.5rem;
  }
  label {
    font-weight: 600;
  }
  .btn {
    margin-top: 0.25rem;
  }
</style>
