import { Eye, EyeOff, Moon, Sun } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import './AccessLayout.css'

export type AccessAppearance = {
  theme: 'light' | 'dark'
  artworkText?: [string, string]
  onThemeChange: (theme: 'light' | 'dark') => void
}

export function AccessLayout({ theme, artworkText = ['Caja, inventario', 'y compras.'], onThemeChange, children }: AccessAppearance & { children: ReactNode }) {
  return <main className="access-layout" data-theme={theme}>
    <header className="access-header">
      <div className="access-brand"><span className="brand-mark" aria-hidden="true">N</span> NovaERP</div>
      <div className="access-themes" role="group" aria-label="Apariencia">
        <button type="button" aria-label="Modo claro" aria-pressed={theme === 'light'} onClick={() => onThemeChange('light')}>
          <Sun size={17} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Modo oscuro" aria-pressed={theme === 'dark'} onClick={() => onThemeChange('dark')}>
          <Moon size={16} aria-hidden="true" />
        </button>
      </div>
    </header>
    <div className="access-card">
      <div className="access-art">
        <div className="access-emblem" aria-hidden="true"><i /><i /><i /></div>
        <p>{artworkText[0]}<br />{artworkText[1]}</p>
      </div>
      <div className="access-panel">{children}</div>
    </div>
  </main>
}

export function AccessPassword() {
  const [visible, setVisible] = useState(false)

  return <div className="access-password">
    <label htmlFor="access-password">Contraseña</label>
    <div className="access-password-control">
      <input id="access-password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" required />
      <button type="button" aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </div>
  </div>
}
