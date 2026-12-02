# Cambios

## Sin publicar

- **Invitaciones por correo** (instalación local): la administración crea la cuenta de un residente, del comité o de conserjería desde Administración → Usuarios ("Invitar", de a una o varias a la vez pegando `depto; nombre; correo; rol`), desde el Registro ("Invitar a la app", para un copropietario o arrendatario con correo y sin cuenta, que queda vinculado a su ficha) o en el último paso del asistente de configuración. A la persona le llega un correo con un enlace para elegir su contraseña (vale 7 días y sirve una sola vez), lo que puede hacer en la app según su rol y una guía para dejarla como ícono en su teléfono (iPhone y Android). Entra ya aprobada. Usuarios muestra las invitaciones sin activar, con "Reenviar" (manda un enlace nuevo y anula el anterior). El enlace no queda guardado en la cola de correos: se pone al momento de enviarlo.
- **Correo de bienvenida** al aprobar una cuenta que se registró sola, con lo que puede hacer y la guía del teléfono. **Correo con las nuevas funciones** al pasar a alguien al comité, a conserjería o a la administración (al comité y la administración les recomienda activar la verificación en dos pasos). Funciona también con Supabase.
- **Mi cuenta → "Mi Edificio en tu teléfono"**: pasos para agregar la app a la pantalla de inicio, primero los del teléfono que se está usando, y en Android un botón "Instalar ahora" cuando el navegador lo permite.
- Servidor local: al guardar varias filas de una vez en que no todas traen los mismos campos, lo que falta en una fila toma el valor por defecto de la columna (antes quedaba vacío y la base de datos podía rechazar la fila).

## 0.5.2 — 2026-12-01

- **Nueva dirección del proyecto**: https://github.com/jlfernandezo/mi-edificio. La app busca las versiones nuevas y descarga los instaladores desde ahí, y los enlaces del instalador y la documentación apuntan a ella. **Quien tenga la 0.5.1 o una anterior debe instalar esta versión a mano una vez** (descargándola desde Releases); después, la actualización con un clic vuelve a funcionar.

## 0.5.1 — 2026-12-01

- **Fechas según el día en Chile**: un convenio propuesto o un pago registrado entre las 21:00 y la medianoche quedaba con la fecha del día siguiente (la del servidor, en UTC), y el convenio cobraba un día más de interés.
- **Computador compartido con conserjería**: el instalador pregunta "¿Vas a instalarlo en un PC que usan o usarán los conserjes?". Si la respuesta es sí, muestra las recomendaciones (instalar desde la cuenta de Windows de la administración, una cuenta estándar para conserjería, una cuenta de la app por conserje, verificación en dos pasos, BitLocker) y ofrece el **modo servicio**: Mi Edificio arranca al encender el computador, sin que nadie inicie sesión, con la cuenta de pocos privilegios "Servicio local", y sus datos pasan a `C:\ProgramData\MiEdificio`, que las cuentas de conserjería no pueden abrir. Los datos de una instalación anterior se traspasan, el respaldo en la nube sigue funcionando y queda un acceso en el escritorio de todos los usuarios. La tarjeta de Seguridad indica si está activo.

## 0.5.0 — 2026-11-30

- **Identidad verificada en persona** (Registro): la administración marca que vio la cédula original de un copropietario y que su RUT coincide, sin guardar copia; queda quién verificó y cuándo. Si cambia el RUT, la marca se anula.
- **Opciones del edificio** (asistente de configuración y Administración → Edificio → Opciones): **pedir la cédula de identidad** de cada copropietario (por defecto no; se guarda solo la última de cada persona y, al desactivarla, se borran todas) y **permitir fondos en negativo** (por defecto no: la app avisa que no hay saldo suficiente).
- **Comunidad conectada** (nueva sección): los documentos de cada unidad en un solo lugar. Seguros de la unidad con aseguradora, número, coberturas y vigencia; certificado de dominio vigente y foto de la cédula de identidad de cada copropietario, una vez al año. El propietario los sube (quedan en revisión) y la administración los acepta o rechaza, o los carga ella misma. Las cédulas solo las ven la administración y la propia unidad. Reemplaza a la pestaña "Unidades" de Seguros, que queda solo con las pólizas del edificio.
- **Registro**: muestra los documentos del año de cada unidad y permite subirlos; la falta del certificado de dominio o de una cédula aparece entre los datos pendientes. El inicio del propietario le recuerda subirlos.
- **Fondos** (nueva sección del menú, antes una pestaña de Finanzas): saldos, aportes por período, últimos usos y lo de cada unidad. **Cada fondo se contabiliza de dos maneras**: lo cobrado a la comunidad y lo recaudado, que es la parte del fondo en cada pago de las unidades (proporcional a lo cobrado, también en convenios), asociada a la unidad. Se elige con "Contabilizar por"; la tabla por unidad muestra lo recaudado de lo cobrado y lo que falta. La rendición mensual muestra ambos. El saldo de referencia es el cobrado, y **un fondo puede quedar en negativo** si se usa más de lo que tiene (antes se impedía).
- **Boleta con glosas**: el aviso de cobro (pantalla, inicio, PDF y Excel) separa el **gasto común**, los **fondos** y los cargos propios de la unidad, cada uno con su detalle y subtotal. El resumen del período y su prorrateo muestran gasto común y fondos por separado. Los fondos se mantienen en el presupuesto y la rendición.

## 0.4.0 — 2026-11-30

- **Comunidad: el chat de los vecinos.** Participan residentes, propietarios y comité; **el comité decide si la administración y la conserjería participan**, y cada cambio se anuncia en el mismo chat. Mensajes con respuestas y fotos; no se editan: su autor o el comité los retiran (queda "Mensaje retirado" y el comité conserva lo que decía, por si hay que revisar un abuso). El inicio avisa los mensajes nuevos. **Cifrado de extremo a extremo**: mensajes y fotos se cifran en el teléfono de quien escribe y solo los participantes pueden leerlos (ni el servidor ni los respaldos). La llave de cada persona queda protegida con la contraseña de su cuenta, así que se abre sola al entrar desde cualquier equipo; al cambiar la contraseña se conserva. La administración solo recibe la llave de alguien del comité; si sale, la llave se renueva. Cada entrada, salida o cambio de llave se anuncia, y cada uno puede ver la huella de su llave para compararla en persona. El chat no pasa por la bitácora de auditoría y se borra al año.
- **Avisos entre vecinos**: venta, regalo, busco, servicios y préstamos, con fotos, precio y un contacto opcional (con enlace para llamar y WhatsApp). Vencen a los 30 días (se renuevan), se marcan reservados o cerrados, y el comité o la administración pueden ocultar uno con un motivo. La comunidad no participa en los acuerdos ni en los pagos.
- **Técnicos recomendados**: gasfíter, electricista, cerrajero, gas y otros oficios que recomiendan los vecinos, con teléfono de trabajo, estrellas y opiniones (una por persona), filtro por oficio y marca de instalador autorizado SEC. También los ve la conserjería, útil en una emergencia.
- **Calendario de mantenciones** (Mantención → Calendario), al estilo de un planificador: vista de mes o de semana con las órdenes de trabajo, el plan preventivo proyectado de cada activo y los vencimientos de contratos, con un color por empresa y filtros. La administración arrastra una orden (o una mantención del plan) a un día para programarla; las órdenes sin fecha esperan en un panel lateral. La empresa recibe el aviso y confirma la visita con su hora; si la administración la cambia después, la empresa debe confirmarla de nuevo. Las atrasadas se marcan. En el teléfono se programa desde el detalle de la orden. Se exporta a Outlook, Google Calendar o el teléfono (.ics).
- **Aviso a los residentes de una mantención** (p. ej. ascensores): cada orden de trabajo puede avisar a la comunidad, con un mensaje propio. Se sugiere marcado cuando el activo afecta a todos (ascensor, agua, luz, gas, portón…). Al confirmarse la visita se publica un comunicado con la fecha y la hora (y, si se elige, por correo) con notificación al teléfono; si cambia la fecha o se posterga se avisa de nuevo, y la tarde anterior llega un recordatorio. La empresa no puede quitar el aviso.
- **La conserjería espera a los técnicos**: la visita confirmada de una orden aparece sola en Ingresos como programada para ese día (con la hora y el lugar), y en el inicio de conserjería entre "Proveedores que vienen hoy"; se actualiza si cambia de fecha y desaparece si se cancela.
- La administración puede **confirmar ella misma la visita** con fecha y hora, para empresas que no usan la app.
- Servidor local: al guardar varias filas de una vez se guardaban solo las columnas de la primera (ahora todas, como en Supabase).

## 0.3.2 — 2026-11-27

- **Revisión de seguridad** (servidor, base de datos y app) y sus correcciones: bloqueo por cuenta tras 10 fallos; confirmar la identidad antes de cambios delicados; solo nombres de host conocidos (DNS rebinding); respaldo solo en carpetas del propio computador; la contraseña del correo no se envía a un servidor nuevo; política CSP más estricta y valores escapados; topes para archivos importados; el comité no decide sobre su propia unidad; la mesa de asamblea solo registra y vota por quienes están en la sala; votos de propietarios por unidad; historial de incidencias que solo se agrega y fotos solo de su carpeta; nombres de propietarios visibles solo para el personal y la propia unidad; plazos mínimos para la bitácora (24 meses) y el libro de novedades (60), con registro de cada depuración.
- **Contraseñas de 12 caracteres o más** para cuentas nuevas y cambios; a quien tenga una más corta el inicio le pide cambiarla. **Cerrar sesiones**: cada persona puede cerrar su sesión en los demás dispositivos (Mi cuenta) y la administración todas las de una cuenta (Usuarios); bloquear una cuenta cierra sus sesiones al instante.
- **Claves de la configuración cifradas**: la contraseña del correo, el token del túnel, la llave del respaldo, la clave privada de las notificaciones y el secreto de la instalación se guardan cifrados (AES-256-GCM) con una llave que vive fuera de la carpeta de datos; en Windows la protege además DPAPI con la cuenta de Windows. Las instalaciones existentes se cifran solas al actualizar.
- **Tarjeta de Seguridad** (Administración → Edificio): revisa HTTPS, verificación en dos pasos de la administración y el comité, respaldo, claves cifradas y cifrado del disco (BitLocker), con una guía para proteger el computador.
- **Ninguna comunicación sin cifrar**: el servidor local atiende la app solo en el mismo computador; desde cualquier otro equipo, también dentro del edificio, se entra únicamente por la dirección segura (HTTPS). Por la red local sin cifrar solo se muestra cómo entrar, sin la app ni la API. El correo se envía siempre cifrado (TLS 1.2 o más), salvo hacia un servidor en el mismo computador. **Si hoy usas la app por la red del edificio (http://192.168…), activa antes el acceso desde internet.**
- **Verificación en dos pasos** (voluntaria): en Mi cuenta se activa con el código QR de una app de autenticación (Google Authenticator, Microsoft Authenticator u otra); se entregan 10 códigos de respaldo de un solo uso. En la instalación local un código no sirve dos veces, el desafío se anula tras 5 intentos y la administración puede quitarla a quien perdió el teléfono (queda en la bitácora y cierra sus sesiones). En Supabase usa los factores TOTP de Supabase Auth.

## 0.3.1 — 2026-11-26

- **Facturas de proveedores** (Finanzas → Facturas): se sube el XML de la factura electrónica del SII (uno o varios documentos, cualquier codificación) y la app lee emisor, folio, fecha, vencimiento, neto, IVA, total y detalle; también se registran a mano. Se ligan al proveedor por su RUT (o lo crean), no se duplican, quedan por pagar y al pagarlas pasan al flujo de caja; en la cartola, un cargo con el mismo total se marca como el pago de la factura, con un solo egreso. Aviso de facturas vencidas.
- **Plantillas de documentos** (Administración → Plantillas): cartas de cobranza, avisos, citaciones y actas con variables que se completan solas por unidad (deuda, detalle por período, datos para transferir…); seis ejemplos para partir; se imprimen una página por unidad o se envían por correo a una unidad, a las morosas, a todas o a las elegidas (cobranzas y citaciones como notificación formal).
- **Ingresos de proveedores en portería**: conserjería registra quién entra (empresa, persona, RUT y patente validados, motivo, destino o unidad) con hora de entrada y salida; la administración y el comité programan visitas que conserjería ve en su inicio; la entrega de turno avisa quién sigue dentro; búsqueda y Excel.
- **Varias unidades por persona**: la administración agrega a una cuenta otras unidades (un segundo depto, un estacionamiento o una bodega con alícuota propia), con el rol en cada una. La persona ve el saldo de todas en su inicio, elige cuál está usando con un selector y recibe los avisos y correos de todas.
- **Comunicados por correo y con lectura registrada**: al publicar se puede enviar también por correo a toda la comunidad (cuentas y Registro de copropietarios, una vez por persona); la app registra qué unidades lo abrieron, y en los importantes cada unidad confirma con "Lo leí" y el inicio se lo recuerda. La administración y el comité ven qué unidades faltan.

## 0.3.0 — 2026-11-26

- **Libro de novedades** de conserjería que no se puede editar ni borrar, con turnos: entrega con pendientes y resumen automático, y recepción registrada.
- **Fichas de las unidades**: vehículos y mascotas registrados por cada unidad, bodegas y estacionamientos asignados por la administración, con buscador para conserjería.
- **Emergencias**: plan con teléfonos, punto de encuentro, instrucciones y documento; responsables por zona; consulta registrada de quienes necesitan ayuda para evacuar; simulacros; resumen imprimible.
- **Proveedores y contratos**: contratos, certificaciones, mantenciones y garantías con vencimiento, aviso configurable, renovación y costo mensual comprometido.
- **Cartola bancaria**: importación desde Excel o CSV, unidad sugerida por RUT, unidad mencionada, nombre, monto o pagador conocido; al confirmar se registran los pagos con un solo comprobante; los cargos pasan al flujo de caja; sin duplicados y con deshacer.
- **Presupuesto anual** por categoría y mes, comparado con lo gastado.
- **Rendición de cuentas mensual** imprimible: gastos, caja, fondos, morosidad, presupuesto y conciliación.
- **Correo en la instalación con Supabase**: Edge Function `correos` que envía la cola por SMTP (puerto 465) o Resend, llamada cada minuto por pg_cron.
- **Avisos de cobro por correo**: al publicar el gasto común, a cada unidad su monto, vencimiento y saldo anterior; recordatorio antes del vencimiento y aviso de atraso configurables; comprobante por cada pago.
- **Comprobante de pago** imprimible con número, para la unidad y la administración.
- **Certificados de deuda o de no deuda** con folio correlativo y detalle, emitidos por la administración y visibles para la unidad.
- **Envío de correos** (instalación local): la administración conecta una cuenta de Gmail, Outlook o el correo del edificio y la app envía sola las notificaciones formales (multas, suspensión de luz, citaciones a asamblea, registro de copropietarios, solicitudes de datos), con constancia de cada envío, reintentos y correo de prueba.
- **Asambleas** (adaptado de CactusOne): citación con plazo, poderes simples revocables, representación del arrendatario, asistencia y quórum en vivo ponderado por alícuota, votaciones por moción con la mayoría de cada tipo de sesión (solo unidades hábiles), votos inmodificables, acta con plazo de firma y casos por inasistencia.
- **Registro de copropietarios, arrendatarios y ocupantes** (Ley 21.442 y Decreto 7; adaptado de CactusOne): RUT validado, correo para notificaciones, permanencia y arriendo; los propietarios informan cambios y confirman cada año; requerimiento anual, panel de faltantes, exportación registrada y declaración de representación en asambleas.
- **Módulos activables**: cada módulo opcional puede estar activo, solo para el personal o apagado.
- **Suspensión de luz por morosidad** (adaptado de CactusOne): solo con 3 o más cuotas de gasto común impagas, nunca a unidades con electrodependientes u oxígeno medicinal, con aprobación del comité, aviso previo de 5 días corridos y reposición al día hábil siguiente del pago o convenio; avisos y cartas imprimibles. **Registro reservado de condiciones especiales** con consentimiento expreso, consultable por conserjería en emergencias con motivo registrado.
- **Seguros** (adaptado de CactusOne): pólizas del edificio con alerta si falta la de incendio obligatoria, avisos a 60, 30 y 15 días y cada día la última semana, y registro de siniestros; documentos de cada unidad (póliza propia, certificado de dominio) revisados por la administración, con panel de cumplimiento y aviso al propietario 30 días antes del vencimiento.
- **Ley 21.719 de datos personales** (adaptado de CactusOne): bitácora de auditoría que no se puede modificar, teléfonos visibles solo para la persona y la administración (conserjería y comité los consultan con un motivo registrado), consentimientos con el texto aceptado, y solicitudes de acceso, rectificación, supresión, oposición, portabilidad o bloqueo con plazo de 30 días.
- **Multas con debido proceso** (adaptado de CactusOne): catálogo de conductas en UTM o UF, caso con evidencia, notificación de cargos, descargos en días hábiles, resolución fundada, aprobación del comité, reincidencia, infracciones permanentes y derivación al Juzgado de Policía Local. Lo cobrado va al fondo de reserva. Las multas ya no se pueden cargar a mano.
- **Reparto por ítem**: cada ítem del gasto común se reparte por alícuota, en partes iguales, según consumo (con un % fijo opcional por alícuota) o solo entre algunas unidades. La suma cuadra al peso.
- **Lecturas de medidores**: agua caliente, calefacción, gas u otros. Cada mes se anota lo que marca el medidor y el consumo es la diferencia con el mes anterior (nunca negativo). Cambio de medidor: consumo = (última del retirado − mes anterior) + (actual − inicial del nuevo). Conserjería y administración las ingresan o pegan desde Excel; la app avisa consumos raros y faltantes, y bloquea las lecturas de un período publicado.
- **Fondos**: fondo de reserva, mantención y otros, con aporte sugerido en %, aportes automáticos al publicar el período, usos (con egreso en el flujo de caja) y ajustes. La comunidad ve los saldos.
- **Cargos individuales**: multas, arriendo de espacios comunes y otros cobros que se suman al gasto común de la unidad. El arriendo se carga solo al aprobarse una reserva con costo. Rebajas y condonaciones con motivo.
- El residente ve el desglose de su cobro con sus consumos y cargos; el Excel del período trae el prorrateo ítem por ítem.
- **Inicio según el rol**: el residente ve de entrada su gasto común del mes (monto, vencimiento, estado y deuda anterior) y lo que tiene pendiente; administración, comité y conserjería ven lo que requiere su atención (solicitudes, reservas por aprobar, morosidad, borradores, lecturas faltantes, encomiendas, estacionamientos excedidos…) con enlace directo.
- **Montos y decimales a la chilena** en los formularios: punto de miles al escribir montos y coma decimal en alícuotas, tasas y lecturas. Los períodos se eligen con los meses escritos en español.
- **Accesibilidad**: texto secundario más oscuro (cumple contraste AA) y más grande, botones y campos de al menos 44 px en pantallas táctiles, y acciones como anular o rebajar convertidas en botones.

## 0.2.1 — 2026-11-23

- **Votaciones de asamblea**: al crear una encuesta se elige si es un sondeo (un voto por unidad, secreto) o materia de asamblea, donde el voto pesa según la alícuota y se ve qué votó cada unidad. Detalle descargable en Excel.
- **Horas bloqueadas en los espacios**: bloqueos semanales por aseo, mantención u otro motivo, varios por día, y opción de espacio abierto las 24 horas.
- **Interés por mora**: tasa mensual definida por la administración, calculada por día sobre lo impago; se paga o se condona, y queda registrado.
- Capturas de pantalla en el README.

## 0.2.0 — 2026-11-22

- **Instalación local**: un solo programa (`local/`) sirve la app y guarda la base de datos y los archivos en una carpeta del computador del edificio, sin servicios en la nube. Incluye cuentas, permisos, archivos con enlaces firmados, avisos en vivo, notificaciones, tareas programadas y respaldo diario. Supabase queda como instalación alternativa.
- **Un solo edificio por instalación**: se elimina el soporte multi-edificio y los códigos de invitación. La primera cuenta crea el edificio; las siguientes piden acceso.
- **Actualizaciones seguras**: copia automática antes de actualizar, cambios de la base de datos "todo o nada", página de mantención con instrucciones si algo falla, y bloqueo de versiones antiguas sobre datos más nuevos. La app avisa cuando hay una versión nueva y, en Windows, se actualiza con un clic.
- **Acceso desde internet integrado**: desde la app se conecta una dirección fija con el dominio del edificio, pegando el token de un túnel de Cloudflare. El servidor maneja el túnel y lo reconecta solo.
- **Instalador para Windows**: asistente que instala todo (incluye Node.js), incluye el programa del túnel, crea accesos para abrir y detener, y puede dejarlo iniciando con Windows. Su primer paso pregunta si la app va a funcionar en este computador (simple, debe quedar encendido) o en la nube (más complejo; muestra la guía y no instala nada). Se adjunta a cada versión publicada.
- En local, la administración restablece las contraseñas olvidadas.
- **Respaldo en la nube**: copia diaria cifrada de base de datos y archivos en una carpeta de OneDrive, Google Drive u otra nube, con advertencia si la carpeta no parece sincronizada, hora del respaldo elegida por la administración, paso propio en el asistente y restauración en un computador nuevo.

## 0.1.1 — 2026-11-22

- Finanzas: pagos registrados por la administración (con abonos parciales y anulación), convenios de pago para unidades morosas con aceptación del residente, panel de estado económico y flujo de caja mensual y anual con exportación a Excel.
- Estado de cuenta de la unidad en Gastos comunes.

## 0.1.0 — 2026-11-22

Primera versión publicada. Probada con pruebas automáticas locales; aún no se ha desplegado en un proyecto Supabase real.

### Módulos

- Gastos comunes con prorrateo por alícuota, estado de pago y exportación a PDF y Excel.
- Reservas de espacios comunes, incidencias con fotos, mensajes por canal, comunicados, documentos y encomiendas.
- Encuestas del comité: un voto por unidad, resultados solo como totales.
- Visitas con QR de acceso, lectura con cámara en conserjería y opción de estacionamiento con patente obligatoria configurable.
- Estacionamientos de visita: tablero de ocupación, tiempos configurables, aviso al residente y luego a administración y comité.
- Rondas NFC y bitácora; mantención con activos, plan preventivo y órdenes de trabajo para empresas externas.
- Asistente de configuración inicial en 7 pasos para un edificio nuevo.

### Plataforma

- Varios edificios por instalación, aislados por políticas RLS; se unen con enlace o código de invitación.
- Notificaciones push (Web Push) mediante triggers y una Edge Function opcional.
- Fotos y documentos en un bucket privado, con URLs firmadas y permisos por archivo.
- Reglas de negocio impuestas en la base de datos: aprobaciones, estados iniciales, horas y avisos.
- Protección de datos personales: aviso de privacidad por edificio, descarga de datos propios, eliminación de cuenta y plazos de conservación definidos por la administración.
- Política CSP, `supabase-js` con versión fija e integridad, y pruebas del esquema en CI.
- `schema.sql` migra solo las instalaciones anteriores de un solo edificio.
