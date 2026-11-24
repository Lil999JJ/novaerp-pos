import { ChevronRight } from 'lucide-react'
import { FloatingFilters } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, message } from './api'
import { cashDirections, methods } from './payments'
import { PdfButton } from './PdfButton'
import type { Printable } from './print-pdf'

type CashMovement = { id: number; direction: keyof typeof cashDirections; amount: string; reason: string; created_at: string }

export type Shift = {
  id: number; opened_at: string; closed_at: string | null
  opening_cash: string; expected_cash: string; counted_cash: string | null; difference: string | null
  sale_count: number; sales_total: string
  refunded_total: string; refunded_cash: string; voided_total: string
  cash_in: string; cash_out: string; cash_collections: string; cash_movements: CashMovement[]
  payment_totals: { method: keyof typeof methods; confirmed: string; pending: string; refunded: string; voided: string }[]
}

type Closing = Shift & { cashier_username: string }
type Summary = Pick<Closing, 'id' | 'closed_at' | 'cashier_username' | 'counted_cash'>
type History = { shifts: Summary[]; has_next: boolean }

const emptyFilters = { start: '', end: '', cashier: '' }
const date = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const amount = (value: string | null) => value === null ? '—' : currency.format(Number(value))
const time = (value: string | null) => value ? date.format(new Date(value)) : '—'

export function ShiftClosingDocument({ closing, cashier, onClose }: {
  closing: Shift; cashier?: string; onClose?: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const fromHistory = Boolean(onClose)
  const difference = closing.difference === null ? null : Number(closing.difference)
  const cashStatus = difference === null ? 'Sin conteo' : difference < 0 ? 'Faltante' : difference > 0 ? 'Sobrante' : 'Caja cuadrada'
  const printable: Printable = {
    title: 'Cierre de turno #' + closing.id, fileName: 'cierre-' + closing.id,
    details: [['Cajero', cashier || '—'], ['Apertura', time(closing.opened_at)], ['Cierre', time(closing.closed_at)]],
    sections: [
      { title: 'Cuadre de caja', values: [['Efectivo esperado', amount(closing.expected_cash)],
        ['Efectivo contado', amount(closing.counted_cash)]], total: [cashStatus, amount(closing.difference)] },
      { title: 'Efectivo del turno', values: [['Fondo inicial', amount(closing.opening_cash)], ['Entradas', amount(closing.cash_in)],
        ['Cobros de crédito en efectivo', amount(closing.cash_collections)], ['Salidas', amount(closing.cash_out)],
        ['Reembolsos en efectivo', amount(closing.refunded_cash)]] },
      { title: 'Ventas y devoluciones', values: [['Ventas registradas', String(closing.sale_count)], ['Total vendido', amount(closing.sales_total)],
        ['Reembolsos del turno', amount(closing.refunded_total)], ['Anulado sin reembolso', amount(closing.voided_total)]] },
      { title: 'Totales por medio de pago', columns: ['Método', 'Confirmado', 'Pendiente', 'Reembolsado', 'Anulado'], numbers: [1, 2, 3, 4],
        rows: closing.payment_totals.map((payment) => [
          methods[payment.method], amount(payment.confirmed), amount(payment.pending), amount(payment.refunded), amount(payment.voided),
        ]) },
      ...(closing.cash_movements.length ? [{
        title: 'Movimientos de efectivo', columns: ['Fecha', 'Tipo', 'Motivo', 'Importe'], numbers: [3],
        rows: closing.cash_movements.map((entry) => [
          time(entry.created_at), cashDirections[entry.direction], entry.reason, amount(entry.amount),
        ]),
      }] : []),
    ],
  }
  useEffect(() => { if (fromHistory) heading.current?.focus() }, [closing.id, fromHistory])

  return (
    <section className="panel shift-report shift-closing-document" aria-labelledby="closing-title">
      <header className="closing-heading">
        <div>
          <h2 id="closing-title" ref={heading} tabIndex={onClose ? -1 : undefined}>Cierre de turno #{closing.id}</h2>
          {cashier && <p>Cajero: {cashier}</p>}
          <p>Apertura {time(closing.opened_at)}</p>
          <p>Cierre {time(closing.closed_at)}</p>
        </div>
        <div className="document-actions print-action report-actions">
          {onClose && <button type="button" onClick={onClose}>Volver al historial</button>}
          <PdfButton label="Abrir cierre PDF" document={printable} />
        </div>
      </header>
      <dl className="closing-totals report-lead">
        <div className="report-figure" data-variance={difference === null ? 'unknown' : difference === 0 ? 'balanced' : 'different'}>
          <dt>Diferencia de caja</dt><dd>{amount(closing.difference)}</dd><dd className="cash-variance-label">{cashStatus}</dd>
        </div>
        <div><dt>Efectivo esperado</dt><dd>{amount(closing.expected_cash)}</dd></div>
        <div><dt>Efectivo contado</dt><dd>{amount(closing.counted_cash)}</dd></div>
      </dl>
      <div className="report-breakdown">
        <div><h3>Efectivo del turno</h3><dl className="closing-totals">
          <div><dt>Fondo inicial</dt><dd>{amount(closing.opening_cash)}</dd></div>
          <div><dt>Entradas de efectivo</dt><dd>{amount(closing.cash_in)}</dd></div>
          <div><dt>Cobros de crédito en efectivo</dt><dd>{amount(closing.cash_collections)}</dd></div>
          <div><dt>Salidas de efectivo</dt><dd>{amount(closing.cash_out)}</dd></div>
          <div><dt>Reembolsos en efectivo</dt><dd>{amount(closing.refunded_cash)}</dd></div>
        </dl></div>
        <div><h3>Ventas y devoluciones</h3><dl className="closing-totals">
          <div><dt>Ventas registradas</dt><dd>{closing.sale_count} · {amount(closing.sales_total)}</dd></div>
          <div><dt>Reembolsos del turno</dt><dd>{amount(closing.refunded_total)}</dd></div>
          <div><dt>Anulado sin reembolso</dt><dd>{amount(closing.voided_total)}</dd></div>
        </dl></div>
      </div>
      <div className="table-wrap"><table>
        <caption>Totales por medio de pago</caption>
        <thead><tr><th>Método</th><th className="number">Confirmado</th><th className="number">Pendiente</th>
          <th className="number">Reembolsado</th><th className="number">Anulado</th></tr></thead>
        <tbody>{closing.payment_totals.map((payment) => (
          <tr key={payment.method}>
            <td>{methods[payment.method]}</td>
            <td className="number">{amount(payment.confirmed)}</td>
            <td className="number">{amount(payment.pending)}</td>
            <td className="number">{amount(payment.refunded)}</td>
            <td className="number">{amount(payment.voided)}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {closing.cash_movements.length > 0 && <div className="table-wrap"><table>
        <caption>Movimientos de efectivo del turno</caption>
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Motivo</th><th className="number">Importe</th></tr></thead>
        <tbody>{closing.cash_movements.map((movement) => <tr key={movement.id}>
          <td>{time(movement.created_at)}</td><td>{cashDirections[movement.direction]}</td>
          <td>{movement.reason}</td><td className="number">{amount(movement.amount)}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
  )
}

export function ShiftClosingsPage() {
  const [filters, setFilters] = useState(emptyFilters)
  const [query, setQuery] = useState({ ...emptyFilters, page: 1 })
  const [history, setHistory] = useState<History>()
  const [error, setError] = useState('')
  const [selection, setSelection] = useState<number | null>(null)
  const [closing, setClosing] = useState<Closing>()
  const [detailError, setDetailError] = useState('')
  const returnFocus = useRef<number | null>(null)

  useEffect(() => {
    let current = true
    const params = new URLSearchParams({ ...query, page: String(query.page) })
    void api<History>('shift-closings/?' + params).then((result) => {
      if (current) setHistory(result)
    }).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [query])

  useEffect(() => {
    if (selection === null) return
    let current = true
    void api<{ shift: Closing }>('shift-closings/' + selection + '/').then((result) => {
      if (current) setClosing(result.shift)
    }).catch((failure) => { if (current) setDetailError(message(failure)) })
    return () => { current = false }
  }, [selection])

  useEffect(() => {
    if (selection !== null || returnFocus.current === null) return
    document.getElementById('shift-close-' + returnFocus.current)?.focus()
    returnFocus.current = null
  }, [selection])

  function load(next: typeof query) {
    setHistory(undefined)
    setError('')
    setQuery(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    load({ ...filters, cashier: filters.cashier.trim(), page: 1 })
  }

  function goBack() {
    returnFocus.current = selection
    setSelection(null)
    setClosing(undefined)
    setDetailError('')
  }

  if (closing) return <ShiftClosingDocument closing={closing} cashier={closing.cashier_username} onClose={goBack} />
  if (selection !== null) return <section className="panel">
    {detailError ? <p className="alert" role="alert">{detailError}</p> : <p role="status">Cargando cierre…</p>}
    <button type="button" onClick={goBack}>Volver al historial</button>
  </section>

  return (
    <>
      <section className="panel workbench-list" aria-busy={!history && !error}>
        <header className="section-actions report-actions">
          <h2>Historial de cierres</h2>
          <FloatingFilters>
            <form className="finance-filters" onSubmit={search}>
              <label>Usuario del cajero<input type="search" maxLength={150} value={filters.cashier}
                onChange={(event) => setFilters({ ...filters, cashier: event.target.value })} /></label>
              <label>Desde<input type="date" value={filters.start} max={filters.end || undefined}
                onChange={(event) => setFilters({ ...filters, start: event.target.value })} /></label>
              <label>Hasta<input type="date" value={filters.end} min={filters.start || undefined}
                onChange={(event) => setFilters({ ...filters, end: event.target.value })} /></label>
              <button className="primary">Buscar</button>
            </form>
          </FloatingFilters>
        </header>
        {(query.cashier || query.start || query.end) && <div className="document-actions reconciliation-query">
          <p>{[query.cashier && 'Cajero ' + query.cashier, query.start && 'Desde ' + query.start,
            query.end && 'Hasta ' + query.end].filter(Boolean).join(' · ')}</p>
          <button type="button" onClick={() => { setFilters(emptyFilters); load({ ...emptyFilters, page: 1 }) }}>Limpiar filtros</button>
        </div>}
        {error ? <><p className="alert" role="alert">{error}</p>
          <button type="button" onClick={() => load({ ...query })}>Reintentar</button></>
          : !history ? <p className="empty" role="status">Cargando cierres…</p>
          : history.shifts.length ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">Turno y cajero</th><th scope="col">Fecha de cierre</th>
              <th scope="col" className="number">Efectivo contado</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{history.shifts.map((shift) => <tr key={shift.id}>
              <th scope="row">Turno #{shift.id}<small>{shift.cashier_username}</small></th><td>{time(shift.closed_at)}</td>
              <td className="number workbench-amount">{amount(shift.counted_cash)}</td>
              <td className="workbench-row-action"><button type="button" id={'shift-close-' + shift.id}
                aria-label={'Ver cierre de turno ' + shift.id} onClick={() => setSelection(shift.id)}>
                <ChevronRight size={17} aria-hidden="true" />
              </button></td>
            </tr>)}</tbody>
          </table></div> : <p className="empty">No hay cierres para los filtros seleccionados.</p>}
        {(query.page > 1 || history?.has_next) && <nav className="document-actions" aria-label="Páginas de cierres">
          <button type="button" disabled={!history || query.page === 1}
            onClick={() => load({ ...query, page: query.page - 1 })}>Anterior</button>
          <span>Página {query.page}</span>
          <button type="button" disabled={!history?.has_next}
            onClick={() => load({ ...query, page: query.page + 1 })}>Siguiente</button>
        </nav>}
      </section>
    </>
  )
}
