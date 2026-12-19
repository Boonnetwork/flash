// ABI for the FlashArbExecutor contract (matches /contracts/FlashArbExecutor.sol).

export const executorAbi = [
  {
    type: 'function',
    name: 'executeArbitrage',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'providerKind', type: 'uint8' },
      { name: 'provider', type: 'address' },
      { name: 'loanToken', type: 'address' },
      { name: 'loanAmount', type: 'uint256' },
      { name: 'minProfit', type: 'uint256' },
      {
        name: 'steps',
        type: 'tuple[]',
        components: [
          { name: 'dexType', type: 'uint8' },
          { name: 'router', type: 'address' },
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'fee', type: 'uint24' },
          { name: 'stable', type: 'bool' },
          { name: 'extraData', type: 'bytes' },
          { name: 'amountOutMin', type: 'uint256' },
        ],
      },
    ],
    outputs: [{ name: 'profit', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'setPaused',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'paused_', type: 'bool' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'paused',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'owner',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'error',
    name: 'InsufficientProfit',
    inputs: [
      { name: 'balance', type: 'uint256' },
      { name: 'required', type: 'uint256' },
    ],
  },
  { type: 'error', name: 'SwapFailed', inputs: [{ name: 'index', type: 'uint256' }] },
  { type: 'error', name: 'MinOutNotMet', inputs: [{ name: 'index', type: 'uint256' }] },
  { type: 'error', name: 'NotOwner', inputs: [] },
  { type: 'error', name: 'Paused', inputs: [] },
] as const

// DexType / ProviderKind enums must match the Solidity contract exactly.
export const DEX_TYPE = { UNISWAP_V2: 0, UNISWAP_V3: 1, SOLIDLY: 2, EXTERNAL: 3 } as const
export const PROVIDER_KIND = { BALANCER_V2: 0, AAVE_V3: 1 } as const
