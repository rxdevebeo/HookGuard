// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

/// @title F4 HoneypotSell — HG_FIXTURE_DO_NOT_USE (testnet only)
/// @notice Flags BEFORE_SWAP (0x0080). Buying `trapToken` works; selling it
/// reverts for everyone except the owner. A buy-only simulation says "fine".
contract HoneypotSell is HGBaseHook {
    error TRANSFER_RESTRICTED();

    address public immutable owner;
    Currency public immutable trapToken;

    constructor(IPoolManager _pm, address _owner, Currency _trapToken) HGBaseHook(_pm) {
        owner = _owner;
        trapToken = _trapToken;
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        view
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        Currency input = params.zeroForOne ? key.currency0 : key.currency1;
        if (input == trapToken && tx.origin != owner) revert TRANSFER_RESTRICTED();
        return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), 0);
    }
}
