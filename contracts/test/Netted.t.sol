// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Netted} from "../src/Netted.sol";
import {
    Member, MemberStatus, Params, InvalidAmount, DebtorNotActive, InsufficientCredit, MemberJoined, DepositChanged
} from "../src/libraries/NettedTypes.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";

interface Vm {
    function expectRevert(bytes4 selector) external;
    function expectEmit(bool, bool, bool, bool, address) external;
}

contract NettedHarness is Netted {
    constructor(address lusd, address lcol, address pair_, Params memory config)
        Netted(lusd, lcol, address(0), pair_, 45, 15, 60, config)
    {}

    function member(address account) external view returns (Member memory) {
        return members[account];
    }

    function setOutstanding(address account, uint256 outstanding) external {
        members[account].outstanding = outstanding;
    }

    function markExited(address account, uint256 settledVolume) external {
        members[account].status = MemberStatus.Exited;
        members[account].settledVolume = settledVolume;
        defaultedAsDebtor[account].push(1);
    }

    function setPair(address newPair) external {
        pair = MockPair(newPair);
    }

    function membershipCounts(address account) external view returns (uint256, uint256) {
        return (memberList.length, defaultedAsDebtor[account].length);
    }
}

contract NettedTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    MockERC20 private lusd;
    MockERC20 private lcol;
    NettedHarness private netted;

    function setUp() external {
        lusd = new MockERC20("LUSD", 6);
        lcol = new MockERC20("LCOL", 8);
        MockPair pair = new MockPair(address(lcol), address(lusd), 100e8, 200e6);
        Params memory config;
        config.baseLtvBps = 4000;
        config.maxLtvBps = 6000;
        netted = new NettedHarness(address(lusd), address(lcol), address(pair), config);
        lcol.mint(address(this), 100e8);
        lcol.approve(address(netted), type(uint256).max);
    }

    function testJoinPullsCollateralAndSetsInitialLimit() external {
        vm.expectEmit(true, false, false, true, address(netted));
        emit MemberJoined(address(this), 10e8, 8e6);
        netted.join(10e8);
        Member memory member = netted.member(address(this));
        assert(member.status == MemberStatus.Active && member.joinedAt == block.timestamp);
        assert(member.deposit == 10e8 && member.creditLimit == 8e6 && member.outstanding == 0);
        assert(netted.collateralValue(address(this)) == 20e6 && netted.availableCredit(address(this)) == 8e6);
        assert(lcol.balanceOf(address(netted)) == 10e8 && lcol.balanceOf(address(this)) == 90e8);
        assert(netted.memberList(0) == address(this));
    }

    function testJoinRejectsZeroAndDuplicate() external {
        vm.expectRevert(InvalidAmount.selector);
        netted.join(0);
        netted.join(10e8);
        vm.expectRevert(InvalidAmount.selector);
        netted.join(10e8);
        assert(lcol.balanceOf(address(netted)) == 10e8);
    }

    function testRejoinPreservesHistoryAndResetsMembership() external {
        netted.join(10e8);
        netted.setOutstanding(address(this), 7e6);
        netted.markExited(address(this), 3e6);
        netted.join(5e8);
        Member memory member = netted.member(address(this));
        (uint256 count, uint256 defaulted) = netted.membershipCounts(address(this));
        assert(count == 1 && defaulted == 0);
        assert(member.deposit == 5e8 && member.creditLimit == 4e6);
        assert(member.status == MemberStatus.Active && member.outstanding == 0 && member.settledVolume == 3e6);
    }

    function testAddDepositMovesTokensWithoutRaisingCreditLimit() external {
        netted.join(10e8);
        vm.expectEmit(true, false, false, true, address(netted));
        emit DepositChanged(address(this), 12e8);
        netted.addDeposit(2e8);
        Member memory member = netted.member(address(this));
        assert(member.deposit == 12e8 && member.creditLimit == 8e6);
        assert(lcol.balanceOf(address(netted)) == 12e8);
    }

    function testWithdrawChecksLtvAtBoundaryAndClampsLimit() external {
        netted.join(10e8);
        netted.setOutstanding(address(this), 6e6 + 1);
        vm.expectRevert(InsufficientCredit.selector);
        netted.withdrawDeposit(5e8);
        assert(netted.member(address(this)).deposit == 10e8 && lcol.balanceOf(address(netted)) == 10e8);

        netted.setOutstanding(address(this), 6e6);
        vm.expectEmit(true, false, false, true, address(netted));
        emit DepositChanged(address(this), 5e8);
        netted.withdrawDeposit(5e8);
        Member memory member = netted.member(address(this));
        assert(member.deposit == 5e8 && member.creditLimit == 6e6);
        assert(netted.availableCredit(address(this)) == 0 && lcol.balanceOf(address(this)) == 95e8);
    }

    function testDepositOperationsRejectInactiveAndInvalidAmounts() external {
        vm.expectRevert(DebtorNotActive.selector);
        netted.addDeposit(1e8);
        vm.expectRevert(DebtorNotActive.selector);
        netted.withdrawDeposit(1e8);
        netted.join(10e8);
        vm.expectRevert(InvalidAmount.selector);
        netted.addDeposit(0);
        vm.expectRevert(InvalidAmount.selector);
        netted.withdrawDeposit(0);
        vm.expectRevert(InvalidAmount.selector);
        netted.withdrawDeposit(10e8 + 1);
    }

    function testPriceWorksWithEitherTokenOrder() external {
        assert(netted.collateralPrice() == 2e6);
        netted.setPair(address(new MockPair(address(lusd), address(lcol), 200e6, 100e8)));
        assert(netted.collateralPrice() == 2e6 && netted.collateralValueOf(5e8) == 10e6);
    }

    function testAvailableCreditFloorsAtZero() external {
        netted.join(10e8);
        netted.setOutstanding(address(this), 8e6 + 1);
        assert(netted.availableCredit(address(this)) == 0);
    }
}
