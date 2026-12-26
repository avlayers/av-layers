/** The 3D view: sunlit slopes, wind, lift, clouds, airspace and the flight path, from outside or from launch. */
import './commands.ts';
import { useEffect, useRef, useState } from 'preact/hooks';
import { drawing, path, placed } from '@av/sky/svg';
import { Loading, Svg } from '@av/ui';
import { onBeat } from '../core/frames.ts';
import { onResize } from '../core/size.ts';
import { onCover } from '../parts/pane/index.ts';
import { giveUp, openedView, redraw, setLabels, setNeedle, uncover } from './host.tsx';

function Relief() {
  const box = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = openedView();
    setLabels(labels.current);
    onCover(redraw);
    onResize(redraw);
    if (view.works3d) view.show(box.current!);
    else giveUp('No 3D on this device');
    const stop = onBeat(redraw);
    return () => {
      stop();
      uncover();
      setLabels(null);
    };
  }, []);
  useEffect(redraw);
  return (
    <div class="relief" ref={box}>
      <div class="map-marks" ref={labels} />
      <Loading label="Loading the 3D view" />
    </div>
  );
}
const NORTH = 'M12 2.5l4.5 9.5h-9z';
const SOUTH = 'M12 21.5L7.5 12h9z';
function Compass() {
  const [north, setNorth] = useState(0);
  useEffect(() => {
    setNeedle(setNorth);
    return () => setNeedle(null);
  }, []);
  const needle = placed(
    { x: 12, y: 12, turn: north },
    placed({ x: -12, y: -12 }, path('north', NORTH) + path('south', SOUTH))
  );
  return (
    <button class="fab" data-act="north" aria-label="Turn north up">
      <Svg of={drawing('', { width: 26, height: 26, view: [0, 0, 24, 24] }, needle)} />
    </button>
  );
}
export const reliefParts = { Relief, Compass };
