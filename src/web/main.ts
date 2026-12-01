import { LIMITS, charLength, toNameKey, type Item, type Me, type Memo, type Status } from '../shared/types';
import { groupByStore } from '../shared/groupByStore';
import { pickSuggestions } from '../shared/search';
import { listStores, pickStoreSuggestions } from '../shared/storeSuggestions';
import { request, type ApiResult } from './api';
import { PARADE, drawCharacter, installCharacterSymbols, storeCharacter, type CharacterKey } from './characters';
import {
  applyOps, clearStored, dropOp, hasOldOp, loadCachedItems, loadOutbox, newOpId, newTempId, remapTempId, retryDelay,
  saveCachedItems, saveOutbox, type Op,
} from './outbox';
import {
  clearMemoStore, loadMemoImage, loadMemoList, newCid, pruneMemoImages, resizeImage, saveMemoList,
} from './memo';

type View = 'home' | 'buy' | 'stock' | 'memo' | 'all';
type Phase = 'loading' | 'ready' | 'expired' | 'notMember' | 'loadFailed';

const VIEWS: View[] = ['home', 'buy', 'stock', 'memo', 'all'];
const LABEL: Record<Status, string> = { buy: 'お買い物リスト', stock: 'ストックリスト' };
const ACTION: Record<Status, string> = { buy: '買った', stock: '使い切った' };
const UNDO_MS = 5000;

const state = {
  phase: 'loading' as Phase,
  me: null as Me | null,
  notMemberEmail: '',
  // 画面に出す一覧。サーバから分かった最後の状態（base）に、まだ送れていない操作を重ねたもの
  items: [] as Item[],
  base: [] as Item[],
  view: 'home' as View,
  draft: { name: '', store: '' },
  addError: '',
  deleting: false,
  // 削除の送信中の品物
  pending: new Set<number>(),
  // 送ろうとして通信できなかった（電波が無い）と分かっている間
  offline: false,
  // 開いたときに読み込めず、端末に覚えておいた一覧を出しているときの、その一覧を読み込んだ時刻
  cachedAt: null as number | null,
  unsentOpen: false,
  // スクショメモ。memosOffline は、通信できず端末に残した一覧を出しているとき
  memos: [] as Memo[],
  memosLoaded: false,
  memosOffline: false,
  selected: new Set<number>(),
  howtoOpen: false,
  stale: false,
  allQuery: '',
  // 候補を選んだ・Esc を押した後は、次に入力するまで候補の欄を閉じておく
  suggestClosed: false,
  // 追加欄でいま候補を出す欄。品名の欄なら品物の候補、お店の欄ならお店の候補
  activeField: 'name' as 'name' | 'store',
  // 「入力に戻す」で別の画面へ移ったとき、移った先の入力欄に入れる内容
  // 一覧表で候補から移った行を目立たせる。描き直しても終わりの時刻までは残す
  flash: null as { id: number; until: number } | null,
  restoreOnArrive: null as { name: string; store: string; error: string } | null,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const viewFromHash = (): View => {
  const h = location.hash.slice(1) as View;
  return VIEWS.includes(h) ? h : 'home';
};

const findItem = (id: number) => state.items.find((x) => x.id === id);

// ---- 未送信の列 ----

let outbox: Op[] = loadOutbox();

const recompute = () => {
  state.items = applyOps(state.base, outbox);
  for (const id of state.selected) if (!findItem(id)) state.selected.delete(id);
};
const setOutbox = (ops: Op[]) => {
  outbox = ops;
  saveOutbox(ops);
  recompute();
};
const putBase = (item: Item) => {
  state.base = [item, ...state.base.filter((x) => x.id !== item.id)];
};

// 電波があれば一瞬で送れるので、そのたびに印が点滅しないよう、少し待っても送れていないときだけ印を出す
const SHOW_UNSENT_AFTER_MS = 2000;
const showUnsent = () => outbox.length > 0 && (state.offline || Date.now() - outbox[0]!.createdAt >= SHOW_UNSENT_AFTER_MS);
const unsentIds = () => {
  const ids = new Set<number>();
  for (const op of outbox) {
    if (op.kind === 'status') ids.add(op.id);
    else {
      const key = toNameKey(op.name);
      const hit = state.items.find((x) => toNameKey(x.name) === key);
      if (hit) ids.add(hit.id);
    }
  }
  return ids;
};
// 削除は元に戻せないので、確実に送れるとき（送れていない操作が無く、電波があるとき）だけにする
const canDelete = () => outbox.length === 0 && !state.offline;

// ---- 通知 ----

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toastAction: (() => void) | null = null;
let toastIsUndo = false;
let toastDeadline = 0;

const hideToast = () => {
  clearTimeout(toastTimer);
  toastAction = null;
  toastIsUndo = false;
  $('#toast').classList.remove('show');
  $('#toastBtn').tabIndex = -1;
};

const showToast = (
  message: string,
  opts: { undo?: () => void; action?: { label: string; run: () => void }; error?: boolean; rakko?: boolean } = {},
) => {
  clearTimeout(toastTimer);
  $('#toastMsg').textContent = message;
  // 指定が無ければ消す（前の知らせの絵を残さないため）
  $('#toastArt').innerHTML = opts.rakko ? drawCharacter('rakko', { white: true, bold: 2 }) : '';
  $('#toast').classList.toggle('error', !!opts.error);
  const btn = $<HTMLButtonElement>('#toastBtn');
  const run = opts.undo ?? opts.action?.run ?? null;
  btn.textContent = opts.undo ? '元に戻す' : (opts.action?.label ?? '');
  btn.hidden = !run;
  btn.tabIndex = run ? 0 : -1;
  toastAction = run;
  toastIsUndo = !!opts.undo;
  toastDeadline = Date.now() + UNDO_MS;
  $('#toast').classList.add('show');
  toastTimer = setTimeout(hideToast, UNDO_MS);
  // 通知が出た後に、フォーカスのある行が通知に覆われていないかを確かめる（通知の動きが落ち着いてから）
  setTimeout(() => ensureVisible(document.activeElement), 250);
};

$('#toastBtn').addEventListener('click', () => {
  const action = toastAction;
  const inTime = Date.now() <= toastDeadline;
  hideToast();
  if (action && inTime) action();
});

// ---- 読み上げ ----

let lastAnnounced = '';
// 常設の通知領域の文言を書き換えて伝える（領域を作り直すと読み上げられないことがあるため）
const say = (msg: string) => {
  if (msg === lastAnnounced) return;
  $('#sr').textContent = msg;
  lastAnnounced = msg;
};

const storeMode = () => state.view !== 'all' && state.activeField === 'store';
const currentQuery = () => (state.view === 'all' ? state.allQuery : storeMode() ? state.draft.store : state.draft.name).trim();
const suggestionsOpen = () => state.phase === 'ready' && state.view !== 'home' && !state.suggestClosed && !!currentQuery();
// 追加欄の品名の欄は品名だけで探す（お店はお店の欄の候補で探す）。一覧表の検索欄は品名とお店で探す
const itemSuggestions = () => pickSuggestions(state.items, currentQuery(), undefined, state.view === 'all' ? 'nameAndStore' : 'name');

const announce = () => {
  if (!suggestionsOpen()) return say('');
  if (storeMode()) {
    const { shown, more } = pickStoreSuggestions(state.items, state.draft.store);
    return say(shown.length ? `お店の候補${shown.length + more}件` : '');
  }
  const { shown, more } = itemSuggestions();
  say(shown.length ? `候補${shown.length + more}件` : '候補はありません');
};

// ---- 書き込みの順番 ----

// 更新の要求は1本の列に並べて1つずつ送る。サーバに届く順と応答を画面に反映する順を
// 操作した順にそろえ、応答の追い越しで古い状態が表示されるのを防ぐ。
let writeQueue: Promise<void> = Promise.resolve();
let writesInFlight = 0;
let writeVersion = 0;
let reloadWanted = false;
let lastOpId = 0;
let listRequestId = 0;

const isBusy = (item: Item) => state.pending.has(item.id);
const BUSY_MESSAGE = 'この品物は処理中です。少し待ってからもう一度お試しください';

const enqueueWrite = (task: () => Promise<void>) => {
  writesInFlight++;
  writeVersion++;
  writeQueue = writeQueue
    .then(task)
    .catch((e) => console.error(e))
    .finally(() => {
      writesInFlight--;
      writeVersion++;
      if (writesInFlight === 0 && reloadWanted) {
        reloadWanted = false;
        void reload();
      }
    });
};

// 新しい操作を始めたら、前の操作の「元に戻す」は消す（取り消せるのは直前の1操作だけ）
const startOp = () => {
  if (toastIsUndo) hideToast();
  return ++lastOpId;
};

// ---- 通信の結果の扱い ----

const UNKNOWN_MESSAGE = '結果を確認できませんでした。最新の状態を読み直しました';

const reload = async (): Promise<void> => {
  // 書き込みの途中で読んだ一覧は古い可能性があるため、書き込みが終わってから読む
  if (writesInFlight > 0) {
    reloadWanted = true;
    return;
  }
  const requestId = ++listRequestId;
  const version = writeVersion;
  const r = await request<{ items: Item[] }>('GET', '/api/items');
  // 後から始めた読み直しがあれば、そちらの結果だけを使う
  if (requestId !== listRequestId) return;
  if (writeVersion !== version) {
    if (writesInFlight > 0) reloadWanted = true;
    else void reload();
    return;
  }
  clearTimeout(reloadRetryTimer);
  if (r.kind === 'ok') {
    state.base = r.data.items;
    saveCachedItems(state.base);
    recompute();
    refreshEditBaseline();
    state.stale = false;
    state.offline = false;
    state.cachedAt = null;
    if (state.phase === 'loading' || state.phase === 'loadFailed') state.phase = 'ready';
    render();
    pump();
    return;
  }
  if (r.kind === 'expired') {
    state.phase = 'expired';
  } else if (r.kind === 'error' && r.code === 'not_member') {
    state.phase = 'notMember';
    state.notMemberEmail = r.email ?? '';
    setOutbox([]);
    clearStored();
    void clearMemoStore();
  } else if (state.phase === 'loading' || state.phase === 'loadFailed') {
    // 開いたときに読み込めなければ、端末に覚えておいた一覧に、送れていない操作を重ねて出す
    const cached = r.kind === 'unknown' ? loadCachedItems() : null;
    if (cached) {
      state.base = cached.items;
      state.cachedAt = cached.savedAt;
      state.offline = true;
      state.phase = 'ready';
      recompute();
    } else {
      state.phase = 'loadFailed';
    }
  } else {
    state.stale = true;
    if (r.kind === 'unknown') state.offline = true;
  }
  if (state.offline) reloadRetryTimer = setTimeout(() => void reload(), 30_000);
  render();
};
let reloadRetryTimer: ReturnType<typeof setTimeout> | undefined;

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

const focusFallbackKey = () => (state.view === 'home' ? 'homeHeading' : 'fName');

const nextFocusKey = (id: number): string => {
  const btns = [...document.querySelectorAll<HTMLButtonElement>('[data-move]')];
  const i = btns.findIndex((b) => b.dataset.move === String(id));
  // 処理中で押せない行にはフォーカスを移せないので飛ばす
  const next = btns.slice(i + 1).find((b) => !b.disabled) ?? btns.slice(0, Math.max(i, 0)).reverse().find((b) => !b.disabled);
  return next ? `move-${next.dataset.move}` : focusFallbackKey();
};

// ---- 送る ----

let pumping = false;
let failures = 0;
let sentWhileOffline = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let unsentTimer: ReturnType<typeof setTimeout> | undefined;

const sendOp = (op: Op) =>
  op.kind === 'create'
    ? request<{ item: Item; created: boolean }>('POST', '/api/items', { name: op.name, store: op.store, status: op.status })
    : request<{ item: Item }>('PATCH', `/api/items/${op.id}`, { status: op.to });

// 列の先頭から1つずつ送る。書き込みの列（enqueueWrite）に乗せるので、削除や読み直しと順番が入れ替わらない
const pump = () => {
  if (pumping || !outbox.length || state.phase !== 'ready') return;
  pumping = true;
  clearTimeout(retryTimer);
  enqueueWrite(async () => {
    try {
      while (outbox.length && state.phase === 'ready') {
        const op = outbox[0]!;
        // 仮の番号のままの変更は、先に送るはずの追加が無くなったもの。送れないので外す
        if (op.kind === 'status' && op.id < 0) {
          setOutbox(dropOp(outbox, op.opId));
          continue;
        }
        const r = await sendOp(op);
        // 送っている間に「元に戻す」などで列から外れていたら、結果は画面に反映しない
        const stillQueued = outbox[0]?.opId === op.opId;
        if (r.kind === 'ok') {
          const item = (r.data as { item: Item }).item;
          putBase(item);
          if (state.offline || failures > 0) sentWhileOffline++;
          failures = 0;
          let rest = outbox.filter((x) => x.opId !== op.opId);
          if (op.kind === 'create') {
            rest = remapTempId(rest, op.tempId, item.id);
            if (state.selected.delete(op.tempId)) state.selected.add(item.id);
          }
          setOutbox(rest);
          render();
          continue;
        }
        if (r.kind === 'unknown') {
          // 電波が無い。列は残し、間を空けて送り直す（追加・状態の変更は、同じ要求を何度送っても結果が変わらない）
          failures++;
          state.offline = true;
          render();
          retryTimer = setTimeout(pump, retryDelay(failures));
          return;
        }
        if (r.kind === 'expired') {
          // 列は残す。ログインし直して開き直したら、続きから送る
          state.phase = 'expired';
          hideToast();
          render();
          return;
        }
        if (r.code === 'not_member') {
          state.phase = 'notMember';
          state.notMemberEmail = r.email ?? '';
          setOutbox([]);
          clearStored();
          void clearMemoStore();
          hideToast();
          render();
          return;
        }
        // 送れないことが確定した操作は外し、画面から取り消して知らせる
        if (stillQueued) setOutbox(dropOp(outbox, op.opId));
        if (op.kind === 'create') {
          restoreAfterAddFailure(op.status, { name: op.name, store: op.store ?? '' }, op.store ?? '', r.message, r.code === 'invalid_input');
        } else {
          render();
          showToast(r.message, { error: true });
        }
        if (r.code === 'not_found') reloadWanted = true;
      }
      if (!outbox.length && sentWhileOffline > 0) {
        showToast(`${sentWhileOffline}件の操作を家族に共有しました`);
        sentWhileOffline = 0;
        state.offline = false;
        // 電波が無い間の家族の変更を画面に反映する
        reloadWanted = true;
        render();
      }
    } finally {
      pumping = false;
    }
  });
};

const enqueueOp = (op: Op) => {
  setOutbox([...outbox, op]);
  clearTimeout(unsentTimer);
  unsentTimer = setTimeout(render, SHOW_UNSENT_AFTER_MS + 50);
  pump();
};

const setStatus = (id: number, to: Status, undoable: boolean) => {
  const item = findItem(id);
  if (!item || isBusy(item) || item.status === to) return;
  startOp();
  const from = item.status;
  // 絞り込んだリストから行が消えるので、フォーカスを次の行（無ければ前の行、それも無ければ品名の欄）へ移す
  const focusNext = (document.activeElement as HTMLElement | null)?.dataset?.move === String(id) ? nextFocusKey(id) : null;
  const op: Op = { kind: 'status', opId: newOpId(), id, name: item.name, to, createdAt: Date.now() };
  enqueueOp(op);
  render();
  if (focusNext) document.querySelector<HTMLElement>(`[data-focus="${focusNext}"]`)?.focus();
  if (undoable) {
    showToast(`「${item.name}」を${LABEL[to]}に入れました`, { undo: () => undoStatus(op, from), rakko: to === 'stock' });
  } else {
    showToast(`「${item.name}」を元に戻しました`);
  }
};

// まだ送っていなければ列から外すだけで戻す。送った後なら逆の操作を列に入れる
const undoStatus = (op: Extract<Op, { kind: 'status' }>, from: Status) => {
  const queuedAt = outbox.findIndex((x) => x.opId === op.opId);
  // 先頭は送っている最中かもしれないので、列から外さずに逆の操作を足す
  if (queuedAt > 0 || (queuedAt === 0 && !pumping)) {
    setOutbox(outbox.filter((x) => x.opId !== op.opId));
    render();
    showToast(`「${op.name}」を元に戻しました`);
    return;
  }
  // 仮の番号の品物は、送った後は本当の id に変わっているので、品名で探す
  const cur = findItem(op.id) ?? state.items.find((x) => toNameKey(x.name) === toNameKey(op.name));
  if (cur) setStatus(cur.id, from, false);
};

const addItem = (status: Status) => {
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

  const key = toNameKey(name);
  const before = state.items.find((x) => toNameKey(x.name) === key);
  if (before && isBusy(before)) {
    state.addError = BUSY_MESSAGE;
    render();
    return;
  }
  startOp();
  // 同じ品名が同じリストにあり、お店も変わらないなら、送るものが無い
  const nothingToSend = before && before.status === status && (!store || store === before.store);
  if (!nothingToSend) {
    enqueueOp({ kind: 'create', opId: newOpId(), tempId: newTempId(outbox), name, store: store || null, status, createdAt: Date.now() });
  }
  // 端末に保存したので、入力欄は空けてよい
  state.draft = { name: '', store: '' };
  render();
  document.querySelector<HTMLInputElement>('#fName')?.focus();
  if (!before) showToast(`「${name}」を追加しました`);
  else if (before.status === status) showToast(`「${before.name}」は既に${LABEL[status]}にあります`);
  else showToast(`「${before.name}」は登録済みのため、${LABEL[status]}に入れました`);
};

// 保存されなかったことが確実なときの入力の戻し方。利用者が新しく入力した内容は勝手に上書きしない
// 入力の誤り（invalid_input）は、送った内容を入力欄に戻したときだけ、入力欄の下に理由を出す
const restoreAfterAddFailure = (
  status: Status,
  sent: { name: string; store: string },
  sentStore: string,
  message: string,
  inputError: boolean,
) => {
  const fill = () => {
    state.draft = { ...sent };
    state.suggestClosed = true;
    state.addError = inputError ? message : '';
  };
  const unchanged = state.draft.name === sent.name && state.draft.store === sent.store;
  if (state.view === status && (unchanged || (!state.draft.name.trim() && state.draft.store === sentStore))) {
    fill();
    render();
    if (!inputError) showToast(message, { error: true });
    return;
  }
  render();
  showToast(`「${sent.name.trim()}」を追加できませんでした`, {
    error: true,
    action: {
      label: '入力に戻す',
      run: () => {
        if (state.view === status) {
          fill();
          render();
          document.querySelector<HTMLInputElement>('#fName')?.focus();
        } else {
          state.restoreOnArrive = { ...sent, error: inputError ? message : '' };
          location.hash = status;
        }
      },
    },
  });
};

const deleteSelected = () => {
  const ids = [...state.selected];
  if (!ids.length || state.deleting || !canDelete()) return;
  if (state.items.some((x) => state.selected.has(x.id) && isBusy(x))) {
    showToast(BUSY_MESSAGE, { error: true });
    return;
  }
  const opId = startOp();
  state.deleting = true;
  for (const id of ids) state.pending.add(id);
  render();

  enqueueWrite(async () => {
    const r = await request<{ deleted: number }>('DELETE', '/api/items', { ids });
    state.deleting = false;
    for (const id of ids) state.pending.delete(id);
    const sent = new Set(ids);
    if (r.kind === 'ok') {
      // 送信中に選択が変わっても、画面から消すのは実際に削除を頼んだ品物だけ
      state.base = state.base.filter((x) => !sent.has(x.id));
      recompute();
      for (const id of ids) state.selected.delete(id);
      render();
      if (state.view === 'all') (document.querySelector<HTMLElement>('#fSearch') ?? $('#screen')).focus();
      if (opId === lastOpId) showToast(`${r.data.deleted}件を削除しました`);
      return;
    }
    if (r.kind === 'error' && r.code === 'not_found') for (const id of ids) state.selected.delete(id);
    handleFailure(r, () => {});
  });
};

// ---- スクショメモ ----

const MEMO_HOUSEHOLD_KEY = 'stock.memoHousehold';
let memoListRequest = 0;
// 端末に残すメモの持ち主の世帯（確かめられたもの）。変わったら、残したメモを消して読み直す
let memoHousehold: number | null = null;
// 世帯が変わった・ログインが切れたときに上げる。上がる前に始めた一覧の読み込みの結果は使わない
let memoGen = 0;
// メモの追加・題名の変更・削除のたびに上げる。更新の前に始めた一覧の読み込みの結果は使わない（古い一覧で上書きしないため）
let memoWriteVersion = 0;
// ログインした人の世帯。圏外で開いたときは確かめられないので、最後に確かめられた世帯を使う（その端末で表示したメモに限られる）
let meReady: Promise<{ householdId: number } | null> = Promise.resolve(null);
const lastHousehold = () => {
  try {
    const v = Number(localStorage.getItem(MEMO_HOUSEHOLD_KEY));
    return Number.isSafeInteger(v) && v > 0 ? { householdId: v } : null;
  } catch {
    return null;
  }
};

const resetMemos = async () => {
  memoGen++;
  state.memos = [];
  state.memosLoaded = false;
  await clearMemoStore();
};

// ログインした人の世帯が前と違ったら、端末に残したメモを消す（ほかの世帯のメモを見せないため）
const adoptHousehold = async (householdId: number) => {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(MEMO_HOUSEHOLD_KEY);
  } catch {
    // 読めなければ確かめようがないので、消しておく
  }
  if (stored !== String(householdId) || (memoHousehold !== null && memoHousehold !== householdId)) {
    // 前の世帯のメモの画面が開いていたら閉じる
    closeMemoDialogs();
    await resetMemos();
    try {
      localStorage.setItem(MEMO_HOUSEHOLD_KEY, String(householdId));
    } catch {
      // 残せなくても続ける
    }
  }
  memoHousehold = householdId;
};

// ログインが切れた・家族の登録が外れたときの共通の扱い。開いているメモの画面をすべて閉じ、案内へ移す
const memoAuthFailure = async (kind: 'expired' | 'not_member', email?: string) => {
  closeMemoDialogs();
  if (kind === 'not_member') {
    state.phase = 'notMember';
    state.notMemberEmail = email ?? '';
    memoHousehold = null;
    await resetMemos();
  } else {
    memoGen++;
    state.phase = 'expired';
  }
  hideToast();
  render();
  $('#screen').focus();
};

/** 世帯を確かめ直す。起動時と、電波が戻ったとき・アプリを前に出したときに呼ぶ */
const refreshMe = async (): Promise<{ householdId: number } | null> => {
  const r = await request<Me>('GET', '/api/me');
  if (r.kind === 'ok') {
    state.me = r.data;
    await adoptHousehold(r.data.householdId);
    if (state.phase === 'ready' && state.view === 'home') render();
    return { householdId: r.data.householdId };
  }
  if (r.kind === 'error' && r.code === 'not_member') {
    await memoAuthFailure('not_member', r.email);
    return null;
  }
  if (r.kind === 'expired') {
    await memoAuthFailure('expired');
    return null;
  }
  return memoHousehold !== null ? { householdId: memoHousehold } : lastHousehold();
};

const loadMemos = async () => {
  const me = await meReady;
  if (!me) return;
  const requestId = ++memoListRequest;
  const gen = memoGen;
  const version = memoWriteVersion;
  const r = await request<{ memos: Memo[] }>('GET', '/api/memos');
  if (requestId !== memoListRequest || gen !== memoGen) return;
  if (r.kind === 'ok') {
    // 読んでいる間に更新したなら、この一覧は古いので使わない（更新の後に読み直す）
    if (version !== memoWriteVersion) return;
    state.memos = r.data.memos;
    state.memosOffline = false;
    // 大きく表示しているメモを家族が削除していたら、画像を外して知らせる
    if (viewingId !== null && !state.memos.some((m) => m.id === viewingId)) showViewerGone();
    // 圏外で表示できなかった画像は、電波が戻って一覧を読めたら読み直す
    else if (viewingId !== null && !document.querySelector('#memoViewerImg')?.getAttribute('src')) void loadViewerImage(viewingId);
    if (memoHousehold === me.householdId) {
      saveMemoList(me.householdId, state.memos);
      void pruneMemoImages(me.householdId, state.memos);
    }
  } else if (r.kind === 'unknown') {
    // 通信できなければ、端末に残した一覧を出す。画面に出ている一覧のほうが新しければ、そのまま使う
    const cached = loadMemoList(me.householdId);
    if (cached && !state.memosLoaded) state.memos = cached.memos;
    state.memosOffline = true;
  } else if (r.kind === 'expired') {
    await memoAuthFailure('expired');
    return;
  } else if (r.code === 'not_member') {
    await memoAuthFailure('not_member', r.email);
    return;
  }
  state.memosLoaded = true;
  render();
};

// 追加・題名の変更・削除の前後で呼ぶ。終わったら一覧を読み直す
const memoWriteStart = () => {
  memoWriteVersion++;
};
const memoWriteEnd = () => {
  memoWriteVersion++;
  void loadMemos();
};

const memoOffline = () => state.offline || state.memosOffline;
const formatDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
const memoThumb = (m: Memo, cls = 'memo-img') =>
  `<img class="${cls}" data-memo-img="${m.id}" alt="" width="${m.width}" height="${m.height}" decoding="async">`;

// 画面に入った画像から読む（一覧を開くたびに全部を読まないため）
const imageObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        imageObserver?.unobserve(e.target);
        void fillMemoImage(e.target as HTMLImageElement);
      }
    }, { rootMargin: '200px' })
  : null;

const fillMemoImage = async (img: HTMLImageElement) => {
  const me = await meReady;
  if (!me) return;
  const id = Number(img.dataset.memoImg);
  const r = await loadMemoImage(me.householdId, id, memoOffline());
  if (!img.isConnected) return;
  if (r.kind === 'ok') {
    img.src = r.url;
    img.onerror = () => img.closest('.memo')?.classList.add('broken');
  } else if (r.kind === 'missing') {
    img.closest('.memo, .home-memo')?.classList.add('missing');
  } else if (r.kind === 'gone') {
    void loadMemos();
  } else if (r.kind === 'expired' || r.kind === 'not_member') {
    await memoAuthFailure(r.kind);
  }
};

const hydrateMemoImages = () => {
  document.querySelectorAll<HTMLImageElement>('img[data-memo-img]:not([src])').forEach((img) => {
    if (imageObserver) imageObserver.observe(img);
    else void fillMemoImage(img);
  });
};

// ---- 画面 ----

const logo = () => `<div class="logo">STOCK${drawCharacter('kamome', { bold: 1.2, className: 'logo-ch' })}</div>`;
const header = () => `<div class="top">${logo()}</div>`;
// 未送信の印の置き場所。一覧の画面では入力欄を残すため外枠を描き直さないので、中身は render のたびに入れ直す
const unsentSlot = '<span class="unsent-area" id="unsentArea"></span>';
const unsentBlock = () => {
  if (!showUnsent()) return '';
  const old = hasOldOp(outbox, Date.now());
  return `<button type="button" class="unsent${old ? ' old' : ''}" data-action="unsent" data-focus="unsent" aria-expanded="${state.unsentOpen}" aria-controls="unsentPanel">未送信 ${outbox.length}件</button>
    ${state.unsentOpen ? `<div class="unsent-panel" id="unsentPanel">${old ? '<p><b>1日以上送れていない操作があります。</b></p>' : ''}<p>電波が戻ったら自動で送ります。</p>
      <button type="button" data-action="sendNow" data-focus="sendNow">今すぐ送る</button></div>` : ''}`;
};
const formatTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours()}時${String(d.getMinutes()).padStart(2, '0')}分`;
};
const emptyArt = (key: CharacterKey) => drawCharacter(key, { className: 'art' });
const crumb = (title: string) => `<div class="crumb"><span><a href="#home">ホーム</a> › ${title}</span>${unsentSlot}</div>`;
const staleBanner = () =>
  state.offline
    ? `<div class="banner offline" role="status">${state.cachedAt ? `最後に読み込んだ ${formatTime(state.cachedAt)}の一覧です。` : ''}電波がありません。操作はこの端末に保存し、つながったら送ります<button type="button" data-action="reload">読み直す</button></div>`
    : state.stale
      ? `<div class="banner" role="alert">通信できません。最新の状態ではない可能性があります<button type="button" data-action="reload">読み直す</button></div>`
      : '';
// 送れていない品物の印（少し待っても送れていないときだけ出す）
const unsentTag = (x: Item, ids: Set<number>) => (ids.has(x.id) ? '<span class="tag unsent-tag">未送信</span>' : '');
const nameAndStore = (x: Item) =>
  `<span><span class="nm">${esc(x.name)}</span>${x.store ? `<span class="st">${esc(x.store)}</span>` : ''}</span>`;

const HOWTO: [CharacterKey, string][] = [
  ['rakko', '家にある品物は、ストックリストに登録します。'],
  ['neko', '買う必要がある品物は、お買い物リストに登録します。'],
  ['kuma', '購入したら、ホームかお買い物リストで「買った」を押します。品物がストックリストに入ります。'],
  ['iruka', '使い切ったら、ストックリストで品物をタップします。品物がお買い物リストに入ります。'],
  ['kirin', '不要になった品物は、一覧表から削除できます。'],
  ['raion', '品名やお店を直すときは、一覧表で品物の右の鉛筆を押します。'],
  ['niwatori', '購入できるお店が限られる品物は、お店の名前も登録しておくと便利です。'],
  ['kappa', '登録した品物は、家族全員で共有されます。'],
  ['hitode', 'レシピやチラシのスクショは、メモに保存して家族で見られます。'],
];

// 番号を消すと Safari の読み上げがリストとして扱わなくなるため、role="list" で明示する
const howtoBlock = () => `
    <ol id="howtoBody" class="howto" role="list" ${state.howtoOpen ? '' : 'hidden'}>
      ${HOWTO.map(([key, text]) => `<li>${drawCharacter(key, { bold: 1.5 })}<span>${text}</span></li>`).join('')}
    </ol>`;

const homeRow = (x: Item, ids: Set<number>) => {
  const busy = isBusy(x);
  return `<li class="home-row"><span class="nm">${esc(x.name)}${unsentTag(x, ids)}</span>
    <button type="button" class="buy-btn" data-move="${x.id}" data-focus="move-${x.id}" ${busy ? 'disabled aria-busy="true"' : ''}
      aria-label="${esc(x.name)}${x.store ? `（${esc(x.store)}）` : ''}を「買った」にしてストックリストに入れる">${busy ? '処理中' : '買った'}</button></li>`;
};

const homeView = () => {
  const buy = state.items.filter((x) => x.status === 'buy');
  const ns = state.items.length - buy.length;
  const groups = groupByStore(buy);
  const ids = showUnsent() ? unsentIds() : new Set<number>();
  return `<div class="top"><div class="brand">${logo()}${unsentSlot}</div>
      <button type="button" class="pill" data-action="howto" data-focus="howto" aria-expanded="${state.howtoOpen}" aria-controls="howtoBody">使い方 ${state.howtoOpen ? '▲' : '▼'}</button></div>
    ${howtoBlock()}
    ${staleBanner()}
    <h1 class="home-h" id="homeHeading" data-focus="homeHeading" tabindex="-1">買うもの ${buy.length}件</h1>
    ${
      buy.length
        ? `<p class="hint home-hint">「買った」を押すと、品物がストックリストに入ります</p>
      ${groups
        .map((g) => {
          // お店が決まっていないことが分かるよう、「お店の指定なし」だけは絵ではなく水色の四角にする
          const mark = g.key === null ? '<i></i>' : drawCharacter(storeCharacter(g.key), { bold: 2, className: 'shop-ch' });
          return `<section class="shop-group"><h2 class="shop">${mark}<span class="shop-name">${esc(g.name)}</span><small>${g.items.length}件</small></h2>
            <ul class="home-items">${g.items.map((x) => homeRow(x, ids)).join('')}</ul></section>`;
        })
        .join('')}`
        : `<div class="empty home-empty">${emptyArt('neko')}<p><b>買うものはありません</b></p><p class="small">お買い物リストで追加できます</p><a class="to-buy" href="#buy">お買い物リストへ</a></div>`
    }
    <div class="home-cards">
      <a class="home-card stock" href="#stock"><small>ストック</small><b>${ns}件</b></a>
      <a class="home-card all" href="#all"><small>一覧表</small><b>${state.items.length}件</b></a>
    </div>
    ${homeMemoCard()}
    <div class="parade">${PARADE.map((key) => drawCharacter(key, { bold: 1.5 })).join('')}</div>
    ${state.me ? `<p class="foot">${esc(state.me.householdName)}・${esc(state.me.displayName)} さん</p>` : ''}`;
};

const rowButton = (x: Item, status: Status, ids: Set<number>) => `<li><button type="button" class="rowbtn" data-move="${x.id}" data-focus="move-${x.id}"
            ${isBusy(x) ? 'disabled aria-busy="true"' : ''}
            aria-label="${esc(x.name)}${x.store ? `（${esc(x.store)}）` : ''}を「${ACTION[status]}」にして${LABEL[status === 'buy' ? 'stock' : 'buy']}に入れる">
            ${nameAndStore(x)}${unsentTag(x, ids)}<span class="mv ${status === 'buy' ? 'tostock' : 'tobuy'}" aria-hidden="true">${ACTION[status]}</span></button></li>`;

// 下の一覧は絞り込まず全部見せる
const listArea = (status: Status) => {
  const all = state.items.filter((x) => x.status === status);
  if (!all.length) {
    return `${staleBanner()}<div class="empty">${emptyArt(status === 'buy' ? 'neko' : 'rakko')}<p>${LABEL[status]}は空です</p></div>`;
  }
  const otherName = LABEL[status === 'buy' ? 'stock' : 'buy'];
  const ids = showUnsent() ? unsentIds() : new Set<number>();
  return `${staleBanner()}<p class="hint">タップすると「${ACTION[status]}」になり、品物が${otherName}に入ります</p>
    <ul class="items">${all.map((x) => rowButton(x, status, ids)).join('')}</ul>`;
};

const suggestionButton = (x: Item) => `<li><button type="button" class="sug" data-sug="${x.id}" data-focus="sug-${x.id}">
    <span class="nm">${esc(x.name)}</span>${x.store ? `<span class="st">${esc(x.store)}</span>` : ''}
    ${isBusy(x) ? '<span class="tag busy">処理中</span>' : `<span class="tag ${x.status}">${x.status === 'buy' ? '買う' : '家にある'}</span>`}</button></li>`;

// 入力のたびに描き直すのは候補の欄だけ。入力欄は描き直さない
const shopIcon = '<svg class="shop-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v10h16V10"/><path d="M3 10l2-6h14l2 6"/><path d="M10 20v-5h4v5"/></svg>';

// 入力のたびに描き直すのは候補の欄だけ。入力欄は描き直さない
const suggestArea = () => {
  if (!suggestionsOpen()) return '';
  if (storeMode()) {
    const { shown, more } = pickStoreSuggestions(state.items, state.draft.store);
    // 一致するお店が無ければ欄を出さない（新しいお店を入れるのは問題ないため）
    if (!shown.length) return '';
    return `<div class="suggest"><p class="suggest-label">使っているお店</p><ul aria-label="お店の候補">${shown
      .map(
        (st) => `<li><button type="button" class="sug" data-store-sug="${esc(st.name)}" data-focus="ssug-${encodeURIComponent(st.key)}">
          ${shopIcon}<span class="nm">${esc(st.name)}</span><span class="cnt">${st.count}件</span></button></li>`,
      )
      .join('')}</ul>${more ? `<p class="more">ほか${more}件</p>` : ''}</div>`;
  }
  const q = currentQuery();
  const { shown, more } = itemSuggestions();
  if (!shown.length) {
    if (state.view === 'all') return `<div class="suggest"><p class="none with-ch">${drawCharacter('kirin', { bold: 1.5 })}<span>一致する品物はありません</span></p></div>`;
    return `<div class="suggest"><p class="none">「${esc(q)}」はまだありません。追加ボタンで追加できます</p></div>`;
  }
  return `<div class="suggest"><p class="suggest-label">品物の候補</p><ul aria-label="候補">${shown.map(suggestionButton).join('')}</ul>${more ? `<p class="more">ほか${more}件</p>` : ''}</div>`;
};

const listView = (status: Status) => `${crumb(LABEL[status])}<h1>${LABEL[status]}</h1>
    <form class="add" id="addForm" novalidate>
      <div class="row">
        <label for="fName">品名（入力すると候補を出します）</label>
        <input class="name" id="fName" data-focus="fName" placeholder="品名で探す・追加" autocomplete="off" enterkeyhint="done" value="${esc(state.draft.name)}" aria-describedby="fErr">
        <label for="fStore">お店（任意）</label>
        <input class="store" id="fStore" data-focus="fStore" placeholder="お店" autocomplete="off" enterkeyhint="done" value="${esc(state.draft.store)}">
        <button id="fBtn" data-focus="fBtn">追加</button>
      </div>
      <div class="err" id="fErr" aria-live="polite"></div>
      <div id="suggestArea"></div>
    </form>
    <div id="listArea"></div>`;

const allArea = () => {
  if (!state.items.length) {
    return `${staleBanner()}<div class="empty">${emptyArt('kirin')}<p>まだ何も登録されていません</p></div>`;
  }
  const n = state.selected.size;
  const ids = showUnsent() ? unsentIds() : new Set<number>();
  return `${staleBanner()}
    <ul class="items">${state.items
      .map(
        (x) => `<li id="row-${x.id}" class="has-edit${state.flash && state.flash.id === x.id && Date.now() < state.flash.until ? ' flash' : ''}"><label class="rowbtn">
          <input type="checkbox" data-sel="${x.id}" data-focus="sel-${x.id}" ${state.selected.has(x.id) ? 'checked' : ''}>
          ${nameAndStore(x)}${unsentTag(x, ids)}
          <span class="tag ${x.status}">${x.status === 'buy' ? '買う' : '家にある'}</span></label>
          <button type="button" class="row-edit" data-edit="${x.id}" data-focus="edit-${x.id}" aria-label="${esc(x.name)}を編集">${pencilIcon}</button></li>`,
      )
      .join('')}</ul>
    ${n ? deleteBar(n) : ''}`;
};

// 選んでいるときだけ、画面の下に固定して出す。0件のときは作らない（Tab の移動先や読み上げにも残さないため）
const deleteBar = (n: number) => `<div class="delbar" id="delbar">
      ${n >= LIMITS.deleteMax ? `<p class="limit">一度に削除できるのは${LIMITS.deleteMax}件までです</p>` : ''}
      ${canDelete() ? '' : '<p class="limit" id="delNote">電波が戻って、未送信の操作を送り終えてから削除できます</p>'}
      <div class="delbar-btns">
        <button type="button" class="clear-sel" data-action="clearSelection" data-focus="clearSel" ${state.deleting ? 'disabled' : ''}>選択を解除</button>
        <button type="button" class="del" data-action="delete" data-focus="delBtn" ${state.deleting || !canDelete() ? 'disabled' : ''} ${canDelete() ? '' : 'aria-describedby="delNote"'}>${state.deleting ? '削除中…' : `選んだ${n}件を削除`}</button>
      </div>
    </div>`;

// 削除の帯の高さを CSS に渡す（一覧の下の余白・知らせの位置・スクロールの余白に使う）
const syncDeleteBar = () => {
  const bar = document.querySelector<HTMLElement>('#delbar');
  document.documentElement.style.setProperty('--delbar-h', `${bar ? bar.offsetHeight : 0}px`);
};

const memoView = () => `${crumb('メモ')}<h1>メモ</h1>
    <button type="button" class="add-memo" data-action="addMemo" data-focus="addMemo">${addIcon}スクショを追加</button>
    ${staleBanner()}${state.memosOffline && !state.offline ? '<div class="banner offline" role="status">電波がありません。前に見たメモだけ表示しています</div>' : ''}
    ${
      !state.memosLoaded
        ? '<p class="loading">読み込み中…</p>'
        : state.memos.length
          ? `<p class="hint">保存したメモは家族全員で見られます（${state.memos.length}件）</p>
            <ul class="memo-grid">${state.memos
              .map(
                (m) => `<li><button type="button" class="memo" data-memo-open="${m.id}" data-focus="memo-${m.id}" aria-label="${esc(m.title || '題名なし')}（${formatDate(m.createdAt)}）を大きく表示">
                  ${memoThumb(m)}<span class="memo-missing" aria-hidden="true">電波が戻ると表示できます</span>
                  <span class="cap"><b>${m.title ? esc(m.title) : '（題名なし）'}</b><small>${formatDate(m.createdAt)}${m.createdBy ? `・${esc(m.createdBy)}` : ''}</small></span></button></li>`,
              )
              .join('')}</ul>`
          : `<div class="empty">${emptyArt('hitode')}<p>メモはまだありません</p><p class="small">レシピやチラシのスクショを保存できます</p></div>`
    }`;

const addIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg>';

// ホームのいちばん下の「メモ」のカード。件数と最近の3枚
const homeMemoCard = () => `<a class="home-memo" href="#memo"><span><b>メモ</b><small>${state.memos.length}件${state.memos.length ? '・最近のスクショ' : '・スクショを保存できます'}</small></span>
    <span class="thumbs" aria-hidden="true">${state.memos.slice(0, 3).map((m) => memoThumb(m, 'memo-thumb')).join('')}</span></a>`;

const pencilIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';

const allView = () => `${crumb('一覧表')}<h1>一覧表</h1>
    <div class="add search-box">
      <label for="fSearch">品名・お店で探す</label>
      <input class="search" id="fSearch" data-focus="fSearch" type="search" placeholder="品名・お店で探す" autocomplete="off" enterkeyhint="search" value="${esc(state.allQuery)}">
      <div id="suggestArea"></div>
    </div>
    <div id="allArea"></div>`;

// 入力欄の値と状態がずれたとき（追加の成功・失敗で書き換えたとき）だけ値を入れ直す
const syncForm = () => {
  const n = document.querySelector<HTMLInputElement>('#fName');
  if (n) {
    const st = $<HTMLInputElement>('#fStore');
    if (n.value !== state.draft.name) n.value = state.draft.name;
    if (st.value !== state.draft.store) st.value = state.draft.store;
    const b = $<HTMLButtonElement>('#fBtn');
    b.disabled = !state.draft.name.trim();
    $('#fErr').textContent = state.addError;
  }
  const f = document.querySelector<HTMLInputElement>('#fSearch');
  if (f && f.value !== state.allQuery) f.value = state.allQuery;
};

const noticeView = (title: string, body: string, button?: { action: string; label: string }) =>
  `${header()}<div class="notice" role="alert">${emptyArt('oni')}
    <p><b>${title}</b></p><p class="small">${body}</p>
    ${button ? `<button type="button" class="pill" data-action="${button.action}">${button.label}</button>` : ''}</div>`;

const captureFocus = () => {
  const el = document.activeElement as HTMLElement | null;
  const key = el?.dataset?.focus;
  if (!key) return null;
  const input = el instanceof HTMLInputElement && el.type !== 'checkbox' ? el : null;
  // 行のボタンなら、描き直しで消えたときの代わりの行き先を探せるよう、並び順を覚えておく
  const order = key.startsWith('move-') ? [...document.querySelectorAll<HTMLElement>('[data-move]')].map((b) => b.dataset.move!) : [];
  return { key, start: input?.selectionStart ?? null, end: input?.selectionEnd ?? null, order };
};

// フォーカスのある要素が、画面の上や、下の固定タブ・表示中の通知に隠れていたら、隠れた分だけスクロールする
const ensureVisible = (el: Element | null) => {
  if (!(el instanceof HTMLElement) || !$('#screen').contains(el)) return;
  // 削除の帯は画面に固定されていて、スクロールしても位置が変わらないので動かさない
  const bar = document.querySelector<HTMLElement>('#delbar');
  if (bar?.contains(el)) return;
  const r = el.getBoundingClientRect();
  const tabbar = document.querySelector<HTMLElement>('#tabbar');
  const toast = document.querySelector<HTMLElement>('#toast.show');
  const bottom = Math.min(
    window.innerHeight,
    tabbar && !tabbar.hidden ? tabbar.getBoundingClientRect().top : Infinity,
    toast ? toast.getBoundingClientRect().top : Infinity,
    bar ? bar.getBoundingClientRect().top : Infinity,
  );
  const gap = 12;
  if (r.top < gap) window.scrollBy(0, r.top - gap);
  else if (r.bottom > bottom - gap) window.scrollBy(0, r.bottom - (bottom - gap));
};

const restoreFocus = (f: ReturnType<typeof captureFocus>) => {
  if (!f) return;
  let el = document.querySelector<HTMLElement>(`[data-focus="${f.key}"]`);
  // 描き直しで候補や行が消えたら、品名の欄（一覧表では検索欄）へ戻す
  if (!el && /^(sug|sel)-/.test(f.key)) el = document.querySelector<HTMLElement>('#fName, #fSearch');
  if (!el && f.key.startsWith('ssug-')) el = document.querySelector<HTMLElement>('#fStore');
  // 家族の操作や読み直しで選択が0件になり、削除の帯が消えたら、一覧表の検索欄へ戻す
  if (!el && (f.key === 'delBtn' || f.key === 'clearSel' || f.key.startsWith('edit-'))) el = document.querySelector<HTMLElement>('#fSearch');
  // 行が消えたら（家族の操作や読み直しで）、押せる隣の行（次、無ければ前）、それも無ければ見出しか品名の欄へ
  if (!el && f.key.startsWith('move-')) {
    const i = f.order.indexOf(f.key.slice(5));
    const enabled = (id: string) => {
      const b = document.querySelector<HTMLButtonElement>(`[data-move="${id}"]`);
      return b && !b.disabled ? b : null;
    };
    el = f.order.slice(i + 1).map(enabled).find(Boolean) ?? f.order.slice(0, Math.max(i, 0)).reverse().map(enabled).find(Boolean)
      ?? document.querySelector<HTMLElement>(`[data-focus="${focusFallbackKey()}"]`);
  }
  // 同じ要素が残っているなら触らない（変換中の入力でカーソルを動かすと変換が途切れるため）
  if (!el || el === document.activeElement) return;
  if ((el as HTMLButtonElement).disabled) return;
  el.focus({ preventScroll: true });
  if (el instanceof HTMLInputElement && f.start !== null) el.setSelectionRange(f.start, f.end);
  // 描き直しで並びが変わり、戻した先が画面の外に出たときだけ、見える位置まで動かす（下のタブに隠れる分は CSS の scroll-margin で避ける）
  ensureVisible(el);
};

function render() {
  const screen = $('#screen');
  const focus = captureFocus();
  const ready = state.phase === 'ready';
  $('#tabbar').hidden = !ready;
  // ログイン切れなどの案内を出すときは、開いているメモの画面を閉じる（案内を操作できるように）
  if (!ready && (sheet.open || viewer.open || memoConfirm.open)) closeMemoDialogs();
  // 編集の画面を閉じたときは、描き終えた後に案内へフォーカスを移す
  const focusNotice = !ready && itemEdit.open;
  if (focusNotice) closeItemEdit();

  if (state.phase === 'loading') screen.innerHTML = `${header()}<div class="loading">${drawCharacter('iruka', { className: 'art hop' })}<p>読み込み中…</p></div>`;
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
  else if (state.view === 'memo') screen.innerHTML = memoView();
  else {
    // 同じ画面のままなら入力欄の要素は残す（変換中の入力やカーソル位置を保つため）
    const shell = `${state.phase}:${state.view}`;
    if (screen.dataset.shell !== shell) screen.innerHTML = state.view === 'all' ? allView() : listView(state.view);
    if (state.view === 'all') $('#allArea').innerHTML = allArea();
    else $('#listArea').innerHTML = listArea(state.view);
    $('#suggestArea').innerHTML = suggestArea();
    syncForm();
  }
  screen.dataset.shell = ready && state.view !== 'home' && state.view !== 'memo' ? `${state.phase}:${state.view}` : '';
  const ua = document.querySelector<HTMLElement>('#unsentArea');
  if (ua) ua.innerHTML = ready ? unsentBlock() : '';
  syncDeleteBar();
  if (ready) hydrateMemoImages();

  document.querySelectorAll<HTMLAnchorElement>('#tabbar a').forEach((a) => {
    if (a.dataset.view === state.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (focusNotice) screen.focus();
  else restoreFocus(focus);
  announce();
}

const pickSuggestion = (id: number) => {
  const item = findItem(id);
  if (!item) return;
  state.suggestClosed = true;
  if (state.view === 'all') {
    // 先に対象を変えてから描き直し、前に目立たせていた行の表示を外す
    const flash = { id, until: Date.now() + 2000 };
    state.flash = flash;
    render();
    const row = document.getElementById(`row-${id}`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => {
      if (state.flash !== flash) return;
      state.flash = null;
      document.getElementById(`row-${id}`)?.classList.remove('flash');
    }, 2000);
    row.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
    // 色だけに頼らず、移動したことを読み上げで伝える
    say(`「${item.name}」の位置に移動しました`);
    return;
  }
  state.draft = { name: item.name, store: item.store ?? '' };
  state.addError = '';
  render();
  const btn = $<HTMLButtonElement>('#fBtn');
  // 別の追加の送信中で追加ボタンが押せないときは、品名の欄へ
  (btn.disabled ? $<HTMLInputElement>('#fName') : btn).focus();
};

const pickStore = (name: string) => {
  state.draft.store = name;
  state.suggestClosed = true;
  render();
  const btn = $<HTMLButtonElement>('#fBtn');
  // 品名が入っていて追加できるなら追加ボタンへ。品名が空、または送信中で押せないときは品名の欄へ
  (btn.disabled ? $<HTMLInputElement>('#fName') : btn).focus();
};

// ---- イベント ----

const screen = $('#screen');

screen.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const move = target.closest<HTMLElement>('[data-move]');
  if (move) {
    const id = Number(move.dataset.move);
    const item = findItem(id);
    if (item) setStatus(id, item.status === 'buy' ? 'stock' : 'buy', true);
    return;
  }
  const editBtn = target.closest<HTMLElement>('[data-edit]');
  if (editBtn) {
    openItemEdit(Number(editBtn.dataset.edit));
    return;
  }
  const memoBtn = target.closest<HTMLElement>('[data-memo-open]');
  if (memoBtn) {
    openMemoViewer(Number(memoBtn.dataset.memoOpen));
    return;
  }
  const sug = target.closest<HTMLElement>('[data-sug]');
  if (sug) {
    pickSuggestion(Number(sug.dataset.sug));
    return;
  }
  const storeSug = target.closest<HTMLElement>('[data-store-sug]');
  if (storeSug) {
    pickStore(storeSug.dataset.storeSug ?? '');
    return;
  }
  const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
  if (action === 'howto') {
    state.howtoOpen = !state.howtoOpen;
    render();
  } else if (action === 'reload') {
    void reload();
  } else if (action === 'addMemo') {
    if (memoOffline()) {
      showToast('電波が戻ってから保存できます', { error: true });
      return;
    }
    $<HTMLInputElement>('#memoFile').click();
  } else if (action === 'unsent') {
    state.unsentOpen = !state.unsentOpen;
    render();
  } else if (action === 'sendNow') {
    // 待ち時間を飛ばして、すぐ送り直す
    failures = 0;
    clearTimeout(retryTimer);
    pump();
    void reload();
    if (state.offline) showToast('まだ電波がないかもしれません。つながったら自動で送ります');
  } else if (action === 'relogin') {
    location.reload();
  } else if (action === 'clearSelection') {
    if (state.deleting) return;
    state.selected.clear();
    render();
    // 押したボタンは帯ごと消えるので、検索欄へ移す
    $<HTMLInputElement>('#fSearch').focus();
  } else if (action === 'delete') {
    if (!canDelete()) return;
    const names = state.items.filter((x) => state.selected.has(x.id)).map((x) => esc(x.name));
    $('#confirmMsg').innerHTML = `次の${names.length}件を削除します。元に戻せません。<br><b>${names.join('、')}</b>`;
    $<HTMLDialogElement>('#confirm').showModal();
    $('#confirmNo').focus();
  }
});

// 入力のたびに描き直すのは候補の欄だけ（一覧は作り直さない）
const renderSuggestOnly = () => {
  $('#suggestArea').innerHTML = suggestArea();
  syncForm();
  announce();
};

screen.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === 'fName') {
    state.draft.name = t.value;
    state.addError = '';
    state.activeField = 'name';
    state.suggestClosed = false;
    renderSuggestOnly();
  } else if (t.id === 'fStore') {
    state.draft.store = t.value;
    state.activeField = 'store';
    state.suggestClosed = false;
    renderSuggestOnly();
  } else if (t.id === 'fSearch') {
    state.allQuery = t.value;
    state.suggestClosed = false;
    renderSuggestOnly();
  }
});

// 一覧のチェックボックスへキーボードで移ったとき、下の帯やタブに隠れていたら見える位置まで動かす
screen.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement;
  if (t.dataset.sel || t.dataset.edit) ensureVisible(t);
});

// 品名の欄とお店の欄を行き来したら、その欄の候補に入れ替える。閉じた後は、行き来しただけでは開かない
screen.addEventListener('focusin', (e) => {
  const id = (e.target as HTMLElement).id;
  const field = id === 'fName' ? 'name' : id === 'fStore' ? 'store' : null;
  if (!field || state.activeField === field) return;
  state.activeField = field;
  renderSuggestOnly();
});

screen.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.view !== 'buy' && state.view !== 'stock') return;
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

// 一覧表の検索欄で Enter を押しても何もしない（フォームではないが、念のため送信を防ぐ）
screen.addEventListener('keydown', (e) => {
  // 日本語の変換中は、矢印キーや Esc・Enter を変換の操作に使うので触らない
  if (e.isComposing || e.keyCode === 229) return;
  const t = e.target as HTMLElement;
  const isInput = t.id === 'fName' || t.id === 'fStore' || t.id === 'fSearch';
  if (t.id === 'fSearch' && e.key === 'Enter') e.preventDefault();
  if (!isInput && !t.dataset.sug && t.dataset.storeSug === undefined) return;
  const field = document.querySelector<HTMLInputElement>(state.view === 'all' ? '#fSearch' : storeMode() ? '#fStore' : '#fName');
  const sugs = [...document.querySelectorAll<HTMLElement>('[data-sug], [data-store-sug]')];
  if (e.key === 'Escape' && suggestionsOpen()) {
    e.preventDefault();
    state.suggestClosed = true;
    render();
    field?.focus();
  } else if (e.key === 'ArrowDown') {
    const i = isInput ? -1 : sugs.indexOf(t);
    const next = sugs[i + 1];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  } else if (e.key === 'ArrowUp' && !isInput) {
    e.preventDefault();
    const i = sugs.indexOf(t);
    (sugs[i - 1] ?? field)?.focus();
  }
});

const dialog = $<HTMLDialogElement>('#confirm');
$('#confirmNo').addEventListener('click', () => dialog.close());
$('#confirmYes').addEventListener('click', () => {
  dialog.close();
  deleteSelected();
});
// ブラウザ自身が閉じた後にフォーカスを戻す処理と競合しないよう、その後で戻す
dialog.addEventListener('close', () => {
  setTimeout(() => {
    const del = document.querySelector<HTMLButtonElement>('[data-action="delete"]');
    if (del && !del.disabled) del.focus();
  }, 0);
});

// ---- 品物の編集 ----

const itemEdit = $<HTMLDialogElement>('#itemEdit');
// baseline: 「変更なし」の判断に使う、最後にサーバから分かった値。保存の結果が分からなくなったら null（必ず送る）
let editing: { id: number; baseline: { name: string; store: string } | null; saving: boolean } | null = null;
// 保存の結果が分からない品物。画面を閉じて開き直しても、一覧を読み直せるまでは「変更なし」と判断しない
const editUnknownIds = new Set<number>();

// 編集は、電波があり、未送信の操作も削除の送信も無いときだけ（同じ品名のぶつかりをその場で知らせられるように）
const canEdit = (id: number) => {
  const item = findItem(id);
  return !!item && canDelete() && !state.deleting && !isBusy(item) && id > 0;
};

const setEditMsg = (msg: string) => {
  $('#eMsg').textContent = msg;
};
const setEditSaving = (saving: boolean) => {
  if (editing) editing.saving = saving;
  $<HTMLButtonElement>('#eSave').disabled = saving;
  $<HTMLButtonElement>('#eCancel').disabled = saving;
  $('#eSave').textContent = saving ? '保存中…' : '保存';
};

const openItemEdit = (id: number) => {
  const item = findItem(id);
  if (!item) return;
  if (!canEdit(id)) {
    showToast('電波が戻って、未送信の操作を送り終えてから編集できます', { error: true });
    return;
  }
  const base = state.base.find((x) => x.id === id) ?? item;
  editing = { id, baseline: editUnknownIds.has(id) ? null : { name: base.name, store: base.store ?? '' }, saving: false };
  $<HTMLInputElement>('#eName').value = item.name;
  $<HTMLInputElement>('#eStore').value = item.store ?? '';
  $('#eStores').innerHTML = listStores(state.items).map((s) => `<option value="${esc(s.name)}"></option>`).join('');
  setEditMsg('');
  setEditSaving(false);
  itemEdit.showModal();
  $<HTMLInputElement>('#eName').focus();
};

// どの方法で閉じても、作り直された「編集」ボタンへ戻す。品物が無くなっていたら検索欄へ
const closeItemEdit = () => {
  const id = editing?.id;
  editing = null;
  setEditSaving(false);
  if (itemEdit.open) itemEdit.close();
  if (id === undefined || state.phase !== 'ready') return;
  (document.querySelector<HTMLElement>(`[data-focus="edit-${id}"]`) ?? document.querySelector<HTMLElement>('#fSearch'))?.focus();
};

// 一覧を読み直せたら、比べる値を最新にする（入力欄はそのまま）。編集中の品物を家族が削除していたら閉じて知らせる
const refreshEditBaseline = () => {
  editUnknownIds.clear();
  if (!editing || editing.saving) return;
  const base = state.base.find((x) => x.id === editing!.id);
  if (!base) {
    closeItemEdit();
    showToast('この品物は削除されています', { error: true });
    return;
  }
  editing.baseline = { name: base.name, store: base.store ?? '' };
};

const saveItemEdit = () => {
  const e = editing;
  if (!e || e.saving) return;
  const name = $<HTMLInputElement>('#eName').value.trim();
  const store = $<HTMLInputElement>('#eStore').value.trim();
  if (!name) return setEditMsg('品名を入力してください');
  if (charLength(name) > LIMITS.nameMax) return setEditMsg(`品名は${LIMITS.nameMax}文字以内で入力してください`);
  if (charLength(store) > LIMITS.storeMax) return setEditMsg(`お店は${LIMITS.storeMax}文字以内で入力してください`);
  if (e.baseline && e.baseline.name === name && e.baseline.store === store) {
    closeItemEdit();
    return;
  }
  if (!canEdit(e.id)) return setEditMsg('電波が戻って、未送信の操作を送り終えてから保存できます');
  setEditMsg('');
  setEditSaving(true);
  // 品物のほかの書き込みと同じ列で送る（保存の前に始めた一覧の読み込みで、古い値に戻らないように）
  enqueueWrite(async () => {
    const r = await request<{ item: Item }>('PATCH', `/api/items/${e.id}`, { name, store: store || null });
    const current = editing === e;
    if (current) setEditSaving(false);
    if (r.kind === 'ok') {
      putBase(r.data.item);
      recompute();
      render();
      if (current) closeItemEdit();
      showToast(`「${r.data.item.name}」を保存しました`);
      return;
    }
    if (r.kind === 'expired' || (r.kind === 'error' && r.code === 'not_member')) {
      if (itemEdit.open) closeItemEdit();
      handleFailure(r, () => {});
      $('#screen').focus();
      return;
    }
    if (r.kind === 'unknown') {
      editUnknownIds.add(e.id);
      if (current) {
        e.baseline = null;
        setEditMsg('保存できたか確認できませんでした。電波を確かめて、もう一度保存してください');
      }
      reloadWanted = true;
      return;
    }
    if (r.code === 'not_found') {
      if (current) closeItemEdit();
      showToast(r.message, { error: true });
      reloadWanted = true;
      return;
    }
    if (current) setEditMsg(r.message);
  });
};

$('#eSave').addEventListener('click', saveItemEdit);
$('#eCancel').addEventListener('click', closeItemEdit);
itemEdit.addEventListener('cancel', (ev) => {
  ev.preventDefault();
  if (!editing?.saving) closeItemEdit();
});
for (const id of ['#eName', '#eStore']) {
  $(id).addEventListener('keydown', (ev) => {
    const k = ev as KeyboardEvent;
    if (k.key === 'Enter' && !k.isComposing && k.keyCode !== 229) {
      ev.preventDefault();
      saveItemEdit();
    }
  });
}

// ---- スクショメモの追加・表示・題名・削除 ----

const sheet = $<HTMLDialogElement>('#memoSheet');
const viewer = $<HTMLDialogElement>('#memoViewer');
const memoConfirm = $<HTMLDialogElement>('#memoConfirm');
// 開いている追加・題名の変更の内容。cid は、送り直しても同じメモになるよう、同じ操作の間は変えない
let draftMemo: { mode: 'add'; blob: Blob; cid: string; previewUrl: string } | { mode: 'rename'; id: number } | null = null;
let viewingId: number | null = null;
let memoSaving = false;

const setSheetMsg = (msg: string) => {
  $('#memoSheetMsg').textContent = msg;
};
const closeSheet = () => {
  if (draftMemo?.mode === 'add') URL.revokeObjectURL(draftMemo.previewUrl);
  draftMemo = null;
  memoSaving = false;
  $<HTMLButtonElement>('#memoCancel').disabled = false;
  if (sheet.open) sheet.close();
};

// ログインが切れたときなどに、開いているメモの画面をすべて閉じる。表示していた画像も外す
const closeMemoDialogs = () => {
  closeSheet();
  if (memoConfirm.open) memoConfirm.close();
  viewingId = null;
  $<HTMLImageElement>('#memoViewerImg').removeAttribute('src');
  if (viewer.open) viewer.close();
};

$<HTMLInputElement>('#memoFile').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let resized: Awaited<ReturnType<typeof resizeImage>>;
  try {
    resized = await resizeImage(file);
  } catch {
    showToast('この画像は読み込めませんでした', { error: true });
    return;
  }
  draftMemo = { mode: 'add', blob: resized.blob, cid: newCid(), previewUrl: URL.createObjectURL(resized.blob) };
  $('#memoSheetTitle').textContent = 'メモを追加';
  const preview = $<HTMLImageElement>('#memoPreview');
  preview.hidden = false;
  preview.src = draftMemo.previewUrl;
  $<HTMLInputElement>('#memoTitle').value = '';
  $('#memoSave').textContent = '保存';
  setSheetMsg('');
  sheet.showModal();
  $<HTMLInputElement>('#memoTitle').focus();
});

const openRename = (id: number) => {
  const m = state.memos.find((x) => x.id === id);
  if (!m) return;
  if (memoOffline()) {
    showToast('電波が戻ってから保存できます', { error: true });
    return;
  }
  draftMemo = { mode: 'rename', id };
  $('#memoSheetTitle').textContent = '題名を変える';
  $<HTMLImageElement>('#memoPreview').hidden = true;
  $<HTMLInputElement>('#memoTitle').value = m.title;
  $('#memoSave').textContent = '保存';
  setSheetMsg('');
  sheet.showModal();
  $<HTMLInputElement>('#memoTitle').focus();
};

const saveMemo = async () => {
  if (!draftMemo || memoSaving) return;
  const title = $<HTMLInputElement>('#memoTitle').value.trim();
  if (charLength(title) > LIMITS.memoTitleMax) {
    setSheetMsg(`題名は${LIMITS.memoTitleMax}文字以内で入力してください`);
    return;
  }
  memoSaving = true;
  const btn = $<HTMLButtonElement>('#memoSave');
  // 保存中は閉じられないようにする（閉じた後に結果が届いて、次の入力を壊さないため）
  btn.disabled = true;
  $<HTMLButtonElement>('#memoCancel').disabled = true;
  btn.textContent = '保存中…';
  setSheetMsg('');
  const d = draftMemo;
  const gen = memoGen;
  const household = memoHousehold;
  memoWriteStart();
  const r = d.mode === 'add'
    ? await request<{ memo: Memo }>('POST', `/api/memos?${new URLSearchParams({ cid: d.cid, title })}`, { raw: d.blob, type: 'image/jpeg' }, 30_000)
    : await request<{ memo: Memo }>('PATCH', `/api/memos/${d.id}`, { title });
  // 結果を待つ間に閉じられた（ログイン切れなどで）なら、入力の画面には触らない
  const current = draftMemo === d;
  if (current) {
    memoSaving = false;
    btn.disabled = false;
    $<HTMLButtonElement>('#memoCancel').disabled = false;
    btn.textContent = '保存';
  }
  // 保存している間に世帯が変わった・ログインが切れたなら、結果は今の画面に反映しない
  if (gen !== memoGen || household !== memoHousehold) {
    memoWriteEnd();
    return;
  }
  if (r.kind === 'ok') {
    const memo = r.data.memo;
    state.memos = [memo, ...state.memos.filter((x) => x.id !== memo.id)].sort((a, b) => b.id - a.id);
    if (household !== null) saveMemoList(household, state.memos);
    if (current) closeSheet();
    if (viewer.open && viewingId === memo.id) $('#memoViewerTitle').textContent = memo.title || '（題名なし）';
    render();
    showToast(d.mode === 'add' ? 'メモを保存しました' : '題名を変えました');
    memoWriteEnd();
    return;
  }
  memoWriteEnd();
  if (r.kind === 'expired' || (r.kind === 'error' && r.code === 'not_member')) {
    await memoAuthFailure(r.kind === 'expired' ? 'expired' : 'not_member', r.kind === 'error' ? r.email : undefined);
    return;
  }
  if (!current) return;
  if (r.kind === 'unknown') {
    // 保存できたかどうか分からない。入力は残し、同じ cid で送り直せるようにする
    setSheetMsg('保存できたか確認できませんでした。電波を確かめて、もう一度保存してください');
    btn.textContent = 'もう一度保存';
    return;
  }
  if (r.code === 'gone' && d.mode === 'add') d.cid = newCid();
  setSheetMsg(r.message);
};

$('#memoSave').addEventListener('click', () => void saveMemo());
$('#memoCancel').addEventListener('click', closeSheet);
// 保存中は Esc でも閉じない
sheet.addEventListener('cancel', (e) => {
  if (memoSaving) e.preventDefault();
});
sheet.addEventListener('close', () => {
  if (draftMemo) closeSheet();
});
$('#memoTitle').addEventListener('keydown', (e) => {
  if ((e as KeyboardEvent).key === 'Enter' && !(e as KeyboardEvent).isComposing) {
    e.preventDefault();
    void saveMemo();
  }
});

const showViewerGone = () => {
  $<HTMLImageElement>('#memoViewerImg').removeAttribute('src');
  $('#memoViewerMsg').textContent = 'このメモは削除されています';
};

// 大きく表示する画像を読む。開いたときと、電波が戻ったとき・アプリを前に出したときに呼ぶ
const loadViewerImage = async (id: number) => {
  const img = $<HTMLImageElement>('#memoViewerImg');
  const me = await meReady;
  if (!me || viewingId !== id) return;
  const r = await loadMemoImage(me.householdId, id, memoOffline());
  if (viewingId !== id) return;
  if (r.kind === 'ok') {
    $('#memoViewerMsg').textContent = '';
    img.onerror = () => {
      $('#memoViewerMsg').textContent = 'この画像は表示できません';
    };
    img.src = r.url;
  } else if (r.kind === 'missing') {
    if (!img.getAttribute('src')) $('#memoViewerMsg').textContent = '電波が戻ると表示できます';
  } else if (r.kind === 'gone' || r.kind === 'stale') {
    showViewerGone();
    if (r.kind === 'gone') void loadMemos();
  } else if (r.kind === 'expired' || r.kind === 'not_member') {
    await memoAuthFailure(r.kind);
  }
};

const openMemoViewer = (id: number) => {
  const m = state.memos.find((x) => x.id === id);
  if (!m) return;
  viewingId = id;
  $('#memoViewerTitle').textContent = m.title || '（題名なし）';
  const img = $<HTMLImageElement>('#memoViewerImg');
  img.removeAttribute('src');
  img.alt = m.title || 'メモの画像';
  $('#memoViewerMsg').textContent = '';
  viewer.showModal();
  void loadViewerImage(id);
};

$('#memoViewerClose').addEventListener('click', () => viewer.close());
viewer.addEventListener('close', () => {
  const id = viewingId;
  viewingId = null;
  // 開く前に押したメモへフォーカスを戻す
  if (id !== null) document.querySelector<HTMLElement>(`[data-memo-open="${id}"]`)?.focus();
});
$('#memoRename').addEventListener('click', () => {
  if (viewingId !== null) openRename(viewingId);
});
$('#memoDelete').addEventListener('click', () => {
  if (memoOffline()) {
    showToast('電波が戻ってから削除できます', { error: true });
    return;
  }
  memoConfirm.showModal();
  $('#memoConfirmNo').focus();
});
$('#memoConfirmNo').addEventListener('click', () => memoConfirm.close());
$('#memoConfirmYes').addEventListener('click', async () => {
  memoConfirm.close();
  const id = viewingId;
  if (id === null) return;
  memoWriteStart();
  const r = await request<{ deleted: number }>('DELETE', `/api/memos/${id}`, {});
  if (r.kind === 'ok' || (r.kind === 'error' && r.code === 'not_found')) {
    state.memos = state.memos.filter((x) => x.id !== id);
    if (viewingId === id) viewer.close();
    render();
    showToast(r.kind === 'ok' ? 'メモを削除しました' : 'このメモは既に削除されていました');
    const me = await meReady;
    if (me && memoHousehold === me.householdId) {
      saveMemoList(me.householdId, state.memos);
      void pruneMemoImages(me.householdId, state.memos);
    }
    memoWriteEnd();
    return;
  }
  memoWriteEnd();
  if (r.kind === 'expired' || (r.kind === 'error' && r.code === 'not_member')) {
    await memoAuthFailure(r.kind === 'expired' ? 'expired' : 'not_member', r.kind === 'error' ? r.email : undefined);
    return;
  }
  showToast(r.kind === 'unknown' ? '削除できたか確認できませんでした。一覧を読み直しました' : r.message, { error: true });
});

window.addEventListener('hashchange', () => {
  state.view = viewFromHash();
  state.selected.clear();
  state.addError = '';
  state.draft.name = '';
  state.allQuery = '';
  // 画面を切り替えたら候補は閉じる。残っているお店の欄の入力からは開かず、次に入力したときに開く
  state.suggestClosed = true;
  state.activeField = 'name';
  if (state.restoreOnArrive) {
    const { name, store, error } = state.restoreOnArrive;
    state.draft = { name, store };
    state.addError = error;
    state.suggestClosed = true;
    state.restoreOnArrive = null;
  }
  lastAnnounced = '';
  $('#sr').textContent = '';
  render();
  window.scrollTo(0, 0);
  screen.focus({ preventScroll: true });
  if (state.view === 'memo' && state.phase === 'ready') void loadMemos();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.phase === 'ready') {
    void reload();
    pump();
    // 世帯を確かめ直して、メモも読み直す（圏外の表示を解除し、家族の変更を反映する）
    meReady = refreshMe();
    void loadMemos();
    if (viewingId !== null) void loadViewerImage(viewingId);
  }
});
// 電波が戻った合図。来ないこともあるので、送り直しの間隔（retryDelay）でも試す
window.addEventListener('online', () => {
  failures = 0;
  clearTimeout(retryTimer);
  pump();
  void reload();
  meReady = refreshMe();
  void loadMemos();
  if (viewingId !== null) void loadViewerImage(viewingId);
});

// ---- 起動 ----

// 画面の上の帯の色。iPhone はこの色をページの上の部分にぼかして重ねるので、いちばん上にいる間はページの地の色と同じにして
// ロゴの上がもやっと見えないようにし、スクロールしたときだけ帯の色にして、下に流れる文字と見分けやすくする
const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
const syncThemeColor = () => {
  const color = window.scrollY > 4 ? '#ebe4c9' : '#fff9f4';
  if (themeMeta && themeMeta.content !== color) themeMeta.content = color;
};
window.addEventListener('scroll', syncThemeColor, { passive: true });
window.addEventListener('hashchange', syncThemeColor);
syncThemeColor();

installCharacterSymbols();
// タブの絵。選んでいる画面だけ後ろの色の丸が出る（CSS の .acc）
document.querySelectorAll<HTMLElement>('[data-ch]').forEach((el) => {
  el.outerHTML = drawCharacter(el.dataset.ch as CharacterKey, { bold: 2, back: el.dataset.chBack });
});
state.view = viewFromHash();
render();
meReady = refreshMe();
void loadMemos();
void reload();

// 圏外でも開けるよう、画面のファイルを端末に保存する（public/sw.js）。使えない環境では何もしない
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.error(e));
  });
}
