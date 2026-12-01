import { ArrowRight, ChevronLeft, ChevronRight, ClipboardList, KeyRound, Pencil, Search, UserCheck, UsersRound, UserX } from 'lucide-react'
import { useState } from 'react'

export type DirectoryEntry = {
  id: number
  name: string
  email: string
  detail: string
  extra?: string
  active: boolean
  userId: number | null
}

type Work = { owner: number | null; completed: boolean }
type Filter = 'all' | 'active' | 'inactive'
const pageSize = 8

function searchable(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-DO')
}

export function ServiceDirectory({ kind, entries, requests, busy, onEdit, onRecovery, onRequests, onCreateRequest }: {
  kind: 'client' | 'employee'
  entries: DirectoryEntry[]
  requests: Work[]
  busy: boolean
  onEdit: (id: number) => void
  onRecovery: (id: number) => void
  onRequests: (entry: DirectoryEntry) => void
  onCreateRequest?: (entry: DirectoryEntry) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState('name')
  const [page, setPage] = useState(1)
  const isClient = kind === 'client'
  const activeCount = entries.filter((entry) => entry.active).length
  const workByOwner = new Map<number, { open: number; total: number }>()
  for (const { owner, completed } of requests) {
    if (owner === null) continue
    const counts = workByOwner.get(owner) ?? { open: 0, total: 0 }
    counts.total += 1
    if (!completed) counts.open += 1
    workByOwner.set(owner, counts)
  }
  const search = searchable(query.trim())
  const matching = entries.filter((entry) =>
    (filter === 'all' || entry.active === (filter === 'active')) &&
    searchable([entry.name, entry.email, entry.detail, entry.extra].join(' ')).includes(search),
  ).sort((a, b) => (sort === 'work' ? (workByOwner.get(b.id)?.open ?? 0) - (workByOwner.get(a.id)?.open ?? 0) : 0) ||
    a.name.localeCompare(b.name, 'es-DO'))
  const pages = Math.max(1, Math.ceil(matching.length / pageSize))
  const current = Math.min(page, pages)
  const start = (current - 1) * pageSize
  const visible = matching.slice(start, start + pageSize)
  const singular = isClient ? 'cliente' : 'empleado'
  const plural = isClient ? 'clientes' : 'empleados'
  const summaries = [
    { key: 'all', label: isClient ? 'Todos los clientes' : 'Todo el equipo', count: entries.length, icon: UsersRound },
    { key: 'active', label: isClient ? 'Activos' : 'Disponibles', count: activeCount, icon: UserCheck },
    { key: 'inactive', label: isClient ? 'Inactivos' : 'No disponibles', count: entries.length - activeCount, icon: UserX },
  ] as const

  return <div className="service-directory">
    <div className="directory-summary" role="group" aria-label={'Filtrar ' + plural + ' por estado'}>
      {summaries.map(({ key, label, count, icon: Icon }) => <button key={key} type="button" aria-pressed={filter === key}
        onClick={() => { setFilter(key); setPage(1) }}>
        <span className="directory-summary-icon"><Icon size={19} aria-hidden="true" /></span>
        <span><span>{label}</span><strong>{count}</strong></span>
      </button>)}
    </div>
    <section className="panel directory-panel" aria-label={'Directorio de ' + plural}>
      <div className="directory-toolbar">
        <label>Buscar {plural}
          <span className="directory-search"><Search size={17} aria-hidden="true" />
            <input type="search" placeholder={isClient ? 'Nombre, correo, identificación o teléfono' : 'Nombre, correo o especialidad'}
              value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} />
          </span>
        </label>
        <label>Ordenar por<select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1) }}>
          <option value="name">Nombre (A–Z)</option>
          <option value="work">Más solicitudes abiertas</option>
        </select></label>
      </div>
      {visible.length > 0 ? <ul className="directory-rows" aria-label={plural}>
        {visible.map((entry) => {
          const counts = workByOwner.get(entry.id)
          const initials = entry.name.replace(/^\[Demo\]\s*/i, '').trim().split(/\s+/).slice(0, 2)
            .map((part) => Array.from(part)[0]).join('').toLocaleUpperCase('es-DO')
          return <li key={entry.id} className="directory-row">
            <div className="directory-person">
              <span className="directory-avatar" aria-hidden="true">{initials || '?'}</span>
              <div><strong>{entry.name}</strong>{entry.email && <span>{entry.email}</span>}
                {(entry.detail || entry.extra) && <span className="directory-detail">{[entry.detail, entry.extra].filter(Boolean).join(" · ")}</span>}
              </div>
            </div>
            <span className="directory-state" data-active={entry.active}>
              {isClient ? (entry.active ? 'Activo' : 'Inactivo') : (entry.active ? 'Disponible' : 'No disponible')}
            </span>
            <button className="directory-work" type="button" onClick={() => onRequests(entry)} disabled={busy}
              aria-label={'Ver solicitudes de ' + entry.name}>
              <ClipboardList size={16} aria-hidden="true" />
              <span><strong>{counts?.open ?? 0} {counts?.open === 1 ? 'abierta' : 'abiertas'}</strong><small>{counts?.total ?? 0} en total</small></span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
            <div className="directory-actions">
              {entry.active && onCreateRequest && <button type="button" className="directory-new-request"
                aria-haspopup="dialog" disabled={busy} onClick={() => onCreateRequest(entry)}>Nueva solicitud</button>}
              <button type="button" aria-haspopup="dialog" aria-label={'Editar ' + entry.name}
                disabled={busy} onClick={() => onEdit(entry.id)}><Pencil size={15} aria-hidden="true" />Editar</button>
              {entry.userId !== null && <button type="button" aria-label={'Recuperar acceso de ' + entry.name}
                disabled={busy} onClick={() => { if (entry.userId !== null) onRecovery(entry.userId) }}>
                <KeyRound size={15} aria-hidden="true" /><span>Recuperar acceso</span>
              </button>}
            </div>
          </li>
        })}
      </ul> : <div className="directory-empty">
        <Search size={23} aria-hidden="true" />
        <strong>{entries.length ? 'No encontramos coincidencias' : 'Aún no hay ' + plural}</strong>
        {entries.length > 0 && <button type="button" onClick={() => { setQuery(''); setFilter('all'); setPage(1) }}>Limpiar filtros</button>}
      </div>}
      <footer className="directory-footer">
        <span role="status">{matching.length ? (start + 1) + '–' + (start + visible.length) + ' de ' : ''}
          {matching.length} {matching.length === 1 ? singular : plural}</span>
        {pages > 1 && <nav aria-label={'Paginación de ' + plural}>
          <button type="button" aria-label="Página anterior" disabled={current <= 1}
            onClick={() => setPage(current - 1)}><ChevronLeft size={18} aria-hidden="true" /></button>
          <span>{current} de {pages}</span>
          <button type="button" aria-label="Página siguiente" disabled={current >= pages}
            onClick={() => setPage(current + 1)}><ChevronRight size={18} aria-hidden="true" /></button>
        </nav>}
      </footer>
    </section>
  </div>
}
