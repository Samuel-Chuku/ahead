// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What AheadPool needs from AheadCheckout.
interface IAheadCheckout {
    /// @notice Whether `merchant` has registered a payout address.
    function isRegistered(address merchant) external view returns (bool);

    /// @notice Where `merchant`'s sales and advances are paid; zero if not registered.
    function payoutOf(address merchant) external view returns (address);
}
