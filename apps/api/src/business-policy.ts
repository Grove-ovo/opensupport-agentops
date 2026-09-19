import type { Pool } from 'pg';
import { BusinessError } from '@opensupport/business-runtime';
import { runRAGEvidencePipeline } from '@opensupport/rag';
import { maskPII } from '@opensupport/pii';
import { ProductionE2ERepository } from './e2e-repository.js';
import { lexicalRagConfig } from './lexical-rag-config.js';

/** Only explicitly scoped, immutable published text may become a reply draft.
 * This readonly port has no business connector or LLM/write dependency. */
export function createBusinessPolicyAnswerer(pool: Pool) {
  const repository = new ProductionE2ERepository(pool);
  return async (tenant: string, store: string, question: string) => {
    const rows = (await pool.query<{ id: string }>(
      "SELECT id FROM policy_versions WHERE tenant_id=$1 AND status='published' AND jsonb_typeof(metadata->'store_scope_ids')='array' AND metadata->'store_scope_ids' @> $2::jsonb",
      [tenant, JSON.stringify([store])],
    )).rows;
    if (rows.length !== 1) throw new BusinessError('policy_unavailable', 422);
    const version = rows[0]!.id;
    // CJK lexical retrieval loads chunks locally: bound corpus before loading.
    const size = (await pool.query<{ chunks: number; bytes: string }>(
      'SELECT count(*)::int AS chunks,coalesce(sum(octet_length(content)),0)::text AS bytes FROM policy_chunks WHERE tenant_id=$1 AND policy_version_id=$2', [tenant, version],
    )).rows[0]!;
    if (size.chunks > 2000 || Number(size.bytes) > 8 * 1024 * 1024)
      throw new BusinessError('policy_corpus_too_large', 422);
    const bundle = await runRAGEvidencePipeline({ tenantId: tenant, policyVersionId: version,
      query: maskPII(question).result.masked_text, config: lexicalRagConfig(tenant) }, {
      retrieveLexical: request => repository.searchPolicyChunksLexical(request.tenant_id, request.policy_version_id, request.query, request.limit),
      retrieveVector: () => [],
    });
    if (bundle.gate.blocking || !bundle.evidence.length)
      throw new BusinessError(`policy_${bundle.gate.reason_codes[0] ?? 'unavailable'}`, 422);
    const text = bundle.evidence.map(e => maskPII(e.excerpt).result.masked_text).join('\n\n');
    if (!text.trim() || text.length > 20000) throw new BusinessError('policy_unavailable', 422);
    return { text, policy_version: version, sources: bundle.evidence.map(e => e.evidence_id) };
  };
}
