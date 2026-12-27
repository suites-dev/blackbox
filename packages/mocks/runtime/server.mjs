import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import mockttp from 'mockttp';
import { dependencyName, validateMock } from './definition.js';

const { BLACKBOX_MOCK_NAME: name, BLACKBOX_MOCK_TOKEN: token } = process.env;
dependencyName(name);
if (!token || !/^[a-f0-9]{32,128}$/iu.test(token)) throw new Error('Invalid control token');

const { matchers, Method, requestSteps } = mockttp;
const mock = mockttp.getLocal({
  cors: false,
  http2: false,
  debug: false,
  maxBodySize: 16384,
  recordTraffic: false,
  suggestChanges: false,
});
const empty = () => ({ total: 0, omitted: 0, calls: [] });
let journal = empty();

function rule(priority, predicates, response, log, path) {
  return {
    priority,
    matchers: predicates,
    steps: [
      new requestSteps.CallbackStep(({ method }) => {
        if (log) {
          log.calls.push({
            sequence: ++log.total,
            method: /^[A-Z]{1,12}$/u.test(method) ? method : 'OTHER',
            path: path ?? '[unmatched]',
            status: response.status,
            matched: path !== undefined,
          });
          if (log.calls.length > 64) {
            log.calls.shift();
            log.omitted++;
          }
        }
        return {
          statusCode: response.status,
          headers: { 'content-type': 'application/json', ...response.headers },
          body: JSON.stringify(response.body),
        };
      }),
    ],
  };
}

function configure(log, definition) {
  const rules = [
    rule(2, [new matchers.MethodMatcher(Method.GET), new matchers.FlexiblePathMatcher('/health')], {
      status: 200,
      body: { ok: true },
    }),
    rule(0, [new matchers.WildcardMatcher()], { status: 503, body: { error: 'unmatched' } }, log),
  ];
  if (definition) {
    const { method, match, path, response } = definition;
    const predicates = [
      new matchers.MethodMatcher(Method[method]),
      new matchers.FlexiblePathMatcher(path),
    ];
    if (match.kind === 'json') predicates.push(new matchers.JsonBodyMatcher(match.value));
    if (match.kind === 'form') predicates.push(new matchers.FormDataMatcher(match.value));
    rules.push(rule(1, predicates, response, log, path));
  }
  return mock.setRequestRules(...rules);
}

function digest(value) {
  return createHash('sha256').update(value).digest();
}
const expected = digest('Bearer ' + token);

async function control(req, res) {
  function send(status, value) {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      connection: 'close',
    });
    res.end(JSON.stringify(value));
  }
  if (
    req.headers.origin !== undefined ||
    !/^127\.0\.0\.1:[1-9]\d{0,4}$/u.test(req.headers.host ?? '') ||
    !timingSafeEqual(expected, digest(req.headers.authorization ?? ''))
  ) {
    return send(403, {});
  }
  if (req.method === 'GET' && req.url === '/calls') return send(200, journal);
  if (
    req.method !== 'POST' ||
    !['/use', '/reset'].includes(req.url) ||
    req.headers['content-type'] !== 'application/json'
  )
    return send(400, {});
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 16384) return send(413, {});
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (req.url === '/reset') {
    if (JSON.stringify(value) !== '{}') return send(400, {});
    const previous = journal;
    const next = empty();
    await configure(next);
    journal = next;
    return send(200, previous);
  }
  const definition = validateMock(value);
  if (definition.dependency !== name) return send(400, {});
  await configure(journal, definition);
  return send(200, { configured: true });
}

await configure(journal);
await mock.forAnyWebSocket().thenRejectConnection(403);
await mock.start(8080);
const admin = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
  control(req, res).catch(() => {
    res.writeHead(400, { connection: 'close' });
    res.end();
  });
});
admin.maxConnections = 32;
admin.listen(9090, '0.0.0.0');
async function close() {
  admin.close();
  admin.closeAllConnections();
  await mock.stop();
}
process.once('SIGTERM', close);
process.once('SIGINT', close);
