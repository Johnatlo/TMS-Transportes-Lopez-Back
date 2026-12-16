/**
 * Valor acordado de un viaje (acuerdos de excedente, ver src/excedentes.ts):
 * lo que vale el viaje para liquidar cuando se factura mas (el SICETAC). Sin
 * importaciones: lo usan el cuadro y las cuentas de conductores.
 */
/** Como se cobra lo acordado: por tonelada (del peso de la remision) o fijo por viaje. */
export type TipoAcordado = "TON" | "FIJO";

/**
 * Valor acordado vigente de la tarifa de un viaje (SQL, alias c = cuadro_viajes),
 * como "TIPO|valor": solo si el cliente de la tarifa tiene un acuerdo que rige en
 * la fecha del viaje. null si no hay.
 */
export const sqlAcordadoTarifa = (c = "c") => `(SELECT CONCAT(a.tipo, '|', a.valor) FROM fletes_acordados a
    JOIN tarifas_flete t ON t.id = a.tarifaFleteId
    JOIN acuerdos_excedente ae ON ae.cliente = t.razonSocial AND ae.desde <= ${c}.fecha
   WHERE a.tarifaFleteId = ${c}.tarifaFleteId AND a.desde <= ${c}.fecha
   ORDER BY a.desde DESC LIMIT 1)`;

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
