/**
 * Ordenes de carga (30/12/2026).
 *
 * Antes del manifiesto, la empresa asigna un vehiculo y un conductor a un
 * lugar de cargue con su cita. La carga (la plantilla del despacho: cliente
 * y destino) es opcional: en sitios que cargan para varios clientes (Corame,
 * Cartones America, Aburra...) el destino se sabe solo cuando salen los
 * papeles. En el despacho todo se puede cambiar (plantilla, peso, citas) y la
 * orden se junta igual. La orden es un documento que dice que el vehiculo va
 * enviado por la empresa y a donde va a cargar: se le manda al conductor por
 * WhatsApp (junto con el enlace del preoperacional, que asi se hace ANTES de
 * salir y no en carretera) y su enlace se le puede pasar al cliente para que
 * verifique el vehiculo.
 *
 * Al expedir el manifiesto, la orden se junta con el viaje (la elegida en el
 * despacho o la pendiente mas reciente del mismo vehiculo y conductor) y el
 * preoperacional que el conductor lleno desde la orden en las 24 horas antes
 * queda como el del viaje: el manifiesto sale sin bloqueo (solo si el viaje
 * sale con el mismo vehiculo y conductor de la orden). Si ese manifiesto
 * falla en el RNDC o se anula, la orden vuelve a contar como pendiente y se
 * junta con el siguiente, con su preoperacional.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";
import { cifrar, descifrar } from "./cifrado";
import { esc, hashToken, nuevoToken } from "./contratosTerceros";
import type { EmpresaContrato } from "./contratosTerceros";

/** Estado de una orden. */
export type EstadoOrden = "PENDIENTE" | "DESPACHADA" | "ANULADA";

/** Horas antes del manifiesto en las que el preoperacional de la orden vale para el viaje. */
export const HORAS_PREOP_ORDEN = 24;
/** Dias que una orden pendiente se puede juntar sola con un manifiesto del mismo vehiculo y conductor (despues queda "vencida"). */
export const DIAS_ORDEN_PENDIENTE = 3;
/** Estados del viaje que sueltan su orden: el manifiesto no quedo (fallo en el RNDC o se anulo). */
export const ESTADOS_SUELTAN_ORDEN = ["ANULADO", "VALIDACION_ERROR", "REMESA_ERROR", "MANIFIESTO_ERROR"];
/** SQL: la orden cuenta como pendiente (nunca se despacho, o su viaje no quedo). Necesita "o" y "v" (viajes LEFT JOIN). */
const SQL_PENDIENTE = `(o.estado = 'PENDIENTE' OR (o.estado = 'DESPACHADA' AND (v.id IS NULL OR v.estado IN (${ESTADOS_SUELTAN_ORDEN.map((e) => `'${e}'`).join(", ")}))))`;

/** Una orden de carga con lo que se muestra. */
export interface OrdenCarga {
  id: number;
  numero: number;
  /** "OC-0007". */
  codigo: string;
  /** PENDIENTE tambien si su manifiesto fallo o se anulo (se puede volver a despachar). */
  estado: EstadoOrden;
  /** Pendiente hace mas de DIAS_ORDEN_PENDIENTE dias: ya no se junta sola con un manifiesto. */
  vencida: boolean;
  vehiculoId: number;
  placa: string;
  configuracion: string | null;
  remolqueId: number | null;
  remolque: string | null;
  conductorId: number;
  conductor: string;
  cedula: string;
  celularConductor: string | null;
  /** Lugar de cargue (un tercero del catalogo). */
  remitenteId: number;
  /** La carga si ya se sabe (cliente y destino); null = se define al despachar. */
  plantillaId: number | null;
  plantilla: string | null;
  /** Quien contrata (el cliente), si ya se sabe. */
  cliente: string | null;
  /** Sitio de cargue. */
  cargue: { nombre: string; nit: string; sede: string | null; direccion: string | null; ciudad: string | null };
  /** Municipio de cargue (DIVIPOLA). */
  origenCodigo: string | null;
  origen: string | null;
  destinatario: string | null;
  destino: string | null;
  producto: string | null;
  /** "AAAA-MM-DD HH:mm" en hora de Colombia. */
  citaCargue: string;
  observaciones: string | null;
  viajeId: number | null;
  manifiesto: string | null;
  creadoEn: string;
  creadoPor: string | null;
  /** El preoperacional que lleno el conductor desde la orden (o el del viaje). */
  preop: { id: number; origen: string; aprobo: boolean; en: string } | null;
}

/** "OC-0007". */
export const codigoOrden = (n: number) => `OC-${String(n).padStart(4, "0")}`;

/** "2026-12-30T14:30" o "2026-12-30 14:30" -> "2026-12-30 14:30:00" (hora de Colombia, como se guardan las citas). */
export function citaValida(v: unknown): string {
  const t = String(v ?? "")
    .trim()
    .replace("T", " ");
  const m = t.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/);
  if (!m || Number.isNaN(Date.parse(`${m[1]}T${m[2]}:${m[3]}:00`)) || Number(m[2]) > 23 || Number(m[3]) > 59)
    throw new ErrorCuadro("Escribe la fecha y hora de la cita de cargue.");
  return `${m[1]} ${m[2]}:${m[3]}:00`;
}

/** Valida una orden nueva. Exportado para las pruebas. */
export function validarOrden(d: Record<string, unknown>) {
  const id = (v: unknown, que: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new ErrorCuadro(`Elige ${que}.`);
    return n;
  };
  const opcional = (v: unknown, que: string) => (v === null || v === undefined || v === "" ? null : id(v, que));
  const remolque = opcional(d.remolqueId, "el remolque");
  const plantilla = opcional(d.plantillaId, "la carga (plantilla)");
  const remitente = opcional(d.remitenteId, "el lugar de cargue");
  if (!plantilla && !remitente) throw new ErrorCuadro("Elige el lugar de cargue.");
  const obs = String(d.observaciones ?? "").trim();
  return {
    vehiculoId: id(d.vehiculoId, "el vehiculo"),
    conductorId: id(d.conductorId, "el conductor"),
    plantillaId: plantilla,
    remitenteId: remitente,
    remolqueId: remolque,
    citaCargue: citaValida(d.citaCargue),
    observaciones: obs ? obs.slice(0, 300) : null,
  };
}

const SQL = `SELECT o.*, ve.placa, ve.configuracion, r.placa AS remolque, c.nombre AS conductor, c.cedula, c.celular AS celularConductor,
       p.nombre AS plantilla, p.tipoMercancia, tc.nombre AS cliente,
       tr.nombre AS remitente, tr.nit AS remitenteNit, tr.nombreSede, tr.direccion AS remitenteDireccion, tr.ciudad AS remitenteCiudad,
       td.nombre AS destinatario, td.ciudad AS destinatarioCiudad,
       LPAD(COALESCE(p.municipioOrigen, tr.codMunicipioRndc), 8, '0') AS origenCodigo, mo.nombre AS origen, md.nombre AS destino,
       v.consecutivoManifiesto AS manifiesto, v.estado AS viajeEstado, u.nombre AS creadoPor,
       DATE_FORMAT(o.citaCargue, '%Y-%m-%d %H:%i') AS cita,
       pr.id AS preopId, pr.origen AS preopOrigen, pr.aprobo AS preopAprobo, pr.creadoEn AS preopEn
  FROM ordenes_carga o
  JOIN vehiculos ve ON ve.id = o.vehiculoId
  LEFT JOIN remolques r ON r.id = o.remolqueId
  JOIN conductores c ON c.id = o.conductorId
  JOIN terceros tr ON tr.id = o.remitenteId
  LEFT JOIN plantillas_viaje p ON p.id = o.plantillaId
  LEFT JOIN terceros tc ON tc.id = p.contratanteId
  LEFT JOIN terceros td ON td.id = p.destinatarioId
  LEFT JOIN municipios mo ON mo.codigo = LPAD(COALESCE(p.municipioOrigen, tr.codMunicipioRndc), 8, '0')
  LEFT JOIN municipios md ON md.codigo = LPAD(COALESCE(p.municipioDestino, td.codMunicipioRndc), 8, '0')
  LEFT JOIN viajes v ON v.id = o.viajeId
  LEFT JOIN usuarios u ON u.id = o.creadoPorId
  LEFT JOIN preoperacionales pr ON pr.id = (SELECT MAX(x.id) FROM preoperacionales x WHERE x.ordenCargaId = o.id OR (o.viajeId IS NOT NULL AND x.viajeId = o.viajeId))`;

/** Fila -> orden. */
function aOrden(f: RowDataPacket): OrdenCarga {
  const suelta = f.estado === "DESPACHADA" && (!f.viajeEstado || ESTADOS_SUELTAN_ORDEN.includes(String(f.viajeEstado)));
  const estado = (suelta ? "PENDIENTE" : f.estado) as EstadoOrden;
  return {
    id: Number(f.id),
    numero: Number(f.numero),
    codigo: codigoOrden(Number(f.numero)),
    estado,
    vencida: estado === "PENDIENTE" && Date.now() - new Date(f.creadoEn).getTime() > DIAS_ORDEN_PENDIENTE * 86_400_000,
    vehiculoId: Number(f.vehiculoId),
    placa: String(f.placa),
    configuracion: f.configuracion ?? null,
    remolqueId: f.remolqueId === null ? null : Number(f.remolqueId),
    remolque: f.remolque ?? null,
    conductorId: Number(f.conductorId),
    conductor: String(f.conductor),
    cedula: String(f.cedula),
    celularConductor: f.celularConductor ?? null,
    remitenteId: Number(f.remitenteId),
    plantillaId: f.plantillaId === null ? null : Number(f.plantillaId),
    plantilla: f.plantilla ?? null,
    cliente: f.cliente ?? null,
    cargue: {
      nombre: String(f.remitente),
      nit: String(f.remitenteNit ?? ""),
      sede: f.nombreSede ?? null,
      direccion: f.remitenteDireccion ?? null,
      ciudad: f.remitenteCiudad ?? null,
    },
    origenCodigo: f.origenCodigo ?? null,
    origen: f.origen ?? null,
    destinatario: f.destinatario ?? null,
    destino: f.destino ?? f.destinatarioCiudad ?? null,
    producto: f.tipoMercancia ?? null,
    citaCargue: String(f.cita),
    observaciones: f.observaciones ?? null,
    viajeId: f.viajeId === null ? null : Number(f.viajeId),
    manifiesto: suelta ? null : (f.manifiesto ?? null),
    creadoEn: new Date(f.creadoEn).toISOString(),
    creadoPor: f.creadoPor ?? null,
    preop: f.preopId
      ? { id: Number(f.preopId), origen: String(f.preopOrigen ?? "OFICINA"), aprobo: !!f.preopAprobo, en: new Date(f.preopEn).toISOString() }
      : null,
  };
}

/** Lectura y escritura de las ordenes de carga. */
export const ordenesCarga = {
  /** Las ultimas 300, las mas recientes primero. */
  async listar(): Promise<OrdenCarga[]> {
    const [f] = await pool.query<RowDataPacket[]>(`${SQL} ORDER BY o.id DESC LIMIT 300`);
    return f.map(aOrden);
  },

  /** Una orden (null si no existe). */
  async porId(id: number): Promise<OrdenCarga | null> {
    const [[f]] = await pool.query<RowDataPacket[]>(`${SQL} WHERE o.id = ?`, [id]);
    return f ? aOrden(f) : null;
  },

  /** Una orden por el codigo de su enlace publico (null si no existe). */
  async porToken(token: string): Promise<OrdenCarga | null> {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const [[f]] = await pool.query<RowDataPacket[]>(`${SQL} WHERE o.tokenHash = ?`, [hashToken(token)]);
    return f ? aOrden(f) : null;
  },

  /** El codigo del enlace publico de la orden (para volver a mandarlo). */
  async codigoPublico(id: number): Promise<string> {
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT tokenCifrado FROM ordenes_carga WHERE id = ?", [id]);
    if (!f) throw new ErrorCuadro("Esa orden no existe.");
    return descifrar(String(f.tokenCifrado));
  },

  /** Crea una orden (vehiculo de cualquier flota). Devuelve su id. */
  async crear(d: Record<string, unknown>, usuarioId: number | null): Promise<number> {
    const o = validarOrden(d);
    const remitenteId = await this.revisarReferencias(o);
    const { token, hash } = nuevoToken();
    // El numero se toma dentro del INSERT; si dos chocan, el UNIQUE hace fallar a uno y se reintenta.
    for (let intento = 0; intento < 3; intento++) {
      try {
        const [r] = await pool.query<ResultSetHeader>(
          `INSERT INTO ordenes_carga (numero, vehiculoId, remolqueId, conductorId, remitenteId, plantillaId, citaCargue, observaciones, tokenHash, tokenCifrado, creadoPorId)
           SELECT COALESCE(MAX(numero), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM ordenes_carga`,
          [o.vehiculoId, o.remolqueId, o.conductorId, remitenteId, o.plantillaId, o.citaCargue, o.observaciones, hash, cifrar(token), usuarioId],
        );
        return r.insertId;
      } catch (e) {
        if ((e as { code?: string }).code !== "ER_DUP_ENTRY" || intento === 2) throw e;
      }
    }
    throw new ErrorCuadro("No se pudo numerar la orden.");
  },

  /**
   * Corrige una orden pendiente (vehiculo, conductor, remolque, lugar, carga,
   * cita, observaciones). El numero y el enlace publico no cambian. Si cambia
   * el vehiculo o el conductor, el preoperacional que ya se hizo y el enlace
   * que se mando eran de otro carro u otra persona: se sueltan (hay que
   * mandarle la orden al nuevo). Devuelve si hay que volver a mandarla.
   */
  async editar(id: number, d: Record<string, unknown>): Promise<{ volverAMandar: boolean }> {
    const o = validarOrden(d);
    const [[antes]] = await pool.query<RowDataPacket[]>(
      `SELECT o.vehiculoId, o.conductorId FROM ordenes_carga o LEFT JOIN viajes v ON v.id = o.viajeId WHERE o.id = ? AND ${SQL_PENDIENTE}`,
      [id],
    );
    if (!antes) throw new ErrorCuadro("Solo se corrige una orden pendiente (sin manifiesto).");
    const remitenteId = await this.revisarReferencias(o);
    await pool.query(
      "UPDATE ordenes_carga SET vehiculoId = ?, remolqueId = ?, conductorId = ?, remitenteId = ?, plantillaId = ?, citaCargue = ?, observaciones = ? WHERE id = ?",
      [o.vehiculoId, o.remolqueId, o.conductorId, remitenteId, o.plantillaId, o.citaCargue, o.observaciones, id],
    );
    const cambio = Number(antes.vehiculoId) !== o.vehiculoId || Number(antes.conductorId) !== o.conductorId;
    if (cambio) {
      await pool.query("UPDATE preoperacional_enlaces SET anulado = 1 WHERE ordenCargaId = ? AND anulado = 0", [id]);
      await pool.query("UPDATE preoperacionales SET ordenCargaId = NULL WHERE ordenCargaId = ? AND viajeId IS NULL", [id]);
    }
    return { volverAMandar: cambio };
  },

  /** Revisa que existan el vehiculo, el conductor, la plantilla, el lugar y el remolque; devuelve el lugar de cargue (el de la plantilla si no se eligio). */
  async revisarReferencias(o: ReturnType<typeof validarOrden>): Promise<number> {
    const [[ve]] = await pool.query<RowDataPacket[]>("SELECT id FROM vehiculos WHERE id = ?", [o.vehiculoId]);
    if (!ve) throw new ErrorCuadro("Elige el vehiculo.");
    const [[c]] = await pool.query<RowDataPacket[]>("SELECT id FROM conductores WHERE id = ?", [o.conductorId]);
    if (!c) throw new ErrorCuadro("Elige el conductor.");
    // Con plantilla, el lugar de cargue es su remitente (salvo que se elija otro).
    let remitenteId = o.remitenteId;
    if (o.plantillaId) {
      const [[p]] = await pool.query<RowDataPacket[]>("SELECT id, remitenteId FROM plantillas_viaje WHERE id = ?", [o.plantillaId]);
      if (!p) throw new ErrorCuadro("Elige la carga (plantilla).");
      remitenteId = remitenteId ?? Number(p.remitenteId);
    }
    const [[t]] = await pool.query<RowDataPacket[]>("SELECT id FROM terceros WHERE id = ?", [remitenteId]);
    if (!t) throw new ErrorCuadro("Elige el lugar de cargue.");
    if (o.remolqueId) {
      const [[r]] = await pool.query<RowDataPacket[]>("SELECT id FROM remolques WHERE id = ?", [o.remolqueId]);
      if (!r) throw new ErrorCuadro("Elige el remolque.");
    }
    return Number(remitenteId);
  },

  /** Anula una orden pendiente (su enlace del preoperacional deja de servir). */
  async anular(id: number): Promise<void> {
    const [r] = await pool.query<ResultSetHeader>(
      `UPDATE ordenes_carga o LEFT JOIN viajes v ON v.id = o.viajeId SET o.estado = 'ANULADA' WHERE o.id = ? AND ${SQL_PENDIENTE}`,
      [id],
    );
    if (!r.affectedRows) throw new ErrorCuadro("Solo se anula una orden pendiente (sin manifiesto).");
    await pool.query("UPDATE preoperacional_enlaces SET anulado = 1 WHERE ordenCargaId = ?", [id]);
  },

  /** Las pendientes (para elegirlas en el despacho). */
  async pendientes(): Promise<OrdenCarga[]> {
    const [f] = await pool.query<RowDataPacket[]>(`${SQL} WHERE ${SQL_PENDIENTE} ORDER BY o.citaCargue, o.id`);
    return f.map(aOrden);
  },

  /**
   * Junta un viaje recien guardado con su orden de carga: la elegida en el
   * despacho o, si no se eligio, la pendiente mas reciente del mismo vehiculo
   * y conductor de los ultimos dias. Cuenta como pendiente tambien la orden
   * cuyo manifiesto fallo en el RNDC o se anulo (asi se vuelve a despachar).
   * La orden queda DESPACHADA con el viaje. Si el viaje sale con el mismo
   * vehiculo y conductor de la orden, su enlace del preoperacional pasa al
   * viaje (si el conductor no lo ha llenado, el mismo enlace sirve) y el
   * preoperacional que ya lleno en las 24 horas antes queda como el del viaje.
   * Devuelve la orden juntada (null si no habia).
   */
  async juntarConViaje(d: { viajeId: number; vehiculoId: number; conductorId: number; ordenId?: number | null }): Promise<number | null> {
    const [[o]] = d.ordenId
      ? await pool.query<RowDataPacket[]>(
          `SELECT o.id, o.vehiculoId, o.conductorId FROM ordenes_carga o LEFT JOIN viajes v ON v.id = o.viajeId WHERE o.id = ? AND ${SQL_PENDIENTE}`,
          [d.ordenId],
        )
      : await pool.query<RowDataPacket[]>(
          `SELECT o.id, o.vehiculoId, o.conductorId FROM ordenes_carga o LEFT JOIN viajes v ON v.id = o.viajeId
            WHERE o.vehiculoId = ? AND o.conductorId = ? AND ${SQL_PENDIENTE} AND o.creadoEn >= DATE_SUB(NOW(), INTERVAL ? DAY)
            ORDER BY o.id DESC LIMIT 1`,
          [d.vehiculoId, d.conductorId, DIAS_ORDEN_PENDIENTE],
        );
    if (!o) return null;
    const ordenId = Number(o.id);
    const [r] = await pool.query<ResultSetHeader>(
      "UPDATE ordenes_carga SET estado = 'DESPACHADA', viajeId = ?, despachadaEn = NOW() WHERE id = ? AND estado <> 'ANULADA' AND (viajeId IS NULL OR viajeId <> ?)",
      [d.viajeId, ordenId, d.viajeId],
    );
    if (!r.affectedRows) return null;
    // Otro vehiculo u otro conductor: la revision de la orden no es la de este viaje (el manifiesto pide la suya).
    if (Number(o.vehiculoId) !== d.vehiculoId || Number(o.conductorId) !== d.conductorId) return ordenId;
    await pool.query("UPDATE preoperacional_enlaces SET viajeId = ? WHERE ordenCargaId = ?", [d.viajeId, ordenId]);
    const [[ya]] = await pool.query<RowDataPacket[]>("SELECT id FROM preoperacionales WHERE viajeId = ? LIMIT 1", [d.viajeId]);
    if (!ya)
      await pool.query(
        `UPDATE preoperacionales SET viajeId = ? WHERE ordenCargaId = ? AND copiaDeId IS NULL
            AND (viajeId IS NULL OR viajeId IN (SELECT id FROM (SELECT id FROM viajes WHERE estado IN (${ESTADOS_SUELTAN_ORDEN.map((e) => `'${e}'`).join(", ")})) x))
            AND creadoEn >= DATE_SUB(NOW(), INTERVAL ? HOUR) ORDER BY id DESC LIMIT 1`,
        [d.viajeId, ordenId, HORAS_PREOP_ORDEN],
      );
    return ordenId;
  },
};

/** "30/12/2026 a las 2:30 p. m." */
export function citaEnTexto(cita: string): string {
  const [f, h] = cita.split(" ");
  const [a, m, d] = f.split("-");
  const [hh, mm] = (h ?? "00:00").split(":").map(Number);
  const h12 = hh % 12 || 12;
  return `${d}/${m}/${a} a las ${h12}:${String(mm).padStart(2, "0")} ${hh < 12 ? "a. m." : "p. m."}`;
}

/**
 * La orden de carga como documento: membrete, a quien va (el sitio de
 * cargue), que vehiculo y conductor envia la empresa, la cita, la carga y el
 * destino. `anulada` la marca como no valida.
 */
export function documentoOrdenHtml(o: OrdenCarga, e: EmpresaContrato, logo: string | null): string {
  const contacto = [e.nit ? `NIT ${e.nit}` : "", e.direccion, e.municipio, e.telefono ? `Tel. ${e.telefono}` : ""].filter(Boolean).map(esc).join(" · ");
  const membrete = `<div class="membrete">${logo ? `<img src="${esc(logo)}" alt="">` : ""}<div class="empresa"><strong>${esc(e.nombre)}</strong>${contacto}</div></div>`;
  const dato = (t: string, x: string | null | undefined) => (x ? `<div><span>${esc(t)}</span><b>${esc(x)}</b></div>` : "");
  const sitio = [o.cargue.sede, o.cargue.direccion, o.cargue.ciudad ?? o.origen].filter(Boolean).join(" · ");
  const estado =
    o.estado === "ANULADA"
      ? `<div class="caja mal">Esta orden de carga fue ANULADA y no es válida.</div>`
      : o.estado === "DESPACHADA" && o.manifiesto
        ? `<p class="subtitulo">Despachada con el manifiesto de carga No. ${esc(o.manifiesto)}</p>`
        : "";
  return `${membrete}<h1>Orden de carga No. ${esc(o.codigo)}</h1>${estado}
<p>${esc(e.nombre)}${e.nit ? `, NIT ${esc(e.nit)},` : ""} informa que el vehículo y el conductor descritos a continuación son enviados por nuestra empresa para cargar en:</p>
<div class="resumen">${dato("Lugar de cargue", o.cargue.nombre)}${dato("NIT", o.cargue.nit)}${dato("Dirección", sitio)}${dato("Cita de cargue", citaEnTexto(o.citaCargue))}${dato(
    "Cliente",
    o.cliente,
  )}${dato("Mercancía", o.producto)}${dato("Destino", [o.destinatario, o.destino].filter(Boolean).join(" · "))}</div>
${o.plantillaId ? "" : `<p class="sec">El cliente, la mercancía y el destino se confirman al expedir el manifiesto.</p>`}
<h2>Vehículo y conductor</h2>
<div class="resumen">${dato("Placa", o.placa)}${dato("Remolque", o.remolque)}${dato("Configuración", o.configuracion)}${dato("Conductor", o.conductor)}${dato(
    "Cédula",
    o.cedula,
  )}</div>
${o.observaciones ? `<p><b>Observaciones:</b> ${esc(o.observaciones)}</p>` : ""}
<p class="sec">Cualquier duda sobre este vehículo, comuníquese con ${esc(e.nombre)}${e.telefono ? ` al ${esc(e.telefono)}` : ""}. Orden expedida el ${esc(
    new Date(o.creadoEn).toLocaleString("es-CO", { timeZone: "America/Bogota" }),
  )}</p>`;
}

/** Mensaje de WhatsApp para el conductor: la orden y, si aplica, el enlace del preoperacional. */
export function mensajeOrdenConductor(d: { o: OrdenCarga; empresa: string; enlaceOrden: string; enlacePreop: string | null }): string {
  const nombre = d.o.conductor.split(" ").slice(0, 2).join(" ");
  const partes = [
    `Hola ${nombre}. Le escribimos de ${d.empresa}.`,
    `Tiene orden de carga ${d.o.codigo} con el vehículo ${d.o.placa}: cargue en ${d.o.cargue.nombre}${d.o.cargue.ciudad ? ` (${d.o.cargue.ciudad})` : ""}, cita el ${citaEnTexto(d.o.citaCargue)}`,
    `Su orden (muéstrela en el cargue si se la piden):\n${d.enlaceOrden}`,
  ];
  if (d.enlacePreop)
    partes.push(`Antes de salir, con el carro quieto, haga la revisión del vehículo (preoperacional). Son unos pocos toques:\n${d.enlacePreop}`);
  return partes.join("\n\n");
}
