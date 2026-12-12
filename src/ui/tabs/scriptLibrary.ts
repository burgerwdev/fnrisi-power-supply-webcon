import { t } from '../../i18n';
import { deleteScript, listScripts, saveScript, type ScriptMeta } from '../../storage/scriptdata';
import { confirmDialog } from '../confirm';
import { h, on } from '../dom';

const draftKey = 'dps150.script.draft';
type Draft = { id?: string; updatedAt?: number; name: string; code: string };

export function scriptLibrary(editor: HTMLTextAreaElement, resetOutput: () => void) {
  let scripts: ScriptMeta[] = [];
  let current: ScriptMeta | undefined;
  let busy = true;
  let running = false;
  const initial = editor.value;
  const name = h('input', { id: 'dsl-name', type: 'text', placeholder: t('script.name'), 'aria-label': t('script.name') });
  const status = h('span', { class: 'dsl-status', role: 'status' });
  const error = h('div', { class: 'dsl-error', role: 'alert' });
  const save = h('button', { id: 'dsl-save', title: 'Ctrl / ⌘ + S' }, t('script.save'));
  const copy = h('button', { id: 'dsl-copy' }, t('script.copy'));
  const versions = h('button', { id: 'dsl-versions', title: t('script.older') }, t('script.versions'));
  const remove = h('button', { class: 'danger', id: 'dsl-delete' }, t('script.delBtn'));
  const create = h('button', { id: 'dsl-new' }, '+ ' + t('script.new'));
  const search = h('input', { type: 'text', placeholder: t('script.search'), 'aria-label': t('script.search') });
  const list = h('div', { class: 'dsl-list' });
  const sidebar = h('aside', { class: 'dsl-library' },
    h('div', { class: 'row' }, h('h2', {}, t('script.saved')), create), search, list);
  const header = h('div', { class: 'row dsl-title' }, name, status, save, copy, versions, remove);
  const dirty = () => current
    ? current.code !== editor.value || current.name !== name.value.trim()
    : !!name.value.trim() || (!!editor.value && editor.value !== initial);

  function update() {
    const locked = busy || running;
    editor.readOnly = name.readOnly = locked;
    create.disabled = copy.disabled = locked;
    save.disabled = locked || (!!current && !dirty());
    remove.disabled = locked || !current;
    versions.disabled = locked || !current?.versions?.length;
    list.inert = locked;
    status.textContent = dirty() ? t('script.dirty') : current ? t('script.clean') : t('script.draft');
    status.classList.toggle('dirty', dirty());
  }

  function remember() {
    update();
    const draft: Draft = { id: current?.id, updatedAt: current?.updatedAt, name: name.value, code: editor.value };
    try {
      const value = JSON.stringify(draft);
      sessionStorage.setItem(draftKey, value);
      localStorage.setItem(draftKey, value);
    } catch {
      error.textContent = t('script.storageError');
    }
  }

  function render() {
    list.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const sc of scripts) {
      if (!sc.name.toLowerCase().includes(query)) continue;
      const entry = h('button', { class: 'dsl-entry', 'aria-current': String(sc.id === current?.id), title: sc.name },
        h('strong', {}, sc.name), h('small', {}, new Date(sc.updatedAt).toLocaleString()));
      on(entry, 'click', () => { if (current?.id !== sc.id) void open(sc.code, sc.name, sc); });
      list.append(entry);
    }
    if (!list.childElementCount) list.append(h('p', { class: 'notice' }, t(scripts.length ? 'script.noMatch' : 'script.empty')));
  }

  function load(code: string, title: string, script?: ScriptMeta) {
    current = script;
    editor.value = code;
    name.value = title;
    search.value = '';
    error.textContent = '';
    resetOutput();
    remember();
    render();
  }

  async function open(code: string, title = '', script?: ScriptMeta) {
    if (busy || running) return;
    if (dirty() && !await confirmDialog({ title: t('script.dirty'), body: t('script.replace'), okText: t('script.discard'), danger: true })) return;
    load(code, title, script);
    editor.focus();
  }

  async function persist(title: string, previous?: ScriptMeta) {
    if (busy || running) return;
    if (!title || (title !== previous?.name && scripts.some(sc => sc.name === title))) {
      error.textContent = title ? t('script.duplicate') : t('script.namePrompt');
      name.focus();
      return;
    }
    const history = previous?.versions ?? [];
    const meta: ScriptMeta = {
      id: previous?.id ?? 'sc' + Date.now() + '-' + Math.random().toString(36).slice(2), name: title, code: editor.value,
      updatedAt: Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
      versions: previous && previous.code !== editor.value
        ? [{ code: previous.code, updatedAt: previous.updatedAt }, ...history].slice(0, 20) : history,
    };
    busy = true;
    update();
    try {
      if (!await saveScript(meta, previous)) {
        error.textContent = t('script.conflict');
        return;
      }
      scripts = [meta, ...scripts.filter(sc => sc.id !== meta.id)];
      current = meta;
      name.value = title;
      search.value = '';
      error.textContent = '';
      remember();
      render();
      list.scrollTop = 0;
    } catch (e) {
      error.textContent = t('script.saveFail').replace('{e}', String(e));
    } finally {
      busy = false;
      update();
    }
  }

  function promptForName() {
    const input = h('input', { type: 'text', required: true, 'aria-label': t('script.name'), value: name.value });
    const form = h('form', {}, h('h3', {}, t('script.copy')), input,
      h('div', { class: 'row' }, h('button', { type: 'button' }, t('confirm.cancel')),
        h('button', { class: 'primary' }, t('script.save'))));
    const dialog = h('dialog', { class: 'dialog dsl-dialog' }, form);
    on(form.querySelector('button')!, 'click', () => dialog.close());
    on(input, 'input', () => input.setCustomValidity(''));
    on(form, 'submit', e => {
      e.preventDefault();
      const title = input.value.trim();
      if (!title || scripts.some(sc => sc.name === title)) {
        input.setCustomValidity(title ? t('script.duplicate') : t('script.namePrompt'));
        input.reportValidity();
        return;
      }
      dialog.close();
      void persist(title);
    });
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  }

  on(versions, 'click', () => {
    const target = current;
    const history = target?.versions;
    if (!target || !history?.length) return;
    const select = h('select', { 'aria-label': t('script.versions') },
      ...history.map((v, i) => h('option', {}, '#' + (history.length - i) + ' · ' + new Date(v.updatedAt).toLocaleString())));
    const preview = h('pre', {}, history[0].code);
    const cancel = h('button', {}, t('confirm.cancel'));
    const restore = h('button', { class: 'primary' }, t('script.restore'));
    const dialog = h('dialog', { class: 'dialog dsl-dialog' }, h('h3', {}, t('script.versions')), select, preview,
      h('p', {}, t('script.older')), h('div', { class: 'row' }, cancel, restore));
    on(select, 'change', () => { preview.textContent = history[select.selectedIndex].code; });
    on(cancel, 'click', () => dialog.close());
    on(restore, 'click', () => {
      dialog.close();
      void open(history[select.selectedIndex].code, target.name, target);
    });
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  });

  on(remove, 'click', async () => {
    const target = current;
    if (!target || !await confirmDialog({ title: t('script.del.title'), body: t('script.del.body').replace('{n}', target.name), okText: t('script.del.ok'), danger: true })) return;
    busy = true;
    update();
    try {
      if (!await deleteScript(target)) {
        error.textContent = t('script.conflict');
        return;
      }
      scripts = scripts.filter(sc => sc.id !== target.id);
      load(editor.value, name.value);
    } catch {
      error.textContent = t('script.storageError');
    } finally {
      busy = false;
      update();
    }
  });
  on(create, 'click', () => void open(''));
  on(search, 'input', render);
  on(name, 'keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) save.click();
  });
  on(save, 'click', () => void persist(name.value.trim(), current));
  on(copy, 'click', promptForName);
  for (const input of [editor, name]) {
    on(input, 'input', remember);
    on(input, 'keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save.click();
      }
    });
  }

  update();
  async function init() {
    try {
      try {
        scripts = await listScripts();
      } catch {
        error.textContent = t('script.storageError');
      }
      const raw = sessionStorage.getItem(draftKey) ?? localStorage.getItem(draftKey);
      const draft: Draft | null = raw && JSON.parse(raw);
      if (draft && typeof draft.name === 'string' && typeof draft.code === 'string') {
        current = scripts.find(sc => sc.id === draft.id && sc.updatedAt === draft.updatedAt);
        name.value = draft.name;
        editor.value = draft.code;
        if (draft.id && !current) error.textContent = t('script.conflict');
      }
    } catch {
      error.textContent = t('script.storageError');
    } finally {
      busy = false;
      render();
      update();
    }
  }
  return { sidebar, header, error, open, init, get current() { return current; },
    setRunning(value: boolean) { running = value; update(); } };
}
