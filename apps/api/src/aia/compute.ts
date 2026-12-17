/** AIA G702/G703 arithmetic for one pay application. All money is whole cents so nothing drifts. */

export const toCents = (v: string | number): number => Math.round(Number(v) * 100);
export const fromCents = (c: number): string => (c / 100).toFixed(2);

export interface AiaLineInput {
  sovLineId: number;
  description: string;
  scheduledCents: number;
  /** Work and stored materials billed on earlier, live applications. */
  priorCents: number;
  workCents: number;
  storedCents: number;
}

export interface AiaPrior {
  /** Retainage released on earlier applications. */
  releasedCents: number;
  /** Retainage held after the last live application. */
  heldCents: number;
}

export interface AiaResult {
  lines: (AiaLineInput & {
    thisPeriodCents: number;
    completedToDateCents: number;
    balanceCents: number;
  })[];
  thisPeriodCents: number;
  grossToDateCents: number;
  retainageEarnedCents: number;
  releaseCents: number;
  retainageHeldCents: number;
  /** Change in retainage held by this application (positive = more held back). */
  retainageChangeCents: number;
  currentDueCents: number;
  errors: string[];
}

/**
 * Figures for an application. Retainage held is the retainage rate on everything completed to date, less what has already
 * been released. Current payment due is the gross billed to date less retainage held less what earlier applications
 * already certified, which equals this period's work less the change in retainage held.
 */
export function computeApplication(
  lines: AiaLineInput[],
  retainagePct: number,
  prior: AiaPrior,
  releaseCents: number,
): AiaResult {
  const errors: string[] = [];
  const out = lines.map((l) => {
    const thisPeriod = l.workCents + l.storedCents;
    const completed = l.priorCents + thisPeriod;
    if (completed > l.scheduledCents)
      errors.push(
        `"${l.description}" would be billed ${fromCents(completed)} to date, more than its scheduled value of ${fromCents(l.scheduledCents)}`,
      );
    return {
      ...l,
      thisPeriodCents: thisPeriod,
      completedToDateCents: completed,
      balanceCents: l.scheduledCents - completed,
    };
  });
  const thisPeriod = out.reduce((s, l) => s + l.thisPeriodCents, 0);
  const gross = out.reduce((s, l) => s + l.completedToDateCents, 0);
  const earned = Math.round((gross * retainagePct) / 100);
  const stillHeldBeforeRelease = Math.max(0, earned - prior.releasedCents);
  if (releaseCents > stillHeldBeforeRelease)
    errors.push(
      `Only ${fromCents(stillHeldBeforeRelease)} of retainage is held, so ${fromCents(releaseCents)} cannot be released`,
    );
  const held = Math.max(0, stillHeldBeforeRelease - releaseCents);
  const change = held - prior.heldCents;
  return {
    lines: out,
    thisPeriodCents: thisPeriod,
    grossToDateCents: gross,
    retainageEarnedCents: earned,
    releaseCents,
    retainageHeldCents: held,
    retainageChangeCents: change,
    currentDueCents: thisPeriod - change,
    errors,
  };
}
