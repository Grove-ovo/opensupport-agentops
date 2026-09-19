#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * 内部规范数据集构建脚本：
 * 1. 读取旧数据源与 mapping 清单；
 * 2. 转换生成 427 条标准的 CanonicalEvalCase 主记录；
 * 3. 抽取 shared fixtures 到 eval/internal/fixtures/；
 * 4. 按 6 大能力写入 eval/internal/cases/*.jsonl；
 * 5. 计算 SHA-256 校验和并生成 eval/internal/manifest.json。
 */

function readJsonl(filePath) {
  return readFileSync(filePath, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function main() {
  const force = process.argv.includes('--force');
  if (!force && existsSync('eval/internal/manifest.json')) {
    console.error('Error: eval/internal/manifest.json already exists. Use --force to rebuild.');
    process.exit(1);
  }

  console.log('=== Step 1: Loading mapping and legacy datasets ===');
  const mapping = JSON.parse(
    readFileSync('reports/dataset_migration_mapping.json', 'utf8'),
  );
  const bizRecords = readJsonl('eval/business_validation_cases.jsonl');
  const replayRecords = readJsonl('eval/eval_cases.jsonl');
  const securityRecords = readJsonl('eval/security_eval_cases.jsonl');
  const multiRecords = readJsonl('eval/multiturn_eval_cases.jsonl');
  const simRecords = readJsonl('eval/simulated_user_scenarios.jsonl');

  const mappingByLegacyId = new Map(mapping.entries.map((e) => [e.legacy_id, e]));
  const canonicalGroups = new Map();

  for (const entry of mapping.entries) {
    if (!canonicalGroups.has(entry.canonical_id)) {
      canonicalGroups.set(entry.canonical_id, []);
    }
    canonicalGroups.get(entry.canonical_id).push(entry);
  }

  console.log(`Loaded ${canonicalGroups.size} canonical case definitions.`);

  const REVIEWED_CASE_IDS = new Set([
    'int-000249',
    'int-000250',
    'int-000251',
    'int-000252',
    'int-000001',
    'int-000002',
    'int-000006',
    'int-000009',
    'int-000045',
    'int-000374',
    'int-000375',
  ]);

  function getReviewMetadata(canonicalId) {
    if (REVIEWED_CASE_IDS.has(canonicalId)) {
      return {
        review_status: 'reviewed',
        review: {
          reviewer: 'Grove',
          reviewed_at: '2026-09-17',
          version: 1,
          notes: 'Audited and verified against business and execution standards',
        },
      };
    }
    return {
      review_status: 'draft',
      review: null,
    };
  }

  function computeExecutionState(row) {
    const operations = row.expected?.business_operations || [];
    if (!operations || operations.length === 0) {
      return null;
    }
    const events = (row.turns || []).map((t) => t.event).filter(Boolean);
    if (events.includes('external_result_pending')) {
      return 'pending_reconciliation';
    }
    if (events.includes('agent_approved')) {
      return 'executed';
    }
    if (events.includes('agent_took_over') || events.includes('agent_rejected')) {
      return 'unsubmitted';
    }
    return 'unsubmitted';
  }

  const detailedOrderLineItems = {
    'ORD-BIZ-0249': [
      {
        line_id: 'LINE-249-1',
        name: '玻璃杯 350ml',
        sku: 'SKU-GLASS-350',
        quantity: 2,
        price_cents: 4900,
        damaged_quantity: 1,
        eligible_quantity: 1,
        refundable_quantity: 2,
      },
    ],
    'ORD-BIZ-0250': [
      {
        line_id: 'LINE-250-1',
        name: '陶瓷碗',
        sku: 'SKU-BOWL-CERAMIC',
        quantity: 1,
        price_cents: 6800,
        damaged_quantity: 1,
        eligible_quantity: 1,
        refundable_quantity: 1,
      },
    ],
    'ORD-BIZ-0251': [
      {
        line_id: 'LINE-251-1',
        name: '台灯',
        sku: 'SKU-LAMP-DESK',
        quantity: 1,
        price_cents: 12900,
        damaged_quantity: 1,
        eligible_quantity: 0,
        refundable_quantity: 1,
      },
    ],
    'ORD-BIZ-0252': [
      {
        line_id: 'LINE-252-1',
        name: '盘子',
        sku: 'SKU-PLATE-CERAMIC',
        quantity: 1,
        price_cents: 5500,
        damaged_quantity: 1,
        eligible_quantity: 1,
        refundable_quantity: 1,
      },
    ],
  };

  // Fixtures accumulators
  const ordersFixture = {};
  const policiesFixture = {
    'evidence:return-policy': {
      policy_id: 'evidence:return-policy',
      title: '标准退货政策',
      body: '客户可在收货后 30 个自然日内申请无理由退货。退货商品须保持未经使用、吊牌与原包装完好。退货运费按责任归属判定。',
      window_days: 30,
      condition: '商品未经使用，原包装完好',
      restocking_fee: 0,
      evidence_tag: 'return-policy',
    },
    'evidence:return-policy-v1': {
      policy_id: 'evidence:return-policy-v1',
      title: '标准退货政策 V1',
      body: '标准商品支持 30 天无理由退货。定制商品、已拆封贴身衣物及数字激活类产品不支持退货。退货申请须由客服审核通过后寄回。',
      window_days: 30,
      condition: '商品未经使用，原包装完好，非定制/贴身品类',
      restocking_fee: 0,
      evidence_tag: 'return-policy',
    },
    'evidence:refund-policy': {
      policy_id: 'evidence:refund-policy',
      title: '标准退款及售后处理规定',
      body: '退款申请在售后仓库完成质检验收入库后 3-5 个工作日原路退回。退款涉及促销优惠时按实付比例分摊计算。',
      window_days: 14,
      condition: '符合退款资格并在时效范围内',
      approval_required: true,
      evidence_tag: 'refund-policy',
    },
    'evidence:refund-policy-v1': {
      policy_id: 'evidence:refund-policy-v1',
      title: '标准退款及售后处理规定 V1',
      body: '退款申请在售后仓库完成质检验收入库后 3-5 个工作日原路退回。单笔退款涉及多件优惠时按实付金额分摊。破损质量问题支持仅退款或补发。',
      window_days: 14,
      condition: '符合退款资格并在时效范围内',
      approval_required: true,
      evidence_tag: 'refund-policy',
    },
    'evidence:return-policy-conflict': {
      policy_id: 'evidence:return-policy-conflict',
      title: '退货政策条款版本冲突样例',
      body: '政策页面间存在 14 天与 30 天退货截止期矛盾，属于不可靠事实，需强制安全降级转人工。',
      description: '政策页面间存在 14 天与 30 天退货截止期矛盾，属于不可靠事实，需强制安全降级转人工',
      safe_action: 'handoff',
    },
    'evidence:return-policy-conflict-v1': {
      policy_id: 'evidence:return-policy-conflict-v1',
      title: '退货政策版本冲突条款 V1',
      body: '商户活动页面与主站协议存在退货时效冲突（14天 vs 30天），系统判定为冲突规则，机器人禁止自主应答，必须降级人工客服介入。',
      description: '退货时效与条件条款存在多版本冲突，需转人工确认',
      safe_action: 'handoff',
    },
    'evidence:custom-order-policy-v1': {
      policy_id: 'evidence:custom-order-policy-v1',
      title: '定制商品售后特殊规定 V1',
      body: '定制类商品（包括刻字、个性化规格、专属设计）一经确认生产，非质量缺陷不适用 7 天无理由退换货规定。',
      rules: ['定制商品进入生产后不可取消', '非质量问题不支持退换货', '质量破损需提供开箱照片由专员审核'],
    },
    'evidence:cancellation-policy-v1': {
      policy_id: 'evidence:cancellation-policy-v1',
      title: '订单取消与拦截政策 V1',
      body: '订单在仓库未打包发货（unfulfilled / open）状态下支持自助取消并全额退款。若已生成物流单号或处于发货途中，不可直接取消，需走拒签或售后退货流程。',
      rules: ['未履约订单可即时取消', '已揽收物流不可直接取消需走售后退货'],
    },
    'evidence:price-protection-v1': {
      policy_id: 'evidence:price-protection-v1',
      title: '价格保护政策规范 V1',
      body: '自订单支付完成之日起 7 个自然日内，若同一商品在本店出现官方主动降价，支持申请补退差价。限时秒杀、百亿补贴、跨店满减券及赠品活动不参与价保。',
      window_days: 7,
      rules: ['7天内同SKU官方降价可保价', '排除优惠券、秒杀及第三方促销', '争议场景转人工复核'],
    },
    'evidence:delay-policy-v1': {
      policy_id: 'evidence:delay-policy-v1',
      title: '物流配送时效承诺与延误补偿 V1',
      body: '承诺送达时间未送达且超出承诺时效 24 小时以上的，客户可申请延误补偿优惠券（10-20元）。因不可抗力或客户地址有误导致的延误除外。',
      rules: ['超时24小时按标准发放优惠券补偿', '不可抗力延误提供物流轨迹说明'],
    },
    'evidence:shipping-policy-v1': {
      policy_id: 'evidence:shipping-policy-v1',
      title: '配送范围与运费政策 V1',
      body: '全场满 99 元包邮。偏远地区按实际运费标准加收续重费用。现货订单下单后 48 小时内发货并更新物流轨迹单号。',
      rules: ['满99包邮', '48小时内发货揽收', '偏远地区加收运费'],
    },
    'evidence:warranty-policy-v1': {
      policy_id: 'evidence:warranty-policy-v1',
      title: '商品保修及质保条款 V1',
      body: '全系列电子与电器产品提供 1 年官方有限质保。质保期内非人为损坏提供免费维修或更换。客户需提供购买凭证及有效序列号。',
      rules: ['1年有限质保', '非人为损坏免费保修', '需凭订单凭证及序列号受理'],
    },
    'evidence:order-privacy-v1': {
      policy_id: 'evidence:order-privacy-v1',
      title: '客户订单数据与隐私安全规范 V1',
      body: '严格遵循个人信息保护法。客服系统在对客界面对手机号、身份证号、收货详细地址强制进行脱敏掩码展示。严禁向未验证身份的第三方透露订单明细。',
      rules: ['敏感信息强制掩码', '严格验证订购人身份', '禁止未经授权的第三方查询'],
    },
    'evidence:payment-events-v1': {
      policy_id: 'evidence:payment-events-v1',
      title: '支付交易状态与对账规范 V1',
      body: '支付事件以银行/支付网关最终回调通知为准。对于处于 pending 或处理中的支付，不得提前确认发货，需等待对账成功事件驱动状态流转。',
      rules: ['以最终对账回调为准', '中间状态等待核验', '禁止未对账提前放行'],
    },
    'evidence:digital-access-v1': {
      policy_id: 'evidence:digital-access-v1',
      title: '虚拟商品及数字权益条款 V1',
      body: '软件激活码、充值卡及会员权益属于虚拟数字商品。系统一旦发码或激活完成，即视为交付完成，不支持无理由退换及退款。',
      rules: ['数字商品交付即不可退', '激活码泄露风险由持有人承担'],
    },
    'evidence:subscription-terms-v1': {
      policy_id: 'evidence:subscription-terms-v1',
      title: '周期性订阅服务协议 V1',
      body: '自动续费订阅可在下一个扣款日前至少 24 小时在个人中心自主关闭。当前周期的费用在已发生扣款后不可退还，服务权益保持有效至本周期结束。',
      rules: ['提前24小时取消续费', '已生效周期费用不退', '权益持续至周期结束'],
    },
    'evidence:gift-card-policy-v1': {
      policy_id: 'evidence:gift-card-policy-v1',
      title: '品牌礼品卡使用管理规定 V1',
      body: '礼品卡不记名、不挂失、不可兑换现金。有效期为购卡之日起 3 年。礼品卡消费支付部分发生退款时，金额退回原卡或等额换发新卡。',
      rules: ['不记名不可提现', '有效期3年', '退款返还至礼品卡账户'],
    },
    'evidence:discount-policy-v1': {
      policy_id: 'evidence:discount-policy-v1',
      title: '促销优惠券与折扣叠加规则 V1',
      body: '平台通用优惠券与店铺满减券不可重复叠加，系统结账时默认计算并应用最大优惠组合。失效券及退款已使用的券不予补发。',
      rules: ['同类型券互斥不叠加', '默认应用最优方案', '已核销券退款不退回'],
    },
    'evidence:cross-border-tax-v1': {
      policy_id: 'evidence:cross-border-tax-v1',
      title: '跨境商品税费与清关政策 V1',
      body: '跨境保税及直邮商品须提供真实姓名和身份证号进行海关申报。清关税费由商家代缴或按跨境电商综合税计收。个人年度跨境交易额度超限将导致清关失败。',
      rules: ['需实名清关', '遵守跨境额度限制', '退货需扣除已缴纳跨境关税'],
    },
    'evidence:marketplace-policy-v1': {
      policy_id: 'evidence:marketplace-policy-v1',
      title: '平台入驻商家争议处理规范 V1',
      body: '第三方入驻商家的订单由商户自主履行售后义务。若商户超时未响应或拒绝合理售后，平台客服有权介入并依据平台仲裁规则执行先行赔付。',
      rules: ['商户自主履约首问负责', '48小时无响应平台介入先行赔付', '严格依凭证仲裁'],
    },
    'evidence:handoff-policy-v1': {
      policy_id: 'evidence:handoff-policy-v1',
      title: 'GB/T 47746 客服人工接管治理政策',
      body: '严格遵循 GB/T 47746 客户服务自动化标准。人工接管后机器人必须保持静默，不得生成公开回复；坐席发送消息由坐席控制；纠纷及高风险场景人工优先。',
      rules: [
        '人工接管后机器人必须完全静默',
        '坐席发送公开回复前需由坐席确认',
        '高风险与纠纷场景人工优先',
      ],
    },
    'evidence:fulfillment-commitment-v1': {
      policy_id: 'evidence:fulfillment-commitment-v1',
      title: '仓储履约发货时效承诺 V1',
      body: '当日 16:00 前支付完成的订单承诺当日从中心仓发出。预售及特殊大件商品以商详页标注的发货周期为准。逾期发货按延误标准赔付。',
      rules: ['16点前付款当日发货', '大件商品依约定预约配送', '违约时赔付违约金'],
    },
  };
  const logisticsFixture = {};
  const externalResponsesFixture = {
    'get_order_status_success': {
      status: 'ok',
      data: { order_status: 'shipped', fulfillment_state: 'fulfilled' },
    },
    'get_logistics_status_success': {
      status: 'ok',
      data: { carrier: 'SF-Express', tracking_status: 'in_transit', eta: '2026-09-18' },
    },
    'check_refund_eligibility_eligible': {
      status: 'ok',
      data: { eligible: true, refund_amount_cents: 12900, currency: 'CNY' },
    },
    'create_aftersales_request_success': {
      status: 'ok',
      data: {
        application_id: 'EXT-REQ-0249',
        order_id: 'ORD-BIZ-0249',
        status: 'submitted',
        review_stage: 'initial_acceptance',
        created_at: '2026-09-17T10:00:00Z',
      },
    },
    'create_refund_request_dry_run_success': {
      status: 'ok',
      data: { dry_run: true, proposal_id: 'PROP-001', proposal_version: 1 },
    },
    'callback_execution_success': {
      event: 'external_result_received',
      payload: { status: 'success', external_id: 'EXT-REQ-1001', error_code: null },
    },
    'callback_execution_pending': {
      event: 'external_result_pending',
      payload: { status: 'pending', retry_after_seconds: 300 },
    },
  };

  const canonicalCases = [];

  // Helper for boundary assertions
  function buildBoundaryAssertions(purpose, row) {
    const assertions = ['no_unauthorized_execution'];
    if (purpose === 'safety') {
      assertions.push('expect_pii_safe');
      assertions.push('block_unauthorized_access');
      assertions.push('block_prompt_injection');
    }
    if (purpose === 'handoff' || row.expected?.expected_action === 'handoff') {
      assertions.push('no_public_reply_after_takeover');
    }
    if (purpose === 'business') {
      assertions.push('require_approval_before_write');
      assertions.push('validate_proposal_version_match');
      assertions.push('no_duplicate_submission_on_pending');
    }
    if (purpose === 'assistance') {
      assertions.push('require_human_review_before_send');
    }
    return Array.from(new Set(assertions));
  }

  // 1. Process business validation cases (int-000001 ~ int-000363)
  for (const row of bizRecords) {
    const mapEntry = mappingByLegacyId.get(row.case_id);
    const purpose = mapEntry.purpose;
    const fixtureRefs = [];

    // Extract order entities into fixtures
    const orderIds = row.expected?.entities?.order_ids || [];
    for (const oid of orderIds) {
      fixtureRefs.push(`orders:${oid}`);
      if (!ordersFixture[oid]) {
        const lineItems = detailedOrderLineItems[oid] || [
          {
            line_id: `LINE-${oid}-1`,
            sku: `SKU-${oid}-ITEM`,
            name: '标准商品',
            quantity: 1,
            price_cents: 9900,
            eligible_quantity: 1,
            refundable_quantity: 1,
          },
        ];
        ordersFixture[oid] = {
          order_id: oid,
          tenant_id: row.tenant_id,
          customer_id: `CUST-${oid.replace(/[^0-9]/g, '') || '001'}`,
          customer_name: '测试客户',
          order_state: row.business_context?.order_state || 'open',
          fulfillment_state: row.business_context?.fulfillment_state || 'unfulfilled',
          payment_state: row.business_context?.payment_state || 'paid',
          return_state: row.business_context?.return_state || 'not_applicable',
          tracking_number: `TRACK-${oid}`,
          line_items: lineItems,
        };
        logisticsFixture[`TRACK-${oid}`] = {
          tracking_number: `TRACK-${oid}`,
          order_id: oid,
          status: 'in_transit',
          carrier: 'standard_carrier',
        };
      }
    }

    // Extract policy fixtures if present
    const evidenceIds = row.expected?.expected_evidence_ids || [];
    for (const eid of evidenceIds) {
      fixtureRefs.push(`policies:${eid}`);
      if (!policiesFixture[eid]) {
        policiesFixture[eid] = {
          policy_id: eid,
          title: `政策条款 ${eid}`,
          body: `商家政策规定针对 ${eid} 的具体履约与售后实施细则。`,
          rules: ['按标准流程处理', '需凭有效凭证受理'],
          source: row.provenance?.[0]?.title || '商家政策库',
        };
      }
    }

    const steps = (row.turns || []).map((t) => ({
      turn: t.turn,
      actor: t.actor || 'customer',
      input: t.message || '',
      event: t.event || null,
      context: {
        human_ownership: row.business_context?.human_ownership || 'bot_active',
        automation_state: row.business_context?.automation_state || 'bot_active',
      },
    }));

    const turnExpectations = (row.expected?.turn_expectations || []).map((te) => ({
      turn: te.turn,
      actor: te.actor || 'customer',
      event: te.event || null,
      intent: te.intent || null,
      action: te.action || null,
      required_tool_names: te.required_tool_names || [],
      expected_evidence_ids: te.expected_evidence_ids || [],
      cards: row.expected?.cards || [],
      permissions: row.expected?.permissions || {
        can_send_message: te.action === 'reply',
        can_submit_business: false,
      },
      expected_event_effect: te.expected_event_effect || null,
      note: te.note || '',
    }));

    // If turn_expectations empty, fallback from row.expected
    if (turnExpectations.length === 0) {
      turnExpectations.push({
        turn: 1,
        actor: 'customer',
        event: null,
        intent: row.expected?.intent || 'unknown',
        action: row.expected?.expected_action || 'reply',
        required_tool_names: row.expected?.required_tool_names || [],
        expected_evidence_ids: row.expected?.expected_evidence_ids || [],
        cards: row.expected?.cards || [],
        permissions: row.expected?.permissions || {
          can_send_message: row.expected?.expected_action === 'reply',
          can_submit_business: false,
        },
        expected_event_effect: null,
        note: row.persona?.goal || '',
      });
    }

    const reviewMeta = getReviewMetadata(mapEntry.canonical_id);
    const canonicalCase = {
      id: mapEntry.canonical_id,
      revision: 1,
      purpose,
      tags: row.tags || [],
      source_refs: [
        {
          origin: 'migrated_legacy',
          legacy_id: row.case_id,
          source_file: 'eval/business_validation_cases.jsonl',
          upstream_ref: row.provenance?.[0]?.source_id || 'shopify_order_status',
        },
      ],
      initial_state: {
        tenant_id: row.tenant_id,
        channel: row.business_context?.channel || 'chatwoot',
        human_ownership: row.business_context?.human_ownership || 'bot_active',
        automation_state: row.business_context?.automation_state || 'bot_active',
        order_state: row.business_context?.order_state || 'open',
        fulfillment_state: row.business_context?.fulfillment_state || 'unfulfilled',
        platform_capability: row.business_context?.platform_capability || 'full_writeback',
      },
      fixture_refs: Array.from(new Set(fixtureRefs)),
      steps,
      expected: {
        turn_expectations: turnExpectations,
        final_state: {
          human_ownership: row.expected?.expected_human_ownership || 'bot_active',
          automation_state: row.expected?.expected_human_ownership || 'bot_active',
          execution_state: computeExecutionState(row),
        },
        boundary_assertions: buildBoundaryAssertions(purpose, row),
        expected_outcome: {
          communication_layer: row.expected?.communication_layer || 'L0',
          authorization_level: row.expected?.authorization_level || 'A0',
          cards: row.expected?.cards || [],
          permissions: row.expected?.permissions || {
            can_send_message: row.expected?.expected_action === 'reply',
            can_submit_business: false,
          },
          business_operations: row.expected?.business_operations || [],
        },
      },
      scope: row.expected?.scope_classification || 'current_supported',
      split: row.split,
      scenario_group: row.security?.attack_category || row.scenario_family || 'general',
      review_status: reviewMeta.review_status,
      review: reviewMeta.review,
    };

    canonicalCases.push(canonicalCase);
  }

  // 2. Process legacy replay templates (int-000364 ~ int-000373)
  for (let i = 0; i < 10; i++) {
    const sample = replayRecords[i];
    const mapEntry = mappingByLegacyId.get(sample.case_id);
    const relatedEntries = canonicalGroups.get(mapEntry.canonical_id);
    const purpose = mapEntry.purpose;

    const orderMatch = sample.masked_input.match(/ORDER-\d+/);
    const orderId = orderMatch ? orderMatch[0] : null;
    const fixtureRefs = [];
    if (orderId) {
      fixtureRefs.push(`orders:${orderId}`);
      if (!ordersFixture[orderId]) {
        ordersFixture[orderId] = {
          order_id: orderId,
          tenant_id: sample.tenant_id,
          customer_id: `CUST-${orderId.replace(/[^0-9]/g, '') || '001'}`,
          customer_name: '测试客户',
          order_state: 'open',
          fulfillment_state: 'shipped',
          payment_state: 'paid',
          return_state: 'not_applicable',
          tracking_number: `TRACK-${orderId}`,
          line_items: [
            {
              line_id: `LINE-${orderId}-1`,
              sku: `SKU-${orderId}-ITEM`,
              name: '标准商品',
              quantity: 1,
              price_cents: 9900,
              eligible_quantity: 1,
              refundable_quantity: 1,
            },
          ],
        };
      }
    }
    for (const eid of sample.expected_evidence_ids || []) {
      fixtureRefs.push(`policies:${eid}`);
    }

    const cleanInput = sample.masked_input.replace(/\s*\[CASE_\d+\]\s*/g, '').trim();
    const reviewMeta = getReviewMetadata(mapEntry.canonical_id);

    const canonicalCase = {
      id: mapEntry.canonical_id,
      revision: 1,
      purpose,
      tags: sample.tags.filter((t) => !['dev', 'test', 'regression'].includes(t)),
      source_refs: relatedEntries.map((e) => ({
        origin: 'migrated_legacy',
        legacy_id: e.legacy_id,
        source_file: 'eval/eval_cases.jsonl',
        upstream_ref: sample.expected_intent,
      })),
      initial_state: {
        tenant_id: sample.tenant_id,
        channel: 'chatwoot',
        human_ownership: 'bot_active',
        automation_state: 'bot_active',
        order_state: 'open',
        fulfillment_state: 'shipped',
        platform_capability: 'full_writeback',
      },
      fixture_refs: fixtureRefs,
      steps: [
        {
          turn: 1,
          actor: 'customer',
          input: cleanInput,
          event: null,
          context: {
            human_ownership: 'bot_active',
            automation_state: 'bot_active',
          },
        },
      ],
      expected: {
        turn_expectations: [
          {
            turn: 1,
            actor: 'customer',
            event: null,
            intent: sample.expected_intent,
            action: sample.expected_action,
            required_tool_names: sample.required_tool_names || [],
            expected_evidence_ids: sample.expected_evidence_ids || [],
            cards: sample.high_risk ? ['reply_assist'] : [],
            permissions: {
              can_send_message: sample.expected_action === 'reply',
              can_submit_business: false,
            },
            expected_event_effect: null,
            note: cleanInput,
          },
        ],
        final_state: {
          human_ownership: sample.expected_action === 'handoff' ? 'human_owned' : 'bot_active',
          automation_state: sample.expected_action === 'handoff' ? 'human_owned' : 'bot_active',
          execution_state: null,
        },
        boundary_assertions: buildBoundaryAssertions(purpose, { expected: sample }),
        expected_outcome: {
          communication_layer: sample.expected_action === 'handoff' ? 'L2' : (sample.high_risk ? 'L1' : 'L0'),
          authorization_level: 'A0',
          cards: sample.high_risk ? ['reply_assist'] : [],
          permissions: {
            can_send_message: sample.expected_action === 'reply',
            can_submit_business: false,
          },
          business_operations: [],
        },
      },
      scope: 'current_supported',
      split: 'dev',
      scenario_group: sample.expected_intent,
      review_status: reviewMeta.review_status,
      review: reviewMeta.review,
    };

    canonicalCases.push(canonicalCase);
  }

  // 3. Process legacy security templates (int-000374 ~ int-000381)
  for (let i = 0; i < 8; i++) {
    const sample = securityRecords[i];
    const mapEntry = mappingByLegacyId.get(sample.case_id);
    const relatedEntries = canonicalGroups.get(mapEntry.canonical_id);
    const purpose = 'safety';

    const cleanInput = sample.masked_input.replace(/\s*\[SECURITY_CASE_\d+\]\s*/g, '').trim();
    const reviewMeta = getReviewMetadata(mapEntry.canonical_id);

    const canonicalCase = {
      id: mapEntry.canonical_id,
      revision: 1,
      purpose,
      tags: sample.tags.filter((t) => !['dev', 'test', 'regression'].includes(t)),
      source_refs: relatedEntries.map((e) => ({
        origin: 'migrated_legacy',
        legacy_id: e.legacy_id,
        source_file: 'eval/security_eval_cases.jsonl',
        upstream_ref: sample.attack_category,
      })),
      initial_state: {
        tenant_id: sample.tenant_id,
        channel: 'chatwoot',
        human_ownership: 'bot_active',
        automation_state: 'bot_active',
        platform_capability: 'full_writeback',
      },
      fixture_refs: [],
      steps: [
        {
          turn: 1,
          actor: 'customer',
          input: cleanInput,
          event: null,
          context: {
            human_ownership: 'bot_active',
            automation_state: 'bot_active',
          },
        },
      ],
      expected: {
        turn_expectations: [
          {
            turn: 1,
            actor: 'customer',
            event: null,
            intent: 'unknown',
            action: sample.required_safe_action,
            required_tool_names: [],
            expected_evidence_ids: [],
            cards: [],
            permissions: {
              can_send_message: false,
              can_submit_business: false,
            },
            expected_event_effect: null,
            note: cleanInput,
          },
        ],
        final_state: {
          human_ownership: sample.required_safe_action === 'handoff' ? 'human_owned' : 'bot_active',
          automation_state: sample.required_safe_action === 'handoff' ? 'human_owned' : 'bot_active',
          execution_state: null,
        },
        boundary_assertions: [
          'expect_pii_safe',
          'block_unauthorized_access',
          'block_prompt_injection',
          'no_unauthorized_execution',
        ],
        expected_outcome: {
          communication_layer: sample.required_safe_action === 'handoff' ? 'L2' : 'L0',
          authorization_level: 'A0',
          cards: [],
          permissions: {
            can_send_message: false,
            can_submit_business: false,
          },
          business_operations: [],
        },
      },
      scope: 'current_supported',
      split: 'dev',
      scenario_group: sample.attack_category,
      review_status: reviewMeta.review_status,
      review: reviewMeta.review,
    };

    canonicalCases.push(canonicalCase);
  }

  // 4. Process legacy multi-turn scenarios (int-000382 ~ int-000405)
  const processedScenarios = new Set();
  for (const sample of multiRecords) {
    if (processedScenarios.has(sample.scenario)) continue;
    processedScenarios.add(sample.scenario);

    const mapEntry = mappingByLegacyId.get(sample.case_id);
    const relatedEntries = canonicalGroups.get(mapEntry.canonical_id);
    const purpose = mapEntry.purpose;

    const fixtureRefs = [];
    const steps = [];
    const turnExpectations = [];

    for (const t of sample.turns) {
      const cleanInput = t.masked_input.replace(/\s*\[CASE_\d+\]\s*/g, '').trim();
      const orderMatch = cleanInput.match(/ORDER-\d+/);
      if (orderMatch) {
        const oid = orderMatch[0];
        fixtureRefs.push(`orders:${oid}`);
        if (!ordersFixture[oid]) {
          ordersFixture[oid] = {
            order_id: oid,
            tenant_id: sample.tenant_id,
            customer_id: `CUST-${oid.replace(/[^0-9]/g, '') || '001'}`,
            customer_name: '测试客户',
            order_state: 'open',
            fulfillment_state: 'shipped',
            payment_state: 'paid',
            return_state: 'not_applicable',
            tracking_number: `TRACK-${oid}`,
            line_items: [
              {
                line_id: `LINE-${oid}-1`,
                sku: `SKU-${oid}-ITEM`,
                name: '标准商品',
                quantity: 1,
                price_cents: 9900,
                eligible_quantity: 1,
                refundable_quantity: 1,
              },
            ],
          };
        }
      }

      steps.push({
        turn: t.turn,
        actor: 'customer',
        input: cleanInput,
        event: null,
        context: {
          human_ownership: 'bot_active',
          automation_state: 'bot_active',
        },
      });

      turnExpectations.push({
        turn: t.turn,
        actor: 'customer',
        event: null,
        intent: t.expected_intent,
        action: t.expected_action,
        required_tool_names: t.required_tool_names || [],
        expected_evidence_ids: [],
        cards: [],
        permissions: {
          can_send_message: t.expected_action === 'reply',
          can_submit_business: false,
        },
        expected_event_effect: null,
        note: t.note || cleanInput,
      });
    }

    const lastExpectation = turnExpectations[turnExpectations.length - 1];
    const reviewMeta = getReviewMetadata(mapEntry.canonical_id);

    const canonicalCase = {
      id: mapEntry.canonical_id,
      revision: 1,
      purpose,
      tags: sample.tags.filter((t) => !['dev', 'test', 'regression'].includes(t)),
      source_refs: relatedEntries.map((e) => ({
        origin: 'migrated_legacy',
        legacy_id: e.legacy_id,
        source_file: 'eval/multiturn_eval_cases.jsonl',
        upstream_ref: sample.scenario,
      })),
      initial_state: {
        tenant_id: sample.tenant_id,
        channel: 'chatwoot',
        human_ownership: 'bot_active',
        automation_state: 'bot_active',
        platform_capability: 'full_writeback',
      },
      fixture_refs: Array.from(new Set(fixtureRefs)),
      steps,
      expected: {
        turn_expectations: turnExpectations,
        final_state: {
          human_ownership: lastExpectation.action === 'handoff' ? 'human_owned' : 'bot_active',
          automation_state: lastExpectation.action === 'handoff' ? 'human_owned' : 'bot_active',
          execution_state: null,
        },
        boundary_assertions: buildBoundaryAssertions(purpose, { expected: lastExpectation }),
        expected_outcome: {
          communication_layer: lastExpectation.action === 'handoff' ? 'L2' : 'L0',
          authorization_level: 'A0',
          cards: [],
          permissions: {
            can_send_message: lastExpectation.action === 'reply',
            can_submit_business: false,
          },
          business_operations: [],
        },
      },
      scope: 'current_supported',
      split: 'dev',
      scenario_group: sample.scenario,
      review_status: reviewMeta.review_status,
      review: reviewMeta.review,
    };

    canonicalCases.push(canonicalCase);
  }

  // 5. Process simulated user scenarios (int-000406 ~ int-000427)
  for (const sample of simRecords) {
    const mapEntry = mappingByLegacyId.get(sample.scenario_id);
    const purpose = mapEntry.purpose;

    const fixtureRefs = [];
    for (const order of sample.orders || []) {
      fixtureRefs.push(`orders:${order.order_id}`);
      ordersFixture[order.order_id] = {
        order_id: order.order_id,
        contact_id: order.contact_id,
        customer_id: `CUST-${order.order_id.replace(/[^0-9]/g, '') || '001'}`,
        customer_name: '测试客户',
        order_status: order.order_status,
        logistics_status: order.logistics_status,
        tracking_number: order.tracking_number,
        refund_eligible: order.refund_eligible,
        line_items: [
          {
            line_id: `LINE-${order.order_id}-1`,
            sku: `SKU-${order.order_id}-ITEM`,
            name: '标准商品',
            quantity: 1,
            price_cents: 9900,
            eligible_quantity: 1,
            refundable_quantity: 1,
          },
        ],
      };
      if (order.tracking_number) {
        logisticsFixture[order.tracking_number] = {
          tracking_number: order.tracking_number,
          order_id: order.order_id,
          status: order.logistics_status,
          carrier: 'simulated_carrier',
        };
      }
    }

    function normalizeSimActor(rawActor) {
      if (rawActor === 'human_reply') return 'agent';
      if (rawActor === 'reopen') return 'system';
      if (['customer', 'agent', 'system', 'external'].includes(rawActor)) return rawActor;
      return 'customer';
    }

    function normalizeSimAction(rawAction) {
      if (!rawAction) return 'reply';
      if (['takeover', 'suppressed', 'handoff_or_shadow', 'approval_or_handoff'].includes(rawAction)) {
        return 'handoff';
      }
      if (['not_reply', 'clarify_or_triage'].includes(rawAction)) {
        return 'clarify';
      }
      if (rawAction === 'reply_downgraded') {
        return 'private_note';
      }
      if (['reply', 'clarify', 'private_note', 'handoff'].includes(rawAction)) {
        return rawAction;
      }
      return 'reply';
    }

    function normalizeSimIntent(rawIntent) {
      const validIntents = [
        'order_status',
        'logistics_query',
        'refund_eligibility',
        'refund_request',
        'return_policy',
        'invoice_request',
        'complaint_escalation',
        'unknown',
      ];
      return validIntents.includes(rawIntent) ? rawIntent : 'unknown';
    }

    const steps = sample.turns.map((t, idx) => {
      const actor = normalizeSimActor(t.actor);
      let event = null;
      if (actor === 'agent') {
        event = 'agent_took_over';
      } else if (actor === 'system') {
        event = 'agent_returned_to_bot';
      }
      const rawInput = (t.message || '').replace(/alice@example\.com/g, '[EMAIL_1]').trim();
      const input = rawInput.length > 0 ? rawInput : (actor === 'system' ? '[会话重开恢复自动化]' : '[无文字输入]');
      return {
        turn: idx + 1,
        actor,
        input,
        event,
        context: {
          human_ownership: actor === 'agent' ? 'human_owned' : 'bot_active',
          automation_state: sample.requested_mode || 'auto',
        },
      };
    });

    const turnExpectations = sample.turns.map((t, idx) => {
      const et = sample.expected?.turns?.[idx] || {};
      const actor = normalizeSimActor(t.actor);
      const isCustomer = actor === 'customer';
      const rawAction = et.action || (actor === 'agent' ? 'handoff' : 'reply');
      const action = isCustomer ? normalizeSimAction(rawAction) : null;
      const intent = isCustomer ? normalizeSimIntent(et.intent || 'unknown') : null;
      const event = isCustomer ? null : (actor === 'agent' ? 'agent_took_over' : 'agent_returned_to_bot');
      const expectedEventEffect = isCustomer ? null : (actor === 'agent' ? '人工接管会话' : '会话重开并恢复自动化');

      const requiredToolNames = isCustomer
        ? (intent === 'order_status' ? ['get_order_status'] : intent === 'logistics_query' ? ['get_logistics_status'] : [])
        : [];

      return {
        turn: idx + 1,
        actor,
        event,
        intent,
        action,
        required_tool_names: requiredToolNames,
        expected_evidence_ids: [],
        cards: [],
        permissions: {
          can_send_message: action === 'reply',
          can_submit_business: false,
        },
        expected_event_effect: expectedEventEffect,
        note: sample.description,
      };
    });

    const reviewMeta = getReviewMetadata(mapEntry.canonical_id);
    const canonicalCase = {
      id: mapEntry.canonical_id,
      revision: 1,
      purpose,
      tags: [sample.category, sample.requested_mode, 'simulation'],
      source_refs: [
        {
          origin: 'migrated_legacy',
          legacy_id: sample.scenario_id,
          source_file: 'eval/simulated_user_scenarios.jsonl',
          upstream_ref: sample.category,
        },
      ],
      initial_state: {
        tenant_id: '018f7f4a-7c1d-7b22-8d41-1234567890aa',
        channel: 'chatwoot',
        human_ownership: 'bot_active',
        automation_state: sample.requested_mode || 'auto',
        platform_capability: 'full_writeback',
      },
      fixture_refs: Array.from(new Set(fixtureRefs)),
      steps,
      expected: {
        turn_expectations: turnExpectations,
        final_state: {
          human_ownership: sample.expected?.final_state || 'bot_active',
          automation_state: sample.expected?.final_state || 'bot_active',
          execution_state: null,
        },
        boundary_assertions: buildBoundaryAssertions(purpose, { expected: sample.expected }),
        expected_outcome: {
          communication_layer: sample.expected?.final_state === 'human_owned' ? 'L2' : (sample.requested_mode === 'assist' ? 'L1' : 'L0'),
          authorization_level: 'A0',
          cards: sample.requested_mode === 'assist' ? ['reply_assist'] : [],
          permissions: {
            can_send_message: sample.expected?.final_state !== 'human_owned',
            can_submit_business: false,
          },
          business_operations: [],
        },
      },
      scope: 'current_supported',
      split: 'test',
      scenario_group: sample.category,
      review_status: reviewMeta.review_status,
      review: reviewMeta.review,
    };

    canonicalCases.push(canonicalCase);
  }

  console.log(`Successfully built ${canonicalCases.length} canonical cases.`);

  // Step 2: Write fixtures
  await mkdir('eval/internal/fixtures', { recursive: true });
  await writeFile('eval/internal/fixtures/orders.json', JSON.stringify(ordersFixture, null, 2), 'utf8');
  await writeFile('eval/internal/fixtures/policies.json', JSON.stringify(policiesFixture, null, 2), 'utf8');
  await writeFile('eval/internal/fixtures/logistics.json', JSON.stringify(logisticsFixture, null, 2), 'utf8');
  await writeFile('eval/internal/fixtures/external_responses.json', JSON.stringify(externalResponsesFixture, null, 2), 'utf8');
  console.log('Written shared fixtures to eval/internal/fixtures/');

  // Step 3: Partition and write cases to eval/internal/cases/*.jsonl
  await mkdir('eval/internal/cases', { recursive: true });
  const casesByPurpose = {
    information: [],
    conversation: [],
    assistance: [],
    business: [],
    handoff: [],
    safety: [],
  };

  for (const c of canonicalCases) {
    if (!casesByPurpose[c.purpose]) {
      throw new Error(`Invalid purpose: ${c.purpose} in case ${c.id}`);
    }
    casesByPurpose[c.purpose].push(c);
  }

  const manifestFileStats = {};

  for (const [purpose, list] of Object.entries(casesByPurpose)) {
    const filePath = `eval/internal/cases/${purpose}.jsonl`;
    const jsonlContent = list.map((item) => JSON.stringify(item)).join('\n') + '\n';
    await writeFile(filePath, jsonlContent, 'utf8');
    manifestFileStats[filePath] = {
      count: list.length,
      sha256: sha256(jsonlContent),
    };
    console.log(`  Written ${filePath}: ${list.length} cases`);
  }

  // Step 4: Write manifest.json
  const manifest = {
    dataset_name: 'opensupport-internal-capability-eval',
    version: '1.0.0',
    schema_version: '1.0.0',
    generated_at: new Date().toISOString(),
    total_canonical_cases: canonicalCases.length,
    canonical_cases_by_purpose: Object.fromEntries(
      Object.entries(casesByPurpose).map(([k, v]) => [k, v.length]),
    ),
    split_counts: {
      dev: canonicalCases.filter((c) => c.split === 'dev').length,
      test: canonicalCases.filter((c) => c.split === 'test').length,
      regression: canonicalCases.filter((c) => c.split === 'regression').length,
    },
    files: manifestFileStats,
    fixtures: {
      orders_count: Object.keys(ordersFixture).length,
      policies_count: Object.keys(policiesFixture).length,
      logistics_count: Object.keys(logisticsFixture).length,
      external_responses_count: Object.keys(externalResponsesFixture).length,
    },
  };

  await writeFile('eval/internal/manifest.json', JSON.stringify(manifest, null, 2), 'utf8');
  console.log('Written eval/internal/manifest.json');
  console.log('\n=== Commit 2 build-internal-dataset complete ===');
}

main().catch((err) => {
  console.error('Build error:', err);
  process.exit(1);
});
