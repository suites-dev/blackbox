import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readCapsuleRecord, type CapsuleSessionRecord } from '../../records.js';
import { validateVerificationReceipt, type VerificationReceipt } from '../runtime/types.js';
import { verificationHtml } from './html.js';

function assertOwnership(receipt: VerificationReceipt, record: CapsuleSessionRecord): void {
  if (
    receipt.sessionId !== record.sessionId ||
    receipt.entryId !== record.system ||
    Date.parse(receipt.checkedAt) < Date.parse(record.admittedAt) ||
    (receipt.verdict === 'passed' &&
      (record.state !== 'stopped' || record.cleanup.kind !== 'complete'))
  ) {
    throw new Error('Verification conflicts with the retained Capsule session.');
  }
}

async function directory(projectDirectory: string, sessionId: string | null): Promise<string> {
  let current = await realpath(projectDirectory);
  const names =
    sessionId === null
      ? ['.blackbox', 'verification']
      : ['.blackbox', 'experiments', 'capsule-' + sessionId];
  for (const name of names) {
    current = join(current, name);
    if (sessionId === null) {
      await mkdir(current, { mode: 0o700 }).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error;
        }
      });
    }
    if (!(await lstat(current)).isDirectory()) {
      throw new Error('Unsafe verification directory.');
    }
  }
  return sessionId === null ? mkdtemp(join(current, 'attempt-')) : current;
}

/** A session may retain one receipt. A pre-admission failure has no session to attach to. */
export async function retainVerificationReport(
  projectDirectory: string,
  receipt: VerificationReceipt,
): Promise<{ json: string; html: string }> {
  if (!validateVerificationReceipt(receipt)) {
    throw new Error('Invalid operational verification receipt.');
  }
  const snapshot = structuredClone(receipt);
  const root = await directory(projectDirectory, snapshot.sessionId);
  if (snapshot.sessionId !== null) {
    assertOwnership(
      snapshot,
      await readCapsuleRecord({ projectDirectory, sessionId: snapshot.sessionId }),
    );
  }
  const json = join(root, 'verification.json');
  const html = join(root, 'verification.html');
  const options = { flag: 'wx', mode: 0o600 };
  await writeFile(html, verificationHtml(snapshot), options);
  try {
    await writeFile(json, JSON.stringify(snapshot, null, 2) + '\n', options);
  } catch (error) {
    await unlink(html);
    throw error;
  }
  return { json, html };
}

export async function readVerificationReport(
  projectDirectory: string,
  record: CapsuleSessionRecord,
): Promise<VerificationReceipt | undefined> {
  const root = await directory(projectDirectory, record.sessionId);
  const file = await open(
    join(root, 'verification.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw new Error('Cannot open retained verification.');
  });
  if (!file) {
    return undefined;
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 16384 || info.nlink !== 1) {
      throw new Error();
    }
    const receipt: unknown = JSON.parse(await file.readFile('utf8'));
    if (!validateVerificationReceipt(receipt)) {
      throw new Error();
    }
    assertOwnership(receipt, record);
    return receipt;
  } catch {
    throw new Error('Invalid retained verification for this Capsule session.');
  } finally {
    await file.close();
  }
}
