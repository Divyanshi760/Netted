// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IHederaTokenService {
    function associateTokens(address account, address[] calldata tokens) external returns (int64);
}
