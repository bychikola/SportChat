// Keep the last confirmed list on transient failures, but discard it when
// access is revoked. Slow responses must not replace a more recent refresh.
export function createSessionHistory({ request, replace, status, timeoutMs = 15_000 }) {
  let active;
  let hasRows = false;

  return async function refresh() {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    status('loading', hasRows);

    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      const rows = await request(signal);
      signal.throwIfAborted();
      if (active !== controller) return;
      if (!Array.isArray(rows)) throw new TypeError('Invalid session list');
      replace(rows);
      hasRows = rows.length > 0;
      status(hasRows ? 'ready' : 'empty', hasRows);
    } catch (error) {
      if (active !== controller) return;
      if (error?.status === 401 || error?.status === 403) {
        replace([]);
        hasRows = false;
        status('signed-out', false);
      } else {
        status(error?.name === 'TimeoutError' ? 'timeout' : 'error', hasRows);
      }
    } finally {
      if (active === controller) active = null;
    }
  };
}
