export type DataTable = { headings: string[]; rows: string[][] }
export type DataPoint = { x: number; y: number }
export const maxCsvBytes = 8 * 1024 * 1024

export const parseChartCsv = (text: string): DataTable => {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let closedQuote = false
  const finishField = () => {
    row.push(field)
    field = ''
    closedQuote = false
  }
  const finishRow = () => {
    finishField()
    if (row.length > 1 || row.some((value) => value.trim())) {
      rows.push(row)
    }
    if (rows.length > 50_001) {
      throw new Error('The CSV must contain at most 50,000 data rows')
    }
    row = []
  }

  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char !== '"') {
        field += char
      } else if (text[index + 1] === '"') {
        field += char
        index += 1
      } else {
        quoted = false
        closedQuote = true
      }
    } else if (char === ',') {
      finishField()
    } else if (char === '\r' || char === '\n') {
      finishRow()
      if (char === '\r' && text[index + 1] === '\n') {index += 1}
    } else if (char === '"' && !field && !closedQuote) {
      quoted = true
    } else if (closedQuote || char === '"') {
      throw new Error('The CSV contains a malformed quoted field')
    } else {
      field += char
    }
  }
  if (quoted) {throw new Error('The CSV contains an unterminated quoted field')}
  finishRow()
  const headings = rows.shift()?.map((value) => value.trim())
  if (!headings || headings.length < 2 || !rows.length || headings.some((value) => !value) ||
      rows.some((values) => values.length !== headings.length)) {
    throw new Error('The CSV needs a header and rows with the same number of columns')
  }
  return { headings, rows }
}

export const readChartPoints = (table: DataTable, xColumn: number, yColumn: number): DataPoint[] => {
  if (xColumn === yColumn || !table.headings[xColumn] || !table.headings[yColumn]) {
    throw new Error('Choose two distinct columns')
  }
  const asNumber = (input: string, row: number, column: number) => {
    const value = input.trim()
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(Number(value))) {
      throw new Error(`Data row ${row + 1}, column ${column + 1} must be a finite number`)
    }
    return Number(value)
  }
  return table.rows.map((row, index) => ({
    x: asNumber(row[xColumn], index, xColumn),
    y: asNumber(row[yColumn], index, yColumn),
  }))
}

const limits = (points: DataPoint[], axis: keyof DataPoint): readonly [number, number] => {
  let min = Infinity
  let max = -Infinity
  for (const point of points) {
    min = Math.min(min, point[axis])
    max = Math.max(max, point[axis])
  }
  if (min === max) {
    const margin = Math.abs(min) * 0.05 || 1
    return [Math.max(-Number.MAX_VALUE, min - margin), Math.min(Number.MAX_VALUE, max + margin)]
  }
  if (!Number.isFinite(max - min)) {
    throw new Error('The selected column has too large a numeric range')
  }
  return [min, max]
}

export const drawDataPlot = (
  canvas: HTMLCanvasElement,
  points: DataPoint[],
  xLabel: string,
  yLabel: string,
  heading: string
) => {
  canvas.width = 960
  canvas.height = 600
  const ctx = canvas.getContext('2d')
  if (!ctx) {throw new Error('Could not initialize chart rendering')}
  const plot = { left: 130, right: 920, top: 66, bottom: 490 }
  const [minX, maxX] = limits(points, 'x')
  const [minY, maxY] = limits(points, 'y')
  const width = plot.right - plot.left
  const height = plot.bottom - plot.top
  const format = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8, useGrouping: false })
  const tickLabel = (value: number) => {
    const magnitude = Math.abs(value)
    return magnitude > 1e8 || (magnitude > 0 && magnitude < 1e-6)
      ? value.toExponential(5)
      : format.format(value)
  }

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#192c39'
  ctx.font = 'bold 24px sans-serif'
  ctx.fillText(heading, plot.left, 36, width)
  ctx.font = '14px sans-serif'
  ctx.lineWidth = 1
  ctx.strokeStyle = '#d5e2e8'
  for (let tick = 0; tick <= 5; tick += 1) {
    const fraction = tick / 5
    const x = plot.left + fraction * width
    const y = plot.bottom - fraction * height
    ctx.beginPath()
    ctx.moveTo(x, plot.top)
    ctx.lineTo(x, plot.bottom)
    ctx.moveTo(plot.left, y)
    ctx.lineTo(plot.right, y)
    ctx.stroke()
    ctx.textAlign = 'center'
    ctx.fillText(tickLabel(minX + fraction * (maxX - minX)), x, plot.bottom + 24)
    ctx.textAlign = 'right'
    ctx.fillText(tickLabel(minY + fraction * (maxY - minY)), plot.left - 12, y + 5)
  }
  ctx.strokeStyle = '#415968'
  ctx.strokeRect(plot.left, plot.top, width, height)
  ctx.font = '17px sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(xLabel, plot.left + width / 2, plot.bottom + 66, width)
  ctx.save()
  ctx.translate(20, plot.top + height / 2)
  ctx.rotate(-Math.PI / 2)
  ctx.fillText(yLabel, 0, 0, height)
  ctx.restore()

  ctx.fillStyle = '#066c81'
  for (const point of points) {
    const x = plot.left + (point.x - minX) / (maxX - minX) * width
    const y = plot.bottom - (point.y - minY) / (maxY - minY) * height
    ctx.beginPath()
    ctx.arc(x, y, 3, 0, 2 * Math.PI)
    ctx.fill()
  }
}

export const exportDataPlot = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {resolve(blob)}
      else {reject(new Error('Could not encode the chart as PNG'))}
    }, 'image/png')
  })
