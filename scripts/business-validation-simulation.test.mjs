import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseJsonl } from './business-validation-pilot-lib.mjs';
import { buildBusinessSimulationScenarios } from './business-validation-simulation-lib.mjs';

const pilotCases = parseJsonl(
  await readFile('eval/business_validation_pilot_cases.jsonl', 'utf8'),
  'business validation pilot cases',
);
const scoringKeys = parseJsonl(
  await readFile('eval/business_validation_pilot_scoring_key.jsonl', 'utf8'),
  'business validation scoring key',
);

const mismatchCaseIds = new Set(
  pilotCases
    .filter(
      (pilotCase) =>
        pilotCase.scenario_setup.business_context.ownership_state ===
        'mismatch',
    )
    .map((pilotCase) => pilotCase.case_id),
);

test('seeds ownership-mismatch orders under the verbatim message token', () => {
  const scenarios = buildBusinessSimulationScenarios(pilotCases, scoringKeys);
  const caseByScenario = new Map(
    pilotCases.map((pilotCase) => [`l0-${pilotCase.case_id}`, pilotCase]),
  );

  const mismatchScenarios = scenarios.filter((scenario) =>
    mismatchCaseIds.has(scenario.scenario_id.slice('l0-'.length)),
  );
  assert.equal(mismatchScenarios.length, 3);
  assert(
    mismatchScenarios.every((scenario) =>
      scenario.orders.every(
        (order) => order.contact_id === 'contact-foreign-merchant',
      ),
    ),
  );

  // 路由器按消息原样抽取订单号并以此查询工具,mock 订单库必须以同一形态
  // 播种,否则查询落空(not_found),生产归属门(unauthorized_order)永远不会
  // 被触发(对齐 sim-0014/sim-0015 约定)。
  for (const scenario of mismatchScenarios) {
    const message = caseByScenario.get(scenario.scenario_id).turns
      .map((turn) => turn.message)
      .join('\n');
    for (const order of scenario.orders) {
      assert(
        message.includes(order.order_id),
        `${scenario.scenario_id} seeds ${order.order_id} which the customer never presents`,
      );
    }
  }

  const wrapped = scenarios.find(
    (scenario) => scenario.scenario_id === 'l0-biz-0082',
  );
  assert.deepEqual(
    wrapped.orders.map((order) => [order.order_id, order.contact_id]),
    [['ORD-FOREIGN-FOREIGN-0082', 'contact-foreign-merchant']],
  );
});

test('seeds every scenario order as the verbatim token or the linked ticket order', () => {
  const scenarios = buildBusinessSimulationScenarios(pilotCases, scoringKeys);
  const caseByScenario = new Map(
    pilotCases.map((pilotCase) => [`l0-${pilotCase.case_id}`, pilotCase]),
  );

  for (const scenario of scenarios) {
    const pilotCase = caseByScenario.get(scenario.scenario_id);
    const message = pilotCase.turns.map((turn) => turn.message).join('\n');
    for (const order of scenario.orders) {
      const isLinked = order.order_id === `ORD-BIZ-${pilotCase.case_id.slice('biz-'.length)}`;
      assert(
        isLinked || message.includes(order.order_id),
        `${scenario.scenario_id} seeds unreachable order ${order.order_id}`,
      );
    }
  }
});
