/**
 * Meses congelados: los que ya se cerraron o se pagaron, y que una matriz no
 * puede cambiar hacia atras (las reglas, sin base de datos, en proteccionMeses.ts).
 *
 * - Cerrados en Gastos (periodos_cierre) o con el reparto de utilidades
 *   aprobado (repartos_utilidades, o el de algun carro: repartos_vehiculos): congelan las matrices de Rentabilidad
 *   (comisiones y ReteICA por cliente).
 * - La matriz de fletes conductor se protege por viaje (viajesBloqueados):
 *   mes cerrado, nomina aprobada o su conductor ya liquidado en ese mes.
 *
 * Un cambio de una matriz que rija desde una fecha no puede tocar viajes de un
 * mes congelado: el valor nuevo debe empezar despues del ultimo de esos meses.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";
import { primerDiaLibre } from "./proteccionMeses";

/** Meses ("AAAA-MM") cerrados en Gastos o con el reparto de utilidades aprobado. */
export async function mesesCerrados(): Promise<Set<string>> {
  const [cierres] = await pool.query<RowDataPacket[]>(
    "SELECT mes FROM periodos_cierre UNION SELECT mes FROM repartos_utilidades UNION SELECT mes FROM repartos_vehiculos",
  );
  return new Set(cierres.map((c) => String(c.mes)));
}

/**
 * Una matriz de Rentabilidad no puede regir desde una fecha que caiga en un
 * mes cerrado o con el reparto aprobado (ni antes de uno): cambiaria cuentas
 * ya cerradas.
 */
export async function exigirVigenciaLibre(desde: string, que: string): Promise<void> {
  const libre = primerDiaLibre(await mesesCerrados(), desde);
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
 * su mes esta cerrado en Gastos o con el reparto aprobado completo, el reparto
 * de su vehiculo en ese mes esta aprobado, o ya se le liquido al dueno. Asi un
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
  const [cierres] = await pool.query<RowDataPacket[]>("SELECT mes FROM periodos_cierre");
  const [repartos] = await pool.query<RowDataPacket[]>("SELECT mes FROM repartos_utilidades");
  const [porVehiculo] = await pool.query<RowDataPacket[]>("SELECT mes, vehiculoId FROM repartos_vehiculos");
  const cerrados = new Set(cierres.map((c) => String(c.mes)));
  const repartidos = new Set(repartos.map((r) => String(r.mes)));
  const vehiculos = new Set(porVehiculo.map((r) => `${r.mes}|${r.vehiculoId}`));
  const congelados: ViajeCongelado[] = [];
  for (const v of viajes) {
    const mes = String(v.fecha).slice(0, 7);
    const motivo = cerrados.has(mes)
      ? `${mes} esta cerrado en Gastos`
      : repartidos.has(mes)
        ? `el reparto de ${mes} esta aprobado`
        : vehiculos.has(`${mes}|${v.vehiculoId}`)
          ? `el reparto de ${v.placa} en ${mes} esta aprobado`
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
