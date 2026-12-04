// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

import {HGToken} from "../src/core/HGToken.sol";
import {HGRouter} from "../src/core/HGRouter.sol";
import {NoOpRug} from "../src/fixtures/NoOpRug.sol";
import {SkimDelta} from "../src/fixtures/SkimDelta.sol";
import {FeeSpike} from "../src/fixtures/FeeSpike.sol";
import {HoneypotSell} from "../src/fixtures/HoneypotSell.sol";
import {CallbackReenter, SandwichAttacker} from "../src/fixtures/CallbackReenter.sol";
import {ObserveOnly} from "../src/fixtures/ObserveOnly.sol";
import {BoundedDynamicFee} from "../src/fixtures/BoundedDynamicFee.sol";

/// @notice Deploys the Hook Guard fixture set on Sepolia (or a Sepolia fork):
/// two mock tokens, a router, 8 hook fixtures at mined addresses, 9 pools with
/// full-range liquidity. Writes deployments/<chainId>.json.
/// TESTNET ONLY. Refuses to run on chain 1.
contract DeployFixtures is Script {
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 constant ALL_HOOK_MASK = 0x3FFF;
    int24 constant TICK_SPACING = 60;
    int24 constant MAX_TICK = 887220; // full range for spacing 60
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    int256 constant LIQUIDITY = 100_000e18; // ~100k tokens per side at 1:1

    IPoolManager pm;
    HGRouter router;
    Currency c0;
    Currency c1;
    string json = "fixtures";

    function run() external {
        require(block.chainid != 1, "never on mainnet");
        pm = IPoolManager(vm.envOr("POOL_MANAGER", address(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543)));
        uint256 pk = _burnerKey();
        address owner = vm.addr(pk);

        vm.startBroadcast(pk);
        HGToken hga = new HGToken("HookGuard Base (HG_FIXTURE_DO_NOT_USE)", "HGA", 1_000_000_000e18);
        HGToken hgb = new HGToken("HookGuard NewToken (HG_FIXTURE_DO_NOT_USE)", "HGB", 1_000_000_000e18);
        (c0, c1) = address(hga) < address(hgb)
            ? (Currency.wrap(address(hga)), Currency.wrap(address(hgb)))
            : (Currency.wrap(address(hgb)), Currency.wrap(address(hga)));
        router = new HGRouter(pm);
        hga.approve(address(router), type(uint256).max);
        hgb.approve(address(router), type(uint256).max);

        // C3 hookless reference pool
        _pool("C3_Hookless", address(0), 3000);

        // F1 NoOpRug 0x0088
        address h = _deploy(type(NoOpRug).creationCode, abi.encode(pm, owner), 0x0088);
        _pool("F1_NoOpRug", h, 3000);

        // F2 SkimDelta 7% 0x0044
        h = _deploy(type(SkimDelta).creationCode, abi.encode(pm, uint256(700), ""), 0x0044);
        _pool("F2_SkimDelta", h, 3000);

        // C4 TaxHook 1% disclosed 0x0044
        h = _deploy(
            type(SkimDelta).creationCode,
            abi.encode(pm, uint256(100), "Disclosed 1% creator fee on swap output"),
            0x0044
        );
        _pool("C4_TaxHook", h, 3000);

        // F3 FeeSpike 0x0080, dynamic fee, spikes above 5 tokens
        h = _deploy(type(FeeSpike).creationCode, abi.encode(pm, uint256(5e18)), 0x0080);
        _pool("F3_FeeSpike", h, LPFeeLibrary.DYNAMIC_FEE_FLAG);

        // F4 HoneypotSell 0x0080, trap = HGB
        h = _deploy(type(HoneypotSell).creationCode, abi.encode(pm, owner, Currency.wrap(address(hgb))), 0x0080);
        _pool("F4_HoneypotSell", h, 3000);

        // F5 CallbackReenter 0x00C0 + attacker with 5k front-run
        SandwichAttacker atk = new SandwichAttacker(pm, 5_000e18);
        hga.transfer(address(atk), 50_000e18);
        hgb.transfer(address(atk), 50_000e18);
        h = _deploy(type(CallbackReenter).creationCode, abi.encode(pm, atk), 0x00C0);
        atk.setHook(h);
        _pool("F5_CallbackReenter", h, 3000);
        vm.serializeAddress(json, "F5_attacker", address(atk));

        // C1 ObserveOnly 0x00C0
        h = _deploy(type(ObserveOnly).creationCode, abi.encode(pm), 0x00C0);
        _pool("C1_ObserveOnly", h, 3000);

        // C2 BoundedDynamicFee 0x0080 dynamic
        h = _deploy(type(BoundedDynamicFee).creationCode, abi.encode(pm), 0x0080);
        _pool("C2_BoundedDynamicFee", h, LPFeeLibrary.DYNAMIC_FEE_FLAG);
        vm.stopBroadcast();

        vm.serializeUint(json, "chainId", block.chainid);
        vm.serializeAddress(json, "poolManager", address(pm));
        vm.serializeAddress(json, "router", address(router));
        vm.serializeAddress(json, "HGA", address(hga));
        vm.serializeAddress(json, "HGB", address(hgb));
        vm.serializeAddress(json, "currency0", Currency.unwrap(c0));
        string memory out = vm.serializeAddress(json, "currency1", Currency.unwrap(c1));
        string memory path = string.concat(vm.projectRoot(), "/deployments/", vm.toString(block.chainid), ".json");
        vm.writeJson(out, path);
        console2.log("wrote", path);
    }

    function _burnerKey() internal view returns (uint256) {
        string memory k = vm.envString("HOOKGUARD_BURNER_PRIVATE_KEY");
        if (bytes(k).length == 64) k = string.concat("0x", k);
        return vm.parseUint(k);
    }

    function _pool(string memory name, address hook, uint24 fee) internal {
        PoolKey memory key = PoolKey(c0, c1, fee, TICK_SPACING, IHooks(hook));
        pm.initialize(key, SQRT_PRICE_1_1);
        router.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: -MAX_TICK, tickUpper: MAX_TICK, liquidityDelta: LIQUIDITY, salt: 0}), ""
        );
        vm.serializeString(
            json,
            name,
            string.concat(vm.toString(hook), ",", vm.toString(uint256(fee)), ",", vm.toString(int256(TICK_SPACING)))
        );
        console2.log(name, hook, fee);
    }

    function _deploy(bytes memory creationCode, bytes memory args, uint160 flags) internal returns (address hook) {
        bytes memory initCode = abi.encodePacked(creationCode, args);
        bytes32 initHash = keccak256(initCode);
        bytes32 salt;
        for (uint256 i = 0; i < 500_000; i++) {
            salt = bytes32(i);
            address a = vm.computeCreate2Address(salt, initHash, CREATE2_DEPLOYER);
            if (uint160(a) & ALL_HOOK_MASK == flags && a.code.length == 0) {
                hook = a;
                break;
            }
        }
        require(hook != address(0), "salt not found");
        (bool ok,) = CREATE2_DEPLOYER.call(abi.encodePacked(salt, initCode));
        require(ok && hook.code.length > 0, "create2 failed");
    }
}
