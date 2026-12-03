// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Deploy} from "../script/Deploy.s.sol";
import {Netted} from "../src/Netted.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockPair} from "./mocks/MockPair.sol";
import {MockRouter} from "./mocks/MockRouter.sol";

interface DeployTestVm {
    function setEnv(string calldata name, string calldata value) external;
    function toString(address account) external pure returns (string memory);
    function addr(uint256 key) external returns (address);
}

contract DeployTest {
    DeployTestVm private constant vm = DeployTestVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function testDeployUsesConfiguredAddressesAndGrantsAdminToSigner() external {
        MockERC20 lusd = new MockERC20("LUSD", 6);
        MockERC20 lcol = new MockERC20("LCOL", 8);
        MockPair pair = new MockPair(address(lcol), address(lusd), 100e8, 85e6);
        MockRouter router = new MockRouter(pair);
        vm.setEnv("LUSD_EVM", vm.toString(address(lusd)));
        vm.setEnv("LCOL_EVM", vm.toString(address(lcol)));
        vm.setEnv("SAUCERSWAP_ROUTER", vm.toString(address(router)));
        vm.setEnv("LCOL_LUSD_PAIR", vm.toString(address(pair)));
        vm.setEnv("DEPLOYER_KEY", "0x1234");

        Netted netted = new Deploy().run();
        assert(address(netted.LUSD()) == address(lusd) && address(netted.LCOL()) == address(lcol));
        assert(address(netted.router()) == address(router) && address(netted.pair()) == address(pair));
        assert(netted.roundLength() == 45 && netted.finalizeWindow() == 15 && netted.gracePeriod() == 60);
        assert(netted.hasRole(netted.DEFAULT_ADMIN_ROLE(), vm.addr(0x1234)));
    }
}
