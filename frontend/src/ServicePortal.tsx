import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api, message } from './api'
import { MfaSettings } from './MfaSettings'
import { PasswordRecoveryForm } from './PasswordRecovery'
import './App.css'
import './ServicePortal.css'

const statuses = { pending: 'Pendiente', working: 'En proceso', waiting: 'En espera', done: 'Finalizada' }
const priorities = { low: 'Baja', normal: 'Normal', high: 'Alta' }
type Session = { csrf: string; mfa_required?: boolean; user: null | { name: string; mfa_setup_required: boolean } }
type Client = { id: number; name: string; email: string; phone: string; document: string | null; address: string; active: boolean; user_id: number | null }
type Employee = { id: number; name: string; email: string; specialty: string; available: boolean; user_id: number }
type Service = { id: number; name: string; description: string; price: string }
type RequestRow = { id: number; client_name: string; service_name: string; employee_name: string | null; employee_id: number | null; description: string; priority: keyof typeof priorities; status: keyof typeof statuses; created_at: string }
type History = { previous: '' | keyof typeof statuses; current: keyof typeof statuses; actor_name: string; created_at: string }
type Workspace = { role: 'admin' | 'employee' | 'client'; clients?: Client[]; employees?: Employee[]; services: Service[]; requests: RequestRow[]; report?: {
  clients: number; total: number; statuses: Partial<Record<keyof typeof statuses, number>>;
  services: { name: string; total: number }[]; employees: { name: string; total: number; completed: number }[]
} }
type Page = 'Solicitudes' | 'Clientes' | 'Empleados' | 'Servicios' | 'Reportes'
const prefix = 'services-portal/'
const date = (value: string) => new Date(value).toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' })
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const formValues = (form: HTMLFormElement) => Object.fromEntries(new FormData(form))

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
  const [page, setPage] = useState<Page>('Solicitudes')
  const [register, setRegister] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [editing, setEditing] = useState<number>()
  const [history, setHistory] = useState<{ id: number; rows: History[] }>()
  const [recoveryUrl, setRecoveryUrl] = useState('')
  const [recovery, setRecovery] = useState(() => location.hash.match(/^#recuperar\/(\d+)\/([\w-]{43})$/))

  const csrf = session?.csrf
  const user = session?.user
  const admin = data?.role === 'admin'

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
    setData(await api<Workspace>(prefix + 'workspace/'))
    setHistory(undefined)
    setEditing(undefined)
    setNotice(confirmation)
  }

  async function issueRecovery(id: number) {
    const response = await api<{ fragment: string }>(`admin/users/${id}/recovery/`, csrf, {})
    setRecoveryUrl(location.origin + '/#' + response.fragment)
    setNotice('Comparte este enlace privado con la persona titular de la cuenta. Vence en 30 minutos.')
  }

  function alerts() {
    return <>{error && <p className="portal-error" role="alert">{error}</p>}{notice && <p className="portal-notice" role="status">{notice}</p>}
      {recoveryUrl && <label>Enlace de recuperación<input value={recoveryUrl} readOnly onFocus={(event) => event.target.select()} /></label>}</>
  }

  if (recovery) return <PasswordRecoveryForm recovery={{ userId: recovery[1], token: recovery[2] }} csrf={csrf}
    sessionError={error} appearance={{ theme: 'light', onThemeChange: () => undefined }}
    onReturn={() => { window.history.replaceState(null, '', location.pathname); setRecovery(null) }} />

  if (!user || user.mfa_setup_required) return <main className="portal-auth">
    <section className="portal-intro"><strong>NovaERP Servicios</strong><h1>Soporte tecnológico en un solo lugar</h1>
      <p>Registra solicitudes, consulta su avance y revisa el historial de cada servicio.</p></section>
    <section className="portal-access">
      {user?.mfa_setup_required && csrf ? <>
        <MfaSettings csrf={csrf} enabled={false} onEnabled={() => void run(async () => setSession(await api('session/')))} />
        <button type="button" onClick={() => void run(async () => setSession(await api('logout/', csrf, {})))}>Cerrar sesión</button>
      </> : <form key={session?.mfa_required ? 'mfa' : String(register)} onSubmit={(event) => submit(event, async (values) => {
        if (session?.mfa_required) setSession(await api('mfa/verify/', csrf, values))
        else if (register) {
          await api(prefix + 'register/', csrf, { ...values, password: values['new-password'] })
          setRegister(false)
          setNotice('Cuenta registrada. Ya puedes iniciar sesión.')
        } else setSession(await api('login/', csrf, values))
      })}>
        <h2>{session?.mfa_required ? 'Verifica tu identidad' : register ? 'Crea tu cuenta de cliente' : 'Inicia sesión'}</h2>
        {session?.mfa_required ? <Field label="Código del autenticador o de respaldo" name="code" max={32} /> : register ? <>
          <Field label="Nombre completo" name="name" /><Field label="Correo electrónico" name="email" type="email" max={150} />
          <Field label="Identificación" name="document" required={false} max={11} /><Field label="Teléfono" name="phone" type="tel" max={32} required={false} />
          <Field label="Dirección" name="address" max={250} required={false} /><Field label="Contraseña" name="new-password" type="password" max={128} />
        </> : <><Field label="Correo o usuario" name="username" max={150} /><Field label="Contraseña" name="password" type="password" max={1024} /></>}
        <button className="portal-primary" disabled={busy || !session}>{session?.mfa_required ? 'Verificar' : register ? 'Registrarme' : 'Entrar'}</button>
        {session?.mfa_required ? <button type="button" disabled={busy} onClick={() => void run(async () => setSession(await api('mfa/cancel/', csrf, {})))}>Volver</button> :
          <button type="button" onClick={() => { setRegister(!register); setError(''); setNotice('') }}>{register ? 'Ya tengo cuenta' : 'Crear cuenta'}</button>}
        {!register && !session?.mfa_required && <p>Si olvidaste tu contraseña, solicita un enlace a Administración.</p>}
      </form>}
      {alerts()}
    </section>
  </main>

  function list(title: string, headings: string[], children: ReactNode) {
    return <div className="portal-table-wrap"><table><caption>{title}</caption><thead><tr>{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
  }

  const clients = data?.clients ?? []
  const employees = data?.employees ?? []
  const client = clients.find((entry) => entry.id === editing)
  const employee = employees.find((entry) => entry.id === editing)
  const service = data?.services.find((entry) => entry.id === editing)
  const report = data?.report
  const directory = { Clientes: 'clients', Empleados: 'employees', Servicios: 'services' } as const

  return <div className="service-portal">
    <header className="portal-bar"><strong>NovaERP Servicios</strong><div>{user.name} <button type="button" disabled={busy}
      onClick={() => void run(async () => { setSession(await api('logout/', csrf, {})); setData(undefined); setRecoveryUrl(''); setNotice(''); setEditing(undefined); setHistory(undefined); setSearch(''); setStatusFilter(''); setPage('Solicitudes') })}>Salir</button></div></header>
    {data && <nav aria-label="Secciones">{(admin ? ['Solicitudes', 'Clientes', 'Empleados', 'Servicios', 'Reportes'] as const : ['Solicitudes'] as const)
      .map((tab) => <button type="button" aria-current={page === tab ? 'page' : undefined} key={tab} onClick={() => {
        setPage(tab); setEditing(undefined); setRecoveryUrl(''); setError(''); setNotice(''); setSearch('')
      }}>{tab}</button>)}</nav>}
    <main className="portal-main">
      <h1>{page}</h1>{alerts()}
      {!data && !error && <p role="status">Cargando información…</p>}
      {data && page === 'Solicitudes' && <>
        {data.role !== 'employee' && <form className="portal-card portal-fields" onSubmit={(event) => submit(event, (values) => save('requests/', {
          ...values, client_id: Number(values.client_id), service_id: Number(values.service_id),
        }, 'Solicitud registrada.'))}>
          <h2>Nueva solicitud</h2>
          {admin && <label>Cliente<select name="client_id" required defaultValue=""><option value="" disabled>Selecciona un cliente</option>
            {clients.filter((entry) => entry.active).map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}</select></label>}
          <label>Servicio<select name="service_id" required defaultValue=""><option value="" disabled>Selecciona un servicio</option>
            {data.services.map((entry) => <option value={entry.id} key={entry.id}>{entry.name} · {currency.format(Number(entry.price))}</option>)}</select></label>
          <label>Prioridad<select name="priority" defaultValue="normal"><Options labels={priorities} /></select></label>
          <label className="portal-wide">Descripción<textarea name="description" required maxLength={2000} /></label>
          <button className="portal-primary" disabled={busy}>Registrar solicitud</button>
        </form>}
        <label className="portal-filter">Estado<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="">Todos</option><Options labels={statuses} /></select></label>
        {data.requests.filter((row) => !statusFilter || row.status === statusFilter).length === 0 && <p>No hay solicitudes para este filtro.</p>}
        <div className="portal-requests">{data.requests.filter((row) => !statusFilter || row.status === statusFilter).map((row) =>
          <article className="portal-card" key={row.id}>
            <header><h2>{row.service_name}</h2><span className="portal-status">{statuses[row.status]}</span></header>
            <p className="portal-meta">#{row.id} · {row.client_name} · {date(row.created_at)} · Prioridad {priorities[row.priority].toLowerCase()}</p>
            <p>{row.description}</p><p className="portal-meta">Responsable: {row.employee_name || 'Sin asignar'}</p>
            {data.role !== 'client' && <form className="portal-fields" key={row.status + ':' + row.employee_id} onSubmit={(event) => submit(event, (values) =>
              save(`requests/${row.id}/`, { status: values.status, employee_id: values.employee_id ? Number(values.employee_id) : null }, 'Solicitud actualizada.'))}>
              <label>Estado<select name="status" defaultValue={row.status}><Options labels={statuses} /></select></label>
              {admin && <label>Responsable<select name="employee_id" defaultValue={row.employee_id ?? ''}><option value="">Sin asignar</option>
                {employees.filter((entry) => entry.available || entry.id === row.employee_id).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>}
              <button className="portal-primary" disabled={busy}>Guardar cambios</button>
            </form>}
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              if (history?.id === row.id) { setHistory(undefined); return }
              const result = await api<{ history: History[] }>(prefix + `requests/${row.id}/`)
              setHistory({ id: row.id, rows: result.history })
            })}>{history?.id === row.id ? 'Ocultar historial' : 'Ver historial'}</button>
            {history?.id === row.id && <ol>{history.rows.map((entry, index) =>
              <li key={index}>{date(entry.created_at)} · {entry.previous ? statuses[entry.previous] + ' → ' : ''}{statuses[entry.current]} · {entry.actor_name || 'Administración'}</li>)}</ol>}
          </article>)}</div>
      </>}
      {admin && (page === 'Clientes' || page === 'Empleados' || page === 'Servicios') && <>
        <form className="portal-card portal-fields" key={page + ':' + editing} onSubmit={(event) => submit(event, (values) => {
          const active = values.active === 'on'
          if (client?.active && !active && !window.confirm('¿Desactivar este cliente?')) return Promise.resolve()
          return save(`directory/${directory[page]}/`, { ...values, id: editing, active, available: values.available === 'on',
            password: values['new-password'] }, 'Registro guardado.')
        })}>
          <h2>{editing ? 'Editar registro' : 'Nuevo registro'}</h2>
          <Field label="Nombre" name="name" value={client?.name ?? employee?.name ?? service?.name} />
          {page !== 'Servicios' && <Field label="Correo electrónico" name="email" type="email" max={150} value={client?.email ?? employee?.email} />}
          {page === 'Clientes' && <>
            <Field label="Identificación" name="document" value={client?.document ?? ''} max={11} required={false} />
            <Field label="Teléfono" name="phone" value={client?.phone} max={32} required={false} />
            <Field label="Dirección" name="address" value={client?.address} max={250} required={false} />
            {client && <label className="portal-check"><input name="active" type="checkbox" defaultChecked={client.active} /> Cliente activo</label>}
          </>}
          {page === 'Empleados' && <>
            <Field label="Especialidad" name="specialty" value={employee?.specialty} />
            {!employee && <Field label="Contraseña inicial" name="new-password" type="password" max={128} />}
            <label className="portal-check"><input name="available" type="checkbox" defaultChecked={employee?.available ?? true} /> Disponible para asignaciones</label>
          </>}
          {page === 'Servicios' && <>
            <label>Precio (RD$)<input name="price" type="number" min="0" max="9999999999.99" step="0.01" defaultValue={service?.price} required /></label>
            <label className="portal-wide">Descripción<textarea name="description" defaultValue={service?.description} maxLength={2000} /></label>
          </>}
          <button className="portal-primary" disabled={busy}>Guardar</button>
          {editing && <button type="button" onClick={() => setEditing(undefined)}>Cancelar edición</button>}
        </form>
        {page === 'Clientes' && <>
          <label className="portal-filter">Buscar clientes<input type="search" placeholder="Nombre, identificación o teléfono" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          {list('Directorio de clientes', ['Nombre', 'Identificación', 'Teléfono', 'Estado', 'Acciones'], clients
            .filter((entry) => [entry.name, entry.document, entry.phone].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase())))
            .map((entry) => <tr key={entry.id}><td>{entry.name}</td><td>{entry.document || '—'}</td><td>{entry.phone || '—'}</td><td>{entry.active ? 'Activo' : 'Inactivo'}</td>
              <td><button type="button" onClick={() => setEditing(entry.id)}>Editar</button>{entry.user_id !== null &&
                <button type="button" disabled={busy} onClick={() => void run(() => issueRecovery(entry.user_id!))}>Recuperación</button>}</td></tr>))}
        </>}
        {page === 'Empleados' && list('Directorio de empleados', ['Nombre', 'Especialidad', 'Disponibilidad', 'Asignaciones', 'Acciones'],
          employees.map((entry) => <tr key={entry.id}><td>{entry.name}</td><td>{entry.specialty}</td><td>{entry.available ? 'Disponible' : 'No disponible'}</td>
            <td>{data.requests.filter((row) => row.employee_id === entry.id).map((row) => `#${row.id} ${row.service_name}`).join(', ') || '—'}</td>
            <td><button type="button" onClick={() => setEditing(entry.id)}>Editar</button>
              <button type="button" disabled={busy} onClick={() => void run(() => issueRecovery(entry.user_id))}>Recuperación</button></td></tr>))}
        {page === 'Servicios' && list('Catálogo de servicios', ['Servicio', 'Descripción', 'Precio', 'Acciones'],
          data.services.map((entry) => <tr key={entry.id}><td>{entry.name}</td><td>{entry.description || '—'}</td><td>{currency.format(Number(entry.price))}</td>
            <td><button type="button" onClick={() => setEditing(entry.id)}>Editar</button></td></tr>))}
      </>}
      {report && page === 'Reportes' && <>
        <dl className="portal-kpis">{[['Clientes registrados', report.clients], ['Total de solicitudes', report.total],
          ['Pendientes', report.statuses.pending ?? 0], ['Finalizadas', report.statuses.done ?? 0]].map(([label, amount]) =>
          <div className="portal-card" key={label}><dt>{label}</dt><dd>{amount}</dd></div>)}</dl>
        <section className="portal-card"><h2>Solicitudes por estado</h2>
          {Object.entries(statuses).map(([key, label]) => <label className="portal-chart" key={key}>
            <span>{label} · {report.statuses[key as keyof typeof statuses] ?? 0}</span>
            <meter min={0} max={Math.max(report.total, 1)} value={report.statuses[key as keyof typeof statuses] ?? 0} /></label>)}</section>
        {list('Servicios más solicitados', ['Servicio', 'Solicitudes'], report.services.map((entry) => <tr key={entry.name}><td>{entry.name}</td><td>{entry.total}</td></tr>))}
        {list('Rendimiento por empleado', ['Empleado', 'Asignadas', 'Finalizadas'], report.employees.map((entry, index) =>
          <tr key={index}><td>{entry.name}</td><td>{entry.total}</td><td>{entry.completed}</td></tr>))}
      </>}
    </main>
  </div>
}

