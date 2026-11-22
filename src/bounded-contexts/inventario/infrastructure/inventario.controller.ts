import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../../auth/jwt-auth.guard';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Roles } from '../../../shared/guards/roles.decorator';
import { Rol, MovimientoTipo, AccionAuditoria } from '@prisma/client';
import {
  CrearModeloDto,
  AgregarColorDto,
  CambiarPrecioDto,
  ReservarStockDto,
  MovimientoStockDto,
  BuscarProductosDto,
  ActualizarModeloDto,
  ActualizarProductoDto,
  TransferirStockDto,
  TransferirStockLoteDto,
  ImportarModeloRedDto,
} from './dto/inventario.dto';
import { IProductoRepository } from '../domain/IProductoRepository';
import { Producto } from '../domain/Producto';
import { Money } from '../../../shared/domain/Money';
import { Serie } from '../domain/value-objects/Serie';
import { StockPorTalla } from '../domain/value-objects/StockPorTalla';
import { Talla } from '../domain/value-objects/Talla';
import { CrearProductoHandler } from '../application/commands/CrearProducto.handler';
import { CrearModeloCommand } from '../application/commands/CrearProducto.command';
import { CambiarPrecioHandler } from '../application/commands/CambiarPrecio.handler';
import { CambiarPrecioCommand } from '../application/commands/CambiarPrecio.command';
import { ReservarStockHandler } from '../application/commands/ReservarStock.handler';
import { ReservarStockCommand } from '../application/commands/ReservarStock.command';
import { LiberarReservaHandler } from '../application/commands/LiberarReserva.handler';
import { LiberarReservaCommand } from '../application/commands/LiberarReserva.command';
import { AumentarStockHandler } from '../application/commands/AumentarStock.handler';
import { AumentarStockCommand } from '../application/commands/AumentarStock.command';
import { DescontarStockHandler } from '../application/commands/DescontarStock.handler';
import { DescontarStockCommand } from '../application/commands/DescontarStock.command';
import { InventarioQueryService } from '../application/queries/InventarioQueryService';
import { FifoInventoryService } from '../application/services/FifoInventoryService';
import { PrismaService } from '../../../shared/infrastructure/prisma/prisma.service';
import { CloudinaryService } from '../../../shared/infrastructure/cloudinary/cloudinary.service';
import { EncryptionService } from '../../../shared/infrastructure/encryption/encryption.service';
import { generarSiglaProveedor, formatearColorEstandar } from '../../../shared/utils/text-formatters';

/**
 * Controlador REST para la gestión integral del inventario de calzado.
 * Expone endpoints protegidos con autenticación JWT y autorización basada en roles (RBAC).
 * Gestiona modelos, variantes de color, curvas de tallas, valoración FIFO de lotes,
 * movimientos de entrada y salida, transferencias entre sucursales y alertas de reposición.
 */
@Controller('inventario')
@UseGuards(JwtAuthGuard, RolesGuard)
export class InventarioController {
  private readonly logger = new Logger(InventarioController.name);

  constructor(
    private readonly crearProductoHandler: CrearProductoHandler,
    private readonly cambiarPrecioHandler: CambiarPrecioHandler,
    private readonly reservarStockHandler: ReservarStockHandler,
    private readonly liberarReservaHandler: LiberarReservaHandler,
    private readonly aumentarStockHandler: AumentarStockHandler,
    private readonly descontarStockHandler: DescontarStockHandler,
    private readonly queryService: InventarioQueryService,
    private readonly fifoService: FifoInventoryService,
    private readonly prisma: PrismaService,
    private readonly cloudinaryService: CloudinaryService,
    private readonly encryption: EncryptionService,
    @Inject('IProductoRepository')
    private readonly productoRepository: IProductoRepository,
  ) { }

  // ══════════════════════════════
  // QUERIES
  // ══════════════════════════════

  @Get('productos')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async buscarProductos(@Query() query: BuscarProductosDto, @Req() req: any) {
    return this.queryService.buscarProductos(query, req.user.tenantId);
  }

  @Get('productos/stock-bajo')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async obtenerStockBajo(@Req() req: any) {
    return this.queryService.obtenerStockBajo(req.user.tenantId);
  }

  @Get('productos/serie/:serie')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async obtenerPorSerie(@Param('serie') serie: string, @Req() req: any) {
    return this.queryService.obtenerProductosPorSerie(serie, req.user.tenantId);
  }

  @Get('productos/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async obtenerProducto(@Param('id') id: string) {
    return this.queryService.obtenerProducto(id);
  }

  @Get('productos/:id/movimientos')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async obtenerMovimientos(@Param('id') id: string) {
    return this.queryService.obtenerMovimientos(id);
  }

  @Get('productos/:id/fifo-info')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async obtenerFifoInfo(@Param('id') id: string) {
    return this.fifoService.obtenerDetalleFifoProducto(id);
  }

  @Get('modelos/matriz')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async obtenerModelosMatriz(@Req() req: any) {
    return this.queryService.obtenerModelosMatriz(req.user.tenantId, req.user.id);
  }

  @Get('modelos/red')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async obtenerModelosRed(@Req() req: any) {
    return this.queryService.obtenerModelosRed(req.user.tenantId, req.user.id);
  }

  @Get('modelos')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async listarModelos(@Req() req: any, @Query('sucursalId') sucursalId?: string) {
    const isSuperAdmin = req.user.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = (isSuperAdmin && sucursalId) ? sucursalId : req.user.tenantId;
    return this.queryService.listarModelos(targetTenantId, isSuperAdmin);
  }

  // ══════════════════════════════
  // COMMANDS
  // ══════════════════════════════

  @Post('modelos')
  @Roles(Rol.ROL_ADMIN)
  async crearModelo(@Body() dto: CrearModeloDto, @Req() req: any) {
    const command = new CrearModeloCommand(
      dto.baseCode,
      dto.name,
      dto.brand,
      dto.material ?? null,
      dto.costPrice,
      dto.salePrice,
      dto.colors.map(c => ({
        color: formatearColorEstandar(c.color),
        imageUrl: c.imageUrl ?? null,
        supplierId: c.supplierId ?? null,
      })),
      dto.serieIds,
      dto.stockInicial ?? 1,
      dto.stockMinimo ?? 0,
      req.user.tenantId,
      dto.seriesPrices ?? null,
      dto.customTallas ?? null,
      dto.supplierId ?? null,
      dto.alternateSupplierIds ?? [],
    );
    const result = await this.crearProductoHandler.execute(command);
    return { ...result, message: 'Modelo y variantes creados exitosamente' };
  }

  @Post('modelos/:id/colores')
  @Roles(Rol.ROL_ADMIN)
  async agregarColorAModelo(
    @Param('id') modelId: string,
    @Body() dto: AgregarColorDto,
    @Req() req: any,
  ) {
    const model = await this.prisma.productModel.findUnique({
      where: { id: modelId },
    });
    if (!model) throw new NotFoundException(`Modelo con ID ${modelId} no encontrado`);

    const seriesConfigs = await this.prisma.seriesConfig.findMany({
      where: { id: { in: dto.serieIds } },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });

    if (seriesConfigs.length !== dto.serieIds.length) {
      throw new NotFoundException('Algunas de las series seleccionadas no existen');
    }

    if (dto.supplierId) {
      if (!model.supplierId) {
        await this.prisma.productModel.update({
          where: { id: modelId },
          data: { supplierId: dto.supplierId },
        });
      } else if (model.supplierId !== dto.supplierId) {
        const currentAlternates = model.alternateSupplierIds || [];
        if (!currentAlternates.includes(dto.supplierId)) {
          await this.prisma.productModel.update({
            where: { id: modelId },
            data: { alternateSupplierIds: [...currentAlternates, dto.supplierId] },
          });
        }
      }

    }

    // Cargar información del proveedor asignado para generar sigla
    let supplierSigla = '';
    const variantSupplierId = dto.supplierId || model.supplierId || null;
    if (variantSupplierId) {
      const sup = await this.prisma.supplier.findUnique({
        where: { id: variantSupplierId },
        select: { razonSocial: true },
      });
      if (sup) {
        supplierSigla = generarSiglaProveedor(sup.razonSocial);
      }

    }

    const createdProductIds: string[] = [];
    const stockInicial = dto.stockInicial ?? 1;
    const colorClean = formatearColorEstandar(dto.color);

    // Si no se envió foto explícita para este color, heredar la foto si ya existe alguna variante con este color en el modelo
    let effectiveColorImage = dto.imageUrl ?? null;
    if (!effectiveColorImage) {
      const existingSameColor = await this.prisma.product.findFirst({
        where: {
          modelId,
          color: { equals: colorClean, mode: 'insensitive' },
          imageUrl: { not: null },
        },
        select: { imageUrl: true },
      });
      if (existingSameColor?.imageUrl) {
        effectiveColorImage = existingSameColor.imageUrl;
      }
    }

    for (const serieConfig of seriesConfigs) {
      const serieVO = Serie.create(serieConfig.nombre);
      const colorSuffix = colorClean.substring(0, 3).toUpperCase();
      const serieSuffix = serieConfig.nombre.substring(0, 3).toUpperCase();
      const siglaSuffix = supplierSigla ? `-${supplierSigla}` : '';
      let code = `${model.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}`;

      // Si ya existe este código (misma combinación o mismo proveedor), generar secuencial limpio: -002, -003...
      const existeCodigo = await this.productoRepository.findByCodigo(code);
      if (existeCodigo) {
        let counter = 2;
        let candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
        while (await this.productoRepository.findByCodigo(candidateCode)) {
          counter++;
          candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
        }
        code = candidateCode;
      }

      const stockPorTallaList: StockPorTalla[] = [];
      const customTallaIds = dto.customTallas?.[serieConfig.id];

      if (customTallaIds !== undefined && customTallaIds !== null) {
        const tallaCountMap = new Map<string, number>();
        for (const tid of customTallaIds) {
          tallaCountMap.set(tid, (tallaCountMap.get(tid) || 0) + 1);
        }
        for (const tallaConfig of serieConfig.tallas) {
          const count = tallaCountMap.get(tallaConfig.id) || 0;
          if (customTallaIds.length > 0 && count === 0) continue;
          Talla.create(tallaConfig.numero, serieVO);
          stockPorTallaList.push(
            StockPorTalla.create(tallaConfig.id, stockInicial * count, 0, 0)
          );
        }
      } else {
        for (const talla of serieConfig.tallas) {
          Talla.create(talla.numero, serieVO);
          stockPorTallaList.push(
            StockPorTalla.create(talla.id, stockInicial, 0, 0)
          );
        }
      }

      const seriePrices = dto.seriesPrices?.[serieConfig.id];
      const finalCostPrice = seriePrices?.costPrice ?? 10;
      const finalSalePrice = seriePrices?.salePrice ?? 13;

      const productoId = crypto.randomUUID();
      const producto = Producto.crear(
        productoId,
        modelId,
        code,
        colorClean,
        effectiveColorImage,
        Money.create(finalCostPrice),
        Money.create(finalSalePrice),
        serieVO,
        stockPorTallaList,
        variantSupplierId,
      );

      await this.productoRepository.save(producto);
      createdProductIds.push(productoId);

      // Sincronizar automáticamente el nuevo precio en todos los demás colores del mismo modelo y proveedor
      await this.sincronizarPreciosMismoModeloYProveedor(
        this.prisma,
        productoId,
        modelId,
        serieConfig.id,
        variantSupplierId,
        finalCostPrice,
        finalSalePrice,
        req?.user?.userId || req?.user?.sub || req?.user?.id || 'SISTEMA',
        `Tarifa unificada al agregar nuevo color "${colorClean}"`,
      );
    }

    return {
      message: `Color "${dto.color}" añadido exitosamente al modelo "${model.name}"`,
      productIds: createdProductIds,
    };
  }

  @Patch('productos/:id/precio')
  @Roles(Rol.ROL_ADMIN)
  async cambiarPrecio(
    @Param('id') id: string,
    @Body() dto: CambiarPrecioDto,
    @Req() req: any,
  ) {
    const command = new CambiarPrecioCommand(
      id,
      dto.nuevoPrecioCosto,
      dto.nuevoPrecioVenta,
      req.user.sub,
      dto.motivo,
    );
    await this.cambiarPrecioHandler.execute(command);

    // Sincronizar automáticamente en todas las variantes del mismo modelo, misma serie y mismo proveedor
    const prod = await this.prisma.product.findUnique({ where: { id } });
    if (prod && prod.modelId) {
      await this.prisma.$transaction(async (tx) => {
        await this.sincronizarPreciosMismoModeloYProveedor(
          tx,
          id,
          prod.modelId,
          prod.serieId,
          prod.supplierId,
          dto.nuevoPrecioCosto,
          dto.nuevoPrecioVenta,
          req.user.sub,
          dto.motivo,
        );
      });
    }

    return { message: 'Precio actualizado y sincronizado exitosamente en todas las variantes correspondientes' };
  }

  @Post('productos/:id/reservar')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR)
  async reservarStock(@Param('id') id: string, @Body() dto: ReservarStockDto) {
    const command = new ReservarStockCommand(
      id,
      dto.tallaId,
      dto.cantidad,
      dto.motivo,
      dto.referenceId ?? null,
      dto.ttlMinutos,
    );
    const reservaId = await this.reservarStockHandler.execute(command);
    return { reservaId, message: 'Stock reservado exitosamente' };
  }

  @Delete('reservas/:reservaId')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR)
  async liberarReserva(@Param('reservaId') reservaId: string) {
    await this.liberarReservaHandler.execute(
      new LiberarReservaCommand(reservaId),
    );
    return { message: 'Reserva liberada exitosamente' };
  }

  @Post('productos/:id/entrada')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async aumentarStock(
    @Param('id') id: string,
    @Body() dto: MovimientoStockDto,
    @Req() req: any,
  ) {
    const command = new AumentarStockCommand(
      id,
      dto.tallaId,
      dto.cantidad,
      dto.motivo,
      dto.referenceId ?? null,
      req.user.sub,
      dto.precioCosto,
    );
    await this.aumentarStockHandler.execute(command);
    return { message: 'Stock incrementado exitosamente' };
  }

  @Post('productos/:id/entrada-lote')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async aumentarStockLote(
    @Param('id') id: string,
    @Body() dto: { items: { tallaId: string; cantidad: number }[]; motivo: string; referenceId?: string; precioCosto?: number },
    @Req() req: any,
  ) {
    if (!dto.items || !Array.isArray(dto.items) || dto.items.length === 0) {
      throw new BadRequestException('El lote de ingreso debe contener al menos una talla con cantidad.');
    }
    const producto = await this.productoRepository.findById(id);
    if (!producto) {
      throw new NotFoundException(`El producto con ID "${id}" no existe`);
    }

    const defaultUnitCost = await this.fifoService.obtenerUltimoCostoLote(id);
    const finalUnitCost = (dto.precioCosto !== undefined && Number(dto.precioCosto) > 0)
      ? Number(dto.precioCosto)
      : defaultUnitCost;

    // Enfoque FIFO (Opción B):
    // Verificamos si ya existían lotes anteriores con stock disponible para este producto
    const lotesPreviosConSaldo = await this.prisma.inventoryLot.count({
      where: {
        productId: id,
        remainingQuantity: { gt: 0 },
      },
    });

    const currentCost = Number(producto.costPrice.amount);
    const currentSale = Number(producto.salePrice.amount);
    const costChanged = Math.abs(finalUnitCost - currentCost) > 0.001;
    const isUnderpriced = currentSale <= finalUnitCost;

    // Solo si NO existen lotes previos con saldo (stock 0), se activa de inmediato el nuevo precio de venta.
    if ((costChanged || isUnderpriced) && lotesPreviosConSaldo === 0) {
      let marginPct = 0.25;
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
        req.user?.sub || 'SISTEMA',
        dto.motivo || `Actualización automática por entrada de lote (Costo: $${finalUnitCost})`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // 1. Cargar datos del producto en BD para resolver tallas exactas
      const pRecord = await tx.product.findUnique({
        where: { id },
        include: {
          stockByTalla: { include: { talla: true } },
          serie: { include: { tallas: true } },
        },
      });

      for (const item of dto.items) {
        if (!item.tallaId || !item.cantidad || item.cantidad <= 0) continue;

        // Determinar número de talla de item.tallaId
        let itemNum: number | null = !isNaN(Number(item.tallaId)) ? Number(item.tallaId) : null;
        if (itemNum === null) {
          const inSerie = pRecord?.serie?.tallas?.find((t) => t.id === item.tallaId);
          if (inSerie?.numero) {
            itemNum = inSerie.numero;
          } else {
            const inStock = pRecord?.stockByTalla?.find((s) => s.tallaId === item.tallaId);
            if (inStock?.talla?.numero) itemNum = inStock.talla.numero;
          }
        }

        // Resolver targetTallaId existente por ID o por número (para sumar al stock existente)
        let resolvedTallaId = item.tallaId;
        const directStock = pRecord?.stockByTalla?.find((s) => s.tallaId === item.tallaId);
        if (directStock) {
          resolvedTallaId = directStock.tallaId;
        } else if (itemNum !== null) {
          const matchStockByNum = pRecord?.stockByTalla?.find((s) => s.talla?.numero === itemNum);
          if (matchStockByNum) {
            resolvedTallaId = matchStockByNum.tallaId;
          } else if (pRecord?.serie?.tallas) {
            const matchSerie = pRecord.serie.tallas.find((t) => t.numero === itemNum);
            if (matchSerie) resolvedTallaId = matchSerie.id;
          }
        }

        // Incrementar físicamente el stock en BD de forma atómica
        await tx.stockByTalla.upsert({
          where: {
            productId_tallaId: {
              productId: id,
              tallaId: resolvedTallaId,
            },
          },
          update: {
            quantity: { increment: item.cantidad },
          },
          create: {
            productId: id,
            tallaId: resolvedTallaId,
            quantity: item.cantidad,
            reservedQuantity: 0,
            minStock: 0,
          },
        });

        // Registrar movimiento de inventario en la transacción
        await tx.stockMovement.create({
          data: {
            productId: id,
            tallaId: resolvedTallaId,
            type: MovimientoTipo.ENTRADA_MERCANCIA,
            quantity: item.cantidad,
            reason: dto.motivo,
            referenceId: dto.referenceId ?? null,
            userId: req.user.sub,
          },
        });

        // Registrar lote FIFO en la transacción
        await this.fifoService.registrarLoteEntrada({
          productId: id,
          tallaId: resolvedTallaId,
          cantidad: item.cantidad,
          precioCosto: finalUnitCost,
          origen: 'MANUAL_ENTRY',
          referenceId: dto.referenceId ?? dto.motivo,
          tx,
        });
      }

      // Si cambió el precio o costo, actualizar datos del producto en BD
      if (costChanged || isUnderpriced) {
        await tx.product.update({
          where: { id },
          data: {
            costPrice: producto.costPrice.amount,
            salePrice: producto.salePrice.amount,
          },
        });

        await this.fifoService.sincronizarHermanosMismoModelo({
          modelId: producto.modelId,
          sourceProductId: id,
          nuevoCosto: finalUnitCost,
          userId: req.user?.sub,
          motivo: dto.motivo || `Sincronización automática por entrada de lote ($${finalUnitCost})`,
          tx,
        });
      }

    });

    return { message: 'Entrada multiformato por serie/lote registrada exitosamente', unitCost: finalUnitCost };
  }

  @Post('productos/:id/salida')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async descontarStock(
    @Param('id') id: string,
    @Body() dto: MovimientoStockDto,
    @Req() req: any,
  ) {
    const command = new DescontarStockCommand(
      id,
      dto.tallaId,
      dto.cantidad,
      dto.motivo,
      dto.referenceId ?? null,
      req.user.sub,
    );
    await this.descontarStockHandler.execute(command);
    return { message: 'Stock descontado exitosamente' };
  }

  @Post('productos/:id/salida-lote')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async descontarStockLote(
    @Param('id') id: string,
    @Body() dto: { items: { tallaId: string; cantidad: number }[]; motivo: string; referenceId?: string },
    @Req() req: any,
  ) {
    if (!dto.items || !Array.isArray(dto.items) || dto.items.length === 0) {
      throw new BadRequestException('El lote de salida debe contener al menos una talla con cantidad.');
    }
    const producto = await this.productoRepository.findById(id);
    if (!producto) {
      throw new NotFoundException(`El producto con ID "${id}" no existe`);
    }

    await this.prisma.$transaction(async (tx) => {
      for (const item of dto.items) {
        if (!item.tallaId || !item.cantidad || item.cantidad <= 0) continue;
        producto.descontarStock(item.tallaId, item.cantidad);
        await tx.stockMovement.create({
          data: {
            productId: id,
            tallaId: item.tallaId,
            type: MovimientoTipo.AJUSTE,
            quantity: -item.cantidad,
            reason: dto.motivo,
            referenceId: dto.referenceId ?? null,
            userId: req.user.sub,
          },
        });

        await this.fifoService.descontarStockFifo({
          productId: id,
          tallaId: item.tallaId,
          cantidad: item.cantidad,
          tx,
        });
      }
      await this.productoRepository.update(producto);
    });

    return { message: 'Salida de stock por serie/lote registrada exitosamente' };
  }

  @Post('transferir-stock')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async transferirStock(@Body() dto: TransferirStockDto, @Req() req: any) {
    const origenTenantId = req.user.tenantId;
    if (!origenTenantId) {
      throw new BadRequestException('No se determinó la sucursal de origen');
    }
    if (origenTenantId === dto.destinoTenantId) {
      throw new BadRequestException('La sucursal de destino debe ser diferente a la sucursal de origen');
    }

    // 1. Validar que la sucursal destino exista y pertenezca a la misma empresa
    const origenTenant = await this.prisma.tenant.findUnique({
      where: { id: origenTenantId },
      include: { businessConfig: true },
    });
    const destinoTenant = await this.prisma.tenant.findUnique({
      where: { id: dto.destinoTenantId },
      include: { businessConfig: true },
    });

    if (!origenTenant || !destinoTenant) {
      throw new NotFoundException('Sucursal de origen o destino no encontrada');
    }

    const origenRuc = origenTenant.businessConfig?.ruc ? this.encryption.decrypt(origenTenant.businessConfig.ruc) : null;
    const destinoRuc = destinoTenant.businessConfig?.ruc ? this.encryption.decrypt(destinoTenant.businessConfig.ruc) : null;

    if (!origenRuc || !destinoRuc || origenRuc !== destinoRuc) {
      throw new BadRequestException('Solo se puede transferir mercadería entre sucursales de la misma empresa');
    }

    // 2. Buscar producto origen y validar stock
    const productoOrigen = await this.prisma.product.findUnique({
      where: { id: dto.productId },
      include: {
        model: true,
        serie: { include: { tallas: true } },
        stockByTalla: { include: { talla: true } },
      },
    });

    if (!productoOrigen) {
      throw new NotFoundException('Producto de origen no encontrado');
    }

    const stockOrigen = productoOrigen.stockByTalla.find((s) => s.tallaId === dto.tallaId);
    if (!stockOrigen || stockOrigen.quantity < dto.cantidad) {
      throw new BadRequestException(
        `Stock insuficiente en ${origenTenant.name}. Disponible: ${stockOrigen?.quantity || 0} pares`,
      );
    }

    const tallaObj = stockOrigen.talla;

    // 3. Ejecutar transacción de transferencia
    await this.prisma.$transaction(async (tx) => {
      // A. Descontar en origen
      await tx.stockByTalla.update({
        where: { id: stockOrigen.id },
        data: { quantity: stockOrigen.quantity - dto.cantidad },
      });

      await tx.stockMovement.create({
        data: {
          productId: productoOrigen.id,
          tallaId: dto.tallaId,
          type: MovimientoTipo.AJUSTE,
          quantity: -dto.cantidad,
          reason: `Despacho hacia ${destinoTenant.name}: ${dto.motivo}`,
          userId: req.user.sub,
        },
      });

      // B. Buscar o crear modelo en destino
      const destSuffix = destinoTenant.id.substring(0, 4).toUpperCase();
      let modeloDestino = await tx.productModel.findFirst({
        where: {
          tenantId: destinoTenant.id,
          name: productoOrigen.model.name,
        },
      });

      if (!modeloDestino) {
        let newBaseCode = `${productoOrigen.model.baseCode}-${destSuffix}`;
        const existeCode = await tx.productModel.findUnique({ where: { baseCode: newBaseCode } });
        if (existeCode) {
          newBaseCode = `${productoOrigen.model.baseCode}-${Math.floor(Math.random() * 899 + 100)}`;
        }

        modeloDestino = await tx.productModel.create({
          data: {
            tenantId: destinoTenant.id,
            baseCode: newBaseCode,
            name: productoOrigen.model.name,
            brand: productoOrigen.model.brand,
            material: productoOrigen.model.material,
            supplierId: productoOrigen.model.supplierId,
          },
        });
      }

      // Buscar o crear producto variante en destino
      let productoDestino = await tx.product.findFirst({
        where: {
          modelId: modeloDestino.id,
          color: productoOrigen.color,
          serieId: productoOrigen.serieId,
        },
      });

      if (!productoDestino) {
        let newProdCode = `${productoOrigen.code}-${destSuffix}`;
        const existeProdCode = await tx.product.findUnique({ where: { code: newProdCode } });
        if (existeProdCode) {
          newProdCode = `${productoOrigen.code}-${Math.floor(Math.random() * 899 + 100)}`;
        }

        productoDestino = await tx.product.create({
          data: {
            modelId: modeloDestino.id,
            code: newProdCode,
            color: productoOrigen.color,
            imageUrl: productoOrigen.imageUrl,
            costPrice: productoOrigen.costPrice,
            salePrice: productoOrigen.salePrice,
            serieId: productoOrigen.serieId,
          },
        });
      }

      // C. Aumentar stock en destino
      const stockDestino = await tx.stockByTalla.findUnique({
        where: {
          productId_tallaId: {
            productId: productoDestino.id,
            tallaId: dto.tallaId,
          },
        },
      });

      if (stockDestino) {
        await tx.stockByTalla.update({
          where: { id: stockDestino.id },
          data: { quantity: stockDestino.quantity + dto.cantidad },
        });
      } else {
        await tx.stockByTalla.create({
          data: {
            productId: productoDestino.id,
            tallaId: dto.tallaId,
            quantity: dto.cantidad,
            reservedQuantity: 0,
            minStock: 0,
          },
        });
      }

      await tx.stockMovement.create({
        data: {
          productId: productoDestino.id,
          tallaId: dto.tallaId,
          type: MovimientoTipo.ENTRADA_MERCANCIA,
          quantity: dto.cantidad,
          reason: `Recepción desde ${origenTenant.name}: ${dto.motivo}`,
          userId: req.user.sub,
        },
      });

      // D. Registro en AuditLog
      await tx.auditLog.create({
        data: {
          tenantId: origenTenantId,
          userId: req.user.sub,
          userEmail: req.user.email,
          userRol: req.user.rol,
          accion: AccionAuditoria.OPERACION_CRITICA,
          entidad: 'Product',
          entidadId: productoOrigen.id,
          detalles: {
            tipoOperacion: 'TRANSFERENCIA_STOCK',
            modelo: productoOrigen.model.name,
            color: productoOrigen.color,
            talla: tallaObj?.numero || 'N/A',
            cantidad: dto.cantidad,
            origen: origenTenant.name,
            destino: destinoTenant.name,
            motivo: dto.motivo,
          },
        },
      });
    });

    return {
      message: `Se transfirieron ${dto.cantidad} pares de ${productoOrigen.model.name} (${productoOrigen.color}) desde ${origenTenant.name} hacia ${destinoTenant.name} exitosamente.`,
    };
  }

  @Post('transferir-stock-lote')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_BODEGUERO)
  async transferirStockLote(@Body() dto: TransferirStockLoteDto, @Req() req: any) {
    const origenTenantId = req.user.tenantId;
    if (!origenTenantId) {
      throw new BadRequestException('No se determinó la sucursal de origen');
    }
    if (origenTenantId === dto.destinoTenantId) {
      throw new BadRequestException('La sucursal de destino debe ser diferente a la sucursal de origen');
    }
    if (!dto.items || !Array.isArray(dto.items) || dto.items.length === 0) {
      throw new BadRequestException('Debe incluir al menos una talla para despachar');
    }

    const itemsValidos = dto.items.filter((i) => i.cantidad > 0);
    if (itemsValidos.length === 0) {
      throw new BadRequestException('La cantidad total a despachar debe ser mayor a 0');
    }

    const origenTenant = await this.prisma.tenant.findUnique({
      where: { id: origenTenantId },
      include: { businessConfig: true },
    });
    const destinoTenant = await this.prisma.tenant.findUnique({
      where: { id: dto.destinoTenantId },
      include: { businessConfig: true },
    });

    if (!origenTenant || !destinoTenant) {
      throw new NotFoundException('Sucursal de origen o destino no encontrada');
    }

    const origenRuc = origenTenant.businessConfig?.ruc ? this.encryption.decrypt(origenTenant.businessConfig.ruc) : null;
    const destinoRuc = destinoTenant.businessConfig?.ruc ? this.encryption.decrypt(destinoTenant.businessConfig.ruc) : null;

    if (!origenRuc || !destinoRuc || origenRuc !== destinoRuc) {
      throw new BadRequestException('Solo se puede transferir mercadería entre sucursales de la misma empresa');
    }

    const productoOrigen = await this.prisma.product.findUnique({
      where: { id: dto.productId },
      include: {
        model: true,
        serie: { include: { tallas: true } },
        stockByTalla: { include: { talla: true } },
      },
    });

    if (!productoOrigen) {
      throw new NotFoundException('Producto de origen no encontrado');
    }

    // Validar stock para todas las tallas
    for (const item of itemsValidos) {
      const stockOrigen = productoOrigen.stockByTalla.find((s) => s.tallaId === item.tallaId);
      if (!stockOrigen || stockOrigen.quantity < item.cantidad) {
        const numTalla = stockOrigen?.talla?.numero || 'N/A';
        throw new BadRequestException(
          `Stock insuficiente en Talla ${numTalla}. Disponible: ${stockOrigen?.quantity || 0} pares`,
        );
      }

    }

    // Ejecutar transacción atómica
    await this.prisma.$transaction(async (tx) => {
      // Buscar o crear modelo en destino
      const destSuffix = destinoTenant.id.substring(0, 4).toUpperCase();
      let modeloDestino = await tx.productModel.findFirst({
        where: {
          tenantId: destinoTenant.id,
          name: productoOrigen.model.name,
        },
      });

      if (!modeloDestino) {
        let newBaseCode = `${productoOrigen.model.baseCode}-${destSuffix}`;
        const existeCode = await tx.productModel.findUnique({ where: { baseCode: newBaseCode } });
        if (existeCode) {
          newBaseCode = `${productoOrigen.model.baseCode}-${Math.floor(Math.random() * 899 + 100)}`;
        }

        modeloDestino = await tx.productModel.create({
          data: {
            tenantId: destinoTenant.id,
            baseCode: newBaseCode,
            name: productoOrigen.model.name,
            brand: productoOrigen.model.brand,
            material: productoOrigen.model.material,
            supplierId: productoOrigen.model.supplierId,
          },
        });
      }

      // Buscar o crear producto variante en destino
      let productoDestino = await tx.product.findFirst({
        where: {
          modelId: modeloDestino.id,
          color: productoOrigen.color,
          serieId: productoOrigen.serieId,
        },
      });

      if (!productoDestino) {
        let newProdCode = `${productoOrigen.code}-${destSuffix}`;
        const existeProdCode = await tx.product.findUnique({ where: { code: newProdCode } });
        if (existeProdCode) {
          newProdCode = `${productoOrigen.code}-${Math.floor(Math.random() * 899 + 100)}`;
        }

        productoDestino = await tx.product.create({
          data: {
            modelId: modeloDestino.id,
            code: newProdCode,
            color: productoOrigen.color,
            imageUrl: productoOrigen.imageUrl,
            costPrice: productoOrigen.costPrice,
            salePrice: productoOrigen.salePrice,
            serieId: productoOrigen.serieId,
          },
        });
      }

      for (const item of itemsValidos) {
        const stockOrigen = productoOrigen.stockByTalla.find((s) => s.tallaId === item.tallaId)!;

        // Descontar en origen
        await tx.stockByTalla.update({
          where: { id: stockOrigen.id },
          data: { quantity: stockOrigen.quantity - item.cantidad },
        });

        await tx.stockMovement.create({
          data: {
            productId: productoOrigen.id,
            tallaId: item.tallaId,
            type: MovimientoTipo.AJUSTE,
            quantity: -item.cantidad,
            reason: `Despacho hacia ${destinoTenant.name}: ${dto.motivo}`,
            userId: req.user.sub,
          },
        });

        // Aumentar en destino
        const stockDestino = await tx.stockByTalla.findUnique({
          where: {
            productId_tallaId: {
              productId: productoDestino.id,
              tallaId: item.tallaId,
            },
          },
        });

        if (stockDestino) {
          await tx.stockByTalla.update({
            where: { id: stockDestino.id },
            data: { quantity: stockDestino.quantity + item.cantidad },
          });
        } else {
          await tx.stockByTalla.create({
            data: {
              productId: productoDestino.id,
              tallaId: item.tallaId,
              quantity: item.cantidad,
              reservedQuantity: 0,
              minStock: 0,
            },
          });
        }

        await tx.stockMovement.create({
          data: {
            productId: productoDestino.id,
            tallaId: item.tallaId,
            type: MovimientoTipo.ENTRADA_MERCANCIA,
            quantity: item.cantidad,
            reason: `Recepción desde ${origenTenant.name}: ${dto.motivo}`,
            userId: req.user.sub,
          },
        });
      }

      const totalPares = itemsValidos.reduce((acc, i) => acc + i.cantidad, 0);
      await tx.auditLog.create({
        data: {
          tenantId: origenTenantId,
          userId: req.user.sub,
          userEmail: req.user.email,
          userRol: req.user.rol,
          accion: AccionAuditoria.OPERACION_CRITICA,
          entidad: 'Product',
          entidadId: productoOrigen.id,
          detalles: {
            tipoOperacion: 'TRANSFERENCIA_STOCK_LOTE',
            modelo: productoOrigen.model.name,
            color: productoOrigen.color,
            totalPares,
            items: itemsValidos.map((i) => ({ tallaId: i.tallaId, cantidad: i.cantidad })),
            origen: origenTenant.name,
            destino: destinoTenant.name,
            motivo: dto.motivo,
          } as any,
        },
      });
    });

    const totalPares = itemsValidos.reduce((acc, i) => acc + i.cantidad, 0);
    return {
      ok: true,
      message: `Se despacharon ${totalPares} pares de ${productoOrigen.model.name} (${productoOrigen.color}) desde ${origenTenant.name} hacia ${destinoTenant.name} exitosamente.`,
    };
  }

  @Patch('modelos/:id/toggle')
  @Roles(Rol.ROL_ADMIN)
  async toggleModelo(@Param('id') id: string) {
    const model = await this.prisma.productModel.findUnique({ where: { id } });
    if (!model) throw new NotFoundException(`Modelo con ID ${id} no encontrado`);
    const nuevoEstado = !model.active;

    await this.prisma.$transaction([
      this.prisma.productModel.update({
        where: { id },
        data: { active: nuevoEstado },
      }),
      this.prisma.product.updateMany({
        where: { modelId: id },
        data: { active: nuevoEstado },
      }),
    ]);

    return { active: nuevoEstado, message: `Modelo ${nuevoEstado ? 'habilitado' : 'deshabilitado'} exitosamente` };
  }

  @Patch('productos/:id/toggle')
  @Roles(Rol.ROL_ADMIN)
  async toggleProducto(@Param('id') id: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException(`Producto con ID ${id} no encontrado`);
    const nuevoEstado = !product.active;

    await this.prisma.product.update({
      where: { id },
      data: { active: nuevoEstado },
    });

    return { active: nuevoEstado, message: `Variante ${nuevoEstado ? 'habilitada' : 'deshabilitada'} exitosamente` };
  }

  @Put('modelos/:id')
  @Roles(Rol.ROL_ADMIN)
  async actualizarModelo(
    @Param('id') id: string,
    @Body() dto: ActualizarModeloDto,
  ) {
    const model = await this.prisma.productModel.findUnique({ where: { id } });
    if (!model) throw new NotFoundException(`Modelo con ID ${id} no encontrado`);

    let finalSupplierId = dto.supplierId !== undefined ? dto.supplierId : model.supplierId;
    let finalAlternates: string[] | undefined = undefined;

    if (dto.alternateSupplierIds !== undefined || (dto.supplierId !== undefined && dto.supplierId !== model.supplierId)) {
      const baseAlternates = dto.alternateSupplierIds !== undefined ? dto.alternateSupplierIds : (model.alternateSupplierIds || []);
      let cleanAlternates = [...baseAlternates];

      // Si el proveedor principal cambió y había uno anterior válido que no es el nuevo,
      // el principal anterior pasa automáticamente a ser secundario (alterno) para no perderlo
      if (dto.supplierId !== undefined && dto.supplierId !== model.supplierId) {
        if (model.supplierId && model.supplierId !== dto.supplierId && !cleanAlternates.includes(model.supplierId)) {
          cleanAlternates.push(model.supplierId);
        }
      }

      // El nuevo principal NUNCA debe estar duplicado en la lista de secundarios
      if (finalSupplierId) {
        cleanAlternates = cleanAlternates.filter(supId => supId !== finalSupplierId);
      }

      finalAlternates = Array.from(new Set(cleanAlternates.filter(Boolean)));
    }

    const updated = await this.prisma.productModel.update({
      where: { id },
      data: {
        ...(dto.name && { name: dto.name }),
        ...(dto.brand && { brand: dto.brand }),
        ...(dto.material !== undefined && { material: dto.material }),
        ...(dto.baseCode && { baseCode: dto.baseCode }),
        ...(dto.supplierId !== undefined && { supplierId: dto.supplierId }),
        ...(finalAlternates !== undefined
          ? { alternateSupplierIds: finalAlternates }
          : dto.alternateSupplierIds !== undefined
            ? { alternateSupplierIds: dto.alternateSupplierIds }
            : {}),
      },
    });

    // FASE 2: Propagación de series a los colores del modelo PARA ESTE PROVEEDOR
    if (dto.serieIds && dto.serieIds.length > 0) {
      // 1. Obtener todas las variantes existentes del modelo (ordenadas por más recientes)
      const existingProducts = await this.prisma.product.findMany({
        where: { modelId: id },
        include: { stockByTalla: true, serie: true },
        orderBy: { updatedAt: 'desc' },
      });

      // Productos que pertenecen exclusivamente a este proveedor específico en este modelo
      const prodsDeEsteProveedor = existingProducts.filter((p) => {
        if (finalSupplierId) {
          return p.supplierId === finalSupplierId || (!p.supplierId && finalSupplierId === model.supplierId);
        } else {
          return !p.supplierId || p.supplierId === model.supplierId;
        }
      });

      // 2. Extraer colores únicos y resolver la foto: primero foto propia de este taller; si no tiene, heredar la foto del modelo
      const allUniqueColors = new Set<string>();
      existingProducts.forEach((p) => allUniqueColors.add(p.color.trim()));
      prodsDeEsteProveedor.forEach((p) => allUniqueColors.add(p.color.trim()));

      const colorMap = new Map<string, { imageUrl: string | null }>();
      for (const cClean of allUniqueColors) {
        const supProdWithImg = prodsDeEsteProveedor.find(
          (p) => p.color.trim().toLowerCase() === cClean.toLowerCase() && p.imageUrl,
        );
        const modelProdWithImg = existingProducts.find(
          (p) => p.color.trim().toLowerCase() === cClean.toLowerCase() && p.imageUrl,
        );
        const resolvedImg = supProdWithImg?.imageUrl || modelProdWithImg?.imageUrl || null;
        colorMap.set(cClean, { imageUrl: resolvedImg });
      }

      // 3. Cargar las configuraciones de series seleccionadas
      const seriesConfigs = await this.prisma.seriesConfig.findMany({
        where: { id: { in: dto.serieIds } },
        include: { tallas: { orderBy: { numero: 'asc' } } },
      });

      // 4. Determinar sigla del proveedor asignado
      let supplierSigla = '';
      if (finalSupplierId) {
        const sup = await this.prisma.supplier.findUnique({
          where: { id: finalSupplierId },
          select: { razonSocial: true },
        });
        if (sup) {
          supplierSigla = generarSiglaProveedor(sup.razonSocial);
        }
      }

      // 5. Bucle transaccional: Para CADA color del modelo, asegurar que existan las series de ESTE proveedor
      for (const [colorName, colorData] of colorMap.entries()) {
        for (const serieConfig of seriesConfigs) {
          const serieVO = Serie.create(serieConfig.nombre);
          const seriePrices = dto.seriesPrices?.[serieConfig.id];
          const varianteConPrecio = prodsDeEsteProveedor.find(
            (p) => p.serieId === serieConfig.id && Number(p.costPrice) > 0,
          );
          const fallbackCost = varianteConPrecio ? Number(varianteConPrecio.costPrice) : 10;
          const fallbackSale = varianteConPrecio ? Number(varianteConPrecio.salePrice) : 13;

          const rawCost = seriePrices?.costPrice ?? fallbackCost;
          const rawSale = seriePrices?.salePrice ?? fallbackSale;
          const costVal = rawCost > 0 ? rawCost : fallbackCost > 0 ? fallbackCost : 10;
          const saleVal = rawSale > 0 ? rawSale : fallbackSale > 0 ? fallbackSale : 13;

          // Función auxiliar para extraer categoría canónica base (ADULTO, JUVENIL, etc.)
          const getBaseCat = (nombre: string) => {
            const up = (nombre || '').toUpperCase().trim();
            for (const cat of ['ADULTO', 'JUVENIL', 'NINO_PEQUENO_A', 'NINO', 'BEBE', 'TALLA_GRANDE']) {
              if (up.startsWith(cat)) return cat;
            }
            return up;
          };
          const targetCat = getBaseCat(serieConfig.nombre);

          // Buscar si este color ya tiene variante con esta serie o con la misma categoría PARA ESTE PROVEEDOR
          const candidatos = prodsDeEsteProveedor.filter(
            (p) =>
              p.color.trim().toLowerCase() === colorName.toLowerCase() &&
              (p.serieId === serieConfig.id ||
                (p.serie && p.serie.nombre === serieConfig.nombre) ||
                (p.serie && getBaseCat(p.serie.nombre) === targetCat)),
          );
          candidatos.sort((a, b) => {
            const sA = (a.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
            const sB = (b.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
            if (sB !== sA) return sB - sA;
            // Si ambas tienen igual stock, preferir código limpio original sin sufijo secuencial (-002, -003...)
            const aHasSeq = /-\d{3}$/.test(a.code);
            const bHasSeq = /-\d{3}$/.test(b.code);
            if (aHasSeq && !bHasSeq) return 1;
            if (!aHasSeq && bHasSeq) return -1;
            return a.code.localeCompare(b.code);
          });
          const prodExistente = candidatos[0];

          // Limpiar duplicados vacíos si existieran (ej. variantes -002 residuales con 0 stock)
          if (candidatos.length > 1) {
            for (const dup of candidatos.slice(1)) {
              const dStk = (dup.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
              if (dStk === 0) {
                try {
                  await this.prisma.stockByTalla.deleteMany({ where: { productId: dup.id } });
                  await this.prisma.product.delete({ where: { id: dup.id } });
                  this.logger.log(`Variante duplicada vacía eliminada: ${dup.code}`);
                } catch (_) { }
              }
            }
          }

          const customTallaIds = dto.customTallas?.[serieConfig.id];
          const tallasValidas = (customTallaIds && customTallaIds.length > 0)
            ? (serieConfig.tallas || []).filter(t => customTallaIds.includes(t.id))
            : (serieConfig.tallas || []);
          const validTallaIds = new Set(tallasValidas.map(t => t.id));

          if (prodExistente) {
            // Actualizar precios, serie asignada y proveedor en la variante existente
            await this.prisma.product.update({
              where: { id: prodExistente.id },
              data: {
                active: true,
                serieId: serieConfig.id,
                ...(seriePrices && {
                  costPrice: costVal,
                  salePrice: saleVal,
                }),
                ...(finalSupplierId !== undefined && { supplierId: finalSupplierId }),
                ...((!prodExistente.imageUrl && colorData.imageUrl) && { imageUrl: colorData.imageUrl }),
              },
            });
            prodExistente.serieId = serieConfig.id;
            if (!prodExistente.imageUrl && colorData.imageUrl) {
              prodExistente.imageUrl = colorData.imageUrl;
            }

            // Asegurar que existan las tallas válidas de la serie, PRESERVANDO el stock físico real existente
            for (const t of tallasValidas) {
              await this.prisma.stockByTalla.upsert({
                where: {
                  productId_tallaId: {
                    productId: prodExistente.id,
                    tallaId: t.id,
                  },
                },
                update: {}, // Preserva el stock físico existente en bodega
                create: {
                  productId: prodExistente.id,
                  tallaId: t.id,
                  quantity: 0,
                  reservedQuantity: 0,
                  minStock: 0,
                },
              });
            }

            // Si se personalizaron tallas, remover las que NO fueron seleccionadas (si tienen 0 stock)
            if (customTallaIds && customTallaIds.length > 0 && validTallaIds.size > 0) {
              try {
                await this.prisma.stockByTalla.deleteMany({
                  where: {
                    productId: prodExistente.id,
                    tallaId: { notIn: Array.from(validTallaIds) },
                    quantity: 0,
                    reservedQuantity: 0,
                  },
                });
              } catch (_) { }
            }
          } else {
            // NO EXISTÍA: Crear la variante para este color, esta serie y este proveedor
            const colorClean = colorName.trim();
            const colorSuffix = colorClean.substring(0, 3).toUpperCase();
            const serieSuffix = serieConfig.nombre.substring(0, 3).toUpperCase();
            const siglaSuffix = supplierSigla ? `-${supplierSigla}` : '';
            let code = `${updated.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}`;

            // Evitar colisión de código con secuencial limpio
            const existeCodigo = await this.productoRepository.findByCodigo(code);
            if (existeCodigo) {
              let counter = 2;
              let candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
              while (await this.productoRepository.findByCodigo(candidateCode)) {
                counter++;
                candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
              }
              code = candidateCode;
            }

            // Estructurar tallas de la serie
            const stockPorTallaList: StockPorTalla[] = [];

            if (customTallaIds !== undefined && customTallaIds !== null) {
              const tallaCountMap = new Map<string, number>();
              for (const tid of customTallaIds) {
                tallaCountMap.set(tid, (tallaCountMap.get(tid) || 0) + 1);
              }
              for (const tallaConfig of serieConfig.tallas) {
                const count = tallaCountMap.get(tallaConfig.id) || 0;
                if (customTallaIds.length > 0 && count === 0) continue;
                Talla.create(tallaConfig.numero, serieVO);
                stockPorTallaList.push(
                  StockPorTalla.create(tallaConfig.id, 0, 0, 0),
                );
              }
            } else {
              for (const talla of serieConfig.tallas) {
                Talla.create(talla.numero, serieVO);
                stockPorTallaList.push(
                  StockPorTalla.create(talla.id, 0, 0, 0),
                );
              }
            }

            const nuevoProductoId = crypto.randomUUID();
            const nuevoProducto = Producto.crear(
              nuevoProductoId,
              id,
              code,
              colorClean,
              colorData.imageUrl ?? null,
              Money.create(costVal),
              Money.create(saleVal),
              serieVO,
              stockPorTallaList,
              finalSupplierId || null,
            );

            await this.productoRepository.save(nuevoProducto);
            const createdRecord = {
              id: nuevoProductoId,
              color: colorClean,
              serieId: serieConfig.id,
              supplierId: finalSupplierId || null,
              imageUrl: colorData.imageUrl ?? null,
              costPrice: costVal as any,
              salePrice: saleVal as any,
              active: true,
              stockByTalla: [],
            } as any;
            existingProducts.push(createdRecord);
            prodsDeEsteProveedor.push(createdRecord);
          }
        }
      }

      // 6. Desactivar o purgar variantes cuyas series fueron desmarcadas SOLO para este proveedor
      const unselectedProducts = prodsDeEsteProveedor.filter(
        (p) => p.serieId && !dto.serieIds!.includes(p.serieId),
      );
      for (const unp of unselectedProducts) {
        const stk = (unp.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
        // Si no tiene stock y es un duplicado residual (ej. sufijo -002 o ya inactivo), eliminarlo
        if (stk === 0 && (/-\d{3}$/.test(unp.code) || !unp.active)) {
          try {
            await this.prisma.stockByTalla.deleteMany({ where: { productId: unp.id } });
            await this.prisma.product.delete({ where: { id: unp.id } });
            this.logger.log(`Variante residual vacía eliminada: ${unp.code}`);
            continue;
          } catch (_) { }
        }
        await this.prisma.product.update({
          where: { id: unp.id },
          data: { active: false },
        });
      }
    }

    return { message: 'Modelo y series sincronizados exitosamente en todos los colores', model: updated };
  }

  @Put('modelos/:id/proveedor-series')
  @Roles(Rol.ROL_ADMIN)
  async actualizarSeriesProveedor(
    @Param('id') modelId: string,
    @Body()
    dto: {
      supplierId: string | null;
      serieIds: string[];
      seriesPrices: Record<string, { costPrice: number; salePrice: number }>;
      customTallas?: Record<string, string[]>;
    },
  ) {
    const model = await this.prisma.productModel.findUnique({
      where: { id: modelId },
      include: {
        products: {
          include: { stockByTalla: true, serie: true },
        },
      },
    });
    if (!model) throw new NotFoundException(`Modelo con ID ${modelId} no encontrado`);

    const targetSupplierId = dto.supplierId || null;

    // Sigla del proveedor para la nomenclatura de códigos
    let supplierSigla = '';
    if (targetSupplierId) {
      const sup = await this.prisma.supplier.findUnique({
        where: { id: targetSupplierId },
        select: { razonSocial: true },
      });
      if (sup) {
        supplierSigla = generarSiglaProveedor(sup.razonSocial);
      }
    }

    // Productos que pertenecen a este proveedor específico en este modelo
    const prodsProveedor = model.products.filter(p => {
      if (targetSupplierId) {
        if (p.supplierId === targetSupplierId) return true;
        if (p.supplierId && p.supplierId !== targetSupplierId) return false;
        if (supplierSigla && p.code.includes(`-${supplierSigla}`)) return true;
        return !p.supplierId && targetSupplierId === model.supplierId;
      } else {
        return !p.supplierId || p.supplierId === model.supplierId;
      }
    });

    // Colores únicos que maneja este proveedor en este modelo (o todos los colores del modelo si aún no tenía)
    const colorMap = new Map<string, { imageUrl: string | null }>();
    if (prodsProveedor.length > 0) {
      for (const p of prodsProveedor) {
        const cClean = p.color.trim();
        if (!colorMap.has(cClean)) {
          colorMap.set(cClean, { imageUrl: p.imageUrl });
        }
      }
    } else {
      for (const p of model.products) {
        const cClean = p.color.trim();
        if (!colorMap.has(cClean)) {
          colorMap.set(cClean, { imageUrl: p.imageUrl });
        }
      }
    }

    const activeSerieIds = dto.serieIds || [];
    const seriesConfigs = await this.prisma.seriesConfig.findMany({
      where: { id: { in: activeSerieIds } },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });

    // 1. ACTIVAR / ACTUALIZAR / CREAR las series seleccionadas en TODOS los colores de este proveedor
    for (const [colorName, colorData] of colorMap.entries()) {
      for (const serieConfig of seriesConfigs) {
        const seriePrices = dto.seriesPrices?.[serieConfig.id];
        const costVal = seriePrices?.costPrice && seriePrices.costPrice > 0 ? seriePrices.costPrice : 10;
        const saleVal = seriePrices?.salePrice && seriePrices.salePrice > 0 ? seriePrices.salePrice : 13;

        const candidatos = prodsProveedor.filter(
          p =>
            p.color.trim().toLowerCase() === colorName.toLowerCase() &&
            (p.serieId === serieConfig.id || (p.serie && p.serie.nombre === serieConfig.nombre)),
        );
        // Si hay varios candidatos por sincronizaciones anteriores, preferir el que tenga stock físico real
        candidatos.sort((a, b) => {
          const sA = (a.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
          const sB = (b.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
          return sB - sA;
        });
        const prodExistente = candidatos[0];

        // Limpiar duplicados vacíos si existieran
        if (candidatos.length > 1) {
          for (const dup of candidatos.slice(1)) {
            const dStk = (dup.stockByTalla || []).reduce((acc: number, s: any) => acc + (s.quantity || 0), 0);
            if (dStk === 0) {
              try {
                await this.prisma.stockByTalla.deleteMany({ where: { productId: dup.id } });
                await this.prisma.product.delete({ where: { id: dup.id } });
              } catch (_) { }
            }
          }
        }

        const customIds = dto.customTallas?.[serieConfig.id];
        const tallasValidas = (customIds && customIds.length > 0)
          ? (serieConfig.tallas || []).filter(t => customIds.includes(t.id))
          : (serieConfig.tallas || []);
        const validTallaIds = new Set(tallasValidas.map(t => t.id));

        if (prodExistente) {
          // Ya existía: asegurar que esté activo y actualizar precios
          await this.prisma.product.update({
            where: { id: prodExistente.id },
            data: {
              active: true,
              serieId: serieConfig.id,
              costPrice: costVal,
              salePrice: saleVal,
              ...(targetSupplierId && { supplierId: targetSupplierId }),
            },
          });

          // Asegurar que existan las tallas válidas de la serie, PRESERVANDO el stock físico real existente
          for (const t of tallasValidas) {
            await this.prisma.stockByTalla.upsert({
              where: {
                productId_tallaId: {
                  productId: prodExistente.id,
                  tallaId: t.id,
                },
              },
              update: {}, // Preserva el stock físico existente en bodega
              create: {
                productId: prodExistente.id,
                tallaId: t.id,
                quantity: 0,
                reservedQuantity: 0,
                minStock: 0,
              },
            });
          }

          // Si se personalizaron tallas, remover las que NO fueron seleccionadas (si tienen 0 stock)
          if (customIds && customIds.length > 0 && validTallaIds.size > 0) {
            try {
              await this.prisma.stockByTalla.deleteMany({
                where: {
                  productId: prodExistente.id,
                  tallaId: { notIn: Array.from(validTallaIds) },
                  quantity: 0,
                  reservedQuantity: 0,
                },
              });
            } catch (_) { }
          }
        } else {
          // No existía para este color y proveedor: crear variante con stock inicial en 0
          const colorClean = colorName.trim();
          const colorSuffix = colorClean.substring(0, 3).toUpperCase();
          const serieSuffix = serieConfig.nombre.substring(0, 3).toUpperCase();
          const siglaSuffix = supplierSigla ? `-${supplierSigla}` : '';
          let code = `${model.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}`;

          let counter = 2;
          while (await this.prisma.product.findUnique({ where: { code } })) {
            code = `${model.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}-${String(counter).padStart(3, '0')}`;
            counter++;
          }

          const tallasToCreate = tallasValidas.map((t: any) => ({
            tallaId: t.id,
            quantity: 0,
            reservedQuantity: 0,
            minStock: 0,
          }));

          const nuevoProd = await this.prisma.product.create({
            data: {
              modelId: model.id,
              code,
              color: colorClean,
              imageUrl: colorData.imageUrl ?? null,
              costPrice: costVal,
              salePrice: saleVal,
              serieId: serieConfig.id,
              supplierId: targetSupplierId,
              active: true,
              stockByTalla: {
                create: tallasToCreate,
              },
            },
          });
          prodsProveedor.push(nuevoProd as any);
        }
      }

    }

    // 2. DESACTIVAR o ELIMINAR (si tienen 0 stock) las series que se apagaron para este proveedor
    const prodsADesactivar = prodsProveedor.filter(
      p => !activeSerieIds.includes(p.serieId),
    );

    for (const p of prodsADesactivar) {
      const totalStock = (p.stockByTalla || []).reduce(
        (sum, s) => sum + (s.quantity || 0),
        0,
      );

      if (totalStock === 0) {
        try {
          await this.prisma.stockByTalla.deleteMany({ where: { productId: p.id } });
          await this.prisma.product.delete({ where: { id: p.id } });
        } catch (err) {
          await this.prisma.product.update({
            where: { id: p.id },
            data: { active: false },
          });
        }
      } else {
        await this.prisma.product.update({
          where: { id: p.id },
          data: { active: false },
        });
      }

    }

    return {
      message: 'Series y precios del proveedor actualizados exitosamente en todos los colores',
    };
  }

  @Post('modelos/:id/sincronizar-series')
  @Roles(Rol.ROL_ADMIN)
  async sincronizarSeriesModelo(@Param('id') id: string) {
    const model = await this.prisma.productModel.findUnique({
      where: { id },
      include: {
        products: {
          include: { stockByTalla: true },
        },
      },
    });
    if (!model) throw new NotFoundException(`Modelo con ID ${id} no encontrado`);

    // Obtener todas las series distintas registradas en cualquiera de los productos del modelo
    const allSerieIds = Array.from(
      new Set(model.products.map((p) => p.serieId).filter(Boolean)),
    );

    if (allSerieIds.length === 0) {
      return { message: 'El modelo no tiene series registradas para sincronizar.', creados: 0 };
    }

    const seriesConfigs = await this.prisma.seriesConfig.findMany({
      where: { id: { in: allSerieIds } },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });

    // Extraer todos los colores únicos
    const colorMap = new Map<string, { imageUrl: string | null }>();
    for (const p of model.products) {
      const cClean = p.color.trim();
      if (!colorMap.has(cClean)) {
        colorMap.set(cClean, { imageUrl: p.imageUrl });
      }

    }

    let supplierSigla = '';
    if (model.supplierId) {
      const sup = await this.prisma.supplier.findUnique({
        where: { id: model.supplierId },
        select: { razonSocial: true },
      });
      if (sup) {
        supplierSigla = generarSiglaProveedor(sup.razonSocial);
      }

    }

    let nuevosCreados = 0;

    for (const [colorName, colorData] of colorMap.entries()) {
      for (const serieConfig of seriesConfigs) {
        const prodExistente = model.products.find(
          (p) =>
            p.color.trim().toLowerCase() === colorName.toLowerCase() &&
            p.serieId === serieConfig.id,
        );

        if (!prodExistente) {
          const serieVO = Serie.create(serieConfig.nombre);
          const varianteConPrecio = model.products.find(
            (p) => p.serieId === serieConfig.id && Number(p.costPrice) > 0,
          );
          const costVal = varianteConPrecio ? Number(varianteConPrecio.costPrice) : 10;
          const saleVal = varianteConPrecio ? Number(varianteConPrecio.salePrice) : 13;

          const colorClean = colorName.trim();
          const colorSuffix = colorClean.substring(0, 3).toUpperCase();
          const serieSuffix = serieConfig.nombre.substring(0, 3).toUpperCase();
          const siglaSuffix = supplierSigla ? `-${supplierSigla}` : '';
          let code = `${model.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}`;

          const existeCodigo = await this.productoRepository.findByCodigo(code);
          if (existeCodigo) {
            let counter = 2;
            let candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
            while (await this.productoRepository.findByCodigo(candidateCode)) {
              counter++;
              candidateCode = `${code}-${String(counter).padStart(3, '0')}`;
            }
            code = candidateCode;
          }

          const stockPorTallaList: StockPorTalla[] = [];
          for (const talla of serieConfig.tallas) {
            Talla.create(talla.numero, serieVO);
            stockPorTallaList.push(StockPorTalla.create(talla.id, 0, 0, 0));
          }

          const nuevoProductoId = crypto.randomUUID();
          const nuevoProducto = Producto.crear(
            nuevoProductoId,
            id,
            code,
            colorClean,
            colorData.imageUrl ?? null,
            Money.create(costVal),
            Money.create(saleVal),
            serieVO,
            stockPorTallaList,
            model.supplierId || null,
          );

          await this.productoRepository.save(nuevoProducto);
          model.products.push({
            id: nuevoProductoId,
            color: colorClean,
            serieId: serieConfig.id,
            supplierId: model.supplierId,
            costPrice: costVal as any,
            salePrice: saleVal as any,
          } as any);
          nuevosCreados++;
        }
      }

    }

    return {
      message: `Se sincronizaron ${nuevosCreados} series faltantes en todos los colores del modelo.`,
      creados: nuevosCreados,
    };
  }

  @Put('productos/:id')
  @Roles(Rol.ROL_ADMIN)
  async actualizarProducto(
    @Param('id') id: string,
    @Body() dto: ActualizarProductoDto,
    @Req() req: any,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { stockByTalla: true },
    });
    if (!product) throw new NotFoundException(`Producto con ID ${id} no encontrado`);

    const isImageUpdating = dto.imageUrl !== undefined;
    const oldImageUrl = product.imageUrl;
    const newImageUrl = dto.imageUrl;
    const newColorName = dto.color ? dto.color.trim() : undefined;
    const isColorUpdating = Boolean(newColorName && newColorName.toLowerCase() !== product.color.trim().toLowerCase());

    // Si cambió de imagen y la anterior era de Cloudinary, verificar si algún OTRO producto fuera de este modelo y color la está usando antes de borrar
    if (isImageUpdating && oldImageUrl && oldImageUrl !== newImageUrl && oldImageUrl.includes('cloudinary.com')) {
      const otherUsing = await this.prisma.product.findFirst({
        where: {
          imageUrl: oldImageUrl,
          id: { not: product.id },
          NOT: {
            modelId: product.modelId,
            color: { equals: product.color, mode: 'insensitive' },
          },
        },
      });
      if (!otherUsing) {
        await this.cloudinaryService.deleteImage(oldImageUrl).catch(() => null);
      }

    }

    await this.prisma.$transaction(async (tx) => {
      const targetSerieId = dto.serieId || product.serieId;
      const newCost = dto.costPrice !== undefined ? dto.costPrice : Number(product.costPrice);
      const newSale = dto.salePrice !== undefined ? dto.salePrice : Number(product.salePrice);
      const prevCost = Number(product.costPrice);
      const prevSale = Number(product.salePrice);

      const priceChanged = Math.abs(newCost - prevCost) > 0.001 || Math.abs(newSale - prevSale) > 0.001;

      if (priceChanged) {
        await tx.priceHistory.create({
          data: {
            productId: id,
            previousCostPrice: prevCost,
            previousSalePrice: prevSale,
            newCostPrice: newCost,
            newSalePrice: newSale,
            changedById: req.user?.userId || req.user?.id || 'SISTEMA',
            reason: dto.motivoCambioPrecio || (newCost !== prevCost ? 'Ajuste de costo de entrega del taller' : 'Ajuste de precio de venta'),
          },
        });
      }

      // Sincronizar automáticamente en todas las variantes del mismo modelo, misma serie y mismo proveedor
      const targetSup = dto.supplierId !== undefined ? dto.supplierId : product.supplierId;
      if (priceChanged || dto.costPrice !== undefined || dto.salePrice !== undefined) {
        await this.sincronizarPreciosMismoModeloYProveedor(
          tx,
          id,
          product.modelId,
          targetSerieId,
          targetSup,
          newCost,
          newSale,
          req.user?.userId || req.user?.id || 'SISTEMA',
          dto.motivoCambioPrecio,
        );
      }

      // ── Sincronizar código de variante con el proveedor y serie actuales ──
      const targetColor = newColorName || product.color;
      let newVariantCode = product.code;

      let supplierSigla = '';
      if (targetSup) {
        const sup = await tx.supplier.findUnique({
          where: { id: targetSup },
          select: { razonSocial: true },
        });
        if (sup?.razonSocial) {
          supplierSigla = generarSiglaProveedor(sup.razonSocial);
        }
      }

      const parentModel = product.modelId
        ? await tx.productModel.findUnique({
          where: { id: product.modelId },
          select: { baseCode: true, supplierId: true },
        })
        : null;

      if (!supplierSigla && parentModel?.supplierId) {
        const parentSup = await tx.supplier.findUnique({
          where: { id: parentModel.supplierId },
          select: { razonSocial: true },
        });
        if (parentSup?.razonSocial) {
          supplierSigla = generarSiglaProveedor(parentSup.razonSocial);
        }
      }

      const serieRecord = targetSerieId
        ? await tx.seriesConfig.findUnique({
          where: { id: targetSerieId },
          select: { nombre: true },
        })
        : null;

      if (parentModel?.baseCode && targetColor && serieRecord?.nombre) {
        const colorClean = formatearColorEstandar(targetColor);
        const colorSuffix = colorClean.substring(0, 3).toUpperCase();
        const serieSuffix = serieRecord.nombre.substring(0, 3).toUpperCase();
        const siglaSuffix = supplierSigla ? `-${supplierSigla}` : '';
        const baseVariantCode = `${parentModel.baseCode}-${colorSuffix}-${serieSuffix}${siglaSuffix}`;

        const currentPrefix = product.code.replace(/-\d{3}$/, '');
        if (currentPrefix !== baseVariantCode) {
          let candidate = baseVariantCode;
          const existe = await tx.product.findFirst({
            where: { code: candidate, id: { not: id } },
          });
          if (existe) {
            let counter = 2;
            candidate = `${baseVariantCode}-${String(counter).padStart(3, '0')}`;
            while (await tx.product.findFirst({ where: { code: candidate, id: { not: id } } })) {
              counter++;
              candidate = `${baseVariantCode}-${String(counter).padStart(3, '0')}`;
            }
          }
          newVariantCode = candidate;
        }
      }

      await tx.product.update({
        where: { id },
        data: {
          ...(newColorName && { color: newColorName }),
          ...(newVariantCode !== product.code && { code: newVariantCode }),
          ...(dto.imageUrl !== undefined && { imageUrl: dto.imageUrl }),
          ...(dto.serieId && { serieId: dto.serieId }),
          ...(dto.costPrice !== undefined && { costPrice: dto.costPrice }),
          ...(dto.salePrice !== undefined && { salePrice: dto.salePrice }),
          ...(dto.supplierId !== undefined && { supplierId: dto.supplierId }),
        },
      });

      // Si se actualizó el nombre del color, sincronizarlo en TODAS las demás series del mismo modelo
      if (isColorUpdating && newColorName) {
        await tx.product.updateMany({
          where: {
            modelId: product.modelId,
            color: { equals: product.color, mode: 'insensitive' },
            id: { not: id },
          },
          data: {
            color: newColorName,
          },
        });
      }

      // Regla de cascada inteligente y protección de personalizaciones (override):
      if (dto.imageUrl !== undefined) {
        const newImg = dto.imageUrl;
        const isPrimarySupplier = !targetSup || (parentModel?.supplierId && targetSup === parentModel.supplierId);

        if (isPrimarySupplier) {
          // ── ES EL TALLER PRINCIPAL (FOTO BASE DEL MODELO) ──
          // 1. Actualizar todas las demás series del taller principal de este color
          await tx.product.updateMany({
            where: {
              modelId: product.modelId,
              color: { equals: targetColor, mode: 'insensitive' },
              id: { not: id },
              OR: [
                { supplierId: targetSup },
                { supplierId: null },
                ...(parentModel?.supplierId ? [{ supplierId: parentModel.supplierId }] : []),
              ],
            },
            data: { imageUrl: newImg },
          });

          // 2. Propagar a los demás talleres ÚNICAMENTE si no han sido personalizados
          // (es decir, los que aún dependían de la foto previa del principal o estaban vacíos)
          await tx.product.updateMany({
            where: {
              modelId: product.modelId,
              color: { equals: targetColor, mode: 'insensitive' },
              id: { not: id },
              AND: [
                {
                  NOT: {
                    OR: [
                      { supplierId: targetSup },
                      { supplierId: null },
                      ...(parentModel?.supplierId ? [{ supplierId: parentModel.supplierId }] : []),
                    ],
                  },
                },
                {
                  OR: [
                    { imageUrl: null },
                    { imageUrl: '' },
                    ...(oldImageUrl ? [{ imageUrl: oldImageUrl }] : []),
                  ],
                },
              ],
            },
            data: { imageUrl: newImg },
          });
        } else {
          // ── ES UN TALLER SECUNDARIO (PERSONALIZACIÓN ESPECÍFICA) ──
          // Aplica en cascada a todas las demás series de ESTE taller y ESTE color
          await tx.product.updateMany({
            where: {
              modelId: product.modelId,
              color: { equals: targetColor, mode: 'insensitive' },
              supplierId: targetSup,
              id: { not: id },
            },
            data: { imageUrl: newImg },
          });
          // Aislamiento total: no toca al taller principal ni a otros talleres
        }
      }

      // Si se asignó un taller o proveedor específico a la variante, agregarlo a los alternos del modelo si no está
      if (dto.supplierId && product.modelId) {
        const parentModel = await tx.productModel.findUnique({ where: { id: product.modelId } });
        if (parentModel && parentModel.supplierId !== dto.supplierId) {
          const currentAlts = parentModel.alternateSupplierIds || [];
          if (!currentAlts.includes(dto.supplierId)) {
            await tx.productModel.update({
              where: { id: product.modelId },
              data: { alternateSupplierIds: [...currentAlts, dto.supplierId] },
            });
          }
        }
      }

      // Si se enviaron tallas para actualizar stock y numeración
      if (Array.isArray(dto.tallas) && dto.tallas.length > 0) {
        // Asegurar que no queden tallas de series distintas asociadas a este producto
        if (targetSerieId) {
          const alienStocks = await tx.stockByTalla.findMany({
            where: {
              productId: id,
              talla: { serieId: { not: targetSerieId } },
            },
            include: { talla: true },
          });

          // Si existían existencias en series anteriores, preservarlas y transferirlas a la serie activa
          for (const as of alienStocks) {
            if (as.quantity > 0 && as.talla?.numero) {
              const targetTalla = await tx.tallaConfig.findFirst({
                where: { serieId: targetSerieId, numero: as.talla.numero },
              });
              if (targetTalla) {
                await tx.stockByTalla.upsert({
                  where: { productId_tallaId: { productId: id, tallaId: targetTalla.id } },
                  update: { quantity: { increment: as.quantity } },
                  create: { productId: id, tallaId: targetTalla.id, quantity: as.quantity, reservedQuantity: 0, minStock: 0 },
                });
              }
            }
          }

          if (alienStocks.length > 0) {
            await tx.stockByTalla.deleteMany({
              where: { id: { in: alienStocks.map((as: any) => as.id) } },
            });
          }
        }

        for (const t of dto.tallas) {
          if (t.cantidad === undefined || t.cantidad < 0) continue;

          let targetTallaId = t.tallaId;

          // Si no viene tallaId pero viene el número de talla, buscarla o crearla en la serie activa
          if (!targetTallaId && t.numero) {
            const existingTalla = await tx.tallaConfig.findFirst({
              where: {
                serieId: targetSerieId,
                numero: t.numero,
              },
            });
            if (existingTalla) {
              targetTallaId = existingTalla.id;
            } else {
              const newTalla = await tx.tallaConfig.create({
                data: {
                  serieId: targetSerieId,
                  numero: t.numero,
                },
              });
              targetTallaId = newTalla.id;
            }
          }

          if (!targetTallaId) continue;

          // Buscar la fila de stock previa para calcular el delta y auditar
          const existingStockRow = await tx.stockByTalla.findFirst({
            where: {
              productId: id,
              OR: [
                { tallaId: targetTallaId },
                ...(t.numero ? [{ talla: { numero: t.numero } }] : []),
              ],
            },
            include: { talla: true },
          });

          const finalTallaId = existingStockRow?.tallaId || targetTallaId;
          const previousQty = existingStockRow?.quantity ?? 0;
          const delta = t.cantidad - previousQty;

          await tx.stockByTalla.upsert({
            where: {
              productId_tallaId: {
                productId: id,
                tallaId: finalTallaId,
              },
            },
            update: {
              quantity: t.cantidad,
            },
            create: {
              productId: id,
              tallaId: finalTallaId,
              quantity: t.cantidad,
              reservedQuantity: 0,
            },
          });

          if (delta > 0) {
            await tx.stockMovement.create({
              data: {
                productId: id,
                tallaId: finalTallaId,
                type: MovimientoTipo.ENTRADA_MERCANCIA,
                quantity: delta,
                reason: dto.motivoCambioPrecio || 'Ingreso de mercadería en catálogo (edición de variante)',
                referenceId: 'EDICION_CATALOGO',
                userId: req.user?.sub,
              },
            });

            await this.fifoService.registrarLoteEntrada({
              productId: id,
              tallaId: finalTallaId,
              cantidad: delta,
              precioCosto: dto.costPrice ? Number(dto.costPrice) : Number(product.costPrice || 0),
              origen: 'MANUAL_ENTRY',
              referenceId: 'EDICION_CATALOGO',
              tx,
            });
          } else if (delta < 0) {
            await tx.stockMovement.create({
              data: {
                productId: id,
                tallaId: finalTallaId,
                type: MovimientoTipo.AJUSTE,
                quantity: Math.abs(delta),
                reason: dto.motivoCambioPrecio || 'Ajuste de stock en edición de variante',
                referenceId: 'EDICION_CATALOGO',
                userId: req.user?.sub,
              },
            });
          }
        }
      }

    });

    return { message: 'Variante de calzado actualizada exitosamente' };
  }

  @Post('modelos/importar-red')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async importarModeloRed(@Body() dto: ImportarModeloRedDto, @Req() req: any) {
    const targetTenantId = req.user.tenantId;
    if (!targetTenantId) {
      throw new BadRequestException('No se especificó la sucursal activa para realizar la importación');
    }

    const sourceModel = await this.prisma.productModel.findUnique({
      where: { id: dto.sourceModelId },
      include: {
        tenant: true,
        supplier: true,
        products: {
          where: { active: true },
          include: {
            supplier: true,
            serie: {
              include: {
                tallas: { orderBy: { numero: 'asc' } },
              },
            },
            stockByTalla: {
              include: { talla: true },
            },
          },
        },
      },
    });

    if (!sourceModel) {
      throw new NotFoundException(`Modelo de origen con ID "${dto.sourceModelId}" no encontrado`);
    }

    // 1. Mapear o crear proveedores del modelo origen en la sucursal destino
    const mappedPrimarySupplierId = await this.ensureSupplierInTenant(
      sourceModel.supplierId,
      targetTenantId,
    );

    const mappedAlternateSupplierIds: string[] = [];
    if (Array.isArray(sourceModel.alternateSupplierIds)) {
      for (const altId of sourceModel.alternateSupplierIds) {
        const mapped = await this.ensureSupplierInTenant(altId, targetTenantId);
        if (mapped && !mappedAlternateSupplierIds.includes(mapped) && mapped !== mappedPrimarySupplierId) {
          mappedAlternateSupplierIds.push(mapped);
        }
      }

    }

    // 2. Buscar o crear el ProductModel en la sucursal destino
    let targetModel = await this.prisma.productModel.findFirst({
      where: {
        tenantId: targetTenantId,
        OR: [
          { name: { equals: sourceModel.name, mode: 'insensitive' } },
          { baseCode: { equals: sourceModel.baseCode, mode: 'insensitive' } },
        ],
      },
    });

    if (!targetModel) {
      let candidateBaseCode = sourceModel.baseCode;
      let counter = 2;
      while (await this.prisma.productModel.findUnique({ where: { baseCode: candidateBaseCode } })) {
        candidateBaseCode = `${sourceModel.baseCode}-${String(counter).padStart(2, '0')}`;
        counter++;
      }

      targetModel = await this.prisma.productModel.create({
        data: {
          tenantId: targetTenantId,
          baseCode: candidateBaseCode,
          name: sourceModel.name,
          brand: sourceModel.brand,
          material: sourceModel.material,
          supplierId: mappedPrimarySupplierId || undefined,
          alternateSupplierIds: mappedAlternateSupplierIds,
          active: true,
        },
      });
    } else {
      // Actualizar proveedores si hay nuevos
      const updatedAlternates = Array.from(
        new Set([
          ...(targetModel.alternateSupplierIds || []),
          ...mappedAlternateSupplierIds,
        ]),
      ).filter((id) => id !== targetModel?.supplierId);

      targetModel = await this.prisma.productModel.update({
        where: { id: targetModel.id },
        data: {
          supplierId: targetModel.supplierId || mappedPrimarySupplierId || undefined,
          alternateSupplierIds: updatedAlternates,
        },
      });
    }

    // 3. Filtrar variantes a importar
    let variantsToImport = sourceModel.products;
    if (Array.isArray(dto.variantIds) && dto.variantIds.length > 0) {
      variantsToImport = sourceModel.products.filter((p) =>
        dto.variantIds!.includes(p.id),
      );
    }

    // Mapa de la mejor imagen por color en el modelo origen
    const sourceColorImageMap = new Map<string, string>();
    for (const sp of sourceModel.products) {
      const cKey = sp.color.trim().toUpperCase();
      if (sp.imageUrl && !sourceColorImageMap.has(cKey)) {
        sourceColorImageMap.set(cKey, sp.imageUrl);
      }

    }

    // También revisar si en el targetModel ya hay alguna variante con ese color que tenga imagen
    const existingTargetProducts = await this.prisma.product.findMany({
      where: { modelId: targetModel.id, active: true },
    });
    for (const tp of existingTargetProducts) {
      const cKey = tp.color.trim().toUpperCase();
      if (tp.imageUrl && !sourceColorImageMap.has(cKey)) {
        sourceColorImageMap.set(cKey, tp.imageUrl);
      }

    }

    let importedCount = 0;
    for (const p of variantsToImport) {
      // Verificar si ya existe esta variante (mismo color y misma serie) en el modelo destino
      const existingVariant = await this.prisma.product.findFirst({
        where: {
          modelId: targetModel.id,
          color: { equals: p.color, mode: 'insensitive' },
          serieId: p.serieId,
        },
      });

      if (existingVariant) continue;

      const variantSupplierId = await this.ensureSupplierInTenant(
        p.supplierId || sourceModel.supplierId,
        targetTenantId,
      );

      // Generar código único para el producto en el catálogo
      const colorSuffix = p.color.substring(0, 3).toUpperCase();
      const serieSuffix = p.serie?.nombre
        ? p.serie.nombre.substring(0, 3).toUpperCase()
        : 'STD';
      let codeCandidate = `${targetModel.baseCode}-${colorSuffix}-${serieSuffix}`;
      let counter = 2;
      let finalCode = codeCandidate;
      while (await this.prisma.product.findUnique({ where: { code: finalCode } })) {
        finalCode = `${codeCandidate}-${String(counter).padStart(3, '0')}`;
        counter++;
      }

      const cKey = p.color.trim().toUpperCase();
      const finalVariantImageUrl = p.imageUrl || sourceColorImageMap.get(cKey) || null;

      const createdProduct = await this.prisma.product.create({
        data: {
          modelId: targetModel.id,
          code: finalCode,
          color: p.color,
          imageUrl: finalVariantImageUrl,
          costPrice: p.costPrice,
          salePrice: p.salePrice,
          serieId: p.serieId,
          supplierId: variantSupplierId || undefined,
          active: true,
        },
      });

      // Sincronizar imagen en otras series del mismo color en el destino si estaban sin imagen
      if (finalVariantImageUrl) {
        await this.prisma.product.updateMany({
          where: {
            modelId: targetModel.id,
            color: { equals: p.color, mode: 'insensitive' },
            imageUrl: null,
          },
          data: {
            imageUrl: finalVariantImageUrl,
          },
        });
      }

      // Crear stock inicial por talla en 0
      const tallas = p.serie?.tallas || [];
      for (const t of tallas) {
        await this.prisma.stockByTalla.create({
          data: {
            productId: createdProduct.id,
            tallaId: t.id,
            quantity: 0,
            reservedQuantity: 0,
            minStock: 0,
          },
        });
      }

      importedCount++;
    }

    return {
      message: `Modelo "${targetModel.name}" importado con éxito a la sucursal (${importedCount} variantes sincronizadas).`,
      modelId: targetModel.id,
      importedCount,
    };
  }

  @Delete('modelos/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async eliminarModelo(@Param('id') id: string) {
    const model = await this.prisma.productModel.findUnique({
      where: { id },
      include: { products: true },
    });
    if (!model) throw new NotFoundException(`Modelo con ID ${id} no encontrado`);

    const tenantId = model.tenantId;
    const suppliersToCheck = [
      model.supplierId,
      ...(model.alternateSupplierIds || []),
      ...model.products.map((p) => p.supplierId),
    ];
    const imageUrls = model.products
      .map((p) => p.imageUrl)
      .filter((url): url is string => Boolean(url && url.includes('cloudinary.com')));

    await this.prisma.productModel.delete({ where: { id } });

    // Eliminar fotos de Cloudinary SOLO si ningún otro producto en toda la base de datos las usa
    for (const imgUrl of imageUrls) {
      const otherUsing = await this.prisma.product.findFirst({
        where: { imageUrl: imgUrl },
      });
      if (!otherUsing) {
        await this.cloudinaryService.deleteImage(imgUrl).catch(() => null);
      }

    }

    // Limpieza automática de proveedores huérfanos en la sucursal
    await this.limpiarProveedoresHuerfanos(tenantId, suppliersToCheck);

    return { message: `Modelo ${model.name} y sus variantes eliminados exitosamente de la sucursal` };
  }

  @Delete('productos/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async eliminarProducto(@Param('id') id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { model: { select: { tenantId: true } } },
    });
    if (!product) throw new NotFoundException(`Producto con ID ${id} no encontrado`);

    const tenantId = product.model.tenantId;
    const supplierIdToCheck = product.supplierId;
    const imageUrl = product.imageUrl;

    await this.prisma.product.delete({ where: { id } });

    // Eliminar de Cloudinary SOLO si ningún otro producto en el sistema usa esta imagen
    if (imageUrl && imageUrl.includes('cloudinary.com')) {
      const otherUsing = await this.prisma.product.findFirst({
        where: { imageUrl },
      });
      if (!otherUsing) {
        await this.cloudinaryService.deleteImage(imageUrl).catch(() => null);
      }

    }

    // Limpieza automática de proveedor si ya no está ligado a ninguna variante en esta sucursal
    if (supplierIdToCheck) {
      await this.limpiarProveedoresHuerfanos(tenantId, [supplierIdToCheck]);
    }

    return { message: `Variante de calzado eliminada exitosamente de la sucursal` };
  }

  // ══════════════════════════════
  // HELPER METHODS PRIVADOS
  // ══════════════════════════════

  /**
   * Asegura que un proveedor de origen exista en el tenant destino (por RUC o razón social).
   * Si no existe, lo replica en el tenant destino para permitir emitir órdenes de compra.
   */
  private async ensureSupplierInTenant(
    sourceSupplierId: string | null | undefined,
    targetTenantId: string,
  ): Promise<string | null> {
    if (!sourceSupplierId) return null;

    const sourceSup = await this.prisma.supplier.findUnique({
      where: { id: sourceSupplierId },
    });
    if (!sourceSup) return null;

    // Si ya pertenece al targetTenantId
    if (sourceSup.tenantId === targetTenantId) {
      return sourceSup.id;
    }

    // Buscar si ya existe en el tenant destino
    const targetSuppliers = await this.prisma.supplier.findMany({
      where: { tenantId: targetTenantId, activo: true },
    });

    let plainSourceRuc: string | null = null;
    try {
      plainSourceRuc = this.encryption.decrypt(sourceSup.ruc);
    } catch {
      plainSourceRuc = sourceSup.ruc;
    }

    const normSourceRazon = sourceSup.razonSocial.trim().toUpperCase();

    const existingMatch = targetSuppliers.find((s) => {
      if (s.razonSocial.trim().toUpperCase() === normSourceRazon) return true;
      if (plainSourceRuc && s.ruc) {
        try {
          const dec = this.encryption.decrypt(s.ruc);
          return dec === plainSourceRuc;
        } catch {
          return s.ruc === plainSourceRuc;
        }
      }
      return false;
    });

    if (existingMatch) {
      return existingMatch.id;
    }

    // Crear proveedor en el tenant destino
    const newSup = await this.prisma.supplier.create({
      data: {
        tenantId: targetTenantId,
        ruc: sourceSup.ruc,
        razonSocial: sourceSup.razonSocial,
        contacto: sourceSup.contacto,
        direccion: sourceSup.direccion,
        email: sourceSup.email,
        activo: true,
      },
    });

    return newSup.id;
  }

  /**
   * Elimina proveedores que hayan quedado huérfanos (sin variantes, sin modelos, sin órdenes ni deudas) en una sucursal.
   */
  private async limpiarProveedoresHuerfanos(
    tenantId: string,
    supplierIdsToCheck: (string | null | undefined)[],
  ): Promise<void> {
    const uniqueIds = Array.from(new Set(supplierIdsToCheck.filter(Boolean))) as string[];
    for (const supId of uniqueIds) {
      try {
        const [hasProducts, hasModelsPrimary, hasModelsAlt, hasOrders, hasEntries, hasDeudas] =
          await Promise.all([
            this.prisma.product.findFirst({
              where: { model: { tenantId }, supplierId: supId },
            }),
            this.prisma.productModel.findFirst({
              where: { tenantId, supplierId: supId },
            }),
            this.prisma.productModel.findFirst({
              where: { tenantId, alternateSupplierIds: { has: supId } },
            }),
            this.prisma.supplierOrder.findFirst({
              where: { supplierId: supId },
            }),
            this.prisma.merchandiseEntry.findFirst({
              where: { supplierId: supId },
            }),
            this.prisma.deudaProveedor.findFirst({
              where: { supplierId: supId },
            }),
          ]);

        if (
          !hasProducts &&
          !hasModelsPrimary &&
          !hasModelsAlt &&
          !hasOrders &&
          !hasEntries &&
          !hasDeudas
        ) {
          await this.prisma.supplier.delete({ where: { id: supId } });
        }
      } catch (err) {
        // Ignorar si no se puede eliminar por restricciones de FK
      }

    }
  }

  private async sincronizarPreciosMismoModeloYProveedor(
    tx: any,
    sourceProductId: string,
    modelId: string | null | undefined,
    serieId: string | null | undefined,
    supplierId: string | null | undefined,
    newCost: number,
    newSale: number,
    userId: string,
    motivo?: string,
  ) {
    if (!modelId) return;

    try {
      // Obtener el proveedor base del modelo padre
      const parentModel = await tx.productModel.findUnique({
        where: { id: modelId },
        select: { supplierId: true },
      });
      const defaultSupId = parentModel?.supplierId || null;

      // Si el proveedor de la variante coincide con el del modelo (o viene null),
      // debe coincidir con todas las variantes que tengan ese proveedor explícito o null (heredado).
      const effectiveSupId = supplierId || defaultSupId;
      const matchingCondition: any = {
        modelId,
        id: { not: sourceProductId },
      };
      if (serieId) {
        matchingCondition.serieId = serieId;
      }

      if (effectiveSupId) {
        if (defaultSupId && effectiveSupId === defaultSupId) {
          // En Prisma, no se puede usar { in: [id, null] }. Se debe usar la cláusula OR:
          matchingCondition.OR = [
            { supplierId: effectiveSupId },
            { supplierId: null },
          ];
        } else {
          matchingCondition.supplierId = effectiveSupId;
        }
      } else {
        matchingCondition.supplierId = null;
      }

      const hermanos = await tx.product.findMany({
        where: matchingCondition,
      });

      for (const h of hermanos) {
        const hCost = Number(h.costPrice);
        const hSale = Number(h.salePrice);
        const hChanged = Math.abs(newCost - hCost) > 0.001 || Math.abs(newSale - hSale) > 0.001;

        if (hChanged) {
          await tx.priceHistory.create({
            data: {
              productId: h.id,
              previousCostPrice: hCost,
              previousSalePrice: hSale,
              newCostPrice: newCost,
              newSalePrice: newSale,
              changedById: userId || 'SISTEMA',
              reason: motivo
                ? `Unificación de precio: ${motivo}`
                : `Actualización unificada por tarifa de proveedor (${h.color})`,
            },
          });

          await tx.product.update({
            where: { id: h.id },
            data: {
              costPrice: newCost,
              salePrice: newSale,
            },
          });
        }
      }

    } catch (err: any) {
      this.logger.error(`Error al sincronizar precios en variantes del modelo ${modelId}: ${err?.message || err}`);
    }
  }
}

