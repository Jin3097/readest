export interface LoadOptions {
  path: string;
  experimental?: string[];
  [key: string]: unknown;
}

export interface QueryResult {
  rowsAffected: number;
  lastInsertId: number;
}

export declare class Database {
  path: string;
  static load(path: string | LoadOptions): Promise<Database>;
  execute(query: string, bindValues?: unknown[]): Promise<QueryResult>;
  select<T>(query: string, bindValues?: unknown[]): Promise<T>;
  batch(statements: string[]): Promise<void>;
  close(db?: string): Promise<boolean>;
}
