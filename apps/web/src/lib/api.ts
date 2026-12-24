// SPDX-License-Identifier: AGPL-3.0-only
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public field?: string) { super(message); }
}

/**
 * Organization this tab is showing. Sent with every request so the server can refuse
 * it if another tab has since switched the shared session to a different organization.
 */
let shownOrgId: string | null = null;
export const getShownOrg = () => shownOrgId;
export const setShownOrg = (id: string) => { shownOrgId = id; };

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (shownOrgId) headers['X-Org-Id'] = shownOrgId;
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? res.statusText, data?.error?.code, data?.error?.field);
  return data as T;
}
export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const put = <T = any>(url: string, body: unknown = {}) => api<T>('PUT', url, body);
export const patch = <T = any>(url: string, body: unknown = {}) => api<T>('PATCH', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);

export function qs(params: Record<string, string | number | null | undefined | boolean>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
