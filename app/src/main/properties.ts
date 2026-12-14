import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkProperties, emptyProperties, parseProperties, PROPERTIES_FILE, type PropResult, type PropState } from '../shared/properties';

/**
 * Properties of the parts (Material, MFG Process, Finish …) from the panel of the same name. Only this file and the user
 * (or the agent) write properties.json: a build reads it at most, so running the model again changes nothing.
 */
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
// The folder counts too: a change meant for the model that was open before does not land in this one
const revOf = (dir: string, text: string | null) => crypto.createHash('sha256').update(`${dir}\0${text === null ? 'none' : `file\0${text}`}`).digest('hex').slice(0, 24);

export function readProperties(dir: string): PropState {
  let text: string;
  try { text = fs.readFileSync(path.join(dir, PROPERTIES_FILE), 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { file: emptyProperties(), rev: revOf(dir, null) };
    return { file: emptyProperties(), rev: '', error: `${PROPERTIES_FILE} cannot be read: ${msg(e)}` };
  }
  const r = parseProperties(text);
  if ('error' in r) return { file: emptyProperties(), rev: revOf(dir, text), error: `${PROPERTIES_FILE} ${r.error}. Nothing is written until it is fixed. Ask the agent to fix the file.` };
  return { file: r.file, rev: revOf(dir, text) };
}

/** Writes the content, if the file is still the one it was worked out from (`rev`). Otherwise the current state comes back. */
export function writeProperties(dir: string, data: unknown, rev: unknown): PropResult {
  const cur = readProperties(dir);
  if (cur.error) return { ...cur, ok: false, message: `${cur.error} Nothing was changed.` };
  if (rev !== cur.rev) return { ...cur, ok: false, message: `${PROPERTIES_FILE} was changed elsewhere in the meantime. It is loaded again, please repeat your change.` };
  const next = checkProperties(data);
  if ('error' in next) return { ...cur, ok: false, message: `Nothing was changed: ${PROPERTIES_FILE} ${next.error}.` };
  const text = `${JSON.stringify(next.file, null, 2)}\n`;
  const file = path.join(dir, PROPERTIES_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    // Write it completely first, then swap: half a file would lose all values
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the message below says what went wrong */ }
    return { ...cur, ok: false, message: `${PROPERTIES_FILE} could not be written: ${msg(e)}` };
  }
  return { file: next.file, rev: revOf(dir, text), ok: true };
}
