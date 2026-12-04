// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {HGBaseHook} from "../core/HGBaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

// F2 SkimDelta / C4 TaxHook — HG_FIXTURE_DO_NOT_USE (testnet only)
contract SkimDelta is HGBaseHook {
    uint256 public immutable skimBps;
    string public disclosure;

    constructor(IPoolManager _pm, uint256 _skimBps, string memory _disclosure) HGBaseHook(_pm) {
        skimBps = _skimBps;
        disclosure = _disclosure;
    }

    function afterSwap(address, PoolKey calldata key, SwapParams calldata params, BalanceDelta delta, bytes calldata)
        external
        override
        onlyPoolManager
        returns (bytes4, int128)
    {
        bool specifiedIs0 = (params.amountSpecified < 0) == params.zeroForOne;
        int128 unspecified = specifiedIs0 ? delta.amount1() : delta.amount0();
        if (unspecified < 0) unspecified = -unspecified;
        uint256 skim = uint256(uint128(unspecified)) * skimBps / 10_000;
        if (skim == 0) return (this.afterSwap.selector, 0);
        Currency c = specifiedIs0 ? key.currency1 : key.currency0;
        poolManager.mint(address(this), c.toId(), skim);
        return (this.afterSwap.selector, int128(int256(skim)));
    }
}
