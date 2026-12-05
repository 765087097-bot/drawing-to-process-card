# -*- coding: utf-8 -*-
"""工序卡项目 · 图纸 OCR 微服务

职责只有一件事：把图纸文件变成"带坐标与置信度的文本块"，不做任何业务判断。

为什么单独起一个 Python 服务而不是在 Next.js 里做：
  1. OCR 依赖 onnxruntime / OpenCV / PyMuPDF，这些库在 Node 侧没有等价替代；
  2. 识别是 CPU 密集的长任务（单页 3–10 秒），放在 Next 的请求线程里会拖垮整站；
  3. 服务无状态、不碰数据库，密钥与业务数据都不进来，边界清晰。

识别引擎说明：
  使用 RapidOCR（onnxruntime 运行时加载 PP-OCRv4 模型），与 PaddleOCR 同一套模型权重，
  但不需要安装 PaddlePaddle，Windows 上安装体积与失败率都低得多。

启动（本机开发）：
  cd services/ocr
  python -m uvicorn main:app --host 127.0.0.1 --port 8001

启动（云主机对外提供服务，例如恒源云「自定义服务」）：
  python -m uvicorn main:app --host 0.0.0.0 --port 8080
云平台的反向代理只转发 8080 与 0.0.0.0 监听，绑 127.0.0.1 或换端口都连不上。

公网加固开关（都用环境变量，默认值适合开发，上线前按 deploy/README.md 收紧）：
  OCR_MAX_BYTES    单文件上限，默认 26214400（25MB）
  OCR_RATE_LIMIT   每 IP 每分钟请求数上限，默认 60，0 表示关闭
  OCR_AUDIT_LOG    审计日志路径，默认 ./audit.log；设为 - 则只打到 stdout
  OCR_SERVICE_TOKEN 共享令牌，必须与 Vercel 的 OCR_SERVICE_TOKEN 一致
"""
import hashlib
import hmac
import json
import logging
import os
import re
import threading
import time
from collections import defaultdict, deque

import cv2
import fitz  # PyMuPDF
import numpy as np
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from rapidocr_onnxruntime import RapidOCR

VERSION = '1.1'

app = FastAPI(title='drawing-ocr', version=VERSION)

_MAX_BYTES = int(os.environ.get('OCR_MAX_BYTES', str(25 * 1024 * 1024)))
_RATE_LIMIT = int(os.environ.get('OCR_RATE_LIMIT', '60'))
_RATE_WIN = 60.0
_STARTED_AT = time.time()

_audit_logger_cache = {}
_audit_lock = threading.Lock()
_hits = defaultdict(deque)
_hits_lock = threading.Lock()


def _audit(msg: dict) -> None:
    """审计日志：只记「谁在什么时候传了多大的什么东西、结果怎样」。

    故意不记文件名（图纸图号属于客户信息），只记后缀与内容哈希，
    这样既能对上号（Vercel 侧有同名哈希）又不把业务信息落到日志里。
    """
    path = os.environ.get('OCR_AUDIT_LOG', 'audit.log').strip() or '-'
    msg = {'ts': time.strftime('%Y-%m-%dT%H:%M:%S%z'), **msg}
    line = json.dumps(msg, ensure_ascii=False)
    if path == '-':
        print(line, flush=True)
        return
    with _audit_lock:
        lg = _audit_logger_cache.get(path)
        if lg is None:
            lg = logging.getLogger('ocr-audit-' + path)
            lg.setLevel(logging.INFO)
            lg.propagate = False
            h = logging.FileHandler(path, encoding='utf-8')
            h.setFormatter(logging.Formatter('%(message)s'))
            lg.addHandler(h)
            _audit_logger_cache[path] = lg
        lg.info(line)


def _client_ip(request: Request) -> str:
    """云平台反代下真实 IP 在 X-Forwarded-For 的第一段。"""
    xff = request.headers.get('x-forwarded-for', '')
    if xff:
        return xff.split(',')[0].strip()
    return request.client.host if request.client else '-'


def _rate_ok(ip: str) -> bool:
    if _RATE_LIMIT <= 0:
        return True
    now = time.time()
    with _hits_lock:
        q = _hits[ip]
        while q and now - q[0] > _RATE_WIN:
            q.popleft()
        if len(q) >= _RATE_LIMIT:
            return False
        q.append(now)
        if len(_hits) > 4096:  # 防止字典无限增长
            for k in [k for k, v in _hits.items() if not v]:
                _hits.pop(k, None)
        return True


_engine = None


def engine() -> RapidOCR:
    """惰性初始化：模型加载约 1–2 秒，首次请求时再加载，避免启动即占内存。"""
    global _engine
    if _engine is None:
        _engine = RapidOCR()
    return _engine


def _scale_for(w: int, h: int) -> float:
    """150 dpi 图纸上的小字直接 OCR 会大面积误识，先放大再识别。
    阈值来自实测：2 倍放大后标题栏的 Material / ISO 13715 / M36x4 才可读。
    """
    mx = max(w, h)
    if mx < 3000:
        return 2.0
    if mx < 4500:
        return 1.5
    return 1.0


def _run_engine(img_bgr: np.ndarray, scale: float):
    """对一块图跑 OCR，返回相对该块的坐标（已除以放大倍数）。"""
    work = img_bgr
    if scale != 1.0:
        work = cv2.resize(img_bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    res, _ = engine()(work)
    blocks = []
    for item in (res or []):
        box, text, conf = item[0], item[1], item[2]
        text = str(text).strip()
        if not text:
            continue
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        blocks.append({
            'text': text,
            'bbox': [round(min(xs) / scale, 1), round(min(ys) / scale, 1),
                     round(max(xs) / scale, 1), round(max(ys) / scale, 1)],
            'conf': round(float(conf), 4),
        })
    return blocks


_TILE_STEP = 1500      # 大图分块步长（原图像素）。实测 2000 会把局部视图的小字切成两半
_TILE_OVERLAP = 300    # 相邻块重叠，避免把一行文字切断


def _dedupe_blocks(blocks):
    """重叠区域会把同一行文字识别两次，按 文本+中心位置 去重。"""
    kept, seen = [], {}
    for b in blocks:
        key = re.sub(r'\s+', '', b['text']).lower()
        cx = (b['bbox'][0] + b['bbox'][2]) / 2
        cy = (b['bbox'][1] + b['bbox'][3]) / 2
        bucket = seen.setdefault(key, [])
        if any(abs(cx - x) < 40 and abs(cy - y) < 25 for x, y in bucket):
            continue
        bucket.append((cx, cy))
        kept.append(b)
    return kept


def _ocr_image(img_bgr: np.ndarray):
    """返回 (blocks, width, height)。bbox 均为原图坐标。"""
    h, w = img_bgr.shape[:2]
    if max(w, h) <= 4500:
        blocks = _run_engine(img_bgr, _scale_for(w, h))
    else:
        # A1/A0 扫描件整张 OCR 会丢小字：按 2000px 分块、每块再放大后识别。
        blocks = []
        for y0 in range(0, h, _TILE_STEP):
            for x0 in range(0, w, _TILE_STEP):
                tile = img_bgr[y0:min(h, y0 + _TILE_STEP + _TILE_OVERLAP),
                               x0:min(w, x0 + _TILE_STEP + _TILE_OVERLAP)]
                if tile.size == 0:
                    continue
                tile_h, tile_w = tile.shape[:2]
                scale = 2.0 if max(tile_w, tile_h) < 2600 else 1.5
                for b in _run_engine(tile, scale):
                    bb = b['bbox']
                    blocks.append({
                        'text': b['text'],
                        'bbox': [round(bb[0] + x0, 1), round(bb[1] + y0, 1),
                                 round(bb[2] + x0, 1), round(bb[3] + y0, 1)],
                        'conf': b['conf'],
                    })
        blocks = _dedupe_blocks(blocks)

    # 阅读顺序：先按 y 分行（阈值取字高中位数的 0.6 倍），行内按 x
    if blocks:
        hs = sorted(b['bbox'][3] - b['bbox'][1] for b in blocks)
        tol = max(8.0, hs[len(hs) // 2] * 0.6)
        blocks.sort(key=lambda b: (b['bbox'][1], b['bbox'][0]))
        rows, cur = [], [blocks[0]]
        for b in blocks[1:]:
            if abs(b['bbox'][1] - cur[-1]['bbox'][1]) <= tol:
                cur.append(b)
            else:
                rows.append(cur)
                cur = [b]
        rows.append(cur)
        blocks = [b for r in rows for b in sorted(r, key=lambda z: z['bbox'][0])]
    return blocks, w, h


def _pdf_text_blocks(page):
    """PDF 自带文本层时直接取词：比 OCR 准，且零成本。无文本层返回 None。

    按 (block, line) 把词合并成整行再返回。为什么必须合并：
    PDF 文本层是按词给出的，单个词（"-" / "1," / "Rev"）喂给大模型会产生
    大量无意义片段，合并成行后既省 token 也更接近人读到的内容。
    """
    words = page.get_text('words')
    if not words:
        return None

    groups = {}
    for x0, y0, x1, y1, text, bno, lno, _wno in words:
        text = text.strip()
        if not text:
            continue
        key = (bno, lno)
        g = groups.get(key)
        if g is None:
            groups[key] = {'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'parts': [text]}
        else:
            g['x0'] = min(g['x0'], x0)
            g['y0'] = min(g['y0'], y0)
            g['x1'] = max(g['x1'], x1)
            g['y1'] = max(g['y1'], y1)
            g['parts'].append(text)

    blocks = []
    for g in groups.values():
        blocks.append({
            'text': ' '.join(g['parts']),
            'bbox': [round(g['x0'], 1), round(g['y0'], 1), round(g['x1'], 1), round(g['y1'], 1)],
            'conf': None,  # 文本层没有置信度，不参与 min() 计算，按高可信处理
        })
    blocks.sort(key=lambda b: (round(b['bbox'][1] / 6), b['bbox'][0]))
    return blocks


def _decode(data: bytes) -> np.ndarray:
    """用 imdecode 而不是 imread：Windows 中文路径下 imread 会返回 None。"""
    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError('图片解码失败（文件可能损坏或不是图片）')
    return img


@app.get('/health')
def health():
    """只回健康状态与版本，不回 pid / 路径这类会泄露部署细节的信息。"""
    return {'ok': True, 'engine': 'rapidocr-ppocrv4', 'version': VERSION,
            'uptime_s': int(time.time() - _STARTED_AT)}


@app.post('/ocr')
async def ocr(
    request: Request,
    file: UploadFile = File(...),
    max_pages: int = Form(5),
    x_ocr_token: str = Header(default=''),
):
    """POST 一个图纸文件，返回 {engine, elapsed_ms, pages:[{page_no,width,height,source,blocks}]}"""
    ip = _client_ip(request)

    if not _rate_ok(ip):
        _audit({'ip': ip, 'status': 429, 'reason': 'rate_limit'})
        raise HTTPException(status_code=429, detail='请求过于频繁，请稍后再试')

    expected = os.environ.get('OCR_SERVICE_TOKEN', '').strip()
    if expected and expected != 'change-me':
        # 定时比较，避免逐字符比较带来的时序差异
        if not hmac.compare_digest(x_ocr_token or '', expected):
            _audit({'ip': ip, 'status': 401, 'reason': 'bad_token'})
            raise HTTPException(status_code=401, detail='OCR token 不匹配')

    data = await file.read()
    if not data:
        _audit({'ip': ip, 'status': 400, 'reason': 'empty'})
        raise HTTPException(status_code=400, detail='空文件')
    if len(data) > _MAX_BYTES:
        _audit({'ip': ip, 'status': 413, 'bytes': len(data)})
        raise HTTPException(status_code=413, detail=f'文件超过 {_MAX_BYTES // (1024 * 1024)}MB 上限')

    started = time.time()
    name = (file.filename or '').lower()
    digest = hashlib.sha256(data).hexdigest()
    suffix = os.path.splitext(name)[1][:8]
    pages = []

    if name.endswith('.pdf') or data[:4] == b'%PDF':
        try:
            doc = fitz.open(stream=data, filetype='pdf')
        except Exception as e:  # noqa: BLE001
            raise HTTPException(status_code=400, detail=f'PDF 打不开：{e}') from e

        limit = max(1, min(int(max_pages or 5), doc.page_count))
        for i in range(limit):
            page = doc[i]
            blocks = _pdf_text_blocks(page)
            if blocks is None:
                # 扫描件：渲染成 300 dpi 再 OCR（300 dpi 兼顾小字与耗时）
                pix = page.get_pixmap(dpi=300)
                img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
                if pix.n == 4:
                    img = cv2.cvtColor(img, cv2.COLOR_RGBA2BGR)
                elif pix.n == 3:
                    img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
                else:
                    img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
                blocks, w, h = _ocr_image(img)
                pages.append({'page_no': i + 1, 'width': w, 'height': h,
                              'source': 'ocr_300dpi', 'blocks': blocks})
            else:
                pages.append({'page_no': i + 1, 'width': round(page.rect.width, 1),
                              'height': round(page.rect.height, 1),
                              'source': 'pdf_text', 'blocks': blocks})
        total_pages = doc.page_count
        doc.close()
    else:
        img = _decode(data)
        blocks, w, h = _ocr_image(img)
        pages.append({'page_no': 1, 'width': w, 'height': h, 'source': 'ocr', 'blocks': blocks})
        total_pages = 1

    result = {
        'ok': True,
        'engine': ','.join(sorted({p['source'] for p in pages})) or 'none',
        'elapsed_ms': int((time.time() - started) * 1000),
        'page_count': total_pages,
        'truncated': total_pages > len(pages),
        'pages': pages,
    }
    _audit({
        'ip': ip,
        'status': 200,
        'suffix': suffix,
        'bytes': len(data),
        'sha256': digest,
        'pages': len(pages),
        'blocks': sum(len(p['blocks']) for p in pages),
        'ms': result['elapsed_ms'],
    })
    return result
