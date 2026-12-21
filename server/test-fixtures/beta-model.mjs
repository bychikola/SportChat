// Test-only transport: lets the real SDK stream against a deterministic, offline provider.
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return nativeFetch(input, options);
  if (url.hostname !== 'sportchat-beta-provider.test') throw new Error('Unexpected external request in beta test');
  if (url.pathname !== '/v1/messages') return new Response('{}', { status: 404 });
  const body = JSON.parse(options.body);
  if (body.model !== 'fixture-beta-model') return new Response('{}', { status: 400 });
  const finish = 'Тестовый ответ: разбор сохранён.';
  const events = [
    ['message_start', { type:'message_start', message:{ id:'msg_beta_fixture', type:'message', role:'assistant',
      content:[], model:body.model, stop_reason:null, usage:{input_tokens:2,output_tokens:1} } }],
    ['content_block_start', { type:'content_block_start', index:0, content_block:{type:'text',text:''} }],
    ['content_block_delta', { type:'content_block_delta', index:0, delta:{type:'text_delta',text:finish} }],
    ['content_block_stop', {type:'content_block_stop',index:0}],
    ['message_delta', {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:8}}],
    ['message_stop', {type:'message_stop'}],
  ];
  return new Response(events.map(([event,item]) => `event: ${event}\ndata: ${JSON.stringify(item)}\n\n`).join(''), {
    headers: {'content-type':'text/event-stream'},
  });
};
