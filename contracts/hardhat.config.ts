import { HardhatUserConfig } from 'hardhat/config'
import '@nomicfoundation/hardhat-toolbox'
import * as dotenv from 'dotenv'

dotenv.config()

const PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY ?? ''
const accounts = PRIVATE_KEY ? [PRIVATE_KEY] : []

const config: HardhatUserConfig = {
  solidity: {
    version: '0.8.24',
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
    },
  },
  networks: {
    base: {
      url: process.env.BASE_RPC_URL ?? 'https://mainnet.base.org',
      chainId: 8453,
      accounts,
    },
    arbitrum: {
      url: process.env.ARBITRUM_RPC_URL ?? 'https://arb1.arbitrum.io/rpc',
      chainId: 42161,
      accounts,
    },
  },
}

export default config
