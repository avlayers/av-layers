/** Asks for the limits that verdicts are checked against. It comes once, with the first open launch. */
import { format } from '../../core/format.ts';
import { Kinds } from './limits.tsx';

export const Ask = () => (
  <section class="ask" data-card aria-label="Your limits">
    <h2>
      Your limits <small>Wind, {format().units.wind}</small>
    </h2>
    <Kinds hasWind />
  </section>
);
