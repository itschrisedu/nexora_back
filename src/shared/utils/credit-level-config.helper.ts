import { NivelCredito } from '@prisma/client';
import { EncryptionService } from '../infrastructure/encryption/encryption.service';

export interface CreditLevelConfigRecord {
  nivel: NivelCredito;
  comprasRequeridas: number;
  limiteDolares: number;
  plazoDias: number;
  tenantId?: string | null;
}

const NIVEL_ORDER: NivelCredito[] = [
  NivelCredito.SIN_CREDITO,
  NivelCredito.NIVEL_1,
  NivelCredito.NIVEL_2,
  NivelCredito.NIVEL_3,
  NivelCredito.NIVEL_4,
];

/**
 * Valores base limpios para cualquier negocio nuevo (Negocio B parte en 0 para Sin Crédito).
 */
export const DEFAULT_CREDIT_LEVEL_CONFIGS: CreditLevelConfigRecord[] = [
  { nivel: NivelCredito.SIN_CREDITO, comprasRequeridas: 0, limiteDolares: 0, plazoDias: 0 },
  { nivel: NivelCredito.NIVEL_1, comprasRequeridas: 15, limiteDolares: 300, plazoDias: 15 },
  { nivel: NivelCredito.NIVEL_2, comprasRequeridas: 25, limiteDolares: 700, plazoDias: 30 },
  { nivel: NivelCredito.NIVEL_3, comprasRequeridas: 40, limiteDolares: 1500, plazoDias: 30 },
  { nivel: NivelCredito.NIVEL_4, comprasRequeridas: 60, limiteDolares: 3000, plazoDias: 45 },
];

/**
 * Garantiza de forma idempotente en PostgreSQL la columna nullable `tenantId` y la clave única compuesta
 * `(tenantId, nivel)` sobre `credit_level_config`, evitando fallos si `start:prod` corre sin `prisma db push`.
 */
export async function ensureCreditLevelConfigSchema(prisma: any): Promise<void> {
  if (typeof prisma?.$executeRawUnsafe !== 'function') {
    return;
  }
  const ddlStatements = [
    'ALTER TABLE "credit_level_config" ADD COLUMN IF NOT EXISTS "tenantId" TEXT;',
    'ALTER TABLE "credit_level_config" DROP CONSTRAINT IF EXISTS "credit_level_config_nivel_key";',
    'DROP INDEX IF EXISTS "credit_level_config_nivel_key";',
    'CREATE UNIQUE INDEX IF NOT EXISTS "credit_level_config_tenantId_nivel_key" ON "credit_level_config"("tenantId", "nivel");',
  ];
  for (const sql of ddlStatements) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch {
      // Ignora si el índice/restricción ya se encuentra ajustado en el entorno actual.
    }
  }
}

function safeDecryptRuc(encryption: EncryptionService | null | undefined, rawRuc?: string | null): string {
  if (!rawRuc) return '';
  let plain = rawRuc;
  if (encryption && typeof encryption.decrypt === 'function') {
    try {
      plain = encryption.decrypt(rawRuc);
    } catch {
      plain = rawRuc;
    }
  }
  const trimmed = (plain || '').trim();
  if (!trimmed || trimmed === '0000000000001') return '';
  return trimmed;
}

/**
 * Resuelve los IDs de sucursales/tenants de una misma empresa y su tenant matriz (rootTenantId),
 * garantizando aislamiento estricto entre negocios distintos (Negocio A vs Negocio B).
 */
export async function resolveOrganizationContext(
  prisma: any,
  encryption?: EncryptionService | null,
  tenantId?: string | null,
): Promise<{ rootTenantId: string | null; orgTenantIds: string[] }> {
  if (!tenantId) {
    return { rootTenantId: null, orgTenantIds: [] };
  }

  if (
    !prisma?.tenant?.findUnique ||
    !prisma?.tenant?.findMany ||
    !prisma?.user?.findMany
  ) {
    return { rootTenantId: tenantId, orgTenantIds: [tenantId] };
  }

  const targetTenant = await prisma.tenant.findUnique({
    where: { id: tenantId },
    include: { businessConfig: true },
  });
  if (!targetTenant) {
    return { rootTenantId: tenantId, orgTenantIds: [tenantId] };
  }

  const targetRuc = safeDecryptRuc(encryption, targetTenant.businessConfig?.ruc);
  const tenantUsers: Array<{ id: string; parentId?: string | null }> =
    await prisma.user.findMany({
      where: { tenantId },
      select: { id: true, parentId: true },
    });

  const orgSeedUserIds = new Set<string>();
  for (const u of tenantUsers) {
    if (u.id) orgSeedUserIds.add(u.id);
    if (u.parentId) orgSeedUserIds.add(u.parentId);
  }

  const allTenants: any[] = await prisma.tenant.findMany({
    include: {
      businessConfig: true,
      users: { select: { id: true, parentId: true, esAdminGeneral: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  const matching = allTenants.filter((t) => {
    if (t.id === tenantId) return true;
    if (t.name === 'NEXORA_SAAS_PLATFORM') return false;
    const candidateRuc = safeDecryptRuc(encryption, t.businessConfig?.ruc);
    if (targetRuc && candidateRuc && candidateRuc === targetRuc) {
      return true;
    }
    const users = Array.isArray(t.users) ? t.users : [];
    return users.some(
      (u: any) =>
        (u.id && orgSeedUserIds.has(u.id)) ||
        (u.parentId && orgSeedUserIds.has(u.parentId)),
    );
  });

  if (matching.length === 0) {
    return { rootTenantId: tenantId, orgTenantIds: [tenantId] };
  }

  const orgTenantIds = Array.from(new Set(matching.map((t) => t.id)));
  const matrizCandidate =
    matching.find(
      (t) =>
        Array.isArray(t.users) &&
        t.users.some((u: any) => u.esAdminGeneral === true || u.parentId === null),
    ) || matching[0];

  return {
    rootTenantId: matrizCandidate?.id || tenantId,
    orgTenantIds,
  };
}

function normalizeCreditLevelConfigs(
  rows: any[],
  preferredTenantId: string | null,
): CreditLevelConfigRecord[] {
  const byNivel = new Map<NivelCredito, any>();
  const prioritized = [...rows].sort((a, b) => {
    const aPreferred = a?.tenantId && a.tenantId === preferredTenantId ? 0 : 1;
    const bPreferred = b?.tenantId && b.tenantId === preferredTenantId ? 0 : 1;
    return aPreferred - bPreferred;
  });

  for (const row of prioritized) {
    if (row?.nivel && !byNivel.has(row.nivel)) {
      byNivel.set(row.nivel, row);
    }
  }

  return NIVEL_ORDER.map((nivel) => {
    const existing = byNivel.get(nivel);
    const fallback = DEFAULT_CREDIT_LEVEL_CONFIGS.find((d) => d.nivel === nivel)!;
    if (!existing) {
      return { ...fallback, tenantId: preferredTenantId };
    }
    return {
      ...existing,
      nivel,
      comprasRequeridas: Number(existing.comprasRequeridas ?? fallback.comprasRequeridas),
      limiteDolares: Number(existing.limiteDolares ?? fallback.limiteDolares),
      plazoDias: Number(existing.plazoDias ?? fallback.plazoDias),
    };
  });
}

/**
 * Obtiene la escala completa de 5 niveles de crédito para la organización indicada.
 * Si la organización aún no tiene filas propias, lee las filas legacy (`tenantId: null`) o defaults limpios (`0`).
 */
export async function getCreditLevelConfigsForTenant(
  prisma: any,
  encryption?: EncryptionService | null,
  tenantId?: string | null,
): Promise<CreditLevelConfigRecord[]> {
  if (!prisma?.creditLevelConfig) {
    return DEFAULT_CREDIT_LEVEL_CONFIGS.map((d) => ({ ...d, tenantId: tenantId || null }));
  }

  const { rootTenantId, orgTenantIds } = await resolveOrganizationContext(
    prisma,
    encryption,
    tenantId,
  );

  if (typeof prisma.creditLevelConfig.findMany === 'function') {
    if (orgTenantIds.length > 0) {
      const orgRows = await prisma.creditLevelConfig.findMany({
        where: { tenantId: { in: orgTenantIds } },
      });
      if (Array.isArray(orgRows) && orgRows.length > 0) {
        return normalizeCreditLevelConfigs(orgRows, rootTenantId);
      }
    }

    const legacyRows = await prisma.creditLevelConfig.findMany({
      where: { tenantId: null },
    });
    if (Array.isArray(legacyRows) && legacyRows.length > 0) {
      return normalizeCreditLevelConfigs(legacyRows, null);
    }

    return DEFAULT_CREDIT_LEVEL_CONFIGS.map((d) => ({ ...d, tenantId: rootTenantId }));
  }

  if (typeof prisma.creditLevelConfig.findUnique === 'function') {
    const collected: any[] = [];
    for (const def of DEFAULT_CREDIT_LEVEL_CONFIGS) {
      const row = await prisma.creditLevelConfig.findUnique({
        where: { nivel: def.nivel },
      });
      collected.push(row || def);
    }
    return normalizeCreditLevelConfigs(collected, rootTenantId);
  }

  return DEFAULT_CREDIT_LEVEL_CONFIGS.map((d) => ({ ...d, tenantId: rootTenantId }));
}

/**
 * Obtiene la configuración de un nivel crediticio específico para la organización del tenant dado.
 */
export async function getCreditLevelConfigForNivel(
  prisma: any,
  encryption: EncryptionService | null | undefined,
  nivel: NivelCredito,
  tenantId?: string | null,
): Promise<CreditLevelConfigRecord | null> {
  if (!prisma?.creditLevelConfig) {
    return DEFAULT_CREDIT_LEVEL_CONFIGS.find((d) => d.nivel === nivel) || null;
  }

  if (
    typeof prisma.creditLevelConfig.findFirst === 'function' ||
    typeof prisma.creditLevelConfig.findMany === 'function'
  ) {
    const configs = await getCreditLevelConfigsForTenant(prisma, encryption, tenantId);
    return configs.find((c) => c.nivel === nivel) || null;
  }

  if (typeof prisma.creditLevelConfig.findUnique === 'function') {
    const found = await prisma.creditLevelConfig.findUnique({ where: { nivel } });
    return found
      ? {
          nivel: found.nivel,
          comprasRequeridas: Number(found.comprasRequeridas ?? 0),
          limiteDolares: Number(found.limiteDolares ?? 0),
          plazoDias: Number(found.plazoDias ?? 0),
        }
      : null;
  }

  return DEFAULT_CREDIT_LEVEL_CONFIGS.find((d) => d.nivel === nivel) || null;
}

/**
 * Obtiene la escala completa de niveles crediticios perteneciente al negocio/organización del cliente dado.
 */
export async function getCreditLevelConfigsForClient(
  prisma: any,
  encryption: EncryptionService | null | undefined,
  clientId: string,
): Promise<CreditLevelConfigRecord[]> {
  const clientRow =
    clientId && typeof prisma?.client?.findUnique === 'function'
      ? await prisma.client.findUnique({
          where: { id: clientId },
          select: { tenantId: true },
        })
      : null;
  return getCreditLevelConfigsForTenant(prisma, encryption, clientRow?.tenantId);
}

/**
 * Inicializa las 5 filas base (`SIN_CREDITO = 0`, etc.) para un negocio nuevo en creación, sin sobrescribir existentes.
 */
export async function seedDefaultCreditLevelsForTenant(
  txOrPrisma: any,
  tenantId: string | null,
): Promise<void> {
  if (!txOrPrisma?.creditLevelConfig) return;

  for (const level of DEFAULT_CREDIT_LEVEL_CONFIGS) {
    const existing = typeof txOrPrisma.creditLevelConfig.findFirst === 'function'
      ? await txOrPrisma.creditLevelConfig.findFirst({
          where: { tenantId, nivel: level.nivel },
        })
      : null;

    if (!existing && typeof txOrPrisma.creditLevelConfig.create === 'function') {
      await txOrPrisma.creditLevelConfig.create({
        data: {
          tenantId,
          nivel: level.nivel,
          comprasRequeridas: level.comprasRequeridas,
          limiteDolares: level.limiteDolares,
          plazoDias: level.plazoDias,
        },
      });
    }
  }
}
