import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getDb } from '../db/database.js';
import { getOrCreateJwtSecret } from '../config.js';

export interface AuthUser {
  id: number;
  username: string;
}

const JWT_SECRET = getOrCreateJwtSecret();

export function hasAnyUser(): boolean {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
  return row.count > 0;
}

export async function createInitialAdmin(username: string, password: string): Promise<{ user: AuthUser; token: string }> {
  if (hasAnyUser()) {
    throw new Error('Tài khoản quản trị đã được tạo trước đó.');
  }
  const cleanUser = username.trim();
  if (cleanUser.length < 3) {
    throw new Error('Tên đăng nhập phải có ít nhất 3 ký tự.');
  }
  if (password.length < 6) {
    throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
  }

  const hash = await bcrypt.hash(password, 10);
  const db = getDb();
  const result = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(cleanUser, hash);
  const user: AuthUser = { id: Number(result.lastInsertRowid), username: cleanUser };
  const token = signToken(user);
  return { user, token };
}

export async function login(username: string, password: string): Promise<{ user: AuthUser; token: string }> {
  const db = getDb();
  const row = db
    .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
    .get(username.trim()) as { id: number; username: string; password_hash: string } | undefined;

  if (!row) {
    throw new Error('Sai tên đăng nhập hoặc mật khẩu.');
  }
  const valid = await bcrypt.compare(password, row.password_hash);
  if (!valid) {
    throw new Error('Sai tên đăng nhập hoặc mật khẩu.');
  }
  const user: AuthUser = { id: row.id, username: row.username };
  const token = signToken(user);
  return { user, token };
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
}

export function verifyToken(token: string): AuthUser | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as unknown as { sub: number; username: string };
    return { id: Number(decoded.sub), username: decoded.username };
  } catch {
    return null;
  }
}
