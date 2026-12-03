// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISaucerRouter} from "./interfaces/ISaucerRouter.sol";
import {ISaucerPair} from "./interfaces/ISaucerPair.sol";
import {IHederaTokenService} from "./interfaces/IHederaTokenService.sol";
import {
    Member, MemberStatus, IOU, IOUAuth, IOUState, Round, Params, InvalidAmount, DebtorNotActive,
    InsufficientCredit, MemberJoined, DepositChanged, SignatureExpired, BadSignature, NonceUsed,
    CreditorNotActive, SelfIOU, AmountTooSmall, InvalidDue, TooManyOpenIOUs, IOUIssued,
    NotCreditor, IOUNotOpen, SeniorNotClearable, IOUCancelled, Reduction, WrongRound,
    PreviousRoundPending, RoundNotOver, RoundExpired, AlreadyFinalized, NoProposal, HashMismatch,
    TooManyReductions, NotSorted, Overdue, ExceedsRemaining, PartyInDefault, NotConserved,
    ClearingProposed, ClearingVoided, IOUReduced, ClearingApplied, NotDebtor, IOUSettled,
    NothingToClaim, RewardPoolFunded, SolverRewardsClaimed, AboveMaxLtv, StepTooLarge,
    BridgeCap, FundTooLow, BridgeAboveLtv, CreditLimitSet, StatusChanged, BridgeLoanIssued,
    SwapKind, SlippageTooHigh, NotInDefault, ChunkTooLarge, Cooldown, StillSeized,
    AlreadyInDefault, NotWritableOff, DefaultDeclared, SwapExecuted, RecoveryDistributed,
    MemberExited, IOUWrittenOff, ParamsUpdated, AssociationFailed
} from "./libraries/NettedTypes.sol";

contract Netted is AccessControl, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_REDUCTIONS = 128;
    bytes32 public constant OFFICER_ROLE = keccak256("OFFICER_ROLE");
    bytes32 public constant LIQUIDATOR_ROLE = keccak256("LIQUIDATOR_ROLE");
    bytes32 public constant IOU_AUTH_TYPEHASH =
        keccak256("IOUAuth(address debtor,address creditor,uint256 amount,uint64 dueAt,bytes32 refHash,uint256 nonce,uint64 expiry)");

    struct ClearingBalance {
        address account;
        uint256 incoming;
        uint256 outgoing;
    }

    struct Recovery {
        uint256 pot;
        uint256 toFund;
        uint256 toCreditors;
    }

    IERC20 public immutable LUSD;
    IERC20 public immutable LCOL;
    ISaucerRouter public router;
    ISaucerPair public pair;
    bool private lcolIsToken0;

    mapping(address => Member) public members;
    address[] public memberList;
    mapping(uint256 => IOU) public ious;
    uint256 public iouCount;
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    mapping(address => uint256[]) internal openAsDebtor;
    mapping(uint256 => uint256) internal openIndex; // One-based index in openAsDebtor.
    mapping(address => uint256[]) internal defaultedAsDebtor;
    mapping(address => uint256) public openAsCreditorCount;

    uint64 public immutable genesis;
    uint64 public roundLength;
    uint64 public finalizeWindow;
    uint64 public gracePeriod;
    mapping(uint256 => Round) public rounds;

    uint256 public defaultFund;
    mapping(address => uint256) public seized;
    mapping(address => uint256) public seizedAtDefault;
    mapping(address => uint256) public recoveryPot;
    mapping(address => uint64) public lastLiquidationSwap;

    uint256 public rewardPool;
    mapping(address => uint256) public solverRewards;

    Params public params;

    constructor(
        address lusd_,
        address lcol_,
        address router_,
        address pair_,
        uint64 roundLength_,
        uint64 finalizeWindow_,
        uint64 gracePeriod_,
        Params memory params_
    ) EIP712("Netted", "1") {
        if (lusd_ == address(0) || lcol_ == address(0) || lusd_ == lcol_) revert InvalidAmount();
        if (roundLength_ == 0 || finalizeWindow_ == 0) revert InvalidAmount();
        _checkParams(params_);

        LUSD = IERC20(lusd_);
        LCOL = IERC20(lcol_);
        router = ISaucerRouter(router_);
        _setPair(pair_);
        genesis = SafeCast.toUint64(block.timestamp);
        roundLength = roundLength_;
        finalizeWindow = finalizeWindow_;
        gracePeriod = gracePeriod_;
        params = params_;
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    function _checkParams(Params memory p) internal pure {
        if (
            p.baseLtvBps > p.maxLtvBps || p.maxLtvBps > 10_000 ||
            p.bridgeLtvBps > 10_000 || p.maxChunkBps > 10_000 || p.maxSlippageBps > 10_000
        ) revert InvalidAmount();
    }

    function join(uint256 lcolAmount) external nonReentrant {
        Member storage member = members[msg.sender];
        MemberStatus status = member.status;
        if (status != MemberStatus.None && status != MemberStatus.Exited) revert InvalidAmount();
        if (lcolAmount == 0) revert InvalidAmount();

        uint256 limit = Math.mulDiv(collateralValueOf(lcolAmount), params.baseLtvBps, 10_000);
        _pullExact(LCOL, lcolAmount);

        if (status == MemberStatus.None) {
            memberList.push(msg.sender);
        } else {
            delete defaultedAsDebtor[msg.sender];
        }
        member.status = MemberStatus.Active;
        member.joinedAt = SafeCast.toUint64(block.timestamp);
        member.deposit = lcolAmount;
        member.creditLimit = limit;
        member.outstanding = 0;
        emit MemberJoined(msg.sender, lcolAmount, limit);
    }

    function addDeposit(uint256 lcolAmount) external nonReentrant {
        Member storage member = members[msg.sender];
        if (!_canTrade(member.status)) revert DebtorNotActive();
        if (lcolAmount == 0) revert InvalidAmount();

        _pullExact(LCOL, lcolAmount);
        member.deposit += lcolAmount;
        emit DepositChanged(msg.sender, member.deposit);
    }

    function withdrawDeposit(uint256 lcolAmount) external nonReentrant {
        Member storage member = members[msg.sender];
        if (member.status != MemberStatus.Active) revert DebtorNotActive();
        if (lcolAmount == 0 || lcolAmount > member.deposit) revert InvalidAmount();

        uint256 remaining = member.deposit - lcolAmount;
        uint256 maxLimit = Math.mulDiv(collateralValueOf(remaining), params.maxLtvBps, 10_000);
        if (member.outstanding > maxLimit) revert InsufficientCredit();

        member.deposit = remaining;
        member.creditLimit = Math.min(member.creditLimit, maxLimit);
        LCOL.safeTransfer(msg.sender, lcolAmount);
        emit DepositChanged(msg.sender, remaining);
    }

    function collateralPrice() public view returns (uint256) {
        (uint256 lcolReserve, uint256 lusdReserve) = _reserves();
        return lusdReserve * 1e8 / lcolReserve;
    }

    function collateralValue(address member) public view returns (uint256) {
        return collateralValueOf(members[member].deposit);
    }

    function collateralValueOf(uint256 lcolAmount) public view returns (uint256) {
        if (lcolAmount == 0) return 0;
        return Math.mulDiv(lcolAmount, collateralPrice(), 1e8);
    }

    function availableCredit(address account) public view returns (uint256) {
        Member storage member = members[account];
        return member.creditLimit > member.outstanding ? member.creditLimit - member.outstanding : 0;
    }

    function issueIOU(IOUAuth calldata auth, bytes calldata signature) external nonReentrant returns (uint256 id) {
        if (block.timestamp > auth.expiry) revert SignatureExpired();
        (address signer, ECDSA.RecoverError error,) = ECDSA.tryRecover(_hashIOUAuth(auth), signature);
        if (error != ECDSA.RecoverError.NoError || signer != auth.debtor) revert BadSignature();
        if (nonceUsed[auth.debtor][auth.nonce]) revert NonceUsed();
        nonceUsed[auth.debtor][auth.nonce] = true;

        Member storage debtor = members[auth.debtor];
        if (!_canTrade(debtor.status)) revert DebtorNotActive();
        if (!_canTrade(members[auth.creditor].status)) revert CreditorNotActive();
        if (auth.debtor == auth.creditor) revert SelfIOU();
        if (auth.amount < params.minIOUAmount) revert AmountTooSmall();
        if (auth.dueAt <= block.timestamp) revert InvalidDue();
        if (auth.amount > availableCredit(auth.debtor)) revert InsufficientCredit();
        id = _recordIOU(auth.debtor, auth.creditor, auth.amount, auth.dueAt, auth.refHash, false);
        emit IOUIssued(id, auth.debtor, auth.creditor, auth.amount, auth.dueAt, auth.refHash);
    }

    function _recordIOU(address debtor, address creditor, uint256 amount, uint64 dueAt, bytes32 refHash, bool senior)
        private returns (uint256 id)
    {
        uint256[] storage open = openAsDebtor[debtor];
        if (open.length >= params.maxOpenPerDebtor) revert TooManyOpenIOUs();
        id = ++iouCount;
        IOU storage iou = ious[id];
        iou.id = id;
        iou.debtor = debtor;
        iou.creditor = creditor;
        iou.original = amount;
        iou.remaining = amount;
        iou.createdAt = SafeCast.toUint64(block.timestamp);
        iou.dueAt = dueAt;
        iou.state = IOUState.Open;
        iou.refHash = refHash;
        iou.senior = senior;
        members[debtor].outstanding += amount;
        open.push(id);
        openIndex[id] = open.length;
        if (creditor != address(this)) ++openAsCreditorCount[creditor];
    }

    function cancelIOU(uint256 id) external {
        IOU storage iou = ious[id];
        if (msg.sender != iou.creditor) revert NotCreditor();
        if (!_canTrade(members[msg.sender].status)) revert CreditorNotActive();
        if (iou.state != IOUState.Open) revert IOUNotOpen();
        if (iou.senior) revert SeniorNotClearable();

        members[iou.debtor].outstanding -= iou.remaining;
        _closeIOU(id, IOUState.Cancelled);
        emit IOUCancelled(id, iou.remaining);
    }

    function currentRoundId() public view returns (uint256) {
        return (block.timestamp - genesis) / roundLength;
    }

    function roundWindow(uint256 roundId) external view returns (uint64 start, uint64 end) {
        uint256 roundEnd = _roundEnd(roundId);
        start = SafeCast.toUint64(roundEnd - roundLength);
        end = SafeCast.toUint64(roundEnd);
    }

    function proposeClearing(uint256 roundId, Reduction[] calldata reds) external returns (uint256 score) {
        if (roundId != currentRoundId()) revert WrongRound();
        if (roundId != 0) {
            Round storage previous = rounds[roundId - 1];
            if (
                previous.bestHash != bytes32(0) && !previous.finalized &&
                block.timestamp < _roundEnd(roundId - 1) + finalizeWindow
            ) revert PreviousRoundPending();
        }

        score = _validate(roundId, reds);

        Round storage round = rounds[roundId];
        bool isBest = score > round.bestScore;
        if (isBest) {
            round.bestHash = keccak256(abi.encode(reds));
            round.bestScore = score;
            round.bestSolver = msg.sender;
        }
        emit ClearingProposed(roundId, msg.sender, score, isBest);
    }

    function finalizeRound(uint256 roundId, Reduction[] calldata reds) external nonReentrant {
        if (roundId >= currentRoundId()) revert RoundNotOver();
        if (block.timestamp >= _roundEnd(roundId) + finalizeWindow) revert RoundExpired();
        Round storage round = rounds[roundId];
        if (round.finalized) revert AlreadyFinalized();
        if (round.bestHash == bytes32(0)) revert NoProposal();
        if (keccak256(abi.encode(reds)) != round.bestHash) revert HashMismatch();

        (bytes4 failure,) = _check(roundId, reds);
        round.finalized = true;
        if (failure != bytes4(0)) {
            emit ClearingVoided(roundId);
            return;
        }

        for (uint256 i; i < reds.length; ++i) {
            Reduction calldata reduction = reds[i];
            IOU storage iou = ious[reduction.iouId];
            iou.remaining -= reduction.amount;
            members[iou.debtor].outstanding -= reduction.amount;
            emit IOUReduced(reduction.iouId, reduction.amount, iou.remaining);
            if (iou.remaining == 0) _closeIOU(reduction.iouId, IOUState.Cleared);
        }

        uint256 reward = params.solverRewardPerRound;
        if (round.bestScore < params.minScoreForReward || reward > rewardPool) reward = 0;
        if (reward != 0) {
            rewardPool -= reward;
            solverRewards[round.bestSolver] += reward;
        }
        emit ClearingApplied(roundId, round.bestSolver, round.bestScore, reds.length, reward);
    }

    function _validate(uint256 roundId, Reduction[] calldata reds) internal view returns (uint256 score) {
        bytes4 failure;
        (failure, score) = _check(roundId, reds);
        if (failure != bytes4(0)) {
            assembly ("memory-safe") {
                mstore(0, failure)
                revert(0, 4)
            }
        }
    }

    function _check(uint256 roundId, Reduction[] calldata reds) internal view returns (bytes4, uint256 score) {
        if (reds.length == 0 || reds.length > MAX_REDUCTIONS) return (TooManyReductions.selector, 0);
        ClearingBalance[] memory balances = new ClearingBalance[](reds.length * 2);
        uint256 count;
        uint256 cutoff = _roundEnd(roundId) + params.clearSafetySec;
        for (uint256 i; i < reds.length; ++i) {
            Reduction calldata reduction = reds[i];
            if (i != 0 && reduction.iouId <= reds[i - 1].iouId) return (NotSorted.selector, 0);
            IOU storage iou = ious[reduction.iouId];
            if (iou.state != IOUState.Open) return (IOUNotOpen.selector, 0);
            if (iou.senior) return (SeniorNotClearable.selector, 0);
            if (iou.dueAt <= cutoff) return (Overdue.selector, 0);
            if (reduction.amount == 0 || reduction.amount > iou.remaining) return (ExceedsRemaining.selector, 0);
            if (members[iou.debtor].status == MemberStatus.InDefault || members[iou.creditor].status == MemberStatus.InDefault) {
                return (PartyInDefault.selector, 0);
            }
            if (reduction.amount > type(uint256).max - score) return (InvalidAmount.selector, 0);
            score += reduction.amount;
            count = _addClearingBalance(balances, count, iou.debtor, 0, reduction.amount);
            count = _addClearingBalance(balances, count, iou.creditor, reduction.amount, 0);
        }
        for (uint256 i; i < count; ++i) {
            if (balances[i].incoming != balances[i].outgoing) return (NotConserved.selector, 0);
        }
        return (bytes4(0), score);
    }

    function _addClearingBalance(
        ClearingBalance[] memory balances, uint256 count, address account, uint256 incoming, uint256 outgoing
    ) private pure returns (uint256) {
        uint256 index;
        while (index < count && balances[index].account != account) ++index;
        if (index == count) {
            balances[index].account = account;
            ++count;
        }
        balances[index].incoming += incoming;
        balances[index].outgoing += outgoing;
        return count;
    }

    function _roundEnd(uint256 roundId) private view returns (uint256) {
        return uint256(genesis) + (roundId + 1) * roundLength;
    }

    function settle(uint256 iouId, uint256 amount) external nonReentrant {
        IOU storage iou = ious[iouId];
        if (msg.sender != iou.debtor) revert NotDebtor();
        if (iou.state != IOUState.Open) revert IOUNotOpen();
        if (amount == 0 || amount > iou.remaining) revert ExceedsRemaining();

        address creditor = iou.creditor;
        bool bridge = creditor == address(this);
        bool recovery = members[creditor].status == MemberStatus.InDefault;
        Member storage debtor = members[msg.sender];
        iou.remaining -= amount;
        debtor.outstanding -= amount;
        debtor.settledVolume += amount;
        if (iou.remaining == 0) _closeIOU(iouId, IOUState.Settled);

        if (bridge || recovery) {
            if (bridge) defaultFund += amount;
            else recoveryPot[creditor] += amount;
            _pullExact(LUSD, amount);
        } else {
            LUSD.safeTransferFrom(msg.sender, creditor, amount);
        }
        emit IOUSettled(iouId, amount, iou.remaining);
    }

    function fundRewardPool(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        rewardPool += amount;
        _pullExact(LUSD, amount);
        emit RewardPoolFunded(msg.sender, amount);
    }

    function claimSolverRewards() external nonReentrant {
        uint256 amount = solverRewards[msg.sender];
        if (amount == 0) revert NothingToClaim();
        delete solverRewards[msg.sender];
        LUSD.safeTransfer(msg.sender, amount);
        emit SolverRewardsClaimed(msg.sender, amount);
    }

    function setCreditLimit(address member, uint256 newLimit, bytes32 reasonHash) external onlyRole(OFFICER_ROLE) {
        Member storage account = members[member];
        if (!_canTrade(account.status)) revert DebtorNotActive();
        uint256 oldLimit = account.creditLimit;
        if (newLimit > oldLimit) {
            if (newLimit > Math.mulDiv(collateralValue(member), params.maxLtvBps, 10_000)) revert AboveMaxLtv();
            uint256 step = Math.max(Math.mulDiv(oldLimit, params.maxStepUpBps, 10_000), params.minStepUp);
            if (newLimit - oldLimit > step) revert StepTooLarge();
        }
        account.creditLimit = newLimit;
        emit CreditLimitSet(member, oldLimit, newLimit, reasonHash);
    }

    function setStatus(address member, MemberStatus status, bytes32 reasonHash) external onlyRole(OFFICER_ROLE) {
        Member storage account = members[member];
        if (!_canTrade(account.status) || !_canTrade(status) || account.status == status) revert DebtorNotActive();
        account.status = status;
        emit StatusChanged(member, status, reasonHash);
    }

    function bridgeLoan(address member, uint256 principal, uint64 durationSec, bytes32 reasonHash)
        external onlyRole(OFFICER_ROLE) nonReentrant returns (uint256 iouId)
    {
        Member storage account = members[member];
        if (!_canTrade(account.status)) revert DebtorNotActive();
        if (principal == 0 || principal > params.maxBridgeLoan) revert BridgeCap();
        if (principal > defaultFund) revert FundTooLow();
        if (durationSec == 0 || durationSec > params.maxBridgeDuration) revert InvalidDue();
        uint256[] storage open = openAsDebtor[member];
        uint256 seniorTotal = principal;
        for (uint256 i; i < open.length; ++i) {
            IOU storage existing = ious[open[i]];
            if (existing.senior) seniorTotal += existing.remaining;
        }
        if (seniorTotal > params.maxBridgePerMember) revert BridgeCap();

        uint256 amount = principal + Math.mulDiv(principal, params.bridgeFeeBps, 10_000);
        if (account.outstanding + amount > Math.mulDiv(collateralValue(member), params.bridgeLtvBps, 10_000)) {
            revert BridgeAboveLtv();
        }
        uint64 dueAt = SafeCast.toUint64(block.timestamp + durationSec);
        iouId = _recordIOU(member, address(this), amount, dueAt, reasonHash, true);
        defaultFund -= principal;
        LUSD.safeTransfer(member, principal);
        emit BridgeLoanIssued(member, iouId, principal, dueAt, reasonHash);
    }

    function declareDefault(uint256 iouId) external nonReentrant {
        IOU storage trigger = ious[iouId];
        address debtor = trigger.debtor;
        Member storage account = members[debtor];
        if (account.status == MemberStatus.InDefault) revert AlreadyInDefault();
        if (trigger.state != IOUState.Open || trigger.remaining == 0) revert IOUNotOpen();
        if (block.timestamp <= uint256(trigger.dueAt) + gracePeriod) revert InvalidDue();
        if (!_canTrade(account.status)) revert AlreadyInDefault();

        account.status = MemberStatus.InDefault;
        seized[debtor] += account.deposit;
        seizedAtDefault[debtor] = seized[debtor];
        delete lastLiquidationSwap[debtor];
        account.deposit = 0;
        account.creditLimit = 0;
        account.outstanding = 0;

        uint256[] storage open = openAsDebtor[debtor];
        uint256[] memory ids = open;
        uint64 nowSec = SafeCast.toUint64(block.timestamp);
        while (open.length != 0) {
            uint256 id = open[open.length - 1];
            IOU storage iou = ious[id];
            iou.defaultedAt = nowSec;
            iou.state = IOUState.Defaulted;
            delete openIndex[id];
            open.pop();
        }
        for (uint256 i = 1; i < ids.length; ++i) {
            uint256 id = ids[i];
            uint256 j = i;
            while (j != 0 && ids[j - 1] > id) {
                ids[j] = ids[j - 1];
                --j;
            }
            ids[j] = id;
        }
        defaultedAsDebtor[debtor] = ids;
        emit DefaultDeclared(debtor, iouId, seized[debtor]);
        emit StatusChanged(debtor, MemberStatus.InDefault, bytes32(0));
    }

    function quoteOut(uint256 lcolIn) public view returns (uint256) {
        (uint256 reserveIn, uint256 reserveOut) = _reserves();
        uint256 adjusted = lcolIn * 997;
        return Math.mulDiv(adjusted, reserveOut, reserveIn * 1000 + adjusted);
    }

    function liquidationSwap(address member, uint256 lcolIn, uint256 minLusdOut, uint64 deadline, bytes32 reasonHash)
        external onlyRole(LIQUIDATOR_ROLE) nonReentrant
    {
        if (members[member].status != MemberStatus.InDefault) revert NotInDefault();
        if (lcolIn == 0 || lcolIn > seized[member]) revert InvalidAmount();
        if (lcolIn > Math.mulDiv(seizedAtDefault[member], params.maxChunkBps, 10_000)) revert ChunkTooLarge();
        uint64 lastSwap = lastLiquidationSwap[member];
        if (lastSwap != 0 && block.timestamp < uint256(lastSwap) + params.liquidationCooldown) revert Cooldown();
        if (deadline < block.timestamp) revert InvalidDue();
        if (minLusdOut < Math.mulDiv(quoteOut(lcolIn), 10_000 - params.maxSlippageBps, 10_000)) {
            revert SlippageTooHigh();
        }

        seized[member] -= lcolIn;
        lastLiquidationSwap[member] = SafeCast.toUint64(block.timestamp);
        address[] memory path = new address[](2);
        path[0] = address(LCOL);
        path[1] = address(LUSD);
        uint256 beforeBalance = LUSD.balanceOf(address(this));
        LCOL.forceApprove(address(router), lcolIn);
        uint256 out = router.swapExactTokensForTokens(lcolIn, minLusdOut, path, address(this), deadline)[1];
        LCOL.forceApprove(address(router), 0);
        if (out < minLusdOut || LUSD.balanceOf(address(this)) != beforeBalance + out) revert SlippageTooHigh();
        recoveryPot[member] += out;
        emit SwapExecuted(member, uint8(SwapKind.Liquidation), lcolIn, out, reasonHash);
    }

    function totalClaims(address member) public view returns (uint256 total) {
        uint256[] storage ids = defaultedAsDebtor[member];
        for (uint256 i; i < ids.length; ++i) total += ious[ids[i]].remaining;
    }

    function distributeRecovery(address member) external onlyRole(LIQUIDATOR_ROLE) nonReentrant {
        if (members[member].status != MemberStatus.InDefault) revert NotInDefault();
        uint256 claims = totalClaims(member);
        uint256 pot = recoveryPot[member];
        uint256 unsold = seized[member];
        if (unsold != 0 && pot < claims) revert StillSeized();
        delete recoveryPot[member];
        if (unsold != 0) {
            delete seized[member];
            LCOL.safeTransfer(member, unsold);
        }

        Recovery memory recovery;
        recovery.pot = pot;
        uint256 dust;
        if (pot != 0) dust = _payClaims(defaultedAsDebtor[member], recovery);
        defaultFund += recovery.toFund;
        if (recovery.pot != 0) LUSD.safeTransfer(member, recovery.pot);
        if (openAsCreditorCount[member] == 0 && recoveryPot[member] == 0) {
            members[member].status = MemberStatus.Exited;
            emit MemberExited(member);
            emit StatusChanged(member, MemberStatus.Exited, bytes32(0));
        }
        emit RecoveryDistributed(member, recovery.toFund, recovery.toCreditors, recovery.pot, claims - Math.min(claims, pot) + dust);
    }

    function _payClaims(uint256[] storage ids, Recovery memory recovery) private returns (uint256 dust) {
        uint256 totalJunior;
        for (uint256 i; i < ids.length; ++i) {
            IOU storage iou = ious[ids[i]];
            if (iou.senior) {
                uint256 paid = Math.min(iou.remaining, recovery.pot);
                recovery.pot -= paid;
                recovery.toFund += paid;
                iou.remaining -= paid;
            } else {
                totalJunior += iou.remaining;
            }
        }
        uint256 budget = Math.min(totalJunior, recovery.pot);
        if (budget == 0) return 0;
        recovery.pot -= budget;
        uint256 distributed;
        for (uint256 i; i < ids.length; ++i) {
            IOU storage iou = ious[ids[i]];
            if (iou.senior || iou.remaining == 0) continue;
            uint256 share = Math.mulDiv(budget, iou.remaining, totalJunior);
            if (share == 0) continue;
            distributed += share;
            iou.remaining -= share;
            if (iou.remaining == 0) _releaseCreditor(iou);
            MemberStatus status = members[iou.creditor].status;
            if (status == MemberStatus.InDefault) {
                recoveryPot[iou.creditor] += share;
                recovery.toCreditors += share;
            } else if (status == MemberStatus.Exited) {
                recovery.toFund += share;
            } else {
                LUSD.safeTransfer(iou.creditor, share);
                recovery.toCreditors += share;
            }
        }
        dust = budget - distributed;
        recovery.toFund += dust;
    }

    function writeOff(uint256 iouId) external {
        IOU storage iou = ious[iouId];
        if (iou.state != IOUState.Defaulted || iou.remaining == 0 || members[iou.debtor].status != MemberStatus.Exited) {
            revert NotWritableOff();
        }
        iou.state = IOUState.WrittenOff;
        _releaseCreditor(iou);
        emit IOUWrittenOff(iouId, iou.remaining);
    }

    function associateTokens() external onlyRole(DEFAULT_ADMIN_ROLE) {
        address[] memory tokens = new address[](2);
        tokens[0] = address(LUSD);
        tokens[1] = address(LCOL);
        if (IHederaTokenService(address(0x167)).associateTokens(address(this), tokens) != 22) {
            revert AssociationFailed();
        }
    }

    function seedDefaultFund(uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (amount == 0) revert InvalidAmount();
        defaultFund += amount;
        _pullExact(LUSD, amount);
    }

    function setParams(Params calldata p) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _checkParams(p);
        params = p;
        emit ParamsUpdated();
    }

    function setRouterAndPair(address router_, address pair_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (router_ == address(0) || pair_ == address(0)) revert InvalidAmount();
        router = ISaucerRouter(router_);
        _setPair(pair_);
    }

    function getMember(address member) external view returns (Member memory) {
        return members[member];
    }

    function getIOU(uint256 id) external view returns (IOU memory) {
        return ious[id];
    }

    function getIOUs(uint256 fromId, uint256 toId) external view returns (IOU[] memory result) {
        if (fromId == 0 || toId < fromId || toId > iouCount || toId - fromId >= 200) revert InvalidAmount();
        result = new IOU[](toId - fromId + 1);
        for (uint256 i; i < result.length; ++i) result[i] = ious[fromId + i];
    }

    function getMembers() external view returns (address[] memory) {
        return memberList;
    }

    function getOpenDebtorIOUs(address member) external view returns (uint256[] memory) {
        return openAsDebtor[member];
    }

    function getDefaultedDebtorIOUs(address member) external view returns (uint256[] memory) {
        return defaultedAsDebtor[member];
    }

    function selfAddress() external view returns (address) {
        return address(this);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function _hashIOUAuth(IOUAuth calldata auth) internal view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(IOU_AUTH_TYPEHASH, auth)));
    }

    function _closeIOU(uint256 id, IOUState newState) internal {
        IOU storage iou = ious[id];
        uint256 index = openIndex[id];
        if (index != 0) {
            uint256[] storage open = openAsDebtor[iou.debtor];
            uint256 lastId = open[open.length - 1];
            if (id != lastId) {
                open[index - 1] = lastId;
                openIndex[lastId] = index;
            }
            open.pop();
        }
        delete openIndex[id];
        iou.state = newState;
        if (newState == IOUState.Settled || newState == IOUState.Cleared || newState == IOUState.Cancelled) {
            _releaseCreditor(iou);
        }
    }

    function _releaseCreditor(IOU storage iou) internal {
        if (iou.creditor == address(this) || iou.released) return;
        iou.released = true;
        --openAsCreditorCount[iou.creditor];
    }

    function _canTrade(MemberStatus status) private pure returns (bool) {
        return status == MemberStatus.Active || status == MemberStatus.AtRisk;
    }

    function _pullExact(IERC20 token, uint256 amount) private {
        uint256 beforeBalance = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        if (token.balanceOf(address(this)) != beforeBalance + amount) revert InvalidAmount();
    }

    function _setPair(address pair_) internal {
        ISaucerPair candidate = ISaucerPair(pair_);
        address token0 = candidate.token0();
        address token1 = candidate.token1();
        bool forward = token0 == address(LCOL) && token1 == address(LUSD);
        if (!forward && (token0 != address(LUSD) || token1 != address(LCOL))) revert InvalidAmount();
        pair = candidate;
        lcolIsToken0 = forward;
    }

    function _reserves() private view returns (uint256, uint256) {
        (uint112 reserve0, uint112 reserve1,) = pair.getReserves();
        if (reserve0 == 0 || reserve1 == 0) revert InvalidAmount();
        return lcolIsToken0 ? (reserve0, reserve1) : (reserve1, reserve0);
    }
}
