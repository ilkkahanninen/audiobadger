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
    <label class="row"><span>Party name</span><input type="text" bind:value={draft.partyName} maxlength="60" required /></label>
  </fieldset>

  <fieldset>
    <legend>Adding songs</legend>
    <label class="row">
      <span>Songs each guest can have waiting</span>
      <input type="number" min="1" max="100" bind:value={draft.maxQueuedPerUser} />
    </label>
    <label class="row">
      <span>Longest song allowed <small>minutes</small></span>
      <input type="number" min="1" max="240" bind:value={draft.maxDurationMin} />
    </label>
    <label class="row">
      <span>Largest upload <small>MB</small></span>
      <input type="number" min="1" max="2000" bind:value={draft.maxUploadMb} />
    </label>
  </fieldset>

  <fieldset>
    <legend>Skipping</legend>
    <label class="row">
      <span>Skip votes needed, at least</span>
      <input type="number" min="1" max="100" bind:value={draft.skipMinVotes} />
    </label>
    <label class="row">
      <span>Share of active guests who must vote to skip</span>
      <select bind:value={draft.skipRatio}>
        <option value={0.25}>A quarter</option>
        <option value={0.34}>A third</option>
        <option value={0.5}>Half</option>
        <option value={0.67}>Two thirds</option>
        <option value={1}>Everyone</option>
      </select>
    </label>
    <label class="row">
      <span>Guests can skip their own song right away</span>
      <input type="checkbox" class="switch" bind:checked={draft.adderCanSkip} />
    </label>
  </fieldset>

  <fieldset>
    <legend>Playback</legend>
    <label class="row">
      <span>Play Spotify and TIDAL links from YouTube when they can’t be played directly</span>
      <input type="checkbox" class="switch" bind:checked={draft.youtubeFallback} />
    </label>
    <label class="row">
      <span>Even out loudness of downloaded songs</span>
      <input type="checkbox" class="switch" bind:checked={draft.normalizeLoudness} />
    </label>
    <label class="row">
      <span>Play Spotify links in the Spotify app</span>
      <input type="checkbox" class="switch" bind:checked={draft.spotifyEnabled} />
    </label>
    <label class="row">
      <span>Play TIDAL links in the TIDAL app</span>
      <input type="checkbox" class="switch" bind:checked={draft.tidalEnabled} />
    </label>
    <label class="row">
      <span>TIDAL remote control port</span>
      <input type="number" min="1024" max="65535" bind:value={draft.tidalDebugPort} />
    </label>
  </fieldset>

  <div class="save" class:floating={dirty}>
    <button class="btn btn-primary" disabled={!dirty}>Save settings</button>
    {#if saved}<span class="saved" role="status">Settings saved.</span>{/if}
  </div>
</form>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: 2rem;
    max-width: 44rem;
  }
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  legend {
    padding: 0;
    margin-bottom: 0.5rem;
    font-size: 1.1875rem;
    font-weight: 700;
    letter-spacing: -0.015em;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1.5rem;
    min-height: 3.5rem;
    padding: 0.5rem 0;
    border-bottom: 1px solid var(--line);
    font-size: 0.9375rem;
  }
  .row:last-child {
    border-bottom: 0;
  }
  small {
    margin-left: 0.25rem;
    color: var(--text-3);
    font-size: 0.8125rem;
  }
  .row input[type='text'] {
    max-width: 18rem;
  }
  .row input[type='number'] {
    flex: none;
    width: 6.5rem;
    min-height: 2.5rem;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .row select {
    flex: none;
    width: auto;
    min-width: 10rem;
    min-height: 2.5rem;
  }
  .save {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 1rem 0;
  }
  /* Unsaved changes: keep the button in view while scrolling. */
  .save.floating {
    position: sticky;
    bottom: 0;
    background: var(--bg);
    box-shadow: 0 -1px 0 var(--line);
  }
  .saved {
    color: var(--accent);
    font-weight: 550;
  }
</style>
