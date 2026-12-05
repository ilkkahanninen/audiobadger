<script lang="ts">
  /** `fluid` makes it fill the parent's width instead of using `size`. */
  let { src, size = 48, alt = '', fluid = false }: { src: string | null; size?: number; alt?: string; fluid?: boolean } =
    $props();
  let failed = $state(false);
  $effect(() => {
    src; // a new song gets a fresh try
    failed = false;
  });
</script>

<div class="art" class:fluid style:--size="{size}px">
  {#if src && !failed}
    <img {src} {alt} loading="lazy" onerror={() => (failed = true)} />
  {:else}
    <!-- Placeholder: the badger stripes, so missing artwork still looks intentional. -->
    <svg viewBox="0 0 30 30" aria-hidden="true">
      <rect x="6" y="5" width="5" height="20" rx="2.5" />
      <rect x="19" y="5" width="5" height="20" rx="2.5" />
    </svg>
  {/if}
</div>

<style>
  .art {
    flex: none;
    width: var(--size);
    height: var(--size);
    border-radius: var(--art-radius, var(--r-xs));
    overflow: hidden;
    background: var(--surface-2);
    display: grid;
    place-items: center;
  }
  .fluid {
    width: 100%;
    height: auto;
    aspect-ratio: 1;
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  svg {
    width: 45%;
    fill: var(--text-3);
    opacity: 0.7;
  }
</style>
