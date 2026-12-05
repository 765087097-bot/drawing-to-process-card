# 图纸缺件清单（2026-11-27 实测）

查找范围：项目根目录下 `data/`、`AI原生人才计划/`、`docs/`、`db/`、`prototype/`、`web/`、`_work/`（不含 `node_modules`），以及 CSV 的 `file_name` 字段与 `db/*.sql` 种子记录。

## 1. 已定位图纸图像（本地可用）

| GT CSV | drawing_no | file_name | 本地绝对路径 | 大小(字节) | 辅助 OCR 文本 |
|---|---|---|---|---|---|
| `BD-001558-B2.csv` | BD-001558/B2 | DWG-0001_p1.png | `C:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\AI原生人才计划\飞沃-客户图纸图像数据集-脱敏版-v0.1\飞沃-客户图纸图像数据集-脱敏版-v0.1\图纸图像\DWG-0001_p1.png` | 1,108,110 | `data\drawings_public\drawing_text\pages\feiwu__DWG-0001_p1.txt`（同目录 `.json`） |
| `RJ-M36-Insert.csv` | RJ-M36 Insert（版本 00.03） | DWG-0002_p1.png | `...\图纸图像\DWG-0002_p1.png` | 492,095 | `...\pages\feiwu__DWG-0002_p1.txt`（同目录 `.json`） |
| `RJ-M36-Insert-2.csv` | RJ-M36 Insert（版本 00.04） | DWG-0003_p1.png | `...\图纸图像\DWG-0003_p1.png` | 494,844 | `...\pages\feiwu__DWG-0003_p1.txt`（同目录 `.json`） |

> 路径中 `...\图纸图像\` 前缀同上一行完整目录。三张图在 `AI原生人才计划\...\图纸清单.csv` 中均登记为单页（p1），无 p2 及其它页面。
> 映射依据：CSV `drawing_id`/`file_name` + OCR 文本首屏内容（BD 图 2.88 kg / ISO A1 / 229；RJ 两图 6.172 kg / A3 / M36x4）与图纸清单互证。

## 2. 缺件与不可得项

| 图号 | 缺什么 | 原因 / 现状 |
|---|---|---|
| BD-001558/B2 | 原始客户 PDF、矢量 DWG/DXF | 本地项目内未检索到该图的 PDF/矢量原件；脱敏包链路为"客户 PDF → 150 DPI 渲染 PNG"（见脱敏说明 §一.3），原件不在本目录。Supabase Storage 若有导出原件，需联网与凭证访问，本地基阶段未取件、未打印任何凭证。 |
| RJ-M36 Insert（00.03） | 原始客户 PDF、矢量 DWG/DXF；Part Number 原值 | 同上；标题栏 Part Number 格被灰色块脱敏，CSV 记录 ERP-no. `8033995-00` 是否等同图号图上未标注，须看原件裁决。 |
| RJ-M36 Insert（00.04） | 原始客户 PDF、矢量 DWG/DXF；General tolerances 等级；Part Number 原值 | 同上；`general_tolerance` 格仅见 ISO，等级被灰块遮挡，本地脱敏 PNG 不可读，须看原件或未脱敏导出。 |

## 3. 已排查但未作为图纸来源引用的位置

- `data\drawings_public\innerscene\`：NIST / innerscene 公开样例 PDF 与预览图，与本批三张客户图无关。
- `data\drawings_public\wikimedia\`、`innerscene_dxf\`：公开图库与 CAD 符号块，非本批图纸。
- `_work\ds1\`、`_work\ds2\`：早期样例数据集（DWG-001~003 编号体系不同），与本批 GT 无关。
- 项目根 `overseas-drawing-analysis.pdf`：未核验为上述三张图的原件，不作为 GT 看图依据。
- `db\001_init.sql` 等种子脚本：未检索到三个 `drawing_id` 或 DWG-0001/2/3 的本地路径记录；图纸原件路径以数据库 `drawings.storage_path` 为准，本地未导出。

## 4. 人工裁决前必须补齐的件

1. 三张图的未脱敏原件（PDF 或矢量），优先解决 RJ 两图被灰块遮挡的 Part Number 与 General tolerances 等级。
2. 若只能用当前脱敏 PNG 裁决：遮挡项一律保留 `illegible` / 留空，禁止按常识或预填值补全。
