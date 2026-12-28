/** One set: 24 px grid, 2 px strokes, the colour of the text next to them. */
const PATHS = {
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7z',
  stop: 'M6 6h12v12H6z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6L6 18',
  climb: 'M5 19L19 5M9 5h10v10',
  descent: 'M5 5l14 14M19 9v10H9',
  level: 'M4 12h16M13 5l7 7-7 7',
  settings: 'M4 8h8M18 8h2M4 16h2M12 16h8M15 5v6M9 13v6',
  devices: 'M7 7l10 10-5 4V3l5 4L7 17',
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function SignalBars({ bars }: { bars: number }) {
  return (
    <svg class="signal" viewBox="0 0 16 14" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={i * 6}
          y={9 - i * 4.5}
          width="4"
          height={5 + i * 4.5}
          opacity={i < bars ? 1 : 0.28}
        />
      ))}
    </svg>
  );
}
