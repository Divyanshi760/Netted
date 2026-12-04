export const defaultParams = {
  baseLtvBps: 4000n, maxLtvBps: 6000n, maintenanceLtvBps: 7500n, maxStepUpBps: 5000n,
  minStepUp: 5_000_000n, maxBridgeLoan: 20_000_000n, maxBridgePerMember: 40_000_000n,
  bridgeFeeBps: 100n, maxBridgeDuration: 900, bridgeLtvBps: 7500n,
  solverRewardPerRound: 100_000n, minScoreForReward: 1_000_000n,
  maxChunkBps: 3400n, liquidationCooldown: 10, maxSlippageBps: 300n,
  minIOUAmount: 10_000n, maxOpenPerDebtor: 64, clearSafetySec: 75,
};

export type SimParams = typeof defaultParams;
