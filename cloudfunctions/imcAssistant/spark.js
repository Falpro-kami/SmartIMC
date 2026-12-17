const { ChatOllama } = require('@langchain/ollama');
const { countTokens } = require('./context-budget');

const origin = 'https://spark.taile4d369.ts.net';
const model = 'qwen3:8b';

// Keep whole user/assistant pairs and leave room for tools, references and output.
function recent(messages) {
  let first = messages.length - 1;
  let length = messages[first].content.length;
  let tokens = countTokens(messages[first].content);
  while (first >= 2) {
    const pair = messages[first - 2].content + messages[first - 1].content;
    length += pair.length;
    tokens += countTokens(pair);
    if (length > 7200 || tokens > 4000) break;
    first -= 2;
  }
  return messages.slice(first);
}

function createModel(apiKey, numPredict, signal) {
  // Each invocation owns its client: cancelling one stream must not abort another.
  return new ChatOllama({
    model, baseUrl: origin, think: false, numCtx: 16384, numPredict, temperature: 0.3, maxRetries: 0,
    fetch: async (url, options) => {
      if (new URL(url).href !== origin + '/api/chat') throw new Error('Unexpected Spark endpoint');
      const headers = new Headers(options.headers);
      headers.set('Authorization', 'Bearer ' + apiKey);
      const combined = options.signal ? AbortSignal.any([options.signal, signal]) : signal;
      const response = await require('./spark-http')('/api/chat', { body: options.body, signal: combined, headers });
      if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error('Spark request failed'), { status: response.status });
      }
      return response;
    }
  });
}

// Signed deployment check. Use synthetic evidence without opening a member session.
async function check(key) {
  let stream = '', searched = false;
  try {
    const answer = await require('./model').reply(key, [{ role: 'user', content: '请查询实验室的设备台账，告诉我测试设备的编号。' }],
      async part => { stream += part; }, { search: async queries => {
        searched = queries.some(query => query.source === 'equipment');
        return JSON.stringify({ results: [{ id: 1, title: '测试设备', text: '编号 IMC-8857' }] });
      } });
    return { ok: searched && answer.includes('8857') && stream.includes('8857'), model, searched, streamed: !!stream };
  } catch (error) {
    return { ok: false, code: error.businessCode || 'MODEL_FAILURE', status: error.providerStatus,
      reason: error.cause?.cause?.code || error.cause?.code };
  }
}

module.exports = { createModel, recent, model, check };
