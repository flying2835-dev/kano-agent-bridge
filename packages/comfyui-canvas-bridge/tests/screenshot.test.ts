import { describe, expect, it, vi } from 'vitest'
import { captureCanvasScreenshot } from '../src/screenshot.js'

describe('canvas screenshot capture', () => {
  it('test_screenshot_composites_dom_and_falls_back_to_canvas', async () => {
    const container = document.createElement('div')
    Object.defineProperty(container, 'clientWidth', { value: 1200 })
    Object.defineProperty(container, 'clientHeight', { value: 800 })
    const canvas = document.createElement('canvas')
    canvas.width = 1200
    canvas.height = 800
    canvas.toDataURL = vi.fn(() => 'data:image/png;base64,RkFMTEJBQ0s=')

    const domCaptureOk = vi.fn(async () => 'data:image/png;base64,RE9NQ0FQVFVSRQ==')
    const ok = await captureCanvasScreenshot(container, canvas, { domToPngImpl: domCaptureOk })
    expect(ok.mode).toBe('dom')
    expect(ok.dataUrl).toBe('data:image/png;base64,RE9NQ0FQVFVSRQ==')

    const domCaptureFail = vi.fn(async () => {
      throw new Error('tainted canvas')
    })
    const fallback = await captureCanvasScreenshot(container, canvas, {
      domToPngImpl: domCaptureFail
    })
    expect(fallback.mode).toBe('canvas-fallback')
    expect(fallback.dataUrl).toBe('data:image/png;base64,RkFMTEJBQ0s=')
  })
})
