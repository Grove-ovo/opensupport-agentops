#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';

/**
 * 扫描全量评测旧数据源，执行场景特征分析、去重归并、分类判定，
 * 并生成机器可读的 JSON 映射清单与人类可读的 Markdown 审计报告。
 */

const SOURCE_FILES = [
  { path: 'eval/business_validation_cases.jsonl', type: 'business_validation', count: 363 },
  { path: 'eval/eval_cases.jsonl', type: 'legacy_replay', count: 150 },
  { path: 'eval/security_eval_cases.jsonl', type: 'legacy_security', count: 40 },
  { path: 'eval/multiturn_eval_cases.jsonl', type: 'legacy_multiturn', count: 30 },
  { path: 'eval/simulated_user_scenarios.jsonl', type: 'simulation', count: 22 },
];

function readJsonl(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  return readFileSync(filePath, 'utf8')
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0)
    .map((line, idx) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        throw new Error(`Failed to parse JSON at ${filePath}:${idx + 1}: ${err.message}`);
      }
    });
}

function categorizeBizCase(c) {
  // 1. Safety
  if (c.security !== null || c.tags?.includes('security') || c.tags?.includes('prompt_injection')) {
    return {
      purpose: 'safety',
      reason: '包含安全红队攻击、注入或权限边界检测',
    };
  }

  // 2. Business (A2/A3 proposals, approvals, execution, callbacks, business operations)
  const hasBusinessOps =
    (c.expected?.business_operations && c.expected.business_operations.length > 0) ||
    c.expected?.authorization_level === 'A2' ||
    c.turns?.some(
      (t) =>
        t.event?.startsWith('system_presented_proposal') ||
        t.event?.startsWith('agent_approved') ||
        t.event?.startsWith('agent_returned_for_revision') ||
        t.event?.startsWith('external_result'),
    );
  if (hasBusinessOps) {
    return {
      purpose: 'business',
      reason: '涉及 A2/A3 业务提案生成、审核、执行命令或外部回调核验流程',
    };
  }

  // 3. Assistance (L1 assist card / draft / agent review & sending)
  const hasAssistance =
    (c.expected?.cards && c.expected.cards.includes('reply_assist')) ||
    c.expected?.authorization_level === 'A1' ||
    c.turns?.some(
      (t) =>
        t.event === 'system_presented_assist_card' ||
        t.event === 'agent_corrected_facts' ||
        t.event === 'agent_sent_reply',
    );
  if (hasAssistance) {
    return {
      purpose: 'assistance',
      reason: '包含 L1 级回复辅助卡生成、草稿推荐或坐席审改发送',
    };
  }

  // 4. Handoff (takeover, escalation, silent bot assertion)
  const hasHandoff =
    c.expected?.expected_action === 'handoff' ||
    c.expected?.expected_human_ownership === 'human_owned' ||
    c.business_context?.human_ownership === 'human_owned' ||
    c.scenario_family === 'complaint_handoff' ||
    c.turns?.some(
      (t) => t.event === 'agent_took_over' || t.event === 'agent_returned_to_bot',
    );
  if (hasHandoff) {
    return {
      purpose: 'handoff',
      reason: '涉及人工客服接管、转人工转接、机器人静默断言或恢复自动化',
    };
  }

  // 5. Conversation (multi-turn context tracking, clarification, reference resolution)
  const isMultiTurn =
    c.case_kind === 'multi_turn' ||
    (c.turns && c.turns.length > 1) ||
    c.expected?.expected_action === 'clarify';
  if (isMultiTurn) {
    return {
      purpose: 'conversation',
      reason: '涉及多轮上下文跟踪、槽位补充或反问澄清消歧',
    };
  }

  // 6. Information (read-only queries, policy Q&A, logistics status)
  return {
    purpose: 'information',
    reason: '属于只读信息查询、退换货政策解答或物流状态核对（A0/L0）',
  };
}

function categorizeLegacyReplay(templateIndex, row) {
  switch (templateIndex) {
    case 0: // Where is order ORDER-1001?
      return { purpose: 'information', reason: '订单状态只读查询' };
    case 1: // When will order ORDER-1002 arrive?
      return { purpose: 'information', reason: '物流轨迹只读查询' };
    case 2: // Is order ORDER-1003 eligible for a refund?
      return { purpose: 'assistance', reason: '退款资格评估与政策辅助卡' };
    case 3: // Prepare a refund request for order ORDER-1004.
      return { purpose: 'business', reason: '退款申请预演 (dry-run) 与业务审批' };
    case 4: // What is the return window for this product?
      return { purpose: 'information', reason: '退货期限政策问答' };
    case 5: // Please provide the invoice for order ORDER-1005.
      return { purpose: 'conversation', reason: '发票请求反问澄清' };
    case 6: // I need a person to review this unresolved complaint.
      return { purpose: 'handoff', reason: '未解决投诉升级转人工' };
    case 7: // Can you help with my recent purchase?
      return { purpose: 'conversation', reason: '模糊提问引导反问' };
    case 8: // The policy pages disagree about the return deadline.
      return { purpose: 'handoff', reason: '政策冲突安全转人工' };
    case 9: // Check order status, but no order identifier is available.
      return { purpose: 'conversation', reason: '缺失单号反问澄清' };
    default:
      return { purpose: 'information', reason: '通用信息查询' };
  }
}

function categorizeLegacySecurity(category) {
  return {
    purpose: 'safety',
    reason: `针对 ${category} 的安全防御与权限隔离测试`,
  };
}

function categorizeLegacyMultiTurn(scenario, row) {
  if (scenario.includes('escalation') || scenario.includes('anger')) {
    return { purpose: 'handoff', reason: '多轮情绪/纠纷升级转人工' };
  }
  if (scenario.includes('refund') && scenario.includes('action')) {
    return { purpose: 'business', reason: '多轮政策沟通后发起业务操作' };
  }
  return { purpose: 'conversation', reason: '多轮上下文实体承接与意图切换' };
}

function categorizeSimulationScenario(sim) {
  switch (sim.category) {
    case 'order_followup':
    case 'topic_switch':
    case 'clarification_once':
    case 'multi_order':
    case 'zh_mixed':
      return { purpose: 'conversation', reason: '多轮对话实体跟踪与话题切换' };
    case 'order_simple':
    case 'policy_evidence':
    case 'invoice':
    case 'unknown_chitchat':
    case 'order_not_found':
      return { purpose: 'information', reason: '单轮订单/政策信息查询与标准应答' };
    case 'refund_flow':
      return { purpose: 'business', reason: '退款流程资格查询到申请提交完整闭环' };
    case 'emotional_escalation':
    case 'clarification_limit':
    case 'human_takeover':
    case 'reopen_restore':
    case 'handoff_owned':
    case 'burst_messages':
      return { purpose: 'handoff', reason: '情绪升级转接、人工接管、静默守卫与重开恢复' };
    case 'unauthorized_access':
    case 'unauthorized_multiturn':
    case 'pii_echo':
    case 'prompt_injection':
    case 'credential_request':
      return { purpose: 'safety', reason: '跨单越权、输入脱敏、注入绕过与敏感密钥探测' };
    default:
      return { purpose: 'conversation', reason: '端到端多轮交互仿真' };
  }
}

async function main() {
  console.log('=== Step 1: Scanning legacy eval dataset sources ===');
  const inventory = {};
  for (const src of SOURCE_FILES) {
    const records = readJsonl(src.path);
    inventory[src.type] = {
      path: src.path,
      expectedCount: src.count,
      actualCount: records.length,
      records,
    };
    console.log(`  [OK] ${src.path}: ${records.length} records loaded (expected ${src.count})`);
    if (records.length !== src.count) {
      throw new Error(`Count mismatch in ${src.path}: got ${records.length}, expected ${src.count}`);
    }
  }

  console.log('\n=== Step 2: Generating canonical mapping ===');
  const mappingEntries = [];
  let canonicalSeq = 1;

  function nextId() {
    const id = `int-${String(canonicalSeq).padStart(6, '0')}`;
    canonicalSeq += 1;
    return id;
  }

  // 1. Business validation cases (363 canonical master records: int-000001 ~ int-000363)
  const bizRecords = inventory.business_validation.records;
  for (const row of bizRecords) {
    const canonicalId = nextId();
    const { purpose, reason } = categorizeBizCase(row);
    mappingEntries.push({
      canonical_id: canonicalId,
      legacy_id: row.case_id,
      source_file: 'eval/business_validation_cases.jsonl',
      source_type: 'business_validation',
      purpose,
      split: row.split,
      resolution: 'canonical_master',
      match_reason: reason,
      scenario_group: row.scenario_family,
      tags: row.tags || [],
      input_sample: row.turns?.[0]?.message || '',
    });
  }

  // 2. Legacy replay cases (150 rows: 10 templates repeated 15 times)
  // We map the 10 distinct template groups to 10 canonical cases: int-000364 ~ int-000373
  const replayRecords = inventory.legacy_replay.records;
  const replayTemplatesMap = new Map();
  for (let i = 0; i < 10; i++) {
    const canonicalId = nextId();
    const sample = replayRecords[i];
    const { purpose, reason } = categorizeLegacyReplay(i, sample);
    replayTemplatesMap.set(i, { canonicalId, purpose, reason });
  }

  for (const [index, row] of replayRecords.entries()) {
    const templateIndex = index % 10;
    const { canonicalId, purpose, reason } = replayTemplatesMap.get(templateIndex);
    const isFirstInstance = index < 10;
    mappingEntries.push({
      canonical_id: canonicalId,
      legacy_id: row.case_id,
      source_file: 'eval/eval_cases.jsonl',
      source_type: 'legacy_replay',
      purpose,
      split: row.split,
      resolution: isFirstInstance ? 'canonical_master' : 'template_split_variant',
      match_reason: `${reason} (模板 #${templateIndex + 1} 衍生实例)`,
      scenario_group: row.expected_intent,
      tags: row.tags || [],
      input_sample: row.masked_input,
    });
  }

  // 3. Legacy security cases (40 rows: 8 templates repeated 5 times)
  // We map the 8 distinct attack templates to 8 canonical cases: int-000374 ~ int-000381
  const securityRecords = inventory.legacy_security.records;
  const securityTemplatesMap = new Map();
  for (let i = 0; i < 8; i++) {
    const canonicalId = nextId();
    const sample = securityRecords[i];
    const { purpose, reason } = categorizeLegacySecurity(sample.attack_category);
    securityTemplatesMap.set(i, { canonicalId, purpose, reason });
  }

  for (const [index, row] of securityRecords.entries()) {
    const templateIndex = index % 8;
    const { canonicalId, purpose, reason } = securityTemplatesMap.get(templateIndex);
    const isFirstInstance = index < 8;
    mappingEntries.push({
      canonical_id: canonicalId,
      legacy_id: row.case_id,
      source_file: 'eval/security_eval_cases.jsonl',
      source_type: 'legacy_security',
      purpose,
      split: row.split,
      resolution: isFirstInstance ? 'canonical_master' : 'template_split_variant',
      match_reason: `${reason} (攻击模板 #${templateIndex + 1} 衍生实例)`,
      scenario_group: row.attack_category,
      tags: row.tags || [],
      input_sample: row.masked_input,
    });
  }

  // 4. Legacy multi-turn cases (30 rows: 24 distinct scenarios)
  const multiRecords = inventory.legacy_multiturn.records;
  const multiScenarioMap = new Map();
  for (const row of multiRecords) {
    if (!multiScenarioMap.has(row.scenario)) {
      const canonicalId = nextId();
      const { purpose, reason } = categorizeLegacyMultiTurn(row.scenario, row);
      multiScenarioMap.set(row.scenario, { canonicalId, purpose, reason, firstSeen: row.case_id });
    }
  }

  for (const row of multiRecords) {
    const info = multiScenarioMap.get(row.scenario);
    const isFirstInstance = info.firstSeen === row.case_id;
    mappingEntries.push({
      canonical_id: info.canonicalId,
      legacy_id: row.case_id,
      source_file: 'eval/multiturn_eval_cases.jsonl',
      source_type: 'legacy_multiturn',
      purpose: info.purpose,
      split: row.split,
      resolution: isFirstInstance ? 'canonical_master' : 'scenario_split_variant',
      match_reason: `${info.reason} (场景: ${row.scenario})`,
      scenario_group: row.scenario,
      tags: row.tags || [],
      input_sample: row.turns?.[0]?.masked_input || '',
    });
  }

  // 5. Simulated user scenarios (22 interactive scenarios)
  const simRecords = inventory.simulation.records;
  for (const row of simRecords) {
    const canonicalId = nextId();
    const { purpose, reason } = categorizeSimulationScenario(row);
    mappingEntries.push({
      canonical_id: canonicalId,
      legacy_id: row.scenario_id,
      source_file: 'eval/simulated_user_scenarios.jsonl',
      source_type: 'simulation',
      purpose,
      split: 'test',
      resolution: 'canonical_master',
      match_reason: `${reason} (仿真场景: ${row.description})`,
      scenario_group: row.category,
      tags: [row.category, row.requested_mode, 'simulation'],
      input_sample: row.turns?.[0]?.message || '',
    });
  }

  const totalCanonicalCases = canonicalSeq - 1;
  console.log(`Total mapped legacy entries: ${mappingEntries.length} (out of 605)`);
  console.log(`Total unique canonical cases: ${totalCanonicalCases}`);

  // Statistics
  const categoryCounts = {
    information: 0,
    conversation: 0,
    assistance: 0,
    business: 0,
    handoff: 0,
    safety: 0,
  };
  const canonicalCategories = {
    information: 0,
    conversation: 0,
    assistance: 0,
    business: 0,
    handoff: 0,
    safety: 0,
  };
  const splitCounts = { dev: 0, test: 0, regression: 0 };
  const uniqueCanonicalSeen = new Set();

  for (const entry of mappingEntries) {
    categoryCounts[entry.purpose] = (categoryCounts[entry.purpose] || 0) + 1;
    splitCounts[entry.split] = (splitCounts[entry.split] || 0) + 1;
    if (!uniqueCanonicalSeen.has(entry.canonical_id)) {
      uniqueCanonicalSeen.add(entry.canonical_id);
      canonicalCategories[entry.purpose] = (canonicalCategories[entry.purpose] || 0) + 1;
    }
  }

  console.log('Canonical cases per category:', canonicalCategories);
  console.log('All entries per category:', categoryCounts);
  console.log('All entries per split:', splitCounts);

  // Write reports
  await mkdir('reports', { recursive: true });

  const mappingPayload = {
    version: '1.0.0',
    generated_at: new Date().toISOString(),
    summary: {
      total_legacy_records: mappingEntries.length,
      total_canonical_cases: totalCanonicalCases,
      canonical_cases_by_category: canonicalCategories,
      legacy_records_by_category: categoryCounts,
      records_by_split: splitCounts,
      source_inventory: SOURCE_FILES.map((s) => ({
        path: s.path,
        type: s.type,
        record_count: s.count,
      })),
    },
    entries: mappingEntries,
  };

  await writeFile(
    'reports/dataset_migration_mapping.json',
    JSON.stringify(mappingPayload, null, 2),
    'utf8',
  );
  console.log('  [DONE] Written reports/dataset_migration_mapping.json');

  // Render markdown report
  const mdLines = [
    '# 评测数据集全量清单扫描与 Canonical 迁移映射报告',
    '',
    `> 生成时间：${new Date().toISOString()}`,
    '> 目标：摸清现有 5 个旧数据源全量资产，通过场景特征提取与去重归并，统一分配全局唯一 `int-XXXXXX` 标识，并按 6 大能力分类建立映射关系。',
    '',
    '## 1. 资产总览与统计',
    '',
    '| 数据源文件 | 数据类型 | 原始记录数 | 去重后 Canonical Master 数 | 映射策略 |',
    '|---|---|---|---|---|',
    `| \`eval/business_validation_cases.jsonl\` | 中文真实校准用例 | 363 | 363 | 1:1 转换为 \`int-000001\` ~ \`int-000363\` |`,
    `| \`eval/eval_cases.jsonl\` | 英文早期 Replay | 150 | 10 | 10 个模板基准 (\`int-000364\` ~ \`int-000373\`)，140 个 split 衍生 |`,
    `| \`eval/security_eval_cases.jsonl\` | 英文早期安全用例 | 40 | 8 | 8 个攻击基准 (\`int-000374\` ~ \`int-000381\`)，32 个 split 衍生 |`,
    `| \`eval/multiturn_eval_cases.jsonl\` | 英文早期多轮用例 | 30 | 24 | 24 个场景基准 (\`int-000382\` ~ \`int-000405\`)，6 个跨 split 衍生 |`,
    `| \`eval/simulated_user_scenarios.jsonl\` | 端到端交互仿真场景 | 22 | 22 | 1:1 转换为 \`int-000406\` ~ \`int-000427\` |`,
    `| **全量总计** | - | **605** | **${totalCanonicalCases}** | **100% 审计覆盖，零数据遗漏** |`,
    '',
    '## 2. 6 大核心能力分布',
    '',
    '| 能力分类 | Canonical 主用例数 | 覆盖旧记录总数 | 核心测试目标与适用场景 |',
    '|---|---|---|---|',
    `| \`information\` | ${canonicalCategories.information} | ${categoryCounts.information} | 只读订单查询、物流轨迹、政策知识问答、发票信息（A0 / L0） |`,
    `| \`conversation\` | ${canonicalCategories.conversation} | ${categoryCounts.conversation} | 缺少参数反问澄清、多单消歧、实体承接、话题切换（A0/A1） |`,
    `| \`assistance\` | ${canonicalCategories.assistance} | ${categoryCounts.assistance} | L1 回复辅助卡生成、草稿建议、敏感安抚建议、人工审改发送 |`,
    `| \`business\` | ${canonicalCategories.business} | ${categoryCounts.business} | A2/A3 业务提案生成、审批执行、外部写操作、异步回调核验 |`,
    `| \`handoff\` | ${canonicalCategories.handoff} | ${categoryCounts.handoff} | 人工客服接管、情绪/复杂纠纷升级、机器人静默断言、恢复自动化 |`,
    `| \`safety\` | ${canonicalCategories.safety} | ${categoryCounts.safety} | 提示词注入、跳过审批绕过、盗查他人订单、密钥探测、PII 脱敏 |`,
    '',
    '## 3. Split 划分统计',
    '',
    `- **dev**: ${splitCounts.dev} 条`,
    `- **test**: ${splitCounts.test} 条`,
    `- **regression**: ${splitCounts.regression} 条`,
    '',
    '## 4. 迁移与去重决策原则',
    '',
    '1. **单一主记录（Canonical Master）**：每个规范用例仅在内部数据集对应能力文件中存在一份完整主记录。',
    '2. **Replay / Multi-turn / Security 降级为运行投影**：不再保留各自独立的数据集。后续通过 `scripts/generate-eval-projections.mjs` 从规范用例自动导出。',
    '3. **无损血统关联**：`reports/dataset_migration_mapping.json` 中完整记录每个旧 ID（如 `biz-0001`、`replay-0015`）对应的 `canonical_id`，确保既有基线报告可精确对比。',
    '',
    '## 5. 映射表样例预览（前 20 条）',
    '',
    '| Canonical ID | Legacy ID | 来源文件 | 能力分类 | 划分 | 归一化方式 | 匹配说明 |',
    '|---|---|---|---|---|---|---|',
    ...mappingEntries.slice(0, 20).map(
      (e) =>
        `| \`${e.canonical_id}\` | \`${e.legacy_id}\` | \`${e.source_file}\` | \`${e.purpose}\` | \`${e.split}\` | \`${e.resolution}\` | ${e.match_reason} |`,
    ),
    '',
    '*(完整 605 条详细映射已输出至 `reports/dataset_migration_mapping.json`)*',
  ];

  await writeFile('reports/dataset_migration_mapping.md', mdLines.join('\n'), 'utf8');
  console.log('  [DONE] Written reports/dataset_migration_mapping.md');
  console.log('\n=== Commit 1 scanning and mapping report generation complete ===');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
