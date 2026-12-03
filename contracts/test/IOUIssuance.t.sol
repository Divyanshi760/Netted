// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Netted} from "../src/Netted.sol";
import {
    IOU, IOUAuth, IOUState, MemberStatus, Params, SignatureExpired, BadSignature, NonceUsed,
    DebtorNotActive, CreditorNotActive, SelfIOU, AmountTooSmall, InvalidDue, InsufficientCredit,
    TooManyOpenIOUs, NotCreditor, IOUNotOpen, SeniorNotClearable, IOUIssued, IOUCancelled
} from "../src/libraries/NettedTypes.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";

interface IOUVm {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
    function expectRevert(bytes4 selector) external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function warp(uint256 timestamp) external;
    function chainId(uint256 chainId) external;
    function etch(address target, bytes calldata code) external;
}

contract IOUHarness is Netted {
    constructor(address lusd, address lcol, address pair_, Params memory config)
        Netted(lusd, lcol, address(0), pair_, 45, 15, 60, config)
    {}

    function digest(IOUAuth calldata auth) external view returns (bytes32) {
        return _hashIOUAuth(auth);
    }

    function getIOU(uint256 id) external view returns (IOU memory) {
        return ious[id];
    }

    function setStatus(address account, MemberStatus status) external {
        members[account].status = status;
    }

    function setSenior(uint256 id) external {
        ious[id].senior = true;
    }

    function openIds(address account) external view returns (uint256[] memory) {
        return openAsDebtor[account];
    }

    function close(uint256 id, IOUState state) external {
        _closeIOU(id, state);
    }

    function release(uint256 id) external {
        _releaseCreditor(ious[id]);
    }

    function unmappedBridgeClaim(uint256 id) external {
        ious[id].creditor = address(this);
    }

    function seedBridge(address debtor, uint256 amount, uint64 dueAt) external returns (uint256 id) {
        id = ++iouCount;
        IOU storage iou = ious[id];
        iou.id = id;
        iou.debtor = debtor;
        iou.creditor = address(this);
        iou.original = amount;
        iou.remaining = amount;
        iou.dueAt = dueAt;
        iou.state = IOUState.Open;
        iou.senior = true;
        members[debtor].outstanding += amount;
        openAsDebtor[debtor].push(id);
        openIndex[id] = openAsDebtor[debtor].length;
    }
}

contract IOUIssuanceTest {
    IOUVm private constant vm = IOUVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant DEBTOR_KEY = 0xA11CE;
    uint256 private constant CREDITOR_KEY = 0xB0B;
    uint256 private constant MIN_AMOUNT = 10_000;
    IOUHarness private netted;
    address private debtor;
    address private creditor;

    function setUp() external {
        vm.warp(1700000000);
        debtor = vm.addr(DEBTOR_KEY);
        creditor = vm.addr(CREDITOR_KEY);
        MockERC20 lusd = new MockERC20("LUSD", 6);
        MockERC20 lcol = new MockERC20("LCOL", 8);
        MockPair pair = new MockPair(address(lcol), address(lusd), 100e8, 200e6);
        Params memory config;
        config.baseLtvBps = 4000;
        config.maxLtvBps = 6000;
        config.minIOUAmount = MIN_AMOUNT;
        config.maxOpenPerDebtor = 2;
        netted = new IOUHarness(address(lusd), address(lcol), address(pair), config);
        join(lcol, debtor);
        join(lcol, creditor);
    }

    function join(MockERC20 lcol, address account) private {
        lcol.mint(account, 10e8);
        vm.prank(account);
        lcol.approve(address(netted), 10e8);
        vm.prank(account);
        netted.join(10e8);
    }

    function authorization(uint256 nonce) private view returns (IOUAuth memory) {
        return IOUAuth(debtor, creditor, MIN_AMOUNT, 1700000300, keccak256("report"), nonce, 1700000060);
    }

    function sign(IOUAuth memory auth, uint256 key) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, netted.digest(auth));
        return abi.encodePacked(r, s, v);
    }

    function expectFailure(IOUAuth memory auth, uint256 key, bytes4 selector) private {
        bytes memory signature = sign(auth, key);
        vm.expectRevert(selector);
        netted.issueIOU(auth, signature);
    }

    function testAcceptsVmSignatureAndRecordsIOU() external {
        IOUAuth memory auth = authorization(5);
        bytes memory signature = sign(auth, DEBTOR_KEY);
        vm.expectEmit(true, true, true, true, address(netted));
        emit IOUIssued(1, debtor, creditor, MIN_AMOUNT, auth.dueAt, auth.refHash);
        vm.prank(creditor);
        uint256 id = netted.issueIOU(auth, signature);
        IOU memory iou = netted.getIOU(id);
        assert(id == 1 && iou.id == id && iou.state == IOUState.Open);
        assert(iou.debtor == debtor && iou.creditor == creditor && iou.refHash == auth.refHash);
        assert(iou.original == MIN_AMOUNT && iou.remaining == MIN_AMOUNT && iou.dueAt == auth.dueAt);
        assert(iou.createdAt == block.timestamp && iou.defaultedAt == 0 && !iou.released && !iou.senior);
        assert(netted.availableCredit(debtor) == 8e6 - MIN_AMOUNT && netted.nonceUsed(debtor, 5));
        assert(netted.openAsCreditorCount(creditor) == 1 && netted.openIds(debtor)[0] == id);
    }

    function testViemDigestVector() external {
        vm.chainId(296);
        address fixedAddress = address(0x1000);
        vm.etch(fixedAddress, address(netted).code);
        IOUAuth memory auth = IOUAuth(
            address(0x1001), address(0x1002), 1234567, 1700000300,
            0xdaec791ee7ef1e3ba8fec9a12cc3167417e1ace5d8d332337764084ec935ace7, 42, 1700000060
        );
        assert(netted.IOU_AUTH_TYPEHASH() == 0xec4277035b9641d8af7c3f81cf7ab0dcea28f9727786715d59c8bc0cae40d510);
        assert(IOUHarness(fixedAddress).digest(auth) == 0x557909a078ba2105030aabca53cc28e6660354863e4956aaea1eb94885406883);
    }

    function test01ExpiredSignature() external {
        IOUAuth memory auth = authorization(0);
        vm.warp(auth.expiry + 1);
        expectFailure(auth, CREDITOR_KEY, SignatureExpired.selector);
    }

    function test02WrongSignerAndMalformedSignature() external {
        IOUAuth memory auth = authorization(0);
        expectFailure(auth, CREDITOR_KEY, BadSignature.selector);
        vm.expectRevert(BadSignature.selector);
        netted.issueIOU(auth, hex"00");
    }

    function test03ReusedNonce() external {
        IOUAuth memory auth = authorization(7);
        netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        netted.setStatus(debtor, MemberStatus.InDefault);
        expectFailure(auth, DEBTOR_KEY, NonceUsed.selector);
    }

    function test04InactiveDebtor() external {
        IOUAuth memory auth = authorization(0);
        auth.creditor = debtor;
        netted.setStatus(debtor, MemberStatus.InDefault);
        expectFailure(auth, DEBTOR_KEY, DebtorNotActive.selector);
        assert(!netted.nonceUsed(debtor, 0));
    }

    function test05InactiveCreditor() external {
        IOUAuth memory auth = authorization(0);
        auth.amount = 0;
        netted.setStatus(creditor, MemberStatus.InDefault);
        expectFailure(auth, DEBTOR_KEY, CreditorNotActive.selector);
    }

    function test06SelfIOU() external {
        IOUAuth memory auth = authorization(0);
        auth.creditor = debtor;
        auth.amount = 0;
        expectFailure(auth, DEBTOR_KEY, SelfIOU.selector);
    }

    function test07BelowMinimumAndInvalidDueDate() external {
        IOUAuth memory auth = authorization(0);
        auth.amount = MIN_AMOUNT - 1;
        auth.dueAt = uint64(block.timestamp);
        expectFailure(auth, DEBTOR_KEY, AmountTooSmall.selector);
        auth.amount = MIN_AMOUNT;
        expectFailure(auth, DEBTOR_KEY, InvalidDue.selector);
    }

    function test08AvailableCreditBoundary() external {
        IOUAuth memory auth = authorization(0);
        auth.amount = netted.availableCredit(debtor) + 1;
        expectFailure(auth, DEBTOR_KEY, InsufficientCredit.selector);
        --auth.amount;
        netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        assert(netted.availableCredit(debtor) == 0);
    }

    function test09OpenIOUCapAndAtRiskMembers() external {
        netted.setStatus(debtor, MemberStatus.AtRisk);
        netted.setStatus(creditor, MemberStatus.AtRisk);
        IOUAuth memory auth = authorization(0);
        netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        ++auth.nonce;
        netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        ++auth.nonce;
        expectFailure(auth, DEBTOR_KEY, TooManyOpenIOUs.selector);
    }

    function testCancelRestoresCreditAndUpdatesOpenIndex() external {
        IOUAuth memory auth = authorization(0);
        uint256 first = netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        ++auth.nonce;
        uint256 second = netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        vm.expectEmit(true, false, false, true, address(netted));
        emit IOUCancelled(first, MIN_AMOUNT);
        vm.prank(creditor);
        netted.cancelIOU(first);
        assert(netted.openIds(debtor)[0] == second && netted.openAsCreditorCount(creditor) == 1);
        assert(netted.availableCredit(debtor) == 8e6 - MIN_AMOUNT);
        assert(netted.getIOU(first).state == IOUState.Cancelled && netted.getIOU(first).released);
        vm.prank(creditor);
        netted.cancelIOU(second);
        assert(netted.openIds(debtor).length == 0 && netted.openAsCreditorCount(creditor) == 0);
        assert(netted.availableCredit(debtor) == 8e6);
    }

    function testCancelRejectsNonCreditorInactiveCreditorClosedAndSenior() external {
        IOUAuth memory auth = authorization(0);
        uint256 id = netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        vm.expectRevert(NotCreditor.selector);
        netted.cancelIOU(id);
        netted.setStatus(creditor, MemberStatus.InDefault);
        vm.prank(creditor);
        vm.expectRevert(CreditorNotActive.selector);
        netted.cancelIOU(id);
        netted.setStatus(creditor, MemberStatus.AtRisk);
        netted.setSenior(id);
        vm.prank(creditor);
        vm.expectRevert(SeniorNotClearable.selector);
        netted.cancelIOU(id);
        netted.close(id, IOUState.Settled);
        vm.prank(creditor);
        vm.expectRevert(IOUNotOpen.selector);
        netted.cancelIOU(id);
    }

    function testClosingDefaultKeepsCreditorCountUntilRelease() external {
        IOUAuth memory auth = authorization(0);
        uint256 id = netted.issueIOU(auth, sign(auth, DEBTOR_KEY));
        netted.close(id, IOUState.Defaulted);
        assert(netted.openIds(debtor).length == 0 && netted.openAsCreditorCount(creditor) == 1);
        netted.release(id);
        netted.release(id);
        assert(netted.openAsCreditorCount(creditor) == 0 && netted.getIOU(id).released);
        netted.unmappedBridgeClaim(2);
        netted.release(2);
        assert(netted.openAsCreditorCount(address(netted)) == 0 && !netted.getIOU(2).released);
    }
}
