BEGIN;

-- P0.2 回复路径独立于业务方案(见 docs/product-interaction-boundary-adjustments.md §4.1、§4.2)。
--
-- 目标边界:
--   * 回复辅助卡片 = 资料展示,仅供客服判断,不对客发送。
--   * 回复草稿     = 客服组织的对客文字,点击发送后才经 Adapter 发到原会话。
--   * 回复路径不适用审批与"退回拟案",也不适用业务方案修订次数上限。
--   * 辅助卡纠错入口是给 AI 的调查反馈,不直接覆盖已确认的外部事实。

-- 1. 新增"待回复"工作态。回复不再进入 waiting_approval(那是业务方案的审批态)。
ALTER TABLE business_work_items
  DROP CONSTRAINT IF EXISTS business_work_items_state_check;
ALTER TABLE business_work_items
  ADD CONSTRAINT business_work_items_state_check
  CHECK(state IN ('collecting','waiting_customer','waiting_reply','waiting_approval','executing','waiting_external','needs_attention','closed'));

-- 2. 存量待审批的回复方案作废:回复改走草稿,不再有可执行的回复方案。
--    历史行保留 kind='public_reply' 以满足既有 CHECK,但不再可执行。
UPDATE business_plans
   SET state='superseded'
 WHERE kind='public_reply' AND state='pending';

-- 3. 回复草稿:独立于 business_plans 的发送载体。
CREATE TABLE IF NOT EXISTS business_reply_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_item_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  -- 草稿正文加密存储;哈希用于发送前的陈旧校验(不静默覆盖他人草稿)。
  body_ciphertext text NOT NULL,
  body_hash text NOT NULL CHECK(body_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'editing'
    CHECK(state IN ('editing','sending','sent','send_failed','send_outcome_unknown','discarded')),
  author_id text NOT NULL,
  -- 草稿创建时的会话上下文,用于发送前比对:上下文变化即拒绝发送。
  base_generation bigint NOT NULL,
  base_ownership_epoch bigint NOT NULL,
  base_connection_version integer NOT NULL,
  command_id uuid,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id)
);
-- 同一工作项同时只能有一份未发出的草稿。
CREATE UNIQUE INDEX IF NOT EXISTS business_reply_drafts_active_uniq
  ON business_reply_drafts(tenant_id,work_item_id)
  WHERE state IN ('editing','sending');

-- 4. 重新核实请求:辅助卡"指出问题/重新核实"入口的输入。
--    这是给 AI 的调查反馈,不是对客回复,也不直接修改已确认的业务事实。
--
--    说明:辅助卡片本身是**派生读模型**(由 work facts + 观察来源 + 待核实项推导),
--    不落表——避免与实际事实产生漂移。只有客服输入的重新核实请求需要持久化。
CREATE TABLE IF NOT EXISTS business_requery_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  work_item_id uuid NOT NULL,
  author_id text NOT NULL,
  -- 客服输入"哪里不准确、需要重新查什么"。
  note text NOT NULL,
  -- 可选的结构化焦点,便于调查定向。
  focus text,
  state text NOT NULL DEFAULT 'queued'
    CHECK(state IN ('queued','running','completed','failed')),
  outcome text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,work_item_id) REFERENCES business_work_items(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS business_requery_requests_open_idx
  ON business_requery_requests(tenant_id,work_item_id)
  WHERE state IN ('queued','running');

-- 5. 会话沟通占用推导索引:待回复工作项与编辑中的草稿决定 L1 占用。
CREATE INDEX IF NOT EXISTS business_work_items_waiting_reply_idx
  ON business_work_items(tenant_id,connection_id,conversation_id)
  WHERE state='waiting_reply';

COMMIT;
