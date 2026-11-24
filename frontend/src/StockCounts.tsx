import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'

const statuses = {
  pending: 'Pendiente', matched: 'Sin diferencia', applied: 'Aplicado',
  rejected: 'Rechazado', stale: 'Desactualizado',
}
const date = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})

type Count = {
  id: number; expected_stock: number; counted_stock: number; reason: string
  status: keyof typeof statuses; recorded_by: string; reviewer: string | null
  created_at: string; reviewed_at: string | null
}
export type StockSnapshot = { stock: number; last_movement_id: number | null }

export function StockCounts({ productId, csrf, snapshot, canRecord, canReview, onStockChange }: {
  productId: number; csrf?: string; snapshot?: StockSnapshot; canRecord: boolean; canReview: boolean
  onStockChange: () => Promise<void>
}) {
  const [counts, setCounts] = useState<Count[]>()
  const [recording, setRecording] = useState(false)
  const [counted, setCounted] = useState('')
  const [reason, setReason] = useState('')
  const [countSnapshot, setCountSnapshot] = useState<StockSnapshot>()
  const [review, setReview] = useState<Count>()
  const [busy, setBusy] = useState(false)
  const { notify } = useToast()
  const [error, setError] = useState('')
  const reference = useRef<string | undefined>(undefined)
  const path = 'products/' + productId + '/counts/'

  useEffect(() => {
    let active = true
    void api<{ counts: Count[] }>(path).then((data) => { if (active) setCounts(data.counts) })
      .catch((failure) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [path])

  async function refresh() {
    setCounts((await api<{ counts: Count[] }>(path)).counts)
    await onStockChange()
  }

  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!countSnapshot) return
    setBusy(true)
    setError('')
    const operation = reference.current ?? crypto.randomUUID()
    reference.current = operation
    void api(path, csrf, {
      reference: operation, expected_stock: countSnapshot.stock,
      expected_movement_id: countSnapshot.last_movement_id,
      counted_stock: Number(counted), reason,
    }).then(() => {
      reference.current = undefined
      setRecording(false)
      notify(Number(counted) === countSnapshot.stock ? 'Conteo registrado sin diferencia.' : 'Conteo enviado a revisión.')
      return refresh()
    }).catch(async (failure) => {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
      if (failure instanceof ApiError && failure.status === 409) {
        reference.current = undefined
        setRecording(false)
        await refresh().catch(() => undefined)
      }
    }).finally(() => setBusy(false))
  }

  function decide(action: 'apply' | 'reject') {
    if (!review) return
    setBusy(true)
    setError('')
    void api(path + review.id + '/', csrf, { action }).then(() => {
      setReview(undefined)
      notify(action === 'apply' ? 'Ajuste aplicado al inventario.' : 'Conteo rechazado.')
      return refresh()
    }).catch(async (failure) => {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
      if (failure instanceof ApiError && failure.status === 409) {
        setReview(undefined)
        await refresh().catch(() => undefined)
      }
    }).finally(() => setBusy(false))
  }

  return (
    <div className="stock-counts">
      <div className="section-actions">
        <h3>Conteos físicos</h3>
        {canRecord && snapshot && !recording && !review && <button type="button" disabled={busy} onClick={() => {
          setCounted(''); setReason(''); setError('')
          setCountSnapshot(snapshot); setRecording(true)
        }}>Registrar conteo</button>}
      </div>
      {error && <p className="alert" role="alert">{error}</p>}
      {recording && countSnapshot && <FloatingForm title="Registrar conteo físico" busy={busy} error={error} onClose={() => { reference.current = undefined; setRecording(false) }}>
        <form className="count-form" onSubmit={record}>
          <p>Saldo al iniciar el conteo <strong>{countSnapshot.stock}</strong></p>
          <div className="form-grid">
            <label>Unidades contadas<input type="number" min="0" max="2147483647" step="1" required value={counted}
              onChange={(event) => setCounted(event.target.value)} disabled={busy} /></label>
            <label>Motivo<input maxLength={240} value={reason} required
              onChange={(event) => setReason(event.target.value)} disabled={busy} /></label>
          </div>
          <div className="document-actions">
            <button className="primary" disabled={busy}>Guardar conteo</button>
            <button type="button" disabled={busy} onClick={() => { reference.current = undefined; setRecording(false) }}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      {review && <div className="count-form">
        <p><strong>Revisar conteo #{review.id}</strong></p>
        <p>Saldo registrado {review.expected_stock} · Unidades contadas {review.counted_stock}</p>
        <p>{review.reason}</p>
        <div className="document-actions">
          <button className="primary" disabled={busy} onClick={() => decide('apply')}>Aplicar ajuste</button>
          <button disabled={busy} onClick={() => decide('reject')}>Rechazar conteo</button>
          <button disabled={busy} onClick={() => setReview(undefined)}>Volver</button>
        </div>
      </div>}
      {counts?.length ? <div className="table-wrap"><table>
        <thead><tr><th>Conteo</th><th>Motivo</th><th className="number">Esperado</th>
          <th className="number">Contado</th><th>Estado</th>{canReview && <th aria-label="Acciones" />}</tr></thead>
        <tbody>{counts.map((count) => <tr key={count.id}>
          <td>#{count.id}<small>{date.format(new Date(count.created_at))} · {count.recorded_by}</small></td>
          <td>{count.reason}</td><td className="number">{count.expected_stock}</td>
          <td className="number">{count.counted_stock}</td><td>{statuses[count.status]}
            {count.reviewer && count.reviewed_at && <small>{date.format(new Date(count.reviewed_at))} · {count.reviewer}</small>}
          </td>
          {canReview && <td>{count.status === 'pending' && <button
            disabled={busy || recording || Boolean(review)} aria-label={'Revisar conteo ' + count.id}
            onClick={() => { setReview(count); setError('') }}>Revisar</button>}</td>}
        </tr>)}</tbody>
      </table></div> : !error && <p className="empty">{counts ? 'Todavía no hay conteos para este producto.' : 'Cargando conteos…'}</p>}
    </div>
  )
}
