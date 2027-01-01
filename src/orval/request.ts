import axios, {
  AxiosHeaders,
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
} from "axios"

/** A bearer token, a function that gets one, or `null` for an anonymous visitor. */
export type Identity =
  | string
  | null
  | (() => string | null | undefined | Promise<string | null | undefined>)

/** What one call changes, for itself only. */
export interface RequestOptions extends Omit<
  AxiosRequestConfig,
  "url" | "method" | "params" | "data" | "adapter"
> {
  /** Who calls. Default: whoever the axios instance says. */
  identity?: Identity
  /** Gets the whole answer, for its status or its headers. */
  onResponse?: (response: AxiosResponse) => void
}

const joinHeaders = (...sources: AxiosRequestConfig["headers"][]) => {
  const headers = new AxiosHeaders()
  for (const source of sources)
    if (source) headers.set(AxiosHeaders.from(source as AxiosHeaders))
  return headers
}

const joinSignals = (...signals: (AbortSignal | undefined)[]) => {
  const given = signals.filter((signal) => signal !== undefined)
  return given.length > 1 ? AbortSignal.any(given) : given[0]
}

/**
 * Sends each call with its identity. It is set where the request leaves, after every interceptor of
 * the instance, so neither the instance's account nor another call's can take its place.
 */
const sendAs = (
  http: AxiosInstance,
  identity: Identity,
): AxiosRequestConfig["adapter"] => {
  const send = axios.getAdapter(http.defaults.adapter)
  return async (config) => {
    const token = typeof identity === "function" ? await identity() : identity
    const headers = AxiosHeaders.from(config.headers)
    headers.delete("Authorization")
    if (token) headers.set("Authorization", `Bearer ${token}`)
    return send({
      ...config,
      headers,
      ...(!token && { withCredentials: false, auth: undefined }),
    })
  }
}

/** The function a generated client calls through: it returns the answer's data. */
export const createRequest =
  (http: AxiosInstance) =>
  async <T>(
    config: AxiosRequestConfig,
    { identity, onResponse, ...options }: RequestOptions = {},
  ): Promise<T> => {
    const signal = joinSignals(
      config.signal as AbortSignal | undefined,
      options.signal as AbortSignal | undefined,
    )
    const response = await http.request<T>({
      // The back ends read a list as a repeated key.
      paramsSerializer: http.defaults.paramsSerializer ?? { indexes: null },
      ...config,
      ...options,
      headers: joinHeaders(config.headers, options.headers),
      ...(signal && { signal }),
      ...(identity !== undefined && { adapter: sendAs(http, identity) }),
    })
    onResponse?.(response)
    return response.data
  }
