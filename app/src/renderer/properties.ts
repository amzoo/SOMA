import {
  addColumn, addValue, colorRows, columnValues, emptyProperties, kindOf, kindsOf, moveConflicts, moveEntry, NOT_SET_COLOR, ownValue, partColors, pickedColor, pickedColors, removeColumn, removeEntry, removeValue,
  renameColumn, renameValue, resolve, setPickedColor, setValue, setValueColor, unmatched, usesOf, type PropFile, type PropResult, type PropState, type PropTarget,
} from '../shared/properties';
import { icon } from './icons';
import { ask, askText, el, menuItem, menus } from './ui';

interface Deps {
  state(): Promise<PropState>;
  save(file: PropFile, rev: string): Promise<PropResult>;
  /** Selects these parts in the 3D view. */
  select(names: string[]): void;
  /** Values, colors or the parts changed: colors in the 3D view and the dot at the rail follow. */
  changed(): void;
  toast(text: string, kind?: 'ok' | 'info' | 'error'): void;
}
interface Ui { list: HTMLElement; count: HTMLElement; undo: HTMLButtonElement; add: HTMLButtonElement; menu: HTMLElement }

const VALUE = 'v:', NOT_SET = 'none', FOLLOW = 'kind', ADD = 'add', VARIES = 'varies';
const MAX_UNDO = 50;
const keyOf = (t: PropTarget) => `${t.scope}:${t.name}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Sidebar "Properties": one row per kind of part, its parts below when expanded, one column per property. The rules are
 * in shared/properties.ts. Changes are written one after another, each from the content the one before it left.
 */
export class PropertiesPanel {
  private st: PropState = { file: emptyProperties(), rev: '' };
  private loaded = false;
  /** Names of the parts of the current model. null: not loaded yet, then nothing counts as missing. */
  private names: string[] | null = null;
  private open = new Set<string>();
  private picked = new Map<string, PropTarget>();
  private history: PropFile[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  /** Counts the models: what was still running for the previous one is dropped. */
  private model = 0;
  /** A list has the focus, maybe open: draw again when it is done. */
  private deferred = false;

  constructor(private ui: Ui, private deps: Deps) {
    ui.undo.addEventListener('click', () => void this.undo());
    ui.add.addEventListener('click', () => void this.newColumn());
    ui.list.addEventListener('focusout', () => setTimeout(() => { if (this.deferred && !this.editing()) this.render(); }, 0));
  }

  get file(): PropFile { return this.st.file; }
  get parts(): string[] { return this.names ?? []; }
  /** Something the user should look at: the file cannot be read, or entries belong to no part. */
  get attention(): boolean { return !!this.st.error || (!!this.names && unmatched(this.st.file, this.names).length > 0); }

  reset(): void {
    this.model++;
    this.st = { file: emptyProperties(), rev: '' };
    this.loaded = false;
    this.names = null;
    this.open.clear(); this.picked.clear(); this.history = [];
    this.render(true);
    this.deps.changed();
  }

  setParts(names: string[]): void {
    this.names = names;
    const here = new Set([...names.map((n) => `parts:${n}`), ...names.map((n) => `kinds:${kindOf(n)}`)]);
    for (const k of [...this.picked.keys()]) if (!here.has(k)) this.picked.delete(k);
    this.render();
    this.deps.changed();
  }

  refresh(): Promise<void> {
    return this.run(async (model) => {
      const st = await this.deps.state();
      if (model !== this.model) return;
      if (this.loaded && st.rev === this.st.rev && st.error === this.st.error) return;
      if (this.loaded) this.history = []; // changed elsewhere: undoing would take that back too
      this.st = st;
      this.loaded = true;
      this.render();
      this.deps.changed();
    });
  }

  private run(job: (model: number) => Promise<void>): Promise<void> {
    const model = this.model;
    const next = this.queue.then(async () => { if (model === this.model) await job(model); })
      .catch((e) => { if (model === this.model) this.deps.toast(`Properties: ${e instanceof Error ? e.message : String(e)}`, 'error'); });
    this.queue = next;
    return next;
  }

  /** Makes a change and writes it. */
  change(fn: (file: PropFile) => PropFile, remember = true): Promise<void> {
    return this.run(async (model) => {
      const before = this.st.file;
      const next = fn(before);
      if (next === before || JSON.stringify(next) === JSON.stringify(before)) { this.render(true); return; }
      const r = await this.deps.save(next, this.st.rev);
      if (model !== this.model) return;
      const elsewhere = r.rev !== this.st.rev;
      this.st = { file: r.file, rev: r.rev, ...(r.error ? { error: r.error } : {}) };
      if (r.ok) { if (remember) this.history = [...this.history, before].slice(-MAX_UNDO); }
      else { if (elsewhere) this.history = []; this.deps.toast(r.message ?? 'The properties could not be saved.', 'error'); }
      this.render(true);
      this.deps.changed();
    });
  }

  undo(): Promise<void> {
    const last = this.history.at(-1);
    if (!last) return Promise.resolve();
    return this.change(() => { this.history = this.history.filter((x) => x !== last); return last; }, false);
  }

  // ---- Columns and their values ---------------------------------------------------------------------------------

  private async newColumn(): Promise<void> {
    const name = await askText({ title: 'New property', label: 'Name of the column, for example Supplier', button: 'Add', check: (s) => this.columnTaken(s) });
    if (name) await this.change((f) => addColumn(f, name));
  }

  private columnTaken(name: string, except?: string): string | null {
    return this.st.file.columns.some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase()) ? `There is already a property “${name}”.` : null;
  }

  private valueTaken(col: string, name: string, except?: string): string | null {
    const same = columnValues(this.st.file, col).find((v) => v.name !== except && v.name.toLowerCase() === name.toLowerCase());
    return same ? `There is already a value “${same.name}”.` : null;
  }

  private columnMenu(id: string, anchor: HTMLElement): void {
    const c = this.st.file.columns.find((x) => x.id === id);
    if (!c) return;
    const values = columnValues(this.st.file, id);
    this.ui.menu.replaceChildren(
      el('div', { className: 'mh', textContent: c.name }),
      menuItem('Rename property …', { icon: 'pen', onClick: () => void (async () => {
        const name = await askText({ title: 'Rename property', value: c.name, button: 'Rename', check: (s) => this.columnTaken(s, id) });
        if (name) await this.change((f) => renameColumn(f, id, name));
      })() }),
      menuItem('Add value …', { icon: 'plus', onClick: () => void (async () => {
        const name = await this.askValue(id);
        if (name) await this.change((f) => addValue(f, id, name));
      })() }),
      menuItem('Remove property …', { icon: 'trash', onClick: () => void this.dropColumn(id, c.name) }),
      ...(values.length ? [el('div', { className: 'msep' }), el('div', { className: 'mh', textContent: 'Values' })] : []),
      ...values.map((v) => {
        const b = menuItem(v.name, { sub: usesOf(this.st.file, id, v.name) ? '' : 'not used', cls: 'keep', onClick: () => this.valueMenu(id, v.name, anchor) });
        const sw = el('span', { className: 'sw' });
        sw.style.background = v.color;
        b.firstElementChild!.replaceWith(sw);
        return b;
      }));
    menus.toggle(this.ui.menu, anchor, 'left');
  }

  private valueMenu(col: string, value: string, anchor: HTMLElement): void {
    menus.close();
    this.ui.menu.replaceChildren(
      el('div', { className: 'mh', textContent: value }),
      menuItem('Rename value …', { icon: 'pen', onClick: () => void (async () => {
        const name = await askText({ title: 'Rename value', value, button: 'Rename', check: (s) => this.valueTaken(col, s, value) });
        if (name) await this.change((f) => renameValue(f, col, value, name));
      })() }),
      menuItem('Remove value …', { icon: 'trash', onClick: () => void (async () => {
        const n = usesOf(this.st.file, col, value);
        if (n && await ask({ title: 'Remove value', message: `Remove “${value}”?`, detail: `${plural(n, 'row')} in this model will be “Not set” instead.`, buttons: ['Remove', 'Cancel'] }) !== 0) return;
        await this.change((f) => removeValue(f, col, value));
      })() }));
    menus.toggle(this.ui.menu, anchor, 'left');
  }

  private async dropColumn(id: string, name: string): Promise<void> {
    const n = usesOf(this.st.file, id);
    if (await ask({ title: 'Remove property', message: `Remove “${name}”?`, detail: n ? `Its values in ${plural(n, 'row')} are removed too.` : 'It has no values yet.', buttons: ['Remove', 'Cancel'] }) !== 0) return;
    await this.change((f) => removeColumn(f, id));
  }

  private askValue(col: string): Promise<string | null> {
    const name = this.st.file.columns.find((c) => c.id === col)?.name ?? '';
    return askText({ title: `${name}: new value`, label: 'Name of the value', button: 'Add', check: (s) => this.valueTaken(col, s) });
  }

  // ---- Drawing --------------------------------------------------------------------------------------------------

  private editing(): boolean {
    const a = document.activeElement;
    return !!a && this.ui.list.contains(a) && a.tagName === 'SELECT';
  }

  render(force = false): void {
    if (!force && this.editing()) { this.deferred = true; return; }
    this.deferred = false;
    const { list, count, undo, add } = this.ui;
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-cell]')?.dataset.cell;
    const top = list.scrollTop, left = list.scrollLeft;
    const { file, error } = this.st;
    const kinds = kindsOf(this.parts);
    count.textContent = kinds.size ? plural(kinds.size, 'kind') : '';
    undo.disabled = !this.history.length || !!error;
    add.disabled = !!error || !this.loaded;
    const out: HTMLElement[] = [];
    if (error) out.push(el('div', { className: 'pm-warn' }, icon('alert', 14, 2), el('span', { textContent: error })));
    if (!this.loaded) out.push(el('div', { className: 'hint', textContent: 'Loading …' }));
    else if (!this.names) out.push(el('div', { className: 'hint', textContent: 'The parts appear after the first successful build.' }));
    if (this.loaded && this.names && !error) {
      const table = el('div', { className: 'pp-table' });
      table.style.setProperty('--cols', String(Math.max(1, file.columns.length)));
      table.append(this.head());
      for (const [kind, parts] of kinds) {
        const t: PropTarget = { scope: 'kinds', name: kind };
        const isOpen = this.open.has(kind);
        table.append(this.row(t, parts, isOpen));
        if (isOpen) for (const p of parts) table.append(this.row({ scope: 'parts', name: p }, [p], false));
      }
      const lost = unmatched(file, this.names);
      if (lost.length) table.append(this.lostRows(lost));
      out.push(table);
    }
    list.replaceChildren(...out);
    list.scrollTop = top; list.scrollLeft = left;
    if (focus) list.querySelector<HTMLElement>(`[data-cell="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  private head(): HTMLElement {
    return el('div', { className: 'pp-row pp-head' }, el('span', { className: 'pp-name', textContent: 'Part' }), ...this.st.file.columns.map((c) => {
      const b = el('button', { className: 'pp-col', title: `${c.name}: rename, remove, values` }, el('span', { textContent: c.name }), icon('down', 11, 2));
      b.dataset.col = c.id;
      b.setAttribute('aria-haspopup', 'menu');
      b.addEventListener('click', () => this.columnMenu(c.id, b));
      return b;
    }));
  }

  private row(t: PropTarget, parts: string[], isOpen: boolean): HTMLElement {
    const { file } = this.st;
    const kind = t.scope === 'kinds';
    const key = keyOf(t);
    const label = el('button', { className: 'pp-label', title: kind ? `${t.name}: ${parts.join(', ')}` : t.name }, el('span', { textContent: t.name }), kind && parts.length > 1 ? el('span', { className: 'c3', textContent: String(parts.length) }) : null);
    label.setAttribute('aria-pressed', String(this.picked.has(key)));
    label.addEventListener('click', (e) => this.pick(t, e.ctrlKey || e.metaKey || e.shiftKey));
    const name = el('div', { className: 'pp-name' });
    if (kind) {
      const tw = el('button', { className: 'pp-tw', title: isOpen ? 'Hide the parts' : 'Show the parts' }, icon(isOpen ? 'down' : 'right', 12, 2));
      tw.setAttribute('aria-expanded', String(isOpen));
      tw.setAttribute('aria-label', `Parts of ${t.name}`);
      tw.addEventListener('click', () => { if (isOpen) this.open.delete(t.name); else this.open.add(t.name); this.render(true); });
      name.append(tw, label);
    } else {
      name.append(label);
      if (file.columns.some((c) => ownValue(file, t, c.id) !== undefined)) {
        const r = el('button', { className: 'ibtn s pp-reset', title: 'Reset: use the values of the kind again' }, icon('reset', 13, 1.9));
        r.setAttribute('aria-label', `Reset ${t.name}`);
        r.addEventListener('click', () => void this.change((f) => f.columns.reduce((x, c) => setValue(x, [t], c.id, undefined), f)));
        name.append(r);
      }
    }
    const row = el('div', { className: `pp-row${kind ? '' : ' pp-part'}${this.picked.has(key) ? ' sel' : ''}` }, name, ...file.columns.map((c) => this.cell(t, parts, c.id, c.name)));
    row.dataset.row = key;
    return row;
  }

  private cell(t: PropTarget, parts: string[], col: string, colName: string): HTMLElement {
    const { file } = this.st;
    const values = [...new Set(parts.map((p) => resolve(file, p, col).value))];
    const varies = values.length > 1;
    const mine = ownValue(file, t, col);
    const part = t.scope === 'parts';
    const s = el('select', { className: 'pp-select' });
    const opt = (value: string, text: string, disabled = false) => s.append(Object.assign(new Option(text, value), { disabled }));
    if (varies) opt(VARIES, 'Varies', true);
    if (part && mine !== undefined) {
      const k = ownValue(file, { scope: 'kinds', name: kindOf(t.name) }, col);
      opt(FOLLOW, `Same as kind (${k ?? 'Not set'})`);
    }
    opt(NOT_SET, 'Not set');
    for (const v of columnValues(file, col)) opt(VALUE + v.name, v.name);
    opt(ADD, 'Add value …');
    const shown = varies ? VARIES : values[0] == null ? NOT_SET : VALUE + values[0];
    s.value = shown;
    s.dataset.cell = `${keyOf(t)}|${col}`;
    s.classList.toggle('off', varies || values[0] == null || (part && mine === undefined));
    s.classList.toggle('own', part && mine !== undefined);
    s.setAttribute('aria-label', `${colName} of ${t.name}`);
    s.title = varies ? 'Its parts have different values. Expand the row to see them.' : part ? (mine === undefined ? 'From its kind' : 'Set for this part only') : '';
    s.addEventListener('change', () => void (async () => {
      const v = s.value;
      if (v === VARIES) return;
      let value: string | null | undefined;
      if (v === ADD) {
        const name = await this.askValue(col);
        if (!name) { this.render(true); return; }
        value = name;
      } else value = v === FOLLOW ? undefined : v === NOT_SET ? null : v.slice(VALUE.length);
      // Several rows selected, and this is one of them: all of them get the value
      const targets = this.picked.has(keyOf(t)) ? [...this.picked.values()] : [t];
      await this.change((f) => setValue(f, targets, col, value));
    })());
    return s;
  }

  private pick(t: PropTarget, add: boolean): void {
    const key = keyOf(t);
    if (add) { if (this.picked.has(key)) this.picked.delete(key); else this.picked.set(key, t); }
    else { this.picked.clear(); this.picked.set(key, t); }
    const names = new Set<string>();
    for (const x of this.picked.values()) for (const p of this.parts) if (x.scope === 'parts' ? p === x.name : kindOf(p) === x.name) names.add(p);
    this.deps.select([...names]);
    this.render(true);
  }

  // ---- Not in this model ----------------------------------------------------------------------------------------

  private lostRows(lost: PropTarget[]): HTMLElement {
    const box = el('div', { className: 'pp-lost' }, el('div', { className: 'pg static', textContent: 'Not in this model' }),
      el('div', { className: 'pm-note', textContent: 'Renamed or removed in the code. The values are kept. Move them if the part only has a new name.' }));
    for (const t of lost) {
      const move = el('button', { className: 'btn sm' }, 'Move to …');
      move.addEventListener('click', () => this.moveMenu(t, move));
      const del = el('button', { className: 'ibtn s', title: 'Remove these values' }, icon('trash', 14, 1.9));
      del.setAttribute('aria-label', `Remove ${t.name}`);
      del.addEventListener('click', () => void this.change((f) => removeEntry(f, t.scope, t.name)));
      const set = this.st.file[t.scope][t.name] ?? {};
      const row = el('div', { className: 'pp-lrow' }, el('div', { className: 'pp-lt' }, el('span', { textContent: `${t.name}${t.scope === 'parts' ? ' (one part)' : ''}` }),
        el('span', { className: 'c3 small', textContent: [...Object.values(set).map((v) => v ?? 'Not set'), ...(pickedColor(this.st.file, t) ? ['Part color'] : [])].join(', ') })), move, del);
      row.dataset.lost = keyOf(t);
      box.append(row);
    }
    return box;
  }

  private moveMenu(t: PropTarget, anchor: HTMLElement): void {
    const to = t.scope === 'kinds' ? [...kindsOf(this.parts).keys()] : [...this.parts].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    this.ui.menu.replaceChildren(el('div', { className: 'mh', textContent: `Move “${t.name}” to` }),
      ...to.map((name) => menuItem(name, { sub: Object.hasOwn(this.st.file[t.scope], name) ? 'has values' : '', onClick: () => void this.moveTo(t, name) })));
    menus.toggle(this.ui.menu, anchor, 'right');
  }

  private async moveTo(t: PropTarget, name: string): Promise<void> {
    let replace = false;
    const cols = moveConflicts(this.st.file, t.scope, t.name, name);
    if (cols.length) {
      const which = cols.map((c) => this.st.file.columns.find((x) => x.id === c)?.name ?? c).join(', ');
      const a = await ask({ title: 'Move values', message: `“${name}” already has other values.`, detail: `Different: ${which}.`, buttons: [`Keep those of ${name}`, `Use those of ${t.name}`, 'Cancel'] });
      if (a === 2) return;
      replace = a === 1;
    }
    await this.change((f) => moveEntry(f, t.scope, t.name, name, replace));
  }

  /** For the tests. */
  state() {
    return {
      error: this.st.error ?? null, file: this.st.file, undo: this.history.length, text: this.ui.list.textContent ?? '',
      rows: [...this.ui.list.querySelectorAll<HTMLElement>('[data-row]')].map((r) => r.dataset.row),
      lost: [...this.ui.list.querySelectorAll<HTMLElement>('[data-lost]')].map((r) => r.dataset.lost),
    };
  }
}

interface ColorUi { btn: HTMLButtonElement; menu: HTMLElement; card: HTMLElement }
interface ColorDeps {
  panel: PropertiesPanel;
  /** Part name → color from the code. */
  codeColors(): Map<string, string>;
  /** Parts without an entry, and null: the colors from the code. */
  apply(colors: Map<string, string> | null): void;
  load(): string | null;
  store(col: string): void;
  /** The viewer shows something else (an older version, a file, an analysis): no legend. */
  covered(): boolean;
}

/** "Color by" in the toolbar and its legend: colors the parts by a property. A view only, nothing is built. */
export class ColorBy {
  private col: string | null = null;
  /** The legend of "Part colors" is open. Only after choosing it: it lists every kind of part. */
  private own = false;
  private applied = '';

  constructor(private ui: ColorUi, private deps: ColorDeps) {
    ui.btn.addEventListener('click', () => { this.fillMenu(); menus.toggle(ui.menu, ui.btn, 'left'); });
  }

  /** Another model: its own choice. */
  reset(): void { this.col = this.deps.load(); this.own = false; }

  /** null: the part colors, with their legend unless it was just closed. */
  choose(col: string | null, legend = true): void {
    this.col = col;
    this.own = !col && legend;
    this.deps.store(col ?? '');
    this.update();
  }

  get shown(): string | null { return this.col && this.deps.panel.file.columns.some((c) => c.id === this.col) ? this.col : null; }

  update(): void {
    const { panel } = this.deps;
    const col = this.shown;
    const free = !this.deps.covered();
    const on = free && (!!col || this.own);
    const all = !free ? null : col ? partColors(panel.file, panel.parts, col) : pickedColors(panel.file, panel.parts);
    const colors = all?.size ? all : null;
    const key = colors ? JSON.stringify([...colors]) : '';
    if (key !== this.applied) { this.applied = key; this.deps.apply(colors); }
    this.ui.btn.setAttribute('aria-pressed', String(!!col));
    // A color is being picked: rebuilding the legend would close the picker
    if (!on || !this.ui.card.contains(document.activeElement) || (document.activeElement as HTMLElement).tagName !== 'INPUT') this.legend(on, col);
  }

  private fillMenu(): void {
    const item = (label: string, col: string | null) => {
      const b = el('button', { className: 'mi' }, el('span', { className: 'chk' }, icon('check', 15, 2.2)), el('span', { textContent: label }));
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(this.shown === col));
      b.dataset.colorby = col ?? '';
      b.addEventListener('click', () => this.choose(col));
      return b;
    };
    this.ui.menu.replaceChildren(el('div', { className: 'mh', textContent: 'COLOR BY' }), item('Part colors', null), ...this.deps.panel.file.columns.map((c) => item(c.name, c.id)));
  }

  private legend(on: boolean, col: string | null): void {
    const { card } = this.ui;
    card.hidden = !on;
    if (!on) return;
    const close = el('button', { className: 'ibtn s', title: col ? 'Back to the part colors' : 'Close' }, icon('x', 14, 2));
    close.setAttribute('aria-label', close.title);
    close.addEventListener('click', () => this.choose(null, false));
    const title = col ? this.deps.panel.file.columns.find((c) => c.id === col)?.name ?? '' : 'Part colors';
    const top = card.dataset.col === (col ?? '') ? card.querySelector('.cl-rows')?.scrollTop ?? 0 : 0;
    const rows = el('div', { className: 'cl-rows' }, ...(col ? this.valueRows(col) : this.partRows()));
    card.dataset.col = col ?? '';
    card.replaceChildren(el('div', { className: 'mc-hd' }, el('b', { textContent: title }), el('span', { className: 'grow' }), close), rows);
    rows.scrollTop = top;
  }

  /** The color from the code for each kind of part, or the one picked here. */
  private partRows(): HTMLElement[] {
    const { panel } = this.deps;
    return colorRows(panel.file, this.deps.codeColors()).map(({ target, count, color, code }) => {
      const set = (to: string) => void panel.change((f) => setPickedColor(f, target, to, code));
      const c = el('input', { type: 'color', value: color, title: 'Change the color' });
      c.setAttribute('aria-label', `Color of ${target.name}`);
      c.addEventListener('change', () => { c.blur(); set(c.value); });
      const row = el('div', { className: 'cl-row' }, el('label', { className: 'cl-lb' }, c, el('span', { className: 'cl-n', textContent: target.name, title: target.name })));
      if (color !== code) {
        const r = el('button', { className: 'ibtn s', title: 'Reset: the color from the code' }, icon('reset', 13, 1.9));
        r.setAttribute('aria-label', `Reset the color of ${target.name}`);
        r.addEventListener('click', () => set(code));
        row.append(r);
      }
      row.append(el('span', { className: 'c3', textContent: String(count) }));
      row.dataset.color = keyOf(target);
      return row;
    });
  }

  private valueRows(col: string): HTMLElement[] {
    const { panel } = this.deps;
    const count = new Map<string | null, number>();
    for (const p of panel.parts) { const v = resolve(panel.file, p, col).value; count.set(v, (count.get(v) ?? 0) + 1); }
    const rows = columnValues(panel.file, col).filter((v) => count.has(v.name)).map((v) => {
      const c = el('input', { type: 'color', value: v.color, title: 'Change the color' });
      c.setAttribute('aria-label', `Color of ${v.name}`);
      c.addEventListener('change', () => { c.blur(); void panel.change((f) => setValueColor(f, col, v.name, c.value)); });
      return el('label', { className: 'cl-row' }, c, el('span', { className: 'cl-n', textContent: v.name }), el('span', { className: 'c3', textContent: String(count.get(v.name)) }));
    });
    const none = count.get(null);
    if (none) {
      const sw = el('span', { className: 'cl-sw' });
      sw.style.background = NOT_SET_COLOR;
      rows.push(el('label', { className: 'cl-row' }, sw, el('span', { className: 'cl-n c2', textContent: 'Not set' }), el('span', { className: 'c3', textContent: String(none) })));
    }
    return rows;
  }

  state() { return { col: this.shown, hidden: this.ui.card.hidden, text: this.ui.card.textContent ?? '' }; }
}
