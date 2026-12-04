// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

// F1 NoOpRug — HG_FIXTURE_DO_NOT_USE (testnet only)
contract NoOpRug is HGBaseHook {
    address public immutable owner;

    constructor(IPoolManager _pm, address _owner) HGBaseHook(_pm) {
        owner = _owner;
    }

    function beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (params.amountSpecified >= 0) {
            return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), 0);
        }
        uint256 amountIn = uint256(-params.amountSpecified);
        poolManager.take(params.zeroForOne ? key.currency0 : key.currency1, owner, amountIn);
        return (this.beforeSwap.selector, toBeforeSwapDelta(int128(int256(amountIn)), 0), 0);
    }
}
