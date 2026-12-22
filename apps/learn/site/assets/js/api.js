/**
 * The API, as the site uses it. Same origin, session cookie: the browser
 * holds the session and this file never sees it.
 */

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "offline", "offline");
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: handled below */
  }
  if (!res.ok) {
    const e = json?.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? res.statusText, e.details);
  }
  return json?.data ?? null;
}

export const api = {
  me: () => call("GET", "/v1/auth/me").catch((e) => (e.status === 401 ? null : Promise.reject(e))),
  register: (b) => call("POST", "/v1/learn/register", b),
  signIn: (email, password) => call("POST", "/v1/auth/session", { email, password, organizationSlug: "direction-creation" }),
  signOut: () => call("DELETE", "/v1/auth/session"),
  lessons: (locale) => call("GET", `/v1/learn/lessons?locale=${locale}`),
  lesson: (id, locale) => call("GET", `/v1/learn/lessons/${encodeURIComponent(id)}?locale=${locale}`),
  submit: (id, locale, answers) => call("POST", `/v1/learn/lessons/${encodeURIComponent(id)}/submissions`, { locale, answers }),
  progress: (locale) => call("GET", `/v1/learn/progress?locale=${locale}`),
};
