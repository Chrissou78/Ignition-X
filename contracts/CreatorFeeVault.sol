// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IFeeLocker {
    function collectAndDistribute(uint256 positionId) external;
}

/// @title CreatorFeeVault
/// @notice The alternative to a StakingPool as a launch's LP-fee destination:
///         the creator receives the share stakers would have received, and
///         claims it manually.
///
/// WHY THIS SHAPE. FeeLocker is not upgradeable and custodies the LP NFTs, so
/// changing how it distributes was never an option. It does not need changing:
/// collectAndDistribute approves `pos.stakingPool` and calls
/// `notifyReward(weth, token)` on it. That is an interface, not a type. Any
/// contract implementing it can occupy the slot, and FeeLocker already has an
/// owner-only setStakingPool to repoint an existing position at one.
///
/// So this implements exactly that one function and nothing else of
/// StakingPool's surface.
///
/// WHAT THE CREATOR ACTUALLY GETS. The staking share, not the fees. FeeLocker's
/// splits are untouched and run first: 50% of the token side is burned, 50% of
/// the WETH side goes to the platform. This vault receives the remainder — what
/// notifyReward would have handed a StakingPool — and takes CLAIM_FEE_BPS of
/// that at claim time. Say so plainly wherever this is offered; "creator fees"
/// invites the reading that it is 100% of LP fees, and it is not.
///
/// CUSTODY, NOT FORWARDING. notifyReward banks the tokens here rather than
/// pushing them onward. Forwarding would make every fee collection a transfer
/// to the creator, including collections triggered by a keeper or by a stranger
/// calling the permissionless collectAndDistribute — the creator would be paid
/// on someone else's schedule and pay no claim fee. Accruing and letting them
/// claim keeps the platform's 5% at a point the platform can actually observe.
contract CreatorFeeVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    IERC20 public immutable weth;
    address public immutable pool;

    address public feeLocker;
    uint256 public feeLockerPositionId;
    bool private _initialized;

    /// The wallet entitled to claim. Set at launch to the launching address.
    address public creator;

    /// Platform's cut of a claim, in basis points. Capped so an owner cannot
    /// quietly turn this into a 100% skim on funds a creator has already
    /// earned but not yet withdrawn.
    uint16 public claimFeeBps = 500; // 5%
    uint16 public constant MAX_CLAIM_FEE_BPS = 1000; // 10%
    uint16 private constant BPS_DENOMINATOR = 10000;

    address public platformRecipient;

    /// Banked and claimable.
    uint256 public wethAccrued;
    uint256 public tokenAccrued;

    /// Lifetime totals, for the UI and for anyone auditing what this took.
    uint256 public wethClaimedLifetime;
    uint256 public tokenClaimedLifetime;
    uint256 public wethFeesLifetime;
    uint256 public tokenFeesLifetime;
    uint256 public claimCount;

    event Initialized(address indexed feeLocker, uint256 indexed positionId);
    event FeesAccrued(uint256 wethAmount, uint256 tokenAmount);
    event FeesClaimed(
        address indexed creator,
        uint256 wethToCreator,
        uint256 tokenToCreator,
        uint256 wethFee,
        uint256 tokenFee
    );
    event CreatorChanged(address indexed oldCreator, address indexed newCreator);
    event ClaimFeeChanged(uint16 oldBps, uint16 newBps);
    event PlatformRecipientChanged(address oldRecipient, address newRecipient);

    error NotFeeLocker();
    error NotCreator();
    error AlreadyInitialized();
    error ZeroAddress();
    error NothingToClaim();
    error ClaimFeeTooHigh();

    constructor(
        address _token,
        address _weth,
        address _pool,
        address _creator,
        address _platformRecipient,
        address _owner
    ) Ownable(_owner) {
        if (
            _token == address(0) ||
            _weth == address(0) ||
            _pool == address(0) ||
            _creator == address(0) ||
            _platformRecipient == address(0)
        ) revert ZeroAddress();
        token = IERC20(_token);
        weth = IERC20(_weth);
        pool = _pool;
        creator = _creator;
        platformRecipient = _platformRecipient;
    }

    /// One-time wiring by LaunchFactory immediately after deployment, mirroring
    /// StakingPool.initialize so both reward targets are constructed the same way.
    function initialize(address _feeLocker, uint256 _positionId) external onlyOwner {
        if (_initialized) revert AlreadyInitialized();
        if (_feeLocker == address(0)) revert ZeroAddress();
        feeLocker = _feeLocker;
        feeLockerPositionId = _positionId;
        _initialized = true;
        emit Initialized(_feeLocker, _positionId);
    }

    // ---------------------------------------------------------------
    // The FeeLocker interface — the whole reason this contract exists
    // ---------------------------------------------------------------

    /// @notice Called by FeeLocker after it has approved these amounts to us.
    ///         Same pull pattern StakingPool.notifyReward uses.
    function notifyReward(uint256 wethAmount, uint256 tokenAmount) external {
        if (msg.sender != feeLocker) revert NotFeeLocker();
        if (wethAmount > 0) {
            weth.safeTransferFrom(msg.sender, address(this), wethAmount);
            wethAccrued += wethAmount;
        }
        if (tokenAmount > 0) {
            token.safeTransferFrom(msg.sender, address(this), tokenAmount);
            tokenAccrued += tokenAmount;
        }
        emit FeesAccrued(wethAmount, tokenAmount);
    }

    // ---------------------------------------------------------------
    // Claiming
    // ---------------------------------------------------------------

    /// @notice Sweeps anything still sitting in the LP position, then pays out
    ///         everything banked, less the platform's cut.
    ///
    /// The harvest is wrapped in try/catch for the same reason
    /// StakingPool._tryHarvest is: a collection that reverts — a stale pool, a
    /// position with nothing in it — must never strand fees that were already
    /// banked here. Worst case the creator claims what was accrued before and
    /// picks up the rest next time.
    function claim() external nonReentrant {
        if (msg.sender != creator) revert NotCreator();

        if (_initialized) {
            try IFeeLocker(feeLocker).collectAndDistribute(feeLockerPositionId) {} catch {}
        }

        uint256 wethAmount = wethAccrued;
        uint256 tokenAmount = tokenAccrued;
        if (wethAmount == 0 && tokenAmount == 0) revert NothingToClaim();

        // Zeroed before any transfer. nonReentrant already covers this, but the
        // ordering costs nothing and does not rely on the modifier being kept.
        wethAccrued = 0;
        tokenAccrued = 0;

        uint256 wethFee = (wethAmount * claimFeeBps) / BPS_DENOMINATOR;
        uint256 tokenFee = (tokenAmount * claimFeeBps) / BPS_DENOMINATOR;
        uint256 wethToCreator = wethAmount - wethFee;
        uint256 tokenToCreator = tokenAmount - tokenFee;

        if (wethFee > 0) weth.safeTransfer(platformRecipient, wethFee);
        if (tokenFee > 0) token.safeTransfer(platformRecipient, tokenFee);
        if (wethToCreator > 0) weth.safeTransfer(creator, wethToCreator);
        if (tokenToCreator > 0) token.safeTransfer(creator, tokenToCreator);

        wethClaimedLifetime += wethToCreator;
        tokenClaimedLifetime += tokenToCreator;
        wethFeesLifetime += wethFee;
        tokenFeesLifetime += tokenFee;
        claimCount += 1;

        emit FeesClaimed(creator, wethToCreator, tokenToCreator, wethFee, tokenFee);
    }

    /// @notice Permissionless sweep of the LP position into this vault, so a
    ///         keeper can keep `pending` current without the creator claiming.
    ///         Moves nothing out of the vault.
    function harvest() external {
        IFeeLocker(feeLocker).collectAndDistribute(feeLockerPositionId);
    }

    // ---------------------------------------------------------------
    // Views for the UI
    // ---------------------------------------------------------------

    /// What a claim right now would pay out and skim, ignoring anything still
    /// uncollected in the LP position.
    function previewClaim()
        external
        view
        returns (uint256 wethToCreator, uint256 tokenToCreator, uint256 wethFee, uint256 tokenFee)
    {
        wethFee = (wethAccrued * claimFeeBps) / BPS_DENOMINATOR;
        tokenFee = (tokenAccrued * claimFeeBps) / BPS_DENOMINATOR;
        wethToCreator = wethAccrued - wethFee;
        tokenToCreator = tokenAccrued - tokenFee;
    }

    // ---------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------

    /// The creator hands their entitlement to another wallet. Deliberately the
    /// creator's own call, not the owner's — the platform should not be able to
    /// reassign who gets paid.
    function setCreator(address newCreator) external {
        if (msg.sender != creator) revert NotCreator();
        if (newCreator == address(0)) revert ZeroAddress();
        emit CreatorChanged(creator, newCreator);
        creator = newCreator;
    }

    function setClaimFee(uint16 newBps) external onlyOwner {
        if (newBps > MAX_CLAIM_FEE_BPS) revert ClaimFeeTooHigh();
        emit ClaimFeeChanged(claimFeeBps, newBps);
        claimFeeBps = newBps;
    }

    function setPlatformRecipient(address newRecipient) external onlyOwner {
        if (newRecipient == address(0)) revert ZeroAddress();
        emit PlatformRecipientChanged(platformRecipient, newRecipient);
        platformRecipient = newRecipient;
    }
}
