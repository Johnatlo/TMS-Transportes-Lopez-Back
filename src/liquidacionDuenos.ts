/**
 * Liquidacion a los duenos (docs/Liq duenos ejemplo.xlsx, "CUENTAS MILLER A
 * ..."): los viajes de un grupo de carros con su saldo, los conceptos que se le
 * suman o descuentan (creditos, sueldos, peajes, gastos compartidos) y lo que
 * se le paga. Si no se le paga todo, el saldo pendiente pasa a la siguiente.
 *
 * Se guarda una foto de los viajes y conceptos: el Excel de una liquidacion
 * vieja no cambia aunque despues se corrija un viaje.
 *
 * Gastos de los carros (Celso, Miller, Luisa: se les paga cada semana): salen
 * los gastos del libro que le tocaron a cada carro del grupo (gastos_reparto,
 * por fecha de causacion: los mismos de la cascada de Utilidades) que aun no
 * se le han descontado. Se elige cuales se descuentan en esta liquidacion; los
 * demas quedan pendientes para la siguiente. Lo descontado queda en
 * liquidaciones_duenos_gastos (al anular la liquidacion vuelven a pendientes).
 * Se cuentan desde la fecha que se elige en la primera liquidacion del grupo.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";
import { grupoDe, rentabilidad } from "./rentabilidad";
import type { FilaRentabilidad } from "./rentabilidad";

/** Un viaje en la liquidacion, como quedo al registrarla. */
export interface FilaLiquidacionDueno {
  id: number;
  fecha: string;
  placa: string;
  empresa: string;
  remision: string | null;
  /** Link (Drive) de la remision escaneada. */
  remisionUrl: string | null;
  /** Link (Drive) de la factura. */
  facturaUrl: string | null;
  manifiesto: string | null;
  facturaNumero: string | null;
  facturaFecha: string | null;
  valorEmpresa: number;
  retencion: number;
  reteIca: number;
  anticipoRenta: number;
  bancaria: number;
  supertransporte: number;
  comision: number;
  tLopez: number;
  descargue: number;
  poliza: number;
  /** "% empresa" (carros de Transportes Lopez). */
  pctEmpresa?: number;
  /** "Despachos" de Cartones America. */
  despachos?: number;
  anticipo: number;
  /** Saldo del viaje sin sus otros descuentos (esos van como conceptos). */
  saldo: number;
  fechaPagoEmpresa: string | null;
  /** La fecha de pago al dueno que tenia el viaje antes de liquidarlo (vuelve a ella si se anula). */
  fechaPagoAntes?: string | null;
}

/** Un concepto: valor con signo (negativo = se le descuenta) y la cuenta escrita, si la hay. */
export interface ConceptoLiquidacion {
  descripcion: string;
  expresion: string;
  valor: number;
}

/** Un gasto del libro que le toco a un carro del grupo (una causacion) y lo que falta descontarle al dueno. */
export interface GastoDueno {
  gastoId: number;
  vehiculoId: number;
  placa: string;
  /** Fecha de causacion (la parte del gasto de ese mes). */
  fecha: string;
  descripcion: string;
  categoria: string;
  origen: string | null;
  /** Lo que le toco al carro (negativo si es un ingreso). */
  monto: number;
  /** Lo que ya se le desconto en liquidaciones anteriores. */
  descontado: number;
  /** Lo que falta descontar (monto - descontado). */
  pendiente: number;
}

/** El gasto elegido para descontar en una liquidacion. */
export interface GastoElegido {
  gastoId: number;
  vehiculoId: number;
  fecha: string;
  monto: number;
}

/** Concepto de la liquidacion por un gasto descontado (mismo texto que arma la pantalla). */
export function conceptoDeGasto(g: Pick<GastoDueno, "descripcion" | "placa" | "fecha">, monto: number): ConceptoLiquidacion {
  const [a, m] = g.fecha.split("-");
  return { descripcion: `${g.descripcion} ${g.placa} (${m}/${a})`.slice(0, 300), expresion: "", valor: -monto };
}

/** Una liquidacion registrada. */
export interface LiquidacionDueno {
  id: number;
  grupo: string;
  nombre: string;
  fecha: string;
  filas: FilaLiquidacionDueno[];
  conceptos: ConceptoLiquidacion[];
  totalViajes: number;
  total: number;
  pagado: number;
  saldoPendiente: number;
  /** Desde que fecha se descuentan los gastos de los carros (null: liquidacion sin gastos). */
  gastosDesde: string | null;
}

/** Placa sin guiones ni espacios, para comparar. */
const placaClave = (p: string) => p.replace(/[^A-Z0-9]/gi, "").toUpperCase();
/** Llave de una causacion de un gasto en un carro. */
const llaveGasto = (g: { gastoId: number; vehiculoId: number; fecha: string }) => `${g.gastoId}|${g.vehiculoId}|${g.fecha}`;
/** A centavos. */
const c2 = (v: number) => Math.round(v * 100 + Number.EPSILON) / 100;

/**
 * Los carros de un grupo (los que hoy son del grupo por su placa o su socio
 * dueno; los de dos o mas socios son SOCIEDAD).
 */
async function vehiculosDelGrupo(grupo: string): Promise<Array<{ id: number; placa: string }>> {
  const [vehiculos] = await pool.query<RowDataPacket[]>("SELECT id, placa, flota, dueno FROM vehiculos WHERE eliminado = 0");
  const [sociedad] = await pool.query<RowDataPacket[]>(
    `SELECT vehiculoId FROM participaciones WHERE desde <= CURDATE() AND (hasta IS NULL OR hasta >= CURDATE())
      GROUP BY vehiculoId HAVING COUNT(DISTINCT socioId) > 1`,
  );
  const enSociedad = new Set(sociedad.map((s) => Number(s.vehiculoId)));
  return vehiculos
    .filter((v) => grupoDe(String(v.placa), String(v.flota ?? ""), v.dueno ?? null, enSociedad.has(Number(v.id))) === grupo)
    .map((v) => ({ id: Number(v.id), placa: String(v.placa) }));
}

/** La foto de un viaje de la rentabilidad para la liquidacion. */
export function fotoViaje(f: FilaRentabilidad): FilaLiquidacionDueno {
  return {
    id: f.id,
    fecha: f.fecha,
    placa: f.placa,
    empresa: f.empresa,
    remision: f.remision,
    remisionUrl: f.remisionUrl,
    facturaUrl: f.facturaUrl,
    manifiesto: f.manifiesto,
    facturaNumero: f.facturaNumero,
    facturaFecha: f.facturaFecha,
    valorEmpresa: f.valorEmpresa,
    retencion: f.retencion,
    reteIca: f.reteIca,
    anticipoRenta: f.anticipoRenta,
    bancaria: f.bancaria,
    supertransporte: f.supertransporte,
    comision: f.comision,
    tLopez: f.tLopez,
    descargue: f.descargue,
    poliza: f.poliza,
    pctEmpresa: f.pctEmpresa,
    despachos: f.despachos,
    anticipo: f.anticipo,
    saldo: f.saldoBeneficiario + f.otrosDescuentos,
    fechaPagoEmpresa: f.fechaPagoEmpresa,
    fechaPagoAntes: f.fechaPagoBeneficiario,
  };
}

/**
 * Totales (exportado para las pruebas). Sin valor pagado se le paga todo; si el
 * total es negativo no se le paga nada y el dueno queda debiendo.
 */
export function totalesLiquidacion(filas: Array<{ saldo: number }>, conceptos: Array<{ valor: number }>, pagado: number | null) {
  const totalViajes = filas.reduce((s, f) => s + f.saldo, 0);
  const total = Math.round(totalViajes + conceptos.reduce((s, c) => s + c.valor, 0));
  const valorPagado = pagado ?? Math.max(total, 0);
  return { totalViajes, total, pagado: valorPagado, saldoPendiente: total - valorPagado };
}

/** Lee los conceptos que llegan en la peticion. */
function leerConceptos(x: unknown): ConceptoLiquidacion[] {
  if (x !== undefined && !Array.isArray(x)) throw new ErrorCuadro("Los conceptos no son validos.");
  return ((x ?? []) as Record<string, unknown>[]).map((c) => {
    const descripcion = String(c.descripcion ?? "")
      .trim()
      .slice(0, 300);
    const valor = Number(c.valor);
    if (!descripcion) throw new ErrorCuadro("Hay un concepto sin descripcion.");
    if (!Number.isFinite(valor)) throw new ErrorCuadro(`"${descripcion}" no tiene un valor valido.`);
    return {
      descripcion,
      expresion: String(c.expresion ?? "")
        .trim()
        .slice(0, 120),
      valor,
    };
  });
}

/** Lee los gastos elegidos que llegan en la peticion. */
function leerGastos(x: unknown): GastoElegido[] {
  if (x !== undefined && x !== null && !Array.isArray(x)) throw new ErrorCuadro("Los gastos no son validos.");
  const vistos = new Set<string>();
  return ((x ?? []) as Record<string, unknown>[]).map((g) => {
    const e = { gastoId: Number(g.gastoId), vehiculoId: Number(g.vehiculoId), fecha: String(g.fecha ?? "").slice(0, 10), monto: Number(g.monto) };
    if (!(e.gastoId > 0) || !(e.vehiculoId > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(e.fecha) || !Number.isFinite(e.monto))
      throw new ErrorCuadro("Hay un gasto que no es valido.");
    if (vistos.has(llaveGasto(e))) throw new ErrorCuadro("Hay un gasto repetido.");
    vistos.add(llaveGasto(e));
    return e;
  });
}

/** Fila de la tabla a una liquidacion. */
function aLiquidacion(r: RowDataPacket): LiquidacionDueno {
  const fecha = r.fecha instanceof Date ? r.fecha.toISOString().slice(0, 10) : String(r.fecha).slice(0, 10);
  return {
    id: Number(r.id),
    grupo: String(r.grupo),
    nombre: String(r.nombre),
    fecha,
    filas: JSON.parse(String(r.filas)),
    conceptos: JSON.parse(String(r.conceptos)),
    totalViajes: Number(r.totalViajes),
    total: Number(r.total),
    pagado: Number(r.pagado),
    saldoPendiente: Number(r.saldoPendiente),
    gastosDesde: r.gastosDesde ? (r.gastosDesde instanceof Date ? r.gastosDesde.toISOString().slice(0, 10) : String(r.gastosDesde).slice(0, 10)) : null,
  };
}

/** Repositorio de las liquidaciones a los duenos. */
export const liquidacionDuenos = {
  /** Las liquidaciones registradas, las mas recientes primero. */
  async listar(): Promise<LiquidacionDueno[]> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT * FROM liquidaciones_duenos ORDER BY id DESC");
    return filas.map(aLiquidacion);
  },

  /**
   * Gastos de los carros del grupo sin descontar al dueno, causados desde
   * `desde` hasta `hasta` (la fecha de la liquidacion). Si el grupo ya tiene
   * liquidaciones con gastos, se cuentan desde la fecha de la primera (no se
   * puede cambiar: los pendientes no se pierden). Devuelve tambien esa fecha.
   */
  async gastosPendientes(grupo: string, desdePedido: string, hasta: string): Promise<{ desde: string; fija: boolean; gastos: GastoDueno[] }> {
    const [[previa]] = await pool.query<RowDataPacket[]>(
      "SELECT DATE_FORMAT(MIN(gastosDesde), '%Y-%m-%d') AS desde FROM liquidaciones_duenos WHERE grupo = ? AND gastosDesde IS NOT NULL",
      [grupo],
    );
    const fija = !!previa?.desde;
    const desde = fija ? String(previa.desde) : desdePedido;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) throw new ErrorCuadro("Escribe desde y hasta que fecha van los gastos.");
    const carros = await vehiculosDelGrupo(grupo);
    if (!carros.length) return { desde, fija, gastos: [] };
    const placaDe = new Map(carros.map((c) => [c.id, c.placa]));
    const ids = carros.map((c) => c.id);
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT r.gastoId, r.vehiculoId, DATE_FORMAT(r.fecha, '%Y-%m-%d') AS fecha, SUM(r.monto) AS monto, g.descripcion, g.categoria, g.origen, g.tipo
         FROM gastos_reparto r JOIN gastos g ON g.id = r.gastoId
        WHERE g.anulado = 0 AND r.vehiculoId IN (?) AND r.fecha BETWEEN ? AND ?
        GROUP BY r.gastoId, r.vehiculoId, r.fecha, g.descripcion, g.categoria, g.origen, g.tipo
        ORDER BY r.fecha, r.gastoId`,
      [ids, desde, hasta],
    );
    const [hechos] = await pool.query<RowDataPacket[]>(
      `SELECT gastoId, vehiculoId, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, SUM(monto) AS monto FROM liquidaciones_duenos_gastos
        WHERE vehiculoId IN (?) GROUP BY gastoId, vehiculoId, fecha`,
      [ids],
    );
    const descontado = new Map(
      hechos.map((h) => [llaveGasto({ gastoId: Number(h.gastoId), vehiculoId: Number(h.vehiculoId), fecha: String(h.fecha) }), Number(h.monto)]),
    );
    const gastos: GastoDueno[] = [];
    for (const f of filas) {
      const g = { gastoId: Number(f.gastoId), vehiculoId: Number(f.vehiculoId), fecha: String(f.fecha) };
      const monto = c2((f.tipo === "INGRESO" ? -1 : 1) * Number(f.monto));
      const ya = c2(descontado.get(llaveGasto(g)) ?? 0);
      const pendiente = c2(monto - ya);
      if (Math.abs(pendiente) < 0.01) continue;
      gastos.push({
        ...g,
        placa: placaDe.get(g.vehiculoId) ?? "?",
        descripcion: String(f.descripcion),
        categoria: String(f.categoria),
        origen: f.origen ?? null,
        monto,
        descontado: ya,
        pendiente,
      });
    }
    return { desde, fija, gastos };
  },

  /**
   * Registra la liquidacion ({ grupo, nombre?, fecha, ids, conceptos, pagado? })
   * y les pone a los viajes su fecha de pago al dueno, todo o nada. Un viaje
   * puede traer ya la fecha programada para pagarle (Pago al dueno); lo que no
   * se deja es liquidar uno que ya esta en otra liquidacion.
   */
  async registrar(d: Record<string, unknown>): Promise<LiquidacionDueno> {
    const grupo = String(d.grupo ?? "").trim();
    const fecha = String(d.fecha ?? "").slice(0, 10);
    const ids = [...new Set((Array.isArray(d.ids) ? d.ids : []).map(Number).filter((x) => x > 0))];
    if (!grupo || grupo === "TERCEROS") throw new ErrorCuadro("Elige el grupo del dueno (los terceros se liquidan en Pago a terceros).");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha de la liquidacion.");
    const elegidosGasto = leerGastos(d.gastos);
    if (ids.length === 0 && elegidosGasto.length === 0) throw new ErrorCuadro("Elige al menos un viaje o un gasto.");
    const conceptos = leerConceptos(d.conceptos);
    // Los gastos elegidos: deben seguir pendientes por ese valor (otro pudo descontarlos mientras tanto).
    let gastosDesde: string | null = null;
    if (elegidosGasto.length) {
      const p = await this.gastosPendientes(grupo, String(d.gastosDesde ?? "").slice(0, 10), fecha);
      gastosDesde = p.desde;
      const pendientes = new Map(p.gastos.map((g) => [llaveGasto(g), g]));
      for (const e of elegidosGasto) {
        const g = pendientes.get(llaveGasto(e));
        if (!g || Math.abs(g.pendiente - e.monto) >= 0.01)
          throw new ErrorCuadro("Algun gasto ya se desconto o cambio de valor. Vuelve a abrir la liquidacion.");
        conceptos.push(conceptoDeGasto(g, g.pendiente));
      }
    }
    const pagado = d.pagado === null || d.pagado === undefined || d.pagado === "" ? null : Number(d.pagado);
    if (pagado !== null && !Number.isFinite(pagado)) throw new ErrorCuadro("El valor pagado no es valido.");

    const viajes = ids.length ? (await rentabilidad.listar()).filter((f) => ids.includes(f.id)) : [];
    const ajenos = viajes.filter((f) => f.grupo !== grupo);
    if (viajes.length !== ids.length || ajenos.length) throw new ErrorCuadro(`Hay viajes que no son del grupo ${grupo}.`);
    const filas = viajes.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id).map(fotoViaje);
    const t = totalesLiquidacion(filas, conceptos, pagado);

    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      if (ids.length) {
        // Bloquea las liquidaciones mientras tanto: dos al tiempo no pueden llevarse el mismo viaje.
        const [previas] = await con.query<RowDataPacket[]>("SELECT filas FROM liquidaciones_duenos FOR UPDATE");
        const liquidados = new Set(previas.flatMap((p) => (JSON.parse(String(p.filas)) as Array<{ id: number }>).map((f) => Number(f.id))));
        if (ids.some((id) => liquidados.has(id))) throw new ErrorCuadro("Algun viaje ya esta en otra liquidacion. Vuelve a abrir la liquidacion.");
        const [vivos] = await con.query<RowDataPacket[]>("SELECT id FROM cuadro_viajes WHERE id IN (?) AND anulado = 0 FOR UPDATE", [ids]);
        if (vivos.length !== ids.length) throw new ErrorCuadro("Algun viaje se anulo. Vuelve a abrir la liquidacion.");
        await con.query("UPDATE cuadro_viajes SET fechaPagoSaldo = ? WHERE id IN (?)", [fecha, ids]);
      }
      const [res] = await con.query<ResultSetHeader>(
        `INSERT INTO liquidaciones_duenos (grupo, nombre, fecha, filas, conceptos, totalViajes, total, pagado, saldoPendiente, gastosDesde)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          grupo,
          String(d.nombre ?? "")
            .trim()
            .slice(0, 80) || grupo,
          fecha,
          JSON.stringify(filas),
          JSON.stringify(conceptos),
          t.totalViajes,
          t.total,
          t.pagado,
          t.saldoPendiente,
          gastosDesde,
        ],
      );
      if (elegidosGasto.length)
        await con.query("INSERT INTO liquidaciones_duenos_gastos (liquidacionId, gastoId, vehiculoId, fecha, monto) VALUES ?", [
          elegidosGasto.map((g) => [res.insertId, g.gastoId, g.vehiculoId, g.fecha, g.monto]),
        ]);
      await con.commit();
      const [nueva] = await pool.query<RowDataPacket[]>("SELECT * FROM liquidaciones_duenos WHERE id = ?", [res.insertId]);
      return aLiquidacion(nueva[0]);
    } catch (exc) {
      await con.rollback();
      throw exc;
    } finally {
      con.release();
    }
  },

  /**
   * Anula la ultima liquidacion de sus carros (no hay una posterior del grupo
   * con alguno de sus carros: se liquida carro por carro) y devuelve sus viajes
   * a la fecha de pago que tenian antes (solo los que siguen con esa fecha). Las anteriores no: de ellas
   * sale el saldo pendiente que arrastra la siguiente.
   */
  async anular(id: number): Promise<void> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT * FROM liquidaciones_duenos WHERE id = ?", [id]);
    if (!filas[0]) throw new ErrorCuadro("Esa liquidacion no existe.");
    const l = aLiquidacion(filas[0]);
    // Los carros de cada liquidacion: los de sus viajes y los de sus gastos descontados.
    const [conGastos] = await pool.query<RowDataPacket[]>(
      `SELECT lg.liquidacionId, v.placa FROM liquidaciones_duenos_gastos lg JOIN liquidaciones_duenos ld ON ld.id = lg.liquidacionId
        JOIN vehiculos v ON v.id = lg.vehiculoId WHERE ld.grupo = ? AND ld.id >= ?`,
      [l.grupo, id],
    );
    const placasDe = (x: LiquidacionDueno, lid: number) =>
      new Set([
        ...x.filas.map((f) => placaClave(f.placa)),
        ...conGastos.filter((g) => Number(g.liquidacionId) === lid).map((g) => placaClave(String(g.placa))),
      ]);
    const placas = placasDe(l, id);
    const [posteriores] = await pool.query<RowDataPacket[]>("SELECT * FROM liquidaciones_duenos WHERE grupo = ? AND id > ?", [l.grupo, id]);
    if (posteriores.some((p) => [...placasDe(aLiquidacion(p), Number(p.id))].some((x) => placas.has(x))))
      throw new ErrorCuadro("Solo se puede anular la ultima liquidacion de esos carros: hay una posterior con alguno de ellos.");
    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      for (const f of l.filas)
        await con.query("UPDATE cuadro_viajes SET fechaPagoSaldo = ? WHERE id = ? AND fechaPagoSaldo = ?", [f.fechaPagoAntes ?? null, f.id, l.fecha]);
      // Sus gastos descontados (liquidaciones_duenos_gastos) se borran en cascada: vuelven a quedar pendientes.
      await con.query("DELETE FROM liquidaciones_duenos WHERE id = ?", [id]);
      await con.commit();
    } catch (exc) {
      await con.rollback();
      throw exc;
    } finally {
      con.release();
    }
  },
};
