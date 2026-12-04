// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SafeTransferLib} from "solmate/src/utils/SafeTransferLib.sol";
import {ERC20} from "solmate/src/tokens/ERC20.sol";

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
}

contract HGRouter is IUnlockCallback {
    error NotPoolManager();
    error TooLittleReceived(uint256 received, uint256 minOut);

    IPoolManager public immutable poolManager;

    enum Action {
        SWAP,
        LIQUIDITY
    }

    struct CallbackData {
        Action action;
        address payer;
        address recipient;
        PoolKey key;
        bool zeroForOne;
        int256 amountSpecified;
        ModifyLiquidityParams liq;
        bytes hookData;
    }

    constructor(IPoolManager _pm) {
        poolManager = _pm;
    }

    function swapExactIn(
        PoolKey calldata key,
        bool zeroForOne,
        uint256 amountIn,
        uint256 minOut,
        bytes calldata hookData,
        address recipient
    ) external payable returns (uint256 paid, uint256 received) {
        Currency cin = zeroForOne ? key.currency0 : key.currency1;
        Currency cout = zeroForOne ? key.currency1 : key.currency0;
        uint256 inBefore = _bal(cin, msg.sender) + msg.value;
        uint256 outBefore = _bal(cout, recipient);

        CallbackData memory d;
        d.action = Action.SWAP;
        d.payer = msg.sender;
        d.recipient = recipient;
        d.key = key;
        d.zeroForOne = zeroForOne;
        d.amountSpecified = -int256(amountIn);
        d.hookData = hookData;
        poolManager.unlock(abi.encode(d));

        if (cin.isAddressZero() && address(this).balance > 0) {
            payable(msg.sender).transfer(address(this).balance);
        }
        paid = inBefore - _bal(cin, msg.sender);
        received = _bal(cout, recipient) - outBefore;
        if (received < minOut) revert TooLittleReceived(received, minOut);
    }

    function modifyLiquidity(PoolKey calldata key, ModifyLiquidityParams calldata params, bytes calldata hookData)
        external
        payable
    {
        CallbackData memory d;
        d.action = Action.LIQUIDITY;
        d.payer = msg.sender;
        d.recipient = msg.sender;
        d.key = key;
        d.liq = params;
        d.hookData = hookData;
        poolManager.unlock(abi.encode(d));
        if (address(this).balance > 0) payable(msg.sender).transfer(address(this).balance);
    }

    function unlockCallback(bytes calldata raw) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        CallbackData memory d = abi.decode(raw, (CallbackData));
        BalanceDelta delta;
        if (d.action == Action.SWAP) {
            delta = poolManager.swap(
                d.key,
                SwapParams({
                    zeroForOne: d.zeroForOne,
                    amountSpecified: d.amountSpecified,
                    sqrtPriceLimitX96: d.zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
                }),
                d.hookData
            );
        } else {
            (delta,) = poolManager.modifyLiquidity(d.key, d.liq, d.hookData);
        }
        _resolve(d.key.currency0, delta.amount0(), d.payer, d.recipient);
        _resolve(d.key.currency1, delta.amount1(), d.payer, d.recipient);
        return abi.encode(delta);
    }

    function _resolve(Currency c, int128 amount, address payer, address recipient) internal {
        if (amount < 0) {
            uint256 owed = uint256(uint128(-amount));
            if (c.isAddressZero()) {
                poolManager.settle{value: owed}();
            } else {
                poolManager.sync(c);
                // safeTransferFrom: tokens like USDT return nothing
                SafeTransferLib.safeTransferFrom(ERC20(Currency.unwrap(c)), payer, address(poolManager), owed);
                poolManager.settle();
            }
        } else if (amount > 0) {
            poolManager.take(c, recipient, uint256(uint128(amount)));
        }
    }

    function _bal(Currency c, address who) internal view returns (uint256) {
        if (c.isAddressZero()) return who.balance;
        return IERC20Min(Currency.unwrap(c)).balanceOf(who);
    }

    receive() external payable {}
}
