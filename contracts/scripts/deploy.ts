import { ethers } from 'hardhat'

async function main() {
  const [deployer] = await ethers.getSigners()
  console.log('Deploying FlashArbExecutor from:', deployer.address)

  const Executor = await ethers.getContractFactory('FlashArbExecutor')
  const executor = await Executor.deploy(deployer.address)
  await executor.waitForDeployment()

  const addr = await executor.getAddress()
  console.log('✅ FlashArbExecutor deployed to:', addr)
  console.log('   Owner:', deployer.address)
  console.log('')
  console.log('Paste this address into the Dashboard → Network → Executor Address')
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
