# 台中市 3D 開放世界（MVP）

以 **OpenStreetMap 真實道路**與**臺中市政府官方建物圖資（輪廓＋樓層數）**生成的 Low-poly 台中街景網頁遊戲。範圍 **8 km × 8 km**：西起**西屯**（七期、逢甲）與**南屯**（南屯老街／萬和宮），東至**中區／北區**（台中車站、台中公園、中友百貨、一中街）。

技術：Three.js · TypeScript · Vite · Rapier.js（物理）· WebGL 2 · GitHub Pages（純靜態、無後端、無付費 API）。

## 操作

| 按鍵 | 功能 |
|---|---|
| WASD / 方向鍵 | 移動、駕駛（S 先煞車後倒車） |
| 滑鼠（點擊畫面鎖定游標） | 轉動視角 |
| Shift | 奔跑 |
| 空白鍵 | 跳躍 / 駕駛時煞車 |
| F | 靠近車輛上車、下車 |
| R | 車輛翻覆時扶正 |
| 滾輪 | 鏡頭遠近 |

### 手機（橫屏）

| 操作 | 功能 |
|---|---|
| 左半邊拖曳（浮動搖桿） | 移動、駕駛；推到底＝奔跑 |
| 右半邊滑動 | 轉動視角 |
| 「跳」按鈕 | 跳躍；開車時變成「煞車」 |
| 「上車／下車」按鈕 | 靠近車輛時出現 |
| 「扶正」按鈕 | 車輛翻覆時出現 |
| ＋／－ | 鏡頭遠近 |

觸控裝置會自動切換成手機操作，按「點擊開始」後嘗試全螢幕並鎖定橫向（Android Chrome 支援；iPhone Safari 不支援全螢幕，可「加入主畫面」取得較大畫面）。
直拿手機時會提示橫放。手機版預設關閉陰影以維持流暢度。桌機網址加 `?touch` 可強制顯示觸控介面（測試用）。

網址加 `?low` 可關閉陰影與抗鋸齒（低階顯卡）；加 `?notraffic` 可關閉車流與行人。

### 車流與行人

玩家周圍約 300 m 內會有行駛中的汽車、機車和走在人行道上的行人（桌機約 70 輛車、60 台機車、100 位行人；手機減半）。
- 沿 OSM 真實道路網行駛：靠右、依道路寬度分車道，機車騎在最外側；路口依轉彎角度選路並以曲線轉彎，單行道只能順向進入。
- 跟車減速、遇到玩家或停著的車會停下，超過 4 秒會換車道或往左閃過；在 OSM 標示號誌的主要路口依兩向時相（綠 27 s、黃 3 s）停等紅燈。
- 行人走人行道或步道，被擋住會掉頭；最靠近玩家的車與行人有碰撞體（開車撞上會被擋下）。
- 純屬模擬氛圍：車流密度、號誌時相與路線都是程序化產生，不是實際交通資料。

## 開發

```bash
npm install
npm run dev        # 本機開發
npm test           # 地圖資料驗證 + 無頭物理測試（車輛、角色碰撞）+ 車流模擬測試
npm run build      # 輸出 dist/
node tests/smoke.mjs         # 瀏覽器整合測試（需 Playwright + Chromium，會截圖到 tests/out）
node tests/touch-smoke.mjs   # 手機橫屏觸控測試（模擬 Pixel 7）
```

### 地圖資料流程（離線預處理，玩家端不呼叫任何地圖 API）

```bash
npm run data:fetch   # 一次性從 Overpass API 分 16 塊下載所需的 OSM 圖徵到 data/raw（不納入版控）
npm run data:gov     # 一次性下載臺中市建物圖資（約 78 MB，需 7z 解壓），裁切本區 → data/sources/*.json.gz（納入版控）
npm run data:trees   # 一次性下載臺中市主要道路喬木植栽（樹種、樹高、座標），裁切本區 → data/sources/<region>_trees.json.gz（納入版控）
npm run data:ortho   # 一次性下載國土測繪中心正射影像圖磚（z18，約 3,500 張，存 data/raw 不納入版控），
                     # 取樣屋頂顏色與樹冠位置 → data/sources/<region>_ortho.json.gz（只存數字，納入版控）
npm run data:build   # 合併、清理、投影、切塊 → public/data/<region>/
```

- 區域設定：`scripts/region.mjs`（中心點、範圍、chunk 大小）。擴張到全台中只需新增區域並重跑。
- 輸出：`manifest.json` + `chunks/<cx>_<cz>.json`（125 m 方格，64×64 塊，合計約 59 MB、gzip 後約 15 MB）。玩家只會下載身邊約 600 m 內的區塊。
- 座標：以區域中心為原點的公尺座標（x 東、z 南）。

## 架構

```
scripts/        OSM 下載與轉換（道路、建築、綠地、河川、標線、斑馬線、紅綠燈、路燈、行道樹、機車）
src/world/      程序化城市：builder（幾何）、buildings（台灣建築樣式）、landmarks（手工地標模型）、props（Instanced 街道物件）、
                chunk（單一區塊）、chunkManager（動態載入 / LOD / 碰撞體按需建立）、textures（Canvas 程序化貼圖）
src/world/traffic.ts  車流與行人（路網跟隨、車道、跟車、紅綠燈、路口曲線、行人步行動畫）
src/physics.ts  Rapier 世界、區塊碰撞體
src/player.ts   第三人稱角色（KinematicCharacterController）
src/vehicle.ts  車輛（DynamicRayCastVehicleController）
src/camera.ts   第三人稱鏡頭（含碰撞縮短）
```

效能設計：區塊串流載入/卸載、近處細節 / 遠處簡化（LOD）、InstancedMesh（路燈、樹、機車、冷氣機、水塔、紅綠燈）、
每區塊依材質合併幾何（少量 draw call）、共用材質與程序化貼圖、Three.js 視錐剔除、只在玩家附近建立碰撞體。

## 資料來源與授權

- 地圖資料 © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors，依 **ODbL 1.0** 授權；遊戲內右下角持續標示。
  道路位置/形狀、公園、河川、紅綠燈位置、店家名稱（招牌）、建物用途（廟宇、學校等）來自 OSM。
- **建物輪廓與樓層數**：臺中市政府「臺中市114年建物成果資料」（[data.gov.tw 資料集 169806](https://data.gov.tw/dataset/169806)），
  依[政府資料開放授權條款－第1版](https://data.gov.tw/license)使用。本區約 180,000 棟，取代 OSM 輪廓與推估建築。
  OSM 有而官方圖資沒有的建物（較新落成的大樓、捷運高架車站）仍保留 OSM 版本。
- **屋頂顏色與樹木位置**：內政部國土測繪中心「臺灣通用電子地圖正射影像」（[maps.nlsc.gov.tw](https://maps.nlsc.gov.tw/)），
  依[政府資料開放授權條款－第1版](https://data.gov.tw/license)使用。以 z18（約 0.55 m/像素）影像取樣每棟建物的屋頂中位色（約 173,000 棟），
  並以植被指數＋紋理辨識樹冠、轉成約 138,000 棵樹的位置；影像本身不放進 repo 或遊戲，只保存取樣後的數字。
- **行道樹樹種**：臺中市政府建設局「臺中市主要道路喬木植栽」（[data.gov.tw 資料集 108167](https://data.gov.tw/dataset/108167)，2018 年調查），
  依[政府資料開放授權條款－第1版](https://data.gov.tw/license)使用。本區 9,026 棵有實測樹種與樹高（如弘孝路、惠來路的黑板樹，至善路的小葉欖仁）；
  其他樹（位置來自正射影像）依所在道路用同一主要樹種、公園用常見樹種混合，**樹種為推估**。
- **地標**（`src/world/landmarks.ts`）：臺中國家歌劇院、臺中市政府、市議會、新光三越、大遠百、老虎城、林酒店、寶輝秋紅谷、
  勤美洲際酒店、勤美誠品綠園道、廣三SOGO、金典酒店、長榮桂冠、萬和宮、國立臺灣美術館、大墩文化中心、科博館與熱帶雨林溫室、
  圓滿戶外劇場、IKEA、家樂福與捷運綠線高架車站；中區／北區的臺中驛（舊台中車站紅磚站房）與新台中車站、臺中州廳、臺中市役所、
  台中公園湖心亭、第二市場六角樓、彰化銀行、柳原教會、20號倉庫、刑務所演武場、臺中放送局、中友百貨、大魯閣新時代、國資圖、中山堂、
  綠美圖，依 OSM / 官方圖資的真實輪廓手工做成 low-poly 造型（外觀為簡化詮釋，非精確模型）；
  造型與顏色對照 Mapillary 街景照片調整（照片只作參考，不放進遊戲或 repo）。
- **程序化生成**（非精確實景）：建築外觀（窗戶、牆面顏色、騎樓、鐵窗）、招牌類別、冷氣機、水塔、頂樓加蓋、機車與路燈配置。
  沒有官方圖資的區域，仍會依 landuse 區塊推估建築（`g:1`）。
- 所有貼圖皆為執行時 Canvas 程序化產生，無外部美術素材。
- **街景風格參考**：分隔島植栽、行道樹密度、石材住宅大樓配色、紅線與路邊停車等規則，是對照 [Mapillary](https://www.mapillary.com/) 街景照片（CC BY-SA）人工歸納而來。
  照片只作為參考，**沒有**放進遊戲或本 repo；遊戲內的樹、車與大樓仍為程序化生成，不是實景還原。

## 部署

推送到 `main` 後由 `.github/workflows/pages.yml` 自動測試、建置並部署。首次需在 GitHub repo
**Settings → Pages → Source** 選擇 **GitHub Actions**。Vite `base: './'` 使所有資源路徑相對化，適用 `https://<user>.github.io/<repo>/`。

開發進度見 [PROGRESS.md](PROGRESS.md)。
