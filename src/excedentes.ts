/**
 * Acuerdos de excedente con un cliente (Aburra Limpio y los que vengan).
 *
 * El SICETAC suele quedar por encima de lo que el cliente paga por el viaje:
 * se factura el SICETAC (es lo que dice el manifiesto) pero el viaje vale lo
 * ACORDADO. La diferencia (excedente) queda en la empresa y se le debe al
 * cliente; cuando alcanza para un viaje, el cliente planilla uno aparte que no
 * se factura (viaje de CRUCE, sin manifiesto de la empresa) y con ese
 * excedente se le paga al vehiculo. Asi quedan a paz y salvo.
 *
 * - Cuadro pagos, facturacion y Cartera usan el valor de la FACTURA (lo que se
 *   cobra). Liquidacion de viajes, Rentabilidad, Utilidades, Reparto, Cuenta
 *   del vehiculo y cuentas de conductores usan el valor ACORDADO (lo que vale
 *   el viaje): ver valorAcordadoDe y FilaCuadro.valorAcordado.
 * - El valor acordado sale de la tarifa del viaje (fletes_acordados, con
 *   vigencia: TON por tonelada del peso de la remision, FIJO por viaje), solo
 *   para los viajes del cliente desde que rige su acuerdo; o se escribe a mano
 *   en el viaje (valorAcordadoManual).
 * - Un viaje de cruce no se factura (queda quitado del envio a facturacion y
 *   fuera de Cartera) y resta del excedente su valor acordado.
 * - El control (como el Excel "Control fletes Aburra"): por cliente, cada
 *   viaje con su factura, lo acordado, la diferencia y el saldo que se le debe.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { cuadro, dia, ErrorCuadro } from "./cuadro";
import type { FilaCuadro } from "./cuadro";
import { exigirVigenciaLibre } from "./proteccion";
import type { TipoAcordado } from "./valorAcordado";

/** Un valor acordado de una tarifa, desde una fecha. */
export interface ValorAcordado {
  id: number;
  valor: number;
  tipo: TipoAcordado;
  desde: string;
}

/** Una tarifa del cliente con sus valores acordados (el mas reciente primero). */
export interface TarifaAcordada {
  tarifaFleteId: number;
  nombre: string;
  /** Lo que se factura (la tarifa de la matriz) y como. */
  valorFactura: number | null;
  tipoFactura: string;
  valores: ValorAcordado[];
}

/** Un viaje en el control del excedente. */
export interface ViajeExcedente {
  id: number;
  fecha: string;
  placa: string;
  empresa: string;
  manifiesto: string | null;
  remision: string | null;
  pesoKg: number | null;
  facturaNumero: string | null;
  facturaFecha: string | null;
  /** Lo facturado (0 en los de cruce). */
  valorFactura: number;
  valorAcordado: number;
  /** Factura - acordado; en un cruce, menos lo acordado (se devuelve). */
  diferencia: number;
  /** Lo que se le debe al cliente despues de este viaje. */
  saldo: number;
  cruce: boolean;
}

/** El acuerdo de un cliente con su control. */
export interface ControlExcedente {
  id: number;
  cliente: string;
  desde: string;
  saldoInicial: number;
  nota: string | null;
  tarifas: TarifaAcordada[];
  viajes: ViajeExcedente[];
  /** Lo que se le debe hoy al cliente. */
  saldo: number;
  /** Lo que vale un viaje (el acordado del ultimo que no fue de cruce), para saber si ya alcanza para un cruce. */
  valorViaje: number | null;
  alcanzaCruce: boolean;
}

/** Nombre para comparar clientes (sin espacios de mas ni mayusculas). */
const llave = (s: string | null | undefined) =>
  String(s ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

/**
 * Arma el control de un acuerdo con los viajes del cuadro (exportado para las
 * pruebas): los del cliente desde que rige, no anulados y con valor acordado,
 * en orden, con la diferencia y el saldo que se le debe.
 *
 * clienteDe: el cliente de un viaje (la razon social de su tarifa o, sin
 * tarifa, la empresa del cuadro).
 */
export function armarControl(
  acuerdo: { id: number; cliente: string; desde: string; saldoInicial: number; nota: string | null },
  tarifas: TarifaAcordada[],
  filas: Array<
    Pick<
      FilaCuadro,
      | "id"
      | "fecha"
      | "placa"
      | "empresa"
      | "manifiesto"
      | "remision"
      | "pesoKg"
      | "facturaNumero"
      | "facturaFecha"
      | "valorFlete"
      | "valorAcordado"
      | "cruceExcedente"
      | "anulado"
    >
  >,
  clienteDe: (f: { id: number; empresa: string }) => string,
): ControlExcedente {
  const cliente = llave(acuerdo.cliente);
  const suyos = filas
    .filter((f) => !f.anulado && f.fecha >= acuerdo.desde && f.valorAcordado !== null && llave(clienteDe(f)) === cliente)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id);
  let saldo = acuerdo.saldoInicial;
  const viajes = suyos.map((f): ViajeExcedente => {
    const acordado = f.valorAcordado!;
    const factura = f.cruceExcedente ? 0 : (f.valorFlete ?? 0);
    const diferencia = factura - acordado;
    saldo = Math.round((saldo + diferencia) * 100) / 100;
    return {
      id: f.id,
      fecha: f.fecha,
      placa: f.placa,
      empresa: f.empresa,
      manifiesto: f.manifiesto,
      remision: f.remision,
      pesoKg: f.pesoKg,
      facturaNumero: f.cruceExcedente ? null : f.facturaNumero,
      facturaFecha: f.cruceExcedente ? null : f.facturaFecha,
      valorFactura: factura,
      valorAcordado: acordado,
      diferencia,
      saldo,
      cruce: f.cruceExcedente,
    };
  });
  const valorViaje = [...viajes].reverse().find((v) => !v.cruce)?.valorAcordado ?? null;
  return {
    ...acuerdo,
    tarifas,
    viajes,
    saldo,
    valorViaje,
    alcanzaCruce: valorViaje !== null && saldo >= valorViaje,
  };
}

/** Valor en pesos (> 0) o error. */
function pesos(v: unknown, que: string): number {
  const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  if (!Number.isFinite(n) || n <= 0) throw new ErrorCuadro(`Escribe ${que} (mayor que cero).`);
  return Math.round(n * 100) / 100;
}

/** Fecha AAAA-MM-DD o error. */
function fecha(v: unknown, que: string): string {
  const f = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || f < "2000") throw new ErrorCuadro(`Escribe ${que}.`);
  return f;
}

/** Repositorio de los acuerdos de excedente. */
export const excedentes = {
  /**
   * Los acuerdos con su control, y las tarifas de la matriz (con su cliente)
   * para armar uno nuevo o agregarle valores acordados.
   */
  async listar(): Promise<{ acuerdos: ControlExcedente[]; tarifas: Array<{ id: number; nombre: string; razonSocial: string | null }> }> {
    const [acuerdos] = await pool.query<RowDataPacket[]>("SELECT id, cliente, desde, saldoInicial, nota FROM acuerdos_excedente ORDER BY cliente");
    const [tarifas] = await pool.query<RowDataPacket[]>("SELECT id, nombre, razonSocial, valor, tipo, retirada FROM tarifas_flete ORDER BY nombre");
    const [valores] = await pool.query<RowDataPacket[]>("SELECT id, tarifaFleteId, valor, tipo, desde FROM fletes_acordados ORDER BY desde DESC");
    const razon = new Map(tarifas.map((t) => [t.id as number, (t.razonSocial as string | null) ?? null]));
    const filas = acuerdos.length ? await cuadro.listar({ esperarMantenimiento: false }) : [];
    const tarifaDe = new Map(filas.map((f) => [f.id, f.tarifaFleteId]));
    const clienteDe = (f: { id: number; empresa: string }) => {
      const t = tarifaDe.get(f.id);
      return (t ? razon.get(t) : null) ?? f.empresa;
    };
    return {
      acuerdos: acuerdos.map((a) => {
        const cliente = String(a.cliente);
        const suyas: TarifaAcordada[] = tarifas
          .filter((t) => llave(t.razonSocial) === llave(cliente) && (!Number(t.retirada) || valores.some((v) => v.tarifaFleteId === t.id)))
          .map((t) => ({
            tarifaFleteId: t.id,
            nombre: t.nombre,
            valorFactura: t.valor === null ? null : Number(t.valor),
            tipoFactura: t.tipo,
            valores: valores
              .filter((v) => v.tarifaFleteId === t.id)
              .map((v) => ({ id: v.id, valor: Number(v.valor), tipo: v.tipo === "FIJO" ? "FIJO" : "TON", desde: dia(v.desde)! })),
          }));
        return armarControl({ id: a.id, cliente, desde: dia(a.desde)!, saldoInicial: Number(a.saldoInicial), nota: a.nota ?? null }, suyas, filas, clienteDe);
      }),
      tarifas: tarifas.filter((t) => !Number(t.retirada)).map((t) => ({ id: t.id, nombre: t.nombre, razonSocial: t.razonSocial ?? null })),
    };
  },

  /**
   * Crea o cambia el acuerdo de un cliente ({ id?, cliente, desde, saldoInicial, nota }).
   * Desde cuando rige no puede caer en un mes cerrado: cambiaria su rentabilidad.
   */
  async guardarAcuerdo(d: Record<string, unknown>): Promise<void> {
    const cliente = String(d.cliente ?? "")
      .trim()
      .slice(0, 200);
    if (!cliente) throw new ErrorCuadro("Elige el cliente del acuerdo.");
    const desde = fecha(d.desde, "desde cuando rige el acuerdo");
    const saldoInicial = Math.round(Number(String(d.saldoInicial ?? 0).replace(/[^\d.-]/g, "")) * 100) / 100;
    if (!Number.isFinite(saldoInicial)) throw new ErrorCuadro("El saldo inicial no es un numero.");
    const nota =
      String(d.nota ?? "")
        .trim()
        .slice(0, 300) || null;
    const id = Number(d.id) || null;
    if (id) {
      const [[actual]] = await pool.query<RowDataPacket[]>("SELECT desde FROM acuerdos_excedente WHERE id = ?", [id]);
      if (!actual) throw new ErrorCuadro("Ese acuerdo ya no existe.");
      const antes = dia(actual.desde)!;
      // Mover la fecha cambia la rentabilidad de los viajes entre las dos fechas.
      if (antes !== desde) await exigirVigenciaLibre(antes < desde ? antes : desde, "El acuerdo");
      await pool.query("UPDATE acuerdos_excedente SET cliente = ?, desde = ?, saldoInicial = ?, nota = ? WHERE id = ?", [
        cliente,
        desde,
        saldoInicial,
        nota,
        id,
      ]);
      return;
    }
    await exigirVigenciaLibre(desde, "El acuerdo");
    const [[existe]] = await pool.query<RowDataPacket[]>("SELECT id FROM acuerdos_excedente WHERE cliente = ?", [cliente]);
    if (existe) throw new ErrorCuadro("Ese cliente ya tiene un acuerdo: cambia el que esta.");
    await pool.query("INSERT INTO acuerdos_excedente (cliente, desde, saldoInicial, nota) VALUES (?, ?, ?, ?)", [cliente, desde, saldoInicial, nota]);
  },

  /** Guarda el valor acordado de una tarifa desde una fecha ({ tarifaFleteId, valor, tipo TON/FIJO, desde }). */
  async guardarAcordado(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const tarifaFleteId = Number(d.tarifaFleteId);
    const [[t]] = await pool.query<RowDataPacket[]>("SELECT id FROM tarifas_flete WHERE id = ?", [tarifaFleteId]);
    if (!t) throw new ErrorCuadro("Esa tarifa no existe.");
    const tipo: TipoAcordado = d.tipo === "FIJO" ? "FIJO" : "TON";
    const valor = pesos(d.valor, tipo === "FIJO" ? "el valor acordado por viaje" : "el valor acordado por tonelada");
    // Por tonelada son miles (120.000), no pesos por kilo (120).
    if (tipo === "TON" && valor < 1000) throw new ErrorCuadro("El valor por tonelada va en pesos por tonelada (por ejemplo 120.000), no por kilo.");
    const desde = fecha(d.desde, "desde cuando aplica");
    await exigirVigenciaLibre(desde, "El valor acordado");
    await pool.query(
      `INSERT INTO fletes_acordados (tarifaFleteId, valor, tipo, desde, creadoPorId) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor), tipo = VALUES(tipo)`,
      [tarifaFleteId, valor, tipo, desde, usuarioId],
    );
  },

  /** Borra un valor acordado (no si rige en un mes cerrado). */
  async borrarAcordado(id: number): Promise<void> {
    const [[v]] = await pool.query<RowDataPacket[]>("SELECT desde FROM fletes_acordados WHERE id = ?", [id]);
    if (!v) return;
    await exigirVigenciaLibre(dia(v.desde)!, "El valor acordado");
    await pool.query("DELETE FROM fletes_acordados WHERE id = ?", [id]);
  },
};
