// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AheadPool} from "../../src/AheadPool.sol";
import {AheadCheckout} from "../../src/AheadCheckout.sol";
import {MockUSD8} from "../../src/mocks/MockUSD8.sol";
import {AheadHandler} from "./AheadHandler.sol";

/// Safety rule covered: funds conservation, across random sequences of every state-changing action.
contract AheadInvariantTest is Test {
    MockUSD8 internal token;
    AheadPool internal pool;
    AheadCheckout internal checkout;
    AheadHandler internal handler;

    function setUp() public {
        vm.chainId(44005);
        vm.warp(1_800_000_000);
        address owner = makeAddr("inv-owner");
        (address agent, uint256 agentKey) = makeAddrAndKey("inv-agent");
        token = new MockUSD8();
        pool = new AheadPool(IERC20(address(token)), owner);
        checkout = new AheadCheckout(pool);
        vm.startPrank(owner);
        pool.setCheckout(checkout);
        pool.setAgent(agent);
        vm.stopPrank();

        handler = new AheadHandler(token, pool, checkout, owner, agentKey);
        targetContract(address(handler));
    }

    function invariant_FundsConservation_BalanceCoversIdleCash() public view {
        uint256 bal = token.balanceOf(address(pool));
        assertGe(bal, pool.idleCash(), "balance >= idleCash");
        assertEq(bal, pool.idleCash() + handler.ghostDonated(), "balance == idleCash + donations");
    }

    function invariant_FundsConservation_TotalAssetsIsIdlePlusOutstanding() public view {
        assertEq(pool.totalAssets(), pool.idleCash() + pool.outstandingPrincipal());
    }

    function invariant_FundsConservation_OutstandingMatchesOpenAdvances() public view {
        uint256 sum;
        for (uint256 i = 0; i < handler.merchantCount(); i++) {
            AheadPool.Advance memory a = pool.activeAdvance(handler.merchants(i));
            if (a.status == AheadPool.Status.Active || a.status == AheadPool.Status.Delinquent) {
                sum += a.principal - a.principalRepaid;
            }
        }
        assertEq(pool.outstandingPrincipal(), sum);
    }

    function invariant_FundsConservation_CheckoutHoldsNothing() public view {
        assertEq(token.balanceOf(address(checkout)), 0);
    }

    function invariant_FundsConservation_SharesSumToTotal() public view {
        uint256 sum;
        for (uint256 i = 0; i < handler.lenderCount(); i++) {
            sum += pool.sharesOf(handler.lenders(i));
        }
        assertEq(pool.totalShares(), sum);
    }

    function invariant_FundsConservation_RepaidNeverExceedsOwed() public view {
        for (uint256 i = 0; i < handler.merchantCount(); i++) {
            AheadPool.Advance memory a = pool.activeAdvance(handler.merchants(i));
            assertLe(a.repaid, a.owed);
            assertLe(a.principalRepaid, a.principal);
            if (a.status == AheadPool.Status.Repaid) assertEq(a.repaid, a.owed);
        }
    }
}
