// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { rasterised } from './raster.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('skips cross-origin stylesheets whose cssRules throw SecurityError', async () => {
  class FakeLayerRule {
    readonly name: string;
    readonly cssText: string;
    constructor(name: string, cssText: string) {
      this.name = name;
      this.cssText = cssText;
    }
  }
  vi.stubGlobal('CSSLayerBlockRule', FakeLayerRule);

  const crossOrigin = {
    get cssRules(): CSSRuleList {
      throw new DOMException('Cannot access rules', 'SecurityError');
    }
  };
  const local = {
    cssRules: [
      new FakeLayerRule('tokens', '@layer tokens { :root { --a: 1; } }'),
      new FakeLayerRule('other', '@layer other { body { color: red; } }')
    ]
  };
  vi.spyOn(document, 'styleSheets', 'get').mockReturnValue([crossOrigin, local] as unknown as StyleSheetList);

  let createdBlob: Blob | null = null;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    createdBlob = blob as Blob;
    return 'blob:test';
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

  class FakeImage {
    width = 20;
    height = 10;
    src = '';
    decode = vi.fn(async () => {});
  }
  vi.stubGlobal('Image', FakeImage);

  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage
  } as unknown as CanvasRenderingContext2D);

  const canvas = await rasterised('<svg width="20" height="10"></svg>', 2);
  expect([canvas.width, canvas.height]).toEqual([40, 20]);
  expect(drawImage).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith('blob:test');
  const svgText = await createdBlob!.text();
  expect(svgText).toContain('@layer tokens');
  expect(svgText).not.toContain('@layer other');
});
