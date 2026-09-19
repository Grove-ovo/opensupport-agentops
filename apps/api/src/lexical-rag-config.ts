import type { RAGPipelineConfig } from '@opensupport/shared';

const LEXICAL_RETRIEVAL_CONFIG_ID = '7a1f2b3c-4d5e-6f70-8a9b-0c1d2e3f4a5b';

export function lexicalRagConfig(tenantId: string): RAGPipelineConfig {
  return {
    id: LEXICAL_RETRIEVAL_CONFIG_ID,
    tenant_id: tenantId,
    version: 1,
    lexical_weight: 1,
    vector_weight: 0,
    lexical_limit: 8,
    vector_limit: 1,
    top_k: 4,
    score_threshold: 0.02,
    embedding_model: 'none',
    embedding_dimensions: 1536,
    is_active: true,
    config_hash: 'lexical-v1',
    query_rewrite_enabled: false,
    max_query_chars: 512,
  };
}

