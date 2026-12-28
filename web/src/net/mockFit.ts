import type { Ride } from './protocol';

/** FIT time starts at 1989-12-31T00:00:00Z. */
const EPOCH_S = 631_065_600;
const RECORD_EVERY_S = 60;

/** Bytes per value, by FIT base type. */
const ENUM = 0x00;
const UINT8 = 0x02;
const UINT16 = 0x84;
const UINT32 = 0x86;
const SIZES = { [ENUM]: 1, [UINT8]: 1, [UINT16]: 2, [UINT32]: 4 };

type Field = [number: number, type: keyof typeof SIZES, value: number | null];

/**
 * A small FIT file with the figures of `ride`, ridden at an even pace. The
 * bridge writes the real ones; see `recording/fit.py` for what the numbers mean.
 */
export function mockFit(ride: Ride): Uint8Array {
  const start = Math.round(Date.parse(ride.started_at) / 1000) - EPOCH_S;
  const end = start + Math.round(ride.duration_s);
  const body: number[] = [
    ...define(0, 0, fileId(start)),
    ...data(0, fileId(start)),
    ...define(1, 20, record(ride, start, 0)),
  ];
  for (let t = start; t < end; t += RECORD_EVERY_S) {
    body.push(...data(1, record(ride, t, (t - start) / (end - start))));
  }
  body.push(...data(1, record(ride, end, 1)));
  const { avg_power_w: avg, max_power_w: max } = ride;
  const lap: Field[] = [[0, ENUM, 9], [25, ENUM, 2], [39, ENUM, 58], [19, UINT16, avg], [20, UINT16, max]];
  const session: Field[] = [[0, ENUM, 8], [5, ENUM, 2], [6, ENUM, 58], [20, UINT16, avg], [21, UINT16, max]];
  const last: [local: number, global: number, fields: Field[]][] = [
    [2, 19, [...totals(ride, start, end), ...lap]],
    [3, 18, [...totals(ride, start, end), ...session]],
    [
      4,
      34,
      [
        [253, UINT32, end],
        [0, UINT32, ride.duration_s * 1000],
        [1, UINT16, 1],
        [2, ENUM, 0],
        [3, ENUM, 26],
        [4, ENUM, 1],
      ],
    ],
  ];
  for (const [local, global, fields] of last) {
    body.push(...define(local, global, fields), ...data(local, fields));
  }
  const header = [14, 0x10, ...bytes(2100, 2), ...bytes(body.length, 4), 0x2e, 0x46, 0x49, 0x54];
  const file = [...header, ...bytes(crc(header), 2), ...body];
  return Uint8Array.from([...file, ...bytes(crc(file), 2)]);
}

const fileId = (start: number): Field[] => [
  [0, ENUM, 4],
  [1, UINT16, 255],
  [2, UINT16, 0],
  [4, UINT32, start],
];

const record = (ride: Ride, time: number, done: number): Field[] => [
  [253, UINT32, time],
  [3, UINT8, ride.avg_hr_bpm],
  [4, UINT8, ride.avg_cadence_rpm],
  [5, UINT32, ride.distance_m * done * 100],
  [7, UINT16, ride.avg_power_w],
];

/** What a lap and a session have in common, with the same field numbers. */
const totals = (ride: Ride, start: number, end: number): Field[] => [
  [254, UINT16, 0],
  [253, UINT32, end],
  [1, ENUM, 1],
  [2, UINT32, start],
  [7, UINT32, Math.max(end - start, ride.duration_s) * 1000],
  [8, UINT32, ride.duration_s * 1000],
  [9, UINT32, ride.distance_m * 100],
];

const define = (local: number, global: number, fields: Field[]): number[] => [
  ...[0x40 | local, 0, 0, ...bytes(global, 2), fields.length],
  ...fields.flatMap(([number, type]) => [number, SIZES[type], type]),
];

const data = (local: number, fields: Field[]): number[] => [
  local,
  ...fields.flatMap(([, type, value]) => {
    const size = SIZES[type];
    return bytes(value === null ? 256 ** size - 1 : Math.round(value), size);
  }),
];

const bytes = (value: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => Math.floor(value / 256 ** i) % 256);

/** CRC-16/ARC. Over a whole file, with its own at the end, it is 0. */
export function crc(content: Iterable<number>): number {
  let sum = 0;
  for (const byte of content) {
    sum ^= byte;
    for (let bit = 0; bit < 8; bit++) sum = (sum >> 1) ^ (sum & 1 ? 0xa001 : 0);
  }
  return sum;
}
