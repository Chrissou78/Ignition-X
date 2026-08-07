// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title KYCVerifier
/// @notice Verifies off-chain KYC proofs signed by a trusted backend — ported
///         from Qwilon's core/KYCVerifier.sol (D:\Frontend\RWA-Experts), the
///         one contract of that project with zero coupling to any other RWA
///         machinery. Dropped Qwilon's UUPS-upgradeable scaffolding (this is
///         a singleton, one per chain, never redeployed — plain Ownable2Step
///         matches every other HoodXchange contract's convention) and
///         trimmed KYC levels from Qwilon's four (Basic/Standard/Accredited/
///         Institutional) down to the two this platform's music-RWA MVP
///         actually needs (Investor/Artist).
/// @dev Manual EIP-712 domain construction (not OZ's EIP712 helper) — kept
///      byte-for-byte identical in shape to Qwilon's version so any tooling
///      already familiar with that signing scheme (e.g. a ported KYC
///      submission flow) needs zero changes to the signature format itself.
contract KYCVerifier is Ownable2Step, ReentrancyGuard {
    uint8 public constant LEVEL_NONE = 0;
    uint8 public constant LEVEL_INVESTOR = 1;
    uint8 public constant LEVEL_ARTIST = 2;

    bytes32 private constant KYC_PROOF_TYPEHASH =
        keccak256("KYCProof(address wallet,uint8 level,uint16 countryCode,uint256 expiry)");

    /// @notice Address that signs KYC proofs (backend wallet).
    address public trustedSigner;

    /// @notice Registration fee in native currency — defaults to 0 for the
    ///         MVP (no pay-to-register step), kept settable in case a future
    ///         phase wants one without a contract redeploy.
    uint256 public registrationFee;

    address public feeRecipient;

    mapping(address => bool) public isRegistered;
    mapping(address => uint256) public registeredAt;
    uint256 public totalFeesCollected;

    bytes32 private immutable _domainSeparator;

    event TrustedSignerUpdated(address indexed oldSigner, address indexed newSigner);
    event RegistrationFeeUpdated(uint256 oldFee, uint256 newFee);
    event FeeRecipientUpdated(address indexed oldRecipient, address indexed newRecipient);
    event WalletRegistered(address indexed wallet, uint8 level, uint16 countryCode, uint256 fee);
    event FeesWithdrawn(address indexed recipient, uint256 amount);

    error InvalidSignature();
    error ProofExpired();
    error InvalidLevel();
    error ZeroAddress();
    error InsufficientFee();
    error TransferFailed();

    constructor(address _admin, address _trustedSigner, address _feeRecipient) Ownable(_admin) {
        if (_trustedSigner == address(0) || _feeRecipient == address(0)) revert ZeroAddress();
        trustedSigner = _trustedSigner;
        feeRecipient = _feeRecipient;

        _domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("HoodXchange KYC Verifier")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    /// @notice Registers the caller's KYC proof on-chain and pays the
    ///         (currently zero-default) registration fee. Tracking is for
    ///         records only — RevenueShareToken/MusicRevenueSale call
    ///         `verify`/`verifyWithMinLevel` directly with a fresh proof
    ///         rather than relying on `isRegistered`, since a wallet can
    ///         re-register at a higher level later.
    function registerWithProof(uint8 level, uint16 countryCode, uint256 expiry, bytes calldata signature)
        external
        payable
        nonReentrant
    {
        if (msg.value < registrationFee) revert InsufficientFee();
        if (level == 0 || level > LEVEL_ARTIST) revert InvalidLevel();
        if (expiry < block.timestamp) revert ProofExpired();

        if (!verify(msg.sender, level, countryCode, expiry, signature)) revert InvalidSignature();

        if (!isRegistered[msg.sender]) {
            isRegistered[msg.sender] = true;
            registeredAt[msg.sender] = block.timestamp;
        }

        if (msg.value > 0) {
            totalFeesCollected += msg.value;
            (bool success, ) = feeRecipient.call{value: msg.value}("");
            if (!success) revert TransferFailed();
        }

        emit WalletRegistered(msg.sender, level, countryCode, msg.value);
    }

    function verify(address wallet, uint8 level, uint16 countryCode, uint256 expiry, bytes calldata signature)
        public
        view
        returns (bool)
    {
        if (expiry < block.timestamp) return false;

        bytes32 structHash = keccak256(abi.encode(KYC_PROOF_TYPEHASH, wallet, level, countryCode, expiry));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", _domainSeparator, structHash));

        return _recoverSigner(digest, signature) == trustedSigner;
    }

    function verifyOrRevert(address wallet, uint8 level, uint16 countryCode, uint256 expiry, bytes calldata signature)
        external
        view
    {
        if (expiry < block.timestamp) revert ProofExpired();
        if (!verify(wallet, level, countryCode, expiry, signature)) revert InvalidSignature();
    }

    function verifyWithMinLevel(
        address wallet,
        uint8 level,
        uint16 countryCode,
        uint256 expiry,
        bytes calldata signature,
        uint8 minLevel
    ) external view returns (bool) {
        if (level < minLevel) return false;
        return verify(wallet, level, countryCode, expiry, signature);
    }

    function _recoverSigner(bytes32 digest, bytes calldata signature) internal pure returns (address) {
        if (signature.length != 65) return address(0);

        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return address(0);

        return ecrecover(digest, v, r, s);
    }

    function setTrustedSigner(address _trustedSigner) external onlyOwner {
        if (_trustedSigner == address(0)) revert ZeroAddress();
        emit TrustedSignerUpdated(trustedSigner, _trustedSigner);
        trustedSigner = _trustedSigner;
    }

    function setRegistrationFee(uint256 _fee) external onlyOwner {
        emit RegistrationFeeUpdated(registrationFee, _fee);
        registrationFee = _fee;
    }

    function setFeeRecipient(address _recipient) external onlyOwner {
        if (_recipient == address(0)) revert ZeroAddress();
        emit FeeRecipientUpdated(feeRecipient, _recipient);
        feeRecipient = _recipient;
    }

    /// @notice Safety valve for native currency stuck here (e.g. sent
    ///         directly rather than via registerWithProof).
    function emergencyWithdraw() external onlyOwner {
        uint256 balance = address(this).balance;
        if (balance > 0) {
            (bool success, ) = owner().call{value: balance}("");
            if (!success) revert TransferFailed();
            emit FeesWithdrawn(owner(), balance);
        }
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparator;
    }

    function getRegistrationInfo(address wallet) external view returns (bool registered, uint256 registrationTime) {
        return (isRegistered[wallet], registeredAt[wallet]);
    }

    receive() external payable {}
}
