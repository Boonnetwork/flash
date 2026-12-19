import { encodeFunctionData, type Account, type Address, type PublicClient } from 'viem'
import { executorAbi } from '../lib/executorAbi'
import { GasEstimator } from './gasEstimator'

// ---------------------------------------------------------------------------
// Pre-execution simulation: eth_call the exact executeArbitrage call against
// the latest block, subtract gas (L2 + L1 data fee) and report true net profit.
//
// Profit comes back from the call in loan-token raw units; gas is native-wei.
// To compare them we multiply profit by nativePerLoanToken (how many native
// base units one loan-token raw unit is worth). That pricing is supplied by
// the caller (see poolQuoteEth) so the two are always in the same unit.
// ---------------------------------------------------------------------------

export interface SimStep {
  dexType: number
  router: Address
  tokenIn: Address
  tokenOut: Address
  fee: number
  stable: boolean
  extraData: `0x${string}`
  amountOutMin: bigint
}

export interface SimParams {
  executor: Address
  from: Address
  providerKind: number
  provider: Address
  loanToken: Address
  loanAmount: bigint
  minProfit: bigint
  steps: SimStep[]
  l1FeeOracle?: string | null
  chainId: number
  /** when set, an accurate L1 data fee is priced from the signed tx */
  account?: Account
  /** native base units per single loan-token raw unit; required to subtract gas */
  nativePerLoanToken?: bigint
}

export interface SimResult {
  ok: boolean
  profit: bigint // gross profit in loan-token raw units
  gasFee: bigint // native wei
  nativeProfit: bigint // profit converted to native wei
  netProfitNative: bigint // nativeProfit - gasFee
  gasReliable: boolean // false if L1 fee or gas limit could not be estimated
  error?: string
  gasPrice?: bigint
}

export class Simulator {
  private gas: GasEstimator

  constructor(private client: PublicClient) {
    this.gas = new GasEstimator(client)
  }

  async simulate(p: SimParams): Promise<SimResult> {
    const data = encodeFunctionData({
      abi: executorAbi,
      functionName: 'executeArbitrage',
      args: [
        p.providerKind,
        p.provider,
        p.loanToken,
        p.loanAmount,
        p.minProfit,
        p.steps.map((s) => ({
          dexType: s.dexType,
          router: s.router,
          tokenIn: s.tokenIn,
          tokenOut: s.tokenOut,
          fee: s.fee,
          stable: s.stable,
          extraData: s.extraData,
          amountOutMin: s.amountOutMin,
        })),
      ],
    })

    let profit = 0n
    try {
      const { data: ret } = await this.client.call({
        account: p.from,
        to: p.executor,
        data,
      })
      if (ret && ret.length >= 66) {
        profit = BigInt(ret)
      }
    } catch (err) {
      return { ok: false, profit: 0n, gasFee: 0n, nativeProfit: 0n, netProfitNative: 0n, gasReliable: false, error: (err as Error).message }
    }

    const est = await this.gas.estimate({
      from: p.from,
      to: p.executor,
      data,
      l1FeeOracle: p.l1FeeOracle,
      serializedTx: p.account ? await this.buildSerialized(p, data) : undefined,
    })

    // Convert loan-token profit to native units using the caller-supplied price.
    // If no price is available, the net figure is meaningless: fail loudly
    // rather than reporting a bogus loss (or, worse, a bogus profit).
    const pricePerUnit = p.nativePerLoanToken
    if (pricePerUnit === undefined || pricePerUnit === 0n) {
      return {
        ok: false,
        profit,
        gasFee: est.totalFee,
        nativeProfit: 0n,
        netProfitNative: 0n,
        gasReliable: est.l1Reliable && !est.gasApproximate,
        error: 'loan-token/native pricing unavailable',
        gasPrice: est.gasPrice,
      }
    }
    const nativeProfit = (profit * pricePerUnit) / 10n ** 18n
    const netProfitNative = nativeProfit - est.totalFee

    return {
      ok: true,
      profit,
      gasFee: est.totalFee,
      nativeProfit,
      netProfitNative,
      gasReliable: est.l1Reliable && !est.gasApproximate,
      gasPrice: est.gasPrice,
    }
  }

  /** Serialize a representative tx so the L1 oracle prices the real payload. */
  private async buildSerialized(p: SimParams, data: `0x${string}`): Promise<`0x${string}`> {
    const nonce = await this.client.getTransactionCount({ address: p.from })
    const [gas, gasPrice] = await Promise.all([this.client.estimateGas({ account: p.from, to: p.executor, data }), this.client.getGasPrice()])
    return p.account!.signTransaction!({
      to: p.executor,
      data,
      value: 0n,
      gas,
      nonce,
      chainId: p.chainId,
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: gasPrice,
      type: 'eip1559',
    })
  }
}
