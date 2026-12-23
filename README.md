# three.js MMD 播放器（自写 PMX 解析）

浏览器里跑 MMD 模型 + VMD 动作 + 音频。**解析层是自己写的**（`js/pmx/`），不再依赖
`THREE.MMDLoader`；three 只提供渲染、混合器、物理（ammo.js）、IK。

因此补上了官方加载器没有或做不全的东西：

- **SDEF 蒙皮**：PMX 的 C / R / 权重在顶点着色器里重算，`onBeforeCompile` 替换
  `skinning_vertex`，不是退化成 BDEF2。
- **UV 变形**：按顶点改 `uv` 属性（每帧从 uvBase 重算，多通道只落地 uv0）。
- **材质变形 / 骨骼变形 / 组变形 / 翻转变形**：`MorphController` 统一求值，
  组与翻转展开成子变形权重（深度上限 6，带环检测）。
- **VMD 插值曲线**：骨骼与相机都挂 `CubicBezierInterpolation`，不是线性插值。
- **超过 8 个顶点变形**：前 8 个进 GPU morph 槽位，其余走 CPU 顶点增量（r130 没有纹理变形）。

## 运行

```bash
cd mmd-player
python -m http.server 8080
# 打开 http://localhost:8080
```

three 通过 `index.html` 的 importmap 从 unpkg 取 0.130.0；离线就把
`build/three.module.js` 与 `examples/jsm/` 放到本地并改 importmap。
物理需要 `ammo.wasm.js`（页面里已经引了），拿不到就自动退化为无物理。

## 用法

- 选模型文件夹（`<input webkitdirectory>`）或直接把**文件夹拖进窗口**：自动找 `.pmx` / `.pmd`，
  贴图按相对路径在虚拟文件系统里解析（`blob:`）。
- 也可以填 URL 直接加载（需要同源或 CORS）。
- 动作（`.vmd`）可多选，会叠加合并；相机 VMD 单独一个入口。
- 音频 + 延迟（秒）：音频成为主时钟，音画不漂。
- 空格播放/暂停，`←/→` 快退/快进，`R` 复位。

## 目录

```
index.html            页面骨架 + importmap + 右侧面板
css/style.css         深色玻璃 UI
js/app.js             启动：ammo → Viewer → MmdStage → UI → rAF 循环
js/viewer.js          渲染器 / 灯光 / 描边 / 网格 / 相机控制 / 截图
js/mmd.js             播放核心：时间轴、音频主时钟、物理开关、helper 调度
js/ui.js              面板绑定、拖放、时间轴、表情滑块
js/utils.js           虚拟文件系统（FileList → blob URL 映射）、格式化
js/pmx/reader.js      字节读取器 + Shift-JIS / UTF-8 / UTF-16LE 解码
js/pmx/pmx.js         PMX 2.0/2.1 解析 + 左手系→右手系转换
js/pmx/vmd.js         VMD 解析（骨骼 / 变形 / 相机 / 灯光 / 阴影 / IK）
js/pmx/geometry.js    几何体：属性、骨骼、IK、付与、变形候选、刚体、关节
js/pmx/material.js    toon 材质、色阶贴图、球面贴图注入、描边参数
js/pmx/sdef.js        SDEF 的 skinning_vertex 替换
js/pmx/morph.js       MorphController：每帧求值 + GPU/CPU/UV/材质/骨骼落地
js/pmx/clip.js        VMD → AnimationClip（骨骼 + 相机，带贝塞尔插值）
js/pmx/loader.js      PmxLoader：解析 → 几何 → 材质 → SkinnedMesh + 控制器
js/pmx/path.js        贴图路径拼接（r130 没有 LoaderUtils.resolveURL）
test/gen_fixtures.py  生成极小的 PMX / VMD 测试文件
test/run_tests.mjs    22 项无浏览器自测
test/setup.mjs        --import 钩子：把 'three' 指到本机构建
```

## 每帧顺序（重要）

```
morphController.beginFrame();   // 撤掉上一帧的骨骼变形偏移
helper.update( delta );         // 混合器 → IK → 付与 → 物理
morphController.update( time ); // 采样变形并落地（GPU 槽位 / CPU 顶点 / UV / 材质 / 骨骼）
```

跳转（`seek`）走 `mixer.setTime` + `physics.reset()` + `warmup(20)` + `helper.update(0)`，
同样夹在 `beginFrame` / `update` 之间。如果顺序反了，骨骼变形会把动画姿态覆盖掉。

## 测试

```bash
python test/gen_fixtures.py                       # 生成 fixtures（只在改了生成器时才需要）
THREE_MODULE=/path/to/three.module.js node --import ./test/setup.mjs test/run_tests.mjs
```

`THREE_MODULE` 不设时会去 `%TEMP%/threeref/three.module.js` 找；测试不需要浏览器，
覆盖 PMX 解析（含 SDEF、混用索引宽度、左右手转换）、几何、材质、VMD 轨道、
贝塞尔求值、变形控制器，以及 `PmxLoader.parse` 的端到端组装。

## 已知限制

- 附加 UV 通道（PMX 2.1 的 uv1~uv4）只在数据层保留，渲染层没有第二套 UV 属性。
- 顶点变形超过 8 个时，多出来的走 CPU：每帧重算整块 position，几十万顶点会掉帧。
- 材质变形只处理颜色 / 透明度 / 描边，纹理系数与 toon 系数没有实现。
- 球面贴图用视空间法线近似，没有 PMX 2.1 的「附带 uv」模式。
- 物理依赖 ammo.js，骨骼与刚体的顺序修正在 `buildConstraints` 里做，极端模型仍可能有抖动。
- `.pmd` 未支持（只有 PMX）。

## 第三方元件

完整致謝、版本、來源連結與授權邊界見 **[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)**。

- [three.js](https://threejs.org/) `0.130.0`：由 `index.html` 的 importmap 從 unpkg 載入，僅提供渲染、混合器、IK 等基礎設施；本專案自行編寫 `js/pmx/` 解析與變形邏輯。three.js 依其 MIT License 授權。
- `ammo.wasm.js`：由頁面載入作為選用物理後端，依其原有的 zlib 授權；取不到時播放器會退化為無物理模式。
- 倉庫沒有隨附模型、動作、音樂或第三方美術素材；`test/fixtures/` 是 `test/gen_fixtures.py` 產生的小型測試資料。

## 授權

本專案的原創源碼與文件以 **PolyForm Noncommercial License 1.0.0** 提供，**僅限非商業用途、禁止商用**；允許在許可範圍內用於個人學習、研究、修改與非商業分享，再分發時請保留原有聲明。如需商業授權，請另行取得書面許可。全文見 [LICENSE](LICENSE)。此授權不包含或改變第三方元件（例如 three.js、ammo.js）的原有授權；本軟體按「現狀」提供，不附任何明示或默示擔保。
