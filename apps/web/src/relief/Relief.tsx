/** The 3D view: unified `@av/route3d` explorer & fly-along for every V2 3D view (route, launch, glide, map). */
import './commands.ts';
import { useEffect, useState } from 'preact/hooks';
import { drawingParts, path, placed } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { setNeedle } from './bridge.ts';
import { Route3DStage } from './route3d.tsx';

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
    <button class="fab" data-act="north" aria-label="North up">
      <Svg of={drawingParts('', { width: 26, height: 26, view: [0, 0, 24, 24] }, needle)} />
    </button>
  );
}
export const reliefParts = { Relief: Route3DStage, Compass };
