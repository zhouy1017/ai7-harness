import type { NativeWebAbility, NativeWebAbilityState, NativeWebStepRecord, NativeWebUnverifiedPart } from '../../shared/protocol/native-web.js';

export const NATIVE_WEB_ABILITIES = ['search', 'read'] as const satisfies ReadonlyArray<NativeWebAbility>;

/** The code of a step whose whole request brought nothing readable: what its tools did is unknown. */
export const REQUEST_FAILED = 'request-failed';

interface AbilityAttempts {
  offered: boolean;
  /** What the last attempt left open, or `null` when nothing is. */
  open: NativeWebUnverifiedPart['reason'] | null;
  retried: boolean;
  worked: boolean;
  empty: boolean;
}

/**
 * What one unit or claim has tried with the model's own search and reading (ADR 0110 §3): whether an ability's failure still
 * has its one retry, and how the ability stands. Every request of the unit or claim is taken in here, whichever path sent it —
 * a second round, a continuation, a call sent again, a contract retry — so no path has a retry of its own.
 *
 * Only a failure uses the retry. No call, no result and a turn still waiting are none.
 */
export class NativeWebAttempts {
  readonly #of: Readonly<Record<NativeWebAbility, AbilityAttempts>> = {
    search: { offered: false, open: null, retried: false, worked: false, empty: false },
    read: { offered: false, open: null, retried: false, worked: false, empty: false },
  };

  /**
   * Take in one step and return the abilities it tried again. `asked` names those the step was sent for; any other step that
   * calls a failed ability once more has tried it again just the same.
   */
  note(step: Pick<NativeWebStepRecord, 'states' | 'failures'>, asked: ReadonlyArray<NativeWebAbility> = []): NativeWebAbility[] {
    return NATIVE_WEB_ABILITIES.filter((ability) => {
      const state = step.states[ability];
      if (state === undefined) return false;
      const entry = this.#of[ability];
      const silent = state === 'failed' && step.failures.some((failure) => failure.ability === ability && failure.code === REQUEST_FAILED);
      const called = state !== 'not-called' && state !== 'unfinished';
      // The answer to a request sent again after silence is that retry, whether or not it used the tool.
      const again = !entry.retried && entry.open !== null && entry.open !== 'unfinished' && (called || asked.includes(ability) || entry.open === 'no-answer');
      entry.offered = true;
      if (again) entry.retried = true;
      if (state === 'failed' || state === 'partly-failed') entry.open = silent ? entry.open ?? 'no-answer' : 'failed';
      else if (state === 'unfinished') entry.open ??= 'unfinished';
      else if (called || entry.open === 'no-answer') entry.open = null;
      if (state === 'worked' || state === 'partly-failed') entry.worked = true;
      if (state === 'no-results') entry.empty = true;
      return again;
    });
  }

  /** The ability failed and its one retry has not been used. */
  owes(ability: NativeWebAbility): boolean {
    const { open, retried } = this.#of[ability];
    return !retried && (open === 'failed' || open === 'no-answer');
  }

  /** The ability failed again after its retry: it is not offered any more. */
  spent(ability: NativeWebAbility): boolean {
    const { open, retried } = this.#of[ability];
    return retried && (open === 'failed' || open === 'no-answer');
  }

  /** The ability never answered, and its last attempt failed or did not finish. */
  failed(ability: NativeWebAbility): boolean {
    const { open, worked, empty } = this.#of[ability];
    return open !== null && !worked && !empty;
  }

  state(ability: NativeWebAbility): NativeWebAbilityState | null {
    const { offered, open, worked, empty } = this.#of[ability];
    if (!offered) return null;
    if (open !== null) return worked || empty ? 'partly-failed' : open === 'unfinished' ? 'unfinished' : 'failed';
    return worked ? 'worked' : empty ? 'no-results' : 'not-called';
  }

  /** What stays 未能联网核实. */
  get unverified(): Array<Pick<NativeWebUnverifiedPart, 'ability' | 'reason' | 'retried'>> {
    return NATIVE_WEB_ABILITIES.flatMap((ability) => {
      const { open, retried } = this.#of[ability];
      return open === null ? [] : [{ ability, reason: open, retried }];
    });
  }
}
