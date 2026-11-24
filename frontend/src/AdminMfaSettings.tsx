import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useState, type FormEvent } from 'react'
import { api, message } from './api'

export function AdminMfaSettings({ csrf, enabled, onEnabled }: {
  csrf: string; enabled: boolean; onEnabled: () => void
}) {
  const { notify } = useToast()
  const [pending, setPending] = useState<{ secret: string; username: string }>()
  const [backupCodes, setBackupCodes] = useState<string[]>()
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      if (!pending) {
        setPending(await api('mfa/setup/', csrf, { password: form.get('password') }))
        notify('Configuración del autenticador preparada.', 'info')
      } else {
        const result = await api<{ backup_codes: string[] }>('mfa/enable/', csrf, { code: form.get('code') })
        setPending(undefined)
        setBackupCodes(result.backup_codes)
        notify('Verificación en dos pasos activada.')
      }
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    }
    finally { setBusy(false) }
  }

  return <section className="panel product-form">
    <h2>Verificación en dos pasos</h2>
    {enabled && !open && <p>Activa para esta cuenta. En el próximo inicio de sesión se pedirá tu código.</p>}
    {!enabled && !open && <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Configurar verificación</button>}
    {open && <FloatingForm title="Verificación en dos pasos" busy={busy || Boolean(backupCodes)} error={error}
      onClose={() => { setOpen(false); setPending(undefined); setError('') }}>
    {backupCodes ? <>
      <p role="status">Verificación activada. Guarda estos códigos de respaldo en un lugar seguro. Cada código funciona una vez.</p>
      <ul>{backupCodes.map((code) => <li key={code}><code>{code}</code></li>)}</ul>
      <button className="primary" type="button" onClick={() => {
        setBackupCodes(undefined)
        setOpen(false)
        onEnabled()
      }}>Ya guardé los códigos</button>
    </> : <form className="finance-filters" key={pending ? 'code' : 'password'} onSubmit={(event) => void submit(event)}>
        {pending ? <>
          <p>Agrega una cuenta basada en tiempo en tu app autenticadora con el nombre NovaERP ({pending.username}) y esta clave.</p>
          <label>Clave del autenticador<input value={pending.secret} readOnly onFocus={(event) => event.target.select()} /></label>
          <label>Código de seis dígitos<input name="code" required type="text" inputMode="numeric" pattern="[0-9]{6}"
            maxLength={6} autoComplete="one-time-code" /></label>
        </> : <label>Contraseña actual<input name="password" type="password" required maxLength={1024} autoComplete="current-password" /></label>}
        <button className="primary" disabled={busy}>{pending ? 'Activar verificación' : 'Configurar autenticador'}</button>
        {pending && <button type="button" disabled={busy} onClick={() => { setPending(undefined); setError('') }}>Volver</button>}
      </form>}
    </FloatingForm>}
  </section>
}
