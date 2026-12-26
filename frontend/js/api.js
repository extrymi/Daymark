/**
 * Lightweight API client with automatic CSRF header injection,
 * 20s timeout guard, and clear Russian offline/network messages.
 */

let csrfToken = '';

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export function getCsrfToken() {
  return csrfToken;
}

export async function apiRequest(method, path, body = null) {
  const headers = {};
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  if (csrfToken && method !== 'GET') {
    headers['X-CSRF-Token'] = csrfToken;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      signal: controller.signal,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
  } catch (netErr) {
    clearTimeout(timeoutId);
    const isTimeout = netErr && netErr.name === 'AbortError';
    const msg = isTimeout
      ? 'Сервер Daymark долго не отвечает (таймаут 20с). Проверьте соединение и повторите попытку.'
      : 'Нет связи с сервером Daymark. Проверьте Wi-Fi или сеть — ваши данные на сервере в безопасности.';
    const err = new Error(msg);
    err.status = 0;
    err.isNetworkError = true;
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (data && data.csrf_token) {
    csrfToken = data.csrf_token;
  }

  if (!res.ok) {
    const err = new Error(data.error || `Ошибка сервера (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
