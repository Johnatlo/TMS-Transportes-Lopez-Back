/**
 * Inventario de repuestos y llantas de la flota propia (mantenimiento, fase 2).
 *
 * Como lo pidio la gerencia (23/12/2026), lo mas sencillo posible:
 * - Una COMPRA es un lote: quien compro (un socio o la empresa), fecha,
 *   proveedor, que es, cuantas y el costo por unidad. No se lleva donde esta
 *   guardado (casas de los socios, vehiculos): solo que existe.
 * - Las LLANTAS se numeran una por una al registrar la compra (LL-0001...),
 *   con su marca y medida. Se montan en una posicion de un vehiculo (la misma
 *   de la vista desde abajo: "llanta-16"), se mueven (rotacion), se
 *   desmontan o se dan de baja. Con el odometro del GPS se saben los km que
 *   ha rodado cada una.
 * - Los demas REPUESTOS se llevan por cantidad: cada salida a un vehiculo
 *   descuenta del lote.
 * Lo que un socio le debe a otro por repuestos se arma en una fase siguiente
 * con estos datos (quien compro y en que vehiculo quedo).
 * - Los ARREGLOS (30/12/2026; el cambio de aceite va a la pieza "aceite", el carter) son los trabajos que no sacan repuestos del
 *   inventario: cambio de aceite, engrase, alineacion, arreglos en el taller.
 *   Llevan la pieza (si la hay), el km, el costo y quien lo pago. No entran
 *   en las cuentas entre socios.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia, ErrorCuadro, hoyColombia } from "./cuadro";
import { sqlFlota } from "./flota";
import { participacionesEn } from "./calculoUtilidades";
import type { Participacion } from "./calculoUtilidades";
import { saldosRepuestos } from "./cuentasRepuestos";
import type { CargoRepuesto, CargoSinDueno, SaldoSocios } from "./cuentasRepuestos";

/** Tipo de compra. */
export type TipoCompra = "LLANTA" | "REPUESTO";
/** Estado de una llanta. */
export type EstadoLlanta = "DISPONIBLE" | "MONTADA" | "BAJA";

/** Una compra (lote). */
export interface CompraInventario {
  id: number;
  fecha: string;
  tipo: TipoCompra;
  /** Llanta: la marca. Repuesto: que es ("Filtro de aceite"). */
  descripcion: string;
  /** Medida de la llanta o referencia del repuesto. */
  referencia: string | null;
  cantidad: number;
  costoUnitario: number;
  /** Quien compro: un socio (su id) o la empresa (null). */
  socioId: number | null;
  socio: string | null;
  proveedor: string | null;
  nota: string | null;
  /** Repuestos: cuantos quedan sin usar. Llantas: cuantas estan disponibles. */
  disponibles: number;
}

/** Una llanta. */
export interface Llanta {
  id: number;
  numero: string;
  compraId: number;
  marca: string;
  referencia: string | null;
  estado: EstadoLlanta;
  costo: number;
  socio: string | null;
  fechaCompra: string;
  vehiculoId: number | null;
  placa: string | null;
  /** Posicion en el vehiculo ("llanta-16"). */
  posicion: string | null;
  montadaDesde: string | null;
  kmMontada: number | null;
  /** Km de montajes anteriores (ya desmontada). */
  kmAnteriores: number;
  /** Km rodados en total (anteriores + el montaje actual segun el odometro del GPS); null si no hay como saber el actual. */
  kmRodados: number | null;
  nota: string | null;
}

/** Salida de un repuesto a un vehiculo. */
export interface SalidaRepuesto {
  id: number;
  compraId: number;
  descripcion: string;
  vehiculoId: number;
  placa: string;
  parte: string | null;
  cantidad: number;
  costo: number;
  fecha: string;
  km: number | null;
  nota: string | null;
}

/** Tipos de arreglo, con su nombre y la pieza que se le pone por defecto. */
export const TIPOS_ARREGLO = {
  ACEITE: { nombre: "Cambio de aceite", parte: "aceite" },
  FILTROS: { nombre: "Cambio de filtros", parte: "motor" },
  ENGRASE: { nombre: "Engrase", parte: null },
  ALINEACION: { nombre: "Alineacion y balanceo", parte: null },
  REVISION: { nombre: "Revision", parte: null },
  ARREGLO: { nombre: "Arreglo", parte: null },
  OTRO: { nombre: "Otro", parte: null },
} as const;
/** Un tipo de arreglo. */
export type TipoArreglo = keyof typeof TIPOS_ARREGLO;

/** Un arreglo o servicio (sin repuestos del inventario). */
export interface Arreglo {
  id: number;
  vehiculoId: number;
  placa: string;
  parte: string | null;
  tipo: TipoArreglo;
  descripcion: string;
  fecha: string;
  km: number | null;
  costo: number;
  socioId: number | null;
  /** Quien lo pago (null = la empresa). */
  socio: string | null;
  taller: string | null;
  nota: string | null;
}

/** Vehiculo de la flota propia para montar o usar repuestos. */
export interface VehiculoInventario {
  id: number;
  placa: string;
  configuracion: string | null;
  /** Odometro del GPS (km) y cuando se leyo. */
  odometro: number | null;
  odometroEn: string | null;
}

/** Numero visible de una llanta: 7 -> "LL-0007". */
export const numeroLlanta = (n: number) => `LL-${String(n).padStart(4, "0")}`;

/** Km rodados entre dos lecturas del odometro (null si falta una o la resta no tiene sentido). */
export function kmEntre(desde: number | null | undefined, hasta: number | null | undefined): number | null {
  if (desde === null || desde === undefined || hasta === null || hasta === undefined) return null;
  const d = Number(hasta) - Number(desde);
  return Number.isFinite(d) && d >= 0 ? Math.round(d) : null;
}

/** Texto recortado o null si viene vacio. */
const texto = (v: unknown, max: number): string | null => {
  const t = String(v ?? "").trim();
  return t ? t.slice(0, max) : null;
};
/** Fecha "AAAA-MM-DD" valida (por defecto hoy en Colombia). */
function fechaValida(v: unknown): string {
  const f = texto(v, 10) ?? hoyColombia();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || Number.isNaN(Date.parse(f))) throw new ErrorCuadro("La fecha no es valida.");
  if (f > hoyColombia()) throw new ErrorCuadro("La fecha no puede ser futura.");
  return f;
}
/** Km del odometro (vacio = null). */
function kmValido(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(String(v).replace(/[.\s]/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 9_999_999) throw new ErrorCuadro("El kilometraje no es valido.");
  return Math.round(n);
}

/**
 * Valida un arreglo. Sin descripcion toma el nombre del tipo (salvo
 * "Arreglo" y "Otro", que la piden); sin pieza, la del tipo (el cambio de
 * aceite va al motor). Exportado para las pruebas.
 */
export function validarArreglo(d: Record<string, unknown>) {
  const tipo = String(d.tipo ?? "").toUpperCase() as TipoArreglo;
  if (!(tipo in TIPOS_ARREGLO)) throw new ErrorCuadro("Elige que se le hizo.");
  const descripcion = texto(d.descripcion, 200) ?? (tipo === "ARREGLO" || tipo === "OTRO" ? null : TIPOS_ARREGLO[tipo].nombre);
  if (!descripcion) throw new ErrorCuadro("Escribe que arreglo se le hizo.");
  // Escrito a mano puede traer puntos de miles ("150.000"); un numero se toma tal cual.
  const costo =
    typeof d.costo === "number"
      ? d.costo
      : Number(
          String(d.costo ?? "")
            .replace(/[.\s]/g, "")
            .replace(",", ".") || 0,
        );
  if (!Number.isFinite(costo) || costo < 0) throw new ErrorCuadro("El costo no es valido.");
  const socio = d.socioId === null || d.socioId === undefined || d.socioId === "" ? null : Number(d.socioId);
  if (socio !== null && !(Number.isInteger(socio) && socio > 0)) throw new ErrorCuadro("Quien lo pago no es valido.");
  return {
    tipo,
    descripcion,
    parte: texto(d.parte, 40) ?? TIPOS_ARREGLO[tipo].parte,
    fecha: fechaValida(d.fecha),
    km: kmValido(d.km),
    costo: Math.round(costo),
    socioId: socio,
    taller: texto(d.taller, 120),
    nota: texto(d.nota, 300),
  };
}

/** Valida una compra. Exportado para las pruebas. */
export function validarCompra(d: Record<string, unknown>) {
  const tipo = String(d.tipo ?? "").toUpperCase();
  if (tipo !== "LLANTA" && tipo !== "REPUESTO") throw new ErrorCuadro("Elige si son llantas u otro repuesto.");
  const descripcion = texto(d.descripcion, 150);
  if (!descripcion) throw new ErrorCuadro(tipo === "LLANTA" ? "Escribe la marca de las llantas." : "Escribe que repuesto es.");
  const cantidad = Number(d.cantidad);
  if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > (tipo === "LLANTA" ? 200 : 10000)) throw new ErrorCuadro("La cantidad no es valida.");
  const costoUnitario = Number(d.costoUnitario ?? 0);
  if (!Number.isFinite(costoUnitario) || costoUnitario < 0) throw new ErrorCuadro("El costo por unidad no es valido.");
  const socioId = d.socioId === null || d.socioId === undefined || d.socioId === "" ? null : Number(d.socioId);
  if (socioId !== null && !Number.isInteger(socioId)) throw new ErrorCuadro("Elige quien compro.");
  return {
    tipo: tipo as TipoCompra,
    fecha: fechaValida(d.fecha),
    descripcion,
    referencia: texto(d.referencia, 80),
    cantidad,
    costoUnitario: Math.round(costoUnitario * 100) / 100,
    socioId,
    proveedor: texto(d.proveedor, 120),
    nota: texto(d.nota, 300),
  };
}

/** Posicion de llanta valida ("llanta-1" a "llanta-60"). */
export function posicionValida(v: unknown): string {
  const p = String(v ?? "").trim();
  if (!/^llanta-([1-9]|[1-5]\d|60)$/.test(p)) throw new ErrorCuadro("Elige la posicion de la llanta en el vehiculo.");
  return p;
}

/** Odometro actual de los vehiculos (por id). */
async function odometros(): Promise<Map<number, { km: number; en: string }>> {
  const [f] = await pool.query<RowDataPacket[]>(
    "SELECT vehiculoId, odometroKm, fechaEvento FROM gps_ultima WHERE vehiculoId IS NOT NULL AND odometroKm IS NOT NULL",
  );
  return new Map(f.map((r) => [Number(r.vehiculoId), { km: Number(r.odometroKm), en: new Date(r.fechaEvento).toISOString() }]));
}

/** Odometro del GPS de un vehiculo (null si no tiene GPS). */
async function odometroDe(c: PoolConnection, vehiculoId: number | null): Promise<number | null> {
  if (vehiculoId === null) return null;
  const [[g]] = await c.query<RowDataPacket[]>("SELECT odometroKm FROM gps_ultima WHERE vehiculoId = ? AND odometroKm IS NOT NULL LIMIT 1", [vehiculoId]);
  return g ? Math.round(Number(g.odometroKm)) : null;
}

/**
 * Km para un movimiento: el escrito o, si no hay, el odometro del GPS. El
 * escrito no puede pasar del odometro actual (un error de digitacion daria
 * km rodados imposibles); menos si, porque el movimiento puede ser de antes.
 */
async function kmDe(c: PoolConnection, vehiculoId: number | null, escrito: number | null): Promise<number | null> {
  const odo = await odometroDe(c, vehiculoId);
  if (escrito === null) return odo;
  if (odo !== null && escrito > odo + 500) throw new ErrorCuadro(`El km escrito pasa del odometro del GPS (${odo.toLocaleString("es-CO")} km): revisalo.`);
  return escrito;
}

/** Pasa una fila de llantas a Llanta. */
function aLlanta(r: RowDataPacket, odo: Map<number, { km: number }>): Llanta {
  const vehiculoId = r.vehiculoId === null ? null : Number(r.vehiculoId);
  const kmMontada = r.kmMontada === null ? null : Number(r.kmMontada);
  const anteriores = Number(r.kmAnteriores ?? 0);
  const actual = r.estado === "MONTADA" && vehiculoId !== null ? kmEntre(kmMontada, odo.get(vehiculoId)?.km) : 0;
  return {
    id: Number(r.id),
    numero: numeroLlanta(Number(r.numero)),
    compraId: Number(r.compraId),
    marca: String(r.marca),
    referencia: r.referencia ?? null,
    estado: r.estado as EstadoLlanta,
    costo: Number(r.costo),
    socio: r.socio ?? null,
    fechaCompra: dia(r.fechaCompra) ?? "",
    vehiculoId,
    placa: r.placa ?? null,
    posicion: r.posicion ?? null,
    montadaDesde: dia(r.montadaDesde),
    kmMontada,
    kmAnteriores: anteriores,
    kmRodados: actual === null ? null : anteriores + actual,
    nota: r.nota ?? null,
  };
}

const SQL_LLANTAS = `SELECT l.*, c.costoUnitario AS costo, c.fecha AS fechaCompra, s.nombre AS socio, ve.placa
  FROM llantas l JOIN inventario_compras c ON c.id = l.compraId
  LEFT JOIN socios s ON s.id = c.socioId LEFT JOIN vehiculos ve ON ve.id = l.vehiculoId`;

/** Lee una llanta con candado dentro de una transaccion. */
async function llantaParaCambiar(c: PoolConnection, id: number): Promise<RowDataPacket> {
  const [[l]] = await c.query<RowDataPacket[]>("SELECT * FROM llantas WHERE id = ? FOR UPDATE", [id]);
  if (!l) throw new ErrorCuadro("Esa llanta ya no existe.");
  return l;
}

/** Ejecuta fn en una transaccion. */
async function enTransaccion<T>(fn: (c: PoolConnection) => Promise<T>): Promise<T> {
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const r = await fn(c);
    await c.commit();
    return r;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

/** Desmonta una llanta montada: guarda el movimiento y suma sus km. */
async function desmontarEn(
  c: PoolConnection,
  l: RowDataPacket,
  fecha: string,
  km: number | null,
  destino: "DISPONIBLE" | "BAJA",
  nota: string | null,
  usuarioId: number | null,
) {
  const rodados = kmEntre(l.kmMontada === null ? null : Number(l.kmMontada), km) ?? 0;
  await c.query(
    "INSERT INTO llantas_movimientos (llantaId, tipo, fecha, vehiculoId, posicion, km, kmRodados, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [l.id, destino === "BAJA" ? "BAJA" : "DESMONTAR", fecha, l.vehiculoId, l.posicion, km, rodados, nota, usuarioId],
  );
  await c.query(
    "UPDATE llantas SET estado = ?, vehiculoId = NULL, posicion = NULL, montadaDesde = NULL, kmMontada = NULL, kmAnteriores = kmAnteriores + ?, bajaFecha = ? WHERE id = ?",
    [destino, rodados, destino === "BAJA" ? fecha : null, l.id],
  );
}

/** Lectura y escritura del inventario. */
export const inventario = {
  /** Vehiculos de la flota propia con su odometro. */
  async vehiculos(): Promise<VehiculoInventario[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT ve.id, ve.placa, ve.configuracion FROM vehiculos ve WHERE ${sqlFlota("ve")} <> 'TERCERO' ORDER BY ve.placa`,
    );
    const odo = await odometros();
    return f.map((r) => ({
      id: Number(r.id),
      placa: String(r.placa),
      configuracion: r.configuracion ?? null,
      odometro: odo.get(Number(r.id))?.km ?? null,
      odometroEn: odo.get(Number(r.id))?.en ?? null,
    }));
  },

  /** Socios activos (quien puede comprar). */
  async socios(): Promise<Array<{ id: number; nombre: string }>> {
    const [f] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM socios WHERE activo = 1 ORDER BY nombre");
    return f.map((r) => ({ id: Number(r.id), nombre: String(r.nombre) }));
  },

  /** Compras vigentes, las mas recientes primero, con lo que queda disponible. */
  async compras(): Promise<CompraInventario[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT c.*, s.nombre AS socio,
              CASE WHEN c.tipo = 'LLANTA'
                   THEN (SELECT COUNT(*) FROM llantas l WHERE l.compraId = c.id AND l.estado = 'DISPONIBLE')
                   ELSE c.cantidad - COALESCE((SELECT SUM(x.cantidad) FROM repuestos_salidas x WHERE x.compraId = c.id AND x.anulada = 0), 0) END AS disponibles
         FROM inventario_compras c LEFT JOIN socios s ON s.id = c.socioId
        WHERE c.anulada = 0 ORDER BY c.fecha DESC, c.id DESC`,
    );
    return f.map((r) => ({
      id: Number(r.id),
      fecha: dia(r.fecha) ?? "",
      tipo: r.tipo as TipoCompra,
      descripcion: String(r.descripcion),
      referencia: r.referencia ?? null,
      cantidad: Number(r.cantidad),
      costoUnitario: Number(r.costoUnitario),
      socioId: r.socioId === null ? null : Number(r.socioId),
      socio: r.socio ?? null,
      proveedor: r.proveedor ?? null,
      nota: r.nota ?? null,
      disponibles: Number(r.disponibles),
    }));
  },

  /** Todas las llantas (o las de un vehiculo montadas). */
  async llantas(vehiculoId?: number): Promise<Llanta[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `${SQL_LLANTAS} WHERE c.anulada = 0 ${vehiculoId ? "AND l.vehiculoId = ? AND l.estado = 'MONTADA'" : ""} ORDER BY l.numero`,
      vehiculoId ? [vehiculoId] : [],
    );
    const odo = await odometros();
    return f.map((r) => aLlanta(r, odo));
  },

  /** Salidas de repuestos (de un vehiculo, o las ultimas 300). */
  async salidas(vehiculoId?: number): Promise<SalidaRepuesto[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT x.*, c.descripcion, c.costoUnitario, ve.placa FROM repuestos_salidas x
         JOIN inventario_compras c ON c.id = x.compraId JOIN vehiculos ve ON ve.id = x.vehiculoId
        WHERE x.anulada = 0 ${vehiculoId ? "AND x.vehiculoId = ?" : ""} ORDER BY x.fecha DESC, x.id DESC LIMIT 300`,
      vehiculoId ? [vehiculoId] : [],
    );
    return f.map((r) => ({
      id: Number(r.id),
      compraId: Number(r.compraId),
      descripcion: String(r.descripcion),
      vehiculoId: Number(r.vehiculoId),
      placa: String(r.placa),
      parte: r.parte ?? null,
      cantidad: Number(r.cantidad),
      costo: Number(r.cantidad) * Number(r.costoUnitario),
      fecha: dia(r.fecha) ?? "",
      km: r.km === null ? null : Number(r.km),
      nota: r.nota ?? null,
    }));
  },

  /** Registra una compra. Si son llantas, crea cada una con su numero. Devuelve el id. */
  async registrarCompra(d: Record<string, unknown>, usuarioId: number | null): Promise<number> {
    const v = validarCompra(d);
    return enTransaccion(async (c) => {
      if (v.socioId !== null) {
        const [[s]] = await c.query<RowDataPacket[]>("SELECT id FROM socios WHERE id = ?", [v.socioId]);
        if (!s) throw new ErrorCuadro("Ese socio no existe.");
      }
      const [r] = await c.query<ResultSetHeader>(
        `INSERT INTO inventario_compras (fecha, tipo, descripcion, referencia, cantidad, costoUnitario, socioId, proveedor, nota, creadoPorId)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [v.fecha, v.tipo, v.descripcion, v.referencia, v.cantidad, v.costoUnitario, v.socioId, v.proveedor, v.nota, usuarioId],
      );
      if (v.tipo === "LLANTA") {
        // Numeracion seguida: el candado de la fila evita que dos compras tomen el mismo numero.
        const [[m]] = await c.query<RowDataPacket[]>("SELECT COALESCE(MAX(numero), 0) AS n FROM llantas FOR UPDATE");
        const desde = Number(m.n) + 1;
        const filas = Array.from({ length: v.cantidad }, (_, i) => [desde + i, r.insertId, v.descripcion, v.referencia, "DISPONIBLE"]);
        await c.query("INSERT INTO llantas (numero, compraId, marca, referencia, estado) VALUES ?", [filas]);
      }
      return r.insertId;
    });
  },

  /**
   * Corrige una compra: fecha, que es, referencia, costo, quien compro,
   * proveedor, nota y cantidad. El tipo no cambia. Si son llantas, la marca y
   * la medida se corrigen tambien en cada llanta; subir la cantidad agrega
   * llantas nuevas y bajarla quita las ultimas que nunca se han montado. En
   * repuestos la cantidad no puede quedar por debajo de lo ya usado. Las
   * cuentas entre socios se recalculan solas con el costo y el comprador nuevos.
   */
  async editarCompra(id: number, d: Record<string, unknown>): Promise<void> {
    await enTransaccion(async (c) => {
      const [[k]] = await c.query<RowDataPacket[]>("SELECT * FROM inventario_compras WHERE id = ? AND anulada = 0 FOR UPDATE", [id]);
      if (!k) throw new ErrorCuadro("Esa compra ya no existe.");
      const v = validarCompra({ ...d, tipo: k.tipo });
      if (v.socioId !== null) {
        const [[s]] = await c.query<RowDataPacket[]>("SELECT id FROM socios WHERE id = ?", [v.socioId]);
        if (!s) throw new ErrorCuadro("Ese socio no existe.");
      }
      const antes = Number(k.cantidad);
      if (v.tipo === "LLANTA") {
        if (v.cantidad > antes) {
          const [[m]] = await c.query<RowDataPacket[]>("SELECT COALESCE(MAX(numero), 0) AS n FROM llantas FOR UPDATE");
          const desde = Number(m.n) + 1;
          const filas = Array.from({ length: v.cantidad - antes }, (_, i) => [desde + i, id, v.descripcion, v.referencia, "DISPONIBLE"]);
          await c.query("INSERT INTO llantas (numero, compraId, marca, referencia, estado) VALUES ?", [filas]);
        } else if (v.cantidad < antes) {
          const quitar = antes - v.cantidad;
          const [libres] = await c.query<RowDataPacket[]>(
            `SELECT l.id FROM llantas l WHERE l.compraId = ? AND l.estado = 'DISPONIBLE'
                AND NOT EXISTS (SELECT 1 FROM llantas_movimientos m WHERE m.llantaId = l.id) ORDER BY l.numero DESC LIMIT ?`,
            [id, quitar],
          );
          if (libres.length < quitar)
            throw new ErrorCuadro(`Solo se pueden quitar ${libres.length} llantas de esta compra: las demas ya se montaron o se dieron de baja.`);
          await c.query("DELETE FROM llantas WHERE id IN (?)", [libres.map((l) => l.id)]);
        }
        await c.query("UPDATE llantas SET marca = ?, referencia = ? WHERE compraId = ?", [v.descripcion, v.referencia, id]);
      } else {
        const [[u]] = await c.query<RowDataPacket[]>("SELECT COALESCE(SUM(cantidad), 0) AS n FROM repuestos_salidas WHERE compraId = ? AND anulada = 0", [id]);
        if (v.cantidad < Number(u.n)) throw new ErrorCuadro(`De esta compra ya se usaron ${Number(u.n)}: la cantidad no puede ser menor.`);
      }
      await c.query(
        "UPDATE inventario_compras SET fecha = ?, descripcion = ?, referencia = ?, cantidad = ?, costoUnitario = ?, socioId = ?, proveedor = ?, nota = ? WHERE id = ?",
        [v.fecha, v.descripcion, v.referencia, v.cantidad, v.costoUnitario, v.socioId, v.proveedor, v.nota, id],
      );
    });
  },

  /** Anula una compra que aun no se ha usado (ninguna llanta montada ni repuesto sacado). */
  async anularCompra(id: number): Promise<void> {
    await enTransaccion(async (c) => {
      const [[k]] = await c.query<RowDataPacket[]>("SELECT * FROM inventario_compras WHERE id = ? AND anulada = 0 FOR UPDATE", [id]);
      if (!k) throw new ErrorCuadro("Esa compra ya no existe.");
      const [[u]] = await c.query<RowDataPacket[]>(
        `SELECT (SELECT COUNT(*) FROM llantas_movimientos m JOIN llantas l ON l.id = m.llantaId WHERE l.compraId = ?)
              + (SELECT COUNT(*) FROM repuestos_salidas x WHERE x.compraId = ? AND x.anulada = 0) AS n`,
        [id, id],
      );
      if (Number(u.n) > 0) throw new ErrorCuadro("Esa compra ya tiene llantas montadas o repuestos usados: no se puede anular.");
      await c.query("DELETE FROM llantas WHERE compraId = ?", [id]);
      await c.query("UPDATE inventario_compras SET anulada = 1 WHERE id = ?", [id]);
    });
  },

  /**
   * Monta una llanta en una posicion de un vehiculo. Si la llanta ya estaba
   * montada en otra posicion (rotacion), primero la desmonta. Si la posicion
   * esta ocupada, la llanta que estaba se desmonta y queda `reemplazada`
   * (DISPONIBLE o BAJA); sin eso, error.
   */
  async montar(id: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const vehiculoId = Number(d.vehiculoId);
    const posicion = posicionValida(d.posicion);
    const fecha = fechaValida(d.fecha);
    const kmEscrito = kmValido(d.km);
    const nota = texto(d.nota, 300);
    const reemplazada = d.reemplazada === "BAJA" ? "BAJA" : d.reemplazada === "DISPONIBLE" ? "DISPONIBLE" : null;
    await enTransaccion(async (c) => {
      const [[ve]] = await c.query<RowDataPacket[]>(`SELECT ve.id FROM vehiculos ve WHERE ve.id = ? AND ${sqlFlota("ve")} <> 'TERCERO'`, [vehiculoId]);
      if (!ve) throw new ErrorCuadro("Elige un vehiculo de la flota propia.");
      const km = await kmDe(c, vehiculoId, kmEscrito);
      const l = await llantaParaCambiar(c, id);
      if (l.estado === "BAJA") throw new ErrorCuadro("Esa llanta esta dada de baja.");
      if (l.estado === "MONTADA" && Number(l.vehiculoId) === vehiculoId && l.posicion === posicion) throw new ErrorCuadro("La llanta ya esta en esa posicion.");
      const [[ocupa]] = await c.query<RowDataPacket[]>("SELECT * FROM llantas WHERE vehiculoId = ? AND posicion = ? AND id <> ? FOR UPDATE", [
        vehiculoId,
        posicion,
        id,
      ]);
      if (ocupa) {
        if (!reemplazada) throw new ErrorCuadro(`Esa posicion tiene la llanta ${numeroLlanta(Number(ocupa.numero))}: di si queda disponible o de baja.`);
        await desmontarEn(c, ocupa, fecha, km, reemplazada, `Reemplazada por ${numeroLlanta(Number(l.numero))}`, usuarioId);
      }
      if (l.estado === "MONTADA") {
        // Rotacion: en el mismo vehiculo se desmonta con el mismo km; si viene de otro, con el odometro de ese.
        const mismo = Number(l.vehiculoId) === vehiculoId;
        await desmontarEn(
          c,
          l,
          fecha,
          mismo ? km : await odometroDe(c, Number(l.vehiculoId)),
          "DISPONIBLE",
          mismo ? "Se movio de posicion" : "Paso a otro vehiculo",
          usuarioId,
        );
      }
      await c.query("UPDATE llantas SET estado = 'MONTADA', vehiculoId = ?, posicion = ?, montadaDesde = ?, kmMontada = ? WHERE id = ?", [
        vehiculoId,
        posicion,
        fecha,
        km,
        id,
      ]);
      await c.query(
        "INSERT INTO llantas_movimientos (llantaId, tipo, fecha, vehiculoId, posicion, km, nota, creadoPorId) VALUES (?, 'MONTAR', ?, ?, ?, ?, ?, ?)",
        [id, fecha, vehiculoId, posicion, km, nota, usuarioId],
      );
    });
  },

  /** Desmonta una llanta: queda DISPONIBLE o de BAJA. */
  async desmontar(id: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const fecha = fechaValida(d.fecha);
    const kmEscrito = kmValido(d.km);
    const destino = d.destino === "BAJA" ? "BAJA" : "DISPONIBLE";
    await enTransaccion(async (c) => {
      const l = await llantaParaCambiar(c, id);
      if (l.estado !== "MONTADA") throw new ErrorCuadro("Esa llanta no esta montada.");
      const km = await kmDe(c, Number(l.vehiculoId), kmEscrito);
      await desmontarEn(c, l, fecha, km, destino, texto(d.nota, 300), usuarioId);
    });
  },

  /** Da de baja una llanta disponible (desgaste, pinchazo sin arreglo...). */
  async darDeBaja(id: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const fecha = fechaValida(d.fecha);
    await enTransaccion(async (c) => {
      const l = await llantaParaCambiar(c, id);
      if (l.estado === "MONTADA") throw new ErrorCuadro("Primero desmonta la llanta.");
      if (l.estado === "BAJA") throw new ErrorCuadro("Esa llanta ya esta de baja.");
      await c.query("UPDATE llantas SET estado = 'BAJA', bajaFecha = ? WHERE id = ?", [fecha, id]);
      await c.query("INSERT INTO llantas_movimientos (llantaId, tipo, fecha, nota, creadoPorId) VALUES (?, 'BAJA', ?, ?, ?)", [
        id,
        fecha,
        texto(d.nota, 300),
        usuarioId,
      ]);
    });
  },

  /** Historial de movimientos de una llanta (lo mas reciente primero). */
  async movimientos(id: number) {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT m.*, ve.placa FROM llantas_movimientos m LEFT JOIN vehiculos ve ON ve.id = m.vehiculoId WHERE m.llantaId = ? ORDER BY m.fecha DESC, m.id DESC`,
      [id],
    );
    return f.map((r) => ({
      tipo: String(r.tipo),
      fecha: dia(r.fecha) ?? "",
      placa: r.placa ?? null,
      posicion: r.posicion ?? null,
      km: r.km === null ? null : Number(r.km),
      kmRodados: r.kmRodados === null ? null : Number(r.kmRodados),
      nota: r.nota ?? null,
    }));
  },

  /** Saca repuestos de un lote para un vehiculo. */
  async usarRepuesto(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const compraId = Number(d.compraId);
    const vehiculoId = Number(d.vehiculoId);
    const cantidad = Number(d.cantidad ?? 1);
    if (!Number.isInteger(cantidad) || cantidad < 1) throw new ErrorCuadro("La cantidad no es valida.");
    const fecha = fechaValida(d.fecha);
    const kmEscrito = kmValido(d.km);
    const parte = texto(d.parte, 40);
    await enTransaccion(async (c) => {
      const [[k]] = await c.query<RowDataPacket[]>("SELECT * FROM inventario_compras WHERE id = ? AND anulada = 0 AND tipo = 'REPUESTO' FOR UPDATE", [
        compraId,
      ]);
      if (!k) throw new ErrorCuadro("Elige el repuesto.");
      const [[ve]] = await c.query<RowDataPacket[]>(`SELECT ve.id FROM vehiculos ve WHERE ve.id = ? AND ${sqlFlota("ve")} <> 'TERCERO'`, [vehiculoId]);
      if (!ve) throw new ErrorCuadro("Elige un vehiculo de la flota propia.");
      const [[u]] = await c.query<RowDataPacket[]>("SELECT COALESCE(SUM(cantidad), 0) AS n FROM repuestos_salidas WHERE compraId = ? AND anulada = 0", [
        compraId,
      ]);
      const quedan = Number(k.cantidad) - Number(u.n);
      if (cantidad > quedan) throw new ErrorCuadro(`De ese repuesto solo quedan ${quedan}.`);
      const km = await kmDe(c, vehiculoId, kmEscrito);
      await c.query("INSERT INTO repuestos_salidas (compraId, vehiculoId, parte, cantidad, fecha, km, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        compraId,
        vehiculoId,
        parte,
        cantidad,
        fecha,
        km,
        texto(d.nota, 300),
        usuarioId,
      ]);
    });
  },

  /** Arreglos vigentes (de un vehiculo, o los ultimos 300), los mas recientes primero. */
  async arreglos(vehiculoId?: number): Promise<Arreglo[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT m.*, ve.placa, s.nombre AS socio FROM mantenimientos m
         JOIN vehiculos ve ON ve.id = m.vehiculoId LEFT JOIN socios s ON s.id = m.socioId
        WHERE m.anulado = 0 ${vehiculoId ? "AND m.vehiculoId = ?" : ""} ORDER BY m.fecha DESC, m.id DESC LIMIT 300`,
      vehiculoId ? [vehiculoId] : [],
    );
    return f.map((r) => ({
      id: Number(r.id),
      vehiculoId: Number(r.vehiculoId),
      placa: String(r.placa),
      parte: r.parte ?? null,
      tipo: String(r.tipo) as TipoArreglo,
      descripcion: String(r.descripcion),
      fecha: dia(r.fecha) ?? "",
      km: r.km === null ? null : Number(r.km),
      costo: Number(r.costo),
      socioId: r.socioId === null ? null : Number(r.socioId),
      socio: r.socio ?? null,
      taller: r.taller ?? null,
      nota: r.nota ?? null,
    }));
  },

  /** Registra un arreglo en un vehiculo de la flota propia (sin km, el del GPS). */
  async registrarArreglo(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const vehiculoId = Number(d.vehiculoId);
    const a = validarArreglo(d);
    await enTransaccion(async (c) => {
      const [[ve]] = await c.query<RowDataPacket[]>(`SELECT ve.id FROM vehiculos ve WHERE ve.id = ? AND ${sqlFlota("ve")} <> 'TERCERO'`, [vehiculoId]);
      if (!ve) throw new ErrorCuadro("Elige un vehiculo de la flota propia.");
      if (a.socioId !== null) {
        const [[s]] = await c.query<RowDataPacket[]>("SELECT id FROM socios WHERE id = ?", [a.socioId]);
        if (!s) throw new ErrorCuadro("Quien lo pago no es valido.");
      }
      const km = await kmDe(c, vehiculoId, a.km);
      await c.query(
        "INSERT INTO mantenimientos (vehiculoId, parte, tipo, descripcion, fecha, km, costo, socioId, taller, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [vehiculoId, a.parte, a.tipo, a.descripcion, a.fecha, km, a.costo, a.socioId, a.taller, a.nota, usuarioId],
      );
    });
  },

  /** Anula un arreglo mal registrado. */
  async anularArreglo(id: number): Promise<void> {
    const [r] = await pool.query<ResultSetHeader>("UPDATE mantenimientos SET anulado = 1 WHERE id = ? AND anulado = 0", [id]);
    if (!r.affectedRows) throw new ErrorCuadro("Ese arreglo ya no existe.");
  },

  /** Anula una salida de repuesto (vuelve al lote). */
  async anularSalida(id: number): Promise<void> {
    const [r] = await pool.query<ResultSetHeader>("UPDATE repuestos_salidas SET anulada = 1 WHERE id = ? AND anulada = 0", [id]);
    if (!r.affectedRows) throw new ErrorCuadro("Esa salida ya no existe.");
  },
};

/** Un pago registrado entre socios por repuestos. */
export interface PagoSocios {
  id: number;
  fecha: string;
  deudorId: number;
  deudor: string;
  acreedorId: number | null;
  acreedor: string;
  monto: number;
  nota: string | null;
}

/** Saldo con los nombres para mostrar. */
export interface SaldoConNombres extends SaldoSocios {
  deudor: string;
  acreedor: string;
}

/** Nombre de la empresa como acreedora. */
const EMPRESA = "La empresa";

/** Cuentas entre socios por repuestos: saldos, pagos y lo usado sin dueno. */
export const cuentasRepuestos = {
  /** Los cargos (llantas en su primer montaje y repuestos usados) con los duenos del vehiculo en esa fecha. */
  async cargos(): Promise<CargoRepuesto[]> {
    const [llantas] = await pool.query<RowDataPacket[]>(
      `SELECT l.numero, c.costoUnitario AS costo, c.socioId, m.fecha, m.vehiculoId, ve.placa
         FROM llantas l JOIN inventario_compras c ON c.id = l.compraId AND c.anulada = 0
         JOIN llantas_movimientos m ON m.id = (SELECT MIN(x.id) FROM llantas_movimientos x WHERE x.llantaId = l.id AND x.tipo = 'MONTAR')
         JOIN vehiculos ve ON ve.id = m.vehiculoId`,
    );
    const [salidas] = await pool.query<RowDataPacket[]>(
      `SELECT c.descripcion, x.cantidad, c.costoUnitario, c.socioId, x.fecha, x.vehiculoId, ve.placa
         FROM repuestos_salidas x JOIN inventario_compras c ON c.id = x.compraId AND c.anulada = 0
         JOIN vehiculos ve ON ve.id = x.vehiculoId WHERE x.anulada = 0`,
    );
    const [partes] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, socioId, porcentaje, desde, hasta FROM participaciones");
    const todas: Participacion[] = partes.map((p) => ({
      vehiculoId: Number(p.vehiculoId),
      socioId: Number(p.socioId),
      porcentaje: Number(p.porcentaje),
      desde: dia(p.desde)!,
      hasta: dia(p.hasta),
    }));
    const duenos = (vehiculoId: number, fecha: string) =>
      participacionesEn(todas, vehiculoId, fecha).map((p) => ({ socioId: p.socioId, porcentaje: p.porcentaje }));
    const socio = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return [
      ...llantas.map((r) => {
        const fecha = dia(r.fecha) ?? "";
        return {
          que: `Llanta ${numeroLlanta(Number(r.numero))}`,
          fecha,
          placa: String(r.placa),
          costo: Number(r.costo),
          compradorId: socio(r.socioId),
          duenos: duenos(Number(r.vehiculoId), fecha),
        };
      }),
      ...salidas.map((r) => {
        const fecha = dia(r.fecha) ?? "";
        const n = Number(r.cantidad);
        return {
          que: n > 1 ? `${n} ${r.descripcion}` : String(r.descripcion),
          fecha,
          placa: String(r.placa),
          costo: n * Number(r.costoUnitario),
          compradorId: socio(r.socioId),
          duenos: duenos(Number(r.vehiculoId), fecha),
        };
      }),
    ];
  },

  /** Pagos vigentes, los mas recientes primero. */
  async pagos(): Promise<PagoSocios[]> {
    const [f] = await pool.query<RowDataPacket[]>(
      `SELECT p.*, d.nombre AS deudor, a.nombre AS acreedor FROM repuestos_pagos_socios p
         JOIN socios d ON d.id = p.deudorId LEFT JOIN socios a ON a.id = p.acreedorId
        WHERE p.anulado = 0 ORDER BY p.fecha DESC, p.id DESC`,
    );
    return f.map((r) => ({
      id: Number(r.id),
      fecha: dia(r.fecha) ?? "",
      deudorId: Number(r.deudorId),
      deudor: String(r.deudor),
      acreedorId: r.acreedorId === null ? null : Number(r.acreedorId),
      acreedor: r.acreedor ?? EMPRESA,
      monto: Number(r.monto),
      nota: r.nota ?? null,
    }));
  },

  /** Saldos entre socios (con nombres), pagos y lo usado en vehiculos sin participacion registrada. */
  async resumen(): Promise<{ saldos: SaldoConNombres[]; pagos: PagoSocios[]; sinDueno: CargoSinDueno[] }> {
    const [cargos, pagos] = await Promise.all([this.cargos(), this.pagos()]);
    const [s] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM socios");
    const nombres = new Map(s.map((r) => [Number(r.id), String(r.nombre)]));
    const nombre = (id: number | null) => (id === null ? EMPRESA : (nombres.get(id) ?? `Socio ${id}`));
    const { saldos, sinDueno } = saldosRepuestos(cargos, pagos);
    return { saldos: saldos.map((x) => ({ ...x, deudor: nombre(x.deudorId), acreedor: nombre(x.acreedorId) })), pagos, sinDueno };
  },

  /** Registra un pago de un socio a otro (o a la empresa). */
  async registrarPago(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const deudorId = Number(d.deudorId);
    const acreedorId = d.acreedorId === null || d.acreedorId === undefined || d.acreedorId === "" ? null : Number(d.acreedorId);
    const monto = Number(d.monto);
    if (!Number.isInteger(deudorId) || deudorId <= 0) throw new ErrorCuadro("Elige quien pago.");
    if (acreedorId !== null && !Number.isInteger(acreedorId)) throw new ErrorCuadro("Elige a quien le pago.");
    if (acreedorId === deudorId) throw new ErrorCuadro("Quien paga y quien recibe no pueden ser el mismo socio.");
    if (!Number.isFinite(monto) || monto <= 0) throw new ErrorCuadro("El monto no es valido.");
    const ids = [deudorId, ...(acreedorId === null ? [] : [acreedorId])];
    const [s] = await pool.query<RowDataPacket[]>("SELECT id FROM socios WHERE id IN (?)", [ids]);
    if (s.length !== ids.length) throw new ErrorCuadro("Ese socio no existe.");
    await pool.query("INSERT INTO repuestos_pagos_socios (fecha, deudorId, acreedorId, monto, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?)", [
      fechaValida(d.fecha),
      deudorId,
      acreedorId,
      Math.round(monto),
      texto(d.nota, 300),
      usuarioId,
    ]);
  },

  /** Anula un pago. */
  async anularPago(id: number): Promise<void> {
    const [r] = await pool.query<ResultSetHeader>("UPDATE repuestos_pagos_socios SET anulado = 1 WHERE id = ? AND anulado = 0", [id]);
    if (!r.affectedRows) throw new ErrorCuadro("Ese pago ya no existe.");
  },
};
