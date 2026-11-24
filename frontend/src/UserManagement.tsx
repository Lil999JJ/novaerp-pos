import { useToast } from './toast-context'
import { FloatingFilters, FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, message } from './api'

const path = 'admin/users/'
type Account = { id: number; username: string; name: string; active: boolean; roles: string[] }
type Directory = { users: Account[]; roles: string[]; has_next: boolean }
type AccessAction = 'activate' | 'deactivate' | 'revoke' | 'recovery'
const accessLabels = {
  activate: ['Reactivar cuenta', 'La cuenta podrá iniciar sesión de nuevo.', 'Cuenta reactivada.'],
  deactivate: ['Desactivar cuenta', 'Se cerrarán sus sesiones y se bloqueará el acceso. Si hay un turno abierto, quedará pendiente.', 'Cuenta desactivada.'],
  revoke: ['Cerrar sesiones', 'La cuenta tendrá que iniciar sesión de nuevo en todos sus dispositivos.', 'Sesiones cerradas.'],
  recovery: ['Generar enlace', 'Verifica la identidad de la persona y entrégale el enlace directamente. Vence en 30 minutos.', 'Enlace generado.'],
}
const localTime = new Intl.DateTimeFormat('es-DO', { timeStyle: 'short', timeZone: 'America/Santo_Domingo' })

export function UserManagement({ csrf }: { csrf: string }) {
  const [directory, setDirectory] = useState<Directory>()
  const [request, setRequest] = useState({ q: '', page: 1 })
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<Account | 'new'>()
  const [access, setAccess] = useState<{ account: Account; action: AccessAction }>()
  const [recovery, setRecovery] = useState<{ url: string; expiresAt: string }>()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [listError, setListError] = useState('')
  const [formError, setFormError] = useState('')
  const { notify } = useToast()
  const editorHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { if (editor || access || recovery) editorHeading.current?.focus() }, [editor, access, recovery])

  useEffect(() => {
    let current = true
    const params = new URLSearchParams({ q: request.q, page: String(request.page) })
    void api<Directory>(path + '?' + params).then((data) => {
      if (current) setDirectory(data)
    }).catch((failure) => {
      if (current) setListError(message(failure))
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [request])

  function load(next: typeof request) {
    setLoading(true)
    setListError('')
    setRequest(next)
  }

  function openEditor(next?: Account | 'new') {
    setFormError('')
    setEditor(next)
    setAccess(undefined)
    setRecovery(undefined)
  }

  function confirmAccess(account: Account, action: AccessAction) {
    openEditor()
    setAccess({ account, action })
  }

  async function saveAccess() {
    if (!access || saving) return
    setSaving(true)
    setFormError('')
    try {
      if (access.action === 'recovery') {
        const data = await api<{ fragment: string; expires_at: string }>(path + access.account.id + '/recovery/', csrf, {})
        const url = new URL(window.location.pathname, window.location.origin)
        url.hash = data.fragment
        setRecovery({ url: url.toString(), expiresAt: data.expires_at })
      } else {
        await api(path + access.account.id + '/access/', csrf, { action: access.action })
        load({ ...request })
      }
      notify(accessLabels[access.action][2])
      setAccess(undefined)
    } catch (failure) {
      const detail = message(failure)
      setFormError(detail)
      notify(detail, 'error')
    }
    finally { setSaving(false) }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || saving) return
    const form = new FormData(event.currentTarget)
    const roles = form.getAll('roles')
    if (!roles.length) { setFormError('Selecciona al menos un rol.'); return }
    if (editor === 'new' && form.get('password') !== form.get('confirm')) {
      setFormError('Las contraseñas no coinciden.'); return
    }

    setSaving(true)
    setFormError('')
    try {
      if (editor === 'new') {
        const { user } = await api<{ user: Account }>(path, csrf, {
          roles, username: form.get('username'), first_name: form.get('first_name'),
          last_name: form.get('last_name'), password: form.get('password'),
        })
        notify('Usuario creado.')
        setSearch(user.username)
        load({ q: user.username, page: 1 })
      } else {
        await api(path + editor.id + '/roles/', csrf, { roles })
        notify('Roles actualizados.')
        load({ ...request })
      }
      setEditor(undefined)
    } catch (failure) {
      const detail = message(failure)
      setFormError(detail)
      notify(detail, 'error')
    }
    finally { setSaving(false) }
  }

  return <>
    {recovery && <FloatingForm title="Enlace de recuperación" headingRef={editorHeading} onClose={() => openEditor()}>
      <p>Vence a las {localTime.format(new Date(recovery.expiresAt))}, hora de Santo Domingo.</p>
      <label>Enlace<input value={recovery.url} readOnly onFocus={(event) => event.target.select()} /></label>
      <div className="document-actions">
        {navigator.clipboard && <button type="button" onClick={() => {
          void navigator.clipboard.writeText(recovery.url).then(() => notify('Enlace copiado.'))
            .catch(() => notify('Selecciona el enlace para copiarlo.', 'info'))
        }}>Copiar enlace</button>}
        <button type="button" onClick={() => openEditor()}>Cerrar</button>
      </div>
    </FloatingForm>}
    {access && <FloatingForm title={accessLabels[access.action][0] + ' de ' + access.account.username}
      busy={saving} headingRef={editorHeading} onClose={() => openEditor()}>
      <p>{accessLabels[access.action][1]}</p>
      {formError && <p className="alert" role="alert">{formError}</p>}
      <div className="document-actions">
        <button className="primary" type="button" disabled={saving} onClick={() => void saveAccess()}>
          {accessLabels[access.action][0]}
        </button>
        <button type="button" disabled={saving} onClick={() => openEditor()}>Cancelar</button>
      </div>
    </FloatingForm>}
    {editor && <FloatingForm title={editor === 'new' ? 'Crear usuario operativo' : `Editar roles de ${editor.username}`} headingRef={editorHeading} busy={saving} onClose={() => openEditor()}>
      <form key={editor === 'new' ? 'new' : editor.id} className="panel product-form" onSubmit={(event) => void save(event)}>
        {editor === 'new' && <div className="form-grid">
          <label>Usuario<input name="username" maxLength={150} required autoComplete="off" /></label>
          <label>Nombre<input name="first_name" maxLength={150} /></label>
          <label>Apellido<input name="last_name" maxLength={150} /></label>
          <label>Contraseña inicial<input name="password" type="password" minLength={8} maxLength={1024} required autoComplete="new-password" /></label>
          <label>Confirmar contraseña<input name="confirm" type="password" maxLength={1024} required autoComplete="new-password" /></label>
        </div>}
        <fieldset disabled={saving}>
          <legend>Roles de NovaERP</legend>
          {editor !== 'new' && <p>Si cambias los roles, el usuario tendrá que volver a iniciar sesión.</p>}
          <div className="user-role-options">{directory?.roles.map((role) => <label key={role}>
            <input className="check-input" type="checkbox" name="roles" value={role}
              defaultChecked={editor !== 'new' && editor.roles.includes(role)} />{role}
          </label>)}</div>
        </fieldset>
        {formError && <p className="alert" role="alert">{formError}</p>}
        <div className="document-actions">
          <button className="primary" disabled={saving}>{editor === 'new' ? 'Crear usuario' : 'Guardar roles'}</button>
          <button type="button" disabled={saving} onClick={() => openEditor()}>Cancelar</button>
        </div>
      </form>
    </FloatingForm>}
    <section className="panel" aria-busy={loading}>
      <header className="section-actions">
        <h2>Usuarios operativos</h2>
        <button type="button" className="primary" disabled={saving || loading || !directory?.roles.length}
          onClick={() => openEditor('new')}>Nuevo usuario</button>
      </header>
      <FloatingFilters>
        <form className="finance-filters" onSubmit={(event) => {
          event.preventDefault(); load({ q: search.trim(), page: 1 })
        }}>
          <label>Usuario o nombre<input type="search" maxLength={150} value={search}
            onChange={(event) => setSearch(event.target.value)} /></label>
          <button type="submit" disabled={saving}>Buscar</button>
          <button type="button" disabled={saving} onClick={() => { setSearch(''); load({ q: '', page: 1 }) }}>Limpiar</button>
        </form>
      </FloatingFilters>
      {loading ? <p className="empty" role="status">Cargando usuarios…</p>
        : listError ? <><p className="alert" role="alert">{listError}</p>
          <button type="button" onClick={() => load({ ...request })}>Reintentar</button></>
        : directory && <>
          {!directory.roles.length && <p className="alert" role="alert">Los perfiles aún no están configurados en el servidor.</p>}
          {directory.users.length ? <div className="table-wrap"><table>
            <thead><tr><th>Usuario</th><th>Nombre</th><th>Roles</th><th>Estado</th><th aria-label="Acciones" /></tr></thead>
            <tbody>{directory.users.map((account) => <tr key={account.id}>
              <td>{account.username}</td><td>{account.name || '—'}</td><td>{account.roles.join(', ') || '—'}</td>
              <td>{account.active ? 'Activo' : 'Inactivo'}</td>
              <td><div className="document-actions">
                <button type="button" aria-label={'Editar roles de ' + account.username} disabled={saving || !directory.roles.length}
                  onClick={() => openEditor(account)}>Editar roles</button>
                {account.active && <button type="button" disabled={saving} aria-label={'Cerrar sesiones de ' + account.username}
                  onClick={() => confirmAccess(account, 'revoke')}>Cerrar sesiones</button>}
                {account.active && <button type="button" disabled={saving} aria-label={'Recuperar contraseña de ' + account.username}
                  onClick={() => confirmAccess(account, 'recovery')}>Recuperar contraseña</button>}
                <button type="button" disabled={saving} aria-label={(account.active ? 'Desactivar ' : 'Reactivar ') + account.username}
                  onClick={() => confirmAccess(account, account.active ? 'deactivate' : 'activate')}>
                  {account.active ? 'Desactivar' : 'Reactivar'}
                </button>
              </div></td>
            </tr>)}</tbody>
          </table></div> : <p className="empty">No hay usuarios operativos para esta búsqueda.</p>}
          {(request.page > 1 || directory.has_next) && <nav className="document-actions" aria-label="Páginas de usuarios">
            <button type="button" disabled={saving || request.page === 1}
              onClick={() => load({ ...request, page: request.page - 1 })}>Anterior</button>
            <span>Página {request.page}</span>
            <button type="button" disabled={saving || !directory.has_next}
              onClick={() => load({ ...request, page: request.page + 1 })}>Siguiente</button>
          </nav>}
        </>}
    </section>
  </>
}
