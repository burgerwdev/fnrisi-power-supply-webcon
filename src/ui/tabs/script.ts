import { t } from '../../i18n';
import type { Dps150Api } from '../../api/facade';
import { DSL_HELP, DSL_SAMPLES, executeDsl, parseDsl, validateDsl } from '../../scripting/dsl';
import { joinChecks } from '../../scripting/validators';
import { uiGate } from '../../app/activity';
import { h, on } from '../../ui/dom';
import { confirmDialog } from '../../ui/confirm';
import { download } from '../../storage/export';
import { listOutputs, appendOutputs } from '../../storage/scriptdata';
import { scriptLibrary } from './scriptLibrary';

const DEFAULT_SCRIPT = t('script.default');

export function initScriptTab(root: HTMLElement, getApi: () => Dps150Api | null): void {
  root.textContent = '';
  const output = h('div', { class: 'log', role: 'log' });
  const dataOut = h('div', { class: 'log dsldata' });
  const exportData = h('button', { id: 'dsl-exportdata', disabled: true }, t('script.exportData'));
  const clearData = h('button', { id: 'dsl-cleardata' }, t('script.clearData'));
  const histBtn = h('button', { id: 'dsl-hist' }, t('script.history'));
  const ta = h('textarea', { class: 'dsl-code', spellcheck: 'false', 'aria-label': t('page.script') });
  ta.value = DEFAULT_SCRIPT;

  const runBtn = h('button', { class: 'primary', id: 'dsl-run' }, t('script.run'));
  const stopBtn = h('button', { id: 'dsl-stop', disabled: true }, t('script.stop'));
  const chkBtn = h('button', { id: 'dsl-check' }, t('script.check'));
  const expBtn = h('button', { id: 'dsl-export' }, t('script.export'));
  const impBtn = h('button', { id: 'dsl-import' }, t('script.import'));
  const sampleSel = h('select', { id: 'dsl-sample', title: t('script.loadSample') }, h('option', { value: '' }, t('script.sampleOption')));
  for (const s of DSL_SAMPLES) sampleSel.append(h('option', { value: s.name }, s.name));
  const helpBtn = h('button', { id: 'dsl-help', class: 'chip-like' }, t('script.helpBtn'));
  const helpWin = h('div', { class: 'dsl-help floating', hidden: '' },
    h('div', { class: 'dsl-help-head' },
      h('span', { class: 'dsl-help-title' }, t('script.helpTitle')),
      h('button', { id: 'dsl-help-close', class: 'danger', title: t('log.close') }, '×')),
    h('pre', { class: 'dsl-help-body' }, DSL_HELP));
  document.body.append(helpWin);
  let helpOn = false;
  const setHelp = (on: boolean): void => {
    helpOn = on;
    helpWin.classList.toggle('open', on);
    helpWin.hidden = !on;
  };
  on(helpBtn, 'click', () => setHelp(!helpOn));
  on(helpWin.querySelector('#dsl-help-close') as HTMLButtonElement, 'click', () => setHelp(false));
  const hd = helpWin.querySelector('.dsl-help-head') as HTMLElement;
  const hDrag = { on: false, dx: 0, dy: 0 };
  hd.addEventListener('pointerdown', (e: PointerEvent) => {
    if ((e.target as HTMLElement).tagName === 'BUTTON') return;
    e.preventDefault();
    hDrag.on = true;
    const r = helpWin.getBoundingClientRect();
    hDrag.dx = e.clientX - r.left;
    hDrag.dy = e.clientY - r.top;
    const mv = (ev: PointerEvent): void => {
      if (!hDrag.on) return;
      const l = Math.min(Math.max(4, ev.clientX - hDrag.dx), window.innerWidth - 160);
      const tp = Math.min(Math.max(4, ev.clientY - hDrag.dy), window.innerHeight - 60);
      helpWin.style.left = `${l}px`;
      helpWin.style.top = `${tp}px`;
    };
    const up = (): void => {
      hDrag.on = false;
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  });

  let dataLines: string[] = [];
  function clearOutput() {
    dataLines = [];
    dataOut.replaceChildren();
    exportData.disabled = true;
    clearData.disabled = true;
  }
  const library = scriptLibrary(ta, () => {
    clearOutput();
    output.replaceChildren();
  });
  const workspace = h('div', { class: 'dsl-work' }, library.header, library.error,
    h('div', { class: 'row' }, runBtn, stopBtn, chkBtn, h('span', { class: 'spacer' }), sampleSel, impBtn, expBtn, helpBtn),
    ta,
    h('div', { class: 'dsl-results' },
      h('section', {}, h('div', { class: 'row' }, h('h2', {}, t('script.log'))), output),
      h('section', {}, h('div', { class: 'row' }, h('h2', {}, t('script.dataOutput')), h('span', { class: 'spacer' }), exportData, clearData, histBtn), dataOut)));
  root.append(h('div', { class: 'dsl-layout' }, library.sidebar, workspace));
  clearOutput();
  function lock(locked: boolean) {
    library.setRunning(locked);
    impBtn.disabled = sampleSel.disabled = runBtn.disabled = histBtn.disabled = locked;
  }
  lock(true);
  void library.init().then(() => lock(false));

  function log(msg: string): void {
    const line = h('div', {}, `[${new Date().toLocaleTimeString()}] ${msg}`);
    output.append(line);
    output.scrollTop = output.scrollHeight;
  }
  function data(msg: string): void {
    if (!dataLines.length) dataOut.textContent = '';
    dataLines.push(msg);
    const line = h('div', {}, msg);
    dataOut.append(line);
    dataOut.scrollTop = dataOut.scrollHeight;
    clearData.disabled = exportData.disabled = false;
  }

  on(sampleSel, 'change', () => {
    const s = DSL_SAMPLES.find((x) => x.name === sampleSel.value);
    sampleSel.value = '';
    if (s) void library.open(s.code, s.name);
  });

  function checkSyntax() {
    const { lines, errors } = parseDsl(ta.value);
    if (!errors.length) return lines;
    log(t('script.syntaxErr').replace('{n}', String(errors.length)) + '\n' +
      errors.map(e => '  ' + e.line + ': ' + e.msg).join('\n'));
    const source = ta.value.split('\n');
    const index = Math.max(0, Math.min(source.length - 1, errors[0].line - 1));
    const offset = source.slice(0, index).reduce((n, line) => n + line.length + 1, 0);
    ta.focus();
    ta.setSelectionRange(offset, offset + source[index].length);
    return null;
  }

  on(chkBtn, 'click', () => {
    const lines = checkSyntax();
    if (lines) log(t('script.syntaxOk').replace('{n}', String(lines.length)));
  });

  let stopped = false;
  let activeTok: number | null = null;
  on(runBtn, 'click', async () => {
    if (activeTok !== null) return;
    const api = getApi();
    if (!api) {
      log(t('script.apiNotReady'));
      return;
    }
    const lines = checkSyntax();
    if (!lines) return;
    if (!lines.length) {
      log(t('script.emptyScript'));
      return;
    }
    // Pre-run value validation: an error shows a friendly prompt directly (no run confirm dialog)
    const st = api.state;
    const { errors: vErr, warnings } = validateDsl(lines, {
      connected: api.connected,
      maxVoltage: st.limits.maxVoltage,
      maxCurrent: st.limits.maxCurrent,
    });
    if (vErr.length) {
      const text = joinChecks(vErr);
      log(`${t('log.verifyPrefix')}:\n` + vErr.map((c) => '  ' + c.msg).join('\n'));
      await confirmDialog({ title: t('script.invalidInput'), body: text, okText: t('script.know'), danger: true });
      return;
    }
    const hasOutOn = (() => {
      const scan = (nodes: typeof lines): boolean =>
        nodes.some((l) => {
          const k = l.op.kind;
          if (k === 'out' && (l.op as { on: boolean }).on) return true;
          if (k === 'if') return scan((l.op as { then: typeof lines; else?: typeof lines }).then) || ((l.op as { else?: typeof lines }).else ? scan((l.op as { else: typeof lines }).else!) : false);
          if (k === 'for' || k === 'while') return scan((l.op as { body: typeof lines }).body);
          return false;
        });
      return scan(lines);
    })();
    const warnText = warnings.length ? t('script.run.warn') + '\n' + warnings.map((w) => `  ${w.msg}`).join('\n') : '';
    const ok = await confirmDialog({
      title: t('script.run.title'),
      body: t('script.run.body').replace('{n}', String(lines.length)) + (hasOutOn ? t('script.run.outOn') : '') + warnText,
      detail: lines.slice(0, 10).map((l) => `L${l.line} ${l.raw.trim()}`).join('\n') + (lines.length > 10 ? '\n…' : ''),
      okText: t('script.run.ok'),
      danger: hasOutOn,
    });
    if (!ok) return;
    const tok = uiGate.beginAuto(t('task.script'), () => { stopped = true; });
    if (tok === null) {
      log(t('script.otherTask').replace('{label}', uiGate.current().label ?? ''));
      return;
    }
    activeTok = tok;
    stopped = false;
    lock(true);
    stopBtn.disabled = false;
    const owner = library.current;

    const records: string[] = [];
    clearOutput();
    log(t('script.run.start').replace('{n}', String(lines.length)));
    try {
      const r = await executeDsl(lines, api, log, () => stopped, msg => {
        records.push(msg);
        data(msg);
      });
      log(r.ok ? t('script.run.done') : t('script.run.interrupted').replace('{e}', r.error ?? ''));
      if (owner && records.length) {
        const ts = Date.now();
        const runId = 'run' + ts + '-' + Math.random().toString(36).slice(2);
        try {
          await appendOutputs(records.map((text, i) => ({
            id: runId + ':' + i.toString().padStart(8, '0'), scriptId: owner.id, ts, kind: 'data', text,
          })));
          log(t('script.savedOutput').replace('{n}', String(records.length)));
        } catch (e) {
          log(t('script.saveFail').replace('{e}', String(e)));
        }
      }
    } catch (e) {
      log(t('script.run.interrupted').replace('{e}', String(e)));
    } finally {
      uiGate.endAuto(tok);
      activeTok = null;
      lock(false);
      stopBtn.disabled = true;
    }
  });

  on(stopBtn, 'click', () => {
    uiGate.requestStop();
    log(t('script.stopReq'));
  });

  on(expBtn, 'click', () => download(`dps150-script-${Date.now()}.txt`, ta.value, 'text/plain'));
  on(exportData, 'click', () => {
    if (!dataLines.length) return;
    const csv = '\ufeff' + dataLines.join('\r\n');
    download(`dps150-data-${Date.now()}.csv`, csv);
  });
  on(clearData, 'click', clearOutput);
  on(histBtn, 'click', async () => {
    const owner = library.current;
    if (!owner) return log(t('script.histNone'));
    try {
      const rows = (await listOutputs(owner.id)).filter(o => o.kind === 'data');
      if (!rows.length) return log(t('script.histNone'));
      download('dps150-script-' + owner.name + '-history.csv', '\ufeff' + rows.map(o => o.text).join('\r\n'));
      log(t('script.histExported').replace('{n}', String(rows.length)));
    } catch {
      log(t('script.storageError'));
    }
  });
  on(impBtn, 'click', () => {
    const input = h('input', { type: 'file', accept: '.txt,.dps', hidden: true }) as HTMLInputElement;
    input.onchange = async () => {
      const f = input.files?.[0];
      if (f) await library.open(await f.text(), f.name.replace(/\.(txt|dps)$/i, ''));
    };
    input.click();
  });
}
