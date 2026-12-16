import { ReportesService } from '../../../src/bounded-contexts/reportes/application/ReportesService';

describe('ReportesService — Pruebas Unitarias (RF-10)', () => {
  let service: ReportesService;
  let mockPrisma: any;
  let mockEncryption: any;
  let mockHttp: any;
  let mockConfig: any;

  const tenantId = 'tenant-cevallos-01';

  beforeEach(() => {
    mockPrisma = {
      order: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      inventoryLot: { findMany: jest.fn().mockResolvedValue([]) },
      orderLine: { findMany: jest.fn().mockResolvedValue([]) },
      tallaConfig: { findMany: jest.fn().mockResolvedValue([]) },
      client: { findMany: jest.fn().mockResolvedValue([]) },
      cobro: { findMany: jest.fn().mockResolvedValue([]) },
      cobroAbono: { findMany: jest.fn().mockResolvedValue([]) },
    };

    mockEncryption = {
      decrypt: jest.fn((val: string) => val.replace(/^enc-/, '')),
    };

    mockHttp = { get: jest.fn(), post: jest.fn() };
    mockConfig = { get: jest.fn().mockReturnValue('http://127.0.0.1:8001') };

    service = new ReportesService(
      mockPrisma,
      mockEncryption,
      mockHttp,
      mockConfig,
    );
  });

  it('debe consolidar rotación de modelos, ingresos y margen FIFO en obtenerReporteVentasModelosMargen', async () => {
    mockPrisma.order.findMany.mockResolvedValue([
      {
        id: 'ord-01',
        createdAt: new Date('2026-10-10T15:00:00Z'),
        lines: [
          { productId: 'prod-01', cantidad: 4, precioUnitario: 35 },
          { productId: 'prod-02', cantidad: 2, precioUnitario: 25 },
        ],
      },
    ]);

    mockPrisma.product.findMany.mockResolvedValue([
      {
        id: 'prod-01',
        modelId: 'mod-01',
        code: 'MOC-01',
        color: 'Negro',
        serieId: 'ser-cab',
        costPrice: 18,
        model: { name: 'Mocasín Clásico', baseCode: 'MOC', material: 'Cuero Vacuno' },
        serie: { nombre: 'Caballero' },
        stockByTalla: [{ quantity: 10 }],
      },
      {
        id: 'prod-02',
        modelId: 'mod-02',
        code: 'BOT-01',
        color: 'Café',
        serieId: 'ser-dam',
        costPrice: 14,
        model: { name: 'Botín Urbano', baseCode: 'BOT', material: 'Cuero Nobuck' },
        serie: { nombre: 'Dama' },
        stockByTalla: [{ quantity: 5 }],
      },
    ]);

    mockPrisma.inventoryLot.findMany.mockResolvedValue([
      { productId: 'prod-01', remainingQuantity: 6, unitCost: 20 },
      { productId: 'prod-02', remainingQuantity: 3, unitCost: 15 },
    ]);

    const res = await service.obtenerReporteVentasModelosMargen([tenantId], {
      fechaDesde: '2026-10-01',
      fechaHasta: '2026-10-31',
    });

    expect(mockPrisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId, estado: { not: 'CANCELADO' } }),
      }),
    );
    expect(res.metricas.totalPares).toBe(6);
    expect(res.metricas.totalIngresos).toBe(190);
    expect(res.metricas.totalCostoFifo).toBe(110);
    expect(res.metricas.gananciaTotal).toBe(80);
    expect(res.modelos[0].modelName).toBe('Mocasín Clásico');
  });

  it('debe filtrar modelos por categoría cuando se especifica en obtenerReporteVentasModelosMargen', async () => {
    mockPrisma.order.findMany.mockResolvedValue([
      {
        id: 'ord-02',
        createdAt: new Date('2026-10-12T15:00:00Z'),
        lines: [
          { productId: 'prod-01', cantidad: 3, precioUnitario: 30 },
          { productId: 'prod-02', cantidad: 2, precioUnitario: 25 },
        ],
      },
    ]);
    mockPrisma.product.findMany.mockResolvedValue([
      {
        id: 'prod-01',
        modelId: 'mod-01',
        code: 'MOC-01',
        color: 'Negro',
        serieId: 'ser-1',
        costPrice: 15,
        model: { name: 'Mocasín', baseCode: 'MOC', material: 'Cuero Vacuno' },
        serie: { nombre: 'Caballero' },
        stockByTalla: [{ quantity: 8 }],
      },
      {
        id: 'prod-02',
        modelId: 'mod-02',
        code: 'DEP-01',
        color: 'Blanco',
        serieId: 'ser-2',
        costPrice: 12,
        model: { name: 'Deportivo', baseCode: 'DEP', material: 'Sintético' },
        serie: { nombre: 'Niño' },
        stockByTalla: [{ quantity: 4 }],
      },
    ]);

    const res = await service.obtenerReporteVentasModelosMargen([tenantId], {
      fechaDesde: '2026-10-01',
      fechaHasta: '2026-10-31',
      categoria: 'Cuero Vacuno',
    });

    expect(res.metricas.totalPares).toBe(3);
    expect(res.modelos).toHaveLength(1);
    expect(res.modelos[0].categoria).toBe('Cuero Vacuno');
  });

  it('debe calcular valoración FIFO, stock total y alertas de estado en obtenerReporteInventarioFifo', async () => {
    mockPrisma.product.findMany.mockResolvedValue([
      {
        id: 'prod-fifo-1',
        modelId: 'mod-1',
        code: 'ZAP-01',
        color: 'Negro',
        salePrice: 32,
        costPrice: 18,
        supplierId: 'sup-1',
        model: { name: 'Zapato Escolar', baseCode: 'ZAP', supplierId: 'sup-1', supplier: { razonSocial: 'Taller Cevallos' } },
        serie: { nombre: 'Niños' },
        supplier: { razonSocial: 'Taller Cevallos' },
        stockByTalla: [{ tallaId: 't-34', quantity: 2, talla: { numero: 34 } }],
        inventoryLots: [
          { id: 'lot-1', entryDate: new Date('2026-09-01'), quantity: 5, remainingQuantity: 2, unitCost: 16, talla: { numero: 34 } },
        ],
      },
      {
        id: 'prod-fifo-2',
        modelId: 'mod-2',
        code: 'BOT-02',
        color: 'Café',
        salePrice: 40,
        costPrice: 22,
        supplierId: 'sup-1',
        model: { name: 'Botín Cuero', baseCode: 'BOT', supplierId: 'sup-1', supplier: { razonSocial: 'Taller Cevallos' } },
        serie: { nombre: 'Caballero' },
        supplier: { razonSocial: 'Taller Cevallos' },
        stockByTalla: [{ tallaId: 't-40', quantity: 0, talla: { numero: 40 } }],
        inventoryLots: [],
      },
    ]);
    mockPrisma.orderLine.findMany.mockResolvedValue([{ productId: 'prod-fifo-1', cantidad: 3 }]);

    const res = await service.obtenerReporteInventarioFifo([tenantId], {});

    expect(res.kpis.totalParesBodega).toBe(2);
    expect(res.kpis.valorTotalFifo).toBe(32);
    expect(res.kpis.valorTotalPvp).toBe(64);
    expect(res.kpis.modelosStockBajoCount).toBe(1);
    expect(res.kpis.modelosAgotadosCount).toBe(1);
  });

  it('debe consolidar pedidos entregados y entregas parciales en obtenerReporteEntregasPendientes', async () => {
    mockPrisma.order.findMany.mockResolvedValue([
      {
        id: 'ord-aaaa1111',
        clientId: 'cli-1',
        estado: 'ENTREGADO',
        tipoPago: 'CONTADO',
        tipoEntrega: 'MOST',
        montoTotal: 120,
        adelanto: 120,
        createdAt: new Date('2026-10-15T10:00:00Z'),
        lines: [{ id: 'l-1', productId: 'p-1', tallaId: 't-39', cantidad: 4, cantidadEntregada: 4, precioUnitario: 30 }],
      },
      {
        id: 'ord-bbbb2222',
        clientId: 'cli-1',
        estado: 'ENTREGADO_PARCIAL',
        tipoPago: 'CREDITO',
        tipoEntrega: 'MOST',
        montoTotal: 150,
        adelanto: 50,
        createdAt: new Date('2026-10-16T10:00:00Z'),
        lines: [{ id: 'l-2', productId: 'p-1', tallaId: 't-40', cantidad: 5, cantidadEntregada: 2, precioUnitario: 30 }],
      },
    ]);
    mockPrisma.client.findMany.mockResolvedValue([
      { id: 'cli-1', nombre: 'Luis', apellido: 'Paredes', telefono: '0991112233', cedula: 'enc-1801234567', ruc: null, nivelCredito: 'NIVEL_1' },
    ]);
    mockPrisma.product.findMany.mockResolvedValue([
      { id: 'p-1', color: 'Negro', imageUrl: null, model: { name: 'Oxford' }, serie: { nombre: 'Caballero' } },
    ]);
    mockPrisma.tallaConfig.findMany.mockResolvedValue([
      { id: 't-39', numero: 39 },
      { id: 't-40', numero: 40 },
    ]);

    const res = await service.obtenerReporteEntregasPendientes([tenantId], { estadoVista: 'ENTREGADOS' });

    expect(res.kpis.totalPedidosEntregados).toBe(1);
    expect(res.kpis.totalPedidosPendientes).toBe(1);
    expect(res.kpis.totalParesEntregados).toBe(6);
    expect(res.kpis.totalParesPendientes).toBe(3);
    expect(res.pedidos).toHaveLength(1);
    expect(res.pedidos[0].estadoEntrega).toBe('ENTREGADO_COMPLETO');
  });

  it('debe consolidar cartera pendiente por cobrar y recaudación en obtenerReporteCobranzas', async () => {
    mockPrisma.cobro.findMany.mockResolvedValue([
      {
        id: 'cob-1',
        clientId: 'cli-1',
        montoTotal: 200,
        saldoPendiente: 120,
        createdAt: new Date('2026-10-05T12:00:00Z'),
        saleNote: { numero: 101, total: 200, createdAt: new Date('2026-10-05T12:00:00Z') },
        abonos: [{ monto: 80, createdAt: new Date('2026-10-12T12:00:00Z') }],
      },
    ]);
    mockPrisma.client.findMany.mockResolvedValue([
      { id: 'cli-1', nombre: 'María', apellido: 'López', cedula: 'enc-1809988776', telefono: '0987654321', email: 'maria@mail.com', nivelCredito: 'NIVEL_2' },
    ]);
    mockPrisma.cobroAbono.findMany.mockResolvedValue([{ monto: 80 }]);

    const res = await service.obtenerReporteCobranzas([tenantId], {
      fechaDesde: '2026-10-01',
      fechaHasta: '2026-10-31',
    });

    expect(res.totalCartera).toBe(120);
    expect(res.totalClientes).toBe(1);
    expect(res.totalRecaudado).toBe(80);
    expect(res.clientes[0].cedula).toBe('1809988776');
    expect(res.clientes[0].notasPendientes).toBe(1);
  });

  it('debe mostrar en ultimoAbonoMonto el pago completo realizado aunque FIFO haya saldado una nota anterior', async () => {
    const fechaPago = new Date('2026-10-18T16:30:00Z');
    mockPrisma.cobro.findMany.mockResolvedValue([
      {
        id: 'cob-pendiente',
        clientId: 'cli-1',
        montoTotal: 150,
        saldoPendiente: 70,
        createdAt: new Date('2026-10-10T10:00:00Z'),
        saleNote: { numero: 102, total: 150, createdAt: new Date('2026-10-10T10:00:00Z') },
        abonos: [{ monto: 80, createdAt: fechaPago }],
      },
    ]);
    mockPrisma.client.findMany.mockResolvedValue([
      { id: 'cli-1', nombre: 'Carlos', apellido: 'Acosta', cedula: 'enc-1801112223', telefono: '0991112223', email: '', nivelCredito: 'NIVEL_2' },
    ]);
    mockPrisma.cobroAbono.findMany
      .mockResolvedValueOnce([{ monto: 120 }, { monto: 80 }])
      .mockResolvedValueOnce([
        {
          id: 'ab-1',
          monto: 120,
          notas: '[REC-123456] Abono unificado a cuenta',
          userId: 'usr-1',
          createdAt: fechaPago,
          cobro: { clientId: 'cli-1' },
        },
        {
          id: 'ab-2',
          monto: 80,
          notas: '[REC-123456] Abono unificado a cuenta',
          userId: 'usr-1',
          createdAt: fechaPago,
          cobro: { clientId: 'cli-1' },
        },
      ]);

    const res = await service.obtenerReporteCobranzas([tenantId], {
      fechaDesde: '2026-10-01',
      fechaHasta: '2026-10-31',
    });

    expect(res.clientes[0].totalDeuda).toBe(70);
    expect(res.clientes[0].ultimoAbonoMonto).toBe(200);
    expect(res.clientes[0].ultimoAbono).toBe(fechaPago.toISOString());
  });

  it('debe filtrar cobros por periodo HOY en obtenerReporteCobranzas y pedidos en obtenerReporteEntregasPendientes', async () => {
    mockPrisma.cobro.findMany.mockResolvedValue([]);
    await service.obtenerReporteCobranzas([tenantId], { periodo: 'HOY' });
    expect(mockPrisma.cobro.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          saldoPendiente: { gt: 0 },
          OR: expect.arrayContaining([
            expect.objectContaining({ createdAt: expect.objectContaining({ gte: expect.any(Date), lte: expect.any(Date) }) }),
            expect.objectContaining({ abonos: expect.objectContaining({ some: expect.objectContaining({ createdAt: expect.any(Object) }) }) }),
          ]),
        }),
      }),
    );

    mockPrisma.order.findMany.mockResolvedValue([]);
    await service.obtenerReporteEntregasPendientes([tenantId], {
      periodo: 'HOY',
      vendedorId: 'vend-1',
      canal: 'MANUAL',
    });
    expect(mockPrisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId,
          userId: 'vend-1',
          canal: 'MANUAL',
          createdAt: expect.objectContaining({ gte: expect.any(Date), lte: expect.any(Date) }),
        }),
      }),
    );
  });
});
