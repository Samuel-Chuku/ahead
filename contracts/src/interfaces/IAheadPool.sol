// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What AheadCheckout needs from AheadPool.
interface IAheadPool {
    /// @notice The stablecoin the pool lends and is repaid in.
    function asset() external view returns (address);

    /// @notice Share of each sale held back for `merchant`, in bps; 0 when nothing is owed.
    function holdbackBps(address merchant) external view returns (uint16);

    /// @notice Amount `merchant` still owes on its current advance; 0 when nothing is owed.
    function remaining(address merchant) external view returns (uint256);

    /// @notice Records a holdback the checkout has already transferred to the pool. Checkout only.
    function recordRepayment(address merchant, uint256 amount) external;
}
