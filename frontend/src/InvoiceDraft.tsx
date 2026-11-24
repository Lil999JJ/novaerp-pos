import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useState, type FormEvent } from 'react'
import { message, upload } from './api'
import type { Customer } from './Commerce'

export type InvoiceProduct = { id: number; name: string; sku: string; barcode: string | null; active: boolean }
export type InvoiceLine = {
  description: string; code: string; quantity: number | null; unit_cost: string; catalog_matches: InvoiceProduct[]
}
export type InvoiceDraft = {
  supplier: Pick<Customer, 'id' | 'name' | 'document'> | null
  supplier_name: string; supplier_document: string; invoice_number: string; currency: string; lines: InvoiceLine[]
}

const formats = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' }
const allowedTypes = new Set(Object.values(formats))

export function InvoiceDraftPanel({ csrf, onUse, onClose }: {
  csrf?: string; onUse: (draft: InvoiceDraft) => void; onClose: () => void
}) {
  const { notify } = useToast()
  const [file, setFile] = useState<File>()
  const [draft, setDraft] = useState<InvoiceDraft>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function chooseFile(next?: File) {
    setFile(next)
    setDraft(undefined)
    setError('')
  }

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    const suffix = file.name.split('.').at(-1)?.toLowerCase()
    const mime = allowedTypes.has(file.type) ? file.type
      : suffix && Object.hasOwn(formats, suffix) ? formats[suffix as keyof typeof formats] : undefined
    if (!mime) { setError('Selecciona un PDF, JPG o PNG.'); return }
    if (file.size > 5 * 1024 * 1024) { setError('El documento supera el límite de 5 MB.'); return }
    setDraft(undefined)
    setBusy(true)
    setError('')
    try {
      const result = await upload<{ draft: InvoiceDraft }>('purchases/invoice-draft/', file, mime, csrf)
      setDraft(result.draft)
      notify('Borrador listo para revisar.', 'info')
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    }
    finally { setBusy(false) }
  }

  return <FloatingForm title="Borrador desde factura" busy={busy} onClose={onClose}>
    <section className="panel">
      <p>Pega una imagen de la factura o selecciona el archivo. Revisa el borrador antes de usarlo.</p>
      <div tabIndex={0} className="invoice-paste" aria-label="Pegar documento de la factura" onPaste={(event) => {
        const pasted = Array.from(event.clipboardData.files).find((item) => allowedTypes.has(item.type))
        if (!busy && pasted) {
          event.preventDefault()
          chooseFile(pasted)
        }
      }}>{file ? file.name : 'Haz clic aquí y pega la imagen de la factura'}</div>
      <form className="finance-filters" onSubmit={(event) => void analyze(event)}>
        <label>Factura en PDF, JPG o PNG<input type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={busy}
          onChange={(event) => chooseFile(event.target.files?.[0])} /></label>
        <button className="primary" disabled={busy || !file}>{busy ? 'Preparando…' : 'Preparar borrador'}</button>
        <button type="button" disabled={busy} onClick={onClose}>Cerrar</button>
      </form>
      {error && <p className="alert" role="alert">{error}</p>}
      {draft && <>
        <p>Proveedor leído {draft.supplier_name || 'sin identificar'} · Factura {draft.invoice_number || 'sin número identificado'}</p>
        {draft.supplier_document && <p>RNC o cédula {draft.supplier_document} · {draft.supplier ? 'Proveedor registrado' : 'Sin coincidencia en el directorio'}</p>}
        <p>Moneda {draft.currency || 'sin identificar'}. Revisa los datos contra el documento original.</p>
        {draft.currency !== 'DOP' && <p className="alert">La orden de compra usa RD$. Verifica la moneda y los costos antes de completar la orden.</p>}
        <div className="table-wrap"><table>
          <thead><tr><th>Descripción</th><th>Código</th><th>Cantidad</th><th>Costo unitario antes de impuestos</th><th>Catálogo</th></tr></thead>
          <tbody>{draft.lines.map((line, index) => <tr key={index}>
            <td>{line.description || '—'}</td><td>{line.code || '—'}</td><td>{line.quantity ?? '—'}</td><td>{line.unit_cost || '—'}</td>
            <td>{line.catalog_matches.length ? line.catalog_matches.map((match) =>
              match.name + (match.active ? '' : ' (inactivo)')).join(' · ') : line.code ? 'Sin coincidencia' : 'Sin código'}</td>
          </tr>)}</tbody>
        </table></div>
        <button type="button" className="primary" onClick={() => onUse(draft)}>Pasar al formulario</button>
      </>}
    </section>
  </FloatingForm>
}
