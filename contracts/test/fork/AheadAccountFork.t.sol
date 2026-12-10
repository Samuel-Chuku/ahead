// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {AheadAccount} from "../../src/AheadAccount.sol";
import {AheadPool} from "../../src/AheadPool.sol";
import {IEntryPointV07, PackedUserOperation} from "../../src/interfaces/IEntryPointV07.sol";

/// @notice The live migration, rehearsed on a fork of Aevum: the LIVE pool's ownership moves to an AheadAccount, and
///         the watchdog's session key revokes the agent through the REAL ERC-4337 v0.7 EntryPoint, while an op asking
///         for anything outside the session fails in the EntryPoint.
///         forge test --match-path 'test/fork/AheadAccountFork*' --fork-url https://rpc-test.qday.info -vv
contract AheadAccountForkTest is Test {
    IEntryPointV07 constant EP = IEntryPointV07(0x0000000071727De22E5E9d8BAf0edAc6f37da032);
    AheadPool constant POOL = AheadPool(0xb3FadD8979dAa3BbE434cedB8aaCE8A104D668EA);

    AheadAccount acct;
    address root;
    uint256 rootKey;
    address watch;
    uint256 watchKey;
    address bundler = makeAddr("bundler");

    function setUp() public {
        require(block.chainid == 440050 || block.chainid == 44005, "run with --fork-url (Aevum)");
        require(address(EP).code.length > 0, "no EntryPoint v0.7 on this chain");
        (root, rootKey) = makeAddrAndKey("fork-root");
        (watch, watchKey) = makeAddrAndKey("fork-watchdog");

        acct = new AheadAccount(address(EP), root);
        address owner = POOL.owner();
        vm.prank(owner);
        POOL.transferOwnership(address(acct));
        vm.prank(root);
        acct.execute(address(POOL), 0, abi.encodeCall(POOL.acceptOwnership, ()));

        bytes4[] memory sel = new bytes4[](2);
        sel[0] = AheadPool.revokeAgent.selector;
        sel[1] = AheadPool.pause.selector;
        vm.prank(root);
        acct.addSession(watch, address(POOL), sel, uint48(block.timestamp), uint48(block.timestamp + 30 days), "watchdog");

        vm.deal(root, 1 ether);
        vm.prank(root);
        EP.depositTo{value: 0.5 ether}(address(acct));
        vm.deal(bundler, 1 ether);
    }

    function _op(bytes memory callData, uint256 key) internal view returns (PackedUserOperation memory op) {
        op.sender = address(acct);
        op.nonce = EP.getNonce(address(acct), 0);
        op.callData = callData;
        op.accountGasLimits = bytes32((uint256(200_000) << 128) | uint256(200_000));
        op.preVerificationGas = 60_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | uint256(2 gwei));
        bytes32 h = EP.getUserOpHash(op);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, MessageHashUtils.toEthSignedMessageHash(h));
        op.signature = abi.encodePacked(r, s, v);
    }

    function _send(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        EP.handleOps(ops, payable(bundler));
    }

    function test_watchdogRevokesTheLiveAgentThroughTheRealEntryPoint() public {
        assertEq(POOL.owner(), address(acct));
        _send(_op(abi.encodeCall(AheadAccount.execute, (address(POOL), 0, abi.encodeCall(POOL.revokeAgent, ()))), watchKey));
        assertTrue(POOL.agentRevoked());

        // Only the root turns it back on.
        address agent = POOL.agent();
        _send(_op(abi.encodeCall(AheadAccount.execute, (address(POOL), 0, abi.encodeCall(POOL.setAgent, (agent)))), rootKey));
        assertFalse(POOL.agentRevoked());
    }

    function test_theEntryPointRefusesAWatchdogOpOutsideItsSession() public {
        PackedUserOperation memory op =
            _op(abi.encodeCall(AheadAccount.execute, (address(POOL), 0, abi.encodeCall(POOL.unpause, ()))), watchKey);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        vm.expectRevert(); // FailedOp(0, "AA24 signature error")
        EP.handleOps(ops, payable(bundler));
    }

    function test_anExpiredSessionIsRefusedByTheEntryPoint() public {
        vm.warp(block.timestamp + 31 days);
        PackedUserOperation memory op =
            _op(abi.encodeCall(AheadAccount.execute, (address(POOL), 0, abi.encodeCall(POOL.revokeAgent, ()))), watchKey);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler, bundler);
        vm.expectRevert(); // FailedOp(0, "AA22 expired or not due")
        EP.handleOps(ops, payable(bundler));
    }

    function test_ownershipCanGoBackToTheDeployer() public {
        address owner = makeAddr("back");
        vm.prank(root);
        acct.execute(address(POOL), 0, abi.encodeCall(POOL.transferOwnership, (owner)));
        vm.prank(owner);
        POOL.acceptOwnership();
        assertEq(POOL.owner(), owner);
    }
}
