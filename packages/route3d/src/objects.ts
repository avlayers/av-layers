/** Core 3D geometry builders for `@av/route3d`: glider, flight ribbon, airspace walls, turnpoints, glide ribbon & lightning. */
import * as THREE from 'three';
import { overlayColor, TERRAIN_EXAG } from './badges.ts';
import type {
  Route3DAirspaceKind,
  Route3DAirspaceZone,
  Route3DGlideSample,
  Route3DSample,
  Route3DTurnpoint,
  Route3DVerdict
} from './contract.ts';
import { interpolateSample, type BuiltTrack } from './track.ts';
import type { ToLocalFn } from './wind-field.ts';

export { TERRAIN_EXAG };
export {
  buildLiftEnvelopeGroup,
  buildNearbyPeakCircles,
  buildPointColumnVisual,
  type LiftEnvelopeVisual,
  type PointColumnVisual
} from './lift-visuals.ts';
export {
  buildRouteWindArrows,
  buildWindSilkSystem,
  type WindArrowsVisual,
  type WindSilkSystem
} from './wind-field.ts';

export function buildGliderMesh(): THREE.Group {
  const group = new THREE.Group();
  const spanSegs = 22;
  const chordSegs = 4;
  const span = 12.2;
  const chord = 3.2;
  const archHeight = 2.65;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const cCenter = overlayColor('#ff6b2b');
  const cMid = overlayColor('#fff8f0');
  const cTip = overlayColor('#38bdf8');

  for (let i = 0; i <= spanSegs; i++) {
    const u = (i / spanSegs) * 2 - 1;
    const theta = u * 1.08;
    const x = Math.sin(theta) * (span * 0.54);
    const yArch = Math.cos(theta) * archHeight - archHeight * 0.35;
    const localChord = chord * (0.55 + 0.45 * Math.cos(u * Math.PI * 0.5));
    const sweepBack = Math.abs(u) * 0.9;
    for (let j = 0; j <= chordSegs; j++) {
      const v = j / chordSegs;
      const z = -localChord * 0.5 + v * localChord + sweepBack;
      const camber = Math.sin(v * Math.PI) * 0.42;
      positions.push(x, yArch + camber + 3.4, z);
      const col = Math.abs(u) > 0.72 ? cTip : v < 0.34 ? cMid : cCenter;
      colors.push(col.r, col.g, col.b);
    }
  }
  for (let i = 0; i < spanSegs; i++) {
    for (let j = 0; j < chordSegs; j++) {
      const a = i * (chordSegs + 1) + j;
      const b = a + 1;
      const c = (i + 1) * (chordSegs + 1) + j;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  group.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })));

  const linePts: number[] = [];
  for (const u of [-0.82, -0.46, -0.16, 0.16, 0.46, 0.82]) {
    const theta = u * 1.08;
    const x = Math.sin(theta) * (span * 0.54);
    const y = Math.cos(theta) * archHeight - archHeight * 0.35 + 3.4;
    linePts.push(x, y, 0, 0, 0.3, 0.15);
  }
  const lGeo = new THREE.BufferGeometry();
  lGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePts, 3));
  group.add(new THREE.LineSegments(lGeo, new THREE.LineBasicMaterial({ color: overlayColor(0xf1f5f9), transparent: true, opacity: 0.78 })));

  const podGeo = new THREE.CapsuleGeometry(0.45, 1.5, 6, 10);
  podGeo.rotateX(Math.PI / 2);
  group.add(new THREE.Mesh(podGeo, new THREE.MeshBasicMaterial({ color: overlayColor(0x0f172a) })));
  return group;
}

/** The flight path in its verdict colours, with a veil down to the ground. */
export function buildFlightRibbonGroup(
  track: BuiltTrack,
  toLocal: ToLocalFn,
  verdictPalette: Readonly<Record<Route3DVerdict, string>>
): THREE.Group {
  const group = new THREE.Group();
  const pts = track.points;
  if (pts.length < 2) return group;

  const stride = Math.max(1, Math.floor(pts.length / 720));
  const sampled = pts.filter((_, i) => i % stride === 0 || i === pts.length - 1);

  const rPos: number[] = [];
  const rCol: number[] = [];
  const rIdx: number[] = [];
  const cPos: number[] = [];
  const cCol: number[] = [];
  const cFrac: number[] = [];
  const cIdx: number[] = [];
  const plumbPts: number[] = [];
  const plumbCol: number[] = [];

  const colorMap: Record<Route3DVerdict, THREE.Color> = {
    ok: overlayColor(verdictPalette.ok),
    care: overlayColor(verdictPalette.care),
    no: overlayColor(verdictPalette.no),
    nolift: overlayColor(verdictPalette.nolift),
    unknown: overlayColor(verdictPalette.unknown)
  };

  let lastPlumbM = -10_000;
  const plumbStepM = Math.max(1600, Math.min(4500, track.totalMetres / 14));

  for (let i = 0; i < sampled.length; i++) {
    const pt = sampled[i]!;
    const air = toLocal(pt.lat, pt.lon, pt.altM);
    const gnd = toLocal(pt.lat, pt.lon, pt.groundM);
    const col = colorMap[pt.verdict];
    const perp = (pt.headingDeg + 90) * THREE.MathUtils.DEG2RAD;
    const hw = pt.phase === 'thermal' || pt.phase === 'dwell' ? 12 : 16;
    const ox = Math.sin(perp) * hw;
    const oz = -Math.cos(perp) * hw;

    rPos.push(air.x - ox, air.y, air.z - oz, air.x + ox, air.y, air.z + oz);
    rCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
    cPos.push(air.x, air.y, air.z, gnd.x, gnd.y, gnd.z);
    cCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
    cFrac.push(1.0, 0.0);

    if (pt.metres - lastPlumbM >= plumbStepM) {
      lastPlumbM = pt.metres;
      plumbPts.push(air.x, air.y, air.z, gnd.x, gnd.y, gnd.z);
      plumbCol.push(col.r, col.g, col.b, col.r, col.g, col.b);
    }

    if (i > 0) {
      const b = (i - 1) * 2;
      rIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
      cIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }

  const rGeo = new THREE.BufferGeometry();
  rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rGeo.setAttribute('color', new THREE.Float32BufferAttribute(rCol, 3));
  rGeo.setIndex(rIdx);
  group.add(
    new THREE.Mesh(
      rGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          attribute vec3 color;
          varying vec3 vColor;
          varying vec3 vWorldPos;
          void main() {
            vColor = color;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vColor;
          varying vec3 vWorldPos;
          void main() {
            float nearFade = smoothstep(140.0, 420.0, distance(vWorldPos, cameraPosition));
            if (nearFade < 0.2) discard;
            gl_FragColor = vec4(vColor, 0.94 * nearFade);
            #include <colorspace_fragment>
          }
        `
      })
    )
  );

  const cGeo = new THREE.BufferGeometry();
  cGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
  cGeo.setAttribute('color', new THREE.Float32BufferAttribute(cCol, 3));
  cGeo.setAttribute('aFrac', new THREE.Float32BufferAttribute(cFrac, 1));
  cGeo.setIndex(cIdx);
  group.add(
    new THREE.Mesh(
      cGeo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          attribute vec3 color;
          attribute float aFrac;
          varying vec3 vColor;
          varying float vFrac;
          varying vec3 vWorldPos;
          void main() {
            vColor = color;
            vFrac = aFrac;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vColor;
          varying float vFrac;
          varying vec3 vWorldPos;
          void main() {
            float nearFade = smoothstep(320.0, 950.0, distance(vWorldPos, cameraPosition));
            float verticalFade = smoothstep(0.18, 1.0, vFrac);
            float a = 0.14 * verticalFade * verticalFade * nearFade;
            if (a < 0.008) discard;
            gl_FragColor = vec4(vColor, a);
            #include <colorspace_fragment>
          }
        `
      })
    )
  );

  if (plumbPts.length > 0) {
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.Float32BufferAttribute(plumbPts, 3));
    pGeo.setAttribute('color', new THREE.Float32BufferAttribute(plumbCol, 3));
    group.add(new THREE.LineSegments(pGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.36, depthWrite: false })));
  }

  return group;
}

/** Airspace walls and outlines in the host's class colours. */
export function buildAirspaceGroup(
  zones: readonly Route3DAirspaceZone[],
  toLocal: ToLocalFn,
  sampleElevM: (lat: number, lon: number) => number | null,
  palette: Readonly<Record<Route3DAirspaceKind, string>>
) {
  const group = new THREE.Group();
  let partial = false;
  const MAX_ALT = 4800;

  for (const zone of zones) {
    if (!zone.floorAgl && zone.floorM >= MAX_ALT) continue;
    const wallCol = new THREE.Color(palette[zone.kind] ?? '#3b82f6');
    const edgeCol = overlayColor(palette[zone.kind] ?? '#3b82f6');
    const wallPos: number[] = [];
    const wallIdx: number[] = [];
    const edgePts: number[] = [];
    let isAboveGround = false;

    for (const ring of zone.rings) {
      if (ring.length < 3) continue;
      let connected = false;
      for (const [lon, lat] of ring) {
        const elevation = sampleElevM(lat, lon);
        if (elevation === null && (zone.floorAgl || zone.ceilingAgl)) {
          partial = true;
          connected = false;
          continue;
        }
        const gnd = elevation ?? zone.floorM;
        const low = Math.max(gnd, zone.floorAgl ? gnd + zone.floorM : zone.floorM);
        const high = Math.max(low, Math.min(MAX_ALT, zone.ceilingAgl ? gnd + zone.ceilingM : zone.ceilingM));
        if (high > low) isAboveGround = true;
        const pLo = toLocal(lat, lon, low);
        const pHi = toLocal(lat, lon, high);
        wallPos.push(pLo.x, pLo.y, pLo.z, pHi.x, pHi.y, pHi.z);

        if (connected) {
          const b = wallPos.length / 3 - 4;
          wallIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
          edgePts.push(
            wallPos[b * 3]!, wallPos[b * 3 + 1]!, wallPos[b * 3 + 2]!, pLo.x, pLo.y, pLo.z,
            wallPos[(b + 1) * 3]!, wallPos[(b + 1) * 3 + 1]!, wallPos[(b + 1) * 3 + 2]!, pHi.x, pHi.y, pHi.z
          );
        }
        connected = true;
      }
    }

    if (!isAboveGround) continue;
    if (wallIdx.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
      geo.setIndex(wallIdx);
      group.add(
        new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({
            color: wallCol,
            transparent: true,
            opacity: zone.kind === 'nogo' || zone.kind === 'danger' ? 0.24 : 0.16,
            depthWrite: false,
            side: THREE.DoubleSide
          })
        )
      );
    }
    if (edgePts.length > 0) {
      const eGeo = new THREE.BufferGeometry();
      eGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgePts, 3));
      group.add(new THREE.LineSegments(eGeo, new THREE.LineBasicMaterial({ color: edgeCol, transparent: true, opacity: 0.78 })));
    }
  }

  return { group, partial };
}

export function buildTurnpointGroup(
  turnpoints: readonly Route3DTurnpoint[],
  samples: readonly Route3DSample[],
  toLocal: ToLocalFn,
  verdictPalette: Readonly<Record<Route3DVerdict, string>>
): THREE.Group {
  const group = new THREE.Group();
  for (let i = 0; i < turnpoints.length; i++) {
    const tp = turnpoints[i]!;
    const s = interpolateSample(samples, tp.metres);
    const topAlt = Math.max(tp.groundM + 550, s.altM + 160);
    const bot = toLocal(tp.lat, tp.lon, tp.groundM);
    const top = toLocal(tp.lat, tp.lon, topAlt);
    const col = overlayColor(i === 0 ? verdictPalette.ok : i === turnpoints.length - 1 ? '#f97316' : '#38bdf8');

    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute([bot.x, bot.y, bot.z, top.x, top.y, top.z], 3));
    group.add(new THREE.Line(mGeo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.72 })));

    const cap = new THREE.Mesh(new THREE.OctahedronGeometry(38, 0), new THREE.MeshBasicMaterial({ color: col }));
    cap.position.copy(top);
    group.add(cap);
  }
  return group;
}

/** 3D Glide Path Ribbon + Altitude Curtain (for V1/V2 point glide reach checks). */
export function buildGlideRibbonGroup(
  glidePath: readonly Route3DGlideSample[],
  toLocal: ToLocalFn,
  colorHex: string
): THREE.Group {
  const group = new THREE.Group();
  if (glidePath.length < 2) return group;

  const col = overlayColor(colorHex);
  const litCol = new THREE.Color(colorHex);
  const rPos: number[] = [];
  const rIdx: number[] = [];
  const cPos: number[] = [];
  const cIdx: number[] = [];

  for (let i = 0; i < glidePath.length; i++) {
    const pt = glidePath[i]!;
    const air = toLocal(pt.lat, pt.lon, pt.altM);
    const gnd = toLocal(pt.lat, pt.lon, pt.groundM);
    const next = glidePath[Math.min(glidePath.length - 1, i + 1)]!;
    const prev = glidePath[Math.max(0, i - 1)]!;
    const dx = next.lon - prev.lon;
    const dy = next.lat - prev.lat;
    const len = Math.hypot(dx, dy) || 1;
    const ox = (-dy / len) * 16;
    const oz = (-dx / len) * 16;

    rPos.push(air.x - ox, air.y, air.z - oz, air.x + ox, air.y, air.z + oz);
    cPos.push(air.x, air.y, air.z, gnd.x, gnd.y, gnd.z);
    if (i > 0) {
      const b = (i - 1) * 2;
      rIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
      cIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }

  const rGeo = new THREE.BufferGeometry();
  rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rGeo.setIndex(rIdx);
  group.add(new THREE.Mesh(rGeo, new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide })));

  const cGeo = new THREE.BufferGeometry();
  cGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
  cGeo.setIndex(cIdx);
  group.add(new THREE.Mesh(cGeo, new THREE.MeshBasicMaterial({ color: litCol, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide })));

  return group;
}

export function buildLightningMesh(): { readonly mesh: THREE.Mesh; readonly mat: THREE.MeshBasicMaterial } {
  const MAX_LSEGS = 44;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MAX_LSEGS * 4 * 3), 3));
  const idx = new Uint16Array(MAX_LSEGS * 6);
  for (let s = 0; s < MAX_LSEGS; s++) {
    const b = s * 4;
    idx[s * 6] = b; idx[s * 6 + 1] = b + 2; idx[s * 6 + 2] = b + 1;
    idx[s * 6 + 3] = b + 1; idx[s * 6 + 4] = b + 2; idx[s * 6 + 5] = b + 3;
  }
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xe0f2fe), side: THREE.DoubleSide, toneMapped: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  return { mesh, mat };
}
