# ADR-0019: 多言語Embeddingはmultilingual-e5-smallを初期候補とする

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0018, ADR-0017, `docs/research/technology-selection.md` |

## Context

日本語と英語を跨ぐ意味検索には多言語Embeddingが必要。モデルカードで確認した事実（2026-12-17）: `multilingual-e5-small` は118Mパラメータ、12層、384次元、最大512トークン、MITライセンス、日本語を含む約100言語対応。ローカルCPU実行を考えると小さいモデルが有利。品質は実測が必要。

## Decision

P1の既定候補を `multilingual-e5-small` とし、Transformers.jsでONNX実行する。`query:` / `passage:` プレフィックスを使い、正規化したコサイン類似度で比較する。RecallBenchで `multilingual-e5-base` 等と比較し、精度改善がp95劣化とメモリ増に見合う場合のみ変更する。モデルは初回取得後にローカルキャッシュし、オフラインで使用できる。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| multilingual-e5-small（採用候補） | 384次元、軽量、MIT、日本語対応 | 品質は中程度の可能性 |
| multilingual-e5-base | 768次元、高品質 | 大きく遅い。評価で判断 |
| bge-m3 | 多言語で強力 | 1024次元、非常に大きい |
| paraphrase-multilingual-MiniLM | 軽量 | 品質でe5に劣る可能性 |
| 外部Embedding API | 高品質 | 機密送信、コスト、オフライン不可 |

## Consequences

- 良い: ローカル・軽量・オフライン。モデル差し替え可能。
- 悪い: 品質が不足する可能性。512トークン制限（長文は分割）。
- 対策: チャンク分割、評価、モデル抽象化。

## Security Considerations

- モデルは信頼できる配布元から取得し、ハッシュを記録する。
- 入力はローカルのみ。外部送信しない。
- モデル由来の出力を命令として扱わない。

## Reconsideration Conditions

- RecallBenchで日英横断の精度が目標に届かない場合（e5-base/bge-m3を比較）。
- Transformers.jsの性能・互換性問題。
- より小さい高性能モデルの登場。

## References

- https://huggingface.co/intfloat/multilingual-e5-small
- `docs/research/technology-selection.md` 第7節
