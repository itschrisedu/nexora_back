import { Pedido } from '../../../src/bounded-contexts/comercial/domain/Pedido';
import { LineaPedido } from '../../../src/bounded-contexts/comercial/domain/LineaPedido';
import { CanalEntrada, PrismaCanalEntrada } from '../../../src/bounded-contexts/comercial/domain/value-objects/CanalEntrada';
import { TipoPago, PrismaTipoPago } from '../../../src/bounded-contexts/comercial/domain/value-objects/TipoPago';
import { TipoVenta, PrismaTipoVenta } from '../../../src/bounded-contexts/comercial/domain/value-objects/TipoVenta';
import { Money } from '../../../src/shared/domain/Money';
import { PrismaEstadoPedido, TransicionEstadoInvalidaException, EstadoPedido } from '../../../src/bounded-contexts/comercial/domain/value-objects/EstadoPedido';

// ── Helpers de Pruebas ─────────────────────────

function crearLineaDePrueba(overrides?: {
  productId?: string;
  cantidad?: number;
  precioUnitario?: number;
}): LineaPedido {
  return LineaPedido.crear(
    crypto.randomUUID(),
    overrides?.productId ?? 'prod-001',
    'serie-001',
    'talla-38',
    overrides?.cantidad ?? 2,
    Money.create(overrides?.precioUnitario ?? 25.0),
    TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
  );
}

function crearPedidoPendiente(lineas?: LineaPedido[]): Pedido {
  const lines = lineas ?? [crearLineaDePrueba()];
  return Pedido.crear(
    crypto.randomUUID(),
    'client-001',
    CanalEntrada.create(PrismaCanalEntrada.WHATSAPP),
    TipoPago.create(PrismaTipoPago.CONTADO),
    lines,
    PrismaEstadoPedido.PENDIENTE,
    'user-admin-001',
  );
}

function crearPedidoEnEsperaStock(): Pedido {
  return Pedido.crear(
    crypto.randomUUID(),
    'client-001',
    CanalEntrada.create(PrismaCanalEntrada.MANUAL),
    TipoPago.create(PrismaTipoPago.CREDITO),
    [crearLineaDePrueba()],
    PrismaEstadoPedido.EN_ESPERA_STOCK,
    'user-admin-001',
  );
}

// ══════════════════════════════════════════════
// TESTS
// ══════════════════════════════════════════════

describe('Pedido — Aggregate Root', () => {
  // ── Creación ─────────────────────────────────

  describe('Creación', () => {
    it('debe crear un pedido PENDIENTE con líneas válidas', () => {
      const pedido = crearPedidoPendiente();

      expect(pedido.estado.value).toBe(PrismaEstadoPedido.PENDIENTE);
      expect(pedido.lineas.length).toBe(1);
      expect(pedido.montoTotal.amount).toBe(50); // 2 * $25
      expect(pedido.canal.value).toBe('WHATSAPP');
      expect(pedido.tipoPago.value).toBe('CONTADO');
    });

    it('debe crear un pedido EN_ESPERA_STOCK', () => {
      const pedido = crearPedidoEnEsperaStock();

      expect(pedido.estado.value).toBe(PrismaEstadoPedido.EN_ESPERA_STOCK);
    });

    it('debe calcular correctamente el monto total con múltiples líneas', () => {
      const lineas = [
        crearLineaDePrueba({ cantidad: 3, precioUnitario: 20 }),  // $60
        crearLineaDePrueba({ cantidad: 5, precioUnitario: 30 }),  // $150
      ];
      const pedido = crearPedidoPendiente(lineas);

      expect(pedido.montoTotal.amount).toBe(210);
    });

    it('debe lanzar error si no tiene líneas', () => {
      expect(() =>
        Pedido.crear(
          crypto.randomUUID(),
          'client-001',
          CanalEntrada.create('WHATSAPP'),
          TipoPago.create('CONTADO'),
          [],
          PrismaEstadoPedido.PENDIENTE,
          'user-admin-001',
        ),
      ).toThrow('El pedido debe tener al menos una línea');
    });
  });

  // ── Eventos de dominio ─────────────────────

  describe('Eventos de dominio en creación', () => {
    it('debe emitir PedidoEnEsperaStock si estado es EN_ESPERA_STOCK', () => {
      const pedido = crearPedidoEnEsperaStock();
      const events = pedido.domainEvents;

      expect(events.length).toBe(1);
      expect(events[0].eventName).toBe('PedidoEnEsperaStock');
    });

    it('debe emitir PedidoCreado si el estado es PENDIENTE', () => {
      const pedido = crearPedidoPendiente();
      const events = pedido.domainEvents;

      expect(events.length).toBe(1);
      expect(events[0].eventName).toBe('PedidoCreado');
    });
  });

  // ── Transiciones de Estado ──────────────────

  describe('Transiciones de estado', () => {
    it('PENDIENTE → EN_PREPARACION → EN_TRANSITO → ENTREGADO', () => {
      const pedido = crearPedidoPendiente();

      pedido.iniciarPreparacion();
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.EN_PREPARACION);

      pedido.marcarEnTransito();
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.EN_TRANSITO);

      pedido.confirmarEntrega();
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.ENTREGADO);
    });

    it('EN_ESPERA_STOCK → PENDIENTE (cuando entra stock)', () => {
      const pedido = crearPedidoEnEsperaStock();

      pedido.confirmar();
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.PENDIENTE);
    });

    it('PENDIENTE → CANCELADO', () => {
      const pedido = crearPedidoPendiente();

      pedido.cancelar('Cliente desistió');
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.CANCELADO);
      const events = pedido.domainEvents;
      expect(events[events.length - 1].eventName).toBe('PedidoCancelado');
    });

    it('EN_TRANSITO → MODIFICADO (transición permitida en Fase 4B)', () => {
      const pedido = crearPedidoPendiente();
      pedido.iniciarPreparacion();
      pedido.marcarEnTransito();

      const estado = pedido.estado;
      const nuevoEstado = estado.transicionarA(PrismaEstadoPedido.MODIFICADO);

      expect(nuevoEstado.value).toBe(PrismaEstadoPedido.MODIFICADO);
    });
  });

  // ── Transiciones Inválidas ─────────────────

  describe('Transiciones inválidas', () => {
    it('PENDIENTE → ENTREGADO debe lanzar error', () => {
      const pedido = crearPedidoPendiente();

      expect(() => pedido.confirmarEntrega()).toThrow(TransicionEstadoInvalidaException);
    });

    it('CANCELADO → PENDIENTE debe lanzar error', () => {
      const pedido = crearPedidoPendiente();
      pedido.cancelar('motivo');

      expect(() => pedido.confirmar()).toThrow(TransicionEstadoInvalidaException);
    });

    it('ENTREGADO → CANCELADO debe lanzar error', () => {
      const pedido = crearPedidoPendiente();
      pedido.iniciarPreparacion();
      pedido.marcarEnTransito();
      pedido.confirmarEntrega();

      expect(() => pedido.cancelar('intento tardío')).toThrow(TransicionEstadoInvalidaException);
    });

    it('EN_ESPERA_STOCK → EN_PREPARACION debe lanzar error (no puede saltarse PENDIENTE)', () => {
      const pedido = crearPedidoEnEsperaStock();

      expect(() => pedido.iniciarPreparacion()).toThrow(TransicionEstadoInvalidaException);
    });
  });

  // ── LineaPedido ─────────────────────────────

  describe('LineaPedido', () => {
    it('debe calcular subtotal correctamente', () => {
      const linea = crearLineaDePrueba({ cantidad: 4, precioUnitario: 15 });

      expect(linea.subtotal.amount).toBe(60);
      expect(linea.cantidad).toBe(4);
      expect(linea.precioUnitario.amount).toBe(15);
    });

    it('debe lanzar error si cantidad es menor o igual a cero', () => {
      expect(() =>
        LineaPedido.crear(
          'line-1',
          'prod-1',
          'serie-1',
          'talla-38',
          0,
          Money.create(10),
          TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
        ),
      ).toThrow('La cantidad de la línea de pedido debe ser mayor que cero');
    });
  });

  // ── Reconstrucción ──────────────────────────

  describe('Reconstrucción (desde BD)', () => {
    it('debe reconstruir un pedido existente sin emitir eventos', () => {
      const linea = LineaPedido.reconstruir('linea-reconst-1', {
        productId: 'prod-001',
        serieId: 'serie-001',
        tallaId: 'talla-38',
        cantidad: 2,
        precioUnitario: Money.create(25),
        tipoVenta: TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      });

      const pedido = Pedido.reconstruir(
        'pedido-reconst-1',
        'client-001',
        EstadoPedido.create(PrismaEstadoPedido.EN_PREPARACION),
        CanalEntrada.create(PrismaCanalEntrada.MANUAL),
        TipoPago.create(PrismaTipoPago.CREDITO),
        [linea],
        Money.create(50),
        'user-admin-001',
        new Date('2026-01-15'),
      );

      expect(pedido.id).toBe('pedido-reconst-1');
      expect(pedido.estado.value).toBe(PrismaEstadoPedido.EN_PREPARACION);
      expect(pedido.domainEvents.length).toBe(0);
    });
  });

  // ── clearDomainEvents ──────────────────────

  describe('clearDomainEvents', () => {
    it('debe limpiar los eventos y devolverlos', () => {
      const pedido = crearPedidoPendiente();

      expect(pedido.domainEvents.length).toBe(1);

      const cleared = pedido.clearDomainEvents();

      expect(cleared.length).toBe(1);
      expect(pedido.domainEvents.length).toBe(0);
    });
  });

  // ── Fase 4B: Modificación en Tránsito y Entrega ──

  describe('Fase 4B — Modificaciones en Tránsito y Confirmación de Entrega', () => {
    it('debe permitir modificación parcial en tránsito, recalculando el total y transicionando a MODIFICADO', () => {
      const linea1 = LineaPedido.crear(
        'line-1',
        'prod-001',
        'serie-001',
        'talla-38',
        2,
        Money.create(25),
        TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      );
      const linea2 = LineaPedido.crear(
        'line-2',
        'prod-002',
        'serie-001',
        'talla-39',
        3,
        Money.create(10),
        TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      );

      const pedido = crearPedidoPendiente([linea1, linea2]);
      pedido.iniciarPreparacion();
      pedido.marcarEnTransito();

      pedido.registrarModificacionEnTransito([
        {
          productId: 'prod-002',
          tallaId: 'talla-39',
          cantidad: 3,
        },
      ]);

      expect(pedido.estado.value).toBe(PrismaEstadoPedido.MODIFICADO);
      expect(pedido.montoTotal.amount).toBe(50);
      expect(pedido.lineas.length).toBe(1);
      expect(pedido.lineas[0].id).toBe('line-1');

      const events = pedido.domainEvents;
      const modEvent = events.find((e) => e.eventName === 'PedidoModificado');
      expect(modEvent).toBeDefined();
    });

    it('debe transicionar a CANCELADO si el cliente rechaza todas las líneas en tránsito', () => {
      const linea1 = LineaPedido.crear(
        'line-1',
        'prod-001',
        'serie-001',
        'talla-38',
        2,
        Money.create(25),
        TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      );

      const pedido = crearPedidoPendiente([linea1]);
      pedido.iniciarPreparacion();
      pedido.marcarEnTransito();

      pedido.registrarModificacionEnTransito([
        {
          productId: 'prod-001',
          tallaId: 'talla-38',
          cantidad: 2,
        },
      ]);

      expect(pedido.estado.value).toBe(PrismaEstadoPedido.CANCELADO);
      const events = pedido.domainEvents;
      const cancelEvent = events.find((e) => e.eventName === 'PedidoCancelado');
      expect(cancelEvent).toBeDefined();
    });

    it('debe permitir confirmar la entrega de un pedido MODIFICADO', () => {
      const linea1 = LineaPedido.crear(
        'line-1',
        'prod-001',
        'serie-001',
        'talla-38',
        2,
        Money.create(25),
        TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      );
      const linea2 = LineaPedido.crear(
        'line-2',
        'prod-002',
        'serie-001',
        'talla-39',
        1,
        Money.create(10),
        TipoVenta.create(PrismaTipoVenta.SERIE_COMPLETA),
      );

      const pedido = crearPedidoPendiente([linea1, linea2]);
      pedido.iniciarPreparacion();
      pedido.marcarEnTransito();

      pedido.registrarModificacionEnTransito([
        {
          productId: 'prod-002',
          tallaId: 'talla-39',
          cantidad: 1,
        },
      ]);

      pedido.confirmarEntrega();

      expect(pedido.estado.value).toBe(PrismaEstadoPedido.ENTREGADO);
      const events = pedido.domainEvents;
      const entregaEvent = events.find((e) => e.eventName === 'PedidoEntregado');
      expect(entregaEvent).toBeDefined();
    });
  });

  describe('RF-05 — Entregas parciales y cierre del ciclo de pedido', () => {
    it('debe permitir transición válida de EN_PREPARACION a ENTREGADO_PARCIAL y completar luego a ENTREGADO', () => {
      const estadoInicial = EstadoPedido.create(PrismaEstadoPedido.EN_PREPARACION);
      const estadoParcial = estadoInicial.transicionarA(PrismaEstadoPedido.ENTREGADO_PARCIAL);
      expect(estadoParcial.value).toBe(PrismaEstadoPedido.ENTREGADO_PARCIAL);

      const estadoFinal = estadoParcial.transicionarA(PrismaEstadoPedido.ENTREGADO);
      expect(estadoFinal.value).toBe(PrismaEstadoPedido.ENTREGADO);
    });

    it('debe permitir cancelar un pedido desde ENTREGADO_PARCIAL y bloquear retornos posteriores', () => {
      const estadoParcial = EstadoPedido.create(PrismaEstadoPedido.ENTREGADO_PARCIAL);
      const estadoCancelado = estadoParcial.transicionarA(PrismaEstadoPedido.CANCELADO);

      expect(estadoCancelado.value).toBe(PrismaEstadoPedido.CANCELADO);
      expect(() => estadoCancelado.transicionarA(PrismaEstadoPedido.ENTREGADO)).toThrow(
        TransicionEstadoInvalidaException,
      );
    });
  });
});
