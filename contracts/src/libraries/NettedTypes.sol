// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

enum MemberStatus { None, Active, AtRisk, InDefault, Exited }
enum IOUState { None, Open, Settled, Cleared, Defaulted, Cancelled, WrittenOff }
enum SwapKind { None, Liquidation }

struct Member {
    MemberStatus status;
    uint64  joinedAt;
    uint256 deposit;            // LCOL base units held by contract for this member
    uint256 creditLimit;        // LUSD base units
    uint256 outstanding;        // sum of remaining amounts of Open IOUs where member is debtor
    uint256 settledVolume;      // lifetime LUSD paid in cash on residuals (credit history)
}

struct IOU {
    uint256 id;
    address debtor;
    address creditor;           // address(this) for bridge loans
    uint256 original;
    uint256 remaining;
    uint64  createdAt;
    uint64  dueAt;
    uint64  defaultedAt;        // set by declareDefault (for history and the dashboard)
    bool    released;           // openAsCreditorCount already decremented for this IOU
    IOUState state;
    bytes32 refHash;
    bool    senior;             // true for bridge loans
}

struct Reduction {
    uint256 iouId;
    uint256 amount;
}

struct IOUAuth {
    address debtor;
    address creditor;
    uint256 amount;
    uint64 dueAt;
    bytes32 refHash;
    uint256 nonce;
    uint64 expiry;
}

struct Round {
    bytes32 bestHash;           // keccak256(abi.encode(Reduction[]))
    uint256 bestScore;          // total LUSD reduced
    address bestSolver;
    bool    finalized;
}

struct Params {
    uint16  baseLtvBps;            // (4000) initial credit = deposit value * 40%
    uint16  maxLtvBps;             // (6000) credit limit can never exceed deposit value * 60%
    uint16  maintenanceLtvBps;     // (7500) outstanding above deposit value * 75% => at risk
    uint16  maxStepUpBps;          // (5000) a single limit increase at most +50% of current limit
    uint256 minStepUp;             // (5_000000) floor for step-ups when limit is small (5 LUSD)
    uint256 maxBridgeLoan;         // (20_000000) 20 LUSD per loan
    uint256 maxBridgePerMember;    // (40_000000)
    uint16  bridgeFeeBps;          // (100) 1% added to bridge loan IOU
    uint64  maxBridgeDuration;     // (900) a bridge loan must be due within 15 minutes
    uint16  bridgeLtvBps;          // (7500) outstanding after a bridge loan must stay within deposit value * 75%
    uint256 solverRewardPerRound;  // (100000) 0.10 LUSD to the winning solver of each finalized round
    uint256 minScoreForReward;     // (1_000000) no reward for clearing less than 1 LUSD in a round
    uint16  maxChunkBps;           // (3400) a liquidation swap sells at most 34% of seized at once
    uint64  liquidationCooldown;   // (10) seconds between liquidation swaps per member
    uint16  maxSlippageBps;        // (300) minOut must be >= spot quote * (1 - 3%)
    uint256 minIOUAmount;          // (10000) 0.01 LUSD: no dust IOUs
    uint16  maxOpenPerDebtor;      // (64) bounds the loop in declareDefault and distributeRecovery
    uint64  clearSafetySec;        // (75) an IOU in a clearing must be due more than this after the round ends (02 section 5)
}

event MemberJoined(address indexed member, uint256 deposit, uint256 creditLimit);
event DepositChanged(address indexed member, uint256 deposit);
event IOUIssued(uint256 indexed id, address indexed debtor, address indexed creditor, uint256 amount, uint64 dueAt, bytes32 refHash);
event IOUSettled(uint256 indexed id, uint256 amount, uint256 remaining);
event IOUReduced(uint256 indexed id, uint256 amount, uint256 remaining);       // one per reduction in finalizeRound
event IOUCancelled(uint256 indexed id, uint256 remaining);
event IOUWrittenOff(uint256 indexed id, uint256 remaining);
event ClearingProposed(uint256 indexed roundId, address indexed solver, uint256 score, bool isBest);
event ClearingApplied(uint256 indexed roundId, address indexed solver, uint256 score, uint256 count, uint256 reward); // reward 0 if none
event ClearingVoided(uint256 indexed roundId);
event CreditLimitSet(address indexed member, uint256 oldLimit, uint256 newLimit, bytes32 reasonHash);
event StatusChanged(address indexed member, MemberStatus status, bytes32 reasonHash);
event BridgeLoanIssued(address indexed member, uint256 indexed iouId, uint256 principal, uint64 dueAt, bytes32 reasonHash);
event SwapExecuted(address indexed member, uint8 kind, uint256 lcolIn, uint256 lusdOut, bytes32 reasonHash); // kind: uint8(SwapKind)
event DefaultDeclared(address indexed member, uint256 indexed iouId, uint256 seized);
event RecoveryDistributed(address indexed member, uint256 toDefaultFund, uint256 toCreditors, uint256 toMember, uint256 shortfall);
event RewardPoolFunded(address indexed funder, uint256 amount);
event SolverRewardsClaimed(address indexed solver, uint256 amount);
event MemberExited(address indexed member);
event ParamsUpdated();

error SignatureExpired();
error BadSignature();
error NonceUsed();
error DebtorNotActive();
error CreditorNotActive();
error InsufficientCredit();
error InvalidAmount();
error InvalidDue();
error WrongRound();
error RoundNotOver();
error RoundExpired();
error PreviousRoundPending();
error NoProposal();
error AlreadyFinalized();
error HashMismatch();
error TooManyReductions();
error NotSorted();
error IOUNotOpen();
error SeniorNotClearable();
error Overdue();
error ExceedsRemaining();
error NotConserved();
error AboveMaxLtv();
error StepTooLarge();
error BridgeCap();
error FundTooLow();
error SlippageTooHigh();
error NotInDefault();
error ChunkTooLarge();
error Cooldown();
error StillSeized();
error AssociationFailed();
error NotCreditor();
error AmountTooSmall();
error TooManyOpenIOUs();
error AlreadyInDefault();
error NotWritableOff();
error PartyInDefault();
error SelfIOU();
error NotDebtor();
error NothingToClaim();
error BridgeAboveLtv();
