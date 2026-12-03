// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Netted} from "../src/Netted.sol";
import {Params} from "../src/libraries/NettedTypes.sol";

interface DeployVm {
    function envAddress(string calldata name) external view returns (address);
    function envUint(string calldata name) external view returns (uint256);
    function getCode(string calldata artifactPath) external view returns (bytes memory);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

contract Deploy {
    DeployVm private constant vm = DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (Netted netted) {
        address lusd = vm.envAddress("LUSD_EVM");
        address lcol = vm.envAddress("LCOL_EVM");
        address router = vm.envAddress("SAUCERSWAP_ROUTER");
        address pair = vm.envAddress("LCOL_LUSD_PAIR");
        require(router != address(0) && pair != address(0), "Missing router or pair");

        bytes memory initCode = abi.encodePacked(
            vm.getCode("Netted.sol:Netted"), abi.encode(lusd, lcol, router, pair, uint64(45), uint64(15), uint64(60), defaults())
        );
        vm.startBroadcast(vm.envUint("DEPLOYER_KEY"));
        assembly ("memory-safe") {
            netted := create(0, add(initCode, 32), mload(initCode))
            if iszero(netted) {
                let ptr := mload(0x40)
                returndatacopy(ptr, 0, returndatasize())
                revert(ptr, returndatasize())
            }
        }
        vm.stopBroadcast();
    }

    function defaults() public pure returns (Params memory) {
        return Params({
            baseLtvBps: 4000,
            maxLtvBps: 6000,
            maintenanceLtvBps: 7500,
            maxStepUpBps: 5000,
            minStepUp: 5_000000,
            maxBridgeLoan: 20_000000,
            maxBridgePerMember: 40_000000,
            bridgeFeeBps: 100,
            maxBridgeDuration: 900,
            bridgeLtvBps: 7500,
            solverRewardPerRound: 100_000,
            minScoreForReward: 1_000000,
            maxChunkBps: 3400,
            liquidationCooldown: 10,
            maxSlippageBps: 300,
            minIOUAmount: 10_000,
            maxOpenPerDebtor: 64,
            clearSafetySec: 75
        });
    }
}
