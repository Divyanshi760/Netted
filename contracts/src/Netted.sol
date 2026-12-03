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
import {
    Member, MemberStatus, IOU, IOUAuth, IOUState, Round, Params, InvalidAmount, DebtorNotActive,
    InsufficientCredit, MemberJoined, DepositChanged, SignatureExpired, BadSignature, NonceUsed,
    CreditorNotActive, SelfIOU, AmountTooSmall, InvalidDue, TooManyOpenIOUs, IOUIssued,
    NotCreditor, IOUNotOpen, SeniorNotClearable, IOUCancelled, Reduction, WrongRound,
    PreviousRoundPending, RoundNotOver, RoundExpired, AlreadyFinalized, NoProposal, HashMismatch,
    TooManyReductions, NotSorted, Overdue, ExceedsRemaining, PartyInDefault, NotConserved,
    ClearingProposed, ClearingVoided, IOUReduced, ClearingApplied, NotDebtor, IOUSettled,
    NothingToClaim, RewardPoolFunded, SolverRewardsClaimed
} from "./libraries/NettedTypes.sol";

contract Netted is AccessControl, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_REDUCTIONS = 128;
    bytes32 public constant IOU_AUTH_TYPEHASH =
        keccak256("IOUAuth(address debtor,address creditor,uint256 amount,uint64 dueAt,bytes32 refHash,uint256 nonce,uint64 expiry)");

    struct ClearingBalance {
        address account;
        uint256 incoming;
        uint256 outgoing;
    }

    IERC20 public immutable LUSD;
    IERC20 public immutable LCOL;
    ISaucerRouter public router;
    ISaucerPair public pair;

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
        pair = ISaucerPair(pair_);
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
        members[msg.sender] = Member({
            status: MemberStatus.Active,
            joinedAt: SafeCast.toUint64(block.timestamp),
            deposit: lcolAmount,
            creditLimit: limit,
            outstanding: 0,
            settledVolume: member.settledVolume
        });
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
        address token0 = pair.token0();
        address token1 = pair.token1();
        (uint112 reserve0, uint112 reserve1,) = pair.getReserves();
        if (token0 == address(LCOL) && token1 == address(LUSD)) return _price(reserve0, reserve1);
        if (token0 == address(LUSD) && token1 == address(LCOL)) return _price(reserve1, reserve0);
        revert InvalidAmount();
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
        uint256[] storage open = openAsDebtor[auth.debtor];
        if (open.length >= params.maxOpenPerDebtor) revert TooManyOpenIOUs();

        id = ++iouCount;
        ious[id] = IOU({
            id: id,
            debtor: auth.debtor,
            creditor: auth.creditor,
            original: auth.amount,
            remaining: auth.amount,
            createdAt: SafeCast.toUint64(block.timestamp),
            dueAt: auth.dueAt,
            defaultedAt: 0,
            released: false,
            state: IOUState.Open,
            refHash: auth.refHash,
            senior: false
        });
        debtor.outstanding += auth.amount;
        open.push(id);
        openIndex[id] = open.length;
        ++openAsCreditorCount[auth.creditor];
        emit IOUIssued(id, auth.debtor, auth.creditor, auth.amount, auth.dueAt, auth.refHash);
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

        if (bridge) {
            defaultFund += amount;
            _pullExact(LUSD, amount);
        } else if (recovery) {
            recoveryPot[creditor] += amount;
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

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function _hashIOUAuth(IOUAuth calldata auth) internal view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            IOU_AUTH_TYPEHASH, auth.debtor, auth.creditor, auth.amount, auth.dueAt, auth.refHash, auth.nonce, auth.expiry
        )));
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

    function _price(uint112 lcolReserve, uint112 lusdReserve) private pure returns (uint256) {
        if (lcolReserve == 0 || lusdReserve == 0) revert InvalidAmount();
        return uint256(lusdReserve) * 1e8 / lcolReserve;
    }
}
