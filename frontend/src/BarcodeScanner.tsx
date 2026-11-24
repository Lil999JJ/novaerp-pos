import { useCallback, useEffect, useRef, useState } from 'react'
import { Barcode, X } from 'lucide-react'
import type { IScannerControls } from '@zxing/browser'
import { useToast } from './toast-context'

type Capture = { stream?: MediaStream; controls?: IScannerControls }

function release(capture: Capture | null) {
  if (!capture) return
  try {
    capture.controls?.stop()
  } finally {
    capture.stream?.getTracks().forEach((track) => track.stop())
  }
}

function failureMessage(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return 'Da permiso de cámara en el navegador o escribe el código en el buscador.'
    }
    if (error.name === 'NotFoundError') return 'No encontramos una cámara. Escribe el código en el buscador.'
    if (error.name === 'NotReadableError') return 'La cámara está ocupada. Cierra la otra aplicación e inténtalo de nuevo.'
  }
  return 'No pudimos iniciar el lector. Intenta de nuevo o escribe el código.'
}

export function BarcodeScanner({ onCode }: { onCode: (code: string) => void }) {
  const { notify } = useToast()
  const video = useRef<HTMLVideoElement>(null)
  const session = useRef<Capture | null>(null)
  const preparingPreview = useRef(false)
  const handleCode = useRef(onCode)
  const [phase, setPhase] = useState<'idle' | 'starting' | 'active'>('idle')
  const [error, setError] = useState('')

  useEffect(() => { handleCode.current = onCode }, [onCode])
  const stop = useCallback(() => {
    const capture = session.current
    session.current = null
    release(capture)
    if (video.current) video.current.srcObject = null
    setPhase('idle')
  }, [])

  useEffect(() => {
    function pauseWhenHidden() {
      if (document.hidden && session.current) stop()
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    return () => {
      document.removeEventListener('visibilitychange', pauseWhenHidden)
      const capture = session.current
      session.current = null
      release(capture)
    }
  }, [stop])

  function reportError(detail: string) {
    setError(detail)
    notify(detail, 'error', 'camera')
  }

  async function start() {
    if (session.current) return
    if (preparingPreview.current) {
      reportError('La cámara se está cerrando. Intenta abrirla en unos segundos.')
      return
    }
    setError('')
    if (!window.isSecureContext) {
      reportError('Abre NovaERP por HTTPS para usar la cámara o escribe el código.')
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      reportError('Este navegador no permite acceder a la cámara. Escribe el código en el buscador.')
      return
    }
    const capture: Capture = {}
    session.current = capture
    setPhase('starting')
    try {
      const { BarcodeFormat, BrowserMultiFormatReader } = await import('@zxing/browser')
      if (session.current !== capture) return
      capture.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' } },
      })
      if (session.current !== capture) {
        release(capture)
        return
      }
      const preview = video.current
      if (!preview) { stop(); return }
      const reader = new BrowserMultiFormatReader()
      reader.possibleFormats = [
        BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128, BarcodeFormat.CODE_39,
      ]
      setPhase('active')
      preparingPreview.current = true
      const controls = await reader.decodeFromStream(capture.stream, preview, (result, _, scanner) => {
        if (!result || session.current !== capture) return
        capture.controls = scanner
        stop()
        handleCode.current(result.getText())
      }).finally(() => { preparingPreview.current = false })
      if (session.current === capture) {
        capture.controls = controls
        notify('Cámara lista para escanear.', 'info', 'camera')
      } else if (capture.controls !== controls) controls.stop()
    } catch (failure) {
      if (session.current !== capture) return
      stop()
      reportError(failureMessage(failure))
    }
  }

  return (
    <div className="barcode-scanner">
      {phase === 'idle' ? <button type="button" aria-label="Escanear con cámara" onClick={() => void start()}>
        <Barcode size={18} aria-hidden="true" /><span className="scanner-text">Escanear con cámara</span>
        <span className="scanner-short">Cámara</span>
      </button> : <button type="button" onClick={stop}><X size={18} aria-hidden="true" /><span>Cerrar cámara</span></button>}
      {error && <p className="alert" role="alert">{error}</p>}
      {phase !== 'idle' && <p role="status">{phase === 'starting' ? 'Abriendo cámara…' : 'Coloca un código de barras frente a la cámara.'}</p>}
      <video ref={video} hidden={phase === 'idle'} playsInline muted aria-label="Vista de la cámara para leer códigos" />
    </div>
  )
}
