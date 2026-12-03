// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ISaucerRouter} from "./interfaces/ISaucerRouter.sol";
import {ISaucerPair} from "./interfaces/ISaucerPair.sol";
import {Member, IOU, Round, Params, InvalidAmount} from "./libraries/NettedTypes.sol";

contract Netted is AccessControl, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_REDUCTIONS = 128;

    IERC20 public immutable LUSD;
    IERC20 public immutable LCOL;
    ISaucerRouter public router;
    ISaucerPair   public pair;              // LCOL/LUSD

    mapping(address => Member) public members;
    address[] public memberList;
    mapping(uint256 => IOU) public ious;
    uint256 public iouCount;
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    // Open-IOU index per debtor (swap-and-pop set). Never scan the full history:
    // a long run creates hundreds of closed IOUs per member.
    mapping(address => uint256[]) internal openAsDebtor;
    mapping(uint256 => uint256)   internal openIndex;       // iouId => index + 1 in openAsDebtor[debtor]
    mapping(address => uint256[]) internal defaultedAsDebtor;  // filled at default, used by recovery
    mapping(address => uint256)   public openAsCreditorCount;  // IOUs owed TO the member that can still pay it: Open,
                                                               // or Defaulted with remaining > 0 and not written off

    uint64  public immutable genesis;       // deploy time
    uint64  public roundLength;             // default 45
    uint64  public finalizeWindow;          // default 15: round r may be finalized only during [end(r), end(r) + 15 s)
    uint64  public gracePeriod;             // default 60
    mapping(uint256 => Round) public rounds;

    uint256 public defaultFund;             // LUSD
    mapping(address => uint256) public seized;          // LCOL seized from defaulted member, not yet sold
    mapping(address => uint256) public seizedAtDefault; // LCOL seized at default time (chunk-size base)
    mapping(address => uint256) public recoveryPot;     // LUSD collected for a defaulted member's creditors
    mapping(address => uint64)  public lastLiquidationSwap;

    uint256 public rewardPool;              // LUSD set aside for solver rewards, funded at deploy (fundRewardPool)
    mapping(address => uint256) public solverRewards; // LUSD earned by solvers and not yet claimed (always backed: taken out of rewardPool when earned)

    Params public params;                   // see section 6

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
}
