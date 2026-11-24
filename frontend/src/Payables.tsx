import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'
import { methods } from './payments'

const path = 'payables/'
const statuses = { pending: 'Pendiente', overdue: 'Vencida', settled: 'Pagada' }
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const day = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const amount = (value: string) => currency.format(Number(value))
const formatDay = (value: string) => day.format(new Date(value))

type Entry = {
  id: number; order_id: number; supplier_name: string; invoice: string; due_on: string
  amount: string; paid: string; balance: string; status: keyof typeof statuses
}
type PaymentFields = { request_id: string; amount: string; method: string; reference: string; paid_on: string }
type Detail = Entry & { payments: (Omit<PaymentFields, 'request_id' | 'method'> & {
  id: number; method: keyof typeof methods; recorded_by_name: string
})[] }
type Results = { payables: Entry[]; has_next: boolean; today: string }
type Order = { id: number; supplier_name: string; supplier_invoice_number: string }

export function Payables({ csrf, canCreate, canPay }: { csrf?: string; canCreate: boolean; canPay: boolean }) {
  const [query, setQuery] = useState({ q: '', status: 'all', page: 1 })
  const [results, setResults] = useState<Results>()
  const [detail, setDetail] = useState<Detail>()
  const [showCreate, setShowCreate] = useState(false)
  const [orders, setOrders] = useState<Order[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState<PaymentFields>()
  const [paymentFormVersion, setPaymentFormVersion] = useState(0)

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ ...query, page: String(query.page) })
    void api<Results>(path + '?' + params).then((data) => { if (active) setResults(data) })
      .catch((failure) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [query])

  async function act(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await work() } catch (failure) { setError(message(failure)) } finally { setBusy(false) }
  }

  function refreshList() { setQuery({ ...query }) }

  async function openDetail(id: number) {
    const result = await api<{ payable: Detail }>(`${path}${id}/`)
    setDetail(result.payable)
    setShowCreate(false)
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
      setNotice('Cuenta por pagar registrada.')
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
      setPaymentFormVersion((version) => version + 1)
      setNotice('Abono registrado.')
      refreshList()
      await openDetail(detail.id)
    })
  }

  return <>
    {error && <p className="alert" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {showCreate && <section className="panel">
      <h2>Registrar cuenta por pagar</h2>
      <form className="finance-filters" onSubmit={(event) => {
        event.preventDefault(); void findOrders(String(new FormData(event.currentTarget).get('q') ?? ''))
      }}>
        <label>Buscar orden con factura<input name="q" type="search" maxLength={140} placeholder="Proveedor, factura u orden" /></label>
        <button disabled={busy}>Buscar órdenes</button>
      </form>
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
    </section>}
    {detail && <section className="panel">
      <header className="section-actions">
        <div><h2>{detail.supplier_name}</h2><p>Factura {detail.invoice} · Orden #{detail.order_id} · {statuses[detail.status]}</p></div>
        <button type="button" disabled={busy || Boolean(attempt)} onClick={() => setDetail(undefined)}>Cerrar detalle</button>
      </header>
      <dl className="closing-totals">
        <div><dt>Importe</dt><dd>{amount(detail.amount)}</dd></div>
        <div><dt>Abonado</dt><dd>{amount(detail.paid)}</dd></div>
        <div><dt>Saldo</dt><dd>{amount(detail.balance)}</dd></div>
        <div><dt>Vencimiento</dt><dd>{formatDay(detail.due_on)}</dd></div>
      </dl>
      {canPay && detail.status !== 'settled' && <form className="finance-filters" key={`${detail.id}:${paymentFormVersion}`} onSubmit={pay}>
        <label>Fecha del abono<input name="paid_on" type="date" required max={results?.today}
          defaultValue={attempt?.paid_on ?? results?.today} disabled={Boolean(attempt)} /></label>
        <label>Importe pagado (RD$)<input name="amount" type="number" min="0.01" max={detail.balance} step="0.01"
          required defaultValue={attempt?.amount} disabled={Boolean(attempt)} /></label>
        <label>Método<select name="method" defaultValue={attempt?.method ?? 'transfer'} disabled={Boolean(attempt)}>
          {Object.entries(methods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Referencia del pago<input name="reference" maxLength={80} defaultValue={attempt?.reference} disabled={Boolean(attempt)} /></label>
        <button type="submit" className="primary" disabled={busy}>{attempt ? 'Reintentar el mismo abono' : 'Registrar abono'}</button>
      </form>}
      {detail.payments.length ? <div className="table-wrap"><table>
        <caption>Historial de abonos</caption>
        <thead><tr><th>Fecha</th><th>Método</th><th>Referencia</th><th>Usuario</th><th className="number">Importe</th></tr></thead>
        <tbody>{detail.payments.map((payment) => <tr key={payment.id}>
          <td>{formatDay(payment.paid_on)}</td><td>{methods[payment.method]}</td><td>{payment.reference || '—'}</td>
          <td>{payment.recorded_by_name}</td><td className="number">{amount(payment.amount)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="empty">Todavía no hay abonos registrados.</p>}
    </section>}
    <section className="panel">
      <header className="section-actions"><h2>Facturas por proveedor</h2>
        {canCreate && !showCreate && <button type="button" className="primary" disabled={busy || Boolean(attempt)}
          onClick={() => void findOrders()}>Nueva cuenta</button>}
      </header>
      <form className="finance-filters" onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        setError(''); setQuery({ q: String(form.get('q')), status: String(form.get('status')), page: 1 })
      }}>
        <label>Proveedor, factura u orden<input name="q" type="search" maxLength={140} /></label>
        <label>Estado<select name="status"><option value="all">Todas</option>
          {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button disabled={busy}>Consultar</button>
      </form>
      {!results ? !error && <p className="empty" role="status">Cargando cuentas…</p>
        : results.payables.length ? <div className="table-wrap"><table>
          <thead><tr><th>Proveedor</th><th>Factura</th><th>Vencimiento</th><th>Estado</th>
            <th className="number">Saldo</th><th aria-label="Acciones" /></tr></thead>
          <tbody>{results.payables.map((row) => <tr key={row.id}>
            <td>{row.supplier_name}</td><td>{row.invoice}</td><td>{formatDay(row.due_on)}</td><td>{statuses[row.status]}</td>
            <td className="number">{amount(row.balance)}</td><td><button type="button" disabled={busy || Boolean(attempt)}
              aria-label={'Ver cuenta ' + row.id} onClick={() => void act(() => openDetail(row.id))}>Ver cuenta</button></td>
          </tr>)}</tbody>
        </table></div> : <p className="empty">No hay cuentas para estos filtros.</p>}
      {(query.page > 1 || results?.has_next) && <nav className="document-actions" aria-label="Páginas de cuentas por pagar">
        <button type="button" disabled={busy || query.page === 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Anterior</button>
        <span>Página {query.page}</span>
        <button type="button" disabled={busy || !results?.has_next} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Siguiente</button>
      </nav>}
    </section>
  </>
}
