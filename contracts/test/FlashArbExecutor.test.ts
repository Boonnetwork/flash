import { expect } from 'chai'
import { ethers } from 'hardhat'
import { loadFixture } from '@nomicfoundation/hardhat-toolbox/network-helpers'

const DexType = { UNISWAP_V2: 0, UNISWAP_V3: 1, SOLIDLY: 2, EXTERNAL: 3 }
const ProviderKind = { BALANCER_V2: 0, AAVE_V3: 1 }

async function deployFixture() {
  const [owner, other] = await ethers.getSigners()

  const Token = await ethers.getContractFactory('ERC20Mock')
  const weth = await Token.deploy('Wrapped Ether', 'WETH', 18)
  const usdc = await Token.deploy('USD Coin', 'USDC', 18)

  const Executor = await ethers.getContractFactory('FlashArbExecutor')
  const executor = await Executor.deploy(owner.address)

  const Router = await ethers.getContractFactory('MockUniswapV2Router')
  const routerA = await Router.deploy()
  const routerB = await Router.deploy()

  const Vault = await ethers.getContractFactory('MockBalancerVault')
  const vault = await Vault.deploy(await weth.getAddress(), 0) // fee-less for happy path

  // Fund the vault with WETH to lend out.
  await weth.mint(await vault.getAddress(), ethers.parseEther('1000'))
  // Fund routers with the tokens they pay out.
  await usdc.mint(await routerA.getAddress(), ethers.parseEther('10000000'))
  await weth.mint(await routerB.getAddress(), ethers.parseEther('2000'))

  // Router A: WETH -> USDC at 2000 USDC per WETH (cheap).
  await routerA.setRate(await weth.getAddress(), await usdc.getAddress(), 2000n * 10n ** 18n)
  // Router B: USDC -> WETH at 0.0006 WETH per USDC (i.e. 1666.67 USDC per WETH, dear).
  await routerB.setRate(await usdc.getAddress(), await weth.getAddress(), 6n * 10n ** 14n)

  return { owner, other, weth, usdc, executor, routerA, routerB, vault }
}

describe('FlashArbExecutor', () => {
  const buildSteps = async (routerA: any, routerB: any, weth: any, usdc: any) => [
    {
      dexType: DexType.UNISWAP_V2,
      router: await routerA.getAddress(),
      tokenIn: await weth.getAddress(),
      tokenOut: await usdc.getAddress(),
      fee: 0,
      stable: false,
      extraData: '0x',
      amountOutMin: 0,
    },
    {
      dexType: DexType.UNISWAP_V2,
      router: await routerB.getAddress(),
      tokenIn: await usdc.getAddress(),
      tokenOut: await weth.getAddress(),
      fee: 0,
      stable: false,
      extraData: '0x',
      amountOutMin: 0,
    },
  ]

  it('runs a two-hop arbitrage and returns profit', async () => {
    const { weth, usdc, executor, routerA, routerB, vault } = await loadFixture(deployFixture)

    const loanAmount = ethers.parseEther('1')
    const steps = await buildSteps(routerA, routerB, weth, usdc)

    // Collateral of ~1000 WETH isn't available; use a 1 WETH loan.
    // 1 WETH -> 2000 USDC -> 1.2 WETH => 0.2 WETH profit before repayment.
    const before = await weth.balanceOf(await executor.getAddress())
    await executor.executeArbitrage(
      ProviderKind.BALANCER_V2,
      await vault.getAddress(),
      await weth.getAddress(),
      loanAmount,
      0n,
      steps,
    )
    const after = await weth.balanceOf(await executor.getAddress())
    expect(after - before).to.equal(ethers.parseEther('0.2'))
  })

  it('reverts when minProfit is not met', async () => {
    const { weth, usdc, executor, routerA, routerB, vault } = await loadFixture(deployFixture)
    const steps = await buildSteps(routerA, routerB, weth, usdc)

    await expect(
      executor.executeArbitrage(
        ProviderKind.BALANCER_V2,
        await vault.getAddress(),
        await weth.getAddress(),
        ethers.parseEther('1'),
        ethers.parseEther('1000'), // impossible
        steps,
      ),
    ).to.be.revertedWithCustomError(executor, 'InsufficientProfit')
  })

  it('reverts when the spread disappears', async () => {
    const { weth, usdc, executor, routerA, routerB, vault } = await loadFixture(deployFixture)
    const steps = await buildSteps(routerA, routerB, weth, usdc)

    // Zero out the sell leg: round trip returns only the loaned 1 WETH.
    await routerB.setRate(await usdc.getAddress(), await weth.getAddress(), 0)

    await expect(
      executor.executeArbitrage(
        ProviderKind.BALANCER_V2,
        await vault.getAddress(),
        await weth.getAddress(),
        ethers.parseEther('1'),
        0n,
        steps,
      ),
    ).to.be.revertedWithCustomError(executor, 'InsufficientProfit')
  })

  it('rejects routes that do not start or end with the loan token', async () => {
    const { weth, usdc, executor, routerA, vault } = await loadFixture(deployFixture)

    const badSteps = [
      {
        dexType: DexType.UNISWAP_V2,
        router: await routerA.getAddress(),
        tokenIn: await usdc.getAddress(), // should be WETH
        tokenOut: await weth.getAddress(),
        fee: 0,
        stable: false,
        extraData: '0x',
        amountOutMin: 0,
      },
    ]

    await expect(
      executor.executeArbitrage(
        ProviderKind.BALANCER_V2,
        await vault.getAddress(),
        await weth.getAddress(),
        ethers.parseEther('1'),
        0n,
        badSteps,
      ),
    ).to.be.revertedWithCustomError(executor, 'RouteStartMismatch')
  })

  it('rejects empty step arrays', async () => {
    const { weth, executor, vault } = await loadFixture(deployFixture)
    await expect(
      executor.executeArbitrage(
        ProviderKind.BALANCER_V2,
        await vault.getAddress(),
        await weth.getAddress(),
        ethers.parseEther('1'),
        0n,
        [],
      ),
    ).to.be.revertedWithCustomError(executor, 'NoSteps')
  })

  it('only owner can execute or pause', async () => {
    const { other, weth, executor, vault } = await loadFixture(deployFixture)
    await expect(executor.connect(other).setPaused(true)).to.be.revertedWithCustomError(
      executor,
      'NotOwner',
    )
    await expect(
      executor
        .connect(other)
        .executeArbitrage(ProviderKind.BALANCER_V2, await vault.getAddress(), await weth.getAddress(), 1n, 0n, []),
    ).to.be.revertedWithCustomError(executor, 'NotOwner')
  })

  it('blocks execution while paused', async () => {
    const { weth, executor, vault } = await loadFixture(deployFixture)
    await executor.setPaused(true)
    await expect(
      executor.executeArbitrage(ProviderKind.BALANCER_V2, await vault.getAddress(), await weth.getAddress(), 1n, 0n, []),
    ).to.be.revertedWithCustomError(executor, 'Paused')
  })

  it('reverts if a non-provider calls the flash-loan callback', async () => {
    const { other, weth, executor } = await loadFixture(deployFixture)
    await expect(
      executor
        .connect(other)
        .receiveFlashLoan(
          [await weth.getAddress()],
          [1n],
          [0n],
          ethers.AbiCoder.defaultAbiCoder().encode(['tuple(uint8,address,address,address,uint24,bool,bytes,uint256)[]', 'uint256', 'uint256'], [[], 0n, 0n]),
        ),
    ).to.be.revertedWithCustomError(executor, 'NotProvider')
  })

  it('owner can withdraw stuck tokens and ETH', async () => {
    const { owner, weth, executor } = await loadFixture(deployFixture)
    await weth.mint(await executor.getAddress(), 123n)
    await executor.withdrawToken(await weth.getAddress(), 123n, owner.address)
    expect(await weth.balanceOf(owner.address)).to.equal(123n)

    await owner.sendTransaction({ to: await executor.getAddress(), value: 1n })
    await executor.withdrawETH(1n, owner.address)
  })
})
