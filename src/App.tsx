import { SettingOutlined } from '@ant-design/icons'
import type { ApiPromise } from '@polkadot/api'
import { Alert, Button, Card, ConfigProvider, Form, Input, InputNumber, Progress, Radio, Space, Typography, theme } from 'antd'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RuntimeDiffViewer, palletDiffToState } from './RuntimeDiffViewer'
import {
  MARKER_LABEL_HEIGHT,
  MARKER_ROW_HEIGHT,
  MARKER_STEM_HEIGHT,
  MARKER_WIDTH,
  TIMELINE_INSET,
  TIMELINE_MIN_WIDTH,
  type TimelineMarker,
  buildMarkerLayout,
  changeColor,
  markerAnchorStyle,
  markerLabelStyle,
  markerLaneCount,
  segmentBounds,
} from './timelineLayout'
import { comparePallets, connect, fetchUpgradesWithCache, getChainInfo } from './useRuntimeUpgrades'
import type { ChainInfo, PalletDiff, RuntimeUpgrade } from './useRuntimeUpgrades'

const TESTNET_WS = 'wss://test.chain.opentensor.ai'
const MAINNET_WS = 'wss://bittensor-finney.api.onfinality.io/public-ws'
const DEFAULT_DAYS = 14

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
type StartupMode = 'subtensor' | 'custom'
type ScanConfig = {
  mode: StartupMode
  days: number
  testnetRpc: string
  mainnetRpc: string
}
type SelectedUpgrade = {
  chain: ChainSide
  upgrade: RuntimeUpgrade
}

function normalizeWsUrl(value?: string): string {
  return value?.trim() ?? ''
}

function isValidWsUrl(value: string): boolean {
  return value.startsWith('ws://') || value.startsWith('wss://')
}

function singleRpcLabel(rpc: string): string {
  if (rpc === TESTNET_WS) return 'Testnet'
  if (rpc === MAINNET_WS) return 'Mainnet'
  return 'Custom chain'
}

function StartupConfig({
  initialConfig,
  loading,
  onStart,
}: {
  initialConfig: ScanConfig
  loading: boolean
  onStart: (config: ScanConfig) => void
}) {
  const [form] = Form.useForm<ScanConfig>()
  const mode = Form.useWatch('mode', form) ?? initialConfig.mode

  const handleFinish = (values: ScanConfig) => {
    const mainnetRpc = normalizeWsUrl(values.mainnetRpc)
    const testnetRpc = values.mode === 'custom' ? '' : normalizeWsUrl(values.testnetRpc)
    onStart({
      mode: values.mode,
      days: values.days ?? DEFAULT_DAYS,
      testnetRpc,
      mainnetRpc,
    })
  }

  const handleValuesChange = (changed: Partial<ScanConfig>) => {
    if (changed.mode === 'custom') {
      form.setFieldsValue({ testnetRpc: '', mainnetRpc: '' })
    }
    if (changed.mode === 'subtensor') {
      form.setFieldsValue({ testnetRpc: TESTNET_WS, mainnetRpc: MAINNET_WS })
    }
  }

  return (
    <Card size="small" title="Startup Config" style={{ marginBottom: 16 }}>
      <Form
        form={form}
        layout="vertical"
        initialValues={initialConfig}
        onFinish={handleFinish}
        onValuesChange={handleValuesChange}
        requiredMark={false}
      >
        <Form.Item name="mode" label="Chain">
          <Radio.Group>
            <Radio.Button value="subtensor">Subtensor</Radio.Button>
            <Radio.Button value="custom">Single RPC</Radio.Button>
          </Radio.Group>
        </Form.Item>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <Form.Item name="days" label="Days" rules={[{ required: true, message: 'Enter a scan window' }]}>
            <InputNumber min={1} max={365} style={{ width: '100%' }} />
          </Form.Item>

          {mode !== 'custom' && (
            <Form.Item
              name="testnetRpc"
              label="Testnet RPC"
              rules={[
                { required: true, message: 'Enter the testnet RPC' },
                {
                  validator: async (_, value) => {
                    const url = normalizeWsUrl(value)
                    if (!url || isValidWsUrl(url)) return
                    throw new Error('Use a ws:// or wss:// URL')
                  },
                },
              ]}
            >
              <Input placeholder={TESTNET_WS} />
            </Form.Item>
          )}

          <Form.Item
            name="mainnetRpc"
            label={mode === 'custom' ? 'RPC' : 'Mainnet RPC'}
            rules={[
              { required: true, message: mode === 'custom' ? 'Enter the RPC' : 'Enter the mainnet RPC' },
              {
                validator: async (_, value) => {
                  const url = normalizeWsUrl(value)
                  if (!url || isValidWsUrl(url)) return
                  throw new Error('Use a ws:// or wss:// URL')
                },
              },
            ]}
          >
            <Input placeholder={mode === 'custom' ? 'wss://...' : MAINNET_WS} />
          </Form.Item>
        </div>

        <Button type="primary" htmlType="submit" loading={loading}>
          Start scan
        </Button>
      </Form>
    </Card>
  )
}

function CombinedTimeline({
  testnet,
  mainnet,
  loading,
  days,
  testnetApi,
  mainnetApi,
  testnetLabel = 'Testnet',
  mainnetLabel = 'Mainnet',
  testnetProgress,
  mainnetProgress,
}: {
  testnet: RuntimeUpgrade[]
  mainnet: RuntimeUpgrade[]
  loading: boolean
  days: number
  testnetApi?: ApiPromise
  mainnetApi?: ApiPromise
  testnetLabel?: string
  mainnetLabel?: string
  testnetProgress?: number
  mainnetProgress?: number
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
    const count = Math.max(2, Math.min(days, 8))
    const step = rangeMs / (count - 1)
    return Array.from({ length: count }, (_, i) => {
      const ts = startMs + i * step
      return { ts, label: formatDate(ts), pos: (i / (count - 1)) * 100 }
    })
  }, [days, rangeMs, startMs])

  const testnetMarkers = useMemo(() => buildMarkerLayout(testnet, startMs, rangeMs), [testnet, startMs, rangeMs])
  const mainnetMarkers = useMemo(() => buildMarkerLayout(mainnet, startMs, rangeMs), [mainnet, startMs, rangeMs])
  const testnetLaneCount = markerLaneCount(testnetMarkers)
  const mainnetLaneCount = markerLaneCount(mainnetMarkers)
  const topHeight = Math.max(40, testnetLaneCount * MARKER_ROW_HEIGHT + MARKER_STEM_HEIGHT + 10)
  const bottomHeight = Math.max(40, mainnetLaneCount * MARKER_ROW_HEIGHT + MARKER_STEM_HEIGHT + 10)
  const chartHeight = topHeight + bottomHeight + 2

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
      const innerX = e.clientX - rect.left - TIMELINE_INSET
      const innerW = rect.width - TIMELINE_INSET * 2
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
    const renderProgress = (label: string, progress?: number) => (
      <div style={{ textAlign: 'left' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 2 }}>
          <Typography.Text style={{ fontSize: 12 }}>{label}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {progress === undefined ? 'Preparing scan...' : `Scanning blocks, about ${progress}%`}
          </Typography.Text>
        </div>
        <Progress percent={progress ?? 0} size="small" status="active" showInfo={false} />
      </div>
    )

    return (
      <div style={{ padding: '8px 4px 12px' }}>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          Runtime scan in progress
        </Typography.Text>
        <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          {testnetApi && renderProgress(testnetLabel, testnetProgress)}
          {renderProgress(mainnetLabel, mainnetProgress)}
        </div>
      </div>
    )
  }

  const hasTn = testnet.length > 0
  const hasMn = mainnet.length > 0
  const allUpgrades = [
    ...testnet.map((upgrade) => ({ chain: 'tn' as const, upgrade })),
    ...mainnet.map((upgrade) => ({ chain: 'mn' as const, upgrade })),
  ]
  const latestUpgrade = allUpgrades.sort((a, b) => b.upgrade.timestamp - a.upgrade.timestamp)[0]

  if (!hasTn && !hasMn) {
    return (
      <Typography.Text type="secondary">
        {testnetApi
          ? `No runtime upgrades found in this period on ${testnetLabel} or ${mainnetLabel}.`
          : `No runtime upgrades found in this period on ${mainnetLabel}.`}
      </Typography.Text>
    )
  }

  const renderMarker = (marker: TimelineMarker, color: string, above: boolean, chain: ChainSide) => {
    const { upgrade, pos, lane } = marker
    const isSel = selected?.chain === chain && selected.upgrade.block === upgrade.block
    const markerColor = changeColor(upgrade, color)
    const anchorStyle = markerAnchorStyle(pos)
    const labelStyle = markerLabelStyle(pos)
    const stemHeight = MARKER_STEM_HEIGHT + lane * MARKER_ROW_HEIGHT
    const rootTop = above ? topHeight - stemHeight - MARKER_LABEL_HEIGHT : topHeight + 2
    const changeType = upgrade.changeType
    const stem = (
      <div
        style={{
          width: isSel ? 3 : 2,
          height: stemHeight,
          background: `linear-gradient(${above ? '180deg' : '0deg'}, ${markerColor}, ${markerColor}99)`,
          borderRadius: 2,
          boxShadow: isSel ? `0 0 0 3px ${markerColor}22` : undefined,
          opacity: isSel ? 1 : 0.86,
          transition: 'height 0.15s, opacity 0.15s, box-shadow 0.15s',
        }}
      />
    )
    const label = (
      <div
        aria-hidden="true"
        style={{
          width: MARKER_WIDTH,
          minHeight: 28,
          ...labelStyle,
          font: 'inherit',
          color: 'inherit',
          cursor: 'inherit',
          textAlign: 'left',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 0,
          padding: '1px 4px',
          border: `1px solid ${isSel ? `${markerColor}88` : 'rgba(255,255,255,0.1)'}`,
          borderLeftColor: markerColor,
          borderRadius: 3,
          background: isSel ? 'rgba(20,20,20,0.52)' : 'rgba(20,20,20,0.22)',
          filter: isSel ? `drop-shadow(0 0 8px ${markerColor}55)` : undefined,
          transition: 'border-color 0.15s, filter 0.15s',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <Typography.Text style={{ fontSize: 11, fontWeight: isSel ? 700 : 600, color }}>v{upgrade.specVersion}</Typography.Text>
          <span style={{ display: 'flex', gap: 2, flexShrink: 0, opacity: 0.95 }}>
            {(!changeType || changeType === 'none') && <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#5f6368' }} />}
            {(changeType === 'added' || changeType === 'both') && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#49aa19' }} />
            )}
            {(changeType === 'removed' || changeType === 'both') && (
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ff4d4f' }} />
            )}
          </span>
        </span>
        <Typography.Text type="secondary" style={{ fontSize: 10, lineHeight: 1.1 }}>
          {formatDate(upgrade.timestamp)}
        </Typography.Text>
      </div>
    )

    return (
      <div
        key={`${above ? 'tn' : 'mn'}-${upgrade.block}`}
        style={{
          position: 'absolute',
          left: `${pos}%`,
          top: rootTop,
          width: MARKER_WIDTH + 8,
          ...anchorStyle,
          display: 'flex',
          flexDirection: 'column',
          zIndex: isSel ? 5 : 4,
          pointerEvents: 'none',
        }}
      >
        {above ? label : stem}
        {above ? stem : label}
      </div>
    )
  }

  const renderSegmentHighlight = (segment: (typeof tnSegments)[number], chain: ChainSide, color: string, selectedHighlight = false) => {
    const bounds = segmentBounds(segment.start, segment.end, startMs, rangeMs)
    return (
      <div
        key={`${selectedHighlight ? 'selected' : 'hover'}-${chain}-${segment.upgrade.block}`}
        style={{
          position: 'absolute',
          left: `${bounds.left}%`,
          width: `${bounds.width}%`,
          top: chain === 'tn' ? 0 : topHeight + 2,
          height: chain === 'tn' ? topHeight : bottomHeight,
          background: selectedHighlight ? 'rgba(255,255,255,0.045)' : `${color}16`,
          borderLeft: `1px solid ${selectedHighlight ? 'rgba(255,255,255,0.14)' : `${color}44`}`,
          borderRight: `1px solid ${selectedHighlight ? 'rgba(255,255,255,0.14)' : `${color}44`}`,
          boxShadow: selectedHighlight ? 'inset 0 0 0 1px rgba(255,255,255,0.025)' : undefined,
          pointerEvents: 'none',
          zIndex: selectedHighlight ? 1 : 2,
        }}
      />
    )
  }

  return (
    <>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {testnetApi && (
            <Space size={4}>
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: TESTNET_COLOR }} />
              <Typography.Text style={{ fontSize: 12 }}>{testnetLabel}</Typography.Text>
            </Space>
          )}
          <Space size={4}>
            <div style={{ width: 10, height: 10, borderRadius: '50%', background: MAINNET_COLOR }} />
            <Typography.Text style={{ fontSize: 12 }}>{mainnetLabel}</Typography.Text>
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

        <div style={{ overflowX: 'auto', overflowY: 'visible', padding: '4px 0 2px' }}>
          <div
            ref={timelineRef}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            onClick={handleClick}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setSelected(null)
            }}
            style={{
              position: 'relative',
              minWidth: TIMELINE_MIN_WIDTH,
              cursor: 'pointer',
            }}
          >
            <div
              style={{
                position: 'relative',
                height: chartHeight,
                margin: `0 ${TIMELINE_INSET}px`,
                borderRadius: 8,
                background: 'linear-gradient(180deg, rgba(250,140,22,0.045), rgba(22,119,255,0.045))',
                overflow: 'visible',
              }}
            >
              {(hoveredTn || hoveredMn || selectedSegment) && (
                <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                  {selectedSegment &&
                    selected &&
                    renderSegmentHighlight(selectedSegment, selected.chain, selected.chain === 'tn' ? TESTNET_COLOR : MAINNET_COLOR, true)}
                  {hoveredTn && renderSegmentHighlight(hoveredTn, 'tn', TESTNET_COLOR)}
                  {hoveredMn && renderSegmentHighlight(hoveredMn, 'mn', MAINNET_COLOR)}
                </div>
              )}

              <div
                ref={lineRef}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: topHeight,
                  height: 2,
                  background: LINE_COLOR,
                  boxShadow: '0 0 0 1px rgba(255,255,255,0.02)',
                  zIndex: 3,
                }}
              >
                {cursorPct !== null && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${cursorPct}%`,
                      top: -6,
                      width: 1,
                      height: chartHeight,
                      transform: `translate(-50%, -${topHeight}px)`,
                      background: 'rgba(255,255,255,0.18)',
                      pointerEvents: 'none',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        top: topHeight - 5,
                        left: -5,
                        width: 0,
                        height: 0,
                        borderLeft: '5px solid transparent',
                        borderRight: '5px solid transparent',
                        borderTop: '6px solid rgba(255,255,255,0.64)',
                      }}
                    />
                  </div>
                )}
              </div>

              {testnetMarkers.map((marker) => renderMarker(marker, TESTNET_COLOR, true, 'tn'))}
              {mainnetMarkers.map((marker) => renderMarker(marker, MAINNET_COLOR, false, 'mn'))}
            </div>

            <div style={{ position: 'relative', height: 34, margin: `0 ${TIMELINE_INSET}px` }}>
              {dateMarkers.map((m) => (
                <div
                  key={m.ts}
                  style={{
                    position: 'absolute',
                    left: `${m.pos}%`,
                    top: 0,
                    transform: m.pos < 5 ? 'translateX(0)' : m.pos > 95 ? 'translateX(-100%)' : 'translateX(-50%)',
                    whiteSpace: 'nowrap',
                    textAlign: m.pos < 5 ? 'left' : m.pos > 95 ? 'right' : 'center',
                  }}
                >
                  <div
                    style={{
                      width: 1,
                      height: 10,
                      background: TICK_COLOR,
                      margin: m.pos < 5 ? '0 0 4px' : m.pos > 95 ? '0 0 4px auto' : '0 auto 4px',
                    }}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                    {m.label}
                  </Typography.Text>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ textAlign: 'center', minHeight: 18 }}>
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
      </div>

      {/* Detail panel */}
      {!selected && (
        <div
          style={{
            marginTop: -8,
            marginBottom: 8,
            padding: '12px 16px',
            background: 'rgba(255,255,255,0.035)',
            borderRadius: 6,
            border: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            justifyContent: 'space-between',
            gap: 16,
            alignItems: 'center',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <Typography.Text strong style={{ fontSize: 14 }}>
              Select a runtime upgrade
            </Typography.Text>
            <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>
              Click any version marker to inspect its block and metadata diff.
            </Typography.Text>
          </div>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            {testnetApi && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {testnetLabel}
                </Typography.Text>
                <br />
                <Typography.Text style={{ fontSize: 13 }}>
                  {testnet.length} upgrade{testnet.length === 1 ? '' : 's'}
                </Typography.Text>
              </div>
            )}
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                {mainnetLabel}
              </Typography.Text>
              <br />
              <Typography.Text style={{ fontSize: 13 }}>
                {mainnet.length} upgrade{mainnet.length === 1 ? '' : 's'}
              </Typography.Text>
            </div>
            {latestUpgrade && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  Latest
                </Typography.Text>
                <br />
                <Typography.Text style={{ fontSize: 13 }}>
                  {latestUpgrade.chain === 'tn' ? testnetLabel : mainnetLabel} v{latestUpgrade.upgrade.specVersion}
                </Typography.Text>
              </div>
            )}
          </div>
        </div>
      )}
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
  const defaultConfig = useMemo<ScanConfig>(
    () => ({
      mode: 'subtensor',
      days: DEFAULT_DAYS,
      testnetRpc: TESTNET_WS,
      mainnetRpc: MAINNET_WS,
    }),
    [],
  )
  const [startupConfig, setStartupConfig] = useState<ScanConfig>(defaultConfig)
  const [activeConfig, setActiveConfig] = useState<ScanConfig>()
  const [days, setDays] = useState(DEFAULT_DAYS)
  const [testnetApi, setTestnetApi] = useState<ApiPromise>()
  const [mainnetApi, setMainnetApi] = useState<ApiPromise>()
  const [testnetInfo, setTestnetInfo] = useState<ChainInfo>()
  const [mainnetInfo, setMainnetInfo] = useState<ChainInfo>()
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string>()
  const [testnetUpgrades, setTestnetUpgrades] = useState<RuntimeUpgrade[]>([])
  const [mainnetUpgrades, setMainnetUpgrades] = useState<RuntimeUpgrade[]>([])
  const [testnetPruned, setTestnetPruned] = useState(false)
  const [mainnetPruned, setMainnetPruned] = useState(false)
  const [testnetLoading, setTestnetLoading] = useState(false)
  const [mainnetLoading, setMainnetLoading] = useState(false)
  const [testnetProgress, setTestnetProgress] = useState<number>()
  const [mainnetProgress, setMainnetProgress] = useState<number>()
  const [testnetError, setTestnetError] = useState<string>()
  const [mainnetError, setMainnetError] = useState<string>()
  const fetchSeqRef = useRef(0)
  const activeApisRef = useRef<ApiPromise[]>([])

  useEffect(() => {
    return () => {
      void Promise.allSettled(activeApisRef.current.map((api) => api.disconnect()))
    }
  }, [])

  const runScan = useCallback(async (config: ScanConfig, requestId: number, tnApi: ApiPromise | undefined, mnApi: ApiPromise) => {
    setTestnetLoading(!!tnApi)
    setMainnetLoading(true)
    setTestnetProgress(tnApi ? 0 : undefined)
    setMainnetProgress(0)
    setTestnetError(undefined)
    setMainnetError(undefined)
    setTestnetUpgrades([])
    setMainnetUpgrades([])
    setTestnetPruned(false)
    setMainnetPruned(false)

    const [tnResult, mnResult] = await Promise.allSettled([
      tnApi
        ? fetchUpgradesWithCache(tnApi, config.testnetRpc, config.days, (progress) => {
            if (requestId === fetchSeqRef.current) setTestnetProgress(progress)
          })
        : Promise.resolve(null),
      fetchUpgradesWithCache(mnApi, config.mainnetRpc, config.days, (progress) => {
        if (requestId === fetchSeqRef.current) setMainnetProgress(progress)
      }),
    ])

    if (requestId !== fetchSeqRef.current) return

    if (tnResult.status === 'fulfilled' && tnResult.value) {
      setTestnetUpgrades(tnResult.value.upgrades)
      setTestnetPruned(tnResult.value.statePruned)
      setTestnetProgress(100)
    } else if (tnResult.status === 'rejected') {
      setTestnetError(tnResult.reason?.message || 'Failed to fetch testnet upgrades')
    }
    setTestnetLoading(false)

    if (mnResult.status === 'fulfilled') {
      setMainnetUpgrades(mnResult.value.upgrades)
      setMainnetPruned(mnResult.value.statePruned)
      setMainnetProgress(100)
    } else {
      setMainnetError(mnResult.reason?.message || `Failed to fetch ${config.mode === 'custom' ? 'single RPC' : 'mainnet'} upgrades`)
    }
    setMainnetLoading(false)
  }, [])

  const handleStart = useCallback(
    async (config: ScanConfig) => {
      const requestId = ++fetchSeqRef.current
      setStartupConfig(config)
      setActiveConfig(config)
      setDays(config.days)
      setConnecting(true)
      setConnectError(undefined)
      setTestnetApi(undefined)
      setMainnetApi(undefined)
      setTestnetInfo(undefined)
      setMainnetInfo(undefined)
      setTestnetUpgrades([])
      setMainnetUpgrades([])
      setTestnetPruned(false)
      setMainnetPruned(false)
      setTestnetLoading(false)
      setMainnetLoading(false)
      setTestnetProgress(undefined)
      setMainnetProgress(undefined)
      setTestnetError(undefined)
      setMainnetError(undefined)

      const previousApis = activeApisRef.current
      activeApisRef.current = []
      await Promise.allSettled(previousApis.map((api) => api.disconnect()))

      const testnetRpc = config.mode === 'custom' ? '' : config.testnetRpc
      const mainnetRpc = config.mainnetRpc
      let nextApis: ApiPromise[] = []

      try {
        const [tnConnection, mnConnection] = await Promise.allSettled([
          testnetRpc ? connect(testnetRpc) : Promise.resolve(undefined),
          connect(mainnetRpc),
        ])
        nextApis = [
          tnConnection.status === 'fulfilled' ? tnConnection.value : undefined,
          mnConnection.status === 'fulfilled' ? mnConnection.value : undefined,
        ].filter((api): api is ApiPromise => Boolean(api))

        if (tnConnection.status === 'rejected') {
          throw new Error(tnConnection.reason?.message || 'Failed to connect testnet')
        }
        if (mnConnection.status === 'rejected') {
          throw new Error(mnConnection.reason?.message || `Failed to connect ${config.mode === 'custom' ? 'single RPC' : 'mainnet'}`)
        }

        const tnApi = tnConnection.value
        const mnApi = mnConnection.value

        if (requestId !== fetchSeqRef.current) {
          await Promise.allSettled(nextApis.map((api) => api.disconnect()))
          return
        }

        const [tnInfo, mnInfo] = await Promise.all([tnApi ? getChainInfo(tnApi) : Promise.resolve(undefined), getChainInfo(mnApi)])

        if (requestId !== fetchSeqRef.current) {
          await Promise.allSettled(nextApis.map((api) => api.disconnect()))
          return
        }

        activeApisRef.current = nextApis
        setTestnetApi(tnApi)
        setMainnetApi(mnApi)
        setTestnetInfo(tnInfo)
        setMainnetInfo(mnInfo)
        setConnecting(false)

        await runScan({ ...config, testnetRpc, mainnetRpc }, requestId, tnApi, mnApi)
      } catch (err: any) {
        if (requestId !== fetchSeqRef.current) return
        await Promise.allSettled(nextApis.map((api) => api.disconnect()))
        activeApisRef.current = []
        setConnectError(err.message || 'Failed to connect')
        setConnecting(false)
        setTestnetLoading(false)
        setMainnetLoading(false)
        setTestnetProgress(undefined)
        setMainnetProgress(undefined)
      }
    },
    [runScan],
  )

  const isBusy = connecting || testnetLoading || mainnetLoading
  const hasStarted = Boolean(activeConfig)
  const testnetLabel = activeConfig?.mode === 'custom' ? '' : 'Testnet'
  const mainnetLabel = activeConfig?.mode === 'custom' ? singleRpcLabel(activeConfig.mainnetRpc) : 'Mainnet'
  const activeTitle = activeConfig?.mode === 'custom' ? mainnetLabel : 'Testnet & Mainnet'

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
        <div style={{ marginBottom: 24 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            Subtensor Runtime Upgrade Tracker
          </Typography.Title>
        </div>

        <StartupConfig initialConfig={startupConfig} loading={isBusy} onStart={handleStart} />

        {connecting && (
          <div style={{ padding: '8px 4px 20px' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Connecting RPCs
            </Typography.Text>
            <div style={{ marginTop: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 2 }}>
                <Typography.Text style={{ fontSize: 12 }}>
                  {activeConfig?.mode === 'custom' ? mainnetLabel : 'Testnet and Mainnet'}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  Opening websocket connections...
                </Typography.Text>
              </div>
              <Progress percent={15} size="small" status="active" showInfo={false} />
            </div>
          </div>
        )}

        {connectError && <Alert type="error" message="Connection Error" description={connectError} showIcon style={{ marginBottom: 16 }} />}

        {!connecting && hasStarted && (
          <Card
            size="small"
            title={
              <Space wrap>
                <SettingOutlined />
                <span>{activeTitle}</span>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  {testnetInfo && `· Testnet · Block #${testnetInfo.block.toLocaleString()} · Spec v${testnetInfo.specVersion}`}
                  {mainnetInfo &&
                    `${testnetInfo ? '  ‖  ' : '· '}${mainnetLabel} · Block #${mainnetInfo.block.toLocaleString()} · Spec v${mainnetInfo.specVersion}`}
                </Typography.Text>
              </Space>
            }
            extra={
              <Space size={16}>
                {testnetUpgrades.length > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {testnetLabel}: {formatRelative(testnetUpgrades[0].timestamp)}
                  </Typography.Text>
                )}
                {mainnetUpgrades.length > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {mainnetLabel}: {formatRelative(mainnetUpgrades[0].timestamp)}
                  </Typography.Text>
                )}
              </Space>
            }
          >
            {(testnetError || mainnetError) && (
              <>
                {testnetError && <Alert type="error" message={`${testnetLabel}: ${testnetError}`} showIcon style={{ marginBottom: 8 }} />}
                {mainnetError && <Alert type="error" message={`${mainnetLabel}: ${mainnetError}`} showIcon style={{ marginBottom: 8 }} />}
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
              testnetLabel={testnetLabel}
              mainnetLabel={mainnetLabel}
              testnetProgress={testnetProgress}
              mainnetProgress={mainnetProgress}
            />
          </Card>
        )}
      </div>
    </ConfigProvider>
  )
}

export default App
