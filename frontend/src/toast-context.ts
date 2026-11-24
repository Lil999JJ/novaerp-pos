import { createContext, useContext } from 'react'

export type ToastTone = 'success' | 'info' | 'error'
export type ToastFeedback = {
  notify: (text: string, tone?: ToastTone, group?: string) => void
  clear: () => void
  registerLayer: (dialog: HTMLDialogElement) => () => void
}

export const ToastContext = createContext<ToastFeedback | null>(null)

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) throw new Error('ToastProvider is missing.')
  return context
}
