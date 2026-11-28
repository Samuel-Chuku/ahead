// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC3009} from "./interfaces/IERC3009.sol";
import {IAheadPool} from "./interfaces/IAheadPool.sol";
import {IAheadCheckout} from "./interfaces/IAheadCheckout.sol";

/// @title AheadCheckout
/// @notice Multi-merchant tUSD8 checkout. While a merchant has an advance open, each sale is split:
///         the holdback goes to AheadPool and the rest to the merchant's payout address.
///         No owner, no admin; the pool is fixed at deploy.
contract AheadCheckout is IAheadCheckout, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;

    IAheadPool public immutable pool;
    IERC20 public immutable token;

    mapping(address merchant => address payout) public payoutOf;
    mapping(bytes32 orderKey => bool) private _paid;

    event MerchantRegistered(address indexed merchant, address indexed payout);
    event PayoutChanged(address indexed merchant, address indexed oldPayout, address indexed newPayout);
    event Paid(
        address indexed merchant,
        bytes32 indexed orderId,
        address indexed payer,
        uint256 amount,
        uint256 holdback
    );

    error ZeroAddress();
    error AlreadyRegistered();
    error NotRegistered();
    error AlreadyPaid(address merchant, bytes32 orderId);

    constructor(IAheadPool pool_) {
        if (address(pool_) == address(0)) revert ZeroAddress();
        pool = pool_;
        token = IERC20(pool_.asset());
    }

    /// @notice Registers `msg.sender` as a merchant paid out to `payout`. Once per address.
    function registerMerchant(address payout) external {
        if (payout == address(0)) revert ZeroAddress();
        if (payoutOf[msg.sender] != address(0)) revert AlreadyRegistered();
        payoutOf[msg.sender] = payout;
        emit MerchantRegistered(msg.sender, payout);
    }

    /// @notice Changes the caller's payout address. The holdback still applies, as the split happens here.
    function setPayout(address payout) external {
        if (payout == address(0)) revert ZeroAddress();
        address old = payoutOf[msg.sender];
        if (old == address(0)) revert NotRegistered();
        payoutOf[msg.sender] = payout;
        emit PayoutChanged(msg.sender, old, payout);
    }

    /// @notice Pays `merchant` for `orderId` from tokens the caller has approved to this contract.
    function pay(address merchant, bytes32 orderId, uint256 amount) external nonReentrant {
        _markPaid(merchant, orderId);
        if (amount > 0) token.safeTransferFrom(msg.sender, address(this), amount);
        _settle(merchant, orderId, msg.sender, amount);
    }

    /// @notice Pays `merchant` for `orderId` with an EIP-3009 ReceiveWithAuthorization signed by `from`.
    /// @dev The signed nonce must be `authorizationNonce(merchant, orderId, amount)`; any other route fails.
    function payWithAuthorization(
        address merchant,
        bytes32 orderId,
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        _markPaid(merchant, orderId);
        _receive(
            from, amount, validAfter, validBefore, authorizationNonce(merchant, orderId, amount), v, r, s
        );
        _settle(merchant, orderId, from, amount);
    }

    /// @notice The EIP-3009 nonce a buyer signs to pay `amount` to `merchant` for `orderId`.
    function authorizationNonce(address merchant, bytes32 orderId, uint256 amount)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(address(this), merchant, orderId, amount));
    }

    /// @notice The paid-order key for `(merchant, orderId)`.
    function orderKey(address merchant, bytes32 orderId) public pure returns (bytes32) {
        return keccak256(abi.encode(merchant, orderId));
    }

    /// @notice Whether `merchant`'s `orderId` has been paid.
    function orderPaid(address merchant, bytes32 orderId) external view returns (bool) {
        return _paid[orderKey(merchant, orderId)];
    }

    /// @notice Whether `merchant` has registered.
    function isRegistered(address merchant) external view returns (bool) {
        return payoutOf[merchant] != address(0);
    }

    /// @notice How a sale of `amount` to `merchant` would be split right now.
    function splitOf(address merchant, uint256 amount)
        public
        view
        returns (uint256 holdback, uint256 toMerchant)
    {
        uint16 h = pool.holdbackBps(merchant);
        if (h > 0) {
            holdback = Math.mulDiv(amount, h, BPS);
            uint256 owed = pool.remaining(merchant);
            if (holdback > owed) holdback = owed;
        }
        toMerchant = amount - holdback;
    }

    function _markPaid(address merchant, bytes32 orderId) private {
        if (payoutOf[merchant] == address(0)) revert NotRegistered();
        bytes32 key = orderKey(merchant, orderId);
        if (_paid[key]) revert AlreadyPaid(merchant, orderId);
        _paid[key] = true;
    }

    function _receive(
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) private {
        IERC3009(address(token))
            .receiveWithAuthorization(from, address(this), amount, validAfter, validBefore, nonce, v, r, s);
    }

    function _settle(address merchant, bytes32 orderId, address payer, uint256 amount) private {
        (uint256 holdback, uint256 toMerchant) = splitOf(merchant, amount);
        if (holdback > 0) {
            token.safeTransfer(address(pool), holdback);
            pool.recordRepayment(merchant, holdback);
        }
        if (toMerchant > 0) token.safeTransfer(payoutOf[merchant], toMerchant);
        emit Paid(merchant, orderId, payer, amount, holdback);
    }
}
