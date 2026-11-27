import assert from 'node:assert/strict'
import { drawDataPlot, parseChartCsv, readChartPoints } from './plot.js'
import { MemoryBinaryStorage, ProjectWorkspaceStore } from '../project/store.js'

const text = '\ufeff"Time (s)","Voltage, mV",note\r\n0,12,"test ""A"""\r\n2.5,1.5e1,"two\nlines"\r\n5,18,test\r\n'
const table = parseChartCsv(text)
assert.deepEqual(table.headings, ['Time (s)', 'Voltage, mV', 'note'])
assert.equal(table.rows[1][2], 'two\nlines')
const points = readChartPoints(table, 0, 1)
assert.deepEqual(points, [{ x: 0, y: 12 }, { x: 2.5, y: 15 }, { x: 5, y: 18 }])
assert.throws(() => readChartPoints(table, 0, 2), /row 1, column 3/)
assert.throws(() => readChartPoints(parseChartCsv('x,y\n0,\n'), 0, 1), /finite number/)
assert.throws(() => parseChartCsv('x,y\n"0,1'), /unterminated/)

const painted: [number, number][] = []
const labels: string[] = []
const noop = () => {}
const ctx = {
  fillRect: noop, beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop,
  strokeRect: noop, save: noop, translate: noop, rotate: noop, restore: noop, fill: noop,
  arc: (x: number, y: number) => painted.push([x, y]),
  fillText: (value: string) => labels.push(value),
}
const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
drawDataPlot(canvas, points, table.headings[0], table.headings[1], 'readings.csv')
assert.deepEqual(painted, [[130, 490], [525, 278], [920, 66]])
assert.ok(labels.includes('Time (s)') && labels.includes('Voltage, mV'))
assert.ok(labels.includes('5') && labels.includes('12') && labels.includes('18'))

const storage = new MemoryBinaryStorage()
let id = 0
const nextId = () => `chart-${++id}`
const core = new ProjectWorkspaceStore(storage, nextId)
const { id: projectId } = core.createProject({ name: 'Measurements' })
const csv = await core.importAsset({
  projectId, name: 'readings.csv', mimeType: 'text/csv', bytes: new TextEncoder().encode(text),
})
const pngBytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
const chart = await core.importAsset({
  projectId, name: 'voltage.png', mimeType: 'image/png', bytes: pngBytes, sourceAssetId: csv.id,
  derivation: { kind: 'data-chart', params: { rowCount: points.length, sourceSha256: csv.sha256 }, createdAt: 1 },
})
const restored = new ProjectWorkspaceStore(storage, nextId)
restored.hydrateSnapshot(core.exportSnapshot())
assert.equal(restored.getAsset(chart.id, projectId)?.sourceAssetId, csv.id)
assert.equal(restored.getAsset(chart.id, projectId)?.derivation?.params?.sourceSha256, csv.sha256)
assert.deepEqual(await restored.readAssetBytes(chart.id, projectId), pngBytes)
