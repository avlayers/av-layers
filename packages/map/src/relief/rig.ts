/** The camera of the 3D view and its movements: around a point, on launch, or behind a wing. */
import { distance, type Pos } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import type { View } from '../camera.ts';
import { Animation } from './animation.ts';
import {
  between,
  chased,
  flatOrbit,
  gazeTurned,
  gazeZoomed,
  orbitOf,
  over,
  panned,
  poseOf,
  TURN,
  turned,
  yawTowards,
  zoomed,
  type Gaze,
  type Orbit,
  type Pose,
  type PictureSize
} from './camera.ts';
import type { ReliefScene, Subject } from './scene.ts';
import type { World } from './world.ts';

interface RigHost {
  /** The view of the flat map, where the 3D view starts and ends. */
  flat(): View;
  size(): PictureSize;
  isStill(): boolean;
  isOnPage(): boolean;
  draw(): void;
  /** Sets the opacity of the picture over the flat map. */
  fade(opacity: number): void;
}
/** A double tap reduces the distance by this factor, down to `min` km. Two fingers can go closer. */
const CLOSER = { by: 0.55, min: 3.5 };
/** Two places this close together are the same, m. */
const SAME_M = 50;
/** The picture is opaque after this part of a tilt. */
const FADE = 1 / 14;

/** A camera, and the place that it looked at. */
interface Left {
  readonly orbit: Orbit;
  readonly at: Pos;
}

export class Rig {
  private readonly host: RigHost;
  private readonly animation: Animation;
  private orbit: Orbit = { yaw: -0.5, pitch: 0.55, d: 13, x: 0, y: 1.4, z: 0 };
  /** Where the last animation ends. */
  private end = this.orbit;
  private gaze: Gaze = { yaw: 0, pitch: 0.12, zoom: 1 };
  private isOnLaunch = false;
  /** The place that it looked at first. */
  private first: Pos | null = null;
  /** The subject by its id, and the camera at the ones before it. */
  private subject = '';
  private readonly left = new Map<string, Left>();

  constructor(host: RigHost) {
    this.host = host;
    this.animation = new Animation(host);
  }
  get isFlying(): boolean {
    return this.animation.isRunning;
  }
  /** Direction of the view, radians. */
  get yaw(): number {
    return this.isOnLaunch ? this.gaze.yaw : this.orbit.yaw;
  }
  /** The camera for a frame, `dt` seconds after the last one. Behind a wing it stays there when the flight ends. */
  poseIn(world: World, { launchView, chase }: Pick<ReliefScene, 'launchView' | 'chase'>, dt: number): Pose {
    this.isOnLaunch = launchView !== null;
    if (chase && !this.animation.isRunning) this.orbit = chased(chase, world, this.orbit, dt);
    return poseOf(world, this.orbit, this.gaze, launchView);
  }
  /** The place it looks at from outside. */
  middleIn(world: World, orbit = this.orbit): Pos {
    const [x, y] = world.fromPoint([orbit.x, 0, orbit.z]);
    return [x, y];
  }
  /** Whether it looks at the place where it began, from any side. */
  isAtStart(world: World): boolean {
    return this.first !== null && distance(this.first, this.middleIn(world)) < SAME_M;
  }
  /** Ends every movement. */
  stop(): void {
    this.animation.stop();
    this.host.fade(1);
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
    this.start(isOnLaunch ? this.orbit : { ...this.orbit, yaw: to }, durations.north, share => {
      const yaw = mix(from, to, share);
      if (isOnLaunch) this.gaze = { ...this.gaze, yaw };
      else this.orbit = { ...this.orbit, yaw };
    });
  }
  /** Looks in a compass direction from launch. */
  face(degrees: number): void {
    this.gaze = { yaw: yawTowards(degrees, this.orbit.yaw), pitch: 0.16, zoom: 1 };
  }
  private around(subject: Subject, world: World): Orbit {
    return orbitOf(subject, world, this.orbit, this.host.size());
  }
  /** The camera for a subject: as it was left, or a new one, also if it is aimed at the same one again. */
  private goalAt(subject: Subject, world: World): Orbit {
    const before = subject.id === this.subject ? undefined : this.left.get(subject.id);
    if (!before) return this.around(subject, world);
    const [x, , z] = world.toPoint(...before.at, 0);
    return over(world, before.orbit, x, z);
  }
  /** Moves to another subject, or back to one. `old` is the world of the current position. */
  goTo(subject: Subject, world: World, old: World | null): void {
    const orbit = this.animation.isRunning ? this.end : this.orbit;
    if (old) this.left.set(this.subject, { orbit, at: this.middleIn(old, orbit) });
    const goal = this.goalAt(subject, world);
    if (!old) this.first = this.middleIn(world, goal);
    this.subject = subject.id;
    if (!old || this.host.isStill()) {
      this.orbit = goal;
      return;
    }
    const [x, , z] = world.toPoint(...this.middleIn(old), 0);
    this.fly({ ...this.orbit, x, z }, goal, durations.orbit);
  }
  /** Tilts from the flat map to the subject. */
  rise(subject: Subject, world: World): void {
    this.subject = subject.id;
    this.left.clear();
    const goal = this.around(subject, world);
    this.first = this.middleIn(world, goal);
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
  private start(end: Orbit, ms: number, step: (share: number) => void, done?: () => void): void {
    this.end = end;
    this.animation.start(ms, step, done);
  }
  private fly(from: Orbit, to: Orbit, ms: number): void {
    this.orbit = from;
    this.start(to, ms, share => {
      this.orbit = between(from, to, share);
    });
  }
  /** Between the flat map and the 3D view. The picture is transparent at the end of the flat map. */
  private tilt(from: Orbit, to: () => Orbit, way: 'up' | 'down', done?: () => void): void {
    this.orbit = from;
    this.start(
      to(),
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
