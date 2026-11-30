# Modo servicio de Mi Edificio (Windows). Lo ejecuta el instalador con permisos de administrador.
#   instalar: Mi Edificio arranca junto con Windows, sin que nadie inicie sesión, con la cuenta de pocos privilegios
#             "Servicio local". Sus datos quedan en una carpeta que solo pueden abrir ese servicio, la cuenta de
#             Windows que lo instaló (la administración) y los administradores: una cuenta de conserjería no.
#   quitar:   elimina la tarea programada y el acceso del escritorio público. Los datos se conservan.
param(
  [Parameter(Mandatory = $true)][ValidateSet('instalar', 'quitar')][string]$Accion,
  [Parameter(Mandatory = $true)][string]$Programa,
  [string]$DatosUsuario = '',   # datos de la instalación anterior, por usuario (se traspasan)
  [string]$LlaveUsuario = '',   # carpeta de la llave de la configuración de esa instalación
  [string]$Perfil = '',         # perfil de quien instala: para encontrar sus carpetas de nube
  [string]$Usuario = ''         # cuenta de Windows de quien instala (DOMINIO\usuario)
)
$ErrorActionPreference = 'Stop'
$Resultado = Join-Path $Programa 'servicio-resultado.txt'
function Fin([bool]$ok, [string]$msg) {
  Set-Content -LiteralPath $Resultado -Value ((@('error', 'ok')[[int]$ok]) + ' ' + $msg) -Encoding UTF8
  exit ([int](-not $ok))
}
try {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fin $false 'Se necesitan permisos de administrador.' }

  $Base = Join-Path $env:ProgramData 'MiEdificio'
  $Datos = Join-Path $Base 'datos'
  $LlaveDir = Join-Path $Base 'llave'
  $Llave = Join-Path $LlaveDir 'llave.bin'
  $Tarea = 'Mi Edificio'
  $Acceso = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'Mi Edificio.url'
  # Cuentas por su identificador (los nombres cambian con el idioma de Windows)
  $SidServicio = 'S-1-5-19'; $SidAdmins = 'S-1-5-32-544'; $SidSistema = 'S-1-5-18'
  $NombreServicio = (New-Object Security.Principal.SecurityIdentifier $SidServicio).Translate([Security.Principal.NTAccount]).Value

  if ($Accion -eq 'quitar') {
    Unregister-ScheduledTask -TaskName $Tarea -Confirm:$false -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $Acceso -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $Programa 'servicio.json') -Force -ErrorAction SilentlyContinue
    Fin $true "Modo servicio quitado. Los datos siguen en $Datos"
  }

  # 1. Carpetas protegidas, sin heredar permisos: el servicio, quien instaló y los administradores
  New-Item -ItemType Directory -Force -Path $Datos, $LlaveDir | Out-Null
  $quien = if ($Usuario) { $Usuario } else { "$env:USERDOMAIN\$env:USERNAME" }
  & icacls $Base /inheritance:r /grant:r "*${SidServicio}:(OI)(CI)M" "*${SidAdmins}:(OI)(CI)F" "*${SidSistema}:(OI)(CI)F" "${quien}:(OI)(CI)M" | Out-Null
  if ($LASTEXITCODE -ne 0) { Fin $false 'No se pudieron fijar los permisos de la carpeta de datos.' }
  # la llave de la configuración, aparte de los datos y solo para el servicio y los administradores
  & icacls $LlaveDir /inheritance:r /grant:r "*${SidServicio}:(OI)(CI)M" "*${SidAdmins}:(OI)(CI)F" "*${SidSistema}:(OI)(CI)F" | Out-Null

  # 2. El programa queda donde se instaló; el servicio solo necesita leerlo
  & icacls $Programa /grant "*${SidServicio}:(OI)(CI)RX" | Out-Null

  # 3. Traspaso de una instalación anterior por usuario (si la carpeta nueva está vacía)
  $avisos = @()
  if ($DatosUsuario -and (Test-Path -LiteralPath (Join-Path $DatosUsuario 'config.json')) -and -not (Test-Path -LiteralPath (Join-Path $Datos 'config.json'))) {
    & robocopy $DatosUsuario $Datos /E /COPY:DAT /R:2 /W:2 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Fin $false 'No se pudieron copiar los datos a la carpeta protegida.' }
    # la llave de la configuración de esa instalación (protegida con la cuenta de quien instaló)
    $sha = [Security.Cryptography.SHA256]::Create()
    $h = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($DatosUsuario.ToLowerInvariant())) | ForEach-Object { $_.ToString('x2') })
    $vieja = Join-Path $LlaveUsuario ('llave-' + $h.Substring(0, 10) + '.bin')
    if (Test-Path -LiteralPath $vieja) {
      try {
        $t = (Get-Content -LiteralPath $vieja -Raw).Trim()
        if ($t.StartsWith('dpapi:')) {
          Add-Type -AssemblyName System.Security
          $raw = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($t.Substring(6)), $null, 'CurrentUser')
        } else { $raw = [Convert]::FromBase64String(($t -replace '^archivo:', '')) }
        if ($raw.Length -ne 32) { throw 'llave dañada' }
        Set-Content -LiteralPath $Llave -Value ('archivo:' + [Convert]::ToBase64String($raw)) -NoNewline -Encoding ASCII
      } catch { $avisos += 'No se pudo traspasar la llave de la configuración: habrá que volver a ingresar la contraseña del correo, el token del túnel y la del respaldo.' }
    }
    # la copia anterior queda renombrada, para que nadie siga usándola por error
    try { Rename-Item -LiteralPath $DatosUsuario -NewName ('datos (traspasados al modo servicio ' + (Get-Date -Format 'yyyy-MM-dd') + ')') } catch {}
  }

  # 4. Respaldo: en las carpetas de nube de quien instaló, una subcarpeta en la que el servicio puede escribir
  $nube = @()
  $candidatas = @()
  if ($Perfil) {
    $candidatas += Get-ChildItem -LiteralPath $Perfil -Directory -Filter 'OneDrive*' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }
    foreach ($n in 'Dropbox', 'Google Drive', 'GoogleDrive', 'iCloudDrive', 'Nextcloud') { $p = Join-Path $Perfil $n; if (Test-Path -LiteralPath $p) { $candidatas += $p } }
  }
  try {   # la carpeta que ya usaba el respaldo, si había uno configurado
    $cfg = Get-Content -LiteralPath (Join-Path $Datos 'config.json') -Raw | ConvertFrom-Json
    if ($cfg.respaldo -and $cfg.respaldo.carpeta -and (Test-Path -LiteralPath $cfg.respaldo.carpeta)) {
      & icacls $cfg.respaldo.carpeta /grant "*${SidServicio}:(OI)(CI)M" | Out-Null; $nube += $cfg.respaldo.carpeta
    }
  } catch {}
  foreach ($c in $candidatas) {
    $d = Join-Path $c 'Respaldo Mi Edificio'
    try { New-Item -ItemType Directory -Force -Path $d | Out-Null; & icacls $d /grant "*${SidServicio}:(OI)(CI)M" | Out-Null; $nube += $d } catch {}
  }

  # 5. Dónde están los datos, para el lanzador
  $conf = [ordered]@{ datos = $Datos; llave = $Llave; nube = @($nube | Select-Object -Unique); desde = (Get-Date).ToString('s') }
  Set-Content -LiteralPath (Join-Path $Programa 'servicio.json') -Value ($conf | ConvertTo-Json) -Encoding UTF8

  # 6. Tarea programada: al encender Windows, y cada 5 minutos por si se detuvo. La tarea queda "en ejecución"
  #    mientras el servidor funciona (no se inicia otro); al detenerse o fallar, la siguiente revisión lo inicia.
  $node = Join-Path $Programa 'node.exe'
  $lanzador = Join-Path $Programa 'local\lanzar.mjs'
  $accionT = New-ScheduledTaskAction -Execute $node -Argument ('"' + $lanzador + '" servicio') -WorkingDirectory $Programa
  $alIniciar = New-ScheduledTaskTrigger -AtStartup
  $cada5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $cuenta = New-ScheduledTaskPrincipal -UserId $NombreServicio -LogonType ServiceAccount -RunLevel Limited
  $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $Tarea -Action $accionT -Trigger @($alIniciar, $cada5) -Principal $cuenta -Settings $ajustes -Description 'Inicia el servidor de Mi Edificio (modo servicio).' -Force | Out-Null

  # 7. Acceso en el escritorio de todos los usuarios (también la cuenta de conserjería)
  $puerto = 8080
  try { $n = [int]((Get-Content -LiteralPath (Join-Path $Datos 'puerto.txt') -Raw).Trim()); if ($n -gt 0 -and $n -lt 65536) { $puerto = $n } } catch {}
  Set-Content -LiteralPath $Acceso -Value "[InternetShortcut]`r`nURL=http://localhost:$puerto/`r`n" -Encoding ASCII

  Start-ScheduledTask -TaskName $Tarea
  Fin $true ('Modo servicio activo. Datos en ' + $Datos + '. ' + ($avisos -join ' '))
} catch {
  Fin $false $_.Exception.Message
}
