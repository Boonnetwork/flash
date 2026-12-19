import { parseAbi, type Address, type PublicClient } from 'viem'

// ---------------------------------------------------------------------------
// Gas + L1 data fee estimation for L2 execution.
// L2 gas is priced by the chain's gas price; L1 data availability cost is
// queried from the network's configured oracle when one is set, using the
// serialized transaction bytes (what the oracle actually prices).
// ---------------------------------------------------------------------------

const gasPriceOracleAbi = parseAbi([
  'function getL1Fee(uint256 data) view returns (uint256)',
])

export interface GasEstimate {
  gasPrice: bigint // wei per gas
  gasLimit: bigint
  l2Fee: bigint
  l1Fee: bigint
  totalFee: bigint
  /** false when a configured L1 oracle could not be read: fee is understated */
  l1Reliable: boolean
  /** true when the gas limit fell back to a constant because estimation failed */
  gasApproximate: boolean
}

export class GasEstimator {
  constructor(private client: PublicClient) {}

  async estimate(params: {
    from: Address
    to: Address
    data: `0x${string}`
    l1FeeOracle?: string | null
    /** serialized tx bytes, required for an accurate L1 fee */
    serializedTx?: `0x${string}`
  }): Promise<GasEstimate> {
    let gasApproximate = false
    const [gasPrice, gasLimit] = await Promise.all([
      this.client.getGasPrice(),
      this.client
        .estimateGas({ account: params.from, to: params.to, data: params.data })
        .catch(() => {
          gasApproximate = true
          return 800_000n // conservative for multi-hop when estimation reverts
        }),
    ])

    const l2Fee = gasPrice * gasLimit
    let l1Fee = 0n
    let l1Reliable = true
    if (params.l1FeeOracle && params.serializedTx) {
      try {
        l1Fee = await this.client.readContract({
          address: params.l1FeeOracle as Address,
          abi: gasPriceOracleAbi,
          functionName: 'getL1Fee',
          args: [BigInt(params.serializedTx)],
        })
      } catch {
        // Oracle unreachable or wrong ABI: the fee is understated, not zero.
        l1Reliable = false
      }
    }

    return { gasPrice, gasLimit, l2Fee, l1Fee, totalFee: l2Fee + l1Fee, l1Reliable, gasApproximate }
  }
}
