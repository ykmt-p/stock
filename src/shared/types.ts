export type Status = 'stock' | 'buy';

export interface Item {
  id: number;
  name: string;
  store: string | null;
  status: Status;
  seq: number;
  updatedAt: string;
}

export interface Me {
  email: string;
  displayName: string;
  // 端末に残すデータ（メモの画像など）を世帯ごとに分けるのに使う
  householdId: number;
  householdName: string;
}

export interface Memo {
  id: number;
  title: string;
  width: number;
  height: number;
  createdBy: string;
  createdAt: string;
}

export type ErrorCode =
  | 'unauthenticated'
  | 'not_member'
  | 'invalid_input'
  | 'not_found'
  | 'unsupported_media_type'
  | 'too_large'
  | 'limit_reached'
  | 'busy'
  | 'gone'
  | 'duplicate'
  | 'forbidden_origin'
  | 'internal';

export interface ErrorBody {
  error: { code: ErrorCode; message: string; email?: string };
}

export const LIMITS = {
  nameMax: 50,
  storeMax: 30,
  deleteMax: 100,
  memoTitleMax: 40,
  // 端末で縮めた画像（長い辺 1600px・JPEG）は数百KB。直接送られる大きなものを断るための上限
  memoMaxBytes: 2 * 1024 * 1024,
  memoMaxCount: 300,
  memoMaxSide: 4000,
  memoResizeSide: 1600,
} as const;

export const charLength = (s: string): number => [...s].length;

// 「ﾐﾙｸ」と「ミルク」、「Ａ4」と「a4」を同じ品物とみなすための比較用の値
export const toNameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase();
