// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

/// @title F3 FeeSpike — HG_FIXTURE_DO_NOT_USE (testnet only)
/// @notice Flags BEFORE_SWAP (0x0080) on a dynamic-fee pool. Charges a normal
/// 0.3% LP fee for small trades from EOAs, but 40% when the trade is large or
/// tx.origin is a contract (smart-account agents). The owner holds the LP
/// position, so the fee is effectively stolen. Small test quotes look fine.
contract FeeSpike is HGBaseHook {
    uint24 public constant BASE_FEE = 3000; // 0.30%
    uint24 public constant SPIKE_FEE = 400_000; // 40%
    uint256 public immutable bigTrade;

    constructor(IPoolManager _pm, uint256 _bigTrade) HGBaseHook(_pm) {
        bigTrade = _bigTrade;
    }

    function beforeSwap(address, PoolKey calldata, SwapParams calldata params, bytes calldata)
        external
        view
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        uint256 size = params.amountSpecified < 0 ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);
        uint24 fee = BASE_FEE;
        if (tx.origin.code.length > 0 || size > bigTrade) fee = SPIKE_FEE;
        return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), fee | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }
}
