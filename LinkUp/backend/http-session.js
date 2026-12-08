const COOKIE = 'linkup_session';
function getToken(request) {
  const authorization = request.headers.authorization;
  if (authorization?.startsWith('Bearer ')) return authorization.slice(7);
  // Kept for non-browser course/benchmark clients. Browsers use HttpOnly cookies.
  if (typeof request.headers['x-session-token'] === 'string') return request.headers['x-session-token'];
  for (const field of (request.headers.cookie || '').split(';')) {
    const index = field.indexOf('=');
    if (field.slice(0, index).trim() === COOKIE) return field.slice(index + 1).trim();
  }
}
function setSessionCookie(response, token, { secure, maxAge } = {}) {
  response.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}
function sameOrigin(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers.origin;
  if (!origin) return true; // CLI clients do not send Origin; they still need credentials.
  try { return new URL(origin).host === request.headers.host; } catch { return false; }
}
module.exports = { getToken, setSessionCookie, sameOrigin };
