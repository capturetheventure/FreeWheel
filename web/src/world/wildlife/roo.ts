import { clamp, hash2, mix, smoothstep } from '../noise';
import type { Herd } from './coatMaterial';
import { TRACK_STEP, type Roo } from './mobs';
import {
  CHEWING, contactShare, createSkeleton, CROUCHED, GRAZING, hopping, landsAhead, mixStances, RATE, solve, STANDING, UPRIGHT, writeBones,
  type Skeleton, type Stance,
} from './pose';

/**
 * One kangaroo and what it does: feeds, looks up when somebody comes, and hops off
 * along its own track when they get close. Once they are far away again it comes
 * back the same way. No three.js, and nothing by chance but by numbers of its own.
 */

export type Mood = 'feeding' | 'alert' | 'crouching' | 'fleeing' | 'watching' | 'returning';

/** Seen from so far away it looks up, at least and at most, metres. */
const NOTICES = [58, 84] as const;
/** So much closer than it is to the road somebody may come: anybody on the road will, sooner or later. */
const BOLTS = [5, 14] as const;
/** Seconds until it does what its neighbour does. */
const CATCHES_ON = [0.3, 1.5] as const;
const SPEED = [5, 6.8] as const;
const RETURN_SPEED = 2.7;
const ACCELERATION = 6.5;
const BRAKING = 4;
/** Whoever is so far away is forgotten after so many seconds. */
export const FORGETS = { metres: 230, seconds: 25 } as const;
/** How far a head turns, radians. */
const NECK = 1.25;

export interface Visitor {
  x: number;
  z: number;
}

const KEYS = Object.keys(STANDING) as (keyof Stance)[];
const hop = { ...STANDING };
const shown = { ...STANDING };
const skeleton = createSkeleton();

export class Kangaroo {
  x = 0;
  z = 0;
  /** Of the ground under it. */
  y = 0;
  heading = 0;
  mood: Mood = 'feeding';
  /** Metres along its track, and how fast. */
  along = 0;
  speed = 0;
  /** From one landing to the next, 0 to 1. */
  phase = 0;
  hops = false;

  /** Seconds in this mood, and until the next thing it does by itself. */
  private since = 0;
  private wait = 0;
  private turns = 0;
  private clock = 0;
  /** Seconds until it does what the others do; negative if nothing has startled it. */
  private startled = -1;
  private noticed = -1;
  /** 1 in the middle of hopping, 0 standing. */
  private springing = 0;
  private planted = 0;
  private landed = 0;
  private wanted: number | null = null;
  private slope = 0;
  private across = 0;
  private look = 0;
  private grounded = false;
  private target: Stance = GRAZING;
  private readonly still: Stance = { ...GRAZING };
  private readonly drift: Stance = { ...GRAZING };

  constructor(readonly home: Roo, private readonly seed: number) {
    this.reset();
  }

  private own = (salt: number): number => hash2(this.seed, salt, 720);
  private get end(): number {
    return (this.home.track.length / 2 - 1) * TRACK_STEP;
  }

  /** Where it belongs, as if nobody had ever come by. */
  reset(): void {
    const { x, z, heading } = this.home;
    Object.assign(this, { x, z, heading, mood: 'feeding', along: 0, speed: 0, phase: 0, hops: false, grounded: false });
    Object.assign(this, { since: 0, turns: 0, startled: -1, noticed: -1, springing: 0, wanted: null, slope: 0, across: 0, look: 0 });
    this.clock = this.own(1) * 60;
    this.settle();
    Object.assign(this.still, this.target);
    for (const key of KEYS) this.drift[key] = 0;
  }

  /** The one beside it has taken fright. */
  startle(): void {
    if (this.startled < 0 && (this.mood === 'feeding' || this.mood === 'alert' || this.mood === 'returning')) this.startled = mix(...CATCHES_ON, this.own(2));
  }

  /** True in the moment in which it takes to its heels. */
  update(dt: number, visitor: Visitor, heightAt: (x: number, z: number) => number): boolean {
    this.clock += dt;
    this.since += dt;
    const distance = Math.hypot(visitor.x - this.x, visitor.z - this.z);
    const bolts = this.think(dt, distance);
    if (this.hops) this.spring(dt);
    this.stand(dt, heightAt);
    this.hold(dt, visitor, distance);
    return bolts;
  }

  private be(mood: Mood): void {
    this.mood = mood;
    this.since = 0;
  }

  private think(dt: number, distance: number): boolean {
    const notices = mix(...NOTICES, this.own(3));
    const bolts = Math.min(this.home.away, 40) + mix(...BOLTS, this.own(4));
    switch (this.mood) {
      case 'feeding':
      case 'alert':
      case 'returning': {
        if (this.startled >= 0) this.startled = Math.max(this.startled - dt, 0);
        const atHome = this.along < this.end * 0.5;
        if (atHome && (distance < bolts || this.startled === 0)) {
          this.be('crouching');
          this.startled = this.noticed = -1;
          this.target = CROUCHED;
          return true;
        }
        if (this.mood === 'returning') {
          if (!this.hops && this.along <= 0.3 && this.wanted === null) {
            this.be('feeding');
            this.settle();
          }
          break;
        }
        if (this.mood === 'alert') {
          if (distance > notices + 25) {
            this.be('feeding');
            this.settle();
          }
          break;
        }
        if (distance < notices) {
          if (this.noticed < 0) this.noticed = this.own(5) * 1.6;
          this.noticed = Math.max(this.noticed - dt, 0);
          if (this.noticed === 0) {
            this.be('alert');
            this.noticed = -1;
            this.target = this.own(6) < 0.8 ? UPRIGHT : STANDING;
          }
          break;
        }
        this.noticed = -1;
        if (this.along > 0.5 && distance > FORGETS.metres && this.since > FORGETS.seconds) {
          this.be('returning');
          this.leap(-1);
        } else if ((this.wait -= dt) < 0) this.settle();
        break;
      }
      case 'crouching':
        if (this.since > 0.2) {
          this.be('fleeing');
          this.leap(1);
        }
        break;
      case 'fleeing':
        if (!this.hops) {
          this.be('watching');
          this.target = UPRIGHT;
          // Turns round far enough to see who it was.
          this.wanted = this.heading + (this.own(7) < 0.5 ? -1 : 1) * mix(1, 2, this.own(8));
          this.hops = true;
          this.phase = contactShare(0) * 0.7;
        }
        break;
      case 'watching':
        if (!this.hops && this.since > 9 + 14 * this.own(9) && distance > notices * 0.7) {
          this.be('feeding');
          this.settle();
        }
    }
    return false;
  }

  /** What it does next while nobody disturbs it. */
  private settle(): void {
    const dice = this.own(100 + this.turns++);
    this.target = dice < 0.62 ? GRAZING : dice < 0.85 ? CHEWING : STANDING;
    this.wait = mix(4, 15, this.own(500 + this.turns)) * (this.target === GRAZING ? 1.4 : 0.7);
  }

  private leap(way: 1 | -1): void {
    this.hops = true;
    this.wanted = null;
    this.phase = contactShare(1.4) * 0.55;
    this.planted = this.still.ballZ;
    this.landed = this.along * way + this.planted * this.home.size;
    this.speed = 0;
  }

  /** One moment of hopping along the track, or of turning on the spot. */
  private spring(dt: number): void {
    const { size, track } = this.home;
    const way = this.mood === 'returning' ? -1 : 1;
    const travels = this.wanted === null;
    const goal = travels ? headingOn(track, this.along) + (way < 0 ? Math.PI : 0) : this.wanted!;
    const off = turnBetween(this.heading, goal);
    const share = contactShare(this.speed / size);
    const inAir = this.phase > share;
    // Feet that carry the body can't turn it far.
    this.heading += clamp(off, -1, 1) * Math.min(dt * (inAir ? 9 : 2.5), 1);

    const left = travels ? (way > 0 ? this.end - this.along : this.along) : 0;
    const top = this.mood === 'returning' ? RETURN_SPEED : mix(...SPEED, this.own(10));
    const aimed = Math.abs(off) > 0.9 ? 0.6 : top;
    const wished = travels ? Math.min(aimed, Math.sqrt(2 * BRAKING * Math.max(left - 0.1, 0))) : 0;
    this.speed += clamp(wished - this.speed, -BRAKING * 2 * dt, ACCELERATION * dt);
    this.along = clamp(this.along + way * this.speed * dt, 0, this.end);
    [this.x, this.z] = placeOn(track, this.along);

    const before = this.phase;
    this.phase += (dt * RATE * mix(0.95, 1.07, this.own(11))) / Math.sqrt(size);
    const pace = this.speed / size;
    if (this.phase >= 1) {
      this.phase -= Math.floor(this.phase);
      this.planted = landsAhead(pace);
      this.landed = this.along * way + this.planted * size;
      const there = travels ? left < 0.35 : Math.abs(off) < 0.25;
      if (there) {
        this.hops = false;
        this.speed = 0;
        if (this.mood === 'returning' && travels) {
          // Home again: back to how it stood there.
          this.along = 0;
          this.wanted = this.home.heading;
          this.hops = Math.abs(turnBetween(this.heading, this.wanted)) > 0.25;
          if (!this.hops) this.wanted = null;
        } else this.wanted = null;
      }
    } else if (before <= share) this.planted = (this.landed - this.along * way) / size;
  }

  /** Height and slope of the ground it is on. */
  private stand(dt: number, heightAt: (x: number, z: number) => number): void {
    if (this.grounded && !this.hops && this.springing < 0.01) return;
    const [dx, dz] = [Math.sin(this.heading) * 0.5, -Math.cos(this.heading) * 0.5];
    const y = heightAt(this.x, this.z);
    const slope = clamp(Math.atan(heightAt(this.x + dx, this.z + dz) - heightAt(this.x - dx, this.z - dz)), -0.4, 0.4);
    const across = clamp(heightAt(this.x + dz, this.z - dx) - heightAt(this.x - dz, this.z + dx), -0.4, 0.4);
    // Ground goes by unevenly under it, but a body doesn't jolt.
    const soft = this.grounded ? 1 - Math.exp(-dt / 0.07) : 1;
    this.y += (y - this.y) * soft;
    const softer = this.grounded ? 1 - Math.exp(-dt / 0.14) : 1;
    this.slope += (slope - this.slope) * softer;
    this.across += (across - this.across) * softer;
    this.grounded = true;
  }

  /** The ground has changed under it: it was only known from afar. */
  regrounded(): void {
    this.grounded = false;
  }

  private hold(dt: number, visitor: Visitor, distance: number): void {
    // Muscles, not motors: slow to set off and slow to arrive.
    const stiff = this.mood === 'crouching' ? 17 : this.mood === 'alert' || this.mood === 'watching' ? 8 : 4.5;
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 60) {
      const step = Math.min(left, 1 / 60);
      for (const key of KEYS) {
        this.drift[key] += (stiff * stiff * (this.target[key] - this.still[key]) - 2 * stiff * this.drift[key]) * step;
        this.still[key] += this.drift[key] * step;
      }
    }
    this.springing = clamp(this.springing + (this.hops ? dt / 0.16 : -dt / 0.3), 0, 1);

    const watches = this.mood === 'alert' || this.mood === 'watching' || this.mood === 'crouching';
    let look = 0;
    if (watches) look = -clamp(turnBetween(this.heading, Math.atan2(visitor.x - this.x, -(visitor.z - this.z))), -NECK, NECK);
    else if (this.target === STANDING || this.target === CHEWING) look = 0.7 * Math.sin(this.clock * 0.21 + this.seed) * smoothstep(0.2, 0.6, Math.sin(this.clock * 0.13));
    if (distance < 1) look = 0;
    this.look += (look - this.look) * (1 - Math.exp(-dt / 0.22));
  }

  /** Puts it into the shader's numbers; places are relative to an origin. */
  write(herd: Herd, slot: number, originX: number, originZ: number, modelled: Skeleton): void {
    Object.assign(shown, this.still);
    const t = this.clock;
    const breath = Math.sin(t * 2.1 + this.seed);
    shown.chest += 0.012 * breath;
    if (this.target === GRAZING) {
      // Tears off a tuft, moves on to the next.
      shown.head += 0.07 * Math.sin(t * 5.2) * smoothstep(-0.2, 0.5, Math.sin(t * 0.9 + this.seed));
      shown.neck += 0.06 * Math.sin(t * 0.7 + this.seed * 2);
    } else if (this.target === CHEWING) shown.head += 0.025 * Math.sin(t * 9);
    // An ear flicks now and then.
    shown.ears += 0.35 * smoothstep(0.985, 1, Math.sin(t * 1.3 + this.seed * 3)) * Math.sin(t * 22);
    if (this.springing > 0) {
      hopping(this.phase, this.speed / this.home.size, this.planted, hop);
      const s = this.springing * this.springing * (3 - 2 * this.springing);
      mixStances(shown, hop, s, shown);
    }
    solve(shown, skeleton);
    const { size, tone } = this.home;
    herd.place(slot, this.x - originX, this.y, this.z - originZ, size, this.heading, this.slope, this.look, skeleton.neck.z, tone, this.across);
    writeBones(modelled, skeleton, herd.data, herd.bonesOf(slot));
  }
}

function placeOn(track: Float32Array, along: number): [number, number] {
  const last = track.length / 2 - 1;
  const i = clamp(Math.floor(along / TRACK_STEP), 0, last - 1);
  const t = clamp(along / TRACK_STEP - i, 0, 1);
  return [mix(track[i * 2]!, track[i * 2 + 2]!, t), mix(track[i * 2 + 1]!, track[i * 2 + 3]!, t)];
}

function headingOn(track: Float32Array, along: number): number {
  const end = (track.length / 2 - 1) * TRACK_STEP;
  const [ax, az] = placeOn(track, clamp(along - 1.5, 0, end - 3));
  const [bx, bz] = placeOn(track, clamp(along + 1.5, 3, end));
  return Math.atan2(bx - ax, -(bz - az));
}

/** The shorter way round from one heading to another. */
function turnBetween(from: number, to: number): number {
  const d = (to - from) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
}
