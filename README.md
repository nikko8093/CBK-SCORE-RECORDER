# CBK SCORE RECORDER

音ゲーのスコアを登録して、達成率・曲レート・ランキングを出すWebアプリです。
画面は静的なファイル（HTML/JS）だけで、ログインとデータ保存は Supabase を使います。サーバーは作りません。

| ファイル | 役割 |
|---|---|
| `index.html` | アプリ本体 |
| `adapter.js` | 画面と Supabase をつなぐ部分 |
| `config.js` | Supabase の接続設定（あなたが書き換える） |
| `supabase/schema.sql` | テーブルとアクセス制限（Supabaseで1回だけ実行する） |
| `render.yaml` | Render に置くための設定 |

## 1. Supabase を用意する

1. https://supabase.com でアカウントを作り、New project でプロジェクトを作る（無料枠でよい）。
2. 左メニューの **SQL Editor** を開き、`supabase/schema.sql` の中身を全部貼って **Run**。
3. 左メニューの **Authentication → Sign In / Providers → Email** を開く。
   - 身内だけで使うなら **Confirm email をオフ** にすると、登録後すぐ使える。
   - オンのままにする場合は、登録後に届くメールのリンクを開いてからログインする。
4. 接続に使う2つの値を控える。Supabase の画面は更新されていて、名前が変わっています。
   - **Project URL**: 画面上部の **Connect** ボタンを押すと出ます。左下の **Project Settings → Data API** にもあります。`https://英数字.supabase.co` の形です。
   - **公開用キー**: 左下の **Project Settings → API Keys** を開き、**Publishable key**（`sb_publishable_` で始まる値）をコピーします。これが、昔 `anon` `public` key と呼ばれていたものの後継です。
     古いプロジェクトで **Legacy API Keys** の欄に `anon` key（`eyJ` で始まる長い値）が出ている場合は、それでも動きます。
     **Publishable key が見当たらず「Create new API keys」のボタンがあるときは、それを押して作ってください**（既存の設定は壊れません）。

## 2. config.js に書き込む

`config.js` の2か所を、控えた値に書き換える。`anonKey` の欄に Publishable key（または anon key）を入れます。

```js
window.CBK_CONFIG = {
  url: "https://xxxxxxxx.supabase.co",
  anonKey: "sb_publishable_..."
};
```

この2つは公開されてよい値です（データの守りは `schema.sql` のアクセス制限が担います）。
**`sb_secret_` で始まる Secret key や、`service_role` key は絶対に書かないでください。**

## 3. 手元で動かして確かめる

```
python3 -m http.server 8000
```

ブラウザで http://localhost:8000 を開き、新規登録します。

## 4. 自分を管理者にする

1. アプリで、自分のメールアドレスで新規登録する（Confirm email をオンにした場合は確認も済ませる）。
2. Supabase の **SQL Editor** で次を実行する（メールアドレスは自分のものに）。

```sql
insert into public.admins (user_id)
select id from auth.users where email = 'あなたのメール@example.com';
```

3. アプリを開き直すと、右上が「管理者」になり、「管理」タブが出る。

管理者は `admins` テーブルに入っている人だけです。アプリの画面からは増やせません。
増やす・外すときは、SQL Editor で `admins` の行を足す・消す。

## 5. Render に置く

1. このフォルダを GitHub のリポジトリに push する（`config.js` に書いた値を含めてよい）。
2. Render で **New → Static Site** を選び、リポジトリをつなぐ。
3. Build Command は空、Publish Directory は `.` にして作成する（`render.yaml` を使ってもよい）。
4. 公開URLが決まったら、Supabase の **Authentication → URL Configuration** で **Site URL** をそのURLにする（確認メールのリンク先になる）。

Netlify・Cloudflare Pages・GitHub Pages など、静的ファイルを置ける場所ならどこでも動きます。

## 6. 曲表を入れる

管理者でログインし、「管理」タブからCSVをアップロードする。

```
曲名,アーティスト,定数,総ノーツ数,作譜者,難易度
```

必須列は `曲名` `定数` `総ノーツ数`。曲名と難易度が同じ行は同じ曲として更新され、内容が違うときは1曲ずつ置き換えるか確認する。

claude.ai 上の旧ページで曲表を引き継ぐ場合は、旧ページの「管理」タブにある「現在の曲表をCSVで保存」で書き出し、このアプリで取り込む。
（旧ページには作譜者の列が入っていない曲があります。必要なら、CSVに作譜者を足してから取り込んでください。）

## 既存のSupabaseに「単曲ランキング」を追加する

すでに `schema.sql` を実行済みの場合は、SQL Editor で次を実行してください（スコアを全員が読めるようにする設定です）。

```sql
drop policy if exists scores_own    on public.scores;
drop policy if exists scores_read   on public.scores;
drop policy if exists scores_insert on public.scores;
drop policy if exists scores_update on public.scores;
drop policy if exists scores_delete on public.scores;
create policy scores_read   on public.scores for select to authenticated using (true);
create policy scores_insert on public.scores for insert to authenticated with check (user_id = auth.uid());
create policy scores_update on public.scores for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy scores_delete on public.scores for delete to authenticated using (user_id = auth.uid());
```

これでログイン中の全員が、他の人の曲ごとのスコアを見られます（書き換えは本人だけ）。

## 権限

| | 管理者 | プレイヤー |
|---|---|---|
| 「管理」タブ | 見られる | 見えない |
| 曲表の登録・削除 | できる | できない |
| 自分のスコア・名前の登録 | できる | できる |
| ランキングの閲覧 | できる | できる |
| 他人のランキング登録の削除 | できる | できない |

この制限は、画面で隠すだけでなく `schema.sql` のアクセス制限（Row Level Security）でも守られています。
スコアは本人にしか読めません。

## 既知の制約

- ランキングのレートは、各プレイヤーのブラウザで計算した値が登録されます。悪意のある人が自分のレートを書き換えることは防げません。
- 曲表を変えたとき、各プレイヤーのレートは、その人がページを開くまで更新されません。
- パスワードを忘れたときの再設定画面はありません。Supabase の Authentication → Users からリセットメールを送れます。
- 旧ページ（claude.ai 内）のスコアやランキングは引き継がれません。
