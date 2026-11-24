export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : 'La operación no pudo completarse.'

export async function api<T>(path: string, csrf?: string, payload?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, payload === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf ?? '' },
    body: JSON.stringify(payload),
  })
  return readResponse<T>(response, path)
}

export async function upload<T>(path: string, file: File, mime: string, csrf?: string): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'POST', headers: { 'Content-Type': mime, 'X-CSRFToken': csrf ?? '' }, body: file,
  })
  return readResponse<T>(response, path)
}

async function readResponse<T>(response: Response, path: string): Promise<T> {
  const result = await response.json().catch(() => ({}))
  if (response.status === 401 && path !== 'login/') window.location.reload()
  if (!response.ok) throw new ApiError(result.error ?? 'El servidor no está disponible. Intenta de nuevo.', response.status)
  return result as T
}
