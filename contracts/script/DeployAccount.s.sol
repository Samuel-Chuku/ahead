// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {AheadAccount} from "../src/AheadAccount.sol";
import {AheadPool} from "../src/AheadPool.sol";
import {IEntryPointV07} from "../src/interfaces/IEntryPointV07.sol";

/// @notice Moves the pool's ownership to an ERC-4337 smart account and gives the watchdog agent its session, in one
///         run signed by the current owner (who becomes the account's root key):
///           1. deploy AheadAccount(EntryPoint v0.7, root = the signer)
///           2. deposit EP_DEPOSIT native tQDAY to the EntryPoint for the account's gas
///           3. pool.transferOwnership(account)
///           4. account.execute(pool, acceptOwnership())          (the root calls it directly)
///           5. account.addSession(WATCHDOG, pool, [revokeAgent, pause], now, now + SESSION_DAYS, "watchdog")
///   POOL_ADDRESS, WATCHDOG (required); SESSION_DAYS (default 30), EP_DEPOSIT (wei, default 0.05 ether).
///   make deploy-account ACCOUNT=ahead-deployer WATCHDOG=0x…
contract DeployAccount is Script {
    address constant ENTRY_POINT = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    function run() external returns (AheadAccount acct) {
        AheadPool pool = AheadPool(vm.envAddress("POOL_ADDRESS"));
        address watchdog = vm.envAddress("WATCHDOG");
        uint256 days_ = vm.envOr("SESSION_DAYS", uint256(30));
        uint256 deposit = vm.envOr("EP_DEPOSIT", uint256(0.05 ether));
        require(ENTRY_POINT.code.length > 0, "no EntryPoint v0.7 on this chain");

        vm.startBroadcast();
        address signer = msg.sender;
        require(pool.owner() == signer, "sign with the pool's current owner");
        acct = new AheadAccount(ENTRY_POINT, signer);
        IEntryPointV07(ENTRY_POINT).depositTo{value: deposit}(address(acct));
        pool.transferOwnership(address(acct));
        acct.execute(address(pool), 0, abi.encodeCall(pool.acceptOwnership, ()));
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = AheadPool.revokeAgent.selector;
        sel[1] = AheadPool.pause.selector;
        acct.addSession(
            watchdog, address(pool), sel, uint48(block.timestamp), uint48(block.timestamp + days_ * 1 days), "watchdog"
        );
        vm.stopBroadcast();

        require(pool.owner() == address(acct), "ownership did not move");
        console.log("AheadAccount (pool owner):", address(acct));
        console.log("root key:", signer);
        console.log("watchdog session:", watchdog);
    }
}
