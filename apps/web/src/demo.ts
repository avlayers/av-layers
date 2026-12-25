/** The app on an invented week in a real region: no server, no tiles. For screenshots, tests in a browser and the offline demo. Never part of the live app. */
import { createSheet, type SheetData } from '@av/map';
import { xy } from '@av/pilot';
import {
  createSampleFeed,
  heightsFrom,
  ROUTES,
  sampleLand,
  type SampleAssets,
  type SampleFeed,
  type SampleMap,
  type SampleOptions,
  type SampleValleys
} from '@av/sample';
import groundUrl from '@av/sample/ground.png?url';
import mapUrl from '@av/sample/map.json?url';
import valleyUrl from '@av/sample/valley.json?url';
import { start } from './app.ts';
import { render } from './core/frames.ts';
import { act, isCommand } from './core/run.ts';
import { S } from './core/state.ts';
import './styles/index.css';

async function greyOf(url: string): Promise<Uint8Array> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), {
    width: image.naturalWidth,
    height: image.naturalHeight
  });
  const c = canvas.getContext('2d', { willReadFrequently: true })!;
  c.drawImage(image, 0, 0);
  const { data } = c.getImageData(0, 0, canvas.width, canvas.height);
  const grey = new Uint8Array(data.length / 4);
  for (let i = 0; i < grey.length; i++) grey[i] = data[i * 4]!;
  return grey;
}
async function loadSample(): Promise<SampleAssets> {
  const json = async (url: string): Promise<unknown> => (await fetch(url)).json();
  const [grey, map, valleys] = await Promise.all([greyOf(groundUrl), json(mapUrl), json(valleyUrl)]);
  return { heights: heightsFrom(grey), map: map as SampleMap, valleys: valleys as SampleValleys };
}
/** Runs the app on the sample. `pictures` adds finer relief where the host has some. Scripts that drive it find what they need under `windmark`. @public (demo.html) */
export async function startDemo(
  root: HTMLElement,
  options: Omit<SampleOptions, 'assets'> = {},
  pictures?: SheetData['pictures']
): Promise<SampleFeed> {
  const assets = await loadSample();
  const feed = createSampleFeed({ assets, ...options });
  S.routes = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
  start({
    root,
    feed,
    ground: async look => {
      const sheet = createSheet({ ...sampleLand(assets), ...(pictures ? { pictures } : {}) });
      sheet.look(look);
      return sheet;
    }
  });
  Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
  return feed;
}
