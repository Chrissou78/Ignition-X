// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title DisperseFee
/// @notice Bulk-sends ETH or ERC-20 tokens to many recipients per call.
///         Charges a flat ETH fee per call (not scaled by amount), intended to be
///         called once per client-side batch (recommended batch size: 50 recipients).
contract DisperseFee is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public flatFee;                     // e.g. 0.001 ether
    uint256 public constant MAX_RECIPIENTS = 200; // on-chain safety net only — client chunks at 50
    address public feeRecipient;

    event DisperseEther(address indexed sender, uint256 totalSent, uint256 fee, uint256 recipientsCount);
    event DisperseToken(address indexed token, address indexed sender, uint256 totalSent, uint256 fee, uint256 recipientsCount);
    event FlatFeeUpdated(uint256 newFlatFee);
    event FeeRecipientUpdated(address newRecipient);

    error LengthMismatch();
    error NoRecipients();
    error TooManyRecipients();
    error InsufficientValue();
    error TransferFailed();

    constructor(address _feeRecipient, uint256 _flatFee) Ownable(msg.sender) {
        feeRecipient = _feeRecipient;
        flatFee = _flatFee;
    }

    // ---------------- Admin ----------------

    function setFlatFee(uint256 _flatFee) external onlyOwner {
        flatFee = _flatFee;
        emit FlatFeeUpdated(_flatFee);
    }

    function setFeeRecipient(address _feeRecipient) external onlyOwner {
        feeRecipient = _feeRecipient;
        emit FeeRecipientUpdated(_feeRecipient);
    }

    // ---------------- Ether disperse (one batch = one call) ----------------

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
            total += amounts[i];
        }

        if (msg.value < total + flatFee) revert InsufficientValue();

        for (uint256 i = 0; i < len; i++) {
            (bool ok, ) = recipients[i].call{value: amounts[i]}("");
            if (!ok) revert TransferFailed();
        }

        if (flatFee > 0) {
            (bool feeOk, ) = feeRecipient.call{value: flatFee}("");
            if (!feeOk) revert TransferFailed();
        }

        uint256 leftover = msg.value - total - flatFee;
        if (leftover > 0) {
            (bool refundOk, ) = msg.sender.call{value: leftover}("");
            if (!refundOk) revert TransferFailed();
        }

        emit DisperseEther(msg.sender, total, flatFee, len);
    }

    // ---------------- Token disperse (one batch = one call, still pays flatFee in ETH) ----------------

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
            (bool feeOk, ) = feeRecipient.call{value: flatFee}("");
            if (!feeOk) revert TransferFailed();
        }

        uint256 leftover = msg.value - flatFee;
        if (leftover > 0) {
            (bool refundOk, ) = msg.sender.call{value: leftover}("");
            if (!refundOk) revert TransferFailed();
        }

        emit DisperseToken(address(token), msg.sender, total, flatFee, len);
    }
}