// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only reward currency that misbehaves toward ONE caller (the locker under test), so that the
///         staking pool and the test can still move it normally. Transfers made by the target can burn all
///         gas, revert, return false or return no data (USDT-style); the target's `balanceOf` reads can
///         revert or burn all gas.
contract GasBurnERC20 is ERC20 {
    enum TransferMode {
        Normal,
        BurnGas,
        Revert,
        ReturnFalse,
        NoReturnData
    }

    enum BalanceMode {
        Normal,
        Revert,
        BurnGas
    }

    address public target;
    TransferMode public transferMode;
    BalanceMode public balanceMode;

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setTarget(address target_) external {
        target = target_;
    }

    function setTransferMode(TransferMode mode) external {
        transferMode = mode;
    }

    function setBalanceMode(BalanceMode mode) external {
        balanceMode = mode;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (msg.sender == target) {
            TransferMode m = transferMode;
            if (m == TransferMode.BurnGas) {
                assembly {
                    invalid()
                }
            } else if (m == TransferMode.Revert) {
                revert("transfer reverts");
            } else if (m == TransferMode.ReturnFalse) {
                return false;
            } else if (m == TransferMode.NoReturnData) {
                _transfer(msg.sender, to, amount);
                assembly {
                    return(0, 0)
                }
            }
        }
        return super.transfer(to, amount);
    }

    function balanceOf(address account) public view override returns (uint256) {
        if (msg.sender == target) {
            BalanceMode m = balanceMode;
            if (m == BalanceMode.Revert) {
                revert("balanceOf reverts");
            } else if (m == BalanceMode.BurnGas) {
                assembly {
                    invalid()
                }
            }
        }
        return super.balanceOf(account);
    }
}
