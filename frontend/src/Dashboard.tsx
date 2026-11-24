import { ArrowRight, Boxes, Landmark, RefreshCw, ShoppingBag, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, message } from './api'
import { useToast } from './toast-context'
import './Dashboard.css'

type Target = 'Caja' | 'Compras' | 'Conciliación' | 'Reporte de inventario' | 'Reportes' | 'Cuentas por pagar' | 'Cuentas por cobrar'
type Balance = { balance: string; overdue: string; overdue_count: number }
type DailySales = { date: string; net: string }
type Snapshot = {
  today: string; updated_at: string
  sales?: { net: string; count: number; week: DailySales[] }
  cash?: { id: number; opened_at: string; expected_cash: string; sale_count: number } | null
  inventory?: { out: number; low: number; threshold: number; attention: { id: number; sku: string; name: string; stock: number }[] }
  purchases?: number
  reconciliation?: { count: number; amount: string }
  payables?: Balance
  receivables?: Balance
}

const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const integer = new Intl.NumberFormat('es-DO')
const longDate = new Intl.DateTimeFormat('es-DO', { dateStyle: 'full', timeZone: 'UTC' })
const shortDate = new Intl.DateTimeFormat('es-DO', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const shortTime = new Intl.DateTimeFormat('es-DO', { timeStyle: 'short', timeZone: 'America/Santo_Domingo' })
const money = (value: string) => currency.format(Number(value))

function WeekChart({ days, today }: { days: DailySales[]; today: string }) {
  const [picked, setPicked] = useState(today)
  const active = days.find((day) => day.date === picked) ?? days.at(-1)
  const values = days.map((day) => Number(day.net))
  const minimum = Math.min(0, ...values)
  const span = Math.max(0, ...values) - minimum || 1
  const zero = -minimum / span * 100

  return <figure className="dashboard-chart">
    <figcaption>
      <strong>Ventas netas de los últimos 7 días</strong>
      {active && <span aria-live="polite">{shortDate.format(new Date(active.date))} · <b>{money(active.net)}</b></span>}
    </figcaption>
    <div className="dashboard-chart-days" role="group" aria-label="Consultar ventas netas por día">
      {days.map((day) => {
        const value = Number(day.net)
        const label = shortDate.format(new Date(day.date))
        return <button type="button" key={day.date} aria-pressed={day.date === active?.date}
          aria-label={label + ', ' + money(day.net)} onClick={() => setPicked(day.date)}>
          <span className="dashboard-chart-track" aria-hidden="true">
            <span className="dashboard-chart-line" style={{ bottom: zero + '%' }} />
            <span className="dashboard-chart-bar" data-negative={value < 0}
              style={{ bottom: (Math.min(0, value) - minimum) / span * 100 + '%', height: Math.abs(value) / span * 100 + '%' }} />
          </span>
          <time dateTime={day.date}>{label}</time>
        </button>
      })}
    </div>
  </figure>
}

export function Dashboard({ onNavigate }: { onNavigate: (target: Target) => void }) {
  const { notify } = useToast()
  const [data, setData] = useState<Snapshot>()
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    void api<Snapshot>('dashboard/').then((snapshot) => {
      if (current) {
        setData(snapshot)
        if (revision > 0) notify('Dashboard actualizado.', 'info', 'dashboard')
      }
    }).catch((failure) => {
      if (current) {
        const detail = message(failure)
        setError(detail)
        if (revision > 0) notify(detail, 'error', 'dashboard')
      }
    }).finally(() => {
      if (current) setPending(false)
    })
    return () => { current = false }
  }, [notify, revision])

  const work = [
    data?.purchases !== undefined && { title: 'Compras por recibir', count: data.purchases, icon: ShoppingBag, target: 'Compras' as const },
    data?.reconciliation && {
      title: 'Pagos por conciliar', count: data.reconciliation.count, value: money(data.reconciliation.amount),
      icon: Landmark, target: 'Conciliación' as const,
    },
    data?.inventory && {
      title: 'Productos agotados', count: data.inventory.out, icon: Boxes, target: 'Reporte de inventario' as const,
    },
  ].filter((item) => item !== false && item !== undefined)

  return <div className="dashboard" aria-busy={pending}>
    <div className="dashboard-toolbar">
      {data && <div>
        <p className="dashboard-date">{longDate.format(new Date(data.today))}</p>
        <p className="dashboard-update">Actualizado a las {shortTime.format(new Date(data.updated_at))}</p>
      </div>}
      <button className="dashboard-link" type="button" disabled={pending} onClick={() => {
        setPending(true); setError(''); setRevision((value) => value + 1)
      }}><RefreshCw size={16} aria-hidden="true" />{pending ? 'Actualizando…' : 'Actualizar'}</button>
    </div>
    {error && <p className="alert" role="alert">{error}</p>}
    {!data && pending && <p className="empty" role="status">Cargando el dashboard…</p>}
    {data && <div className="dashboard-layout">
      {data.sales && <section className="panel dashboard-sales">
        <header className="dashboard-section-head">
          <div><h2>Ventas netas de hoy</h2><strong className="dashboard-amount">{money(data.sales.net)}</strong>
            <p>{integer.format(data.sales.count)} {data.sales.count === 1 ? 'venta registrada' : 'ventas registradas'}</p>
          </div>
          <button type="button" className="dashboard-link" onClick={() => onNavigate('Reportes')}>Ver reportes<ArrowRight size={16} aria-hidden="true" /></button>
        </header>
        <WeekChart days={data.sales.week} today={data.today} />
      </section>}
      {(data.cash !== undefined || work.length > 0) && <div className="dashboard-tasks">
        {data.cash !== undefined && <section className="panel dashboard-cash">
          <header className="dashboard-section-head">
            <div><h2><Wallet size={17} aria-hidden="true" /> Mi caja</h2>
              <p>{data.cash ? `Turno #${data.cash.id} · Apertura ${shortTime.format(new Date(data.cash.opened_at))}` : 'Sin turno abierto'}</p>
            </div>
            <button type="button" className={data.cash ? 'dashboard-link' : 'dashboard-link primary'}
              onClick={() => onNavigate('Caja')}>Ir a Caja<ArrowRight size={16} aria-hidden="true" /></button>
          </header>
          {data.cash && <dl className="dashboard-cash-figures">
            <div><dt>Efectivo esperado</dt><dd>{money(data.cash.expected_cash)}</dd></div>
            <div><dt>Ventas del turno</dt><dd>{integer.format(data.cash.sale_count)}</dd></div>
          </dl>}
        </section>}
        {work.length > 0 && <section className="panel dashboard-pending">
          <h2>Pendientes de operación</h2>
          <ul>{work.map((item) => <li key={item.target}>
            <button type="button" onClick={() => onNavigate(item.target)}>
              <item.icon size={17} aria-hidden="true" />
              <span>{item.title}{item.value && <small>{item.value}</small>}</span>
              <strong>{integer.format(item.count)}</strong><ArrowRight size={15} aria-hidden="true" />
            </button>
          </li>)}</ul>
        </section>}
      </div>}
      {data.inventory && <section className="panel dashboard-inventory">
        <header className="dashboard-section-head">
          <div><h2>Existencias por revisar</h2>
            <p>{integer.format(data.inventory.out)} sin existencias · {integer.format(data.inventory.low)} con 1 a {data.inventory.threshold} unidades</p>
          </div>
          <button type="button" className="dashboard-link" onClick={() => onNavigate('Reporte de inventario')}>
            Ver existencias<ArrowRight size={16} aria-hidden="true" />
          </button>
        </header>
        {data.inventory.attention.length > 0 ? <ul className="dashboard-stock-list">
          {data.inventory.attention.map((product) => <li key={product.id}>
            <span><strong>{product.name}</strong><small>{product.sku}</small></span>
            <span className="work-status" data-status={product.stock === 0 ? 'overdue' : 'partial'}>
              {product.stock === 0 ? 'Agotado' : product.stock + (product.stock === 1 ? ' unidad' : ' unidades')}
            </span>
          </li>)}
        </ul> : <p className="dashboard-clear">No hay productos activos agotados ni con stock bajo.</p>}
      </section>}
      {(data.payables || data.receivables) && <section className="panel dashboard-balances">
        <h2>Saldos de cuentas</h2>
        <div className="dashboard-balance-list">
          {([{ title: 'Por cobrar', account: data.receivables, target: 'Cuentas por cobrar' },
            { title: 'Por pagar', account: data.payables, target: 'Cuentas por pagar' }] as const).map(({ title, account, target }) =>
            account && <button type="button" key={target} onClick={() => onNavigate(target)}>
              <span>{title} <ArrowRight size={15} aria-hidden="true" /></span>
              <strong>{money(account.balance)}</strong>
              <small>{money(account.overdue)} de saldo vencido · {integer.format(account.overdue_count)}
                {' '}{account.overdue_count === 1 ? 'cuenta' : 'cuentas'}</small>
            </button>,
          )}
        </div>
      </section>}
      {!data.sales && data.cash === undefined && !data.inventory && !data.receivables && !data.payables && work.length === 0 &&
        <p className="panel">Abre el menú Módulos para acceder a las áreas disponibles con tu cuenta.</p>}
    </div>}
  </div>
}
