import { NivelCredito } from '@prisma/client';
import { ConfiguracionService } from '../../../src/configuracion/configuracion.service';
import {
  DEFAULT_CREDIT_LEVEL_CONFIGS,
  getCreditLevelConfigsForTenant,
  resolveOrganizationContext,
  seedDefaultCreditLevelsForTenant,
} from '../../../src/shared/utils/credit-level-config.helper';

describe('Aislamiento Multi-Tenant de Niveles de Crédito (Scoring)', () => {
  const buildMockDb = () => {
    const tenants = [
      {
        id: 'negocio-a-matriz',
        name: 'Calzados Negocio A',
        createdAt: new Date('2026-01-01'),
        businessConfig: { ruc: 'enc-1801112223001' },
        users: [{ id: 'admin-a', parentId: null, esAdminGeneral: true }],
      },
      {
        id: 'negocio-a-sucursal',
        name: 'Sucursal A1',
        createdAt: new Date('2026-02-01'),
        businessConfig: { ruc: 'enc-1801112223001' },
        users: [{ id: 'enc-a1', parentId: 'admin-a', esAdminGeneral: false }],
      },
      {
        id: 'negocio-b-matriz',
        name: 'Calzados Negocio B',
        createdAt: new Date('2026-03-01'),
        businessConfig: { ruc: 'enc-0000000000001' },
        users: [{ id: 'admin-b', parentId: null, esAdminGeneral: true }],
      },
    ];

    const store: Array<{
      id: string;
      tenantId: string | null;
      nivel: NivelCredito;
      comprasRequeridas: number;
      limiteDolares: number;
      plazoDias: number;
    }> = [];

    const mockPrisma: any = {
      tenant: {
        findUnique: jest.fn(async ({ where }: any) => tenants.find((t) => t.id === where.id) || null),
        findMany: jest.fn(async () => tenants),
      },
      user: {
        findMany: jest.fn(async ({ where }: any) => {
          const t = tenants.find((item) => item.id === where.tenantId);
          return t ? t.users : [];
        }),
      },
      creditLevelConfig: {
        findMany: jest.fn(async ({ where }: any) => {
          if (!where) return [...store];
          if (where.tenantId === null) {
            return store.filter((r) => r.tenantId === null);
          }
          if (where.tenantId?.in) {
            return store.filter((r) => r.tenantId !== null && where.tenantId.in.includes(r.tenantId));
          }
          return store.filter((r) => r.tenantId === where.tenantId);
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          return (
            store.find(
              (r) => r.tenantId === (where.tenantId ?? null) && r.nivel === where.nivel,
            ) || null
          );
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `cfg-${store.length + 1}`, ...data };
          store.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const idx = store.findIndex((r) => r.id === where.id);
          store[idx] = { ...store[idx], ...data };
          return store[idx];
        }),
      },
      client: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
      },
    };

    const mockEncryption: any = {
      encrypt: jest.fn((v: string) => `enc-${v}`),
      decrypt: jest.fn((v: string) => v.replace('enc-', '')),
    };

    return { mockPrisma, mockEncryption, store };
  };

  it('debe inicializar Negocio B nuevo con Sin Crédito en 0 y valores base limpios sin heredar de Negocio A', async () => {
    const { mockPrisma, mockEncryption } = buildMockDb();
    const service = new ConfiguracionService(mockPrisma, mockEncryption, {} as any);

    await seedDefaultCreditLevelsForTenant(mockPrisma, 'negocio-a-matriz');
    await seedDefaultCreditLevelsForTenant(mockPrisma, 'negocio-b-matriz');

    await service.updateNivelesCredito(
      [
        { nivel: NivelCredito.SIN_CREDITO, comprasRequeridas: 0, limiteDolares: 0, plazoDias: 0 },
        { nivel: NivelCredito.NIVEL_1, comprasRequeridas: 8, limiteDolares: 450, plazoDias: 20 },
        { nivel: NivelCredito.NIVEL_2, comprasRequeridas: 18, limiteDolares: 900, plazoDias: 35 },
        { nivel: NivelCredito.NIVEL_3, comprasRequeridas: 30, limiteDolares: 2000, plazoDias: 40 },
        { nivel: NivelCredito.NIVEL_4, comprasRequeridas: 45, limiteDolares: 5000, plazoDias: 60 },
      ],
      'negocio-a-matriz',
    );

    const nivelesA = await service.getNivelesCredito('negocio-a-matriz');
    const nivelesSucursalA = await service.getNivelesCredito('negocio-a-sucursal');
    const nivelesB = await service.getNivelesCredito('negocio-b-matriz');

    // Negocio A y su sucursal comparten la escala modificada de Negocio A
    expect(nivelesA.find((n) => n.nivel === NivelCredito.NIVEL_4)).toMatchObject({
      comprasRequeridas: 45,
      limiteDolares: 5000,
      plazoDias: 60,
    });
    expect(nivelesSucursalA.find((n) => n.nivel === NivelCredito.NIVEL_4)).toMatchObject({
      comprasRequeridas: 45,
      limiteDolares: 5000,
      plazoDias: 60,
    });

    // Negocio B mantiene Sin Crédito en 0 y todos los valores por defecto sin contaminarse de A
    expect(nivelesB.find((n) => n.nivel === NivelCredito.SIN_CREDITO)).toMatchObject({
      comprasRequeridas: 0,
      limiteDolares: 0,
      plazoDias: 0,
    });
    expect(nivelesB.find((n) => n.nivel === NivelCredito.NIVEL_4)).toMatchObject({
      comprasRequeridas: 60,
      limiteDolares: 3000,
      plazoDias: 45,
    });

    // updateMany y findMany de clientes de A solo afectaron a tenants de A, nunca a B
    expect(mockPrisma.client.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: { in: ['negocio-a-matriz', 'negocio-a-sucursal'] },
        }),
      }),
    );
  });

  it('resolveOrganizationContext nunca mezcla Negocio A con Negocio B aunque B tenga RUC placeholder', async () => {
    const { mockPrisma, mockEncryption } = buildMockDb();

    const ctxA = await resolveOrganizationContext(mockPrisma, mockEncryption, 'negocio-a-sucursal');
    const ctxB = await resolveOrganizationContext(mockPrisma, mockEncryption, 'negocio-b-matriz');

    expect(ctxA.rootTenantId).toBe('negocio-a-matriz');
    expect(ctxA.orgTenantIds).toEqual(['negocio-a-matriz', 'negocio-a-sucursal']);

    expect(ctxB.rootTenantId).toBe('negocio-b-matriz');
    expect(ctxB.orgTenantIds).toEqual(['negocio-b-matriz']);
  });

  it('DEFAULT_CREDIT_LEVEL_CONFIGS arranca con SIN_CREDITO en 0 compras', () => {
    const configs = getCreditLevelConfigsForTenant(null, null, 'nuevo-tenant');
    return expect(configs).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nivel: NivelCredito.SIN_CREDITO,
          comprasRequeridas: 0,
          limiteDolares: 0,
          plazoDias: 0,
        }),
      ]),
    );
  });

  it('DEFAULT_CREDIT_LEVEL_CONFIGS tiene exactamente los 5 niveles ordenados', () => {
    expect(DEFAULT_CREDIT_LEVEL_CONFIGS.map((c) => c.nivel)).toEqual([
      NivelCredito.SIN_CREDITO,
      NivelCredito.NIVEL_1,
      NivelCredito.NIVEL_2,
      NivelCredito.NIVEL_3,
      NivelCredito.NIVEL_4,
    ]);
  });

  it('getBusinessConfig aisla identidad, logo, firma y políticas entre Negocio A y Negocio B', async () => {
    const { mockPrisma, mockEncryption } = buildMockDb();
    const configsByTenant: Record<string, any> = {
      'negocio-a-matriz': {
        id: 'bc-a',
        tenantId: 'negocio-a-matriz',
        nombre: 'Calzados Negocio A',
        ruc: 'enc-1801112223001',
        logoUrl: 'https://cdn.test/logo-a.png',
        primaryColor: '#DC2626',
        firmaP12Path: '/uploads/firmas/negocio-a/firma.p12',
        politicaDescuentoVenta: 'SOLO_ADMIN',
        recargoParPos: 2.5,
      },
      'negocio-b-matriz': {
        id: 'bc-b',
        tenantId: 'negocio-b-matriz',
        nombre: 'Calzados Negocio B',
        ruc: 'enc-0000000000001',
        logoUrl: null,
        primaryColor: null,
        firmaP12Path: null,
        politicaDescuentoVenta: null,
        recargoParPos: null,
      },
    };
    mockPrisma.businessConfig = {
      findUnique: jest.fn(async ({ where }: any) => configsByTenant[where.tenantId] || null),
      findFirst: jest.fn(async () => configsByTenant['negocio-a-matriz']),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    };

    const service = new ConfiguracionService(mockPrisma, mockEncryption, {} as any);

    const cfgB: any = await service.getBusinessConfig('negocio-b-matriz');
    const cfgSucA: any = await service.getBusinessConfig('negocio-a-sucursal');

    // Negocio B NO hereda logo, color, firma, política ni recargo de Negocio A
    expect(cfgB.logoUrl).toBeNull();
    expect(cfgB.primaryColor).toBe('#0F172A');
    expect(cfgB.tieneP12).toBe(false);
    expect(cfgB.politicaDescuentoVenta).toBe('LIBRE');
    expect(cfgB.recargoParPos).toBe(0);

    // Sucursal de Negocio A SÍ hereda de su propia Matriz A
    expect(cfgSucA.logoUrl).toBe('https://cdn.test/logo-a.png');
    expect(cfgSucA.primaryColor).toBe('#DC2626');
    expect(cfgSucA.tieneP12).toBe(true);
    expect(cfgSucA.politicaDescuentoVenta).toBe('SOLO_ADMIN');
    expect(cfgSucA.recargoParPos).toBe(2.5);
  });

  it('upsertBusinessConfig no propaga notificaciones, régimen ni landing visual a Negocio B', async () => {
    const { mockPrisma, mockEncryption } = buildMockDb();
    mockPrisma.tenant.findFirst = jest.fn().mockResolvedValue(null);
    mockPrisma.tenant.update = jest.fn().mockResolvedValue({});
    mockPrisma.businessConfig = {
      findUnique: jest.fn().mockResolvedValue({ id: 'bc-a', tenantId: 'negocio-a-matriz', logoUrl: null }),
      update: jest.fn().mockResolvedValue({ id: 'bc-a', tenantId: 'negocio-a-matriz' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };

    const service = new ConfiguracionService(mockPrisma, mockEncryption, {} as any);

    await service.upsertBusinessConfig(
      {
        nombre: 'Calzados Negocio A',
        ruc: '1801112223001',
        direccion: 'Cevallos',
        autoEmailHabilitado: false,
        autoWhatsAppHabilitado: false,
        heroTitulo: 'Título Exclusivo de A',
      } as any,
      'negocio-a-matriz',
    );

    // Cualquier updateMany debe restringirse únicamente a tenants de la organización A, jamás incluir Negocio B
    for (const call of mockPrisma.businessConfig.updateMany.mock.calls) {
      const arg = call[0];
      expect(arg.where?.tenantId?.in).toBeDefined();
      expect(arg.where.tenantId.in).not.toContain('negocio-b-matriz');
    }
  });
});
