// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISaucerPair} from "../../src/interfaces/ISaucerPair.sol";

contract MockPair is ISaucerPair {
    address public immutable override token0;
    address public immutable override token1;
    uint112 private reserve0;
    uint112 private reserve1;

    constructor(address token0_, address token1_, uint112 reserve0_, uint112 reserve1_) {
        token0 = token0_;
        token1 = token1_;
        reserve0 = reserve0_;
        reserve1 = reserve1_;
    }

    function getReserves() external view override returns (uint112, uint112, uint32) {
        return (reserve0, reserve1, uint32(block.timestamp % (uint256(type(uint32).max) + 1)));
    }

    function setReserves(uint112 reserve0_, uint112 reserve1_) external {
        reserve0 = reserve0_;
        reserve1 = reserve1_;
    }
}
