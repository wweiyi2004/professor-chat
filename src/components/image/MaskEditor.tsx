import { useEffect, useRef, useState } from 'react'
import { readMaskSource } from '../../services/image/runtime.js'
import type { ImageScope } from '../../services/image/records.js'

export function MaskEditor({
  scope,
  id,
  onMask,
  zh,
}: {
  scope: ImageScope
  id: string
  onMask: (b: Blob | null) => void
  zh: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [image, setImage] = useState('')
  const [error, setError] = useState('')
  const [size, setSize] = useState(28)
  const last = useRef<[number, number] | null>(null)
  const changed = useRef(0)
  useEffect(() => {
    const ctrl = new AbortController()
    const revision = changed
    let url = ''
    void readMaskSource({ projectId: scope.projectId, sessionId: scope.sessionId }, id, ctrl.signal)
      .then((blob) => {
        if (!blob || ctrl.signal.aborted) {
          return
        }
        url = URL.createObjectURL(blob)
        setImage(url)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setError(String(e))
        }
      })
    return () => {
      ctrl.abort()
      URL.revokeObjectURL(url)
      revision.current++
    }
  }, [scope.projectId, scope.sessionId, id])
  const reset = () => {
    const c = canvas.current
    if (!c) {
      return
    }
    const ctx = c.getContext('2d')
    if (!ctx) {return}
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, c.width, c.height)
    changed.current++
    onMask(null)
  }
  const paint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget,
      r = c.getBoundingClientRect(),
      ctx = c.getContext('2d')
    if (!ctx || !r.width || !r.height) {return}
    const x = ((e.clientX - r.left) * c.width) / r.width,
      y = ((e.clientY - r.top) * c.height) / r.height,
      width = (size * c.width) / r.width
    ctx.globalCompositeOperation = 'destination-out'
    ctx.lineCap = 'round'
    ctx.lineWidth = width
    ctx.beginPath()
    ctx.moveTo(last.current?.[0] ?? x, last.current?.[1] ?? y)
    ctx.lineTo(x, y)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, width / 2, 0, Math.PI * 2)
    ctx.fill()
    last.current = [x, y]
  }
  const finish = () => {
    if (!last.current) {
      return
    }
    last.current = null
    const rev = ++changed.current
    canvas.current?.toBlob((b) => {
      if (changed.current === rev) {
        onMask(b)
      }
    }, 'image/png')
  }
  return (
    <fieldset>
      <legend>{zh ? '涂抹需要修改的区域' : 'Paint the region to edit'}</legend>
      <label>
        {zh ? '笔刷' : 'Brush'}{' '}
        <input
          type="range"
          min="3"
          max="100"
          value={size}
          onChange={(e) => setSize(+e.target.value)}
        />
      </label>
      <button type="button" onClick={reset}>
        {zh ? '清空蒙版' : 'Clear mask'}
      </button>
      {image && (
        <div
          style={{ position: 'relative', maxWidth: '100%', width: 'fit-content', lineHeight: 0 }}
        >
          <img
            src={image}
            alt=""
            style={{ maxWidth: '100%', maxHeight: '40vh' }}
            onLoad={(e) => {
              const c = canvas.current
              if (!c) {
                return
              }
              const img = e.currentTarget
              if (img.naturalWidth * img.naturalHeight > 24000000) {
                setError('Image too large for mask editing')
                return
              }
              c.width = img.naturalWidth
              c.height = img.naturalHeight
              reset()
            }}
          />
          {!error && (
            <canvas
              ref={canvas}
              aria-label={zh ? '编辑蒙版' : 'Edit mask'}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                opacity: 0.45,
                touchAction: 'none',
                cursor: 'crosshair',
              }}
              onPointerDown={(e) => {
                onMask(null)
                e.currentTarget.setPointerCapture(e.pointerId)
                last.current = null
                paint(e)
              }}
              onPointerMove={(e) => {
                if (last.current) {
                  paint(e)
                }
              }}
              onPointerUp={finish}
              onPointerCancel={finish}
            />
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}
