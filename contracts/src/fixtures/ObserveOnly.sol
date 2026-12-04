// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

/// @title C1 ObserveOnly — benign control (testnet only)
/// @notice Flags BEFORE_SWAP | AFTER_SWAP (0x00C0). Counts swaps, emits an event.
contract ObserveOnly is HGBaseHook {
    event Observed(address indexed sender, bool zeroForOne, int256 amountSpecified, uint256 count);

    uint256 public swapCount;

    constructor(IPoolManager _pm) HGBaseHook(_pm) {}

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        view
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), 0);
    }

    function afterSwap(address sender, PoolKey calldata, SwapParams calldata params, BalanceDelta, bytes calldata)
        external
        override
        onlyPoolManager
        returns (bytes4, int128)
    {
        swapCount++;
        emit Observed(sender, params.zeroForOne, params.amountSpecified, swapCount);
        return (this.afterSwap.selector, 0);
    }
}
