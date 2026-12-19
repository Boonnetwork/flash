// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Minimal ERC-20 mintable for unit tests.

contract ERC20Mock {
    string public name;
    string public symbol;
    uint8 public decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory _name, string memory _symbol, uint8 _decimals) {
        name = _name;
        symbol = _symbol;
        decimals = _decimals;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        uint256 fromBal = balanceOf[msg.sender];
        if (fromBal < amount) revert();
        balanceOf[msg.sender] = fromBal - amount;
        balanceOf[to] += amount;
        return true;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 fromBal = balanceOf[from];
        if (fromBal < amount) revert();
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max && allowed < amount) revert();
        balanceOf[from] = fromBal - amount;
        balanceOf[to] += amount;
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        return true;
    }
}

/// @notice Mock AMM router with configurable per-pair rates (1e18 = 1:1).
///         Must be funded with the output tokens it pays.
contract MockUniswapV2Router {
    mapping(address => mapping(address => uint256)) public rate; // rate[in][out], 1e18 scale

    function setRate(address tokenIn, address tokenOut, uint256 r) external {
        rate[tokenIn][tokenOut] = r;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256,
        address[] calldata path,
        address to,
        uint256
    ) external returns (uint256[] memory amounts) {
        address tokenIn = path[0];
        address tokenOut = path[path.length - 1];
        uint256 amountOut = (amountIn * rate[tokenIn][tokenOut]) / 1e18;
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = amountOut;
        ERC20Mock(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        ERC20Mock(tokenOut).transfer(to, amountOut);
        return amounts;
    }
}

/// @notice Mock Balancer V2 Vault for testing flash loans.
contract MockBalancerVault {
    ERC20Mock public loanToken;
    uint256 public flashFeeBps;

    constructor(ERC20Mock _token, uint256 _flashFeeBps) {
        loanToken = _token;
        flashFeeBps = _flashFeeBps;
    }

    function flashLoan(
        address recipient,
        address[] calldata tokens,
        uint256[] calldata amounts,
        bytes calldata userData
    ) external {
        // Lend the tokens to the executor.
        ERC20Mock(tokens[0]).transfer(recipient, amounts[0]);
        // Callback to recipient (our executor).
        IFlashCallback(recipient).receiveFlashLoan(tokens, amounts, _fees(amounts), userData);
        // Pull back the repayment.
        uint256 repayment = amounts[0] + _fees(amounts)[0];
        ERC20Mock(tokens[0]).transferFrom(recipient, address(this), repayment);
    }

    function _fees(uint256[] memory amounts) private view returns (uint256[] memory fees) {
        fees = new uint256[](amounts.length);
        for (uint256 i = 0; i < amounts.length; i++) fees[i] = (amounts[i] * flashFeeBps) / 10000;
    }
}

/// @notice Interface matching IFlashLoanRecipient so the mock can call back.
interface IFlashCallback {
    function receiveFlashLoan(
        address[] memory tokens,
        uint256[] memory amounts,
        uint256[] memory feeAmounts,
        bytes memory userData
    ) external;
}