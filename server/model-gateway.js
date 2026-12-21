import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const methods = new Set(['/v1/messages', '/v1/messages/count_tokens']);

export function providerRequest(body, provider, deepseek) {
  const request = { ...body, ...(provider.model && { model: provider.model }) };
  if (provider.effort === 'default') return request;
  const output = { ...request.output_config };
  if (provider.effort === 'off') {
    request.thinking = { type: 'disabled' };
    delete output.effort;
    if (Object.keys(output).length) request.output_config = output;
    else delete request.output_config;
    return request;
  }
  if (deepseek) {
    request.thinking = { type: 'enabled' };
    output.effort = provider.effort === 'medium' ? 'high' : provider.effort;
  } else {
    output.effort = provider.effort;
  }
  request.output_config = output;
  return request;
}

// A per-turn, authenticated loopback adapter; provider credentials never go to the CLI.
export async function openModelGateway(provider, { signal, fetcher = fetch } = {}) {
  const base = new URL(provider.baseURL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Model provider must be an HTTPS Anthropic API URL');
  }
  const deepseek = base.hostname === 'api.deepseek.com';
  const basePath = base.pathname.replace(/\/+$/, '');
  const token = randomBytes(32).toString('hex');
  let responseStatus = null;
  const server = http.createServer(async (req, res) => {
    const reject = status => { if (!res.headersSent) res.writeHead(status); res.end(); };
    try {
      if (req.headers.authorization !== 'Bearer ' + token) return reject(401);
      const target = new URL(req.url, 'http://localhost');
      if (req.method !== 'POST' || !methods.has(target.pathname)) return reject(404);
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) return reject(413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return reject(400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(400);
      const destination = new URL(base);
      destination.pathname = basePath + target.pathname;
      destination.search = target.search;
      const headers = {
        'content-type': 'application/json',
        'anthropic-version': req.headers['anthropic-version'] || '2023-06-01',
        ...(req.headers['anthropic-beta'] ? { 'anthropic-beta': req.headers['anthropic-beta'] } : {}),
        ...(provider.token ? { authorization: `Bearer ${provider.token}` } : { 'x-api-key': provider.key }),
      };
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const upstream = await fetcher(destination, {
        method: 'POST', headers, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        body: JSON.stringify(providerRequest(body, provider, deepseek)),
      });
      if (target.pathname === '/v1/messages') responseStatus = upstream.ok ? null : upstream.status;
      if (!upstream.ok) {
        if (upstream.body) void upstream.body.cancel().catch(() => {});
        res.writeHead(upstream.status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Model provider rejected the request.' } }));
      }
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
      else res.end();
    } catch {
      reject(502);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, token, get responseStatus() { return responseStatus; }, close() { server.close(); server.closeAllConnections(); } };
}
