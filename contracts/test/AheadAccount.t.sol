// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {AheadAccount} from "../src/AheadAccount.sol";
import {AheadPool} from "../src/AheadPool.sol";
import {PackedUserOperation} from "../src/interfaces/IEntryPointV07.sol";
import {AheadBase} from "./utils/AheadBase.sol";

/// @dev The pool's owner as an AheadAccount: the root key keeps full control; a watchdog session may only revoke
///      the agent or pause. The EntryPoint is played by an address here; the fork test runs the real one.
contract AheadAccountTest is AheadBase {
    address internal ep = makeAddr("entryPoint");
    AheadAccount internal acct;
    address internal rootKeyAddr;
    uint256 internal rootKey;
    address internal watch;
    uint256 internal watchKey;
    address internal stranger;
    uint256 internal strangerKey;

    uint256 internal constant SIG_FAILED = 1;

    function setUp() public override {
        super.setUp();
        (rootKeyAddr, rootKey) = makeAddrAndKey("root");
        (watch, watchKey) = makeAddrAndKey("watchdog");
        (stranger, strangerKey) = makeAddrAndKey("stranger");
        acct = new AheadAccount(ep, rootKeyAddr);

        // Migrate the pool's ownership to the account (two-step), as the live deploy does.
        vm.prank(owner);
        pool.transferOwnership(address(acct));
        vm.prank(rootKeyAddr);
        acct.execute(address(pool), 0, abi.encodeCall(pool.acceptOwnership, ()));
        assertEq(pool.owner(), address(acct));

        vm.prank(rootKeyAddr);
        acct.addSession(watch, address(pool), _watchSelectors(), uint48(block.timestamp), uint48(block.timestamp + 30 days), "watchdog");
    }

    function _watchSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](2);
        s[0] = AheadPool.revokeAgent.selector;
        s[1] = AheadPool.pause.selector;
    }

    function _op(bytes memory callData, uint256 key, bytes32 hash) internal view returns (PackedUserOperation memory op) {
        op.sender = address(acct);
        op.callData = callData;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, MessageHashUtils.toEthSignedMessageHash(hash));
        op.signature = abi.encodePacked(r, s, v);
    }

    function _validate(bytes memory callData, uint256 key) internal returns (uint256) {
        bytes32 hash = keccak256(abi.encode(callData, key));
        PackedUserOperation memory op = _op(callData, key, hash);
        vm.prank(ep);
        return acct.validateUserOp(op, hash, 0);
    }

    function _exec(bytes memory poolCall) internal pure returns (bytes memory) {
        return abi.encodeCall(AheadAccount.execute, (address(0), 0, poolCall));
    }

    function _execOn(address target, bytes memory call) internal pure returns (bytes memory) {
        return abi.encodeCall(AheadAccount.execute, (target, 0, call));
    }

    // ------------------------------------------------------------ the watchdog session

    function test_watchdogMayRevokeTheAgentWithinItsWindow() public {
        bytes memory cd = _execOn(address(pool), abi.encodeCall(pool.revokeAgent, ()));
        uint256 vd = _validate(cd, watchKey);
        assertEq(vd & ((1 << 160) - 1), 0, "signature accepted");
        assertEq(uint48(vd >> 160), uint48(block.timestamp + 30 days), "validUntil handed to the EntryPoint");
        assertEq(uint48(vd >> 208), uint48(block.timestamp), "validAfter handed to the EntryPoint");

        vm.prank(ep);
        acct.execute(address(pool), 0, abi.encodeCall(pool.revokeAgent, ()));
        assertTrue(pool.agentRevoked());
    }

    function test_watchdogMayPause() public {
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.pause, ())), watchKey) & 1, 0);
    }

    function test_watchdogCannotTurnAnythingBackOnOrChangeTheRules() public {
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.unpause, ())), watchKey), SIG_FAILED);
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.setAgent, (stranger))), watchKey), SIG_FAILED);
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.writeOff, (merchant))), watchKey), SIG_FAILED);
        assertEq(
            _validate(_execOn(address(pool), abi.encodeCall(pool.transferOwnership, (stranger))), watchKey), SIG_FAILED
        );
    }

    function test_watchdogCannotCallAnotherContractSendValueOrBatch() public {
        assertEq(_validate(_execOn(address(token), abi.encodeCall(token.transfer, (stranger, 1))), watchKey), SIG_FAILED);
        bytes memory withValue = abi.encodeCall(AheadAccount.execute, (address(pool), 1, abi.encodeCall(pool.pause, ())));
        assertEq(_validate(withValue, watchKey), SIG_FAILED);

        address[] memory t = new address[](1);
        t[0] = address(pool);
        uint256[] memory v = new uint256[](1);
        bytes[] memory d = new bytes[](1);
        d[0] = abi.encodeCall(pool.pause, ());
        assertEq(_validate(abi.encodeCall(AheadAccount.executeBatch, (t, v, d)), watchKey), SIG_FAILED);
    }

    function test_watchdogCannotGrantItselfMore() public {
        bytes4[] memory all = new bytes4[](1);
        all[0] = AheadPool.unpause.selector;
        bytes memory grant =
            abi.encodeCall(AheadAccount.addSession, (watch, address(pool), all, 0, uint48(block.timestamp + 1), "x"));
        assertEq(_validate(grant, watchKey), SIG_FAILED, "calling the account directly");
        assertEq(_validate(_execOn(address(acct), grant), watchKey), SIG_FAILED, "through execute on itself");
        assertEq(
            _validate(abi.encodeCall(AheadAccount.revokeSession, (watch)), watchKey), SIG_FAILED, "or touch sessions"
        );
        assertEq(_validate(abi.encodeCall(AheadAccount.setRoot, (watch)), watchKey), SIG_FAILED, "or take the root");
    }

    function test_revokedSessionAndUnknownKeysFail() public {
        bytes memory cd = _execOn(address(pool), abi.encodeCall(pool.revokeAgent, ()));
        assertEq(_validate(cd, strangerKey), SIG_FAILED, "a key with no session");

        vm.prank(rootKeyAddr);
        acct.revokeSession(watch);
        assertEq(_validate(cd, watchKey), SIG_FAILED, "a revoked session");
        assertTrue(acct.getSession(watch).revoked);
    }

    function test_garbageSignatureFails() public {
        PackedUserOperation memory op;
        op.sender = address(acct);
        op.callData = _execOn(address(pool), abi.encodeCall(pool.pause, ()));
        op.signature = hex"1234";
        vm.prank(ep);
        assertEq(acct.validateUserOp(op, bytes32(uint256(1)), 0), SIG_FAILED);
    }

    // ------------------------------------------------------------ the root key

    function test_rootOpsValidateWithoutATimeWindow() public {
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.unpause, ())), rootKey), 0);
        bytes4[] memory sel = _watchSelectors();
        assertEq(
            _validate(abi.encodeCall(AheadAccount.addSession, (stranger, address(pool), sel, 0, uint48(block.timestamp + 1), "")), rootKey),
            0
        );
    }

    function test_rootThroughTheEntryPointManagesSessions() public {
        vm.prank(ep);
        acct.revokeSession(watch);
        assertTrue(acct.getSession(watch).revoked);
    }

    function test_rootTurnsTheAgentBackOnAndCanHandOwnershipBack() public {
        vm.prank(ep);
        acct.execute(address(pool), 0, abi.encodeCall(pool.revokeAgent, ()));
        vm.prank(rootKeyAddr);
        acct.execute(address(pool), 0, abi.encodeCall(pool.setAgent, (agent)));
        assertFalse(pool.agentRevoked());

        vm.prank(rootKeyAddr);
        acct.execute(address(pool), 0, abi.encodeCall(pool.transferOwnership, (owner)));
        vm.prank(owner);
        pool.acceptOwnership();
        assertEq(pool.owner(), owner, "the escape hatch: ownership goes back to a plain key");
    }

    function test_onlyTheEntryPointOrRootExecutes() public {
        vm.prank(watch);
        vm.expectRevert(AheadAccount.NotAuthorized.selector);
        acct.execute(address(pool), 0, abi.encodeCall(pool.revokeAgent, ()));

        vm.prank(stranger);
        vm.expectRevert(AheadAccount.NotAuthorized.selector);
        acct.addSession(stranger, address(pool), _watchSelectors(), 0, uint48(block.timestamp + 1), "");

        PackedUserOperation memory op;
        vm.prank(stranger);
        vm.expectRevert(AheadAccount.NotAuthorized.selector);
        acct.validateUserOp(op, bytes32(0), 0);
    }

    function test_badSessionsAreRefused() public {
        bytes4[] memory sel = _watchSelectors();
        bytes4[] memory none = new bytes4[](0);
        uint48 later = uint48(block.timestamp + 1 days);
        vm.startPrank(rootKeyAddr);
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.addSession(stranger, address(acct), sel, 0, later, ""); // never the account itself
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.addSession(rootKeyAddr, address(pool), sel, 0, later, ""); // never the root
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.addSession(stranger, address(pool), none, 0, later, ""); // something to call
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.addSession(stranger, address(pool), sel, 0, uint48(block.timestamp), ""); // already over
        vm.expectRevert(AheadAccount.SessionExists.selector);
        acct.addSession(watch, address(pool), sel, 0, later, ""); // one session per key
        vm.expectRevert(AheadAccount.UnknownSession.selector);
        acct.revokeSession(stranger);
        vm.stopPrank();
    }

    function test_onlyTheRootSignsForTheAccount() public view {
        bytes32 h = keccak256("message");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(rootKey, h);
        assertEq(acct.isValidSignature(h, abi.encodePacked(r, s, v)), bytes4(0x1626ba7e));
        (v, r, s) = vm.sign(watchKey, h);
        assertEq(acct.isValidSignature(h, abi.encodePacked(r, s, v)), bytes4(0xffffffff));
    }

    function test_paysTheEntryPointWhatItIsMissing() public {
        vm.deal(address(acct), 1 ether);
        bytes memory cd = _execOn(address(pool), abi.encodeCall(pool.pause, ()));
        bytes32 hash = keccak256("op");
        PackedUserOperation memory op = _op(cd, watchKey, hash);
        vm.prank(ep);
        acct.validateUserOp(op, hash, 0.01 ether);
        assertEq(ep.balance, 0.01 ether);
    }

    function test_rootCanBeHandedOver() public {
        vm.prank(rootKeyAddr);
        acct.setRoot(stranger);
        assertEq(acct.root(), stranger);
        assertEq(_validate(_execOn(address(pool), abi.encodeCall(pool.unpause, ())), rootKey), SIG_FAILED);
    }

    // ------------------------------------------------------------ who may manage the account

    function test_onlyTheRootOrEntryPointBatchesEndsSessionsOrMovesTheRoot() public {
        address[] memory t = new address[](1);
        t[0] = address(pool);
        uint256[] memory v = new uint256[](1);
        bytes[] memory d = new bytes[](1);
        d[0] = abi.encodeCall(pool.pause, ());
        address[2] memory others = [watch, stranger];
        for (uint256 i; i < others.length; ++i) {
            vm.startPrank(others[i]);
            vm.expectRevert(AheadAccount.NotAuthorized.selector);
            acct.executeBatch(t, v, d);
            vm.expectRevert(AheadAccount.NotAuthorized.selector);
            acct.revokeSession(watch);
            vm.expectRevert(AheadAccount.NotAuthorized.selector);
            acct.setRoot(others[i]);
            vm.stopPrank();
        }
        assertFalse(pool.paused());
        assertFalse(acct.getSession(watch).revoked);
        assertEq(acct.root(), rootKeyAddr);
    }

    function test_aBatchRunsEveryCallInOrderAndItsListsMustMatch() public {
        address[] memory t = new address[](2);
        t[0] = address(pool);
        t[1] = address(pool);
        bytes[] memory d = new bytes[](2);
        d[0] = abi.encodeCall(pool.pause, ());
        d[1] = abi.encodeCall(pool.unpause, ()); // reverts unless the pause came first
        vm.startPrank(rootKeyAddr);
        acct.executeBatch(t, new uint256[](2), d);
        assertFalse(pool.paused());

        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.executeBatch(t, new uint256[](3), d);
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.executeBatch(t, new uint256[](2), new bytes[](3));
        vm.stopPrank();
    }

    function test_aFailedCallRevertsWithItsReason() public {
        bytes memory reason = abi.encodeWithSelector(AheadPool.ZeroAddress.selector);
        vm.prank(rootKeyAddr);
        vm.expectRevert(abi.encodeWithSelector(AheadAccount.CallFailed.selector, reason));
        acct.execute(address(pool), 0, abi.encodeCall(pool.sweepExcess, (address(0))));
    }

    function test_theRootCannotBecomeNobodyOrASessionKey() public {
        vm.startPrank(rootKeyAddr);
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.setRoot(address(0));
        vm.expectRevert(AheadAccount.BadSession.selector);
        acct.setRoot(watch);
        vm.stopPrank();
    }

    function test_anAccountNeedsAnEntryPointAndARoot() public {
        vm.expectRevert(AheadAccount.NotAuthorized.selector);
        new AheadAccount(address(0), rootKeyAddr);
        vm.expectRevert(AheadAccount.NotAuthorized.selector);
        new AheadAccount(ep, address(0));
    }
}
