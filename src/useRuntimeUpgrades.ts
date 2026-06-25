import { ApiPromise, WsProvider } from '@polkadot/api'

const BLOCK_TIME = 12

export interface RuntimeUpgrade {
  block: number
  timestamp: number
  specVersion: number
  specName: string
  metadata?: any
  changeType?: 'added' | 'removed' | 'both' | 'none'
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString()
}

function formatRelative(ts: number): string {
  const diff = Date.now() - ts
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

export function formatUpgradeTimestamp(ts: number): string {
  return `${formatDate(ts)} (${formatRelative(ts)})`
}

export async function connect(wsUrl: string): Promise<ApiPromise> {
  const provider = new WsProvider(wsUrl)
  return ApiPromise.create({ provider })
}

export interface ChainInfo {
  block: number
  specVersion: number
  specName: string
  implName: string
}

export async function getChainInfo(api: ApiPromise): Promise<ChainInfo> {
  const block = ((await api.query.system.number()) as any).toNumber() as number
  return {
    block,
    specVersion: api.runtimeVersion.specVersion.toNumber(),
    specName: api.runtimeVersion.specName.toString(),
    implName: api.runtimeVersion.implName.toString(),
  }
}

export interface UpgradeResult {
  upgrades: RuntimeUpgrade[]
  effectiveDays: number
  statePruned: boolean
}

interface CachedResult {
  tipHex: string
  days: number
  upgrades: RuntimeUpgrade[]
  statePruned: boolean
  effectiveDays: number
  storedAt: number
}

function cacheKey(wsUrl: string): string {
  return `rt-upgrades-${btoa(wsUrl)}`
}

function setCached(wsUrl: string, tipHex: string, days: number, result: UpgradeResult): void {
  try {
    // Strip non-serializable metadata before storing
    const cleanUpgrades = result.upgrades.map(({ metadata: _, ...u }) => u)
    const data: CachedResult = {
      tipHex,
      days,
      upgrades: cleanUpgrades,
      statePruned: result.statePruned,
      effectiveDays: result.effectiveDays,
      storedAt: Date.now(),
    }
    localStorage.setItem(cacheKey(wsUrl), JSON.stringify(data))
  } catch {
    // localStorage full or unavailable
  }
}

function isPrunedError(err: unknown): boolean {
  const msg = (err as any)?.message || ''
  return msg.includes('State already discarded') || msg.includes('unknown Block')
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function findUpgrades(api: ApiPromise, daysBack: number, onProgress?: (progress: number) => void): Promise<UpgradeResult> {
  const hashCache = new Map<number, string>()
  let statePruned = false
  let resolvedBlocks = 0

  const getHash = async (block: number): Promise<string> => {
    const cached = hashCache.get(block)
    if (cached) return cached
    const hash = (await api.rpc.chain.getBlockHash(block)).toString()
    hashCache.set(block, hash)
    return hash
  }

  const readHex = async (block: number): Promise<string | null> => {
    try {
      const hash = await getHash(block)
      const at = await api.at(hash)
      return ((await at.query.system.lastRuntimeUpgrade()) as any).toHex() as string
    } catch (err) {
      if (isPrunedError(err)) return null
      throw err
    }
  }

  const findFirstAccessible = async (from: number, to: number): Promise<number> => {
    let low = from
    let high = to
    while (low < high) {
      const mid = (low + high) >> 1
      if ((await readHex(mid)) === null) {
        low = mid + 1
      } else {
        high = mid
      }
    }
    return high
  }

  const currentBlock = ((await api.query.system.number()) as any).toNumber()
  const blocksBack = Math.floor((daysBack * 86400) / BLOCK_TIME)
  const cutoffBlock = Math.max(0, currentBlock - blocksBack)
  const totalRange = currentBlock - cutoffBlock

  const boundaries: { block: number; hex: string }[] = []

  const report = () => {
    if (!onProgress) return
    if (totalRange <= 0) {
      onProgress(100)
      return
    }
    onProgress(Math.min(100, Math.round((resolvedBlocks / totalRange) * 100)))
  }

  const walk = async (low: number, high: number, lowHex: string, highHex: string): Promise<void> => {
    if (lowHex === highHex) {
      resolvedBlocks += high - low
      report()
      return
    }
    if (high - low <= 1) {
      resolvedBlocks += 1
      boundaries.push({ block: high, hex: highHex })
      report()
      return
    }
    const mid = Math.floor((low + high) / 2)
    const midHex = await readHex(mid)
    if (midHex === null) {
      statePruned = true
      const newLow = await findFirstAccessible(mid + 1, high)
      const newLowHex = await readHex(newLow)
      if (newLowHex === null) return
      await walk(newLow, high, newLowHex, highHex)
      resolvedBlocks += mid - low
      report()
      return
    }
    await walk(mid, high, midHex, highHex)
    await walk(low, mid, lowHex, midHex)
  }

  const lowHex = await readHex(cutoffBlock)
  const highHex = await readHex(currentBlock)

  if (highHex === null) {
    statePruned = true
    resolvedBlocks = totalRange
    report()
    return { upgrades: [], effectiveDays: 0, statePruned: true }
  }

  let effectiveCutoff = cutoffBlock

  if (lowHex === null) {
    statePruned = true
    const accessibleCutoff = await findFirstAccessible(cutoffBlock + 1, currentBlock)
    effectiveCutoff = accessibleCutoff
    const accessibleHex = await readHex(accessibleCutoff)
    if (accessibleHex === null || accessibleHex === highHex) {
      resolvedBlocks = totalRange
      report()
      const effectiveDays = Math.round(((currentBlock - effectiveCutoff) * BLOCK_TIME) / 86400)
      return { upgrades: [], effectiveDays, statePruned: true }
    }
    resolvedBlocks += accessibleCutoff - cutoffBlock
    await walk(accessibleCutoff, currentBlock, accessibleHex, highHex)
  } else if (lowHex === highHex) {
    resolvedBlocks = totalRange
    report()
    const effectiveDays = Math.round((totalRange * BLOCK_TIME) / 86400)
    return { upgrades: [], effectiveDays, statePruned: false }
  } else {
    await walk(cutoffBlock, currentBlock, lowHex, highHex)
  }

  // Sort newest first
  boundaries.sort((a, b) => b.block - a.block)

  const upgrades: RuntimeUpgrade[] = []
  for (const b of boundaries) {
    let specVersion = 0
    let specName = 'unknown'
    let timestamp = 0
    let metadata: any = undefined
    let changeType: 'added' | 'removed' | 'both' | 'none' = 'none'
    try {
      const hash = await getHash(b.block)
      const at = await api.at(hash)
      const prevHash = await getHash(b.block - 1)
      const atPrev = await api.at(prevHash)

      const info = (await at.query.system.lastRuntimeUpgrade()) as any
      const ts = ((await at.query.timestamp.now()) as any).toNumber() as number
      if (info.isSome) {
        specVersion = info.unwrap().specVersion.toNumber()
        specName = info.unwrap().specName.toString()
      }
      timestamp = ts
      metadata = (at as any).registry?.metadata

      // Quick change detection by comparing query pallet keys
      const newKeys = Object.keys(at.query).filter((k) => typeof at.query[k] === 'object')
      const oldKeys = Object.keys(atPrev.query).filter((k) => typeof atPrev.query[k] === 'object')
      const addedCount = newKeys.filter((k) => !oldKeys.includes(k)).length
      const removedCount = oldKeys.filter((k) => !newKeys.includes(k)).length
      if (addedCount > 0 && removedCount > 0) changeType = 'both'
      else if (addedCount > 0) changeType = 'added'
      else if (removedCount > 0) changeType = 'removed'
    } catch (err) {
      throw new Error(`Failed to read runtime upgrade details at block ${b.block}: ${errorMessage(err)}`)
    }
    upgrades.push({ block: b.block, timestamp, specVersion, specName, metadata, changeType })
  }

  resolvedBlocks = totalRange
  report()
  const effectiveDays = Math.round(((currentBlock - effectiveCutoff) * BLOCK_TIME) / 86400)
  return { upgrades, effectiveDays, statePruned }
}

export async function getTipHex(api: ApiPromise): Promise<string> {
  return ((await api.query.system.lastRuntimeUpgrade()) as any).toHex() as string
}

export async function fetchUpgradesWithCache(
  api: ApiPromise,
  wsUrl: string,
  days: number,
  onProgress?: (progress: number) => void,
): Promise<UpgradeResult> {
  const tipHex = await getTipHex(api)

  try {
    const raw = localStorage.getItem(cacheKey(wsUrl))
    if (raw) {
      const cached: CachedResult = JSON.parse(raw)
      if (cached.tipHex === tipHex && cached.days === days) {
        // Invalidate old caches missing changeType
        const hasChangeType = cached.upgrades.every((u) => u.changeType !== undefined)
        if (hasChangeType) {
          return { upgrades: cached.upgrades, statePruned: cached.statePruned, effectiveDays: cached.effectiveDays }
        }
      }
    }
  } catch {
    // corrupt cache, fall through to scan
  }

  const result = await findUpgrades(api, days, onProgress)
  setCached(wsUrl, tipHex, days, result)
  return result
}

export interface PalletDiff {
  added: { name: string; index: number }[]
  removed: { name: string; index: number }[]
  previousCount: number
  currentCount: number
  previousPallets: { name: string; index: number }[]
  currentPallets: { name: string; index: number }[]
  oldStorage: string[]
  newStorage: string[]
  oldConstants: string[]
  newConstants: string[]
  oldExtrinsics: string[]
  newExtrinsics: string[]
  addedStorage: string[]
  removedStorage: string[]
  addedConstants: string[]
  removedConstants: string[]
  addedExtrinsics: string[]
  removedExtrinsics: string[]
}

export async function comparePallets(api: ApiPromise, block: number, newMeta?: any): Promise<PalletDiff> {
  try {
    const [newHash, oldHash] = await Promise.all([api.rpc.chain.getBlockHash(block), api.rpc.chain.getBlockHash(Math.max(0, block - 1))])

    const atOld = await api.at(oldHash)
    const oldMeta = (atOld as any).registry?.metadata

    // Use provided metadata or fetch via api.at
    const atNew = newMeta ? null : await api.at(newHash)
    const resolvedNewMeta = newMeta || (atNew as any)?.registry?.metadata

    const getPallets = (at: any, meta: any): { name: string; index: number }[] => {
      if (meta?.pallets) {
        return meta.pallets.map((p: any) => {
          const json = p.toJSON?.() || p
          return { name: String(json.name).toLowerCase(), index: Number(json.index) }
        })
      }
      const names = new Map<string, number>()
      let idx = 0
      for (const key of Object.keys(at.query || {})) {
        if (at.query[key] && typeof at.query[key] === 'object' && !names.has(key)) names.set(key, idx++)
      }
      for (const key of Object.keys(at.consts || {})) {
        if (at.consts[key] && typeof at.consts[key] === 'object' && !names.has(key)) names.set(key, idx++)
      }
      for (const key of Object.keys(at.tx || {})) {
        if (at.tx[key] && typeof at.tx[key] === 'object' && !names.has(key)) names.set(key, idx++)
      }
      return [...names.entries()].map(([name, i]) => ({ name, index: i }))
    }

    const getEntries = (at: any, meta: any, section: string): string[] => {
      if (meta?.pallets) {
        const entries: string[] = []
        for (const p of meta.pallets) {
          const json = p.toJSON?.() || p
          const palletName = String(json.name).toLowerCase()
          const items = section === 'query' ? json.storage?.items : json.constants
          if (items) {
            for (const item of items) {
              entries.push(`${palletName}.${String(item.name).toLowerCase()}`)
            }
          }
        }
        return entries
      }
      const entries: string[] = []
      const obj = at?.[section]
      if (!obj) return entries
      for (const pallet of Object.keys(obj)) {
        if (!obj[pallet] || typeof obj[pallet] !== 'object') continue
        for (const item of Object.keys(obj[pallet])) {
          entries.push(`${pallet}.${item}`)
        }
      }
      return entries
    }

    const getExtrinsics = (meta: any): string[] => {
      const ext: string[] = []
      if (!meta?.pallets || !meta?.lookup) return ext
      for (const p of meta.pallets) {
        const json = p.toJSON?.() || p
        const callsId = json.calls?.type ?? json.calls ?? null
        if (callsId != null) {
          try {
            const siType = meta.lookup.getSiType(callsId)
            const variants = siType?.def?.asVariant?.variants
            if (variants) {
              for (const v of variants) {
                ext.push(`${String(json.name).toLowerCase()}.${String(v.name).toLowerCase()}`)
              }
            }
          } catch {
            // skip unreadable types
          }
        }
      }
      return ext
    }

    const newPallets = getPallets(atNew, resolvedNewMeta)
    const oldPallets = getPallets(atOld, oldMeta)
    const newStorage = getEntries(atNew, resolvedNewMeta, 'query')
    const oldStorage = getEntries(atOld, oldMeta, 'query')
    const newConsts = getEntries(atNew, resolvedNewMeta, 'consts')
    const oldConsts = getEntries(atOld, oldMeta, 'consts')
    const newExt = resolvedNewMeta ? getExtrinsics(resolvedNewMeta) : []
    const oldExt = oldMeta ? getExtrinsics(oldMeta) : []

    const oldNames = new Set(oldPallets.map((p) => p.name))
    const newNames = new Set(newPallets.map((p) => p.name))
    const oldStorageSet = new Set(oldStorage)
    const newStorageSet = new Set(newStorage)
    const oldConstsSet = new Set(oldConsts)
    const newConstsSet = new Set(newConsts)
    const oldExtSet = new Set(oldExt)
    const newExtSet = new Set(newExt)

    return {
      added: newPallets.filter((p) => !oldNames.has(p.name)),
      removed: oldPallets.filter((p) => !newNames.has(p.name)),
      previousCount: oldPallets.length,
      currentCount: newPallets.length,
      previousPallets: oldPallets,
      currentPallets: newPallets,
      oldStorage,
      newStorage,
      oldConstants: oldConsts,
      newConstants: newConsts,
      oldExtrinsics: oldExt,
      newExtrinsics: newExt,
      addedStorage: newStorage.filter((s) => !oldStorageSet.has(s)),
      removedStorage: oldStorage.filter((s) => !newStorageSet.has(s)),
      addedConstants: newConsts.filter((c) => !oldConstsSet.has(c)),
      removedConstants: oldConsts.filter((c) => !newConstsSet.has(c)),
      addedExtrinsics: newExt.filter((e) => !oldExtSet.has(e)),
      removedExtrinsics: oldExt.filter((e) => !newExtSet.has(e)),
    }
  } catch (err) {
    throw new Error(`Failed to compare pallets at block ${block}: ${errorMessage(err)}`)
  }
}
