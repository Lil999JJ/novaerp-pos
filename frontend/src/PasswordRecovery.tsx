import { useToast } from './toast-context'
import { useState, type FormEvent } from 'react'
import { api, message } from './api'

export type RecoveryLink = { userId: string; token: string }

export function PasswordRecoveryForm({ recovery, csrf, sessionError, onReturn }: {
  recovery: RecoveryLink; csrf?: string; sessionError: string; onReturn: () => void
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

  return <main className="login">
    <div className="login-brand"><span className="brand-mark">N</span> NovaERP</div>
    {complete ? <section className="login-form">
      <h1>Contraseña actualizada</h1>
      <p role="status">Ya puedes iniciar sesión con tu nueva contraseña.</p>
      <button className="primary" type="button" onClick={onReturn}>Ir al inicio de sesión</button>
    </section> : <form className="login-form" onSubmit={(event) => void submit(event)}>
      <h1>Restablecer contraseña</h1>
      <label>Nueva contraseña<input name="password" type="password" minLength={8} maxLength={1024} required autoComplete="new-password" /></label>
      <label>Confirmar contraseña<input name="confirmation" type="password" minLength={8} maxLength={1024} required autoComplete="new-password" /></label>
      {(error || sessionError) && <p className="alert" role="alert">{error || sessionError}</p>}
      <button className="primary" disabled={busy || !csrf}>Guardar contraseña</button>
      <button type="button" disabled={busy} onClick={onReturn}>Volver al inicio</button>
    </form>}
  </main>
}
