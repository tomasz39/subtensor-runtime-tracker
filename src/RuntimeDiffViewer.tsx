import { create } from 'jsondiffpatch'
import { useMemo, useState } from 'react'
import { JSONTree } from 'react-json-tree'
import styled from 'styled-components'
import DiffViewer from './DiffViewer'

const diffPatcher = create({
  arrays: { detectMove: false },
  textDiff: { minLength: Number.MAX_VALUE } as any,
})

const TreeWrap = styled.div`
  & ul {
    background: #141414 !important;
  }
  & li {
    background: #141414 !important;
  }
  & label {
    color: #ccc !important;
  }
`

const darkTheme = {
  base00: '#141414',
  base01: '#1f1f1f',
  base02: '#2a2a2a',
  base03: '#555',
  base04: '#888',
  base05: '#ccc',
  base06: '#ddd',
  base07: '#eee',
  base08: '#f92672',
  base09: '#fd971f',
  base0A: '#f4bf75',
  base0B: '#a6e22e',
  base0C: '#a1efe4',
  base0D: '#66d9ef',
  base0E: '#ae81ff',
  base0F: '#cc6633',
}

const TabBar = styled.div`
  display: flex;
  gap: 0;
  margin-bottom: 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
`

const Tab = styled.button<{ $active: boolean }>`
  background: ${(p) => (p.$active ? 'rgba(255,255,255,0.06)' : 'transparent')};
  color: ${(p) => (p.$active ? '#e0e0e0' : '#888')};
  border: none;
  padding: 6px 16px;
  cursor: pointer;
  font-size: 12px;
  font-family: inherit;
  border-bottom: 2px solid ${(p) => (p.$active ? '#1677ff' : 'transparent')};
  margin-bottom: -1px;

  &:hover {
    color: #e0e0e0;
  }
`

export function palletDiffToState(diff: {
  previousPallets: { name: string }[]
  currentPallets: { name: string }[]
  oldStorage: string[]
  newStorage: string[]
  oldConstants: string[]
  newConstants: string[]
  oldExtrinsics: string[]
  newExtrinsics: string[]
}) {
  const toObj = (items: string[]) => Object.fromEntries(items.map((s) => [s, s]))

  return {
    oldState: {
      pallets: Object.fromEntries(diff.previousPallets.map((p) => [p.name, p.name])),
      storage: toObj(diff.oldStorage),
      constants: toObj(diff.oldConstants),
      extrinsics: toObj(diff.oldExtrinsics),
    },
    newState: {
      pallets: Object.fromEntries(diff.currentPallets.map((p) => [p.name, p.name])),
      storage: toObj(diff.newStorage),
      constants: toObj(diff.newConstants),
      extrinsics: toObj(diff.newExtrinsics),
    },
  }
}

export interface RuntimeDiffViewerProps {
  oldVersion: string
  newVersion: string
  oldState: Record<string, any>
  newState: Record<string, any>
}

export function RuntimeDiffViewer({ oldVersion, newVersion, oldState, newState }: RuntimeDiffViewerProps) {
  const [tab, setTab] = useState<'diff' | 'old' | 'new'>('diff')
  const delta = useMemo(() => diffPatcher.diff(oldState, newState), [oldState, newState])

  return (
    <div style={{ marginTop: 8 }}>
      <TabBar>
        <Tab $active={tab === 'old'} onClick={() => setTab('old')}>
          v{oldVersion}
        </Tab>
        <Tab $active={tab === 'diff'} onClick={() => setTab('diff')}>
          Diff
        </Tab>
        <Tab $active={tab === 'new'} onClick={() => setTab('new')}>
          v{newVersion}
        </Tab>
      </TabBar>
      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {tab === 'diff' && <DiffViewer oldState={oldState} delta={delta} newState={newState} />}
        {tab === 'old' && (
          <TreeWrap>
            <JSONTree data={oldState} theme={darkTheme} invertTheme={false} shouldExpandNodeInitially={() => true} />
          </TreeWrap>
        )}
        {tab === 'new' && (
          <TreeWrap>
            <JSONTree data={newState} theme={darkTheme} invertTheme={false} shouldExpandNodeInitially={() => true} />
          </TreeWrap>
        )}
      </div>
    </div>
  )
}
