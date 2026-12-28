import type { RiderFrame } from '../types';
import { rad, WHEEL_RADIUS } from './bikeFit';
import { GearChoice, JOCKEY_TEETH } from './drivetrain';
import { Habits, type Occasion } from './habits';
import { restInput, type PoseInput } from './pose';
import { clamp, ease, Follower } from './smooth';

const G = 9.81;
const TURN = 2 * Math.PI;
const MAX_LEAN = rad(35);
const MAX_STEER = rad(25);
/** A longer frame is a hidden tab or a debugger pause. */
const MAX_FRAME_S = 0.1;
/** A bike slower than this can't be pedalled, whatever the trainer's flywheel does. */
const PEDALLING_SPEED = 0.8;
/** Slower than this the legs are coming to rest: they go on to where the feet are level. */
const SETTLE_BELOW = 2.2;

/** What an ordinary rider can hold for an hour, for when nobody has said. */
export const DEFAULT_FTP_W = 200;
/** Torque is measured against this rider's at that power and this cadence, rad/s. */
const USUAL_CRANK_SPEED = (90 / 60) * TURN;

/**
 * Riders leave the saddle to push hard at a low cadence, sooner where the road
 * goes up or has just got steeper, and to jump. `urge` adds that up; 1 is the
 * torque of riding at the hour's power.
 */
const STAND_URGE = 1.3;
const SIT_URGE = 1.08;
const STAND_CADENCE = { min: 40, max: 84 };
/** A jump is ridden standing at a higher cadence too. */
const JUMP_CADENCE = 112;
/** The push must last before the rider stands, and standing lasts a while too. */
const STAND_AFTER_S = 2.2;
const SIT_AFTER_S = 1.5;
const MIN_STAND_S = 6;
const MAX_STAND_S = { easy: 9, hard: 22 };
const REST_BETWEEN_S = 25;
/** Even without a reason, on a gentle climb, legs want a change after so long. */
const CHANGE_AFTER_S = { min: 200, max: 420 };
const CHANGE_STAND_S = 7;

/**
 * Turns telemetry into motion: how far the wheels and cranks have turned, how
 * the bike leans and steers, and what the rider's body is doing.
 */
export class RiderMotion {
  /** Radians the wheels and cranks have rolled forward, kept within one turn. */
  wheelTurn = 0;
  crankTurn = 0;
  /** Rolls with the chain, and never overtakes the wheel: that is what a freewheel allows. */
  cassetteTurn = 0;
  /** Links of chain that have gone by, kept within one pair. */
  chainTravel = 0;
  /** The derailleur's two small wheels. */
  jockeyTurn = 0;
  /** The gear that cadence and speed imply. */
  readonly gears = new GearChoice();
  /** Lean into the bend, radians, positive to the right. */
  lean = 0;
  /** Wheel speed in radians per second, for blurring the spokes. */
  wheelSpeed = 0;
  readonly pose: PoseInput = restInput();
  readonly habits: Habits;

  private readonly leaning = new Follower(0, 0.55);
  private readonly steering = new Follower(0, 0.4);
  private readonly rising = new Follower(0, 0.9);
  private readonly crouching = new Follower(0, 1.6);
  private readonly shifting = new Follower(0, 1.6);
  private readonly working = new Follower(0, 1.2);
  private readonly looking = new Follower(0, 0.9);
  private readonly pacing = new Follower(0, 0.8);
  private readonly pedalling = new Follower(0, 0.6);
  /** Breath follows the work, and is slow to calm down again. */
  private readonly breathing = new Follower(0, 14);
  private readonly digging = new Follower(0, 1.1);
  private readonly easing = new Follower(0, 1.8);
  private readonly occasion: Occasion = {
    quiet: false, coasting: false, descending: false, straight: true,
    speedMps: 0, gradient: 0, strain: 0,
  };
  private crankSpeed = 0;
  /** How far the bike is from standing still, 0 to 1. */
  private rolling = 0;
  /** Relative to riding at the hour's power. */
  private torque = 0;
  /** What speed, power and slope have been lately, to notice when they change. */
  private usualSpeed = 0;
  private usualStrain = 0;
  private usualGradient = 0;
  private standFor = MAX_STAND_S.hard;
  private changeAfter: number;
  private wantsUp = false;
  private pressing = 0;
  private sinceChange = REST_BETWEEN_S;
  private breathTurn = 0;
  private clock = 0;

  constructor(
    /** So that riders side by side don't move in step. */
    seed = 0,
  ) {
    // Kept small: a large number has no room for the fraction of a second.
    this.clock = (seed * 97.3) % 10_000;
    this.breathTurn = (seed * 1.7) % TURN;
    this.changeAfter = CHANGE_AFTER_S.min + Math.abs((seed * 0.618) % 1) * 100;
    this.habits = new Habits(seed);
    this.crankTurn = (seed * 2.4) % TURN;
  }

  update(frame: RiderFrame): void {
    const { speedMps, cadenceRpm, powerW, gradient, curvature } = frame;
    // Distance is never thrown away, or the wheels would slip.
    this.wheelTurn = (this.wheelTurn + frame.travelled / WHEEL_RADIUS) % TURN;
    const dt = Math.min(frame.dt, MAX_FRAME_S);
    if (dt <= 0) return;
    this.clock += dt;
    this.wheelSpeed = speedMps / WHEEL_RADIUS;

    // --- Cranks ---
    // A ride can be paused with the legs still going; the bike then stands still.
    this.rolling += (clamp(speedMps / PEDALLING_SPEED, 0, 1) - this.rolling) * ease(dt, 0.3);
    const { rolling } = this;
    const cadence = (cadenceRpm / 60) * TURN * rolling;
    // The next place, going forward, where one foot is ahead and the other behind.
    const toLevel = (2.5 * Math.PI - this.crankTurn) % Math.PI;
    const settling = toLevel < 0.01 ? 0 : Math.min(SETTLE_BELOW, toLevel * 3);
    const wanted = cadence < SETTLE_BELOW ? Math.max(cadence, settling) : cadence;
    this.crankSpeed += (wanted - this.crankSpeed) * ease(dt, 0.08);
    if (cadence < 0.05 && settling === 0 && this.crankSpeed < 0.2) this.crankSpeed = 0;
    const crankStep = this.crankSpeed * dt;
    this.crankTurn = (this.crankTurn + crankStep) % TURN;
    this.gears.update(this.crankSpeed, this.wheelSpeed, dt);
    const { ring, ratio } = this.gears.gear;
    const wheelStep = Math.max(frame.travelled, 0) / WHEEL_RADIUS;
    this.cassetteTurn = (this.cassetteTurn + Math.min(crankStep * ratio, wheelStep)) % TURN;
    this.chainTravel = (this.chainTravel + (crankStep / TURN) * ring) % 2;
    this.jockeyTurn = (this.jockeyTurn + (crankStep * ring) / JOCKEY_TEETH) % TURN;

    // --- Bike in the bend ---
    const balance = Math.atan((speedMps * speedMps * curvature) / G);
    this.lean = this.leaning.update(clamp(balance, -MAX_LEAN, MAX_LEAN), dt);

    // --- How hard it is for this rider ---
    const { ftpW = 0 } = frame;
    const strain = Math.max(powerW, 0) / (ftpW > 0 ? Math.max(ftpW, 50) : DEFAULT_FTP_W);
    // Rises quickly from nothing and levels off: easy riding is quiet but not
    // still, and nobody thrashes about at twice the power.
    const effort = this.working.update(1 - Math.exp(-1.15 * strain), dt);
    const accelerating = clamp((speedMps - this.usualSpeed) / 0.8, 0, 1);
    const surge = strain - this.usualStrain;
    const steeper = gradient - this.usualGradient;
    this.usualSpeed += (speedMps - this.usualSpeed) * ease(dt, 1.5);
    this.usualStrain += (strain - this.usualStrain) * ease(dt, 9);
    this.usualGradient += (gradient - this.usualGradient) * ease(dt, 9);

    const wantsUp = this.shouldStand(strain, surge, gradient, steeper, dt);
    // Hands go to the hoods first.
    const up = this.rising.update(wantsUp && this.habits.onHoods ? 1 : 0, dt);
    const pedalling = this.pedalling.update(clamp(this.crankSpeed / 4, 0, 1), dt);
    // A slow, heavy stroke rocks the body more than a quick, light one.
    const heavy = clamp(Math.sqrt(8.5 / Math.max(this.crankSpeed, 4)), 0.75, 1.25);

    // Slow drifts that never repeat and have nothing to do with the pedals.
    const t = this.clock;
    const wander = Math.sin(t * 0.31) * Math.sin(t * 0.173 + 1);
    const settle = Math.sin(t * 0.47 + 0.6) * Math.sin(t * 0.139 + 2.2);
    const vary = 1 + 0.16 * Math.sin(t * 0.83) * Math.sin(t * 0.29 + 0.4);
    const stroke = Math.sin(this.crankTurn - rad(10));

    const p = this.pose;
    p.phaseR = this.crankTurn;
    p.phaseL = this.crankTurn + Math.PI;
    p.standing = up;
    p.effort = (0.16 + 0.84 * effort) * pedalling * heavy * vary;
    p.bikeRoll =
      stroke * ((rad(0.1) + rad(0.6) * p.effort) * (1 - up) + (rad(2.6) + rad(3) * p.effort) * up * pedalling);
    // Speed can jump, as when a ride is started over. The body can't.
    const pace = this.pacing.update(Math.min(speedMps, 20), dt);
    const balancing = rad(0.5) * Math.sin(t * 2.1) * clamp(1 - pace / 8, 0, 1);
    const geometric = Math.atan(curvature * 1.0) * 1.3;
    const moving = clamp(pace, 0, 1);
    p.steer =
      this.steering.update(clamp(geometric, -MAX_STEER, MAX_STEER), dt) +
      balancing * moving -
      stroke * up * pedalling * rad(1.5);

    // --- Body ---
    const descending = clamp((speedMps - 10) / 6, 0, 1) * clamp(-gradient / 0.05, 0, 1);
    // Into the bars to pick up speed, and back up tall when that is over.
    const pushing = clamp(strain * 1.5 - 0.2, 0, 1) * pedalling;
    const dig = this.digging.update(clamp(accelerating * 0.8 + surge * 1.6, 0, 1) * pushing, dt);
    const rest = this.easing.update(clamp(-surge * 2 - 0.15, 0, 1) * (1 - descending) * moving, dt);

    const { occasion: o, habits } = this;
    o.coasting = this.crankSpeed < 0.3 && speedMps > 4;
    o.descending = descending > 0.5;
    o.straight = Math.abs(curvature) < 0.008;
    o.quiet = speedMps > 2.5 && up < 0.05 && dig < 0.4 && Math.abs(surge) < 0.9;
    o.speedMps = speedMps;
    o.gradient = gradient;
    o.strain = strain;
    habits.update(dt, o, wantsUp || dig > 0.6, p);
    p.sitUp = Math.min(p.sitUp + 0.6 * rest, 1);

    p.crouch = this.crouching.update(
      clamp(descending + 0.22 * effort + 0.5 * dig + 0.05 + 0.05 * settle, 0, 1), dt,
    );
    p.shift = clamp(
      this.shifting.update(clamp(gradient / 0.09 + 0.6 * dig, -1, 1), dt) + habits.saddleZ, -1.3, 1.3,
    );
    p.sway = 0.0045 * settle * moving + 0.002 * Math.sin(t * 1.27) * moving;

    const breathless = this.breathing.update(clamp(effort * 1.1, 0, 1), dt);
    this.breathTurn = (this.breathTurn + dt * TURN * (0.24 + 0.42 * breathless)) % TURN;
    p.breath = Math.sin(this.breathTurn) * (0.45 + 0.75 * breathless);

    // Slow glances, a look through the bend, and one over the shoulder.
    const ahead = clamp(curvature * 14, -0.55, 0.55);
    p.headYaw = this.looking.update(ahead + wander * rad(9), dt) + habits.look;
    p.headPitch =
      rad(3) * Math.sin(t * 0.23 + 2) + rad(5) * effort - rad(5) * p.crouch + gradient * 0.3;
    // The eyes stay level with the horizon through most of the lean.
    p.headRoll = -this.lean * 0.6 + rad(0.5) * stroke * p.effort;
  }

  private shouldStand(
    strain: number, surge: number, gradient: number, steeper: number, dt: number,
  ): boolean {
    this.sinceChange += dt;
    const torque = (strain * USUAL_CRANK_SPEED) / Math.max(this.crankSpeed, 2);
    this.torque += (torque - this.torque) * ease(dt, 0.8);
    const jump = clamp(surge * 0.7, 0, 0.8);
    const urge =
      this.torque + 0.35 * clamp((gradient - 0.02) / 0.05, 0, 1) + 0.35 * clamp(steeper / 0.035, 0, 1) + jump;
    const cadence = (this.crankSpeed / TURN) * 60;
    const jumping = jump > 0.45 && strain > 1.5;
    const quickest = jumping ? JUMP_CADENCE : STAND_CADENCE.max;
    if (this.wantsUp) {
      // Never stand on still cranks.
      if (cadence < STAND_CADENCE.min || cadence > JUMP_CADENCE + 5) {
        this.toggle();
        return false;
      }
      const spinning = cadence > quickest + 4;
      const enough = urge < SIT_URGE || spinning;
      this.pressing = enough ? this.pressing + dt : 0;
      const done = this.sinceChange > this.standFor || this.pressing > SIT_AFTER_S;
      if (done && this.sinceChange > MIN_STAND_S) this.toggle();
      return this.wantsUp;
    }
    if (this.sinceChange < REST_BETWEEN_S) return false;
    const turning = cadence > STAND_CADENCE.min && cadence < quickest;
    this.pressing = turning && urge > STAND_URGE ? this.pressing + dt : 0;
    if (this.pressing > STAND_AFTER_S) {
      const { easy, hard } = MAX_STAND_S;
      this.standFor = easy + (hard - easy) * clamp((urge - STAND_URGE) / 0.9, 0, 1);
      this.toggle();
    } else if (
      this.sinceChange > this.changeAfter && turning && gradient > 0.012 && strain > 0.35
    ) {
      this.standFor = CHANGE_STAND_S;
      const { min, max } = CHANGE_AFTER_S;
      this.changeAfter = min + (max - min) * (0.5 + 0.5 * Math.sin(this.clock));
      this.toggle();
    }
    return this.wantsUp;
  }

  private toggle(): void {
    this.wantsUp = !this.wantsUp;
    this.pressing = 0;
    this.sinceChange = 0;
  }
}
