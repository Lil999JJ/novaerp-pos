import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import ServicePortal from './ServicePortal.tsx'
import { ToastProvider } from './Toast.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider><ServicePortal /></ToastProvider>
  </StrictMode>,
)
