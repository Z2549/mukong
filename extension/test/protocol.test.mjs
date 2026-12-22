import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PORT, clamp, formatTime, normalizeAction, parseServerAddress, speakTime } from '../lib/protocol.js';

test('parseServerAddress：裸 IP、带端口、URL、主机名', () => {
  assert.deepEqual(parseServerAddress('192.168.1.23'), {
    host: '192.168.1.23',
    port: DEFAULT_PORT,
    url: 'ws://192.168.1.23:8765/ws',
  });
  assert.deepEqual(parseServerAddress('  192.168.1.23:9000 '), {
    host: '192.168.1.23',
    port: 9000,
    url: 'ws://192.168.1.23:9000/ws',
  });
  assert.deepEqual(parseServerAddress('ws://192.168.1.8:8765/ws'), {
    host: '192.168.1.8',
    port: 8765,
    url: 'ws://192.168.1.8:8765/ws',
  });
  assert.equal(parseServerAddress('my-phone.local:8765').host, 'my-phone.local');
  assert.equal(parseServerAddress('http://192.168.1.8:8765/').url, 'ws://192.168.1.8:8765/ws');
});

test('parseServerAddress：拒绝非法地址', () => {
  for (const bad of [
    '',
    '   ',
    '192.168.1.256',
    '192.168.01.2',
    '192.168.1.2:0',
    '192.168.1.2:65536',
    '192.168.1.2:abc',
    '[fe80::1]:8765',
    'fe80::1',
    'bad host',
    '-bad.host',
    'a..b',
    '192.168.1.2:8765:1',
  ]) {
    assert.equal(parseServerAddress(bad), null, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('normalizeAction：合法命令与参数校验', () => {
  assert.deepEqual(normalizeAction({ action: 'play_pause' }), { action: 'play_pause' });
  assert.deepEqual(normalizeAction({ action: 'seek_rel', delta: -3.5 }), { action: 'seek_rel', delta: -3.5 });
  assert.deepEqual(normalizeAction({ action: 'seek_abs', position: '12.5' }), { action: 'seek_abs', position: 12.5 });
  assert.deepEqual(normalizeAction({ action: 'prev' }), { action: 'prev' });
  assert.deepEqual(normalizeAction({ action: 'next' }), { action: 'next' });
  assert.equal(normalizeAction({ action: 'seek_rel' }), null);
  assert.equal(normalizeAction({ action: 'seek_rel', delta: 'abc' }), null);
  assert.equal(normalizeAction({ action: 'seek_abs', position: null }), null);
  assert.equal(normalizeAction({ action: 'seek_abs', position: Infinity }), null);
  assert.equal(normalizeAction({ action: 'format_disk' }), null);
  assert.equal(normalizeAction(null), null);
});

test('normalizeAction：volume_abs 音量参数校验与夹紧', () => {
  assert.deepEqual(normalizeAction({ action: 'volume_abs', level: 40 }), { action: 'volume_abs', level: 40 });
  assert.deepEqual(normalizeAction({ action: 'volume_abs', level: '65' }), { action: 'volume_abs', level: 65 });
  assert.deepEqual(normalizeAction({ action: 'volume_abs', level: 0 }), { action: 'volume_abs', level: 0 });
  assert.deepEqual(normalizeAction({ action: 'volume_abs', level: 120 }), { action: 'volume_abs', level: 100 });
  assert.deepEqual(normalizeAction({ action: 'volume_abs', level: -5 }), { action: 'volume_abs', level: 0 });
  for (const bad of [undefined, null, '', '  ', 'abc', true, false, NaN, Infinity, {}, []]) {
    assert.equal(normalizeAction({ action: 'volume_abs', level: bad }), null, `应拒绝 level=${JSON.stringify(bad)}`);
  }
  assert.equal(normalizeAction({ action: 'volume_abs' }), null);
});

test('clamp / formatTime / speakTime', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(65.9), '01:05');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(-1), '--:--');
  assert.equal(speakTime(75), '1 分 15 秒');
  assert.equal(speakTime(120), '2 分');
  assert.equal(speakTime(3720), '1 小时 2 分');
  assert.equal(speakTime(45), '45 秒');
});
