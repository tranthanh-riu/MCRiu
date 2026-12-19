import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInviteMessage } from '../frontend/src/utils/invite-message.js';

test('buildInviteMessage: ưu tiên playit, không có IP công cộng, Paper online-mode=true + whitelist', () => {
  const msg = buildInviteMessage({
    lang: 'vi',
    serverName: 'Survival Bạn Bè',
    mcVersion: '1.21.11',
    serverType: 'paper',
    playitAddress: 'cool-server.joinmc.link',
    lanAddress: '192.168.1.50',
    onlineMode: true,
    hasLoginPlugin: false,
    whitelistEnabled: true,
    requiresClientMods: false,
  });

  assert.ok(msg.includes('Survival Bạn Bè'));
  assert.ok(msg.includes('1.21.11'));
  assert.ok(msg.includes('cool-server.joinmc.link'));
  assert.equal(msg.includes('192.168.1.50'), false);
  assert.ok(msg.includes('Minecraft -> Multiplayer -> Add Server'));
  assert.ok(msg.includes('Cần acc Minecraft bản quyền.'));
  assert.ok(msg.includes('Báo chủ server tên Minecraft của bạn'));
  assert.equal(msg.includes('Server dùng mod'), false);
});

test('buildInviteMessage: chưa bật playit dùng IP LAN kèm ghi chú chung wifi, Fabric có mod & chế độ hỗn hợp', () => {
  const msg = buildInviteMessage({
    lang: 'vi',
    serverName: 'Fabric Modded',
    mcVersion: '1.21.4',
    serverType: 'fabric',
    playitAddress: null,
    lanAddress: '192.168.1.20:25566',
    onlineMode: false,
    hasLoginPlugin: true,
    whitelistEnabled: false,
    requiresClientMods: true,
  });

  assert.ok(msg.includes('192.168.1.20:25566'));
  assert.ok(msg.includes('chỉ vào được khi dùng chung wifi'));
  assert.ok(msg.includes('Acc crack vào được'));
  assert.ok(msg.includes('/register <mật khẩu>'));
  assert.ok(msg.includes('Server dùng mod, hỏi chủ server danh sách mod cần cài'));
  assert.equal(msg.includes('Whitelist:'), false);
});

test('buildInviteMessage: bản tiếng Anh đầy đủ và không bao giờ lộ IP công cộng', () => {
  const msg = buildInviteMessage({
    lang: 'en',
    serverName: 'Friends SMP',
    mcVersion: '1.21.4',
    serverType: 'fabric',
    playitAddress: null,
    lanAddress: '192.168.0.10',
    onlineMode: false,
    hasLoginPlugin: false,
    whitelistEnabled: true,
    requiresClientMods: false,
  });

  assert.ok(msg.includes('Friends SMP (Minecraft Java 1.21.4)'));
  assert.ok(msg.includes('192.168.0.10 (same Wi-Fi / LAN only)'));
  assert.ok(msg.includes('Cracked accounts allowed.'));
  assert.ok(msg.includes('Send your Minecraft username to the host'));
  assert.equal(msg.includes('uses mods'), false);
});
