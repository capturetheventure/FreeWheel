import { expect, it } from 'vitest';
import {
  folderOf,
  formatDistance,
  formatDuration,
  formatGradient,
  formatPlain,
  formatSpeed,
  formatStretch,
  formatWhole,
} from './format';

it('shows a dash for missing values and zero for zero', () => {
  expect(formatWhole(null)).toBe('–');
  expect(formatWhole(0)).toBe('0');
  expect(formatSpeed(null)).toBe('–');
  expect(formatDuration(null)).toBe('–');
});

it('converts to display units', () => {
  expect(formatSpeed(10)).toBe('36.0');
  expect(formatDistance(1284.55)).toBe('1.28');
  expect(formatWhole(141.6)).toBe('142');
  expect(formatPlain(8.5)).toBe('8.5');
  expect(formatPlain(78)).toBe('78');
});

it('never shows minus zero', () => {
  expect(formatGradient(-0.04)).toBe('0.0');
  expect(formatGradient(-3.26)).toBe('−3.3');
});

it('shows hours only once there are any', () => {
  expect(formatDuration(0)).toBe('0:00');
  expect(formatDuration(187.9)).toBe('3:07');
  expect(formatDuration(3753)).toBe('1:02:33');
});

it('counts a stretch of road down in calm steps', () => {
  expect([2140, 980, 974, 640, 204, 196, 83, 3].map(formatStretch)).toEqual([
    '2.1 km', '1.0 km', '950 m', '650 m', '200 m', '200 m', '80 m', '10 m',
  ]);
});

it('finds the folder of a file on any system', () => {
  expect(folderOf('/home/me/rides/a.fit')).toBe('/home/me/rides');
  expect(folderOf('C:\\Users\\me\\rides\\a.fit')).toBe('C:\\Users\\me\\rides');
});
