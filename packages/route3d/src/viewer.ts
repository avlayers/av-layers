/** Master framework-agnostic 3D Route Explorer & Fly-Along Viewer (`@av/route3d`). */
import { EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import * as THREE from 'three';
import {
  EffectComposer,
  EffectPass,
  NormalPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode
} from 'postprocessing';
import {
  AerialPerspectiveEffect,
  PrecomputedTexturesGenerator,
  getMoonDirectionECEF,
  getSunDirectionECEF
} from '@takram/three-atmosphere';
import {
  CloudLayer,
  CloudShape,
  CloudShapeDetail,
  CloudsEffect,
  Turbulence,
  type CloudsQualityPreset
} from '@takram/three-clouds';
import {
  Ellipsoid,
  Geodetic,
  STBN_TEXTURE_DEPTH,
  STBN_TEXTURE_HEIGHT,
  STBN_TEXTURE_WIDTH
} from '@takram/three-geospatial';
import {
  defaultQuality,
  dataKey,
  type Route3DCallbacks,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DData,
  type Route3DJumpTarget,
  type Route3DLandmark,
  type Route3DQuality,
  type Route3DSample,
  type Route3DTelemetry,
  type Route3DViewState
} from './contract.ts';
import {
  buildAirspaceGroup,
  buildFlightRibbonGroup,
  buildGlideRibbonGroup,
  buildGliderMesh,
  buildLiftEnvelopeGroup,
  buildLightningMesh,
  buildNearbyPeakCircles,
  buildPointColumnVisual,
  buildRouteWindArrows,
  buildTurnpointGroup,
  buildWindSilkSystem,
  TERRAIN_EXAG,
  type LiftEnvelopeVisual,
  type PointColumnVisual,
  type WindArrowsVisual,
  type WindSilkSystem
} from './objects.ts';
import { buildStormMark, disposeSharedLiftCaches, STORM_AGL_M } from './lift-visuals.ts';
import { COVER_WAIT_MS, QuadtreeTerrain } from './quadtree-terrain.ts';
import { fogOf, SpatialWeatherMapper } from './spatial-weather.ts';
import {
  buildFlightTrack,
  elapsedForMetres,
  hasLightning,
  interpolateSample,
  interpolateTrackByTime,
  playEndS,
  reaches,
  speedsAt,
  isWet,
  sampleWindAtAltitude,
  type BuiltTrack,
  glideRatioOf
} from './track.ts';

const RAD = THREE.MathUtils.DEG2RAD;
/** Distance outside a cloud layer over which it returns to full density, m. */
const CLOUD_CLEAR_M = 250;
/** The camera's least height above the ground, m; a drag out of the Launch view keeps that view's own. */
const GROUND_CLEAR_M = 150;
const STAND_CLEAR_M = 42;
/** Shares of the way from the camera to its target where a ridge may hide the target. */
const SIGHT_STEPS = [0.06, 0.2, 0.4, 0.6, 0.8] as const;
/** Distances at which the Launch view looks for a hill in its way, m, and the slope from which one is. */
const OUTLOOK_M = [150, 400, 1000] as const;
const OUTLOOK_RISE = 0.3;
/** Share of a cloud that stays drawn around a pilot standing in it. */
const IN_CLOUD_SHARE = 0.3;
/** The camera stays above the cloud until the ground under it is this far below the base, m. */
const OVER_CLOUD_HOLD_M = 400;
/** Sine of the lowest sun the scene is lit with, 8° up. The atmosphere tables band the haze under a lower one. */
const DUSK_SIN = Math.sin(8 * RAD);
/** Viewers alive; the last to close frees the shared lift geometry. */
let viewers = 0;
/** Overlays rebuild for content changes; layer toggles only show or hide them. */
const ALL_LAYERS = { clouds: true, rain: true, wind: true, airspace: true, ribbon: true, labels: true, lift: true } as const;
/** How long wind silk and rain keep moving after the last change, ms. */
const AMBIENT_MS = 8_000;
/** Height of a label over ground without a forecast top, m. */
const LABEL_AGL_M = 220;
/** A point's wind does not draw over ground this far below it, m. */
const VALLEY_BELOW_M = 300;
/** Least distance between storm marks along a route, m. */
const STORM_MARK_STEP_M = 6_000;

/** Deterministic 0..1 from two integers, so rain does not move between rebuilds. */
const hash01 = (a: number, b: number): number => ((Math.imul(a * 374_761_393 + b * 668_265_263, 1_274_126_177) >>> 0) % 10_000) / 10_000;
const windFromDeg = (u: number, v: number): number => (Math.atan2(-u, -v) / RAD + 360) % 360;

interface LabelAnchor {
  readonly id: string;
  readonly title: string;
  readonly sub: string;
  readonly kind: 'start' | 'tp' | 'goal' | 'peak' | 'launch' | 'town';
  readonly metres: number | null;
  readonly landmark: Route3DLandmark | null;
  readonly pos: THREE.Vector3;
  /** `[lat, lon]` of a label that keeps its height over the loaded ground. */
  onGround: readonly [number, number] | null;
  readonly priority: number;
  el: HTMLButtonElement | null;
  shown: boolean;
  changedAt: number;
  /** Last written opacity and half-pixel position, to skip unchanged style writes. */
  lastOp: string;
  lastX: number;
  lastY: number;
}

function shortestAngleDiff(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

function createLocalStbnTexture(): THREE.Data3DTexture {
  const w = STBN_TEXTURE_WIDTH;
  const h = STBN_TEXTURE_HEIGHT;
  const d = STBN_TEXTURE_DEPTH;
  const data = new Uint8Array(w * h * d);
  for (let z = 0; z < d; z++) {
    const ox = (z * 5.588238) % w;
    const oy = (z * 7.213475) % h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = (52.9829189 * (((x + ox) * 0.06711056 + (y + oy) * 0.00583715) % 1)) % 1;
        data[(z * h + y) * w + x] = Math.max(0, Math.min(255, Math.floor(v * 256)));
      }
    }
  }
  const tex = new THREE.Data3DTexture(data, w, h, d);
  tex.type = THREE.UnsignedByteType;
  tex.format = THREE.RedFormat;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.wrapR = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}


function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!(obj instanceof THREE.Sprite) && mesh.geometry && !mesh.geometry.userData['shared']) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) if (!m.userData['shared']) m.dispose();
    } else if (mat && !mat.userData['shared']) {
      mat.dispose();
    }
  });
}

function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches ?? false);
}

const DAY_SKY = new THREE.Color('#8fb4d8');
const DUSK_SKY = new THREE.Color('#6d6a78');
const CLOUD_SKY = new THREE.Color('#9a9fa8');
/** The software renderer draws every pixel on the CPU, so the plain view takes one per CSS pixel. */
const pixelRatioOf = (quality: Route3DQuality): number =>
  Math.min(quality === 'off' ? 1 : isCoarsePointer() ? 1.5 : 2, window.devicePixelRatio || 1);

export function createRoute3DViewer(
  container: HTMLElement,
  callbacks: Route3DCallbacks = {}
): Route3DController {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      depth: true
    });
  } catch {
    callbacks.onError?.('3D not supported on this device');
    return {
      works3d: false,
      updateData() {},
      setState() {},
      jumpTo() {},
      focusPilot() {},
      resetNorth() {},
      zoomBy() {},
      stepCamera() {},
      resize() {},
      dispose() {}
    };
  }

  viewers++;
  const initW = Math.max(1, container.clientWidth);
  const initH = Math.max(1, container.clientHeight);
  /** Viewport size, read on resize so label placement reads no layout per frame. */
  let vw = initW;
  let vh = initH;
  const initQuality = defaultQuality();
  renderer.setPixelRatio(pixelRatioOf(initQuality));
  renderer.setSize(initW, initH);
  renderer.toneMapping = THREE.NoToneMapping;
  // Paired with the aerial perspective's albedo scale of 0.62.
  renderer.toneMappingExposure = 6.8;
  renderer.domElement.className = 'route3d-canvas';
  // Hidden until the first whole picture: the frames before it only warm the shaders up.
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;visibility:hidden;';
  container.prepend(renderer.domElement);

  const labelLayer = document.createElement('div');
  labelLayer.className = 'route3d-labels';
  labelLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:2;';
  container.appendChild(labelLayer);

  // Terrain only: anything else here would cast shadows and take the atmosphere's haze.
  const scene = new THREE.Scene();
  // Drawn after tone mapping, so the apps' colours stay exact.
  const overlayScene = new THREE.Scene();
  const depthOnlyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
  const camera = new THREE.PerspectiveCamera(52, initW / initH, 12, 290_000);
  camera.userData['viewportPx'] = initH;
  /** Viewport height over 2·tan(fov/2), CSS px: a length L at distance D spans L/D times this on screen. */
  const pxPerRadian = () => container.clientHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));

  const terrainRoot = new THREE.Group();
  const overlayRoot = new THREE.Group();
  const glider = buildGliderMesh();
  glider.visible = false;
  scene.add(terrainRoot);
  overlayScene.add(overlayRoot, glider);

  // Crisp white dual wingtip contrails in overlayScene
  const makeTrail = () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(42 * 3), 3));
    const line = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.62, depthWrite: false })
    );
    line.frustumCulled = false;
    line.visible = false;
    overlayScene.add(line);
    return line;
  };
  const tipLeft = makeTrail();
  const tipRight = makeTrail();

  const { mesh: lightningMesh, mat: lightningMat } = buildLightningMesh();
  overlayScene.add(lightningMesh);

  // 1. Precomputed Eric Bruneton Atmospheric Scattering LUTs
  const precomputeGen = new PrecomputedTexturesGenerator(renderer);
  const atmoTextures = precomputeGen.textures;

  // 2. Spatial 4D Weather + Volumetric Clouds + Crepuscular God-Rays (high-res raymarch + soft alpine shadows!)
  const spatialWeather = new SpatialWeatherMapper();
  const stbn = createLocalStbnTexture();
  const clouds = new CloudsEffect(camera, { resolutionScale: initQuality === 'low' ? 0.62 : 0.84 });
  if (initQuality !== 'off') clouds.qualityPreset = initQuality as CloudsQualityPreset;
  clouds.temporalUpscale = true;
  clouds.haze = true;
  clouds.lightShafts = initQuality !== 'low';
  clouds.skyLightScale = 1.55;
  clouds.groundBounceScale = 1.4;
  clouds.clouds.accurateSunSkyLight = true;
  clouds.clouds.multiScatteringOctaves = 8;
  clouds.clouds.minStepSize = 36;
  clouds.clouds.maxStepSize = 360;
  clouds.clouds.maxIterationCount = initQuality === 'low' ? 160 : 260;
  clouds.shadow.cascadeCount = initQuality === 'low' ? 1 : 2;
  clouds.shadow.mapSize.set(512, 512);
  clouds.shadow.maxFar = 72_000;
  // Ground under fair-weather cumulus keeps 35–48% of its brightness.
  clouds.shadow.minTransmittance = 0.24;
  clouds.shadow.opticalDepthTailScale = 0.18;
  clouds.shadow.maxIterationCount = 24;
  clouds.coverage = 0.5;
  clouds.localWeatherRepeat.setScalar(spatialWeather.repeat);
  clouds.localWeatherTexture = spatialWeather.texture;
  const cloudShape = new CloudShape();
  const cloudShapeDetail = new CloudShapeDetail();
  const cloudTurbulence = new Turbulence();
  clouds.shapeTexture = cloudShape;
  clouds.shapeDetailTexture = cloudShapeDetail;
  clouds.turbulenceTexture = cloudTurbulence;
  clouds.stbnTexture = stbn;
  Object.assign(clouds, atmoTextures);

  // Every layer's coverageFilterWidth stays below 1 - clouds.coverage (0.5), or cloud shows at 0% cover.
  clouds.cloudLayers.set([
    new CloudLayer({
      channel: 'r',
      altitude: 1800,
      height: 1250,
      densityScale: 0.14,
      shapeAmount: 0.85,
      shapeDetailAmount: 0.88,
      coverageFilterWidth: 0.46,
      shadow: true
    }),
    new CloudLayer({
      channel: 'g',
      altitude: 3400,
      height: 850,
      densityScale: 0.07,
      shapeAmount: 0.84,
      shapeDetailAmount: 0.62,
      coverageFilterWidth: 0.46,
      shadow: false
    }),
    new CloudLayer({
      channel: 'b',
      altitude: 8400,
      height: 320,
      densityScale: 0.0012,
      shapeAmount: 0.84,
      shapeDetailAmount: 0,
      coverageFilterWidth: 0.46,
      shadow: false
    }),
    new CloudLayer({
      channel: 'a',
      altitude: 400,
      height: 360,
      densityScale: 0.0,
      shapeAmount: 0.24,
      shapeDetailAmount: 0,
      shapeAlteringBias: 0.5,
      coverageFilterWidth: 0.46,
      shadow: false
    })
  ]);

  // Dithering keeps the sky from banding.
  const normalPass = new NormalPass(scene, camera);

  const aerial = new AerialPerspectiveEffect(camera, {
    normalBuffer: normalPass.texture,
    sky: true,
    sun: true,
    moon: true,
    sunLight: true,
    skyLight: true,
    transmittance: true,
    inscatter: true,
    albedoScale: 0.62
  });
  aerial.stbnTexture = stbn;
  Object.assign(aerial, atmoTextures);

  const syncCloudBuffers = () => {
    aerial.overlay = clouds.atmosphereOverlay;
    aerial.shadow = clouds.atmosphereShadow;
    aerial.shadowLength = clouds.atmosphereShadowLength;
  };
  clouds.events.addEventListener('change', syncCloudBuffers);
  syncCloudBuffers();

  const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.AGX });
  const effectPass = new EffectPass(camera, clouds, aerial, toneMapping);
  effectPass.dithering = true;
  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(normalPass);
  composer.addPass(effectPass);

  // Engine runtime state
  let data: Route3DData | null = null;
  let track: BuiltTrack | null = null;
  let isPointMode = false;
  let terrain: QuadtreeTerrain | null = null;
  let drawn = false;
  /** Frames drawn behind the page's cover, so shaders compile while the ground loads: one without ground, one with. */
  let warmed = 0;
  let terrainKey = '';
  let overlayKey = '';
  /** Counts height-tile arrivals so the wingtip trails re-drape only when the ground changed. */
  let demEpoch = 0;
  let trailAt = Number.NaN;
  let trailScale = Number.NaN;
  let trailEpoch = -1;
  let ribbonGroup: THREE.Group | null = null;
  let liftEnvelopeVisual: LiftEnvelopeVisual | null = null;
  let nearbyCirclesVisual: LiftEnvelopeVisual | null = null;
  let windArrowsVisual: WindArrowsVisual | null = null;
  let pointColumn: PointColumnVisual | null = null;
  let airspaceGroup: THREE.Group | null = null;
  /** The terrain's `heightEpoch` the airspace was built on. */
  let airspaceEpoch = 0;
  let turnpointGroup: THREE.Group | null = null;
  let windSilk: WindSilkSystem | null = null;
  let routeLocalSamples: Array<{ readonly x: number; readonly z: number; readonly sample: Route3DSample }> = [];
  let rainLines: THREE.LineSegments | null = null;
  /** Route stations with a forecast thunderstorm. */
  let storms: readonly Route3DSample[] = [];
  let rainAnchors: Array<{ metres: number; x: number; z: number; groundY: number; phase: number }> = [];
  let labelAnchors: LabelAnchor[] = [];
  /** A place's own label, over its top of lift. */
  let placeLabel: LabelAnchor | null = null;

  let originLat = 0;
  let originLon = 0;
  let mPerDegLon = 79_000;
  let activeRouteKey = '';

  const viewState: {
    metres: number;
    elapsedS: number;
    playing: boolean;
    speedX: number;
    cameraMode: Route3DCameraMode;
    quality: Route3DQuality;
    reducedMotion: boolean;
    padding: { top: number; right: number; bottom: number; left: number };
  } = {
    metres: 0,
    elapsedS: 0,
    playing: false,
    speedX: 32,
    cameraMode: 'overview',
    quality: initQuality,
    reducedMotion: false,
    padding: { top: 64, right: 24, bottom: 88, left: 24 }
  };

  let camYawDeg = 20;
  let camPitchDeg = 28;
  let camDistM = 14_000;
  const camTarget = new THREE.Vector3(0, 1400, 0);
  let camInit = false;
  let focusOverride: { readonly target: THREE.Vector3; readonly distM: number; readonly pitchDeg: number; readonly yawDeg?: number } | null = null;

  let lightningIntensity = 0;
  let nextLightningS = 2.0;
  let lastWxRefreshT = -Infinity;
  let lastSunMs = -Infinity;
  let lastQuadNow = 0;
  let lastCallbackSyncNow = 0;
  let lastTelemetryNow = 0;
  let lastCamEmitNow = 0;
  let disposed = false;
  let contextLost = false;
  const openedAt = performance.now();
  let hadGround: boolean | null = null;
  let precomputeReady = false;
  let dirtyFrames = 30;
  let demSyncTimer: ReturnType<typeof setTimeout> | null = null;

  const toLocalInto = (lat: number, lon: number, altM: number, out: THREE.Vector3): THREE.Vector3 =>
    out.set((lon - originLon) * mPerDegLon, altM * TERRAIN_EXAG, (originLat - lat) * EQUATOR_M_PER_DEGREE);

  const toLocal = (lat: number, lon: number, altM: number) =>
    toLocalInto(lat, lon, altM, new THREE.Vector3());

  const localToLatLon = (x: number, z: number): readonly [number, number] => [
    originLat - z / EQUATOR_M_PER_DEGREE,
    originLon + x / mPerDegLon
  ];

  /** Wind silk and rain animate until this time, epoch ms of `performance.now()`, then the view rests. */
  let ambientUntil = performance.now() + AMBIENT_MS;
  let lastAmbientNow = 0;
  /** Draws the next `frames` frames without waking the wind and rain. */
  const drawAtLeast = (frames: number) => {
    dirtyFrames = Math.max(dirtyFrames, frames);
  };
  const markDirty = (frames = 24) => {
    drawAtLeast(frames);
    ambientUntil = performance.now() + AMBIENT_MS;
  };
  let lastTelemetryKey = '';
  /** The clock at `metres`; none past the place where headwind stops the wing. */
  const clockAt = (metres: number, timeMs: number): number | null => (reaches(metres, data?.reachM) && !(data?.untimed && metres > 1) ? timeMs : null);
  /** Tells the host only what changed, so a resting view never redraws the app. */
  const tell = (t: Route3DTelemetry) => {
    const key = `${t.timeMs}|${Math.round(t.metres)}|${Math.round(t.altM)}|${Math.round(t.groundM)}|${t.varioMps}|${t.groundSpeedMps}|${Math.round(t.headingDeg)}`;
    if (key === lastTelemetryKey) return;
    lastTelemetryKey = key;
    callbacks.onTelemetry?.(t);
  };

  /** Prepares the atmosphere once a quality needs it. The plain view stands in until then, or if it fails. */
  let isPreparing = false;
  let atmosphereFailed = false;
  /** Lost WebGL contexts so far; what was prepared in one is gone in the next. */
  let losses = 0;
  const prepareAtmosphere = () => {
    if (precomputeReady || isPreparing) return;
    isPreparing = true;
    atmosphereFailed = false;
    const preparedIn = losses;
    precomputeGen
      .update()
      .then(
        () => true,
        () => false
      )
      .then(isPrepared => {
        isPreparing = false;
        if (disposed || contextLost) return;
        if (preparedIn !== losses) {
          if (viewState.quality !== 'off') prepareAtmosphere();
          return;
        }
        precomputeReady = isPrepared;
        atmosphereFailed = !isPrepared;
        markDirty(45);
      });
  };
  if (initQuality !== 'off') prepareAtmosphere();

  const applyQuality = (q: Route3DQuality) => {
    viewState.quality = q;
    renderer.setPixelRatio(pixelRatioOf(q));
    composer.setSize(vw, vh);
    markDirty(20);
    if (q === 'off') return;
    prepareAtmosphere();
    clouds.qualityPreset = q as CloudsQualityPreset;
    clouds.temporalUpscale = true;
    clouds.lightShafts = q !== 'low';
    clouds.resolutionScale = q === 'high' ? 1.0 : q === 'medium' ? 0.84 : 0.62;
    clouds.clouds.maxIterationCount = q === 'high' ? 320 : q === 'medium' ? 260 : 160;
    clouds.shadow.cascadeCount = q === 'low' ? 1 : 2;
    clouds.shadow.minTransmittance = 0.24;
    clouds.shadow.opticalDepthTailScale = 0.18;
    clouds.shadow.maxIterationCount = 24;
    const sz = q === 'high' ? 1024 : 512;
    clouds.shadow.mapSize.set(sz, sz);
  };

  const emitCamera = (force = false) => {
    const now = performance.now();
    if (!force && now - lastCamEmitNow < 120) return;
    lastCamEmitNow = now;
    const [midLat, midLon] = localToLatLon(camTarget.x, camTarget.z);
    callbacks.onCameraChange?.({
      mode: viewState.cameraMode,
      northDeg: ((360 - camYawDeg) % 360 + 360) % 360,
      middleLat: midLat,
      middleLon: midLon
    });
  };

  /** The camera has arrived where its mode wants it, so the view may rest. */
  const isSettled = (target: THREE.Vector3, yawDeg: number, pitchDeg: number, distM: number): boolean =>
    camTarget.distanceTo(target) < 1 &&
    Math.abs(camDistM - distM) < 1 &&
    Math.abs(camPitchDeg - pitchDeg) < 0.02 &&
    Math.abs(shortestAngleDiff(camYawDeg, yawDeg)) < 0.02;

  const rebuildLabelsDom = () => {
    labelLayer.innerHTML = '';
    labelAnchors.sort((a, b) => b.priority - a.priority);
    for (const anchor of labelAnchors) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'r3d-pin';
      btn.dataset['kind'] = anchor.kind;
      btn.style.display = 'none';
      btn.setAttribute('aria-label', `${anchor.title} ${anchor.sub}`);
      const titleSpan = document.createElement('span');
      titleSpan.className = 'r3d-pin-title';
      titleSpan.textContent = anchor.title;
      const subSpan = document.createElement('span');
      subSpan.className = 'r3d-pin-sub';
      subSpan.textContent = anchor.sub;
      btn.append(titleSpan, subSpan);
      btn.addEventListener('pointerdown', e => e.stopPropagation());
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (anchor.metres !== null) {
          viewState.metres = anchor.metres;
          if (track) viewState.elapsedS = elapsedForMetres(track, anchor.metres);
          focusOverride = { target: anchor.pos.clone(), distM: 3200, pitchDeg: 18 };
          viewState.cameraMode = 'free';
          markDirty(35);
          callbacks.onAnchorClick?.(anchor.id, anchor.metres);
          callbacks.onMetresChange?.(anchor.metres, clockAt(anchor.metres, track ? interpolateTrackByTime(track, viewState.elapsedS).timeMs : data?.startMs ?? 0));
          emitCamera(true);
        } else if (anchor.landmark) {
          focusOverride = { target: anchor.pos.clone(), distM: 3400, pitchDeg: 20 };
          // Away from a route, a launch opens as the place in view, with the camera around it.
          viewState.cameraMode = anchor.landmark.kind === 'launch' && isPointMode ? 'overview' : 'free';
          markDirty(35);
          callbacks.onLandmarkClick?.(anchor.landmark);
          emitCamera(true);
        }
      });
      labelLayer.appendChild(btn);
      anchor.el = btn;
    }
  };

  /** Draws the airspace over the heights known so far. */
  const buildAirspace = () => {
    if (!data) return;
    if (airspaceGroup) {
      overlayRoot.remove(airspaceGroup);
      disposeObjectTree(airspaceGroup);
    }
    airspaceEpoch = terrain?.isCovered ? terrain.heightEpoch : -1;
    airspaceGroup = buildAirspaceGroup(data.airspace, toLocal, (lat, lon) => terrain?.sampleElevationM(lat, lon) ?? 500, data.theme.airspace);
    airspaceGroup.visible = data.layers.airspace && airspaceEpoch >= 0;
    overlayRoot.add(airspaceGroup);
  };

  const rebuildSceneForData = (next: Route3DData, geometryChanged: boolean) => {
    const theme = next.theme;
    const tps = next.turnpoints;
    isPointMode = next.mode === 'point' || tps.length === 1;
    if (tps.length === 0 || next.samples.length === 0) return;

    track = isPointMode
      ? null
      : buildFlightTrack(next.samples, next.totalMetres, next.launchDwellS ?? 0, next.way, next.airspeedMps, next.sinkMps);
    if (track) viewState.elapsedS = elapsedForMetres(track, viewState.metres);

    if (geometryChanged || !terrain) {
      const [heldLat, heldLon] = localToLatLon(camTarget.x, camTarget.z);
      const midTp = tps[Math.floor(tps.length / 2)]!;
      const avgLat = tps.reduce((s, p) => s + p.lat, 0) / tps.length;
      const avgLon = tps.reduce((s, p) => s + p.lon, 0) / tps.length;
      originLat = Number.isFinite(avgLat) ? avgLat : midTp.lat;
      originLon = Number.isFinite(avgLon) ? avgLon : midTp.lon;
      mPerDegLon = EQUATOR_M_PER_DEGREE * Math.max(0.2, Math.cos(originLat * RAD));

      const originEcef = new Geodetic(originLon * RAD, originLat * RAD, 0).toECEF();
      const enuFrame = Ellipsoid.WGS84.getEastNorthUpFrame(originEcef);
      const worldToEcef = enuFrame.clone().multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      clouds.worldToECEFMatrix.copy(worldToEcef);
      aerial.worldToECEFMatrix.copy(worldToEcef);

      spatialWeather.bindRoute(tps, originLat, originLon, worldToEcef, isPointMode ? 0 : next.totalMetres);
      clouds.localWeatherRepeat.setScalar(spatialWeather.repeat);
      clouds.localWeatherOffset.copy(spatialWeather.baseOffset);
      if (camInit) toLocalInto(heldLat, heldLon, camTarget.y / TERRAIN_EXAG, camTarget);
      camInit = false;
      eyeLift = null;
      isOverCloud = false;
      focusOverride = null;
    }
    // The ground rebuilds only when it moves or its tiles change: a new day, hour or glide keeps every loaded tile.
    const spanM = tps.length === 1 ? 32_000 : next.totalMetres;
    const groundKey = [originLat.toFixed(4), originLon.toFixed(4), Math.round(spanM / 1000), theme.heightTiles].join('|');
    const isNewImagery = !!theme.imagery && !!terrain?.imageryUrl && theme.imagery.url !== terrain.imageryUrl;
    if (groundKey !== terrainKey || !terrain || isNewImagery) {
      terrainKey = groundKey;
      terrain?.dispose();
      while (terrainRoot.children.length) terrainRoot.remove(terrainRoot.children[0]!);
      terrain = new QuadtreeTerrain({
        originLat,
        originLon,
        routeSpanM: spanM,
        isPlace: next.turnpoints.length === 1 && !next.glidePath && !next.groundOverlay,
        exaggeration: TERRAIN_EXAG,
        online: theme.online,
        useTopo: theme.basemap === 'topo',
        heightTiles: theme.heightTiles,
        imagery: theme.imagery,
        maxAnisotropy: viewState.quality === 'off' ? 1 : renderer.capabilities.getMaxAnisotropy(),
        splitPx: isCoarsePointer() ? 512 : 360,
        fallbackElevation: () => data?.theme.fallbackElevationAt ?? null,
        onChange: isNew => {
          if (!isNew) {
            lastQuadNow = 0;
            drawAtLeast(2);
            return;
          }
          if (!demSyncTimer && !disposed) {
            demSyncTimer = setTimeout(() => {
              demSyncTimer = null;
              demEpoch++;
              for (const a of labelAnchors) if (a.onGround) a.pos.y = (terrain!.sampleElevationM(...a.onGround) + LABEL_AGL_M) * TERRAIN_EXAG;
              // Airspace limits above ground follow the heights as they load.
              if (terrain!.isCovered && terrain!.heightEpoch !== airspaceEpoch) buildAirspace();
              windSilk?.markDemUpdated();
              markDirty(8);
            }, 320);
          }
          markDirty(12);
        }
      });
      terrainRoot.add(terrain.group);
    } else {
      terrain.setSource(theme.online, theme.imagery ?? null);
      terrain.setTopoMode(theme.basemap === 'topo');
    }
    terrain.setGroundOverlay(next.groundOverlay ?? null);

    if (isPointMode) {
      spatialWeather.paintUniform(interpolateSample(next.samples, viewState.metres));
      clouds.localWeatherRepeat.setScalar(spatialWeather.repeat);
    } else {
      spatialWeather.paint(next.samples, next.totalMetres);
    }
    lastWxRefreshT = -Infinity;
    lastSunMs = -Infinity;

    const nextOverlayKey = dataKey({
      ...next,
      // The day's samples hold every hour, so a new hour moves the playhead and leaves the overlays.
      ...(isPointMode ? { turnpoints: tps.map(tp => ({ ...tp, timeMs: 0, clockLabel: '' })), anchors: [] } : {}),
      layers: ALL_LAYERS,
      theme: { ...theme, basemap: 'topo' }
    });
    if (!geometryChanged && nextOverlayKey === overlayKey && overlayRoot.children.length > 0) {
      showLayers(next.layers);
      markDirty(20);
      return;
    }
    overlayKey = nextOverlayKey;
    trailAt = Number.NaN;

    // Clear previous overlays
    while (overlayRoot.children.length) {
      const ch = overlayRoot.children[0]!;
      overlayRoot.remove(ch);
      disposeObjectTree(ch);
    }
    pointColumn = null;
    ribbonGroup = null;
    liftEnvelopeVisual = null;
    nearbyCirclesVisual = null;
    windArrowsVisual = null;
    turnpointGroup = null;

    if (isPointMode) {
      const tp = tps[0]!;
      // A route without a forecast draws its ground and turnpoints alone.
      if (tps.length === 1) {
        pointColumn = buildPointColumnVisual(tp.lat, tp.lon, toLocal, next.format);
        overlayRoot.add(pointColumn.group);
      }
      if (next.landmarks.length > 0) {
        nearbyCirclesVisual = buildNearbyPeakCircles(next.landmarks, toLocal, next.format);
        overlayRoot.add(nearbyCirclesVisual.group);
      }
      if (next.glidePath && next.glidePath.length >= 2) {
        const glideGrp = buildGlideRibbonGroup(next.glidePath, toLocal, next.glideColor ?? theme.verdict.ok);
        overlayRoot.add(glideGrp);
      }
    } else if (track) {
      ribbonGroup = buildFlightRibbonGroup(track, toLocal, theme.verdict);
      ribbonGroup.visible = next.layers.ribbon;
      overlayRoot.add(ribbonGroup);

      liftEnvelopeVisual = buildLiftEnvelopeGroup(
        next.samples,
        track.thermals,
        tps,
        next.landmarks,
        next.totalMetres,
        toLocal,
        next.format
      );
      liftEnvelopeVisual.group.visible = next.layers.lift ?? true;
      overlayRoot.add(liftEnvelopeVisual.group);

      windArrowsVisual = buildRouteWindArrows(next.samples, tps, next.totalMetres, toLocal, next.format);
      windArrowsVisual.group.visible = next.layers.wind;
      overlayRoot.add(windArrowsVisual.group);

      turnpointGroup = buildTurnpointGroup(tps, next.samples, toLocal, theme.verdict);
      overlayRoot.add(turnpointGroup);
    }

    airspaceGroup = null;
    buildAirspace();

    // World-anchored terrain-following surface wind (speed-colored + sparse terrain speed readouts!)
    windSilk = buildWindSilkSystem(next.format);
    windSilk.group.visible = next.layers.wind;
    overlayRoot.add(windSilk.group);

    routeLocalSamples = [];
    if (!isPointMode && next.samples.length > 0) {
      const sampleCount = Math.min(24, next.samples.length);
      for (let i = 0; i < sampleCount; i++) {
        const idx = Math.min(next.samples.length - 1, Math.round((i / Math.max(1, sampleCount - 1)) * (next.samples.length - 1)));
        const rs = next.samples[idx]!;
        const p = toLocal(rs.lat, rs.lon, rs.groundM);
        routeLocalSamples.push({ x: p.x, z: p.z, sample: rs });
      }
    }

    storms = isPointMode ? [] : next.samples.filter(hasLightning);
    let markedM = -Infinity;
    for (const s of storms) {
      if (s.metres - markedM < STORM_MARK_STEP_M) continue;
      markedM = s.metres;
      const mark = buildStormMark();
      mark.position.copy(toLocal(s.lat, s.lon, s.groundM + STORM_AGL_M));
      overlayRoot.add(mark);
    }

    // Rain curtains at wet stations; point mode keeps one curtain and draws it only in wet hours.
    rainAnchors = [];
    const wet = next.samples.filter(isWet);
    for (const s of isPointMode ? wet.slice(0, 1) : wet) {
      for (let d = 0; d < 28; d++) {
        const k = Math.round(s.metres);
        const p = toLocal(s.lat + (hash01(k, d) - 0.5) * 0.04, s.lon + (hash01(d, k) - 0.5) * 0.05, s.groundM);
        rainAnchors.push({ metres: s.metres, x: p.x, z: p.z, groundY: p.y, phase: hash01(k + d, 7) });
      }
    }
    if (rainAnchors.length > 0) {
      const rg = new THREE.BufferGeometry();
      rg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(rainAnchors.length * 6), 3));
      rainLines = new THREE.LineSegments(
        rg,
        new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.6, depthWrite: false })
      );
      rainLines.frustumCulled = false;
      rainLines.visible = next.layers.rain;
      overlayRoot.add(rainLines);
    } else {
      rainLines = null;
    }

    // Build clickable 3D label anchors (Turnpoints + Peaks/Launches)
    const anchors: LabelAnchor[] = [];
    tps.forEach((tp, idx) => {
      const s = interpolateSample(next.samples, isPointMode ? viewState.metres : tp.metres);
      const topAlt = isPointMode ? tp.groundM + LABEL_AGL_M : Math.max(tp.groundM + 580, s.altM + 200);
      const isStart = idx === 0;
      const isGoal = !isPointMode && idx === tps.length - 1;
      anchors.push({
        id: tp.id,
        title: tp.name,
        sub: isPointMode ? tp.distLabel : isStart ? tp.clockLabel : `${tp.distLabel} · ${tp.clockLabel}`,
        kind: isStart ? 'start' : isGoal ? 'goal' : 'tp',
        metres: isPointMode ? null : tp.metres,
        landmark: isPointMode ? { id: tp.id, name: tp.name, sub: tp.distLabel, kind: 'launch', lat: tp.lat, lon: tp.lon, elevM: tp.groundM } : null,
        pos: toLocal(tp.lat, tp.lon, topAlt),
        onGround: isPointMode ? [tp.lat, tp.lon] : null,
        priority: 100 - idx,
        el: null,
        shown: false,
        changedAt: 0,
        lastOp: '',
        lastX: Number.NaN,
        lastY: Number.NaN
      });
    });
    placeLabel = isPointMode && tps.length === 1 ? anchors[0]! : null;
    for (const lm of next.landmarks) {
      anchors.push({
        id: lm.id,
        title: lm.name,
        sub: lm.sub,
        kind: lm.kind,
        metres: null,
        landmark: lm,
        pos: toLocal(lm.lat, lm.lon, lm.elevM + (lm.kind === 'peak' ? 140 : 100)),
        onGround: null,
        priority: lm.priority ?? (lm.kind === 'launch' ? 75 : lm.kind === 'peak' ? 55 : 35),
        el: null,
        shown: false,
        changedAt: 0,
        lastOp: '',
        lastX: Number.NaN,
        lastY: Number.NaN
      });
    }
    labelAnchors = anchors;
    rebuildLabelsDom();

    glider.visible = !isPointMode;
    tipLeft.visible = !isPointMode;
    tipRight.visible = !isPointMode;
    showLayers(next.layers);
    markDirty(45);
  };

  function showLayers(layers: Route3DData['layers']): void {
    if (ribbonGroup) ribbonGroup.visible = layers.ribbon;
    if (liftEnvelopeVisual) liftEnvelopeVisual.group.visible = layers.lift ?? true;
    if (nearbyCirclesVisual) nearbyCirclesVisual.group.visible = layers.lift !== false;
    if (windArrowsVisual) windArrowsVisual.group.visible = layers.wind;
    // Limits above ground show once all of it is sharp.
    if (airspaceGroup) airspaceGroup.visible = layers.airspace && airspaceEpoch >= 0;
    if (windSilk) windSilk.group.visible = layers.wind;
    if (rainLines) rainLines.visible = layers.rain;
  }

  // Pointer orbit, 2-finger pan/pinch, tap-to-inspect terrain
  const dom = renderer.domElement;
  const activePtrs = new Map<number, { x: number; y: number }>();
  let downPos: { x: number; y: number; time: number } | null = null;
  let movedPx = 0;
  let lastPinchDist = 0;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  const detachCamera = () => {
    focusOverride = null;
    if (viewState.cameraMode !== 'free') {
      if (viewState.cameraMode === 'stand') {
        // Looking around from the launch starts from the view it had.
        const [yawR, pitchR] = [camYawDeg * RAD, camPitchDeg * RAD];
        const ahead = Math.cos(pitchR) * camDistM;
        camTarget.set(Math.sin(yawR) * ahead, -Math.sin(pitchR) * camDistM, -Math.cos(yawR) * ahead).add(camera.position);
        eyeLift = 0;
        groundClearM = STAND_CLEAR_M;
      }
      viewState.cameraMode = 'free';
      emitCamera(true);
    }
    markDirty(30);
  };

  const onPointerDown = (e: PointerEvent) => {
    dom.setPointerCapture(e.pointerId);
    activePtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePtrs.size === 1) {
      downPos = { x: e.clientX, y: e.clientY, time: performance.now() };
      movedPx = 0;
    } else if (activePtrs.size === 2) {
      const [a, b] = [...activePtrs.values()];
      lastPinchDist = Math.hypot(b!.x - a!.x, b!.y - a!.y);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const prev = activePtrs.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    movedPx += Math.hypot(dx, dy);

    if (activePtrs.size === 1) {
      if (movedPx > 4) detachCamera();
      if (e.buttons === 2 || e.shiftKey) {
        // Right-drag / shift-drag pans across valley
        const yawR = camYawDeg * RAD;
        const panScale = Math.max(2, camDistM * 0.0014);
        camTarget.x += (-Math.cos(yawR) * dx + Math.sin(yawR) * dy) * panScale;
        camTarget.z += (-Math.sin(yawR) * dx - Math.cos(yawR) * dy) * panScale;
      } else {
        camYawDeg = (camYawDeg - dx * 0.28 + 360) % 360;
        camPitchDeg = Math.max(3, Math.min(82, camPitchDeg + dy * 0.22));
      }
      markDirty();
      emitCamera();
    } else if (activePtrs.size === 2) {
      detachCamera();
      const [a, b] = [...activePtrs.values()];
      const d = Math.hypot(b!.x - a!.x, b!.y - a!.y);
      if (lastPinchDist > 10 && d > 10) {
        camDistM = Math.max(360, Math.min(28_000, camDistM * (lastPinchDist / d)));
      }
      lastPinchDist = d;
      // Two-finger pan
      const yawR = camYawDeg * RAD;
      const panScale = Math.max(1.5, camDistM * 0.001);
      camTarget.x += (-Math.cos(yawR) * dx + Math.sin(yawR) * dy) * panScale;
      camTarget.z += (-Math.sin(yawR) * dx - Math.cos(yawR) * dy) * panScale;
      markDirty();
      emitCamera();
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    activePtrs.delete(e.pointerId);
    try {
      dom.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (activePtrs.size === 0 && downPos && movedPx < 8 && performance.now() - downPos.time < 320 && terrain) {
      // Quick tap on terrain -> raycast lat/lon for host
      const rect = dom.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(terrain.group.children.filter(c => c.visible), false);
      if (hits[0]) {
        const [lat, lon] = localToLatLon(hits[0].point.x, hits[0].point.z);
        callbacks.onTerrainTap?.(lat, lon);
      }
    }
    if (activePtrs.size === 0) downPos = null;
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    detachCamera();
    camDistM = Math.max(360, Math.min(28_000, camDistM * (1 + e.deltaY * 0.001)));
    markDirty();
    emitCamera();
  };

  const onContextLost = (e: Event) => {
    e.preventDefault();
    contextLost = true;
    losses++;
  };
  const onContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    precomputeReady = false;
    cloudShape.needsRender = true;
    cloudShapeDetail.needsRender = true;
    cloudTurbulence.needsRender = true;
    stbn.needsUpdate = true;
    spatialWeather.texture.needsUpdate = true;
    if (viewState.quality !== 'off') prepareAtmosphere();
    markDirty(40);
  };

  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  const onContextMenu = (e: Event) => e.preventDefault();
  dom.addEventListener('contextmenu', onContextMenu);
  dom.addEventListener('webglcontextlost', onContextLost);
  dom.addEventListener('webglcontextrestored', onContextRestored);

  // Animation loop with idle battery conservation
  let rafId = 0;
  let lastNow = performance.now();
  let animTimeS = 0;

  const sunDirEcef = new THREE.Vector3();
  const moonDirEcef = new THREE.Vector3();
  const upEcef = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const sunLocal = new THREE.Vector4();
  const plainSky = new THREE.Color();
  const cloudySky = new THREE.Color();
  let plainCover = 0;
  let cloudDensity: readonly number[] = [];
  const projVec = new THREE.Vector3();
  const tmpGliderPos = new THREE.Vector3();
  const tmpDesiredTarget = new THREE.Vector3();
  const tmpAheadPos = new THREE.Vector3();
  const tmpMidPos = new THREE.Vector3();
  const tmpOverviewPos = new THREE.Vector3();
  const tmpLookTarget = new THREE.Vector3();
  const tmpStandPos = new THREE.Vector3();
  const simDate = new Date(0);
  const placedLabelBuf: number[] = [];

  /** Holds the sun at dusk after it sets, on its own bearing, so terrain and route stay readable at night. */
  const keepDusk = (sun: THREE.Vector3) => {
    upEcef.setFromMatrixColumn(clouds.worldToECEFMatrix, 1).normalize();
    const height = sun.dot(upEcef);
    if (height >= DUSK_SIN) return;
    sun.addScaledVector(upEcef, -height).normalize();
    sun.multiplyScalar(Math.sqrt(1 - DUSK_SIN ** 2)).addScaledVector(upEcef, DUSK_SIN);
  };

  /** Centres the camera's target in the part of the view that the host leaves free. */
  const frameFreeArea = () => {
    const { top, right, bottom, left } = viewState.padding;
    const shift = (from: number, to: number, size: number) => THREE.MathUtils.clamp((to - from) / 2, -size * 0.3, size * 0.3);
    camera.setViewOffset(vw, vh, shift(left, right, vw), shift(top, bottom, vh), vw, vh);
  };

  const syncSunAndMoon = (timeMs: number) => {
    if (Math.abs(timeMs - lastSunMs) < 15_000) return;
    lastSunMs = timeMs;
    simDate.setTime(timeMs);
    getSunDirectionECEF(simDate, sunDirEcef);
    keepDusk(sunDirEcef);
    getMoonDirectionECEF(simDate, moonDirEcef);
    clouds.sunDirection.copy(sunDirEcef);
    aerial.sunDirection.copy(sunDirEcef);
    aerial.moonDirection.copy(moonDirEcef);
    const [x, y, z] = [0, 1, 2].map(i => sunDirEcef.dot(axis.setFromMatrixColumn(clouds.worldToECEFMatrix, i).normalize())) as [number, number, number];
    sunLocal.set(x, y, z, 1);
    plainSky.lerpColors(DUSK_SKY, DAY_SKY, THREE.MathUtils.smoothstep(y, DUSK_SIN, 0.35));
  };

  /** The cloud base of the route station nearest `metres` that has one, m MSL. */
  const nearestBaseM = (metres: number): number | null => {
    let best: Route3DSample | null = null;
    for (const s of data?.samples ?? []) {
      if (s.lowBaseM !== null && (!best || Math.abs(s.metres - metres) < Math.abs(best.metres - metres))) best = s;
    }
    return best?.lowBaseM ?? null;
  };

  /** Height of the mid deck, scene metres: over the low cloud, or 2,500 m over the ground where the forecast has no base. */
  const midDeckY = (s: Route3DSample, gndM: number, baseM: number | null): number =>
    Math.max(3400, (baseM === null ? gndM + 2500 : baseM + ((s.cloudLow ?? 0) >= 0.2 ? 1400 : 0)) * TERRAIN_EXAG);
  /**
   * The camera's height for a wanted `eyeY`: under the clouds that cover the place, over the ground, and high enough to
   * see `target` past the ridges between. Where the ground at the camera is already in the cloud it goes above the tops.
   * What it adds to `eyeY` eases, so ground and cloud passing under the camera never make it jump.
   */
  let eyeLift: number | null = null;
  let isOverCloud = false;
  let groundClearM = GROUND_CLEAR_M;
  const clearEyeY = (eyeX: number, eyeY: number, eyeZ: number, target: THREE.Vector3, s: Route3DSample, gndM: number, isUnderCloud: boolean, dtS: number): number => {
    const groundY = (x: number, z: number) => (terrain ? terrain.sampleElevationM(...localToLatLon(x, z)) * TERRAIN_EXAG : -Infinity);
    if (viewState.cameraMode !== 'free') groundClearM = GROUND_CLEAR_M;
    const floorY = groundY(eyeX, eyeZ) + groundClearM;
    let y = eyeY;
    if (isUnderCloud) {
      const isLow = s.lowBaseM !== null && (s.cloudLow ?? 0) >= 0.2;
      const deckY = isLow ? s.lowBaseM! * TERRAIN_EXAG : (s.cloudMid ?? 0) >= 0.35 ? midDeckY(s, gndM, s.lowBaseM) - CLOUD_CLEAR_M : Infinity;
      const capY = Math.max((gndM + 380) * TERRAIN_EXAG, deckY - 160);
      const low = clouds.cloudLayers[0]!;
      isOverCloud = floorY > capY - (isOverCloud ? OVER_CLOUD_HOLD_M : 0);
      if (!isOverCloud) y = Math.min(y, capY);
      else if (isLow) y = Math.max(y, Math.min(y + 3000, low.altitude + low.height + CLOUD_CLEAR_M));
    }
    for (const f of SIGHT_STEPS) {
      const ridgeY = groundY(eyeX + (target.x - eyeX) * f, eyeZ + (target.z - eyeZ) * f) + 60;
      y = Math.max(y, Math.min(y + 2500, (ridgeY - target.y * f) / (1 - f)));
    }
    const lift = Math.max(y, floorY) - eyeY;
    if (eyeLift === null || viewState.reducedMotion || Math.abs(lift - eyeLift) < 1) eyeLift = lift;
    else {
      eyeLift += (lift - eyeLift) * (1 - Math.exp(-2.4 * dtS));
      markDirty(2);
    }
    return Math.max(eyeY + eyeLift, floorY);
  };

  /** Where a pilot on the ground at `eyeM` looks out: upwind, or over the lowest ground where the hill rises that way. */
  const outlookDeg = (upwindDeg: number, eyeM: number): number => {
    const rise = (deg: number) =>
      Math.max(...OUTLOOK_M.map(m => ((terrain?.sampleElevationM(...localToLatLon(Math.sin(deg * RAD) * m, -Math.cos(deg * RAD) * m)) ?? 0) - eyeM) / m));
    if (rise(upwindDeg) < OUTLOOK_RISE) return upwindDeg;
    const [best] = Array.from({ length: 16 }, (_, i) => [i * 22.5, rise(i * 22.5)] as const).reduce((a, b) => (b[1] < a[1] ? b : a));
    return best;
  };

  const syncAtmosphere = (s: Route3DSample, gndM: number, cloudsOn: boolean, isRoute: boolean) => {
    clouds.skipRendering = !cloudsOn;
    clouds.cloudLayers.forEach((layer, i) => (layer.densityScale = cloudDensity[i] ?? layer.densityScale));
    if (!isRoute) spatialWeather.paintUniform(s);
    plainCover = cloudsOn ? Math.max(s.cloudLow ?? 0, s.cloudMid ?? 0) * THREE.MathUtils.clamp(sunLocal.y * 3 + 0.3, 0, 0.9) : 0;
    const fogDens = fogOf(s);
    const cape = s.cape ?? 0;
    clouds.coverage = 0.5;
    spatialWeather.worldVelocityToUv(s.windU ?? 0, s.windV ?? 0, 0.00012, clouds.localWeatherVelocity);

    // The painted cover leaves out low cloud without a base. On a route it also places the cloud, so a
    // clear station under the glider leaves the overcast ahead at full density.
    const layerCu = clouds.cloudLayers[0];
    const baseM = s.lowBaseM ?? (isRoute ? nearestBaseM(s.metres) : null);
    if (layerCu && baseM !== null) {
      layerCu.altitude = baseM * TERRAIN_EXAG;
      layerCu.height = Math.max(850, Math.min(4400, (Math.max(0, (s.topM ?? baseM) - baseM) + 850) * TERRAIN_EXAG + cape * 1.35));
      layerCu.densityScale = Math.max(0.05, 0.09 + (s.cloudLow ?? 0) * 0.11 + (cape >= 800 ? 0.05 : 0));
    }
    const layerMid = clouds.cloudLayers[1];
    if (layerMid) {
      const isWave = isRoute && s.waveW >= 0.55;
      if (isWave && s.topM !== null) layerMid.altitude = Math.max(2600, (s.topM + 600) * TERRAIN_EXAG);
      else layerMid.altitude = midDeckY(s, gndM, baseM);
      layerMid.height = isWave ? 520 : 800;
      layerMid.densityScale = Math.max(0.008, (isRoute ? 1 : (s.cloudMid ?? 0)) * 0.1 + (isWave ? 0.12 : 0));
    }
    const layerHi = clouds.cloudLayers[2];
    if (layerHi) {
      layerHi.densityScale = Math.max(0.0002, (isRoute ? 1 : (s.cloudHigh ?? 0)) * 0.0014 + (isRoute && cape >= 900 ? 0.0012 : 0));
    }
    const layerFog = clouds.cloudLayers[3];
    if (layerFog) {
      layerFog.altitude = Math.max(50, (gndM - 80) * TERRAIN_EXAG);
      layerFog.height = s.fogTopM !== null ? Math.max(160, (s.fogTopM - gndM + 80) * TERRAIN_EXAG) : 50;
      layerFog.densityScale = fogDens * 0.055;
    }

    const visKm = s.visibilityM !== null ? s.visibilityM / 1000 : 32;
    const hazeFactor = Math.max(0.08, Math.min(1.4, (1 - Math.min(1, visKm / 36)) * 0.55 + (s.precipRate ?? 0) * 0.65));
    clouds.clouds.hazeDensityScale = 0.000006 * hazeFactor;
    cloudDensity = clouds.cloudLayers.map(layer => layer.densityScale);
  };

  /** Thins a cloud layer while the camera is inside it, so following the glider into cloud still shows the ground. */
  const clearCloudAtCamera = () => {
    clouds.cloudLayers.forEach((layer, i) => {
      const outsideM = Math.max(layer.altitude - camera.position.y, camera.position.y - layer.altitude - layer.height);
      const least = viewState.cameraMode === 'stand' ? IN_CLOUD_SHARE : 0;
      layer.densityScale = (cloudDensity[i] ?? layer.densityScale) * Math.max(least, THREE.MathUtils.smoothstep(outsideM, 0, CLOUD_CLEAR_M));
    });
  };

  /** Streams rain curtains; `at` gives the station over each anchor, or null where it is dry. */
  const drawRain = (at: (metres: number) => Route3DSample | null) => {
    if (!rainLines) return;
    const pAttr = rainLines.geometry.getAttribute('position') as THREE.BufferAttribute;
    let drawn = 0;
    for (const ra of rainAnchors) {
      const s = at(ra.metres);
      if (!s) continue;
      const topY = Math.max(s.groundM + 350, s.lowBaseM ?? 0) * TERRAIN_EXAG;
      const span = Math.max(150, topY - ra.groundY);
      const f = viewState.reducedMotion ? ra.phase : (ra.phase + animTimeS * 0.55) % 1;
      const yt = topY - f * span;
      const yb = Math.max(ra.groundY, yt - 180);
      pAttr.setXYZ(drawn * 2, ra.x, yt, ra.z);
      pAttr.setXYZ(drawn * 2 + 1, ra.x + (s.windU ?? 0) * 8, yb, ra.z - (s.windV ?? 0) * 8);
      drawn++;
    }
    rainLines.geometry.setDrawRange(0, drawn * 2);
    pAttr.needsUpdate = true;
  };

  /** Places the labels; one that would overlap holds its place for 320 ms first. */
  const projectLabels = (showNonTp: boolean, minDistM: number, now: number) => {
    const pad = viewState.padding;
    placedLabelBuf.length = 0;

    for (const anchor of labelAnchors) {
      const el = anchor.el;
      if (!el) continue;
      const isTp = anchor.kind === 'start' || anchor.kind === 'tp' || anchor.kind === 'goal';
      const distM = camera.position.distanceTo(anchor.pos);
      let wantShow = (showNonTp || isTp) && distM <= 98_000 && distM >= minDistM;
      let sx = 0;
      let sy = 0;
      if (wantShow) {
        projVec.copy(anchor.pos).project(camera);
        sx = (projVec.x * 0.5 + 0.5) * vw;
        sy = (-projVec.y * 0.5 + 0.5) * vh;
        if (
          projVec.z < -1 ||
          projVec.z > 1 ||
          sx < pad.left + 32 ||
          sx > vw - pad.right - 32 ||
          sy < pad.top + 28 ||
          sy > vh - pad.bottom - 16
        ) {
          wantShow = false;
        }
      }
      if (wantShow) {
        for (let j = 0; j < placedLabelBuf.length; j += 2) {
          if (Math.abs(sx - placedLabelBuf[j]!) < 118 && Math.abs(sy - placedLabelBuf[j + 1]!) < 32) {
            wantShow = false;
            break;
          }
        }
      }
      if (wantShow !== anchor.shown && now - anchor.changedAt < 320 && anchor.shown && projVec.z >= -1 && projVec.z <= 1) {
        wantShow = true;
      }
      if (wantShow !== anchor.shown) {
        anchor.shown = wantShow;
        anchor.changedAt = now;
        anchor.lastOp = '';
        anchor.lastX = Number.NaN;
        el.style.display = wantShow ? 'flex' : 'none';
      }
      if (anchor.shown) {
        placedLabelBuf.push(sx, sy);
        const op = Math.max(0.5, Math.min(1, 1 - (distM - 18_000) / 80_000)).toFixed(2);
        if (op !== anchor.lastOp) {
          anchor.lastOp = op;
          el.style.opacity = op;
        }
        const qx = Math.round(sx * 2) / 2;
        const qy = Math.round(sy * 2) / 2;
        if (qx !== anchor.lastX || qy !== anchor.lastY) {
          anchor.lastX = qx;
          anchor.lastY = qy;
          el.style.transform = `translate3d(${qx}px, ${qy}px, 0) translate(-50%, -100%)`;
        }
      }
    }
  };

  const frame = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(frame);
    if (contextLost || document.hidden) return;

    const dtReal = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;

    // Renders while playing, flying to a target or after a change. Wind silk and rain then animate at 30 fps for
    // AMBIENT_MS after the last change, and the view rests.
    const ambient =
      !viewState.reducedMotion &&
      (data?.layers.wind || rainAnchors.length > 0) &&
      now < ambientUntil &&
      now - lastAmbientNow >= 32;
    const activeMotion = viewState.playing || focusOverride !== null || dirtyFrames > 0 || ambient;
    if (!activeMotion) return;
    lastAmbientNow = now;
    if (dirtyFrames > 0) dirtyFrames--;

    animTimeS += dtReal;

    if (data && isPointMode && data.samples.length > 0) {
      // One place through its day.
      if (viewState.playing && data.totalMetres > 0) {
        // Sweep the flying day at ~1.5–4 hours per 10s scaled by speedX
        const rate = (viewState.speedX / 32) * (data.totalMetres / 18);
        viewState.metres = (viewState.metres + dtReal * rate) % Math.max(1, data.totalMetres);
        const sPlay = interpolateSample(data.samples, viewState.metres);
        if (now - lastCallbackSyncNow >= 120) {
          lastCallbackSyncNow = now;
          callbacks.onMetresChange?.(viewState.metres, sPlay.timeMs);
        }
      }

      const s = interpolateSample(data.samples, viewState.metres);
      const gnd = terrain ? terrain.sampleElevationM(originLat, originLon) : s.groundM;
      pointColumn?.update(s, gnd);
      if (placeLabel) placeLabel.pos.y = Math.max(gnd + LABEL_AGL_M, (s.topM ?? 0) + 100) * TERRAIN_EXAG;

      if (now - lastTelemetryNow >= 160) {
        lastTelemetryNow = now;
        const hasWind = s.windU !== null && s.windV !== null;
        const windFrom = hasWind ? windFromDeg(s.windU!, s.windV!) : null;
        const altM = s.topM ?? gnd;
        tell({
          timeMs: s.timeMs,
          metres: viewState.metres,
          altM,
          groundM: s.groundM,
          aglM: Math.max(0, altM - gnd),
          groundSpeedMps: 0,
          headingDeg: windFrom ?? 0,
          courseDeg: windFrom ?? 0,
          varioMps: s.climbMps,
          glideRatio: null,
          windSpeedMps: hasWind ? Math.hypot(s.windU!, s.windV!) : null,
          windFromDeg: windFrom,
          gustMps: s.gustMps ?? null,
          phase: 'point',
          verdict: s.verdict
        });
      }

      syncSunAndMoon(s.timeMs);

      if (Math.abs(s.timeMs - lastWxRefreshT) >= 120_000) {
        lastWxRefreshT = s.timeMs;
        syncAtmosphere(s, gnd, data.layers.clouds, false);
      }

      // Point / Glide mode camera: Orbit around launch (or frame glide path), Stand on launch, or Aloft (at lift top!)
      const windDownDeg = (Math.atan2(s.windU ?? 0, s.windV ?? 0) / RAD + 360) % 360;
      const gp = data.glidePath && data.glidePath.length >= 2 ? data.glidePath : null;
      const glideEnd = gp ? gp.at(-1)! : null;
      const glideStartPt = gp ? gp[0]! : null;
      const glideCourseDeg =
        glideStartPt && glideEnd
          ? (Math.atan2(
              (glideEnd.lon - glideStartPt.lon) * mPerDegLon,
              (glideEnd.lat - glideStartPt.lat) * EQUATOR_M_PER_DEGREE
            ) /
              RAD +
              360) %
            360
          : null;
      if (focusOverride) {
        const k = viewState.reducedMotion ? 1 : 1 - Math.exp(-5.2 * dtReal);
        camTarget.lerp(focusOverride.target, k);
        camDistM += (focusOverride.distM - camDistM) * k;
        camPitchDeg += (focusOverride.pitchDeg - camPitchDeg) * k;
        if (focusOverride.yawDeg !== undefined) {
          camYawDeg = (camYawDeg + shortestAngleDiff(camYawDeg, focusOverride.yawDeg) * k + 360) % 360;
        }
        if (
          camTarget.distanceTo(focusOverride.target) < 40 &&
          Math.abs(camDistM - focusOverride.distM) < 40 &&
          Math.abs(camPitchDeg - focusOverride.pitchDeg) < 0.5 &&
          (focusOverride.yawDeg === undefined || Math.abs(shortestAngleDiff(camYawDeg, focusOverride.yawDeg)) < 0.5)
        ) {
          focusOverride = null;
        }
        emitCamera();
      } else if (viewState.cameraMode !== 'free') {
        tmpDesiredTarget.set(0, (gnd + 260) * TERRAIN_EXAG, 0);
        let desiredDist = 6200;
        let desiredPitch = 20;
        let desiredYaw = (windDownDeg + 205) % 360;

        if (gp && glideStartPt && glideEnd && glideCourseDeg !== null) {
          const midG = gp[Math.floor(gp.length * 0.5)]!;
          const spanM = Math.hypot(
            (glideEnd.lon - glideStartPt.lon) * mPerDegLon,
            (glideEnd.lat - glideStartPt.lat) * EQUATOR_M_PER_DEGREE
          );
          toLocalInto(midG.lat, midG.lon, Math.max(midG.groundM + 120, midG.altM * 0.85), tmpDesiredTarget);
          desiredDist = Math.max(5200, Math.min(16_500, spanM * 1.45));
          desiredYaw = (glideCourseDeg + 56) % 360;
          desiredPitch = 19;
        }

        if (viewState.cameraMode === 'chase' || viewState.cameraMode === 'cockpit') {
          // Aloft: view from top of lift looking out across the basin (or down the glide)
          tmpDesiredTarget.set(0, Math.max(gnd + 350, s.topM ?? 0) * TERRAIN_EXAG, 0);
          desiredDist = 2800;
          desiredPitch = 9;
          if (glideCourseDeg !== null) desiredYaw = glideCourseDeg;
        } else if (viewState.cameraMode === 'stand') {
          desiredDist = 350;
          desiredPitch = 4;
          desiredYaw = glideCourseDeg ?? outlookDeg((windDownDeg + 180) % 360, gnd + 42);
        }

        if (!camInit || !Number.isFinite(camTarget.y + camDistM) || viewState.reducedMotion) {
          camTarget.copy(tmpDesiredTarget);
          camYawDeg = desiredYaw;
          camPitchDeg = desiredPitch;
          camDistM = desiredDist;
          camInit = true;
          emitCamera(true);
        } else if (!isSettled(tmpDesiredTarget, desiredYaw, desiredPitch, desiredDist)) {
          const kPos = 1 - Math.exp(-3.6 * dtReal);
          const kAng = 1 - Math.exp(-2.4 * dtReal);
          camTarget.lerp(tmpDesiredTarget, kPos);
          camYawDeg = (camYawDeg + shortestAngleDiff(camYawDeg, desiredYaw) * kAng + 360) % 360;
          camPitchDeg += (desiredPitch - camPitchDeg) * kAng;
          camDistM += (desiredDist - camDistM) * kPos;
          markDirty(2);
          emitCamera();
        }
      }

      const yawR = camYawDeg * RAD;
      const pitchR = camPitchDeg * RAD;
      let eyeX: number;
      let eyeY: number;
      let eyeZ: number;
      let lookTarget = camTarget;
      if (viewState.cameraMode === 'stand') {
        const launchAlt = glideStartPt ? Math.max(gnd + 42, glideStartPt.altM) : gnd + 42;
        eyeX = 0;
        eyeY = launchAlt * TERRAIN_EXAG;
        eyeZ = 0;
        tmpLookTarget.set(Math.sin(yawR) * 2000, eyeY - Math.sin(pitchR) * 240, -Math.cos(yawR) * 2000);
        lookTarget = tmpLookTarget;
        eyeLift = null;
      } else {
        const horiz = Math.cos(pitchR) * camDistM;
        eyeX = camTarget.x - Math.sin(yawR) * horiz;
        eyeZ = camTarget.z + Math.cos(yawR) * horiz;
        eyeY = Math.min(Math.max(7800, camTarget.y + 4500), camTarget.y + Math.sin(pitchR) * camDistM);
        eyeY = clearEyeY(eyeX, eyeY, eyeZ, camTarget, s, gnd, viewState.cameraMode !== 'free', dtReal);
      }
      camera.position.set(eyeX, eyeY, eyeZ);
      camera.lookAt(lookTarget);
      camera.updateMatrixWorld();

      if (terrain && now - lastQuadNow >= 150) {
        lastQuadNow = now;
        terrain.update(camera, pxPerRadian());
      }
      projectLabels(true, 180, now);
      if (windSilk && data.layers.wind && terrain?.isCovered) {
        windSilk.update(
          viewState.reducedMotion ? 0 : animTimeS,
          camTarget.x,
          camTarget.z,
          (x, z) => terrain!.sampleElevationM(...localToLatLon(x, z)),
          // The place's own wind says nothing about a valley far below it.
          (_x, _z, localGndM, aglM) => (localGndM < gnd - VALLEY_BELOW_M ? null : sampleWindAtAltitude(s, localGndM + Math.min(aglM, 40))),
          s.timeMs
        );
      }
      if (rainLines) {
        rainLines.visible = data.layers.rain && isWet(s);
        if (rainLines.visible) drawRain(() => s);
      }
    } else if (data && track && track.points.length > 0) {
      if (viewState.playing) {
        viewState.elapsedS += dtReal * viewState.speedX;
        if (viewState.elapsedS >= playEndS(track, data.reachM)) {
          viewState.elapsedS = 0;
        }
        const curPt = interpolateTrackByTime(track, viewState.elapsedS);
        viewState.metres = curPt.metres;
        if (now - lastCallbackSyncNow >= 50) {
          lastCallbackSyncNow = now;
          callbacks.onMetresChange?.(curPt.metres, clockAt(curPt.metres, curPt.timeMs));
        }
      }

      const pt = interpolateTrackByTime(track, viewState.elapsedS);
      const terrainAtGlider = terrain ? terrain.sampleElevationM(pt.lat, pt.lon) : pt.groundM;
      const safeAltM = Math.max(terrainAtGlider + 40, pt.altM);
      const gliderPos = toLocalInto(pt.lat, pt.lon, safeAltM, tmpGliderPos);

      if (now - lastTelemetryNow >= 120) {
        lastTelemetryNow = now;
        const hasWind = pt.windU !== null && pt.windV !== null;
        const { groundMps: groundSpeedMps, wingMps: wingGroundMps } = speedsAt(pt, data);
        tell({
          timeMs: clockAt(pt.metres, pt.timeMs),
          metres: pt.metres,
          altM: safeAltM,
          groundM: terrainAtGlider,
          aglM: Math.max(0, safeAltM - terrainAtGlider),
          groundSpeedMps,
          headingDeg: pt.headingDeg,
          courseDeg: pt.courseDeg,
          varioMps: null,
          glideRatio: data.sinkMps ? glideRatioOf(pt, wingGroundMps, data.sinkMps, !!data.way) : null,
          windSpeedMps: hasWind ? Math.hypot(pt.windU!, pt.windV!) : null,
          windFromDeg: hasWind ? windFromDeg(pt.windU!, pt.windV!) : null,
          phase: pt.phase,
          verdict: pt.verdict
        });
      }

      // Update 3D glider pose
      glider.position.copy(gliderPos);
      const gScale = Math.max(5.5, Math.min(20, camDistM / 225));
      glider.scale.setScalar(gScale);
      glider.rotation.order = 'YXZ';
      glider.rotation.y = -pt.headingDeg * RAD;
      glider.rotation.x = pt.pitchDeg * RAD;
      glider.rotation.z = -pt.rollDeg * RAD;

      // Wingtip trails re-drape only when the glider moved, scaled or the ground changed.
      if (viewState.elapsedS !== trailAt || gScale !== trailScale || demEpoch !== trailEpoch) {
        trailAt = viewState.elapsedS;
        trailScale = gScale;
        trailEpoch = demEpoch;
        const lAttr = tipLeft.geometry.getAttribute('position') as THREE.BufferAttribute;
        const rAttr = tipRight.geometry.getAttribute('position') as THREE.BufferAttribute;
        const halfSpan = 5.4 * gScale;
        const cy = 3.2 * gScale;
        const count = 42;
        for (let i = 0; i < count; i++) {
          const tS = Math.max(0, viewState.elapsedS - (140 * (count - 1 - i)) / (count - 1));
          const tp = interpolateTrackByTime(track, tS);
          const tGnd = terrain ? terrain.sampleElevationM(tp.lat, tp.lon) : tp.groundM;
          const px = (tp.lon - originLon) * mPerDegLon;
          const py = Math.max(tGnd + 40, tp.altM) * TERRAIN_EXAG;
          const pz = (originLat - tp.lat) * EQUATOR_M_PER_DEGREE;
          const hr = tp.headingDeg * RAD;
          const rr = tp.rollDeg * RAD;
          const cosR = Math.cos(rr);
          const rx = Math.cos(hr) * halfSpan * cosR;
          const rz = Math.sin(hr) * halfSpan * cosR;
          const ry = Math.sin(rr) * halfSpan;
          lAttr.setXYZ(i, px - rx, py + cy + ry, pz - rz);
          rAttr.setXYZ(i, px + rx, py + cy - ry, pz + rz);
        }
        lAttr.needsUpdate = true;
        rAttr.needsUpdate = true;
      }

      // Astronomical sun & moon for exact arrival time (throttled per 15s sim time)
      syncSunAndMoon(pt.timeMs);

      // Refresh Takram cloud layers & haze every 20s sim time
      if (Math.abs(pt.timeMs - lastWxRefreshT) >= 20_000) {
        lastWxRefreshT = pt.timeMs;
        syncAtmosphere(pt.sample, pt.sample.groundM, data.layers.clouds, true);
      }

      // Camera Director (5 seamless modes + smooth jump transitions)
      if (focusOverride) {
        const k = viewState.reducedMotion ? 1 : 1 - Math.exp(-5.2 * dtReal);
        camTarget.lerp(focusOverride.target, k);
        camDistM += (focusOverride.distM - camDistM) * k;
        camPitchDeg += (focusOverride.pitchDeg - camPitchDeg) * k;
        if (focusOverride.yawDeg !== undefined) {
          camYawDeg = (camYawDeg + shortestAngleDiff(camYawDeg, focusOverride.yawDeg) * k + 360) % 360;
        }
        if (
          camTarget.distanceTo(focusOverride.target) < 40 &&
          Math.abs(camDistM - focusOverride.distM) < 40 &&
          Math.abs(camPitchDeg - focusOverride.pitchDeg) < 0.5 &&
          (focusOverride.yawDeg === undefined || Math.abs(shortestAngleDiff(camYawDeg, focusOverride.yawDeg)) < 0.5)
        ) {
          focusOverride = null;
        }
        emitCamera();
      } else if (viewState.cameraMode !== 'free') {
        const lookAheadS = viewState.cameraMode === 'cockpit' ? 120 : viewState.cameraMode === 'chase' ? 85 : 15;
        const aheadPt = interpolateTrackByTime(track, Math.min(track.totalDurationS, viewState.elapsedS + lookAheadS));
        toLocalInto(aheadPt.centerlineLat, aheadPt.centerlineLon, Math.max(aheadPt.groundM + 60, aheadPt.altM), tmpAheadPos);

        tmpDesiredTarget.copy(gliderPos);
        let desiredYaw = pt.courseDeg;
        let desiredPitch = 14;
        let desiredDist = 2500;

        if (viewState.cameraMode === 'overview') {
          toLocalInto(
            aheadPt.centerlineLat,
            aheadPt.centerlineLon,
            Math.max(aheadPt.groundM + 260, aheadPt.altM * 0.85),
            tmpOverviewPos
          );
          const midPt = track.points[Math.floor(track.points.length * 0.5)]!;
          toLocalInto(midPt.centerlineLat, midPt.centerlineLon, midPt.groundM + 350, tmpMidPos);
          // A narrow view holds the glider, not the whole route.
          const longBlend = data.totalMetres > 35_000 || camera.aspect < 1 ? 0.84 : 0.6;
          tmpDesiredTarget.lerpVectors(tmpMidPos, tmpOverviewPos, longBlend);
          desiredYaw = (pt.courseDeg + 26) % 360;
          desiredPitch = 19;
          desiredDist = Math.min(16_500, Math.max(7_500, data.totalMetres * 0.28));
        } else if (viewState.cameraMode === 'chase') {
          tmpDesiredTarget.lerpVectors(gliderPos, tmpAheadPos, 0.36);
          const sway = viewState.playing && !viewState.reducedMotion && (pt.phase === 'thermal' || pt.phase === 'dwell') ? Math.sin(animTimeS * 0.16) * 20 : 0;
          desiredYaw = (pt.courseDeg + 14 + sway + 360) % 360;
          desiredPitch = 13.5;
          desiredDist = 2450;
        } else if (viewState.cameraMode === 'cockpit') {
          tmpDesiredTarget.copy(tmpAheadPos);
          desiredYaw = pt.phase === 'thermal' || pt.phase === 'dwell' ? pt.headingDeg : pt.courseDeg;
          desiredPitch = 5.5;
          desiredDist = 880;
        } else if (viewState.cameraMode === 'stand') {
          // On the ground, looking down the course.
          tmpDesiredTarget.copy(tmpAheadPos);
          desiredYaw = pt.courseDeg;
          desiredPitch = 2;
          desiredDist = 420;
        }

        if (!camInit || !Number.isFinite(camTarget.y + camDistM) || viewState.reducedMotion) {
          camTarget.copy(tmpDesiredTarget);
          camYawDeg = desiredYaw;
          camPitchDeg = desiredPitch;
          camDistM = desiredDist;
          camInit = true;
          emitCamera(true);
        } else if (!isSettled(tmpDesiredTarget, desiredYaw, desiredPitch, desiredDist)) {
          const kPos = 1 - Math.exp(-3.6 * dtReal);
          const kAng = 1 - Math.exp(-2.4 * dtReal);
          camTarget.lerp(tmpDesiredTarget, kPos);
          camYawDeg = (camYawDeg + shortestAngleDiff(camYawDeg, desiredYaw) * kAng + 360) % 360;
          camPitchDeg += (desiredPitch - camPitchDeg) * kAng;
          camDistM += (desiredDist - camDistM) * kPos;
          markDirty(2);
          emitCamera();
        }
      }

      // Compute final camera eye with VFR low-cloudbase clamp + terrain floor
      const yawR = camYawDeg * RAD;
      const pitchR = camPitchDeg * RAD;
      let eyeX: number;
      let eyeY: number;
      let eyeZ: number;
      let lookTarget = camTarget;

      if (viewState.cameraMode === 'stand') {
        const gnd = terrain ? terrain.sampleElevationM(pt.centerlineLat, pt.centerlineLon) : pt.groundM;
        toLocalInto(pt.centerlineLat, pt.centerlineLon, gnd + 42, tmpStandPos);
        eyeX = tmpStandPos.x;
        eyeY = tmpStandPos.y;
        eyeZ = tmpStandPos.z;
        tmpLookTarget.set(
          eyeX + Math.sin(yawR) * 2000,
          eyeY - Math.sin(pitchR) * 260,
          eyeZ - Math.cos(yawR) * 2000
        );
        lookTarget = tmpLookTarget;
        eyeLift = null;
      } else {
        const horiz = Math.cos(pitchR) * camDistM;
        eyeX = camTarget.x - Math.sin(yawR) * horiz;
        eyeZ = camTarget.z + Math.cos(yawR) * horiz;
        // Higher up the sky turns black.
        const maxTropoY = Math.max(7800, gliderPos.y + 4400);
        eyeY = Math.min(maxTropoY, camTarget.y + Math.sin(pitchR) * camDistM);

        eyeY = clearEyeY(eyeX, eyeY, eyeZ, camTarget, pt.sample, pt.groundM, viewState.cameraMode === 'chase', dtReal);
      }

      camera.position.set(eyeX, eyeY, eyeZ);
      camera.lookAt(lookTarget);
      camera.updateMatrixWorld();

      if (terrain && now - lastQuadNow >= 150) {
        lastQuadNow = now;
        terrain.update(camera, pxPerRadian());
      }

      projectLabels(data.layers.labels, 240, now);

      if (windSilk && data.layers.wind && terrain?.isCovered) {
        windSilk.update(
          viewState.reducedMotion ? 0 : animTimeS,
          gliderPos.x,
          gliderPos.z,
          (x, z) => terrain!.sampleElevationM(...localToLatLon(x, z)),
          (x, z, localGndM, aglM) => {
            let bestS = pt.sample;
            let bestD2 = Infinity;
            for (const entry of routeLocalSamples) {
              const d2 = (entry.x - x) ** 2 + (entry.z - z) ** 2;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestS = entry.sample;
              }
            }
            // A station's wind says nothing about a valley far below it.
            return localGndM < bestS.groundM - VALLEY_BELOW_M ? null : sampleWindAtAltitude(bestS, localGndM + Math.min(aglM, 40));
          }
        );
      }

      // Rain streaks
      if (rainLines && data.layers.rain) {
        const { samples } = data;
        drawRain(m => {
          const s = interpolateSample(samples, m);
          return isWet(s) ? s : null;
        });
      }

      const stormAt = data.layers.rain && storms.length > 0 ? storms[Math.floor(Math.random() * storms.length)]! : null;
      if (stormAt && !viewState.reducedMotion && animTimeS >= nextLightningS) {
        const topP = toLocal(stormAt.lat, stormAt.lon, Math.max(stormAt.groundM + 950, (stormAt.lowBaseM ?? 0) + 200));
        const botP = toLocal(stormAt.lat, stormAt.lon, stormAt.groundM);
        const sx = topP.x + (Math.random() - 0.5) * 3400;
        const sz = topP.z + (Math.random() - 0.5) * 3400;
        const pAttr = lightningMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = pAttr.array as Float32Array;
        arr.fill(0);
        const toCamX = camera.position.x - sx;
        const toCamZ = camera.position.z - sz;
        const clen = Math.hypot(toCamX, toCamZ) || 1;
        const rx = -toCamZ / clen;
        const rz = toCamX / clen;
        let seg = 0;
        const addSeg = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, hw: number) => {
          if (seg >= 44) return;
          const o = seg * 12;
          arr[o] = x0 - rx * hw; arr[o + 1] = y0; arr[o + 2] = z0 - rz * hw;
          arr[o + 3] = x0 + rx * hw; arr[o + 4] = y0; arr[o + 5] = z0 + rz * hw;
          arr[o + 6] = x1 - rx * hw; arr[o + 7] = y1; arr[o + 8] = z1 - rz * hw;
          arr[o + 9] = x1 + rx * hw; arr[o + 10] = y1; arr[o + 11] = z1 + rz * hw;
          seg++;
        };
        let cx = sx;
        let cy = topP.y;
        let cz = sz;
        for (let i = 1; i <= 15; i++) {
          const f = i / 15;
          const ny = topP.y + (botP.y - topP.y) * f;
          const j = (1 - Math.abs(f - 0.5) * 1.4) * 240;
          const nx = cx + (Math.random() - 0.5) * j;
          const nz = cz + (Math.random() - 0.5) * j;
          addSeg(cx, cy, cz, nx, ny, nz, 18 - f * 6);
          if (i === 4 || i === 8 || i === 11) {
            let bx = nx;
            let by = ny;
            let bz = nz;
            const bxv = (Math.random() - 0.5) * 260;
            const bzv = (Math.random() - 0.5) * 260;
            for (let b = 0; b < 4; b++) {
              const nbx = bx + bxv * 0.5;
              const nby = by - (topP.y - botP.y) * 0.06;
              const nbz = bz + bzv * 0.5;
              addSeg(bx, by, bz, nbx, nby, nbz, 9 - b * 1.5);
              bx = nbx; by = nby; bz = nbz;
            }
          }
          cx = nx; cy = ny; cz = nz;
        }
        pAttr.needsUpdate = true;
        lightningIntensity = Math.min(1, 0.65 + ((stormAt.stormLevel ?? 1) - 1) * 0.175);
        nextLightningS = animTimeS + 2.4 + Math.random() * 3.6;
      }
      if (lightningIntensity > 0.03) {
        lightningMesh.visible = true;
        const fl = lightningIntensity * (0.72 + 0.28 * Math.sin(animTimeS * 95));
        lightningMat.color.setRGB(Math.min(1, 0.85 * fl + 0.15), Math.min(1, 0.94 * fl + 0.06), 1.0);
        lightningIntensity *= 0.87;
        drawAtLeast(2);
      } else {
        lightningMesh.visible = false;
      }
    }

    // Leave renderer.autoClear alone while the atmosphere is preparing between frames.
    const isLate = now - openedAt >= COVER_WAIT_MS;
    const isPlain = viewState.quality === 'off' || atmosphereFailed || (!precomputeReady && (drawn || isLate));
    // The page still covers the view until ground fills it. The first frame it shows starts at rest on that ground.
    const isUnready = !isPlain && !precomputeReady;
    const isHidden = isUnready || (!drawn && !terrain?.isFilled && !isLate);
    // The time limit on soft ground runs while nothing else moves.
    if (terrain && !terrain.isCovered) drawAtLeast(2);
    if (isHidden) {
      camInit = viewState.cameraMode === 'free';
      eyeLift = null;
      markDirty(2);
      const warm = terrain?.group.children.some(c => c.visible) ? 2 : 1;
      if (isUnready || warmed >= warm) return;
      warmed = warm;
    }
    terrain?.sun.value.copy(sunLocal).setW(isPlain ? 1 : 0);
    // The atmosphere may be preparing between frames, with its own render target set.
    const target = renderer.getRenderTarget();
    if (isPlain) {
      renderer.setRenderTarget(null);
      // The sky greys with the cover, since the plain view draws no clouds.
      scene.background = cloudySky.copy(plainSky).lerp(CLOUD_SKY, plainCover);
      renderer.render(scene, camera);
      scene.background = null;
    } else {
      clearCloudAtCamera();
      spatialWeather.draw();
      composer.render(dtReal);
    }

    // Overlays, hidden behind the terrain's ridges.
    windArrowsVisual?.updateForCamera(camera);
    windSilk?.updateForCamera(camera, isPointMode ? 1100 : 0);
    liftEnvelopeVisual?.updateForCamera(camera);
    nearbyCirclesVisual?.updateForCamera(camera);
    pointColumn?.updateForCamera(camera);
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    // The plain view left its depth in the canvas; the composer keeps its own.
    if (!isPlain) {
      renderer.clearDepth();
      scene.overrideMaterial = depthOnlyMat;
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
    }
    renderer.render(overlayScene, camera);
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(target);
    if (!drawn && !isHidden && terrain) {
      drawn = true;
      renderer.domElement.style.visibility = '';
      callbacks.onDrawn?.();
    }
    if (terrain?.isCovered && hadGround !== !terrain.isBare) {
      hadGround = !terrain.isBare;
      callbacks.onGround?.(hadGround);
    }
  };

  rafId = requestAnimationFrame(frame);

  return {
    works3d: true,

    updateData(next: Route3DData) {
      const geometryChanged = next.routeKey !== activeRouteKey;
      activeRouteKey = next.routeKey;
      data = next;
      rebuildSceneForData(next, geometryChanged);
    },

    setState(patch: Partial<Route3DViewState>) {
      if (patch.metres !== undefined && Math.abs(patch.metres - viewState.metres) > 1) {
        viewState.metres = patch.metres;
        if (track) viewState.elapsedS = elapsedForMetres(track, patch.metres);
        focusOverride = null;
        markDirty(20);
      }
      if (patch.playing !== undefined && patch.playing !== viewState.playing) {
        viewState.playing = patch.playing;
        if (!isPointMode && viewState.playing && (viewState.cameraMode === 'overview' || viewState.cameraMode === 'free')) {
          viewState.cameraMode = 'chase';
          focusOverride = null;
          emitCamera(true);
        }
        markDirty(25);
        callbacks.onPlayingChange?.(viewState.playing);
      }
      if (patch.speedX !== undefined) viewState.speedX = patch.speedX;
      if (patch.cameraMode !== undefined && patch.cameraMode !== viewState.cameraMode) {
        viewState.cameraMode = patch.cameraMode;
        focusOverride = null;
        markDirty(35);
        emitCamera(true);
      }
      if (patch.quality !== undefined && patch.quality !== viewState.quality) applyQuality(patch.quality);
      if (patch.reducedMotion !== undefined) viewState.reducedMotion = patch.reducedMotion;
      if (patch.padding) {
        viewState.padding = {
          top: patch.padding.top ?? viewState.padding.top,
          right: patch.padding.right ?? viewState.padding.right,
          bottom: patch.padding.bottom ?? viewState.padding.bottom,
          left: patch.padding.left ?? viewState.padding.left
        };
        frameFreeArea();
        markDirty(4);
      }
    },

    jumpTo(target: Route3DJumpTarget) {
      if (isPointMode && target.metres !== undefined && data) {
        viewState.metres = Math.max(0, Math.min(data.totalMetres, target.metres));
        const s = interpolateSample(data.samples, viewState.metres);
        callbacks.onMetresChange?.(viewState.metres, s.timeMs);
        lastWxRefreshT = -Infinity;
        lastSunMs = -Infinity;
        if (target.mode) {
          viewState.cameraMode = target.mode;
          focusOverride = null;
        }
        markDirty(35);
        emitCamera(true);
        return;
      }
      if (target.metres !== undefined && track) {
        viewState.metres = Math.max(0, Math.min(track.totalMetres, target.metres));
        viewState.elapsedS = elapsedForMetres(track, viewState.metres);
        const pt = interpolateTrackByTime(track, viewState.elapsedS);
        callbacks.onMetresChange?.(pt.metres, clockAt(pt.metres, pt.timeMs));

        if (target.mode) {
          viewState.cameraMode = target.mode;
          focusOverride = null;
        } else {
          const gnd = terrain ? terrain.sampleElevationM(pt.centerlineLat, pt.centerlineLon) : pt.groundM;
          focusOverride = {
            target: toLocal(pt.centerlineLat, pt.centerlineLon, Math.max(gnd + 80, pt.altM)),
            distM: 3200,
            pitchDeg: 18,
            yawDeg: (pt.courseDeg + 20) % 360
          };
          viewState.cameraMode = 'free';
        }
        markDirty(40);
        emitCamera(true);
        return;
      }
      if (target.mode) {
        viewState.cameraMode = target.mode;
        focusOverride = null;
        markDirty(40);
        emitCamera(true);
      }
    },

    focusPilot() {
      focusOverride = null;
      viewState.cameraMode = isPointMode ? 'overview' : 'chase';
      lastTelemetryNow = 0;
      markDirty(45);
      emitCamera(true);
    },

    resetNorth() {
      detachCamera();
      focusOverride = { target: camTarget.clone(), distM: camDistM, pitchDeg: camPitchDeg, yawDeg: 0 };
      markDirty(25);
      emitCamera(true);
    },

    zoomBy(factor: number) {
      detachCamera();
      camDistM = Math.max(360, Math.min(28_000, camDistM / Math.max(0.2, factor)));
      markDirty(20);
      emitCamera(true);
    },

    stepCamera(dxPx: number, dyPx: number) {
      detachCamera();
      camYawDeg = (camYawDeg - dxPx * 0.35 + 360) % 360;
      const yawR = camYawDeg * RAD;
      const stepM = Math.max(180, camDistM * 0.08);
      camTarget.x += Math.sin(yawR) * (-dyPx * 0.025) * stepM;
      camTarget.z += -Math.cos(yawR) * (-dyPx * 0.025) * stepM;
      markDirty(20);
      emitCamera(true);
    },

    resize() {
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      vw = w;
      vh = h;
      camera.aspect = w / h;
      camera.userData['viewportPx'] = h;
      frameFreeArea();
      renderer.setSize(w, h);
      composer.setSize(w, h);
      markDirty(15);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (--viewers === 0) disposeSharedLiftCaches();
      if (demSyncTimer) clearTimeout(demSyncTimer);
      dom.removeEventListener('contextmenu', onContextMenu);
      cancelAnimationFrame(rafId);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('webglcontextlost', onContextLost);
      dom.removeEventListener('webglcontextrestored', onContextRestored);
      terrain?.dispose();
      spatialWeather.dispose();
      clouds.events.removeEventListener('change', syncCloudBuffers);
      stbn.dispose();
      cloudShape.dispose();
      cloudShapeDetail.dispose();
      cloudTurbulence.dispose();
      precomputeGen.dispose();
      disposeObjectTree(overlayRoot);
      disposeObjectTree(glider);
      tipLeft.geometry.dispose();
      (tipLeft.material as THREE.Material).dispose();
      tipRight.geometry.dispose();
      (tipRight.material as THREE.Material).dispose();
      lightningMesh.geometry.dispose();
      lightningMat.dispose();
      depthOnlyMat.dispose();
      composer.dispose();
      const gl = renderer.getContext();
      // Every sprite shares three's one geometry, which would hold this renderer.
      new THREE.Sprite().geometry.dispose();
      renderer.dispose();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      dom.remove();
      labelLayer.remove();
    }
  };
}
