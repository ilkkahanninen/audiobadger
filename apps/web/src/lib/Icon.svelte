<script lang="ts" module>
  /** 24×24 icons. `fill` icons are solid shapes; the rest are 1.75px strokes. */
  const ICONS = {
    play: { fill: true, d: ['M7 5.2v13.6a1 1 0 0 0 1.53.85l10.6-6.8a1 1 0 0 0 0-1.7L8.53 4.35A1 1 0 0 0 7 5.2z'] },
    pause: {
      fill: true,
      d: [
        'M7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
        'M15 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
      ],
    },
    next: {
      fill: true,
      d: [
        'M5 6.1v11.8a1 1 0 0 0 1.55.83l8.6-5.9a1 1 0 0 0 0-1.66l-8.6-5.9A1 1 0 0 0 5 6.1z',
        'M17.25 5h.5a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-.5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
      ],
    },
    up: { fill: true, d: ['M11.2 6.1a1 1 0 0 1 1.6 0l6.4 8.3a1 1 0 0 1-.8 1.6H5.6a1 1 0 0 1-.8-1.6z'] },
    volume: { fill: false, d: ['M11 5 6.5 9H3.5v6h3l4.5 4z', 'M15.5 9a4.5 4.5 0 0 1 0 6', 'M18.5 6a8.5 8.5 0 0 1 0 12'] },
    plus: { fill: false, d: ['M12 5v14', 'M5 12h14'] },
    close: { fill: false, d: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'] },
    back: { fill: false, d: ['M15 5.5 8.5 12l6.5 6.5'] },
    check: { fill: false, d: ['m5 12.5 4.5 4.5L19 7.5'] },
    queue: { fill: false, d: ['M4 6h16', 'M4 12h16', 'M4 18h10'] },
    guests: {
      fill: false,
      d: [
        'M5.5 8a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0',
        'M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5',
        'M16 4.6a3.5 3.5 0 0 1 0 6.8',
        'M18.5 14.8c1.6.8 2.6 2.5 3 5.2',
      ],
    },
    sources: {
      fill: false,
      d: ['M9 18V5.5l11-2V16', 'M3 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M14 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0'],
    },
    settings: {
      fill: false,
      d: ['M4 7h10', 'M18 7h2', 'M4 17h4', 'M12 17h8', 'M14 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0', 'M8 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0'],
    },
    screen: { fill: false, d: ['M4.5 4h15a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M8 21h8'] },
    upload: { fill: false, d: ['M12 15.5V4', 'M7 8.5 12 4l5 4.5', 'M5 20h14'] },
    info: { fill: false, d: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 11v5.25', 'M12 7.75v.01'] },
    warning: {
      fill: false,
      d: ['M10.27 4.1 2.6 17.5A2 2 0 0 0 4.33 20.5h15.34a2 2 0 0 0 1.73-3L13.73 4.1a2 2 0 0 0-3.46 0z', 'M12 9.5v4', 'M12 16.75v.01'],
    },
    error: { fill: false, d: ['M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0', 'M12 7.5v5.25', 'M12 16.25v.01'] },
    more: {
      fill: true,
      d: [
        'M4 12a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0-3.5 0',
        'M10.25 12a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0-3.5 0',
        'M16.5 12a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0-3.5 0',
      ],
    },
    edit: { fill: false, d: ['M4.5 19.5V16L15.4 5.1a2.1 2.1 0 0 1 3 3L8 19.5z', 'M13.5 7l3 3'] },
    link: {
      fill: false,
      d: ['M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.1 1.1', 'M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.1-1.1'],
    },
    open: { fill: false, d: ['M13.5 4.5h6v6', 'M19.5 4.5 11 13', 'M17.5 14v4a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2h4'] },
    trash: {
      fill: false,
      d: ['M4.5 7h15', 'M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2', 'M6.5 7l.9 12a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12', 'M10 11v5.5', 'M14 11v5.5'],
    },
  } as const;

  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  let { name, size = 24 }: { name: IconName; size?: number } = $props();
  const icon = $derived(ICONS[name]);
</script>

<svg
  viewBox="0 0 24 24"
  width={size}
  height={size}
  aria-hidden="true"
  fill={icon.fill ? 'currentColor' : 'none'}
  stroke={icon.fill ? 'none' : 'currentColor'}
  stroke-width="1.75"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  {#each icon.d as d (d)}<path {d} />{/each}
</svg>
