import { useToast } from './toast-context'
import { ChevronRight, FileScan, Plus } from 'lucide-react'
import { FloatingForm } from './FloatingForm'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError, message } from './api'
import { ContactInputs, CustomerPicker, type ContactFields, type Customer } from './Commerce'
import { StockCounts, type StockSnapshot } from './StockCounts'
import { InvoiceDraftPanel, type InvoiceDraft, type InvoiceLine, type InvoiceProduct } from './InvoiceDraft'

const money = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const dateTime = new Intl.DateTimeFormat('es-DO', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo',
})
const states = { open: 'Pendiente', partial: 'Parcial', received: 'Recibida' }
const orderFilters = { all: 'Todas', open: 'Pendientes', partial: 'Parciales', received: 'Recibidas' } as const
const kinds = {
  opening: 'Saldo inicial', sale: 'Venta', receipt: 'Recepción de compra', adjustment: 'Ajuste por conteo',
  return: 'Devolución de cliente', supplier_out: 'Devolución a proveedor',
}

type ProductOption = Pick<InvoiceProduct, 'id' | 'name' | 'sku'> & { barcode?: string | null }
type OrderSummary = {
  id: number; supplier_name: string; supplier_invoice_number: string; created_at: string; status: keyof typeof states; total: string
}
type OrderLine = {
  product_id: number; name: string; quantity: number; received: number; unit_cost: string; returned: number; returnable: number
}
type PurchaseOrder = OrderSummary & {
  lines: OrderLine[]
  receipts: {
    id: number; created_at: string; received_by: string; delivery_note: string
    items: { product_id: number; quantity: number }[]
  }[]
  supplier_returns: {
    id: number; created_at: string; operator: string; reason: string
    items: { product_id: number; quantity: number }[]
  }[]
}
type ReceiptPayload = {
  reference: string; delivery_note: string; items: { product: number; quantity: number }[]
}
type ReturnPayload = { reference: string; reason: string; items: ReceiptPayload['items'] }
type Movement = {
  id: number; created_at: string; kind: keyof typeof kinds; delta: number; balance: number
  sale_id: number | null; receipt_id: number | null; order_id: number | null; stock_count_id: number | null
  return_id: number | null; purchase_return_id: number | null
  actor__username: string | null
}
type History = StockSnapshot & { movements: Movement[] }

const orderDetails = (id: number) => api<{ order: PurchaseOrder }>('purchases/' + id + '/')
const orderList = () => api<{ orders: OrderSummary[] }>('purchases/')
const formatDate = (value: string) => dateTime.format(new Date(value))
const formatMoney = (value: string) => money.format(Number(value))

export function PurchasesPage({ csrf, products, canCreate, canReceive, canReturn, canAddProduct, canAddSupplier, onStockChange }: {
  csrf?: string; products: ProductOption[]; canCreate: boolean; canReceive: boolean; canReturn: boolean; canAddProduct: boolean
  canAddSupplier: boolean
  onStockChange: () => Promise<void>
}) {
  const [orders, setOrders] = useState<OrderSummary[]>()
  const [order, setOrder] = useState<PurchaseOrder>()
  const [orderFilter, setOrderFilter] = useState<keyof typeof orderFilters>('all')
  const [form, setForm] = useState(false)
  const [showDraft, setShowDraft] = useState(false)
  const [draftLines, setDraftLines] = useState<Record<number, InvoiceLine>>({})
  const [selectedProducts, setSelectedProducts] = useState<Record<number, string>>({})
  const [createdProducts, setCreatedProducts] = useState<InvoiceProduct[]>([])
  const [productRow, setProductRow] = useState<number>()
  const [draftInvoiceNumber, setDraftInvoiceNumber] = useState('')
  const [showInvoiceForm, setShowInvoiceForm] = useState(false)
  const [supplier, setSupplier] = useState<Customer | null>(null)
  const [supplierDraft, setSupplierDraft] = useState<Pick<ContactFields, 'name' | 'document'>>()
  const [registeringSupplier, setRegisteringSupplier] = useState(false)
  const [rows, setRows] = useState([0])
  const [busy, setBusy] = useState(false)
  const [receiving, setReceiving] = useState(false)
  const [uncertainReceipt, setUncertainReceipt] = useState<ReceiptPayload>()
  const [returning, setReturning] = useState(false)
  const [uncertainReturn, setUncertainReturn] = useState<ReturnPayload>()
  const [error, setError] = useState('')
  const { notify } = useToast()
  const nextRow = useRef(1)
  const orderHeading = useRef<HTMLHeadingElement>(null)
  const orderTrigger = useRef<HTMLButtonElement>(null)
  const productName = useRef<HTMLInputElement>(null)
  const catalog = [...products, ...createdProducts.filter((entry) => !products.some((product) => product.id === entry.id))]
  const productDraft = productRow === undefined ? undefined : draftLines[productRow]
  const visibleOrders = orders?.filter((entry) => orderFilter === 'all' || entry.status === orderFilter)
  const orderedUnits = order?.lines.reduce((total, line) => total + line.quantity, 0) ?? 0
  const receivedUnits = order?.lines.reduce((total, line) => total + line.received, 0) ?? 0
  const orderId = order?.id

  useEffect(() => {
    let current = true
    void orderList().then((data) => { if (current) setOrders(data.orders) })
      .catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [])
  useEffect(() => { if (orderId !== undefined) orderHeading.current?.focus() }, [orderId])
  useEffect(() => { if (productRow !== undefined) productName.current?.focus() }, [productRow])

  async function act(operation: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (failure) {
      const detail = message(failure)
      setError(detail)
      notify(detail, 'error')
    } finally { setBusy(false) }
  }

  function showOrder(id: number) {
    void act(async () => {
      setOrder((await orderDetails(id)).order)
      setReceiving(false)
      setReturning(false)
      setShowInvoiceForm(false)
      setUncertainReceipt(undefined)
      setUncertainReturn(undefined)
    })
  }

  function useDraft(draft: InvoiceDraft) {
    const lines = draft.lines.map((line) => [nextRow.current++, {
      ...line, unit_cost: draft.currency === 'DOP' ? line.unit_cost : '',
    }] as const)
    setDraftLines(Object.fromEntries(lines))
    setSelectedProducts(Object.fromEntries(lines.flatMap(([id, line]) => {
      const [match] = line.catalog_matches
      return line.catalog_matches.length === 1 && match.active ? [[id, String(match.id)]] : []
    })))
    setRows(lines.map(([id]) => id))
    setSupplier(draft.supplier ? { ...draft.supplier, email: '', phone: '' } : null)
    setSupplierDraft(!draft.supplier && (draft.supplier_name || draft.supplier_document)
      ? { name: draft.supplier_name, document: draft.supplier_document } : undefined)
    setDraftInvoiceNumber(draft.invoice_number)
    setOrder(undefined)
    setShowDraft(false)
    setForm(true)
    notify('Borrador trasladado a la orden. Revisa los datos antes de guardar.', 'info')
  }

  function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supplier || busy || productRow !== undefined || registeringSupplier) return
    const data = new FormData(event.currentTarget)
    const items = rows.map((row) => ({
      product: Number(data.get('product-' + row)), quantity: Number(data.get('quantity-' + row)),
      unit_cost: data.get('cost-' + row),
    }))
    if (new Set(items.map((item) => item.product)).size !== items.length) {
      setError('Incluye cada producto en una sola línea.')
      return
    }
    void act(async () => {
      const { id } = await api<{ id: number }>('purchases/', csrf, {
        supplier_id: supplier.id, supplier_invoice_number: data.get('invoice'), items,
      })
      setForm(false)
      notify('Orden de compra registrada.')
      const [detail, list] = await Promise.all([orderDetails(id), orderList()])
      setOrder(detail.order)
      setOrders(list.orders)
    })
  }

  function registerInvoiceSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!registeringSupplier || !canAddSupplier || busy) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void act(async () => {
      const result = await api<{ supplier: Customer }>('suppliers/', csrf, data)
      setSupplier(result.supplier)
      setSupplierDraft(undefined)
      setRegisteringSupplier(false)
      notify('Proveedor registrado y seleccionado en la orden.')
    })
  }

  function registerInvoiceProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (productRow === undefined || busy || !canAddProduct) return
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void act(async () => {
      const { product } = await api<{ product: InvoiceProduct }>('products/', csrf, { ...data, stock: 0 })
      setCreatedProducts((current) => [...current, product])
      setSelectedProducts((current) => ({ ...current, [productRow]: String(product.id) }))
      setProductRow(undefined)
      notify('Producto registrado y seleccionado en la orden.')
      try {
        await onStockChange()
      } catch {
        setError('El producto se guardó. Recarga la página cuando termines la orden para actualizar el catálogo general.')
      }
    })
  }

  function attachInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!order || busy) return
    const invoice = new FormData(event.currentTarget).get('invoice')
    void act(async () => {
      const result = await api<{ supplier_invoice_number: string }>(`purchases/${order.id}/invoice/`, csrf, { supplier_invoice_number: invoice })
      setOrder({ ...order, ...result })
      setOrders((current) => current?.map((item) => item.id === order.id ? { ...item, ...result } : item))
      setShowInvoiceForm(false)
      notify('Factura asociada a la orden.')
    })
  }

  function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!order) return
    const data = new FormData(event.currentTarget)
    const items = order.lines.map((line) => ({
      product: line.product_id, quantity: Number(data.get('receive-' + line.product_id)),
    })).filter((line) => line.quantity > 0)
    const payload = uncertainReceipt ?? {
      reference: crypto.randomUUID(), delivery_note: String(data.get('delivery_note') ?? ''), items,
    }
    if (!payload.items.length) { setError('Indica cuántas unidades recibiste.'); return }
    void act(async () => {
      try {
        await api('purchases/' + order.id + '/receive/', csrf, payload)
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure.status >= 500 || uncertainReceipt) {
          setUncertainReceipt(payload)
        }
        throw failure
      }
      setUncertainReceipt(undefined)
      setReceiving(false)
      setOrder(undefined)
      notify('Recepción registrada e inventario actualizado.')
      const [detail, list] = await Promise.all([orderDetails(order.id), orderList(), onStockChange()])
      setOrder(detail.order)
      setOrders(list.orders)
    })
  }

  function returnToSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!order || busy) return
    const form = new FormData(event.currentTarget)
    const payload = uncertainReturn ?? {
      reference: crypto.randomUUID(),
      reason: String(form.get('reason')).trim(),
      items: order.lines.map((line) => ({
        product: line.product_id, quantity: Number(form.get('return-' + line.product_id)),
      })).filter((item) => item.quantity > 0),
    }
    if (!payload.items.length || !payload.reason) {
      setError('Indica las unidades y el motivo de la devolución.')
      return
    }
    void act(async () => {
      try {
        await api(`purchases/${order.id}/returns/`, csrf, payload)
      } catch (failure) {
        if (!(failure instanceof ApiError) || failure.status >= 500 || uncertainReturn) {
          setUncertainReturn(payload)
        }
        throw failure
      }
      setUncertainReturn(undefined)
      setReturning(false)
      notify('Devolución al proveedor registrada.')
      const [detail, stock] = await Promise.allSettled([orderDetails(order.id), onStockChange()])
      setOrder(detail.status === 'fulfilled' ? detail.value.order : undefined)
      if (detail.status === 'rejected' || stock.status === 'rejected') {
        setError('La devolución se guardó. Vuelve a abrir la orden o recarga la página para actualizar los datos.')
      }
    })
  }

  return (
    <>
      {error && <p className="alert" role="alert">{error}</p>}
      {showDraft && <InvoiceDraftPanel csrf={csrf} onUse={useDraft} onClose={() => setShowDraft(false)} />}
      {registeringSupplier && <FloatingForm title="Registrar proveedor de la factura" busy={busy} error={error} onClose={() => setRegisteringSupplier(false)}>
        <form className="panel" onSubmit={registerInvoiceSupplier}>
          <p>Confirma los datos del proveedor antes de guardar.</p>
          <ContactInputs initial={supplierDraft} />
          <div className="document-actions">
            <button className="primary" disabled={busy}>Guardar y seleccionar proveedor</button>
            <button type="button" disabled={busy} onClick={() => setRegisteringSupplier(false)}>Cancelar registro</button>
          </div>
        </form>
      </FloatingForm>}
      {productDraft && <FloatingForm title="Registrar producto de la factura" busy={busy} error={error} onClose={() => setProductRow(undefined)}>
        <form className="panel" onSubmit={registerInvoiceProduct}>
          <p>El inventario aumenta cuando recibas la mercancía.</p>
          <div className="finance-filters">
            <label>Nombre<input ref={productName} name="name" maxLength={140} defaultValue={productDraft.description.slice(0, 140)} required /></label>
            <label>SKU<input name="sku" maxLength={48} defaultValue={productDraft.code} required /></label>
            <label>Código de barras<input name="barcode" maxLength={48} /></label>
            <label>Precio de venta (RD$)<input name="price" type="number" min="0.01" step="0.01" required /></label>
            <label>ITBIS (%)<input name="tax_rate" type="number" min="0" max="100" step="0.01" required /></label>
            <button className="primary" disabled={busy}>Guardar y seleccionar</button>
            <button type="button" disabled={busy} onClick={() => setProductRow(undefined)}>Cancelar registro</button>
          </div>
        </form>
      </FloatingForm>}
      {form && <FloatingForm title="Nueva orden de compra" busy={busy} error={error} onClose={() => setForm(false)}>
        <form className="panel" onSubmit={createOrder}>
          <fieldset disabled={productRow !== undefined || registeringSupplier || busy}>
          <div className="purchase-supplier"><CustomerPicker directory="suppliers" customer={supplier} onSelect={setSupplier} /></div>
          {canAddSupplier && supplierDraft && !supplier && <div className="purchase-supplier">
            <button type="button" onClick={() => setRegisteringSupplier(true)}>Preparar proveedor de la factura</button>
          </div>}
          <div className="purchase-supplier">
            <label>Número de factura del proveedor (opcional)<input name="invoice" maxLength={80} defaultValue={draftInvoiceNumber} /></label>
          </div>
          {rows.map((row) => {
            const suggested = draftLines[row]
            const matches = suggested?.catalog_matches ?? []
            const newMatch = suggested?.code && createdProducts.find((value) => value.sku === suggested.code || value.barcode === suggested.code)
            const similar = suggested?.description && !matches.length && !newMatch
              ? catalog.find((value) => value.name.toLocaleLowerCase('es-DO') === suggested.description.toLocaleLowerCase('es-DO'))
              : undefined
            return <div className="purchase-line-form" key={row}>
            <label>Producto{suggested?.description && <small>En factura {suggested.description}</small>}
              {matches.length > 1 && <small>El código coincide con varios productos. Verifica cuál corresponde.</small>}
              {matches.length === 1 && !matches[0].active && <small>El código pertenece a un producto inactivo.</small>}
              {newMatch && <small>Ya se registró {newMatch.name} con ese código.</small>}
              {similar && <small>Revisa el producto del catálogo {similar.name} · {similar.sku}.</small>}
              <select name={'product-' + row} value={selectedProducts[row] ?? ''}
                onChange={(event) => setSelectedProducts({ ...selectedProducts, [row]: event.target.value })} required>
              <option value="" disabled>Selecciona un producto</option>
              {catalog.map((value) => <option key={value.id} value={value.id}>{value.name} · {value.sku}</option>)}
            </select></label>
            <label>Cantidad<input type="number" name={'quantity-' + row} min="1" max="10000"
              defaultValue={suggested ? suggested.quantity ?? '' : 1} required /></label>
            <label>Costo unitario<input type="number" name={'cost-' + row} min="0.01" step="0.01" defaultValue={suggested?.unit_cost} required /></label>
            <div className="document-actions">
              {canAddProduct && suggested && !matches.length && !newMatch && !selectedProducts[row] &&
                <button type="button" onClick={() => setProductRow(row)}>Preparar producto nuevo</button>}
              {rows.length > 1 && <button type="button" disabled={busy} onClick={() => setRows((old) => old.filter((id) => id !== row))}>Quitar línea</button>}
            </div>
          </div>})}
          <div className="document-actions">
            <button type="button" disabled={busy || rows.length >= 100} onClick={() => {
              const row = nextRow.current++
              setRows((previous) => [...previous, row])
            }}>Agregar producto</button>
            <button className="primary" disabled={busy || !supplier || !catalog.length}>Guardar orden</button>
            <button type="button" disabled={busy} onClick={() => setForm(false)}>Cancelar</button>
          </div>
          </fieldset>
        </form>
      </FloatingForm>}
      <div className="workbench">
      <section className="panel workbench-list">
        <div className="section-actions">
          <h2>Órdenes recientes</h2>
          {canCreate && !form && !showDraft && <div className="document-actions">
            <button type="button" disabled={busy || receiving || returning} onClick={() => { setOrder(undefined); setShowDraft(true) }}>
              <FileScan size={16} aria-hidden="true" /> Borrador con IA
            </button>
            <button className="primary" disabled={busy || receiving || returning} onClick={() => {
              setOrder(undefined); setSupplier(null); setSupplierDraft(undefined); setRows([0]); setDraftLines({}); setSelectedProducts({}); setDraftInvoiceNumber('')
              setForm(true); setError('')
            }}><Plus size={16} aria-hidden="true" /> Nueva orden</button>
          </div>}
        </div>
        {orders && orders.length > 0 && <div className="workbench-filters" role="group" aria-label="Estado de la orden">
          {(Object.keys(orderFilters) as (keyof typeof orderFilters)[]).map((status) =>
            <button type="button" key={status} aria-pressed={orderFilter === status} disabled={busy || receiving || returning}
              onClick={() => { setOrderFilter(status); setOrder(undefined) }}>{orderFilters[status]}</button>,
          )}
        </div>}
        {visibleOrders?.length ? <div className="table-wrap"><table>
          <thead><tr><th scope="col">Orden y proveedor</th><th scope="col">Estado</th>
            <th scope="col" className="number">Costo</th><th scope="col" aria-label="Acciones" /></tr></thead>
          <tbody>{visibleOrders.map((item) => <tr key={item.id} data-selected={orderId === item.id}>
            <th scope="row"><strong>{item.supplier_name}</strong><small>Orden #{item.id}
              {item.supplier_invoice_number && ' · Factura ' + item.supplier_invoice_number}</small></th>
            <td><span className="work-status" data-status={item.status}>{states[item.status]}</span><small>{formatDate(item.created_at)}</small></td>
            <td className="number workbench-amount">{formatMoney(item.total)}</td>
            <td className="workbench-row-action"><button type="button" disabled={busy || receiving || returning || form}
              aria-label={'Ver orden ' + item.id} aria-expanded={orderId === item.id}
              aria-controls={orderId === item.id ? 'purchase-detail' : undefined} onClick={(event) => {
                orderTrigger.current = event.currentTarget
                showOrder(item.id)
              }}><ChevronRight size={17} aria-hidden="true" /></button></td>
          </tr>)}</tbody>
        </table></div> : !error && <p className="empty" role="status">
          {orders?.length ? 'No hay órdenes recientes con este estado.' : orders ? 'Todavía no hay órdenes.' : 'Cargando órdenes…'}
        </p>}
      </section>
      {order && <section className="panel workbench-detail" id="purchase-detail" aria-labelledby="purchase-detail-title">
        <header className="section-actions">
          <div><h2 id="purchase-detail-title" ref={orderHeading} tabIndex={-1}>Orden #{order.id}</h2><p>{order.supplier_name}</p>
            {order.supplier_invoice_number && <p>Factura {order.supplier_invoice_number}</p>}
          </div>
          <button type="button" disabled={busy || receiving || returning} onClick={() => {
            setOrder(undefined); orderTrigger.current?.focus()
          }}>Cerrar detalle</button>
        </header>
        <div className="purchase-progress">
          <span className="work-status" data-status={order.status}>{states[order.status]}</span>
          <label>Unidades recibidas <strong>{receivedUnits} de {orderedUnits}</strong>
            <progress value={receivedUnits} max={orderedUnits || 1} />
          </label>
        </div>
        <div className="workbench-detail-actions">
          <div className="document-actions">
            {canCreate && !receiving && !returning && !showInvoiceForm && !order.supplier_invoice_number &&
              <button type="button" disabled={busy} onClick={() => setShowInvoiceForm(true)}>Asociar factura</button>}
            {canReceive && !receiving && !returning && !showInvoiceForm && order.status !== 'received' && (
              <button className="primary" disabled={busy} onClick={() => setReceiving(true)}>Recibir mercancía</button>
            )}
            {canReturn && !receiving && !returning && !showInvoiceForm && order.lines.some((line) => line.returnable > 0) &&
              <button type="button" disabled={busy} onClick={() => setReturning(true)}>Devolver al proveedor</button>}
          </div>
        </div>
        {showInvoiceForm && <FloatingForm title="Adjuntar factura del proveedor" busy={busy} error={error} onClose={() => setShowInvoiceForm(false)}>
          <form className="finance-filters" onSubmit={attachInvoice}>
            <label>Número de factura del proveedor<input name="invoice" maxLength={80} required /></label>
            <button className="primary" disabled={busy}>Guardar factura</button>
            <button type="button" disabled={busy} onClick={() => setShowInvoiceForm(false)}>Cancelar</button>
          </form>
        </FloatingForm>}
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="number">Pedido</th><th className="number">Recibido</th>
              <th className="number">Devuelto</th><th className="number">Pendiente</th><th className="number">Costo unitario</th></tr></thead>
            <tbody>{order.lines.map((line) => {
              const pending = line.quantity - line.received
              return <tr key={line.product_id}>
                <td>{line.name}</td><td className="number">{line.quantity}</td><td className="number">{line.received}</td>
                <td className="number">{line.returned}</td>
                <td className="number">{pending}</td><td className="number">{formatMoney(line.unit_cost)}</td>
              </tr>
            })}</tbody>
          </table></div>
        {receiving && <FloatingForm title="Recibir mercancía" busy={busy || Boolean(uncertainReceipt)} error={error} onClose={() => setReceiving(false)}>
          <form onSubmit={receive} key={order.id + ':' + order.lines.map((line) => line.received).join(':')}>
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="number">Pendiente</th><th>Recibir ahora</th></tr></thead>
            <tbody>{order.lines.filter((line) => line.quantity > line.received).map((line) => {
              const pending = line.quantity - line.received
              return <tr key={line.product_id}>
                <td>{line.name}</td><td className="number">{pending}</td>
                <td><input className="receive-quantity" name={'receive-' + line.product_id}
                  aria-label={'Unidades recibidas de ' + line.name} type="number" min="0" max={pending}
                  defaultValue="0" disabled={busy || Boolean(uncertainReceipt)} /></td>
              </tr>
            })}</tbody>
          </table></div>
          <div className="receive-actions">
            <label>Referencia de entrega (opcional)<input name="delivery_note" maxLength={80} disabled={busy || Boolean(uncertainReceipt)} /></label>
            <div className="document-actions">
              <button className="primary" disabled={busy}>{uncertainReceipt ? 'Reintentar la misma recepción' : 'Registrar recepción'}</button>
              <button type="button" disabled={busy} onClick={() => {
                if (uncertainReceipt) showOrder(order.id)
                else setReceiving(false)
              }}>{uncertainReceipt ? 'Consultar estado de la orden' : 'Cancelar'}</button>
            </div>
          </div>
          </form>
        </FloatingForm>}
        {returning && <FloatingForm title="Devolver mercancía" busy={busy || Boolean(uncertainReturn)} error={error} onClose={() => setReturning(false)}>
          <form className="receipt-history" onSubmit={returnToSupplier}>
            <div className="finance-filters">
              {order.lines.filter((line) => line.returnable > 0).map((line) => <label key={line.product_id}>
                {line.name} (hasta {line.returnable})
                <input className="receive-quantity" aria-label={'Unidades a devolver de ' + line.name} name={'return-' + line.product_id}
                  type="number" min="0" max={line.returnable} defaultValue="0" disabled={busy || Boolean(uncertainReturn)} />
              </label>)}
              <label>Motivo<input name="reason" maxLength={240} required disabled={busy || Boolean(uncertainReturn)} /></label>
              <button className="primary" disabled={busy}>{uncertainReturn ? 'Reintentar la misma devolución' : 'Registrar devolución'}</button>
              <button type="button" disabled={busy} onClick={() => {
                if (uncertainReturn) showOrder(order.id)
                else setReturning(false)
              }}>{uncertainReturn ? 'Consultar estado de la orden' : 'Cancelar'}</button>
            </div>
          </form>
        </FloatingForm>}
        {order.receipts.length > 0 && <div className="receipt-history">
          <h3>Recepciones recientes</h3>
          <ul>{order.receipts.map((receipt) => (
            <li key={receipt.id}>
              <strong>#{receipt.id}</strong> · {formatDate(receipt.created_at)} · {receipt.received_by}
              {receipt.delivery_note && <span> · {receipt.delivery_note}</span>}
              <small>{receipt.items.map((item) => {
                const line = order.lines.find((entry) => entry.product_id === item.product_id)
                return item.quantity + ' × ' + (line?.name ?? '')
              }).join(' · ')}</small>
            </li>
          ))}</ul>
        </div>}
        {order.supplier_returns.length > 0 && <div className="receipt-history">
          <h3>Devoluciones recientes al proveedor</h3>
          <ul>{order.supplier_returns.map((entry) => <li key={entry.id}>
            <strong>#{entry.id}</strong> · {formatDate(entry.created_at)} · {entry.operator}
            <small>{entry.reason}</small>
            <small>{entry.items.map((item) => {
              const line = order.lines.find((product) => product.product_id === item.product_id)
              return item.quantity + ' × ' + (line?.name ?? '')
            }).join(' · ')}</small>
          </li>)}</ul>
        </div>}
      </section>}
      </div>
    </>
  )
}

export function StockMovements({ product, onClose, csrf, viewCounts, canRecord, canReview, onStockChange }: {
  product: ProductOption; onClose: () => void; csrf?: string; viewCounts: boolean
  canRecord: boolean; canReview: boolean; onStockChange: () => Promise<void>
}) {
  const [data, setData] = useState<History>()
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const path = 'products/' + product.id + '/movements/'
  useEffect(() => {
    let current = true
    heading.current?.focus()
    void api<History>(path)
      .then((result) => { if (current) setData(result) })
      .catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [path])

  async function refresh() {
    const [history] = await Promise.all([api<History>(path), onStockChange()])
    setData(history)
    setError('')
  }

  return (
    <section className="panel">
      <div className="section-actions"><div>
        <h2 tabIndex={-1} ref={heading}>Movimientos · {product.name}</h2>
        {data && <p>Saldo actual <strong>{data.stock}</strong></p>}
      </div>
        <button onClick={onClose}>Cerrar movimientos</button></div>
      {error && <p className="alert" role="alert">{error}</p>}
      {viewCounts && <StockCounts productId={product.id} csrf={csrf} snapshot={data}
        canRecord={canRecord} canReview={canReview} onStockChange={refresh} />}
      {data?.movements.length ? <div className="table-wrap"><table>
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Origen</th><th>Registrado por</th><th className="number">Unidades</th><th className="number">Saldo</th></tr></thead>
        <tbody>{data.movements.map((row) => <tr key={row.id}>
          <td>{formatDate(row.created_at)}</td><td>{kinds[row.kind]}</td>
          <td>{row.purchase_return_id ? 'Devolución a proveedor #' + row.purchase_return_id :
            row.sale_id ? 'Venta #' + row.sale_id : row.order_id ? 'Orden #' + row.order_id + ' · Recepción #' + row.receipt_id :
            row.stock_count_id ? 'Conteo #' + row.stock_count_id : row.return_id ? 'Devolución #' + row.return_id : '—'}</td>
          <td>{row.actor__username ?? '—'}</td><td className="number">{row.delta > 0 ? '+' : ''}{row.delta}</td>
          <td className="number">{row.balance}</td>
        </tr>)}</tbody>
      </table></div> : !error && <p className="empty">{data ? 'Todavía no hay movimientos.' : 'Cargando movimientos…'}</p>}
    </section>
  )
}
