# 胡桃嘟嘟臉互動桌寵（Hutao Cheekface Pet）

基於 **PixiJS** 製作的 Q 版胡桃互動桌寵，支援待機呼吸、彈簧髮絲／帽飾物理、自然眨眼，以及可拖曳的「左側臉頰麻糬拉伸」與放開回彈反應。同時支援 **Windows 桌面寵物（Electron）** 與 **手機全螢幕互動小寵物（PWA）**。

---

## 功能亮點

- **待機動畫（Idle）**：腳底錨點呼吸伸縮、頭部微幅歪頭沉浮、雙馬尾／側髮／帽飾彈簧阻尼慣性、隨機自然眨眼。
- **左側臉頰捏拉（Cheek Pull）**：
  - 使用 `40×40` 細分網格（`PIXI.SimplePlane`）呈現圓潤麻糬／水滴狀拉伸變形。
  - 拖曳時切換為 `pull` 表情（閉眼、張小嘴），五官跟隨部分位移，頭部隨拉扯方向傾斜。
  - 放開時觸發過衝彈簧回彈，切換為 `pull_end` 生氣揉臉反應，約 `2.5 秒` 後自動回到待機（反應期間可隨時再次捏臉中斷）。
- **電腦版透明桌寵**：無邊框、全透明背景、永遠置頂、透明區域滑鼠穿透（Click-through）、按住身體／腳部拖曳移動視窗、系統匣與右鍵選單。
- **手機版 PWA**：支援「加入主畫面」全螢幕執行、鎖定畫面防雙指縮放與下拉重新整理。
- **Debug 參數面板**：預設隱藏（網頁版可從右側標籤展開；桌面版可從系統匣或右鍵選單切換顯示／隱藏），支援即時微調並匯出參數 JSON。

---

## 電腦版啟動方式（Windows / Electron）

### 第一次使用
1. 確認電腦已安裝 [Node.js](https://nodejs.org/)（建議 LTS 版本）。
2. 下載或 clone 本專案後，在專案資料夾開啟終端機執行：
   ```powershell
   npm install
   node node_modules/electron/install.js
   ```
   > 若直接執行 `npm install` 已經下載完成 Electron 執行檔，可略過第二行。

### 啟動桌寵
- **方式一（最簡單）**：直接雙擊專案內的 **`start_pet.bat`**。
- **方式二（終端機）**：
  ```powershell
  npm start
  ```

### 電腦版操作說明
| 操作 | 說明 |
| --- | --- |
| **按住左側臉頰拖曳** | 拉扯臉頰，放開後觸發彈回與生氣揉臉反應 |
| **按住身體／腳部拖曳** | 移動桌寵在螢幕上的位置（避免與捏臉衝突） |
| **點擊透明背景** | 滑鼠自動穿透，可直接操作底下的視窗 |
| **右鍵點角色 / 系統匣圖示** | 調整縮放比例（50%～150%）、顯示／隱藏 Debug 面板、鎖定位置、重設位置、關閉程式 |

---

## 手機版使用方式（PWA 全螢幕桌寵）

本專案已內建 `manifest.json` 與 `sw.js`，可直接從手機瀏覽器安裝到主畫面：

### 方式一：透過 GitHub Pages 開啟（推薦）
1. 在 GitHub 專案設定開啟 **Settings → Pages**，選擇從 `main` 分支根目錄部署。
2. 取得網址：`https://<你的帳號>.github.io/<repo名稱>/`
3. 使用手機瀏覽器開啟該網址：
   - **iOS（Safari）**：點下方「分享」圖示 → **「加入主畫面」**。
   - **Android（Chrome）**：點右上角選單 `⋮` → **「安裝應用程式」** 或 **「加入主畫面」**。
4. 之後直接從手機桌面圖示開啟，即為全螢幕無網址列的互動桌寵。

### 方式二：區網本機測試
在專案資料夾執行簡易 HTTP 伺服器（需 Python）：
```powershell
python -m http.server 8765 --bind 0.0.0.0
```
再讓手機與電腦連上同一個 Wi-Fi，用手機瀏覽器開啟 `http://<電腦區網IP>:8765/`。

---

## 重新匯出 PSD 圖層（選用）

如果你修改了 PSD 圖層並想重新產生透明 PNG 與座標資訊，可安裝 `psd-tools` 與 `Pillow` 後執行：
```powershell
pip install psd-tools Pillow
python scripts/export_psd.py hutaoPSD.psd --out assets
```

---

## 專案結構

```text
├── assets/
│   ├── layers/          # 從 PSD 匯出的透明 PNG 圖層
│   ├── icons/           # Electron 系統匣與 PWA 圖示
│   ├── layers.json      # 圖層名稱、座標、寬高與 z-index
│   └── psd_preview.png  # 原始合成預覽圖
├── electron/
│   ├── main.js          # Electron 主程序（透明置頂、滑鼠穿透、系統匣）
│   └── preload.js       # 安全 IPC 橋接
├── scripts/
│   └── export_psd.py    # PSD 圖層自動匯出腳本
├── index.html           # 主頁面（含 PWA meta 與桌面模式初始化）
├── styles.css           # 樣式與透明背景規則
├── app.js               # PixiJS 待機物理、捏臉網格變形與互動邏輯
├── manifest.json        # PWA 設定檔
├── sw.js                # PWA Service Worker
└── start_pet.bat        # Windows 一鍵啟動桌寵腳本
```
