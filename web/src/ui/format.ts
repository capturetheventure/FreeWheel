/** Shown for a value the backend doesn't have. */
export const NO_VALUE = '–';

export const formatWhole = (value: number | null): string =>
  value === null ? NO_VALUE : withoutMinusZero(value.toFixed(0));

export const formatSpeed = (mps: number | null): string =>
  mps === null ? NO_VALUE : (mps * 3.6).toFixed(1);

export const formatDistance = (metres: number | null): string =>
  metres === null ? NO_VALUE : (metres / 1000).toFixed(2);

export const formatGradient = (percent: number | null): string =>
  percent === null ? NO_VALUE : withoutMinusZero(percent.toFixed(1)).replace('-', '−');

function withoutMinusZero(text: string): string {
  return /^-0(\.0*)?$/.test(text) ? text.slice(1) : text;
}

/** `3:07`, `1:02:33`. */
export function formatDuration(seconds: number | null): string {
  if (seconds === null) return NO_VALUE;
  const whole = Math.floor(seconds);
  const s = String(whole % 60).padStart(2, '0');
  const m = Math.floor(whole / 60) % 60;
  const h = Math.floor(whole / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** A difference: `12 s`, `1:05 min`. */
export const inWords = (seconds: number): string =>
  seconds < 60 ? `${seconds} s` : `${formatDuration(seconds)} min`;

/** A setting such as a weight: no trailing zero. */
export const formatPlain = (value: number): string => String(Math.round(value * 10) / 10);

/** `Sat 27 Dec, 18:30`, with the year once it isn't this one. */
export function formatStart(iso: string, now = new Date()): string {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return NO_VALUE;
  const date = start.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(start.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  const time = start.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `${date.replace(',', '')}, ${time}`;
}

/** A stretch of road ahead, rounded so that it counts down calmly: `1.2 km`, `650 m`, `80 m`. */
export function formatStretch(metres: number): string {
  if (metres >= 975) return `${(metres / 1000).toFixed(1)} km`;
  const step = metres >= 200 ? 50 : 10;
  return `${Math.max(step, Math.round(metres / step) * step)} m`;
}

/** The folder a file is in. The bridge may run on Windows. */
export const folderOf = (path: string): string => path.replace(/[\\/][^\\/]*$/, '');
