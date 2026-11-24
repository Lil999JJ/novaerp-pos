export async function onRequest({ request, env }) {
  const unavailable = () => Response.json({ error: 'La API no está disponible.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' },
  })
  if (!env.NOVAERP_API_ORIGIN || !env.NOVAERP_EDGE_SECRET) return unavailable()

  let origin
  try {
    origin = new URL(env.NOVAERP_API_ORIGIN)
  } catch {
    return unavailable()
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password) return unavailable()

  const incoming = new URL(request.url)
  origin.pathname = incoming.pathname
  origin.search = incoming.search
  origin.hash = ''
  const headers = new Headers(request.headers)
  for (const header of ['Host', 'Forwarded', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Forwarded-For',
    'X-NovaERP-Client-IP', 'X-NovaERP-Proxy']) headers.delete(header)
  const clientIp = request.headers.get('CF-Connecting-IP')
  if (clientIp) {
    headers.set('X-NovaERP-Client-IP', clientIp)
    headers.set('X-NovaERP-Proxy', env.NOVAERP_EDGE_SECRET)
  }

  let response
  try {
    response = await fetch(origin, { method: request.method, headers, body: request.body, redirect: 'manual' })
  } catch {
    return unavailable()
  }
  // Keep API redirects on the public origin so cookies and CSRF remain same-origin.
  const outgoing = new Response(response.body, response)
  const location = response.headers.get('Location')
  if (location) {
    const redirect = new URL(location, origin)
    if (redirect.origin === origin.origin) outgoing.headers.set('Location', redirect.pathname + redirect.search + redirect.hash)
  }
  outgoing.headers.set('Cache-Control', 'no-store')
  return outgoing
}
