/** The one database call the service uses. Production passes a Postgres client; tests pass a small fake. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
