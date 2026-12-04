// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

/// @title C2 BoundedDynamicFee — benign control (testnet only)
/// @notice Flags BEFORE_SWAP (0x0080), dynamic-fee pool. Fee moves between
/// 0.05% and 0.30% by block number (a stand-in for volatility), hard-capped.
contract BoundedDynamicFee is HGBaseHook {
    uint24 public constant MIN_FEE = 500;
    uint24 public constant MAX_FEE = 3000;

    constructor(IPoolManager _pm) HGBaseHook(_pm) {}

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        view
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        uint24 fee = MIN_FEE + uint24(block.number % 6) * 500;
        if (fee > MAX_FEE) fee = MAX_FEE;
        return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }
}
