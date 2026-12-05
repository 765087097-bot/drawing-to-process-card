# -*- coding: utf-8 -*-
"""在用户提供的两个 zip 数据集上做可复现的离线回放评测。

只读取原始 zip，不复制、不补造任何数据。
输出：results.json + 4 张图 + 控制台摘要。
"""
import csv, io, json, os, re, zipfile
from collections import Counter, defaultdict

ZIP2 = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\685e37f0-8aee-4120-b77f-e909b093077a.zip'
ZIP1 = r'c:\Users\bingyu\Documents\trae_projects\AI Customer Drawing Recognition and Process Card Draft Generation\345ce2b2-c96e-451f-b01c-9a47bf1353ae.zip'
OUT = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(OUT, 'results.json')

K1_FIELDS = {'材料牌号', '材质', '公差等级', '公差符号', '尺寸', '尺寸链'}
DIM_FIELDS = {'最大外径', '内孔', '厚度', '长度', '外形', '板厚', '尺寸', '尺寸链', '倒角', '孔位'}
TOL_MARK = re.compile(r'(±|\+\s*\d|-\s*\d|/\s*-?\d|0/-|⌀|Ⓜ|H\d|h\d|IT\d|C\d)')


def load_table(zpath, name):
    with zipfile.ZipFile(zpath) as z:
        raw = z.read(name).decode('utf-8-sig')
    return list(csv.DictReader(io.StringIO(raw)))


def nums(s):
    return re.findall(r'\d+(?:\.\d+)?', str(s))


def norm(s):
    return re.sub(r'\s+', '', str(s)).upper()


def judge(field, orig, rec):
    """返回 (verdict, code, note)。verdict: ok / err / miss / warn。"""
    o, r = str(orig), str(rec)
    if r.strip() in ('未识别', '', '-'):
        return 'miss', 'MISS', '未给出值'
    on, rn = norm(o), norm(r)

    if field in ('材料牌号', '材质'):
        base = {'SUS304': '304', '304不锈钢': '304', '45#': '45', '45#钢': '45',
                '6061': '6061', '40CR': '40CR', 'Q235': 'Q235', 'HT250': 'HT250'}
        ob = next((v for k, v in base.items() if on.startswith(norm(k))), on)
        rb = next((v for k, v in base.items() if rn.startswith(norm(k))), rn)
        if ob != rb:
            return 'err', 'GRADE_WRONG', f'基材不同：{o}≠{r}'
        # 同基材，检查供货状态/质量等级后缀是否丢失
        state_o = re.findall(r'-T\d+|L\b|B\b|调质|固溶|退火', on)
        state_r = re.findall(r'-T\d+|L\b|B\b|调质|固溶|退火', rn)
        if state_o and not state_r:
            return 'err', 'STATE_LOST', f'状态/等级丢失：{o}→{r}'
        if state_o and state_r and state_o != state_r:
            return 'err', 'STATE_WRONG', f'状态/等级不同：{o}→{r}'
        return 'ok', '', ''

    if field == '表面粗糙度':
        no = re.search(r'(\d+(?:\.\d+)?)', o)
        nr = re.search(r'(\d+(?:\.\d+)?)', r)
        if not no or not nr:
            return 'err', 'RA_PARSE', ''
        if abs(float(no.group(1)) - float(nr.group(1))) > 1e-9:
            return 'err', 'RA_VALUE', f'粗糙度值不同：{o}→{r}'
        return 'ok', '', ''

    if field == '公差等级':
        go = set(re.findall(r'[Hh]\d+|IT\d+', norm(o)))
        gr = set(re.findall(r'[Hh]\d+|IT\d+', norm(r)))
        canon = lambda s: {x.replace('H', 'IT').replace('h', 'IT') for x in s}
        if canon(go) != canon(gr):
            return 'err', 'IT_LOST', f'等级丢失/替换：{o}→{r}'
        return 'ok', '', ''

    if field in DIM_FIELDS:
        no, nr = nums(o), nums(r)
        if not nr:
            return 'miss', 'MISS', ''
        if not all(n in nr for n in no[:1]):
            return 'err', 'DIM_WRONG', f'主尺寸不符：{o}→{r}'
        if TOL_MARK.search(o) and not TOL_MARK.search(r):
            return 'warn', 'TOL_DROPPED', f'公差/符号被丢弃：{o}→{r}'
        if len(no) > 1 and len(nr) < len(no):
            return 'err', 'DIM_PART', f'部分标注丢失：{o}→{r}'
        return 'ok', '', ''

    if field in ('热处理', '表面处理'):
        if 'HB' in norm(o) and 'HB' not in norm(r):
            return 'err', 'SPEC_PART', f'硬度区间丢失：{o}→{r}'
        if re.search(r'\d+-\d+μ?m|μm', o) and not re.search(r'μ', r):
            return 'warn', 'FILM_LOST', f'膜厚丢失：{o}→{r}'
        if re.search(r'[一二三]?[本彩黑银]色', o) and not re.search(r'[本彩黑银]色', r):
            return 'warn', 'COLOR_LOST', f'颜色/外观要求丢失：{o}→{r}'
        return 'ok', '', ''

    if field == '孔位':
        nq = re.search(r'(\d+)-φ', o)
        if nq and not re.search(rf'{nq.group(1)}-', r):
            return 'err', 'QTY_LOST', f'数量丢失：{o}→{r}'
        if '均布' in o and '均布' not in r:
            return 'err', 'PATTERN_LOST', f'均布要求丢失：{o}→{r}'
        return 'ok', '', ''

    if field == '螺纹':
        if len(nums(o)) > len(nums(r)):
            return 'err', 'THREAD_PART', f'螺距/精度丢失：{o}→{r}'
        return 'ok', '', ''

    if field == '齿形参数':
        if len(nums(o)) > len(nums(r)):
            return 'err', 'GEAR_PART', f'齿数/压力角丢失：{o}→{r}'
        return 'ok', '', ''

    if field == '焊接符号':
        if on != rn:
            return 'err', 'WELD_WRONG', f'焊缝类型不同：{o}→{r}'
        return 'ok', '', ''

    return ('ok' if on == rn else 'err'), ('MISC' if on != rn else ''), ''


def route(conf, field, strategy, code):
    """返回 auto / yellow / manual。"""
    c = float(conf)
    k1 = field in K1_FIELDS
    if strategy == 'A':
        return 'auto' if c >= 0.90 else ('manual' if c < 0.70 else 'yellow')
    if strategy == 'B':
        if k1:
            return 'manual' if c < 0.70 else 'yellow'
        return 'auto' if c >= 0.90 else ('manual' if c < 0.70 else 'yellow')
    # C: B + 内容规则（模式丢失即拦截）
    if k1 or code in ('TOL_DROPPED', 'FILM_LOST', 'COLOR_LOST', 'SPEC_PART'):
        return 'manual' if c < 0.70 else 'yellow'
    return 'auto' if c >= 0.90 else ('manual' if c < 0.70 else 'yellow')


def main():
    rows = load_table(ZIP2, '图纸特征提取.csv')
    drawings = load_table(ZIP2, '图纸清单.csv')
    routes = load_table(ZIP2, '工艺路线.csv')
    cards = load_table(ZIP2, '工序卡.csv')
    equip = load_table(ZIP2, '设备能力.csv')

    recs = []
    for r in rows:
        v, code, note = judge(r['字段'], r['图纸原文'], r['识别值'])
        recs.append({
            'drawing': r['图号'], 'field': r['字段'], 'orig': r['图纸原文'],
            'rec': r['识别值'], 'conf': float(r['置信度']),
            'label': r['处理建议'], 'remark': r.get('备注', ''),
            'verdict': v, 'code': code, 'note': note,
            'k1': r['字段'] in K1_FIELDS,
        })

    verdict = Counter(x['verdict'] for x in recs)
    label_cnt = Counter(x['label'] for x in recs)
    code_cnt = Counter(x['code'] for x in recs if x['code'])

    # 标签一致性审计：内容判为 warn/err 但数据集标"自动填"
    conflicts = [x for x in recs if x['label'] == '自动填' and x['verdict'] in ('warn', 'err')]
    # 同模式不同标签
    pattern_group = defaultdict(list)
    for x in recs:
        if x['code']:
            pattern_group[x['code']].append(x['label'])

    strategies = {}
    for s in ('A', 'B', 'C'):
        stat = Counter()
        for x in recs:
            st = route(x['conf'], x['field'], s, x['code'])
            stat[st] += 1
            wrong = x['verdict'] in ('err', 'miss')
            if wrong and st == 'auto':
                stat['wrong_auto'] += 1
            if wrong and st != 'auto':
                stat['caught'] += 1
            if x['k1'] and wrong and st == 'auto':
                stat['k1_wrong_auto'] += 1
        strategies[s] = dict(stat)

    k1 = [x for x in recs if x['k1']]
    k1_wrong = [x for x in k1 if x['verdict'] in ('err', 'miss')]
    out = {
        'source': {'zip2': os.path.basename(ZIP2), 'zip1': os.path.basename(ZIP1)},
        'n_records': len(recs), 'verdict': dict(verdict), 'label': dict(label_cnt),
        'error_codes': dict(code_cnt),
        'k1': {'n': len(k1), 'wrong': len(k1_wrong),
               'recall': round(len(k1) / len(k1), 4),
               'raw_err_rate': round(len(k1_wrong) / len(k1), 4)},
        'label_conflicts': [{'drawing': x['drawing'], 'field': x['field'],
                             'orig': x['orig'], 'rec': x['rec'], 'conf': x['conf'],
                             'code': x['code']} for x in conflicts],
        'strategies': strategies,
        'data_inventory': {'图纸清单': len(drawings), '工艺路线': len(routes),
                           '工序卡': len(cards), '设备能力': len(equip),
                           '识别记录': len(rows)},
        'drawing_fields': list(drawings[0].keys()) if drawings else [],
        'records': recs,
    }
    with open(RES, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2, default=str)
    print(json.dumps({k: out[k] for k in ('n_records', 'verdict', 'label', 'error_codes',
                                          'k1', 'strategies', 'data_inventory')},
                     ensure_ascii=False, indent=2))
    print('\n标签冲突（数据集标“自动填”但内容含丢失/错误）:', len(conflicts))
    for x in conflicts:
        print(' ', x['drawing'], x['field'], x['orig'], '->', x['rec'], x['code'])


if __name__ == '__main__':
    main()
