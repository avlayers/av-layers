/** The forecast in words, for the message that goes with a shared link: the recipient may not know the symbols. */
import { nameOf, verdictText, type Settled } from '@av/pilot';

interface Told {
  readonly call: Settled;
  /** The reason of the verdict in words, if there is more to say than that of the call. */
  readonly why?: string;
  readonly place: string;
  readonly time: string;
  readonly facts: readonly string[];
}
export const whyOf = ({ call, why }: Pick<Told, 'call' | 'why'>): string => why || nameOf(call.reason);
/** `Elfer, Thu 13, 13:00: In limits. Limits: wind 25, gusts 32 km/h.` */
export function sentence(told: Told): string {
  const { call, place, time, facts } = told;
  return `${[`${place}, ${time}: ${verdictText(call.verdict, whyOf(told))}`, ...facts].join('. ')}.`;
}
