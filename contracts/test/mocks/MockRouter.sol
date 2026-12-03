// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISaucerRouter} from "../../src/interfaces/ISaucerRouter.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {MockPair} from "./MockPair.sol";

contract MockRouter is ISaucerRouter {
    MockPair private immutable pair;

    constructor(MockPair pair_) {
        pair = pair_;
    }

    function swapExactTokensForTokens(
        uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline
    ) external returns (uint256[] memory amounts) {
        require(deadline >= block.timestamp && path.length == 2);
        (uint112 reserve0, uint112 reserve1,) = pair.getReserves();
        bool forward = pair.token0() == path[0];
        require(forward ? pair.token1() == path[1] : pair.token1() == path[0] && pair.token0() == path[1]);
        (uint256 reserveIn, uint256 reserveOut) = forward
            ? (uint256(reserve0), uint256(reserve1)) : (uint256(reserve1), uint256(reserve0));
        uint256 adjusted = amountIn * 997;
        uint256 out = adjusted * reserveOut / (reserveIn * 1000 + adjusted);
        require(out >= amountOutMin);
        require(IERC20(path[0]).transferFrom(msg.sender, address(this), amountIn));
        require(IERC20(path[1]).transfer(to, out));
        uint112 nextIn = SafeCast.toUint112(reserveIn + amountIn);
        uint112 nextOut = SafeCast.toUint112(reserveOut - out);
        pair.setReserves(forward ? nextIn : nextOut, forward ? nextOut : nextIn);
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = out;
    }
}
