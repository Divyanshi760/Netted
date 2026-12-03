// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Netted} from "../src/Netted.sol";
import {IOU, IOUAuth, IOUState, Member, MemberStatus, Params, Reduction} from "../src/libraries/NettedTypes.sol";
import {IOUVm} from "./IOUIssuance.t.sol";
import {RecoveryFixture} from "./Default.t.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";

contract InvariantNetted is Netted {
    constructor(address lusd, address lcol, address router_, address pair_, Params memory p)
        Netted(lusd, lcol, router_, pair_, 45, 15, 60, p)
    {}

    function indexOf(uint256 id) external view returns (uint256) {
        return openIndex[id];
    }
}

contract NettedHandler {
    IOUVm private constant vm = IOUVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Netted private immutable netted;
    MockERC20 private immutable lusd;
    MockERC20 private immutable lcol;
    MockPair private immutable pair;
    uint256[4] private keys = [uint256(101), 102, 103, 104];
    address[4] private actors;
    uint256 private nonce;
    uint256 private proposedRound;
    Reduction[] private proposed;
    uint256 public funded;
    uint256 public claimed;

    constructor(Netted netted_, MockERC20 lusd_, MockERC20 lcol_, MockPair pair_) {
        netted = netted_;
        lusd = lusd_;
        lcol = lcol_;
        pair = pair_;
        for (uint256 i; i < actors.length; ++i) {
            actors[i] = vm.addr(keys[i]);
            vm.prank(actors[i]);
            lcol.approve(address(netted), type(uint256).max);
            vm.prank(actors[i]);
            lusd.approve(address(netted), type(uint256).max);
        }
        lusd.approve(address(netted), type(uint256).max);
    }

    function join(uint256 actor, uint256 amount) external {
        address member = actors[actor % actors.length];
        amount = (amount % 45 + 1) * 1e8;
        lcol.mint(member, amount);
        vm.prank(member);
        try netted.join(amount) {} catch {}
    }

    function trade(uint256 actor, uint256 counterparty, uint256 amount) external {
        uint256 index = actor % actors.length;
        address debtor = actors[index];
        address creditor = actors[counterparty % actors.length];
        if (debtor == creditor) return;
        IOUAuth memory auth = IOUAuth(
            debtor, creditor, (amount % 5 + 1) * 1e6, uint64(block.timestamp + 300), bytes32(0),
            ++nonce + 1000, uint64(block.timestamp + 60)
        );
        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01", netted.domainSeparator(), keccak256(abi.encode(netted.IOU_AUTH_TYPEHASH(), auth))
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[index], digest);
        try netted.issueIOU(auth, abi.encodePacked(r, s, v)) {} catch {}
    }

    function settle(uint256 seed, uint256 fraction) external {
        IOU memory iou = _iou(seed);
        if (iou.state != IOUState.Open) return;
        uint256 amount = fraction % iou.remaining + 1;
        lusd.mint(iou.debtor, amount);
        vm.prank(iou.debtor);
        try netted.settle(iou.id, amount) {} catch {}
    }

    function cancel(uint256 seed) external {
        IOU memory iou = _iou(seed);
        if (iou.state != IOUState.Open || iou.senior) return;
        vm.prank(iou.creditor);
        try netted.cancelIOU(iou.id) {} catch {}
    }

    function bridge(uint256 actor, uint256 amount) external {
        try netted.bridgeLoan(actors[actor % actors.length], (amount % 12 + 1) * 1e6, 120, bytes32(0)) {} catch {}
    }

    function movePrice(uint112 reserve) external {
        pair.setReserves(1000e8, 100e6 + (reserve % 1900e6));
    }

    function declareDefault(uint256 seed) external {
        IOU memory iou = _iou(seed);
        if (iou.state != IOUState.Open) return;
        uint256 boundary = uint256(iou.dueAt) + netted.gracePeriod() + 1;
        if (block.timestamp < boundary) vm.warp(boundary);
        try netted.declareDefault(iou.id) {} catch {}
    }

    function liquidate(uint256 actor, uint256 fraction) external {
        address member = actors[actor % actors.length];
        uint256 remaining = netted.seized(member);
        if (remaining == 0) return;
        uint256 max = netted.seizedAtDefault(member) * 3400 / 10_000;
        uint256 capped = remaining < max ? remaining : max;
        if (capped == 0) return;
        uint256 amount = fraction % 2 == 0 ? capped : capped / 2 + 1;
        vm.warp(block.timestamp + 10);
        try netted.liquidationSwap(member, amount, netted.quoteOut(amount), uint64(block.timestamp), bytes32(0)) {} catch {}
    }

    function distribute(uint256 actor) external {
        try netted.distributeRecovery(actors[actor % actors.length]) {} catch {}
    }

    function writeOff(uint256 seed) external {
        try netted.writeOff(_iou(seed).id) {} catch {}
    }

    function fund(uint256 amount) external {
        amount = (amount % 5 + 1) * 1e6;
        lusd.mint(address(this), amount);
        netted.fundRewardPool(amount);
        funded += amount;
    }

    function claim() external {
        uint256 reward = netted.solverRewards(address(this));
        if (reward == 0) return;
        netted.claimSolverRewards();
        claimed += reward;
    }

    function advance(uint256 seconds_) external {
        vm.warp(block.timestamp + (seconds_ % 91));
    }

    function propose(uint256 seed) external {
        IOU memory first = _iou(seed);
        if (first.state != IOUState.Open || first.senior) return;
        uint256[] memory ids = netted.getOpenDebtorIOUs(first.creditor);
        for (uint256 i; i < ids.length; ++i) {
            IOU memory second = netted.getIOU(ids[i]);
            if (second.senior) continue;
            if (second.creditor == first.debtor) {
                Reduction[] memory reds = new Reduction[](2);
                reds[0] = Reduction(first.id, first.remaining);
                reds[1] = Reduction(second.id, second.remaining);
                _propose(reds);
                return;
            }
            uint256[] memory lastIds = netted.getOpenDebtorIOUs(second.creditor);
            for (uint256 j; j < lastIds.length; ++j) {
                IOU memory last = netted.getIOU(lastIds[j]);
                if (last.senior || last.creditor != first.debtor) continue;
                Reduction[] memory reds = new Reduction[](3);
                reds[0] = Reduction(first.id, first.remaining);
                reds[1] = Reduction(second.id, second.remaining);
                reds[2] = Reduction(last.id, last.remaining);
                _propose(reds);
                return;
            }
        }
    }

    function _propose(Reduction[] memory reds) private {
        uint256 amount = type(uint256).max;
        for (uint256 i; i < reds.length; ++i) if (reds[i].amount < amount) amount = reds[i].amount;
        for (uint256 i; i < reds.length; ++i) {
            reds[i].amount = amount;
            for (uint256 j = i; j != 0 && reds[j].iouId < reds[j - 1].iouId; --j) {
                (reds[j], reds[j - 1]) = (reds[j - 1], reds[j]);
            }
        }
        uint256 round = netted.currentRoundId();
        try netted.proposeClearing(round, reds) {
            (bytes32 best,,,) = netted.rounds(round);
            if (best == keccak256(abi.encode(reds))) {
                proposedRound = round;
                delete proposed;
                for (uint256 i; i < reds.length; ++i) proposed.push(reds[i]);
            }
        } catch {}
    }

    function finalize() external {
        if (proposed.length == 0) return;
        (, uint64 end) = netted.roundWindow(proposedRound);
        if (block.timestamp < end) vm.warp(end);
        try netted.finalizeRound(proposedRound, proposed) { delete proposed; } catch {}
    }

    function _iou(uint256 seed) private view returns (IOU memory) {
        uint256 count = netted.iouCount();
        return netted.getIOU(count == 0 ? 0 : seed % count + 1);
    }
}

contract NettedInvariantTest is RecoveryFixture {
    NettedHandler private handler;

    function deployNetted() internal override returns (Netted) {
        return new InvariantNetted(address(lusd), address(lcol), address(router), address(pair), config());
    }

    function setUp() public override {
        super.setUp();
        join(vm.addr(104), 45 * COL);
        issue(A_KEY, bob, UNIT, START + 300);
        issue(B_KEY, carol, UNIT, START + 300);
        issue(C_KEY, alice, UNIT, START + 300);
        handler = new NettedHandler(netted, lusd, lcol, pair);
        netted.grantRole(netted.OFFICER_ROLE(), address(handler));
        netted.grantRole(netted.LIQUIDATOR_ROLE(), address(handler));
        handler.fund(4);
    }

    function targetContracts() external view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function invariant_BalancesDebtIndexesAndRewards() external view {
        address[] memory members = netted.getMembers();
        uint256 rewards = netted.solverRewards(address(handler));
        uint256 requiredLusd = netted.defaultFund() + netted.rewardPool() + rewards;
        uint256 requiredLcol;
        uint256 count = netted.iouCount();
        for (uint256 i; i < members.length; ++i) {
            address account = members[i];
            Member memory member = netted.getMember(account);
            requiredLcol += member.deposit + netted.seized(account);
            requiredLusd += netted.recoveryPot(account);
            uint256[] memory open = netted.getOpenDebtorIOUs(account);
            uint256 debt;
            uint256 expectedOpen;
            uint256 receivables;
            for (uint256 id = 1; id <= count; ++id) {
                IOU memory iou = netted.getIOU(id);
                if (iou.debtor == account && iou.state == IOUState.Open) {
                    debt += iou.remaining;
                    ++expectedOpen;
                    uint256 index = InvariantNetted(address(netted)).indexOf(id);
                    assert(index > 0 && index <= open.length && open[index - 1] == id);
                }
                if (iou.state != IOUState.Open) assert(InvariantNetted(address(netted)).indexOf(id) == 0);
                if (iou.creditor == account && !iou.released && (iou.state == IOUState.Open || iou.state == IOUState.Defaulted)) {
                    ++receivables;
                }
            }
            assert(open.length == expectedOpen && member.outstanding == debt);
            assert(netted.openAsCreditorCount(account) == receivables);
        }
        assert(lusd.balanceOf(address(netted)) >= requiredLusd && lcol.balanceOf(address(netted)) >= requiredLcol);
        assert(netted.rewardPool() + rewards + handler.claimed() == handler.funded());
    }
}
