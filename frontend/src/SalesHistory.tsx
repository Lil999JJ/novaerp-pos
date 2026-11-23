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

export function SalesHistory({ busy, onOpenReceipt }: {
  busy: boolean; onOpenReceipt: (saleId: number) => void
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
    <>
      <form className="panel finance-filters" onSubmit={search}>
        <label>Ticket o cliente<input type="search" value={filters.q} maxLength={140}
          onChange={(event) => setFilters({ ...filters, q: event.target.value })} /></label>
        <label>Desde<input type="date" value={filters.start} max={filters.end || undefined}
          onChange={(event) => setFilters({ ...filters, start: event.target.value })} /></label>
        <label>Hasta<input type="date" value={filters.end} min={filters.start || undefined}
          onChange={(event) => setFilters({ ...filters, end: event.target.value })} /></label>
        <button className="primary">Buscar</button>
        <button type="button" onClick={() => { setFilters(emptyFilters); load(emptyFilters) }}>Limpiar</button>
      </form>
      <section className="panel" aria-busy={!history && !error}>
        <h2>Historial de ventas</h2>
        {error ? <><p className="alert" role="alert">{error}</p>
          <button type="button" onClick={() => load(request.filters, request.cursors)}>Reintentar</button></>
          : !history ? <p className="empty" role="status">Cargando ventas…</p>
          : history.sales.length ? <div className="table-wrap"><table>
            <thead><tr><th>Venta</th><th>Fecha</th><th>Cliente</th><th className="number">Total</th><th aria-label="Acciones" /></tr></thead>
            <tbody>{history.sales.map((sale) => <tr key={sale.id}>
              <td>#{sale.id}</td><td>{date.format(new Date(sale.created_at))}</td>
              <td>{sale.customer_name || '—'}</td><td className="number">{currency.format(Number(sale.total))}</td>
              <td><button type="button" aria-label={'Ver ticket de venta ' + sale.id} disabled={busy}
                onClick={() => onOpenReceipt(sale.id)}>Ver ticket</button></td>
            </tr>)}</tbody>
          </table></div> : <p className="empty">No hay ventas para los filtros seleccionados.</p>}
        {(request.cursors.length > 0 || next) && <nav className="document-actions" aria-label="Páginas del historial">
          <button type="button" disabled={request.cursors.length === 0}
            onClick={() => load(request.filters, request.cursors.slice(0, -1))}>Anterior</button>
          <span>Página {request.cursors.length + 1}</span>
          <button type="button" disabled={!next}
            onClick={() => { if (next) load(request.filters, [...request.cursors, next]) }}>Siguiente</button>
        </nav>}
      </section>
    </>
  )
}
