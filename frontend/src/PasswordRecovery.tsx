import { useToast } from './toast-context'
import { useState, type FormEvent } from 'react'
import { api, message } from './api'
import { AccessLayout, type AccessAppearance } from './AccessLayout'

export type RecoveryLink = { userId: string; token: string }

export function PasswordRecoveryForm({ recovery, csrf, sessionError, onReturn, appearance }: {
  recovery: RecoveryLink; csrf?: string; sessionError: string; onReturn: () => void; appearance: AccessAppearance
}) {
  const { notify } = useToast()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [complete, setComplete] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !csrf) return
    const values = new FormData(event.currentTarget)
    const password = values.get('password')
    if (password !== values.get('confirmation')) { setError('Las contraseñas no coinciden.'); return }
    setBusy(true)
    setError('')
    try {
      await api(`password/recovery/${recovery.userId}/`, csrf, { token: recovery.token, password })
      setComplete(true)
      notify('Contraseña actualizada.')
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    }
    finally { setBusy(false) }
  }

  return <AccessLayout {...appearance}>
    {complete ? <section className="access-form">
      <header><h1>Contraseña actualizada</h1><p role="status">Ya puedes iniciar sesión con tu nueva contraseña.</p></header>
      <button className="primary" type="button" onClick={onReturn}>Ir al inicio de sesión</button>
    </section> : <form className="access-form" onSubmit={(event) => void submit(event)} aria-busy={busy}>
      <header><h1>Restablecer contraseña</h1></header>
      <label>Nueva contraseña<input name="password" type="password" minLength={8} maxLength={1024} required autoComplete="new-password" /></label>
      <label>Confirmar contraseña<input name="confirmation" type="password" minLength={8} maxLength={1024} required autoComplete="new-password" /></label>
      {(error || sessionError) && <p className="alert" role="alert">{error || sessionError}</p>}
      <button className="primary" disabled={busy || !csrf}>{busy ? 'Guardando…' : 'Guardar contraseña'}</button>
      <button type="button" disabled={busy} onClick={onReturn}>Volver al inicio</button>
    </form>}
  </AccessLayout>
}
