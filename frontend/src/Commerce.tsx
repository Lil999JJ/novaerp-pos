import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, message } from './api'

export type Customer = {
  id: number; name: string; document: string | null; email: string; phone: string
}
type QuoteSummary = {
  id: number; customer_name: string; expires_on: string; created_at: string
  total: string; sale_id: number | null; expired: boolean
}
export type Quote = QuoteSummary & {
  subtotal: string; tax: string
  lines: { name: string; unit_price: string; quantity: number; tax: string }[]
}
type CatalogProduct = { id: number; name: string; sku: string; price: string }
export type ContactFields = Pick<Customer, 'name' | 'document' | 'phone' | 'email'>
type Directory = 'customers' | 'suppliers'

const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const dateOnly = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const amount = (value: string) => currency.format(Number(value))
const expiry = (value: string) => dateOnly.format(new Date(value))
function useDirectorySearch(directory: Directory, search: string, enabled = true, revision = 0) {
  const [result, setResult] = useState<{ search: string; customers: Customer[]; error: string }>()
  useEffect(() => {
    if (!enabled) return
    let current = true
    const timer = window.setTimeout(() => {
      void api<Partial<Record<Directory, Customer[]>>>(directory + '/?q=' + encodeURIComponent(search))
        .then((data) => {
          if (current) setResult({ search, customers: data[directory] ?? [], error: '' })
        })
        .catch((error) => {
          if (current) setResult({ search, customers: [], error: message(error) })
        })
    }, 200)
    return () => { current = false; window.clearTimeout(timer) }
  }, [directory, search, enabled, revision])
  return result?.search === search
    ? { customers: result.customers, error: result.error, ready: true }
    : { customers: [], error: '', ready: false }
}

export function CustomerPicker({ customer, onSelect, optional, directory = 'customers' }: {
  customer: Customer | null; onSelect: (customer: Customer | null) => void; optional?: boolean; directory?: Directory
}) {
  const [search, setSearch] = useState('')
  const { customers, error, ready } = useDirectorySearch(directory, search, !customer)
  const label = directory === 'suppliers' ? 'Proveedor' : 'Cliente'
  if (customer) return (
    <div className="customer-picker">
      <span>{label} <strong>{customer.name}</strong></span>
      <button type="button" onClick={() => { setSearch(''); onSelect(null) }}>Cambiar {label.toLowerCase()}</button>
    </div>
  )
  return (
    <div className="customer-picker">
      <label>{optional ? label + ' (opcional)' : label}
        <input placeholder="Nombre o documento" value={search} maxLength={140}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} />
      </label>
      {error && <p className="alert" role="alert">{error}</p>}
      {search.trim() && ready && (customers.length ? (
        <ul className="customer-results">{customers.slice(0, 8).map((entry) => (
          <li key={entry.id}><button type="button" onClick={() => onSelect(entry)}>
            {entry.name}{entry.document && <small>{entry.document}</small>}
          </button></li>
        ))}</ul>
      ) : !error && <p>No encontramos coincidencias.</p>)}
    </div>
  )
}

export function ContactInputs({ initial }: { initial?: Partial<ContactFields> | null }) {
  return <div className="form-grid">
    <label>Nombre o razón social<input name="name" defaultValue={initial?.name} maxLength={140} required /></label>
    <label>RNC o cédula<input name="document" defaultValue={initial?.document ?? ''} maxLength={24} inputMode="numeric" /></label>
    <label>Teléfono<input name="phone" type="tel" defaultValue={initial?.phone} maxLength={32} /></label>
    <label>Correo electrónico<input name="email" type="email" defaultValue={initial?.email} maxLength={254} /></label>
  </div>
}

export function CustomersPage({ csrf, canAdd, canEdit, directory = 'customers' }: {
  csrf?: string; canAdd: boolean; canEdit: boolean; directory?: Directory
}) {
  const [search, setSearch] = useState('')
  const [revision, setRevision] = useState(0)
  const { customers, error, ready } = useDirectorySearch(directory, search, true, revision)
  const [editor, setEditor] = useState<Customer | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const { notify } = useToast()
  const [assisting, setAssisting] = useState(false)
  const [suggested, setSuggested] = useState<ContactFields>()
  const [existing, setExisting] = useState<Customer>()
  const editing = typeof editor === 'object' ? editor : null
  const label = directory === 'suppliers' ? 'Proveedor' : 'Cliente'
  const singular = label.toLowerCase()
  const plural = directory === 'suppliers' ? 'proveedores' : 'clientes'

  function selectEditor(customer: Customer | 'new' | null) {
    setEditor(customer)
    setAssisting(false)
    setSuggested(undefined)
    setExisting(undefined)
    setFormError('')
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setFormError('')
    void api(editing ? directory + '/' + editing.id + '/' : directory + '/', csrf, data)
      .then(() => {
        setEditor(null)
        notify(label + (editing ? ' actualizado.' : ' registrado.'))
        setRevision((version) => version + 1)
      })
      .catch((failure) => {
        const detail = message(failure)
        setFormError(detail)
        notify(detail, 'error')
      })
      .finally(() => setBusy(false))
  }

  function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !canAdd) return
    const text = new FormData(event.currentTarget).get('text')
    setBusy(true)
    setExisting(undefined)
    setFormError('')
    void api<{ draft: ContactFields; existing: Customer | null }>(directory + '/draft/', csrf, { text })
      .then((result) => {
        if (result.existing) {
          setExisting(result.existing)
          notify('Ese documento ya está registrado.', 'info')
          return
        }
        setSuggested(result.draft)
        notify('Borrador preparado. Revisa los datos antes de guardar.', 'info')
        setAssisting(false)
        setEditor('new')
      })
      .catch((failure) => {
        const detail = message(failure)
        setFormError(detail)
        notify(detail, 'error')
      })
      .finally(() => setBusy(false))
  }

  return (
    <>
      {assisting && <FloatingForm title={`Preparar ficha de ${singular} con IA`} busy={busy} onClose={() => selectEditor(null)}>
        <form className="panel" onSubmit={analyze}>
          <p>Al pulsar Analizar, el texto se envía a Google Gemini. Pega solo los datos necesarios de un contacto.</p>
          <label>Datos del {singular}<textarea name="text" rows={4} maxLength={2000} required disabled={busy} /></label>
          {existing && <p role="status">Ese documento ya está registrado a nombre de {existing.name} ({existing.document}).</p>}
          {formError && <p className="alert" role="alert">{formError}</p>}
          <div className="document-actions">
            <button className="primary" disabled={busy}>{busy ? 'Analizando…' : 'Analizar con Gemini'}</button>
            {existing && <button type="button" disabled={busy} onClick={() => {
              if (canEdit) selectEditor(existing)
              else { setSearch(existing.document ?? existing.name); selectEditor(null) }
            }}>Consultar ficha existente</button>}
            <button type="button" disabled={busy} onClick={() => selectEditor(null)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      {editor && <FloatingForm title={(editing ? 'Editar ' : 'Nuevo ') + singular} busy={busy} onClose={() => selectEditor(null)}>
        <form className="panel" onSubmit={save} key={editing?.id ?? 'new'}>
          {suggested && <p>Confirma los datos del borrador antes de guardar.</p>}
          <ContactInputs initial={editing ?? suggested} />
          {formError && <p className="alert" role="alert">{formError}</p>}
          <div className="document-actions">
            <button className="primary" disabled={busy}>Guardar {singular}</button>
            <button type="button" disabled={busy} onClick={() => selectEditor(null)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      <section className="panel">
        <div className="section-actions">
          <label>Buscar {plural}<input value={search} maxLength={140}
            placeholder={directory === 'suppliers' ? 'Nombre o documento' : 'Nombre, documento o correo'}
            onChange={(event) => setSearch(event.target.value)} /></label>
          {canAdd && <div className="document-actions">
            <button className="primary" disabled={busy} onClick={() => selectEditor('new')}>Nuevo {singular}</button>
            <button disabled={busy} onClick={() => { selectEditor(null); setAssisting(true) }}>Preparar con IA</button>
          </div>}
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        {customers.length > 0 ? <div className="table-wrap"><table>
          <thead><tr><th>{label}</th><th>Documento</th><th>Contacto</th>{canEdit && <th aria-label="Acciones" />}</tr></thead>
          <tbody>{customers.map((entry) => (
            <tr key={entry.id}>
              <td><strong>{entry.name}</strong></td><td>{entry.document ?? '—'}</td>
              <td>{entry.email || '—'}{entry.phone && <small>{entry.phone}</small>}</td>
              {canEdit && <td><button disabled={busy} aria-label={'Editar ' + entry.name} onClick={() => selectEditor(entry)}>Editar</button></td>}
            </tr>
          ))}</tbody>
        </table></div> : !error && <p className="empty">{ready ? 'No encontramos ' + plural + '.' : 'Cargando…'}</p>}
      </section>
    </>
  )
}

export function QuotesPage({ csrf, products, canAdd, canSell, onConvert }: {
  csrf?: string; products: CatalogProduct[]; canAdd: boolean; canSell: boolean
  onConvert: (quote: Quote) => void
}) {
  const { notify } = useToast()
  const [quotes, setQuotes] = useState<QuoteSummary[]>([])
  const [ready, setReady] = useState(false)
  const [activeQuote, setActiveQuote] = useState<Quote>()
  const [showForm, setShowForm] = useState(false)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [rows, setRows] = useState([0])
  const nextRow = useRef(1)
  const heading = useRef<HTMLHeadingElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    void api<{ quotes: QuoteSummary[] }>('quotes/').then((data) => {
      if (current) { setQuotes(data.quotes); setReady(true) }
    }).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [])
  useEffect(() => { if (activeQuote) heading.current?.focus() }, [activeQuote])

  async function act(operation: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await operation()
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    } finally { setBusy(false) }
  }

  function createQuote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!customer) return
    const data = new FormData(event.currentTarget)
    const items = rows.map((row) => ({
      product: Number(data.get('product-' + row)), quantity: Number(data.get('quantity-' + row)),
    }))
    if (new Set(items.map((item) => item.product)).size !== items.length) {
      setError('Cada producto debe aparecer en una sola línea. Ajusta la cantidad para combinarlo.')
      return
    }
    void act(async () => {
      const { quote } = await api<{ quote: Quote }>('quotes/', csrf, {
        customer_id: customer.id, expires_on: data.get('expires_on'), items,
      })
      setQuotes((current) => [quote, ...current].slice(0, 100))
      notify('Cotización #' + quote.id + ' registrada.')
      setActiveQuote(quote)
      setShowForm(false)
    })
  }

  function showQuote(id: number) {
    void act(async () => setActiveQuote((await api<{ quote: Quote }>('quotes/' + id + '/')).quote))
  }

  return (
    <>
      {error && <p className="alert" role="alert">{error}</p>}
      {showForm && <FloatingForm title="Nueva cotización" busy={busy} error={error} onClose={() => setShowForm(false)}>
        <form className="panel" onSubmit={createQuote}>
          <div className="form-grid">
            <CustomerPicker customer={customer} onSelect={setCustomer} />
            <label>Válida hasta<input type="date" name="expires_on" required /></label>
          </div>
          {rows.map((row) => <div className="quote-line-form" key={row}>
            <label>Producto<select name={'product-' + row} defaultValue="" required>
              <option value="" disabled>Selecciona un producto</option>
              {products.map((product) => <option key={product.id} value={product.id}>
                {product.name} · {product.sku} · {amount(product.price)}
              </option>)}
            </select></label>
            <label>Cantidad<input name={'quantity-' + row} type="number" min="1" max="10000" defaultValue="1" required /></label>
            {rows.length > 1 && <button type="button" onClick={() => setRows((current) => current.filter((id) => id !== row))}>Quitar línea</button>}
          </div>)}
          <div className="document-actions">
            <button type="button" disabled={rows.length >= 100} onClick={() => {
              const row = nextRow.current++
              setRows((current) => [...current, row])
            }}>Agregar producto</button>
            <button className="primary" disabled={busy || !customer || products.length === 0}>Guardar cotización</button>
            <button type="button" disabled={busy} onClick={() => setShowForm(false)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      <section className="panel">
        <div className="section-actions">
          <h2>Cotizaciones recientes</h2>
          {canAdd && !showForm && <button className="primary" disabled={busy} onClick={() => {
            setCustomer(null); setRows([0]); setActiveQuote(undefined); setError(''); setShowForm(true)
          }}>Nueva cotización</button>}
        </div>
        {quotes.length > 0 ? <div className="table-wrap"><table>
          <thead><tr><th>Cotización</th><th>Cliente</th><th>Vence</th><th>Estado</th><th className="number">Total</th><th aria-label="Acciones" /></tr></thead>
          <tbody>{quotes.map((quote) => (
            <tr key={quote.id}>
              <td>#{quote.id}</td><td>{quote.customer_name}</td><td>{expiry(quote.expires_on)}</td>
              <td>{quote.sale_id ? 'Convertida' : quote.expired ? 'Vencida' : 'Vigente'}</td>
              <td className="number">{amount(quote.total)}</td>
              <td><button disabled={busy} aria-label={'Ver cotización ' + quote.id} onClick={() => showQuote(quote.id)}>Ver</button></td>
            </tr>
          ))}</tbody>
        </table></div> : !error && <p className="empty">{ready ? 'Todavía no hay cotizaciones.' : 'Cargando cotizaciones…'}</p>}
      </section>
      {activeQuote && <section className="panel quote-document">
        <header className="closing-heading">
          <div>
            <h2 tabIndex={-1} ref={heading}>Cotización #{activeQuote.id}</h2>
            <p>{activeQuote.customer_name} · Válida hasta {expiry(activeQuote.expires_on)}</p>
          </div>
          <div className="document-actions print-action">
            <button onClick={() => { notify('Impresión solicitada.', 'info', 'print'); window.print() }}>Imprimir cotización</button>
            {canSell && !activeQuote.expired && !activeQuote.sale_id &&
              <button className="primary" onClick={() => onConvert(activeQuote)}>Llevar a caja</button>}
            <button onClick={() => setActiveQuote(undefined)}>Cerrar detalle</button>
          </div>
        </header>
        {activeQuote.sale_id && <p>Convertida en venta #{activeQuote.sale_id}</p>}
        <div className="table-wrap"><table>
          <thead><tr><th>Producto</th><th className="number">Cantidad</th><th className="number">Precio unitario</th><th className="number">ITBIS</th></tr></thead>
          <tbody>{activeQuote.lines.map((line, index) => <tr key={index}>
            <td>{line.name}</td><td className="number">{line.quantity}</td>
            <td className="number">{amount(line.unit_price)}</td><td className="number">{amount(line.tax)}</td>
          </tr>)}</tbody>
        </table></div>
        <dl className="closing-totals">
          <div><dt>Subtotal</dt><dd>{amount(activeQuote.subtotal)}</dd></div>
          <div><dt>ITBIS</dt><dd>{amount(activeQuote.tax)}</dd></div>
          <div><dt>Total cotizado</dt><dd>{amount(activeQuote.total)}</dd></div>
        </dl>
      </section>}
    </>
  )
}
