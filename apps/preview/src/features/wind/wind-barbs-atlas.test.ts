import { expect, it, vi } from 'vitest';
import { DISPLAY_KNOTS_PER_MPS } from '@av/contracts/units';
import { WindBarbAtlas } from './wind-barbs-atlas';

const context = {
  lineCap: '', lineJoin: '', lineWidth: 1, strokeStyle: '', fillStyle: '',
  save() {}, restore() {}, translate() {}, clearRect() {}, beginPath() {}, arc() {}, stroke() {}, fill() {}, moveTo() {}, lineTo() {}, closePath() {}
};
const canvas = () => ({ width: 0, height: 0, getContext: () => context, toDataURL: () => 'data:image/png;base64,' });


it('builds calm, hemisphere, and full-range WMO barb icons without clamping', () => {
  vi.stubGlobal('document', { createElement: canvas });
  vi.stubGlobal('Path2D', class { moveTo() {} lineTo() {} closePath() {} });
  const atlas = new WindBarbAtlas();
  expect(Object.keys(atlas.mapping)).toHaveLength(113);
  expect(atlas.key(0, false)).toBe('calm');
  expect(atlas.key(2.4, false)).toBe('calm');
  expect(atlas.key(2.5, false)).toBe('n5');
  expect(atlas.key(3, false)).toBe('n5');
  expect(atlas.key(8, false)).toBe('n10');
  expect(atlas.key(80 * DISPLAY_KNOTS_PER_MPS, false)).toBe('n155');
  expect(atlas.key(10, true)).toBe('s10');
  const dynamic = atlas.key(300, false);
  expect(dynamic).toBe('dn300');
  expect(atlas.dynamicMapping[dynamic]).toBeDefined();
});

it('keeps the compact atlas plus mipmaps below 3 MiB with the same staff and label anchors', () => {
  vi.stubGlobal('document', { createElement: canvas });
  const atlas = new WindBarbAtlas(2);
  const pixels = [atlas.staticImage, atlas.dynamicImage, atlas.labelImage].reduce((sum, image) => sum + image.width * image.height, 0);
  expect(pixels * 4 * 4 / 3).toBeLessThan(3 * 1024 ** 2);
  expect(atlas.mapping[atlas.key(20, true)]).toMatchObject({ anchorX: 18, anchorY: 54, height: 64 });
  expect(atlas.dynamicMapping[atlas.key(300, false)]).toMatchObject({ anchorX: 18, anchorY: 54, height: 64 });
  expect(atlas.labelMapping[atlas.labelKey('17')]).toMatchObject({ anchorX: 28, anchorY: 0, height: 36 });
});
