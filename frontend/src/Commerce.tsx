import { useToast } from './toast-context'
import { ChevronRight, FileText, Pencil, Plus, Search, Sparkles, Store, X } from 'lucide-react'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, message } from './api'
import { PdfButton } from './PdfButton'
import './Commerce.css'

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
const quoteStates = { current: 'Vigente', expired: 'Vencida', sold: 'Convertida' } as const
const quoteFilters = { all: 'Todas', current: 'Vigentes', expired: 'Vencidas', sold: 'Convertidas' } as const
const quoteStatus = (quote: QuoteSummary) => quote.sale_id ? 'sold' : quote.expired ? 'expired' : 'current'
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
  const [contactId, setContactId] = useState<number>()
  const contactHeading = useRef<HTMLHeadingElement>(null)
  const contactTrigger = useRef<HTMLButtonElement>(null)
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
  const contact = customers.find((entry) => entry.id === contactId)
  const visibleContactId = contact?.id

  useEffect(() => {
    if (visibleContactId !== undefined) contactHeading.current?.focus()
  }, [visibleContactId])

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
          <p>Copia y pega los datos del {singular}. Revisa la ficha antes de guardarla.</p>
          <label>Datos del {singular}<textarea name="text" rows={4} maxLength={2000} required disabled={busy}
            placeholder="Nombre, RNC o cédula, teléfono y correo electrónico" /></label>
          {existing && <p role="status">Ese documento ya está registrado a nombre de {existing.name} ({existing.document}).</p>}
          {formError && <p className="alert" role="alert">{formError}</p>}
          <div className="document-actions">
            <button className="primary" disabled={busy}>{busy ? 'Preparando…' : 'Preparar ficha'}</button>
            {existing && <button type="button" disabled={busy} onClick={() => {
              setSearch(existing.document ?? existing.name)
              setContactId(existing.id)
              contactTrigger.current = null
              selectEditor(null)
            }}>Consultar ficha existente</button>}
            <button type="button" disabled={busy} onClick={() => selectEditor(null)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      {editor && <FloatingForm title={(editing ? 'Editar ' : 'Nuevo ') + singular} busy={busy} onClose={() => selectEditor(null)}>
        <form className="panel contact-editor" onSubmit={save} key={editing?.id ?? 'new'}>
          {suggested && <p>Confirma los datos del borrador antes de guardar.</p>}
          <ContactInputs initial={editing ?? suggested} />
          {formError && <p className="alert" role="alert">{formError}</p>}
          <div className="document-actions">
            <button className="primary" disabled={busy}>Guardar {singular}</button>
            <button type="button" disabled={busy} onClick={() => selectEditor(null)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      <div className="workbench">
        <section className="panel workbench-list commerce-list" aria-busy={!ready}>
          <header className="section-actions">
            <h2>Directorio de {plural}</h2>
            {canAdd && <div className="document-actions">
              <button type="button" aria-haspopup="dialog" disabled={busy} onClick={() => { selectEditor(null); setAssisting(true) }}>
                <Sparkles size={16} aria-hidden="true" /> Preparar con IA
              </button>
              <button type="button" className="primary" aria-haspopup="dialog" disabled={busy} onClick={() => selectEditor('new')}>
                <Plus size={16} aria-hidden="true" /> Nuevo {singular}
              </button>
            </div>}
          </header>
          <div className="commerce-searchbar">
            <label htmlFor="directory-search">Buscar {plural}</label>
            <div className="commerce-search">
              <Search size={17} aria-hidden="true" />
              <input id="directory-search" type="search" value={search} maxLength={140}
                placeholder={directory === 'suppliers' ? 'Nombre o documento' : 'Nombre, documento o correo'}
                onChange={(event) => { setSearch(event.target.value); setContactId(undefined) }} />
            </div>
            {ready && !error && <p className="commerce-result-count" role="status">{customers.length}
              {' '}{customers.length === 1 ? 'ficha mostrada' : 'fichas mostradas'}</p>}
          </div>
          {error && <p className="alert" role="alert">{error}</p>}
          {customers.length > 0 ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">{label}</th><th scope="col">Contacto</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{customers.map((entry) => (
              <tr key={entry.id} data-selected={contactId === entry.id}>
                <th scope="row"><strong>{entry.name}</strong><small>{entry.document || 'Sin documento'}</small></th>
                <td>{entry.phone || entry.email || '—'}{entry.phone && entry.email && <small>{entry.email}</small>}</td>
                <td className="workbench-row-action">
                  <button type="button" disabled={busy} aria-label={'Ver ficha de ' + entry.name} aria-expanded={contactId === entry.id}
                    aria-controls={contactId === entry.id ? 'contact-detail' : undefined} onClick={(event) => {
                      contactTrigger.current = event.currentTarget
                      setContactId(entry.id)
                    }}><ChevronRight size={17} aria-hidden="true" /></button>
                </td>
              </tr>
            ))}</tbody>
          </table></div> : !error && <p className="empty" role="status">{ready
            ? search.trim() ? 'No encontramos ' + plural + ' con esa búsqueda.' : 'Todavía no hay ' + plural + ' registrados.'
            : 'Cargando ' + plural + '…'}</p>}
        </section>
        {contact && <section className="panel workbench-detail commerce-contact" id="contact-detail" aria-labelledby="contact-title">
          <header className="section-actions">
            <h2 ref={contactHeading} tabIndex={-1} id="contact-title">{contact.name}</h2>
            <button type="button" className="commerce-icon" aria-label="Cerrar ficha" onClick={() => {
              setContactId(undefined)
              contactTrigger.current?.focus()
            }}><X size={18} aria-hidden="true" /></button>
          </header>
          <dl className="commerce-contact-fields">
            <div><dt>RNC o cédula</dt><dd>{contact.document || '—'}</dd></div>
            <div><dt>Teléfono</dt><dd>{contact.phone || '—'}</dd></div>
            <div><dt>Correo electrónico</dt><dd>{contact.email || '—'}</dd></div>
          </dl>
          {canEdit && <button type="button" className="primary commerce-button" aria-haspopup="dialog"
            disabled={busy} onClick={() => selectEditor(contact)}><Pencil size={16} aria-hidden="true" /> Editar {singular}</button>}
        </section>}
      </div>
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
  const [statusFilter, setStatusFilter] = useState<keyof typeof quoteFilters>('all')
  const [showForm, setShowForm] = useState(false)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [rows, setRows] = useState([0])
  const nextRow = useRef(1)
  const heading = useRef<HTMLHeadingElement>(null)
  const quoteTrigger = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    void api<{ quotes: QuoteSummary[] }>('quotes/').then((data) => {
      if (current) { setQuotes(data.quotes); setReady(true) }
    }).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [])
  const visibleQuotes = quotes.filter((quote) => statusFilter === 'all' || quoteStatus(quote) === statusFilter)
  const activeQuoteId = activeQuote?.id
  useEffect(() => { if (activeQuoteId !== undefined) heading.current?.focus() }, [activeQuoteId])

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
      setStatusFilter('all')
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
        <form className="panel quote-editor" onSubmit={createQuote}>
          <div className="quote-editor-header">
            <CustomerPicker customer={customer} onSelect={setCustomer} />
            <label>Válida hasta<input type="date" name="expires_on" required /></label>
          </div>
          <fieldset className="quote-editor-lines">
            <legend>Productos cotizados</legend>
            {rows.map((row) => <div className="quote-line-form" key={row}>
              <label>Producto<select name={'product-' + row} defaultValue="" required>
                <option value="" disabled>Selecciona un producto</option>
                {products.map((product) => <option key={product.id} value={product.id}>
                  {product.name} · {product.sku} · {amount(product.price)}
                </option>)}
              </select></label>
              <label>Cantidad<input name={'quantity-' + row} type="number" min="1" max="10000" defaultValue="1" required /></label>
              {rows.length > 1 && <button type="button" className="commerce-icon" aria-label="Quitar línea"
                onClick={() => setRows((current) => current.filter((id) => id !== row))}><X size={17} aria-hidden="true" /></button>}
            </div>)}
          </fieldset>
          <div className="document-actions">
            <button type="button" className="commerce-button" disabled={rows.length >= 100 || busy} onClick={() => {
              const row = nextRow.current++
              setRows((current) => [...current, row])
            }}><Plus size={16} aria-hidden="true" /> Agregar producto</button>
            <button className="primary" disabled={busy || !customer || products.length === 0}>Guardar cotización</button>
            <button type="button" disabled={busy} onClick={() => setShowForm(false)}>Cancelar</button>
          </div>
        </form>
      </FloatingForm>}
      <div className="workbench quote-workbench">
        <section className="panel workbench-list commerce-list" aria-busy={!ready && !error}>
          <header className="section-actions">
            <h2>Cotizaciones recientes</h2>
            {canAdd && <button type="button" className="primary commerce-button" aria-haspopup="dialog" disabled={busy} onClick={(event) => {
              quoteTrigger.current = event.currentTarget
              setCustomer(null); setRows([0]); setActiveQuote(undefined); setError(''); setShowForm(true)
            }}><Plus size={16} aria-hidden="true" /> Nueva cotización</button>}
          </header>
          {quotes.length > 0 && <div className="workbench-filters" role="group" aria-label="Estado de la cotización">
            {(Object.keys(quoteFilters) as (keyof typeof quoteFilters)[]).map((filter) =>
              <button type="button" key={filter} aria-pressed={statusFilter === filter} disabled={busy}
                onClick={() => { setStatusFilter(filter); setActiveQuote(undefined) }}>{quoteFilters[filter]}</button>,
            )}
          </div>}
          {visibleQuotes.length > 0 ? <div className="table-wrap"><table>
            <thead><tr><th scope="col">Cotización y cliente</th><th scope="col">Vigencia</th>
              <th scope="col" className="number">Total</th><th scope="col" aria-label="Acciones" /></tr></thead>
            <tbody>{visibleQuotes.map((quote) => (
              <tr key={quote.id} data-selected={quote.id === activeQuoteId}>
                <th scope="row"><strong>{quote.customer_name}</strong><small>Cotización #{quote.id}</small></th>
                <td><QuoteStatus quote={quote} /><small>{expiry(quote.expires_on)}</small></td>
                <td className="number workbench-amount">{amount(quote.total)}</td>
                <td className="workbench-row-action">
                  <button type="button" disabled={busy} aria-label={'Ver cotización ' + quote.id} aria-expanded={quote.id === activeQuoteId}
                    aria-controls={quote.id === activeQuoteId ? 'quote-detail' : undefined} onClick={(event) => {
                      quoteTrigger.current = event.currentTarget
                      showQuote(quote.id)
                    }}><ChevronRight size={17} aria-hidden="true" /></button>
                </td>
              </tr>
            ))}</tbody>
          </table></div> : !error && <p className="empty" role="status">{ready
            ? quotes.length ? 'No hay cotizaciones recientes con este estado.' : 'Todavía no hay cotizaciones.'
            : 'Cargando cotizaciones…'}</p>}
        </section>
        {activeQuote && <section className="panel workbench-detail quote-document" id="quote-detail" aria-labelledby="quote-title">
          <header className="section-actions quote-header">
            <div>
              <h2 tabIndex={-1} ref={heading} id="quote-title"><FileText size={19} aria-hidden="true" /> Cotización #{activeQuote.id}</h2>
              <p className="quote-customer">{activeQuote.customer_name}</p>
              <p>Válida hasta {expiry(activeQuote.expires_on)}</p>
            </div>
            <button type="button" className="commerce-icon print-action" aria-label="Cerrar detalle" onClick={() => {
              setActiveQuote(undefined)
              quoteTrigger.current?.focus()
            }}><X size={18} aria-hidden="true" /></button>
          </header>
          <div className="quote-status-row"><QuoteStatus quote={activeQuote} />
            {activeQuote.sale_id && <p>Venta #{activeQuote.sale_id}</p>}
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th scope="col">Producto</th><th scope="col" className="number">Cantidad</th>
              <th scope="col" className="number">Precio unitario</th><th scope="col" className="number">ITBIS</th></tr></thead>
            <tbody>{activeQuote.lines.map((line, index) => <tr key={index}>
              <td>{line.name}</td><td className="number">{line.quantity}</td>
              <td className="number">{amount(line.unit_price)}</td><td className="number">{amount(line.tax)}</td>
            </tr>)}</tbody>
          </table></div>
          <dl className="closing-totals quote-totals">
            <div><dt>Subtotal</dt><dd>{amount(activeQuote.subtotal)}</dd></div>
            <div><dt>ITBIS</dt><dd>{amount(activeQuote.tax)}</dd></div>
            <div className="quote-total"><dt>Total cotizado</dt><dd>{amount(activeQuote.total)}</dd></div>
          </dl>
          <div className="document-actions print-action">
              <PdfButton label="Abrir cotización PDF" document={{
                fileName: 'cotizacion-' + activeQuote.id, title: 'Cotización #' + activeQuote.id,
                details: [['Cliente', activeQuote.customer_name], ['Válida hasta', expiry(activeQuote.expires_on)],
                  ['Estado', quoteStates[quoteStatus(activeQuote)]], ...(activeQuote.sale_id
                    ? [['Venta vinculada', '#' + activeQuote.sale_id] as [string, string]] : [])],
                sections: [
                  { title: 'Productos cotizados', columns: ['Producto', 'Cantidad', 'Precio unitario', 'ITBIS'], numbers: [1, 2, 3],
                    rows: activeQuote.lines.map((line) => [line.name, String(line.quantity), amount(line.unit_price), amount(line.tax)]) },
                  { values: [['Subtotal', amount(activeQuote.subtotal)], ['ITBIS', amount(activeQuote.tax)]],
                    total: ['Total cotizado', amount(activeQuote.total)] },
                ],
              }} />
            {canSell && !activeQuote.expired && !activeQuote.sale_id &&
              <button type="button" className="primary commerce-button" onClick={() => onConvert(activeQuote)}>
                <Store size={16} aria-hidden="true" /> Llevar a caja
              </button>}
          </div>
        </section>}
      </div>
    </>
  )
}

function QuoteStatus({ quote }: { quote: QuoteSummary }) {
  const status = quoteStatus(quote)
  return <span className="work-status" data-status={status === 'current' ? 'received' : status === 'expired' ? 'overdue' : 'sold'}>
    {quoteStates[status]}
  </span>
}
