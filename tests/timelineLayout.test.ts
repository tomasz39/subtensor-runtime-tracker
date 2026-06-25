import { describe, expect, it } from 'bun:test'
import {
  MARKER_MIN_GAP_PCT,
  buildMarkerLayout,
  changeColor,
  markerAnchorStyle,
  markerLabelStyle,
  markerLaneCount,
  positionForTimestamp,
  segmentBounds,
} from '../src/timelineLayout'
import type { RuntimeUpgrade } from '../src/useRuntimeUpgrades'

const DAY = 86400000
const START = Date.UTC(2026, 0, 1)
const RANGE = 10 * DAY

function upgrade(block: number, offsetDays: number, changeType: RuntimeUpgrade['changeType'] = 'none'): RuntimeUpgrade {
  return {
    block,
    timestamp: START + offsetDays * DAY,
    specVersion: block,
    specName: 'subtensor',
    changeType,
  }
}

describe('timeline layout', () => {
  it('clamps marker positions so edge upgrades stay inside the chart', () => {
    expect(positionForTimestamp(START - DAY, START, RANGE)).toBe(0)
    expect(positionForTimestamp(START + RANGE + DAY, START, RANGE)).toBe(100)
    expect(positionForTimestamp(START + RANGE / 2, START, RANGE)).toBe(50)
  })

  it('stacks dense marker clusters into lanes instead of allowing label overlap', () => {
    const markers = buildMarkerLayout([upgrade(3, 1.8), upgrade(1, 1), upgrade(2, 1.4), upgrade(4, 4)], START, RANGE)

    expect(markers.map((m) => m.upgrade.block)).toEqual([1, 2, 3, 4])
    expect(markers.map((m) => m.lane)).toEqual([0, 1, 2, 0])
    expect(markerLaneCount(markers)).toBe(3)

    for (let i = 0; i < markerLaneCount(markers); i++) {
      const laneMarkers = markers.filter((marker) => marker.lane === i)
      for (let j = 1; j < laneMarkers.length; j++) {
        expect(laneMarkers[j].pos - laneMarkers[j - 1].pos).toBeGreaterThanOrEqual(MARKER_MIN_GAP_PCT)
      }
    }
  })

  it('always places labels to the right of the stem', () => {
    expect(markerAnchorStyle(0)).toEqual({ transform: 'translateX(0)', alignItems: 'flex-start' })
    expect(markerLabelStyle(0)).toEqual({ marginLeft: 0 })
    expect(markerAnchorStyle(50)).toEqual({ transform: 'translateX(0)', alignItems: 'flex-start' })
    expect(markerLabelStyle(50)).toEqual({ marginLeft: 0 })
    expect(markerAnchorStyle(100)).toEqual({ transform: 'translateX(0)', alignItems: 'flex-start' })
    expect(markerLabelStyle(100)).toEqual({ marginLeft: 0 })
  })

  it('clamps segment highlights to the visible range', () => {
    expect(segmentBounds(START - DAY, START + 2 * DAY, START, RANGE)).toEqual({ left: 0, width: 20 })
    expect(segmentBounds(START + 8 * DAY, START + 12 * DAY, START, RANGE)).toEqual({ left: 80, width: 20 })
  })

  it('keeps very short highlights visible', () => {
    expect(segmentBounds(START + DAY, START + DAY, START, RANGE)).toEqual({ left: 10, width: 0.2 })
  })

  it('uses change colors that match the marker legend', () => {
    expect(changeColor(upgrade(1, 1, 'added'), '#1677ff')).toBe('#49aa19')
    expect(changeColor(upgrade(2, 1, 'removed'), '#1677ff')).toBe('#ff4d4f')
    expect(changeColor(upgrade(3, 1, 'both'), '#1677ff')).toBe('#faad14')
    expect(changeColor(upgrade(4, 1, 'none'), '#1677ff')).toBe('#1677ff')
  })
})
