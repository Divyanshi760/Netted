// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHederaTokenService} from "../../src/interfaces/IHederaTokenService.sol";

contract MockHTS is IHederaTokenService {
    int64 public response;
    address public account;
    address[] public tokens;

    function setResponse(int64 value) external {
        response = value;
    }

    function associateTokens(address account_, address[] calldata tokens_) external returns (int64) {
        account = account_;
        tokens = tokens_;
        return response;
    }
}
