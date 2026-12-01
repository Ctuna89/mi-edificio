; =====================================================================
;  Instalador de Mi Edificio para Windows (NSIS 3).  Se construye con instalador/construir.sh
;  Instala para el usuario actual, sin pedir permisos de administrador:
;    programa → %LOCALAPPDATA%\Programs\Mi Edificio     (incluye Node.js: no hay que instalar nada más)
;    datos    → %LOCALAPPDATA%\MiEdificio\datos         (no se tocan al actualizar ni al desinstalar)
;  Modo servicio (si el computador lo usa conserjería): servicio.ps1, con permiso de administrador, hace que
;  arranque con Windows como "Servicio local" y lleva los datos a %ProgramData%\MiEdificio (carpeta protegida).
; =====================================================================
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef ETAPA
  !define ETAPA "etapa"
!endif
!ifndef SALIDA
  !define SALIDA "MiEdificio-Instalar.exe"
!endif
!define NOMBRE "Mi Edificio"
!define CLAVE_DESINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\MiEdificio"

Name "${NOMBRE}"
BrandingText "${NOMBRE} ${VERSION}"
OutFile "${SALIDA}"
InstallDir "$LOCALAPPDATA\Programs\Mi Edificio"
InstallDirRegKey HKCU "Software\MiEdificio" "Carpeta"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NOMBRE}"
VIAddVersionKey "FileDescription" "Instalador de ${NOMBRE}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Licencia MIT"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"

!define GUIA_NUBE "https://github.com/jlfernandezo/mi-edificio#instalaci%C3%B3n-alternativa-supabase"
Var RadioLocal
Var RadioNube
Var RadioConsSi
Var RadioConsNo
Var EsConserjeria
Var ChkServicio
Var Servicio

!define MUI_ABORTWARNING
!define MUI_ICON "${ETAPA}\icono.ico"
!define MUI_UNICON "${ETAPA}\icono.ico"
!define MUI_WELCOMEPAGE_TITLE "Instalar ${NOMBRE} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "${NOMBRE} es una app para residentes, conserjería, comité y administración de un edificio.$\r$\n$\r$\nEste asistente te preguntará primero dónde quieres que funcione y, si eliges este computador, lo deja instalado y listo para usar.$\r$\n$\r$\nLo habitual es instalarlo en un computador que permanezca encendido, como el de conserjería o administración."
!define MUI_COMPONENTSPAGE_SMALLDESC
!define MUI_FINISHPAGE_TITLE "${NOMBRE} quedó instalado"
!define MUI_FINISHPAGE_TEXT "Al abrirlo se mostrará en tu navegador. La primera persona que cree una cuenta configura el edificio y queda como administradora.$\r$\n$\r$\nSi Windows pregunta por el acceso a la red, permítelo en redes privadas para que otros equipos del edificio puedan entrar.$\r$\n$\r$\nPara que los residentes entren desde sus teléfonos, revisa $\"Acceso desde internet$\" en la documentación."
!define MUI_FINISHPAGE_RUN "$SYSDIR\wscript.exe"
!define MUI_FINISHPAGE_RUN_PARAMETERS "$\"$INSTDIR\abrir.vbs$\""
!define MUI_FINISHPAGE_RUN_TEXT "Abrir ${NOMBRE} ahora"
!define MUI_FINISHPAGE_LINK "Documentación y código fuente"
!define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/jlfernandezo/mi-edificio"

!insertmacro MUI_PAGE_WELCOME
Page custom PaginaDonde PaginaDondeSalir
Page custom PaginaConserjeria PaginaConserjeriaSalir
Page custom PaginaRecomendaciones PaginaRecomendacionesSalir
!insertmacro MUI_PAGE_LICENSE "${ETAPA}\LICENSE.txt"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Spanish"

; Primera decisión: ¿en este computador o en la nube? Este instalador solo hace lo primero;
; para la nube muestra la guía y termina, sin instalar nada. (En modo silencioso no se pregunta.)
Function PaginaDonde
  !insertmacro MUI_HEADER_TEXT "¿Dónde va a funcionar ${NOMBRE}?" "Elige una opción para continuar."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateRadioButton} 0 0 100% 12u "En este computador  (recomendado: más simple)"
  Pop $RadioLocal
  ${NSD_AddStyle} $RadioLocal ${WS_GROUP}
  ${NSD_CreateLabel} 12u 14u 96% 34u "Todo queda instalado y guardado aquí, sin cuentas ni servicios externos. A cambio, este computador debe permanecer encendido y conectado: si se apaga, la app deja de responder. Conviene respaldar los datos en una nube (se configura después, dentro de la app)."
  Pop $0
  ${NSD_CreateRadioButton} 0 56u 100% 12u "En la nube  (avanzado: más complejo)"
  Pop $RadioNube
  ${NSD_CreateLabel} 12u 70u 96% 42u "No depende de este computador, pero hay que crear y configurar cuentas en servicios externos (Supabase y un hosting web), lo que requiere conocimientos técnicos y puede tener costo. Este instalador no lo hace: te muestra la guía y termina sin instalar nada. Es una opción todavía experimental."
  Pop $0
  ${NSD_Check} $RadioLocal
  nsDialogs::Show
FunctionEnd

Function PaginaDondeSalir
  ${NSD_GetState} $RadioNube $0
  ${If} $0 == ${BST_CHECKED}
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "La instalación en la nube se hace a mano, siguiendo la guía del proyecto.$\r$\n$\r$\nAl aceptar se abrirá la guía en el navegador y este instalador se cerrará sin instalar nada.$\r$\n$\r$\nSi prefieres la opción simple, cancela y elige $\"En este computador$\"." IDCANCEL seguir_aqui
    ExecShell "open" "${GUIA_NUBE}"
    Quit
    seguir_aqui:
    Abort
  ${EndIf}
FunctionEnd

; ¿Lo usan los conserjes? Si es así, se muestran recomendaciones y se ofrece el modo servicio
Function PaginaConserjeria
  ${If} ${FileExists} "$INSTDIR\servicio.json"
    StrCpy $Servicio 1   ; ya está en modo servicio: una actualización lo mantiene
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "¿Quién usará este computador?" "Así te recomendamos cómo dejarlo protegido."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 20u "¿Vas a instalarlo en un PC que usan o usarán los conserjes?"
  Pop $0
  ${NSD_CreateRadioButton} 0 24u 100% 12u "Sí, lo usan o lo usarán los conserjes"
  Pop $RadioConsSi
  ${NSD_AddStyle} $RadioConsSi ${WS_GROUP}
  ${NSD_CreateRadioButton} 0 40u 100% 12u "No, solo lo usa la administración"
  Pop $RadioConsNo
  ${NSD_CreateLabel} 0 62u 100% 40u "Dentro de la app, cada conserje ve solo lo de conserjería. Pero en el computador donde funciona Mi Edificio también se guardan los datos del edificio: si lo comparten, conviene protegerlos además desde Windows."
  Pop $0
  ${NSD_Check} $RadioConsNo
  nsDialogs::Show
FunctionEnd
Function PaginaConserjeriaSalir
  ${NSD_GetState} $RadioConsSi $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $EsConserjeria 1
  ${Else}
    StrCpy $EsConserjeria 0
    StrCpy $Servicio 0
  ${EndIf}
FunctionEnd

Function PaginaRecomendaciones
  ${If} $EsConserjeria != 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Recomendaciones para un computador de conserjería" "Para que los conserjes lo usen sin acceder a los datos del edificio."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 84u "1. Haz esta instalación desde la cuenta de Windows de la administración (con contraseña), no desde la de conserjería.$\r$\n2. Crea una cuenta de Windows $\"Conserjería$\" de tipo estándar, sin permisos de administrador (Configuración → Cuentas → Otros usuarios).$\r$\n3. Cada conserje entra a la app con su propia cuenta y cierra sesión al terminar el turno. No dejes abierta la sesión de la administración en ese navegador.$\r$\n4. Activa la verificación en dos pasos en las cuentas de administración y del comité.$\r$\n5. Cifra el disco (BitLocker) y usa bloqueo de pantalla."
  Pop $0
  ${NSD_CreateCheckbox} 0 90u 100% 12u "Instalar como servicio de Windows (recomendado)"
  Pop $ChkServicio
  ${NSD_Check} $ChkServicio
  ${NSD_CreateLabel} 12u 104u 96% 36u "Mi Edificio arrancará al encender el computador, sin que nadie inicie sesión, y sus datos quedarán en una carpeta que la cuenta de conserjería no puede abrir. Windows pedirá permiso de administrador. Si ya usabas Mi Edificio en esta cuenta, sus datos se traspasan."
  Pop $0
  nsDialogs::Show
FunctionEnd
Function PaginaRecomendacionesSalir
  ${NSD_GetState} $ChkServicio $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $Servicio 1
  ${Else}
    StrCpy $Servicio 0
  ${EndIf}
FunctionEnd

; Ejecuta servicio.ps1 con permiso de administrador (Windows lo pide) y espera; devuelve "ok" o el error en $0
!macro ModoServicio ACCION
  Delete "$INSTDIR\servicio-resultado.txt"
  ReadEnvStr $1 USERNAME
  ReadEnvStr $2 USERDOMAIN
  ExecShellWait "runas" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\servicio.ps1" -Accion ${ACCION} -Programa "$INSTDIR" -DatosUsuario "$LOCALAPPDATA\MiEdificio\datos" -LlaveUsuario "$APPDATA\MiEdificio" -Perfil "$PROFILE" -Usuario "$2\$1"' SW_HIDE
  StrCpy $0 "Windows no dio el permiso de administrador o el script no terminó."
  ${If} ${FileExists} "$INSTDIR\servicio-resultado.txt"
    FileOpen $3 "$INSTDIR\servicio-resultado.txt" r
    FileRead $3 $0
    FileClose $3
  ${EndIf}
!macroend

; Detiene el servidor si está corriendo (para actualizar o desinstalar sin archivos en uso)
!macro DetenerServidor
  ${If} ${FileExists} "$INSTDIR\node.exe"
  ${AndIf} ${FileExists} "$INSTDIR\local\lanzar.mjs"
    DetailPrint "Deteniendo ${NOMBRE}, si está en uso…"
    nsExec::Exec '"$INSTDIR\node.exe" "$INSTDIR\local\lanzar.mjs" detener'
    Pop $0
  ${EndIf}
!macroend

Section "${NOMBRE} (requerido)" SecPrincipal
  SectionIn RO
  !insertmacro DetenerServidor
  ; una actualización reemplaza el programa completo; los datos viven en otra carpeta
  RMDir /r "$INSTDIR\web"
  RMDir /r "$INSTDIR\local"
  RMDir /r "$INSTDIR\supabase"
  SetOutPath "$INSTDIR"
  File /r "${ETAPA}\*.*"
  WriteUninstaller "$INSTDIR\desinstalar.exe"
  WriteRegStr HKCU "Software\MiEdificio" "Carpeta" "$INSTDIR"
  WriteRegStr HKCU "${CLAVE_DESINST}" "DisplayName" "${NOMBRE}"
  WriteRegStr HKCU "${CLAVE_DESINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${CLAVE_DESINST}" "Publisher" "Mi Edificio (código abierto)"
  WriteRegStr HKCU "${CLAVE_DESINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${CLAVE_DESINST}" "UninstallString" '"$INSTDIR\desinstalar.exe"'
  WriteRegStr HKCU "${CLAVE_DESINST}" "URLInfoAbout" "https://github.com/jlfernandezo/mi-edificio"
  WriteRegDWORD HKCU "${CLAVE_DESINST}" "NoModify" 1
  WriteRegDWORD HKCU "${CLAVE_DESINST}" "NoRepair" 1
  CreateDirectory "$SMPROGRAMS\${NOMBRE}"
  CreateShortcut "$SMPROGRAMS\${NOMBRE}\Abrir ${NOMBRE}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\abrir.vbs"' "$INSTDIR\icono.ico"
  CreateShortcut "$SMPROGRAMS\${NOMBRE}\Detener ${NOMBRE}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\detener.vbs"' "$INSTDIR\icono.ico"
  CreateShortcut "$SMPROGRAMS\${NOMBRE}\Desinstalar ${NOMBRE}.lnk" "$INSTDIR\desinstalar.exe"
  ; modo servicio pedido ahora (no en una actualización, que ya lo trae)
  ${If} $Servicio == 1
  ${AndIfNot} ${FileExists} "$INSTDIR\servicio.json"
    DetailPrint "Activando el modo servicio (Windows pedirá permiso de administrador)…"
    !insertmacro ModoServicio instalar
    ${If} ${FileExists} "$INSTDIR\servicio.json"
      Delete "$SMSTARTUP\${NOMBRE}.lnk"
      DetailPrint "$0"
    ${Else}
      StrCpy $Servicio 0
      MessageBox MB_ICONEXCLAMATION "No se pudo activar el modo servicio:$\r$\n$0$\r$\n$\r$\nMi Edificio quedó instalado de la forma habitual (arranca al iniciar sesión en esta cuenta). Puedes volver a ejecutar el instalador para intentarlo de nuevo."
    ${EndIf}
  ${EndIf}
  ; instalación silenciosa (actualización con un clic): no hay página final, así que se inicia aquí
  IfSilent 0 +2
  Exec '"$SYSDIR\wscript.exe" "$INSTDIR\iniciar.vbs"'
SectionEnd

Section "Iniciar junto con Windows" SecInicio
  ; en modo servicio lo inicia la tarea programada, no la sesión de esta cuenta
  ${IfNot} ${FileExists} "$INSTDIR\servicio.json"
    CreateShortcut "$SMSTARTUP\${NOMBRE}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\iniciar.vbs"' "$INSTDIR\icono.ico"
  ${EndIf}
SectionEnd

Section "Acceso directo en el escritorio" SecEscritorio
  CreateShortcut "$DESKTOP\${NOMBRE}.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\abrir.vbs"' "$INSTDIR\icono.ico"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecPrincipal} "La app, su servidor, Node.js y el programa para el acceso desde internet. No requiere instalar nada más."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecInicio} "Recomendado: el servidor parte solo cuando este usuario inicia sesión en Windows, para que la app esté siempre disponible."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecEscritorio} "Un ícono en el escritorio para abrir la app en el navegador."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  !insertmacro DetenerServidor
  ${If} ${FileExists} "$INSTDIR\servicio.json"
    !insertmacro ModoServicio quitar
  ${EndIf}
  Delete "$SMSTARTUP\${NOMBRE}.lnk"
  Delete "$DESKTOP\${NOMBRE}.lnk"
  RMDir /r "$SMPROGRAMS\${NOMBRE}"
  ; solo lo que instalamos: nunca la carpeta completa, por si alguien eligió una con otras cosas
  RMDir /r "$INSTDIR\web"
  RMDir /r "$INSTDIR\local"
  RMDir /r "$INSTDIR\supabase"
  ; node.exe puede seguir ocupado un instante después de detener el servidor
  StrCpy $1 0
  borrar_node:
    Delete "$INSTDIR\node.exe"
    ${If} ${FileExists} "$INSTDIR\node.exe"
    ${AndIf} $1 < 20
      IntOp $1 $1 + 1
      Sleep 500
      Goto borrar_node
    ${EndIf}
  Delete "$INSTDIR\cloudflared.exe"
  Delete "$INSTDIR\abrir.vbs"
  Delete "$INSTDIR\iniciar.vbs"
  Delete "$INSTDIR\detener.vbs"
  Delete "$INSTDIR\icono.ico"
  Delete "$INSTDIR\instalado.txt"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\LEEME.txt"
  Delete "$INSTDIR\servicio.ps1"
  Delete "$INSTDIR\servicio-resultado.txt"
  Delete "$INSTDIR\desinstalar.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${CLAVE_DESINST}"
  DeleteRegKey HKCU "Software\MiEdificio"
  IfSilent +2
  MessageBox MB_ICONINFORMATION "${NOMBRE} se desinstaló.$\r$\n$\r$\nLos datos de tu edificio se conservan en:$\r$\n$LOCALAPPDATA\MiEdificio\datos$\r$\n(o, si estaba en modo servicio, en C:\ProgramData\MiEdificio)$\r$\n$\r$\nBorra esa carpeta solo si ya no los necesitas."
SectionEnd
