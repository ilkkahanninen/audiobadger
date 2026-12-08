<script lang="ts">
  import type { GuestPortStatus, RelayStatusView, RoonView, Settings } from '@badger/shared';
  import { api } from '../lib/api';

  let {
    settings,
    guestPort,
    relay,
    roon,
    history,
    onError,
  }: {
    settings: Settings;
    guestPort: GuestPortStatus;
    relay: RelayStatusView;
    roon: RoonView;
    /** How many songs are done. */
    history: number;
    onError: (msg: string) => void;
  } = $props();

  // Edit a copy. Server updates replace it only while the host isn't editing.
  let draft = $state<Settings>({} as Settings);
  let editing = $state(false);
  let saved = $state(false);
  $effect(() => {
    const incoming = $state.snapshot(settings) as Settings;
    if (!editing) draft = structuredClone(incoming);
  });
  const dirty = $derived(editing && JSON.stringify(draft) !== JSON.stringify(settings));
  // A password of the wrong length would make the Wi-Fi QR code fail on guests' phones.
  const wifiProblem = $derived.by(() => {
    if (!draft.wifiName?.trim() || draft.wifiSecurity === 'nopass') return null;
    const n = draft.wifiPassword?.length ?? 0;
    if (draft.wifiSecurity === 'WPA' && (n < 8 || n > 63)) return 'WPA passwords are 8 to 63 characters.';
    if (draft.wifiSecurity === 'WEP' && ![5, 10, 13, 26].includes(n))
      return 'WEP passwords are 5 or 13 characters, or 10 or 26 hex digits.';
    return null;
  });

  // The relay can't be used without these; it would only say so after saving.
  const relayProblem = $derived.by(() => {
    if (!draft.relayEnabled) return null;
    if (!draft.relayHost?.trim()) return 'Enter the relay’s address.';
    if (!draft.relayKey?.trim()) return 'Enter the relay key.';
    if ((draft.relayPassword?.trim().length ?? 0) < 4) return 'The password for guests needs at least 4 letters.';
    return null;
  });
  const relayStatus = $derived.by(() => {
    if (relay.state === 'connecting') return 'Connecting to the relay…';
    if (relay.state === 'error') return relay.error;
    if (relay.state !== 'connected') return null;
    const wrong = relay.failedLogins;
    return `Connected. Guests can join from anywhere.${wrong > 0 ? ` ${wrong} wrong ${wrong === 1 ? 'password has' : 'passwords have'} been typed.` : ''}`;
  });

  // Letters that can't be mistaken for others (or numbers) on a TV across the room.
  const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  function newPassword() {
    const picks = crypto.getRandomValues(new Uint32Array(4));
    draft.relayPassword = Array.from(picks, (n) => LETTERS[n % LETTERS.length]).join('');
    editing = true;
  }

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

  // Erasing the history asks first, in place of the button.
  let confirmErase = $state(false);
  let erasing = $state(false);
  let erasedNote = $state<string | null>(null);
  const songs = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

  async function eraseHistory() {
    erasing = true;
    try {
      const { erased } = await api.delete<{ erased: number }>('/api/host/history');
      erasedNote = `Erased ${songs(erased)}.`;
      setTimeout(() => (erasedNote = null), 4000);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      erasing = false;
      confirmErase = false;
    }
  }

  const focus = (el: HTMLElement) => el.focus();
</script>

<form onsubmit={save} oninput={() => (editing = true)} onchange={() => (editing = true)}>
  <fieldset>
    <legend>Party</legend>
    <label class="row"><span>Party name</span><input type="text" bind:value={draft.partyName} maxlength="60" required /></label>
    <label class="row">
      <span>Port for guests</span>
      {#if guestPort.override}
        <input type="number" value={guestPort.port} disabled />
      {:else}
        <input type="number" min="1" max="65535" bind:value={draft.guestPort} required />
      {/if}
    </label>
    {#if guestPort.override}
      <p class="note">Set by <code>BADGER_PUBLIC_PORT</code> while developing.</p>
    {:else if guestPort.error}
      <p class="note error" role="alert">{guestPort.error}</p>
    {:else}
      <p class="note">
        With 80, guests’ address has no port number. The host page stays where it is. Guests who already joined
        have to scan the new code after a change.
      </p>
    {/if}
  </fieldset>

  <fieldset>
    <legend>Wi-Fi for guests</legend>
    <p class="help">
      Shown with its own QR code next to the join code, here and on the party screen, so guests can get on the
      Wi-Fi first. Anyone who can see the party screen can read the password. Leave the name empty to hide it.
    </p>
    <label class="row">
      <span>Network name</span>
      <input
        type="text"
        bind:value={draft.wifiName}
        maxlength="32"
        placeholder="Not shown"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
      />
    </label>
    <label class="row">
      <span>Security</span>
      <select bind:value={draft.wifiSecurity}>
        <option value="WPA">WPA / WPA2 / WPA3</option>
        <option value="WEP">WEP</option>
        <option value="nopass">None</option>
      </select>
    </label>
    {#if draft.wifiSecurity !== 'nopass'}
      <label class="row">
        <span>Password</span>
        <input
          type="text"
          class="secret"
          bind:value={draft.wifiPassword}
          maxlength="63"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
        />
      </label>
    {/if}
    {#if wifiProblem}<p class="error problem" role="alert">{wifiProblem}</p>{/if}
  </fieldset>

  <fieldset>
    <legend>Guests over the Internet</legend>
    <p class="help">
      Lets guests add songs and vote from anywhere, not only on this Wi-Fi, through a relay server on the Internet
      (the README tells how to set one up). The party screen then shows the relay’s address, QR code and password
      instead of the Wi-Fi.
    </p>
    <label class="row">
      <span>Use a relay</span>
      <input
        type="checkbox"
        class="switch"
        bind:checked={draft.relayEnabled}
        onchange={() => {
          if (draft.relayEnabled && !draft.relayPassword) newPassword();
        }}
      />
    </label>
    {#if draft.relayEnabled}
      <label class="row">
        <span>Relay address</span>
        <input
          type="text"
          bind:value={draft.relayHost}
          maxlength="300"
          placeholder="party.example.com"
          inputmode="url"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
        />
      </label>
      <label class="row">
        <span>Relay key <small>its RELAY_KEY</small></span>
        <input type="password" bind:value={draft.relayKey} maxlength="200" placeholder="Not set" autocomplete="off" />
      </label>
      <div class="row">
        <label for="relay-password">Password for guests</label>
        <div class="inline">
          <input
            id="relay-password"
            type="text"
            class="code"
            bind:value={draft.relayPassword}
            maxlength="40"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
          />
          <button type="button" class="btn btn-small" onclick={newPassword}>New</button>
        </div>
      </div>
      <p class="note">
        Shown on the party screen. Four letters are enough: the relay stops anyone who keeps guessing. A new password
        logs out the guests who came over the Internet.
      </p>
      {#if relayProblem}
        <p class="error problem" role="alert">{relayProblem}</p>
      {:else if !settings.relayEnabled}
        <p class="note">Save to connect to the relay.</p>
      {:else if relayStatus}
        <p class="note" class:error={relay.state === 'error'} role="status">{relayStatus}</p>
      {/if}
    {/if}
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
    <legend>TIDAL search</legend>
    <p class="help">
      Lets guests search TIDAL. Create a free app at
      <a href="https://developer.tidal.com/dashboard" target="_blank" rel="noreferrer">developer.tidal.com</a>
      and paste its client ID and secret here. The songs play like pasted TIDAL links: through Roon, in the TIDAL
      app, or from YouTube. Without a country, this Mac’s region is used; Music sources shows which.
    </p>
    <label class="row">
      <span>Client ID</span>
      <input
        type="text"
        bind:value={draft.tidalClientId}
        maxlength="100"
        placeholder="Not set"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
      />
    </label>
    <label class="row">
      <span>Client secret</span>
      <input type="password" bind:value={draft.tidalClientSecret} maxlength="200" placeholder="Not set" autocomplete="off" />
    </label>
    <label class="row">
      <span>Country <small>whose catalog to search</small></span>
      <input
        type="text"
        class="country"
        bind:value={draft.tidalCountry}
        maxlength="2"
        pattern="[A-Za-z]{2}"
        title="A two-letter country code, like FI or US"
        placeholder="Auto"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck="false"
      />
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
      <span>When the queue runs out, play songs from earlier</span>
      <input type="checkbox" class="switch" bind:checked={draft.fillWithPastSongs} />
    </label>
    <p class="note">
      Random songs that already played, until someone adds a song; it then plays right away. When AudioBadger
      starts, they wait until a song has played, or until you press Play. Files of songs that played are kept on
      disk while this is on.
    </p>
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

  <fieldset>
    <legend>Roon</legend>
    <p class="help">
      Play the music in a Roon zone instead of on this Mac. Spotify and TIDAL links play the same song from Roon’s
      library or a service linked to Roon, like TIDAL. The Spotify and TIDAL apps aren’t used meanwhile. Guests can
      also search Roon.
    </p>
    <label class="row">
      <span>Play through Roon</span>
      <input type="checkbox" class="switch" bind:checked={draft.roonEnabled} />
    </label>
    {#if draft.roonEnabled}
      {#if !settings.roonEnabled}
        <p class="note">Save to connect to Roon.</p>
      {:else if !roon.connected}
        <p class="note">Looking for Roon. The first time, enable “AudioBadger” in Roon’s Settings → Extensions.</p>
      {/if}
      <label class="row">
        <span>Zone{#if roon.core}<small>on {roon.core}</small>{/if}</span>
        <select bind:value={draft.roonZoneId} disabled={!roon.connected}>
          <option value="" disabled>Choose a zone</option>
          {#each roon.zones as zone (zone.id)}
            <option value={zone.id}>{zone.name}</option>
          {/each}
          {#if draft.roonZoneId && !roon.zones.some((z) => z.id === draft.roonZoneId)}
            <option value={draft.roonZoneId}>Not available now</option>
          {/if}
        </select>
      </label>
      <label class="row">
        <span>Roon’s folder on this Mac</span>
        <input
          type="text"
          bind:value={draft.roonFolder}
          maxlength="1000"
          pattern="/.*"
          title="A full path, like /Volumes/Music"
          placeholder="Like /Volumes/Music"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
        />
      </label>
      <p class="note">
        A folder Roon watches, shared to this Mac. Uploads and YouTube songs are copied into a “AudioBadger” folder
        there and stay in Roon’s library. Without it, they play on this Mac.
      </p>
    {/if}
  </fieldset>

  <div class="save" class:floating={dirty}>
    <button class="btn btn-primary" disabled={!dirty || !!wifiProblem || !!relayProblem}>Save settings</button>
    {#if saved}<span class="saved" role="status">Settings saved.</span>{/if}
  </div>
</form>

<section class="history" aria-labelledby="history-heading">
  <h3 id="history-heading">History</h3>
  <div class="row">
    <span>Played songs <small>{history === 0 ? 'none yet' : songs(history)}</small></span>
    {#if confirmErase}
      <div class="confirm">
        <button class="btn btn-quiet btn-small" use:focus disabled={erasing} onclick={() => (confirmErase = false)}>Cancel</button>
        <button class="btn btn-danger btn-small" disabled={erasing} onclick={eraseHistory}>
          {erasing ? 'Erasing…' : `Erase ${songs(history)}`}
        </button>
      </div>
    {:else}
      <button
        class="btn btn-small"
        disabled={history === 0}
        onclick={() => {
          confirmErase = true;
          erasedNote = null;
        }}>Erase history</button
      >
    {/if}
  </div>
  <p class="note">
    Forgets the songs that played, were skipped or failed, as if the party just started: “Played earlier” empties,
    there are no songs from earlier to play, and turns start over. Their downloaded and uploaded files are deleted.
    Songs playing or waiting stay, and so do copies in Roon’s library.
  </p>
  {#if erasedNote}<p class="saved" role="status">{erasedNote}</p>{/if}
</section>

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
  legend,
  h3 {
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
  .help a {
    color: var(--text);
  }
  .help {
    max-width: 38rem;
    margin-bottom: 0.25rem;
    color: var(--text-2);
    font-size: 0.875rem;
  }
  .problem {
    padding-top: 0.5rem;
    font-size: 0.875rem;
  }
  .note {
    max-width: 38rem;
    padding: 0.25rem 0 0.5rem;
    color: var(--text-2);
    font-size: 0.8125rem;
  }
  .note.error {
    color: var(--danger);
  }
  small {
    margin-left: 0.25rem;
    color: var(--text-3);
    font-size: 0.8125rem;
  }
  .row input[type='text'],
  .row input[type='password'] {
    max-width: 18rem;
  }
  .inline {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .row input.code {
    flex: none;
    width: 8rem;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    font-weight: 650;
  }
  .row input.country {
    flex: none;
    width: 5rem;
    text-transform: uppercase;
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
  .history {
    max-width: 44rem;
    margin-top: 1rem;
    display: flex;
    flex-direction: column;
  }
  .confirm {
    display: flex;
    gap: 0.5rem;
  }
</style>
