/**
 * Embedding port and the optional Transformers.js adapter (DENSE-001/002/007).
 *
 * The retrieval code never depends on a concrete model: it only sees this
 * port. The adapter is lazy, isolates load/inference failures, caches the
 * model on disk and keeps inference local.
 */

export interface EmbeddingModel {
  /** Stable model identifier; stored next to every vector. */
  readonly id: string;
  /** Output dimensions, when known before the first inference. */
  readonly dimensions?: number;
  embed(texts: readonly string[]): Promise<Float32Array[]>;
}

export type EmbeddingInputKind = "query" | "passage";

const E5_PREFIX: Readonly<Record<EmbeddingInputKind, string>> = {
  query: "query: ",
  passage: "passage: ",
};

/** E5 convention: queries and passages are prefixed differently (DENSE-002). */
export function e5Input(kind: EmbeddingInputKind, text: string): string {
  return `${E5_PREFIX[kind]}${text.trim()}`;
}

/** L2 normalization, so cosine similarity is the dot product (DENSE-002). */
export function l2Normalize(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const magnitude = Math.sqrt(sum);
  const out = new Float32Array(vector.length);
  if (magnitude === 0) return out;
  for (let i = 0; i < vector.length; i += 1) out[i] = (vector[i] ?? 0) / magnitude;
  return out;
}

export const E5_MAX_TOKENS = 512;

const CJK = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;

/**
 * Conservative token cost: one per CJK character, a quarter per ASCII letter
 * or space, half per digit/punctuation and one per anything else (emoji and
 * symbols tokenize badly). Over-estimating only makes chunks smaller.
 */
function tokenCost(char: string): number {
  if (CJK.test(char)) return 1;
  if (/[A-Za-z\s]/.test(char)) return 0.25;
  if (/[0-9\p{P}]/u.test(char)) return 0.5;
  return 1;
}

/** Conservative token estimate used for chunking, never for truncation. */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const char of text) tokens += tokenCost(char);
  return Math.ceil(tokens);
}

function hardSplit(piece: string, maxTokens: number): string[] {
  const out: string[] = [];
  let current = "";
  let tokens = 0;
  for (const char of piece) {
    const cost = tokenCost(char);
    if (current.length > 0 && tokens + cost > maxTokens) {
      out.push(current);
      current = "";
      tokens = 0;
    }
    current += char;
    tokens += cost;
  }
  if (current.length > 0) out.push(current);
  return out;
}

/**
 * Splits a passage into E5-sized chunks on sentence boundaries (DENSE-002).
 * Every chunk is at most `maxTokens` by the conservative estimate.
 */
export function chunkText(text: string, maxTokens = E5_MAX_TOKENS): string[] {
  const trimmed = text.trim();
  if (trimmed.length === 0) return [];
  if (estimateTokens(trimmed) <= maxTokens) return [trimmed];

  const pieces = trimmed.split(/(?<=[。．！？!?\n])/u).filter((piece) => piece.trim().length > 0);
  const chunks: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim().length > 0) chunks.push(current.trim());
    current = "";
  };
  for (const piece of pieces) {
    if (estimateTokens(piece) > maxTokens) {
      flush();
      chunks.push(...hardSplit(piece.trim(), maxTokens));
      continue;
    }
    if (current.length > 0 && estimateTokens(current + piece) > maxTokens) flush();
    current += piece;
  }
  flush();
  return chunks;
}

export type EmbeddingUnavailableReason =
  "not-installed" | "load-failed" | "out-of-memory" | "inference-failed";

/** A recoverable dense-arm failure; the search continues with other arms. */
export class EmbeddingUnavailableError extends Error {
  constructor(
    readonly reason: EmbeddingUnavailableReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "EmbeddingUnavailableError";
  }
}

function isOutOfMemory(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /out of memory|outofmemory|oom|bad_alloc|allocation failed|cannot allocate/i.test(message);
}

/** Minimal shape of @huggingface/transformers used by the adapter. */
export interface FeatureExtractorOutput {
  tolist(): number[][];
}

export type FeatureExtractor = (
  texts: string[],
  options?: Record<string, unknown>,
) => Promise<FeatureExtractorOutput>;

export interface TransformersLike {
  pipeline(
    task: "feature-extraction",
    model: string,
    options?: Record<string, unknown>,
  ): Promise<FeatureExtractor>;
  env: {
    cacheDir?: string;
    allowRemoteModels?: boolean;
    localModelPath?: string;
  };
}

export interface TransformersEmbeddingOptions {
  /** Stable id recorded with vectors. Defaults to "multilingual-e5-small". */
  id?: string;
  /** Hugging Face model id. */
  model?: string;
  /** Local model cache directory (DENSE-007). */
  cacheDir?: string;
  /** Never fetch from the network; only the cache is used. */
  offline?: boolean;
  /** Quantization hint passed to the pipeline. */
  dtype?: string;
  /** Test seam; production lazily imports the optional package. */
  load?: () => Promise<TransformersLike>;
}

export const DEFAULT_EMBEDDING_ID = "multilingual-e5-small";
export const DEFAULT_EMBEDDING_MODEL = "Xenova/multilingual-e5-small";

/**
 * Transformers.js adapter: the model is loaded on first use, cached locally
 * and any load/inference failure surfaces as EmbeddingUnavailableError so the
 * dense arm can be disabled instead of failing the search (DENSE-001).
 */
export class TransformersEmbeddingModel implements EmbeddingModel {
  readonly id: string;
  readonly dimensions?: number;
  private readonly model: string;
  private readonly cacheDir: string | undefined;
  private readonly offline: boolean;
  private readonly dtype: string;
  private readonly loadLib: (() => Promise<TransformersLike>) | undefined;
  private extractor: Promise<FeatureExtractor> | undefined;

  constructor(options: TransformersEmbeddingOptions & { dimensions?: number } = {}) {
    this.id = options.id ?? DEFAULT_EMBEDDING_ID;
    this.model = options.model ?? DEFAULT_EMBEDDING_MODEL;
    this.cacheDir = options.cacheDir;
    this.offline = options.offline ?? false;
    this.dtype = options.dtype ?? "q8";
    this.loadLib = options.load;
    if (options.dimensions !== undefined) this.dimensions = options.dimensions;
  }

  private loadLibrary(): Promise<TransformersLike> {
    if (this.loadLib) return this.loadLib();
    // Optional dependency: a variable specifier keeps it out of static
    // resolution and out of the required dependency graph.
    const specifier = "@huggingface/transformers";
    return import(specifier) as Promise<TransformersLike>;
  }

  private async loadOnce(): Promise<FeatureExtractor> {
    let library: TransformersLike;
    try {
      library = await this.loadLibrary();
    } catch (error) {
      throw new EmbeddingUnavailableError(
        "not-installed",
        "@huggingface/transformers is not installed; the dense arm is disabled",
        { cause: error },
      );
    }
    if (this.cacheDir !== undefined) library.env.cacheDir = this.cacheDir;
    if (this.offline) library.env.allowRemoteModels = false;
    try {
      return await library.pipeline("feature-extraction", this.model, { dtype: this.dtype });
    } catch (error) {
      if (isOutOfMemory(error)) {
        throw new EmbeddingUnavailableError(
          "out-of-memory",
          "the embedding model did not fit in memory",
          {
            cause: error,
          },
        );
      }
      throw new EmbeddingUnavailableError(
        "load-failed",
        `failed to load the embedding model: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  /** The extractor promise is shared; a failure resets it so the next call retries. */
  private load(): Promise<FeatureExtractor> {
    if (!this.extractor) {
      this.extractor = this.loadOnce().catch((error: unknown) => {
        this.extractor = undefined;
        throw error;
      });
    }
    return this.extractor;
  }

  async embed(texts: readonly string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const extractor = await this.load();
    try {
      const output = await extractor([...texts], { pooling: "mean", normalize: false });
      return output.tolist().map((row) => l2Normalize(Float32Array.from(row)));
    } catch (error) {
      throw new EmbeddingUnavailableError(
        isOutOfMemory(error) ? "out-of-memory" : "inference-failed",
        `embedding inference failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
}
