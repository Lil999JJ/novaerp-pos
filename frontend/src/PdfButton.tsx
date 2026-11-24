import { Download, FileText } from 'lucide-react'
import { useState } from 'react'
import { message } from './api'
import type { Printable, ThermalWidth } from './print-pdf'
import { useToast } from './toast-context'
import './PdfButton.css'

const paperPreference = 'novaerp.thermal-width'

function preferredWidth(): ThermalWidth {
  try {
    return window.localStorage.getItem(paperPreference) === '80' ? 80 : 58
  } catch {
    return 58
  }
}

export function PdfButton({ label, document, thermal, disabled }: {
  label: string
  document: Printable | (() => Promise<Printable>)
  thermal?: boolean
  disabled?: boolean
}) {
  const { notify } = useToast()
  const [width, setWidth] = useState(preferredWidth)
  const [busy, setBusy] = useState(false)

  async function makePdf(download: boolean) {
    if (busy || disabled) return
    let preview: Window | null = null
    setBusy(true)
    try {
      if (!download) preview = window.open('', '_blank')
      if (preview) {
        preview.opener = null
        preview.document.title = 'Preparando PDF'
        preview.document.body.textContent = 'Preparando PDF…'
      }
      const [{ createPdf }, data] = await Promise.all([
        import('./print-pdf'),
        typeof document === 'function' ? document() : document,
      ])
      const pdf = createPdf(data, thermal ? width : undefined)
      if (!preview) {
        pdf.save(data.fileName + '.pdf')
        notify('Descarga del PDF solicitada.', 'info', 'print')
      } else if (!preview.closed) {
        const url = URL.createObjectURL(pdf.output('blob'))
        preview.location.replace(url)
        window.setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
        notify('PDF listo para imprimir o guardar.', 'info', 'print')
      }
    } catch (failure) {
      preview?.close()
      notify(message(failure), 'error', 'print')
    } finally {
      setBusy(false)
    }
  }

  return <div className="pdf-actions">
    {thermal && <label>Papel térmico
      <select value={width} disabled={busy} onChange={(event) => {
        const next = event.target.value === '80' ? 80 : 58
        setWidth(next)
        try { window.localStorage.setItem(paperPreference, String(next)) } catch { /* Keep the in-memory choice. */ }
      }}>
        <option value={58}>58 mm</option>
        <option value={80}>80 mm</option>
      </select>
    </label>}
    <button type="button" disabled={disabled || busy} onClick={() => void makePdf(false)}>
      <FileText size={16} aria-hidden="true" />{busy ? 'Preparando PDF…' : label}
    </button>
    <button type="button" className="pdf-download" aria-label="Descargar PDF" title="Descargar PDF"
      disabled={disabled || busy} onClick={() => void makePdf(true)}><Download size={17} aria-hidden="true" /></button>
  </div>
}
