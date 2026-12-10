// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AheadPool} from "../src/AheadPool.sol";
import {AheadCheckout} from "../src/AheadCheckout.sol";
import {HookToken, ITokenReceiver} from "./utils/HookToken.sol";

/// Re-enters `pool.withdraw` when it receives tokens.
contract WithdrawAttacker is ITokenReceiver {
    AheadPool internal pool;
    uint256 internal reenterShares;

    constructor(AheadPool pool_) {
        pool = pool_;
    }

    function depositAll(HookToken token, uint256 amount) external {
        token.approve(address(pool), amount);
        pool.deposit(amount);
    }

    function attack(uint256 shares, uint256 again) external {
        reenterShares = again;
        pool.withdraw(shares);
    }

    function onTokenReceived(address, uint256) external {
        if (reenterShares > 0) {
            uint256 s = reenterShares;
            reenterShares = 0;
            pool.withdraw(s);
        }
    }
}

/// A merchant payout address that re-enters the checkout (or the pool) when paid.
contract PayoutAttacker is ITokenReceiver {
    AheadCheckout internal checkout;
    AheadPool internal pool;
    address internal merchant;
    address internal buyer;
    uint8 public mode; // 1 = payWithAuthorization, 2 = pay, 3 = pool.withdraw

    constructor(AheadCheckout checkout_, AheadPool pool_) {
        checkout = checkout_;
        pool = pool_;
    }

    function arm(uint8 mode_, address merchant_, address buyer_) external {
        mode = mode_;
        merchant = merchant_;
        buyer = buyer_;
    }

    function onTokenReceived(address, uint256) external {
        uint8 m = mode;
        if (m == 0) return;
        mode = 0;
        if (m == 1) {
            checkout.payWithAuthorization(
                merchant, keccak256("reenter"), buyer, 1e6, 0, type(uint256).max, 0, 0, 0
            );
        } else if (m == 2) {
            checkout.pay(merchant, keccak256("reenter"), 0);
        } else {
            pool.withdraw(1);
        }
    }
}

/// Makes any one call back into the pool when it receives tokens, passing the revert through.
contract AnyCallAttacker is ITokenReceiver {
    address internal target;
    bytes internal data;

    function run(address target_, bytes calldata call_) public {
        (bool ok, bytes memory ret) = target_.call(call_);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function arm(address target_, bytes calldata data_) external {
        target = target_;
        data = data_;
    }

    function onTokenReceived(address, uint256) external {
        if (target != address(0)) this.run(target, data);
    }
}

/// Safety rule covered: a malicious token or receiver hook cannot re-enter withdraw or payWithAuthorization.
contract ReentrancyTest is Test {
    HookToken internal token;
    AheadPool internal pool;
    AheadCheckout internal checkout;
    address internal owner = makeAddr("owner");
    address internal merchant = makeAddr("merchant");
    address internal buyer = makeAddr("buyer");
    address internal agent;
    uint256 internal agentKey;

    function setUp() public {
        (agent, agentKey) = makeAddrAndKey("agent");
        token = new HookToken();
        pool = new AheadPool(IERC20(address(token)), owner);
        checkout = new AheadCheckout(pool);
        vm.startPrank(owner);
        pool.setCheckout(checkout);
        pool.setAgent(agent);
        vm.stopPrank();
        token.mint(buyer, 100e6);
    }

    function test_Reentrancy_WithdrawCannotBeReentered() public {
        WithdrawAttacker a = new WithdrawAttacker(pool);
        token.mint(address(a), 2e6);
        a.depositAll(token, 2e6);
        token.setHooked(address(a), true);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        a.attack(1e6, 1e6);
        assertEq(pool.sharesOf(address(a)), 2e6);
        assertEq(token.balanceOf(address(pool)), 2e6);
    }

    function test_Reentrancy_PayWithAuthorizationCannotBeReentered() public {
        PayoutAttacker p = new PayoutAttacker(checkout, pool);
        vm.prank(merchant);
        checkout.registerMerchant(address(p));
        token.setHooked(address(p), true);
        p.arm(1, merchant, buyer);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        checkout.payWithAuthorization(merchant, keccak256("o1"), buyer, 1e6, 0, type(uint256).max, 0, 0, 0);
        assertFalse(checkout.orderPaid(merchant, keccak256("reenter")));
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function test_Reentrancy_PayCannotBeReenteredFromPayoutHook() public {
        PayoutAttacker p = new PayoutAttacker(checkout, pool);
        vm.prank(merchant);
        checkout.registerMerchant(address(p));
        token.setHooked(address(p), true);
        p.arm(2, merchant, buyer);

        vm.startPrank(buyer);
        token.approve(address(checkout), 1e6);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        checkout.pay(merchant, keccak256("o1"), 1e6);
        vm.stopPrank();
    }

    function test_Reentrancy_AcceptOfferPayoutCannotReenterWithdraw() public {
        WithdrawAttacker lender = new WithdrawAttacker(pool);
        token.mint(address(lender), 5e6);
        lender.depositAll(token, 5e6);

        PayoutAttacker p = new PayoutAttacker(checkout, pool);
        vm.prank(merchant);
        checkout.registerMerchant(address(p));
        token.setHooked(address(p), true);
        p.arm(3, merchant, buyer);

        AheadPool.Offer memory o = AheadPool.Offer({
            merchant: merchant,
            principal: 1e6,
            feeBps: 600,
            holdbackBps: 1000,
            termDays: 30,
            nonce: 1,
            expiresAt: uint64(block.timestamp + 1 hours)
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, pool.hashOffer(o));
        vm.prank(merchant);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        pool.acceptOffer(o, abi.encodePacked(r, s, v));
    }

    /// A lender's withdrawal calls back into `data` on a pool the same attacker owns.
    function _reenterFromWithdraw(bytes memory data) internal {
        AnyCallAttacker a = new AnyCallAttacker();
        AheadPool p = new AheadPool(IERC20(address(token)), address(a));
        token.mint(address(a), 2e6);
        a.run(address(token), abi.encodeCall(token.approve, (address(p), type(uint256).max)));
        a.run(address(p), abi.encodeCall(p.deposit, (1e6)));
        token.setHooked(address(a), true);
        a.arm(address(p), data);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        a.run(address(p), abi.encodeCall(p.withdraw, (1e6)));
        assertEq(p.sharesOf(address(a)), 1e6);
    }

    function test_Reentrancy_DepositCannotBeEnteredFromWithdraw() public {
        _reenterFromWithdraw(abi.encodeCall(AheadPool.deposit, (1e6)));
    }

    function test_Reentrancy_PrepayCannotBeEnteredFromWithdraw() public {
        _reenterFromWithdraw(abi.encodeCall(AheadPool.prepay, (1)));
    }

    function test_Reentrancy_SweepCannotBeEnteredFromWithdraw() public {
        _reenterFromWithdraw(abi.encodeCall(AheadPool.sweepExcess, (owner)));
    }
}
