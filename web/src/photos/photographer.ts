import { STAND_IN_ROUTE_ID } from '../net/freeRideWorld';
import type { RouteLoaded, ScreenshotMoment, ServerMessage } from '../net/protocol';
import type { TelemetrySource } from '../net/source';
import { describeFinish, describeMoment, type Caption } from './caption';
import type { Negative, Print } from './develop.worker';
import { PhotoMoments } from './moments';

/** A picture not taken by then (a hidden tab draws no frames) shows something else. */
const MISSED_AFTER_MS = 1500;
/** Never sent. It has words and figures to get the font and text drawing going. */
const REHEARSAL: Caption = { title: 'FreeWheel', figures: [['0', 'km']] };

interface Shot {
  rideId: string;
  moment: ScreenshotMoment;
  caption: Caption;
}

/**
 * Takes a few pictures of the ride and hands them to the bridge, which keeps
 * them next to the ride's file. Works by itself, and never holds up a frame:
 * the frame loop only copies the canvas, everything else happens in a worker.
 */
export class Photographer {
  private readonly moments = new PhotoMoments();
  private route: RouteLoaded | null = null;
  private next: { shot: Shot; at: number } | null = null;
  private readonly developing = new Map<number, Shot>();
  private count = 0;
  private worker: Worker | null = null;
  private broken = false;
  private rehearsed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly source: TelemetrySource,
  ) {
    source.onMessage((message) => this.onMessage(message));
  }

  /** Whether `afterFrame` will take a picture of the ride. */
  get isDue(): boolean {
    return this.next !== null;
  }

  /**
   * Call right after drawing, in the same animation frame. Once the browser
   * has shown the frame, the canvas is empty, with WebGPU as with WebGL.
   */
  afterFrame(): void {
    if (!this.rehearsed) {
      // The first picture can stall the GPU for a second: better now, while
      // everything is loading, than ten seconds into the ride.
      this.rehearsed = true;
      this.expose(null);
    }
    if (this.next === null) return;
    const { shot, at } = this.next;
    this.next = null;
    if (performance.now() - at > MISSED_AFTER_MS || this.broken) return;
    this.expose(shot);
  }

  private expose(shot: Shot | null): void {
    // Copies on the GPU. The size stays: scaling here could happen on the CPU.
    createImageBitmap(this.canvas)
      .then((bitmap) => this.develop(shot, bitmap))
      .catch((error: unknown) => this.giveUp(error));
  }

  private onMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'route.loaded':
        this.route = message.data.id === STAND_IN_ROUTE_ID ? null : message.data;
        return this.moments.setRoute(this.route);
      case 'telemetry.state': {
        const t = message.data;
        const moment = this.moments.observe(t);
        if (moment === null || t.ride_id === null) return;
        const caption = describeMoment(moment, t, {
          place: this.route?.name ?? null,
          elevation: this.route && elevationAt(this.route, t.route_position_m),
        });
        return this.plan({ rideId: t.ride_id, moment, caption });
      }
      case 'session.summary': {
        // The rider is still where the ride ended.
        const { ride_id } = message.data;
        if (ride_id === null) {
          this.next = null;
          return;
        }
        const caption = describeFinish(message.data, this.route?.name ?? null);
        return this.plan({ rideId: ride_id, moment: 'finish', caption });
      }
    }
  }

  private plan(shot: Shot): void {
    this.next = { shot, at: performance.now() };
  }

  private develop(shot: Shot | null, bitmap: ImageBitmap): void {
    if (this.worker === null) {
      this.worker = new Worker(new URL('./develop.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }: MessageEvent<Print>) => this.deliver(data);
      this.worker.onerror = (event) => this.giveUp(event.message);
    }
    const id = this.count++;
    if (shot) this.developing.set(id, shot);
    const negative: Negative = { id, bitmap, caption: shot?.caption ?? REHEARSAL };
    this.worker.postMessage(negative, [bitmap]);
  }

  private deliver({ id, image }: Print): void {
    const shot = this.developing.get(id);
    this.developing.delete(id);
    if (!shot || image === null) return;
    this.source.send({
      type: 'rides.add_screenshot',
      data: { ride_id: shot.rideId, moment: shot.moment, image },
    });
  }

  /** A browser that can't do this can still ride. */
  private giveUp(error: unknown): void {
    if (!this.broken) console.warn('[photos] no pictures of this ride:', error);
    this.broken = true;
  }
}

function elevationAt({ points }: RouteLoaded, position: number | null): number | null {
  if (position === null) return null;
  return (points.find((point) => point.distance_m >= position) ?? points.at(-1)!).elevation_m;
}
