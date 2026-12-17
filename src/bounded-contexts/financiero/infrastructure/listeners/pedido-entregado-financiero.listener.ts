import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { ICobroRepository } from '../../domain/ICobroRepository';
import { Cobro } from '../../domain/Cobro';
import { Money } from '../../../../shared/domain/Money';
import { PdfGeneratorService } from '../pdf/pdf-generator.service';
import { EventBus } from '../../../../shared/infrastructure/event-bus/event-bus.service';
import { NotaVentaGeneradaEvent } from '../../domain/events/FinancieroEvents';
import { EncryptionService } from '../../../../shared/infrastructure/encryption/encryption.service';
import { getCreditLevelConfigForNivel } from '../../../../shared/utils/credit-level-config.helper';

@Injectable()
export class PedidoEntregadoFinancieroListener {
  private readonly logger = new Logger(PedidoEntregadoFinancieroListener.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject('ICobroRepository') private readonly cobroRepo: ICobroRepository,
    private readonly pdfService: PdfGeneratorService,
    private readonly eventBus: EventBus,
    @Optional() private readonly encryption?: EncryptionService,
  ) {}

  @OnEvent('PedidoEntregado')
  async handle(payload: {
    pedidoId: string;
    clientId: string;
    montoFinal: number;
    lineasEntregadas: Array<{
      productId: string;
      tallaId: string;
      cantidad: number;
      precioUnitario: number;
    }>;
    tipoPago: string;
    canal: string;
  }) {
    this.logger.log(`📄 Generando Nota de Venta para pedido: ${payload.pedidoId}`);

    try {
      // 1. Obtener número correlativo de la secuencia PostgreSQL o fallback a máximo
      let numero = 1;
      try {
        const lastNote = await this.prisma.saleNote.findFirst({
          orderBy: { numero: 'desc' },
          select: { numero: true },
        });
        numero = (lastNote?.numero || 0) + 1;
      } catch (seqErr) {
        numero = Math.floor(Date.now() / 1000) % 1000000;
      }

      // 2. Obtener datos del cliente y de la orden para obtener el tenantId
      const [cliente, order] = await Promise.all([
        this.prisma.client.findUnique({
          where: { id: payload.clientId },
        }),
        this.prisma.order.findUnique({
          where: { id: payload.pedidoId },
        }),
      ]);

      if (!order) {
        throw new Error(`Pedido con ID ${payload.pedidoId} no encontrado`);
      }
      const tenantId = order.tenantId;

      // 3. Obtener datos de productos para snapshots de nombre/serie/talla
      const saleNoteId = crypto.randomUUID();
      const lines = await Promise.all(
        payload.lineasEntregadas.map(async (l) => {
          const prod = await this.prisma.product.findUnique({
            where: { id: l.productId },
            include: { serie: true, model: true },
          });
          // TallaConfig tiene campo 'numero' (entero), no 'nombre'
          const tallaConfig = await this.prisma.tallaConfig.findUnique({ where: { id: l.tallaId } });

          return {
            saleNoteId,
            productId: l.productId,
            nombre: prod?.model?.name ?? 'Producto',
            serie: prod?.serie?.nombre ?? '—',
            color: prod?.color ?? '',
            codigo: prod?.code ?? '',
            imageUrl: prod?.imageUrl ?? null,
            talla: tallaConfig ? String(tallaConfig.numero) : l.tallaId,
            cantidad: l.cantidad,
            precioUnitario: l.precioUnitario,
            subtotal: l.precioUnitario * l.cantidad,
          };
        }),
      );

      const subtotal = lines.reduce((acc, l) => acc + l.subtotal, 0);
      const total = payload.montoFinal;
      const descuento = Math.max(0, subtotal - total);

      // 4. Generar PDF
      const [negocioConfig, tenant] = await Promise.all([
        this.prisma.businessConfig.findFirst({ where: { tenantId } }),
        this.prisma.tenant.findUnique({ where: { id: tenantId } }),
      ]);
      const pdfData = {
        numero,
        fecha: new Date(),
        clienteNombre: cliente
          ? `${cliente.nombre} ${cliente.apellido}`
          : 'Cliente',
        negocioNombre: negocioConfig?.nombre || tenant?.name || 'Local Comercial',
        negocioRuc: negocioConfig?.ruc ?? '0000000000001',
        negocioDireccion: negocioConfig?.direccion ?? 'Cevallos, Tungurahua',
        negocioTelefono: negocioConfig?.telefono ?? undefined,
        lines: lines.map((l) => ({
          nombre: l.nombre,
          serie: l.serie,
          color: l.color,
          codigo: l.codigo,
          imageUrl: l.imageUrl,
          talla: l.talla,
          cantidad: l.cantidad,
          precioUnitario: l.precioUnitario,
          subtotal: l.subtotal,
        })),
        subtotal,
        descuento,
        total,
      };

      const pdfPath = await this.pdfService.generarNotaVenta(pdfData);
      let pdfUrl = `/storage/notas-venta/nota-venta-${String(numero).padStart(6, '0')}.pdf`;

      let noteCreated = false;
      let intentos = 0;
      while (!noteCreated && intentos < 10) {
        intentos++;
        try {
          await this.prisma.saleNote.create({
            data: {
              id: saleNoteId,
              tenantId,
              numero,
              orderId: payload.pedidoId,
              clientId: payload.clientId,
              subtotal,
              descuento,
              total,
              pdfUrl,
              lines: {
                create: lines.map((l) => ({
                  productId: l.productId,
                  nombre: l.nombre,
                  serie: l.serie,
                  talla: l.talla,
                  cantidad: l.cantidad,
                  precioUnitario: l.precioUnitario,
                  subtotal: l.subtotal,
                })),
              },
            },
          });
          noteCreated = true;
        } catch (createErr: any) {
          if (createErr.code === 'P2002' || String(createErr.message).includes('numero')) {
            const maxNote = await this.prisma.saleNote.findFirst({
              orderBy: { numero: 'desc' },
              select: { numero: true },
            });
            numero = (maxNote?.numero || numero) + 1;
            pdfUrl = `/storage/notas-venta/nota-venta-${String(numero).padStart(6, '0')}.pdf`;
          } else {
            throw createErr;
          }
        }
      }

      // 6. Crear Cobro según tipo de pago sincronizando adelanto de dinero
      const cobroId = crypto.randomUUID();
      let cobro: Cobro;
      const montoAdelanto = Number(order.adelanto || 0);

      // Calcular cuánto adelanto previo ya fue consumido por entregas parciales anteriores
      const prevCobros = await this.prisma.cobro.findMany({
        where: { saleNote: { orderId: payload.pedidoId } },
        include: { abonos: true },
      });
      let adelantoYaConsumido = 0;
      for (const pc of prevCobros) {
        for (const ab of pc.abonos) {
          if (ab.notas && ab.notas.includes('Anticipo recibido')) {
            adelantoYaConsumido += Number(ab.monto);
          }
        }
      }
      const adelantoDisponible = Math.max(0, montoAdelanto - adelantoYaConsumido);

      let metodoPago = 'EFECTIVO';
      let notasPago = 'Pago de contado al entregar';
      if (order.notas) {
        if (order.notas.includes('TRANSFERENCIA')) metodoPago = 'TRANSFERENCIA';
        else if (order.notas.includes('DEPOSITO')) metodoPago = 'DEPOSITO';
        else if (order.notas.includes('CHEQUE')) metodoPago = 'CHEQUE';
        notasPago = order.notas;
      }

      let plazoDias = 30;
      if (cliente?.nivelCredito && cliente.nivelCredito !== 'SIN_CREDITO') {
        const configNivel = await getCreditLevelConfigForNivel(
          this.prisma,
          this.encryption,
          cliente.nivelCredito,
          cliente.tenantId || tenantId,
        );
        if (configNivel && configNivel.plazoDias > 0) {
          plazoDias = configNivel.plazoDias;
        }
      }

      const vencimiento = new Date();
      vencimiento.setDate(vencimiento.getDate() + plazoDias);

      // Usamos crearCredito como base para poder registrar los abonos secuenciales y mantener la trazabilidad
      cobro = Cobro.crearCredito(cobroId, saleNoteId, payload.clientId, Money.create(total), vencimiento);

      // Si el cliente dio un anticipo real al registrar el pedido, registrarlo como abono formal
      if (adelantoDisponible > 0) {
        const adelantoReal = Math.min(adelantoDisponible, total);
        cobro.registrarAbono(
          crypto.randomUUID(),
          Money.create(adelantoReal),
          order.metodoAdelanto || 'EFECTIVO',
          order.userId || 'system',
          `Anticipo recibido al registrar pedido ${order.referenciaAdelanto ? `(Ref: ${order.referenciaAdelanto})` : ''}`.trim(),
        );
      }

      await this.cobroRepo.save(cobro, tenantId);

      // Si el adelanto cubrió el 100% del pedido, queda saldado y de contado inmediatamente
      if (adelantoDisponible >= total) {
        await this.prisma.cobro.update({
          where: { id: cobroId },
          data: { tipo: 'CONTADO', estado: 'SALDADO', saldoPendiente: 0 },
        });
      } else {
        // Si hay saldo restante por pagar:
        // Mantener el cobro con saldo pendiente en Cartera para que el cajero/usuario registre
        // el cobro real con el método de pago utilizado y quede constancia de quién lo cobró.
        // Al cobrarse dentro de las 24 horas, la regla de Pronto Pago lo reclasifica a CONTADO.
        const todosCobrosPendientes = await this.prisma.cobro.findMany({
          where: { clientId: payload.clientId, estado: { in: ['PENDIENTE', 'PARCIALMENTE_PAGADO'] } },
          select: { saldoPendiente: true },
        });
        const sumaDeuda = todosCobrosPendientes.reduce((acc, c) => acc + Number(c.saldoPendiente), 0);
        await this.prisma.client.update({
          where: { id: payload.clientId },
          data: { creditoUtilizado: sumaDeuda },
        });
      }

      // 7. Emitir NotaVentaGenerada
      this.eventBus.publish(
        new NotaVentaGeneradaEvent(saleNoteId, numero, payload.clientId, pdfUrl, cobroId, total),
      );

      // 8. Publicar eventos internos del Cobro (CobroCreado + DeudaSaldada si contado)
      this.eventBus.publishAll(cobro.clearDomainEvents());

      this.logger.log(`✅ Nota de Venta N°${numero} generada. Cobro: ${cobroId}`);
    } catch (error: any) {
      this.logger.error(`❌ Error generando Nota de Venta para pedido ${payload.pedidoId}: ${error.message}`);
    }
  }
}
