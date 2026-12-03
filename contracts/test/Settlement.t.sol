// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ClearingFixture} from "./Clearing.t.sol";
import {
    IOUState, MemberStatus, Reduction, NotDebtor, ExceedsRemaining, IOUNotOpen, InvalidAmount,
    NothingToClaim, IOUSettled, RewardPoolFunded, SolverRewardsClaimed, ClearingApplied, ClearingVoided
} from "../src/libraries/NettedTypes.sol";

contract SettlementTest is ClearingFixture {
    function approveLusd(address account, uint256 amount) private {
        lusd.mint(account, amount);
        vm.prank(account);
        lusd.approve(address(netted), amount);
    }

    function fundRewards(uint256 amount) private {
        approveLusd(carol, amount);
        vm.expectEmit(true, false, false, true, address(netted));
        emit RewardPoolFunded(carol, amount);
        vm.prank(carol);
        netted.fundRewardPool(amount);
    }

    function testPartialSettlementAndFullSettlementDuringGrace() external {
        uint256 id = issue(A_KEY, bob, 2 * UNIT, uint64(START + 10));
        approveLusd(alice, 2 * UNIT);
        vm.expectEmit(true, false, false, true, address(netted));
        emit IOUSettled(id, UNIT, UNIT);
        vm.prank(alice);
        netted.settle(id, UNIT);
        assert(netted.getIOU(id).remaining == UNIT && netted.getIOU(id).state == IOUState.Open);
        assert(netted.openAsCreditorCount(bob) == 1 && lusd.balanceOf(bob) == UNIT);

        vm.warp(START + 11);
        vm.prank(alice);
        netted.settle(id, UNIT);
        assert(netted.getIOU(id).state == IOUState.Settled && netted.getIOU(id).remaining == 0);
        (,,,,, uint256 settledVolume) = netted.members(alice);
        assert(settledVolume == 2 * UNIT && netted.availableCredit(alice) == 8 * UNIT);
        assert(netted.openIds(alice).length == 0 && netted.openAsCreditorCount(bob) == 0);
        assert(lusd.balanceOf(bob) == 2 * UNIT && lusd.balanceOf(address(netted)) == 0);
    }

    function testRejectsNonDebtorClosedIOUAndInvalidAmount() external {
        uint256 id = issue(A_KEY, bob, UNIT, uint64(START + 10));
        vm.expectRevert(NotDebtor.selector);
        netted.settle(id, UNIT);
        vm.prank(alice);
        vm.expectRevert(ExceedsRemaining.selector);
        netted.settle(id, 0);
        vm.prank(alice);
        vm.expectRevert(ExceedsRemaining.selector);
        netted.settle(id, UNIT + 1);
        vm.prank(bob);
        netted.cancelIOU(id);
        vm.prank(alice);
        vm.expectRevert(IOUNotOpen.selector);
        netted.settle(id, UNIT);
    }

    function testDebtAndCountersStayIntactOnFailedPayment() external {
        uint256 id = issue(A_KEY, bob, UNIT, uint64(START + 10));
        lusd.mint(alice, UNIT);
        vm.prank(alice);
        (bool paid,) = address(netted).call(abi.encodeCall(netted.settle, (id, UNIT)));
        assert(!paid);
        assert(netted.getIOU(id).remaining == UNIT && netted.getIOU(id).state == IOUState.Open);
        assert(netted.availableCredit(alice) == 7 * UNIT && netted.openAsCreditorCount(bob) == 1);
    }

    function testSettlementRoutesBridgeAndDefaultedCreditorPayments() external {
        uint256 normal = issue(A_KEY, bob, UNIT, uint64(START + 10));
        uint256 bridge = netted.seedBridge(alice, UNIT, uint64(START + 10));
        netted.setStatus(bob, MemberStatus.InDefault);
        approveLusd(alice, 2 * UNIT);
        vm.prank(alice);
        netted.settle(normal, UNIT);
        vm.prank(alice);
        netted.settle(bridge, UNIT);

        assert(netted.recoveryPot(bob) == UNIT && netted.defaultFund() == UNIT);
        assert(lusd.balanceOf(bob) == 0 && lusd.balanceOf(address(netted)) == 2 * UNIT);
        assert(netted.openAsCreditorCount(bob) == 0 && netted.openAsCreditorCount(address(netted)) == 0);
        assert(netted.getIOU(bridge).state == IOUState.Settled && netted.openIds(alice).length == 0);
    }

    function testSettlementVoidsWinningProposalWithoutRewardOrReductions() external {
        fundRewards(UNIT);
        Reduction[] memory reds = cycle(UNIT);
        netted.proposeClearing(0, reds);
        approveLusd(alice, 1);
        vm.prank(alice);
        netted.settle(1, 1);
        vm.warp(START + 45);
        vm.expectEmit(true, false, false, true, address(netted));
        emit ClearingVoided(0);
        netted.finalizeRound(0, reds);

        assert(netted.getIOU(1).remaining == UNIT - 1 && netted.getIOU(2).remaining == UNIT);
        assert(netted.getIOU(3).remaining == UNIT && netted.rewardPool() == UNIT);
        assert(netted.solverRewards(address(this)) == 0);
    }

    function testWinnerAccruesAndClaimsRewardOnce() external {
        fundRewards(UNIT);
        Reduction[] memory reds = cycle(UNIT);
        vm.prank(alice);
        netted.proposeClearing(0, reds);
        vm.warp(START + 45);
        vm.expectEmit(true, true, false, true, address(netted));
        emit ClearingApplied(0, alice, 3 * UNIT, 3, 100_000);
        netted.finalizeRound(0, reds);
        assert(netted.rewardPool() == 900_000 && netted.solverRewards(alice) == 100_000);
        assert(lusd.balanceOf(address(netted)) == UNIT && lusd.balanceOf(alice) == 0);

        vm.expectRevert(NothingToClaim.selector);
        netted.claimSolverRewards();
        vm.expectEmit(true, false, false, true, address(netted));
        emit SolverRewardsClaimed(alice, 100_000);
        vm.prank(alice);
        netted.claimSolverRewards();
        assert(netted.solverRewards(alice) == 0 && lusd.balanceOf(alice) == 100_000);
        assert(lusd.balanceOf(address(netted)) == netted.rewardPool());
        vm.prank(alice);
        vm.expectRevert(NothingToClaim.selector);
        netted.claimSolverRewards();
    }

    function testNoRewardBelowScoreOrWithInsufficientPool() external {
        fundRewards(99_999);
        Reduction[] memory reds = cycle(UNIT);
        for (uint256 i; i < reds.length; ++i) reds[i].amount = 100_000;
        netted.proposeClearing(0, reds);
        vm.warp(START + 45);
        netted.finalizeRound(0, reds);
        assert(netted.getIOU(1).remaining == 900_000 && netted.rewardPool() == 99_999);
        assert(netted.solverRewards(address(this)) == 0);

        for (uint256 i; i < reds.length; ++i) reds[i].amount = 900_000;
        netted.proposeClearing(1, reds);
        vm.warp(START + 90);
        netted.finalizeRound(1, reds);
        assert(netted.getIOU(1).state == IOUState.Cleared && netted.rewardPool() == 99_999);
        assert(netted.solverRewards(address(this)) == 0);
    }

    function testNoRewardBelowScoreEvenWithSufficientPool() external {
        fundRewards(UNIT);
        Reduction[] memory reds = cycle(100_000);
        netted.proposeClearing(0, reds);
        vm.warp(START + 45);
        netted.finalizeRound(0, reds);
        assert(netted.getIOU(1).state == IOUState.Cleared && netted.rewardPool() == UNIT);
        assert(netted.solverRewards(address(this)) == 0);
    }

    function testRejectsZeroFunding() external {
        vm.expectRevert(InvalidAmount.selector);
        netted.fundRewardPool(0);
        assert(netted.rewardPool() == 0);
    }
}
