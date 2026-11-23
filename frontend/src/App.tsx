import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { api as request, ApiError, message } from './api'
import { CustomerPicker, CustomersPage, QuotesPage, type Customer, type Quote } from './Commerce'
import { PurchasesPage, StockMovements } from './Purchases'
import { ReconciliationPage, SalesReportPage } from './Finance'
import { BarcodeScanner } from './BarcodeScanner'
import { findScannedProduct } from './barcode'
import { SaleReturns } from './SaleReturns'
import './App.css'

type User = {
  name: string; manage_inventory: boolean; sell: boolean; view_sales: boolean
  view_customers: boolean; add_customer: boolean; change_customer: boolean
  view_quotes: boolean; add_quote: boolean
  view_suppliers: boolean; add_supplier: boolean; change_supplier: boolean
  view_purchases: boolean; add_purchase: boolean; receive_purchase: boolean; view_movements: boolean
  view_reconciliation: boolean; confirm_payment: boolean
  view_stock_counts: boolean; add_stock_count: boolean; review_stock_count: boolean
  return_sales: boolean
}
type Session = { user: User | null; csrf: string }
type Product = { id: number; sku: string; name: string; barcode: string | null; price: string; tax_rate: string; stock: number }
type Shift = {
  id: number; opened_at: string; closed_at: string | null
  opening_cash: string; expected_cash: string; counted_cash: string | null; difference: string | null
  sale_count: number; sales_total: string
  refunded_total: string; refunded_cash: string; voided_total: string
  payment_totals: { method: Payment['method']; confirmed: string; pending: string; refunded: string; voided: string }[]
}
type ShiftStatus = { shift: Shift | null; last_closed: Shift | null }
type CartLine = { product: Product; quantity: number }
type SaleSummary = { id: number; total: string; created_at: string }
type Payment = { method: keyof typeof methods; amount: string; reference: string; cash_received?: string }
type Receipt = SaleSummary & {
  subtotal: string; tax: string; customer_name: string; quote_id: number | null
  lines: { name: string; quantity: number; unit_price: string }[]
  payments: (Omit<Payment, 'cash_received'> & {
    pending: boolean; voided: boolean; cash_received: string | null; cash_change: string | null
  })[]
}
type Page = 'Caja' | 'Inventario' | 'Ventas' | 'Clientes' | 'Cotizaciones' | 'Compras' | 'Proveedores' | 'Conciliación' | 'Reportes'
type Checkout = {
  reference: string; payments: Payment[]; quote_id?: number; customer_id?: number
  items?: { product: number; quantity: number }[]
}

const methods = { cash: 'Efectivo', card: 'Tarjeta', deposit: 'Depósito', transfer: 'Transferencia' }
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const date = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' })
const formatAmount = (amount: string) => currency.format(Number(amount))

const api = <T,>(path: string, csrf?: string, payload?: unknown) => request<T>(path + '/', csrf, payload)

function App() {
  const [session, setSession] = useState<Session>()
  const [page, setPage] = useState<Page>('Caja')
  const [products, setProducts] = useState<Product[]>([])
  const [sales, setSales] = useState<SaleSummary[]>([])
  const [shift, setShift] = useState<Shift | null>(null)
  const [closing, setClosing] = useState<Shift | null>(null)
  const [cart, setCart] = useState<CartLine[]>([])
  const [query, setQuery] = useState('')
  const [payments, setPayments] = useState<Payment[]>([{ method: 'cash', amount: '', reference: '' }])
  const [checkout, setCheckout] = useState<Checkout>()
  const [saleCustomer, setSaleCustomer] = useState<Customer | null>(null)
  const [checkoutQuote, setCheckoutQuote] = useState<Quote | null>(null)
  const [attemptFailed, setAttemptFailed] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const [showReturns, setShowReturns] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [showProductForm, setShowProductForm] = useState(false)
  const [movementProduct, setMovementProduct] = useState<Product>()
  const receiptHeading = useRef<HTMLHeadingElement>(null)
  const user = session?.user
  const csrf = session?.csrf
  const canScan = page === 'Caja' && Boolean(shift) && !busy && !attemptFailed && !checkoutQuote

  useEffect(() => {
    void api<Session>('session').then((data) => {
      if (data.user && !data.user.sell) setPage('Inventario')
      setSession(data)
    }).catch((err) => setError(message(err)))
  }, [])
  useEffect(() => {
    if (!user) return
    void api<{ products: Product[] }>('products').then((data) => setProducts(data.products)).catch((err) => setError(message(err)))
    if (user.sell) {
      void api<ShiftStatus>('shift').then((data) => {
        setShift(data.shift)
        setClosing(data.last_closed)
      }).catch((err) => setError(message(err)))
    }
  }, [user])
  useEffect(() => {
    if (page !== 'Ventas' || !user) return
    void api<{ sales: SaleSummary[] }>('sales').then((data) => setSales(data.sales)).catch((err) => setError(message(err)))
  }, [page, user])
  useEffect(() => {
    if (receipt) receiptHeading.current?.focus()
  }, [receipt])

  const filtered = products.filter((product) =>
    [product.name, product.sku, product.barcode].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const subtotal = cart.reduce((sum, { product, quantity }) => sum + Math.round(Number(product.price) * 100) * quantity, 0)
  const taxes = cart.reduce((sum, { product, quantity }) => {
    const net = Math.round(Number(product.price) * 100) * quantity
    return sum + Number((BigInt(net) * BigInt(Math.round(Number(product.tax_rate) * 100)) + 5000n) / 10000n)
  }, 0)
  const total = checkoutQuote ? Number(checkoutQuote.total) : (subtotal + taxes) / 100
  const hasItems = cart.length > 0 || checkoutQuote !== null

  async function perform(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    setNotice('')
    try { await work() } catch (err) { setError(message(err)) } finally { setBusy(false) }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void perform(async () => {
      const result = await api<Session>('login', csrf, data)
      setPage(result.user?.sell ? 'Caja' : 'Inventario')
      setSession(result)
    })
  }

  function changeQuantity(product: Product, delta: number) {
    setCart((current) => {
      const quantity = Math.min((current.find((item) => item.product.id === product.id)?.quantity ?? 0) + delta, product.stock)
      const next = current.filter((item) => item.product.id !== product.id)
      if (quantity > 0) next.push({ product, quantity })
      return next.sort((left, right) => left.product.id - right.product.id)
    })
    setCheckout(undefined)
  }

  function scan(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    addScannedProduct(query, false)
  }

  function addScannedProduct(raw: string, camera: boolean) {
    const code = raw.trim()
    if (!canScan || !code) return
    setNotice('')
    setError('')
    const found = code.length <= 48 ? findScannedProduct(products, code) : undefined
    if (!found) {
      if (camera) setError('El código capturado no coincide con ningún producto del catálogo.')
      return
    }
    const reserved = cart.find((line) => line.product.id === found.id)?.quantity ?? 0
    if (reserved >= found.stock) {
      setError('No quedan unidades disponibles de ' + found.name + '.')
      return
    }
    changeQuantity(found, 1)
    setQuery('')
    setNotice(found.name + ' agregado a la venta.')
  }

  function changeShift(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const amount = new FormData(event.currentTarget).get('amount')
    const action = shift ? 'close' : 'open'
    void perform(async () => {
      const data = await api<{ shift: Shift }>('shift', csrf, { amount, action, shift_id: shift?.id })
      setShift(action === 'open' ? data.shift : null)
      setClosing(action === 'close' ? data.shift : null)
      if (action === 'close') {
        setCart([])
        setSaleCustomer(null)
        setReceipt(undefined)
      }
    })
  }

  function addProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void perform(async () => {
      await api('products', csrf, { ...data, stock: Number(data.stock) })
      setShowProductForm(false)
      setNotice('Producto registrado.')
      await refreshProducts()
    })
  }

  async function refreshProducts() {
    setProducts((await api<{ products: Product[] }>('products')).products)
  }

  function registerSale() {
    const submission = checkout ?? {
      reference: crypto.randomUUID(),
      ...(checkoutQuote ? { quote_id: checkoutQuote.id } : {
        items: cart.map(({ product, quantity }) => ({ product: product.id, quantity })),
        customer_id: saleCustomer?.id,
      }),
      payments: payments.map((payment, index) => ({
        ...payment, amount: payment.amount || (index === 0 && payments.length === 1 ? total.toFixed(2) : ''),
        cash_received: payment.method === 'cash' ? payment.cash_received || undefined : undefined,
      })),
    }
    setCheckout(submission)
    void perform(async () => {
      let result: { sale: Receipt }
      try {
        result = await api<{ sale: Receipt }>('sales', csrf, submission)
      } catch (err) {
        if (err instanceof ApiError && err.status < 500 && !attemptFailed) {
          setCheckout(undefined)
        } else {
          setAttemptFailed(true)
        }
        throw err
      }
      setAttemptFailed(false)
      setCheckout(undefined)
      setReceipt(result.sale)
      setCart([])
      setSaleCustomer(null)
      setCheckoutQuote(null)
      setPayments([{ method: 'cash', amount: '', reference: '' }])
      const [catalog, current] = await Promise.all([
        api<{ products: Product[] }>('products'), api<{ shift: Shift | null }>('shift'),
      ])
      setProducts(catalog.products)
      setShift(current.shift)
    })
  }

  function updatePayment(index: number, values: Partial<Payment>) {
    setPayments((current) => current.map((entry, position) => position === index ? { ...entry, ...values } : entry))
  }

  function navigate(nextPage: Page) {
    setQuery('')
    setError('')
    setNotice('')
    setReceipt(undefined)
    setMovementProduct(undefined)
    setPage(nextPage)
  }

  function openReceipt(saleId: number) {
    void perform(async () => {
      const result = await api<{ sale: Receipt }>('sales/' + saleId)
      setShowReturns(false)
      setReceipt(result.sale)
    })
  }

  async function refreshAfterReturn() {
    const [current] = await Promise.all([api<ShiftStatus>('shift'), refreshProducts()])
    setShift(current.shift)
    setClosing(current.last_closed)
  }

  function loadQuote(quote: Quote) {
    setCheckoutQuote(quote)
    setSaleCustomer(null)
    navigate('Caja')
  }

  function clearQuote() {
    setCheckoutQuote(null)
    setCheckout(undefined)
    setPayments([{ method: 'cash', amount: '', reference: '' }])
  }

  if (!user) return (
    <main className="login">
      <div className="login-brand"><span className="brand-mark">N</span> NovaERP</div>
      <form className="login-form" onSubmit={signIn}>
        <h1>Inicia sesión</h1>
        <p>Accede a tu espacio de trabajo.</p>
        <label>Usuario<input name="username" autoComplete="username" required autoFocus /></label>
        <label>Contraseña<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="alert" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !session}>Entrar</button>
        {!session && error && <button type="button" onClick={() => window.location.reload()}>Recargar</button>}
      </form>
    </main>
  )

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">N</span> NovaERP</div>
        <nav aria-label="Módulos">
          {user.sell && <button aria-current={page === 'Caja' ? 'page' : undefined} onClick={() => navigate('Caja')}>Caja</button>}
          <button aria-current={page === 'Inventario' ? 'page' : undefined} onClick={() => navigate('Inventario')}>Inventario</button>
          {user.view_customers && <button aria-current={page === 'Clientes' ? 'page' : undefined} onClick={() => navigate('Clientes')}>Clientes</button>}
          {user.view_quotes && <button aria-current={page === 'Cotizaciones' ? 'page' : undefined} onClick={() => navigate('Cotizaciones')}>Cotizaciones</button>}
          {user.view_suppliers && <button aria-current={page === 'Proveedores' ? 'page' : undefined} onClick={() => navigate('Proveedores')}>Proveedores</button>}
          {user.view_purchases && <button aria-current={page === 'Compras' ? 'page' : undefined} onClick={() => navigate('Compras')}>Compras</button>}
          {(user.sell || user.view_sales) && <button aria-current={page === 'Ventas' ? 'page' : undefined} onClick={() => navigate('Ventas')}>Ventas</button>}
          {user.view_reconciliation && <button aria-current={page === 'Conciliación' ? 'page' : undefined} onClick={() => navigate('Conciliación')}>Conciliación</button>}
          {user.view_sales && <button aria-current={page === 'Reportes' ? 'page' : undefined} onClick={() => navigate('Reportes')}>Reportes</button>}
        </nav>
        <div className="account">
          <strong>{user.name}</strong>
          <button disabled={busy || attemptFailed} onClick={() => void perform(async () => {
            setSession(await api<Session>('logout', csrf, {}))
            setCart([]); setProducts([]); setSales([]); setShift(null); setClosing(null)
            setPayments([{ method: 'cash', amount: '', reference: '' }]); setReceipt(undefined)
            setCheckout(undefined); setQuery(''); setShowProductForm(false)
            setSaleCustomer(null); setCheckoutQuote(null)
            setMovementProduct(undefined)
          })}>Cerrar sesión</button>
        </div>
      </aside>
      <main className="workspace">
        <header className="heading">
          <div><h1>{page}</h1></div>
          {page === 'Caja' && <span className={shift ? 'status open' : 'status'}>{shift ? 'Turno abierto' : 'Turno cerrado'}</span>}
          {page === 'Inventario' && user.manage_inventory && <button className="primary" onClick={() => setShowProductForm(!showProductForm)}>{showProductForm ? 'Ocultar formulario' : 'Nuevo producto'}</button>}
        </header>
        {error && <div className="alert" role="alert">{error}</div>}
        {notice && <div className="notice" role="status">{notice}</div>}
        {page === 'Caja' && <section className="panel shift">
          <div><h2>{shift ? 'Turno actual' : 'Abrir turno'}</h2>
            {shift && <p>Efectivo esperado <strong>{currency.format(Number(shift.expected_cash))}</strong></p>}
          </div>
          <form onSubmit={changeShift} key={shift ? 'close' : 'open'}>
            <label>{shift ? 'Efectivo contado' : 'Fondo inicial'}<input name="amount" type="number" min="0" step="0.01" required /></label>
            <button disabled={busy || attemptFailed || (Boolean(shift) && hasItems)}>{shift ? 'Cerrar turno' : 'Abrir turno'}</button>
          </form>
        </section>}
        {page === 'Caja' && closing && (
          <section className="panel shift-report" aria-labelledby="closing-title">
            <header className="closing-heading">
              <div>
                <h2 id="closing-title">Cierre de turno #{closing.id}</h2>
                <p>{date.format(new Date(closing.opened_at))} – {closing.closed_at && date.format(new Date(closing.closed_at))}</p>
              </div>
              <button className="print-action" onClick={() => window.print()}>Imprimir cierre</button>
            </header>
            <dl className="closing-totals">
              <div><dt>Ventas registradas</dt><dd>{closing.sale_count} · {formatAmount(closing.sales_total)}</dd></div>
              <div><dt>Reembolsos del turno</dt><dd>{formatAmount(closing.refunded_total)}</dd></div>
              <div><dt>Reembolsos en efectivo</dt><dd>{formatAmount(closing.refunded_cash)}</dd></div>
              <div><dt>Anulado sin reembolso</dt><dd>{formatAmount(closing.voided_total)}</dd></div>
              <div><dt>Fondo inicial</dt><dd>{formatAmount(closing.opening_cash)}</dd></div>
              <div><dt>Efectivo esperado</dt><dd>{formatAmount(closing.expected_cash)}</dd></div>
              <div><dt>Efectivo contado</dt><dd>{formatAmount(closing.counted_cash ?? '0')}</dd></div>
              <div><dt>Diferencia de caja</dt><dd>{formatAmount(closing.difference ?? '0')}</dd></div>
            </dl>
            <div className="table-wrap">
              <table>
                <caption>Totales por medio de pago</caption>
                <thead><tr><th>Método</th><th className="number">Confirmado</th><th className="number">Pendiente</th><th className="number">Reembolsado</th><th className="number">Anulado</th></tr></thead>
                <tbody>{closing.payment_totals.map((payment) => (
                  <tr key={payment.method}>
                    <td>{methods[payment.method]}</td>
                    <td className="number">{formatAmount(payment.confirmed)}</td>
                    <td className="number">{formatAmount(payment.pending)}</td>
                    <td className="number">{formatAmount(payment.refunded)}</td>
                    <td className="number">{formatAmount(payment.voided)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}
        {page === 'Inventario' && user.manage_inventory && showProductForm && <form className="panel product-form" onSubmit={addProduct}>
          <h2>Registrar producto</h2>
          <div className="form-grid">
            <label>SKU<input name="sku" required maxLength={48} /></label>
            <label>Nombre<input name="name" required maxLength={140} /></label>
            <label>Código de barras<input name="barcode" maxLength={48} /></label>
            <label>Precio antes de ITBIS<input name="price" type="number" min="0.01" step="0.01" required /></label>
            <label>ITBIS (%)<input name="tax_rate" type="number" min="0" max="100" step="0.01" defaultValue="0" required /></label>
            <label>Stock inicial<input name="stock" type="number" min="0" max="1000000" defaultValue="0" required /></label>
          </div>
          <button className="primary" disabled={busy}>Guardar producto</button>
        </form>}
        {page === 'Clientes' && <CustomersPage csrf={csrf} canAdd={user.add_customer} canEdit={user.change_customer} />}
        {page === 'Proveedores' && <CustomersPage directory="suppliers" csrf={csrf} canAdd={user.add_supplier} canEdit={user.change_supplier} />}
        {page === 'Compras' && <PurchasesPage csrf={csrf} products={products}
          canCreate={user.add_purchase} canReceive={user.receive_purchase} onStockChange={refreshProducts} />}
        {page === 'Conciliación' && <ReconciliationPage csrf={csrf} canConfirm={user.confirm_payment} />}
        {page === 'Reportes' && <SalesReportPage />}
        {page === 'Cotizaciones' && <QuotesPage csrf={csrf} products={products}
          canAdd={user.add_quote && user.view_customers} canSell={user.sell && !hasItems && !attemptFailed && !busy}
          onConvert={loadQuote} />}
        {page === 'Ventas' ? <section className="panel"><h2>Ventas recientes</h2>
          {sales.length ? <div className="table-wrap"><table>
            <thead><tr><th>Venta</th><th>Fecha</th><th className="number">Total</th><th aria-label="Acciones" /></tr></thead>
            <tbody>{sales.map((sale) => <tr key={sale.id}>
              <td>#{sale.id}</td><td>{date.format(new Date(sale.created_at))}</td>
              <td className="number">{formatAmount(sale.total)}</td>
              <td><button type="button" aria-label={'Ver ticket de venta ' + sale.id} disabled={busy} onClick={() => openReceipt(sale.id)}>Ver ticket</button></td>
            </tr>)}</tbody>
          </table></div>
            : <p className="empty">Todavía no hay ventas registradas.</p>}
        </section> : (page === 'Caja' || page === 'Inventario') && <div className={page === 'Caja' ? 'register' : undefined}>
          <section className="panel catalog">
            <h2>{page === 'Caja' ? 'Productos' : 'Inventario disponible'}</h2>
            <input aria-label="Buscar productos" placeholder="Busca por nombre, SKU o código de barras" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={scan} />
            {page === 'Caja' && (canScan
              ? <BarcodeScanner onCode={(code) => addScannedProduct(code, true)} />
              : <div className="barcode-scanner"><button type="button" disabled>Escanear con cámara</button></div>)}
            {filtered.length ? <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="number">Stock</th><th className="number">Precio</th>
                {(page === 'Caja' || user.view_movements) && <th aria-label="Acciones" />}</tr></thead>
              <tbody>{filtered.map((product) => <tr key={product.id}>
                <td><strong>{product.name}</strong><small>{product.sku}</small></td>
                <td className="number">{product.stock}</td>
                <td className="number">{currency.format(Number(product.price))}</td>
                {page === 'Caja' && <td><button aria-label={'Agregar ' + product.name} disabled={!shift || !product.stock || busy || attemptFailed || Boolean(checkoutQuote)} onClick={() => changeQuantity(product, 1)}>Agregar</button></td>}
                {page === 'Inventario' && user.view_movements && <td><button aria-label={'Ver movimientos de ' + product.name}
                  onClick={() => setMovementProduct(product)}>Movimientos</button></td>}
              </tr>)}</tbody>
            </table></div> : <p className="empty">{query ? 'No encontramos productos con esa búsqueda.' : 'Todavía no hay productos en el catálogo.'}</p>}
          </section>
          {page === 'Caja' && <section className="panel cart">
            <h2>Venta actual</h2>
            {!hasItems && <p className="empty">{shift ? 'Agrega un producto para comenzar.' : 'Abre un turno para agregar productos.'}</p>}
            {checkoutQuote ? <div className="quote-in-cart">
              <strong>Cotización #{checkoutQuote.id} · {checkoutQuote.customer_name}</strong>
              {checkoutQuote.lines.map((line, index) => <p key={index}>{line.quantity} × {line.name}</p>)}
              <button disabled={busy || attemptFailed} onClick={clearQuote}>Retirar cotización</button>
            </div> : user.view_customers && hasItems && <fieldset disabled={busy || attemptFailed}>
              <CustomerPicker customer={saleCustomer} onSelect={setSaleCustomer} optional />
            </fieldset>}
            {cart.map(({ product, quantity }) => <div className="cart-item" key={product.id}>
              <strong>{product.name}</strong><div className="stepper">
                <button disabled={busy || attemptFailed} aria-label={'Quitar una unidad de ' + product.name} onClick={() => changeQuantity(product, -1)}>−</button>
                <span>{quantity}</span>
                <button disabled={quantity >= product.stock || busy || attemptFailed} aria-label={'Agregar una unidad de ' + product.name} onClick={() => changeQuantity(product, 1)}>+</button>
              </div>
            </div>)}
            <dl><div><dt>Subtotal</dt><dd>{formatAmount(checkoutQuote?.subtotal ?? String(subtotal / 100))}</dd></div>
              <div><dt>ITBIS</dt><dd>{formatAmount(checkoutQuote?.tax ?? String(taxes / 100))}</dd></div>
              <div className="total"><dt>Total</dt><dd>{currency.format(total)}</dd></div>
            </dl>
            {hasItems && <form onSubmit={(event) => { event.preventDefault(); registerSale() }}>
              <fieldset disabled={busy || attemptFailed}>
                <legend>Medios de pago</legend>
                {payments.map((payment, index) => {
                  const applied = Number(payment.amount || (payments.length === 1 ? total.toFixed(2) : '0'))
                  const change = Math.round(Number(payment.cash_received) * 100) - Math.round(applied * 100)
                  return (
                    <div className="payment" key={index}>
                      <label>Método<select value={payment.method} onChange={(event) => updatePayment(index, {
                        method: event.target.value as Payment['method'], reference: '', cash_received: undefined,
                      })}>
                        {Object.entries(methods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                      </select></label>
                      <label>Importe aplicado<input type="number" min="0.01" step="0.01" value={payment.amount}
                        required={payments.length > 1} placeholder={payments.length === 1 ? total.toFixed(2) : ''}
                        onChange={(event) => updatePayment(index, { amount: event.target.value })} /></label>
                      {payment.method === 'cash' ? (
                        <>
                          <label>Efectivo recibido<input type="number" inputMode="decimal" min={Math.max(applied, 0.01).toFixed(2)}
                            max="9999999999.99" step="0.01" value={payment.cash_received ?? ''}
                            placeholder="Opcional" onChange={(event) => updatePayment(index, { cash_received: event.target.value })} /></label>
                          {payment.cash_received && <p className="cash-change" aria-live="polite">
                            {change >= 0 ? 'Cambio ' : 'Faltan '}<strong>{currency.format(Math.abs(change) / 100)}</strong>
                          </p>}
                        </>
                      ) : <label>Referencia<input required maxLength={80} value={payment.reference}
                        onChange={(event) => updatePayment(index, { reference: event.target.value })} /></label>}
                      {payments.length > 1 && <button type="button" onClick={() => setPayments((current) =>
                        current.filter((_, position) => position !== index),
                      )}>Quitar pago</button>}
                    </div>
                  )
                })}
                <button type="button" disabled={payments.length >= 8} onClick={() => setPayments((current) => [...current, { method: 'cash', amount: '', reference: '' }])}>Agregar otro pago</button>
              </fieldset>
              <button className="primary charge" disabled={busy || !shift}>{attemptFailed ? 'Reintentar el mismo cobro' : 'Registrar cobro'}</button>
              {attemptFailed && <button type="button" disabled={busy} onClick={() => { setAttemptFailed(false); setCart([]); setSaleCustomer(null); clearQuote(); navigate('Ventas') }}>Revisar ventas antes de iniciar otro cobro</button>}
            </form>}
          </section>}
        </div>}
        {page === 'Inventario' && movementProduct && <StockMovements key={movementProduct.id} product={movementProduct}
          csrf={csrf} viewCounts={user.view_stock_counts} canRecord={user.add_stock_count}
          canReview={user.review_stock_count} onStockChange={refreshProducts}
          onClose={() => setMovementProduct(undefined)} />}
        {receipt && <section className="panel receipt">
          <h2 ref={receiptHeading} tabIndex={-1}>Ticket interno #{receipt.id}</h2><p>{date.format(new Date(receipt.created_at))}</p>
          {receipt.customer_name && <p>{receipt.customer_name}</p>}
          {receipt.quote_id && <p>Cotización #{receipt.quote_id}</p>}
          {receipt.lines.map((line, index) => <p key={index}>{line.quantity} × {line.name} · {currency.format(Number(line.unit_price))}</p>)}
          <p>Subtotal {formatAmount(receipt.subtotal)} · ITBIS {formatAmount(receipt.tax)}</p>
          <strong>Total {formatAmount(receipt.total)}</strong>
          <ul className="ticket-payments">{receipt.payments.map((payment, index) => (
            <li key={index}>
              {methods[payment.method]} · {formatAmount(payment.amount)}
              {payment.voided ? ' · Anulado sin reembolso' : payment.pending && ' · Pendiente de verificación'}
              {payment.cash_received != null && payment.cash_change != null && (
                <small>Recibido {formatAmount(payment.cash_received)} · Cambio {formatAmount(payment.cash_change)}</small>
              )}
            </li>
          ))}</ul>
          <div className="receipt-actions">
            {(!showReturns || page !== 'Ventas') && <button onClick={() => window.print()}>Imprimir ticket</button>}
            {page === 'Ventas' && <button onClick={() => setShowReturns(!showReturns)}>
              {showReturns ? 'Ocultar devoluciones' : 'Devoluciones y anulaciones'}
            </button>}
            <button onClick={() => setReceipt(undefined)}>Cerrar ticket</button>
          </div>
        </section>}
        {page === 'Ventas' && receipt && showReturns && <SaleReturns key={receipt.id} saleId={receipt.id}
          canReturn={user.return_sales} hasShift={Boolean(shift)} csrf={csrf} onSaved={refreshAfterReturn} />}
      </main>
    </div>
  )
}

export default App
