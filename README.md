# TMS Transportes López — Backend

Sistema de gestión de transporte (TMS) de **Transportes López C S.A.S.** El
backend expide y administra ante el **RNDC** (Registro Nacional de Despachos
de Carga del Ministerio de Transporte) los documentos de cada viaje: remesas,
manifiestos, cumplidos y anulaciones. También lleva el control operativo y
financiero de los viajes (**Cuadro pagos**), los catálogos de la empresa, los
usuarios y las alertas de vencimiento de documentos.

> **Documentación relacionada**
> - [`PRUEBAS.md`](PRUEBAS.md): pruebas unitarias (qué cubren y cómo correrlas).
> - [`DEPLOY.md`](DEPLOY.md): despliegue en el servidor (Docker) y rutina de actualización.
> - [`../frontend-react/README.md`](../frontend-react/README.md): la aplicación web.
> - Cada función del código tiene un comentario que explica qué hace y cómo; la
>   [sección 12](#12-referencia-de-funciones) los reúne todos.

## Contenido

1. [Qué hace el sistema](#1-qué-hace-el-sistema)
2. [Arquitectura](#2-arquitectura)
3. [Tecnologías](#3-tecnologías)
4. [Estructura del código](#4-estructura-del-código)
5. [Cómo correrlo](#5-cómo-correrlo)
6. [Variables de entorno](#6-variables-de-entorno)
7. [Scripts](#7-scripts)
8. [Flujos principales](#8-flujos-principales)
9. [Integración con el RNDC](#9-integración-con-el-rndc)
10. [Modelo de datos](#10-modelo-de-datos)
11. [API REST](#11-api-rest)
12. [Referencia de funciones](#12-referencia-de-funciones)

---

## 1. Qué hace el sistema

| Módulo | Qué resuelve |
|---|---|
| **Despacho** | Expide en el RNDC las remesas (una por cliente o parada) y el manifiesto de un viaje con un solo envío desde la pantalla Despachar. |
| **Corrección y reintento** | Si el RNDC rechaza algo, el viaje queda con el error explicado; se corrige y se reenvía solo lo que falta, sin duplicar documentos. |
| **Adopción de documentos** | Si un documento ya existía en el RNDC (respuesta `DUPLICADO` o expedido en el portal), se toma su radicado en vez de fallar. |
| **Anulación** | Anula en orden el cumplido inicial, el manifiesto y las remesas, controlando el tope mensual de anulaciones. |
| **Cumplidos** | Cumple cada remesa con sus tiempos logísticos (tomando los del GPS) y luego el manifiesto, calculando retenciones, FOPAT y el **piso SICETAC del cumplido**. |
| **SICETAC** | Consulta el valor mínimo de referencia de cada vía para no expedir por debajo del piso (con caché ante el límite de consultas del RNDC). |
| **Cuadro pagos** | Seguimiento de cada viaje, con o sin manifiesto: papeles, radicación, facturación, anticipos de bombas aliadas, pago al dueño del vehículo y revisiones. Reemplaza la hoja de Excel "CUADRO CENTRAL". |
| **Catálogos** | Vehículos (flota propia López/MYC o tercero), remolques, conductores, terceros, empresas de monitoreo (GPS), plantillas de viaje, vías y parámetros. |
| **Alertas** | SOAT, tecnomecánica, licencias y póliza vencidos o por vencer, contados contra la fecha de descargue (como los valida el RNDC). |
| **Usuarios** | Inicio de sesión con cookie segura, claves temporales, recuperación por correo y bloqueo por intentos fallidos. |
| **Documentos** | PDF oficial del manifiesto (con el logo de la empresa) y remesa imprimible. |

---

## 2. Arquitectura

```
 Navegador (React)
        │  HTTPS (Tailscale)
        ▼
 Caddy ──── sirve el frontend compilado (dist)
   │
   │ /api/*
   ▼
 Express (Node.js + TypeScript) ── src/routes/*  ← cada pantalla llama aquí
   │            │
   │            ├── src/repo.ts, src/cuadro.ts ──► MySQL 8 (tablas de la sección 10)
   │            │
   │            └── src/rndc/* ──SOAP──► Web Service del RNDC
   │                                     · registrar (tipo 1)
   │                                     · consultar propios (tipo 3)
   │                                     · maestros y SICETAC (tipo 6)
   │                           ──REST──► PDF del manifiesto
   └── src/correo.ts ──SMTP──► Gmail (claves temporales y recuperación)
```

- **Las rutas no escriben SQL**: usan los repositorios (`repo.ts`, `cuadro.ts`).
- **Todo lo del RNDC está en `src/rndc/`**: armado del XML (`builders.ts`),
  envío (`client.ts`), consultas de solo lectura (`consultas.ts`), SICETAC
  (`sicetac.ts`), PDF (`pdf.ts`, `estampado.ts`) e impresión (`remesa-impresion.ts`).
- **El esquema se crea solo** al arrancar (`initSchema` en `db.ts`): no hay migraciones manuales.
- **Fechas:** la base y el servidor trabajan en UTC; todo lo que escribe o lee
  la gente es hora de Colombia (UTC‑5), y se convierte en un solo lugar (`fechas.ts`).

---

## 3. Tecnologías

| Capa | Tecnología |
|---|---|
| Runtime y lenguaje | Node.js 20+ y TypeScript (strict) |
| Servidor HTTP | Express 4 (`express-async-errors` para errores en rutas async) |
| Base de datos | MySQL 8 con `mysql2` (SQL explícito, sin ORM) |
| RNDC | `soap` (Web Service SOAP) y `pdf-lib` (logo sobre el PDF oficial) |
| Correo | `nodemailer` (SMTP de Gmail) |
| Pruebas | Vitest |
| Despliegue | Docker Compose (backend, MySQL, Caddy) — ver `DEPLOY.md` |

---

## 4. Estructura del código

```
backend/
├── src/
│   ├── index.ts             Arranque: esquema, Express, rutas y frontend compilado
│   ├── config.ts            Configuración del .env y frenos de seguridad de producción
│   ├── db.ts                Conexión MySQL, candado de consecutivos y esquema
│   ├── fechas.ts            Horas escritas en Colombia → instantes UTC
│   ├── auth.ts              Usuarios, contraseñas (scrypt), sesiones y bloqueo de intentos
│   ├── correo.ts            Envío de correos y sus plantillas
│   ├── alertas.ts           Vencimiento de documentos
│   ├── consecutivos.ts      Numeración de manifiestos y remesas (00006692, 00006692A...)
│   ├── repo.ts              Repositorios de todas las tablas del despacho y catálogos
│   ├── cuadro.ts            Repositorio y reglas del Cuadro pagos
│   ├── seed.ts              Datos de ejemplo para desarrollo
│   ├── rndc/
│   │   ├── builders.ts      XML y datos de cada proceso del RNDC, cálculos y validaciones
│   │   ├── client.ts        Cliente SOAP: envío, reintentos e interpretación de respuestas
│   │   ├── consultas.ts     Consultas de solo lectura (placa, documentos propios, cumplidos, GPS)
│   │   ├── sicetac.ts       Piso SICETAC: consulta, filtros, caché y fórmula
│   │   ├── pdf.ts           Descarga del PDF del manifiesto
│   │   ├── estampado.ts     Logo de la empresa sobre el PDF
│   │   └── remesa-impresion.ts  HTML imprimible de la remesa
│   ├── routes/
│   │   ├── auth.ts          /api/auth
│   │   ├── catalogo.ts      /api/catalogo
│   │   ├── despacho.ts      /api/despacho
│   │   ├── usuarios.ts      /api/usuarios
│   │   └── cuadro.ts        /api/cuadro
│   ├── scripts/             Herramientas de terminal (sección 7)
│   └── **/*.test.ts         Pruebas unitarias (ver PRUEBAS.md)
├── herramientas/
│   └── generar-referencia.cjs   Regenera las secciones 11 y 12 de este README
├── Dockerfile, docker-compose.yml, Caddyfile
└── .env.example
```

---

## 5. Cómo correrlo

**Requisitos:** Node.js 20+, MySQL 8 (o MariaDB), y credenciales del RNDC.

```bash
cd backend
npm install
cp .env.example .env          # y completar (sección 6)
npm run dev                   # http://localhost:3000, se recarga al guardar
npm run crear-usuario -- correo@empresa.com "Nombre Apellido"   # primer usuario
```

- **`RNDC_SIMULAR=true`** (por defecto) no contacta al RNDC: responde radicados
  simulados y deja ver el XML que se habría enviado. Útil para armar plantillas.
- **Para expedir documentos reales** hacen falta `RNDC_AMBIENTE=produccion`,
  `RNDC_SIMULAR=false` y la frase `RNDC_CONFIRMO_PRODUCCION="SI, EXPEDIR DOCUMENTOS REALES"`.
  Sin la frase el servidor no arranca en producción.
- **El servidor de pruebas** del RNDC (`rndcpruebas`) solo responde desde IPs de Colombia.

---

## 6. Variables de entorno

Se definen en `.env` (plantilla comentada en `.env.example`).

| Variable | Para qué sirve |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Conexión a MySQL |
| `PORT` | Puerto del backend (3000) |
| `CORS_ORIGIN` | URL del frontend en desarrollo (Vite) |
| `EMPRESA_NOMBRE`, `EMPRESA_DIRECCION`, `EMPRESA_TELEFONO`, `EMPRESA_MUNICIPIO` | Encabezado de la remesa impresa |
| `LOGO_EMPRESA` | Ruta del logo que se estampa en el PDF (por defecto `assets/logo-empresa.png`) |
| `SMTP_HOST`, `SMTP_PUERTO`, `SMTP_USUARIO`, `SMTP_CLAVE`, `SMTP_REMITENTE` | Correo (contraseña de aplicación de Gmail). Vacío: las claves temporales se muestran en pantalla |
| `FRONTEND_DIST` | Carpeta del frontend compilado que sirve el backend (sin Docker) |
| `TRUST_PROXY` | `1` si hay un proxy con HTTPS delante (cookie `Secure`) |
| `RESPALDO_DIR`, `RESPALDO_DIAS`, `MYSQLDUMP` | Respaldos con `npm run respaldo` |
| `RNDC_AMBIENTE` | `pruebas` o `produccion` |
| `RNDC_SIMULAR` | `true` no contacta al RNDC |
| `RNDC_CONFIRMO_PRODUCCION` | Frase obligatoria para expedir documentos reales |
| `RNDC_USUARIO`, `RNDC_PASSWORD`, `RNDC_EMPRESA_NIT` | Credenciales del RNDC y NIT de la empresa |
| `RNDC_WSDL_URL`, `RNDC_CONSULTAS_WSDL_URL`, `RNDC_REST_URL` | URLs para sobrescribir las del ambiente (WSDL, consultas, PDF) |
| `RNDC_REINTENTOS` | Reintentos ante fallas de red (nunca ante rechazos) |
| `RNDC_NIT_MONITOREO_FLOTA` | Empresa de monitoreo de último recurso si el vehículo no tiene una |
| `RNDC_LONGITUD_CONSECUTIVO`, `RNDC_PREFIJO_CONSECUTIVO`, `RNDC_ULTIMO_CONSECUTIVO` | Numeración de manifiestos y remesas |
| `SICETAC_UNIDAD_TRANSPORTE`, `SICETAC_TIPO_CARGA`, `SICETAC_MESES_ATRAS` | Qué fila de SICETAC corresponde a la operación de la empresa |

---

## 7. Scripts

| Comando | Qué hace |
|---|---|
| `npm run dev` | Servidor de desarrollo con recarga al guardar |
| `npm run build` / `npm start` | Compila a `dist/` y lo ejecuta (producción) |
| `npm test` / `npm run test:watch` | Pruebas unitarias (ver `PRUEBAS.md`) |
| `npm run test:tipos` | Revisa los tipos de TypeScript, incluidas las pruebas |
| `npm run docs` | Regenera la API y la referencia de funciones de este README |
| `npm run crear-usuario -- <correo> "<nombre>"` | Crea un usuario (o le restablece la clave) |
| `npm run verificar` | Verifica configuración, conexión con el RNDC y estado de las placas (solo lectura) |
| `npm run importar -- <tipo> <archivo.csv> [--aplicar]` | Carga masiva desde CSV (revisa todo antes de escribir) |
| `npm run cargar-datos` | Carga los datos reales de `datos-empresa.json` |
| `npm run habituales [-- --aplicar]` | Remolque, conductor y GPS habituales de cada vehículo según el historial del RNDC |
| `npm run probar-correo [-- destino@correo]` | Prueba la configuración de correo |
| `npm run respaldo` | Respaldo comprimido de la base |
| `npm run borrar-viaje -- <número> [--confirmar]` | Borra viajes de **prueba** (nunca uno con radicado de producción) |
| `npm run seed` | Datos de ejemplo para desarrollo |

---

## 8. Flujos principales

### 8.1 Despachar un viaje

1. La pantalla envía `POST /api/despacho` con vehículo, conductor, remolque,
   las cargas (una por plantilla), valores y número de manifiesto.
2. **Validación local** (`validarReglasRndc`): solo detienen el envío los
   problemas estructurales (sin remesas, consecutivo inválido o repetido). Lo
   demás (documentos por vencer, coordenadas, piso SICETAC) se guarda como
   **aviso**: el RNDC decide con su propio error.
3. Se toma el número con un **candado en MySQL** (`conCandado`) para que dos
   despachos no usen el mismo.
4. Se envía cada **remesa** (proceso 3) y después el **manifiesto** (proceso 4)
   con la lista de sus remesas.
5. Resultado: `CONFIRMADO` con los radicados, o un estado de error
   (`VALIDACION_ERROR`, `REMESA_ERROR`, `MANIFIESTO_ERROR`) con el mensaje del
   RNDC explicado en español.

### 8.2 Corregir y reintentar

- Desde Viajes, "Corregir y reintentar" abre el viaje completo en Despachar.
- Antes de reenviar se pregunta al RNDC si el manifiesto **ya existe**
  (`tomarSiYaExpedido`): si es de la misma placa, se adopta con sus valores.
- Las remesas ya creadas no se reenvían; solo se envía lo que falta.
- Si el RNDC responde `DUPLICADO:<radicado>`, se puede **usar el documento
  existente** con ese radicado.

### 8.3 Anular

`GET /api/despacho/:id/anulacion` muestra qué se anulará, los motivos válidos
y el **tope mensual** de anulaciones (30 %, 20 % o 10 % según los manifiestos
del mes). `POST /:id/anular` anula en orden: cumplido inicial (54),
manifiesto (32) y remesas (9).

### 8.4 Cumplir remesas

1. Se leen del RNDC los tiempos que ya reportó el **GPS** (cumplido inicial,
   proceso 45) y vienen puestos en el formulario.
2. Un tiempo del GPS que no se cambie **no se reenvía** (enviarlo distinto da
   `CRE111`); si el usuario lo corrige, se envía su valor y el RNDC decide.
3. Se envía el cumplido (proceso 5) con kilos entregados y los seis tiempos.
4. Un cumplido de remesa se puede **anular para corregirlo** (proceso 28),
   mientras el manifiesto no esté cumplido.

### 8.5 Cumplir el manifiesto y el piso SICETAC

1. Al abrir la ventana se **adoptan** del RNDC los cumplidos hechos en el portal.
2. El valor final = flete + adicionales − descuento; sobre él se calculan la
   retención en la fuente (1 %) y el FOPAT (0,1 % exacto, si no `CMA273`).
3. **Piso del cumplido** (verificado en producción con el manifiesto 00006775):

   > valor a pagar ≥ movilización + valor hora × (horas de cargue + horas de descargue),
   > **contando desde la LLEGADA** (la espera cuenta), redondeado hacia arriba.

   Si no se cumple, el RNDC responde `CMA045`. La pantalla muestra el piso y
   suma lo que falta al adicional por horas de cargue con un clic.
4. Se envía el cumplido (proceso 6) con la fecha de entrega de documentos
   (sin ella, `CMA140`) y la vía del manifiesto.

### 8.6 Cuadro pagos

- Cada **manifiesto expedido entra solo** (una fila por remesa); los viajes
  **sin manifiesto** (urbanos o planillados por el cliente) se crean a mano.
- **Recorrido de los papeles:** en ruta → con el conductor → parqueadero →
  oficina de Don Alexander → radicados. Parqueadero y oficina solo para
  CORAME / Cartones América.
- **El estado se calcula de los datos** con los colores del Excel: en proceso
  (blanco), sin radicar (morado), radicado (verde), facturado sin datos (azul),
  revisado por contabilidad (naranja) y **todo pagado** (amarillo: factura
  cobrada, saldo del tercero pagado y anticipos pagados a la bomba).
- Flete **por kilo** (peso real × tarifa) o **fijo**. Una factura puede cubrir varios viajes.
- A los **terceros** se les paga 15 días después de descargar; la flota propia
  (Transportes López y Transportes MYC) no tiene saldo de tercero.

### 8.7 Sesiones y usuarios

- Contraseñas con **scrypt** y sal; comparación en tiempo constante.
- La sesión es un token aleatorio en cookie **HttpOnly**; en la base solo se
  guarda su hash. Vence tras 12 horas sin actividad.
- 5 intentos fallidos bloquean el login 10 minutos.
- Los usuarios nuevos reciben una clave temporal (por correo) que deben cambiar al entrar.

---

## 9. Integración con el RNDC

Todos los mensajes van al método `AtenderMensajeRNDC` del Web Service SOAP.

| Tipo de solicitud | Uso |
|---|---|
| **1** | Registrar (expedir, cumplir, anular) |
| **3** | Consultar documentos propios (solo lectura): radicados, cumplidos, GPS |
| **6** | Maestros especiales (solo lectura): placa en el RNA, SICETAC |

| Proceso | Qué hace | Dónde |
|---|---|---|
| 3 | Expedir remesa | `construirDatosRemesa` |
| 4 | Expedir manifiesto | `construirDatosManifiesto` |
| 5 | Cumplir remesa | `construirDatosCumplidoRemesa` |
| 6 | Cumplir manifiesto | `construirDatosCumplidoManifiesto` |
| 9 | Anular remesa | `construirDatosAnularRemesa` |
| 28 | Anular cumplido de remesa | `construirDatosAnularCumplidoRemesa` |
| 32 | Anular manifiesto | `construirDatosAnularManifiesto` |
| 45 | Cumplido inicial del GPS (consulta) | `leerCumplidoInicial` |
| 48 | Estado de una placa en el RNA (consulta) | `consultarPlaca` |
| 54 | Anular cumplido inicial | `construirDatosAnularCumplidoInicial` |
| 26 | SICETAC (consulta) | `consultarSicetac` |

**Protecciones:**
- El cliente de consultas (`soloConsultas`) rechaza antes de salir cualquier
  mensaje que no sea de tipo 3 o 6.
- Solo se reintenta ante fallas de red, nunca ante un rechazo del RNDC.
- Una respuesta sin radicado ni error se trata como fallo, para no dar por
  expedido algo que quizá no lo está.

**Errores frecuentes:**

| Código | Significado | Qué hace el sistema |
|---|---|---|
| `MAN045` | Flete por debajo del piso SICETAC al expedir | Muestra el piso de la vía al despachar |
| `CMA045` | Valor a pagar del cumplido por debajo del piso | Calcula el piso con horas desde la llegada y lo completa |
| `CMA140` | Falta la fecha de entrega de documentos | La pide siempre |
| `CMA273` | El FOPAT no es exactamente el 0,1 % del valor final | Lo calcula sobre el valor final |
| `CRE111` | Tiempos distintos a los del GPS | No reenvía los del GPS si no se cambiaron |
| `CRE080`, `CRE090`, `CRE130`, `CRE150`, `CRE160` | Faltan tiempos de llegada o salida | Pide los seis tiempos |
| `ACR070` | No se puede anular el cumplido de la remesa | La remesa no está cumplida o el manifiesto ya lo está |
| `RNDC11` | Documento no encontrado (en consultas) | Se interpreta como "no existe" |
| `RNDC13` | SICETAC: límite de consultas | Usa la última respuesta guardada |
| `DUPLICADO:<n>` | El documento ya existía | Permite adoptarlo con ese radicado |

---

## 10. Modelo de datos

Las tablas se crean al arrancar (`initSchema`).

| Tabla | Contenido |
|---|---|
| `vehiculos` | Placa, configuración, titular, flota (López / MYC / tercero), GPS, vencimientos, FOPAT |
| `remolques` | Placa, ejes, capacidad y vencimientos |
| `conductores` | Cédula, nombre, licencia y su vencimiento |
| `terceros` | Clientes, remitentes y destinatarios con sede, municipio y coordenadas |
| `municipios` | Maestro DIVIPOLA |
| `rutas` | Rutas origen-destino (en desuso: la ruta sale de la plantilla) |
| `vias` | Vías (CODVIA) de cada par origen-destino con su piso SICETAC |
| `sicetac_respuestas` | Última respuesta buena de SICETAC por filtros (caché ante el límite) |
| `empresas_monitoreo` | Proveedores de GPS registrados en el RNDC |
| `parametros_empresa` | Póliza de carga, aseguradora, retención y FOPAT por defecto |
| `plantillas_viaje` | Cliente, remitente, destinatario, mercancía, tiempos pactados y flete |
| `viajes` | Cada manifiesto: estado, radicados, valores, cumplido, anulación y usuarios |
| `viaje_remesas` | Las remesas de cada viaje con su consecutivo, radicado, estado y cumplido |
| `cuadro_viajes` | Filas del Cuadro pagos (con o sin manifiesto) |
| `cuadro_anticipos` | Anticipos entregados por las bombas aliadas |
| `cuadro_notas` | Notas de cada viaje con autor y fecha |
| `bombas` | Bombas aliadas |
| `usuarios`, `sesiones`, `recuperaciones` | Cuentas, sesiones abiertas (hash del token) y códigos de recuperación |

**Estados del viaje:** `PENDIENTE` → `CONFIRMADO` (expedido) → `CUMPLIDO`, o
`ANULADO`. Errores: `VALIDACION_ERROR`, `REMESA_ERROR`, `MANIFIESTO_ERROR`,
`ANULACION_ERROR`. Transitorios mientras se envía: `REINTENTANDO`,
`ANULANDO`, `CUMPLIENDO`.

**Estados de la remesa:** `PENDIENTE`, `CREADA`, `CUMPLIENDO`, `CUMPLIDA`,
`ANULADA` o `ERROR`.

---

## 11. API REST

Todas las rutas, salvo login y recuperación de contraseña, exigen sesión.

<!-- RUTAS:INICIO -->
| Método | Ruta | Qué hace |
|---|---|---|
| `POST` | `/api/auth/login` | Inicio de sesion con email y contrasena. El mensaje de error es el mismo para email inexistente y clave errada: no revela que correos tienen cuenta. |
| `POST` | `/api/auth/logout` | Cierra la sesion del token de la cookie (si hay) y borra la cookie. Responde 204 sin cuerpo. |
| `GET` | `/api/auth/sesion` | Quien soy: lo usa el frontend al abrir para saber si hay sesion. |
| `PUT` | `/api/auth/preferencias` | Preferencias propias: por ahora el modo de la pantalla ('oscuro', 'claro' o 'auto' por la hora). |
| `GET` | `/api/auth/inicio` | Su inicio personalizado: { tarjetas } (null = usa el inicio de su rol). |
| `PUT` | `/api/auth/inicio` | Guarda su inicio personalizado ({ tarjetas: [{ id, x, y, w, h }] }). |
| `DELETE` | `/api/auth/inicio` | Vuelve al inicio de su rol. |
| `POST` | `/api/auth/cambiar-clave` | Cambiar la propia contrasena (obligatorio tras una clave temporal). |
| `POST` | `/api/auth/recuperar` | Paso 1: pedir un codigo. La respuesta es la MISMA exista o no el correo: no revela que cuentas existen. Tras 5 pedidos seguidos para el mismo correo, se bloquea un rato. |
| `POST` | `/api/auth/recuperar/confirmar` | Paso 2: con el codigo recibido, crear la contrasena nueva. |
| `GET` | `/api/catalogo/remolques` | Todos los remolques. |
| `POST` | `/api/catalogo/remolques` | Crea un remolque (placa en mayuscula). 201 con el creado. |
| `PUT` | `/api/catalogo/remolques/:id` | Edita solo los campos enviados. |
| `GET` | `/api/catalogo/vehiculos/:id/gps` | Link, usuario y clave (descifrada) de la plataforma GPS del vehiculo, para revisar a que hora salio del cargue mientras se despacha. Es la unica ruta que entrega la clave. |
| `GET` | `/api/catalogo/vehiculos` | Vehiculos del catalogo (sin los eliminados). |
| `POST` | `/api/catalogo/vehiculos` | Crea un vehiculo. |
| `DELETE` | `/api/catalogo/vehiculos/:id` | "Elimina" un vehiculo: borrado logico. Sale del catalogo, del despacho y de las alertas, pero se conserva para los viajes que ya lo usaron. |
| `PUT` | `/api/catalogo/vehiculos/:id` | Edicion completa de un vehiculo desde el catalogo. |
| `GET` | `/api/catalogo/conductores` | Todos los conductores. |
| `POST` | `/api/catalogo/conductores` | Crea un conductor (cedula por defecto). 201 con el creado. |
| `PUT` | `/api/catalogo/conductores/:id` | Edita los campos enviados. La cedula queda solo con digitos, la categoria en mayuscula; cedula y nombre no pueden quedar vacios. |
| `GET` | `/api/catalogo/terceros` | Clientes, remitentes y destinatarios. |
| `POST` | `/api/catalogo/terceros` | Crea un cliente, remitente o destinatario. |
| `PUT` | `/api/catalogo/terceros/:id` | Edita los campos enviados. NIT y nombre obligatorios; el municipio debe ser un codigo DIVIPOLA de 8 digitos. |
| `POST` | `/api/catalogo/:maestro/:id/rndc` | Crea o actualiza en el RNDC el tercero, conductor, vehiculo o remolque con los datos que tiene hoy el catalogo (procesos 11 y 12, ver src/rndc/maestros.ts). Responde { ok, radicado, yaEstabaIgual, error } y deja el resultado guardado en la fila. |
| `GET` | `/api/catalogo/rutas` | Rutas guardadas (tabla en desuso). |
| `POST` | `/api/catalogo/rutas` | Crea una ruta origen-destino (tabla en desuso). |
| `GET` | `/api/catalogo/municipios` | Para elegir la ruta de una plantilla por nombre y no por codigo. Puede venir vacio si aun no se importo el CSV de municipios. |
| `GET` | `/api/catalogo/monitoreo` | Empresas de monitoreo de flota activas. |
| `POST` | `/api/catalogo/monitoreo` | Registra (o reactiva) una empresa de monitoreo de flota con NIT (maximo 15 digitos) y nombre. |
| `PUT` | `/api/catalogo/monitoreo/:id` | Cambia NIT y/o nombre de una empresa de monitoreo. |
| `DELETE` | `/api/catalogo/monitoreo/:id` | Desactiva la empresa de monitoreo (204). |
| `PUT` | `/api/catalogo/vehiculos/:id/monitoreo` | Fija el proveedor de GPS por defecto de un vehiculo. |
| `GET` | `/api/catalogo/vias/sicetac` | Vias consultadas en linea a SICETAC para un par de municipios. |
| `GET` | `/api/catalogo/vias` | Vias guardadas de un par de municipios (codigos DIVIPOLA de 8 digitos), la estandar primero. |
| `POST` | `/api/catalogo/vias` | Guarda o actualiza una via (CODVIA) de un par origen-destino con su descripcion y, si se conoce, su valor SICETAC. |
| `GET` | `/api/catalogo/tarifas/rutas` | Rutas existentes con su rango de tarifas, para ver donde hay dispersion. |
| `GET` | `/api/catalogo/tarifas/previsualizar` | Plantillas afectadas por una ruta, para revisar ANTES de actualizar. |
| `PUT` | `/api/catalogo/tarifas` | Aplica la nueva tarifa a todas las plantillas de la ruta. |
| `GET` | `/api/catalogo/alertas` | El RNDC valida SOAT, tecnomecanica y licencia contra la fecha de descargue, no contra hoy: conviene ver lo que vence pronto y no solo lo vencido. |
| `GET` | `/api/catalogo/parametros` | Parametros de la empresa, sus datos fijos (nombre, NIT) y el aviso de vigencia de la poliza de carga. |
| `PUT` | `/api/catalogo/parametros` | Guarda los parametros de la empresa. Solo cambian los campos que llegan: un guardado parcial no borra la poliza. |
| `GET` | `/api/catalogo/contrato-terceros` | La plantilla vigente del contrato de transporte con los terceros y sus marcadores. |
| `PUT` | `/api/catalogo/contrato-terceros` | PUT /api/catalogo/contrato-terceros { texto }: guarda una version nueva de la plantilla (los contratos ya mandados conservan la suya). |
| `GET` | `/api/catalogo/documentos-empresa` | Documentos con vencimiento de Transportes Lopez y M&C. |
| `POST` | `/api/catalogo/documentos-empresa` | Agrega uno ({ empresa, nombre, numero?, fechaVencimiento?, nota? }). Devuelve la lista. |
| `PUT` | `/api/catalogo/documentos-empresa/:id` | Lo cambia (por ejemplo, la fecha al renovarlo). Devuelve la lista. |
| `DELETE` | `/api/catalogo/documentos-empresa/:id` | Lo borra (queda en la papelera). Devuelve la lista. |
| `GET` | `/api/catalogo/plantillas` | Plantillas activas con sus terceros. |
| `DELETE` | `/api/catalogo/plantillas/:id` | "Elimina" una plantilla (en realidad la desactiva: ver plantillas.desactivar en el repo). No se borra de verdad porque el historial de viajes y remesas la referencia por id. |
| `POST` | `/api/catalogo/plantillas` | Valida el cuerpo (plantillaDesdeCuerpo) y crea la plantilla. 422 con el problema si algo no es valido. |
| `PUT` | `/api/catalogo/plantillas/:id` | Edita una plantilla. |
| `GET` | `/api/catalogo/perfiles-vehiculos` | Perfil de los vehiculos que no son de terceros. |
| `GET` | `/api/catalogo/perfiles-vehiculos/:placa` | Perfil de un vehiculo (404 si es de un tercero o no existe). |
| `GET` | `/api/cuadro` | Todos los viajes del cuadro (sincroniza antes los manifiestos). |
| `GET` | `/api/cuadro/bombas` | Catalogo de bombas aliadas. |
| `POST` | `/api/cuadro/bombas` | Crea una bomba ({ nombre, ciudad }). Devuelve su id. |
| `PUT` | `/api/cuadro/bombas/:bombaId` | Cambia nombre, ciudad o activa; devuelve la lista. |
| `GET` | `/api/cuadro/anticipos` | Todos los tramos de anticipo (ida y vuelta), lo mas reciente primero. |
| `POST` | `/api/cuadro/anticipos/importar/previa` | Propone el viaje de cada fila del Excel de anticipos ({ filas }). No guarda nada. |
| `POST` | `/api/cuadro/anticipos/importar` | Carga las filas confirmadas ({ filas: [{ ...fila, viajeId }] }). |
| `POST` | `/api/cuadro/pagos/importar/previa` | Propone que hacer con cada fila del Excel de pagos de meses anteriores ({ filas }). No guarda nada. Solo el rol total. |
| `POST` | `/api/cuadro/pagos/importar` | Crea y completa los viajes confirmados ({ filas: [{ ...propuesta, accion }] }). Solo el rol total. |
| `GET` | `/api/cuadro/anticipos/revisar` | Anticipos que probablemente estan en el viaje equivocado (vueltas viejas o lejanas, vueltas sin ida, viajes con varios anticipos, posibles duplicados), con los viajes propuestos. |
| `POST` | `/api/cuadro/anticipos/revisar/ok` | Marca un caso "esta bien asi" ({ clave }). Devuelve los casos. |
| `GET` | `/api/cuadro/anticipos/resumen` | Deuda, pagado, abonado por el socio, pendiente y cupo con la bomba. |
| `PUT` | `/api/cuadro/anticipos/parametros` | Cupo de credito con la bomba y precio por galon sugerido ({ cupoBomba, precioGalonBomba }). Va antes de /anticipos/:anticipoId para que "parametros" no se tome como id. |
| `GET` | `/api/cuadro/anticipos/descuentos-galon` | Descuento por galon de cada bomba vigente en esa fecha (hoy si no se da). |
| `PUT` | `/api/cuadro/anticipos/descuentos-galon` | Descuento por galon de las bombas desde una fecha ({ vigenteDesde?, descuentos: [{ bombaId, descuentoGalon }] }). |
| `POST` | `/api/cuadro/anticipos/juntar` | Junta dos tanqueos de la misma placa como ida y vuelta ({ ida, vuelta }: ids de tanqueo). Devuelve el cuadro. |
| `POST` | `/api/cuadro/anticipos/separar/:tanqueoId` | Separa la vuelta de un tanqueo de ida y vuelta. |
| `GET` | `/api/cuadro/relaciones-bomba` | Facturas (relaciones de vales) de la bomba ya cruzadas. |
| `POST` | `/api/cuadro/relaciones-bomba/previa` | Propone el tanqueo de cada vale ({ numero, vales }). No guarda. |
| `POST` | `/api/cuadro/relaciones-bomba` | Guarda la relacion y cruza los tanqueos ({ numero, fecha, nota, vales }). |
| `PUT` | `/api/cuadro/relaciones-bomba/:relacionId/pago` | Fecha de pago de la factura ({ fechaPago }; vacia la quita). |
| `PUT` | `/api/cuadro/relaciones-bomba/:relacionId/vencimiento` | Fecha de vencimiento de la factura ({ fechaVencimiento }). |
| `GET` | `/api/cuadro/reportes/bomba` | Estado de cuenta con la bomba (deuda al inicio, prestamos, abonos de los socios, pagos de la empresa, deuda al final) y lo prestado por mes, bomba y empresa. |
| `GET` | `/api/cuadro/pagos-bomba` | Pagos a la bomba (facturas de la quincena menos abonos de los socios). |
| `POST` | `/api/cuadro/pagos-bomba` | Registra el pago ({ relaciones, abonos, fecha, referencia }). Devuelve los pagos. |
| `DELETE` | `/api/cuadro/pagos-bomba/:pagoId` | Deshace un pago a la bomba. |
| `DELETE` | `/api/cuadro/relaciones-bomba/:relacionId` | Borra la relacion y deshace el cruce. |
| `GET` | `/api/cuadro/abonos-socio` | Abonos del socio a la bomba, con sus viajes. |
| `POST` | `/api/cuadro/abonos-socio` | Registra un abono ({ socio, fecha, nota, viajes: [{ cuadroViajeId, valor }] }). |
| `PUT` | `/api/cuadro/abonos-socio/:abonoId/cruce` | Lo marca cruzado o por cruzar ({ cruzado, fecha }). Devuelve los abonos. |
| `DELETE` | `/api/cuadro/abonos-socio/:abonoId` | Borra un abono. |
| `PUT` | `/api/cuadro/anticipos/:anticipoId` | Fecha de pago, nota, viaje o datos del cruce (galones, precio y descuento: recalcula el combustible) de un tramo. |
| `DELETE` | `/api/cuadro/anticipos/:anticipoId` | Borra un tramo de anticipo desde el cuadro de anticipos (por ejemplo, uno mal creado). Como el Cuadro pagos y la Rentabilidad suman los anticipos de esta tabla, tambien sale de alli. Si es la ida, se va con ella la vuelta que aun no tiene viaje. |
| `PUT` | `/api/cuadro/tanqueos/:tanqueoId` | Factura de la bomba (numero, fecha) o la bomba del tanqueo. |
| `GET` | `/api/cuadro/tarifas` | La matriz de fletes. |
| `PUT` | `/api/cuadro/tarifas` | Reemplaza la matriz completa con la importada del Excel ({ tarifas: [{ nombre, razonSocial, valor, tipo, pesoMinimoKg, observaciones }] }). |
| `POST` | `/api/cuadro/tarifas` | Agrega una tarifa a la matriz ({ nombre, razonSocial, valor, tipo, ... }). |
| `PUT` | `/api/cuadro/tarifas/:tarifaId` | Cambia una tarifa y la devuelve (404 si no existe). |
| `PUT` | `/api/cuadro/tarifas/:tarifaId/vigencias` | Agrega (o corrige, misma fecha) un valor de la tarifa desde una fecha ({ desde, valor, valorAcordado?, tipoAcordado? }). Devuelve la matriz. Ver src/tarifasVigencias.ts. |
| `DELETE` | `/api/cuadro/tarifas/:tarifaId/vigencias/:id` | Borra un valor (rige el anterior). Devuelve la matriz. |
| `GET` | `/api/cuadro/tarifas/:tarifaId/recalculo` | Viajes de la tarifa con un flete distinto al de la vigencia de su fecha. |
| `POST` | `/api/cuadro/tarifas/:tarifaId/recalculo` | Pone en esos viajes ({ ids }) el flete de su vigencia (no los facturados). |
| `POST` | `/api/cuadro/por-facturar/:id/quitar` | Quita el viaje del envio a facturacion ({ motivo }); no se factura. |
| `DELETE` | `/api/cuadro/por-facturar/:id/quitar` | Devuelve el viaje al envio a facturacion. |
| `GET` | `/api/cuadro/por-facturar` | Viajes listos para facturar (y los ya enviados sin fecha de factura), y los quitados del envio. |
| `POST` | `/api/cuadro/enviar-facturacion` | Guarda en cada viaje lo que va en el cuadro de la contadora ({ filas: [{ id, tarifaFleteId, tipo, valorTon, pesoFacturadoKg, total, remision, notaFactura, facturaNumero }] }). |
| `POST` | `/api/cuadro/facturar` | Asigna una misma factura a varios viajes. |
| `GET` | `/api/cuadro/:id` | Un viaje con sus anticipos y notas (404 si no existe). |
| `POST` | `/api/cuadro` | Crea un viaje sin manifiesto (urbano o planillado por el cliente). Placa, empresa y fecha obligatorias. Devuelve el viaje creado. |
| `PUT` | `/api/cuadro/:id` | Guarda los campos enviados (papeles, flete, factura, pagos...) y devuelve el viaje actualizado. |
| `POST` | `/api/cuadro/:id/confirmar-flete` | Deja como revisado el flete que puso SOFI (no cambia el valor). |
| `POST` | `/api/cuadro/:id/unir` | Une un viaje anulado con su reemplazo ({ nuevaId }), lo que sugiere el detalle del anulado. Devuelve el viaje que queda. |
| `POST` | `/api/cuadro/:id/tarifa` | Pone el flete de una tarifa de la matriz elegida a mano ({ tarifaFleteId }) y devuelve el viaje actualizado. |
| `DELETE` | `/api/cuadro/:id` | Borra un viaje creado a mano. Los que tienen manifiesto no se borran aqui (409): se anulan desde Viajes. |
| `POST` | `/api/cuadro/:id/revision` | Marca o quita la revision de CONTABILIDAD o GERENCIA ({ quien, revisado, fecha? }), con el usuario y la hora. Con fecha ("AAAA-MM-DD") queda revisado ese dia (o se le cambia la fecha). |
| `POST` | `/api/cuadro/:id/notas` | Agrega una nota ({ texto }) con su autor. |
| `DELETE` | `/api/cuadro/:id/notas/:notaId` | Borra una nota. |
| `POST` | `/api/cuadro/:id/anticipos/revisar` | Avisos si el anticipo se repite con los de la misma placa ese dia (mismo valor, o suma de otros). No guarda. |
| `POST` | `/api/cuadro/:id/anticipos` | Registra un anticipo de bomba ({ bombaId, valor, fecha, fechaPago?, nota? }). |
| `PUT` | `/api/cuadro/:id/anticipos/:anticipoId` | Cambia la fecha de pago a la bomba y/o la nota del anticipo. |
| `DELETE` | `/api/cuadro/:id/anticipos/:anticipoId` | Quita un anticipo. |
| `POST` | `/api/despacho` | El "boton unico" del despacho. |
| `POST` | `/api/despacho/remesas/:remesaId/usar-existente` | "Ya existe" en el RNDC: la remesa o el manifiesto quedaron creados en un intento anterior aunque aqui figure el error (por ejemplo, se perdio la respuesta). El RNDC lo dice con "DUPLICADO:<radicado>". |
| `POST` | `/api/despacho/:id/usar-manifiesto-existente` | Adopta un manifiesto que el RNDC reporto como existente ("DUPLICADO:<radicado>"). |
| `GET` | `/api/despacho/:id/datos-rndc` | Todos los datos que el viaje envia (o enviaria) al RNDC, sin enviar nada. Para revisarlos antes de reintentar. |
| `POST` | `/api/despacho/:id/reintentar` | Reintenta un viaje que quedo a medias, despues de corregir lo necesario. |
| `GET` | `/api/despacho/:id/anulacion` | Vista previa: que pasos se van a ejecutar, que motivos acepta el RNDC y como va el tope mensual de anulaciones de manifiestos. |
| `POST` | `/api/despacho/:id/anular` | Anula un viaje en el RNDC, en el orden que exige: 0. si el viaje ya estaba cumplido: el cumplido del manifiesto (29) y luego el de cada remesa cumplida (28). Con el manifiesto cumplido el RNDC no deja anular el cumplido de una remesa (ACR070), y una remesa cumplida no se puede anular (Manual 6.1); 1. cumplido inicial de cada remesa (54): lo genera el satelital y pide el numero del manifiesto, asi que va mientras este exista; 2. el manifiesto (32); 3. cada remesa (9): el RNDC no deja anular una remesa ligada a un manifiesto vigente (ANR030). |
| `POST` | `/api/despacho/remesas/:remesaId/cumplir` | Cumplido de una remesa (proceso 5): reporta los kilos entregados y la hora real de entrada al cargue y al descargue. El RNDC completa la llegada y la salida con el cumplido inicial que genera el GPS [Guia Cumplido 2.3]. |
| `GET` | `/api/despacho/remesas/:remesaId/gps` | Tiempos que ya reporto el GPS, para mostrarlos bloqueados al cumplir. |
| `GET` | `/api/despacho/remesas/:remesaId/cumplido` | Lo que quedo registrado en el cumplido de una remesa: kilos entregados y los seis tiempos, leidos del RNDC (la verdad, incluso si se cumplio en el portal). Si el RNDC no responde, lo que se envio desde este sistema. |
| `POST` | `/api/despacho/remesas/:remesaId/anular-cumplido` | Anula el cumplido de una remesa (proceso 28) para corregirlo y volver a cumplirla. La remesa vuelve a "creada" con los datos que tenia, para corregir solo lo que estaba mal. Si el manifiesto ya esta cumplido, el RNDC lo rechaza (ACR070): primero hay que anular el cumplido del manifiesto. |
| `POST` | `/api/despacho/:id/cumplir/sincronizar` | Adopta lo cumplido en el portal (sincronizarCumplidos) y devuelve lo adoptado, el viaje y sus remesas. Si el RNDC no responde, devuelve el error sin fallar: la ventana sigue con lo local. |
| `GET` | `/api/despacho/:id/cumplir/previa` | Datos para el formulario del cumplido del manifiesto: flete, anticipo, vacios, retencion y FOPAT calculados, tiempos logisticos con el piso SICETAC del cumplido, y los motivos permitidos de adicional y descuento. |
| `POST` | `/api/despacho/:id/cumplir` | Cumple el manifiesto en el RNDC (proceso 6). |
| `GET` | `/api/despacho/:id/manifiesto.pdf` | PDF del manifiesto, tal como lo genera el Ministerio. |
| `POST` | `/api/despacho/:id/contingencia/resuelta` | Ya se imprimio el manifiesto oficial por fuera de SOFI (por ejemplo, desde el portal del RNDC): quita la contingencia pendiente y su alerta. |
| `GET` | `/api/despacho/:id/manifiesto-contingencia` | Manifiesto de contingencia (HTML para imprimir): cuando el RNDC no deja expedir el manifiesto o no entrega su PDF. Lleva los mismos datos que se envian al RNDC, sin QR y con el aviso de contingencia. El viaje queda marcado y con alerta hasta que se imprime el oficial. ?motivo= el error que se vio. |
| `GET` | `/api/despacho/:id/preoperacional-conductor` | Si el viaje lo necesita, si ya esta lleno (y por quien, y que reporto), el ultimo enlace y el celular del conductor. |
| `POST` | `/api/despacho/:id/preoperacional-conductor` | Id/preoperacional-conductor { celular }: crea el enlace del conductor (anula el anterior) y devuelve el enlace y el mensaje de WhatsApp. Guarda el celular en la ficha del conductor. |
| `GET` | `/api/despacho/:id/contrato` | Si al viaje se le puede mandar contrato, como va (sin mandar, pendiente, firmado, firmado pero cambio algo), el celular del propietario (de la ficha del tercero o de un contrato anterior) y los marcadores que el viaje no alcanza a llenar. |
| `POST` | `/api/despacho/:id/contrato` | Id/contrato { celular }: arma el contrato del viaje con la plantilla vigente y los datos del viaje (anula el anterior) y devuelve el enlace de firma y el mensaje para WhatsApp. Guarda el celular en la ficha del tercero. |
| `GET` | `/api/despacho/:id/contrato/documento` | El contrato del viaje para leer o imprimir (con la constancia si esta firmado). |
| `GET` | `/api/despacho/:id/orden` | La orden de viaje (documento aparte del contrato) para imprimir o mandar. |
| `GET` | `/api/despacho/remesas/:remesaId/imprimir` | Impresion de una remesa. |
| `GET` | `/api/despacho/:id/remesas` | Remesas de un viaje, con su consecutivo y radicado. |
| `GET` | `/api/despacho/sugerencias/:vehiculoId` | Remolque y conductor para un vehiculo: primero el habitual que se configuro en Flota (placaRemolque y cedulaConductorHabitual), que siempre prevalece; si no hay, el que mas ha usado en sus ultimos viajes. Si el mas usado es otro, va aparte como alternativa (masUsado) para mostrarla como sugerencia, sin cambiar lo configurado. El despachador puede cambiar todo. |
| `GET` | `/api/despacho/siguiente-consecutivo` | Siguiente numero disponible, para precargar el campo del despacho. Se puede cambiar: lo devuelto es una sugerencia, no una reserva. |
| `GET` | `/api/despacho/consecutivos` | Libro de consecutivos: una fila por remesa (la hoja de control de la empresa). |
| `PUT` | `/api/despacho/consecutivos/sin-manifiesto/:cuadroViajeId` | CuadroViajeId { codMunicipioCargue, producto, remitente*, codMunicipioDescargue, destinatario* }: datos de carga escritos a mano de un viaje sin manifiesto (mandan sobre las reglas; vacio = la regla). |
| `GET` | `/api/despacho/:id/detalle` | Todo lo que se registro al despachar un viaje, para leerlo en una sola ventana: documentos y radicados, vehiculo y conductores, cada remesa con sus partes y su mercancia, valores, tiempos pactados, y quien hizo que. |
| `GET` | `/api/despacho/sincronizacion` | Estado de la sincronizacion automatica con el RNDC. |
| `POST` | `/api/despacho/sincronizacion` | Sincroniza ya con el RNDC (los ultimos dias, o todo desde septiembre con { completa: true }) y devuelve lo que cambio. |
| `GET` | `/api/despacho/historial` | Todos los viajes (la tabla pagina de a 50 en el navegador). A los manifiestos vigentes sin cumplir cuya cita de descargue ya paso les agrega el plazo del cumplido (5 dias habiles). |
| `GET` | `/api/despacho/errores-rndc` | Historial de los errores del RNDC al despachar (remesas y manifiestos), del mas reciente al mas viejo. Ver src/rndc/historialErrores.ts. |
| `GET` | `/api/despacho/fopat` | FOPAT causado por mes, con lo que falta pagar a la DIAN. |
| `POST` | `/api/despacho/fopat/pagar` | Marca un lote de manifiestos como incluidos en un pago de FOPAT. |
| `GET` | `/api/despacho/:id` | Detalle de un viaje con sus remesas. |
| `GET` | `/api/seguimiento/alertas` | Alertas de papeles, facturacion y cartera. |
| `GET` | `/api/seguimiento/papeles` | Viajes sin factura con su alerta de papeles y de facturacion. |
| `POST` | `/api/seguimiento/papeles/:id` | Registra lo que se supo de los papeles ({ estadoPapeles?, papelesTiene?, papelesCompletos?, papelesFaltan?, nota? }). Devuelve el viaje del cuadro actualizado (404 si no existe). |
| `GET` | `/api/seguimiento/cartera` | Facturas por cobrar, totales por cliente y facturados sin datos. Con dueno (MAURICIO, CELSO, MILLER, LUISA o TERCEROS), solo la parte de los vehiculos de ese dueno. |
| `GET` | `/api/seguimiento/anticipos-empresas` | Viajes con anticipo que da la empresa (Zorro, Aburra Limpio, sin manifiesto) y lo que debe cada cliente. |
| `POST` | `/api/seguimiento/anticipos-empresas/pago` | La empresa pago el anticipo de esos viajes ({ ids, fecha }). |
| `GET` | `/api/seguimiento/terceros` | Viajes de vehiculos terceros con lo que se les paga (valor pactado - anticipos - retenciones si aplican) y el resumen por tercero. |
| `POST` | `/api/seguimiento/terceros/nombres/previa` | A que vehiculos se le pone cada nombre de la Matriz Terceros ({ terceros: [{ nombre, cedula, placas }] }). No guarda. |
| `POST` | `/api/seguimiento/terceros/nombres` | Pone esos nombres como titular de los vehiculos. |
| `GET` | `/api/seguimiento/rentabilidad` | Todos los viajes no anulados con su grupo (TERCEROS, CELSO, MAURICIO...) y lo que deja cada uno (ver src/rentabilidad.ts). |
| `GET` | `/api/seguimiento/rentabilidad/excedentes` | Los acuerdos de excedente con su control (viajes, factura, acordado, diferencia y saldo que se le debe al cliente) y las tarifas de la matriz (ver src/excedentes.ts). |
| `PUT` | `/api/seguimiento/rentabilidad/excedentes/acuerdos` | Crea o cambia el acuerdo de un cliente ({ id?, cliente, desde, saldoInicial, nota }). |
| `GET` | `/api/seguimiento/rentabilidad/matrices` | Comisiones y retenciones por cliente como rigen en esa fecha (hoy si no se da). |
| `PUT` | `/api/seguimiento/rentabilidad/matrices` | Guarda las matrices desde una fecha ({ vigenteDesde?, comisiones?, retenciones? }); los viajes anteriores conservan sus valores. |
| `GET` | `/api/seguimiento/rentabilidad/parametros` | El "% empresa" (carros de Transportes Lopez) y los despachos por tonelada (Cartones America). |
| `PUT` | `/api/seguimiento/rentabilidad/parametros` | Cambia el "% empresa", los despachos por tonelada y desde que fecha cuenta cada uno ({ pctEmpresa?, pctEmpresaDesde?, despachosPorTon?, despachosDesde? }). Solo el rol total. |
| `GET` | `/api/seguimiento/rentabilidad/liquidaciones` | Liquidaciones a los duenos ya registradas. |
| `GET` | `/api/seguimiento/rentabilidad/liquidaciones/gastos` | Gastos de los carros del grupo sin descontar al dueno (solo los carros que el rol ve). |
| `POST` | `/api/seguimiento/rentabilidad/liquidaciones` | Registra la liquidacion a un dueno, marca sus viajes como pagados y los gastos elegidos como descontados ({ grupo, nombre?, fecha, ids, conceptos, pagado?, gastos?, gastosDesde? }). |
| `DELETE` | `/api/seguimiento/rentabilidad/liquidaciones/:id` | Anula la ultima liquidacion de un grupo. |
| `POST` | `/api/seguimiento/terceros/pago` | Se le pago al tercero esos viajes ({ ids, fecha, cuentaCobro? }). |
| `GET` | `/api/seguimiento/notas-credito` | Las notas credito (todas o las de una factura). |
| `POST` | `/api/seguimiento/notas-credito` | Registra la nota credito de una factura anulada ({ numero, fecha, empresa, facturaAnulada, facturaReemplazo?, valor?, motivo? }). |
| `DELETE` | `/api/seguimiento/notas-credito/:id` | Borra una nota credito (si se digito mal). |
| `GET` | `/api/seguimiento/cartera/anticipos` | Los anticipos del cliente de una factura. |
| `POST` | `/api/seguimiento/cartera/anticipos` | Registra un anticipo del cliente ({ facturaNumero, empresa, valor, fecha }). |
| `DELETE` | `/api/seguimiento/cartera/anticipos/:id` | Borra un anticipo del cliente (si se digito mal). |
| `POST` | `/api/seguimiento/cartera/importar/previa` | Propone como cargar cada factura del Excel "Cartera Total" ({ facturas }): saldo sin viaje o ligada a sus viajes. No guarda nada. |
| `POST` | `/api/seguimiento/cartera/importar` | Carga las facturas confirmadas ({ facturas }). |
| `PUT` | `/api/seguimiento/cartera/plazos` | Plazo y contacto de cobro de un cliente. |
| `GET` | `/api/seguimiento/cartera/gestiones` | Gestiones de cobro de una factura. |
| `POST` | `/api/seguimiento/cartera/gestiones` | Anota una gestion de cobro ({ facturaNumero, empresa, texto, compromisoPago? }). Devuelve las de esa factura. |
| `POST` | `/api/seguimiento/cartera/pago` | Pago de una factura ({ facturaNumero, empresa, fecha }). |
| `GET` | `/api/usuarios` | Lista de usuarios del sistema. |
| `POST` | `/api/usuarios` | Crea un usuario con una clave temporal. |
| `PUT` | `/api/usuarios/:id` | Cambia nombre, estado activo y/o rol (TOTAL, ADMINISTRATIVO o MYC; siempre queda al menos uno total). |
| `POST` | `/api/usuarios/:id/restablecer-clave` | Genera una clave temporal nueva y cierra las sesiones de ese usuario. |
<!-- RUTAS:FIN -->

---

## 12. Referencia de funciones

Generada a partir de los comentarios del código con `npm run docs`. Cada
entrada indica la firma, el tipo (función, método, componente, ruta) y qué
hace y cómo.

<!-- REFERENCIA:INICIO -->
_1709 funciones, componentes, métodos y rutas en 106 archivos._

- [`src/accesos.ts`](#srcaccesosts) (7)
- [`src/alertas.ts`](#srcalertasts) (5)
- [`src/anticipos.ts`](#srcanticiposts) (39)
- [`src/auth.ts`](#srcauthts) (38)
- [`src/bitacora.ts`](#srcbitacorats) (13)
- [`src/calculoConductores.ts`](#srccalculoconductorests) (24)
- [`src/calculoDeudas.ts`](#srccalculodeudasts) (3)
- [`src/calculoNomina.ts`](#srccalculonominats) (19)
- [`src/calculoUtilidades.ts`](#srccalculoutilidadests) (18)
- [`src/cargaSinManifiesto.ts`](#srccargasinmanifiestots) (6)
- [`src/cifrado.ts`](#srccifradots) (4)
- [`src/clientesCobro.ts`](#srcclientescobrots) (3)
- [`src/conductores.ts`](#srcconductorests) (48)
- [`src/config.ts`](#srcconfigts) (3)
- [`src/consecutivos.ts`](#srcconsecutivosts) (5)
- [`src/contexto.ts`](#srccontextots) (1)
- [`src/contingencia.ts`](#srccontingenciats) (9)
- [`src/contratosTerceros.ts`](#srccontratostercerosts) (32)
- [`src/correo.ts`](#srccorreots) (9)
- [`src/cuadro.ts`](#srccuadrots) (50)
- [`src/cuentasPagar.ts`](#srccuentaspagarts) (26)
- [`src/cuentasRepuestos.ts`](#srccuentasrepuestosts) (3)
- [`src/cuentasVehiculo.ts`](#srccuentasvehiculots) (2)
- [`src/db.ts`](#srcdbts) (4)
- [`src/deudasSocios.ts`](#srcdeudassociosts) (19)
- [`src/documentosEmpresa.ts`](#srcdocumentosempresats) (7)
- [`src/duenos.ts`](#srcduenosts) (1)
- [`src/excedentes.ts`](#srcexcedentests) (7)
- [`src/facturacion.ts`](#srcfacturacionts) (13)
- [`src/fechas.ts`](#srcfechasts) (1)
- [`src/flota.ts`](#srcflotats) (1)
- [`src/gastos.ts`](#srcgastosts) (52)
- [`src/gps.ts`](#srcgpsts) (44)
- [`src/importaciones.ts`](#srcimportacionests) (14)
- [`src/importarPagos.ts`](#srcimportarpagosts) (14)
- [`src/index.ts`](#srcindexts) (1)
- [`src/inicioResumen.ts`](#srcinicioresuments) (20)
- [`src/inicioUsuario.ts`](#srciniciousuariots) (6)
- [`src/inventario.ts`](#srcinventariots) (39)
- [`src/liquidacionDuenos.ts`](#srcliquidacionduenosts) (15)
- [`src/nomina.ts`](#srcnominats) (48)
- [`src/nominaVehiculos.ts`](#srcnominavehiculosts) (4)
- [`src/ordenesCarga.ts`](#srcordenescargats) (18)
- [`src/perfilVehiculos.ts`](#srcperfilvehiculosts) (3)
- [`src/plataSacada.ts`](#srcplatasacadats) (8)
- [`src/preopConductor.ts`](#srcpreopconductorts) (23)
- [`src/preoperacional.ts`](#srcpreoperacionalts) (14)
- [`src/prorrateo.ts`](#srcprorrateots) (13)
- [`src/proteccion.ts`](#srcproteccionts) (5)
- [`src/proteccionMeses.ts`](#srcproteccionmesests) (4)
- [`src/reglasGastos.ts`](#srcreglasgastosts) (6)
- [`src/relacionesBomba.ts`](#srcrelacionesbombats) (19)
- [`src/rentabilidad.ts`](#srcrentabilidadts) (17)
- [`src/repo.ts`](#srcrepots) (98)
- [`src/reportes.ts`](#srcreportests) (10)
- [`src/respaldos.ts`](#srcrespaldosts) (2)
- [`src/retenciones.ts`](#srcretencionests) (8)
- [`src/revisionAnticipos.ts`](#srcrevisionanticiposts) (12)
- [`src/rndc/builders.ts`](#srcrndcbuildersts) (44)
- [`src/rndc/client.ts`](#srcrndcclientts) (12)
- [`src/rndc/conexion.ts`](#srcrndcconexionts) (4)
- [`src/rndc/consultas.ts`](#srcrndcconsultasts) (16)
- [`src/rndc/estampado.ts`](#srcrndcestampadots) (4)
- [`src/rndc/historialErrores.ts`](#srcrndchistorialerrorests) (5)
- [`src/rndc/maestros.ts`](#srcrndcmaestrosts) (10)
- [`src/rndc/manifiesto-contingencia.ts`](#srcrndcmanifiestocontingenciats) (5)
- [`src/rndc/pdf.ts`](#srcrndcpdfts) (4)
- [`src/rndc/remesa-impresion.ts`](#srcrndcremesaimpresionts) (7)
- [`src/rndc/sicetac.ts`](#srcrndcsicetacts) (14)
- [`src/rndc/sincronizacion.ts`](#srcrndcsincronizacionts) (26)
- [`src/roles.ts`](#srcrolests) (9)
- [`src/routes/auth.ts`](#srcroutesauthts) (10)
- [`src/routes/catalogo.ts`](#srcroutescatalogots) (54)
- [`src/routes/conductores.ts`](#srcroutesconductorests) (24)
- [`src/routes/control.ts`](#srcroutescontrolts) (5)
- [`src/routes/cuadro.ts`](#srcroutescuadrots) (63)
- [`src/routes/cuentasPagar.ts`](#srcroutescuentaspagarts) (17)
- [`src/routes/despacho.ts`](#srcroutesdespachots) (64)
- [`src/routes/firma.ts`](#srcroutesfirmats) (10)
- [`src/routes/gastos.ts`](#srcroutesgastosts) (46)
- [`src/routes/gps.ts`](#srcroutesgpsts) (4)
- [`src/routes/inicio.ts`](#srcroutesiniciots) (1)
- [`src/routes/inventario.ts`](#srcroutesinventariots) (17)
- [`src/routes/nomina.ts`](#srcroutesnominats) (23)
- [`src/routes/ordenesCarga.ts`](#srcroutesordenescargats) (10)
- [`src/routes/preopPublico.ts`](#srcroutespreoppublicots) (7)
- [`src/routes/preoperacional.ts`](#srcroutespreoperacionalts) (8)
- [`src/routes/seguimiento.ts`](#srcroutesseguimientots) (33)
- [`src/routes/usuarios.ts`](#srcroutesusuariosts) (5)
- [`src/routes/utilidades.ts`](#srcroutesutilidadests) (30)
- [`src/scripts/borrar-viaje.ts`](#srcscriptsborrarviajets) (6)
- [`src/scripts/cargar-datos.ts`](#srcscriptscargardatosts) (3)
- [`src/scripts/crear-usuario.ts`](#srcscriptscrearusuariots) (1)
- [`src/scripts/habituales.ts`](#srcscriptshabitualests) (5)
- [`src/scripts/importar.ts`](#srcscriptsimportarts) (10)
- [`src/scripts/probar-correo.ts`](#srcscriptsprobarcorreots) (1)
- [`src/scripts/respaldo.ts`](#srcscriptsrespaldots) (3)
- [`src/scripts/verificar-rndc.ts`](#srcscriptsverificarrndcts) (5)
- [`src/seed.ts`](#srcseedts) (1)
- [`src/seguimiento.ts`](#srcseguimientots) (51)
- [`src/tarifasFlete.ts`](#srctarifasfletets) (19)
- [`src/tarifasVigencias.ts`](#srctarifasvigenciasts) (14)
- [`src/terceros.ts`](#srctercerosts) (13)
- [`src/utilidades.ts`](#srcutilidadests) (44)
- [`src/valorAcordado.ts`](#srcvaloracordadots) (2)
- [`src/vigencias.ts`](#srcvigenciasts) (3)

### `src/accesos.ts`

> Accesos por rol en la API (ver src/roles.ts): filtros de Express por area y
> la visibilidad de cada vehiculo (empresa y visibleTodos) para filtrar las
> cuentas y lo operativo de M&C.

- **`rolDePeticion(req)`** · _función_
  Rol del usuario de la peticion.

- **`exigirArea(area)`** · _función_
  Filtro de Express: deja pasar solo a los roles con esa area.

- **`visibilidadVehiculos()`** · _función_
  Empresa y visibilidad de cada vehiculo, por placa comparable.

- **`filtroCuentas(rol)`** · _función_
  Funcion que dice si el rol ve las cuentas de una placa (TOTAL: todas sin consultar la base).

- **`filtroVehiculos(rol)`** · _función_
  Funcion que dice si el rol ve un vehiculo en lo operativo filtrado (perfil, preoperacional).

- **`accesoCuadro(req, res, next)`** · _función_
  Cuadro pagos: los roles con OPERACION entran a todo. M&C solo puede editar
  desde Rentabilidad los viajes de sus vehiculos (PUT /:id y POST /:id/revision).

- **`accesoSeguimiento(req, res, next)`** · _función_
  Seguimiento: Rentabilidad es de CUENTAS (las matrices solo las cambia el
  rol total) y la liquidacion a duenos de LIQUIDACION; lo demas (cartera, terceros,
  papeles, anticipos de empresas) es de OPERACION. Las alertas de la campana
  a quien no tiene OPERACION le llegan vacias.

### `src/alertas.ts`

> Alertas de vencimiento de documentos.
>
> Por que importa: el RNDC valida SOAT, tecnomecanica y licencia contra la
> fecha mas alta de cita de DESCARGUE del manifiesto, no contra hoy. Un
> documento que vence pasado manana ya bloquea un viaje que descarga el
> viernes. Por eso las alertas miran hacia adelante y no solo a lo vencido.

- **`diasHasta(fecha)`** · _función_
  Dias calendario que faltan para una fecha (negativo si ya paso; null sin fecha).

  Compara solo el dia (en UTC, como se guardan las columnas DATE), no la hora:
  un documento que vence hoy sigue siendo valido hoy.

- **`severidadDe(dias, diasAviso)`** · _función_
  Clasifica una alerta segun los dias que faltan.

  VENCIDO si ya paso la fecha, POR_VENCER si cae dentro del umbral de aviso,
  VIGENTE en otro caso. Sin fecha cuenta como VIGENTE aqui; las alertas sin
  fecha se reportan aparte en revisarDocumentos.

- **`describir(tipo, sujeto, dias)`** · _función_
  Frase para mostrar en pantalla: "SOAT de SKN250 vence en 3 dia(s)", "vence hoy",
  "vencio hace 2 dia(s)" o "sin fecha registrada".

- **`alerta(tipo, sujeto, identificacion, fecha, diasAviso, origen, activo)`** · _función_
  Arma una alerta completa de un documento: calcula los dias restantes, la
  severidad y el mensaje, y guarda de que registro y campo sale la fecha para
  poder corregirla desde la alerta.

- **`revisarVencimientos(diasAviso, incluirInactivos)`** · _función_
  Revisa los vehiculos y conductores activos (los remolques no tienen SOAT ni
  tecnomecanica) y la poliza de carga de la empresa.

  Los registros sin fecha se reportan aparte: no estan vencidos, pero tampoco
  se puede afirmar que esten vigentes, y esa diferencia importa porque el
  despacho si los deja pasar.

### `src/anticipos.ts`

> Anticipos de los viajes: efectivo y combustible (bomba / EDS).
>
> Se llevan de dos formas a la vez (como el Excel "cuadro de anticipos"):
> - Por tanqueo (anticipos_tanqueo): lo que se entrego de una vez en una
>   bomba, que puede cubrir la ida y la vuelta. Es lo que se corrobora con la
>   factura de la bomba.
> - Por viaje (cuadro_anticipos): cada tramo (IDA o VUELTA) con su efectivo y
>   su combustible, sumado al viaje (recorrido / empresa) del cuadro pagos.
>
> Si el anticipo es de ida y vuelta, la vuelta se guarda sin viaje y queda
> pendiente hasta que alguien la asigna; SOFI sugiere el proximo viaje de esa
> placa (viajeSugerido), pero no la asigna solo.
>
> Ida y vuelta en el Excel (y en lo que se cargo de el): no hay columna que lo
> diga; son dos anticipos de la misma placa, el mismo dia y en la misma
> bomba. La pantalla los muestra como posible vuelta para juntarlos con un
> clic (juntarManual); SOFI no los junta solo. parejasIdaYVuelta y
> elegirIdaYVuelta dicen cual seria la ida y cual la vuelta.
>
> Cuentas con la bomba (resumirBomba): lo que se le debe (todo lo entregado en
> la bomba), lo pagado, lo que abono un socio (el Zorro) por algunos viajes y
> el cupo de credito que queda.
>
> Cruce con la relacion quincenal de la bomba: el combustible de cada tramo es
> la formula de la columna COMBUST. del Excel, que da el valor exacto
> (redondeado): round(galones x precio por galon - descuento). El precio se
> sugiere desde los parametros (11.390); el descuento (por la sociedad) se
> sugiere como galones x descuento por galon (250), en pesos. Los dos se
> pueden cambiar en cada tramo.

- **`avisoFechaLejana(fechaAnticipo, fechaViaje)`** · _función_
  Aviso si la fecha del anticipo esta a mas de DIAS_ANTICIPO_LEJANO dias de la
  del viaje: casi siempre es que se abrio otro viaje de la placa (uno viejo)
  o que la fecha quedo en la de hoy al registrarlo tarde. null si esta bien.

- **`placaNormal(p)`** · _función_
  Placa comparable: mayusculas sin guion ni espacios ("SZP-339" -> "SZP339").

- **`pesos(v, campo)`** · _función_
  Valor en pesos >= 0; vacio -> 0. Lanza ErrorCuadro si no es numero.

- **`fecha(v, campo)`** · _función_
  Fecha "AAAA-MM-DD" valida o ErrorCuadro.

- **`galonesDe(d, sufijo)`** · _función_
  Galones de un tramo del formulario (sufijo "" para la ida, "Vuelta" para la
  vuelta). Sin galones: null. Con galones, el precio es obligatorio y el
  descuento vacio es 0.

- **`validarAnticipo(d)`** · _función_
  Valida el anticipo del formulario. Reglas:
  - Fecha obligatoria; al menos un valor (efectivo o combustible) en la ida.
  - Si hay combustible (ida o vuelta), la bomba es obligatoria.
  - Ida y vuelta: la vuelta debe tener algun valor.
  - Compatibilidad: "valor" sin desglose se toma como combustible.
  - Galones (opcionales, por tramo): si no se escribio el combustible, se
    calcula con la formula de la bomba (galones x precio - descuento).

- **`avisosRepetido(valores, existentes)`** · _función_
  Avisos antes de registrar un anticipo, contra los ya registrados de la misma
  placa el mismo dia (los errores que se encontraron al cuadrar con el reporte
  de la empresa):
  - ya hay uno con el mismo valor (se registro dos veces);
  - el nuevo es la suma de dos ya registrados (se escribio el total y ademas
    cada parte);
  - uno ya registrado es la suma del nuevo y otro (lo mismo, al reves).
  Solo avisa: la ida y la vuelta pueden ser del mismo valor el mismo dia.

- **`sqlDescuentoGalon(bomba, fecha)`** · _función_
  Descuento por galon de una bomba vigente en una fecha: la fila de
  descuentos_galon_bomba que rige mas reciente (sin fecha = desde siempre); 0
  si no tiene. bomba y fecha son expresiones SQL.

- **`mapear(r)`** · _función_
  Fila de SELECT_ANTICIPOS -> FilaAnticipo.

- **`distancia(a, b)`** · _función_
  Dias entre dos fechas "AAAA-MM-DD" (sin signo); sin fecha, muy lejos.

- **`elegirIdaYVuelta(a, b)`** · _función_
  Cual de dos tanqueos del mismo dia es la ida y cual la vuelta: la ida es la
  del viaje despachado mas cerca del dia del tanqueo; si empatan, la que sale
  de Bogota / Soacha; si no, el viaje mas antiguo.

- **`parejasIdaYVuelta(sueltos)`** · _función_
  Parejas de ida y vuelta entre los tanqueos sueltos: exactamente dos de la
  misma placa, el mismo dia y la misma bomba (con 3 o mas no se sabe cuales
  van juntos). No junta dos con facturas de la bomba distintas.

- **`descuentoSugerido(galones, descuentoPorGalon)`** · _función_
  Descuento sugerido en pesos: galones x descuento por galon, redondeado.

- **`combustibleSegunFormula(galones, precioGalon, descuento)`** · _función_
  Combustible de un tramo segun la relacion de la bomba (la formula de la
  columna COMBUST. del Excel): round(galones x precio - descuento).
  Ej.: 100,182 galones x 11.230 - 25.044 = 1.100.000.

- **`abonosPorDescontar(abonos)`** · _función_
  Lo que aun hay que restar de la deuda por los abonos del socio cruzados a
  mano (sin pago a la bomba). De cada viaje del abono solo cuenta lo que
  sigue sin pagar en la bomba: si sus tramos ya quedaron pagados (p. ej. se
  pago suelta la factura de la bomba que los trae), ya estan en lo pagado y
  restarlos otra vez los descontaria dos veces. Lo del abono que no se
  repartio en viajes se resta completo.
  Ej.: abono de 4.400.000 en dos viajes de 2.200.000; uno ya pagado en la
  bomba y el otro no: solo se restan 2.200.000.

- **`resumirBomba(tramos, abonadoSocio, p, abonosSinUsar, abonadoPorCruzar)`** · _función_
  Cuentas con la bomba a partir de los tramos: solo cuentan los entregados en
  una bomba (los de solo efectivo sin bomba no son deuda con ella).

  Los abonos de los socios solo cuentan cuando se cruzan. Los cruzados en un
  pago a la bomba estan dentro de lo pagado (sus tramos quedaron pagados): a
  la deuda solo se le restan los cruzados a mano que aun no estan en un pago
  (`abonosSinUsar`, ver abonosPorDescontar; por defecto, todos los cruzados).

- **`anticipos`** · _módulo_
  Anticipos por tanqueo y por tramo: registrar, asignar vueltas, listar y corregir.

  - **`anticipos.registrar(cuadroViajeId, d, usuarioId)`** · _método_
    Registra un anticipo en un viaje del cuadro: crea el tanqueo, el tramo de
    IDA en este viaje y, si es de ida y vuelta, el tramo de VUELTA pendiente
    (se asigna solo al proximo viaje de la placa). Todo en una transaccion.

  - **`anticipos.revisarRepetido(cuadroViajeId, d)`** · _método_
    Revisa el anticipo que se va a registrar en un viaje: si se repite con los
    de la misma placa ese dia (ver avisosRepetido) o si su fecha esta lejos de
    la del viaje (avisoFechaLejana). No guarda nada ni bloquea: son avisos.

  - **`anticipos.vueltasSugeridas()`** · _método_
    Sugerencia para cada vuelta pendiente (ver sugerirVuelta): un viaje de su
    placa hasta DIAS_SUGERENCIA dias despues de la ida, que no sea ya la
    vuelta de otro tanqueo, prefiriendo los que no tienen anticipo; con lo
    que ese viaje ya tiene de anticipos (para avisar antes de asignar). No
    asigna nada. Devuelve el viaje sugerido por id de tramo.

  - **`anticipos.sueltos()`** · _método_
    Tanqueos de un solo tramo de IDA (sin juntar), con su viaje.

  - **`anticipos.juntar(ida, vuelta)`** · _método_
    Junta un tanqueo de ida con otro como su vuelta: el tramo de la vuelta
    pasa al tanqueo de la ida como VUELTA y el tanqueo de la vuelta se borra.
    Si los dos estaban en el mismo viaje, la vuelta queda para el proximo
    viaje de la placa.

  - **`anticipos.juntarManual(idaTanqueoId, vueltaTanqueoId)`** · _método_
    Junta a mano dos tanqueos de la misma placa (la posible vuelta que muestra
    la pantalla): el primero es la ida. Los dos deben ser de un solo tramo.

  - **`anticipos.separarVuelta(tanqueoId)`** · _método_
    Separa la vuelta de un tanqueo de ida y vuelta: queda como un tanqueo de
    ida propio en el mismo viaje (para corregir una pareja mal hecha).

  - **`anticipos.delViaje(cuadroViajeId)`** · _método_
    Los tramos de un viaje (para su detalle), por fecha.

  - **`anticipos.cuadro()`** · _método_
    El cuadro de anticipos completo (una fila por tramo), lo mas reciente
    primero. Las vueltas pendientes llevan el viaje sugerido (no se asigna solo).

  - **`anticipos.actualizarTanqueo(id, d)`** · _método_
    Datos de la factura de la bomba de un tanqueo (para corroborarlo): numero,
    fecha y, si hace falta, la bomba (cambia tambien en sus tramos).

  - **`anticipos.actualizarTramo(id, d)`** · _método_
    Cambia un tramo desde el cuadro de anticipos: fecha de pago, nota, si es
    ida o vuelta (tramo: IDA / VUELTA), cruce
    a mano (cruzadoManual: fecha, true = hoy, null = quitarlo), a que
    viaje se suma (para corregir una vuelta asignada al viaje equivocado), el
    efectivo o el combustible a mano (para corregir lo que no coincide con la
    bomba; el valor total se recalcula; con reemplazar: true el valor nuevo queda
    como el registrado, sin diferencia), aceptar lo que cobro la bomba
    (aceptarBomba: la diferencia queda resuelta) o
    los datos del cruce: galones, precio por galon y descuento. Con galones,
    el combustible del tramo se recalcula con la formula de la bomba (precio
    y descuento vacios = los sugeridos) y se guarda lo que se habia
    registrado antes, para ver la diferencia.

  - **`anticipos.cruzarTramo(id, d)`** · _método_
    Cruce de un tramo con la relacion de la bomba: guarda galones, precio y
    descuento y recalcula el combustible con la formula. Precio vacio = el
    sugerido; descuento vacio = galones x descuento por galon sugerido. Sin
    galones, el tramo vuelve al combustible que se habia registrado.

  - **`anticipos.borrarTramo(id)`** · _método_
    Quita un tramo. Si era la ida de un anticipo de ida y vuelta, tambien
    quita la vuelta que aun no se asigno a ningun viaje. Si el tanqueo queda
    sin tramos, se borra.

  - **`anticipos.descuentosGalon(fecha)`** · _método_
    Las bombas con su descuento por galon vigente en una fecha (hoy si no se da).

  - **`anticipos.guardarDescuentosGalon(d)`** · _método_
    Guarda el descuento por galon de las bombas desde una fecha ({ vigenteDesde?,
    descuentos: [{ bombaId, descuentoGalon }] }): agrega una fila por bomba que
    cambio (un segundo cambio el mismo dia reemplaza al primero). Los anticipos
    de antes de esa fecha, y los ya cruzados, no cambian.

  - **`anticipos.parametrosBomba()`** · _método_
    Cupo con la bomba y precio por galon sugerido (el descuento va por bomba: ver descuentosGalon).

  - **`anticipos.guardarParametrosBomba(d)`** · _método_
    Cambia el cupo con la bomba y/o los valores sugeridos del cruce.

  - **`anticipos.resumen()`** · _método_
    Cuentas con la bomba: deuda, pagado, abonado por el socio, pendiente y cupo disponible.

  - **`anticipos.abonos()`** · _método_
    Abonos del socio, el mas reciente primero, con sus viajes.

  - **`anticipos.registrarAbono(d, usuarioId)`** · _método_
    Registra un abono del socio: socio, fecha, nota y los viajes con el valor
    de cada uno (al menos uno). El valor del abono es la suma de los viajes.

  - **`anticipos.marcarCruceAbono(id, d)`** · _método_
    Marca a mano un abono del socio como cruzado (desde esa fecha se descuenta
    de la deuda con la bomba) o lo devuelve a por cruzar. Los que ya se usaron
    en un pago a la bomba no se tocan: hay que deshacer el pago.

  - **`anticipos.borrarAbono(id)`** · _método_
    Borra un abono del socio (y su reparto en los viajes). A sus viajes se les
    quita la fecha de pago del anticipo del Zorro si era la del abono y ningun
    otro abono los cubre; el valor escrito se deja (sigue por cobrar).

### `src/auth.ts`

> Autenticacion: usuarios con email + contrasena y sesiones en cookie.
>
> - Contrasenas con scrypt (incluido en Node, sin dependencias) y sal propia
>   por usuario. Nunca se guarda ni se registra la contrasena en claro.
> - La sesion es un token aleatorio en una cookie HttpOnly: el JavaScript del
>   navegador no puede leerlo (protege contra XSS) y viaja solo, lo que
>   permite abrir los PDF del manifiesto en otra pestana. En la base se guarda
>   el HASH del token: si alguien lee la tabla, no puede usar las sesiones.
> - La sesion vence tras 12 horas sin actividad; cada peticion la renueva.
> - Tras varios intentos fallidos se bloquea el login un rato (en memoria).
>
> Cada usuario tiene un rol (TOTAL, ADMINISTRATIVO o MYC; ver src/roles.ts)
> que dice a que partes entra (ver src/accesos.ts).

- **`scryptAsync(clave, sal, largo)`** · _función_
  Version con promesa de crypto.scrypt: deriva una llave de 'largo' bytes a
  partir de la contrasena y la sal, con los parametros de PARAMETROS_SCRYPT.

- **`hashClave(clave)`** · _función_
  "scrypt$<sal base64>$<hash base64>"

- **`verificarClave(clave, guardado)`** · _función_
  Comprueba una contrasena contra el hash guardado ("scrypt$sal$hash").

  Vuelve a derivar la llave con la misma sal y la compara en tiempo constante
  (timingSafeEqual), para no revelar por el tiempo de respuesta cuantos bytes
  coincidieron. Un formato desconocido devuelve false.

- **`problemaConClave(clave)`** · _función_
  Reglas de una contrasena nueva: minimo LARGO_MINIMO_CLAVE caracteres, con
  letras y numeros. Devuelve el mensaje del problema o null si sirve.

- **`claveTemporal()`** · _función_
  Contrasena temporal legible (sin 0/O ni 1/l para dictarla sin confusiones).

- **`temaDe(t)`** · _función_
  El texto si es un modo valido; si no, null.

- **`mapUsuario(r)`** · _función_
  Fila de la tabla usuarios -> objeto Usuario (sin el hash de la clave, que
  solo sale de este modulo en conClavePorEmail).

- **`normalizarEmail(e)`** · _función_
  Correo sin espacios y en minuscula: asi se guarda y asi se busca.

- **`emailValido(e)`** · _función_
  Validacion basica de formato de correo (algo@dominio.ext).

- **`usuarios`** · _módulo_
  Repositorio de usuarios del sistema (tabla usuarios).

  - **`usuarios.listar()`** · _método_
    Todos los usuarios, ordenados por nombre.

  - **`usuarios.porId(id)`** · _método_
    Un usuario por id, o null.

  - **`usuarios.conClavePorEmail(email)`** · _método_
    Usuario con su hash de clave, para verificar el login. Solo lo usa la ruta de login.

  - **`usuarios.crear(email, nombre, clave, debeCambiar, rol)`** · _método_
    Crea un usuario guardando el hash de la clave (nunca la clave).
    debeCambiar=true obliga a cambiarla al primer ingreso (clave temporal).

  - **`usuarios.cambiarClave(id, clave, debeCambiar)`** · _método_
    Reemplaza la clave de un usuario (guarda el hash nuevo) y fija si debe
    cambiarla en el proximo ingreso.

  - **`usuarios.cambiarTema(id, tema)`** · _método_
    Guarda el modo de la pantalla que eligio el usuario.

  - **`usuarios.actualizar(id, datos)`** · _método_
    Cambia nombre, estado activo y/o rol. Los campos ausentes no se tocan.

  - **`usuarios.contarTotales()`** · _método_
    Cuantos usuarios activos con rol total hay (para no dejar el sistema sin quien administre).

  - **`usuarios.contarActivos()`** · _método_
    Cuantos usuarios activos hay (para no desactivar al ultimo).

- **`hashToken(t)`** · _función_
  SHA-256 en hexadecimal del token de sesion: es lo que se guarda en la base.

- **`sesiones`** · _módulo_
  Sesiones abiertas (tabla sesiones). Se guarda el HASH SHA-256 del token,
  nunca el token: quien lea la tabla no puede suplantar a nadie.

  - **`sesiones.crear(usuarioId)`** · _método_
    Abre una sesion: genera un token aleatorio de 32 bytes, guarda su hash con
    vencimiento por inactividad, anota el ultimo acceso del usuario y devuelve
    el token (que viaja en la cookie).

  - **`sesiones.validar(token)`** · _método_
    Usuario de la sesion si es valida; ademas la renueva (inactividad).

  - **`sesiones.cerrar(token)`** · _método_
    Cierra la sesion de ese token (logout).

  - **`sesiones.cerrarTodasDe(usuarioId, exceptoToken)`** · _método_
    Al desactivar un usuario o restablecer su clave, sus sesiones mueren.

  - **`sesiones.limpiarVencidas()`** · _método_
    Borra las sesiones vencidas (mantenimiento).

- **`leerToken(req)`** · _función_
  Saca el token de sesion de la cabecera Cookie de la peticion, o null si no viene.

- **`ponerCookie(res, token, req)`** · _función_
  Pone la cookie de sesion: HttpOnly (el JavaScript de la pagina no la lee),
  SameSite=Lax, y Secure cuando la peticion llego por HTTPS.

- **`borrarCookie(res)`** · _función_
  Borra la cookie de sesion del navegador (logout).

- **`exigirSesion(req, res, next)`** · _función_
  Filtro: toda ruta de la API (menos el login) exige una sesion valida.

- **`minutosBloqueado(clave)`** · _función_
  Minutos que faltan si esta bloqueado; 0 si puede intentar.

- **`registrarFallo(clave)`** · _función_
  Suma un intento fallido de login para esa clave (correo o IP). Al llegar a
  MAX_INTENTOS bloquea durante BLOQUEO_MS (10 minutos).

- **`limpiarFallos(clave)`** · _función_
  Olvida los fallos de esa clave (tras un login correcto).

- **`hashCodigo(usuarioId, codigo)`** · _función_
  El hash lleva el id del usuario: el mismo codigo no sirve para otra cuenta.

- **`recuperaciones`** · _módulo_
  Codigos de recuperacion de contrasena por correo (tabla recuperaciones).
  Se guarda el hash del codigo, su vencimiento y los intentos fallidos.

  - **`recuperaciones.crear(usuarioId)`** · _método_
    Genera un codigo nuevo de 6 digitos; anula los anteriores del usuario.

  - **`recuperaciones.verificar(usuarioId, codigo)`** · _método_
    true si el codigo es valido y vigente. Cada fallo suma un intento; al
    llegar al maximo el codigo se anula y hay que pedir otro.

  - **`recuperaciones.borrarDe(usuarioId)`** · _método_
    Anula los codigos pendientes de un usuario (tras usarlos).

### `src/bitacora.ts`

> Control interno: bitacora de cambios y papelera.
>
> Bitacora: cada vez que se crea, cambia o borra un registro de una tabla
> sensible (la plata y los permisos: viajes del cuadro, anticipos, bomba,
> cartera, gastos, nomina, prestamos, socios, repartos, usuarios...), un
> trigger de MySQL guarda en `bitacora` que tabla y registro, que paso
> (CREAR, CAMBIAR o BORRAR), los valores de antes y de despues (al cambiar,
> solo los campos que cambiaron), quien lo hizo y desde que ruta. Quien lo
> hizo sale de las variables @sofi_usuario y @sofi_origen, que el pool pone
> antes de cada escritura (ver contexto.ts y db.ts); sin ellas, "Sistema".
> Asi queda todo: lo que se hace en las pantallas, en las importaciones y en
> los procesos automaticos, aunque una ruta nueva se olvide de registrarlo.
>
> Los triggers se crean (o se rehacen con las columnas de hoy) al arrancar.
> Las claves y contrasenas no se guardan, ni las columnas muy grandes (fotos
> de repartos y liquidaciones). Si MySQL no deja crearlos con el usuario de
> la aplicacion (binlog activo), se intenta con root (MYSQL_ROOT_PASSWORD);
> si tampoco, la bitacora queda inactiva y la pantalla lo avisa.
>
> Papelera: lo borrado es su registro BORRAR, con todos sus datos. Se puede
> consultar siempre; se puede restaurar (volver a crearlo igual, con el mismo
> id) solo en las tablas simples, que no tienen otros datos que se borren o
> cambien con ellas (MySQL no dispara triggers en los borrados en cascada).

- **`id(x)`** · _función_
  Nombre seguro de tabla o columna (solo letras, numeros y _).

- **`triggersDe(tabla, columnas, pk, padre)`** · _función_
  Arma los tres triggers (crear, cambiar, borrar) de una tabla con sus columnas de hoy.

- **`crearTriggers(ejecutar, sentencias)`** · _función_
  Ejecuta las sentencias de los triggers con una conexion (la de la aplicacion o la de root).

- **`instalarBitacora()`** · _función_
  Crea la tabla de la bitacora y los triggers de las tablas sensibles (al arrancar).

- **`leerJson(v)`** · _función_
  Texto JSON a objeto (vacio si no es valido).

- **`cambiosDe(accion, antes, despues)`** · _función_
  Los campos de un registro de la bitacora como lista de cambios.

- **`iso(v)`** · _función_
  Fecha de la base a ISO.

- **`bitacora`** · _módulo_
  Bitacora, papelera e historial de cada registro.

  - **`bitacora.estado()`** · _método_
    Si los triggers quedaron creados (o por que no).

  - **`bitacora.listar(f, soloBorrados)`** · _método_
    Los registros de la bitacora con los filtros (los mas recientes primero; hasta 2.000).

  - **`bitacora.historial(tabla, registroId)`** · _método_
    Historial de un registro: sus cambios y los de lo que cuelga de el (anticipos y notas de un viaje...).

  - **`bitacora.armar(filas)`** · _método_
    Arma los registros: nombre de la tabla, cambios, quien y una descripcion del registro.

  - **`bitacora.restaurar(bitacoraId, usuarioId)`** · _método_
    Restaura un registro borrado (solo de las tablas simples): lo vuelve a
    crear con sus mismos datos e id. Si ya existe uno con ese id, no.

### `src/calculoConductores.ts`

> Cuentas de viaje y liquidacion de conductores, sin base de datos (se
> prueba en calculoConductores.test.ts con las hojas de "cuentas de viaje" y
> el cuadro SWK-973).
>
> - Producido conductor: lo que vale el viaje para el conductor, segun la
>   matriz de fletes conductor (aparte de la de la empresa y mas baja): por
>   tonelada (valor x toneladas reales) o fijo por viaje, con el valor vigente
>   en la fecha del viaje. Sobre el sale el % del conductor (4 % salarial, que
>   genera prestaciones, y 5 % de viaticos, que no). INTEGRO: un valor por
>   viaje que se le paga completo (los urbanos, que con el % quedarian muy
>   bajos); no va al %.
> - Cuenta de viaje (la hoja que llena el conductor): lo que recibio (anticipo
>   de la bomba y transferencia) y lo que gasto por concepto. El saldo es
>   gastos - recibido: positivo, la empresa le debe al conductor; negativo, el
>   conductor debe (el "rojo" de la hoja).
> - Prestamos al conductor: un monto con su saldo; cada mes se decide si se
>   descuenta y cuanto.
> - Liquidacion del mes: lo de la nomina (sueldo, % y aportes) + el saldo de
>   las cuentas de viaje - lo que se descuenta de los prestamos.

- **`mesAnterior(mes)`** · _función_
  El mes anterior ("AAAA-MM").

- **`periodoConductores(mes)`** · _función_
  Fechas del periodo de las cuentas de los conductores de un mes ("AAAA-MM").

- **`entraAlProducido(fecha, mesMovido, desde, hasta, mes)`** · _función_
  Si un viaje entra al producido de la nomina del mes `mes` (su periodo de
  producido va de `desde` a `hasta`): solo si en Cuentas conductores tambien
  es de ese mes, asi la nomina y la Liquidacion de conductores cuentan los
  mismos viajes. Los que se movieron de mes ("Quitar de este mes" / "Traer
  viajes del cierre") van con el mes al que se movieron; los demas, por su
  fecha dentro del periodo y del corte (del 27 al 26). Antes la nomina contaba
  otra vez un viaje ya pagado el mes anterior, y los del 27 en adelante
  entraban a la nomina de este mes y a la liquidacion del siguiente.

- **`mesConductores(fecha)`** · _función_
  El mes de las cuentas de los conductores al que pertenece un viaje (despues del cierre, el siguiente).

- **`mesSiguiente(mes)`** · _función_
  El mes siguiente ("AAAA-MM").

- **`mesesDelViaje(fecha)`** · _función_
  Meses de las cuentas de los conductores en que puede contar un viaje: el
  suyo (por la fecha) y los dos vecinos. Para los viajes del cierre: el que ya
  se liquido el mes anterior (antes del corte del 27 al 26) o el que se quiere
  pagar en el mes siguiente.

- **`problemaAlMover(desde, hasta, liquidadas)`** · _función_
  Por que no se puede pasar un viaje de la liquidacion de `desde` a la de
  `hasta` (null si se puede): la de donde sale no puede estar liquidada
  (cambiaria lo pagado); la de destino tampoco, salvo que sea un mes anterior
  (se marca que ya se pago ahi: su liquidacion es una foto y no cambia).

- **`c2(v)`** · _función_
  Centavos exactos.

- **`suma(xs)`** · _función_
  Suma a centavos.

- **`partirValor(total, pesos)`** · _función_
  Parte un valor segun unos pesos (porcentajes o cualquier proporcion), a
  centavos; el redondeo lo absorbe el de mayor peso. Sin pesos positivos, todo
  va al primero.

- **`tipoFleteConductor(t)`** · _función_
  El tipo de un texto (de la base o del Excel): por defecto TON.

- **`errorFleteConductor(valor, tipo)`** · _función_
  Por que un flete conductor no se puede guardar (null si esta bien).

- **`tipoDelExcel(t, valor)`** · _función_
  El tipo de un flete del Excel: el de su columna TIPO o, si viene vacia, por el valor (un valor de viaje es fijo).

- **`filasConsolidadas(viajes)`** · _función_
  Manifiestos consolidados (un viaje con varios clientes: en el Cuadro pagos
  una fila por cliente con el mismo manifiesto y placa): para el conductor es
  un solo viaje. Entre las filas de cada manifiesto, la del mayor producido
  conductor lo conserva y las demas quedan en 0 (salvo las que tienen el
  producido escrito a mano en su cuenta de viaje). Antes cada fila sumaba un
  flete conductor completo. Devuelve los ids de las filas que quedan en 0.

- **`fleteConductorEn(fletes, tarifaFleteId, fecha)`** · _función_
  El flete conductor vigente de una tarifa en una fecha (el ultimo que empezo antes o ese dia).

- **`tarifaConductorDeducida(fecha, exacta, posibles, fletes)`** · _función_
  Tarifa con que se saca el flete conductor de un viaje que no tiene tarifa
  en el Cuadro (flete traido del Excel o sin elegir): la que el Cuadro deduce
  exacta o, si quedan varias posibles y todas tienen el mismo flete conductor
  en esa fecha (por ejemplo las urbanas de un cliente), la primera. null si
  no hay forma de saberlo.

- **`producidoConductor(viaje, fletes, manual)`** · _función_
  Producido conductor de un viaje: el escrito a mano (si lo hay) o el de la
  matriz (por tonelada: valor x toneladas reales; fijo: el valor). null si no
  hay valor (sin tarifa en la matriz o sin peso).

- **`esIntegro(viaje, fletes)`** · _función_
  true si el flete conductor del viaje es INTEGRO (se le paga completo, sin %).

- **`totalGastos(g)`** · _función_
  Total de los gastos de una cuenta de viaje.

- **`saldoCuenta(gastos, recibido)`** · _función_
  Saldo de una cuenta de viaje con el conductor: gastos - lo que recibio
  (anticipo + transferencia). Positivo: la empresa le debe; negativo: el
  conductor debe (el "rojo").

- **`nominaConRojo(general, reparto, rojos)`** · _función_
  El gasto de la nomina del conductor con el rojo de sus viajes (como el
  "sueldo" del cuadro SWK-973: % + rojo + sueldo): a cada vehiculo le toca su
  parte del costo (por el reparto) mas el rojo de los viajes que hizo en el.
  El rojo es un adelanto del sueldo (negativo: recibio de mas) o un reembolso
  (positivo: puso de su bolsillo); el viaje queda cargando lo que recibio.
  Devuelve el valor de cada vehiculo (en pesos, suman el gasto), o null si no
  se puede (algun vehiculo quedaria en cero o negativo): entonces la nomina va
  sin el rojo y los viajes siguen cargando sus gastos, como antes.

- **`saldoPrestamo(monto, descuentos)`** · _función_
  Saldo de un prestamo: el monto menos lo descontado.

- **`liquidarConductor(e)`** · _función_
  Liquidacion del conductor en el mes: el % sobre el producido conductor de
  sus viajes (que la nomina paga con el sueldo), el saldo de sus cuentas de
  viaje y lo que se descuenta de prestamos. El total a pagar es el neto de la
  nomina + el saldo de las cuentas - los prestamos.

- **`nombreComparable(t)`** · _función_
  Texto comparable de un nombre de tarifa (sin tildes ni signos, en mayuscula).

### `src/calculoDeudas.ts`

> Calculos de las deudas de los socios con la empresa (sin base de datos; ver
> deudasSocios.ts).
>
> Una deuda es formalmente del socio, pero la pagan sus vehiculos: al crearla
> se eligen los vehiculos y se divide entre ellos por la participacion del
> socio en cada uno o en partes iguales. Es una sola deuda: la parte de cada
> vehiculo es solo como se reparte. Cada abono que se descuenta en un reparto
> se divide entre los vehiculos en la misma proporcion que la deuda.

- **`dividirDeuda(monto, vehiculos, modo)`** · _función_
  Divide el monto (en pesos) de una deuda entre los vehiculos: por la
  participacion del socio en cada uno, o en partes iguales. Las partes suman
  exacto (al centavo).

- **`dividirAbono(monto, partesDeuda)`** · _función_
  Divide un abono entre los vehiculos en la misma proporcion que la deuda (al centavo).

- **`movimientosDelMes(mes, periodo, deudas, abonos)`** · _función_
  Lo que las deudas mueven en el fondo de cada vehiculo en un mes (su periodo
  de reparto, del cierre anterior al de este):
  - aplazado: gastos que el socio pidio no asumir ese mes (la empresa los
    cubre): vuelven al fondo del vehiculo (suman).
  - descontado: lo que se cobro de las deudas en el reparto del mes (resta).
  Los prestamos y saldos anteriores no mueven el fondo al crearse (la plata
  salio de la empresa); los pagos directos del socio tampoco.

### `src/calculoNomina.ts`

> Calculo de una linea de nomina (empleado y empleador), sin base de datos
> (se prueba en calculoNomina.test.ts con los casos del Excel "Modelo Nomina
> Transportes M&C & Transportes Lopez C 2026").
>
> - Basico: el salario del mes (minimo del ano, o el que tenga el empleado,
>   mas su adicional) por los dias trabajados / 30.
> - Conductor: + % salarial del producido (4 %) y % de viaticos (5 %), que no
>   es salario: no paga aportes ni genera prestaciones (salvo lo que pase del
>   limite no salarial de la Ley 1393, 40 % del total, que entra al IBC).
>   Los viajes con flete conductor INTEGRO (urbanos con valor fijo) no van al
>   % salarial: su valor suma completo al sueldo variable y entra a la base
>   del % de viaticos.
> - Sueldo del mes escrito a mano (sueldoMes, puede ser 0): es lo que se le
>   paga de basico ese mes, pero los aportes, el auxilio y las prestaciones se
>   calculan igual sobre el basico legal vigente (el minimo del ano por los
>   dias). Si lo que recibe no alcanza para su salud y pension, esa parte la
>   asume la empresa (aportesAsumidos) y el neto queda en 0.
> - Auxilio de transporte: si el empleado lo tiene y gana hasta 2 minimos.
> - Aportes (salud y pension del empleado; pension, salud, ARL y caja del
>   empleador) se redondean hacia arriba a la centena, como la PILA.
> - Prima y cesantias sobre salarial + auxilio; intereses = 12 % de las
>   cesantias; vacaciones sobre el salarial. Se provisionan (no se redondean).
> - Ajuste: una diferencia manual con nota (lo que en el Excel eran los
>   "-15200" sueltos). Suma al costo del empleador.
> - UPC adicional: lo que se paga por los beneficiarios adicionales en salud
>   (va en la planilla con la salud). Lo asume la empresa: suma al costo y no
>   se le descuenta al empleado.
> - Costo total = lo que se le paga al empleado (devengado) + costo del
>   empleador.
> - Gasto: lo que se carga a los vehiculos (o al reparto del de oficina): la
>   suma de los conceptos que se marcan (por defecto todos = el costo total).
>   Un empleado puede no cargar algunos (por ejemplo solo cesantias e
>   intereses); lo que se le paga no cambia.
>
> Todo en pesos con dos decimales. Los porcentajes vienen en % (12 = 12 %).

- **`c2(v)`** · _función_
  Redondea a centavos.

- **`pila(v)`** · _función_
  Hacia arriba a la centena (PILA); tolera el ruido de punto flotante.

- **`pct(v, p)`** · _función_
  Un porcentaje (en %) de un valor, a centavos.

- **`pagoProducido(producido, integro, pctSalarial, pctViaticos)`** · _función_
  Lo que el conductor gana por sus viajes: el sueldo variable es el % salarial
  del producido mas los viajes integros completos; los viaticos, el % de
  viaticos del producido con los integros (el integro no va al % salarial pero
  si entra a la base de los viaticos).

- **`calcularLinea(e, p)`** · _función_
  Calcula una linea de nomina.

- **`gastoDeLinea(c, excluidos)`** · _función_
  Lo que va al gasto de una linea: la suma de los conceptos que no se
  excluyeron, separando la UPC adicional (va al vehiculo que se elija, no al
  reparto del empleado). Sin exclusiones, general + upc = costo total.

- **`porcentajesDe(pesos)`** · _función_
  Reparto del costo de un conductor entre sus vehiculos en porcentajes que
  suman 100 (con dos decimales; el redondeo lo absorbe el mayor). Viene de
  los pesos de pesosConductor.

- **`errorReparto(reparto)`** · _función_
  Revisa un reparto escrito a mano: vehiculos distintos, porcentajes positivos que suman 100. Devuelve el error o null.

- **`diasPeriodo(desde, hasta)`** · _función_
  Dias de nomina de un periodo (mes comercial de 30 dias): del 21/10 al 20/11 son 30.

- **`nombreNormal(n)`** · _función_
  Nombre para comparar: mayusculas, sin tildes y un espacio entre palabras ("Jose  Muñoz" = "JOSE MUNOZ").

- **`cedulaNormal(c)`** · _función_
  Solo los digitos de una cedula ("1.022.944.480" = "1022944480").

- **`conductorDelViaje(f, catalogoPorNombre)`** · _función_
  Quien manejo un viaje, con lo que trae el viaje: si en el Cuadro le
  cambiaron el conductor (distinto al del manifiesto), ese, con su cedula si
  esta en el catalogo de conductores; si no, el conductor del manifiesto (su
  id y cedula del RNDC). Si el texto del manifiesto es una cedula, se usa como
  cedula. null si el viaje no dice nada.

- **`reconocerConductor(viaje, empleados, asignaciones)`** · _función_
  A que empleado se le cuenta un viaje (producido, cuenta de viaje y
  liquidacion). Primero quien lo manejo: el empleado con su cedula, con su
  conductor del RNDC o, si no, con el mismo nombre (solo si hay uno). Si el
  viaje no dice quien lo manejo o esa persona no esta en Nomina, la
  asignacion del vehiculo en esa fecha (si dos, la que empezo despues). Entre
  empleados con la misma identidad (reingresos) gana el vigente en la fecha.
  Sin ninguno, el motivo para mostrarlo.

- **`producidoPorConductor(viajes, asignaciones)`** · _función_
  Producido de cada conductor (como el Excel): la suma del flete de los
  viajes que manejo (el empleado ya reconocido en cada viaje, ver
  reconocerConductor) o, si el viaje no lo trae, de los vehiculos que tenia
  asignados segun la fecha del viaje. Si un conductor cambio de carro en el mes, suma los
  dos (Ferney en octubre: SZX-880 y SOR-429). Si dos asignaciones cubren la
  misma fecha, gana la que empezo despues. Los viajes sin tarifa no suman y
  se cuentan aparte.

- **`mesDe(fecha)`** · _función_
  Mes calendario de una fecha: el producido de la nomina del 21/10 al 20/11 es el de octubre.

- **`pesosConductor(c, producidoPor, diasPor)`** · _función_
  Pesos para repartir el costo de un conductor entre los vehiculos que
  manejo en el periodo: la parte que sale del producido (variable y viaticos)
  segun lo que produjo en cada carro, y el resto (basico, auxilio y su carga)
  segun los dias que manejo cada uno. Si no produjo nada, todo por dias; si no
  hay dias, todo por producido. Los pesos suman 1.

- **`pesosPorEmpresa(total, ganado, dias, empresaDe, empresa)`** · _función_
  Pesos (fracciones que suman 1) del costo de un conductor que manejo carros
  de la otra empresa: cada carro ajeno paga solo lo que el conductor gano en
  el (su % y viaticos) y lo demas (basico, auxilio, aportes y prestaciones)
  lo pagan los carros de su empresa por los dias que tuvo cada uno. null si no
  aplica: no manejo carros de la otra empresa o no tuvo ninguno de la suya.

- **`diasPorVehiculo(asignaciones, desde, hasta)`** · _función_
  Dias que el conductor tuvo cada vehiculo dentro del periodo (por su asignacion con fechas).

- **`validarUpcs(x)`** · _función_
  Revisa y normaliza la lista de UPC adicional de una linea: cada uno con
  cedula (solo numeros), nombre, valor mayor que cero y vehiculo; sin cedulas
  repetidas. Devuelve la lista o el error.

### `src/calculoUtilidades.ts`

> Cascada de rentabilidad por vehiculo y reparto de utilidades por socio
> (fase 3 del modulo de gastos), sin base de datos: se prueba en
> calculoUtilidades.test.ts.
>
> Cascada de un vehiculo en un mes:
>   1. Ingresos por fletes (lo que paga el cliente, de Rentabilidad).
>   2. - Descuentos del viaje (retencion, ReteICA, anticipo de renta, 4x1000,
>        Supertransporte, comision, T. Lopez, descargue, poliza, otros).
>   3. - Costos directos: anticipos del viaje (combustible, efectivo,
>        transferencia) y los gastos del libro que van completos a ese carro.
>   4. - Costo total de la nomina del conductor (salario + carga del empleador).
>   5. - Gastos generales prorrateados (lo que le toco de los gastos repartidos
>        entre varios carros: oficina, creditos, nomina de oficina...).
>   6. = Utilidad neta del vehiculo.
> Los viajes van por su fecha; los gastos, por su fecha de causacion.
>
> Fondo de cada vehiculo (como la hoja de la SWK-973): la utilidad no se
> reparte toda. Cada mes:
>   saldo anterior + utilidad = antes de repartir (lo pagado al dueno por los
>   viajes se muestra como dato: no resta del fondo)
>   disponible = antes de repartir - base (lo que se deja por si el carro se
>   accidenta o necesita un arreglo mayor; por defecto 10.000.000)
>   "Repartimos" = lo que se decide repartir (se sugiere el disponible)
>   saldo final = antes de repartir - repartimos (pasa al mes siguiente; puede
>   quedar negativo despues de un arreglo grande y se recupera con los meses).
>
> Reparto por socio: lo repartido y lo liquidado de cada vehiculo se dividen
> segun la participacion, ponderada por los dias del mes (si cambia a mitad de
> mes, cada socio pesa por los dias que la tuvo). A cada socio:
>   + su parte de lo repartido - el 4 x 1000 de esa parte (lo que cuesta transferirla)
>   (su parte de lo liquidado por los viajes y la liquidacion que el recibio
>   van como dato: no suman ni restan)
>   - sus gastos propios del libro
>   = neto del mes (si es negativo, lo debe; se acumula para el mes siguiente).
>
> Gastos de la empresa: los que van a la empresa (no a un carro ni a un
> socio) bajan la rentabilidad de la empresa, que no se reparte.
>
> Estado de resultados de la empresa (ver estadoEmpresa):
>   + rentabilidad de los viajes de terceros (antes del anticipo de renta)
>   + reconocidos (de todos los carros: son de la empresa)
>   + T. Lopez cobrado en los viajes
>   - gastos de la empresa
>   = utilidad de la empresa.
> El anticipo de renta no es gasto: es impuesto pagado por adelantado que se
> cruza en la declaracion. Va aparte: el que asume la empresa (terceros y
> reconocidos) y el que se les descuenta a los socios.
>
> Todo en pesos con dos decimales; las partes se reparten en centavos para que
> sumen exacto (ver prorrateo.ts).

- **`c2(v)`** · _función_
  Redondea a centavos.

- **`sumar(xs)`** · _función_
  Suma a centavos.

- **`filasConCuentaDelViaje(filas, conCuenta)`** · _función_
  Las filas del Cuadro pagos cuyo viaje tiene cuenta de viaje. El viaje es el trayecto
  (manifiesto y placa), no la remesa: si un manifiesto tiene varias remesas (o clientes) y una
  de ellas lleva la cuenta de viaje, esa cuenta ya carga lo del viaje completo, asi que ninguna
  de sus filas cuenta sus anticipos aparte (seria contar dos veces la plata del viaje).

- **`cascadas(vehiculos, viajes, partidas)`** · _función_
  Cascada de cada vehiculo con los viajes y las partidas del libro del periodo.

- **`participacionesEn(todas, vehiculoId, fecha)`** · _función_
  Participaciones de un vehiculo vigentes en una fecha.

- **`participacionPonderada(todas, vehiculoId, desde, hasta)`** · _función_
  Participacion de cada socio en un vehiculo en un periodo, ponderada por los
  dias: si del 1 al 15 era 100 % de A y desde el 16 50/50 con B, A pesa
  (15 x 100 + 16 x 50) / 31. Si hay dias sin participacion, la suma queda por
  debajo de 100 %.

- **`repartoMes(e)`** · _función_
  El fondo de cada vehiculo y el reparto por socio del mes. `repartimos`
  trae lo que se decidio repartir de cada vehiculo; si falta uno, se usa el
  sugerido (o nada, con sinRepartir). Los vehiculos que reparten o liquidan algo sin participacion que
  sume 100 % quedan en `sinParticipacion`.

- **`cuentaSocio(saldoInicial, netos, pagos)`** · _función_
  La cuenta de un socio mes a mes: arranca en su saldo inicial, suma el neto
  de cada reparto aprobado y resta los pagos. Un saldo negativo (no le
  alcanzo para sus gastos) se arrastra al mes siguiente.

- **`pasoDe(g)`** · _función_
  Paso de la cascada de una partida del libro: la parte que va a la empresa
  es de la empresa; la nomina de un conductor va al paso 4; un gasto que va completo a un solo vehiculo (sin socios) es costo
  directo (paso 3); lo repartido entre varios es gasto general (paso 5).

- **`mesVecino(mes, paso)`** · _función_
  "AAAA-MM" del mes anterior y del siguiente.

- **`diaSiguiente(f)`** · _función_
  El dia siguiente a una fecha "AAAA-MM-DD".

- **`cierreDe(mes, cierres)`** · _función_
  Fecha de cierre de un mes: la escrita (cortes_reparto) o el dia de cierre por defecto.

- **`periodoReparto(mes, cierres)`** · _función_
  Periodo del reparto de un mes: del dia siguiente al cierre del mes anterior hasta el cierre de este.

- **`mesInicioReparto(gastosDesde, cierres)`** · _función_
  Mes en que arranca el reparto: el primero cuyo periodo empieza en la fecha de
  inicio de los gastos o despues (si los gastos empiezan a mitad de un periodo,
  ese periodo queda por fuera: con inicio el 27/07 y julio cerrando el 30/07,
  el reparto arranca en agosto).

- **`mesDelReparto(fecha, cierres)`** · _función_
  El mes del reparto al que pertenece una fecha (despues del cierre, el siguiente).

- **`liquidadoPorVehiculo(liquidaciones, vehiculoDe)`** · _función_
  Lo que se le pago a los duenos en las liquidaciones registradas a mano
  (Liquidacion de viajes > Liquidacion a duenos), por vehiculo: lo pagado en
  cada liquidacion se reparte entre sus carros segun el saldo de sus viajes.
  Solo esas liquidaciones cuentan como "liquidado al dueno" (no la fecha de
  pago de cada viaje).

- **`finDeMes(mes)`** · _función_
  Ultimo dia de un mes "AAAA-MM".

- **`estadoEmpresa(e)`** · _función_
  Estado de resultados de la empresa: rentabilidad de terceros + reconocidos +
  T. Lopez + "% empresa" - gastos de la empresa. El anticipo de renta va
  aparte (no es gasto).

### `src/cargaSinManifiesto.ts`

> Datos de carga de los viajes del Cuadro pagos que no tienen manifiesto
> (31/12/2026), para el libro de consecutivos y el reporte a la UIAF
> (transacciones multiples de carga): municipio de cargue y descargue,
> producto, remitente y destinatario.
>
> Los viajes con manifiesto los traen de su remesa del RNDC; estos no tienen
> nada de eso, asi que salen de reglas por cliente que dio la empresa:
> - Cartones America urbano: Cali -> Cali, de Cartones America a Cartones
>   America, papel corrugado.
> - Coop. de la Sabana: Mosquera -> Mosquera, de la Cooperativa a la
>   Cooperativa, rollos.
> - TP Formulados urbano: pegante, de TP Formulados a TP Formulados (Cali,
>   o Yumbo si la ruta lo dice).
> - Aburra Limpio: Itagui -> Cali, a Cartones America, carton reciclado (como
>   sus viajes con manifiesto). Tolua Maderas: triplex desde Yumbo.
> No entran los reconocidos, los que "no se facturan" ni los viajes para
> otras transportadoras: solo los facturados a nombre de la empresa (factura
> de solo numeros, la de World Office). De los demas clientes facturados por
> la empresa salen los municipios de la ruta escrita; lo que no se sepa queda
> en `faltan`, para completarlo. Mas adelante saldra de la plantilla del viaje.

- **`codigoMunicipio(v)`** · _función_
  Codigo DIVIPOLA de 8 digitos ("25473" -> "25473000"); null si viene vacio. Error si no es un codigo.

- **`conCargaManual(d, m)`** · _función_
  Lo escrito a mano manda sobre lo deducido; vuelve a calcular lo que falta.

- **`normal(t)`** · _función_
  Texto en mayusculas sin tildes.

- **`facturaDeLaEmpresa(f)`** · _función_
  true si la factura es de la empresa (World Office: solo numeros).

- **`puntasDeRuta(ruta)`** · _función_
  "CALI-CALI", "yumbo -cali", "SOPO-MEDELLIN" -> [origen, destino] (null si no
  se lee). "URBANO CALI" -> [CALI, CALI].

- **`datosCargaSinManifiesto(v, municipioPorNombre)`** · _función_
  Datos de carga de un viaje sin manifiesto, o null si el viaje no va en el
  libro ni en el reporte (reconocido, no se factura, o de otra transportadora).
  `municipioPorNombre` traduce "MEDELLIN" -> "05001000" para las rutas escritas.

### `src/cifrado.ts`

> Cifrado de datos sensibles guardados en la base (hoy: la clave de la
> plataforma GPS de cada vehiculo).
>
> AES-256-GCM con una llave derivada (scrypt) de TMS_CLAVE_CIFRADO del .env.
> Quien lea la base sin el .env no ve las claves. GCM ademas detecta si el
> texto guardado fue alterado.
>
> Formato guardado: "v1:" + base64(iv de 12 bytes | etiqueta de 16 | cifrado).
>
> Si se cambia TMS_CLAVE_CIFRADO, las claves guardadas ya no se pueden leer y
> hay que volver a escribirlas.

- **`ErrorCifrado`** · _clase_
  Falta la llave o el dato guardado no se puede descifrar.

- **`llave()`** · _función_
  Llave de 32 bytes derivada de TMS_CLAVE_CIFRADO (minimo 16 caracteres).

- **`cifrar(texto)`** · _función_
  Cifra un texto para guardarlo en la base.

- **`descifrar(guardado)`** · _función_
  Descifra lo que guardo cifrar(). Lanza ErrorCifrado si no se puede.

### `src/clientesCobro.ts`

> Cliente al que se le cobra: varios nombres de empresa del cuadro son cobros
> a la misma empresa con distinto concepto ("RECONOCIDO CARTONES AMERICA",
> "CARTONES AMERICA URBANO", "CORAME RECONOCIDO CARTULINA BOGOTA" son todos
> de CARTONES AMERICA; "RECICLAJES URBANO TOCANCIPA" es de RECICLAJES BOGOTA).
> En cartera y en los reportes se agrupan por el cliente y se muestra su
> concepto. El nombre original de la empresa no se cambia: sigue siendo la
> llave de la factura (pagos, gestiones, anticipos).
>
> Es una lista cerrada, a proposito: solo se juntan los clientes de la lista
> (una regla general podria juntar dos empresas que solo se parecen).

- **`normal(t)`** · _función_
  Nombre comparable: mayusculas, sin tildes, sin puntos ni comas, espacios simples.

- **`limpiar(t)`** · _función_
  Lo que sobra del nombre, sin tipo de sociedad ni signos sueltos.

- **`clienteDeCobro(empresa, concepto)`** · _función_
  Cliente de cobro y concepto de una empresa del cuadro. Si el nombre es una
  variante de un cliente de la lista (ALIAS_COBRO), el cliente es el de la
  lista y el concepto es lo que sobra del nombre ("URBANO", "RECONOCIDO",
  "CARTON"). Si no, el cliente es la misma empresa. `concepto` (el de un
  reconocido del cuadro) se usa si el nombre no trae uno.

### `src/conductores.ts`

> Modulo Cuentas vehiculos: matriz de fletes conductor, cuentas de viaje, prestamos
> y liquidacion de los conductores (el calculo esta en calculoConductores.ts).
> Solo lo ven el rol total y M&C; M&C solo los vehiculos de su flota y los
> marcados para todos (vehiculos.visibleTodos, como el XGJ-197, al que le
> hacen cuentas todos los socios), con el conductor que los maneja.
>
> - Matriz de fletes conductor: un valor por tarifa de la matriz de fletes de
>   la empresa (la misma tarifa con que se cobra el viaje), por tonelada,
>   fijo o integro (fijo que se le paga completo, sin %), con su vigencia. Se
>   ve solo en este modulo.
> - Producido conductor de cada viaje de la flota propia: el de la matriz, o
>   el escrito a mano en su cuenta de viaje. Es lo que la nomina usa como
>   producido del conductor (4 % salarial y 5 % de viaticos).
> - Cuenta de viaje: la hoja de gastos del conductor. El ACPM sale del
>   combustible de los anticipos del viaje (se puede corregir). Al guardarla,
>   sus gastos quedan en el libro de gastos como un gasto del vehiculo
>   (categoria VEHICULO, origen CUENTA_VIAJE) en la fecha del viaje; en
>   Utilidades ese viaje cuenta lo gastado y no el anticipo.
> - Prestamos: monto, cuota sugerida y lo descontado cada mes (se decide mes
>   a mes; se ve y se cambia igual aqui y en la nomina).
> - Liquidacion del mes: neto de la nomina + saldo de las cuentas de viaje -
>   prestamos descontados. Se marca pagada con su fecha.

- **`fleteEmpresa(f)`** · _función_
  El flete del viaje como en el Cuadro pagos: fijo, o kilos (los facturados si
  los hay) x tarifa + adicional. Con acuerdo de excedente, lo acordado (lo que
  vale el viaje; ver src/excedentes.ts).

- **`c2(v)`** · _función_
  Centavos exactos.

- **`num(v)`** · _función_
  Numero de la base (null si no hay).

- **`mesDe(v)`** · _función_
  Mes "AAAA-MM" valido.

- **`pesos(v, campo)`** · _función_
  Valor en pesos >= 0 (vacio = null).

- **`viajesEntre(desde, hasta, empresa)`** · _función_
  Los viajes de la flota propia (no anulados, sin reconocidos) entre dos fechas, con su cuenta.
  Los del historial (Excel de pagos) cuentan desde la fecha desde la que se registran gastos.

- **`unaFilaPorViaje(viajes)`** · _función_
  Un viaje con varios clientes (mismo manifiesto y placa) es una sola fila en
  las cuentas de los conductores: las cuentas se llevan por viaje (el trayecto),
  no por remesa. La fila que lleva el viaje es la que tiene la cuenta de viaje
  (si ninguna la tiene, la del mayor producido); las demas no se muestran y sus
  anticipos (efectivo, combustible, transferencias) y su producido se suman en
  ella, con su cuenta de viaje recalculada (ACPM y saldo). Si dos filas del
  manifiesto tienen cada una su cuenta de viaje, siguen aparte (no se pierde lo anotado).

- **`tarifasDeducidas(ids, fletes)`** · _función_
  Tarifa del flete conductor de los viajes que no tienen tarifa en el Cuadro
  (flete del Excel o sin elegir entre varias): la que deduce el Cuadro con su
  cliente, ruta, configuracion y producto (ver tarifaConductorDeducida).

- **`fletesConductor()`** · _función_
  Toda la matriz de fletes conductor.

- **`exigirFleteLibre(tarifaFleteId, desde, accion)`** · _función_
  Un valor de la matriz de fletes conductor desde `desde` (nuevo, corregido o
  borrado) no puede cambiar el producido de viajes de meses congelados
  (cerrados, con su carro repartido, nomina aprobada o liquidacion pagada). Llenar un tramo que no
  tenia valor si se deja (no cambia nada ya calculado con la matriz).

- **`viajeDeFlota(cuadroViajeId, empresa)`** · _función_
  Un viaje de la flota propia (de la empresa, si se da), o error.

- **`exigirSinPagar(empleadoId, mes, que, vehiculoId)`** · _función_
  La liquidacion de ese conductor en ese mes no esta pagada (si lo esta, hay
  que quitar el pago para cambiar algo). Liquidado por carro: solo bloquea lo
  de ese carro (vehiculoId) o, con "prestamos", la liquidacion que desconto
  los prestamos.

- **`leerFoto(detalle)`** · _función_
  La foto guardada de una liquidacion (null si esta danada).

- **`exigirSinNominaAprobada(fecha)`** · _función_
  El producido conductor de un viaje que cae en una nomina aprobada no se cambia (reabre la nomina primero).

- **`mesProducido(n)`** · _función_
  Mes de las cuentas de los conductores que cubre una nomina: el de su
  producidoHasta (sirve con el producido del mes calendario o con el corte
  del 27 al 26).

- **`trabajabaEn(ingreso, retiro, periodo)`** · _función_
  true si el conductor estaba contratado en algun dia del periodo (ingreso
  antes del fin y sin retiro o con retiro despues del inicio). Fechas "AAAA-MM-DD" o Date.

- **`conductores`** · _módulo_
  Repositorio del modulo Cuentas vehiculos.

  - **`conductores.fletes()`** · _método_
    La matriz: cada tarifa de la empresa con su flete conductor vigente y su historial.

  - **`conductores.viajesSinTarifa(dias)`** · _método_
    Viajes de la flota propia de los ultimos `dias` que no tienen tarifa (ni en
    el Cuadro ni deducida): no salen en la matriz y no tienen producido
    conductor. Por cliente, con cuantos son, sus placas y el ultimo.

  - **`conductores.guardarFlete(d, usuarioId)`** · _método_
    Guarda el flete conductor de una tarifa desde una fecha ({ tarifaFleteId, valor, tipo TON/FIJO/INTEGRO, desde }).

  - **`conductores.borrarFlete(id)`** · _método_
    Borra un valor de la matriz (no si cambiaria meses congelados).

  - **`conductores.importarFletes(filas, aplicar, usuarioId)`** · _método_
    Importa la matriz desde el Excel (filas { nombre, valor, tipo, desde }):
    cada nombre se busca entre las tarifas de la empresa (sin tildes ni
    signos). Con aplicar = false solo dice cuales encontro; con true las guarda.

  - **`conductores.viajes(mes, empresa, porCorte)`** · _método_
    Los viajes de la flota propia de un mes con su producido conductor y su
    cuenta de viaje. porCorte (lo de Cuentas conductores): del 27 del mes
    anterior al 26 (ver periodoConductores); sin el, el mes calendario (la
    cuenta del vehiculo en Rentabilidad).

  - **`conductores.viajesCercanos(mes, empresa)`** · _método_
    Viajes que se pueden traer a la liquidacion de un mes o que se sacaron de
    ella: los de los periodos del mes anterior y del siguiente que cuentan en
    otro mes, y los del mes que se pasaron a otro. mesPropio: el mes de su
    fecha (con el corte); problemaTraer: por que no se puede pasar a este mes
    (la liquidacion de donde sale ya esta hecha, ver problemaAlMover) o null.

  - **`conductores.moverDeMes(cuadroViajeId, d, usuarioId, empresa)`** · _método_
    Pasa un viaje a la liquidacion de otro mes ({ mes, nota }): al anterior
    (ya se le pago ahi, por ejemplo antes del corte del 27 al 26) o al
    siguiente; el mes del viaje (o vacio) lo devuelve a su mes. Solo a los
    meses vecinos y sin tocar liquidaciones ya hechas (ver problemaAlMover).

  - **`conductores.producidoEntre(desde, hasta)`** · _método_
    Producido conductor por viaje entre dos fechas y si es integro (lo usa la nomina).

  - **`conductores.guardarCuenta(cuadroViajeId, d, usuarioId, empresa)`** · _método_
    Guarda la cuenta de viaje de un viaje (los conceptos, el ACPM vacio = el
    combustible de los anticipos, el producido conductor a mano o vacio = el
    de la matriz, la nota) y deja su gasto en el libro de gastos.

  - **`conductores.sincronizarGasto(cuadroViajeId, usuarioId)`** · _método_
    Deja el gasto del libro igual a la cuenta de viaje: lo borra y lo vuelve a
    crear con el total (si es mayor que cero), en la fecha del viaje y al
    vehiculo. Si el rojo del viaje ya paso a la nomina del conductor (al
    liquidarlo), el viaje carga el total menos ese rojo: lo que recibio el
    conductor (y lo que cambie la cuenta despues). Si el mes esta cerrado, no
    deja cambiarla.

  - **`conductores.agregarTransferencia(cuadroViajeId, d, usuarioId, empresa)`** · _método_
    Agrega una transferencia del gerente a un viaje ({ fecha, valor, nota }):
    completa el anticipo de la bomba y baja el rojo del conductor. No va al
    Cuadro pagos. Devuelve el viaje como queda.

  - **`conductores.borrarTransferencia(id, empresa)`** · _método_
    Borra una transferencia del gerente. Devuelve el viaje como queda.

  - **`conductores.borrarCuenta(cuadroViajeId, empresa)`** · _método_
    Borra la cuenta de viaje de un viaje y su gasto del libro.

  - **`conductores.prestamos(empresa, empleadoId)`** · _método_
    Prestamos (de una empresa o de las dos) con su saldo y lo descontado por mes.

  - **`conductores.guardarPrestamo(d, usuarioId, empresa, id)`** · _método_
    Registra o cambia un prestamo ({ empleadoId, fecha, monto, cuota?, nota? }).

  - **`conductores.borrarPrestamo(id, empresa)`** · _método_
    Borra un prestamo (con lo descontado).

  - **`conductores.descontar(prestamoId, d, usuarioId, empresa)`** · _método_
    Lo que se descuenta de un prestamo en un mes ({ mes, valor }): valor vacio
    o 0 = ese mes no se descuenta. No puede pasar del saldo. Es el mismo dato
    en la nomina y en la liquidacion del conductor.

  - **`conductores.descuentosDelMes(mes)`** · _método_
    Lo que se descuenta de prestamos a cada empleado en un mes.

  - **`conductores.saldosEntre(desde, hasta, mes)`** · _método_
    Saldo de las cuentas de viaje de cada conductor (lo que se le debe o debe)
    y sus viajes sin cuenta, para la nomina de un mes: si el conductor ya se
    liquido en ese mes, los viajes de su liquidacion; si no, los del periodo
    (desde - hasta) que no se liquidaron en otro mes. Asi, al cambiar el
    periodo del producido no aparecen viajes de otra liquidacion.

  - **`conductores.liquidacion(mes, empresa)`** · _método_
    Liquidacion de cada conductor en el mes (el mes del producido): sus viajes
    con producido conductor y cuenta de viaje, la nomina que cubre ese mes
    (sueldo, % y aportes), los prestamos y si ya se le pago.

  - **`conductores.pagar(empleadoId, mes, d, usuarioId, empresa)`** · _método_
    Liquida al conductor en un mes ({ fechaPago }: la fecha en que el gerente
    lo liquida), con su total de ese momento, y carga de una vez el costo de
    su nomina a sus vehiculos (gasto NOMINA en el libro, para la rentabilidad
    y el reparto a socios sin esperar a cerrar la nomina). La nomina toma
    estos valores y al aprobarla no lo carga otra vez. Si ya estaba
    liquidado, solo cambia la fecha.

    Si manejo varios carros en el mes se liquida carro por carro
    ({ vehiculoId }): sus viajes, su rojo y su parte de la nomina; el costo de
    esa parte va solo a ese carro. Los prestamos del mes se descuentan en el
    carro que se elija ({ conPrestamos: true }) o, si no, en el ultimo.

  - **`conductores.quitarPago(empleadoId, mes, empresa, vehiculoId)`** · _método_
    Quita la liquidacion (la de un carro, con vehiculoId) y el costo que cargo
    a los vehiculos (no si la nomina del mes ya se aprobo con ella).

  - **`conductores.recausarLiquidaciones()`** · _método_
    El costo de los conductores va completo al mes de sus viajes
    (causacionConductores): pone asi las fechas de los gastos de las
    liquidaciones que quedaron causados por los dias del periodo de nomina. Los
    de meses cerrados se dejan como estan.

  - **`conductores.devolverRojo(liquidacionConductorId, usuarioId, viajes)`** · _método_
    Devuelve a sus viajes el rojo que una liquidacion paso a la nomina: las
    cuentas vuelven a cargar todos sus gastos (como antes de liquidar).

  - **`conductores.devolverRojoNomina(nominaId, usuarioId)`** · _método_
    Devuelve a sus viajes el rojo que paso a la nomina al aprobarla (al reabrirla o si falla la aprobacion).

  - **`conductores.marcarRojo(conRojo, marca, usuarioId, marcados)`** · _método_
    Marca que el rojo de esas cuentas de viaje ya esta en una nomina (de la
    liquidacion o de la nomina aprobada) y deja cada viaje cargando lo que
    recibio el conductor. `marcados` junta los viajes tocados (para deshacer).

  - **`conductores.aplicarRojoPendiente()`** · _método_
    Una sola vez por liquidacion: las que se hicieron antes de que el rojo
    pasara a la nomina y ya cargaron su costo a los vehiculos: su gasto de
    nomina se rehace con el rojo de sus viajes y esos viajes quedan cargando
    lo que recibio el conductor. Lo que no se pueda (un mes cerrado) se deja
    como estaba y se avisa en el registro. Las liquidaciones sin costo
    cargado toman el rojo al aprobar la nomina.

- **`partesDe(c, calculo, suyos, dias, filas)`** · _función_
  La liquidacion por carro de un conductor que manejo varios en el mes (null
  si fue uno solo). Cada carro liquida solo sus viajes con cuenta de viaje:
  su % salarial y viaticos sobre ellos y su rojo (los sin cuenta no entran:
  no todos los duenos hacen las cuentas al tiempo). Lo fijo de la nomina
  (basico, auxilio, salud y pension) lo pagan los carros de la empresa del
  conductor, por los dias que tuvo cada uno; los de la otra empresa no. Las ya liquidadas quedan como se liquidaron y lo fijo que falta se
  parte entre las demas.

- **`rojoDeViajes(viajes)`** · _función_
  Viajes con cuenta de viaje cuyo rojo aun no paso a una nomina (y con
  vehiculo), el rojo de cada vehiculo y el total.

- **`devolverRojoDe(campo, id, usuarioId, viajes)`** · _función_
  Quita la marca del rojo (por liquidacion o por nomina) y deja esos viajes cargando sus gastos otra vez.

### `src/config.ts`

> Configuracion del backend, leida del .env al arrancar.
>
> Agrupa en el objeto `config` la base de datos, los datos de la empresa, el
> ambiente del RNDC (pruebas o produccion, con su URL, credenciales, modo
> simulacion y reintentos), la numeracion de consecutivos y los filtros de
> SICETAC. Tiene frenos de seguridad: no arranca si el ambiente dice
> "pruebas" pero la URL apunta a produccion, ni expide en produccion sin la
> frase de confirmacion RNDC_CONFIRMO_PRODUCCION.

- **`leerAmbiente()`** · _función_
  Lee RNDC_AMBIENTE del .env ("pruebas" por defecto) y falla al arrancar si
  no es "pruebas" ni "produccion": un error de escritura no debe caer en
  produccion por accidente.

- **`hostDe(url)`** · _función_
  Nombre del servidor de una URL en minuscula, o "" si la URL no es valida.
  Sirve para comparar contra el host de pruebas (lista blanca).

- **`describirAmbiente()`** · _función_
  Banner de arranque: que ambiente esta activo nunca deberia ser una sorpresa.

### `src/consecutivos.ts`

> Numeracion de remesas y manifiestos.
>
> Convencion historica de la empresa: un mismo numero base identifica todo el
> viaje. El manifiesto lo usa tal cual, y cuando el viaje lleva varias remesas,
> la primera tambien va sin sufijo y las siguientes llevan una letra.
>
>   Un cliente:    REM 00006692            MAN 00006692
>   Tres clientes: REM 00006692            MAN 00006692
>                  REM 00006692A
>                  REM 00006692B
>
> Asi, viendo cualquier remesa se sabe a que manifiesto pertenece.
>
> El RNDC solo exige que el consecutivo sea alfanumerico, de maximo 15
> caracteres y que no se repita dentro de la empresa [MANIFIESTO V7 pag. 5,
> REMESA V5 pag. 7]. La convencion de la letra cabe sin problema.

- **`consecutivoRemesa(base, orden)`** · _función_
  Consecutivo de una remesa segun su posicion en el viaje.

  @param base  Numero base del viaje, ej. "00006692".
  @param orden Posicion de la remesa, empezando en 1.

- **`consecutivosDeViaje(base, cantidadRemesas)`** · _función_
  Los consecutivos de todas las remesas de un viaje, en orden.

- **`siguienteBase(ultimoUsado, longitud, prefijo)`** · _función_
  Siguiente numero base a partir del ultimo usado.

  Solo mira la parte numerica, asi que ignora los sufijos de letra: si el
  ultimo viaje llego hasta 00006692B, el siguiente base es 00006693.

- **`mayorConsecutivo(...candidatos)`** · _función_
  El mayor de varios consecutivos, comparando solo sus digitos. Sirve para que
  el siguiente sugerido no quede por debajo de la numeracion del portal.

- **`validarBase(base, cantidadRemesas, yaUsados)`** · _función_
  Revisa que el numero base sirva antes de intentar el despacho.

  El RNDC rechaza el manifiesto completo si el consecutivo se repite, y ese
  rechazo llega despues de haber creado las remesas: mas vale atajarlo aqui.

### `src/contexto.ts`

> Quien hace cada peticion, para la bitacora de cambios (ver bitacora.ts).
>
> exigirSesion guarda aqui el usuario y la ruta (POST /api/cuadro/12...) y
> todo lo que pase dentro de la peticion lo puede leer, aunque sea en otra
> funcion o despues de un await (AsyncLocalStorage de Node). Antes de cada
> escritura en la base, el pool pone esos dos datos en variables de sesion de
> MySQL (@sofi_usuario y @sofi_origen) y los triggers de la bitacora los
> guardan con el cambio. Lo que no viene de una peticion (la sincronizacion
> del RNDC, el mantenimiento del cuadro) queda sin usuario: "Sistema".

- **`variablesBitacora()`** · _función_
  Los valores de @sofi_usuario y @sofi_origen para la escritura en curso (null fuera de una peticion).

### `src/contingencia.ts`

> Manifiestos de contingencia (ver rndc/manifiesto-contingencia.ts): cuando
> el RNDC no deja expedir el manifiesto o no entrega su PDF, la empresa
> imprime uno propio para que el carro salga. El viaje queda marcado
> (viajes.contingenciaEn) y con alerta en la campana hasta que se imprime el
> manifiesto oficial.

- **`t(x)`** · _función_
  Valor del manifiesto como texto; vacio -> null.

- **`n(x)`** · _función_
  Valor del manifiesto como numero; vacio -> 0.

- **`nombresMunicipios(codigos)`** · _función_
  Nombre "MUNICIPIO DEPARTAMENTO" de cada codigo de 8 digitos: del catalogo de
  municipios; si no se importo, la ciudad de algun tercero de ese municipio
  (como el cuadro pagos).

- **`nombreTitular(numId, nombreFlota)`** · _función_
  Nombre del titular del manifiesto: el de Flota, o el tercero o conductor con esa cedula.

- **`datosContingencia(viaje, manifiesto, via, motivo)`** · _función_
  Datos del manifiesto de contingencia de un viaje, a partir de lo que se
  envia (o se enviaria) al RNDC (manifiesto = construirDatosManifiesto) y de
  las plantillas de sus remesas.

- **`contingencia`** · _módulo_
  Repositorio de la marca de contingencia de los viajes.

  - **`contingencia.marcar(viajeId, motivo)`** · _método_
    Marca el viaje: se imprimio de contingencia (conserva la primera fecha; el motivo, el ultimo).

  - **`contingencia.resolver(viajeId)`** · _método_
    Se imprimio el manifiesto oficial: ya no hay contingencia pendiente.

  - **`contingencia.pendientes()`** · _método_
    Viajes con contingencia pendiente (no anulados), los mas viejos primero.

### `src/contratosTerceros.ts`

> Contrato de transporte con los terceros: en cada cargue de un vehiculo de un
> tercero, la oficina le manda a su propietario (el titular del manifiesto) el
> contrato de ese viaje por WhatsApp, cuando lo decida (desde el despacho o
> desde los documentos del viaje). No bloquea nada: el manifiesto se imprime
> igual.
>
> - Plantilla: el texto del contrato con marcadores ({propietario}, {placa},
>   {manifiesto}...), por versiones. Se edita en Configuracion > Empresa; cada
>   contrato recuerda la version con que se lleno.
> - Contrato del viaje: todo sale del viaje (nada se escribe al mandarlo) y la
>   orden de viaje (documento aparte, informativo). El enlace lleva un codigo
>   al azar; se guarda solo su hash, vence a los DIAS_ENLACE dias y al mandar
>   otro el anterior queda anulado.
> - Firma: el propietario abre el enlace, lee el contrato, marca "acepto" y
>   firma con el dedo en la pantalla. Queda la imagen de la firma y la
>   constancia: fecha y hora, IP, navegador y la huella (SHA-256) del texto,
>   la orden y la firma.
> - Si despues de firmar cambian el flete, el anticipo, el vehiculo, el
>   titular o la ruta, la pantalla avisa que la firma ya no corresponde.

- **`condicionesDe(orden)`** · _función_
  Las condiciones de una orden de viaje.

- **`cambiosDesdeFirma(firmadas, ahora)`** · _función_
  Que cambio entre las condiciones firmadas y las de ahora (vacio = nada). Ej.: ["el flete", "el anticipo"].

- **`soloDigitos(s)`** · _función_
  Solo los digitos de un texto.

- **`fechaEnLetras(fecha)`** · _función_
  Dia, mes (en letras) y año de una fecha AAAA-MM-DD, para los marcadores de la firma.

- **`tipoDocumento(codigo)`** · _función_
  Nombre del tipo de documento (codigo del RNDC).

- **`llenarContrato(plantilla, valores)`** · _función_
  Llena la plantilla: cambia cada {marcador} por su valor. Los marcadores sin
  valor quedan como "________" y se devuelven en `faltan` para avisar.
  Ej.: "Placa: {placa}" con { placa: "SWK973" } -> "Placa: SWK973".

- **`huellaContrato(texto, orden, firma)`** · _función_
  Huella (SHA-256) de lo que se firmo: el texto del contrato, la orden de viaje y la imagen de la firma.

- **`diasEntre(desde, hasta)`** · _función_
  Dias entre dos fechas AAAA-MM-DD (o DD/MM/AAAA); null si falta alguna. Ej.: ("2026-12-01", "2026-12-31") -> 30.

- **`nuevoToken()`** · _función_
  Un codigo nuevo para el enlace y su hash (solo el hash se guarda).

- **`hashToken(token)`** · _función_
  Hash (SHA-256) del codigo de un enlace.

- **`pesos(v)`** · _función_
  Pesos con puntos de miles: 1800000 -> "$ 1.800.000".

- **`celularWhatsapp(celular)`** · _función_
  Celular colombiano para WhatsApp: 10 digitos que empiezan por 3, con el 57 adelante; null si no sirve.

- **`mensajeWhatsapp(valores, enlace)`** · _función_
  Mensaje de WhatsApp con el enlace de firma.

- **`esc(s)`** · _función_
  Texto seguro dentro de HTML.

- **`pagina(titulo, cuerpo, script)`** · _función_
  Una pagina completa. Sin scripts, salvo el que se pase con su nonce (la CSP solo deja correr ese).

- **`textoContratoHtml(texto)`** · _función_
  El texto del contrato en parrafos; las lineas que empiezan por "CLAUSULA" son titulos.

- **`documentoContratoHtml(d)`** · _función_
  El contrato como documento: membrete, cuadro con los datos del viaje,
  clausulas y el bloque de firmas (empresa y transportador) con la firma del
  propietario si ya firmo y su constancia.

- **`ordenHtml(o)`** · _función_
  La orden de viaje en HTML.

- **`firmaValida(dataUrl)`** · _función_
  true si es la imagen de una firma: PNG en data URL, de un tamano razonable (ni vacia ni enorme).

- **`json(v)`** · _función_
  Un JSON de MySQL (puede llegar como texto o ya leido).

- **`aContrato(r)`** · _función_
  Fila de contratos_viaje -> ContratoViaje.

- **`contratosTerceros`** · _módulo_
  Repositorio de la plantilla y de los contratos de viaje.

  - **`contratosTerceros.plantilla()`** · _método_
    La plantilla vigente (la ultima version) y desde cuando se pide firma (la primera).

  - **`contratosTerceros.guardarPlantilla(texto, usuarioId)`** · _método_
    Guarda una version nueva de la plantilla (si cambio).

  - **`contratosTerceros.version(id)`** · _método_
    Texto de una version.

  - **`contratosTerceros.delViaje(viajeId)`** · _método_
    El ultimo contrato del viaje que no se anulo (null si no hay).

  - **`contratosTerceros.anteriorDe(placa, documento)`** · _método_
    El ultimo contrato con esa placa o con ese titular (para sugerir el celular).

  - **`contratosTerceros.crear(d)`** · _método_
    Crea el contrato del viaje (anula los anteriores sin firmar o firmados con otras condiciones) y devuelve el codigo del enlace.

  - **`contratosTerceros.porToken(token)`** · _método_
    El contrato de un enlace (por el hash de su codigo).

  - **`contratosTerceros.firmar(id, f)`** · _método_
    Deja firmado el contrato (solo si sigue pendiente).

  - **`contratosTerceros.celularDe(documento)`** · _método_
    Celular del tercero con ese documento (de Clientes / terceros), si lo tiene.

  - **`contratosTerceros.guardarCelular(terceroId, celular)`** · _método_
    Guarda el celular en la ficha del tercero.

### `src/correo.ts`

> Envio de correos por SMTP (cuenta de Gmail / Google Workspace).
>
> Se configura en el .env:
>   SMTP_HOST=smtp.gmail.com
>   SMTP_PUERTO=465
>   SMTP_USUARIO=cuenta@gmail.com
>   SMTP_CLAVE=<contrasena de aplicacion de 16 letras>
>   SMTP_REMITENTE="Transportes Lopez <cuenta@gmail.com>"   (opcional)
>
> Gmail no acepta la contrasena normal de la cuenta por SMTP: hay que activar
> la verificacion en dos pasos y crear una "contrasena de aplicacion"
> (myaccount.google.com/apppasswords). El puerto 465 usa TLS directo.
> Otro proveedor (Office 365, hosting) funciona cambiando host y puerto.
>
> Si no esta configurado, correoConfigurado() es false y quien lo usa debe
> tener un plan B (por ejemplo, mostrar la clave temporal en pantalla).

- **`correoConfigurado()`** · _función_
  true si hay usuario y clave SMTP en el .env. Si es false, quien envia
  correos debe tener un plan B (mostrar la clave temporal en pantalla).

- **`obtenerTransporte()`** · _función_
  Conexion SMTP de nodemailer, creada una sola vez y reutilizada. Puerto 465
  = TLS directo (Gmail); cualquier otro exige STARTTLS.

- **`enviarCorreo(para, asunto, texto, html)`** · _función_
  Envia un correo en texto y HTML desde el remitente configurado. Lanza error
  si el correo no esta configurado o el servidor lo rechaza.

- **`verificarCorreo()`** · _función_
  Verifica conexion y credenciales sin enviar nada.

- **`escapar(s)`** · _función_
  Escapa &, <, > y comillas para meter texto en el HTML del correo.

- **`envoltura(titulo, cuerpo)`** · _función_
  Plantilla HTML comun de los correos: tarjeta blanca con el nombre de la
  empresa, el titulo, el cuerpo y el pie de "correo automatico".

- **`bloqueCodigo(codigo)`** · _función_
  Recuadro destacado para un codigo o clave temporal dentro del correo.

- **`correoClaveTemporal(nombre, email, claveTemp, motivo)`** · _función_
  Correo con usuario y clave temporal, para una cuenta nueva o una clave
  restablecida. Devuelve asunto, texto plano y HTML.

- **`correoCodigoRecuperacion(nombre, codigo, minutos)`** · _función_
  Correo con el codigo de 6 digitos para recuperar la contrasena y los
  minutos de vigencia. Devuelve asunto, texto plano y HTML.

### `src/cuadro.ts`

> Cuadro pagos: control operativo y financiero de los viajes.
>
> Reemplaza la hoja "CUADRO PAGOS" de Excel. Cada fila es un viaje
> facturable (empresa + remision), tenga manifiesto o no. El estado no se
> pinta a mano como en el Excel: se deduce de los datos.
>
> Colores del Excel y su equivalente aqui:
> - blanco: en proceso (EN_RUTA, o sin nada especial)
> - morado: descargo y los papeles aun no estan radicados (las secretarias
>   llaman al conductor)
> - verde (remision): papeles radicados en el cliente
> - azul (fecha): facturado, pero sin numero ni fecha de factura anotados
> - naranja: revisado por contabilidad, falta la gerente
> - amarillo: todo pagado

- **`papelesListos(e)`** · _función_
  Papeles listos para facturar: "listo para facturar" o, en CORAME, ya radicados.

- **`datosAHeredar(anulada, nueva)`** · _función_
  Que hereda la fila del manifiesto nuevo de la del manifiesto anulado al que
  reemplaza: solo lo que en la nueva esta vacio (nunca pisa lo que ya tiene).

  - Los campos de CAMPOS_HEREDABLES (remision, flete, factura, pagos,
    revisiones) si en la nueva son null o vacios.
  - El flete completo (tipo, tarifa y valor fijo) como un bloque, solo si la
    nueva no tiene ni tarifa ni valor fijo: asi no se mezclan dos fletes.
  - Los papeles, si la nueva sigue EN_RUTA y la anulada ya habia avanzado.
  - "Facturado", si la anulada ya estaba facturada.
  Lo que sale del manifiesto (placa, conductor, peso, fecha) es el de la nueva.

- **`esReconocidoPorNombre(empresa)`** · _función_
  Viaje reconocido escrito a mano: el cliente dice RECONOCIDO ("CORAME
  RECONOCIDO", "CARTONES AMERICA RECONOCIDO"). Es de la empresa como los que
  arma SOFI del convenio: no es del dueno, del tercero ni producido del conductor.

- **`reconocidosCorame(v)`** · _función_
  Que reconoce Cartones America por un viaje despachado desde alla (pueden
  ser los dos): 2.000 kg si lleva 4 o mas clientes, y lo que le falte para
  32.000 kg si sus remesas suman menos. Lo de los 32.000 kg es solo para
  tractomulas (configuracion articulada: 2S, 3S...); un camion de 16
  toneladas no se completa. Sin configuracion conocida, se completa.

- **`requiereAnticipoEmpresa(f)`** · _función_
  true si el viaje lleva anticipo de la empresa (ver CLIENTES_CON_ANTICIPO).
  Los urbanos no llevan: los que se facturan con una tarifa URBANO de la
  matriz ("ABURRA LIMPIO URBANO", "RECICLAJES URBANO TOCANCIPA") y, sin
  manifiesto, los que dicen URBANO en la empresa o la ruta.

- **`estadoAnticipoEmpresa(f)`** · _función_
  Estado del anticipo de la empresa de un viaje.

- **`esUrbano(f)`** · _función_
  Viaje urbano: su tarifa de la matriz esta marcada como urbana o dice
  URBANO, o dice URBANO en la empresa o la ruta escrita a mano, o sale y llega
  al mismo municipio. (La tarifa solo se conoce al facturar; por eso se mira
  tambien la ruta.)

- **`num(v)`** · _función_
  Numero de MySQL (DECIMAL llega como texto) a number; null se conserva.

- **`dia(v)`** · _función_
  DATE de MySQL como "AAAA-MM-DD". El pool trabaja en UTC (timezone "Z"): un
  DATE llega como medianoche UTC, asi que se lee en UTC para no correrse un dia.

- **`hoyColombia()`** · _función_
  Fecha de hoy en Colombia (el servidor corre en UTC: de noche ya seria manana).

- **`sumarDias(fecha, dias)`** · _función_
  Suma dias a una fecha "AAAA-MM-DD" y devuelve otra "AAAA-MM-DD".
  Trabaja a mediodia UTC para que ningun cambio de zona la corra de dia.
  Se usa para el vencimiento del saldo de terceros (descargue + 15 dias).

- **`estadoDe(f)`** · _función_
  Estado de una fila a partir de sus datos (exportado para las pruebas).

  - Todo pagado: solo cuando el cliente pago la factura (facturaFechaPago,
    "fecha pago factura"). La "fecha pago cliente" (facturaVence) es solo el
    vencimiento. El saldo del tercero y
    los anticipos de bomba se siguen aparte (columnas y "Saldos vencidos").
  - Papeles y factura son dos estados aparte: un viaje facturado sigue
    diciendo si sus papeles estan radicados o no. `estado` es el de los
    papeles (en proceso, sin radicar, listo para facturar, radicados) y
    `estadoFactura` el de la factura. Solo "todo pagado" (y anulado)
    reemplaza a los dos.
  - Facturado: cuando la factura tiene numero Y fecha, escritos a mano o con
    "Facturar varios". Con solo uno de los dos, o solo marcado, queda como
    "facturado sin datos".

- **`nombreMunicipio(alias, codigo)`** · _función_
  Nombre de un municipio a partir de su codigo DIVIPOLA (expresion SQL):
  primero el catalogo de municipios; si no se importo, la ciudad de algun
  tercero de ese municipio. El RNDC devuelve los de Antioquia sin el cero
  inicial (5308000), por eso se comparan a 8 digitos.

- **`joinMunicipio(alias, codigo)`** · _función_
  Los JOIN de nombreMunicipio (alias + "m" y alias + "t"). La ciudad de los
  terceros se agrupa una sola vez por codigo: antes era una subconsulta por
  fila que recorria todos los terceros (con el catalogo de municipios vacio,
  casi todo el tiempo de cargar el Cuadro, la Rentabilidad y el Inicio).

- **`mapear(r)`** · _función_
  Fila de SELECT_CUADRO -> FilaCuadro.

  Normaliza tipos (fechas a texto, numeros, booleanos), calcula el valor del
  flete (kilos x tarifa, o el fijo), el vencimiento del saldo si es tercero, y
  el estado con estadoDe.

- **`aplicarCruce(id, cruce)`** · _función_
  Viaje de cruce marcado o quitado (acuerdos de excedente): marcado no se
  factura (queda quitado del envio a facturacion, y no sale en alertas ni en
  Cartera); quitado vuelve al envio si lo habia quitado el cruce.

- **`anioPosible(f)`** · _función_
  true si la fecha "AAAA-MM-DD" tiene un año posible (ANIO_MINIMO a ANIO_MAXIMO).

- **`ErrorCuadro`** · _clase_
  Error de validacion del cuadro: la ruta lo responde como 422 con su mensaje.

- **`valorCampo(campo, tipo, crudo)`** · _función_
  Convierte un valor del formulario al tipo de su columna.

  booleano -> 1/0; vacio -> null; numero -> number >= 0 (si no, ErrorCuadro);
  fecha -> "AAAA-MM-DD" valida; texto -> recortado.

- **`validar(datos)`** · _función_
  Revisa y normaliza los datos antes de guardar: tipo de flete KILO/FIJO,
  estado de papeles valido, placa en mayuscula sin guiones ni espacios, y
  empresa en mayuscula. Lanza ErrorCuadro si algo no es valido.

- **`aPosible(t)`** · _función_
  Tarifa posible de la matriz como va en la fila.

- **`cuadro`** · _módulo_
  Repositorio del cuadro pagos: viajes, notas y anticipos de bomba.

  - **`cuadro.sincronizarManifiestos()`** · _método_
    Trae al cuadro los viajes con manifiesto expedido (una fila por remesa) y
    marca como anulados los que se anularon. Es idempotente: la llave unica
    de viajeRemesaId impide repetirlos, y no toca lo que ya se diligencio.

  - **`cuadro.generarReconocidosCorame()`** · _método_
    Reconocidos de Cartones America: por cada manifiesto despachado desde alla
    (alguna remesa con remitente Cartones America) se genera solo un viaje sin
    manifiesto por cada reconocido que le toque (ver reconocidosCorame):
    empresa CARTONES AMERICA, la fecha, la placa y el descargue del viaje, el
    peso reconocido y su concepto, sin anticipo de la empresa. Va con su
    propia factura y sus propias alertas, como cualquier viaje.

    Es idempotente (uno por manifiesto y tipo). Si el viaje cambia (peso,
    clientes) y el reconocido aun no se factura, se actualiza su peso; si ya
    no le toca o el manifiesto se anulo, queda anulado.

  - **`cuadro.reemplazoSugerido(anuladaId)`** · _método_
    Un manifiesto anulado y vuelto a expedir es el MISMO viaje, pero SOFI no
    lo une solo: sugiere el reemplazo y alguien lo confirma (unirConReemplazo).

    El sugerido: un manifiesto vigente de la misma placa y empresa expedido
    despues, dentro de DIAS_REEXPEDICION dias (el mas cercano; con varias
    remesas de la misma empresa, la del mismo orden). null si no hay.

  - **`cuadro.unirConReemplazo(anuladaId, nuevaId)`** · _método_
    Une la fila de un manifiesto anulado con la de su reemplazo (lo confirma
    una persona): en una transaccion le pasa lo que se habia diligenciado y
    que en la nueva esta vacio (datosAHeredar), le mueve los anticipos, las
    notas, la cuenta de viaje, las transferencias del gerente y el mes de la
    liquidacion del conductor (si la nueva no los tiene), deja una nota y
    borra la fila anulada. Devuelve el id de la fila que queda.

  - **`cuadro.mantener()`** · _método_
    Mantenimiento del cuadro, aparte de las lecturas: pasa al cuadro los
    manifiestos nuevos (con los reconocidos de Cartones America), asigna las
    vueltas de anticipos de ida y vuelta y guarda los fletes exactos de la
    matriz. Corre cada MANTENIMIENTO_CADA_MS (ver index.ts) y despues de cada
    cambio (mantenerPronto). Una sola vuelta a la vez.

  - **`cuadro.anticiposPredeterminados()`** · _método_
    Pone el anticipo predeterminado del Zorro (ANTICIPO_ZORRO, por cobrar) en
    sus viajes que aun no lo tienen escrito, desde la fecha del seguimiento.
    No toca los marcados "no aplica" ni los del historial. Devuelve cuantos.

  - **`cuadro.mantenerPronto()`** · _método_
    Pide una vuelta de mantenimiento sin esperarla (despues de expedir,
    editar, importar...). Varias seguidas se juntan en una.

  - **`cuadro.listar({...})`** · _método_
    Todos los viajes del cuadro, del mas reciente al mas antiguo. Solo lee: el
    mantenimiento corre aparte (ver mantener). Si esta corriendo, espera a que
    termine; si nunca ha corrido o se atraso, lo corre antes. A los que no
    tienen flete les pone las tarifas posibles de la matriz (de memoria).

    esperarMantenimiento false (la rentabilidad): no espera la vuelta en curso
    si la ultima termino hace poco; asi lo recien guardado se ve de una vez.

  - **`cuadro.agregarTarifasPosibles(filas)`** · _método_
    Tarifas posibles de la matriz en las filas sin flete (para elegir). Si la
    deduccion es exacta y aun no se guardo, va como unica posible.

  - **`cuadro.deducirFletes(filas)`** · _método_
    Deduce el flete de la matriz (ver src/tarifasFlete.ts) de los viajes sin
    flete, sin tarifa, no anulados, no enviados a facturar y no puestos a
    mano. Solo se guarda el exacto, marcado como automatico (fleteAutomatico)
    para que se vea y se confirme o cambie; los demas quedan para elegir (ver
    agregarTarifasPosibles). Nunca cambia un flete que ya tenga. Devuelve
    cuantos se guardaron.

  - **`cuadro.confirmarFlete(id)`** · _método_
    Deja como revisado el flete que puso SOFI (sin cambiar su valor): ya no se muestra como automatico.

  - **`cuadro.aplicarTarifa(id, tarifaId)`** · _método_
    Pone en un viaje el flete de una tarifa de la matriz elegida a mano (una
    de las posibles, o cualquiera). Queda como manual: la deduccion ya no lo
    cambia.

  - **`cuadro.obtener(id)`** · _método_
    Un viaje con sus anticipos (cada tramo con efectivo, combustible y bomba;
    ver src/anticipos.ts) y sus notas (con autor), la mas reciente primero.
    null si no existe.

  - **`cuadro.mismoViaje(id)`** · _método_
    Las otras filas del mismo viaje que una (las demas remesas del manifiesto en la misma placa
    y los reconocidos del viaje) y si esta fila tiene la cuenta de viaje: el Cuadro pagos avisa
    que las cuentas del viaje se llevan juntas (en la fila de la cuenta de viaje).

  - **`cuadro.crear(datos, usuarioId)`** · _método_
    Viaje sin manifiesto (urbano o planillado por el generador de carga).

  - **`cuadro.actualizar(id, datos)`** · _método_
    Guarda solo los campos que vienen en 'datos' (validados).

    Ademas: al pasar los papeles a RADICADO o RADICADOS sin fecha, se pone la de hoy en
    Colombia; al devolverlos a otro estado, se borra. Si cambia la placa, se
    vuelve a enlazar el vehiculo del catalogo.

  - **`cuadro.borrar(id)`** · _método_
    Solo los viajes creados a mano (sin manifiesto) se pueden borrar.

  - **`cuadro.revisar(id, quien, usuarioId, revisado, fecha)`** · _método_
    Revisado por contabilidad, por la gerente o en Rentabilidad (o se quita la
    marca). Con `fecha` ("AAAA-MM-DD", si se les olvido marcarlo ese dia) queda
    revisado ese dia; si ya estaba revisado, solo cambia la fecha (no quien).

  - **`cuadro.facturar(ids, datos)`** · _método_
    Una factura que cubre varios viajes (los urbanos se facturan juntos).

  - **`cuadro.agregarNota(id, texto, usuarioId)`** · _método_
    Agrega una nota (maximo 1000 caracteres) con su autor. Una nota vacia es un error.

  - **`cuadro.borrarNota(id, notaId)`** · _método_
    Borra una nota de ese viaje.

  - **`cuadro.agregarAnticipo(id, d, usuarioId)`** · _método_
    Registra un anticipo en el viaje: efectivo y combustible, bomba, fecha y,
    si es de ida y vuelta, el anticipo de vuelta (queda para el proximo viaje
    de la placa). Ver anticipos.registrar.

  - **`cuadro.actualizarAnticipo(id, anticipoId, d)`** · _método_
    Solo la fecha de pago a la bomba y la nota se editan; lo demas se borra y se vuelve a crear.

  - **`cuadro.borrarAnticipo(id, anticipoId)`** · _método_
    Quita un anticipo de ese viaje (y la vuelta pendiente si era la ida; ver anticipos.borrarTramo).

- **`bombas`** · _módulo_
  Catalogo de bombas aliadas que entregan anticipos a los conductores.

  - **`bombas.listar()`** · _método_
    Todas las bombas, las activas primero.

  - **`bombas.crear(d)`** · _método_
    Crea una bomba (nombre y ciudad en mayuscula). Nombre + ciudad no se repiten.

  - **`bombas.actualizar(id, d)`** · _método_
    Cambia nombre, ciudad y/o si esta activa. Una bomba inactiva ya no se
    ofrece al registrar anticipos, pero sus anticipos viejos se conservan.

### `src/cuentasPagar.ts`

> Cuentas por pagar (fase 1): proveedores, conceptos de retencion, facturas
> de proveedor y pagos. Las reglas sin base de datos estan en retenciones.ts.
>
> - Toda factura de proveedor pasa por aqui, de credito o de contado (la de
>   contado se registra y se paga en el mismo paso).
> - Cada factura crea su gasto en el libro (origen PROVEEDOR) por el
>   TOTAL (subtotal + IVA), con su reparto a vehiculos, socios o la empresa.
>   Ese gasto se cambia o se anula desde la factura, no desde el libro.
> - Al proveedor se le debe el neto: total menos retefuente, ReteIVA y
>   ReteICA. Las retenciones se calculan con el concepto y el proveedor (ver
>   retenciones.ts) y se pueden cambiar a mano.
> - Un pago (comprobante de egreso) abona a una o varias facturas del mismo
>   proveedor y empresa, sin pasarse del saldo. Cuando una factura queda en
>   cero, su gasto toma la fecha del ultimo pago (flujo de caja); si se anula
>   un pago, vuelve a quedar por pagar. Sin datos bancarios: solo la forma de
>   pago y una referencia.

- **`texto(v, max)`** · _función_
  Texto recortado, o null si queda vacio.

- **`plata(v)`** · _función_
  Pesos con dos decimales como maximo.

- **`si(v)`** · _función_
  Si/no que llega del navegador.

- **`fechaDe(v, campo)`** · _función_
  Fecha "AAAA-MM-DD" valida o error con el nombre del campo.

- **`valorDe(v, campo, {...})`** · _función_
  Valor en pesos mayor o igual que cero (o error).

- **`enTransaccion(fn)`** · _función_
  Ejecuta en una transaccion.

- **`aConcepto(r)`** · _función_
  Concepto de la base al tipo.

- **`prepararPago(con, d, empresa, proveedorId, sinPagoId)`** · _función_
  Valida un pago y decide a que facturas abona: con aplicaciones ({ facturaId,
  valor }) las revisa contra el saldo; con solo el valor abona primero a la
  que vence antes. Bloquea las facturas del proveedor (dos pagos al tiempo no
  pasan del saldo). sinPagoId: al corregir un pago, su propio abono no cuenta
  como pagado.

- **`cuentasPagar`** · _módulo_
  Cuentas por pagar: proveedores, conceptos de retencion, facturas y pagos.

  - **`cuentasPagar.conceptos()`** · _método_
    Conceptos de retencion (los inactivos al final).

  - **`cuentasPagar.guardarConcepto(d, id)`** · _método_
    Crea o cambia un concepto. Cambiarlo no toca las facturas ya registradas.

  - **`cuentasPagar.proveedores(filtro)`** · _método_
    Proveedores con lo que se les debe.

  - **`cuentasPagar.guardarProveedor(d, id)`** · _método_
    Crea o cambia un proveedor (el NIT no se repite).

  - **`cuentasPagar.facturas(filtro)`** · _método_
    Facturas de proveedor con su saldo y sus pagos, las mas recientes primero.

  - **`cuentasPagar.leerFactura(d, id)`** · _método_
    Valida la factura y calcula sus retenciones (salvo que vengan a mano).
    Devuelve las columnas de la factura y los datos del gasto que crea.

  - **`cuentasPagar.crearFactura(d, usuarioId, recurrente)`** · _método_
    Registra una factura y su gasto. De contado (pagoContado con fecha y
    forma): queda pagada en el mismo paso. Con reemplazaGastoId, reemplaza un
    gasto manual del libro (se anula). Devuelve el id.

  - **`cuentasPagar.actualizarFactura(id, d)`** · _método_
    Cambia una factura y su gasto. El neto no puede quedar por debajo de lo ya pagado.

  - **`cuentasPagar.cambiarSubtotalSinPagos(id, subtotal)`** · _método_
    Cambia el subtotal de una factura sin pagos (el valor nuevo de un gasto
    recurrente desde una fecha). Las retenciones se recalculan (salvo que
    esten a mano). Con pagos no se toca.

  - **`cuentasPagar.anularFactura(id)`** · _método_
    Anula una factura sin pagos y su gasto (queda en el libro como anulado).

  - **`cuentasPagar.eliminarFactura(id)`** · _método_
    Elimina una factura del todo (no queda como anulada): borra su gasto del
    libro (su mes debe estar abierto) y sus pagos. Un pago que tambien abona
    a otras facturas no se borra: hay que anularlo o corregirlo primero.

  - **`cuentasPagar.registrarPago(d, usuarioId)`** · _método_
    Registra un pago a un proveedor. Con aplicaciones ({ facturaId, valor }),
    abona a esas facturas; con solo el valor, abona primero a la que vence
    antes. Nunca deja una factura con saldo negativo. Devuelve el id.

  - **`cuentasPagar.actualizarPago(id, d)`** · _método_
    Corrige un pago: la fecha en que se hizo, la forma, la referencia, la nota
    y a que facturas abona (y cuanto). La empresa y el proveedor no cambian.
    Las facturas que deja y las que toma recalculan su saldo y su gasto.

  - **`cuentasPagar.anularPago(id)`** · _método_
    Anula un pago: sus facturas vuelven a quedar con saldo.

  - **`cuentasPagar.sincronizarGasto(facturaIds)`** · _método_
    Fecha de pago del gasto de cada factura: la del ultimo pago si quedo en cero; si no, por pagar.

  - **`cuentasPagar.pagos(filtro)`** · _método_
    Pagos a proveedores, los mas recientes primero.

  - **`cuentasPagar.porVencer(dias)`** · _método_
    Facturas con saldo vencidas o que vencen en los proximos dias (para Sofi en el Inicio).

### `src/cuentasRepuestos.ts`

> Cuentas entre socios por repuestos (mantenimiento, fase 3).
>
> Como lo decidio la gerencia (23/12/2026): un socio (o la empresa) compra un
> lote y los repuestos terminan en vehiculos de cualquier socio; el dueno del
> vehiculo le paga al que compro POR APARTE, no por el reparto de utilidades.
>
> Cada cosa usada es un cargo:
> - Una llanta se cobra una sola vez, en el vehiculo y la fecha en que se monto
>   por primera vez (si despues se rota a otro vehiculo no se vuelve a cobrar).
> - Un repuesto se cobra al sacarlo del lote para un vehiculo.
> El costo se reparte entre los duenos del vehiculo segun su participacion en
> esa fecha (la de Reparto a socios); la parte del propio comprador no se
> cobra. Lo que no tiene participacion registrada queda "sin dueno" para
> revisarlo. Los pagos entre socios se restan, y lo que A le debe a B se cruza
> con lo que B le debe a A.
>
> Sin base de datos: se prueba aparte (cuentasRepuestos.test.ts).

- **`pesos(n)`** · _función_
  Redondeo a pesos.

- **`par(a, b)`** · _función_
  Clave de un par en orden (el menor primero; la empresa, null, es -1).

- **`saldosRepuestos(cargos, pagos)`** · _función_
  Saldos entre socios: por cada par, lo que uno le debe al otro ya cruzado y
  con los pagos restados. Solo devuelve los pares con movimiento; el deudor es
  el que queda debiendo (si quedan a paz y salvo, saldo 0).

### `src/cuentasVehiculo.ts`

> Cuenta de cada vehiculo en el mes (como el cuadro SWK-973 de Excel): para
> que cada dueno vea lo que produjo su carro, viaje por viaje, y lo que le
> queda despues de los gastos.
>
> No calcula nada nuevo: junta lo que ya esta en el sistema.
> - Por viaje (Rentabilidad): flete de la empresa, sus descuentos
>   (retencion, ICA, anticipo de renta, 4 x 1000, Supertransporte, comision,
>   T. Lopez, descargue, poliza), el producido (flete - descuentos), el
>   anticipo y el saldo que se le liquida al dueno con su fecha de pago.
> - Por viaje (Cuentas vehiculos): el conductor, su flete conductor (integro
>   o no), lo que gana el conductor por el viaje (el % o el integro), lo que
>   recibio, lo que gasto y el rojo (gastos - recibido).
> - El resumen del mes es la cascada de Utilidades del vehiculo: ingresos -
>   descuentos - anticipos y gastos directos (arreglos, cuentas de viaje...) -
>   conductor (nomina) - gastos generales = lo que queda. Si el mes esta
>   aprobado en Utilidades, es la foto aprobada.

- **`c2(v)`** · _función_
  Centavos exactos.

- **`cuentasVehiculos(mes, empresa)`** · _función_
  Las cuentas de los vehiculos de un mes (con viajes o gastos), con la marca de mes aprobado en Utilidades.

### `src/db.ts`

> Conexion a MySQL y esquema de la base.
>
> - `pool`: conexiones compartidas (mysql2, en UTC: timezone "Z"). Antes de
>   cada escritura pone quien la hace en @sofi_usuario y @sofi_origen, para la
>   bitacora de cambios (ver contexto.ts y bitacora.ts).
> - `conCandado`: ejecuta una funcion con un candado de MySQL (GET_LOCK), por
>   ejemplo para que dos despachos no tomen el mismo consecutivo.
> - `initSchema`: crea las tablas y agrega las columnas que falten al arrancar.

- **`conCandado(nombre, fn, segundos)`** · _función_
  Ejecuta `fn` con un candado de MySQL (GET_LOCK) tomado: si otra peticion
  tiene el mismo candado, esta espera a que lo suelte.

  Se usa para la numeracion del despacho: elegir el siguiente consecutivo y
  guardar el viaje tiene que ser un solo paso. Sin el candado, dos personas
  que despachan al mismo tiempo leen el mismo "ultimo numero" y ambas toman
  el siguiente. El candado vive en MySQL (no en memoria), asi que sirve
  aunque algun dia corran varias copias del backend.

  GET_LOCK pertenece a la conexion, por eso se aparta una del pool durante
  todo el bloque. `fn` puede usar el pool normal para sus consultas.

- **`initSchema()`** · _función_
  Crea o actualiza el esquema de la base al arrancar el servidor.

  Como funciona:
  1. CREATE TABLE IF NOT EXISTS de cada tabla (no toca las que ya existen).
  2. Lista 'columnas': agrega las columnas nuevas que falten, consultando
     information_schema (MySQL no tiene ADD COLUMN IF NOT EXISTS).
  3. Indices y ajustes de datos idempotentes (se pueden correr en cada
     arranque sin pisar lo que ya esta).
  Asi un despliegue nuevo actualiza la base solo, sin migraciones manuales.

- **`efectivoEnFacturasBomba()`** · _función_
  Una sola vez: la relacion de la bomba (el PDF de COESCO) solo trae el
  combustible y las facturas se cruzaron sin el efectivo, que la bomba si
  cobra. A cada factura ya cruzada se le pone el efectivo registrado de sus
  tanqueos (ya verificado): un vale de efectivo por tanqueo, sube el total de
  la factura (y el del pago a la bomba en que va) y, si ya se pago, ese
  efectivo queda pagado con ella. Las facturas nuevas ya lo traen al cruzarse.

- **`unificarCollation()`** · _función_
  Deja todas las tablas con la misma collation que la tabla viajes.

  Por que: las tablas que se crean en un arranque toman la collation por
  defecto del servidor (en MySQL 8 es utf8mb4_0900_ai_ci), pero las que venian
  de antes pueden tener otra (utf8mb4_general_ci, como en MariaDB). Al
  comparar textos de dos tablas distintas en una consulta, MySQL responde
  "Illegal mix of collations ... for operation '='". Convirtiendo las que no
  coinciden, todas quedan iguales (solo se tocan las distintas, que suelen ser
  las nuevas y pequenas). Si algo falla se avisa y el sistema sigue.

### `src/deudasSocios.ts`

> Deudas de los socios con la empresa (Gastos > Deudas de socios): una cuenta
> por cobrar a cada socio, que pagan sus vehiculos. Los calculos estan en
> calculoDeudas.ts.
>
> - Una deuda es del socio y se divide entre los vehiculos que se elijan (por
>   su participacion en cada uno o en partes iguales). Es una sola deuda: se
>   ve a nombre del socio y en cada vehiculo con su parte.
> - Tipos:
>   . APLAZADO: un gasto que el socio pidio no asumir ese mes. La empresa lo
>     cubre: en el reparto de ese mes vuelve al fondo de los vehiculos. La
>     rentabilidad no cambia (el gasto si ocurrio en su mes).
>   . PRESTAMO: plata que la empresa le presto o le adelanto al socio.
>   . ANTERIOR: lo que ya debia antes de empezar en el sistema.
> - Abonos:
>   . REPARTO: se descuenta en el reparto de un mes: sale del fondo de los
>     vehiculos de la deuda, en la misma proporcion. SOFI no lo propone solo:
>     se registra a mano (el reparto solo avisa de las deudas pendientes).
>   . PAGO: el socio pago directo; no mueve los fondos.
> - Un mes aprobado en Reparto a socios no cambia: sus aplazados y descuentos
>   quedan como estan.
> - Las deudas por cuotas de creditos que no se pagaron siguen en Descontar.

- **`texto(v, max)`** · _función_
  Texto recortado (vacio = null).

- **`fechaDe(v, campo)`** · _función_
  Fecha AAAA-MM-DD valida.

- **`montoDe(v, campo)`** · _función_
  Valor en pesos mayor que cero.

- **`cierresReparto()`** · _función_
  Fechas de cierre del reparto escritas a mano ({ "AAAA-MM": "AAAA-MM-DD" }).

- **`repartosAprobados()`** · _función_
  Lo aprobado en Reparto a socios: los meses completos y los carros sueltos.

- **`mesInicio()`** · _función_
  Mes en que arrancan los fondos (el primer periodo completo desde la fecha de inicio de los gastos).

- **`exigirMesAbierto(mes, que, vehiculos)`** · _función_
  Un mes que mueve los fondos de esos carros: desde el inicio y sin aprobar el reparto de ninguno de ellos.

- **`participaciones()`** · _función_
  Participaciones de todos los vehiculos (con su vigencia).

- **`sociosConVehiculos(fecha)`** · _función_
  Los socios activos con sus vehiculos y su participacion en una fecha (para elegir a que vehiculos va la deuda).

- **`leerDeuda(d)`** · _función_
  Lee y valida una deuda nueva; devuelve sus datos y la parte de cada vehiculo.

- **`deudasSocios`** · _módulo_
  Deudas de los socios con la empresa: crear, anular, abonar y listar.

  - **`deudasSocios.previa(d)`** · _método_
    Como quedaria repartida una deuda entre los vehiculos (sin guardar).

  - **`deudasSocios.crear(d, usuarioId)`** · _método_
    Crea una deuda ({ socioId, tipo, fecha, descripcion, monto, vehiculos,
    reparto PARTICIPACION/IGUALES, gastoId? }). Un aplazado mueve el fondo de
    su mes: ese mes debe estar desde el inicio y sin aprobar.

  - **`deudasSocios.anular(id)`** · _método_
    Anula una deuda sin abonos (un aplazado, solo si su mes no esta aprobado).

  - **`deudasSocios.abonar(deudaId, d, usuarioId)`** · _método_
    Abona a una deuda ({ tipo REPARTO/PAGO, mes (REPARTO), fecha (PAGO),
    monto, nota? }). REPARTO: se descuenta del fondo de los vehiculos de la
    deuda en el reparto de ese mes (desde el inicio y sin aprobar).

  - **`deudasSocios.quitarAbono(abonoId)`** · _método_
    Quita un abono (uno descontado en un reparto, solo si ese mes no esta aprobado).

  - **`deudasSocios.listar()`** · _método_
    Todas las deudas (tambien las anuladas) con sus vehiculos, abonos y saldo.

  - **`deudasSocios.delMes(mes)`** · _método_
    Lo que las deudas mueven en el fondo de cada vehiculo en un mes ("AAAA-MM", su periodo de reparto): aplazados (suman) y descuentos (restan).

  - **`deudasSocios.pendientesPorSocio()`** · _método_
    Lo que cada socio debe hoy (solo los que deben), para avisar en el reparto.

### `src/documentosEmpresa.ts`

> Documentos con vencimiento de las dos empresas (Transportes Lopez y M&C):
> camara de comercio, habilitacion, polizas, certificados... Se guarda solo el
> nombre, el numero y la fecha de vencimiento (el sistema no guarda archivos).
> Se editan en Configuracion y avisan en "Sofi te cuenta" del Inicio.

- **`texto(v, max)`** · _función_
  Texto recortado o null si viene vacio.

- **`validarDocumento(d)`** · _función_
  Valida lo que llega del formulario: empresa LOPEZ o MYC, nombre obligatorio
  y fecha "AAAA-MM-DD" (o vacia). Exportado para las pruebas.

- **`documentosEmpresa`** · _módulo_
  Lectura y escritura de los documentos de las empresas.

  - **`documentosEmpresa.listar()`** · _método_
    Todos, por empresa y por vencimiento (los sin fecha al final).

  - **`documentosEmpresa.crear(d)`** · _método_
    Agrega un documento. Devuelve su id.

  - **`documentosEmpresa.actualizar(id, d)`** · _método_
    Cambia un documento (por ejemplo, la fecha al renovarlo).

  - **`documentosEmpresa.borrar(id)`** · _método_
    Borra un documento (queda en la papelera de Control interno).

### `src/duenos.ts`

> Duenos de los vehiculos, para separar la cartera por socio (filtro de
> Cartera). Cada vehiculo tiene su dueno en vehiculos.dueno; NULL = tercero.

- **`grupoDe(dueno)`** · _función_
  Grupo del vehiculo a partir de su dueno (vacio o desconocido = terceros).

### `src/excedentes.ts`

> Acuerdos de excedente con un cliente (Aburra Limpio y los que vengan).
>
> El SICETAC suele quedar por encima de lo que el cliente paga por el viaje:
> se factura el SICETAC (es lo que dice el manifiesto) pero el viaje vale lo
> ACORDADO. La diferencia (excedente) queda en la empresa y se le debe al
> cliente; cuando alcanza para un viaje, el cliente planilla uno aparte que no
> se factura (viaje de CRUCE, sin manifiesto de la empresa) y con ese
> excedente se le paga al vehiculo. Asi quedan a paz y salvo.
>
> - Cuadro pagos, facturacion y Cartera usan el valor de la FACTURA (lo que se
>   cobra). Liquidacion de viajes, Rentabilidad, Utilidades, Reparto, Cuenta
>   del vehiculo y cuentas de conductores usan el valor ACORDADO (lo que vale
>   el viaje): ver valorAcordadoDe y FilaCuadro.valorAcordado.
> - El valor acordado sale de la vigencia de la matriz de fletes que rige en
>   la fecha del viaje (tarifas_flete_valores.valorAcordado: TON por tonelada
>   del peso de la remision, FIJO por viaje; ver src/tarifasVigencias.ts), solo
>   para los viajes del cliente desde que rige su acuerdo; o se escribe a mano
>   en el viaje (valorAcordadoManual).
> - Un viaje de cruce no se factura (queda quitado del envio a facturacion y
>   fuera de Cartera) y resta del excedente su valor acordado.
> - El control (como el Excel "Control fletes Aburra"): por cliente, cada
>   viaje con su factura, lo acordado, la diferencia y el saldo que se le debe.

- **`llave(s)`** · _función_
  Nombre para comparar clientes (sin espacios de mas ni mayusculas).

- **`armarControl(acuerdo, tarifas, filas, clienteDe)`** · _función_
  Arma el control de un acuerdo con los viajes del cuadro (exportado para las
  pruebas): los del cliente desde que rige, no anulados y con valor acordado,
  en orden, con la diferencia y el saldo que se le debe.

  clienteDe: el cliente de un viaje (la razon social de su tarifa o, sin
  tarifa, la empresa del cuadro).

- **`fecha(v, que)`** · _función_
  Fecha AAAA-MM-DD o error.

- **`exigirAcuerdoLibre(cliente, desde, hasta)`** · _función_
  El acuerdo de un cliente empieza a regir (o cambia de fecha) entre desde y
  hasta: sus viajes con valor acordado en la matriz pasan a valer otra cosa,
  asi que no pueden estar ya cerrados (repartidos, mes cerrado o liquidados al
  dueno; ver viajesCongelados).

- **`excedentes`** · _módulo_
  Repositorio de los acuerdos de excedente.

  - **`excedentes.listar()`** · _método_
    Los acuerdos con su control, y las tarifas de la matriz (con su cliente)
    para armar uno nuevo o agregarle valores acordados.

  - **`excedentes.guardarAcuerdo(d)`** · _método_
    Crea o cambia el acuerdo de un cliente ({ id?, cliente, desde, saldoInicial, nota }).
    Desde cuando rige no puede caer en un mes cerrado: cambiaria su rentabilidad.

### `src/facturacion.ts`

> Envio a facturacion: el cuadro que se le manda a la contadora (que factura
> en World Office) con los viajes listos para facturar, y la matriz de fletes
> de la que salen los valores sugeridos.
>
> - La matriz se importa desde el Excel "MATRIZ FLETES" (el frontend lo lee y
>   manda las filas); no vive en el repositorio porque son precios reales.
> - Lo que la matriz sugiere (valor, peso minimo) se puede cambiar en cada
>   viaje: hay valores negociados aparte. Al enviar, lo editado queda en el
>   viaje del cuadro pagos (flete, peso facturado, nota, remision, factura).

- **`texto(v, max)`** · _función_
  Texto recortado; vacio -> null.

- **`numero(v)`** · _función_
  Numero positivo; vacio o invalido -> null.

- **`normalizarTarifa(t)`** · _función_
  Valida y normaliza una tarifa recibida (de la importacion o de una edicion).

- **`mapearTarifa(r)`** · _función_
  Fila de tarifas_flete -> TarifaFlete.

- **`facturacion`** · _módulo_
  Matriz de fletes y envio a facturacion: lectura y escritura en la base.

  - **`facturacion.tarifas()`** · _método_
    La matriz de fletes, por nombre (sin las retiradas).

  - **`facturacion.reemplazarTarifas(lista, vigenteDesde)`** · _método_
    Deja la matriz igual a la importada (en una transaccion: si algo falla
    queda la anterior), sin romper lo que cuelga de ella: cada tarifa se busca
    por su nombre y se actualiza en su lugar (conserva su id, asi los viajes
    siguen enlazados y la matriz de fletes conductor sigue colgando de ella);
    las nuevas se agregan. Las que ya no vienen se borran si ningun viaje ni
    la matriz de fletes conductor las usa; si las usan, quedan retiradas (no
    salen en la matriz ni en la deduccion, pero el historial no se pierde).
    Los viajes conservan su valor: cada uno guarda su copia del flete.

    Vigencias: los valores del Excel rigen desde vigenteDesde (hoy si no se
    dice). Si el de una tarifa cambia, se le agrega una vigencia desde esa
    fecha (con el acordado que ya tenia); las tarifas nuevas rigen desde siempre.

  - **`facturacion.crearTarifa(datos)`** · _método_
    Agrega una tarifa a la matriz sin importar el Excel, y la devuelve.

  - **`facturacion.actualizarTarifa(id, datos)`** · _método_
    Cambia una tarifa (nombre, razon social, valor, tipo, pesos, observaciones, urbano) y la devuelve.

  - **`facturacion.porFacturar()`** · _método_
    Viajes listos para facturar (papeles radicados, sin factura con fecha), y
    los ya enviados a la contadora que aun no tienen fecha de factura (para
    poder volver a generar el cuadro). Con el radicado de la remesa y la
    ultima tarifa usada con cada cliente (para sugerirla).

  - **`facturacion.quitarDelEnvio(id, motivo, usuarioId)`** · _método_
    Quita un viaje del envio a facturacion: no se factura (p. ej. el
    manifiesto se anulo y el viaje se quedo en la lista). Deja de salir en el
    envio hasta que se devuelva.

  - **`facturacion.devolverAlEnvio(id)`** · _método_
    Devuelve al envio a facturacion un viaje quitado (si fue un error).

  - **`facturacion.guardarEnvio(filas)`** · _método_
    Guarda en cada viaje lo que se envia a facturar y marca la fecha de envio.

    Por viaje: tarifa de la matriz, tipo (TON: valor por tonelada y peso
    facturado; FIJO: el total), remision, nota de la factura y consecutivo de
    factura (manual: hay varias empresas). El flete del cuadro pagos queda con
    estos valores. Todo en una transaccion.

### `src/fechas.ts`

> Fechas que llegan del formulario.
>
> <input type="datetime-local"> entrega la hora SIN zona ("2026-10-01T11:00").
> new Date() la interpreta en la zona del SERVIDOR: en el computador de la
> oficina (Colombia) daba la hora correcta, pero el servidor corre en UTC y la
> corria 5 horas (11:00 quedaba como 06:00 en el RNDC). La hora que escribe el
> despachador es SIEMPRE hora de Colombia, asi que se interpreta asi, sin
> depender de la zona del servidor. Colombia no tiene horario de verano: UTC-5.

- **`fechaHoraColombia(valor)`** · _función_
  Fecha y hora escritas en Colombia. Si ya trae zona (ISO con Z u offset), se respeta.

### `src/flota.ts`

> Flota de un vehiculo: propia (Transportes Lopez o Transportes M&C) o de un
> tercero. Va en su propio archivo porque la usan cuadro, anticipos y
> reportes al armar sus consultas (cuadro y anticipos se importan entre si).

- **`sqlFlota(ve)`** · _función_
  Expresion SQL con la flota del vehiculo de alias `ve`: la que tenga escrita
  (LOPEZ o MYC) o, si dice TERCERO o no esta en Flota, la que sale del
  propietario o del tenedor: con el NIT de Transportes Lopez es LOPEZ, con el
  de M&C es MYC y con cualquier otro, TERCERO. Asi un carro de la empresa que
  nadie marco como propio no aparece en Pago a terceros. Los NIT se comparan
  con sus primeros 9 digitos (sin el digito de verificacion).

### `src/gastos.ts`

> Libro de gastos de las dos empresas (Transportes Lopez y Transportes M&C),
> creditos y cierre de meses. Fase 1 del modulo de gastos, prorrateo y reparto
> de utilidades.
>
> - Un gasto (o ingreso) tiene empresa, categoria, monto, fecha de pago (flujo
>   de caja), proveedor y factura (numero y si es credito o debito, para el
>   reporte de facturas credito de la contadora) y su forma:
>   . UNICO (lo normal): se causa en la fecha de pago (o la del gasto, si
>     aun no se paga).
>   . DIFERIDO: se paga una vez y se causa en cuotas mensuales o quincenales
>     (un seguro anual en 12 meses).
>   . RECURRENTE: lo genera un gasto recurrente (arriendo, honorarios,
>     servicios) cada mes o quincena, con el valor vigente en ese periodo;
>     cuando el valor cambia se registra desde una fecha y el historico queda.
> - Antes de guardar se buscan gastos repetidos (la factura que llega por
>   correo y en fisico): la misma factura, o el mismo valor y fecha con una
>   descripcion parecida. Si hay, se pregunta antes de guardar (reglasGastos.ts).
> - Destinos: los vehiculos que se marquen (una parte por carro), partes
>   directas a socios (valor fijo, porcentaje o partes) y/o la empresa (lo
>   que no se le carga a ningun carro: baja la rentabilidad de la empresa).
> - El reparto se calcula al guardar y queda escrito (gastos_reparto): no
>   cambia solo. Editar el gasto lo recalcula, y solo se puede en meses
>   abiertos (periodos_cierre).
> - Lo que una empresa le debe a la otra no es una cuenta entre empresas: es
>   un gasto en una y un ingreso en la otra, cada uno con su reparto.
> - Montos en DECIMAL; las cuentas se hacen en centavos (ver prorrateo.ts).
> - Creditos: se crean con la cuota que cobra el banco y, si se quiere, la
>   tasa mensual (si no se escribe, se deduce de monto, plazo y cuota) y el 4 x 1000 que se
>   descuenta a cada cuota. Tabla de amortizacion (capital, interes, saldo);
>   al registrar el pago de una cuota (con el valor que de verdad se pago) se
>   crea su gasto con el reparto del credito, sumando su 4 x 1000.
> - Nomina (fase 2): al aprobarla se crea un gasto por empleado, causado por
>   dias entre los meses que cubre (causaHasta). Esos gastos se cambian
>   desde la nomina, no desde el libro.

- **`mes(fecha)`** · _función_
  Mes de una fecha ("AAAA-MM").

- **`texto(v, max)`** · _función_
  Texto recortado y sin espacios de sobra, o null si queda vacio.

- **`decimal(centavos)`** · _función_
  Centavos como DECIMAL para la base ("1234.50").

- **`fechaDe(v, campo)`** · _función_
  Fecha "AAAA-MM-DD" valida o error con el nombre del campo.

- **`linkDe(v)`** · _función_
  Link del soporte: vacio o una direccion http(s).

- **`leerDestinos(x)`** · _función_
  Destinos que llegan del navegador, validados contra los vehiculos propios y los socios.

- **`conErrores(fn)`** · _función_
  Convierte los errores de reparto en errores de validacion (422).

- **`validarGasto(d)`** · _función_
  Valida lo que llega del formulario del gasto.

- **`causacionesDe(g)`** · _función_
  Causaciones de un gasto: por dias si tiene causaHasta (nomina); si no, en cuotas mensuales o quincenales.

- **`limites()`** · _función_
  Fecha desde la que se registran gastos y meses cerrados.

- **`exigirAbierto(fechas)`** · _función_
  Las causaciones deben ser desde la fecha de corte y en meses abiertos.

- **`escribirReparto(con, gastoId, g)`** · _función_
  Escribe las causaciones y el reparto de un gasto (borra los que tuviera).

- **`exigirManual(g, accion)`** · _función_
  Los gastos de un credito o de la nomina se cambian desde alla.

- **`enTransaccion(fn)`** · _función_
  Ejecuta en una transaccion.

- **`valorGastoCuota(credito, cuota, valor)`** · _función_
  Lo que va al gasto de una cuota (centavos): lo pagado (o solo el interes:
  lo pagado menos el capital de la tabla) mas su 4 x 1000.

- **`destinosDe(v)`** · _función_
  Destinos guardados (JSON) a la lista.

- **`gastos`** · _módulo_
  Libro de gastos, cierres de mes y creditos.

  - **`gastos.opciones()`** · _método_
    Lo que necesita el formulario: vehiculos propios, socios, categorias, fecha de corte y meses cerrados.

  - **`gastos.listar(filtro)`** · _método_
    Gastos (no anulados salvo que se pidan) de una empresa o de las dos, los mas recientes primero.

  - **`gastos.crear(d, usuarioId, origen)`** · _método_
    Registra un gasto con sus causaciones y su reparto. Devuelve el id.

  - **`gastos.actualizar(id, d, {...})`** · _método_
    Cambia un gasto y recalcula su reparto (solo si sus meses, los de antes y
    los nuevos, estan abiertos). desdeOrigen: lo cambia el modulo que lo creo
    (la factura de proveedor), no el libro.

  - **`gastos.pago(id, d, {...})`** · _método_
    Solo la fecha de pago y el link del soporte (no tocan el reparto, asi que
    se pueden cambiar con el mes cerrado). La fecha de pago de una factura de
    proveedor la ponen sus pagos en Cuentas por pagar (desdeOrigen).

  - **`gastos.concepto(id, d)`** · _método_
    Corrige el concepto de un gasto: categoria y descripcion. Sirve para
    cualquier gasto (de nomina, recurrente, proveedor, credito...), porque no
    toca valores ni reparto; por eso tambien con el mes cerrado.

  - **`gastos.anular(id, {...})`** · _método_
    Anula un gasto: deja de contar (se borra su reparto) pero queda en el libro. desdeOrigen: lo anula la factura de proveedor.

  - **`gastos.revisarDuplicados(d)`** · _método_
    Gastos ya guardados que pueden ser el mismo que este (la misma factura, o
    el mismo valor y fecha con una descripcion parecida). Se usa antes de
    guardar para preguntar.

  - **`gastos.recurrentes(filtro)`** · _método_
    Gastos recurrentes con el historial de sus valores.

  - **`gastos.guardarRecurrente(d, usuarioId, id)`** · _método_
    Crea o cambia un gasto recurrente ({ empresa, tipo, categoria, descripcion,
    proveedor?, tipoFactura?, destinos, periodicidad, desde, hasta?, monto }).
    Al crearlo, el monto es su valor desde `desde`; despues el valor se cambia
    con cambiarValor (para no perder el historico).

  - **`gastos.cambiarValor(id, d, usuarioId)`** · _método_
    Cambia el valor de un recurrente desde una fecha ({ desde, monto }). Los
    periodos anteriores conservan el valor de su momento; los ya generados
    desde esa fecha que no se han pagado (y en meses abiertos) toman el nuevo.

  - **`gastos.estadoRecurrente(id, d)`** · _método_
    Termina un recurrente (no genera mas desde el dia siguiente a `hasta`) o lo vuelve a activar ({ activo, hasta? }).

  - **`gastos.generarRecurrentes(usuarioId)`** · _método_
    Genera los gastos de los recurrentes activos para los periodos que ya
    tocaron (hasta hoy), desde la fecha de inicio de los gastos y en meses
    abiertos. Cada uno queda por pagar con el valor vigente en su periodo.
    No repite: un periodo ya generado (o anulado) no se vuelve a crear.

  - **`gastos.revisarCausaciones(g)`** · _método_
    Revisa que se puedan crear gastos con estas causaciones (desde la fecha de inicio y en meses abiertos).

  - **`gastos.recausar(gastoId, causaDesde, causaHasta)`** · _método_
    Cambia las fechas de causacion de un gasto generado (nomina o liquidacion)
    y rehace sus causaciones. Los meses, los de antes y los nuevos, deben estar
    abiertos. false si no habia que cambiar nada.

  - **`gastos.borrarDeNomina(nominaId)`** · _método_
    Borra los gastos que genero una nomina (al reabrirla). Sus meses deben estar abiertos.

  - **`gastos.borrarDeLiquidacion(liquidacionConductorId)`** · _método_
    Borra los gastos que genero la liquidacion de un conductor (al quitarla). Sus meses deben estar abiertos.

  - **`gastos.borrarGastoDeOrigen(gastoId)`** · _método_
    Borra un gasto que genero el sistema (para rehacerlo, por ejemplo la nomina con el rojo). Sus meses deben estar abiertos.

  - **`gastos.borrarDeCuenta(cuentaViajeId)`** · _método_
    Borra el gasto de una cuenta de viaje (sus meses deben estar abiertos).

  - **`gastos.cerrarMes(d, usuarioId)`** · _método_
    Cierra o abre un mes ("AAAA-MM"): con el mes cerrado sus gastos no cambian.
    Es solo contable: no depende del reparto a socios (lo ya repartido es una
    foto y no cambia aunque el mes se abra y entren gastos).

  - **`gastos.fijarCorte(d)`** · _método_
    Cambia la fecha desde la que se registran gastos.

  - **`gastos.creditos(filtro)`** · _método_
    Creditos de una empresa o de las dos, con su tabla y su saldo.

  - **`gastos.guardarCredito(d, usuarioId, id)`** · _método_
    Crea un credito o lo cambia y arma su tabla de amortizacion. Con cuotas
    ya pagadas solo se cambian el nombre, la entidad, la nota, el reparto y
    que se prorratea (la tabla no se rehace).

  - **`gastos.pagarHastaHoy(creditoId, usuarioId)`** · _método_
    Registra el pago de las cuotas sin pagar con fecha hasta hoy, cada una en
    su fecha y por el valor de la tabla (las de antes del inicio de los gastos
    solo quedan pagadas). Devuelve cuantas registro.

  - **`gastos.borrarCredito(id)`** · _método_
    Borra un credito sin cuotas pagadas.

  - **`gastos.pagarCuota(creditoId, numero, d, usuarioId)`** · _método_
    Registra el pago de una cuota ({ fechaPago, soporteUrl? }). Si la cuota es
    de la fecha de corte en adelante crea su gasto (capital e interes, o solo
    interes, segun el credito) con el reparto del credito; las anteriores solo
    quedan pagadas, para que el saldo cuadre.

  - **`gastos.quitarPagoCuota(creditoId, numero)`** · _método_
    Quita el pago de una cuota y borra su gasto (si el mes esta abierto).

  - **`gastos.descontar(creditoId, d, usuarioId)`** · _método_
    Saca un vehiculo o socio del reparto de cuotas ya pagadas ({ numeros,
    tipo, destinoId, deudorTipo?, deudorId?, nota? }): su parte la cubren los
    demas carros de la cuota (se rehace el reparto de su gasto, en meses
    abiertos) y queda como deuda con la empresa, del mismo vehiculo o socio o
    de quien se diga (el socio dueno del carro). Las cuotas de antes del
    inicio de los gastos no tienen gasto: solo queda la deuda.

  - **`gastos.quitarDescuento(id)`** · _método_
    Quita un descuento: el vehiculo o socio vuelve a pagar su parte de la cuota y baja su deuda.

  - **`gastos.deudas()`** · _método_
    Deudas con la empresa por vehiculo o socio: las cuotas que no pago, los abonos y el saldo.

  - **`gastos.abonarDeuda(d, usuarioId)`** · _método_
    Registra un abono a la deuda de un vehiculo o socio ({ deudorTipo,
    deudorId, empresa, fecha, monto, nota? }): entra como ingreso de la
    empresa en el libro, en la fecha del abono.

  - **`gastos.quitarAbono(id)`** · _método_
    Quita un abono y su ingreso del libro (si el mes esta abierto).

- **`exigirDeudor(tipo, id)`** · _función_
  El vehiculo (de la flota propia) o el socio existe.

- **`nombresDeudores()`** · _función_
  Placa (con su dueno) de cada vehiculo y nombre de cada socio, por "TIPO|id".

- **`rehacerCuota(con, credito, q, sacar)`** · _función_
  Rehace el reparto de una cuota pagada sacando a esos vehiculos o socios:
  parte del reparto con que se pago (destinosOriginales; la primera vez, el
  del gasto o el del credito) y su parte la cubren los demas carros. Sin nadie
  que sacar vuelve al reparto original. Devuelve lo que le tocaba a cada uno
  de los que se sacan (centavos, por "TIPO|id").

### `src/gps.ts`

> GPS de la flota con Satrack (fase 1: ver donde esta cada carro).
>
> - Cada SATRACK_MINUTOS (5 por defecto) se pide a Satrack la ultima ubicacion
>   de toda la flota en una sola consulta y se guarda en gps_ultima.
> - Cada evento nuevo (una fecha de generacion que no se tenia) va tambien a
>   gps_posiciones, el historial propio (Satrack solo guarda 5 dias). Se
>   borra lo de mas de GPS_DIAS_HISTORIAL dias.
> - "Actualizar ahora": consulta una sola placa, maximo una vez cada 30
>   segundos por placa; si varios la piden a la vez, va una sola consulta.
> - El recorrido (trayecto) de los ultimos dias se pide a Satrack con byDate
>   (todos los eventos, mas o menos cada 2 minutos) solo cuando alguien lo
>   abre, guardado HISTORIAL_CACHE_MS en memoria. Si Satrack no tiene
>   historial de esa placa (no todas lo tienen activo) o el rango es de hace
>   mas de DIAS_SATRACK dias, sale de gps_posiciones (cada 5 minutos).
> - gps_consultas cuenta las consultas del dia (automaticas, manuales e historial).
>
> Las credenciales van solo en el .env del servidor (SATRACK_CLIENT_ID,
> SATRACK_CLIENT_SECRET, SATRACK_GRANT_TYPE). Sin ellas, o con
> SATRACK_SIMULAR=true, se simulan posiciones (para el equipo local). Ojo: si
> el token falla, Satrack devuelve el secreto en el cuerpo del error; por eso
> nunca se registra ni se muestra ese cuerpo, solo el codigo HTTP.
>
> Los terceros solo se muestran mientras tienen un viaje en curso con la
> empresa (ver VENTANA_VIAJE_HORAS).

- **`leerConfig()`** · _función_
  Credenciales y opciones de Satrack del .env (se leen en cada uso: no se guardan en el modulo).

- **`fechaSql(ms)`** · _función_
  Fecha UTC en el formato de MySQL.

- **`fechaDeBase(f)`** · _función_
  Una fecha de la base (el pool la entrega como Date en UTC) en "AAAA-MM-DD HH:MM:SS" UTC.

- **`hoyColombia()`** · _función_
  "AAAA-MM-DD" de hoy en Colombia (el dia de los contadores).

- **`num(v)`** · _función_
  Numero o null (vacio o no numerico).

- **`texto(v, max)`** · _función_
  Texto recortado a max caracteres, o null si viene vacio.

- **`leerUnidad(u)`** · _función_
  Traduce una unidad de la respuesta de Satrack. Descarta las que no traen
  placa, coordenadas validas o fecha. La placa queda sin guion; la unidad de
  video de un carro ("SZX826_VIDEO") conserva el sufijo y no casa con ningun
  vehiculo.

- **`estadoGps(l, ahora)`** · _función_
  Color del carro: sin reportar (mas de HORAS_SIN_REPORTE horas o la unidad
  dice que no reporta), en movimiento, detenido con el motor encendido o
  apagado.

- **`rumboDe(sentido)`** · _función_
  Rumbo en grados (0 = norte, sentido del reloj) del "sentido" de Satrack ("Sur-Occidente"); null si no se reconoce.

- **`metrosEntre(a, b)`** · _función_
  Metros entre dos puntos (haversine).

- **`sitioCercano(pos, sitios, viaje)`** · _función_
  El sitio nuestro mas cercano a menos de METROS_CERCA. Si el carro tiene
  viaje en curso y esta en su remitente o su destinatario, gana ese (y se
  marca cargue o descargue).

- **`estaQuieto(p)`** · _función_
  Si la lectura es de un carro quieto.

- **`paradasDe(puntos, minimoMin, sitios, viaje)`** · _función_
  Las paradas de un trayecto (puntos en orden de fecha): lecturas quietas
  seguidas a menos de RADIO_PARADA_M de la primera, de al menos minimoMin
  minutos. La que no tiene lectura en movimiento despues sigue en curso.

- **`hayHueco(a, b)`** · _función_
  Si entre dos lecturas seguidas hay un hueco sin reportes.

- **`tipoDe(p)`** · _función_
  Tipo de tramo de una lectura: andando, quieto con el motor prendido (o sin dato) o apagado.

- **`kmEntre(a, b)`** · _función_
  Km del odometro entre dos lecturas; null si falta o es un salto raro.

- **`tramosDe(puntos, sitios, viaje)`** · _función_
  Los tramos del recorrido (puntos en orden de fecha).

- **`resumenDe(puntos, tramos)`** · _función_
  Los totales del recorrido a partir de sus tramos.

- **`consultaUltima(placas)`** · _función_
  Consulta GraphQL de la ultima ubicacion (placas vacio = toda la flota).

- **`ErrorSatrack`** · _clase_
  Error de Satrack sin el cuerpo de la respuesta (puede traer el secreto).

- **`pedirToken()`** · _función_
  Token de Satrack: el guardado mientras no venza, o uno nuevo.

- **`consultarSatrack(placas, reintento)`** · _función_
  Ultima ubicacion de esas placas (vacio = toda la flota); con un 401 pide token nuevo y reintenta una vez.

- **`fechaSatrack(d)`** · _función_
  Fecha para byDate: hora de Colombia (UTC-5) en "AAAA/MM/DD HH:MM:SS".

- **`puntoDe(l)`** · _función_
  Una lectura de Satrack como punto del trayecto.

- **`historialSatrack(placa, desde, hasta)`** · _función_
  Todos los eventos de una placa entre dos fechas segun Satrack (byDate), en
  orden. null si no hay (placa sin historial activo, rango de hace mas de
  DIAS_SATRACK dias, simulacion o error: el trayecto usa entonces lo que
  guardo SOFI). El mismo pedido en el ultimo minuto no se repite.

- **`pedirHistorial(placa, desde, hasta, reintento)`** · _función_
  Pide a Satrack el historial (hasta 4 paginas); con un 401 pide token nuevo y reintenta una vez. Nunca registra el cuerpo de un error.

- **`simular(placas)`** · _función_
  Posiciones simuladas de los vehiculos registrados (se mueven un poco en cada lectura).

- **`guardar(lecturas)`** · _función_
  Guarda las lecturas: la ultima de cada placa y los eventos nuevos en el historial.

- **`contar(tipo, fallida)`** · _función_
  Suma una consulta (automatica o manual, y si fallo) al contador del dia en Colombia.

- **`leer(placas, tipo)`** · _función_
  Lee de Satrack (o simula), guarda y cuenta la consulta. Devuelve las lecturas.

- **`iso(f)`** · _función_
  Fecha de la base en ISO UTC ("...Z"), o vacio.

- **`viajesEnCurso(vehiculoIds)`** · _función_
  Viaje en curso de cada vehiculo: manifiesto confirmado entre
  VENTANA_VIAJE_HORAS antes de la cita de cargue y despues de la de
  descargue (el mas reciente si hay varios).

- **`sitios()`** · _función_
  Nuestros sitios con coordenadas: los remitentes y destinatarios de las
  plantillas (descarta coordenadas fuera de Colombia, como las de relleno).

- **`unidades(vehiculoId)`** · _función_
  Los carros con su ultima posicion: los propios siempre; los terceros solo
  con un viaje en curso. Las unidades que no casan con ningun vehiculo (como
  la de video) no salen.

- **`estadoConexion()`** · _función_
  Si se simula, la ultima lectura o error y las consultas de hoy.

- **`frecuencia(placa)`** · _función_
  Cada cuanto reporta el carro: la mediana de minutos entre sus eventos de las ultimas 24 horas.

- **`gps`** · _módulo_
  El GPS para las rutas (/api/gps) y el temporizador.

  - **`gps.flota()`** · _método_
    La flota en el mapa y el estado de la conexion.

  - **`gps.vehiculo(vehiculoId)`** · _método_
    Un vehiculo (null si no tiene GPS de Satrack o es un tercero sin viaje en curso).

  - **`gps.actualizar(vehiculoId)`** · _método_
    "Actualizar ahora" de un vehiculo: consulta solo su placa, maximo una vez
    cada ESPERA_MANUAL_MS; si ya hay una consulta reciente o en curso, se
    espera esa. Los errores de Satrack se devuelven como aviso (la ultima
    posicion guardada sigue sirviendo).

  - **`gps.trayecto(vehiculoId, desde, hasta, minimoMin)`** · _método_
    El trayecto de un vehiculo entre dos fechas (de Satrack si tiene el
    historial, si no de lo que guarda SOFI) con sus tramos (en movimiento,
    detenido, apagado), los totales y las paradas de al menos minimoMin
    minutos. null si el vehiculo no se puede ver (sin GPS, o tercero sin
    viaje en curso).

  - **`gps.leerFlota()`** · _método_
    Una lectura automatica de toda la flota (la llama el temporizador).

  - **`gps.limpiar()`** · _método_
    Borra el historial viejo y los contadores de mas de un ano.

- **`iniciarLecturaGps()`** · _función_
  Arranca la lectura automatica: la primera al minuto de arrancar y luego
  cada SATRACK_MINUTOS; la limpieza del historial, una vez al dia. Un error
  (sin internet, Satrack caido) solo se anota: la siguiente vuelta reintenta.

### `src/importaciones.ts`

> Carga inicial desde los Excel de la empresa (una sola vez, con revision):
>
> - Cartera ("Cartera Total"): las facturas de antes de septiembre de 2026
>   quedan como saldos sin viaje (cartera_saldos) con su valor por placa; las
>   de septiembre en adelante se ligan a sus viajes del cuadro pagos (numero,
>   fecha y vencimiento de factura en cada viaje) para seguir el flujo normal.
> - Anticipos (hoja de las EDS): cada fila es un anticipo de un viaje; se
>   crea el tanqueo y su tramo en el viaje elegido.
>
> El navegador lee el Excel y manda las filas. Primero se pide la propuesta
> (proponerCartera / proponerAnticipos: que viaje parece ser cada linea y que
> tan seguro es) y la persona corrige en pantalla las dudosas; luego se
> confirma (importarCartera / importarAnticipos). Reimportar no duplica.

- **`limpio(s)`** · _función_
  Mayusculas, sin tildes ni puntuacion.

- **`mismoCliente(corto, empresa)`** · _función_
  true si el nombre corto del Excel corresponde a la empresa del cuadro: el
  nombre completo contenido (sin espacios: "VILLA PAPEL" = "VILLAPAPEL") o
  alguna palabra significativa (4+ letras) en comun.

- **`candidato(v, cliente)`** · _función_
  Viaje del cuadro como candidato de una linea, marcando si es del mismo cliente.

- **`anticipoDe(f)`** · _función_
  Anticipo del cliente implicito: lo que suman las placas menos lo que se debe.

- **`proponerCartera(facturas, viajes)`** · _función_
  Propone como cargar cada factura:
  - Antes del corte (septiembre): saldo sin viaje.
  - Desde el corte: ligada a viajes. Para cada placa se buscan sus viajes del
    cuadro de los 75 dias anteriores a la factura que no esten anulados, ni
    pagados, ni facturados con otro numero. Primero los que ya tienen este
    numero (reimportacion); si no, el mas reciente del mismo cliente que no se
    haya propuesto ya para otra factura. Si una placa no tiene ningun viaje,
    la factura se propone como saldo (sus viajes no estan en el sistema).

- **`fechaONull(v)`** · _función_
  Fecha "AAAA-MM-DD" o null.

- **`importarCartera(facturas)`** · _función_
  Carga las facturas confirmadas en una transaccion:
  - SALDO: crea o reemplaza el saldo (numero + cliente) con sus placas.
  - VIAJES: pone numero, fecha y vencimiento de factura en cada viaje (y lo
    marca facturado). Si el viaje no tenia flete, queda el valor del Excel
    como flete fijo (repartido si la placa tiene varios viajes).
  - El anticipo del cliente queda con la llave de la cartera (numero + cliente
    del saldo, o + empresa de los viajes).
  Valida que cada linea de una factura por viajes tenga viaje, que ningun
  viaje quede en dos facturas y que no este facturado con otro numero.

- **`dias(a, b)`** · _función_
  Dias entre dos fechas "AAAA-MM-DD" (b - a).

- **`llaveAnticipo(placa, fecha, efectivo, combustible)`** · _función_
  Llave para reconocer un anticipo ya cargado.

- **`proponerAnticipos(filas, viajes, existentes)`** · _función_
  Propone el viaje de cada anticipo entre los de la misma placa desde 3 dias
  antes hasta 20 despues del anticipo, en dos pasadas por fecha:
  1. Cada anticipo toma el viaje libre mas cercano de su mismo cliente.
  2. Los que quedaron sin viaje toman el mas cercano que siga libre (dos
     anticipos de la misma placa el mismo dia suelen ser ida y regreso: el
     segundo va al viaje siguiente); si no queda ninguno libre, el mas
     cercano aunque ya tenga otro anticipo.
  "Mas cercano": mejor el mismo dia o despues (el anticipo se da al cargar).
  Seguro si es del mismo cliente y a lo sumo 2 dias despues, o si es el unico
  viaje de la placa ese dia.

- **`anticiposExistentes()`** · _función_
  Cuantos anticipos ya cargados hay de cada llave (placa, fecha, efectivo, combustible).

- **`importarAnticipos(filas, usuarioId)`** · _función_
  Carga los anticipos confirmados en una transaccion: por cada uno, la bomba
  (se crea si no existe), el tanqueo con la factura de la bomba y el tramo de
  IDA en el viaje con efectivo, combustible, galones, descuento y fecha de
  pago a la bomba. Se saltan tantos de cada llave como ya haya en la base
  (reimportar no duplica; dos filas iguales del mismo Excel si se cargan).

- **`propuestaCartera(facturas)`** · _función_
  Propuesta de la cartera con los viajes actuales del cuadro.

- **`propuestaAnticipos(filas)`** · _función_
  Propuesta de los anticipos con los viajes actuales del cuadro.

### `src/importarPagos.ts`

> Carga del Excel de pagos de la empresa ("PAGOS LOPEZ 2026": una hoja por
> mes con fecha, placa, empresa, remision, manifiesto, peso, flete, anticipos,
> factura y fechas de pago) al cuadro pagos, con revision:
>
> - Los viajes que ya estan en el cuadro (por el numero de manifiesto o, si
>   no tiene, por la placa, la remision y la fecha) solo se completan: se
>   llena lo que el cuadro tiene vacio y lo distinto se muestra (no se toca).
> - Los de antes de CORTE_HISTORICO que no estan se crean como historial: se
>   ven en el cuadro, Rentabilidad y Liquidacion de viajes, pero no van a
>   Cartera (esa ya se cargo como saldos sin viaje), alertas, envio a
>   facturacion ni Cuentas conductores. Su anticipo de la bomba queda como
>   dato del viaje (sin tanqueo: no toca la deuda con la bomba).
> - Los de CORTE_HISTORICO en adelante que no estan se proponen sin cargar
>   (OMITIR): pueden estar en el cuadro con otro dato; la persona decide si
>   los crea como viajes normales.
>
> El navegador lee el Excel y manda las filas (ver cargaExcel.ts); primero se
> pide la propuesta y luego se confirma. Reimportar no duplica: cada viaje
> creado guarda la llave de su fila (claveImportacion).

- **`limpio(s)`** · _función_
  Mayusculas, sin tildes ni signos.

- **`numeroManifiesto(m)`** · _función_
  Numero de manifiesto comparable: el primero que traiga ("00005171  00005171A" -> 5171).

- **`dias(a, b)`** · _función_
  Dias entre dos fechas "AAAA-MM-DD" (sin signo).

- **`vacio(v)`** · _función_
  Vacio: null, texto en blanco o cero.

- **`iguales(a, b)`** · _función_
  Iguales para la comparacion: numeros a 1 peso, textos sin signos ni ceros a la izquierda.

- **`mismoValor(campo, a, b)`** · _función_
  El mismo valor: el manifiesto por su numero ("00006549A" = "00006549"); lo demas, con iguales.

- **`clavePago(p)`** · _función_
  Llave de una fila del Excel (asi reimportar no duplica lo que se creo).

- **`proponerPagos(filas, viajes, claves)`** · _función_
  Propone que hacer con cada fila (sin base de datos: se prueba en
  importarPagos.test.ts). `claves`: las llaves de los viajes ya creados por
  una carga anterior.

- **`propuestaPagos(filas)`** · _función_
  La propuesta con los viajes del cuadro y las llaves de lo ya cargado.

- **`texto(v, max)`** · _función_
  Texto recortado o null.

- **`fecha(v)`** · _función_
  Fecha "AAAA-MM-DD" o null.

- **`numero(v)`** · _función_
  Numero (>= 0) o null.

- **`manifiestoCuadro(m)`** · _función_
  Manifiesto como lo guarda el cuadro (8 digitos) si es un solo numero; si no, como viene.

- **`importarPagos(filas, usuarioId)`** · _función_
  Carga las filas confirmadas ({ filas: [{ ...propuesta, accion }] }): crea
  los viajes (CREAR_HISTORICO / CREAR) y completa lo vacio de los que estan
  (COMPLETAR: solo los campos vacios, se revisa otra vez al escribir). En una
  transaccion. Solo el rol total.

### `src/index.ts`

> Punto de entrada del backend: crea el esquema, arma el servidor Express con
> sus rutas (/api/auth, /api/catalogo, /api/despacho, /api/usuarios,
> /api/cuadro), sirve el frontend compilado si existe y escucha en PORT.

- **`main()`** · _función_
  Arranque del servidor:
  1. initSchema(): crea o actualiza las tablas.
  2. Express con CORS (la sesion viaja en cookie) y JSON.
  3. Rutas: /api/auth abierta; catalogo, despacho, usuarios y cuadro exigen
     sesion (exigirSesion).
  4. Si existe el frontend compilado, lo sirve, con caida a index.html para
     las rutas de React.
  5. Manejador de errores comun y escucha en el puerto configurado.

### `src/inicioResumen.ts`

> Resumen del Inicio (GET /api/inicio/resumen): lo que necesitan las tarjetas
> de "Sofi te cuenta" y de dinero, armado en el servidor con los mismos
> calculos de cada modulo (alertas de documentos, seguimiento de papeles y
> facturacion, cartera, rentabilidad y reparto). Solo se calcula lo que pide
> el Inicio (las tarjetas que el usuario tiene) y lo que su rol puede ver.
>
> "Sofi te cuenta" ordena lo pendiente en cuatro prioridades:
> 1. Documentos por vencer: de la flota (SOAT y tecnomecanica), de los
>    conductores (licencia) y de las dos empresas (poliza de carga y los
>    documentos de Configuracion > Documentos de las empresas). De la flota y
>    los conductores, solo los propios y los que viajaron hace poco (vigilados).
> 2. Papeles: los que se deben (el viaje descargo y los papeles no han
>    llegado) y el seguimiento de los que ya entrego el conductor.
> 3. Facturacion: listos para facturar, enviados sin factura y facturados sin
>    numero o sin fecha.
> 4. Incidencias del sistema: errores del RNDC que quedaron de dias
>    anteriores, manifiestos de contingencia, cumplidos con el plazo vencido,
>    la sincronizacion con el RNDC y lo que SOFI dejo para revisar.

- **`vigilados()`** · _función_
  Los vehiculos y conductores cuyos documentos importan: la flota propia y
  los empleados (sin retiro), y los de afuera que viajaron en los ultimos
  DIAS_RECIENTE dias. Un tercero que no volvio no es una alarma.

- **`alertasVigiladas(alertas, v)`** · _función_
  Solo las alertas de los vehiculos y conductores vigilados (la de la empresa siempre). Exportado para las pruebas.

- **`grupo(titulo, items, ruta)`** · _función_
  Arma un grupo: urgentes primero, cortado en MAX_ITEMS_GRUPO.

- **`cuandoVence(dias)`** · _función_
  "vence en 3 dia(s)", "vence hoy" o "vencio hace 2 dia(s)".

- **`rutaDocumento(a)`** · _función_
  Pantalla donde se corrige la fecha de un documento.

- **`prioridadDocumentos(alertas, empresa, hoy)`** · _función_
  Prioridad 1: documentos vencidos o por vencer. Los de la flota y los
  conductores salen de las alertas de documentos (30 dias); los de las
  empresas, de su fecha (DIAS_AVISO_EMPRESA). Urgente si faltan
  DIAS_DOCUMENTO_URGENTE dias o menos.

- **`tituloViaje(f)`** · _función_
  "SKN250 · CLIENTE · manifiesto 123".

- **`sinFactura(f)`** · _función_
  Viaje sin factura y no anulado (lo mismo que mira el seguimiento de papeles).

- **`prioridadPapeles(filas, hoy, desde)`** · _función_
  Prioridad 2: papeles. "Se deben": el viaje descargo y los papeles no han
  llegado (alerta de papeles del seguimiento). "Entregados": el conductor ya
  los dejo en el parqueadero o donde Don Alexander y falta pasarlos a listos
  para facturar (urgente desde DIAS_PAPELES_DEMORADOS dias del descargue).

- **`prioridadFacturacion(filas, hoy, desde)`** · _función_
  Prioridad 3: facturacion (la alerta de facturacion del seguimiento de cada viaje).

- **`prioridadProveedores(facturas)`** · _función_
  Prioridad 5, pagos a proveedores: facturas con saldo vencidas (urgentes) y
  las que vencen en los proximos dias. Solo para quien ve Gastos.

- **`diaCorto(d)`** · _función_
  "2026-11-25" -> "25/11".

- **`prioridadIncidencias(e)`** · _función_
  Prioridad 4: incidencias del sistema que quedaron pendientes. Los errores
  del RNDC son de dias anteriores (los de hoy se ven al despachar).

- **`leerIncidencias(filas, hoy)`** · _función_
  Lee lo que alimenta las incidencias (prioridad 4).

- **`mesAnterior(mes)`** · _función_
  "2026-11" -> "2026-10".

- **`cifrasDelMes(filas, hoy, ve, desde)`** · _función_
  Cifras del mes de los viajes que el rol ve (exportado para las pruebas).

- **`diasDeCobro(facturas, hoy, dias)`** · _función_
  Agrupa la cartera por dia de vencimiento (exportado para las pruebas).

- **`resumirRentabilidad(u, conEmpresa)`** · _función_
  Resume la rentabilidad del mes (exportado para las pruebas).

- **`partesDelRol(rol)`** · _función_
  Las partes que el rol puede ver.

- **`resumenInicio(rol, pedidas)`** · _función_
  Arma el resumen con las partes pedidas que el rol puede ver (las demas no
  se calculan ni se devuelven).

### `src/inicioUsuario.ts`

> Inicio personalizado de cada usuario: que tarjetas tiene en su pagina de
> inicio y donde (columna, fila, ancho y alto en la rejilla de 12 columnas).
> Es una preferencia: no va a la bitacora.

- **`entero(v, min, max)`** · _función_
  v si es un entero entre min y max; si no, null.

- **`limpiarDisposicion(entrada)`** · _función_
  Valida la disposicion que manda el navegador: una lista de tarjetas con id
  corto (letras minusculas, numeros, guion y dos puntos) y un lugar dentro de
  la rejilla. Sin ids repetidos ni mas de MAXIMO_TARJETAS. Devuelve null si
  algo no cuadra (no guarda a medias).

- **`inicioUsuario`** · _módulo_
  Lectura y guardado del inicio de cada usuario (tabla inicio_usuario).

  - **`inicioUsuario.leer(usuarioId)`** · _método_
    El inicio guardado del usuario, o null si usa el de su rol.

  - **`inicioUsuario.guardar(usuarioId, tarjetas)`** · _método_
    Guarda (o reemplaza) el inicio del usuario.

  - **`inicioUsuario.borrar(usuarioId)`** · _método_
    Vuelve al inicio de su rol (borra el guardado).

### `src/inventario.ts`

> Inventario de repuestos y llantas de la flota propia (mantenimiento, fase 2).
>
> Como lo pidio la gerencia (23/12/2026), lo mas sencillo posible:
> - Una COMPRA es un lote: quien compro (un socio o la empresa), fecha,
>   proveedor, que es, cuantas y el costo por unidad. No se lleva donde esta
>   guardado (casas de los socios, vehiculos): solo que existe.
> - Las LLANTAS se numeran una por una al registrar la compra (LL-0001...),
>   con su marca y medida. Se montan en una posicion de un vehiculo (la misma
>   de la vista desde abajo: "llanta-16"), se mueven (rotacion), se
>   desmontan o se dan de baja. Con el odometro del GPS se saben los km que
>   ha rodado cada una.
> - Los demas REPUESTOS se llevan por cantidad: cada salida a un vehiculo
>   descuenta del lote.
> Lo que un socio le debe a otro por repuestos se arma en una fase siguiente
> con estos datos (quien compro y en que vehiculo quedo).
> - Los ARREGLOS (30/12/2026; el cambio de aceite va a la pieza "aceite", el carter) son los trabajos que no sacan repuestos del
>   inventario: cambio de aceite, engrase, alineacion, arreglos en el taller.
>   Llevan la pieza (si la hay), el km, el costo y quien lo pago. No entran
>   en las cuentas entre socios.

- **`numeroLlanta(n)`** · _función_
  Numero visible de una llanta: 7 -> "LL-0007".

- **`kmEntre(desde, hasta)`** · _función_
  Km rodados entre dos lecturas del odometro (null si falta una o la resta no tiene sentido).

- **`texto(v, max)`** · _función_
  Texto recortado o null si viene vacio.

- **`fechaValida(v)`** · _función_
  Fecha "AAAA-MM-DD" valida (por defecto hoy en Colombia).

- **`kmValido(v)`** · _función_
  Km del odometro (vacio = null).

- **`validarArreglo(d)`** · _función_
  Valida un arreglo. Sin descripcion toma el nombre del tipo (salvo
  "Arreglo" y "Otro", que la piden); sin pieza, la del tipo (el cambio de
  aceite va al motor). Exportado para las pruebas.

- **`validarCompra(d)`** · _función_
  Valida una compra. Exportado para las pruebas.

- **`posicionValida(v)`** · _función_
  Posicion de llanta valida ("llanta-1" a "llanta-60").

- **`odometros()`** · _función_
  Odometro actual de los vehiculos (por id).

- **`odometroDe(c, vehiculoId)`** · _función_
  Odometro del GPS de un vehiculo (null si no tiene GPS).

- **`kmDe(c, vehiculoId, escrito)`** · _función_
  Km para un movimiento: el escrito o, si no hay, el odometro del GPS. El
  escrito no puede pasar del odometro actual (un error de digitacion daria
  km rodados imposibles); menos si, porque el movimiento puede ser de antes.

- **`aLlanta(r, odo)`** · _función_
  Pasa una fila de llantas a Llanta.

- **`llantaParaCambiar(c, id)`** · _función_
  Lee una llanta con candado dentro de una transaccion.

- **`enTransaccion(fn)`** · _función_
  Ejecuta fn en una transaccion.

- **`desmontarEn(c, l, fecha, km, destino, nota, usuarioId)`** · _función_
  Desmonta una llanta montada: guarda el movimiento y suma sus km.

- **`inventario`** · _módulo_
  Lectura y escritura del inventario.

  - **`inventario.vehiculos()`** · _método_
    Vehiculos de la flota propia con su odometro.

  - **`inventario.socios()`** · _método_
    Socios activos (quien puede comprar).

  - **`inventario.compras()`** · _método_
    Compras vigentes, las mas recientes primero, con lo que queda disponible.

  - **`inventario.llantas(vehiculoId)`** · _método_
    Todas las llantas (o las de un vehiculo montadas).

  - **`inventario.salidas(vehiculoId)`** · _método_
    Salidas de repuestos (de un vehiculo, o las ultimas 300).

  - **`inventario.registrarCompra(d, usuarioId)`** · _método_
    Registra una compra. Si son llantas, crea cada una con su numero. Devuelve el id.

  - **`inventario.editarCompra(id, d)`** · _método_
    Corrige una compra: fecha, que es, referencia, costo, quien compro,
    proveedor, nota y cantidad. El tipo no cambia. Si son llantas, la marca y
    la medida se corrigen tambien en cada llanta; subir la cantidad agrega
    llantas nuevas y bajarla quita las ultimas que nunca se han montado. En
    repuestos la cantidad no puede quedar por debajo de lo ya usado. Las
    cuentas entre socios se recalculan solas con el costo y el comprador nuevos.

  - **`inventario.anularCompra(id)`** · _método_
    Anula una compra que aun no se ha usado (ninguna llanta montada ni repuesto sacado).

  - **`inventario.montar(id, d, usuarioId)`** · _método_
    Monta una llanta en una posicion de un vehiculo. Si la llanta ya estaba
    montada en otra posicion (rotacion), primero la desmonta. Si la posicion
    esta ocupada, la llanta que estaba se desmonta y queda `reemplazada`
    (DISPONIBLE o BAJA); sin eso, error.

  - **`inventario.desmontar(id, d, usuarioId)`** · _método_
    Desmonta una llanta: queda DISPONIBLE o de BAJA.

  - **`inventario.darDeBaja(id, d, usuarioId)`** · _método_
    Da de baja una llanta disponible (desgaste, pinchazo sin arreglo...).

  - **`inventario.movimientos(id)`** · _método_
    Historial de movimientos de una llanta (lo mas reciente primero).

  - **`inventario.usarRepuesto(d, usuarioId)`** · _método_
    Saca repuestos de un lote para un vehiculo.

  - **`inventario.arreglos(vehiculoId)`** · _método_
    Arreglos vigentes (de un vehiculo, o los ultimos 300), los mas recientes primero.

  - **`inventario.registrarArreglo(d, usuarioId)`** · _método_
    Registra un arreglo en un vehiculo de la flota propia (sin km, el del GPS).

  - **`inventario.anularArreglo(id)`** · _método_
    Anula un arreglo mal registrado.

  - **`inventario.anularSalida(id)`** · _método_
    Anula una salida de repuesto (vuelve al lote).

- **`cuentasRepuestos`** · _módulo_
  Cuentas entre socios por repuestos: saldos, pagos y lo usado sin dueno.

  - **`cuentasRepuestos.cargos()`** · _método_
    Los cargos (llantas en su primer montaje y repuestos usados) con los duenos del vehiculo en esa fecha.

  - **`cuentasRepuestos.pagos()`** · _método_
    Pagos vigentes, los mas recientes primero.

  - **`cuentasRepuestos.resumen()`** · _método_
    Saldos entre socios (con nombres), pagos y lo usado en vehiculos sin participacion registrada.

  - **`cuentasRepuestos.registrarPago(d, usuarioId)`** · _método_
    Registra un pago de un socio a otro (o a la empresa).

  - **`cuentasRepuestos.anularPago(id)`** · _método_
    Anula un pago.

### `src/liquidacionDuenos.ts`

> Liquidacion a los duenos (docs/Liq duenos ejemplo.xlsx, "CUENTAS MILLER A
> ..."): los viajes de un grupo de carros con su saldo, los conceptos que se le
> suman o descuentan (creditos, sueldos, peajes, gastos compartidos) y lo que
> se le paga. Si no se le paga todo, el saldo pendiente pasa a la siguiente.
>
> Se guarda una foto de los viajes y conceptos: el Excel de una liquidacion
> vieja no cambia aunque despues se corrija un viaje.
>
> Gastos de los carros (Celso, Miller, Luisa: se les paga cada semana): salen
> los gastos del libro que le tocaron a cada carro del grupo (gastos_reparto,
> por fecha de causacion: los mismos de la cascada de Utilidades) que aun no
> se le han descontado. Se elige cuales se descuentan en esta liquidacion; los
> demas quedan pendientes para la siguiente. Lo descontado queda en
> liquidaciones_duenos_gastos (al anular la liquidacion vuelven a pendientes).
> Se cuentan desde la fecha que se elige en la primera liquidacion del grupo.

- **`conceptoDeGasto(g, monto)`** · _función_
  Concepto de la liquidacion por un gasto descontado (mismo texto que arma la pantalla).

- **`placaClave(p)`** · _función_
  Placa sin guiones ni espacios, para comparar.

- **`llaveGasto(g)`** · _función_
  Llave de una causacion de un gasto en un carro.

- **`c2(v)`** · _función_
  A centavos.

- **`vehiculosDelGrupo(grupo)`** · _función_
  Los carros de un grupo (los que hoy son del grupo por su placa o su socio
  dueno; los de dos o mas socios son SOCIEDAD).

- **`fotoViaje(f)`** · _función_
  La foto de un viaje de la rentabilidad para la liquidacion.

- **`totalesLiquidacion(filas, conceptos, pagado)`** · _función_
  Totales (exportado para las pruebas). Sin valor pagado se le paga todo; si el
  total es negativo no se le paga nada y el dueno queda debiendo.

- **`leerConceptos(x)`** · _función_
  Lee los conceptos que llegan en la peticion.

- **`leerGastos(x)`** · _función_
  Lee los gastos elegidos que llegan en la peticion.

- **`aLiquidacion(r)`** · _función_
  Fila de la tabla a una liquidacion.

- **`liquidacionDuenos`** · _módulo_
  Repositorio de las liquidaciones a los duenos.

  - **`liquidacionDuenos.listar()`** · _método_
    Las liquidaciones registradas, las mas recientes primero.

  - **`liquidacionDuenos.gastosPendientes(grupo, desdePedido, hasta)`** · _método_
    Gastos de los carros del grupo sin descontar al dueno, causados desde
    `desde` hasta `hasta` (la fecha de la liquidacion). Si el grupo ya tiene
    liquidaciones con gastos, se cuentan desde la fecha de la primera (no se
    puede cambiar: los pendientes no se pierden). Devuelve tambien esa fecha.

  - **`liquidacionDuenos.registrar(d)`** · _método_
    Registra la liquidacion ({ grupo, nombre?, fecha, ids, conceptos, pagado? })
    y les pone a los viajes su fecha de pago al dueno, todo o nada. Un viaje
    puede traer ya la fecha programada para pagarle (Pago al dueno); lo que no
    se deja es liquidar uno que ya esta en otra liquidacion.

  - **`liquidacionDuenos.anular(id)`** · _método_
    Anula la ultima liquidacion de sus carros (no hay una posterior del grupo
    con alguno de sus carros: se liquida carro por carro) y devuelve sus viajes
    a la fecha de pago que tenian antes (solo los que siguen con esa fecha). Las anteriores no: de ellas
    sale el saldo pendiente que arrastra la siguiente.

### `src/nomina.ts`

> Empleados, parametros anuales y nomina con costo del empleador (fase 2 del
> modulo de gastos). El calculo de cada linea esta en calculoNomina.ts.
>
> - Empleado: empresa, conductor u oficina, riesgo ARL, salario (el minimo
>   del ano o uno fijo, mas un adicional), % salarial y % de viaticos del
>   producido, auxilio de transporte, ingreso y retiro. El conductor tiene su
>   vehiculo con fechas (empleados_vehiculos); el de oficina, a quien se
>   reparte su costo (vehiculos y/o socios, como un gasto).
> - Parametros por ano (parametros_nomina): minimo, auxilio y porcentajes.
>   La nomina usa los del ano en que termina.
> - Nomina: un periodo (desde/hasta, variable) con una linea por empleado
>   (dias, producido, vehiculo, ajuste con nota). El producido de cada
>   conductor es su PRODUCIDO CONDUCTOR (modulo Cuentas vehiculos: la matriz de
>   fletes conductor, no el flete de la empresa) de los viajes de los
>   vehiculos que manejaba en el mes del producido (por defecto el mes
>   calendario en que empieza la nomina); se puede escribir a mano y volver
>   al del sistema. Sobre el van el % salarial (genera prestaciones) y el de
>   viaticos (no). Cada linea muestra tambien el saldo de sus cuentas de
>   viaje, lo que se descuenta de sus prestamos ese mes (el mismo dato que en
>   Conductores) y el total a pagar.
>   Si manejo varios carros, su costo se reparte entre ellos: lo que sale del
>   producido segun lo que produjo en cada uno y el resto por los dias que
>   tuvo cada uno (porcentajes que se pueden corregir y quedan guardados).
>   Cada linea puede tener UPC adicional (va con la salud, la paga la empresa
>   y se carga al vehiculo que se elija) y conceptos que no van al gasto (por
>   ejemplo, de un empleado solo cesantias e intereses); se recuerdan para la
>   nomina siguiente. Mientras es borrador se
>   calcula con los datos actuales; al aprobarla el calculo queda guardado y
>   se crea un gasto por empleado (categoria NOMINA) por su costo total,
>   causado por dias entre los meses del periodo: el del conductor a su
>   vehiculo, el de oficina a sus destinos. Reabrirla borra esos gastos.

- **`fechaDe(v, campo)`** · _función_
  Fecha "AAAA-MM-DD" valida.

- **`c2(v)`** · _función_
  Centavos exactos.

- **`texto(v, max)`** · _función_
  Texto recortado, o null si queda vacio.

- **`numero(v, campo, defecto)`** · _función_
  Numero (>= 0) o el valor por defecto si viene vacio.

- **`json(v, defecto)`** · _función_
  JSON guardado a objeto (o el valor por defecto).

- **`fechaTexto(f)`** · _función_
  "2026-10-21" -> "21/10/2026".

- **`diaAntes(f)`** · _función_
  El dia anterior a una fecha.

- **`parametrosDe(f)`** · _función_
  Parametros de un ano desde la fila de la base.

- **`parametrosDelAnio(anio)`** · _función_
  Parametros del ano, o error si no estan.

- **`entradaDe(e, l)`** · _función_
  Lo que entra al calculo de una linea a partir del empleado.

- **`vehiculoEn(e, fecha)`** · _función_
  Vehiculo del empleado vigente en una fecha (o el ultimo que tuvo antes).

- **`destinosValidos(x)`** · _función_
  Destinos validados de un empleado de oficina (los mismos que un gasto).

- **`nomina`** · _módulo_
  Empleados, parametros y nominas.

  - **`nomina.parametros()`** · _método_
    Parametros de todos los anos (el mas reciente primero).

  - **`nomina.guardarParametros(d)`** · _método_
    Crea o cambia los parametros de un ano.

  - **`nomina.empleados(filtro)`** · _método_
    Empleados (de una empresa o de las dos), activos primero.

  - **`nomina.guardarEmpleado(d, id)`** · _método_
    Crea o cambia un empleado. Devuelve el id.

  - **`nomina.asignarVehiculo(empleadoId, d)`** · _método_
    El conductor pasa a otro vehiculo desde una fecha (cierra el anterior el dia antes).

  - **`nomina.quitarAsignacion(empleadoId, asignacionId)`** · _método_
    Quita una asignacion de vehiculo (si fue un error).

  - **`nomina.borrarEmpleado(id)`** · _método_
    Borra un empleado que no esta en ninguna nomina.

  - **`nomina.provisional(empleadoId, mes, producido, integro)`** · _método_
    Calculo provisional de la nomina de un empleado en un mes, sin crear la
    nomina: las mismas reglas de una linea (su sueldo, el % de su producido,
    auxilio, salud y pension) con el mes completo (30 dias) y sin ajustes. Lo
    usa la liquidacion de conductores mientras la nomina del mes no existe.

  - **`nomina.nominas(filtro)`** · _método_
    Nominas (las mas recientes primero). M&C solo ve las lineas de sus empleados.

  - **`nomina.crearNomina(d, usuarioId)`** · _método_
    Crea una nomina con una linea por cada empleado activo en el periodo. Devuelve el id.

  - **`nomina.exigirBorrador(nominaId)`** · _método_
    La nomina existe y es borrador.

  - **`nomina.empresaDeLinea(lineaId)`** · _método_
    Empresa del empleado de una linea (para el filtro de M&C).

  - **`nomina.exigirNoLiquidada(nominaId, lineaId)`** · _método_
    Si el conductor de la linea ya se liquido en Cuentas conductores, su linea no se cambia (queda como se liquido).

  - **`nomina.costoLiquidacion(empleadoId, mes, liquidacion, viajes, nominaDada)`** · _método_
    El costo de la nomina de un conductor al liquidarlo en Cuentas
    conductores, para cargarlo de una vez a sus vehiculos: el de su linea en
    la nomina del mes (con su reparto y su UPC adicional) o, si aun no hay
    nomina, el calculo provisional con el producido de la liquidacion,
    repartido segun lo que produjo en cada vehiculo y los dias que tuvo cada
    uno. `yaEnGastos`: la nomina del mes ya se aprobo con su gasto (no se
    carga otra vez).

  - **`nomina.actualizarLinea(nominaId, lineaId, d)`** · _método_
    Cambia dias, producido, vehiculo, sueldo del mes (null = el normal) o ajuste de una linea.

  - **`nomina.periodoProducido(nominaId, d)`** · _método_
    Cambia de donde sale el producido de la nomina ({ producidoDesde, producidoHasta }).

  - **`nomina.viajesDeLinea(nominaId, lineaId)`** · _método_
    Los viajes que suman el producido del sistema de una linea.

  - **`nomina.agregarLinea(nominaId, empleadoId)`** · _método_
    Agrega a la nomina un empleado que no esta.

  - **`nomina.agregarLineaSola(nominaId, empleadoId)`** · _método_
    Agrega la linea de un empleado (sin tocar los gastos provisionales).

  - **`nomina.quitarLinea(nominaId, lineaId)`** · _método_
    Quita una linea de la nomina.

  - **`nomina.borrarNomina(nominaId)`** · _método_
    Borra una nomina en borrador.

  - **`nomina.aprobar(nominaId, usuarioId)`** · _método_
    Aprueba (cierra) la nomina: guarda el calculo de cada linea (planillas y
    contabilidad) y crea un gasto por empleado (su costo total) causado por
    dias en los meses del periodo. Los conductores ya liquidados en Cuentas
    conductores no generan gasto otra vez: el suyo salio al liquidarlos.

  - **`nomina.reabrir(nominaId)`** · _método_
    Reabre una nomina aprobada: borra sus gastos (sus meses deben estar abiertos).

  - **`nomina.sincronizarBorradores(usuarioId)`** · _método_
    Los gastos provisionales de todas las nominas en borrador (al abrir Gastos).

  - **`nomina.sincronizarProvisionales(nominaId, usuarioId)`** · _método_
    Una nomina sin cerrar (borrador) tiene en Gastos un gasto provisional por
    empleado (origen NOMINA_PROV): su costo total con el reparto de la
    nomina, causado por dias en el periodo. Se rehace solo cuando cambia (valor,
    reparto o periodo); al aprobarla lo reemplaza el definitivo. Los conductores
    ya liquidados no llevan (su costo salio al liquidarlos). Si un empleado no
    tiene a quien cargarse o el mes esta cerrado, se queda sin provisional.

- **`extrasDe(e, calculo, x, prestamos)`** · _función_
  Cuentas de viaje, prestamos del mes y total a pagar de una linea.

- **`periodoProducido(n)`** · _función_
  Periodo del producido de una nomina (fila de la base); si no tiene, el mes en que empieza.

- **`viajesDelCuadro(desde, hasta)`** · _función_
  Viajes del cuadro (no anulados) de la flota propia del producido de una
  nomina (su periodo de `desde` a `hasta`; el mes es el de `hasta`), con su
  PRODUCIDO CONDUCTOR como flete (matriz de fletes conductor o el escrito a
  mano en su cuenta de viaje; null = sin valor, no suma) y el empleado al
  que se le cuenta: quien lo manejo o el asignado al vehiculo, igual que en
  Cuentas conductores (conductores.producidoEntre). Los viajes movidos de mes
  en la Liquidacion de conductores van con el mes al que se movieron
  (entraAlProducido): la nomina y la liquidacion cuentan los mismos viajes.

- **`empresasDeCarros()`** · _función_
  La empresa de cada carro de la flota propia.

- **`repartoAutomatico(calculo, sistema, e, desde, hasta, vehiculoId, empresas)`** · _función_
  A quien va el costo de un conductor: si manejo carros de la otra empresa,
  esos pagan solo lo que gano en ellos y lo demas (basico, aportes y
  prestaciones) los de su empresa por dias (pesosPorEmpresa). Si no, la parte
  del producido segun lo que produjo en cada carro y el resto segun los dias
  que tuvo cada uno (pesosConductor); sin datos, el vehiculo de la linea.

- **`causacionConductores(mes)`** · _función_
  Fechas en que se causa el costo de los conductores de un mes (su nomina y
  su liquidacion): completo dentro del periodo de reparto de ese mes y de su
  mes calendario (del 1 o del inicio del periodo hasta el cierre), no por los
  dias del periodo de la nomina. Asi Rentabilidad, Reparto, la liquidacion y
  la nomina hablan del mismo mes.

- **`mesDeNomina(n)`** · _función_
  El mes de la nomina para Cuentas conductores: el del fin de su periodo de producido.

- **`liquidacionesDe(meses)`** · _función_
  Las liquidaciones de conductores de unos meses, por "mes|empleadoId".

- **`viajesLiquidados(empleadoId, mes)`** · _función_
  Los viajes con que se liquido a un conductor en un mes (los guardados al liquidar o, en las viejas, los de su liquidacion de hoy).

- **`ultimasLineas(empleados)`** · _función_
  Lo de la ultima linea de nomina de cada empleado (exclusiones y UPC adicional), para la nomina siguiente.

### `src/nominaVehiculos.ts`

> La nomina cargada a cada vehiculo en el mes (paso 4 de la cascada de
> Utilidades), concepto por concepto, como en el cuadro del carro de antes
> (SWK-973): el sueldo, el % salarial y los viaticos, el rojo de los viajes
> (adelanto o reembolso del sueldo, que asume el conductor) y lo que paga la
> empresa por el (pension, salud, ARL, caja, prima, cesantias, intereses,
> vacaciones, UPC y ajuste).
>
> Cada gasto de nomina sale de una liquidacion de conductor (su foto guarda el
> calculo y el rojo) o de una linea de nomina aprobada (calculo y rojo en la
> linea). La parte que le toca al vehiculo en el mes se desglosa en la misma
> proporcion, y la suma es exactamente lo cargado.

- **`c2(v)`** · _función_
  Centavos exactos.

- **`desglosarNomina(monto, total, calculo, rojo)`** · _función_
  Desglosa la parte de un gasto de nomina que le toco al vehiculo en el mes
  (`monto`, de un gasto de `total`): los conceptos del calculo con que se
  cargo y el rojo de los viajes, en la proporcion de esa parte. Lo que no
  cuadre (conceptos que se excluyeron del gasto) queda en "otros" y el
  redondeo en el concepto mas grande, para que la suma sea exactamente `monto`.
  Sin calculo: una sola linea.

- **`leer(x)`** · _función_
  JSON guardado (texto u objeto) o null.

- **`nominaDeVehiculos(cascadas)`** · _función_
  La nomina desglosada de cada vehiculo (por id) a partir de las partidas del paso 4 de su cascada.

### `src/ordenesCarga.ts`

> Ordenes de carga (30/12/2026).
>
> Antes del manifiesto, la empresa asigna un vehiculo y un conductor a un
> lugar de cargue con su cita. La carga (la plantilla del despacho: cliente
> y destino) es opcional: en sitios que cargan para varios clientes (Corame,
> Cartones America, Aburra...) el destino se sabe solo cuando salen los
> papeles. En el despacho todo se puede cambiar (plantilla, peso, citas) y la
> orden se junta igual. La orden es un documento que dice que el vehiculo va
> enviado por la empresa y a donde va a cargar: se le manda al conductor por
> WhatsApp (junto con el enlace del preoperacional, que asi se hace ANTES de
> salir y no en carretera) y su enlace se le puede pasar al cliente para que
> verifique el vehiculo.
>
> Al expedir el manifiesto, la orden se junta con el viaje (la elegida en el
> despacho o la pendiente mas reciente del mismo vehiculo y conductor) y el
> preoperacional que el conductor lleno desde la orden en las 24 horas antes
> queda como el del viaje: el manifiesto sale sin bloqueo (solo si el viaje
> sale con el mismo vehiculo y conductor de la orden). Si ese manifiesto
> falla en el RNDC o se anula, la orden vuelve a contar como pendiente y se
> junta con el siguiente, con su preoperacional.

- **`codigoOrden(n)`** · _función_
  "OC-0007".

- **`citaValida(v)`** · _función_
  "2026-12-30T14:30" o "2026-12-30 14:30" -> "2026-12-30 14:30:00" (hora de Colombia, como se guardan las citas).

- **`validarOrden(d)`** · _función_
  Valida una orden nueva. Exportado para las pruebas.

- **`aOrden(f)`** · _función_
  Fila -> orden.

- **`ordenesCarga`** · _módulo_
  Lectura y escritura de las ordenes de carga.

  - **`ordenesCarga.listar()`** · _método_
    Las ultimas 300, las mas recientes primero.

  - **`ordenesCarga.porId(id)`** · _método_
    Una orden (null si no existe).

  - **`ordenesCarga.porToken(token)`** · _método_
    Una orden por el codigo de su enlace publico (null si no existe).

  - **`ordenesCarga.codigoPublico(id)`** · _método_
    El codigo del enlace publico de la orden (para volver a mandarlo).

  - **`ordenesCarga.crear(d, usuarioId)`** · _método_
    Crea una orden (vehiculo de cualquier flota). Devuelve su id.

  - **`ordenesCarga.editar(id, d)`** · _método_
    Corrige una orden pendiente (vehiculo, conductor, remolque, lugar, carga,
    cita, observaciones). El numero y el enlace publico no cambian. Si cambia
    el vehiculo o el conductor, el preoperacional que ya se hizo y el enlace
    que se mando eran de otro carro u otra persona: se sueltan (hay que
    mandarle la orden al nuevo). Devuelve si hay que volver a mandarla.

  - **`ordenesCarga.revisarReferencias(o)`** · _método_
    Revisa que existan el vehiculo, el conductor, la plantilla, el lugar y el remolque; devuelve el lugar de cargue (el de la plantilla si no se eligio).

  - **`ordenesCarga.anular(id)`** · _método_
    Anula una orden pendiente (su enlace del preoperacional deja de servir).

  - **`ordenesCarga.pendientes()`** · _método_
    Las pendientes (para elegirlas en el despacho).

  - **`ordenesCarga.juntarConViaje(d)`** · _método_
    Junta un viaje recien guardado con su orden de carga: la elegida en el
    despacho o, si no se eligio, la pendiente mas reciente del mismo vehiculo
    y conductor de los ultimos dias. Cuenta como pendiente tambien la orden
    cuyo manifiesto fallo en el RNDC o se anulo (asi se vuelve a despachar).
    La orden queda DESPACHADA con el viaje. Si el viaje sale con el mismo
    vehiculo y conductor de la orden, su enlace del preoperacional pasa al
    viaje (si el conductor no lo ha llenado, el mismo enlace sirve) y el
    preoperacional que ya lleno en las 24 horas antes queda como el del viaje.
    Devuelve la orden juntada (null si no habia).

- **`citaEnTexto(cita)`** · _función_
  "30/12/2026 a las 2:30 p. m."

- **`documentoOrdenHtml(o, e, logo)`** · _función_
  La orden de carga como documento: membrete, a quien va (el sitio de
  cargue), que vehiculo y conductor envia la empresa, la cita, la carga y el
  destino. `anulada` la marca como no valida.

- **`mensajeOrdenConductor(d)`** · _función_
  Mensaje de WhatsApp para el conductor: la orden y, si aplica, el enlace del preoperacional.

### `src/perfilVehiculos.ts`

> Perfil de los vehiculos de los socios y la flota propia (no los terceros):
> lo que hay que consultar de cada uno en un solo lugar. Datos del catalogo,
> documentos, conductor habitual, el ultimo preoperacional (con sus novedades,
> equipo, extintor y ultimo mantenimiento) y los ultimos viajes.
>
> Es solo lectura: el registro de mantenimientos llega con su modulo.

- **`sinGuion(p)`** · _función_
  Placa sin guion ni espacios.

- **`perfilVehiculos`** · _módulo_
  Repositorio de los perfiles.

  - **`perfilVehiculos.listar(placa)`** · _método_
    Los vehiculos activos que no son de terceros, con su perfil. Con placa,
    solo ese (y sus ultimos 10 viajes en vez de 3).

### `src/plataSacada.ts`

> "Plata que saco": todo lo que le salio a un socio (o a los duenos de un
> carro) en un rango de fechas, movimiento por movimiento, para responderle a
> un socio que pregunta cuanto ha sacado. Sale de:
>
> - Viajes pagados al dueno: el saldo de cada viaje de la flota propia, por su
>   fecha de pago al dueno (Liquidacion de viajes), como en el fondo del carro.
>   No en los carros en sociedad con MAURICIO: en esos cuentan las
>   liquidaciones a duenos registradas a mano (igual que el reparto).
> - Liquidaciones a duenos (carros en sociedad con MAURICIO): lo pagado en cada
>   liquidacion, repartido entre sus carros segun el saldo de sus viajes.
> - Pagos de su cuenta (Reparto a socios > Socios). Un pago negativo es lo
>   que el socio devolvio.
> - Prestamos y adelantos (Gastos > Deudas de socios, tipo PRESTAMO).
> - Gastos propios (los del libro de gastos que van al socio); los ingresos
>   restan.
>
> Por socio: lo de los carros va por su participacion en la fecha de cada
> movimiento (50 % de un viaje de un carro en sociedad). Por carro: solo lo
> del carro (viajes, liquidaciones y la parte del carro en los prestamos); los
> pagos de la cuenta y los gastos propios son del socio, no de un carro.

- **`r2(v)`** · _función_
  Redondea a centavos.

- **`ddmm(f)`** · _función_
  "AAAA-MM-DD" -> "DD/MM/AAAA".

- **`duenosEn(d, vehiculoId, fecha)`** · _función_
  Los duenos del carro en una fecha, con su porcentaje.

- **`enSociedadConMauricio(d, vehiculoId, fecha)`** · _función_
  El carro esta en sociedad con MAURICIO en esa fecha (cuentan las liquidaciones a mano, no los viajes pagados).

- **`armarPlataSacada(d, filtro, desde, hasta)`** · _función_
  Arma la plata que saco un socio (socioId) o la de los duenos de un carro
  (vehiculoId) entre desde y hasta (incluidos).

- **`fechaValida(v, que)`** · _función_
  Fecha "AAAA-MM-DD" valida o error.

- **`placaClave(p)`** · _función_
  Placa sin guion ni espacios, en mayusculas (SZX-826 -> SZX826).

- **`plataSacada(filtro, desdeTexto, hastaTexto)`** · _función_
  Lee todo de la base y arma la plata que saco un socio o los duenos de un carro.

### `src/preopConductor.ts`

> Preoperacional que llena el conductor desde el celular (pedido de la
> gerencia, 23/12/2026).
>
> Al expedir el manifiesto, la oficina le manda al conductor (flota propia y
> terceros) un enlace por WhatsApp. El conductor no inicia sesion ni escribe:
> ve su nombre y la placa, y revisa el vehiculo en tarjetas grandes con dos
> botones ("Esta bien" / "Hay un problema"). Lo demas del formulario
> (Resolucion 40595) lo llena SOFI con lo que ya sabe (ver
> preoperacional.sugerido): placa, conductor, ciudad, ARL, EPS, vencimientos,
> el kilometraje del GPS... y cada tarjeta llena las preguntas que le tocan.
>
> Hasta que el preoperacional del viaje exista, el manifiesto no se entrega
> (no se imprime ni se descarga): se transmite al RNDC normal. Si el conductor
> marca un problema, el manifiesto se entrega igual y la oficina recibe el
> aviso en "Sofi te cuenta" para revisarlo. La oficina tambien lo puede llenar
> (desde Preoperacional); la pagina del conductor no lo menciona.
>
> La pagina publica va por la misma salida de la firma de contratos
> (/f/p/:codigo, Tailscale Funnel). Las tarjetas y el armado de las respuestas
> no tienen base de datos: se prueban aparte (preopConductor.test.ts).

- **`leerEleccion(body)`** · _función_
  Lee lo que llega del formulario del conductor (lo que no se reconoce se ignora).

- **`respuestasDelConductor(sugeridas, e, extra)`** · _función_
  Respuestas completas del formulario a partir de las sugeridas (lo que SOFI
  sabe del viaje) y lo que eligio el conductor. Todo lo de opcion arranca en
  la respuesta buena y sin novedades (como un preoperacional nuevo en la
  oficina); encima va lo del conductor. Aprobo "No" si reporto algo.

- **`resumenProblemas(r)`** · _función_
  Lo que reporto el conductor, en palabras (para la oficina).

- **`mensajeConductor(d)`** · _función_
  Mensaje de WhatsApp para el conductor.

- **`enlacesPreop`** · _módulo_
  Lectura y escritura de los enlaces del conductor.

  - **`enlacesPreop.crear(viajeId, celular, usuarioId)`** · _método_
    Crea el enlace de un viaje (anula los anteriores). Devuelve el codigo para la URL.

  - **`enlacesPreop.crearParaOrden(ordenCargaId, celular, usuarioId)`** · _método_
    Crea el enlace de una orden de carga, antes del manifiesto (anula los
    anteriores de la orden). Al expedir, ordenesCarga.juntarConViaje lo pasa
    al viaje. Devuelve el codigo para la URL.

  - **`enlacesPreop.deOrden(ordenCargaId)`** · _método_
    El ultimo enlace de una orden de carga (null si nunca se mando).

  - **`enlacesPreop.porToken(token)`** · _método_
    El enlace por su codigo (null si no existe).

  - **`enlacesPreop.delViaje(viajeId)`** · _método_
    El ultimo enlace del viaje (null si nunca se mando).

- **`aEnlace(f)`** · _función_
  Fila -> enlace.

- **`aplicaPreop(v, desde)`** · _función_
  El viaje necesita preoperacional para entregar el manifiesto: despachado en SOFI, no anulado y desde la fecha de arranque.

- **`preopDelViaje(viajeId)`** · _función_
  El preoperacional guardado del viaje (null si no tiene).

- **`preopDeOrden(ordenCargaId)`** · _función_
  El preoperacional que lleno el conductor desde una orden de carga (null si no tiene).

- **`diaColombia(d)`** · _función_
  "AAAA-MM-DD" en Colombia de un momento.

- **`copiarPreop(origenId, viajeId)`** · _función_
  Copia un preoperacional a un viaje (mismo dia, mismo vehiculo y conductor): no es otra inspeccion, copiaDeId dice cual es la original.

- **`asegurarPreopDelDia(viajeId)`** · _función_
  Viajes del mismo dia (30/12/2026): la inspeccion es diaria, asi que si el
  viaje no tiene preoperacional y su vehiculo y conductor ya hicieron uno ese
  dia (en otro viaje o desde una orden de carga), se le copia. Devuelve true
  si el viaje quedo con preoperacional.

- **`repartirPreopDelDia(preopId)`** · _función_
  Al llenar un preoperacional: se copia a los demas viajes de ese dia del
  mismo vehiculo y conductor que aun no tienen (asi se desbloquean todos sus
  manifiestos con una sola revision).

- **`bloqueoManifiesto(v)`** · _función_
  Mensaje si el manifiesto del viaje no se puede entregar todavia (null si si).

- **`novedadesSinRevisar()`** · _función_
  Preoperacionales con problema que reportaron los conductores y la oficina no ha revisado (ultimos 30 dias).

- **`paginaConductor(titulo, cuerpo, script)`** · _función_
  Pagina completa del conductor (script solo con su nonce).

- **`cabezaConductor(d)`** · _función_
  Encabezado con el logo, el saludo y la placa.

- **`formularioConductor()`** · _función_
  Las tarjetas y el envio (un paso por pantalla; el script las va mostrando).

### `src/preoperacional.ts`

> Inspeccion preoperacional de vehiculos (Resolucion 40595, Plan Estrategico
> de Seguridad Vial): reemplaza el Google Forms "Inspeccion Preoperacional de
> Vehiculos" y la hoja de respuestas. Se llena con cada viaje despachado (la
> ventana sale al expedir el manifiesto) y queda el historico.
>
> Las respuestas se guardan como JSON por clave (las preguntas y su orden
> viven en el frontend, ver preguntasPreoperacional.ts); aparte van la fecha,
> la placa, el conductor, el viaje y si aprobo, para filtrar.
>
> Respuestas sugeridas (todo en "Si" / "Cumple", como los enlaces
> precargados): la ultima inspeccion de la placa con ese conductor; si no hay,
> la base importada de la Matriz Control Integral (un juego por placa y
> conductor, y EPS / ARL / pension por cedula); encima, lo del viaje (placa,
> conductor, origen) y los vencimientos de SOAT y tecnomecanica del catalogo.

- **`normal(s)`** · _función_
  Texto sin tildes ni signos, en mayuscula, para comparar nombres.

- **`placaComparable(p)`** · _función_
  Placa sin guion ni espacios ("JTY-219" -> "JTY219").

- **`mismoConductor(a, b)`** · _función_
  El mismo conductor aunque el nombre venga distinto ("MAURICIO LOPEZ CUENCA"
  y "CELSO MAURICIO LÓPEZ CUENCA"): todas las palabras del nombre corto estan
  en el largo (y al menos dos).

- **`sinLoDelDia(r)`** · _función_
  Respuestas sin las que son de cada inspeccion (fecha, kilometraje, novedades).

- **`leerRespuestas(x)`** · _función_
  Lee un JSON de respuestas (lo que no sea texto se ignora).

- **`mapear(r)`** · _función_
  Fila de la tabla -> inspeccion.

- **`preoperacional`** · _módulo_
  Repositorio de las inspecciones preoperacionales.

  - **`preoperacional.listar()`** · _método_
    Todas las inspecciones, las mas recientes primero.

  - **`preoperacional.pendientes(dias)`** · _método_
    Viajes con manifiesto de los ultimos dias (no anulados) que aun no tienen inspeccion.

  - **`preoperacional.sugerido(d)`** · _método_
    Respuestas sugeridas para un viaje ({ viajeId }) o una placa y conductor
    ({ placa, conductor }). Ver el comentario del archivo.

  - **`preoperacional.guardar(d, usuarioId, id)`** · _método_
    Guarda una inspeccion ({ viajeId?, respuestas }). Si el viaje ya tiene
    una, la reemplaza. Necesita placa, conductor y fecha de inspeccion.

  - **`preoperacional.marcarRevisado(id, usuarioId)`** · _método_
    La oficina ya reviso lo que reporto el conductor (quita el aviso de "Sofi te cuenta").

  - **`preoperacional.borrar(id)`** · _método_
    Borra una inspeccion.

  - **`preoperacional.importarBase(d)`** · _método_
    Reemplaza la base de respuestas importada de la Matriz Control Integral
    ({ vehiculos: [{ placa, conductor, respuestas }], conductores: [{ cedula,
    nombre, eps, arl, pension }] }). En una transaccion.

### `src/prorrateo.ts`

> Calculos del libro de gastos, sin base de datos (se prueban en
> prorrateo.test.ts). Todo en CENTAVOS enteros: asi las sumas dan exactas y
> no hay errores de punto flotante.
>
> - repartir: divide un monto por pesos y reparte los centavos sobrantes.
> - repartirGasto: aplica los destinos de un gasto: primero las partes fijas
>   y los porcentajes (a un socio o a una placa) y lo que queda entre los que
>   van "por partes" (los vehiculos marcados, una parte por carro).
> - causaciones: reparte un gasto en cuotas mensuales (un seguro anual en 12).
> - amortizar: tabla de un credito de cuota fija (capital, interes y saldo).

- **`aCentavos(v)`** · _función_
  Pesos (numero o texto "1234.50") a centavos enteros.

- **`aPesos(centavos)`** · _función_
  Centavos a pesos con dos decimales (para guardar en DECIMAL y mostrar).

- **`repartir(total, pesos)`** · _función_
  Reparte `total` (centavos) en proporcion a `pesos`. Lo que no da exacto se
  reparte de a un centavo a los de mayor residuo (y, si empatan, a los
  primeros), para que la suma sea siempre el total.

- **`ErrorReparto`** · _clase_
  Error de datos del gasto (se muestra al usuario).

- **`repartirGasto(total, destinos)`** · _función_
  Reparte un gasto (centavos) entre sus destinos: primero lo fijo y los
  porcentajes, y el resto por partes. Debe quedar repartido todo: si sobra y
  no hay destinos por partes, o lo fijo pasa del total, es un error. Un mismo
  destino puede aparecer dos veces (Celso: su parte fija y su carro): se suma.

- **`sumarMeses(fecha, meses)`** · _función_
  Suma `meses` a una fecha "AAAA-MM-DD"; si el dia no existe en ese mes (31 en febrero), el ultimo del mes.

- **`fechaDePeriodo(desde, i, periodicidad)`** · _función_
  Fecha del periodo `i` (0 = el primero) desde `desde`: mensual, el mismo dia
  de cada mes; quincenal, cada 15 dias dentro del mes (el 5 y el 20; el 1 y
  el 16), siguiendo el mismo dia en los meses siguientes.

- **`causaciones(total, desde, cuotas, periodicidad)`** · _función_
  Causaciones de un gasto: `cuotas` periodos seguidos (meses o quincenas)
  desde `desde`, en partes iguales (los centavos sobrantes van a las
  primeras). Una cuota = el gasto completo en esa fecha.

- **`causacionesPorDias(total, desde, hasta)`** · _función_
  Causaciones por dias: reparte `total` entre los meses calendario que cubre
  el periodo `desde`..`hasta` (los dos incluidos), en proporcion a los dias
  de cada mes. Es como se lleva una nomina del 21/10 al 20/11 a la
  rentabilidad: 11 dias a octubre y 20 a noviembre. Cada causacion lleva la
  fecha en que empieza su tramo.

- **`amortizar(monto, tasaMensual, plazo, primeraCuota, cuotaFija)`** · _función_
  Tabla de amortizacion de un credito de cuota fija (sistema frances).
  `tasaMensual` en fraccion (0.016725 = 1,6725 %). Si se da `cuotaFija` (la
  que cobra el banco) se usa esa; si no, se calcula. La ultima cuota se
  ajusta para que el saldo quede en cero.

- **`tasaImplicita(monto, plazo, cuota)`** · _función_
  Tasa mensual (en fraccion) que da una cuota fija: la que hace que `plazo`
  cuotas de `cuota` paguen `monto` (sistema frances). Se usa para separar
  capital e interes de un credito con la cuota que cobra el banco, sin tener
  que escribir la tasa (que cambia mes a mes). Si la cuota no alcanza a pagar
  el monto, error; si lo paga justo sin interes, 0.

- **`gmfDe(centavos, porMil)`** · _función_
  El 4 x 1000 (o lo que se ponga por mil) de un pago, en centavos redondeados al peso.

- **`sacarDestinos(total, destinos, sacar)`** · _función_
  Saca vehiculos o socios del reparto de una cuota (no la pagaron): su parte
  la cubren los demas carros de la cuota, en proporcion a lo que ya ponian
  (si no queda ningun carro, los socios que queden). Devuelve el reparto nuevo,
  en valores fijos por destino (la empresa conserva su parte), y lo que le
  tocaba a cada uno de los que se sacan (centavos), que queda como su deuda.

### `src/proteccion.ts`

> Meses congelados: los que ya se cerraron o se pagaron, y que una matriz no
> puede cambiar hacia atras (las reglas, sin base de datos, en proteccionMeses.ts).
>
> El cierre de Gastos y el reparto a socios son independientes:
> - El cierre (periodos_cierre) es contable y va por mes calendario: congela los
>   gastos, las matrices y los viajes de ese mes.
> - El reparto va por su periodo (del 27 al 26, ver periodoReparto) y carro por
>   carro (repartos_vehiculos): solo congela los viajes de ese carro. Lo
>   repartido es una foto: un gasto o una comision que cambie despues no la mueve.
> - Las matrices de Rentabilidad (comisiones y ReteICA por cliente) las congelan
>   los meses cerrados y los repartos completos (todos los carros:
>   repartos_utilidades), no el de un solo carro.
> - La matriz de fletes conductor se protege por viaje (viajesBloqueados): mes
>   cerrado, su carro ya repartido, nomina aprobada o su conductor ya liquidado.
>
> Un cambio de una matriz que rija desde una fecha no puede tocar viajes de un
> mes congelado: el valor nuevo debe empezar despues del ultimo de esos meses.

- **`mesesCerrados()`** · _función_
  Meses ("AAAA-MM") cerrados en Gastos (los repartos van aparte: ver repartidoEn).

- **`repartidoEn()`** · _función_
  Dice si un viaje (su fecha y su carro) cae en un reparto aprobado, por el periodo del reparto: el mes, o null.

- **`exigirVigenciaLibre(desde, que)`** · _función_
  Una matriz de Rentabilidad no puede regir desde una fecha que caiga en un
  mes cerrado o en un periodo con el reparto completo aprobado (ni antes de
  uno): cambiaria cuentas ya cerradas.

- **`viajesCongelados(donde, valores)`** · _función_
  Viajes que ya no pueden cambiar lo que valen (ver src/tarifasVigencias.ts):
  su mes esta cerrado en Gastos, el reparto de su vehiculo en ese periodo esta
  aprobado (solo o con el mes completo), o ya se le liquido al dueno. Asi un
  valor nuevo puede regir hacia atras (desde septiembre) y solo choca con los
  viajes que de verdad ya se cerraron, no con meses enteros. `donde` filtra
  cuadro_viajes (alias c).

- **`exigirSinCongelados(congelados, que)`** · _función_
  Error si hay viajes congelados: dice cuales (los primeros) y por que.

### `src/proteccionMeses.ts`

> Reglas de los meses congelados, sin base de datos (se prueban en
> proteccionMeses.test.ts). Ver proteccion.ts.

- **`primeroDelSiguiente(mes)`** · _función_
  "2026-10" -> "2026-11-01".

- **`primerDiaLibre(cerrados, desde, finesReparto)`** · _función_
  Si un valor que rige desde `desde` tocaria un mes cerrado o un periodo
  repartido (o va antes de uno), el primer dia desde el que si podria regir;
  null si no toca ninguno. El cierre de Gastos va por mes calendario; el
  reparto, por su periodo (`finesReparto`: el ultimo dia de cada uno).

- **`estaRepartido(r, mes, vehiculos)`** · _función_
  El reparto de ese mes ya esta aprobado para alguno de esos carros (o el mes completo). Los demas carros siguen libres.

- **`viajesBloqueados(viajes, c)`** · _función_
  Los viajes que un cambio de la matriz de fletes conductor no puede tocar,
  con el motivo: su mes esta cerrado en Gastos, el reparto de su carro en ese
  periodo esta aprobado (`repartido`), esta dentro del producido de una nomina aprobada, o su conductor ya se
  liquido en ese mes de Cuentas conductores. Es por viaje: una liquidacion
  pagada solo protege los viajes de ese conductor (antes congelaba el mes
  entero para todas las tarifas y no dejaba corregir valores mal puestos).

### `src/reglasGastos.ts`

> Reglas del libro de gastos sin base de datos (se prueban en
> reglasGastos.test.ts):
>
> - Gastos recurrentes (arriendo, honorarios, servicios): los periodos que ya
>   tocaron (mensual o quincenal) y el valor vigente en cada uno. Cuando el
>   valor cambia se registra desde una fecha: los periodos anteriores
>   conservan el valor de su momento (el historico no se pierde).
> - Gastos que pueden estar repetidos: la misma factura que llega por correo
>   y en fisico (en las cuentas de los carros). Se buscan por el numero de
>   factura, o por el mismo valor y fecha con una descripcion parecida.

- **`periodosRecurrente(desde, hasta, hoy, periodicidad)`** · _función_
  Fechas de los periodos de un recurrente desde `desde` hasta `hasta` (o hoy), los dos incluidos.

- **`valorEn(valores, fecha)`** · _función_
  El valor vigente en una fecha: el ultimo que empezo antes o ese dia (null si ninguno).

- **`textoComparable(t)`** · _función_
  Texto para comparar: sin tildes ni signos, en mayuscula y sin espacios de mas.

- **`facturaComparable(f)`** · _función_
  Numero de factura comparable: solo letras y numeros, sin ceros a la izquierda ("FE-00123" = "FE123").

- **`descripcionesParecidas(a, b)`** · _función_
  Las descripciones se parecen: una contiene a la otra, o comparten la mitad de sus palabras (de 3 letras o mas).

- **`posiblesDuplicados(nuevo, existentes)`** · _función_
  Gastos ya guardados que pueden ser el mismo que el nuevo: la misma factura
  (mismo numero en la misma empresa), o el mismo valor y la misma fecha con
  una descripcion parecida.

### `src/relacionesBomba.ts`

> Cruce con la bomba: la relacion quincenal de vales que manda la bomba
> (COESCO: "RELACION VALES DESPACHO - CONSUMO", una por factura, p. ej.
> AE5044797) contra los anticipos de combustible del TMS.
>
> Cada vale trae EDS, numero de vale, fecha, placa, galones y valor. La
> bomba da combustible y tambien efectivo: cada vale es de uno de los dos
> (tipo) y se compara con ese valor del tramo; un tramo puede quedar cruzado
> con un vale de combustible y otro de efectivo. El
> navegador lee el PDF o el Excel de la relacion (o se arma a mano eligiendo
> los tanqueos) y manda los vales; aqui se propone a que tramo corresponde
> cada uno (emparejarVales) y, al confirmar, se guarda la relacion:
> - el tramo queda cruzado con su vale: el combustible pasa a ser el valor
>   del vale (lo que cobra la bomba) y se guarda lo que se habia registrado
>   antes, para ver la diferencia; los galones son los del vale;
> - el tanqueo queda con el numero y la fecha de la factura de la bomba.
> Borrar la relacion devuelve los tramos como estaban.
>
> El efectivo: la relacion de COESCO (el PDF) solo trae los vales de
> combustible, pero la factura de la bomba cobra tambien el efectivo que
> entrego. Al proponer, el efectivo de esos tanqueos (y el de los tanqueos de
> solo efectivo de esas placas en esa estacion y esas fechas) entra como vale
> de efectivo del TMS (sin numero de vale): suma al total de la factura, se
> paga con ella y se puede quitar si no va (ver efectivoDeTanqueos). Las
> facturas cruzadas antes tomaron, una sola vez, el efectivo registrado de sus
> tanqueos (ver db.ts).

- **`montoTramo(t, tipo)`** · _función_
  Lo que el tramo tiene registrado del tipo del vale.

- **`yaCruzado(t, tipo)`** · _función_
  El tramo ya tiene vale de ese tipo.

- **`estacionNormal(nombre)`** · _función_
  Estacion comparable: sin "EDS", "S." como "SAN", sin tildes ni signos.
  "EDS SAN ESTEBAN" y "S. ESTEBAN" -> "SAN ESTEBAN".

- **`diasEntre(a, b)`** · _función_
  Dias entre dos fechas "AAAA-MM-DD" (sin signo).

- **`emparejarVales(vales, tramos)`** · _función_
  Propone el tramo de cada vale. Candidatos: misma placa, misma estacion (si
  el tramo tiene bomba), a lo sumo 2 dias de diferencia, con valor del tipo
  del vale (combustible o efectivo) y sin un vale de ese tipo. Se reparten
  primero los que coinciden en valor (los mas cercanos en fecha), y luego los
  demas al tramo libre mas cercano. Un tramo va con un solo vale de cada tipo.

- **`efectivoDeTanqueos(propuestos, tramos)`** · _función_
  El efectivo que entrego la bomba y que la relacion (el PDF) no trae: el de
  los tanqueos cruzados con un vale de combustible y el de los tanqueos de
  solo efectivo de esas placas, en esa estacion y en esas fechas (+- 2 dias).
  Solo los que tienen efectivo, sin vale de efectivo y no estan ya en la
  relacion. Van como vales de efectivo del TMS (agregado), ya cruzados.

- **`leerVales(lista)`** · _función_
  Valida los vales que manda el navegador.

- **`tramosCruzables()`** · _función_
  Tramos que aun pueden cruzarse (y los ya cruzados, marcados por tipo).

- **`valorAPagarBomba(totalFacturas, totalAbonos)`** · _función_
  Lo que se le paga a la bomba: el total de las facturas menos lo que abonaron los socios.

- **`relacionesBomba`** · _módulo_
  Relaciones de la bomba: proponer, guardar, listar, pagar y borrar.

  - **`relacionesBomba.proponer(d)`** · _método_
    Propone el tramo de cada vale (no guarda). Avisa si la factura ya se cargo.

  - **`relacionesBomba.guardar(d, usuarioId)`** · _método_
    Guarda la relacion con sus vales y cruza los tramos elegidos ({ numero,
    fecha, nota, vales: [{ ...vale, tramoId }] }). En una transaccion.

  - **`relacionesBomba.listar()`** · _método_
    Relaciones cruzadas, la mas reciente primero, con sus vales.

  - **`relacionesBomba.vencimiento(id, d)`** · _método_
    Cambia la fecha de vencimiento de una factura de la bomba (vacia la quita).

  - **`relacionesBomba.pagos()`** · _método_
    Pagos a la bomba registrados, el mas reciente primero, con sus facturas y abonos.

  - **`relacionesBomba.registrarPago(d, usuarioId)`** · _método_
    Registra el pago de la quincena ({ relaciones, abonos, fecha, referencia }):
    las facturas elegidas (sin pagar) quedan pagadas en esa fecha, con sus
    tramos, y los abonos del socio elegidos quedan usados en este pago (no se
    vuelven a descontar). Valor pagado = facturas - abonos. En una transaccion.

  - **`relacionesBomba.borrarPago(id)`** · _método_
    Deshace un pago: sus facturas y tramos quedan sin pagar y los abonos libres.

  - **`relacionesBomba.pagar(id, d)`** · _método_
    Se le pago a la bomba la factura: fecha de pago en la relacion y en sus tramos.

  - **`relacionesBomba.borrar(id)`** · _método_
    Borra una relacion: los tramos vuelven al combustible que tenian antes del
    cruce y los tanqueos quedan sin el numero de esa factura.

### `src/rentabilidad.ts`

> Rentabilidad: cuanto deja cada viaje cuando el cliente le paga a la empresa
> (reemplaza el Excel "ejemplo rentabilidad", una hoja por grupo de carros).
>
> Se alimenta de lo que ya esta en el sistema: el Cuadro pagos (flete,
> factura y fechas), Anticipos (efectivo y combustible de la bomba) y Pago a
> terceros (lo pactado con el tercero y su ICA). Lo que no esta en ningun
> lado se escribe en el viaje (columnas rent* de cuadro_viajes); vacio = el
> valor de siempre.
>
> Dos clases de grupo:
> - TERCEROS: lo que paga el cliente con sus descuentos (saldo empresa) menos
>   lo que se le paga al tercero con los suyos (saldo tercero) = rentabilidad,
>   sin contar los otros descuentos (prestamos, descuentos del cliente), que
>   bajan el saldo del tercero pero no son ganancia de la empresa;
>   menos el anticipo de renta 3,5 % = ganancia. La comision de la matriz
>   (como en los demas carros) se le descuenta a la empresa, no al tercero.
> - Socios y carros propios (CELSO, MAURICIO, MILLER, SOCIEDAD -los de dos o
>   mas socios en Participaciones, ademas de XJB-207 y SPI-982-, JTY-221,
>   SWK-973, XGJ-197...): lo que paga el cliente menos todos los descuentos y
>   el anticipo = lo que se le paga al dueno. La comision y T. Lopez son
>   gastos del dueno: estos carros no le dejan rentabilidad a la empresa.
> - Reconocidos (convenio entre empresas): son de la empresa, sea el carro
>   propio, de socio o de tercero; no se le pagan al dueno ni al tercero. Llevan
>   los descuentos de una factura que entra al banco (retencion, ReteICA y
>   Supertransporte); sin comision, T. Lopez, descargue, poliza ni anticipo.
> - Anticipo de renta: es un impuesto pagado por adelantado que se cruza en la
>   declaracion. A los socios se les descuenta de su saldo; en terceros y
>   reconocidos lo asume la empresa (`ganancia` = rentabilidad - anticipo).

- **`grupoDe(placa, flota, dueno, esSociedad)`** · _función_
  Grupo de un viaje: los carros con hoja propia (JTY-221, SWK-973, XGJ-197);
  si el carro tiene dos o mas socios en Utilidades > Participaciones en la
  fecha del viaje, SOCIEDAD; si no, por la placa, los terceros, el socio
  dueno o PROPIOS.

- **`normalizar(s)`** · _función_
  Texto sin tildes ni signos, en mayuscula, para comparar nombres de clientes.

- **`buscarEnMatriz(matriz, empresa, urbano)`** · _función_
  La fila de una matriz que le toca a una empresa: la de nombre mas largo que
  aparezca en ella (como el SEARCH del Excel). Las de URBANO solo para urbanos
  y, para un urbano, primero esas.

- **`buscarComision(matriz, empresa, urbano, ruta)`** · _función_
  La comision que le toca a un viaje: si el cliente tiene filas con municipio
  de cargue y/o descargue, la que coincida con la ruta del viaje (la mas
  especifica: con los dos municipios antes que con uno); si ninguna coincide,
  la fila general del cliente. La ruta es "ORIGEN → DESTINO" (del manifiesto);
  sin ella se buscan los municipios en lo escrito del viaje (TOLUA-GIRARDOTA).
  Los municipios se comparan por palabras completas (CALI no es CALIBRADOS).

- **`leerRetenciones(texto)`** · _función_
  Texto guardado en rentRetenciones -> ajustes validos (lo demas se ignora).

- **`ordenAlfabetico(filas, textos)`** · _función_
  Ordena alfabeticamente (español, sin importar mayusculas ni tildes) por los textos dados, en ese orden.

- **`calcular(e)`** · _función_
  Calcula la rentabilidad de un viaje (exportado para las pruebas).

- **`filaPrincipalPorManifiesto(filas)`** · _función_
  Fila que lleva los descuentos de su manifiesto (descargue, poliza y
  anticipos) cuando tiene varias remesas: la de flete mas alto; si empatan, la
  primera registrada. Devuelve manifiesto -> id de esa fila (exportado para las
  pruebas).

- **`claveComision(c)`** · _función_
  Clave de una comision: el cliente y, si tiene, su origen y destino (Porcelatino).

- **`claveRetencion(r)`** · _función_
  Clave de una retencion: el cliente y su ciudad (un cliente puede tener varias).

- **`rentabilidad`** · _módulo_
  Repositorio de la rentabilidad y sus matrices.

  - **`rentabilidad.parametros()`** · _método_
    Parametros de la rentabilidad que se cambian en pantalla: el "% empresa"
    que Transportes Lopez le descuenta a los viajes de sus carros (5) y los
    "despachos" por tonelada de Cartones America (3.000).

  - **`rentabilidad.guardarParametros(d)`** · _método_
    Cambia los parametros ({ pctEmpresa?, pctEmpresaDesde?, despachosPorTon?,
    despachosDesde? }). Valen para los viajes desde su fecha (las liquidaciones
    a los duenos ya hechas y los meses aprobados quedan como se hicieron).

  - **`rentabilidad.listar()`** · _método_
    Todos los viajes no anulados, con su grupo y su rentabilidad (los mas recientes primero).

  - **`rentabilidad.historialMatrices()`** · _método_
    Todas las filas de las dos matrices, con su vigencia (la historia de cada cliente).

  - **`rentabilidad.matrices(fecha)`** · _método_
    Las dos matrices como rigen en una fecha (hoy si no se da), en orden alfabetico (cliente y ciudad u origen y destino).

  - **`rentabilidad.guardarMatrices(d)`** · _método_
    Guarda las matrices como deben regir desde una fecha ({ vigenteDesde?,
    comisiones: [{ cliente, comision, tLopez }], retenciones: [{ cliente,
    reteicaPorMil, ciudad }] }). No borra lo anterior: agrega una fila por
    cliente nuevo o cambiado, y marca como quitados los que ya no estan, todo
    desde esa fecha (hoy si no se da). Los viajes de antes conservan sus
    valores. Las filas sin cliente se ignoran. En una transaccion. No puede
    regir desde un mes cerrado en Gastos o con el reparto completo aprobado (ni antes).

### `src/repo.ts`

> Capa de acceso a datos: SQL explicito y tipado, un objeto por tabla.
>
> remolques, vehiculos, conductores, terceros, rutas, municipios, vias,
> empresasMonitoreo, parametros, plantillas, viajeRemesas, viajes y
> consecutivos. Las rutas no escriben SQL: usan estos repositorios.
> actualizarFila permite editar desde el catalogo solo los campos enviados.

- **`mapBool(row)`** · _función_
  Normaliza 'activo' (TINYINT 0/1 de MySQL) a boolean.

- **`aNumero(valor)`** · _función_
  MySQL devuelve DECIMAL como string para no perder precision.

- **`mapViaje(row)`** · _función_
  Normaliza un viaje leido de MySQL: fopatPagado llega como 0/1 y se pasa a boolean.

- **`mapTercero(row)`** · _función_
  Normaliza un tercero: latitud y longitud (DECIMAL, llegan como texto) a number.

- **`mapVehiculo(row)`** · _función_
  MySQL devuelve TINYINT(1) como 0/1; aqui se normaliza a boolean real. La
  clave cifrada del GPS se quita: solo se entrega por vehiculos.accesoGps.

- **`fechaMysql(d)`** · _función_
  Date -> "AAAA-MM-DD HH:MM:SS" en UTC, el formato que espera MySQL. null se conserva.

- **`ErrorDuplicado`** · _clase_
  Otra fila ya usa ese valor unico (placa, cedula, NIT...).

- **`ErrorValidacion`** · _clase_
  Un valor no tiene el formato esperado.

- **`actualizarFila(tabla, id, datos, campos)`** · _función_
  Actualiza solo las columnas permitidas que vengan en `datos`.

  La lista blanca `campos` es la que arma el SQL: nunca se interpola una llave
  que venga del cliente. Cada columna y su valor se agregan juntos, asi que el
  numero de placeholders siempre coincide con el de valores (ver el incidente
  del INSERT en CONTEXTO-PROYECTO.md).

  Las llaves ausentes no se tocan; un texto vacio se guarda como NULL.

- **`remolques`** · _módulo_
  Repositorio de remolques (tabla remolques).

  - **`remolques.findMany()`** · _método_
    Todos los remolques, por placa.

  - **`remolques.findById(id)`** · _método_
    Un remolque por id, o null.

  - **`remolques.create(data)`** · _método_
    Crea un remolque (placa, ejes, capacidad, peso vacio y vencimientos) y lo devuelve.

  - **`remolques.update(id, datos)`** · _método_
    Edita un remolque desde el catalogo: solo los campos enviados (ver actualizarFila).

- **`vehiculos`** · _módulo_
  Repositorio de vehiculos (tabla vehiculos): datos RNDC, flota, GPS y
  borrado logico (eliminado = 1, se recupera al crear la misma placa).

  - **`vehiculos.fijarMonitoreo(id, nit)`** · _método_
    Cambia el proveedor de GPS (EMF) por defecto de un vehiculo.

  - **`vehiculos.actualizarPorPlaca(placa, datos)`** · _método_
    Refresca vencimientos de SOAT y tecnomecanica de una placa existente.

  - **`vehiculos.findMany()`** · _método_
    Todos menos los eliminados (activos e inactivos).

  - **`vehiculos.findByPlacaConEliminados(placa)`** · _método_
    Busca por placa INCLUYENDO eliminados (para recuperarlo al recrearlo).

  - **`vehiculos.eliminar(id)`** · _método_
    Borrado logico: sale de todas las listas y queda inactivo. Los viajes que
    lo usaron lo siguen encontrando por id (historial, PDF, anulaciones).

  - **`vehiculos.restaurar(id)`** · _método_
    Deshace el borrado logico (al volver a crear la misma placa).

  - **`vehiculos.findById(id)`** · _método_
    Un vehiculo por id, o null.

  - **`vehiculos.create(data)`** · _método_
    Crea un vehiculo con los datos que exige el RNDC (configuracion, titular,
    carroceria, peso vacio) y lo devuelve.

  - **`vehiculos.update(id, datos)`** · _método_
    Edita un vehiculo desde el catalogo (incluida la flota: LOPEZ, MYC o
    TERCERO). Solo cambia los campos enviados (ver actualizarFila).

  - **`vehiculos.fijarClaveGps(id, cifrada)`** · _método_
    Guarda la clave del GPS ya cifrada (null la borra).

  - **`vehiculos.accesoGps(id)`** · _método_
    Datos para entrar al GPS del vehiculo: link (el del vehiculo o el de su
    empresa de monitoreo), usuario y clave cifrada, y el nombre del proveedor.

- **`conductores`** · _módulo_
  Repositorio de conductores (tabla conductores).

  - **`conductores.actualizarPorCedula(cedula, datos)`** · _método_
    Refresca los datos que el RNDC toma del RUNT (licencia, categoria y
    vencimiento) de un conductor que ya existe.

    Es lo que permite reimportar el Maestro de Terceros periodicamente y que
    las alertas de vencimiento queden al dia sin crear duplicados.

  - **`conductores.findMany()`** · _método_
    Todos los conductores, por nombre.

  - **`conductores.findById(id)`** · _método_
    Un conductor por id, o null.

  - **`conductores.create(data)`** · _método_
    Crea un conductor (cedula, nombre, licencia y su vencimiento) y lo devuelve.
    El tipo de identificacion por defecto es C (cedula).

  - **`conductores.update(id, datos)`** · _método_
    Edita un conductor desde el catalogo: solo los campos enviados.

- **`terceros`** · _módulo_
  Repositorio de terceros: clientes, remitentes y destinatarios con su sede,
  municipio y coordenadas (tabla terceros).

  - **`terceros.findMany()`** · _método_
    Todos los terceros (clientes, remitentes, destinatarios), por nombre.

  - **`terceros.findById(id)`** · _método_
    Un tercero por id, o null.

  - **`terceros.create(data)`** · _método_
    Crea un tercero con su sede, municipio RNDC y coordenadas, y lo devuelve.
    Por defecto es NIT (N) y sede "0".

  - **`terceros.update(id, datos)`** · _método_
    Edita un tercero desde el catalogo: solo los campos enviados.

- **`rutas`** · _módulo_
  Repositorio de rutas (tabla en desuso: la ruta sale de la plantilla).

  - **`rutas.findMany()`** · _método_
    Todas las rutas (tabla en desuso: hoy la ruta sale de la plantilla).

  - **`rutas.findById(id)`** · _método_
    Una ruta por id, o null.

  - **`rutas.create(data)`** · _método_
    Crea una ruta origen-destino con sus codigos DIVIPOLA y distancia.

- **`municipios`** · _módulo_
  Maestro de municipios DIVIPOLA (codigo de 8 digitos y nombre).

  - **`municipios.findMany()`** · _método_
    Todos los municipios, por nombre.

  - **`municipios.buscar(texto, limite)`** · _método_
    Busca municipios por parte del nombre o por el comienzo del codigo
    (para el buscador de municipios). Maximo 'limite' resultados.

  - **`municipios.crearLote(lista)`** · _método_
    Inserta en lote. Los codigos repetidos se ignoran.

- **`vias`** · _módulo_
  Vias (CODVIA) de cada par origen-destino, como las devuelve SICETAC, con
  el ultimo piso verificado. Se usan en Despachar para elegir la via.

  - **`vias.findByRuta(origen, destino)`** · _método_
    Vias disponibles para un par origen-destino. La estandar va primero.

  - **`vias.findMany()`** · _método_
    Todas las vias guardadas. Un piso guardado antes de corregir el filtro de
    SICETAC (pisoVerificado = 0) se devuelve como desconocido (null).

  - **`vias.guardar(v)`** · _método_
    Crea o actualiza una via. Se reemplaza la descripcion y el valor de
    SICETAC porque ambos cambian cuando el Ministerio actualiza las tarifas.

- **`empresasMonitoreo`** · _módulo_
  Empresas de monitoreo de flota (proveedores de GPS) registradas en el
  RNDC. El manifiesto lleva el NIT de la del vehiculo (NITMONITOREOFLOTA).

  - **`empresasMonitoreo.findMany()`** · _método_
    Las empresas de monitoreo activas, por nombre.

  - **`empresasMonitoreo.findByNit(nit)`** · _método_
    Una empresa de monitoreo por NIT (activa o no), o null.

  - **`empresasMonitoreo.guardar(nit, nombre, urlPlataforma)`** · _método_
    Crea o renombra por NIT. El nombre puede cambiar; el NIT es la llave.

  - **`empresasMonitoreo.update(id, datos)`** · _método_
    Cambia NIT, nombre y/o link de la plataforma y la devuelve.

  - **`empresasMonitoreo.desactivar(id)`** · _método_
    Desactiva una empresa de monitoreo (no se borra: viajes viejos la usan).

- **`parametros`** · _módulo_
  Parametros de la empresa (una sola fila, id = 1): poliza de carga,
  tomador, aseguradora, etc. Se usan en cada remesa.

  - **`parametros.obtener()`** · _método_
    Lee los parametros de la empresa con valores por defecto para lo que falte.

  - **`parametros.guardar(data)`** · _método_
    Guarda los parametros: mezcla lo actual con lo enviado (lo que no viene no
    cambia), actualiza la fila 1 con la fecha de actualizacion y devuelve lo
    guardado.

  - **`parametros.revisarVigenciaPoliza(diasAviso)`** · _método_
    Avisa si la poliza esta vencida o por vencerse. No bloquea nada: es un
    recordatorio para que no se pase la renovacion anual.

- **`columnasPlantilla(data)`** · _función_
  Columnas que se escriben al crear o editar una plantilla, con su valor.

  El INSERT y el UPDATE se arman desde esta misma lista, asi columnas,
  placeholders y valores cuadran por construccion. Un INSERT con mas `?` que
  valores ya tumbo el servidor una vez; escribirlos a mano en paralelo es
  justo lo que lo permitio.

  fleteActualizadoEn no esta aqui: depende de si la tarifa cambio, y eso solo
  lo sabe quien llama.

- **`plantillas`** · _módulo_
  Plantillas de viaje: cliente, remitente, destinatario, mercancia, tiempos
  pactados y valores. Cada remesa de un despacho sale de una plantilla.

  - **`plantillas.desactivar(id)`** · _método_
    "Elimina" una plantilla. En realidad la desactiva (activa = 0): el
    historial de viajes y remesas la referencia por id, asi que borrarla de
    verdad rompería esos registros. findMany ya filtra por activa = 1, asi
    que desaparece de la lista y de los selectores sin perder el historial.

  - **`plantillas.findMany()`** · _método_
    Las plantillas activas, cada una con sus terceros.

  - **`plantillas.findById(id)`** · _método_
    Una plantilla (activa o no) con sus relaciones, o null.

  - **`plantillas.resolverRuta(remitenteId, destinatarioId, municipioOrigen, municipioDestino)`** · _método_
    Ruta con la que se guarda una plantilla.

    Lo que llegue explicito manda. Lo que falte se precarga con el municipio
    del remitente (origen) y del destinatario (destino), que es lo que el
    despachador usaria en el caso normal. Puede devolver null si el tercero
    tampoco tiene municipio: quien llama decide si eso es un error.

  - **`plantillas.buscarPorRuta(codMunicipioOrigen, codMunicipioDestino)`** · _método_
    Plantillas cuya ruta coincide con un par de municipios.

    El cruce va contra la ruta explicita de la plantilla, que es la misma con
    la que se consultan las vias y el piso de SICETAC. Asi lo que se actualiza
    es exactamente lo que se va a despachar por esa ruta.

  - **`plantillas.actualizarFletePorRuta(codMunicipioOrigen, codMunicipioDestino, valorFleteBase)`** · _método_
    Actualiza la tarifa base de todas las plantillas de una ruta.

    Pensado para cuando cambia SICETAC: en vez de entrar plantilla por
    plantilla, se corrige la ruta completa de una sola vez.

  - **`plantillas.rutasConTarifas()`** · _método_
    Rutas distintas que hoy existen entre las plantillas activas, con cuantas
    plantillas tiene cada una y el rango de tarifas. Es el punto de partida
    para actualizar: muestra donde hay tarifas dispares en la misma ruta.

  - **`plantillas.conRelaciones(p)`** · _método_
    Completa una plantilla con sus terceros (contratante, remitente y
    destinatario), consultados en paralelo.

  - **`plantillas.create(data)`** · _método_
    Crea una plantilla. Si no viene la ruta (origen y destino), se deduce del
    municipio del remitente y del destinatario, como en el formulario.

  - **`plantillas.update(id, data)`** · _método_
    Reemplaza los datos de una plantilla existente.

    Los viajes ya despachados no cambian: el XML que se envio al RNDC quedo
    registrado con los valores de ese momento. Esto solo afecta lo que se
    despache de aqui en adelante.

- **`pactoDeRemesa(fila, plantilla)`** · _función_
  Tiempos pactados de una remesa: los que se escribieron al despachar (cuando
  cargan o descargan mas rapido) o, si no, los de su plantilla.

- **`pactoDeEntrada(r)`** · _función_
  Tiempos pactados que llegan del despacho para una remesa: numeros enteros
  (horas 0 a 99, minutos 0 a 59) o null si no se escribieron.

- **`viajeRemesas`** · _módulo_
  Remesas de cada viaje (tabla viaje_remesas): una por plantilla, con su
  consecutivo, radicado, estado y los datos de su cumplido.

  - **`viajeRemesas.findById(id)`** · _método_
    Una remesa por id, o null.

  - **`viajeRemesas.findByViaje(viajeId)`** · _método_
    Las remesas de un viaje, en orden (la 1 es la principal).

  - **`viajeRemesas.crearParaViaje(viajeId, remesas)`** · _método_
    Crea las remesas de un viaje y les asigna su consecutivo.

    El consecutivo sale del id de la propia fila, no del id del viaje: con
    varias remesas por viaje, usar el id del viaje las repetiria, y el RNDC
    rechaza consecutivos duplicados dentro de la empresa.

  - **`viajeRemesas.borrarDeViaje(viajeId)`** · _método_
    Borra las remesas de un viaje. Solo para reemplazarlas en un reintento
    cuando NINGUNA existe en el RNDC (lo verifica la ruta de reintento).

  - **`viajeRemesas.tomarConEstado(id, permitidos, nuevoEstado)`** · _método_
    Pasa la remesa a `nuevoEstado` solo si esta en uno de los permitidos, en
    una sola sentencia: es el candado contra el doble clic al cumplir.

  - **`viajeRemesas.update(id, data)`** · _método_
    Actualiza solo los campos enviados de una remesa.

- **`viajes`** · _módulo_
  Repositorio de viajes (tabla viajes): cada viaje es un manifiesto con su
  estado, radicados, valores y quien lo creo, cumplio o anulo.

  - **`viajes.findById(id)`** · _método_
    Un viaje por id (con nombres de quien lo creo, cumplio o anulo), o null.

  - **`viajes.findMany(limit)`** · _método_
    Los ultimos 'limit' viajes, del mas reciente al mas antiguo.

  - **`viajes.marcarFopatPagado(ids, fechaPago)`** · _método_
    Marca uno o varios viajes como incluidos en un pago de FOPAT a la DIAN.
    El pago es mensual y agrupado, asi que se marca por lote.

  - **`viajes.resumenFopat()`** · _método_
    FOPAT causado y pendiente de pago, agrupado por mes de expedicion.
    Es el insumo para la declaracion mensual a la DIAN.

  - **`viajes.consecutivosUsados()`** · _método_
    Todos los consecutivos ya usados, de manifiestos y de remesas.

    El RNDC no permite repetirlos dentro de la empresa, y el rechazo llega
    despues de haber creado las remesas. Sale mas barato comprobarlo aqui.

  - **`viajes.ultimoConsecutivo()`** · _método_
    Ultimo numero base usado, para sugerir el siguiente.

  - **`viajes.contarPorVehiculoYFecha(vehiculoId, fecha, excluirViajeId)`** · _método_
    Cuenta los manifiestos ya expedidos para un vehiculo en una fecha de
    expedicion. El RNDC no permite mas de 10 por placa y dia (salvo los
    municipales), asi que conviene saberlo antes de intentar el numero 11.

    Solo cuenta los que llegaron al RNDC: los que fallaron antes de enviarse
    no ocupan cupo alla.
    Manifiestos de la placa en ese dia. `excluirViajeId` evita que un viaje
    que se esta reintentando (en MANIFIESTO_ERROR) se cuente a si mismo.

  - **`viajes.habitualesDeVehiculo(vehiculoId, limite)`** · _método_
    Remolque y conductor mas usados por un vehiculo en sus viajes con
    manifiesto (confirmados o anulados despues). A igual cantidad, gana el
    mas reciente. Mira los ultimos `limite` viajes.

  - **`viajes.tomarParaReintento(id, estadosPermitidos)`** · _método_
    Toma el viaje para reintentarlo solo si sigue en un estado reintentable.
    Es un UPDATE condicional (atomico): si llegan dos reintentos a la vez (doble
    clic), solo uno lo consigue y el otro no reenvia remesas al RNDC.

  - **`viajes.tomarConEstado(id, estadosPermitidos, nuevoEstado)`** · _método_
    Candado generico: pasa el viaje a `nuevoEstado` solo si esta en uno de
    los permitidos. UPDATE condicional = atomico frente al doble clic.

  - **`viajes.conteoManifiestosMes(mes)`** · _método_
    Manifiestos expedidos y anulados en un mes ("AAAA-MM", por fecha de
    expedicion), para el tope de anulaciones del Manual 6.1.5.

  - **`viajes.create(data)`** · _método_
    Crea el viaje (cabecera del manifiesto) y lo devuelve.

    El consecutivo del manifiesto va en el mismo INSERT: si el indice unico lo
    rechaza por repetido, no queda un viaje a medias sin numero. Las remesas se
    crean aparte (viajeRemesas.crearParaViaje).

  - **`viajes.update(id, data)`** · _método_
    Actualiza solo los campos enviados de un viaje y lo devuelve leido de nuevo.

- **`consecutivos`** · _módulo_
  Libro de consecutivos de manifiestos y remesas (una fila por remesa).

  - **`consecutivos.listar(limite)`** · _método_
    Una fila por remesa con las columnas de la hoja de control de la empresa:
    fecha planillada, placa, cliente, valor del manifiesto y FOPAT (solo en la
    remesa 1), citas, numeros y radicados, municipios, producto, remitente y
    destinatario, y el valor a facturar de la remesa en el Cuadro pagos (el
    flete que se envia en el cuadro de facturacion). Del mas reciente al mas antiguo.

  - **`consecutivos.guardarCargaSinManifiesto(cuadroViajeId, d, usuarioId)`** · _método_
    Viajes del Cuadro pagos sin manifiesto desde SIN_MANIFIESTO_DESDE, con
    sus datos de carga deducidos (ver cargaSinManifiesto.ts) y las mismas
    columnas del libro (para el reporte a la UIAF). Los que no van
    (reconocidos, de otras transportadoras) no salen.
    Guarda los datos de carga escritos a mano de un viaje sin manifiesto (lo
    vacio vuelve a la regla). Solo viajes del Cuadro pagos sin manifiesto.

  - **`consecutivos.sinManifiesto()`** · _método_
    Las filas del libro de los viajes sin manifiesto (lo deducido por las reglas, con lo escrito a mano encima).

### `src/reportes.ts`

> Reportes contables de los cuadros: estado de cuenta por periodo (saldo
> inicial, movimientos con su saldo, saldo final) y totales por mes, como los
> de un programa contable.
>
> La parte generica (estadoDeCuenta, porMes) no conoce de donde salen los
> movimientos: cada cuadro arma los suyos (hoy la bomba; despues cartera,
> terceros...). Cargo = aumenta lo que se debe; abono = lo disminuye.

- **`fechaReporte(v, campo)`** · _función_
  Fecha "AAAA-MM-DD" valida o ErrorCuadro.

- **`estadoDeCuenta(movimientos, desde, hasta)`** · _función_
  Estado de cuenta entre dos fechas (incluidas): el saldo inicial suma todo
  lo anterior, y cada movimiento del periodo lleva el saldo acumulado. Los
  movimientos del mismo dia van primero los cargos.

- **`porMes(movimientos)`** · _función_
  Totales de cargos y abonos por mes ("2026-09") y por tipo de movimiento.

- **`motivoFechaRara(fechaAnticipo, fechaPago, hoy)`** · _función_
  Por que una fecha de pago es imposible; null si esta bien.

- **`movimientosBomba(entregas, abonos, pagos, pagosSueltos)`** · _función_
  Movimientos de la cuenta con la bomba:
  - PRESTAMO: los anticipos entregados (efectivo + combustible), uno por dia y bomba.
  - ABONO_SOCIO: lo que los socios le pagaron directamente a la bomba.
  - PAGO_EMPRESA: los pagos de la quincena (facturas - abonos de los socios).
  - PAGO: anticipos marcados como pagados sin un pago de la quincena (los
    cargados del Excel, o con la fecha escrita a mano), por dia.
  Asi el saldo es la deuda con la bomba: los abonos usados en un pago se
  restan en su fecha y el pago solo resta lo que puso la empresa.

- **`totalesPor(entregas, llave)`** · _función_
  Totales de lo entregado agrupado por una llave (bomba, empresa del vehiculo).

- **`flotaTexto(f)`** · _función_
  Nombre de la empresa del vehiculo como en el Excel de anticipos.

- **`reporteBomba(datos, desde, hasta)`** · _función_
  Reporte de la bomba entre dos fechas: estado de cuenta (deuda al inicio,
  prestamos, abonos de los socios, pagos de la empresa, deuda al final),
  resumen del periodo y lo prestado por mes, por bomba y por empresa del
  vehiculo.

- **`reportes`** · _módulo_
  Repositorio: lee de la base lo que necesitan los reportes.

  - **`reportes.bomba(q, hoy)`** · _método_
    Reporte de la bomba entre dos fechas ({ desde, hasta }).

### `src/respaldos.ts`

> Copias de seguridad diarias: el script scripts/respaldo-diario.sh (cron del
> servidor) anota cada corrida en la tabla respaldos. Aqui se lee la ultima
> para avisar en "Sofi te cuenta" (solo al rol TOTAL) si la copia no se hizo
> o no esta llegando al PC de la oficina.

- **`avisoCopias(e, ahora)`** · _función_
  Decide si hay que avisar. Sin corridas anotadas no avisa (p. ej. en el equipo de desarrollo).

- **`estadoCopias()`** · _función_
  Lee el estado de las copias de la tabla respaldos.

### `src/retenciones.ts`

> Reglas de Cuentas por pagar sin base de datos (se prueban aparte en
> retenciones.test.ts): retenciones de una factura de proveedor, su saldo,
> su estado y la edad de la deuda.
>
> Una factura de proveedor se lee de dos maneras:
> - El gasto (lo que carga el carro o la empresa): el total de la factura,
>   subtotal + IVA. La retencion no es un descuento: es plata del proveedor
>   que se le debe a la DIAN (o al municipio).
> - La cuenta por pagar (lo que se le gira al proveedor): el total menos las
>   retenciones.
>
> Retenciones (las dos empresas son agentes de retencion):
> - Retefuente: tarifa del concepto sobre el subtotal SIN IVA, solo si el
>   subtotal llega a la base minima del concepto. Al autorretenedor no se le
>   practica.
> - ReteIVA: tarifa (15%) sobre el IVA, si el concepto la lleva, el
>   proveedor es responsable de IVA y el subtotal llega a la base minima.
> - ReteICA: tarifa por mil del concepto sobre el subtotal, si el proveedor
>   la lleva y el subtotal llega a la base minima de ICA del concepto.
> Los valores se redondean al peso. Se pueden cambiar a mano en la factura.

- **`pesos(n)`** · _función_
  Pesos con puntos de miles (sin decimales), para los motivos.

- **`calcularRetenciones(subtotal, iva, concepto, proveedor)`** · _función_
  Retenciones de una factura segun el concepto y el proveedor.

- **`valoresFactura(f)`** · _función_
  Valores de una factura: total (el gasto) y neto (lo que se le paga al proveedor).

- **`estadoFactura(f, hoy)`** · _función_
  Estado segun lo pagado y el vencimiento.

- **`diasEntreFechas(a, b)`** · _función_
  Dias entre dos fechas "AAAA-MM-DD" (b - a).

- **`edadDeuda(vencimiento, hoy)`** · _función_
  Tramo de edad segun los dias de vencida (0 o menos: por vencer).

- **`vencimientoDe(fecha, diasCredito)`** · _función_
  Vencimiento: la fecha de la factura mas los dias de credito.

- **`aplicarPago(valor, facturas)`** · _función_
  Reparte un pago entre facturas, de la que vence primero a la ultima, sin
  pasarse del saldo de cada una. Devuelve lo aplicado a cada factura y lo que
  sobro (si el pago es mayor que la deuda).

### `src/revisionAnticipos.ts`

> Revision de anticipos: busca los tramos (ida / vuelta) que probablemente
> estan en el viaje equivocado y propone el viaje correcto. No cambia nada
> solo; la pantalla muestra cada caso con sus botones para arreglarlo
> (asignar, mover, pasar a ida, borrar) o marcarlo "esta bien asi".
>
> Casos:
> - VUELTA_PENDIENTE_VIEJA: vuelta sin viaje de un tanqueo de hace mas de
>   DIAS_VIEJA dias. Muestra el viaje donde se registro la ida y los viajes
>   de la placa despues de ella.
> - VUELTA_LEJANA: vuelta asignada a un viaje de mas de DIAS_LEJOS dias
>   despues de la ida (o de antes de la ida).
> - VUELTA_SIN_IDA: vuelta cuyo tanqueo ya no tiene ida (se borro la ida).
> - IDA_LEJANA: ida registrada en un viaje a mas de DIAS_LEJOS dias del tanqueo.
> - VIAJE_ANULADO: tramo en un viaje anulado.
> - VIAJE_CON_VARIOS: viaje con 3 o mas anticipos (2 es normal: la vuelta de
>   otro tanqueo y el suyo, o dos tanqueos).
> - POSIBLE_DUPLICADO: dos tanqueos de la placa del mismo dia con el mismo
>   valor (casi siempre uno cargado del Excel y el mismo registrado a mano).
>   No sale si los dos tienen su propio vale de la bomba (los cobro dos veces).
>
> La sugerencia de la vuelta (sugerirVuelta) tambien se usa en el cuadro:
> solo viajes hasta DIAS_SUGERENCIA dias despues de la ida que no sean ya la
> vuelta de otro tanqueo, prefiriendo los que no tienen anticipo.

- **`diasEntre(a, b)`** · _función_
  Dias de a hasta b (fechas YYYY-MM-DD).

- **`sumarDias(f, n)`** · _función_
  Suma dias a una fecha YYYY-MM-DD.

- **`porFecha(a, b)`** · _función_
  Orden de los viajes: por fecha y luego por orden de creacion.

- **`indices(tramos, viajes)`** · _función_
  Indices para revisar: viajes por id y por placa, tramos por viaje y por tanqueo.

- **`candidato(v, ix, tramoId)`** · _función_
  Un viaje como candidato, con lo que ya tiene (sin contar el tramo que se mueve).

- **`candidatosVuelta(ida, ix, dias, tramoId)`** · _función_
  Viajes de la placa que pueden ser la vuelta de una ida: despues del viaje
  de ida y hasta `dias` dias despues, sin anular. Recomendado: el primero que
  no tiene ningun anticipo.

- **`sugerirVuelta(ida, ix, tramoId)`** · _función_
  Viaje de vuelta que se sugiere en el cuadro: el primero hasta
  DIAS_SUGERENCIA dias despues de la ida que no tenga anticipos; si todos
  tienen, el primero que no sea ya la vuelta de otro tanqueo. null si no hay.

- **`candidatosCerca(placa, fecha, antes, despues, ix, tramoId, sinIda)`** · _función_
  Viajes de la placa cerca de una fecha (de `antes` dias antes a `despues` dias despues), sin anular.

- **`casosRevision(tramos, viajes, hoy, revisados)`** · _función_
  Busca los casos para revisar. `revisados`: claves marcadas "esta bien asi"
  (no salen). Solo revisa tramos con tanqueo (los de la pantalla Anticipos).

- **`cargarDatosRevision(placas)`** · _función_
  Carga los tramos con tanqueo y los viajes de sus placas (desde un mes antes del primer tanqueo).

- **`revisarAnticipos()`** · _función_
  Los casos para revisar, sin los marcados "esta bien asi".

- **`marcarRevisado(clave, usuarioId)`** · _función_
  Marca un caso como "esta bien asi" (no vuelve a salir mientras no cambie).

### `src/rndc/builders.ts`

> Construccion del XML que exige el Web Service del RNDC.
>
> Verificado contra:
>  - "GUIA DE MANIFIESTO" V7 (Ministerio de Transporte, 02/09/2026) -> [MAN]
>  - "GUIA REGISTRO REMESA" V5 (Ministerio de Transporte, 14/07/2026) -> [REM]
>
> Estructura general:
> <root>
>   <acceso><username/><password/></acceso>
>   <solicitud><tipo/><procesoid/></solicitud>
>   <variables>...</variables>
> </root>
>
> ALCANCE DE ESTA EMPRESA (decision de negocio, no limitacion tecnica):
>  - Solo se mueve carga general (reciclaje, triplex, pegantes base agua).
>    Por eso CODNATURALEZACARGA queda fijo en "1" y NO se implementan los
>    campos de mercancia peligrosa ni residuos peligrosos (CODIGOUN,
>    GRUPOEMBALAJEENVASE, ESTADOMERCANCIA, RESIDUO, PELIGROSIDAD, etc.).
>    Si algun dia entra una mercancia marcada como peligrosa en el maestro del
>    RNDC, el sistema la rechazara con un error explicito -- no la enviara mal.
>  - La poliza de carga es siempre la misma (la de la empresa), asi que los
>    campos de seguro no se envian por webservice. Sus nombres de etiqueta no
>    aparecen en ningun XML de ejemplo oficial y no vale la pena adivinarlos.

- **`construirDatosAnularCumplidoManifiesto(numManifiesto, motivo, observaciones)`** · _función_
  Datos del proceso 29 (anular el cumplido de un manifiesto): numero del
  manifiesto, motivo (D u O) y observaciones (maximo 200 caracteres).

- **`construirDatosAnularCumplidoRemesa(consecutivoRemesa, motivo, observaciones)`** · _función_
  Datos del proceso 28 (anular el cumplido de una remesa): consecutivo de la
  remesa, motivo (D u O) y observaciones (maximo 200 caracteres).

- **`escapeXml(valor)`** · _función_
  Escapa los caracteres especiales del XML (&, <, >, comillas y apostrofo).

- **`escapeTexto(valor)`** · _función_
  Texto de un elemento XML: solo hay que escapar &, < y >. Las comillas se
  dejan tal cual porque los filtros de las consultas van entre comillas
  sencillas ('TDM735') y el RNDC no esta documentado como decodificador de
  &apos;.

- **`tag(nombre, valor)`** · _función_
  Emite una etiqueta. Omite null/undefined/cadena vacia, pero SI emite el
  cero: hay campos (retenciones, anticipo) donde 0 es un valor valido y
  distinto de "no informado".

- **`partesBogota(fecha)`** · _función_
  Dia, mes, anio, hora y minuto de una fecha en hora de Colombia, en texto
  de dos digitos. Base de formatearFecha, formatearHora y diaBogota.

- **`formatearFecha(fecha)`** · _función_
  DD/MM/AAAA, formato exigido por el RNDC.

- **`formatearFechaCalendario(fecha)`** · _función_
  DD/MM/AAAA de una fecha SIN hora (columna DATE, o "AAAA-MM-DD" del
  formulario). Llega como medianoche UTC; pasarla a hora de Colombia la
  corria al dia anterior (el 30 salia como 29). Se usa el dia tal cual.

- **`mediodiaColombia(fecha)`** · _función_
  La misma fecha sin hora, a mediodia de Colombia: para contar dias sin correrse.

- **`formatearHora(fecha)`** · _función_
  HH:MM en formato militar (00:00 a 23:59) [REM pag. 13].

- **`diaBogota(fecha)`** · _función_
  Fecha calendario en Bogota, normalizada a medianoche, para comparar dias.

- **`diferenciaEnDias(a, b)`** · _función_
  Dias calendario (en Colombia) entre dos fechas: positivo si a es posterior a b.

- **`diasHabilesEntre(desde, hasta)`** · _función_
  Cuenta dias habiles (lunes a viernes) entre dos fechas. No contempla
  festivos colombianos, asi que sirve como alerta temprana y no como verdad
  final: el RNDC tiene la ultima palabra.

- **`baseRetenciones(valorAPagar, valorTrayectoVacio1, valorTrayectoVacio2)`** · _función_
  Base para retenciones: valor a pagar menos los dos trayectos en vacio
  [MAN pag. 15: "El valor base para aplicar la retencion de ICA es el
  resultado de la resta del valor a pagar menos valor trayecto vacio 1 y
  valor trayecto vacio 2"].

- **`calcularRetencionFuente(base, tarifa, titularEsRegimenSimple)`** · _función_
  Retencion en la fuente, en PESOS ENTEROS (sin centavos), obligatorio desde
  el 31/07/2026 [MAN pag. 15].

  El RNDC valida que sea > 0 si el titular del manifiesto pertenece al Regimen
  Ordinario, y solo permite 0 si pertenece al Regimen Simple de Tributacion.

- **`calcularFopat(valorAPagar, aplicaFopat)`** · _función_
  Aporte FOPAT: 0.1% del valor a pagar, ajustado al peso mas cercano y sin
  decimales. Aplica solo a vehiculos con peso bruto vehicular mayor a 10.5 t
  [MAN pag. 15]. El RNDC verifica el monto exacto, asi que enviarlo cuando no
  aplica es tan problematico como omitirlo cuando si.

- **`fopatEfectivo(v, valorAPagar)`** · _función_
  Retencion de ICA en pesos. El manifiesto lleva el FACTOR (por mil), pero el
  monto hace falta para calcular el neto a pagar.
  FOPAT que finalmente se envia: el valor explicito si lo hay, o el calculado.
  Un cero explicito se respeta (caso de vehiculo que no llega a 10.5 t).

- **`calcularIca(base, factorPorMil)`** · _función_
  Retencion de ICA en pesos: base x factor por mil / 1000, redondeado al peso.

- **`calcularNetoAPagar(valorAPagar, retencionFuente, retencionIca, retencionFopat)`** · _función_
  Neto a pagar: valor a pagar menos las tres retenciones
  [Manual de Operacion General del RNDC, 5.2.4].

  Importa porque el tope del anticipo se mide contra este numero, no contra el
  valor a pagar: "El valor del anticipo no puede ser mayor al valor a pagar
  menos la sumatoria de las tres retenciones".

- **`mismaIdentificacion(a, b)`** · _función_
  Compara dos identificaciones tolerando el digito de verificacion.

  Un NIT se escribe indistintamente con o sin DV (901319583 vs 9013195831), y
  la empresa suele registrarlo de las dos formas en sitios distintos. Sin esto,
  la deteccion de flota propia falla justo cuando importa.

- **`decimalesDe(valor)`** · _función_
  Cuenta los decimales significativos de una coordenada.

  Importa porque el RNDC exige minimo 6. Un grado son unos 111 km, asi que
  cada decimal que falta multiplica por diez el error: con 4 decimales la
  posicion se corre unos 11 metros, y con 2 mas de un kilometro. Si el cerco
  con el que el RNDC verifica el GPS del vehiculo es mas estrecho que ese
  error, el cargue no se va a poder validar nunca.

- **`revisarCoordenadaSede(latitud, longitud, descripcionSede)`** · _función_
  Revisa la coordenada de una sede contra las reglas del RNDC.

  Nunca bloquea el despacho: el RNDC usa SU copia de la coordenada, no la
  nuestra, asi que una coordenada local mala no impide expedir el documento.
  Lo que hace es avisar, porque casi siempre significa que la sede tambien
  esta mal registrada en el portal, y eso si rompe la verificacion de GPS.

- **`normalizarCodigoMercancia(codigo)`** · _función_
  El codigo de producto lleva "00" a la izquierda del capitulo+partida
  (ej. partida 2710 -> "002710"). Si el usuario no los escribe, el RNDC los
  agrega solo, pero se normaliza aqui para que lo guardado y lo enviado
  coincidan siempre [REM pag. 15].

- **`construirXmlMensaje(credenciales, procesoId, datos, tipoSolicitud, xmlCrudoAdicional)`** · _función_
  Arma el XML que se envia al RNDC (metodo AtenderMensajeRNDC).

  Estructura: <acceso> con usuario y clave, <solicitud> con el tipo (1 =
  registrar, por defecto) y el procesoid, y <variables> con el NIT de la
  empresa mas cada dato de 'datos' como <ETIQUETA>valor</ETIQUETA> (los
  vacios no se emiten, ver tag). xmlCrudoAdicional permite agregar bloques ya
  armados, como la lista de remesas del manifiesto.

- **`fechaExpedicionDe(remesas)`** · _función_
  La fecha de expedicion del manifiesto es la del cargue de la PRIMERA
  mercancia [MAN pag. 9]. Con varias remesas, la mas temprana.

- **`ultimoDescargueDe(remesas)`** · _función_
  Fecha de descargue mas tardia de todo el manifiesto. Es contra ella que el
  RNDC valida el SOAT, la RTM y la licencia [MAN pag. 12-13], asi que con
  multiparada manda la ultima parada, no la primera.

- **`calcularIcaPonderado(remesas)`** · _función_
  Calcula el factor de ICA del manifiesto a partir de las remesas.

  Cuando el manifiesto lleva varias remesas cargadas en municipios distintos y
  con factores distintos, el RNDC espera el promedio ponderado [MAN pag. 15].

  La ponderacion se hace por la parte del flete que corresponde a cada remesa.
  Si no se informa, se reparte proporcionalmente al peso, que es la
  aproximacion razonable cuando la empresa no desglosa el flete por cliente.

  OJO: la guia dice "promedio ponderado" sin precisar la base. Este calculo
  usa la participacion en el flete, que es la lectura natural del texto
  ("la suma en dinero de los valores de retencion... comparado con el valor a
  pagar"). Vale la pena confirmarlo con el contador la primera vez que salga
  un manifiesto multiparada con municipios de factores distintos.

- **`construirDatosRemesa(r)`** · _función_
  Diccionario de datos de Remesa Terrestre de Carga [REM pag. 46-50].

  Hay dos unidades de medida distintas, y es la parte que mas se presta a
  confusion [REM pag. 44]:
    - UNIDADMEDIDACAPACIDAD + CANTIDADCARGADA = unidad de TRANSPORTE, siempre
      en kilos. Sirve para el control de peso en carreteras y puentes.
    - UNIDADMEDIDAPRODUCTO + CANTIDADPRODUCTO = unidad COMERCIAL, la que el
      generador usa para facturar (kilos, unidades, metros cubicos...).

- **`construirDatosManifiesto(v, consecutivoManifiesto)`** · _función_
  Diccionario de datos del Manifiesto Electronico de Carga [MAN pag. 20].

  El manifiesto referencia las remesas por CONSECUTIVOREMESA (el consecutivo
  propio de la empresa, dentro del bloque <REMESASMAN>), no por el radicado
  que devuelve el RNDC.

- **`construirBloqueRemesasManifiesto(consecutivosRemesa)`** · _función_
  Bloque <REMESASMAN> que enlaza el manifiesto con sus remesas
  [MAN pag. 20, ejemplo XML]. El atributo procesoid="43" viene literal del
  ejemplo oficial.

- **`validarReglasRndc(v, consecutivoManifiesto, ahora)`** · _función_
  Reglas del RNDC que se pueden verificar localmente. Cada llamada rechazada
  cuesta tiempo en el despacho nocturno, y algunas cuentan contra cupos de la
  empresa (manifiestos tardios), asi que conviene atajarlas antes de enviar.

  Los ERROR detienen el envio. Los AVISO solo se registran: la operacion es
  valida pero tiene un costo administrativo que el despachador debe conocer.

- **`revisarExtremoRuta(p)`** · _función_
  Verifica un extremo de la ruta contra los sitios de las remesas [Manual 5.2.4].

  Bloquea si ninguna remesa carga (o descarga) en ese municipio. Si a algun
  tercero le falta el municipio no se puede afirmar que no calce: se avisa en
  vez de bloquear, porque el RNDC tiene su propio maestro de terceros.

- **`municipioOrigenDe(origenRuta, vacio1)`** · _función_
  Municipio de origen del manifiesto: donde empieza el trayecto en vacio si lo
  hay, y si no, el origen de la ruta [MANIFIESTO V7 pag. 9].

  `origenRuta` es el origen explicito de la plantilla principal. Antes salia
  del remitente de la primera remesa; ahora es un dato propio y editable, y
  validarReglasRndc verifica que calce con algun sitio de cargue.

- **`municipioDestinoDe(destinoRuta, vacio2)`** · _función_
  Municipio de destino: donde termina el trayecto en vacio final si lo hay, y
  si no, el destino de la ruta.

  `destinoRuta` es el destino explicito de la plantilla de la ULTIMA remesa:
  en multiparada el viaje termina donde descarga el ultimo cliente.

- **`construirDatosAnularCumplidoInicial(consecutivoRemesa, numManifiesto, motivo, observaciones)`** · _función_
  Proceso 54. Se hace mientras el manifiesto existe (pide su numero).

- **`construirDatosAnularManifiesto(numManifiesto, motivo, observaciones)`** · _función_
  Proceso 32. NUMMANIFIESTOCARGANUEVO solo aplica a reemplazos (R, T, G, C).

- **`construirDatosAnularRemesa(consecutivoRemesa, motivo, observaciones)`** · _función_
  Proceso 9. La remesa no puede estar ligada a un manifiesto vigente
  (ANR030): se anula despues del manifiesto.

- **`porcentajeTopeAnulaciones(expedidosMes)`** · _función_
  Tope de manifiestos anulados por mes, segun cuantos expidio la empresa ese
  mes [Manual RNDC 2026, 6.1.5, tabla 2]. Pasarlo exige una manifestacion
  expresa en el portal y se reporta a la Superintendencia.

- **`construirDatosCumplidoRemesa(d)`** · _función_
  Proceso 5 [Guia Cumplido de Remesa y Manifiesto V1, pag. 18].

- **`construirDatosCumplidoManifiesto(d)`** · _función_
  Proceso 6. Etiquetas: lista de variables del wstest del RNDC (proceso 6) y
  ejemplo de la Guia de Cumplido, pag. 19. Verificado en pruebas (2026-10-05,
  radicado 900000917): con fecha de entrega, retencion en la fuente y FOPAT
  correctos el cumplido normal pasa. Los ceros no se envian.

- **`valorFinalCumplido(d)`** · _función_
  Valor a pagar final del cumplido: el del manifiesto mas los adicionales y
  menos el descuento [Guia Cumplido 3.3 y 3.4].

- **`validarCumplidoRemesa(d, ahora)`** · _función_
  Revisiones locales antes de enviar el cumplido de una remesa, para que el
  error llegue en claro y no como codigo del RNDC. El RNDC valida ademas
  contra los tiempos del GPS (llegada y salida) y la velocidad maxima de
  90 km/h, que aqui no se conocen [Guia Cumplido 2.5; Manual RNDC 5.3.4].

- **`plazoCumplido(entrega, ahora)`** · _función_
  Plazo del cumplido contado desde la entrega (la cita de descargue, mientras
  no haya cumplido de remesa). No contempla festivos: sirve como alerta
  temprana, y por eso avisa un poco antes, nunca despues.

- **`radicadoDeDuplicado(errorCrudo)`** · _función_
  Cuando el cumplido ya existe en el RNDC (hecho en el portal, o un envio
  anterior que respondio tarde), el RNDC contesta "DUPLICADO:<radicado> ...",
  igual que con la remesa repetida (REM030, verificado en produccion el
  29/09). Ese radicado es el del cumplido que ya estaba.

### `src/rndc/client.ts`

> Cliente para consumir el Web Service SOAP del RNDC.
>
> El metodo documentado es 'AtenderMensajeRNDC', que recibe el XML armado en
> rndc/builders.ts como un unico parametro de texto.
>
> Antes de produccion:
> 1. Descarga y revisa el WSDL vigente (rndcws.mintransporte.gov.co:8080/ws).
> 2. Verifica que el nombre del metodo y sus parametros coincidan con el WSDL real.
> 3. Prueba primero con RNDC_SIMULAR=true para validar que el XML se arma bien.

- **`RndcError`** · _clase_
  Falla de comunicacion con el RNDC o envio bloqueado (no es un rechazo del documento).

- **`extraerCodigoError(mensaje)`** · _función_
  Extrae el codigo tipo REM112 / MAN006 del texto que devuelve el RNDC.

- **`explicarError(mensajeCrudo, procesoId)`** · _función_
  Convierte el error del RNDC en algo que el despachador pueda resolver solo.
  Si el codigo no esta en la tabla, se devuelve el mensaje original mas la ruta
  para buscarlo: es preferible a inventar una explicacion equivocada.

- **`decodificar(texto)`** · _función_
  Limpia el texto de una etiqueta de la respuesta: quita CDATA, decodifica
  las entidades XML (&amp;, &lt;, &#233;...) y recorta espacios.

- **`leerEtiqueta(xml, nombre)`** · _función_
  Lee el contenido de una etiqueta del XML de respuesta.

  Se hace a mano en vez de con una libreria porque la respuesta del RNDC es
  plana y no vale la pena una dependencia mas. Pero a diferencia de la version
  anterior, esta contempla lo que si aparece en respuestas reales: atributos en
  la etiqueta, prefijos de namespace, contenido en varias lineas y CDATA.

- **`leerEtiquetas(xml, nombre)`** · _función_
  Devuelve todas las ocurrencias: el RNDC puede reportar varios errores.

- **`esConsulta(xmlMensaje)`** · _función_
  true si el mensaje es de solo lectura: tipo 3 (consultar registros propios)
  o tipo 6 (consultar maestros especiales) [Guia Uso del Web Service V5,
  seccion 5]. Ninguno de los dos crea nada en el RNDC.

- **`esperar(ms)`** · _función_
  Pausa de 'ms' milisegundos (entre reintentos).

- **`RndcClient`** · _clase_
  Cliente SOAP del web service del RNDC.

  Un solo metodo publico, enviar(xml): manda el mensaje y devuelve el
  resultado ya interpretado (radicado o error). Tres protecciones:
  - soloConsultas: rechaza antes de salir cualquier mensaje que no sea
    consulta (tipo 3 o 6), para clientes que apuntan a produccion.
  - simular: no envia nada y responde un radicado SIMULADO (desarrollo).
  - Reintentos solo ante fallas de red, nunca ante un rechazo del RNDC.

  - **`RndcClient.constructor(config)`** · _método_
    Recibe la URL del WSDL, credenciales, modo simulacion, reintentos y soloConsultas.

  - **`RndcClient.enviar(xmlMensaje, procesoId)`** · _método_
    Envia un mensaje XML al RNDC y devuelve el resultado interpretado.

    Como funciona:
    1. Bloquea el envio si el cliente es solo de consultas y el mensaje no lo es.
    2. En simulacion responde un radicado ficticio sin conectarse.
    3. Crea el cliente SOAP desde el WSDL y llama AtenderMensajeRNDC con la
       parte "Request"; la respuesta viene en "return".
    4. Si falla la red, reintenta con espera creciente (2 s, 4 s...).
    5. Interpreta la respuesta con parsearRespuesta.
    Si todos los intentos fallan por red, lanza RndcError.

  - **`RndcClient.parsearRespuesta(xml, procesoId, consulta)`** · _método_
    Convierte el XML de respuesta en un ResultadoRndc.

    - Busca errores en ErrorMSG, ErrorMessage o error (las guias no documentan
      la etiqueta; se prueban las conocidas).
    - Consulta (tipo 3/6) sin error y con <documento>: exito sin radicado.
    - Sin radicado y sin error: se trata como FALLO ("no se pudo interpretar"),
      para no dar por expedido algo que quiza no lo esta.
    - Con error: extrae el codigo (MAN045, CRE111...) y una explicacion en
      espanol (explicarError).
    - Con radicado: exito, con MEC y codigo de seguridad QR si vienen.

### `src/rndc/conexion.ts`

> Credenciales y clientes del RNDC armados desde la configuracion, para no
> repetirlos en cada ruta. Tres clientes:
>
> - clienteRegistro: expide, cumple y anula (servidor del ambiente). Respeta
>   la simulacion (RNDC_SIMULAR).
> - clienteLectura: consultas de solo lectura (tipo 3/6) al mismo servidor.
>   soloConsultas bloquea cualquier mensaje que registre algo.
> - clienteSicetac: consultas de SICETAC al servidor de consultas
>   (config.rndc.consultasWsdlUrl), tambien solo lectura.
>
> Las lecturas no simulan por defecto (se usan solo cuando no hay simulacion);
> quien quiera respetar RNDC_SIMULAR pasa simular = config.rndc.simular.

- **`credencialesRndc()`** · _función_
  Usuario, clave y NIT de la empresa ante el RNDC.

- **`clienteRegistro()`** · _función_
  Cliente que registra documentos (expedir, cumplir, anular).

- **`clienteLectura(simular)`** · _función_
  Cliente de solo lectura contra el servidor del ambiente.

- **`clienteSicetac(simular)`** · _función_
  Cliente de solo lectura contra el servidor de consultas (SICETAC).

### `src/rndc/consultas.ts`

> Consultas de solo lectura al RNDC.
>
> Sirven para averiguar QUE EXISTE realmente en el ambiente al que estamos
> apuntando, antes de intentar expedir nada. Es especialmente util contra el
> ambiente de pruebas, que es una copia de produccion de una fecha pasada: un
> vehiculo o un tercero que diste de alta el mes pasado puede sencillamente no
> estar alli.
>
> A diferencia del registro (tipo de solicitud 1), las consultas usan el tipo 6
> y llevan un bloque <documento> con los filtros.

- **`construirXmlConsulta(credenciales, procesoId, variables, filtros)`** · _función_
  Arma el XML de una consulta (tipo 6).

  Formato segun el ejemplo de la guia de placa [Manual WebServicePlaca, pag. 3]:
  - <variables> es una lista de nombres separados por coma, en texto plano; no
    un elemento vacio por campo.
  - Los filtros van dentro de <documento> y su valor entre comillas sencillas:
    <PLACA>'TDM735'</PLACA>. Las comillas las pone esta funcion.

  @param variables Nombres de los campos que se quieren de vuelta.
  @param filtros   Criterios de busqueda (van dentro de <documento>), sin comillas.

- **`consultarPlaca(cliente, credenciales, placa)`** · _función_
  Consulta una placa en el RNA. El RNDC exige que la matricula este activa y
  que el vehiculo sea de servicio publico y modalidad de carga
  [MANIFIESTO V7 pag. 12].

- **`probarAcceso(cliente, credenciales, placaCualquiera)`** · _función_
  Prueba de acceso: manda una consulta trivial solo para ver si el usuario y la
  contrasena son validos y si el servidor responde.

  No hay un proceso documentado de "ping", asi que se reutiliza la consulta de
  placa con una placa cualquiera: si las credenciales estan mal, el RNDC lo
  dice antes de mirar el filtro.

- **`xmlDocumentoPropio(credenciales, procesoId, variables, filtroEtiqueta, filtroValor)`** · _función_
  XML de una consulta tipo 3 (documentos propios): pide las 'variables' del
  proceso indicado, filtrando por el NIT de la empresa y por un campo, con el
  valor entre comillas sencillas como exige el RNDC (sin ellas, RNDC027).

- **`consultarDocumentoPropio(cliente, credenciales, procesoId, variables, filtroEtiqueta, filtroValor)`** · _función_
  null = el RNDC dice que no existe (RNDC11). Cualquier otro error se lanza.

- **`numeroDe(v)`** · _función_
  Texto numerico de la respuesta -> number; vacio o ausente -> null.

- **`buscarManifiestoRadicado(cliente, credenciales, numero)`** · _función_
  El manifiesto con ese numero, si ya esta radicado en el RNDC para la empresa.

- **`buscarRemesaRadicada(cliente, credenciales, consecutivo)`** · _función_
  Radicado de la remesa con ese consecutivo, si ya esta en el RNDC.

- **`fechaHoraRndc(fecha, hora)`** · _función_
  "29/09/2026" + "14:13" en hora de Colombia (UTC-5).

- **`leerTiemposCumplidoRemesa(cliente, credenciales, consecutivo)`** · _función_
  Lee del RNDC el cumplido de una remesa (tipo 3, proceso 5): radicado, fecha
  de registro, kilos entregados y los seis tiempos (llegada, entrada y salida
  del cargue y del descargue), convertidos de "DD/MM/AAAA" + "HH:MM" (hora de
  Colombia) a Date. null si la remesa no esta cumplida.

- **`leerCumplidoInicial(cliente, credenciales, consecutivo)`** · _función_
  Lee el cumplido inicial del GPS de una remesa (tipo 3, proceso 45): llegada
  y salida del cargue y del descargue. Puede haber varios registros (cargue y
  descargue por separado): toma el primer valor no vacio de cada tiempo.
  null si el GPS no reporto nada.

- **`leerCumplidoManifiesto(cliente, credenciales, numero)`** · _función_
  Lee del RNDC el cumplido de un manifiesto (tipo 3, proceso 6): radicado,
  fecha de registro, retencion en la fuente y FOPAT. null si no esta cumplido
  (RNDC11). Se usa para adoptar cumplidos hechos en el portal.

- **`leerAnulacion(cliente, credenciales, procesoId, variables, filtro, valor, etiquetaMotivo)`** · _función_
  Consulta una anulacion por numero (tipo 3) y devuelve su radicado, fecha,
  motivo y observaciones; null si no existe (RNDC11).

- **`leerAnulacionManifiesto(cliente, credenciales, numero)`** · _función_
  Anulacion del manifiesto (proceso 32), si existe.

- **`leerAnulacionRemesa(cliente, credenciales, consecutivo)`** · _función_
  Anulacion de la remesa (proceso 9), si existe.

- **`leerAnulacionCumplidoInicial(cliente, credenciales, consecutivo)`** · _función_
  Anulacion del cumplido inicial de la remesa (proceso 54), si existe.

### `src/rndc/estampado.ts`

> Logo de la empresa sobre los PDF oficiales del RNDC.
>
> Decision de la empresa (2026-09-28): se puede superponer el logo en el
> manifiesto y en la remesa, siempre que el codigo QR quede visible, porque es
> lo que escanea la policia para verificar que el documento es el original del
> RNDC. Por eso el logo va en una zona fija que se midio sobre PDF oficiales
> reales (docs/Manifiesto DE ejemplo.pdf y docs/Remesa de ejemplo.pdf): el
> espacio en blanco entre los logos del Ministerio y el titulo. El QR del
> manifiesto esta en el extremo opuesto de la pagina.
>
> Nunca se tapa nada: si el PDF no tiene la orientacion esperada (el RNDC
> cambio el formato), no se estampa y se devuelve el original sin tocar.

- **`rutaLogo()`** · _función_
  Ruta del logo. Se puede cambiar con LOGO_EMPRESA en el .env.

- **`leerLogo()`** · _función_
  Lee el logo de la empresa una sola vez y lo guarda en memoria. Si no existe,
  lo avisa en consola y devuelve null (los PDF salen sin logo).

- **`estamparLogo(pdf, documento)`** · _función_
  Devuelve el PDF con el logo estampado en la primera pagina. Si no hay logo
  o la pagina no coincide con el formato esperado, devuelve el original.

- **`logoComoDataUri()`** · _función_
  El logo como data URI, para incrustarlo en documentos HTML (la remesa).

### `src/rndc/historialErrores.ts`

> Historial de los errores del RNDC al despachar (tabla rndc_errores).
>
> El viaje solo guarda el ultimo error, y lo borra cuando el reintento pasa:
> sin este historial no se sabe cuantas veces salio cada error ni con quien.
> Cada rechazo (o falla de conexion) de una remesa o del manifiesto deja una
> fila con la hora, el codigo, el mensaje, la placa, el conductor, el usuario
> y la ultima vez que ese conductor se registro en el RNDC desde SOFI. Cuando
> el viaje por fin queda confirmado, sus errores se marcan resueltos con esa
> hora (para ver cuanto tardo en pasar).
>
> Caso que lo motivo: el MAN246 ("la categoria de la licencia del conductor
> esta incorrecta") sale con los datos bien y pasa despues de abrir el
> conductor en el portal del RNDC y darle guardar sin cambiar nada.
>
> Guardar el historial nunca detiene un despacho: si falla, solo se anota en
> la consola del servidor.

- **`filaError(i)`** · _función_
  Arma la fila a guardar: el codigo sale del mensaje si no vino, y el mensaje se recorta.

- **`registrarErrorRndc(i)`** · _función_
  Guarda un error del RNDC. Nunca lanza: el despacho sigue igual si esto falla.

- **`marcarErroresResueltos(viajeId)`** · _función_
  El viaje quedo confirmado: sus errores pendientes se marcan resueltos ahora. Nunca lanza.

- **`iso(d)`** · _función_
  Fecha de MySQL (UTC) a ISO, o null.

- **`listarErroresRndc(limite)`** · _función_
  Los errores del historial, del mas reciente al mas viejo (hasta `limite`).

### `src/rndc/maestros.ts`

> Registro de los maestros en el RNDC desde la aplicacion: terceros (clientes,
> remitentes, destinatarios, propietarios y conductores) y vehiculos y
> remolques. Asi no hay que entrar al portal del RNDC para crearlos o
> actualizarlos.
>
> Procesos [Guia Uso del Web Service V5, pag. 9 y 12]:
> - 11: Crear o actualizar datos de Tercero.
> - 12: Crear o actualizar datos de Vehiculo (tambien remolques).
>
> Etiquetas: las del ejemplo de la guia (pag. 12) y SEGUNDOAPELLIDOIDTERCERO,
> verificadas en rndcpruebas el 2026-10-13 (el RNDC rechaza con "Error 13"
> cualquier etiqueta que no este en su diccionario, y estas las acepto).
>
> Lo que se vio en rndcpruebas ese dia:
> - Persona natural: obligatorios tipo y numero de identificacion, nombre,
>   direccion y municipio. El nombre lo toma el RNDC del registro oficial
>   (se mando "PRUEBA DE TERCERO" y quedo "JAIRO VESGA MARTINEZ").
> - NIT: ademas, codigo y nombre de sede (TER090, TER100). En personas
>   naturales la sede va en 0.
> - Vehiculo: obligatorio el peso vacio (VEH090: de 200 kg al peso bruto, de 3
>   a 5 digitos). La configuracion y la carroceria las toma del RUNT (se
>   mando 3S3/55 y 0 y quedo 54 y 7), por eso no se envian.
> - Remolque: la placa y, como al vehiculo, el peso vacio (en produccion lo
>   exige: VEH090). Se manda con la misma etiqueta PESOVEHICULOVACIO.
> - Telefono: es opcional, pero si se envia debe tener 10 digitos (fijo con
>   indicativo 60X o celular). Con el formato viejo de 7 digitos rechaza todo
>   el registro (TER190); por eso solo se envia si tiene 10 digitos.
> - Si todo es igual a lo que ya tiene, responde con error
>   "DUPLICADO:<radicado> ... VEH015 ... ya existe con todos los datos iguales":
>   se toma como "ya estaba al dia", no como fallo.
>
> La guia pide registrar solo cuando algo cambio (cada envio guarda historia
> en el RNDC): por eso el registro es una accion explicita del usuario.

- **`texto(v)`** · _función_
  Texto recortado; vacio, null o undefined -> undefined (la etiqueta no se envia).

- **`telefonoRndc(v)`** · _función_
  Telefono con solo digitos si tiene 10 (formato que acepta el RNDC); si no, undefined.

- **`variablesTercero(t)`** · _función_
  Variables del proceso 11 para un tercero del catalogo.

  - Sede: la del catalogo ("0" por defecto). Con NIT el RNDC exige ademas el
    nombre de la sede: el escrito, o el municipio, o el nombre del tercero.
  - Coordenadas: solo si estan (el RNDC verifica el GPS del cargue contra ellas).

- **`variablesConductor(c)`** · _función_
  Variables del proceso 11 para un conductor: en el RNDC es un tercero mas
  (persona natural, sede 0). La licencia la toma el RNDC del RUNT.

- **`pesoRndc(v)`** · _función_
  Peso en kg sin decimales; vacio -> undefined (la etiqueta no se envia).

- **`variablesVehiculo(v)`** · _función_
  Variables del proceso 12 para un vehiculo: placa, peso vacio (en kg, sin
  decimales) y tenedor si lo hay. Configuracion y carroceria no: el RNDC las
  toma del RUNT.

- **`variablesRemolque(r)`** · _función_
  Variables del proceso 12 para un remolque: la placa y su peso vacio.

- **`interpretarRegistro(r)`** · _función_
  Interpreta la respuesta del RNDC. "DUPLICADO:<radicado>" significa que ya
  tiene exactamente esos datos: es exito (nada que actualizar).

- **`MaestroNoEncontrado`** · _clase_
  Error de uso (registro inexistente): la ruta lo responde como 404.

- **`registrarMaestro(maestro, id)`** · _función_
  Registra (crea o actualiza) en el RNDC el tercero, conductor, vehiculo o
  remolque con ese id, con los datos que tiene hoy el catalogo. Guarda en la
  fila el radicado y la fecha, o el error del RNDC.

### `src/rndc/manifiesto-contingencia.ts`

> Manifiesto de contingencia: lo imprime la empresa cuando la plataforma del
> RNDC no deja expedir el manifiesto o no entrega su PDF, para que el carro no
> se quede sin documento mientras tanto.
>
> Replica la organizacion del manifiesto oficial (docs/Manifiesto DE
> ejemplo.pdf) con los mismos datos que se envian al RNDC (ver
> construirDatosManifiesto), pero SIN el codigo QR ni los logos del
> Ministerio, y con un aviso arriba y abajo de que es de contingencia. El
> viaje queda con alerta hasta que se imprime el oficial.
>
> HTML listo para imprimir, como la remesa (remesa-impresion.ts).

- **`escapar(valor)`** · _función_
  Texto seguro para el HTML (vacio para null/undefined).

- **`pesos(n)`** · _función_
  4,489,141.00, como en el manifiesto oficial.

- **`cientos(n)`** · _función_
  Numero de 0 a 999 en letras ("QUINIENTOS TREINTA Y NUEVE").

- **`enLetras(valor)`** · _función_
  Valor en letras como en el manifiesto oficial: "CUATRO MILLONES QUINIENTOS
  TREINTA Y NUEVE MIL SETENTA Y UNO PESOS". Pesos enteros.

- **`construirHtmlManifiestoContingencia(d)`** · _función_
  HTML imprimible del manifiesto de contingencia.

### `src/rndc/pdf.ts`

> Descarga del PDF del manifiesto.
>
> El RNDC entrega el PDF por un servicio APARTE del webservice SOAP: una API
> REST en otro puerto [GUIA DE MANIFIESTO V7, seccion 9].
>
> Peticion (POST al recurso /Rest/rndc):
> {
>   "acceso":    { "usuario": "...", "clave": "..." },
>   "solicitud": { "tipo": "21", "procesoid": "4" },
>   "documento": { "IngresoId": "<radicado>", "InformeId": "1",
>                  "formato": "Json", "Base64": "S" }
> }
>
> tipo 21   = consultar el PDF de un proceso
> procesoid 4 = manifiesto de carga
> IngresoId = numero de radicado que devolvio el RNDC al expedirlo
> InformeId = 1 (unico diseno por ahora)
> Base64 "S" devuelve el PDF como cadena base64 dentro de un JSON, que es lo
> aconsejado por la guia; con "N" el cuerpo de la respuesta es el PDF crudo.
>
> NOTA: el RNDC no expone un servicio equivalente para el PDF de la remesa. El
> Manual de Operacion General dice que la empresa de transporte "podra generar
> un documento en formato PDF" con los datos de la remesa radicada, bajo su
> responsabilidad. Es decir, ese lo tenemos que componer nosotros.

- **`RndcPdfError`** · _clase_
  Falla al descargar el PDF del manifiesto desde el RNDC.

- **`descargarPdfManifiesto(config, radicado, consecutivoParaNombre)`** · _función_
  Pide el PDF de un manifiesto ya radicado.

  @param radicado Numero de radicado (ingresoid) devuelto al expedir.

- **`descargarPdfProceso(config, procesoId, radicado, nombreArchivo)`** · _función_
  Descarga generica: tipo 21 = consultar el pdf de un proceso.

- **`pdfDePrueba(radicado)`** · _función_
  PDF de una sola pagina, generado a mano, para el modo simulacion.

### `src/rndc/remesa-impresion.ts`

> Representacion impresa de la remesa terrestre de carga.
>
> El RNDC genera un PDF oficial de la remesa solo desde su portal web; por
> webservice responde "RNDC12: El procesoid 3 no es correcto para generar el
> PDF" (verificado 2026-09-26). El Manual de Operacion General del RNDC
> (5.2.3, salidas de informacion) autoriza a la empresa de transporte a usar
> los datos de la remesa radicada y "bajo su responsabilidad" generar su
> propio documento.
>
> Esto es ese documento. Replica la organizacion y los campos de la remesa
> oficial que produce el portal (ejemplo en docs/Remesa de ejemplo.pdf), con
> el logo de la empresa, pero SIN los logos del Ministerio: la genera la
> empresa, no el RNDC. Lleva el numero de radicado (autorizacion) del RNDC
> para que se pueda verificar.
>
> Se entrega como HTML listo para imprimir: el navegador ya sabe imprimir y
> guardar como PDF, sin meter un motor de renderizado solo para esto.

- **`escapar(valor)`** · _función_
  Texto seguro para el HTML de la remesa: vacio para null/undefined/"" y
  caracteres especiales escapados.

- **`partesFecha(valor)`** · _función_
  AAAA/MM/DD y HH:MM en hora de Colombia, como en la remesa oficial.

- **`dia(valor)`** · _función_
  Columna DATE (sin hora): se lee el dia guardado, sin zona horaria.

- **`numero(valor)`** · _función_
  Numero con separador de miles colombiano (34.000); vacio si no hay valor.

- **`coordenadas(t)`** · _función_
  "Latitud: x  Longitud: y" de una sede, o vacio si no tiene coordenadas.

- **`texto(tabla, codigo)`** · _función_
  Nombre de un codigo segun su tabla; si no esta, "Codigo N" (nunca se
  inventa un nombre). Vacio si no hay codigo.

- **`construirHtmlRemesa(d)`** · _función_
  HTML imprimible de una remesa con el formato de la remesa oficial del RNDC:
  empresa y logo, numeros y radicado, remitente y destinatario con citas y
  tiempos pactados, mercancia (cantidad, peso, empaque, naturaleza),
  vehiculo y conductor, y poliza de carga. Si la unidad comercial es kilos y
  no hay cantidad, la cantidad es el peso (igual que al enviarla).

### `src/rndc/sicetac.ts`

> Consulta de valores de referencia SICETAC.
>
> Fuentes:
>  - "GUIA CONSULTA SICETAC PARA WEB SERVICE" (Ministerio de Transporte,
>    11/08/2025) -> estructura de la peticion y de la respuesta [SIC25]
>  - "Consulta de SiceTac desde RNDC" (agosto 2021) -> formula del valor
>    minimo y regla de los codigos de municipio [SIC21]
>
> Va por el mismo WSDL SOAP del resto del RNDC, con tipo 6 y procesoid 26.
>
> Para que sirve aqui: la respuesta trae, por cada ruta posible entre dos
> municipios, su identificador (`rutasid`), su descripcion (`via`), si es la
> estandar y su valor de movilizacion. Eso es exactamente lo que alimenta el
> desplegable de "Via a Utilizar" del manifiesto y el piso del flete.

- **`aCabeceraMunicipal(codigo)`** · _función_
  Los municipios de la consulta deben ser cabecera municipal: los ultimos tres
  digitos del codigo DIVIPOLA en 000 [SIC21].

  Importa porque nuestros terceros pueden estar en veredas o centros poblados,
  y con ese codigo SICETAC no devuelve nada. Para efectos de tarifa, la vereda
  cotiza como su cabecera.

- **`periodoDe(fecha)`** · _función_
  Periodo AñoMes de una fecha, en hora de Colombia.

- **`periodoAnterior(periodo, meses)`** · _función_
  Retrocede n meses sobre un periodo AñoMes.

- **`construirXmlSicetac(credenciales, filtros)`** · _función_
  XML de la consulta de SICETAC (tipo 6, proceso 26): periodo, configuracion,
  condicion de carga, origen, destino y unidad de transporte. Los valores van
  entre comillas sencillas dentro de la etiqueta, como en los ejemplos
  oficiales; los filtros vacios no se envian.

- **`aNumero(valor)`** · _función_
  Texto -> number; null si viene vacio o no es un numero valido.

- **`parsearRespuestaSicetac(xml)`** · _función_
  Parte la respuesta en bloques <documento> y lee cada uno.

  Es necesario leer por bloque y no con un buscador plano de etiquetas: la
  respuesta trae una fila por cada combinacion de ruta, tipo de carga y unidad
  de transporte, y mezclarlas daria valores de rutas distintas en una misma
  fila.

- **`calcularPisoSicetac(fila, horasPactadas)`** · _función_
  Valor minimo a pagar del viaje [SIC21]:

    valor movilizacion + (valor hora * horas pactadas de cargue, descargue y espera)

  El valor de movilizacion por si solo NO es el piso: si se compara el flete
  contra el, se subestima el minimo y el RNDC rechaza el manifiesto.

- **`horasPactadasTotales(tiempos)`** · _función_
  Horas pactadas totales, con los minutos convertidos a fraccion de hora.

- **`consultarSicetac(cliente, credenciales, filtros, mesesHaciaAtras)`** · _función_
  Consulta SICETAC con cache, para no chocar con el limite de consultas.

  Como funciona:
  1. Si la misma consulta respondio hace menos de 6 horas (en memoria), la reusa.
  2. Si no, consulta en vivo (consultarSicetacSinCache).
  3. Si SICETAC falla (casi siempre RNDC13 por el limite), usa la ultima
     respuesta buena guardada en la tabla sicetac_respuestas, marcando
     guardadoEn; si no hay ninguna, propaga el error.
  4. Cada respuesta con vias se guarda en memoria y en la tabla.

- **`consultarSicetacSinCache(cliente, credenciales, filtros, mesesHaciaAtras)`** · _función_
  Consulta SICETAC en vivo, retrocediendo de periodo si hace falta.

  La guia advierte que un mes puede no tener registros porque siguen
  aplicando los del anterior: si responde "documento no encontrado" (RNDC11)
  prueba el mes previo, hasta 'mesesHaciaAtras'. Cualquier otro error (por
  ejemplo RNDC13) se lanza: no es un mes vacio.

- **`normalizar(texto)`** · _función_
  Sin tildes, en minuscula y sin espacios sobrantes: "Granel Sólido" = "granel solido".

- **`esFilaVacia(f)`** · _función_
  Filas de vehiculo vacio: no son el piso de un viaje cargado.

- **`filasDeLaOperacion(filas, unidadTransporte, tipoCarga)`** · _función_
  Deja una sola fila por ruta: la de la operacion de la empresa (unidad de
  transporte y tipo de carga).

  SICETAC devuelve una fila por cada combinacion de ruta, tipo de carga y
  unidad de transporte, y cada una tiene un piso distinto.

  Se compara sin tildes: el RNDC responde "Granel Sólido" y la configuracion
  dice "Granel Solido". Antes la comparacion era exacta, nunca coincidia, y se
  caia a TODAS las filas quedandose con la mas barata: "Contenedor vacio",
  cuyo piso es mucho menor. El sistema mostraba ese piso, el flete lo pasaba
  y el RNDC rechazaba el manifiesto (MAN045).

  Si la combinacion exacta no existe, se descartan las filas de vehiculo vacio
  y se toma el piso MAS ALTO de las que quedan (primero las del mismo tipo de
  carga): con un piso de mas el flete pasa; con uno de menos, el RNDC rechaza.

- **`pisoSicetacEnVivo(cliente, credenciales, datos, mesesHaciaAtras)`** · _función_
  Piso de SICETAC de la via del viaje, consultado en el momento.

  Es lo que el RNDC va a exigir, asi que se usa justo antes de enviar. Si la
  via va vacia, el RNDC asigna la estandar: se toma esa. La consulta a veces
  responde RNDC13 y al repetirla funciona (visto el 2026-10-01 con los mismos
  datos, sobre todo con consultas muy seguidas), por eso se intenta otra vez
  tras una pausa antes de rendirse.

  Devuelve null si la via no aparece entre las de la ruta. Lanza si SICETAC
  no responde.

### `src/rndc/sincronizacion.ts`

> Sincronizacion automatica con el RNDC: el TMS refleja lo que de verdad hay
> en el RNDC, aunque se haya hecho en el portal.
>
> Que hace, con consultas de SOLO LECTURA (tipo 3) por rango de fechas:
> - Manifiestos (proceso 4) y remesas (3) expedidos en el portal: se crean como
>   viajes de origen PORTAL, para no perder el control de los consecutivos ni
>   el cuadro pagos. Si el numero ya existe en el TMS se completa su radicado.
> - Cumplidos de manifiesto (6) y de remesa (5): el viaje o la remesa pasa a
>   cumplido.
> - Anulaciones de manifiesto (32) y de remesa (9): pasa a anulado.
> - Cumplido inicial del GPS (45) y su anulacion (54): se guarda en la remesa,
>   para saber que hay que anularlo antes que el manifiesto.
>
> Todas las consultas, sus variables y el formato del rango (iniFECHAING /
> finFECHAING 'AAAA/MM/DD', fin no incluido) se verificaron en produccion el
> 2026-10-10 con manifiestos reales de la empresa.
>
> Cuando corre: al arrancar el servidor y cada 10 minutos sobre los ultimos
> dias; una vez al dia recorre todo desde RNDC_SINCRONIZAR_DESDE (por defecto
> 2026-09-01), mes por mes. Nunca toca un viaje que se esta enviando en ese
> momento (estados PENDIENTE, REINTENTANDO, ANULANDO o CUMPLIENDO).

- **`fechaIngresoRndc(texto)`** · _función_
  FECHAING del RNDC ("09/10/2026 10:08:12 p. m." o "1/10/2026 5:48:55 a. m.",
  hora de Colombia) -> Date. null si no tiene ese formato.

- **`fechaHoraCitaRndc(fecha, hora)`** · _función_
  "DD/MM/AAAA" y "HH:MM" en hora de Colombia -> Date. Sin hora: mediodia.

- **`fechaConsulta(d)`** · _función_
  Date -> "AAAA/MM/DD" (dia de Colombia), el formato del rango de las consultas.

- **`tramosMensuales(desde, hasta)`** · _función_
  Tramos de hasta un mes entre dos fechas: una consulta por tramo, para no pesar al RNDC.

- **`manifiestoSinLetra(numero)`** · _función_
  Numero de un manifiesto re-expedido sin su letra final: "00006579A" ->
  "00006579". Cuando un manifiesto se anula y se vuelve a expedir, el RNDC le
  agrega una letra y la remesa sigue con el numero original (verificado en
  produccion 2026-10-19: 00006549A, 00006579A y 00006670A llevan las remesas
  00006549, 00006579 y 00006670; los manifiestos sin letra estan anulados).
  null si el numero no termina en letra.

- **`partesConsecutivoRemesa(consecutivo)`** · _función_
  "00006692B" -> { base: "00006692", orden: 3 }: la remesa A es la 2, la B la 3.

- **`leerDocumentos(xml)`** · _función_
  Parte la respuesta en documentos: cada uno, sus etiquetas en minuscula -> valor.

- **`consultarRango(cliente, cred, procesoId, variables, desde, hasta)`** · _función_
  Documentos de un proceso registrados entre dos fechas (tipo 3, filtrado por
  el NIT de la empresa). "Documento no encontrado" (RNDC11) = ninguno.

- **`consultarTramos(cliente, cred, procesoId, variables, desde, hasta)`** · _función_
  Lo mismo por tramos mensuales, con una pausa corta entre consultas.

- **`num(v)`** · _función_
  Texto numerico del RNDC -> number; vacio o ausente -> null.

- **`q(sql, params)`** · _función_
  Ejecuta una consulta SQL y devuelve solo las filas (o el resultado del INSERT/UPDATE).

- **`idPor(tabla, campo, valor)`** · _función_
  Id del catalogo por un campo (placa, cedula) o null si no esta.

- **`crearViajePortal(m, remesas, resumen)`** · _función_
  Crea en el TMS un viaje expedido en el portal, con sus remesas.

- **`crearRemesaPortal(viajeId, r, resumen)`** · _función_
  Crea una remesa del portal ligada a su viaje (si su consecutivo no existe ya).

- **`viajeParaRemesa(base)`** · _función_
  Viaje al que va una remesa del portal: el manifiesto con su numero si esta
  vigente; si se anulo, el re-expedido con letra (00006579 -> 00006579A); si
  no hay otro, el anulado (como antes).

- **`reubicarRemesasDeReexpedidos(resumen)`** · _función_
  Remesas que quedaron en un manifiesto anulado cuando ya hay uno vigente
  re-expedido con letra (antes la sincronizacion las pegaba al anulado y el
  vigente quedaba sin remesas, fuera del cuadro pagos): pasan al vigente, con
  su fila del cuadro. No toca viajes que se estan enviando.

- **`viajePorManifiesto(numero)`** · _función_
  Viaje del TMS por numero de manifiesto, con la placa con que se expidio.

- **`remesaPorConsecutivo(consecutivo)`** · _función_
  Remesa del TMS por consecutivo, con el estado de su viaje.

- **`sincronizarRango(cliente, cred, desde, hasta)`** · _función_
  Trae del RNDC todo lo registrado entre dos fechas y lo refleja en el TMS.
  Ver la cabecera del modulo. Devuelve lo que cambio.

- **`buscarRemesasFaltantes(cliente, cred, resumen)`** · _función_
  Manifiestos vigentes sin ninguna remesa en el TMS (no salen en el cuadro
  pagos): se pide al RNDC (tipo 3, solo lectura) la remesa con el numero del
  manifiesto, o sin su letra si es re-expedido (00006549A -> 00006549). Pasa
  cuando la remesa se registro antes del rango que se sincroniza.

- **`crearViajeAnulado(a)`** · _función_
  Viaje anulado en el RNDC que el TMS no conocia. Solo se sabe lo que guarda
  la anulacion (numero, radicado, motivo, observacion y fecha): el RNDC ya no
  entrega los datos del manifiesto anulado.

- **`crearRemesaAnulada(viajeId, a)`** · _función_
  Remesa anulada en el RNDC que el TMS no conocia, ligada a su viaje.

- **`desdeCompleto()`** · _función_
  Fecha desde la que se recorre todo (RNDC_SINCRONIZAR_DESDE, por defecto 2026-09-01).

- **`sincronizarConRndc(opciones)`** · _función_
  Una sincronizacion: los ultimos DIAS_VENTANA_CORTA dias, o todo desde
  RNDC_SINCRONIZAR_DESDE si `completa` (o si hace mas de 24 h del ultimo
  barrido completo). No corre dos a la vez. Guarda el resultado en
  sincronizacion_rndc.

- **`estadoSincronizacion()`** · _función_
  Estado de la ultima sincronizacion, para mostrarlo en pantalla.

- **`iniciarSincronizacionAutomatica()`** · _función_
  Arranca la sincronizacion automatica: una al minuto de iniciar el servidor y
  luego cada MINUTOS_ENTRE_SINCRONIZACIONES. Los errores (por ejemplo, el RNDC
  caido) se registran y se reintenta en la siguiente vuelta.

### `src/roles.ts`

> Roles de los usuarios y lo que puede ver cada uno.
>
> - TOTAL: todo el aplicativo (hoy Principal y Admin), incluido aprobar el
>   reparto y cambiar participaciones, socios y fondos.
> - ADMINISTRATIVO: ve y edita todo menos el reparto de los socios (fondos,
>   reparto y cuentas de socios) y el cambio de roles (17/11/2026).
> - MYC: Transportes M&C. Ve todo (tambien todos los gastos) menos la
>   rentabilidad de los terceros y el cambio de roles (17/11/2026). Registra
>   y cambia los gastos y empleados de su empresa.
>
> Rentabilidad (23/11/2026): solo TOTAL y MYC. El estado de resultados de la
> empresa, el consolidado y la cascada de todos los carros, solo TOTAL; M&C
> solo la cuenta de sus vehiculos. Las administrativas entran a Cuentas
> conductores solo a registrar las cuentas de viaje (los gastos de los
> vehiculos), sin ver el producido ni el saldo del conductor.
>
> Que vehiculos ve cada rol lo dice vehiculos.empresa (LOPEZ o MYC) y
> vehiculos.visibleTodos (los que ven todos, como el Volvo XGJ-197).
> Sin dependencias de Express ni de la base: se prueba aparte (roles.test.ts).

- **`rolDe(r)`** · _función_
  Rol valido o el de menos permisos cuando no se reconoce.

- **`veRentabilidadEmpresa(rol)`** · _función_
  Ve el estado de resultados de la empresa, el consolidado y la cascada de todos los carros (solo el rol total).

- **`soloGastosConductores(rol)`** · _función_
  En Cuentas conductores solo registra las cuentas de viaje, sin ver el producido ni el saldo del conductor (administrativas).

- **`puede(rol, area)`** · _función_
  El rol tiene acceso a esa area.

- **`veCuentasDe(rol, v)`** · _función_
  El rol ve las cuentas (rentabilidad) de ese vehiculo: TOTAL y
  ADMINISTRATIVO todos; MYC los de la flota propia (Lopez y M&C) y los
  marcados para todos, no los de terceros.

- **`veRentabilidadTerceros(rol)`** · _función_
  El rol ve la rentabilidad de los viajes de terceros (M&C no).

- **`veVehiculo(rol, v)`** · _función_
  El rol ve ese vehiculo en lo operativo (perfil de vehiculos,
  preoperacional). Desde el 17/11/2026 todos los roles ven todos.

- **`placaClave(p)`** · _función_
  Placa comparable (sin guion ni espacios, en mayuscula).

- **`correosSiempreTotal()`** · _función_
  Las cuentas con acceso total siempre: la principal y las que se pongan en
  TMS_CORREOS_TOTAL (separadas por comas) en el .env del servidor. Los
  correos personales van ahi y no en el codigo.

### `src/routes/auth.ts`

> Rutas de sesion (/api/auth): login con limite de intentos, logout,
> "quien soy", cambio de clave y recuperacion de clave por codigo al correo.

- **`POST /login`** · _ruta HTTP_
  Inicio de sesion con email y contrasena. El mensaje de error es el mismo
  para email inexistente y clave errada: no revela que correos tienen cuenta.

- **`POST /logout`** · _ruta HTTP_
  POST /api/auth/logout: cierra la sesion del token de la cookie (si hay) y
  borra la cookie. Responde 204 sin cuerpo.

- **`GET /sesion`** · _ruta HTTP_
  Quien soy: lo usa el frontend al abrir para saber si hay sesion.

- **`PUT /preferencias`** · _ruta HTTP_
  Preferencias propias: por ahora el modo de la pantalla ('oscuro', 'claro' o 'auto' por la hora).

- **`GET /inicio`** · _ruta HTTP_
  Su inicio personalizado: { tarjetas } (null = usa el inicio de su rol).

- **`PUT /inicio`** · _ruta HTTP_
  Guarda su inicio personalizado ({ tarjetas: [{ id, x, y, w, h }] }).

- **`DELETE /inicio`** · _ruta HTTP_
  Vuelve al inicio de su rol.

- **`POST /cambiar-clave`** · _ruta HTTP_
  Cambiar la propia contrasena (obligatorio tras una clave temporal).

- **`POST /recuperar`** · _ruta HTTP_
  Paso 1: pedir un codigo. La respuesta es la MISMA exista o no el correo: no
  revela que cuentas existen. Tras 5 pedidos seguidos para el mismo correo,
  se bloquea un rato.

- **`POST /recuperar/confirmar`** · _ruta HTTP_
  Paso 2: con el codigo recibido, crear la contrasena nueva.

### `src/routes/catalogo.ts`

> Rutas del catalogo (/api/catalogo): vehiculos, remolques, conductores,
> terceros, empresas de monitoreo, municipios, vias y SICETAC, plantillas,
> tarifas por ruta, alertas de vencimiento y parametros de la empresa.
> Requieren sesion.

- **`responderEdicion(res, editar, extra)`** · _función_
  Corre una edicion y traduce los errores conocidos a respuestas claras:
  404 si no existe, 409 si choca con otro registro (placa/cedula/NIT
  repetidos) y 422 si un dato no tiene el formato esperado.

- **`soloPresentes(b, llaves)`** · _función_
  Copia del body solo las llaves que llegaron, para no pisar lo que no se edito.

- **`soloDigitos(v)`** · _función_
  Deja solo los digitos de un valor (NIT, cedula). null/undefined se conservan.

- **`mayusculas(v)`** · _función_
  Texto en mayuscula y sin espacios en los extremos (placas, categorias). null/undefined se conservan.

- **`GET /remolques`** · _ruta HTTP_
  GET /api/catalogo/remolques: todos los remolques.

- **`POST /remolques`** · _ruta HTTP_
  POST /api/catalogo/remolques: crea un remolque (placa en mayuscula). 201 con el creado.

- **`PUT /remolques/:id`** · _ruta HTTP_
  PUT /api/catalogo/remolques/:id: edita solo los campos enviados.

- **`ErrorGps`** · _clase_
  Link del GPS no valido: la ruta lo responde como 422.

- **`urlGps(valor)`** · _función_
  Link de una plataforma GPS: vacio -> null; solo http(s), para que nadie
  guarde un "javascript:..." que se ejecute al hacer clic. Lanza ErrorGps.

- **`guardarGpsVehiculo(id, b)`** · _función_
  Guarda los datos del GPS que vengan en el cuerpo (gpsUrl, gpsUsuario,
  gpsClave). gpsClave vacia o ausente no cambia la guardada; null la borra.

- **`guardarGpsO422(res, id, b)`** · _función_
  guardarGpsVehiculo respondiendo 422 si el link esta mal o falta la llave de
  cifrado. Devuelve false si ya respondio el error (la ruta debe terminar).

- **`GET /vehiculos/:id/gps`** · _ruta HTTP_
  GET /api/catalogo/vehiculos/:id/gps: link, usuario y clave (descifrada) de
  la plataforma GPS del vehiculo, para revisar a que hora salio del cargue
  mientras se despacha. Es la unica ruta que entrega la clave.

- **`GET /vehiculos`** · _ruta HTTP_
  GET /api/catalogo/vehiculos: vehiculos del catalogo (sin los eliminados).

- **`POST /vehiculos`** · _ruta HTTP_
  POST /api/catalogo/vehiculos: crea un vehiculo.

  El FOPAT por defecto sale de los parametros de la empresa. Si la placa
  existia y fue eliminada, se recupera con los datos nuevos en vez de fallar
  por placa repetida.

- **`DELETE /vehiculos/:id`** · _ruta HTTP_
  "Elimina" un vehiculo: borrado logico. Sale del catalogo, del despacho y de
  las alertas, pero se conserva para los viajes que ya lo usaron.

- **`PUT /vehiculos/:id`** · _ruta HTTP_
  Edicion completa de un vehiculo desde el catalogo.

  El titular del manifiesto (codTipoIdTenedor + numIdTenedor) es lo que viaja
  en CODIDTITULARMANIFIESTO / NUMIDTITULARMANIFIESTO [MANIFIESTO V7 pag. 11].
  En la flota propia la empresa usa la cedula del propietario y no su NIT,
  porque con la empresa como titular el RNDC exige valor a pagar 0 (MAN006).

- **`GET /conductores`** · _ruta HTTP_
  GET /api/catalogo/conductores: todos los conductores.

- **`POST /conductores`** · _ruta HTTP_
  POST /api/catalogo/conductores: crea un conductor (cedula por defecto). 201 con el creado.

- **`PUT /conductores/:id`** · _ruta HTTP_
  PUT /api/catalogo/conductores/:id: edita los campos enviados. La cedula
  queda solo con digitos, la categoria en mayuscula; cedula y nombre no pueden
  quedar vacios.

- **`GET /terceros`** · _ruta HTTP_
  GET /api/catalogo/terceros: clientes, remitentes y destinatarios.

- **`POST /terceros`** · _ruta HTTP_
  POST /api/catalogo/terceros: crea un cliente, remitente o destinatario.

  Las coordenadas se revisan contra las reglas del RNDC (6 decimales, dentro
  de Colombia) y el problema se devuelve como aviso (avisoCoordenada), sin
  rechazar el registro.

- **`PUT /terceros/:id`** · _ruta HTTP_
  PUT /api/catalogo/terceros/:id: edita los campos enviados. NIT y nombre
  obligatorios; el municipio debe ser un codigo DIVIPOLA de 8 digitos.

- **`POST /:maestro/:id/rndc`** · _ruta HTTP_
  POST /api/catalogo/:maestro/:id/rndc: crea o actualiza en el RNDC el
  tercero, conductor, vehiculo o remolque con los datos que tiene hoy el
  catalogo (procesos 11 y 12, ver src/rndc/maestros.ts). Responde
  { ok, radicado, yaEstabaIgual, error } y deja el resultado guardado en la fila.

- **`GET /rutas`** · _ruta HTTP_
  GET /api/catalogo/rutas: rutas guardadas (tabla en desuso).

- **`POST /rutas`** · _ruta HTTP_
  POST /api/catalogo/rutas: crea una ruta origen-destino (tabla en desuso).

- **`GET /municipios`** · _ruta HTTP_
  Para elegir la ruta de una plantilla por nombre y no por codigo. Puede venir
  vacio si aun no se importo el CSV de municipios.

- **`GET /monitoreo`** · _ruta HTTP_
  GET /api/catalogo/monitoreo: empresas de monitoreo de flota activas.

- **`POST /monitoreo`** · _ruta HTTP_
  POST /api/catalogo/monitoreo: registra (o reactiva) una empresa de
  monitoreo de flota con NIT (maximo 15 digitos) y nombre.

- **`PUT /monitoreo/:id`** · _ruta HTTP_
  PUT /api/catalogo/monitoreo/:id: cambia NIT y/o nombre de una empresa de monitoreo.

- **`DELETE /monitoreo/:id`** · _ruta HTTP_
  DELETE /api/catalogo/monitoreo/:id: desactiva la empresa de monitoreo (204).

- **`PUT /vehiculos/:id/monitoreo`** · _ruta HTTP_
  Fija el proveedor de GPS por defecto de un vehiculo.

- **`GET /vias/sicetac`** · _ruta HTTP_
  Vias consultadas en linea a SICETAC para un par de municipios.

  Devuelve tambien el piso tarifario de cada via, que es el dato que decide si
  el flete pactado es valido. Las vias se guardan en la tabla local para poder
  seguir despachando si el servicio del Ministerio no responde.

- **`GET /vias`** · _ruta HTTP_
  GET /api/catalogo/vias?origen=&destino=: vias guardadas de un par de
  municipios (codigos DIVIPOLA de 8 digitos), la estandar primero.

- **`POST /vias`** · _ruta HTTP_
  POST /api/catalogo/vias: guarda o actualiza una via (CODVIA) de un par
  origen-destino con su descripcion y, si se conoce, su valor SICETAC.

- **`GET /tarifas/rutas`** · _ruta HTTP_
  Rutas existentes con su rango de tarifas, para ver donde hay dispersion.

- **`GET /tarifas/previsualizar`** · _ruta HTTP_
  Plantillas afectadas por una ruta, para revisar ANTES de actualizar.

- **`PUT /tarifas`** · _ruta HTTP_
  Aplica la nueva tarifa a todas las plantillas de la ruta.

- **`GET /alertas`** · _ruta HTTP_
  El RNDC valida SOAT, tecnomecanica y licencia contra la fecha de descargue,
  no contra hoy: conviene ver lo que vence pronto y no solo lo vencido.

- **`datosFijosEmpresa()`** · _función_
  Poliza de carga, FOPAT y tarifa de retefuente. Cambian una vez al ano, asi
  que viven aqui y no en cada plantilla.
  nitEmpresa / nombreEmpresa / ambienteRndc vienen del .env y son de solo
  lectura: el catalogo los muestra (y usa el NIT para marcar los vehiculos
  cuyo titular es la propia empresa), pero no se editan desde la pantalla.

- **`GET /parametros`** · _ruta HTTP_
  GET /api/catalogo/parametros: parametros de la empresa, sus datos fijos
  (nombre, NIT) y el aviso de vigencia de la poliza de carga.

- **`PUT /parametros`** · _ruta HTTP_
  PUT /api/catalogo/parametros: guarda los parametros de la empresa. Solo
  cambian los campos que llegan: un guardado parcial no borra la poliza.

- **`GET /contrato-terceros`** · _ruta HTTP_
  GET /api/catalogo/contrato-terceros: la plantilla vigente del contrato de transporte con los terceros y sus marcadores.

- **`PUT /contrato-terceros`** · _ruta HTTP_
  PUT /api/catalogo/contrato-terceros { texto }: guarda una version nueva de la plantilla (los contratos ya mandados conservan la suya).

- **`GET /documentos-empresa`** · _ruta HTTP_
  GET /api/catalogo/documentos-empresa: documentos con vencimiento de Transportes Lopez y M&C.

- **`POST /documentos-empresa`** · _ruta HTTP_
  POST /api/catalogo/documentos-empresa: agrega uno ({ empresa, nombre, numero?, fechaVencimiento?, nota? }). Devuelve la lista.

- **`PUT /documentos-empresa/:id`** · _ruta HTTP_
  PUT /api/catalogo/documentos-empresa/:id: lo cambia (por ejemplo, la fecha al renovarlo). Devuelve la lista.

- **`DELETE /documentos-empresa/:id`** · _ruta HTTP_
  DELETE /api/catalogo/documentos-empresa/:id: lo borra (queda en la papelera). Devuelve la lista.

- **`GET /plantillas`** · _ruta HTTP_
  GET /api/catalogo/plantillas: plantillas activas con sus terceros.

- **`DELETE /plantillas/:id`** · _ruta HTTP_
  "Elimina" una plantilla (en realidad la desactiva: ver plantillas.desactivar
  en el repo). No se borra de verdad porque el historial de viajes y remesas
  la referencia por id.

- **`plantillaDesdeCuerpo(b)`** · _función_
  Convierte el cuerpo de la peticion en los datos de una plantilla.

  Lo comparten la creacion y la edicion, para que las dos normalicen igual.
  Devuelve un mensaje de error si falta algo sin lo cual no se puede
  despachar.

- **`POST /plantillas`** · _ruta HTTP_
  POST /api/catalogo/plantillas: valida el cuerpo (plantillaDesdeCuerpo) y
  crea la plantilla. 422 con el problema si algo no es valido.

- **`PUT /plantillas/:id`** · _ruta HTTP_
  Edita una plantilla.

  Lo que no venga en el cuerpo conserva su valor actual (se mezcla sobre la
  plantilla guardada), asi un cliente que mande solo algunos campos no borra
  el resto con los valores por defecto.

- **`GET /perfiles-vehiculos`** · _ruta HTTP_
  GET /api/catalogo/perfiles-vehiculos: perfil de los vehiculos que no son de terceros.

- **`GET /perfiles-vehiculos/:placa`** · _ruta HTTP_
  GET /api/catalogo/perfiles-vehiculos/:placa: perfil de un vehiculo (404 si es de un tercero o no existe).

### `src/routes/conductores.ts`

> Rutas del modulo Cuentas conductores (/api/conductores): matriz de fletes conductor,
> cuentas de viaje, prestamos y liquidacion de los conductores (ver
> src/conductores.ts). Solo el rol total y M&C; M&C solo su flota.

- **`empresaDe(req)`** · _función_
  M&C solo ve y cambia lo de su flota.

- **`usuario(req)`** · _función_
  Id del usuario de la sesion.

- **`soloGastos(req)`** · _función_
  Las administrativas solo registran las cuentas de viaje (sin producido ni saldo del conductor).

- **`sinPagoConductor(v)`** · _función_
  Un viaje sin lo que gana el conductor ni su saldo (para las administrativas).

- **`GET /fletes`** · _ruta HTTP_
  GET /api/conductores/fletes: la matriz de fletes conductor (cada tarifa de la empresa con su valor e historial).

- **`GET /fletes/sin-tarifa`** · _ruta HTTP_
  GET /api/conductores/fletes/sin-tarifa: viajes de los ultimos 90 dias sin tarifa (no salen en la matriz ni tienen producido conductor), por cliente.

- **`GET /liquidacion/:mes/cercanos`** · _ruta HTTP_
  GET /api/conductores/liquidacion/:mes/cercanos: viajes del cierre que se pueden traer a ese mes o que se sacaron de el.

- **`PUT /liquidacion/viajes/:id/mes`** · _ruta HTTP_
  PUT /api/conductores/liquidacion/viajes/:id/mes: pasa un viaje a la liquidacion de otro mes ({ mes, nota }; vacio = su mes).

- **`PUT /fletes`** · _ruta HTTP_
  PUT /api/conductores/fletes: guarda el flete conductor de una tarifa desde una fecha ({ tarifaFleteId, valor, tipo, desde }).

- **`DELETE /fletes/:id`** · _ruta HTTP_
  DELETE /api/conductores/fletes/:id: borra un valor de la matriz.

- **`POST /fletes/importar`** · _ruta HTTP_
  POST /api/conductores/fletes/importar: importa la matriz del Excel ({ filas, aplicar }); sin aplicar solo dice cuales encontro.

- **`GET /viajes`** · _ruta HTTP_
  GET /api/conductores/viajes?mes=AAAA-MM: viajes de la flota propia con su producido conductor y su cuenta de viaje.

- **`PUT /viajes/:id/cuenta`** · _ruta HTTP_
  PUT /api/conductores/viajes/:id/cuenta: guarda la cuenta de viaje (conceptos, ACPM, producido a mano, nota).

- **`POST /viajes/:id/transferencias`** · _ruta HTTP_
  POST /api/conductores/viajes/:id/transferencias: transferencia del gerente para completar el anticipo ({ fecha, valor, nota }).

- **`DELETE /viajes/transferencias/:id`** · _ruta HTTP_
  DELETE /api/conductores/viajes/transferencias/:id: borra una transferencia del gerente.

- **`DELETE /viajes/:id/cuenta`** · _ruta HTTP_
  DELETE /api/conductores/viajes/:id/cuenta: borra la cuenta de viaje y su gasto del libro.

- **`GET /prestamos`** · _ruta HTTP_
  GET /api/conductores/prestamos: prestamos con su saldo y lo descontado por mes.

- **`POST /prestamos`** · _ruta HTTP_
  POST /api/conductores/prestamos: registra un prestamo ({ empleadoId, fecha, monto, cuota?, nota? }).

- **`PUT /prestamos/:id`** · _ruta HTTP_
  PUT /api/conductores/prestamos/:id: cambia un prestamo.

- **`DELETE /prestamos/:id`** · _ruta HTTP_
  DELETE /api/conductores/prestamos/:id: borra un prestamo.

- **`PUT /prestamos/:id/descuento`** · _ruta HTTP_
  PUT /api/conductores/prestamos/:id/descuento: lo que se descuenta en un mes ({ mes, valor }; vacio = no se descuenta).

- **`GET /liquidacion`** · _ruta HTTP_
  GET /api/conductores/liquidacion?mes=AAAA-MM: liquidacion de cada conductor en el mes.

- **`PUT /liquidacion/:empleadoId/:mes/pago`** · _ruta HTTP_
  PUT /api/conductores/liquidacion/:empleadoId/:mes/pago: liquida al conductor ({ fechaPago }; por carro: { vehiculoId, conPrestamos }).

- **`DELETE /liquidacion/:empleadoId/:mes/pago`** · _ruta HTTP_
  DELETE /api/conductores/liquidacion/:empleadoId/:mes/pago: quita la liquidacion (?vehiculoId= la de ese carro).

### `src/routes/control.ts`

> Rutas de Control interno (/api/control): la bitacora de cambios, el
> historial de un registro y la papelera (ver src/bitacora.ts). Solo el rol
> de acceso total (area CONTROL).

- **`GET /estado`** · _ruta HTTP_
  GET /api/control/estado: si la bitacora esta activa (o por que no).

- **`GET /bitacora`** · _ruta HTTP_
  GET /api/control/bitacora?tabla&registroId&usuarioId&accion&desde&hasta&limite: los cambios, los mas recientes primero.

- **`GET /historial/:tabla/:id`** · _ruta HTTP_
  GET /api/control/historial/:tabla/:id: los cambios de un registro y de lo que cuelga de el.

- **`GET /papelera`** · _ruta HTTP_
  GET /api/control/papelera?tabla&usuarioId&desde&hasta: lo borrado, lo mas reciente primero.

- **`POST /papelera/:id/restaurar`** · _ruta HTTP_
  POST /api/control/papelera/:id/restaurar: vuelve a crear un registro borrado (solo las tablas simples).

### `src/routes/cuadro.ts`

- **`responder(res, fn)`** · _función_
  Errores de validacion (ErrorCuadro) como 422 con su mensaje; lo demas sigue
  al manejador general. Tambien lo usan las rutas de seguimiento.

- **`GET /`** · _ruta HTTP_
  GET /api/cuadro: todos los viajes del cuadro (sincroniza antes los manifiestos).

- **`GET /bombas`** · _ruta HTTP_
  GET /api/cuadro/bombas: catalogo de bombas aliadas.

- **`POST /bombas`** · _ruta HTTP_
  POST /api/cuadro/bombas: crea una bomba ({ nombre, ciudad }). Devuelve su id.

- **`PUT /bombas/:bombaId`** · _ruta HTTP_
  PUT /api/cuadro/bombas/:bombaId: cambia nombre, ciudad o activa; devuelve la lista.

- **`GET /anticipos`** · _ruta HTTP_
  GET /api/cuadro/anticipos: todos los tramos de anticipo (ida y vuelta), lo mas reciente primero.

- **`POST /anticipos/importar/previa`** · _ruta HTTP_
  POST /api/cuadro/anticipos/importar/previa: propone el viaje de cada fila del
  Excel de anticipos ({ filas }). No guarda nada.

- **`POST /anticipos/importar`** · _ruta HTTP_
  POST /api/cuadro/anticipos/importar: carga las filas confirmadas ({ filas: [{ ...fila, viajeId }] }).

- **`POST /pagos/importar/previa`** · _ruta HTTP_
  POST /api/cuadro/pagos/importar/previa: propone que hacer con cada fila del
  Excel de pagos de meses anteriores ({ filas }). No guarda nada. Solo el rol total.

- **`POST /pagos/importar`** · _ruta HTTP_
  POST /api/cuadro/pagos/importar: crea y completa los viajes confirmados ({ filas: [{ ...propuesta, accion }] }). Solo el rol total.

- **`GET /anticipos/revisar`** · _ruta HTTP_
  GET /api/cuadro/anticipos/revisar: anticipos que probablemente estan en el
  viaje equivocado (vueltas viejas o lejanas, vueltas sin ida, viajes con
  varios anticipos, posibles duplicados), con los viajes propuestos.

- **`POST /anticipos/revisar/ok`** · _ruta HTTP_
  POST /api/cuadro/anticipos/revisar/ok: marca un caso "esta bien asi" ({ clave }). Devuelve los casos.

- **`GET /anticipos/resumen`** · _ruta HTTP_
  GET /api/cuadro/anticipos/resumen: deuda, pagado, abonado por el socio, pendiente y cupo con la bomba.

- **`PUT /anticipos/parametros`** · _ruta HTTP_
  PUT /api/cuadro/anticipos/parametros: cupo de credito con la bomba y precio
  por galon sugerido ({ cupoBomba, precioGalonBomba }).
  Va antes de /anticipos/:anticipoId para que "parametros" no se tome como id.

- **`GET /anticipos/descuentos-galon`** · _ruta HTTP_
  GET /api/cuadro/anticipos/descuentos-galon?fecha=: descuento por galon de cada bomba vigente en esa fecha (hoy si no se da).

- **`PUT /anticipos/descuentos-galon`** · _ruta HTTP_
  PUT /api/cuadro/anticipos/descuentos-galon: descuento por galon de las bombas
  desde una fecha ({ vigenteDesde?, descuentos: [{ bombaId, descuentoGalon }] }).

- **`POST /anticipos/juntar`** · _ruta HTTP_
  POST /api/cuadro/anticipos/juntar: junta dos tanqueos de la misma placa como
  ida y vuelta ({ ida, vuelta }: ids de tanqueo). Devuelve el cuadro.

- **`POST /anticipos/separar/:tanqueoId`** · _ruta HTTP_
  POST /api/cuadro/anticipos/separar/:tanqueoId: separa la vuelta de un tanqueo de ida y vuelta.

- **`GET /relaciones-bomba`** · _ruta HTTP_
  GET /api/cuadro/relaciones-bomba: facturas (relaciones de vales) de la bomba ya cruzadas.

- **`POST /relaciones-bomba/previa`** · _ruta HTTP_
  POST /api/cuadro/relaciones-bomba/previa: propone el tanqueo de cada vale ({ numero, vales }). No guarda.

- **`POST /relaciones-bomba`** · _ruta HTTP_
  POST /api/cuadro/relaciones-bomba: guarda la relacion y cruza los tanqueos ({ numero, fecha, nota, vales }).

- **`PUT /relaciones-bomba/:relacionId/pago`** · _ruta HTTP_
  PUT /api/cuadro/relaciones-bomba/:relacionId/pago: fecha de pago de la factura ({ fechaPago }; vacia la quita).

- **`PUT /relaciones-bomba/:relacionId/vencimiento`** · _ruta HTTP_
  PUT /api/cuadro/relaciones-bomba/:relacionId/vencimiento: fecha de vencimiento de la factura ({ fechaVencimiento }).

- **`GET /reportes/bomba`** · _ruta HTTP_
  GET /api/cuadro/reportes/bomba?desde=AAAA-MM-DD&hasta=AAAA-MM-DD: estado de
  cuenta con la bomba (deuda al inicio, prestamos, abonos de los socios,
  pagos de la empresa, deuda al final) y lo prestado por mes, bomba y empresa.

- **`GET /pagos-bomba`** · _ruta HTTP_
  GET /api/cuadro/pagos-bomba: pagos a la bomba (facturas de la quincena menos abonos de los socios).

- **`POST /pagos-bomba`** · _ruta HTTP_
  POST /api/cuadro/pagos-bomba: registra el pago ({ relaciones, abonos, fecha, referencia }). Devuelve los pagos.

- **`DELETE /pagos-bomba/:pagoId`** · _ruta HTTP_
  DELETE /api/cuadro/pagos-bomba/:pagoId: deshace un pago a la bomba.

- **`DELETE /relaciones-bomba/:relacionId`** · _ruta HTTP_
  DELETE /api/cuadro/relaciones-bomba/:relacionId: borra la relacion y deshace el cruce.

- **`GET /abonos-socio`** · _ruta HTTP_
  GET /api/cuadro/abonos-socio: abonos del socio a la bomba, con sus viajes.

- **`POST /abonos-socio`** · _ruta HTTP_
  POST /api/cuadro/abonos-socio: registra un abono ({ socio, fecha, nota, viajes: [{ cuadroViajeId, valor }] }).

- **`PUT /abonos-socio/:abonoId/cruce`** · _ruta HTTP_
  PUT /api/cuadro/abonos-socio/:abonoId/cruce: lo marca cruzado o por cruzar ({ cruzado, fecha }). Devuelve los abonos.

- **`DELETE /abonos-socio/:abonoId`** · _ruta HTTP_
  DELETE /api/cuadro/abonos-socio/:abonoId: borra un abono.

- **`PUT /anticipos/:anticipoId`** · _ruta HTTP_
  PUT /api/cuadro/anticipos/:anticipoId: fecha de pago, nota, viaje o datos del cruce (galones, precio y descuento: recalcula el combustible) de un tramo.

- **`DELETE /anticipos/:anticipoId`** · _ruta HTTP_
  DELETE /api/cuadro/anticipos/:anticipoId: borra un tramo de anticipo desde
  el cuadro de anticipos (por ejemplo, uno mal creado). Como el Cuadro pagos
  y la Rentabilidad suman los anticipos de esta tabla, tambien sale de alli.
  Si es la ida, se va con ella la vuelta que aun no tiene viaje.

- **`PUT /tanqueos/:tanqueoId`** · _ruta HTTP_
  PUT /api/cuadro/tanqueos/:tanqueoId: factura de la bomba (numero, fecha) o la bomba del tanqueo.

- **`GET /tarifas`** · _ruta HTTP_
  GET /api/cuadro/tarifas: la matriz de fletes.

- **`PUT /tarifas`** · _ruta HTTP_
  PUT /api/cuadro/tarifas: reemplaza la matriz completa con la importada del
  Excel ({ tarifas: [{ nombre, razonSocial, valor, tipo, pesoMinimoKg, observaciones }] }).

- **`POST /tarifas`** · _ruta HTTP_
  POST /api/cuadro/tarifas: agrega una tarifa a la matriz ({ nombre, razonSocial, valor, tipo, ... }).

- **`PUT /tarifas/:tarifaId`** · _ruta HTTP_
  PUT /api/cuadro/tarifas/:tarifaId: cambia una tarifa y la devuelve (404 si no existe).

- **`puedeCambiarAcordado(req)`** · _función_
  El valor acordado (acuerdos de excedente) lo cambian el rol total y el administrativo.

- **`PUT /tarifas/:tarifaId/vigencias`** · _ruta HTTP_
  PUT /api/cuadro/tarifas/:tarifaId/vigencias: agrega (o corrige, misma fecha) un
  valor de la tarifa desde una fecha ({ desde, valor, valorAcordado?, tipoAcordado? }).
  Devuelve la matriz. Ver src/tarifasVigencias.ts.

- **`DELETE /tarifas/:tarifaId/vigencias/:id`** · _ruta HTTP_
  DELETE /api/cuadro/tarifas/:tarifaId/vigencias/:id: borra un valor (rige el anterior). Devuelve la matriz.

- **`GET /tarifas/:tarifaId/recalculo`** · _ruta HTTP_
  GET /api/cuadro/tarifas/:tarifaId/recalculo: viajes de la tarifa con un flete distinto al de la vigencia de su fecha.

- **`POST /tarifas/:tarifaId/recalculo`** · _ruta HTTP_
  POST /api/cuadro/tarifas/:tarifaId/recalculo: pone en esos viajes ({ ids }) el flete de su vigencia (no los facturados).

- **`POST /por-facturar/:id/quitar`** · _ruta HTTP_
  POST /api/cuadro/por-facturar/:id/quitar: quita el viaje del envio a facturacion ({ motivo }); no se factura.

- **`DELETE /por-facturar/:id/quitar`** · _ruta HTTP_
  DELETE /api/cuadro/por-facturar/:id/quitar: devuelve el viaje al envio a facturacion.

- **`GET /por-facturar`** · _ruta HTTP_
  GET /api/cuadro/por-facturar: viajes listos para facturar (y los ya enviados sin fecha de factura), y los quitados del envio.

- **`POST /enviar-facturacion`** · _ruta HTTP_
  POST /api/cuadro/enviar-facturacion: guarda en cada viaje lo que va en el
  cuadro de la contadora ({ filas: [{ id, tarifaFleteId, tipo, valorTon,
  pesoFacturadoKg, total, remision, notaFactura, facturaNumero }] }).

- **`POST /facturar`** · _ruta HTTP_
  Asigna una misma factura a varios viajes.

- **`GET /:id`** · _ruta HTTP_
  GET /api/cuadro/:id: un viaje con sus anticipos y notas (404 si no existe).

- **`POST /`** · _ruta HTTP_
  POST /api/cuadro: crea un viaje sin manifiesto (urbano o planillado por el
  cliente). Placa, empresa y fecha obligatorias. Devuelve el viaje creado.

- **`PUT /:id`** · _ruta HTTP_
  PUT /api/cuadro/:id: guarda los campos enviados (papeles, flete, factura,
  pagos...) y devuelve el viaje actualizado.

- **`POST /:id/confirmar-flete`** · _ruta HTTP_
  POST /api/cuadro/:id/confirmar-flete: deja como revisado el flete que puso SOFI (no cambia el valor).

- **`POST /:id/unir`** · _ruta HTTP_
  POST /api/cuadro/:id/unir: une un viaje anulado con su reemplazo ({ nuevaId }),
  lo que sugiere el detalle del anulado. Devuelve el viaje que queda.

- **`POST /:id/tarifa`** · _ruta HTTP_
  POST /api/cuadro/:id/tarifa: pone el flete de una tarifa de la matriz
  elegida a mano ({ tarifaFleteId }) y devuelve el viaje actualizado.

- **`DELETE /:id`** · _ruta HTTP_
  DELETE /api/cuadro/:id: borra un viaje creado a mano. Los que tienen
  manifiesto no se borran aqui (409): se anulan desde Viajes.

- **`POST /:id/revision`** · _ruta HTTP_
  POST /api/cuadro/:id/revision: marca o quita la revision de CONTABILIDAD o
  GERENCIA ({ quien, revisado, fecha? }), con el usuario y la hora. Con
  fecha ("AAAA-MM-DD") queda revisado ese dia (o se le cambia la fecha).

- **`POST /:id/notas`** · _ruta HTTP_
  POST /api/cuadro/:id/notas: agrega una nota ({ texto }) con su autor.

- **`DELETE /:id/notas/:notaId`** · _ruta HTTP_
  DELETE /api/cuadro/:id/notas/:notaId: borra una nota.

- **`POST /:id/anticipos/revisar`** · _ruta HTTP_
  POST /api/cuadro/:id/anticipos/revisar: avisos si el anticipo se repite con
  los de la misma placa ese dia (mismo valor, o suma de otros). No guarda.

- **`POST /:id/anticipos`** · _ruta HTTP_
  POST /api/cuadro/:id/anticipos: registra un anticipo de bomba
  ({ bombaId, valor, fecha, fechaPago?, nota? }).

- **`PUT /:id/anticipos/:anticipoId`** · _ruta HTTP_
  PUT /api/cuadro/:id/anticipos/:anticipoId: cambia la fecha de pago a la
  bomba y/o la nota del anticipo.

- **`DELETE /:id/anticipos/:anticipoId`** · _ruta HTTP_
  DELETE /api/cuadro/:id/anticipos/:anticipoId: quita un anticipo.

### `src/routes/cuentasPagar.ts`

- **`exigirEmpresa(req, empresa)`** · _función_
  M&C solo registra y paga en su empresa.

- **`exigirFactura(req, id)`** · _función_
  La factura existe y el usuario la puede cambiar.

- **`GET /opciones`** · _ruta HTTP_
  GET /api/cuentas-pagar/opciones: conceptos de retencion y proveedores.

- **`GET /facturas`** · _ruta HTTP_
  GET /api/cuentas-pagar/facturas: todas las facturas de proveedor con su saldo y pagos.

- **`POST /facturas`** · _ruta HTTP_
  POST /api/cuentas-pagar/facturas: registra una factura y su gasto
  ({ empresa, proveedorId, numero, fecha, vencimiento?, conceptoId?, subtotal, iva,
  retencionesManual?, retefuente?, reteiva?, reteica?, descripcion, categoria, destinos,
  forma?, causaDesde?, causaCuotas?, periodicidad?, soporteUrl?, pagoContado? }).

- **`PUT /facturas/:id`** · _ruta HTTP_
  PUT /api/cuentas-pagar/facturas/:id: cambia la factura y su gasto.

- **`DELETE /facturas/:id`** · _ruta HTTP_
  DELETE /api/cuentas-pagar/facturas/:id: anula una factura sin pagos y su gasto.

- **`DELETE /facturas/:id/eliminar`** · _ruta HTTP_
  DELETE /api/cuentas-pagar/facturas/:id/eliminar: elimina la factura del todo, con su gasto y sus pagos (mes abierto).

- **`GET /pagos`** · _ruta HTTP_
  GET /api/cuentas-pagar/pagos: pagos a proveedores con las facturas que abonaron.

- **`POST /pagos`** · _ruta HTTP_
  POST /api/cuentas-pagar/pagos: registra un pago ({ empresa, proveedorId, fecha, forma, referencia?, nota?, aplicaciones? o valor }).

- **`PUT /pagos/:id`** · _ruta HTTP_
  PUT /api/cuentas-pagar/pagos/:id: corrige un pago ({ fecha, forma, referencia?, nota?, aplicaciones }); empresa y proveedor no cambian.

- **`DELETE /pagos/:id`** · _ruta HTTP_
  DELETE /api/cuentas-pagar/pagos/:id: anula un pago (sus facturas vuelven a quedar con saldo).

- **`POST /proveedores`** · _ruta HTTP_
  POST /api/cuentas-pagar/proveedores: crea un proveedor.

- **`PUT /proveedores/:id`** · _ruta HTTP_
  PUT /api/cuentas-pagar/proveedores/:id: cambia un proveedor.

- **`exigirConceptos(req)`** · _función_
  Los conceptos de retencion no los cambia M&C.

- **`POST /conceptos`** · _ruta HTTP_
  POST /api/cuentas-pagar/conceptos: crea un concepto de retencion.

- **`PUT /conceptos/:id`** · _ruta HTTP_
  PUT /api/cuentas-pagar/conceptos/:id: cambia un concepto (las facturas ya registradas no cambian).

### `src/routes/despacho.ts`

> Rutas del despacho (/api/despacho): todo lo que se hace con el RNDC.
>
> - Despachar: valida, expide las remesas (proceso 3) y el manifiesto (4).
> - Reintentar un viaje fallido y adoptar documentos que ya existian
>   (DUPLICADO o expedidos en el portal).
> - Anular: cumplido inicial (54), manifiesto (32) y remesas (9).
> - Cumplir remesas (5) con los tiempos del GPS (45), anular su cumplido (28)
>   y cumplir el manifiesto (6) con el piso SICETAC del cumplido.
> - Consultas: historial, consecutivos, detalle, datos enviados, FOPAT.
> - Documentos: PDF del manifiesto y remesa imprimible.
> Requieren sesion.

- **`validarDocumentos(vehiculo, conductor, conductor2, ultimoDescargue)`** · _función_
  Vigencia de documentos. El RNDC compara contra la fecha mas alta de cita de
  DESCARGUE de las remesas del manifiesto, no contra el dia de hoy
  [MANIFIESTO V7 pag. 12-13]. Con multiparada eso significa la ultima parada.

- **`validarPisoSicetac(datos)`** · _función_
  Piso de SICETAC antes de enviar: el flete debe ser igual o mayor al costo
  eficiente de la via, o el RNDC rechaza el manifiesto (MAN045).

  Se consulta SICETAC EN EL MOMENTO, con la misma configuracion, ruta, via y
  horas pactadas del viaje: es el valor que va a exigir el RNDC. Antes se usaba
  el ultimo valor guardado, que podia estar desactualizado o mal filtrado, y
  dejaba pasar fletes que el RNDC rechazaba DESPUES de crear la remesa.

  Si SICETAC no responde, se usa el valor guardado y se avisa que no se pudo
  verificar en vivo: es peor no poder despachar que despachar con la duda, y
  el RNDC tiene la ultima palabra.

- **`sinVacios(datos)`** · _función_
  Quita los campos vacios: el XML tampoco los lleva.

- **`armarDatosRndc(viaje, filas, datosViaje, datosRemesas, consecutivoManifiesto, rutaBase)`** · _función_
  Todos los datos del manifiesto y de cada remesa tal como van al RNDC (mismas
  funciones que arman el XML), mas la via elegida con su piso de SICETAC. Si
  algun bloque no se puede armar, se informa el motivo en vez de fallar.

- **`horasPactadasDe(p)`** · _función_
  Horas pactadas totales (cargue + descargue) de unos tiempos pactados.

- **`mensajesDe(problemas, gravedad)`** · _función_
  Mensajes de los problemas de validacion de una gravedad (ERROR o AVISO).

- **`aTerceroRndc(t)`** · _función_
  Tercero de la plantilla -> los datos que necesita el RNDC (tipo y numero de
  identificacion, sede, nombre, municipio y coordenadas).

- **`aDatosRemesa(fila, plantilla)`** · _función_
  Arma los datos de una remesa a partir de su plantilla y sus datos variables.

- **`POST /`** · _ruta HTTP_
  El "boton unico" del despacho.

  Recibe el vehiculo, el conductor y una lista de remesas (una por cada cliente
  o parada), crea las remesas en el RNDC y luego el manifiesto que las agrupa.

- **`resumenParcial(creadas, fallida, detalle)`** · _función_
  Mensaje de error cuando el viaje quedo a medias: unas remesas creadas en el
  RNDC y otras no. Decirlo explicitamente evita que alguien reintente el viaje
  completo y duplique las que ya pasaron.

- **`procesarViaje(viajeId, opciones)`** · _función_
  Valida y envia al RNDC lo que le falte a un viaje ya guardado.

  La usan el despacho y el reintento. Lee todo de la base (viaje, remesas,
  plantillas, vehiculo, conductor...), asi que lo corregido en el catalogo
  antes de reintentar se toma en cuenta.

  Las remesas que ya estan CREADA en el RNDC no se reenvian: se reutilizan en
  el manifiesto. Reenviarlas duplicaria el documento, y el manifiesto acepta
  remesas activas (ni cumplidas ni anuladas) [MANIFIESTO V7, validaciones de
  REMESASMAN].

- **`POST /remesas/:remesaId/usar-existente`** · _ruta HTTP_
  "Ya existe" en el RNDC: la remesa o el manifiesto quedaron creados en un
  intento anterior aunque aqui figure el error (por ejemplo, se perdio la
  respuesta). El RNDC lo dice con "DUPLICADO:<radicado>".

  No se adopta solo: el numero repetido tambien puede ser de OTRO documento
  (asi paso con la remesa 00006728, expedida desde el portal). La persona
  confirma que es el mismo y entonces se toma ese radicado. Solo se acepta el
  radicado que el propio RNDC informo en el error.

- **`POST /:id/usar-manifiesto-existente`** · _ruta HTTP_
  POST /api/despacho/:id/usar-manifiesto-existente: adopta un manifiesto que
  el RNDC reporto como existente ("DUPLICADO:<radicado>").

  Solo para viajes en MANIFIESTO_ERROR con ese radicado en el error: el viaje
  queda CONFIRMADO con el radicado y un aviso de que se tomo del RNDC.

- **`tomarSiYaExpedido(viaje, numeroPedido)`** · _función_
  Antes de reintentar: el manifiesto con este numero ya existe en el RNDC?

  Pasa cuando el viaje se expide por fuera del sistema (por ejemplo en el
  portal, porque el carro tenia que salir) o cuando se perdio la respuesta de
  un envio. Si existe y es de la misma placa, el viaje queda CONFIRMADO con el
  radicado y los valores que tiene el RNDC (flete, FOPAT, anticipo, via), y se
  buscan los radicados de las remesas pendientes. Si es de otra placa, el
  numero lo uso otro despacho: no se toma nada.

  Devuelve null para seguir con el reintento normal: si no existe, si se esta
  simulando, o si la consulta falla (el reintento no se bloquea por eso).

- **`GET /:id/datos-rndc`** · _ruta HTTP_
  Todos los datos que el viaje envia (o enviaria) al RNDC, sin enviar nada.
  Para revisarlos antes de reintentar.

- **`POST /:id/reintentar`** · _ruta HTTP_
  Reintenta un viaje que quedo a medias, despues de corregir lo necesario.

  Caso tipico: la remesa se creo pero el manifiesto fue rechazado (ej. MAN130,
  el titular no existe como tercero). Se corrige en el catalogo o en el portal
  del RNDC y se reintenta: las remesas ya creadas se reutilizan y solo se envia
  lo que falta.

  El body puede corregir los datos del manifiesto: vehiculo, conductores,
  remolque, valores, via, EMF, vacios, viajes del dia y el numero.

  Tambien las cargas (`remesas`), pero solo las que el RNDC aun no creo:
    - Si ninguna remesa esta creada, se reemplazan todas (se pueden agregar o
      quitar cargas) y se renumeran con el numero base del viaje.
    - Si alguna ya esta creada, esas no se tocan (en el RNDC ya existen; si
      tienen un error se anulan) y no se pueden agregar ni quitar cargas: solo
      se corrigen las pendientes, en el mismo orden.
  Es lo que usa "Despachar" cuando el RNDC rechaza: reintenta el mismo viaje
  en vez de crear otro con el mismo numero.

- **`consultarEstadoParaAnular(viaje, remesas)`** · _función_
  Lo que falta anular de un viaje, en el orden en que se hara.
  Antes de anular, pregunta al RNDC (solo lectura) que existe de verdad y lo
  guarda en el viaje y sus remesas:
  - el cumplido inicial del GPS de cada remesa (45) y si ya se anulo (54);
  - si la remesa (9) o el manifiesto (32) ya se anularon, por ejemplo en el portal.
  Asi la anulacion solo envia lo que falta y en el orden correcto. Devuelve
  false si el RNDC no respondio (entonces se anula como antes, a ciegas).

- **`planDeAnulacion(viaje, remesas, consultado)`** · _función_
  Lo que falta anular de un viaje. Con `consultado` (se sabe del RNDC que
  existe), solo se anulan los cumplidos iniciales que existen y siguen
  vigentes; sin consulta, se intenta en todas las remesas (como antes).

- **`cumplidoManifiestoExiste(numero)`** · _función_
  true si el RNDC todavia tiene el cumplido del manifiesto (consulta de solo
  lectura). Si no se puede consultar, se asume que si (no se salta el error).

- **`cumplidoRemesaExiste(consecutivo)`** · _función_
  Igual para el cumplido de una remesa.

- **`mesDe(fecha)`** · _función_
  Mes "AAAA-MM" de una fecha (para el tope mensual de anulaciones).

- **`GET /:id/anulacion`** · _ruta HTTP_
  Vista previa: que pasos se van a ejecutar, que motivos acepta el RNDC y como
  va el tope mensual de anulaciones de manifiestos.

- **`POST /:id/anular`** · _ruta HTTP_
  Anula un viaje en el RNDC, en el orden que exige:
    0. si el viaje ya estaba cumplido: el cumplido del manifiesto (29) y
       luego el de cada remesa cumplida (28). Con el manifiesto cumplido el
       RNDC no deja anular el cumplido de una remesa (ACR070), y una remesa
       cumplida no se puede anular (Manual 6.1);
    1. cumplido inicial de cada remesa (54): lo genera el satelital y pide el
       numero del manifiesto, asi que va mientras este exista;
    2. el manifiesto (32);
    3. cada remesa (9): el RNDC no deja anular una remesa ligada a un
       manifiesto vigente (ANR030).

  Si el cumplido del manifiesto no se puede anular (por ejemplo, ya esta
  facturado o el titular lo acepto), el viaje vuelve a CUMPLIDO con el error:
  no se toco nada en el RNDC.

  Cada paso exitoso se guarda en el momento. Si uno falla, el viaje queda en
  ANULACION_ERROR y al volver a llamar se retoma desde ahi.

  Un error en el paso 1 NO detiene la anulacion: no sabemos que responde el
  RNDC cuando la remesa no tiene cumplido inicial (sin satelital, como en
  pruebas). Si el cumplido existia y no se anulo, el paso 2 falla con su
  propio mensaje y no se pierde nada.

- **`POST /remesas/:remesaId/cumplir`** · _ruta HTTP_
  Cumplido de una remesa (proceso 5): reporta los kilos entregados y la hora
  real de entrada al cargue y al descargue. El RNDC completa la llegada y la
  salida con el cumplido inicial que genera el GPS [Guia Cumplido 2.3].

  Solo cumplido normal (tipo C); el de suspension se hace en el portal (ver
  construirDatosCumplidoRemesa).

- **`gpsDeRemesa(consecutivo)`** · _función_
  Cumplido inicial (GPS) de una remesa. undefined = no se pudo consultar;
  null = no hay cumplido inicial (sin GPS).

- **`GET /remesas/:remesaId/gps`** · _ruta HTTP_
  Tiempos que ya reporto el GPS, para mostrarlos bloqueados al cumplir.

- **`GET /remesas/:remesaId/cumplido`** · _ruta HTTP_
  Lo que quedo registrado en el cumplido de una remesa: kilos entregados y
  los seis tiempos, leidos del RNDC (la verdad, incluso si se cumplio en el
  portal). Si el RNDC no responde, lo que se envio desde este sistema.

- **`POST /remesas/:remesaId/anular-cumplido`** · _ruta HTTP_
  Anula el cumplido de una remesa (proceso 28) para corregirlo y volver a
  cumplirla. La remesa vuelve a "creada" con los datos que tenia, para
  corregir solo lo que estaba mal. Si el manifiesto ya esta cumplido, el RNDC
  lo rechaza (ACR070): primero hay que anular el cumplido del manifiesto.

- **`baseCumplidoManifiesto(viaje)`** · _función_
  Lo que necesita la ventana de cumplido del manifiesto para calcular en
  pantalla: valor del manifiesto, tarifa de retencion, si causa FOPAT y los
  motivos que acepta el RNDC.

- **`tiemposLogisticos(viaje)`** · _función_
  Tiempos logisticos del manifiesto, como los muestra el portal al cumplir:
  pactados (de la plantilla de cada remesa) contra ejecutados (los que tiene
  el RNDC en el cumplido de cada remesa: los del GPS o los reportados). El
  ejecutado es salida menos entrada; asi lo calcula el portal (remesa 00006733:
  entrada 19:10, salida 20:13 -> 1 h 3 min).

  Con el valor hora de SICETAC de la via se sugiere el adicional por las horas
  de mas (o el descuento por las de menos): es el mismo valor con que SICETAC
  suma las horas pactadas al piso.

- **`sincronizarCumplidos(viajeId)`** · _función_
  Trae del RNDC los cumplidos hechos por fuera de este sistema (en el portal):
  remesas que aqui siguen CREADA pero en el RNDC ya estan cumplidas, y el
  cumplido del manifiesto. Sin esto el viaje quedaba trabado: el sistema pedia
  cumplir remesas que el RNDC ya tenia (y rechazaba el reenvio). Solo lectura
  (tipo 3). Devuelve lo que adopto, para mostrarlo.

- **`revisarCumplidosTrasError(viajeId)`** · _función_
  Despues de un rechazo del cumplido (remesa o manifiesto) revisa en el RNDC
  todo lo pendiente del viaje con sincronizarCumplidos. Si el RNDC no
  responde, no cambia nada: el error original es el que se muestra.

- **`POST /:id/cumplir/sincronizar`** · _ruta HTTP_
  POST /api/despacho/:id/cumplir/sincronizar: adopta lo cumplido en el portal
  (sincronizarCumplidos) y devuelve lo adoptado, el viaje y sus remesas. Si el
  RNDC no responde, devuelve el error sin fallar: la ventana sigue con lo local.

- **`GET /:id/cumplir/previa`** · _ruta HTTP_
  GET /api/despacho/:id/cumplir/previa: datos para el formulario del cumplido
  del manifiesto: flete, anticipo, vacios, retencion y FOPAT calculados,
  tiempos logisticos con el piso SICETAC del cumplido, y los motivos
  permitidos de adicional y descuento.

- **`POST /:id/cumplir`** · _ruta HTTP_
  POST /api/despacho/:id/cumplir: cumple el manifiesto en el RNDC (proceso 6).

  Como funciona:
  1. Solo viajes CONFIRMADO. Antes de enviar adopta lo cumplido en el portal;
     si el manifiesto ya estaba cumplido, no lo reenvia.
  2. No bloquea por remesas pendientes: el RNDC exige todas cumplidas y lo
     dira con su error si falta alguna.
  3. Calcula el valor final (flete + adicionales - descuento) y, si no se
     escribieron a mano, la retencion en la fuente y el FOPAT sobre ese valor.
  4. Toma el viaje (estado CUMPLIENDO) para evitar dos envios a la vez.
  5. Envia fecha de entrega, via, valores y retenciones. Con radicado (o
     DUPLICADO) queda CUMPLIDO; con rechazo vuelve a CONFIRMADO con el error.

- **`GET /:id/manifiesto.pdf`** · _ruta HTTP_
  PDF del manifiesto, tal como lo genera el Ministerio.

  Se pide al RNDC en vez de componerlo aqui: el formato es el oficial y trae el
  codigo QR de seguridad que las autoridades verifican en via.

- **`POST /:id/contingencia/resuelta`** · _ruta HTTP_
  POST /api/despacho/:id/contingencia/resuelta: ya se imprimio el manifiesto
  oficial por fuera de SOFI (por ejemplo, desde el portal del RNDC): quita la
  contingencia pendiente y su alerta.

- **`GET /:id/manifiesto-contingencia`** · _ruta HTTP_
  Manifiesto de contingencia (HTML para imprimir): cuando el RNDC no deja
  expedir el manifiesto o no entrega su PDF. Lleva los mismos datos que se
  envian al RNDC, sin QR y con el aviso de contingencia. El viaje queda
  marcado y con alerta hasta que se imprime el oficial. ?motivo= el error
  que se vio.

- **`GET /:id/preoperacional-conductor`** · _ruta HTTP_
  GET /api/despacho/:id/preoperacional-conductor: si el viaje lo necesita, si
  ya esta lleno (y por quien, y que reporto), el ultimo enlace y el celular
  del conductor.

- **`POST /:id/preoperacional-conductor`** · _ruta HTTP_
  POST /api/despacho/:id/preoperacional-conductor { celular }: crea el enlace
  del conductor (anula el anterior) y devuelve el enlace y el mensaje de
  WhatsApp. Guarda el celular en la ficha del conductor.

- **`enColombia(d, conHora)`** · _función_
  Fecha y hora en Colombia: "21/12/2026 05:30".

- **`contratoAplica(viaje)`** · _función_
  true si al viaje se le puede mandar contrato: de un tercero, despachado desde SOFI, y ya hay plantilla.

- **`datosContrato(viaje)`** · _función_
  Datos del viaje para el contrato: la orden de viaje (lo mismo que va al
  manifiesto) y los valores de los marcadores que salen del viaje.

- **`pesosContrato(v)`** · _función_
  Pesos para el texto del contrato: "$ 1.800.000".

- **`estadoContrato(viaje)`** · _función_
  Estado del contrato del viaje: si la firma sigue valiendo o que cambio despues de firmar.

- **`GET /:id/contrato`** · _ruta HTTP_
  GET /api/despacho/:id/contrato: si al viaje se le puede mandar contrato, como
  va (sin mandar, pendiente, firmado, firmado pero cambio algo), el celular del
  propietario (de la ficha del tercero o de un contrato anterior) y los
  marcadores que el viaje no alcanza a llenar.

- **`resumenContrato(e)`** · _función_
  Lo que la pantalla necesita del contrato guardado.

- **`POST /:id/contrato`** · _ruta HTTP_
  POST /api/despacho/:id/contrato { celular }: arma el contrato del viaje con la
  plantilla vigente y los datos del viaje (anula el anterior) y devuelve el
  enlace de firma y el mensaje para WhatsApp. Guarda el celular en la ficha
  del tercero.

- **`GET /:id/contrato/documento`** · _ruta HTTP_
  GET /api/despacho/:id/contrato/documento: el contrato del viaje para leer o imprimir (con la constancia si esta firmado).

- **`GET /:id/orden`** · _ruta HTTP_
  GET /api/despacho/:id/orden: la orden de viaje (documento aparte del contrato) para imprimir o mandar.

- **`GET /remesas/:remesaId/imprimir`** · _ruta HTTP_
  Impresion de una remesa.

  Primero se intenta el PDF oficial del RNDC. Ese proceso NO esta documentado
  para remesa (la guia solo describe el del manifiesto), asi que si el
  Ministerio no lo entrega se cae a la representacion propia, que el Manual de
  Operacion General autoriza expresamente.

  Con ?propia=1 se salta el intento y se va directo a la nuestra.

- **`GET /:id/remesas`** · _ruta HTTP_
  Remesas de un viaje, con su consecutivo y radicado.

- **`GET /sugerencias/:vehiculoId`** · _ruta HTTP_
  Remolque y conductor para un vehiculo: primero el habitual que se configuro
  en Flota (placaRemolque y cedulaConductorHabitual), que siempre prevalece; si
  no hay, el que mas ha usado en sus ultimos viajes. Si el mas usado es otro,
  va aparte como alternativa (masUsado) para mostrarla como sugerencia, sin
  cambiar lo configurado. El despachador puede cambiar todo.

- **`GET /siguiente-consecutivo`** · _ruta HTTP_
  Siguiente numero disponible, para precargar el campo del despacho.
  Se puede cambiar: lo devuelto es una sugerencia, no una reserva.

- **`GET /consecutivos`** · _ruta HTTP_
  Libro de consecutivos: una fila por remesa (la hoja de control de la empresa).

- **`PUT /consecutivos/sin-manifiesto/:cuadroViajeId`** · _ruta HTTP_
  PUT /api/despacho/consecutivos/sin-manifiesto/:cuadroViajeId { codMunicipioCargue, producto, remitente*, codMunicipioDescargue, destinatario* }:
  datos de carga escritos a mano de un viaje sin manifiesto (mandan sobre las reglas; vacio = la regla).

- **`GET /:id/detalle`** · _ruta HTTP_
  Todo lo que se registro al despachar un viaje, para leerlo en una sola
  ventana: documentos y radicados, vehiculo y conductores, cada remesa con sus
  partes y su mercancia, valores, tiempos pactados, y quien hizo que.

- **`GET /sincronizacion`** · _ruta HTTP_
  GET /api/despacho/sincronizacion: estado de la sincronizacion automatica con el RNDC.

- **`POST /sincronizacion`** · _ruta HTTP_
  POST /api/despacho/sincronizacion: sincroniza ya con el RNDC (los ultimos
  dias, o todo desde septiembre con { completa: true }) y devuelve lo que cambio.

- **`GET /historial`** · _ruta HTTP_
  GET /api/despacho/historial: todos los viajes (la tabla pagina de a 50 en
  el navegador). A los manifiestos vigentes sin cumplir cuya cita de descargue
  ya paso les agrega el plazo del cumplido (5 dias habiles).

- **`GET /errores-rndc`** · _ruta HTTP_
  GET /api/despacho/errores-rndc: historial de los errores del RNDC al
  despachar (remesas y manifiestos), del mas reciente al mas viejo. Ver
  src/rndc/historialErrores.ts.

- **`GET /fopat`** · _ruta HTTP_
  FOPAT causado por mes, con lo que falta pagar a la DIAN.

  El RNDC verifica que la empresa este al dia con el FOPAT del tercer mes
  anterior antes de dejar expedir manifiestos nuevos, asi que conviene tener
  el corte a la mano y no descubrirlo el dia que se bloquee el despacho.

- **`POST /fopat/pagar`** · _ruta HTTP_
  Marca un lote de manifiestos como incluidos en un pago de FOPAT.

- **`GET /:id`** · _ruta HTTP_
  Detalle de un viaje con sus remesas.

### `src/routes/firma.ts`

> Pagina publica de firma del contrato de transporte (ver contratosTerceros.ts).
>
> Es lo unico de SOFI que se publica a internet (por Tailscale Funnel, en un
> puerto aparte que solo deja pasar /f/*): el propietario abre el enlace en
> el celular, lee el contrato, marca "acepto" y firma con el dedo. HTML
> simple, sin la aplicacion y sin sesion: el codigo largo del enlace es la
> llave. El unico script es el del recuadro de la firma (con nonce en la CSP).
>
> - GET  /f/logo.png        el logo del membrete.
> - GET  /f/:codigo         el contrato y el recuadro de firma (o el contrato firmado).
> - POST /f/:codigo         firma: { acepto, firma (PNG en data URL) }.
> - GET  /f/:codigo/orden   la orden de viaje (informativa).
> - /f/p/:codigo            el preoperacional del conductor (routes/preopPublico.ts).
>
> Limite de pedidos por IP.

- **`mensaje(res, estado, titulo, texto)`** · _función_
  Pagina con solo un mensaje (enlace no valido, anulado...).

- **`contratoDe(req, res)`** · _función_
  El contrato del enlace si se puede usar; si no, responde con el mensaje y devuelve null.

- **`empresa()`** · _función_
  Datos de la empresa para el membrete.

- **`ruta(req, resto)`** · _función_
  Ruta de una pagina del enlace (contrato u orden).

- **`paginaContrato(req, res, c, texto, error)`** · _función_
  El contrato con el recuadro de firma (o firmado, con su constancia).

- **`GET /o/:codigo`** · _ruta HTTP_
  GET /f/o/:codigo: la orden de carga (para el conductor y para que el cliente
  verifique que el vehiculo lo envia la empresa). Solo lectura.

- **`GET /logo.png`** · _ruta HTTP_
  GET /f/logo.png: el logo del membrete.

- **`GET /:codigo`** · _ruta HTTP_
  GET /f/:codigo: el contrato con el recuadro de firma (o el contrato firmado).

- **`POST /:codigo`** · _ruta HTTP_
  POST /f/:codigo { acepto, firma }: firma el contrato con la firma hecha en la pantalla.

- **`GET /:codigo/orden`** · _ruta HTTP_
  GET /f/:codigo/orden: la orden de viaje del contrato (informativa).

### `src/routes/gastos.ts`

- **`empresaDe(req)`** · _función_
  Empresa a la que esta limitado el usuario (M&C), o null si ve las dos.

- **`exigirEmpresa(req, empresa)`** · _función_
  M&C solo puede registrar en su empresa.

- **`soloVehiculosDeTodos(destinos)`** · _función_
  Los destinos son todos vehiculos visibles para todos (XGJ-197, al que le
  hacen cuentas todos los socios): M&C puede registrar y cambiar esos gastos
  aunque sean de T. Lopez.

- **`exigirEmpresaGasto(req, empresa, destinos)`** · _función_
  M&C registra gastos de su empresa, o de T. Lopez si van solo a vehiculos visibles para todos (XGJ-197).

- **`exigirGasto(req, id)`** · _función_
  El gasto existe y el usuario lo puede cambiar (M&C: de su empresa o de los vehiculos visibles para todos).

- **`exigirCredito(req, id)`** · _función_
  El credito existe y es de una empresa que el usuario ve.

- **`exigirTotal(req)`** · _función_
  Solo el rol total.

- **`GET /opciones`** · _ruta HTTP_
  GET /api/gastos/opciones: vehiculos propios, socios, categorias, fecha de corte y meses cerrados.

- **`GET /`** · _ruta HTTP_
  GET /api/gastos: el libro de gastos (M&C: solo los de su empresa).

- **`POST /duplicados`** · _ruta HTTP_
  POST /api/gastos/duplicados: gastos ya guardados que pueden ser el mismo (misma factura, o mismo valor y fecha con descripcion parecida).

- **`GET /recurrentes`** · _ruta HTTP_
  GET /api/gastos/recurrentes: gastos recurrentes con el historial de su valor.

- **`POST /recurrentes`** · _ruta HTTP_
  POST /api/gastos/recurrentes: crea un recurrente ({ empresa, tipo, categoria, descripcion, proveedor?, tipoFactura?, destinos, periodicidad, desde, hasta?, monto }).

- **`exigirRecurrente(req, id)`** · _función_
  M&C solo cambia los recurrentes de su empresa.

- **`PUT /recurrentes/:id`** · _ruta HTTP_
  PUT /api/gastos/recurrentes/:id: cambia los datos del recurrente (el valor se cambia aparte, desde una fecha).

- **`POST /recurrentes/:id/valores`** · _ruta HTTP_
  POST /api/gastos/recurrentes/:id/valores: el valor cambia desde una fecha ({ desde, monto }); el historico queda.

- **`PUT /recurrentes/:id/estado`** · _ruta HTTP_
  PUT /api/gastos/recurrentes/:id/estado: termina o reactiva el recurrente ({ activo, hasta? }).

- **`POST /`** · _ruta HTTP_
  POST /api/gastos: registra un gasto ({ empresa, tipo, categoria, descripcion, monto, fechaPago?, soporteUrl?, causaDesde, causaCuotas?, destinos }).

- **`PUT /:id(\d+)`** · _ruta HTTP_
  PUT /api/gastos/:id: cambia el gasto y recalcula su reparto (meses abiertos).

- **`PUT /:id(\d+)/pago`** · _ruta HTTP_
  PUT /api/gastos/:id/pago: fecha de pago y link del soporte ({ fechaPago?, soporteUrl? }).

- **`PUT /:id(\d+)/concepto`** · _ruta HTTP_
  PUT /api/gastos/:id/concepto: corrige categoria y descripcion de cualquier gasto ({ categoria, descripcion }).

- **`DELETE /:id(\d+)`** · _ruta HTTP_
  DELETE /api/gastos/:id: anula el gasto (queda en el libro, deja de contar).

- **`POST /cierres`** · _ruta HTTP_
  POST /api/gastos/cierres: cierra o abre un mes ({ mes: "AAAA-MM", cerrado }). Solo total. Devuelve los meses cerrados.

- **`PUT /corte`** · _ruta HTTP_
  PUT /api/gastos/corte: cambia la fecha desde la que se registran gastos ({ corte }). Solo total.

- **`GET /creditos`** · _ruta HTTP_
  GET /api/gastos/creditos: creditos con su tabla de amortizacion y saldo.

- **`POST /creditos`** · _ruta HTTP_
  POST /api/gastos/creditos: crea un credito y su tabla ({ empresa, nombre, entidad?, obligacion?, monto, plazo, primeraCuota, cuotaFija, tasaMensual?, gmfPorMil?, prorratea, destinos, nota? }).

- **`PUT /creditos/:id`** · _ruta HTTP_
  PUT /api/gastos/creditos/:id: cambia el credito (rehace la tabla si aun no tiene cuotas pagadas).

- **`DELETE /creditos/:id`** · _ruta HTTP_
  DELETE /api/gastos/creditos/:id: borra un credito sin cuotas pagadas.

- **`POST /creditos/:id/cuotas/:numero/pago`** · _ruta HTTP_
  POST /api/gastos/creditos/:id/cuotas/:numero/pago: registra el pago de la cuota y crea su gasto con su 4 x 1000 ({ fechaPago, valor?, soporteUrl? }).

- **`DELETE /creditos/:id/cuotas/:numero/pago`** · _ruta HTTP_
  DELETE /api/gastos/creditos/:id/cuotas/:numero/pago: quita el pago de la cuota y borra su gasto.

- **`POST /creditos/:id/pagar-hasta-hoy`** · _ruta HTTP_
  POST /api/gastos/creditos/:id/pagar-hasta-hoy: registra el pago de las cuotas sin pagar hasta hoy, cada una en su fecha.

- **`GET /deudas`** · _ruta HTTP_
  GET /api/gastos/deudas: lo que cada vehiculo o socio le debe a la empresa por cuotas que no pago (Descontar).

- **`POST /creditos/:id/descontar`** · _ruta HTTP_
  POST /api/gastos/creditos/:id/descontar: saca un vehiculo o socio de cuotas
  pagadas (los demas carros cubren su parte) y le deja la deuda ({ numeros,
  tipo, destinoId, deudorTipo?, deudorId?, nota? }).

- **`DELETE /descuentos/:id`** · _ruta HTTP_
  DELETE /api/gastos/descuentos/:id: quita un descuento (vuelve a pagar su parte de la cuota).

- **`POST /deudas/abonos`** · _ruta HTTP_
  POST /api/gastos/deudas/abonos: abono a la deuda de un vehiculo o socio; entra como ingreso de la empresa ({ deudorTipo, deudorId, empresa, fecha, monto, nota? }).

- **`DELETE /deudas/abonos/:id`** · _ruta HTTP_
  DELETE /api/gastos/deudas/abonos/:id: quita un abono y su ingreso del libro.

- **`vehiculosVisiblesDeudas(req)`** · _función_
  Lo que ve cada rol de las deudas de los socios: el total, todo; M&C, las que
  van a sus vehiculos (o a los visibles para todos). Los demas roles no las ven
  (tampoco ven el reparto).

- **`deudasVisibles(req)`** · _función_
  Las deudas que el usuario ve.

- **`exigirDeudaSocio(req, id)`** · _función_
  La deuda existe y el usuario la ve.

- **`GET /deudas-socios`** · _ruta HTTP_
  GET /api/gastos/deudas-socios: las deudas de los socios con sus vehiculos, abonos y saldo.

- **`GET /deudas-socios/socios`** · _ruta HTTP_
  GET /api/gastos/deudas-socios/socios?fecha=: los socios con sus vehiculos y su participacion en esa fecha (para crear una deuda).

- **`exigirVehiculosDeuda(req, vehiculos)`** · _función_
  Los vehiculos de la deuda son de los que el usuario ve (M&C).

- **`POST /deudas-socios/previa`** · _ruta HTTP_
  POST /api/gastos/deudas-socios/previa: como quedaria repartida la deuda entre los vehiculos (no guarda).

- **`POST /deudas-socios`** · _ruta HTTP_
  POST /api/gastos/deudas-socios: crea una deuda ({ socioId, tipo, fecha, descripcion, monto, vehiculos, reparto, gastoId? }).

- **`DELETE /deudas-socios/:id`** · _ruta HTTP_
  DELETE /api/gastos/deudas-socios/:id: anula una deuda sin abonos.

- **`POST /deudas-socios/:id/abonos`** · _ruta HTTP_
  POST /api/gastos/deudas-socios/:id/abonos: abono ({ tipo REPARTO/PAGO, mes (REPARTO), fecha (PAGO), monto, nota? }).

- **`DELETE /deudas-socios/abonos/:id`** · _ruta HTTP_
  DELETE /api/gastos/deudas-socios/abonos/:id: quita un abono.

### `src/routes/gps.ts`

- **`GET /flota`** · _ruta HTTP_
  GET /api/gps/flota: los carros en el mapa y el estado de la conexion con Satrack.

- **`GET /vehiculos/:id`** · _ruta HTTP_
  GET /api/gps/vehiculos/:id: la ultima posicion de un vehiculo y cada cuanto reporta.

- **`GET /vehiculos/:id/trayecto`** · _ruta HTTP_
  GET /api/gps/vehiculos/:id/trayecto?desde=ISO&hasta=ISO&minimo=10: el
  recorrido y las paradas (del historial de SOFI, no consulta a Satrack).
  Por defecto las ultimas 24 horas; maximo HORAS_MAX_TRAYECTO.

- **`POST /vehiculos/:id/actualizar`** · _ruta HTTP_
  POST /api/gps/vehiculos/:id/actualizar: "Actualizar ahora" (una consulta a
  Satrack de esa placa, maximo una cada 30 segundos). Devuelve la posicion y
  un aviso si Satrack no respondio.

### `src/routes/inicio.ts`

- **`GET /resumen`** · _ruta HTTP_
  GET /api/inicio/resumen?partes=sofi,cifras,cobros,rentabilidad,reparto: las
  partes pedidas que el rol puede ver (sin partes, todas las suyas).

### `src/routes/inventario.ts`

> API del inventario de mantenimiento (ver src/inventario.ts). Area RNDC (la
> flota: los mismos que ven el perfil de los vehiculos), tambien las cuentas
> entre socios por repuestos (las administrativas las ven desde el 23/12/2026).

- **`todo()`** · _función_
  Todo lo de la pantalla de inventario.

- **`GET /`** · _ruta HTTP_
  GET /api/inventario: compras, llantas, salidas de repuestos, vehiculos (con odometro), socios y arreglos.

- **`GET /vehiculo/:id`** · _ruta HTTP_
  GET /api/inventario/vehiculo/:id: llantas montadas, repuestos usados y arreglos de un vehiculo, con su odometro.

- **`POST /arreglos`** · _ruta HTTP_
  POST /api/inventario/arreglos { vehiculoId, tipo, descripcion?, parte?, fecha, km?, costo?, socioId?, taller?, nota? }. Devuelve todo.

- **`POST /arreglos/:id/anular`** · _ruta HTTP_
  POST /api/inventario/arreglos/:id/anular. Devuelve todo.

- **`GET /llantas/:id/movimientos`** · _ruta HTTP_
  GET /api/inventario/llantas/:id/movimientos: historial de una llanta.

- **`POST /compras`** · _ruta HTTP_
  POST /api/inventario/compras { fecha, tipo, descripcion, referencia?, cantidad, costoUnitario, socioId?, proveedor?, nota? }. Devuelve todo.

- **`PUT /compras/:id`** · _ruta HTTP_
  PUT /api/inventario/compras/:id { fecha, descripcion, referencia?, cantidad, costoUnitario, socioId?, proveedor?, nota? }: corrige una compra. Devuelve todo.

- **`POST /compras/:id/anular`** · _ruta HTTP_
  POST /api/inventario/compras/:id/anular: anula una compra sin usar. Devuelve todo.

- **`POST /llantas/:id/montar`** · _ruta HTTP_
  POST /api/inventario/llantas/:id/montar { vehiculoId, posicion, fecha, km?, reemplazada?, nota? }. Devuelve todo.

- **`POST /llantas/:id/desmontar`** · _ruta HTTP_
  POST /api/inventario/llantas/:id/desmontar { fecha, km?, destino: DISPONIBLE|BAJA, nota? }. Devuelve todo.

- **`POST /llantas/:id/baja`** · _ruta HTTP_
  POST /api/inventario/llantas/:id/baja { fecha, nota? }: da de baja una llanta disponible. Devuelve todo.

- **`POST /salidas`** · _ruta HTTP_
  POST /api/inventario/salidas { compraId, vehiculoId, cantidad, fecha, km?, parte?, nota? }: usa repuestos en un vehiculo. Devuelve todo.

- **`POST /salidas/:id/anular`** · _ruta HTTP_
  POST /api/inventario/salidas/:id/anular: el repuesto vuelve al lote. Devuelve todo.

- **`GET /cuentas`** · _ruta HTTP_
  GET /api/inventario/cuentas: saldos entre socios, pagos y lo usado sin dueno.

- **`POST /cuentas/pagos`** · _ruta HTTP_
  POST /api/inventario/cuentas/pagos { fecha, deudorId, acreedorId (null = la empresa), monto, nota? }. Devuelve las cuentas.

- **`POST /cuentas/pagos/:id/anular`** · _ruta HTTP_
  POST /api/inventario/cuentas/pagos/:id/anular. Devuelve las cuentas.

### `src/routes/nomina.ts`

- **`empresaDe(req)`** · _función_
  Empresa a la que esta limitado el usuario (M&C), o null si ve las dos.

- **`exigirEmpleado(req, empresaNueva, id)`** · _función_
  M&C solo crea o cambia empleados de su empresa.

- **`exigirLinea(req, lineaId)`** · _función_
  M&C solo cambia las lineas de sus empleados.

- **`exigirAdministra(req)`** · _función_
  Crear, aprobar, reabrir y borrar nominas: rol total o administrativo.

- **`GET /parametros`** · _ruta HTTP_
  GET /api/nomina/parametros: parametros por ano.

- **`PUT /parametros`** · _ruta HTTP_
  PUT /api/nomina/parametros: crea o cambia los de un ano. Solo total.

- **`GET /empleados`** · _ruta HTTP_
  GET /api/nomina/empleados: empleados (M&C: los suyos).

- **`POST /empleados`** · _ruta HTTP_
  POST /api/nomina/empleados: crea un empleado.

- **`PUT /empleados/:id`** · _ruta HTTP_
  PUT /api/nomina/empleados/:id: cambia un empleado.

- **`DELETE /empleados/:id`** · _ruta HTTP_
  DELETE /api/nomina/empleados/:id: borra un empleado que no esta en nominas.

- **`POST /empleados/:id/vehiculos`** · _ruta HTTP_
  POST /api/nomina/empleados/:id/vehiculos: el conductor pasa a otro vehiculo ({ vehiculoId, desde }).

- **`DELETE /empleados/:id/vehiculos/:asignacion`** · _ruta HTTP_
  DELETE /api/nomina/empleados/:id/vehiculos/:asignacion: quita una asignacion.

- **`GET /`** · _ruta HTTP_
  GET /api/nomina: nominas con sus lineas (M&C: solo las de sus empleados).

- **`POST /`** · _ruta HTTP_
  POST /api/nomina: crea una nomina ({ desde, hasta, nota? }) con los empleados activos.

- **`DELETE /:id(\d+)`** · _ruta HTTP_
  DELETE /api/nomina/:id: borra una nomina en borrador.

- **`POST /:id(\d+)/aprobar`** · _ruta HTTP_
  POST /api/nomina/:id/aprobar: guarda el calculo y crea los gastos.

- **`POST /:id(\d+)/reabrir`** · _ruta HTTP_
  POST /api/nomina/:id/reabrir: borra sus gastos y la vuelve borrador.

- **`POST /:id(\d+)/lineas`** · _ruta HTTP_
  POST /api/nomina/:id/lineas: agrega un empleado ({ empleadoId }).

- **`PUT /:id(\d+)/lineas/:linea`** · _ruta HTTP_
  PUT /api/nomina/:id/lineas/:linea: dias, producido, vehiculo, ajuste y nota.

- **`DELETE /:id(\d+)/lineas/:linea`** · _ruta HTTP_
  DELETE /api/nomina/:id/lineas/:linea: quita a un empleado de la nomina.

- **`PUT /:id(\d+)/producido`** · _ruta HTTP_
  PUT /api/nomina/:id/producido: de donde sale el producido ({ producidoDesde, producidoHasta }).

- **`GET /:id(\d+)/lineas/:linea/viajes`** · _ruta HTTP_
  GET /api/nomina/:id/lineas/:linea/viajes: los viajes del sistema que suman el producido de la linea.

- **`PUT /prestamos/:id/descuento`** · _ruta HTTP_
  PUT /api/nomina/prestamos/:id/descuento: lo que se descuenta de un prestamo
  en un mes ({ mes, valor }; vacio = no se descuenta). Es el mismo dato que en
  Cuentas vehiculos > Liquidacion.

### `src/routes/ordenesCarga.ts`

> API de las ordenes de carga (ver src/ordenesCarga.ts). Los mismos que
> despachan. El documento publico (para el conductor y el cliente) va en
> /f/o/:codigo (routes/firma.ts).

- **`empresaOrden()`** · _función_
  Datos de la empresa para el membrete.

- **`baseEnlaces(req)`** · _función_
  Base de los enlaces publicos (la de la firma de contratos).

- **`GET /`** · _ruta HTTP_
  GET /api/ordenes-carga: las ultimas ordenes (con su preoperacional y su manifiesto).

- **`GET /pendientes`** · _ruta HTTP_
  GET /api/ordenes-carga/pendientes: las que aun no tienen manifiesto (para el despacho).

- **`POST /`** · _ruta HTTP_
  POST /api/ordenes-carga { vehiculoId, conductorId, remolqueId?, plantillaId, citaCargue, observaciones? }: crea la orden.

- **`PUT /:id`** · _ruta HTTP_
  PUT /api/ordenes-carga/:id: corrige una orden pendiente (mismos campos). Devuelve la orden y si hay que volver a mandarla.

- **`POST /:id/enviar`** · _ruta HTTP_
  POST /api/ordenes-carga/:id/enviar { celular }: arma el mensaje para el
  conductor con su orden y el enlace del preoperacional (uno nuevo, salvo que
  ya lo haya llenado). Guarda el celular en la ficha del conductor.

- **`GET /:id/enlace`** · _ruta HTTP_
  GET /api/ordenes-carga/:id/enlace: el enlace publico de la orden (para pasarselo al cliente).

- **`POST /:id/anular`** · _ruta HTTP_
  POST /api/ordenes-carga/:id/anular: anula una orden pendiente.

- **`GET /:id/documento`** · _ruta HTTP_
  GET /api/ordenes-carga/:id/documento: la orden para leer o imprimir.

### `src/routes/preopPublico.ts`

> Pagina publica del preoperacional del conductor (ver preopConductor.ts).
> Va dentro de la salida publica de la firma (/f/p/:codigo): mismos
> encabezados, la misma CSP con nonce y el mismo limite de pedidos por IP
> (los pone routes/firma.ts antes de montar este router).
>
> El enlace es de un viaje o, desde el 30/12/2026, de una orden de carga
> (antes del manifiesto): asi el conductor hace la revision antes de salir y
> al expedir queda como la del viaje (ordenesCarga.juntarConViaje).
>
> - GET  /f/p/:codigo  las tarjetas de la revision (o "ya esta hecha").
> - POST /f/p/:codigo  guarda la revision: { salud, descanso, problemas, nota_* }.
>
> La pagina no dice nada de la oficina: el conductor tiene que llenarla.

- **`destinoDe(e)`** · _función_
  Datos del viaje o de la orden que se muestran al conductor (null si ya no esta vigente).

- **`mensaje(res, estado, icono, titulo, texto, cabeza)`** · _función_
  Pagina con un solo mensaje grande.

- **`enlaceDe(req, res)`** · _función_
  El enlace si se puede usar, con su viaje u orden; si no, responde y devuelve null.

- **`yaHecha(v)`** · _función_
  Ya hay revision: la del viaje o, antes del manifiesto, la de la orden.

- **`hecha(res, v, cabeza)`** · _función_
  Pagina de "ya esta hecha".

- **`GET /:codigo`** · _ruta HTTP_
  GET /f/p/:codigo: las tarjetas de la revision.

- **`POST /:codigo`** · _ruta HTTP_
  POST /f/p/:codigo: guarda la revision del conductor (del viaje o, antes del manifiesto, de la orden de carga).

### `src/routes/preoperacional.ts`

- **`GET /`** · _ruta HTTP_
  GET /api/preoperacional: todas las inspecciones (las mas recientes primero).

- **`GET /pendientes`** · _ruta HTTP_
  GET /api/preoperacional/pendientes: viajes con manifiesto de los ultimos 30 dias sin inspeccion.

- **`GET /sugerido`** · _ruta HTTP_
  GET /api/preoperacional/sugerido?viajeId= (o ?placa=&conductor=): respuestas sugeridas.

- **`PUT /base`** · _ruta HTTP_
  PUT /api/preoperacional/base: reemplaza la base importada de la Matriz Control Integral.

- **`POST /`** · _ruta HTTP_
  POST /api/preoperacional: guarda una inspeccion ({ viajeId?, respuestas }).

- **`PUT /:id`** · _ruta HTTP_
  PUT /api/preoperacional/:id: corrige una inspeccion ({ viajeId?, respuestas }).

- **`POST /:id/revisado`** · _ruta HTTP_
  POST /api/preoperacional/:id/revisado: la oficina reviso lo que reporto el conductor.

- **`DELETE /:id`** · _ruta HTTP_
  DELETE /api/preoperacional/:id: borra una inspeccion.

### `src/routes/seguimiento.ts`

- **`GET /alertas`** · _ruta HTTP_
  GET /api/seguimiento/alertas: alertas de papeles, facturacion y cartera.

- **`GET /papeles`** · _ruta HTTP_
  GET /api/seguimiento/papeles: viajes sin factura con su alerta de papeles y de facturacion.

- **`POST /papeles/:id`** · _ruta HTTP_
  POST /api/seguimiento/papeles/:id: registra lo que se supo de los papeles
  ({ estadoPapeles?, papelesTiene?, papelesCompletos?, papelesFaltan?, nota? }).
  Devuelve el viaje del cuadro actualizado (404 si no existe).

- **`GET /cartera`** · _ruta HTTP_
  GET /api/seguimiento/cartera?dueno=: facturas por cobrar, totales por cliente
  y facturados sin datos. Con dueno (MAURICIO, CELSO, MILLER, LUISA o
  TERCEROS), solo la parte de los vehiculos de ese dueno.

- **`GET /anticipos-empresas`** · _ruta HTTP_
  GET /api/seguimiento/anticipos-empresas: viajes con anticipo que da la
  empresa (Zorro, Aburra Limpio, sin manifiesto) y lo que debe cada cliente.

- **`POST /anticipos-empresas/pago`** · _ruta HTTP_
  POST /api/seguimiento/anticipos-empresas/pago: la empresa pago el anticipo de esos viajes ({ ids, fecha }).

- **`GET /terceros`** · _ruta HTTP_
  GET /api/seguimiento/terceros: viajes de vehiculos terceros con lo que se
  les paga (valor pactado - anticipos - retenciones si aplican) y el resumen
  por tercero.

- **`POST /terceros/nombres/previa`** · _ruta HTTP_
  POST /api/seguimiento/terceros/nombres/previa: a que vehiculos se le pone
  cada nombre de la Matriz Terceros ({ terceros: [{ nombre, cedula, placas }] }).
  No guarda.

- **`POST /terceros/nombres`** · _ruta HTTP_
  POST /api/seguimiento/terceros/nombres: pone esos nombres como titular de los vehiculos.

- **`GET /rentabilidad`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad: todos los viajes no anulados con su grupo
  (TERCEROS, CELSO, MAURICIO...) y lo que deja cada uno (ver src/rentabilidad.ts).

- **`GET /rentabilidad/excedentes`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad/excedentes: los acuerdos de excedente con su
  control (viajes, factura, acordado, diferencia y saldo que se le debe al
  cliente) y las tarifas de la matriz (ver src/excedentes.ts).

- **`PUT /rentabilidad/excedentes/acuerdos`** · _ruta HTTP_
  PUT /api/seguimiento/rentabilidad/excedentes/acuerdos: crea o cambia el acuerdo de un cliente ({ id?, cliente, desde, saldoInicial, nota }).

- **`GET /rentabilidad/matrices`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad/matrices?fecha=: comisiones y retenciones por cliente como rigen en esa fecha (hoy si no se da).

- **`PUT /rentabilidad/matrices`** · _ruta HTTP_
  PUT /api/seguimiento/rentabilidad/matrices: guarda las matrices desde una
  fecha ({ vigenteDesde?, comisiones?, retenciones? }); los viajes anteriores
  conservan sus valores.

- **`GET /rentabilidad/parametros`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad/parametros: el "% empresa" (carros de Transportes Lopez) y los despachos por tonelada (Cartones America).

- **`PUT /rentabilidad/parametros`** · _ruta HTTP_
  PUT /api/seguimiento/rentabilidad/parametros: cambia el "% empresa", los
  despachos por tonelada y desde que fecha cuenta cada uno ({ pctEmpresa?,
  pctEmpresaDesde?, despachosPorTon?, despachosDesde? }). Solo el rol total.

- **`GET /rentabilidad/liquidaciones`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad/liquidaciones: liquidaciones a los duenos ya registradas.

- **`GET /rentabilidad/liquidaciones/gastos`** · _ruta HTTP_
  GET /api/seguimiento/rentabilidad/liquidaciones/gastos?grupo=&desde=&hasta=:
  gastos de los carros del grupo sin descontar al dueno (solo los carros que el rol ve).

- **`POST /rentabilidad/liquidaciones`** · _ruta HTTP_
  POST /api/seguimiento/rentabilidad/liquidaciones: registra la liquidacion a un
  dueno, marca sus viajes como pagados y los gastos elegidos como descontados
  ({ grupo, nombre?, fecha, ids, conceptos, pagado?, gastos?, gastosDesde? }).

- **`DELETE /rentabilidad/liquidaciones/:id`** · _ruta HTTP_
  DELETE /api/seguimiento/rentabilidad/liquidaciones/:id: anula la ultima liquidacion de un grupo.

- **`POST /terceros/pago`** · _ruta HTTP_
  POST /api/seguimiento/terceros/pago: se le pago al tercero esos viajes ({ ids, fecha, cuentaCobro? }).

- **`GET /notas-credito`** · _ruta HTTP_
  GET /api/seguimiento/notas-credito[?facturaNumero=&empresa=]: las notas credito (todas o las de una factura).

- **`POST /notas-credito`** · _ruta HTTP_
  POST /api/seguimiento/notas-credito: registra la nota credito de una factura anulada ({ numero, fecha, empresa, facturaAnulada, facturaReemplazo?, valor?, motivo? }).

- **`DELETE /notas-credito/:id`** · _ruta HTTP_
  DELETE /api/seguimiento/notas-credito/:id: borra una nota credito (si se digito mal).

- **`GET /cartera/anticipos`** · _ruta HTTP_
  GET /api/seguimiento/cartera/anticipos?facturaNumero=&empresa=: los anticipos del cliente de una factura.

- **`POST /cartera/anticipos`** · _ruta HTTP_
  POST /api/seguimiento/cartera/anticipos: registra un anticipo del cliente ({ facturaNumero, empresa, valor, fecha }).

- **`DELETE /cartera/anticipos/:id`** · _ruta HTTP_
  DELETE /api/seguimiento/cartera/anticipos/:id: borra un anticipo del cliente (si se digito mal).

- **`POST /cartera/importar/previa`** · _ruta HTTP_
  POST /api/seguimiento/cartera/importar/previa: propone como cargar cada
  factura del Excel "Cartera Total" ({ facturas }): saldo sin viaje o ligada a
  sus viajes. No guarda nada.

- **`POST /cartera/importar`** · _ruta HTTP_
  POST /api/seguimiento/cartera/importar: carga las facturas confirmadas ({ facturas }).

- **`PUT /cartera/plazos`** · _ruta HTTP_
  PUT /api/seguimiento/cartera/plazos: plazo y contacto de cobro de un cliente.

- **`GET /cartera/gestiones`** · _ruta HTTP_
  GET /api/seguimiento/cartera/gestiones?factura=&empresa=: gestiones de cobro de una factura.

- **`POST /cartera/gestiones`** · _ruta HTTP_
  POST /api/seguimiento/cartera/gestiones: anota una gestion de cobro
  ({ facturaNumero, empresa, texto, compromisoPago? }). Devuelve las de esa factura.

- **`POST /cartera/pago`** · _ruta HTTP_
  POST /api/seguimiento/cartera/pago: pago de una factura ({ facturaNumero, empresa, fecha }).

### `src/routes/usuarios.ts`

- **`entregarClave(nombre, email, clave, motivo)`** · _función_
  Envia la clave temporal al correo del usuario. Si el correo no esta
  configurado o falla, devuelve la clave para mostrarla en pantalla: nunca se
  pierde la forma de entregarla.

- **`GET /`** · _ruta HTTP_
  GET /api/usuarios: lista de usuarios del sistema.

- **`POST /`** · _ruta HTTP_
  POST /api/usuarios: crea un usuario con una clave temporal.

  Valida correo y nombre, rechaza correos repetidos (409), genera la clave
  temporal (debe cambiarla al entrar) y la entrega por correo, o en la
  respuesta si el correo no esta configurado (entregarClave).

- **`PUT /:id`** · _ruta HTTP_
  PUT /api/usuarios/:id: cambia nombre, estado activo y/o rol (TOTAL,
  ADMINISTRATIVO o MYC; siempre queda al menos uno total).

  No deja desactivar la propia cuenta ni al ultimo usuario activo. Al
  desactivar a alguien se cierran sus sesiones.

- **`POST /:id/restablecer-clave`** · _ruta HTTP_
  Genera una clave temporal nueva y cierra las sesiones de ese usuario.

### `src/routes/utilidades.ts`

- **`vistaDe(req)`** · _función_
  Lo que ve el rol de la peticion.

- **`vehiculosVisibles(req)`** · _función_
  M&C: sus vehiculos y los visibles para todos; los demas roles: todos (null).

- **`exigirRentabilidad(req)`** · _función_
  Rentabilidad (o el reparto, que usa la cascada del mes): no las administrativas.

- **`GET /cuentas-vehiculos/:mes`** · _ruta HTTP_
  GET /api/utilidades/cuentas-vehiculos/:mes: la cuenta de cada vehiculo en el
  mes (Rentabilidad > Cuenta del vehiculo). M&C solo sus vehiculos y los
  visibles para todos (XGJ-197).

- **`GET /tendencia/:hasta`** · _ruta HTTP_
  GET /api/utilidades/tendencia/:hasta?meses=6: lo que dejaron los carros de cada empresa y la empresa en los ultimos meses. Solo el rol total.

- **`exigirTotal(req)`** · _función_
  Solo el rol total.

- **`exigirReparto(req)`** · _función_
  Solo quien ve el reparto de los socios.

- **`GET /aprobados`** · _ruta HTTP_
  GET /api/utilidades/aprobados: meses con reparto aprobado.

- **`GET /participaciones`** · _ruta HTTP_
  GET /api/utilidades/participaciones: vehiculos con su participacion vigente e historial.

- **`PUT /participaciones/:vehiculoId`** · _ruta HTTP_
  PUT /api/utilidades/participaciones/:vehiculoId: nueva participacion desde una fecha ({ desde, partes }). Solo total.

- **`GET /fondos`** · _ruta HTTP_
  GET /api/utilidades/fondos: base y saldo inicial del fondo de cada vehiculo.

- **`PUT /fondos/:vehiculoId`** · _ruta HTTP_
  PUT /api/utilidades/fondos/:vehiculoId: cambia la base y el saldo inicial ({ base, saldoInicial, nota? }). Solo total.

- **`PUT /gmf`** · _ruta HTTP_
  PUT /api/utilidades/gmf: cambia el 4 x 1000 que se descuenta al repartir ({ gmfPorMil }). Solo total.

- **`GET /socios`** · _ruta HTTP_
  GET /api/utilidades/socios: socios.

- **`POST /socios`** · _ruta HTTP_
  POST /api/utilidades/socios: crea un socio ({ nombre, externo, documento?, nota?, saldoInicial? }). Solo total.

- **`PUT /socios/:id/datos`** · _ruta HTTP_
  PUT /api/utilidades/socios/:id/datos: cambia los datos de un socio. Solo total.

- **`PUT /socios/:id`** · _ruta HTTP_
  PUT /api/utilidades/socios/:id: activa o desactiva ({ activo }). Solo total.

- **`GET /cuentas`** · _ruta HTTP_
  GET /api/utilidades/cuentas: cuenta de cada socio mes a mes.

- **`POST /socios/:id/pagos`** · _ruta HTTP_
  POST /api/utilidades/socios/:id/pagos: registra un pago al socio ({ fecha, monto, nota?, soporteUrl? }). Solo total.

- **`DELETE /pagos/:id`** · _ruta HTTP_
  DELETE /api/utilidades/pagos/:id: borra un pago registrado por error. Solo total.

- **`GET /ajuste-historico`** · _ruta HTTP_
  GET /api/utilidades/ajuste-historico: la simulacion guardada de lo que no se les cobro a los carros en anos anteriores. Solo total.

- **`PUT /ajuste-historico`** · _ruta HTTP_
  PUT /api/utilidades/ajuste-historico: guarda la simulacion ({ datos }). Solo total.

- **`GET /plata-sacada`** · _ruta HTTP_
  GET /api/utilidades/plata-sacada?socioId=|vehiculoId=&desde=&hasta=: todo lo
  que le salio a un socio (quien ve el reparto) o a los duenos de un carro
  (quien ve la rentabilidad), movimiento por movimiento. M&C: solo sus carros
  y los socios de sus carros.

- **`GET /:mes`** · _ruta HTTP_
  GET /api/utilidades/:mes: cascada, fondos y reparto del mes ("AAAA-MM"), segun lo que ve el rol.

- **`PUT /:mes/cierre`** · _ruta HTTP_
  PUT /api/utilidades/:mes/cierre: cambia el dia de cierre del reparto del mes ({ hasta: "AAAA-MM-DD" } o null = el de siempre). Solo total.

- **`POST /:mes/simular`** · _ruta HTTP_
  POST /api/utilidades/:mes/simular: el mes con lo que se reparte de cada vehiculo ({ repartimos: { vehiculoId: monto } }).

- **`POST /:mes/aprobar`** · _ruta HTTP_
  POST /api/utilidades/:mes/aprobar: guarda la foto con lo que se reparte ({ repartimos }). Solo total.

- **`POST /:mes/vehiculos/:id(\d+)/aprobar`** · _ruta HTTP_
  POST /api/utilidades/:mes/vehiculos/:id/aprobar: aprueba el reparto de un carro ({ repartimos: monto }). Solo total.

- **`DELETE /:mes/vehiculos/:id(\d+)/aprobar`** · _ruta HTTP_
  DELETE /api/utilidades/:mes/vehiculos/:id/aprobar: anula la aprobacion de un carro (su ultimo mes aprobado). Solo total.

- **`DELETE /:mes/aprobar`** · _ruta HTTP_
  DELETE /api/utilidades/:mes/aprobar: anula la aprobacion (solo el ultimo mes aprobado). Solo total.

### `src/scripts/borrar-viaje.ts`

> Borra viajes de PRUEBA: los simulados y los hechos contra el servidor de
> pruebas del Ministerio. Nunca uno real.
>
> Con Docker (servidor):
>   docker compose --env-file .env.production exec backend node dist/scripts/borrar-viaje.js --listar
>   docker compose --env-file .env.production exec backend node dist/scripts/borrar-viaje.js 00006735
>   docker compose --env-file .env.production exec backend node dist/scripts/borrar-viaje.js 00006735 --confirmar
>
> Sin Docker:  npm run borrar-viaje -- 00006735 [--confirmar]
>
> El viaje se busca por numero de manifiesto (00006735) o por id (#36 o 36).
> Sin --confirmar solo muestra lo que borraria.
>
> Por que hace falta: el numero de un viaje de prueba queda como "usado" y el
> despacho propone el siguiente; y sus radicados no existen en produccion, asi
> que el viaje falla al imprimir. Borrarlo libera el numero.
>
> Por que se niega con los reales: si el viaje tiene un radicado de produccion,
> su numero YA existe en el RNDC. Borrarlo aqui lo liberaria, el despacho lo
> volveria a proponer y el RNDC lo rechazaria por repetido. Un viaje real que
> sobra se ANULA (boton Anular en Viajes), no se borra.
>
> Como se distingue cada radicado:
>   - "SIMULADO-..."      -> simulacion (nunca salio del servidor).
>   - numero >= 900000000 -> ambiente de pruebas del Ministerio [Guia Uso del
>                            Web Service V5, pag. 11: "la respuesta del
>                            ambiente de pruebas es con un radicado mayor a
>                            900,000,000"].
>   - cualquier otro      -> PRODUCCION: no se borra.

- **`tipoDeRadicado(radicado)`** · _función_
  De donde sale un radicado: "SIMULADO-..." = simulado; un numero desde
  RADICADO_MINIMO_PRUEBAS = ambiente de pruebas; cualquier otro = produccion
  (real: ese viaje no se puede borrar).

- **`radicadosDe(v, remesas)`** · _función_
  Todos los radicados del viaje y de sus remesas, con de donde salen.

- **`siguienteNumero()`** · _función_
  Siguiente numero de manifiesto que propondria el despacho (para mostrar el
  efecto de borrar un viaje de prueba).

- **`buscar(texto)`** · _función_
  Busca el viaje por numero de manifiesto (como lo conoce la gente) o por id
  ("#36" o "36"). null si no existe.

- **`listar()`** · _función_
  Viajes que se pueden borrar: sin ningun radicado de produccion.

- **`main()`** · _función_
  Punto de entrada: --listar muestra los viajes de prueba borrables; con un
  numero o id muestra el viaje, sus remesas y radicados, y solo con
  --confirmar lo borra. Se niega si tiene algun radicado de produccion.
  Un viaje sin ningun radicado exige ademas --sin-radicado: no se sabe si su
  numero llego al RNDC por otro lado (el portal).

### `src/scripts/cargar-datos.ts`

> Carga la base local a partir de datos-empresa.json.
>
> Se corre con:  npm run cargar-datos
>
> A diferencia del seed de ejemplo, esto no inventa nada: toma los datos reales
> de la empresa desde un archivo JSON y los deja en la base local para poder
> despachar. No crea nada en el RNDC; todo lo que se cargue aqui tiene que
> existir ya alla.
>
> Es idempotente: si se corre dos veces, no duplica registros.

- **`fecha(valor)`** · _función_
  Texto de fecha del JSON -> Date; vacio -> null.

- **`buscarPendientes(objeto, ruta, encontrados)`** · _función_
  Detecta los "REEMPLAZAR" que quedaron sin llenar.

- **`main()`** · _función_
  Punto de entrada: lee datos-empresa.json, se detiene si quedan valores
  "REEMPLAZAR" sin llenar, y carga en la base local (sin duplicar) los datos
  reales de la empresa. No crea nada en el RNDC.

### `src/scripts/crear-usuario.ts`

> Crea un usuario desde la terminal (sirve para el primero, cuando aun nadie
> puede entrar a la pantalla de Usuarios).
>
>   npm run crear-usuario -- correo@empresa.com "Nombre Apellido"
>
> Genera una contrasena temporal, la muestra UNA vez y obliga a cambiarla en
> el primer ingreso. Si el email ya existe, le restablece la clave.

- **`main()`** · _función_
  Punto de entrada: valida correo y nombre, crea el usuario con una clave
  temporal (o, si ya existe, se la restablece, lo reactiva y cierra sus
  sesiones) y muestra la clave una sola vez.

### `src/scripts/habituales.ts`

> Carga el remolque, el conductor y el proveedor de GPS (empresa de
> monitoreo) habituales de cada vehiculo a partir del historial real de
> manifiestos de la empresa en el RNDC.
>
> Se corre con:  npm run habituales             (solo muestra, no guarda)
>                npm run habituales -- --aplicar (guarda)
>                npm run habituales -- --meses 6 (ventana; por defecto 6)
>
> Usa una consulta tipo 3 del proceso 4 (manifiestos), que es de SOLO LECTURA
> [Guia Uso del Web Service V5, seccion 5]. El cliente va con soloConsultas,
> asi que no puede enviar nada que cree documentos.
>
> Solo llena campos VACIOS del catalogo (placaRemolque,
> cedulaConductorHabitual y nitMonitoreoFlota): no pisa lo que alguien ya
> configuro a mano. Y solo si el remolque, el conductor o la empresa de
> monitoreo existen en el catalogo local.

- **`xmlConsultaMes(ini, fin)`** · _función_
  XML de la consulta tipo 3 del proceso 4 (manifiestos propios) entre dos
  fechas (AAAA/MM/DD): placa, remolque, conductor y empresa de monitoreo de
  cada manifiesto. Solo lectura.

- **`fechaRndc(d)`** · _función_
  Date -> "AAAA/MM/DD", el formato del rango de fechas de la consulta.

- **`leer(bloque, etiqueta)`** · _función_
  Valor de una etiqueta dentro de un bloque <documento>, en mayuscula; "" si no esta.

- **`masFrecuente(valores)`** · _función_
  El valor mas frecuente y cuantas veces aparece.

- **`main()`** · _función_
  Punto de entrada: consulta mes a mes los manifiestos de los ultimos N meses,
  calcula por placa el remolque, conductor y GPS mas frecuentes, y (con
  --aplicar) llena solo los campos vacios del catalogo con los que existan
  localmente. Sin --aplicar solo muestra lo que haria.

### `src/scripts/importar.ts`

> Carga masiva desde archivos CSV.
>
> Se corre con:
>   npm run importar -- <tipo> <archivo.csv>            (revisa, no escribe)
>   npm run importar -- <tipo> <archivo.csv> --aplicar  (escribe)
>
> Tipos: municipios | terceros | vehiculos | conductores | remolques | rutas
>
> Por defecto NO escribe nada: valida todo el archivo y muestra el informe.
> Con 600 terceros, descubrir los errores uno por uno a medida que fallan es
> insoportable; asi se ven todos de una vez, se corrige el archivo y se aplica.
>
> Es idempotente: las filas que ya existen se saltan, no se duplican.

- **`leerCsv(contenido)`** · _función_
  Lee un CSV sin dependencias externas.

  Contempla lo que de verdad sale de un Excel colombiano: separador ; o ,
  (se detecta solo), comillas dobles con comas adentro, comillas escapadas
  duplicadas, BOM al inicio y saltos de linea de Windows.

- **`leerArchivo(ruta)`** · _función_
  Los archivos guardados desde Excel como "CSV (delimitado por comas)" salen en
  Windows-1252 y las tildes llegan rotas. Se detecta y se reinterpreta.

- **`Informe`** · _clase_
  Resultado de validar o importar un CSV: problemas por fila (errores que
  impiden importar y avisos que no) y contadores de nuevos, existentes y
  actualizados.

  - **`Informe.error(fila, mensaje)`** · _método_
    Registra un error grave en una fila (impide aplicar).

  - **`Informe.aviso(fila, mensaje)`** · _método_
    Registra un aviso en una fila (no impide aplicar).

- **`validarIdentificacion(inf, nFila, tipo, numero, etiqueta)`** · _función_
  Valida un numero de identificacion: obligatorio y solo digitos (error si
  no); un tipo poco comun solo genera aviso. true si se puede usar.

- **`limpioTexto(valor)`** · _función_
  Texto recortado; vacio -> null.

- **`numeroOpcional(valor)`** · _función_
  Numero escrito como en Excel colombiano (punto de miles, coma decimal) ->
  number; vacio o invalido -> null.

- **`fechaOpcional(inf, nFila, valor, campo)`** · _función_
  Fecha AAAA-MM-DD o DD/MM/AAAA (como sale de Excel) -> Date. Vacia -> null;
  ilegible -> null y un error en el informe.

- **`main()`** · _función_
  Punto de entrada: npm run importar -- <tipo> <archivo.csv> [--aplicar]
  [--actualizar]. Valida todo el archivo y muestra el informe; solo escribe
  con --aplicar. --actualizar refresca fechas de documentos de conductores y
  vehiculos que ya existen.

### `src/scripts/probar-correo.ts`

> Prueba la configuracion de correo del .env.
>
>   npm run probar-correo                     (solo verifica conexion y clave)
>   npm run probar-correo -- destino@x.com    (ademas envia un correo de prueba)

- **`main()`** · _función_
  Punto de entrada: verifica conexion y credenciales SMTP y, si se pasa un
  correo de destino, envia un correo de prueba.

### `src/scripts/respaldo.ts`

> Respaldo de la base de datos: un volcado comprimido (.sql.gz) por corrida.
>
> Uso:  npm run respaldo
>
> Pensado para correr una vez al dia con el Programador de tareas de Windows
> (ver docs/DESPLIEGUE.md). Guarda en RESPALDO_DIR (por defecto ../respaldos,
> fuera del repo) y borra los respaldos con mas de RESPALDO_DIAS dias
> (30 por defecto).
>
> La contrasena de la base va por la variable MYSQL_PWD y no en la linea de
> comandos, donde cualquiera que liste los procesos la veria.
>
> Para restaurar:  descomprimir el .gz y luego
>   mysql -u root -p rndc_tms < rndc_tms-AAAA-MM-DD_HHMM.sql

- **`rutaMysqldump()`** · _función_
  mysqldump del PATH, o el de XAMPP si no esta en el PATH.

- **`marcaDeTiempo(d)`** · _función_
  "AAAA-MM-DD_HHMM" de la fecha, para el nombre del archivo de respaldo.

- **`main()`** · _función_
  Punto de entrada: corre mysqldump (copia consistente sin bloquear tablas),
  lo comprime en .sql.gz (primero como .parcial y luego lo renombra) y borra
  los respaldos mas viejos que RESPALDO_DIAS.

### `src/scripts/verificar-rndc.ts`

> Verificacion previa contra el RNDC.
>
> Se corre con:  npm run verificar
>
> Comprueba, en orden, lo que tiene que estar bien ANTES de intentar expedir un
> documento. Cada paso que falla se explica en vez de dejar un error suelto.
>
> No escribe nada: solo hace consultas de lectura.

- **`titulo(texto)`** · _función_
  Imprime un titulo de seccion entre lineas.

- **`ok(texto)`** · _función_
  Imprime un paso correcto: [OK].

- **`falla(texto)`** · _función_
  Imprime un paso fallido: [FALLA].

- **`nota(texto)`** · _función_
  Imprime una linea de explicacion debajo de un paso.

- **`main()`** · _función_
  Punto de entrada: verifica en orden (1) la configuracion local y las
  credenciales, (2) los vehiculos de la base, (3) la conexion con el RNDC y
  (4) el estado de las placas en el RNA, y muestra un resumen. Solo lectura.

### `src/seed.ts`

> Datos de ejemplo para desarrollo (npm run seed). No crea nada en el RNDC.

- **`main()`** · _función_
  Carga datos de EJEMPLO para desarrollo (vehiculo ABC123, conductor,
  cliente, plantilla...). Si ya se cargaron, no los duplica.

### `src/seguimiento.ts`

> Seguimiento despues del descargue y cartera.
>
> Toma las filas del cuadro pagos (src/cuadro.ts) y responde tres preguntas:
>
> 1. Papeles: ¿de que viajes ya descargados hay que perseguir los papeles?
>    Desde el dia del descargue hay que comunicarse con el conductor todos
>    los dias hasta que los papeles queden listos para facturar.
> 2. Por facturar: viajes con los papeles listos y sin factura, o facturados
>    sin numero o fecha (sin fecha no se sabe cuando vence).
> 3. Cartera: facturas con numero y fecha que el cliente aun no paga (sin
>    "fecha pago factura"), con su vencimiento ("fecha pago cliente", o si no
>    esta, fecha de factura + dias de credito del cliente), las gestiones de
>    cobro y la fecha en que el cliente prometio pagar. Avisa desde que pasa
>    el vencimiento: hay que llamar y cobrar.
>
> Todas las alertas se activan cada dia: lo pendiente avisa todos los dias
> hasta que alguien lo atiende ese dia (registra el seguimiento de los
> papeles o una gestion de cobro); al dia siguiente vuelve a avisar. Lo
> pendiente de facturar avisa todos los dias hasta que se factura.
>
> Las alertas se calculan con funciones puras (alertaPapeles, agruparCartera,
> alertasDe) para poder probarlas sin base de datos.

- **`diasEntre(desde, hasta)`** · _función_
  Dias de `desde` a `hasta` ("AAAA-MM-DD"); negativo si `hasta` es anterior.

- **`diaColombia(iso)`** · _función_
  Dia en Colombia ("AAAA-MM-DD") de un instante ISO.

- **`sinFactura(f)`** · _función_
  Viaje que aun no tiene factura (ni marcada ni con numero) y no esta anulado.

- **`descargo(f, hoy)`** · _función_
  El viaje ya descargo: paso la fecha de descargue o los papeles ya salieron de "en ruta".

- **`alertaPapeles(f, hoy, desde)`** · _función_
  Alerta de papeles de un viaje descargado que aun no esta listo para
  facturar, o null si no hay nada que hacer.

  - Todos los clientes, desde el dia del descargue: si nadie ha preguntado
    hoy, hay que comunicarse con el conductor. Registrar el seguimiento la
    apaga hasta el dia siguiente.
  - Urgente si faltan papeles o si ya pasaron DIAS_PAPELES_DEMORADOS dias.
  - Sin alerta si el viaje cargo antes de `desde` (ver SEGUIMIENTO_DESDE).

- **`alertaFacturacion(f, hoy, desde)`** · _función_
  Alerta de facturacion, todos los dias hasta que se factura: papeles listos
  y sin factura (urgente desde DIAS_PAPELES_DEMORADOS dias), o facturado sin numero o sin fecha (no puede entrar a cartera).
  Sin alerta si el viaje cargo antes de `desde`.

- **`alertaFactura(vence, compromisoPago, hoy, gestionHoy)`** · _función_
  Alerta de cobro de una factura sin pagar: empieza cuando pasa la fecha pago
  cliente (el vencimiento) o la fecha en que el cliente prometio pagar, y
  avisa todos los dias hasta que se registra la fecha pago factura. El dia en
  que ya se anoto una gestion de cobro (`gestionHoy`) no avisa. Antes del
  vencimiento no hay alerta.

- **`repartirPorDueno(placas, neto)`** · _función_
  Reparte lo que debe el cliente (neto) entre los duenos de las placas, en
  proporcion al valor de cada placa: si hubo anticipo del cliente, cada dueno
  carga su parte. Los redondeos se ajustan en el grupo mas grande para que la
  suma de exactamente el neto.

- **`agruparCartera(filas, plazos, gestiones, hoy, extras)`** · _función_
  Agrupa por factura (numero + empresa) los viajes facturados con numero y
  fecha que aun no se han cobrado, les suma los saldos sin viaje pendientes,
  resta el anticipo del cliente de cada factura y calcula vencimiento y
  alerta. Las facturas mas vencidas primero.

- **`carteraDeDueno(facturas, grupo)`** · _función_
  Solo la parte de un dueno: las facturas con vehiculos suyos, cada una con
  lo que le toca (porDueno) como valor. Asi los totales y las edades de
  cartera quedan por dueno.

- **`resumirPorCliente(facturas)`** · _función_
  Totales por cliente de cobro con edades de vencimiento (0, 1-30, 31-60,
  61-90, +90 dias). Las variantes de un cliente (CARTONES AMERICA URBANO,
  RECONOCIDO...) quedan en el mismo cliente, con sus conceptos.

- **`alertaFacturaBomba(r, hoy)`** · _función_
  Alerta de una factura de la bomba sin pagar: urgente si ya vencio,
  atencion si vence en los proximos DIAS_AVISO_BOMBA dias. Sin vencimiento
  escrito o ya pagada, no avisa.

- **`alertaAnticipoEmpresa(f, desde)`** · _función_
  Alerta del anticipo que da la empresa (clientes del Zorro, Aburra Limpio y
  viajes sin manifiesto): avisa todos los dias hasta que se escriben el valor
  y la fecha en que se pago. El del Zorro lo abona a la bomba; el de los demas
  nos lo pagan a nosotros. Sin alerta antes de `desde`.

- **`alertasAnticiposPorEmpresa(filas, hoy, desde)`** · _función_
  Alertas del anticipo de la empresa, una por cliente (y destino: el del
  Zorro se abona a la bomba; el de los demas nos lo pagan): cuantos viajes
  faltan por registrar, cuantos por cobrar y cuanto suman, con los viajes
  (los mas viejos primero). Urgente si algun viaje lleva DIAS_ANTICIPO_URGENTE
  dias o mas. Abre el viaje mas viejo.

- **`resumirAnticiposEmpresa(filas)`** · _función_
  Resumen por cliente de los viajes con anticipo de la empresa (mas por cobrar primero).

- **`alertaContingencia(v)`** · _función_
  Alerta de un manifiesto impreso de contingencia (siempre urgente): sin
  radicado hay que reintentar expedirlo en el RNDC; con radicado, imprimir el
  oficial. Se quita sola cuando se imprime el oficial.

- **`fechaTexto(f)`** · _función_
  "2026-10-05" -> "05/10/2026".

- **`pesosTexto(n)`** · _función_
  1234567 -> "$1.234.567".

- **`alertasCarteraPorEmpresa(facturas)`** · _función_
  Alertas de cartera, una por cliente de cobro: junta sus facturas vencidas
  (o con el pago prometido incumplido) citando numero, concepto, fecha,
  vencimiento y valor, y suma el total. Si es una sola factura, la alerta
  abre esa factura.

- **`alertasDe(filas, facturas, hoy, desde)`** · _función_
  Todas las alertas: urgentes primero, luego papeles, facturacion y cartera.

- **`llaveFactura(numero, empresa)`** · _función_
  Llave de una factura en los mapas: "numero|empresa" (el mismo numero puede repetirse entre clientes).

- **`viajesCubiertos(escrito, viajes)`** · _función_
  Viajes (en su orden) cuyo anticipo ya queda cubierto por lo escrito a mano
  en la cartera: se toman mientras quepan en ese total (con el margen de los
  redondeos). Asi lo que ya estaba en la cartera no se resta dos veces.

- **`repartirAnticipoCartera(valor, porCobrar, faltaRegistrar, usual)`** · _función_
  Reparte un anticipo registrado en la cartera entre los viajes de la
  factura (los mas antiguos primero):
  1. Paga los anticipos por cobrar que caben completos.
  2. Lo que sobra va a los viajes a los que les falta escribir el anticipo:
     con uno solo, todo es suyo; con varios, el valor de siempre del cliente
     (`usual`, p. ej. 2.000.000 de Aburra) a cada uno mientras alcance; sin
     valor de siempre, en partes iguales.
  Lo que quede es un abono suelto de la factura.

- **`anticipoUsual(viajes, empresa)`** · _función_
  El anticipo de siempre de un cliente: el valor que mas se repite en sus viajes (null si no hay).

- **`aplicarAnticipoAViajes(todos, facturaNumero, empresa, valor, fecha)`** · _función_
  Aplica a los viajes de una factura un anticipo del cliente (ver
  repartirAnticipoCartera). Con fecha: queda pagado en los viajes (los por
  cobrar y los que no tenian valor). Sin fecha: solo escribe el valor en los
  viajes que no lo tenian (queda por cobrar, como deuda). Los del Zorro no se
  tocan con fecha: ese anticipo se abona a la bomba (Anticipos > Bombas).
  Devuelve lo que sobro (no le toco a ningun viaje).

- **`aplicarAnticiposSueltos()`** · _función_
  Aplica a los viajes los anticipos registrados a mano en la cartera que
  quedaron sueltos (registrados antes del cruce, o cuando la factura tenia
  varios viajes sin valor): lo que le toque a cada viaje queda pagado alla y
  sale del registro suelto (asi no cuenta dos veces). Lo que no le toque a
  nadie sigue como abono de la factura.

- **`sincronizarAnticiposCartera()`** · _función_
  Pone la cartera al dia con los anticipos de los viajes: crea el registro de
  cada anticipo pagado de un viaje facturado, corrige el que cambio (valor,
  fecha o factura) y quita el de los viajes que ya no cuentan (anulados, sin
  factura o con el anticipo por cobrar otra vez). Solo toca registros VIAJE.

- **`marcarAnticiposYaEnCartera()`** · _función_
  Una sola vez, al crear el cruce: en cada factura, los anticipos pagados de
  sus viajes que ya estaban escritos a mano en la cartera (registros sin
  viaje) quedan marcados como ya incluidos, para no restarlos dos veces.

- **`seguimiento`** · _módulo_
  Lectura y escritura del seguimiento de papeles y de la cartera.

  - **`seguimiento.papeles()`** · _método_
    Viajes sin factura (descargados o en ruta) con su alerta de papeles y de
    facturacion: lo que se persigue antes de facturar.

  - **`seguimiento.registrarPapeles(id, d, usuarioId)`** · _método_
    Registra lo que se supo de los papeles (al llamar al conductor): donde
    estan, quien los tiene, si estan completos y que falta. Marca la hora y el
    usuario (asi la alerta de "comunicarse" se apaga por hoy) y deja una nota
    en el viaje con lo registrado.

  - **`seguimiento.plazos()`** · _método_
    Plazos de credito y contactos de cobro de los clientes.

  - **`seguimiento.guardarPlazo(d)`** · _método_
    Crea o cambia el plazo y el contacto de cobro de un cliente.

  - **`seguimiento.ultimasGestiones()`** · _método_
    Ultima gestion de cobro de cada factura, por llave "numero|empresa".

  - **`seguimiento.cartera(dueno)`** · _método_
    Cartera completa: facturas por cobrar con vencimiento y alerta, totales
    por cliente, y los viajes facturados que no tienen numero o fecha (no
    pueden calcular su vencimiento).

  - **`seguimiento.saldosPendientes()`** · _método_
    Saldos sin viaje que el cliente aun no paga, con su valor por placa y el
    dueno de cada placa (segun el vehiculo del catalogo; si no esta, tercero).

  - **`seguimiento.anticiposCliente()`** · _método_
    Anticipo del cliente de cada factura (la suma de sus registros), por llave "numero|empresa".

  - **`seguimiento.facturasConNotaCredito()`** · _método_
    Las facturas con nota credito (llave "numero|empresa"): salen de la cartera.

  - **`seguimiento.notasCredito(filtro)`** · _método_
    Las notas credito (todas, o las de una factura), la mas reciente primero.

  - **`seguimiento.agregarNotaCredito(d, usuarioId)`** · _método_
    Registra la nota credito de una factura anulada ({ numero, fecha, empresa,
    facturaAnulada, facturaReemplazo?, valor?, motivo? }).

  - **`seguimiento.borrarNotaCredito(id)`** · _método_
    Borra una nota credito (si se digito mal).

  - **`seguimiento.registrosAnticipoCliente(facturaNumero, empresa)`** · _método_
    Los anticipos del cliente de una factura, uno por transferencia (el mas reciente primero).

  - **`seguimiento.agregarAnticipoCliente(d, usuarioId)`** · _método_
    Registra un anticipo del cliente de una factura ({ facturaNumero, empresa,
    valor, fecha? }). Con fecha (la de la transferencia): queda pagado en los
    viajes de la factura y se resta de lo que debe. Sin fecha: queda por
    cobrar en los viajes que no tenian el anticipo escrito (como deuda).

  - **`seguimiento.borrarAnticipoCliente(id)`** · _método_
    Borra un anticipo del cliente (si se digito mal).

  - **`seguimiento.anticiposEmpresas()`** · _método_
    Anticipos que dan las empresas: los viajes que lo llevan (o a los que se
    les escribio), con su estado, y el resumen por cliente para cobrar.

  - **`seguimiento.pagarAnticiposEmpresa(d)`** · _método_
    Registra que la empresa pago el anticipo de varios viajes ({ ids, fecha }).
    Solo los que tienen valor escrito y aun no tienen fecha de pago.

  - **`seguimiento.gestiones(facturaNumero, empresa)`** · _método_
    Gestiones de cobro de una factura, la mas reciente primero.

  - **`seguimiento.agregarGestion(d, usuarioId)`** · _método_
    Anota una gestion de cobro (llamada, correo) y, si la hay, la fecha que prometio el cliente.

  - **`seguimiento.registrarPago(d)`** · _método_
    Registra el pago de una factura: pone la fecha de pago en todos sus
    viajes que aun no la tenian. Devuelve cuantos viajes quedaron pagados.

  - **`seguimiento.alertas()`** · _método_
    Alertas de la campana de seguimiento: papeles, facturacion y cartera.

- **`mapearGestion(r)`** · _función_
  Fila de cartera_gestiones -> GestionCobro.

### `src/tarifasFlete.ts`

> Deducir el flete de un viaje del cuadro con la matriz de fletes, apenas el
> viaje entra al cuadro (con o sin manifiesto), para que el valor este para
> los reportes de fin de mes aunque se demore la facturacion. El envio a
> facturacion lo puede reemplazar despues.
>
> Solo se pone solo cuando es exacto: una tarifa del cliente claramente mejor
> que las demas (por destino, origen, producto, tipo de carro y urbano), con
> valor, y sin tarifas de varios clientes o ciudades adicionales (Tolua,
> Porcelatino: no se sabe cuantos clientes lleva). Si no es exacto, el viaje
> queda manual y se muestran las tarifas posibles para elegir.

- **`vigenciaEn(vigencias, fecha)`** · _función_
  La vigencia que rige en una fecha (las vigencias, la mas reciente primero); null si la fecha es anterior a todas.

- **`tarifaEn(t, fecha)`** · _función_
  La tarifa con el valor que regia en la fecha del viaje: un viaje de
  septiembre se factura con el valor de septiembre aunque se registre hoy.
  Sin vigencias (o fecha anterior a todas), el valor de hoy.

- **`normalizarNombre(s)`** · _función_
  Nombre comparable: mayusculas, sin tildes, sin puntuacion y sin sufijos legales.

- **`palabras(s)`** · _función_
  Palabras del nombre, sin la "S" final para que RECICLAJE y RECICLAJES coincidan.

- **`parecido(empresa, tarifa)`** · _función_
  Que tanto se parece una tarifa al cliente (0 = nada): 3 = igual, 2 = uno
  contiene al otro, 1 = comparten la mayoria de palabras (sin las de enlace
  ni las letras sueltas). Contra la razon social y contra el nombre.

- **`esDeVarios(t)`** · _función_
  La tarifa es para varios clientes o ciudades adicionales (no se sabe solo con el viaje).

- **`puntajeTarifa(tarifa, v)`** · _función_
  Puntaje de una tarifa para un viaje (mas alto = mejor): cada palabra de su
  nombre (sin las del cliente) que esta en el destino (+2), el origen (+1) o
  el producto (+1,5); las que no estan en ninguno restan un poco. Mas el tipo
  de carro (MULA / VOLVO), urbano, y abajo las de reconocidos de cartulina y
  las de varios clientes.

- **`ciudadesDe(v)`** · _función_
  Primera palabra del origen y del destino del viaje ("YUMBO", "DUITAMA").

- **`nombraCiudad(tarifa, ciudad)`** · _función_
  true si el nombre de la tarifa (con las abreviaturas resueltas) trae esa ciudad.

- **`nombraDestino(tarifa, v)`** · _función_
  true si el nombre de la tarifa trae la ciudad de destino del viaje.

- **`nombraOrigenSinDestino(tarifa, v)`** · _función_
  true si el nombre de la tarifa trae la ciudad de origen del viaje pero no la de destino.

- **`tarifasDelCliente(empresa, tarifas)`** · _función_
  Las tarifas de un cliente con cuanto se parecen a el: las de su mismo
  nombre (o que uno contiene al otro), no las que apenas comparten una palabra.

- **`clienteSoloUrbano(empresa, tarifas)`** · _función_
  true si todas las tarifas del cliente estan marcadas como urbanas (COOP DE
  LA SABANA): sus viajes son urbanos aunque no tengan la tarifa asignada.

- **`deducirTarifa(v, tarifas)`** · _función_
  Deduce la tarifa de un viaje. Exacta solo si: el cliente tiene tarifas, la
  mejor tiene valor, ninguna otra queda a menos de medio punto, y el cliente no
  tiene tarifas de varios clientes o ciudades adicionales. Si no, las
  posibles: la mejor, las que quedan cerca y las de varios clientes.

- **`fleteDeTarifa(t, pesoKg)`** · _función_
  Lo que va en el viaje con una tarifa: tipo de flete, tarifa por kilo o fijo, adicional y peso a facturar.

- **`invalidarTarifas()`** · _función_
  La matriz cambio: se vuelve a leer y a deducir.

- **`deducirConMatriz(v)`** · _función_
  Deduce la tarifa de un viaje con la matriz en memoria y recuerda el
  resultado: el mismo cliente, ruta, producto, carro y urbano dan siempre lo
  mismo mientras la matriz no cambie.

- **`cargarTarifas()`** · _función_
  La matriz de fletes para deducir (sin las observaciones), de memoria si ya se leyo.

- **`vigenciasPorTarifa()`** · _función_
  Las vigencias de todas las tarifas, por tarifa (la mas reciente primero).

### `src/tarifasVigencias.ts`

> Matriz de fletes con vigencias (tabla tarifas_flete_valores).
>
> Cada tarifa guarda su historia de valores: desde una fecha, lo que se
> factura (valor, como en la matriz: por tonelada, fijo, POR...) y, con un
> acuerdo de excedente, lo acordado (valorAcordado por tonelada del peso de la
> remision o fijo por viaje; ver src/excedentes.ts). Rige hasta la siguiente.
> Cambiar un precio es agregar una vigencia, no sobrescribir: un viaje de
> septiembre registrado hoy toma el valor de septiembre (ver tarifaEn).
>
> - tarifas_flete.valor queda siempre igual al valor vigente hoy (la deduccion,
>   la lista de tarifas y el Excel lo siguen usando como antes).
> - Los viajes guardan su copia del flete: una vigencia nueva no los cambia
>   sola. recalculo() muestra los que quedaron con otro valor y
>   aplicarRecalculo() los actualiza (nunca los ya facturados).
> - Lo acordado si se calcula en vivo: una vigencia que lo cambie no puede
>   tocar viajes ya cerrados (repartidos, mes cerrado o liquidados al dueno);
>   la proteccion es por viaje (ver viajesCongelados), no por mes entero.

- **`num(x)`** · _función_
  Numero de la base (null si viene vacio).

- **`fechaDe(v, que)`** · _función_
  Fecha "AAAA-MM-DD" valida (desde el 2000) o error.

- **`pesosONulo(v, que)`** · _función_
  Pesos (acepta "120.000"), null si viene vacio.

- **`valorDeFlete(f)`** · _función_
  Valor del flete como en el cuadro (mapear): fijo, o kilos (los facturados si los hay) x tarifa + adicional.

- **`igual(a, b)`** · _función_
  Igual hasta centavos de peso por kilo (119.4 == 119400 / 1000).

- **`exigirAcordadoLibre(tarifaId, desde, hasta, que)`** · _función_
  Lo acordado que rige en un rango de fechas cambia: los viajes de la tarifa
  en ese rango con acuerdo de excedente (y sin acordado a mano) no pueden
  estar cerrados.

- **`mismoAcordado(a, b)`** · _función_
  Lo acordado de dos vigencias es igual (valor y, si hay, tipo).

- **`vigenciasDe(tarifaId)`** · _función_
  Vigencias de una tarifa (la mas reciente primero), o error si la tarifa no existe.

- **`sincronizarValorHoy(tarifaId)`** · _función_
  Deja tarifas_flete.valor igual al vigente hoy y vuelve a leer la matriz.

- **`tarifasVigencias`** · _módulo_
  Vigencias de la matriz de fletes: guardar, borrar y recalcular los viajes.

  - **`tarifasVigencias.guardar(tarifaId, d, usuarioId, puedeAcordado)`** · _método_
    Agrega (o corrige, si ya hay una con esa fecha) la vigencia de una tarifa:
    { desde, valor, valorAcordado?, tipoAcordado? }.

  - **`tarifasVigencias.borrar(tarifaId, id, puedeAcordado)`** · _método_
    Borra una vigencia (no la unica): ese rango vuelve a la anterior.

  - **`tarifasVigencias.recalculo(tarifaId)`** · _método_
    Viajes de la tarifa cuyo flete guardado no es el de la vigencia que rige
    en su fecha (despues de agregar o corregir una vigencia), el mas reciente primero.

  - **`tarifasVigencias.aplicarRecalculo(tarifaId, ids)`** · _método_
    Pone en esos viajes el flete de la vigencia de su fecha (los ya facturados no se tocan). Devuelve cuantos cambio.

### `src/terceros.ts`

> Pago a terceros: lo que se le paga al dueno de un vehiculo tercero por cada
> viaje. Reemplaza la "Matriz Terceros" de Excel (una hoja por tercero).
>
> Por viaje se pacta el valor con el tercero (por tonelada o fijo). De ahi se
> descuentan los anticipos: el efectivo y el combustible de la bomba (los de
> cuadro_anticipos) y el adicional por transferencia. Las retenciones
> (retefuente 1 %, ICA, FOPAT 0,1 % y la poliza de 3.000) se muestran siempre;
> solo se descuentan si se marca el viaje (aplicaDescuentosTercero), porque en
> la matriz casi nunca se restan.
>
> Se le paga el viernes: si descargo lunes o martes, el de esa semana; de
> miercoles en adelante, el de la semana siguiente. La fecha se puede cambiar
> a mano (fechaPagoTerceroProgramada). Ya pagado, la fecha real es
> fechaPagoSaldo.

- **`icaSugerido(empresa)`** · _función_
  ICA por mil que se sugiere para un cliente (0 si no esta en la lista: RECOLAM, APROREC...).

- **`viernesDePago(fechaDescargue)`** · _función_
  Viernes en que se le paga a un tercero ("AAAA-MM-DD"): lunes o martes ->
  el viernes de esa semana; miercoles a domingo -> el de la semana siguiente.

- **`liquidar(f, bomba, cobraPoliza)`** · _función_
  Calcula lo que se le paga al tercero por un viaje (exportado para las
  pruebas). cobraPoliza: false en las demas filas de un manifiesto con varios
  clientes (la poliza va solo en una, ver filasConPoliza).

- **`pactado(f)`** · _función_
  true si la fila ya tiene pactado lo que se le paga al tercero.

- **`filasConPoliza(filas)`** · _función_
  Filas (ids) que llevan la poliza RCE: una por manifiesto, la primera ya
  pactada (la de menor id); las filas sin manifiesto la llevan cada una. Los
  urbanos no la llevan.

- **`estadoPagoTercero(f, l, hoy)`** · _función_
  Estado del pago de un viaje al tercero (ver EstadoPagoTercero).

- **`resumirTerceros(viajes)`** · _función_
  Agrupa los viajes por tercero (exportado para las pruebas). Los que mas se deben primero.

- **`leerNombres(lista)`** · _función_
  Normaliza la lista que llega del navegador (nombres recortados, placas sin guion).

- **`terceros`** · _módulo_
  Repositorio del pago a terceros.

  - **`terceros.listar(filasCuadro)`** · _método_
    Viajes de vehiculos terceros (flota TERCERO y sin socio dueno), sin los
    reconocidos de Cartones America (no se le pagan al tercero), no
    anulados, con su liquidacion, y el resumen por tercero.

  - **`terceros.proponerNombres(lista)`** · _método_
    Propone a que vehiculos terceros (sin socio dueno) se le pone cada nombre
    de la matriz: por placa y, si ninguna placa coincide, por la cedula del
    tenedor. Un vehiculo va con un solo nombre (gana la placa). No guarda.

  - **`terceros.importarNombres(lista)`** · _método_
    Pone el nombre de la matriz como titular de los vehiculos propuestos. Devuelve cuantos cambio.

  - **`terceros.pagar(d)`** · _método_
    Registra el pago al tercero de varios viajes ({ ids, fecha, cuentaCobro? }):
    pone la fecha de pago (y el numero de la cuenta de cobro, si se escribe y
    el viaje no lo tiene) en los que aun no estaban pagados.

### `src/utilidades.ts`

> Utilidades (fases 3 y 4 del modulo de gastos): cascada de rentabilidad por
> vehiculo, fondo de cada vehiculo y reparto entre socios mes a mes,
> participaciones (quien es dueno de que vehiculo y en que porcentaje, con
> vigencia), rentabilidad de la empresa y la cuenta de cada socio. Los
> calculos estan en calculoUtilidades.ts.
>
> - Periodo de cada mes: el del cierre, como las cuentas de los conductores
>   (noviembre = del 27 de octubre al 26 de noviembre); el cierre de un mes se
>   puede mover (cortes_reparto) y el siguiente arranca al dia siguiente.
> - Viajes: los de Rentabilidad (flete, descuentos, anticipos y saldo del
>   dueno, ya calculados) de los vehiculos de la flota propia, por su fecha.
> - Libro de gastos: lo que le toco a cada vehiculo, socio o a la empresa
>   (gastos_reparto) en el mes, por fecha de causacion; los ingresos restan.
> - Fondo de cada vehiculo: arranca en el mes de inicio (el primer periodo
>   completo desde la fecha de inicio de los gastos) con su saldo inicial;
>   cada mes suma la utilidad, resta lo que se le pago al dueno
>   (los carros en sociedad de MAURICIO: solo las liquidaciones a duenos
>   registradas a mano, por su fecha; los demas: los viajes pagados al dueno,
>   por la fecha de pago) y lo que se reparte. La base
>   (10.000.000 por defecto) no se reparte. Todo editable (fondos_vehiculo).
> - Aprobar: carro por carro (repartos_vehiculos) con lo que de verdad se le
>   repartio (puede ser 0); ese carro debe estar aprobado en el mes
>   anterior. No depende del cierre de Gastos: lo aprobado es una foto, y un
>   gasto que entre despues no la cambia. Un carro sin aprobar no repartio nada: todo
>   lo que tenia antes de repartir pasa al mes siguiente. Con todos los carros
>   aprobados se guarda tambien la foto del mes (repartos_utilidades). Solo se
>   anula el ultimo mes aprobado de cada carro.
> - Empresa (estado de resultados, ver estadoEmpresa): la rentabilidad de los
>   viajes de terceros + los reconocidos (de todos los carros) + T. Lopez
>   cobrado en los viajes - los gastos que asume la empresa. El anticipo de
>   renta va aparte (impuesto pagado por adelantado). No se reparte.
> - Los reconocidos no entran a la cascada de los carros: son de la empresa.
> - Socios: los de la empresa y los externos. La cuenta de cada socio arranca
>   en su saldo inicial, suma el neto de cada mes aprobado y resta los pagos
>   (pagos_socios); lo que no le alcanza se acumula para el mes siguiente.
>   Solo cuenta lo de los carros aprobados (y sus gastos propios del mes, si
>   tiene algun carro aprobado en el).

- **`placaClave(p)`** · _función_
  Normaliza una placa ("SZX-880" -> "SZX880").

- **`diaAntes(f)`** · _función_
  El dia anterior a una fecha.

- **`c2(v)`** · _función_
  Redondea a centavos.

- **`json(v, defecto)`** · _función_
  JSON guardado a objeto.

- **`mesDe(v)`** · _función_
  Mes "AAAA-MM" valido.

- **`mesAnterior(m)`** · _función_
  El mes anterior a "AAAA-MM".

- **`iso(v)`** · _función_
  Fecha (Date o texto) a ISO.

- **`mesSiguiente(m)`** · _función_
  El mes siguiente a "AAAA-MM".

- **`aprobadosDelMes(mes)`** · _función_
  Los carros aprobados de un mes (vehiculoId -> lo aprobado).

- **`parametros()`** · _función_
  Mes de inicio de los fondos (el primer periodo completo desde la fecha de inicio de los gastos) y el 4 x 1000.

- **`repartimosDe(x)`** · _función_
  Lo que se decidio repartir de cada vehiculo ({ vehiculoId: monto }), validado.

- **`soloVehiculos(u, ids)`** · _función_
  Solo los vehiculos dados y los socios que tienen parte en ellos (M&C). Si un
  socio tiene tambien otros carros, lo suyo se recalcula solo con estos.

- **`vehiculosDeMyc()`** · _función_
  Los vehiculos de M&C y los visibles para todos (lo que M&C ve del reparto).

- **`sociosDeVehiculos(ids)`** · _función_
  Los socios con parte (vigente o pasada) en esos vehiculos.

- **`armarEmpresa(d)`** · _función_
  El estado de resultados de la empresa con su detalle.

- **`grupoCarros(u, empresa)`** · _función_
  Lo de los carros de una empresa en un mes (de su cascada).

- **`utilidades`** · _módulo_
  Utilidades, fondos, participaciones y socios.

  - **`utilidades.tendencia(hastaTexto, mesesTexto, vista)`** · _método_
    La tendencia de los ultimos meses hasta `hasta` (incluido): lo que dejaron
    los carros de cada empresa y la empresa, y el total. Los meses aprobados
    son su foto; los demas se calculan (los viajes, una sola vez).

  - **`utilidades.mes(mesTexto, vista, repartimos, filasRent, sinSaldos)`** · _método_
    Cascada, fondo y reparto del mes, segun lo que ve el rol. Con `repartimos`, simula (aunque este aprobado). sinSaldos: sin calcular el saldo de los fondos (la tendencia).

  - **`utilidades.recortar(u, vista)`** · _método_
    Quita lo que el rol no ve: el reparto (administrativas), los terceros y la empresa, o los carros que no son suyos (M&C).

  - **`utilidades.calcular(mes, repartimosDados, filasRentDadas, opciones)`** · _método_
    Calcula el mes con los datos actuales y lo que se reparte de cada vehiculo
    (lo que falte: el sugerido, o nada con sinRepartir). Los carros aprobados
    en el mes reparten lo aprobado y su fondo es la foto. `saldos`: el saldo
    con que arranca cada carro (si no, se calcula mes a mes desde el inicio).

  - **`utilidades.saldosAl(mes, inicio, filasRent)`** · _método_
    Saldo con que arranca cada carro en `mes`: desde el saldo inicial, mes a
    mes. Un carro aprobado deja su saldo final aprobado; uno sin aprobar no
    repartio nada (pasa todo lo que tenia antes de repartir).

  - **`utilidades.exigirAprobable(mes)`** · _método_
    Revisa que un mes se pueda aprobar: desde el inicio (no hace falta cerrarlo en Gastos).

  - **`utilidades.guardarAprobados(mes, ids, repartimos, usuarioId)`** · _método_
    Guarda la aprobacion de unos carros del mes con lo que reparte cada uno (y la foto del mes si ya estan todos).

  - **`utilidades.aprobarVehiculo(mesTexto, vehiculoId, monto, usuarioId)`** · _método_
    Aprueba el reparto de un carro en el mes con lo que de verdad se le repartio (puede ser 0).

  - **`utilidades.anularVehiculo(mesTexto, vehiculoId)`** · _método_
    Anula la aprobacion de un carro (solo su ultimo mes aprobado: los siguientes salen de el).

  - **`utilidades.aprobar(mesTexto, repartimos, usuarioId)`** · _método_
    Aprueba todos los carros que falten del mes con lo que se reparte de cada uno (lo que no venga: el sugerido).

  - **`utilidades.anular(mesTexto)`** · _método_
    Anula la aprobacion de todo el mes (si ningun carro esta aprobado en un mes posterior).

  - **`utilidades.aprobados()`** · _método_
    Meses con el reparto aprobado completo (todos los carros).

  - **`utilidades.fijarCierre(mesTexto, hastaTexto)`** · _método_
    Cambia el dia de cierre del reparto de un mes ({ hasta: "AAAA-MM-DD" }, o
    null = el dia por defecto). El periodo del mes siguiente arranca al dia
    siguiente. No se cambia si este mes o el siguiente ya estan aprobados (aunque sea un solo carro).

  - **`utilidades.fondos()`** · _método_
    Configuracion del fondo de cada vehiculo de la flota propia (base y saldo inicial).

  - **`utilidades.ajusteHistorico()`** · _método_
    El ajuste historico guardado (Reparto a socios > Ajuste historico): los
    parametros, la flota y lo que se cobra, tal como se dejaron en pantalla
    (el calculo se hace en el navegador). null si nunca se ha guardado.

  - **`utilidades.guardarAjusteHistorico(datos, usuarioId)`** · _método_
    Guarda el ajuste historico (un objeto; maximo 2 MB).

  - **`utilidades.guardarFondo(vehiculoId, d)`** · _método_
    Cambia la base, el saldo inicial y el mes desde el que se lleva la cuenta del fondo de un vehiculo ({ base, saldoInicial, nota?, desde? }).

  - **`utilidades.guardarGmf(d)`** · _método_
    Cambia el 4 x 1000 que se descuenta al repartir ({ gmfPorMil }).

  - **`utilidades.participacionesTodas()`** · _método_
    Todas las participaciones (para el calculo).

  - **`utilidades.participaciones()`** · _método_
    Vehiculos de la flota propia con su participacion vigente y su historial.

  - **`utilidades.guardarParticipacion(vehiculoId, d)`** · _método_
    Registra la participacion de un vehiculo desde una fecha ({ desde, partes: [{ socioId, porcentaje }] }),
    que debe sumar 100 %. La anterior se cierra el dia antes; lo que empezaba desde esa fecha se reemplaza.

  - **`utilidades.socios()`** · _método_
    Socios (activos primero).

  - **`utilidades.guardarSocio(d, id)`** · _método_
    Crea o cambia un socio ({ nombre, externo, documento?, nota?, saldoInicial? }). Externo = no hace parte de la empresa, solo de una sociedad.

  - **`utilidades.cuentas()`** · _método_
    Cuenta de cada socio mes a mes: saldo inicial + neto de cada mes aprobado
    - pagos. Lo que no le alcanza (saldo negativo) se acumula para el mes siguiente.

  - **`utilidades.registrarPago(socioId, d, usuarioId)`** · _método_
    Registra un pago a un socio ({ fecha, monto, nota?, soporteUrl? }). Negativo = lo que el socio le devolvio a la empresa.

  - **`utilidades.borrarPago(id)`** · _método_
    Borra un pago a un socio (si se registro por error).

  - **`utilidades.activarSocio(id, activo)`** · _método_
    Activa o desactiva un socio (los inactivos no salen al registrar gastos).

### `src/valorAcordado.ts`

> Valor acordado de un viaje (acuerdos de excedente, ver src/excedentes.ts):
> lo que vale el viaje para liquidar cuando se factura mas (el SICETAC). Sin
> importaciones: lo usan el cuadro y las cuentas de conductores.

- **`sqlAcordadoTarifa(c)`** · _función_
  Valor acordado de la tarifa de un viaje (SQL, alias c = cuadro_viajes), como
  "TIPO|valor": el de la vigencia de la matriz de fletes que rige en la fecha
  del viaje (tarifas_flete_valores), solo si el cliente de la tarifa tiene un
  acuerdo que rige en esa fecha. null si no hay (o esa vigencia no tiene acordado).

- **`valorAcordadoDe(v)`** · _función_
  Lo que vale el viaje para liquidar (null = no tiene acuerdo: vale lo de la
  factura). Manda el escrito a mano; si no, el de la tarifa (TON x toneladas
  de la remision, o FIJO). Un viaje de cruce sin valor acordado vale su flete.

### `src/vigencias.ts`

> Matrices con vigencia (comisiones, ReteICA por cliente, descuento por galon
> de la bomba): un cambio no borra el valor anterior, sino que agrega una fila
> que rige desde una fecha. Cada viaje o anticipo usa el valor vigente en su
> fecha, asi que los viajes viejos conservan el valor que tenian.
>
> - vigenteDesde null: rige desde siempre (las filas de antes de las vigencias).
> - eliminado: desde esa fecha la fila ya no esta en la matriz.

- **`vigentesEn(filas, clave, fecha)`** · _función_
  Las filas que rigen en una fecha: por clave, la de vigenteDesde mas reciente
  que no pase de la fecha (si empatan, la ultima guardada), sin las quitadas.
  Salen en el orden en que se agrego cada clave por primera vez (importa: si un
  cliente aparece dos veces, la matriz usa la primera).

- **`cambiosDeMatriz(actuales, nuevas, claveActual, claveNueva, igual)`** · _función_
  Lo que hay que guardar para pasar de las filas vigentes a las nuevas: las
  que son nuevas o cambiaron (por `igual`) y las claves que ya no estan. Si una
  clave se repite en las nuevas, vale la ultima.

- **`fechaVigencia(x)`** · _función_
  "2026-11-06" valido o null.

<!-- REFERENCIA:FIN -->
