import { Router } from 'express'
import { isAddress, getAddress } from 'viem'
import { prisma } from '../db'
import { config } from '../config'
import { requireAuth, type AuthedRequest } from './auth'
import { rateLimit } from '../lib/rateLimit'
import { RpcPool } from '../services/rpcManager'
import { QuoteFetcher } from '../services/quoteFetcher'
import { discoverPairs } from '../services/pairDiscovery'
import { setWalletPrivateKey, hasWallet, clearWallet } from '../services/wallet'
import { engineManager } from '../services/engineManager'

// ---------------------------------------------------------------------------
// CRUD API for every dynamic model + bot control. All routes require auth.
// ---------------------------------------------------------------------------

export const api = Router()
api.use(requireAuth)

// ----------------------------- Networks -----------------------------------

api.get('/networks', async (_req, res) => {
  res.json(await prisma.network.findMany({ include: { rpcEndpoints: true, relays: true, botConfig: true } }))
})

api.post('/networks', async (req, res) => {
  const { name, chainId, explorerUrl, flashLoanVault, flashLoanKind } = req.body
  if (!name || !chainId) return res.status(400).json({ error: 'name and chainId required' })
  try {
    const n = await prisma.network.create({
      data: { name, chainId: Number(chainId), explorerUrl, flashLoanVault, flashLoanKind: flashLoanKind ?? 'BALANCER_V2' },
    })
    await prisma.botConfig.create({ data: { networkId: n.id } })
    res.json(n)
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
})

api.patch('/networks/:id', async (req, res) => {
  const { name, chainId, explorerUrl, flashLoanVault, flashLoanKind, executorAddress, l1FeeOracle, isActive } = req.body
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ name, chainId, explorerUrl, flashLoanVault, flashLoanKind, executorAddress, l1FeeOracle })) {
    if (v !== undefined) data[k] = v
  }

  // Persist the update FIRST; only touch global state if it succeeds.
  let updated
  try {
    updated = await prisma.network.update({ where: { id: req.params.id }, data })
  } catch (e) {
    return res.status(400).json({ error: (e as Error).message })
  }

  if (isActive === true) {
    // Switching active network: deactivate others and stop the current engine
    // only after the target update has been validated and committed.
    engineManager.stop()
    await prisma.network.updateMany({ data: { isActive: false } })
    updated = await prisma.network.update({ where: { id: req.params.id }, data: { isActive: true } })
  }
  res.json(updated)
})

api.delete('/networks/:id', async (req, res) => {
  await prisma.network.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

// ----------------------------- RPCs ---------------------------------------

api.post('/networks/:id/rpcs', async (req, res) => {
  const { label, url, kind, isPaid } = req.body
  if (!label || !url) return res.status(400).json({ error: 'label and url required' })
  try { new URL(url) } catch { return res.status(400).json({ error: 'url must be a valid http/https URL' }) }
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return res.status(400).json({ error: 'url must use http or https' })
  }
  res.json(
    await prisma.rpcEndpoint.create({
      data: { networkId: req.params.id, label, url, kind: kind === 'WEBSOCKET' ? 'WEBSOCKET' : 'HTTP', isPaid: Boolean(isPaid) },
    }),
  )
})

api.patch('/rpcs/:id', async (req, res) => {
  const { label, url, kind, isPaid, isActive } = req.body
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ label, url, kind, isPaid })) if (v !== undefined) data[k] = v
  if (isActive !== undefined) {
    const rpc = await prisma.rpcEndpoint.findUnique({ where: { id: req.params.id } })
    if (rpc) {
      if (isActive) await prisma.rpcEndpoint.updateMany({ where: { networkId: rpc.networkId }, data: { isActive: false } })
      data.isActive = isActive
    }
  }
  res.json(await prisma.rpcEndpoint.update({ where: { id: req.params.id }, data }))
})

api.delete('/rpcs/:id', async (req, res) => {
  await prisma.rpcEndpoint.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

api.post('/networks/:id/rpcs/ping', async (req, res) => {
  const pool = new RpcPool()
  await pool.load(req.params.id)
  res.json(await pool.pingAll())
})

// ----------------------------- Relays -------------------------------------

api.post('/networks/:id/relays', async (req, res) => {
  const { name, url } = req.body
  if (!name || !url) return res.status(400).json({ error: 'name and url required' })
  try { new URL(url) } catch { return res.status(400).json({ error: 'url must be a valid http/https URL' }) }
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    return res.status(400).json({ error: 'url must use http or https' })
  }
  res.json(await prisma.privateRelay.create({ data: { networkId: req.params.id, name, url } }))
})

api.patch('/relays/:id', async (req, res) => {
  const { name, url, isEnabled } = req.body
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ name, url, isEnabled })) if (v !== undefined) data[k] = v
  if (isEnabled === true) {
    const relay = await prisma.privateRelay.findUnique({ where: { id: req.params.id } })
    if (relay) await prisma.privateRelay.updateMany({ where: { networkId: relay.networkId }, data: { isEnabled: false } })
  }
  res.json(await prisma.privateRelay.update({ where: { id: req.params.id }, data }))
})

api.delete('/relays/:id', async (req, res) => {
  await prisma.privateRelay.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

// ----------------------------- DEXs ---------------------------------------

api.get('/networks/:id/dexs', async (req, res) => {
  res.json(await prisma.dex.findMany({ where: { networkId: req.params.id } }))
})

api.post('/networks/:id/dexs', async (req, res) => {
  const { name, protocol, router, factory, quoter, feeBps } = req.body
  if (!name || !protocol || !router || !factory) {
    return res.status(400).json({ error: 'name, protocol, router, factory required' })
  }
  if (!isAddress(router) || !isAddress(factory)) return res.status(400).json({ error: 'router/factory must be valid addresses' })
  try {
    res.json(
      await prisma.dex.create({
        data: {
          networkId: req.params.id,
          name,
          protocol,
          router: getAddress(router).toLowerCase(),
          factory: getAddress(factory).toLowerCase(),
          quoter,
          feeBps: Number(feeBps ?? 30),
        },
      }),
    )
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
})

api.patch('/dexs/:id', async (req, res) => {
  const { name, protocol, router, factory, quoter, feeBps, isActive } = req.body
  if (router !== undefined && !isAddress(router)) return res.status(400).json({ error: 'router must be a valid address' })
  if (factory !== undefined && !isAddress(factory)) return res.status(400).json({ error: 'factory must be a valid address' })
  if (quoter !== undefined && quoter !== '' && !isAddress(quoter)) return res.status(400).json({ error: 'quoter must be a valid address' })
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ name, protocol, quoter, feeBps, isActive })) if (v !== undefined) data[k] = v
  if (router) data.router = getAddress(router).toLowerCase()
  if (factory) data.factory = getAddress(factory).toLowerCase()
  res.json(await prisma.dex.update({ where: { id: req.params.id }, data }))
})

api.delete('/dexs/:id', async (req, res) => {
  await prisma.dex.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

// ----------------------------- Tokens -------------------------------------

api.get('/networks/:id/tokens', async (req, res) => {
  res.json(await prisma.token.findMany({ where: { networkId: req.params.id } }))
})

api.post('/networks/:id/tokens', async (req, res) => {
  const { address } = req.body
  if (!address || !isAddress(address)) return res.status(400).json({ error: 'valid address required' })
  const network = await prisma.network.findUnique({ where: { id: req.params.id } })
  if (!network) return res.status(404).json({ error: 'network not found' })

  // Fetch symbol/decimals from the chain via the primary RPC.
  const pool = new RpcPool()
  await pool.load(req.params.id)
  const quoter = new QuoteFetcher(pool.client())
  try {
    const meta = await quoter.fetchTokenMetadata(getAddress(address))
    const token = await prisma.token.upsert({
      where: { networkId_address: { networkId: req.params.id, address: meta.address } },
      create: { networkId: req.params.id, address: meta.address, symbol: meta.symbol, name: meta.name, decimals: meta.decimals },
      update: { symbol: meta.symbol, name: meta.name, decimals: meta.decimals },
    })
    res.json(token)
  } catch (e) {
    res.status(400).json({ error: `Could not read token from chain: ${(e as Error).message}` })
  }
})

api.patch('/tokens/:id', async (req, res) => {
  const { isActive, symbol } = req.body
  const data: Record<string, unknown> = {}
  if (isActive !== undefined) data.isActive = isActive
  if (symbol !== undefined) data.symbol = symbol
  res.json(await prisma.token.update({ where: { id: req.params.id }, data }))
})

api.delete('/tokens/:id', async (req, res) => {
  await prisma.token.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

// ----------------------------- Pairs --------------------------------------

api.get('/networks/:id/pairs', async (req, res) => {
  res.json(
    await prisma.tradingPair.findMany({
      where: { networkId: req.params.id },
      include: { tokenIn: true, tokenOut: true, dex: true },
    }),
  )
})

api.post('/networks/:id/pairs', async (req, res) => {
  const { dexId, tokenInId, tokenOutId, feeBps, isStable } = req.body
  if (!dexId || !tokenInId || !tokenOutId) return res.status(400).json({ error: 'dexId, tokenInId, tokenOutId required' })
  try {
    res.json(
      await prisma.tradingPair.create({
        data: { networkId: req.params.id, dexId, tokenInId, tokenOutId, feeBps: Number(feeBps ?? 30), isStable: Boolean(isStable) },
        include: { tokenIn: true, tokenOut: true, dex: true },
      }),
    )
  } catch (e) {
    res.status(400).json({ error: 'pair already exists or invalid ids' })
  }
})

api.post('/networks/:id/pairs/discover', async (req, res) => {
  const maxTokens = Number(req.body?.maxTokens ?? 30)
  if (!Number.isFinite(maxTokens) || maxTokens < 1 || maxTokens > 100) {
    return res.status(400).json({ error: 'maxTokens must be an integer between 1 and 100' })
  }
  const pool = new RpcPool()
  await pool.load(req.params.id)
  const result = await discoverPairs(pool.client(), req.params.id, { maxTokens })
  res.json(result)
})

api.patch('/pairs/:id', async (req, res) => {  const { isActive, feeBps, isStable } = req.body
  const data: Record<string, unknown> = {}
  for (const [k, v] of Object.entries({ isActive, feeBps, isStable })) if (v !== undefined) data[k] = v
  res.json(await prisma.tradingPair.update({ where: { id: req.params.id }, data }))
})

api.delete('/pairs/:id', async (req, res) => {
  await prisma.tradingPair.delete({ where: { id: req.params.id } })
  res.json({ ok: true })
})

// ----------------------------- Config & bot -------------------------------

api.get('/networks/:id/config', async (req, res) => {
  res.json(await prisma.botConfig.findUnique({ where: { networkId: req.params.id } }))
})

api.patch('/networks/:id/config', async (req, res) => {
  const allowed = ['dryRun', 'simulationOnly', 'minProfitUsd', 'maxGasPriceGwei', 'maxSlippageBps', 'maxHops', 'tradeSizeWei', 'cooldownMs'] as const
  const data: Record<string, unknown> = {}
  for (const k of allowed) if (req.body[k] !== undefined) data[k] = req.body[k]
  const updated = await prisma.botConfig.update({ where: { networkId: req.params.id }, data })
  // Push the new settings into the running engine so dryRun/thresholds apply
  // immediately instead of only after a restart.
  if (engineManager.networkId() === req.params.id) await engineManager.reloadActive()
  res.json(updated)
})

api.post('/networks/:id/start', rateLimit({ windowMs: 10_000, max: 20 }), async (req, res) => {
  try {
    await engineManager.start(req.params.id)
    res.json({ ok: true, running: true })
  } catch (e) {
    res.status(400).json({ error: (e as Error).message })
  }
})

api.post('/networks/:id/stop', async (_req, res) => {
  engineManager.stop()
  res.json({ ok: true, running: false })
})

api.get('/status', async (_req, res) => {
  res.json({
    running: engineManager.isRunning(),
    networkId: engineManager.networkId(),
    latency: engineManager.latency(),
  })
})

api.get('/networks/:id/trades', async (req, res) => {
  res.json(
    await prisma.tradeLog.findMany({
      where: { networkId: req.params.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  )
})

// ----------------------------- Settings -----------------------------------

api.get('/settings', async (_req, res) => {
  const rows = await prisma.setting.findMany({ where: { key: { not: 'wallet.privateKey' } } })
  res.json(Object.fromEntries(rows.map((r) => [r.key, r.value])))
})

api.put('/settings/:key', async (req, res) => {
  const key = req.params.key
  if (key === 'wallet.privateKey') return res.status(400).json({ error: 'reserved key' })
  const value = String(req.body?.value ?? '')
  if (!value) {
    await prisma.setting.deleteMany({ where: { key } })
    return res.json({ ok: true })
  }
  res.json(await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } }))
})

// ----------------------------- Wallet -------------------------------------

api.get('/wallet', async (_req, res) => {
  res.json({ configured: await hasWallet() })
})

api.post('/wallet', async (req, res) => {
  const { privateKey } = req.body
  if (typeof privateKey !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    return res.status(400).json({ error: 'privateKey must be a 0x-prefixed 32-byte hex string' })
  }
  if (!config.walletEncryptionKey) {
    return res.status(400).json({ error: 'WALLET_ENCRYPTION_KEY is not set in the backend .env' })
  }
  try {
    await setWalletPrivateKey(privateKey)
    res.json({ ok: true, configured: true })
  } catch (e) {
    res.status(500).json({ error: (e as Error).message })
  }
})

api.delete('/wallet', async (_req, res) => {
  await clearWallet()
  res.json({ ok: true, configured: false })
})
