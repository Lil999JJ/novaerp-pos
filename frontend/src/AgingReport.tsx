const ranges = {
  current: 'Al día',
  '1_30': '1–30 días',
  '31_60': '31–60 días',
  '61_90': '61–90 días',
  over_90: 'Más de 90 días',
}
const currency = new Intl.NumberFormat('es-DO', { style: 'currency', currency: 'DOP' })
const date = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeZone: 'UTC' })

export type Aging = { buckets: Record<keyof typeof ranges, { balance: string; count: number }>; total: string }

export function AgingOptions() {
  return <optgroup label="Antigüedad del saldo">
    {Object.entries(ranges).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
  </optgroup>
}

export function AgingReport({ aging, today }: { aging: Aging; today: string }) {
  return <div className="table-wrap">
    <table>
      <caption>Antigüedad de saldos al {date.format(new Date(today))}</caption>
      <thead><tr><th>Días de vencimiento</th><th className="number">Cuentas</th><th className="number">Saldo</th></tr></thead>
      <tbody>{(Object.keys(ranges) as (keyof typeof ranges)[]).map((key) => <tr key={key}>
        <th scope="row">{ranges[key]}</th>
        <td className="number">{aging.buckets[key].count}</td>
        <td className="number">{currency.format(Number(aging.buckets[key].balance))}</td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row" colSpan={2}>Saldo pendiente total</th><td className="number">{currency.format(Number(aging.total))}</td></tr></tfoot>
    </table>
  </div>
}
