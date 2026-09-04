// canonical 入站事件契约已冻结至 platform.ts(2026-09-04)。
// 此处 re-export 保持既有导入路径兼容;新代码请从 platform 模块导入。
export type {
  CanonicalInboundEvent,
  CanonicalInboundEventSource,
} from './platform.js';
