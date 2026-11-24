import { FloatingFilters } from './FloatingForm'
import { useEffect, useState, type FormEvent } from 'react'
import { api, message } from './api'

const emptyFilters = { actor: '', action: '', start: '', end: '' }
const dateTime = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})

type AuditEntry = {
  id: number; occurred_at: string; action: string; actor_username: string
  subject_id: number; subject_label: string; detail: string
}
type AuditPage = { events: AuditEntry[]; has_next: boolean; actions: Record<string, string> }

export function AuditLog() {
  const [filters, setFilters] = useState(emptyFilters)
  const [query, setQuery] = useState({ ...emptyFilters, page: 1 })
  const [result, setResult] = useState<AuditPage>()
  const [actions, setActions] = useState<Record<string, string>>({})
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const params = new URLSearchParams({ ...query, page: String(query.page) })
    void api<AuditPage>('audit/?' + params).then((data) => {
      if (active) {
        setResult(data)
        setActions(data.actions)
      }
    }).catch((failure) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [query])

  function load(next: typeof query) {
    setError('')
    setResult(undefined)
    setQuery(next)
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    load({ ...filters, actor: filters.actor.trim(), page: 1 })
  }

  return <>
    <FloatingFilters>
      <form className="panel finance-filters" onSubmit={search}>
        <label>Usuario<input type="search" maxLength={150} value={filters.actor}
          onChange={(event) => setFilters({ ...filters, actor: event.target.value })} /></label>
        <label>Acción<select value={filters.action} onChange={(event) => setFilters({ ...filters, action: event.target.value })}>
          <option value="">Todas</option>
          {Object.entries(actions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Desde<input type="date" value={filters.start} max={filters.end || undefined}
          onChange={(event) => setFilters({ ...filters, start: event.target.value })} /></label>
        <label>Hasta<input type="date" value={filters.end} min={filters.start || undefined}
          onChange={(event) => setFilters({ ...filters, end: event.target.value })} /></label>
        <button type="submit" className="primary">Buscar</button>
        <button type="button" onClick={() => { setFilters(emptyFilters); load({ ...emptyFilters, page: 1 }) }}>Limpiar</button>
      </form>
    </FloatingFilters>
    <section className="panel" aria-busy={!result && !error}>
      <h2>Cambios registrados</h2>
      {error ? <><p className="alert" role="alert">{error}</p>
        <button type="button" onClick={() => load({ ...query })}>Reintentar</button></>
        : !result ? <p className="empty" role="status">Cargando bitácora…</p>
        : result.events.length ? <div className="table-wrap"><table>
          <thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Acción</th><th>Registro</th><th>Detalle</th></tr></thead>
          <tbody>{result.events.map((entry) => <tr key={entry.id}>
            <td>{dateTime.format(new Date(entry.occurred_at))}</td><td>{entry.actor_username || 'Consola del servidor'}</td>
            <td>{actions[entry.action]}</td><td>{entry.subject_label}</td><td>{entry.detail || '—'}</td>
          </tr>)}</tbody>
        </table></div> : <p className="empty">No hay cambios para los filtros seleccionados.</p>}
      {(query.page > 1 || result?.has_next) && <nav className="document-actions" aria-label="Páginas de la bitácora">
        <button type="button" disabled={!result || query.page === 1}
          onClick={() => load({ ...query, page: query.page - 1 })}>Anterior</button>
        <span>Página {query.page}</span>
        <button type="button" disabled={!result?.has_next}
          onClick={() => load({ ...query, page: query.page + 1 })}>Siguiente</button>
      </nav>}
    </section>
  </>
}
