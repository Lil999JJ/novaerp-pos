import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useToast } from './toast-context'
import './FloatingForm.css'

type Props = {
  title: string
  onClose: () => void
  busy?: boolean
  error?: string
  headingRef?: Ref<HTMLHeadingElement>
  children: ReactNode
}

export function FloatingForm({ title, onClose, busy, error, headingRef, children }: Props) {
  const { registerLayer } = useToast()
  const modal = useRef<HTMLDialogElement>(null)
  const timer = useRef<number>(undefined)
  const [closing, setClosing] = useState(false)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = modal.current
    if (!dialog) return
    dialog.showModal()
    dialog.querySelector('h2')?.focus()
    const unregister = registerLayer(dialog)
    return () => {
      unregister()
      window.clearTimeout(timer.current)
      dialog.close()
    }
  }, [registerLayer])

  function dismiss() {
    if (busy || closing) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onClose()
      return
    }
    setClosing(true)
    timer.current = window.setTimeout(onClose, 140)
  }

  return <dialog ref={modal} className="floating-form" aria-labelledby={titleId} data-closing={closing || undefined}
    onCancel={(event) => { event.preventDefault(); dismiss() }}>
    <div className="floating-form-header">
      <h2 id={titleId} ref={headingRef} tabIndex={-1}>{title}</h2>
      <button type="button" className="floating-form-close" aria-label="Cerrar formulario" disabled={busy}
        onClick={dismiss}><X size={20} aria-hidden="true" /></button>
    </div>
    <div className="floating-form-content" inert={closing}>
      {error && <div className="alert" role="alert">{error}</div>}
      {children}
    </div>
  </dialog>
}

export function FloatingFilters({ children }: { children: ReactNode }) {
  const { notify } = useToast()
  const [open, setOpen] = useState(false)
  return <div className="floating-filters">
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>Filtros</button>
    {open && <FloatingForm title="Filtros" onClose={() => setOpen(false)}>
      <div onSubmit={() => { setOpen(false); notify('Filtros aplicados.', 'info', 'filters') }}>{children}</div>
    </FloatingForm>}
  </div>
}
