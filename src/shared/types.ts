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
  householdName: string;
}

export type ErrorCode =
  | 'unauthenticated'
  | 'not_member'
  | 'invalid_input'
  | 'not_found'
  | 'unsupported_media_type'
  | 'forbidden_origin'
  | 'internal';

export interface ErrorBody {
  error: { code: ErrorCode; message: string; email?: string };
}

export const LIMITS = {
  nameMax: 50,
  storeMax: 30,
  deleteMax: 100,
} as const;

export const charLength = (s: string): number => [...s].length;

// 「ﾐﾙｸ」と「ミルク」、「Ａ4」と「a4」を同じ品物とみなすための比較用の値
export const toNameKey = (name: string): string => name.normalize('NFKC').trim().toLowerCase();
