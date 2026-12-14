// Test of the Properties panel: values per kind of part in properties.json, exceptions for one part, reset, undo, several
// rows at once, columns and values, a build and a renamed part, "Move to", a broken file, a file changed elsewhere, and
// "Color by" with its legend. None of it starts a build. Run: node test/run-all.mjs properties (after npm run build).
// SMOKE_VISIBLE=offscreen SMOKE_SHOTS=1 puts pictures into test/shots/.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP, checker, cleanup, sleep, startApp } from './harness.mjs';

const t = checker();
const { check } = t;
let app;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'soma-props-'));
const PY = process.env.SOMA_PYTHON || path.join(process.env.LOCALAPPDATA ?? '', 'soma-dev', 'venv', 'Scripts', 'python.exe');

const model = (form, plate, sections) => `import cadquery as cq
from soma import add_part

for i in range(${sections}):
    for side, y in (("L", -20), ("R", 20)):
        add_part(f"${form}{i + 1}__${plate}_{side}", cq.Workplane("XY").box(20, 2, 20).translate((i * 25, y, 0)), color=(0.2, 0.4, 0.8))
add_part("lid__handle", cq.Workplane("XY").box(10, 10, 10).translate((0, 0, 30)), color=(0.8, 0.2, 0.2))
add_part("door__handle", cq.Workplane("XY").box(8, 8, 8).translate((0, 0, 45)), color=(0.5, 0.5, 0.5))
add_part("wheel1__L", cq.Workplane("XY").box(10, 4, 4).translate((0, -20, -20)))
`;

try {
  // ---- Rules without the app: the same names give the same kinds in the app and in soma
  const out = path.join(tmp, 'properties.mjs');
  await build({ entryPoints: [path.join(APP, 'src', 'shared', 'properties.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  const P = await import(pathToFileURL(out).href);
  const CASES = { drawer1__side_panel_L: 'side_panel', wheel1__L: 'wheel', wheel1__2: 'wheel', lid__handle: 'handle', 'Plate 2': 'Plate', rail_R_12: 'rail', bolt_3_L: 'bolt', M3: 'M3', bolt_M4: 'bolt_M4', L: 'L', 12: '12', constructor: 'constructor', Gehäuse2: 'Gehäuse', 'a__b__c_R': 'c', PANEL: 'PANEL' };
  const wrong = Object.entries(CASES).filter(([n, k]) => P.kindOf(n) !== k).map(([n]) => `${n} → ${P.kindOf(n)}`);
  check('Kind of a part from its name', !wrong.length, wrong.join(', '));
  const py = spawnSync(PY, ['-c', 'import json, sys; from soma.properties import kind_of; print(json.dumps([kind_of(n) for n in json.loads(sys.argv[1])]))', JSON.stringify(Object.keys(CASES))], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  check('soma derives the same kinds', py.stdout.trim() && JSON.stringify(JSON.parse(py.stdout)) === JSON.stringify(Object.values(CASES)), py.stdout + py.stderr);
  const F0 = P.emptyProperties();
  check('A name every object has ("constructor") has no value', P.resolve(F0, 'constructor', 'process').value === null && P.resolve(F0, '__proto__', 'toString').value === null);
  const ex = P.parseProperties(JSON.stringify({ version: 1, note: 'mine', columns: [{ id: 'p', name: 'P', hint: 1, values: [{ name: 'A', color: '#112233', x: 2 }] }], kinds: { k: { p: 'A' } } }));
  check('Unknown fields stay in the file', ex.file?.note === 'mine' && ex.file.columns[0].hint === 1 && ex.file.columns[0].values[0].x === 2 && P.setValue(ex.file, [{ scope: 'kinds', name: 'z' }], 'p', 'B').note === 'mine');
  const bad = ['[]', '{"version":2}', '{"columns":[{"id":"a"}]}', '{"columns":[],"kinds":{"x":{"gone":"A"}}}', '{"kinds":{"x":{"process":5}}}', '{"kinds":{"x":{"process":null}}}', '{"columns":[{"id":"a","name":"A","values":[{"name":"x","color":"red"}]}]}'];
  check('Content that does not fit is an error, nothing is dropped', bad.every((x) => 'error' in P.parseProperties(x)), bad.filter((x) => !('error' in P.parseProperties(x))).join(' '));
  let f = P.setValue(P.setValue(F0, [{ scope: 'kinds', name: 'old' }], 'process', 'A'), [{ scope: 'kinds', name: 'new' }], 'process', 'B');
  f = P.setValue(f, [{ scope: 'kinds', name: 'old' }], 'finish', 'Raw');
  check('Move: conflict named, kept or replaced, the rest moves', P.moveConflicts(f, 'kinds', 'old', 'new').join() === 'process' && P.moveEntry(f, 'kinds', 'old', 'new', false).kinds.new.process === 'B'
    && P.moveEntry(f, 'kinds', 'old', 'new', true).kinds.new.process === 'A' && P.moveEntry(f, 'kinds', 'old', 'new', false).kinds.new.finish === 'Raw' && !P.moveEntry(f, 'kinds', 'old', 'new', false).kinds.old);

  const code = new Map([['a__handle', '#111111'], ['b__handle', '#222222'], ['f__wall_L', '#333333'], ['f__wall_R', '#333333']]);
  const rowsOf = (x) => P.colorRows(x, code).map((r) => `${r.target.scope}:${r.target.name}=${r.color}`).join();
  const g = P.setPickedColor(P.setPickedColor(F0, { scope: 'kinds', name: 'wall' }, '#abcdef', '#333333'), { scope: 'parts', name: 'b__handle' }, '#fedcba', '#222222');
  check('Part colors: a row per kind, per part where the code has different colors', rowsOf(F0) === 'parts:a__handle=#111111,parts:b__handle=#222222,kinds:wall=#333333' && rowsOf(g) === 'parts:a__handle=#111111,parts:b__handle=#fedcba,kinds:wall=#abcdef', `${rowsOf(F0)} ${rowsOf(g)}`);
  check('Part colors: back to the code leaves nothing in the file', !('colors' in P.setPickedColor(P.setPickedColor(g, { scope: 'kinds', name: 'wall' }, '#333333', '#333333'), { scope: 'parts', name: 'b__handle' }, '#222222', '#222222')));
  const one = P.setPickedColor(P.setPickedColor(F0, { scope: 'kinds', name: 'handle' }, '#abcdef', '#111111'), { scope: 'parts', name: 'a__handle' }, '#111111', '#111111');
  check('Part colors: reset of one part holds against the color of its kind', P.pickedColors(one, ['a__handle', 'b__handle']).get('a__handle') === '#111111' && P.pickedColors(one, ['b__handle']).get('b__handle') === '#abcdef');
  check('Part colors: renamed kind is found, moved and removed', P.unmatched(g, ['x__panel', 'b__handle']).map((x) => x.name).join() === 'wall' && P.moveEntry(g, 'kinds', 'wall', 'panel', false).colors.kinds.panel === '#abcdef' && !P.removeEntry(g, 'kinds', 'wall').colors.kinds.wall);
  check('Part colors: content that does not fit is an error', ['{"colors":[]}', '{"colors":{"kinds":{"x":"red"}}}', '{"colors":{"parts":5}}'].every((x) => 'error' in P.parseProperties(x)));

  // ---- The panel
  app = await startApp({ name: 'properties' });
  const { ev, waitFor, page } = app;
  const shot = async (name) => {
    if (!process.env.SMOKE_SHOTS) return;
    fs.mkdirSync(path.join(APP, 'test', 'shots'), { recursive: true });
    await sleep(900);
    await app.screenshot(path.join(APP, 'test', 'shots', `${name}.png`)).catch((e) => console.log('Screenshot:', e.message));
  };
  await waitFor('project and build', () => !!window.__t && !!window.__t.project() && window.__t.status().state === 'ok');
  const dir = (await ev(() => window.__t.project())).dir;
  const file = path.join(dir, 'properties.json');
  const disk = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const ps = () => ev(() => window.__t.properties());
  const builds = () => ev(() => window.__t.buildStarts());
  const writeModel = async (text, has) => {
    fs.writeFileSync(path.join(dir, 'model.py'), text);
    await waitFor(`model with ${has}`, (n) => window.__t.status().state === 'ok' && window.__t.parts().some((p) => p.name === n), 60000, has);
    await sleep(500);
  };
  const saved = async (what, fn) => {
    for (const t0 = Date.now(); Date.now() - t0 < 8000; await sleep(100)) if (fn(disk())) { await sleep(150); return true; }
    console.log(`not saved: ${what}`, JSON.stringify(disk()));
    return false;
  };
  const choose = (row, col, value) => ev(([r, c, v]) => {
    const s = document.querySelector(`[data-cell="${r}|${c}"]`);
    s.value = v; s.dispatchEvent(new Event('change'));
  }, [row, col, value]);
  const cell = (row, col) => ev(([r, c]) => { const s = document.querySelector(`[data-cell="${r}|${c}"]`); return s ? { text: s.selectedOptions[0]?.textContent, own: s.classList.contains('own'), off: s.classList.contains('off'), options: [...s.options].map((o) => o.textContent) } : null; }, [row, col]);
  /** Types into the window that asks for a name. */
  const answer = async (text) => {
    await waitFor('window for a name', () => !!document.querySelector('.ask-input'), 5000);
    await ev((x) => { document.querySelector('.ask-input').value = x; document.querySelector('.ask-dlg .btn.primary').click(); }, text);
  };
  const button = async (label) => {
    await waitFor(`button ${label}`, (l) => [...document.querySelectorAll('.ask-dlg button')].some((b) => b.textContent === l), 5000, label);
    await ev((l) => [...document.querySelectorAll('.ask-dlg button')].find((b) => b.textContent === l).click(), label);
  };
  const menu = async (sel, text) => {
    await ev((s) => document.querySelector(s).click(), sel);
    await ev((x) => [...document.querySelectorAll('.menu:not([hidden]) .mi')].find((b) => b.textContent.startsWith(x)).click(), text);
  };
  const click = (sel) => ev((s) => document.querySelector(s).click(), sel);
  const label = (row, add = false) => ev(([r, a]) => document.querySelector(`[data-row="${r}"] .pp-label`).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: a })), [row, add]);
  const color = (name) => ev((n) => window.__t.parts().find((p) => p.name === n)?.color, name);

  await writeModel(model('drawer', 'side_panel', 2), 'drawer2__side_panel_R');
  const b0 = await builds();
  await click('#rail [data-panel="properties"]');
  await waitFor('rows', () => window.__t.properties().rows.length === 3, 10000);
  let s = await ps();
  check('One row per kind, no file yet, no dot', s.rows.join() === 'kinds:handle,kinds:side_panel,kinds:wheel' && !fs.existsSync(file) && await ev(() => document.getElementById('nd-properties').hidden), s.rows.join());
  check('Columns Material, MFG Process, Finish, everything "Not set"', s.file.columns.map((c) => c.name).join() === 'Material,MFG Process,Finish' && (await cell('kinds:side_panel', 'process')).text === 'Not set');
  await choose('kinds:side_panel', 'process', 'add');
  await answer('3D printed');
  check('New value for a kind: in properties.json with a color', await saved('3D printed', (d) => d?.kinds?.side_panel?.process === '3D printed' && /^#[0-9a-f]{6}$/.test(d.columns[1].values[0].color)));
  await choose('kinds:handle', 'process', 'v:3D printed');
  await saved('handle', (d) => d?.kinds?.handle?.process === '3D printed');

  await click('[data-row="kinds:handle"] .pp-tw');
  check('Expanded: the parts, with the value of the kind in gray', (await cell('parts:door__handle', 'process'))?.text === '3D printed' && (await cell('parts:door__handle', 'process')).off);
  await choose('parts:door__handle', 'process', 'none');
  check('Exception "Not set" for one part: null in the file, the kind shows "Varies"', await saved('null', (d) => d?.parts?.door__handle?.process === null) && (await cell('kinds:handle', 'process')).text === 'Varies' && (await cell('parts:door__handle', 'process')).own);
  check('An exception offers the value of its kind', (await cell('parts:door__handle', 'process')).options.includes('Same as kind (3D printed)'));
  await click('[data-row="parts:door__handle"] .pp-reset');
  check('Reset: the exception is gone', await saved('reset', (d) => !d.parts.door__handle) && (await cell('kinds:handle', 'process')).text === '3D printed');
  await click('#btn-properties-undo');
  check('Undo brings it back', await saved('undo', (d) => d.parts.door__handle?.process === null));

  await label('kinds:side_panel');
  check('Click on a kind selects its parts in 3D', (await ev(() => window.__t.picked())).length === 4);
  await label('kinds:wheel', true);
  await choose('kinds:wheel', 'material', 'add');
  await answer('Steel');
  check('Several rows selected: both get the value', await saved('Steel', (d) => d.kinds.wheel?.material === 'Steel' && d.kinds.side_panel?.material === 'Steel'));

  await click('#btn-properties-add');
  await answer('Material');
  check('A property of the same name is refused', /already/.test(await ev(() => document.querySelector('.ask-why')?.textContent ?? '')));
  await answer('Supplier');
  check('New property', await saved('Supplier', (d) => d.columns.at(-1).name === 'Supplier' && d.columns.at(-1).id === 'supplier'));
  await menu('.pp-col[data-col="supplier"]', 'Rename property');
  await answer('Vendor');
  check('Renamed property keeps its id', await saved('Vendor', (d) => d.columns.at(-1).name === 'Vendor' && d.columns.at(-1).id === 'supplier'));
  await menu('.pp-col[data-col="supplier"]', 'Remove property');
  await button('Remove');
  check('Removed property', await saved('removed', (d) => d.columns.length === 3));
  await menu('.pp-col[data-col="material"]', 'Steel');
  await ev(() => [...document.querySelectorAll('.menu:not([hidden]) .mi')].find((b) => b.textContent.startsWith('Rename value')).click());
  await answer('A36');
  check('Renamed value: also where it is used', await saved('A36', (d) => d.kinds.wheel.material === 'A36' && d.kinds.side_panel.material === 'A36' && d.columns[0].values[0].name === 'A36'));
  await shot('properties-1-panel');

  // ---- Color by
  const before = await color('lid__handle');
  await menu('#btn-color', 'MFG Process');
  await sleep(300);
  const printed = disk().columns[1].values[0].color;
  let c = await ev(() => window.__t.colorBy());
  check('Color by MFG Process: parts in the color of the value, "Not set" gray, legend with counts', await color('lid__handle') === printed && await color('door__handle') === '#8a9099' && await color('drawer2__side_panel_L') === printed
    && !c.hidden && c.text.includes('3D printed5') && c.text.includes('Not set2'), JSON.stringify(c));
  await label('kinds:side_panel');
  await shot('properties-2-colors');
  await ev(() => { const i = document.querySelector('#color-legend input[type=color]'); i.value = '#123456'; i.dispatchEvent(new Event('change')); });
  check('Color changed in the legend', await saved('color', (d) => d.columns[1].values[0].color === '#123456') && await color('lid__handle') === '#123456');
  await click('#btn-section');
  await sleep(500);
  await shot('properties-3-section');
  await click('#btn-section');
  check('Up to here no build was started', await builds() === b0, `${await builds() - b0}`);

  // ---- Builds: longer and back, renamed module, renamed kind
  const text = fs.readFileSync(file, 'utf8');
  await writeModel(model('drawer', 'side_panel', 4), 'drawer4__side_panel_R');
  check('More parts: they have the values and the color of their kind at once', await color('drawer4__side_panel_R') === '#123456');
  await writeModel(model('body', 'side_panel', 2), 'body2__side_panel_R');
  check('Renamed module: the values stay, the file too', await color('body1__side_panel_L') === '#123456' && fs.readFileSync(file, 'utf8') === text && !(await ps()).lost.length);
  await writeModel(model('body', 'wall', 2), 'body1__wall_L');
  s = await ps();
  check('Renamed kind: values kept under "Not in this model", dot at the rail, file untouched', s.lost.join() === 'kinds:side_panel' && s.text.includes('Not in this model') && !await ev(() => document.getElementById('nd-properties').hidden) && fs.readFileSync(file, 'utf8') === text);
  const soma = spawnSync(PY, ['-m', 'soma', 'build', '--force'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } });
  check('soma build names both as a note and succeeds', soma.status === 0 && /Note: .*not in the model: side_panel/.test(soma.stdout) && /without properties: wall/.test(soma.stdout) && !/Warning/.test(soma.stdout), soma.stdout.slice(-400) + soma.stderr.slice(-200));
  await sleep(1500);
  await ev(() => document.querySelector('[data-lost="kinds:side_panel"] .btn').click());
  await ev(() => [...document.querySelectorAll('.menu:not([hidden]) .mi')].find((b) => b.textContent.startsWith('wall')).click());
  check('"Move to": the values are at the new name, dot gone', await saved('moved', (d) => d.kinds.wall?.material === 'A36' && !d.kinds.side_panel) && await ev(() => document.getElementById('nd-properties').hidden) && await color('body1__wall_L') === '#123456');

  // ---- The file changed elsewhere, broken, and gone
  const b1 = await builds();
  const d2 = disk();
  d2.kinds.wheel.finish = 'Painted';
  fs.writeFileSync(file, JSON.stringify(d2));
  await waitFor('change by the agent', () => window.__t.properties().file.kinds.wheel?.finish === 'Painted', 10000);
  check('A change by the agent shows up, undo does not take it back', (await cell('kinds:wheel', 'finish')).text === 'Painted' && (await ps()).undo === 0);
  await ev((r) => window.soma.properties.save({ version: 1, columns: [], kinds: {}, parts: {} }, r), 'some other state').then((r) => check('Writing from an old state is refused', r.ok === false && /changed elsewhere/.test(r.message)));
  check('… and leaves the file alone', disk().kinds.wheel.finish === 'Painted');
  const broken = '{ "kinds": { "wall": ';
  fs.writeFileSync(file, broken);
  await waitFor('broken file', () => !!window.__t.properties().error, 10000);
  s = await ps();
  check('Broken file: reported, nothing to edit, back to the part colors', /not valid JSON/.test(s.text) && !s.rows.length && !await ev(() => document.getElementById('nd-properties').hidden) && await color('lid__handle') !== '#123456');
  check('Broken file is not overwritten', await ev(() => window.soma.properties.save({ version: 1, columns: [], kinds: {}, parts: {} }, '').then((r) => !r.ok)) && fs.readFileSync(file, 'utf8') === broken);
  fs.writeFileSync(file, JSON.stringify(d2));
  await waitFor('file fixed', () => !window.__t.properties().error && window.__t.properties().rows.length > 0, 10000);
  await click('#color-legend button');
  check('Legend closed: the colors of the model again', await color('lid__handle') === before && (await ev(() => window.__t.colorBy())).hidden, `${await color('lid__handle')} ${before}`);
  // ---- Part colors: their legend, pick, reset, a build
  await menu('#btn-color', 'Part colors');
  c = await ev(() => window.__t.colorBy());
  const pickPart = (row, v) => ev(([r, x]) => { const i = document.querySelector(`[data-color="${r}"] input`); i.value = x; i.dispatchEvent(new Event('change')); }, [row, v]);
  check('Part colors chosen: legend with the colors from the code', !c.hidden && c.col === null && c.text.startsWith('Part colors') && await ev(() => document.querySelector('[data-color="parts:lid__handle"] input').value) === before, JSON.stringify(c));
  const wallCode = await color('body1__wall_L');
  await pickPart('kinds:wall', '#0a0b0c');
  check('Picked for a kind: in the file and on all its parts', await saved('wall color', (d) => d.colors?.kinds?.wall === '#0a0b0c') && await color('body1__wall_L') === '#0a0b0c' && await color('body2__wall_R') === '#0a0b0c');
  await pickPart('parts:door__handle', '#aa00bb');
  check('Kinds with different colors in the code: only the part that was meant', await saved('door color', (d) => d.colors.parts.door__handle === '#aa00bb') && await color('door__handle') === '#aa00bb' && await color('lid__handle') === before);
  await shot('properties-4-partcolors');
  await menu('#btn-color', 'MFG Process');
  const asProcess = await color('body1__wall_L');
  await menu('#btn-color', 'Part colors');
  check('Color by a property and back: the picked colors are still there', asProcess !== '#0a0b0c' && await color('body1__wall_L') === '#0a0b0c');
  await click('#color-legend .mc-hd button');
  check('Legend closed: the picked colors stay', (await ev(() => window.__t.colorBy())).hidden && await color('body1__wall_L') === '#0a0b0c');
  check('Picking part colors started no build', await builds() === b1, `${await builds() - b1}`);
  const b2 = await builds();
  await writeModel(model('body', 'wall', 3), 'body3__wall_R');
  check('After a build: picked colors on new parts too', await color('body3__wall_R') === '#0a0b0c');
  await menu('#btn-color', 'Part colors');
  await click('[data-color="kinds:wall"] button');
  check('Reset: the color from the code, also after a build', await saved('reset color', (d) => !d.colors?.kinds?.wall) && await color('body1__wall_L') === wallCode && !await ev(() => document.querySelector('[data-color="kinds:wall"] button')), `${await color('body1__wall_L')} ${wallCode}`);
  await click('#btn-properties-undo');
  check('Undo works for part colors', await saved('undo color', (d) => d.colors?.kinds?.wall === '#0a0b0c') && await color('body1__wall_L') === '#0a0b0c');
  check('properties.json never started a build', await builds() - b2 === 1 && b2 === b1, `${await builds() - b1}`);

  const relevant = page.errors.filter((e) => !/favicon/i.test(e));
  check('No console errors in the renderer', relevant.length === 0, relevant.slice(0, 2).join(' | ').slice(0, 200));
} catch (e) {
  console.log('ABBRUCH:', e.message);
  if (app) console.log(app.log().slice(-1500));
  t.fail();
}
if (app) { await app.stop(); cleanup(app.ud); }
cleanup(tmp);
console.log(t.fails ? `\n${t.fails} check(s) failed` : '\nALL CHECKS PASSED');
process.exit(t.fails ? 1 : 0);
