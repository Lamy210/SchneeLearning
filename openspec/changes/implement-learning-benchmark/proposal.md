## Why

検索評価だけでは「学習が実際に役立つか」を測れない。Skill適用による改善とモデル能力差を混同せず、誤学習・過剰一般化・コストを測定する必要がある。`docs/evaluation/learningbench.md` を実装可能なChangeとして確立する。

## What Changes

- タスクハーネス（固定リポジトリ状態、モデル、シード、試行）を実装する。
- 条件A〜G2（学習なし、Lesson、Lesson+Memory、Skill自動生成、検証・承認、Skill進化、日英検索、クライアント間共有）を実装する。
- 指標（指摘再発率、同一エラー再発率、Skill適用成功率、テスト成功率、手戻り、修正時間、トークン、コスト、不適切知識生成率、誤学習率、不適切一般化率、適切Skill生成率、Skill更新改善率、他リポジトリ転用、クライアント間共有効果）を実装する。
- ブラインド人手採点と分散・信頼区間を実装する。
- dev/test分離とリーク検査を実装する。

## Capabilities

### New Capabilities

- `learning-evaluation`: 学習効果のタスクハーネス、条件、指標、採点、報告。

### Modified Capabilities

## Impact

- `bench/learning/` と `src/cli/bench/learn`。
- 実データを使う場合は匿名化する。
- 評価はモデル能力差と学習効果を分離する。
