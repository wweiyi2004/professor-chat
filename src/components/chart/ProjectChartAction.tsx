import { useEffect, useRef, useState } from 'react'
import { drawDataPlot, exportDataPlot, maxCsvBytes, parseChartCsv, readChartPoints, type DataTable } from '../../services/chart/plot.js'
import type { ProjectAsset } from '../../services/project/types.js'
import { importWorkspaceAsset, projectCore, readWorkspaceAssetBytes } from '../../services/project/workspace.js'
import { useSettings } from '../../services/settings.js'
import { saveLocalBlob } from '../../utils/saveLocalFile.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import styles from '../project/WorkspaceModal.module.css'

const readAssetBlob = async (asset: ProjectAsset) => {
  const bytes = await readWorkspaceAssetBytes(asset.id, asset.projectId)
  return new Blob([new Uint8Array(bytes)], { type: asset.mimeType })
}

export const ProjectChartAction = ({ asset, className }: { asset: ProjectAsset; className: string }) => {
  const zh = useSettings((state) => state.locale === 'zh-CN')
  const [open, setOpen] = useState(false)
  if (!asset.projectId) {return null}
  const isChart = asset.derivation?.kind === 'data-chart'
  if (!isChart && asset.ext.toLowerCase() !== 'csv') {return null}

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {isChart ? (zh ? '查看图表' : 'View chart') : (zh ? '从此数据绘图' : 'Plot these data')}
      </button>
      {open ? (
        <Modal title={isChart ? (zh ? '数据图表' : 'Data chart') : (zh ? '从 CSV 绘图' : 'Plot from CSV')}
          closable onClose={() => setOpen(false)} className={styles.modal}
        >
          {isChart ? <StoredChart asset={asset} zh={zh} /> : <ChartEditor asset={asset} zh={zh} />}
        </Modal>
      ) : null}
    </>
  )
}

const ChartEditor = ({ asset, zh }: { asset: ProjectAsset; zh: boolean }) => {
  const [table, setTable] = useState<DataTable | null>(null)
  const [xColumn, setXColumn] = useState(0)
  const [yColumn, setYColumn] = useState(1)
  const [error, setError] = useState('')
  const [valid, setValid] = useState(false)
  const [busy, setBusy] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let mounted = true
    const read = async () => {
      if (asset.sizeBytes > maxCsvBytes) {
        throw new Error(zh ? 'CSV 文件不能超过 8 MB' : 'The CSV must be at most 8 MB')
      }
      const bytes = await readWorkspaceAssetBytes(asset.id, asset.projectId)
      const parsed = parseChartCsv(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      if (mounted) {setTable(parsed)}
    }
    void read().catch((failure) => {
      if (mounted) {setError(failure instanceof Error ? failure.message : String(failure))}
    })
    return () => {mounted = false}
  }, [asset.id, asset.projectId, asset.sizeBytes, zh])

  useEffect(() => {
    if (!table || !canvas.current) {return}
    try {
      const points = readChartPoints(table, xColumn, yColumn)
      drawDataPlot(canvas.current, points, table.headings[xColumn], table.headings[yColumn], asset.name)
      setValid(true)
      setError('')
    } catch (failure) {
      setValid(false)
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [asset.name, table, xColumn, yColumn])

  const saveChart = async () => {
    if (!canvas.current || !table || !valid) {return}
    const name = `${asset.name.replace(/\.csv$/i, '')} - ${table.headings[yColumn]} vs ${table.headings[xColumn]}.png`
    setBusy(true)
    setError('')
    try {
      const blob = await exportDataPlot(canvas.current)
      const source = projectCore.getAsset(asset.id, asset.projectId)
      if (!source || source.sha256 !== asset.sha256) {
        throw new Error(zh ? '原始数据已更改或删除' : 'The source data changed or were deleted')
      }
      await importWorkspaceAsset({
        projectId: asset.projectId,
        name,
        mimeType: 'image/png',
        bytes: new Uint8Array(await blob.arrayBuffer()),
        sourceAssetId: asset.id,
        derivation: {
          kind: 'data-chart',
          params: {
            xColumn: table.headings[xColumn], yColumn: table.headings[yColumn],
            xColumnIndex: xColumn, yColumnIndex: yColumn, rowCount: table.rows.length,
            sourceSha256: asset.sha256, plotType: 'scatter',
          },
          createdAt: Date.now(),
        },
      })
      showToast(zh ? '已将图表保存到项目素材库' : 'Chart saved to the project library')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.section}>
      <div className={styles.meta}>{asset.name}</div>
      {error ? <div className={styles.errorText} role="alert">{error}</div> : null}
      {table ? (
        <>
          <div className={styles.row}>
            <label>
              {zh ? 'X 轴字段' : 'X-axis column'}
              <select className={styles.select} value={xColumn} disabled={busy}
                onChange={(event) => setXColumn(Number(event.target.value))}
              >
                {table.headings.map((heading, index) => <option key={index} value={index}>{heading}</option>)}
              </select>
            </label>
            <label>
              {zh ? 'Y 轴字段' : 'Y-axis column'}
              <select className={styles.select} value={yColumn} disabled={busy}
                onChange={(event) => setYColumn(Number(event.target.value))}
              >
                {table.headings.map((heading, index) => <option key={index} value={index}>{heading}</option>)}
              </select>
            </label>
          </div>
          <canvas ref={canvas} hidden={!valid} className={styles.imagePreview}
            aria-label={`${table.headings[yColumn]} vs ${table.headings[xColumn]}`}
          />
          {valid ? (
            <details>
              <summary>{zh ? `核对数据（共 ${table.rows.length} 行）` : `Inspect data (${table.rows.length} rows)`}</summary>
              <table>
                <thead><tr><th>{table.headings[xColumn]}</th><th>{table.headings[yColumn]}</th></tr></thead>
                <tbody>
                  {table.rows.slice(0, 8).map((row, index) => <tr key={index}><td>{row[xColumn]}</td><td>{row[yColumn]}</td></tr>)}
                </tbody>
              </table>
              {table.rows.length > 8 ? <div>{zh ? '显示前 8 行' : 'First 8 rows'}</div> : null}
            </details>
          ) : null}
          <Button variant="primary" size="m" disabled={!valid || busy} onClick={() => void saveChart()}>
            {zh ? '保存到项目素材库' : 'Save to project library'}
          </Button>
        </>
      ) : null}
    </div>
  )
}

const StoredChart = ({ asset, zh }: { asset: ProjectAsset; zh: boolean }) => {
  const [preview, setPreview] = useState('')
  const source = asset.sourceAssetId ? projectCore.getAsset(asset.sourceAssetId, asset.projectId) : null
  const params = asset.derivation?.params
  useEffect(() => {
    let mounted = true
    let url = ''
    void readAssetBlob(asset).then((blob) => {
      if (mounted) {
        url = URL.createObjectURL(blob)
        setPreview(url)
      }
    }).catch((failure) => {
      if (mounted) {showToast(failure instanceof Error ? failure.message : String(failure))}
    })
    return () => {
      mounted = false
      if (url) {URL.revokeObjectURL(url)}
    }
  }, [asset])

  const download = (file: ProjectAsset) => void readAssetBlob(file)
    .then((blob) => saveLocalBlob(file.name, blob))
    .catch((failure) => showToast(failure instanceof Error ? failure.message : String(failure)))

  return (
    <div className={styles.section}>
      <div className={styles.meta}>{String(params?.yColumn ?? '')} · {String(params?.xColumn ?? '')}</div>
      {preview ? <img src={preview} className={styles.imagePreview} alt={asset.name} /> : null}
      <div className={styles.row}>
        <Button variant="outlined" size="s" onClick={() => download(asset)}>{zh ? '导出 PNG' : 'Export PNG'}</Button>
        {source ? (
          <Button variant="outlined" size="s" onClick={() => download(source)}>
            {zh ? `原始数据 · ${source.name}` : `Source data · ${source.name}`}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
