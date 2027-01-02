import { AerialPerspectiveEffect } from '@takram/three-atmosphere';
import { CloudsEffect } from '@takram/three-clouds';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { connectClouds, linkClouds } from './clouds.ts';

/** Exercise the real passes and shader variants. Only the GPU submission is stubbed. */
function firstDraw(quality: 'medium' | 'low' | 'high', parallel = true) {
  const camera = new THREE.PerspectiveCamera(52, 1.6, 12, 290_000);
  camera.position.x = 6_380_000;
  const scene = new THREE.Scene();
  const clouds = new CloudsEffect(camera);
  clouds.qualityPreset = quality;
  clouds.lightShafts = quality !== 'low';
  clouds.shadow.cascadeCount = quality === 'low' ? 1 : 2;
  clouds.sunDirection.set(1, 0, 0);
  clouds.setSize(1280, 800);
  const aerial = new AerialPerspectiveEffect(camera);
  const inputBuffer = new THREE.WebGLRenderTarget();
  const variants = (materials: THREE.ShaderMaterial[]) => materials.map(m => [m.uuid, JSON.stringify(m.defines)]);
  const compile = vi.fn((mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial[]>) => variants(mesh.material));
  const renderer = { compile, extensions: { has: () => parallel }, capabilities: {} } as unknown as THREE.WebGLRenderer;
  const { shadowPass, cloudsPass } = clouds;
  const passes = [shadowPass.currentPass, shadowPass.resolvePass, cloudsPass.currentPass, cloudsPass.resolvePass];
  for (const pass of passes) {
    vi.spyOn(pass, 'render').mockImplementation(() => {
      const mesh = new THREE.Mesh(undefined, pass.fullscreenMaterial);
      mesh.material.onBeforeRender(renderer, scene, camera, mesh.geometry, mesh, new THREE.Group());
    });
  }
  const softenCloud = { value: false };
  const disconnect = connectClouds(renderer, { inputBuffer }, clouds, aerial, softenCloud);
  linkClouds(renderer, camera, scene, clouds);
  const draw = () => {
    clouds.update(renderer, inputBuffer);
    aerial.update(renderer, inputBuffer);
    return [...aerial.defines];
  };
  const first = draw();
  const drawn = variants(passes.map(pass => pass.fullscreenMaterial as THREE.ShaderMaterial));
  const settled = draw();
  const final = draw();
  return { compile, drawn, first, settled, final, clouds, aerial, camera, renderer, scene, draw, disconnect, softenCloud };
}

it.each(['low', 'medium', 'high'] as const)('submits only the first %s cloud and shadow programs', quality => {
  const { compile, drawn, first, final } = firstDraw(quality);
  expect(first).toEqual(final);
  expect(new Map(first).has('HAS_SHADOW_LENGTH')).toBe(quality !== 'low');
  expect(compile).toHaveBeenCalledOnce();
  expect(compile.mock.results[0].value).toEqual(drawn);
});

it('composes all buffers from the first frame even without parallel linking', () => {
  const { compile, first, settled, final } = firstDraw('medium', false);
  expect(compile).not.toHaveBeenCalled();
  expect(new Map(final).get('HAS_SHADOW_LENGTH')).toBe('1');
  expect(first).toEqual(final);
  expect(settled).toEqual(final);
});

it('softens nearby cloud in the view pass and keeps layer and shadow densities through a climb', () => {
  const { camera, clouds, draw, softenCloud } = firstDraw('medium');
  const view = clouds.cloudsPass.currentMaterial;
  const shadow = clouds.shadowPass.currentMaterial;
  // Guard the insertion point in Takram's shader on dependency upgrades.
  expect(view.fragmentShader).toMatch(/if \(softenCloud && densityScales\.w == 0\.0\)\s+color \*= mix\(.+frontDepth\)/);
  expect(view.uniforms).toHaveProperty('softenCloud', { value: false });
  softenCloud.value = true;
  expect(shadow.fragmentShader).not.toContain('color *= mix(');
  const low = clouds.cloudLayers[0]!;
  const forecast = clouds.cloudLayers.map(layer => layer.densityScale);
  for (const aboveBaseM of [-300, -50, 0, low.height / 2, low.height, 0, -300]) {
    camera.position.x = 6_378_137 + low.altitude + aboveBaseM;
    draw();
    expect(view.uniforms).toHaveProperty('softenCloud', { value: true });
    expect(view.uniforms.densityScales.value.toArray()).toEqual(forecast);
    expect(shadow.uniforms.densityScales.value.toArray()).toEqual(forecast);
  }
});

it('releases the temporary geometry and can retry on a restored context', () => {
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  const clouds = new CloudsEffect(camera);
  clouds.setSize(1280, 800);
  const disposed = vi.fn();
  const compile = vi.fn((mesh: THREE.Mesh) => {
    mesh.geometry.addEventListener('dispose', disposed);
    if (compile.mock.calls.length === 1) throw new Error('context lost');
  });
  const renderer = { compile, extensions: { has: () => true }, capabilities: {} } as unknown as THREE.WebGLRenderer;
  linkClouds(renderer, camera, scene, clouds);
  expect(disposed).toHaveBeenCalledOnce();
  linkClouds(renderer, camera, scene, clouds);
  expect(compile).toHaveBeenCalledTimes(2);
  expect(disposed).toHaveBeenCalledTimes(2);
});

it('stops updating aerial buffers on close', () => {
  const { disconnect, clouds, aerial } = firstDraw('medium');
  const update = vi.spyOn(aerial, 'update');
  disconnect();
  clouds.events.dispatchEvent({ type: 'change' });
  expect(update).not.toHaveBeenCalled();
});

it('keeps shadow cascades aligned when quality changes during context restoration', () => {
  const { clouds, camera, renderer, scene, draw } = firstDraw('medium');
  // Low at restoration, back to Medium before the next draw.
  clouds.shadow.cascadeCount = 1;
  linkClouds(renderer, camera, scene, clouds);
  clouds.shadow.cascadeCount = 2;
  const frame = draw();
  expect(new Map(frame).get('SHADOW_CASCADE_COUNT')).toBe('2');
  expect(clouds.shadowPass.currentMaterial.cascadeCount).toBe(2);
  expect(clouds.cloudsPass.currentMaterial.shadowCascadeCount).toBe(2);
});
