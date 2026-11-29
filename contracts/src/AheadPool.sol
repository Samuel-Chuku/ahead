// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IAheadPool} from "./interfaces/IAheadPool.sol";
import {IAheadCheckout} from "./interfaces/IAheadCheckout.sol";

/// @title AheadPool
/// @notice Lender vault and merchant advances. Lenders deposit tUSD8 for shares; merchants accept
///         agent-signed offers within on-chain limits and repay through the checkout's holdback.
contract AheadPool is IAheadPool, EIP712, Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Active,
        Repaid,
        Delinquent,
        WrittenOff
    }

    struct Offer {
        address merchant;
        uint256 principal;
        uint16 feeBps;
        uint16 holdbackBps;
        uint32 termDays;
        uint256 nonce;
        uint64 expiresAt;
    }

    struct Advance {
        uint256 id;
        uint256 principal;
        uint256 fee;
        uint256 owed;
        uint256 repaid;
        uint256 principalRepaid;
        uint16 holdbackBps;
        uint64 startedAt;
        uint64 termEnd;
        Status status;
    }

    struct Limits {
        uint256 maxPerMerchant;
        uint256 maxExposure;
        uint256 dailyCap;
        uint16 minFeeBps;
        uint16 maxFeeBps;
        uint16 minHoldbackBps;
        uint16 maxHoldbackBps;
        uint32 minTermDays;
        uint32 maxTermDays;
        uint64 agentTtl;
    }

    bytes32 public constant OFFER_TYPEHASH = keccak256(
        "Offer(address merchant,uint256 principal,uint16 feeBps,uint16 holdbackBps,uint32 termDays,uint256 nonce,uint64 expiresAt)"
    );
    uint256 public constant MAX_OFFER_TTL = 1 hours;
    uint256 public constant DELINQUENCY_GRACE = 7 days;
    uint256 internal constant BPS = 10_000;

    IERC20 private immutable _asset;
    IAheadCheckout public checkout;

    address public agent;
    uint64 public agentExpiry;
    bool public agentRevoked;
    Limits private _limits;

    uint256 public idleCash;
    uint256 public outstandingPrincipal;
    uint256 public totalShares;
    uint256 public advanceCount;

    mapping(address lender => uint256) public sharesOf;
    mapping(address merchant => Advance) private _advances;
    mapping(uint256 nonce => bool) public usedNonce;
    mapping(uint256 day => uint256) public dailyOriginated;

    event Deposit(address indexed lender, uint256 assets, uint256 shares);
    event Withdraw(address indexed lender, uint256 shares, uint256 assets);
    event OfferAccepted(
        uint256 indexed advanceId,
        address indexed merchant,
        uint256 principal,
        uint256 fee,
        uint16 holdbackBps,
        uint64 termEnd,
        bytes32 offerHash
    );
    event Repaid(uint256 indexed advanceId, uint256 amount, uint256 remaining);
    event AdvanceClosed(uint256 indexed advanceId, address indexed merchant);
    event Delinquent(uint256 indexed advanceId, address indexed merchant);
    event WrittenOff(uint256 indexed advanceId, address indexed merchant, uint256 principalLost);
    event AgentSet(address indexed agent, uint64 expiry);
    event AgentRevoked(address indexed agent);
    event LimitsSet(Limits limits);
    event CheckoutSet(address indexed checkout);
    event ExcessSwept(address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error ZeroShares();
    error NoAssetsBackingShares();
    error InsufficientShares();
    error InsufficientLiquidity();
    error CheckoutAlreadySet();
    error NotCheckout();
    error InvalidLimits();
    error NotMerchant();
    error NotRegistered();
    error AdvanceExists();
    error MerchantWrittenOff();
    error WrongSigner();
    error AgentIsRevoked();
    error AgentExpired();
    error OfferExpired();
    error OfferTtlTooLong();
    error NonceUsed();
    error ZeroPrincipal();
    error OverPerMerchant();
    error OverExposure();
    error OverDailyCap();
    error FeeOutOfBounds();
    error HoldbackOutOfBounds();
    error TermOutOfBounds();
    error NoOpenBalance();
    error OverRepayment();
    error NotActive();
    error TooEarly();
    error NotBehindPace();
    error CannotWriteOff();

    modifier onlyCheckout() {
        if (msg.sender != address(checkout)) revert NotCheckout();
        _;
    }

    constructor(IERC20 asset_, address initialOwner) EIP712("Ahead", "1") Ownable(initialOwner) {
        if (address(asset_) == address(0)) revert ZeroAddress();
        _asset = asset_;
        _setLimits(
            Limits({
                maxPerMerchant: 1_500_000,
                maxExposure: 2_500_000,
                dailyCap: 2_000_000,
                minFeeBps: 300,
                maxFeeBps: 1200,
                minHoldbackBps: 500,
                maxHoldbackBps: 2500,
                minTermDays: 7,
                maxTermDays: 90,
                agentTtl: 14 days
            })
        );
    }

    // ---------------------------------------------------------------- lenders

    /// @notice Deposits `assets` tUSD8 and mints pool shares at the current share price.
    function deposit(uint256 assets) external whenNotPaused nonReentrant returns (uint256 shares) {
        if (assets == 0) revert ZeroAmount();
        uint256 supply = totalShares;
        if (supply == 0) {
            shares = assets;
        } else {
            uint256 total = totalAssets();
            if (total == 0) revert NoAssetsBackingShares();
            shares = Math.mulDiv(assets, supply, total);
        }
        if (shares == 0) revert ZeroShares();
        sharesOf[msg.sender] += shares;
        totalShares = supply + shares;
        idleCash += assets;
        emit Deposit(msg.sender, assets, shares);
        _asset.safeTransferFrom(msg.sender, address(this), assets);
    }

    /// @notice Burns `shares` and pays their value from idle cash. Never paused; reverts if cash is lent out.
    function withdraw(uint256 shares) external nonReentrant returns (uint256 assets) {
        if (shares == 0) revert ZeroShares();
        if (shares > sharesOf[msg.sender]) revert InsufficientShares();
        assets = Math.mulDiv(shares, totalAssets(), totalShares);
        if (assets > idleCash) revert InsufficientLiquidity();
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        idleCash -= assets;
        emit Withdraw(msg.sender, shares, assets);
        _asset.safeTransfer(msg.sender, assets);
    }

    // -------------------------------------------------------------- merchants

    /// @notice Accepts an agent-signed offer and pays the principal to the caller's payout address.
    /// @dev Checks run in a fixed order, each with its own error: pause, caller and advance status,
    ///      agent, offer expiry, nonce, principal limits, fee/holdback/term bounds, liquidity.
    function acceptOffer(Offer calldata offer, bytes calldata sig) external whenNotPaused nonReentrant {
        bytes32 offerHash = _checkOffer(offer, sig);
        uint256 principal = offer.principal;
        uint256 fee = Math.mulDiv(principal, offer.feeBps, BPS);
        uint64 termEnd = uint64(block.timestamp + uint256(offer.termDays) * 1 days);
        uint256 id = ++advanceCount;

        _advances[msg.sender] = Advance({
            id: id,
            principal: principal,
            fee: fee,
            owed: principal + fee,
            repaid: 0,
            principalRepaid: 0,
            holdbackBps: offer.holdbackBps,
            startedAt: uint64(block.timestamp),
            termEnd: termEnd,
            status: Status.Active
        });
        outstandingPrincipal += principal;
        idleCash -= principal;
        dailyOriginated[block.timestamp / 1 days] += principal;

        emit OfferAccepted(id, msg.sender, principal, fee, offer.holdbackBps, termEnd, offerHash);
        _asset.safeTransfer(checkout.payoutOf(msg.sender), principal);
    }

    /// @notice Repays up to the caller's remaining balance from the caller's wallet (needs approval).
    function prepay(uint256 amount) external nonReentrant {
        _repay(msg.sender, amount);
        _asset.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Records a holdback the checkout has already transferred in. Checkout only.
    function recordRepayment(address merchant, uint256 amount) external onlyCheckout {
        _repay(merchant, amount);
    }

    /// @notice Flags `merchant` as Delinquent once 7 days in and repaying under half the expected pace.
    function markDelinquent(address merchant) external {
        Advance storage a = _advances[merchant];
        if (a.status != Status.Active) revert NotActive();
        uint256 elapsed = block.timestamp - a.startedAt;
        if (elapsed <= DELINQUENCY_GRACE) revert TooEarly();
        uint256 term = a.termEnd - a.startedAt;
        // repaid < owed * elapsed / term * 50%, without rounding
        if (a.repaid * 2 * term >= a.owed * elapsed) revert NotBehindPace();
        a.status = Status.Delinquent;
        emit Delinquent(a.id, merchant);
    }

    // ------------------------------------------------------------------ owner

    /// @notice Sets the checkout allowed to record repayments. Callable once.
    function setCheckout(IAheadCheckout checkout_) external onlyOwner {
        if (address(checkout) != address(0)) revert CheckoutAlreadySet();
        if (address(checkout_) == address(0)) revert ZeroAddress();
        checkout = checkout_;
        emit CheckoutSet(address(checkout_));
    }

    /// @notice Sets the offer-signing agent; it stays valid for `agentTtl` from now.
    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        uint64 expiry = uint64(block.timestamp + _limits.agentTtl);
        agent = agent_;
        agentExpiry = expiry;
        agentRevoked = false;
        emit AgentSet(agent_, expiry);
    }

    /// @notice Revokes the agent at once; no offer it signed can be accepted afterwards.
    function revokeAgent() external onlyOwner {
        agentRevoked = true;
        emit AgentRevoked(agent);
    }

    /// @notice Replaces the agent's limits.
    function setLimits(Limits calldata limits_) external onlyOwner {
        _setLimits(limits_);
    }

    /// @notice Stops acceptOffer and deposit. Repayments, prepay and withdraw keep working.
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Resumes acceptOffer and deposit.
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Writes off `merchant`'s unpaid principal after its term ends. Holdback keeps running as recovery.
    function writeOff(address merchant) external onlyOwner {
        Advance storage a = _advances[merchant];
        if (a.status != Status.Active && a.status != Status.Delinquent) revert CannotWriteOff();
        if (block.timestamp <= a.termEnd) revert TooEarly();
        uint256 lost = a.principal - a.principalRepaid;
        outstandingPrincipal -= lost;
        a.status = Status.WrittenOff;
        emit WrittenOff(a.id, merchant, lost);
    }

    /// @notice Sends tokens sent to the pool outside accounting (balance minus idleCash) to `to`.
    function sweepExcess(address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 excess = _asset.balanceOf(address(this)) - idleCash;
        emit ExcessSwept(to, excess);
        if (excess > 0) _asset.safeTransfer(to, excess);
    }

    // ------------------------------------------------------------------ views

    /// @notice The stablecoin the pool lends and is repaid in.
    function asset() external view returns (address) {
        return address(_asset);
    }

    /// @notice Idle cash plus principal lent out. Fee income counts only once received.
    function totalAssets() public view returns (uint256) {
        return idleCash + outstandingPrincipal;
    }

    /// @notice `merchant`'s latest advance (status None if it never had one).
    function activeAdvance(address merchant) external view returns (Advance memory) {
        return _advances[merchant];
    }

    /// @notice Holdback in bps for `merchant`; non-zero while Active, Delinquent or WrittenOff with a balance owed.
    function holdbackBps(address merchant) external view returns (uint16) {
        Advance storage a = _advances[merchant];
        return _isOpen(a) ? a.holdbackBps : 0;
    }

    /// @notice What `merchant` still owes on its advance.
    function remaining(address merchant) external view returns (uint256) {
        Advance storage a = _advances[merchant];
        return _isOpen(a) ? a.owed - a.repaid : 0;
    }

    /// @notice The current limits on what the agent can sign.
    function limits() external view returns (Limits memory) {
        return _limits;
    }

    /// @notice EIP-712 digest of `offer` under this pool's domain; the agent signs this.
    function hashOffer(Offer calldata offer) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    OFFER_TYPEHASH,
                    offer.merchant,
                    offer.principal,
                    offer.feeBps,
                    offer.holdbackBps,
                    offer.termDays,
                    offer.nonce,
                    offer.expiresAt
                )
            )
        );
    }

    // --------------------------------------------------------------- internal

    function _checkOffer(Offer calldata offer, bytes calldata sig) private returns (bytes32 offerHash) {
        // 1. Not paused: `whenNotPaused` on acceptOffer.
        // 2. Caller, registration, no open advance.
        if (msg.sender != offer.merchant) revert NotMerchant();
        if (address(checkout) == address(0) || !checkout.isRegistered(msg.sender)) revert NotRegistered();
        Status s = _advances[msg.sender].status;
        if (s == Status.Active || s == Status.Delinquent) revert AdvanceExists();
        if (s == Status.WrittenOff) revert MerchantWrittenOff();
        // 3. Agent.
        offerHash = hashOffer(offer);
        if (ECDSA.recover(offerHash, sig) != agent) revert WrongSigner();
        if (agentRevoked) revert AgentIsRevoked();
        if (block.timestamp >= agentExpiry) revert AgentExpired();
        // 4. Offer lifetime.
        if (offer.expiresAt <= block.timestamp) revert OfferExpired();
        if (offer.expiresAt - block.timestamp > MAX_OFFER_TTL) revert OfferTtlTooLong();
        // 5. Nonce.
        if (usedNonce[offer.nonce]) revert NonceUsed();
        usedNonce[offer.nonce] = true;
        // 6-9. Limits.
        Limits memory l = _limits;
        uint256 principal = offer.principal;
        if (principal == 0) revert ZeroPrincipal();
        if (principal > l.maxPerMerchant) revert OverPerMerchant();
        if (outstandingPrincipal + principal > l.maxExposure) revert OverExposure();
        if (dailyOriginated[block.timestamp / 1 days] + principal > l.dailyCap) revert OverDailyCap();
        if (offer.feeBps < l.minFeeBps || offer.feeBps > l.maxFeeBps) revert FeeOutOfBounds();
        if (offer.holdbackBps < l.minHoldbackBps || offer.holdbackBps > l.maxHoldbackBps) {
            revert HoldbackOutOfBounds();
        }
        if (offer.termDays < l.minTermDays || offer.termDays > l.maxTermDays) revert TermOutOfBounds();
        // 10. Liquidity.
        if (principal > idleCash) revert InsufficientLiquidity();
    }

    function _repay(address merchant, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        Advance storage a = _advances[merchant];
        if (!_isOpen(a)) revert NoOpenBalance();
        uint256 owedNow = a.owed - a.repaid;
        if (amount > owedNow) revert OverRepayment();

        bool closes = amount == owedNow;
        uint256 principalPart =
            closes ? a.principal - a.principalRepaid : Math.mulDiv(amount, a.principal, a.owed);
        a.repaid += amount;
        a.principalRepaid += principalPart;
        // On a WrittenOff advance the principal already left outstandingPrincipal, so all of it is recovery.
        if (a.status != Status.WrittenOff) outstandingPrincipal -= principalPart;
        idleCash += amount;
        emit Repaid(a.id, amount, owedNow - amount);

        if (closes) {
            if (a.status != Status.WrittenOff) a.status = Status.Repaid;
            emit AdvanceClosed(a.id, merchant);
        }
    }

    function _isOpen(Advance storage a) private view returns (bool) {
        Status s = a.status;
        return (s == Status.Active || s == Status.Delinquent || s == Status.WrittenOff) && a.repaid < a.owed;
    }

    function _setLimits(Limits memory l) private {
        if (
            l.minFeeBps > l.maxFeeBps || l.maxFeeBps > BPS || l.minHoldbackBps > l.maxHoldbackBps
                || l.maxHoldbackBps > BPS || l.minTermDays > l.maxTermDays
        ) revert InvalidLimits();
        _limits = l;
        emit LimitsSet(l);
    }
}
