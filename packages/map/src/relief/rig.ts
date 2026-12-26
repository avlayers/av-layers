/** The camera of the 3D view and its movements: around a point, on launch, or behind a flight. */
import type { Pos } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import type { View } from '../camera.ts';
import { Animation, linear } from './animation.ts';
import {
  between,
  flatOrbit,
  gazeTurned,
  gazeZoomed,
  orbitOf,
  over,
  panned,
  pathOf,
  poseOf,
  steered,
  TURN,
  turned,
  yawTowards,
  zoomed,
  type Chase,
  type Gaze,
  type Orbit,
  type Pose
} from './camera.ts';
import type { Vec3 } from './gl.ts';
import type { ReliefScene, Subject } from './scene.ts';
import type { World } from './world.ts';

interface RigHost {
  /** The view of the flat map, where the 3D view starts and ends. */
  flat(): View;
  size(): { readonly h: number };
  isStill(): boolean;
  isOnPage(): boolean;
  draw(): void;
  /** Sets the opacity of the picture over the flat map. */
  fade(opacity: number): void;
}
/** A double tap reduces the distance by this factor, down to `min` km. Two fingers can go closer. */
const CLOSER = { by: 0.55, min: 3.5 };
/** The picture is opaque after this part of a tilt. */
const FADE = 1 / 14;

export class Rig {
  private readonly host: RigHost;
  private readonly animation: Animation;
  private orbit: Orbit = { yaw: -0.5, pitch: 0.55, d: 13, x: 0, y: 1.4, z: 0 };
  private gaze: Gaze = { yaw: 0, pitch: 0.12, zoom: 1 };
  private chase: Chase | null = null;
  /** Called at the end of a flight, however it ends. */
  private afterFlight = (): void => {};
  private isOnLaunch = false;

  constructor(host: RigHost) {
    this.host = host;
    this.animation = new Animation(host);
  }
  /** Direction of the view, radians. */
  get yaw(): number {
    if (this.chase) return -this.chase.heading;
    return this.isOnLaunch ? this.gaze.yaw : this.orbit.yaw;
  }
  /** The position of the flight that is followed. */
  get flightPosition(): Vec3 | null {
    return this.chase?.at ?? null;
  }
  /** The camera for a frame. `launch` is the launch it is on. */
  poseIn(world: World, launch: ReliefScene['launchView']): Pose {
    this.isOnLaunch = launch !== null;
    return poseOf(world, this.orbit, this.gaze, launch, this.chase);
  }
  /** The place it looks at from outside. */
  middleIn(world: World): Pos {
    const [x, y] = world.fromPoint([this.orbit.x, 0, this.orbit.z]);
    return [x, y];
  }
  /** Ends every movement. */
  stop(): void {
    this.animation.stop();
    this.host.fade(1);
    if (!this.chase) return;
    this.chase = null;
    this.afterFlight();
  }

  /* ---- by hand: on launch the view turns, outside the camera moves ---- */
  turn(dx: number, dy: number): void {
    if (this.isOnLaunch) this.gaze = gazeTurned(this.gaze, dx, dy);
    else this.orbit = turned(this.orbit, dx, dy);
  }
  zoom(by: number): void {
    if (this.isOnLaunch) this.gaze = gazeZoomed(this.gaze, by);
    else this.orbit = zoomed(this.orbit, by);
  }
  pan(world: World, dx: number, dy: number): void {
    if (!this.isOnLaunch) this.orbit = panned(world, this.orbit, dx, dy, this.host.size().h);
  }

  /* ---- animated ---- */
  /** Closer to a place, or as near to it as the ground of the picture allows. */
  closer(world: World, at: Pos): void {
    const { orbit } = this;
    const [x, , z] = world.toPoint(...at, 0);
    const goal = { ...over(world, orbit, x, z), d: Math.min(orbit.d, Math.max(CLOSER.min, orbit.d * CLOSER.by)) };
    this.fly(orbit, goal, durations.closer);
  }
  north(): void {
    const from = this.yaw;
    const to = TURN * Math.round(from / TURN);
    const { isOnLaunch } = this;
    this.animation.start(durations.north, share => {
      const yaw = mix(from, to, share);
      if (isOnLaunch) this.gaze = { ...this.gaze, yaw };
      else this.orbit = { ...this.orbit, yaw };
    });
  }
  /** Looks in a compass direction from launch. */
  face(degrees: number): void {
    this.gaze = { yaw: yawTowards(degrees, this.orbit.yaw), pitch: 0.16, zoom: 1 };
  }
  /** Moves to another subject. `old` is the world of the current position. */
  goTo(subject: Subject, world: World, old: World | null): void {
    const goal = orbitOf(subject, world, this.orbit);
    if (!old || this.host.isStill()) {
      this.orbit = goal;
      return;
    }
    const [x, , z] = world.toPoint(...this.middleIn(old), 0);
    this.fly({ ...this.orbit, x, z }, goal, durations.orbit);
  }
  /** Tilts from the flat map to the subject. */
  rise(subject: Subject, world: World): void {
    const goal = orbitOf(subject, world, this.orbit);
    this.tilt(this.flatIn(world), () => goal, 'up');
  }
  /** Tilts to the flat map, which can still move. Yaw and pitch stay for the next time. */
  sink(world: World, done: () => void): void {
    const { orbit } = this;
    this.tilt(
      orbit,
      () => this.flatIn(world),
      'down',
      () => {
        this.orbit = { ...this.orbit, yaw: orbit.yaw, pitch: orbit.pitch };
        done();
      }
    );
  }
  /**
   * Follows a line of positions and heights for `ms`, `back` km behind. `step` gets the place in the list of points, `done` is always called.
   */
  follow(path: readonly Vec3[], ms: number, back: number, step: (point: number) => void, done: () => void): void {
    this.stop();
    if (path.length < 3 || this.host.isStill()) {
      done();
      return;
    }
    const along = pathOf(path);
    const start = along(0);
    this.chase = { at: start.at, heading: start.course, distance: back };
    this.afterFlight = done;
    this.animation.start(
      ms,
      share => {
        if (!this.chase) return;
        const { at, course, point } = along(share);
        this.chase = { at, heading: steered(this.chase.heading, course), distance: back };
        step(point);
      },
      () => this.stop(),
      linear
    );
  }
  private fly(from: Orbit, to: Orbit, ms: number): void {
    this.orbit = from;
    this.animation.start(ms, share => {
      this.orbit = between(from, to, share);
    });
  }
  /** Between the flat map and the 3D view. The picture is transparent at the end of the flat map. */
  private tilt(from: Orbit, to: () => Orbit, way: 'up' | 'down', done?: () => void): void {
    this.orbit = from;
    this.animation.start(
      durations.tilt,
      share => {
        this.orbit = between(from, to(), share);
        this.host.fade(clamp((way === 'up' ? share : 1 - share) / FADE));
      },
      done
    );
  }
  private flatIn(world: World): Orbit {
    const { x, y, k } = this.host.flat();
    return flatOrbit(world, [x, y], k, this.host.size().h, this.orbit);
  }
}
