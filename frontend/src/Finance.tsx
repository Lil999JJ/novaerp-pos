import { useToast } from './toast-context'
import { ArrowDownToLine, Landmark, Wallet } from 'lucide-react'
import { FloatingFilters, FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, message } from './api'
import { methods } from './payments'
import { PdfButton } from './PdfButton'
import type { Printable } from './print-pdf'

const amount = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const dateTime = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})
const dayFormat = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const formatAmount = (value: string) => amount.format(Number(value))
const formatDate = (value: string) => dateTime.format(new Date(value))
const formatDay = (value: string) => dayFormat.format(new Date(value))

type Status = 'pending' | 'confirmed' | 'voided'
const paymentStatuses: Record<Status, string> = { pending: 'Pendientes', confirmed: 'Conciliados', voided: 'Anulados' }
const emptyPayments: Record<Status, string> = {
  pending: 'No hay pagos pendientes de conciliar.',
  confirmed: 'Todavía no hay pagos conciliados.',
  voided: 'No hay pagos anulados.',
}
type BankPayment = {
  id: number; sale_id: number; method: 'deposit' | 'transfer'; amount: string; reference: string
  sold_at: string; customer_name: string; bank_account: string | null; bank_reference: string | null
  confirmed_at: string | null; confirmed_by: string | null
  voided_return: number | null
}
type Range = { start: string; end: string }
type Totals = {
  credit_sales: string
  count: number; subtotal: string; tax: string; total: string; confirmed: string; pending: string
  refunded: string; voided: string; refunded_tax: string; net_sales: string; return_count: number
}
type Report = Range & {
  days: (Totals & { date: string })[]
  totals: Totals
  methods: { method: keyof typeof methods; confirmed: string; pending: string; refunded: string; voided: string }[]
}

function salesPdf(report: Report): Printable {
  const totals = report.totals
  return {
    title: 'Reporte de ventas', fileName: 'ventas-' + report.start + '-' + report.end,
    landscape: true,
    details: [['Período', formatDay(report.start) + ' – ' + formatDay(report.end)], ['Ventas registradas', String(totals.count)]],
    sections: [
      { title: 'Resumen del período', values: [
        ['Total vendido', formatAmount(totals.total)], ['Ventas a crédito', formatAmount(totals.credit_sales)],
        ['Pagos confirmados', formatAmount(totals.confirmed)], ['Pagos pendientes', formatAmount(totals.pending)],
        ['Importe reembolsado', formatAmount(totals.refunded)], ['Anulado sin reembolso', formatAmount(totals.voided)],
        ['ITBIS', formatAmount(totals.tax)], ['ITBIS reversado', formatAmount(totals.refunded_tax)],
      ], total: ['Ventas netas', formatAmount(totals.net_sales)] },
      { title: 'Detalle diario', columns: [
        'Fecha', 'Ventas', 'Subtotal', 'ITBIS', 'Total', 'Confirmado', 'Pendiente', 'Reembolsado', 'Anulado', 'Ventas netas',
      ], numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      rows: report.days.map((day) => [
        formatDay(day.date), String(day.count), formatAmount(day.subtotal), formatAmount(day.tax), formatAmount(day.total),
        formatAmount(day.confirmed), formatAmount(day.pending), formatAmount(day.refunded), formatAmount(day.voided), formatAmount(day.net_sales),
      ]) },
      { title: 'Totales por medio de pago', columns: ['Método', 'Confirmado', 'Pendiente', 'Reembolsado', 'Anulado'], numbers: [1, 2, 3, 4],
        rows: report.methods.map((row) => [
          methods[row.method], formatAmount(row.confirmed), formatAmount(row.pending), formatAmount(row.refunded), formatAmount(row.voided),
        ]) },
    ],
  }
}

export function ReconciliationPage({ csrf, canConfirm }: { csrf?: string; canConfirm: boolean }) {
  const [status, setStatus] = useState<Status>('pending')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; payments: BankPayment[] }>()
  const [selected, setSelected] = useState<BankPayment>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { notify } = useToast()
  const formTitle = useRef<HTMLHeadingElement>(null)
  const filters = new URLSearchParams({ status, q: query }).toString()
  const payments = result?.key === filters ? result.payments : undefined
  const visibleTotal = payments?.reduce((cents, payment) => cents + Math.round(Number(payment.amount) * 100), 0) ?? 0

  useEffect(() => {
    let current = true
    void api<{ payments: BankPayment[] }>('reconciliation/?' + filters)
      .then((data) => { if (current) setResult({ key: filters, payments: data.payments }) })
      .catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [filters, revision])
  useEffect(() => { if (selected) formTitle.current?.focus() }, [selected])

  function searchPayments(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSelected(undefined)
    setError('')
    setQuery(search.trim())
    setRevision((value) => value + 1)
  }

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    void api('reconciliation/' + selected.id + '/', csrf, data)
      .then(() => {
        setResult((current) => current && {
          ...current, payments: current.payments.filter((payment) => payment.id !== selected.id),
        })
        setSelected(undefined)
        notify('Pago conciliado.')
        setRevision((value) => value + 1)
      })
      .catch((failure) => {
        const detail = message(failure)
        setError(detail)
        notify(detail, 'error')
      })
      .finally(() => setBusy(false))
  }

  return (
    <>
      {error && <p className="alert" role="alert">{error}</p>}
      {selected && <FloatingForm title={`Conciliar pago de la venta #${selected.sale_id}`} headingRef={formTitle} busy={busy} error={error} onClose={() => { setSelected(undefined); setError('') }}>
        <form className="panel" onSubmit={confirm} key={selected.id}>
          <p className="finance-context">{methods[selected.method]} · {formatAmount(selected.amount)}
            {selected.reference && ' · Referencia de caja ' + selected.reference}</p>
          <div className="form-grid">
            <label>Alias de la cuenta de destino<input name="bank_account" maxLength={100} required /></label>
            <label>Referencia del banco<input name="bank_reference" maxLength={80} required /></label>
            <label>Monto acreditado<input name="amount" type="number" min="0.01" step="0.01" required /></label>
          </div>
          <div className="document-actions">
            <button className="primary" disabled={busy}>Confirmar abono</button>
            <button type="button" disabled={busy} onClick={() => { setSelected(undefined); setError('') }}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      <section className="panel workbench-list reconciliation-list" aria-busy={!payments && !error}>
        <header className="section-actions">
          <h2>Depósitos y transferencias</h2>
          <FloatingFilters>
            <form className="finance-filters" onSubmit={searchPayments}>
              <label>Buscar pagos<input type="search" maxLength={80} value={search}
                onChange={(event) => setSearch(event.target.value)} placeholder="Referencia o número de venta" /></label>
              <button className="primary" disabled={busy}>Buscar</button>
            </form>
          </FloatingFilters>
        </header>
        <div className="reconciliation-toolbar">
          <div className="workbench-filters" role="group" aria-label="Estado de conciliación">
            {(Object.keys(paymentStatuses) as Status[]).map((item) => <button type="button" key={item}
              aria-pressed={status === item} disabled={busy} onClick={() => { setError(''); setStatus(item) }}>
              {paymentStatuses[item]}
            </button>)}
          </div>
          {payments && <p className="reconciliation-total">
            {payments.length} {payments.length === 1 ? 'pago mostrado' : 'pagos mostrados'}
            <strong>{amount.format(visibleTotal / 100)}</strong>
          </p>}
        </div>
        {query && <div className="document-actions reconciliation-query">
          <p>Resultados para <strong>{query}</strong></p>
          <button type="button" disabled={busy} onClick={() => { setSearch(''); setQuery(''); setError('') }}>Limpiar búsqueda</button>
        </div>}
        {payments?.length ? <div className="table-wrap"><table>
          <thead><tr><th scope="col">Venta</th><th scope="col">Pago y referencia de caja</th><th scope="col" className="number">Monto</th>
            {status === 'confirmed' && <th>Conciliación</th>}
            {status === 'voided' && <th>Anulación</th>}
            {status === 'pending' && canConfirm && <th aria-label="Acciones" />}</tr></thead>
          <tbody>{payments.map((payment) => (
            <tr key={payment.id}>
              <th scope="row">#{payment.sale_id}<small>{formatDate(payment.sold_at)}{payment.customer_name && ' · ' + payment.customer_name}</small></th>
              <td><span className="finance-method">{payment.method === 'deposit'
                ? <Landmark size={16} aria-hidden="true" /> : <Wallet size={16} aria-hidden="true" />}{methods[payment.method]}</span>
                <small>{payment.reference || 'Sin referencia'}</small></td>
              <td className="number workbench-amount">{formatAmount(payment.amount)}</td>
              {status === 'confirmed' && <td>
                {payment.bank_account} · {payment.bank_reference}
                {payment.confirmed_at && <small>{formatDate(payment.confirmed_at)} · {payment.confirmed_by}</small>}
              </td>}
              {status === 'voided' && <td>#{payment.voided_return}</td>}
              {status === 'pending' && canConfirm && <td><button type="button" disabled={busy}
                aria-label={'Conciliar pago ' + payment.id + ' de venta ' + payment.sale_id}
                onClick={() => { setSelected(payment); setError('') }}>Conciliar</button></td>}
            </tr>
          ))}</tbody>
        </table></div> : !error && <p className="empty" role="status">{
          payments ? query ? 'No hay coincidencias para esta búsqueda.' : emptyPayments[status] : 'Cargando pagos…'
        }</p>}
      </section>
    </>
  )
}

export function SalesReportPage() {
  const { notify } = useToast()
  const [report, setReport] = useState<Report>()
  const [range, setRange] = useState<Range>({ start: '', end: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    void api<Report>('reports/sales/').then((data) => {
      if (current) {
        setReport(data)
        setRange({ start: data.start, end: data.end })
      }
    }).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [])

  function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const params = new URLSearchParams(range)
    void api<Report>('reports/sales/?' + params.toString())
      .then(setReport)
      .catch((failure) => {
        const detail = message(failure)
        setError(detail)
        notify(detail, 'error')
      })
      .finally(() => setBusy(false))
  }

  const exportUrl = report && '/api/reports/sales/?' + new URLSearchParams({
    start: report.start, end: report.end, format: 'csv',
  }).toString()
  const filters = <FloatingFilters>
    <form className="panel finance-filters" onSubmit={update}>
      <label>Desde<input type="date" value={range.start} max={range.end || undefined} required
        onChange={(event) => setRange({ ...range, start: event.target.value })} /></label>
      <label>Hasta<input type="date" value={range.end} min={range.start || undefined} required
        onChange={(event) => setRange({ ...range, end: event.target.value })} /></label>
      <button className="primary" disabled={busy}>Consultar</button>
    </form>
  </FloatingFilters>

  return (
    <>
      {error && <p className="alert" role="alert">{error}</p>}
      {report ? <section className="panel sales-report" aria-busy={busy}>
        <header className="section-actions">
          <div><h2>Ventas del período</h2><p>{formatDay(report.start)} – {formatDay(report.end)}</p></div>
          <div className="document-actions print-action report-actions">
            {filters}
            <a className="button-link" href={exportUrl} onClick={() => notify('Descarga del CSV solicitada.', 'info', 'export')}>
              <ArrowDownToLine size={16} aria-hidden="true" /> Descargar CSV
            </a>
            <PdfButton label="Abrir reporte PDF" document={salesPdf(report)} />
          </div>
        </header>
        <dl className="closing-totals report-lead">
          <div className="report-figure"><dt>Ventas netas</dt><dd>{formatAmount(report.totals.net_sales)}</dd></div>
          <div><dt>Total vendido</dt><dd>{formatAmount(report.totals.total)}</dd></div>
          <div><dt>Ventas registradas</dt><dd>{report.totals.count}</dd></div>
          <div><dt>Ventas a crédito</dt><dd>{formatAmount(report.totals.credit_sales)}</dd></div>
        </dl>
        {report.days.length > 0 && <NetSalesChart days={report.days} />}
        <div className="report-breakdown">
          <div><h3>Pagos y devoluciones</h3><dl className="closing-totals">
            <div><dt>Pagos confirmados</dt><dd>{formatAmount(report.totals.confirmed)}</dd></div>
            <div><dt>Pagos pendientes</dt><dd>{formatAmount(report.totals.pending)}</dd></div>
            <div><dt>Importe reembolsado</dt><dd>{formatAmount(report.totals.refunded)}</dd></div>
            <div><dt>Anulado sin reembolso</dt><dd>{formatAmount(report.totals.voided)}</dd></div>
          </dl></div>
          <div><h3>Impuestos</h3><dl className="closing-totals">
            <div><dt>ITBIS</dt><dd>{formatAmount(report.totals.tax)}</dd></div>
            <div><dt>ITBIS reversado</dt><dd>{formatAmount(report.totals.refunded_tax)}</dd></div>
          </dl></div>
        </div>
        {report.days.length > 0 ? <div className="table-wrap"><table>
          <caption>Detalle diario</caption>
          <thead><tr><th>Fecha</th><th className="number">Ventas</th><th className="number">Subtotal</th>
            <th className="number">ITBIS</th><th className="number">Total</th>
            <th className="number">Confirmado</th><th className="number">Pendiente</th>
            <th className="number">Reembolsado</th><th className="number">Anulado</th>
            <th className="number">Ventas netas</th></tr></thead>
          <tbody>{report.days.map((day) => <tr key={day.date}>
            <td>{formatDay(day.date)}</td><td className="number">{day.count}</td>
            <td className="number">{formatAmount(day.subtotal)}</td><td className="number">{formatAmount(day.tax)}</td>
            <td className="number">{formatAmount(day.total)}</td><td className="number">{formatAmount(day.confirmed)}</td>
            <td className="number">{formatAmount(day.pending)}</td>
            <td className="number">{formatAmount(day.refunded)}</td>
            <td className="number">{formatAmount(day.voided)}</td>
            <td className="number">{formatAmount(day.net_sales)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="empty">No hay ventas ni devoluciones en el período seleccionado.</p>}
        <div className="table-wrap"><table className="payment-breakdown">
          <caption>Totales por medio de pago</caption>
          <thead><tr><th>Método</th><th className="number">Confirmado</th><th className="number">Pendiente</th>
            <th className="number">Reembolsado</th><th className="number">Anulado</th></tr></thead>
          <tbody>{report.methods.map((row) => <tr key={row.method}>
            <td>{methods[row.method]}</td>
            <td className="number">{formatAmount(row.confirmed)}</td>
            <td className="number">{formatAmount(row.pending)}</td>
            <td className="number">{formatAmount(row.refunded)}</td>
            <td className="number">{formatAmount(row.voided)}</td>
          </tr>)}</tbody>
        </table></div>
      </section> : <>{filters}{!error && <p className="empty" role="status">Cargando reporte…</p>}</>}
    </>
  )
}

function NetSalesChart({ days }: { days: Report['days'] }) {
  const recent = days.slice(-7)
  const values = recent.map((day) => Number(day.net_sales))
  const minimum = Math.min(0, ...values)
  const span = Math.max(0, ...values) - minimum || 1
  const zero = (-minimum / span) * 100

  return <figure className="sales-trend">
    <figcaption><strong>Ventas netas por día</strong>
      {days.length > recent.length && <span>Últimos siete días con actividad del período</span>}
    </figcaption>
    <ol>{recent.map((day) => {
      const value = Number(day.net_sales)
      const start = (Math.min(0, value) - minimum) / span * 100
      return <li key={day.date}>
        <time dateTime={day.date}>{formatDay(day.date)}</time>
        <span className="sales-trend-track" aria-hidden="true">
          <span className="sales-trend-zero" style={{ insetInlineStart: zero + '%' }} />
          <span className="sales-trend-bar" data-negative={value < 0}
            style={{ insetInlineStart: start + '%', width: Math.abs(value) / span * 100 + '%' }} />
        </span>
        <strong>{formatAmount(day.net_sales)}</strong>
      </li>
    })}</ol>
  </figure>
}
