import { defaultCandidates, type DefaultSnapshot } from './candidates.js';

export function planFixedTick(snapshot: DefaultSnapshot) {
  return defaultCandidates(snapshot, 'fixed');
}
