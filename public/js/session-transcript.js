export function createTranscriptReader({ request, apply, onError, timeoutMs = 15_000 }) {
  let active;
  function cancel() {
    active?.abort();
    active = null;
  }

  return {
    cancel,
    async open(session, isCurrent) {
      cancel();
      const controller = new AbortController();
      active = controller;
      const relevant = () => active === controller && isCurrent();
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
        const transcript = await request(session.id, signal);
        signal.throwIfAborted();
        if (!relevant()) return;
        if (!Array.isArray(transcript?.items) || transcript.items.some(item =>
          !item || !['user', 'ai'].includes(item.role) || typeof item.text !== 'string' ||
          (item.tools != null && !Array.isArray(item.tools)))) throw new TypeError('Invalid transcript');
        apply(session, transcript.items);
      } catch (error) {
        if (relevant()) onError(error);
      } finally {
        if (active === controller) active = null;
      }
    },
  };
}

export function transcriptErrorText(error) {
  if (error?.status === 401 || error?.status === 403) return 'Нет доступа к разбору. Войди снова.';
  if (error?.status === 404) return 'Разбор больше недоступен. Обновляю список.';
  if (error?.name === 'TimeoutError') return 'Разбор не загрузился вовремя. Нажми на него ещё раз.';
  return 'Не удалось открыть разбор. Нажми на него ещё раз.';
}
