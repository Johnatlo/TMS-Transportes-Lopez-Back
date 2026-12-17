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
 * Si un valor que rige desde `desde` tocaria un mes cerrado o un periodo
 * repartido (o va antes de uno), el primer dia desde el que si podria regir;
 * null si no toca ninguno. El cierre de Gastos va por mes calendario; el
 * reparto, por su periodo (`finesReparto`: el ultimo dia de cada uno).
 */
export function primerDiaLibre(cerrados: Set<string>, desde: string, finesReparto: string[] = []): string | null {
  const libres = [...[...cerrados].map(primeroDelSiguiente), ...finesReparto.map((f) => new Date(Date.parse(f) + 86_400_000).toISOString().slice(0, 10))];
  return (
    libres
      .filter((f) => f > desde)
      .sort()
      .pop() ?? null
  );
}

/** Los repartos aprobados: meses completos ("AAAA-MM") y carros sueltos ("AAAA-MM|vehiculoId"). */
export interface RepartosAprobados {
  completos: Set<string>;
  carros: Set<string>;
}

/** El reparto de ese mes ya esta aprobado para alguno de esos carros (o el mes completo). Los demas carros siguen libres. */
export const estaRepartido = (r: RepartosAprobados, mes: string, vehiculos: Array<number | null | undefined>): boolean =>
  r.completos.has(mes) || vehiculos.some((id) => r.carros.has(`${mes}|${id}`));

/**
 * Los viajes que un cambio de la matriz de fletes conductor no puede tocar,
 * con el motivo: su mes esta cerrado en Gastos, el reparto de su carro en ese
 * periodo esta aprobado (`repartido`), esta dentro del producido de una nomina aprobada, o su conductor ya se
 * liquido en ese mes de Cuentas conductores. Es por viaje: una liquidacion
 * pagada solo protege los viajes de ese conductor (antes congelaba el mes
 * entero para todas las tarifas y no dejaba corregir valores mal puestos).
 */
export function viajesBloqueados<V extends { fecha: string; empleadoId: number | null; mesConductor: string; vehiculoId?: number | null }>(
  viajes: V[],
  c: { mesesCerrados: Set<string>; nominasAprobadas: Array<{ desde: string; hasta: string }>; liquidados: Set<string>; repartido?: (v: V) => boolean },
): Array<{ viaje: V; motivo: string }> {
  const r: Array<{ viaje: V; motivo: string }> = [];
  for (const v of viajes) {
    if (c.mesesCerrados.has(v.fecha.slice(0, 7))) r.push({ viaje: v, motivo: "mes cerrado en Gastos" });
    else if (c.repartido?.(v)) r.push({ viaje: v, motivo: "el reparto de ese carro ya esta aprobado" });
    else if (c.nominasAprobadas.some((n) => v.fecha >= n.desde && v.fecha <= n.hasta)) r.push({ viaje: v, motivo: "nomina aprobada" });
    else if (v.empleadoId && (c.liquidados.has(`${v.empleadoId}|${v.mesConductor}`) || c.liquidados.has(`${v.empleadoId}|${v.mesConductor}|${v.vehiculoId}`)))
      r.push({ viaje: v, motivo: "su conductor ya se liquido" });
  }
  return r;
}
