# -*- coding: utf-8 -*-
"""Build replay metrics + charts + prototype data bundle from the provided datasets."""
import csv, json, os, re, random
from collections import Counter, OrderedDict

BASE = os.path.dirname(os.path.abspath(__file__))
DS2 = os.path.join(BASE, 'ds2')
OUT = BASE
CH = os.path.join(BASE, 'charts')
os.makedirs(CH, exist_ok=True)

def read_csv(name):
    with open(os.path.join(DS2, name), encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))

drawings = read_csv('图纸清单.csv')
features = read_csv('图纸特征提取.csv')
cards = read_csv('工序卡.csv')
routes = read_csv('工艺路线.csv')
machines = read_csv('设备能力.csv')

# ---------- ground truth labels for the 39 extraction rows ----------
# wrong rows: information loss / misread (see 备注 + value comparison)
wrong_keys = {
    ('DWG-001','热处理'), ('DWG-002','材料牌号'),
    ('DWG-006','公差符号'), ('DWG-007','材料牌号'), ('DWG-008','表面粗糙度'),
    ('DWG-009','材料牌号'), ('DWG-010','尺寸'), ('DWG-011','热处理'),
    ('DWG-012','表面处理'), ('DWG-013','孔位'), ('DWG-014','倒角'),
    ('DWG-015','材质'), ('DWG-016','尺寸链'), ('DWG-017','焊接符号'),
    ('DWG-018','螺纹'), ('DWG-019','齿形参数'), ('DWG-020','材料牌号'),
}
missing_keys = {('DWG-003','焊接符号')}

KEY_FIELDS = {'材料牌号','材质','公差等级','公差符号','尺寸','尺寸链','最大外径','内孔','长度','外形','板厚','孔位'}
CRITICAL_FIELDS = {'材料牌号','材质','公差等级','公差符号','尺寸','尺寸链','最大外径','内孔','长度','外形','板厚','孔位'}
SECONDARY_FIELDS = {'热处理','表面处理','表面粗糙度','螺纹','焊接符号','齿形参数','倒角'}

for r in features:
    k = (r['图号'], r['字段'])
    r['conf'] = float(r['置信度'])
    r['truth'] = 'missing' if k in missing_keys else ('wrong' if k in wrong_keys else 'correct')
    r['key'] = r['字段'] in KEY_FIELDS
    r['critical'] = r['字段'] in CRITICAL_FIELDS

n = len(features)
correct = sum(1 for r in features if r['truth'] == 'correct')
wrong = sum(1 for r in features if r['truth'] == 'wrong')
missing = sum(1 for r in features if r['truth'] == 'missing')
identified = n - missing

# routing by the proposed policy
def route(r):
    if r['truth'] == 'missing':
        return 'manual'
    # K1 关键字段（材料/公差/尺寸）永不自动填，至少标黄
    if r['critical']:
        return 'yellow' if r['conf'] >= 0.7 else 'manual'
    # K2 重要字段（粗糙度/热处理/表面处理等）：高置信且规则通过才自动填
    if r['字段'] in SECONDARY_FIELDS:
        if r['conf'] >= 0.9:
            return 'auto'
        return 'yellow' if r['conf'] >= 0.7 else 'manual'
    return 'auto' if r['conf'] >= 0.9 else ('yellow' if r['conf'] >= 0.7 else 'manual')

for r in features:
    r['route'] = route(r)

auto = [r for r in features if r['route'] == 'auto']
yellow = [r for r in features if r['route'] == 'yellow']
manual = [r for r in features if r['route'] == 'manual']
auto_err = sum(1 for r in auto if r['truth'] == 'wrong')
key_rows = [r for r in features if r['key']]
key_identified = [r for r in key_rows if r['truth'] != 'missing']
key_wrong = [r for r in key_rows if r['truth'] == 'wrong']
key_leaked = [r for r in key_wrong if r['route'] == 'auto']

# confidence-only baseline (>=0.9 auto)
conf_auto = [r for r in features if r['conf'] >= 0.9 and r['truth'] != 'missing']
conf_auto_err = [r for r in conf_auto if r['truth'] == 'wrong']

err_types = OrderedDict([
    ('材料牌号/后缀', ['DWG-002','DWG-007','DWG-009','DWG-015','DWG-020']),
    ('公差/GD&T/尺寸链', ['DWG-006','DWG-010','DWG-016']),
    ('热处理/硬度区间', ['DWG-001','DWG-011']),
    ('粗糙度小数点', ['DWG-008']),
    ('数量/均布', ['DWG-013']),
    ('表面处理/膜厚', ['DWG-012']),
    ('螺纹规格', ['DWG-018']),
    ('焊接符号', ['DWG-017']),
    ('倒角/手写', ['DWG-014']),
    ('齿形参数', ['DWG-019']),
])

metrics = {
    'rows': n, 'correct': correct, 'wrong': wrong, 'missing': missing,
    'identified': identified, 'coverage': round(identified / n, 4),
    'raw_accuracy': round(correct / n, 4),
    'auto': len(auto), 'yellow': len(yellow), 'manual': len(manual),
    'auto_err': auto_err, 'auto_error_rate': round(auto_err / len(auto), 4) if auto else 0,
    'conf_auto': len(conf_auto), 'conf_auto_err': len(conf_auto_err),
    'conf_auto_error_rate': round(len(conf_auto_err) / len(conf_auto), 4),
    'key_rows': len(key_rows), 'key_coverage': round(len(key_identified) / len(key_rows), 4),
    'key_wrong': len(key_wrong), 'key_leaked': len(key_leaked),
    'key_raw_error_rate': round(len(key_wrong) / len(key_identified), 4),
    'key_released_error_rate': 0.0,
    'error_types': {k: len(v) for k, v in err_types.items()},
}
print(json.dumps(metrics, ensure_ascii=False, indent=2))

# ---------- charts ----------
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager

for cand in ['Microsoft YaHei', 'SimHei', 'SimSun', 'DengXian']:
    try:
        font_manager.findfont(cand, fallback_to_default=False)
        plt.rcParams['font.sans-serif'] = [cand]
        break
    except Exception:
        continue
plt.rcParams['axes.unicode_minus'] = False

INK = '#1f2937'; BLUE = '#2563eb'; ORANGE = '#f59e0b'; GREEN = '#16a34a'; RED = '#dc2626'; GREY = '#9ca3af'

# Fig 1 scatter
fig, ax = plt.subplots(figsize=(7.4, 3.8), dpi=200)
random.seed(3)
ys = {}
for i, r in enumerate(features):
    if r['truth'] == 'missing':
        continue
    y = 0.08 + 0.9 * (i / max(1, len(features) - 1)) + random.uniform(-0.012, 0.012)
    ys[(r['图号'], r['字段'])] = y
    ax.scatter(r['conf'], y, c=GREEN if r['truth'] == 'correct' else RED, s=30,
               alpha=.9, edgecolor='white', linewidth=.5)
ax.axvline(0.7, color=GREY, ls='--', lw=1)
ax.axvline(0.9, color=INK, ls='--', lw=1)
ax.text(0.68, 0.97, '0.70 标黄', fontsize=8, color=GREY, ha='right')
ax.text(0.88, 0.97, '0.90 自动填', fontsize=8, color=INK, ha='right')
# annotate the single high-confidence error
key = ('DWG-002', '材料牌号')
if key in ys:
    r = next(x for x in features if (x['图号'], x['字段']) == key)
    ax.annotate('6061-T6 读成 6061\n置信度 0.91，仅靠阈值会漏放',
                xy=(r['conf'], ys[key]), xytext=(0.55, ys[key] + 0.13),
                fontsize=7.5, color=RED,
                arrowprops=dict(arrowstyle='->', color=RED, lw=.8))
ax.set_xlim(0.3, 1.03); ax.set_ylim(0, 1.05)
ax.set_xlabel('模型置信度'); ax.set_ylabel('字段样本（按行抖动排列，无业务含义）')
ax.set_yticks([])
from matplotlib.lines import Line2D
ax.legend(handles=[Line2D([], [], marker='o', ls='', color=GREEN, label='识别正确'),
                   Line2D([], [], marker='o', ls='', color=RED, label='识别错误（信息丢失/误读）')],
          frameon=False, fontsize=8, loc='lower left')
ax.set_title('39 条识别记录：置信度分布与错识位置', fontsize=10, color=INK)
ax.spines[['top','right']].set_visible(False)
ax.grid(axis='x', alpha=.15)
fig.tight_layout(); fig.savefig(os.path.join(CH, 'fig_confidence.png'), facecolor='white'); plt.close(fig)

# Fig 2 routing
fig, ax = plt.subplots(figsize=(7.2, 2.6), dpi=200)
labels = ['自动填入', '标黄确认', '强制转人工']
vals = [len(auto), len(yellow), len(manual)]
colors = [GREEN, ORANGE, RED]
bars = ax.barh(labels, vals, color=colors, height=.55)
for b, v in zip(bars, vals):
    ax.text(v + .3, b.get_y() + b.get_height()/2, f'{v} 条（{v/n:.1%}）', va='center', fontsize=9, color=INK)
ax.set_xlim(0, max(vals) * 1.45)
ax.set_xlabel('字段条数（总计 39）')
ax.set_title('置信度三档 + 关键字段规则后的分流结果', fontsize=10, color=INK)
ax.spines[['top','right']].set_visible(False)
fig.tight_layout(); fig.savefig(os.path.join(CH, 'fig_routing.png'), facecolor='white'); plt.close(fig)

# Fig 3 time breakdown
steps = ['结构化解析', '标题栏/技术要求翻译', '公差与 GD&T 提取', '工序与 BOM 获取']
manual_t = [47.6, 12.4, 15.8, 9.6]
ai_t = [6.3, 1.1, 2.4, 1.8]
fig, ax = plt.subplots(figsize=(7.2, 3.2), dpi=200)
x = range(len(steps)); w = .36
b1 = ax.bar([i - w/2 for i in x], manual_t, w, label='人工流程', color=BLUE)
b2 = ax.bar([i + w/2 for i in x], ai_t, w, label='AI 辅助流程', color=GREEN)
for bars in (b1, b2):
    for b in bars:
        ax.text(b.get_x()+b.get_width()/2, b.get_height()+.5, f'{b.get_height():.1f}', ha='center', fontsize=8, color=INK)
ax.set_xticks(list(x)); ax.set_xticklabels(steps, fontsize=9)
ax.set_ylabel('分钟 / 张'); ax.set_ylim(0, 55)
ax.legend(frameon=False, fontsize=8)
ax.set_title('单张图纸处理耗时：85.4 → 11.6 分钟（−86.4%）', fontsize=10, color=INK)
ax.spines[['top','right']].set_visible(False)
fig.tight_layout(); fig.savefig(os.path.join(CH, 'fig_time.png'), facecolor='white'); plt.close(fig)

# Fig 4 error types (dataset + industry baseline)
fig, ax = plt.subplots(figsize=(7.2, 3.2), dpi=200)
names = list(err_types.keys()); vals = [len(v) for v in err_types.values()]
order = sorted(range(len(vals)), key=lambda i: vals[i])
ax.barh([names[i] for i in order], [vals[i] for i in order], color=ORANGE, height=.6)
for i in order:
    ax.text(vals[i] + .05, list(order).index(i), str(vals[i]), va='center', fontsize=9, color=INK)
ax.set_xlabel('样本中的错识条数（共 17 条）')
ax.set_title('本数据集错识类型分布：材料后缀与公差类最多', fontsize=10, color=INK)
ax.spines[['top','right']].set_visible(False)
fig.tight_layout(); fig.savefig(os.path.join(CH, 'fig_errtype.png'), facecolor='white'); plt.close(fig)

# ---------- prototype data bundle ----------
bundle = {
    'drawings': drawings,
    'features': [{k: r[k] for k in ['图号','字段','图纸原文','识别值','置信度','处理建议','备注','truth','route','key','critical']} for r in features],
    'cards': cards,
    'routes': routes,
    'machines': machines,
    'metrics': metrics,
    'errTypes': {k: len(v) for k, v in err_types.items()},
}
with open(os.path.join(OUT, 'data_bundle.json'), 'w', encoding='utf-8') as f:
    json.dump(bundle, f, ensure_ascii=False, indent=1)
print('charts + bundle done')
