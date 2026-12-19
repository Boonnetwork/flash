// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title FlashArbExecutor
/// @notice Flash-loan arbitrage executor with dynamic multi-hop routing.
/// @dev Everything (provider, tokens, routers, routes) is supplied at call time;
///      nothing about chains, DEXs or pairs is hardcoded here.
///      Owner-only entrypoint, pause switch, packed reentrancy/provider slot,
///      custom errors and calldata structs for gas efficiency.

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

interface IBalancerVault {
    function flashLoan(
        address recipient,
        address[] calldata tokens,
        uint256[] calldata amounts,
        bytes calldata userData
    ) external;
}

interface IAavePool {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

interface IFlashLoanRecipient {
    function receiveFlashLoan(
        address[] memory tokens,
        uint256[] memory amounts,
        uint256[] memory feeAmounts,
        bytes memory userData
    ) external;
}

interface IAaveFlashLoanReceiver {
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool);
}

interface IUniswapV2Router {
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

struct ExactInputSingleParams {
    address tokenIn;
    address tokenOut;
    uint24 fee;
    address recipient;
    uint256 amountIn;
    uint256 amountOutMinimum;
    uint160 sqrtPriceLimitX96;
}

interface ISwapRouter02 {
    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut);
}

interface ISolidlyRouter {
    struct Route {
        address from;
        address to;
        bool stable;
        address factory;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        Route[] calldata routes,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

contract FlashArbExecutor is IFlashLoanRecipient, IAaveFlashLoanReceiver {
    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------

    enum DexType {
        UNISWAP_V2,
        UNISWAP_V3,
        SOLIDLY,
        EXTERNAL
    }

    enum ProviderKind {
        BALANCER_V2,
        AAVE_V3
    }

    /// @dev One hop. `amountOutMin` is enforced per hop against the tokenOut delta.
    ///      SOLIDLY: `extraData` = abi.encode(factory), `stable` = pool type.
    ///      EXTERNAL: `extraData` = selector + static args, with `amountIn`
    ///      appended as the final 32-byte argument.
    struct SwapStep {
        DexType dexType;
        address router;
        address tokenIn;
        address tokenOut;
        uint24 fee;
        bool stable;
        bytes extraData;
        uint256 amountOutMin;
    }

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------

    error NotOwner();
    error Paused();
    error Locked();
    error NotProvider();
    error NoSteps();
    error InvalidParams();
    error RouteStartMismatch();
    error RouteEndMismatch();
    error SwapFailed(uint256 index);
    error MinOutNotMet(uint256 index);
    error InsufficientProfit(uint256 balance, uint256 required);
    error ApprovalFailed();
    error TransferFailed();

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------

    address public immutable owner;

    bool public paused;

    // Packed into one slot: active flash-loan provider (160 bits) + lock (8 bits).
    address private _activeProvider;
    uint8 private _lock;

    // ---------------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------------

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 0) revert Locked();
        _lock = 1;
        _;
        _lock = 0;
    }

    /// @dev Only the provider we called may re-enter, and only during that call.
    modifier onlyProvider() {
        if (_lock != 1 || msg.sender != _activeProvider) revert NotProvider();
        _;
    }

    constructor(address owner_) {
        if (owner_ == address(0)) revert InvalidParams();
        owner = owner_;
    }

    receive() external payable {}

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
    }

    function withdrawToken(address token, uint256 amount, address to) external onlyOwner {
        if (to == address(0)) revert InvalidParams();
        _safeTransfer(token, to, amount);
    }

    function withdrawETH(uint256 amount, address to) external onlyOwner {
        if (to == address(0)) revert InvalidParams();
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ---------------------------------------------------------------------
    // Execution
    // ---------------------------------------------------------------------

    /// @notice Borrow `loanAmount` of `loanToken`, run `steps`, repay, keep profit.
    /// @return profit Net profit in `loanToken` after repayment and fees.
    function executeArbitrage(
        ProviderKind providerKind,
        address provider,
        address loanToken,
        uint256 loanAmount,
        uint256 minProfit,
        SwapStep[] calldata steps
    ) external onlyOwner whenNotPaused nonReentrant returns (uint256 profit) {
        if (provider == address(0) || loanToken == address(0) || loanAmount == 0) {
            revert InvalidParams();
        }
        uint256 len = steps.length;
        if (len == 0) revert NoSteps();
        if (steps[0].tokenIn != loanToken) revert RouteStartMismatch();
        if (steps[len - 1].tokenOut != loanToken) revert RouteEndMismatch();
        for (uint256 i = 0; i < len; ) {
            SwapStep calldata s = steps[i];
            if (s.router == address(0) || s.tokenIn == address(0) || s.tokenOut == address(0)) {
                revert InvalidParams();
            }
            unchecked {
                ++i;
            }
        }

        uint256 balBefore = _balanceOf(loanToken, address(this));
        _activeProvider = provider;
        bytes memory userData = abi.encode(steps, minProfit, balBefore);

        if (providerKind == ProviderKind.BALANCER_V2) {
            address[] memory tokens = new address[](1);
            tokens[0] = loanToken;
            uint256[] memory amounts = new uint256[](1);
            amounts[0] = loanAmount;
            IBalancerVault(provider).flashLoan(address(this), tokens, amounts, userData);
        } else {
            IAavePool(provider).flashLoanSimple(address(this), loanToken, loanAmount, userData, 0);
        }

        _activeProvider = address(0);
        profit = _balanceOf(loanToken, address(this)) - balBefore;
    }

    // ---------------------------------------------------------------------
    // Flash-loan callbacks
    // ---------------------------------------------------------------------

    function receiveFlashLoan(
        address[] memory tokens,
        uint256[] memory amounts,
        uint256[] memory feeAmounts,
        bytes memory userData
    ) external override onlyProvider {
        _settle(tokens[0], amounts[0], feeAmounts[0], userData);
    }

    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external override onlyProvider returns (bool) {
        if (initiator != address(this)) revert InvalidParams();
        _settle(asset, amount, premium, params);
        return true;
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _settle(address asset, uint256 amount, uint256 fee, bytes memory userData) private {
        (SwapStep[] memory steps, uint256 minProfit, uint256 balBefore) =
            abi.decode(userData, (SwapStep[], uint256, uint256));

        _runSteps(steps, amount);

        uint256 bal = _balanceOf(asset, address(this));
        uint256 required = amount + fee + balBefore + minProfit;
        if (bal < required) revert InsufficientProfit(bal, required);

        // Provider pulls the repayment after this callback returns.
        _forceApprove(asset, msg.sender, amount + fee);
    }

    function _runSteps(SwapStep[] memory steps, uint256 initialAmount) private {
        uint256 len = steps.length;
        uint256 amount = initialAmount;

        for (uint256 i = 0; i < len; ) {
            SwapStep memory s = steps[i];
            // Validate route continuity: the next hop's tokenIn must be the prior hop's tokenOut.
            if (i > 0 && s.tokenIn != steps[i - 1].tokenOut) revert InvalidParams();
            // First hop spends the borrowed amount; later hops spend the full
            // balance of their input token (a route is a linear path).
            if (i > 0) amount = _balanceOf(s.tokenIn, address(this));

            uint256 beforeOut = _balanceOf(s.tokenOut, address(this));
            _swap(s, amount, i);
            uint256 afterOut = _balanceOf(s.tokenOut, address(this));
            if (afterOut < beforeOut + s.amountOutMin) revert MinOutNotMet(i);

            unchecked {
                ++i;
            }
        }
    }

    function _swap(SwapStep memory s, uint256 amount, uint256 index) private {
        _ensureApproval(s.tokenIn, s.router, amount);

        bytes memory data;
        if (s.dexType == DexType.UNISWAP_V2) {
            address[] memory path = new address[](2);
            path[0] = s.tokenIn;
            path[1] = s.tokenOut;
            data = abi.encodeWithSelector(
                IUniswapV2Router.swapExactTokensForTokens.selector,
                amount,
                s.amountOutMin,
                path,
                address(this),
                block.timestamp
            );
        } else if (s.dexType == DexType.UNISWAP_V3) {
            data = abi.encodeWithSelector(
                ISwapRouter02.exactInputSingle.selector,
                ExactInputSingleParams({
                    tokenIn: s.tokenIn,
                    tokenOut: s.tokenOut,
                    fee: s.fee,
                    recipient: address(this),
                    amountIn: amount,
                    amountOutMinimum: s.amountOutMin,
                    sqrtPriceLimitX96: 0
                })
            );
        } else if (s.dexType == DexType.SOLIDLY) {
            if (s.extraData.length < 32) revert InvalidParams();
            address solidlyFactory = abi.decode(s.extraData, (address));
            if (solidlyFactory == address(0)) revert InvalidParams();
            ISolidlyRouter.Route[] memory routes = new ISolidlyRouter.Route[](1);
            routes[0] = ISolidlyRouter.Route({
                from: s.tokenIn,
                to: s.tokenOut,
                stable: s.stable,
                factory: solidlyFactory
            });
            data = abi.encodeWithSelector(
                ISolidlyRouter.swapExactTokensForTokens.selector,
                amount,
                s.amountOutMin,
                routes,
                address(this),
                block.timestamp
            );
        } else {
            // EXTERNAL adapter: caller encodes the full call minus the amount,
            // which is appended as the last argument. The post-swap balance
            // check in _runSteps enforces amountOutMin for this hop too.
            data = abi.encodePacked(s.extraData, abi.encode(amount));
        }

        (bool ok, ) = s.router.call(data);
        if (!ok) revert SwapFailed(index);
    }

    function _ensureApproval(address token, address spender, uint256 amount) private {
        // Read current allowance; set only the exact amount needed for this hop.
        (bool ok, bytes memory ret) = token.staticcall(
            abi.encodeWithSignature("allowance(address,address)", address(this), spender)
        );
        uint256 allowance_ = (ok && ret.length >= 32) ? abi.decode(ret, (uint256)) : 0;
        if (allowance_ < amount) {
            _forceApprove(token, spender, 0); // clear any stale allowance first
            _forceApprove(token, spender, amount);
        }
    }

    function _forceApprove(address token, address spender, uint256 amount) private {
        (bool ok, bytes memory ret) =
            token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert ApprovalFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory ret) =
            token.call(abi.encodeWithSelector(bytes4(0xa9059cbb), to, amount));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }

    /// @dev Gas-minimal ERC-20 balanceOf via staticcall.
    function _balanceOf(address token, address account) private view returns (uint256 bal) {
        assembly {
            let ptr := mload(0x40)
            mstore(ptr, shl(224, 0x70a08231))
            mstore(add(ptr, 4), account)
            if iszero(staticcall(gas(), token, ptr, 36, ptr, 32)) { revert(0, 0) }
            bal := mload(ptr)
        }
    }
}
