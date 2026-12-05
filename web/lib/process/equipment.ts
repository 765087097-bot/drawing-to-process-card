/**
 * 设备能力清单（数据来源：_work/ds2/设备能力.csv，2026-10 版）。
 *
 * 为什么放代码里而不是数据库：本项目没有设备主数据表，第 5 步只需要
 * 「哪些设备能用」这一件事。等设备管理上线后再迁到库表，接口保持不变。
 *
 * 用途：① 生成 prompt 只给可用设备，模型不能选保养/故障机；
 *      ② 生成后确定性校验设备是否在清单内、是否可用，不靠模型自觉。
 */

export type MachineStatus = '可用' | '保养' | '故障';

export interface Machine {
  code: string;
  type: string;
  model: string;
  /** 用于从模型输出的自由文本里认出设备 */
  keywords: string[];
  status: MachineStatus;
  maxRpm: number | null;
}

export const MACHINES: Machine[] = [
  { code: 'M01', type: '数控车床', model: 'CK6150', keywords: ['CK6150'], status: '可用', maxRpm: 3000 },
  { code: 'M02', type: '数控车床', model: 'CK6150', keywords: ['CK6150'], status: '可用', maxRpm: 3000 },
  { code: 'M03', type: '加工中心', model: 'VMC850', keywords: ['VMC850'], status: '可用', maxRpm: 8000 },
  { code: 'M04', type: '加工中心', model: 'VMC1160', keywords: ['VMC1160'], status: '保养', maxRpm: 8000 },
  { code: 'M05', type: '钻床', model: 'Z5140', keywords: ['Z5140'], status: '可用', maxRpm: 1500 },
  { code: 'M06', type: '磨床', model: 'MM1420', keywords: ['MM1420'], status: '可用', maxRpm: 1800 },
  { code: 'M07', type: '带锯床', model: 'GB4028', keywords: ['GB4028'], status: '可用', maxRpm: null },
  { code: 'M08', type: '激光切割', model: '3015', keywords: ['3015', 'BODOR'], status: '可用', maxRpm: null },
  { code: 'M09', type: '数控车床', model: 'CK6140', keywords: ['CK6140'], status: '故障', maxRpm: 2500 },
  { code: 'M10', type: '加工中心', model: 'VMC850', keywords: ['VMC850'], status: '可用', maxRpm: 8000 },
  { code: 'M11', type: '线切割', model: 'DK7740', keywords: ['DK7740'], status: '可用', maxRpm: null },
  { code: 'M12', type: '三坐标', model: 'Global S 7.10.7', keywords: ['GLOBAL'], status: '可用', maxRpm: null },
];

/** 非设备工位：外协与手工作业，不属于设备能力清单，但允许出现在工序上 */
export const STATIONS = ['外协', '钳工台', '检验台', '热处理'];

export function availableMachines(): Machine[] {
  return MACHINES.filter((m) => m.status === '可用');
}

export function normalizeEquipmentText(text: string): string {
  return text.toUpperCase().replace(/\s+/g, '');
}

/**
 * 把模型给的设备文本映射到清单项。
 * 返回 machine=null 且 isStation=false 表示"清单里没有这个设备"。
 */
export function resolveEquipment(
  text: string | null
): { machine: Machine | null; isStation: boolean; known: boolean } {
  if (!text || !text.trim()) return { machine: null, isStation: true, known: true };
  const t = normalizeEquipmentText(text);
  if (STATIONS.some((s) => t.includes(s))) return { machine: null, isStation: true, known: true };

  // 先按设备编号（M01）认，再按型号关键字认
  const byCode = MACHINES.find((m) => t.includes(m.code));
  if (byCode) return { machine: byCode, isStation: false, known: true };

  const byKeyword = MACHINES.find((m) => m.keywords.some((k) => t.includes(k)));
  if (byKeyword) return { machine: byKeyword, isStation: false, known: true };

  return { machine: null, isStation: false, known: false };
}

/** prompt 里给模型看的可用设备行 */
export function equipmentPromptLines(): string {
  const machines = availableMachines()
    .map((m) => `- ${m.code} ${m.type} ${m.model}${m.maxRpm ? `（主轴≤${m.maxRpm} rpm）` : ''}`)
    .join('\n');
  // 工位不在设备能力清单里，但去毛刺/终检/热处理这类工序本来就该落在工位上。
  // 不写出来，模型会自造「手工」「钳工」之类的说法，被确定性校验判成「设备不在清单内」而降级依据。
  return `${machines}\n- 非设备工位（手工作业，直接照抄这四个词之一）：${STATIONS.join(' / ')}`;
}
