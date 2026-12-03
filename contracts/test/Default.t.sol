// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Netted} from "../src/Netted.sol";
import {IOUVm} from "./IOUIssuance.t.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";
import {MockRouter} from "./mocks/MockRouter.sol";
import {MockHTS} from "./mocks/MockHTS.sol";
import {
    IOUAuth, IOUState, MemberStatus, Params, AboveMaxLtv, StepTooLarge, DebtorNotActive, BridgeCap,
    FundTooLow, BridgeAboveLtv, InvalidDue, AlreadyInDefault, ChunkTooLarge, Cooldown, SlippageTooHigh,
    StillSeized, NotWritableOff, AssociationFailed, BridgeLoanIssued
} from "../src/libraries/NettedTypes.sol";

abstract contract RecoveryFixture {
    IOUVm internal constant vm = IOUVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint64 internal constant START = 1_700_000_000;
    uint256 internal constant UNIT = 1e6;
    uint256 internal constant COL = 1e8;
    uint256 internal constant A_KEY = 101;
    uint256 internal constant B_KEY = 102;
    uint256 internal constant C_KEY = 103;
    Netted internal netted;
    MockERC20 internal lusd;
    MockERC20 internal lcol;
    MockPair internal pair;
    MockRouter internal router;
    address internal alice;
    address internal bob;
    address internal carol;

    function config() internal pure returns (Params memory p) {
        p.baseLtvBps = 4000;
        p.maxLtvBps = 6000;
        p.maintenanceLtvBps = 7500;
        p.maxStepUpBps = 5000;
        p.minStepUp = 5 * UNIT;
        p.maxBridgeLoan = 20 * UNIT;
        p.maxBridgePerMember = 40 * UNIT;
        p.bridgeFeeBps = 100;
        p.maxBridgeDuration = 900;
        p.bridgeLtvBps = 7500;
        p.maxChunkBps = 3400;
        p.liquidationCooldown = 10;
        p.maxSlippageBps = 300;
        p.solverRewardPerRound = 100_000;
        p.minScoreForReward = UNIT;
        p.minIOUAmount = 10_000;
        p.maxOpenPerDebtor = 64;
        p.clearSafetySec = 75;
    }

    function setUp() public virtual {
        vm.warp(START);
        alice = vm.addr(A_KEY);
        bob = vm.addr(B_KEY);
        carol = vm.addr(C_KEY);
        lusd = new MockERC20("LUSD", 6);
        lcol = new MockERC20("LCOL", 8);
        pair = new MockPair(address(lcol), address(lusd), uint112(1_000 * COL), uint112(850 * UNIT));
        router = new MockRouter(pair);
        lusd.mint(address(router), 10_000 * UNIT);
        netted = deployNetted();
        netted.grantRole(netted.OFFICER_ROLE(), address(this));
        netted.grantRole(netted.LIQUIDATOR_ROLE(), address(this));
        lusd.mint(address(this), 2_000 * UNIT);
        lusd.approve(address(netted), type(uint256).max);
        netted.seedDefaultFund(200 * UNIT);
        join(alice, 45 * COL);
        join(bob, 45 * COL);
        join(carol, 45 * COL);
    }

    function deployNetted() internal virtual returns (Netted) {
        return new Netted(address(lusd), address(lcol), address(router), address(pair), 45, 15, 60, config());
    }

    function join(address who, uint256 amount) internal {
        lcol.mint(who, amount);
        vm.prank(who);
        lcol.approve(address(netted), type(uint256).max);
        vm.prank(who);
        netted.join(amount);
    }

    function issue(uint256 key, address to, uint256 amount, uint64 dueAt) internal returns (uint256) {
        IOUAuth memory auth =
            IOUAuth(vm.addr(key), to, amount, dueAt, bytes32(0), netted.iouCount(), uint64(block.timestamp + 60));
        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01", netted.domainSeparator(), keccak256(abi.encode(netted.IOU_AUTH_TYPEHASH(), auth))
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return netted.issueIOU(auth, abi.encodePacked(r, s, v));
    }

    function sell(address who, uint256 amount) internal {
        netted.liquidationSwap(who, amount, netted.quoteOut(amount), uint64(block.timestamp), bytes32(0));
    }
}

contract DefaultTest is RecoveryFixture {
    function testOfficerLimitsAndStatus() external {
        netted.setCreditLimit(alice, 3 * UNIT, bytes32(0));
        vm.expectRevert(StepTooLarge.selector);
        netted.setCreditLimit(alice, 8 * UNIT + 1, bytes32(0));
        netted.setCreditLimit(alice, 8 * UNIT, bytes32(0));
        vm.expectRevert(AboveMaxLtv.selector);
        netted.setCreditLimit(alice, 23 * UNIT, bytes32(0));
        netted.setStatus(alice, MemberStatus.AtRisk, bytes32(0));
        assert(netted.getMember(alice).status == MemberStatus.AtRisk);
        vm.expectRevert(DebtorNotActive.selector);
        netted.setStatus(alice, MemberStatus.InDefault, bytes32(0));
        netted.setStatus(alice, MemberStatus.Active, bytes32(0));
        issue(A_KEY, bob, 7 * UNIT, START + 120);
        pair.setReserves(uint112(1_000 * COL), uint112(100 * UNIT));
        netted.setCreditLimit(alice, 6 * UNIT, bytes32(0));
        assert(netted.availableCredit(alice) == 0);
    }

    function testS4BridgeAndCollateralLimit() external {
        issue(A_KEY, bob, 12 * UNIT, START + 120);
        vm.expectEmit(true, true, false, true, address(netted));
        emit BridgeLoanIssued(alice, 2, 11 * UNIT, START + 900, bytes32(0));
        uint256 id = netted.bridgeLoan(alice, 11 * UNIT, 900, bytes32(0));
        assert(netted.getIOU(id).senior && netted.getIOU(id).remaining == 11_110_000);
        assert(netted.getMember(alice).outstanding == 23_110_000);
        assert(lusd.balanceOf(alice) == 11 * UNIT && netted.defaultFund() == 189 * UNIT);
        assert(netted.openAsCreditorCount(address(netted)) == 0);
        vm.expectRevert(BridgeAboveLtv.selector);
        netted.bridgeLoan(alice, 6 * UNIT, 60, bytes32(0));
        vm.expectRevert(InvalidDue.selector);
        netted.bridgeLoan(alice, UNIT, 901, bytes32(0));
        vm.expectRevert(BridgeCap.selector);
        netted.bridgeLoan(alice, 21 * UNIT, 60, bytes32(0));
        Params memory p = config();
        p.maxBridgePerMember = 12 * UNIT;
        netted.setParams(p);
        vm.expectRevert(BridgeCap.selector);
        netted.bridgeLoan(alice, UNIT, 60, bytes32(0));
    }

    function testDefaultMovesAll64ClaimsAndClearsOpenIndex() external {
        for (uint256 i; i < 64; ++i) issue(A_KEY, bob, 10_000, START + 1);
        vm.warp(START + 61);
        vm.expectRevert(InvalidDue.selector);
        netted.declareDefault(1);
        vm.warp(START + 62);
        netted.declareDefault(1);
        assert(netted.getDefaultedDebtorIOUs(alice).length == 64);
        assert(netted.getOpenDebtorIOUs(alice).length == 0 && netted.openAsCreditorCount(bob) == 64);
        assert(netted.getMember(alice).outstanding == 0 && netted.seized(alice) == 45 * COL);
        for (uint256 id = 1; id <= 64; ++id) assert(netted.getIOU(id).state == IOUState.Defaulted);
        vm.expectRevert(AlreadyInDefault.selector);
        netted.declareDefault(1);
    }

    function testLiquidationGuardsAndReturnsUnsoldCollateralAfterBridgeRecovery() external {
        uint256 trade = issue(A_KEY, bob, 3 * UNIT, START + 1);
        uint256 bridge = netted.bridgeLoan(alice, UNIT, 20, bytes32(0));
        vm.warp(START + 62);
        netted.declareDefault(trade);
        vm.expectRevert(StillSeized.selector);
        netted.distributeRecovery(alice);
        vm.expectRevert(ChunkTooLarge.selector);
        netted.liquidationSwap(alice, 16 * COL, 0, uint64(block.timestamp), bytes32(0));
        vm.expectRevert(SlippageTooHigh.selector);
        netted.liquidationSwap(alice, 8 * COL, 0, uint64(block.timestamp), bytes32(0));
        sell(alice, 8 * COL);
        uint256 proceeds = netted.recoveryPot(alice);
        vm.expectRevert(Cooldown.selector);
        netted.liquidationSwap(alice, COL, 0, uint64(block.timestamp), bytes32(0));
        netted.distributeRecovery(alice);
        assert(lusd.balanceOf(bob) == 3 * UNIT && netted.defaultFund() == 200_010_000);
        assert(netted.getIOU(bridge).remaining == 0 && netted.getIOU(trade).remaining == 0);
        assert(netted.getMember(alice).status == MemberStatus.Exited && lcol.balanceOf(alice) == 37 * COL);
        assert(lusd.balanceOf(alice) == UNIT + proceeds - 4_010_000);
        join(alice, 2 * COL);
        assert(netted.getMembers().length == 3 && netted.getDefaultedDebtorIOUs(alice).length == 0);
    }

    function testProRataShortfallAndWriteOffUnblockDefaultedCreditor() external {
        uint256 first = issue(A_KEY, bob, 2 * UNIT, START + 1);
        uint256 second = issue(A_KEY, carol, 4 * UNIT, START + 1);
        uint256 third = issue(B_KEY, carol, UNIT, START + 1);
        uint256 bridge = netted.bridgeLoan(alice, UNIT, 20, bytes32(0));
        vm.warp(START + 62);
        netted.declareDefault(first);
        netted.declareDefault(third);
        vm.expectRevert(NotWritableOff.selector);
        netted.writeOff(first);
        pair.setReserves(uint112(1_000 * COL), uint112(100 * UNIT));
        sell(alice, 15 * COL);
        vm.warp(START + 72);
        sell(alice, 15 * COL);
        vm.warp(START + 82);
        sell(alice, 15 * COL);
        uint256 budget = netted.recoveryPot(alice) - 1_010_000;
        netted.distributeRecovery(alice);
        assert(netted.getIOU(bridge).remaining == 0);
        assert(netted.getIOU(first).remaining == 2 * UNIT - budget / 3);
        assert(netted.getIOU(second).remaining == 4 * UNIT - budget * 2 / 3);
        assert(netted.recoveryPot(bob) == budget / 3 && lusd.balanceOf(carol) == budget * 2 / 3);
        assert(netted.getMember(alice).status == MemberStatus.Exited && netted.openAsCreditorCount(bob) == 1);
        netted.writeOff(first);
        assert(netted.getIOU(first).state == IOUState.WrittenOff && netted.openAsCreditorCount(bob) == 0);
        netted.distributeRecovery(bob);
        assert(netted.getMember(bob).status == MemberStatus.Exited && lcol.balanceOf(bob) == 45 * COL);
    }

    function testAdminAssociationUsesContractAndBothTokens() external {
        MockHTS mock = new MockHTS();
        MockHTS hts = MockHTS(address(0x167));
        vm.etch(address(hts), address(mock).code);
        hts.setResponse(167);
        vm.expectRevert(AssociationFailed.selector);
        netted.associateTokens();
        hts.setResponse(22);
        netted.associateTokens();
        assert(hts.account() == address(netted));
        assert(hts.tokens(0) == address(lusd) && hts.tokens(1) == address(lcol));
    }

    function testRecoveryPaysOlderBridgeFirstAfterSwapAndPop() external {
        uint256 trade = issue(A_KEY, bob, UNIT, START + 1);
        uint256 older = netted.bridgeLoan(alice, 2 * UNIT, 1, bytes32(0));
        uint256 younger = netted.bridgeLoan(alice, 2 * UNIT, 1, bytes32(0));
        vm.prank(bob);
        netted.cancelIOU(trade);
        assert(netted.getOpenDebtorIOUs(alice)[0] == younger);
        vm.warp(START + 62);
        netted.declareDefault(older);
        pair.setReserves(uint112(1_000 * COL), uint112(70 * UNIT));
        sell(alice, 15 * COL);
        vm.warp(START + 72);
        sell(alice, 15 * COL);
        vm.warp(START + 82);
        sell(alice, 15 * COL);
        uint256 pot = netted.recoveryPot(alice);
        assert(pot > 2_020_000 && pot < 4_040_000);
        netted.distributeRecovery(alice);
        assert(netted.getIOU(older).remaining == 0 && netted.getIOU(younger).remaining == 4_040_000 - pot);
    }

    function testSecondRecoveryAfterLateReceivableSettles() external {
        uint256 debt = issue(A_KEY, bob, 5 * UNIT, START + 1);
        uint256 receivable = issue(C_KEY, alice, 2 * UNIT, START + 100);
        vm.warp(START + 62);
        netted.declareDefault(debt);
        pair.setReserves(uint112(1_000 * COL), uint112(50 * UNIT));
        sell(alice, 15 * COL);
        vm.warp(START + 72);
        sell(alice, 15 * COL);
        vm.warp(START + 82);
        sell(alice, 15 * COL);
        netted.distributeRecovery(alice);
        uint256 first = lusd.balanceOf(bob);
        assert(netted.getMember(alice).status == MemberStatus.InDefault && first > 0);
        lusd.mint(carol, 2 * UNIT);
        vm.prank(carol);
        lusd.approve(address(netted), 2 * UNIT);
        vm.prank(carol);
        netted.settle(receivable, 2 * UNIT);
        assert(netted.recoveryPot(alice) == 2 * UNIT);
        netted.distributeRecovery(alice);
        assert(lusd.balanceOf(bob) == first + 2 * UNIT && netted.getMember(alice).status == MemberStatus.Exited);
    }
}
