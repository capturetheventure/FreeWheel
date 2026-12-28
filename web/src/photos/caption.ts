import type { ScreenshotMoment, SessionSummary, TelemetryState } from '../net/protocol';
import { formatDistance, formatDuration, formatGradient, formatSpeed, formatWhole } from '../ui/format';

export interface Caption {
  title: string;
  /** Left to right: the figure and its unit. */
  figures: [value: string, unit: string][];
}

export const MOMENT_NAMES: Record<ScreenshotMoment, string> = {
  start: 'Start',
  steepest: 'Steepest stretch',
  highest: 'Highest point',
  top_speed: 'Top speed',
  finish: 'Finish',
};

/** The figure a moment is about comes first. */
export function describeMoment(
  moment: Exclude<ScreenshotMoment, 'finish'>,
  t: TelemetryState,
  { place, elevation }: { place: string | null; elevation: number | null },
): Caption {
  const figures: Caption['figures'] = [];
  if (moment === 'highest' && elevation !== null) figures.push([formatWhole(elevation), 'm']);
  if (moment === 'steepest') figures.push([formatGradient(t.gradient_pct), '%']);
  if (moment === 'top_speed') figures.push([formatSpeed(t.speed_mps), 'km/h']);
  figures.push([formatWhole(t.power_w), 'W']);
  if (moment !== 'top_speed') figures.push([formatSpeed(t.speed_mps), 'km/h']);
  figures.push([formatDistance(t.distance_m), 'km'], [formatDuration(t.session_elapsed_s), '']);
  return { title: moment === 'start' && place ? place : MOMENT_NAMES[moment], figures };
}

export function describeFinish(summary: SessionSummary, place: string | null): Caption {
  const figures: Caption['figures'] = [
    [formatDistance(summary.distance_m), 'km'],
    [formatDuration(summary.duration_s), ''],
    [formatWhole(summary.avg_power_w), 'W'],
  ];
  if (summary.elevation_gain_m !== null) {
    figures.push([formatWhole(summary.elevation_gain_m), 'm climbed']);
  }
  return { title: summary.label ?? place ?? MOMENT_NAMES.finish, figures };
}
