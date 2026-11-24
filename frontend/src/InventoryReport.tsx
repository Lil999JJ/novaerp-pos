import { useToast } from './toast-context'
import { FloatingFilters } from './FloatingForm'
import { useEffect, useState, type FormEvent } from 'react'
import { api, message } from './api'
import { PdfButton } from './PdfButton'
import type { Printable } from './print-pdf'

const labels = { out: 'Agotado', low: 'Bajo stock', available: 'Disponible', inactive: 'Inactivo' }
const filtersByStock = { active: 'Todos los activos', ...labels }
const initialFilters: { status: keyof typeof filtersByStock; low: string; q: string } = { status: 'active', low: '5', q: '' }
const path = 'reports/inventory/'
const integer = new Intl.NumberFormat('es-DO')

type Row = { id: number; sku: string; name: string; barcode: string | null; stock: number; status: keyof typeof labels }
type Results = { products: Row[]; count: number; has_next: boolean }

function InventoryTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p className="empty">No hay productos con esos filtros.</p>
  return <div className="table-wrap"><table className="inventory-report-table">
    <thead><tr><th scope="col" className="inventory-report-code">SKU</th><th scope="col">Producto</th>
      <th scope="col" className="inventory-report-code">Código de barras</th><th scope="col" className="number">Existencias</th><th scope="col">Estado</th></tr></thead>
    <tbody>{rows.map((row) => <tr key={row.id}>
      <td className="inventory-report-code">{row.sku}</td>
      <td>{row.name}<small className="inventory-report-inline-code">SKU {row.sku}{row.barcode && <><br />Código {row.barcode}</>}</small></td>
      <td className="inventory-report-code">{row.barcode || '—'}</td>
      <td className="number">{integer.format(row.stock)}</td><td>{labels[row.status]}</td>
    </tr>)}</tbody>
  </table></div>
}

export function InventoryReport() {
  const { notify } = useToast()
  const [filters, setFilters] = useState(initialFilters)
  const [query, setQuery] = useState({ filters: initialFilters, page: 1 })
  const [report, setReport] = useState<Results>()
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    const params = new URLSearchParams({ ...query.filters, page: String(query.page) })
    void api<Results>(path + '?' + params).then((result) => {
      if (current) setReport(result)
    }).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [query])

  function load(next: typeof query) {
    setReport(undefined)
    setError('')
    setQuery(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    load({ filters: { ...filters, q: filters.q.trim() }, page: 1 })
  }

  async function printable(): Promise<Printable> {
    const params = new URLSearchParams({ ...query.filters, format: 'print' })
    const { products } = await api<{ products: Row[] }>(path + '?' + params)
    const details: [string, string][] = [
      ['Estado', filtersByStock[query.filters.status]], ['Stock bajo hasta', integer.format(Number(query.filters.low))],
      ['Productos', integer.format(products.length)],
    ]
    if (query.filters.q) details.push(['Búsqueda', query.filters.q])
    return {
      title: 'Reporte de inventario', fileName: 'reporte-inventario', details,
      sections: [{ title: 'Existencias por producto', columns: ['SKU', 'Producto', 'Código de barras', 'Existencias', 'Estado'], numbers: [3],
        rows: products.map((row) => [row.sku, row.name, row.barcode || '—', integer.format(row.stock), labels[row.status]]) }],
    }
  }

  const exportUrl = '/api/' + path + '?' + new URLSearchParams({ ...query.filters, format: 'csv' })
  return <>
    <FloatingFilters>
      <form className="panel finance-filters inventory-report-filters" onSubmit={search}>
        <label>Producto<input type="search" maxLength={140} value={filters.q} placeholder="Nombre, SKU o código de barras"
          onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></label>
        <label>Estado<select value={filters.status}
          onChange={(event) => setFilters({ ...filters, status: event.target.value as keyof typeof filtersByStock })}>
          {Object.entries(filtersByStock).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Límite de stock bajo<input type="number" min="0" max="2147483647" step="1" required value={filters.low}
          onChange={(event) => setFilters({ ...filters, low: event.target.value })} /></label>
        <button className="primary">Consultar</button>
        <button type="button" onClick={() => {
          setFilters(initialFilters); load({ filters: initialFilters, page: 1 })
        }}>Limpiar</button>
      </form>
    </FloatingFilters>
    <section className="panel stock-report" aria-busy={!report && !error}>
      <header className="section-actions">
        <div>
          <h2>Existencias por producto</h2>
          {report && <p>{filtersByStock[query.filters.status]} · Bajo stock hasta {integer.format(Number(query.filters.low))}
            {query.filters.q && ' · Búsqueda: ' + query.filters.q}</p>}
        </div>
        {report && <div className="document-actions print-action">
          <a href={exportUrl} onClick={() => notify('Descarga del CSV solicitada.', 'info', 'export')} className="button-link">Descargar CSV</a>
          <PdfButton label="Abrir inventario PDF" document={printable} disabled={!report.count} />
        </div>}
      </header>
      {error ? <><p className="alert" role="alert">{error}</p>
        <button type="button" onClick={() => load({ ...query })}>Reintentar</button></>
        : !report ? <p className="empty" role="status">Cargando existencias…</p>
        : <>
          <div>
            <p>{integer.format(report.count)} {report.count === 1 ? 'producto' : 'productos'}</p>
            <InventoryTable rows={report.products} />
          </div>
          {(query.page > 1 || report.has_next) && <nav className="document-actions print-action" aria-label="Páginas del reporte">
            <button type="button" disabled={query.page === 1}
              onClick={() => load({ ...query, page: query.page - 1 })}>Anterior</button>
            <span>Página {query.page}</span>
            <button type="button" disabled={!report.has_next}
              onClick={() => load({ ...query, page: query.page + 1 })}>Siguiente</button>
          </nav>}
        </>}
    </section>
  </>
}
