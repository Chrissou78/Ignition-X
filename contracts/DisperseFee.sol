// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract DisperseFee is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public flatFee;
    uint256 public constant MAX_RECIPIENTS = 60;

    uint256 public transferGasLimit;
    uint256 public constant MIN_TRANSFER_GAS_LIMIT = 2_300;
    uint256 public constant MAX_TRANSFER_GAS_LIMIT = 150_000;

    address public feeRecipient;

    mapping(address => uint256) public unclaimed;

    // ETH owed to feeRecipient, accrued per-call instead of forwarded inline.
    // Kept separate from `unclaimed` (which tracks failed disperse payouts
    // owed to end recipients) so rescue logic can't confuse the two.
    uint256 public accruedFee;

    event DisperseEther(address indexed sender, uint256 totalSent, uint256 fee, uint256 recipientsCount, uint256 failedCount);
    event DisperseToken(address indexed token, address indexed sender, uint256 totalSent, uint256 fee, uint256 recipientsCount);
    event TransferFailedForRecipient(address indexed recipient, uint256 amount);
    event UnclaimedWithdrawn(address indexed recipient, uint256 amount);
    event FlatFeeUpdated(uint256 newFlatFee);
    event FeeRecipientUpdated(address newRecipient);
    event TransferGasLimitUpdated(uint256 newLimit);
    event FeeAccrued(uint256 amount);
    event FeeClaimed(uint256 amount, address indexed caller);

    error LengthMismatch();
    error NoRecipients();
    error TooManyRecipients();
    error InsufficientValue();
    error TransferFailed();
    error NothingToWithdraw();
    error ZeroAddress();
    error InvalidRecipient();
    error GasLimitOutOfRange();

    constructor(address _feeRecipient, uint256 _flatFee, uint256 _transferGasLimit, address _admin) Ownable(_admin) {
        if (_feeRecipient == address(0)) revert ZeroAddress();
        if (_admin == address(0)) revert ZeroAddress();
        if (_transferGasLimit < MIN_TRANSFER_GAS_LIMIT || _transferGasLimit > MAX_TRANSFER_GAS_LIMIT) {
            revert GasLimitOutOfRange();
        }
        feeRecipient = _feeRecipient;
        flatFee = _flatFee;
        transferGasLimit = _transferGasLimit;
    }

    function setFlatFee(uint256 _flatFee) external onlyOwner {
        flatFee = _flatFee;
        emit FlatFeeUpdated(_flatFee);
    }

    function setFeeRecipient(address _feeRecipient) external onlyOwner {
        if (_feeRecipient == address(0)) revert ZeroAddress();
        feeRecipient = _feeRecipient;
        emit FeeRecipientUpdated(_feeRecipient);
    }

    function setTransferGasLimit(uint256 _transferGasLimit) external onlyOwner {
        if (_transferGasLimit < MIN_TRANSFER_GAS_LIMIT || _transferGasLimit > MAX_TRANSFER_GAS_LIMIT) {
            revert GasLimitOutOfRange();
        }
        transferGasLimit = _transferGasLimit;
        emit TransferGasLimitUpdated(_transferGasLimit);
    }

    function disperseEther(address[] calldata recipients, uint256[] calldata amounts)
        external
        payable
        nonReentrant
    {
        uint256 len = recipients.length;
        if (len == 0) revert NoRecipients();
        if (len > MAX_RECIPIENTS) revert TooManyRecipients();
        if (len != amounts.length) revert LengthMismatch();

        uint256 total;
        for (uint256 i = 0; i < len; i++) {
            if (recipients[i] == address(this)) revert InvalidRecipient();
            total += amounts[i];
        }

        if (msg.value < total + flatFee) revert InsufficientValue();

        uint256 failedCount;
        uint256 gasLimit = transferGasLimit;
        for (uint256 i = 0; i < len; i++) {
            (bool ok, ) = recipients[i].call{value: amounts[i], gas: gasLimit}("");
            if (!ok) {
                unclaimed[recipients[i]] += amounts[i];
                failedCount++;
                emit TransferFailedForRecipient(recipients[i], amounts[i]);
            }
        }

        if (flatFee > 0) {
            accruedFee += flatFee;
            emit FeeAccrued(flatFee);
        }

        uint256 leftover = msg.value - total - flatFee;
        if (leftover > 0) {
            (bool refundOk, ) = msg.sender.call{value: leftover}("");
            if (!refundOk) revert TransferFailed();
        }

        emit DisperseEther(msg.sender, total, flatFee, len, failedCount);
    }

    function withdrawUnclaimed() external nonReentrant {
        uint256 amount = unclaimed[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        unclaimed[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit UnclaimedWithdrawn(msg.sender, amount);
    }

    function disperseToken(IERC20 token, address[] calldata recipients, uint256[] calldata amounts)
        external
        payable
        nonReentrant
    {
        uint256 len = recipients.length;
        if (len == 0) revert NoRecipients();
        if (len > MAX_RECIPIENTS) revert TooManyRecipients();
        if (len != amounts.length) revert LengthMismatch();
        if (msg.value < flatFee) revert InsufficientValue();

        uint256 total;
        for (uint256 i = 0; i < len; i++) {
            token.safeTransferFrom(msg.sender, recipients[i], amounts[i]);
            total += amounts[i];
        }

        if (flatFee > 0) {
            accruedFee += flatFee;
            emit FeeAccrued(flatFee);
        }

        uint256 leftover = msg.value - flatFee;
        if (leftover > 0) {
            (bool refundOk, ) = msg.sender.call{value: leftover}("");
            if (!refundOk) revert TransferFailed();
        }

        emit DisperseToken(address(token), msg.sender, total, flatFee, len);
    }

    /// @notice Permissionless — anyone can trigger the flat-fee sweep to
    /// feeRecipient. Never happens inside a disperser's own transaction.
    function claimFee() external nonReentrant {
        uint256 amount = accruedFee;
        if (amount == 0) return;
        accruedFee = 0;
        (bool ok, ) = feeRecipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit FeeClaimed(amount, msg.sender);
    }
}
