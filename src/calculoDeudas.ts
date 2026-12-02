/**
 * Calculos de las deudas de los socios con la empresa (sin base de datos; ver
 * deudasSocios.ts).
 *
 * Una deuda es formalmente del socio, pero la pagan sus vehiculos: al crearla
 * se eligen los vehiculos y se divide entre ellos por la participacion del
 * socio en cada uno o en partes iguales. Es una sola deuda: la parte de cada
 * vehiculo es solo como se reparte. Cada abono que se descuenta en un reparto
 * se divide entre los vehiculos en la misma proporcion que la deuda.
 */
import { aCentavos, aPesos, repartir } from "./prorrateo";

/** Como se divide la deuda entre los vehiculos del socio. */
export type RepartoDeuda = "PARTICIPACION" | "IGUALES";

/** Un vehiculo del socio con su participacion (en %). */
export interface VehiculoDeudor {
  vehiculoId: number;
  porcentaje: number;
}

/** La parte de un vehiculo en una deuda o en un abono. */
export interface ParteVehiculo {
  vehiculoId: number;
  monto: number;
}

/**
 * Divide el monto (en pesos) de una deuda entre los vehiculos: por la
 * participacion del socio en cada uno, o en partes iguales. Las partes suman
 * exacto (al centavo).
 */
export function dividirDeuda(monto: number, vehiculos: VehiculoDeudor[], modo: RepartoDeuda): ParteVehiculo[] {
  if (!vehiculos.length) throw new Error("Elige al menos un vehiculo del socio.");
  if (modo === "PARTICIPACION" && vehiculos.some((v) => !(v.porcentaje > 0)))
    throw new Error("El socio no tiene participacion en alguno de esos vehiculos en esa fecha: quitalo o divide en partes iguales.");
  const pesos = vehiculos.map((v) => (modo === "IGUALES" ? 1 : v.porcentaje));
  const partes = repartir(aCentavos(monto), pesos);
  return vehiculos.map((v, i) => ({ vehiculoId: v.vehiculoId, monto: aPesos(partes[i]) }));
}

/** Divide un abono entre los vehiculos en la misma proporcion que la deuda (al centavo). */
export function dividirAbono(monto: number, partesDeuda: ParteVehiculo[]): ParteVehiculo[] {
  const conValor = partesDeuda.filter((p) => p.monto > 0);
  if (!conValor.length) return [];
  const partes = repartir(
    aCentavos(monto),
    conValor.map((p) => aCentavos(p.monto)),
  );
  return conValor.map((p, i) => ({ vehiculoId: p.vehiculoId, monto: aPesos(partes[i]) }));
}

/**
 * Lo que las deudas mueven en el fondo de cada vehiculo en un mes (su periodo
 * de reparto, del cierre anterior al de este):
 * - aplazado: gastos que el socio pidio no asumir ese mes (la empresa los
 *   cubre): vuelven al fondo del vehiculo (suman).
 * - descontado: lo que se cobro de las deudas en el reparto del mes (resta).
 * Los prestamos y saldos anteriores no mueven el fondo al crearse (la plata
 * salio de la empresa); los pagos directos del socio tampoco.
 */
export function movimientosDelMes(
  mes: string,
  periodo: { desde: string; hasta: string },
  deudas: Array<{ tipo: string; fecha: string; anulada: boolean; partes: ParteVehiculo[] }>,
  abonos: Array<{ tipo: string; mes: string | null; partes: ParteVehiculo[] }>,
): Map<number, { aplazado: number; descontado: number }> {
  const r = new Map<number, { aplazado: number; descontado: number }>();
  const de = (id: number) => {
    let x = r.get(id);
    if (!x) {
      x = { aplazado: 0, descontado: 0 };
      r.set(id, x);
    }
    return x;
  };
  for (const d of deudas) {
    if (d.anulada || d.tipo !== "APLAZADO" || d.fecha < periodo.desde || d.fecha > periodo.hasta) continue;
    for (const p of d.partes) de(p.vehiculoId).aplazado = aPesos(aCentavos(de(p.vehiculoId).aplazado) + aCentavos(p.monto));
  }
  for (const a of abonos) {
    if (a.tipo !== "REPARTO" || a.mes !== mes) continue;
    for (const p of a.partes) de(p.vehiculoId).descontado = aPesos(aCentavos(de(p.vehiculoId).descontado) + aCentavos(p.monto));
  }
  return r;
}
