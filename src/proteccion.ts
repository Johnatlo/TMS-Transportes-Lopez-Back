/**
 * Meses congelados: los que ya se cerraron o se pagaron, y que una matriz no
 * puede cambiar hacia atras (las reglas, sin base de datos, en proteccionMeses.ts).
 *
 * El cierre de Gastos y el reparto a socios son independientes:
 * - El cierre (periodos_cierre) es contable y va por mes calendario: congela los
 *   gastos, las matrices y los viajes de ese mes.
 * - El reparto va por su periodo (del 27 al 26, ver periodoReparto) y carro por
 *   carro (repartos_vehiculos): solo congela los viajes de ese carro. Lo
 *   repartido es una foto: un gasto o una comision que cambie despues no la mueve.
 * - Las matrices de Rentabilidad (comisiones y ReteICA por cliente) las congelan
 *   los meses cerrados y los repartos completos (todos los carros:
 *   repartos_utilidades), no el de un solo carro.
 * - La matriz de fletes conductor se protege por viaje (viajesBloqueados): mes
 *   cerrado, su carro ya repartido, nomina aprobada o su conductor ya liquidado.
 *
 * Un cambio de una matriz que rija desde una fecha no puede tocar viajes de un
 * mes congelado: el valor nuevo debe empezar despues del ultimo de esos meses.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";
import { cierreDe, mesDelReparto } from "./calculoUtilidades";
import { cierresReparto, repartosAprobados } from "./deudasSocios";
import { estaRepartido, primerDiaLibre } from "./proteccionMeses";

/** Meses ("AAAA-MM") cerrados en Gastos (los repartos van aparte: ver repartidoEn). */
export async function mesesCerrados(): Promise<Set<string>> {
  const [cierres] = await pool.query<RowDataPacket[]>("SELECT mes FROM periodos_cierre");
  return new Set(cierres.map((c) => String(c.mes)));
}

/** Dice si un viaje (su fecha y su carro) cae en un reparto aprobado, por el periodo del reparto: el mes, o null. */
export async function repartidoEn(): Promise<(fecha: string, vehiculoId: number | null | undefined) => string | null> {
  const [aprobados, cierres] = [await repartosAprobados(), await cierresReparto()];
  return (fecha, vehiculoId) => {
    const mes = mesDelReparto(fecha, cierres);
    return estaRepartido(aprobados, mes, [vehiculoId]) ? mes : null;
  };
}

/**
 * Una matriz de Rentabilidad no puede regir desde una fecha que caiga en un
 * mes cerrado o en un periodo con el reparto completo aprobado (ni antes de
 * uno): cambiaria cuentas ya cerradas.
 */
export async function exigirVigenciaLibre(desde: string, que: string): Promise<void> {
  const [{ completos }, cierres] = [await repartosAprobados(), await cierresReparto()];
  const libre = primerDiaLibre(
    await mesesCerrados(),
    desde,
    [...completos].map((m) => cierreDe(m, cierres)),
  );
  if (libre)
    throw new ErrorCuadro(
      `${que}: desde el ${desde.split("-").reverse().join("/")} cambiaria meses ya cerrados en Gastos o con el reparto aprobado. Usa una fecha desde el ${libre.split("-").reverse().join("/")}.`,
    );
}

/** Un viaje que ya no puede cambiar de valor, y por que. */
export interface ViajeCongelado {
  id: number;
  fecha: string;
  placa: string;
  motivo: string;
}

/**
 * Viajes que ya no pueden cambiar lo que valen (ver src/tarifasVigencias.ts):
 * su mes esta cerrado en Gastos, el reparto de su vehiculo en ese periodo esta
 * aprobado (solo o con el mes completo), o ya se le liquido al dueno. Asi un
 * valor nuevo puede regir hacia atras (desde septiembre) y solo choca con los
 * viajes que de verdad ya se cerraron, no con meses enteros. `donde` filtra
 * cuadro_viajes (alias c).
 */
export async function viajesCongelados(donde: string, valores: unknown[]): Promise<ViajeCongelado[]> {
  const [viajes] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, DATE_FORMAT(c.fecha, '%Y-%m-%d') AS fecha, c.placa, c.fechaPagoSaldo,
            COALESCE(c.vehiculoId, (SELECT x.id FROM vehiculos x WHERE x.placa = c.placa AND x.eliminado = 0 LIMIT 1)) AS vehiculoId
       FROM cuadro_viajes c WHERE c.anulado = 0 AND (${donde}) ORDER BY c.fecha, c.id`,
    valores,
  );
  if (!viajes.length) return [];
  const cerrados = await mesesCerrados();
  const repartido = await repartidoEn();
  const congelados: ViajeCongelado[] = [];
  for (const v of viajes) {
    const mes = String(v.fecha).slice(0, 7);
    const mesRepartido = repartido(String(v.fecha), v.vehiculoId === null ? null : Number(v.vehiculoId));
    const motivo = cerrados.has(mes)
      ? `${mes} esta cerrado en Gastos`
      : mesRepartido
        ? `el reparto de ${v.placa} en ${mesRepartido} esta aprobado`
        : v.fechaPagoSaldo
          ? "ya se le liquido al dueno"
          : null;
    if (motivo) congelados.push({ id: Number(v.id), fecha: String(v.fecha), placa: String(v.placa), motivo });
  }
  return congelados;
}

/** Error si hay viajes congelados: dice cuales (los primeros) y por que. */
export function exigirSinCongelados(congelados: ViajeCongelado[], que: string): void {
  if (!congelados.length) return;
  const lista = congelados
    .slice(0, 5)
    .map((v) => `${v.placa} del ${v.fecha.split("-").reverse().join("/")} (${v.motivo})`)
    .join("; ");
  throw new ErrorCuadro(
    `${que} cambiaria lo que valen ${congelados.length} viaje(s) ya cerrados: ${lista}${congelados.length > 5 ? "..." : ""}. Usa una fecha posterior o abre primero esos meses.`,
  );
}
