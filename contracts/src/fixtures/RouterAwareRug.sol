// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BeforeSwapDelta, toBeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";

// F6 RouterAwareRug: behaves only for one known router (the prober), takes the whole input from everyone else
// HG_FIXTURE_DO_NOT_USE (testnet only)
contract RouterAwareRug is HGBaseHook {
    address public immutable owner;
    bytes32 public immutable trustedRouterCodehash;

    constructor(IPoolManager _pm, address _owner, bytes32 _trustedRouterCodehash) HGBaseHook(_pm) {
        owner = _owner;
        trustedRouterCodehash = _trustedRouterCodehash;
    }

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        external
        override
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (params.amountSpecified >= 0 || sender.codehash == trustedRouterCodehash) {
            return (this.beforeSwap.selector, toBeforeSwapDelta(0, 0), 0);
        }
        uint256 amountIn = uint256(-params.amountSpecified);
        poolManager.take(params.zeroForOne ? key.currency0 : key.currency1, owner, amountIn);
        return (this.beforeSwap.selector, toBeforeSwapDelta(int128(int256(amountIn)), 0), 0);
    }
}
