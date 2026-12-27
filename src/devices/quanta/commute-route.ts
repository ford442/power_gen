/**
 * The commute the linked e-scooter rides (ADR-0023): 10 km each way over
 * identical kilometres — flat, up 3 %, flat, down 3 %, flat, stop. The hills
 * cancel, so a round trip gets no energy from the terrain, and height is a
 * function of position, so the potential energy is known at any moment.
 *
 * Pure, no DOM. The rider and the energy books are e-scooter-plant.ts.
 */

/** `scooterTripMode`. The order is the round trip. */
export const TRIP = Object.freeze({ HOME: 0, OUT: 1, AWAY: 2, BACK: 3 });

export const COMMUTE = Object.freeze({
  /** One way, m. */
  legM: 10_000,
  /** A stop sign or a light every kilometre. */
  stopEveryM: 1000,
  dwellS: 10,
  grade: 0.03,
  /** Up from `climbM[0]` to `climbM[1]` of each kilometre, down over `descentM`. */
  climbM: [100, 350] as const,
  descentM: [650, 900] as const,
  /** Deceleration the rider plans for, m/s² (mostly inside what the hub can regenerate). */
  planBrakeMps2: 0.7,
  /** Speed with which the rider rolls up to the line, m/s. */
  rollInMps: 1,
  /** A rider with a flat battery pushes at walking pace, m/s. */
  pushMps: 1.2,
  /** Auto values of the commute setpoints. */
  speedKmh: 25,
  departHour: 8,
  returnHour: 17
});

export const isRiding = (mode: number | null | undefined): boolean => mode === TRIP.OUT || mode === TRIP.BACK;

/** Rise over run at `x` metres from home, riding away from home. */
export function commuteGrade(x: number): number {
  const m = ((x % COMMUTE.stopEveryM) + COMMUTE.stopEveryM) % COMMUTE.stopEveryM;
  if (m >= COMMUTE.climbM[0] && m < COMMUTE.climbM[1]) return COMMUTE.grade;
  if (m >= COMMUTE.descentM[0] && m < COMMUTE.descentM[1]) return -COMMUTE.grade;
  return 0;
}

const SIN = COMMUTE.grade / Math.sqrt(1 + COMMUTE.grade * COMMUTE.grade);

/** Height above home at `x` metres along the road, m. */
export function commuteHeightM(x: number): number {
  const m = ((x % COMMUTE.stopEveryM) + COMMUTE.stopEveryM) % COMMUTE.stopEveryM;
  const along = ([a, b]: readonly [number, number]): number => Math.max(0, Math.min(b, m) - a);
  return SIN * (along(COMMUTE.climbM) - along(COMMUTE.descentM));
}

/** Metres ridden of the current leg. */
export function legProgressM(mode: number, routeM: number): number {
  return mode === TRIP.BACK ? COMMUTE.legM - routeM : routeM;
}

/** The speed the rider wants with `progressM` of the leg done, m/s. */
export function commuteTargetMps(progressM: number, cruiseMps: number): number {
  const toStop = COMMUTE.stopEveryM - (((progressM % COMMUTE.stopEveryM) + COMMUTE.stopEveryM) % COMMUTE.stopEveryM);
  return Math.min(cruiseMps, Math.sqrt(2 * COMMUTE.planBrakeMps2 * toStop) + COMMUTE.rollInMps);
}
