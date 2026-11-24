import { FloatingFilters } from './FloatingForm'
import { useEffect, useState, type FormEvent } from 'react'
import { api, message } from './api'

type Filters = { q: string; start: string; end: string }
type History = {
  sales: { id: number; created_at: string; total: string; customer_name: string }[]
  next_before: string | null
}

const emptyFilters: Filters = { q: '', start: '', end: '' }
const date = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })

export function SalesHistory({ busy, selectedId, onOpenReceipt }: {
  busy: boolean; selectedId?: number; onOpenReceipt: (saleId: number, trigger: HTMLButtonElement) => void
}) {
  const [filters, setFilters] = useState(emptyFilters)
  const [request, setRequest] = useState({ filters: emptyFilters, cursors: [] as string[] })
  const [history, setHistory] = useState<History>()
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    const params = new URLSearchParams(request.filters)
    const before = request.cursors.at(-1)
    if (before) params.set('before', before)
    void api<History>('sales/?' + params.toString())
      .then((result) => { if (current) setHistory(result) })
      .catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [request])

  function load(filters: Filters, cursors: string[] = []) {
    setHistory(undefined)
    setError('')
    setRequest({ filters, cursors })
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    load({ ...filters, q: filters.q.trim() })
  }

  const next = history?.next_before
  return (
    <section className="panel sales-history" aria-labelledby="sales-history-title">
      <header className="sales-history-header">
        <h2 id="sales-history-title">Historial de ventas</h2>
      </header>
      <FloatingFilters>
        <form className="sales-filters" onSubmit={search}>
          <label>Ticket o cliente<input type="search" placeholder="Número o nombre" value={filters.q} maxLength={140}
            onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></label>
          <label>Desde<input type="date" value={filters.start} max={filters.end || undefined}
            onChange={(event) => setFilters({ ...filters, start: event.target.value })} /></label>
          <label>Hasta<input type="date" value={filters.end} min={filters.start || undefined}
            onChange={(event) => setFilters({ ...filters, end: event.target.value })} /></label>
          <button className="primary">Buscar</button>
          <button type="button" onClick={() => { setFilters(emptyFilters); load(emptyFilters) }}>Limpiar</button>
        </form>
      </FloatingFilters>
      <div aria-busy={!history && !error}>
        {error ? <div className="sales-history-state"><p className="alert" role="alert">{error}</p>
          <button type="button" onClick={() => load(request.filters, request.cursors)}>Reintentar</button></div>
          : !history ? <p className="sales-history-state" role="status">Cargando ventas…</p>
          : history.sales.length ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">Venta</th><th scope="col" className="sales-date">Fecha</th><th scope="col">Cliente</th>
              <th scope="col" className="number">Total</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{history.sales.map((sale) => <tr key={sale.id} data-selected={sale.id === selectedId || undefined}>
              <td><strong>#{sale.id}</strong><small className="sales-date-inline">{date.format(new Date(sale.created_at))}</small></td>
              <td className="sales-date">{date.format(new Date(sale.created_at))}</td>
              <td>{sale.customer_name || '—'}</td><td className="number">{currency.format(Number(sale.total))}</td>
              <td><button type="button" aria-label={'Ver ticket de venta ' + sale.id} disabled={busy}
                aria-expanded={sale.id === selectedId} aria-controls={sale.id === selectedId ? 'sale-receipt' : undefined}
                onClick={(event) => onOpenReceipt(sale.id, event.currentTarget)}>Ver ticket</button></td>
            </tr>)}</tbody>
          </table></div> : <p className="sales-history-state">No hay ventas para los filtros seleccionados.</p>}
        {(request.cursors.length > 0 || next) && <nav className="document-actions sales-pagination" aria-label="Páginas del historial">
          <button type="button" disabled={request.cursors.length === 0}
            onClick={() => load(request.filters, request.cursors.slice(0, -1))}>Anterior</button>
          <span>Página {request.cursors.length + 1}</span>
          <button type="button" disabled={!next}
            onClick={() => { if (next) load(request.filters, [...request.cursors, next]) }}>Siguiente</button>
        </nav>}
      </div>
    </section>
  )
}
