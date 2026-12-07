/**
 * Traffic-signal timing shared by the lamps (chunk.ts) and the traffic simulation (traffic.ts), so cars and
 * pedestrians obey exactly what the player sees. Two phase groups per junction (build-map assigns each approach
 * to group 0 or 1); each junction has its own offset in the cycle.
 */
export const CYCLE = 60, GREEN = 26, AMBER = 3; // seconds: group 0 green, amber, all-red 1 s, then group 1
export const signalClock = { t: 0 };

const phaseOffset = (x: number, z: number) => {
  const h = Math.imul(Math.round(x * 10) | 0, 73856093) ^ Math.imul(Math.round(z * 10) | 0, 19349663);
  return ((h >>> 0) % 6000) / 100;
};
/** 0 green, 1 amber, 2 red for an approach of phase group `grp` at the junction at (jx, jz). */
export function signalState(jx: number, jz: number, grp: number, t = signalClock.t) {
  const rel = (((t + phaseOffset(jx, jz) - (grp ? CYCLE / 2 : 0)) % CYCLE) + CYCLE) % CYCLE;
  return rel < GREEN ? 0 : rel < GREEN + AMBER ? 1 : 2;
}
/** Seconds of green left for the group (0 when not green). */
export function greenLeft(jx: number, jz: number, grp: number, t = signalClock.t) {
  const rel = (((t + phaseOffset(jx, jz) - (grp ? CYCLE / 2 : 0)) % CYCLE) + CYCLE) % CYCLE;
  return rel < GREEN ? GREEN - rel : 0;
}
