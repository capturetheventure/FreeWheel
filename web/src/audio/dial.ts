/** Changes smaller than this can't be heard, and aren't worth telling the audio thread. */
const WORTH_IT = 0.004;

/**
 * A value of the sound that follows the ride without ever jumping: it closes
 * most of the distance to the latest one in `tau` seconds.
 */
export class Dial {
  private value: number;

  constructor(
    private readonly param: AudioParam,
    private readonly tau: number,
  ) {
    this.value = param.value;
  }

  turn(value: number, at: number, tau = this.tau): void {
    if (value === this.value) return;
    const small = Math.abs(value - this.value) <= WORTH_IT * Math.abs(this.value);
    if (small && value !== 0) return;
    this.value = value;
    this.param.setTargetAtTime(value, at, tau);
  }
}
