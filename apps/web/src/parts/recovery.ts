/** Inputs that can recover a failed render. Clock ticks and unrelated feed updates keep the fallback in place. */
import { feed, S } from '@av/state';

let attempt = 0;
export function retryFailedParts(): void {
  attempt++;
}

export const recoveryInputs = () => [attempt, feed(), S.model, S.pane, S.page, S.site?.id, S.relief] as const;
