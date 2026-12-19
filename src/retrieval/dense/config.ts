import type { SchneeConfig } from "../../shared/config.js";
import { type EmbeddingModel, TransformersEmbeddingModel } from "./model.js";

/** multilingual-e5-small output dimensions. */
export const E5_DIMENSIONS = 384;

/** Builds the configured embedding model; undefined keeps the dense arm off. */
export function configuredEmbeddingModel(
  config: SchneeConfig,
  defaultCacheDir?: string,
): EmbeddingModel | undefined {
  const embeddings = config.retrieval.embeddings;
  if (!embeddings.enabled) return undefined;
  const cacheDir = embeddings.cacheDir ?? defaultCacheDir;
  return new TransformersEmbeddingModel({
    model: embeddings.model,
    ...(cacheDir !== undefined ? { cacheDir } : {}),
    offline: embeddings.offline,
    dimensions: E5_DIMENSIONS,
  });
}

export function configuredDenseOptions(config: SchneeConfig): {
  minSimilarity?: number;
  maxScanBytes: number;
} {
  const embeddings = config.retrieval.embeddings;
  return {
    ...(embeddings.minSimilarity !== undefined ? { minSimilarity: embeddings.minSimilarity } : {}),
    maxScanBytes: embeddings.maxScanBytes,
  };
}
