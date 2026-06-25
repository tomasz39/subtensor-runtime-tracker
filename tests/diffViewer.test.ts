import { describe, expect, it } from 'bun:test'
import { create } from 'jsondiffpatch'

const diffPatcher = create({
  arrays: { detectMove: false },
  textDiff: { minLength: Number.MAX_VALUE } as any,
})

describe('jsondiffpatch delta structure', () => {
  it('detects removed property as [oldValue, 0, 0]', () => {
    const oldState = { pallets: { registry: 'registry', system: 'system' } }
    const newState = { pallets: { system: 'system' } }
    const delta = diffPatcher.diff(oldState, newState)

    expect(delta).not.toBeNull()
    expect(delta.pallets).toBeDefined()
    // Removed property: [oldValue, 0, 0]
    expect(delta.pallets.registry).toEqual(['registry', 0, 0])
    // System is unchanged — should not appear in delta
    expect(delta.pallets.system).toBeUndefined()
  })

  it('detects added property as [newValue]', () => {
    const oldState = { pallets: { system: 'system' } }
    const newState = { pallets: { system: 'system', limitOrders: 'limitOrders' } }
    const delta = diffPatcher.diff(oldState, newState)

    expect(delta).not.toBeNull()
    expect(delta.pallets).toBeDefined()
    expect(delta.pallets.limitOrders).toEqual(['limitOrders'])
    expect(delta.pallets.system).toBeUndefined()
  })

  it('detects both added and removed in a realistic diff', () => {
    const oldState = {
      pallets: { system: 'system', registry: 'registry', balances: 'balances' },
      extrinsics: {
        Registry_set_identity: 'Registry_set_identity',
        Registry_clear_identity: 'Registry_clear_identity',
        System_remark: 'System_remark',
      },
    }
    const newState = {
      pallets: { system: 'system', balances: 'balances', limitOrders: 'limitOrders' },
      extrinsics: {
        SubtensorModule_set_tempo: 'SubtensorModule_set_tempo',
        System_remark: 'System_remark',
      },
    }
    const delta = diffPatcher.diff(oldState, newState)

    // Pallet removed
    expect(delta.pallets.registry).toEqual(['registry', 0, 0])
    // Pallet added
    expect(delta.pallets.limitOrders).toEqual(['limitOrders'])
    // Extrinsic removed
    expect(delta.extrinsics.Registry_set_identity).toEqual(['Registry_set_identity', 0, 0])
    // Extrinsic added
    expect(delta.extrinsics.SubtensorModule_set_tempo).toEqual(['SubtensorModule_set_tempo'])
    // Unchanged items are NOT in delta
    expect(delta.pallets.system).toBeUndefined()
    expect(delta.extrinsics?.System_remark).toBeUndefined()
  })

  it('empty delta for identical states', () => {
    const state = { pallets: { a: 'a', b: 'b' }, storage: { 'a.x': 'a.x' } }
    const delta = diffPatcher.diff(state, { ...state })
    expect(delta).toBeUndefined()
  })
})
