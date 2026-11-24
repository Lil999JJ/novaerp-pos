const ranges = {
  current: 'Al día',
  '1_30': '1–30 días',
  '31_60': '31–60 días',
  '61_90': '61–90 días',
  over_90: 'Más de 90 días',
}
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const date = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })
const keys = Object.keys(ranges) as (keyof typeof ranges)[]

export type Aging = { buckets: Record<keyof typeof ranges, { balance: string; count: number }>; total: string }

export function AgingOptions() {
  return <optgroup label="Antigüedad del saldo">
    {Object.entries(ranges).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
  </optgroup>
}

export function AgingReport({ aging, today, selected, disabled, onSelect }: {
  aging: Aging; today: string; selected: string; disabled: boolean; onSelect: (status: string) => void
}) {
  const total = Number(aging.total)
  const overdue = keys.filter((key) => key !== 'current').reduce((sum, key) => sum + Number(aging.buckets[key].balance), 0)
  return <section className="panel aging-overview" aria-labelledby="aging-title">
    <div className="aging-summary">
      <div><h2 id="aging-title">Antigüedad de saldos</h2><p>Al {date.format(new Date(today))}</p></div>
      <dl>
        <div><dt>Saldo pendiente total</dt><dd>{currency.format(total)}</dd></div>
        <div><dt>Saldo vencido</dt><dd>{currency.format(overdue)}</dd></div>
      </dl>
    </div>
    <div className="aging-buckets" role="group" aria-label="Filtrar cuentas por antigüedad">
      {keys.map((key) => {
        const { balance, count } = aging.buckets[key]
        const part = total > 0 ? Number(balance) / total * 100 : 0
        return <button type="button" key={key} disabled={disabled} aria-pressed={selected === key}
          data-due={key !== 'current'} onClick={() => onSelect(selected === key ? 'all' : key)}>
          <span className="aging-bucket-range">{ranges[key]}</span>
          <span>{currency.format(Number(balance))}</span>
          <small>{count} {count === 1 ? 'cuenta' : 'cuentas'}</small>
          <span className="aging-track" aria-hidden="true"><span style={{ width: part + '%' }} /></span>
        </button>
      })}
    </div>
  </section>
}
