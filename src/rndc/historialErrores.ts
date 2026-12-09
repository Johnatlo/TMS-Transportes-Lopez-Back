/**
 * Historial de los errores del RNDC al despachar (tabla rndc_errores).
 *
 * El viaje solo guarda el ultimo error, y lo borra cuando el reintento pasa:
 * sin este historial no se sabe cuantas veces salio cada error ni con quien.
 * Cada rechazo (o falla de conexion) de una remesa o del manifiesto deja una
 * fila con la hora, el codigo, el mensaje, la placa, el conductor, el usuario
 * y la ultima vez que ese conductor se registro en el RNDC desde SOFI. Cuando
 * el viaje por fin queda confirmado, sus errores se marcan resueltos con esa
 * hora (para ver cuanto tardo en pasar).
 *
 * Caso que lo motivo: el MAN246 ("la categoria de la licencia del conductor
 * esta incorrecta") sale con los datos bien y pasa despues de abrir el
 * conductor en el portal del RNDC y darle guardar sin cambiar nada.
 *
 * Guardar el historial nunca detiene un despacho: si falla, solo se anota en
 * la consola del servidor.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db";
import { variablesBitacora } from "../contexto";
import { extraerCodigoError } from "./client";

/** Que documento rechazo el RNDC. */
export type DocumentoRndc = "REMESA" | "MANIFIESTO";

/** Un error del historial, como lo ve la pantalla. */
export interface ErrorRndc {
  id: number;
  en: string;
  viajeId: number;
  documento: DocumentoRndc;
  /** Consecutivo de la remesa o del manifiesto. */
  numero: string | null;
  codigo: string | null;
  mensaje: string | null;
  placa: string | null;
  conductorId: number | null;
  conductor: string | null;
  /** Ultimo registro del conductor en el RNDC desde SOFI antes del error (null: nunca desde SOFI). */
  conductorRndcEn: string | null;
  usuario: string | null;
  /** Cuando el viaje quedo confirmado despues del error (null: aun no). */
  resueltoEn: string | null;
  /** Estado actual del viaje. */
  estadoViaje: string | null;
}

/** Lo que se sabe del intento que fallo. */
export interface IntentoFallido {
  viajeId: number;
  documento: DocumentoRndc;
  numero: string | null;
  /** Mensaje del RNDC (o de la conexion). */
  mensaje: string | null;
  /** Codigo ya extraido por el cliente del RNDC, si lo hay. */
  codigo?: string | null;
  placa: string | null;
  conductorId: number | null;
  conductor: string | null;
}

/** Arma la fila a guardar: el codigo sale del mensaje si no vino, y el mensaje se recorta. */
export function filaError(i: IntentoFallido): Omit<IntentoFallido, "codigo"> & { codigo: string | null } {
  const mensaje = i.mensaje ? i.mensaje.trim().slice(0, 4000) : null;
  return { ...i, mensaje, codigo: i.codigo || (mensaje ? extraerCodigoError(mensaje) : null) };
}

/** Guarda un error del RNDC. Nunca lanza: el despacho sigue igual si esto falla. */
export async function registrarErrorRndc(i: IntentoFallido): Promise<void> {
  try {
    const f = filaError(i);
    let conductorRndcEn: Date | null = null;
    if (f.conductorId) {
      const [[c]] = await pool.query<RowDataPacket[]>("SELECT rndcEn FROM conductores WHERE id = ?", [f.conductorId]);
      conductorRndcEn = c?.rndcEn ?? null;
    }
    const [usuarioId] = variablesBitacora();
    await pool.query(
      `INSERT INTO rndc_errores (en, viajeId, documento, numero, codigo, mensaje, placa, conductorId, conductor, conductorRndcEn, usuarioId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [new Date(), f.viajeId, f.documento, f.numero, f.codigo, f.mensaje, f.placa, f.conductorId, f.conductor, conductorRndcEn, usuarioId],
    );
  } catch (exc) {
    console.error("No se pudo guardar el error del RNDC en el historial:", exc);
  }
}

/** El viaje quedo confirmado: sus errores pendientes se marcan resueltos ahora. Nunca lanza. */
export async function marcarErroresResueltos(viajeId: number): Promise<void> {
  try {
    await pool.query("UPDATE rndc_errores SET resueltoEn = ? WHERE viajeId = ? AND resueltoEn IS NULL", [new Date(), viajeId]);
  } catch (exc) {
    console.error("No se pudieron marcar resueltos los errores del RNDC:", exc);
  }
}

/** Fecha de MySQL (UTC) a ISO, o null. */
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

/** Los errores del historial, del mas reciente al mas viejo (hasta `limite`). */
export async function listarErroresRndc(limite = 3000): Promise<ErrorRndc[]> {
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT e.*, u.nombre AS usuario, v.estado AS estadoViaje
       FROM rndc_errores e
       LEFT JOIN usuarios u ON u.id = e.usuarioId
       LEFT JOIN viajes v ON v.id = e.viajeId
      ORDER BY e.en DESC, e.id DESC
      LIMIT ?`,
    [limite],
  );
  return filas.map((f) => ({
    id: Number(f.id),
    en: iso(f.en)!,
    viajeId: Number(f.viajeId),
    documento: f.documento as DocumentoRndc,
    numero: f.numero ?? null,
    codigo: f.codigo ?? null,
    mensaje: f.mensaje ?? null,
    placa: f.placa ?? null,
    conductorId: f.conductorId === null ? null : Number(f.conductorId),
    conductor: f.conductor ?? null,
    conductorRndcEn: iso(f.conductorRndcEn),
    usuario: f.usuario ?? null,
    resueltoEn: iso(f.resueltoEn),
    estadoViaje: f.estadoViaje ?? null,
  }));
}
