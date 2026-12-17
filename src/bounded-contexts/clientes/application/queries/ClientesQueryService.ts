import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { EncryptionService } from '../../../../shared/infrastructure/encryption/encryption.service';
import { NivelCredito as PrismaNivelCredito } from '@prisma/client';
import { ScoreCredito } from '../../domain/value-objects/ScoreCredito';
import { getCreditLevelConfigForNivel } from '../../../../shared/utils/credit-level-config.helper';

@Injectable()
export class ClientesQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
  ) {}

  private async obtenerMetaComprasVip(tenantId?: string | null): Promise<number> {
    if (!this.prisma.creditLevelConfig) return 60;
    try {
      const conf = await getCreditLevelConfigForNivel(
        this.prisma,
        this.encryptionService,
        PrismaNivelCredito.NIVEL_4,
        tenantId,
      );
      const val = Number((conf as any)?.comprasRequeridas ?? 0);
      return val > 0 ? val : 60;
    } catch {
      return 60;
    }
  }

  async obtenerCliente(id: string) {
    const client = await this.prisma.client.findUnique({
      where: { id },
      include: { tenant: { select: { id: true, name: true } } },
    });

    if (!client) {
      throw new NotFoundException(`Cliente con ID "${id}" no encontrado`);
    }

    const metaComprasVip = await this.obtenerMetaComprasVip(client.tenantId);
    return this.formatCliente(client, metaComprasVip);
  }

  private async getOrganizationTenantIds(tenantId: string): Promise<string[]> {
    if (!tenantId) return [];
    const mainTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { businessConfig: true },
    });
    let plainRucMatriz = '';
    if (mainTenant?.businessConfig?.ruc) {
      try {
        plainRucMatriz = this.encryptionService.decrypt(mainTenant.businessConfig.ruc);
      } catch {}
    }

    const allTenants = await this.prisma.tenant.findMany({
      where: { active: true },
      include: {
        businessConfig: true,
        users: { select: { id: true, parentId: true } },
      },
    });

    const mainAdmin = await this.prisma.user.findFirst({
      where: { tenantId, rol: { in: ['ROL_ADMIN', 'ROL_SUPER_ADMIN'] as any } },
    });

    const userInBranch = await this.prisma.user.findFirst({
      where: { tenantId },
      include: { parent: true },
    });

    const matching = allTenants.filter((s) => {
      if (s.id === tenantId) return true;
      if (plainRucMatriz && s.businessConfig?.ruc) {
        try {
          if (this.encryptionService.decrypt(s.businessConfig.ruc) === plainRucMatriz) return true;
        } catch {}
      }
      if (mainAdmin && s.users.some((u) => u.parentId === mainAdmin.id || u.id === mainAdmin.id)) {
        return true;
      }
      if (userInBranch?.parentId && (s.users.some((u) => u.id === userInBranch.parentId || u.parentId === userInBranch.parentId))) {
        return true;
      }
      return false;
    });

    return matching.map((s) => s.id);
  }

  async buscarClientes(
    filtros: { q?: string; busqueda?: string; nivelCredito?: PrismaNivelCredito; activo?: boolean },
    tenantId?: string | null,
  ) {
    const searchTerm = (filtros.q || filtros.busqueda || '').trim();
    const where: any = {};

    if (tenantId) {
      const targetTenantIds = await this.getOrganizationTenantIds(tenantId);
      where.tenantId = targetTenantIds.length > 0 ? { in: targetTenantIds } : tenantId;
    }

    if (filtros.nivelCredito) {
      where.nivelCredito = filtros.nivelCredito;
    }

    if (filtros.activo !== undefined) {
      where.activo = filtros.activo;
    }

    const [clients, metaComprasVip] = await Promise.all([
      this.prisma.client.findMany({
        where,
        include: { tenant: { select: { id: true, name: true } } },
        orderBy: [{ apellido: 'asc' }, { nombre: 'asc' }],
      }),
      this.obtenerMetaComprasVip(tenantId),
    ]);

    const formatted = clients.map((c) => this.formatCliente(c, metaComprasVip));

    if (!searchTerm) {
      return formatted;
    }

    const normalizeStr = (str?: string | null) =>
      (str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const termNorm = normalizeStr(searchTerm);
    const termCleanDigits = searchTerm.replace(/\D/g, '');

    return formatted.filter((c) => {
      const nombreCompleto = normalizeStr(`${c.nombre || ''} ${c.apellido || ''}`);
      const cedula = (c.cedula || '').toLowerCase();
      const ruc = (c.ruc || '').toLowerCase();
      const telefono = (c.telefono || '').toLowerCase();
      const email = normalizeStr(c.email);
      const direccion = normalizeStr(c.direccion);

      return (
        nombreCompleto.includes(termNorm) ||
        (cedula && (cedula.includes(termNorm) || (termCleanDigits.length >= 3 && cedula.includes(termCleanDigits)))) ||
        (ruc && (ruc.includes(termNorm) || (termCleanDigits.length >= 3 && ruc.includes(termCleanDigits)))) ||
        (telefono && (telefono.includes(termNorm) || (termCleanDigits.length >= 3 && telefono.includes(termCleanDigits)))) ||
        email.includes(termNorm) ||
        direccion.includes(termNorm)
      );
    });
  }

  async obtenerHistorialCambiosNivel(clienteId: string) {
    const history = await this.prisma.creditScoreHistory.findMany({
      where: { clientId: clienteId },
      orderBy: { createdAt: 'desc' },
    });

    return history;
  }

  async validarCapacidadCrediticia(clienteId: string, montoSolicitado: number) {
    const client = await this.prisma.client.findUnique({
      where: { id: clienteId },
    });

    if (!client) {
      throw new NotFoundException(`Cliente con ID "${clienteId}" no encontrado`);
    }

    // 1. Calcular deuda real a partir de cobros pendientes (fuente única de verdad)
    const cobrosPendientes = await this.prisma.cobro.findMany({
      where: {
        clientId: clienteId,
        estado: { in: ['PENDIENTE', 'PARCIALMENTE_PAGADO'] },
      },
      select: { saldoPendiente: true },
    });
    const deudaFacturada = cobrosPendientes.reduce((sum, c) => sum + Number(c.saldoPendiente), 0);
    const saldoAFavor = Number(client.saldoAFavor || 0);
    const creditoUtilizado = Math.max(0, deudaFacturada - saldoAFavor);

    // Auto-sincronizar creditoUtilizado en la base de datos si existía desbalance previo
    if (Math.abs(creditoUtilizado - Number(client.creditoUtilizado)) > 0.01) {
      await this.prisma.client.update({
        where: { id: clienteId },
        data: { creditoUtilizado },
      });
    }

    const limiteTotal = Number(client.limiteCredito);
    const limiteDisponible = Math.max(0, limiteTotal - creditoUtilizado);

    // Obtener configuración del nivel del cliente para su negocio
    const configNivel = await getCreditLevelConfigForNivel(
      this.prisma,
      this.encryptionService,
      client.nivelCredito,
      client.tenantId,
    );

    const plazoDias = configNivel ? configNivel.plazoDias : 0;

    // Lógica de rechazos
    if (client.nivelCredito === PrismaNivelCredito.SIN_CREDITO || limiteTotal <= 0) {
      return {
        aprobado: false,
        nivelActual: client.nivelCredito,
        limiteTotal,
        creditoUtilizado,
        limiteDisponible: 0,
        plazoDias,
        razon: 'El cliente no tiene cupo de crédito asignado (Cupo actual: $0.00). Requiere compras de contado o asignación de límite de crédito por el Administrador.',
      };
    }

    if (creditoUtilizado + montoSolicitado > limiteTotal) {
      const exceso = (creditoUtilizado + montoSolicitado) - limiteTotal;
      return {
        aprobado: false,
        nivelActual: client.nivelCredito,
        limiteTotal,
        creditoUtilizado,
        limiteDisponible,
        plazoDias,
        razon: `El cliente supera su cupo de crédito máximo ($${creditoUtilizado.toFixed(2)} de saldo actual + $${montoSolicitado.toFixed(2)} de este pedido supera el límite de $${limiteTotal.toFixed(2)} por $${exceso.toFixed(2)}). Cupo disponible restante: $${limiteDisponible.toFixed(2)}.`,
      };
    }

    return {
      aprobado: true,
      nivelActual: client.nivelCredito,
      limiteTotal,
      creditoUtilizado,
      limiteDisponible,
      plazoDias,
    };
  }

  // ── Mapeador interno para descifrado ─────────

  private formatCliente(record: any, metaComprasVip = 60) {
    let rucDescifrado: string | null = null;
    let cedulaDescifrada: string | null = null;

    try {
      if (record.ruc) {
        rucDescifrado = this.encryptionService.decrypt(record.ruc);
      }
    } catch (e) {
      rucDescifrado = record.ruc;
    }

    try {
      if (record.cedula) {
        cedulaDescifrada = this.encryptionService.decrypt(record.cedula);
      }
    } catch (e) {
      cedulaDescifrada = record.cedula;
    }

    const totalCompras = Math.max(0, Number(record.totalCompras ?? 0));
    const comprasSinAtraso = Math.max(0, Number(record.comprasSinAtraso ?? 0));
    const atrasoConsecutivo = Math.max(0, Number(record.atrasoConsecutivo ?? 0));
    const comprasPuntuales =
      atrasoConsecutivo > 0
        ? Math.max(0, totalCompras - atrasoConsecutivo)
        : comprasSinAtraso >= totalCompras
          ? totalCompras
          : Math.max(comprasSinAtraso, totalCompras - 1);
    const score = ScoreCredito.calcularPuntajePonderado(
      comprasPuntuales,
      totalCompras,
      atrasoConsecutivo,
      metaComprasVip,
    );

    return {
      id: record.id,
      nombre: record.nombre,
      apellido: record.apellido,
      telefono: record.telefono,
      email: record.email,
      ruc: rucDescifrado,
      cedula: cedulaDescifrada,
      direccion: record.direccion,
      notas: record.notas,
      score,
      scoringCredito: score,
      nivelCredito: record.nivelCredito,
      totalCompras,
      comprasSinAtraso,
      atrasoConsecutivo,
      limiteCredito: Number(record.limiteCredito),
      creditoUtilizado: Number(record.creditoUtilizado),
      creditoDisponible: Math.max(0, Number(record.limiteCredito) - Number(record.creditoUtilizado)),
      saldoAFavor: Number(record.saldoAFavor || 0),
      activo: record.activo,
      tenantId: record.tenantId,
      sucursalNombre: record.tenant?.name || '',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  // ══════════════════════════════
  // SEGUIMIENTO & FIDELIZACIÓN: CLIENTES INACTIVOS (> 30 DÍAS)
  // ══════════════════════════════

  async obtenerClientesInactivos(tenantId: string, diasMinimos = 30) {
    const clients = await this.prisma.client.findMany({
      where: {
        tenantId,
        activo: true,
      },
      include: { tenant: { select: { id: true, name: true } } },
    });

    const now = new Date();
    const inactivos: any[] = [];

    for (const c of clients) {
      // Buscar la última orden y la última nota de venta
      const ultimaOrden = await this.prisma.order.findFirst({
        where: { tenantId, clientId: c.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true, montoTotal: true, estado: true },
      });

      const ultimaNota = await this.prisma.saleNote.findFirst({
        where: { tenantId, clientId: c.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true, total: true, numero: true },
      });

      let ultimaFecha: Date | null = null;
      let ultimoMonto = 0;

      if (ultimaOrden && ultimaNota) {
        if (new Date(ultimaOrden.createdAt) >= new Date(ultimaNota.createdAt)) {
          ultimaFecha = new Date(ultimaOrden.createdAt);
          ultimoMonto = Number(ultimaOrden.montoTotal || 0);
        } else {
          ultimaFecha = new Date(ultimaNota.createdAt);
          ultimoMonto = Number(ultimaNota.total || 0);
        }
      } else if (ultimaOrden) {
        ultimaFecha = new Date(ultimaOrden.createdAt);
        ultimoMonto = Number(ultimaOrden.montoTotal || 0);
      } else if (ultimaNota) {
        ultimaFecha = new Date(ultimaNota.createdAt);
        ultimoMonto = Number(ultimaNota.total || 0);
      } else {
        // Nunca ha comprado: usar fecha de registro
        ultimaFecha = new Date(c.createdAt);
        ultimoMonto = 0;
      }

      const diffMs = now.getTime() - ultimaFecha.getTime();
      const diasSinComprar = Math.floor(diffMs / (1000 * 60 * 60 * 24));

      if (diasSinComprar >= diasMinimos) {
        let rango = '30_A_60_DIAS';
        if (diasSinComprar > 90) rango = 'MAS_DE_90_DIAS';
        else if (diasSinComprar > 60) rango = '60_A_90_DIAS';

        const formatted = this.formatCliente(c);

        inactivos.push({
          ...formatted,
          diasSinComprar,
          ultimaCompraFecha: ultimaFecha.toISOString(),
          ultimoMonto,
          nuncaCompro: !ultimaOrden && !ultimaNota,
          rangoInactividad: rango,
        });
      }
    }

    // Ordenar de mayor a menor días de inactividad
    return inactivos.sort((a, b) => b.diasSinComprar - a.diasSinComprar);
  }

  // ══════════════════════════════
  // CAMPAÑAS PROMOCIONALES / CUPONES
  // ══════════════════════════════

  async obtenerPromociones(tenantId: string) {
    if (!tenantId) return [];
    return this.prisma.campanaPromocion.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async crearPromocion(tenantId: string, dto: any) {
    const tituloClean = (dto.titulo || '').trim();
    if (!tituloClean) {
      throw new BadRequestException('El título de la campaña es obligatorio.');
    }

    // Validar que no exista otra campaña activa con el mismo título en el negocio
    const existeTitulo = await this.prisma.campanaPromocion.findFirst({
      where: {
        tenantId,
        titulo: { equals: tituloClean, mode: 'insensitive' },
        activo: true,
      },
    });

    if (existeTitulo) {
      throw new ConflictException(
        `Ya existe una campaña activa registrada con el nombre "${tituloClean}". Por favor utiliza un título diferente o desactiva la campaña anterior.`
      );
    }

    const codigoClean = (dto.codigo || '').toUpperCase().trim();
    if (!codigoClean) {
      throw new BadRequestException('El código de validación de la campaña es obligatorio.');
    }

    const existeCodigo = await this.prisma.campanaPromocion.findUnique({
      where: {
        tenantId_codigo: {
          tenantId,
          codigo: codigoClean,
        },
      },
    });

    if (existeCodigo) {
      throw new ConflictException(
        `El código de validación "${codigoClean}" ya está en uso. Por favor genera un nuevo código.`
      );
    }

    // Validar fecha obligatoria y no pasada
    if (!dto.fechaFin) {
      throw new BadRequestException('La fecha de vigencia de la campaña es obligatoria.');
    }

    const fechaFinDate = new Date(dto.fechaFin);
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    // Si la fecha es string YYYY-MM-DD
    const fechaFinNormalizada = new Date(dto.fechaFin.includes('T') ? dto.fechaFin : `${dto.fechaFin}T23:59:59`);
    if (fechaFinNormalizada < hoy) {
      throw new BadRequestException('La fecha de vigencia no puede ser una fecha pasada o menor a la fecha actual.');
    }

    return this.prisma.campanaPromocion.create({
      data: {
        tenantId,
        codigo: codigoClean,
        titulo: tituloClean,
        descripcion: dto.descripcion?.trim() || null,
        tipoDescuento: dto.tipoDescuento || 'PORCENTAJE',
        valorDescuento: Number(dto.valorDescuento) || 10,
        minimoPares: Number(dto.minimoPares) || 1,
        maximoCanjes: Number(dto.maximoCanjes) || 10,
        canjesUsados: 0,
        aplicaPara: (dto.aplicaPara as any) || 'AMBAS',
        fechaFin: fechaFinNormalizada,
        activo: true,
        mensajePlantilla: dto.mensajePlantilla?.trim() || null,
      },
    });
  }

  async validarCupon(
    tenantId: string,
    codigo: string,
    totalPares = 1,
    totalMonto = 0,
    tipoPago?: 'CONTADO' | 'CREDITO',
  ) {
    const codigoClean = (codigo || '').toUpperCase().trim();
    const promo = await this.prisma.campanaPromocion.findUnique({
      where: {
        tenantId_codigo: {
          tenantId,
          codigo: codigoClean,
        },
      },
    });

    if (!promo || !promo.activo) {
      return { valido: false, mensaje: 'El cupón no existe o está inactivo.' };
    }

    if (promo.fechaFin && new Date() > new Date(promo.fechaFin)) {
      return { valido: false, mensaje: 'El cupón ha expirado.' };
    }

    if (promo.canjesUsados >= promo.maximoCanjes) {
      return {
        valido: false,
        mensaje: `Este cupón ya alcanzó el límite de personas permitido (${promo.maximoCanjes} canjes).`,
      };
    }

    if (totalPares < promo.minimoPares) {
      return {
        valido: false,
        mensaje: `Este cupón requiere un mínimo de ${promo.minimoPares} pares de calzado.`,
      };
    }

    if (tipoPago) {
      if (promo.aplicaPara === 'SOLO_CONTADO' && tipoPago === 'CREDITO') {
        return {
          valido: false,
          mensaje: 'Este cupón es exclusivo para pagos de Contado.',
        };
      }
      if (promo.aplicaPara === 'SOLO_CREDITO' && tipoPago === 'CONTADO') {
        return {
          valido: false,
          mensaje: 'Este cupón es exclusivo para compras a Crédito.',
        };
      }
    }

    let montoDescuento = 0;
    const valor = Number(promo.valorDescuento);

    if (promo.tipoDescuento === 'PORCENTAJE') {
      montoDescuento = (totalMonto * valor) / 100;
    } else if (promo.tipoDescuento === 'MONTO_FIJO') {
      montoDescuento = Math.min(totalMonto, valor);
    } else if (promo.tipoDescuento === 'DESCUENTO_POR_PAR') {
      montoDescuento = valor * totalPares;
    }

    return {
      valido: true,
      promocion: promo,
      cuposRestantes: promo.maximoCanjes - promo.canjesUsados,
      descuentoCalculado: Number(montoDescuento.toFixed(2)),
      mensaje: `¡Cupón válido! Descuento de $${montoDescuento.toFixed(2)} (${promo.maximoCanjes - promo.canjesUsados} cupos restantes).`,
    };
  }

  async registrarCanjeCupon(tenantId: string, codigo: string) {
    const codigoClean = (codigo || '').toUpperCase().trim();
    const promo = await this.prisma.campanaPromocion.findUnique({
      where: {
        tenantId_codigo: {
          tenantId,
          codigo: codigoClean,
        },
      },
    });

    if (promo && promo.canjesUsados < promo.maximoCanjes) {
      await this.prisma.campanaPromocion.update({
        where: { id: promo.id },
        data: {
          canjesUsados: promo.canjesUsados + 1,
        },
      });
    }
  }

  async eliminarPromocion(id: string, tenantId: string) {
    return this.prisma.campanaPromocion.delete({
      where: { id, tenantId },
    });
  }
}

