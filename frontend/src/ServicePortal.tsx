import { Activity, ArrowRight, Boxes, ChartNoAxesCombined, ClipboardList, LayoutDashboard, LogOut, Menu, Moon, Plus, ShieldCheck, Sun, UsersRound, Wrench, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AccessLayout, AccessPassword, type AccessAppearance } from './AccessLayout'
import { api, message } from './api'
import { FloatingForm } from './FloatingForm'
import { MfaSettings } from './MfaSettings'
import { PasswordRecoveryForm } from './PasswordRecovery'
import { ServiceDirectory, type DirectoryEntry } from './ServiceDirectory'
import './App.css'
import './Register.css'
import './Operations.css'
import './Dashboard.css'
import './ServicePortal.css'

const statuses = { pending: 'Pendiente', working: 'En proceso', waiting: 'En espera', done: 'Finalizada' }
type PortalStatus = keyof typeof statuses
const priorities = { low: 'Baja', normal: 'Normal', high: 'Alta' }
type Session = { csrf: string; mfa_required?: boolean; user: null | { name: string; mfa_setup_required: boolean } }
type Client = { id: number; name: string; email: string; phone: string; document: string | null; address: string; active: boolean; user_id: number | null }
type Employee = { id: number; name: string; email: string; specialty: string; available: boolean; user_id: number }
type Service = { id: number; name: string; description: string; price: string }
type RequestRow = { id: number; client_id: number; client_name: string; service_name: string; employee_name: string | null; employee_id: number | null; description: string; priority: keyof typeof priorities; status: keyof typeof statuses; created_at: string }
type History = { previous: '' | keyof typeof statuses; current: keyof typeof statuses; actor_name: string; created_at: string }
type Workspace = { role: 'admin' | 'employee' | 'client'; clients?: Client[]; employees?: Employee[]; services: Service[]; requests: RequestRow[]; report?: {
  clients: number; total: number; statuses: Partial<Record<keyof typeof statuses, number>>;
  services: { name: string; total: number }[]; employees: { name: string; total: number; completed: number }[]
} }
type Page = 'Roles' | 'Dashboard' | 'Solicitudes' | 'Clientes' | 'Empleados' | 'Servicios' | 'Reportes'
const directories = {
  Clientes: { endpoint: 'clients', create: 'Nuevo cliente', edit: 'Editar cliente' },
  Empleados: { endpoint: 'employees', create: 'Nuevo empleado', edit: 'Editar empleado' },
  Servicios: { endpoint: 'services', create: 'Nuevo servicio', edit: 'Editar servicio' },
} as const

const roleLabels = { admin: 'Administrador', employee: 'Empleado', client: 'Cliente' }
type PortalRole = keyof typeof roleLabels
type PortalAccount = {
  id: number; name: string; username: string; role: PortalRole | ''; editable: boolean
  client_profile: boolean; employee_profile: boolean
}
type PortalForm = { kind: 'request' | 'directory' | 'role'; id?: number; clientId?: number }
type RequestScope = { kind: 'client' | 'employee'; id: number; name: string }
const prefix = 'services-portal/'
const themeKey = 'novaerp.register-theme'
const modules = [
  { label: 'Dashboard', icon: LayoutDashboard },
  { label: 'Solicitudes', icon: ClipboardList },
  { label: 'Clientes', icon: UsersRound, adminOnly: true },
  { label: 'Empleados', icon: UsersRound, adminOnly: true },
  { label: 'Servicios', icon: Wrench, adminOnly: true },
  { label: 'Reportes', icon: ChartNoAxesCombined, adminOnly: true },
  { label: 'Roles', icon: ShieldCheck, adminOnly: true },
] as const satisfies readonly { label: Page; icon: typeof LayoutDashboard; adminOnly?: true }[]

function readTheme(): AccessAppearance['theme'] {
  try {
    const theme = window.localStorage.getItem(themeKey)
    if (theme === 'light' || theme === 'dark') return theme
  } catch {
    // The system preference still works when browser storage is unavailable.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
const date = (value: string) => new Date(value).toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' })
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const formValues = (form: HTMLFormElement) => Object.fromEntries(new FormData(form))

const countFormat = new Intl.NumberFormat('es-DO')
const localDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' })
function dayKey(date: Date) {
  const parts = Object.fromEntries(localDay.formatToParts(date).map(({ type, value }) => [type, value]))
  return [parts.year, parts.month, parts.day].join('-')
}

const chartDay = new Intl.DateTimeFormat('es-DO', { day: 'numeric', month: 'short', timeZone: 'UTC' })

function recentDays(requests: RequestRow[], today: string) {
  const totals = new Map<string, number>()
  for (const request of requests) {
    const key = dayKey(new Date(request.created_at))
    totals.set(key, (totals.get(key) ?? 0) + 1)
  }
  const end = new Date(today + 'T00:00:00Z')
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(end)
    day.setUTCDate(end.getUTCDate() - 6 + index)
    const key = day.toISOString().slice(0, 10)
    return { key, label: chartDay.format(day), total: totals.get(key) ?? 0 }
  })
}

type ChartRow = { key: string; label: string; total: number; completed?: number }

function BarChart({ title, rows, empty, comparison = false }: {
  title: string; rows: ChartRow[]; empty: string; comparison?: boolean
}) {
  const maximum = rows.reduce((max, row) => Math.max(max, row.total), 0)
  return <figure className="portal-bar-chart">
    <figcaption>{title}</figcaption>
    {maximum === 0 ? <p>{empty}</p> : <>
      {comparison && <div className="portal-chart-legend" aria-hidden="true">
        <span>Asignadas</span><span>Finalizadas</span>
      </div>}
      <ul>{rows.map(({ key, label, total, completed = 0 }) => <li key={key}>
        <div className="portal-chart-value"><span>{label}</span>
          <strong>{comparison
            ? `${countFormat.format(total)} asignadas · ${countFormat.format(completed)} finalizadas`
            : countFormat.format(total)}</strong></div>
        <div className="portal-chart-track" aria-hidden="true">
          <span style={{ width: total / maximum * 100 + '%' }} />
          {comparison && <span className="portal-chart-completed" style={{ width: completed / maximum * 100 + '%' }} />}
        </div>
      </li>)}</ul>
    </>}
  </figure>
}

function RequestTrend({ days }: { days: ChartRow[] }) {
  const maximum = Math.max(1, ...days.map((day) => day.total))
  return <figure className="dashboard-chart portal-trend">
    <figcaption><strong>Solicitudes de los últimos 7 días</strong></figcaption>
    <ul className="portal-trend-days">{days.map(({ key, label, total }) => <li key={key}>
      <span className="portal-trend-track" aria-hidden="true">
        <span className="dashboard-chart-bar" style={{ bottom: 0, height: total / maximum * 100 + '%' }} />
      </span>
      <time dateTime={key}>{label}</time>
      <strong>{countFormat.format(total)}</strong>
    </li>)}</ul>
  </figure>
}

function Field({ label, name, value, type = 'text', required = true, max = 140 }: {
  label: string; name: string; value?: string; type?: string; required?: boolean; max?: number
}) {
  return <label>{label}<input name={name} type={type} defaultValue={value} required={required} maxLength={max}
    autoComplete={type === 'password' ? (name === 'new-password' ? 'new-password' : 'current-password') : undefined} /></label>
}

function Options({ labels }: { labels: Record<string, string> }) {
  return Object.entries(labels).map(([value, label]) => <option value={value} key={value}>{label}</option>)
}

export default function ServicePortal() {
  const [session, setSession] = useState<Session>()
  const [data, setData] = useState<Workspace>()
  const [page, setPage] = useState<Page>('Dashboard')
  const [theme, setTheme] = useState(readTheme)
  const [dashboardCalendar] = useState(() => {
    const now = new Date()
    return {
      label: now.toLocaleDateString('es-DO', { dateStyle: 'full', timeZone: 'America/Santo_Domingo' }),
      day: dayKey(now),
    }
  })
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [register, setRegister] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [requestScope, setRequestScope] = useState<RequestScope>()
  const [statusFilter, setStatusFilter] = useState('')
  const [form, setForm] = useState<PortalForm>()
  const [accounts, setAccounts] = useState<PortalAccount[]>()
  const [history, setHistory] = useState<{ id: number; rows: History[] }>()
  const [recoveryUrl, setRecoveryUrl] = useState('')
  const [recovery, setRecovery] = useState(() => location.hash.match(/^#recuperar\/(\d+)\/([\w-]{43})$/))

  const csrf = session?.csrf
  const user = session?.user
  const admin = data?.role === 'admin'
  const appearance: AccessAppearance = {
    theme,
    artworkText: ['Soporte técnico', 'y solicitudes.'],
    onThemeChange(nextTheme) {
      setTheme(nextTheme)
      try { window.localStorage.setItem(themeKey, nextTheme) } catch { /* Theme remains active for this visit. */ }
    },
  }

  function closeMenu(withMotion = false) {
    const dialog = menu.current
    if (!dialog?.open) return
    dialog.classList.toggle('with-motion', withMotion)
    dialog.close()
    setMenuOpen(false)
  }

  function navigate(nextPage: Page) {
    const changed = nextPage !== page
    closeMenu()
    setPage(nextPage)
    setForm(undefined)
    setHistory(undefined)
    setRecoveryUrl('')
    setError('')
    setNotice('')
    setRequestScope(undefined)
    setStatusFilter('')
    if (changed) requestAnimationFrame(() => heading.current?.focus())
  }

  function viewDirectoryRequests(kind: RequestScope['kind'], entry: DirectoryEntry) {
    navigate('Solicitudes')
    setRequestScope({ kind, id: entry.id, name: entry.name })
  }

  async function signOut() {
    setSession(await api('logout/', csrf, {}))
    setData(undefined)
    setAccounts(undefined)
    navigate('Dashboard')
  }

  useEffect(() => {
    let live = true
    void api<Session>('session/').then((result) => { if (live) setSession(result) })
      .catch((failure: unknown) => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!user || user.mfa_setup_required) return
    let live = true
    void api<Workspace>(prefix + 'workspace/').then((result) => { if (live) setData(result) })
      .catch((failure: unknown) => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [user])

  useEffect(() => {
    if (!admin || page !== 'Roles') return
    let live = true
    void api<{ accounts: PortalAccount[] }>(prefix + 'accounts/').then((result) => {
      if (live) setAccounts(result.accounts)
    }).catch((failure: unknown) => { if (live) setError(message(failure)) })
    return () => { live = false }
  }, [admin, page])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try { await action() }
    catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>, action: (values: ReturnType<typeof formValues>) => Promise<void>) {
    event.preventDefault()
    const values = formValues(event.currentTarget)
    void run(() => action(values))
  }

  async function save(path: string, payload: unknown, confirmation: string) {
    await api(prefix + path, csrf, payload)
    setHistory(undefined)
    setForm(undefined)
    setNotice(confirmation)
    setData(await api<Workspace>(prefix + 'workspace/'))
  }

  function openForm(nextForm: PortalForm) {
    setError('')
    setNotice('')
    setRecoveryUrl('')
    setForm(nextForm)
  }

  function closeForm() {
    setForm(undefined)
    setError('')
  }

  async function issueRecovery(id: number) {
    const response = await api<{ fragment: string }>(`admin/users/${id}/recovery/`, csrf, {})
    setRecoveryUrl(location.origin + '/#' + response.fragment)
    setNotice('Comparte este enlace privado con la persona titular de la cuenta. Vence en 30 minutos.')
  }

  function alerts() {
    return <>{error && !form && <p className="alert" role="alert">{error}</p>}{notice && <p className="notice" role="status">{notice}</p>}
      {recoveryUrl && <label>Enlace de recuperación<input value={recoveryUrl} readOnly onFocus={(event) => event.target.select()} /></label>}</>
  }

  if (recovery) return <PasswordRecoveryForm recovery={{ userId: recovery[1], token: recovery[2] }} csrf={csrf}
    sessionError={error} appearance={appearance}
    onReturn={() => { window.history.replaceState(null, '', location.pathname); setRecovery(null) }} />

  if (!user || user.mfa_setup_required) return <AccessLayout {...appearance}>
    {user?.mfa_setup_required && csrf ? <section className="access-form">
      <header><h1>Protege tu cuenta</h1><p>Configura la verificación en dos pasos para acceder al sistema.</p></header>
      {alerts()}
      <MfaSettings csrf={csrf} enabled={false} onEnabled={() => void run(async () => setSession(await api('session/')))} />
      <button type="button" disabled={busy} onClick={() => void run(signOut)}>Cerrar sesión</button>
    </section> : <form className="access-form" key={session?.mfa_required ? 'mfa' : String(register)}
      aria-busy={busy} onSubmit={(event) => submit(event, async (values) => {
        if (session?.mfa_required) setSession(await api('mfa/verify/', csrf, values))
        else if (register) {
          await api(prefix + 'register/', csrf, { ...values, password: values['new-password'] })
          setRegister(false)
          setNotice('Cuenta registrada. Ya puedes iniciar sesión.')
        } else setSession(await api('login/', csrf, values))
      })}>
      <header>
        <h1>{session?.mfa_required ? 'Verifica tu identidad' : register ? 'Crea tu cuenta' : 'Inicia sesión'}</h1>
        <p>{session?.mfa_required ? 'Usa tu app de autenticación o un código de respaldo.' :
          register ? 'Regístrate para solicitar servicios y consultar su avance.' : 'Ingresa tus credenciales para acceder a NovaERP Servicios.'}</p>
      </header>
      {session?.mfa_required ? <label>Código del autenticador o de respaldo
        <input name="code" required maxLength={32} autoComplete="one-time-code" />
      </label> : register ? <div className="portal-access-fields">
        <Field label="Nombre completo" name="name" /><Field label="Correo electrónico" name="email" type="email" max={150} />
        <Field label="Identificación" name="document" required={false} max={11} /><Field label="Teléfono" name="phone" type="tel" max={32} required={false} />
        <Field label="Dirección" name="address" max={250} required={false} /><Field label="Contraseña" name="new-password" type="password" max={128} />
      </div> : <>
        <label>Usuario<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={150} required /></label>
        <AccessPassword />
      </>}
      {alerts()}
      <button className="primary" disabled={busy || !session}>
        {session?.mfa_required ? 'Verificar' : register ? 'Registrarme' : 'Entrar'}
      </button>
      {session?.mfa_required ? <button type="button" disabled={busy} onClick={() => void run(async () => setSession(await api('mfa/cancel/', csrf, {})))}>Volver</button> :
        <button type="button" disabled={busy} onClick={() => { setRegister(!register); setError(''); setNotice('') }}>{register ? 'Ya tengo cuenta' : 'Crear cuenta'}</button>}
      {!register && !session?.mfa_required && <p className="access-help">Si olvidaste tu contraseña, solicita un enlace a Administración.</p>}
    </form>}
  </AccessLayout>

  function list(title: string, headings: string[], children: ReactNode) {
    return <section className="panel portal-list workbench-list">
      <h2>{title}</h2>
      <div className="table-wrap"><table aria-label={title}>
        <thead><tr>{headings.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{children}{Array.isArray(children) && children.length === 0 &&
          <tr><td colSpan={headings.length}><p className="empty">No hay registros para mostrar.</p></td></tr>}</tbody>
      </table></div>
    </section>
  }

  const clients = data?.clients ?? []
  const employees = data?.employees ?? []
  const directory = page === 'Clientes' || page === 'Empleados' || page === 'Servicios' ? directories[page] : undefined
  const directoryId = form?.kind === 'directory' ? form.id : undefined
  const client = page === 'Clientes' ? clients.find((entry) => entry.id === directoryId) : undefined
  const employee = page === 'Empleados' ? employees.find((entry) => entry.id === directoryId) : undefined
  const service = page === 'Servicios' ? data?.services.find((entry) => entry.id === directoryId) : undefined
  const roleAccount = form?.kind === 'role' ? accounts?.find((account) => account.id === form.id) : undefined
  const report = data?.report

  const initials = user.name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase()
  const requests = data?.requests ?? []
  const editingRequest = form?.kind === 'request' ? requests.find((row) => row.id === form.id) : undefined
  const scopedClient = requestScope?.kind === 'client' ? clients.find((entry) => entry.id === requestScope.id && entry.active) : undefined
  const filteredRequests = requests.filter((row) =>
    (!statusFilter || row.status === statusFilter) &&
    (!requestScope || requestScope.id === (requestScope.kind === 'client' ? row.client_id : row.employee_id)),
  )
  const statusCounts = Object.entries(statuses).map(([key, label]) => ({
    key, label, total: requests.filter((request) => request.status === key).length,
  }))

  return <div className="shell" data-theme={theme}>
    <aside className="sidebar">
      <div className="sidebar-head">
        <button className="app-menu-trigger" type="button" aria-label="Módulos" aria-haspopup="dialog"
          aria-expanded={menuOpen} aria-controls="app-menu" onClick={(event) => {
            const dialog = menu.current
            if (!dialog || dialog.open) return
            dialog.classList.toggle('with-motion', event.detail > 0)
            dialog.showModal()
            setMenuOpen(true)
          }}><Menu size={19} aria-hidden="true" /><span>Módulos</span></button>
        <div className="brand"><span className="brand-mark"><Boxes size={21} aria-hidden="true" /></span> NovaERP
          <span className="app-brand-page">{page}</span>
        </div>
        <div className="app-themes" role="group" aria-label="Apariencia">
          <button type="button" aria-label="Modo claro" aria-pressed={theme === 'light'} onClick={() => appearance.onThemeChange('light')}>
            <Sun size={15} aria-hidden="true" />Claro
          </button>
          <button type="button" aria-label="Modo oscuro" aria-pressed={theme === 'dark'} onClick={() => appearance.onThemeChange('dark')}>
            <Moon size={15} aria-hidden="true" />Oscuro
          </button>
        </div>
      </div>
      <dialog ref={menu} className="app-drawer" id="app-menu" aria-labelledby="app-menu-title"
        onClose={() => setMenuOpen(false)}
        onCancel={(event) => event.currentTarget.classList.remove('with-motion')}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          const bounds = event.currentTarget.getBoundingClientRect()
          if (event.clientX < bounds.left || event.clientX >= bounds.right) closeMenu()
        }}>
        <div className="app-drawer-header">
          <h2 id="app-menu-title">Módulos</h2>
          <button type="button" autoFocus aria-label="Cerrar menú" onClick={(event) => closeMenu(event.detail > 0)}>
            <X size={19} aria-hidden="true" />
          </button>
        </div>
        <nav aria-label="Módulos">
          <div className="nav-group">
            <p>Operación</p>
            {modules.filter((item) => !('adminOnly' in item) || admin).map(({ label, icon: Icon }) =>
              <button type="button" key={label} aria-current={page === label ? 'page' : undefined} onClick={() => navigate(label)}>
                <Icon size={18} aria-hidden="true" />{label}
              </button>)}
          </div>
        </nav>
        <div className="account">
          <div className="account-user"><span aria-hidden="true">{initials}</span><strong>{user.name}</strong></div>
          <button type="button" disabled={busy} aria-label="Cerrar sesión" title="Cerrar sesión" onClick={() => void run(signOut)}>
            <LogOut size={18} aria-hidden="true" />
          </button>
        </div>
      </dialog>
    </aside>
    <main key={page} className={'module-enter workspace operations-workspace portal-workspace' + (page === 'Dashboard' ? ' dashboard-workspace' : '')}>
      <header className="heading">
        <h1 ref={heading} tabIndex={-1}>{page}</h1>
        {data && page === 'Solicitudes' && data.role !== 'employee' &&
          <button type="button" className="primary portal-action" aria-haspopup="dialog" disabled={busy}
            onClick={() => openForm({ kind: 'request', clientId: scopedClient?.id })}><Plus size={17} aria-hidden="true" />Nueva solicitud</button>}
        {admin && directory &&
          <button type="button" className="primary portal-action" aria-haspopup="dialog" disabled={busy}
            onClick={() => openForm({ kind: 'directory' })}><Plus size={17} aria-hidden="true" />{directory.create}</button>}
      </header>
      {alerts()}
      {!data && !error && <p className="empty" role="status">Cargando información.</p>}
      {data && page === 'Dashboard' && <div className="dashboard">
        <div className="dashboard-toolbar">
          <p className="dashboard-date">{dashboardCalendar.label}</p>
        </div>
        <div className="dashboard-layout">
          <section className="panel dashboard-sales">
            <header className="dashboard-section-head">
              <div><h2>Solicitudes registradas</h2><strong className="dashboard-amount">{requests.length}</strong></div>
              <button type="button" className="dashboard-link" onClick={() => navigate('Solicitudes')}>Ver solicitudes<ArrowRight size={16} aria-hidden="true" /></button>
            </header>
            <RequestTrend days={recentDays(requests, dashboardCalendar.day)} />
          </section>
          <section className="panel dashboard-inventory">
            <header className="dashboard-section-head"><div><h2>Solicitudes recientes</h2></div></header>
            {requests.length > 0 ? <ul className="dashboard-stock-list">
              {requests.slice(0, 5).map((row) => <li key={row.id}>
                <span><strong>{row.service_name}</strong><small>#{row.id} · {date(row.created_at)}</small></span>
                <span className="work-status" data-status={row.status}>{statuses[row.status]}</span>
              </li>)}
            </ul> : <p className="dashboard-clear">Aún no hay solicitudes registradas.</p>}
          </section>
          <section className="panel">
            <BarChart title="Solicitudes por estado" rows={statusCounts} empty="Aún no hay solicitudes para mostrar." />
          </section>
          {admin && <section className="panel dashboard-pending">
            <h2>Gestión de servicios</h2>
            <ul>{([
              { label: 'Clientes', total: clients.length, icon: UsersRound },
              { label: 'Empleados', total: employees.length, icon: Activity },
              { label: 'Servicios', total: data.services.length, icon: Wrench },
            ] as const).map(({ label, total, icon: Icon }) => <li key={label}>
              <button type="button" onClick={() => navigate(label)}>
                <Icon size={17} aria-hidden="true" /><span>{label}</span><strong>{total}</strong><ArrowRight size={15} aria-hidden="true" />
              </button>
            </li>)}</ul>
          </section>}
        </div>
      </div>}
      {data && page === 'Solicitudes' && <>
        {requestScope && <div className="directory-request-scope">
          <span>{requestScope.kind === 'client' ? 'Cliente' : 'Empleado'} · <strong>{requestScope.name}</strong></span>
          <button type="button" onClick={() => setRequestScope(undefined)}>Ver todas las solicitudes</button>
          <button type="button" onClick={() => navigate(requestScope.kind === 'client' ? 'Clientes' : 'Empleados')}>Volver al directorio</button>
        </div>}
        <label className="portal-filter">Estado<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="">Todos</option><Options labels={statuses} /></select></label>
        {filteredRequests.length === 0 && <p className="panel">No hay solicitudes para este filtro.</p>}
        <div className="portal-requests">{filteredRequests.map((row) =>
          <article className="panel" key={row.id}>
            <header className="dashboard-section-head"><h2>{row.service_name}</h2><span className="work-status" data-status={row.status}>{statuses[row.status]}</span></header>
            <p className="portal-meta">#{row.id} · {row.client_name} · {date(row.created_at)} · Prioridad {priorities[row.priority].toLowerCase()}</p>
            <p>{row.description}</p><p className="portal-meta">Responsable: {row.employee_name || 'Sin asignar'}</p>
            <div className="document-actions">
              {data.role !== 'client' && <button type="button" aria-haspopup="dialog" disabled={busy}
                onClick={() => openForm({ kind: 'request', id: row.id })}>Editar solicitud</button>}
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                if (history?.id === row.id) { setHistory(undefined); return }
                const result = await api<{ history: History[] }>(prefix + `requests/${row.id}/`)
                setHistory({ id: row.id, rows: result.history })
              })}>{history?.id === row.id ? 'Ocultar historial' : 'Ver historial'}</button>
            </div>
            {history?.id === row.id && <ol>{history.rows.map((entry, index) =>
              <li key={index}>{date(entry.created_at)} · {entry.previous ? statuses[entry.previous] + ' → ' : ''}{statuses[entry.current]} · {entry.actor_name || 'Administración'}</li>)}</ol>}
          </article>)}</div>
      </>}
      {admin && (page === 'Clientes' || page === 'Empleados' || page === 'Servicios') && <>
        {page === 'Clientes' && <ServiceDirectory kind="client" busy={busy}
          entries={clients.map((entry) => ({
            id: entry.id, name: entry.name, email: entry.email, active: entry.active, userId: entry.user_id,
            detail: entry.phone, extra: entry.document ?? undefined,
          }))}
          requests={requests.map((row) => ({ owner: row.client_id, completed: row.status === 'done' }))}
          onEdit={(id) => openForm({ kind: 'directory', id })}
          onRecovery={(id) => void run(() => issueRecovery(id))}
          onRequests={(entry) => viewDirectoryRequests('client', entry)}
          onCreateRequest={(entry) => openForm({ kind: 'request', clientId: entry.id })} />}
        {page === 'Empleados' && <ServiceDirectory kind="employee" busy={busy}
          entries={employees.map((entry) => ({
            id: entry.id, name: entry.name, email: entry.email, active: entry.available, userId: entry.user_id,
            detail: entry.specialty,
          }))}
          requests={requests.map((row) => ({ owner: row.employee_id, completed: row.status === 'done' }))}
          onEdit={(id) => openForm({ kind: 'directory', id })}
          onRecovery={(id) => void run(() => issueRecovery(id))}
          onRequests={(entry) => viewDirectoryRequests('employee', entry)} />}
        {page === 'Servicios' && list('Catálogo de servicios', ['Servicio', 'Descripción', 'Precio', 'Acciones'],
          data.services.map((entry) => <tr key={entry.id}><td>{entry.name}</td><td>{entry.description || '—'}</td><td>{currency.format(Number(entry.price))}</td>
            <td><button type="button" aria-haspopup="dialog" disabled={busy} onClick={() => openForm({ kind: 'directory', id: entry.id })}>Editar</button></td></tr>))}
      </>}
      {admin && page === 'Roles' && <>
        {!accounts && !error && <p className="empty" role="status">Cargando cuentas.</p>}
        {accounts && list('Cuentas del portal', ['Nombre', 'Usuario', 'Rol', 'Acciones'], accounts.map((account) =>
          <tr key={account.id}>
            <td>{account.name}</td><td>{account.username}</td>
            <td>{account.role ? roleLabels[account.role] : 'Sin acceso'}</td>
            <td>{account.editable && <button type="button" aria-haspopup="dialog" disabled={busy}
              onClick={() => openForm({ kind: 'role', id: account.id })}>Cambiar rol</button>}</td>
          </tr>))}
      </>}
      {roleAccount && <FloatingForm title="Cambiar rol" onClose={closeForm} busy={busy} error={error}>
        <form className="portal-fields" aria-busy={busy} onSubmit={(event) => submit(event, async (values) => {
          if (values.role === roleAccount.role) { closeForm(); return }
          const result = await api<{ role: PortalRole }>(prefix + `accounts/${roleAccount.id}/role/`, csrf, { role: values.role })
          setAccounts((current) => current?.map((account) =>
            account.id === roleAccount.id ? { ...account, role: result.role } : account))
          setForm(undefined)
          setNotice('Rol actualizado. La cuenta deberá iniciar sesión de nuevo.')
        })}>
          <p className="portal-wide">{roleAccount.name} · {roleAccount.username}</p>
          <label>Rol<select name="role" required defaultValue={roleAccount.role}>
            <option value="" disabled>Selecciona un rol</option>
            <option value="admin">Administrador</option>
            {roleAccount.employee_profile && <option value="employee">Empleado</option>}
            {roleAccount.client_profile && <option value="client">Cliente</option>}
          </select></label>
          <div className="document-actions portal-wide">
            <button className="primary" disabled={busy}>Guardar rol</button>
            <button type="button" disabled={busy} onClick={closeForm}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      {report && page === 'Reportes' && <>
        <dl className="portal-kpis">{[['Clientes registrados', report.clients], ['Total de solicitudes', report.total],
          ['Pendientes', report.statuses.pending ?? 0], ['Finalizadas', report.statuses.done ?? 0]].map(([label, amount]) =>
          <div className="panel" key={label}><dt>{label}</dt><dd>{amount}</dd></div>)}</dl>
        <div className="portal-report-charts">
          <section className="panel">
            <BarChart title="Solicitudes por estado" empty="Aún no hay solicitudes para mostrar."
              rows={Object.entries(statuses).map(([key, label]) => ({
                key, label, total: report.statuses[key as PortalStatus] ?? 0,
              }))} />
          </section>
          <section className="panel">
            <BarChart title="Servicios más solicitados" empty="Aún no hay servicios solicitados."
              rows={report.services.filter((entry) => entry.total > 0).slice(0, 8).map((entry) => ({
                key: entry.name, label: entry.name, total: entry.total,
              }))} />
          </section>
          <section className="panel">
            <BarChart title="Rendimiento por empleado" empty="Aún no hay solicitudes asignadas." comparison
              rows={report.employees.filter((entry) => entry.total > 0).slice(0, 8).map((entry, index) => ({
                key: String(index), label: entry.name, total: entry.total, completed: entry.completed,
              }))} />
          </section>
        </div>
        {list('Servicios más solicitados', ['Servicio', 'Solicitudes'], report.services.map((entry) => <tr key={entry.name}><td>{entry.name}</td><td>{entry.total}</td></tr>))}
        {list('Rendimiento por empleado', ['Empleado', 'Asignadas', 'Finalizadas'], report.employees.map((entry, index) =>
          <tr key={index}><td>{entry.name}</td><td>{entry.total}</td><td>{entry.completed}</td></tr>))}
      </>}
      {data && form?.kind === 'request' && <FloatingForm
        title={editingRequest ? `Editar solicitud #${editingRequest.id}` : 'Nueva solicitud'}
        onClose={closeForm} busy={busy} error={error}>
        <form className="portal-fields" aria-busy={busy} onSubmit={(event) => submit(event, (values) => {
          if (editingRequest) {
            const employeeId = values.employee_id ? Number(values.employee_id) : null
            return save(`requests/${editingRequest.id}/`, { status: values.status, employee_id: employeeId }, 'Solicitud actualizada.')
          }
          return save('requests/', {
            ...values, client_id: Number(values.client_id), service_id: Number(values.service_id),
          }, 'Solicitud registrada.')
        })}>
          {editingRequest ? <>
            <label>Estado<select name="status" defaultValue={editingRequest.status}><Options labels={statuses} /></select></label>
            {admin && <label>Responsable<select name="employee_id" defaultValue={editingRequest.employee_id ?? ''}>
              <option value="">Sin asignar</option>
              {employees.filter((entry) => entry.available || entry.id === editingRequest.employee_id).map((entry) =>
                <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select></label>}
          </> : <>
            {admin && <label>Cliente<select name="client_id" required defaultValue={form.clientId ?? ''}>
              <option value="" disabled>Selecciona un cliente</option>
              {clients.filter((entry) => entry.active).map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
            </select></label>}
            <label>Servicio<select name="service_id" required defaultValue="">
              <option value="" disabled>Selecciona un servicio</option>
              {data.services.map((entry) => <option value={entry.id} key={entry.id}>{entry.name} · {currency.format(Number(entry.price))}</option>)}
            </select></label>
            <label>Prioridad<select name="priority" defaultValue="normal"><Options labels={priorities} /></select></label>
            <label className="portal-wide">Descripción<textarea name="description" required maxLength={2000} /></label>
          </>}
          <div className="document-actions portal-wide">
            <button className="primary" disabled={busy}>{editingRequest ? 'Guardar cambios' : 'Registrar solicitud'}</button>
            <button type="button" disabled={busy} onClick={closeForm}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      {admin && directory && form?.kind === 'directory' &&
        <FloatingForm title={directoryId === undefined ? directory.create : directory.edit}
          onClose={closeForm} busy={busy} error={error}>
          <form className="portal-fields" aria-busy={busy} onSubmit={(event) => submit(event, (values) => {
            const active = values.active === 'on'
            if (client?.active && !active && !window.confirm('¿Desactivar este cliente?')) return Promise.resolve()
            return save(`directory/${directory.endpoint}/`, { ...values, id: directoryId, active, available: values.available === 'on',
              password: values['new-password'] }, 'Registro guardado.')
          })}>
            <Field label="Nombre" name="name" value={client?.name ?? employee?.name ?? service?.name} />
            {page !== 'Servicios' && <Field label="Correo electrónico" name="email" type="email" max={150} value={client?.email ?? employee?.email} />}
            {page === 'Clientes' && <>
              <Field label="Identificación" name="document" value={client?.document ?? ''} max={11} required={false} />
              <Field label="Teléfono" name="phone" value={client?.phone} max={32} required={false} />
              <Field label="Dirección" name="address" value={client?.address} max={250} required={false} />
              {client && <label className="portal-check"><input className="check-input" name="active" type="checkbox" defaultChecked={client.active} /> Cliente activo</label>}
            </>}
            {page === 'Empleados' && <>
              <Field label="Especialidad" name="specialty" value={employee?.specialty} />
              {!employee && <Field label="Contraseña inicial" name="new-password" type="password" max={128} />}
              <label className="portal-check"><input className="check-input" name="available" type="checkbox" defaultChecked={employee?.available ?? true} /> Disponible para asignaciones</label>
            </>}
            {page === 'Servicios' && <>
              <label>Precio (RD$)<input name="price" type="number" min="0" max="9999999999.99" step="0.01" defaultValue={service?.price} required /></label>
              <label className="portal-wide">Descripción<textarea name="description" defaultValue={service?.description} maxLength={2000} /></label>
            </>}
            <div className="document-actions portal-wide">
              <button className="primary" disabled={busy}>Guardar</button>
              <button type="button" disabled={busy} onClick={closeForm}>Cancelar</button>
            </div>
          </form>
        </FloatingForm>}
    </main>
  </div>
}

