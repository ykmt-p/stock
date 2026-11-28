import { LIMITS, charLength, toNameKey, type Item, type Me, type Status } from '../shared/types';
import { request, type ApiResult } from './api';

type View = 'home' | 'buy' | 'stock' | 'all';
type Phase = 'loading' | 'ready' | 'expired' | 'notMember' | 'loadFailed';

const VIEWS: View[] = ['home', 'buy', 'stock', 'all'];
const LABEL: Record<Status, string> = { buy: 'お買い物リスト', stock: 'ストックリスト' };
const ACTION: Record<Status, string> = { buy: '買った', stock: '使い切った' };
const UNDO_MS = 5000;

const state = {
  phase: 'loading' as Phase,
  me: null as Me | null,
  notMemberEmail: '',
  items: [] as Item[],
  view: 'home' as View,
  draft: { name: '', store: '' },
  addError: '',
  adding: false,
  deleting: false,
  pending: new Set<number>(),
  selected: new Set<number>(),
  howtoOpen: false,
  stale: false,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const viewFromHash = (): View => {
  const h = location.hash.slice(1) as View;
  return VIEWS.includes(h) ? h : 'home';
};

const sortItems = () => state.items.sort((a, b) => b.seq - a.seq);
const findItem = (id: number) => state.items.find((x) => x.id === id);
const putItem = (item: Item) => {
  state.items = [item, ...state.items.filter((x) => x.id !== item.id)];
  sortItems();
};

// ---- 通知 ----

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toastUndo: (() => void) | null = null;
let toastDeadline = 0;

const hideToast = () => {
  clearTimeout(toastTimer);
  toastUndo = null;
  $('#toast').classList.remove('show');
  $('#toastBtn').tabIndex = -1;
};

const showToast = (message: string, opts: { undo?: () => void; error?: boolean } = {}) => {
  clearTimeout(toastTimer);
  $('#toastMsg').textContent = message;
  $('#toast').classList.toggle('error', !!opts.error);
  const btn = $<HTMLButtonElement>('#toastBtn');
  btn.hidden = !opts.undo;
  btn.tabIndex = opts.undo ? 0 : -1;
  toastUndo = opts.undo ?? null;
  toastDeadline = Date.now() + UNDO_MS;
  $('#toast').classList.add('show');
  toastTimer = setTimeout(hideToast, UNDO_MS);
};

$('#toastBtn').addEventListener('click', () => {
  const undo = toastUndo;
  const inTime = Date.now() <= toastDeadline;
  hideToast();
  if (undo && inTime) undo();
});

// ---- 通信の結果の扱い ----

const UNKNOWN_MESSAGE = '結果を確認できませんでした。最新の状態を読み直しました';

const reload = async (): Promise<void> => {
  const r = await request<{ items: Item[] }>('GET', '/api/items');
  if (r.kind === 'ok') {
    state.items = r.data.items;
    sortItems();
    for (const id of state.selected) if (!findItem(id)) state.selected.delete(id);
    state.stale = false;
    if (state.phase === 'loading' || state.phase === 'loadFailed') state.phase = 'ready';
  } else if (r.kind === 'expired') {
    state.phase = 'expired';
  } else if (r.kind === 'error' && r.code === 'not_member') {
    state.phase = 'notMember';
    state.notMemberEmail = r.email ?? '';
  } else if (state.phase === 'loading' || state.phase === 'loadFailed') {
    state.phase = 'loadFailed';
  } else {
    state.stale = true;
  }
  render();
};

/** 失敗の応答を扱う。revert は「確実に保存されなかった」ときだけ呼ぶ */
const handleFailure = (r: Exclude<ApiResult<unknown>, { kind: 'ok' }>, revert: () => void) => {
  if (r.kind === 'expired') {
    revert();
    state.phase = 'expired';
    hideToast();
    render();
    return;
  }
  if (r.kind === 'unknown') {
    showToast(UNKNOWN_MESSAGE, { error: true });
    void reload();
    return;
  }
  if (r.code === 'not_member') {
    state.phase = 'notMember';
    state.notMemberEmail = r.email ?? '';
    hideToast();
    render();
    return;
  }
  revert();
  showToast(r.message, { error: true });
  if (r.code === 'not_found') {
    void reload();
    return;
  }
  render();
};

// ---- 操作 ----

const setStatus = async (id: number, to: Status, undoable: boolean) => {
  const item = findItem(id);
  if (!item || state.pending.has(id) || item.status === to) return;
  const from = item.status;
  item.status = to;
  state.pending.add(id);
  render();

  const r = await request<{ item: Item }>('PATCH', `/api/items/${id}`, { status: to });
  state.pending.delete(id);
  if (r.kind === 'ok') {
    putItem(r.data.item);
    render();
    if (undoable) {
      showToast(`「${r.data.item.name}」を${LABEL[to]}へ移しました`, { undo: () => void setStatus(id, from, false) });
    } else {
      showToast(`「${r.data.item.name}」を元に戻しました`);
    }
    return;
  }
  handleFailure(r, () => {
    const cur = findItem(id);
    if (cur) cur.status = from;
  });
};

const addItem = async (status: Status) => {
  const name = state.draft.name.trim();
  const store = state.draft.store.trim();
  if (!name) return;
  if (charLength(name) > LIMITS.nameMax) state.addError = `品名は${LIMITS.nameMax}文字以内で入力してください`;
  else if (charLength(store) > LIMITS.storeMax) state.addError = `お店は${LIMITS.storeMax}文字以内で入力してください`;
  else state.addError = '';
  if (state.addError) {
    render();
    return;
  }

  const before = state.items.find((x) => toNameKey(x.name) === toNameKey(name));
  state.adding = true;
  render();
  const r = await request<{ item: Item; created: boolean }>('POST', '/api/items', { name, store, status });
  state.adding = false;

  if (r.kind === 'ok') {
    const { item, created } = r.data;
    putItem(item);
    state.draft = { name: '', store: '' };
    render();
    $<HTMLInputElement>('#fName').focus();
    if (created) showToast(`「${item.name}」を追加しました`);
    else if (before?.status === status) showToast(`「${item.name}」は既に${LABEL[status]}にあります`);
    else showToast(`「${item.name}」は登録済みのため、${LABEL[status]}へ移しました`);
    return;
  }
  if (r.kind === 'error' && r.code === 'invalid_input') {
    state.addError = r.message;
    render();
    return;
  }
  handleFailure(r, () => {});
};

const deleteSelected = async () => {
  const ids = [...state.selected];
  if (!ids.length) return;
  state.deleting = true;
  render();
  const r = await request<{ deleted: number }>('DELETE', '/api/items', { ids });
  state.deleting = false;
  if (r.kind === 'ok') {
    state.items = state.items.filter((x) => !state.selected.has(x.id));
    state.selected.clear();
    render();
    $('#screen').focus();
    showToast(`${r.data.deleted} 件を削除しました`);
    return;
  }
  if (r.kind === 'error' && r.code === 'not_found') state.selected.clear();
  handleFailure(r, () => {});
};

// ---- 画面 ----

const IMG = '/images/';

const header = () => `<div class="band"><img src="${IMG}logo.png" alt="STOCK" width="797" height="134"></div>`;
const crumb = (title: string) => `<div class="crumb"><a href="#home">ホーム</a> › ${title}</div>`;
const staleBanner = () =>
  state.stale
    ? `<div class="banner" role="alert">通信できません。最新の状態ではない可能性があります<button type="button" data-action="reload">読み直す</button></div>`
    : '';
const nameAndStore = (x: Item) =>
  `<span><span class="nm">${esc(x.name)}</span>${x.store ? `<span class="st">${esc(x.store)}</span>` : ''}</span>`;

const homeView = () => {
  const nb = state.items.filter((x) => x.status === 'buy').length;
  const ns = state.items.filter((x) => x.status === 'stock').length;
  return `${header()}
    ${staleBanner()}
    <div class="howto">
      <button type="button" class="pill" data-action="howto" data-focus="howto" aria-expanded="${state.howtoOpen}" aria-controls="howtoBody">使い方 ${state.howtoOpen ? '▲' : '▼'}</button>
      <ol id="howtoBody" ${state.howtoOpen ? '' : 'hidden'}>
        <li>ストックリストに家にあるものを入れる</li>
        <li>お買い物リストに家に無いものを入れる</li>
        <li>買ったら、お買い物リストの品物をタップ → ストックへ</li>
        <li>使い切ったら、ストックリストの品物をタップ → お買い物リストへ</li>
        <li>いらなくなったら一覧表から削除</li>
        <li>買えるお店が限られるものは、お店も一緒にメモ</li>
      </ol>
    </div>
    <a class="all-btn" href="#all">一 覧 表</a>
    <div class="cards">
      <a class="bigcard" href="#buy"><img src="${IMG}shoppingList.png" alt="お買い物リスト" width="400" height="400">${nb} 件</a>
      <a class="bigcard" href="#stock"><img src="${IMG}inventoryList.png" alt="ストックリスト" width="400" height="400">${ns} 件</a>
    </div>
    <p class="foot">${state.me ? `${esc(state.me.householdName)}・${esc(state.me.displayName)} さん<br>` : ''}イラスト: <a href="https://www.shigureni.com/" target="_blank" rel="noopener">しぐれに</a></p>`;
};

const listView = (status: Status) => {
  const list = state.items.filter((x) => x.status === status);
  const other = status === 'buy' ? 'ストック' : 'お買い物リスト';
  const canAdd = !!state.draft.name.trim() && !state.adding;
  return `${crumb(LABEL[status])}<h1>${LABEL[status]}</h1>
    ${staleBanner()}
    <form class="add" id="addForm" novalidate>
      <div class="row">
        <label for="fName">品名</label>
        <input class="name" id="fName" data-focus="fName" placeholder="品名（例: 牛乳）" autocomplete="off" enterkeyhint="done" value="${esc(state.draft.name)}" aria-describedby="fErr">
        <label for="fStore">お店（任意）</label>
        <input class="store" id="fStore" data-focus="fStore" placeholder="お店" autocomplete="off" enterkeyhint="done" value="${esc(state.draft.store)}">
        <button id="fBtn" data-focus="fBtn" ${canAdd ? '' : 'disabled'}>${state.adding ? '追加中…' : '追加'}</button>
      </div>
      <div class="err" id="fErr" aria-live="polite">${esc(state.addError)}</div>
    </form>
    ${
      list.length
        ? `<p class="hint">タップすると「${ACTION[status]}」として${other}へ移ります</p>
      <ul class="items">${list
        .map(
          (x) => `<li><button type="button" class="rowbtn" data-move="${x.id}" data-focus="move-${x.id}"
            ${state.pending.has(x.id) ? 'disabled aria-busy="true"' : ''}
            aria-label="${esc(x.name)}${x.store ? `（${esc(x.store)}）` : ''}を${ACTION[status]}にする">
            ${nameAndStore(x)}<span class="mv ${status === 'buy' ? 'tostock' : 'tobuy'}" aria-hidden="true">${ACTION[status]}</span></button></li>`,
        )
        .join('')}</ul>`
        : `<div class="empty"><img src="${IMG}emptyList.png" alt="" width="531" height="532"><p>${LABEL[status]}は空です</p></div>`
    }`;
};

const allView = () => {
  const n = state.selected.size;
  return `${crumb('一覧表')}<h1>一覧表</h1>
    ${staleBanner()}
    ${
      state.items.length
        ? `<ul class="items">${state.items
            .map(
              (x) => `<li><label class="rowbtn">
          <input type="checkbox" data-sel="${x.id}" data-focus="sel-${x.id}" ${state.selected.has(x.id) ? 'checked' : ''}>
          ${nameAndStore(x)}
          <span class="tag ${x.status}">${x.status === 'buy' ? '買う' : '家にある'}</span></label></li>`,
            )
            .join('')}</ul>
        <button type="button" class="del" data-action="delete" data-focus="delBtn" ${n && !state.deleting ? '' : 'disabled'}>${state.deleting ? '削除中…' : `選んだ ${n} 件を削除`}</button>
        ${n >= LIMITS.deleteMax ? `<p class="limit">一度に削除できるのは ${LIMITS.deleteMax} 件までです</p>` : ''}`
        : `<div class="empty"><img src="${IMG}emptyList.png" alt="" width="531" height="532"><p>まだ何も登録されていません</p></div>`
    }`;
};

const noticeView = (title: string, body: string, button?: { action: string; label: string }) =>
  `${header()}<div class="notice" role="alert"><img src="${IMG}emptyList.png" alt="" width="531" height="532">
    <p><b>${title}</b></p><p class="small">${body}</p>
    ${button ? `<button type="button" class="pill" data-action="${button.action}">${button.label}</button>` : ''}</div>`;

const captureFocus = () => {
  const el = document.activeElement as HTMLElement | null;
  const key = el?.dataset?.focus;
  if (!key) return null;
  const input = el instanceof HTMLInputElement && el.type !== 'checkbox' ? el : null;
  return { key, start: input?.selectionStart ?? null, end: input?.selectionEnd ?? null };
};

const restoreFocus = (f: ReturnType<typeof captureFocus>) => {
  if (!f) return;
  const el = document.querySelector<HTMLElement>(`[data-focus="${f.key}"]`);
  if (!el) return;
  if ((el as HTMLButtonElement).disabled) return;
  el.focus({ preventScroll: true });
  if (el instanceof HTMLInputElement && f.start !== null) el.setSelectionRange(f.start, f.end);
};

function render() {
  const screen = $('#screen');
  const focus = captureFocus();
  const ready = state.phase === 'ready';
  $('#tabbar').hidden = !ready;

  if (state.phase === 'loading') screen.innerHTML = `${header()}<p class="loading">読み込み中…</p>`;
  else if (state.phase === 'expired')
    screen.innerHTML = noticeView('ログインの有効期限が切れました', 'もう一度ログインしてください。', { action: 'relogin', label: 'ログインし直す' });
  else if (state.phase === 'notMember')
    screen.innerHTML = noticeView(
      'このアカウントは家族として登録されていません',
      `ログイン中: ${esc(state.notMemberEmail)}<br>登録してもらってから、もう一度開いてください。`,
    );
  else if (state.phase === 'loadFailed')
    screen.innerHTML = noticeView('読み込めませんでした', '通信を確認して、もう一度お試しください。', { action: 'reload', label: '読み直す' });
  else if (state.view === 'home') screen.innerHTML = homeView();
  else if (state.view === 'all') screen.innerHTML = allView();
  else screen.innerHTML = listView(state.view);

  document.querySelectorAll<HTMLAnchorElement>('#tabbar a').forEach((a) => {
    if (a.dataset.view === state.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  restoreFocus(focus);
}

// ---- イベント ----

const screen = $('#screen');

screen.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const move = target.closest<HTMLElement>('[data-move]');
  if (move) {
    const id = Number(move.dataset.move);
    const item = findItem(id);
    if (item) void setStatus(id, item.status === 'buy' ? 'stock' : 'buy', true);
    return;
  }
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
  if (action === 'howto') {
    state.howtoOpen = !state.howtoOpen;
    render();
  } else if (action === 'reload') {
    void reload();
  } else if (action === 'relogin') {
    location.reload();
  } else if (action === 'delete') {
    const names = state.items.filter((x) => state.selected.has(x.id)).map((x) => esc(x.name));
    $('#confirmMsg').innerHTML = `次の ${names.length} 件を削除します。元に戻せません。<br><b>${names.join('、')}</b>`;
    $<HTMLDialogElement>('#confirm').showModal();
    $('#confirmNo').focus();
  }
});

screen.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'fName') {
    state.draft.name = t.value;
    state.addError = '';
    $('#fErr').textContent = '';
    $<HTMLButtonElement>('#fBtn').disabled = !t.value.trim() || state.adding;
  } else if (t.id === 'fStore') {
    state.draft.store = t.value;
  }
});

screen.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.adding || (state.view !== 'buy' && state.view !== 'stock')) return;
  void addItem(state.view);
});

screen.addEventListener('change', (e) => {
  const t = e.target as HTMLInputElement;
  if (!t.dataset.sel) return;
  const id = Number(t.dataset.sel);
  if (t.checked) {
    if (state.selected.size >= LIMITS.deleteMax) {
      t.checked = false;
      return;
    }
    state.selected.add(id);
  } else {
    state.selected.delete(id);
  }
  render();
});

const dialog = $<HTMLDialogElement>('#confirm');
$('#confirmNo').addEventListener('click', () => dialog.close());
$('#confirmYes').addEventListener('click', () => {
  dialog.close();
  void deleteSelected();
});
// ブラウザ自身が閉じた後にフォーカスを戻す処理と競合しないよう、その後で戻す
dialog.addEventListener('close', () => {
  setTimeout(() => {
    const del = document.querySelector<HTMLButtonElement>('[data-action="delete"]');
    if (del && !del.disabled) del.focus();
  }, 0);
});

window.addEventListener('hashchange', () => {
  state.view = viewFromHash();
  state.selected.clear();
  state.addError = '';
  render();
  window.scrollTo(0, 0);
  screen.focus({ preventScroll: true });
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.phase === 'ready') void reload();
});

// ---- 起動 ----

state.view = viewFromHash();
render();
void request<Me>('GET', '/api/me').then((r) => {
  if (r.kind === 'ok') {
    state.me = r.data;
    if (state.phase === 'ready' && state.view === 'home') render();
  }
});
void reload();
