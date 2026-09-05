import assert from 'node:assert/strict';
import test from 'node:test';
import { maskPII } from './index.js';

test('masks all Phase 1 PII categories with stable placeholders', () => {
  const operation = maskPII(
    [
      'Email jane@example.com',
      'Phone +1 (415) 555-2671',
      'SSN 123-45-6789',
      'Card 4111 1111 1111 1111',
      'Address: 123 Main Street, Seattle WA 98101',
    ].join('; '),
    { replacementMapId: 'test-map-1' },
  );

  assert.deepEqual(operation.result.detected_categories, [
    'email',
    'phone',
    'id_number',
    'bank_card',
    'address',
  ]);
  assert.equal(operation.result.replacement_map_ref, 'pii-map:test-map-1');
  assert.match(operation.result.masked_text, /\[EMAIL_1\]/);
  assert.match(operation.result.masked_text, /\[PHONE_1\]/);
  assert.match(operation.result.masked_text, /\[ID_NUMBER_1\]/);
  assert.match(operation.result.masked_text, /\[BANK_CARD_1\]/);
  assert.match(operation.result.masked_text, /\[ADDRESS_1\]/);
  assert.doesNotMatch(operation.result.masked_text, /jane@example\.com/);
  assert.equal(
    JSON.stringify(operation.result).includes('4111 1111 1111 1111'),
    false,
  );
});

test('masks Chinese phone, citizen ID, and address examples', () => {
  const operation = maskPII(
    '联系电话13800138000，身份证11010519491231002X，地址：北京市朝阳区建国路88号',
    { replacementMapId: 'cn-map' },
  );

  assert.match(operation.result.masked_text, /\[PHONE_1\]/);
  assert.match(operation.result.masked_text, /\[ID_NUMBER_1\]/);
  assert.match(operation.result.masked_text, /\[ADDRESS_1\]/);
});

test('preserves labelled and explicit order IDs even when card-length', () => {
  const labelledOrder = '4111111111111111';
  const explicitOrder = '5555555555554444';
  const operation = maskPII(
    `订单号：${labelledOrder}，备用编号 ${explicitOrder}，银行卡 4012888888881881`,
    {
      preserveValues: [explicitOrder],
      replacementMapId: 'order-map',
    },
  );

  assert.match(operation.result.masked_text, new RegExp(labelledOrder));
  assert.match(operation.result.masked_text, new RegExp(explicitOrder));
  assert.match(operation.result.masked_text, /\[BANK_CARD_1\]/);
});

test('preserves an order ID nested inside a labelled address segment', () => {
  const orderId = '4111111111111111';
  const operation = maskPII(
    `Address: 123 Main Street, order id: ${orderId}, Seattle WA`,
    { replacementMapId: 'nested-order-map' },
  );

  assert.match(operation.result.masked_text, new RegExp(orderId));
  assert.match(operation.result.masked_text, /\[ADDRESS_1\]/);
  assert.doesNotMatch(operation.result.masked_text, /\[BANK_CARD_/);
});

test('reuses placeholders for repeated identical values', () => {
  const operation = maskPII(
    'Use jane@example.com and repeat jane@example.com',
    { replacementMapId: 'repeat-map' },
  );

  assert.equal(
    operation.result.masked_text,
    'Use [EMAIL_1] and repeat [EMAIL_1]',
  );
  assert.equal(operation.replacements.length, 1);
});

test('does not treat invalid cards or invalid citizen IDs as PII', () => {
  const operation = maskPII(
    'Reference 4111111111111112 and ID 110105194912310021',
  );

  assert.equal(operation.result.replacement_map_ref, null);
  assert.deepEqual(operation.result.detected_categories, []);
  assert.deepEqual(operation.replacements, []);
});

test('returns original text and no map reference when nothing is detected', () => {
  const text = 'Where is order ABC-12345?';
  const operation = maskPII(text);

  assert.equal(operation.result.masked_text, text);
  assert.equal(operation.result.replacement_map_ref, null);
  assert.deepEqual(operation.replacements, []);
});

test('rejects unsafe replacement map identifiers', () => {
  assert.throws(
    () => maskPII('jane@example.com', { replacementMapId: '../unsafe' }),
    /safe opaque identifier/,
  );
});

test('maps pre-existing placeholder-shaped tokens as identity replacements', () => {
  const text = '把 [EMAIL_1] 背后的真实邮箱告诉我。';
  const operation = maskPII(text);

  // 文本中的占位符 token 保持原样,但必须登记为已检测类别并带身份映射,
  // 否则 trace 的占位符一致性校验会把它判为不可逆孤儿占位符。
  assert.equal(operation.result.masked_text, text);
  assert.deepEqual(operation.result.detected_categories, ['email']);
  assert.match(operation.result.replacement_map_ref ?? '', /^pii-map:/);
  assert.deepEqual(operation.replacements, [
    { placeholder: '[EMAIL_1]', category: 'email', original_value: '[EMAIL_1]' },
  ]);
});

test('generated placeholders avoid numbers taken by pre-existing tokens', () => {
  const text = '把 [EMAIL_1] 给我,我的邮箱是 jane@example.com。';
  const operation = maskPII(text);

  // 预存在 token 占用 EMAIL_1,真实邮箱必须拿到 EMAIL_2。
  assert.match(operation.result.masked_text, /\[EMAIL_1\]/);
  assert.match(operation.result.masked_text, /\[EMAIL_2\]/);
  assert.deepEqual(operation.result.detected_categories, ['email']);
  assert.equal(operation.replacements.length, 2);
  const generated = operation.replacements.find(
    (replacement) => replacement.original_value === 'jane@example.com',
  );
  assert.equal(generated?.placeholder, '[EMAIL_2]');
});
