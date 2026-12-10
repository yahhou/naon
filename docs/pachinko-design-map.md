# Naon パチンコ風トレーニング演出 — 設計ノート(実装前)

まだコードは変更していません。この文書は現状調査の結果と設計のたたき台です。

---

## 1. 现状調査

### 1-1. トレーニング機能(学習コア)

- `src/components/TrainingView.tsx`
  - 2つの独立モード: `regular`(未習得カードのスケジューラ) / `mastered`(習得済み・無書き込み)。
  - カード = 英文例 + 用語 / 意味非表示→タップで解除 / `Forgot` / `Remember` ボタン(`FEEDBACK_MS = 1100ms` のフィードバックフラッシュ中は次カードへ進まない)。
  - Forgot カードは再生扱い: **現在のラウンド末尾に1回だけ再投入**(`requeuedRef`)。
  - regular モードのみ `applyAnswerToState` → `dbService.applyTrainingAnswer(state, log)` で状態/ログをアトミック永続化, XP 付与(`levelFromXp`, `totalXp`)。
  - キーボード: → = Remembered, ← = Forgot, Space = 意味表示, m/r = モード切替。
  - キュー完了でラウンドサマリー表示。
- `src/services/training.ts`:`buildQueue`, `applyAnswerToState`, `isMasteredState`, `levelFromXp`, `pickExample`, `TrainingCard`。
- **重要**: 学習データ(`TrainingState` / `TrainingLog`)は演出と完全に独立。現状の演出呼び出しはUIのみ副作用なし(`UI-only; runs in BOTH modes and never touches training data`)。

### 1-2. 旧「演出」システム(=廃止済みのドラゴンボール)

旧 forms システムは**2026-10 に全量削除済み**: `src/animations/forms.ts` / `formsRules.ts`, `src/components/SpriteStage.tsx`, `src/services/formAudio.ts` / `formsStore.ts`, `src/components/FormsSettings.tsx`, `src/assets/forms/`, DB ストア `formsConfig` + `formAssets`, transfer の forms 携行, smoke スクリプト。現行で生き残っているオーディオ機構は `src/services/mapMusic.ts`(マップ BGM)のみ。設計資料は `docs/pachinko-design.md` 附録参照。

### 1-3. `pokemon/` フォルダの資産調査(実測)

**音(`pokemon/sound/`)**

| フォルダ | 内容 | 実測サイズ |
|---|---|---|
| `music/` | BGM 51曲(mp3)。対戦: `22/23/24/25`(ジム・トレーナー・野生・ライバル), ファンファーレ系 `26/27/28/45/46/47/48/49/50/51`, システム `01/02`(オープニング), `42/43/44`(トレーナー登場) など | **287MB** |
| `Cries/` | 151体分の鳴き声 wav(`1.wav`〜`151.wav`, 図鑑番号) | 12MB |
| `moves/` | 技エフェクト wav 約370ファイル。バリアント命名 `X.ps1/X.ps2/X.ps3/XDirect/XDelay/XSingle`(例: `Thunderbolt1..3`, `ThunderboltDirect`) | 105MB |
| `general/` | システムSFX wav 約110ファイル。`SFX_SLOTS_STOP_WHEEL` / `SFX_SLOTS_NEW_SPIN` / `SFX_SLOTS_REWARD`(スロット演出にそのまま使える), `SFX_BALL_TOSS` / `SFX_BALL_POOF` / `SFX_START_MENU` / `SFX_FAINT_THUD` / `SFX_FAINT_FALL` / `SFX_LEVEL_UP` / `SFX_GET_ITEM_1/2` / `SFX_SHOOTING_STAR` / `SFX_DENIED` / `SFX_PAUSE_MENU` / `SFX_CAUGHT_MON` など | 15MB |

**画像(`pokemon/pokemon_stripes/`)**

- 拡張子は `.aseprite`(実行時そのままは読めない)。
- **本機に Aseprite 1.3.7(`/Applications/Aseprite.app`)があり, CLI で全ファイルの PNG 書き出しを検証済み(成功)**。
- 実測寸法(Aseprite CLI で書き出した PNG):

| ファイル | 寸法(px) | 中身 |
|---|---|---|
| `pokemon_front` | 560×896 | 151匹対戦スプライト, 56×56 セル 10列×16行(進化前を含む) |
| `pokemon_back` | 320×512 | プレイヤー側ポケモン背面, 56×56 系 |
| `trainers` | 560×280 | ジムリーダー / 四天王(カンナ・シバ・キク・ワタル含む) / ライバル他 56×28 系 |
| `trainers_back` | — | トレーナー背面 |
| `battle_UI` | 500×500 | HPバー / レベル表記 / メッセージウィンドウ / コマンドウィンドウ / 球アイコン(○6種) / 矢印 |
| `moves` | 80×1024 | 各技のタイルエフェクト(音と対になる攻撃演出タイル) |
| `Pokemon Attacks.png` | 別冊PNG | 技タイルセット(視覚確認済み) |
| `characters_overworld` など | — | フィールド/ステータス/図鑑等 |

- **無いもの(要確認/提案)**: 初代の都会ビジュアル以外に「下部詳細画」はない。
  1. **初代フォント** — `pokemon/` 内にフォント素材なし。日本語の「○○は〜したい」といった文面を“初代風”に表示するには等幅ビットマップフォントの別途導入が必要。
  2. 野生ポケモンの遭遇演出に必要な**場面(草むら/通路など)の背景**がない(白背景+ポケモン+UIパネルのみ)。
  3. モンスターボール投げ/ポジションの詳細差分(球は battle_UI 内の○6種のみ)。

### 1-4. 技術的制約(pokemon 表示について)

- Vite は `?url` import で mp3/wav/png をオフライン配下に置ける。**ただし steam: 287MB(music) 全量を束にすると因縁+巨大化する** → 演出で使う曲だけ import(例: 22/24/26/28/49/50 等)。
- wav 鳴き声(Cries 12MB)の全量 import は可能。
- moves は 105MB 全量は不明箇所で使用分だけ選定。

---

## 2. 全体設計(たたき台)

### 分離原則

```
TrainingView(学習フロー・完全維持)
    │  onAnswer(result) ※忘却/覚えて押下の1回ずつが引鉄
    ▼
lottery(純粋関数, 表/重み/確変フラグ ← 設定一元)
    │  outcome
    ▼
performanceScripts(演出定義 ID + 手順 + 音まわし)
    │
    ▼
PachinkoStage(描画) + 再生エンジン
```

- **学習側には一切の破壊的変更を入れない**。ボタンの onClick に 1 フック(`TrainingView → pachinko.onAnswer(result, card.vocab.id)`)するだけに留める。
- 演出中も次カードが出せる(演出は裏で再生/キュー)。ただし先押しの干渉は避けたい:
  - 現状の `FEEDBACK_MS = 1100ms` のフィードバック引きは**そのまま**。演出は「現在の演出を中断して新しく鳴らす」ではなく「**Queue 化**」して再生する。
- **audio unlock**: Forget/Remember クリックを unlock 引き鉄として使い回し(`mapMusic.ts` と同型)。

### ステージ設計(案)

- `training` 画面の既存スプライト領域(カードのすぐ上)を丸ごと差し替え:
  - 初代ポケモンの対戦画面構成 “優しさ相応” — 240×144 系の縦横比の「対戦画面框」を CSS 再現:
    - 上: 敵ポケモン(Front スプライト) + 敵 HPバー( battle_UI 分)
    - 下: 味方(Back スプライト or 味方 HP ではなく ※学習の成績表示に差替) + メッセージウィンドウ
  - **メッセージウィンドウは学習内容を表示する**(例: 出題単語 / 例文の途中 / 「◯◯ forgot it!」ではなく学習文脈に沿う内容)。演出のため英語学習を止めない方針に合わせる。
- フォントは初代ビットマップを導入すると「本物感」が出るが、域外素材の追加になる(§1-3 の要確認 #1)。コスト論争あり → 確認事項。
- 再生エンジンは `mapMusic.ts` と同型の小型 WebAudio ラッパーを新設(旧 `formAudio.ts` は削除済み)。

### モード状態(案)

- `pachinkoMode: 'normal' | 'sure'`(確変)。
- 保存場所: 最初はセッションのみ(Redux/React state, タブ閉じで失効)。`localStorage` 持ち越しにするかは確認事項。

---

## 3. 演出設計(カタログ案)

演出は全部一覧化して config で確立状況を管理。ここは“案”であり、素材と合わせて最終決定します。

### 通常モードの演出(学習の 1 回ごとに抽選 → 演出)

| # | 演出名 | 流れ | 音(既存素材) | 結論の可能性 |
|---|---|---|---|---|
| N1 | 野性遭遇 | 草むら風点滅→野生ポケモン出現(Front スプライト slide-in)→鳴き声 | `SFX_BALL_POOF` + cry | ハズレ居多い。**大当り伏線としては弱い** |
| N2 | トレーナーバトル | トレーナー登場(trainers.aseprite)→ ポケモン投出(ball_tooss 逆向き?) | `42/43/44 Trainer Appears` | 中 |
| N3 | ジムリーダー対戦 | ジムリーダー登場→技エフェクト連打(moves タイル) | `22 Battle VS Gym` | **記念棒強め → 大当りに対して carries**  |
| N4 | ズキュン系の明快演出 | メッセージ「critical hit!」, 技タイル爆発 | `IMHIT_Damage` 系 | 弱小 |
| N5 | ポケモンゲット(当たった!!!) | 球投げ → 3 揺れ(SFX_SLOTSанных) → `SFX_CAUGHT_MON` + 名前表示 | `SFX_BALL_TOSS` + `SFX_SLOTS_...` x3 | **大当たりの入口(演出弱めで確変待ち表示)** |
| N6 | ただのメッセージ飛び出し | 今の英語の例文の進行だけ(演出なし) | なし | 最低頻度 |

### 確変モード(四天王バトル、自動進行)

1. 突入時: 王宮名乗り(カンナ→シバ→キク→ワタルとか順に)。`25 Last Battle` or 専用。
2. 1 ラウンド(=学習の筋ターン)ごとにバトル進行スプライト/技タイル演出 → 勝敗は**抽選**。
3. 継続時: 次の四天王へ( `SFX_LEVEL_UP` or `SFX_GET_ITEM_2` での勝利 int)。終了時: チャンピオン到達 or 四天王全員分 → `27/28 Victory` ファンファーレで「リーチ終了演出+表彰(Pokédex Rating)". 学習上の補強として「習得数」表示と併記。
4. 敗北時: `SFX_FAINT_FALL` → 通常モードへ戻す(学習データには影響なし)。

---

## 4. 抽選設計(たたき台)

- **一元化**: `src/…/pachinko/config.ts` に「演出確立状況・当たり率・確変継続率」を置く(全数値 = 定数オブジェ)。後からチューニング可能。
- トーコーパス: `onAnswer(result)` → 抽種を1 回引き(乱数ベース) → 現在のモード(`normal`/`sure`)で確率テーブルを選択。
- 同学習での継続性: 現状 FEEDBACK_MS 内の先行はキュー化済みなので, 抽選は 1 回引きにつき 1 回:。
- 文頭文言は、日本語フォントを導入するかによって変える(→ 確認事項)。

---

## 5. 実装計画(最小構成から)

- **Step 0 — アセット書き出し工程** `scripts/export-pokemon-assets.mjs`
  - Aseprite CLI で .aseprite → `src/assets/pokemon/*.png` への変換パイプ。
  - スプライトのセル座標(56px 格子・trainers の27名など)。
  - 音の URL 登録表 (`pokemon/audio.ts`/`assetRegistry.ts` = 旧 `forms.ts` builtin registry と同じ概念)。
- **Step 1 — 画像素材の引っ越し(検収)**: 56px 格子 + css 截り取り専用の `BattleStage` を新設(旧 `SpriteStage` は削除済み)。
- **Step 2 — 抽選モジュール(純粋)** + 単体テスト(`scripts/test-training.ts` に並列)。
- **Step 3 — 最初の1演出(野生遭遇)**を実装して動かす: `PachinkoStage` + TrainingView 1箇所の接続。旧ドラゴンボール演出は**削除済み**(残留コードなし)。
- **Step 4 — 通常モード演出の実装増設**(N2〜N6)。表示は config 主導。
- **Step 5 — 確変モード**突入/継続/終了のループ成立。四天王バトル演出 ID 3〜4 本。
- **Step 6 — 数値チューニング / 微調整**: 確定後に数値(config 定数)を実際の挙動に合わせて調整。

### 保留中の主要確認事項

| # | 質問 | 案(推奨) |
|---|---|---|
| 1 | 演出ステージの置き場所 | 既存の「ギミック描画域」を丸ごと差し替え(中央描画幅240px換算,倍率レンダリング) |
| 2 | Forget/Remember での抽選差 | 大当り率: Remember 高め / Forget 低め(Forget特典は「リカバリ抽選」だけ別枠) |
| 3 | 確変の持ち越し | タブ/アプリ終了でリセット(セッション限定) |
| 4 | 初代フォント導入 | 導入して「本物の英語 UI」にする or アプリ既存フォントで代用(後者なら素材追加ゼロ) |
| 5 | ドラゴンボール資産/FormsSettings | **解決済み**: 全量削除(2026-10) |

---

## 付録: Aseprite 書き出し検証コマンド(再現用)

```bash
ASE=/Applications/Aseprite.app/Contents/MacOS/aseprite
$ASE -b --sheet out.png "pokemon/pokemon_stripes/<name>.aseprite"
```
