function extractFirmaNombre(p12Path?: string | null): string {
  if (!p12Path) return '';
  const match = p12Path.match(/name=([^;]+)/);
  if (match) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return 'FirmaSegura-1804884664-CHRISTOPHER_ED';
}

import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../shared/infrastructure/prisma/prisma.service';
import { EncryptionService } from '../shared/infrastructure/encryption/encryption.service';
import { CloudinaryService } from '../shared/infrastructure/cloudinary/cloudinary.service';
import { NivelCredito, Rol } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { ActiveSessionStore } from '../auth/active-session.store';
import { ScoreCredito } from '../bounded-contexts/clientes/domain/value-objects/ScoreCredito';
import { NivelCredito as NivelCreditoVO } from '../bounded-contexts/clientes/domain/value-objects/NivelCredito';
import {
  ensureCreditLevelConfigSchema,
  getCreditLevelConfigsForTenant,
  resolveOrganizationContext,
} from '../shared/utils/credit-level-config.helper';
import {
  CreateSeasonDto,
  CreateSeriesDto,
  CreateSeriesWithTallasDto,
  CreateTallaDto,
  UpdateBusinessConfigDto,
  UpdateSeasonDto,
  UpdateSeriesDto,
} from './dto/configuracion.dto';

@Injectable()
export class ConfiguracionService implements OnModuleInit {
  private readonly logger = new Logger(ConfiguracionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await ensureCreditLevelConfigSchema(this.prisma);
    } catch (err: any) {
      this.logger.warn(`Error verificando esquema credit_level_config: ${err.message}`);
    }
    try {
      const canonical = [
        { nombre: 'ADULTO', desde: 38, hasta: 42 },
        { nombre: 'JUVENIL', desde: 34, hasta: 38 },
        { nombre: 'NINO', desde: 27, hasta: 32 },
        { nombre: 'NINO_PEQUENO_A', desde: 21, hasta: 26 },
        { nombre: 'BEBE', desde: 18, hasta: 20 },
        { nombre: 'TALLA_GRANDE', desde: 43, hasta: 45 },
      ];
      for (const item of canonical) {
        let s = await this.prisma.seriesConfig.findUnique({
          where: { nombre: item.nombre },
          include: { tallas: true },
        });
        if (!s) {
          s = await this.prisma.seriesConfig.create({
            data: { nombre: item.nombre },
            include: { tallas: true },
          });
        }
        for (let num = item.desde; num <= item.hasta; num++) {
          const exists = s.tallas.some((t) => t.numero === num);
          if (!exists) {
            await this.prisma.tallaConfig.create({
              data: { numero: num, serieId: s.id },
            });
          }
        }
      }
      // Limpiar series duplicadas generadas erróneamente (ej. ADULTO_(38-42), SERIE_...)
      const duplicates = await this.prisma.seriesConfig.findMany({
        where: {
          nombre: {
            notIn: ['ADULTO', 'JUVENIL', 'NINO', 'NINO_PEQUENO_A', 'BEBE', 'TALLA_GRANDE'],
          },
        },
      });
      for (const dup of duplicates) {
        // Respetar series exclusivas de modelos específicos
        if (dup.nombre.includes('_M_')) continue;

        if (
          dup.nombre.startsWith('ADULTO_(') ||
          dup.nombre.startsWith('ADULTO (') ||
          dup.nombre.startsWith('ADULTO_3') ||
          dup.nombre.startsWith('ADULTO_4') ||
          dup.nombre.startsWith('JUVENIL_(') ||
          dup.nombre.startsWith('JUVENIL (') ||
          dup.nombre.startsWith('SERIE_')
        ) {
          const canonName = dup.nombre.startsWith('JUVENIL') ? 'JUVENIL' : 'ADULTO';
          const canonSerie = await this.prisma.seriesConfig.findUnique({ where: { nombre: canonName } });
          if (canonSerie) {
            await this.prisma.product.updateMany({
              where: { serieId: dup.id },
              data: { serieId: canonSerie.id },
            });
          }
          // Primero eliminar stockByTalla que referencian las tallas de esta serie duplicada
          const tallasDup = await this.prisma.tallaConfig.findMany({
            where: { serieId: dup.id },
            select: { id: true },
          });
          if (tallasDup.length > 0) {
            await this.prisma.stockByTalla.deleteMany({
              where: { tallaId: { in: tallasDup.map(t => t.id) } },
            });
          }
          await this.prisma.tallaConfig.deleteMany({ where: { serieId: dup.id } });
          await this.prisma.seriesConfig.delete({ where: { id: dup.id } });
          this.logger.log(`Serie duplicada eliminada: ${dup.nombre}`);
        }
      }

      this.logger.log('Series canónicas maestras verificadas y aseguradas');
    } catch (err: any) {
      this.logger.warn(`Error al verificar series canónicas: ${err.message}`);
    }
  }

  // ══════════════════════════════
  // BUSINESS CONFIG
  // ══════════════════════════════
  private async getOrCreateSaasPlatformTenant(): Promise<string> {
    let saasTenant = await this.prisma.tenant.findFirst({
      where: { name: 'NEXORA_SAAS_PLATFORM' },
    });
    if (!saasTenant) {
      saasTenant = await this.prisma.tenant.create({
        data: {
          name: 'NEXORA_SAAS_PLATFORM',
          active: true,
          plan: 'PLAN_MAYORISTA',
        },
      });
      await this.prisma.businessConfig.create({
        data: {
          tenantId: saasTenant.id,
          nombre: 'NEXORA GLOBAL',
          ruc: this.encryption.encrypt(''),
          direccion: 'Plataforma Cloud Global',
          telefono: '',
          email: 'soporte@nexora.app',
          logoUrl: '/logo.png',
        },
      });
    }
    return saasTenant.id;
  }

  async getBusinessConfig(tenantId?: string | null, isSuperAdmin?: boolean) {
    let targetTenantId = tenantId;
    if (!targetTenantId) {
      if (isSuperAdmin) {
        targetTenantId = await this.getOrCreateSaasPlatformTenant();
      } else {
        const firstTenant = await this.prisma.tenant.findFirst({
          where: { name: { not: 'NEXORA_SAAS_PLATFORM' } },
        });
        targetTenantId = firstTenant?.id;
      }
    }
    if (!targetTenantId) {
      return {
        nombre: 'Local Comercial',
        ruc: '',
        direccion: 'Cantón Cevallos, Tungurahua',
        telefono: '',
        tieneP12: false,
      };
    }
    let config = await this.prisma.businessConfig.findUnique({ where: { tenantId: targetTenantId } });
    const tenant = await this.prisma.tenant.findUnique({ where: { id: targetTenantId } });

    // Si es una sucursal y no tiene configuración propia, buscar si pertenece a un admin matriz
    if (!config) {
      const userInBranch = await this.prisma.user.findFirst({
        where: { tenantId: targetTenantId, parentId: { not: null } },
        include: { parent: { include: { tenant: { include: { businessConfig: true } } } } },
      });
      if (userInBranch?.parent?.tenant?.businessConfig) {
        config = userInBranch.parent.tenant.businessConfig;
      }
    }

    // Herencia tributaria SRI: Si la sucursal no tiene firma propia o RUC, heredar de la Matriz Principal
    let firmaInheritedPath = config?.firmaP12Path || null;
    let firmaInheritedPassword = config?.firmaPasswordEnc || null;
    let rucInherited = config?.ruc || null;
    let razonSocialInherited = config?.sriRazonSocial || null;
    let ambienteInherited = config?.sriAmbiente || '1';
    let regimenInherited = config?.sriRegimen || 'RIMPE_POPULAR';

    if (!firmaInheritedPath) {
      // Buscar la configuración de la Matriz del admin general
      const matrizUser = await this.prisma.user?.findFirst?.({
        where: {
          OR: [
            { tenantId: targetTenantId, parentId: { not: null } },
            { esAdminGeneral: true },
          ],
        },
        include: { parent: { include: { tenant: { include: { businessConfig: true } } } } },
      });
      const matrizConfig = matrizUser?.parent?.tenant?.businessConfig || await this.prisma.businessConfig?.findFirst?.({
        where: { firmaP12Path: { not: null } },
      });

      if (matrizConfig?.firmaP12Path) {
        firmaInheritedPath = matrizConfig.firmaP12Path;
        firmaInheritedPassword = matrizConfig.firmaPasswordEnc;
        if (!rucInherited) rucInherited = matrizConfig.ruc;
        if (!razonSocialInherited) razonSocialInherited = matrizConfig.sriRazonSocial;
        ambienteInherited = matrizConfig.sriAmbiente || ambienteInherited;
        regimenInherited = matrizConfig.sriRegimen || regimenInherited;
      }
    }

    // Herencia visual de marca (Logo y Color Primario): si la sucursal no tiene logo propio, heredar de la Matriz
    let logoInherited = config?.logoUrl || null;
    let primaryColorInherited = config?.primaryColor || null;

    if (!logoInherited) {
      const matrizUserForBranding = await this.prisma.user.findFirst({
        where: {
          OR: [
            { tenantId: targetTenantId, parentId: { not: null } },
            { esAdminGeneral: true },
          ],
        },
        include: { parent: { include: { tenant: { include: { businessConfig: true } } } } },
      });
      const matrizBrandConfig = matrizUserForBranding?.parent?.tenant?.businessConfig || await this.prisma.businessConfig.findFirst({
        where: { logoUrl: { not: null } },
      });
      if (matrizBrandConfig?.logoUrl) {
        logoInherited = matrizBrandConfig.logoUrl;
      }
      if (!primaryColorInherited && matrizBrandConfig?.primaryColor) {
        primaryColorInherited = matrizBrandConfig.primaryColor;
      }
    }

    // Herencia comercial: si la sucursal no tiene política propia, hereda la de la Matriz
    let politicaDescuentoInherited = (config as any)?.politicaDescuentoVenta || null;
    if (!politicaDescuentoInherited) {
      const matrizUserForPolicy = await this.prisma.user.findFirst({
        where: {
          OR: [
            { tenantId: targetTenantId, parentId: { not: null } },
            { esAdminGeneral: true },
          ],
        },
        include: { parent: { include: { tenant: { include: { businessConfig: true } } } } },
      });
      const matrizPolicyConfig = matrizUserForPolicy?.parent?.tenant?.businessConfig;
      if ((matrizPolicyConfig as any)?.politicaDescuentoVenta) {
        politicaDescuentoInherited = (matrizPolicyConfig as any).politicaDescuentoVenta;
      }
    }

    // Herencia comercial de recargo de venta por par en POS
    let recargoParPosInherited = (config as any)?.recargoParPos !== undefined && (config as any)?.recargoParPos !== null
      ? Number((config as any).recargoParPos)
      : null;

    if (recargoParPosInherited === null) {
      const matrizUserForRecargo = await this.prisma.user.findFirst({
        where: {
          OR: [
            { tenantId: targetTenantId, parentId: { not: null } },
            { esAdminGeneral: true },
          ],
        },
        include: { parent: { include: { tenant: { include: { businessConfig: true } } } } },
      });
      const matrizRecargoConfig = matrizUserForRecargo?.parent?.tenant?.businessConfig;
      if ((matrizRecargoConfig as any)?.recargoParPos !== undefined && (matrizRecargoConfig as any)?.recargoParPos !== null) {
        recargoParPosInherited = Number((matrizRecargoConfig as any).recargoParPos);
      }
    }

    const nombreNegocio = config?.nombre || tenant?.name || 'Local Comercial';

    if (!config) {
      return {
        tenantId: targetTenantId,
        nombre: nombreNegocio,
        ruc: '',
        direccion: 'Cantón Cevallos, Tungurahua',
        telefono: '',
        tieneP12: false,
        autoWhatsAppHabilitado: true,
        autoEmailHabilitado: true,
        estrategiaComercialTipo: 'ESTANDAR',
        politicaDescuentoVenta: 'LIBRE',
        margenMinimoDinamico: 25,
        temporadaComercial: 'AUTO',
        descuentoTemporadaBaja: 10,
        diasRotacionTemporadaBaja: 30,
        recargoParPos: 0,
      };
    }

    const rucFinal = rucInherited ? this.encryption.decrypt(rucInherited) : (config.ruc ? this.encryption.decrypt(config.ruc) : '');
    const firmaNombreFinal = extractFirmaNombre(firmaInheritedPath);

    return {
      ...config,
      tenantId: targetTenantId,
      nombre: nombreNegocio,
      sriRazonSocial: razonSocialInherited || config.sriRazonSocial || '',
      sriAmbiente: ambienteInherited || config.sriAmbiente || '1',
      sriRegimen: regimenInherited || config.sriRegimen || 'RIMPE_POPULAR',
      ruc: rucFinal,
      logoUrl: logoInherited || config.logoUrl || null,
      primaryColor: primaryColorInherited || config.primaryColor || '#0F172A',
      estrategiaComercialTipo: config.estrategiaComercialTipo || 'ESTANDAR',
      politicaDescuentoVenta: (config as any)?.politicaDescuentoVenta || politicaDescuentoInherited || 'LIBRE',
      margenMinimoDinamico: Number(config.margenMinimoDinamico ?? 25),
      temporadaComercial: config.temporadaComercial || 'AUTO',
      descuentoTemporadaBaja: Number(config.descuentoTemporadaBaja ?? 10),
      diasRotacionTemporadaBaja: Number(config.diasRotacionTemporadaBaja ?? 30),
      recargoParPos: Number((config as any)?.recargoParPos ?? recargoParPosInherited ?? 0),
      firmaPasswordEnc: undefined,
      tieneP12: !!firmaInheritedPath,
      firmaNombre: firmaNombreFinal,
    };
  }

  async upsertBusinessConfig(dto: UpdateBusinessConfigDto, tenantId?: string | null, isSuperAdmin?: boolean) {
    let targetTenantId = tenantId;
    if (!targetTenantId) {
      if (isSuperAdmin) {
        targetTenantId = await this.getOrCreateSaasPlatformTenant();
      } else {
        const firstTenant = await this.prisma.tenant.findFirst({
          where: { name: { not: 'NEXORA_SAAS_PLATFORM' } },
        });
        targetTenantId = firstTenant?.id;
      }
    }
    if (!targetTenantId) {
      const createdTenant = await this.prisma.tenant.create({
        data: { name: dto.nombre || 'Matriz Principal' },
      });
      targetTenantId = createdTenant.id;
    }

    // Verificar nombre duplicado al actualizar (insensible a mayúsculas) solo si se modifica el nombre comercial
    if (dto.nombre && dto.nombre.trim() && dto.sriRazonSocial === undefined) {
      const duplicateName = await this.prisma.tenant.findFirst({
        where: {
          name: { equals: dto.nombre.trim(), mode: 'insensitive' },
          id: { not: targetTenantId },
        },
      });
      if (duplicateName) {
        throw new ConflictException(`Ya existe una empresa o sucursal con el nombre "${dto.nombre.trim()}". Por favor elija un nombre diferente.`);
      }
    }

    const encryptedRuc = dto.ruc !== undefined ? (dto.ruc ? this.encryption.encrypt(dto.ruc) : '') : undefined;
    const existing = await this.prisma.businessConfig.findUnique({ where: { tenantId: targetTenantId } });

    // Construir data excluyendo campos que no deben ir directo
    const data: any = {};
    if (dto.nombre !== undefined && dto.sriRazonSocial === undefined) {
      data.nombre = dto.nombre;
    }
    if (dto.sriRazonSocial !== undefined) {
      data.sriRazonSocial = dto.sriRazonSocial;
    }
    if (encryptedRuc !== undefined) {
      data.ruc = encryptedRuc;
    }
    if (dto.direccion !== undefined) data.direccion = dto.direccion;
    if (dto.telefono !== undefined) data.telefono = dto.telefono;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.logoUrl !== undefined) data.logoUrl = dto.logoUrl ? dto.logoUrl : null;
    if (dto.primaryColor !== undefined) data.primaryColor = dto.primaryColor;

    if (dto.horaInicioOperativa !== undefined) data.horaInicioOperativa = dto.horaInicioOperativa;
    if (dto.horaFinOperativa !== undefined) data.horaFinOperativa = dto.horaFinOperativa;
    if (dto.duracionSesionHoras !== undefined) data.duracionSesionHoras = dto.duracionSesionHoras;
    if (dto.autoDespachoHabilitado !== undefined) data.autoDespachoHabilitado = dto.autoDespachoHabilitado;
    if (dto.autoWhatsAppHabilitado !== undefined) data.autoWhatsAppHabilitado = dto.autoWhatsAppHabilitado;
    if (dto.autoEmailHabilitado !== undefined) data.autoEmailHabilitado = dto.autoEmailHabilitado;

    // Campos SRI opcionales (solo incluir si fueron enviados)
    if (dto.sriAmbiente !== undefined) data.sriAmbiente = dto.sriAmbiente;
    if (dto.sriEstablecimiento !== undefined) data.sriEstablecimiento = dto.sriEstablecimiento;
    if (dto.sriPuntoEmision !== undefined) data.sriPuntoEmision = dto.sriPuntoEmision;
    if (dto.sriObligadoContabilidad !== undefined) data.sriObligadoContabilidad = dto.sriObligadoContabilidad;
    if (dto.sriRegimen !== undefined) data.sriRegimen = dto.sriRegimen;

    // Landing Page & Catálogo Online Público (Fase E3)
    if (dto.heroTitulo !== undefined) data.heroTitulo = dto.heroTitulo;
    if (dto.heroSubtitulo !== undefined) data.heroSubtitulo = dto.heroSubtitulo;
    if (dto.heroBannerUrl !== undefined) data.heroBannerUrl = dto.heroBannerUrl;
    if (dto.heroBackgroundUrl !== undefined) data.heroBackgroundUrl = dto.heroBackgroundUrl;
    if (dto.heroFraseCorta !== undefined) data.heroFraseCorta = dto.heroFraseCorta;
    if (dto.cardTitulo !== undefined) data.cardTitulo = dto.cardTitulo;
    if (dto.cardSubtitulo !== undefined) data.cardSubtitulo = dto.cardSubtitulo;
    if (dto.cardEtiqueta !== undefined) data.cardEtiqueta = dto.cardEtiqueta;
    if (dto.cardGarantia !== undefined) data.cardGarantia = dto.cardGarantia;
    if (dto.sobreNosotros !== undefined) data.sobreNosotros = dto.sobreNosotros;
    if (dto.garantiaTaller !== undefined) data.garantiaTaller = dto.garantiaTaller;
    if (dto.caracteristicasCalidad !== undefined) data.caracteristicasCalidad = dto.caracteristicasCalidad;
    if (dto.materialDestacado !== undefined) data.materialDestacado = dto.materialDestacado;
    if (dto.materialDescripcion !== undefined) data.materialDescripcion = dto.materialDescripcion;
    if (dto.whatsappContacto !== undefined) data.whatsappContacto = dto.whatsappContacto;
    if (dto.facebookUrl !== undefined) data.facebookUrl = dto.facebookUrl;
    if (dto.instagramUrl !== undefined) data.instagramUrl = dto.instagramUrl;
    if (dto.tiktokUrl !== undefined) data.tiktokUrl = dto.tiktokUrl;
    if (dto.mostrarPreciosPublico !== undefined) data.mostrarPreciosPublico = dto.mostrarPreciosPublico;
    if (dto.mostrarStockPublico !== undefined) data.mostrarStockPublico = dto.mostrarStockPublico;

    // Estrategia Comercial (Fase 9: Estándar vs Dinámico)
    if (dto.estrategiaComercialTipo !== undefined) data.estrategiaComercialTipo = dto.estrategiaComercialTipo;
    if (dto.politicaDescuentoVenta !== undefined) (data as any).politicaDescuentoVenta = dto.politicaDescuentoVenta;
    if (dto.margenMinimoDinamico !== undefined) data.margenMinimoDinamico = dto.margenMinimoDinamico;
    if (dto.temporadaComercial !== undefined) data.temporadaComercial = dto.temporadaComercial;
    if (dto.descuentoTemporadaBaja !== undefined) data.descuentoTemporadaBaja = dto.descuentoTemporadaBaja;
    if (dto.diasRotacionTemporadaBaja !== undefined) data.diasRotacionTemporadaBaja = dto.diasRotacionTemporadaBaja;
    if (dto.recargoParPos !== undefined) (data as any).recargoParPos = dto.recargoParPos;

    if (existing) {
      if (
        dto.logoUrl !== undefined &&
        existing.logoUrl &&
        existing.logoUrl !== dto.logoUrl &&
        existing.logoUrl.includes('cloudinary.com')
      ) {
        await this.cloudinary.deleteImage(existing.logoUrl).catch((err) => {
          console.warn('No se pudo eliminar logo anterior de Cloudinary:', err);
        });
      }
      const updated = await this.prisma.businessConfig.update({
        where: { id: existing.id },
        data,
      });

      if (dto.nombre && targetTenantId && dto.sriRazonSocial === undefined) {
        await this.prisma.tenant.update({
          where: { id: targetTenantId },
          data: { name: dto.nombre },
        }).catch(() => null);
      }

      if (dto.autoEmailHabilitado !== undefined || dto.autoWhatsAppHabilitado !== undefined || dto.sriRegimen !== undefined) {
        await this.prisma.businessConfig.updateMany({
          where: { tenant: { name: { not: 'NEXORA_SAAS_PLATFORM' } } },
          data: {
            ...(dto.autoEmailHabilitado !== undefined ? { autoEmailHabilitado: dto.autoEmailHabilitado } : {}),
            ...(dto.autoWhatsAppHabilitado !== undefined ? { autoWhatsAppHabilitado: dto.autoWhatsAppHabilitado } : {}),
            ...(dto.sriRegimen !== undefined ? { sriRegimen: dto.sriRegimen } : {}),
          },
        }).catch(() => null);
      }

      this.logger.log('Configuración del negocio actualizada');

      // Propagar campos visuales de landing a todos los demás tenants
      await this.propagateLandingVisuals(targetTenantId, data);

      return { ...updated, ruc: dto.ruc, firmaPasswordEnc: undefined };
    }

    const created = await this.prisma.businessConfig.create({
      data: {
        ...data,
        nombre: data.nombre || 'Local Comercial',
        tenantId: targetTenantId,
      },
    });

    if (dto.nombre && targetTenantId && dto.sriRazonSocial === undefined) {
      await this.prisma.tenant.update({
        where: { id: targetTenantId },
        data: { name: dto.nombre },
      }).catch(() => null);
    }

    this.logger.log('Configuración del negocio creada');

    // Propagar campos visuales de landing a todos los demás tenants
    await this.propagateLandingVisuals(targetTenantId, data);

    return { ...created, ruc: dto.ruc, firmaPasswordEnc: undefined };
  }

  /**
   * Propaga los campos visuales de la Landing Page (hero, card, fondo, etc.)
   * exclusivamente a las sucursales hijas pertenecientes a la MISMA empresa matriz.
   * Nunca propaga a otras empresas independientes ni a la plataforma SaaS.
   */
  private async propagateLandingVisuals(sourceTenantId: string, data: any) {
    const visualFields: Record<string, any> = {};
    const keys = [
      'heroTitulo', 'heroSubtitulo', 'heroBannerUrl', 'heroBackgroundUrl', 'heroFraseCorta',
      'cardTitulo', 'cardSubtitulo', 'cardEtiqueta', 'cardGarantia',
      'sobreNosotros', 'garantiaTaller', 'caracteristicasCalidad',
      'materialDestacado', 'materialDescripcion',
    ];
    for (const key of keys) {
      if (data[key] !== undefined) {
        visualFields[key] = data[key];
      }
    }

    if (Object.keys(visualFields).length === 0) return;

    try {
      const sourceTenant = await this.prisma.tenant.findUnique({
        where: { id: sourceTenantId },
        include: { businessConfig: true, users: true },
      });
      if (!sourceTenant || sourceTenant.name === 'NEXORA_SAAS_PLATFORM') return;

      const sourceRuc = sourceTenant.businessConfig?.ruc;
      const sourceUserIds = sourceTenant.users.map((u) => u.id);

      const childConfigs = await this.prisma.businessConfig.findMany({
        where: {
          tenantId: { not: sourceTenantId },
          tenant: {
            name: { not: 'NEXORA_SAAS_PLATFORM' },
            OR: [
              { users: { some: { parentId: { in: sourceUserIds } } } },
              ...(sourceRuc ? [{ businessConfig: { ruc: sourceRuc } }] : []),
            ],
          },
        },
        select: { id: true },
      });

      if (childConfigs.length > 0) {
        await this.prisma.businessConfig.updateMany({
          where: { id: { in: childConfigs.map((c) => c.id) } },
          data: visualFields,
        });
        this.logger.log(`Campos visuales propagados a ${childConfigs.length} sucursal(es) de la misma empresa`);
      }
    } catch (err) {
      this.logger.warn('No se pudieron propagar campos visuales a sucursales hijas: ' + (err as any).message);
    }
  }

  // ══════════════════════════════
  // FASE 9: ESTRATEGIA COMERCIAL (ESTÁNDAR VS DINÁMICO)
  // ══════════════════════════════

  async getEstrategiaComercialVigente(tenantId?: string | null) {
    const config = await this.getBusinessConfig(tenantId);
    const tipo = config?.estrategiaComercialTipo || 'ESTANDAR';
    const margenMinimo = Number(config?.margenMinimoDinamico ?? 25);
    const temporadaConfig = config?.temporadaComercial || 'AUTO';
    const descuentoBaja = Number(config?.descuentoTemporadaBaja ?? 10);
    const diasRotacion = Number(config?.diasRotacionTemporadaBaja ?? 30);

    let temporadaEfectiva: 'ALTA' | 'REGULAR' | 'BAJA' = 'REGULAR';
    let motivoTemporada = 'Temporada regular comercial';

    if (temporadaConfig === 'ALTA') {
      temporadaEfectiva = 'ALTA';
      motivoTemporada = 'Fijada manualmente en temporada alta';
    } else if (temporadaConfig === 'BAJA') {
      temporadaEfectiva = 'BAJA';
      motivoTemporada = 'Fijada manualmente en temporada baja';
    } else if (temporadaConfig === 'REGULAR') {
      temporadaEfectiva = 'REGULAR';
      motivoTemporada = 'Fijada manualmente en temporada regular';
    } else {
      // AUTO: evaluar temporadas activas en la BD
      const ahora = new Date();
      const seasonActiva = await this.prisma.season.findFirst({
        where: {
          tenantId: config.tenantId,
          activa: true,
          fechaInicio: { lte: ahora },
          fechaFin: { gte: ahora },
        },
      });

      if (seasonActiva) {
        if (seasonActiva.tipo === 'INICIO_CLASES' || seasonActiva.tipo === 'NAVIDAD' || seasonActiva.tipo === 'FIESTAS_LOCALES') {
          temporadaEfectiva = 'ALTA';
          motivoTemporada = `Temporada alta activa: ${seasonActiva.nombre}`;
        } else {
          temporadaEfectiva = 'REGULAR';
          motivoTemporada = `Temporada activa: ${seasonActiva.nombre}`;
        }
      } else {
        // Estacionalidad mensual en la sierra ecuatoriana (calzado escolar / festivo)
        const mes = ahora.getMonth(); // 0=Enero, 7=Agosto, 8=Septiembre, 11=Diciembre
        if (mes === 7 || mes === 8 || mes === 11) {
          temporadaEfectiva = 'ALTA';
          motivoTemporada = mes === 11 ? 'Diciembre (Navidad y Fin de Año)' : 'Agosto - Septiembre (Inicio de Clases Sierra)';
        } else if (mes === 4 || mes === 5) {
          temporadaEfectiva = 'BAJA';
          motivoTemporada = 'Mayo - Junio (Periodo inter-campaña de menor demanda)';
        } else {
          temporadaEfectiva = 'REGULAR';
          motivoTemporada = 'Ciclo comercial regular';
        }
      }
    }

    return {
      estrategiaComercialTipo: tipo,
      politicaDescuentoVenta: (config as any)?.politicaDescuentoVenta || 'LIBRE',
      temporadaConfigurada: temporadaConfig,
      temporadaEfectiva,
      motivoTemporada,
      margenMinimoDinamico: margenMinimo,
      descuentoTemporadaBaja: descuentoBaja,
      diasRotacionTemporadaBaja: diasRotacion,
      recargoParPos: Number((config as any)?.recargoParPos ?? 0),
      reglas: {
        validarMargenMinimo: tipo === 'DINAMICO' && (temporadaEfectiva === 'ALTA' || temporadaEfectiva === 'REGULAR'),
        habilitarPromocionesBaja: tipo === 'DINAMICO' && temporadaEfectiva === 'BAJA',
        permitirDescuentoManual: ((config as any)?.politicaDescuentoVenta || 'LIBRE') === 'LIBRE',
      },
    };
  }

  // ══════════════════════════════
  // NIVELES DE CRÉDITO (SCORING)
  // ══════════════════════════════

  async getNivelesCredito(tenantId?: string | null) {
    return getCreditLevelConfigsForTenant(this.prisma, this.encryption, tenantId);
  }

  async updateNivelesCredito(
    niveles: Array<{ nivel: NivelCredito; limiteDolares: number; plazoDias: number; comprasRequeridas: number }>,
    tenantId?: string | null,
  ) {
    const { rootTenantId, orgTenantIds } = await resolveOrganizationContext(
      this.prisma,
      this.encryption,
      tenantId,
    );

    const results: any[] = [];
    for (const item of niveles) {
      const limiteDolares = Math.max(0, Number(item.limiteDolares) || 0);
      const plazoDias = Math.max(0, Math.round(Number(item.plazoDias) || 0));
      const comprasRequeridas = Math.max(0, Math.round(Number(item.comprasRequeridas) || 0));

      let updated: any;
      if (this.prisma.creditLevelConfig?.findFirst) {
        const existing = await this.prisma.creditLevelConfig.findFirst({
          where: { tenantId: rootTenantId, nivel: item.nivel },
        });
        if (existing && this.prisma.creditLevelConfig?.update) {
          updated = await this.prisma.creditLevelConfig.update({
            where: { id: existing.id },
            data: {
              limiteDolares,
              plazoDias,
              comprasRequeridas,
            },
          });
        } else if (this.prisma.creditLevelConfig?.create) {
          updated = await this.prisma.creditLevelConfig.create({
            data: {
              tenantId: rootTenantId,
              nivel: item.nivel,
              limiteDolares,
              plazoDias,
              comprasRequeridas,
            },
          });
        }
      } else if ((this.prisma.creditLevelConfig as any)?.upsert) {
        updated = await (this.prisma.creditLevelConfig as any).upsert({
          where: { nivel: item.nivel },
          update: {
            limiteDolares,
            plazoDias,
            comprasRequeridas,
          },
          create: {
            tenantId: rootTenantId,
            nivel: item.nivel,
            limiteDolares,
            plazoDias,
            comprasRequeridas,
          },
        });
      }

      results.push(
        updated || {
          tenantId: rootTenantId,
          nivel: item.nivel,
          limiteDolares,
          plazoDias,
          comprasRequeridas,
        },
      );

      // Sincroniza el límite de crédito únicamente de los clientes pertenecientes a esta organización
      if (this.prisma.client?.updateMany) {
        const clientWhere: any =
          orgTenantIds.length > 0
            ? { tenantId: { in: orgTenantIds }, nivelCredito: item.nivel }
            : { nivelCredito: item.nivel };
        await this.prisma.client.updateMany({
          where: clientWhere,
          data: { limiteCredito: limiteDolares },
        });
      }
    }

    // Reevalúa nivel y límite de clientes de esta organización según los nuevos umbrales
    // respetando clientes degradados por mora o ajustados manualmente por el administrador.
    if (this.prisma.client?.findMany && this.prisma.client?.update) {
      const todasConfigs = await getCreditLevelConfigsForTenant(
        this.prisma,
        this.encryption,
        tenantId,
      );

      const configsNorm = (todasConfigs.length > 0 ? todasConfigs : results).map((c: any) => ({
        nivel: c.nivel as NivelCredito,
        comprasRequeridas: Number(c.comprasRequeridas ?? 0),
        limiteDolares: Number(c.limiteDolares ?? 0),
      }));

      if (configsNorm.length > 0) {
        const eligibleWhere: any =
          orgTenantIds.length > 0
            ? { tenantId: { in: orgTenantIds }, atrasoConsecutivo: 0 }
            : { atrasoConsecutivo: 0 };

        const clientesElegibles = await this.prisma.client.findMany({
          where: eligibleWhere,
          include: {
            creditScoreHistory: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { motivo: true },
            },
          },
        });

        for (const cli of clientesElegibles) {
          const ultimoMotivo = cli.creditScoreHistory?.[0]?.motivo;
          if (ultimoMotivo === 'AJUSTE_MANUAL') continue;

          const scoreObj = ScoreCredito.create(
            Number(cli.totalCompras ?? 0),
            Number(cli.comprasSinAtraso ?? 0),
            Number(cli.atrasoConsecutivo ?? 0),
            NivelCreditoVO.create(cli.nivelCredito),
          );
          const nivelElegible = scoreObj.calcularNivelElegible(configsNorm);

          if (nivelElegible.value !== cli.nivelCredito) {
            const confNivel = configsNorm.find((c) => c.nivel === nivelElegible.value);
            await this.prisma.client.update({
              where: { id: cli.id },
              data: {
                nivelCredito: nivelElegible.value,
                limiteCredito: confNivel ? confNivel.limiteDolares : 0,
              },
            });
          }
        }
      }
    }

    return results;
  }

  // ══════════════════════════════
  // GEOLOCALIZACIÓN DE VENDEDORES
  // ══════════════════════════════

  async registrarUbicacionVendedor(userId: string, lat: number, lng: number, direccion?: string) {
    return this.prisma.vendorLocation.create({
      data: {
        userId,
        lat,
        lng,
        direccion: direccion || undefined,
      },
    });
  }

  async obtenerUbicacionesVendedores(tenantId?: string | null) {
    const where: any = {
      rol: { in: ['ROL_VENDEDOR', 'ROL_BODEGUERO', 'ROL_ADMIN'] },
    };
    if (tenantId) {
      where.tenantId = tenantId;
    }

    const vendedores = await this.prisma.user.findMany({
      where,
      select: {
        id: true,
        nombre: true,
        email: true,
        rol: true,
        tenantId: true,
        tenant: { select: { name: true } },
        vendorLocations: {
          take: 1,
          orderBy: { timestamp: 'desc' },
        },
      },
    });

    return vendedores.map((v) => ({
      id: v.id,
      nombre: v.nombre,
      email: v.email,
      rol: v.rol,
      tenantId: v.tenantId,
      sucursal: v.tenant?.name || 'General',
      ultimaUbicacion: v.vendorLocations[0] || null,
    }));
  }

  /**
   * Guarda la ruta del archivo .p12 (o su contenido en base64 para persistencia en nube) y su contraseña cifrada con AES-256
   */
  async guardarFirmaP12(tenantId: string, filePath: string, password: string, originalName?: string) {
    let config = await this.prisma.businessConfig.findUnique({ where: { tenantId } });
    if (!config) {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      config = await this.prisma.businessConfig.create({
        data: {
          tenantId,
          nombre: tenant?.name || 'Local Comercial',
          direccion: 'Cevallos, Tungurahua',
          ruc: this.encryption.encrypt('0000000000001'),
        },
      });
    }

    const encryptedPassword = this.encryption.encrypt(password);
    const safeName = originalName ? originalName.replace(/[^\w\.\-\_]/g, '_') : 'FirmaSegura-1804884664-CHRISTOPHER_ED.p12';

    // Leer el archivo .p12 y guardarlo como Base64 con metadato de nombre en la base de datos
    let p12Data = filePath;
    try {
      if (fs.existsSync(filePath)) {
        const buffer = fs.readFileSync(filePath);
        p12Data = `data:name=${encodeURIComponent(safeName)};base64,${buffer.toString('base64')}`;
      }
    } catch (err: any) {
      this.logger.warn(`No se pudo leer buffer para base64: ${err.message}`);
    }

    const updated = await this.prisma.businessConfig.update({
      where: { id: config.id },
      data: {
        firmaP12Path: p12Data,
        firmaPasswordEnc: encryptedPassword,
      },
    });

    this.logger.log(`Firma electrónica .p12 (${safeName}) guardada y persistida en BD para tenant ${tenantId}`);
    return {
      ...updated,
      firmaPasswordEnc: undefined,
      tieneP12: true,
      firmaNombre: safeName,
    };
  }

  /**
   * Elimina el archivo y credenciales de firma electrónica del negocio
   */
  async eliminarFirmaP12(tenantId: string) {
    const config = await this.prisma.businessConfig.findUnique({ where: { tenantId } });
    if (!config) {
      throw new NotFoundException('Configuración del negocio no encontrada');
    }

    if (config.firmaP12Path && !config.firmaP12Path.startsWith('base64:')) {
      try {
        if (fs.existsSync(config.firmaP12Path)) {
          fs.unlinkSync(config.firmaP12Path);
        }
      } catch (err: any) {
        this.logger.warn(`No se pudo eliminar archivo físico de firma: ${err.message}`);
      }
    }

    const updated = await this.prisma.businessConfig.update({
      where: { id: config.id },
      data: {
        firmaP12Path: null,
        firmaPasswordEnc: null,
      },
    });

    this.logger.log(`Firma electrónica eliminada para tenant ${tenantId}`);
    return { success: true, tieneP12: false };
  }

  // ══════════════════════════════
  // SEASONS (Temporadas)
  // ══════════════════════════════

  async getAllSeasons(tenantId?: string | null) {
    const where: any = {};
    if (tenantId) {
      where.tenantId = tenantId;
    }
    return this.prisma.season.findMany({ where, orderBy: { fechaInicio: 'desc' } });
  }

  async createSeason(dto: CreateSeasonDto, tenantId: string) {
    const season = await this.prisma.season.create({
      data: {
        nombre: dto.nombre,
        tipo: dto.tipo,
        fechaInicio: new Date(dto.fechaInicio),
        fechaFin: new Date(dto.fechaFin),
        tenantId,
      },
    });
    this.logger.log(`Temporada creada: ${season.nombre}`);
    return season;
  }

  async updateSeason(id: string, dto: UpdateSeasonDto) {
    const existing = await this.prisma.season.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Temporada no encontrada');

    const data: Record<string, unknown> = {};
    if (dto.nombre !== undefined) data.nombre = dto.nombre;
    if (dto.tipo !== undefined) data.tipo = dto.tipo;
    if (dto.fechaInicio !== undefined) data.fechaInicio = new Date(dto.fechaInicio);
    if (dto.fechaFin !== undefined) data.fechaFin = new Date(dto.fechaFin);
    if (dto.activa !== undefined) data.activa = dto.activa;

    return this.prisma.season.update({ where: { id }, data });
  }

  async deleteSeason(id: string) {
    const existing = await this.prisma.season.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Temporada no encontrada');
    await this.prisma.season.delete({ where: { id } });
    this.logger.log(`Temporada eliminada: ${existing.nombre}`);
    return { message: 'Temporada eliminada' };
  }

  // ══════════════════════════════
  // SERIES CONFIG
  // ══════════════════════════════

  async getAllSeries() {
    const CANONICAL_BASE = [
      { nombre: 'ADULTO', desde: 38, hasta: 42 },
      { nombre: 'JUVENIL', desde: 34, hasta: 38 },
      { nombre: 'NINO', desde: 27, hasta: 32 },
      { nombre: 'NINO_PEQUENO_A', desde: 21, hasta: 26 },
      { nombre: 'BEBE', desde: 18, hasta: 20 },
      { nombre: 'TALLA_GRANDE', desde: 43, hasta: 45 },
    ];
    for (const c of CANONICAL_BASE) {
      let s = await this.prisma.seriesConfig.findUnique({
        where: { nombre: c.nombre },
        include: { tallas: true },
      });
      if (!s) {
        s = await this.prisma.seriesConfig.create({
          data: { nombre: c.nombre },
          include: { tallas: true },
        });
      }
      for (let n = c.desde; n <= c.hasta; n++) {
        const hasTalla = s.tallas.some(t => t.numero === n);
        if (!hasTalla) {
          await this.prisma.tallaConfig.create({
            data: { numero: n, serieId: s.id },
          });
        }
      }
    }

    return this.prisma.seriesConfig.findMany({
      include: { tallas: { orderBy: { numero: 'asc' } } },
      orderBy: { nombre: 'asc' },
    });
  }

  async createSeries(dto: CreateSeriesDto) {
    const exists = await this.prisma.seriesConfig.findUnique({
      where: { nombre: dto.nombre },
    });
    if (exists) throw new ConflictException(`La serie "${dto.nombre}" ya existe`);

    const series = await this.prisma.seriesConfig.create({
      data: { nombre: dto.nombre },
    });
    this.logger.log(`Serie creada: ${series.nombre}`);
    return series;
  }

  async toggleSeriesActiva(id: string) {
    const existing = await this.prisma.seriesConfig.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Serie no encontrada');

    return this.prisma.seriesConfig.update({
      where: { id },
      data: { activa: !existing.activa },
    });
  }

  /**
   * Crea una serie completa con su rango de tallas generado automáticamente.
   */
  async createSeriesWithTallas(dto: CreateSeriesWithTallasDto) {
    const nombreUpper = dto.nombre.toUpperCase().trim().replace(/\s+/g, '_');

    const exists = await this.prisma.seriesConfig.findUnique({
      where: { nombre: nombreUpper },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });
    if (exists) {
      // Si la serie ya existe, actualizar su rango de tallas con las nuevas tallas recibidas
      return this.updateSeries(exists.id, {
        tallasDesde: dto.tallasDesde,
        tallasHasta: dto.tallasHasta,
      });
    }

    if (dto.tallasHasta < dto.tallasDesde) {
      throw new ConflictException('El rango de tallas es inválido: "tallasHasta" debe ser >= "tallasDesde"');
    }

    const series = await this.prisma.seriesConfig.create({
      data: { nombre: nombreUpper },
    });

    // Generar tallas del rango
    const tallasData: { id: string; numero: number; serieId: string }[] = [];
    for (let n = dto.tallasDesde; n <= dto.tallasHasta; n++) {
      tallasData.push({ id: crypto.randomUUID(), numero: n, serieId: series.id });
    }

    await this.prisma.tallaConfig.createMany({ data: tallasData });

    this.logger.log(`Serie "${nombreUpper}" creada con tallas ${dto.tallasDesde}-${dto.tallasHasta}`);

    return this.prisma.seriesConfig.findUnique({
      where: { id: series.id },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });
  }

  /**
   * Actualiza una serie existente: nombre y/o rango de tallas.
   * Si se cambian las tallas, elimina las antiguas sin stock y crea las nuevas.
   */
  async updateSeries(id: string, dto: UpdateSeriesDto) {
    const existing = await this.prisma.seriesConfig.findUnique({
      where: { id },
      include: { tallas: true },
    });
    if (!existing) throw new NotFoundException('Serie no encontrada');

    const CANONICAL_NAMES = ['ADULTO', 'JUVENIL', 'NINO', 'NINO_PEQUENO_A', 'BEBE', 'TALLA_GRANDE'];
    const esCanonica = CANONICAL_NAMES.includes(existing.nombre);

    // Actualizar nombre si se proporcionó (las series canónicas nunca cambian su nombre oficial)
    if (dto.nombre && !esCanonica) {
      const nombreUpper = dto.nombre.toUpperCase().trim().replace(/\s+/g, '_');
      const conflict = await this.prisma.seriesConfig.findFirst({
        where: { nombre: nombreUpper, id: { not: id } },
      });
      if (conflict) throw new ConflictException(`Ya existe una serie con el nombre "${nombreUpper}"`);

      await this.prisma.seriesConfig.update({
        where: { id },
        data: { nombre: nombreUpper },
      });
    }

    // Reconfigurar tallas si se proporcionó rango
    if (dto.tallasDesde !== undefined && dto.tallasHasta !== undefined) {
      if (dto.tallasHasta < dto.tallasDesde) {
        throw new ConflictException('El rango de tallas es inválido');
      }

      const nuevosNumeros = new Set<number>();
      for (let n = dto.tallasDesde; n <= dto.tallasHasta; n++) {
        nuevosNumeros.add(n);
      }

      // Determinar tallas a agregar y a eliminar
      const tallasExistentes = existing.tallas;
      const numerosExistentes = new Set(tallasExistentes.map(t => t.numero));

      // Tallas a eliminar: las que ya no están en el nuevo rango
      const tallasParaEliminar = tallasExistentes.filter(t => !nuevosNumeros.has(t.numero));

      // Antes de eliminar, verificar que no tengan stock asociado
      for (const talla of tallasParaEliminar) {
        const stockCount = await this.prisma.stockByTalla.count({
          where: { tallaId: talla.id },
        });
        if (stockCount > 0) {
          // Eliminar el stock asociado a esta talla
          await this.prisma.stockByTalla.deleteMany({
            where: { tallaId: talla.id },
          });
          this.logger.warn(`Eliminado stock de talla ${talla.numero} al reconfigurar serie ${existing.nombre}`);
        }
        await this.prisma.tallaConfig.delete({ where: { id: talla.id } });
      }

      // Tallas a agregar: las que son nuevas
      const tallasParaAgregar: { id: string; numero: number; serieId: string }[] = [];
      for (const num of nuevosNumeros) {
        if (!numerosExistentes.has(num)) {
          tallasParaAgregar.push({ id: crypto.randomUUID(), numero: num, serieId: id });
        }
      }

      if (tallasParaAgregar.length > 0) {
        await this.prisma.tallaConfig.createMany({ data: tallasParaAgregar });

        // Auto-crear registros de stockByTalla en 0 para todos los productos existentes que usan esta serie
        const productosConEstaSerie = await this.prisma.product.findMany({
          where: { serieId: id },
          select: { id: true },
        });

        if (productosConEstaSerie.length > 0) {
          const nuevosStocks: { id: string; productId: string; tallaId: string; quantity: number; reservedQuantity: number; minStock: number }[] = [];
          for (const prod of productosConEstaSerie) {
            for (const tAgregada of tallasParaAgregar) {
              nuevosStocks.push({
                id: crypto.randomUUID(),
                productId: prod.id,
                tallaId: tAgregada.id,
                quantity: 0,
                reservedQuantity: 0,
                minStock: 0,
              });
            }
          }
          await this.prisma.stockByTalla.createMany({
            data: nuevosStocks,
            skipDuplicates: true,
          });
          this.logger.log(`Creados ${nuevosStocks.length} registros de StockByTalla para la serie ${existing.nombre}`);
        }
      }

      this.logger.log(`Serie "${existing.nombre}" reconfigurada: tallas ${dto.tallasDesde}-${dto.tallasHasta}`);
    }

    return this.prisma.seriesConfig.findUnique({
      where: { id },
      include: { tallas: { orderBy: { numero: 'asc' } } },
    });
  }

  /**
   * Elimina una serie si no tiene productos asociados.
   */
  async deleteSeries(id: string) {
    const CANONICAL_NAMES = ['ADULTO', 'JUVENIL', 'NINO', 'NINO_PEQUENO_A', 'BEBE', 'TALLA_GRANDE'];

    const existing = await this.prisma.seriesConfig.findUnique({
      where: { id },
      include: { products: { select: { id: true } }, tallas: true },
    });
    if (!existing) throw new NotFoundException('Serie no encontrada');

    // Proteger las 6 series canónicas de eliminación accidental
    if (CANONICAL_NAMES.includes(existing.nombre)) {
      throw new ConflictException(
        `No se puede eliminar la serie canónica "${existing.nombre}". Solo se pueden eliminar series duplicadas o personalizadas.`
      );
    }

    // Si la serie duplicada tiene productos asociados, reasignarlos a la serie canónica correspondiente
    if (existing.products.length > 0) {
      // Intentar encontrar la serie canónica por nombre base (ej. "ADULTO_(38-42)" -> "ADULTO")
      const cleanName = existing.nombre.replace(/\s*\(\d+-\d+\)/g, '').replace(/_\(\d+-\d+\)/g, '').trim();
      let canonicalSerie = await this.prisma.seriesConfig.findFirst({
        where: { nombre: cleanName, id: { not: id } },
      });

      // Si no se encuentra por nombre limpio, buscar por coincidencia parcial en las canónicas
      if (!canonicalSerie) {
        for (const canonName of CANONICAL_NAMES) {
          if (cleanName.toUpperCase().includes(canonName) || canonName.includes(cleanName.toUpperCase())) {
            canonicalSerie = await this.prisma.seriesConfig.findFirst({
              where: { nombre: canonName },
            });
            if (canonicalSerie) break;
          }
        }
      }

      if (canonicalSerie) {
        // Reasignar todos los productos de la serie duplicada a la serie canónica
        await this.prisma.product.updateMany({
          where: { serieId: id },
          data: { serieId: canonicalSerie.id },
        });
        this.logger.log(`Reasignados ${existing.products.length} producto(s) de "${existing.nombre}" a "${canonicalSerie.nombre}"`);
      } else {
        // Si no hay serie canónica de respaldo, desvincular los productos (serieId = null)
        await this.prisma.product.updateMany({
          where: { serieId: id },
          data: { serieId: null as any },
        });
        this.logger.warn(`Desvinculados ${existing.products.length} producto(s) de serie "${existing.nombre}" (sin serie canónica de respaldo)`);
      }
    }

    // Eliminar stock asociado a las tallas de esta serie
    const tallaIds = existing.tallas.map(t => t.id);
    if (tallaIds.length > 0) {
      await this.prisma.stockByTalla.deleteMany({
        where: { tallaId: { in: tallaIds } },
      });
    }

    // Eliminar tallas asociadas
    await this.prisma.tallaConfig.deleteMany({ where: { serieId: id } });
    await this.prisma.seriesConfig.delete({ where: { id } });

    this.logger.log(`Serie duplicada "${existing.nombre}" eliminada correctamente`);
    return { message: `Serie "${existing.nombre}" eliminada correctamente` };
  }

  // ══════════════════════════════
  // TALLA CONFIG
  // ══════════════════════════════

  async createTalla(dto: CreateTallaDto) {
    const series = await this.prisma.seriesConfig.findUnique({
      where: { id: dto.serieId },
    });
    if (!series) throw new NotFoundException('Serie no encontrada');

    const talla = await this.prisma.tallaConfig.create({
      data: { numero: dto.numero, serieId: dto.serieId },
    });
    this.logger.log(`Talla ${dto.numero} creada para serie ${series.nombre}`);
    return talla;
  }

  async deleteTalla(id: string) {
    const existing = await this.prisma.tallaConfig.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Talla no encontrada');
    await this.prisma.tallaConfig.delete({ where: { id } });
    return { message: 'Talla eliminada' };
  }

  // ══════════════════════════════
  // SUCURSALES (Gestión Multi-Sucursal por Empresa)
  // ══════════════════════════════

  /**
   * Obtiene la lista de IDs de tenants pertenecientes a la misma empresa.
   */
  async getOrganizationTenantIds(tenantId: string): Promise<string[]> {
    if (!tenantId) return [];
    const mainTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { businessConfig: true },
    });
    if (!mainTenant) return [tenantId];

    const safeDecryptRuc = (encRuc?: string | null) => {
      if (!encRuc) return '';
      const dec = this.encryption.decrypt(encRuc);
      return dec === '0000000000001' ? '' : (dec || '');
    };

    const plainRuc = mainTenant.businessConfig?.ruc
      ? safeDecryptRuc(mainTenant.businessConfig.ruc)
      : null;

    const allTenants = await this.prisma.tenant.findMany({
      include: { businessConfig: true, users: true },
    });

    const mainTenantUsers = await this.prisma.user.findMany({
      where: {
        OR: [
          { tenantId },
          { rol: { in: [Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN] } },
        ],
      },
      select: { id: true, parentId: true },
    });
    const mainUserIds = new Set<string>(mainTenantUsers.map((u) => u.id));
    for (const u of mainTenantUsers) {
      if (u.parentId) mainUserIds.add(u.parentId);
    }

    const matching = allTenants.filter((t) => {
      if (t.id === tenantId) return true;
      if (plainRuc && t.businessConfig?.ruc && safeDecryptRuc(t.businessConfig.ruc) === plainRuc) {
        return true;
      }
      if (t.users.some((u) => (u.parentId && mainUserIds.has(u.parentId)) || mainUserIds.has(u.id))) {
        return true;
      }
      return false;
    });

    return Array.from(new Set(matching.map((t) => t.id)));
  }

  /**
   * Obtiene la lista de todas las sucursales pertenecientes a la organización.
   */
  async getSucursales(tenantId: string, isGlobal: boolean = true) {
    const safeDecryptRuc = (encRuc?: string | null) => {
      if (!encRuc) return '';
      const dec = this.encryption.decrypt(encRuc);
      return dec === '0000000000001' ? '' : (dec || '');
    };

    const allTenants = await this.prisma.tenant.findMany({
      include: {
        businessConfig: {
          select: {
            nombre: true,
            direccion: true,
            telefono: true,
            email: true,
            logoUrl: true,
            ruc: true,
          },
        },
        users: {
          select: {
            id: true,
            parentId: true,
            rol: true,
          },
        },
        _count: {
          select: {
            users: true,
            orders: true,
            productModels: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!tenantId) {
      return allTenants.map((s) => ({
        id: s.id,
        name: s.name,
        active: s.active,
        isMatriz: false,
        isCurrent: false,
        ruc: safeDecryptRuc(s.businessConfig?.ruc),
        isRucPropio: false,
        rucMatriz: '',
        direccion: s.businessConfig?.direccion || 'Sin dirección',
        telefono: s.businessConfig?.telefono || '',
        email: s.businessConfig?.email || '',
        stats: {
          usuarios: s._count.users,
          pedidos: s._count.orders,
          modelos: s._count.productModels,
        },
        createdAt: s.createdAt,
      }));
    }

    const mainTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { businessConfig: true },
    });

    const plainRucMatriz = mainTenant?.businessConfig?.ruc
      ? safeDecryptRuc(mainTenant.businessConfig.ruc)
      : '';

    // Encontrar todos los usuarios de la matriz para asociar sucursales creadas bajo cualquiera de ellos
    const mainTenantUsers = await this.prisma.user.findMany({
      where: {
        OR: [
          { tenantId },
          { rol: { in: [Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN] } },
        ],
      },
      select: { id: true, parentId: true },
    });
    const mainUserIds = new Set<string>(mainTenantUsers.map((u) => u.id));
    for (const u of mainTenantUsers) {
      if (u.parentId) mainUserIds.add(u.parentId);
    }

    const matching = allTenants.filter((s) => {
      if (!s.active) return false;
      if (s.id === tenantId) return true;
      if (plainRucMatriz && s.businessConfig?.ruc && safeDecryptRuc(s.businessConfig.ruc) === plainRucMatriz) {
        return true;
      }
      if (s.users.some((u) => (u.parentId && mainUserIds.has(u.parentId)) || mainUserIds.has(u.id))) {
        return true;
      }
      return false;
    });

    return matching.map((s) => {
      const sucursalRuc = safeDecryptRuc(s.businessConfig?.ruc);
      const isMatriz = s.id === tenantId;
      const isRucPropio = !isMatriz && Boolean(sucursalRuc && sucursalRuc !== plainRucMatriz);

      return {
        id: s.id,
        name: s.name,
        active: s.active,
        isMatriz,
        isCurrent: s.id === tenantId,
        ruc: sucursalRuc || plainRucMatriz || '',
        isRucPropio,
        rucMatriz: plainRucMatriz,
        direccion: s.businessConfig?.direccion || 'Sin dirección',
        telefono: s.businessConfig?.telefono || '',
        email: s.businessConfig?.email || '',
        stats: {
          usuarios: s._count.users,
          pedidos: s._count.orders,
          modelos: s._count.productModels,
        },
        createdAt: s.createdAt,
      };
    });
  }

  /**
   * Crea una nueva sucursal para la empresa del Administrador.
   */
  async createSucursal(
    tenantId: string,
    data: {
      name: string;
      ruc?: string;
      direccion?: string;
      telefono?: string;
      email?: string;
      adminEmail?: string;
      adminNombre?: string;
      adminPassword?: string;
    },
  ) {
    const currentTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { businessConfig: true },
    });

    if (!currentTenant) throw new NotFoundException('Empresa no encontrada');

    // Verificar nombre duplicado (insensible a mayúsculas)
    const cleanName = data.name.trim();
    const duplicateName = await this.prisma.tenant.findFirst({
      where: { name: { equals: cleanName, mode: 'insensitive' } },
    });
    if (duplicateName) {
      throw new ConflictException(`Ya existe una empresa o sucursal con el nombre "${cleanName}". Por favor elija un nombre diferente.`);
    }

    // Obtener admin principal del tenant para asociar parentId
    const mainAdmin = await this.prisma.user.findFirst({
      where: { tenantId, rol: { in: [Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN] } },
    });

    const sucursal = await this.prisma.$transaction(async (tx) => {
      // 1. Crear el tenant de la sucursal
      const childTenant = await tx.tenant.create({
        data: {
          name: data.name.trim(),
          active: true,
        },
      });

      // 2. Determinar RUC: Si el usuario coloca RUC propio, se usa ese; si no, hereda el RUC matriz
      let sucursalRucEnc: string;
      const cleanCustomRuc = data.ruc && data.ruc.trim() ? data.ruc.replace(/\D/g, '').slice(0, 13) : '';

      if (cleanCustomRuc) {
        sucursalRucEnc = this.encryption.encrypt(cleanCustomRuc);
      } else {
        const currentRuc = currentTenant.businessConfig?.ruc;
        sucursalRucEnc = currentRuc || this.encryption.encrypt('');
        if (currentRuc) {
          const decrypted = this.encryption.decrypt(currentRuc);
          if (!decrypted || decrypted === '0000000000001') {
            sucursalRucEnc = this.encryption.encrypt('');
          }
        }
      }

      // 3. Crear configuración comercial inicial para la sucursal sin datos inventados
      let rawTelDigits = data.telefono && data.telefono.trim() ? data.telefono.replace(/\D/g, '') : '';
      if (rawTelDigits.startsWith('593') && rawTelDigits.length === 12) {
        rawTelDigits = '0' + rawTelDigits.slice(3);
      } else if (rawTelDigits.startsWith('9') && rawTelDigits.length === 9) {
        rawTelDigits = '0' + rawTelDigits;
      }
      const cleanTelefono = rawTelDigits ? rawTelDigits.slice(0, 15) : null;

      const cleanEmail = data.email && data.email.trim()
        ? data.email.trim().toLowerCase()
        : null;

      await tx.businessConfig.create({
        data: {
          tenantId: childTenant.id,
          nombre: data.name.trim(),
          ruc: sucursalRucEnc,
          direccion: data.direccion?.trim() || 'Cevallos, Ecuador',
          telefono: cleanTelefono,
          email: cleanEmail,
          logoUrl: currentTenant.businessConfig?.logoUrl,
          primaryColor: currentTenant.businessConfig?.primaryColor || '#0F172A',
        },
      });

      // 4. Crear usuario encargado si se proporcionó
      if (data.adminEmail && data.adminPassword) {
        const passwordHash = await bcrypt.hash(data.adminPassword, 12);
        await tx.user.create({
          data: {
            email: data.adminEmail.trim().toLowerCase(),
            nombre: data.adminNombre?.trim() || `Encargado ${data.name.trim()}`,
            rol: Rol.ROL_ADMIN,
            esAdminGeneral: false,
            passwordHash,
            activo: true,
            tenantId: childTenant.id,
            parentId: mainAdmin?.id || null,
          },
        });
      } else if (mainAdmin) {
        // 4b. Sin admin explícito: crear usuario-vínculo del admin principal
        // para que getSucursales detecte esta sucursal via parentId
        const passwordHash = await bcrypt.hash(
          `link_${childTenant.id}_${Date.now()}`,
          12,
        );
        await tx.user.create({
          data: {
            email: `admin_${childTenant.id.slice(0, 8)}@sucursal.internal`,
            nombre: `Admin ${data.name.trim()}`,
            rol: Rol.ROL_ADMIN,
            esAdminGeneral: false,
            passwordHash,
            activo: true,
            tenantId: childTenant.id,
            parentId: mainAdmin.id,
          },
        });
      }

      return childTenant;
    });

    this.logger.log(`Nueva sucursal creada: "${sucursal.name}"`);
    return this.getSucursales(tenantId);
  }

  /**
   * Actualiza los datos de una sucursal (nombre, dirección, teléfono, email, RUC, estado).
   */
  async updateSucursal(
    tenantId: string,
    sucursalId: string,
    data: {
      name?: string;
      ruc?: string;
      direccion?: string;
      telefono?: string;
      email?: string;
      active?: boolean;
    },
  ) {
    const sucursal = await this.prisma.tenant.findUnique({
      where: { id: sucursalId },
      include: { businessConfig: true },
    });

    if (!sucursal) {
      throw new NotFoundException('Sucursal no encontrada');
    }

    const mainTenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { businessConfig: true },
    });

    // Verificar nombre duplicado al actualizar (insensible a mayúsculas)
    if (data.name && data.name.trim()) {
      const duplicateName = await this.prisma.tenant.findFirst({
        where: {
          name: { equals: data.name.trim(), mode: 'insensitive' },
          id: { not: sucursalId },
        },
      });
      if (duplicateName) {
        throw new ConflictException(`Ya existe una empresa o sucursal con el nombre "${data.name.trim()}". Por favor elija un nombre diferente.`);
      }
    }

    await this.prisma.$transaction(async (tx) => {
      // Actualizar Tenant
      if (data.name !== undefined || data.active !== undefined) {
        await tx.tenant.update({
          where: { id: sucursalId },
          data: {
            ...(data.name !== undefined && { name: data.name.trim() }),
            ...(data.active !== undefined && { active: data.active }),
          },
        });
      }

      // Actualizar BusinessConfig
      if (sucursal.businessConfig) {
        const configData: any = {};
        if (data.name !== undefined) configData.nombre = data.name.trim();
        if (data.direccion !== undefined) configData.direccion = data.direccion?.trim() || 'Cevallos, Ecuador';
        if (data.telefono !== undefined) {
          let rawTelDigits = data.telefono && data.telefono.trim() ? data.telefono.replace(/\D/g, '') : '';
          if (rawTelDigits.startsWith('593') && rawTelDigits.length === 12) {
            rawTelDigits = '0' + rawTelDigits.slice(3);
          } else if (rawTelDigits.startsWith('9') && rawTelDigits.length === 9) {
            rawTelDigits = '0' + rawTelDigits;
          }
          configData.telefono = rawTelDigits ? rawTelDigits.slice(0, 15) : null;
        }
        if (data.email !== undefined) {
          configData.email = data.email && data.email.trim()
            ? data.email.trim().toLowerCase()
            : null;
        }

        // Si se envía RUC en la actualización
        if (data.ruc !== undefined) {
          const cleanCustomRuc = data.ruc && data.ruc.trim() ? data.ruc.replace(/\D/g, '').slice(0, 13) : '';
          if (cleanCustomRuc) {
            configData.ruc = this.encryption.encrypt(cleanCustomRuc);
          } else {
            // Si lo limpia, hereda el RUC de la matriz
            const mainRuc = mainTenant?.businessConfig?.ruc;
            configData.ruc = mainRuc || this.encryption.encrypt('');
          }
        }

        if (Object.keys(configData).length > 0) {
          await tx.businessConfig.update({
            where: { id: sucursal.businessConfig.id },
            data: configData,
          });
        }
      }
    });

    this.logger.log(`Sucursal "${data.name || sucursal.name}" actualizada`);
    return this.getSucursales(tenantId);
  }

  /**
   * Elimina una sucursal si no contiene historial de transacciones.
   */
  async deleteSucursal(tenantId: string, sucursalId: string) {
    if (tenantId === sucursalId) {
      throw new BadRequestException('No es posible eliminar la Matriz Principal de la empresa.');
    }

    const sucursal = await this.prisma.tenant.findUnique({
      where: { id: sucursalId },
      include: {
        _count: {
          select: {
            orders: true,
            saleNotes: true,
            cobros: true,
            deudas: true,
            gastos: true,
            users: true,
          },
        },
      },
    });

    if (!sucursal) {
      throw new NotFoundException('Sucursal no encontrada.');
    }

    // Proteger integridad contable si tiene pedidos o notas de venta registradas
    if (sucursal._count.orders > 0 || sucursal._count.saleNotes > 0) {
      throw new BadRequestException(
        `No se puede eliminar la sucursal "${sucursal.name}" porque tiene ${sucursal._count.orders} pedidos y ${sucursal._count.saleNotes} notas de venta registradas. Para deshabilitarla sin perder el historial contable, cámbiala a estado "Inactiva".`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // Reasignar usuarios de esa sucursal a la matriz para no dejarlos huérfanos
      if (sucursal._count.users > 0) {
        await tx.user.updateMany({
          where: { tenantId: sucursalId },
          data: { tenantId },
        });
      }

      // Eliminar configuración comercial si existe
      await tx.businessConfig.deleteMany({
        where: { tenantId: sucursalId },
      });

      // Eliminar tenant
      await tx.tenant.delete({
        where: { id: sucursalId },
      });
    });

    this.logger.log(`Sucursal "${sucursal.name}" eliminada exitosamente`);
    return this.getSucursales(tenantId);
  }

  /**
   * Obtiene el personal asignado a una sucursal específica.
   */
  async getPersonalBySucursal(sucursalId: string) {
    return this.prisma.user.findMany({
      where: { tenantId: sucursalId },
      select: {
        id: true,
        nombre: true,
        email: true,
        rol: true,
        esAdminGeneral: true,
        activo: true,
        permiteCambiarPrecio: true,
        intentosFallidos: true,
        bloqueadoHasta: true,
        tenantId: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Transfiere un colaborador de una sucursal a otra.
   */
  async transferirPersonal(
    tenantId: string,
    userId: string,
    targetTenantId: string,
  ) {
    if (!targetTenantId) {
      throw new BadRequestException('Debe especificar la sucursal destino');
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Colaborador no encontrado');
    }

    const targetTenant = await this.prisma.tenant.findUnique({
      where: { id: targetTenantId },
    });

    if (!targetTenant) {
      throw new NotFoundException('Sucursal destino no encontrada');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { tenantId: targetTenantId },
    });

    this.logger.log(
      `Colaborador "${user.nombre}" transferido a sucursal "${targetTenant.name}"`,
    );

    return {
      message: `${user.nombre} transferido a ${targetTenant.name}`,
    };
  }

  // ══════════════════════════════
  // GESTIÓN DE PERSONAL Y RESEÑA DE CLAVES
  // ══════════════════════════════

  /**
   * Obtiene la lista de colaboradores de todas las sucursales de la empresa.
   */
  async getPersonal(tenantId: string, isGlobal: boolean = true) {
    const targetTenants = isGlobal
      ? await this.getOrganizationTenantIds(tenantId)
      : (tenantId ? [tenantId] : []);

    return this.prisma.user.findMany({
      where: { tenantId: { in: targetTenants } },
      select: {
        id: true,
        nombre: true,
        email: true,
        rol: true,
        esAdminGeneral: true,
        activo: true,
        permiteCambiarPrecio: true,
        intentosFallidos: true,
        bloqueadoHasta: true,
        tenantId: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Actualiza los datos de un colaborador (nombre, email, rol, activo, permisos, sucursal).
   * Un Admin de Sucursal NO puede editar a un Admin General ni a un Super Admin.
   */
  async updatePersonal(
    tenantId: string,
    userId: string,
    data: {
      nombre?: string;
      email?: string;
      rol?: Rol;
      esAdminGeneral?: boolean;
      activo?: boolean;
      permiteCambiarPrecio?: boolean;
      tenantId?: string;
    },
    currentUser?: { id: string; rol: Rol; esAdminGeneral?: boolean },
  ) {
    const allowedTenants = await this.getOrganizationTenantIds(tenantId);

    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId: { in: allowedTenants } },
    });

    if (!user) {
      throw new NotFoundException('Colaborador no encontrado en la empresa');
    }

    // Validar jerarquia: un Admin de Sucursal no puede editar a un Admin General ni Super Admin
    if (currentUser) {
      const isCurrentUserGlobal =
        currentUser.rol === Rol.ROL_SUPER_ADMIN || currentUser.esAdminGeneral === true;

      if (!isCurrentUserGlobal) {
        // El usuario actual es Admin de Sucursal (no global)
        if (user.esAdminGeneral || user.rol === Rol.ROL_SUPER_ADMIN) {
          throw new ForbiddenException(
            'Un Administrador de Sucursal no tiene permisos para editar a un Administrador General.',
          );
        }
      }
    }

    // Si se envía cambio de sucursal, validar que pertenezca a la empresa
    let targetTenantId = user.tenantId;
    if (data.tenantId && allowedTenants.includes(data.tenantId)) {
      targetTenantId = data.tenantId;
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        nombre: data.nombre !== undefined ? data.nombre : user.nombre,
        email: data.email !== undefined ? data.email : user.email,
        rol: data.rol !== undefined ? data.rol : user.rol,
        esAdminGeneral: data.esAdminGeneral !== undefined ? data.esAdminGeneral : user.esAdminGeneral,
        activo: data.activo !== undefined ? data.activo : user.activo,
        permiteCambiarPrecio:
          data.permiteCambiarPrecio !== undefined
            ? data.permiteCambiarPrecio
            : user.permiteCambiarPrecio,
        tenantId: targetTenantId,
      },
      select: {
        id: true,
        nombre: true,
        email: true,
        rol: true,
        esAdminGeneral: true,
        activo: true,
        permiteCambiarPrecio: true,
        tenantId: true,
      },
    });

    this.logger.log(`Colaborador "${updated.nombre}" (${updated.email}) actualizado por Administrador.`);
    return updated;
  }

  /**
   * Restablece la contraseña de un colaborador.
   */
  async resetPasswordPersonal(tenantId: string, userId: string, newPassword: string) {
    if (!newPassword || newPassword.length < 6) {
      throw new BadRequestException('La nueva contraseña debe tener al menos 6 caracteres.');
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, tenantId },
    });

    if (!user) {
      throw new NotFoundException('Colaborador no encontrado en este local');
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    ActiveSessionStore.invalidate(userId); // Invalida sesión previa para forzar login con nueva clave

    this.logger.log(`Contraseña restablecida exitosamente para el usuario ${user.email}`);
    return { message: `Contraseña restablecida exitosamente para ${user.nombre}` };
  }

  /**
   * Elimina un colaborador si no tiene transacciones u operaciones vinculadas en el sistema.
   * Si tiene registros operativos (pedidos, abonos, caja, inventario, etc.), bloquea la eliminación
   * para proteger la integridad relacional y sugiere desactivar su cuenta.
   */
  async deletePersonal(tenantId: string, currentUserId: string, targetUserId: string) {
    if (currentUserId === targetUserId) {
      throw new BadRequestException('No puedes eliminar tu propia cuenta de usuario.');
    }

    const allowedTenants = await this.getOrganizationTenantIds(tenantId);
    const user = await this.prisma.user.findFirst({
      where: { id: targetUserId, tenantId: { in: allowedTenants } },
    });

    if (!user) {
      throw new NotFoundException('Colaborador no encontrado en la empresa.');
    }

    if (user.esAdminGeneral) {
      throw new BadRequestException('No se puede eliminar al Administrador Principal de la empresa.');
    }

    // Verificar si el colaborador tiene transacciones u operaciones registradas
    const [
      pedidosCount,
      abonosCount,
      cierresCajaCount,
      movimientosStockCount,
      cambiosPrecioCount,
      pagosDeudaCount,
      gastosCount,
    ] = await Promise.all([
      this.prisma.order.count({ where: { userId: targetUserId } }),
      this.prisma.cobroAbono.count({ where: { userId: targetUserId } }),
      this.prisma.cierreCaja.count({ where: { userId: targetUserId } }),
      this.prisma.stockMovement.count({ where: { userId: targetUserId } }),
      this.prisma.priceHistory.count({ where: { changedById: targetUserId } }),
      this.prisma.deudaPago.count({ where: { userId: targetUserId } }),
      this.prisma.gasto.count({ where: { userId: targetUserId } }),
    ]);

    const totalOperaciones =
      pedidosCount +
      abonosCount +
      cierresCajaCount +
      movimientosStockCount +
      cambiosPrecioCount +
      pagosDeudaCount +
      gastosCount;

    if (totalOperaciones > 0) {
      const detalles: string[] = [];
      if (pedidosCount > 0) detalles.push(`${pedidosCount} pedido(s)`);
      if (abonosCount > 0) detalles.push(`${abonosCount} abono(s) de cobro`);
      if (cierresCajaCount > 0) detalles.push(`${cierresCajaCount} arqueo(s) de caja`);
      if (movimientosStockCount > 0) detalles.push(`${movimientosStockCount} movimiento(s) de inventario`);
      if (cambiosPrecioCount > 0) detalles.push(`${cambiosPrecioCount} cambio(s) de precio`);
      if (pagosDeudaCount > 0) detalles.push(`${pagosDeudaCount} pago(s) a proveedores`);
      if (gastosCount > 0) detalles.push(`${gastosCount} gasto(s)`);

      throw new BadRequestException(
        `No es posible eliminar a "${user.nombre}" porque tiene historial operativo registrado (${detalles.join(', ')}). Para impedir su acceso al sistema, puedes desactivar su cuenta marcándolo como Inactivo.`,
      );
    }

    // Si no tiene transacciones u operaciones, proceder con la eliminación segura
    await this.prisma.refreshToken.deleteMany({ where: { userId: targetUserId } });
    await this.prisma.passwordReset.deleteMany({ where: { userId: targetUserId } });
    await this.prisma.vendorLocation.deleteMany({ where: { userId: targetUserId } });

    await this.prisma.user.delete({
      where: { id: targetUserId },
    });

    ActiveSessionStore.invalidate(targetUserId);

    this.logger.warn(`Colaborador "${user.nombre}" (${user.email}) eliminado por el Administrador.`);
    return {
      success: true,
      message: `Colaborador "${user.nombre}" eliminado correctamente del sistema.`,
    };
  }

  // ══════════════════════════════
  // INVENTARIO INTER-SUCURSAL
  // ══════════════════════════════

  /**
   * Consulta el stock disponible de un modelo/producto en las demás sucursales de la misma empresa.
   */
  async getStockInterSucursal(tenantId: string, searchCodeOrName: string) {
    // Buscar sucursales hermanas
    const sucursalesHermanas = await this.prisma.tenant.findMany({
      where: {
        id: { not: tenantId }, // Excluir la sucursal actual
      },
      select: { id: true, name: true },
    });

    if (sucursalesHermanas.length === 0) {
      return [];
    }

    const tenantIds = sucursalesHermanas.map((s) => s.id);

    // Buscar productos en esas sucursales que coincidan por código o nombre
    const models = await this.prisma.productModel.findMany({
      where: {
        tenantId: { in: tenantIds },
        OR: [
          { baseCode: { contains: searchCodeOrName, mode: 'insensitive' } },
          { name: { contains: searchCodeOrName, mode: 'insensitive' } },
        ],
      },
      include: {
        tenant: { select: { id: true, name: true } },
        products: {
          include: {
            stockByTalla: {
              include: { talla: true },
            },
          },
        },
      },
    });

    const resultados: any[] = [];

    for (const m of models) {
      for (const p of m.products) {
        const totalPares = p.stockByTalla.reduce((acc, st) => acc + st.quantity, 0);
        if (totalPares > 0) {
          resultados.push({
            sucursalId: m.tenant.id,
            sucursalNombre: m.tenant.name,
            modeloId: m.id,
            modeloNombre: m.name,
            codigo: p.code,
            color: p.color,
            precioVenta: Number(p.salePrice),
            stockTotal: totalPares,
            tallasDisponibles: p.stockByTalla.map((st) => ({
              tallaId: st.tallaId,
              talla: st.talla.numero,
              cantidad: st.quantity,
            })),
          });
        }
      }
    }

    return resultados;
  }

  // ══════════════════════════════
  // LOGÍSTICA & EMPRESAS DE TRANSPORTE
  // ══════════════════════════════

  async getTransportes(tenantId: string) {
    if (!tenantId) return [];

    let transportes = await this.prisma.empresaTransporte.findMany({
      where: { tenantId, activo: true },
      orderBy: [{ esPredeterminada: 'desc' }, { nombre: 'asc' }],
    });

    if (transportes.length === 0) {
      // Auto-seed default list for this tenant with Transporte Los Andes as default
      const defaultList = [
        { nombre: 'Transporte Los Andes', esPredeterminada: true },
        { nombre: 'Servientrega', esPredeterminada: false },
        { nombre: 'Cooperativa Baños', esPredeterminada: false },
        { nombre: 'Cooperativa Cevallos', esPredeterminada: false },
        { nombre: 'Transportes Santa', esPredeterminada: false },
        { nombre: 'Cooperativa Cita Express', esPredeterminada: false },
        { nombre: 'Flota Pelileo', esPredeterminada: false },
        { nombre: 'Urbano Express', esPredeterminada: false },
        { nombre: 'Encomienda Provincial / Transporte', esPredeterminada: false },
      ];

      for (const item of defaultList) {
        await this.prisma.empresaTransporte.create({
          data: {
            tenantId,
            nombre: item.nombre,
            esPredeterminada: item.esPredeterminada,
            activo: true,
          },
        });
      }

      transportes = await this.prisma.empresaTransporte.findMany({
        where: { tenantId, activo: true },
        orderBy: [{ esPredeterminada: 'desc' }, { nombre: 'asc' }],
      });
    }

    return transportes;
  }

  async createTransporte(
    tenantId: string,
    dto: { nombre: string; telefono?: string; direccion?: string; esPredeterminada?: boolean },
  ) {
    if (!dto.nombre || !dto.nombre.trim()) {
      throw new BadRequestException('El nombre del transporte es obligatorio.');
    }

    if (dto.esPredeterminada) {
      // Desactivar predeterminada anterior
      await this.prisma.empresaTransporte.updateMany({
        where: { tenantId },
        data: { esPredeterminada: false },
      });
    }

    return this.prisma.empresaTransporte.create({
      data: {
        tenantId,
        nombre: dto.nombre.trim(),
        telefono: dto.telefono?.trim() || null,
        direccion: dto.direccion?.trim() || null,
        esPredeterminada: dto.esPredeterminada ?? false,
        activo: true,
      },
    });
  }

  async setPredeterminadaTransporte(id: string, tenantId: string) {
    const item = await this.prisma.empresaTransporte.findFirst({
      where: { id, tenantId },
    });

    if (!item) {
      throw new NotFoundException('Empresa de transporte no encontrada.');
    }

    // Desactivar todas las demás predeterminadas
    await this.prisma.empresaTransporte.updateMany({
      where: { tenantId },
      data: { esPredeterminada: false },
    });

    // Activar la seleccionada
    return this.prisma.empresaTransporte.update({
      where: { id },
      data: { esPredeterminada: true },
    });
  }

  async deleteTransporte(id: string, tenantId: string) {
    const item = await this.prisma.empresaTransporte.findFirst({
      where: { id, tenantId },
    });

    if (!item) {
      throw new NotFoundException('Empresa de transporte no encontrada.');
    }

    await this.prisma.empresaTransporte.delete({
      where: { id },
    });

    return { message: 'Transporte eliminado exitosamente.' };
  }
}

