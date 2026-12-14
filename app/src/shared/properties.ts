// Properties of the parts (Material, MFG Process, Finish and the user's own columns), kept in properties.json in the
// model's folder. Values belong to a kind of part, which comes from the part's name, so they survive every rebuild and no
// part needs an ID. A single part can have its own value, which takes the place of its kind's. Pure functions only: the
// renderer works out the new content, the main process checks and writes it. python/soma/properties.py follows the same
// rules for kindOf.

export const PROPERTIES_FILE = 'properties.json';

/** One entry of a column's list, with the color it gets in the 3D view. */
export interface PropValue { name: string; color: string; [extra: string]: unknown }
export interface PropColumn { id: string; name: string; values: PropValue[]; [extra: string]: unknown }
/** Column id → value. null only for a single part: not set here, although its kind has a value. */
export type PropSet = Record<string, string | null>;
/** Part colors the user picked in place of those in the code, for a kind or a single part (which wins). */
export interface PropColors { kinds: Record<string, string>; parts: Record<string, string> }
/** Content of properties.json. Fields SOMA does not know stay in it when it is written. */
export interface PropFile { version: 1; columns: PropColumn[]; kinds: Record<string, PropSet>; parts: Record<string, PropSet>; colors?: PropColors; [extra: string]: unknown }
/** `rev`: fingerprint of the file as it was read. Writing needs it, so a change made elsewhere is never overwritten. */
export interface PropState { file: PropFile; rev: string; error?: string }
export interface PropResult extends PropState { ok: boolean; message?: string }

export type PropScope = 'kinds' | 'parts';
/** A row of the panel: a kind or a single part. */
export interface PropTarget { scope: PropScope; name: string }

/** Color of parts without a value. */
export const NOT_SET_COLOR = '#8a9099';
/** Colors for new values, easy to tell apart. */
const PALETTE = ['#e68019', '#1a73cc', '#1a9e73', '#8c4dbf', '#f2d933', '#d9534f', '#33b5c9', '#e673a6', '#80614a', '#7fb03a', '#5b6bd6', '#9ea3a8'];
const MAX_TEXT = 200;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === 'string' && !!x.trim() && x.length <= MAX_TEXT;
const isColor = (x: unknown): x is string => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x);
// Names come from the model: "constructor" must not find something that every object has
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

export const emptyProperties = (): PropFile => ({
  version: 1,
  columns: [{ id: 'material', name: 'Material', values: [] }, { id: 'process', name: 'MFG Process', values: [] }, { id: 'finish', name: 'Finish', values: [] }],
  kinds: {}, parts: {},
});

/** Without the side (_L, _R) and the number at the end. "M3" keeps its 3: one letter before it is no word. */
function stem(s: string): string {
  let cur = s;
  for (;;) {
    const next = cur.replace(/(?:^|[_\s-]+)[LR]$/, '').replace(/(?:(?:^|[_\s-]+)|(?<=\p{L}{2}))\d+$/u, '');
    if (next === cur) return cur;
    cur = next;
  }
}

/**
 * The kind of a part: its name after the last "__" without side and number. `drawer1__side_panel_L` is a `side_panel`.
 * Nothing left (`wheel1__L`): the text before the "__", cleaned the same way.
 */
export function kindOf(name: string): string {
  const at = name.lastIndexOf('__');
  if (at < 0) return stem(name) || name;
  return stem(name.slice(at + 2)) || stem(name.slice(0, at)) || name;
}

/** Reads the content of properties.json. Anything that does not fit is an error: nothing is dropped without saying so. */
export function parseProperties(text: string): { file: PropFile } | { error: string } {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { return { error: `is not valid JSON (${e instanceof Error ? e.message : String(e)})` }; }
  return checkProperties(data);
}

export function checkProperties(data: unknown): { file: PropFile } | { error: string } {
  if (!isObject(data)) return { error: 'is not a JSON object' };
  if (data.version !== undefined && data.version !== 1) return { error: `has version ${JSON.stringify(data.version)}, this SOMA reads version 1` };
  const base = emptyProperties();
  const columns = data.columns ?? base.columns, kinds = data.kinds ?? {}, parts = data.parts ?? {};
  if (!Array.isArray(columns)) return { error: 'needs a list for “columns”' };
  const out: PropColumn[] = [];
  const ids = new Set<string>();
  for (const c of columns) {
    if (!isObject(c) || !isText(c.id) || !isText(c.name)) return { error: 'has a column without “id” and “name”' };
    if (ids.has(c.id)) return { error: `has two columns with the id “${c.id}”` };
    ids.add(c.id);
    const values = c.values ?? [];
    if (!Array.isArray(values)) return { error: `needs a list for the values of “${c.name}”` };
    const list: PropValue[] = [];
    for (const v of values) {
      if (!isObject(v) || !isText(v.name)) return { error: `has a value without “name” in “${c.name}”` };
      if (list.some((x) => x.name === v.name)) return { error: `has the value “${v.name}” twice in “${c.name}”` };
      if (v.color !== undefined && !isColor(v.color)) return { error: `needs a color like #e68019 for “${v.name}”` };
      list.push({ ...v, name: v.name, color: isColor(v.color) ? v.color : freeColor(list) });
    }
    out.push({ ...c, id: c.id, name: c.name, values: list });
  }
  for (const [scope, sets] of [['kinds', kinds], ['parts', parts]] as const) {
    if (!isObject(sets)) return { error: `needs an object for “${scope}”` };
    for (const [name, set] of Object.entries(sets)) {
      if (!isObject(set)) return { error: `needs an object for “${name}” in “${scope}”` };
      for (const [col, v] of Object.entries(set)) {
        if (!ids.has(col)) return { error: `names the column “${col}” for “${name}”, but there is no such column` };
        if (!isText(v) && !(v === null && scope === 'parts')) return { error: `needs a text for “${col}” of “${name}”` };
      }
    }
  }
  const file: PropFile = { ...data, version: 1, columns: out, kinds: kinds as Record<string, PropSet>, parts: parts as Record<string, PropSet>, colors: undefined };
  if (data.colors === undefined) { delete file.colors; return { file }; }
  if (!isObject(data.colors)) return { error: 'needs an object for “colors”' };
  const colors = { ...data.colors, kinds: data.colors.kinds ?? {}, parts: data.colors.parts ?? {} };
  for (const scope of ['kinds', 'parts'] as const) {
    const set = colors[scope];
    if (!isObject(set)) return { error: `needs an object for “${scope}” in “colors”` };
    for (const [name, c] of Object.entries(set)) if (!isColor(c)) return { error: `needs a color like #e68019 for “${name}” in “colors”` };
  }
  return { file: { ...file, colors: colors as PropColors } };
}

/** The value of a part in a column, and where it comes from. `from` null: nothing is set. */
export function resolve(file: PropFile, part: string, col: string): { value: string | null; from: 'part' | 'kind' | null } {
  const mine = own(own(file.parts, part), col);
  if (mine !== undefined) return { value: mine, from: 'part' };
  const v = own(own(file.kinds, kindOf(part)), col);
  return v ? { value: v, from: 'kind' } : { value: null, from: null };
}

/** The value a row sets itself (undefined: none). */
export const ownValue = (file: PropFile, t: PropTarget, col: string): string | null | undefined => own(own(file[t.scope], t.name), col);

/** The kinds of these parts with their parts, sorted by name. */
export function kindsOf(names: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const n of names) { const k = kindOf(n); const l = out.get(k); if (l) l.push(n); else out.set(k, [n]); }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })));
}

/** Entries of the file that no part of the model uses. */
export function unmatched(file: PropFile, names: string[]): PropTarget[] {
  const parts = new Set(names), kinds = new Set(names.map(kindOf));
  const lost = (scope: PropScope, here: Set<string>) => [...new Set([...Object.keys(file[scope]), ...Object.keys(file.colors?.[scope] ?? {})])].filter((n) => !here.has(n)).map((name) => ({ scope, name }));
  return [...lost('kinds', kinds), ...lost('parts', parts)];
}

function freeColor(values: { color: string }[]): string {
  const used = new Set(values.map((v) => v.color.toLowerCase()));
  return PALETTE.find((c) => !used.has(c)) ?? PALETTE[values.length % PALETTE.length];
}

/** The values of a column: its list, then any that are only used by parts (written into the file by hand). */
export function columnValues(file: PropFile, col: string): PropValue[] {
  const c = file.columns.find((x) => x.id === col);
  if (!c) return [];
  const list = [...c.values];
  for (const sets of [file.kinds, file.parts]) for (const set of Object.values(sets)) {
    const v = own(set, col);
    if (v && !list.some((x) => x.name === v)) list.push({ name: v, color: freeColor(list) });
  }
  return list;
}

/** Part name → color for “Color by” this column. */
export function partColors(file: PropFile, names: string[], col: string): Map<string, string> {
  const colors = new Map(columnValues(file, col).map((v) => [v.name, v.color]));
  return new Map(names.map((n) => [n, colors.get(resolve(file, n, col).value ?? '') ?? NOT_SET_COLOR]));
}

/** The color the user picked for a row itself. */
export const pickedColor = (file: PropFile, t: PropTarget): string | undefined => own(file.colors?.[t.scope], t.name);

/** The color the user picked for a part, its own or that of its kind. undefined: the color from the code. */
const colorOf = (file: PropFile, part: string): string | undefined => pickedColor(file, { scope: 'parts', name: part }) ?? pickedColor(file, { scope: 'kinds', name: kindOf(part) });

/** Part name → color for “Part colors”: only the parts with a color the user picked. */
export function pickedColors(file: PropFile, names: string[]): Map<string, string> {
  return new Map(names.flatMap((n) => { const c = colorOf(file, n); return c ? [[n, c] as const] : []; }));
}

/** A row in the legend of “Part colors”. `code`: the color from the code. */
export interface ColorRow { target: PropTarget; count: number; color: string; code: string }

/**
 * One row per kind. A kind whose parts differ in color (in the code, or one part has a picked color) gets a row per part:
 * one color for all of them would paint parts the user did not mean.
 */
export function colorRows(file: PropFile, code: Map<string, string>): ColorRow[] {
  const row = (target: PropTarget, parts: string[]): ColorRow => {
    const c = code.get(parts[0]) ?? NOT_SET_COLOR;
    return { target, count: parts.length, code: c, color: colorOf(file, parts[0]) ?? c };
  };
  return [...kindsOf([...code.keys()])].flatMap(([kind, parts]) => {
    const split = new Set(parts.map((p) => code.get(p))).size > 1 || parts.some((p) => pickedColor(file, { scope: 'parts', name: p }));
    return split ? parts.map((p) => row({ scope: 'parts', name: p }, [p])) : [row({ scope: 'kinds', name: kind }, parts)];
  });
}

// ---- Changes: each returns a new content, the given one stays as it is (undo) -------------------------------------

const withColumn = (file: PropFile, id: string, fn: (c: PropColumn) => PropColumn): PropFile => ({ ...file, columns: file.columns.map((c) => (c.id === id ? fn(c) : c)) });

function putIn(sets: Record<string, PropSet>, name: string, col: string, value: string | null | undefined): Record<string, PropSet> {
  const { [col]: _old, ...rest } = own(sets, name) ?? {};
  const next = value === undefined ? rest : { ...rest, [col]: value };
  if (!Object.keys(next).length) { const { [name]: _set, ...others } = sets; return others; }
  return { ...sets, [name]: next };
}

/** Sets a value for rows (kinds, single parts). null: not set. undefined: a part follows its kind again. */
export function setValue(file: PropFile, targets: PropTarget[], col: string, value: string | null | undefined): PropFile {
  let out = value ? addValue(file, col, value) : file;
  for (const t of targets) {
    if (t.scope === 'kinds') { out = { ...out, kinds: putIn(out.kinds, t.name, col, value ?? undefined) }; continue; }
    // Not set, and the kind has nothing either: no entry needed
    const kind = own(own(out.kinds, kindOf(t.name)), col);
    out = { ...out, parts: putIn(out.parts, t.name, col, value === null && !kind ? undefined : value) };
  }
  return out;
}

export function addValue(file: PropFile, col: string, name: string): PropFile {
  return withColumn(file, col, (c) => (c.values.some((v) => v.name === name) ? c : { ...c, values: [...c.values, { name, color: columnValues(file, col).find((v) => v.name === name)?.color ?? freeColor(c.values) }] }));
}

const mapSets = (sets: Record<string, PropSet>, fn: (set: PropSet) => PropSet): Record<string, PropSet> =>
  Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, fn(s)] as const).filter(([, s]) => Object.keys(s).length));
const mapAll = (file: PropFile, fn: (set: PropSet) => PropSet): PropFile => ({ ...file, kinds: mapSets(file.kinds, fn), parts: mapSets(file.parts, fn) });

export function setValueColor(file: PropFile, col: string, name: string, color: string): PropFile {
  return isColor(color) ? withColumn(addValue(file, col, name), col, (c) => ({ ...c, values: c.values.map((v) => (v.name === name ? { ...v, color } : v)) })) : file;
}

export function renameValue(file: PropFile, col: string, from: string, to: string): PropFile {
  const out = withColumn(addValue(file, col, from), col, (c) => ({ ...c, values: c.values.map((v) => (v.name === from ? { ...v, name: to } : v)) }));
  return mapAll(out, (s) => (own(s, col) === from ? { ...s, [col]: to } : s));
}

export function removeValue(file: PropFile, col: string, name: string): PropFile {
  const out = withColumn(file, col, (c) => ({ ...c, values: c.values.filter((v) => v.name !== name) }));
  return mapAll(out, (s) => { if (own(s, col) !== name) return s; const { [col]: _gone, ...rest } = s; return rest; });
}

/** How many kinds and single parts use a value (no value: any value of the column). */
export function usesOf(file: PropFile, col: string, value?: string): number {
  return [...Object.values(file.kinds), ...Object.values(file.parts)].filter((s) => { const v = own(s, col); return value === undefined ? v !== undefined : v === value; }).length;
}

export function addColumn(file: PropFile, name: string): PropFile {
  const stemId = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'column';
  let id = stemId;
  for (let i = 2; file.columns.some((c) => c.id === id); i++) id = `${stemId}_${i}`;
  return { ...file, columns: [...file.columns, { id, name, values: [] }] };
}

export const renameColumn = (file: PropFile, id: string, name: string): PropFile => withColumn(file, id, (c) => ({ ...c, name }));

export function removeColumn(file: PropFile, id: string): PropFile {
  return mapAll({ ...file, columns: file.columns.filter((c) => c.id !== id) }, (s) => { const { [id]: _gone, ...rest } = s; return rest; });
}

function withColors(file: PropFile, scope: PropScope, set: Record<string, string>): PropFile {
  const next = { kinds: {}, parts: {}, ...file.colors, [scope]: set } as PropColors;
  if (Object.values(next).some((v) => !isObject(v) || Object.keys(v).length)) return { ...file, colors: next };
  const { colors: _none, ...rest } = file;
  return rest as PropFile;
}

/** Picks a part color for a row. The color from the code (`code`) again: no entry, unless the kind has another one. */
export function setPickedColor(file: PropFile, t: PropTarget, color: string, code: string): PropFile {
  if (!isColor(color)) return file;
  const { [t.name]: _old, ...rest } = file.colors?.[t.scope] ?? {};
  const kind = t.scope === 'parts' ? pickedColor(file, { scope: 'kinds', name: kindOf(t.name) }) : undefined;
  return withColors(file, t.scope, color === code && (!kind || kind === code) ? rest : { ...rest, [t.name]: color });
}

/** Columns in which `from` and `to` have different values: moving one onto the other has to ask. */
export function moveConflicts(file: PropFile, scope: PropScope, from: string, to: string): string[] {
  const a = own(file[scope], from) ?? {}, b = own(file[scope], to) ?? {};
  const ca = pickedColor(file, { scope, name: from }), cb = pickedColor(file, { scope, name: to });
  return [...Object.keys(a).filter((c) => Object.hasOwn(b, c) && a[c] !== b[c]), ...(ca && cb && ca !== cb ? ['Part color'] : [])];
}

/** Moves the values of a renamed kind or part to its new name. `replace`: where both have a value, the moved one wins. */
export function moveEntry(file: PropFile, scope: PropScope, from: string, to: string, replace: boolean): PropFile {
  if (from === to) return file;
  let out = file;
  const color = pickedColor(file, { scope, name: from });
  if (color) {
    const { [from]: _c, ...others } = file.colors![scope];
    out = withColors(out, scope, { ...others, [to]: replace ? color : own(others, to) ?? color });
  }
  const { [from]: moved, ...rest } = out[scope];
  if (!moved) return out;
  const there = own(rest, to) ?? {};
  return { ...out, [scope]: { ...rest, [to]: replace ? { ...there, ...moved } : { ...moved, ...there } } };
}

export function removeEntry(file: PropFile, scope: PropScope, name: string): PropFile {
  const { [name]: _gone, ...rest } = file[scope];
  const { [name]: _color, ...colors } = file.colors?.[scope] ?? {};
  return withColors({ ...file, [scope]: rest }, scope, colors);
}
