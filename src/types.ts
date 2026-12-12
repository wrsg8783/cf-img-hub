export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  S3_BUCKET: string;
  S3_ENDPOINT: string;
  S3_REGION: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  ADMIN_PASSWORD: string;
  GUEST_PASSWORD: string;
}

export type Role = 'guest' | 'user' | 'admin';

export interface Session {
  token: string;
  subject: string; // admin | guest | user:<id>
  role: Role;
  expires_at: number; // Unix 秒
}

export interface PhotoRow {
  id: number;
  object_key: string;
  thumb_key: string | null;
  filename: string;
  base_name: string;
  child: string | null;
  taken_date: string;
  ym: string;
  size: number;
  mime: string;
  uploaded_by: string;
  created_at: string;
  deleted_at: string | null;
}

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  disabled: number;
  created_at: string;
}