# Naon アプリケーション仕様書

- **アプリ名**: Naon(Naon - Offline English Reader)
- **対象バージョン**: package.json `0.0.0`(開発中)
- **ドキュメント作成日**: 2026-10-20
- **性格**: オフライン完結型の英語読解アシスタント。音声・動画教材のシャドーイング学習と単語・表現の管理を含む。

---

## 1. 概要

Naon は「完全オフライン・集中を妨げない」英語読解アプリである。

- 文単位で読んで、単語をタップ/ホバーすると即座に意味を表示できる。
- 登録した単語・フレーズ・非連続表現(keep ... going 等)は全ライブラリ横断でハイライトされ、出現回数が集計される。
- 本・記事・テキスト・ノートに加え、動画/音声教材と字幕スクリプトも登録でき、字幕と再生を同期させながら学習できる。
- データはすべて端末内(IndexedDB)に保存され、クラウド・アカウント・解析は一切ない。
- 同じコードベースから **PWA / macOS デスクトップアプリ / Android アプリ** の 3 形態で配布できる。

### 非目標(しないこと)

- サーバーへのユーザーデータ送信、アカウント、同期クラウド
- 意味の機械翻訳・AI 生成(辞書は同梱のオフライン辞書のみ)
- フラッシュカード型の間隔反復テスト(ステータス管理のみ提供)

---

## 2. 対象プラットフォーム

| 形態 | 実装 | 起動方法 | 備考 |
|---|---|---|---|
| PWA | Vite ビルド + Service Worker + Web App Manifest | `npm run build && npm run preview` → 「Install Naon」 | オフラインでアプリシェル・データとも動作 |
| macOS アプリ | Swift 製シェル(WKWebView + 同ループバック HTTP サーバー) | `npm run build:macos` → `release/Naon.app` | Apple Silicon / Intel ユニバーサル、macOS 12+、ad-hoc 署名 |
| Android アプリ | Capacitor 7(WebView シェル) | `npm run build:android` → debug APK | JDK 17 + Android SDK 必須。署名なし debug APK |

- Android の appId は `com.lumina.reader`、appName は `Naon`(capacitor.config.json)。
- macOS シェルは web 資産を `Contents/Resources/web` に同梱し、**安定したループバックポート**(再起動間も記憶)で配信するため、オリジンが変わらず IndexedDB のデータが維持される。

---

## 3. 技術スタック

| レイヤー | 技術 |
|---|---|
| UI | React 19 / TypeScript / Tailwind CSS 4 / lucide-react(アイコン)/ motion(アニメーション) |
| ビルド | Vite 8 + @vitejs/plugin-react、ES 出力の Web Worker(worker.format: 'es') |
| 永続化 | IndexedDB(独自ラッパー `db.ts`、DB 名 `LuminaReaderDB`、バージョン 6) |
| PDF | pdfjs-dist 4.x(メインスレッドモード + `src/polyfills/` で WebKit 互換) |
| 音声認識 | @huggingface/transformers + onnxruntime-web(Whisper を Web Worker で実行) |
| ネイティブ | Capacitor 7(@capacitor/filesystem, @capacitor/share)、Swift(WKWebView) |
| 検証 | `tsc --noEmit`(lint)、node:test + tsx(単体/結合テスト)、puppeteer-core(macOS スモークテスト)、fake-indexeddb |

---

## 4. 全体アーキテクチャ

```
src/
├── App.tsx                 # タブ状態・画面間データ受け渡し・スワイプナビ
├── components/             # 画面コンポーネント(5 タブ + モーダル)
├── services/               # DB・解析・辞書・移行・字幕・音声認識などコアロジック
├── workers/whisper.worker.ts  # 字幕生成用 Web Worker
├── polyfills/              # 古い WebKit 向け互換レイヤー
├── types/index.ts          # 全エンティティ型定義
└── utils/                  # 表示ユーティリティ(語彙表示・カテゴリ・色)
```

- 状態はすべて `App.tsx` が保持し、各ビューには props とコールバックを渡す(独自の状態ライブラリは不使用)。
- DB アクセスは `dbService`(DatabaseService シングルトン)のみ。

---

## 5. 画面・機能仕様

### 5.1 共通ナビゲーション

- 上部固定バー(高さ 64px)に、ロゴ「Naon」+ 5 タブ + テーマ切替ボタン + 現在の本へのショートカット(デスクトップ幅のみ)。
- タブ順は固定: **Library → Reader → Media → Vocabulary → Settings**。
  各タブには固有カラーが割り当て(ライブラリ=苔緑、リーダー=青、メディア=紫、語彙=マスタード、設定=灰紫)。
- **スワイプ切替**: メイン領域を 1 指で横スワイプ(移動量 70px 以上・横方向が縦の 2 倍以上・600ms 以内)で隣接タブへ。
  - ドラッグ中は指に追従(端ではラバーバンド 0.12 倍、通常は 0.32 倍)。
  - テキスト選択中・ボタン/スライダー/動画など操作要素上のタッチ・縦スクロール中は無効。
  - 切替時はタブ順方向からのスライドイン + フェード(初回マウントのみアニメーションなし)。
- テーマは Sepia / Light / Dark の 3 種をサイクル。`data-theme` 属性と `<meta name="theme-color">` を同期。

### 5.2 ライブラリ(`LibraryView`)

**表示**

- ヘッダにアイテム数・動画/音声数・登録語数・「100% Offline」表示。
- カテゴリフィルタ: All / Book / Article / Text / Note / Videos / Audio(件数付き。該当 0 件のカテゴリは非表示)。
- 最終閲読時刻からの経過(Just now / 3h ago / Yesterday / 3d ago / 日付)を表示。最終閲読順にソート。

**インポート(「Import」ドロップダウンの 4 フロー)**

| フロー | 内容 |
|---|---|
| Text | 英語テキストを貼り付け(カテゴリ: text を既定に選択可) |
| Note | ページ単位のノートを作成。ページごとにテキスト + 添付(画像/音声/動画)。1 ページにつき動画は 1 件まで |
| Media | 動画/音声ファイル + スクリプト登録(§5.4 参照) |
| Book | ファイルインポート(`.txt` / `.pdf`)。カテゴリは book を既定とし変更可 |

- いずれも名称変更・削除・進捗リセットが可能(本とメディアは同一ストレージ)。
- ファイル名によるカテゴリ推定は `fallbackBookCategory`(pdf→book、それ以外→text)。
- テキスト読み込みは `readTextFlexible` が BOM / UTF-16LE / Shift-JIS 等を判別して文字化けを防止する。

### 5.3 リーダー(`ReaderView` + `InteractiveSentence`)

**表示モード**

- **Focus**: 1 文のみ表示(前後文は半透明でヒント表示、クリックで進む)。
- **Context**: 前後 ±1 文を表示。
- フォントサイズ / 行送り / 字間は設定値をそのまま適用。フォントは Source Serif / Merriweather / Jakarta Sans。

**文ナビゲーション**

- 画面クリック: 左半分=前、右半分=次(ドラッグ選択時は反応しない)。
- マウスホイール: 累積 60px 以上かつ 280ms 以上間隔を空けたら 1 文移動。
- キーボード: `→` / `Space` = 次、`←` = 前(設定で無効化可)。
- 下部に進捗スライダ(現在位置 / 全体・%)。移動のたびに `updateBookProgress` で保存(進捗・最終閲読時刻)。

**単語・表現の登録**

- 単語ホバー(設定で click 可)→ ポップアップ。登録語は**黄文字**、登録人名は**青文字**(色は設計固定・変更不可)。
- ドラッグ選択 → フローティングツールバー: `Save Expression` / `Look Up` / `Copy`。
- 右クリックでトークンをステージング(複数選択)→ `Enter` または Save で登録。
  - 選択語の間に空白(別語)があれば **非連続表現**(`keep ... going`)として自動判定。
  - 選択中は下部にチップ(各語に × で個別削除、Esc で全解除)と SVG のブリッジライン(選択語・非連続表現の各構成要素を弧で結ぶ)を描画。
- ポップアップ(登録済み語): 意味(複数 sense は番号付き)、IPA、非連続表現の Parts、個人メモ、出現回数、登録日、Edit / Delete。
- 既出の単語を再遇到すると **出現回数 +1**(同一セッション内で (語, 文) ごとに 1 回だけ加算)。
- 文のコピー: Focus=現在の 1 文、Context=表示中の 3 文。

**人名登録(PersonName)**

- 本ごとに専用。語彙リストには入らず、レビュー対象外。この本内で青色表示するだけ。
- ポップアップに説明(note)を表示でき、編集・削除が可能。

**ノート(catogory: 'note')**

- Reader 内で編集可能(タイトル・本文・添付)。「Page」で末尾にページ追加(カーソルを末尾に配置)。
- ページの添付(画像=サムネイル+ライトボックス、音声/動画=そのページ冒頭に再生)。
- 保存時に旧センテンス行を全削除してから再分割して書き込む(編集で本文が消える事故の防止)。

### 5.4 メディアプレイヤー(`MediaPlayerView`)

**教材登録(Add Media)**

1. タイトル入力。
2. メディアファイル選択(mp4/mov/webm、mp3/m4a/wav 等)。**DB の `mediaFiles` ストアに Blob として保存**し、次回以降は再選択なしで自動再生。
3. 字幕/スクリプトの入手方法を 3 つから選択:
   - **Whisper で端末内生成**(既定): モデル tiny(~40MB)/ base(~75MB)/ small(~250MB)、話言語は 8 言語(en/ja/zh/ko/es/fr/de/pt)から選択。アップロードは一切ない。
   - **ファイル**: SRT / VTT / LRC / TXT、または `(00:03)` 形式のインライン時刻付き PDF/TXT。
   - **貼り付け**: インライン時刻あり/なしどちらも可。

**再生・同期**

- 時刻同期のある字幕(`startTime`/`endTime`)の場合:
  - 再生位置に合わせて現在の行をハイライト、行クリックでシーク。
  - トランスポート: 前の行 / 現在の行をリプレイ / 再生停止(Space)/ −2 秒 / 次の行(← → も可)。
- 時刻同期のないスクリプト: 行スライダでの移動のみ(再生連動なし)。
- スクリプトペインは**再生と独立したスクロール**(ユーザーのスクロール位置を常に優先)。
- 行番号・現在位置(n / 全体)・時刻・**現在行のみコピー**ボタンは固定表示。
- プレイヤーのアンマウント時に `mediaPosition`(秒)を保存し、次回は正確な位置から再開。
- ワード登録はリーダーと同じ仕組み(出典はそのメディア項目になる)。
- インポートはバックグラウンド処理: `mediaImportManager` が全タブ共通のフローティングピル(`TranscriptionPill`)で進捗・キャンセル・表示を提供。モーダルを閉じても処理は継続する。
  - iOS/Android の WebView 停止に備え 120 秒セグメント単位で転写し、4 分間進捗がなければ再開(最大 3 回)。

### 5.5 語彙帳(`VocabularyView`)

- カテゴリタブ: All / Words / Expressions / Discontinuous(件数付き)。
- 検索: 語・表示形式(keep ... going)・意味・メモを対象部分一致。
- 並び替え: 最終更新(既定)/ 出現回数 / 辞書順。
- 各カード: 意味(senses 一覧)、出典文、出典本、ステータス変更、編集、削除。
- 手動での新規追加(Add Expression / Word)も可能。
- 学習ステータス: `new` / `learning` / `familiar` / `mastered`。

**語彙カードの型**

| type | 例 | 検出方法 |
|---|---|---|
| word | haggard | リマタイザにより語形変化(run/ran 等)を解決して一致 |
| continuous | take it for granted | 連続トークン列として一致 |
| discontinuous | keep ... going | パート間の空白を最大 `maxGap`(既定 5 語)まで許容。無限大(非制限)モードあり |

- 同一綴りで別の意味を登録すると**新規カードではなく sense 追加**になる(出典文はその sense に保存)。

### 5.6 設定(`SettingsView`)

| セクション | 項目 |
|---|---|
| Typography & Display | フォント(Source Serif / Merriweather / Jakarta Sans)、テーマ(Sepia / Light / Dark)、フォントサイズ 18–36px、行送り 1.4–2.4 |
| メールでデータ移行 (Mac ↔ Android) | データ送信(共有メニュー→メール/ファイル保存/ダウンロード)、データ読み込む(JSON 選択) |

- 設定値 `ReadingSettings` には他に `letterSpacing`(-0.02〜0.05)、`popupTrigger`(hover/click)、`bridgeLineStyle`(always/hover/subtle)、`enableTTS` / `ttsSpeed`、`keyboardShortcutsEnabled`、`autoSaveProgress` が定義されている既定値を持つ(既定: Sepia・Focus・Source Serif・24px・1.8・hover・subtle・TTS オン・1.0・ショートカット有効・自動保存有効)。
  ※ 現状の設定画面 UI に表示されているのはタイポグラフィ 4 項目とデータ移行のみで、他は DB 保存済みの既定値が使われる。

---

## 6. データ仕様(IndexedDB: `LuminaReaderDB` v6)

### 6.1 オブジェクトストア

| ストア | キー | インデックス | 用途 |
|---|---|---|---|
| books | id | lastReadAt | 本/記事/テキスト/ノート/動画/音声のメタデータ(全カテゴリ共通) |
| sentences | id | bookId, (bookId,index) unique | 分割済み本文。動画字幕は startTime/endTime を保持 |
| vocabulary | id | normalizedTerm(unique), status, appearanceCount, updatedAt | 単語・フレーズ・非連続表現 |
| appearances | id | vocabularyId, bookId | 語彙→本→文 の出典引用(ハイライト) |
| settings | id | — | ReadingSettings(単一レコード) |
| personNames | id | bookId | 本ごとの人名(青表示用) |
| backups | id | createdAt | 取り込み前の全量バックアップ(直近 5 件保持) |
| mediaFiles | id | — | 動画/音声の Blob(id は book.id と同じ) |
| revealedTokens | id | — | メディアで開示した単語(本ごと・追加のみ・削除不可) |
| attachments | id | bookId | ノート添付の Blob(メタデータは Book 側) |

### 6.2 主要エンティティ(抜粋)

```ts
Book {
  id, title, author, totalSentences, currentSentenceIndex, readSentenceCount,
  createdAt, lastReadAt,
  fileType: 'txt'|'pdf'|'video'|'audio',
  category?: 'book'|'article'|'text'|'note'|'video'|'audio',
  fileSize?, coverAccent?,
  mediaFileName?, mediaMimeType?, mediaFileLastModified?, mediaPosition?, mediaStored?,
  noteAttachments?: NoteAttachment[]
}

Sentence {
  id, bookId, index, text, paragraphIndex,
  pageIndex?,        // ノートのみ
  startTime?, endTime?  // 字幕(秒)。同期なしスクリプトは未設定
}

Vocabulary {
  id, term, normalizedTerm,
  type: 'word'|'continuous'|'discontinuous',
  displayExpression?, tokens?,          // 非連続表現の構成要素
  meaning,                              // senses[0] と同期
  senses?: VocabularySense[],           // 複数語義(各語義が出典文を持つ)
  ipa?, explanation?, personalNote?,
  status: 'new'|'learning'|'familiar'|'mastered',
  color?, fontColor?, inflections?, maxGap?,
  createdAt, updatedAt, sourceBooks[], sourceSentence?, sourceSentenceIndex?,
  appearanceCount
}

Appearance { id, vocabularyId, bookId, bookTitle, sentenceIndex, sentenceText, timestamp }
PersonName { id, bookId, name, normalized, note?, createdAt }
```

- レガシー互換: `senses` 未満の旧語彙レコードは表示時に `getSenses()` で自動移行し、次回保存時に確定する。旧サンプルデータ(`book_*_sample` 等)は起動時に削除される。

### 6.3 削除の連鎖

`deleteBook` は 1 トランザクションで以下を全削除: book、その sentences、personNames、mediaFiles(Blob)、revealedTokens、attachments(カーソル走査)。

**appearances は削除しない**: 本をライブラリから消しても、語彙カードの出典は保持する。各行は「その本のどの文で出会ったか」(sentenceText / sentenceIndex) と本のタイトル (bookTitle) を持つため、単語・表現の in-context と Encountered in 情報は本の削除後も語彙帳に残る(孤立 appearance は他デバイスからの取り込み時に語彙欠如のときだけ破棄される)。

---

## 7. コアサービス仕様

| サービス | 仕様 |
|---|---|
| `sentenceParser` | 英文を段落→文に分割。略称(Mr. 等)・小数・頭文字・引用終端・省略記号を保護して誤分割を防ぐ |
| `textMatcher` | 文をトークン化し、登録語彙(語形変化含む)/非連続表現/人名(所有格 `'s` 除去含む)をマッチ。人名を最優先で判定 |
| `lemmatizer` | 語形変化の辞書ベース解決。単語全形列挙、フレーズ/非連続表現の語形変化生成 |
| `dictionaryData` | 同梱オフライン辞書(term→lemma/pos/ipa/意味/解説)。直接一致→ lemma 一致→ フレーズ一致の順に検索 |
| `pdfParser` | pdf.js で本文抽出(メインスレッド、Worker 非使用) |
| `subtitleParser` | SRT/VTT/LRC/TXT を検出(拡張子→内容スニッフ)。時刻を持つ cue を Sentence に変換。インライン時刻 `(00:03)` も解析 |
| `whisperTranscribe` + `whisper.worker` | 16kHz モノラル化→30 秒窓(前後 5 秒オーバーラップ)で転写→ cues→SRT。キャンセル可 |
| `mediaImportManager` | 上記パイプライン全体のシングルトン。進捗配信、ステッジ保存、完了時 DB 書き込み + ライブラリ更新通知 |
| `transfer` | §8 のデータ移行(検証・プランニング・適用が完全分離) |
| `notePages` | ノート本文と添付をページ単位に編集できる形へ変換 |

---

## 8. データ移行・バックアップ仕様

**形式**: JSON(`format: "naon-transfer"`、`version: 2`。旧 `yomerun-transfer` や version 1 も受容)。
内容: vocabulary / appearances / books(メタデータ)+ sentences(本文・pageIndex 含む)/ personNames、
さらに version 2 からは **端末保存済みの媒体ファイル Blob とノート添付 Blob**(それぞれ base64)も同梱し、
取り込み先で再選択なしに再生・表示できる。Blob 1 件の上限は base64 約 1 億文字(実データ約 75MB)で、
超過分は書き出しから個別に除外される。

**送信(エクスポート)**: 共有メニュー(Capacitor ネイティブ Share)→ ファイル保存 → ダウンロードの順にフォールバック。本文貼り付けにも対応。

**フルバックアップ(端末故障に備える)**: 設定の「バックアップを作成」ボタン。同フォーマットに加えて revealedTokens(ディクテーション空欄の開示キー・本ごと) と settings スナップショットも同梱する(ファイル名 `naon-backup-日付.json`)。復元は通常の「データを読み込む」と同じフローで、revealedTokens は**未保存の本にのみ追加**(既存行は上書きしない)、settings はファイルの値で上書き復元する。通常の転送ファイルにはこの 2 項目を含めない(端末間マージで相手側の設定を壊さないため)。

**取り込み(インポート)は 2 段階**:

1. `prepareImport`: 構文検証・重複判定・マージ計画のみ(この時点では **DB に一切書き込まない**)。破損ファイル・Naon 以外のファイル・将来バージョンのファイルは拒否。ユーザーに計画(新規/更新/重複/無効)を提示し確認。
2. `commitImport`: まず現状の全量バックアップを `backups` に保存(最大 5 件)→ 計画を 1 トランザクションで適用。

**マージ規則**:

| データ | 規則 |
|---|---|
| 語彙 | id → 次に normalizedTerm で照合。`updatedAt` が新しい方が勝ち(ローカル id は常に保持)。古いリモートがローカルを上書きすることはない |
| 出現(appearances) | マージ後に語彙が存在する id のみ取り込み(孤立レコードは破棄) |
| 本 | **追加のみ・上書きなし**(読了進捗はローカル優先)。本文が同タイトル+同本文なら同一作品とみなしローカル id へ付け替え |
| 本文文 | プラン済み/既存の本に属する id のみ |
| 人名 | 本が存在し (bookId, 名前) が新規のときのみ追加 |
| 媒体ファイル(mediaFiles) | 取り込み先の本(key = bookId)に Blob が未保存のときのみ追加。タイトル一致で本を再利用した場合は**ローカルの本 id に付け替え** |
| ノート添付(attachments) | 本が追加される場合のみ取り込み。ローカルのノートを再利用した場合はローカルの添付リストが優先 |

- 制限: ペイロード全体は 500,000,000 文字を上限(v2)。
- revealedTokens は**移行対象外**。

> LAN Sync 機能(Mac ↔ Android の Wi-Fi 直同期)は実装されないまま削除された。README・Android 側の残骸コメントも整理済み。端末間移行は上記 JSON ファイルのみ。

---

## 9. オフライン・PWA 仕様

- **Service Worker**(`public/sw.js`、キャッシュ名はビルド ID で版管理):
  - ナビゲーション(HTML): network-first → `index.html` フォールバック
  - `/assets/`(ハッシュ付き): cache-first(不変)
  - その他同源 GET: network-first → キャッシュ
  - install 時にシェル + HTML から参照されるビルド資産を事前キャッシュ(初回オフライン起動に対応)
  - 古いキャッシュは activate で削除。起動時に `sw.js` を `cache: 'no-store'` で取得し古い SW の残存を回復する処理あり。
- **Manifest**(`manifest.webmanifest`): `display: standalone`、start/scope `/`、テーマ色 `#f7f3e8`、192/512/maskable アイコン。カテゴリは education / books。
- アイコン再生成: `node scripts/generate-icons.mjs`。

**ネットワークを使うのは以下のみ**:

1. Whisper モデルの初回ダウンロード(Hugging Face、以降はブラウザキャッシュ)。
2. データ移行時のユーザー操作による送受信(共有/メール/ファイル)。

---

## 10. ネイティブ実装の詳細

### macOS(`macos/Sources/`)

- `LocalServer.swift`: **ループバック専用**の静的ファイルサーバー(ポートは永続化)。`http://127.0.0.1:<port>/` で web 資産を配信。
- `main.swift`: WKWebView 起動、コンソール hook(error/warn をネイティブへ転送)、ヘルスプローブ(root 直下要素数・IndexedDB・speechSynthesis・SW 登録・PDF 用 API 有無等)。
- スモークテスト: `LUMINA_SMOKE_TEST=1` でヘッドレス起動し、ページ読込・React 描画・IndexedDB・PDF 導入・SW 登録・音声合成・コンソールクリーンを検証(`npm run smoke:macos`)。

### Android(`android/`)

- Capacitor シェル。`allowMixedContent: true`、`webContentsDebuggingEnabled: false`、`androidScheme: https`。
- debug APK 配布(Play ストア/署名設定は不要): `android/app/build/outputs/apk/debug/app-debug.apk`。
- web 資産の変更時は `npm run build:android`(または `npm run android:sync` で資産のみ再コピー)。

---

## 11. 非機能要件

| 項目 | 要件 |
|---|---|
| オフライン | ネットワークなしで全機能が動作(初回モデル取得を除く)。クラウド依存なし |
| プライバシー | ユーザーデータの外部送信なし。解析・トラッキングなし。アカウント不要 |
| データ完全性 | 取り込みは検証→バックアップ→トランザクション適用の 2 段階。失敗時はロールバックし既存データ無傷 |
| 応答性 | 文分割・語彙書き込みはバッチ処理。字幕生成は Web Worker + バックグラウンド継続 + ストール検知 |
| 互換性 | 古い WebKit(macOS/iOS Safari)向け polyfills(`Promise.try`・`Iterator`・URL.parse 等)同梱。pdf.js は Worker 非依存 |
| サイズ上限 | 移行ペイロード 50M 文字。バックアップ保持 5 件 |

---

## 12. 開発・ビルドコマンド

| コマンド | 内容 |
|---|---|
| `npm run dev` | 開発サーバー(port 3000、外部公開) |
| `npm run build` | 本番ビルド + SW バージョン付与 |
| `npm run preview` / `npm start` | 本番ビルドをプレビュー(4173) |
| `npm run lint` | `tsc --noEmit`(型チェック) |
| `npm run build:macos` / `open:macos` / `smoke:macos` | macOS アプリのビルド/起動/スモークテスト |
| `npm run android:init` / `android:sync` / `build:android` | Android シェルの初期化/同期/ビルド |
| `npm run clean` | `dist` 削除 |

---

## 13. テスト

| ファイル | 種別 | 内容 |
|---|---|---|
| `scripts/test-text-encoding.ts` | 単体 | UTF-8/16(BOM 有無)/Shift-JIS のデコード |
| `scripts/test-media-db.ts` | 結合 | mediaFiles の往復、deleteBook のカスケード、時刻付きスクリプト解析 |
| `scripts/test-transfer.ts` | 単体 | 移行のサニタイズ・パース・マージ計画(重複/新旧優先/孤立破棄/旧フォーマット) |
| `scripts/test-transfer-db.ts` | 結合 | 実 DatabaseService(fake-indexeddb)での往復移行・冪等・バックアップ・人名連携 |
| `scripts/smoke-test-macos-app.mjs` | E2E | 実 .app のヘッドレス起動検証(puppeteer-core) |

実行例: `npx tsx scripts/test-transfer.ts` / `npm run lint` / `npm run smoke:macos`

---

## 14. 既知の制約・未実装事項

1. **TTS**: `enableTTS` / `ttsSpeed` は `ReadingSettings` に定義済みだが、UI・再生処理は未接続。
2. **revealedTokens(ディクテーション空欄)**: DB ストア(v5)は存在するが、利用する UI は現行コードにない。
3. **設定画面**: `stats`(本数/文数/語数)は props として受けているが未表示。字間・ポップアップ挙動などの設定項目も UI 化されていない。
4. **Android の字幕生成**: Whisper モデルの初回取得のみインターネットが必要(以降オフライン)。
5. **Android ビルド環境**: `build:android` の gradle ステップには JDK 17 が必要(Node だけでは APK 生成不可)。

> LAN Sync(未実装のまま README に記載されていた)と GEMINI_API_KEY(未使用のため README から要求していた)は README 整理時に削除した。
