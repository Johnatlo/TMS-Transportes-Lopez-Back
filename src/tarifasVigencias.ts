/**
 * Matriz de fletes con vigencias (tabla tarifas_flete_valores).
 *
 * Cada tarifa guarda su historia de valores: desde una fecha, lo que se
 * factura (valor, como en la matriz: por tonelada, fijo, POR...) y, con un
 * acuerdo de excedente, lo acordado (valorAcordado por tonelada del peso de la
 * remision o fijo por viaje; ver src/excedentes.ts). Rige hasta la siguiente.
 * Cambiar un precio es agregar una vigencia, no sobrescribir: un viaje de
 * septiembre registrado hoy toma el valor de septiembre (ver tarifaEn).
 *
 * - tarifas_flete.valor queda siempre igual al valor vigente hoy (la deduccion,
 *   la lista de tarifas y el Excel lo siguen usando como antes).
 * - Los viajes guardan su copia del flete: una vigencia nueva no los cambia
 *   sola. recalculo() muestra los que quedaron con otro valor y
 *   aplicarRecalculo() los actualiza (nunca los ya facturados).
 * - Lo acordado si se calcula en vivo: una vigencia que lo cambie no puede
 *   tocar viajes ya cerrados (repartidos, mes cerrado o liquidados al dueno);
 *   la proteccion es por viaje (ver viajesCongelados), no por mes entero.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";
import { exigirSinCongelados, viajesCongelados } from "./proteccion";
import { cargarTarifas, fleteDeTarifa, invalidarTarifas, tarifaEn, vigenciaEn } from "./tarifasFlete";
import type { VigenciaTarifa } from "./tarifasFlete";
import type { TipoAcordado } from "./valorAcordado";

/** Un viaje cuyo flete guardado no es el de la vigencia que rige en su fecha. */
export interface ViajeRecalculo {
  id: number;
  fecha: string;
  placa: string;
  empresa: string;
  manifiesto: string | null;
  pesoKg: number | null;
  valorActual: number | null;
  valorNuevo: number | null;
  /** Ya tiene factura (numero o fecha): no se cambia (es lo que se cobro). */
  facturado: boolean;
  /** Ya se envio a facturacion (aun sin factura): se puede cambiar, pero avisa. */
  enviado: boolean;
}

/** Numero de la base (null si viene vacio). */
const num = (x: unknown) => (x === null || x === undefined || x === "" ? null : Number(x));

/** Fecha "AAAA-MM-DD" valida (desde el 2000) o error. */
function fechaDe(v: unknown, que: string): string {
  const f = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || f < "2000") throw new ErrorCuadro(`Escribe ${que}.`);
  return f;
}

/** Pesos (acepta "120.000"), null si viene vacio. */
function pesosONulo(v: unknown, que: string): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0) throw new ErrorCuadro(`${que} no es un valor valido.`);
  return n;
}

/** Valor del flete como en el cuadro (mapear): fijo, o kilos (los facturados si los hay) x tarifa + adicional. */
export function valorDeFlete(f: {
  tipoFlete: string | null;
  valorFijo: number | null;
  tarifaKilo: number | null;
  pesoFacturadoKg: number | null;
  pesoKg: number | null;
  fleteAdicional: number | null;
}): number | null {
  if (f.tipoFlete === "FIJO") return f.valorFijo;
  const kilos = f.pesoFacturadoKg ?? f.pesoKg;
  if (kilos === null || f.tarifaKilo === null) return null;
  return Math.round(kilos * f.tarifaKilo) + (f.fleteAdicional ?? 0);
}

/** Igual hasta centavos de peso por kilo (119.4 == 119400 / 1000). */
const igual = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-6);

/**
 * Lo acordado que rige en un rango de fechas cambia: los viajes de la tarifa
 * en ese rango con acuerdo de excedente (y sin acordado a mano) no pueden
 * estar cerrados.
 */
async function exigirAcordadoLibre(tarifaId: number, desde: string, hasta: string | null, que: string): Promise<void> {
  const congelados = await viajesCongelados(
    `c.tarifaFleteId = ? AND c.fecha >= ? ${hasta ? "AND c.fecha < ?" : ""} AND c.valorAcordadoManual IS NULL
     AND EXISTS (SELECT 1 FROM tarifas_flete t JOIN acuerdos_excedente ae ON ae.cliente = t.razonSocial
                  WHERE t.id = c.tarifaFleteId AND ae.desde <= c.fecha)`,
    hasta ? [tarifaId, desde, hasta] : [tarifaId, desde],
  );
  exigirSinCongelados(congelados, que);
}

/** Lo acordado de dos vigencias es igual (valor y, si hay, tipo). */
const mismoAcordado = (a: VigenciaTarifa | null, b: { valorAcordado: number | null; tipoAcordado: TipoAcordado | null } | null) =>
  (a?.valorAcordado ?? null) === (b?.valorAcordado ?? null) && (a?.valorAcordado == null || (a?.tipoAcordado ?? "TON") === (b?.tipoAcordado ?? "TON"));

/** Vigencias de una tarifa (la mas reciente primero), o error si la tarifa no existe. */
async function vigenciasDe(tarifaId: number): Promise<VigenciaTarifa[]> {
  const t = (await cargarTarifas()).find((x) => x.id === tarifaId);
  if (t) return t.vigencias ?? [];
  const [[existe]] = await pool.query<RowDataPacket[]>("SELECT id FROM tarifas_flete WHERE id = ?", [tarifaId]);
  if (!existe) throw new ErrorCuadro("Esa tarifa no existe.");
  // Retirada (no esta en la matriz en memoria): sus vigencias de la base.
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT id, DATE_FORMAT(desde, '%Y-%m-%d') AS desde, valor, valorAcordado, tipoAcordado FROM tarifas_flete_valores WHERE tarifaFleteId = ? ORDER BY desde DESC",
    [tarifaId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    desde: String(r.desde),
    valor: num(r.valor),
    valorAcordado: num(r.valorAcordado),
    tipoAcordado: r.valorAcordado === null ? null : r.tipoAcordado === "FIJO" ? "FIJO" : "TON",
  }));
}

/** Deja tarifas_flete.valor igual al vigente hoy y vuelve a leer la matriz. */
export async function sincronizarValorHoy(tarifaId: number): Promise<void> {
  await pool.query(
    `UPDATE tarifas_flete t SET t.valor = (SELECT v.valor FROM tarifas_flete_valores v WHERE v.tarifaFleteId = t.id AND v.desde <= CURDATE()
                                           ORDER BY v.desde DESC LIMIT 1)
      WHERE t.id = ? AND EXISTS (SELECT 1 FROM tarifas_flete_valores v WHERE v.tarifaFleteId = t.id AND v.desde <= CURDATE())`,
    [tarifaId],
  );
  invalidarTarifas();
}

/** Vigencias de la matriz de fletes: guardar, borrar y recalcular los viajes. */
export const tarifasVigencias = {
  /**
   * Agrega (o corrige, si ya hay una con esa fecha) la vigencia de una tarifa:
   * { desde, valor, valorAcordado?, tipoAcordado? }.
   */
  async guardar(tarifaId: number, d: Record<string, unknown>, usuarioId: number | null, puedeAcordado: boolean): Promise<void> {
    const vigencias = await vigenciasDe(tarifaId);
    const desde = fechaDe(d.desde, "desde cuando rige el valor");
    const valor = pesosONulo(d.valor, "El valor que se factura");
    const valorAcordado = pesosONulo(d.valorAcordado, "El valor acordado");
    const tipoAcordado: TipoAcordado | null = valorAcordado === null ? null : d.tipoAcordado === "FIJO" ? "FIJO" : "TON";
    // Por tonelada son miles (120.000), no pesos por kilo (120).
    if (tipoAcordado === "TON" && valorAcordado! < 1000)
      throw new ErrorCuadro("El valor acordado por tonelada va en pesos por tonelada (por ejemplo 120.000), no por kilo.");
    // Lo acordado que regia en esa fecha antes del cambio, y hasta cuando rige el nuevo.
    const antes = vigenciaEn(vigencias, desde);
    const siguiente = [...vigencias].reverse().find((v) => v.desde > desde) ?? null;
    if (!mismoAcordado(antes, { valorAcordado, tipoAcordado })) {
      // Lo acordado cambia la rentabilidad: solo el rol total y el administrativo.
      if (!puedeAcordado) throw new ErrorCuadro("Solo los roles total y administrativo pueden cambiar el valor acordado.");
      await exigirAcordadoLibre(tarifaId, desde, siguiente?.desde ?? null, "El valor acordado");
    }
    await pool.query<ResultSetHeader>(
      `INSERT INTO tarifas_flete_valores (tarifaFleteId, desde, valor, valorAcordado, tipoAcordado, creadoPorId) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor), valorAcordado = VALUES(valorAcordado), tipoAcordado = VALUES(tipoAcordado)`,
      [tarifaId, desde, valor, valorAcordado, tipoAcordado, usuarioId],
    );
    await sincronizarValorHoy(tarifaId);
  },

  /** Borra una vigencia (no la unica): ese rango vuelve a la anterior. */
  async borrar(tarifaId: number, id: number, puedeAcordado: boolean): Promise<void> {
    const vigencias = await vigenciasDe(tarifaId);
    const i = vigencias.findIndex((v) => v.id === id);
    if (i < 0) return;
    if (vigencias.length === 1) throw new ErrorCuadro("Es el unico valor de la tarifa: cambialo en vez de borrarlo.");
    const v = vigencias[i];
    const anterior = vigencias[i + 1] ?? null;
    const siguiente = vigencias[i - 1] ?? null;
    if (!mismoAcordado(v, anterior)) {
      if (!puedeAcordado) throw new ErrorCuadro("Ese valor tiene un acordado distinto: solo los roles total y administrativo lo pueden borrar.");
      await exigirAcordadoLibre(tarifaId, v.desde, siguiente?.desde ?? null, "Borrar ese valor");
    }
    await pool.query("DELETE FROM tarifas_flete_valores WHERE id = ? AND tarifaFleteId = ?", [id, tarifaId]);
    await sincronizarValorHoy(tarifaId);
  },

  /**
   * Viajes de la tarifa cuyo flete guardado no es el de la vigencia que rige
   * en su fecha (despues de agregar o corregir una vigencia), el mas reciente primero.
   */
  async recalculo(tarifaId: number): Promise<ViajeRecalculo[]> {
    const t = (await cargarTarifas()).find((x) => x.id === tarifaId);
    if (!t) throw new ErrorCuadro("Esa tarifa no esta en la matriz de fletes.");
    const [viajes] = await pool.query<RowDataPacket[]>(
      `SELECT id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, placa, empresa, manifiesto, pesoKg, tipoFlete, valorFijo, tarifaKilo, fleteAdicional,
              pesoFacturadoKg, facturaNumero, facturaFecha, enviadoFacturarEn
         FROM cuadro_viajes WHERE tarifaFleteId = ? AND anulado = 0 ORDER BY fecha DESC, id DESC`,
      [tarifaId],
    );
    const lista: ViajeRecalculo[] = [];
    for (const r of viajes) {
      const vigente = tarifaEn(t, String(r.fecha));
      if (vigente.valor === null) continue;
      const nuevo = fleteDeTarifa(vigente, num(r.pesoKg));
      const actual = {
        tipoFlete: r.tipoFlete ?? null,
        valorFijo: num(r.valorFijo),
        tarifaKilo: num(r.tarifaKilo),
        pesoFacturadoKg: num(r.pesoFacturadoKg),
        pesoKg: num(r.pesoKg),
        fleteAdicional: num(r.fleteAdicional),
      };
      const iguales =
        actual.tipoFlete === nuevo.tipoFlete &&
        igual(actual.tarifaKilo, nuevo.tarifaKilo) &&
        igual(actual.valorFijo, nuevo.valorFijo) &&
        igual(actual.fleteAdicional ?? 0, nuevo.fleteAdicional ?? 0) &&
        igual(actual.pesoFacturadoKg, nuevo.pesoFacturadoKg);
      if (iguales) continue;
      lista.push({
        id: Number(r.id),
        fecha: String(r.fecha),
        placa: String(r.placa),
        empresa: String(r.empresa),
        manifiesto: r.manifiesto ?? null,
        pesoKg: actual.pesoKg,
        valorActual: valorDeFlete(actual),
        valorNuevo: valorDeFlete({ ...nuevo, pesoKg: actual.pesoKg }),
        facturado: !!(r.facturaNumero || r.facturaFecha),
        enviado: !!r.enviadoFacturarEn,
      });
    }
    return lista;
  },

  /** Pone en esos viajes el flete de la vigencia de su fecha (los ya facturados no se tocan). Devuelve cuantos cambio. */
  async aplicarRecalculo(tarifaId: number, ids: unknown): Promise<number> {
    const elegidos = new Set((Array.isArray(ids) ? ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0));
    if (!elegidos.size) throw new ErrorCuadro("Elige los viajes a recalcular.");
    const t = (await cargarTarifas()).find((x) => x.id === tarifaId);
    if (!t) throw new ErrorCuadro("Esa tarifa no esta en la matriz de fletes.");
    const pendientes = (await this.recalculo(tarifaId)).filter((v) => elegidos.has(v.id) && !v.facturado);
    let cambiados = 0;
    for (const v of pendientes) {
      const f = fleteDeTarifa(tarifaEn(t, v.fecha), v.pesoKg);
      const [res] = await pool.query<ResultSetHeader>(
        `UPDATE cuadro_viajes SET tipoFlete = ?, tarifaKilo = ?, valorFijo = ?, fleteAdicional = ?, pesoFacturadoKg = ?
          WHERE id = ? AND tarifaFleteId = ? AND anulado = 0 AND facturaNumero IS NULL AND facturaFecha IS NULL`,
        [f.tipoFlete, f.tarifaKilo, f.valorFijo, f.fleteAdicional, f.pesoFacturadoKg, v.id, tarifaId],
      );
      cambiados += res.affectedRows;
    }
    return cambiados;
  },
};
