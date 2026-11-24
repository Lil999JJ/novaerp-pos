import { ChevronRight } from 'lucide-react'
import { useToast } from './toast-context'
import { FloatingFilters, FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'
import { methods } from './payments'
import { AgingOptions, AgingReport, type Aging } from './AgingReport'

const path = 'receivables/'
const statuses = { pending: 'Pendiente', overdue: 'Vencida', settled: 'Saldada' }
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const day = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const amount = (value: string) => currency.format(Number(value))
const formatDay = (value: string) => day.format(new Date(value))

type Entry = {
  id: number; sale_id: number; customer: string; due_on: string
  amount: string; paid: string; credit_reduction: string; refunded: string; balance: string; status: keyof typeof statuses
}
type Collection = { request_id: string; amount: string; method: string; reference: string; paid_on: string }
type Detail = Entry & { payments: (Omit<Collection, 'request_id' | 'method'> & {
  id: number; shift_id: number | null; method: keyof typeof methods; operator: string; refunded: string
})[] }
type Results = { accounts: Entry[]; has_next: boolean; today: string; aging: Aging }

export function Receivables({ csrf, canCollect, canCollectCash, onCollected }: {
  csrf?: string; canCollect: boolean; canCollectCash: boolean; onCollected: () => Promise<void>
}) {
  const [query, setQuery] = useState({ q: '', status: 'all', page: 1 })
  const [results, setResults] = useState<Results>()
  const [detail, setDetail] = useState<Detail>()
  const detailHeading = useRef<HTMLHeadingElement>(null)
  const detailTrigger = useRef<HTMLButtonElement>(null)
  const detailId = detail?.id
  useEffect(() => { if (detailId !== undefined) detailHeading.current?.focus() }, [detailId])
  const [showCollection, setShowCollection] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { notify } = useToast()
  const [attempt, setAttempt] = useState<Collection>()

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

  async function openDetail(id: number) {
    setDetail((await api<{ account: Detail }>(`${path}${id}/`)).account)
  }

  function collect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!detail || busy) return
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const payload = attempt ?? {
      request_id: crypto.randomUUID(), amount: String(fields.amount), method: String(fields.method),
      reference: String(fields.reference), paid_on: String(fields.paid_on),
    }
    void act(async () => {
      try { await api(`${path}${detail.id}/`, csrf, payload) }
      catch (failure) {
        if (!(failure instanceof ApiError) || failure.status >= 500 || attempt) setAttempt(payload)
        throw failure
      }
      setAttempt(undefined)
      setShowCollection(false)
      notify('Cobro registrado.')
      setQuery({ ...query })
      await Promise.all([openDetail(detail.id), onCollected()])
    })
  }

  return <>
    {error && <p className="alert" role="alert">{error}</p>}
    {results && <AgingReport aging={results.aging} today={results.today} selected={query.status} disabled={busy || Boolean(attempt)}
      onSelect={(status) => { setError(''); setQuery({ ...query, status, page: 1 }) }} />}
    <div className="workbench">
      <section className="panel workbench-list">
        <header className="section-actions"><h2>Ventas a crédito</h2></header>
        <FloatingFilters>
          <form className="finance-filters" onSubmit={(event) => {
            event.preventDefault()
            const form = new FormData(event.currentTarget)
            setError(''); setQuery({ q: String(form.get('q')), status: String(form.get('status')), page: 1 })
          }}>
            <label>Cliente o número de venta<input name="q" type="search" maxLength={140} defaultValue={query.q} /></label>
            <label>Estado o antigüedad<select name="status" defaultValue={query.status}><option value="all">Todas</option>
              {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              <AgingOptions />
            </select></label>
            <button type="submit" disabled={busy}>Consultar</button>
          </form>
        </FloatingFilters>
        {!results ? !error && <p className="empty" role="status">Cargando cuentas…</p>
          : results.accounts.length ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">Cliente</th><th scope="col">Vencimiento</th>
              <th scope="col" className="number">Saldo</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{results.accounts.map((row) => <tr key={row.id} data-selected={detailId === row.id}>
              <th scope="row"><strong>{row.customer}</strong><small>Venta #{row.sale_id}</small></th>
              <td><span className="work-status" data-status={row.status}>{statuses[row.status]}</span><small>{formatDay(row.due_on)}</small></td>
              <td className="number workbench-amount">{amount(row.balance)}</td>
              <td className="workbench-row-action"><button type="button" disabled={busy || Boolean(attempt)}
                aria-label={'Ver crédito de venta ' + row.sale_id} aria-expanded={detailId === row.id}
                aria-controls={detailId === row.id ? 'account-detail' : undefined} onClick={(event) => {
                  detailTrigger.current = event.currentTarget
                  void act(() => openDetail(row.id))
                }}><ChevronRight size={17} aria-hidden="true" /></button></td>
            </tr>)}</tbody>
          </table></div> : <p className="empty">No hay cuentas para estos filtros.</p>}
        {(query.page > 1 || results?.has_next) && <nav className="document-actions" aria-label="Páginas de cuentas por cobrar">
          <button type="button" disabled={busy || query.page === 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Anterior</button>
          <span>Página {query.page}</span>
          <button type="button" disabled={busy || !results?.has_next} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Siguiente</button>
        </nav>}
      </section>
      {detail && <section className="panel workbench-detail" id="account-detail" aria-labelledby="account-detail-title">
        <header className="section-actions">
          <div><h2 id="account-detail-title" ref={detailHeading} tabIndex={-1}>{detail.customer}</h2><p>Venta #{detail.sale_id} · {statuses[detail.status]} · Vence {formatDay(detail.due_on)}</p></div>
          <button type="button" disabled={busy || Boolean(attempt)} onClick={() => { setDetail(undefined); detailTrigger.current?.focus() }}>Cerrar detalle</button>
        </header>
        <dl className="closing-totals account-detail-totals">
          <div className="account-balance"><dt>Saldo por cobrar</dt><dd>{amount(detail.balance)}</dd></div>
          <div><dt>Crédito original</dt><dd>{amount(detail.amount)}</dd></div>
          <div><dt>Cobrado</dt><dd>{amount(detail.paid)}</dd></div>
          <div><dt>Reducción del saldo por devoluciones</dt><dd>{amount(detail.credit_reduction)}</dd></div>
          <div><dt>Abonos reembolsados</dt><dd>{amount(detail.refunded)}</dd></div>
        </dl>
        {canCollect && detail.status !== 'settled' && !showCollection && <button type="button" className="primary" aria-haspopup="dialog" disabled={busy}
          onClick={() => setShowCollection(true)}>Registrar cobro</button>}
        {canCollect && detail.status !== 'settled' && showCollection && <FloatingForm title="Registrar cobro" busy={busy || Boolean(attempt)} error={error} onClose={() => setShowCollection(false)}>
          <form className="finance-filters" key={detail.id} onSubmit={collect}>
            <label>Fecha del cobro<input name="paid_on" type="date" max={results?.today} required
              defaultValue={attempt?.paid_on ?? results?.today} disabled={Boolean(attempt)} /></label>
            <label>Importe cobrado (RD$)<input name="amount" type="number" min="0.01" max={detail.balance} step="0.01" required
              defaultValue={attempt?.amount} disabled={Boolean(attempt)} /></label>
            <label>Método<select name="method" defaultValue={attempt?.method ?? 'transfer'} disabled={Boolean(attempt)}>
              {Object.entries(methods).map(([value, label]) => (value !== 'cash' || canCollectCash || attempt?.method === 'cash') &&
                <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Referencia del cobro<input name="reference" maxLength={80} defaultValue={attempt?.reference} disabled={Boolean(attempt)} /></label>
            <button className="primary" disabled={busy}>{attempt ? 'Reintentar el mismo cobro' : 'Registrar cobro'}</button>
          </form>
        </FloatingForm>}
        {detail.payments.length ? <div className="table-wrap"><table>
          <caption>Historial de cobros</caption>
          <thead><tr><th>Fecha</th><th>Método</th><th>Referencia</th><th>Usuario</th>
            <th className="number">Importe</th><th className="number">Reembolsado</th></tr></thead>
          <tbody>{detail.payments.map((payment) => <tr key={payment.id}>
            <td>{formatDay(payment.paid_on)}</td><td>{methods[payment.method]}{payment.shift_id && <small>Turno #{payment.shift_id}</small>}</td>
            <td>{payment.reference || '—'}</td><td>{payment.operator}</td><td className="number">{amount(payment.amount)}</td>
            <td className="number">{amount(payment.refunded)}</td>
          </tr>)}</tbody>
        </table></div> : <p className="empty">Todavía no hay cobros registrados.</p>}
      </section>}
    </div>
  </>
}
