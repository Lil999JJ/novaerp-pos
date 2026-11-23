export function findScannedProduct<T extends { barcode: string | null; sku: string }>(
  products: T[], code: string,
) {
  const exactBarcode = products.find((product) => product.barcode === code)
  if (exactBarcode) return exactBarcode
  // Some readers return a UPC-A as an EAN-13 with a leading zero.
  const alternate = /^0\d{12}$/.test(code) ? code.slice(1) : /^\d{12}$/.test(code) ? '0' + code : ''
  return products.find((product) => product.sku === code)
    ?? (alternate ? products.find((product) => product.barcode === alternate) : undefined)
}
