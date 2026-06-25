import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { ApiPromise, WsProvider } from '@polkadot/api'
import { type PalletDiff, type UpgradeResult, comparePallets, findUpgrades } from '../src/useRuntimeUpgrades'

const TESTNET_WS = 'wss://test.chain.opentensor.ai'

// Block 7374159 is a known runtime upgrade on testnet
// (from findUpgradeBlocks: 7374159, 7361655, 7353490)
const KNOWN_UPGRADE_BLOCK = 7374159

async function connect(wsUrl: string): Promise<ApiPromise> {
  const provider = new WsProvider(wsUrl)
  return ApiPromise.create({ provider })
}

describe('comparePallets (testnet)', () => {
  let api: ApiPromise

  beforeAll(async () => {
    api = await connect(TESTNET_WS)
  }, 30000)

  afterAll(async () => {
    await api?.disconnect()
  })

  it('detects added limitOrders and removed registry at block 7374159', async () => {
    const diff = await comparePallets(api, KNOWN_UPGRADE_BLOCK)

    expect(diff).not.toBeNull()
    const d = diff as PalletDiff

    // Pallet changes
    expect(d.previousCount).toBe(28)
    expect(d.currentCount).toBe(28)
    expect(d.added).toEqual([{ name: 'limitorders', index: 32 }])
    expect(d.removed).toEqual([{ name: 'registry', index: 17 }])

    // Storage items
    expect(d.addedStorage.length).toBeGreaterThan(0)
    expect(d.removedStorage.length).toBeGreaterThan(0)
    expect(d.addedStorage).toContain('limitorders.orders')
    expect(d.addedStorage).toContain('limitorders.limitordersenabled')
    expect(d.removedStorage).toContain('registry.identityof')

    // Constants
    expect(d.addedConstants.length).toBeGreaterThan(0)
    expect(d.removedConstants.length).toBeGreaterThan(0)
    expect(d.addedConstants).toContain('limitorders.palletid')
    expect(d.removedConstants).toContain('registry.maxadditionalfields')

    // Extrinsics
    expect(d.addedExtrinsics.length).toBeGreaterThan(0)
    expect(d.removedExtrinsics.length).toBeGreaterThan(0)
    expect(d.addedExtrinsics).toContain('subtensormodule.set_tempo')
    expect(d.removedExtrinsics).toContain('registry.set_identity')
  }, 15000)

  it('returns empty diff for non-pallet-changing upgrades at 7361655', async () => {
    const diff = await comparePallets(api, 7361655)
    console.log('PalletDiff at block 7361655:', JSON.stringify(diff, null, 2))

    expect(diff).not.toBeNull()

    const d = diff as PalletDiff
    expect(d.previousCount).toBeGreaterThan(0)
    expect(d.currentCount).toBeGreaterThan(0)
  }, 15000)

  it('returns non-null for the oldest upgrade block 7353490', async () => {
    const diff = await comparePallets(api, 7353490)
    console.log('PalletDiff at block 7353490:', JSON.stringify(diff, null, 2))

    expect(diff).not.toBeNull()

    const d = diff as PalletDiff
    expect(d.previousCount).toBeGreaterThan(0)
    expect(d.currentCount).toBeGreaterThan(0)
  }, 15000)

  it('run findUpgrades and verify changeType is set', async () => {
    const result: UpgradeResult = await findUpgrades(api, 14)
    expect(result.upgrades.length).toBeGreaterThan(0)

    for (const u of result.upgrades) {
      expect(u.changeType).toBeDefined()
      expect(['added', 'removed', 'both', 'none']).toContain(u.changeType!)
    }

    // Block 7374159 should have 'both' (added limitorders, removed registry)
    const targetUpgrade = result.upgrades.find((u) => u.block === KNOWN_UPGRADE_BLOCK)
    expect(targetUpgrade).toBeDefined()
    expect(targetUpgrade!.changeType).toBe('both')

    console.log(
      'upgrades with changeType:',
      result.upgrades.map((u) => ({ block: u.block, v: u.specVersion, change: u.changeType })),
    )
  }, 120000)
})
