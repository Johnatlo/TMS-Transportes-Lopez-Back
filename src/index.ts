/**
 * Punto de entrada del backend: crea el esquema, arma el servidor Express con
 * sus rutas (/api/auth, /api/catalogo, /api/despacho, /api/usuarios,
 * /api/cuadro), sirve el frontend compilado si existe y escucha en PORT.
 */
import express from "express";
// Hace que las excepciones de los handlers async lleguen al manejador de
// errores de Express 4 en vez de quedar como promesa rechazada y tumbar el
// proceso. Debe importarse antes de definir las rutas.
import "express-async-errors";
import cors from "cors";
import fs from "fs";
import path from "path";
import { config, describirAmbiente } from "./config";
import { initSchema } from "./db";
import { instalarBitacora } from "./bitacora";
import { conductores } from "./conductores";
import { controlRouter } from "./routes/control";
import { inicioRouter } from "./routes/inicio";
import { catalogoRouter } from "./routes/catalogo";
import { despachoRouter } from "./routes/despacho";
import { ordenesCargaRouter } from "./routes/ordenesCarga";
import { authRouter } from "./routes/auth";
import { firmaRouter } from "./routes/firma";
import { usuariosRouter } from "./routes/usuarios";
import { accesoCuadro, accesoSeguimiento, exigirArea } from "./accesos";
import { gastosRouter } from "./routes/gastos";
import { cuentasPagarRouter } from "./routes/cuentasPagar";
import { nominaRouter } from "./routes/nomina";
import { conductoresRouter } from "./routes/conductores";
import { utilidadesRouter } from "./routes/utilidades";
import { cuadroRouter } from "./routes/cuadro";
import { seguimientoRouter } from "./routes/seguimiento";
import { preoperacionalRouter } from "./routes/preoperacional";
import { exigirSesion } from "./auth";
import { iniciarSincronizacionAutomatica } from "./rndc/sincronizacion";
import { iniciarLecturaGps } from "./gps";
import { gpsRouter } from "./routes/gps";
import { inventarioRouter } from "./routes/inventario";
import { cuadro, MANTENIMIENTO_CADA_MS } from "./cuadro";

/**
 * Arranque del servidor:
 * 1. initSchema(): crea o actualiza las tablas.
 * 2. Express con CORS (la sesion viaja en cookie) y JSON.
 * 3. Rutas: /api/auth abierta; catalogo, despacho, usuarios y cuadro exigen
 *    sesion (exigirSesion).
 * 4. Si existe el frontend compilado, lo sirve, con caida a index.html para
 *    las rutas de React.
 * 5. Manejador de errores comun y escucha en el puerto configurado.
 */
async function main() {
  await initSchema();
  // Bitacora de cambios: su tabla y los triggers de las tablas sensibles (ver bitacora.ts).
  await instalarBitacora();
  // El rojo de las liquidaciones hechas antes de que pasara a la nomina (una sola vez por liquidacion).
  await conductores.aplicarRojoPendiente().catch((exc) => console.warn("No se pudo revisar el rojo de las liquidaciones:", (exc as Error).message));
  // El costo de los conductores va completo al mes de sus viajes.
  await conductores.recausarLiquidaciones().catch((exc) => console.warn("No se pudo pasar las liquidaciones a su mes:", (exc as Error).message));

  const app = express();

  // Detras de un proxy con HTTPS (IIS, nginx, Caddy, un tunel), Express ve la
  // conexion interna como http y la cookie de sesion no se marcaria "Secure".
  // TRUST_PROXY=1 le dice que confie en el encabezado X-Forwarded-Proto.
  if (process.env.TRUST_PROXY) app.set("trust proxy", Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

  // credentials: la sesion viaja en una cookie.
  app.use(cors({ origin: config.corsOrigin, credentials: true }));
  // 2 MB: la carga inicial desde Excel (cartera, anticipos) manda cientos de filas.
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      rndcSimulado: config.rndc.simular,
      ambiente: config.rndc.nombreAmbiente,
    });
  });

  // Firma de contratos por los terceros: la unica pagina publica (sin sesion;
  // el codigo del enlace es la llave). En produccion solo esta ruta sale a
  // internet, por un puerto aparte (ver Caddyfile y DEPLOY.md).
  app.use("/f", firmaRouter);

  // Login, logout y "quien soy": abiertos (cada ruta decide si pide sesion).
  app.use("/api/auth", authRouter);
  // Despues de cada cambio que salio bien (expedir, sincronizar, editar,
  // importar...), el mantenimiento del cuadro corre sin hacer esperar a nadie.
  app.use("/api", (req, res, next) => {
    if (req.method !== "GET") res.on("finish", () => res.statusCode < 400 && cuadro.mantenerPronto());
    next();
  });
  // Todo lo demas exige una sesion valida.
  app.use("/api/catalogo", exigirSesion, catalogoRouter);
  app.use("/api/despacho", exigirSesion, despachoRouter);
  app.use("/api/ordenes-carga", exigirSesion, ordenesCargaRouter);
  app.use("/api/usuarios", exigirSesion, exigirArea("USUARIOS"), usuariosRouter);
  app.use("/api/cuadro", exigirSesion, accesoCuadro, cuadroRouter);
  app.use("/api/seguimiento", exigirSesion, accesoSeguimiento, seguimientoRouter);
  app.use("/api/preoperacional", exigirSesion, preoperacionalRouter);
  app.use("/api/gastos", exigirSesion, exigirArea("GASTOS"), gastosRouter);
  app.use("/api/cuentas-pagar", exigirSesion, exigirArea("GASTOS"), cuentasPagarRouter);
  app.use("/api/nomina", exigirSesion, exigirArea("GASTOS"), nominaRouter);
  app.use("/api/conductores", exigirSesion, exigirArea("CONDUCTORES"), conductoresRouter);
  app.use("/api/utilidades", exigirSesion, exigirArea("LIQUIDACION"), utilidadesRouter);
  app.use("/api/control", exigirSesion, exigirArea("CONTROL"), controlRouter);
  app.use("/api/inicio", exigirSesion, inicioRouter);
  app.use("/api/gps", exigirSesion, exigirArea("RNDC"), gpsRouter);
  app.use("/api/inventario", exigirSesion, exigirArea("RNDC"), inventarioRouter);

  /**
   * Frontend compilado (despliegue).
   *
   * En produccion el mismo backend sirve la pagina: una sola direccion y un
   * solo proceso, sin el servidor de desarrollo de Vite y sin CORS de por
   * medio (la cookie de sesion va al mismo origen). Basta con correr
   * `npm run build` en frontend-react; si la carpeta no existe (desarrollo),
   * esto no hace nada y se sigue usando Vite.
   *
   * Las rutas del frontend (/despacho, /historial...) las resuelve React en
   * el navegador, asi que a cualquier GET que no sea /api se le entrega el
   * index.html.
   */
  const dirFrontend = path.resolve(process.env.FRONTEND_DIST || path.join(__dirname, "../../frontend-react/dist"));
  if (fs.existsSync(path.join(dirFrontend, "index.html"))) {
    app.use(express.static(dirFrontend, { index: false, maxAge: "1h" }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dirFrontend, "index.html")));
    console.log(`Sirviendo el frontend compilado desde ${dirFrontend}`);
  }

  /**
   * Captura de errores.
   *
   * Express 4 no atrapa las excepciones que ocurren dentro de un handler
   * async: quedan como promesa rechazada y, en Node moderno, tumban el
   * proceso. El sintoma desde el navegador es un ECONNRESET del proxy, sin
   * ninguna pista de que fallo.
   *
   * Con esto, un error de SQL o de red devuelve un 500 explicable y el
   * servidor sigue arriba.
   */
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // Numero repetido: lo rechazo un indice unico (uk_viaje_consecutivo o
    // uk_consecutivo). Es un caso esperable, no una falla del servidor.
    if (err?.code === "ER_DUP_ENTRY" && /consecutivo/i.test(err?.sqlMessage ?? "")) {
      return res.status(409).json({
        error: "Ese numero de manifiesto o remesa ya esta usado por otro viaje. Recarga la pantalla " + "para tomar el siguiente numero libre, o escribe otro.",
      });
    }
    console.error("Error no controlado:", err);
    res.status(500).json({
      error: "Error interno del servidor",
      // El detalle se expone porque esto corre en la red de la empresa, no en
      // internet, y sin el diagnosticar a distancia es adivinar.
      detalle: err?.sqlMessage ?? err?.message ?? String(err),
    });
  });

  // Ultima red de seguridad: si algo se escapa igual, queda registrado con su
  // causa en vez de morir en silencio.
  process.on("unhandledRejection", (motivo) => {
    console.error("Promesa rechazada sin capturar:", motivo);
  });

  // Trae del RNDC lo hecho en el portal y los cambios de estado (cada 10 min).
  iniciarSincronizacionAutomatica();

  // Ubicacion de la flota en Satrack (cada SATRACK_MINUTOS; ver src/gps.ts).
  iniciarLecturaGps();

  // Mantenimiento del cuadro aparte de las lecturas (manifiestos nuevos,
  // reconocidos, vueltas de anticipos y fletes de la matriz): al arrancar,
  // cada minuto y despues de cada cambio (ver el middleware de arriba).
  cuadro.mantenerPronto();
  setInterval(() => cuadro.mantenerPronto(), MANTENIMIENTO_CADA_MS);

  app.listen(config.port, () => {
    console.log(`Backend RNDC escuchando en http://localhost:${config.port}`);
    console.log(describirAmbiente());
  });
}

main().catch((err) => {
  console.error("Error fatal al arrancar el backend:", err);
  process.exit(1);
});
