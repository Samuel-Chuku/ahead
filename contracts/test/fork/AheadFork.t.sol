// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AheadPool} from "../../src/AheadPool.sol";
import {AheadCheckout} from "../../src/AheadCheckout.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Ahead against the REAL tUSD8 on a local fork of Aevum. `deal` writes balances into the fork only.
///         Run against `make fork` (chain 440050):  make test-fork FORK_URL=http://127.0.0.1:8555
contract AheadForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    AheadPool pool;
    AheadCheckout checkout;
    address owner = makeAddr("fork-owner");
    address lender = makeAddr("fork-lender");
    address merchant = makeAddr("fork-merchant");
    address payout = makeAddr("fork-payout");
    address relayer = makeAddr("fork-relayer");
    address agent;
    uint256 agentKey;
    address buyer;
    uint256 buyerKey;

    function setUp() public {
        require(block.chainid == 440050 || block.chainid == 44005, "run with --fork-url (make fork)");
        require(address(TUSD8).code.length > 0, "tUSD8 not found: not an Aevum fork");
        (agent, agentKey) = makeAddrAndKey("fork-agent");
        (buyer, buyerKey) = makeAddrAndKey("fork-buyer");

        pool = new AheadPool(TUSD8, owner);
        checkout = new AheadCheckout(pool);
        vm.startPrank(owner);
        pool.setCheckout(checkout);
        pool.setAgent(agent);
        vm.stopPrank();
        vm.prank(merchant);
        checkout.registerMerchant(payout);

        deal(address(TUSD8), lender, 2.5e6);
        vm.startPrank(lender);
        TUSD8.approve(address(pool), 2.5e6);
        pool.deposit(2.5e6);
        vm.stopPrank();
        deal(address(TUSD8), buyer, 20e6);
    }

    function test_Fork_RealTusd8Domain() public view {
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("tUSD8"),
                keccak256("2"),
                block.chainid,
                address(TUSD8)
            )
        );
        assertEq(TUSD8.DOMAIN_SEPARATOR(), expected);
        assertEq(IERC20Decimals(address(TUSD8)).decimals(), 6);
    }

    function test_Fork_AcceptOffer() public {
        _accept(1e6);
        assertEq(TUSD8.balanceOf(payout), 1e6);
        assertEq(pool.idleCash(), 1.5e6);
        assertEq(pool.outstandingPrincipal(), 1e6);
        assertEq(TUSD8.balanceOf(address(pool)), 1.5e6);
    }

    function test_Fork_GaslessPayWithSplit() public {
        _accept(1e6); // 10% holdback
        bytes32 orderId = keccak256("fork-order");
        bytes32 nonce = checkout.authorizationNonce(merchant, orderId, 80_000);
        _payAuth(orderId, 80_000);
        assertEq(TUSD8.balanceOf(payout), 1e6 + 72_000);
        assertEq(TUSD8.balanceOf(address(pool)), 1.5e6 + 8_000);
        assertEq(TUSD8.balanceOf(address(checkout)), 0);
        assertEq(pool.activeAdvance(merchant).repaid, 8_000);
        assertTrue(TUSD8.authorizationState(buyer, nonce));
        assertTrue(checkout.orderPaid(merchant, orderId));
    }

    function test_Fork_RepayToClose() public {
        _accept(1e6); // owed 1_060_000
        for (uint256 i = 0; i < 10; i++) {
            _payAuth(keccak256(abi.encode("sale", i)), 1e6); // 100_000 back each
        }
        _payAuth(keccak256("closing"), 1e6); // 60_000 left, holdback capped
        AheadPool.Advance memory a = pool.activeAdvance(merchant);
        assertEq(a.repaid, a.owed);
        assertEq(uint8(a.status), uint8(AheadPool.Status.Repaid));
        assertEq(pool.outstandingPrincipal(), 0);
        assertEq(pool.idleCash(), 2.56e6);
        assertEq(TUSD8.balanceOf(address(pool)), 2.56e6);
        assertEq(pool.holdbackBps(merchant), 0);

        vm.prank(lender);
        assertEq(pool.withdraw(2.5e6), 2.56e6, "lender realises the fee");
    }

    function _accept(uint256 principal) internal {
        AheadPool.Offer memory o = AheadPool.Offer({
            merchant: merchant,
            principal: principal,
            feeBps: 600,
            holdbackBps: 1000,
            termDays: 30,
            nonce: uint256(keccak256(abi.encode(merchant, uint256(1)))),
            expiresAt: uint64(block.timestamp + 1 hours)
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(agentKey, pool.hashOffer(o));
        vm.prank(merchant);
        pool.acceptOffer(o, abi.encodePacked(r, s, v));
    }

    function _payAuth(bytes32 orderId, uint256 amount) internal {
        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(checkout),
            value: amount,
            validAfter: 0,
            validBefore: deadline,
            nonce: checkout.authorizationNonce(merchant, orderId, amount)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, TUSD8.DOMAIN_SEPARATOR(), a);
        vm.prank(relayer);
        checkout.payWithAuthorization(merchant, orderId, buyer, amount, 0, deadline, v, r, s);
    }
}

interface IERC20Decimals {
    function decimals() external view returns (uint8);
}
