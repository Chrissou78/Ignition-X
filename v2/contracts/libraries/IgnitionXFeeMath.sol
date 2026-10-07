// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title IgnitionXFeeMath
/// @notice Pure arithmetic for the Ignition X V2 hook: the pair-token fee, its three-way split and the
///         stepped snipe-tax rate. Kept free of state so every rounding decision can be tested
///         exhaustively, and so the hook's swap path has no arithmetic that could revert for
///         reasons other than the documented ones (a revert would freeze a non-upgradeable pool).
/// @dev Every product goes through `Math.mulDiv`, which uses a 512-bit intermediate, so 1e27-scale
///      token amounts times a basis-point rate can never overflow.
library IgnitionXFeeMath {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant BASE_FEE_BPS = 100;
    uint256 internal constant PLATFORM_SHARE_BPS = 50;
    uint256 internal constant DEST_SHARE_BPS = 50;
    uint256 internal constant MAX_CREATOR_TAX_BPS = 300;

    /// @notice Total fee rate in bps for a launch: the 1% base plus the creator's tax (at most 400).
    /// @dev The caller is responsible for having validated `creatorTaxBps <= MAX_CREATOR_TAX_BPS`
    ///      at launch time; this stays total (never reverts) so a hook path can call it freely.
    function totalBps(uint16 creatorTaxBps) internal pure returns (uint256) {
        return BASE_FEE_BPS + creatorTaxBps;
    }

    /// @notice Fee on an amount that is itself the gross: an exact-in buy's input or an exact-in
    ///         sell's pool output. Returns floor(gross * bps / 1e4).
    /// @dev Floors, so the trader is never charged a fraction of a wei the pool did not earn; the
    ///      dust stays with the trader rather than being rounded up into the fee.
    function feeOnGross(uint256 gross, uint256 bps) internal pure returns (uint256) {
        return Math.mulDiv(gross, bps, BPS);
    }

    /// @notice Fee such that it equals `bps` of the gross when only the net is known (exact-out
    ///         swaps): ceil(net * bps / (1e4 - bps)).
    /// @dev Rounds up because the trader asked for a fixed net amount and the fee is whatever must
    ///      be added on top; rounding down would leave the fee a hair under `bps` of the gross and
    ///      the protocol would systematically be underpaid on every exact-out swap.
    ///      Precondition: `bps < 1e4`. A fee of 100% or more has no net-to-gross form (at exactly 1e4
    ///      this divides by zero, above it the subtraction underflows), so it reverts. The hook only
    ///      ever passes `totalBps(creatorTaxBps)` with the tax capped at 300 by `registerPool` (and by
    ///      the factory before it), so at most 400 reaches this.
    function feeOnNet(uint256 net, uint256 bps) internal pure returns (uint256) {
        return Math.mulDiv(net, bps, BPS - bps, Math.Rounding.Ceil);
    }

    /// @notice Split one fee into the platform, base-destination and creator-tax buckets. The three
    ///         parts always sum to exactly `fee`.
    /// @dev Platform and base destination each get their 50 bps share of the total rate, floored.
    ///      The creator-tax bucket takes the remainder instead of being computed on its own: that
    ///      guarantees the parts sum to the fee with no stranded wei, and it means rounding dust
    ///      goes to the creator rather than to either protocol bucket. With no creator tax the
    ///      remainder is at most one wei (an odd fee), and it is the tax bucket that absorbs it.
    function split(uint256 fee, uint16 creatorTaxBps)
        internal
        pure
        returns (uint256 platform, uint256 baseDest, uint256 tax)
    {
        uint256 total = totalBps(creatorTaxBps);
        platform = Math.mulDiv(fee, PLATFORM_SHARE_BPS, total);
        baseDest = Math.mulDiv(fee, DEST_SHARE_BPS, total);
        tax = fee - platform - baseDest;
    }

    /// @notice Snipe-tax rate in bps by whole seconds elapsed since launch: 9900 in the launch
    ///         second, 6600 in the next, 3300 in the one after, then zero from the fourth second.
    /// @dev A clock earlier than the launch timestamp cannot happen on-chain, but if it ever did we
    ///      treat it as the launch second rather than reverting on the subtraction: the strictest
    ///      rate is the safe answer and a revert would freeze the pool.
    function snipeBps(uint256 launchTs, uint256 nowTs) internal pure returns (uint256) {
        if (nowTs <= launchTs) return 9900;
        uint256 elapsed = nowTs - launchTs;
        if (elapsed == 1) return 6600;
        if (elapsed == 2) return 3300;
        return 0;
    }
}
