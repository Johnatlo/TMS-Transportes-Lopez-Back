/**
 * Reglas de los meses congelados, sin base de datos (se prueban en
 * proteccionMeses.test.ts). Ver proteccion.ts.
 */

/** "2026-10" -> "2026-11-01". */
const primeroDelSiguiente = (mes: string) => {
  const [a, m] = mes.split("-").map(Number);
  return m === 12 ? `${a + 1}-01-01` : `${a}-${String(m + 1).padStart(2, "0")}-01`;
};

/**
 * Si un valor que rige desde `desde` tocaria un mes congelado (ese mes o uno
 * posterior), el primer dia desde el que si podria regir (el 1 del mes
 * siguiente al ultimo congelado); null si no toca ninguno.
 */
export function primerDiaLibre(congelados: Set<string>, desde: string): string | null {
  const tocados = [...congelados].filter((m) => m >= desde.slice(0, 7)).sort();
  return tocados.length ? primeroDelSiguiente(tocados[tocados.length - 1]) : null;
}

/**
 * Los viajes que un cambio de la matriz de fletes conductor no puede tocar,
 * con el motivo: su mes esta cerrado en Gastos (o con el reparto aprobado),
 * esta dentro del producido de una nomina aprobada, o su conductor ya se
 * liquido en ese mes de Cuentas conductores. Es por viaje: una liquidacion
 * pagada solo protege los viajes de ese conductor (antes congelaba el mes
 * entero para todas las tarifas y no dejaba corregir valores mal puestos).
 */
export function viajesBloqueados<V extends { fecha: string; empleadoId: number | null; mesConductor: string; vehiculoId?: number | null }>(
  viajes: V[],
  c: { mesesCerrados: Set<string>; nominasAprobadas: Array<{ desde: string; hasta: string }>; liquidados: Set<string> },
): Array<{ viaje: V; motivo: string }> {
  const r: Array<{ viaje: V; motivo: string }> = [];
  for (const v of viajes) {
    if (c.mesesCerrados.has(v.fecha.slice(0, 7))) r.push({ viaje: v, motivo: "mes cerrado en Gastos" });
    else if (c.nominasAprobadas.some((n) => v.fecha >= n.desde && v.fecha <= n.hasta)) r.push({ viaje: v, motivo: "nomina aprobada" });
    else if (v.empleadoId && (c.liquidados.has(`${v.empleadoId}|${v.mesConductor}`) || c.liquidados.has(`${v.empleadoId}|${v.mesConductor}|${v.vehiculoId}`)))
      r.push({ viaje: v, motivo: "su conductor ya se liquido" });
  }
  return r;
}
