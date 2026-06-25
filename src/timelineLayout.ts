import type { CSSProperties } from 'react'
import type { RuntimeUpgrade } from './useRuntimeUpgrades'

export const TIMELINE_INSET = 96
export const MARKER_WIDTH = 66
export const MARKER_ROW_HEIGHT = 44
export const MARKER_LABEL_HEIGHT = 28
export const MARKER_STEM_HEIGHT = 24
export const MARKER_MIN_GAP_PCT = 18
export const TIMELINE_MIN_WIDTH = 640

export type TimelineMarker = {
  upgrade: RuntimeUpgrade
  pos: number
  lane: number
}

export function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value))
}

export function positionForTimestamp(timestamp: number, startMs: number, rangeMs: number): number {
  return clampPct(((timestamp - startMs) / rangeMs) * 100)
}

export function buildMarkerLayout(upgrades: RuntimeUpgrade[], startMs: number, rangeMs: number): TimelineMarker[] {
  const laneEnds: number[] = []

  return [...upgrades]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((upgrade) => {
      const pos = positionForTimestamp(upgrade.timestamp, startMs, rangeMs)
      const lane = laneEnds.findIndex((lastPos) => pos - lastPos >= MARKER_MIN_GAP_PCT)
      const resolvedLane = lane === -1 ? laneEnds.length : lane
      laneEnds[resolvedLane] = pos

      return { upgrade, pos, lane: resolvedLane }
    })
}

export function markerLaneCount(markers: TimelineMarker[]): number {
  return markers.reduce((max, marker) => Math.max(max, marker.lane + 1), 0)
}

export function markerAnchorStyle(_pos: number): CSSProperties {
  return { transform: 'translateX(0)', alignItems: 'flex-start' }
}

export function markerLabelStyle(_pos: number): CSSProperties {
  return { marginLeft: 0 }
}

export function segmentBounds(start: number, end: number, startMs: number, rangeMs: number): { left: number; width: number } {
  const left = positionForTimestamp(start, startMs, rangeMs)
  const right = positionForTimestamp(end, startMs, rangeMs)
  return { left, width: Math.max(0.2, right - left) }
}

export function changeColor(upgrade: RuntimeUpgrade, fallback: string): string {
  switch (upgrade.changeType) {
    case 'both':
      return '#faad14'
    case 'added':
      return '#49aa19'
    case 'removed':
      return '#ff4d4f'
    default:
      return fallback
  }
}
