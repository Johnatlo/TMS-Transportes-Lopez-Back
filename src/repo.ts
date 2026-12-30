/**
 * Capa de acceso a datos: SQL explicito y tipado, un objeto por tabla.
 *
 * remolques, vehiculos, conductores, terceros, rutas, municipios, vias,
 * empresasMonitoreo, parametros, plantillas, viajeRemesas, viajes y
 * consecutivos. Las rutas no escriben SQL: usan estos repositorios.
 * actualizarFila permite editar desde el catalogo solo los campos enviados.
 */
import { codigoMunicipio, conCargaManual, datosCargaSinManifiesto } from "./cargaSinManifiesto";
import { pool } from "./db";
import { RowDataPacket, ResultSetHeader } from "mysql2";

// ---------- Tipos ----------
export interface Remolque {
  id: number;
  placa: string;
  numEjes: number | null;
  capacidadKg: number | null;
  /** Peso del remolque vacio en kg (el RNDC lo pide al registrarlo). */
  pesoVehiculoVacio: number | null;
  fechaVencSoat: Date | null;
  fechaVencTecnomecanica: Date | null;
  activo: boolean;
}

export interface Vehiculo {
  id: number;
  placa: string;
  placaRemolque: string | null;
  marca: string | null;
  configuracion: string | null; // codigo RNDC de configuracion (CODCONFIGURACIONUNIDADCARGA)
  capacidadKg: number | null;
  propietarioNit: string | null;
  fechaVencSoat: Date | null;
  fechaVencTecnomecanica: Date | null;
  activo: boolean;
  codTipoIdTenedor: string; // C, N, etc. (tipo de identificacion del tenedor/propietario)
  numIdTenedor: string | null;
  codTipoCarroceria: string;
  pesoVehiculoVacio: number | null;
  /**
   * true si el peso bruto vehicular supera 10.5 t y por lo tanto el manifiesto
   * debe llevar el aporte FOPAT (0.1% del valor a pagar, Ley 2251 de 2022).
   */
  aplicaFopat: boolean;
  /** NIT de la empresa de monitoreo (proveedor GPS) por defecto del vehiculo. */
  nitMonitoreoFlota: string | null;
  /** Nombre del titular (tenedor). Solo informativo: no se envia al RNDC. */
  nombreTenedor: string | null;
  /** Cedula del conductor habitual, para sugerirlo en el despacho. */
  cedulaConductorHabitual: string | null;
  /** LOPEZ o MYC (flota propia) o TERCERO. */
  flota?: "LOPEZ" | "MYC" | "TERCERO";
  /** Socio dueno (MAURICIO, CELSO, MILLER o LUISA) para separar la cartera; null = tercero. */
  dueno?: string | null;
  /** Empresa que liquida el vehiculo (LOPEZ o MYC; null = tercero). Ver src/roles.ts. */
  empresa?: "LOPEZ" | "MYC" | null;
  /** Lo ven todos los roles (como el Volvo XGJ-197). */
  visibleTodos?: boolean;
  /** Link de la plataforma GPS de este vehiculo (si no, el de su empresa de monitoreo). */
  gpsUrl?: string | null;
  /** Usuario de la plataforma GPS. */
  gpsUsuario?: string | null;
  /** true si tiene clave del GPS guardada. La clave nunca viaja en las listas. */
  gpsTieneClave?: boolean;
}

export interface Conductor {
  id: number;
  cedula: string;
  nombre: string;
  licencia: string | null;
  categoriaLicencia: string | null;
  fechaVencLicencia: Date | null;
  activo: boolean;
  codTipoId: string; // C = Cedula (default), otros codigos segun diccionario RNDC
  /** Direccion y municipio: el RNDC los exige para registrarlo como tercero. */
  direccion?: string | null;
  ciudad?: string | null;
  codMunicipioRndc?: string | null;
}

export interface Tercero {
  id: number;
  nit: string;
  nombre: string;
  direccion: string | null;
  ciudad: string | null;
  telefono: string | null;
  rol: string | null;
  codTipoId: string; // N = NIT (default para empresas), C = Cedula para personas naturales
  codSede: string; // codigo de sede del tercero, '0' por defecto
  /**
   * Coordenadas de la sede, copiadas del maestro de terceros del RNDC.
   * No se envian: el RNDC usa las suyas. Sirven para validar y mostrar cual es
   * el punto contra el que se va a verificar el GPS del vehiculo.
   */
  latitud: number | null;
  longitud: number | null;
  /** Codigo DIVIPOLA (8 digitos) del municipio de la sede. */
  codMunicipioRndc: string | null;
  /** Nombre de la sede en el RNDC (obligatorio con NIT; ver src/rndc/maestros.ts). */
  nombreSede?: string | null;
}

export interface Ruta {
  id: number;
  ciudadOrigen: string;
  ciudadDestino: string;
  codigoOrigenRndc: string | null; // codigo de municipio RNDC (8 digitos, ej "11001000")
  codigoDestinoRndc: string | null;
  distanciaKm: number | null;
  /** CODVIA. Si es null, el RNDC asigna la via estandar de SICETAC. */
  codVia: string | null;
}

export interface PlantillaViaje {
  id: number;
  nombre: string;
  contratanteId: number;
  remitenteId: number;
  destinatarioId: number;
  /**
   * Ruta del viaje (DIVIPOLA, 8 digitos). Dato explicito y editable: se
   * precarga con el municipio del remitente y del destinatario, pero puede
   * diferir (tramo en vacio, ida y regreso). Con este par se piden las vias a
   * SICETAC. Antes de despachar se valida contra los municipios reales de
   * cargue y descargue de las remesas [Manual 5.2.4].
   */
  municipioOrigen: string | null;
  municipioDestino: string | null;
  /**
   * Tarifa pactada para esta ruta. Se actualiza solo cuando cambia el valor de
   * SICETAC, no viaje por viaje: en el despacho se precarga y se puede ajustar.
   */
  valorFleteBase: number | null;
  fleteActualizadoEn: Date | null;
  tipoMercancia: string | null; // usado como DESCRIPCIONCORTAPRODUCTO (texto libre)
  observaciones: string | null;
  activa: boolean;
  /** CODOPERACIONTRANSPORTE de la remesa (proceso 3). 'G' = General. */
  tipoOperacionRemesa: string;
  /** CODOPERACIONTRANSPORTE del manifiesto (proceso 4): G/W/I/M/U/D. */
  tipoManifiesto: string;
  /** Municipio de retorno. Obligatorio solo si tipoManifiesto = 'I'. */
  codMunicipioIntermedio: string | null;
  codNaturalezaCarga: string; // CODNATURALEZACARGA (codigo de catalogo RNDC)
  codUnidadMedida: string; // UNIDADMEDIDACAPACIDAD (codigo de catalogo RNDC)
  codTipoEmpaque: string; // CODTIPOEMPAQUE (codigo de catalogo RNDC)
  codMercancia: string | null; // MERCANCIAREMESA (codigo de producto, 6 digitos)
  subpartidaCode: string | null; // SUBPARTIDA_CODE (2 digitos, solo ciertas partidas)
  codigoArancelCode: string | null; // CODIGOARANCEL_CODE (2 digitos, solo ciertas subpartidas)
  empaquePrimario: string | null; // EMPAQUEPRIMARIO (opcional)
  unidadMedidaProducto: string; // UNIDADMEDIDAPRODUCTO: unidad COMERCIAL (KGM, GLL, UN...)
  horasPactoCargue: number;
  minutosPactoCargue: number;
  horasPactoDescargue: number;
  minutosPactoDescargue: number;
  retencionIcaManifiesto: number; // RETENCIONICAMANIFIESTOCARGA (%, ej. 3 para 3 por mil)
  /**
   * CODRESPONSABLEPAGOCARGUE: solo admite 'R' (remitente) o 'D' (destinatario)
   * [MANIFIESTO V7 pag. 15 y ejemplo XML pag. 20]. No existe la opcion
   * "empresa" ni "conductor".
   */
  codResponsablePagoCargue: string;
  codResponsablePagoDescargue: string;
  aceptacionElectronica: string; // 'SI' | 'NO'
  codMunicipioPagoSaldo: string | null; // si es null, se usa el municipio destino de la ruta
  /**
   * Factor de ICA (por mil) del municipio donde carga esta plantilla.
   * Reemplaza a retencionIcaManifiesto cuando el manifiesto lleva varias
   * remesas: alli el factor final es el promedio ponderado de todas.
   */
  factorIcaCargue: number;
  /** Tarifa de retencion en la fuente (0.01 = 1%). */
  tarifaRetencionFuente: number;
  /** Si el titular del manifiesto esta en Regimen Simple, el RNDC acepta retefuente en 0. */
  titularEsRegimenSimple: boolean;
  // Seguro de mercancia. NO se envia al RNDC: la poliza de carga de la empresa
  // cubre toda la mercancia (propia y de terceros) y los nombres de etiqueta no
  // aparecen en ningun XML de ejemplo oficial. Se conservan como dato interno.
  tomadorPolizaCarga: string;
  numeroPolizaTransporte: string | null;
  companiaSeguro: string | null;
  fechaVencimientoPolizaCarga: Date | null;
}

export interface PlantillaViajeConRelaciones extends PlantillaViaje {
  contratante: Tercero;
  remitente: Tercero;
  destinatario: Tercero;
}

export interface Viaje {
  id: number;
  /** null en los viajes expedidos en el portal del RNDC (origen PORTAL). */
  plantillaId: number | null;
  /** null si el vehiculo del viaje del portal no esta en el catalogo (ver placaRndc). */
  vehiculoId: number | null;
  /** null si el conductor del viaje del portal no esta en el catalogo (ver conductorRndc). */
  conductorId: number | null;
  /** TMS: despachado desde el sistema. PORTAL: traido del RNDC por la sincronizacion. */
  origen?: "TMS" | "PORTAL";
  /** Placa, cedula del conductor y remolque como los reporta el RNDC (viajes del portal). */
  placaRndc?: string | null;
  conductorRndc?: string | null;
  remolqueRndc?: string | null;
  /** Origen y destino (DIVIPOLA) del manifiesto, en los viajes del portal. */
  origenRndc?: string | null;
  destinoRndc?: string | null;
  fechaHoraCargue: Date;
  pesoReal: number | null;
  cantidadReal: number | null;
  valorFleteReal: number | null;
  estado: string;
  numeroRemesaRndc: string | null; // radicado (ingresoid) que devuelve el RNDC para la remesa
  numeroManifiestoRndc: string | null; // radicado (ingresoid) que devuelve el RNDC para el manifiesto
  mec: string | null;
  codigoSeguridadQr: string | null;
  mensajeError: string | null;
  fechaCreacion: Date;
  consecutivoRemesa: string | null; // CONSECUTIVOREMESA propio, generado por nosotros
  consecutivoManifiesto: string | null; // NUMMANIFIESTOCARGA propio, generado por nosotros
  valorAnticipoManifiesto: number; // VALORANTICIPOMANIFIESTO, varia cada noche
  fechaPagoSaldo: Date | null; // FECHAPAGOSALDOMANIFIESTO, si es null se usa la fecha de cargue
  conductor2Id: number | null; // segundo conductor opcional (CODIDCONDUCTOR2/NUMIDCONDUCTOR2)
  remolqueId: number | null; // el remolque/trailer USADO ESTA NOCHE (puede variar por viaje)
  /** Cita pactada de descargue. De ella dependen las validaciones de vigencia. */
  fechaHoraDescargue: Date | null;
  viajesDia: number | null; // solo para manifiesto tipo 'D'
  ordenServicioGenerador: string | null; // ORDENSERVICIOGENERADOR
  vacio1Origen: string | null;
  vacio1Destino: string | null;
  vacio1Valor: number;
  vacio2Origen: string | null;
  vacio2Destino: string | null;
  vacio2Valor: number;
  /** Avisos no bloqueantes registrados al despachar (ej. manifiesto tardio). */
  avisos: string | null;
  /** Via elegida para el viaje (CODVIA). Cambia el piso tarifario. */
  codVia: string | null;
  /** NIT de la empresa de monitoreo que reporta los tiempos del viaje. */
  nitMonitoreoFlota: string | null;
  /** FOPAT efectivamente reportado en el manifiesto. */
  retencionFopat: number | null;
  /** true cuando ese FOPAT ya se pago a la DIAN. */
  fopatPagado: boolean;
  fechaPagoFopat: Date | null;
  /** Codigo de error del RNDC (ej. "REM112"), para soporte. */
  codigoError: string | null;
  /** Texto original del RNDC, sin traducir. */
  errorCrudo: string | null;
  /** Anulacion: motivo del manifiesto, observaciones, radicado y fecha. */
  motivoAnulacion: string | null;
  observacionesAnulacion: string | null;
  radicadoAnulacion: string | null;
  fechaAnulacion: Date | null;
  /** Auditoria: usuario que expidio el viaje y usuario que lo anulo. */
  creadoPorId: number | null;
  anuladoPorId: number | null;
  /** Cumplido del manifiesto (proceso 6). */
  radicadoCumplido: string | null;
  /** Radicado de la anulacion del cumplido del manifiesto (proceso 29), si se anulo para anular el viaje. */
  radicadoAnulacionCumplidoManifiesto?: string | null;
  fechaCumplido: Date | null;
  cumplidoPorId: number | null;
  /** Nombres de esos usuarios (vienen del JOIN; no son columnas de viajes). */
  creadoPorNombre?: string | null;
  anuladoPorNombre?: string | null;
  cumplidoPorNombre?: string | null;
  /** Remisiones del viaje en el Cuadro pagos, separadas por coma (vienen del SELECT; para buscar por ellas). */
  remisiones?: string | null;
  /** Links de las remisiones y facturas de sus filas del cuadro, separados por espacio. */
  remisionUrls?: string | null;
  facturaUrls?: string | null;
}

/**
 * SELECT de viajes con el nombre de quien lo expidio y de quien lo anulo. Si
 * el usuario ya no existe, el nombre llega nulo y el id se conserva.
 */
const SELECT_VIAJES = `
  SELECT v.*, uc.nombre AS creadoPorNombre, ua.nombre AS anuladoPorNombre,
         ucu.nombre AS cumplidoPorNombre,
         (SELECT GROUP_CONCAT(DISTINCT cv.remision ORDER BY cv.remision SEPARATOR ', ') FROM cuadro_viajes cv
           WHERE cv.viajeId = v.id AND cv.remision IS NOT NULL AND cv.remision <> '') AS remisiones,
         -- Links (Drive) de las remisiones y facturas de sus filas del cuadro, separados por espacio.
         (SELECT GROUP_CONCAT(DISTINCT cv.remisionUrl SEPARATOR ' ') FROM cuadro_viajes cv
           WHERE cv.viajeId = v.id AND cv.anulado = 0 AND cv.remisionUrl IS NOT NULL AND cv.remisionUrl <> '') AS remisionUrls,
         (SELECT GROUP_CONCAT(DISTINCT cv.facturaUrl SEPARATOR ' ') FROM cuadro_viajes cv
           WHERE cv.viajeId = v.id AND cv.anulado = 0 AND cv.facturaUrl IS NOT NULL AND cv.facturaUrl <> '') AS facturaUrls
    FROM viajes v
    LEFT JOIN usuarios uc ON uc.id = v.creadoPorId
    LEFT JOIN usuarios ua ON ua.id = v.anuladoPorId
    LEFT JOIN usuarios ucu ON ucu.id = v.cumplidoPorId`;

// ---------- Helpers ----------
/** Normaliza 'activo' (TINYINT 0/1 de MySQL) a boolean. */
function mapBool<T extends { activo: any }>(row: T): T {
  return { ...row, activo: !!row.activo };
}

/** MySQL devuelve DECIMAL como string para no perder precision. */
function aNumero(valor: unknown): number | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

/** Normaliza un viaje leido de MySQL: fopatPagado llega como 0/1 y se pasa a boolean. */
function mapViaje<T extends { fopatPagado?: any }>(row: T): T {
  return { ...row, fopatPagado: !!row.fopatPagado };
}

/** Normaliza un tercero: latitud y longitud (DECIMAL, llegan como texto) a number. */
function mapTercero(row: Tercero): Tercero {
  return { ...row, latitud: aNumero(row.latitud), longitud: aNumero(row.longitud) };
}

/**
 * MySQL devuelve TINYINT(1) como 0/1; aqui se normaliza a boolean real. La
 * clave cifrada del GPS se quita: solo se entrega por vehiculos.accesoGps.
 */
function mapVehiculo(row: Vehiculo): Vehiculo {
  const { gpsClaveCifrada, ...resto } = row as Vehiculo & { gpsClaveCifrada?: string | null };
  return { ...resto, activo: !!row.activo, aplicaFopat: !!row.aplicaFopat, visibleTodos: !!row.visibleTodos, gpsTieneClave: !!gpsClaveCifrada };
}

/** Date -> "AAAA-MM-DD HH:MM:SS" en UTC, el formato que espera MySQL. null se conserva. */
function fechaMysql(d: Date | null | undefined): string | null {
  if (!d) return null;
  return d.toISOString().slice(0, 19).replace("T", " ");
}

// ---------- Edicion desde el catalogo ----------

/** Otra fila ya usa ese valor unico (placa, cedula, NIT...). */
export class ErrorDuplicado extends Error {}
/** Un valor no tiene el formato esperado. */
export class ErrorValidacion extends Error {}

export type TipoCampo = "texto" | "numero" | "fecha" | "booleano";

/**
 * Actualiza solo las columnas permitidas que vengan en `datos`.
 *
 * La lista blanca `campos` es la que arma el SQL: nunca se interpola una llave
 * que venga del cliente. Cada columna y su valor se agregan juntos, asi que el
 * numero de placeholders siempre coincide con el de valores (ver el incidente
 * del INSERT en CONTEXTO-PROYECTO.md).
 *
 * Las llaves ausentes no se tocan; un texto vacio se guarda como NULL.
 */
export async function actualizarFila(
  tabla: string,
  id: number,
  datos: Record<string, unknown>,
  campos: Record<string, TipoCampo>
): Promise<boolean> {
  const sets: string[] = [];
  const valores: unknown[] = [];

  for (const [columna, tipo] of Object.entries(campos)) {
    if (!(columna in datos)) continue;
    const crudo = datos[columna];
    const vacio = crudo === null || crudo === undefined || String(crudo).trim() === "";
    let valor: unknown;
    if (tipo === "booleano") {
      valor = crudo ? 1 : 0;
    } else if (vacio) {
      valor = null;
    } else if (tipo === "numero") {
      const n = Number(crudo);
      if (!Number.isFinite(n)) throw new ErrorValidacion(`"${columna}" debe ser un numero`);
      valor = n;
    } else if (tipo === "fecha") {
      const d = new Date(String(crudo));
      if (Number.isNaN(d.getTime())) throw new ErrorValidacion(`"${columna}" no es una fecha valida`);
      valor = fechaMysql(d);
    } else {
      valor = String(crudo).trim();
    }
    sets.push(`\`${columna}\` = ?`);
    valores.push(valor);
  }

  if (sets.length === 0) return false;
  try {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE \`${tabla}\` SET ${sets.join(", ")} WHERE id = ?`,
      [...valores, id]
    );
    return res.affectedRows > 0;
  } catch (exc: any) {
    if (exc?.code === "ER_DUP_ENTRY") {
      throw new ErrorDuplicado("Ya existe otro registro con ese mismo valor (placa, cedula o NIT).");
    }
    if (exc?.code === "ER_BAD_NULL_ERROR") {
      throw new ErrorValidacion(`Falta un dato obligatorio: ${exc.sqlMessage ?? ""}`);
    }
    throw exc;
  }
}

// ---------- Remolques (trailers) ----------
/** Repositorio de remolques (tabla remolques). */
export const remolques = {
  /** Todos los remolques, por placa. */
  async findMany(): Promise<Remolque[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM remolques ORDER BY placa");
    return (rows as unknown as Remolque[]).map(mapBool);
  },
  /** Un remolque por id, o null. */
  async findById(id: number | null | undefined): Promise<Remolque | null> {
    // Los viajes del portal del RNDC pueden no tener este registro (id null).
    if (!id) return null;
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM remolques WHERE id = ?", [id]);
    const row = rows[0] as unknown as Remolque | undefined;
    return row ? mapBool(row) : null;
  },
  /** Crea un remolque (placa, ejes, capacidad, peso vacio y vencimientos) y lo devuelve. */
  async create(data: Omit<Remolque, "id" | "activo" | "pesoVehiculoVacio"> & { pesoVehiculoVacio?: number | null }): Promise<Remolque> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO remolques (placa, numEjes, capacidadKg, pesoVehiculoVacio, fechaVencSoat, fechaVencTecnomecanica)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        data.placa,
        data.numEjes,
        data.capacidadKg,
        data.pesoVehiculoVacio ?? null,
        fechaMysql(data.fechaVencSoat),
        fechaMysql(data.fechaVencTecnomecanica),
      ]
    );
    return (await this.findById(result.insertId))!;
  },
  /** Edita un remolque desde el catalogo: solo los campos enviados (ver actualizarFila). */
  async update(id: number, datos: Record<string, unknown>): Promise<Remolque | null> {
    await actualizarFila("remolques", id, datos, {
      placa: "texto",
      numEjes: "numero",
      capacidadKg: "numero",
      pesoVehiculoVacio: "numero",
      fechaVencSoat: "fecha",
      fechaVencTecnomecanica: "fecha",
      activo: "booleano",
    });
    return this.findById(id);
  },
};

// ---------- Vehiculos ----------
/**
 * Repositorio de vehiculos (tabla vehiculos): datos RNDC, flota, GPS y
 * borrado logico (eliminado = 1, se recupera al crear la misma placa).
 */
export const vehiculos = {
  /** Cambia el proveedor de GPS (EMF) por defecto de un vehiculo. */
  async fijarMonitoreo(id: number, nit: string | null): Promise<void> {
    await pool.query("UPDATE vehiculos SET nitMonitoreoFlota = ? WHERE id = ?", [nit, id]);
  },

  /** Refresca vencimientos de SOAT y tecnomecanica de una placa existente. */
  async actualizarPorPlaca(
    placa: string,
    datos: {
      fechaVencSoat?: Date | null;
      fechaVencTecnomecanica?: Date | null;
      configuracion?: string | null;
      pesoVehiculoVacio?: number | null;
    }
  ): Promise<boolean> {
    const campos: string[] = [];
    const valores: unknown[] = [];
    if (datos.fechaVencSoat !== undefined) {
      campos.push("fechaVencSoat = ?");
      valores.push(fechaMysql(datos.fechaVencSoat ?? null));
    }
    if (datos.fechaVencTecnomecanica !== undefined) {
      campos.push("fechaVencTecnomecanica = ?");
      valores.push(fechaMysql(datos.fechaVencTecnomecanica ?? null));
    }
    if (datos.configuracion) {
      campos.push("configuracion = ?");
      valores.push(datos.configuracion);
    }
    if (datos.pesoVehiculoVacio !== undefined && datos.pesoVehiculoVacio !== null) {
      campos.push("pesoVehiculoVacio = ?");
      valores.push(datos.pesoVehiculoVacio);
    }
    if (campos.length === 0) return false;

    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE vehiculos SET ${campos.join(", ")} WHERE placa = ?`,
      [...valores, placa.toUpperCase()]
    );
    return res.affectedRows > 0;
  },

  /** Todos menos los eliminados (activos e inactivos). */
  async findMany(): Promise<Vehiculo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM vehiculos WHERE eliminado = 0 ORDER BY placa"
    );
    return (rows as Vehiculo[]).map(mapVehiculo);
  },

  /** Busca por placa INCLUYENDO eliminados (para recuperarlo al recrearlo). */
  async findByPlacaConEliminados(placa: string): Promise<(Vehiculo & { eliminado: boolean }) | null> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM vehiculos WHERE placa = ?", [
      placa.toUpperCase(),
    ]);
    const row = rows[0] as (Vehiculo & { eliminado: any }) | undefined;
    return row ? { ...mapVehiculo(row), eliminado: !!row.eliminado } : null;
  },

  /**
   * Borrado logico: sale de todas las listas y queda inactivo. Los viajes que
   * lo usaron lo siguen encontrando por id (historial, PDF, anulaciones).
   */
  async eliminar(id: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      "UPDATE vehiculos SET eliminado = 1, activo = 0 WHERE id = ? AND eliminado = 0",
      [id]
    );
    return res.affectedRows > 0;
  },

  /** Deshace el borrado logico (al volver a crear la misma placa). */
  async restaurar(id: number): Promise<void> {
    await pool.query("UPDATE vehiculos SET eliminado = 0, activo = 1 WHERE id = ?", [id]);
  },
  /** Un vehiculo por id, o null. */
  async findById(id: number | null | undefined): Promise<Vehiculo | null> {
    // Los viajes del portal del RNDC pueden no tener este registro (id null).
    if (!id) return null;
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM vehiculos WHERE id = ?", [id]);
    const row = rows[0] as Vehiculo | undefined;
    return row ? mapVehiculo(row) : null;
  },
  /**
   * Crea un vehiculo con los datos que exige el RNDC (configuracion, titular,
   * carroceria, peso vacio) y lo devuelve.
   */
  async create(
    data: Omit<
      Vehiculo,
      | "id"
      | "activo"
      | "codTipoIdTenedor"
      | "numIdTenedor"
      | "codTipoCarroceria"
      | "pesoVehiculoVacio"
      | "aplicaFopat"
      | "nitMonitoreoFlota"
      | "nombreTenedor"
      | "cedulaConductorHabitual"
    > &
      Partial<
        Pick<
          Vehiculo,
          | "codTipoIdTenedor"
          | "numIdTenedor"
          | "codTipoCarroceria"
          | "pesoVehiculoVacio"
          | "aplicaFopat"
          | "nitMonitoreoFlota"
          | "nombreTenedor"
          | "cedulaConductorHabitual"
        >
      >
  ): Promise<Vehiculo> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO vehiculos
        (placa, placaRemolque, marca, configuracion, capacidadKg, propietarioNit, fechaVencSoat, fechaVencTecnomecanica,
         codTipoIdTenedor, numIdTenedor, codTipoCarroceria, pesoVehiculoVacio, aplicaFopat, nitMonitoreoFlota,
         nombreTenedor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.placa,
        data.placaRemolque,
        data.marca,
        data.configuracion,
        data.capacidadKg,
        data.propietarioNit,
        fechaMysql(data.fechaVencSoat),
        fechaMysql(data.fechaVencTecnomecanica),
        data.codTipoIdTenedor ?? "N",
        data.numIdTenedor ?? null,
        data.codTipoCarroceria ?? "0",
        data.pesoVehiculoVacio ?? null,
        // Por defecto SI aplica: casi toda la flota de carga supera 10.5 t.
        (data.aplicaFopat ?? true) ? 1 : 0,
        data.nitMonitoreoFlota ?? null,
        data.nombreTenedor ?? null,
      ]
    );
    return (await this.findById(result.insertId))!;
  },
  /**
   * Edita un vehiculo desde el catalogo (incluida la flota: LOPEZ, MYC o
   * TERCERO). Solo cambia los campos enviados (ver actualizarFila).
   */
  async update(id: number, datos: Record<string, unknown>): Promise<Vehiculo | null> {
    await actualizarFila("vehiculos", id, datos, {
      placa: "texto",
      placaRemolque: "texto",
      marca: "texto",
      configuracion: "texto",
      capacidadKg: "numero",
      pesoVehiculoVacio: "numero",
      codTipoCarroceria: "texto",
      propietarioNit: "texto",
      codTipoIdTenedor: "texto",
      numIdTenedor: "texto",
      nombreTenedor: "texto",
      cedulaConductorHabitual: "texto",
      fechaVencSoat: "fecha",
      fechaVencTecnomecanica: "fecha",
      aplicaFopat: "booleano",
      nitMonitoreoFlota: "texto",
      flota: "texto",
      dueno: "texto",
      empresa: "texto",
      visibleTodos: "booleano",
      gpsUrl: "texto",
      gpsUsuario: "texto",
      activo: "booleano",
    });
    return this.findById(id);
  },

  /** Guarda la clave del GPS ya cifrada (null la borra). */
  async fijarClaveGps(id: number, cifrada: string | null): Promise<void> {
    await pool.query("UPDATE vehiculos SET gpsClaveCifrada = ? WHERE id = ?", [cifrada, id]);
  },

  /**
   * Datos para entrar al GPS del vehiculo: link (el del vehiculo o el de su
   * empresa de monitoreo), usuario y clave cifrada, y el nombre del proveedor.
   */
  async accesoGps(id: number): Promise<{
    placa: string;
    proveedor: string | null;
    url: string | null;
    usuario: string | null;
    claveCifrada: string | null;
  } | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT v.placa, v.gpsUrl, v.gpsUsuario, v.gpsClaveCifrada, e.nombre AS proveedor, e.urlPlataforma
         FROM vehiculos v LEFT JOIN empresas_monitoreo e ON e.nit = v.nitMonitoreoFlota
        WHERE v.id = ?`,
      [id]
    );
    const r = rows[0];
    if (!r) return null;
    return {
      placa: r.placa,
      proveedor: r.proveedor ?? null,
      url: r.gpsUrl || r.urlPlataforma || null,
      usuario: r.gpsUsuario ?? null,
      claveCifrada: r.gpsClaveCifrada ?? null,
    };
  },
};

// ---------- Conductores ----------
/** Repositorio de conductores (tabla conductores). */
export const conductores = {
  /**
   * Refresca los datos que el RNDC toma del RUNT (licencia, categoria y
   * vencimiento) de un conductor que ya existe.
   *
   * Es lo que permite reimportar el Maestro de Terceros periodicamente y que
   * las alertas de vencimiento queden al dia sin crear duplicados.
   */
  async actualizarPorCedula(
    cedula: string,
    datos: {
      licencia?: string | null;
      categoriaLicencia?: string | null;
      fechaVencLicencia?: Date | null;
      nombre?: string | null;
    }
  ): Promise<boolean> {
    const campos: string[] = [];
    const valores: unknown[] = [];
    if (datos.licencia !== undefined) {
      campos.push("licencia = ?");
      valores.push(datos.licencia);
    }
    if (datos.categoriaLicencia !== undefined) {
      campos.push("categoriaLicencia = ?");
      valores.push(datos.categoriaLicencia);
    }
    if (datos.fechaVencLicencia !== undefined) {
      campos.push("fechaVencLicencia = ?");
      valores.push(fechaMysql(datos.fechaVencLicencia ?? null));
    }
    if (datos.nombre) {
      campos.push("nombre = ?");
      valores.push(datos.nombre);
    }
    if (campos.length === 0) return false;

    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE conductores SET ${campos.join(", ")} WHERE cedula = ?`,
      [...valores, cedula]
    );
    return res.affectedRows > 0;
  },

  /** Todos los conductores, por nombre. */
  async findMany(): Promise<Conductor[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM conductores ORDER BY nombre");
    return (rows as Conductor[]).map(mapBool);
  },
  /** Un conductor por id, o null. */
  async findById(id: number | null | undefined): Promise<Conductor | null> {
    // Los viajes del portal del RNDC pueden no tener este registro (id null).
    if (!id) return null;
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM conductores WHERE id = ?", [id]);
    const row = rows[0] as Conductor | undefined;
    return row ? mapBool(row) : null;
  },
  /**
   * Crea un conductor (cedula, nombre, licencia y su vencimiento) y lo devuelve.
   * El tipo de identificacion por defecto es C (cedula).
   */
  async create(
    data: Omit<Conductor, "id" | "activo" | "codTipoId"> & Partial<Pick<Conductor, "codTipoId">>
  ): Promise<Conductor> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO conductores (cedula, nombre, licencia, categoriaLicencia, fechaVencLicencia, codTipoId, direccion, ciudad, codMunicipioRndc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.cedula,
        data.nombre,
        data.licencia,
        data.categoriaLicencia,
        fechaMysql(data.fechaVencLicencia),
        data.codTipoId ?? "C",
        data.direccion ?? null,
        data.ciudad ?? null,
        data.codMunicipioRndc ?? null,
      ]
    );
    return (await this.findById(result.insertId))!;
  },
  /** Edita un conductor desde el catalogo: solo los campos enviados. */
  async update(id: number, datos: Record<string, unknown>): Promise<Conductor | null> {
    await actualizarFila("conductores", id, datos, {
      codTipoId: "texto",
      cedula: "texto",
      nombre: "texto",
      licencia: "texto",
      categoriaLicencia: "texto",
      fechaVencLicencia: "fecha",
      direccion: "texto",
      ciudad: "texto",
      codMunicipioRndc: "texto",
      activo: "booleano",
    });
    return this.findById(id);
  },
};

// ---------- Terceros ----------
/**
 * Repositorio de terceros: clientes, remitentes y destinatarios con su sede,
 * municipio y coordenadas (tabla terceros).
 */
export const terceros = {
  /** Todos los terceros (clientes, remitentes, destinatarios), por nombre. */
  async findMany(): Promise<Tercero[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM terceros ORDER BY nombre");
    return (rows as Tercero[]).map(mapTercero);
  },
  /** Un tercero por id, o null. */
  async findById(id: number): Promise<Tercero | null> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM terceros WHERE id = ?", [id]);
    const row = rows[0] as Tercero | undefined;
    return row ? mapTercero(row) : null;
  },
  /**
   * Crea un tercero con su sede, municipio RNDC y coordenadas, y lo devuelve.
   * Por defecto es NIT (N) y sede "0".
   */
  async create(
    data: Omit<
      Tercero,
      "id" | "codTipoId" | "codSede" | "latitud" | "longitud" | "codMunicipioRndc"
    > &
      Partial<
        Pick<Tercero, "codTipoId" | "codSede" | "latitud" | "longitud" | "codMunicipioRndc">
      >
  ): Promise<Tercero> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO terceros (nit, nombre, direccion, ciudad, telefono, rol, codTipoId, codSede, latitud, longitud, codMunicipioRndc, nombreSede)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.nit,
        data.nombre,
        data.direccion,
        data.ciudad,
        data.telefono,
        data.rol,
        data.codTipoId ?? "N",
        data.codSede ?? "0",
        data.latitud ?? null,
        data.longitud ?? null,
        data.codMunicipioRndc ?? null,
        data.nombreSede ?? null,
      ]
    );
    return (await this.findById(result.insertId))!;
  },
  /** Edita un tercero desde el catalogo: solo los campos enviados. */
  async update(id: number, datos: Record<string, unknown>): Promise<Tercero | null> {
    await actualizarFila("terceros", id, datos, {
      codTipoId: "texto",
      nit: "texto",
      nombre: "texto",
      codSede: "texto",
      direccion: "texto",
      ciudad: "texto",
      telefono: "texto",
      codMunicipioRndc: "texto",
      nombreSede: "texto",
      latitud: "numero",
      longitud: "numero",
    });
    return this.findById(id);
  },
};

// ---------- Rutas ----------
/** Repositorio de rutas (tabla en desuso: la ruta sale de la plantilla). */
export const rutas = {
  /** Todas las rutas (tabla en desuso: hoy la ruta sale de la plantilla). */
  async findMany(): Promise<Ruta[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM rutas");
    return rows as Ruta[];
  },
  /** Una ruta por id, o null. */
  async findById(id: number): Promise<Ruta | null> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM rutas WHERE id = ?", [id]);
    return (rows[0] as Ruta) ?? null;
  },
  /** Crea una ruta origen-destino con sus codigos DIVIPOLA y distancia. */
  async create(data: Omit<Ruta, "id" | "codVia"> & Partial<Pick<Ruta, "codVia">>): Promise<Ruta> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO rutas (ciudadOrigen, ciudadDestino, codigoOrigenRndc, codigoDestinoRndc, distanciaKm, codVia)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        data.ciudadOrigen,
        data.ciudadDestino,
        data.codigoOrigenRndc,
        data.codigoDestinoRndc,
        data.distanciaKm,
        data.codVia ?? null,
      ]
    );
    return (await this.findById(result.insertId))!;
  },
};

// ---------- Municipios (DIVIPOLA) ----------

export interface Municipio {
  codigo: string; // 8 digitos: 5 municipio + 3 centro poblado
  nombre: string;
  departamento: string | null;
}

/** Maestro de municipios DIVIPOLA (codigo de 8 digitos y nombre). */
export const municipios = {
  /** Todos los municipios, por nombre. */
  async findMany(): Promise<Municipio[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM municipios ORDER BY nombre"
    );
    return rows as Municipio[];
  },

  /**
   * Busca municipios por parte del nombre o por el comienzo del codigo
   * (para el buscador de municipios). Maximo 'limite' resultados.
   */
  async buscar(texto: string, limite = 20): Promise<Municipio[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM municipios
        WHERE nombre LIKE ? OR codigo LIKE ?
        ORDER BY nombre LIMIT ?`,
      [`%${texto}%`, `${texto}%`, limite]
    );
    return rows as Municipio[];
  },

  /** Inserta en lote. Los codigos repetidos se ignoran. */
  async crearLote(lista: Municipio[]): Promise<number> {
    if (lista.length === 0) return 0;
    // En bloques para no armar una sentencia gigante con los 1.100 municipios.
    let total = 0;
    for (let i = 0; i < lista.length; i += 500) {
      const bloque = lista.slice(i, i + 500);
      const [res] = await pool.query<ResultSetHeader>(
        `INSERT IGNORE INTO municipios (codigo, nombre, departamento) VALUES ${bloque
          .map(() => "(?, ?, ?)")
          .join(", ")}`,
        bloque.flatMap((m) => [m.codigo, m.nombre, m.departamento])
      );
      total += res.affectedRows;
    }
    return total;
  },
};

// ---------- Vias (CODVIA) ----------

export interface Via {
  id: number;
  codVia: string;
  codMunicipioOrigen: string;
  codMunicipioDestino: string;
  descripcion: string;
  /** Minimo de referencia de SICETAC para esta via, si se conoce. */
  valorSicetac: number | null;
  esEstandar: boolean;
  actualizadoEn: Date | null;
}

/**
 * Vias (CODVIA) de cada par origen-destino, como las devuelve SICETAC, con
 * el ultimo piso verificado. Se usan en Despachar para elegir la via.
 */
export const vias = {
  /** Vias disponibles para un par origen-destino. La estandar va primero. */
  async findByRuta(origen: string, destino: string): Promise<Via[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM vias
        WHERE codMunicipioOrigen = ? AND codMunicipioDestino = ?
        ORDER BY esEstandar DESC, descripcion`,
      [origen, destino]
    );
    return (rows as Array<Via & { pisoVerificado?: number }>).map((v) => ({
      ...v,
      esEstandar: !!v.esEstandar,
      // Un piso guardado antes de corregir el filtro no es confiable: se trata
      // como desconocido hasta que SICETAC lo vuelva a dar.
      valorSicetac: v.valorSicetac === null || !v.pisoVerificado ? null : Number(v.valorSicetac),
    }));
  },

  /**
   * Todas las vias guardadas. Un piso guardado antes de corregir el filtro de
   * SICETAC (pisoVerificado = 0) se devuelve como desconocido (null).
   */
  async findMany(): Promise<Via[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM vias ORDER BY codMunicipioOrigen, codMunicipioDestino, descripcion"
    );
    return (rows as Array<Via & { pisoVerificado?: number }>).map((v) => ({
      ...v,
      esEstandar: !!v.esEstandar,
      // Un piso guardado antes de corregir el filtro no es confiable: se trata
      // como desconocido hasta que SICETAC lo vuelva a dar.
      valorSicetac: v.valorSicetac === null || !v.pisoVerificado ? null : Number(v.valorSicetac),
    }));
  },

  /**
   * Crea o actualiza una via. Se reemplaza la descripcion y el valor de
   * SICETAC porque ambos cambian cuando el Ministerio actualiza las tarifas.
   */
  async guardar(v: Omit<Via, "id" | "actualizadoEn">): Promise<void> {
    await pool.query(
      `INSERT INTO vias
         (codVia, codMunicipioOrigen, codMunicipioDestino, descripcion, valorSicetac, esEstandar, actualizadoEn, pisoVerificado)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE
         descripcion = VALUES(descripcion),
         valorSicetac = VALUES(valorSicetac),
         pisoVerificado = 1,
         esEstandar = VALUES(esEstandar),
         actualizadoEn = VALUES(actualizadoEn)`,
      [
        v.codVia,
        v.codMunicipioOrigen,
        v.codMunicipioDestino,
        v.descripcion,
        v.valorSicetac,
        v.esEstandar ? 1 : 0,
        fechaMysql(new Date()),
      ]
    );
  },
};

// ---------- Empresas de monitoreo de flota ----------

export interface EmpresaMonitoreo {
  id: number;
  /** Lo que viaja en NITMONITOREOFLOTA. */
  nit: string;
  nombre: string;
  activa: boolean;
  /** Link de la plataforma GPS del proveedor (lo usan sus vehiculos sin link propio). */
  urlPlataforma?: string | null;
}

/**
 * Empresas de monitoreo de flota (proveedores de GPS) registradas en el
 * RNDC. El manifiesto lleva el NIT de la del vehiculo (NITMONITOREOFLOTA).
 */
export const empresasMonitoreo = {
  /** Las empresas de monitoreo activas, por nombre. */
  async findMany(): Promise<EmpresaMonitoreo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM empresas_monitoreo WHERE activa = 1 ORDER BY nombre"
    );
    return (rows as EmpresaMonitoreo[]).map((e) => ({ ...e, activa: !!e.activa }));
  },

  /** Una empresa de monitoreo por NIT (activa o no), o null. */
  async findByNit(nit: string): Promise<EmpresaMonitoreo | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM empresas_monitoreo WHERE nit = ?",
      [nit]
    );
    const row = rows[0] as EmpresaMonitoreo | undefined;
    return row ? { ...row, activa: !!row.activa } : null;
  },

  /** Crea o renombra por NIT. El nombre puede cambiar; el NIT es la llave. */
  async guardar(nit: string, nombre: string, urlPlataforma: string | null = null): Promise<void> {
    await pool.query(
      `INSERT INTO empresas_monitoreo (nit, nombre, urlPlataforma) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE nombre = VALUES(nombre), activa = 1,
                               urlPlataforma = COALESCE(VALUES(urlPlataforma), urlPlataforma)`,
      [nit, nombre, urlPlataforma]
    );
  },

  /** Cambia NIT, nombre y/o link de la plataforma y la devuelve. */
  async update(
    id: number,
    datos: { nit?: string; nombre?: string; urlPlataforma?: string | null }
  ): Promise<EmpresaMonitoreo | null> {
    await actualizarFila("empresas_monitoreo", id, datos, { nit: "texto", nombre: "texto", urlPlataforma: "texto" });
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM empresas_monitoreo WHERE id = ?", [id]);
    const row = rows[0] as EmpresaMonitoreo | undefined;
    return row ? { ...row, activa: !!row.activa } : null;
  },

  /** Desactiva una empresa de monitoreo (no se borra: viajes viejos la usan). */
  async desactivar(id: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      "UPDATE empresas_monitoreo SET activa = 0 WHERE id = ?",
      [id]
    );
    return res.affectedRows > 0;
  },
};

// ---------- Parametros de la empresa ----------

/**
 * Datos que cambian una vez al ano o casi nunca. Viven en una fila unica en vez
 * de repetirse en cada plantilla: la poliza de carga es la misma para toda la
 * mercancia, propia o de terceros, y el FOPAT aplica a toda la flota.
 */
export interface ParametrosEmpresa {
  tomadorPolizaCarga: string;
  numeroPolizaTransporte: string | null;
  companiaSeguro: string | null;
  fechaVencimientoPolizaCarga: Date | null;
  /** Si toda la flota supera 10.5 t, el manifiesto siempre lleva FOPAT. */
  aplicaFopat: boolean;
  /** Tarifa por defecto de retencion en la fuente (0.01 = 1%). */
  tarifaRetencionFuente: number;
  actualizadoEn: Date | null;
}

/**
 * Parametros de la empresa (una sola fila, id = 1): poliza de carga,
 * tomador, aseguradora, etc. Se usan en cada remesa.
 */
export const parametros = {
  /** Lee los parametros de la empresa con valores por defecto para lo que falte. */
  async obtener(): Promise<ParametrosEmpresa> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM parametros_empresa WHERE id = 1"
    );
    const row = rows[0] as any;
    return {
      tomadorPolizaCarga: row?.tomadorPolizaCarga ?? "Empresa Transporte",
      numeroPolizaTransporte: row?.numeroPolizaTransporte ?? null,
      companiaSeguro: row?.companiaSeguro ?? null,
      fechaVencimientoPolizaCarga: row?.fechaVencimientoPolizaCarga ?? null,
      aplicaFopat: !!(row?.aplicaFopat ?? 1),
      tarifaRetencionFuente: Number(row?.tarifaRetencionFuente ?? 0.01),
      actualizadoEn: row?.actualizadoEn ?? null,
    };
  },

  /**
   * Guarda los parametros: mezcla lo actual con lo enviado (lo que no viene no
   * cambia), actualiza la fila 1 con la fecha de actualizacion y devuelve lo
   * guardado.
   */
  async guardar(data: Partial<ParametrosEmpresa>): Promise<ParametrosEmpresa> {
    const actual = await this.obtener();
    // El spread copia tambien las llaves con valor undefined y pisaria lo
    // actual: se descartan, para que "no vino" signifique "no cambiar".
    const definidos = Object.fromEntries(
      Object.entries(data).filter(([, v]) => v !== undefined)
    ) as Partial<ParametrosEmpresa>;
    const nuevo = { ...actual, ...definidos };
    await pool.query(
      `UPDATE parametros_empresa SET
         tomadorPolizaCarga = ?, numeroPolizaTransporte = ?, companiaSeguro = ?,
         fechaVencimientoPolizaCarga = ?, aplicaFopat = ?, tarifaRetencionFuente = ?,
         actualizadoEn = ?
       WHERE id = 1`,
      [
        nuevo.tomadorPolizaCarga,
        nuevo.numeroPolizaTransporte,
        nuevo.companiaSeguro,
        fechaMysql(nuevo.fechaVencimientoPolizaCarga),
        nuevo.aplicaFopat ? 1 : 0,
        nuevo.tarifaRetencionFuente,
        fechaMysql(new Date()),
      ]
    );
    return this.obtener();
  },

  /**
   * Avisa si la poliza esta vencida o por vencerse. No bloquea nada: es un
   * recordatorio para que no se pase la renovacion anual.
   */
  async revisarVigenciaPoliza(diasAviso = 30): Promise<string | null> {
    const p = await this.obtener();
    if (!p.fechaVencimientoPolizaCarga) return null;
    const dias = Math.ceil(
      (new Date(p.fechaVencimientoPolizaCarga).getTime() - Date.now()) / 86_400_000
    );
    if (dias < 0) {
      return `La poliza de carga de la empresa vencio hace ${Math.abs(dias)} dia(s).`;
    }
    if (dias <= diasAviso) {
      return `La poliza de carga de la empresa vence en ${dias} dia(s).`;
    }
    return null;
  },
};

// ---------- Plantillas de viaje ----------

/** Campos sin los cuales una plantilla no tiene sentido. El resto tiene default. */
type CamposObligatoriosPlantilla =
  | "nombre"
  | "contratanteId"
  | "remitenteId"
  | "destinatarioId";

export type NuevaPlantilla = Pick<PlantillaViaje, CamposObligatoriosPlantilla> &
  Partial<Omit<PlantillaViaje, "id" | "activa" | CamposObligatoriosPlantilla>>;

/**
 * Nombres legibles del origen y destino de la ruta de una plantilla (alias
 * mo/md y co/cd).
 *
 * Primero el catalogo de municipios; si no se ha importado, la ciudad de algun
 * tercero en ese municipio, que es lo que se mostraba cuando la ruta salia de
 * los terceros. El codigo queda como ultimo recurso en el COALESCE.
 */
const JOIN_NOMBRES_RUTA = `
  LEFT JOIN municipios mo ON mo.codigo = p.municipioOrigen
  LEFT JOIN municipios md ON md.codigo = p.municipioDestino
  LEFT JOIN (SELECT codMunicipioRndc, MAX(ciudad) AS ciudad FROM terceros GROUP BY codMunicipioRndc) co
         ON co.codMunicipioRndc = p.municipioOrigen
  LEFT JOIN (SELECT codMunicipioRndc, MAX(ciudad) AS ciudad FROM terceros GROUP BY codMunicipioRndc) cd
         ON cd.codMunicipioRndc = p.municipioDestino`;

/**
 * Columnas que se escriben al crear o editar una plantilla, con su valor.
 *
 * El INSERT y el UPDATE se arman desde esta misma lista, asi columnas,
 * placeholders y valores cuadran por construccion. Un INSERT con mas `?` que
 * valores ya tumbo el servidor una vez; escribirlos a mano en paralelo es
 * justo lo que lo permitio.
 *
 * fleteActualizadoEn no esta aqui: depende de si la tarifa cambio, y eso solo
 * lo sabe quien llama.
 */
function columnasPlantilla(data: NuevaPlantilla): Array<[columna: string, valor: unknown]> {
  return [
    ["nombre", data.nombre],
    ["contratanteId", data.contratanteId],
    ["remitenteId", data.remitenteId],
    ["destinatarioId", data.destinatarioId],
    ["municipioOrigen", data.municipioOrigen ?? null],
    ["municipioDestino", data.municipioDestino ?? null],
    ["tipoMercancia", data.tipoMercancia ?? null],
    ["valorFleteBase", data.valorFleteBase ?? null],
    ["observaciones", data.observaciones ?? null],
    ["tipoOperacionRemesa", data.tipoOperacionRemesa ?? "G"],
    ["tipoManifiesto", data.tipoManifiesto ?? "G"],
    ["codMunicipioIntermedio", data.codMunicipioIntermedio ?? null],
    // Esta empresa solo mueve carga general.
    ["codNaturalezaCarga", data.codNaturalezaCarga ?? "1"],
    ["codUnidadMedida", data.codUnidadMedida ?? "1"],
    // 15 = Granel solido, la carga habitual (ver TIPOS_EMPAQUE en builders.ts).
    ["codTipoEmpaque", data.codTipoEmpaque ?? "15"],
    ["codMercancia", data.codMercancia ?? null],
    ["subpartidaCode", data.subpartidaCode ?? null],
    ["codigoArancelCode", data.codigoArancelCode ?? null],
    ["empaquePrimario", data.empaquePrimario ?? null],
    ["unidadMedidaProducto", data.unidadMedidaProducto ?? "KGM"],
    ["horasPactoCargue", data.horasPactoCargue ?? 1],
    ["minutosPactoCargue", data.minutosPactoCargue ?? 0],
    ["horasPactoDescargue", data.horasPactoDescargue ?? 1],
    ["minutosPactoDescargue", data.minutosPactoDescargue ?? 0],
    ["retencionIcaManifiesto", data.retencionIcaManifiesto ?? 0],
    // Si no se informa aparte, el factor de cargue es el mismo del manifiesto.
    ["factorIcaCargue", data.factorIcaCargue ?? data.retencionIcaManifiesto ?? 0],
    ["tarifaRetencionFuente", data.tarifaRetencionFuente ?? 0.01],
    ["titularEsRegimenSimple", (data.titularEsRegimenSimple ?? false) ? 1 : 0],
    ["codResponsablePagoCargue", data.codResponsablePagoCargue ?? "R"],
    ["codResponsablePagoDescargue", data.codResponsablePagoDescargue ?? "D"],
    ["aceptacionElectronica", data.aceptacionElectronica ?? "NO"],
    ["codMunicipioPagoSaldo", data.codMunicipioPagoSaldo ?? null],
    ["tomadorPolizaCarga", data.tomadorPolizaCarga ?? "Empresa Transporte"],
    ["numeroPolizaTransporte", data.numeroPolizaTransporte ?? null],
    ["companiaSeguro", data.companiaSeguro ?? null],
    ["fechaVencimientoPolizaCarga", fechaMysql(data.fechaVencimientoPolizaCarga ?? null)],
  ];
}

/**
 * Plantillas de viaje: cliente, remitente, destinatario, mercancia, tiempos
 * pactados y valores. Cada remesa de un despacho sale de una plantilla.
 */
export const plantillas = {
  /**
   * "Elimina" una plantilla. En realidad la desactiva (activa = 0): el
   * historial de viajes y remesas la referencia por id, asi que borrarla de
   * verdad rompería esos registros. findMany ya filtra por activa = 1, asi
   * que desaparece de la lista y de los selectores sin perder el historial.
   */
  async desactivar(id: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      "UPDATE plantillas_viaje SET activa = 0 WHERE id = ?",
      [id]
    );
    return res.affectedRows > 0;
  },

  /** Las plantillas activas, cada una con sus terceros. */
  async findMany(): Promise<PlantillaViajeConRelaciones[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM plantillas_viaje WHERE activa = 1");
    return Promise.all((rows as PlantillaViaje[]).map((p) => this.conRelaciones(p)));
  },
  /** Una plantilla (activa o no) con sus relaciones, o null. */
  async findById(id: number | null | undefined): Promise<PlantillaViajeConRelaciones | null> {
    // Los viajes del portal del RNDC pueden no tener este registro (id null).
    if (!id) return null;
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM plantillas_viaje WHERE id = ?", [id]);
    const row = rows[0] as PlantillaViaje | undefined;
    return row ? this.conRelaciones(row) : null;
  },
  /**
   * Ruta con la que se guarda una plantilla.
   *
   * Lo que llegue explicito manda. Lo que falte se precarga con el municipio
   * del remitente (origen) y del destinatario (destino), que es lo que el
   * despachador usaria en el caso normal. Puede devolver null si el tercero
   * tampoco tiene municipio: quien llama decide si eso es un error.
   */
  async resolverRuta(
    remitenteId: number,
    destinatarioId: number,
    municipioOrigen?: string | null,
    municipioDestino?: string | null
  ): Promise<{ municipioOrigen: string | null; municipioDestino: string | null }> {
    const limpio = (c?: string | null) => (c ? String(c).replace(/\D/g, "") || null : null);
    let origen = limpio(municipioOrigen);
    let destino = limpio(municipioDestino);
    if (!origen) origen = limpio((await terceros.findById(remitenteId))?.codMunicipioRndc);
    if (!destino) destino = limpio((await terceros.findById(destinatarioId))?.codMunicipioRndc);
    return { municipioOrigen: origen, municipioDestino: destino };
  },

  /**
   * Plantillas cuya ruta coincide con un par de municipios.
   *
   * El cruce va contra la ruta explicita de la plantilla, que es la misma con
   * la que se consultan las vias y el piso de SICETAC. Asi lo que se actualiza
   * es exactamente lo que se va a despachar por esa ruta.
   */
  async buscarPorRuta(
    codMunicipioOrigen: string,
    codMunicipioDestino: string
  ): Promise<Array<PlantillaViaje & { municipioCargue: string; municipioDescargue: string }>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT p.*,
              COALESCE(mo.nombre, co.ciudad, p.municipioOrigen) AS municipioCargue,
              COALESCE(md.nombre, cd.ciudad, p.municipioDestino) AS municipioDescargue
         FROM plantillas_viaje p
         ${JOIN_NOMBRES_RUTA}
        WHERE p.activa = 1
          AND p.municipioOrigen = ?
          AND p.municipioDestino = ?
        ORDER BY p.nombre`,
      [codMunicipioOrigen, codMunicipioDestino]
    );
    return rows as any[];
  },

  /**
   * Actualiza la tarifa base de todas las plantillas de una ruta.
   *
   * Pensado para cuando cambia SICETAC: en vez de entrar plantilla por
   * plantilla, se corrige la ruta completa de una sola vez.
   */
  async actualizarFletePorRuta(
    codMunicipioOrigen: string,
    codMunicipioDestino: string,
    valorFleteBase: number
  ): Promise<number> {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE plantillas_viaje p
          SET p.valorFleteBase = ?, p.fleteActualizadoEn = ?
        WHERE p.activa = 1
          AND p.municipioOrigen = ?
          AND p.municipioDestino = ?`,
      [valorFleteBase, fechaMysql(new Date()), codMunicipioOrigen, codMunicipioDestino]
    );
    return res.affectedRows;
  },

  /**
   * Rutas distintas que hoy existen entre las plantillas activas, con cuantas
   * plantillas tiene cada una y el rango de tarifas. Es el punto de partida
   * para actualizar: muestra donde hay tarifas dispares en la misma ruta.
   */
  async rutasConTarifas(): Promise<
    Array<{
      codMunicipioOrigen: string;
      codMunicipioDestino: string;
      municipioOrigen: string;
      municipioDestino: string;
      plantillas: number;
      fleteMinimo: number | null;
      fleteMaximo: number | null;
      sinTarifa: number;
      ultimaActualizacion: Date | null;
    }>
  > {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT p.municipioOrigen AS codMunicipioOrigen,
              p.municipioDestino AS codMunicipioDestino,
              COALESCE(MAX(mo.nombre), MAX(co.ciudad), p.municipioOrigen) AS municipioOrigen,
              COALESCE(MAX(md.nombre), MAX(cd.ciudad), p.municipioDestino) AS municipioDestino,
              COUNT(*) AS plantillas,
              MIN(p.valorFleteBase) AS fleteMinimo,
              MAX(p.valorFleteBase) AS fleteMaximo,
              SUM(CASE WHEN p.valorFleteBase IS NULL THEN 1 ELSE 0 END) AS sinTarifa,
              MAX(p.fleteActualizadoEn) AS ultimaActualizacion
         FROM plantillas_viaje p
         ${JOIN_NOMBRES_RUTA}
        WHERE p.activa = 1
          AND p.municipioOrigen IS NOT NULL
          AND p.municipioDestino IS NOT NULL
        GROUP BY p.municipioOrigen, p.municipioDestino
        ORDER BY plantillas DESC`
    );
    return (rows as any[]).map((r) => ({
      ...r,
      plantillas: Number(r.plantillas),
      fleteMinimo: r.fleteMinimo === null ? null : Number(r.fleteMinimo),
      fleteMaximo: r.fleteMaximo === null ? null : Number(r.fleteMaximo),
      sinTarifa: Number(r.sinTarifa),
    }));
  },

  /**
   * Completa una plantilla con sus terceros (contratante, remitente y
   * destinatario), consultados en paralelo.
   */
  async conRelaciones(p: PlantillaViaje): Promise<PlantillaViajeConRelaciones> {
    const [contratante, remitente, destinatario] = await Promise.all([
      terceros.findById(p.contratanteId),
      terceros.findById(p.remitenteId),
      terceros.findById(p.destinatarioId),
    ]);
    return {
      ...p,
      activa: !!(p as any).activa,
      titularEsRegimenSimple: !!p.titularEsRegimenSimple,
      contratante: contratante!,
      remitente: remitente!,
      destinatario: destinatario!,
    };
  },
  /**
   * Crea una plantilla. Si no viene la ruta (origen y destino), se deduce del
   * municipio del remitente y del destinatario, como en el formulario.
   */
  async create(data: NuevaPlantilla): Promise<PlantillaViaje> {
    // Red de seguridad para quien no mande la ruta (seed, cargas masivas): se
    // precarga igual que en el formulario, desde el remitente y el destinatario.
    const ruta = await this.resolverRuta(
      data.remitenteId,
      data.destinatarioId,
      data.municipioOrigen,
      data.municipioDestino
    );
    const columnas = columnasPlantilla({ ...data, ...ruta });
    columnas.push(["fleteActualizadoEn", data.valorFleteBase ? fechaMysql(new Date()) : null]);

    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO plantillas_viaje (${columnas.map(([c]) => c).join(", ")})
       VALUES (${columnas.map(() => "?").join(", ")})`,
      columnas.map(([, v]) => v)
    );
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM plantillas_viaje WHERE id = ?", [
      result.insertId,
    ]);
    return rows[0] as PlantillaViaje;
  },

  /**
   * Reemplaza los datos de una plantilla existente.
   *
   * Los viajes ya despachados no cambian: el XML que se envio al RNDC quedo
   * registrado con los valores de ese momento. Esto solo afecta lo que se
   * despache de aqui en adelante.
   */
  async update(id: number, data: NuevaPlantilla): Promise<PlantillaViaje | null> {
    const [actuales] = await pool.query<RowDataPacket[]>(
      "SELECT valorFleteBase FROM plantillas_viaje WHERE id = ?",
      [id]
    );
    const actual = actuales[0] as Pick<PlantillaViaje, "valorFleteBase"> | undefined;
    if (!actual) return null;

    const columnas = columnasPlantilla(data);
    // La fecha de la tarifa solo se mueve si la tarifa cambio: es la que dice
    // que plantillas quedaron rezagadas tras un cambio de SICETAC.
    const fleteNuevo = data.valorFleteBase ?? null;
    const fleteAnterior = actual.valorFleteBase === null ? null : Number(actual.valorFleteBase);
    if (fleteNuevo !== fleteAnterior) {
      columnas.push(["fleteActualizadoEn", fleteNuevo ? fechaMysql(new Date()) : null]);
    }

    await pool.query(
      `UPDATE plantillas_viaje SET ${columnas.map(([c]) => `${c} = ?`).join(", ")} WHERE id = ?`,
      [...columnas.map(([, v]) => v), id]
    );
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM plantillas_viaje WHERE id = ?", [id]);
    return rows[0] as PlantillaViaje;
  },
};

// ---------- Remesas de un viaje ----------

/**
 * Una remesa concreta dentro de un viaje. Un manifiesto general lleva una;
 * uno multiparada, hasta cinco.
 */
export interface ViajeRemesa {
  id: number;
  viajeId: number;
  /** null en las remesas expedidas en el portal del RNDC. */
  plantillaId: number | null;
  /** Partes y mercancia de una remesa del portal (las del TMS salen de la plantilla). */
  propietarioTipoId?: string | null;
  propietarioNit?: string | null;
  propietarioSede?: string | null;
  remitenteTipoId?: string | null;
  remitenteNit?: string | null;
  remitenteSede?: string | null;
  destinatarioTipoId?: string | null;
  destinatarioNit?: string | null;
  destinatarioSede?: string | null;
  producto?: string | null;
  codMercancia?: string | null;
  /** Radicado del cumplido inicial del GPS (proceso 45), si existe. */
  radicadoCumplidoInicial?: string | null;
  orden: number;
  consecutivoRemesa: string | null;
  numeroRemesaRndc: string | null;
  pesoReal: number | null;
  cantidadReal: number | null;
  fechaHoraCargue: Date;
  fechaHoraDescargue: Date;
  ordenServicioGenerador: string | null;
  /** Parte del flete que corresponde a esta remesa, para ponderar el ICA. */
  valorFleteRemesa: number | null;
  /** Tiempos pactados de esta remesa si se cambiaron al despachar (null = los de la plantilla). */
  horasPactoCargue?: number | null;
  minutosPactoCargue?: number | null;
  horasPactoDescargue?: number | null;
  minutosPactoDescargue?: number | null;
  /** Remesa del complete de Cartones America (no cuenta para el reconocido de 4 clientes). */
  esComplete?: number | boolean;
  estado: string; // PENDIENTE | CREADA | CUMPLIENDO | CUMPLIDA | ERROR | ANULADA
  mensajeError: string | null;
  /** Cumplido (proceso 5): kilos entregados, entradas reales y radicado. */
  cantidadEntregada: number | null;
  entradaCargue: Date | null;
  entradaDescargue: Date | null;
  llegadaCargue: Date | null;
  salidaCargue: Date | null;
  llegadaDescargue: Date | null;
  salidaDescargue: Date | null;
  radicadoAnulacionCumplidoRemesa: string | null;
  radicadoCumplido: string | null;
  fechaCumplido: Date | null;
  cumplidoPorId: number | null;
  /** Radicado de la anulacion del cumplido inicial (proceso 54), si se hizo. */
  radicadoAnulacionCumplido: string | null;
  /** Radicado de la anulacion de la remesa (proceso 9). */
  radicadoAnulacion: string | null;
}

export interface NuevaViajeRemesa {
  plantillaId: number;
  orden: number;
  pesoReal: number | null;
  cantidadReal: number | null;
  fechaHoraCargue: Date;
  fechaHoraDescargue: Date;
  ordenServicioGenerador?: string | null;
  valorFleteRemesa?: number | null;
  /** Tiempos pactados si se cambiaron al despachar (null = los de la plantilla). */
  horasPactoCargue?: number | null;
  minutosPactoCargue?: number | null;
  horasPactoDescargue?: number | null;
  minutosPactoDescargue?: number | null;
  /** Consecutivo ya calculado a partir del numero base del viaje. */
  consecutivoRemesa?: string | null;
  /** Remesa del complete de Cartones America (no cuenta para el reconocido de 4 clientes). */
  esComplete?: boolean;
}

/** Tiempos pactados de cargue y descargue de una remesa. */
export interface PactoRemesa {
  horasPactoCargue: number;
  minutosPactoCargue: number;
  horasPactoDescargue: number;
  minutosPactoDescargue: number;
}

/**
 * Tiempos pactados de una remesa: los que se escribieron al despachar (cuando
 * cargan o descargan mas rapido) o, si no, los de su plantilla.
 */
export function pactoDeRemesa(
  fila: Partial<Pick<ViajeRemesa, keyof PactoRemesa>> | null | undefined,
  plantilla: PactoRemesa | null | undefined,
): PactoRemesa {
  const de = (k: keyof PactoRemesa, defecto: number) => {
    const v = fila?.[k];
    return v === null || v === undefined ? (plantilla?.[k] ?? defecto) : Number(v);
  };
  return {
    horasPactoCargue: de("horasPactoCargue", 1),
    minutosPactoCargue: de("minutosPactoCargue", 0),
    horasPactoDescargue: de("horasPactoDescargue", 1),
    minutosPactoDescargue: de("minutosPactoDescargue", 0),
  };
}

/**
 * Tiempos pactados que llegan del despacho para una remesa: numeros enteros
 * (horas 0 a 99, minutos 0 a 59) o null si no se escribieron.
 */
export function pactoDeEntrada(r: Record<string, unknown>): Record<keyof PactoRemesa, number | null> {
  const num = (v: unknown, max: number) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Math.trunc(Number(v));
    return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
  };
  return {
    horasPactoCargue: num(r.horasPactoCargue, 99),
    minutosPactoCargue: num(r.minutosPactoCargue, 59),
    horasPactoDescargue: num(r.horasPactoDescargue, 99),
    minutosPactoDescargue: num(r.minutosPactoDescargue, 59),
  };
}

/**
 * Remesas de cada viaje (tabla viaje_remesas): una por plantilla, con su
 * consecutivo, radicado, estado y los datos de su cumplido.
 */
export const viajeRemesas = {
  /** Una remesa por id, o null. */
  async findById(id: number): Promise<ViajeRemesa | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM viaje_remesas WHERE id = ?",
      [id]
    );
    return (rows[0] as ViajeRemesa) ?? null;
  },

  /** Las remesas de un viaje, en orden (la 1 es la principal). */
  async findByViaje(viajeId: number): Promise<ViajeRemesa[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT * FROM viaje_remesas WHERE viajeId = ? ORDER BY orden",
      [viajeId]
    );
    return rows as ViajeRemesa[];
  },

  /**
   * Crea las remesas de un viaje y les asigna su consecutivo.
   *
   * El consecutivo sale del id de la propia fila, no del id del viaje: con
   * varias remesas por viaje, usar el id del viaje las repetiria, y el RNDC
   * rechaza consecutivos duplicados dentro de la empresa.
   */
  async crearParaViaje(viajeId: number, remesas: NuevaViajeRemesa[]): Promise<ViajeRemesa[]> {
    for (const r of remesas) {
      const [result] = await pool.query<ResultSetHeader>(
        `INSERT INTO viaje_remesas
          (viajeId, plantillaId, orden, pesoReal, cantidadReal, fechaHoraCargue,
           fechaHoraDescargue, ordenServicioGenerador, valorFleteRemesa,
           horasPactoCargue, minutosPactoCargue, horasPactoDescargue, minutosPactoDescargue, esComplete)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          viajeId,
          r.plantillaId,
          r.orden,
          r.pesoReal,
          r.cantidadReal,
          fechaMysql(r.fechaHoraCargue),
          fechaMysql(r.fechaHoraDescargue),
          r.ordenServicioGenerador ?? null,
          r.valorFleteRemesa ?? null,
          r.horasPactoCargue ?? null,
          r.minutosPactoCargue ?? null,
          r.horasPactoDescargue ?? null,
          r.minutosPactoDescargue ?? null,
          r.esComplete ? 1 : 0,
        ]
      );
      // El consecutivo viene calculado desde el numero base del viaje
      // (00006692, 00006692A...), no del id interno: la empresa numera por
      // viaje y el manifiesto comparte el mismo numero.
      if (r.consecutivoRemesa) {
        await pool.query("UPDATE viaje_remesas SET consecutivoRemesa = ? WHERE id = ?", [
          r.consecutivoRemesa,
          result.insertId,
        ]);
      }
    }
    return this.findByViaje(viajeId);
  },

  /**
   * Borra las remesas de un viaje. Solo para reemplazarlas en un reintento
   * cuando NINGUNA existe en el RNDC (lo verifica la ruta de reintento).
   */
  async borrarDeViaje(viajeId: number): Promise<void> {
    await pool.query("DELETE FROM viaje_remesas WHERE viajeId = ? AND estado <> 'CREADA'", [viajeId]);
  },

  /**
   * Pasa la remesa a `nuevoEstado` solo si esta en uno de los permitidos, en
   * una sola sentencia: es el candado contra el doble clic al cumplir.
   */
  async tomarConEstado(id: number, permitidos: string[], nuevoEstado: string): Promise<boolean> {
    const [r] = await pool.query<ResultSetHeader>(
      `UPDATE viaje_remesas SET estado = ? WHERE id = ? AND estado IN (?)`,
      [nuevoEstado, id, permitidos]
    );
    return r.affectedRows === 1;
  },

  /** Actualiza solo los campos enviados de una remesa. */
  async update(id: number, data: Partial<Omit<ViajeRemesa, "id">>): Promise<void> {
    const campos = Object.keys(data);
    if (campos.length === 0) return;
    const sets = campos.map((c) => `${c} = ?`).join(", ");
    const valores = campos.map((c) => (data as any)[c]);
    await pool.query(`UPDATE viaje_remesas SET ${sets} WHERE id = ?`, [...valores, id]);
  },
};

// ---------- Viajes ----------
/**
 * Repositorio de viajes (tabla viajes): cada viaje es un manifiesto con su
 * estado, radicados, valores y quien lo creo, cumplio o anulo.
 */
export const viajes = {
  /** Un viaje por id (con nombres de quien lo creo, cumplio o anulo), o null. */
  async findById(id: number): Promise<Viaje | null> {
    const [rows] = await pool.query<RowDataPacket[]>(`${SELECT_VIAJES} WHERE v.id = ?`, [id]);
    const row = rows[0] as Viaje | undefined;
    return row ? mapViaje(row) : null;
  },
  /** Los ultimos 'limit' viajes, del mas reciente al mas antiguo. */
  async findMany(limit = 100): Promise<Viaje[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `${SELECT_VIAJES} ORDER BY v.fechaCreacion DESC LIMIT ?`,
      [limit]
    );
    return (rows as Viaje[]).map(mapViaje);
  },

  /**
   * Marca uno o varios viajes como incluidos en un pago de FOPAT a la DIAN.
   * El pago es mensual y agrupado, asi que se marca por lote.
   */
  async marcarFopatPagado(ids: number[], fechaPago: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE viajes SET fopatPagado = 1, fechaPagoFopat = ?
        WHERE id IN (${ids.map(() => "?").join(",")})`,
      [fechaMysql(fechaPago), ...ids]
    );
    return res.affectedRows;
  },

  /**
   * FOPAT causado y pendiente de pago, agrupado por mes de expedicion.
   * Es el insumo para la declaracion mensual a la DIAN.
   */
  async resumenFopat(): Promise<
    Array<{ mes: string; manifiestos: number; causado: number; pendiente: number }>
  > {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(fechaHoraCargue, '%Y-%m') AS mes,
              COUNT(*) AS manifiestos,
              COALESCE(SUM(retencionFopat), 0) AS causado,
              COALESCE(SUM(CASE WHEN fopatPagado = 0 THEN retencionFopat ELSE 0 END), 0) AS pendiente
         FROM viajes
        WHERE estado IN ('CONFIRMADO', 'CUMPLIDO') AND retencionFopat IS NOT NULL
        GROUP BY mes
        ORDER BY mes DESC`
    );
    return (rows as any[]).map((r) => ({
      mes: r.mes,
      manifiestos: Number(r.manifiestos),
      causado: Number(r.causado),
      pendiente: Number(r.pendiente),
    }));
  },

  /**
   * Todos los consecutivos ya usados, de manifiestos y de remesas.
   *
   * El RNDC no permite repetirlos dentro de la empresa, y el rechazo llega
   * despues de haber creado las remesas. Sale mas barato comprobarlo aqui.
   */
  async consecutivosUsados(): Promise<Set<string>> {
    const [manifiestos] = await pool.query<RowDataPacket[]>(
      "SELECT consecutivoManifiesto AS c FROM viajes WHERE consecutivoManifiesto IS NOT NULL"
    );
    const [remesas] = await pool.query<RowDataPacket[]>(
      "SELECT consecutivoRemesa AS c FROM viaje_remesas WHERE consecutivoRemesa IS NOT NULL"
    );
    const usados = new Set<string>();
    for (const fila of [...(manifiestos as any[]), ...(remesas as any[])]) {
      if (fila.c) usados.add(String(fila.c).toUpperCase());
    }
    return usados;
  },

  /** Ultimo numero base usado, para sugerir el siguiente. */
  async ultimoConsecutivo(): Promise<string | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT consecutivoManifiesto AS c FROM viajes
        WHERE consecutivoManifiesto IS NOT NULL
        ORDER BY CAST(REGEXP_REPLACE(consecutivoManifiesto, '[^0-9]', '') AS UNSIGNED) DESC
        LIMIT 1`
    );
    return (rows[0] as any)?.c ?? null;
  },

  /**
   * Cuenta los manifiestos ya expedidos para un vehiculo en una fecha de
   * expedicion. El RNDC no permite mas de 10 por placa y dia (salvo los
   * municipales), asi que conviene saberlo antes de intentar el numero 11.
   *
   * Solo cuenta los que llegaron al RNDC: los que fallaron antes de enviarse
   * no ocupan cupo alla.
   */
  /**
   * Manifiestos de la placa en ese dia. `excluirViajeId` evita que un viaje
   * que se esta reintentando (en MANIFIESTO_ERROR) se cuente a si mismo.
   */
  async contarPorVehiculoYFecha(vehiculoId: number, fecha: Date, excluirViajeId = 0): Promise<number> {
    const dia = fecha.toISOString().slice(0, 10);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM viajes
        WHERE vehiculoId = ?
          AND DATE(fechaHoraCargue) = ?
          AND estado IN ('CONFIRMADO', 'CUMPLIDO', 'MANIFIESTO_ERROR')
          AND id <> ?`,
      [vehiculoId, dia, excluirViajeId]
    );
    return Number((rows[0] as any).total ?? 0);
  },

  /**
   * Remolque y conductor mas usados por un vehiculo en sus viajes con
   * manifiesto (confirmados o anulados despues). A igual cantidad, gana el
   * mas reciente. Mira los ultimos `limite` viajes.
   */
  async habitualesDeVehiculo(
    vehiculoId: number,
    limite = 20
  ): Promise<{
    remolque: { id: number; veces: number } | null;
    conductor: { id: number; veces: number } | null;
    viajes: number;
  }> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT remolqueId, conductorId FROM viajes
        WHERE vehiculoId = ? AND numeroManifiestoRndc IS NOT NULL
        ORDER BY fechaCreacion DESC LIMIT ?`,
      [vehiculoId, limite]
    );
    const masUsado = (ids: Array<number | null>) => {
      const cuenta = new Map<number, number>();
      for (const id of ids) if (id) cuenta.set(id, (cuenta.get(id) ?? 0) + 1);
      let mejor: { id: number; veces: number } | null = null;
      // Se recorre del mas reciente al mas viejo: con empate se queda el primero.
      for (const id of ids) {
        if (!id) continue;
        const veces = cuenta.get(id)!;
        if (!mejor || veces > mejor.veces) mejor = { id, veces };
      }
      return mejor;
    };
    const filas = rows as Array<{ remolqueId: number | null; conductorId: number | null }>;
    return {
      remolque: masUsado(filas.map((f) => f.remolqueId)),
      conductor: masUsado(filas.map((f) => f.conductorId)),
      viajes: filas.length,
    };
  },

  /**
   * Toma el viaje para reintentarlo solo si sigue en un estado reintentable.
   * Es un UPDATE condicional (atomico): si llegan dos reintentos a la vez (doble
   * clic), solo uno lo consigue y el otro no reenvia remesas al RNDC.
   */
  async tomarParaReintento(id: number, estadosPermitidos: string[]): Promise<boolean> {
    return this.tomarConEstado(id, estadosPermitidos, "REINTENTANDO");
  },

  /**
   * Candado generico: pasa el viaje a `nuevoEstado` solo si esta en uno de
   * los permitidos. UPDATE condicional = atomico frente al doble clic.
   */
  async tomarConEstado(id: number, estadosPermitidos: string[], nuevoEstado: string): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE viajes SET estado = ? WHERE id = ? AND estado IN (?)`,
      [nuevoEstado, id, estadosPermitidos]
    );
    return res.affectedRows === 1;
  },

  /**
   * Manifiestos expedidos y anulados en un mes ("AAAA-MM", por fecha de
   * expedicion), para el tope de anulaciones del Manual 6.1.5.
   */
  async conteoManifiestosMes(mes: string): Promise<{ expedidos: number; anulados: number }> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS expedidos,
              SUM(radicadoAnulacion IS NOT NULL) AS anulados
         FROM viajes
        WHERE numeroManifiestoRndc IS NOT NULL
          AND DATE_FORMAT(fechaCreacion, '%Y-%m') = ?`,
      [mes]
    );
    const r = rows[0] as any;
    return { expedidos: Number(r.expedidos ?? 0), anulados: Number(r.anulados ?? 0) };
  },
  /**
   * Crea el viaje (cabecera del manifiesto) y lo devuelve.
   *
   * El consecutivo del manifiesto va en el mismo INSERT: si el indice unico lo
   * rechaza por repetido, no queda un viaje a medias sin numero. Las remesas se
   * crean aparte (viajeRemesas.crearParaViaje).
   */
  async create(data: {
    plantillaId: number;
    vehiculoId: number;
    conductorId: number;
    fechaHoraCargue: Date;
    pesoReal: number | null;
    cantidadReal: number | null;
    valorFleteReal: number | null;
    valorAnticipoManifiesto?: number;
    retencionFopat?: number | null;
    codVia?: string | null;
    nitMonitoreoFlota?: string | null;
    /** Numero base del viaje. Tambien es el consecutivo del manifiesto. */
    consecutivoManifiesto?: string | null;
    fechaPagoSaldo?: Date | null;
    conductor2Id?: number | null;
    remolqueId?: number | null;
    fechaHoraDescargue: Date;
    viajesDia?: number | null;
    ordenServicioGenerador?: string | null;
    vacio1Origen?: string | null;
    vacio1Destino?: string | null;
    vacio1Valor?: number;
    vacio2Origen?: string | null;
    vacio2Destino?: string | null;
    vacio2Valor?: number;
    /** Usuario que expide el viaje (auditoria). */
    creadoPorId?: number | null;
  }): Promise<Viaje> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO viajes
        (plantillaId, vehiculoId, conductorId, fechaHoraCargue, fechaHoraDescargue, pesoReal, cantidadReal,
         valorFleteReal, valorAnticipoManifiesto, retencionFopat, codVia, nitMonitoreoFlota, fechaPagoSaldo, conductor2Id, remolqueId,
         viajesDia, ordenServicioGenerador,
         vacio1Origen, vacio1Destino, vacio1Valor, vacio2Origen, vacio2Destino, vacio2Valor,
         consecutivoManifiesto, creadoPorId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.plantillaId,
        data.vehiculoId,
        data.conductorId,
        fechaMysql(data.fechaHoraCargue),
        fechaMysql(data.fechaHoraDescargue),
        data.pesoReal,
        data.cantidadReal,
        data.valorFleteReal,
        data.valorAnticipoManifiesto ?? 0,
        data.retencionFopat ?? null,
        data.codVia ?? null,
        data.nitMonitoreoFlota ?? null,
        fechaMysql(data.fechaPagoSaldo ?? null),
        data.conductor2Id ?? null,
        data.remolqueId ?? null,
        data.viajesDia ?? null,
        data.ordenServicioGenerador ?? null,
        data.vacio1Origen ?? null,
        data.vacio1Destino ?? null,
        data.vacio1Valor ?? 0,
        data.vacio2Origen ?? null,
        data.vacio2Destino ?? null,
        data.vacio2Valor ?? 0,
        // El consecutivo del manifiesto (NUMMANIFIESTOCARGA) es el numero base
        // del viaje, que el despachador puede editar. Va en el mismo INSERT:
        // si el indice unico lo rechaza por repetido, no queda un viaje a
        // medias sin numero. El de las remesas sale del mismo base con sufijo
        // de letra y se asigna en viajeRemesas.crearParaViaje.
        data.consecutivoManifiesto ?? null,
        data.creadoPorId ?? null,
      ]
    );
    return (await this.findById(result.insertId))!;
  },
  /** Actualiza solo los campos enviados de un viaje y lo devuelve leido de nuevo. */
  async update(id: number, data: Partial<Omit<Viaje, "id">>): Promise<Viaje> {
    const campos = Object.keys(data);
    if (campos.length > 0) {
      const sets = campos.map((c) => `${c} = ?`).join(", ");
      const valores = campos.map((c) => (data as any)[c]);
      await pool.query(`UPDATE viajes SET ${sets} WHERE id = ?`, [...valores, id]);
    }
    return (await this.findById(id))!;
  },
};

// ---------- Control de consecutivos (una fila por remesa) ----------

/**
 * Libro de consecutivos de manifiestos y remesas, como la hoja de Excel que
 * llevaba la empresa (docs/Ejemplo consecutivos Manifiestos & Remesas.xlsx):
 * una fila por remesa, con el viaje, las partes, los municipios y los valores.
 * El valor del manifiesto y el FOPAT van solo en la primera remesa del viaje,
 * como en la hoja (las adicionales aparecen en 0).
 */
export interface FilaConsecutivo {
  viajeId: number;
  remesaId: number;
  /** Remision de la remesa en el Cuadro pagos. */
  remision: string | null;
  remisionUrl: string | null;
  facturaUrl: string | null;
  orden: number;
  fechaPlanillada: Date;
  placa: string | null;
  cliente: string | null;
  /** NIT del cliente (contratante de la plantilla o propietario de la carga de la remesa). */
  clienteNit: string | null;
  pesoReal: number | null;
  valorManifiesto: number | null;
  /** Valor a facturar de la remesa en el Cuadro pagos (null si aun no tiene tarifa). */
  valorFacturar: number | null;
  retencionFopat: number | null;
  valorAnticipo: number | null;
  citaCargue: Date;
  citaDescargue: Date;
  consecutivoManifiesto: string | null;
  radicadoManifiesto: string | null;
  consecutivoRemesa: string | null;
  radicadoRemesa: string | null;
  estadoViaje: string;
  estadoRemesa: string;
  codMunicipioCargue: string | null;
  municipioCargue: string | null;
  producto: string | null;
  codMercancia: string | null;
  remitenteTipoId: string | null;
  remitenteNit: string | null;
  remitenteNombre: string | null;
  codMunicipioDescargue: string | null;
  municipioDescargue: string | null;
  destinatarioTipoId: string | null;
  destinatarioNit: string | null;
  destinatarioNombre: string | null;
  conductor: string | null;
  creadoPor: string | null;
  /** Viaje del Cuadro pagos sin manifiesto (urbanos...): sus datos de carga salen de cargaSinManifiesto.ts. */
  sinManifiesto?: boolean;
  cuadroViajeId?: number;
  /** Lo que no se pudo deducir de un viaje sin manifiesto. */
  faltan?: string[];
}

/** Desde cuando van en el libro los viajes sin manifiesto (antes no se llenaron sus datos de carga). */
export const SIN_MANIFIESTO_DESDE = "2026-09-01";

/** Libro de consecutivos de manifiestos y remesas (una fila por remesa). */
export const consecutivos = {
  /**
   * Una fila por remesa con las columnas de la hoja de control de la empresa:
   * fecha planillada, placa, cliente, valor del manifiesto y FOPAT (solo en la
   * remesa 1), citas, numeros y radicados, municipios, producto, remitente y
   * destinatario, y el valor a facturar de la remesa en el Cuadro pagos (el
   * flete que se envia en el cuadro de facturacion). Del mas reciente al mas antiguo.
   */
  async listar(limite = 10000): Promise<FilaConsecutivo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT v.id AS viajeId, vr.id AS remesaId, vr.orden,
              v.fechaCreacion AS fechaPlanillada, COALESCE(ve.placa, v.placaRndc) AS placa,
              COALESCE(con.nombre, tpro.nombre, vr.propietarioNit) AS cliente, COALESCE(con.nit, vr.propietarioNit) AS clienteNit, vr.pesoReal,
              CASE WHEN vr.orden = 1 THEN v.valorFleteReal ELSE NULL END AS valorManifiesto,
              CASE WHEN vr.orden = 1 THEN v.retencionFopat ELSE NULL END AS retencionFopat,
              CASE WHEN vr.orden = 1 THEN v.valorAnticipoManifiesto ELSE NULL END AS valorAnticipo,
              vr.fechaHoraCargue AS citaCargue, vr.fechaHoraDescargue AS citaDescargue,
              v.consecutivoManifiesto, v.numeroManifiestoRndc AS radicadoManifiesto,
              vr.consecutivoRemesa, vr.numeroRemesaRndc AS radicadoRemesa,
              v.estado AS estadoViaje, vr.estado AS estadoRemesa,
              rem.codMunicipioRndc AS codMunicipioCargue, COALESCE(mc.nombre, rem.ciudad) AS municipioCargue,
              COALESCE(p.tipoMercancia, vr.producto) AS producto, COALESCE(p.codMercancia, vr.codMercancia) AS codMercancia,
              COALESCE(rem.codTipoId, vr.remitenteTipoId) AS remitenteTipoId, COALESCE(rem.nit, vr.remitenteNit) AS remitenteNit,
              rem.nombre AS remitenteNombre,
              des.codMunicipioRndc AS codMunicipioDescargue, COALESCE(md.nombre, des.ciudad) AS municipioDescargue,
              COALESCE(des.codTipoId, vr.destinatarioTipoId) AS destinatarioTipoId,
              COALESCE(des.nit, vr.destinatarioNit) AS destinatarioNit, des.nombre AS destinatarioNombre,
              COALESCE(c.nombre, v.conductorRndc) AS conductor,
              CASE WHEN v.origen = 'PORTAL' THEN 'Portal RNDC' ELSE u.nombre END AS creadoPor,
              -- Valor a facturar (como valorFlete del cuadro): FIJO, o kilos facturados x tarifa + adicional.
              (SELECT CASE WHEN cv.tipoFlete = 'FIJO' THEN cv.valorFijo
                           WHEN COALESCE(cv.pesoFacturadoKg, cv.pesoKg) IS NOT NULL AND cv.tarifaKilo IS NOT NULL
                             THEN ROUND(COALESCE(cv.pesoFacturadoKg, cv.pesoKg) * cv.tarifaKilo) + COALESCE(cv.fleteAdicional, 0)
                      END
                 FROM cuadro_viajes cv
                WHERE cv.viajeRemesaId = vr.id AND cv.anulado = 0 AND cv.reconocidoDeViajeId IS NULL
                ORDER BY cv.id LIMIT 1) AS valorFacturar,
              -- Remision de la remesa en el Cuadro pagos (para buscar por ella).
              (SELECT cv.remision FROM cuadro_viajes cv
                WHERE cv.viajeRemesaId = vr.id AND cv.anulado = 0 AND cv.remision IS NOT NULL AND cv.remision <> ''
                ORDER BY cv.id LIMIT 1) AS remision,
              (SELECT cv.remisionUrl FROM cuadro_viajes cv
                WHERE cv.viajeRemesaId = vr.id AND cv.anulado = 0 AND cv.remisionUrl IS NOT NULL AND cv.remisionUrl <> ''
                ORDER BY cv.id LIMIT 1) AS remisionUrl,
              (SELECT cv.facturaUrl FROM cuadro_viajes cv
                WHERE cv.viajeRemesaId = vr.id AND cv.anulado = 0 AND cv.facturaUrl IS NOT NULL AND cv.facturaUrl <> ''
                ORDER BY cv.id LIMIT 1) AS facturaUrl
         FROM viaje_remesas vr
         JOIN viajes v ON v.id = vr.viajeId
         LEFT JOIN vehiculos ve ON ve.id = v.vehiculoId
         LEFT JOIN conductores c ON c.id = v.conductorId
         LEFT JOIN plantillas_viaje p ON p.id = vr.plantillaId
         LEFT JOIN terceros con ON con.id = p.contratanteId
         -- Remesas del portal (sin plantilla): las partes se buscan por NIT y sede.
         LEFT JOIN terceros rem ON rem.id = COALESCE(p.remitenteId,
                (SELECT t.id FROM terceros t WHERE t.nit = vr.remitenteNit ORDER BY t.codSede = vr.remitenteSede DESC LIMIT 1))
         LEFT JOIN terceros des ON des.id = COALESCE(p.destinatarioId,
                (SELECT t.id FROM terceros t WHERE t.nit = vr.destinatarioNit ORDER BY t.codSede = vr.destinatarioSede DESC LIMIT 1))
         LEFT JOIN (SELECT nit, MIN(nombre) AS nombre FROM terceros GROUP BY nit) tpro
                ON p.id IS NULL AND tpro.nit = vr.propietarioNit
         LEFT JOIN municipios mc ON mc.codigo = rem.codMunicipioRndc
         LEFT JOIN municipios md ON md.codigo = des.codMunicipioRndc
         LEFT JOIN usuarios u ON u.id = v.creadoPorId
        ORDER BY v.fechaCreacion DESC, v.id DESC, vr.orden
        LIMIT ?`,
      [limite]
    );
    const conManifiesto = (rows as FilaConsecutivo[]).map((r) => ({
      ...r,
      pesoReal: aNumero(r.pesoReal),
      valorManifiesto: aNumero(r.valorManifiesto),
      retencionFopat: aNumero(r.retencionFopat),
      valorAnticipo: aNumero(r.valorAnticipo),
      valorFacturar: aNumero(r.valorFacturar),
    }));
    const sin = await this.sinManifiesto();
    return [...conManifiesto, ...sin].sort((a, b) => new Date(b.fechaPlanillada).getTime() - new Date(a.fechaPlanillada).getTime());
  },

  /**
   * Viajes del Cuadro pagos sin manifiesto desde SIN_MANIFIESTO_DESDE, con
   * sus datos de carga deducidos (ver cargaSinManifiesto.ts) y las mismas
   * columnas del libro (para el reporte a la UIAF). Los que no van
   * (reconocidos, de otras transportadoras) no salen.
   */
  /**
   * Guarda los datos de carga escritos a mano de un viaje sin manifiesto (lo
   * vacio vuelve a la regla). Solo viajes del Cuadro pagos sin manifiesto.
   */
  async guardarCargaSinManifiesto(cuadroViajeId: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const [[cv]] = await pool.query<RowDataPacket[]>(
      "SELECT id FROM cuadro_viajes WHERE id = ? AND (manifiesto IS NULL OR manifiesto = '') AND viajeRemesaId IS NULL AND anulado = 0",
      [cuadroViajeId],
    );
    if (!cv) throw new Error("Ese viaje no existe o ya tiene manifiesto.");
    const t = (v: unknown, max: number) => {
      const x = String(v ?? "").trim();
      return x ? x.slice(0, max) : null;
    };
    const tipo = (v: unknown) => (String(v ?? "").toUpperCase() === "C" ? "C" : t(v, 2) ? "N" : null);
    const valores = [
      codigoMunicipio(d.codMunicipioCargue),
      t(d.producto, 100),
      tipo(d.remitenteTipoId),
      t(d.remitenteNit, 20)?.replace(/\D/g, "") || null,
      t(d.remitenteNombre, 150),
      codigoMunicipio(d.codMunicipioDescargue),
      tipo(d.destinatarioTipoId),
      t(d.destinatarioNit, 20)?.replace(/\D/g, "") || null,
      t(d.destinatarioNombre, 150),
    ];
    await pool.query(
      `INSERT INTO cuadro_viajes_carga (cuadroViajeId, codMunicipioCargue, producto, remitenteTipoId, remitenteNit, remitenteNombre,
         codMunicipioDescargue, destinatarioTipoId, destinatarioNit, destinatarioNombre, actualizadoPorId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE codMunicipioCargue = VALUES(codMunicipioCargue), producto = VALUES(producto), remitenteTipoId = VALUES(remitenteTipoId),
         remitenteNit = VALUES(remitenteNit), remitenteNombre = VALUES(remitenteNombre), codMunicipioDescargue = VALUES(codMunicipioDescargue),
         destinatarioTipoId = VALUES(destinatarioTipoId), destinatarioNit = VALUES(destinatarioNit), destinatarioNombre = VALUES(destinatarioNombre),
         actualizadoPorId = VALUES(actualizadoPorId)`,
      [cuadroViajeId, ...valores, usuarioId],
    );
  },

  /** Las filas del libro de los viajes sin manifiesto (lo deducido por las reglas, con lo escrito a mano encima). */
  async sinManifiesto(): Promise<FilaConsecutivo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT cv.id, cv.fecha, cv.fechaDescargue, cv.placa, cv.conductor, cv.empresa, cv.rutaManual, cv.concepto, cv.facturaNumero, cv.reconocidoDeViajeId,
              cv.pesoKg, cv.remision, cv.remisionUrl, cv.facturaUrl, tf.nombre AS tarifaNombre, tf.razonSocial AS tarifaRazonSocial, u.nombre AS creadoPor,
              CASE WHEN cv.tipoFlete = 'FIJO' THEN cv.valorFijo
                   WHEN COALESCE(cv.pesoFacturadoKg, cv.pesoKg) IS NOT NULL AND cv.tarifaKilo IS NOT NULL
                     THEN ROUND(COALESCE(cv.pesoFacturadoKg, cv.pesoKg) * cv.tarifaKilo) + COALESCE(cv.fleteAdicional, 0) END AS valorFacturar,
              m.codMunicipioCargue AS mCargue, m.producto AS mProducto, m.remitenteTipoId AS mRemTipo, m.remitenteNit AS mRemNit, m.remitenteNombre AS mRemNombre,
              m.codMunicipioDescargue AS mDescargue, m.destinatarioTipoId AS mDesTipo, m.destinatarioNit AS mDesNit, m.destinatarioNombre AS mDesNombre
         FROM cuadro_viajes cv
         LEFT JOIN tarifas_flete tf ON tf.id = cv.tarifaFleteId
         LEFT JOIN usuarios u ON u.id = cv.creadoPorId
         LEFT JOIN cuadro_viajes_carga m ON m.cuadroViajeId = cv.id
        WHERE (cv.manifiesto IS NULL OR cv.manifiesto = '') AND cv.viajeRemesaId IS NULL AND cv.anulado = 0 AND cv.fecha >= ?`,
      [SIN_MANIFIESTO_DESDE],
    );
    // Municipios: del catalogo de terceros (ciudad y codigo DIVIPOLA), como el resto del libro.
    const [ciudades] = await pool.query<RowDataPacket[]>(
      "SELECT ciudad, codMunicipioRndc AS codigo, COUNT(*) AS n FROM terceros WHERE codMunicipioRndc IS NOT NULL AND ciudad IS NOT NULL GROUP BY ciudad, codMunicipioRndc ORDER BY n DESC",
    );
    const nombreDe = new Map<string, string>();
    for (const c of ciudades) if (!nombreDe.has(String(c.codigo))) nombreDe.set(String(c.codigo), String(c.ciudad));
    const sinTildes = (t: string) =>
      t
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase();
    const porNombre = (n: string) => {
      const x = ciudades.find((c) => {
        const ciudad = sinTildes(String(c.ciudad));
        return ciudad === n || ciudad.startsWith(`${n} `);
      });
      return x ? String(x.codigo) : null;
    };
    // El Cuadro pagos guarda solo el dia: se deja al mediodia de Colombia (el libro muestra la hora de Colombia).
    const mediodia = (v: unknown) => (v ? new Date(`${(v instanceof Date ? v.toISOString() : String(v)).slice(0, 10)}T17:00:00.000Z`) : null);
    const filas: FilaConsecutivo[] = [];
    for (const r of rows) {
      const deducidos = datosCargaSinManifiesto(
        {
          empresa: r.empresa ?? null,
          rutaManual: r.rutaManual ?? null,
          concepto: r.concepto ?? null,
          facturaNumero: r.facturaNumero ?? null,
          reconocidoDeViajeId: r.reconocidoDeViajeId ?? null,
          tarifaNombre: r.tarifaNombre ?? null,
          tarifaRazonSocial: r.tarifaRazonSocial ?? null,
        },
        porNombre,
      );
      if (!deducidos) continue;
      // Lo escrito a mano en el libro manda sobre lo deducido.
      const d = conCargaManual(deducidos, {
        codMunicipioCargue: r.mCargue,
        producto: r.mProducto,
        remitenteTipoId: r.mRemTipo,
        remitenteNit: r.mRemNit,
        remitenteNombre: r.mRemNombre,
        codMunicipioDescargue: r.mDescargue,
        destinatarioTipoId: r.mDesTipo,
        destinatarioNit: r.mDesNit,
        destinatarioNombre: r.mDesNombre,
      });
      filas.push({
        viajeId: 0,
        // Clave negativa: no choca con las remesas.
        remesaId: -Number(r.id),
        cuadroViajeId: Number(r.id),
        sinManifiesto: true,
        faltan: d.faltan,
        remision: r.remision ?? null,
        remisionUrl: r.remisionUrl ?? null,
        facturaUrl: r.facturaUrl ?? null,
        orden: 1,
        fechaPlanillada: mediodia(r.fecha) as Date,
        placa: r.placa ?? null,
        cliente: d.cliente?.nombre ?? r.empresa ?? null,
        clienteNit: d.cliente?.nit || null,
        pesoReal: aNumero(r.pesoKg),
        valorManifiesto: null,
        valorFacturar: aNumero(r.valorFacturar),
        retencionFopat: null,
        valorAnticipo: null,
        citaCargue: mediodia(r.fecha) as Date,
        citaDescargue: (mediodia(r.fechaDescargue) ?? mediodia(r.fecha)) as Date,
        consecutivoManifiesto: null,
        radicadoManifiesto: null,
        consecutivoRemesa: null,
        radicadoRemesa: null,
        estadoViaje: "SIN_MANIFIESTO",
        estadoRemesa: "",
        codMunicipioCargue: d.codMunicipioCargue,
        municipioCargue: d.codMunicipioCargue ? (nombreDe.get(d.codMunicipioCargue) ?? null) : null,
        producto: d.producto,
        codMercancia: null,
        remitenteTipoId: d.remitente?.tipoId ?? null,
        remitenteNit: d.remitente?.nit ?? null,
        remitenteNombre: d.remitente?.nombre ?? null,
        codMunicipioDescargue: d.codMunicipioDescargue,
        municipioDescargue: d.codMunicipioDescargue ? (nombreDe.get(d.codMunicipioDescargue) ?? null) : null,
        destinatarioTipoId: d.destinatario?.tipoId ?? null,
        destinatarioNit: d.destinatario?.nit ?? null,
        destinatarioNombre: d.destinatario?.nombre ?? null,
        conductor: r.conductor ?? null,
        creadoPor: r.creadoPor ?? null,
      });
    }
    return filas;
  },
};
