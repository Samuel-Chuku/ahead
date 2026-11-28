// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {AheadPool} from "../../src/AheadPool.sol";
import {AheadCheckout} from "../../src/AheadCheckout.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";
import {Signing} from "../Signing.sol";

/// @dev Drives random sequences of deposit, withdraw, acceptOffer, sales (both routes), prepay,
///      donation, warp + markDelinquent, writeOff and sweepExcess. Inputs are bounded so most calls
///      are valid; calls that would revert return early instead.
contract AheadHandler is Test {
    MockUSD8 internal token;
    AheadPool internal pool;
    AheadCheckout internal checkout;
    address internal owner;
    uint256 internal agentKey;

    address[] public lenders;
    address[] public merchants;
    address internal buyer;
    uint256 internal buyerKey;

    uint256 public ghostDonated;
    uint256 internal orderSeq;
    uint256 internal nonceSeq;
    mapping(bytes4 => uint256) public calls;

    constructor(
        MockUSD8 token_,
        AheadPool pool_,
        AheadCheckout checkout_,
        address owner_,
        uint256 agentKey_
    ) {
        token = token_;
        pool = pool_;
        checkout = checkout_;
        owner = owner_;
        agentKey = agentKey_;
        (buyer, buyerKey) = makeAddrAndKey("inv-buyer");
        for (uint256 i = 0; i < 5; i++) {
            lenders.push(makeAddr(string.concat("inv-lender-", vm.toString(i))));
            address m = makeAddr(string.concat("inv-merchant-", vm.toString(i)));
            merchants.push(m);
            vm.prank(m);
            checkout.registerMerchant(makeAddr(string.concat("inv-payout-", vm.toString(i))));
        }
    }

    function merchantCount() external view returns (uint256) {
        return merchants.length;
    }

    function lenderCount() external view returns (uint256) {
        return lenders.length;
    }

    // ---------------------------------------------------------------- actions

    function deposit(uint256 who, uint256 amount) external {
        if (pool.paused()) return;
        address l = lenders[who % lenders.length];
        amount = bound(amount, 1, 3e6);
        if (pool.totalShares() > 0 && pool.totalAssets() == 0) return;
        if (pool.totalShares() > 0 && amount * pool.totalShares() / pool.totalAssets() == 0) return;
        token.mint(l, amount);
        vm.startPrank(l);
        token.approve(address(pool), amount);
        pool.deposit(amount);
        vm.stopPrank();
        calls[this.deposit.selector]++;
    }

    function withdraw(uint256 who, uint256 fraction) external {
        address l = lenders[who % lenders.length];
        uint256 held = pool.sharesOf(l);
        if (held == 0) return;
        uint256 shares = bound(fraction, 1, held);
        uint256 assets = shares * pool.totalAssets() / pool.totalShares();
        if (assets > pool.idleCash()) return;
        vm.prank(l);
        pool.withdraw(shares);
        calls[this.withdraw.selector]++;
    }

    function acceptOffer(uint256 who, uint256 principal, uint16 feeBps, uint16 hbBps, uint32 termDays)
        external
    {
        if (pool.paused()) return;
        address m = merchants[who % merchants.length];
        AheadPool.Status s = pool.activeAdvance(m).status;
        if (
            s == AheadPool.Status.Active || s == AheadPool.Status.Delinquent
                || s == AheadPool.Status.WrittenOff
        ) {
            return;
        }
        AheadPool.Limits memory l = pool.limits();
        // Shrink the principal to fit every limit, so offers are usually acceptable.
        uint256 cap = l.maxPerMerchant;
        cap = _min(cap, l.maxExposure - pool.outstandingPrincipal());
        cap = _min(cap, l.dailyCap - pool.dailyOriginated(block.timestamp / 1 days));
        cap = _min(cap, pool.idleCash());
        if (cap == 0) return;
        principal = bound(principal, 1, cap);
        if (block.timestamp >= pool.agentExpiry()) {
            vm.prank(owner);
            pool.setAgent(vm.addr(agentKey));
        }
        AheadPool.Offer memory o = AheadPool.Offer({
            merchant: m,
            principal: principal,
            feeBps: uint16(bound(feeBps, l.minFeeBps, l.maxFeeBps)),
            holdbackBps: uint16(bound(hbBps, l.minHoldbackBps, l.maxHoldbackBps)),
            termDays: uint32(
                bound(termDays, l.minTermDays, termDays % 2 == 0 ? l.minTermDays + 7 : l.maxTermDays)
            ),
            nonce: ++nonceSeq,
            expiresAt: uint64(block.timestamp + 1 hours)
        });
        (uint8 v, bytes32 r, bytes32 sg) = vm.sign(agentKey, pool.hashOffer(o));
        vm.prank(m);
        pool.acceptOffer(o, abi.encodePacked(r, sg, v));
        calls[this.acceptOffer.selector]++;
    }

    function sale(uint256 who, uint256 amount, bool viaAuth) external {
        address m = merchants[who % merchants.length];
        amount = bound(amount, 0, 2e6);
        bytes32 orderId = keccak256(abi.encode("inv-order", ++orderSeq));
        token.mint(buyer, amount);
        if (viaAuth) {
            uint256 deadline = block.timestamp + 1 hours;
            Signing.Auth memory a = Signing.Auth({
                from: buyer,
                to: address(checkout),
                value: amount,
                validAfter: 0,
                validBefore: deadline,
                nonce: checkout.authorizationNonce(m, orderId, amount)
            });
            (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
            checkout.payWithAuthorization(m, orderId, buyer, amount, 0, deadline, v, r, s);
        } else {
            vm.startPrank(buyer);
            token.approve(address(checkout), amount);
            checkout.pay(m, orderId, amount);
            vm.stopPrank();
        }
        calls[this.sale.selector]++;
    }

    function prepay(uint256 who, uint256 amount) external {
        address m = merchants[who % merchants.length];
        uint256 left = pool.remaining(m);
        if (left == 0) return;
        amount = bound(amount, 1, left);
        token.mint(m, amount);
        vm.startPrank(m);
        token.approve(address(pool), amount);
        pool.prepay(amount);
        vm.stopPrank();
        calls[this.prepay.selector]++;
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 5e6);
        token.mint(address(pool), amount);
        ghostDonated += amount;
        calls[this.donate.selector]++;
    }

    function sweep() external {
        vm.prank(owner);
        pool.sweepExcess(owner);
        ghostDonated = 0;
        calls[this.sweep.selector]++;
    }

    function warpAndMarkDelinquent(uint256 who, uint256 secs) external {
        address m = merchants[who % merchants.length];
        AheadPool.Advance memory a = pool.activeAdvance(m);
        if (secs % 2 == 0 && a.status == AheadPool.Status.Active && block.timestamp <= a.startedAt + 8 days) {
            vm.warp(a.startedAt + 8 days);
        } else {
            vm.warp(block.timestamp + bound(secs, 1 hours, 20 days));
        }
        if (a.status != AheadPool.Status.Active) return;
        uint256 elapsed = block.timestamp - a.startedAt;
        if (elapsed <= pool.DELINQUENCY_GRACE()) return;
        if (a.repaid * 2 * (a.termEnd - a.startedAt) >= a.owed * elapsed) return;
        pool.markDelinquent(m);
        calls[this.warpAndMarkDelinquent.selector]++;
    }

    function writeOff(uint256 who, bool jumpToTermEnd) external {
        address m = merchants[who % merchants.length];
        AheadPool.Advance memory a = pool.activeAdvance(m);
        if (a.status != AheadPool.Status.Active && a.status != AheadPool.Status.Delinquent) return;
        if (jumpToTermEnd && block.timestamp <= a.termEnd) vm.warp(a.termEnd + 1);
        if (block.timestamp <= a.termEnd) return;
        vm.prank(owner);
        pool.writeOff(m);
        calls[this.writeOff.selector]++;
    }

    function togglePause(uint256 seed) external {
        // Pause rarely, unpause often, so paused stretches are short but happen.
        bool paused = pool.paused();
        bool on = paused ? seed % 2 == 0 : seed % 8 == 0;
        if (on == paused) return;
        vm.prank(owner);
        if (on) pool.pause();
        else pool.unpause();
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }
}
