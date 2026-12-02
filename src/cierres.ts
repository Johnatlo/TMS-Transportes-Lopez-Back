/**
 * Cierres de mes generales: el mismo periodo para las cuentas de los
 * conductores, la nomina (el producido), la rentabilidad y el reparto a
 * socios. Por defecto el "mes" va del 27 del mes anterior al 26
 * (DIA_CIERRE_REPARTO); el cierre de un mes se puede mover (Reparto a socios >
 * Cambiar el cierre) y el siguiente arranca al dia siguiente. Los calculos del
 * periodo estan en calculoUtilidades.ts (periodoReparto, mesDelReparto).
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia } from "./cuadro";

/** Fechas de cierre escritas a mano ({ "AAAA-MM": "AAAA-MM-DD" }); los demas meses cierran el dia por defecto. */
export async function cierresReparto(): Promise<Map<string, string>> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT mes, hasta FROM cortes_reparto");
  return new Map(filas.map((f) => [String(f.mes), dia(f.hasta)!]));
}
