import { type Account, type PublicClient, type Address } from 'viem'
import { prisma } from '../db'
import { reserveNonce, releaseNonce, commitNonce } from '../lib/nonceManager'

// ---------------------------------------------------------------------------
// Private transaction relay (Flashbots Protect, Merkle, chain-specific).
// When a relay is enabled, the signed raw tx is POSTed to its RPC so failed or
// front-run bundles never touch the public mempool.
// ---------------------------------------------------------------------------

export interface SendResult {
  hash: `0x${string}`
  viaRelay: boolean
}

export interface SendArgs {
  account: Account
  chainId: number
  to: Address
  data: `0x${string}`
  value?: bigint
  gas?: bigint
  maxFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
  nonce?: number
}

export async function sendRawTransaction(
  networkId: string,
  publicClient: PublicClient,
  args: SendArgs,
): Promise<SendResult> {
  const relay = await prisma.privateRelay.findFirst({
    where: { networkId, isEnabled: true },
  })

  // Estimate gas/price BEFORE reserving a nonce, so a failed estimate cannot
  // strand a nonce.
  const gas = args.gas ?? (await publicClient.estimateGas({ account: args.account.address, to: args.to, data: args.data }))
  const gasPrice = args.maxFeePerGas ?? (await publicClient.getGasPrice())
  const nonce = args.nonce ?? (await reserveNonce(args.account.address, () => publicClient.getTransactionCount({ address: args.account.address })))

  let serialized: `0x${string}`
  try {
    // Sign an EIP-1559 tx with the explicit chainId (from the DB network config),
    // so no hardcoded chain object is required and serialization is correct.
    serialized = await args.account.signTransaction!({
      to: args.to,
      data: args.data,
      value: args.value ?? 0n,
      gas,
      nonce,
      chainId: args.chainId,
      maxFeePerGas: gasPrice,
      maxPriorityFeePerGas: args.maxPriorityFeePerGas ?? gasPrice,
      type: 'eip1559',
    })
  } catch (err) {
    releaseNonce(args.account.address, nonce)
    throw err
  }

  if (relay) {
    try {
      const res = await fetch(relay.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_sendRawTransaction',
          params: [serialized],
        }),
      })
      const body = (await res.json()) as { result?: `0x${string}`; error?: { message: string } }
      if (!body.result) throw new Error(body.error?.message ?? 'Relay rejected transaction')
      commitNonce(args.account.address, nonce)
      return { hash: body.result, viaRelay: true }
    } catch (err) {
      releaseNonce(args.account.address, nonce)
      throw err
    }
  }

  try {
    const hash = await publicClient.sendRawTransaction({ serializedTransaction: serialized })
    commitNonce(args.account.address, nonce)
    return { hash, viaRelay: false }
  } catch (err) {
    releaseNonce(args.account.address, nonce)
    throw err
  }
}
