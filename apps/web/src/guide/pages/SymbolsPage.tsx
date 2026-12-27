/** The verdicts, the time bar, and every number of the app with its calculation. */
import type { ComponentType } from 'preact';
import { REASONS, VERDICTS } from '@av/pilot';
import { rose, shapes } from '@av/sky';
import { path } from '@av/sky/svg';
import { Icon, markSvg, Svg, type MarkKind } from '@av/ui';
import { hasRegion } from '../../core/bars.ts';
import { format } from '../../core/format.ts';
import { wing } from '../../paint/wing.ts';
import { ClimbRate } from '../../parts/Climb.tsx';
import { flownPath } from '../../route/way.ts';
import { Art, Line, Sign, Text } from '../parts.tsx';
import { BAR, CALLS, NUMBERS, ON_MAP, WARNINGS, type NumberId } from '../words.ts';

const Call = ({ kind, isSoft }: { readonly kind: MarkKind; readonly isSoft?: boolean }) => (
  <Svg of={markSvg(kind, 'lg', { soft: isSoft })} />
);
const Calls = () => (
  <>
    <h2>Verdicts</h2>
    {(['ok', 'care', 'no'] as const).map(verdict => (
      <Line key={verdict} sign={<Call kind={verdict} />} title={VERDICTS[verdict]} of={CALLS[verdict]} />
    ))}
    <Line sign={<Call kind="ok" isSoft />} title="Incomplete" of={CALLS.soft} />
    <Line sign={<Call kind="unknown" />} title={VERDICTS.unknown} of={CALLS.unknown} />
    <h2>Limiting factors</h2>
    <Warnings />
  </>
);
const Warnings = () => (
  <ul class="guide-signs">
    {WARNINGS.map(reason => (
      <li key={reason}>
        <Icon id={REASONS[reason].icon} />
        {REASONS[reason].name}
      </li>
    ))}
  </ul>
);
const HILLS =
  path('hill', 'M2 27V23C12 22 18 10 28 8V27Z', { lift: '2' }) +
  path('hill', 'M28 27V8C34 5 40 5 46 8V27Z', { lift: '3' }) +
  path('hill', 'M46 27V8C54 10 60 21 70 23V27Z', { lift: '1' });
const LINE =
  path('verdict-line', 'M2 15H24', { verdict: 'ok' }) +
  path('verdict-line', 'M25 15H47', { verdict: 'care' }) +
  path('verdict-line', 'M48 15H70', { verdict: 'no' });
const BETTER = path('day-turn', 'M-4.5 3.5h9L0 -3.5z');
const TimeBar = () => (
  <>
    <h2>Timeline</h2>
    <Line sign={<Art w={72} h={30} of={HILLS} />} title="Lift" of={BAR.hill} />
    <Line sign={<Art w={72} h={30} of={LINE} />} title="Launch" of={BAR.line} />
    <Text of={hasRegion() ? ON_MAP.all : ON_MAP.one} isHow />
    <Line
      sign={
        <b class="guide-number">
          Sat
          <Art w={12} h={9} from={[-6, -4.5]} of={BETTER} />
        </b>
      }
      title="Trend"
      of={BAR.turned}
    />
  </>
);

const Curve = ({ name }: { readonly name: 'temperature' | 'dew' }) => (
  <Art w={34} h={10} of={path(`curve ${name}`, 'M2 5H32')} />
);
/** Good from the north-east to the south-east. */
const EASTERLY = [0, 2, 2, 2, 0, 0, 0, 0];
const CLIMBS = flownPath([
  [2, 24],
  [2, 6],
  [30, 20],
  [30, 6],
  [62, 22]
]);
const SIGNS: Readonly<Record<NumberId, ComponentType>> = {
  wind: () => (
    <b class="guide-number">
      8<small>19</small>
    </b>
  ),
  from: () => <Art w={48} h={48} of={rose(24, 24, 19, { sectors: EASTERLY, wind: { speed: 5, from: 70 } })} />,
  aloft: () => <Sign id="aloft" />,
  top: () => <b class="guide-number">{format().height(2700)}</b>,
  jump: () => <Sign id="shear" />,
  climb: () => <ClimbRate climb={2.4} />,
  base: () => <Art w={40} h={26} of={shapes.cloud(20, 22, 32, 15, { seed: 3 })} />,
  freeze: () => <Art w={30} h={30} from={[-15, -15]} of={shapes.flake(0, 0, 11)} />,
  get: () => <Art w={40} h={30} from={[-20, -20]} of={wing(1.7)} />,
  need: () => <Sign id="flag" />,
  tight: () => <b class="guide-number">130</b>,
  flown: () => <Art w={64} h={30} of={path('route-line', CLIMBS)} />,
  along: () => <b class="guide-number">−3</b>,
  models: () => <Sign id="models" />,
  runs: () => <Sign id="history" />,
  temperature: () => <Curve name="temperature" />,
  dew: () => <Curve name="dew" />,
  trigger: () => <Sign id="thermo" />
};
export const SymbolsPage = () => (
  <>
    <Calls />
    <TimeBar />
    {NUMBERS.map(([heading, rows]) => (
      <section key={heading} data-part={heading}>
        <h2>{heading}</h2>
        {rows.map(([id, title, ...entry]) => {
          const Picture = SIGNS[id];
          return <Line key={id} sign={<Picture />} title={title} of={entry} />;
        })}
      </section>
    ))}
  </>
);
