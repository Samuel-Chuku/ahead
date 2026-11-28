// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AheadPool} from "../../src/AheadPool.sol";
import {AheadCheckout} from "../../src/AheadCheckout.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";
import {Signing} from "../Signing.sol";

/// @dev Shared setup: MockUSD8, pool, checkout, an agent, one registered merchant and a 5 tUSD8 lender.
abstract contract AheadBase is Test {
    uint256 internal constant AEVUM_CHAIN = 44005;
    uint256 internal constant FORK_CHAIN = 440050;
    uint256 internal constant START = 1_800_000_000;

    MockUSD8 internal token;
    AheadPool internal pool;
    AheadCheckout internal checkout;

    address internal owner = makeAddr("owner");
    address internal lender = makeAddr("lender");
    address internal merchant = makeAddr("merchant");
    address internal payout = makeAddr("payout");
    address internal relayer = makeAddr("relayer");
    address internal agent;
    uint256 internal agentKey;
    address internal buyer;
    uint256 internal buyerKey;

    uint256 private _offerSeq;
    uint256 private _orderSeq;

    function setUp() public virtual {
        vm.chainId(AEVUM_CHAIN);
        vm.warp(START);
        (agent, agentKey) = makeAddrAndKey("agent");
        (buyer, buyerKey) = makeAddrAndKey("buyer");

        token = new MockUSD8();
        pool = new AheadPool(IERC20(address(token)), owner);
        checkout = new AheadCheckout(pool);
        vm.startPrank(owner);
        pool.setCheckout(checkout);
        pool.setAgent(agent);
        vm.stopPrank();

        _register(merchant, payout);
        token.mint(buyer, 1_000_000e6);
        _deposit(lender, 5e6);
    }

    // ------------------------------------------------------------ helpers

    function _register(address m, address p) internal {
        vm.prank(m);
        checkout.registerMerchant(p);
    }

    function _deposit(address who, uint256 amount) internal returns (uint256 shares) {
        token.mint(who, amount);
        vm.startPrank(who);
        token.approve(address(pool), amount);
        shares = pool.deposit(amount);
        vm.stopPrank();
    }

    /// Default offer: valid under the rev-2 limits. 1 tUSD8 at 6% fee, 10% holdback, 30 days.
    function _offer(address m, uint256 principal) internal returns (AheadPool.Offer memory) {
        return AheadPool.Offer({
            merchant: m,
            principal: principal,
            feeBps: 600,
            holdbackBps: 1000,
            termDays: 30,
            nonce: uint256(keccak256(abi.encode(m, ++_offerSeq))),
            expiresAt: uint64(block.timestamp + 1 hours)
        });
    }

    function _sign(AheadPool.Offer memory o) internal view returns (bytes memory) {
        return _signWith(agentKey, o);
    }

    function _signWith(uint256 key, AheadPool.Offer memory o) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, pool.hashOffer(o));
        return abi.encodePacked(r, s, v);
    }

    function _accept(AheadPool.Offer memory o) internal {
        bytes memory sig = _sign(o);
        vm.prank(o.merchant);
        pool.acceptOffer(o, sig);
    }

    function _acceptDefault(address m, uint256 principal) internal returns (AheadPool.Offer memory o) {
        o = _offer(m, principal);
        _accept(o);
    }

    function _nextOrder() internal returns (bytes32) {
        return keccak256(abi.encode("order", ++_orderSeq));
    }

    /// Buyer signs EIP-3009, relayer submits.
    function _payAuth(address m, bytes32 orderId, uint256 amount) internal {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) =
            _signAuth(buyerKey, buyer, checkout.authorizationNonce(m, orderId, amount), amount, deadline);
        vm.prank(relayer);
        checkout.payWithAuthorization(m, orderId, buyer, amount, 0, deadline, v, r, s);
    }

    function _signAuth(uint256 key, address from, bytes32 nonce, uint256 amount, uint256 deadline)
        internal
        view
        returns (uint8, bytes32, bytes32)
    {
        Signing.Auth memory a = Signing.Auth({
            from: from,
            to: address(checkout),
            value: amount,
            validAfter: 0,
            validBefore: deadline,
            nonce: nonce
        });
        return Signing.signReceive(vm, key, token.DOMAIN_SEPARATOR(), a);
    }

    function _sell(address m, uint256 amount) internal {
        _payAuth(m, _nextOrder(), amount);
    }

    function _wideLimits() internal pure returns (AheadPool.Limits memory) {
        return AheadPool.Limits({
            maxPerMerchant: type(uint128).max,
            maxExposure: type(uint128).max,
            dailyCap: type(uint128).max,
            minFeeBps: 0,
            maxFeeBps: 10_000,
            minHoldbackBps: 0,
            maxHoldbackBps: 10_000,
            minTermDays: 1,
            maxTermDays: 3650,
            agentTtl: 14 days
        });
    }

    function _status(address m) internal view returns (AheadPool.Status) {
        return pool.activeAdvance(m).status;
    }
}
