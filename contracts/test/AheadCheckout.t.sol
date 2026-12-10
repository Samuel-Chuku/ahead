// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AheadBase} from "./utils/AheadBase.sol";
import {AheadPool} from "../src/AheadPool.sol";
import {AheadCheckout} from "../src/AheadCheckout.sol";
import {IAheadPool} from "../src/interfaces/IAheadPool.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// Safety rules covered: split conservation, nonce binding, order idempotency, edge amounts.
contract AheadCheckoutTest is AheadBase {
    address internal otherMerchant = makeAddr("otherMerchant");
    address internal otherPayout = makeAddr("otherPayout");

    function setUp() public override {
        super.setUp();
        _register(otherMerchant, otherPayout);
    }

    // ------------------------------------------------------- registry

    function test_Register_SetsPayoutAndEmits() public {
        address m = makeAddr("m");
        vm.expectEmit(true, true, false, false, address(checkout));
        emit AheadCheckout.MerchantRegistered(m, payout);
        _register(m, payout);
        assertEq(checkout.payoutOf(m), payout);
        assertTrue(checkout.isRegistered(m));
    }

    function test_Register_RevertsTwiceOrZero() public {
        vm.prank(merchant);
        vm.expectRevert(AheadCheckout.AlreadyRegistered.selector);
        checkout.registerMerchant(payout);
        vm.prank(makeAddr("m"));
        vm.expectRevert(AheadCheckout.ZeroAddress.selector);
        checkout.registerMerchant(address(0));
    }

    function test_SetPayout_ChangesAndEmits() public {
        address p2 = makeAddr("p2");
        vm.expectEmit(true, true, true, false, address(checkout));
        emit AheadCheckout.PayoutChanged(merchant, payout, p2);
        vm.prank(merchant);
        checkout.setPayout(p2);
        assertEq(checkout.payoutOf(merchant), p2);
    }

    function test_SetPayout_RevertsIfNotRegisteredOrZero() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(AheadCheckout.NotRegistered.selector);
        checkout.setPayout(payout);
        vm.prank(merchant);
        vm.expectRevert(AheadCheckout.ZeroAddress.selector);
        checkout.setPayout(address(0));
    }

    function test_SetPayout_DoesNotBypassHoldback() public {
        _acceptDefault(merchant, 1e6);
        address p2 = makeAddr("p2");
        vm.prank(merchant);
        checkout.setPayout(p2);
        _sell(merchant, 100_000);
        assertEq(token.balanceOf(p2), 90_000);
        assertEq(pool.activeAdvance(merchant).repaid, 10_000);
    }

    function test_Pay_RevertsForUnregisteredMerchant() public {
        vm.prank(buyer);
        vm.expectRevert(AheadCheckout.NotRegistered.selector);
        checkout.pay(makeAddr("nobody"), keccak256("o"), 1e6);
    }

    function test_Constructor_RevertsOnZeroPool() public {
        vm.expectRevert();
        new AheadCheckout(IAheadPool(address(0)));
    }

    // ------------------------------------------------------- split conservation

    function test_SplitConservation_NoAdvanceAllToMerchant() public {
        _sell(merchant, 50_000);
        assertEq(token.balanceOf(payout), 50_000);
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function test_SplitConservation_ActiveAdvanceSplits() public {
        _acceptDefault(merchant, 1e6); // principal 1e6 lands at payout
        uint256 poolBefore = token.balanceOf(address(pool));
        bytes32 orderId = _nextOrder();
        vm.expectEmit(true, true, true, true, address(checkout));
        emit AheadCheckout.Paid(merchant, orderId, buyer, 80_000, 8_000);
        _payAuth(merchant, orderId, 80_000);
        assertEq(token.balanceOf(payout), 1e6 + 72_000);
        assertEq(token.balanceOf(address(pool)) - poolBefore, 8_000);
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    /// Fuzz: holdback + toMerchant == amount for any amount and bps; holdback never exceeds what remains owed.
    function testFuzz_SplitConservation(
        uint256 amount,
        uint16 hbBps,
        uint256 principal,
        uint256 prepaid,
        bool viaAuth
    ) public {
        hbBps = uint16(bound(hbBps, 0, 10_000));
        amount = bound(amount, 0, 1e27);
        _openFuzzAdvance(hbBps, bound(principal, 1, 1e24), prepaid);

        uint256 remainingBefore = pool.remaining(merchant);
        (uint256 hb, uint256 toM) = checkout.splitOf(merchant, amount);
        assertEq(hb + toM, amount, "split view conserves");
        assertLe(hb, remainingBefore, "holdback <= remaining");
        uint256 expected = amount * uint256(hbBps) / 10_000;
        assertEq(
            hb, expected < remainingBefore ? expected : remainingBefore, "holdback = min(floor, remaining)"
        );

        _saleConserves(amount, hb, viaAuth);
    }

    function _openFuzzAdvance(uint16 hbBps, uint256 principal, uint256 prepaid) internal {
        vm.prank(owner);
        pool.setLimits(_wideLimits());
        _deposit(lender, principal);
        AheadPool.Offer memory o = _offer(merchant, principal);
        o.holdbackBps = hbBps;
        o.feeBps = 1000;
        _accept(o);
        prepaid = bound(prepaid, 0, pool.activeAdvance(merchant).owed - 1);
        if (prepaid > 0) {
            token.mint(merchant, prepaid);
            vm.startPrank(merchant);
            token.approve(address(pool), prepaid);
            pool.prepay(prepaid);
            vm.stopPrank();
        }
    }

    function _saleConserves(uint256 amount, uint256 hb, bool viaAuth) internal {
        token.mint(buyer, amount);
        uint256 repaidBefore = pool.activeAdvance(merchant).repaid;
        uint256 payoutBefore = token.balanceOf(payout);
        uint256 poolBefore = token.balanceOf(address(pool));
        uint256 buyerBefore = token.balanceOf(buyer);
        bytes32 orderId = _nextOrder();
        if (viaAuth) {
            _payAuth(merchant, orderId, amount);
        } else {
            vm.startPrank(buyer);
            token.approve(address(checkout), amount);
            checkout.pay(merchant, orderId, amount);
            vm.stopPrank();
        }
        uint256 toPool = token.balanceOf(address(pool)) - poolBefore;
        assertEq(buyerBefore - token.balanceOf(buyer), amount, "buyer paid amount");
        assertEq(toPool + token.balanceOf(payout) - payoutBefore, amount, "holdback + toMerchant == amount");
        assertEq(toPool, hb, "pool got holdback");
        assertEq(pool.activeAdvance(merchant).repaid, repaidBefore + hb, "repayment recorded");
        assertEq(token.balanceOf(address(checkout)), 0, "checkout holds nothing");
    }

    // ------------------------------------------------------- nonce binding

    function test_NonceBinding_NonceIsDerivedFromMerchantOrderAmount() public view {
        bytes32 orderId = keccak256("x");
        assertEq(
            checkout.authorizationNonce(merchant, orderId, 5),
            keccak256(abi.encode(address(checkout), merchant, orderId, uint256(5)))
        );
    }

    function test_NonceBinding_RevertsForOtherMerchant() public {
        bytes32 orderId = keccak256("order-x");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(buyerKey, buyer, checkout.authorizationNonce(merchant, orderId, 1e6), 1e6, deadline);
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        checkout.payWithAuthorization(otherMerchant, orderId, buyer, 1e6, 0, deadline, v, r, s);
        assertEq(token.balanceOf(otherPayout), 0);
        assertFalse(checkout.orderPaid(otherMerchant, orderId));
    }

    function test_NonceBinding_RevertsForOtherOrder() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signAuth(
            buyerKey, buyer, checkout.authorizationNonce(merchant, keccak256("X"), 1e6), 1e6, deadline
        );
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        checkout.payWithAuthorization(merchant, keccak256("Y"), buyer, 1e6, 0, deadline, v, r, s);
    }

    function test_NonceBinding_RevertsForOtherAmount() public {
        bytes32 orderId = keccak256("X");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(buyerKey, buyer, checkout.authorizationNonce(merchant, orderId, 1e6), 1e6, deadline);
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        checkout.payWithAuthorization(merchant, orderId, buyer, 2e6, 0, deadline, v, r, s);
    }

    function test_NonceBinding_RevertsForNonceSignedForAnotherCheckout() public {
        AheadCheckout other = new AheadCheckout(pool);
        bytes32 orderId = keccak256("X");
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(buyerKey, buyer, other.authorizationNonce(merchant, orderId, 1e6), 1e6, deadline);
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        checkout.payWithAuthorization(merchant, orderId, buyer, 1e6, 0, deadline, v, r, s);
    }

    function test_NonceBinding_CorrectRouteSucceeds() public {
        bytes32 orderId = keccak256("X");
        _payAuth(merchant, orderId, 1e6);
        assertEq(token.balanceOf(payout), 1e6);
        assertTrue(checkout.orderPaid(merchant, orderId));
        assertTrue(token.authorizationState(buyer, checkout.authorizationNonce(merchant, orderId, 1e6)));
    }

    // ------------------------------------------------------- order idempotency

    function test_OrderIdempotency_PayTwiceRevertsAlreadyPaid() public {
        bytes32 orderId = keccak256("once");
        vm.startPrank(buyer);
        token.approve(address(checkout), 2e6);
        checkout.pay(merchant, orderId, 1e6);
        vm.expectRevert(abi.encodeWithSelector(AheadCheckout.AlreadyPaid.selector, merchant, orderId));
        checkout.pay(merchant, orderId, 1e6);
        vm.stopPrank();
        assertEq(token.balanceOf(payout), 1e6, "one transfer only");
    }

    function test_OrderIdempotency_AuthTwiceRevertsAlreadyPaid() public {
        bytes32 orderId = keccak256("once");
        uint256 buyerStart = token.balanceOf(buyer);
        _payAuth(merchant, orderId, 1e6);
        // A fresh, valid authorization for the same order still cannot pay it again.
        uint256 deadline = block.timestamp + 2 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(buyerKey, buyer, checkout.authorizationNonce(merchant, orderId, 1e6), 1e6, deadline);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(AheadCheckout.AlreadyPaid.selector, merchant, orderId));
        checkout.payWithAuthorization(merchant, orderId, buyer, 1e6, 0, deadline, v, r, s);
        assertEq(token.balanceOf(payout), 1e6, "one transfer only");
        assertEq(buyerStart - token.balanceOf(buyer), 1e6);
    }

    function test_OrderIdempotency_MixedRoutesRevertAlreadyPaid() public {
        bytes32 orderId = keccak256("once");
        _payAuth(merchant, orderId, 1e6);
        vm.startPrank(buyer);
        token.approve(address(checkout), 1e6);
        vm.expectRevert(abi.encodeWithSelector(AheadCheckout.AlreadyPaid.selector, merchant, orderId));
        checkout.pay(merchant, orderId, 1e6);
        vm.stopPrank();
    }

    function test_OrderIdempotency_KeyIsScopedPerMerchant() public {
        bytes32 orderId = keccak256("same-id");
        _payAuth(merchant, orderId, 1e6);
        _payAuth(otherMerchant, orderId, 1e6);
        assertEq(token.balanceOf(payout), 1e6);
        assertEq(token.balanceOf(otherPayout), 1e6);
        assertEq(checkout.orderKey(merchant, orderId), keccak256(abi.encode(merchant, orderId)));
    }

    // ------------------------------------------------------- edge amounts

    function test_EdgeAmounts_SaleOfZeroWorks() public {
        _acceptDefault(merchant, 1e6);
        bytes32 orderId = _nextOrder();
        _payAuth(merchant, orderId, 0);
        assertTrue(checkout.orderPaid(merchant, orderId));
        assertEq(pool.activeAdvance(merchant).repaid, 0);
        vm.startPrank(buyer);
        checkout.pay(merchant, _nextOrder(), 0);
        vm.stopPrank();
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function test_EdgeAmounts_SaleOfOneRoundsHoldbackToZero() public {
        _acceptDefault(merchant, 1e6); // 10% holdback: 1 * 1000 / 10000 = 0
        uint256 before = token.balanceOf(payout);
        _sell(merchant, 1);
        assertEq(token.balanceOf(payout) - before, 1);
        assertEq(pool.activeAdvance(merchant).repaid, 0);
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function test_EdgeAmounts_RepaymentClosesExactlyAtOwed() public {
        AheadPool.Offer memory o = _offer(merchant, 1_000_003);
        o.feeBps = 777;
        o.holdbackBps = 2500;
        _accept(o);
        AheadPool.Advance memory a = pool.activeAdvance(merchant);
        assertEq(a.owed, 1_000_003 + 77_700); // fee rounds down
        // Many odd-sized sales leave pro-rata dust; the closing payment must clear it exactly.
        for (uint256 i = 0; i < 37; i++) {
            _sell(merchant, 100_003 + i * 7);
        }
        uint256 left = pool.remaining(merchant);
        assertGt(left, 0);
        uint256 before = token.balanceOf(payout);
        _sell(merchant, 10e6); // holdback 2.5e6 capped at `left`
        assertEq(token.balanceOf(payout) - before, 10e6 - left);
        a = pool.activeAdvance(merchant);
        assertEq(a.repaid, a.owed);
        assertEq(a.principalRepaid, a.principal);
        assertEq(uint8(a.status), uint8(AheadPool.Status.Repaid));
        assertEq(pool.outstandingPrincipal(), 0, "no rounding dust");
        assertEq(pool.holdbackBps(merchant), 0);
        assertEq(pool.remaining(merchant), 0);
        before = token.balanceOf(payout);
        _sell(merchant, 1e6);
        assertEq(token.balanceOf(payout) - before, 1e6, "back to 100%");
    }

    function testFuzz_EdgeAmounts_SmallSalesNeverRevert(uint256 amount, uint16 hbBps) public {
        amount = bound(amount, 0, 20);
        hbBps = uint16(bound(hbBps, 500, 2500));
        AheadPool.Offer memory o = _offer(merchant, 1e6);
        o.holdbackBps = hbBps;
        _accept(o);
        _sell(merchant, amount);
        assertEq(pool.activeAdvance(merchant).repaid, amount * hbBps / 10_000);
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function test_Constructor_NeedsAPool() public {
        vm.expectRevert(AheadCheckout.ZeroAddress.selector);
        new AheadCheckout(AheadPool(address(0)));
    }
}
