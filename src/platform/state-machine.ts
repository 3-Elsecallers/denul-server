import { AppError } from './errors.js';

/**
 * Declarative state machines for lifecycle entities (spec 000 §3.3, domain-model.md §4).
 *
 * This is the pure part only: which transitions exist and which statuses each one accepts.
 * The owning module's repo does the database part (row lock, status update, history row) and
 * its service does guards and side effects, explicitly. Transition IDs match domain-model.md
 * (A1, A2, …) so code and docs can be cross-referenced with grep.
 */

export interface TransitionSpec<S extends string> {
  /** Status(es) the entity must be in; `null` = the transition creates the entity. */
  from: S | null | readonly S[];
  to: S;
}

export class IllegalTransitionError extends AppError {
  readonly entity: string;
  readonly transition: string;
  readonly fromStatus: string | null;

  constructor(entity: string, transition: string, fromStatus: string | null) {
    super(
      'illegal_transition',
      `This ${entity} can't be changed that way in its current state`,
      409,
    );
    this.entity = entity;
    this.transition = transition;
    this.fromStatus = fromStatus;
  }
}

export interface StateMachine<S extends string, T extends string> {
  readonly entity: string;
  readonly statuses: readonly S[];
  readonly transitions: Readonly<Record<T, TransitionSpec<S>>>;
  /** Target status of `transition` from `current`; throws IllegalTransitionError if not allowed. */
  next(current: S | null, transition: T): S;
  can(current: S | null, transition: T): boolean;
  /** Transitions allowed from `current`. */
  allowedFrom(current: S | null): T[];
  /** Every (status, transition) pair that must be rejected. Drives exhaustive illegal-transition tests. */
  illegalPairs(): { from: S | null; transition: T }[];
}

function fromList<S extends string>(spec: TransitionSpec<S>): readonly (S | null)[] {
  if (spec.from === null) return [null];
  return typeof spec.from === 'string' ? [spec.from] : spec.from;
}

export function defineStateMachine<S extends string, T extends string>(definition: {
  entity: string;
  statuses: readonly S[];
  // NoInfer: statuses come only from `statuses`, so a typo in a transition is a type error.
  transitions: Record<T, TransitionSpec<NoInfer<S>>>;
}): StateMachine<S, T> {
  const { entity, statuses, transitions } = definition;
  const ids = Object.keys(transitions) as T[];

  // Catch typos in the definition itself at startup.
  for (const id of ids) {
    const spec = transitions[id];
    for (const s of [...fromList(spec), spec.to]) {
      if (s !== null && !statuses.includes(s)) {
        throw new Error(`${entity} machine: transition ${id} uses unknown status "${s}"`);
      }
    }
  }

  const can = (current: S | null, transition: T): boolean =>
    fromList(transitions[transition]).includes(current);

  return {
    entity,
    statuses,
    transitions,
    can,
    next(current, transition) {
      if (!can(current, transition)) {
        throw new IllegalTransitionError(entity, transition, current);
      }
      return transitions[transition].to;
    },
    allowedFrom(current) {
      return ids.filter((id) => can(current, id));
    },
    illegalPairs() {
      const all: (S | null)[] = [null, ...statuses];
      return all.flatMap((from) =>
        ids
          .filter((transition) => !can(from, transition))
          .map((transition) => ({ from, transition })),
      );
    },
  };
}
