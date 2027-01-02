import axios, {
  AxiosHeaders,
  CanceledError,
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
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

const CREDENTIALS = ["Authorization", "Cookie"]

/** Waits for a token, unless the call is cancelled first. */
const tokenOf = async (
  identity: NonNullable<Identity>,
  config: InternalAxiosRequestConfig,
) => {
  const signal = config.signal as AbortSignal | undefined
  let cancel = () => {}
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new CanceledError(undefined, config))
  })
  signal?.addEventListener("abort", cancel)
  const ask = async () =>
    typeof identity === "function" ? identity() : identity
  try {
    return await Promise.race([cancelled, ask()])
  } finally {
    signal?.removeEventListener("abort", cancel)
  }
}

/** Axios gives no blob in Node: it takes the bytes for a text. */
const withBlob = (response: AxiosResponse) => {
  if (response.data)
    response.data = new Blob([response.data as ArrayBuffer], {
      type: String(response.headers["content-type"] ?? ""),
    })
  return response
}

/**
 * Sends one call. Its identity is set where the request leaves, after every interceptor of the
 * instance, so neither the instance's account nor another call's can take its place.
 */
const sendOne = (
  http: AxiosInstance,
  { identity, headers, withCredentials = false }: RequestOptions,
): AxiosRequestConfig["adapter"] => {
  const send = axios.getAdapter(http.defaults.adapter)
  return async (given) => {
    const config = { ...given, headers: AxiosHeaders.from(given.headers) }
    if (identity !== undefined) {
      const token = identity && (await tokenOf(identity, given))
      config.headers.delete(CREDENTIALS)
      const cookie = joinHeaders(headers).get("Cookie")
      if (cookie) config.headers.set("Cookie", cookie)
      if (token) config.headers.set("Authorization", `Bearer ${token}`)
      Object.assign(config, { auth: undefined, withCredentials })
    }
    if (config.responseType !== "blob" || typeof XMLHttpRequest !== "undefined")
      return send(config)
    config.responseType = "arraybuffer"
    try {
      return withBlob(await send(config))
    } catch (error) {
      if (axios.isAxiosError(error) && error.response) withBlob(error.response)
      throw error
    } finally {
      // An interceptor may send this same configuration again.
      config.responseType = "blob"
    }
  }
}

/**
 * `AbortSignal.any` is missing in Safari before 17.4 and Chrome before 116. `release` lets go of
 * the signals given, as one of them may outlive many calls.
 */
const joinSignals = (
  signals: AbortSignal[],
): { signal?: AbortSignal; release: () => void } => {
  if (signals.length < 2) return { signal: signals[0], release: () => {} }
  if ("any" in AbortSignal)
    return { signal: AbortSignal.any(signals), release: () => {} }
  const joined = new AbortController()
  const abort = ({ target }: Pick<Event, "target">) =>
    joined.abort((target as AbortSignal).reason)
  for (const signal of signals) {
    if (signal.aborted) abort({ target: signal })
    signal.addEventListener("abort", abort)
  }
  return {
    signal: joined.signal,
    release: () =>
      signals.forEach((signal) => signal.removeEventListener("abort", abort)),
  }
}

/** The function a generated client calls through: it returns the answer's data. */
export const createRequest =
  (http: AxiosInstance) =>
  async <T>(
    config: AxiosRequestConfig,
    requestOptions: RequestOptions = {},
  ): Promise<T> => {
    const { identity: _, onResponse, ...options } = requestOptions
    const signals = [config.signal, options.signal] as (
      | AbortSignal
      | undefined
    )[]
    const { signal, release } = joinSignals(
      signals.filter((given) => given !== undefined),
    )
    try {
      const response = await http.request<T>({
        // The back ends read a list as a repeated key.
        paramsSerializer: http.defaults.paramsSerializer ?? { indexes: null },
        ...config,
        ...options,
        headers: joinHeaders(config.headers, options.headers),
        signal,
        adapter: sendOne(http, requestOptions),
      })
      onResponse?.(response)
      return response.data
    } finally {
      release()
    }
  }
