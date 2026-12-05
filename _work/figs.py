# -*- coding: utf-8 -*-
"""Architecture / process-chain figures for the D2 documents."""
import os
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
from matplotlib import font_manager

for cand in ['Microsoft YaHei', 'SimHei', 'SimSun']:
    try:
        font_manager.findfont(cand, fallback_to_default=False)
        plt.rcParams['font.sans-serif'] = [cand]
        break
    except Exception:
        continue

CH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'charts')
INK = '#111827'; SUB = '#4b5563'; BLUE = '#1d4ed8'; LBLUE = '#dbeafe'
GREEN = '#15803d'; LGREEN = '#dcfce7'; ORANGE = '#b45309'; LORANGE = '#ffedd5'
GREY = '#f3f4f6'; BORDER = '#d1d5db'


def box(ax, x, y, w, h, title, sub='', fc=GREY, ec=BORDER, tc=INK, fs=8.4, sfs=7.2):
    p = FancyBboxPatch((x, y), w, h, boxstyle='round,pad=0.012,rounding_size=0.02',
                       linewidth=.9, edgecolor=ec, facecolor=fc, zorder=2)
    ax.add_patch(p)
    ax.text(x + w / 2, y + h * (0.62 if sub else 0.5), title, ha='center', va='center',
            fontsize=fs, color=tc, fontweight='bold', zorder=3)
    if sub:
        ax.text(x + w / 2, y + h * 0.28, sub, ha='center', va='center',
                fontsize=sfs, color=SUB, zorder=3, linespacing=1.5)


def arrow(ax, x1, y1, x2, y2, color=SUB, lw=1.0):
    ax.add_patch(FancyArrowPatch((x1, y1), (x2, y2), arrowstyle='-|>', mutation_scale=9,
                                 linewidth=lw, color=color, zorder=1,
                                 shrinkA=1, shrinkB=1))


# ---------------- architecture ----------------
fig, ax = plt.subplots(figsize=(10.2, 5.6), dpi=220)
ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.axis('off')

ax.text(0.5, 0.975, '数字原型总体架构：检测定位 → 多模态识别 → 规则校验 → 约束工艺推理 → 人工签审',
        ha='center', va='center', fontsize=11, color=INK, fontweight='bold')

# input container (left)
p = FancyBboxPatch((0.008, 0.235), 0.105, 0.60, boxstyle='round,pad=0.008,rounding_size=0.015',
                   linewidth=.8, edgecolor='#93c5fd', facecolor='#eff6ff', zorder=1)
ax.add_patch(p)
ax.text(0.0605, 0.805, '输入', ha='center', fontsize=8, color=BLUE, fontweight='bold')
for i, t in enumerate(['客户图纸\nPDF/JPG/扫描', 'PDM 有效版本\n+ 订单批量', '历史已批\n工序卡', '设备/工装\n能力表']):
    ax.text(0.0605, 0.715 - i * 0.135, t, ha='center', va='center', fontsize=7.2, color=SUB, linespacing=1.5)
arrow(ax, 0.115, 0.535, 0.146, 0.895, color='#93c5fd')

# output container (right)
p = FancyBboxPatch((0.887, 0.235), 0.105, 0.60, boxstyle='round,pad=0.008,rounding_size=0.015',
                   linewidth=.8, edgecolor='#86efac', facecolor='#f0fdf4', zorder=1)
ax.add_patch(p)
ax.text(0.9395, 0.805, '输出', ha='center', fontsize=8, color=GREEN, fontweight='bold')
for i, t in enumerate(['要素提取表\n置信度+依据框', '工序卡草稿\n22 字段', '风险清单\n+ 历史来源', '签审记录\nPDM 留痕']):
    ax.text(0.9395, 0.715 - i * 0.135, t, ha='center', va='center', fontsize=7.2, color=SUB, linespacing=1.5)
arrow(ax, 0.852, 0.30, 0.884, 0.37, color='#86efac')

# layers (middle)
layers = [
    ('L0  接入与预检', '格式/DPI≥300/倾斜/语种/制图标准识别；PDM 版本比对；不通过 → 转文控', '#eef2ff'),
    ('L1  版面检测（YOLO/DETR + LayoutLMv3）', '标题栏、明细栏、技术要求、公差框、视图区定位与裁切', '#e0f2fe'),
    ('L2  多模态要素抽取（VLM）', '14 类要素 + 字段级置信度 + 原图证据框；K1 字段双模型投票', '#e0f2fe'),
    ('L3  确定性规则校验（不依赖模型）', '16 条几何/标准/能力规则；输出 PASS / WARN / BLOCK 与规则码', '#fef3c7'),
    ('L4  工艺检索与约束推理', '历史同族工艺检索 + few-shot 工艺链语法 + 设备能力求解 + 校验-修复环', '#dcfce7'),
    ('L5  草稿装配', '22 字段工序卡 + 来源标签（图纸/历史/规则）+ 风险清单 + 依据链', '#dcfce7'),
    ('L6  人工复核与签审', '文控 → 工艺 → 质量 → 主管；字段级修改留痕；未签审不得发布', '#fee2e2'),
]
y0 = 0.865; h = 0.078; gap = 0.012
for i, (t, s, fc) in enumerate(layers):
    y = y0 - i * (h + gap)
    box(ax, 0.155, y, 0.69, h, t, s, fc=fc, fs=8.0, sfs=6.9)

for i in range(len(layers) - 1):
    y_top = y0 - i * (h + gap); y_next = y0 - (i + 1) * (h + gap) + h
    arrow(ax, 0.50, y_top, 0.50, y_next + 0.002)

ax.annotate('', xy=(0.157, 0.325), xytext=(0.157, 0.405),
            arrowprops=dict(arrowstyle='-|>', color='#b45309', lw=1, ls='--'))
ax.text(0.148, 0.365, '驳回\n重算', fontsize=6.2, color=ORANGE, ha='right', va='center')

ax.annotate('', xy=(0.25, 0.155), xytext=(0.66, 0.155),
            arrowprops=dict(arrowstyle='-|>', color='#15803d', lw=1, ls='--'))
ax.text(0.46, 0.085, '学习闭环：人工采纳/修改 → 规则库 + few-shot 样例 + 漂移监控', fontsize=7.4, color=GREEN)

fig.tight_layout()
fig.savefig(os.path.join(CH, 'fig_arch.png'), facecolor='white', bbox_inches='tight')
plt.close(fig)

# ---------------- process chain grammar ----------------
fig, ax = plt.subplots(figsize=(9.2, 2.1), dpi=220)
ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.axis('off')
steps = [
    ('下料', '锯切/激光\n毛坯余量≥2mm'),
    ('粗加工', '车/铣外形\n留 0.8–1.2mm'),
    ('精加工', 'IT7–IT8\nRa1.6–3.2'),
    ('特征加工', '钻/镗/攻丝\n孔数·位置度'),
    ('去毛刺', '孔口倒角\n锐边倒钝'),
    ('表面处理', '发黑/阳极氧化\n钝化（可外协）'),
    ('终检', '关键尺寸\n首件+全检'),
]
n = len(steps); w = 0.112; gap = 0.022; x = 0.02
colors = ['#e0f2fe', '#dbeafe', '#dbeafe', '#ede9fe', '#fef3c7', '#dcfce7', '#fee2e2']
for i, ((t, s), c) in enumerate(zip(steps, colors)):
    box(ax, x, 0.38, w, 0.40, t, s, fc=c, fs=8.2, sfs=6.4)
    if i:
        arrow(ax, x - gap + 0.002, 0.58, x - 0.004, 0.58)
    x += w + gap
ax.text(0.5, 0.20, '前置约束：工序号只增不减；关键工序（精车/镗孔/攻丝）必须配置检验项与首件检验；外协工序单独标记；'
                  '设备不可用或超行程 → 求解器换机或阻断', ha='center', fontsize=7.2, color=SUB)
ax.text(0.5, 0.90, '工艺链语法：LLM 只能在合法节点内选工序，不能发明工序', ha='center',
        fontsize=10, color=INK, fontweight='bold')
fig.tight_layout()
fig.savefig(os.path.join(CH, 'fig_chain.png'), facecolor='white', bbox_inches='tight')
plt.close(fig)

# ---------------- human review state machine ----------------
fig, ax = plt.subplots(figsize=(9.2, 2.4), dpi=220)
ax.set_xlim(0, 1); ax.set_ylim(0, 1); ax.axis('off')
roles = [('AI 生成', '草稿 + 风险清单', '#e0f2fe'),
         ('文控', '版本/有效性', '#eef2ff'),
         ('工艺 PE', '可加工性/工序', '#dbeafe'),
         ('质量 QE', '检验项/关键特性', '#fef3c7'),
         ('主管', '签审发布', '#dcfce7'),
         ('车间/编程', '接收生效版', '#f3f4f6')]
w = 0.125; gap = 0.037; x = 0.02
for i, (t, s, c) in enumerate(roles):
    box(ax, x, 0.42, w, 0.34, t, s, fc=c, fs=8.0, sfs=6.6)
    if i:
        arrow(ax, x - gap + 0.003, 0.59, x - 0.004, 0.59)
    x += w + gap
ax.text(0.5, 0.20, '任一环节驳回 → 回到“草稿”状态并记录原因；未完成四级签审，PDM 不生成生效版本',
        ha='center', fontsize=7.2, color=SUB)
ax.text(0.5, 0.9, '四级人工闸门：AI 只出草稿，人负责判断与签署', ha='center',
        fontsize=10, color=INK, fontweight='bold')
fig.tight_layout()
fig.savefig(os.path.join(CH, 'fig_review.png'), facecolor='white', bbox_inches='tight')
plt.close(fig)
print('figs done')
