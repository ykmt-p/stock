export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  DEV_AUTH_EMAIL?: string;
}

export interface Member {
  email: string;
  displayName: string;
  householdId: number;
  householdName: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { member: Member };
};
