# 台中市 3D 開放世界（MVP）

以 **OpenStreetMap 真實道路與建築資料**生成的 Low-poly 台中街景網頁遊戲。第一階段範圍：台中七期 **市政路周邊約 1 km²**。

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

網址加 `?low` 可關閉陰影與抗鋸齒（低階顯卡）。

## 開發

```bash
npm install
npm run dev        # 本機開發
npm test           # 地圖資料驗證 + 無頭物理測試（車輛、角色碰撞）
npm run build      # 輸出 dist/
node tests/smoke.mjs   # 瀏覽器整合測試（需 Playwright + Chromium，會截圖到 tests/out）
```

### 地圖資料流程（離線預處理，玩家端不呼叫任何地圖 API）

```bash
npm run data:fetch   # 一次性下載 OSM 原始資料到 data/raw（不納入版控）
npm run data:build   # 清理、投影、切塊 → public/data/<region>/
```

- 區域設定：`scripts/region.mjs`（中心點、範圍、chunk 大小）。擴張到全台中只需新增區域並重跑。
- 輸出：`manifest.json` + `chunks/<cx>_<cz>.json`（125 m 方格，本區 8×8 塊，合計約 0.5 MB）。
- 座標：以區域中心為原點的公尺座標（x 東、z 南）。

## 架構

```
scripts/        OSM 下載與轉換（道路、建築、綠地、河川、標線、斑馬線、紅綠燈、路燈、行道樹、機車）
src/world/      程序化城市：builder（幾何）、buildings（台灣建築樣式）、props（Instanced 街道物件）、
                chunk（單一區塊）、chunkManager（動態載入 / LOD / 碰撞體按需建立）、textures（Canvas 程序化貼圖）
src/physics.ts  Rapier 世界、區塊碰撞體
src/player.ts   第三人稱角色（KinematicCharacterController）
src/vehicle.ts  車輛（DynamicRayCastVehicleController）
src/camera.ts   第三人稱鏡頭（含碰撞縮短）
```

效能設計：區塊串流載入/卸載、近處細節 / 遠處簡化（LOD）、InstancedMesh（路燈、樹、機車、冷氣機、水塔、紅綠燈）、
每區塊依材質合併幾何（少量 draw call）、共用材質與程序化貼圖、Three.js 視錐剔除、只在玩家附近建立碰撞體。

## 資料來源與授權

- 地圖資料 © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors，依 **ODbL 1.0** 授權；遊戲內右下角持續標示。
- 道路位置/形狀、建築輪廓與位置、公園、河川、紅綠燈位置、店家名稱（招牌）來自 OSM。
- **程序化推估**（非精確實景）：OSM 缺漏的建築（`g:1`，依 landuse=residential 等區塊推估之透天厝/公寓）、
  缺少高度資料的樓層數、建築外觀、騎樓、招牌類別、冷氣機、水塔、機車與路燈配置。
- 所有貼圖皆為執行時 Canvas 程序化產生，無外部美術素材。

## 部署

推送到 `main` 後由 `.github/workflows/pages.yml` 自動測試、建置並部署。首次需在 GitHub repo
**Settings → Pages → Source** 選擇 **GitHub Actions**。Vite `base: './'` 使所有資源路徑相對化，適用 `https://<user>.github.io/<repo>/`。

開發進度見 [PROGRESS.md](PROGRESS.md)。
