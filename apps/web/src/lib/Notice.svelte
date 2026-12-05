<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  /**
   * An inline message, like TIDAL's banners: a tinted box with a border all round and the
   * tone's icon on the left. `action` goes on the right, e.g. a dismiss button.
   */
  let {
    tone = 'info',
    role,
    children,
    action,
  }: {
    tone?: 'info' | 'warning' | 'error';
    role?: 'alert' | 'status';
    children: Snippet;
    action?: Snippet;
  } = $props();
</script>

<div class="notice {tone}" {role}>
  <span class="icon"><Icon name={tone} size={20} /></span>
  <div class="text">{@render children()}</div>
  {#if action}<div class="action">{@render action()}</div>{/if}
</div>

<style>
  .notice {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 1rem;
    border: 1px solid var(--info-line);
    border-radius: var(--r-l);
    background: var(--info-fill);
    color: var(--text);
    font-size: 0.9375rem;
    line-height: 1.5rem;
  }
  .warning {
    border-color: var(--warning-line);
    background: var(--warning-fill);
  }
  .error {
    border-color: var(--error-line);
    background: var(--error-fill);
  }
  /* The icon sits centered on the first line of text. */
  .icon {
    flex: none;
    height: 1.5rem;
    display: flex;
    align-items: center;
  }
  .warning .icon {
    color: var(--warning);
  }
  .error .icon {
    color: var(--error);
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  /* Room for a round icon button without making the box taller. */
  .action {
    flex: none;
    margin: -0.5rem -0.5rem -0.5rem 0;
  }
</style>
