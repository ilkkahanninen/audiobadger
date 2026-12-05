<script lang="ts">
  let { src, size = 48, alt = '' }: { src: string | null; size?: number; alt?: string } = $props();
  let failed = $state(false);
</script>

<div class="art" style:--size="{size}px">
  {#if src && !failed}
    <img {src} {alt} loading="lazy" onerror={() => (failed = true)} />
  {:else}
    <!-- Placeholder: the badger stripes, so missing artwork still looks intentional. -->
    <svg viewBox="0 0 30 30" aria-hidden="true">
      <rect x="4" y="3" width="6" height="24" rx="3" />
      <rect x="20" y="3" width="6" height="24" rx="3" />
    </svg>
  {/if}
</div>

<style>
  .art {
    flex: none;
    width: var(--size);
    height: var(--size);
    border-radius: calc(var(--size) / 12);
    overflow: hidden;
    background: var(--root);
    display: grid;
    place-items: center;
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  svg {
    width: 50%;
    fill: var(--fur);
    opacity: 0.6;
  }
</style>
