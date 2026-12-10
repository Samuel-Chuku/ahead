// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IAccount, PackedUserOperation} from "./interfaces/IEntryPointV07.sol";

/// @title AheadAccount
/// @notice An ERC-4337 v0.7 smart account for Ahead's operators (the pool's owner first). One root key holds full
///         control. Every other power is a **session**: a key that may call only the listed functions on one
///         contract, between two times, until the root revokes it. The watchdog agent holds such a session on the
///         pool: it can revoke the underwriting agent or pause, and nothing else.
/// @dev    A session can only act through the EntryPoint (a UserOperation it signed), only via `execute` with no
///         value, only on its own target, and never on this account itself, so it can't grant itself more.
///         The time window is returned in validationData, so the EntryPoint enforces it.
contract AheadAccount is IAccount {
    struct Session {
        address target;
        uint48 validAfter;
        uint48 validUntil;
        bool revoked;
        bytes4[] selectors;
        string label;
    }

    /// @notice The canonical ERC-4337 v0.7 EntryPoint.
    address public immutable entryPoint;
    /// @notice The key with full control.
    address public root;

    mapping(address => Session) private _sessions;
    /// @notice Every session key ever added, oldest first (revoked ones included), for listing.
    address[] public sessionKeys;

    uint256 internal constant SIG_FAILED = 1;

    event RootChanged(address indexed previousRoot, address indexed newRoot);
    event SessionAdded(
        address indexed key, address indexed target, bytes4[] selectors, uint48 validAfter, uint48 validUntil, string label
    );
    event SessionRevoked(address indexed key);
    event Executed(address indexed by, address indexed target, bytes4 selector);

    error NotAuthorized();
    error BadSession();
    error SessionExists();
    error UnknownSession();
    error CallFailed(bytes reason);

    constructor(address entryPoint_, address root_) {
        if (entryPoint_ == address(0) || root_ == address(0)) revert NotAuthorized();
        entryPoint = entryPoint_;
        root = root_;
        emit RootChanged(address(0), root_);
    }

    receive() external payable {}

    // ---------------------------------------------------------------- ERC-4337

    /// @inheritdoc IAccount
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        override
        returns (uint256 validationData)
    {
        if (msg.sender != entryPoint) revert NotAuthorized();
        validationData = _validate(userOp.callData, userOp.signature, userOpHash);
        if (missingAccountFunds > 0) {
            // The EntryPoint checks the deposit; a failed send just fails validation there.
            (bool ok,) = payable(msg.sender).call{value: missingAccountFunds}("");
            ok;
        }
    }

    /// @dev Root: any call, no time window. A session: only `execute(target, 0, data)` with one of its selectors.
    function _validate(bytes calldata callData, bytes calldata signature, bytes32 userOpHash)
        internal
        view
        returns (uint256)
    {
        (address signer, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(userOpHash), signature);
        if (err != ECDSA.RecoverError.NoError || signer == address(0)) return SIG_FAILED;
        if (signer == root) return 0;

        Session storage s = _sessions[signer];
        if (s.target == address(0) || s.revoked) return SIG_FAILED;
        if (callData.length < 4 || bytes4(callData[:4]) != this.execute.selector) return SIG_FAILED;
        (address target, uint256 value, bytes memory data) = abi.decode(callData[4:], (address, uint256, bytes));
        if (target != s.target || value != 0 || data.length < 4) return SIG_FAILED;
        bytes4 sel = bytes4(data);
        bool allowed;
        for (uint256 i; i < s.selectors.length; ++i) {
            if (s.selectors[i] == sel) {
                allowed = true;
                break;
            }
        }
        if (!allowed) return SIG_FAILED;
        // validationData: sigFailed (0) | validUntil << 160 | validAfter << 208
        return (uint256(s.validUntil) << 160) | (uint256(s.validAfter) << 208);
    }

    // ---------------------------------------------------------------- calls

    /// @notice Make one call. From the EntryPoint (after validateUserOp) or directly from the root key.
    function execute(address target, uint256 value, bytes calldata data) external {
        if (msg.sender != entryPoint && msg.sender != root) revert NotAuthorized();
        _call(target, value, data);
    }

    /// @notice Several calls in order. Root only (a session's UserOperation can never reach it).
    function executeBatch(address[] calldata targets, uint256[] calldata values, bytes[] calldata datas) external {
        if (msg.sender != entryPoint && msg.sender != root) revert NotAuthorized();
        if (targets.length != values.length || targets.length != datas.length) revert BadSession();
        for (uint256 i; i < targets.length; ++i) {
            _call(targets[i], values[i], datas[i]);
        }
    }

    function _call(address target, uint256 value, bytes calldata data) internal {
        (bool ok, bytes memory ret) = target.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
        emit Executed(msg.sender, target, data.length >= 4 ? bytes4(data[:4]) : bytes4(0));
    }

    // ---------------------------------------------------------------- sessions (root, or the account itself)

    modifier onlyRoot() {
        // From the EntryPoint only a root-signed op gets here: a session's op can only be `execute` on its own
        // target, and a session's target is never this account.
        if (msg.sender != root && msg.sender != entryPoint && msg.sender != address(this)) revert NotAuthorized();
        _;
    }

    /// @notice Give `key` the power to call `selectors` on `target` from `validAfter` until `validUntil`.
    function addSession(
        address key,
        address target,
        bytes4[] calldata selectors,
        uint48 validAfter,
        uint48 validUntil,
        string calldata label
    ) external onlyRoot {
        if (
            key == address(0) || key == root || target == address(0) || target == address(this)
                || selectors.length == 0 || validUntil <= validAfter || validUntil <= block.timestamp
        ) revert BadSession();
        if (_sessions[key].target != address(0)) revert SessionExists();
        _sessions[key] = Session(target, validAfter, validUntil, false, selectors, label);
        sessionKeys.push(key);
        emit SessionAdded(key, target, selectors, validAfter, validUntil, label);
    }

    /// @notice End a session at once.
    function revokeSession(address key) external onlyRoot {
        Session storage s = _sessions[key];
        if (s.target == address(0)) revert UnknownSession();
        s.revoked = true;
        emit SessionRevoked(key);
    }

    /// @notice Hand full control to a new root key.
    function setRoot(address newRoot) external onlyRoot {
        if (newRoot == address(0) || _sessions[newRoot].target != address(0)) revert BadSession();
        emit RootChanged(root, newRoot);
        root = newRoot;
    }

    // ---------------------------------------------------------------- views

    function getSession(address key) external view returns (Session memory) {
        return _sessions[key];
    }

    function sessionCount() external view returns (uint256) {
        return sessionKeys.length;
    }

    /// @notice ERC-1271: only the root key signs for the account.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        return err == ECDSA.RecoverError.NoError && signer == root ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
