<script lang="ts">
  /** The Badger Audio mark: the badger's stripes. */
  let { size = 20 }: { size?: number } = $props();
</script>

<span class="mark" style:--h="{size}px" aria-hidden="true"><i></i><i></i><i></i></span>

<style>
  .mark {
    display: inline-flex;
    gap: calc(var(--h) * 0.1);
    height: var(--h);
    flex: none;
  }
  i {
    width: calc(var(--h) * 0.3);
    border-radius: var(--pill);
    background: var(--text);
  }
  i:nth-child(2) {
    width: calc(var(--h) * 0.2);
    background: var(--accent);
  }
</style>
