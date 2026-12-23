import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createModel } from '../server/model.mjs'
import { toolsFor } from '../server/agent.mjs'
import { apiUrl, usesFileKey } from '../shared/endpoint.mjs'

const cases = [
  ['openai-completions', { reasoning_effort: 'high' }, '/v1/chat/completions', 'authorization'],
  ['openai-responses', { reasoning: { effort: 'high' } }, '/v1/responses', 'authorization'],
]
function events(api, first) {
  if (api === 'openai-responses')
    return [
      {
        type: 'response.completed',
        response: {
          output: [
            first
              ? { type: 'function_call', call_id: 'call', name: 'read_file', arguments: '{"path":"demo.md"}' }
              : { type: 'message', content: [{ type: 'output_text', text: 'done' }] },
          ],
        },
      },
    ]
  return [
    {
      choices: [
        {
          delta: first
            ? {
                tool_calls: [
                  { index: 0, id: 'call', function: { name: 'read_file', arguments: '{"path":"demo.md"}' } },
                ],
              }
            : { content: 'done' },
          finish_reason: first ? 'tool_calls' : 'stop',
        },
      ],
    },
  ]
}

for (const [api, wire, path, keyHeader] of cases)
  test(api + ' model-specific options and streamed tool replay', async (t) => {
    const requests = []
    const server = createServer(async (req, res) => {
      let raw = ''
      for await (const part of req) raw += part
      requests.push({ headers: req.headers, url: req.url, body: JSON.parse(raw) })
      res.setHeader('content-type', 'text/event-stream')
      res.end(
        events(api, requests.length === 1)
          .map((e) => 'data: ' + JSON.stringify(e) + '\n\n')
          .join(''),
      )
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
    const model = await createModel(
      {
        mode: 'api',
        endpoint: api === 'openai-responses' ? endpoint + '/responses' : endpoint,
        effort: 'high',
        model: 'sample',
        stream: true,
        key: 'example',
        deepKey: 'unused',
        wire: { ...wire, system: 'bad', instructions: 'bad', tools: [] },
        vision: true,
      },
      [{ role: 'user', content: 'go' }],
    )
    const tools = toolsFor('read', model.vision)
    const signal = new AbortController().signal
    let text = ''
    const first = await model.step(tools, signal, (s) => (text += s))
    assert.equal(first.calls[0].name, 'read_file')
    assert.deepEqual(JSON.parse(first.calls[0].args), { path: 'demo.md' })
    model.result(first.calls[0], 'test-result')
    const final = await model.step(tools, signal, (s) => (text += s))
    assert.equal(text, 'done')
    assert.equal(final.calls.length, 0)
    for (const req of requests) {
      assert.equal(req.url, path)
      assert.equal(req.headers[keyHeader], keyHeader === 'authorization' ? 'Bearer example' : 'example')
      assert(!JSON.stringify(req).includes('unused'))
      assert(!JSON.stringify(req.body).includes('bad'))
      assert(req.body.tools.length > 0)
      for (const [key, value] of Object.entries(wire)) assert.deepEqual(req.body[key], value)
    }
    assert.match(JSON.stringify(requests[1].body), /test-result/)
  })
test('OpenAI compatible URLs and credential boundaries', () => {
  assert.equal(apiUrl('https://example.com/v1/responses/'), 'https://example.com/v1/responses')
  assert.equal(apiUrl('https://example.com/v1'), 'https://example.com/v1/chat/completions')
  assert.equal(apiUrl('https://example.com/v1/chat/completions'), 'https://example.com/v1/chat/completions')
  assert(usesFileKey('https://api.deepseek.com/responses'))
  assert(!usesFileKey('https://api.deepseek.com.example.com/responses'))
  assert(!usesFileKey('https://example.com/responses'))
  for (const url of ['http://example.com', 'https://x:y@example.com', 'https://example.com?key=secret'])
    assert.throws(() => apiUrl(url))
})
