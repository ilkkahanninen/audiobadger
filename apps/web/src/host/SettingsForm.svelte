<script lang="ts">
  import type { Settings } from '@badger/shared';
  import { api } from '../lib/api';

  let { settings, onError }: { settings: Settings; onError: (msg: string) => void } = $props();

  // Edit a copy. Server updates replace it only while the host isn't editing.
  let draft = $state<Settings>({} as Settings);
  let editing = $state(false);
  let saved = $state(false);
  $effect(() => {
    const incoming = $state.snapshot(settings) as Settings;
    if (!editing) draft = structuredClone(incoming);
  });
  const dirty = $derived(editing && JSON.stringify(draft) !== JSON.stringify(settings));

  async function save(e: SubmitEvent) {
    e.preventDefault();
    try {
      await api.patch('/api/host/settings', { ...draft, skipRatio: Number(draft.skipRatio) });
      editing = false;
      saved = true;
      setTimeout(() => (saved = false), 2500);
    } catch (err) {
      onError((err as Error).message);
    }
  }
</script>

<form onsubmit={save} oninput={() => (editing = true)} onchange={() => (editing = true)}>
  <fieldset>
    <legend>Party</legend>
    <label>Party name <input type="text" bind:value={draft.partyName} maxlength="60" required /></label>
  </fieldset>

  <fieldset>
    <legend>Adding songs</legend>
    <label>Songs each guest can have waiting <input type="number" min="1" max="100" bind:value={draft.maxQueuedPerUser} /></label>
    <label>Longest song allowed (minutes) <input type="number" min="1" max="240" bind:value={draft.maxDurationMin} /></label>
    <label>Largest upload (MB) <input type="number" min="1" max="2000" bind:value={draft.maxUploadMb} /></label>
  </fieldset>

  <fieldset>
    <legend>Skipping</legend>
    <label>Skip votes needed, at least <input type="number" min="1" max="100" bind:value={draft.skipMinVotes} /></label>
    <label>
      Share of active guests who must vote to skip
      <select bind:value={draft.skipRatio}>
        <option value={0.25}>A quarter</option>
        <option value={0.34}>A third</option>
        <option value={0.5}>Half</option>
        <option value={0.67}>Two thirds</option>
        <option value={1}>Everyone</option>
      </select>
    </label>
    <label class="check"><input type="checkbox" bind:checked={draft.adderCanSkip} /> Guests can skip their own song right away</label>
  </fieldset>

  <fieldset>
    <legend>Playback</legend>
    <label class="check">
      <input type="checkbox" bind:checked={draft.youtubeFallback} />
      Play Spotify and TIDAL links from YouTube when they can’t be played directly
    </label>
    <label class="check"><input type="checkbox" bind:checked={draft.normalizeLoudness} /> Even out loudness of downloaded songs</label>
    <label class="check"><input type="checkbox" bind:checked={draft.spotifyEnabled} /> Play Spotify links in the Spotify app</label>
    <label class="check"><input type="checkbox" bind:checked={draft.tidalEnabled} /> Play TIDAL links in the TIDAL app</label>
    <label>TIDAL remote control port <input type="number" min="1024" max="65535" bind:value={draft.tidalDebugPort} /></label>
  </fieldset>

  <div class="save">
    <button class="btn btn-primary" disabled={!dirty}>Save settings</button>
    {#if saved}<span role="status">Settings saved.</span>{/if}
  </div>
</form>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
    max-width: 36rem;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
  }
  legend {
    font-weight: 750;
    font-variation-settings: var(--casual);
    font-size: var(--step-1);
    margin-bottom: 0.6rem;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    color: var(--fur);
  }
  label input,
  label select {
    color: var(--stripe);
  }
  input[type='number'] {
    max-width: 9rem;
  }
  .check {
    flex-direction: row;
    align-items: flex-start;
    gap: 0.6rem;
    color: var(--stripe);
  }
  .check input {
    width: 1.2rem;
    height: 1.2rem;
    margin-top: 0.15rem;
    accent-color: var(--lantern);
  }
  .save {
    display: flex;
    align-items: center;
    gap: 1rem;
  }
</style>
