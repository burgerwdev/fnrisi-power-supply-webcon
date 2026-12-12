// Sequence tab UI: edit rows (V,A,delayMs), choose mode/range/loops, run with
// pre-confirm, pause/step-less stop; device problem handled per settings strategy.
import type { DeviceController } from '../../device/controller';
import { t } from '../../i18n';
import type { AppSettings } from '../../storage/settings';
import { SequenceRunner, type SeqRow, type SequenceResult } from '../../sequence/executor';
import { uiGate } from '../../app/activity';
import {
  checkCurrent,
  checkDelayMs,
  checkVoltage,
  joinChecks,
  type Check,
  type LimitCtx,
} from '../../scripting/validators';
import { h, on } from '../../ui/dom';
import { confirmDialog } from '../../ui/confirm';

type EditorRow = SeqRow & { line: number };

const EXAMPLE = `${t('seq.example')}\n1.0, 0.05, 2000\n2.0, 0.05, 2000\n3.0, 0.05, 2000\n1.0, 0.05, 1000`;

export function initSequenceTab(root: HTMLElement, device: DeviceController, getSettings: () => AppSettings): void {
  root.textContent = '';
  root.append(h('h2', {}, t('page.sequence')));
  const ta = h('textarea', {
    'aria-label': t('page.sequence'),
    spellcheck: 'false',
    wrap: 'off',
    style: 'display:block;width:100%;height:200px;resize:vertical;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;line-height:18px;background:var(--input-bg);color:var(--text);border:1px solid var(--input-border);border-radius:4px;padding:8px',
  }) as HTMLTextAreaElement;
  ta.value = EXAMPLE;
  const activeBar = h('div', { class: 'seq-activebar', 'aria-hidden': 'true', style: 'transition:none' });
  const taWrap = h('div', { class: 'seq-editor' }, ta, activeBar);
  let activeLine = -1;

  function placeBar(scrollToLine = false): void {
    if (activeLine < 0 || !ta.clientHeight) {
      activeBar.style.display = 'none';
      return;
    }
    const css = getComputedStyle(ta);
    const rowHeight = parseFloat(css.lineHeight);
    const top = parseFloat(css.paddingTop);
    const bottom = ta.clientHeight - parseFloat(css.paddingBottom);
    const rowTop = activeLine * rowHeight + top;

    if (scrollToLine) {
      if (rowTop - ta.scrollTop < top) ta.scrollTop = rowTop - top;
      else if (rowTop + rowHeight - ta.scrollTop > bottom) ta.scrollTop = rowTop + rowHeight - bottom;
    }

    const y = rowTop - ta.scrollTop;
    const visibleTop = Math.max(y, top);
    const visibleBottom = Math.min(y + rowHeight, bottom);
    activeBar.style.display = visibleBottom > visibleTop ? 'block' : 'none';
    activeBar.style.top = `${ta.clientTop + visibleTop}px`;
    activeBar.style.height = `${visibleBottom - visibleTop}px`;
    activeBar.style.left = `${ta.clientLeft + parseFloat(css.paddingLeft)}px`;
    activeBar.style.right = `${taWrap.clientWidth - ta.clientWidth - ta.clientLeft + parseFloat(css.paddingRight)}px`;
  }

  on(ta, 'scroll', () => placeBar());
  new ResizeObserver(() => placeBar()).observe(ta);
  const modeSel = h('select', { id: 'sq-mode' },
    h('option', { value: 'manual' }, t('seq.modeManual')),
    h('option', { value: 'auto', selected: true }, t('seq.modeAuto')));
  const startIn = h('input', { id: 'sq-start', type: 'number', min: '1', value: '1', style: 'width:70px', title: t('seq.startRow') }) as HTMLInputElement;
  const stopIn = h('input', { id: 'sq-end', type: 'number', min: '1', value: '1', style: 'width:70px', title: t('seq.stopRow') }) as HTMLInputElement;
  const loopsIn = h('input', { id: 'sq-loops', type: 'number', min: '0', required: true, value: '1', style: 'width:70px', title: t('seq.loopsTitle') }) as HTMLInputElement;
  const status = h('div', { class: 'notice', id: 'sq-status', role: 'status' }, t('seq.idle'));
  const run = h('button', { class: 'primary', id: 'sq-run' }, t('seq.run'));
  const stop = h('button', { id: 'sq-stop', disabled: true }, t('seq.stop'));
  const pause = h('button', { id: 'sq-pause', disabled: true }, t('seq.pause'));

  function parseRows(ctx: LimitCtx): { rows: EditorRow[]; errors: Check[] } {
    const rows: EditorRow[] = [];
    const errors: Check[] = [];
    const rawLines = ta.value.split(/\r?\n/);
    rawLines.forEach((raw, idx) => {
      const lineNo = idx + 1;
      const ln = raw.replace(/#.*$/, '').trim();
      if (!ln) return;
      const parts = ln.split(',').map((x) => x.trim());
      if (parts.length !== 3 || parts.some((part) => !part)) {
        errors.push({ level: 'error', msg: t('seq.rowFormat').replace('{n}', String(lineNo)).replace('{raw}', raw.trim()) });
        return;
      }
      const v = Number(parts[0]);
      const a = Number(parts[1]);
      const d = Number(parts[2]);
      if (![v, a, d].every(Number.isFinite)) {
        errors.push({ level: 'error', msg: t('seq.rowNonNumber').replace('{n}', String(lineNo)).replace('{raw}', raw.trim()) });
        return;
      }
      const cs = [
        ...checkVoltage(v, ctx).map((c) => ({ ...c, msg: `${t('log.linePrefix').replace('{n}', String(lineNo))}: ${c.msg}` })),
        ...checkCurrent(a, ctx).map((c) => ({ ...c, msg: `${t('log.linePrefix').replace('{n}', String(lineNo))}: ${c.msg}` })),
        ...checkDelayMs(d).map((c) => ({ ...c, msg: `${t('log.linePrefix').replace('{n}', String(lineNo))}: ${c.msg}` })),
      ];
      const hardErr = cs.find((c) => c.level === 'error');
      if (hardErr) {
        errors.push(...cs.filter((c) => c.level === 'error'));
        return;
      }
      rows.push({ voltage: v, current: a, delayMs: d, line: idx });
      // collect (non-fatal) warnings
      errors.push(...cs.filter((c) => c.level === 'warn'));
    });
    return { rows, errors };
  }

  function friendlyBlock(title: string, checks: Check[]): void {
    void confirmDialog({ title, body: joinChecks(checks), okText: t('seq.know'), danger: true });
  }
  let runner: SequenceRunner | null = null;
  let followEnd = true;

  function refreshRowCount(): void {
    if (!followEnd) return;
    const { rows } = parseRows({ connected: false });
    stopIn.value = String(Math.max(1, rows.length));
  }

  on(ta, 'input', refreshRowCount);
  on(stopIn, 'input', () => { followEnd = stopIn.value === ''; });
  on(modeSel, 'change', () => { loopsIn.disabled = modeSel.value === 'manual'; });

  function setEditing(allowed: boolean): void {
    ta.readOnly = !allowed;
    modeSel.disabled = startIn.disabled = stopIn.disabled = run.disabled = !allowed;
    loopsIn.disabled = !allowed || modeSel.value === 'manual';
  }

  on(run, 'click', async () => {
    if (run.disabled) return;
    if (!startIn.reportValidity() || !stopIn.reportValidity() || !loopsIn.reportValidity()) return;
    const tok = uiGate.beginAuto(t('task.seq'), () => runner?.requestStop());
    if (tok === null) {
      friendlyBlock(t('seq.busy.title'), [{ level: 'error', msg: t('seq.busy.body').replace('{label}', uiGate.current().label ?? '') }]);
      return;
    }
    setEditing(false);

    try {
      if (!device.isOpen()) {
        friendlyBlock(t('seq.noconn.title'), [{ level: 'error', msg: t('seq.noconn.body') }]);
        return;
      }
      const { maxVoltage, maxCurrent } = device.getState().limits;
      const { rows, errors } = parseRows({ connected: true, maxVoltage, maxCurrent });
      const hardErr = errors.filter((c) => c.level === 'error');
      if (hardErr.length) {
        friendlyBlock(t('seq.invalid.title'), hardErr);
        return;
      }
      if (!rows.length) {
        await confirmDialog({ title: t('seq.empty.title'), body: t('seq.empty.body'), okText: t('seq.ok') });
        return;
      }
      const startIndex = Number(startIn.value) || 1;
      const stopIndex = Number(stopIn.value) || rows.length;
      if (stopIndex < startIndex || stopIndex > rows.length) {
        friendlyBlock(t('seq.range.title'), [{ level: 'error', msg: t('seq.range.body') }]);
        return;
      }
      const rowCount = stopIndex - startIndex + 1;
      const loops = Number(loopsIn.value);
      const mode = modeSel.value === 'manual' ? 'manual' : 'auto';
      const preview = rows.slice(startIndex - 1, stopIndex).map((r) => `${r.voltage.toFixed(1)}V/${r.current.toFixed(3)}A`).join(' → ');
      const warnings = errors.filter((c) => c.level === 'warn');
      const ok = await confirmDialog({
        title: `${t('seq.run.title')}(${rowCount} ${t('seq.rowUnit')}${mode === 'auto' ? ` × ${loops || '∞'} ${t('seq.loopUnit')}` : ''})`,
        body: t('seq.run.body'),
        detail: (warnings.length ? joinChecks(warnings) + '\n\n' : '') + preview,
        okText: t('seq.startRun'),
        danger: true,
      });
      if (!ok || uiGate.isStopRequested()) return;

      let reason: SequenceResult = 'stopped';
      let outputClosed = false;
      try {
        await device.setOutput(true);
        if (!uiGate.isStopRequested()) {
          runner = new SequenceRunner(rows, { mode, startIndex, stopIndex, loops }, {
            apply: async (row) => {
              await device.setVoltage(row.voltage);
              await device.setCurrent(row.current);
            },
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            isDeviceOk: () => {
              const { connected, status: { protection } } = device.getState();
              return connected && (protection === 'OK' || protection === 'UNKNOWN');
            },
            getStrategy: () => getSettings().autoRunInterrupt,
            onProblem: (msg) => confirmDialog({
              title: t('seq.devissue.title'), body: msg, okText: t('seq.continue'),
              danger: true, detail: t('seq.devissue.detail'),
            }),
            onProgress: (p) => {
              const line = p.running ? rows[p.step - 1]?.line ?? -1 : -1;
              const lineChanged = activeLine !== line;
              activeLine = line;
              placeBar(lineChanged);
              pause.textContent = p.paused ? t('seq.resume') : t('seq.pause');
              if (!p.running) return;
              const state = p.paused ? t('seq.paused') : t('seq.running');
              status.textContent = p.step > 0
                ? `${state} · ${t('seq.loopUnit')} ${p.loop} · ${t('seq.rowUnit')} ${p.step - startIndex + 1}/${rowCount}`
                : state;
            },
          });
          stop.disabled = pause.disabled = false;
          reason = await runner.run();
        }
      } catch {
        reason = 'problem';
      } finally {
        runner = null;
        stop.disabled = pause.disabled = true;
        try {
          await device.setOutput(false);
          outputClosed = true;
        } catch {
          reason = 'problem';
        }
      }

      const why = reason === 'completed' ? t('seq.completeAll') : reason === 'problem' ? t('seq.problemInterrupt') : t('seq.stopped');
      status.textContent = `${t('seq.finish')}: ${why}${outputClosed ? ` (${t('seq.closed')})` : ''}`;
      if (reason === 'problem') {
        void confirmDialog({
          title: t('seq.interrupt.title'),
          body: outputClosed ? t('seq.interrupt.body') : t('seq.problemInterrupt'),
          okText: t('seq.know'), danger: true,
        });
      }
    } finally {
      setEditing(true);
      uiGate.endAuto(tok);
    }
  });

  on(stop, 'click', () => uiGate.requestStop());
  on(pause, 'click', () => runner?.togglePause());

  root.append(
    h('div', { class: 'notice' }, t('seq.notice')),
    h('div', { class: 'sc-fields' },
      h('div', { class: 'sc-field' }, h('label', { class: 'sc-lbl', for: modeSel.id }, t('seq.mode')), modeSel),
      h('div', { class: 'sc-field' }, h('label', { class: 'sc-lbl', for: startIn.id, title: t('seq.startRow') }, t('seq.startRow')), startIn),
      h('div', { class: 'sc-field' }, h('label', { class: 'sc-lbl', for: stopIn.id, title: t('seq.stopRow') }, t('seq.stopRow')), stopIn),
      h('div', { class: 'sc-field' }, h('label', { class: 'sc-lbl', for: loopsIn.id, title: t('seq.loopsTitle') }, t('seq.loops')), loopsIn),
    ),
    h('div', { class: 'row' }, run, pause, stop, status),
    taWrap,
    h('div', { class: 'notice' }, t('seq.tip')),
  );
  refreshRowCount();
}
