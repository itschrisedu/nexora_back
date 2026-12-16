import { Cobro, CobroYaSaldadoException, AbonoPorEncimaSaldoException } from '../../../src/bounded-contexts/financiero/domain/Cobro';
import { PedidoEntregadoFinancieroListener } from '../../../src/bounded-contexts/financiero/infrastructure/listeners/pedido-entregado-financiero.listener';
import { FinancieroQueryService } from '../../../src/bounded-contexts/financiero/application/queries/FinancieroQueryService';
import { Money } from '../../../src/shared/domain/Money';
import { CobroEstado, TipoCobro } from '@prisma/client';

describe('Cobro Aggregate Root', () => {
  const cobroId = 'cob-123';
  const saleNoteId = 'sn-123';
  const clientId = 'cli-123';
  const total = Money.create(100);

  describe('crearContado', () => {
    it('debe crear un cobro al contado saldado inmediatamente', () => {
      const cobro = Cobro.crearContado(cobroId, saleNoteId, clientId, total);

      expect(cobro.id).toBe(cobroId);
      expect(cobro.saleNoteId).toBe(saleNoteId);
      expect(cobro.clientId).toBe(clientId);
      expect(cobro.tipo).toBe(TipoCobro.CONTADO);
      expect(cobro.montoTotal.amount).toBe(100);
      expect(cobro.saldoPendiente.amount).toBe(0);
      expect(cobro.estado).toBe(CobroEstado.SALDADO);
      expect(cobro.fechaVencimiento).toBeNull();
      
      const events = cobro.domainEvents;
      expect(events.some(e => e.eventName === 'CobroCreado')).toBe(true);
      expect(events.some(e => e.eventName === 'DeudaSaldada')).toBe(true);
    });
  });

  describe('crearCredito', () => {
    it('debe crear un cobro a crédito pendiente de pago', () => {
      const fechaVencimiento = new Date();
      fechaVencimiento.setDate(fechaVencimiento.getDate() + 30);
      
      const cobro = Cobro.crearCredito(cobroId, saleNoteId, clientId, total, fechaVencimiento);

      expect(cobro.tipo).toBe(TipoCobro.CREDITO);
      expect(cobro.saldoPendiente.amount).toBe(100);
      expect(cobro.estado).toBe(CobroEstado.PENDIENTE);
      expect(cobro.fechaVencimiento).toEqual(fechaVencimiento);
    });
  });

  describe('registrarAbono', () => {
    it('debe registrar un abono parcial y cambiar estado a PARCIALMENTE_PAGADO', () => {
      const fechaVencimiento = new Date();
      const cobro = Cobro.crearCredito(cobroId, saleNoteId, clientId, total, fechaVencimiento);

      cobro.registrarAbono('abono-1', Money.create(40), 'EFECTIVO', 'user-1', 'Primer pago');

      expect(cobro.saldoPendiente.amount).toBe(60);
      expect(cobro.estado).toBe(CobroEstado.PARCIALMENTE_PAGADO);
      expect(cobro.abonos).toHaveLength(1);
      expect(cobro.abonos[0].monto.amount).toBe(40);
      expect(cobro.abonos[0].metodo).toBe('EFECTIVO');
    });

    it('debe saldar el cobro cuando los abonos cubran la totalidad de la deuda', () => {
      const fechaVencimiento = new Date();
      const cobro = Cobro.crearCredito(cobroId, saleNoteId, clientId, total, fechaVencimiento);

      cobro.registrarAbono('abono-1', Money.create(40), 'EFECTIVO', 'user-1');
      cobro.registrarAbono('abono-2', Money.create(60), 'TRANSFERENCIA', 'user-1');

      expect(cobro.saldoPendiente.amount).toBe(0);
      expect(cobro.estado).toBe(CobroEstado.SALDADO);
      expect(cobro.domainEvents.some(e => e.eventName === 'DeudaSaldada')).toBe(true);
    });

    it('debe lanzar error si el abono supera el saldo pendiente', () => {
      const fechaVencimiento = new Date();
      const cobro = Cobro.crearCredito(cobroId, saleNoteId, clientId, total, fechaVencimiento);

      expect(() => {
        cobro.registrarAbono('abono-1', Money.create(110), 'EFECTIVO', 'user-1');
      }).toThrow(AbonoPorEncimaSaldoException);
    });

    it('debe lanzar error al intentar abonar a un cobro ya saldado', () => {
      const cobro = Cobro.crearContado(cobroId, saleNoteId, clientId, total);

      expect(() => {
        cobro.registrarAbono('abono-1', Money.create(10), 'EFECTIVO', 'user-1');
      }).toThrow(CobroYaSaldadoException);
    });
  });

  describe('Plazo configurable por nivel crediticio', () => {
    it('PedidoEntregadoFinancieroListener usa plazoDias de creditLevelConfig (ej. 45 días para NIVEL_4)', async () => {
      let cobroGuardado: any = null;
      const mockPrisma: any = {
        saleNote: {
          findFirst: jest.fn().mockResolvedValue({ numero: 10 }),
          create: jest.fn().mockResolvedValue({}),
        },
        client: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cli-vip',
            nombre: 'Ana',
            apellido: 'Pérez',
            nivelCredito: 'NIVEL_4',
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ped-1',
            tenantId: 'ten-1',
            tipoPago: 'CREDITO',
            adelanto: 0,
            notas: '',
            userId: 'usr-1',
          }),
        },
        product: {
          findUnique: jest.fn().mockResolvedValue({
            model: { name: 'Zapato' },
            serie: { nombre: 'ADULTO' },
            color: 'Negro',
            code: 'Z-01',
            imageUrl: null,
          }),
        },
        tallaConfig: { findUnique: jest.fn().mockResolvedValue({ numero: 40 }) },
        businessConfig: { findFirst: jest.fn().mockResolvedValue({ nombre: 'Local', ruc: '1800000000001' }) },
        tenant: { findUnique: jest.fn().mockResolvedValue({ id: 'ten-1', name: 'Local' }) },
        cobro: {
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn().mockResolvedValue({}),
        },
        creditLevelConfig: {
          findUnique: jest.fn().mockResolvedValue({ nivel: 'NIVEL_4', plazoDias: 45 }),
        },
      };

      const mockCobroRepo: any = {
        save: jest.fn(async (c: Cobro) => {
          cobroGuardado = c;
        }),
      };
      const mockPdf: any = { generarNotaVenta: jest.fn().mockResolvedValue('/tmp/nota.pdf') };
      const mockEventBus: any = { publish: jest.fn(), publishAll: jest.fn() };

      const listener = new PedidoEntregadoFinancieroListener(
        mockPrisma,
        mockCobroRepo,
        mockPdf,
        mockEventBus,
      );

      const antes = Date.now();
      await listener.handle({
        pedidoId: 'ped-1',
        clientId: 'cli-vip',
        montoFinal: 500,
        lineasEntregadas: [{ productId: 'p-1', tallaId: 't-1', cantidad: 10, precioUnitario: 50 }],
        tipoPago: 'CREDITO',
        canal: 'TIENDA',
      });

      expect(mockPrisma.creditLevelConfig.findUnique).toHaveBeenCalledWith({
        where: { nivel: 'NIVEL_4' },
      });
      expect(cobroGuardado).not.toBeNull();
      const diffDias = Math.round(
        (cobroGuardado.fechaVencimiento.getTime() - antes) / (1000 * 60 * 60 * 24),
      );
      expect(diffDias).toBe(45);
    });

    it('FinancieroQueryService.cambiarTipoCobro usa plazoDias de creditLevelConfig cuando no se envía diasPlazo', async () => {
      const mockPrisma: any = {
        cobro: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cob-1',
            clientId: 'cli-n1',
            montoTotal: 200,
            abonos: [],
          }),
          update: jest.fn().mockResolvedValue({}),
          findMany: jest.fn().mockResolvedValue([{ saldoPendiente: 200 }]),
        },
        cobroAbono: { deleteMany: jest.fn().mockResolvedValue({}) },
        client: {
          findUnique: jest.fn().mockResolvedValue({ nivelCredito: 'NIVEL_1' }),
          update: jest.fn().mockResolvedValue({}),
        },
        creditLevelConfig: {
          findUnique: jest.fn().mockResolvedValue({ nivel: 'NIVEL_1', plazoDias: 15 }),
        },
      };

      const service = new FinancieroQueryService(mockPrisma, {} as any);
      const antes = Date.now();
      const res: any = await service.cambiarTipoCobro(
        'cob-1',
        { nuevoTipo: 'CREDITO' },
        'ten-1',
        'usr-1',
      );

      const diffDias = Math.round(
        (new Date(res.fechaVencimiento).getTime() - antes) / (1000 * 60 * 60 * 24),
      );
      expect(diffDias).toBe(15);
    });
  });
});
