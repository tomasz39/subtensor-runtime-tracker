import { SettingOutlined } from '@ant-design/icons'
import type { ApiPromise } from '@polkadot/api'
import { Alert, Card, ConfigProvider, InputNumber, Space, Spin, Typography, theme } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RuntimeDiffViewer, palletDiffToState } from './RuntimeDiffViewer'
import { comparePallets, connect, fetchUpgradesWithCache, getChainInfo } from './useRuntimeUpgrades'
import type { ChainInfo, PalletDiff, RuntimeUpgrade } from './useRuntimeUpgrades'

const TESTNET_WS = 'wss://test.chain.opentensor.ai'
const MAINNET_WS = 'wss://bittensor-finney.api.onfinality.io/public-ws'

function formatDate(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function formatFullDate(ts: number): string {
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

const LINE_COLOR = 'rgba(255,255,255,0.15)'
const TICK_COLOR = 'rgba(255,255,255,0.25)'
const TESTNET_COLOR = '#fa8c16'
const MAINNET_COLOR = '#1677ff'
type ChainSide = 'tn' | 'mn'
type SelectedUpgrade = {
  chain: ChainSide
  upgrade: RuntimeUpgrade
}

function CombinedTimeline({
  testnet,
  mainnet,
  loading,
  days,
  testnetApi,
  mainnetApi,
}: {
  testnet: RuntimeUpgrade[]
  mainnet: RuntimeUpgrade[]
  loading: boolean
  days: number
  testnetApi?: ApiPromise
  mainnetApi?: ApiPromise
}) {
  const now = Date.now()
  const rangeMs = days * 86400000
  const startMs = now - rangeMs

  const [selected, setSelected] = useState<SelectedUpgrade | null>(null)
  const [cursorPct, setCursorPct] = useState<number | null>(null)
  const [cursorTs, setCursorTs] = useState<number | null>(null)
  const [hoverSide, setHoverSide] = useState<'tn' | 'mn' | null>(null)
  const [palletDiff, setPalletDiff] = useState<PalletDiff | null>(null)
  const [palletError, setPalletError] = useState<string>()
  const [palletLoading, setPalletLoading] = useState(false)

  const timelineRef = useRef<HTMLDivElement>(null)
  const lineRef = useRef<HTMLDivElement>(null)

  const dateMarkers = useMemo(() => {
    const count = Math.max(2, Math.min(days, 14))
    const step = rangeMs / (count - 1)
    return Array.from({ length: count }, (_, i) => {
      const ts = startMs + i * step
      return { ts, label: formatDate(ts), pos: (i / (count - 1)) * 100 }
    })
  }, [days, rangeMs, startMs])

  const tnSegments = useMemo(() => {
    const sorted = [...testnet].sort((a, b) => a.timestamp - b.timestamp)
    if (sorted.length === 0) return []
    const segs = []
    for (let i = 0; i < sorted.length - 1; i++) {
      segs.push({ upgrade: sorted[i], start: sorted[i].timestamp, end: sorted[i + 1].timestamp })
    }
    segs.push({ upgrade: sorted[sorted.length - 1], start: sorted[sorted.length - 1].timestamp, end: now })
    return segs
  }, [testnet, now])

  const mnSegments = useMemo(() => {
    const sorted = [...mainnet].sort((a, b) => a.timestamp - b.timestamp)
    if (sorted.length === 0) return []
    const segs = []
    for (let i = 0; i < sorted.length - 1; i++) {
      segs.push({ upgrade: sorted[i], start: sorted[i].timestamp, end: sorted[i + 1].timestamp })
    }
    segs.push({ upgrade: sorted[sorted.length - 1], start: sorted[sorted.length - 1].timestamp, end: now })
    return segs
  }, [mainnet, now])

  const findSegment = useCallback((segs: typeof tnSegments, ts: number) => {
    for (const s of segs) {
      if (ts >= s.start && ts <= s.end) return s
    }
    return null
  }, [])

  const hoveredTn = cursorTs !== null && hoverSide === 'tn' ? findSegment(tnSegments, cursorTs) : null
  const hoveredMn = cursorTs !== null && hoverSide === 'mn' ? findSegment(mnSegments, cursorTs) : null

  useEffect(() => {
    if (!selected) return
    const upgrades = selected.chain === 'tn' ? testnet : mainnet
    if (!upgrades.some((u) => u.block === selected.upgrade.block)) setSelected(null)
  }, [selected, testnet, mainnet])

  const selectedSegment = useMemo(() => {
    if (!selected) return null
    const segs = selected.chain === 'tn' ? tnSegments : mnSegments
    const midTs = selected.upgrade.timestamp + 1 // use a ts just after the upgrade to find its segment
    return findSegment(segs, midTs)
  }, [selected, tnSegments, mnSegments, findSegment])

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const rect = e.currentTarget.getBoundingClientRect()
      const innerX = e.clientX - rect.left - 12
      const innerW = rect.width - 24
      const pct = Math.max(0, Math.min(100, (innerX / innerW) * 100))
      setCursorPct(pct)
      setCursorTs(startMs + (rangeMs * pct) / 100)

      if (lineRef.current) {
        const lineRect = lineRef.current.getBoundingClientRect()
        const midY = lineRect.top + lineRect.height / 2
        setHoverSide(e.clientY < midY ? 'tn' : 'mn')
      }
    },
    [startMs, rangeMs],
  )

  const handleMouseLeave = useCallback(() => {
    setCursorPct(null)
    setCursorTs(null)
    setHoverSide(null)
  }, [])

  const handleClick = useCallback(() => {
    if (cursorTs === null || hoverSide === null) {
      setSelected(null)
      return
    }
    const segs = hoverSide === 'tn' ? tnSegments : mnSegments
    const seg = findSegment(segs, cursorTs)
    if (seg?.upgrade) {
      setSelected(
        selected?.chain === hoverSide && selected.upgrade.block === seg.upgrade.block ? null : { chain: hoverSide, upgrade: seg.upgrade },
      )
    }
  }, [cursorTs, hoverSide, tnSegments, mnSegments, selected, findSegment])

  useEffect(() => {
    if (!selected) {
      setPalletDiff(null)
      setPalletError(undefined)
      return
    }
    let cancelled = false
    const api = selected.chain === 'tn' ? testnetApi : mainnetApi
    if (!api) {
      setPalletLoading(false)
      return
    }

    setPalletLoading(true)
    setPalletDiff(null)
    setPalletError(undefined)
    comparePallets(api, selected.upgrade.block, selected.upgrade.metadata)
      .then((diff) => {
        if (!cancelled) setPalletDiff(diff)
      })
      .catch((err) => {
        if (!cancelled) {
          setPalletDiff(null)
          setPalletError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (!cancelled) setPalletLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [selected, testnetApi, mainnetApi])

  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 16 }}>
        <Spin tip="Scanning runtime upgrades..." />
        <div style={{ marginTop: 8 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Scanning testnet & mainnet in parallel
          </Typography.Text>
        </div>
      </div>
    )
  }

  const hasTn = testnet.length > 0
  const hasMn = mainnet.length > 0

  if (!hasTn && !hasMn) {
    return <Typography.Text type="secondary">No runtime upgrades found in this period on either chain.</Typography.Text>
  }

  const renderMarker = (upgrade: RuntimeUpgrade, color: string, above: boolean, chain: ChainSide) => {
    const pos = ((upgrade.timestamp - startMs) / rangeMs) * 100
    const isSel = selected?.chain === chain && selected.upgrade.block === upgrade.block
    const ct = (upgrade as any).changeType
    const changeColor = ct === 'both' ? '#fa8c16' : ct === 'added' ? '#49aa19' : ct === 'removed' ? '#ff4d4f' : color

    return (
      <div
        key={`${above ? 'tn' : 'mn'}-${upgrade.block}`}
        style={{
          position: 'absolute',
          left: `${pos}%`,
          [above ? 'bottom' : 'top']: 0,
          transform: 'translateX(-50%)',
          display: 'flex',
          flexDirection: above ? 'column' : 'column-reverse',
          alignItems: 'center',
        }}
      >
        <div
          style={{
            width: isSel ? 3 : 2,
            height: 24,
            background: changeColor,
            borderRadius: 1,
            transition: 'width 0.15s, opacity 0.15s',
            opacity: isSel ? 1 : 0.8,
            margin: '0 auto',
          }}
        />
        <button
          type="button"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            font: 'inherit',
            color: 'inherit',
            cursor: 'pointer',
            textAlign: 'center',
            marginTop: 4,
            whiteSpace: 'nowrap',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
          }}
          onClick={(e) => {
            e.stopPropagation()
            setSelected(isSel ? null : { chain, upgrade })
          }}
          tabIndex={0}
        >
          <Typography.Text style={{ fontSize: isSel ? 12 : 11, fontWeight: isSel ? 700 : 600, color }}>
            v{upgrade.specVersion}
          </Typography.Text>
          <div style={{ display: 'flex', gap: 2, marginTop: 2 }}>
            {(!ct || ct === 'none') && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#555' }} />}
            {(ct === 'added' || ct === 'both') && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#49aa19' }} />}
            {(ct === 'removed' || ct === 'both') && <div style={{ width: 6, height: 6, borderRadius: '50%', background: '#ff4d4f' }} />}
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 10 }}>
            {formatDate(upgrade.timestamp)}
          </Typography.Text>
        </button>
      </div>
    )
  }

  return (
    <>
      <div
        ref={timelineRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setSelected(null)
        }}
        style={{ position: 'relative', padding: '80px 0 56px', cursor: cursorTs !== null ? 'pointer' : 'default' }}
      >
        {/* Segment highlights */}
        {(hoveredTn || hoveredMn || selectedSegment) && (
          <div style={{ position: 'absolute', top: 0, left: 12, right: 12, bottom: 0, pointerEvents: 'none' }}>
            {/* Selected segment — always visible when an upgrade is selected */}
            {selectedSegment && (
              <div
                style={{
                  position: 'absolute',
                  left: `${((selectedSegment.start - startMs) / rangeMs) * 100}%`,
                  width: `${((selectedSegment.end - selectedSegment.start) / rangeMs) * 100}%`,
                  top: selected?.chain === 'tn' ? 0 : '50%',
                  bottom: selected?.chain === 'tn' ? '50%' : 0,
                  background: 'rgba(255,255,255,0.04)',
                  borderLeft: '1px solid rgba(255,255,255,0.12)',
                  borderRight: '1px solid rgba(255,255,255,0.12)',
                }}
              />
            )}
            {/* Hovered segments — on top of selection */}
            {hoveredTn && (
              <div
                style={{
                  position: 'absolute',
                  left: `${((hoveredTn.start - startMs) / rangeMs) * 100}%`,
                  width: `${((hoveredTn.end - hoveredTn.start) / rangeMs) * 100}%`,
                  top: 0,
                  bottom: '50%',
                  background: `${TESTNET_COLOR}18`,
                  borderLeft: `1px solid ${TESTNET_COLOR}44`,
                  borderRight: `1px solid ${TESTNET_COLOR}44`,
                }}
              />
            )}
            {hoveredMn && (
              <div
                style={{
                  position: 'absolute',
                  left: `${((hoveredMn.start - startMs) / rangeMs) * 100}%`,
                  width: `${((hoveredMn.end - hoveredMn.start) / rangeMs) * 100}%`,
                  top: '50%',
                  bottom: 0,
                  background: `${MAINNET_COLOR}18`,
                  borderLeft: `1px solid ${MAINNET_COLOR}44`,
                  borderRight: `1px solid ${MAINNET_COLOR}44`,
                }}
              />
            )}
          </div>
        )}

        {/* Testnet dots above the line */}
        <div style={{ position: 'relative', height: 0, margin: '0 12px' }}>
          {testnet.map((u) => renderMarker(u, TESTNET_COLOR, true, 'tn'))}
        </div>

        {/* Horizontal line + cursor indicator */}
        <div ref={lineRef} style={{ position: 'relative', height: 2, background: LINE_COLOR, margin: '0 12px' }}>
          {cursorPct !== null && (
            <div
              style={{
                position: 'absolute',
                left: `${cursorPct}%`,
                top: -4,
                transform: 'translateX(-50%)',
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  width: 0,
                  height: 0,
                  borderLeft: '5px solid transparent',
                  borderRight: '5px solid transparent',
                  borderTop: '5px solid rgba(255,255,255,0.6)',
                  margin: '0 auto',
                }}
              />
            </div>
          )}
        </div>

        {/* Mainnet dots below the line */}
        <div style={{ position: 'relative', height: 0, margin: '0 12px' }}>
          {mainnet.map((u) => renderMarker(u, MAINNET_COLOR, false, 'mn'))}
        </div>

        {/* Date tick marks */}
        <div style={{ position: 'relative', margin: '0 12px' }}>
          {dateMarkers.map((m) => (
            <div
              key={m.label}
              style={{
                position: 'absolute',
                left: `${m.pos}%`,
                top: 0,
                transform: 'translateX(-50%)',
                whiteSpace: 'nowrap',
              }}
            >
              <div style={{ width: 1, height: 10, background: TICK_COLOR, margin: '0 auto 4px' }} />
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                {m.label}
              </Typography.Text>
            </div>
          ))}
        </div>

        {/* Cursor date */}
        <div style={{ textAlign: 'center', marginTop: 24, height: 18 }}>
          {cursorTs !== null ? (
            <Typography.Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
              {formatFullDate(cursorTs)}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary" style={{ fontSize: 12, visibility: 'hidden' }}>
              &nbsp;
            </Typography.Text>
          )}
        </div>

        {/* Legend */}
        <div style={{ position: 'absolute', right: 12, top: 0, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <Space size={4}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: TESTNET_COLOR }} />
            <Typography.Text style={{ fontSize: 12 }}>Testnet</Typography.Text>
          </Space>
          <Space size={4}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: MAINNET_COLOR }} />
            <Typography.Text style={{ fontSize: 12 }}>Mainnet</Typography.Text>
          </Space>
          <Space size={4}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#49aa19' }} />
            <Typography.Text style={{ fontSize: 11, color: '#49aa19' }}>+added</Typography.Text>
          </Space>
          <Space size={4}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#ff4d4f' }} />
            <Typography.Text style={{ fontSize: 11, color: '#ff4d4f' }}>−removed</Typography.Text>
          </Space>
        </div>
      </div>

      {/* Detail panel */}
      {selected && (
        <div
          style={{
            marginTop: -8,
            marginBottom: 8,
            padding: '12px 16px',
            background: 'rgba(255,255,255,0.04)',
            borderRadius: 6,
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <Typography.Text strong style={{ fontSize: 16 }}>
                Spec v{selected.upgrade.specVersion}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                {selected.upgrade.specName}
              </Typography.Text>
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12, cursor: 'pointer' }} onClick={() => setSelected(null)}>
              ✕
            </Typography.Text>
          </div>
          <div style={{ marginTop: 8, display: 'flex', gap: 32 }}>
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                Block
              </Typography.Text>
              <br />
              <Typography.Text style={{ fontSize: 13 }}>#{selected.upgrade.block.toLocaleString()}</Typography.Text>
            </div>
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                Date
              </Typography.Text>
              <br />
              <Typography.Text style={{ fontSize: 13 }}>{formatFullDate(selected.upgrade.timestamp)}</Typography.Text>
            </div>
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                When
              </Typography.Text>
              <br />
              <Typography.Text style={{ fontSize: 13 }}>{formatRelative(selected.upgrade.timestamp)}</Typography.Text>
            </div>
          </div>
          {palletLoading && (
            <div style={{ marginTop: 8 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                Loading pallet diff...
              </Typography.Text>
            </div>
          )}
          {palletError && (
            <Alert type="error" message="Pallet diff unavailable" description={palletError} showIcon style={{ marginTop: 8 }} />
          )}
          {palletDiff && (
            <div style={{ marginTop: 8 }}>
              <div style={{ marginBottom: 8 }}>
                <div style={{ marginBottom: 4 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                    Pallets: {palletDiff.previousCount} → {palletDiff.currentCount}
                    {(palletDiff.added.length > 0 || palletDiff.removed.length > 0) &&
                      ` (${palletDiff.added.length} +, ${palletDiff.removed.length} −)`}
                  </Typography.Text>
                </div>
                {palletDiff.added.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 2 }}>
                    {palletDiff.added.map((p) => (
                      <span
                        key={p.name}
                        style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, background: 'rgba(73,170,25,0.15)', color: '#73d13d' }}
                      >
                        +{p.name}
                      </span>
                    ))}
                  </div>
                )}
                {palletDiff.removed.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 2 }}>
                    {palletDiff.removed.map((p) => (
                      <span
                        key={p.name}
                        style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, background: 'rgba(255,77,79,0.15)', color: '#ff7875' }}
                      >
                        −{p.name}
                      </span>
                    ))}
                  </div>
                )}
                {(palletDiff.addedExtrinsics.length > 0 || palletDiff.removedExtrinsics.length > 0) && (
                  <div style={{ marginBottom: 2 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                      Extrinsics: {palletDiff.addedExtrinsics.length + palletDiff.removedExtrinsics.length} changes
                      {` (${palletDiff.addedExtrinsics.length} +, ${palletDiff.removedExtrinsics.length} −)`}
                    </Typography.Text>
                  </div>
                )}
                {palletDiff.addedExtrinsics.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 2 }}>
                    {palletDiff.addedExtrinsics.slice(0, 12).map((e) => (
                      <span
                        key={e}
                        style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, background: 'rgba(73,170,25,0.15)', color: '#73d13d' }}
                      >
                        +{e}
                      </span>
                    ))}
                    {palletDiff.addedExtrinsics.length > 12 && (
                      <span style={{ fontSize: 11, color: '#888' }}>+{palletDiff.addedExtrinsics.length - 12} more</span>
                    )}
                  </div>
                )}
                {palletDiff.removedExtrinsics.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {palletDiff.removedExtrinsics.slice(0, 12).map((e) => (
                      <span
                        key={e}
                        style={{ fontSize: 11, padding: '1px 6px', borderRadius: 3, background: 'rgba(255,77,79,0.15)', color: '#ff7875' }}
                      >
                        −{e}
                      </span>
                    ))}
                    {palletDiff.removedExtrinsics.length > 12 && (
                      <span style={{ fontSize: 11, color: '#888' }}>−{palletDiff.removedExtrinsics.length - 12} more</span>
                    )}
                  </div>
                )}
              </div>
              <RuntimeDiffViewer
                oldVersion={(() => {
                  const arr = selected.chain === 'tn' ? testnet : mainnet
                  const idx = arr.findIndex((u) => u.block === selected.upgrade.block)
                  if (idx < 0) return '?'
                  const prev = arr[idx + 1]
                  return prev ? String(prev.specVersion) : '?'
                })()}
                newVersion={String(selected.upgrade.specVersion)}
                {...palletDiffToState(palletDiff)}
              />
            </div>
          )}
        </div>
      )}
    </>
  )
}

function App() {
  const [days, setDays] = useState(14)
  const [testnetApi, setTestnetApi] = useState<ApiPromise>()
  const [mainnetApi, setMainnetApi] = useState<ApiPromise>()
  const [testnetInfo, setTestnetInfo] = useState<ChainInfo>()
  const [mainnetInfo, setMainnetInfo] = useState<ChainInfo>()
  const [connecting, setConnecting] = useState(true)
  const [connectError, setConnectError] = useState<string>()
  const [testnetUpgrades, setTestnetUpgrades] = useState<RuntimeUpgrade[]>([])
  const [mainnetUpgrades, setMainnetUpgrades] = useState<RuntimeUpgrade[]>([])
  const [testnetPruned, setTestnetPruned] = useState(false)
  const [mainnetPruned, setMainnetPruned] = useState(false)
  const [testnetLoading, setTestnetLoading] = useState(false)
  const [mainnetLoading, setMainnetLoading] = useState(false)
  const [testnetError, setTestnetError] = useState<string>()
  const [mainnetError, setMainnetError] = useState<string>()
  const fetchSeqRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    let apis: ApiPromise[] = []

    async function init() {
      try {
        const [tnApi, mnApi] = await Promise.all([connect(TESTNET_WS), connect(MAINNET_WS)])
        apis = [tnApi, mnApi]
        if (cancelled) {
          await Promise.allSettled(apis.map((api) => api.disconnect()))
          return
        }
        setTestnetApi(tnApi)
        setMainnetApi(mnApi)

        const [tnInfo, mnInfo] = await Promise.all([getChainInfo(tnApi), getChainInfo(mnApi)])
        if (!cancelled) {
          setTestnetInfo(tnInfo)
          setMainnetInfo(mnInfo)
          setConnecting(false)
        }
      } catch (err: any) {
        if (!cancelled) {
          setConnectError(err.message || 'Failed to connect')
          setConnecting(false)
        }
      }
    }

    init()
    return () => {
      cancelled = true
      void Promise.allSettled(apis.map((api) => api.disconnect()))
    }
  }, [])

  const fetchUpgrades = useCallback(async () => {
    if (!testnetApi || !mainnetApi) return

    setTestnetLoading(true)
    setMainnetLoading(true)
    setTestnetError(undefined)
    setMainnetError(undefined)
    const requestId = ++fetchSeqRef.current

    const [tnResult, mnResult] = await Promise.allSettled([
      fetchUpgradesWithCache(testnetApi, TESTNET_WS, days),
      fetchUpgradesWithCache(mainnetApi, MAINNET_WS, days),
    ])

    if (requestId !== fetchSeqRef.current) return

    if (tnResult.status === 'fulfilled') {
      setTestnetUpgrades(tnResult.value.upgrades)
      setTestnetPruned(tnResult.value.statePruned)
    } else {
      setTestnetError(tnResult.reason?.message || 'Failed to fetch testnet upgrades')
    }
    setTestnetLoading(false)

    if (mnResult.status === 'fulfilled') {
      setMainnetUpgrades(mnResult.value.upgrades)
      setMainnetPruned(mnResult.value.statePruned)
    } else {
      setMainnetError(mnResult.reason?.message || 'Failed to fetch mainnet upgrades')
    }
    setMainnetLoading(false)
  }, [testnetApi, mainnetApi, days])

  useEffect(() => {
    fetchUpgrades()
  }, [fetchUpgrades])

  return (
    <ConfigProvider
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorPrimary: '#1677ff',
        },
      }}
    >
      <div style={{ maxWidth: 860, margin: '0 auto', padding: '32px 24px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 24,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Typography.Title level={3} style={{ margin: 0 }}>
            Subtensor Runtime Upgrade Tracker
          </Typography.Title>
          <Space>
            <Typography.Text>Show last</Typography.Text>
            <InputNumber min={1} max={365} value={days} onChange={(v) => v && setDays(v)} style={{ width: 80 }} />
            <Typography.Text>days</Typography.Text>
          </Space>
        </div>

        {connecting && (
          <div style={{ textAlign: 'center', padding: 48 }}>
            <Spin tip="Connecting to Subtensor chains..." size="large">
              <div style={{ padding: 50 }} />
            </Spin>
          </div>
        )}

        {connectError && <Alert type="error" message="Connection Error" description={connectError} showIcon style={{ marginBottom: 16 }} />}

        {!connecting && (
          <Card
            size="small"
            title={
              <Space wrap>
                <SettingOutlined />
                <span>Testnet & Mainnet</span>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  {testnetInfo && `· Testnet · Block #${testnetInfo.block.toLocaleString()} · Spec v${testnetInfo.specVersion}`}
                  {mainnetInfo && `  ‖  Mainnet · Block #${mainnetInfo.block.toLocaleString()} · Spec v${mainnetInfo.specVersion}`}
                </Typography.Text>
              </Space>
            }
            extra={
              <Space size={16}>
                {testnetUpgrades.length > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Testnet: {formatRelative(testnetUpgrades[0].timestamp)}
                  </Typography.Text>
                )}
                {mainnetUpgrades.length > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Mainnet: {formatRelative(mainnetUpgrades[0].timestamp)}
                  </Typography.Text>
                )}
              </Space>
            }
          >
            {(testnetError || mainnetError) && (
              <>
                {testnetError && <Alert type="error" message={`Testnet: ${testnetError}`} showIcon style={{ marginBottom: 8 }} />}
                {mainnetError && <Alert type="error" message={`Mainnet: ${mainnetError}`} showIcon style={{ marginBottom: 8 }} />}
              </>
            )}
            {(testnetPruned || mainnetPruned) && (
              <Alert
                type="warning"
                message="State pruned on one or both endpoints — only the most recent upgrades are shown."
                showIcon
                style={{ marginBottom: 12 }}
              />
            )}
            <CombinedTimeline
              testnet={testnetUpgrades}
              mainnet={mainnetUpgrades}
              loading={testnetLoading || mainnetLoading}
              days={days}
              testnetApi={testnetApi}
              mainnetApi={mainnetApi}
            />
          </Card>
        )}
      </div>
    </ConfigProvider>
  )
}

export default App
