/**
 * La nomina cargada a cada vehiculo en el mes (paso 4 de la cascada de
 * Utilidades), concepto por concepto, como en el cuadro del carro de antes
 * (SWK-973): el sueldo, el % salarial y los viaticos, el rojo de los viajes
 * (adelanto o reembolso del sueldo, que asume el conductor) y lo que paga la
 * empresa por el (pension, salud, ARL, caja, prima, cesantias, intereses,
 * vacaciones, UPC y ajuste).
 *
 * Cada gasto de nomina sale de una liquidacion de conductor (su foto guarda el
 * calculo y el rojo) o de una linea de nomina aprobada (calculo y rojo en la
 * linea). La parte que le toca al vehiculo en el mes se desglosa en la misma
 * proporcion, y la suma es exactamente lo cargado.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { CONCEPTOS_GASTO } from "./calculoNomina";
import type { CalculoLinea } from "./calculoNomina";
import type { Cascada } from "./calculoUtilidades";

/** Centavos exactos. */
const c2 = (v: number) => Math.round(v * 100 + Number.EPSILON) / 100;

/** Un concepto de la nomina cargada al vehiculo. */
export interface ConceptoNomina {
  clave: string;
  nombre: string;
  monto: number;
}

/** Un gasto de nomina cargado al vehiculo en el mes, desglosado. */
export interface NominaEnVehiculo {
  gastoId: number;
  descripcion: string;
  /** Lo que le toco al vehiculo en el mes. */
  monto: number;
  conceptos: ConceptoNomina[];
}

/** Nombre de cada concepto del desglose. */
export const NOMBRES_NOMINA: Record<string, string> = {
  ...Object.fromEntries(CONCEPTOS_GASTO.map(([k, n]) => [k, n])),
  rojo: "Rojo de los viajes (lo asume el conductor)",
  otros: "Conceptos que no van al gasto",
};

/**
 * Desglosa la parte de un gasto de nomina que le toco al vehiculo en el mes
 * (`monto`, de un gasto de `total`): los conceptos del calculo con que se
 * cargo y el rojo de los viajes, en la proporcion de esa parte. Lo que no
 * cuadre (conceptos que se excluyeron del gasto) queda en "otros" y el
 * redondeo en el concepto mas grande, para que la suma sea exactamente `monto`.
 * Sin calculo: una sola linea.
 */
export function desglosarNomina(monto: number, total: number, calculo: CalculoLinea | null, rojo: number): ConceptoNomina[] {
  if (!calculo || !total) return [{ clave: "otros", nombre: "Nomina", monto }];
  const f = monto / total;
  const base = c2(total - rojo);
  // La UPC adicional va en su propio gasto (al vehiculo que se elija).
  const crudos = CONCEPTOS_GASTO.filter(([k]) => k !== "upcAdicional" && calculo[k]).map(([k]) => ({ clave: k as string, valor: calculo[k] ?? 0 }));
  const sumaCalculo = crudos.reduce((s, x) => s + x.valor, 0);
  if (Math.abs(sumaCalculo - base) > 1) crudos.push({ clave: "otros", valor: c2(base - sumaCalculo) });
  if (rojo) crudos.push({ clave: "rojo", valor: rojo });
  const lineas = crudos.map((x) => ({ clave: x.clave, nombre: NOMBRES_NOMINA[x.clave] ?? x.clave, monto: c2(x.valor * f) }));
  const diferencia = c2(monto - lineas.reduce((s, x) => s + x.monto, 0));
  if (diferencia && lineas.length) {
    const mayor = lineas.reduce((a, b) => (b.monto > a.monto ? b : a));
    mayor.monto = c2(mayor.monto + diferencia);
  }
  return lineas;
}

/** JSON guardado (texto u objeto) o null. */
function leer<T>(x: unknown): T | null {
  if (!x) return null;
  try {
    return (typeof x === "string" ? JSON.parse(x) : x) as T;
  } catch {
    return null;
  }
}

/** La nomina desglosada de cada vehiculo (por id) a partir de las partidas del paso 4 de su cascada. */
export async function nominaDeVehiculos(cascadas: Cascada[]): Promise<Map<number, NominaEnVehiculo[]>> {
  const ids = [...new Set(cascadas.flatMap((c) => c.conductor.map((p) => p.gastoId)))];
  const fuente = new Map<number, { total: number; calculo: CalculoLinea | null; rojo: number }>();
  if (ids.length) {
    const [gs] = await pool.query<RowDataPacket[]>(
      `SELECT g.id, g.monto, g.descripcion, l.detalle, nl.calculo, nl.rojoViajes
         FROM gastos g LEFT JOIN liquidaciones_conductor l ON l.id = g.liquidacionConductorId
         LEFT JOIN nomina_lineas nl ON nl.gastoId = g.id
        WHERE g.id IN (?)`,
      [ids],
    );
    for (const g of gs) {
      const foto = leer<{ calculoNomina?: CalculoLinea; rojoViajes?: number; fraccion?: number }>(g.detalle);
      // Liquidado por carro: el gasto es solo la parte de ese carro (fraccion del costo del conductor).
      const calculoFoto =
        foto?.calculoNomina && foto.fraccion
          ? (Object.fromEntries(Object.entries(foto.calculoNomina).map(([k, v]) => [k, typeof v === "number" ? v * foto.fraccion! : v])) as CalculoLinea)
          : foto?.calculoNomina;
      // La UPC adicional va en su propio gasto: no se desglosa.
      const esUpc = /^UPC adicional/i.test(String(g.descripcion ?? ""));
      fuente.set(g.id, {
        total: Number(g.monto),
        calculo: esUpc ? null : (calculoFoto ?? leer<CalculoLinea>(g.calculo)),
        rojo: esUpc ? 0 : Number(foto?.rojoViajes ?? g.rojoViajes ?? 0),
      });
    }
  }
  return new Map(
    cascadas.map((c) => [
      c.vehiculoId,
      c.conductor.map((p) => {
        const s = fuente.get(p.gastoId);
        return {
          gastoId: p.gastoId,
          descripcion: p.descripcion,
          monto: p.monto,
          conceptos: s?.calculo
            ? desglosarNomina(p.monto, s.total, s.calculo, s.rojo)
            : /^UPC adicional/i.test(p.descripcion)
              ? [{ clave: "upcAdicional", nombre: NOMBRES_NOMINA.upcAdicional, monto: p.monto }]
              : [{ clave: "otros", nombre: p.descripcion, monto: p.monto }],
        };
      }),
    ]),
  );
}
