/**
 * Configuracion del backend, leida del .env al arrancar.
 *
 * Agrupa en el objeto `config` la base de datos, los datos de la empresa, el
 * ambiente del RNDC (pruebas o produccion, con su URL, credenciales, modo
 * simulacion y reintentos), la numeracion de consecutivos y los filtros de
 * SICETAC. Tiene frenos de seguridad: no arranca si el ambiente dice
 * "pruebas" pero la URL apunta a produccion, ni expide en produccion sin la
 * frase de confirmacion RNDC_CONFIRMO_PRODUCCION.
 */
import "dotenv/config";

/**
 * Ambientes del RNDC.
 *
 * El Ministerio expone una copia de la base de datos de produccion, de alguna
 * fecha pasada, en un servidor aparte. Los usuarios y contrasenas son LOS
 * MISMOS en los dos ambientes: lo unico que separa una prueba de un documento
 * real con efecto legal es la URL. De ahi el freno de mano mas abajo.
 *
 * Fuente: "Guia Uso del Web Service en el RNDC" (Grupo de Logistica), seccion
 * "Ambiente de pruebas".
 */
export const AMBIENTES_RNDC = {
  pruebas: {
    nombre: "PRUEBAS",
    // El PDF del manifiesto no sale del SOAP: es una API REST en otro puerto
    // [GUIA DE MANIFIESTO V7, seccion 9].
    restUrl: "http://plc.mintransporte.gov.co:8081",
    // Copia de produccion de una fecha pasada. Lo que registres aqui no tiene
    // efecto legal, pero los datos maestros tampoco estan al dia.
    // OJO: plc.mintransporte.gov.co:8080 NO es pruebas: es el servidor de
    // CONSULTAS de produccion [Guia Uso del Web Service V5, seccion 1]. El de
    // pruebas es rndcpruebas [misma guia, seccion 3, pag. 11]; la ruta
    // /wsdl/IBPMServices es la que publica el propio servidor en su pagina de
    // inicio (/ws devuelve esa pagina HTML, no el WSDL).
    wsdlUrl: "http://rndcpruebas.mintransporte.gov.co:8080/wsdl/IBPMServices",
  },
  produccion: {
    nombre: "PRODUCCION",
    // La guia V7 documenta esta misma URL para consultar el PDF. Si en
    // produccion resulta ser otra, se sobrescribe con RNDC_REST_URL.
    restUrl: "http://plc.mintransporte.gov.co:8081",
    // rndcws es el UNICO servidor de produccion que atiende todos los procesos
    // del sistema. Sondeo del 2026-09-28 con mensajes invalidos (sin efecto):
    // - rndcws : expedir (3, 4), anular (54, 32, 9) y consultar (48) -> SI.
    // - rndcws2: expide, pero rechaza anulaciones y consultas ("RNDC12 WS2 No
    //   se puede atender la solicitud").
    // - plc    : rechaza todo lo anterior (RNDC32 / RNDC33, "no permitida en
    //   esta URL").
    // /ws devuelve una pagina HTML; el WSDL real esta en /wsdl/IBPMServices.
    wsdlUrl: "http://rndcws.mintransporte.gov.co:8080/wsdl/IBPMServices",
  },
} as const;

export type NombreAmbiente = keyof typeof AMBIENTES_RNDC;

/**
 * Lee RNDC_AMBIENTE del .env ("pruebas" por defecto) y falla al arrancar si
 * no es "pruebas" ni "produccion": un error de escritura no debe caer en
 * produccion por accidente.
 */
function leerAmbiente(): NombreAmbiente {
  const valor = (process.env.RNDC_AMBIENTE ?? "pruebas").toLowerCase();
  if (valor !== "pruebas" && valor !== "produccion") {
    throw new Error(`RNDC_AMBIENTE debe ser "pruebas" o "produccion" (recibido: "${valor}")`);
  }
  return valor;
}

const ambiente = leerAmbiente();
const simular = (process.env.RNDC_SIMULAR ?? "true").toLowerCase() === "true";

const wsdlUrl = process.env.RNDC_WSDL_URL || AMBIENTES_RNDC[ambiente].wsdlUrl;

/**
 * Coherencia entre el ambiente elegido y la URL efectiva.
 *
 * RNDC_WSDL_URL sobrescribe la URL del ambiente, asi que un .env heredado
 * puede decir RNDC_AMBIENTE=pruebas y apuntar al servidor de produccion. El
 * freno de mas abajo no se activaria (el ambiente "es" pruebas) y se
 * expedirian documentos reales creyendo que se esta probando.
 *
 * El unico host de pruebas es rndcpruebas [Guia Uso del Web Service V5,
 * seccion 3]. rndcws, rndcws2 y plc son TODOS produccion (plc es el de
 * consultas, no el de pruebas, aunque antes se creyo lo contrario). Por eso se
 * valida con lista blanca: cualquier host que no sea el de pruebas cuenta como
 * produccion, en vez de enumerar los de produccion y dejar pasar el resto.
 */
const HOST_PRUEBAS = "rndcpruebas.mintransporte.gov.co";
/**
 * Nombre del servidor de una URL en minuscula, o "" si la URL no es valida.
 * Sirve para comparar contra el host de pruebas (lista blanca).
 */
function hostDe(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
const apuntaAProduccion = hostDe(wsdlUrl) !== HOST_PRUEBAS;

if (ambiente === "pruebas" && apuntaAProduccion && !simular) {
  throw new Error(
    [
      "",
      '  RNDC_AMBIENTE dice "pruebas", pero la URL del WSDL no es la del servidor de pruebas:',
      `    ${wsdlUrl}`,
      "",
      "  Asi se expedirian documentos reales creyendo que se esta probando.",
      "",
      "  Para probar de verdad, borra o comenta RNDC_WSDL_URL del .env: el ambiente",
      `  de pruebas usa ${AMBIENTES_RNDC.pruebas.wsdlUrl}`,
      "",
      "  Si de verdad querias produccion, pon RNDC_AMBIENTE=produccion y agrega la",
      '  confirmacion RNDC_CONFIRMO_PRODUCCION="SI, EXPEDIR DOCUMENTOS REALES"',
      "",
    ].join("\n"),
  );
}

/**
 * Freno de mano: apuntar a produccion exige una confirmacion explicita y
 * separada del propio interruptor de ambiente. Sin ella, un .env copiado de un
 * companero o un merge descuidado bastarian para empezar a expedir manifiestos
 * reales creyendo que se esta probando.
 */
const confirmacionProduccion = process.env.RNDC_CONFIRMO_PRODUCCION ?? "";
if (ambiente === "produccion" && !simular) {
  if (confirmacionProduccion !== "SI, EXPEDIR DOCUMENTOS REALES") {
    throw new Error(
      [
        "",
        "  Estas apuntando al ambiente de PRODUCCION del RNDC con la simulacion apagada.",
        "  Los documentos que se expidan seran reales y tendran efecto legal.",
        "",
        '  Si es lo que quieres, agrega al .env:  RNDC_CONFIRMO_PRODUCCION="SI, EXPEDIR DOCUMENTOS REALES"',
        "  Si querias probar, cambia:             RNDC_AMBIENTE=pruebas",
        "",
      ].join("\n"),
    );
  }
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  preoperacional: {
    // Desde cuando el manifiesto no se entrega sin el preoperacional del viaje
    // (preopConductor.ts). Los viajes de antes no se bloquean.
    obligatorioDesde: process.env.PREOP_OBLIGATORIO_DESDE ?? "2026-12-24T05:00:00Z",
  },
  firma: {
    // Direccion publica de la pagina de firma de contratos (Tailscale Funnel),
    // p. ej. https://servidor.tailXXXX.ts.net:8443. Vacia = la del servidor que atiende.
    urlBase: process.env.FIRMA_URL_BASE ?? "",
  },
  empresa: {
    // Solo para encabezar los documentos que imprime la empresa.
    nombre: process.env.EMPRESA_NOMBRE ?? "Empresa de Transporte",
    // Encabezado de la remesa impresa, como en la remesa oficial del RNDC.
    direccion: process.env.EMPRESA_DIRECCION ?? "",
    telefono: process.env.EMPRESA_TELEFONO ?? "",
    municipio: process.env.EMPRESA_MUNICIPIO ?? "",
  },
  sicetac: {
    // SICETAC cotiza por combinacion de unidad de transporte y tipo de carga,
    // y cada una tiene un piso distinto. Estos son los de la operacion de la
    // empresa; se usan para quedarse con la fila correcta de la respuesta.
    unidadTransporte: process.env.SICETAC_UNIDAD_TRANSPORTE ?? "ESTACAS",
    tipoCarga: process.env.SICETAC_TIPO_CARGA ?? "Granel Solido",
    // Meses hacia atras que se reintentan si el periodo actual no trae datos
    // (la guia avisa que un mes puede heredar los valores del anterior).
    mesesHaciaAtras: Number(process.env.SICETAC_MESES_ATRAS ?? 3),
  },
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:4200",
  rndc: {
    ambiente,
    nombreAmbiente: AMBIENTES_RNDC[ambiente].nombre,
    esProduccion: ambiente === "produccion",
    // La URL sale del ambiente elegido. RNDC_WSDL_URL solo se usa para
    // sobrescribirla a mano (por ejemplo para probar el servidor secundario).
    wsdlUrl,
    /**
     * Servidor para CONSULTAS de solo lectura (hoy: SICETAC), en ambos
     * ambientes. Es rndcws2, servidor de PRODUCCION, listado para SICETAC en
     * [Consulta de SiceTac desde webservice y portal web, 2021, pag. 3].
     * Verificado 2026-09-23:
     * - rndcpruebas no tiene SICETAC 2025 (proceso 26 tipo 6 -> RNDC13).
     * - plc, pese a ser "el de consultas", responde RNDC33: proceso 26 no
     *   permitido en esa URL.
     * Se usa tambien en pruebas porque una consulta no crea documentos.
     *
     * El cliente que usa esta URL va con soloConsultas: true y se niega a
     * enviar cualquier mensaje que no sea tipo 6, asi que un registro nunca
     * puede salir por aqui aunque alguien se equivoque de cliente.
     */
    // Actualizado 2026-09-28: rndcws2 rechaza TODAS las consultas ("WS2 No se
    // puede atender"); rndcws si las atiende. SICETAC sigue respondiendo
    // RNDC13 tambien en rndcws: es un permiso del usuario, no del servidor.
    consultasWsdlUrl: process.env.RNDC_CONSULTAS_WSDL_URL || "http://rndcws.mintransporte.gov.co:8080/wsdl/IBPMServices",
    restUrl: process.env.RNDC_REST_URL || AMBIENTES_RNDC[ambiente].restUrl,
    usuario: process.env.RNDC_USUARIO ?? "",
    password: process.env.RNDC_PASSWORD ?? "",
    empresaNit: process.env.RNDC_EMPRESA_NIT ?? "",
    simular,
    nitMonitoreoFlota: process.env.RNDC_NIT_MONITOREO_FLOTA || null,
    // Reintentos ante fallas de RED (no ante rechazos del RNDC). El despacho es
    // de noche y el servicio del Ministerio se cae con frecuencia.
    reintentos: Number(process.env.RNDC_REINTENTOS ?? 1),
  },
  // Consecutivos propios (CONSECUTIVOREMESA / NUMMANIFIESTOCARGA). El RNDC exige
  // que la empresa los asigne y NUNCA se repitan. Por defecto se generan como
  // "REM{id}" / "MAN{id}" a partir del id interno (garantiza unicidad), pero si
  // la empresa ya tenia una numeracion propia en uso (ej. viniendo de Excel),
  // estas variables permiten continuarla en vez de reiniciar en 1.
  consecutivos: {
    /**
     * Un mismo numero base identifica el viaje: el manifiesto lo usa tal cual y
     * las remesas adicionales le agregan una letra (00006692, 00006692A...).
     */
    longitud: Number(process.env.RNDC_LONGITUD_CONSECUTIVO ?? 8),
    /** Prefijo opcional delante del numero. Vacio por defecto. */
    prefijo: process.env.RNDC_PREFIJO_CONSECUTIVO ?? "",
    /**
     * Ultimo consecutivo usado FUERA de este sistema (en el portal del RNDC).
     * El siguiente sugerido nunca queda por debajo de el: los numeros del
     * portal no estan en la base local y el RNDC rechaza un consecutivo
     * repetido. Ej: "00006726" -> se sugiere "00006727".
     */
    ultimoExterno: process.env.RNDC_ULTIMO_CONSECUTIVO ?? "",
  },
};

/** Banner de arranque: que ambiente esta activo nunca deberia ser una sorpresa. */
export function describirAmbiente(): string {
  if (config.rndc.simular) {
    const nota = apuntaAProduccion && ambiente === "pruebas" ? "  [OJO: RNDC_WSDL_URL apunta a PRODUCCION; al apagar la simulacion no arrancara]" : "";
    return `RNDC: SIMULACION (no se envia nada al Ministerio)${nota}`;
  }
  const marca = config.rndc.esProduccion ? "!!! PRODUCCION - DOCUMENTOS REALES !!!" : "PRUEBAS";
  return (
    `RNDC: ${marca} -> ${config.rndc.wsdlUrl}
` + `      Consultas (SICETAC, solo lectura) -> ${config.rndc.consultasWsdlUrl}`
  );
}
