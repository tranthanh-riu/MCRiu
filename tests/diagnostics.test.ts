import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir } from '../backend/src/config.js';
import { buildDiagnosticReport, redact } from '../backend/src/services/diagnostics.js';

test('diagnostics: redact che khoá playit, CurseForge, webhook Discord, email và tên người dùng', () => {
  const user = os.userInfo().username;
  const input = [
    'secret_key = "aabbccddeeff00112233445566778899aabbccdd"',
    'cf $2a$10$abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUV',
    'hook https://discord.com/api/webhooks/123456/abcDEF-xyz',
    'mail someone@example.com',
    `path C:\\Users\\${user}\\AppData\\Roaming\\MCRiu`,
    'mod fabric-api-0.141.3+26.1.2.jar',
  ].join('\n');
  const out = redact(input);
  assert.ok(!out.includes('aabbccddeeff0011'));
  assert.ok(!out.includes('abcdefghijklmnopqrstuvwxyz'));
  assert.ok(!out.includes('abcDEF-xyz'));
  assert.ok(!out.includes('someone@example.com'));
  if (user.length >= 2) assert.ok(!out.includes(`\\Users\\${user}\\`));
  assert.ok(out.includes('fabric-api-0.141.3+26.1.2.jar'), 'tên mod phải giữ nguyên');
});

test('diagnostics: báo cáo chạy được khi chưa có server/playit và không lộ khoá', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-diag-test-'));
  const prev = process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
  process.env.PLAYIT_CONFIG_DIR_OVERRIDE = path.join(tmp, 'playit_gg');
  try {
    setDataDir(path.join(tmp, 'data'));
    const report = await buildDiagnosticReport({ appVersion: '9.9.9' });
    assert.match(report, /Phiên bản app: 9\.9\.9/);
    assert.match(report, /===== playit =====/);
    assert.match(report, /"linked": false/);
  } finally {
    if (prev === undefined) delete process.env.PLAYIT_CONFIG_DIR_OVERRIDE;
    else process.env.PLAYIT_CONFIG_DIR_OVERRIDE = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
