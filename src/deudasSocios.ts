/**
 * Deudas de los socios con la empresa (Gastos > Deudas de socios): una cuenta
 * por cobrar a cada socio, que pagan sus vehiculos. Los calculos estan en
 * calculoDeudas.ts.
 *
 * - Una deuda es del socio y se divide entre los vehiculos que se elijan (por
 *   su participacion en cada uno o en partes iguales). Es una sola deuda: se
 *   ve a nombre del socio y en cada vehiculo con su parte.
 * - Tipos:
 *   . APLAZADO: un gasto que el socio pidio no asumir ese mes. La empresa lo
 *     cubre: en el reparto de ese mes vuelve al fondo de los vehiculos. La
 *     rentabilidad no cambia (el gasto si ocurrio en su mes).
 *   . PRESTAMO: plata que la empresa le presto o le adelanto al socio.
 *   . ANTERIOR: lo que ya debia antes de empezar en el sistema.
 * - Abonos:
 *   . REPARTO: se descuenta en el reparto de un mes: sale del fondo de los
 *     vehiculos de la deuda, en la misma proporcion. SOFI no lo propone solo:
 *     se registra a mano (el reparto solo avisa de las deudas pendientes).
 *   . PAGO: el socio pago directo; no mueve los fondos.
 * - Un mes aprobado en Reparto a socios no cambia: sus aplazados y descuentos
 *   quedan como estan.
 * - Las deudas por cuotas de creditos que no se pagaron siguen en Descontar.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { estaRepartido } from "./proteccionMeses";
import type { RepartosAprobados } from "./proteccionMeses";
import { dia, ErrorCuadro, hoyColombia } from "./cuadro";
import { dividirAbono, dividirDeuda, movimientosDelMes } from "./calculoDeudas";
import type { ParteVehiculo, RepartoDeuda } from "./calculoDeudas";
import { aCentavos, aPesos } from "./prorrateo";
import { mesDelReparto, mesInicioReparto, participacionesEn, periodoReparto } from "./calculoUtilidades";
import type { Participacion } from "./calculoUtilidades";
import type { EmpresaVehiculo } from "./roles";

/** Tipo de una deuda. */
export type TipoDeudaSocio = "APLAZADO" | "PRESTAMO" | "ANTERIOR";
export const TIPOS_DEUDA: TipoDeudaSocio[] = ["APLAZADO", "PRESTAMO", "ANTERIOR"];
/** Tipo de un abono. */
export type TipoAbonoDeuda = "REPARTO" | "PAGO";

/** Un abono a una deuda. */
export interface AbonoDeudaSocio {
  id: number;
  tipo: TipoAbonoDeuda;
  /** Mes del reparto en que se desconto (REPARTO). */
  mes: string | null;
  fecha: string;
  monto: number;
  nota: string | null;
  /** Lo que puso cada vehiculo (REPARTO). */
  vehiculos: Array<ParteVehiculo & { placa: string }>;
  /** El mes ya esta aprobado en Reparto a socios: no se puede quitar. */
  bloqueado: boolean;
}

/** Una deuda de un socio con la empresa. */
export interface DeudaSocio {
  id: number;
  socioId: number;
  socio: string;
  tipo: TipoDeudaSocio;
  fecha: string;
  descripcion: string;
  monto: number;
  reparto: RepartoDeuda;
  gastoId: number | null;
  /** La parte de cada vehiculo. */
  vehiculos: Array<ParteVehiculo & { placa: string; empresa: EmpresaVehiculo | null }>;
  abonos: AbonoDeudaSocio[];
  abonado: number;
  saldo: number;
  anulada: boolean;
  creadoPor: string | null;
  /** Aplazado de un mes aprobado: no se puede anular. */
  bloqueada: boolean;
}

/** Texto recortado (vacio = null). */
const texto = (v: unknown, max: number) =>
  String(v ?? "")
    .trim()
    .slice(0, max) || null;

/** Fecha AAAA-MM-DD valida. */
function fechaDe(v: unknown, campo: string): string {
  const t = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || Number.isNaN(Date.parse(t))) throw new ErrorCuadro(`Revisa ${campo}.`);
  return t;
}

/** Valor en pesos mayor que cero. */
function montoDe(v: unknown, campo: string): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new ErrorCuadro(`Escribe ${campo} (mayor que cero).`);
  return aPesos(aCentavos(n));
}

/** Fechas de cierre del reparto escritas a mano ({ "AAAA-MM": "AAAA-MM-DD" }). */
export async function cierresReparto(): Promise<Map<string, string>> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT mes, hasta FROM cortes_reparto");
  return new Map(filas.map((f) => [String(f.mes), dia(f.hasta)!]));
}

/** Lo aprobado en Reparto a socios: los meses completos y los carros sueltos. */
export async function repartosAprobados(): Promise<RepartosAprobados> {
  const [meses] = await pool.query<RowDataPacket[]>("SELECT mes FROM repartos_utilidades");
  const [carros] = await pool.query<RowDataPacket[]>("SELECT mes, vehiculoId FROM repartos_vehiculos");
  return { completos: new Set(meses.map((m) => String(m.mes))), carros: new Set(carros.map((c) => `${c.mes}|${c.vehiculoId}`)) };
}

/** Mes en que arrancan los fondos (el primer periodo completo desde la fecha de inicio de los gastos). */
async function mesInicio(): Promise<string> {
  const [[p]] = await pool.query<RowDataPacket[]>("SELECT gastosDesde FROM parametros_empresa WHERE id = 1");
  return mesInicioReparto(dia(p?.gastosDesde) ?? "2026-08-01", await cierresReparto());
}

/** Un mes que mueve los fondos de esos carros: desde el inicio y sin aprobar el reparto de ninguno de ellos. */
async function exigirMesAbierto(mes: string, que: string, vehiculos: Array<{ vehiculoId: number }>): Promise<void> {
  const inicio = await mesInicio();
  if (mes < inicio) throw new ErrorCuadro(`${que}: los fondos arrancan en ${inicio}; elige ese mes o uno posterior.`);
  if (
    estaRepartido(
      await repartosAprobados(),
      mes,
      vehiculos.map((v) => v.vehiculoId),
    )
  )
    throw new ErrorCuadro(`${que}: el reparto de esos vehiculos en ${mes} ya esta aprobado (anula la aprobacion en Reparto a socios).`);
}

/** Participaciones de todos los vehiculos (con su vigencia). */
async function participaciones(): Promise<Participacion[]> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, socioId, porcentaje, desde, hasta FROM participaciones ORDER BY vehiculoId, desde");
  return filas.map((f) => ({ vehiculoId: f.vehiculoId, socioId: f.socioId, porcentaje: Number(f.porcentaje), desde: dia(f.desde)!, hasta: dia(f.hasta) }));
}

/** Un socio con los vehiculos en que tiene participacion. */
export interface SocioConVehiculos {
  id: number;
  nombre: string;
  /** Vehiculos con su participacion en la fecha (0 si en esa fecha no tiene, pero si en otra). */
  vehiculos: Array<{ id: number; placa: string; empresa: EmpresaVehiculo | null; porcentaje: number }>;
}

/** Los socios activos con sus vehiculos y su participacion en una fecha (para elegir a que vehiculos va la deuda). */
export async function sociosConVehiculos(fecha: string = hoyColombia()): Promise<SocioConVehiculos[]> {
  const [socios] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM socios WHERE activo = 1 ORDER BY nombre");
  const [flota] = await pool.query<RowDataPacket[]>("SELECT id, placa, empresa FROM vehiculos WHERE eliminado = 0 AND empresa IS NOT NULL ORDER BY placa");
  const todas = await participaciones();
  return socios.map((s) => ({
    id: s.id as number,
    nombre: String(s.nombre),
    vehiculos: flota
      .filter((v) => todas.some((p) => p.vehiculoId === v.id && p.socioId === s.id))
      .map((v) => ({
        id: v.id as number,
        placa: String(v.placa),
        empresa: v.empresa ?? null,
        porcentaje: participacionesEn(todas, v.id, fecha)
          .filter((p) => p.socioId === s.id)
          .reduce((t, p) => t + p.porcentaje, 0),
      })),
  }));
}

/** Lee y valida una deuda nueva; devuelve sus datos y la parte de cada vehiculo. */
async function leerDeuda(d: Record<string, unknown>) {
  const socioId = Number(d.socioId);
  const fecha = fechaDe(d.fecha, "la fecha");
  const [socio] = (await sociosConVehiculos(fecha)).filter((s) => s.id === socioId);
  if (!socio) throw new ErrorCuadro("Elige el socio.");
  const tipo = String(d.tipo ?? "") as TipoDeudaSocio;
  if (!TIPOS_DEUDA.includes(tipo)) throw new ErrorCuadro("Elige el tipo de deuda.");
  const monto = montoDe(d.monto, "el valor de la deuda");
  const descripcion = texto(d.descripcion, 300);
  if (!descripcion) throw new ErrorCuadro("Escribe de que es la deuda.");
  const reparto: RepartoDeuda = d.reparto === "IGUALES" ? "IGUALES" : "PARTICIPACION";
  const ids = [...new Set((Array.isArray(d.vehiculos) ? d.vehiculos : []).map(Number))];
  const elegidos = ids.map((id) => {
    const v = socio.vehiculos.find((x) => x.id === id);
    if (!v) throw new ErrorCuadro(`Ese vehiculo no es de ${socio.nombre}.`);
    return { vehiculoId: v.id, porcentaje: v.porcentaje };
  });
  let partes: ParteVehiculo[];
  try {
    partes = dividirDeuda(monto, elegidos, reparto);
  } catch (exc) {
    throw new ErrorCuadro((exc as Error).message);
  }
  let gastoId: number | null = null;
  if (d.gastoId) {
    const [[g]] = await pool.query<RowDataPacket[]>("SELECT id FROM gastos WHERE id = ? AND anulado = 0", [Number(d.gastoId)]);
    if (!g) throw new ErrorCuadro("Ese gasto no existe o esta anulado.");
    gastoId = g.id;
  }
  return { socio, tipo, fecha, monto, descripcion, reparto, partes, gastoId };
}

/** Deudas de los socios con la empresa: crear, anular, abonar y listar. */
export const deudasSocios = {
  /** Como quedaria repartida una deuda entre los vehiculos (sin guardar). */
  async previa(d: Record<string, unknown>): Promise<ParteVehiculo[]> {
    return (await leerDeuda(d)).partes;
  },

  /**
   * Crea una deuda ({ socioId, tipo, fecha, descripcion, monto, vehiculos,
   * reparto PARTICIPACION/IGUALES, gastoId? }). Un aplazado mueve el fondo de
   * su mes: ese mes debe estar desde el inicio y sin aprobar.
   */
  async crear(d: Record<string, unknown>, usuarioId: number | null): Promise<number> {
    const x = await leerDeuda(d);
    if (x.tipo === "APLAZADO") await exigirMesAbierto(mesDelReparto(x.fecha, await cierresReparto()), "El gasto aplazado", x.partes);
    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      const [res] = await con.query<ResultSetHeader>(
        `INSERT INTO deudas_socios (socioId, tipo, fecha, monto, reparto, gastoId, descripcion, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [x.socio.id, x.tipo, x.fecha, x.monto.toFixed(2), x.reparto, x.gastoId, x.descripcion, usuarioId],
      );
      for (const p of x.partes)
        await con.query("INSERT INTO deudas_socios_vehiculos (deudaId, vehiculoId, monto) VALUES (?, ?, ?)", [res.insertId, p.vehiculoId, p.monto.toFixed(2)]);
      await con.commit();
      return res.insertId;
    } catch (exc) {
      await con.rollback();
      throw exc;
    } finally {
      con.release();
    }
  },

  /** Anula una deuda sin abonos (un aplazado, solo si su mes no esta aprobado). */
  async anular(id: number): Promise<void> {
    const [deuda] = (await this.listar()).filter((x) => x.id === id);
    if (!deuda || deuda.anulada) throw new ErrorCuadro("Esa deuda no existe o ya esta anulada.");
    if (deuda.abonos.length) throw new ErrorCuadro("La deuda tiene abonos: quitalos primero.");
    if (deuda.bloqueada) throw new ErrorCuadro(`El reparto de ${deuda.fecha.slice(0, 7)} ya esta aprobado: el aplazado no se puede anular.`);
    await pool.query("UPDATE deudas_socios SET anulada = 1 WHERE id = ?", [id]);
  },

  /**
   * Abona a una deuda ({ tipo REPARTO/PAGO, mes (REPARTO), fecha (PAGO),
   * monto, nota? }). REPARTO: se descuenta del fondo de los vehiculos de la
   * deuda en el reparto de ese mes (desde el inicio y sin aprobar).
   */
  async abonar(deudaId: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const [deuda] = (await this.listar()).filter((x) => x.id === deudaId);
    if (!deuda || deuda.anulada) throw new ErrorCuadro("Esa deuda no existe o esta anulada.");
    const tipo: TipoAbonoDeuda = d.tipo === "PAGO" ? "PAGO" : "REPARTO";
    const monto = montoDe(d.monto, "el valor del abono");
    if (aCentavos(monto) > aCentavos(deuda.saldo)) throw new ErrorCuadro(`El abono pasa de lo que debe (${deuda.saldo.toLocaleString("es-CO")}).`);
    let mes: string | null = null;
    let fecha: string;
    if (tipo === "REPARTO") {
      mes = String(d.mes ?? "");
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) throw new ErrorCuadro("Elige el mes del reparto en que se descuenta.");
      if (deuda.tipo === "APLAZADO" && mes < mesDelReparto(deuda.fecha, await cierresReparto()))
        throw new ErrorCuadro("Un aplazado se descuenta en el reparto de su mes o despues.");
      await exigirMesAbierto(mes, "El descuento", deuda.vehiculos);
      fecha = `${mes}-01`;
    } else fecha = fechaDe(d.fecha, "la fecha del pago");
    const partes = tipo === "REPARTO" ? dividirAbono(monto, deuda.vehiculos) : [];
    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      const [res] = await con.query<ResultSetHeader>(
        "INSERT INTO deudas_socios_abonos (deudaId, tipo, mes, fecha, monto, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [deudaId, tipo, mes, fecha, monto.toFixed(2), texto(d.nota, 300), usuarioId],
      );
      for (const p of partes)
        await con.query("INSERT INTO deudas_socios_abonos_vehiculos (abonoId, vehiculoId, monto) VALUES (?, ?, ?)", [
          res.insertId,
          p.vehiculoId,
          p.monto.toFixed(2),
        ]);
      await con.commit();
    } catch (exc) {
      await con.rollback();
      throw exc;
    } finally {
      con.release();
    }
  },

  /** Quita un abono (uno descontado en un reparto, solo si ese mes no esta aprobado). */
  async quitarAbono(abonoId: number): Promise<void> {
    const [[a]] = await pool.query<RowDataPacket[]>("SELECT tipo, mes FROM deudas_socios_abonos WHERE id = ?", [abonoId]);
    if (!a) throw new ErrorCuadro("Ese abono no existe.");
    const [suyos] = await pool.query<RowDataPacket[]>("SELECT vehiculoId FROM deudas_socios_abonos_vehiculos WHERE abonoId = ?", [abonoId]);
    if (
      a.tipo === "REPARTO" &&
      estaRepartido(
        await repartosAprobados(),
        String(a.mes),
        suyos.map((v) => Number(v.vehiculoId)),
      )
    )
      throw new ErrorCuadro(`El reparto de ${a.mes} ya esta aprobado: el descuento no se puede quitar.`);
    await pool.query("DELETE FROM deudas_socios_abonos_vehiculos WHERE abonoId = ?", [abonoId]);
    await pool.query("DELETE FROM deudas_socios_abonos WHERE id = ?", [abonoId]);
  },

  /** Todas las deudas (tambien las anuladas) con sus vehiculos, abonos y saldo. */
  async listar(): Promise<DeudaSocio[]> {
    const [deudas] = await pool.query<RowDataPacket[]>(
      `SELECT d.*, s.nombre AS socio, u.nombre AS creadoPor FROM deudas_socios d JOIN socios s ON s.id = d.socioId
         LEFT JOIN usuarios u ON u.id = d.creadoPorId ORDER BY d.fecha DESC, d.id DESC`,
    );
    if (!deudas.length) return [];
    const ids = deudas.map((d) => d.id);
    const [vehs] = await pool.query<RowDataPacket[]>(
      `SELECT dv.deudaId, dv.vehiculoId, dv.monto, v.placa, v.empresa FROM deudas_socios_vehiculos dv JOIN vehiculos v ON v.id = dv.vehiculoId
        WHERE dv.deudaId IN (?) ORDER BY v.placa`,
      [ids],
    );
    const [abonos] = await pool.query<RowDataPacket[]>("SELECT * FROM deudas_socios_abonos WHERE deudaId IN (?) ORDER BY fecha, id", [ids]);
    const [abVehs] = abonos.length
      ? await pool.query<RowDataPacket[]>(
          `SELECT av.abonoId, av.vehiculoId, av.monto, v.placa FROM deudas_socios_abonos_vehiculos av JOIN vehiculos v ON v.id = av.vehiculoId
            WHERE av.abonoId IN (?)`,
          [abonos.map((a) => a.id)],
        )
      : [[] as RowDataPacket[]];
    const aprobados = await repartosAprobados();
    const idsDe = (lista: RowDataPacket[]) => lista.map((v) => Number(v.vehiculoId));
    const cierres = await cierresReparto();
    return deudas.map((d) => {
      const suyos = abonos
        .filter((a) => a.deudaId === d.id)
        .map((a): AbonoDeudaSocio => ({
          id: a.id,
          tipo: a.tipo,
          mes: a.mes ?? null,
          fecha: dia(a.fecha)!,
          monto: Number(a.monto),
          nota: a.nota ?? null,
          vehiculos: abVehs.filter((v) => v.abonoId === a.id).map((v) => ({ vehiculoId: v.vehiculoId, placa: v.placa, monto: Number(v.monto) })),
          bloqueado: a.tipo === "REPARTO" && estaRepartido(aprobados, String(a.mes), idsDe(abVehs.filter((v) => v.abonoId === a.id))),
        }));
      const monto = Number(d.monto);
      const abonado = aPesos(suyos.reduce((t, a) => t + aCentavos(a.monto), 0));
      const fecha = dia(d.fecha)!;
      return {
        id: d.id,
        socioId: d.socioId,
        socio: d.socio,
        tipo: d.tipo,
        fecha,
        descripcion: d.descripcion,
        monto,
        reparto: d.reparto === "IGUALES" ? "IGUALES" : "PARTICIPACION",
        gastoId: d.gastoId ?? null,
        vehiculos: vehs
          .filter((v) => v.deudaId === d.id)
          .map((v) => ({ vehiculoId: v.vehiculoId, placa: v.placa, empresa: v.empresa ?? null, monto: Number(v.monto) })),
        abonos: suyos,
        abonado,
        saldo: d.anulada ? 0 : aPesos(aCentavos(monto) - aCentavos(abonado)),
        anulada: !!d.anulada,
        creadoPor: d.creadoPor ?? null,
        bloqueada: d.tipo === "APLAZADO" && estaRepartido(aprobados, mesDelReparto(fecha, cierres), idsDe(vehs.filter((v) => v.deudaId === d.id))),
      };
    });
  },

  /** Lo que las deudas mueven en el fondo de cada vehiculo en un mes ("AAAA-MM", su periodo de reparto): aplazados (suman) y descuentos (restan). */
  async delMes(mes: string): Promise<Map<number, { aplazado: number; descontado: number }>> {
    const todas = await this.listar();
    return movimientosDelMes(
      mes,
      periodoReparto(mes, await cierresReparto()),
      todas.map((d) => ({ tipo: d.tipo, fecha: d.fecha, anulada: d.anulada, partes: d.vehiculos })),
      todas.flatMap((d) => (d.anulada ? [] : d.abonos.map((a) => ({ tipo: a.tipo, mes: a.mes, partes: a.vehiculos })))),
    );
  },

  /** Lo que cada socio debe hoy (solo los que deben), para avisar en el reparto. */
  async pendientesPorSocio(): Promise<Array<{ socioId: number; socio: string; saldo: number; deudas: number }>> {
    const r = new Map<number, { socioId: number; socio: string; saldo: number; deudas: number }>();
    for (const d of await this.listar()) {
      if (d.anulada || d.saldo <= 0) continue;
      const x = r.get(d.socioId) ?? { socioId: d.socioId, socio: d.socio, saldo: 0, deudas: 0 };
      x.saldo = aPesos(aCentavos(x.saldo) + aCentavos(d.saldo));
      x.deudas += 1;
      r.set(d.socioId, x);
    }
    return [...r.values()].sort((a, b) => b.saldo - a.saldo);
  },
};
