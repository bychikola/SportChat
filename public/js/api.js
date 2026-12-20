/* REST + WebSocket транспорт */

export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = body !== undefined ? { 'Content-Type': 'application/json' } : {};
  const res = await fetch(`/api${path}`, {
    method,
    headers, signal,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch { /* пустой ответ */ }
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

/** WS с автопереподключением; onMessage(msg), onState(connected:boolean) */
export function connectWs({ onMessage, onState }) {
  let ws = null;
  let closedByUser = false;
  let retry = 0;
  let wasConnected = false;

  const open = async () => {
    if (closedByUser) return;
    try { await api('/auth/me'); } catch (e) {
      onState(false, false, e.status === 401 ? 'login' : 'offline');
      if (!closedByUser && e.status !== 401) setTimeout(open, 5000);
      return;
    }
    if (closedByUser) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      const first = !wasConnected;
      wasConnected = true;
      retry = 0;
      onState(true, first);
    };
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch { /* мусорный кадр */ }
    };
    ws.onclose = (e) => {
      onState(false, false, e.code === 1008 ? 'login' : 'offline');
      if (e.code === 1008) return;
      if (closedByUser) return;
      retry += 1;
      setTimeout(open, Math.min(800 * retry, 5000));
    };
    ws.onerror = () => ws.close();
  };

  open();

  return {
    get connected() { return ws?.readyState === WebSocket.OPEN; },
    send(obj) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
    },
    close() {
      closedByUser = true;
      ws?.close();
    },
  };
}
