import { ValueObject } from '../../../../shared/domain/ValueObject';
import { NivelCredito } from './NivelCredito';
import { NivelCredito as PrismaNivelCredito } from '@prisma/client';

export interface ScoreCreditoProps {
  totalCompras: number;
  comprasSinAtraso: number;
  atrasoConsecutivo: number;
  nivelActual: NivelCredito;
}

export class ScoreCredito extends ValueObject<ScoreCreditoProps> {
  private constructor(props: ScoreCreditoProps) {
    super(props);
  }

  static create(
    totalCompras: number,
    comprasSinAtraso: number,
    atrasoConsecutivo: number,
    nivelActual: NivelCredito,
  ): ScoreCredito {
    return new ScoreCredito({
      totalCompras,
      comprasSinAtraso,
      atrasoConsecutivo,
      nivelActual,
    });
  }

  get totalCompras(): number {
    return this.props.totalCompras;
  }

  get comprasSinAtraso(): number {
    return this.props.comprasSinAtraso;
  }

  get atrasoConsecutivo(): number {
    return this.props.atrasoConsecutivo;
  }

  get nivelActual(): NivelCredito {
    return this.props.nivelActual;
  }

  calcularNivelElegible(configs: { nivel: PrismaNivelCredito; comprasRequeridas: number }[]): NivelCredito {
    // Evaluar únicamente los niveles con crédito habilitado (NIVEL_1..NIVEL_4)
    // de mayor a menor compras requeridas para que SIN_CREDITO nunca bloquee un nivel menor.
    const sorted = [...configs]
      .filter((c) => c.nivel !== PrismaNivelCredito.SIN_CREDITO)
      .sort((a, b) => b.comprasRequeridas - a.comprasRequeridas);

    for (const conf of sorted) {
      if (
        this.totalCompras >= conf.comprasRequeridas &&
        this.comprasSinAtraso >= conf.comprasRequeridas
      ) {
        return NivelCredito.create(conf.nivel);
      }
    }

    return NivelCredito.sinCredito();
  }

  puedeSubirDeNivel(
    configs: { nivel: PrismaNivelCredito; comprasRequeridas: number }[],
  ): boolean {
    const nivelElegible = this.calcularNivelElegible(configs);
    return this.nivelActual.esMenorQue(nivelElegible);
  }

  /**
   * Calcula el puntaje determinista S en escala 0-100 según la combinación lineal:
   * S = 0.50*P + 0.30*V + 0.20*F
   */
  static calcularPuntajePonderado(
    comprasPuntuales: number,
    totalCompras: number,
    atrasosConsecutivos: number,
    metaComprasVip = 60,
  ): number {
    const ct = Math.max(0, totalCompras);
    if (ct === 0) {
      return 0;
    }

    const cp = Math.min(ct, Math.max(0, comprasPuntuales));
    const ac = Math.max(0, atrasosConsecutivos);
    const metaVolumen = metaComprasVip > 0 ? metaComprasVip : 60;

    const puntualidadP = (cp / Math.max(1, ct)) * 100;
    const volumenV = Math.min(100, (ct / metaVolumen) * 100);
    const cumplimientoF = Math.max(0, 100 - ac * 50);

    const score = 0.5 * puntualidadP + 0.3 * volumenV + 0.2 * cumplimientoF;
    return Number(score.toFixed(2));
  }
}
