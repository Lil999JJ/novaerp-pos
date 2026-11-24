import { useToast } from './toast-context'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  ArrowDown, Banknote, Barcode, Boxes, ChartNoAxesCombined, CreditCard, FileText, History, Landmark, LayoutDashboard,
  LogOut, Menu, Minus, Moon, PackageOpen, Pencil, Plus, ReceiptText, Search, ShieldCheck, ShoppingBag, ShoppingBasket,
  Store, Sun, Truck, UsersRound, Wallet, X,
} from 'lucide-react'
import { api as request, ApiError, message } from './api'
import { CustomerPicker, CustomersPage, QuotesPage, type Customer, type Quote } from './Commerce'
import { PurchasesPage, StockMovements } from './Purchases'
import { ReconciliationPage, SalesReportPage } from './Finance'
import { BarcodeScanner } from './BarcodeScanner'
import { findScannedProduct } from './barcode'
import { SaleReturns } from './SaleReturns'
import { SalesHistory } from './SalesHistory'
import { InventoryReport } from './InventoryReport'
import { ProductImport } from './ProductImport'
import { UserManagement } from './UserManagement'
import { PasswordRecoveryForm, type RecoveryLink } from './PasswordRecovery'
import { MfaSettings } from './MfaSettings'
import { AccessLayout, AccessPassword } from './AccessLayout'
import { AuditLog } from './AuditLog'
import { Payables } from './Payables'
import { Receivables } from './Receivables'
import { Dashboard } from './Dashboard'
import { PdfButton } from './PdfButton'
import type { Printable } from './print-pdf'
import { ShiftClosingDocument, ShiftClosingsPage, type Shift } from './ShiftClosings'
import { cashDirections, methods } from './payments'
import './App.css'
import './Register.css'
import './Operations.css'

type User = {
  mfa_setup_required?: boolean
  name: string; manage_users: boolean; mfa_enabled: boolean; manage_inventory: boolean; change_products: boolean; sell: boolean; view_sales: boolean; view_shift_closings: boolean; view_audit_log: boolean
  view_customers: boolean; add_customer: boolean; change_customer: boolean
  view_quotes: boolean; add_quote: boolean
  view_suppliers: boolean; add_supplier: boolean; change_supplier: boolean
  view_purchases: boolean; add_purchase: boolean; receive_purchase: boolean; view_movements: boolean
  return_purchase: boolean; add_supplier_credit: boolean
  view_reconciliation: boolean; confirm_payment: boolean
  view_stock_counts: boolean; add_stock_count: boolean; review_stock_count: boolean
  return_sales: boolean
  view_payables: boolean; add_payable: boolean; add_payable_payment: boolean
  view_receivables: boolean; add_receivable_payment: boolean; sell_on_credit: boolean
}
type Session = { user: User | null; csrf: string; mfa_required?: boolean }
type Product = { id: number; sku: string; name: string; barcode: string | null; price: string; tax_rate: string; stock: number; active: boolean }
type ShiftStatus = { shift: Shift | null; last_closed: Shift | null }
type CashMovementRequest = { shift_id: number; reference: string; direction: string; amount: string; reason: string }
type CartLine = { product: Product; quantity: number }
type SaleSummary = { id: number; total: string; created_at: string }
type Payment = { method: keyof typeof methods; amount: string; reference: string; cash_received?: string }
type Receipt = SaleSummary & {
  credit_due_on: string | null
  subtotal: string; tax: string; customer_name: string; quote_id: number | null
  lines: { name: string; quantity: number; unit_price: string }[]
  payments: (Omit<Payment, 'cash_received'> & {
    pending: boolean; voided: boolean; cash_received: string | null; cash_change: string | null
  })[]
}
type Page = 'Dashboard' | 'Caja' | 'Inventario' | 'Ventas' | 'Clientes' | 'Cotizaciones' | 'Compras' | 'Proveedores' | 'Conciliación' | 'Reportes' | 'Cierres de caja' | 'Reporte de inventario' | 'Usuarios' | 'Mi seguridad' | 'Bitácora' | 'Cuentas por pagar' | 'Cuentas por cobrar'
type Checkout = {
  reference: string; payments: Payment[]; quote_id?: number; customer_id?: number
  credit_due_on?: string
  items?: { product: number; quantity: number }[]
}

const paymentIcons = { cash: Banknote, card: CreditCard, deposit: Landmark, transfer: Wallet }
const tenderOrder = ['cash', 'card', 'transfer', 'deposit'] as const
type RegisterTheme = 'light' | 'dark'
const registerThemeKey = 'novaerp.register-theme'

function readRegisterTheme(): RegisterTheme {
  try {
    const preference = window.localStorage.getItem(registerThemeKey)
    if (preference === 'light' || preference === 'dark') return preference
  } catch {
    // The register remains usable when browser storage is unavailable.
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const date = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' })
const dateOnly = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const formatAmount = (amount: string) => currency.format(Number(amount))

function receiptPdf(receipt: Receipt): Printable {
  const details: [string, string][] = [['Fecha', date.format(new Date(receipt.created_at))]]
  if (receipt.customer_name) details.push(['Cliente', receipt.customer_name])
  if (receipt.quote_id) details.push(['Cotización', '#' + receipt.quote_id])
  if (receipt.credit_due_on) details.push(['Vence el crédito', dateOnly.format(new Date(receipt.credit_due_on))])

  const payments = receipt.payments.map((payment): [string, string][] => {
    const label = methods[payment.method] + (payment.voided ? ' · Anulado' : payment.pending ? ' · Pendiente' : '')
    const values: [string, string][] = [[label, formatAmount(payment.amount)]]
    if (payment.cash_received != null && payment.cash_change != null) {
      values.push(['Recibido', formatAmount(payment.cash_received)], ['Cambio', formatAmount(payment.cash_change)])
    }
    return values
  }).flat()

  return {
    fileName: 'ticket-' + receipt.id,
    title: 'Ticket interno #' + receipt.id,
    details,
    sections: [
      { title: 'Artículos', columns: ['Producto', 'Cant.', 'Importe'], numbers: [1, 2],
        rows: receipt.lines.map((line) => [
          line.name + '\n' + formatAmount(line.unit_price) + ' c/u', String(line.quantity),
          currency.format(Math.round(Number(line.unit_price) * 100) * line.quantity / 100),
        ]) },
      { values: [['Subtotal', formatAmount(receipt.subtotal)], ['ITBIS', formatAmount(receipt.tax)]],
        total: ['Total', formatAmount(receipt.total)] },
      { title: 'Pagos', values: payments },
    ],
  }
}

const api = <T,>(path: string, csrf?: string, payload?: unknown) => request<T>(path + '/', csrf, payload)
const loadProducts = (user?: User | null) => request<{ products: Product[] }>(
  user?.change_products || user?.view_movements ? 'products/?include_inactive=1' : 'products/',
)

function readRecoveryLink(): RecoveryLink | undefined {
  const match = /^#recuperar\/([1-9]\d{0,18})\/([A-Za-z0-9_-]{43})$/.exec(window.location.hash)
  return match ? { userId: match[1], token: match[2] } : undefined
}

function App() {
  const [session, setSession] = useState<Session>()
  const [recovery, setRecovery] = useState(readRecoveryLink)
  const [page, setPage] = useState<Page>('Dashboard')
  const [registerTheme, setRegisterTheme] = useState(readRegisterTheme)
  const [changingTheme, setChangingTheme] = useState(false)
  const [glideTender, setGlideTender] = useState(false)
  const [products, setProducts] = useState<Product[]>([])
  const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [shift, setShift] = useState<Shift | null>(null)
  const [closing, setClosing] = useState<Shift | null>(null)
  const [cart, setCart] = useState<CartLine[]>([])
  const [query, setQuery] = useState('')
  const [payments, setPayments] = useState<Payment[]>([{ method: 'cash', amount: '', reference: '' }])
  const [onCredit, setOnCredit] = useState(false)
  const [checkout, setCheckout] = useState<Checkout>()
  const [saleCustomer, setSaleCustomer] = useState<Customer | null>(null)
  const [checkoutQuote, setCheckoutQuote] = useState<Quote | null>(null)
  const [attemptFailed, setAttemptFailed] = useState(false)
  const [receipt, setReceipt] = useState<Receipt>()
  const [showReturns, setShowReturns] = useState(false)
  const [error, setError] = useState('')
  const { notify, clear: clearNotices } = useToast()
  const [busy, setBusy] = useState(false)
  const [productForm, setProductForm] = useState<Product | 'new'>()
  const [showProductImport, setShowProductImport] = useState(false)
  const [catalogFilter, setCatalogFilter] = useState('active')
  const [movementProduct, setMovementProduct] = useState<Product>()
  const [menuOpen, setMenuOpen] = useState(false)
  const moduleMenu = useRef<HTMLDialogElement>(null)
  const [showOpenShift, setShowOpenShift] = useState(false)
  const [showCheckout, setShowCheckout] = useState(false)
  const [creditDueOn, setCreditDueOn] = useState('')
  const [showCloseShift, setShowCloseShift] = useState(false)
  const [showCashMovement, setShowCashMovement] = useState(false)
  const [cashAttempt, setCashAttempt] = useState<CashMovementRequest>()
  const productSearch = useRef<HTMLInputElement>(null)
  const productFormHeading = useRef<HTMLHeadingElement>(null)
  const basketHeading = useRef<HTMLHeadingElement>(null)
  const receiptHeading = useRef<HTMLHeadingElement>(null)
  const receiptTrigger = useRef<HTMLButtonElement>(null)
  const user = session?.user
  const csrf = session?.csrf
  const canScan = page === 'Caja' && Boolean(shift) && !busy && !attemptFailed && !checkoutQuote
  const inventoryPage = page === 'Inventario' || page === 'Reporte de inventario'

  useEffect(() => {
    if (!changingTheme) return
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => setChangingTheme(false))
    })
    return () => window.cancelAnimationFrame(frame)
  }, [changingTheme, registerTheme])

  useEffect(() => {
    function consumeLink() {
      const link = readRecoveryLink()
      if (link) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search)
        setRecovery(link)
      }
    }
    consumeLink()
    window.addEventListener('hashchange', consumeLink)
    return () => window.removeEventListener('hashchange', consumeLink)
  }, [])

  useEffect(() => {
    if (page !== 'Caja' || !user) return
    function focusSearch(event: globalThis.KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return
      if (event.key === 'F2' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        productSearch.current?.select()
        productSearch.current?.focus()
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [page, user])

  useEffect(() => {
    void api<Session>('session').then(setSession).catch((err) => setError(message(err)))
  }, [])
  useEffect(() => {
    if (!user || user.mfa_setup_required) return
    void loadProducts(user).then((data) => {
      setProducts(data.products)
      setCatalogState('ready')
    }).catch((err) => {
      setCatalogState('failed')
      setError(message(err))
    })
    if (user.sell) {
      void api<ShiftStatus>('shift').then((data) => {
        setShift(data.shift)
        setClosing(data.last_closed)
      }).catch((err) => setError(message(err)))
    }
  }, [user])
  useEffect(() => {
    if (receipt) receiptHeading.current?.focus()
  }, [receipt])
  useEffect(() => {
    if (productForm) productFormHeading.current?.focus()
  }, [productForm])

  const activeProducts = products.filter((product) => product.active)
  const visibleProducts = page === 'Caja' || catalogFilter === 'active' ? activeProducts
    : catalogFilter === 'inactive' ? products.filter((product) => !product.active) : products
  const filtered = visibleProducts.filter((product) =>
    [product.name, product.sku, product.barcode].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const subtotal = cart.reduce((sum, { product, quantity }) => sum + Math.round(Number(product.price) * 100) * quantity, 0)
  const taxes = cart.reduce((sum, { product, quantity }) => {
    const net = Math.round(Number(product.price) * 100) * quantity
    return sum + Number((BigInt(net) * BigInt(Math.round(Number(product.tax_rate) * 100)) + 5000n) / 10000n)
  }, 0)
  const total = checkoutQuote ? Number(checkoutQuote.total) : (subtotal + taxes) / 100
  const hasItems = cart.length > 0 || checkoutQuote !== null
  const basketQuantity = (checkoutQuote?.lines ?? cart).reduce((sum, line) => sum + line.quantity, 0)
  const cartQuantities = new Map(cart.map(({ product, quantity }) => [product.id, quantity]))

  async function perform(work: () => Promise<void>, group = 'app-action') {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (err) {
      const detail = message(err)
      setError(detail)
      notify(detail, 'error', group)
    } finally { setBusy(false) }
  }

  function changeRegisterTheme(theme: RegisterTheme) {
    if (theme === registerTheme) return
    setChangingTheme(true)
    setRegisterTheme(theme)
    notify(theme === 'light' ? 'Modo claro activado.' : 'Modo oscuro activado.', 'info', 'theme')
    try {
      window.localStorage.setItem(registerThemeKey, theme)
    } catch {
      // The current view still uses the chosen theme.
    }
  }

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void perform(async () => {
      const result = await api<Session>(session?.mfa_required ? 'mfa/verify' : 'login', csrf, data)
      setPage('Dashboard')
      setSession(result)
      if (result.user) notify('Sesión iniciada.', 'success', 'app-action')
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
    notify(delta > 0 ? product.name + ' agregado a la venta.' : 'Se quitó una unidad de ' + product.name + '.', 'info', 'cart')
  }

  function scan(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    addScannedProduct(query, false)
  }

  function addScannedProduct(raw: string, camera: boolean) {
    const code = raw.trim()
    if (!canScan || !code) return
    setError('')
    const found = code.length <= 48 ? findScannedProduct(activeProducts, code) : undefined
    if (!found) {
      const detail = 'El código no coincide con ningún producto del catálogo.'
      if (camera) setError(detail)
      notify(detail, 'error', 'cart')
      return
    }
    const reserved = cart.find((line) => line.product.id === found.id)?.quantity ?? 0
    if (reserved >= found.stock) {
      const detail = 'No quedan unidades disponibles de ' + found.name + '.'
      setError(detail)
      notify(detail, 'error', 'cart')
      return
    }
    changeQuantity(found, 1)
    setQuery('')
  }

  function changeShift(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const amount = new FormData(event.currentTarget).get('amount')
    const action = shift ? 'close' : 'open'
    void perform(async () => {
      const data = await api<{ shift: Shift }>('shift', csrf, { amount, action, shift_id: shift?.id })
      setShift(action === 'open' ? data.shift : null)
      setClosing(action === 'close' ? data.shift : null)
      notify(action === 'open' ? 'Turno de caja abierto.' : 'Turno de caja cerrado.', 'success', 'app-action')
      setShowOpenShift(false)
      setShowCloseShift(false)
      setShowCashMovement(false)
      if (action === 'close') {
        setCart([])
        setSaleCustomer(null)
        setReceipt(undefined)
      }
    })
  }

  function saveCashMovement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!shift || busy) return
    const fields = new FormData(event.currentTarget)
    const payload = cashAttempt ?? {
      shift_id: shift.id, reference: crypto.randomUUID(),
      direction: String(fields.get('direction')), amount: String(fields.get('amount')), reason: String(fields.get('reason')),
    }
    setCashAttempt(payload)
    void perform(async () => {
      try {
        await api('shift/movements', csrf, payload)
      } catch (failure) {
        if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) setCashAttempt(undefined)
        throw failure
      }
      const current = await api<ShiftStatus>('shift')
      setShift(current.shift)
      setClosing(current.last_closed)
      setCashAttempt(undefined)
      setShowCashMovement(false)
      notify('Movimiento de efectivo registrado.', 'success', 'app-action')
    })
  }

  function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!productForm || busy || attemptFailed) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void perform(async () => {
      if (productForm === 'new') {
        await api('products', csrf, { ...data, stock: Number(data.stock) })
        setProductForm(undefined)
        notify('Producto registrado.', 'success', 'app-action')
        await refreshProducts().catch(() => {
          const detail = 'El producto se guardó. Recarga la página para actualizar el catálogo.'
          setError(detail)
          notify(detail, 'error', 'refresh')
        })
        return
      }
      const { product } = await api<{ product: Product }>('products/' + productForm.id, csrf, {
        ...data, active: data.active === 'true',
      })
      setProducts((current) => current.map((entry) => entry.id === product.id ? product : entry)
        .sort((left, right) => left.name.localeCompare(right.name, 'es-DO') || left.id - right.id))
      setMovementProduct((current) => current?.id === product.id ? product : current)
      const line = cart.find((entry) => entry.product.id === product.id)
      const quantity = product.active ? Math.min(product.stock, line?.quantity ?? 0) : 0
      const changedCartTotal = line && (
        quantity !== line.quantity || product.price !== line.product.price || product.tax_rate !== line.product.tax_rate
      )
      if (line) {
        setCart((current) => current.flatMap((entry) => entry.product.id !== product.id
          ? [entry] : quantity ? [{ product, quantity }] : []))
      }
      if (changedCartTotal) {
        setCheckout(undefined)
        setPayments([{ method: 'cash', amount: '', reference: '' }])
      }
      notify(changedCartTotal ? 'Producto actualizado. Revisa el carrito y los pagos antes de cobrar.' : 'Producto actualizado.',
        'success', 'app-action')
      setProductForm(undefined)
    })
  }

  async function refreshProducts() {
    setProducts((await loadProducts(user)).products)
    setCatalogState('ready')
  }

  function registerSale(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const creditDue = new FormData(event.currentTarget).get('credit_due_on')
    if (onCredit && !checkout && typeof creditDue !== 'string') return
    const submission = checkout ?? {
      reference: crypto.randomUUID(),
      ...(checkoutQuote ? { quote_id: checkoutQuote.id } : {
        items: cart.map(({ product, quantity }) => ({ product: product.id, quantity })),
        customer_id: saleCustomer?.id,
      }),
      credit_due_on: onCredit && typeof creditDue === 'string' ? creditDue : undefined,
      payments: onCredit ? [] : payments.map((payment, index) => ({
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
      setShowCheckout(false)
      setCreditDueOn('')
      setReceipt(result.sale)
      notify('Venta #' + result.sale.id + ' registrada.', 'success', 'cart')
      setCart([])
      setSaleCustomer(null)
      setCheckoutQuote(null)
      setOnCredit(false)
      setPayments([{ method: 'cash', amount: '', reference: '' }])
      const [catalog, current] = await Promise.allSettled([
        loadProducts(user), api<{ shift: Shift | null }>('shift'),
      ])
      if (catalog.status === 'fulfilled') setProducts(catalog.value.products)
      if (current.status === 'fulfilled') setShift(current.value.shift)
      if (catalog.status === 'rejected' || current.status === 'rejected') {
        const detail = 'La venta se guardó. Recarga la página para actualizar el turno y el inventario.'
        setError(detail)
        notify(detail, 'error', 'refresh')
      }
    }, 'cart')
  }

  function updatePayment(index: number, values: Partial<Payment>) {
    setPayments((current) => current.map((entry, position) => position === index ? { ...entry, ...values } : entry))
  }

  function navigate(nextPage: Page) {
    moduleMenu.current?.close()
    if (nextPage !== page) window.scrollTo({ top: 0, behavior: 'instant' })
    setQuery('')
    setError('')
    setReceipt(undefined)
    setMovementProduct(undefined)
    setProductForm(undefined)
    setShowProductImport(false)
    setMenuOpen(false)
    setShowOpenShift(false)
    setShowCloseShift(false)
    setShowCheckout(false)
    setPage(nextPage)
  }

  function openReceipt(saleId: number, trigger: HTMLButtonElement) {
    void perform(async () => {
      const result = await api<{ sale: Receipt }>('sales/' + saleId)
      receiptTrigger.current = trigger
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
    notify('Cotización #' + quote.id + ' agregada a la venta.', 'info', 'cart')
  }

  function clearQuote() {
    if (checkoutQuote) notify('Cotización retirada de la venta.', 'info', 'cart')
    setCheckoutQuote(null)
    setCheckout(undefined)
    setPayments([{ method: 'cash', amount: '', reference: '' }])
  }

  const appearance = { theme: registerTheme, onThemeChange: changeRegisterTheme }

  if (recovery) return <PasswordRecoveryForm key={recovery.token} recovery={recovery} csrf={csrf} sessionError={error} appearance={appearance}
    onReturn={() => window.location.reload()} />

  if (!user && session?.mfa_required) return <AccessLayout key="mfa-challenge" {...appearance}>
    <form className="access-form" onSubmit={signIn} aria-busy={busy}>
      <header><h1>Verifica tu identidad</h1><p>Usa tu app de autenticación o un código de respaldo.</p></header>
      <label>Código del autenticador o de respaldo<input name="code" required maxLength={32} autoComplete="one-time-code" /></label>
      {error && <p className="alert" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Verificando…' : 'Verificar'}</button>
      <button type="button" disabled={busy} onClick={() => void perform(async () => {
        setSession(await api<Session>('mfa/cancel', csrf, {}))
      })}>Volver</button>
    </form>
  </AccessLayout>

  if (!user) return (
    <AccessLayout key="sign-in" {...appearance}>
      <form className="access-form" onSubmit={signIn} aria-busy={busy}>
        <header><h1>Inicia sesión</h1><p>Ingresa tus credenciales para acceder a NovaERP.</p></header>
        <label>Usuario<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required /></label>
        <AccessPassword />
        {error && <p className="alert" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !session}>{busy ? 'Entrando…' : session ? 'Entrar' : 'Conectando…'}</button>
        <p className="access-help">Si olvidaste tu contraseña, solicita un enlace a Administración.</p>
        {!session && error && <button type="button" onClick={() => window.location.reload()}>Recargar</button>}
      </form>
    </AccessLayout>
  )

  if (user.mfa_setup_required && csrf) return <AccessLayout key="mfa-setup" {...appearance}>
    <section className="access-form">
      <header><h1>Protege tu cuenta</h1><p>Configura la verificación en dos pasos para acceder al sistema.</p></header>
      {error && <p className="alert" role="alert">{error}</p>}
      <MfaSettings csrf={csrf} enabled={false} onEnabled={() =>
        setSession((current) => current?.user
          ? { ...current, user: { ...current.user, mfa_enabled: true, mfa_setup_required: false } } : current)
      } />
      <button type="button" disabled={busy} onClick={() => void perform(async () => {
        setSession(await api<Session>('logout', csrf, {}))
        clearNotices()
      })}>Cerrar sesión</button>
    </section>
  </AccessLayout>

  const modules: { title: string; items: { label: Page; icon: typeof Store; visible: boolean }[] }[] = [
    { title: 'Operación', items: [
      { label: 'Dashboard', icon: LayoutDashboard, visible: true },
      { label: 'Caja', icon: Store, visible: user.sell },
      { label: 'Ventas', icon: ReceiptText, visible: user.sell || user.view_sales },
      { label: 'Cotizaciones', icon: FileText, visible: user.view_quotes },
    ] },
    { title: 'Gestión', items: [
      { label: 'Inventario', icon: Boxes, visible: true },
      { label: 'Reporte de inventario', icon: ChartNoAxesCombined, visible: user.view_movements },
      { label: 'Clientes', icon: UsersRound, visible: user.view_customers },
      { label: 'Proveedores', icon: Truck, visible: user.view_suppliers },
      { label: 'Compras', icon: ShoppingBag, visible: user.view_purchases },
    ] },
    { title: 'Finanzas', items: [
      { label: 'Cuentas por pagar', icon: FileText, visible: user.view_payables },
      { label: 'Cuentas por cobrar', icon: FileText, visible: user.view_receivables },
      { label: 'Conciliación', icon: Landmark, visible: user.view_reconciliation },
      { label: 'Cierres de caja', icon: Wallet, visible: user.view_shift_closings },
      { label: 'Reportes', icon: ChartNoAxesCombined, visible: user.view_sales },
    ] },
    { title: 'Administración', items: [
      { label: 'Usuarios', icon: UsersRound, visible: user.manage_users },
      { label: 'Bitácora', icon: FileText, visible: user.view_audit_log },
    ] },
    { title: 'Cuenta', items: [
      { label: 'Mi seguridad', icon: ShieldCheck, visible: true },
    ] },
  ]
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase()
  const editingProduct = productForm === 'new' ? undefined : productForm
  const moduleLinks = <>
        <nav id="app-modules" aria-label="Módulos">
          {modules.map(({ title, items }) => items.some((item) => item.visible) && (
            <div className="nav-group" key={title}>
              <p>{title}</p>
              {items.filter((item) => item.visible).map(({ label, icon: Icon }) => (
                <button key={label} aria-current={page === label ? 'page' : undefined} onClick={() => navigate(label)}>
                  <Icon size={18} aria-hidden="true" />{label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="account">
          <div className="account-user"><span aria-hidden="true">{initials}</span><strong>{user.name}</strong></div>
          <button disabled={busy || attemptFailed} aria-label="Cerrar sesión" title="Cerrar sesión" onClick={() => void perform(async () => {
            setSession(await api<Session>('logout', csrf, {}))
            clearNotices()
            notify('Sesión cerrada.', 'info')
            setCart([]); setProducts([]); setShift(null); setClosing(null)
            setPayments([{ method: 'cash', amount: '', reference: '' }]); setReceipt(undefined)
            setOnCredit(false)
            setCreditDueOn('')
            setCheckout(undefined); setQuery('')
            setSaleCustomer(null); setCheckoutQuote(null)
            setMovementProduct(undefined)
            setProductForm(undefined)
            setShowProductImport(false)
            setCatalogFilter('active')
            setMenuOpen(false)
            setShowCloseShift(false)
            setShowCashMovement(false)
            setCashAttempt(undefined)
            setCatalogState('loading')
          })}><LogOut size={18} aria-hidden="true" /></button>
        </div>
  </>

  return (
    <div className="shell" data-theme={registerTheme} data-theme-changing={changingTheme ? '' : undefined}>
      <aside className="sidebar">
        <div className="sidebar-head">
          <button className="app-menu-trigger" type="button"
            aria-label="Módulos" aria-haspopup="dialog" aria-expanded={menuOpen} aria-controls="app-menu"
            onClick={(event) => {
              const dialog = moduleMenu.current
              if (!dialog || dialog.open) return
              dialog.classList.toggle('with-motion', event.detail > 0)
              dialog.showModal()
              setMenuOpen(true)
            }}><Menu size={19} aria-hidden="true" /><span>Módulos</span></button>
          <div className="brand"><span className="brand-mark"><Boxes size={21} aria-hidden="true" /></span> NovaERP
            <span className="app-brand-page">{page}</span>
          </div>
          <div className="app-themes" role="group" aria-label="Apariencia">
            <button type="button" aria-pressed={registerTheme === 'light'} onClick={() => changeRegisterTheme('light')}>
              <Sun size={15} aria-hidden="true" />Claro
            </button>
            <button type="button" aria-pressed={registerTheme === 'dark'} onClick={() => changeRegisterTheme('dark')}>
              <Moon size={15} aria-hidden="true" />Oscuro
            </button>
          </div>
        </div>
        <dialog ref={moduleMenu} className="app-drawer" id="app-menu"
          aria-labelledby="app-menu-title" onClose={() => setMenuOpen(false)}
          onCancel={(event) => event.currentTarget.classList.remove('with-motion')}
          onClick={(event) => {
            if (event.target !== event.currentTarget) return
            const bounds = event.currentTarget.getBoundingClientRect()
            if (event.clientX < bounds.left || event.clientX >= bounds.right) event.currentTarget.close()
          }}>
          <div className="app-drawer-header">
            <h2 id="app-menu-title">Módulos</h2>
            <button type="button" autoFocus aria-label="Cerrar menú" onClick={(event) => {
              const dialog = moduleMenu.current
              if (!dialog) return
              dialog.classList.toggle('with-motion', event.detail > 0)
              dialog.close()
            }}><X size={19} aria-hidden="true" /></button>
          </div>
          {moduleLinks}
        </dialog>
      </aside>
      <main key={page} className={page === 'Caja' ? 'module-enter workspace operations-workspace register-workspace'
        : page === 'Ventas' ? 'module-enter workspace operations-workspace sales-workspace'
        : page === 'Dashboard' ? 'module-enter workspace operations-workspace dashboard-workspace'
        : inventoryPage ? 'module-enter workspace operations-workspace inventory-workspace' : 'module-enter workspace operations-workspace'}>
        <header className="heading">
          <div><h1>{page}</h1></div>
          {page === 'Inventario' && user.manage_inventory && <div className="document-actions">
            <button type="button" disabled={busy || attemptFailed} onClick={() => {
              setProductForm(undefined); setShowProductImport(true)
            }}>Importar CSV</button>
            <button className="primary" disabled={busy || attemptFailed} onClick={() => {
              setShowProductImport(false); setProductForm(productForm === 'new' ? undefined : 'new')
            }}>Nuevo producto</button>
          </div>}
        </header>
        {error && <div className="alert" role="alert">{error}</div>}
        {page === 'Dashboard' && <Dashboard onNavigate={navigate} />}
        {page === 'Caja' && <section className="panel shift cashier-shift" aria-labelledby="cashier-shift-title">
          <div className="shift-identity">
            <span className="shift-icon"><Wallet size={21} aria-hidden="true" /></span>
            <div>
              <div className="shift-label">
                <h2 id="cashier-shift-title">{shift ? 'Turno #' + shift.id : 'Turno de caja'}</h2>
                <span className={shift ? 'status open' : 'status'}>{shift ? 'Abierto' : 'Cerrado'}</span>
              </div>
              <p>{shift ? 'Apertura · ' + date.format(new Date(shift.opened_at)) : 'Registra el fondo inicial para comenzar a vender.'}</p>
            </div>
          </div>
          {shift ? <div className="shift-current">
            <div className="shift-cash"><span>Efectivo esperado</span><strong>{formatAmount(shift.expected_cash)}</strong></div>
            <div className="document-actions">
              <button type="button" aria-expanded={showCashMovement} disabled={busy || Boolean(cashAttempt)}
                onClick={() => setShowCashMovement(!showCashMovement)}>Movimiento de efectivo</button>
              <button type="button" disabled={busy || attemptFailed || hasItems || Boolean(cashAttempt)}
                onClick={() => { setError(''); setShowCashMovement(false); setShowCloseShift(true) }}>Cerrar turno</button>
            </div>
          </div> : <button type="button" className="primary" aria-haspopup="dialog" disabled={busy || attemptFailed}
            onClick={() => { setError(''); setShowOpenShift(true) }}>Abrir turno</button>}
          {(showOpenShift || showCloseShift) && <FloatingForm title={shift ? 'Cerrar turno' : 'Abrir turno'} busy={busy} error={error}
            onClose={() => { setShowOpenShift(false); setShowCloseShift(false) }}>
          <form onSubmit={changeShift} key={shift ? 'close' : 'open'}>
            <label>{shift ? 'Efectivo contado' : 'Fondo inicial'}<input name="amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" required /></label>
            <button className="primary" disabled={busy || attemptFailed || (Boolean(shift) && hasItems)}>{shift ? 'Confirmar cierre' : 'Abrir turno'}</button>
            <button type="button" disabled={busy} onClick={() => { setShowOpenShift(false); setShowCloseShift(false) }}>Cancelar</button>
          </form></FloatingForm>}
        </section>}
        {page === 'Caja' && shift && showCashMovement && <FloatingForm title="Movimiento de efectivo" busy={busy || Boolean(cashAttempt)} error={error}
          onClose={() => setShowCashMovement(false)}>
          <form className="panel finance-filters" onSubmit={saveCashMovement}>
            <label>Tipo de movimiento<select name="direction" defaultValue={cashAttempt?.direction ?? 'in'} disabled={Boolean(cashAttempt)}>
              {Object.entries(cashDirections).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Importe<input name="amount" type="number" inputMode="decimal" min="0.01" max="9999999999.99"
              step="0.01" required defaultValue={cashAttempt?.amount} disabled={Boolean(cashAttempt)} /></label>
            <label>Motivo<input name="reason" required maxLength={180} defaultValue={cashAttempt?.reason} disabled={Boolean(cashAttempt)} /></label>
            <button className="primary" disabled={busy}>{cashAttempt && !busy ? 'Reintentar registro' : 'Registrar movimiento'}</button>
            <button type="button" disabled={busy || Boolean(cashAttempt)} onClick={() => setShowCashMovement(false)}>Cancelar</button>
          </form>
        </FloatingForm>}
        {page === 'Caja' && closing && <ShiftClosingDocument closing={closing} cashier={user.name} />}
        {page === 'Inventario' && user.manage_inventory && showProductImport && <ProductImport csrf={csrf}
          onCancel={() => setShowProductImport(false)} onImported={(count) => {
            setShowProductImport(false)
            setCatalogFilter('active')
            setQuery('')
            notify(count === 1 ? 'Se importó 1 producto.' : `Se importaron ${count} productos.`)
            void refreshProducts().catch(() => {
              const detail = 'La importación se guardó. Recarga la página para actualizar el catálogo.'
              setError(detail)
              notify(detail, 'error')
            })
          }} />}
        {page === 'Inventario' && productForm && <FloatingForm title={editingProduct ? 'Editar producto' : 'Registrar producto'} headingRef={productFormHeading}
          busy={busy} error={error} onClose={() => setProductForm(undefined)}>
          <form key={editingProduct?.id ?? 'new'} className="panel product-form" onSubmit={saveProduct}>
            <div className="form-grid">
              <label>SKU<input name="sku" required maxLength={48} defaultValue={editingProduct?.sku} /></label>
              <label>Nombre<input name="name" required maxLength={140} defaultValue={editingProduct?.name} /></label>
              <label>Código de barras<input name="barcode" maxLength={48} defaultValue={editingProduct?.barcode ?? ''} /></label>
              <label>Precio antes de ITBIS<input name="price" type="number" min="0.01" max="9999999999.99"
                step="0.01" defaultValue={editingProduct?.price} required /></label>
              <label>ITBIS (%)<input name="tax_rate" type="number" min="0" max="100" step="0.01"
                defaultValue={editingProduct?.tax_rate ?? '0'} required /></label>
              {editingProduct ? <label>Estado del producto<select name="active" defaultValue={String(editingProduct.active)}>
                <option value="true">Activo</option><option value="false">Inactivo</option>
              </select></label> : <label>Stock inicial<input name="stock" type="number" min="0" max="1000000" defaultValue="0" required /></label>}
            </div>
            <div className="document-actions">
              <button className="primary" disabled={busy || attemptFailed}>Guardar producto</button>
              <button type="button" disabled={busy} onClick={() => setProductForm(undefined)}>Cancelar</button>
            </div>
          </form>
        </FloatingForm>}
        {page === 'Clientes' && <CustomersPage csrf={csrf} canAdd={user.add_customer} canEdit={user.change_customer} />}
        {page === 'Proveedores' && <CustomersPage directory="suppliers" csrf={csrf} canAdd={user.add_supplier} canEdit={user.change_supplier} />}
        {page === 'Compras' && <PurchasesPage csrf={csrf} products={activeProducts}
          canCreate={user.add_purchase} canReceive={user.receive_purchase} canReturn={user.return_purchase}
          canAddProduct={user.manage_inventory} canAddSupplier={user.add_supplier} onStockChange={refreshProducts} />}
        {page === 'Cuentas por pagar' && user.view_payables && <Payables csrf={csrf} canCreate={user.add_payable}
          canPay={user.add_payable_payment} canCredit={user.add_supplier_credit} />}
        {page === 'Cuentas por cobrar' && user.view_receivables && <Receivables csrf={csrf}
          canCollect={user.add_receivable_payment} canCollectCash={user.sell && Boolean(shift)} onCollected={async () => {
            if (user.sell) setShift((await api<ShiftStatus>('shift')).shift)
          }} />}
        {page === 'Conciliación' && <ReconciliationPage csrf={csrf} canConfirm={user.confirm_payment} />}
        {page === 'Cierres de caja' && user.view_shift_closings && <ShiftClosingsPage />}
        {page === 'Reportes' && <SalesReportPage />}
        {page === 'Reporte de inventario' && user.view_movements && <InventoryReport />}
        {page === 'Usuarios' && user.manage_users && csrf && <UserManagement csrf={csrf} />}
        {page === 'Bitácora' && user.view_audit_log && <AuditLog />}
        {page === 'Mi seguridad' && csrf && <MfaSettings csrf={csrf} enabled={user.mfa_enabled}
          onEnabled={() => setSession((current) => current?.user
            ? { ...current, user: { ...current.user, mfa_enabled: true } } : current)} />}
        {page === 'Cotizaciones' && <QuotesPage csrf={csrf} products={activeProducts}
          canAdd={user.add_quote && user.view_customers} canSell={user.sell && !hasItems && !attemptFailed && !busy}
          onConvert={loadQuote} />}
        {page === 'Ventas' ? <SalesHistory busy={busy} selectedId={receipt?.id} onOpenReceipt={openReceipt} />
          : (page === 'Caja' || page === 'Inventario') && <div className={page === 'Caja' ? 'register' : undefined}>
          <section className={page === 'Caja' ? 'panel catalog register-catalog' : 'panel catalog inventory-catalog'} aria-labelledby="product-catalog-title">
            <header className="catalog-heading">
              <h2 id="product-catalog-title">{page === 'Caja' ? 'Catálogo' : 'Catálogo de inventario'}</h2>
              {catalogState === 'ready' && <small aria-live="polite">{filtered.length} {filtered.length === 1 ? 'producto' : 'productos'}</small>}
            </header>
            <div className={page === 'Caja' ? 'register-tools' : 'inventory-tools'}>
              <div className="product-search">
                <Search size={18} aria-hidden="true" />
                <input ref={productSearch} aria-label="Buscar productos" placeholder={page === 'Caja' ? 'Nombre, SKU o código' : 'Nombre, SKU o código de barras'}
                  aria-keyshortcuts={page === 'Caja' ? 'F2' : undefined}
                  value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={scan} />
                {query ? <button className="clear-search" type="button" aria-label="Limpiar búsqueda"
                  onClick={() => { setQuery(''); productSearch.current?.focus() }}><X size={17} aria-hidden="true" /></button>
                  : page === 'Caja' && <kbd aria-hidden="true">F2</kbd>}
              </div>
              {page === 'Inventario' && (user.change_products || user.view_movements) &&
                <label>Estado<select value={catalogFilter} onChange={(event) => setCatalogFilter(event.target.value)}>
                  <option value="active">Activos</option><option value="inactive">Inactivos</option><option value="all">Todos</option>
                </select></label>}
              {page === 'Caja' && (canScan
                ? <BarcodeScanner onCode={(code) => addScannedProduct(code, true)} />
                : <div className="barcode-scanner"><button type="button" aria-label="Escanear con cámara" disabled>
                  <Barcode size={18} aria-hidden="true" /><span className="scanner-text">Escanear con cámara</span>
                  <span className="scanner-short">Cámara</span>
                </button></div>)}
            </div>
            {filtered.length ? <div className="table-wrap"><table>
              <thead><tr><th scope="col">Producto</th><th scope="col" className="number catalog-stock">Stock</th><th scope="col" className="number">Precio</th>
                {(page === 'Caja' || user.view_movements || user.change_products) && <th aria-label="Acciones" />}</tr></thead>
              <tbody>{filtered.map((product) => <tr key={product.id}>
                <td><strong>{product.name}</strong><small>{product.sku}{!product.active && ' · Inactivo'}</small>
                  <small className="catalog-stock-mobile">{product.stock ? 'Stock: ' + product.stock : 'Agotado'}</small></td>
                <td className="number catalog-stock"><span className={product.stock ? 'stock-label' : 'stock-label empty-stock'}>
                  {product.stock || 'Agotado'}
                </span></td>
                <td className="number">{currency.format(Number(product.price))}</td>
                {page === 'Caja' && <td className="catalog-action"><button aria-label={'Agregar ' + product.name}
                  disabled={!canScan || product.stock <= (cartQuantities.get(product.id) ?? 0)}
                  onClick={() => changeQuantity(product, 1)}><Plus size={17} aria-hidden="true" /><span>Agregar</span></button>
                  {cartQuantities.has(product.id) && <small className="catalog-reserved">{cartQuantities.get(product.id)} en venta</small>}</td>}
                {page === 'Inventario' && (user.view_movements || user.change_products) && <td><div className="document-actions inventory-row-actions">
                  {user.change_products && <button type="button" aria-label={'Editar ' + product.name} disabled={busy || attemptFailed}
                    onClick={() => { setShowProductImport(false); setProductForm(product) }}><Pencil size={15} aria-hidden="true" /><span>Editar</span></button>}
                  {user.view_movements && <button type="button" aria-label={'Ver movimientos de ' + product.name}
                    onClick={() => setMovementProduct(product)}><History size={16} aria-hidden="true" /><span>Movimientos</span></button>}
                </div></td>}
              </tr>)}</tbody>
            </table></div> : <div className="empty catalog-empty">
              {page === 'Caja' && <PackageOpen size={24} aria-hidden="true" />}
              {catalogState === 'failed' ? <button disabled={busy} onClick={() => void perform(refreshProducts)}>Volver a cargar productos</button>
                : <p>{catalogState === 'loading' ? 'Cargando productos…'
                  : query || (page === 'Inventario' && catalogFilter === 'inactive')
                    ? 'No encontramos productos con esos filtros.' : 'Todavía no hay productos en el catálogo.'}</p>}
            </div>}
          </section>
          {page === 'Caja' && <section className="panel cart" aria-labelledby="current-sale-title">
            <header className="basket-heading">
              <h2 id="current-sale-title" ref={basketHeading} tabIndex={-1}>Venta actual</h2>
              <span aria-live="polite">{basketQuantity} {basketQuantity === 1 ? 'unidad' : 'unidades'}</span>
            </header>
            <div className="basket-body">
            {!hasItems && <div className="empty-basket">
              <span><ShoppingBasket size={25} aria-hidden="true" /></span>
              <strong>Carrito vacío</strong>
              <p>{shift ? 'Escanea un código o agrega un producto del catálogo.' : 'Abre un turno para agregar productos.'}</p>
            </div>}
            {checkoutQuote ? <div className="quote-in-cart">
              <strong>Cotización #{checkoutQuote.id} · {checkoutQuote.customer_name}</strong>
              {checkoutQuote.lines.map((line, index) => <p key={index}>{line.quantity} × {line.name}</p>)}
              <button disabled={busy || attemptFailed} onClick={clearQuote}>Retirar cotización</button>
            </div> : null}
            {cart.length > 0 && <div className="basket-lines">{cart.map(({ product, quantity }) => <div className="cart-item" key={product.id}>
              <div><strong>{product.name}</strong><small>{formatAmount(product.price)} c/u</small></div><div className="stepper">
                <button disabled={busy || attemptFailed} aria-label={'Quitar una unidad de ' + product.name} onClick={() => changeQuantity(product, -1)}><Minus size={16} aria-hidden="true" /></button>
                <span>{quantity}</span>
                <button disabled={quantity >= product.stock || busy || attemptFailed} aria-label={'Agregar una unidad de ' + product.name} onClick={() => changeQuantity(product, 1)}><Plus size={16} aria-hidden="true" /></button>
              </div>
            </div>)}</div>}
            {hasItems && showCheckout && <FloatingForm title="Registrar venta" busy={busy} error={error}
              onClose={() => setShowCheckout(false)}>
            <form id="register-payment" onSubmit={registerSale}>
              {user.view_customers && !checkoutQuote && <fieldset className="basket-customer" disabled={busy || attemptFailed}>
                <CustomerPicker customer={saleCustomer} onSelect={setSaleCustomer} optional />
              </fieldset>}
              {user.sell_on_credit && <fieldset className="credit-option" disabled={busy || attemptFailed}>
                <label className="credit-toggle"><input type="checkbox" className="check-input" checked={onCredit} onChange={(event) => setOnCredit(event.target.checked)} /> Vender a crédito</label>
                {onCredit && <>
                  <label>Vencimiento del crédito<input name="credit_due_on" type="date" required value={creditDueOn} onChange={(event) => setCreditDueOn(event.target.value)} /></label>
                  {!saleCustomer && !checkoutQuote && <p>Selecciona el cliente que quedará a cargo del saldo.</p>}
                </>}
              </fieldset>}
              {!onCredit && <fieldset disabled={busy || attemptFailed}>
                <legend>Medios de pago</legend>
                {payments.length === 1 && <div className="tender-picker" role="group" aria-label="Método de pago"
                  data-method={payments[0].method}>
                  <span className={glideTender ? 'tender-lens glide' : 'tender-lens'} aria-hidden="true" />
                  {tenderOrder.map((method) => {
                    const Icon = paymentIcons[method]
                    return <button key={method} type="button" aria-pressed={payments[0].method === method}
                      onClick={(event) => {
                        if (payments[0].method !== method) {
                          setGlideTender(event.detail > 0)
                          updatePayment(0, { method, reference: '', cash_received: undefined })
                        }
                      }}><Icon size={16} aria-hidden="true" />{methods[method]}</button>
                  })}
                </div>}
                {payments.map((payment, index) => {
                  const applied = Number(payment.amount || (payments.length === 1 ? total.toFixed(2) : '0'))
                  const change = Math.round(Number(payment.cash_received) * 100) - Math.round(applied * 100)
                  return (
                    <div className="payment" key={index}>
                      {payments.length > 1 && <label>Método<select value={payment.method} onChange={(event) => updatePayment(index, {
                        method: event.target.value as Payment['method'], reference: '', cash_received: undefined,
                      })}>
                        {Object.entries(methods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                      </select></label>}
                      <label>Importe aplicado<input type="number" min="0.01" step="0.01" value={payment.amount}
                        required={payments.length > 1} placeholder={payments.length === 1 ? total.toFixed(2) : ''}
                        onChange={(event) => updatePayment(index, { amount: event.target.value })} /></label>
                      {payment.method === 'cash' ? (
                        <>
                          <label>Efectivo recibido<input type="number" inputMode="decimal" min={Math.max(applied, 0.01).toFixed(2)}
                            max="9999999999.99" step="0.01" value={payment.cash_received ?? ''}
                            placeholder="Opcional" onChange={(event) => updatePayment(index, { cash_received: event.target.value })} /></label>
                          {payment.cash_received && <p className={change < 0 ? 'cash-change cash-short' : 'cash-change'} aria-live="polite">
                            {change >= 0 ? 'Cambio ' : 'Faltan '}<strong>{currency.format(Math.abs(change) / 100)}</strong>
                          </p>}
                        </>
                      ) : <label>Referencia<input required maxLength={80} value={payment.reference}
                        onChange={(event) => updatePayment(index, { reference: event.target.value })} /></label>}
                      {payments.length > 1 && <button type="button" onClick={() => {
                        setPayments((current) => current.filter((_, position) => position !== index))
                        notify('Se quitó un pago de la venta.', 'info', 'payment')
                      }}>Quitar pago</button>}
                    </div>
                  )
                })}
                <button className="another-payment" type="button" disabled={payments.length >= 8}
                  onClick={() => {
                    setPayments((current) => [...current, { method: 'cash', amount: '', reference: '' }])
                    notify('Pago adicional agregado.', 'info', 'payment')
                  }}>
                  <Plus size={16} aria-hidden="true" />Agregar otro pago
                </button>
              </fieldset>}
              <div className="floating-checkout-actions">
                <p>{onCredit ? 'Total a crédito' : 'Total a cobrar'} <strong>{currency.format(total)}</strong></p>
                <button className="primary charge" type="submit"
                  disabled={busy || !shift || (onCredit && !saleCustomer && !checkoutQuote)}>
                  <CreditCard size={18} aria-hidden="true" />{attemptFailed ? 'Reintentar la misma venta' : onCredit ? 'Registrar venta a crédito' : 'Registrar cobro'}
                </button>
              </div>
            </form></FloatingForm>}
            </div>
            {hasItems && <footer className="basket-footer">
              <dl className="basket-totals">
                <div><dt>Subtotal</dt><dd>{formatAmount(checkoutQuote?.subtotal ?? String(subtotal / 100))}</dd></div>
                <div><dt>ITBIS</dt><dd>{formatAmount(checkoutQuote?.tax ?? String(taxes / 100))}</dd></div>
                <div className="total"><dt>{onCredit ? 'Total a crédito' : 'Total a cobrar'}</dt><dd>{currency.format(total)}</dd></div>
              </dl>
              <button className="primary charge" type="button" aria-haspopup="dialog" disabled={busy || !shift}
                onClick={() => setShowCheckout(true)}>
                <CreditCard size={18} aria-hidden="true" />{attemptFailed ? 'Abrir cobro pendiente' : 'Preparar cobro'}
              </button>
              {attemptFailed && <button type="button" disabled={busy} onClick={() => { setAttemptFailed(false); setCart([]); setSaleCustomer(null); clearQuote(); navigate('Ventas') }}>Revisar ventas antes de iniciar otro cobro</button>}
            </footer>}
          </section>}
        </div>}
        {page === 'Caja' && hasItems && <button className="mobile-sale-link" type="button"
          onClick={() => basketHeading.current?.focus()}>
          <ShoppingBasket size={19} aria-hidden="true" /><span>Ver venta · {basketQuantity} {basketQuantity === 1 ? 'unidad' : 'unidades'}</span>
          <strong>{currency.format(total)}</strong><ArrowDown size={16} aria-hidden="true" />
        </button>}
        {page === 'Inventario' && movementProduct && <StockMovements key={movementProduct.id} product={movementProduct}
          csrf={csrf} viewCounts={user.view_stock_counts} canRecord={user.add_stock_count}
          canReview={user.review_stock_count} onStockChange={refreshProducts}
          onClose={() => setMovementProduct(undefined)} />}
        {receipt && <section className="panel receipt sales-ticket" id="sale-receipt" aria-labelledby="sale-receipt-title">
          <header className="sales-ticket-header">
            <span className="sales-ticket-mark"><ReceiptText size={19} aria-hidden="true" />NovaERP</span>
            <h2 id="sale-receipt-title" ref={receiptHeading} tabIndex={-1}>Ticket interno #{receipt.id}</h2>
            <time dateTime={receipt.created_at}>{date.format(new Date(receipt.created_at))}</time>
          </header>
          {(receipt.customer_name || receipt.quote_id) && <dl className="sales-ticket-meta">
            {receipt.customer_name && <div><dt>Cliente</dt><dd>{receipt.customer_name}</dd></div>}
            {receipt.quote_id && <div><dt>Cotización</dt><dd>#{receipt.quote_id}</dd></div>}
          </dl>}
          <table className="sales-ticket-lines" aria-label="Artículos antes de impuestos">
            <thead><tr><th scope="col">Artículo</th><th scope="col" className="number">Cant.</th><th scope="col" className="number">Importe</th></tr></thead>
            <tbody>{receipt.lines.map((line, index) => <tr key={index}>
              <th scope="row">{line.name}<small>{formatAmount(line.unit_price)} c/u</small></th>
              <td className="number">{line.quantity}</td>
              <td className="number">{currency.format(Math.round(Number(line.unit_price) * 100) * line.quantity / 100)}</td>
            </tr>)}</tbody>
          </table>
          <dl className="sales-ticket-totals">
            <div><dt>Subtotal</dt><dd>{formatAmount(receipt.subtotal)}</dd></div>
            <div><dt>ITBIS</dt><dd>{formatAmount(receipt.tax)}</dd></div>
            <div className="sales-ticket-total"><dt>Total</dt><dd>{formatAmount(receipt.total)}</dd></div>
          </dl>
          {receipt.credit_due_on && <p className="sales-ticket-credit">
            <strong>Venta a crédito</strong> · Vence <time dateTime={receipt.credit_due_on}>{dateOnly.format(new Date(receipt.credit_due_on))}</time>
          </p>}
          {receipt.payments.length > 0 && <section className="sales-ticket-payment" aria-label="Pagos del ticket">
            <h3>Pagos</h3>
            <ul>{receipt.payments.map((payment, index) => <li key={index}>
              <div className="sales-ticket-payment-line"><strong>{methods[payment.method]}</strong><span>{formatAmount(payment.amount)}</span></div>
              {payment.voided ? <small>Anulado sin reembolso</small> : payment.pending && <small>Pendiente de verificación</small>}
              {payment.cash_received != null && payment.cash_change != null && (
                <dl className="sales-ticket-cash">
                  <div><dt>Recibido</dt><dd>{formatAmount(payment.cash_received)}</dd></div>
                  <div><dt>Cambio</dt><dd>{formatAmount(payment.cash_change)}</dd></div>
                </dl>
              )}
            </li>)}</ul>
          </section>}
          <div className="receipt-actions">
            <PdfButton label="Abrir ticket PDF" document={receiptPdf(receipt)} thermal />
            {page === 'Ventas' && <button aria-expanded={showReturns} aria-controls={showReturns ? 'sale-return-panel' : undefined}
              onClick={() => setShowReturns((visible) => !visible)}>
              {showReturns ? 'Ocultar devoluciones' : 'Devoluciones y anulaciones'}
            </button>}
            <button onClick={() => {
              setShowReturns(false)
              setReceipt(undefined)
              if (page === 'Ventas') receiptTrigger.current?.focus()
            }}>Cerrar ticket</button>
          </div>
        </section>}
        {page === 'Ventas' && receipt && showReturns && <SaleReturns key={receipt.id} saleId={receipt.id}
          canReturn={user.return_sales} hasShift={Boolean(shift)} csrf={csrf} onSaved={refreshAfterReturn} />}
      </main>
    </div>
  )
}

export default App
