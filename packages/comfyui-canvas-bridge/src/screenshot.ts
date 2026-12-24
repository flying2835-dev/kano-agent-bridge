import { domToPng } from 'modern-screenshot'
import type { ScreenshotResult } from './types.js'

export interface CaptureScreenshotOptions {
  timeoutMs?: number
  domToPngImpl?: (node: HTMLElement, options?: Record<string, unknown>) => Promise<string>
}

export async function captureCanvasScreenshot(
  container: HTMLElement | null,
  canvasEl: HTMLCanvasElement | null,
  options: CaptureScreenshotOptions = {}
): Promise<ScreenshotResult> {
  const timeoutMs = options.timeoutMs ?? 8000
  const domCapture = options.domToPngImpl ?? ((el, opts) => domToPng(el, opts))
  const width = container?.clientWidth || canvasEl?.width || 0
  const height = container?.clientHeight || canvasEl?.height || 0

  if (container) {
    try {
      const dataUrl = await Promise.race<string>([
        domCapture(container, {
          scale: 1,
          quality: 0.92
        }),
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error('DOM screenshot timed out')), timeoutMs)
        )
      ])
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return { dataUrl, width, height, mode: 'dom' }
      }
    } catch {
      // Fall back to direct LiteGraph <canvas> capture below.
    }
  }

  if (canvasEl && typeof canvasEl.toDataURL === 'function') {
    const dataUrl = canvasEl.toDataURL('image/png')
    return {
      dataUrl,
      width: canvasEl.width || width,
      height: canvasEl.height || height,
      mode: 'canvas-fallback'
    }
  }

  throw new Error('Unable to capture ComfyUI canvas screenshot: no container or canvas found')
}
