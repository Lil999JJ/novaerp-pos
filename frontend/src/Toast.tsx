import { Check, CircleAlert, Info, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ToastContext, type ToastFeedback, type ToastTone } from './toast-context'
import './Toast.css'

type Notice = { id: number; text: string; tone: ToastTone; group: string }
const icons = { success: Check, info: Info, error: CircleAlert }

function ToastItem({ notice, dismiss }: { notice: Notice; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const Icon = icons[notice.tone]

  useEffect(() => {
    if (hovered || focused) return
    const timer = window.setTimeout(() => dismiss(notice.id), notice.tone === 'error' ? 9000 : 4500)
    return () => window.clearTimeout(timer)
  }, [dismiss, focused, hovered, notice])

  return <li className="action-toast" data-tone={notice.tone} onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    <Icon className="action-toast-icon" size={19} aria-hidden="true" />
    <p>{notice.text}</p>
    <button type="button" className="action-toast-close" aria-label="Cerrar aviso" onClick={() => dismiss(notice.id)}>
      <X size={16} aria-hidden="true" />
    </button>
  </li>
}

function ToastStack({ notices, dismiss }: { notices: Notice[]; dismiss: (id: number) => void }) {
  const ref = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (element?.isConnected) element.showPopover?.()
  }, [])

  return <ul ref={ref} popover="manual" className="action-toasts" aria-label="Avisos">
    {notices.map((notice) => <ToastItem key={notice.id} notice={notice} dismiss={dismiss} />)}
  </ul>
}

function ToastAnnouncements({ notice }: { notice?: Notice }) {
  return <div className="action-toast-announcements">
    <div role="status" aria-atomic="true">{notice && notice.tone !== 'error' && <span key={notice.id}>{notice.text}</span>}</div>
    <div role="alert" aria-atomic="true">{notice?.tone === 'error' && <span key={notice.id}>{notice.text}</span>}</div>
  </div>
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const [layers, setLayers] = useState<HTMLDialogElement[]>([])
  const nextId = useRef(0)
  const dismiss = useCallback((id: number) => setNotices((current) => current.filter((item) => item.id !== id)), [])
  const feedback = useMemo<ToastFeedback>(() => ({
    notify(text, tone = 'success', group = text) {
      const notice = { id: ++nextId.current, text, tone, group }
      setNotices((current) => [notice, ...current.filter((item) => item.group !== group)].slice(0, 3))
    },
    clear() { setNotices([]) },
    registerLayer(dialog) {
      setLayers((current) => [...current, dialog])
      return () => setLayers((current) => current.filter((item) => item !== dialog))
    },
  }), [])
  const layer = layers.findLast((dialog) => dialog.isConnected && dialog.open)
  const stack = notices.length > 0 && <ToastStack notices={notices} dismiss={dismiss} />

  return <ToastContext.Provider value={feedback}>
    {children}
    <ToastAnnouncements notice={layer ? undefined : notices[0]} />
    {layer ? createPortal(<><ToastAnnouncements notice={notices[0]} />{stack}</>, layer) : stack}
  </ToastContext.Provider>
}
