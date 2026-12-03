// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IOUHarness, IOUVm} from "./IOUIssuance.t.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";
import {
    IOUAuth, IOUState, MemberStatus, Params, Reduction, WrongRound, PreviousRoundPending,
    RoundNotOver, RoundExpired, AlreadyFinalized, NoProposal, HashMismatch, TooManyReductions,
    NotSorted, Overdue, ExceedsRemaining, PartyInDefault, NotConserved, SeniorNotClearable,
    IOUNotOpen, ClearingProposed, ClearingVoided, ClearingApplied, IOUReduced
} from "../src/libraries/NettedTypes.sol";

abstract contract ClearingFixture {
    IOUVm internal constant vm = IOUVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant START = 1700000000;
    uint256 internal constant A_KEY = 0xA11CE;
    uint256 internal constant B_KEY = 0xB0B;
    uint256 internal constant C_KEY = 0xCA401;
    uint256 internal constant UNIT = 1e6;

    IOUHarness internal netted;
    MockERC20 internal lusd;
    address internal alice;
    address internal bob;
    address internal carol;

    function setUp() public {
        vm.warp(START);
        alice = vm.addr(A_KEY);
        bob = vm.addr(B_KEY);
        carol = vm.addr(C_KEY);
        lusd = new MockERC20("LUSD", 6);
        MockERC20 lcol = new MockERC20("LCOL", 8);
        MockPair pair = new MockPair(address(lcol), address(lusd), 100e8, 200e6);
        Params memory p;
        p.baseLtvBps = 4000;
        p.maxLtvBps = 6000;
        p.minIOUAmount = 10_000;
        p.maxOpenPerDebtor = 64;
        p.clearSafetySec = 75;
        p.minScoreForReward = UNIT;
        p.solverRewardPerRound = 100_000;
        netted = new IOUHarness(address(lusd), address(lcol), address(pair), p);
        join(lcol, alice);
        join(lcol, bob);
        join(lcol, carol);
    }

    function join(MockERC20 lcol, address account) private {
        lcol.mint(account, 10e8);
        vm.prank(account);
        lcol.approve(address(netted), 10e8);
        vm.prank(account);
        netted.join(10e8);
    }

    function issue(uint256 key, address creditor, uint256 amount, uint64 dueAt) internal returns (uint256) {
        IOUAuth memory auth = IOUAuth(vm.addr(key), creditor, amount, dueAt, bytes32(0), netted.iouCount(), uint64(START + 500));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, netted.digest(auth));
        return netted.issueIOU(auth, abi.encodePacked(r, s, v));
    }

    function cycle(uint256 amount) internal returns (Reduction[] memory reds) {
        reds = new Reduction[](3);
        reds[0] = Reduction(issue(A_KEY, bob, amount, uint64(START + 500)), amount);
        reds[1] = Reduction(issue(B_KEY, carol, amount, uint64(START + 500)), amount);
        reds[2] = Reduction(issue(C_KEY, alice, amount, uint64(START + 500)), amount);
    }
}

contract ClearingTest is ClearingFixture {
    function testThreePartyCycleClosesIOUsAndRestoresCredit() external {
        Reduction[] memory reds = cycle(2 * UNIT);
        assert(netted.proposeClearing(0, reds) == 6 * UNIT);
        assert(netted.getIOU(1).remaining == 2 * UNIT);
        vm.warp(START + 45);
        vm.expectEmit(true, false, false, true, address(netted));
        emit IOUReduced(1, 2 * UNIT, 0);
        vm.expectEmit(true, false, false, true, address(netted));
        emit IOUReduced(2, 2 * UNIT, 0);
        vm.expectEmit(true, false, false, true, address(netted));
        emit IOUReduced(3, 2 * UNIT, 0);
        vm.expectEmit(true, true, false, true, address(netted));
        emit ClearingApplied(0, address(this), 6 * UNIT, 3, 0);
        netted.finalizeRound(0, reds);

        for (uint256 id = 1; id <= 3; ++id) {
            assert(netted.getIOU(id).state == IOUState.Cleared && netted.getIOU(id).remaining == 0);
        }
        assert(netted.availableCredit(alice) == 8 * UNIT && netted.openIds(alice).length == 0);
        assert(netted.availableCredit(bob) == 8 * UNIT && netted.openAsCreditorCount(bob) == 0);
        assert(netted.availableCredit(carol) == 8 * UNIT && netted.solverRewards(address(this)) == 0);
    }

    function testBilateralAndBestProposalSelection() external {
        Reduction[] memory reds = new Reduction[](2);
        reds[0] = Reduction(issue(A_KEY, bob, 4 * UNIT, uint64(START + 500)), UNIT);
        reds[1] = Reduction(issue(B_KEY, alice, 4 * UNIT, uint64(START + 500)), UNIT);
        netted.proposeClearing(0, reds);
        reds[0].amount = 2 * UNIT;
        reds[1].amount = 2 * UNIT;
        vm.prank(alice);
        netted.proposeClearing(0, reds);
        reds[0].amount = UNIT;
        reds[1].amount = UNIT;
        vm.expectEmit(true, true, false, true, address(netted));
        emit ClearingProposed(0, address(this), 2 * UNIT, false);
        netted.proposeClearing(0, reds);
        (bytes32 bestHash, uint256 score, address solver,) = netted.rounds(0);
        assert(solver == alice && score == 4 * UNIT && bestHash != keccak256(abi.encode(reds)));
        reds[0].amount = 2 * UNIT;
        reds[1].amount = 2 * UNIT;
        vm.warp(START + 45);
        netted.finalizeRound(0, reds);
        assert(netted.getIOU(1).remaining == 2 * UNIT && netted.getIOU(2).remaining == 2 * UNIT);
    }

    function testRejectsUnbalancedUnsortedDuplicateAndInvalidCount() external {
        Reduction[] memory reds = cycle(2 * UNIT);
        reds[2].amount = UNIT;
        vm.expectRevert(NotConserved.selector);
        netted.proposeClearing(0, reds);
        reds[2].iouId = reds[1].iouId;
        vm.expectRevert(NotSorted.selector);
        netted.proposeClearing(0, reds);
        reds[2].iouId = 1;
        vm.expectRevert(NotSorted.selector);
        netted.proposeClearing(0, reds);
        vm.expectRevert(TooManyReductions.selector);
        netted.proposeClearing(0, new Reduction[](0));
        vm.expectRevert(TooManyReductions.selector);
        netted.proposeClearing(0, new Reduction[](129));
    }

    function testRejectsOverdueSeniorAndInvalidReduction() external {
        Reduction[] memory reds = new Reduction[](1);
        reds[0] = Reduction(issue(A_KEY, bob, UNIT, uint64(START + 45 + 75)), UNIT);
        vm.expectRevert(Overdue.selector);
        netted.proposeClearing(0, reds);
        reds[0] = Reduction(issue(A_KEY, bob, UNIT, uint64(START + 45 + 76)), UNIT + 1);
        vm.expectRevert(ExceedsRemaining.selector);
        netted.proposeClearing(0, reds);
        reds[0].amount = 0;
        vm.expectRevert(ExceedsRemaining.selector);
        netted.proposeClearing(0, reds);
        netted.setSenior(reds[0].iouId);
        vm.expectRevert(SeniorNotClearable.selector);
        netted.proposeClearing(0, reds);
    }

    function testRejectsDefaultedPartyAndClosedIOU() external {
        Reduction[] memory reds = cycle(UNIT);
        netted.setStatus(bob, MemberStatus.InDefault);
        vm.expectRevert(PartyInDefault.selector);
        netted.proposeClearing(0, reds);
        netted.setStatus(bob, MemberStatus.Active);
        vm.prank(bob);
        netted.cancelIOU(1);
        vm.expectRevert(IOUNotOpen.selector);
        netted.proposeClearing(0, reds);
    }

    function testRoundTimingHashAndDuplicateFinalize() external {
        Reduction[] memory reds = cycle(UNIT);
        (uint64 start, uint64 end) = netted.roundWindow(0);
        assert(start == START && end == START + 45 && netted.currentRoundId() == 0);
        vm.expectRevert(WrongRound.selector);
        netted.proposeClearing(1, reds);
        vm.expectRevert(RoundNotOver.selector);
        netted.finalizeRound(0, reds);
        netted.proposeClearing(0, reds);
        vm.warp(START + 59);
        reds[0].amount += 1;
        vm.expectRevert(HashMismatch.selector);
        netted.finalizeRound(0, reds);
        reds[0].amount -= 1;
        netted.finalizeRound(0, reds);
        vm.expectRevert(AlreadyFinalized.selector);
        netted.finalizeRound(0, reds);
    }

    function testPreviousRoundGateAndExactExpiry() external {
        Reduction[] memory reds = cycle(UNIT);
        netted.proposeClearing(0, reds);
        vm.warp(START + 59);
        vm.expectRevert(PreviousRoundPending.selector);
        netted.proposeClearing(1, reds);
        vm.warp(START + 60);
        vm.expectRevert(RoundExpired.selector);
        netted.finalizeRound(0, reds);
        assert(netted.proposeClearing(1, reds) == 3 * UNIT);
    }

    function testNoProposalAllowsNextRound() external {
        Reduction[] memory reds = cycle(UNIT);
        vm.warp(START + 45);
        vm.expectRevert(NoProposal.selector);
        netted.finalizeRound(0, reds);
        assert(netted.proposeClearing(1, reds) == 3 * UNIT);
    }

    function testBackToBackRoundsUseUpdatedBalances() external {
        Reduction[] memory reds = cycle(2 * UNIT);
        for (uint256 i; i < reds.length; ++i) reds[i].amount = UNIT;
        netted.proposeClearing(0, reds);
        vm.warp(START + 45);
        vm.expectRevert(PreviousRoundPending.selector);
        netted.proposeClearing(1, reds);
        netted.finalizeRound(0, reds);
        assert(netted.proposeClearing(1, reds) == 3 * UNIT);
        vm.warp(START + 90);
        netted.finalizeRound(1, reds);
        assert(netted.getIOU(1).state == IOUState.Cleared && netted.getIOU(3).state == IOUState.Cleared);
    }

    function testCancellationVoidsProposalWithoutApplyingReductions() external {
        Reduction[] memory reds = cycle(UNIT);
        netted.proposeClearing(0, reds);
        vm.prank(bob);
        netted.cancelIOU(1);
        vm.warp(START + 45);
        vm.expectEmit(true, false, false, true, address(netted));
        emit ClearingVoided(0);
        netted.finalizeRound(0, reds);
        (,,, bool finalized) = netted.rounds(0);
        assert(finalized && netted.getIOU(1).state == IOUState.Cancelled);
        assert(netted.getIOU(2).remaining == UNIT && netted.getIOU(3).remaining == UNIT);
        assert(netted.solverRewards(address(this)) == 0);
    }
}
