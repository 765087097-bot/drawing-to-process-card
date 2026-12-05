export type EquipmentFurnace = {
  ratedLoadKg: number | null;
  hearthL: number | null;
  hearthW: number | null;
  hearthH: number | null;
};

export type ResolvedEquipment = {
  configured: boolean;
  filledBy: string | null;
  filledAt: string | null;
  furnace: EquipmentFurnace;
  tank: { tankAreaDm2: number | null };
  rack: { positionsPerRack: number | null; racksPerTank: number | null };
  heatReady: boolean;
  surfaceReady: boolean;
  missing: string[];
  error?: string;
};

export function resolveEquipment(raw: unknown): ResolvedEquipment;
export function loadEquipment(): ResolvedEquipment;
