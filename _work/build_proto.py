# -*- coding: utf-8 -*-
"""Generate the static prototype data file from the D2 datasets."""
import csv, json, os, math

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.dirname(os.path.abspath(__file__))
DS2 = os.path.join(WORK, 'ds2')

def rows(name):
    with open(os.path.join(DS2, name), encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))

drawings = rows('图纸清单.csv')
features = rows('图纸特征提取.csv')
cards = rows('工序卡.csv')
routes = rows('工艺路线.csv')
machines = rows('设备能力.csv')

WRONG = {
    ('DWG-001','热处理'), ('DWG-002','材料牌号'),
    ('DWG-006','公差符号'), ('DWG-007','材料牌号'), ('DWG-008','表面粗糙度'),
    ('DWG-009','材料牌号'), ('DWG-010','尺寸'), ('DWG-011','热处理'),
    ('DWG-012','表面处理'), ('DWG-013','孔位'), ('DWG-014','倒角'),
    ('DWG-015','材质'), ('DWG-016','尺寸链'), ('DWG-017','焊接符号'),
    ('DWG-018','螺纹'), ('DWG-019','齿形参数'), ('DWG-020','材料牌号'),
}
MISSING = {('DWG-003','焊接符号')}
K1 = {'材料牌号','材质','公差等级','公差符号','尺寸','尺寸链','最大外径','内孔','长度','外形','板厚','孔位'}
SECOND = {'热处理','表面处理','表面粗糙度','螺纹','焊接符号','齿形参数','倒角'}

def truth(r):
    k = (r['图号'], r['字段'])
    return 'missing' if k in MISSING else ('wrong' if k in WRONG else 'correct')

def route(r):
    t = truth(r); c = float(r['置信度']); f = r['字段']
    if t == 'missing':
        return 'manual'
    if f in K1:
        return 'yellow' if c >= 0.7 else 'manual'
    if f in SECOND:
        return 'auto' if c >= 0.9 else ('yellow' if c >= 0.7 else 'manual')
    return 'auto' if c >= 0.9 else ('yellow' if c >= 0.7 else 'manual')

# ---------------- schematic + evidence boxes ----------------
# canvas 820 x 520
PART_TYPE = {'法兰盘':'flange','轴套':'sleeve','连接板':'plate','端盖':'cap','传动轴':'shaft'}

DIM_TEXT = {
    'flange': 'φ150 h7', 'sleeve': 'φ55 h8', 'plate': '180×120×8',
    'cap': 'φ120 h8', 'shaft': 'φ40×260',
}

def evidence(field, ptype):
    # normalized boxes on the 820x520 canvas; approximate, marked "示意" in UI
    title = {
        '材料牌号': (612, 402, 200, 20),
        '材料': (612, 402, 200, 20),
        '材质': (612, 402, 200, 20),
        '热处理': (612, 442, 200, 18),
        '表面处理': (612, 462, 200, 18),
        '公差等级': (612, 422, 200, 18),
    }
    if field in title:
        return list(title[field])
    if field in ('最大外径', '最大外形尺寸', '外形'):
        return [268, 246, 230, 26]
    if field == '内孔':
        return [300, 262, 120, 22]
    if field in ('厚度', '板厚', '长度'):
        return [560, 238, 90, 50]
    if field == '孔位':
        return [318, 178, 170, 120]
    if field == '表面粗糙度':
        return [470, 300, 120, 22]
    if field in ('公差符号', '尺寸链', '尺寸'):
        return [300, 220, 200, 24]
    if field in ('焊接符号', '倒角', '螺纹', '齿形参数'):
        return [60, 60, 250, 90]
    return [612, 402, 200, 20]

# ---------------- PDM effective versions (mock) ----------------
PDM = {'DWG-001':'v1','DWG-001-02':'v2','DWG-001-03':'v2','DWG-001-04':'v1',
       'DWG-002':'v2','DWG-002-02':'v1','DWG-002-03':'v3','DWG-002-04':'v2',
       'DWG-003':'v3','DWG-003-02':'v2','DWG-003-03':'v1','DWG-003-04':'v3',
       'DWG-004':'v1','DWG-004-02':'v2','DWG-004-03':'v2','DWG-004-04':'v1',
       'DWG-005':'v2','DWG-005-02':'v1','DWG-005-03':'v3','DWG-005-04':'v2'}

CLIENT_STD = {'C01':'GB','C02':'GB','C05':'JIS','C07':'GB','C09':'ASME','C10':'GB','C12':'DIN'}
CLIENT_NAME = {'C01':'宁波华翔机械','C02':'苏州精工传动','C05':'大阪精机','C07':'无锡恒力重工',
               'C09':'美国 MTE Corp.','C10':'常州法兰制造','C12':'德国 Hammel GmbH'}

by_no = {}
for r in drawings:
    by_no[r['图号']] = r

fam = lambda no: no.split('-')[0] + '-' + no.split('-')[1] if no.count('-') >= 2 else no
def base_no(no):
    parts = no.split('-')
    return '-'.join(parts[:2]) if len(parts) >= 3 else no

for r in drawings:
    r['_base'] = base_no(r['图号'])
    r['_type'] = PART_TYPE.get(r['零件名称'], 'flange')
    r['_pdm'] = PDM.get(r['图号'], r['版本'])
    r['_std'] = CLIENT_STD.get(r['客户编号'], 'GB')
    r['_client'] = CLIENT_NAME.get(r['客户编号'], '客户 ' + r['客户编号'])
    r['_conflict'] = r['_pdm'] != r['版本']
    r['_blank'] = DIM_TEXT.get(r['_type'], 'φ100')
    r['_draft_no'] = base_no(r['图号'])

# ---------------- feature enrichment ----------------
for r in features:
    r['truth'] = truth(r)
    r['route'] = route(r)
    r['key'] = r['字段'] in K1
    r['crit'] = r['字段'] in K1
    r['conf'] = float(r['置信度'])
    r['bbox'] = evidence(r['字段'], PART_TYPE.get(by_no.get(r['图号'], {}).get('零件名称', ''), 'flange'))
    r['checked'] = False

feat_by = {}
for r in features:
    feat_by.setdefault(r['图号'], []).append(r)

# ---------------- rules ----------------
RULE_DEF = [
    ('R01','版本有效性','图号族版本与 PDM 有效版本一致','BLOCK'),
    ('R02','图纸质量','清晰度/DPI/倾斜/缺页满足识别下限','BLOCK'),
    ('R03','单位与比例','单位（mm/inch）与比例明确','WARN'),
    ('R04','投影视角','第一/第三角与标准一致','WARN'),
    ('R05','材料完整性','牌号后缀与供货状态完整','BLOCK'),
    ('R06','热处理完整','状态与硬度区间完整','WARN'),
    ('R07','GD&T 完整','符号/基准/最大实体条件完整','BLOCK'),
    ('R08','粗糙度精度','Ra 小数位与比较符正确','BLOCK'),
    ('R09','孔数与均布','孔数/均布/孔距与视图一致','BLOCK'),
    ('R10','尺寸链闭合','上下偏差方向与闭合','BLOCK'),
    ('R11','公差能力','公差等级与工艺能力匹配','WARN'),
    ('R12','设备能力','行程/精度/转速/状态满足','BLOCK'),
    ('R13','工序顺序','前置工序与工艺链合法','WARN'),
    ('R14','表面处理','膜厚与是否外协明确','WARN'),
    ('R15','检验配置','关键工序有检验项与首件','BLOCK'),
    ('R16','工时合理','单件/准备工时与批量匹配','WARN'),
]

def rule_rows(d):
    no = d['图号']; fs = feat_by.get(no, [])
    has = lambda field: any(f['字段'] == field for f in fs)
    bad = lambda field: any(f['字段'] == field and f['truth'] in ('wrong','missing') for f in fs)
    out = []
    for code, name, desc, sev in RULE_DEF:
        status, detail = 'PASS', '通过'
        if code == 'R01':
            if d['_conflict']:
                status, detail = 'BLOCK', f"数据集版本 {d['版本']} 与 PDM 有效版本 {d['_pdm']} 不一致，转文控"
            else:
                detail = f"与 PDM {d['_pdm']} 一致"
        elif code == 'R02':
            if d['图纸清晰度'] == '模糊':
                status, detail = 'BLOCK', '清晰度=模糊，小字号公差不可信，退回补图'
            elif d['图纸清晰度'] == '一般':
                status, detail = 'WARN', '清晰度=一般，小字号字段需人工复核'
            else:
                detail = '清晰度=清晰，DPI 满足'
        elif code == 'R03':
            detail = '单位 mm，比例 1:1（标题栏识别）'
        elif code == 'R04':
            if d['_std'] in ('JIS','ASME'):
                status, detail = 'WARN', f"{d['_std']} 常用第三角投影，需确认视图方向"
            else:
                detail = f"{d['_std']} / 第一角，符合集团习惯"
        elif code == 'R05':
            if no == 'DWG-002':
                status, detail = 'BLOCK', '材料 6061-T6 被读为 6061，状态后缀丢失'
            elif no == 'DWG-003':
                detail = 'SUS304 → 304 不锈钢，牌号等价'
            elif no == 'DWG-001':
                detail = '45# → 45#钢，允许归一'
            else:
                detail = '牌号与状态完整'
        elif code == 'R06':
            if no == 'DWG-001':
                status, detail = 'WARN', '调质 HB220-250 的硬度区间丢失'
            elif no == 'DWG-002':
                detail = 'T6 状态完整'
            else:
                detail = '不适用 / 已完整'
        elif code == 'R07':
            if has('公差符号') and bad('公差符号'):
                status, detail = 'BLOCK', '位置度 φ0.02 Ⓜ 被读为 +0.02，符号与基准丢失'
            else:
                detail = '无 GD&T 或已完整'
        elif code == 'R08':
            if has('表面粗糙度') and bad('表面粗糙度'):
                status, detail = 'BLOCK', 'Ra1.6 ⌄ 被读为 Ra16，放大 10 倍'
            else:
                detail = 'Ra 值与小数位一致'
        elif code == 'R09':
            if has('孔位') and bad('孔位'):
                status, detail = 'BLOCK', '孔数与均布要求丢失'
            else:
                detail = '孔数/均布与视图一致' if has('孔位') else '不适用'
        elif code == 'R10':
            if no == 'DWG-002':
                status, detail = 'WARN', '90 0/-0.1 的公差被截断为公称值 90'
            else:
                detail = '尺寸链闭合，偏差方向已保留'
        elif code == 'R11':
            if no == 'DWG-001':
                status, detail = 'WARN', 'φ150 IT7（0.04mm），CK6150 能力临界，建议在线测量'
            elif no == 'DWG-005':
                status, detail = 'WARN', 'IT6 + Ra0.8，需磨削工序'
            else:
                detail = '公差等级在设备能力内'
        elif code == 'R12':
            if no == 'DWG-002' and d['批量_件'] == '1500':
                status, detail = 'WARN', '批量 1500，CK6150 排队 5 单，建议分两批'
            else:
                detail = '所选设备可用，行程/精度满足'
        elif code == 'R13':
            detail = '下料→粗→精→特征→去毛刺→表面→终检，前置合法'
        elif code == 'R14':
            if no in ('DWG-001','DWG-002','DWG-003'):
                status, detail = 'WARN', '表面处理未标外协，需补外协标记与膜厚抽检'
            else:
                detail = '外协/膜厚已明确'
        elif code == 'R15':
            if no in ('DWG-001','DWG-002','DWG-003'):
                detail = '关键工序均配置检验项与首件'
            else:
                detail = '模板推演：关键工序需补首件'
                status = 'WARN'
        elif code == 'R16':
            detail = '单件与准备工时分离，批量修正后合理'
        out.append({'code':code,'name':name,'desc':desc,'sev':sev,'status':status,'detail':detail})
    return out

# ---------------- risks ----------------
def risk_rows(d):
    fs = feat_by.get(d['图号'], [])
    out = []
    for i, f in enumerate(fs):
        if f['truth'] in ('wrong','missing'):
            lvl = '高' if f['key'] else '中'
            if f['truth'] == 'missing':
                lvl = '高'
            action = '从原图重录并双人复核' if f['route'] == 'manual' else '逐项确认原文与识别值'
            out.append({'id': f"R-{f['字段'][:2]}-{i+1:02d}", 'field': f['字段'],
                        'issue': (f['备注'] or ('未识别，禁止编造')) + f"（原文：{f['图纸原文']}；识别：{f['识别值']}）",
                        'level': lvl, 'action': action, 'rule': 'R05' if f['字段'] in ('材料牌号','材质') else
                        ('R07' if '公差' in f['字段'] else ('R08' if '粗糙度' in f['字段'] else 'R09')),
                        'closed': False})
    if d['_conflict']:
        out.insert(0, {'id':'R01-VER','field':'版本','issue':f"数据集版本 {d['版本']} 与 PDM 有效版本 {d['_pdm']} 不一致",
                       'level':'高','action':'文控确认有效版本后再生成','rule':'R01','closed':False})
    if d['图纸清晰度'] == '模糊':
        out.insert(0, {'id':'R02-Q','field':'图纸质量','issue':'清晰度=模糊，小字号公差/粗糙度不可信',
                       'level':'高','action':'退回客户补图或提供矢量版','rule':'R02','closed':False})
    if d['_std'] in ('JIS','ASME'):
        out.append({'id':'R04-P','field':'投影','issue':f"{d['_std']} 常用第三角投影，存在视图方向风险",
                    'level':'中','action':'PE 确认视图方向并标注','rule':'R04','closed':False})
    if d['图号'] in ('DWG-001','DWG-002','DWG-003'):
        out.append({'id':'R14-S','field':'表面处理','issue':'未标注是否外协，膜厚抽检要求缺失',
                    'level':'低','action':'补外协标记与膜厚抽检','rule':'R14','closed':False})
    return out

# ---------------- draft cards ----------------
card_by = {}
for c in cards:
    card_by.setdefault(c['图号'], []).append(c)

def draft_for(d):
    src = d['_draft_no']
    if src not in card_by:
        src = 'DWG-001'
    out = []
    for c in card_by[src]:
        cc = dict(c)
        cc['图号'] = d['图号']
        cc['_source'] = '历史工艺' if d['图号'] in card_by else f'模板推演（{src}）'
        out.append(cc)
    return out

def missing_fields(d, draft):
    fs = feat_by.get(d['图号'], [])
    miss = [f['字段'] for f in fs if f['truth'] == 'missing']
    if d['图纸清晰度'] == '模糊':
        miss.append('全部关键尺寸（待补图）')
    return list(dict.fromkeys(miss))

drawing_ids = [d['图号'] for d in drawings]
data = {
    'drawings': drawings,
    'features': features,
    'cards': cards,
    'routes': routes,
    'machines': machines,
    'clients': CLIENT_NAME,
    'standards': {'GB':'第一角，公制','JIS':'第三角，公制','ASME':'第三角，英制为主','DIN':'第一角，公制'},
    'rules': {d['图号']: rule_rows(d) for d in drawings},
    'risks': {d['图号']: risk_rows(d) for d in drawings},
    'drafts': {d['图号']: draft_for(d) for d in drawings},
    'missing': {d['图号']: missing_fields(d, None) for d in drawings},
}
with open(os.path.join(WORK, 'app_data.json'), 'w', encoding='utf-8') as f:
    json.dump(data, f, ensure_ascii=False)
proto_dir = os.path.join(BASE, 'prototype')
os.makedirs(proto_dir, exist_ok=True)
with open(os.path.join(proto_dir, 'data.js'), 'w', encoding='utf-8') as f:
    f.write('window.APP_DATA = ')
    json.dump(data, f, ensure_ascii=False)
    f.write(';\n')

# quick sanity
print('drawings', len(drawings), 'features', len(features), 'drafts',
      sum(len(v) for v in data['drafts'].values()))
print('conflicts', [d['图号'] for d in drawings if d['_conflict']])
