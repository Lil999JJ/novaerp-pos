import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'
import { PdfButton } from './PdfButton'
import type { Printable } from './print-pdf'

const methods = { cash: 'Efectivo', card: 'Tarjeta', deposit: 'Depósito', transfer: 'Transferencia' }
const amount = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const date = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})
const paidOn = new Intl.DateTimeFormat('es-DO', { dateStyle: 'short', timeZone: 'UTC' })
type Item = { id: number; name: string; quantity: number; returned: number; unit_price: string; tax: string }
type Availability = {
  credit_balance: string | null
  collections: { id: number; method: keyof typeof methods; paid_on: string; remaining: string }[]
  items: Item[]
  payments: { id: number; method: keyof typeof methods; pending: boolean; original_reference: string; remaining: string; voidable: string }[]
  history: { id: number; reason: string; total: string; created_at: string; operator: string; shift_id: number }[]
}
type SelectedLine = { quantity: number; restock: boolean }
type Allocation = { amount: string; reference: string }
type Submission = {
  reference: string; reason: string
  items: { line_id: number; quantity: number; restock: boolean }[]
  payments: { payment_id: number; amount: string; reference: string; voided?: boolean }[]
  collection_refunds: { payment_id: number; amount: string; reference: string }[]
}
type ReturnDocument = Availability['history'][number] & {
  credit_reduction: string
  sale_id: number; customer_name: string; subtotal: string; tax: string
  lines: { name: string; quantity: number; unit_price: string; restock: boolean }[]
  payments: { amount: string; reference: string; method: keyof typeof methods; voided: boolean }[]
  collection_refunds: { amount: string; reference: string; method: keyof typeof methods }[]
}

const cents = (value: string) => Math.round(Number(value) * 100)
const money = (value: number) => amount.format(value / 100)

function returnPdf(document: ReturnDocument): Printable {
  const voided = document.payments.some((payment) => payment.voided)
  const details: [string, string][] = [
    ['Venta', '#' + document.sale_id], ['Turno', '#' + document.shift_id],
    ['Fecha', date.format(new Date(document.created_at))], ['Autorizó', document.operator],
    ['Motivo', document.reason],
  ]
  if (document.customer_name) details.push(['Cliente', document.customer_name])
  const refunds = document.payments.map((payment): [string, string] => {
    const label = methods[payment.method] + (payment.voided ? ' · Anulado sin reembolso' : '')
    return [payment.reference ? label + '\nRef. ' + payment.reference : label, money(cents(payment.amount))]
  })
  const collections = document.collection_refunds.map((payment): [string, string] => [
    methods[payment.method] + (payment.reference ? '\nRef. ' + payment.reference : ''), money(cents(payment.amount)),
  ])
  return {
    fileName: (voided ? 'anulacion-' : 'devolucion-') + document.id,
    title: (voided ? 'Anulación interna #' : 'Devolución interna #') + document.id,
    details,
    sections: [
      { title: 'Artículos', columns: ['Producto', 'Cant.', 'Precio unit.'], numbers: [1, 2],
        rows: document.lines.map((line) => [
          line.name + '\n' + (line.restock ? 'Repuesto en inventario' : 'Sin reposición'),
          String(line.quantity), money(cents(line.unit_price)),
        ]) },
      { values: [['Subtotal', money(cents(document.subtotal))], ['ITBIS reversado', money(cents(document.tax))]],
        total: [voided ? 'Total anulado' : 'Total devuelto', money(cents(document.total))] },
      { values: cents(document.credit_reduction) > 0 ? [['Reducción del saldo a crédito', money(cents(document.credit_reduction))]] : [] },
      { title: 'Detalle de pagos', values: refunds },
      { title: 'Abonos reembolsados', values: collections },
    ],
  }
}

function returnTotal(line: Item, quantity: number) {
  const tax = BigInt(cents(line.tax))
  const size = BigInt(line.quantity)
  const roundedShare = (n: number) => (tax * BigInt(n) * 2n + size) / (size * 2n)
  return cents(line.unit_price) * quantity + Number(
    roundedShare(line.returned + quantity) - roundedShare(line.returned),
  )
}

export function SaleReturns({ saleId, canReturn, hasShift, csrf, onSaved }: {
  saleId: number; canReturn: boolean; hasShift: boolean; csrf?: string; onSaved: () => Promise<void>
}) {
  const [data, setData] = useState<Availability>()
  const [lines, setLines] = useState<Record<number, SelectedLine>>({})
  const [allocations, setAllocations] = useState<Record<number, Allocation>>({})
  const [reason, setReason] = useState('')
  const [showReturnForm, setShowReturnForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const { notify } = useToast()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState<Submission>()
  const [voidPending, setVoidPending] = useState(false)
  const [document, setDocument] = useState<ReturnDocument>()
  const title = useRef<HTMLHeadingElement>(null)
  const documentTitle = useRef<HTMLHeadingElement>(null)
  const path = 'sales/' + saleId + '/returns/'
  const eligible = data?.payments.filter((payment) => cents(payment.remaining) > 0) ?? []
  const pending = data?.payments.filter((payment) => cents(payment.voidable) > 0) ?? []
  const voidedTotal = voidPending ? pending.reduce((sum, payment) => sum + cents(payment.voidable), 0) : 0
  const total = data?.items.reduce((sum, item) => sum + returnTotal(item, lines[item.id]?.quantity ?? 0), 0) ?? 0
  const credit = data?.credit_balance != null
  const availableCredit = cents(data?.credit_balance ?? '0')
  const creditReduction = Math.min(total, availableCredit)
  const requiredRefund = credit ? total - creditReduction : total - voidedTotal
  const refundSources = credit
    ? (requiredRefund > 0 ? data?.collections ?? [] : []).map((payment) => ({
        ...payment, label: `${methods[payment.method]} · Abono #${payment.id} · ${paidOn.format(new Date(payment.paid_on))}`,
      }))
    : eligible.map((payment) => ({
        ...payment, label: methods[payment.method] + (payment.original_reference ? ' · ' + payment.original_reference : ''),
      }))
  const refundTotal = refundSources.reduce((sum, payment) => sum + cents(allocations[payment.id]?.amount ?? ''), 0)
  const hasRemainingItems = data?.items.some((item) => item.quantity > item.returned)
  const isVoidDocument = document?.payments.some((payment) => payment.voided)

  useEffect(() => {
    let active = true
    title.current?.focus()
    void api<Availability>(path).then((result) => { if (active) setData(result) })
      .catch((failure) => { if (active) setError(message(failure)) })
    return () => { active = false }
  }, [path])
  useEffect(() => {
    if (document) documentTitle.current?.focus()
  }, [document])

  function openDocument(id: number) {
    setBusy(true)
    setError('')
    void api<ReturnDocument>(path + id + '/').then(setDocument)
      .catch((failure) => {
        const detail = message(failure)
        setError(detail)
        notify(detail, 'error')
      }).finally(() => setBusy(false))
  }

  function updateLine(id: number, values: Partial<SelectedLine>) {
    setLines((current) => ({
      ...current, [id]: { ...(current[id] ?? { quantity: 0, restock: false }), ...values },
    }))
  }

  function updateAllocation(id: number, values: Partial<Allocation>) {
    setAllocations((current) => ({
      ...current, [id]: { ...(current[id] ?? { amount: '', reference: '' }), ...values },
    }))
  }

  function prepareVoid() {
    if (!data) return
    setLines(Object.fromEntries(data.items.map((item) => [
      item.id, { quantity: item.quantity - item.returned, restock: lines[item.id]?.restock ?? false },
    ])))
    setAllocations(Object.fromEntries(eligible.map((payment) => [
      payment.id, { amount: payment.remaining, reference: allocations[payment.id]?.reference ?? '' },
    ])))
    setVoidPending(true)
    setShowReturnForm(true)
    setError('')
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const refunds = refundSources.filter(({ id }) => cents(allocations[id]?.amount ?? '') > 0)
      .map(({ id }) => ({ payment_id: id, ...allocations[id] }))
    const payload: Submission = retry ?? {
      reference: crypto.randomUUID(), reason,
      items: Object.entries(lines).filter(([, line]) => line.quantity > 0)
        .map(([id, line]) => ({ line_id: Number(id), ...line })),
      payments: [
        ...(credit ? [] : refunds),
        ...(voidPending ? pending.map((payment) => ({
          payment_id: payment.id, amount: payment.voidable, reference: '', voided: true,
        })) : []),
      ],
      collection_refunds: credit ? refunds : [],
    }
    setBusy(true)
    setError('')
    void (async () => {
      let saved: { id: number }
      try {
        saved = await api<{ id: number }>(path, csrf, payload)
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure.status >= 500 || (retry && failure.status < 404)) {
          setRetry(payload)
        } else {
          setRetry(undefined)
          if (failure.status === 409) {
            setData(await api<Availability>(path).catch(() => data))
            setLines({})
            setAllocations({})
            setVoidPending(false)
          }
        }
        throw failure
      }
      setRetry(undefined)
      setLines({})
      setAllocations({})
      setVoidPending(false)
      setReason('')
      setShowReturnForm(false)
      notify((payload.payments.some((payment) => payment.voided) ? 'Anulación' : 'Devolución') + ' #' + saved.id + ' registrada.')
      const [availability, refreshed] = await Promise.allSettled([api<Availability>(path), onSaved()])
      if (availability.status === 'fulfilled') {
        setData(availability.value)
      } else {
        setData(undefined)
        setError('La devolución se guardó. Vuelve a abrir esta sección para actualizar el historial.')
        return
      }
      if (refreshed.status === 'rejected') {
        setError('La devolución se guardó. Recarga la página para actualizar el turno y el inventario.')
      }
    })().catch((failure) => {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    }).finally(() => setBusy(false))
  }

  return (
    <>
    <section className="panel sale-returns" id="sale-return-panel" aria-labelledby="return-title">
      <h2 ref={title} id="return-title" tabIndex={-1}>Devoluciones y anulaciones de la venta #{saleId}</h2>
      {error && <p className="alert" role="alert">{error}</p>}
      {data && canReturn && hasRemainingItems && (
        <>
          {!hasShift && <p>Abre un turno desde Caja para registrar una devolución.</p>}
          {hasShift && pending.length > 0 && !retry && (
            <div className="document-actions">
              {voidPending ? <button type="button" disabled={busy} onClick={() => {
                setVoidPending(false); setLines({}); setAllocations({}); setError('')
              }}>Volver a devolución parcial</button>
                : <button type="button" disabled={busy} onClick={prepareVoid}>Preparar anulación total</button>}
            </div>
          )}
          {hasShift && (credit || eligible.length > 0 || voidPending) && !showReturnForm && <button type="button"
            aria-haspopup="dialog" className="primary" disabled={busy} onClick={() => setShowReturnForm(true)}>
            {voidPending ? 'Abrir anulación total' : 'Preparar devolución'}
          </button>}
          {hasShift && (credit || eligible.length > 0 || voidPending) && showReturnForm && <FloatingForm title={voidPending ? 'Anulación total' : 'Devolver productos'} busy={busy || Boolean(retry)} error={error}
            onClose={() => setShowReturnForm(false)}>
            <form onSubmit={submit}>
              {voidPending && !retry && <button type="button" disabled={busy} onClick={() => {
                setVoidPending(false); setLines({}); setAllocations({}); setError('')
                if (!credit && eligible.length === 0) setShowReturnForm(false)
              }}>Volver a devolución parcial</button>}
              <fieldset disabled={busy || Boolean(retry)}>
                <div className="table-wrap"><table>
                  <thead><tr><th>Producto</th><th className="number">Disponible para devolver</th>
                    <th>Devolver ahora</th><th>Reponer stock</th></tr></thead>
                  <tbody>{data.items.filter((item) => item.quantity > item.returned).map((item) => {
                    const line = lines[item.id]
                    return <tr key={item.id}>
                      <td>{item.name}</td><td className="number">{item.quantity - item.returned}</td>
                      <td><input className="receive-quantity" type="number" min="0" step="1" max={item.quantity - item.returned}
                        aria-label={'Unidades a devolver de ' + item.name} value={line?.quantity ?? 0}
                        readOnly={voidPending}
                        onChange={(event) => {
                          const quantity = Number(event.target.value)
                          if (Number.isSafeInteger(quantity) && quantity >= 0 && quantity <= item.quantity - item.returned) {
                            updateLine(item.id, { quantity })
                          }
                        }} /></td>
                      <td><input className="check-input" type="checkbox" aria-label={'Reponer ' + item.name}
                        disabled={!line?.quantity} checked={line?.restock ?? false}
                        onChange={(event) => updateLine(item.id, { restock: event.target.checked })} /></td>
                    </tr>
                  })}</tbody>
                </table></div>
                <label>Motivo<input required maxLength={240} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
                <p className="return-total">Total a devolver <strong>{money(total)}</strong></p>
                {credit && <p>Reducción del saldo a crédito <strong>{money(creditReduction)}</strong></p>}
                {credit && requiredRefund > 0 && <p>Reembolso de abonos requerido <strong>{money(requiredRefund)}</strong></p>}
                {refundSources.length > 0 && <h3>{credit ? 'Abonos disponibles para reembolso' : 'Registrar reembolso'}</h3>}
                {refundSources.map((payment) => {
                  const value = allocations[payment.id]
                  return <div className="refund-method" key={payment.id}>
                    <p>{payment.label}
                      <small>Disponible {money(cents(payment.remaining))}</small></p>
                    <label>Importe<input type="number" min="0" step="0.01" max={payment.remaining}
                      aria-label={`Importe de reembolso del ${credit ? 'abono' : 'pago'} ${payment.id}`}
                      readOnly={voidPending}
                      value={value?.amount ?? ''} onChange={(event) => updateAllocation(payment.id, { amount: event.target.value })} /></label>
                    {payment.method !== 'cash' && <label>Referencia externa<input maxLength={80}
                      required={cents(value?.amount ?? '') > 0} value={value?.reference ?? ''}
                      onChange={(event) => updateAllocation(payment.id, { reference: event.target.value })} /></label>}
                  </div>
                })}
                {voidPending && <p>Saldo pendiente a anular <strong>{money(voidedTotal)}</strong></p>}
                {(!credit || requiredRefund > 0) && <p>Reembolso a registrar <strong>{money(refundTotal)}</strong></p>}
              </fieldset>
              <button className="primary" disabled={busy || !hasShift || (!retry && (total <= 0 || refundTotal !== requiredRefund))}>
                {retry ? 'Reintentar la misma operación' : voidPending ? 'Anular venta' : 'Registrar devolución'}
              </button>
            </form>
          </FloatingForm>}
        </>
      )}
      {data?.history.length ? <div className="table-wrap">
        <table>
          <caption>Devoluciones y anulaciones recientes</caption>
          <thead><tr><th>Devolución</th><th>Fecha</th><th>Autorizada por</th><th>Motivo</th>
            <th className="number">Importe</th><th aria-label="Acciones" /></tr></thead>
          <tbody>{data.history.map((row) => <tr key={row.id}>
            <td>#{row.id}<small>Turno #{row.shift_id}</small></td><td>{date.format(new Date(row.created_at))}</td>
            <td>{row.operator}</td><td>{row.reason}</td><td className="number">{money(cents(row.total))}</td>
            <td><button type="button" disabled={busy} aria-label={'Ver comprobante de devolución ' + row.id}
              onClick={() => openDocument(row.id)}>Ver comprobante</button></td>
          </tr>)}</tbody>
        </table>
      </div> : !error && <p className="empty">{data ? 'Todavía no hay devoluciones.' : 'Cargando devoluciones…'}</p>}
    </section>
    {document && <section className="panel return-document">
      <h2 ref={documentTitle} tabIndex={-1}>{isVoidDocument ? 'Anulación' : 'Devolución'} interna #{document.id}</h2>
      <p>Venta #{document.sale_id} · Turno #{document.shift_id}</p>
      <p>{date.format(new Date(document.created_at))} · {document.operator}</p>
      {document.customer_name && <p>{document.customer_name}</p>}
      <p>Motivo: {document.reason}</p>
      <ul className="ticket-payments">{document.lines.map((line, index) => (
        <li key={index}>{line.quantity} × {line.name} · {money(cents(line.unit_price))}
          <small>{line.restock ? 'Repuesto en inventario' : 'Sin reposición'}</small></li>
      ))}</ul>
      <p>Subtotal {money(cents(document.subtotal))} · ITBIS reversado {money(cents(document.tax))}</p>
      <strong>{isVoidDocument ? 'Total de la anulación' : 'Total devuelto'} {money(cents(document.total))}</strong>
      {cents(document.credit_reduction) > 0 && <p>Reducción del saldo a crédito {money(cents(document.credit_reduction))}</p>}
      <ul className="ticket-payments">{document.payments.map((payment, index) => (
        <li key={index}>{methods[payment.method]} · {money(cents(payment.amount))}
          {payment.voided && <small>Pendiente anulado sin reembolso</small>}
          {payment.reference && <small>Referencia {payment.reference}</small>}</li>
      ))}</ul>
      {document.collection_refunds.length > 0 && <ul className="ticket-payments">{document.collection_refunds.map((payment, index) => (
        <li key={index}>Abono reembolsado en {methods[payment.method].toLowerCase()} · {money(cents(payment.amount))}
          {payment.reference && <small>Referencia {payment.reference}</small>}</li>
      ))}</ul>}
      <div className="receipt-actions">
        <PdfButton label="Abrir comprobante PDF" document={returnPdf(document)} thermal />
        <button type="button" onClick={() => setDocument(undefined)}>Cerrar comprobante</button>
      </div>
    </section>}
    </>
  )
}
