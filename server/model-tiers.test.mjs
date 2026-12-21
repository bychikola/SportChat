import test from 'node:test';
import assert from 'node:assert/strict';
import { openModelGateway, providerRequest } from './model-gateway.js';
import { resolveProvider } from './provider-runtime.js';
import { modelFailureMessage, publicBlocks } from './agent.js';

test('a configured mode selects exactly its own provider and model instead of the legacy default', () => {
  const config = { active: { provider: 'config', model: 'default-legacy' },
    providers: { deepseek: { apiKey: 'fixture-key', baseURL: 'https://api.deepseek.com/anthropic' } } };
  const env = { ANTHROPIC_MODEL: 'env-model', ANTHROPIC_API_KEY: 'test-env' };
  assert.equal(resolveProvider({ config, env }).model, 'default-legacy');
  assert.deepEqual(resolveProvider({ config, env, assignment: { provider: 'deepseek', model: 'deepseek-v4-pro', effort: 'max' } }),
    { baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-pro', token: 'fixture-key', key: '', effort: 'max' });
});

test('direct DeepSeek uses Anthropic-compatible request fields', () => {
  const seed = { model: 'fallback-sdk-model', output_config: { effort: 'low', format: 'fixture' } };
  const provider = { model: 'deepseek-v4-pro', effort: 'max' };
  const max = providerRequest(seed, provider, true);
  assert.equal(max.model, 'deepseek-v4-pro');
  assert.deepEqual(max.thinking, { type: 'enabled' });
  assert.equal(max.output_config.effort, 'max');
  assert.equal(providerRequest(seed, { ...provider, effort: 'medium' }, true).output_config.effort, 'high');
  const off = providerRequest(seed, { ...provider, effort: 'off' }, true);
  assert.equal(off.thinking.type, 'disabled');
  assert.deepEqual(off.output_config, { format: 'fixture' });
  assert.equal(providerRequest(seed, { ...provider, effort: 'medium' }, false).output_config.effort, 'medium');
});

test('the loopback adapter forwards the mode model and effort and streams the response', async t => {
  const captured = [];
  const gateway = await openModelGateway({
    baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-pro', token: 'fixture-upstream', effort: 'max',
  }, { fetcher: async (target, options) => {
    captured.push({ url: target.href, auth: options.headers.authorization, body: JSON.parse(options.body) });
    return new Response('data: fixture\n\n', { headers: { 'content-type': 'text/event-stream' } });
  } });
  t.after(() => gateway.close());
  const request = await fetch(gateway.url + '/v1/messages', {
    method: 'POST', headers: { authorization: 'Bearer ' + gateway.token },
    body: JSON.stringify({ model: 'sdk-id', stream: true }),
  });
  assert.equal(request.status, 200);
  assert.equal(await request.text(), 'data: fixture\n\n');
  assert.deepEqual(captured[0], { url: 'https://api.deepseek.com/anthropic/v1/messages', auth: 'Bearer fixture-upstream',
    body: { model: 'deepseek-v4-pro', stream: true, thinking: { type: 'enabled' }, output_config: { effort: 'max' } } });
});

test('SDK blocks exposed to browsers do not contain hidden reasoning or model metadata', () => {
  assert.deepEqual(publicBlocks([
    { type: 'text', text: 'Done', model: 'private-model' },
    { type: 'thinking', thinking: 'private-reasoning' },
  ]), [{ type: 'text', text: 'Done' }]);
});


test('a provider limit explains how to continue without exposing the upstream response', async t => {
  let status = 402;
  const gateway = await openModelGateway({
    baseURL: 'https://provider.test', model: 'private-model', token: 'private-key',
  }, { fetcher: async () => new Response('private-key, private-model, raw billing details', { status }) });
  t.after(() => gateway.close());
  const request = suffix => fetch(gateway.url + '/v1/messages' + suffix, {
    method: 'POST', headers: { authorization: 'Bearer ' + gateway.token },
    body: JSON.stringify({ model: 'sdk-id' }),
  });
  const denied = await request('');
  assert.equal(denied.status, 402);
  assert.doesNotMatch(await denied.text(), /private-|billing/);
  assert.equal(gateway.responseStatus, 402);
  assert.match(modelFailureMessage(gateway.responseStatus, 'fallback'), /Лимит.*другой режим/);
  status = 429;
  const estimate = await request('/count_tokens');
  assert.equal(estimate.status, 429);
  await estimate.text();
  assert.equal(gateway.responseStatus, 402);
  status = 200;
  await (await request('')).text();
  assert.equal(gateway.responseStatus, null);
});
