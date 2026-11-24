import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useState, type FormEvent } from 'react'
import { api, message } from './api'

const template = 'data:text/csv;charset=utf-8,' + encodeURIComponent('sku,nombre,codigo_barras,precio,itbis,stock\r\n')
const amount = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const path = 'products/import/'

type Preview = {
  products: { line: number; sku: string; name: string; barcode: string | null; price: string; tax_rate: string; stock: number }[]
  errors: { line: number; message: string }[]
}

export function ProductImport({ csrf, onCancel, onImported }: {
  csrf?: string; onCancel: () => void; onImported: (count: number) => void
}) {
  const { notify } = useToast()
  const [file, setFile] = useState<File>()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function validate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file || busy) return
    setPreview(undefined)
    setError('')
    if (file.size > 48 * 1024) { setError('Selecciona un CSV de hasta 48 KB.'); return }
    setBusy(true)
    try {
      let content
      try { content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()) }
      catch { throw new Error('Guarda el CSV con codificación UTF-8 y vuelve a seleccionarlo.') }
      const payload = { csv: content, action: 'preview' }
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 64 * 1024) {
        throw new Error('El archivo es demasiado grande para procesarlo. Divídelo en dos lotes.')
      }
      const result = await api<Preview>(path, csrf, payload)
      setPreview(result)
      notify(result.errors.length ? 'El CSV tiene filas que debes corregir.' : 'CSV validado. Revisa los productos antes de importar.',
        result.errors.length ? 'error' : 'info')
      setText(content)
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    }
    finally { setBusy(false) }
  }

  async function confirm() {
    if (busy || !preview?.products.length || preview.errors.length) return
    setBusy(true)
    setError('')
    try {
      const result = await api<{ imported: number }>(path, csrf, { csv: text, action: 'commit' })
      onImported(result.imported)
    } catch (failure) {
      setPreview(undefined)
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    } finally { setBusy(false) }
  }

  return <FloatingForm title="Importar productos" busy={busy} onClose={onCancel}>
    <section className="panel product-form">
      <form className="finance-filters" onSubmit={(event) => void validate(event)}>
        <label>Archivo CSV<input type="file" accept=".csv,text/csv" required disabled={busy} onChange={(event) => {
          setFile(event.target.files?.[0]); setPreview(undefined); setError(''); setText('')
        }} /></label>
        <button type="submit" disabled={busy}>Validar archivo</button>
        <button type="button" disabled={busy} onClick={onCancel}>Cerrar</button>
        <a className="button-link" href={template} onClick={() => notify('Descarga de la plantilla solicitada.', 'info', 'export')} download="plantilla-productos.csv">Descargar plantilla</a>
      </form>
      <p>Usa CSV en UTF-8 con hasta 200 productos por archivo.</p>
      {error && <p className="alert" role="alert">{error}</p>}
      {preview && <>
        {preview.errors.length > 0 && <div className="alert" role="alert">
          <p>Corrige estas filas antes de importar.</p>
          <ul>{preview.errors.map((entry) => <li key={entry.line}>Fila {entry.line}. {entry.message}</li>)}</ul>
        </div>}
        {preview.products.length > 0 && <div className="table-wrap"><table>
          <caption>Productos válidos · {preview.products.length}</caption>
          <thead><tr><th>Fila</th><th>SKU</th><th>Producto</th><th>Código de barras</th>
            <th className="number">Precio antes de ITBIS</th><th className="number">ITBIS (%)</th><th className="number">Stock inicial</th></tr></thead>
          <tbody>{preview.products.map((row) => <tr key={row.line}>
            <td>{row.line}</td><td>{row.sku}</td><td>{row.name}</td><td>{row.barcode || '—'}</td>
            <td className="number">{amount.format(Number(row.price))}</td><td className="number">{row.tax_rate}</td>
            <td className="number">{row.stock}</td>
          </tr>)}</tbody>
        </table></div>}
        <button className="primary" type="button" disabled={busy || Boolean(preview.errors.length) || !preview.products.length}
          onClick={() => void confirm()}>Confirmar importación</button>
      </>}
    </section>
  </FloatingForm>
}
