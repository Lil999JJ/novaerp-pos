import { ChevronRight } from 'lucide-react'
import { useToast } from './toast-context'
import { FloatingFilters, FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'
import { methods } from './payments'
import { AgingOptions, AgingReport, type Aging } from './AgingReport'

const path = 'payables/'
const statuses = { pending: 'Pendiente', overdue: 'Vencida', settled: 'Saldada' }
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const day = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const localDay = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'America/Santo_Domingo' })
const amount = (value: string) => currency.format(Number(value))
const formatDay = (value: string) => day.format(new Date(value))

type Entry = {
  id: number; order_id: number; supplier_name: string; invoice: string; due_on: string
  amount: string; paid: string; credited: string; balance: string; status: keyof typeof statuses
}
type PaymentFields = { request_id: string; amount: string; method: string; reference: string; paid_on: string }
type Detail = Entry & {
  payments: (Omit<PaymentFields, 'request_id' | 'method'> & {
    id: number; method: keyof typeof methods; recorded_by_name: string
  })[]
  credits: { id: number; purchase_return_id: number; amount: string; reference: string; created_at: string }[]
  creditable_returns: { id: number; reason: string; created_at: string }[]
}
type Results = { payables: Entry[]; has_next: boolean; today: string; aging: Aging }
type Order = { id: number; supplier_name: string; supplier_invoice_number: string }

export function Payables({ csrf, canCreate, canPay, canCredit }: {
  csrf?: string; canCreate: boolean; canPay: boolean; canCredit: boolean
}) {
  const [query, setQuery] = useState({ q: '', status: 'all', page: 1 })
  const [results, setResults] = useState<Results>()
  const [detail, setDetail] = useState<Detail>()
  const detailHeading = useRef<HTMLHeadingElement>(null)
  const detailTrigger = useRef<HTMLButtonElement>(null)
  const detailId = detail?.id
  useEffect(() => { if (detailId !== undefined) detailHeading.current?.focus() }, [detailId])
  const [showCreate, setShowCreate] = useState(false)
  const [orders, setOrders] = useState<Order[]>([])
  const [showPayment, setShowPayment] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { notify } = useToast()
  const [attempt, setAttempt] = useState<PaymentFields>()
  const [showCredit, setShowCredit] = useState(false)

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ ...query, page: String(query.page) })
    void api<Results>(path + '?' + params).then((data) => { if (active) setResults(data) })
      .catch((failure) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [query])

  async function act(work: () => Promise<void>) {
    setBusy(true); setError('')
    try {
      await work()
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    } finally { setBusy(false) }
  }

  function refreshList() { setQuery({ ...query }) }

  async function openDetail(id: number) {
    const result = await api<{ payable: Detail }>(`${path}${id}/`)
    setDetail(result.payable)
    setShowCreate(false)
    setShowCredit(false)
  }

  function findOrders(search = '') {
    return act(async () => {
      const response = await api<{ orders: Order[] }>(path + 'orders/?' + new URLSearchParams({ q: search }))
      setOrders(response.orders)
      setShowCreate(true)
      setDetail(undefined)
    })
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void act(async () => {
      const { id } = await api<{ id: number }>(path, csrf, {
        order_id: Number(data.get('order')), amount: data.get('amount'), due_on: data.get('due_on'),
      })
      setShowCreate(false)
      notify('Cuenta por pagar registrada.')
      refreshList()
      await openDetail(id)
    })
  }

  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!detail || busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    const payload = attempt ?? {
      request_id: crypto.randomUUID(), amount: String(data.amount), method: String(data.method),
      reference: String(data.reference), paid_on: String(data.paid_on),
    }
    void act(async () => {
      try {
        await api(`${path}${detail.id}/`, csrf, payload)
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure.status >= 500 || attempt) setAttempt(payload)
        throw failure
      }
      setAttempt(undefined)
      setShowPayment(false)
      notify('Abono registrado.')
      refreshList()
      await openDetail(detail.id)
    })
  }

  function applyCredit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!detail || busy) return
    const data = new FormData(event.currentTarget)
    void act(async () => {
      await api(path + detail.id + '/credits/', csrf, {
        return_id: Number(data.get('return_id')), reference: data.get('reference'), amount: data.get('amount'),
      })
      setShowCredit(false)
      notify('Nota de crédito aplicada al saldo de la factura.')
      refreshList()
      await openDetail(detail.id)
    })
  }

  return <>
    {error && <p className="alert" role="alert">{error}</p>}
    {showCreate && <FloatingForm title="Registrar cuenta por pagar" busy={busy} error={error} onClose={() => setShowCreate(false)}>
      <section className="panel">
        <form className="finance-filters payable-order-search" onSubmit={(event) => {
          event.preventDefault(); void findOrders(String(new FormData(event.currentTarget).get('q') ?? ''))
        }}>
          <label>Buscar orden con factura<input name="q" type="search" maxLength={140} placeholder="Proveedor, factura u orden" /></label>
          <button disabled={busy}>Buscar órdenes</button>
        </form>
        {orders.length === 0 && !busy && <p role="status">No hay órdenes con factura disponibles para registrar.</p>}
        <form className="finance-filters" onSubmit={create}>
          <label>Orden<select name="order" required defaultValue="">
            <option value="" disabled>Selecciona una orden</option>
            {orders.map((order) => <option key={order.id} value={order.id}>
              #{order.id} · {order.supplier_name} · {order.supplier_invoice_number}
            </option>)}
          </select></label>
          <label>Importe de factura (RD$)<input name="amount" type="number" min="0.01" step="0.01" required /></label>
          <label>Vencimiento<input name="due_on" type="date" required /></label>
          <button className="primary" disabled={busy || !orders.length}>Guardar cuenta</button>
          <button type="button" disabled={busy} onClick={() => setShowCreate(false)}>Cancelar</button>
        </form>
      </section>
    </FloatingForm>}
    {results && <AgingReport aging={results.aging} today={results.today} selected={query.status} disabled={busy || Boolean(attempt)}
      onSelect={(status) => { setError(''); setQuery({ ...query, status, page: 1 }) }} />}
    <div className="workbench">
      <section className="panel workbench-list">
        <header className="section-actions"><h2>Facturas por proveedor</h2>
          {canCreate && !showCreate && <button type="button" className="primary" disabled={busy || Boolean(attempt)}
            onClick={() => void findOrders()}>Nueva cuenta</button>}
        </header>
        <FloatingFilters>
          <form className="finance-filters" onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            setError(''); setQuery({ q: String(form.get('q')), status: String(form.get('status')), page: 1 })
          }}>
            <label>Proveedor, factura u orden<input name="q" type="search" maxLength={140} defaultValue={query.q} /></label>
            <label>Estado o antigüedad<select name="status" defaultValue={query.status}><option value="all">Todas</option>
              {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              <AgingOptions />
            </select></label>
            <button disabled={busy}>Consultar</button>
          </form>
        </FloatingFilters>
        {!results ? !error && <p className="empty" role="status">Cargando cuentas…</p>
          : results.payables.length ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">Proveedor</th><th scope="col">Vencimiento</th>
              <th scope="col" className="number">Saldo</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{results.payables.map((row) => <tr key={row.id} data-selected={detailId === row.id}>
              <th scope="row"><strong>{row.supplier_name}</strong><small>Factura {row.invoice}</small></th>
              <td><span className="work-status" data-status={row.status}>{statuses[row.status]}</span><small>{formatDay(row.due_on)}</small></td>
              <td className="number workbench-amount">{amount(row.balance)}</td>
              <td className="workbench-row-action"><button type="button" disabled={busy || Boolean(attempt)}
                aria-label={'Ver cuenta ' + row.id} aria-expanded={detailId === row.id}
                aria-controls={detailId === row.id ? 'account-detail' : undefined} onClick={(event) => {
                  detailTrigger.current = event.currentTarget
                  void act(() => openDetail(row.id))
                }}><ChevronRight size={17} aria-hidden="true" /></button></td>
            </tr>)}</tbody>
          </table></div> : <p className="empty">No hay cuentas para estos filtros.</p>}
        {(query.page > 1 || results?.has_next) && <nav className="document-actions" aria-label="Páginas de cuentas por pagar">
          <button type="button" disabled={busy || query.page === 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Anterior</button>
          <span>Página {query.page}</span>
          <button type="button" disabled={busy || !results?.has_next} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Siguiente</button>
        </nav>}
      </section>
      {detail && <section className="panel workbench-detail" id="account-detail" aria-labelledby="account-detail-title">
        <header className="section-actions">
          <div><h2 id="account-detail-title" ref={detailHeading} tabIndex={-1}>{detail.supplier_name}</h2><p>Factura {detail.invoice} · Orden #{detail.order_id} · {statuses[detail.status]}</p></div>
          <button type="button" disabled={busy || Boolean(attempt)} onClick={() => { setDetail(undefined); detailTrigger.current?.focus() }}>Cerrar detalle</button>
        </header>
        <dl className="closing-totals account-detail-totals">
          <div className="account-balance"><dt>Saldo por pagar</dt><dd>{amount(detail.balance)}</dd></div>
          <div><dt>Importe</dt><dd>{amount(detail.amount)}</dd></div>
          <div><dt>Abonado</dt><dd>{amount(detail.paid)}</dd></div>
          <div><dt>Notas de crédito</dt><dd>{amount(detail.credited)}</dd></div>
          <div><dt>Vencimiento</dt><dd>{formatDay(detail.due_on)}</dd></div>
        </dl>
        {canCredit && detail.creditable_returns.length > 0 && !showCredit && <button type="button"
          disabled={busy || Boolean(attempt)} onClick={() => setShowCredit(true)}>Aplicar nota de crédito</button>}
        {showCredit && <FloatingForm title="Aplicar crédito de proveedor" busy={busy} error={error} onClose={() => setShowCredit(false)}>
          <form className="finance-filters" onSubmit={applyCredit}>
            <label>Devolución<select name="return_id" defaultValue="" required>
              <option value="" disabled>Selecciona una devolución</option>
              {detail.creditable_returns.map((row) => <option key={row.id} value={row.id}>
                #{row.id} · {localDay.format(new Date(row.created_at))} · {row.reason}
              </option>)}
            </select></label>
            <label>Número de nota de crédito<input name="reference" maxLength={80} required /></label>
            <label>Importe (RD$)<input name="amount" type="number" min="0.01" max={detail.balance} step="0.01" required /></label>
            <button className="primary" disabled={busy}>Aplicar al saldo</button>
            <button type="button" disabled={busy} onClick={() => setShowCredit(false)}>Cancelar</button>
          </form>
        </FloatingForm>}
        {canPay && !showCredit && detail.status !== 'settled' && !showPayment && <button type="button" className="primary" aria-haspopup="dialog" disabled={busy}
          onClick={() => setShowPayment(true)}>Registrar abono</button>}
        {canPay && !showCredit && detail.status !== 'settled' && showPayment && <FloatingForm title="Registrar abono" busy={busy || Boolean(attempt)} error={error} onClose={() => setShowPayment(false)}>
          <form className="finance-filters" key={detail.id} onSubmit={pay}>
            <label>Fecha del abono<input name="paid_on" type="date" required max={results?.today}
              defaultValue={attempt?.paid_on ?? results?.today} disabled={Boolean(attempt)} /></label>
            <label>Importe pagado (RD$)<input name="amount" type="number" min="0.01" max={detail.balance} step="0.01"
              required defaultValue={attempt?.amount} disabled={Boolean(attempt)} /></label>
            <label>Método<select name="method" defaultValue={attempt?.method ?? 'transfer'} disabled={Boolean(attempt)}>
              {Object.entries(methods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Referencia del pago<input name="reference" maxLength={80} defaultValue={attempt?.reference} disabled={Boolean(attempt)} /></label>
            <button type="submit" className="primary" disabled={busy}>{attempt ? 'Reintentar el mismo abono' : 'Registrar abono'}</button>
          </form>
        </FloatingForm>}
        {detail.payments.length ? <div className="table-wrap"><table>
          <caption>Historial de abonos</caption>
          <thead><tr><th>Fecha</th><th>Método</th><th>Referencia</th><th>Usuario</th><th className="number">Importe</th></tr></thead>
          <tbody>{detail.payments.map((payment) => <tr key={payment.id}>
            <td>{formatDay(payment.paid_on)}</td><td>{methods[payment.method]}</td><td>{payment.reference || '—'}</td>
            <td>{payment.recorded_by_name}</td><td className="number">{amount(payment.amount)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="empty">Todavía no hay abonos registrados.</p>}
        {detail.credits.length > 0 && <div className="table-wrap"><table>
          <caption>Notas de crédito aplicadas</caption>
          <thead><tr><th>Fecha</th><th>Nota</th><th>Devolución</th><th className="number">Importe</th></tr></thead>
          <tbody>{detail.credits.map((credit) => <tr key={credit.id}>
            <td>{localDay.format(new Date(credit.created_at))}</td><td>{credit.reference}</td><td>#{credit.purchase_return_id}</td>
            <td className="number">{amount(credit.amount)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>}
    </div>
  </>
}
