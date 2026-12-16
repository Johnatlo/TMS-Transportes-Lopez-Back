/**
 * Valor acordado de un viaje (acuerdos de excedente, ver src/excedentes.ts):
 * lo que vale el viaje para liquidar cuando se factura mas (el SICETAC). Sin
 * importaciones: lo usan el cuadro y las cuentas de conductores.
 */
/** Como se cobra lo acordado: por tonelada (del peso de la remision) o fijo por viaje. */
export type TipoAcordado = "TON" | "FIJO";

/**
 * Valor acordado de la tarifa de un viaje (SQL, alias c = cuadro_viajes), como
 * "TIPO|valor": el de la vigencia de la matriz de fletes que rige en la fecha
 * del viaje (tarifas_flete_valores), solo si el cliente de la tarifa tiene un
 * acuerdo que rige en esa fecha. null si no hay (o esa vigencia no tiene acordado).
 */
export const sqlAcordadoTarifa = (c = "c") => `(SELECT IF(v.valorAcordado IS NULL, NULL, CONCAT(COALESCE(v.tipoAcordado, 'TON'), '|', v.valorAcordado))
    FROM tarifas_flete_valores v
    JOIN tarifas_flete t ON t.id = v.tarifaFleteId
    JOIN acuerdos_excedente ae ON ae.cliente = t.razonSocial AND ae.desde <= ${c}.fecha
   WHERE v.tarifaFleteId = ${c}.tarifaFleteId AND v.desde <= ${c}.fecha
   ORDER BY v.desde DESC LIMIT 1)`;

/**
 * Lo que vale el viaje para liquidar (null = no tiene acuerdo: vale lo de la
 * factura). Manda el escrito a mano; si no, el de la tarifa (TON x toneladas
 * de la remision, o FIJO). Un viaje de cruce sin valor acordado vale su flete.
 */
export function valorAcordadoDe(v: {
  pesoKg: number | null;
  acordadoTarifa: string | null;
  valorAcordadoManual: number | null;
  cruceExcedente: boolean;
  valorFlete: number | null;
}): number | null {
  if (v.valorAcordadoManual !== null) return v.valorAcordadoManual;
  if (v.acordadoTarifa) {
    const [tipo, valor] = v.acordadoTarifa.split("|");
    const n = Number(valor);
    if (Number.isFinite(n)) {
      if (tipo === "FIJO") return Math.round(n);
      if (v.pesoKg !== null) return Math.round((n * v.pesoKg) / 1000);
    }
  }
  return v.cruceExcedente ? v.valorFlete : null;
}
