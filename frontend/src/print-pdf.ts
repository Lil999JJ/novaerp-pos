import { jsPDF } from 'jspdf'
import { autoTable, type CellInput, type Styles } from 'jspdf-autotable'

type Pair = [label: string, value: string]
type Values = { title?: string; values: Pair[]; total?: Pair }
type Table = { title: string; columns: string[]; rows: string[][]; numbers?: number[] }
export type Printable = {
  fileName: string
  title: string
  details?: Pair[]
  sections: (Values | Table)[]
  landscape?: boolean
}
export type ThermalWidth = 58 | 80

const ink: [number, number, number] = [24, 38, 35]
const muted: [number, number, number] = [72, 92, 87]
const accent: [number, number, number] = [21, 76, 65]
const pale: [number, number, number] = [232, 242, 237]
const line: [number, number, number] = [182, 199, 193]
const black: [number, number, number] = [0, 0, 0]

function buildPdf(document: Printable, thermal?: ThermalWidth, rollHeight = 260) {
  const pdf = new jsPDF({
    format: thermal ? [thermal, rollHeight] : 'letter',
    orientation: document.landscape && !thermal ? 'landscape' : 'portrait',
    unit: 'mm',
    compress: true,
    putOnlyUsedFonts: true,
  })
  pdf.setProperties({ title: document.title, creator: 'NovaERP', author: 'NovaERP' })

  const margin = thermal ? 4 : 14
  const width = pdf.internal.pageSize.getWidth()
  const contentWidth = width - margin * 2
  const bottom = thermal ? 8 : 16
  let y = thermal ? 7 : 15

  if (!thermal) {
    pdf.setFillColor(...accent)
    pdf.roundedRect(margin, y - 4, 3, 7, 1, 1, 'F')
  }
  pdf.setTextColor(...(thermal ? black : accent))
  pdf.setFont('helvetica', 'bold')
  pdf.setFontSize(thermal ? 12 : 11)
  pdf.text('NovaERP', thermal ? width / 2 : margin + 6, y, { align: thermal ? 'center' : 'left' })
  y += thermal ? 7 : 11

  pdf.setFontSize(thermal ? 11 : 24)
  pdf.setTextColor(...(thermal ? black : ink))
  const titleLines: string[] = pdf.splitTextToSize(document.title, contentWidth)
  pdf.text(titleLines, thermal ? width / 2 : margin, y, { align: thermal ? 'center' : 'left' })
  y += titleLines.length * (thermal ? 4.7 : 10) + (thermal ? 0 : 2)
  pdf.setDrawColor(...(thermal ? black : line))
  pdf.line(margin, y - 2, width - margin, y - 2)

  function renderTable(body: CellInput[][], head: CellInput[][] = [], columnStyles: Record<number, Partial<Styles>> = {}) {
    autoTable(pdf, {
      startY: y,
      margin: { top: thermal ? 5 : 14, left: margin, right: margin, bottom },
      theme: 'plain',
      head,
      body,
      columnStyles,
      tableWidth: contentWidth,
      rowPageBreak: 'avoid',
      styles: {
        font: 'helvetica',
        fontSize: thermal ? 8 : 9,
        cellPadding: thermal ? 1.15 : { top: 2.1, bottom: 2.1, left: 2.5, right: 2.5 },
        textColor: thermal ? black : ink,
        lineColor: thermal ? black : line,
        lineWidth: { bottom: thermal ? .12 : .15 },
        valign: 'top',
      },
      headStyles: { fillColor: thermal ? false : pale, textColor: thermal ? black : accent, fontStyle: 'bold' },
      alternateRowStyles: thermal ? {} : { fillColor: [248, 250, 249] },
      didDrawPage: ({ cursor }) => { if (cursor) y = cursor.y + (thermal ? 3 : 6) },
    })
  }

  function renderValues(section: Values, metadata = false) {
    const rows: CellInput[][] = section.values.map(([label, value]) => [
      { content: label, styles: { textColor: thermal ? black : muted } }, value,
    ])
    if (section.total) {
      rows.push(section.total.map((text, index) => ({
        content: text,
        styles: {
          fontStyle: 'bold', fontSize: thermal ? 10 : 13,
          halign: index === 1 ? 'right' : 'left',
          fillColor: thermal ? false : pale, textColor: thermal ? black : accent,
        },
      })))
    }
    if (rows.length === 0) return
    renderTable(rows, section.title ? [[{ content: section.title, colSpan: 2, styles: { halign: 'left' } }]] : [], {
      0: { cellWidth: contentWidth * (metadata && !thermal ? .24 : .53) },
      1: { halign: metadata ? 'left' : 'right' },
    })
  }

  if (document.details?.length) renderValues({ values: document.details }, true)
  for (const section of document.sections) {
    if ('values' in section) {
      renderValues(section)
    } else {
      const columnStyles = Object.fromEntries((section.numbers ?? []).map((index) => [index, { halign: 'right' }])) as
        Record<number, Partial<Styles>>
      const headings: CellInput[] = section.columns.map((content, index) => ({
        content, styles: { halign: section.numbers?.includes(index) ? 'right' : 'left' },
      }))
      renderTable(section.rows, [[{ content: section.title, colSpan: section.columns.length, styles: { halign: 'left' } }], headings], columnStyles)
    }
  }
  return { pdf, y }
}

export function createPdf(document: Printable, thermal?: ThermalWidth) {
  const draft = buildPdf(document, thermal)
  // Size short receipts to their actual content. Long receipts paginate with repeated table headings.
  const { pdf } = thermal && draft.pdf.getNumberOfPages() === 1
    ? buildPdf(document, thermal, Math.max(thermal + 1, Math.ceil(draft.y + 12)))
    : draft
  const pages = pdf.getNumberOfPages()
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page)
    const width = pdf.internal.pageSize.getWidth()
    const y = pdf.internal.pageSize.getHeight() - (thermal ? 4 : 8)
    const margin = thermal ? 4 : 14
    pdf.setFont('helvetica', 'normal')
    pdf.setFontSize(thermal ? 7 : 8)
    pdf.setTextColor(...(thermal ? black : muted))
    if (!thermal) pdf.text('NovaERP', margin, y)
    if (!thermal || pages > 1) pdf.text(page + ' / ' + pages, width - margin, y, { align: 'right' })
  }
  return pdf
}
