import type { AerialPerspectiveEffect } from '@takram/three-atmosphere';
import type { CloudsEffect } from '@takram/three-clouds';
import type { EffectComposer } from 'postprocessing';
import * as THREE from 'three';

/** Let the terrain show through nearby cloud. Distant clouds and their shadows keep the forecast density. */
const CLOUD_FADE_M = 1000;
const IN_CLOUD_SHARE = 0.3;

/** Submit the four fullscreen programs while the atmosphere prepares. The first draw still checks the shaders. */
export function linkClouds(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  scene: THREE.Scene,
  clouds: CloudsEffect
): void {
  let geometry: THREE.BufferGeometry | undefined;
  try {
    // After the first cloud draw, Takram owns a cached shadow size across quality and context changes.
    if (clouds.atmosphereOverlay || !renderer.extensions.has('KHR_parallel_shader_compile')) return;
    const { shadow, shadowPass, cloudsPass } = clouds;
    const { width, height } = shadow.mapSize;
    shadowPass.setSize(width, height, shadow.cascadeCount);
    cloudsPass.setShadowSize(width, height, shadow.cascadeCount);
    const { currentMaterial, resolveMaterial } = cloudsPass;
    geometry = new THREE.BufferGeometry();
    const quad = new THREE.Mesh(geometry, [
      shadowPass.currentMaterial, shadowPass.resolveMaterial, currentMaterial, resolveMaterial
    ]);
    // Three's compile skips the camera and lighting switches Takram normally sets as it draws.
    currentMaterial.copyCameraSettings(camera);
    currentMaterial.onBeforeRender(renderer, scene, camera, quad.geometry, quad, new THREE.Group());
    renderer.compile(quad, camera, scene);
  } catch {
    // If submission fails, the regular draw still compiles and reports shader errors.
  } finally {
    geometry?.dispose();
  }
}

export function connectClouds(
  renderer: THREE.WebGLRenderer,
  composer: Pick<EffectComposer, 'inputBuffer'>,
  clouds: CloudsEffect,
  aerial: AerialPerspectiveEffect,
  softenCloud: { value: boolean }
): () => void {
  // The hit includes everything behind it. Never thin it at launch or when fog (fourth channel) is present.
  const material = clouds.cloudsPass.currentMaterial;
  Object.assign(material.uniforms, { softenCloud });
  material.fragmentShader = 'uniform bool softenCloud;\n' + material.fragmentShader.replace(
    'applyAerialPerspective(cameraPosition, frontPosition, shadowLength, color);',
    `$&
      if (softenCloud && densityScales.w == 0.0)
        color *= mix(${IN_CLOUD_SHARE}, 1.0, smoothstep(0.0, ${CLOUD_FADE_M}.0, frontDepth));`
  );
  const sync = () => {
    aerial.overlay = clouds.atmosphereOverlay;
    aerial.shadow = clouds.atmosphereShadow;
    aerial.shadowLength = clouds.atmosphereShadowLength;
    // Takram checks one changed buffer per update. Apply each as it arrives so the first composition has all three.
    aerial.update(renderer, composer.inputBuffer);
  };
  clouds.events.addEventListener('change', sync);
  return () => clouds.events.removeEventListener('change', sync);
}
