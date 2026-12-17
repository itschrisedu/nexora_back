import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  ForbiddenException,
  Req,
  Query,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { ConfiguracionService } from './configuracion.service';
import {
  CreateSeasonDto,
  CreateSeriesDto,
  CreateSeriesWithTallasDto,
  CreateTallaDto,
  UpdateBusinessConfigDto,
  RegistrarUbicacionDto,
  UpdateSeasonDto,
  UpdateSeriesDto,
} from './dto/configuracion.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../shared/guards/roles.guard';
import { Roles } from '../shared/guards/roles.decorator';
import { Rol } from '@prisma/client';

@Controller('configuracion')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConfiguracionController {
  constructor(private readonly configuracionService: ConfiguracionService) {}

  // ══════════════════════════════
  // BUSINESS CONFIG
  // ══════════════════════════════

  
  @Get('negocio')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async getBusinessConfig(@Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const isSuperAdmin = req.user?.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = isSuperAdmin ? (queryTenantId || null) : req.user?.tenantId;
    return this.configuracionService.getBusinessConfig(targetTenantId, isSuperAdmin);
  }

  @Put('negocio')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async upsertBusinessConfig(@Body() dto: UpdateBusinessConfigDto, @Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const isSuperAdmin = req.user?.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = isSuperAdmin ? (queryTenantId || null) : req.user?.tenantId;
    return this.configuracionService.upsertBusinessConfig(dto, targetTenantId, isSuperAdmin);
  }

  // ══════════════════════════════
  // ESTRATEGIA COMERCIAL (FASE 9)
  // ══════════════════════════════

  @Get('estrategia-comercial')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async getEstrategiaComercial(@Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const isSuperAdmin = req.user?.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = isSuperAdmin ? (queryTenantId || null) : req.user?.tenantId;
    return this.configuracionService.getEstrategiaComercialVigente(targetTenantId);
  }

  // ══════════════════════════════
  // NIVELES DE CRÉDITO (SCORING)
  // ══════════════════════════════

  @Get('niveles-credito')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR)
  async getNivelesCredito(@Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const isSuperAdmin = req.user?.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = isSuperAdmin ? (queryTenantId || null) : req.user?.tenantId;
    return this.configuracionService.getNivelesCredito(targetTenantId);
  }

  @Put('niveles-credito')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async updateNivelesCredito(@Body() body: any, @Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const isSuperAdmin = req.user?.rol === Rol.ROL_SUPER_ADMIN;
    const targetTenantId = isSuperAdmin ? (queryTenantId || null) : req.user?.tenantId;
    const niveles = Array.isArray(body) ? body : body.niveles;
    return this.configuracionService.updateNivelesCredito(niveles, targetTenantId);
  }

  // ══════════════════════════════
  // GEOLOCALIZACIÓN VENDEDORES
  // ══════════════════════════════

  @Post('geolocalizacion')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async registrarUbicacion(@Body() dto: RegistrarUbicacionDto, @Req() req: any) {
    return this.configuracionService.registrarUbicacionVendedor(req.user.id, dto.lat, dto.lng, dto.direccion);
  }

  @Get('geolocalizacion/vendedores')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async obtenerUbicacionesVendedores(@Req() req: any) {
    return this.configuracionService.obtenerUbicacionesVendedores(req.user.tenantId);
  }

  // ══════════════════════════════
  // SEASONS
  // ══════════════════════════════

  @Get('temporadas')
  @Roles(Rol.ROL_ADMIN)
  async getAllSeasons(@Req() req: any) {
    return this.configuracionService.getAllSeasons(req.user.tenantId);
  }

  @Post('temporadas')
  @Roles(Rol.ROL_ADMIN)
  async createSeason(@Body() dto: CreateSeasonDto, @Req() req: any) {
    return this.configuracionService.createSeason(dto, req.user.tenantId);
  }

  @Patch('temporadas/:id')
  @Roles(Rol.ROL_ADMIN)
  async updateSeason(@Param('id') id: string, @Body() dto: UpdateSeasonDto) {
    return this.configuracionService.updateSeason(id, dto);
  }

  @Delete('temporadas/:id')
  @Roles(Rol.ROL_ADMIN)
  async deleteSeason(@Param('id') id: string) {
    return this.configuracionService.deleteSeason(id);
  }

  // ══════════════════════════════
  // SERIES
  // ══════════════════════════════

  @Get('series')
  @Roles(Rol.ROL_ADMIN)
  async getAllSeries() {
    return this.configuracionService.getAllSeries();
  }

  @Post('series')
  @Roles(Rol.ROL_ADMIN)
  async createSeries(@Body() dto: CreateSeriesDto) {
    return this.configuracionService.createSeries(dto);
  }

  @Patch('series/:id/toggle')
  @Roles(Rol.ROL_ADMIN)
  async toggleSeriesActiva(@Param('id') id: string) {
    return this.configuracionService.toggleSeriesActiva(id);
  }

  @Post('series-completa')
  @Roles(Rol.ROL_ADMIN)
  async createSeriesWithTallas(@Body() dto: CreateSeriesWithTallasDto) {
    return this.configuracionService.createSeriesWithTallas(dto);
  }

  @Put('series/:id')
  @Roles(Rol.ROL_ADMIN)
  async updateSeries(@Param('id') id: string, @Body() dto: UpdateSeriesDto) {
    return this.configuracionService.updateSeries(id, dto);
  }

  @Delete('series/:id')
  @Roles(Rol.ROL_ADMIN)
  async deleteSeries(@Param('id') id: string) {
    return this.configuracionService.deleteSeries(id);
  }

  // ══════════════════════════════
  // TALLAS
  // ══════════════════════════════

  @Post('tallas')
  @Roles(Rol.ROL_ADMIN)
  async createTalla(@Body() dto: CreateTallaDto) {
    return this.configuracionService.createTalla(dto);
  }

  @Delete('tallas/:id')
  @Roles(Rol.ROL_ADMIN)
  async deleteTalla(@Param('id') id: string) {
    return this.configuracionService.deleteTalla(id);
  }

  // ══════════════════════════════
  // FACTURACIÓN ELECTRÓNICA SRI (Fase 12)
  // ══════════════════════════════

  /**
   * POST /configuracion/sri/firma-p12
   * Sube el archivo de firma electrónica .p12 y guarda la contraseña cifrada.
   * El archivo se almacena en ./uploads/firmas/{tenantId}/firma.p12
   */
  @Post('sri/firma-p12')
  @Roles(Rol.ROL_ADMIN)
  @UseInterceptors(
    FileInterceptor('firma', {
      storage: diskStorage({
        destination: (req: any, _file, cb) => {
          const tenantId = req.user?.tenantId || 'default';
          const dir = join(process.cwd(), 'uploads', 'firmas', tenantId);
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, file, cb) => {
          const ext = extname(file.originalname).toLowerCase();
          cb(null, `firma${ext}`);
        },
      }),
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        if (ext !== '.p12' && ext !== '.pfx') {
          return cb(
            new BadRequestException('Solo se permiten archivos .p12 o .pfx'),
            false,
          );
        }
        cb(null, true);
      },
      limits: { fileSize: 5 * 1024 * 1024 }, // Máximo 5 MB
    }),
  )
  async subirFirmaP12(
    @UploadedFile() file: Express.Multer.File,
    @Body('password') password: string,
    @Req() req: any,
    @Query('tenantId') queryTenantId?: string,
  ) {
    if (!file) {
      throw new BadRequestException('Debe adjuntar un archivo .p12');
    }
    if (!password) {
      throw new BadRequestException('Debe proporcionar la contraseña de la firma');
    }

    const targetTenantId = queryTenantId || req.user.tenantId || req.user.originalTenantId;

    return this.configuracionService.guardarFirmaP12(
      targetTenantId,
      file.path,
      password,
      file.originalname,
    );
  }

  /**
   * DELETE /configuracion/sri/firma-p12
   * Elimina el archivo y credenciales de la firma electrónica.
   */
  @Delete('sri/firma-p12')
  @Roles(Rol.ROL_ADMIN)
  async eliminarFirmaP12(@Req() req: any, @Query('tenantId') queryTenantId?: string) {
    const targetTenantId = queryTenantId || req.user.tenantId || req.user.originalTenantId;
    return this.configuracionService.eliminarFirmaP12(targetTenantId);
  }

  // ══════════════════════════════
  // SUCURSALES (Multi-Sucursal por Empresa)
  // ══════════════════════════════

  @Get('sucursales')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO)
  async getSucursales(@Req() req: any) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    // Admin General: usar originalTenantId (Matriz) como referencia para encontrar todas las sucursales relacionadas
    const tenantIdRef = isGlobal ? (req.user.originalTenantId || req.user.tenantId) : req.user.tenantId;
    return this.configuracionService.getSucursales(tenantIdRef, isGlobal);
  }

  @Post('sucursales')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async createSucursal(@Body() dto: any, @Req() req: any) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    if (!isGlobal) {
      throw new ForbiddenException('Solo el Administrador General puede crear nuevas sucursales');
    }
    const tenantIdRef = req.user.originalTenantId || req.user.tenantId;
    return this.configuracionService.createSucursal(tenantIdRef, dto);
  }

  @Put('sucursales/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async updateSucursal(
    @Param('id') id: string,
    @Body() dto: any,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    if (!isGlobal && req.user.tenantId !== id) {
      throw new ForbiddenException('Solo puede editar la información de su propia sucursal');
    }
    const tenantIdRef = req.user.originalTenantId || req.user.tenantId;
    return this.configuracionService.updateSucursal(tenantIdRef, id, dto);
  }

  @Delete('sucursales/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async deleteSucursal(
    @Param('id') id: string,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    if (!isGlobal) {
      throw new ForbiddenException('Solo el Administrador General puede eliminar sucursales');
    }
    const tenantIdRef = req.user.originalTenantId || req.user.tenantId;
    return this.configuracionService.deleteSucursal(tenantIdRef, id);
  }

  @Get('sucursales/:id/personal')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async getPersonalBySucursal(@Param('id') sucursalId: string, @Req() req: any) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    if (!isGlobal && req.user.tenantId !== sucursalId) {
      throw new ForbiddenException('No tiene permisos para ver el personal de otra sucursal');
    }
    return this.configuracionService.getPersonalBySucursal(sucursalId);
  }

  @Patch('personal/:id/transferir')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async transferirPersonal(
    @Param('id') userId: string,
    @Body('targetTenantId') targetTenantId: string,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    if (!isGlobal) {
      throw new ForbiddenException('Solo el Administrador General puede transferir colaboradores entre sucursales');
    }
    const tenantIdRef = req.user.originalTenantId || req.user.tenantId;
    return this.configuracionService.transferirPersonal(tenantIdRef, userId, targetTenantId);
  }

  // ══════════════════════════════
  // PERSONAL DEL LOCAL / RESEÑA DE CLAVES
  // ══════════════════════════════

  @Get('personal')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async getPersonal(@Req() req: any) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    const tenantIdRef = isGlobal ? (req.user.originalTenantId || req.user.tenantId) : req.user.tenantId;
    return this.configuracionService.getPersonal(tenantIdRef, isGlobal);
  }

  @Put('personal/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async updatePersonal(
    @Param('id') id: string,
    @Body() dto: any,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    const tenantIdRef = isGlobal ? (req.user.originalTenantId || req.user.tenantId) : req.user.tenantId;
    return this.configuracionService.updatePersonal(tenantIdRef, id, dto, req.user);
  }

  @Post('personal/:id/reset-password')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async resetPasswordPersonal(
    @Param('id') id: string,
    @Body('password') password: string,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    const tenantIdRef = isGlobal ? (req.user.originalTenantId || req.user.tenantId) : req.user.tenantId;
    return this.configuracionService.resetPasswordPersonal(
      tenantIdRef,
      id,
      password,
    );
  }

  @Delete('personal/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async deletePersonal(
    @Param('id') id: string,
    @Req() req: any,
  ) {
    const isGlobal = req.user.esAdminGeneral || req.user.rol === Rol.ROL_SUPER_ADMIN;
    const tenantIdRef = isGlobal ? (req.user.originalTenantId || req.user.tenantId) : req.user.tenantId;
    return this.configuracionService.deletePersonal(
      tenantIdRef,
      req.user.id,
      id,
    );
  }

  // ══════════════════════════════
  // STOCK INTER-SUCURSAL
  // ══════════════════════════════

  @Get('stock-inter-sucursal')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO, Rol.ROL_SUPER_ADMIN)
  async getStockInterSucursal(
    @Query('search') search: string,
    @Req() req: any,
  ) {
    if (!search || !search.trim()) return [];
    return this.configuracionService.getStockInterSucursal(
      req.user.tenantId,
      search.trim(),
    );
  }

  // ══════════════════════════════
  // LOGÍSTICA & EMPRESAS DE TRANSPORTE
  // ══════════════════════════════

  @Get('transportes')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_VENDEDOR, Rol.ROL_BODEGUERO, Rol.ROL_SUPER_ADMIN)
  async getTransportes(@Req() req: any) {
    return this.configuracionService.getTransportes(req.user.tenantId);
  }

  @Post('transportes')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async createTransporte(@Body() dto: any, @Req() req: any) {
    return this.configuracionService.createTransporte(req.user.tenantId, dto);
  }

  @Patch('transportes/:id/predeterminada')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async setPredeterminadaTransporte(@Param('id') id: string, @Req() req: any) {
    return this.configuracionService.setPredeterminadaTransporte(id, req.user.tenantId);
  }

  @Delete('transportes/:id')
  @Roles(Rol.ROL_ADMIN, Rol.ROL_SUPER_ADMIN)
  async deleteTransporte(@Param('id') id: string, @Req() req: any) {
    return this.configuracionService.deleteTransporte(id, req.user.tenantId);
  }
}

