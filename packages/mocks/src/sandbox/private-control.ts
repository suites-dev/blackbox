import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

import { journal, type Control } from '../client.js';
import { check, dependencyName, record } from '../definition.js';

const run = promisify(execFile);

// Docker cannot publish ports on internal-only peers. Use a fixed program in the
// exact project/service container, never a shell. The peer checks session identity
// before contacting its own control server. Bound the remote lifetime separately
// since cancellation of the local Docker CLI may not kill the exec process.
const request = `
  const timer = setTimeout(() => process.exit(1), 4000);
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    if (size > 16640) process.exit(1);
    parts.push(part);
  }
  const { action, body, owner, name } = JSON.parse(Buffer.concat(parts));
  const token = process.env.BLACKBOX_MOCK_TOKEN;
  const { createHash } = await import('node:crypto');
  if (name !== process.env.BLACKBOX_MOCK_NAME ||
      createHash('sha256').update(token).digest('hex') !== owner ||
      !['calls', 'use', 'reset'].includes(action)) process.exit(1);
  const reply = await fetch('http://127.0.0.1:9090/' + action, {
    method: action === 'calls' ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    redirect: 'error', body: JSON.stringify(body)
  });
  if (reply.status !== 200 || !reply.body) process.exit(1);
  let length = 0;
  for await (const chunk of reply.body) {
    length += chunk.length;
    if (length > 32768) process.exit(1);
    process.stdout.write(chunk);
  }
  clearTimeout(timer);
`;

export function privateControl(peer: { id: string; name: string; token: string }): Control {
  const { id, name, token } = peer;
  dependencyName(name);
  check(/^[a-f0-9]{64}$/u.test(id) && /^[a-f0-9]{64}$/u.test(token));
  const owner = createHash('sha256').update(token).digest('hex');
  // A CLI failure or cancellation does not prove the server rejected a write.
  // Block further use until a valid acknowledgement, and discard reads that
  // overlap a write. An uncertain peer can only be recovered by a new session.
  let pendingWrite = false;
  let generation = 0;
  return async (action, body, signal) => {
    check(!pendingWrite);
    const data = JSON.stringify({ action, body, owner, name });
    check(Buffer.byteLength(data) <= 16640);
    signal.throwIfAborted();
    // The host CLI may use an SSH-backed Docker context. Never forward its
    // socket or other host environment to the container via exec flags.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(PATH|HOME|XDG_RUNTIME_DIR|SSH_AUTH_SOCK|DOCKER_(HOST|CONFIG|CONTEXT|TLS|TLS_VERIFY|CERT_PATH|API_VERSION))$/u.test(
          key,
        ),
      ),
    );
    if (action !== 'calls') {
      pendingWrite = true;
      generation += 1;
    }
    const started = generation;
    const job = run(
      'docker',
      ['exec', '-i', id, 'node', '--input-type=module', '--eval', request],
      { shell: false, env, signal, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 32768 },
    );
    if (job.child.stdin !== null) {
      job.child.stdin.on('error', () => job.child.kill('SIGKILL')).end(data);
    }
    const result: unknown = JSON.parse((await job).stdout);
    signal.throwIfAborted();
    check(started === generation);
    if (action === 'use') {
      record(result);
      check(result.configured === true);
    } else if (action === 'reset') {
      journal(result);
    }
    pendingWrite = false;
    return result;
  };
}
