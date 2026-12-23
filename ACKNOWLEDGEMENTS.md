# 致謝與第三方引用

這個播放器的原創源碼、測試與文件以 [PolyForm Noncommercial License 1.0.0](LICENSE) 提供。下列第三方專案、規範與工具並未因此改變其原有授權；沒有它們的長期工作，本專案無法成立。誠摯感謝每一位作者、維護者、測試者與文件貢獻者。

## 執行期直接使用的開源專案

| 專案 | 使用版本 | 連結 | 在本專案中的用途 | 授權 |
|---|---|---|---|---|
| **three.js** | `0.130.0` | [官方網站](https://threejs.org/) · [GitHub](https://github.com/mrdoob/three.js) · [npm](https://www.npmjs.com/package/three) | WebGL 渲染、場景、相機、骨架、混合器、IK、BufferGeometry、ShaderMaterial 等基礎；透過 `index.html` 的 importmap 從 unpkg 載入 | [MIT License](https://github.com/mrdoob/three.js/blob/r130/LICENSE) |
| **three.js `MMDAnimationHelper` 等 addons** | 隨 three.js `0.130.0` | [MMDAnimationHelper 原始碼 r130](https://github.com/mrdoob/three.js/blob/r130/examples/jsm/animation/MMDAnimationHelper.js) · [examples/jsm](https://github.com/mrdoob/three.js/tree/r130/examples/jsm) | MMD 動畫播放排程、IK、付與、物理與模式切換的輔助器；本專案自行編寫的 `js/pmx/` 解析與變形控制器與它協作 | three.js MIT License |
| **Ammo.js**（three.js r130 範例隨附的 `ammo.wasm.js`） | three.js `0.130.0` 隨附版本 | [GitHub](https://github.com/kripken/ammo.js) · [three.js examples libs](https://github.com/mrdoob/three.js/tree/r130/examples/js/libs) | 選用物理後端，處理剛體、關節、裙子與頭髮物理；載入失敗時播放器會退化為無物理模式 | [zlib License](https://github.com/kripken/ammo.js/blob/master/LICENSE) |
| **Bullet Physics**（經 Ammo.js 間接使用） | 依 Ammo.js 內嵌版本 | [Bullet Physics](https://pybullet.org/wordpress/) · [GitHub](https://github.com/bulletphysics/bullet3) | Ammo.js 物理引擎所移植的上游物理庫；其版權與 zlib 許可見 Bullet 倉庫 | zlib License |

## 格式、工具與參考實作

- **MikuMikuDance（MMD）、PMX 與 VMD 格式及社群文件**：感謝 MikuMikuDance 原作者、格式維護者與多年來分享 PMX／VMD 結構、插值曲線、SDEF 等知識的開發者。本專案的解析器為自行實作，但仍受益於公開的格式知識與無數實測樣本。
- **[three.js `MMDLoader`](https://github.com/mrdoob/three.js/blob/r130/examples/jsm/loaders/MMDLoader.js)**：感謝其作者與維護者建立可學習的 MMD 載入器與 MMDAnimationHelper 生態；本專案不再直接使用官方 `MMDLoader` 作為解析層，但與其資料模型及輔助器相容。
- **[Node.js](https://nodejs.org/)**：用於無瀏覽器自測（`node --import` 與 `node:test` 前的純腳本執行）；依 Node.js 的 [MIT 風格許可](https://github.com/nodejs/node/blob/main/LICENSE)使用。
- **Python 標準函式庫**：`test/gen_fixtures.py` 僅使用 `os`、`struct` 等標準庫產生最小測試模型與動作，沒有第三方 Python 套件。
- **unpkg／CDN 基礎設施**：感謝 [unpkg](https://unpkg.com/) 與所有 CDN 維護者提供套件託管；本倉庫不內嵌 three.js 或 Ammo.js，使用時由瀏覽器向 CDN 取得。

## 素材與歸屬說明

- 倉庫中的 `test/fixtures/*.pmx`、`*.vmd` 是 `test/gen_fixtures.py` 產生的合成測試資料，不含任何第三方模型、角色、動作或音樂。
- 倉庫不隨附任何第三方模型、貼圖、音樂或角色美術；使用者自行載入的素材應自行確認原作者授權與使用條款。
- 所有第三方名稱與商標歸各自權利人所有。本專案對第三方元件僅為引用與互操作，不代表原作者或維護者對本專案的背書。

再次感謝所有直接依賴與間接參考的開源作者與社群。
