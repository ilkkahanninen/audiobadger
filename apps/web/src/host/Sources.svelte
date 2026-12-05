<script lang="ts">
  import type { SourceHealth } from '@badger/shared';
  import { api } from '../lib/api';

  let { sources, onError }: { sources: SourceHealth[]; onError: (msg: string) => void } = $props();
  let busy = $state<string | null>(null);
  let message = $state<string | null>(null);

  const INCOGNITO: Record<SourceHealth['incognito'], string> = {
    on: 'Private: nothing is tied to anyone’s account.',
    off: 'Plays count toward the account’s listening history.',
    unsupported: '',
    unknown: 'Private mode status unknown.',
  };

  function privacy(s: SourceHealth): string {
    if (s.id === 'tidal') return 'TIDAL has no private mode, so plays appear in the logged-in account’s history.';
    if (s.id === 'spotify') {
      return 'Plays appear in the account’s listening history unless you start a Private session in Spotify (profile picture → Private session).';
    }
    return INCOGNITO[s.incognito];
  }

  async function run(key: string, fn: () => Promise<{ message?: string } | unknown>) {
    busy = key;
    message = null;
    try {
      const res = (await fn()) as { message?: string } | undefined;
      if (res && typeof res === 'object' && 'message' in res && res.message) message = res.message;
    } catch (err) {
      onError((err as Error).message);
    } finally {
      busy = null;
    }
  }
</script>

<ul>
  {#each sources as s (s.id)}
    <li>
      <span class="status" class:ok={s.ok} class:off={s.disabled}>
        {s.ok ? 'Ready' : s.disabled ? 'Turned off' : 'Needs attention'}
      </span>
      <div class="body">
        <p class="name">{s.label}{s.version ? ` ${s.version}` : ''}</p>
        <p class="muted">{s.detail}</p>
        {#if privacy(s)}<p class="muted small">{privacy(s)}</p>{/if}
      </div>
      <div class="actions">
        {#if s.id === 'tidal' && !s.disabled}
          <button class="btn" disabled={!!busy} onclick={() => run('tidal', () => api.post('/api/host/tidal/connect'))}>
            {busy === 'tidal' ? 'Restarting TIDAL…' : s.ok ? 'Restart TIDAL' : 'Connect TIDAL'}
          </button>
        {:else if s.id === 'spotify' && !s.disabled && !s.appRunning}
          <button class="btn" disabled={!!busy} onclick={() => run('spotify', () => api.post('/api/host/spotify/open'))}>
            {busy === 'spotify' ? 'Opening Spotify…' : 'Open Spotify'}
          </button>
        {:else if s.id === 'ytdlp'}
          <button class="btn" disabled={!!busy} onclick={() => run('ytdlp', () => api.post('/api/host/ytdlp/update'))}>
            {busy === 'ytdlp' ? 'Updating…' : s.ok ? 'Update yt-dlp' : 'Install yt-dlp'}
          </button>
        {/if}
      </div>
    </li>
  {/each}
</ul>
{#if message}<p class="message" role="status">{message}</p>{/if}
<div class="footer">
  <button class="btn btn-quiet" disabled={!!busy} onclick={() => run('refresh', () => api.post('/api/host/sources/refresh'))}>
    Check again
  </button>
  <p class="muted small">
    Connecting TIDAL restarts the TIDAL app so Badger Audio can control it. Turn off Autoplay in TIDAL’s settings.
    Free Spotify accounts play ads between songs.
  </p>
</div>

<style>
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    gap: 1rem;
    align-items: flex-start;
    padding: 0.9rem 0;
    border-bottom: 1px solid var(--root);
  }
  .status {
    flex: none;
    width: 8.5rem;
    font-size: var(--step--1);
    font-weight: 700;
    color: var(--coral);
    padding-top: 0.15rem;
  }
  .status.ok {
    color: var(--lantern);
  }
  .status.off {
    color: var(--fur);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .name {
    font-weight: 650;
  }
  .small {
    font-size: var(--step--1);
  }
  .message {
    margin-top: 0.75rem;
  }
  .footer {
    margin-top: 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    align-items: flex-start;
  }
</style>
