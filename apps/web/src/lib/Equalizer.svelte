<script lang="ts">
  /** Bouncing bars marking the song that's playing. Still when paused. */
  let { paused = false }: { paused?: boolean } = $props();
</script>

<span class="eq" class:paused aria-hidden="true"><i></i><i></i><i></i></span>

<style>
  .eq {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    width: 14px;
    height: 14px;
  }
  i {
    flex: 1;
    height: 100%;
    border-radius: 1px;
    background: var(--accent);
    transform-origin: bottom;
    animation: bounce 0.9s ease-in-out infinite alternate;
  }
  i:nth-child(2) {
    animation-duration: 0.7s;
    animation-delay: -0.3s;
  }
  i:nth-child(3) {
    animation-duration: 1.1s;
    animation-delay: -0.6s;
  }
  @keyframes bounce {
    from {
      transform: scaleY(0.25);
    }
    to {
      transform: scaleY(1);
    }
  }
  .paused i,
  .paused i:nth-child(2),
  .paused i:nth-child(3) {
    animation: none;
    transform: scaleY(0.3);
  }
  @media (prefers-reduced-motion: reduce) {
    i {
      animation: none;
      transform: scaleY(0.7);
    }
    i:nth-child(2) {
      animation: none;
      transform: scaleY(1);
    }
    i:nth-child(3) {
      animation: none;
      transform: scaleY(0.45);
    }
  }
</style>
