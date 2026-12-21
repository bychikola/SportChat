// A superseded response must not change the view, even if its fetch cannot be aborted.
export function latestFeedRequest({ timeoutMs = 0 } = {}) {
  let active;
  function cancel() {
    const previous = active;
    active = null;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.controller.abort();
  }
  return {
    begin(key) {
      if (active?.key === key) return null;
      cancel();
      const controller = new AbortController();
      const ticket = { key, controller };
      active = ticket;
      if (timeoutMs > 0) {
        ticket.timer = setTimeout(() => {
          ticket.timedOut = true;
          controller.abort();
        }, timeoutMs);
      }
      return {
        signal:controller.signal,
        current:() => active === ticket,
        timedOut:() => ticket.timedOut === true,
        finish() {
          if (active !== ticket) return false;
          clearTimeout(ticket.timer);
          active = null;
          return true;
        },
      };
    },
    cancel,
  };
}
