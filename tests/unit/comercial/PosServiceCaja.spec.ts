import { NotFoundException } from '@nestjs/common';
import { PosService } from '../../../src/bounded-contexts/comercial/application/PosService';

describe('PosService — Apertura, Arqueo y Cierre de Caja Diaria (RF-11)', () => {
  let posService: PosService;
  let mockPrisma: any;
  let mockEncryption: any;
  let mockFifoService: any;

  const tenantId = 'tenant-cevallos-01';
  const userId = 'user-vendedor-01';

  beforeEach(() => {
    mockPrisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ id: tenantId }),
        findFirst: jest.fn().mockResolvedValue({ id: tenantId }),
      },
      cierreCaja: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    };
    mockEncryption = { encrypt: jest.fn(), decrypt: jest.fn() };
    mockFifoService = {};

    posService = new PosService(mockPrisma, mockEncryption, mockFifoService);
  });

  it('debe abrir caja diaria inicializando montoInicial y montoEsperadoEfectivo del turno', async () => {
    mockPrisma.cierreCaja.findFirst.mockResolvedValue(null);
    mockPrisma.cierreCaja.create.mockResolvedValue({
      id: 'caja-001',
      tenantId,
      userId,
      estado: 'ABIERTA',
      montoInicial: 100,
      montoEsperadoEfectivo: 100,
      notas: 'Turno mañana',
    });

    const caja = await posService.abrirCaja(tenantId, userId, {
      montoInicial: 100,
      notas: 'Turno mañana',
    });

    expect(mockPrisma.cierreCaja.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        userId,
        montoInicial: 100,
        montoEsperadoEfectivo: 100,
        notas: 'Turno mañana',
      }),
    });
    expect(caja.estado).toBe('ABIERTA');
  });

  it('no debe duplicar apertura si ya existe una caja ABIERTA en el local', async () => {
    const cajaExistente = {
      id: 'caja-activa',
      tenantId,
      estado: 'ABIERTA',
      montoInicial: 80,
      montoEsperadoEfectivo: 195,
    };
    mockPrisma.cierreCaja.findFirst.mockResolvedValue(cajaExistente);

    const res = await posService.abrirCaja(tenantId, userId, { montoInicial: 50 });

    expect(mockPrisma.cierreCaja.create).not.toHaveBeenCalled();
    expect(res).toEqual(cajaExistente);
  });

  it('debe reportar el estado actual de la caja abierta o indicar cerrada cuando no existe turno', async () => {
    mockPrisma.cierreCaja.findFirst.mockResolvedValueOnce(null);
    const cerrada = await posService.obtenerEstadoCaja(tenantId);
    expect(cerrada).toEqual({ abierta: false, caja: null });

    mockPrisma.cierreCaja.findFirst.mockResolvedValueOnce({
      id: 'caja-002',
      estado: 'ABIERTA',
      montoInicial: '50.00',
      ventasEfectivo: '140.00',
      ventasTarjeta: '35.00',
      ventasTransferencia: '0.00',
      totalVentas: '175.00',
      montoEsperadoEfectivo: '190.00',
    });
    const abierta = await posService.obtenerEstadoCaja(tenantId);

    expect(abierta.abierta).toBe(true);
    expect(abierta.caja?.montoEsperadoEfectivo).toBe(190);
    expect(abierta.caja?.totalVentas).toBe(175);
  });

  it('debe cerrar caja con arqueo exacto (diferencia = 0) y registrar diferencia sin alterar ventas previas', async () => {
    mockPrisma.cierreCaja.findFirst.mockResolvedValue({
      id: 'caja-003',
      tenantId,
      estado: 'ABIERTA',
      montoInicial: 50,
      totalVentas: 200,
      montoEsperadoEfectivo: 250,
      notas: 'Apertura turno',
    });

    mockPrisma.cierreCaja.update.mockImplementation(async ({ data }: any) => ({
      id: 'caja-003',
      tenantId,
      montoInicial: 50,
      totalVentas: 200,
      ...data,
    }));

    const exacto = await posService.cerrarCajaArqueo(tenantId, userId, {
      montoRealEfectivo: 250,
      notas: 'Cuadre conforme',
    });
    expect(exacto.estado).toBe('CERRADA');
    expect(exacto.diferencia).toBe(0);
    expect(exacto.totalVentas).toBe(200);

    const faltante = await posService.cerrarCajaArqueo(tenantId, userId, {
      montoRealEfectivo: 242.5,
      notas: 'Faltante menor',
    });
    expect(faltante.diferencia).toBe(-7.5);
    expect(faltante.totalVentas).toBe(200);
  });

  it('debe lanzar NotFoundException al intentar cerrar caja cuando no existe turno abierto', async () => {
    mockPrisma.cierreCaja.findFirst.mockResolvedValue(null);

    await expect(
      posService.cerrarCajaArqueo(tenantId, userId, { montoRealEfectivo: 100 }),
    ).rejects.toThrow(NotFoundException);
  });
});
