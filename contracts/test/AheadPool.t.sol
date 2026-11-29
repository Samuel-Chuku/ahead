// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {AheadBase} from "./utils/AheadBase.sol";
import {AheadPool} from "../src/AheadPool.sol";
import {AheadCheckout} from "../src/AheadCheckout.sol";
import {IAheadCheckout} from "../src/interfaces/IAheadCheckout.sol";

/// Safety rules covered: access control, agent limits, replay across chains, state machine,
/// donation attack, recovery after write-off, pause. Plus LP accounting basics.
contract AheadPoolTest is AheadBase {
    address internal attacker = makeAddr("attacker");
    address internal m2 = makeAddr("merchant2");
    address internal p2 = makeAddr("payout2");

    function setUp() public override {
        super.setUp();
        _register(m2, p2);
    }

    // =========================================================== defaults

    function test_Defaults_Rev2LimitsInSixDecimals() public view {
        AheadPool.Limits memory l = pool.limits();
        assertEq(l.maxPerMerchant, 1_500_000);
        assertEq(l.maxExposure, 2_500_000);
        assertEq(l.dailyCap, 2_000_000);
        assertEq(l.minFeeBps, 300);
        assertEq(l.maxFeeBps, 1200);
        assertEq(l.minHoldbackBps, 500);
        assertEq(l.maxHoldbackBps, 2500);
        assertEq(l.minTermDays, 7);
        assertEq(l.maxTermDays, 90);
        assertEq(l.agentTtl, 14 days);
        assertEq(pool.MAX_OFFER_TTL(), 1 hours);
        assertEq(pool.agentExpiry(), START + 14 days);
        assertEq(pool.owner(), owner);
        assertEq(pool.asset(), address(token));
    }

    // =========================================================== access control

    function test_AccessControl_RecordRepaymentOnlyCheckout() public {
        _acceptDefault(merchant, 1e6);
        address[3] memory callers = [attacker, owner, merchant];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(AheadPool.NotCheckout.selector);
            pool.recordRepayment(merchant, 1);
        }
    }

    function test_AccessControl_OwnerFunctionsRevertForNonOwner() public {
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker);
        vm.startPrank(attacker);
        vm.expectRevert(err);
        pool.setAgent(attacker);
        vm.expectRevert(err);
        pool.revokeAgent();
        vm.expectRevert(err);
        pool.setLimits(_wideLimits());
        vm.expectRevert(err);
        pool.pause();
        vm.expectRevert(err);
        pool.unpause();
        vm.expectRevert(err);
        pool.writeOff(merchant);
        vm.expectRevert(err);
        pool.setCheckout(IAheadCheckout(attacker));
        vm.expectRevert(err);
        pool.sweepExcess(attacker);
        vm.stopPrank();
    }

    function test_AccessControl_SetCheckoutRevertsOnSecondCall() public {
        vm.prank(owner);
        vm.expectRevert(AheadPool.CheckoutAlreadySet.selector);
        pool.setCheckout(IAheadCheckout(makeAddr("other")));
        assertEq(address(pool.checkout()), address(checkout));
    }

    function test_AccessControl_SetCheckoutRejectsZero() public {
        AheadPool fresh = new AheadPool(IERC20(address(token)), owner);
        vm.prank(owner);
        vm.expectRevert(AheadPool.ZeroAddress.selector);
        fresh.setCheckout(IAheadCheckout(address(0)));
    }

    function test_AccessControl_ZeroAddressGuards() public {
        vm.expectRevert(AheadPool.ZeroAddress.selector);
        new AheadPool(IERC20(address(0)), owner);
        vm.startPrank(owner);
        vm.expectRevert(AheadPool.ZeroAddress.selector);
        pool.setAgent(address(0));
        vm.expectRevert(AheadPool.ZeroAddress.selector);
        pool.sweepExcess(address(0));
        vm.stopPrank();
    }

    function test_AccessControl_OwnershipTransferIsTwoStep() public {
        address next = makeAddr("next");
        vm.prank(owner);
        pool.transferOwnership(next);
        assertEq(pool.owner(), owner);
        vm.prank(next);
        pool.acceptOwnership();
        assertEq(pool.owner(), next);
    }

    function test_AccessControl_SetLimitsRejectsInvalid() public {
        AheadPool.Limits memory l = _wideLimits();
        l.maxHoldbackBps = 10_001;
        vm.prank(owner);
        vm.expectRevert(AheadPool.InvalidLimits.selector);
        pool.setLimits(l);
        l = _wideLimits();
        l.minFeeBps = 2;
        l.maxFeeBps = 1;
        vm.prank(owner);
        vm.expectRevert(AheadPool.InvalidLimits.selector);
        pool.setLimits(l);
    }

    function test_AccessControl_OwnerSettersEmit() public {
        address a2 = makeAddr("agent2");
        vm.expectEmit(true, false, false, true, address(pool));
        emit AheadPool.AgentSet(a2, uint64(block.timestamp + 14 days));
        vm.prank(owner);
        pool.setAgent(a2);

        vm.expectEmit(true, false, false, false, address(pool));
        emit AheadPool.AgentRevoked(a2);
        vm.prank(owner);
        pool.revokeAgent();

        AheadPool.Limits memory l = _wideLimits();
        vm.expectEmit(false, false, false, true, address(pool));
        emit AheadPool.LimitsSet(l);
        vm.prank(owner);
        pool.setLimits(l);

        vm.expectEmit(false, false, false, true, address(pool));
        emit Pausable.Paused(owner);
        vm.prank(owner);
        pool.pause();
        vm.expectEmit(false, false, false, true, address(pool));
        emit Pausable.Unpaused(owner);
        vm.prank(owner);
        pool.unpause();
    }

    // =========================================================== agent limits (acceptOffer checks, in order)

    function _expectAcceptRevert(AheadPool.Offer memory o, bytes memory sig, bytes4 err) internal {
        vm.prank(o.merchant);
        vm.expectRevert(err);
        pool.acceptOffer(o, sig);
    }

    function test_AgentLimits_1_Paused() public {
        vm.prank(owner);
        pool.pause();
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        _expectAcceptRevert(o, _sign(o), Pausable.EnforcedPause.selector);
    }

    function test_AgentLimits_2_NotMerchant() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        bytes memory sig = _sign(o);
        vm.prank(attacker);
        vm.expectRevert(AheadPool.NotMerchant.selector);
        pool.acceptOffer(o, sig);
    }

    function test_AgentLimits_2_NotRegistered() public {
        AheadPool.Offer memory o = _offer(attacker, 1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.NotRegistered.selector);
    }

    function test_AgentLimits_2_AdvanceExists() public {
        _acceptDefault(merchant, 1e6);
        AheadPool.Offer memory o = _offer(merchant, 0.1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.AdvanceExists.selector);
    }

    function test_AgentLimits_3_WrongSigner() public {
        (, uint256 otherKey) = makeAddrAndKey("not-the-agent");
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        _expectAcceptRevert(o, _signWith(otherKey, o), AheadPool.WrongSigner.selector);
    }

    function test_AgentLimits_3_TamperedOfferRevertsWrongSigner() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        bytes memory sig = _sign(o);
        o.principal = 1.5e6;
        _expectAcceptRevert(o, sig, AheadPool.WrongSigner.selector);
    }

    function test_AgentLimits_3_RevokedAgent() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        bytes memory sig = _sign(o);
        vm.prank(owner);
        pool.revokeAgent();
        _expectAcceptRevert(o, sig, AheadPool.AgentIsRevoked.selector);
    }

    function test_AgentLimits_3_SetAgentClearsRevocation() public {
        vm.startPrank(owner);
        pool.revokeAgent();
        pool.setAgent(agent);
        vm.stopPrank();
        _acceptDefault(merchant, 1e6);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Active));
    }

    function test_AgentLimits_3_ExpiredAgent() public {
        vm.warp(pool.agentExpiry());
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.AgentExpired.selector);
    }

    function test_AgentLimits_3_AgentValidUntilJustBeforeExpiry() public {
        vm.warp(pool.agentExpiry() - 1);
        _acceptDefault(merchant, 1e6);
    }

    function test_AgentLimits_4_ExpiredOffer() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        bytes memory sig = _sign(o);
        vm.warp(o.expiresAt); // expiresAt > now is required, so == now fails
        _expectAcceptRevert(o, sig, AheadPool.OfferExpired.selector);
    }

    function test_AgentLimits_4_TtlOverOneHour() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.expiresAt = uint64(block.timestamp + 1 hours + 1);
        _expectAcceptRevert(o, _sign(o), AheadPool.OfferTtlTooLong.selector);
    }

    function test_AgentLimits_4_TtlOfExactlyOneHourPasses() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.expiresAt = uint64(block.timestamp + 1 hours);
        _accept(o);
    }

    function test_AgentLimits_5_ReusedNonce() public {
        AheadPool.Offer memory o1 = _offer(merchant, 1e6);
        _accept(o1);
        AheadPool.Offer memory o2 = _offer(m2, 0.5e6);
        o2.nonce = o1.nonce;
        _expectAcceptRevert(o2, _sign(o2), AheadPool.NonceUsed.selector);
        assertTrue(pool.usedNonce(o1.nonce));
    }

    function test_AgentLimits_5_FailedAcceptDoesNotBurnNonce() public {
        AheadPool.Offer memory o = _offer(merchant, 1.5e6 + 1);
        _expectAcceptRevert(o, _sign(o), AheadPool.OverPerMerchant.selector);
        assertFalse(pool.usedNonce(o.nonce));
    }

    function test_AgentLimits_6_ZeroPrincipal() public {
        AheadPool.Offer memory o = _offer(merchant, 0);
        _expectAcceptRevert(o, _sign(o), AheadPool.ZeroPrincipal.selector);
    }

    function test_AgentLimits_6_OverPerMerchant() public {
        AheadPool.Offer memory o = _offer(merchant, 1.5e6 + 1);
        _expectAcceptRevert(o, _sign(o), AheadPool.OverPerMerchant.selector);
        _acceptDefault(merchant, 1.5e6); // exactly the cap passes
    }

    function test_AgentLimits_7_OverExposure() public {
        _acceptDefault(merchant, 1.5e6);
        vm.warp(block.timestamp + 1 days); // fresh daily cap, so only exposure can trip
        vm.prank(owner);
        pool.setAgent(agent);
        AheadPool.Offer memory o = _offer(m2, 1e6 + 1);
        _expectAcceptRevert(o, _sign(o), AheadPool.OverExposure.selector);
        _acceptDefault(m2, 1e6); // exactly maxExposure passes
        assertEq(pool.outstandingPrincipal(), 2.5e6);
    }

    function test_AgentLimits_8_OverDailyCap() public {
        _acceptDefault(merchant, 1.5e6);
        AheadPool.Offer memory o = _offer(m2, 0.5e6 + 1);
        _expectAcceptRevert(o, _sign(o), AheadPool.OverDailyCap.selector);
        _acceptDefault(m2, 0.5e6); // exactly the cap passes
        assertEq(pool.dailyOriginated(block.timestamp / 1 days), 2e6);
    }

    function test_AgentLimits_8_DailyCapResetsNextDay() public {
        _acceptDefault(merchant, 1.5e6);
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        _acceptDefault(m2, 0.9e6);
    }

    function test_AgentLimits_9_FeeOutOfBounds() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.feeBps = 299;
        _expectAcceptRevert(o, _sign(o), AheadPool.FeeOutOfBounds.selector);
        o = _offer(merchant, 1e6);
        o.feeBps = 1201;
        _expectAcceptRevert(o, _sign(o), AheadPool.FeeOutOfBounds.selector);
    }

    function test_AgentLimits_9_HoldbackOutOfBounds() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.holdbackBps = 499;
        _expectAcceptRevert(o, _sign(o), AheadPool.HoldbackOutOfBounds.selector);
        o = _offer(merchant, 1e6);
        o.holdbackBps = 2501;
        _expectAcceptRevert(o, _sign(o), AheadPool.HoldbackOutOfBounds.selector);
    }

    function test_AgentLimits_9_TermOutOfBounds() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.termDays = 6;
        _expectAcceptRevert(o, _sign(o), AheadPool.TermOutOfBounds.selector);
        o = _offer(merchant, 1e6);
        o.termDays = 91;
        _expectAcceptRevert(o, _sign(o), AheadPool.TermOutOfBounds.selector);
    }

    function test_AgentLimits_9_BoundsAreInclusive() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.feeBps = 300;
        o.holdbackBps = 2500;
        o.termDays = 90;
        _accept(o);
        o = _offer(m2, 0.5e6);
        o.feeBps = 1200;
        o.holdbackBps = 500;
        o.termDays = 7;
        _accept(o);
    }

    function test_AgentLimits_10_InsufficientLiquidity() public {
        vm.prank(lender);
        pool.withdraw(4.5e6); // 0.5 tUSD8 idle
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.InsufficientLiquidity.selector);
    }

    /// One offer breaks every rule; fixing them one at a time must surface the errors in the contract's check order.
    function test_AgentLimits_ChecksRunInDocOrder() public {
        _acceptDefault(merchant, 1.5e6); // gives `merchant` an open advance and uses 1.5e6 of exposure/daily
        vm.prank(lender);
        pool.withdraw(3.4e6); // idle now 0.1e6
        (, uint256 badKey) = makeAddrAndKey("bad");

        AheadPool.Offer memory o = _offer(merchant, 1.5e6 + 1);
        o.nonce = uint256(1);
        o.feeBps = 1;
        o.holdbackBps = 1;
        o.termDays = 1;
        o.expiresAt = uint64(block.timestamp + 2 hours);

        vm.prank(owner);
        pool.pause();
        _expectAcceptRevert(o, _signWith(badKey, o), Pausable.EnforcedPause.selector);
        vm.prank(owner);
        pool.unpause();

        bytes memory badSig = _signWith(badKey, o);
        vm.prank(attacker);
        vm.expectRevert(AheadPool.NotMerchant.selector);
        pool.acceptOffer(o, badSig);

        _expectAcceptRevert(o, _signWith(badKey, o), AheadPool.AdvanceExists.selector);
        o.merchant = m2;

        _expectAcceptRevert(o, _signWith(badKey, o), AheadPool.WrongSigner.selector);
        vm.prank(owner);
        pool.revokeAgent();
        _expectAcceptRevert(o, _sign(o), AheadPool.AgentIsRevoked.selector);
        vm.prank(owner);
        pool.setAgent(agent);

        _expectAcceptRevert(o, _sign(o), AheadPool.OfferTtlTooLong.selector);
        o.expiresAt = uint64(block.timestamp + 1 hours);

        // burn nonce 1 with a valid offer from a third merchant, then reuse it
        address m3 = makeAddr("m3");
        _register(m3, makeAddr("p3"));
        AheadPool.Offer memory burn = _offer(m3, 0.05e6);
        burn.nonce = 1;
        _accept(burn);
        _expectAcceptRevert(o, _sign(o), AheadPool.NonceUsed.selector);
        o.nonce = 2;

        _expectAcceptRevert(o, _sign(o), AheadPool.OverPerMerchant.selector);
        o.principal = 1e6; // 1.55e6 + 1e6 > 2.5e6
        _expectAcceptRevert(o, _sign(o), AheadPool.OverExposure.selector);
        o.principal = 0.9e6; // exposure 2.45e6 ok; daily 1.55e6 + 0.9e6 > 2e6
        _expectAcceptRevert(o, _sign(o), AheadPool.OverDailyCap.selector);
        o.principal = 0.4e6;
        _expectAcceptRevert(o, _sign(o), AheadPool.FeeOutOfBounds.selector);
        o.feeBps = 600;
        _expectAcceptRevert(o, _sign(o), AheadPool.HoldbackOutOfBounds.selector);
        o.holdbackBps = 1000;
        _expectAcceptRevert(o, _sign(o), AheadPool.TermOutOfBounds.selector);
        o.termDays = 30;
        _expectAcceptRevert(o, _sign(o), AheadPool.InsufficientLiquidity.selector);
        o.principal = 0.05e6;
        _accept(o);
    }

    function test_AgentLimits_PrincipalGoesToPayoutAddress() public {
        uint256 idleBefore = pool.idleCash();
        _acceptDefault(merchant, 1e6);
        assertEq(token.balanceOf(payout), 1e6);
        assertEq(token.balanceOf(merchant), 0);
        assertEq(pool.idleCash(), idleBefore - 1e6);
        assertEq(pool.outstandingPrincipal(), 1e6);
        AheadPool.Advance memory a = pool.activeAdvance(merchant);
        assertEq(a.principal, 1e6);
        assertEq(a.fee, 60_000);
        assertEq(a.owed, 1_060_000);
        assertEq(a.holdbackBps, 1000);
        assertEq(a.termEnd, block.timestamp + 30 days);
    }

    // =========================================================== replay across chains

    function _digestFor(uint256 chainId, AheadPool.Offer memory o) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Ahead"),
                keccak256("1"),
                chainId,
                address(pool)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                pool.OFFER_TYPEHASH(),
                o.merchant,
                o.principal,
                o.feeBps,
                o.holdbackBps,
                o.termDays,
                o.nonce,
                o.expiresAt
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function test_ReplayAcrossChains_ForkSignedOfferRevertsOnAevum() public {
        assertEq(block.chainid, AEVUM_CHAIN);
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, _digestFor(FORK_CHAIN, o));
        _expectAcceptRevert(o, abi.encodePacked(r, s, v), AheadPool.WrongSigner.selector);
    }

    function test_ReplayAcrossChains_DomainMatchesSpec() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        assertEq(pool.hashOffer(o), _digestFor(AEVUM_CHAIN, o));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, _digestFor(AEVUM_CHAIN, o));
        vm.prank(merchant);
        pool.acceptOffer(o, abi.encodePacked(r, s, v));
    }

    function test_ReplayAcrossChains_HashFollowsBlockChainId() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        vm.chainId(FORK_CHAIN);
        assertEq(pool.hashOffer(o), _digestFor(FORK_CHAIN, o));
    }

    // =========================================================== state machine

    function _warpAndRefreshAgent(uint256 by) internal {
        vm.warp(block.timestamp + by);
        vm.prank(owner);
        pool.setAgent(agent);
    }

    function test_StateMachine_NoneToActiveEmitsOfferAccepted() public {
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        bytes memory sig = _sign(o);
        vm.expectEmit(true, true, false, true, address(pool));
        emit AheadPool.OfferAccepted(
            1, merchant, 1e6, 60_000, 1000, uint64(block.timestamp + 30 days), pool.hashOffer(o)
        );
        vm.prank(merchant);
        pool.acceptOffer(o, sig);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Active));
    }

    function test_StateMachine_ActiveToRepaidEmitsAdvanceClosed() public {
        _acceptDefault(merchant, 1e6);
        _sell(merchant, 600_000); // 60_000 back
        vm.expectEmit(true, false, false, true, address(pool));
        emit AheadPool.Repaid(1, 1_000_000, 0);
        vm.expectEmit(true, true, false, false, address(pool));
        emit AheadPool.AdvanceClosed(1, merchant);
        _sell(merchant, 10_000_000); // 1_000_000 back, closes
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Repaid));
    }

    function test_StateMachine_RepaidToActiveWithNewAdvance() public {
        _acceptDefault(merchant, 1e6);
        _sell(merchant, 10.6e6);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Repaid));
        AheadPool.Offer memory o = _offer(merchant, 0.5e6);
        bytes memory sig = _sign(o);
        vm.expectEmit(true, true, false, false, address(pool));
        emit AheadPool.OfferAccepted(2, merchant, 0, 0, 0, 0, bytes32(0));
        vm.prank(merchant);
        pool.acceptOffer(o, sig);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Active));
        assertEq(pool.activeAdvance(merchant).id, 2);
    }

    function test_StateMachine_ActiveToDelinquentEmits() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectEmit(true, true, false, false, address(pool));
        emit AheadPool.Delinquent(1, merchant);
        vm.prank(attacker); // anyone
        pool.markDelinquent(merchant);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Delinquent));
        // holdback keeps running
        assertEq(pool.holdbackBps(merchant), 1000);
        _sell(merchant, 100_000);
        assertEq(pool.activeAdvance(merchant).repaid, 10_000);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Delinquent));
    }

    function test_StateMachine_DelinquentToRepaidEmitsAdvanceClosed() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 8 days);
        pool.markDelinquent(merchant);
        token.mint(merchant, 1_060_000);
        vm.startPrank(merchant);
        token.approve(address(pool), 1_060_000);
        vm.expectEmit(true, true, false, false, address(pool));
        emit AheadPool.AdvanceClosed(1, merchant);
        pool.prepay(1_060_000);
        vm.stopPrank();
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Repaid));
        assertEq(pool.outstandingPrincipal(), 0);
    }

    function test_StateMachine_ActiveToWrittenOffEmits() public {
        _acceptDefault(merchant, 1e6);
        _sell(merchant, 530_000); // 53_000 repaid -> 50_000 principal
        vm.warp(block.timestamp + 30 days + 1);
        vm.expectEmit(true, true, false, true, address(pool));
        emit AheadPool.WrittenOff(1, merchant, 950_000);
        vm.prank(owner);
        pool.writeOff(merchant);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.WrittenOff));
        assertEq(pool.outstandingPrincipal(), 0);
    }

    function test_StateMachine_DelinquentToWrittenOffEmits() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 8 days);
        pool.markDelinquent(merchant);
        vm.warp(block.timestamp + 23 days);
        vm.expectEmit(true, true, false, true, address(pool));
        emit AheadPool.WrittenOff(1, merchant, 1e6);
        vm.prank(owner);
        pool.writeOff(merchant);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.WrittenOff));
    }

    function test_StateMachine_AcceptWhileDelinquentReverts() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 8 days);
        pool.markDelinquent(merchant);
        _warpAndRefreshAgent(0);
        AheadPool.Offer memory o = _offer(merchant, 0.1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.AdvanceExists.selector);
    }

    function test_StateMachine_AcceptAfterWrittenOffReverts() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 31 days);
        vm.prank(owner);
        pool.writeOff(merchant);
        _warpAndRefreshAgent(0);
        AheadPool.Offer memory o = _offer(merchant, 0.1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.MerchantWrittenOff.selector);
        // still terminal after full recovery
        _sell(merchant, 10.6e6);
        assertEq(pool.remaining(merchant), 0);
        o = _offer(merchant, 0.1e6);
        _expectAcceptRevert(o, _sign(o), AheadPool.MerchantWrittenOff.selector);
    }

    function test_StateMachine_MarkDelinquentOnlyFromActive() public {
        // None
        vm.expectRevert(AheadPool.NotActive.selector);
        pool.markDelinquent(merchant);
        // Delinquent
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 8 days);
        pool.markDelinquent(merchant);
        vm.expectRevert(AheadPool.NotActive.selector);
        pool.markDelinquent(merchant);
        // WrittenOff
        vm.warp(block.timestamp + 30 days);
        vm.prank(owner);
        pool.writeOff(merchant);
        vm.expectRevert(AheadPool.NotActive.selector);
        pool.markDelinquent(merchant);
        // Repaid
        _warpAndRefreshAgent(0);
        _acceptDefault(m2, 0.5e6);
        _payAuth(m2, _nextOrder(), 10e6);
        assertEq(uint8(_status(m2)), uint8(AheadPool.Status.Repaid));
        vm.warp(block.timestamp + 8 days);
        vm.expectRevert(AheadPool.NotActive.selector);
        pool.markDelinquent(m2);
    }

    function test_StateMachine_MarkDelinquentTooEarly() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 7 days); // now == startedAt + 7 days is not "after"
        vm.expectRevert(AheadPool.TooEarly.selector);
        pool.markDelinquent(merchant);
    }

    function test_StateMachine_MarkDelinquentRevertsWhenOnPace() public {
        _acceptDefault(merchant, 1e6); // owed 1_060_000, 30 days
        vm.warp(block.timestamp + 10 days);
        // expected at 10/30 is 353_333; half of that is 176_666. Repay exactly that pace.
        token.mint(merchant, 176_667);
        vm.startPrank(merchant);
        token.approve(address(pool), 176_667);
        pool.prepay(176_667);
        vm.stopPrank();
        vm.expectRevert(AheadPool.NotBehindPace.selector);
        pool.markDelinquent(merchant);
    }

    function test_StateMachine_MarkDelinquentJustBelowPace() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 10 days);
        token.mint(merchant, 176_666);
        vm.startPrank(merchant);
        token.approve(address(pool), 176_666);
        pool.prepay(176_666);
        vm.stopPrank();
        pool.markDelinquent(merchant);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Delinquent));
    }

    function test_StateMachine_WriteOffBeforeTermEndReverts() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(pool.activeAdvance(merchant).termEnd);
        vm.prank(owner);
        vm.expectRevert(AheadPool.TooEarly.selector);
        pool.writeOff(merchant);
    }

    function test_StateMachine_WriteOffFromOtherStatesReverts() public {
        vm.prank(owner);
        vm.expectRevert(AheadPool.CannotWriteOff.selector);
        pool.writeOff(merchant); // None

        _acceptDefault(merchant, 1e6);
        _sell(merchant, 10.6e6); // Repaid
        vm.warp(block.timestamp + 31 days);
        vm.prank(owner);
        vm.expectRevert(AheadPool.CannotWriteOff.selector);
        pool.writeOff(merchant);

        _warpAndRefreshAgent(0);
        _acceptDefault(m2, 1e6);
        vm.warp(block.timestamp + 31 days);
        vm.startPrank(owner);
        pool.writeOff(m2);
        vm.expectRevert(AheadPool.CannotWriteOff.selector);
        pool.writeOff(m2); // WrittenOff
        vm.stopPrank();
    }

    // =========================================================== repayments & prepay

    function test_Repayment_ProRataSplitOfPrincipalAndFee() public {
        _acceptDefault(merchant, 1e6); // owed 1_060_000
        uint256 assetsBefore = pool.totalAssets();
        _sell(merchant, 1_060_000); // 106_000 back
        AheadPool.Advance memory a = pool.activeAdvance(merchant);
        assertEq(a.principalRepaid, 100_000);
        assertEq(pool.outstandingPrincipal(), 900_000);
        assertEq(pool.totalAssets() - assetsBefore, 6_000, "only the fee part raises totalAssets");
    }

    function test_Prepay_RevertsOverRemainingOrWithoutAdvance() public {
        token.mint(merchant, 10e6);
        vm.startPrank(merchant);
        token.approve(address(pool), 10e6);
        vm.expectRevert(AheadPool.NoOpenBalance.selector);
        pool.prepay(1);
        vm.stopPrank();
        _acceptDefault(merchant, 1e6);
        vm.startPrank(merchant);
        vm.expectRevert(AheadPool.OverRepayment.selector);
        pool.prepay(1_060_001);
        vm.expectRevert(AheadPool.ZeroAmount.selector);
        pool.prepay(0);
        pool.prepay(1_060_000);
        vm.stopPrank();
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.Repaid));
    }

    function test_Repayment_RecordRepaymentRejectsOverpayFromCheckout() public {
        _acceptDefault(merchant, 1e6);
        vm.prank(address(checkout));
        vm.expectRevert(AheadPool.OverRepayment.selector);
        pool.recordRepayment(merchant, 1_060_001);
    }

    // =========================================================== LP accounting

    function test_LP_FirstDepositIsOneToOne() public view {
        assertEq(pool.sharesOf(lender), 5e6);
        assertEq(pool.totalShares(), 5e6);
        assertEq(pool.idleCash(), 5e6);
    }

    function test_LP_SharePriceRisesOnRealisedFeeOnly() public {
        _acceptDefault(merchant, 1e6);
        assertEq(pool.totalAssets(), 5e6, "no fee counted before cash");
        _sell(merchant, 10.6e6); // repays 1_060_000
        assertEq(pool.totalAssets(), 5.06e6);
        address l2 = makeAddr("l2");
        uint256 shares = _deposit(l2, 1.012e6);
        assertEq(shares, 1e6, "new lender buys at the higher price");
        vm.prank(lender);
        uint256 out = pool.withdraw(5e6);
        assertEq(out, 5.06e6, "first lender keeps the fee");
    }

    function test_LP_WithdrawRevertsWhenCashLentOut() public {
        _acceptDefault(merchant, 1.5e6);
        vm.prank(lender);
        vm.expectRevert(AheadPool.InsufficientLiquidity.selector);
        pool.withdraw(5e6);
        vm.prank(lender);
        pool.withdraw(3.5e6);
    }

    function test_LP_WithdrawRevertsOverShares() public {
        vm.prank(attacker);
        vm.expectRevert(AheadPool.InsufficientShares.selector);
        pool.withdraw(1);
        vm.prank(lender);
        vm.expectRevert(AheadPool.ZeroShares.selector);
        pool.withdraw(0);
    }

    function test_LP_DepositRoundingToZeroSharesReverts() public {
        _acceptDefault(merchant, 1e6);
        _sell(merchant, 10.6e6); // fee income: price now 5.06e6 / 5e6
        token.mint(attacker, 1);
        vm.startPrank(attacker);
        token.approve(address(pool), 1);
        vm.expectRevert(AheadPool.ZeroShares.selector);
        pool.deposit(1);
        vm.stopPrank();
    }

    function test_LP_DepositRevertsOnZero() public {
        vm.prank(lender);
        vm.expectRevert(AheadPool.ZeroAmount.selector);
        pool.deposit(0);
    }

    function test_LP_WriteOffLossHitsSharePrice() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 31 days);
        vm.prank(owner);
        pool.writeOff(merchant);
        assertEq(pool.totalAssets(), 4e6);
        vm.prank(lender);
        assertEq(pool.withdraw(5e6), 4e6);
    }

    function test_LP_DepositRevertsWhenSharesHaveNoBacking() public {
        // Lender withdraws to zero idle while a loan is out, then the loan is written off.
        vm.prank(owner);
        pool.setLimits(_wideLimits());
        _acceptDefault(merchant, 5e6);
        vm.warp(block.timestamp + 31 days);
        vm.prank(owner);
        pool.writeOff(merchant);
        assertEq(pool.totalAssets(), 0);
        token.mint(attacker, 1e6);
        vm.startPrank(attacker);
        token.approve(address(pool), 1e6);
        vm.expectRevert(AheadPool.NoAssetsBackingShares.selector);
        pool.deposit(1e6);
        vm.stopPrank();
    }

    function test_LP_EventsEmitted() public {
        address l2 = makeAddr("l2");
        token.mint(l2, 1e6);
        vm.startPrank(l2);
        token.approve(address(pool), 1e6);
        vm.expectEmit(true, false, false, true, address(pool));
        emit AheadPool.Deposit(l2, 1e6, 1e6);
        pool.deposit(1e6);
        vm.expectEmit(true, false, false, true, address(pool));
        emit AheadPool.Withdraw(l2, 1e6, 1e6);
        pool.withdraw(1e6);
        vm.stopPrank();
    }

    // =========================================================== donation attack

    function test_DonationAttack_BeforeFirstDeposit() public {
        AheadPool fresh = new AheadPool(IERC20(address(token)), owner);
        token.mint(attacker, 1000e6 + 1);
        vm.startPrank(attacker);
        token.transfer(address(fresh), 1000e6); // donate before anyone deposits
        token.approve(address(fresh), 1);
        fresh.deposit(1);
        vm.stopPrank();

        address victim = makeAddr("victim");
        token.mint(victim, 2e6);
        vm.startPrank(victim);
        token.approve(address(fresh), 2e6);
        uint256 shares = fresh.deposit(2e6);
        assertEq(shares, 2e6, "share price unchanged by donation");
        assertEq(fresh.withdraw(shares), 2e6, "victim gets exactly what they put in");
        vm.stopPrank();

        vm.prank(attacker);
        assertEq(fresh.withdraw(1), 1, "attacker can't pull the donation back");
        assertEq(fresh.idleCash(), 0);
        assertEq(token.balanceOf(address(fresh)), 1000e6);
    }

    function test_DonationAttack_AfterFirstDeposit() public {
        uint256 priceBefore = pool.totalAssets() * 1e18 / pool.totalShares();
        token.mint(attacker, 50e6);
        vm.prank(attacker);
        token.transfer(address(pool), 50e6);
        assertEq(pool.totalAssets() * 1e18 / pool.totalShares(), priceBefore, "price unchanged");

        uint256 shares = _deposit(attacker, 1e6);
        assertEq(shares, 1e6);
        vm.prank(attacker);
        assertEq(pool.withdraw(shares), 1e6, "no more than deposited");
        vm.prank(lender);
        assertEq(pool.withdraw(5e6), 5e6);
        assertEq(token.balanceOf(address(pool)), 50e6, "donation left as unaccounted excess");
    }

    function test_DonationAttack_SweepExcessTakesOnlyTheExcess() public {
        _acceptDefault(merchant, 1e6);
        token.mint(attacker, 7e6);
        vm.prank(attacker);
        token.transfer(address(pool), 7e6);
        uint256 idle = pool.idleCash();
        address to = makeAddr("sweepTo");
        vm.expectEmit(true, false, false, true, address(pool));
        emit AheadPool.ExcessSwept(to, 7e6);
        vm.prank(owner);
        pool.sweepExcess(to);
        assertEq(token.balanceOf(to), 7e6);
        assertEq(pool.idleCash(), idle);
        assertEq(token.balanceOf(address(pool)), idle);
        vm.prank(owner);
        pool.sweepExcess(to); // nothing left, moves nothing
        assertEq(token.balanceOf(to), 7e6);
    }

    // =========================================================== recovery after write-off

    function test_RecoveryAfterWriteOff_SalesPayHoldbackIntoIdleCash() public {
        _acceptDefault(merchant, 1e6);
        _sell(merchant, 200_000); // 20_000 repaid
        vm.warp(block.timestamp + 31 days);
        vm.prank(owner);
        pool.writeOff(merchant);
        uint256 outstanding = pool.outstandingPrincipal();
        uint256 idle = pool.idleCash();
        assertEq(outstanding, 0);
        assertEq(pool.holdbackBps(merchant), 1000, "holdback keeps running");

        _sell(merchant, 500_000); // 50_000 recovery
        assertEq(pool.idleCash(), idle + 50_000);
        assertEq(pool.outstandingPrincipal(), outstanding, "outstanding untouched");
        assertEq(pool.totalAssets(), idle + 50_000);

        uint256 left = pool.remaining(merchant);
        vm.expectEmit(true, true, false, false, address(pool));
        emit AheadPool.AdvanceClosed(1, merchant);
        _sell(merchant, 20e6);
        assertEq(pool.idleCash(), idle + 50_000 + left);
        assertEq(pool.outstandingPrincipal(), 0);
        assertEq(uint8(_status(merchant)), uint8(AheadPool.Status.WrittenOff), "stays WrittenOff");
        assertEq(pool.holdbackBps(merchant), 0);
        assertEq(pool.remaining(merchant), 0);
    }

    function test_RecoveryAfterWriteOff_DoesNotTouchOtherAdvances() public {
        _acceptDefault(merchant, 1e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(owner);
        pool.setAgent(agent);
        _acceptDefault(m2, 1e6);
        vm.warp(block.timestamp + 30 days + 1);
        vm.prank(owner);
        pool.writeOff(merchant);
        assertEq(pool.outstandingPrincipal(), 1e6, "m2 still outstanding");
        _sell(merchant, 1e6); // recovery
        assertEq(pool.outstandingPrincipal(), 1e6);
    }

    // =========================================================== pause

    function test_Pause_BlocksAcceptAndDeposit() public {
        vm.prank(owner);
        pool.pause();
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        _expectAcceptRevert(o, _sign(o), Pausable.EnforcedPause.selector);
        token.mint(lender, 1e6);
        vm.startPrank(lender);
        token.approve(address(pool), 1e6);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        pool.deposit(1e6);
        vm.stopPrank();
    }

    function test_Pause_RepaymentPrepayAndWithdrawStillWork() public {
        _acceptDefault(merchant, 1e6);
        vm.prank(owner);
        pool.pause();

        _sell(merchant, 100_000); // recordRepayment via checkout
        assertEq(pool.activeAdvance(merchant).repaid, 10_000);

        token.mint(merchant, 50_000);
        vm.startPrank(merchant);
        token.approve(address(pool), 50_000);
        pool.prepay(50_000);
        vm.stopPrank();
        assertEq(pool.activeAdvance(merchant).repaid, 60_000);

        vm.prank(lender);
        uint256 out = pool.withdraw(1e6);
        assertGt(out, 0);
        assertEq(token.balanceOf(lender), out);

        vm.prank(owner);
        pool.unpause();
        _acceptDefault(m2, 0.5e6);
    }

    function test_Pause_WriteOffAndDelinquencyStillWork() public {
        _acceptDefault(merchant, 1e6);
        vm.prank(owner);
        pool.pause();
        vm.warp(block.timestamp + 8 days);
        pool.markDelinquent(merchant);
        vm.warp(block.timestamp + 30 days);
        vm.prank(owner);
        pool.writeOff(merchant);
    }
}
