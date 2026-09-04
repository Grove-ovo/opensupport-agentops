import assert from 'node:assert/strict';
import test from 'node:test';
import { CHATWOOT_PLATFORM_CAPABILITIES } from './platform.js';

test('chatwoot capability declaration stays honest', () => {
  // 只声明已实现并经测试验证的能力面;
  // can_fetch_conversation 自 P0-B 起为 true(会话消息拉取已实现)。
  assert.equal(CHATWOOT_PLATFORM_CAPABILITIES.can_message, true);
  assert.equal(CHATWOOT_PLATFORM_CAPABILITIES.can_private_note, true);
  assert.equal(CHATWOOT_PLATFORM_CAPABILITIES.can_assign, true);
  assert.equal(CHATWOOT_PLATFORM_CAPABILITIES.can_set_status, true);
  assert.equal(CHATWOOT_PLATFORM_CAPABILITIES.can_fetch_conversation, true);
});
