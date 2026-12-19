import { type EmbeddingModel, e5Input, l2Normalize } from "./dense/model.js";
import type { SearchEngine, SearchOptions, SearchResponse } from "./engine.js";

export interface SearchServiceDenseOptions {
  model: EmbeddingModel;
  minSimilarity?: number;
  maxScanBytes?: number;
}

/**
 * Async query embedding in front of the synchronous engine. Any embedding
 * failure disables the dense arm for this query and the lexical arms keep
 * answering (DENSE-001); no error reaches the caller.
 */
export class SearchService {
  constructor(
    private readonly engine: SearchEngine,
    private readonly dense?: SearchServiceDenseOptions,
  ) {}

  async search(raw: string, options: SearchOptions): Promise<SearchResponse> {
    if (!this.dense) return this.engine.search(raw, options);
    let queryVector: Float32Array | undefined;
    try {
      const [vector] = await this.dense.model.embed([e5Input("query", raw)]);
      // An all-zero embedding has no direction and would rank every document.
      if (vector && vector.some((value) => value !== 0)) queryVector = l2Normalize(vector);
    } catch {
      queryVector = undefined;
    }
    if (!queryVector) {
      const response = this.engine.search(raw, options);
      return {
        ...response,
        plan: { ...response.plan, degraded: [...new Set([...response.plan.degraded, "dense"])] },
      };
    }
    return this.engine.search(raw, {
      ...options,
      dense: {
        modelId: this.dense.model.id,
        queryVector,
        ...(this.dense.minSimilarity !== undefined
          ? { minSimilarity: this.dense.minSimilarity }
          : {}),
        ...(this.dense.maxScanBytes !== undefined ? { maxScanBytes: this.dense.maxScanBytes } : {}),
      },
    });
  }
}
