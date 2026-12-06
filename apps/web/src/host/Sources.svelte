<script lang="ts">
  import type { SourceHealth } from '@badger/shared';
  import { api } from '../lib/api';
  import Notice from '../lib/Notice.svelte';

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
    if (s.id === 'tidal-search') return 'Searches use the app’s keys, not an account: nothing is saved anywhere.';
    if (s.id === 'roon') return 'Plays appear in Roon’s history, and in the linked TIDAL or Qobuz account’s history.';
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
      <div class="body">
        <p class="name">
          {s.label}{#if s.version}<span class="version">{s.version}</span>{/if}
        </p>
        <p class="detail">{s.detail}</p>
        {#if privacy(s)}<p class="privacy">{privacy(s)}</p>{/if}
      </div>
      <span class="status" class:ok={s.ok} class:off={s.disabled}>
        {s.ok ? 'Ready' : s.disabled ? 'Turned off' : 'Needs attention'}
      </span>
      <div class="actions">
        {#if s.id === 'tidal' && !s.disabled}
          <button class="btn btn-small" disabled={!!busy} onclick={() => run('tidal', () => api.post('/api/host/tidal/connect'))}>
            {busy === 'tidal' ? 'Restarting TIDAL…' : s.ok ? 'Restart TIDAL' : 'Connect TIDAL'}
          </button>
        {:else if s.id === 'spotify' && !s.disabled && !s.appRunning}
          <button class="btn btn-small" disabled={!!busy} onclick={() => run('spotify', () => api.post('/api/host/spotify/open'))}>
            {busy === 'spotify' ? 'Opening Spotify…' : 'Open Spotify'}
          </button>
        {:else if s.id === 'ytdlp'}
          <button class="btn btn-small" disabled={!!busy} onclick={() => run('ytdlp', () => api.post('/api/host/ytdlp/update'))}>
            {busy === 'ytdlp' ? 'Updating…' : s.ok ? 'Update yt-dlp' : 'Install yt-dlp'}
          </button>
        {/if}
      </div>
    </li>
  {/each}
</ul>
{#if message}<div class="message"><Notice role="status">{message}</Notice></div>{/if}
<div class="footer">
  <button class="btn btn-small" disabled={!!busy} onclick={() => run('refresh', () => api.post('/api/host/sources/refresh'))}>
    Check again
  </button>
  <p class="help">
    Connecting TIDAL restarts the TIDAL app so AudioBadger can control it. Turn off Autoplay in TIDAL’s settings.
    Free Spotify accounts play ads between songs.
  </p>
</div>

<style>
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 10.5rem;
    align-items: center;
    gap: 1.25rem;
    padding: 1rem 1.25rem;
    border-radius: var(--r-m);
    background: var(--card);
  }
  .name {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    font-size: 0.9375rem;
    font-weight: 600;
  }
  .version {
    color: var(--text-3);
    font-size: 0.75rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .detail {
    margin-top: 0.15rem;
    color: var(--text-2);
  }
  .privacy {
    margin-top: 0.35rem;
    font-size: 0.75rem;
    color: var(--text-3);
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.2rem 0.65rem;
    border-radius: var(--pill);
    background: var(--danger-soft);
    color: var(--danger);
    font-size: 0.75rem;
    font-weight: 650;
    white-space: nowrap;
  }
  .status::before {
    content: '';
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 50%;
    background: currentColor;
  }
  .status.ok {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .status.off {
    background: var(--glass);
    color: var(--text-2);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
  }
  .message {
    margin-top: 0.75rem;
  }
  .footer {
    margin-top: 1.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    align-items: flex-start;
    padding: 0 0.25rem;
  }
  .help {
    font-size: 0.8125rem;
    color: var(--text-2);
  }
  @media (max-width: 52rem) {
    li {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .actions {
      grid-column: 1 / -1;
      justify-content: flex-start;
    }
  }
</style>
