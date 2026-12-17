import { Cliente } from '../../../src/bounded-contexts/clientes/domain/Cliente';
import { Money } from '../../../src/shared/domain/Money';
import { NivelCredito } from '../../../src/bounded-contexts/clientes/domain/value-objects/NivelCredito';
import { ScoreCredito } from '../../../src/bounded-contexts/clientes/domain/value-objects/ScoreCredito';
import { NivelCredito as PrismaNivelCredito } from '@prisma/client';
import {
  CreditoNoPermitidoException,
  LimiteCreditoInsuficienteException,
  PermisoInsuficienteException,
} from '../../../src/bounded-contexts/clientes/domain/exceptions/ClienteExceptions';

describe('Cliente scoring and credit limits tests', () => {
  const configs = [
    { nivel: PrismaNivelCredito.SIN_CREDITO, comprasRequeridas: 0, limiteDolares: 0 },
    { nivel: PrismaNivelCredito.NIVEL_1, comprasRequeridas: 10, limiteDolares: 300 },
    { nivel: PrismaNivelCredito.NIVEL_2, comprasRequeridas: 15, limiteDolares: 700 },
    { nivel: PrismaNivelCredito.NIVEL_3, comprasRequeridas: 25, limiteDolares: 1500 },
    { nivel: PrismaNivelCredito.NIVEL_4, comprasRequeridas: 40, limiteDolares: 3000 },
  ];

  let cliente: Cliente;

  beforeEach(() => {
    cliente = Cliente.crear(
      'client-1',
      'Juan',
      'Perez',
      '0999999999',
      'juan@gmail.com',
      null,
      null,
      'Calle Principal 123',
      'Notas del cliente',
    );
  });

  it('debe crearse correctamente con nivel SIN_CREDITO', () => {
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
    expect(cliente.limiteCredito.amount).toBe(0);
    expect(cliente.totalCompras).toBe(0);
  });

  it('debe impedir asignar crédito a un cliente con menos de 9 compras', () => {
    expect(() => cliente.comprometerCredito(Money.create(100))).toThrow(
      CreditoNoPermitidoException,
    );
  });

  it('debe mantener nivel SIN_CREDITO si completa menos de 10 compras', () => {
    for (let i = 0; i < 9; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.totalCompras).toBe(9);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);

    expect(() => cliente.comprometerCredito(Money.create(50))).toThrow(
      CreditoNoPermitidoException,
    );
  });

  it('debe subir a NIVEL_1 (límite $300) al registrar 10 compras sin atrasos', () => {
    for (let i = 0; i < 10; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.totalCompras).toBe(10);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);
    expect(cliente.limiteCredito.amount).toBe(300);

    const events = cliente.domainEvents;
    expect(events.some((e) => e.eventName === 'NivelCreditoSubio')).toBe(true);
  });

  it('debe subir a NIVEL_2 (límite $700) al registrar 15 compras sin atrasos', () => {
    for (let i = 0; i < 15; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.totalCompras).toBe(15);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_2);
    expect(cliente.limiteCredito.amount).toBe(700);
  });

  it('debe bajar de nivel en caso de atraso (ej: de NIVEL_3 a NIVEL_2)', () => {
    for (let i = 0; i < 25; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
    expect(cliente.limiteCredito.amount).toBe(1500);

    cliente.registrarAtraso(configs);

    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_2);
    expect(cliente.limiteCredito.amount).toBe(700);
    expect(cliente.atrasoConsecutivo).toBe(1);

    const events = cliente.domainEvents;
    expect(events.some((e) => e.eventName === 'NivelCreditoBajo')).toBe(true);
  });

  it('debe bajar de NIVEL_1 a SIN_CREDITO al registrar un atraso', () => {
    for (let i = 0; i < 10; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);

    cliente.registrarAtraso(configs);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
    expect(cliente.limiteCredito.amount).toBe(0);
  });

  it('no debe fallar ni bajar de SIN_CREDITO en caso de atraso', () => {
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);

    cliente.registrarAtraso(configs);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
    expect(cliente.limiteCredito.amount).toBe(0);
  });

  it('debe degradar a SIN_CREDITO si registra 2 atrasos consecutivos (de NIVEL_4 a SIN_CREDITO)', () => {
    for (let i = 0; i < 40; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_4);
    expect(cliente.limiteCredito.amount).toBe(3000);

    cliente.registrarAtraso(configs);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
    expect(cliente.atrasoConsecutivo).toBe(1);

    cliente.registrarAtraso(configs);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
    expect(cliente.limiteCredito.amount).toBe(0);

    const events = cliente.domainEvents;
    expect(events.some((e) => e.eventName === 'ClienteDegradadoAContado')).toBe(true);
  });

  it('debe permitir comprometer y liberar crédito según los límites del cliente', () => {
    for (let i = 0; i < 10; i++) {
      cliente.registrarCompraCompletada(Money.create(50), false, configs);
    }
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);

    cliente.comprometerCredito(Money.create(100));
    expect(cliente.creditoUtilizado.amount).toBe(100);

    cliente.comprometerCredito(Money.create(150));
    expect(cliente.creditoUtilizado.amount).toBe(250);

    expect(() => cliente.comprometerCredito(Money.create(100))).toThrow(
      LimiteCreditoInsuficienteException,
    );

    cliente.liberarCredito(Money.create(100));
    expect(cliente.creditoUtilizado.amount).toBe(150);

    cliente.comprometerCredito(Money.create(100));
    expect(cliente.creditoUtilizado.amount).toBe(250);
  });

  it('debe permitir ajustar nivel manualmente solo si el rol es ROL_ADMIN', () => {
    expect(() =>
      cliente.ajustarNivelManualmente(
        NivelCredito.create(PrismaNivelCredito.NIVEL_3),
        'admin-1',
        'ROL_VENDEDOR',
        configs,
      ),
    ).toThrow(PermisoInsuficienteException);

    cliente.ajustarNivelManualmente(
      NivelCredito.create(PrismaNivelCredito.NIVEL_3),
      'admin-1',
      'ROL_ADMIN',
      configs,
    );

    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
    expect(cliente.limiteCredito.amount).toBe(1500);
  });

  it('debe cumplir con un ciclo completo sin excepciones', () => {
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);

    for (let i = 0; i < 10; i++) {
      cliente.registrarCompraCompletada(Money.create(100), false, configs);
    }
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);

    cliente.registrarAtraso(configs);
    expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
  });

  describe('RF-08 / RF-09 — Umbrales progresivos 15/25/40/60 y Ecuación de scoring 0-100', () => {
    const configsTesis = [
      { nivel: PrismaNivelCredito.SIN_CREDITO, comprasRequeridas: 0, limiteDolares: 0 },
      { nivel: PrismaNivelCredito.NIVEL_1, comprasRequeridas: 15, limiteDolares: 300 },
      { nivel: PrismaNivelCredito.NIVEL_2, comprasRequeridas: 25, limiteDolares: 700 },
      { nivel: PrismaNivelCredito.NIVEL_3, comprasRequeridas: 40, limiteDolares: 1500 },
      { nivel: PrismaNivelCredito.NIVEL_4, comprasRequeridas: 60, limiteDolares: 3000 },
    ];

    it('debe mantener SIN_CREDITO con 14 compras y ascender a los 4 niveles exactos en 15, 25, 40 y 60 compras', () => {
      for (let i = 0; i < 14; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);

      cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);
      expect(cliente.limiteCredito.amount).toBe(300);

      for (let i = 15; i < 25; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_2);
      expect(cliente.limiteCredito.amount).toBe(700);

      for (let i = 25; i < 40; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
      expect(cliente.limiteCredito.amount).toBe(1500);

      for (let i = 40; i < 60; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_4);
      expect(cliente.limiteCredito.amount).toBe(3000);
    });

    it('debe degradar 1 nivel con Ac=1 y bajar a SIN_CREDITO con Ac=2 usando umbrales 15/25/40/60', () => {
      for (let i = 0; i < 60; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_4);

      cliente.registrarAtraso(configsTesis);
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
      expect(cliente.limiteCredito.amount).toBe(1500);

      cliente.registrarAtraso(configsTesis);
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.SIN_CREDITO);
      expect(cliente.limiteCredito.amount).toBe(0);
    });

    it('debe calcular la ecuación ponderada S = 0.50P + 0.30V + 0.20F en puntos de corte reales', () => {
      expect(ScoreCredito.calcularPuntajePonderado(0, 0, 0)).toBe(0);
      expect(ScoreCredito.calcularPuntajePonderado(14, 14, 0)).toBe(77);
      expect(ScoreCredito.calcularPuntajePonderado(15, 15, 0)).toBe(77.5);
      expect(ScoreCredito.calcularPuntajePonderado(25, 25, 0)).toBe(82.5);
      expect(ScoreCredito.calcularPuntajePonderado(40, 40, 0)).toBe(90);
      expect(ScoreCredito.calcularPuntajePonderado(60, 60, 0)).toBe(100);
      expect(ScoreCredito.calcularPuntajePonderado(60, 60, 1)).toBe(90);
    });

    it('debe actualizar el límite de un cliente VIP existente cuando la escala cambia de $3.000 a $5.000', () => {
      for (let i = 0; i < 60; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsTesis);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_4);
      expect(cliente.limiteCredito.amount).toBe(3000);

      const configsActualizadas = configsTesis.map((c) =>
        c.nivel === PrismaNivelCredito.NIVEL_4 ? { ...c, limiteDolares: 5000 } : c,
      );
      cliente.registrarCompraCompletada(Money.create(50), false, configsActualizadas);

      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_4);
      expect(cliente.limiteCredito.amount).toBe(5000);
    });

    it('debe respetar comprasRequeridas personalizadas aunque NIVEL_1 sea menor que el valor base de SIN_CREDITO (10)', () => {
      const configsPersonalizadas = [
        { nivel: PrismaNivelCredito.SIN_CREDITO, comprasRequeridas: 10, limiteDolares: 0 },
        { nivel: PrismaNivelCredito.NIVEL_1, comprasRequeridas: 3, limiteDolares: 300 },
        { nivel: PrismaNivelCredito.NIVEL_2, comprasRequeridas: 6, limiteDolares: 700 },
        { nivel: PrismaNivelCredito.NIVEL_3, comprasRequeridas: 10, limiteDolares: 1500 },
        { nivel: PrismaNivelCredito.NIVEL_4, comprasRequeridas: 20, limiteDolares: 3000 },
      ];

      for (let i = 0; i < 3; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsPersonalizadas);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_1);

      for (let i = 3; i < 10; i++) {
        cliente.registrarCompraCompletada(Money.create(50), false, configsPersonalizadas);
      }
      expect(cliente.nivelCredito.value).toBe(PrismaNivelCredito.NIVEL_3);
      expect(ScoreCredito.calcularPuntajePonderado(20, 20, 0, 20)).toBe(100);
    });
  });
});
