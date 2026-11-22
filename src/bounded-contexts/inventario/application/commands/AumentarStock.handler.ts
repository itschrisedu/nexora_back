import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { IProductoRepository } from '../../domain/IProductoRepository';
import { AumentarStockCommand } from './AumentarStock.command';
import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { MovimientoTipo } from '@prisma/client';
import { FifoInventoryService } from '../services/FifoInventoryService';
import { Money } from '../../../../shared/domain/Money';

/**
 * Manejador de Comando (Command Handler) para el incremento físico de stock.
 * Registra entradas de calzado por recepción de mercadería u órdenes de compra,
 * genera el lote FIFO correspondiente con el costo real del proveedor,
 * aplica la regla de protección de precios en mostrador (Opción B)
 * y propaga el nuevo costo sugerido entre variantes del mismo modelo y serie.
 */
@Injectable()
export class AumentarStockHandler {
  constructor(
    @Inject('IProductoRepository')
    private readonly productoRepository: IProductoRepository,
    private readonly prisma: PrismaService,
    private readonly fifoService: FifoInventoryService,
  ) {}

  async execute(command: AumentarStockCommand): Promise<void> {
    if (command.cantidad <= 0) return;

    let targetTallaId = command.tallaId;

    // 1. Resolver el producto (por ID directo de Product o por ID de ProductModel)
    let productRecord = await this.prisma.product.findUnique({
      where: { id: command.productoId },
      include: {
        stockByTalla: { include: { talla: true } },
        serie: { include: { tallas: true } },
      },
    });

    let realProductId = command.productoId;

    if (!productRecord) {
      const productByModel = await this.prisma.product.findFirst({
        where: { modelId: command.productoId },
        include: {
          stockByTalla: { include: { talla: true } },
          serie: { include: { tallas: true } },
        },
      });

      if (productByModel) {
        productRecord = productByModel;
        realProductId = productByModel.id;
      } else {
        throw new NotFoundException(`El producto con ID "${command.productoId}" no existe`);
      }
    }

    // 2. Resolver la tallaId exacta en la base de datos
    let matchedTallaId: string | null = null;

    // Determinar el número de talla solicitado (si viene como número o UUID)
    let requestedNumero: number | null = !isNaN(Number(targetTallaId)) ? Number(targetTallaId) : null;
    if (requestedNumero === null) {
      const inSerie = productRecord.serie?.tallas?.find((t) => t.id === targetTallaId);
      if (inSerie?.numero) {
        requestedNumero = inSerie.numero;
      } else {
        const inStock = productRecord.stockByTalla.find((s) => s.tallaId === targetTallaId);
        if (inStock?.talla?.numero) {
          requestedNumero = inStock.talla.numero;
        } else {
          const globalTalla = await this.prisma.tallaConfig.findUnique({
            where: { id: targetTallaId },
            select: { numero: true },
          });
          if (globalTalla?.numero) {
            requestedNumero = globalTalla.numero;
          }
        }
      }
    }

    // a) Coincidencia directa por tallaId en stockByTalla existente
    const directMatch = productRecord.stockByTalla.find((s) => s.tallaId === targetTallaId);
    if (directMatch) {
      matchedTallaId = directMatch.tallaId;
    }

    // b) Coincidencia por número en stockByTalla existente (GARANTIZA SUMAR AL STOCK EXISTENTE)
    if (!matchedTallaId && requestedNumero !== null) {
      const matchByNum = productRecord.stockByTalla.find(
        (s) => s.talla?.numero === requestedNumero,
      );
      if (matchByNum) {
        matchedTallaId = matchByNum.tallaId;
      }
    }

    // c) Coincidencia en la serie del producto
    if (!matchedTallaId && productRecord.serie?.tallas) {
      const matchInSerie = productRecord.serie.tallas.find(
        (t) => (requestedNumero !== null && t.numero === requestedNumero) || t.id === targetTallaId,
      );
      if (matchInSerie) {
        matchedTallaId = matchInSerie.id;
      }
    }

    // d) Búsqueda global en cualquier TallaConfig (por ID o número)
    if (!matchedTallaId) {
      if (requestedNumero !== null) {
        const numVal = requestedNumero;
        const globalTalla = await this.prisma.tallaConfig.findFirst({
          where: { OR: [{ id: targetTallaId }, { numero: numVal }] },
        });
        if (globalTalla) {
          matchedTallaId = globalTalla.id;
        } else {
          const defaultSerie = productRecord.serie || (await this.prisma.seriesConfig.findFirst());
          if (defaultSerie) {
            const nuevaTalla = await this.prisma.tallaConfig.create({
              data: {
                numero: numVal,
                serieId: defaultSerie.id,
              },
            });
            matchedTallaId = nuevaTalla.id;
          }
        }
      } else {
        const globalTalla = await this.prisma.tallaConfig.findUnique({
          where: { id: targetTallaId },
        });
        if (globalTalla) {
          matchedTallaId = globalTalla.id;
        }
      }
    }

    targetTallaId = matchedTallaId || targetTallaId;

    // 3. Asegurar que exista la fila en stockByTalla en Prisma
    await this.prisma.stockByTalla.upsert({
      where: {
        productId_tallaId: {
          productId: realProductId,
          tallaId: targetTallaId,
        },
      },
      update: {},
      create: {
        productId: realProductId,
        tallaId: targetTallaId,
        quantity: 0,
        reservedQuantity: 0,
        minStock: 0,
      },
    });

    // 4. Cargar producto del repositorio de dominio
    const producto = await this.productoRepository.findById(realProductId);
    if (!producto) {
      throw new NotFoundException(`El producto con ID "${realProductId}" no existe`);
    }

    // 5. Aumentar stock físico en el aggregate root
    producto.aumentarStock(targetTallaId, command.cantidad);

    // 6. Registrar movimiento de inventario
    await this.prisma.stockMovement.create({
      data: {
        productId: realProductId,
        tallaId: targetTallaId,
        type: MovimientoTipo.ENTRADA_MERCANCIA,
        quantity: command.cantidad,
        reason: command.motivo,
        referenceId: command.referenceId,
        userId: command.userId,
      },
    });

    // 7. Registrar Lote FIFO para trazabilidad de costos reales
    const finalUnitCost = (command.precioCosto !== undefined && command.precioCosto > 0)
      ? command.precioCosto
      : Number(producto.costPrice.amount);

    const nuevoLote = await this.fifoService.registrarLoteEntrada({
      productId: realProductId,
      tallaId: targetTallaId,
      cantidad: command.cantidad,
      precioCosto: finalUnitCost,
      origen: command.motivo === 'INGRESO_MERCANCIA' ? 'ORDER_PURCHASE' : 'MANUAL_ENTRY',
      referenceId: command.referenceId ?? command.motivo,
    });

    // 8. Enfoque FIFO (Opción B):
    // Verificamos si ya existían lotes anteriores con stock disponible para este producto
    const lotesPreviosConSaldo = await this.prisma.inventoryLot.count({
      where: {
        productId: realProductId,
        remainingQuantity: { gt: 0 },
        ...(nuevoLote?.id ? { id: { not: nuevoLote.id } } : {}),
      },
    });

    const currentCost = Number(producto.costPrice.amount);
    const currentSale = Number(producto.salePrice.amount);
    const costChanged = Math.abs(finalUnitCost - currentCost) > 0.001;
    const isUnderpriced = currentSale <= finalUnitCost;

    // Solo si NO existen lotes previos con saldo (stock 0), se activa de inmediato el nuevo precio de venta.
    // Si todavía quedan lotes anteriores con saldo, se preserva el precio actual para que se vendan primero.
    if ((costChanged || isUnderpriced) && lotesPreviosConSaldo === 0) {
      let marginPct = 0.25; // 25% margen comercial estándar (Cevallos)
      if (currentSale > currentCost && currentCost > 0) {
        marginPct = (currentSale - currentCost) / currentSale;
      }
      marginPct = Math.max(0.15, Math.min(0.50, marginPct));
      let newSalePrice = Number((finalUnitCost / (1 - marginPct)).toFixed(2));
      if (newSalePrice <= finalUnitCost) {
        newSalePrice = Number((finalUnitCost * 1.25).toFixed(2));
      }

      producto.cambiarPrecio(
        Money.create(finalUnitCost),
        Money.create(newSalePrice),
        command.userId || 'SYSTEM',
        `Actualización automática por nuevo lote FIFO (Costo: $${finalUnitCost}, Venta: $${newSalePrice})`,
      );
    }

    // 9. Persistir cambios en el agregador
    await this.productoRepository.update(producto);

    // 10. Sincronizar nuevo costo sugerido en los demás colores del modelo
    if (costChanged || isUnderpriced) {
      await this.fifoService.sincronizarHermanosMismoModelo({
        modelId: producto.modelId,
        sourceProductId: realProductId,
        nuevoCosto: finalUnitCost,
        userId: command.userId,
        motivo: `Sincronización automática por nuevo lote ingresado ($${finalUnitCost})`,
      });
    }
  }
}
