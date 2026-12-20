'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROTOCOL,
  encode,
  decode,
  discoveryRequest,
  isDiscoveryRequest,
  deviceReply,
  isDeviceReply,
  isValidCommand,
  clamp,
  formatTime,
} = require('../core/protocol');

test('协议编解码：合法 JSON 对象与非法输入', () => {
  assert.deepEqual(decode(encode({ type: 'ping', t: 1 })), { type: 'ping', t: 1 });
  assert.equal(decode('not json'), null);
  assert.equal(decode('[]'), null);
  assert.equal(decode('{"noType":1}'), null);
  const bufMsg = decode(Buffer.from('{"type":"hello"}'));
  assert.equal(bufMsg.type, 'hello');
});

test('设备发现报文', () => {
  const req = decode(discoveryRequest());
  assert.equal(isDiscoveryRequest(req), true);
  assert.equal(isDiscoveryRequest({ mukong: 0, type: 'discover' }), false);
  const reply = decode(
    deviceReply({ id: 'abc12345', name: 'DESKTOP-1', platform: 'windows', port: 8765, version: '1.0.0' })
  );
  assert.equal(isDeviceReply(reply), true);
  assert.equal(reply.port, 8765);
  assert.equal(reply.platform, 'windows');
  assert.equal(isDeviceReply({ ...reply, port: '8765' }), false);
});

test('命令合法性校验', () => {
  assert.equal(isValidCommand({ type: 'cmd', action: 'play_pause' }), true);
  assert.equal(isValidCommand({ type: 'cmd', action: 'seek_rel', delta: -10 }), true);
  assert.equal(isValidCommand({ type: 'cmd', action: 'seek_rel', delta: 'x' }), false);
  assert.equal(isValidCommand({ type: 'cmd', action: 'seek_abs', position: 12.5 }), true);
  assert.equal(isValidCommand({ type: 'cmd', action: 'seek_abs' }), false);
  assert.equal(isValidCommand({ type: 'cmd', action: 'prev' }), true);
  assert.equal(isValidCommand({ type: 'cmd', action: 'next' }), true);
  assert.equal(isValidCommand({ type: 'cmd', action: 'format_disk' }), false);
  assert.equal(isValidCommand({ type: 'state', action: 'prev' }), false);
});

test('工具函数：clamp 与 formatTime', () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(65.9), '01:05');
  assert.equal(formatTime(3600), '1:00:00');
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(NaN), '--:--');
  assert.equal(formatTime(-3), '--:--');
  assert.equal(PROTOCOL.HTTP_PORT, 8765);
  assert.equal(PROTOCOL.DISCOVERY_PORT, 8766);
});
